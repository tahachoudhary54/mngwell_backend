import mongoose from "mongoose";

const securityLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    eventType: {
      type: String,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["success", "failure", "blocked"],
      default: "success",
    },
    targetType: { type: String, default: "security" },
    targetId: { type: String, default: null },
    ipAddress: { type: String, default: "" },
    userAgent: { type: String, default: "" },
    details: { type: String, default: "" },
  },
  { timestamps: true }
);

securityLogSchema.index({ userId: 1, createdAt: -1 });

export const SecurityLog =
  mongoose.models.SecurityLog || mongoose.model("SecurityLog", securityLogSchema);
