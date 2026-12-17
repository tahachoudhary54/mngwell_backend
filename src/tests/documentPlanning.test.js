import test from "node:test";
import assert from "node:assert/strict";
import {
  answerNonProtectedIntent,
  classifyAssistantQuestion,
  classifyIntentSemantically,
  generateNonProtectedResponse,
} from "../services/documentIntelligence.js";

test("broad future-document requests route to public document planning", () => {
  for (const question of [
    "I only have an Aadhaar card. Which documents should I get for my future?",
    "Which documents should I get for my career?",
    "What documents should every Indian keep?",
    "What documents should I prepare before getting a job?",
    "Which documents should I prioritize first?",
  ]) {
    const result = classifyAssistantQuestion(question);
    assert.equal(result.intent, "general_document_planning", question);
    assert.equal(result.requiresDocumentAccess, false, question);
    assert.equal(result.subIntent, "document_planning", question);
  }
});

test("planning fallback treats Aadhaar as already held and recommends prioritized options", () => {
  const question = "I only have an Aadhaar card. Which documents should I get for my future?";
  const classification = classifyAssistantQuestion(question);
  const response = answerNonProtectedIntent(question, classification);
  assert.equal(response.requiresDocumentAccess, false);
  assert.match(response.answer, /Since you already have Aadhaar/);
  assert.match(response.answer, /PAN Card/);
  assert.match(response.answer, /Education and skill records/);
  assert.match(response.answer, /Situation-dependent/);
  assert.match(response.answer, /Suggested order/);
  assert.doesNotMatch(response.answer, /Aadhaar Enrolment — General Requirements/);
});

test("specific Aadhaar application and address-update requests retain task-specific guidance", () => {
  const enrolmentQuestion = "What documents are required for Aadhaar enrolment?";
  const enrolmentClass = classifyAssistantQuestion(enrolmentQuestion);
  assert.equal(enrolmentClass.intent, "general_procedural_guidance");
  assert.equal(enrolmentClass.requiresDocumentAccess, false);
  assert.match(answerNonProtectedIntent(enrolmentQuestion, enrolmentClass).answer, /Aadhaar Enrolment — General Requirements/);

  const updateQuestion = "How do I update my Aadhaar address?";
  const updateClass = classifyAssistantQuestion(updateQuestion);
  assert.equal(updateClass.intent, "general_procedural_guidance");
  assert.equal(updateClass.requiresDocumentAccess, false);
  assert.match(answerNonProtectedIntent(updateQuestion, updateClass).answer, /Aadhaar Card Details Correction \/ Update/);
});

test("specific PAN application requirements do not collapse to generic planning", () => {
  const question = "What documents do I need for a PAN card?";
  const classification = classifyAssistantQuestion(question);
  assert.equal(classification.intent, "general_procedural_guidance");
  assert.equal(classification.requiresDocumentAccess, false);
  assert.match(answerNonProtectedIntent(question, classification).answer, /New PAN Card Application/);
});

test("a public question names the requested document even when only generic guidance is available", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousXai = process.env.XAI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.XAI_API_KEY;
  t.after(() => {
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
    if (previousXai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousXai;
  });

  const question = "mujhe voter id banani hai!";
  const classification = classifyAssistantQuestion(question);
  assert.equal(classification.intent, "general_procedural_guidance");
  assert.equal(classification.requiresDocumentAccess, false);
  assert.equal(classification.documentCategory, "voter_id");

  const response = await generateNonProtectedResponse({ question, classification });
  assert.match(response.answer, /Voter ID \(EPIC\)/);
  assert.equal(response.requiresDocumentAccess, false);
});

test("personal Aadhaar number lookup remains protected", () => {
  const classification = classifyAssistantQuestion("What is my Aadhaar number?");
  assert.equal(classification.intent, "personal_document_info");
  assert.equal(classification.requiresDocumentAccess, true);
});

test("semantic planning overrides keyword-only guide selection without authorizing vault access", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousXai = process.env.XAI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "document-planning-test-key";
  delete process.env.XAI_API_KEY;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(options.body);
    requests.push(payload);
    const content = requests.length === 1
      ? JSON.stringify({
          intent: "general_document_planning",
          dataScope: "public",
          operation: "document_planning",
          documentCategory: "aadhaar",
          field: null,
          isFollowUp: false,
          contextTurn: null,
          confidence: 0.96,
          responseLanguage: "en",
        })
      : "## Priorities\n\n1. Consider PAN for relevant tax and financial tasks.\n2. Keep education records ready for work or study.";
    return {
      ok: true,
      json: async () => ({ choices: [{ finish_reason: "stop", message: { content } }] }),
    };
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
    if (previousXai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousXai;
  });

  const question = "I only have an Aadhaar card. Which documents should I get for my future?";
  const classification = await classifyIntentSemantically(question);
  assert.equal(classification.intent, "general_document_planning");
  assert.equal(classification.subIntent, "document_planning");
  assert.equal(classification.requiresDocumentAccess, false);

  const response = await generateNonProtectedResponse({ question, classification });
  assert.equal(response.requiresDocumentAccess, false);
  assert.match(response.answer, /Priorities/);
  assert.equal(requests.length, 2);
  const answerPrompt = requests[1].messages.at(-1).content;
  assert.match(answerPrompt, /GENERAL DOCUMENT PLANNING/);
  assert.match(answerPrompt, /Treat any stated current holdings \(such as Aadhaar\) as already owned/);
  assert.doesNotMatch(answerPrompt, /Aadhaar Enrolment — General Requirements/);
});

test("semantic planning cannot override a specific Aadhaar procedure request", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "document-planning-specific-test-key";
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        finish_reason: "stop",
        message: { content: JSON.stringify({
          intent: "general_document_planning",
          dataScope: "public",
          operation: "document_planning",
          documentCategory: "aadhaar",
          field: null,
          isFollowUp: false,
          contextTurn: null,
          confidence: 0.9,
          responseLanguage: "en",
        }) },
      }],
    }),
  });
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
  });

  const result = await classifyIntentSemantically("What documents are required for Aadhaar enrolment?");
  assert.equal(result.intent, "general_procedural_guidance");
  assert.equal(result.requiresDocumentAccess, false);
});
