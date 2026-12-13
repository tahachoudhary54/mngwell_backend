import { Router } from "express";
import multer from "multer";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { requireAuth } from "../middleware/auth.js";
import { PLANS } from "../config/plans.js";
import {
  deleteFromCloudinary,
  isCloudinaryConfigured,
  uploadBufferToCloudinary,
} from "../config/cloudinary.js";
import {
  parseDocumentImageWithGroq,
  parseDocumentTextWithGroq,
} from "../config/groqOcr.js";
import {
  isResendConfigured,
  sendExpiryReminderEmail,
} from "../config/email.js";
import { dispatchDueReminderForDocument } from "../services/expiryReminders.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

// Stateless OCR preview endpoint (never saves to DB or Cloudinary)
router.post("/ocr", upload.single("file"), async (req, res, next) => {
  try {
    let rawText = String(req.body?.rawText || "").trim();
    const fileName = String(
      req.body?.fileName || req.file?.originalname || ""
    ).trim();

    if (
      req.file &&
      req.file.mimetype.startsWith("image/") &&
      process.env.GROQ_VISION_MODEL
    ) {
      try {
        const visionParsed = await parseDocumentImageWithGroq(
          req.file.buffer,
          req.file.mimetype,
          fileName
        );
        return res.json(visionParsed);
      } catch (visionErr) {
        if (!rawText) {
          return next(visionErr);
        }
      }
    }

    if (!rawText && req.file) {
      if (
        req.file.mimetype === "application/pdf" ||
        req.file.mimetype.startsWith("text/")
      ) {
        rawText = req.file.buffer.toString("utf8").slice(0, 12000);
      }
    }

    if (!rawText) {
      return res.json({
        title: fileName.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ").trim(),
        docType: "",
        fields: {
          fullName: "",
          dateOfBirth: "",
          age: null,
          address: "",
          documentNumber: "",
          vehicleNumber: "",
          expiryDate: "",
        },
      });
    }

    const parsed = await parseDocumentTextWithGroq(rawText, fileName);
    return res.json(parsed);
  } catch (err) {
    return next(err);
  }
});

router.use(requireAuth);

function detectMismatches(userDocs) {
  const active = userDocs.filter((d) => d.status === "active");
  if (active.length < 2) return [];

  const mismatches = [];
  for (const [key, label] of [
    ["fullName", "Name spelling"],
    ["address", "Address"],
    ["vehicleNumber", "Vehicle registration"],
  ]) {
    const entries = active
      .filter((d) => d.extractedFields?.[key]?.trim())
      .map((d) => ({
        docId: String(d._id),
        docTitle: d.title,
        value: d.extractedFields[key].trim(),
      }));
    const unique = [...new Set(entries.map((e) => e.value.toLowerCase()))];
    if (unique.length > 1) {
      mismatches.push({ field: label, entries });
    }
  }
  return mismatches;
}

