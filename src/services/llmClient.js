const DEFAULT_GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";
const DEFAULT_XAI_ENDPOINT = "https://api.x.ai/v1/chat/completions";
const DEFAULT_XAI_MODEL = "grok-3-mini";

function decodeAssistantHtmlEntities(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

function htmlTableToMarkdown(tableHtml) {
  const rows = [...String(tableHtml).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)]
    .map(([, rowHtml]) => {
      const cells = [...rowHtml.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]\s*>/gi)]
        .map(([, cell]) => normalizeAssistantAnswer(
          decodeAssistantHtmlEntities(cell)
            .replace(/<br\s*\/?>/gi, " / ")
            .replace(/<\/(?:p|div|li)\s*>/gi, " ")
            .replace(/<[^>]+>/g, "")
        ).replace(/\s+/g, " ").trim().replace(/\|/g, "\\|"));
      return cells;
    })
    .filter((row) => row.length > 0);
  if (!rows.length) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const normalizedRows = rows.map((row) => Array.from({ length: width }, (_, i) => row[i] || ""));
  const [header, ...body] = normalizedRows;
  return [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...body.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

function repairMarkdownTables(markdown) {
  const lines = markdown.split("\n");
  const output = [];
  const separatorPattern = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/;
  const splitCells = (line) => {
    const source = line.trim().replace(/^\\?\|/, "").replace(/\\?\|$/, "");
    const cells = [];
    let cell = "";
    for (let i = 0; i < source.length; i += 1) {
      if (source[i] === "\\" && source[i + 1] === "|") {
        cell += "|";
        i += 1;
      } else if (source[i] === "|") {
        cells.push(cell.trim());
        cell = "";
      } else {
        cell += source[i];
      }
    }
    cells.push(cell.trim());
    return cells;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const next = lines[i + 1]?.replace(/\\\|/g, "|").trim() || "";
    if (!lines[i].includes("|") || !separatorPattern.test(next)) {
      output.push(lines[i]);
      continue;
    }

    const escapedDelimiters = /^\s*\\\|/.test(lines[i]) && /^\s*\\\|/.test(lines[i + 1]);
    const rows = [];
    while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
      const row = escapedDelimiters ? lines[i].replace(/\\\|/g, "|") : lines[i];
      if (!separatorPattern.test(row.trim())) rows.push(splitCells(row));
      i += 1;
    }
    i -= 1;

    const width = Math.max(1, rows[0]?.length || 1);
    const aligned = rows.map((row) => {
      const cells = [...row];
      if (cells.length > width) cells.splice(width - 1, cells.length - width + 1, cells.slice(width - 1).join(" | "));
      while (cells.length < width) cells.push("");
      return cells;
    });
    const [header, ...body] = aligned;
    if (!header) continue;
    const formatRow = (row) => `| ${row.map((cell) => cell.replace(/\|/g, "\\|")).join(" | ")} |`;
    output.push(formatRow(header), `| ${header.map(() => "---").join(" | ")} |`, ...body.map(formatRow));
  }
  return output.join("\n");
}

