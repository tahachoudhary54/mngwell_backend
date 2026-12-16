import { Router } from "express";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { Document } from "../models/Document.js";
import { Folder } from "../models/Folder.js";
import { Invoice } from "../models/Invoice.js";
import { AdminActivity } from "../models/AdminActivity.js";
import { PlanCatalog } from "../models/PlanCatalog.js";
import { RenewalGuide } from "../models/RenewalGuide.js";
import { Announcement } from "../models/Announcement.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { INDIA_RENEWAL_GUIDES, PLANS } from "../config/plans.js";

const router = Router();
router.use(requireAuth, requireAdmin);

async function recordActivity(req, action, targetType, targetId, summary, changes = null) {
  return AdminActivity.create({
    adminId: req.user._id,
    adminName: req.user.name,
    adminEmail: req.user.email,
    action,
    targetType,
    targetId: targetId ? String(targetId) : null,
    summary,
    changes,
  });
}

function dateFilter(from, to) {
  const filter = {};
  if (from || to) {
    filter.createdAt = {};
    if (from && !Number.isNaN(Date.parse(from))) filter.createdAt.$gte = new Date(from);
    if (to && !Number.isNaN(Date.parse(to))) {
      const end = new Date(to);
      end.setHours(23, 59, 59, 999);
      filter.createdAt.$lte = end;
    }
  }
  return filter;
}

