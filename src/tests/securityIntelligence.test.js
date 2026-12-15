import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import {
  hashSecuritySecret,
  verifySecuritySecret,
  matchesLoginPassword,
  normalizeSessionDurationSeconds,
  signAiAccessToken,
  verifyAiAccessToken,
  signFolderUnlockToken,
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
  answerNonProtectedIntent,
  retrieveRelevantDocuments,
  generateDocumentIntelligenceResponse,
} from "../services/documentIntelligence.js";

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
  assert.equal(genRenewClass.intent, "general_renewal_guide");
  const genRenewRes = answerNonProtectedIntent("How do I renew a driving licence?", genRenewClass);
  assert.match(genRenewRes.answer, /Parivahan Sewa/);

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
