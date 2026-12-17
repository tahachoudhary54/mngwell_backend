import mongoose from "mongoose";

const familyDocumentShareSchema = new mongoose.Schema({
  documentId: { type: mongoose.Schema.Types.ObjectId, ref: "Document", required: true, index: true },
  familyGroupId: { type: mongoose.Schema.Types.ObjectId, ref: "FamilyGroup", required: true, index: true },
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  sharedWithUserIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }],
}, { timestamps: true });

familyDocumentShareSchema.index({ familyGroupId: 1, sharedWithUserIds: 1 });
familyDocumentShareSchema.index({ documentId: 1, familyGroupId: 1 }, { unique: true });

export const FamilyDocumentShare = mongoose.models.FamilyDocumentShare || mongoose.model("FamilyDocumentShare", familyDocumentShareSchema);