router.get("/overview", async (_req, res, next) => {
  try {
    const [users, invoiceStats, paidRevenue, registrations, subscriptions, recentUsers, recentInvoices, activity] = await Promise.all([
      User.aggregate([
        { $match: { role: "user" } },
        { $group: { _id: { planId: "$planId", status: { $ifNull: ["$status", "active"] } }, count: { $sum: 1 } } },
      ]),
      Invoice.aggregate([
        { $group: {
          _id: null,
          total: { $sum: 1 },
          pending: { $sum: { $cond: [{ $and: [{ $ne: ["$status", "paid"] }, { $ne: ["$paymentStatus", "confirmed"] }, { $ne: ["$status", "cancelled"] }] }, 1, 0] } },
        } },
      ]),
      Invoice.aggregate([
        { $match: { $or: [{ status: "paid" }, { paymentStatus: "confirmed" }] } },
        { $group: { _id: { $ifNull: ["$currency", "INR"] }, amount: { $sum: { $ifNull: ["$totalAmount", "$amount"] } } } },
      ]),
      User.aggregate([
        { $match: { role: "user", createdAt: { $gte: new Date(Date.now() - 29 * 86400000) } } },
        { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Invoice.aggregate([
        { $match: { $or: [{ status: "paid" }, { paymentStatus: "confirmed" }] } },
        { $group: { _id: { $dateToString: { format: "%Y-%m", date: { $ifNull: ["$paidAt", "$updatedAt"] } } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } }, { $limit: 12 },
      ]),
      User.find({ role: "user" }).select("name email planId status createdAt").sort({ createdAt: -1 }).limit(8).lean(),
      Invoice.find({}).populate("userId", "name email planId").sort({ createdAt: -1 }).limit(8).lean(),
      AdminActivity.find({}).sort({ createdAt: -1 }).limit(8).lean(),
    ]);
    const counts = { totalUsers: 0, activeUsers: 0, suspendedUsers: 0, freeUsers: 0, premiumUsers: 0 };
    for (const row of users) {
      const count = row.count || 0;
      counts.totalUsers += count;
      if (row._id.status === "suspended") counts.suspendedUsers += count;
      else counts.activeUsers += count;
      if (row._id.planId === "premium") counts.premiumUsers += count;
      else counts.freeUsers += count;
    }
    const invoices = invoiceStats[0] || { total: 0, pending: 0 };
    const activeSubscriptions = await User.countDocuments({ role: "user", planId: "premium", status: { $ne: "suspended" } });
    return res.json({
      metrics: {
        ...counts,
        activeSubscriptions,
        totalInvoices: invoices.total,
        pendingPayments: invoices.pending,
        collectedRevenueByCurrency: paidRevenue.map((entry) => ({ currency: entry._id || "INR", amount: entry.amount })),
      },
      registrationTrend: registrations,
        subscriptionTrend: subscriptions,
      recentUsers,
      recentInvoices,
      recentActivity: activity,
    });
  } catch (err) { return next(err); }
});

router.get("/search", async (req, res, next) => {
  try {
    const query = String(req.query.q || "").trim().slice(0, 80);
    if (query.length < 2) return res.json({ results: [] });
    const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(pattern, "i");
    const [users, matchingUserIds, tickets, guides] = await Promise.all([
      User.find({ role: "user", $or: [{ name: regex }, { email: regex }] }).select("name email planId status").limit(5).lean(),
      User.find({ role: "user", $or: [{ name: regex }, { email: regex }] }).distinct("_id"),
      SupportTicket.find({ $or: [{ name: regex }, { email: regex }, { subject: regex }] }).select("name email subject status createdAt").sort({ createdAt: -1 }).limit(5).lean(),
      RenewalGuide.find({ archivedAt: null, $or: [{ title: regex }, { category: regex }] }).select("title category published").limit(5).lean(),
    ]);
    const invoiceOr = [{ invoiceNumber: regex }, { description: regex }, { service: regex }];
    if (matchingUserIds.length) invoiceOr.push({ userId: { $in: matchingUserIds } });
    const invoices = await Invoice.find({ $or: invoiceOr }).populate("userId", "name email").sort({ createdAt: -1 }).limit(5).lean();
    const results = [
      ...users.map((record) => ({ type: "user", id: String(record._id), title: record.name, subtitle: `${record.email} · ${record.planId} plan`, searchTerm: record.email })),
      ...invoices.map((record) => ({ type: "invoice", id: String(record._id), title: record.invoiceNumber || "Invoice request", subtitle: `${record.userId?.email || "User"} · ${record.status || record.paymentStatus}`, searchTerm: record.invoiceNumber || record.description || query })),
      ...guides.map((record) => ({ type: "guide", id: String(record._id), title: record.title, subtitle: `${record.category} · ${record.published ? "Published" : "Draft"}`, searchTerm: record.title })),
      ...tickets.map((record) => ({ type: "support", id: String(record._id), title: record.subject, subtitle: `${record.name} · ${record.email} · ${record.status}`, searchTerm: record.subject })),
    ];
    return res.json({ results: results.slice(0, 15) });
  } catch (err) { return next(err); }
});

router.get("/users", async (req, res, next) => {
  try {
    const { q = "", plan = "", status = "", from = "", to = "", page = "1", limit = "25" } = req.query;
    const filter = { role: "user", ...dateFilter(from, to) };
    if (plan === "free" || plan === "premium") filter.planId = plan;
    if (status === "suspended") filter.status = "suspended";
    if (status === "active") filter.status = { $ne: "suspended" };
    const search = String(q).trim();
    if (search) filter.$or = [
      { name: { $regex: search.slice(0, 100), $options: "i" } },
      { email: { $regex: search.slice(0, 100), $options: "i" } },
    ];
    const safePage = Math.max(1, Math.min(10000, Number(page) || 1));
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
    const [users, total] = await Promise.all([
      User.find(filter).select("name email planId status createdAt updatedAt").sort({ createdAt: -1 }).skip((safePage - 1) * safeLimit).limit(safeLimit).lean(),
      User.countDocuments(filter),
    ]);
    const ids = users.map((user) => user._id);
    const [documentCounts, folderCounts] = await Promise.all([
      Document.aggregate([{ $match: { userId: { $in: ids } } }, { $group: { _id: "$userId", count: { $sum: 1 } } }]),
      Folder.aggregate([{ $match: { userId: { $in: ids } } }, { $group: { _id: "$userId", count: { $sum: 1 } } }]),
    ]);
    const docsByUser = new Map(documentCounts.map((item) => [String(item._id), item.count]));
    const foldersByUser = new Map(folderCounts.map((item) => [String(item._id), item.count]));
    return res.json({
      users: users.map(({ _id, ...user }) => ({ id: String(_id), ...user, documentCount: docsByUser.get(String(_id)) || 0, folderCount: foldersByUser.get(String(_id)) || 0, status: user.status || "active" })),
      page: safePage,
      limit: safeLimit,
      total,
    });
  } catch (err) { return next(err); }
});

router.get("/users/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid user id." });
    const user = await User.findOne({ _id: req.params.id, role: "user" }).select("name email planId status createdAt updatedAt").lean();
    if (!user) return res.status(404).json({ error: "User not found." });
    const [documentCount, folderCount, invoices] = await Promise.all([
      Document.countDocuments({ userId: user._id }),
      Folder.countDocuments({ userId: user._id }),
      Invoice.find({ userId: user._id }).sort({ createdAt: -1 }).lean(),
    ]);
    return res.json({ user: { id: String(user._id), ...user, status: user.status || "active", documentCount, folderCount }, invoices });
  } catch (err) { return next(err); }
});

