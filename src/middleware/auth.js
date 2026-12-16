import jwt from "jsonwebtoken";
import { User } from "../models/User.js";

const JWT_SECRET = process.env.JWT_SECRET || "dev-mngwell-secret-change-me";

export function signToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      email: user.email,
      role: user.role || "user",
      tokenVersion: Number(user.tokenVersion || 0),
    },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: "Authentication required." });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(payload.sub);
    if (!user) {
      return res.status(401).json({ error: "Account not found." });
    }
    if (user.emailVerified === false) {
      return res.status(403).json({ error: "Verify your email before accessing your account." });
    }
    if (user.status === "suspended") {
      return res.status(403).json({ error: "This account is suspended." });
    }
    if (Number(payload.tokenVersion || 0) !== Number(user.tokenVersion || 0)) {
      return res.status(401).json({ error: "This session has been signed out." });
    }
    if (
      user.planId === "premium" &&
      user.planExpiresAt &&
      new Date(user.planExpiresAt).getTime() <= Date.now()
    ) {
      user.planId = "free";
      user.planExpiresAt = null;
      await User.updateOne(
        { _id: user._id },
        { $set: { planId: "free", planExpiresAt: null } }
      );
    }
    req.user = user;
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired session token." });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ error: "Admin permission required." });
  }
  return next();
}