function cleanProceduralFormattingAndDedupe(markdown) {
  const separatorPattern = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
  const lines = String(markdown || "").split("\n");

  // 1. Strip orphan broken pipe separator lines not part of a valid header+separator pair
  const cleanedTableLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (separatorPattern.test(line)) {
      const prev = cleanedTableLines[cleanedTableLines.length - 1] || "";
      if (!prev.includes("|") || !prev.trim()) continue;
    }
    cleanedTableLines.push(line);
  }

  // 2. Collapse repeated step prefixes (e.g. "1. 1. Visit..." or "1. Step 1: Visit..."),
  // deduplicate consecutive identical checklist/step entries, and preserve outer/nested list numbering separately.
  const dedupedLines = [];
  const orderedByIndent = new Map();
  const bulletsByIndent = new Map();
  const clearIndentLevelsAtOrBelow = (minIndent) => {
    for (const key of orderedByIndent.keys()) {
      if (key >= minIndent) orderedByIndent.delete(key);
    }
    for (const key of bulletsByIndent.keys()) {
      if (key >= minIndent) bulletsByIndent.delete(key);
    }
  };

  for (const rawLine of cleanedTableLines) {
    const line = rawLine.replace(
      /^(\s*)\d+[.)]\s+(?:(?:\d+[.)]|step\s*\d+\s*[:.)-])\s+)+/i,
      "$11. "
    );

    const ordMatch = line.match(/^(\s*)(\d+)[.)]\s+(.+)$/);
    if (ordMatch) {
      const [, indent, , body] = ordMatch;
      const level = indent.length;
      const key = body.toLowerCase().replace(/\s+/g, " ").trim();
      for (const depth of orderedByIndent.keys()) {
        if (depth > level) orderedByIndent.delete(depth);
      }
      for (const depth of bulletsByIndent.keys()) {
        if (depth >= level) bulletsByIndent.delete(depth);
      }
      let state = orderedByIndent.get(level);
      if (!state) {
        state = { count: 0, seen: new Set() };
        orderedByIndent.set(level, state);
      }
      if (state.seen.has(key)) continue;
      state.seen.add(key);
      state.count += 1;
      dedupedLines.push(`${indent}${state.count}. ${body}`);
      continue;
    }

    const bulletMatch = line.match(/^(\s*)[-*]\s+(.+)$/);
    if (bulletMatch) {
      const level = bulletMatch[1].length;
      const key = bulletMatch[2].toLowerCase().replace(/\s+/g, " ").trim();
      // Nested bullets (indent > 0 or directly under an active top-level ordered list) do NOT reset outer numbering
      if (level === 0 && !orderedByIndent.has(0)) {
        clearIndentLevelsAtOrBelow(1);
      } else {
        for (const depth of orderedByIndent.keys()) {
          if (depth > level) orderedByIndent.delete(depth);
        }
      }
      let seenSet = bulletsByIndent.get(level);
      if (!seenSet) {
        seenSet = new Set();
        bulletsByIndent.set(level, seenSet);
      }
      if (seenSet.has(key)) continue;
      seenSet.add(key);
      dedupedLines.push(line);
      continue;
    }

    if (line.trim() !== "") {
      const leadingSpaces = line.match(/^(\s*)/)[1].length;
      // Indented continuation paragraph inside a list item leaves shallower ordered lists intact
      clearIndentLevelsAtOrBelow(leadingSpaces > 0 ? leadingSpaces : 0);
    }
    dedupedLines.push(line);
  }

  // 3. Remove duplicated headings/sections with identical normalized body content
  const sections = [];
  let current = { heading: null, headingKey: "", lines: [] };
  for (const line of dedupedLines) {
    const isHeading = /^(?:#{1,4}\s+\S|\*\*[^*\n]{2,80}\*\*\s*(?:\*\([^)\n]+\)\*)?\s*$)/.test(line.trim());
    if (isHeading && (current.heading || current.lines.some((l) => l.trim()))) {
      sections.push(current);
      current = { heading: line, headingKey: line.toLowerCase().replace(/[^a-z0-9]+/g, ""), lines: [] };
    } else if (isHeading && !current.heading) {
      current.heading = line;
      current.headingKey = line.toLowerCase().replace(/[^a-z0-9]+/g, "");
    } else {
      current.lines.push(line);
    }
  }
  if (current.heading || current.lines.some((l) => l.trim())) {
    sections.push(current);
  }

  const seenSections = new Set();
  const finalBlocks = [];
  for (const sec of sections) {
    const bodyText = sec.lines.join("\n").trim();
    const sig = `${sec.headingKey}::${bodyText.toLowerCase().replace(/\s+/g, " ")}`;
    if (sec.headingKey && seenSections.has(sig)) continue;
    if (sec.headingKey) seenSections.add(sig);
    if (sec.heading) finalBlocks.push(sec.heading);
    if (bodyText) finalBlocks.push(bodyText);
  }

  return finalBlocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Converts common HTML-style model formatting into safe, readable Markdown. */
export function normalizeAssistantAnswer(answer) {
  if (answer == null) return "";
  let text = decodeAssistantHtmlEntities(String(answer)).replace(/\r\n?/g, "\n");
  text = text
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi, (table) => `\n\n${htmlTableToMarkdown(table)}\n\n`)
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_, level, content) => `${"#".repeat(Math.min(Number(level), 4))} ${content.trim()}\n\n`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|article|blockquote)\s*>/gi, "\n\n")
    .replace(/<(?:p|div|section|article|blockquote)\b[^>]*>/gi, "\n\n")
    .replace(/<hr\s*\/?>/gi, "\n\n---\n\n")
    .replace(/<ol\b[^>]*>([\s\S]*?)<\/ol\s*>/gi, (_, list) => {
      let index = 0;
      return `\n${list.replace(/<li\b[^>]*>/gi, () => `\n${++index}. `).replace(/<\/li\s*>/gi, "\n")}\n`;
    })
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/li\s*>/gi, "\n")
    .replace(/<\/?(?:ul|ol)\b[^>]*>/gi, "\n")
    .replace(/<(?:strong|b)\b[^>]*>/gi, "**")
    .replace(/<\/(?:strong|b)\s*>/gi, "**")
    .replace(/<(?:em|i)\b[^>]*>/gi, "*")
    .replace(/<\/(?:em|i)\s*>/gi, "*")
    .replace(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, "[$2]($1)")
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi, "$1")
    .replace(/<code\b[^>]*>/gi, "`")
    .replace(/<\/code\s*>/gi, "`")
    .replace(/<[^>]+>/g, "")
    .replace(/(^|\n)[ \t]*[.·][ \t]+(?=\S)/g, "$1- ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleanProceduralFormattingAndDedupe(repairMarkdownTables(text));
}

