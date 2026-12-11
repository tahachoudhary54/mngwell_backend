import { Router } from "express";
import bcrypt from "bcryptjs";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { Invoice } from "../models/Invoice.js";
import { requireAuth, signToken } from "../middleware/auth.js";
import { TERMS_EFFECTIVE_DATE, TERMS_VERSION } from "../config/plans.js";

const router = Router();

function sanitizeUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    planId: user.planId,
    role: user.role,
    termsAcceptedVersion: user.termsAcceptedVersion,
    termsAcceptedAt: user.termsAcceptedAt,
    createdAt: user.createdAt,
  };
}

router.post("/signup", async (req, res, next) => {
  try {
    const { name, email, password, acceptedTerms } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: "Full name is required." });
    }
    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: "A valid email address is required." });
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
      passwordHash,
      planId: "free",
      role: "user",
      termsAcceptedVersion: TERMS_VERSION,
      termsEffectiveDate: TERMS_EFFECTIVE_DATE,
      termsAcceptedAt: new Date(),
    });

    await Folder.create({
      userId: newUser._id,
      name: "Personal Records",
      scope: "personal",
    });

    const token = signToken(newUser);
    return res.status(201).json({ token, user: sanitizeUser(newUser) });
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
    if (!user) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const valid = await bcrypt.compare(String(password), user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const token = signToken(user);
    return res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    return next(err);
  }
});

router.get("/me", requireAuth, (req, res) => {
  return res.json({ user: sanitizeUser(req.user) });
});

router.get("/export", requireAuth, async (req, res, next) => {
  try {
    const userId = req.user._id;
    const [folders, documents, invoices] = await Promise.all([
      Folder.find({ userId }).lean(),
      Document.find({ userId }).lean(),
      Invoice.find({ userId }).lean(),
    ]);
    return res.json({
      exportedAt: new Date().toISOString(),
      user: sanitizeUser(req.user),
      folders,
      documents,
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
