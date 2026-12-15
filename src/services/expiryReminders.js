import { Document } from "../models/Document.js";
import { NotificationLog } from "../models/NotificationLog.js";
import { PLANS } from "../config/plans.js";
import { isResendConfigured, sendExpiryReminderEmail } from "../config/email.js";
import { isWhatsAppConnected, isWhatsAppEnabled, sendWhatsAppMessage } from "./whatsapp.js";
import { buildWhatsAppReminderMessage } from "./whatsappTemplates.js";

const REMINDER_TIME_ZONE = "Asia/Kolkata";
const DAY_MS = 24 * 60 * 60 * 1000;

function dateKeyInTimeZone(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: REMINDER_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function daysUntil(expiryDate, todayKey) {
  const expiryKey = String(expiryDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryKey)) return null;
  const expiryMs = Date.parse(`${expiryKey}T00:00:00Z`);
  const todayMs = Date.parse(`${todayKey}T00:00:00Z`);
  if (!Number.isFinite(expiryMs) || !Number.isFinite(todayMs)) return null;
  return Math.round((expiryMs - todayMs) / DAY_MS);
}

async function sendForDocument(doc, user, scheduledDay, diffDays, expiryKey) {
  const key = `${expiryKey}:${scheduledDay}`;
  const claimed = await Document.findOneAndUpdate(
    { _id: doc._id, "reminders.sentEmailKeys": { $ne: key } },
    { $addToSet: { "reminders.sentEmailKeys": key } },
    { new: true }
  );
  if (!claimed) return;

  try {
    await sendExpiryReminderEmail({
      to: user.email,
      userName: user.name,
      docTitle: doc.title,
      expiryDate: doc.expiryDate,
      daysLeftLabel: diffDays === 0 ? "Expires today" : `${diffDays} days remaining`,
    });
    console.info(`Sent ${scheduledDay}-day expiry reminder for document ${doc._id}.`);
  } catch (error) {
    await Document.updateOne(
      { _id: doc._id },
      { $pull: { "reminders.sentEmailKeys": key } }
    );
    console.error(`Could not send expiry reminder for document ${doc._id}:`, error.message);
  }
}

function isWhatsAppAutoRemindersEnabled() {
  return String(process.env.WHATSAPP_AUTO_REMINDERS || "false").toLowerCase() === "true";
}