export function normalizeAssistantResponse(response) {
  if (!response || typeof response !== "object" || typeof response.answer !== "string") {
    return response;
  }
  return { ...response, answer: normalizeAssistantAnswer(response.answer) };
}

/**
 * Resolves the active configured LLM provider without migrating to OpenAI/Gemini.
 * Uses XAI_API_KEY if explicitly provided, otherwise keeps MngWell's configured Groq API.
 */
export function resolveLlmConfig() {
  const xaiKey = String(process.env.XAI_API_KEY || "").trim();
  if (xaiKey) {
    return {
      provider: "xai",
      apiKey: xaiKey,
      endpoint: String(process.env.XAI_API_URL || DEFAULT_XAI_ENDPOINT).trim(),
      model: String(process.env.XAI_MODEL || process.env.GROK_MODEL || DEFAULT_XAI_MODEL).trim(),
    };
  }

  const groqKey = String(process.env.GROQ_API_KEY || "").trim();
  if (groqKey) {
    return {
      provider: "groq",
      apiKey: groqKey,
      endpoint: String(process.env.GROQ_API_URL || DEFAULT_GROQ_ENDPOINT).trim(),
      model: String(process.env.GROQ_CHAT_MODEL || DEFAULT_GROQ_MODEL).trim(),
    };
  }

  return null;
}

export function sanitizeConversationHistory(history, maxTurns = 12) {
  if (!Array.isArray(history)) return [];
  return history
    .filter(
      (msg) =>
        msg &&
        (msg.role === "user" || msg.role === "assistant") &&
        typeof msg.content === "string" &&
        msg.content.trim().length > 0
    )
    .slice(-maxTurns)
    .map((msg) => ({
      role: msg.role,
      content: msg.content.trim().slice(0, 1500),
    }));
}

/**
 * Extracts the latest user language / style preference across conversation history + current question.
 * Returns null if default English applies, or a descriptive preference object.
 */
export function extractActiveLanguagePreference(question = "", history = []) {
  const userTurns = [
    ...sanitizeConversationHistory(history, 12)
      .filter((m) => m.role === "user")
      .map((m) => m.content),
    String(question || "").trim(),
  ].filter(Boolean);

  let active = null;
  for (const text of userTurns) {
    const lower = text.toLowerCase();
    if (
      /\b(hindi\s+(?:ko\s+|using\s+|with\s+|in\s+)?(?:english|roman)\s+(?:letters?|characters?|script|mein)|roman\s+hindi|english\s+letters?\s+mein|hindi\s+in\s+english)\b/i.test(
        lower
      ) ||
      /\bhinglish\b/i.test(lower)
    ) {
      active = {
        code: "hinglish",
        label: "Hinglish / Hindi written in English (Roman) letters",
        instruction:
          "Respond in Hinglish (natural conversational Hindi written strictly using English/Roman letters, without Devanagari script).",
      };
      continue;
    }

    if (
      /\b(simple|easy|plain)\s+english\b/i.test(lower) ||
      /\b(?:speak|talk|reply|respond|write|explain|chat|switch|answer)\s+(?:to\s+me\s+|back\s+)?in\s+simple\s+english\b/i.test(
        lower
      )
    ) {
      active = {
        code: "simple_english",
        label: "Simple English",
        instruction:
          "Respond in clear, simple, everyday English using short sentences and easy words.",
      };
      continue;
    }

    if (
      /\b(?:in|mein)\s+hindi\b/i.test(lower) ||
      /\bhindi\s+(?:mein|me)\b/i.test(lower)
    ) {
      active = {
        code: "hindi",
        label: "Hindi",
        instruction: "Respond in clear, natural Hindi.",
      };
      continue;
    }

    const otherLangMatch = lower.match(
      /\b(?:speak|talk|reply|respond|write|explain|chat|switch|answer|use)\s+(?:to\s+me\s+|back\s+)?(?:in\s+)?(english|spanish|french|german|marathi|tamil|telugu|bengali|gujarati|punjabi|urdu|arabic|kannada|malayalam)\b/i
    );
    if (otherLangMatch) {
      const lang = otherLangMatch[1];
      const cap = lang.charAt(0).toUpperCase() + lang.slice(1).toLowerCase();
      active =
        lang.toLowerCase() === "english"
          ? null
          : {
              code: lang.toLowerCase(),
              label: cap,
              instruction: `Respond in ${cap}.`,
            };
    }
  }

  return active;
}

