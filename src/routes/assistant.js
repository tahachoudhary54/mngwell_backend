import { Router } from "express";
import { Document } from "../models/Document.js";
import { Folder } from "../models/Folder.js";
import { RenewalGuide } from "../models/RenewalGuide.js";
import { requireAuth } from "../middleware/auth.js";
import { INDIA_RENEWAL_GUIDES } from "../config/plans.js";
import {
  recordSecurityLog,
  verifyAiAccessToken,
} from "../services/securityService.js";
import {
  answerNonProtectedIntent,
  classifyAssistantQuestion,
  generateDocumentIntelligenceResponse,
} from "../services/documentIntelligence.js";

const router = Router();
router.use(requireAuth);

router.post("/ask", async (req, res, next) => {
  try {
    const q = String(req.body?.question || "").trim();
    if (!q) {
      return res.status(400).json({ error: "Please enter a question." });
    }

    // Step 1: Classify question BEFORE accessing or querying any personal documents.
    const classification = classifyAssistantQuestion(q);

    if (!classification.requiresDocumentAccess) {
      if (classification.intent === "general_renewal_guide") {
        const dbGuides = await RenewalGuide.find({
          published: true,
          archivedAt: null,
        }).lean();
        const guides = dbGuides.length
          ? dbGuides.map((g) => ({
              id: g.slug,
              title: g.title,
              authority: g.authority,
              officialUrl: g.officialLinks?.[0]?.url || null,
              steps: (g.steps || []).map((s) => s.text || s),
            }))
          : INDIA_RENEWAL_GUIDES;
        return res.json(answerNonProtectedIntent(q, classification, guides));
      }
      return res.json(answerNonProtectedIntent(q, classification, INDIA_RENEWAL_GUIDES));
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

    // Step 3: Only after successful backend authorization, fetch user's documents.
    const [activeDocs, folders, dbGuides] = await Promise.all([
      Document.find({ userId: req.user._id, status: "active" }).lean(),
      Folder.find({ userId: req.user._id }).select("name scope isProtected").lean(),
      RenewalGuide.find({ published: true, archivedAt: null }).lean(),
    ]);

    const guides = dbGuides.length
      ? dbGuides.map((g) => ({
          id: g.slug,
          title: g.title,
          authority: g.authority,
          officialUrl: g.officialLinks?.[0]?.url || null,
          steps: (g.steps || []).map((s) => s.text || s),
        }))
      : INDIA_RENEWAL_GUIDES;

    await recordSecurityLog({
      userId: req.user._id,
      eventType: "ai_document_query_executed",
      status: "success",
      targetType: "ai_assistant",
      req,
      details: `Authorized AI query executed across ${activeDocs.length} active document(s).`,
    });

    const result = await generateDocumentIntelligenceResponse({
      question: q,
      documents: activeDocs,
      folders,
      renewalGuides: guides,
    });

    return res.json({
      ...result,
      requiresDocumentAccess: true,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
