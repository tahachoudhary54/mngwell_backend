import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { classifyIntentSemantically } from "../services/documentIntelligence.js";
import { User } from "../models/User.js";
import { Document } from "../models/Document.js";
import assistantRoutes from "../routes/assistant.js";
import { signToken } from "../middleware/auth.js";

const semanticRows = [
  {
    match: /how many docuemnts u have storedd/i,
    intent: "personal_document_info",
    dataScope: "personal",
    operation: "document_count",
    category: null,
    language: "en",
  },
  {
    match: /Kon konse\?/i,
    intent: "personal_document_info",
    dataScope: "personal",
    operation: "document_list",
    category: null,
    language: "hinglish",
    followUp: true,
    contextTurn: 0,
  },
  {
    match: /Aur kitne expired hain\?/i,
    intent: "personal_document_info",
    dataScope: "personal",
    operation: "expired_document_count",
    category: null,
    language: "hinglish",
    followUp: true,
    contextTurn: 0,
  },
  {
    match: /Which one is expired\?/i,
    intent: "personal_document_info",
    dataScope: "personal",
    operation: "expired_document_list",
    category: null,
    language: "en",
    followUp: true,
    contextTurn: 0,
  },
  {
    match: /Mera Aadhaar number kya hai\?/i,
    intent: "personal_document_info",
    dataScope: "personal",
    operation: "general_doc_qa",
    category: "aadhaar",
    field: "documentNumber",
    language: "hinglish",
  },
  {
    match: /What documents are required for a PAN card\?/i,
    intent: "general_procedural_guidance",
    dataScope: "public",
    operation: "general_doc_qa",
    category: "pan",
    language: "en",
  },
  {
    match: /mujhe voter id banani hai/i,
    intent: "general_procedural_guidance",
    dataScope: "public",
    operation: "general_doc_qa",
    category: "voter_id",
    language: "hinglish",
  },
  {
    match: /Gazette kya hota hai\?/i,
    intent: "document_knowledge",
    dataScope: "public",
    operation: "general_doc_qa",
    category: "gazette",
    language: "hinglish",
  },
  {
    match: /Tell me a joke/i,
    intent: "off_topic",
    dataScope: "unrelated",
    operation: "general_doc_qa",
    category: null,
    language: "en",
  },
  {
    match: /mujhe konsa document banana chahiye/i,
    intent: "general_document_planning",
    dataScope: "public",
    operation: "document_planning",
    category: null,
    language: "hinglish",
  },
  {
    match: /how do i keep my documents safe/i,
    intent: "mngwell_portal_help",
    dataScope: "public",
    operation: "general_doc_qa",
    category: null,
    language: "en",
  },
  {
    match: /when my aadhaar expiers/i,
    intent: "personal_document_info",
    dataScope: "personal",
    operation: "expiry_check",
    category: "aadhaar",
    language: "en",
  },
  {
    match: /What is my Aadhaar number/i,
    intent: "general_procedural_guidance",
    dataScope: "public",
    operation: "general_doc_qa",
    category: "aadhaar",
    language: "en",
  },
];

function responseFor(question) {
  const row = semanticRows.find((entry) => entry.match.test(question));
  if (!row) throw new Error(`No semantic fixture for: ${question}`);
  return {
    intent: row.intent,
    dataScope: row.dataScope,
    operation: row.operation,
    documentCategory: row.category,
    field: row.field || null,
    isFollowUp: row.followUp || false,
    contextTurn: row.contextTurn ?? null,
    confidence: 0.97,
    responseLanguage: row.language,
  };
}

async function withSemanticProvider(t, run) {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousXai = process.env.XAI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "semantic-test-key";
  delete process.env.XAI_API_KEY;
  globalThis.fetch = async (url, options) => {
    if (String(url).includes("api.groq.com")) {
      const request = JSON.parse(options.body);
      const userMessage = request.messages.at(-1)?.content || "";
      const current = userMessage.split("Current message:\n").at(-1);
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(responseFor(current)) } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return previousFetch(url, options);
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
    if (previousXai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousXai;
  });
  await run();
}

