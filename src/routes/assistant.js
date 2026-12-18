import { Router } from "express";
import { Document } from "../models/Document.js";
import { Folder } from "../models/Folder.js";
import { RenewalGuide } from "../models/RenewalGuide.js";
import { SecurityLog } from "../models/SecurityLog.js";
import { requireAuth } from "../middleware/auth.js";
import { INDIA_RENEWAL_GUIDES } from "../config/plans.js";
import {
  extractUnlockedFolderIds,
  recordSecurityLog,
  signAssistantFolderGrant,
  verifyAiAccessToken,
} from "../services/securityService.js";
import {
  answerNonProtectedIntent,
  classifyIntentSemantically,
  generateDocumentIntelligenceResponse,
  generateNonProtectedResponse,
  generateSecurityInspectionResponse,
  retrieveRelevantDocuments,
} from "../services/documentIntelligence.js";
import {
  resolveLanguagePreference,
  sanitizeConversationHistory,
  translateAssistantAnswer,
  normalizeAssistantResponse,
} from "../services/llmClient.js";
import mongoose from "mongoose";
import { FamilyGroup } from "../models/FamilyGroup.js";
import { getNormalizedRenewalGuides } from "../services/renewalGuidanceService.js";
import { authorizedFamilyDocuments } from "../services/familyAccess.js";

const router = Router();
router.use(requireAuth);

