import mongoose from "mongoose";

const familyMemberSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  role: { type: String, enum: ["owner", "member"], default: "member" },
  status: { type: String, enum: ["invited", "accepted", "rejected", "removed", "expired"], default: "invited" },
  invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  invitedAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, default: () => new Date(Date.now() + 14 * 86400000) },
  acceptedAt: { type: Date, default: null },
});

const familyGroupSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  members: { type: [familyMemberSchema], default: [] },
}, { timestamps: true });

familyGroupSchema.index({ "members.userId": 1, "members.status": 1 });
familyGroupSchema.index({ ownerId: 1 }, { unique: true });

export const FamilyGroup = mongoose.models.FamilyGroup || mongoose.model("FamilyGroup", familyGroupSchema);
