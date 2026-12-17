import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyAssistantQuestion,
  classifyIntentSemantically,
  generateNonProtectedResponse,
} from "../services/documentIntelligence.js";

const publicComparisons = [
  "What is the difference between a PAN card and an Aadhaar card?",
  "PAN card vs Aadhaar card.",
  "Compare a passport and voter ID.",
  "What is the difference between a birth certificate and a school leaving certificate?",
  "PAN aur Aadhaar mein kya difference hai?",
];

test("document-type comparisons classify as public knowledge without document access", () => {
  for (const question of publicComparisons) {
    const result = classifyAssistantQuestion(question);
    assert.equal(result.intent, "document_knowledge", question);
    assert.equal(result.requiresDocumentAccess, false, question);
    assert.equal(result.subIntent, "general_comparison", question);
  }
});

test("comparisons of the user's records and extracted personal fields remain protected", () => {
  for (const question of [
    "Compare my uploaded PAN card and Aadhaar card.",
    "Is my name the same on both documents?",
    "Which of my uploaded documents has an incorrect date of birth?",
    "Check whether my uploaded documents contain matching addresses.",
  ]) {
    const result = classifyAssistantQuestion(question);
    assert.equal(result.requiresDocumentAccess, true, question);
    assert.ok(["personal_document_info", "personalized_document_assistance"].includes(result.intent), question);
  }
});

test("a follow-up to a personal comparison stays protected and inherits its topic", () => {
  const result = classifyAssistantQuestion("What about the names?", [
    { role: "user", content: "Compare my uploaded PAN card and Aadhaar card." },
    { role: "assistant", content: "I can check the saved names after authorization." },
  ]);
  assert.equal(result.requiresDocumentAccess, true);
  assert.equal(result.intent, "personalized_document_assistance");
  assert.equal(result.subIntent, "comparison");
  assert.equal(result.documentCategory, "pan");
});

test("semantic public comparison operation does not trigger protected routing", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousXai = process.env.XAI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "public-comparison-test-key";
  delete process.env.XAI_API_KEY;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    const content = requests.length === 1
      ? JSON.stringify({
          intent: "document_knowledge",
          dataScope: "public",
          operation: "general_comparison",
          documentCategory: "pan",
          field: null,
          isFollowUp: false,
          contextTurn: null,
          confidence: 0.96,
          responseLanguage: "en",
        })
      : "## PAN and Aadhaar\n\nPAN is issued by the Income Tax Department for tax and specified financial uses. Aadhaar is issued by UIDAI as an identity number. They serve different purposes.";
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content } }] }) };
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
    if (previousXai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousXai;
  });

  const question = publicComparisons[0];
  const classification = await classifyIntentSemantically(question);
  assert.equal(classification.intent, "document_knowledge");
  assert.equal(classification.subIntent, "general_comparison");
  assert.equal(classification.requiresDocumentAccess, false);
  const response = await generateNonProtectedResponse({ question, classification });
  assert.equal(response.requiresDocumentAccess, false);
  assert.match(response.answer, /issued by UIDAI/);
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages.at(-1).content, /PUBLIC DOCUMENT KNOWLEDGE/);
});

test("personal semantic comparison continues to request backend authorization", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "personal-comparison-test-key";
  const content = JSON.stringify({
      intent: "personalized_document_assistance",
      dataScope: "personal",
      operation: "comparison",
      documentCategory: "aadhaar",
      field: "fullName",
      isFollowUp: false,
      contextTurn: null,
      confidence: 0.98,
      responseLanguage: "en",
  });
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ choices: [{ finish_reason: "stop", message: { content } }] }),
  });
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
  });
  const result = await classifyIntentSemantically("Compare my uploaded PAN card and Aadhaar card.");
  assert.equal(result.intent, "personalized_document_assistance");
  assert.equal(result.requiresDocumentAccess, true);
  assert.equal(result.subIntent, "comparison");
});
