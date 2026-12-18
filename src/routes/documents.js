import { Router } from "express";
import multer from "multer";
import mongoose from "mongoose";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { requireAuth } from "../middleware/auth.js";
import { PLANS } from "../config/plans.js";
import {
  extractUnlockedFolderIds,
  recordSecurityLog,
} from "../services/securityService.js";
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
import { ocrRateLimiter } from "../middleware/rateLimiter.js";
import { ConsistencyResolution } from "../models/ConsistencyResolution.js";
import { persistConsistencyReport } from '../services/consistencyPersistence.js';
import { resolvePersonAssignment, migratePersonAssignments } from '../services/personIdentityService.js';
import {
  buildConsistencyReport,
  normalizeIdentityGroup,
} from "../services/consistencyEngine.js";
import { FamilyGroup } from "../models/FamilyGroup.js";
import { FamilyDocumentShare } from "../models/FamilyDocumentShare.js";
import { hasActiveFamilyPlan } from "../services/familyAccess.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

// Stateless OCR preview endpoint (never saves to DB or Cloudinary)
router.post("/ocr", requireAuth, ocrRateLimiter, upload.single("file"), async (req, res, next) => {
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
          careOf: "",
          fatherName: "",
          motherName: "",
          gender: "",
          email: "",
          mobileNumber: "",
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

export async function getLockedFolderIds(req) {
  const protectedFolders = await Folder.find({
    userId: req.user._id,
    isProtected: true,
  })
    .select("_id")
    .lean();
  const unlockedIds = extractUnlockedFolderIds(req, req.user);
  return new Set(
    protectedFolders
      .map((f) => String(f._id))
      .filter((id) => !unlockedIds.has(id))
  );
}

export async function blockIfFolderLocked(req, res, folderId, lockedSet = null) {
  const locked = lockedSet || (await getLockedFolderIds(req));
  const key = String(folderId);
  if (!locked.has(key)) return false;
  await recordSecurityLog({
    userId: req.user._id,
    eventType: "protected_api_access_blocked",
    status: "blocked",
    targetType: "folder",
    targetId: key,
    req,
    details: `Blocked direct API request (${req.method} ${req.originalUrl}) to locked protected folder.`,
  });
  res.status(403).json({
    error: "This folder is password-protected. Verify your security password to unlock it.",
    code: "FOLDER_LOCKED",
    folderId: key,
  });
  return true;
}

async function refreshDocumentIssues(req) {
  try {
    const locked = await getLockedFolderIds(req);
    const [docs, folders] = await Promise.all([
      Document.find({ userId: req.user._id, folderId: { $nin: [...locked] } }).lean(),
      Folder.find({ userId: req.user._id }).select('name').lean(),
    ]);
    const accessible = docs.filter(d => !locked.has(String(d.folderId)));
    await migratePersonAssignments(req.user._id, accessible);
    const resolutions = await ConsistencyResolution.find({ userId: req.user._id,
      documentIds: { $not: { $elemMatch: { $nin: accessible.map(d => d._id) } } },
    }).lean();
    await persistConsistencyReport(req.user._id, accessible, resolutions, folders);
    return true;
  } catch {
    console.error('Document consistency refresh failed; dashboard will retry.');
    return false;
  }
}

export async function blockExpiredFamilyMutation(req, res, folderId) {
  const folder = await Folder.findOne({ _id: folderId, userId: req.user._id });
  if (!folder?.familyGroupId || await hasActiveFamilyPlan(req.user)) return false;
  res.status(403).json({ error: "This family folder is read-only until the owner renews Premium.", readOnly: true, upgradeRequired: true });
  return true;
}



function detectMismatches(userDocs, resolutions = []) {
  const report = buildConsistencyReport(userDocs, resolutions, []);
  return report.mismatches
    .filter((m) => m.reviewStatus !== "resolved" && m.reviewStatus !== "ignored")
    .map((m) => ({
      id: m.id,
      pairKey: m.pairKey,
      field: m.fieldLabel,
      fieldKey: m.fieldKey,
      identityGroupId: m.identityGroupId,
      identityGroupLabel: m.identityGroupLabel,
      severity: m.severity,
      differenceKind: m.differenceKind,
      explanation: m.explanation,
      entries: m.documents.map((d) => ({
        docId: d.docId,
        docTitle: d.docTitle,
        value: d.value,
      })),
    }));
}

const RELATED_CATEGORY_GROUPS = [
  {
    name: "Vehicle & Driving",
    pattern: /(vehicle|car|bike|motor|driving\s*licen|puc|rc\b|insurance)/i,
  },
  {
    name: "Identity & Travel",
    pattern: /(passport|visa|aadhaar|pan\b|identity|id\s*card)/i,
  },
  {
    name: "Home & Utilities",
    pattern: /(property|deed|rent|lease|electricity|water|gas|utility|tax)/i,
  },
  {
    name: "Health & Warranties",
    pattern: /(warranty|appliance|gym|membership|health|medical|appointment)/i,
  },
];

function classifyGraphGroup(doc) {
  const text = `${doc.docType || ""} ${doc.title || ""}`;
  return RELATED_CATEGORY_GROUPS.find((g) => g.pattern.test(text))?.name || null;
}

function buildRelationshipGraph(docs, folders) {
  const folderMap = new Map(folders.map((f) => [String(f._id), f.name]));
  const activeDocs = docs.filter((d) => d.status === "active");

  const nodes = activeDocs.map((d) => ({
    id: String(d._id),
    title: d.title,
    docType: d.docType || "Other",
    folderId: String(d.folderId),
    folderName: folderMap.get(String(d.folderId)) || "Folder",
    expiryDate: d.expiryDate || null,
    fileUrl: d.fileUrl || null,
    fileName: d.fileName || null,
    fullName: d.extractedFields?.fullName || null,
    vehicleNumber: d.extractedFields?.vehicleNumber || null,
    documentNumber: d.extractedFields?.documentNumber || null,
    group: classifyGraphGroup(d),
  }));

  const edgeMap = new Map();
  const addEdge = (sourceId, targetId, kind, reason) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const [a, b] = sourceId < targetId ? [sourceId, targetId] : [targetId, sourceId];
    const key = `${a}:${b}:${kind}`;
    if (!edgeMap.has(key)) {
      edgeMap.set(key, { id: key, source: a, target: b, kind, reason });
    }
  };

  const activeIdSet = new Set(nodes.map((n) => n.id));
  for (const doc of activeDocs) {
    const srcId = String(doc._id);
    for (const relId of doc.relatedDocumentIds || []) {
      const tgtId = String(relId);
      if (activeIdSet.has(tgtId)) {
        addEdge(srcId, tgtId, "manual", "Linked manually");
      }
    }
  }

  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];

      if (
        a.vehicleNumber &&
        b.vehicleNumber &&
        a.vehicleNumber.replace(/\s+/g, "").toLowerCase() ===
          b.vehicleNumber.replace(/\s+/g, "").toLowerCase()
      ) {
        addEdge(a.id, b.id, "vehicle", `Same vehicle (${a.vehicleNumber})`);
      }

      if (
        a.documentNumber &&
        b.documentNumber &&
        a.documentNumber.trim().length >= 4 &&
        a.documentNumber.trim().toLowerCase() === b.documentNumber.trim().toLowerCase()
      ) {
        addEdge(a.id, b.id, "reference", `Shared ID (${a.documentNumber})`);
      }

      if (
        a.fullName &&
        b.fullName &&
        a.fullName.trim().length >= 3 &&
        a.fullName.trim().toLowerCase() === b.fullName.trim().toLowerCase()
      ) {
        addEdge(a.id, b.id, "holder", `Same holder (${a.fullName.trim()})`);
      }

      if (a.group && b.group && a.group === b.group) {
        addEdge(a.id, b.id, "category", a.group);
      } else if (a.folderId === b.folderId) {
        addEdge(a.id, b.id, "folder", `Same folder (${a.folderName})`);
      }
    }
  }

  return { nodes, edges: [...edgeMap.values()] };
}