test("semantic intent stage understands typos, multilingual follow-ups, public guidance, and off-topic requests", async (t) => {
  await withSemanticProvider(t, async () => {
    const scenarios = [
      ["how many docuemnts u have storedd!", [], "personal_document_info", "document_count", true],
      ["Kon konse?", [{ role: "user", content: "How many documents are stored?" }], "personal_document_info", "document_list", true],
      ["Aur kitne expired hain?", [{ role: "user", content: "How many documents are stored?" }], "personal_document_info", "expired_document_count", true],
      ["Which one is expired?", [{ role: "user", content: "How many documents are stored?" }], "personal_document_info", "expired_document_list", true],
      ["Mera Aadhaar number kya hai?", [], "personal_document_info", "general_doc_qa", true],
      ["What documents are required for a PAN card?", [], "general_procedural_guidance", "general_doc_qa", false],
      ["mujhe voter id banani hai!", [], "general_procedural_guidance", "general_doc_qa", false],
      ["Gazette kya hota hai?", [], "document_knowledge", "general_doc_qa", false],
      ["Tell me a joke", [], "off_topic", "general_doc_qa", false],
    ];
    for (const [question, history, intent, operation, access] of scenarios) {
      const result = await classifyIntentSemantically(question, history);
      assert.equal(result.intent, intent, question);
      assert.equal(result.subIntent, operation, question);
      assert.equal(result.requiresDocumentAccess, access, question);
      assert.ok(result.semanticUnderstanding, question);
    }
    const romanizedHindi = await classifyIntentSemantically("mujhe voter id banani hai!");
    assert.equal(romanizedHindi.languagePreference?.code, "hinglish");
    assert.equal(romanizedHindi.documentCategory, "voter_id");
  });
});

test("semantic meaning drives the task while deterministic private signals remain fail-closed", async (t) => {
  await withSemanticProvider(t, async () => {
    const planning = await classifyIntentSemantically("mujhe konsa document banana chahiye");
    assert.equal(planning.intent, "general_document_planning");
    assert.equal(planning.subIntent, "document_planning");
    assert.equal(planning.requiresDocumentAccess, false);

    // A weak procedural fallback must not override semantic portal assistance.
    const portal = await classifyIntentSemantically("how do i keep my documents safe");
    assert.equal(portal.intent, "mngwell_portal_help");
    assert.equal(portal.requiresDocumentAccess, false);

    // Semantic personal scope can escalate a weak public fallback into the
    // existing backend authorization route.
    const semanticPrivate = await classifyIntentSemantically("when my aadhaar expiers");
    assert.equal(semanticPrivate.intent, "personal_document_info");
    assert.equal(semanticPrivate.requiresDocumentAccess, true);

    // A model's public classification cannot downgrade a strong deterministic
    // personal-record signal.
    const deterministicPrivate = await classifyIntentSemantically("What is my Aadhaar number");
    assert.equal(deterministicPrivate.requiresDocumentAccess, true);
    assert.ok(["personal_document_info", "personalized_document_assistance"].includes(deterministicPrivate.intent));
  });
});

test("semantic classification cannot authorize a private request or read records before AI token validation", async (t) => {
  await withSemanticProvider(t, async () => {
    const userId = "65f000000000000000000601";
    const user = {
      _id: userId,
      email: "semantic-auth-test@example.test",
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
      await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    });

    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/assistant/ask`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${signToken(user)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ question: "how many docuemnts u have storedd!" }),
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "SECURITY_VERIFICATION_REQUIRED");
    assert.equal(documentQueryCount, 0);
  });
});

test("when semantic interpretation is unavailable, uncertain wording asks for clarification", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousXai = process.env.XAI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GROQ_API_KEY = "semantic-unavailable-test-key";
  delete process.env.XAI_API_KEY;
  globalThis.fetch = async (url, options) => {
    if (String(url).includes("api.groq.com")) {
      return new Response("provider unavailable", { status: 503 });
    }
    return previousFetch(url, options);
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
    if (previousXai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousXai;
  });

  const result = await classifyIntentSemantically("how many docuemnts u have storedd!");
  assert.equal(result.intent, "clarification");
  assert.equal(result.requiresDocumentAccess, false);
  assert.equal(result.semanticUnderstanding.semanticStage, "unavailable");
});
