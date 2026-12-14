import mongoose from "mongoose";

const notificationLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: false,
      index: true,
    },
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      required: false,
      index: true,
    },
    channel: {
      type: String,
      enum: ["whatsapp", "email"],
      default: "whatsapp",
      index: true,
    },
    category: {
      type: String,
      default: "document_expiry",
    },
    recipientPhone: {
      type: String,
      default: "",
    },
    reminderKey: {
      type: String,
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: ["sent", "failed", "skipped"],
      required: true,
      index: true,
    },
    attempts: {
      type: Number,
      default: 1,
    },
    messageId: {
      type: String,
      default: null,
    },
    error: {
      type: String,
      default: null,
    },
    sentAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

export const NotificationLog =
  mongoose.models.NotificationLog ||
  mongoose.model("NotificationLog", notificationLogSchema);