router.get("/relationship-graph", async (req, res, next) => {
  try {
    const plan = PLANS[req.user.planId] || PLANS.free;
    if (!plan.relationshipGraphAllowed) {
      return res.status(403).json({
        error: "Document relationship graph is available on the Premium Plan.",
        upgradeRequired: true,
      });
    }

    const [docs, folders, lockedIds] = await Promise.all([
      Document.find({ userId: req.user._id, status: "active" })
        .sort({ createdAt: -1 })
        .lean(),
      Folder.find({ userId: req.user._id }).select("name isProtected").lean(),
      getLockedFolderIds(req),
    ]);

    const accessibleDocs = docs.filter((d) => !lockedIds.has(String(d.folderId)));
    return res.json({
      ...buildRelationshipGraph(accessibleDocs, folders),
      lockedFolderCount: lockedIds.size,
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/", async (req, res, next) => {
  try {
    const [userDocs, lockedIds, resolutions] = await Promise.all([
      Document.find({ userId: req.user._id }).sort({ createdAt: -1 }).lean(),
      getLockedFolderIds(req),
      mongoose.connection?.readyState === 1
        ? ConsistencyResolution.find({ userId: req.user._id }).lean().catch(() => [])
        : Promise.resolve([]),
    ]);
    const { folderId, status } = req.query;

    if (folderId && (await blockIfFolderLocked(req, res, folderId, lockedIds))) {
      return;
    }

    const accessibleDocs = userDocs.filter(
      (d) => !lockedIds.has(String(d.folderId))
    );
    await migratePersonAssignments(req.user._id, accessibleDocs);

    const filtered = accessibleDocs.filter((d) => {
      if (folderId && String(d.folderId) !== String(folderId)) return false;
      if (status && d.status !== status) return false;
      return true;
    });

    return res.json({
      documents: filtered,
      mismatches: detectMismatches(accessibleDocs, resolutions),
      lockedFolderIds: [...lockedIds],
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid document id." });
    }
    let doc = await Document.findOne({
      _id: req.params.id,
      userId: req.user._id,
    }).lean();
    let sharedReadOnly = false;
    if (!doc) {
      const memberships = mongoose.connection.readyState === 1 || Object.prototype.hasOwnProperty.call(FamilyGroup, "find")
        ? await FamilyGroup.find({
          members: { $elemMatch: { userId: req.user._id, status: "accepted" } },
        }).select("_id").lean()
        : [];
      const groupIds = memberships.map((group) => group._id);
      const [familyDoc, directShare] = await Promise.all([
        Document.findOne({ _id: req.params.id, status: "active" }).lean(),
        FamilyDocumentShare.findOne({ documentId: req.params.id, familyGroupId: { $in: groupIds }, sharedWithUserIds: req.user._id }).lean(),
      ]);
      if (familyDoc) {
        const folder = await Folder.findOne({ _id: familyDoc.folderId, familyGroupId: { $in: groupIds }, sharedWithUserIds: req.user._id, isProtected: { $ne: true } }).select("_id").lean();
        if (folder) doc = familyDoc;
      }
      if (!doc && directShare) {
        doc = await Document.findOne({ _id: req.params.id, userId: directShare.ownerId, status: "active" }).lean();
        if (doc) {
          const sourceFolder = await Folder.findOne({ _id: doc.folderId, isProtected: true }).select("_id").lean();
          if (sourceFolder) doc = null;
        }
      }
      sharedReadOnly = Boolean(doc);
    }
    if (!doc) {
      return res.status(404).json({ error: "Document not found." });
    }
    if (await blockIfFolderLocked(req, res, doc.folderId)) {
      return;
    }
    if (sharedReadOnly) {
      const { fileUrl, cloudinaryPublicId, ...safeDocument } = doc;
      return res.json({ document: { ...safeDocument, fileUrl: null, sharedReadOnly: true } });
    }
    return res.json({ document: doc });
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
      careOf,
      fatherName,
      motherName,
      gender,
      email,
      mobileNumber,
      address,
      vehicleNumber,
      documentNumber,
      dateOfBirth,
      age,
      customFields,
      identityGroup,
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
    if (await blockIfFolderLocked(req, res, targetFolder._id)) {
      return;
    }
    if (await blockExpiredFamilyMutation(req, res, targetFolder._id)) return;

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

    const parsedExtractedFields = {
      fullName: fullName?.trim() || undefined,
      careOf: careOf?.trim() || undefined,
      fatherName: fatherName?.trim() || undefined,
      motherName: motherName?.trim() || undefined,
      gender: gender?.trim() || undefined,
      email: email?.trim() ? String(email).trim().toLowerCase() : undefined,
      mobileNumber: mobileNumber?.trim() || undefined,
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
    };

    const rawIdentityGroup = (() => {
      try {
        const raw =
          typeof identityGroup === "string" ? JSON.parse(identityGroup) : identityGroup;
        return raw && typeof raw === "object"
          ? raw : null;
      } catch {
        return null;
      }
    })();
    const parsedIdentityGroup = await resolvePersonAssignment(req.user._id, rawIdentityGroup);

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
      extractedFields: parsedExtractedFields,
      originalOcrFields: { ...parsedExtractedFields },
      identityGroup: parsedIdentityGroup,
      ocrText: String(req.body?.ocrText || "").trim().slice(0, 50000),
      pages: (() => {
        try {
          const rawPages = req.body?.pages;
          const parsed = typeof rawPages === "string" ? JSON.parse(rawPages) : rawPages;
          if (!Array.isArray(parsed)) return [];
          return parsed
            .filter((p) => p && Number.isFinite(Number(p.pageNumber)))
            .slice(0, 20)
            .map((p) => ({
              pageNumber: Number(p.pageNumber),
              text: String(p.text || "").trim().slice(0, 12000),
            }));
        } catch {
          return [];
        }
      })(),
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

    const consistencyUpdated = await refreshDocumentIssues(req);
    return res.status(201).json({ document: doc, consistencyUpdated });
  } catch (err) {
    return next(err);
  }
});

router.patch("/:id/confirm", async (req, res, next) => {
  try {
    const { title, expiryDate, extractedFields, identityGroup } = req.body || {};
    const doc = await Document.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!doc) {
      return res.status(404).json({ error: "Document not found." });
    }
    if (await blockIfFolderLocked(req, res, doc.folderId)) {
      return;
    }
    if (await blockExpiredFamilyMutation(req, res, doc.folderId)) return;

    if (title !== undefined) {
      const trimmedTitle = String(title).trim();
      if (!trimmedTitle) {
        return res.status(400).json({ error: "Document title cannot be empty." });
      }
      doc.title = trimmedTitle;
    }
    if (expiryDate !== undefined) doc.expiryDate = expiryDate || null;
    if (identityGroup && typeof identityGroup === "object") {
      doc.identityGroup = await resolvePersonAssignment(req.user._id, identityGroup, doc.identityGroup);
    }
    if (extractedFields && typeof extractedFields === "object") {
      const existing = doc.extractedFields?.toObject
        ? doc.extractedFields.toObject()
        : doc.extractedFields || {};
      // Preserve initial OCR values separately before overwriting extractedFields
      if (!doc.originalOcrFields || typeof doc.originalOcrFields !== "object") {
        doc.originalOcrFields = { ...existing };
        doc.markModified("originalOcrFields");
      }
      const nextFields = { ...existing, ...extractedFields };
      if (nextFields.mobileNumber !== undefined) {
        nextFields.mobileNumber = String(nextFields.mobileNumber || "").trim();
      }
      if (nextFields.email !== undefined) {
        nextFields.email = String(nextFields.email || "").trim().toLowerCase();
      }
      const auditNow = new Date();
      for (const fieldKey of [
        "fullName",
        "careOf",
        "fatherName",
        "motherName",
        "gender",
        "email",
        "mobileNumber",
        "address",
        "vehicleNumber",
        "documentNumber",
        "dateOfBirth",
      ]) {
        const beforeVal = String(existing[fieldKey] ?? "").trim();
        const afterVal = String(nextFields[fieldKey] ?? "").trim();
        if (extractedFields[fieldKey] !== undefined && beforeVal !== afterVal) {
          doc.fieldCorrections = doc.fieldCorrections || [];
          doc.fieldCorrections.push({
            fieldName: fieldKey,
            originalValue: String(doc.originalOcrFields?.[fieldKey] ?? beforeVal),
            correctedValue: afterVal,
            reason: "Manual edit in document review",
            correctedAt: auditNow,
          });
        }
      }
      doc.extractedFields = nextFields;
    }
    doc.confirmed = true;
    await doc.save();
    dispatchDueReminderForDocument(doc._id).catch((error) => {
      console.error("Could not check reminder after document confirmation:", error.message);
    });

    const consistencyUpdated = await refreshDocumentIssues(req);
    return res.json({ document: doc, consistencyUpdated });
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
    if (await blockIfFolderLocked(req, res, doc.folderId)) {
      return;
    }
    if (await blockExpiredFamilyMutation(req, res, doc.folderId)) return;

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
    if (await blockIfFolderLocked(req, res, doc.folderId)) {
      return;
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
    if (await blockIfFolderLocked(req, res, oldDoc.folderId)) {
      return;
    }
    if (await blockExpiredFamilyMutation(req, res, oldDoc.folderId)) return;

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
      identityGroup: oldDoc.identityGroup,
      originalOcrFields: oldDoc.originalOcrFields,
      reminders: oldDoc.reminders,
      status: "active",
    });

    const consistencyUpdated = await refreshDocumentIssues(req);
    return res.status(201).json({
      renewedDocument: replacement,
      consistencyUpdated,
      archivedDocumentId: String(oldDoc._id),
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/:id/links", async (req, res, next) => {
  try {
    const plan = PLANS[req.user.planId] || PLANS.free;
    if (!plan.relationshipGraphAllowed) {
      return res.status(403).json({
        error: "Document relationship graph is available on the Premium Plan.",
      });
    }

    const { targetDocumentId } = req.body || {};
    if (!targetDocumentId || String(targetDocumentId) === String(req.params.id)) {
      return res.status(400).json({ error: "Select another document to link." });
    }

    const [sourceDoc, targetDoc] = await Promise.all([
      Document.findOne({ _id: req.params.id, userId: req.user._id, status: "active" }),
      Document.findOne({ _id: targetDocumentId, userId: req.user._id, status: "active" }),
    ]);
    if (!sourceDoc || !targetDoc) {
      return res.status(404).json({ error: "Document not found." });
    }
    const lockedIds = await getLockedFolderIds(req);
    if (await blockIfFolderLocked(req, res, sourceDoc.folderId, lockedIds)) {
      return;
    }
    if (await blockExpiredFamilyMutation(req, res, sourceDoc.folderId)) return;
    if (await blockIfFolderLocked(req, res, targetDoc.folderId, lockedIds)) {
      return;
    }
    if (await blockExpiredFamilyMutation(req, res, targetDoc.folderId)) return;

    await Promise.all([
      Document.updateOne(
        { _id: sourceDoc._id },
        { $addToSet: { relatedDocumentIds: targetDoc._id } }
      ),
      Document.updateOne(
        { _id: targetDoc._id },
        { $addToSet: { relatedDocumentIds: sourceDoc._id } }
      ),
    ]);

    return res.json({ linked: true });
  } catch (err) {
    return next(err);
  }
});

router.delete("/:id/links/:targetId", async (req, res, next) => {
  try {
    const plan = PLANS[req.user.planId] || PLANS.free;
    if (!plan.relationshipGraphAllowed) {
      return res.status(403).json({
        error: "Document relationship graph is available on the Premium Plan.",
      });
    }

    const [sourceDoc, targetDoc] = await Promise.all([
      Document.findOne({ _id: req.params.id, userId: req.user._id }).select("folderId").lean(),
      Document.findOne({ _id: req.params.targetId, userId: req.user._id }).select("folderId").lean(),
    ]);
    const lockedIds = await getLockedFolderIds(req);
    if (sourceDoc && (await blockIfFolderLocked(req, res, sourceDoc.folderId, lockedIds))) {
      return;
    }
    if (sourceDoc && (await blockExpiredFamilyMutation(req, res, sourceDoc.folderId))) return;
    if (targetDoc && (await blockIfFolderLocked(req, res, targetDoc.folderId, lockedIds))) {
      return;
    }
    if (targetDoc && (await blockExpiredFamilyMutation(req, res, targetDoc.folderId))) return;

    await Promise.all([
      Document.updateOne(
        { _id: req.params.id, userId: req.user._id },
        { $pull: { relatedDocumentIds: req.params.targetId } }
      ),
      Document.updateOne(
        { _id: req.params.targetId, userId: req.user._id },
        { $pull: { relatedDocumentIds: req.params.id } }
      ),
    ]);

    return res.json({ unlinked: true });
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
    if (await blockIfFolderLocked(req, res, target.folderId)) {
      return;
    }
    if (await blockExpiredFamilyMutation(req, res, target.folderId)) return;

    if (target.cloudinaryPublicId) {
      await deleteFromCloudinary(
        target.cloudinaryPublicId,
        target.cloudinaryResourceType
      );
    }

    await Document.deleteOne({ _id: target._id });
    await Document.updateMany(
      { userId: req.user._id },
      { $pull: { relatedDocumentIds: target._id } }
    );
    await refreshDocumentIssues(req);
    return res.json({ deleted: true });
  } catch (err) {
    return next(err);
  }
});

router.use((err, req, res, next) => {
  if (err.status === 400 || err.status === 404 || err.status === 409) return res.status(err.status).json({ error: err.message });
  return next(err);
});
export default router;
