import {
  argon2 as nodeArgon2,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { SecurityLog } from "../models/SecurityLog.js";

const argon2Async = promisify(nodeArgon2);

const ARGON2_MEMORY_KIB = 19456;
const ARGON2_PASSES = 2;
const ARGON2_PARALLELISM = 1;
const ARGON2_TAG_LENGTH = 32;

export const SECURITY_MIN_PASSWORD_LENGTH = 8;
export const MAX_SECURITY_FAILED_ATTEMPTS = 5;
export const SECURITY_LOCKOUT_MS = 15 * 60 * 1000;
export const MIN_AI_SESSION_SECONDS = 60;
export const MAX_AI_SESSION_SECONDS = 60 * 60;
export const AI_ACCESS_TTL_SECONDS = 5 * 60;
export const AI_SESSION_PRESET_SECONDS = [60, 120, 300, 600, 900];
export const FOLDER_UNLOCK_TTL_SECONDS = 10 * 60;
export const RECOVERY_CODE_TTL_MS = 10 * 60 * 1000;
export const RECOVERY_RESEND_COOLDOWN_MS = 60 * 1000;
export const RECOVERY_MAX_ATTEMPTS = 5;

const BASE_SECRET = process.env.JWT_SECRET || "dev-mngwell-secret-change-me";
const SECURITY_TOKEN_SECRET =
  process.env.SECURITY_TOKEN_SECRET ||
  createHmac("sha256", BASE_SECRET)
    .update("mngwell-security-token-domain-v1")
    .digest("hex");

const RECOVERY_OTP_SECRET = createHmac("sha256", BASE_SECRET)
  .update("mngwell-security-recovery-otp-v1")
  .digest("hex");

// Sliding-window in-memory rate limiter for brute-force protection
const rateLimitBuckets = new Map();

export function checkSlidingRateLimit(key, maxAttempts = 12, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const cutoff = now - windowMs;
  const entries = (rateLimitBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (entries.length >= maxAttempts) {
    const oldest = entries[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  entries.push(now);
  rateLimitBuckets.set(key, entries);
  return { allowed: true, retryAfterSeconds: 0 };
}

export function getClientIp(req) {
  const fwd = String(req?.headers?.["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  return fwd || req?.ip || req?.socket?.remoteAddress || "";
}

export async function hashSecuritySecret(secret) {
  const salt = randomBytes(16);
  const derived = await argon2Async("argon2id", {
    message: Buffer.from(String(secret), "utf8"),
    nonce: salt,
    parallelism: ARGON2_PARALLELISM,
    memory: ARGON2_MEMORY_KIB,
    passes: ARGON2_PASSES,
    tagLength: ARGON2_TAG_LENGTH,
  });
  return `$argon2id$v=19$m=${ARGON2_MEMORY_KIB},t=${ARGON2_PASSES},p=${ARGON2_PARALLELISM}$${salt.toString(
    "base64"
  )}$${derived.toString("base64")}`;
}

export async function verifySecuritySecret(secret, encodedHash) {
  if (!secret || !encodedHash || typeof encodedHash !== "string") return false;
  const parts = encodedHash.split("$");
  // Expected: ["", "argon2id", "v=19", "m=...,t=...,p=...", "<salt>", "<hash>"]
  if (parts.length !== 6 || parts[1] !== "argon2id") return false;

  const paramMap = Object.fromEntries(
    parts[3].split(",").map((kv) => {
      const [k, v] = kv.split("=");
      return [k, Number(v)];
    })
  );
  const memory = Number(paramMap.m || ARGON2_MEMORY_KIB);
  const passes = Number(paramMap.t || ARGON2_PASSES);
  const parallelism = Number(paramMap.p || ARGON2_PARALLELISM);

  const salt = Buffer.from(parts[4], "base64");
  const expected = Buffer.from(parts[5], "base64");
  if (!salt.length || !expected.length) return false;

  try {
    const actual = await argon2Async("argon2id", {
      message: Buffer.from(String(secret), "utf8"),
      nonce: salt,
      parallelism,
      memory,
      passes,
      tagLength: expected.length,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function generateRecoveryKey() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(16);
  const groups = [];
  for (let g = 0; g < 4; g += 1) {
    let chunk = "";
    for (let i = 0; i < 4; i += 1) {
      chunk += alphabet[bytes[g * 4 + i] % alphabet.length];
    }
    groups.push(chunk);
  }
  return `MW-${groups.join("-")}`;
}

export function normalizeRecoveryKey(input) {
  return String(input || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

export function generateRecoveryOtpCode() {
  return String(randomInt(100000, 1000000));
}

export function hashRecoveryOtp(code) {
  return createHmac("sha256", RECOVERY_OTP_SECRET)
    .update(String(code))
    .digest("hex");
}

export function verifyRecoveryOtpHash(code, storedHashHex) {
  if (!code || !storedHashHex) return false;
  const submitted = Buffer.from(hashRecoveryOtp(code), "hex");
  const stored = Buffer.from(storedHashHex, "hex");
  return submitted.length === stored.length && timingSafeEqual(submitted, stored);
}

export async function matchesLoginPassword(plainPassword, userPasswordHash) {
  if (!userPasswordHash) return false;
  try {
    return await bcrypt.compare(String(plainPassword), userPasswordHash);
  } catch {
    return false;
  }
}

export function normalizeSessionDurationSeconds(rawSeconds) {
  const num = Number(rawSeconds);
  if (!Number.isFinite(num)) return AI_ACCESS_TTL_SECONDS;
  const rounded = Math.round(num);
  if (rounded < MIN_AI_SESSION_SECONDS) return MIN_AI_SESSION_SECONDS;
  if (rounded > MAX_AI_SESSION_SECONDS) return MAX_AI_SESSION_SECONDS;
  return rounded;
}

export function signAiAccessToken(user, durationSeconds = null) {
  const ttlSeconds = normalizeSessionDurationSeconds(
    durationSeconds ?? user?.aiSessionDurationSeconds ?? AI_ACCESS_TTL_SECONDS
  );
  const jti = randomBytes(16).toString("hex");
  const expiresAtDate = new Date(Date.now() + ttlSeconds * 1000);
  const token = jwt.sign(
    {
      sub: String(user._id),
      purpose: "ai_documents",
      secVer: Number(user.securityPasswordVersion || 0),
      jti,
    },
    SECURITY_TOKEN_SECRET,
    { expiresIn: ttlSeconds }
  );
  return {
    token,
    jti,
    expiresAt: expiresAtDate.toISOString(),
    ttlSeconds,
  };
}

export function verifyAiAccessToken(token, user) {
  if (!token || !user) return { valid: false, reason: "missing" };
  try {
    const payload = jwt.verify(String(token), SECURITY_TOKEN_SECRET);
    if (payload.purpose !== "ai_documents") {
      return { valid: false, reason: "wrong_purpose" };
    }
    if (String(payload.sub) !== String(user._id)) {
      return { valid: false, reason: "user_mismatch" };
    }
    if (Number(payload.secVer || 0) !== Number(user.securityPasswordVersion || 0)) {
      return { valid: false, reason: "revoked" };
    }
    if (user.activeAiSession !== undefined) {
      const active = user.activeAiSession;
      if (!active?.jti || !active?.expiresAt || active.jti !== payload.jti) {
        return { valid: false, reason: "session_ended" };
      }
      if (new Date(active.expiresAt).getTime() <= Date.now()) {
        return { valid: false, reason: "expired" };
      }
    }
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: "expired_or_invalid" };
  }
}

export function signFolderUnlockToken(user, folderId) {
  const token = jwt.sign(
    {
      sub: String(user._id),
      purpose: "folder_unlock",
      folderId: String(folderId),
      secVer: Number(user.securityPasswordVersion || 0),
    },
    SECURITY_TOKEN_SECRET,
    { expiresIn: FOLDER_UNLOCK_TTL_SECONDS }
  );
  return {
    token,
    folderId: String(folderId),
    expiresAt: new Date(Date.now() + FOLDER_UNLOCK_TTL_SECONDS * 1000).toISOString(),
    ttlSeconds: FOLDER_UNLOCK_TTL_SECONDS,
  };
}

const ASSISTANT_FOLDER_GRANT_TTL_SECONDS = 60;

export function signAssistantFolderGrant(user, folderId, aiSessionJti) {
  return jwt.sign(
    {
      sub: String(user._id),
      purpose: "assistant_folder_grant",
      folderId: String(folderId),
      aiSessionJti: String(aiSessionJti),
      secVer: Number(user.securityPasswordVersion || 0),
    },
    SECURITY_TOKEN_SECRET,
    { expiresIn: ASSISTANT_FOLDER_GRANT_TTL_SECONDS }
  );
}

export function verifyAssistantFolderGrant(
  token,
  user,
  folderId,
  aiSessionJti
) {
  if (!token || !user || !folderId || !aiSessionJti) return false;
  try {
    const payload = jwt.verify(String(token), SECURITY_TOKEN_SECRET);
    return (
      payload.purpose === "assistant_folder_grant" &&
      String(payload.sub) === String(user._id) &&
      String(payload.folderId) === String(folderId) &&
      String(payload.aiSessionJti) === String(aiSessionJti) &&
      Number(payload.secVer || 0) === Number(user.securityPasswordVersion || 0)
    );
  } catch {
    return false;
  }
}

export function verifyFolderUnlockToken(token, user, expectedFolderId = null) {
  if (!token || !user) return null;
  try {
    const payload = jwt.verify(String(token), SECURITY_TOKEN_SECRET);
    if (payload.purpose !== "folder_unlock") return null;
    if (String(payload.sub) !== String(user._id)) return null;
    if (Number(payload.secVer || 0) !== Number(user.securityPasswordVersion || 0)) {
      return null;
    }
    if (expectedFolderId && String(payload.folderId) !== String(expectedFolderId)) {
      return null;
    }
    return String(payload.folderId);
  } catch {
    return null;
  }
}

export function extractUnlockedFolderIds(req, user) {
  const unlocked = new Set();
  const rawHeader = req?.headers?.["x-folder-tokens"];
  if (!rawHeader || !user) return unlocked;

  let tokens = [];
  if (Array.isArray(rawHeader)) {
    tokens = rawHeader;
  } else {
    const text = String(rawHeader).trim();
    if (text.startsWith("[")) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) tokens = parsed;
      } catch {
        tokens = [];
      }
    } else if (text.startsWith("{")) {
      try {
        const parsed = JSON.parse(text);
        tokens = Object.values(parsed || {});
      } catch {
        tokens = [];
      }
    } else {
      tokens = text
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  for (const token of tokens) {
    if (typeof token !== "string" || !token) continue;
    const folderId = verifyFolderUnlockToken(token, user);
    if (folderId) unlocked.add(folderId);
  }
  return unlocked;
}

export async function recordSecurityLog({
  userId,
  eventType,
  status = "success",
  targetType = "security",
  targetId = null,
  req = null,
  details = "",
}) {
  if (mongoose.connection.readyState !== 1) return;
  try {
    await SecurityLog.create({
      userId,
      eventType,
      status,
      targetType,
      targetId: targetId ? String(targetId) : null,
      ipAddress: getClientIp(req),
      userAgent: String(req?.headers?.["user-agent"] || "").slice(0, 240),
      details: String(details || "").slice(0, 400),
    });
  } catch (err) {
    console.error("Failed to write SecurityLog:", err.message);
  }
}

export function getLockoutRemainingSeconds(user) {
  if (!user?.securityLockedUntil) return 0;
  const remainingMs = new Date(user.securityLockedUntil).getTime() - Date.now();
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

export async function verifyUserSecurityPassword({
  userWithSecret,
  password,
  req,
  targetType = "security",
  targetId = null,
  successEventType = "security_verify_success",
  failureEventType = "security_verify_failed",
}) {
  const ip = getClientIp(req);
  const rateCheck = checkSlidingRateLimit(
    `sec-verify:${String(userWithSecret._id)}:${ip}`,
    12,
    15 * 60 * 1000
  );
  if (!rateCheck.allowed) {
    await recordSecurityLog({
      userId: userWithSecret._id,
      eventType: "security_rate_limited",
      status: "blocked",
      targetType,
      targetId,
      req,
      details: `Rate limit exceeded. Retry in ${rateCheck.retryAfterSeconds}s.`,
    });
    return {
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      retryAfterSeconds: rateCheck.retryAfterSeconds,
      error: `Too many verification attempts. Please wait ${Math.ceil(
        rateCheck.retryAfterSeconds / 60
      )} minute(s) before trying again.`,
    };
  }

  const lockoutRemaining = getLockoutRemainingSeconds(userWithSecret);
  if (lockoutRemaining > 0) {
    await recordSecurityLog({
      userId: userWithSecret._id,
      eventType: failureEventType,
      status: "blocked",
      targetType,
      targetId,
      req,
      details: `Verification blocked during temporary lockout (${lockoutRemaining}s remaining).`,
    });
    return {
      ok: false,
      status: 429,
      code: "SECURITY_LOCKED_OUT",
      retryAfterSeconds: lockoutRemaining,
      lockedUntil: userWithSecret.securityLockedUntil,
      error: `Security verification is temporarily locked due to repeated failed attempts. Try again in ${Math.ceil(
        lockoutRemaining / 60
      )} minute(s).`,
    };
  }

  if (!userWithSecret.securityPasswordHash) {
    return {
      ok: false,
      status: 403,
      code: "SECURITY_PASSWORD_NOT_SET",
      requiresSecuritySetup: true,
      error: "Create a MngWell Security Password in Security & Privacy Settings first.",
    };
  }

  if (!password || typeof password !== "string") {
    return {
      ok: false,
      status: 400,
      code: "PASSWORD_REQUIRED",
      error: "Security password is required.",
    };
  }

  const valid = await verifySecuritySecret(password, userWithSecret.securityPasswordHash);
  if (!valid) {
    const nextAttempts = Number(userWithSecret.securityFailedAttempts || 0) + 1;
    userWithSecret.securityFailedAttempts = nextAttempts;
    userWithSecret.securityLastFailedAt = new Date();

    if (nextAttempts >= MAX_SECURITY_FAILED_ATTEMPTS) {
      userWithSecret.securityLockedUntil = new Date(Date.now() + SECURITY_LOCKOUT_MS);
      await userWithSecret.save();
      await recordSecurityLog({
        userId: userWithSecret._id,
        eventType: "security_lockout_triggered",
        status: "blocked",
        targetType,
        targetId,
        req,
        details: `Locked for 15 minutes after ${nextAttempts} consecutive failed attempts.`,
      });
      const retrySec = Math.ceil(SECURITY_LOCKOUT_MS / 1000);
      return {
        ok: false,
        status: 429,
        code: "SECURITY_LOCKED_OUT",
        retryAfterSeconds: retrySec,
        lockedUntil: userWithSecret.securityLockedUntil,
        error:
          "Too many incorrect security password attempts. Verification is locked for 15 minutes.",
      };
    }

    await userWithSecret.save();
    const remainingAttempts = MAX_SECURITY_FAILED_ATTEMPTS - nextAttempts;
    await recordSecurityLog({
      userId: userWithSecret._id,
      eventType: failureEventType,
      status: "failure",
      targetType,
      targetId,
      req,
      details: `Incorrect security password (${remainingAttempts} attempt(s) remaining before lockout).`,
    });
    return {
      ok: false,
      status: 401,
      code: "INVALID_SECURITY_PASSWORD",
      remainingAttempts,
      error: `Incorrect security password. ${remainingAttempts} attempt${
        remainingAttempts === 1 ? "" : "s"
      } remaining before temporary lockout.`,
    };
  }

  if (
    userWithSecret.securityFailedAttempts > 0 ||
    userWithSecret.securityLockedUntil
  ) {
    userWithSecret.securityFailedAttempts = 0;
    userWithSecret.securityLockedUntil = null;
    await userWithSecret.save();
  }

  await recordSecurityLog({
    userId: userWithSecret._id,
    eventType: successEventType,
    status: "success",
    targetType,
    targetId,
    req,
    details: "Security password verified.",
  });

  return { ok: true };
}