router.patch("/users/:id/status", async (req, res, next) => {
  try {
    const { status } = req.body || {};
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid user id." });
    if (!["active", "suspended"].includes(status)) return res.status(400).json({ error: "Status must be active or suspended." });
    if (String(req.user._id) === req.params.id) return res.status(400).json({ error: "You cannot change your own account status." });
    const user = await User.findOneAndUpdate({ _id: req.params.id, role: "user" }, { status }, { new: true }).select("name email planId status createdAt");
    if (!user) return res.status(404).json({ error: "User not found." });
    await recordActivity(req, status === "suspended" ? "user_suspended" : "user_reactivated", "user", user._id, `Account ${status === "suspended" ? "suspended" : "reactivated"}: ${user.email}.`, { status });
    return res.json({ user });
  } catch (err) { return next(err); }
});

router.get("/invoices", async (req, res, next) => {
  try {
    const query = String(req.query.q || "").trim().slice(0, 80);
    const filter = {};
    if (query) {
      const regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const matchingUserIds = await User.find({ role: "user", $or: [{ name: regex }, { email: regex }] }).distinct("_id");
      filter.$or = [{ invoiceNumber: regex }, { description: regex }, { service: regex }];
      if (matchingUserIds.length) filter.$or.push({ userId: { $in: matchingUserIds } });
    }
    const invoices = await Invoice.find(filter).populate("userId", "name email planId").sort({ createdAt: -1 }).limit(500).lean();
    return res.json({ invoices });
  } catch (err) { return next(err); }
});

router.post("/invoices", async (req, res, next) => {
  try {
    const { userId, invoiceNumber, description, service, planId = "premium", amount, taxAmount = 0, invoiceDate, dueDate, currency = "INR" } = req.body || {};
    if (!mongoose.isValidObjectId(userId)) return res.status(400).json({ error: "Select a valid user." });
    const user = await User.findOne({ _id: userId, role: "user" }).select("_id");
    if (!user) return res.status(404).json({ error: "User not found." });
    const parsedAmount = Number(amount);
    const parsedTax = Number(taxAmount);
    if (!description || String(description).trim().length > 500 || !Number.isFinite(parsedAmount) || parsedAmount < 0 || !Number.isFinite(parsedTax) || parsedTax < 0) {
      return res.status(400).json({ error: "Provide a description and valid non-negative amount and tax." });
    }
    if (!/^[A-Z]{3}$/.test(String(currency).toUpperCase())) return res.status(400).json({ error: "Currency must be a 3-letter code." });
    const number = String(invoiceNumber || `MW-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`).trim();
    const invoice = await Invoice.create({
      userId,
      planId: planId === "free" ? "free" : "premium",
      invoiceNumber: number,
      description: String(description).trim(),
      service: String(service || planId).trim().slice(0, 100),
      amount: parsedAmount,
      taxAmount: parsedTax,
      totalAmount: parsedAmount + parsedTax,
      currency: String(currency).toUpperCase(),
      invoiceDate: invoiceDate ? new Date(invoiceDate) : new Date(),
      dueDate: dueDate ? new Date(dueDate) : null,
      status: "draft",
      paymentStatus: "pending",
      deliveryStatus: "not_sent",
    });
    await recordActivity(req, "invoice_created", "invoice", invoice._id, `Draft invoice ${invoice.invoiceNumber} created.`, { totalAmount: invoice.totalAmount, currency: invoice.currency });
    return res.status(201).json({ invoice });
  } catch (err) {
    if (err?.code === 11000) return res.status(409).json({ error: "That invoice number is already in use." });
    return next(err);
  }
});

