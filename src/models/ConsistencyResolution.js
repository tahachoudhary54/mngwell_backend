import mongoose from "mongoose";

export const RESOLUTION_TYPES = [
  "same_person_name_variation",
  "same_person_old_or_updated",
  "different_people",
  "incorrect_ocr_extraction",
  "genuine_discrepancy",
  "ignore_or_review_later",
];

export const RESOLUTION_STATUSES = [
  "pending_review",
  "resolved",
  "ignored",
  "reopened",
];

const valueSnapshotSchema = new mongoose.Schema(
  {
    docId: { type: mongoose.Schema.Types.ObjectId, ref: "Document", required: true },
    docTitle: { type: String, default: "" },
    docType: { type: String, default: "" },
    value: { type: String, default: "" },
    originalOcrValue: { type: String, default: "" },
  },
  { _id: false }
);

const historyEntrySchema = new mongoose.Schema(
  {
    action: { type: String, required: true },
    resolutionType: { type: String, enum: RESOLUTION_TYPES },
    status: { type: String, enum: RESOLUTION_STATUSES, required: true },
    notes: { type: String, default: "" },
    valueSnapshot: { type: [valueSnapshotSchema], default: [] },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

const consistencyResolutionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    pairKey: { type: String, required: true, trim: true },
    documentIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Document" }],
      required: true,
    },
    fieldKey: { type: String, required: true, trim: true },
    fieldLabel: { type: String, required: true, trim: true },
    identityGroupId: { type: String, trim: true, default: "unknown" },
    identityGroupLabel: { type: String, trim: true, default: "Unknown / Unassigned" },
    originalExtractedValues: { type: [valueSnapshotSchema], default: [] },
    valuesFingerprint: { type: String, required: true },
    resolutionType: {
      type: String,
      enum: RESOLUTION_TYPES,
      required: true,
    },
    status: {
      type: String,
      enum: RESOLUTION_STATUSES,
      default: "resolved",
      index: true,
    },
    notes: { type: String, default: "", maxlength: 1000 },
    reopenReason: { type: String, default: "" },
    resolvedAt: { type: Date, default: null },
    reopenedAt: { type: Date, default: null },
    history: { type: [historyEntrySchema], default: [] },
  },
  { timestamps: true }
);

consistencyResolutionSchema.index({ userId: 1, pairKey: 1 }, { unique: true });

export const ConsistencyResolution =
  mongoose.models.ConsistencyResolution ||
  mongoose.model("ConsistencyResolution", consistencyResolutionSchema);
