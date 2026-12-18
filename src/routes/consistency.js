import express from "express";
import mongoose from "mongoose";
import multer from "multer";
import { requireAuth } from "../middleware/auth.js";
import { Document } from "../models/Document.js";
import { persistConsistencyReport } from '../services/consistencyPersistence.js';
import { resolvePersonAssignment, migratePersonAssignments, listPersonIdentities } from '../services/personIdentityService.js';
import { Folder } from "../models/Folder.js";
import {
  ConsistencyResolution,
  RESOLUTION_TYPES,
} from "../models/ConsistencyResolution.js";
import {
  isCloudinaryConfigured,
  uploadBufferToCloudinary,
} from "../config/cloudinary.js";
import {
  buildConsistencyReport,
  buildPairKey,
  buildValuesFingerprint,
  extractSemanticFieldsForDocument,
  normalizeIdentityGroup,
} from "../services/consistencyEngine.js";
import {
  blockIfFolderLocked,
  blockExpiredFamilyMutation,
  getLockedFolderIds,
} from "./documents.js";

const router = express.Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const EDITABLE_EXTRACTED_KEYS = new Set([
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
  "expiryDate",
]);

async function loadAccessibleConsistencyState(req) {
  const lockedIds = await getLockedFolderIds(req);
  const [docs, folders] = await Promise.all([
    Document.find({ userId: req.user._id, folderId: { $nin: [...lockedIds] } })
      .sort({ createdAt: -1 })
      .lean(),
    Folder.find({ userId: req.user._id }).select("name isProtected scope").lean(),
  ]);

  const accessibleDocs = docs.filter((d) => !lockedIds.has(String(d.folderId)));
  await migratePersonAssignments(req.user._id, accessibleDocs);
  const resolutions = await ConsistencyResolution.find({ userId: req.user._id,
    documentIds: { $not: { $elemMatch: { $nin: accessibleDocs.map(d => d._id) } } },
  }).lean();
  const report = await persistConsistencyReport(req.user._id, accessibleDocs, resolutions, folders);

  if (report.stalePairKeys.length > 0) {
    const now = new Date();
    await Promise.all(
      report.stalePairKeys.map((item) =>
        ConsistencyResolution.updateOne(
          { _id: item.resolutionId, userId: req.user._id },
          {
            $set: {
              status: "pending_review",
              reopenedAt: now,
              reopenReason: item.reopenReason,
            },
            $push: {
              history: {
                action: "auto_reopened_on_change",
                status: "pending_review",
                notes: item.reopenReason,
                timestamp: now,
              },
            },
          }
        )
      )
    );
  }

  return {
    report: { ...report, people: await listPersonIdentities(req.user._id) },
    lockedFolderCount: lockedIds.size,
  };
}

router.get("/", async (req, res, next) => {
  try {
    const { report, lockedFolderCount } = await loadAccessibleConsistencyState(req);
    return res.json({
      ...report,
      lockedFolderCount,
    });
  } catch (err) {
    return next(err);
  }
});