router.patch("/invoices/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid invoice id." });
    const { status, paymentReference } = req.body || {};
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ error: "Invoice not found." });
    if (status && !["sent", "paid", "overdue", "cancelled"].includes(status)) return res.status(400).json({ error: "Invalid invoice status." });
    if (status === "sent") return res.status(400).json({ error: "Invoice email delivery is not configured. Download the invoice and send it using your approved email process." });
    if (status === "paid" && !String(paymentReference || "").trim()) return res.status(400).json({ error: "A verified payment reference is required before marking an invoice paid." });
    if (status) invoice.status = status;
    if (status === "paid") {
      invoice.paymentReference = String(paymentReference).trim().slice(0, 180);
      invoice.paidAt = new Date();
      invoice.paymentStatus = "confirmed";
      await User.updateOne({ _id: invoice.userId }, { planId: invoice.planId });
    }
    if (status === "cancelled") { invoice.paymentStatus = "failed"; invoice.paidAt = null; }
    if (status === "overdue") { invoice.paymentStatus = "pending"; invoice.paymentReference = null; invoice.paidAt = null; }
    await invoice.save();
    await recordActivity(req, status === "paid" ? "payment_confirmed" : "invoice_updated", "invoice", invoice._id, `Invoice ${invoice.invoiceNumber || invoice._id} status set to ${invoice.status}.`, { status: invoice.status, paymentReference: invoice.paymentReference });
    return res.json({ invoice });
  } catch (err) { return next(err); }
});

function pdfEscape(value) {
  return String(value ?? "").normalize("NFKD").replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1");
}

function makeInvoicePdf(invoice, user) {
  const date = (value) => value ? new Date(value).toISOString().slice(0, 10) : "Not set";
  const lines = [
    "MNGWELL | INVOICE",
    "",
    `Invoice: ${invoice.invoiceNumber || String(invoice._id)}`,
    `Status: ${String(invoice.status || invoice.paymentStatus || "draft").toUpperCase()}`,
    `Invoice date: ${date(invoice.invoiceDate || invoice.createdAt)}`,
    `Due date: ${date(invoice.dueDate)}`,
    "",
    `Bill to: ${user?.name || "MngWell user"}`,
    `Email: ${user?.email || ""}`,
    "",
    `Description: ${invoice.description || "MngWell subscription"}`,
    `Service: ${invoice.service || invoice.planId}`,
    "",
    `Amount: ${invoice.currency || "INR"} ${Number(invoice.amount || 0).toFixed(2)}`,
    `Tax: ${invoice.currency || "INR"} ${Number(invoice.taxAmount || 0).toFixed(2)}`,
    `Total: ${invoice.currency || "INR"} ${Number(invoice.totalAmount || 0).toFixed(2)}`,
    "",
    "Payment is recorded only after the administrator verifies the payment reference.",
  ];
  const commands = ["BT", "/F1 12 Tf", "50 790 Td"];
  lines.forEach((line, index) => {
    if (index === 0) commands.push("/F1 18 Tf");
    if (index === 2) commands.push("/F1 12 Tf");
    if (index > 0) commands.push("0 -24 Td");
    commands.push(`(${pdfEscape(line)}) Tj`);
  });
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => { pdf += `${String(offset).padStart(10, "0")} 00000 n \n`; });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, "ascii");
}

