import { Router } from "express";
import mongoose from "mongoose";
import { requireAuth } from "../middleware/auth.js";
import { Document } from "../models/Document.js";
import { Folder } from "../models/Folder.js";
import { CLAIM_STATUSES, WarrantyClaim } from "../models/WarrantyClaim.js";
import {
  extractUnlockedFolderIds,
  recordSecurityLog,
} from "../services/securityService.js";
import {
  assessWarrantyClaim,
  buildDocumentChecklist,
  buildVerifiedWarrantyFacts,
  generateWarrantyClaimLetter,
  resolveManufacturerSupport,
} from "../services/warrantyClaimAi.js";
import { aiRateLimiter } from "../middleware/rateLimiter.js";
import { isValidIsoDate } from "../middleware/validate.js";

const ACTIVE_DRAFT_STATUSES = ["Draft", "Ready to Submit"];
const WARRANTY_DOC_PATTERN =
  /(warranty|guarantee|appliance|electronics|laptop|phone|tv|ac\b|fridge|refrigerator|washing\s*machine|invoice|bill|receipt)/i;

async function getLockedFolderIds(req) {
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

async function blockIfFolderLocked(req, res, folderId, lockedSet = null) {
  if (!folderId) return false;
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
    error:
      "This folder is password-protected. Verify your security password to unlock it.",
    code: "FOLDER_LOCKED",
    folderId: key,
  });
  return true;
}

async function findRelatedDocuments(userId, primaryDoc, lockedSet) {
  const relatedIds = Array.isArray(primaryDoc.relatedDocumentIds)
    ? primaryDoc.relatedDocumentIds
    : [];

  const candidates = await Document.find({
    userId,
    _id: { $ne: primaryDoc._id },
    status: "active",
    $or: [
      { _id: { $in: relatedIds } },
      { folderId: primaryDoc.folderId },
    ],
  })
    .select("title docType fileName fileUrl expiryDate folderId extractedFields")
    .limit(20)
    .lean();

  return candidates.filter((d) => !lockedSet.has(String(d.folderId)));
}

function sanitizeAttachments(rawAttachments) {
  if (!Array.isArray(rawAttachments)) return [];
  return rawAttachments
    .filter((a) => a && typeof a.fileUrl === "string" && a.fileUrl.trim())
    .slice(0, 8)
    .map((a) => ({
      fileName: String(a.fileName || "").trim(),
      fileUrl: String(a.fileUrl).trim(),
      documentId:
        a.documentId && mongoose.Types.ObjectId.isValid(a.documentId)
          ? a.documentId
          : null,
    }));
}

