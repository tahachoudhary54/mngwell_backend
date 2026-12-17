import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { Invoice } from "../models/Invoice.js";
import { AdminActivity } from "../models/AdminActivity.js";
import { requireAuth, signToken } from "../middleware/auth.js";
import { TERMS_EFFECTIVE_DATE, TERMS_VERSION } from "../config/plans.js";
import { sendAccountChangeCodeEmail, sendVerificationCodeEmail } from "../config/email.js";
import { extractUnlockedFolderIds } from "../services/securityService.js";

const router = Router();
const VERIFICATION_TTL_MS = 10 * 60 * 1000;
const VERIFICATION_RESEND_MS = 60 * 1000;
const VERIFICATION_MAX_ATTEMPTS = 5;
const VERIFICATION_SECRET = process.env.JWT_SECRET || "dev-mngwell-secret-change-me";

function hashVerificationCode(code) {
  return createHmac("sha256", VERIFICATION_SECRET).update(String(code)).digest("hex");
}

async function sendVerificationCode(user) {
  const code = String(randomInt(100000, 1000000));
  const now = new Date();
  user.emailVerificationCodeHash = hashVerificationCode(code);
  user.emailVerificationExpiresAt = new Date(now.getTime() + VERIFICATION_TTL_MS);
  user.emailVerificationSentAt = now;
  user.emailVerificationAttempts = 0;
  await user.save();
  try {
    await sendVerificationCodeEmail({ to: user.email, userName: user.name, code });
    return true;
  } catch (error) {
    user.emailVerificationSentAt = null;
    await user.save();
    console.error("Could not send signup verification email:", error.message);
    return false;
  }
}

function sanitizeUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    planId: user.planId,
    planExpiresAt: user.planExpiresAt || null,
    role: user.role,
    status: user.status || "active",
    phone: user.phone || "",
    hasSecurityPassword: Boolean(user.securityPasswordSetAt),
    securityPasswordSetAt: user.securityPasswordSetAt || null,
    termsAcceptedVersion: user.termsAcceptedVersion,
    termsAcceptedAt: user.termsAcceptedAt,
    createdAt: user.createdAt,
  };
}

router.post("/signup", async (req, res, next) => {
  try {
    const { name, email, phone, password, acceptedTerms } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: "Full name is required." });
    }
    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: "A valid email address is required." });
    }
    const normalizedPhone = String(phone || "").trim();
    if (normalizedPhone && !/^\d{10}$/.test(normalizedPhone)) {
      return res.status(400).json({ error: "Phone number must be exactly 10 digits." });
    }
    if (!password || String(password).length < 8) {
      return res
        .status(400)
        .json({ error: "Password must be at least 8 characters long." });
    }
    if (acceptedTerms !== true) {
      return res.status(400).json({
        error: "You must review and accept the Terms & Conditions to sign up.",
      });
    }

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res
        .status(409)
        .json({ error: "An account with this email already exists." });
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    const newUser = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      phone: normalizedPhone,
      passwordHash,
      planId: "free",
      role: "user",
      termsAcceptedVersion: TERMS_VERSION,
      termsEffectiveDate: TERMS_EFFECTIVE_DATE,
      termsAcceptedAt: new Date(),
      emailVerified: false,
    });

    await Folder.create({
      userId: newUser._id,
      name: "Personal Records",
      scope: "personal",
    });

    const emailSent = await sendVerificationCode(newUser);
    return res.status(201).json({
      verificationRequired: true,
      deliveryStatus: emailSent ? "sent" : "failed",
      email: newUser.email,
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/login", async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    const normalizedEmail = String(email || "").trim().toLowerCase();

    if (!normalizedEmail || !password) {
      return res.status(400).json({ error: "Email and password are required." });
    }

    const user = await User.findOne({ email: normalizedEmail });
    if (!user || user.status === "suspended") {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    if (!user.passwordHash) {
      return res.status(400).json({
        error: "This account uses Google Sign-In. Click Continue with Google.",
      });
    }

    const valid = await bcrypt.compare(String(password), user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    if (user.emailVerified === false) {
      return res.status(403).json({ error: "Verify your email before signing in.", code: "EMAIL_NOT_VERIFIED" });
    }

    if (user.role === "admin") {
      await AdminActivity.create({
        adminId: user._id,
        adminName: user.name,
        adminEmail: user.email,
        action: "admin_login",
        targetType: "session",
        summary: "Administrator signed in.",
      });
    }

    const token = signToken(user);
    return res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    return next(err);
  }
});

router.post("/verify-email", async (req, res, next) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const code = String(req.body?.code || "").trim();
    if (!email || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: "Enter the six-digit verification code." });
    }
    const user = await User.findOne({ email }).select("+emailVerificationCodeHash +emailVerificationExpiresAt +emailVerificationAttempts");
    if (!user || user.emailVerified !== false || !user.emailVerificationCodeHash) {
      return res.status(400).json({ error: "This code is invalid or has expired. Request a new code." });
    }
    if (user.emailVerificationAttempts >= VERIFICATION_MAX_ATTEMPTS) {
      return res.status(429).json({ error: "Too many incorrect attempts. Request a new code to try again." });
    }
    if (!user.emailVerificationExpiresAt || user.emailVerificationExpiresAt.getTime() <= Date.now()) {
      return res.status(400).json({ error: "This code has expired. Request a new code." });
    }
    const submittedHash = Buffer.from(hashVerificationCode(code), "hex");
    const storedHash = Buffer.from(user.emailVerificationCodeHash, "hex");
    const isValid = submittedHash.length === storedHash.length && timingSafeEqual(submittedHash, storedHash);
    if (!isValid) {
      user.emailVerificationAttempts += 1;
      await user.save();
      return res.status(400).json({ error: "That code is incorrect. Check it and try again." });
    }

    user.emailVerified = true;
    user.emailVerificationCodeHash = undefined;
    user.emailVerificationExpiresAt = undefined;
    user.emailVerificationSentAt = undefined;
    user.emailVerificationAttempts = 0;
    await user.save();
    return res.json({ token: signToken(user), user: sanitizeUser(user) });
  } catch (err) { return next(err); }
});

