import { Router } from "express";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { SecurityLog } from "../models/SecurityLog.js";
import { requireAuth } from "../middleware/auth.js";
import { isResendConfigured, sendSecurityRecoveryCodeEmail } from "../config/email.js";
import {
  AI_ACCESS_TTL_SECONDS,
  AI_SESSION_PRESET_SECONDS,
  FOLDER_UNLOCK_TTL_SECONDS,
  MAX_AI_SESSION_SECONDS,
  MAX_SECURITY_FAILED_ATTEMPTS,
  MIN_AI_SESSION_SECONDS,
  RECOVERY_CODE_TTL_MS,
  RECOVERY_MAX_ATTEMPTS,
  RECOVERY_RESEND_COOLDOWN_MS,
  SECURITY_LOCKOUT_MS,
  SECURITY_MIN_PASSWORD_LENGTH,
  checkSlidingRateLimit,
  extractUnlockedFolderIds,
  generateRecoveryKey,
  generateRecoveryOtpCode,
  getClientIp,
  getLockoutRemainingSeconds,
  hashRecoveryOtp,
  hashSecuritySecret,
  matchesLoginPassword,
  normalizeRecoveryKey,
  normalizeSessionDurationSeconds,
  recordSecurityLog,
  signAiAccessToken,
  verifyAiAccessToken,
  verifyRecoveryOtpHash,
  verifySecuritySecret,
  verifyUserSecurityPassword,
} from "../services/securityService.js";

const router = Router();
router.use(requireAuth);

async function buildSecurityStatus(req, userDoc) {
  const folders = await Folder.find({ userId: userDoc._id })
    .select("name scope isProtected protectedAt")
    .lean();
  const unlockedIds = extractUnlockedFolderIds(req, userDoc);
  const protectedFolders = folders
    .filter((f) => f.isProtected)
    .map((f) => ({
      id: String(f._id),
      name: f.name,
      scope: f.scope,
      protectedAt: f.protectedAt,
      unlocked: unlockedIds.has(String(f._id)),
    }));
  const lockoutRemainingSeconds = getLockoutRemainingSeconds(userDoc);
  const aiSessionDurationSeconds = normalizeSessionDurationSeconds(
    userDoc.aiSessionDurationSeconds ?? AI_ACCESS_TTL_SECONDS
  );
  const rawToken = String(req?.headers?.["x-security-token"] || "").trim();
  const tokenCheck = rawToken ? verifyAiAccessToken(rawToken, userDoc) : { valid: false };
  const sessionExpiresAtMs = userDoc.activeAiSession?.expiresAt
    ? new Date(userDoc.activeAiSession.expiresAt).getTime()
    : 0;
  const aiSessionActive =
    tokenCheck.valid && sessionExpiresAtMs > Date.now();
  const aiSessionRemainingSeconds = aiSessionActive
    ? Math.max(0, Math.ceil((sessionExpiresAtMs - Date.now()) / 1000))
    : 0;

  return {
    hasSecurityPassword: Boolean(userDoc.securityPasswordSetAt),
    securityPasswordSetAt: userDoc.securityPasswordSetAt || null,
    hasRecoveryKey: Boolean(userDoc.securityRecoveryKeyCreatedAt),
    securityRecoveryKeyCreatedAt: userDoc.securityRecoveryKeyCreatedAt || null,
    failedAttempts: Number(userDoc.securityFailedAttempts || 0),
    maxFailedAttempts: MAX_SECURITY_FAILED_ATTEMPTS,
    lockedUntil: lockoutRemainingSeconds > 0 ? userDoc.securityLockedUntil : null,
    lockoutRemainingSeconds,
    isLockedOut: lockoutRemainingSeconds > 0,
    protectedFoldersCount: protectedFolders.length,
    totalFoldersCount: folders.length,
    protectedFolders,
    hashingAlgorithm: "Argon2id",
    aiTokenTtlSeconds: aiSessionDurationSeconds,
    aiSessionDurationSeconds,
    aiSessionPresets: AI_SESSION_PRESET_SECONDS,
    aiSession: {
      active: aiSessionActive,
      expiresAt: aiSessionActive ? userDoc.activeAiSession.expiresAt : null,
      remainingSeconds: aiSessionRemainingSeconds,
      durationSeconds: aiSessionActive
        ? Number(userDoc.activeAiSession.durationSeconds || aiSessionDurationSeconds)
        : aiSessionDurationSeconds,
    },
    folderTokenTtlSeconds: FOLDER_UNLOCK_TTL_SECONDS,
    emailRecoveryAvailable: isResendConfigured(),
  };
}