export function createWarrantyClaimsRouter() {
  const router = Router();
  router.use(requireAuth);

  // GET /api/warranty-claims — list user's claims & eligible warranty documents
  router.get("/", async (req, res, next) => {
    try {
      const lockedSet = await getLockedFolderIds(req);
      const [claims, userDocs] = await Promise.all([
        WarrantyClaim.find({ userId: req.user._id })
          .sort({ updatedAt: -1 })
          .lean(),
        Document.find({ userId: req.user._id, status: "active" })
          .select(
            "title docType fileName fileUrl expiryDate folderId extractedFields confirmed createdAt"
          )
          .sort({ createdAt: -1 })
          .lean(),
      ]);

      const accessibleDocs = userDocs.filter(
        (d) => !lockedSet.has(String(d.folderId))
      );
      const docFolderMap = new Map(
        userDocs.map((d) => [String(d._id), String(d.folderId)])
      );
      const accessibleClaims = claims.filter((c) => {
        const folderId = docFolderMap.get(String(c.documentId));
        return !folderId || !lockedSet.has(folderId);
      });

      const eligibleDocuments = accessibleDocs.filter(
        (d) =>
          d.docType === "Warranty" ||
          WARRANTY_DOC_PATTERN.test(`${d.title || ""} ${d.docType || ""}`)
      );

      return res.json({
        claims: accessibleClaims,
        eligibleDocuments,
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/warranty-claims/assess — AI warranty assessment + checklist + portal
  router.post("/assess", aiRateLimiter, async (req, res, next) => {
    try {
      const {
        documentId,
        issueDescription = "",
        brand = "",
        modelNumber = "",
        serialNumber = "",
        purchaseDate = "",
      } = req.body || {};

      if (!documentId || !mongoose.Types.ObjectId.isValid(documentId)) {
        return res.status(400).json({ error: "Valid documentId is required." });
      }
      if (purchaseDate && !isValidIsoDate(String(purchaseDate).slice(0, 10))) {
        return res.status(400).json({ error: "Purchase date must be in YYYY-MM-DD format." });
      }
      if (String(issueDescription || "").length > 4000) {
        return res.status(400).json({ error: "Issue description must be 4000 characters or fewer." });
      }

      const doc = await Document.findOne({
        _id: documentId,
        userId: req.user._id,
      }).lean();
      if (!doc) {
        return res.status(404).json({ error: "Warranty document not found." });
      }

      const lockedSet = await getLockedFolderIds(req);
      if (await blockIfFolderLocked(req, res, doc.folderId, lockedSet)) {
        return;
      }

      const relatedDocs = await findRelatedDocuments(req.user._id, doc, lockedSet);
      const assessment = await assessWarrantyClaim({
        doc,
        relatedDocs,
        issueDescription: String(issueDescription || "").trim(),
        brand: String(brand || "").trim(),
        modelNumber: String(modelNumber || "").trim(),
        serialNumber: String(serialNumber || "").trim(),
        purchaseDate: String(purchaseDate || "").trim(),
      });

      return res.json({
        ...assessment,
        retrievedDocuments: [
          {
            id: String(doc._id),
            title: doc.title,
            docType: doc.docType,
            fileName: doc.fileName,
            fileUrl: doc.fileUrl,
            expiryDate: doc.expiryDate,
          },
          ...relatedDocs.map((d) => ({
            id: String(d._id),
            title: d.title,
            docType: d.docType,
            fileName: d.fileName,
            fileUrl: d.fileUrl,
            expiryDate: d.expiryDate,
          })),
        ],
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/warranty-claims/letter — generate editable AI claim letter
  router.post("/letter", aiRateLimiter, async (req, res, next) => {
    try {
      const {
        documentId,
        brand = "",
        modelNumber = "",
        serialNumber = "",
        purchaseDate = "",
        issueDescription = "",
      } = req.body || {};

      if (!documentId || !mongoose.Types.ObjectId.isValid(documentId)) {
        return res.status(400).json({ error: "Valid documentId is required." });
      }

      const doc = await Document.findOne({
        _id: documentId,
        userId: req.user._id,
      }).lean();
      if (!doc) {
        return res.status(404).json({ error: "Warranty document not found." });
      }

      if (await blockIfFolderLocked(req, res, doc.folderId)) {
        return;
      }

      const result = await generateWarrantyClaimLetter({
        user: req.user,
        doc,
        brand: String(brand || "").trim(),
        modelNumber: String(modelNumber || "").trim(),
        serialNumber: String(serialNumber || "").trim(),
        purchaseDate: String(purchaseDate || "").trim(),
        issueDescription: String(issueDescription || "").trim(),
      });

      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/warranty-claims — create claim (Draft or Ready to Submit)
  router.post("/", async (req, res, next) => {
    try {
      const {
        documentId,
        productTitle,
        brand = "",
        modelNumber = "",
        serialNumber = "",
        purchaseDate = null,
        issueDescription = "",
        attachments = [],
        assessment = null,
        claimLetter = "",
        checklist = null,
        manufacturerSupport = null,
        status = "Draft",
        confirmSubmit = false,
      } = req.body || {};

      if (!documentId || !mongoose.Types.ObjectId.isValid(documentId)) {
        return res.status(400).json({ error: "Valid documentId is required." });
      }

      if (!CLAIM_STATUSES.includes(status)) {
        return res.status(400).json({ error: "Invalid claim status." });
      }
      if (purchaseDate && !isValidIsoDate(String(purchaseDate).slice(0, 10))) {
        return res.status(400).json({ error: "Purchase date must be in YYYY-MM-DD format." });
      }
      if (String(issueDescription || "").length > 4000) {
        return res.status(400).json({ error: "Issue description must be 4000 characters or fewer." });
      }
      if (String(claimLetter || "").length > 15000) {
        return res.status(400).json({ error: "Claim letter must be 15000 characters or fewer." });
      }
      if (status === "Submitted" && confirmSubmit !== true) {
        return res.status(400).json({
          error: "Explicit user confirmation is required before marking a claim as Submitted.",
          code: "SUBMISSION_CONFIRMATION_REQUIRED",
        });
      }

      const doc = await Document.findOne({
        _id: documentId,
        userId: req.user._id,
      }).lean();
      if (!doc) {
        return res.status(404).json({ error: "Warranty document not found." });
      }

      const lockedSet = await getLockedFolderIds(req);
      if (await blockIfFolderLocked(req, res, doc.folderId, lockedSet)) {
        return;
      }

      if (ACTIVE_DRAFT_STATUSES.includes(status)) {
        const existingDraft = await WarrantyClaim.findOne({
          userId: req.user._id,
          documentId: doc._id,
          status: { $in: ACTIVE_DRAFT_STATUSES },
        })
          .select("_id status")
          .lean();
        if (existingDraft) {
          return res.status(409).json({
            error: "An active warranty claim draft already exists for this product.",
            code: "DUPLICATE_ACTIVE_DRAFT",
            existingClaimId: String(existingDraft._id),
          });
        }
      }

      const relatedDocs = await findRelatedDocuments(req.user._id, doc, lockedSet);
      const verified = buildVerifiedWarrantyFacts(doc, relatedDocs);
      const resolvedChecklist = Array.isArray(checklist)
        ? checklist
        : buildDocumentChecklist({
            doc,
            verified,
            serialNumber,
            issueDescription,
          });
      const resolvedSupport =
        manufacturerSupport ||
        resolveManufacturerSupport({
          brand,
          productTitle: productTitle || doc.title,
          ocrText: doc.ocrText || "",
        });

      const claim = await WarrantyClaim.create({
        userId: req.user._id,
        documentId: doc._id,
        relatedDocumentIds: relatedDocs.map((d) => d._id),
        productTitle: String(productTitle || doc.title).trim(),
        brand: String(brand || "").trim(),
        modelNumber: String(modelNumber || "").trim(),
        serialNumber: String(serialNumber || "").trim(),
        purchaseDate: purchaseDate ? String(purchaseDate).slice(0, 10) : null,
        expiryDate: doc.expiryDate ? String(doc.expiryDate).slice(0, 10) : null,
        issueDescription: String(issueDescription || "").trim(),
        attachments: sanitizeAttachments(attachments),
        assessment: {
          verified: assessment?.verified || verified,
          ai: assessment?.ai || undefined,
        },
        claimLetter: String(claimLetter || ""),
        checklist: resolvedChecklist,
        manufacturerSupport: resolvedSupport,
        status,
        submittedConfirmedAt: status === "Submitted" ? new Date() : null,
        activityLog: [
          {
            status,
            note:
              status === "Submitted"
                ? "Claim created and confirmed as submitted."
                : "Warranty claim created.",
            at: new Date(),
          },
        ],
      });

      return res.status(201).json({ claim });
    } catch (err) {
      return next(err);
    }
  });

  // PATCH /api/warranty-claims/:id — update claim details, letter, or status
  router.patch("/:id", async (req, res, next) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid claim id." });
      }

      const claim = await WarrantyClaim.findOne({
        _id: req.params.id,
        userId: req.user._id,
      });
      if (!claim) {
        return res.status(404).json({ error: "Warranty claim not found." });
      }

      const doc = await Document.findOne({
        _id: claim.documentId,
        userId: req.user._id,
      })
        .select("folderId")
        .lean();
      if (doc && (await blockIfFolderLocked(req, res, doc.folderId))) {
        return;
      }

      const {
        brand,
        modelNumber,
        serialNumber,
        purchaseDate,
        issueDescription,
        claimLetter,
        checklist,
        attachments,
        assessment,
        status,
        confirmSubmit,
        activityNote,
      } = req.body || {};

      if (status !== undefined) {
        if (!CLAIM_STATUSES.includes(status)) {
          return res.status(400).json({ error: "Invalid claim status." });
        }
        if (
          status === "Submitted" &&
          claim.status !== "Submitted" &&
          confirmSubmit !== true
        ) {
          return res.status(400).json({
            error:
              "Explicit user confirmation is required before marking a claim as Submitted.",
            code: "SUBMISSION_CONFIRMATION_REQUIRED",
          });
        }
        if (status !== claim.status) {
          claim.status = status;
          if (status === "Submitted" && !claim.submittedConfirmedAt) {
            claim.submittedConfirmedAt = new Date();
          }
          claim.activityLog.push({
            status,
            note: String(activityNote || `Status updated to ${status}.`).trim(),
            at: new Date(),
          });
        }
      }

      if (brand !== undefined) claim.brand = String(brand).trim();
      if (modelNumber !== undefined) claim.modelNumber = String(modelNumber).trim();
      if (serialNumber !== undefined) claim.serialNumber = String(serialNumber).trim();
      if (purchaseDate !== undefined) {
        claim.purchaseDate = purchaseDate ? String(purchaseDate).slice(0, 10) : null;
      }
      if (issueDescription !== undefined) {
        claim.issueDescription = String(issueDescription).trim();
      }
      if (claimLetter !== undefined) claim.claimLetter = String(claimLetter);
      if (Array.isArray(checklist)) claim.checklist = checklist;
      if (Array.isArray(attachments)) {
        claim.attachments = sanitizeAttachments(attachments);
      }
      if (assessment && typeof assessment === "object") {
        if (assessment.verified) claim.assessment.verified = assessment.verified;
        if (assessment.ai) claim.assessment.ai = assessment.ai;
      }

      await claim.save();
      return res.json({ claim });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

export default createWarrantyClaimsRouter();

