import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  classifyAssistantQuestion,
  generateDocumentIntelligenceResponse,
} from "../services/documentIntelligence.js";
import { signAiAccessToken, signFolderUnlockToken } from "../services/securityService.js";
import { User } from "../models/User.js";
import { Document } from "../models/Document.js";
import { Folder } from "../models/Folder.js";
import { RenewalGuide } from "../models/RenewalGuide.js";
import assistantRoutes from "../routes/assistant.js";
import { signToken } from "../middleware/auth.js";

test("account document count questions and contextual count follow-ups require private access", () => {
  const privateQuestions = [
    "How many documents do I have?",
    "How many documents have I uploaded?",
    "How many documents are stored in my account?",
    "Count all my documents.",
    "Mere kitne documents hain?",
    "Kitne documents store kiye hain?",
    "Mere kitne documents upload hue hain?",
    "मेरे कितने दस्तावेज़ हैं?",
    "मैंने कितने दस्तावेज़ अपलोड किए हैं?",
    "माझे किती दस्तऐवज साठवले आहेत?",
    "मी किती कागदपत्रे अपलोड केली आहेत?",
    "And how many are in my folders?",
    "How many documents have expired?",
    "Show me all my document names.",
  ];

  for (const question of privateQuestions) {
    const result = classifyAssistantQuestion(question);
    assert.equal(result.requiresDocumentAccess, true, question);
    assert.ok(
      ["personal_document_info", "personalized_document_assistance"].includes(result.intent),
      `${question}: ${result.intent}`
    );
    if (/have expired/i.test(question)) {
      assert.equal(result.subIntent, "expired_document_count", question);
    } else if (!/document names/i.test(question)) {
      assert.equal(result.subIntent, "document_count", question);
    }
  }

  const firstQuestion = "Mere kitne documents hain?";
  const followUp = classifyAssistantQuestion("Kitne store kiye ho!", [
    { role: "user", content: firstQuestion },
    { role: "assistant", content: "Please verify your Security Password." },
  ]);
  assert.equal(followUp.intent, "personal_document_info");
  assert.equal(followUp.requiresDocumentAccess, true);
  assert.equal(followUp.subIntent, "document_count");
  assert.equal(followUp.resolvedFollowUpTopic, firstQuestion);

  const contextOnly = classifyAssistantQuestion("Kitne store kiye ho!");
  assert.equal(contextOnly.intent, "clarification");
  assert.equal(contextOnly.requiresDocumentAccess, false);

  const publicRequirement = classifyAssistantQuestion("How many documents are required for a passport?");
  assert.equal(publicRequirement.requiresDocumentAccess, false);

  const listNames = classifyAssistantQuestion("Show me all my document names.");
  assert.equal(listNames.intent, "personal_document_info");
  assert.equal(listNames.requiresDocumentAccess, true);
  assert.equal(listNames.subIntent, "document_list");

  const listFollowUp = classifyAssistantQuestion("Kon konse?", [
    { role: "user", content: "Mere account mein kitne documents hain?" },
    { role: "assistant", content: "You have 2 active documents." },
  ]);
  assert.equal(listFollowUp.intent, "personal_document_info");
  assert.equal(listFollowUp.requiresDocumentAccess, true);
  assert.equal(listFollowUp.subIntent, "document_list");

  for (const question of ["कौन-कौन से?", "कोणते?", "कुठले?"]) {
    const localizedList = classifyAssistantQuestion(question, [
      { role: "user", content: "Mere account mein kitne documents hain?" },
      { role: "assistant", content: "You have 2 active documents." },
    ]);
    assert.equal(localizedList.requiresDocumentAccess, true, question);
    assert.equal(localizedList.subIntent, "document_list", question);
  }

  const expiredCountFollowUp = classifyAssistantQuestion("Aur kitne expired hain?", [
    { role: "user", content: "Mere account mein kitne documents hain?" },
    { role: "assistant", content: "You have 2 active documents." },
  ]);
  assert.equal(expiredCountFollowUp.requiresDocumentAccess, true);
  assert.equal(expiredCountFollowUp.subIntent, "expired_document_count");
  for (const question of ["और कितने expired हैं?", "आणि किती संपले?"]) {
    const localizedExpiredCount = classifyAssistantQuestion(question, [
      { role: "user", content: "Mere account mein kitne documents hain?" },
    ]);
    assert.equal(localizedExpiredCount.requiresDocumentAccess, true, question);
    assert.equal(localizedExpiredCount.subIntent, "expired_document_count", question);
  }

  const expiredListFollowUp = classifyAssistantQuestion("But which one is expired?", [
    { role: "user", content: "Show me all my document names." },
    { role: "assistant", content: "Aadhaar Card; Passport." },
  ]);
  assert.equal(expiredListFollowUp.requiresDocumentAccess, true);
  assert.equal(expiredListFollowUp.subIntent, "expired_document_list");

  const expiryFollowUp = classifyAssistantQuestion("Uska expiry kab hai?", [
    { role: "user", content: "Show me all my document names." },
    { role: "assistant", content: "Aadhaar Card; Passport." },
  ]);
  assert.equal(expiryFollowUp.requiresDocumentAccess, true);
  assert.equal(expiryFollowUp.subIntent, "expiry_check");
  assert.ok(expiryFollowUp.resolvedFollowUpTopic);
});