router.get("/invoices/:id/pdf", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid invoice id." });
    const invoice = await Invoice.findById(req.params.id).lean();
    if (!invoice) return res.status(404).json({ error: "Invoice not found." });
    const user = await User.findById(invoice.userId).select("name email").lean();
    const pdf = makeInvoicePdf(invoice, user);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${pdfEscape(invoice.invoiceNumber || "mngwell-invoice")}.pdf"`);
    return res.send(pdf);
  } catch (err) { return next(err); }
});

router.get("/plans", async (_req, res, next) => {
  try {
    const catalog = await PlanCatalog.findOne({}).lean();
    const subscriberRows = await User.aggregate([{ $match: { role: "user" } }, { $group: { _id: "$planId", count: { $sum: 1 } } }]);
    const subscribers = Object.fromEntries(subscriberRows.map((row) => [row._id, row.count]));
    return res.json({ plans: catalog?.plans || PLANS, revision: catalog?.revision || 1, history: catalog?.history || [], subscribers });
  } catch (err) { return next(err); }
});

router.put("/plans", async (req, res, next) => {
  try {
    const plans = req.body?.plans;
    if (!plans?.free || !plans?.premium) return res.status(400).json({ error: "Both Free and Premium plans are required." });
    for (const id of ["free", "premium"]) {
      const plan = plans[id];
      if (plan.id !== id || !String(plan.name || "").trim() || !Array.isArray(plan.features) || !Array.isArray(plan.reminderDaysAllowed) || !Array.isArray(plan.channelsAllowed)) {
        return res.status(400).json({ error: `Invalid ${id} plan definition.` });
      }
      if (plan.folderFileLimit !== null && (!Number.isInteger(Number(plan.folderFileLimit)) || Number(plan.folderFileLimit) < 1)) return res.status(400).json({ error: `Invalid ${id} folder file limit.` });
      if (plan.price !== null && plan.price !== undefined && (!Number.isFinite(Number(plan.price)) || Number(plan.price) < 0)) return res.status(400).json({ error: `Invalid ${id} plan price.` });
      if (plan.durationValue !== null && plan.durationValue !== undefined && (!Number.isInteger(Number(plan.durationValue)) || Number(plan.durationValue) < 1)) {
        return res.status(400).json({ error: `Invalid ${id} plan duration value.` });
      }
      if (plan.durationUnit !== undefined && plan.durationUnit !== null && !["months", "years"].includes(plan.durationUnit)) {
        return res.status(400).json({ error: `Invalid ${id} plan duration unit.` });
      }
    }
    const current = await PlanCatalog.findOne({});
    const historyEntry = current ? { revision: current.revision, plans: current.plans, changedBy: req.user._id, changedAt: new Date() } : null;
    const catalog = current || new PlanCatalog({ plans: PLANS, revision: 1, history: [] });
    if (historyEntry) catalog.history.push(historyEntry);
    catalog.plans = plans;
    catalog.revision += 1;
    catalog.updatedBy = req.user._id;
    await catalog.save();
    await recordActivity(req, "plans_updated", "plan_catalog", "current", `Plan catalog updated to revision ${catalog.revision}.`, { revision: catalog.revision });
    return res.json({ plans: catalog.plans, revision: catalog.revision, history: catalog.history });
  } catch (err) { return next(err); }
});

