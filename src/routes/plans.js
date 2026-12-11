import { Router } from "express";
import { User } from "../models/User.js";
import { Invoice } from "../models/Invoice.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import { INDIA_RENEWAL_GUIDES, PLANS } from "../config/plans.js";

const router = Router();

router.get("/", (_req, res) => {
  return res.json({ plans: Object.values(PLANS) });
});

router.get("/renewal-guides", (_req, res) => {
  return res.json({ guides: INDIA_RENEWAL_GUIDES });
});

router.post("/select", requireAuth, async (req, res, next) => {
  try {
    const { planId } = req.body || {};
    if (!PLANS[planId]) {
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
    const { paymentStatus, deliveryStatus } = req.body || {};
    const inv = await Invoice.findById(req.params.id);
    if (!inv) {
      return res.status(404).json({ error: "Invoice not found." });
    }

    if (paymentStatus) inv.paymentStatus = paymentStatus;
    if (deliveryStatus) inv.deliveryStatus = deliveryStatus;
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