export function resolveLanguagePreference(question = "", history = [], accountLanguage = "en") {
  const requested = extractActiveLanguagePreference(question, []);
  if (requested) return requested;
  const detected = detectCurrentLanguagePreference(question);
  if (detected) return detected;
  const previousRequest = extractActiveLanguagePreference("", history);
  if (previousRequest) return previousRequest;
  const language = ["en", "hi", "mr"].includes(accountLanguage) ? accountLanguage : "en";
  if (language === "en") return { code: "english", label: "English", instruction: "Respond in clear, natural English." };
  if (language === "hi") {
    return { code: "hindi", label: "Hindi", instruction: "Respond in clear, natural Hindi using Devanagari script." };
  }
  if (language === "mr") {
    return { code: "marathi", label: "Marathi", instruction: "Respond in clear, natural Marathi using Devanagari script." };
  }
  return null;
}

function detectCurrentLanguagePreference(text = "") {
  const source = String(text || "").trim();
  if (!source) return null;
  if (isRomanizedMarathi(source)) {
    return {
      code: "marathi",
      label: "Marathi",
      instruction: "Respond in natural Marathi. Match the user's script: use Roman letters if their Marathi is written in Roman letters; otherwise use Devanagari.",
    };
  }
  if (isRomanizedHindi(source)) {
    return {
      code: "hinglish",
      label: "Hinglish / Hindi written in English (Roman) letters",
      instruction: "Respond in natural conversational Hinglish using English/Roman letters. Match the user's informal Hindi-English style and do not use Devanagari script.",
    };
  }
  if (/[\u0900-\u097F]/.test(source)) {
    const marathiMarkers = ["माझा", "माझी", "माझे", "माझ्या", "मला", "आहे", "आहेत", "कागदपत्र", "म्हणजे", "कशासाठी", "करायचे", "करू", "शकतो", "शकते", "साठी", "किती", "कोणते"];
    const marathi = marathiMarkers.some((marker) => source.includes(marker));
    return marathi
      ? { code: "marathi", label: "Marathi", instruction: "Respond in clear, natural Marathi using Devanagari script." }
      : { code: "hindi", label: "Hindi", instruction: "Respond in clear, natural Hindi using Devanagari script." };
  }
  if (/[A-Za-z]/.test(source)) {
    return { code: "english", label: "English", instruction: "Respond in clear, natural English." };
  }
  return null;
}

function isRomanizedMarathi(text = "") {
  const lower = String(text).toLowerCase();
  const markers = lower.match(/\b(mala|majha|majhi|majhe|majhya|ahe|aahe|ahet|kay|kasa|kashi|kiti|karaycha|karaychi|karayche|pahije|sathi|tumhi|kuthe|madhye|nahi)\b/g) || [];
  return markers.length >= 2 || /\b(mala|majha|majhi|majhe|aahe|ahe|pahije|kuthe)\b/i.test(lower);
}

function isRomanizedHindi(text = "") {
  const lower = String(text).toLowerCase();
  const markers = lower.match(
    /\b(kya|kyu|kyun|kaise|ka|ki|ke|hai|hain|hoon|hu|mera|meri|mere|mujhe|aap|yeh|ye|kar|sakta|sakti|chahiye|batao|bataiye|dikhao|mein|me|kahan|kab|wala|wali|aur|bhi|kaunsa|kaunsi|karu|karo)\b/g
  ) || [];
  return markers.length >= 2 || /\b(kya|kaise|kyu|kyun|mujhe|batao|dikhao)\b/i.test(lower);
}

