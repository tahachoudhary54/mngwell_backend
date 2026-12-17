import mongoose from "mongoose";

export const CLAIM_STATUSES = [
  "Draft",
  "Ready to Submit",
  "Submitted",
  "Under Review",
  "Service Visit Scheduled",
  "Resolved",
  "Rejected",
  "Closed",
];

const attachmentSchema = new mongoose.Schema(
  {
    fileName: { type: String, trim: true, default: "" },
    fileUrl: { type: String, trim: true, required: true },
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      default: null,
    },
  },
  { _id: false }
);

const checklistItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    label: { type: String, required: true },
    satisfied: { type: Boolean, default: false },
    source: { type: String, default: "" },
  },
  { _id: false }
);

const activityEntrySchema = new mongoose.Schema(
  {
    status: { type: String, required: true },
    note: { type: String, default: "" },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const warrantyClaimSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Document",
      required: true,
      index: true,
    },
    relatedDocumentIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Document" }],
      default: [],
    },
    productTitle: { type: String, required: true, trim: true },
    brand: { type: String, default: "", trim: true },
    modelNumber: { type: String, default: "", trim: true },
    serialNumber: { type: String, default: "", trim: true },
    purchaseDate: { type: String, default: null },
    expiryDate: { type: String, default: null },
    issueDescription: { type: String, default: "", trim: true },
    attachments: { type: [attachmentSchema], default: [] },
    assessment: {
      verified: {
        warrantyStatus: { type: String, default: "Unknown" },
        expiryDate: { type: String, default: null },
        hasInvoiceOrReceipt: { type: Boolean, default: false },
        hasWarrantyCard: { type: Boolean, default: false },
        documentTitle: { type: String, default: "" },
      },
      ai: {
        eligibility: { type: String, default: "" },
        conditions: { type: [String], default: [] },
        exclusions: { type: [String], default: [] },
        missingInfo: { type: [String], default: [] },
        nextSteps: { type: [String], default: [] },
        disclaimer: {
          type: String,
          default:
            "AI assessment is informational only and does not guarantee manufacturer claim approval.",
        },
        generatedBy: { type: String, default: "rule-based" },
      },
    },
    claimLetter: { type: String, default: "" },
    checklist: { type: [checklistItemSchema], default: [] },
    manufacturerSupport: {
      brandDetected: { type: String, default: "" },
      portalUrl: { type: String, default: null },
      note: { type: String, default: "" },
    },
    status: {
      type: String,
      enum: CLAIM_STATUSES,
      default: "Draft",
      index: true,
    },
    submittedConfirmedAt: { type: Date, default: null },
    activityLog: { type: [activityEntrySchema], default: [] },
  },
  { timestamps: true }
);

export const WarrantyClaim =
  mongoose.models.WarrantyClaim ||
  mongoose.model("WarrantyClaim", warrantyClaimSchema);

