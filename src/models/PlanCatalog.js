import mongoose from "mongoose";

const planCatalogSchema = new mongoose.Schema(
  {
    plans: { type: mongoose.Schema.Types.Mixed, required: true },
    revision: { type: Number, default: 1 },
    history: { type: [mongoose.Schema.Types.Mixed], default: [] },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

export const PlanCatalog = mongoose.models.PlanCatalog || mongoose.model("PlanCatalog", planCatalogSchema);