async function ensureGuides() {
  if (await RenewalGuide.countDocuments()) return;
  const oldGuides = INDIA_RENEWAL_GUIDES.map((guide) => ({
    slug: guide.id,
    title: guide.title,
    category: guide.id,
    authority: guide.authority,
    steps: guide.steps.map((text) => ({ text })),
    officialLinks: [{ label: "Official portal", url: guide.officialUrl }],
    lastVerifiedAt: guide.lastUpdated ? new Date(guide.lastUpdated) : null,
    published: Boolean(guide.lastUpdated && guide.officialUrl),
  }));
  const additionalDrafts = [
    { slug: "puc-renewal", title: "PUC Certificate Renewal", category: "puc", authority: "Parivahan / State-authorized PUC centers", officialLinks: [{ label: "Parivahan Vahan", url: "https://vahan.parivahan.gov.in/" }] },
    { slug: "aadhaar-address-update", title: "Aadhaar Address Update", category: "aadhaar-address", authority: "UIDAI", officialLinks: [{ label: "myAadhaar", url: "https://myaadhaar.uidai.gov.in/" }] },
    { slug: "aadhaar-document-update", title: "Aadhaar Document Update", category: "aadhaar-documents", authority: "UIDAI", officialLinks: [{ label: "myAadhaar", url: "https://myaadhaar.uidai.gov.in/" }] },
  ].map((guide) => ({ ...guide, steps: [], lastVerifiedAt: null, published: false }));
  await RenewalGuide.insertMany([...oldGuides, ...additionalDrafts]);
}

function guideSnapshot(guide) {
  return {
    title: guide.title,
    category: guide.category,
    authority: guide.authority,
    steps: guide.steps,
    requiredDocuments: guide.requiredDocuments,
    officialLinks: guide.officialLinks,
    fees: guide.fees,
    processing: guide.processing,
    notes: guide.notes,
    lastVerifiedAt: guide.lastVerifiedAt,
    published: guide.published,
    savedAt: new Date(),
  };
}

function hasValidOfficialSources(links) {
  return Array.isArray(links) && links.length > 0 && links.every((link) => {
    try { return new URL(link.url).protocol === "https:" && String(link.label || "").trim().length > 0; }
    catch { return false; }
  });
}

router.get("/guides", async (req, res, next) => {
  try {
    await ensureGuides();
    const query = String(req.query.q || "").trim().slice(0, 80);
    const filter = { archivedAt: null };
    if (query) {
      const regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [{ title: regex }, { category: regex }];
    }
    return res.json({ guides: await RenewalGuide.find(filter).sort({ title: 1 }).lean() });
  } catch (err) { return next(err); }
});

router.post("/guides", async (req, res, next) => {
  try {
    const body = req.body || {};
    const slug = String(body.slug || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-");
    if (!slug || !String(body.title || "").trim() || !String(body.category || "").trim()) return res.status(400).json({ error: "Guide slug, title, and category are required." });
    if (body.published && (!body.lastVerifiedAt || !hasValidOfficialSources(body.officialLinks) || !Array.isArray(body.steps) || !body.steps.length)) return res.status(400).json({ error: "Add at least one step, HTTPS official source, and last-verified date before publishing." });
    const guide = await RenewalGuide.create({ ...body, slug, steps: (body.steps || []).map((step) => typeof step === "string" ? { text: step } : step), lastVerifiedAt: body.lastVerifiedAt || null, updatedBy: req.user._id });
    await recordActivity(req, "guide_created", "renewal_guide", guide._id, `Renewal guide created: ${guide.title}.`, { published: guide.published });
    return res.status(201).json({ guide });
  } catch (err) {
    if (err?.code === 11000) return res.status(409).json({ error: "A guide with that slug already exists." });
    return next(err);
  }
});

router.put("/guides/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid guide id." });
    const guide = await RenewalGuide.findById(req.params.id);
    if (!guide) return res.status(404).json({ error: "Guide not found." });
    const body = req.body || {};
    const candidateLinks = body.officialLinks === undefined ? guide.officialLinks : body.officialLinks;
    const candidateSteps = body.steps === undefined ? guide.steps : body.steps;
    const candidateVerifiedAt = body.lastVerifiedAt === undefined ? guide.lastVerifiedAt : body.lastVerifiedAt;
    const publishing = body.published === undefined ? guide.published : body.published;
    if (publishing && (!candidateVerifiedAt || !hasValidOfficialSources(candidateLinks) || !Array.isArray(candidateSteps) || !candidateSteps.length)) return res.status(400).json({ error: "Add at least one step, HTTPS official source, and last-verified date before publishing." });
    guide.history.push(guideSnapshot(guide));
    if (guide.history.length > 20) guide.history.shift();
    for (const key of ["title", "category", "authority", "requiredDocuments", "officialLinks", "fees", "processing", "notes", "lastVerifiedAt", "published"]) {
      if (body[key] !== undefined) guide[key] = body[key];
    }
    if (Array.isArray(body.steps)) guide.steps = body.steps.map((step) => typeof step === "string" ? { text: step } : step);
    guide.updatedBy = req.user._id;
    await guide.save();
    await recordActivity(req, "guide_updated", "renewal_guide", guide._id, `Renewal guide updated: ${guide.title}.`, { published: guide.published });
    return res.json({ guide });
  } catch (err) { return next(err); }
});

