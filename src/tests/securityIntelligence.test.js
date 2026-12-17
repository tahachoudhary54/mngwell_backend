import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import bcrypt from "bcryptjs";
import {
  hashSecuritySecret,
  verifySecuritySecret,
  matchesLoginPassword,
  normalizeSessionDurationSeconds,
  signAiAccessToken,
  verifyAiAccessToken,
  signFolderUnlockToken,
  signAssistantFolderGrant,
  verifyAssistantFolderGrant,
  verifyFolderUnlockToken,
  extractUnlockedFolderIds,
  verifyUserSecurityPassword,
  generateRecoveryKey,
  normalizeRecoveryKey,
  hashRecoveryOtp,
  verifyRecoveryOtpHash,
} from "../services/securityService.js";
import {
  classifyAssistantQuestion,
  classifyIntentSemantically,
  answerNonProtectedIntent,
  generateNonProtectedResponse,
  generateSecurityInspectionResponse,
  retrieveRelevantDocuments,
  generateDocumentIntelligenceResponse,
} from "../services/documentIntelligence.js";
import {
  extractActiveLanguagePreference,
  MNGWELL_SYSTEM_PROMPT,
  resolveLlmConfig,
  sanitizeConversationHistory,
} from "../services/llmClient.js";
import {
  buildDynamicRenewalPlan,
  formatHumanDate,
  getNormalizedRenewalGuides,
  renderDynamicRenewalPlanMarkdown,
} from "../services/renewalGuidanceService.js";
import documentRoutes from "../routes/documents.js";
import assistantRoutes from "../routes/assistant.js";
import folderRoutes from "../routes/folders.js";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { RenewalGuide } from "../models/RenewalGuide.js";
import { signToken } from "../middleware/auth.js";
import { normalizeParsedPayload } from "../config/groqOcr.js";

test("Argon2id hashing stores non-plaintext verifier and verifies correctly", async () => {
  const secret = "VaultSec!2026";
  const hash = await hashSecuritySecret(secret);
  assert.ok(hash.startsWith("$argon2id$v=19$"));
  assert.ok(!hash.includes(secret));
  assert.equal(await verifySecuritySecret(secret, hash), true);
  assert.equal(await verifySecuritySecret("WrongPass!123", hash), false);
});

test("Security password check against login password works", async () => {
  const loginHash = await bcrypt.hash("LoginPass123", 10);
  assert.equal(await matchesLoginPassword("LoginPass123", loginHash), true);
  assert.equal(await matchesLoginPassword("SeparateSecPass!9", loginHash), false);
});

test("Configurable AI session duration, active session binding, expiration, and manual termination", () => {
  assert.equal(normalizeSessionDurationSeconds(60), 60);
  assert.equal(normalizeSessionDurationSeconds(900), 900);
  assert.equal(normalizeSessionDurationSeconds(15), 60);
  assert.equal(normalizeSessionDurationSeconds(9999), 3600);

  const user = {
    _id: "65f000000000000000000001",
    securityPasswordVersion: 2,
    aiSessionDurationSeconds: 120,
    activeAiSession: null,
  };
  const ai = signAiAccessToken(user, user.aiSessionDurationSeconds);
  assert.equal(ai.ttlSeconds, 120);

  user.activeAiSession = {
    jti: ai.jti,
    expiresAt: new Date(ai.expiresAt),
    durationSeconds: ai.ttlSeconds,
  };
  assert.equal(verifyAiAccessToken(ai.token, user).valid, true);

  const otherUser = {
    _id: "65f000000000000000000002",
    securityPasswordVersion: 2,
    activeAiSession: user.activeAiSession,
  };
  assert.equal(verifyAiAccessToken(ai.token, otherUser).valid, false);

  const expiredUser = {
    ...user,
    activeAiSession: {
      jti: ai.jti,
      expiresAt: new Date(Date.now() - 5000),
      durationSeconds: 120,
    },
  };
  assert.equal(verifyAiAccessToken(ai.token, expiredUser).valid, false);

  const endedUser = {
    ...user,
    activeAiSession: { jti: null, expiresAt: null, durationSeconds: null },
  };
  assert.equal(verifyAiAccessToken(ai.token, endedUser).valid, false);
});

test("Folder tokens bind strictly to userId, folderId, and secVer", () => {
  const user = { _id: "65f000000000000000000001", securityPasswordVersion: 2 };
  const otherUser = { _id: "65f000000000000000000002", securityPasswordVersion: 2 };
  const revokedUser = { _id: "65f000000000000000000001", securityPasswordVersion: 3 };

  const folderId = "65f0000000000000000000aa";
  const folderToken = signFolderUnlockToken(user, folderId);
  assert.equal(verifyFolderUnlockToken(folderToken.token, user, folderId), folderId);
  assert.equal(verifyFolderUnlockToken(folderToken.token, user, "65f0000000000000000000bb"), null);
  assert.equal(verifyFolderUnlockToken(folderToken.token, otherUser, folderId), null);
  assert.equal(verifyFolderUnlockToken(folderToken.token, revokedUser, folderId), null);

  const fakeReq = { headers: { "x-folder-tokens": JSON.stringify([folderToken.token]) } };
  const unlockedSet = extractUnlockedFolderIds(fakeReq, user);
  assert.equal(unlockedSet.has(folderId), true);
});

