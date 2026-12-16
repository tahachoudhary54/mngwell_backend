import { Router } from "express";
import { User } from "../models/User.js";
import { Invoice } from "../models/Invoice.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import { INDIA_RENEWAL_GUIDES, PLANS } from "../config/plans.js";
import { isResendConfigured, sendInvoiceEmail } from "../config/email.js";
import { PlanCatalog } from "../models/PlanCatalog.js";
import { RenewalGuide } from "../models/RenewalGuide.js";
import { AdminActivity } from "../models/AdminActivity.js";
import crypto from "node:crypto";
import { getRazorpayClient, isRazorpayConfigured } from "../config/razorpay.js";

const router = Router();

router.post("/create-order", requireAuth, async (req, res, next) => {
  try {
    if (!isRazorpayConfigured()) {
      return res.status(503).json({ error: "Razorpay is not configured on the backend." });
    }
    const planId = String(req.body?.planId || "premium");
    if (planId !== "premium") {
      return res.status(400).json({ error: "Only the Premium Plan requires checkout." });
    }
    if (req.user.planId === "premium") {
      return res.status(409).json({ error: "Your account is already on the Premium Plan." });
    }

    const catalog = await PlanCatalog.findOne({}).lean();
    const plan = (catalog?.plans || PLANS)[planId];
    if (!plan || plan.enabled === false) {
      return res.status(400).json({ error: "The Premium Plan is not currently available." });
    }
    const price = Number(plan.price);
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: "Premium pricing has not been set. Ask an administrator to configure the plan price first." });
    }
    const amount = Math.round(price * 100);
    if (amount < 100) {
      return res.status(400).json({ error: "The minimum checkout amount is ₹1.00." });
    }

    const currency = String(plan.currency || "INR").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      return res.status(400).json({ error: "The Premium Plan currency is invalid." });
    }
    const normalizedPrice = amount / 100;
    const receipt = `MW-${crypto.randomBytes(12).toString("hex")}`;
    const client = getRazorpayClient();
    const order = await client.orders.create({
      amount,
      currency,
      receipt,
      notes: { userId: String(req.user._id), planId },
    });

    const invoice = await Invoice.create({
      userId: req.user._id,
      planId,
      invoiceNumber: receipt,
      description: "MngWell Premium Plan",
      service: "premium",
      amount: normalizedPrice,
      totalAmount: normalizedPrice,
      currency,
      paymentStatus: "pending",
      deliveryStatus: "not_sent",
      razorpayOrderId: order.id,
    });

    return res.status(201).json({
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      key_id: process.env.RAZORPAY_KEY_ID,
      invoice,
    });
  } catch (err) {
    console.error("Razorpay order creation failed:", err.message);
    return res.status(500).json({ error: "Could not create a Razorpay order. Please try again." });
  }
});

router.post("/verify-payment", requireAuth, async (req, res, next) => {
  try {
    if (!isRazorpayConfigured()) {
      return res.status(503).json({ error: "Razorpay is not configured on the backend." });
    }
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
    if (![orderId, paymentId, signature].every((value) => typeof value === "string" && value.trim())) {
      return res.status(400).json({ error: "Order ID, payment ID, and payment signature are required." });
    }

    const expected = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    const receivedBuffer = Buffer.from(signature, "hex");
    if (expectedBuffer.length !== receivedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, receivedBuffer)) {
      return res.status(400).json({ error: "Payment signature did not match." });
    }

    const invoice = await Invoice.findOne({ userId: req.user._id, razorpayOrderId: orderId });
    if (!invoice) return res.status(404).json({ error: "Checkout order was not found for this account." });
    if (invoice.paymentStatus === "confirmed" && invoice.razorpayPaymentId === paymentId) {
      return res.json({ success: true, planId: invoice.planId, invoice });
    }
    if (invoice.paymentStatus !== "pending") {
      return res.status(409).json({ error: "This order has already been processed." });
    }

    const payment = await getRazorpayClient().payments.fetch(paymentId);
    const expectedAmount = Math.round(Number(invoice.totalAmount || invoice.amount) * 100);
    if (payment.order_id !== orderId || payment.amount !== expectedAmount || payment.currency !== invoice.currency) {
      return res.status(400).json({ error: "Payment details do not match the checkout order." });
    }
    if (payment.status !== "captured") {
      return res.status(400).json({ error: "Payment has not been captured yet." });
    }

    invoice.paymentStatus = "confirmed";
    invoice.status = "paid";
    invoice.paymentReference = paymentId;
    invoice.razorpayPaymentId = paymentId;
    invoice.paidAt = new Date();
    await invoice.save();

    const catalog = await PlanCatalog.findOne({}).lean();
    const activePlan = (catalog?.plans || PLANS)[invoice.planId];
    let planExpiresAt = null;
    const durationValue = Number(activePlan?.durationValue);
    if (Number.isInteger(durationValue) && durationValue >= 1) {
      const expiry = new Date();
      if (activePlan?.durationUnit === "years") {
        expiry.setFullYear(expiry.getFullYear() + durationValue);
      } else {
        expiry.setMonth(expiry.getMonth() + durationValue);
      }
      planExpiresAt = expiry;
    }

    await User.updateOne(
      { _id: req.user._id },
      { $set: { planId: invoice.planId, planExpiresAt } }
    );

    return res.json({ success: true, planId: invoice.planId, planExpiresAt, invoice });
  } catch (err) {
    console.error("Razorpay payment verification failed:", err.message);
    return res.status(500).json({ error: "Could not verify the payment. Please contact support before retrying." });
  }
});