router.delete("/guides/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid guide id." });
    const guide = await RenewalGuide.findById(req.params.id);
    if (!guide) return res.status(404).json({ error: "Guide not found." });
    guide.history.push(guideSnapshot(guide));
    guide.published = false;
    guide.archivedAt = new Date();
    guide.updatedBy = req.user._id;
    await guide.save();
    await recordActivity(req, "guide_archived", "renewal_guide", guide._id, `Renewal guide archived: ${guide.title}.`);
    return res.json({ archived: true });
  } catch (err) { return next(err); }
});

router.get("/announcements", async (_req, res, next) => {
  try { return res.json({ announcements: await Announcement.find({}).populate("createdBy", "name email").sort({ createdAt: -1 }).limit(200).lean() }); }
  catch (err) { return next(err); }
});

router.post("/announcements", async (req, res, next) => {
  try {
    const { title, message, type = "general", audience = "all", recipientIds = [] } = req.body || {};
    if (!String(title || "").trim() || !String(message || "").trim()) return res.status(400).json({ error: "Title and message are required." });
    if (!["general", "maintenance", "platform_update", "subscription"].includes(type)) return res.status(400).json({ error: "Invalid notification type." });
    if (!["all", "free", "premium", "selected"].includes(audience)) return res.status(400).json({ error: "Invalid audience." });
    let recipients = [];
    if (audience === "selected") {
      if (!Array.isArray(recipientIds) || recipientIds.length === 0 || recipientIds.length > 500) return res.status(400).json({ error: "Select between 1 and 500 users." });
      if (recipientIds.some((id) => !mongoose.isValidObjectId(id))) return res.status(400).json({ error: "One or more selected user ids are invalid." });
      recipients = await User.find({ _id: { $in: recipientIds }, role: "user" }).distinct("_id");
    } else {
      recipients = await User.find({ role: "user", ...(audience === "all" ? {} : { planId: audience }) }).distinct("_id");
    }
    const announcement = await Announcement.create({ title: String(title).trim(), message: String(message).trim(), type, audience, recipientIds: audience === "selected" ? recipients : [], sentCount: recipients.length, createdBy: req.user._id });
    await recordActivity(req, "notification_sent", "announcement", announcement._id, `Announcement published to ${recipients.length} users.`, { type, audience, recipientCount: recipients.length });
    return res.status(201).json({ announcement, recipientCount: recipients.length, delivery: "in_app" });
  } catch (err) { return next(err); }
});