router.post("/resend-verification", async (req, res, next) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Enter a valid email address." });
    }
    const user = await User.findOne({ email }).select("name email emailVerified +emailVerificationSentAt +emailVerificationCodeHash +emailVerificationExpiresAt +emailVerificationAttempts");
    if (!user || user.emailVerified !== false) return res.json({ sent: true });
    const elapsed = user.emailVerificationSentAt ? Date.now() - user.emailVerificationSentAt.getTime() : VERIFICATION_RESEND_MS;
    if (elapsed < VERIFICATION_RESEND_MS) {
      const waitSeconds = Math.ceil((VERIFICATION_RESEND_MS - elapsed) / 1000);
      return res.status(429).json({ error: `Please wait ${waitSeconds} seconds before requesting another code.` });
    }
    const sent = await sendVerificationCode(user);
    if (!sent) return res.status(503).json({ error: "We could not send the code right now. Check your email service configuration and try again." });
    return res.json({ sent: true });
  } catch (err) { return next(err); }
});

function resolveSafeReturnOrigin(rawOrigin) {
  const fallback = "http://localhost:3000";
  if (!rawOrigin) return fallback;
  try {
    const parsed = new URL(rawOrigin);
    const allowed = (process.env.CORS_ORIGIN || "http://localhost:3000,https://mngwell.xyz")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(parsed.origin);
    if (isLocal || allowed.includes(parsed.origin)) {
      return parsed.origin;
    }
  } catch {
    // ignore malformed URL
  }
  return fallback;
}

function resolveSafeMobileRedirect(rawRedirect) {
  if (!rawRedirect) return null;
  const trimmed = String(rawRedirect).trim();
  if (!trimmed || trimmed.length > 300) return null;
  try {
    const parsed = new URL(trimmed);
    const scheme = parsed.protocol.replace(":", "").toLowerCase();
    if (scheme === "mngwell" || scheme === "exp" || scheme === "exps") {
      return trimmed;
    }
  } catch {
    // ignore malformed mobile redirect URI
  }
  return null;
}

