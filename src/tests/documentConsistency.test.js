import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  analyzeUserDocuments,
  classifyAssistantQuestion,
  classifyIntentSemantically,
  generateDocumentIntelligenceResponse,
  generateNonProtectedResponse,
  retrieveRelevantDocuments,
} from "../services/documentIntelligence.js";
import { User } from "../models/User.js";
import { Document } from "../models/Document.js";
import assistantRoutes from "../routes/assistant.js";
import { signToken } from "../middleware/auth.js";

const personalConsistencyQuestions = [
  "My name is different on my PAN and Aadhaar. Will it cause a problem?",
  "One document has my middle name and another doesn't.",
  "My DOB is different across two certificates.",
  "My father's name is spelled differently.",
  "Check whether my saved documents have consistent addresses.",
  "Mere Aadhaar aur PAN par naam alag hai, kya karu?",
];

test("natural inconsistency questions distinguish supplied-value advice from saved-record analysis", () => {
  const naturalDescription = classifyAssistantQuestion(
    "In one document my name is Sayed Uzer and in another it is Sayed Mohd Uzer. Will it be difficult?"
  );
  assert.equal(naturalDescription.intent, "user_provided_consistency");
  assert.equal(naturalDescription.requiresDocumentAccess, false);
  assert.deepEqual(naturalDescription.userProvidedValues, ["Sayed Uzer", "Sayed Mohd Uzer"]);

  for (const question of [personalConsistencyQuestions[1], personalConsistencyQuestions[2], personalConsistencyQuestions[3]]) {
    const result = classifyAssistantQuestion(question);
    assert.equal(result.requiresDocumentAccess, true, question);
    assert.ok(["personalized_document_assistance", "personal_document_info"].includes(result.intent), question);
    assert.equal(result.subIntent, "comparison", question);
  }

  for (const question of [personalConsistencyQuestions[0], personalConsistencyQuestions[5]]) {
    const result = classifyAssistantQuestion(question);
    assert.equal(result.intent, "user_provided_consistency", question);
    assert.equal(result.requiresDocumentAccess, false, question);
  }

  const savedRecords = classifyAssistantQuestion(personalConsistencyQuestions[4]);
  assert.equal(savedRecords.requiresDocumentAccess, true);
  assert.equal(savedRecords.subIntent, "comparison");
});

test("questions based only on user-provided name values stay public and preserve the values verbatim", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "user-provided-values-test-key";
  let llmCalls = 0;
  globalThis.fetch = async () => { llmCalls += 1; throw new Error("Should not call the LLM for exact user-provided values"); };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
  });

  const question = "My name is Uzer Sayed on one document and Mohd Uzer Sayed on another. What problems can happen?";
  const classification = await classifyIntentSemantically(question, [
    { role: "assistant", content: "An unrelated example mentioned Sayed Mohd Uzer Mohd Yusuf." },
  ]);
  assert.equal(classification.intent, "user_provided_consistency");
  assert.equal(classification.requiresDocumentAccess, false);
  assert.deepEqual(classification.userProvidedValues, ["Uzer Sayed", "Mohd Uzer Sayed"]);

  const result = await generateNonProtectedResponse({
    question,
    classification,
    history: [{ role: "assistant", content: "An unrelated example mentioned Sayed Mohd Uzer Mohd Yusuf." }],
  });
  assert.match(result.answer, /Document 1: Uzer Sayed/);
  assert.match(result.answer, /Document 2: Mohd Uzer Sayed/);
  assert.match(result.answer, /Document 2 includes the additional name component Mohd/);
  assert.doesNotMatch(result.answer, /Sayed Mohd Uzer Mohd Yusuf/);
  assert.equal(llmCalls, 0);
});

test("initial and value-only name examples are public, while saved-document checks remain protected", () => {
  const initials = classifyAssistantQuestion("One document says Rahul Sharma and another says R. Sharma. Is that a problem?");
  assert.equal(initials.intent, "user_provided_consistency");
  assert.equal(initials.requiresDocumentAccess, false);
  assert.deepEqual(initials.userProvidedValues, ["Rahul Sharma", "R. Sharma"]);

  const general = classifyAssistantQuestion("What does a name mismatch mean?");
  assert.equal(general.intent, "document_knowledge");
  assert.equal(general.requiresDocumentAccess, false);

  const saved = classifyAssistantQuestion("Which of my saved documents has the incorrect name?");
  assert.equal(saved.requiresDocumentAccess, true);
  assert.equal(saved.subIntent, "potential_issues");
});