router.get("/support", async (req, res, next) => {
  try {
    const { q = "", status = "" } = req.query;
    const filter = {};
    if (["open", "in_progress", "resolved"].includes(status)) filter.status = status;
    const search = String(q).trim().slice(0, 100);
    if (search) filter.$or = [
      { name: { $regex: search, $options: "i" } },
      { email: { $regex: search, $options: "i" } },
      { subject: { $regex: search, $options: "i" } },
    ];
    return res.json({ tickets: await SupportTicket.find(filter).sort({ createdAt: -1 }).limit(300).lean() });
  } catch (err) { return next(err); }
});

router.patch("/support/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid support request id." });
    const { status, note } = req.body || {};
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Support request not found." });
    if (status !== undefined) {
      if (!["open", "in_progress", "resolved"].includes(status)) return res.status(400).json({ error: "Invalid support status." });
      ticket.status = status;
    }
    if (note !== undefined && String(note).trim()) ticket.internalNotes.push({ adminId: req.user._id, adminName: req.user.name, body: String(note).trim().slice(0, 4000) });
    await ticket.save();
    await recordActivity(req, "support_updated", "support_ticket", ticket._id, `Support request updated: ${ticket.subject}.`, { status: ticket.status, noteAdded: Boolean(note) });
    return res.json({ ticket });
  } catch (err) { return next(err); }
});

router.get("/activity", async (req, res, next) => {
  try {
    const hasPage = req.query.page !== undefined;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.max(
      1,
      Math.min(200, Number(req.query.limit) || (hasPage ? 10 : 100))
    );
    const skip = hasPage ? (page - 1) * limit : 0;

    const [activity, total] = await Promise.all([
      AdminActivity.find({})
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      AdminActivity.countDocuments({}),
    ]);

    return res.json({
      activity,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/settings", async (req, res) => {
  return res.json({ profile: { name: req.user.name, email: req.user.email }, preferences: req.user.adminNotificationPreferences || { email: true, inApp: true }, permissions: ["users:manage", "invoices:manage", "plans:manage", "guides:manage", "notifications:send", "support:manage"] });
});

router.patch("/settings/profile", async (req, res, next) => {
  try {
    const { name, preferences } = req.body || {};
    if (name !== undefined) {
      if (!String(name).trim()) return res.status(400).json({ error: "Name cannot be empty." });
      req.user.name = String(name).trim().slice(0, 120);
    }
    if (preferences && typeof preferences === "object") {
      req.user.adminNotificationPreferences = { email: Boolean(preferences.email), inApp: Boolean(preferences.inApp) };
    }
    await req.user.save();
    await recordActivity(req, "admin_settings_updated", "admin", req.user._id, "Administrator profile or preferences updated.");
    return res.json({ profile: { name: req.user.name, email: req.user.email }, preferences: req.user.adminNotificationPreferences });
  } catch (err) { return next(err); }
});

router.post("/settings/password", async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 8) return res.status(400).json({ error: "Enter your current password and a new password with at least 8 characters." });
    const valid = await bcrypt.compare(String(currentPassword), req.user.passwordHash);
    if (!valid) return res.status(400).json({ error: "Current password is incorrect." });
    req.user.passwordHash = await bcrypt.hash(String(newPassword), 10);
    req.user.tokenVersion = Number(req.user.tokenVersion || 0) + 1;
    await req.user.save();
    await AdminActivity.create({ adminId: req.user._id, adminName: req.user.name, adminEmail: req.user.email, action: "admin_password_changed", targetType: "admin", targetId: String(req.user._id), summary: "Administrator password changed." });
    return res.json({ changed: true, message: "Password changed. Sign in again with the new password." });
  } catch (err) { return next(err); }
});

router.post("/logout", async (req, res, next) => {
  try {
    await recordActivity(req, "admin_logout", "session", null, "Administrator signed out.");
    req.user.tokenVersion = Number(req.user.tokenVersion || 0) + 1;
    await req.user.save();
    return res.json({ loggedOut: true });
  } catch (err) { return next(err); }
});

export default router;
