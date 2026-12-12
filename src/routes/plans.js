import { Router } from "express";
import { User } from "../models/User.js";
import { Invoice } from "../models/Invoice.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import { INDIA_RENEWAL_GUIDES, PLANS } from "../config/plans.js";
import { isResendConfigured, sendInvoiceEmail } from "../config/email.js";
import { PlanCatalog } from "../models/PlanCatalog.js";
import { RenewalGuide } from "../models/RenewalGuide.js";
import { AdminActivity } from "../models/AdminActivity.js";

const router = Router();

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
      await User.updateOne({ _id: req.user._id }, { planId: "free" });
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
