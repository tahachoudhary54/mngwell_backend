import { Router } from "express";
import mongoose from "mongoose";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { User } from "../models/User.js";
import { requireAuth } from "../middleware/auth.js";
import { PLANS } from "../config/plans.js";
import { hasActiveFamilyPlan } from "../services/familyAccess.js";
import {
  extractUnlockedFolderIds,
  recordSecurityLog,
  signFolderUnlockToken,
  verifyAssistantFolderGrant,
  verifyAiAccessToken,
  verifyUserSecurityPassword,
} from "../services/securityService.js";

const router = Router();
router.use(requireAuth);

async function blockExpiredFamilyWrite(req, res, folder) {
  if (!folder?.familyGroupId || (await hasActiveFamilyPlan(req.user))) return false;
  res.status(403).json({ error: "This family folder is read-only until the owner renews Premium.", readOnly: true, upgradeRequired: true });
  return true;
}

router.get("/", async (req, res, next) => {
  try {
    const plan = PLANS[req.user.planId] || PLANS.free;
    const folders = await Folder.find({ userId: req.user._id }).lean();
    const docs = await Document.find({
      userId: req.user._id,
      status: "active",
    })
      .select("folderId")
      .lean();
    const unlockedIds = extractUnlockedFolderIds(req, req.user);

    const enriched = folders.map((f) => {
      const id = String(f._id);
      const isProtected = Boolean(f.isProtected);
      return {
        ...f,
        id,
        isProtected,
        protectedAt: f.protectedAt || null,
        unlocked: !isProtected || unlockedIds.has(id),
        fileCount: docs.filter((d) => String(d.folderId) === id).length,
        fileLimit: plan.folderFileLimit,
      };
    });

    return res.json({ folders: enriched, planId: plan.id });
  } catch (err) {
    return next(err);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const { name, scope = "personal" } = req.body || {};
    const trimmed = String(name || "").trim();
    if (!trimmed) {
      return res.status(400).json({ error: "Folder name is required." });
    }

    if (scope === "family") return res.status(400).json({ error: "Family folders are a Premium feature. Create them through the Family Group workspace and select member access." });
    const plan = PLANS[req.user.planId] || PLANS.free;

    if (plan.folderCountLimit !== null) {
      const folderCount = await Folder.countDocuments({ userId: req.user._id });
      if (folderCount >= plan.folderCountLimit) {
        return res.status(403).json({
          error: `${plan.name} allows up to ${plan.folderCountLimit} folders. Remove a folder or upgrade your plan.`,
        });
      }
    }

    const folder = await Folder.create({
      userId: req.user._id,
      name: trimmed,
      scope: "personal",
    });

    return res.status(201).json({ folder });
  } catch (err) {
    return next(err);
  }
});

router.post("/:id/unlock", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid folder id." });
    }
    const folder = await Folder.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!folder) {
      return res.status(404).json({ error: "Folder not found." });
    }
    if (!folder.isProtected) {
      return res.json({ unlocked: true, folderId: String(folder._id), alreadyOpen: true });
    }

    const userWithSecret = await User.findById(req.user._id).select(
      "+securityPasswordHash"
    );
    if (!userWithSecret) {
      return res.status(404).json({ error: "Account not found." });
    }

    const check = await verifyUserSecurityPassword({
      userWithSecret,
      password: req.body?.password,
      req,
      targetType: "folder",
      targetId: folder._id,
      successEventType: "folder_unlocked",
      failureEventType: "folder_unlock_denied",
    });

    if (!check.ok) {
      return res.status(check.status).json({
        error: check.error,
        code: check.code,
        requiresSecuritySetup: Boolean(check.requiresSecuritySetup),
        remainingAttempts: check.remainingAttempts,
        retryAfterSeconds: check.retryAfterSeconds,
        lockedUntil: check.lockedUntil,
      });
    }

    const issued = signFolderUnlockToken(userWithSecret, folder._id);
    return res.json({
      unlocked: true,
      folderId: issued.folderId,
      folderToken: issued.token,
      expiresAt: issued.expiresAt,
      ttlSeconds: issued.ttlSeconds,
    });
  } catch (err) {
    return next(err);
  }
});

// A valid AI session was created only after the account security password was
// verified. Exchange that proof for a separate, short-lived grant scoped to
// this owned protected folder; never infer folder access from the AI token in
// document routes themselves.
router.post("/:id/assistant-unlock", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid folder id." });
    }

    if (!req.user.securityPasswordSetAt) {
      return res.status(403).json({
        error: "Create a MngWell Security Password before accessing protected documents.",
        code: "SECURITY_PASSWORD_NOT_SET",
      });
    }

    const aiToken = String(req.headers["x-security-token"] || "").trim();
    const aiAuthorization = verifyAiAccessToken(aiToken, req.user);
    if (!aiAuthorization.valid) {
      return res.status(403).json({
        error: "A valid AI security session is required to grant assistant access to this folder.",
        code: "SECURITY_VERIFICATION_REQUIRED",
        reason: aiAuthorization.reason,
      });
    }

    const grantIsValid = verifyAssistantFolderGrant(
      req.body?.grantToken,
      req.user,
      req.params.id,
      aiAuthorization.payload.jti
    );
    if (!grantIsValid) {
      return res.status(403).json({
        error: "A valid folder-specific assistant authorization is required.",
        code: "FOLDER_GRANT_REQUIRED",
      });
    }

    const folder = await Folder.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!folder) {
      return res.status(404).json({ error: "Folder not found." });
    }
    if (!folder.isProtected) {
      return res.json({
        unlocked: true,
        folderId: String(folder._id),
        alreadyOpen: true,
      });
    }

    const issued = signFolderUnlockToken(req.user, folder._id);
    await recordSecurityLog({
      userId: req.user._id,
      eventType: "folder_unlocked",
      status: "success",
      targetType: "folder",
      targetId: folder._id,
      req,
      details: "Protected folder granted to the assistant through an active AI security session.",
    });

    return res.json({
      unlocked: true,
      folderId: issued.folderId,
      folderToken: issued.token,
      expiresAt: issued.expiresAt,
      ttlSeconds: issued.ttlSeconds,
    });
  } catch (err) {
    return next(err);
  }
});