router.get("/", async (_req, res, next) => {
  try {
    const catalog = await PlanCatalog.findOne({}).lean();
    return res.json({ plans: Object.values(catalog?.plans || PLANS), revision: catalog?.revision || 1 });
  } catch (err) { return next(err); }
});

router.get("/renewal-guides", async (_req, res, next) => {
  try {
    const guides = await RenewalGuide.find({ published: true, archivedAt: null }).sort({ title: 1 }).lean();
    if (guides.length) return res.json({ guides: guides.map((guide) => ({ ...guide, id: guide.slug, officialUrl: guide.officialLinks?.[0]?.url, lastUpdated: guide.lastVerifiedAt, steps: guide.steps.map((step) => step.text) })) });
    return res.json({ guides: INDIA_RENEWAL_GUIDES });
  } catch (err) { return next(err); }
});

router.post("/select", requireAuth, async (req, res, next) => {
  try {
    const { planId } = req.body || {};
    const catalog = await PlanCatalog.findOne({}).lean();
    const plans = catalog?.plans || PLANS;
    if (!plans[planId] || plans[planId].enabled === false) {
      return res.status(400).json({ error: "Invalid plan selected." });
    }

    if (planId === "free") {
      if (req.user.planId === "premium") {
        return res.status(409).json({
          error: "Your Premium Plan is active until it expires. You will automatically return to the Free Plan after expiry.",
        });
      }
      await User.updateOne({ _id: req.user._id }, { $set: { planId: "free", planExpiresAt: null } });
      return res.json({ planId: "free", invoice: null });
    }

    const invoice = await Invoice.create({
      userId: req.user._id,
      planId: "premium",
      paymentStatus: "pending",
      deliveryStatus: "not_sent",
    });

    return res.status(201).json({
      planId: req.user.planId,
      message:
        "Premium plan request recorded. Plan activates after payment confirmation and admin invoice delivery.",
      invoice,
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/invoices", requireAuth, async (req, res, next) => {
  try {
    const invoices = await Invoice.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ invoices });
  } catch (err) {
    return next(err);
  }
});

router.get("/admin/invoices", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const invoices = await Invoice.find({})
      .populate("userId", "name email planId")
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ invoices });
  } catch (err) {
    return next(err);
  }
});

router.patch("/invoices/:id", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { paymentStatus, deliveryStatus, paymentReference } = req.body || {};
    const inv = await Invoice.findById(req.params.id);
    if (!inv) {
      return res.status(404).json({ error: "Invoice not found." });
    }

    if (paymentStatus && !["pending", "confirmed", "failed"].includes(paymentStatus)) return res.status(400).json({ error: "Invalid payment status." });
    if (deliveryStatus && !["not_sent", "sent"].includes(deliveryStatus)) return res.status(400).json({ error: "Invalid delivery status." });
    if (deliveryStatus === "sent" && !isResendConfigured()) {
      return res.status(400).json({ error: "Email delivery is not configured. Do not mark an invoice as sent." });
    }
    if (paymentStatus === "confirmed" && !String(paymentReference || "").trim()) return res.status(400).json({ error: "A verified payment reference is required before confirming payment." });
    if (paymentStatus) inv.paymentStatus = paymentStatus;
    if (paymentStatus === "confirmed") {
      inv.paymentReference = String(paymentReference).trim().slice(0, 180);
      inv.status = "paid";
      inv.paidAt = new Date();
      await AdminActivity.create({ adminId: req.user._id, adminName: req.user.name, adminEmail: req.user.email, action: "payment_confirmed", targetType: "invoice", targetId: String(inv._id), summary: `Payment confirmed for invoice ${inv.invoiceNumber || inv._id}.`, changes: { paymentReference: inv.paymentReference } });
    }
    if (deliveryStatus === "sent") {
      const targetUser = await User.findById(inv.userId).lean();
      if (!targetUser?.email) {
        return res.status(400).json({ error: "User email not found for invoice delivery." });
      }
      await sendInvoiceEmail({
        to: targetUser.email,
        userName: targetUser.name,
        invoiceId: inv.invoiceNumber || String(inv._id),
        planId: inv.planId,
      });
      inv.deliveryStatus = "sent";
      inv.sentAt = new Date();
    } else if (deliveryStatus) {
      inv.deliveryStatus = deliveryStatus;
    }
    await inv.save();

    if (inv.paymentStatus === "confirmed") {
      await User.updateOne({ _id: inv.userId }, { planId: inv.planId });
    }

    return res.json({ invoice: inv });
  } catch (err) {
    return next(err);
  }
});

export default router;
