import { Router } from "express";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import { AdminActivity } from "../models/AdminActivity.js";
import { Document } from "../models/Document.js";
import { NotificationLog } from "../models/NotificationLog.js";
import {
  isUserAllowedForWhatsAppReminders,
  runExpiryReminderSweep,
} from "../services/expiryReminders.js";
import {
  disconnectWhatsApp,
  getWhatsAppQr,
  getWhatsAppStatus,
  initWhatsApp,
  isWhatsAppConnected,
  isWhatsAppEnabled,
  maskPhoneNumber,
  normalizePhoneNumber,
  reconnectWhatsApp,
  sendWhatsAppMessage,
} from "../services/whatsapp.js";
import { classifyReminderCategory } from "../services/whatsappTemplates.js";

const router = Router();
router.use(requireAuth, requireAdmin);

async function recordWhatsAppActivity(req, action, summary, changes = null) {
  try {
    await AdminActivity.create({
      adminId: req.user._id,
      adminName: req.user.name,
      adminEmail: req.user.email,
      action,
      targetType: "whatsapp",
      targetId: "baileys-session",
      summary,
      changes,
    });
  } catch (err) {
    console.error("[WhatsApp] Failed to record AdminActivity:", err.message);
  }
}

router.get("/status", (_req, res) => {
  return res.json(getWhatsAppStatus());
});

router.get("/qr", async (_req, res) => {
  if (!isWhatsAppEnabled()) {
    return res.status(503).json({
      error: "WhatsApp integration is disabled (WHATSAPP_ENABLED=false).",
      status: getWhatsAppStatus(),
    });
  }

  let current = getWhatsAppStatus();
  if (
    current.status === "disconnected" ||
    current.status === "logged_out" ||
    current.status === "error"
  ) {
    current = await initWhatsApp();
  }

  if (current.status === "connected") {
    return res.json({
      connected: true,
      status: current.status,
      phone: current.phone,
      name: current.name,
      qr: null,
      qrDataUrl: null,
      message: "WhatsApp is already connected.",
    });
  }

  const qrState = getWhatsAppQr();
  if (!qrState.qr) {
    return res.json({
      connected: false,
      status: current.status,
      qr: null,
      qrDataUrl: null,
      generatedAt: null,
      message: "QR code is being generated. Poll this endpoint again in a moment.",
    });
  }

  return res.json({
    connected: false,
    status: qrState.status,
    qr: qrState.qr,
    qrDataUrl: qrState.qrDataUrl,
    generatedAt: qrState.generatedAt,
  });
});

router.post("/reconnect", async (req, res, next) => {
  try {
    const resetSession = Boolean(req.body?.resetSession);
    const status = await reconnectWhatsApp({ resetSession });
    await recordWhatsAppActivity(
      req,
      "whatsapp_reconnect",
      resetSession
        ? "Reset and reconnected WhatsApp session"
        : "Reconnected WhatsApp session"
    );
    return res.json(status);
  } catch (err) {
    return next(err);
  }
});

router.post("/disconnect", async (req, res, next) => {
  try {
    const logout = req.body?.logout !== false;
    const status = await disconnectWhatsApp({ logout });
    await recordWhatsAppActivity(
      req,
      "whatsapp_disconnect",
      logout ? "Logged out and disconnected WhatsApp" : "Disconnected WhatsApp socket"
    );
    return res.json(status);
  } catch (err) {
    return next(err);
  }
});

router.post("/test", async (req, res, next) => {
  try {
    const { phone, message } = req.body || {};
    const normalized = normalizePhoneNumber(phone);
    if (!normalized.valid) {
      return res.status(400).json({ error: normalized.reason });
    }
    if (!isWhatsAppConnected()) {
      return res.status(503).json({
        error: "WhatsApp is not connected. Scan the QR code first.",
        status: getWhatsAppStatus(),
      });
    }

    const text =
      String(message || "").trim() ||
      [
        "Hello!",
        "",
        "This is a test notification from MngWell.",
        "",
        "Your WhatsApp reminder service is connected and operational.",
      ].join("\n");

    const result = await sendWhatsAppMessage({
      to: normalized.digits,
      text,
      maxRetries: 1,
    });

    await NotificationLog.create({
      userId: req.user._id,
      channel: "whatsapp",
      category: "admin_test",
      recipientPhone: result.maskedPhone || normalized.masked,
      status: result.sent ? "sent" : "failed",
      attempts: result.attempts || 1,
      messageId: result.messageId || null,
      error: result.sent ? null : result.error || "Test message failed.",
      sentAt: new Date(),
    }).catch(() => {});

    await recordWhatsAppActivity(
      req,
      "whatsapp_test_message",
      `Sent WhatsApp test message to ${normalized.masked}`,
      { sent: result.sent }
    );

    if (!result.sent) {
      return res.status(502).json({
        sent: false,
        error: result.error || "Could not deliver WhatsApp test message.",
      });
    }

    return res.json({
      sent: true,
      messageId: result.messageId,
      attempts: result.attempts,
      recipient: result.maskedPhone,
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/logs", async (req, res, next) => {
  try {
    const hasPage = req.query.page !== undefined;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(
      Math.max(Number(req.query.limit || (hasPage ? 8 : 50)), 1),
      100
    );
    const skip = hasPage ? (page - 1) * limit : 0;

    const [logs, total] = await Promise.all([
      NotificationLog.find({ channel: "whatsapp" })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      NotificationLog.countDocuments({ channel: "whatsapp" }),
    ]);

    return res.json({
      logs,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/reminders", async (_req, res, next) => {
  try {
    const docs = await Document.find({
      status: "active",
      confirmed: true,
      expiryDate: { $type: "string", $ne: "" },
    })
      .populate({ path: "userId", select: "name email phone planId status" })
      .select("title docType expiryDate reminders userId")
      .lean();

    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    const todayMs = Date.parse(`${values.year}-${values.month}-${values.day}T00:00:00Z`);
    const DAY_MS = 24 * 60 * 60 * 1000;

    const upcomingReminders = docs
      .map((doc) => {
        const expiryKey = String(doc.expiryDate || "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryKey)) return null;
        const expiryMs = Date.parse(`${expiryKey}T00:00:00Z`);
        if (!Number.isFinite(expiryMs)) return null;
        const daysLeft = Math.round((expiryMs - todayMs) / DAY_MS);
        if (daysLeft < 0 || daysLeft > 45) return null;

        const user = doc.userId || {};
        return {
          documentId: String(doc._id),
          title: doc.title,
          docType: doc.docType || "Other",
          category: classifyReminderCategory(doc),
          expiryDate: expiryKey,
          daysLeft,
          userName: user.name || "User",
          userEmail: user.email || "",
          maskedPhone: user.phone ? maskPhoneNumber(user.phone) : "",
          whatsappConsent: Boolean(doc.reminders?.whatsapp),
          allowedForAutoSend: Boolean(
            doc.reminders?.whatsapp && isUserAllowedForWhatsAppReminders(user)
          ),
          sentIntervals: doc.reminders?.sentWhatsappKeys || [],
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.daysLeft - b.daysLeft);

    return res.json({
      autoRemindersEnabled:
        String(process.env.WHATSAPP_AUTO_REMINDERS || "false").toLowerCase() === "true",
      allowlist: String(process.env.WHATSAPP_TEST_ALLOWLIST_EMAILS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      upcomingReminders,
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/run-reminders", async (req, res, next) => {
  try {
    await runExpiryReminderSweep();
    await recordWhatsAppActivity(
      req,
      "whatsapp_run_reminders",
      "Manually triggered WhatsApp expiry reminder sweep"
    );
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

export default router;

