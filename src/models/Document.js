import mongoose from "mongoose";

const documentSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    folderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Folder",
      required: true,
      index: true,
    },
    title: { type: String, required: true, trim: true },
    docType: { type: String, default: "Other" },
    fileName: { type: String, default: null },
    fileUrl: { type: String, default: null },
    cloudinaryPublicId: { type: String, default: null },
    cloudinaryResourceType: { type: String, default: null },
    expiryDate: { type: String, default: null },
    confirmed: { type: Boolean, default: false },
    extractedFields: {
      fullName: { type: String },
      careOf: { type: String },
      fatherName: { type: String },
      motherName: { type: String },
      gender: { type: String },
      email: { type: String },
      mobileNumber: { type: String },
      address: { type: String },
      vehicleNumber: { type: String },
      documentNumber: { type: String },
      dateOfBirth: { type: String },
      age: { type: Number },
      customFields: [{ name: { type: String, trim: true }, value: { type: String } }],
    },
    // Preserved snapshot of OCR values prior to explicit manual corrections.
    originalOcrFields: { type: mongoose.Schema.Types.Mixed, default: null },
    fieldCorrections: [
      {
        fieldName: { type: String, required: true, trim: true },
        originalValue: { type: String, default: "" },
        correctedValue: { type: String, default: "" },
        reason: { type: String, default: "" },
        correctedAt: { type: Date, default: Date.now },
      },
    ],
    identityGroup: {
      personId: { type: mongoose.Schema.Types.ObjectId, ref: 'PersonIdentity', default: null },
      id: { type: String, trim: true, default: "unknown" },
      label: { type: String, trim: true, default: "Unknown / Unassigned" },
      relation: {
        type: String,
        enum: ["self", "father", "mother", "brother", "sister", "sibling", "spouse", "child", "other", "unknown"],
        default: "unknown",
      },
      status: {
        type: String,
        enum: ["assigned", "unknown"],
        default: "unknown",
      },
      updatedAt: { type: Date, default: null },
    },
    ocrText: { type: String, default: "" },
    pages: [
      {
        pageNumber: { type: Number, required: true },
        text: { type: String, default: "" },
      },
    ],
    reminders: {
      days: { type: [Number], default: [30, 7, 2] },
      email: { type: Boolean, default: true },
      inApp: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: false },
      sentEmailKeys: { type: [String], default: [] },
      sentWhatsappKeys: { type: [String], default: [] },
    },
    relatedDocumentIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Document" }],
      default: [],
    },
    status: { type: String, enum: ["active", "archived"], default: "active" },
  },
  { timestamps: true }
);

export const Document =
  mongoose.models.Document || mongoose.model("Document", documentSchema);
