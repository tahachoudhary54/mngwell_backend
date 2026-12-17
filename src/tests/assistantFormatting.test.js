import test from "node:test";
import assert from "node:assert/strict";
import {
  callMngWellLlm,
  MNGWELL_SYSTEM_PROMPT,
  normalizeAssistantAnswer,
  normalizeAssistantResponse,
} from "../services/llmClient.js";
import {
  generateDocumentIntelligenceResponse,
  generateNonProtectedResponse,
} from "../services/documentIntelligence.js";

test("normalizes short answers, paragraphs, headings, and HTML breaks to readable Markdown", () => {
  assert.equal(normalizeAssistantAnswer("Your card is active.<br/>Check the saved date."), "Your card is active.\nCheck the saved date.");
  assert.equal(normalizeAssistantAnswer("<h2>Overview</h2><p>First paragraph.</p><p>Second paragraph.</p>"), "## Overview\n\nFirst paragraph.\n\nSecond paragraph.");
});

test("preserves checklist and numbered procedure structure", () => {
  const checklist = normalizeAssistantAnswer("<ul><li><strong>Required:</strong> Identity proof</li><li>Address proof</li></ul>");
  assert.match(checklist, /- \*\*Required:\*\* Identity proof/);
  assert.match(checklist, /- Address proof/);
  const steps = normalizeAssistantAnswer("<ol><li>Apply online</li><li>Visit the office</li></ol>");
  assert.match(steps, /1\. Apply online[\s\S]*2\. Visit the office/);
});

test("converts HTML tables, preserves Markdown comparison tables and links", () => {
  const htmlTable = normalizeAssistantAnswer("<table><tr><th>Document</th><th>Name</th></tr><tr><td>Aadhaar</td><td>Riya</td></tr></table>");
  assert.match(htmlTable, /\| Document \| Name \|\n\| --- \| --- \|\n\| Aadhaar \| Riya \|/);
  const markdown = normalizeAssistantAnswer("| Document | Status |\n| --- | --- |\n| PAN | Active |");
  assert.match(markdown, /\| PAN \| Active \|/);
  assert.equal(normalizeAssistantAnswer("See [UIDAI](https://uidai.gov.in) for details."), "See [UIDAI](https://uidai.gov.in) for details.");
});

test("repairs escaped table separators and misaligned rows in the API answer", () => {
  const malformed = [
    "\\| Document \\| Name \\|",
    "\\| -------- \\| -------- \\|",
    "\\| Aadhaar \\| Riya \\|",
    "\\| PAN \\| Dev \\| Extra \\|",
  ].join("\n");
  const apiAnswer = normalizeAssistantAnswer(malformed);
  assert.match(apiAnswer, /^\| Document \| Name \|\n\| --- \| --- \|/);
  assert.match(apiAnswer, /\| PAN \| Dev \\| Extra \|/);
  assert.doesNotMatch(apiAnswer, /^\\\|/m);
  assert.equal(JSON.parse(JSON.stringify({ answer: apiAnswer })).answer, apiAnswer);
});

test("normalizes Hinglish text and encoded breaks without joining paragraphs", () => {
  const output = normalizeAssistantAnswer("Aadhaar address update karne ke liye official center check karein.&lt;br /&gt;Documents vary by case.");
  assert.match(output, /official center check karein\.\nDocuments vary/);
  assert.doesNotMatch(output, /<\/?(?:br|p|table|li)\b/i);
  assert.equal(normalizeAssistantAnswer(". Aadhaar\n. Passport"), "- Aadhaar\n- Passport");
});

test("normalizes deterministic personal response output", async () => {
  const result = await generateDocumentIntelligenceResponse({
    question: "How many documents do I have?",
    documents: [{ _id: "doc-1", status: "active" }],
    intentResolution: { subIntent: "document_count" },
  });
  assert.match(result.answer, /1 active document/);
  assert.doesNotMatch(result.answer, /<[^>]+>/);
  assert.equal(normalizeAssistantResponse({ ...result, marker: true }).marker, true);
});

test("normalizes HTML emitted by the LLM response path", async (t) => {
  const oldGroqKey = process.env.GROQ_API_KEY;
  const oldXaiKey = process.env.XAI_API_KEY;
  const oldFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "format-test-key";
  delete process.env.XAI_API_KEY;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: "<h2>Checklist</h2><ul><li>Proof of identity</li><li><b>Check</b> current rules</li></ul>" } }] }),
  });
  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = oldGroqKey;
    if (oldXaiKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = oldXaiKey;
  });
  const result = await generateNonProtectedResponse({
    question: "What documents are generally useful for an application?",
    classification: { intent: "general_procedural_guidance", requiresDocumentAccess: false },
  });
  assert.match(result.answer, /## Checklist/);
  assert.match(result.answer, /- Proof of identity/);
  assert.match(result.answer, /- \*\*Check\*\* current rules/);
  assert.doesNotMatch(result.answer, /<\/?(?:h2|ul|li|b)\b/i);
  // Express JSON serialization/parsing preserves the raw answer; it does not add Markdown escapes.
  assert.equal(JSON.parse(JSON.stringify(result)).answer, result.answer);
});

test("detects token-limited generations and uses a complete fallback", async (t) => {
  const oldGroqKey = process.env.GROQ_API_KEY;
  const oldXaiKey = process.env.XAI_API_KEY;
  const oldFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "format-truncation-test-key";
  delete process.env.XAI_API_KEY;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ choices: [{ finish_reason: "length", message: { content: "Partial answer that stops" } }] }),
  });
  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = oldGroqKey;
    if (oldXaiKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = oldXaiKey;
  });

  const raw = await callMngWellLlm({ messages: [{ role: "user", content: "hello" }], returnMetadata: true });
  assert.equal(raw.finishReason, "length");
  assert.equal(raw.content, "Partial answer that stops");
  const result = await generateNonProtectedResponse({
    question: "What documents are generally useful for an application?",
    classification: { intent: "general_procedural_guidance", requiresDocumentAccess: false },
  });
  assert.doesNotMatch(result.answer, /Partial answer that stops/);
  assert.match(result.answer, /application|requirements|document/i);
});

test("global answer guidance discourages default tables and unsupported requirements", () => {
  assert.match(MNGWELL_SYSTEM_PROMPT, /Do not use a Markdown table by default/);
  assert.match(MNGWELL_SYSTEM_PROMPT, /Do not imply every item is mandatory/);
});