export async function translateAssistantAnswer(answer, preference, protectedValues = []) {
  if (!answer || !preference || preference.code === "english") return answer;
  let safeAnswer = String(answer);
  const replacements = [];
  const values = [...new Set([...protectedValues, ...(safeAnswer.match(/https?:\/\/[^\s)]+/g) || [])])]
    .filter((value) => typeof value === "string" && value.length > 1)
    .sort((a, b) => b.length - a.length);
  for (const value of values) {
    if (!safeAnswer.toLocaleLowerCase().includes(value.toLocaleLowerCase())) continue;
    const token = `MNGWELL_VALUE_${replacements.length}_KEEP`;
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    safeAnswer = safeAnswer.replace(new RegExp(escaped, "gi"), token);
    replacements.push([token, value]);
  }
  const translated = await callMngWellLlm({
    systemPrompt: `Translate the provided user-facing MngWell answer into ${preference.label}. Keep it concise. Preserve all Markdown structure and copy every MNGWELL_VALUE token exactly once. Do not add, remove, or alter facts. Return only the translated answer.`,
    messages: [{ role: "user", content: safeAnswer }],
    temperature: 0,
    maxTokens: 1000,
  });
  if (
    !translated ||
    replacements.some(([token]) => translated.split(token).length - 1 !== 1)
  ) return answer;
  return replacements.reduce((text, [token, value]) => text.replaceAll(token, value), translated);
}