router.patch("/documents/:id/identity", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid document id." });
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

    const normalizedGroup = await resolvePersonAssignment(req.user._id, req.body || {}, doc.identityGroup);
    doc.identityGroup = {
      ...normalizedGroup,
      updatedAt: new Date(),
    };
    await doc.save();

    const { report, lockedFolderCount } = await loadAccessibleConsistencyState(req);
    return res.json({
      document: doc,
      ...report,
      lockedFolderCount,
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/resolutions", async (req, res, next) => {
  try {
    const {
      documentIds,
      fieldKey,
      resolutionType,
      notes = "",
      identityUpdates = [],
    } = req.body || {};

    if (!Array.isArray(documentIds) || documentIds.length !== 2) {
      return res.status(400).json({ error: "Exactly two documentIds are required." });
    }
    if (!documentIds.every((id) => mongoose.isValidObjectId(id))) {
      return res.status(400).json({ error: "Invalid document id supplied." });
    }
    if (!fieldKey || typeof fieldKey !== "string") {
      return res.status(400).json({ error: "fieldKey is required." });
    }
    if (!RESOLUTION_TYPES.includes(resolutionType)) {
      return res.status(400).json({ error: "Invalid resolutionType." });
    }

    const [docA, docB] = await Promise.all([
      Document.findOne({ _id: documentIds[0], userId: req.user._id, status: "active" }),
      Document.findOne({ _id: documentIds[1], userId: req.user._id, status: "active" }),
    ]);
    if (!docA || !docB) {
      return res.status(404).json({ error: "One or both documents were not found." });
    }

    const lockedIds = await getLockedFolderIds(req);
    if (await blockIfFolderLocked(req, res, docA.folderId, lockedIds)) return;
    if (await blockIfFolderLocked(req, res, docB.folderId, lockedIds)) return;

    // Optional atomic identity reassignment when resolving as "different_people"
    if (resolutionType === "different_people" && Array.isArray(identityUpdates)) {
      for (const update of identityUpdates) {
        if (!update?.docId || !mongoose.isValidObjectId(update.docId)) continue;
        const target =
          String(update.docId) === String(docA._id)
            ? docA
            : String(update.docId) === String(docB._id)
            ? docB
            : null;
        if (!target) continue;
        if (await blockIfFolderLocked(req, res, target.folderId, lockedIds)) return;
        if (await blockExpiredFamilyMutation(req, res, target.folderId)) return;
        target.identityGroup = {
          ...await resolvePersonAssignment(req.user._id, update, target.identityGroup),
          updatedAt: new Date(),
        };
        await target.save();
      }
    }

    const sortedDocs = [docA, docB].sort((a, b) =>
      String(a._id).localeCompare(String(b._id))
    );
    const pairKey = buildPairKey(sortedDocs[0]._id, sortedDocs[1]._id, fieldKey);
    const valueSnapshot = sortedDocs.map((doc) => {
      const semantic = extractSemanticFieldsForDocument(doc);
      return {
        docId: doc._id,
        docTitle: doc.title,
        docType: doc.docType || "Other",
        value: semantic[fieldKey] || String(doc.extractedFields?.[fieldKey] || ""),
        originalOcrValue: String(
          doc.originalOcrFields?.[fieldKey] || doc.extractedFields?.[fieldKey] || ""
        ),
      };
    });
    const valuesFingerprint = buildValuesFingerprint(valueSnapshot);
    const groupInfo = normalizeIdentityGroup(docA.identityGroup);
    const nextStatus =
      resolutionType === "ignore_or_review_later" ? "ignored" : "resolved";
    const now = new Date();
    const fieldLabel =
      String(req.body?.fieldLabel || "").trim() || fieldKey;

    const historyEntry = {
      action: nextStatus === "ignored" ? "ignored" : "resolved",
      resolutionType,
      status: nextStatus,
      notes: String(notes || "").trim().slice(0, 1000),
      valueSnapshot,
      timestamp: now,
    };

    const existing = await ConsistencyResolution.findOne({
      userId: req.user._id,
      pairKey,
    });

    let resolution;
    if (existing) {
      existing.documentIds = sortedDocs.map((d) => d._id);
      existing.fieldKey = fieldKey;
      existing.fieldLabel = fieldLabel;
      existing.identityGroupId = groupInfo.id;
      existing.identityGroupLabel = groupInfo.label;
      existing.originalExtractedValues = valueSnapshot;
      existing.valuesFingerprint = valuesFingerprint;
      existing.resolutionType = resolutionType;
      existing.status = nextStatus;
      existing.notes = historyEntry.notes;
      existing.reopenReason = "";
      existing.resolvedAt = nextStatus === "resolved" ? now : existing.resolvedAt;
      existing.history.push(historyEntry);
      resolution = await existing.save();
    } else {
      resolution = await ConsistencyResolution.create({
        userId: req.user._id,
        pairKey,
        documentIds: sortedDocs.map((d) => d._id),
        fieldKey,
        fieldLabel,
        identityGroupId: groupInfo.id,
        identityGroupLabel: groupInfo.label,
        originalExtractedValues: valueSnapshot,
        valuesFingerprint,
        resolutionType,
        status: nextStatus,
        notes: historyEntry.notes,
        resolvedAt: nextStatus === "resolved" ? now : null,
        history: [historyEntry],
      });
    }

    const { report, lockedFolderCount } = await loadAccessibleConsistencyState(req);
    return res.json({
      resolution,
      ...report,
      lockedFolderCount,
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/resolutions/:id/reopen", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid resolution id." });
    }
    const existing = await ConsistencyResolution.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!existing) {
      return res.status(404).json({ error: "Resolution record not found." });
    }

    const relatedDocs = await Document.find({
      _id: { $in: existing.documentIds },
      userId: req.user._id,
    })
      .select("folderId")
      .lean();
    const lockedIds = await getLockedFolderIds(req);
    for (const d of relatedDocs) {
      if (await blockIfFolderLocked(req, res, d.folderId, lockedIds)) return;
    }

    const now = new Date();
    const notes = String(req.body?.notes || "Reopened by user for review.").trim().slice(0, 1000);
    existing.status = "reopened";
    existing.reopenedAt = now;
    existing.reopenReason = notes;
    existing.history.push({
      action: "reopened",
      resolutionType: existing.resolutionType,
      status: "reopened",
      notes,
      timestamp: now,
    });
    await existing.save();

    const { report, lockedFolderCount } = await loadAccessibleConsistencyState(req);
    return res.json({
      resolution: existing,
      ...report,
      lockedFolderCount,
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/documents/:id/correct-ocr", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid document id." });
    }
    const { fieldKey, correctedValue, reason = "Explicit OCR correction by user" } = req.body || {};
    if (!EDITABLE_EXTRACTED_KEYS.has(String(fieldKey || "").trim())) {
      return res.status(400).json({ error: "Unsupported fieldKey for OCR correction." });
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

    const existingFields = doc.extractedFields?.toObject
      ? doc.extractedFields.toObject()
      : { ...(doc.extractedFields || {}) };
    const targetKey = String(fieldKey).trim();
    const currentValue = targetKey === "expiryDate"
      ? String(doc.expiryDate || "")
      : String(existingFields[targetKey] || "");

    // Preserve original OCR snapshot before applying the explicit correction
    if (!doc.originalOcrFields || typeof doc.originalOcrFields !== "object") {
      doc.originalOcrFields = { ...existingFields, expiryDate: doc.expiryDate || "" };
    }

    const originalValue = String(
      doc.originalOcrFields?.[targetKey] ?? currentValue
    );
    const nextValue = String(correctedValue || "").trim();
    if (!nextValue) {
      return res.status(400).json({ error: "Corrected value cannot be empty." });
    }

    if (targetKey === "expiryDate") {
      doc.expiryDate = nextValue;
    } else {
      doc.extractedFields = {
        ...existingFields,
        [targetKey]: nextValue,
      };
    }
    doc.fieldCorrections.push({
      fieldName: targetKey,
      originalValue,
      correctedValue: nextValue,
      reason: String(reason || "").trim().slice(0, 500),
      correctedAt: new Date(),
    });
    doc.markModified("originalOcrFields");
    doc.confirmed = true;
    await doc.save();

    const { report, lockedFolderCount } = await loadAccessibleConsistencyState(req);
    return res.json({
      document: doc,
      ...report,
      lockedFolderCount,
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/documents/:id/reupload", upload.single("file"), async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid document id." });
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

    const body = req.body || {};
    const existingFields = doc.extractedFields?.toObject
      ? doc.extractedFields.toObject()
      : { ...(doc.extractedFields || {}) };

    if (req.file) {
      if (!isCloudinaryConfigured()) {
        return res.status(503).json({
          error: "Cloudinary is not configured yet.",
        });
      }
      const uploaded = await uploadBufferToCloudinary(
        req.file.buffer,
        req.file.originalname
      );
      doc.fileName = req.file.originalname;
      doc.fileUrl = uploaded.secure_url;
      doc.cloudinaryPublicId = uploaded.public_id;
      doc.cloudinaryResourceType = uploaded.resource_type;
    }

    const incomingFields =
      body.extractedFields && typeof body.extractedFields === "string"
        ? JSON.parse(body.extractedFields)
        : body.extractedFields && typeof body.extractedFields === "object"
        ? body.extractedFields
        : {};

    const mergedExtracted = { ...existingFields };
    for (const key of EDITABLE_EXTRACTED_KEYS) {
      const candidate = incomingFields[key] !== undefined ? incomingFields[key] : body[key];
      if (candidate !== undefined) {
        mergedExtracted[key] = String(candidate || "").trim() || undefined;
      }
    }

    // Store fresh OCR snapshot separately when re-uploaded while keeping prior corrections intact
    doc.originalOcrFields = { ...mergedExtracted };
    doc.markModified("originalOcrFields");
    doc.extractedFields = mergedExtracted;

    if (body.title !== undefined && String(body.title).trim()) {
      doc.title = String(body.title).trim();
    }
    if (body.docType !== undefined && String(body.docType).trim()) {
      doc.docType = String(body.docType).trim();
    }
    if (body.expiryDate !== undefined) {
      doc.expiryDate = body.expiryDate || null;
      doc.confirmed = Boolean(body.expiryDate);
    }
    if (body.ocrText !== undefined) {
      doc.ocrText = String(body.ocrText || "").trim().slice(0, 50000);
    }
    await doc.save();

    const { report, lockedFolderCount } = await loadAccessibleConsistencyState(req);
    return res.json({
      document: doc,
      ...report,
      lockedFolderCount,
    });
  } catch (err) {
    return next(err);
  }
});

router.use((err, req, res, next) => {
  if (err.status === 400 || err.status === 404 || err.status === 409) return res.status(err.status).json({ error: err.message });
  return next(err);
});
export default router;
