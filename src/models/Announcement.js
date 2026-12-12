import mongoose from "mongoose";

const announcementSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 140 },
    message: { type: String, required: true, trim: true, maxlength: 4000 },
    type: { type: String, enum: ["general", "maintenance", "platform_update", "subscription"], default: "general" },
    audience: { type: String, enum: ["all", "free", "premium", "selected"], default: "all" },
    recipientIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    sentCount: { type: Number, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    publishedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

export const Announcement = mongoose.models.Announcement || mongoose.model("Announcement", announcementSchema);
