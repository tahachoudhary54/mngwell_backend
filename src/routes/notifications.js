import { Router } from "express";
import mongoose from "mongoose";
import { requireAuth } from "../middleware/auth.js";
import { Announcement } from "../models/Announcement.js";
import { Document } from "../models/Document.js";
import { Folder } from "../models/Folder.js";
import { FamilyGroup } from "../models/FamilyGroup.js";
import { extractUnlockedFolderIds } from "../services/securityService.js";

const router = Router();
router.use(requireAuth);

const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_TIME_ZONE = "Asia/Kolkata";

function todayInIndia() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: REMINDER_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function daysUntil(expiryDate, today) {
  const expiryKey = String(expiryDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryKey)) return null;
  const expiry = Date.parse(`${expiryKey}T00:00:00Z`);
  const current = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(expiry) || !Number.isFinite(current)) return null;
  return Math.round((expiry - current) / DAY_MS);
}

function reminderDate(expiryDate, scheduledDay) {
  const date = new Date(`${String(expiryDate).slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - scheduledDay);
  return date.toISOString().slice(0, 10);
}

router.get("/", async (req, res, next) => {
  try {
    const [announcements, docs, protectedFolders, familyGroups] = await Promise.all([
      Announcement.find({
        $or: [
          { audience: "all" },
          { audience: req.user.planId },
          { audience: "selected", recipientIds: req.user._id },
        ],
      }).select("title message type publishedAt").sort({ publishedAt: -1 }).limit(100).lean(),
      Document.find({
        userId: req.user._id,
        status: "active",
        confirmed: true,
        expiryDate: { $type: "string", $ne: "" },
        "reminders.inApp": true,
      }).select("title folderId expiryDate reminders.days").lean(),
      Folder.find({ userId: req.user._id, isProtected: true }).select("_id").lean(),
      mongoose.connection.readyState === 1 || Object.prototype.hasOwnProperty.call(FamilyGroup, "find")
        ? FamilyGroup.find({ members: { $elemMatch: { userId: req.user._id, status: "invited" } } })
          .populate("ownerId", "name email")
          .select("name ownerId members updatedAt")
          .sort({ updatedAt: -1 })
          .limit(50)
          .lean()
        : Promise.resolve([]),
    ]);
    const familyInvitations = familyGroups.flatMap((group) => {
      const invite = group.members.find((member) => String(member.userId) === String(req.user._id) && member.status === "invited");
      if (!invite || (invite.expiresAt && new Date(invite.expiresAt) <= new Date())) return [];
      return [{
        id: String(group._id),
        groupName: group.name,
        inviterName: group.ownerId?.name || "A MngWell member",
        invitedAt: invite.invitedAt,
        expiresAt: invite.expiresAt,
      }];
    });
    const unlockedIds = extractUnlockedFolderIds(req, req.user);
    const lockedFolderIds = new Set(
      protectedFolders
        .map((f) => String(f._id))
        .filter((id) => !unlockedIds.has(id))
    );
    const today = todayInIndia();
    const expiryReminders = docs.flatMap((doc) => {
      if (lockedFolderIds.has(String(doc.folderId))) return [];
      const daysLeft = daysUntil(doc.expiryDate, today);
      if (daysLeft === null || daysLeft < 0) return [];
      const scheduledDay = (doc.reminders?.days || []).map(Number).find(
        (day) => Number.isInteger(day) && day >= 0 && (daysLeft === day || daysLeft === day - 1)
      );
      if (scheduledDay === undefined) return [];
      return [{
        id: String(doc._id),
        title: doc.title,
        expiryDate: String(doc.expiryDate).slice(0, 10),
        daysLeft,
        scheduledDay,
        scheduledFor: reminderDate(doc.expiryDate, scheduledDay),
      }];
    }).sort((a, b) => b.scheduledFor.localeCompare(a.scheduledFor));
    return res.json({ announcements, expiryReminders, familyInvitations });
  } catch (err) { return next(err); }
});

export default router;
