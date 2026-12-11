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
  },
  { timestamps: true }
);

export const Folder =
  mongoose.models.Folder || mongoose.model("Folder", folderSchema);

