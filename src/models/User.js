import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    phone: { type: String, trim: true, default: "" },
    passwordHash: { type: String, required: false },
    authProvider: { type: String, enum: ["local", "google"], default: "local" },
    googleId: { type: String, sparse: true },
    planId: { type: String, enum: ["free", "premium"], default: "free" },
    planExpiresAt: { type: Date, default: null },
    role: { type: String, enum: ["user", "admin"], default: "user" },
    status: { type: String, enum: ["active", "suspended"], default: "active", index: true },
    emailVerified: { type: Boolean, default: true, index: true },
    emailVerificationCodeHash: { type: String, select: false },
    emailVerificationExpiresAt: { type: Date, select: false },
    emailVerificationSentAt: { type: Date, select: false },
    emailVerificationAttempts: { type: Number, default: 0, select: false },
    accountChangeCodeHash: { type: String, select: false },
    accountChangeExpiresAt: { type: Date, select: false },
    accountChangeSentAt: { type: Date, select: false },
    accountChangeAttempts: { type: Number, default: 0, select: false },
    tokenVersion: { type: Number, default: 0 },
    securityPasswordHash: { type: String, select: false },
    securityPasswordSetAt: { type: Date, default: null },
    securityPasswordVersion: { type: Number, default: 0 },
    securityRecoveryKeyHash: { type: String, select: false },
    securityRecoveryKeyCreatedAt: { type: Date, default: null },
    securityRecoveryCodeHash: { type: String, select: false },
    securityRecoveryExpiresAt: { type: Date, select: false },
    securityRecoverySentAt: { type: Date, select: false },
    securityRecoveryAttempts: { type: Number, default: 0, select: false },
    securityFailedAttempts: { type: Number, default: 0 },
    securityLockedUntil: { type: Date, default: null },
    securityLastFailedAt: { type: Date, default: null },
    aiSessionDurationSeconds: { type: Number, default: 300 },
    activeAiSession: {
      jti: { type: String, default: null },
      expiresAt: { type: Date, default: null },
      durationSeconds: { type: Number, default: null },
      createdAt: { type: Date, default: null },
    },
    adminNotificationPreferences: {
      email: { type: Boolean, default: true },
      inApp: { type: Boolean, default: true },
    },
    preferences: {
      language: { type: String, enum: ["en", "hi", "mr"], default: "en" },
    },
    termsAcceptedVersion: { type: String, required: true },
    termsEffectiveDate: { type: String, required: true },
    termsAcceptedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

export const User = mongoose.models.User || mongoose.model("User", userSchema);