test("count response uses active records only and never includes document metadata", async () => {
  const today = new Date();
  const dateString = (offset) => {
    const date = new Date(today);
    date.setDate(date.getDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  const docs = [
    { _id: "507f1f77bcf86cd799439011", title: "Secret Aadhaar (ID: 507f1f77bcf86cd799439011)", status: "active", expiryDate: dateString(-4), extractedFields: { documentNumber: "123456789012" } },
    { _id: "b", title: "Private Passport", status: "active", expiryDate: dateString(30), extractedFields: { fullName: "Example Person" } },
    { _id: "c", title: "Warranty Record", status: "active", expiryDate: null },
    { _id: "d", title: "Archived Policy", status: "archived", expiryDate: dateString(-100) },
  ];

  const total = await generateDocumentIntelligenceResponse({ question: "How many documents do I have?", documents: docs });
  assert.match(total.answer, /3 active documents/);
  assert.doesNotMatch(total.answer, /Secret Aadhaar|Private Passport|Warranty Record|123456789012|Example Person/);
  assert.deepEqual(total.sources, []);

  const expired = await generateDocumentIntelligenceResponse({ question: "How many documents have expired?", documents: docs });
  assert.match(expired.answer, /1 of your active documents have expired/);
  assert.match(expired.answer, /Expiry dates are unavailable for 1 active document/);
  assert.doesNotMatch(expired.answer, /Secret Aadhaar|Private Passport|123456789012|Example Person/);
  assert.deepEqual(expired.sources, []);

  const names = await generateDocumentIntelligenceResponse({ question: "Show me all my document names.", documents: docs });
  assert.match(names.answer, /Secret Aadhaar/);
  assert.match(names.answer, /Private Passport/);
  assert.match(names.answer, /Warranty Record.*Expiry Date Unavailable/);
  assert.doesNotMatch(names.answer, /507f1f77bcf86cd799439011/);
  assert.match(names.answer, /Expired on/);
  assert.match(names.answer, /Active until/);
  assert.doesNotMatch(names.answer, /Archived Policy|123456789012|Example Person/);
  assert.deepEqual(names.sources, []);

  const countContext = [
    { role: "user", content: "Mere account mein kitne documents hain?" },
    { role: "assistant", content: total.answer },
  ];
  const whichDocuments = await generateDocumentIntelligenceResponse({
    question: "Kon konse?",
    documents: docs,
    history: countContext,
  });
  assert.match(whichDocuments.answer, /Secret Aadhaar/);
  assert.match(whichDocuments.answer, /Private Passport/);
  assert.match(whichDocuments.answer, /Warranty Record/);

  const expiredCountFollowUp = await generateDocumentIntelligenceResponse({
    question: "Aur kitne expired hain?",
    documents: docs,
    history: countContext,
  });
  assert.match(expiredCountFollowUp.answer, /1 of your active documents have expired/);

  const expiredFollowUp = await generateDocumentIntelligenceResponse({
    question: "But which one is expired?",
    documents: docs,
    history: [
      { role: "user", content: "Show me all my document names." },
      { role: "assistant", content: names.answer },
    ],
  });
  assert.match(expiredFollowUp.answer, /Secret Aadhaar.*Expired/);
  assert.match(expiredFollowUp.answer, /Private Passport.*Active/);
  assert.match(expiredFollowUp.answer, /Expiry Date Unavailable/);
  assert.doesNotMatch(expiredFollowUp.answer, /Archived Policy/);

  const expiryFollowUp = await generateDocumentIntelligenceResponse({
    question: "Uska expiry kab hai?",
    documents: docs,
    history: [
      { role: "user", content: "Show me all my document names." },
      { role: "assistant", content: names.answer },
    ],
  });
  assert.match(expiryFollowUp.answer, /Secret Aadhaar.*expires on/);
  assert.match(expiryFollowUp.answer, /Private Passport.*expires on/);
});

test("assistant count endpoint revalidates AI and folder authorization before reporting the count", async (t) => {
  const userId = "65f000000000000000000501";
  const openFolderId = "65f000000000000000000502";
  const lockedFolderId = "65f000000000000000000503";
  const user = {
    _id: userId,
    email: "document-count-test@example.test",
    tokenVersion: 0,
    securityPasswordSetAt: new Date(),
    securityPasswordVersion: 2,
    activeAiSession: null,
  };
  const docs = [
    { _id: "d1", userId, folderId: openFolderId, title: "Personal Aadhaar", status: "active", extractedFields: { documentNumber: "999900001111" } },
    { _id: "d2", userId, folderId: lockedFolderId, title: "Locked Passport", status: "active", extractedFields: { documentNumber: "P1234567" } },
    { _id: "d3", userId, folderId: openFolderId, title: "Archived Insurance", status: "archived" },
  ];

  const originalUserFindById = User.findById;
  const originalDocumentFind = Document.find;
  const originalFolderFind = Folder.find;
  const originalRenewalGuideFind = RenewalGuide.find;
  let documentQueryCount = 0;
  User.findById = async (id) => String(id) === userId ? user : null;
  Document.find = () => {
    documentQueryCount += 1;
    return { lean: async () => docs };
  };
  Folder.find = () => ({
    select() { return this; },
    lean: async () => [
      { _id: openFolderId, name: "Personal", isProtected: false },
      { _id: lockedFolderId, name: "Identity", isProtected: true },
    ],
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
  const loginToken = signToken(user);
  const question = "How many documents do I have?";

  const noAiToken = await fetch(base, {
    method: "POST",
    headers: { Authorization: `Bearer ${loginToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ question }),
  });
  assert.equal(noAiToken.status, 403);
  assert.equal((await noAiToken.json()).code, "SECURITY_VERIFICATION_REQUIRED");
  assert.equal(documentQueryCount, 0, "documents must not be read before AI authorization");

  user.activeAiSession.expiresAt = new Date(Date.now() - 1000);
  const expiredAiToken = await fetch(base, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${loginToken}`,
      "X-Security-Token": ai.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      question: "Kon konse?",
      history: [
        { role: "user", content: "Mere account mein kitne documents hain?" },
        { role: "assistant", content: "You have 2 active documents." },
      ],
    }),
  });
  assert.equal(expiredAiToken.status, 403);
  assert.equal((await expiredAiToken.json()).code, "SECURITY_VERIFICATION_REQUIRED");
  assert.equal(documentQueryCount, 0, "expired AI authorization cannot expose a follow-up result");
  user.activeAiSession.expiresAt = new Date(ai.expiresAt);

  const noFolderToken = await fetch(base, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${loginToken}`,
      "X-Security-Token": ai.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ question }),
  });
  assert.equal(noFolderToken.status, 200);
  const pending = await noFolderToken.json();
  assert.equal(pending.lockedFolders.length, 1);
  assert.doesNotMatch(pending.answer, /\b2\b|Personal Aadhaar|Locked Passport/);
  assert.equal(documentQueryCount, 0, "locked document records must not be read before folder authorization");

  const folderToken = signFolderUnlockToken(user, lockedFolderId).token;
  const authorized = await fetch(base, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${loginToken}`,
      "X-Security-Token": ai.token,
      "X-Folder-Tokens": folderToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ question }),
  });
  assert.equal(authorized.status, 200);
  const result = await authorized.json();
  assert.match(result.answer, /2 active documents/);
  assert.doesNotMatch(result.answer, /Personal Aadhaar|Locked Passport|999900001111|P1234567/);
  assert.deepEqual(result.sources, []);

  const listFollowUp = await fetch(base, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${loginToken}`,
      "X-Security-Token": ai.token,
      "X-Folder-Tokens": folderToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      question: "Kon konse?",
      history: [
        { role: "user", content: question },
        { role: "assistant", content: result.answer },
      ],
    }),
  });
  assert.equal(listFollowUp.status, 200);
  const listed = await listFollowUp.json();
  assert.match(listed.answer, /Personal Aadhaar/);
  assert.match(listed.answer, /Locked Passport/);
  assert.doesNotMatch(listed.answer, /999900001111|P1234567|65f00000000000000000050[23]/);
});