router.post("/ask", async (req, res, next) => {
  try {
    const q = String(req.body?.question || "").trim();
    if (!q) {
      return res.status(400).json({ error: "Please enter a question." });
    }

    // Client-submitted transcripts cannot serve as access grants or trusted
    // sources. They are only used to resolve what the current turn refers to;
    // document turns are still reauthorized below.
    const history = [];
    const classificationHistory = sanitizeConversationHistory(req.body?.history);

    // Step 1: Classify question semantically BEFORE accessing or querying any personal documents.
    const classification = await classifyIntentSemantically(q, classificationHistory);
    // Use the current-turn language selected by semantic intent resolution first.
    // The account preference is only a fallback; it must not override the language
    // the user is speaking in this message.
    const responseLanguage = classification.semanticUnderstanding?.responseLanguage
      ? classification.languagePreference
      : resolveLanguagePreference(
          q,
          history,
          req.user.preferences?.language || "en"
        );

    if (
      classification.intent === "clarification" ||
      (classification.needsClarification && !classification.requiresDocumentAccess)
    ) {
      const clarification = answerNonProtectedIntent(q, classification, INDIA_RENEWAL_GUIDES, history);
      if (responseLanguage && clarification?.answer) {
        clarification.answer = await translateAssistantAnswer(
          clarification.answer,
          responseLanguage
        );
      }
      return res.json(normalizeAssistantResponse(clarification));
    }

    if (!classification.requiresDocumentAccess) {
      const needsPublicGuides =
        classification.intent === "general_procedural_guidance" ||
        classification.intent === "general_renewal_guide";
      let guides = INDIA_RENEWAL_GUIDES;
      if (needsPublicGuides) {
        const dbGuides = await RenewalGuide.find({
          published: true,
          archivedAt: null,
        }).lean();
        if (dbGuides.length) {
          guides = getNormalizedRenewalGuides(dbGuides);
        }
      }
      const result = await generateNonProtectedResponse({
        question: q,
        classification,
        history,
        guides,
        preferredLanguage: req.user.preferences?.language || "en",
      });
      if (responseLanguage && result?.answer) {
        result.answer = await translateAssistantAnswer(
          result.answer,
          responseLanguage,
          classification.userProvidedValues || []
        );
      }
      return res.json(normalizeAssistantResponse(result));
    }

    // Step 2: Require security password setup & valid short-lived authorization token.
    if (!req.user.securityPasswordSetAt) {
      await recordSecurityLog({
        userId: req.user._id,
        eventType: "ai_document_access_denied",
        status: "blocked",
        targetType: "ai_assistant",
        req,
        details: "Blocked AI document query because security password is not configured.",
      });
      return res.status(403).json({
        error:
          "Create a MngWell Security Password in Security & Privacy Settings before asking questions about your documents.",
        code: "SECURITY_PASSWORD_NOT_SET",
        requiresSecuritySetup: true,
        requiresDocumentAccess: true,
      });
    }

    const securityToken = String(req.headers["x-security-token"] || "").trim();
    const tokenCheck = verifyAiAccessToken(securityToken, req.user);
    if (!tokenCheck.valid) {
      await recordSecurityLog({
        userId: req.user._id,
        eventType: "ai_document_access_denied",
        status: "blocked",
        targetType: "ai_assistant",
        req,
        details: `AI document query blocked pending security password verification (${tokenCheck.reason}).`,
      });
      return res.status(403).json({
        error:
          "Security password verification is required before MngWell AI can access your personal document information.",
        code: "SECURITY_VERIFICATION_REQUIRED",
        requiresSecurityVerification: true,
        requiresDocumentAccess: true,
        reason: tokenCheck.reason,
      });
    }

    // Step 3: Only after successful backend authorization, handle personal security inspection or document retrieval.
    if (classification.intent === "personal_security_inspection") {
      const [folders, securityLogs] = await Promise.all([
        Folder.find({ userId: req.user._id }).select("name scope isProtected").lean(),
        SecurityLog.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(15).lean(),
      ]);
      const unlockedFolderIds = extractUnlockedFolderIds(req, req.user);
      await recordSecurityLog({
        userId: req.user._id,
        eventType: "ai_document_query_executed",
        status: "success",
        targetType: "ai_assistant",
        req,
        details: "Authorized AI security inspection query executed.",
      });
      const inspectionResult = await generateSecurityInspectionResponse({
        question: q,
        folders,
        unlockedFolderIds,
        userSecuritySummary: {
          email: req.user.email,
          hasSecurityPassword: Boolean(req.user.securityPasswordSetAt),
          hasRecoveryKey: Boolean(req.user.securityRecoveryKeyCreatedAt),
          aiSessionDurationSeconds: Number(req.user.aiSessionDurationSeconds || 300),
        },
        securityLogs,
        history,
      });
      if (responseLanguage && inspectionResult?.answer) {
        const protectedValues = [req.user.name, req.user.email].filter(Boolean);
        inspectionResult.answer = await translateAssistantAnswer(
          inspectionResult.answer,
          responseLanguage,
          protectedValues
        );
      }
      return res.json(normalizeAssistantResponse(inspectionResult));
    }

    let folders = await Folder.find({ userId: req.user._id })
      .select("name scope isProtected")
      .lean();
    const unlockedFolderIds = extractUnlockedFolderIds(req, req.user);
    const requiresCompleteFolderAccess =
      [
        "document_count",
        "expired_document_count",
        "document_list",
        "expired_document_list",
      ].includes(classification.subIntent) ||
      (classification.subIntent === "missing_info" && !classification.documentCategory) ||
      (classification.subIntent === "expiry_check" &&
        Boolean(classification.resolvedFollowUpTopic) &&
        !classification.documentCategory);
    if (requiresCompleteFolderAccess) {
      const foldersNeedingAccess = folders.filter(
        (folder) => folder.isProtected && !unlockedFolderIds.has(String(folder._id))
      );
      if (foldersNeedingAccess.length > 0) {
        const lockedFolders = foldersNeedingAccess.map((folder) => ({
          id: String(folder._id),
          grantToken: signAssistantFolderGrant(
            req.user,
            folder._id,
            tokenCheck.payload.jti
          ),
        }));
        await recordSecurityLog({
          userId: req.user._id,
          eventType: "protected_api_access_blocked",
          status: "blocked",
          targetType: "folder",
          req,
          details: `AI access skipped for ${lockedFolders.length} locked protected folder(s) during a complete account document query.`,
        });
        return res.json(normalizeAssistantResponse({
          answer: "I’m securely authorizing access to your protected folders so I can answer your question.",
          sources: [],
          lockedFolders,
          requiresDocumentAccess: true,
        }));
      }
    }

    const [activeDocs, dbGuides] = await Promise.all([
      Document.find({ userId: req.user._id, status: "active" }).lean(),
      RenewalGuide.find({ published: true, archivedAt: null }).lean(),
    ]);

    const lockedFolderMap = new Map(
      folders
        .filter((f) => f.isProtected && !unlockedFolderIds.has(String(f._id)))
        .map((f) => [String(f._id), f])
    );

    let accessibleDocs = activeDocs.filter(
      (doc) => !lockedFolderMap.has(String(doc.folderId))
    );

    // Family data is considered only after this request has passed the same
    // account security-session checks required for personal document retrieval.
    let familyAccess = { groups: [], accessibleFolders: [], personalShares: [], personalIds: [] };
    if (mongoose.connection.readyState === 1 || Object.prototype.hasOwnProperty.call(FamilyGroup, "find")) {
      try { familyAccess = await authorizedFamilyDocuments(req.user); } catch { familyAccess = { groups: [], accessibleFolders: [], personalShares: [], personalIds: [] }; }
    }
    const familyIds = new Set(familyAccess.groups.filter((group) => String(group.ownerId) !== String(req.user._id)).map((group) => String(group._id)));
    const familyFolderIds = familyAccess.accessibleFolders
      .filter((folder) => familyIds.has(String(folder.familyGroupId)))
      .map((folder) => folder._id);
    const shareByDocId = new Map(familyAccess.personalShares.map((share) => [String(share.documentId), share]));
    const [familyDocs, familyFolders] = await Promise.all([
      Document.find({ $or: [{ folderId: { $in: familyFolderIds }, status: "active" }, { _id: { $in: familyAccess.personalIds }, status: "active" }] }).lean(),
      Folder.find({ _id: { $in: familyFolderIds } }).select("name scope isProtected familyGroupId").lean(),
    ]);
    const protectedDirectFolders = await Folder.find({
      _id: { $in: familyDocs.map((doc) => doc.folderId) },
      isProtected: true,
    }).select("_id").lean();
    const protectedDirectFolderIds = new Set(protectedDirectFolders.map((folder) => String(folder._id)));
    const grantedFamilyDocs = familyDocs.filter((doc) => {
      const familyFolder = familyAccess.accessibleFolders.find((folder) => String(folder._id) === String(doc.folderId));
      if (familyFolder) return familyIds.has(String(familyFolder.familyGroupId)) && !familyFolder.isProtected;
      const share = shareByDocId.get(String(doc._id));
      return Boolean(share && familyIds.has(String(share.familyGroupId)) && !protectedDirectFolderIds.has(String(doc.folderId)));
    });
    const combinedDocs = new Map([...accessibleDocs, ...grantedFamilyDocs].map((doc) => [String(doc._id), doc]));
    accessibleDocs = [...combinedDocs.values()];
    folders = [...folders, ...familyFolders];

    if (lockedFolderMap.size > 0) {
      const potentialLockedMatches = retrieveRelevantDocuments(q, activeDocs, folders, [], classification).filter(
        (doc) => lockedFolderMap.has(String(doc.folderId))
      );
      const accessibleMatches = retrieveRelevantDocuments(q, accessibleDocs, folders, [], classification);

      if (
        potentialLockedMatches.length > 0 &&
        (classification.subIntent === "document_count" || accessibleMatches.length === 0)
      ) {
        const lockedFolders = [
          ...new Map(
            potentialLockedMatches.map((doc) => {
              const folder = lockedFolderMap.get(String(doc.folderId));
              return [
                String(folder._id),
                {
                  id: String(folder._id),
                  grantToken: signAssistantFolderGrant(
                    req.user,
                    folder._id,
                    tokenCheck.payload.jti
                  ),
                },
              ];
            })
          ).values(),
        ];

        await recordSecurityLog({
          userId: req.user._id,
          eventType: "protected_api_access_blocked",
          status: "blocked",
          targetType: "folder",
          req,
          details: `AI access skipped for ${lockedFolders.length} locked protected folder(s).`,
        });

        return res.json(normalizeAssistantResponse({
          answer: "I’m securely authorizing access to the matching protected folder so I can answer your question.",
          sources: [],
          lockedFolders,
          requiresDocumentAccess: true,
        }));
      }
    }

    const guides = dbGuides.length
      ? getNormalizedRenewalGuides(dbGuides)
      : INDIA_RENEWAL_GUIDES;

    await recordSecurityLog({
      userId: req.user._id,
      eventType: "ai_document_query_executed",
      status: "success",
      targetType: "ai_assistant",
      req,
      details: `Authorized AI query executed across ${accessibleDocs.length} accessible active document(s).`,
    });

    const result = await generateDocumentIntelligenceResponse({
      question: q,
      documents: accessibleDocs,
      folders,
      renewalGuides: guides,
      // A caller-supplied conversation transcript is not an authorization grant.
      // Document answers are grounded only in records authorized on this request.
      history: [],
      preferredLanguage: req.user.preferences?.language || "en",
      intentResolution: classification,
    });

    if (responseLanguage && result?.answer) {
      const protectedValues = accessibleDocs.flatMap((doc) => [
        doc.title,
        ...Object.values(doc.extractedFields || {}).filter((value) => typeof value === "string"),
        doc.expiryDate ? new Date(doc.expiryDate).toISOString().slice(0, 10) : "",
      ]).filter(Boolean);
      result.answer = await translateAssistantAnswer(
        result.answer,
        responseLanguage,
        protectedValues
      );
    }

    return res.json(normalizeAssistantResponse({
      ...result,
      requiresDocumentAccess: true,
    }));
  } catch (err) {
    if (
      err?.name === "MongooseServerSelectionError" ||
      err?.name === "MongoNetworkError" ||
      err?.name === "MongoNotConnectedError" ||
      /buffering timed out/i.test(err?.message || "")
    ) {
      return res.status(503).json({
        error: "Database connection is temporarily unavailable. Please try again shortly.",
        code: "DATABASE_UNAVAILABLE",
      });
    }
    return next(err);
  }
});

export default router;
