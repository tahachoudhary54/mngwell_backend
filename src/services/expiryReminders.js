import { Document } from "../models/Document.js";
import { isResendConfigured, sendExpiryReminderEmail } from "../config/email.js";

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

async function dispatchDocument(doc, todayKey) {
  if (!doc || doc.status !== "active" || !doc.confirmed || !doc.reminders?.email) return;
  const user = doc.userId;
  if (!user || user.status === "suspended" || !user.email || user.emailVerified === false) return;

  const diffDays = daysUntil(doc.expiryDate, todayKey);
  if (diffDays === null || diffDays < 0) return;

  const selectedDays = [...new Set((doc.reminders?.days || []).map(Number))]
    .filter((day) => Number.isInteger(day) && day >= 0);
  const dueDay = selectedDays.find((day) => diffDays === day || diffDays === day - 1);
  if (dueDay === undefined) return;

  await sendForDocument(doc, user, dueDay, diffDays, String(doc.expiryDate).slice(0, 10));
}

export async function dispatchDueReminderForDocument(documentId) {
  if (!isResendConfigured()) return;
  const doc = await Document.findById(documentId)
    .populate({ path: "userId", select: "name email status emailVerified" });
  await dispatchDocument(doc, dateKeyInTimeZone());
}

export async function runExpiryReminderSweep() {
  if (!isResendConfigured()) return;

  const docs = await Document.find({
    status: "active",
    confirmed: true,
    expiryDate: { $type: "string", $ne: "" },
    "reminders.email": true,
  }).populate({ path: "userId", select: "name email status emailVerified" });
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
  if (!isResendConfigured()) {
    console.warn("Expiry reminder emails are disabled: RESEND_API_KEY is not configured.");
    return;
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