test("consistent field analysis classifies omitted middle names and compares stored records", async () => {
  const documents = [
    {
      _id: "65f000000000000000000701",
      title: "Aadhaar Card",
      docType: "Aadhaar Card",
      status: "active",
      confirmed: true,
      expiryDate: null,
      extractedFields: {
        fullName: "Sayed Uzer",
        dateOfBirth: "1994-04-12",
        address: "C/O Sayed Mohd Yousuf, 302/4 Sultanabad",
        careOf: "Sayed Mohd Yousuf",
      },
    },
    {
      _id: "65f000000000000000000702",
      title: "PAN Card",
      docType: "PAN Card",
      status: "active",
      confirmed: true,
      expiryDate: "2032-05-01",
      extractedFields: {
        fullName: "Sayed Mohd Uzer",
        dateOfBirth: "1994-04-12",
        address: "302/4 Sultanabad",
        careOf: "Sayed Mohd Yousuf",
      },
    },
  ];
  const question = "Compare my saved document names.";
  const classification = classifyAssistantQuestion(question);
  const scoped = retrieveRelevantDocuments(question, documents, [], [], classification);
  assert.deepEqual(scoped.map((doc) => doc.title), ["Aadhaar Card", "PAN Card"]);

  const analysis = analyzeUserDocuments(scoped);
  const nameDifference = analysis.inconsistencies.find((item) => item.fieldKey === "fullName");
  assert.equal(nameDifference.classification, "missing_or_additional_middle_name");
  assert.equal(nameDifference.entries.length, 2);

  const result = await generateDocumentIntelligenceResponse({
    question,
    documents: scoped,
    intentResolution: classification,
  });
  assert.match(result.answer, /Sayed Uzer/);
  assert.match(result.answer, /Sayed Mohd Uzer/);
  assert.match(result.answer, /middle name is present in one version and omitted in another/i);
  assert.doesNotMatch(result.answer, /generic application requirements/i);
  assert.doesNotMatch(result.answer, /65f00000000000000000070[12]/);
});

test("Care Of and parent name variations are analyzed separately from holder name", () => {
  const analysis = analyzeUserDocuments([
    {
      _id: "doc-a",
      title: "Aadhaar Card",
      docType: "Aadhaar Card",
      status: "active",
      extractedFields: { fullName: "Asha Devi", careOf: "Ramesh Kumar", address: "12 Main Road" },
    },
    {
      _id: "doc-b",
      title: "Voter ID",
      docType: "Voter ID",
      status: "active",
      extractedFields: { fullName: "Asha Devi", careOf: "Ramesh Kumer", address: "12 Main Road" },
    },
  ]);
  const careOfDifference = analysis.inconsistencies.find((item) => item.fieldKey === "careOf");
  assert.ok(careOfDifference);
  assert.equal(careOfDifference.entries.length, 2);
  assert.equal(analysis.inconsistencies.some((item) => item.fieldKey === "fullName"), false);
});

test("semantic intent prompt treats requests to inspect saved consistency as protected analysis", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousXai = process.env.XAI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "consistency-test-key";
  delete process.env.XAI_API_KEY;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages[0].content;
    assert.match(prompt, /even when the user does not say "compare"/);
    return {
      ok: true,
      json: async () => ({
        choices: [{
          finish_reason: "stop",
          message: { content: JSON.stringify({
            intent: "personalized_document_assistance",
            dataScope: "personal",
            operation: "comparison",
            documentCategory: null,
            field: "fullName",
            isFollowUp: false,
            contextTurn: null,
            confidence: 0.96,
            responseLanguage: "en",
          }) },
        }],
      }),
    };
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
    if (previousXai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousXai;
  });

  const result = await classifyIntentSemantically(
    "Check whether the names in my saved documents differ."
  );
  assert.equal(result.intent, "personalized_document_assistance");
  assert.equal(result.requiresDocumentAccess, true);
  assert.equal(result.subIntent, "comparison");
});

test("the assistant rejects consistency retrieval before AI authorization succeeds", async (t) => {
  const userId = "65f000000000000000000703";
  const user = {
    _id: userId,
    email: "consistency-auth-test@example.test",
    tokenVersion: 0,
    securityPasswordSetAt: new Date(),
    securityPasswordVersion: 1,
    activeAiSession: null,
  };
  const originalUserFindById = User.findById;
  const originalDocumentFind = Document.find;
  let documentQueryCount = 0;
  User.findById = async (id) => String(id) === userId ? user : null;
  Document.find = () => {
    documentQueryCount += 1;
    return { lean: async () => [] };
  };

  const app = express();
  app.use(express.json());
  app.use("/api/assistant", assistantRoutes);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    User.findById = originalUserFindById;
    Document.find = originalDocumentFind;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/assistant/ask`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${signToken(user)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ question: "Compare my saved Aadhaar and PAN names." }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "SECURITY_VERIFICATION_REQUIRED");
  assert.equal(documentQueryCount, 0);
});

test("provided name pairs are answered without AI authorization or vault retrieval", async (t) => {
  const userId = "65f000000000000000000704";
  const user = {
    _id: userId,
    email: "provided-values-test@example.test",
    tokenVersion: 0,
    preferences: { language: "en" },
  };
  const originalUserFindById = User.findById;
  const originalDocumentFind = Document.find;
  let documentQueryCount = 0;
  User.findById = async (id) => String(id) === userId ? user : null;
  Document.find = () => {
    documentQueryCount += 1;
    return { lean: async () => [] };
  };

  const app = express();
  app.use(express.json());
  app.use("/api/assistant", assistantRoutes);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    User.findById = originalUserFindById;
    Document.find = originalDocumentFind;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/assistant/ask`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${signToken(user)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      question: "My name is Uzer Sayed on one document and Mohd Uzer Sayed on another. What problems can happen?",
      history: [{ role: "assistant", content: "An unrelated name was Sayed Mohd Uzer Mohd Yusuf." }],
    }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.requiresDocumentAccess, false);
  assert.match(result.answer, /Uzer Sayed/);
  assert.match(result.answer, /Mohd Uzer Sayed/);
  assert.doesNotMatch(result.answer, /Sayed Mohd Uzer Mohd Yusuf/);
  assert.equal(documentQueryCount, 0);
});