router.get("/status", async (req, res, next) => {
  try {
    const status = await buildSecurityStatus(req, req.user);
    return res.json(status);
  } catch (err) {
    return next(err);
  }
});

router.get("/logs", async (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query?.limit || 40)));
    const logs = await SecurityLog.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();
    return res.json({
      logs: logs.map((entry) => ({
        id: String(entry._id),
        eventType: entry.eventType,
        status: entry.status,
        targetType: entry.targetType,
        targetId: entry.targetId,
        details: entry.details,
        createdAt: entry.createdAt,
      })),
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/password", async (req, res, next) => {
  try {
    const { password, confirmPassword } = req.body || {};
    const userWithSecrets = await User.findById(req.user._id).select(
      "+securityPasswordHash +securityRecoveryKeyHash"
    );
    if (!userWithSecrets) {
      return res.status(404).json({ error: "Account not found." });
    }
    if (userWithSecrets.securityPasswordHash) {
      return res.status(409).json({
        error: "A security password is already configured. Use Change Security Password instead.",
      });
    }

    if (typeof password !== "string" || password.length < SECURITY_MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `Security password must be at least ${SECURITY_MIN_PASSWORD_LENGTH} characters long.`,
      });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ error: "Security password and confirmation do not match." });
    }
    if (await matchesLoginPassword(password, userWithSecrets.passwordHash)) {
      return res.status(400).json({
        error: "Your security password must be separate and different from your regular login password.",
      });
    }

    const recoveryKey = generateRecoveryKey();
    const [passwordHash, recoveryHash] = await Promise.all([
      hashSecuritySecret(password),
      hashSecuritySecret(normalizeRecoveryKey(recoveryKey)),
    ]);

    const now = new Date();
    userWithSecrets.securityPasswordHash = passwordHash;
    userWithSecrets.securityPasswordSetAt = now;
    userWithSecrets.securityPasswordVersion = Number(userWithSecrets.securityPasswordVersion || 0) + 1;
    userWithSecrets.securityRecoveryKeyHash = recoveryHash;
    userWithSecrets.securityRecoveryKeyCreatedAt = now;
    userWithSecrets.securityFailedAttempts = 0;
    userWithSecrets.securityLockedUntil = null;
    await userWithSecrets.save();

    await recordSecurityLog({
      userId: userWithSecrets._id,
      eventType: "security_password_created",
      status: "success",
      targetType: "security",
      req,
      details: "Security password created with Argon2id verifier and backup recovery key.",
    });

    const status = await buildSecurityStatus(req, userWithSecrets);
    return res.status(201).json({
      created: true,
      recoveryKey,
      status,
    });
  } catch (err) {
    return next(err);
  }
});

router.patch("/password", async (req, res, next) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};
    const userWithSecrets = await User.findById(req.user._id).select(
      "+securityPasswordHash"
    );
    if (!userWithSecrets) {
      return res.status(404).json({ error: "Account not found." });
    }

    const check = await verifyUserSecurityPassword({
      userWithSecret: userWithSecrets,
      password: currentPassword,
      req,
      targetType: "security",
      successEventType: "security_verify_success",
      failureEventType: "security_verify_failed",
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

    if (typeof newPassword !== "string" || newPassword.length < SECURITY_MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `New security password must be at least ${SECURITY_MIN_PASSWORD_LENGTH} characters long.`,
      });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: "New security password and confirmation do not match." });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({
        error: "Choose a new security password that differs from your current one.",
      });
    }
    if (await matchesLoginPassword(newPassword, userWithSecrets.passwordHash)) {
      return res.status(400).json({
        error: "Your security password must be separate and different from your regular login password.",
      });
    }

    userWithSecrets.securityPasswordHash = await hashSecuritySecret(newPassword);
    userWithSecrets.securityPasswordSetAt = new Date();
    userWithSecrets.securityPasswordVersion =
      Number(userWithSecrets.securityPasswordVersion || 0) + 1;
    userWithSecrets.activeAiSession = {
      jti: null,
      expiresAt: null,
      durationSeconds: null,
      createdAt: null,
    };
    userWithSecrets.securityFailedAttempts = 0;
    userWithSecrets.securityLockedUntil = null;
    await userWithSecrets.save();

    await recordSecurityLog({
      userId: userWithSecrets._id,
      eventType: "security_password_changed",
      status: "success",
      targetType: "security",
      req,
      details: "Security password rotated; previous short-lived authorizations revoked.",
    });

    const status = await buildSecurityStatus(req, userWithSecrets);
    return res.json({ changed: true, status });
  } catch (err) {
    return next(err);
  }
});

