import mongoose from "mongoose";

const invoiceSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    planId: { type: String, enum: ["free", "premium"], required: true },
    invoiceNumber: { type: String, trim: true, sparse: true, unique: true },
    description: { type: String, trim: true, default: "MngWell subscription" },
    service: { type: String, trim: true, default: "premium" },
    amount: { type: Number, min: 0, default: 0 },
    taxAmount: { type: Number, min: 0, default: 0 },
    totalAmount: { type: Number, min: 0, default: 0 },
    currency: { type: String, uppercase: true, default: "INR" },
    invoiceDate: { type: Date, default: Date.now },
    dueDate: { type: Date, default: null },
    status: { type: String, enum: ["draft", "sent", "paid", "overdue", "cancelled"], default: "draft", index: true },
    paymentReference: { type: String, trim: true, default: null },
    razorpayOrderId: { type: String, trim: true, default: null, index: true },
    razorpayPaymentId: { type: String, trim: true, default: null, index: true },
    paidAt: { type: Date, default: null },
    paymentStatus: {
      type: String,
      enum: ["pending", "confirmed", "failed"],
      default: "pending",
    },
    deliveryStatus: {
      type: String,
      enum: ["not_sent", "sent"],
      default: "not_sent",
    },
  },
  { timestamps: true }
);

export const Invoice =
  mongoose.models.Invoice || mongoose.model("Invoice", invoiceSchema);