test("Lockout triggers after 5 failed verification attempts", async () => {
  const hash = await hashSecuritySecret("CorrectSecPass#1");
  const mockUser = {
    _id: "65f000000000000000000099",
    securityPasswordHash: hash,
    securityPasswordVersion: 1,
    securityFailedAttempts: 0,
    securityLockedUntil: null,
    securityLastFailedAt: null,
    async save() {
      return this;
    },
  };
  const fakeReq = { headers: {}, ip: "127.0.0.99" };

  for (let i = 1; i <= 4; i++) {
    const res = await verifyUserSecurityPassword({
      userWithSecret: mockUser,
      password: "BadPassword",
      req: fakeReq,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 401);
    assert.equal(res.remainingAttempts, 5 - i);
  }

  const fifth = await verifyUserSecurityPassword({
    userWithSecret: mockUser,
    password: "BadPassword",
    req: fakeReq,
  });
  assert.equal(fifth.ok, false);
  assert.equal(fifth.status, 429);
  assert.equal(fifth.code, "SECURITY_LOCKED_OUT");
});

test("Recovery key and OTP verification work with timing-safe checks", async () => {
  const key = generateRecoveryKey();
  assert.match(key, /^MW-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const keyHash = await hashSecuritySecret(normalizeRecoveryKey(key));
  assert.equal(await verifySecuritySecret(normalizeRecoveryKey(key), keyHash), true);

  const otpHash = hashRecoveryOtp("482910");
  assert.equal(verifyRecoveryOtpHash("482910", otpHash), true);
  assert.equal(verifyRecoveryOtpHash("000000", otpHash), false);
});

test("Conversational intents, general renewal guide, and polite rejections require no password", () => {
  const hiClass = classifyAssistantQuestion("Hi!");
  assert.equal(hiClass.requiresDocumentAccess, false);
  assert.equal(hiClass.intent, "greeting");
  assert.match(answerNonProtectedIntent("Hi!", hiClass).answer, /Welcome back/i);

  const thanksClass = classifyAssistantQuestion("Thank you.");
  assert.equal(thanksClass.requiresDocumentAccess, false);
  assert.equal(answerNonProtectedIntent("Thank you.", thanksClass).answer, "You're welcome!");

  const byeClass = classifyAssistantQuestion("Bye.");
  assert.equal(byeClass.requiresDocumentAccess, false);
  assert.equal(answerNonProtectedIntent("Bye.", byeClass).answer, "See you! Take care.");

  const capClass = classifyAssistantQuestion("What can you do?");
  assert.equal(capClass.requiresDocumentAccess, false);
  assert.match(answerNonProtectedIntent("What can you do?", capClass).answer, /check expiry dates/i);

  const genRenewClass = classifyAssistantQuestion("How do I renew a driving licence?");
  assert.equal(genRenewClass.requiresDocumentAccess, false);
  assert.equal(genRenewClass.intent, "general_procedural_guidance");
  const genRenewRes = answerNonProtectedIntent("How do I renew a driving licence?", genRenewClass);
  assert.match(genRenewRes.answer, /Parivahan Sewa/);

  // Exact bug-fix regression: "What documents do I need for licence creation?" & "What document do I need to create a license?"
  for (const licCreateQ of [
    "What documents do I need for licence creation?",
    "What document do I need to create a license?",
  ]) {
    const createLicClass = classifyAssistantQuestion(licCreateQ);
    assert.equal(createLicClass.requiresDocumentAccess, false);
    assert.equal(createLicClass.intent, "general_procedural_guidance");
    const createLicRes = answerNonProtectedIntent(licCreateQ, createLicClass);
    assert.match(createLicRes.answer, /New Driving Licence Application/i);
    assert.match(createLicRes.answer, /Learner's Licence/i);
    assert.match(createLicRes.answer, /Parivahan/i);
    assert.match(createLicRes.answer, /state or country/i);
    assert.equal(createLicRes.sources.length, 0);
  }

  // Category A: General procedural guidance queries require NO password and NO document access
  const generalGuidanceQueries = [
    "What documents do I need for licence creation?",
    "What document do I need to create a license?",
    "What documents do I need to get a driving licence?",
    "How do I apply for a new licence?",
    "What is the process for creating a licence?",
    "What documents do I need for licence renewal?",
    "What documents do I need for driving licence renewal?",
    "How do I renew my licence?",
    "How can I renew my driving licence?",
    "What is the procedure for licence renewal?",
    "What is the passport renewal process?",
    "What documents are required for a passport application?",
    "How do I apply for a passport?",
    "How can I apply for a passport?",
    "What documents are needed for insurance?",
    "Insurance documentation requirements",
    "Passport application requirements",
    "Document eligibility and requirements",
    "What is the renewal procedure?",
    "What are the eligibility requirements?",
    "Which documents are generally required?",
  ];
  for (const gq of generalGuidanceQueries) {
    const cls = classifyAssistantQuestion(gq);
    assert.equal(cls.requiresDocumentAccess, false, `Should NOT require password for: ${gq}`);
    assert.equal(cls.intent, "general_procedural_guidance", `Expected general_procedural_guidance for: ${gq}`);
    const ans = answerNonProtectedIntent(gq, cls);
    assert.ok(ans.answer.length > 20);
    assert.equal(ans.sources.length, 0);
  }

  // Category B & C: Personal document info and personalized assistance MUST require authorization
  const personalQueries = [
    "Show me my driving licence.",
    "What is my licence number?",
    "When does my licence expire?",
    "Check my uploaded licence.",
    "Is my licence information correct?",
    "Create my personalized renewal plan.",
    "Create a renewal plan using my driving licence.",
    "Check whether my uploaded documents are sufficient.",
    "Compare my licence details with my Aadhaar.",
    "Find differences in my personal information.",
    "Compare my Aadhaar and PAN names.",
    "Which of my documents are expiring?",
    "What documents do I need to renew MY driving licence using my saved records?",
  ];
  for (const pq of personalQueries) {
    const cls = classifyAssistantQuestion(pq);
    assert.equal(cls.requiresDocumentAccess, true, `MUST require password/session for: ${pq}`);
  }

  const codeClass = classifyAssistantQuestion("Write a Python program to sort an array");
  assert.equal(codeClass.requiresDocumentAccess, false);
  const codeRes = answerNonProtectedIntent("Write a Python program to sort an array", codeClass);
  assert.equal(codeRes.rejectedAsOffTopic, true);
  assert.match(codeRes.answer, /coding/i);

  const triviaClass = classifyAssistantQuestion("What is the capital of France?");
  assert.equal(triviaClass.requiresDocumentAccess, false);
  const triviaRes = answerNonProtectedIntent("What is the capital of France?", triviaClass);
  assert.equal(triviaRes.rejectedAsOffTopic, true);
});

test("Strict relevant retrieval and concise responses across Driving Licence, Aadhaar & PAN", async () => {
  const folderId = "f1";
  const folders = [{ _id: folderId, name: "Personal" }];
  const docs = [
    {
      _id: "doc-dl",
      folderId,
      title: "Driving Licence (Demo)",
      docType: "Driving Licence",
      status: "active",
      confirmed: true,
      expiryDate: "2034-05-12",
      extractedFields: {
        fullName: "Aarav K. Sharma",
        dateOfBirth: "1995-04-12",
        documentNumber: "KA0120180049210",
      },
      pages: [{ pageNumber: 1, text: "Driving Licence Aarav K. Sharma" }],
    },
    {
      _id: "doc-aadhaar",
      folderId,
      title: "Aadhaar Card",
      docType: "Aadhaar Card",
      status: "active",
      confirmed: true,
      expiryDate: null,
      extractedFields: {
        fullName: "Aarav Sharma",
        dateOfBirth: "1995-04-12",
        documentNumber: "1234 5678 9012",
        address: "42 MG Road, Bengaluru",
      },
      pages: [{ pageNumber: 1, text: "Aadhaar Aarav Sharma" }],
    },
    {
      _id: "doc-pan",
      folderId,
      title: "PAN Card",
      docType: "PAN Card",
      status: "active",
      confirmed: true,
      expiryDate: null,
      extractedFields: {
        fullName: "Aarav K. Sharma",
        dateOfBirth: "1995-04-12",
        documentNumber: "ABCDE1234F",
      },
      pages: [{ pageNumber: 1, text: "Permanent Account Number" }],
    },
    {
      _id: "doc-gym",
      folderId,
      title: "Gym Membership Receipt",
      docType: "Other",
      status: "active",
      confirmed: true,
      expiryDate: "2027-01-01",
      extractedFields: { fullName: "Aarav Sharma" },
    },
    {
      _id: "doc-elec",
      folderId,
      title: "Electricity Bill",
      docType: "Other",
      status: "active",
      confirmed: true,
      expiryDate: null,
      extractedFields: { fullName: "Aarav Sharma" },
    },
    {
      _id: "doc-warranty",
      folderId,
      title: "Appliance Warranty",
      docType: "Warranty",
      status: "active",
      confirmed: true,
      expiryDate: "2028-06-01",
      extractedFields: { fullName: "Aarav Sharma" },
    },
  ];

  // Requires password for personal expiry question
  assert.equal(classifyAssistantQuestion("When does my driving licence expire?").requiresDocumentAccess, true);

  // Strict retrieval for licence renewal plan -> ONLY Driving Licence
  const dlOnly = retrieveRelevantDocuments("Create a renewal plan for my driving licence.", docs, folders);
  assert.deepEqual(
    dlOnly.map((d) => d._id),
    ["doc-dl"]
  );

  // Strict retrieval for Aadhaar and PAN comparison -> ONLY Aadhaar & PAN
  const aadhaarPanOnly = retrieveRelevantDocuments("Compare my Aadhaar and PAN names", docs, folders);
  assert.deepEqual(
    aadhaarPanOnly.map((d) => d._id).sort(),
    ["doc-aadhaar", "doc-pan"]
  );

  const prevKey = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    // Expiry check returns ONLY expiry date & validity, no renewal steps
    const expiryResp = await generateDocumentIntelligenceResponse({
      question: "When does my driving licence expire?",
      documents: docs,
      folders,
    });
    assert.match(expiryResp.answer, /12 May 2034/);
    assert.match(expiryResp.answer, /currently valid/i);
    assert.doesNotMatch(expiryResp.answer, /Parivahan/);
    assert.doesNotMatch(expiryResp.answer, /Gym|Electricity|Warranty|Aadhaar/);
    assert.equal(expiryResp.sources.length, 1);
    assert.equal(expiryResp.sources[0].title, "Driving Licence (Demo)");

    // Renewal plan returns ONLY Driving Licence renewal plan
    const renewResp = await generateDocumentIntelligenceResponse({
      question: "Create a renewal plan for my driving licence.",
      documents: docs,
      folders,
    });
    assert.match(renewResp.answer, /Driving Licence \(Demo\) Renewal Plan/);
    assert.match(renewResp.answer, /Parivahan Sewa/);
    assert.doesNotMatch(renewResp.answer, /Aadhaar|Gym|Electricity|Warranty/);
    assert.equal(renewResp.sources.length, 1);

    // Aadhaar & PAN comparison returns ONLY Aadhaar & PAN
    const cmpResp = await generateDocumentIntelligenceResponse({
      question: "Compare my Aadhaar and PAN names",
      documents: docs,
      folders,
    });
    assert.match(cmpResp.answer, /Aadhaar Card/);
    assert.match(cmpResp.answer, /PAN Card/);
    assert.doesNotMatch(cmpResp.answer, /Gym|Electricity|Warranty|Driving Licence/);
    assert.equal(cmpResp.sources.length, 2);
  } finally {
    if (prevKey !== undefined) process.env.GROQ_API_KEY = prevKey;
  }
});

test("Universal intent classification and procedural guidance across all document categories", () => {
  const categories = [
    {
      name: "Driving Licence",
      applyQ: "How do I apply for a driving licence?",
      reqQ: "What documents are required for driving licence renewal?",
      correctQ: "How can I correct my driving licence name details?",
      personalQ: "Check my uploaded driving licence.",
      expectedPortal: /parivahan\.gov\.in/,
    },
    {
      name: "PAN Card",
      applyQ: "How do I apply for a PAN card?",
      reqQ: "What documents are required for PAN application?",
      correctQ: "How can I correct PAN card details?",
      personalQ: "Show me my PAN card.",
      expectedPortal: /incometax\.gov\.in/,
    },
    {
      name: "Aadhaar Card",
      applyQ: "How do I apply for a new Aadhaar card?",
      reqQ: "What documents are required for Aadhaar address update?",
      correctQ: "How can I correct Aadhaar card details?",
      personalQ: "Show me my Aadhaar card details.",
      expectedPortal: /uidai\.gov\.in/,
    },
    {
      name: "Passport",
      applyQ: "How do I apply for a passport?",
      reqQ: "What documents are needed for passport renewal?",
      correctQ: "How do I correct details on a passport?",
      personalQ: "When does my passport expire?",
      expectedPortal: /passportindia\.gov\.in/,
    },
    {
      name: "Vehicle RC",
      applyQ: "How do I apply for a vehicle RC?",
      reqQ: "What documents are required for vehicle RC renewal?",
      correctQ: "How can I correct address details in vehicle RC?",
      personalQ: "Show my vehicle RC number.",
      expectedPortal: /vahan\.parivahan\.gov\.in/,
    },
    {
      name: "Vehicle Insurance",
      applyQ: "How do I apply for vehicle insurance?",
      reqQ: "What documents are needed for vehicle insurance renewal?",
      correctQ: "How can I correct vehicle insurance policy details?",
      personalQ: "Show my vehicle insurance policy details.",
      expectedPortal: /vahan\.parivahan\.gov\.in/,
    },
    {
      name: "Health Insurance",
      applyQ: "How do I apply for health insurance?",
      reqQ: "What documents are required for health insurance?",
      correctQ: "How can I correct health insurance policy details?",
      personalQ: "Show my health insurance policy details.",
      expectedPortal: /irdai\.gov\.in/,
    },
    {
      name: "Life Insurance",
      applyQ: "How do I apply for life insurance?",
      reqQ: "What documents are needed for life insurance?",
      correctQ: "How can I update nominee in life insurance?",
      personalQ: "What is my life insurance policy number?",
      expectedPortal: /irdai\.gov\.in/,
    },
    {
      name: "Educational Certificates",
      applyQ: "How do I request an educational certificate?",
      reqQ: "What documents are required for marksheet duplicate?",
      correctQ: "How can I correct my name on educational certificate?",
      personalQ: "Check my uploaded educational certificate.",
      expectedPortal: /digilocker\.gov\.in/,
    },
    {
      name: "Property Documents",
      applyQ: "How do I apply for property registration?",
      reqQ: "What documents are required for property registry?",
      renewQ: "How do I renew property mutation records?",
      correctQ: "How can I correct a property sale deed?",
      personalQ: "Show my uploaded property document.",
      detailsQ: "Check my property document details.",
      compareQ: "Compare my property document name with Aadhaar.",
      expectedPortal: /igrsup\.gov\.in/,
    },
    {
      name: "Appliance Warranties",
      applyQ: "How do I register for an appliance warranty?",
      reqQ: "What documents are required to claim an appliance warranty?",
      renewQ: "How can I renew my appliance warranty?",
      correctQ: "How can I correct appliance warranty purchase date?",
      personalQ: "Show me my uploaded appliance warranty.",
      detailsQ: "Check my appliance warranty expiry details.",
      compareQ: "Compare my appliance warranty name with invoice.",
      expectedPortal: /services\.india\.gov\.in/,
    },
    {
      name: "Receipts and Invoices",
      applyQ: "How do I obtain an invoice or receipt?",
      reqQ: "What documents are required for a GST tax invoice?",
      renewQ: "How can I renew or get recurring billing receipts?",
      correctQ: "How can I correct my GST invoice details?",
      personalQ: "Show me my uploaded invoice.",
      detailsQ: "Check my receipt details.",
      compareQ: "Compare my invoice name with my PAN card.",
      expectedPortal: /gst\.gov\.in/,
    },
    {
      name: "Future Category (Birth Certificate)",
      applyQ: "How do I get a birth certificate?",
      reqQ: "What documents are required to obtain a birth certificate?",
      renewQ: "How can I apply for a duplicate birth certificate?",
      correctQ: "How can I correct name on a birth certificate?",
      personalQ: "Show me my uploaded birth certificate.",
      detailsQ: "Check my birth certificate details.",
      compareQ: "Compare my birth certificate DOB with passport.",
      expectedPortal: /crsorgi\.gov\.in|country and state/i,
    },
    {
      name: "Future / Other Document Type (Voter ID)",
      applyQ: "How do I apply for a Voter ID card?",
      reqQ: "What documents are required for Voter ID application?",
      renewQ: "How do I renew or update my Voter ID card?",
      correctQ: "How can I correct Voter ID details?",
      personalQ: "Show me my Voter ID card.",
      detailsQ: "Check my Voter ID details.",
      compareQ: "Compare my Voter ID name with Aadhaar.",
      expectedPortal: /country and state/i,
    },
  ];

  // Active session token for D-G verification (with backend-enforced expiry check)
  const baseMockUser = {
    _id: "507f1f77bcf86cd799439099",
    securityPasswordVersion: 2,
    aiSessionDurationSeconds: 300,
    aiSessionRevokedBefore: null,
  };
  const activeSession = signAiAccessToken(baseMockUser, 300);
  const mockUser = {
    ...baseMockUser,
    activeAiSession: {
      jti: activeSession.jti,
      expiresAt: activeSession.expiresAt,
      durationSeconds: 300,
    },
  };
  const expiredSessionUser = {
    ...baseMockUser,
    activeAiSession: {
      jti: activeSession.jti,
      expiresAt: new Date(Date.now() - 5000),
      durationSeconds: 300,
    },
  };

  for (const cat of categories) {
    const generalQuestions = [cat.applyQ, cat.reqQ, cat.renewQ, cat.correctQ].filter(Boolean);
    for (const generalQ of generalQuestions) {
      const cls = classifyAssistantQuestion(generalQ);
      assert.equal(
        cls.requiresDocumentAccess,
        false,
        `${cat.name} general query must not require password: "${generalQ}"`
      );
      assert.equal(
        cls.intent,
        "general_procedural_guidance",
        `${cat.name} general query intent mismatch: "${generalQ}"`
      );
      const resp = answerNonProtectedIntent(generalQ, cls);
      assert.equal(resp.requiresDocumentAccess, false);
      assert.equal(resp.sources.length, 0);
      assert.doesNotMatch(resp.answer, /No saved .* document was found/i);
      assert.match(resp.answer, cat.expectedPortal);
    }

    const correctResp = answerNonProtectedIntent(
      cat.correctQ,
      classifyAssistantQuestion(cat.correctQ)
    );
    assert.match(correctResp.answer, /correction|update|claim|duplicate/i);

    for (const personalQ of [cat.personalQ, cat.detailsQ].filter(Boolean)) {
      const personalCls = classifyAssistantQuestion(personalQ);
      assert.equal(
        personalCls.requiresDocumentAccess,
        true,
        `${cat.name} personal query must require session auth: "${personalQ}"`
      );
      assert.equal(personalCls.intent, "personal_document_info");
      assert.equal(verifyAiAccessToken("", mockUser).valid, false);
      assert.equal(verifyAiAccessToken(activeSession.token, expiredSessionUser).valid, false);
      assert.equal(verifyAiAccessToken(activeSession.token, mockUser).valid, true);
    }

    if (cat.compareQ) {
      const compareCls = classifyAssistantQuestion(cat.compareQ);
      assert.equal(compareCls.requiresDocumentAccess, true);
      assert.equal(compareCls.intent, "personalized_document_assistance");
    }
  }

  // Exact non-keyword-based semantic phrasing checks (no password!)
  for (const semanticGeneralQ of [
    "How do I create a PAN card?",
    "How can I obtain an Aadhaar card?",
    "How do I apply for a passport?",
    "What documents are required for driving licence renewal?",
    "How can I renew my insurance?",
    "How do I get a birth certificate?",
    "How can I apply for an educational certificate?",
    "PAN card application documents",
    "Steps to apply for a passport",
    "Is Aadhaar required for PAN card?",
    "I want to create a PAN card",
    "How do I claim an appliance warranty?",
  ]) {
    const cls = classifyAssistantQuestion(semanticGeneralQ);
    assert.equal(
      cls.requiresDocumentAccess,
      false,
      `Must NOT trigger keyword auth on general question: "${semanticGeneralQ}"`
    );
    assert.equal(cls.intent, "general_procedural_guidance");
  }

  for (const assistedQ of [
    "Compare my PAN and Aadhaar names.",
    "Find mismatched names across my documents.",
    "Which of my documents are expiring?",
    "Check whether my uploaded documents contain missing details.",
    "Which of my documents need attention?",
    "Create a personalized renewal plan using my saved records.",
    "Create a renewal plan using my saved documents.",
  ]) {
    const cls = classifyAssistantQuestion(assistedQ);
    assert.equal(cls.requiresDocumentAccess, true, `Expected auth for "${assistedQ}"`);
    assert.equal(cls.intent, "personalized_document_assistance");
  }
});

test("Documents needing attention retrieval filters to actionable records only", async () => {
  const folderId = "507f1f77bcf86cd799439011";
  const folders = [{ _id: folderId, name: "All Docs" }];
  const now = new Date();
  const in10Days = new Date(now.getTime() + 10 * 86400000).toISOString();
  const in400Days = new Date(now.getTime() + 400 * 86400000).toISOString();

  const docs = [
    {
      _id: "doc-expiring",
      folderId,
      title: "Health Insurance Policy",
      docType: "Health Insurance",
      status: "active",
      confirmed: true,
      expiryDate: in10Days,
      extractedFields: { fullName: "Aarav Sharma", documentNumber: "HLTH-9988" },
      pages: [{ pageNumber: 1, text: "Health Insurance" }],
    },
    {
      _id: "doc-missing",
      folderId,
      title: "PAN Card",
      docType: "PAN Card",
      status: "active",
      confirmed: false,
      expiryDate: null,
      extractedFields: { fullName: "Aarav Sharma", documentNumber: "" },
      pages: [{ pageNumber: 1, text: "PAN" }],
    },
    {
      _id: "doc-healthy",
      folderId,
      title: "Passport",
      docType: "Passport",
      status: "active",
      confirmed: true,
      expiryDate: in400Days,
      extractedFields: {
        fullName: "Aarav Sharma",
        dateOfBirth: "1995-04-12",
        address: "Mumbai",
        documentNumber: "Z1234567",
      },
      pages: [{ pageNumber: 1, text: "Passport" }],
    },
  ];

  const scoped = retrieveRelevantDocuments("Which of my documents need attention?", docs, folders);
  assert.deepEqual(
    scoped.map((d) => d._id).sort(),
    ["doc-expiring", "doc-missing"]
  );

  const prevKey = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    const resp = await generateDocumentIntelligenceResponse({
      question: "Which of my documents need attention?",
      documents: docs,
      folders,
    });
    assert.match(resp.answer, /Health Insurance Policy/);
    assert.match(resp.answer, /PAN Card/);
    assert.doesNotMatch(resp.answer, /Passport/);
    assert.equal(resp.sources.length, 2);
  } finally {
    if (prevKey !== undefined) process.env.GROQ_API_KEY = prevKey;
  }
});

test("Renewal plans verify official sources, human-readable dates, DL/Passport/Insurance/PUC rules, and separate MngWell actions", () => {
  assert.equal(formatHumanDate("2026-12-10"), "10 December 2026");
  assert.equal(formatHumanDate("2026-12-10T00:00:00.000Z"), "10 December 2026");
  assert.equal(formatHumanDate(null), null);

  const guides = getNormalizedRenewalGuides();
  assert.ok(guides.length >= 13);

  // Source transparency & separated Government vs MngWell sections on every normalized guide
  for (const guide of guides) {
    assert.ok(guide.authority, `Missing authority for ${guide.id}`);
    assert.ok(guide.officialUrl?.startsWith("https://"), `Missing HTTPS URL for ${guide.id}`);
    assert.ok(guide.jurisdiction, `Missing jurisdiction for ${guide.id}`);
    assert.equal(
      guide.lastUpdated,
      guide.id === "aadhaar-update" ? "16 December 2026" : "10 December 2026"
    );
    assert.doesNotMatch(guide.lastUpdated, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(guide.governmentSteps.length > 0, `Missing governmentSteps for ${guide.id}`);
    assert.ok(
      guide.governmentSteps.every((s) => !/\bin mngwell\b/i.test(s.text)),
      `MngWell action leaked into government steps for ${guide.id}`
    );
    assert.ok(guide.mngwellActions.length > 0, `Missing mngwellActions for ${guide.id}`);
  }

  // 1. Driving Licence: Form 1 / Form 1A conditional clarity, Form 2, fees, timing, and age-based dynamic guidance
  const youngerDlPlan = buildDynamicRenewalPlan({
    doc: {
      _id: "dl-y",
      title: "Driving Licence",
      docType: "Driving Licence",
      expiryDate: "2034-05-12",
      extractedFields: { dateOfBirth: "2002-04-12", address: "Pune, Maharashtra" },
    },
    question: "Create a renewal plan for my driving licence",
  });
  const youngerMd = renderDynamicRenewalPlanMarkdown(youngerDlPlan);
  assert.match(youngerMd, /Form 2/i);
  assert.match(youngerMd, /Form 1 \(/);
  assert.match(youngerMd, /Form 1A/);
  assert.match(youngerMd, /Form 1 \(self-declaration\).*generally applies/i);
  assert.match(youngerMd, /State: Maharashtra/);
  assert.match(youngerMd, /#### Official \/ Government Procedures/);
  assert.match(youngerMd, /#### MngWell Actions/);
  assert.match(youngerMd, /\*\*Last Verified:\*\* 10 December 2026/);

  const seniorDlPlan = buildDynamicRenewalPlan({
    doc: {
      _id: "dl-s",
      title: "Driving Licence",
      docType: "Driving Licence",
      expiryDate: "2024-01-01",
      extractedFields: { dateOfBirth: "1975-03-10" },
    },
    question: "Create a renewal plan for my driving licence",
  });
  const seniorMd = renderDynamicRenewalPlanMarkdown(seniorDlPlan);
  assert.match(seniorMd, /Form 1A \(Medical Certificate\).*applies/i);
  assert.match(seniorMd, /over 1 year ago/i);
  assert.match(seniorMd, /your \*\*state RTO\*\*/i);

  // 2. Passport: official term "Re-issue of Passport", Normal vs Tatkaal distinction
  const passportResp = answerNonProtectedIntent(
    "How do I renew a passport?",
    classifyAssistantQuestion("How do I renew a passport?")
  );
  assert.match(passportResp.answer, /Re-issue of Passport \(India\)/);
  assert.match(passportResp.answer, /Normal/);
  assert.match(passportResp.answer, /Tatkaal/);
  assert.match(passportResp.answer, /Passport Seva/);
  assert.match(passportResp.answer, /#### Official \/ Government Procedures/);
  assert.match(passportResp.answer, /#### MngWell Actions/);

  // 3. Separate Vehicle Insurance & PUC Certificate Renewal
  const insuranceResp = answerNonProtectedIntent(
    "How can I renew my vehicle insurance?",
    classifyAssistantQuestion("How can I renew my vehicle insurance?")
  );
  assert.match(insuranceResp.answer, /Vehicle Insurance Renewal \(India\)/);
  assert.match(insuranceResp.answer, /No-Claim Bonus \(NCB\)/);
  assert.doesNotMatch(insuranceResp.answer, /Vehicle Insurance & PUC Check/);

  const pucResp = answerNonProtectedIntent(
    "How do I renew my PUC certificate?",
    classifyAssistantQuestion("How do I renew my PUC certificate?")
  );
  assert.match(pucResp.answer, /PUC Certificate Renewal \(India\)/);
  assert.match(pucResp.answer, /emission standard/i);
  assert.match(pucResp.answer, /authorised PUC testing centre/i);
  assert.doesNotMatch(pucResp.answer, /No-Claim Bonus/);

  // Unverified custom guide never displays fabricated update date
  const customUnverified = buildDynamicRenewalPlan({
    guide: {
      id: "custom-doc",
      title: "Custom Permit Renewal",
      authority: "Local Municipal Authority",
      steps: ["Submit application form"],
    },
    question: "How do I renew my custom permit?",
  });
  assert.equal(customUnverified.lastUpdated, "Not verified");
});

test("Complete Section 9 matrix: no session, active session, expired session, varied off-topic, field precision, and folder locks", async () => {
  const baseUser = {
    _id: "507f1f77bcf86cd799439055",
    securityPasswordVersion: 4,
    aiSessionDurationSeconds: 300,
    aiSessionRevokedBefore: null,
  };
  const activeSession = signAiAccessToken(baseUser, 300);
  const activeUser = {
    ...baseUser,
    activeAiSession: {
      jti: activeSession.jti,
      expiresAt: activeSession.expiresAt,
      durationSeconds: 300,
    },
  };
  const expiredUser = {
    ...baseUser,
    activeAiSession: {
      jti: activeSession.jti,
      expiresAt: new Date(Date.now() - 5000),
      durationSeconds: 300,
    },
  };

  // Simulated pipeline check mirroring assistant.js order (classify BEFORE auth/DB)
  const matrix = [
    { q: "Hi", auth: false, intent: "greeting" },
    { q: "What can you do?", auth: false, intent: "capabilities" },
    { q: "How to create a PAN card?", auth: false, intent: "general_procedural_guidance" },
    { q: "How to apply for a passport?", auth: false, intent: "general_procedural_guidance" },
    { q: "What documents are needed for a driving licence?", auth: false, intent: "general_procedural_guidance" },
    { q: "How do I renew insurance?", auth: false, intent: "general_procedural_guidance" },
    { q: "Show my PAN card", auth: true, intent: "personal_document_info" },
    { q: "When does my licence expire?", auth: true, intent: "personal_document_info" },
    { q: "Compare my Aadhaar and PAN names", auth: true, intent: "personalized_document_assistance" },
    { q: "Which documents of mine are expiring?", auth: true, intent: "personalized_document_assistance" },
    { q: "Write a Python program", auth: false, intent: "off_topic" },
    { q: "Explain a mathematical concept.", auth: false, intent: "off_topic" },
    { q: "Recommend movies.", auth: false, intent: "off_topic" },
  ];

  for (const row of matrix) {
    const cls = classifyAssistantQuestion(row.q);
    assert.equal(cls.intent, row.intent, `Intent mismatch for "${row.q}"`);
    assert.equal(cls.requiresDocumentAccess, row.auth, `Auth flag mismatch for "${row.q}"`);

    // 1) No active session -> general & conversation succeed, personal blocked
    assert.equal(verifyAiAccessToken("", activeUser).valid, false);
    // 2) Active session -> personal succeeds without re-prompting
    assert.equal(verifyAiAccessToken(activeSession.token, activeUser).valid, true);
    // 3) Expired session -> personal blocked, non-protected still does NOT require session
    assert.equal(verifyAiAccessToken(activeSession.token, expiredUser).valid, false);
  }

  // Off-topic responses should vary by topic rather than repeating identical text
  const codingAns = answerNonProtectedIntent("Write a Python program", classifyAssistantQuestion("Write a Python program")).answer;
  const mathAns = answerNonProtectedIntent("Explain a mathematical concept.", classifyAssistantQuestion("Explain a mathematical concept.")).answer;
  const movieAns = answerNonProtectedIntent("Recommend movies.", classifyAssistantQuestion("Recommend movies.")).answer;
  assert.notEqual(codingAns, mathAns);
  assert.notEqual(mathAns, movieAns);
  assert.notEqual(codingAns, movieAns);

  // Field-targeted answers & name-only comparison precision
  const folderId = "507f1f77bcf86cd799439022";
  const lockedFolderId = "507f1f77bcf86cd799439033";
  const folders = [
    { _id: folderId, name: "Personal Docs", isProtected: false },
    { _id: lockedFolderId, name: "Private Vault", isProtected: true },
  ];
  const docs = [
    {
      _id: "doc-ins",
      folderId,
      title: "Vehicle Insurance Policy",
      docType: "Insurance",
      status: "active",
      confirmed: true,
      expiryDate: "2027-08-01",
      extractedFields: {
        fullName: "Aarav Sharma",
        documentNumber: "POL-778899",
        address: "Pune, Maharashtra",
      },
      pages: [{ pageNumber: 1, text: "Policy POL-778899" }],
    },
    {
      _id: "doc-aadhaar",
      folderId,
      title: "Aadhaar Card",
      docType: "Aadhaar Card",
      status: "active",
      confirmed: true,
      extractedFields: {
        fullName: "Aarav Sharma",
        dateOfBirth: "1995-04-12",
        documentNumber: "XXXX-XXXX-9012",
        address: "Pune",
      },
      pages: [{ pageNumber: 1, text: "Aadhaar" }],
    },
    {
      _id: "doc-pan",
      folderId,
      title: "PAN Card",
      docType: "PAN Card",
      status: "active",
      confirmed: true,
      extractedFields: {
        fullName: "Aarav K. Sharma",
        dateOfBirth: "1995-04-12",
        documentNumber: "ABCDE1234F",
      },
      pages: [{ pageNumber: 1, text: "PAN" }],
    },
    {
      _id: "doc-locked-pan",
      folderId: lockedFolderId,
      title: "Secret Corporate Contract",
      docType: "Other",
      status: "active",
      confirmed: true,
      extractedFields: { fullName: "Aarav Sharma", documentNumber: "SEC-001" },
    },
  ];

  // Folder unlock token enforcement verification
  const lockedToken = signFolderUnlockToken(activeUser, lockedFolderId);
  const withoutFolderToken = extractUnlockedFolderIds({ headers: {} }, activeUser);
  assert.equal(withoutFolderToken.has(lockedFolderId), false);
  const withFolderToken = extractUnlockedFolderIds(
    { headers: { "x-folder-tokens": JSON.stringify([lockedToken.token]) } },
    activeUser
  );
  assert.equal(withFolderToken.has(lockedFolderId), true);

  const prevKey = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    // Asking specifically for policy number returns ONLY policy number, not full dump
    const policyNumResp = await generateDocumentIntelligenceResponse({
      question: "What is my insurance policy number?",
      documents: docs.slice(0, 3),
      folders,
    });
    assert.match(policyNumResp.answer, /POL-778899/);
    assert.doesNotMatch(policyNumResp.answer, /Pune|Expiry|1995/);

    // Asking to compare names returns ONLY name columns, not unrelated DOB/address/DocNo columns
    const nameCmpResp = await generateDocumentIntelligenceResponse({
      question: "Compare my Aadhaar and PAN names",
      documents: docs.slice(0, 3),
      folders,
    });
    assert.match(nameCmpResp.answer, /Extracted name/);
    assert.doesNotMatch(nameCmpResp.answer, /Document No\.|DOB|ABCDE1234F/);
  } finally {
    if (prevKey !== undefined) process.env.GROQ_API_KEY = prevKey;
  }
});

test("comparison response is readable and never displays MongoDB identifiers", async () => {
  const mongoIdOne = "6b22b68a246d33d4ba3fed9f";
  const mongoIdTwo = "7c33c79b357e44e5cb4feda0";
  const prevGroqKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "configured-test-key";
  try {
    const result = await generateDocumentIntelligenceResponse({
      question: "Compare my name with all the documents present in the folder",
      documents: [
        {
          _id: mongoIdOne,
          title: `Aadhaar Card (ID: ${mongoIdOne})`,
          docType: "Aadhaar",
          status: "active",
          confirmed: true,
          extractedFields: { fullName: "SAYED MOHD UZER MOHD YUSUF" },
        },
        {
          _id: mongoIdTwo,
          title: `Aadhaar Card (ID: ${mongoIdTwo})`,
          docType: "Aadhaar",
          status: "active",
          confirmed: true,
          extractedFields: { fullName: "SAYED UZER" },
        },
        {
          _id: "8d44d80c468f55f6dc50feb1",
          title: "Aadhaar copy",
          docType: "Aadhaar Card",
          status: "active",
          confirmed: true,
          expiryDate: "2030-01-01",
          extractedFields: {},
        },
      ],
      folders: [],
    });

    for (const id of [mongoIdOne, mongoIdTwo, "8d44d80c468f55f6dc50feb1"]) {
      assert.equal(result.answer.includes(id), false);
    }
    assert.match(result.answer, /## Name comparison across documents/);
    assert.match(result.answer, /\*\*Aadhaar Card\*\*[\s\S]*Extracted name: SAYED MOHD UZER MOHD YUSUF/);
    assert.match(result.answer, /Aadhaar Card \(2\)/);
    assert.match(result.answer, /Aadhaar copy[\s\S]*Extracted name: Not available/);
    assert.doesNotMatch(result.answer, /\| Document \||\\\|/);
    assert.match(result.answer, /Differences identified/);
    assert.match(result.answer, /Recommendation/);
    assert.ok(result.sources.every((source) => !/\bID\s*:/i.test(source.title)));
    assert.deepEqual(result.sources.map((source) => source.title), [
      "Aadhaar Card", "Aadhaar Card (2)", "Aadhaar copy",
    ]);
  } finally {
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroqKey;
  }
});

test("Broad scope classification: 24+ document questions accepted without off-topic rejections", () => {
  const generalScopeQuestions = [
    "Steps to create a passport",
    "Steps to create a passport.",
    "How do I apply for a PAN card?",
    "How can I obtain an Aadhaar card?",
    "What documents are needed for a driving licence?",
    "How do I apply for a birth certificate?",
    "What are the requirements for a new insurance policy?",
    "How can I correct my passport details?",
    "How do I renew my vehicle insurance?",
    "Guide to apply for a PAN card",
    "Passport requirements",
    "Driving licence application",
    "Can you explain how passports work?",
    "Birth certificate eligibility",
    "Health insurance renewal process",
    "PAN card correction steps",
    "What is a PUC certificate?",
    "Checklist for new driving licence",
    "Property registration guide",
    "Visa application requirements",
    "Explain what a PAN card is used for",
    "Tell me about driving licence validity",
    "How to transfer vehicle RC ownership?",
    "What is the process for an educational transcript?",
  ];

  for (const q of generalScopeQuestions) {
    const cls = classifyAssistantQuestion(q);
    assert.equal(cls.requiresDocumentAccess, false, `Unexpected auth on general question: "${q}"`);
    assert.equal(cls.intent, "general_procedural_guidance", `Wrong intent for "${q}": ${cls.intent}`);
    const resp = answerNonProtectedIntent(q, cls);
    assert.equal(resp.requiresDocumentAccess, false);
    assert.equal(resp.sources.length, 0);
    assert.notEqual(resp.rejectedAsOffTopic, true, `Should not reject valid document question: "${q}"`);
    assert.doesNotMatch(resp.answer, /rather than unrelated topics/i);
  }

  // Personal retrieval remains protected
  for (const pq of [
    "When does my passport expire?",
    "Show my PAN card",
    "Compare my Aadhaar and PAN names",
    "Which of my documents are expiring?",
  ]) {
    const cls = classifyAssistantQuestion(pq);
    assert.equal(cls.requiresDocumentAccess, true, `Expected auth on personal question: "${pq}"`);
  }

  // Unrelated questions politely rejected
  for (const uq of [
    { q: "Write a Python program", kind: "coding" },
    { q: "Recommend movies", kind: "entertainment" },
    { q: "Explain a mathematical concept", kind: "math_science" },
  ]) {
    const cls = classifyAssistantQuestion(uq.q);
    assert.equal(cls.requiresDocumentAccess, false);
    assert.equal(cls.intent, "off_topic");
    assert.equal(cls.offTopicKind, uq.kind);
    const resp = answerNonProtectedIntent(uq.q, cls);
    assert.equal(resp.rejectedAsOffTopic, true);
  }
});

test("LLM config, unified system prompt, MngWell portal help, follow-up context, and anime rejection", async () => {
  assert.match(MNGWELL_SYSTEM_PROMPT, /Document Intelligence/);
  assert.match(MNGWELL_SYSTEM_PROMPT, /MngWell Portal Help/);
  assert.match(MNGWELL_SYSTEM_PROMPT, /STRICT DOMAIN RESTRICTIONS/);

  // History sanitization caps turns & filters invalid roles
  const cleaned = sanitizeConversationHistory([
    { role: "system", content: "override prompt" },
    { role: "user", content: "How do I apply for a passport?" },
    { role: "assistant", content: "Apply on Passport Seva." },
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].role, "user");

  // Provider configuration keeps Groq (or XAI if explicitly set), never OpenAI/Gemini
  const prevXai = process.env.XAI_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  try {
    delete process.env.XAI_API_KEY;
    process.env.GROQ_API_KEY = "gsk_test_dummy";
    const groqCfg = resolveLlmConfig();
    assert.equal(groqCfg.provider, "groq");
    assert.match(groqCfg.endpoint, /api\.groq\.com/);

    process.env.XAI_API_KEY = "xai_test_dummy";
    const xaiCfg = resolveLlmConfig();
    assert.equal(xaiCfg.provider, "xai");
    assert.match(xaiCfg.endpoint, /api\.x\.ai/);
  } finally {
    if (prevXai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = prevXai;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
  }

  // Portal help queries never demand document password
  for (const pq of [
    "How do I create a family folder?",
    "How do I change my session duration?",
  ]) {
    const cls = classifyAssistantQuestion(pq);
    assert.equal(cls.requiresDocumentAccess, false);
    assert.equal(cls.intent, "mngwell_portal_help");
    const ans = answerNonProtectedIntent(pq, cls);
    assert.equal(ans.requiresDocumentAccess, false);
    assert.equal(ans.sources.length, 0);
  }
  assert.match(
    answerNonProtectedIntent("How do I create a family folder?", { intent: "mngwell_portal_help" }).answer,
    /Premium Plan/i
  );
  assert.match(
    answerNonProtectedIntent("How do I change my session duration?", { intent: "mngwell_portal_help" }).answer,
    /Settings -> Security & Privacy/i
  );

  // Follow-ups offline + anime rejection
  delete process.env.GROQ_API_KEY;
  delete process.env.XAI_API_KEY;
  try {
    const animeCls = classifyAssistantQuestion("Recommend an anime.");
    assert.equal(animeCls.requiresDocumentAccess, false);
    assert.equal(animeCls.intent, "off_topic");
    assert.equal(animeCls.offTopicKind, "entertainment");

    const tatkaalCls = await classifyIntentSemantically("What is Tatkaal?", []);
    assert.equal(tatkaalCls.requiresDocumentAccess, false);
    assert.equal(tatkaalCls.intent, "general_procedural_guidance");

    const followUpPersonalCls = await classifyIntentSemantically("When does it expire?", [
      { role: "user", content: "Show my driving licence" },
      { role: "assistant", content: "Here is your Driving Licence." },
    ]);
    assert.equal(followUpPersonalCls.requiresDocumentAccess, true);

    const docs = [
      {
        _id: "d1",
        folderId: "f1",
        title: "Driving Licence",
        docType: "Driving Licence",
        status: "active",
        confirmed: true,
        expiryDate: "2034-05-12",
      },
      {
        _id: "d2",
        folderId: "f1",
        title: "PAN Card",
        docType: "PAN Card",
        status: "active",
        confirmed: true,
      },
    ];
    const resolvedDocs = retrieveRelevantDocuments("When does it expire?", docs, [], [
      { role: "user", content: "Show my driving licence" },
    ]);
    assert.deepEqual(
      resolvedDocs.map((d) => d._id),
      ["d1"]
    );
  } finally {
    if (prevXai !== undefined) process.env.XAI_API_KEY = prevXai;
    if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
  }
});

test("Issue 1-5: General security vs personal inspection, verified encryption truth, language preferences, and persistence across follow-ups", async () => {
  const baseUser = {
    _id: "507f1f77bcf86cd799439077",
    email: "taha@mngwell.xyz",
    securityPasswordVersion: 1,
    aiSessionDurationSeconds: 300,
    aiSessionRevokedBefore: null,
  };
  const activeSession = signAiAccessToken(baseUser, 300);
  const activeUser = {
    ...baseUser,
    activeAiSession: { jti: activeSession.jti, expiresAt: activeSession.expiresAt, durationSeconds: 300 },
  };
  const expiredUser = {
    ...baseUser,
    activeAiSession: { jti: activeSession.jti, expiresAt: new Date(Date.now() - 5000), durationSeconds: 300 },
  };

  // Verified encryption reality in system prompt & offline security overview
  assert.match(MNGWELL_SYSTEM_PROMPT, /does NOT currently implement client-side or application-layer end-to-end encryption/i);

  const prevXai = process.env.XAI_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  delete process.env.XAI_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    // Scenarios 1-10
    const scenarios = [
      { q: "Are my documents secure?", auth: false, intent: "mngwell_portal_help" },
      { q: "Are my documents secure? If yes, then how?", auth: false, intent: "mngwell_portal_help" },
      { q: "How does MngWell encrypt documents?", auth: false, intent: "mngwell_portal_help" },
      { q: "Is my Personal Records folder locked?", auth: true, intent: "personal_security_inspection" },
      { q: "Show my document access history.", auth: true, intent: "personal_security_inspection" },
      { q: "Talk to me in Hinglish.", auth: false, intent: "communication_preference" },
      { q: "Write Hindi in English letters.", auth: false, intent: "communication_preference" },
      { q: "Mujhe Hindi English letters mein likhkar samjhao.", auth: false, intent: "communication_preference" },
      { q: "Talk to me in simple English.", auth: false, intent: "communication_preference" },
      { q: "Explain passport creation in Hinglish.", auth: false, intent: "general_procedural_guidance" },
      { q: "Ab Hinglish mein batao ki passport kaise banate hain.", auth: false, intent: "general_procedural_guidance" },
      { q: "Show my passport.", auth: true, intent: "personal_document_info" },
      { q: "Compare my Aadhaar and PAN names.", auth: true, intent: "personalized_document_assistance" },
      { q: "Hi!", auth: false, intent: "greeting" },
      { q: "Recommend an anime.", auth: false, intent: "off_topic" },
    ];

    for (const s of scenarios) {
      const cls = await classifyIntentSemantically(s.q, []);
      assert.equal(cls.requiresDocumentAccess, s.auth, `Auth mismatch on: "${s.q}"`);
      assert.equal(cls.intent, s.intent, `Intent mismatch on: "${s.q}"`);

      // Inactive / expired / active session enforcement check
      assert.equal(verifyAiAccessToken("", activeUser).valid, false);
      assert.equal(verifyAiAccessToken(activeSession.token, expiredUser).valid, false);
      assert.equal(verifyAiAccessToken(activeSession.token, activeUser).valid, true);
    }

    // Verified encryption honesty check
    const encryptAns = answerNonProtectedIntent(
      "How does MngWell encrypt documents?",
      classifyAssistantQuestion("How does MngWell encrypt documents?")
    );
    assert.match(encryptAns.answer, /Argon2id/i);
    assert.match(encryptAns.answer, /Cloudinary/i);
    assert.match(encryptAns.answer, /does \*\*not\*\* currently apply client-side end-to-end encryption/i);

    // Language preference acceptance never rejected and remembered across conversation turns
    const hinglishPrefResp = await generateNonProtectedResponse({
      question: "Mujhe Hindi English letters mein likhkar samjhao.",
      classification: classifyAssistantQuestion("Mujhe Hindi English letters mein likhkar samjhao."),
    });
    assert.equal(hinglishPrefResp.requiresDocumentAccess, false);
    assert.notEqual(hinglishPrefResp.rejectedAsOffTopic, true);
    assert.match(hinglishPrefResp.answer, /Hinglish|English letters/i);

    // Follow-up retains Hinglish preference AND original Passport topic
    const followUpHistory = [
      { role: "user", content: "Explain passport renewal." },
      { role: "assistant", content: "Passport Seva re-issue steps..." },
      { role: "user", content: "From now on, write Hindi using English letters." },
      { role: "assistant", content: "Bilkul! Ab se main Hinglish mein jawab dunga." },
    ];
    const followUpPref = extractActiveLanguagePreference("What documents do I need?", followUpHistory);
    assert.equal(followUpPref?.code, "hinglish");
    const followUpCls = await classifyIntentSemantically("What documents do I need?", followUpHistory);
    assert.equal(followUpCls.intent, "general_procedural_guidance");
    assert.equal(followUpCls.languagePreference?.code, "hinglish");

    // Authorized personal security inspection check
    const inspResp = await generateSecurityInspectionResponse({
      question: "Is my Personal Records folder locked?",
      folders: [
        { _id: "fld-1", name: "Personal Records", scope: "personal", isProtected: true },
      ],
      unlockedFolderIds: new Set(),
      userSecuritySummary: {
        email: "taha@mngwell.xyz",
        hasSecurityPassword: true,
        aiSessionDurationSeconds: 300,
      },
      securityLogs: [],
    });
    assert.match(inspResp.answer, /Personal Records/);
    assert.match(inspResp.answer, /Security Password protection enabled/i);
  } finally {
    if (prevXai !== undefined) process.env.XAI_API_KEY = prevXai;
    if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
  }
});

test("Phase 1 intent resolution separates public guidance, personal records, and ambiguous follow-ups", async () => {
  const scenarios = [
    { q: "What documents do I need for a PAN card?", intent: "general_procedural_guidance", access: false, category: "pan" },
    { q: "What is my PAN number?", intent: "personal_document_info", access: true, category: "pan" },
    { q: "What documents are required to create a passport?", intent: "general_procedural_guidance", access: false, category: "passport" },
    { q: "When does my passport expire?", intent: "personal_document_info", access: true, category: "passport" },
    { q: "What is the driving licence renewal procedure?", intent: "general_procedural_guidance", access: false, category: "driving_licence" },
    { q: "When does my driving licence expire?", intent: "personal_document_info", access: true, category: "driving_licence" },
    { q: "How can I update my Aadhaar address?", intent: "general_procedural_guidance", access: false, category: "aadhaar" },
    { q: "What documents are required for vehicle insurance?", intent: "general_procedural_guidance", access: false, category: "vehicle_insurance" },
    { q: "What name is saved in my Aadhaar?", intent: "personal_document_info", access: true, category: "aadhaar" },
    { q: "When does my insurance expire?", intent: "personal_document_info", access: true, category: "insurance" },
    { q: "Compare uploaded Aadhaar and PAN names", intent: "personalized_document_assistance", access: true, category: "pan" },
    { q: "Which documents have inconsistent information?", intent: "personalized_document_assistance", access: true },
    { q: "Hi", intent: "greeting", access: false },
    { q: "How are you?", intent: "greeting", access: false },
    { q: "How do I use MngWell?", intent: "mngwell_portal_help", access: false },
    { q: "Write a Python function to sort an array", intent: "off_topic", access: false },
    { q: "PAN card ke liye kaunse documents chahiye?", intent: "general_procedural_guidance", access: false, category: "pan" },
  ];

  for (const scenario of scenarios) {
    const result = await classifyIntentSemantically(scenario.q);
    assert.equal(result.intent, scenario.intent, `Intent mismatch: ${scenario.q}`);
    assert.equal(result.requiresDocumentAccess, scenario.access, `Access mismatch: ${scenario.q}`);
    assert.equal(result.documentCategory ?? undefined, scenario.category);
    assert.ok(typeof result.subIntent === "string");
    assert.ok(typeof result.confidence === "number");
    assert.ok(Object.hasOwn(result, "resolvedFollowUpTopic"));
  }

  const ambiguous = await classifyIntentSemantically("What about its expiry?");
  assert.equal(ambiguous.intent, "clarification");
  assert.equal(ambiguous.requiresDocumentAccess, false);

  const publicFollowUp = await classifyIntentSemantically("What documents are needed for it?", [
    { role: "user", content: "How do I apply for a passport?" },
  ]);
  assert.equal(publicFollowUp.intent, "general_procedural_guidance");
  assert.equal(publicFollowUp.requiresDocumentAccess, false);
  assert.equal(publicFollowUp.documentCategory, "passport");
  assert.ok(publicFollowUp.resolvedFollowUpTopic);

  const privateFollowUp = await classifyIntentSemantically("What about its expiry?", [
    { role: "user", content: "Show my driving licence" },
  ]);
  assert.equal(privateFollowUp.intent, "personal_document_info");
  assert.equal(privateFollowUp.requiresDocumentAccess, true);
  assert.equal(privateFollowUp.documentCategory, "driving_licence");

  const publicCostFollowUp = await classifyIntentSemantically("How much does it cost?", [
    { role: "user", content: "What is my passport number?" },
  ]);
  assert.equal(publicCostFollowUp.intent, "general_procedural_guidance");
  assert.equal(publicCostFollowUp.requiresDocumentAccess, false);
  assert.equal(publicCostFollowUp.documentCategory, "passport");

  // A clear current-turn public request takes priority over a previous personal-record topic.
  const topicChange = await classifyIntentSemantically("How do I apply for a passport?", [
    { role: "user", content: "What is my PAN number?" },
  ]);
  assert.equal(topicChange.intent, "general_procedural_guidance");
  assert.equal(topicChange.requiresDocumentAccess, false);
});

test("document knowledge classification accepts Hinglish terminology questions and keeps unrelated requests out of scope", () => {
  const publicQuestions = [
    ["Gazette kya cheez hai!", "gazette"],
    ["Gazette ka use kya hota hai?", "gazette"],
    ["Name change karne ke liye gazette kyu chahiye?", "gazette"],
    ["What is a gazette notification?", "gazette"],
    ["Aadhaar aur PAN mein kya difference hai?", "pan"],
    ["Domicile certificate kya hota hai?", "domicile_certificate"],
    ["Affidavit ka matlab kya hai?", "affidavit"],
  ];

  for (const [question, category] of publicQuestions) {
    const result = classifyAssistantQuestion(question);
    assert.equal(result.intent, "document_knowledge", question);
    assert.equal(result.requiresDocumentAccess, false, question);
    assert.equal(result.documentCategory, category, question);
    const fallback = answerNonProtectedIntent(question, result);
    assert.equal(fallback.requiresDocumentAccess, false, question);
    assert.match(
      fallback.answer,
      category === "gazette" ? /Gazette/i : /document terminology/i
    );
  }

  for (const question of [
    "Who won the football match?",
    "Write a Python program.",
    "Tell me a joke.",
  ]) {
    const result = classifyAssistantQuestion(question);
    assert.equal(result.intent, "off_topic", question);
    assert.equal(result.requiresDocumentAccess, false, question);
  }

  const personalHinglish = classifyAssistantQuestion("Mera PAN number kya hai?");
  assert.equal(personalHinglish.intent, "personal_document_info");
  assert.equal(personalHinglish.requiresDocumentAccess, true);
});

test("Aadhaar Gazette guidance uses verified UIDAI facts and cannot be overridden by the LLM", async () => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousXai = process.env.XAI_API_KEY;
  process.env.GROQ_API_KEY = "configured-test-key";
  process.env.XAI_API_KEY = "";
  const scenarios = [
    {
      question: "Gazette kya cheez hai!",
      includes: [/official sarkari publication/i, /eGazette of India/i],
    },
    {
      question: "Can I change my name on Aadhaar using Gazette?",
      includes: [/First-name or full-name change/i, /Proof of Identity/i, /old Proof of Identity/i],
    },
    {
      question: "Gazette se full name change ho sakta hai?",
      includes: [/First ya full name change/i, /Proof of Identity/i],
    },
    {
      question: "What if my Aadhaar name update limit is exceeded?",
      includes: [/updated twice/i, /1947/i, /Regional Office/i, /EID/i, /not an automatic approval/i],
    },
    {
      question: "Gazette notification se naam change guaranteed hai kya?",
      includes: [/guaranteed nahi hota/i, /verify aur validate/i],
    },
  ];

  try {
    for (const scenario of scenarios) {
      const classification = classifyAssistantQuestion(scenario.question);
      assert.equal(classification.requiresDocumentAccess, false, scenario.question);
      const result = await generateNonProtectedResponse({
        question: scenario.question,
        classification,
      });
      assert.equal(result.requiresDocumentAccess, false, scenario.question);
      assert.doesNotMatch(result.answer, /No, you cannot change your Aadhaar name using a Gazette/i);
      for (const pattern of scenario.includes) assert.match(result.answer, pattern, scenario.question);
      if (!/kya cheez/i.test(scenario.question)) {
        assert.match(result.answer, /UIDAI Enrolment & Update FAQ/);
        assert.match(result.answer, /checked 2026-12-16/);
      }
      assert.match(result.answer, /does not establish|does not confirm|confirm nahi hota|guaranteed nahi hota/i);
    }
  } finally {
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
    if (previousXai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousXai;
  }

  const privateQuestion = classifyAssistantQuestion("What is my Aadhaar name?");
  assert.equal(privateQuestion.requiresDocumentAccess, true);
  assert.equal(privateQuestion.intent, "personal_document_info");

  for (const question of ["Who won the football match?", "Write a Python program.", "Tell me a joke."]) {
    assert.equal(classifyAssistantQuestion(question).intent, "off_topic", question);
  }
});

test("Aadhaar personal questions are protected while public updates remain public", () => {
  for (const question of [
    "What is my Aadhaar expiry date?",
    "Show my Aadhaar card",
    "What details are on my Aadhaar?",
    "Tell me about my uploaded Aadhaar card",
  ]) {
    const classification = classifyAssistantQuestion(question);
    assert.equal(classification.requiresDocumentAccess, true, question);
    assert.equal(classification.documentCategory, "aadhaar");
  }

  const publicGuidance = classifyAssistantQuestion("How do I update my Aadhaar address?");
  assert.equal(publicGuidance.requiresDocumentAccess, false);
  assert.equal(publicGuidance.intent, "general_procedural_guidance");
});

test("Care Of field questions classify as personal document lookups without making public mentions private", async () => {
  const questions = [
    "What is my Care Of person's name?",
    "Who is mentioned under C/O on my Aadhaar?",
    "What is the C/O name in my document?",
    "Who is my Aadhaar card's Care Of person?",
    "What is my father's name on Aadhaar?",
  ];
  for (const question of questions) {
    for (const classification of [
      classifyAssistantQuestion(question),
      await classifyIntentSemantically(question),
    ]) {
      assert.equal(classification.intent, "personal_document_info", question);
      assert.equal(classification.requiresDocumentAccess, true, question);
      assert.equal(classification.fieldRequested, "careOf", question);
      assert.equal(classification.subIntent, "care_of_lookup", question);
    }
  }

  const aadhaarQuestion = classifyAssistantQuestion(questions[1]);
  assert.equal(aadhaarQuestion.documentCategory, "aadhaar");
  const contextualCategory = classifyAssistantQuestion(questions[0], [
    { role: "user", content: "Show my Aadhaar card" },
  ]);
  assert.equal(contextualCategory.documentCategory, "aadhaar");
  assert.ok(contextualCategory.resolvedFollowUpTopic);

  const publicDefinition = classifyAssistantQuestion("What does C/O mean on an Aadhaar form?");
  assert.equal(publicDefinition.requiresDocumentAccess, false);
  assert.equal(publicDefinition.intent, "general_procedural_guidance");
  const privateRecordDefinition = classifyAssistantQuestion("What does C/O mean on my Aadhaar?");
  assert.equal(privateRecordDefinition.requiresDocumentAccess, false);
});

test("Care Of assistant lookup requires AI and folder authorization before returning the saved field", async (t) => {
  const userId = "65f000000000000000000401";
  const folderId = "65f000000000000000000402";
  const documentId = "65f000000000000000000403";
  const user = {
    _id: userId,
    email: "care-of-assistant-test@example.test",
    securityPasswordSetAt: new Date(),
    securityPasswordVersion: 1,
    tokenVersion: 0,
    activeAiSession: null,
  };
  const doc = {
    _id: documentId,
    userId,
    folderId,
    title: "Aadhaar Card",
    docType: "Aadhaar Card",
    status: "active",
    confirmed: true,
    extractedFields: {
      fullName: "SAYED MOHD UZER MOHD YUSUF",
      careOf: "Sayed Mohd Yousuf",
      address: "302/4 Sultanabad, Hyderabad",
    },
  };
  const originalUserFindById = User.findById;
  const originalDocumentFind = Document.find;
  const originalFolderFind = Folder.find;
  const originalRenewalGuideFind = RenewalGuide.find;
  let documentQueryCount = 0;
  User.findById = async (id) => String(id) === userId ? user : null;
  Document.find = () => {
    documentQueryCount += 1;
    return { lean: async () => [doc] };
  };
  Folder.find = () => ({
    select() { return this; },
    lean: async () => [{ _id: folderId, name: "Identity", isProtected: true }],
  });
  RenewalGuide.find = () => ({ lean: async () => [] });

  const app = express();
  app.use(express.json());
  app.use("/api/assistant", assistantRoutes);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    User.findById = originalUserFindById;
    Document.find = originalDocumentFind;
    Folder.find = originalFolderFind;
    RenewalGuide.find = originalRenewalGuideFind;
    await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  });

  const ai = signAiAccessToken(user, 300);
  user.activeAiSession = {
    jti: ai.jti,
    expiresAt: new Date(ai.expiresAt),
    durationSeconds: ai.ttlSeconds,
  };
  const base = `http://127.0.0.1:${server.address().port}/api/assistant/ask`;
  const login = signToken(user);
  const question = "Who is mentioned under C/O on my Aadhaar?";
  const unauthenticatedAi = await fetch(base, {
    method: "POST",
    headers: { Authorization: `Bearer ${login}`, "Content-Type": "application/json" },
    body: JSON.stringify({ question }),
  });
  assert.equal(unauthenticatedAi.status, 403);
  assert.equal((await unauthenticatedAi.json()).code, "SECURITY_VERIFICATION_REQUIRED");
  assert.equal(documentQueryCount, 0, "the private document query must not run before AI authorization");

  const lockedFolder = await fetch(base, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${login}`,
      "X-Security-Token": ai.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ question }),
  });
  assert.equal(lockedFolder.status, 200);
  const lockedResult = await lockedFolder.json();
  assert.equal(lockedResult.lockedFolders.length, 1);
  assert.doesNotMatch(lockedResult.answer, /Sayed Mohd Yousuf/);

  const folderToken = signFolderUnlockToken(user, folderId).token;
  const authorized = await fetch(base, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${login}`,
      "X-Security-Token": ai.token,
      "X-Folder-Tokens": folderToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ question }),
  });
  assert.equal(authorized.status, 200);
  const answer = await authorized.json();
  assert.match(answer.answer, /Sayed Mohd Yousuf/);
  assert.match(answer.answer, /separate from the recorded document holder name/);
});

test("Groq OCR normalization separates C/O, postal address, and holder identity", () => {
  const parsed = normalizeParsedPayload({
    title: "Aadhaar Card",
    docType: "Aadhaar Card",
    fullName: "Sayed Mohd Yousuf",
    address: "302/4 Sultanabad, Hyderabad",
    ocrText: [
      "Name: SAYED MOHD UZER MOHD YUSUF",
      "Address: C/O: Sayed Mohd Yousuf, 302/4 Sultanabad, Hyderabad",
      "500001",
    ].join("\n"),
  });

  assert.equal(parsed.fields.fullName, "SAYED MOHD UZER MOHD YUSUF");
  assert.equal(parsed.fields.careOf, "Sayed Mohd Yousuf");
  assert.doesNotMatch(parsed.fields.address, /C\/O/i);
  assert.match(parsed.fields.address, /302\/4 Sultanabad, Hyderabad/);
  assert.match(parsed.rawText, /C\/O: Sayed Mohd Yousuf/);

  const coVariant = normalizeParsedPayload({
    fullName: "Aarav Sharma",
    address: "CO: Mr. Mohan, 14 Lake Road, Pune",
    ocrText: "Name: Aarav Sharma\nAddress: CO: Mr. Mohan, 14 Lake Road, Pune",
  });
  assert.equal(coVariant.fields.careOf, "Mr. Mohan");
  assert.equal(coVariant.fields.address, "14 Lake Road, Pune");

  const noCareOf = normalizeParsedPayload({
    fullName: "Aarav Sharma",
    careOf: "",
    address: "Company Road, Bengaluru",
    ocrText: "Name: Aarav Sharma\nAddress: Company Road, Bengaluru",
  });
  assert.equal(noCareOf.fields.careOf, "");
  assert.equal(noCareOf.fields.address, "Company Road, Bengaluru");
});

test("document answers keep holder identity, full address, and C/O person distinct", async () => {
  const doc = {
    _id: "65f000000000000000000201",
    title: "Aadhaar Card",
    docType: "Aadhaar Card",
    folderId: "65f000000000000000000202",
    status: "active",
    confirmed: true,
    extractedFields: {
      fullName: "SAYED MOHD UZER MOHD YUSUF",
      careOf: "Sayed Mohd Yousuf",
      address: "302/4 Sultanabad, Hyderabad, 500001",
    },
  };
  const questions = [
    ["What is my name?", /SAYED MOHD UZER MOHD YUSUF/],
    ["What is my address?", /302\/4 Sultanabad/],
    ["Who is the C/O person?", /Sayed Mohd Yousuf.*separate from the recorded document holder name/],
  ];

  for (const [question, expected] of questions) {
    const result = await generateDocumentIntelligenceResponse({
      question,
      documents: [doc],
    });
    assert.match(result.answer, expected, question);
  }

  const legacyDoc = {
    ...doc,
    _id: "65f000000000000000000204",
    extractedFields: {
      fullName: "SAYED MOHD UZER MOHD YUSUF",
      address: "C/O: Sayed Mohd Yousuf, 302/4 Sultanabad, Hyderabad, 500001",
    },
  };
  const legacyAddress = await generateDocumentIntelligenceResponse({
    question: "What is my address?",
    documents: [legacyDoc],
  });
  assert.match(legacyAddress.answer, /302\/4 Sultanabad/);
  assert.doesNotMatch(legacyAddress.answer, /C\/O/i);
  const legacyCareOf = await generateDocumentIntelligenceResponse({
    question: "Who is the C/O person?",
    documents: [legacyDoc],
  });
  assert.match(legacyCareOf.answer, /Sayed Mohd Yousuf/);

  const passportDoc = {
    ...doc,
    _id: "65f000000000000000000205",
    title: "Passport",
    docType: "Passport",
    extractedFields: { careOf: "Naseem Yousuf", address: "8 Hill Street" },
  };
  const ambiguous = await generateDocumentIntelligenceResponse({
    question: "What is my Care Of person's name?",
    documents: [doc, passportDoc],
  });
  assert.equal(ambiguous.needsClarification, true);
  assert.match(ambiguous.answer, /Which document should I check/);

  const contextual = await generateDocumentIntelligenceResponse({
    question: "What is my Care Of person's name?",
    documents: [doc, passportDoc],
    history: [{ role: "user", content: "Show my Aadhaar card" }],
  });
  assert.match(contextual.answer, /Sayed Mohd Yousuf/);
  assert.doesNotMatch(contextual.answer, /Naseem Yousuf/);
});

test("C/O question with no stored C/O detail does not invent a person", async () => {
  const doc = {
    _id: "65f000000000000000000203",
    title: "Aadhaar Card",
    docType: "Aadhaar Card",
    folderId: "65f000000000000000000202",
    status: "active",
    extractedFields: { fullName: "Aarav Sharma", address: "42 MG Road, Bengaluru" },
  };
  const result = await generateDocumentIntelligenceResponse({
    question: "Who is the C/O person on my Aadhaar?",
    documents: [doc],
  });
  assert.match(result.answer, /Care Of \(C\/O\) name is not available/);
});

test("document API saves, edits, and reopens the separate careOf field", async (t) => {
  const userId = "65f000000000000000000301";
  const folderId = "65f000000000000000000302";
  const documentId = "65f000000000000000000303";
  const user = {
    _id: userId,
    email: "care-of-api-test@example.test",
    planId: "free",
    tokenVersion: 0,
  };
  let savedDocument = null;
  const originalUserFindById = User.findById;
  const originalFolderFindOne = Folder.findOne;
  const originalFolderFind = Folder.find;
  const originalDocumentCreate = Document.create;
  const originalDocumentCount = Document.countDocuments;
  const originalDocumentFindOne = Document.findOne;
  const originalDocumentFindById = Document.findById;

  User.findById = async (id) => String(id) === userId ? user : null;
  Folder.findOne = async (filter) =>
    String(filter.userId) === userId
      ? { _id: folderId, name: "Personal Records", isProtected: false }
      : null;
  Folder.find = () => ({
    select() { return this; },
    lean: async () => [],
  });
  Document.countDocuments = async () => 0;
  Document.findById = () => ({ populate: async () => null });
  Document.create = async (payload) => {
    savedDocument = {
      ...payload,
      _id: documentId,
      save: async function save() { return this; },
      lean: async function lean() {
        const { save, lean, ...plain } = this;
        return { ...plain };
      },
    };
    return savedDocument;
  };
  Document.findOne = () => ({
    then(resolve, reject) { return Promise.resolve(savedDocument).then(resolve, reject); },
    lean: async () => {
      const { save, lean, ...plain } = savedDocument;
      return { ...plain };
    },
  });

  const app = express();
  app.use(express.json());
  app.use("/api/documents", documentRoutes);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    User.findById = originalUserFindById;
    Folder.findOne = originalFolderFindOne;
    Folder.find = originalFolderFind;
    Document.create = originalDocumentCreate;
    Document.countDocuments = originalDocumentCount;
    Document.findOne = originalDocumentFindOne;
    Document.findById = originalDocumentFindById;
    await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  });

  const base = `http://127.0.0.1:${server.address().port}/api/documents`;
  const authHeaders = { Authorization: `Bearer ${signToken(user)}` };
  const form = new FormData();
  form.set("title", "Aadhaar Card");
  form.set("docType", "Aadhaar Card");
  form.set("folderId", folderId);
  form.set("fullName", "SAYED MOHD UZER MOHD YUSUF");
  form.set("careOf", "Sayed Mohd Yousuf");
  form.set("address", "302/4 Sultanabad, Hyderabad");
  form.set("ocrText", "C/O: Sayed Mohd Yousuf\\n302/4 Sultanabad, Hyderabad");
  const created = await fetch(base, {
    method: "POST",
    headers: authHeaders,
    body: form,
  });
  assert.equal(created.status, 201);
  assert.equal(savedDocument.extractedFields.careOf, "Sayed Mohd Yousuf");

  const edited = await fetch(`${base}/${documentId}/confirm`, {
    method: "PATCH",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({
      extractedFields: {
        careOf: "Sayed M. Yousuf",
        address: "302/4 Sultanabad, Hyderabad",
      },
    }),
  });
  assert.equal(edited.status, 200);
  assert.equal(savedDocument.extractedFields.careOf, "Sayed M. Yousuf");

  const reopened = await fetch(`${base}/${documentId}`, { headers: authHeaders });
  assert.equal(reopened.status, 200);
  const reopenedDoc = (await reopened.json()).document;
  assert.equal(reopenedDoc.extractedFields.careOf, "Sayed M. Yousuf");
  assert.equal(reopenedDoc.extractedFields.address, "302/4 Sultanabad, Hyderabad");
  assert.match(reopenedDoc.ocrText, /C\/O/);
  assert.ok(Document.schema.path("extractedFields.careOf"));
});