router.post("/verify", async (req, res, next) => {
  try {
    const { password } = req.body || {};
    const userWithSecrets = await User.findById(req.user._id).select(
      "+securityPasswordHash"
    );
    if (!userWithSecrets) {
      return res.status(404).json({ error: "Account not found." });
    }

    const check = await verifyUserSecurityPassword({
      userWithSecret: userWithSecrets,
      password,
      req,
      targetType: "ai_assistant",
      successEventType: "ai_document_access_granted",
      failureEventType: "ai_document_access_denied",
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

    const issued = signAiAccessToken(
      userWithSecrets,
      userWithSecrets.aiSessionDurationSeconds
    );
    userWithSecrets.activeAiSession = {
      jti: issued.jti,
      expiresAt: new Date(issued.expiresAt),
      durationSeconds: issued.ttlSeconds,
      createdAt: new Date(),
    };
    await userWithSecrets.save();

    return res.json({
      verified: true,
      aiToken: issued.token,
      expiresAt: issued.expiresAt,
      ttlSeconds: issued.ttlSeconds,
      durationSeconds: issued.ttlSeconds,
    });
  } catch (err) {
    return next(err);
  }
});

router.patch("/session-settings", async (req, res, next) => {
  try {
    const rawDurationSeconds =
      req.body?.durationSeconds !== undefined
        ? Number(req.body.durationSeconds)
        : req.body?.durationMinutes !== undefined
        ? Number(req.body.durationMinutes) * 60
        : NaN;

    if (
      !Number.isFinite(rawDurationSeconds) ||
      rawDurationSeconds < MIN_AI_SESSION_SECONDS ||
      rawDurationSeconds > MAX_AI_SESSION_SECONDS
    ) {
      return res.status(400).json({
        error: `Session duration must be between ${MIN_AI_SESSION_SECONDS / 60} and ${
          MAX_AI_SESSION_SECONDS / 60
        } minutes.`,
      });
    }

    const durationSeconds = normalizeSessionDurationSeconds(rawDurationSeconds);
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ error: "Account not found." });

    user.aiSessionDurationSeconds = durationSeconds;
    await user.save();

    await recordSecurityLog({
      userId: user._id,
      eventType: "ai_session_duration_updated",
      status: "success",
      targetType: "security",
      req,
      details: `AI verification session duration updated to ${Math.round(
        durationSeconds / 60
      )} minute(s).`,
    });

    const status = await buildSecurityStatus(req, user);
    return res.json({
      updated: true,
      aiSessionDurationSeconds: durationSeconds,
      status,
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/end-session", async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ error: "Account not found." });

    user.activeAiSession = {
      jti: null,
      expiresAt: null,
      durationSeconds: null,
      createdAt: null,
    };
    await user.save();

    await recordSecurityLog({
      userId: user._id,
      eventType: "ai_session_ended",
      status: "success",
      targetType: "ai_assistant",
      req,
      details: "User manually ended the active AI document verification session.",
    });

    const status = await buildSecurityStatus(req, user);
    return res.json({ ended: true, status });
  } catch (err) {
    return next(err);
  }
});

router.post("/lock-all", async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ error: "Account not found." });

    user.securityPasswordVersion = Number(user.securityPasswordVersion || 0) + 1;
    user.activeAiSession = {
      jti: null,
      expiresAt: null,
      durationSeconds: null,
      createdAt: null,
    };
    await user.save();

    await recordSecurityLog({
      userId: user._id,
      eventType: "security_tokens_revoked",
      status: "success",
      targetType: "security",
      req,
      details: "All active AI and folder unlock authorizations were locked by the user.",
    });

    const status = await buildSecurityStatus(req, user);
    return res.json({ locked: true, status });
  } catch (err) {
    return next(err);
  }
});

