import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import QRCode from "qrcode";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";

const DEFAULT_SESSION_DIR = path.resolve(process.cwd(), "data/whatsapp-auth");
const LOCK_FILE_NAME = "wa-session.lock";
const RECONNECT_BASE_MS = 3000;
const RECONNECT_MAX_MS = 60000;
const MAX_AUTO_RECONNECTS = 10;

const logger = pino({
  level: process.env.WHATSAPP_LOG_LEVEL || "silent",
});

const state = {
  status: "disconnected", // disabled | disconnected | connecting | qr_ready | connected | logged_out | error
  qr: null,
  qrDataUrl: null,
  qrGeneratedAt: null,
  phone: null,
  name: null,
  lastConnectedAt: null,
  lastDisconnectedAt: null,
  lastError: null,
  reconnectAttempts: 0,
  isPrimaryWorker: true,
};

let sock = null;
let initPromise = null;
let reconnectTimer = null;
let lockAcquired = false;
let shuttingDown = false;

export function isWhatsAppEnabled() {
  return String(process.env.WHATSAPP_ENABLED || "true").toLowerCase() !== "false";
}

export function getSessionDir() {
  const configured = process.env.WHATSAPP_SESSION_DIR?.trim();
  return configured ? path.resolve(configured) : DEFAULT_SESSION_DIR;
}

function isPrimaryPm2Worker() {
  const instance = process.env.NODE_APP_INSTANCE;
  return instance === undefined || instance === "" || instance === "0";
}

function ensureSecureSessionDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Ignore on platforms/filesystems that do not support POSIX chmod
  }
}

function tightenSessionFilePermissions(dirPath) {
  try {
    const entries = fs.readdirSync(dirPath);
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry);
      const stat = fs.statSync(fullPath);
      if (stat.isFile()) {
        fs.chmodSync(fullPath, 0o600);
      }
    }
  } catch {
    // Ignore permission errors on non-POSIX filesystems
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function acquireSessionLockSync(dirPath) {
  if (lockAcquired) return true;
  ensureSecureSessionDir(dirPath);
  const lockPath = path.join(dirPath, LOCK_FILE_NAME);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      fs.closeSync(fd);
      lockAcquired = true;
      return true;
    } catch (err) {
      if (err?.code !== "EEXIST") return false;
      try {
        const raw = fs.readFileSync(lockPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed?.pid && parsed.pid !== process.pid && isPidAlive(Number(parsed.pid))) {
          return false;
        }
        // Stale lock from a terminated process
        fs.unlinkSync(lockPath);
      } catch {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          return false;
        }
      }
    }
  }
  return false;
}

async function acquireSessionLock(dirPath) {
  for (let waitAttempt = 0; waitAttempt < 6; waitAttempt += 1) {
    if (acquireSessionLockSync(dirPath)) return true;
    await sleep(300);
  }
  return false;
}

process.on("exit", releaseSessionLock);

function releaseSessionLock() {
  if (!lockAcquired) return;
  lockAcquired = false;
  try {
    const lockPath = path.join(getSessionDir(), LOCK_FILE_NAME);
    if (fs.existsSync(lockPath)) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    // Best-effort cleanup
  }
}

function clearSessionFiles() {
  const dirPath = getSessionDir();
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath)) {
    if (entry === LOCK_FILE_NAME) continue;
    fs.rmSync(path.join(dirPath, entry), { recursive: true, force: true });
  }
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  if (shuttingDown || !isWhatsAppEnabled()) return;
  if (state.reconnectAttempts >= MAX_AUTO_RECONNECTS) {
    state.status = "error";
    state.lastError = "Maximum automatic reconnect attempts reached. Trigger reconnect manually.";
    console.error("[WhatsApp] Max auto-reconnect attempts reached.");
    return;
  }
  clearReconnectTimer();
  const delayMs = Math.min(
    RECONNECT_BASE_MS * 2 ** state.reconnectAttempts,
    RECONNECT_MAX_MS
  );
  state.reconnectAttempts += 1;
  console.info(`[WhatsApp] Scheduling reconnect #${state.reconnectAttempts} in ${delayMs}ms.`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    initWhatsApp().catch((err) => {
      console.error("[WhatsApp] Reconnect failed:", err.message);
    });
  }, delayMs);
  reconnectTimer.unref?.();
}