router.patch("/:id/protection", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid folder id." });
    }
    const { enabled, password } = req.body || {};
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ error: "Specify whether protection should be enabled." });
    }

    const folder = await Folder.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!folder) {
      return res.status(404).json({ error: "Folder not found." });
    }
    if (await blockExpiredFamilyWrite(req, res, folder)) return;

    const userWithSecret = await User.findById(req.user._id).select(
      "+securityPasswordHash"
    );
    if (!userWithSecret) {
      return res.status(404).json({ error: "Account not found." });
    }
    if (!userWithSecret.securityPasswordHash) {
      return res.status(403).json({
        error: "Create a MngWell Security Password in Security & Privacy Settings before protecting folders.",
        code: "SECURITY_PASSWORD_NOT_SET",
        requiresSecuritySetup: true,
      });
    }

    // Disabling protection on a protected folder always requires verifying the security password.
    if (!enabled && folder.isProtected) {
      const check = await verifyUserSecurityPassword({
        userWithSecret,
        password,
        req,
        targetType: "folder",
        targetId: folder._id,
        successEventType: "security_verify_success",
        failureEventType: "folder_unlock_denied",
      });
      if (!check.ok) {
        return res.status(check.status).json({
          error: check.error,
          code: check.code,
          remainingAttempts: check.remainingAttempts,
          retryAfterSeconds: check.retryAfterSeconds,
          lockedUntil: check.lockedUntil,
        });
      }
    }

    folder.isProtected = enabled;
    folder.protectedAt = enabled ? new Date() : null;
    await folder.save();

    await recordSecurityLog({
      userId: req.user._id,
      eventType: enabled ? "folder_protection_enabled" : "folder_protection_disabled",
      status: "success",
      targetType: "folder",
      targetId: folder._id,
      req,
      details: `${enabled ? "Enabled" : "Disabled"} password protection on folder "${folder.name}".`,
    });

    const unlockedIds = extractUnlockedFolderIds(req, req.user);
    return res.json({
      folder: {
        ...folder.toObject(),
        id: String(folder._id),
        unlocked: !folder.isProtected || unlockedIds.has(String(folder._id)),
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.patch("/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid folder id." });
    }
    const name = String(req.body?.name || "").trim();
    if (!name) {
      return res.status(400).json({ error: "Folder name is required." });
    }
    const existing = await Folder.findOne({ _id: req.params.id, userId: req.user._id });
    if (!existing) {
      return res.status(404).json({ error: "Folder not found." });
    }
    if (await blockExpiredFamilyWrite(req, res, existing)) return;
    const unlockedIds = extractUnlockedFolderIds(req, req.user);
    if (existing.isProtected && !unlockedIds.has(String(existing._id))) {
      await recordSecurityLog({
        userId: req.user._id,
        eventType: "protected_api_access_blocked",
        status: "blocked",
        targetType: "folder",
        targetId: existing._id,
        req,
        details: "Blocked rename attempt on locked protected folder.",
      });
      return res.status(403).json({
        error: "This folder is password-protected. Unlock it before renaming.",
        code: "FOLDER_LOCKED",
        folderId: String(existing._id),
      });
    }

    existing.name = name;
    await existing.save();
    return res.json({ folder: existing });
  } catch (err) {
    return next(err);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid folder id." });
    }
    const target = await Folder.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!target) {
      return res.status(404).json({ error: "Folder not found." });
    }
    if (await blockExpiredFamilyWrite(req, res, target)) return;
    const unlockedIds = extractUnlockedFolderIds(req, req.user);
    if (target.isProtected && !unlockedIds.has(String(target._id))) {
      await recordSecurityLog({
        userId: req.user._id,
        eventType: "protected_api_access_blocked",
        status: "blocked",
        targetType: "folder",
        targetId: target._id,
        req,
        details: "Blocked delete attempt on locked protected folder.",
      });
      return res.status(403).json({
        error: "This folder is password-protected. Unlock it before deleting.",
        code: "FOLDER_LOCKED",
        folderId: String(target._id),
      });
    }

    await Promise.all([
      Document.deleteMany({ folderId: target._id, userId: req.user._id }),
      Folder.deleteOne({ _id: target._id }),
    ]);

    return res.json({ deleted: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