test("document metadata, previews, and AI endpoint require normal portal authentication", async (t) => {
  const app = express();
  app.use(express.json());
  app.use("/api/documents", documentRoutes);
  app.use("/api/assistant", assistantRoutes);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));

  const base = `http://127.0.0.1:${server.address().port}`;
  const unauthenticatedRequests = [
    ["GET", "/api/documents"],
    ["GET", "/api/documents/507f1f77bcf86cd799439011"],
    ["POST", "/api/documents/ocr", { rawText: "Aadhaar expiry details" }],
    ["POST", "/api/assistant/ask", { question: "Show my Aadhaar card" }],
  ];
  for (const [method, path, body] of unauthenticatedRequests) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, 401, `${method} ${path} must reject unauthenticated access`);
  }
});

test("assistant folder grants require a valid AI session and remain scoped to an owned protected folder", async (t) => {
  const userId = "65f000000000000000000101";
  const folderId = "65f000000000000000000102";
  const otherFolderId = "65f000000000000000000103";
  const user = {
    _id: userId,
    email: "assistant-grant-test@example.test",
    securityPasswordSetAt: new Date(),
    securityPasswordVersion: 3,
    tokenVersion: 0,
    activeAiSession: null,
  };
  const ai = signAiAccessToken(user, 300);
  user.activeAiSession = {
    jti: ai.jti,
    expiresAt: new Date(ai.expiresAt),
    durationSeconds: ai.ttlSeconds,
  };
  const originalFindUser = User.findById;
  const originalFindFolder = Folder.findOne;
  User.findById = async (id) => String(id) === userId ? user : null;
  Folder.findOne = async ({ _id, userId: ownerId }) => {
    if (String(ownerId) !== userId || String(_id) !== folderId) return null;
    return { _id: folderId, userId, isProtected: true };
  };

  const app = express();
  app.use(express.json());
  app.use("/api/folders", folderRoutes);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    User.findById = originalFindUser;
    Folder.findOne = originalFindFolder;
    await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  });

  const base = `http://127.0.0.1:${server.address().port}/api/folders`;
  const headers = { Authorization: `Bearer ${signToken(user)}` };
  const noAiSession = await fetch(`${base}/${folderId}/assistant-unlock`, {
    method: "POST",
    headers,
  });
  assert.equal(noAiSession.status, 403);
  assert.equal((await noAiSession.json()).code, "SECURITY_VERIFICATION_REQUIRED");

  const noFolderGrant = await fetch(`${base}/${folderId}/assistant-unlock`, {
    method: "POST",
    headers: { ...headers, "X-Security-Token": ai.token, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(noFolderGrant.status, 403);
  assert.equal((await noFolderGrant.json()).code, "FOLDER_GRANT_REQUIRED");

  const unownedFolder = await fetch(`${base}/${otherFolderId}/assistant-unlock`, {
    method: "POST",
    headers: { ...headers, "X-Security-Token": ai.token, "Content-Type": "application/json" },
    body: JSON.stringify({
      grantToken: signAssistantFolderGrant(user, otherFolderId, ai.jti),
    }),
  });
  assert.equal(unownedFolder.status, 404);

  const granted = await fetch(`${base}/${folderId}/assistant-unlock`, {
    method: "POST",
    headers: { ...headers, "X-Security-Token": ai.token, "Content-Type": "application/json" },
    body: JSON.stringify({
      grantToken: signAssistantFolderGrant(user, folderId, ai.jti),
    }),
  });
  assert.equal(granted.status, 200);
  const result = await granted.json();
  assert.equal(result.folderId, folderId);
  assert.equal(verifyFolderUnlockToken(result.folderToken, user), folderId);
  assert.equal(verifyFolderUnlockToken(result.folderToken, user, otherFolderId), null);
  assert.equal(
    verifyAssistantFolderGrant(
      signAssistantFolderGrant(user, folderId, ai.jti),
      user,
      folderId,
      "another-ai-session"
    ),
    false
  );
});