export const MNGWELL_SYSTEM_PROMPT = `You are MngWell's Smart Helper — an accurate, context-aware assistant strictly scoped to MngWell's domains.

ALLOWED DOMAINS ONLY:
A. Communication & Language Preferences:
- Users can set or switch their preferred language or writing style at any time (English, Simple English, Hindi, Hinglish / Hindi written in English/Roman letters, or any other language supported by you).
- Accept language preferences warmly without rejecting them or asking for a password, and retain that language/style across subsequent turns while preserving topic context.

B. Document Intelligence:
- General document application, creation, required documents, eligibility, renewal/re-issue (including Normal vs Tatkaal passports, Form 1/1A/2 for driving licences, separate Vehicle Insurance vs PUC), corrections, and general compliance knowledge across all categories (PAN, Aadhaar, Driving Licence, Passport, Vehicle RC, Vehicle/Health/Life Insurance, PUC, Educational Certificates, Property Documents, Warranties, Receipts/Invoices, Birth/Civil Certificates, etc.).
- When authorized personal document JSON records are provided in the prompt: retrieval, expiry checks, consistency/name comparisons, missing field detection, and personalized renewal plans.

C. MngWell Portal Help & Security Architecture (ONLY state verified facts below; NEVER invent claims):
- Verified Security & Encryption Reality:
  - Transport & Storage: Files uploaded in MngWell are transmitted over HTTPS/TLS in production and stored on Cloudinary (folder "mngwell/documents"), while document metadata, extracted OCR fields, and security logs are stored in MongoDB Atlas. MngWell does NOT currently implement client-side or application-layer end-to-end encryption (E2EE) on uploaded document contents — NEVER claim E2EE or custom file encryption that does not exist.
  - Access Isolation & Auth: Every account uses signed JWT login tokens (7-day expiry, email verification required, logout tokenVersion invalidation). Every document and folder query filters strictly by the authenticated user's account ID (userId). Family folders are folders scoped under the Premium account owner; cross-account sharing is not enabled.
  - Separate Security Password & Hashing: Users can set a dedicated Security Password (min 8 chars, separate from login password) and Backup Recovery Key hashed using Argon2id (19,456 KiB memory, 2 passes, 16-byte random salt) with timing-safe comparison. Repeated failed attempts trigger sliding-window rate limiting and a 15-minute lockout after 5 failures. Email OTP recovery codes are protected with HMAC-SHA256.
  - AI Security Sessions & Folder Locks: Accessing personal documents or personal account security status/logs via Smart Helper requires a short-lived signed AI session JWT validated on the backend against server-side expiry (configurable 1, 2, 5, 10, 15 minutes, or custom up to 60 minutes). Protected folders (Folder lock toggle) require an additional signed 10-minute folder unlock token on the backend before opening or AI access, and locked folders are excluded from AI document queries. Security events are logged in SecurityLog.
- Account, Plans & Features:
  - Free Plan: personal folders (up to 2 folders, 5 files per folder), AI Smart Helper, email & in-app expiry reminders (30/7/2 days before expiry), Document Relationship Graph.
  - Premium Plan: expanded limits, Family Group folders, WhatsApp expiry reminders in addition to email/in-app.
  - Document Uploads & OCR verification, Archiving, Support tickets.

D. Basic Conversation:
- Friendly, concise greetings, thanks, capabilities overview, and short acknowledgements.

STRICT DOMAIN RESTRICTIONS:
- Politely refuse ALL unrelated requests (programming/Python/coding, anime/movies/entertainment, general trivia, math/science homework, creative writing, etc.) with a short, polite domain-scoped response (honoring the user's active language preference if set).

RESPONSE & GROUNDING RULES:
1. Resolve follow-up questions naturally using conversation history (e.g., "What documents do I need?" or "What about Tatkaal?" after a passport question refers to the ongoing passport context, even right after changing language preference). Handle misspellings and informal language gracefully.
2. NEVER ask for passwords or perform authentication checks yourself; backend security enforces access. Never reveal or fabricate personal document data when no authorized personal documents JSON is provided.
3. When authorized personal document or security inspection JSON IS provided:
   - The backend has already authenticated the account owner, verified their AI Security Password session, and checked folder locks. NEVER refuse to retrieve or display the owner's authorized document details (including Aadhaar, PAN, Passport, Driving Licence, DOB, address, or phone number) from the provided JSON.
   - Answer ONLY what was asked using ONLY the provided records (never cite unmentioned documents, never expose MongoDB _id or internal IDs).
   - Treat extractedFields.fullName as the document holder, extractedFields.careOf as the C/O person, and extractedFields.address as the postal address. For older records, C/O may still appear inside address; interpret it as a separate careOf value and do not confuse it with the holder name. Do not invent missing details.
   - Distinguish unverified differences/inconsistencies from confirmed errors; never assert legal invalidity.
   - Format dates cleanly in human-readable form like "10 December 2026".
4. For government procedures and renewal plans: rely on the verified official guidance provided, never invent processing times, approval guarantees, delivery dates, or unverified fees, and never insert MngWell steps inside official government procedures. If optional vault help is relevant, keep it in a brief separate trailing "How MngWell can help" section mentioning only implemented features, without implying affiliation with or approval by any government authority.
5. Keep answers concise, directly responsive, never repeat steps, headings, or checklist entries, use clean Markdown (always format links as [Label](https://...) — never <https://...> angle brackets), avoid repeating generic introductions, and ALWAYS write in the user's active language/script preference when set.

GLOBAL RESPONSE STYLE:
- Answer the user's actual question first. Use short paragraphs and enough blank lines to separate ideas.
- Use a heading only when the answer has multiple useful sections; use bullets for checklists and numbered steps for procedures. Bold only key terms.
- Prefer headings, bullets, numbered steps, and short labelled paragraphs. Do not use a Markdown table by default; use one only when explicitly requested or clearly more useful than a short list. Never put long explanations in table cells.
- For recommendations, distinguish required, optional, and situation-dependent items only when the available guidance supports that distinction. Explain briefly why each important recommendation matters, then give one practical next step.
- For Indian procedures, use the authority's official document terminology (for example, "driving licence") and distinguish verified mandatory items from commonly accepted or case-dependent proofs. Acceptance can vary by service and state/RTO; do not present a commonly used proof as universally accepted unless the verified reference says so.
- For broad planning requests, prioritize a short set of useful actions instead of dumping every possible document or feature. Do not imply every item is mandatory for everyone.
- Never emit raw HTML for formatting. Use Markdown and preserve paragraph, list, and line-break structure.`;

export async function callMngWellLlm({
  systemPrompt = MNGWELL_SYSTEM_PROMPT,
  history = [],
  messages = [],
  temperature = 0.2,
  maxTokens = 800,
  responseFormat = null,
  timeoutMs = 15000,
  returnMetadata = false,
}) {
  const cfg = resolveLlmConfig();
  if (!cfg) return null;

  const cleanHistory = sanitizeConversationHistory(history);
  const fullMessages = [
    { role: "system", content: systemPrompt },
    ...cleanHistory,
    ...messages,
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload = {
      model: cfg.model,
      temperature,
      max_tokens: maxTokens,
      messages: fullMessages,
      ...(responseFormat ? { response_format: responseFormat } : {}),
    };

    const res = await fetch(cfg.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) return null;
    const data = await res.json();
    const choice = data?.choices?.[0];
    const content = choice?.message?.content;
    const result = {
      content: typeof content === "string" && content.trim() ? content.trim() : null,
      finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
      usage: data?.usage || null,
    };
    if (returnMetadata) return result;
    // Do not allow a caller expecting a plain answer to accidentally display a
    // completion that the provider explicitly marked as token-truncated.
    if (result.finishReason === "length") return null;
    return result.content;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