export function maskPhoneNumber(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length <= 4) return digits ? "****" : "";
  return `${"*".repeat(digits.length - 4)}${digits.slice(-4)}`;
}

export function normalizePhoneNumber(rawPhone) {
  const raw = String(rawPhone || "").trim();
  if (!raw) {
    return { valid: false, reason: "Phone number is empty." };
  }
  if (!/^[+\d\s().-]+$/.test(raw)) {
    return { valid: false, reason: "Phone number contains invalid characters." };
  }

  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("00")) {
    digits = digits.slice(2);
  }

  const defaultCountryCode = String(
    process.env.WHATSAPP_DEFAULT_COUNTRY_CODE || "91"
  ).replace(/\D/g, "");

  if (digits.length === 10 && defaultCountryCode) {
    digits = `${defaultCountryCode}${digits}`;
  } else if (digits.length === 11 && digits.startsWith("0") && defaultCountryCode) {
    digits = `${defaultCountryCode}${digits.slice(1)}`;
  }

  if (digits.length < 10 || digits.length > 15) {
    return { valid: false, reason: "Phone number must be between 10 and 15 digits." };
  }

  return {
    valid: true,
    digits,
    jid: `${digits}@s.whatsapp.net`,
    masked: maskPhoneNumber(digits),
  };
}

export function isWhatsAppConnected() {
  return Boolean(sock && state.status === "connected");
}

export function getWhatsAppStatus() {
  return {
    enabled: isWhatsAppEnabled(),
    operational: isWhatsAppEnabled() && state.isPrimaryWorker && state.status === "connected",
    status: state.status,
    qrAvailable: Boolean(state.qr && state.qrDataUrl),
    phone: state.phone ? maskPhoneNumber(state.phone) : null,
    name: state.name,
    lastConnectedAt: state.lastConnectedAt,
    lastDisconnectedAt: state.lastDisconnectedAt,
    lastError: state.lastError,
    reconnectAttempts: state.reconnectAttempts,
    isPrimaryWorker: state.isPrimaryWorker,
  };
}

export function getWhatsAppQr() {
  return {
    status: state.status,
    qr: state.qr,
    qrDataUrl: state.qrDataUrl,
    generatedAt: state.qrGeneratedAt,
  };
}