router.post("/recovery-key/regenerate", async (req, res, next) => {
  try {
    const { password } = req.body || {};
    const userWithSecrets = await User.findById(req.user._id).select(
      "+securityPasswordHash +securityRecoveryKeyHash"
    );
    if (!userWithSecrets) {
      return res.status(404).json({ error: "Account not found." });
    }

    const check = await verifyUserSecurityPassword({
      userWithSecret: userWithSecrets,
      password,
      req,
      targetType: "recovery_key",
      successEventType: "security_verify_success",
      failureEventType: "security_verify_failed",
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

    const recoveryKey = generateRecoveryKey();
    userWithSecrets.securityRecoveryKeyHash = await hashSecuritySecret(
      normalizeRecoveryKey(recoveryKey)
    );
    userWithSecrets.securityRecoveryKeyCreatedAt = new Date();
    await userWithSecrets.save();

    await recordSecurityLog({
      userId: userWithSecrets._id,
      eventType: "security_recovery_key_regenerated",
      status: "success",
      targetType: "recovery_key",
      req,
      details: "Backup recovery key regenerated.",
    });

    return res.json({
      recoveryKey,
      securityRecoveryKeyCreatedAt: userWithSecrets.securityRecoveryKeyCreatedAt,
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/recovery/request", async (req, res, next) => {
  try {
    const ip = getClientIp(req);
    const rateCheck = checkSlidingRateLimit(
      `sec-rec-req:${String(req.user._id)}:${ip}`,
      5,
      15 * 60 * 1000
    );
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many recovery requests. Please wait ${Math.ceil(
          rateCheck.retryAfterSeconds / 60
        )} minute(s).`,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
      });
    }

    const user = await User.findById(req.user._id).select(
      "+securityPasswordHash +securityRecoveryCodeHash +securityRecoveryExpiresAt +securityRecoverySentAt +securityRecoveryAttempts"
    );
    if (!user) return res.status(404).json({ error: "Account not found." });
    if (!user.securityPasswordHash) {
      return res.status(400).json({
        error: "No security password has been created for this account yet.",
      });
    }

    if (!isResendConfigured()) {
      return res.status(503).json({
        error:
          "Email recovery delivery is not configured on this server. Use your Backup Recovery Key to reset your security password.",
        code: "EMAIL_DELIVERY_UNAVAILABLE",
      });
    }

    const elapsed = user.securityRecoverySentAt
      ? Date.now() - user.securityRecoverySentAt.getTime()
      : RECOVERY_RESEND_COOLDOWN_MS;
    if (elapsed < RECOVERY_RESEND_COOLDOWN_MS) {
      const waitSeconds = Math.ceil((RECOVERY_RESEND_COOLDOWN_MS - elapsed) / 1000);
      return res.status(429).json({
        error: `Please wait ${waitSeconds} seconds before requesting another recovery code.`,
      });
    }

    const code = generateRecoveryOtpCode();
    const now = new Date();
    user.securityRecoveryCodeHash = hashRecoveryOtp(code);
    user.securityRecoveryExpiresAt = new Date(now.getTime() + RECOVERY_CODE_TTL_MS);
    user.securityRecoverySentAt = now;
    user.securityRecoveryAttempts = 0;
    await user.save();

    await sendSecurityRecoveryCodeEmail({
      to: user.email,
      userName: user.name,
      code,
    });

    await recordSecurityLog({
      userId: user._id,
      eventType: "security_recovery_requested",
      status: "success",
      targetType: "recovery",
      req,
      details: `Security password recovery code sent to ${user.email}.`,
    });

    return res.json({
      sent: true,
      email: user.email,
      expiresInSeconds: Math.floor(RECOVERY_CODE_TTL_MS / 1000),
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/recovery/confirm", async (req, res, next) => {
  try {
    const ip = getClientIp(req);
    const rateCheck = checkSlidingRateLimit(
      `sec-rec-confirm:${String(req.user._id)}:${ip}`,
      8,
      15 * 60 * 1000
    );
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many recovery attempts. Please wait ${Math.ceil(
          rateCheck.retryAfterSeconds / 60
        )} minute(s).`,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
      });
    }

    const { method = "email", code, recoveryKey, newPassword, confirmPassword } =
      req.body || {};

    const user = await User.findById(req.user._id).select(
      "+securityPasswordHash +securityRecoveryKeyHash +securityRecoveryCodeHash +securityRecoveryExpiresAt +securityRecoveryAttempts"
    );
    if (!user) return res.status(404).json({ error: "Account not found." });
    if (!user.securityPasswordHash) {
      return res.status(400).json({
        error: "No security password exists yet. Create one directly.",
      });
    }

    const lockoutRemaining = getLockoutRemainingSeconds(user);
    if (lockoutRemaining > 0) {
      return res.status(429).json({
        error: `Security recovery is temporarily locked. Try again in ${Math.ceil(
          lockoutRemaining / 60
        )} minute(s).`,
        code: "SECURITY_LOCKED_OUT",
        retryAfterSeconds: lockoutRemaining,
      });
    }

    if (typeof newPassword !== "string" || newPassword.length < SECURITY_MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `New security password must be at least ${SECURITY_MIN_PASSWORD_LENGTH} characters long.`,
      });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: "New security password and confirmation do not match." });
    }
    if (await matchesLoginPassword(newPassword, user.passwordHash)) {
      return res.status(400).json({
        error: "Your security password must be separate and different from your regular login password.",
      });
    }

    let newRecoveryKey = null;

    if (method === "recoveryKey") {
      const normalized = normalizeRecoveryKey(recoveryKey);
      if (!normalized || !user.securityRecoveryKeyHash) {
        return res.status(400).json({ error: "Enter a valid backup recovery key." });
      }
      const keyValid = await verifySecuritySecret(normalized, user.securityRecoveryKeyHash);
      if (!keyValid) {
        user.securityFailedAttempts = Number(user.securityFailedAttempts || 0) + 1;
        user.securityLastFailedAt = new Date();
        if (user.securityFailedAttempts >= MAX_SECURITY_FAILED_ATTEMPTS) {
          user.securityLockedUntil = new Date(Date.now() + SECURITY_LOCKOUT_MS);
        }
        await user.save();
        await recordSecurityLog({
          userId: user._id,
          eventType: "security_recovery_failed",
          status: "failure",
          targetType: "recovery_key",
          req,
          details: "Incorrect backup recovery key submitted.",
        });
        return res.status(401).json({ error: "That backup recovery key is incorrect." });
      }

      newRecoveryKey = generateRecoveryKey();
      user.securityRecoveryKeyHash = await hashSecuritySecret(
        normalizeRecoveryKey(newRecoveryKey)
      );
      user.securityRecoveryKeyCreatedAt = new Date();
    } else {
      const cleanCode = String(code || "").trim();
      if (!/^\d{6}$/.test(cleanCode)) {
        return res.status(400).json({ error: "Enter the six-digit recovery code." });
      }
      if (!user.securityRecoveryCodeHash || !user.securityRecoveryExpiresAt) {
        return res.status(400).json({
          error: "No active recovery code found. Request a new code first.",
        });
      }
      if (Number(user.securityRecoveryAttempts || 0) >= RECOVERY_MAX_ATTEMPTS) {
        return res.status(429).json({
          error: "Too many incorrect recovery code attempts. Request a new code.",
        });
      }
      if (user.securityRecoveryExpiresAt.getTime() <= Date.now()) {
        return res.status(400).json({
          error: "This recovery code has expired. Request a new code.",
        });
      }
      if (!verifyRecoveryOtpHash(cleanCode, user.securityRecoveryCodeHash)) {
        user.securityRecoveryAttempts = Number(user.securityRecoveryAttempts || 0) + 1;
        await user.save();
        await recordSecurityLog({
          userId: user._id,
          eventType: "security_recovery_failed",
          status: "failure",
          targetType: "recovery_email",
          req,
          details: "Incorrect email recovery OTP submitted.",
        });
        return res.status(401).json({ error: "That recovery code is incorrect." });
      }
    }

    user.securityPasswordHash = await hashSecuritySecret(newPassword);
    user.securityPasswordSetAt = new Date();
    user.securityPasswordVersion = Number(user.securityPasswordVersion || 0) + 1;
    user.activeAiSession = {
      jti: null,
      expiresAt: null,
      durationSeconds: null,
      createdAt: null,
    };
    user.securityRecoveryCodeHash = undefined;
    user.securityRecoveryExpiresAt = undefined;
    user.securityRecoverySentAt = undefined;
    user.securityRecoveryAttempts = 0;
    user.securityFailedAttempts = 0;
    user.securityLockedUntil = null;
    await user.save();

    await recordSecurityLog({
      userId: user._id,
      eventType: "security_recovery_completed",
      status: "success",
      targetType: "recovery",
      req,
      details: `Security password recovered via ${method === "recoveryKey" ? "backup recovery key" : "email OTP"}.`,
    });

    const status = await buildSecurityStatus(req, user);
    return res.json({
      recovered: true,
      newRecoveryKey,
      status,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