router.get("/", async (req, res, next) => {
  try {
    const userDocs = await Document.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .lean();
    const { folderId, status } = req.query;

    const filtered = userDocs.filter((d) => {
      if (folderId && String(d.folderId) !== String(folderId)) return false;
      if (status && d.status !== status) return false;
      return true;
    });

    return res.json({
      documents: filtered,
      mismatches: detectMismatches(userDocs),
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/", upload.single("file"), async (req, res, next) => {
  try {
    const {
      title,
      docType = "Other",
      folderId,
      expiryDate,
      fullName,
      address,
      vehicleNumber,
      documentNumber,
      dateOfBirth,
      age,
      customFields,
    } = req.body || {};

    const trimmedTitle = String(title || req.file?.originalname || "").trim();
    if (!trimmedTitle) {
      return res.status(400).json({ error: "Document title is required." });
    }

    const plan = PLANS[req.user.planId] || PLANS.free;
    const targetFolder = folderId
      ? await Folder.findOne({ _id: folderId, userId: req.user._id })
      : await Folder.findOne({ userId: req.user._id });

    if (!targetFolder) {
      return res.status(404).json({ error: "Target folder not found." });
    }

    const activeInFolder = await Document.countDocuments({
      userId: req.user._id,
      folderId: targetFolder._id,
      status: "active",
    });

    if (
      plan.folderFileLimit !== null &&
      activeInFolder >= plan.folderFileLimit
    ) {
      return res.status(403).json({
        error: `Free Plan allows up to ${plan.folderFileLimit} files per folder. Choose another folder or upgrade to Premium.`,
      });
    }

    let fileUrl = null;
    let cloudinaryPublicId = null;
    let cloudinaryResourceType = null;

    if (req.file) {
      if (!isCloudinaryConfigured()) {
        return res.status(503).json({
          error:
            "Cloudinary is not configured yet. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET to mng_backend/.env.",
        });
      }
      const uploaded = await uploadBufferToCloudinary(
        req.file.buffer,
        req.file.originalname
      );
      fileUrl = uploaded.secure_url;
      cloudinaryPublicId = uploaded.public_id;
      cloudinaryResourceType = uploaded.resource_type;
    }

    const doc = await Document.create({
      userId: req.user._id,
      folderId: targetFolder._id,
      title: trimmedTitle,
      docType,
      fileName: req.file?.originalname || null,
      fileUrl,
      cloudinaryPublicId,
      cloudinaryResourceType,
      expiryDate: expiryDate || null,
      confirmed: Boolean(expiryDate),
      extractedFields: {
        fullName: fullName?.trim() || undefined,
        address: address?.trim() || undefined,
        vehicleNumber: vehicleNumber?.trim() || undefined,
        documentNumber: documentNumber?.trim() || undefined,
        dateOfBirth: dateOfBirth || undefined,
        age: age !== undefined && age !== "" ? Number(age) : undefined,
        customFields: (() => {
          try {
            const parsed = typeof customFields === "string" ? JSON.parse(customFields) : customFields;
            return Array.isArray(parsed)
              ? parsed.filter((field) => field?.name?.trim()).map((field) => ({ name: field.name.trim(), value: String(field.value || "") }))
              : undefined;
          } catch {
            return undefined;
          }
        })(),
      },
      reminders: {
        days: [30, 7, 2],
        email: true,
        inApp: true,
        whatsapp: false,
      },
      status: "active",
    });

    dispatchDueReminderForDocument(doc._id).catch((error) => {
      console.error("Could not check reminder after document creation:", error.message);
    });

    return res.status(201).json({ document: doc });
  } catch (err) {
    return next(err);
  }
});

router.patch("/:id/confirm", async (req, res, next) => {
  try {
    const { title, expiryDate, extractedFields } = req.body || {};
    const doc = await Document.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!doc) {
      return res.status(404).json({ error: "Document not found." });
    }

    if (title !== undefined) {
      const trimmedTitle = String(title).trim();
      if (!trimmedTitle) {
        return res.status(400).json({ error: "Document title cannot be empty." });
      }
      doc.title = trimmedTitle;
    }
    if (expiryDate !== undefined) doc.expiryDate = expiryDate || null;
    if (extractedFields && typeof extractedFields === "object") {
      doc.extractedFields = { ...doc.extractedFields, ...extractedFields };
    }
    doc.confirmed = true;
    await doc.save();
    dispatchDueReminderForDocument(doc._id).catch((error) => {
      console.error("Could not check reminder after document confirmation:", error.message);
    });

    return res.json({ document: doc });
  } catch (err) {
    return next(err);
  }
});

router.patch("/:id/reminders", async (req, res, next) => {
  try {
    const { days, email, inApp, whatsapp } = req.body || {};
    const plan = PLANS[req.user.planId] || PLANS.free;

    if (whatsapp === true && !plan.whatsappRemindersAllowed) {
      return res.status(403).json({
        error: "WhatsApp reminders are available on the Premium Plan.",
      });
    }

    const doc = await Document.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!doc) {
      return res.status(404).json({ error: "Document not found." });
    }

    if (Array.isArray(days)) {
      doc.reminders.days = days
        .map(Number)
        .filter((d) => plan.reminderDaysAllowed.includes(d));
    }
    if (typeof email === "boolean") doc.reminders.email = email;
    if (typeof inApp === "boolean") doc.reminders.inApp = inApp;
    if (typeof whatsapp === "boolean") doc.reminders.whatsapp = whatsapp;
    await doc.save();
    dispatchDueReminderForDocument(doc._id).catch((error) => {
      console.error("Could not check reminder after reminder settings changed:", error.message);
    });

    return res.json({ document: doc });
  } catch (err) {
    return next(err);
  }
});

router.post("/:id/send-reminder", async (req, res, next) => {
  try {
    if (!isResendConfigured()) {
      return res.status(503).json({
        error: "Email delivery is not configured in mng_backend/.env.",
      });
    }

    const doc = await Document.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!doc) {
      return res.status(404).json({ error: "Document not found." });
    }
    if (!doc.confirmed || !doc.expiryDate) {
      return res.status(400).json({
        error: "Confirm the document expiry date before sending an email reminder.",
      });
    }
    if (!doc.reminders?.email) {
      return res.status(400).json({
        error: "Email reminders are turned off for this document.",
      });
    }

    const diffDays = Math.ceil(
      (new Date(doc.expiryDate).setHours(0, 0, 0, 0) -
        new Date().setHours(0, 0, 0, 0)) /
        (1000 * 60 * 60 * 24)
    );
    const daysLeftLabel =
      diffDays < 0
        ? `Expired ${Math.abs(diffDays)} days ago`
        : diffDays === 0
        ? "Expires today"
        : `${diffDays} days remaining`;

    const result = await sendExpiryReminderEmail({
      to: req.user.email,
      userName: req.user.name,
      docTitle: doc.title,
      expiryDate: doc.expiryDate,
      daysLeftLabel,
    });

    return res.json({ sent: true, emailId: result.id || null });
  } catch (err) {
    return next(err);
  }
});

router.post("/:id/renew", async (req, res, next) => {
  try {
    const { newTitle, newExpiryDate } = req.body || {};
    if (!newExpiryDate) {
      return res.status(400).json({ error: "New expiry date is required." });
    }

    const oldDoc = await Document.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!oldDoc) {
      return res.status(404).json({ error: "Document not found." });
    }

    oldDoc.status = "archived";
    await oldDoc.save();

    const replacement = await Document.create({
      userId: req.user._id,
      folderId: oldDoc.folderId,
      title: String(newTitle || `${oldDoc.title} (Renewed)`).trim(),
      docType: oldDoc.docType,
      expiryDate: newExpiryDate,
      confirmed: true,
      extractedFields: oldDoc.extractedFields,
      reminders: oldDoc.reminders,
      status: "active",
    });

    return res.status(201).json({
      renewedDocument: replacement,
      archivedDocumentId: String(oldDoc._id),
    });
  } catch (err) {
    return next(err);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    const target = await Document.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!target) {
      return res.status(404).json({ error: "Document not found." });
    }

    if (target.cloudinaryPublicId) {
      await deleteFromCloudinary(
        target.cloudinaryPublicId,
        target.cloudinaryResourceType
      );
    }

    await Document.deleteOne({ _id: target._id });
    return res.json({ deleted: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