export async function initWhatsApp() {
  if (!isWhatsAppEnabled()) {
    state.status = "disabled";
    return getWhatsAppStatus();
  }

  if (!isPrimaryPm2Worker()) {
    state.isPrimaryWorker = false;
    state.status = "disconnected";
    state.lastError = "WhatsApp session is managed by primary PM2 worker (instance 0).";
    console.info("[WhatsApp] Secondary PM2 worker detected; skipping Baileys initialization.");
    return getWhatsAppStatus();
  }

  if (initPromise) return initPromise;
  if (sock && (state.status === "connected" || state.status === "connecting" || state.status === "qr_ready")) {
    return getWhatsAppStatus();
  }

  const sessionDir = getSessionDir();
  console.info(`[WhatsApp] Initializing Baileys socket (pid=${process.pid}, sessionDir=${sessionDir})`);

  if (!(await acquireSessionLock(sessionDir))) {
    state.isPrimaryWorker = false;
    state.status = "error";
    state.lastError = "Another backend process currently holds the WhatsApp session lock.";
    console.warn("[WhatsApp] Could not acquire session lock; another process is active.");
    return getWhatsAppStatus();
  }

  initPromise = (async () => {
    try {
      shuttingDown = false;
      clearReconnectTimer();
      state.status = "connecting";
      state.lastError = null;

      const { state: authState, saveCreds } = await useMultiFileAuthState(sessionDir);
      tightenSessionFilePermissions(sessionDir);
      console.info(
        `[WhatsApp] Auth state loaded (registered=${Boolean(authState?.creds?.registered)}).`
      );

      let version;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest?.version;
        console.info(`[WhatsApp] Using WhatsApp Web version: ${version?.join(".") || "default"}`);
      } catch (verErr) {
        version = undefined;
        console.warn("[WhatsApp] Could not fetch latest Baileys version, using default:", verErr?.message);
      }

      const browser =
        process.platform === "darwin"
          ? Browsers.macOS("Chrome")
          : Browsers.ubuntu("Chrome");

      const currentSock = makeWASocket({
        ...(version ? { version } : {}),
        auth: authState,
        logger,
        browser,
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
      });

      sock = currentSock;

      currentSock.ev.on("creds.update", async () => {
        try {
          await saveCreds();
          tightenSessionFilePermissions(sessionDir);
        } catch (err) {
          console.error("[WhatsApp] Failed to save auth credentials:", err.message);
        }
      });

      currentSock.ev.on("connection.update", async (update) => {
        if (sock !== currentSock) return;
        const { connection, lastDisconnect, qr } = update;
        const statusCode = lastDisconnect?.error?.output?.statusCode;

        console.info(
          `[WhatsApp] connection.update: connection=${connection || "none"}, hasQr=${Boolean(qr)}, statusCode=${statusCode ?? "none"}`
        );

        if (qr) {
          state.qr = qr;
          state.qrGeneratedAt = new Date().toISOString();
          state.status = "qr_ready";
          try {
            state.qrDataUrl = await QRCode.toDataURL(qr, {
              width: 320,
              margin: 2,
            });
            console.info(
              `[WhatsApp] QR code generated (length=${qr.length}, dataUrlReady=${Boolean(state.qrDataUrl)}).`
            );
          } catch (err) {
            state.qrDataUrl = null;
            console.error("[WhatsApp] Failed to render QR data URL:", err.message);
          }
        }

        if (connection === "open") {
          state.status = "connected";
          state.qr = null;
          state.qrDataUrl = null;
          state.qrGeneratedAt = null;
          state.reconnectAttempts = 0;
          state.lastError = null;
          state.lastConnectedAt = new Date().toISOString();
          const rawJid = currentSock.user?.id || "";
          state.phone = rawJid.split(":")[0].split("@")[0] || null;
          state.name = currentSock.user?.name || null;
          console.info(
            `[WhatsApp] Connected (${maskPhoneNumber(state.phone) || "linked account"}).`
          );
        }

        if (connection === "close") {
          state.lastDisconnectedAt = new Date().toISOString();
          state.qr = null;
          state.qrDataUrl = null;
          sock = null;

          if (shuttingDown) {
            state.status = "disconnected";
            return;
          }

          const isLoggedOut = statusCode === DisconnectReason.loggedOut;

          if (isLoggedOut) {
            state.status = "logged_out";
            state.phone = null;
            state.name = null;
            state.lastError = "WhatsApp session logged out or expired. Reconnect and scan a new QR code.";
            clearSessionFiles();
            console.warn("[WhatsApp] Session logged out. Cleared stored credentials.");
            return;
          }

          state.status = "disconnected";
          state.lastError = lastDisconnect?.error?.message || "Temporary WhatsApp disconnection.";
          scheduleReconnect();
        }
      });

      return getWhatsAppStatus();
    } catch (err) {
      sock = null;
      state.status = "error";
      state.lastError = err.message || "Failed to initialize WhatsApp connection.";
      console.error("[WhatsApp] Initialization error:", state.lastError);
      return getWhatsAppStatus();
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

export async function reconnectWhatsApp({ resetSession = false } = {}) {
  if (!isWhatsAppEnabled()) {
    throw new Error("WhatsApp integration is disabled (WHATSAPP_ENABLED=false).");
  }
  clearReconnectTimer();
  state.reconnectAttempts = 0;

  if (sock) {
    try {
      const oldSock = sock;
      sock = null;
      oldSock.end(undefined);
    } catch {
      // Ignore close errors
    }
  }

  if (resetSession) {
    clearSessionFiles();
    state.phone = null;
    state.name = null;
  }

  return initWhatsApp();
}

export async function disconnectWhatsApp({ logout = true } = {}) {
  clearReconnectTimer();
  const activeSock = sock;
  sock = null;

  if (activeSock) {
    try {
      if (logout && state.status === "connected") {
        await activeSock.logout();
      } else {
        activeSock.end(undefined);
      }
    } catch (err) {
      console.warn("[WhatsApp] Error during disconnect:", err.message);
    }
  }

  if (logout) {
    clearSessionFiles();
    state.status = "logged_out";
  } else {
    state.status = "disconnected";
  }

  state.qr = null;
  state.qrDataUrl = null;
  state.qrGeneratedAt = null;
  state.phone = null;
  state.name = null;
  state.reconnectAttempts = 0;

  return getWhatsAppStatus();
}

export async function shutdownWhatsApp() {
  shuttingDown = true;
  clearReconnectTimer();
  if (sock) {
    try {
      const activeSock = sock;
      sock = null;
      activeSock.end(undefined);
    } catch {
      // Ignore errors during shutdown
    }
  }
  state.status = "disconnected";
  releaseSessionLock();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendWhatsAppMessage({ to, text, maxRetries = 2 }) {
  if (!isWhatsAppEnabled()) {
    return { sent: false, attempts: 0, error: "WhatsApp integration is disabled." };
  }

  const normalized = normalizePhoneNumber(to);
  if (!normalized.valid) {
    return {
      sent: false,
      attempts: 0,
      error: normalized.reason,
    };
  }

  if (!isWhatsAppConnected()) {
    return {
      sent: false,
      attempts: 0,
      jid: normalized.jid,
      maskedPhone: normalized.masked,
      error: `WhatsApp is not connected (status: ${state.status}).`,
    };
  }

  const body = String(text || "").trim();
  if (!body) {
    return {
      sent: false,
      attempts: 0,
      jid: normalized.jid,
      maskedPhone: normalized.masked,
      error: "Message text is empty.",
    };
  }

  // Best-effort check whether number is registered on WhatsApp
  let targetJid = normalized.jid;
  try {
    const results = await sock.onWhatsApp(normalized.digits);
    const match = Array.isArray(results) ? results[0] : null;
    if (match && match.exists === false) {
      return {
        sent: false,
        attempts: 0,
        jid: normalized.jid,
        maskedPhone: normalized.masked,
        error: "Recipient phone number is not registered on WhatsApp.",
      };
    }
    if (match?.jid) {
      targetJid = match.jid;
    }
  } catch {
    // Proceed with normalized JID if onWhatsApp lookup is temporarily unavailable
  }

  let lastError = null;
  const totalAttempts = Math.max(1, maxRetries + 1);

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    if (!isWhatsAppConnected()) {
      lastError = "WhatsApp disconnected before message could be delivered.";
      break;
    }
    try {
      const response = await sock.sendMessage(targetJid, { text: body });
      return {
        sent: true,
        attempts: attempt,
        messageId: response?.key?.id || null,
        jid: targetJid,
        maskedPhone: normalized.masked,
      };
    } catch (err) {
      lastError = err?.message || "Failed to send WhatsApp message.";
      if (attempt < totalAttempts) {
        await sleep(1500 * attempt);
      }
    }
  }

  return {
    sent: false,
    attempts: totalAttempts,
    jid: targetJid,
    maskedPhone: normalized.masked,
    error: lastError,
  };
}

