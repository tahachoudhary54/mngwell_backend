import test from "node:test";
import assert from "node:assert/strict";
import {
  answerNonProtectedIntent,
  classifyAssistantQuestion,
} from "../services/documentIntelligence.js";

const introductionQuestions = [
  [
    "English",
    [
      "What is MngWell?",
      "What is this website?",
      "What can I do here?",
      "What is this platform used for?",
      "Explain MngWell to me.",
    ],
  ],
  [
    "Hinglish",
    [
      "Yeh MngWell website kya hai!",
      "MngWell kya karta hai?",
      "Is website ka use kya hai?",
      "Main yahan kya kar sakta hoon?",
      "Yeh portal kis kaam aata hai?",
    ],
  ],
  [
    "Hindi",
    [
      "MngWell क्या है?",
      "यह वेबसाइट किस काम आती है?",
      "मैं इस पोर्टल पर क्या कर सकता हूँ?",
    ],
  ],
  [
    "Marathi",
    [
      "MngWell म्हणजे काय?",
      "ही वेबसाइट कशासाठी आहे?",
      "मी या पोर्टलवर काय करू शकतो?",
    ],
  ],
];

test("MngWell platform introduction questions use non-protected portal help", () => {
  for (const [language, questions] of introductionQuestions) {
    for (const question of questions) {
      const classification = classifyAssistantQuestion(question);
      assert.equal(classification.intent, "mngwell_portal_help", `${language}: ${question}`);
      assert.equal(classification.subIntent, "platform_introduction", `${language}: ${question}`);
      assert.equal(classification.requiresDocumentAccess, false, `${language}: ${question}`);

      const response = answerNonProtectedIntent(question, classification);
      assert.equal(response.requiresDocumentAccess, false, `${language}: ${question}`);
      assert.match(response.answer, /secure|personal document organizer/i, `${language}: ${question}`);
      assert.match(response.answer, /Security Password/i, `${language}: ${question}`);
    }
  }
});

test("portal introduction answers describe implemented features without exposing personal records", () => {
  const classification = classifyAssistantQuestion("What is MngWell?");
  const answer = answerNonProtectedIntent("What is MngWell?", classification).answer;
  assert.match(answer, /store documents/i);
  assert.match(answer, /folders/i);
  assert.match(answer, /details extracted from uploads/i);
  assert.match(answer, /expiry dates/i);
  assert.match(answer, /Smart Helper/i);
  assert.match(answer, /after you verify your Security Password/i);
});

test("platform help stays public while personal record access and unrelated questions retain their routes", () => {
  const upload = classifyAssistantQuestion("How do I upload a document?");
  assert.equal(upload.intent, "mngwell_portal_help");
  assert.equal(upload.requiresDocumentAccess, false);

  const personal = classifyAssistantQuestion("What is my Aadhaar number?");
  assert.equal(personal.intent, "personal_document_info");
  assert.equal(personal.requiresDocumentAccess, true);

  const unrelated = classifyAssistantQuestion("Tell me a joke.");
  assert.equal(unrelated.intent, "off_topic");
  assert.equal(unrelated.requiresDocumentAccess, false);
});
