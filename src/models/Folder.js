import mongoose from "mongoose";

const folderSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true },
    scope: { type: String, enum: ["personal", "family"], default: "personal" },
    familyGroupId: { type: mongoose.Schema.Types.ObjectId, ref: "FamilyGroup", default: null, index: true },
    sharedWithUserIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    isProtected: { type: Boolean, default: false, index: true },
    protectedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export const Folder =
  mongoose.models.Folder || mongoose.model("Folder", folderSchema);

