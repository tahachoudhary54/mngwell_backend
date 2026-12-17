import test from "node:test";
import assert from "node:assert/strict";
import { resolveLanguagePreference, translateAssistantAnswer } from "../services/llmClient.js";

test("the current message language takes priority over the dashboard language", () => {
  assert.equal(resolveLanguagePreference("When does my Aadhaar expire?", [], "en")?.code, "english");
  assert.equal(resolveLanguagePreference("When does my Aadhaar expire?", [], "hi")?.code, "english");
  assert.equal(resolveLanguagePreference("When does my Aadhaar expire?", [], "mr")?.code, "english");
  assert.equal(resolveLanguagePreference("मेरा आधार कब expire होगा?", [], "en")?.code, "hindi");
  assert.equal(resolveLanguagePreference("माझे आधार कधी expire होईल?", [], "en")?.code, "marathi");
  assert.equal(resolveLanguagePreference("Please answer in Hindi", [], "mr")?.code, "hindi");
  assert.equal(resolveLanguagePreference("Reply in English", [], "hi")?.code, "english");
});

test("current Hinglish and Romanized Marathi messages use their spoken language and script", () => {
  const question = "Yeh MngWell website kya hai!";
  const preference = resolveLanguagePreference(question, [], "en");
  assert.equal(preference?.code, "hinglish");
  assert.match(preference.instruction, /English\/Roman letters/);

  assert.equal(resolveLanguagePreference(question, [], "hi")?.code, "hinglish");
  assert.equal(resolveLanguagePreference("mujhe voter id banani hai!", [], "en")?.code, "hinglish");
  assert.equal(resolveLanguagePreference("Mala voter ID kadhaychi ahe", [], "en")?.code, "marathi");
  assert.equal(resolveLanguagePreference("What is MngWell?", [], "en")?.code, "english");
  assert.equal(resolveLanguagePreference("Please answer in English", [], "hi")?.code, "english");
});

test("translation never alters extracted personal values when token preservation fails", async () => {
  const source = "Your Aadhaar name is SAYED MOHD UZER.";
  assert.equal(await translateAssistantAnswer(source, { code: "hindi", label: "Hindi" }, ["SAYED MOHD UZER"]), source);
});
