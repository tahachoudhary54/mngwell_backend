import mongoose from "mongoose";

const adminActivitySchema = new mongoose.Schema(
  {
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    adminName: { type: String, required: true },
    adminEmail: { type: String, required: true },
    action: { type: String, required: true, index: true },
    targetType: { type: String, default: "platform" },
    targetId: { type: String, default: null },
    summary: { type: String, required: true },
    changes: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

adminActivitySchema.index({ createdAt: -1 });

export const AdminActivity = mongoose.models.AdminActivity || mongoose.model("AdminActivity", adminActivitySchema);