function getWhatsAppTestAllowlist() {
  return new Set(
    String(process.env.WHATSAPP_TEST_ALLOWLIST_EMAILS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function isWhatsAppPlanEligible(user) {
  if (!user || user.status === "suspended") return false;
  const userPlan = PLANS[user.planId] || PLANS.free;
  return Boolean(userPlan.whatsappRemindersAllowed);
}

export function isUserAllowedForWhatsAppReminders(user) {
  // The test allowlist may bypass the production auto-send flag, but it must
  // never bypass the user's Premium subscription requirement.
  if (!isWhatsAppPlanEligible(user)) return false;
  const email = String(user.email || "").trim().toLowerCase();
  const allowlist = getWhatsAppTestAllowlist();
  if (allowlist.has(email)) return true;
  return isWhatsAppAutoRemindersEnabled();
}

function resolveWhatsAppDueInterval(doc, diffDays) {
  const configuredDays = [...new Set((doc.reminders?.days || []).map(Number))]
    .filter((day) => Number.isInteger(day) && day >= 0);

  const targetIntervals = new Set(configuredDays);
  if (targetIntervals.size === 0) {
    targetIntervals.add(30);
    targetIntervals.add(7);
    targetIntervals.add(2);
    targetIntervals.add(1);
  }

  return targetIntervals.has(diffDays) ? diffDays : undefined;
}

async function sendWhatsAppForDocument(doc, user, scheduledDay, diffDays, expiryKey) {
  const key = `${expiryKey}:${scheduledDay}`;
  const claimed = await Document.findOneAndUpdate(
    { _id: doc._id, "reminders.sentWhatsappKeys": { $ne: key } },
    { $addToSet: { "reminders.sentWhatsappKeys": key } },
    { new: true }
  );
  if (!claimed) return;

  const { category, text } = buildWhatsAppReminderMessage({
    user,
    doc,
    diffDays,
  });

  if (!user.phone || !String(user.phone).trim()) {
    await NotificationLog.create({
      userId: user._id,
      documentId: doc._id,
      channel: "whatsapp",
      category,
      recipientPhone: "",
      reminderKey: key,
      status: "skipped",
      attempts: 0,
      error: "User profile has no registered phone number.",
      sentAt: new Date(),
    }).catch(() => {});
    return;
  }

  if (!isWhatsAppConnected()) {
    // Release claim so reminder can be sent once WhatsApp reconnects
    await Document.updateOne(
      { _id: doc._id },
      { $pull: { "reminders.sentWhatsappKeys": key } }
    );
    await NotificationLog.create({
      userId: user._id,
      documentId: doc._id,
      channel: "whatsapp",
      category,
      recipientPhone: "",
      reminderKey: key,
      status: "failed",
      attempts: 0,
      error: "WhatsApp session is disconnected.",
      sentAt: new Date(),
    }).catch(() => {});
    return;
  }

  const result = await sendWhatsAppMessage({
    to: user.phone,
    text,
    maxRetries: 2,
  });

  await NotificationLog.create({
    userId: user._id,
    documentId: doc._id,
    channel: "whatsapp",
    category,
    recipientPhone: result.maskedPhone || "",
    reminderKey: key,
    status: result.sent ? "sent" : "failed",
    attempts: result.attempts || 1,
    messageId: result.messageId || null,
    error: result.sent ? null : result.error || "WhatsApp delivery failed.",
    sentAt: new Date(),
  }).catch((logErr) => {
    console.error("[WhatsApp] Failed to record NotificationLog:", logErr.message);
  });

  if (result.sent) {
    console.info(
      `[WhatsApp] Sent ${scheduledDay}-day ${category} reminder for document ${doc._id}.`
    );
  } else {
    await Document.updateOne(
      { _id: doc._id },
      { $pull: { "reminders.sentWhatsappKeys": key } }
    );
    console.error(
      `[WhatsApp] Could not send reminder for document ${doc._id}:`,
      result.error
    );
  }
}

async function dispatchDocument(doc, todayKey) {
  if (!doc || doc.status !== "active" || !doc.confirmed) return;
  const user = doc.userId;
  if (!user || user.status === "suspended") return;

  const diffDays = daysUntil(doc.expiryDate, todayKey);
  if (diffDays === null || diffDays < 0) return;

  const expiryKey = String(doc.expiryDate).slice(0, 10);

  // Email reminders (existing intervals)
  const selectedDays = [...new Set((doc.reminders?.days || []).map(Number))]
    .filter((day) => Number.isInteger(day) && day >= 0);
  const dueEmailDay = selectedDays.find((day) => diffDays === day || diffDays === day - 1);

  if (
    dueEmailDay !== undefined &&
    isResendConfigured() &&
    doc.reminders?.email &&
    user.email &&
    user.emailVerified !== false
  ) {
    await sendForDocument(doc, user, dueEmailDay, diffDays, expiryKey);
  }

  // WhatsApp reminders (30, 7, 1 days before expiry; restricted to test allowlist unless WHATSAPP_AUTO_REMINDERS=true)
  const dueWhatsappDay = resolveWhatsAppDueInterval(doc, diffDays);
  if (
    dueWhatsappDay !== undefined &&
    doc.reminders?.whatsapp === true &&
    isUserAllowedForWhatsAppReminders(user)
  ) {
    await sendWhatsAppForDocument(doc, user, dueWhatsappDay, diffDays, expiryKey);
  }
}

export async function dispatchDueReminderForDocument(documentId) {
  if (!isResendConfigured() && !isWhatsAppEnabled()) return;
  const doc = await Document.findById(documentId).populate({
    path: "userId",
    select: "name email phone planId status emailVerified",
  });
  await dispatchDocument(doc, dateKeyInTimeZone());
}

export async function runExpiryReminderSweep() {
  if (!isResendConfigured() && !isWhatsAppEnabled()) return;

  const docs = await Document.find({
    status: "active",
    confirmed: true,
    expiryDate: { $type: "string", $ne: "" },
    $or: [{ "reminders.email": true }, { "reminders.whatsapp": true }],
  }).populate({
    path: "userId",
    select: "name email phone planId status emailVerified",
  });
  const todayKey = dateKeyInTimeZone();

  for (const doc of docs) await dispatchDocument(doc, todayKey);
}

function millisecondsUntilNextMidnight() {
  const todayKey = dateKeyInTimeZone();
  const nextUtcMidnight = Date.parse(`${todayKey}T00:00:00Z`) + DAY_MS;
  const nextKolkataMidnight = nextUtcMidnight - (5 * 60 + 30) * 60 * 1000;
  return Math.max(1, nextKolkataMidnight - Date.now());
}

export function startExpiryReminderScheduler() {
  const pm2Instance = process.env.NODE_APP_INSTANCE;
  if (pm2Instance !== undefined && pm2Instance !== "" && pm2Instance !== "0") {
    console.info("[Reminders] Secondary PM2 worker detected; skipping scheduler.");
    return;
  }
  if (!isResendConfigured()) {
    console.warn("Expiry reminder emails are disabled: RESEND_API_KEY is not configured.");
  }
  const runAtNextDay = () => {
    const timer = setTimeout(async () => {
      try {
        await runExpiryReminderSweep();
      } catch (error) {
        console.error("Expiry reminder sweep failed:", error.message);
      }
      runAtNextDay();
    }, millisecondsUntilNextMidnight());
    timer.unref?.();
  };
  runExpiryReminderSweep().catch((error) => {
      console.error("Expiry reminder sweep failed:", error.message);
    });
  runAtNextDay();
}
