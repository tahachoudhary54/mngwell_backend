import mongoose from "mongoose";

const stepSchema = new mongoose.Schema(
  {
    text: { type: String, required: true, trim: true },
    mandatory: { type: Boolean, default: true },
    condition: { type: String, trim: true, default: "" },
  },
  { _id: true }
);
const linkSchema = new mongoose.Schema({ label: { type: String, required: true, trim: true }, url: { type: String, required: true, trim: true } }, { _id: true });

const renewalGuideSchema = new mongoose.Schema(
  {
    slug: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true },
    authority: { type: String, trim: true, default: "" },
    jurisdiction: { type: String, trim: true, default: "" },
    steps: { type: [stepSchema], default: [] },
    requiredDocuments: { type: [mongoose.Schema.Types.Mixed], default: [] },
    conditionalRequirements: { type: [String], default: [] },
    mngwellActions: { type: [String], default: [] },
    officialLinks: { type: [linkSchema], default: [] },
    fees: { type: String, trim: true, default: "" },
    processing: { type: String, trim: true, default: "" },
    notes: { type: String, trim: true, default: "" },
    lastVerifiedAt: { type: Date, default: null },
    published: { type: Boolean, default: false, index: true },
    archivedAt: { type: Date, default: null },
    history: { type: [mongoose.Schema.Types.Mixed], default: [] },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

export const RenewalGuide = mongoose.models.RenewalGuide || mongoose.model("RenewalGuide", renewalGuideSchema);