function appendQueryParam(baseUrl, key, value) {
  const sep = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

function buildOAuthErrorRedirect({ mobileRedirect, returnTo, message }) {
  if (mobileRedirect) {
    return appendQueryParam(mobileRedirect, "oauthError", message);
  }
  return `${returnTo}/login?oauthError=${encodeURIComponent(message)}`;
}

function sendMobileOAuthHandoff(res, targetUrl, isError = false) {
  const safeJsonUrl = JSON.stringify(String(targetUrl || ""));
  const safeHref = String(targetUrl || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return res.status(200).type("html").send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Returning to MngWell...</title>
  <style>
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#061331; color:#fff; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px; text-align:center; }
    .card { max-width:360px; width:100%; background:#071A42; border:1px solid rgba(255,255,255,0.12); border-radius:16px; padding:28px 20px; }
    h1 { font-size:18px; margin:0 0 8px; }
    p { font-size:14px; color:#CBD5E1; margin:0 0 20px; line-height:1.45; }
    a.btn { display:inline-block; background:#1557E8; color:#fff; text-decoration:none; font-weight:600; font-size:15px; padding:12px 22px; border-radius:10px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${isError ? "Sign-In Issue" : "Sign-In Successful"}</h1>
    <p>${isError ? "Returning to MngWell..." : "Opening MngWell app. Tap below if it does not open automatically."}</p>
    <a class="btn" href="${safeHref}">Open MngWell</a>
  </div>
  <script>
    (function () {
      var target = ${safeJsonUrl};
      window.location.replace(target);
    })();
  </script>
</body>
</html>`);
}

function resolveGoogleCallbackUrl(req) {
  const configured = (
    process.env.GOOGLE_CALLBACK_URLS ||
    process.env.GOOGLE_CALLBACK_URL ||
    ""
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const fallback =
    configured[0] || "http://localhost:5030/api/auth/google/callback";

  const rawHost = String(
    req.get("x-forwarded-host") || req.get("host") || ""
  )
    .split(",")[0]
    .trim();

  if (!rawHost) return fallback;

  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(rawHost)) {
    return `http://${rawHost}/api/auth/google/callback`;
  }

  const matchedConfigured = configured.find((url) => {
    try {
      return new URL(url).host.toLowerCase() === rawHost.toLowerCase();
    } catch {
      return false;
    }
  });
  if (matchedConfigured) return matchedConfigured;

  if (/^(api\.)?mngwell\.xyz$/i.test(rawHost)) {
    return `https://${rawHost}/api/auth/google/callback`;
  }

  return fallback;
}

router.get("/google", (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const callbackUrl = resolveGoogleCallbackUrl(req);
  const returnTo = resolveSafeReturnOrigin(String(req.query.returnTo || ""));
  const mobileRedirect = resolveSafeMobileRedirect(req.query.mobileRedirect);

  if (!clientId || !clientSecret) {
    return res.redirect(
      buildOAuthErrorRedirect({
        mobileRedirect,
        returnTo,
        message:
          "Google OAuth is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to mng_backend/.env.",
      })
    );
  }

  const state = jwt.sign(
    mobileRedirect ? { returnTo, mobileRedirect } : { returnTo },
    VERIFICATION_SECRET,
    { expiresIn: "10m" }
  );
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl,
    response_type: "code",
    scope: "openid email profile",
    access_type: "online",
    prompt: "select_account",
    state,
  });

  return res.redirect(
    `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
  );
});

router.get("/google/callback", async (req, res) => {
  const { code, state, error } = req.query;
  let returnTo = "http://localhost:3000";
  let mobileRedirect = null;

  if (state) {
    try {
      const decoded = jwt.verify(String(state), VERIFICATION_SECRET);
      returnTo = resolveSafeReturnOrigin(decoded.returnTo);
      mobileRedirect = resolveSafeMobileRedirect(decoded.mobileRedirect);
    } catch {
      return res.redirect(
        buildOAuthErrorRedirect({
          mobileRedirect,
          returnTo,
          message: "Google sign-in session expired. Please try again.",
        })
      );
    }
  }

  if (error || !code) {
    return res.redirect(
      buildOAuthErrorRedirect({
        mobileRedirect,
        returnTo,
        message: "Google sign-in was cancelled or denied.",
      })
    );
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const callbackUrl = resolveGoogleCallbackUrl(req);

  if (!clientId || !clientSecret) {
    return res.redirect(
      buildOAuthErrorRedirect({
        mobileRedirect,
        returnTo,
        message: "Google OAuth is not configured on the server.",
      })
    );
  }

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: String(code),
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUrl,
        grant_type: "authorization_code",
      }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(
        tokenData.error_description || "Failed to exchange Google OAuth code."
      );
    }

    const profileRes = await fetch(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
    );
    const profile = await profileRes.json();
    if (!profileRes.ok || !profile.email) {
      throw new Error("Could not read your Google email address.");
    }

    const normalizedEmail = String(profile.email).trim().toLowerCase();
    let user = await User.findOne({ email: normalizedEmail });

    if (user) {
      if (user.status === "suspended") {
        return res.redirect(
          `${returnTo}/login?oauthError=${encodeURIComponent(
            "This account is suspended."
          )}`
        );
      }
      if (!user.googleId) user.googleId = String(profile.id);
      if (user.emailVerified === false) user.emailVerified = true;
      await user.save();
    } else {
      user = await User.create({
        name: String(profile.name || normalizedEmail.split("@")[0]).trim(),
        email: normalizedEmail,
        authProvider: "google",
        googleId: String(profile.id),
        planId: "free",
        role: "user",
        emailVerified: true,
        termsAcceptedVersion: TERMS_VERSION,
        termsEffectiveDate: TERMS_EFFECTIVE_DATE,
        termsAcceptedAt: new Date(),
      });

      await Folder.create({
        userId: user._id,
        name: "Personal Records",
        scope: "personal",
      });
    }

    const appToken = signToken(user);
    if (mobileRedirect) {
      return sendMobileOAuthHandoff(
        res,
        appendQueryParam(mobileRedirect, "token", appToken),
        false
      );
    }
    return res.redirect(
      `${returnTo}/auth/google/callback?token=${encodeURIComponent(appToken)}`
    );
  } catch (err) {
    const errorRedirect = buildOAuthErrorRedirect({
      mobileRedirect,
      returnTo,
      message: err.message || "Google sign-in failed.",
    });
    if (mobileRedirect) {
      return sendMobileOAuthHandoff(res, errorRedirect, true);
    }
    return res.redirect(errorRedirect);
  }
});

router.get("/me", requireAuth, (req, res) => {
  return res.json({ user: sanitizeUser(req.user) });
});

router.patch("/me", requireAuth, async (req, res, next) => {
  try {
    const { name, phone } = req.body || {};
    if (name === undefined && phone === undefined) {
      return res.status(400).json({ error: "Provide name or phone to update." });
    }
    if (name !== undefined) {
      const trimmedName = String(name).trim();
      if (!trimmedName) {
        return res.status(400).json({ error: "Name cannot be empty." });
      }
      req.user.name = trimmedName;
    }
    if (phone !== undefined) {
      req.user.phone = String(phone).trim();
    }
    await req.user.save();
    return res.json({ user: sanitizeUser(req.user) });
  } catch (err) {
    return next(err);
  }
});

router.post("/account-otp/send", requireAuth, async (req, res, next) => {
  try {
    const enteredEmail = String(req.body?.currentEmail || "").trim().toLowerCase();
    if (!enteredEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(enteredEmail)) {
      return res.status(400).json({ error: "Enter your currently logged-in email address." });
    }
    if (enteredEmail !== String(req.user.email || "").trim().toLowerCase()) {
      return res.status(400).json({ error: "Entered email does not match your logged-in account email." });
    }

    const user = await User.findById(req.user._id).select(
      "name email +accountChangeSentAt +accountChangeCodeHash +accountChangeExpiresAt +accountChangeAttempts"
    );
    if (!user) {
      return res.status(404).json({ error: "Account not found." });
    }

    const elapsed = user.accountChangeSentAt
      ? Date.now() - user.accountChangeSentAt.getTime()
      : VERIFICATION_RESEND_MS;
    if (elapsed < VERIFICATION_RESEND_MS) {
      const waitSeconds = Math.ceil((VERIFICATION_RESEND_MS - elapsed) / 1000);
      return res.status(429).json({
        error: `Please wait ${waitSeconds} seconds before requesting another code.`,
      });
    }

    const code = String(randomInt(100000, 1000000));
    const now = new Date();
    user.accountChangeCodeHash = hashVerificationCode(code);
    user.accountChangeExpiresAt = new Date(now.getTime() + VERIFICATION_TTL_MS);
    user.accountChangeSentAt = now;
    user.accountChangeAttempts = 0;
    await user.save();

    try {
      await sendAccountChangeCodeEmail({ to: user.email, userName: user.name, code });
    } catch (error) {
      user.accountChangeSentAt = null;
      await user.save();
      console.error("Could not send account change OTP email:", error.message);
      return res.status(503).json({
        error: "We could not send the verification code right now. Please try again.",
      });
    }

    return res.json({ sent: true });
  } catch (err) {
    return next(err);
  }
});

router.post("/account-otp/verify-update", requireAuth, async (req, res, next) => {
  try {
    const code = String(req.body?.code || "").trim();
    const rawNewEmail = req.body?.newEmail;
    const rawNewPassword = req.body?.newPassword;

    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: "Enter the six-digit verification code." });
    }

    const hasNewEmail = rawNewEmail !== undefined && String(rawNewEmail).trim() !== "";
    const hasNewPassword = rawNewPassword !== undefined && String(rawNewPassword) !== "";
    if (!hasNewEmail && !hasNewPassword) {
      return res.status(400).json({ error: "Enter a new email address or a new password." });
    }

    const user = await User.findById(req.user._id).select(
      "+accountChangeCodeHash +accountChangeExpiresAt +accountChangeAttempts +passwordHash"
    );
    if (!user || !user.accountChangeCodeHash) {
      return res.status(400).json({ error: "This code is invalid or has expired. Request a new code." });
    }
    if (user.accountChangeAttempts >= VERIFICATION_MAX_ATTEMPTS) {
      return res.status(429).json({ error: "Too many incorrect attempts. Request a new code to try again." });
    }
    if (!user.accountChangeExpiresAt || user.accountChangeExpiresAt.getTime() <= Date.now()) {
      return res.status(400).json({ error: "This code has expired. Request a new code." });
    }

    const submittedHash = Buffer.from(hashVerificationCode(code), "hex");
    const storedHash = Buffer.from(user.accountChangeCodeHash, "hex");
    const isValid =
      submittedHash.length === storedHash.length && timingSafeEqual(submittedHash, storedHash);
    if (!isValid) {
      user.accountChangeAttempts += 1;
      await user.save();
      return res.status(400).json({ error: "That code is incorrect. Check it and try again." });
    }

    if (hasNewEmail) {
      const normalizedNewEmail = String(rawNewEmail).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedNewEmail)) {
        return res.status(400).json({ error: "Enter a valid new email address." });
      }
      if (normalizedNewEmail !== user.email) {
        const existing = await User.exists({
          email: normalizedNewEmail,
          _id: { $ne: user._id },
        });
        if (existing) {
          return res.status(409).json({ error: "An account with that email already exists." });
        }
        user.email = normalizedNewEmail;
      }
    }

    if (hasNewPassword) {
      const pwd = String(rawNewPassword);
      if (pwd.length < 8) {
        return res.status(400).json({ error: "Password must be at least 8 characters." });
      }
      user.passwordHash = await bcrypt.hash(pwd, 10);
      user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    }

    user.accountChangeCodeHash = undefined;
    user.accountChangeExpiresAt = undefined;
    user.accountChangeSentAt = undefined;
    user.accountChangeAttempts = 0;
    await user.save();

    return res.json({
      token: signToken(user),
      user: sanitizeUser(user),
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/export", requireAuth, async (req, res, next) => {
  try {
    const userId = req.user._id;
    const [folders, documents, invoices] = await Promise.all([
      Folder.find({ userId }).lean(),
      Document.find({ userId }).lean(),
      Invoice.find({ userId }).lean(),
    ]);
    const unlockedIds = extractUnlockedFolderIds(req, req.user);
    const lockedFolderIds = new Set(
      folders
        .filter((f) => f.isProtected && !unlockedIds.has(String(f._id)))
        .map((f) => String(f._id))
    );
    const accessibleDocuments = documents.filter(
      (d) => !lockedFolderIds.has(String(d.folderId))
    );
    return res.json({
      exportedAt: new Date().toISOString(),
      user: sanitizeUser(req.user),
      folders,
      documents: accessibleDocuments,
      excludedLockedFolderIds: [...lockedFolderIds],
      invoices,
    });
  } catch (err) {
    return next(err);
  }
});

router.delete("/me", requireAuth, async (req, res, next) => {
  try {
    const userId = req.user._id;
    await Promise.all([
      Document.deleteMany({ userId }),
      Folder.deleteMany({ userId }),
      Invoice.deleteMany({ userId }),
      User.deleteOne({ _id: userId }),
    ]);
    return res.json({ deleted: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
