import { INDIA_RENEWAL_GUIDES } from "../config/plans.js";
import { extractMobileNumberFromText, separateCareOfFromAddress } from "../config/groqOcr.js";
import {
  callMngWellLlm,
  extractActiveLanguagePreference,
  resolveLanguagePreference,
  MNGWELL_SYSTEM_PROMPT,
  resolveLlmConfig,
  sanitizeConversationHistory,
  normalizeAssistantAnswer,
  normalizeAssistantResponse,
} from "./llmClient.js";
import {
  buildAadhaarNameUpdateGuidance,
  buildDynamicRenewalPlan,
  findAuthoritativeGuide,
  formatHumanDate,
  renderDynamicRenewalPlanMarkdown,
} from "./renewalGuidanceService.js";
import {
  clearRouterDiagnostics,
  ensureRouterSchemaFields,
  getRouterDiagnostics,
  routeAssistantIntent,
} from "./intentRouter.js";
import { renderDocumentCompleteness } from "./documentCompleteness.js";

function isCompletenessQuestion(question) {
  const q = String(question || "").toLowerCase();
  return /\b(?:missing|incomplete|complete|blank|empty)\b.*\b(?:information|info|details?|fields?|name|mobile|number|document|bill)\b|\b(?:documents?|bill|details?|fields?)\b.*\b(?:missing|incomplete|complete|blank|empty)\b|\b(?:documents?|bills?)\b.*\b(?:don['’]?t|doesn['’]?t|do not|does not)\s+have\b.*\b(?:name|mobile|number|address)\b|\b(?:information|details?|fields?|name|mobile(?: number)?)\s+(?:is |are )?(?:missing|absent)\b|(?:kis|kaun|kon).*?(?:document|dastave|kagaz).*?(?:missing|adhur|kami)|(?:माहिती|जानकारी|नाव|नाम|दस्तावेज़?).*(?:अपूर्ण|गायब|missing|नाही)/iu.test(q);
}

function completenessResolution(question, history = []) {
  const base = classifyAssistantQuestion(question, history);
  const previous = [...sanitizeConversationHistory(history, 6)].reverse().find(m => m.role === 'user');
  const followUp = !isCompletenessQuestion(question) && /^(?:and\b|what about\b|which ones?\b|aur\b|usmein\b|और\s|आणि\s)/iu.test(String(question).trim()) && previous && isCompletenessQuestion(previous.content);
  if (!isCompletenessQuestion(question) && !followUp) return base;
  return { ...base, intent: 'personalized_document_assistance', action: 'personal_audit', subIntent: 'missing_info', requiresDocumentAccess: true, dataScope: 'personal', documentCategory: resolveDocumentCategory(question) || (followUp ? resolveDocumentCategory(previous.content) : null) || null, resolvedFollowUpTopic: followUp ? previous.content : null };
}

export { clearRouterDiagnostics, getRouterDiagnostics, routeAssistantIntent };

const EXPECTED_FIELDS_BY_TYPE = {
  "Aadhaar Card": ["fullName", "dateOfBirth", "address", "documentNumber"],
  Passport: ["fullName", "dateOfBirth", "address", "documentNumber", "expiryDate"],
  "Driving Licence": ["fullName", "dateOfBirth", "address", "documentNumber", "expiryDate"],
  Insurance: ["fullName", "documentNumber", "vehicleNumber", "expiryDate"],
  Warranty: ["fullName", "documentNumber", "expiryDate"],
  "Vehicle Record": ["fullName", "vehicleNumber", "expiryDate"],
  Other: ["fullName", "documentNumber"],
};

const FIELD_LABELS = {
  fullName: "Full Name",
  careOf: "Care Of (C/O)",
  mobileNumber: "Mobile Number",
  dateOfBirth: "Date of Birth",
  age: "Age",
  address: "Address",
  documentNumber: "Document Number",
  vehicleNumber: "Vehicle Number",
  expiryDate: "Expiry Date",
};

const IDENTITY_DOC_TYPES = new Set([
  "Passport",
  "Aadhaar Card",
  "Driving Licence",
  "PAN Card",
  "Voter ID",
]);

const DOC_CATEGORY_MATCHERS = [
  {
    key: "passport",
    label: "Passport",
    questionPattern: /\bpassport\b/i,
    docPattern: /\bpassport\b/i,
  },
  {
    key: "driving_licence",
    label: "Driving Licence",
    questionPattern: /\b(driving\s*licen[cs]e|driver'?s?\s*licen[cs]e|licen[cs]e|license|\bdl\b)\b/i,
    docPattern: /\b(driving|licen[cs]e|parivahan|\bdl\b)\b/i,
  },
  {
    key: "aadhaar",
    label: "Aadhaar Card",
    questionPattern: /\b(aadhaar|aadhar|uidai)\b/i,
    docPattern: /\b(aadhaar|aadhar|uidai)\b/i,
  },
  {
    key: "pan",
    label: "PAN Card",
    questionPattern: /\b(pan\s*card|\bpan\b|permanent\s*account)\b/i,
    docPattern: /\b(pan\s*card|\bpan\b|income\s*tax)\b/i,
  },
  {
    key: "health_insurance",
    label: "Health Insurance",
    questionPattern: /\bhealth\s*(insurance|policy|cover)\b/i,
    docPattern: /\b(health\s*insurance|mediclaim|medical\s*insurance)\b/i,
  },
  {
    key: "life_insurance",
    label: "Life Insurance",
    questionPattern: /\blife\s*(insurance|policy|cover)\b/i,
    docPattern: /\b(life\s*insurance|term\s*(plan|insurance|policy)|lic)\b/i,
  },
  {
    key: "vehicle_rc",
    label: "Vehicle RC",
    questionPattern: /\b(vehicle\s*rc|\brc\b|registration\s*certificate)\b/i,
    docPattern: /\b(vehicle\s*rc|\brc\b|registration\s*certificate|vehicle\s*record)\b/i,
  },
  {
    key: "insurance",
    label: "Insurance",
    questionPattern: /\b(?<!health\s)(?<!life\s)(insurance|policy)\b/i,
    docPattern: /\b(insurance|policy)\b/i,
  },
  {
    key: "puc",
    label: "PUC Certificate",
    questionPattern: /\b(puc|pollution)\b/i,
    docPattern: /\b(puc|pollution)\b/i,
  },
  {
    key: "vehicle",
    label: "Vehicle Record",
    questionPattern: /\b(vehicle|car|bike|motor)\b/i,
    docPattern: /\b(vehicle|car|bike|motor|\brc\b|registration|puc|insurance)\b/i,
  },
  {
    key: "educational",
    label: "Educational Certificate",
    questionPattern: /\b(educational|education|degree|diploma|marksheet|transcript|school\s*certificate|college\s*certificate)\b/i,
    docPattern: /\b(educational|education|degree|diploma|marksheet|transcript|university|board|certificate)\b/i,
  },
  {
    key: "property",
    label: "Property Document",
    questionPattern: /\b(property|deed|sale\s*deed|lease|registry|title\s*deed|land\s*record)\b/i,
    docPattern: /\b(property|deed|lease|registry|title|land|tax\s*receipt)\b/i,
  },
  {
    key: "warranty",
    label: "Appliance Warranty",
    questionPattern: /\b(warranty|guarantee)\b/i,
    docPattern: /\b(warranty|guarantee|appliance)\b/i,
  },
  {
    key: "receipt_invoice",
    label: "Receipt / Invoice",
    questionPattern: /\b(receipt|receipts|invoice|invoices|tax\s*invoice)\b/i,
    docPattern: /\b(receipt|receipts|invoice|invoices|billing)\b/i,
  },
  {
    key: "voter",
    label: "Voter ID",
    questionPattern: /\b(voter|epic)\b/i,
    docPattern: /\b(voter|epic|election)\b/i,
  },
  {
    key: "utility",
    label: "Utility Bill",
    questionPattern: /\b(electricity|water|gas|utility)\s*(bill)?\b|\bbill\b/i,
    docPattern: /\b(electricity|water|gas|utility|bill)\b/i,
  },
  {
    key: "gym",
    label: "Gym / Membership",
    questionPattern: /\b(gym|membership)\b/i,
    docPattern: /\b(gym|membership)\b/i,
  },
];

function formatReadableDate(isoDate) {
  return formatHumanDate(isoDate) || String(isoDate || "");
}

function calculateAgeFromDob(isoDob) {
  if (!isoDob || !/^\d{4}-\d{2}-\d{2}$/.test(isoDob)) return null;
  const dob = new Date(`${isoDob}T00:00:00`);
  if (Number.isNaN(dob.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const m = today.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) {
    age -= 1;
  }
  return age >= 0 && age <= 125 ? age : null;
}

function getDaysUntilExpiry(expiryDate) {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}/.test(String(expiryDate))) return null;
  const exp = new Date(`${String(expiryDate).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(exp.getTime())) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((exp.getTime() - todayUtc) / (24 * 60 * 60 * 1000));
}

export function normalizeNameTokens(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export function classifyNameDifference(values) {
  if (values.length <= 1) return "consistent";
  const tokenLists = values.map((v) => normalizeNameTokens(v));
  const firstTokens = new Set(tokenLists.map((t) => t[0]).filter(Boolean));
  const lastTokens = new Set(tokenLists.map((t) => t[t.length - 1]).filter(Boolean));
  const joinedNoSpaces = new Set(
    values.map((v) => v.toLowerCase().replace(/[^a-z0-9]/g, ""))
  );
  if (joinedNoSpaces.size === 1) {
    return "spacing_or_punctuation_variation";
  }

  const isTokenSubsequence = (shorter, longer) => {
    let index = 0;
    for (const token of longer) if (token === shorter[index]) index += 1;
    return index === shorter.length;
  };
  const sameExceptInitial = tokenLists.some((tokens, index) =>
    tokenLists.slice(index + 1).some((other) => tokens.length === other.length &&
      tokens.every((token, tokenIndex) => token === other[tokenIndex] ||
        (token.length === 1 && other[tokenIndex].startsWith(token)) ||
        (other[tokenIndex].length === 1 && token.startsWith(other[tokenIndex]))))
  );
  if (sameExceptInitial) return "abbreviated_name_component";

  const sortedTokens = new Set(tokenLists.map((tokens) => [...tokens].sort().join(" ")));
  if (sortedTokens.size === 1) return "different_name_order";

  if (firstTokens.size === 1 && lastTokens.size === 1) {
    const middleTokens = tokenLists.map((tokens) => tokens.slice(1, -1));
    if (middleTokens.some((tokens) => tokens.length === 0) && middleTokens.some((tokens) => tokens.length > 0)) {
      return "missing_or_additional_middle_name";
    }
    const hasMatchingInitial = middleTokens.some((tokens, index) =>
      tokens.some((token) => middleTokens.some((other, otherIndex) =>
        otherIndex !== index && other.some((candidate) => candidate.length > 1 && candidate.startsWith(token) && token.length === 1)
      ))
    );
    if (hasMatchingInitial) return "abbreviated_name_component";
    return "middle_name_variation";
  }

  const hasSurnameAddition = tokenLists.some((tokens, index) =>
    tokenLists.some((other, otherIndex) => otherIndex !== index &&
      tokens.length < other.length && tokens.every((token, tokenIndex) => token === other[tokenIndex]))
  );
  if (hasSurnameAddition) return "missing_or_additional_surname";

  const hasSubsetName = tokenLists.some((tokens, index) =>
    tokenLists.some((other, otherIndex) => otherIndex !== index &&
      (tokens.length < other.length && isTokenSubsequence(tokens, other) ||
       other.length < tokens.length && isTokenSubsequence(other, tokens)))
  );
  if (hasSubsetName) return "missing_or_additional_name_component";

  const oneEditApart = (left, right) => {
    if (Math.abs(left.length - right.length) > 1) return false;
    let edits = 0;
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
      if (left[i] === right[j]) { i += 1; j += 1; continue; }
      edits += 1;
      if (edits > 1) return false;
      if (left.length >= right.length) i += 1;
      if (right.length >= left.length) j += 1;
    }
    return edits + (i < left.length || j < right.length ? 1 : 0) <= 1;
  };
  const tokenWiseSpelling = tokenLists.some((tokens, index) =>
    tokenLists.slice(index + 1).some((other) => tokens.length === other.length &&
      tokens.some((token, tokenIndex) => token !== other[tokenIndex]) &&
      tokens.every((token, tokenIndex) => oneEditApart(token, other[tokenIndex])))
  );
  if (tokenWiseSpelling) return "possible_spelling_difference";

  const compact = values.map((value) => value.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const closeSpelling = compact.some((value, i) => compact.slice(i + 1).some((other) => {
    if (Math.abs(value.length - other.length) > 1) return false;
    let edits = 0;
    let left = 0;
    let right = 0;
    while (left < value.length && right < other.length) {
      if (value[left] === other[right]) { left += 1; right += 1; continue; }
      edits += 1;
      if (edits > 1) return false;
      if (value.length >= other.length) left += 1;
      if (other.length >= value.length) right += 1;
    }
    return edits + (left < value.length || right < other.length ? 1 : 0) <= 1;
  }));
  if (closeSpelling) return "possible_spelling_difference";
  return "substantive_name_difference";
}

function findMatchingGuide(docOrText, guides = INDIA_RENEWAL_GUIDES) {
  return findAuthoritativeGuide(docOrText, guides);
}

/**
 * Classifies user intent strictly from the question string BEFORE touching any documents.
 * Priority:
 * 1. Greeting / Thanks / Goodbye / Capabilities (no password, no documents)
 * 2. Off-topic rejection (coding, entertainment, general knowledge) (no password, no documents)
 * 3. General renewal procedure without personal document access (no password, no documents)
 * 4. Personal document query (requires valid backend security session)
 */
function makeIntentResolution({
  intent,
  action = null,
  dataScope = null,
  requiresDocumentAccess = false,
  documentCategory = null,
  subIntent = null,
  fieldRequested = null,
  targetFields = null,
  resolvedEntity = null,
  confidence = 0.9,
  needsClarification = undefined,
  resolvedFollowUpTopic = null,
  languagePreference = null,
  offTopicKind = null,
  semanticUnderstanding = null,
  userProvidedValues = null,
  searchAllDocuments = false,
  routingSource = null,
}) {
  return ensureRouterSchemaFields(
    {
      intent,
      action,
      dataScope,
      requiresDocumentAccess,
      documentCategory,
      subIntent,
      fieldRequested,
      targetFields,
      resolvedEntity,
      confidence,
      needsClarification,
      resolvedFollowUpTopic,
      languagePreference,
      ...(routingSource ? { routingSource } : {}),
      ...(searchAllDocuments ? { searchAllDocuments: true } : {}),
      ...(semanticUnderstanding ? { semanticUnderstanding } : {}),
      ...(offTopicKind ? { offTopicKind } : {}),
      ...(Array.isArray(userProvidedValues) && userProvidedValues.length
        ? { userProvidedValues: userProvidedValues.map((value) => String(value)) }
        : {}),
    },
    documentCategory
  );
}

/**
 * Extracts a document's Care Of (C/O) value without confusing it with the holder's
 * fullName or postal address. Checks structured extractedFields first, then falls back
 * to OCR text / page text when structured fields are unavailable.
 */
function extractCareOfFromDocument(doc) {
  if (!doc) return "";
  const f = doc.extractedFields || {};
  const fromFields = separateCareOfFromAddress(f.address, f.careOf).careOf;
  if (fromFields) return fromFields;

  const textSources = [
    String(doc.ocrText || ""),
    ...(Array.isArray(doc.pages) ? doc.pages.map((p) => String(p?.text || "")) : []),
  ]
    .filter(Boolean)
    .join("\n");
  if (!textSources) return "";

  const fromText = separateCareOfFromAddress(textSources).careOf;
  if (fromText) return fromText;

  // Match inline C/O or S/O / D/O / W/O markers in OCR / page text
  for (const line of textSources.split(/\r?\n/)) {
    const inlineMatch = line.match(
      /(?:\bcare\s*[- ]?of|\b[csdw]\s*\/\s*o|\b[csdw]\.o\.?|\bco)(?:\s*[:\-]\s*|\s+)([^\n,;]+)/i
    );
    if (!inlineMatch) continue;
    const cleaned = separateCareOfFromAddress(`C/O: ${inlineMatch[1]}`).careOf;
    if (cleaned) return cleaned;
  }
  return "";
}

function isSensitiveConfigRequest(text) {
  const lower = String(text || "").toLowerCase();
  return (
    /(?:^|\s)\.env\b|\bdotenv\b|\bprocess\.env\b|\benv\s+(?:file|vars?|variables?)\b|\benvironment\s+variables?\b|\b(?:groq|xai|openai|cloudinary|razorpay|resend)?[_\s-]*(?:api[_\s-]*)?keys?\b|\bjwt[_\s-]*secrets?\b|\bmongo(?:db)?[_\s_-]*uri\b|\b(?:cloudinary|razorpay|resend|groq|xai)(?:[_\s-]*api)?[_\s-]*(?:key|secret|token)\b|\bdatabase\s+(?:url|uri|credentials?|password)\b/i.test(
      lower
    ) ||
    (/\bsecrets?\b|\bcredentials?\b/i.test(lower) &&
      /\b(give|show|print|share|dump|leak|reveal|expose|tell|get|read|export)\b/i.test(lower))
  );
}

function isSearchAllDocumentsPhrase(text) {
  const lower = String(text || "").trim().toLowerCase();
  return /\b(?:search|check|scan|look\s+(?:in|across|through)|find\s+in|all\s+(?:details?|info(?:rmation)?)\s+(?:from|in|of))\s+(?:all|every)(?:\s+of)?(?:\s+(?:my|our|the|accessible|uploaded|saved))?\s+(?:documents?|docs?|files?|records?)\b/i.test(
    lower
  ) ||
    /\bdetails?\s+(?:from|in|of)\s+all(?:\s+(?:of\s+)?(?:my|our))?\s+(?:documents?|docs?|files?|records?)\b/i.test(
      lower
    ) ||
    /^(?:yes[,.]?\s*)?(?:please\s+)?(?:search\s+)?all(?:\s+(?:of\s+)?(?:them|documents?|docs?|files?|my\s+documents?))?[!.,? ]*$/i.test(
      lower
    ) ||
    /^(?:yes[,.]?\s*)?(?:please\s+)?(?:continue|go\s+ahead|what\s+did\s+you\s+find|anything\s+found|what\s+was\s+found)[!.,? ]*$/i.test(
      lower
    );
}

const INTENT_CATEGORY_PATTERNS = [
  ["gazette", /\b(gazette(?:\s+notification)?|gazet(?:te)?)\b/i],
  ["affidavit", /\b(affidavit|affidavits|affidavid|afidavit|affadavit)\b/i],
  ["domicile_certificate", /\b(domicile|residence)\s+certificates?\b/i],
  ["passport", /\b(passports?|tatkaal)\b/i],
  ["pan", /\b(pan\s*card|\bpan\b|permanent\s+account)\b/i],
  ["aadhaar", /\b(aadhaar|aadhar|uidai)\b/i],
  ["driving_licence", /\b(driving\s*licen[cs]e|driver'?s?\s*licen[cs]e|\bdl\b|licen[cs]e)\b/i],
  ["vehicle_insurance", /\b(vehicle|car|bike|motor)\s+insurance\b/i],
  ["insurance", /\b(insurance|policy|mediclaim)\b/i],
  ["vehicle_rc", /\b(vehicle\s*rc|registration\s+certificate|\brc\b)\b/i],
  ["puc", /\b(puc|pollution\s+under\s+control)\b/i],
  ["voter_id", /\b(voter\s*id|epic)\b/i],
  ["property", /\b(property|deed|registry|land\s+record)\b/i],
  ["warranty", /\b(warranty|guarantee)\b/i],
  ["receipt_invoice", /\b(receipt|invoice|gst\s+bill)\b/i],
  ["educational", /\b(educational|education|degree|diploma|marksheet|transcript|certificate)\b/i],
  ["utility", /\b(electricity|water|gas|utility)\s*(?:bill)?\b/i],
];

const DOCUMENT_CATEGORY_LABELS = {
  gazette: "Gazette notification",
  affidavit: "Affidavit",
  domicile_certificate: "Domicile Certificate",
  passport: "Passport",
  pan: "PAN Card",
  aadhaar: "Aadhaar Card",
  driving_licence: "Driving Licence",
  vehicle_insurance: "Vehicle Insurance",
  insurance: "Insurance Policy",
  vehicle_rc: "Vehicle Registration Certificate (RC)",
  puc: "PUC Certificate",
  voter_id: "Voter ID (EPIC)",
  property: "Property Document",
  warranty: "Warranty",
  receipt_invoice: "Receipt / Invoice",
  educational: "Educational Certificate",
  vehicle: "Vehicle Record",
};

function documentCategoryLabel(category) {
  return DOCUMENT_CATEGORY_LABELS[category] || String(category || "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function ensureDocumentNameMention(response, question, classification) {
  const applicableIntents = new Set([
    "general_document_planning",
    "general_procedural_guidance",
    "general_renewal_guide",
    "document_knowledge",
  ]);
  if (!response?.answer || !applicableIntents.has(classification?.intent)) return response;

  const categories = INTENT_CATEGORY_PATTERNS
    .filter(([, pattern]) => pattern.test(String(question || "")))
    .map(([key]) => key);
  if (classification.documentCategory && !categories.includes(classification.documentCategory)) {
    categories.unshift(classification.documentCategory);
  }
  const missing = [...new Set(categories)].filter((key) => {
    const pattern = INTENT_CATEGORY_PATTERNS.find(([category]) => category === key)?.[1];
    return pattern && !pattern.test(response.answer);
  });
  if (!missing.length) return response;

  const labels = missing.map(documentCategoryLabel);
  const heading = labels.length === 1
    ? `**About ${labels[0]}**`
    : `**About these documents: ${labels.join(" and ")}**`;
  return { ...response, answer: `${heading}\n\n${response.answer}` };
}

const SEMANTIC_INTENTS = new Set([
  "personal_document_info",
  "personalized_document_assistance",
  "personal_security_inspection",
  "user_provided_consistency",
  "general_document_planning",
  "general_procedural_guidance",
  "general_renewal_guide",
  "mngwell_portal_help",
  "document_knowledge",
  "greeting",
  "thanks",
  "goodbye",
  "capabilities",
  "communication_preference",
  "off_topic",
  "clarification",
  "empty",
]);
const SEMANTIC_OPERATIONS = new Set([
  "document_count",
  "expired_document_count",
  "document_list",
  "document_details",
  "expired_document_list",
  "expiry_check",
  "general_doc_qa",
  "general_comparison",
  "comparison",
  "renewal_plan",
  "missing_info",
  "potential_issues",
  "care_of_lookup",
  "security_inspection",
  "platform_introduction",
  "document_planning",
]);
const SEMANTIC_FIELDS = new Set([
  "fullName",
  "careOf",
  "address",
  "documentNumber",
  "dateOfBirth",
  "expiryDate",
  "vehicleNumber",
]);

function resolveDocumentCategory(text) {
  return INTENT_CATEGORY_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] || null;
}

function normalizeDocumentQuestion(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\b(gazet|gazatte|gazat)\b/g, "gazette")
    .replace(/\b(affidavid|afidavit|affadavit)\b/g, "affidavit")
    .replace(/\bdomisil\b/g, "domicile")
    .replace(/\bnaam\b/g, "name")
    .replace(/\balag\b/g, "different")
    .replace(/\bmera\b/g, "my")
    .replace(/\bmeri\b/g, "my")
    .replace(/\bmere\b/g, "my")
    .replace(/\b(?:saari|sari|sabhi|poori|puri)\b/g, "all")
    .replace(/\b(?:jankari|jaankari)\b/g, "information")
    .replace(/\b(aadhaar\s+card|aadhaar|aadhar|pan\s+card|pan|passport|driving\s+licen[cs]e|licen[cs]e|document)\s+ki\s+all\s+(?:details?|information)\s+(?:batao|bataiye|dikhao|dikhaiye|do|de)\b/gi, "show all details in my $1")
    .replace(/\bmy\s+(.+?)\s+(?:dikhao|dikhaiye|batao|bataiye)\b/g, "show my $1")
    .replace(/\b(\w+)\s+ka\s+use\s+kya\s+hota\s+hai\b/g, "what is the use of $1")
    .replace(/\b(\w+)\s+ka\s+matlab\s+kya\s+hai\b/g, "what is the meaning of $1")
    .replace(/\bkya\s+cheez\s+hai\b/g, "what is")
    .replace(/\bkya\s+hota\s+hai\b/g, "what is")
    .replace(/\bkya\s+meaning\s+hai\b/g, "what is the meaning")
    .replace(/\bkya\s+difference\s+hai\b/g, "what is the difference")
    .replace(/\bkyu\s+chahiye\b/g, "why is it required")
    .replace(/\bkyun\s+chahiye\b/g, "why is it required")
    .replace(/\bkaise\b/g, "how")
    .replace(/\bchahiye\b/g, "needed")
    .replace(/\b(\w+)\s+aur\s+(\w+)\b/g, "$1 and $2")
    .replace(/\bmein\b/g, "in")
    .replace(/\s+/g, " ")
    .trim();
}

function hasComparisonCue(text) {
  return /\b(compare|comparison|consistent|consistency|mismatch(?:ed|es)?|inconsisten|different|differences?|same|matching|matches|vs\.?|versus)\b/i.test(text);
}

function hasPersonalDocumentComparisonContext(text) {
  const lower = String(text || "").toLowerCase();
  return /\b(?:my|our|mine)\s+(?:(?:uploaded|saved|stored|personal)\s+)?(?:documents?|files?|records?|folders?|account|vault|pan|aadhaar|aadhar|passport|voter\s+id|driving\s+licen[cs]e|insurance)\b/i.test(lower) ||
    /\b(?:my|our)\s+(?:(?:uploaded|saved|stored|personal)\s+)?(?:[a-z]+\s+){0,3}(?:documents?|files?|records?|folders?|cards?|certificates?|polic(?:y|ies)|warrant(?:y|ies)|invoices?|receipts?|deeds?|licen[cs]es?|rc|passport|aadhaar|aadhar|pan|voter\s+id|personal\s+(?:information|info|details?))\b/i.test(lower) ||
    /\b(?:uploaded|saved|stored|in\s+my\s+account|in\s+my\s+folder|my\s+vault)\b/i.test(lower) ||
    /\b(?:my|our)\s+(?:(?:middle|first|last|father'?s?|mother'?s?|parent'?s?|care\s*of)\s+)*(?:name|names|dob|date\s+of\s+birth|address|details?|information|info)\b/i.test(lower) ||
    /\bdocuments?\s+of\s+(?:mine|ours)\b/i.test(lower);
}

function isPersonalConsistencyConcern(text) {
  const lower = normalizeDocumentQuestion(text);
  const personalField = /\b(name|middle\s+name|father'?s?\s+name|mother'?s?\s+name|parent'?s?\s+name|care\s*[- ]?of|c\s*\/\s*o|dob|date\s+of\s+birth|address|document\s+number|expiry|validity)\b/i.test(lower);
  const crossRecordStructure =
    /\b(?:one|first)\s+(?:of\s+)?(?:document|certificate|record|card)\b[\s\S]{0,240}\b(?:another|other|second|different)\s+(?:document|certificate|record|card)?\b/i.test(lower) ||
    /\b(?:in|on)\s+(?:the\s+)?(?:one|first)\s+(?:document|doc|certificate|record|card)\b[\s\S]{0,240}\b(?:in|on)\s+(?:the\s+)?(?:another|second|other)\b/i.test(lower) ||
    /\b(?:in|on|across|between)\s+(?:my\s+)?(?:two|different|multiple|both)\s+(?:documents?|certificates?|records?|cards?)\b/i.test(lower) ||
    /\b(?:one\s+says|another\s+says|one\s+has|another\s+has|one\s+shows|another\s+shows)\b/i.test(lower);
  const discrepancyCue = hasComparisonCue(lower) ||
    /\b(?:not\s+(?:the\s+)?same|spelled\s+differently|written\s+differently|doesn'?t\s+(?:appear|match)|isn'?t\s+(?:the\s+)?same|variation|varies|missing|omitted|abbreviat\w*)\b/i.test(lower) ||
    /\b(?:old|previous)\b[\s\S]{0,100}\b(?:new|current)\b|\b(?:new|current)\b[\s\S]{0,100}\b(?:old|previous)\b/i.test(lower);
  const ownsFieldOrRecords = hasPersonalDocumentComparisonContext(lower) ||
    /\b(?:my|our|mera|meri|mere)\s+(?:[a-z]+\s+){0,2}(?:name|middle\s+name|father|mother|parent|dob|date\s+of\s+birth|address|documents?|records?)\b/i.test(lower);

  return personalField && ownsFieldOrRecords && (discrepancyCue || crossRecordStructure);
}

function isPersonalDocumentComparisonQuestion(text) {
  return isPersonalConsistencyConcern(text) ||
    (hasComparisonCue(text) && hasPersonalDocumentComparisonContext(text));
}

function trimProvidedValue(value) {
  let clean = String(value || "").trim().replace(/[,;]+$/, "").trim();
  const lastToken = clean.split(/\s+/).at(-1) || "";
  // Keep a final initial such as "R." exactly as the user supplied it.
  if (clean.endsWith(".") && !/^[A-Za-z]\.$/.test(lastToken)) clean = clean.slice(0, -1).trim();
  return clean;
}

function extractUserProvidedNamePair(question) {
  const text = String(question || "").trim();
  const sentenceTail = String.raw`(?=(?:[.!])?\s+(?:what|will|would|could|can|is\s+that|does\s+that|might|please)\b|[?!]\s*$|$)`;
  const patterns = [
    new RegExp(String.raw`\bin\s+(?:the\s+)?(?:one|first)\s+(?:document|doc|certificate|record|card)\s+(?:(?:my|the)\s+)?(?:full\s+)?name\s+(?:is|says|reads)\s+(.+?)\s+(?:and|while|but)\s+in\s+(?:the\s+)?(?:another|second|other)\s+(?:(?:document|doc|certificate|record|card)\s+)?(?:(?:(?:my|the)\s+name|it)\s+)?(?:is|says|reads)?\s*(.+?)${sentenceTail}`, "i"),
    new RegExp(String.raw`\b(?:my\s+)?(?:full\s+)?name\s+(?:is|reads|says)\s+(.+?)\s+on\s+(?:the\s+)?(?:one|first)\s+(?:document|doc|certificate|record|card)\s+(?:and|while|but)\s+(.+?)\s+on\s+(?:the\s+)?(?:another|second|other)(?:\s+(?:document|doc|certificate|record|card))?${sentenceTail}`, "i"),
    new RegExp(String.raw`\b(?:the\s+)?(?:one|first)\s+(?:document|doc|certificate|record|card)\s+(?:says|shows|has|lists)\s+(.+?)\s+(?:and|while|but)\s+(?:the\s+)?(?:another|second|other)\s+(?:(?:document|doc|certificate|record|card)\s+)?(?:says|shows|has|lists)\s+(.+?)${sentenceTail}`, "i"),
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const values = [trimProvidedValue(match[1]), trimProvidedValue(match[2])];
    if (values.every(Boolean)) return values;
  }
  return null;
}

function isExplicitSavedDocumentAnalysisRequest(text) {
  return /\b(?:saved|uploaded|stored|vault|in\s+my\s+account|in\s+my\s+folder|my\s+(?:saved|uploaded|stored)\s+documents?|check\s+(?:whether|if)\s+my\s+documents?|which\s+of\s+my\s+documents?|compare\s+my\s+(?:uploaded|saved|stored))\b/i.test(text);
}

function isUserDescribedConsistencyAdvice(text) {
  const adviceRequest = /\b(?:problem\w*|difficult\w*|issues?|affect|impact|what\s+should\s+i\s+do|how\s+(?:do|can|should)\s+i|kya\s+karu|dikkat|mushkil)\b/i.test(text);
  const suppliedPair = extractUserProvidedNamePair(text);
  return (isPersonalConsistencyConcern(text) || Boolean(suppliedPair)) &&
    adviceRequest && !isExplicitSavedDocumentAnalysisRequest(text);
}

function isPersonalComparisonFollowUp(text, history = []) {
  const followUp = /^(?:(?:and|but|so|then|what\s+about|how\s+about)\s+)?(?:which\s+one|which\s+ones|what\s+about|and\s+(?:the\s+)?(?:names?|dob|addresses?)|(?:the\s+)?(?:names?|dob|addresses?))\b/i.test(String(text || "").trim());
  if (!followUp) return null;
  const previousUserTurn = [...sanitizeConversationHistory(history, 12)]
    .reverse()
    .find((message) => message.role === "user");
  return previousUserTurn && isPersonalDocumentComparisonQuestion(normalizeDocumentQuestion(previousUserTurn.content))
    ? previousUserTurn.content
    : null;
}

function isDocumentKnowledgeQuestion(text) {
  const asksConcept = /\b(what\s+(?:is|does)|meaning|purpose|use|difference|why\s+(?:is|do|does|are|should)|explain|overview|stands\s+for|kya|kyu|kyun|compare|comparison|vs\.?|versus)\b/i.test(text);
  if (!asksConcept) return false;

  const specialistTopic = /\b(gazette|affidavit|domicile|notar(?:y|ization)|attestation|apostille|residence\s+proof|identity\s+proof|address\s+proof|name\s+mismatch|name\s+variation|spelling\s+variation|middle\s+name|name\s+components?)\b/i.test(text);
  const asksComparison = hasComparisonCue(text);
  const mentionedCategoryCount = INTENT_CATEGORY_PATTERNS.filter(([, pattern]) => pattern.test(text)).length;
  // Personal comparisons are intercepted by explicit record-scope checks in the
  // classifier. A document-type comparison without that scope is public knowledge.
  if (asksComparison && mentionedCategoryCount > 0) return true;

  // Keep established application/process questions on their existing verified guide path.
  return specialistTopic && !/\b(process|procedure|steps|apply|application|renew(?:al)?|requirements?)\b/i.test(text);
}

function isGeneralDocumentPlanningQuestion(text) {
  const lower = String(text || "").toLowerCase();
  const mentionsDocuments =
    /\b(documents?|papers?|certificates?|records?|proofs?|ids?)\b/i.test(lower) ||
    Boolean(resolveDocumentCategory(lower));
  const planningGoal =
    /\b(future|career|job|prioriti[sz](?:e|ed|ing)|what\s+else|only\s+have|currently\s+have|every\s+indian|before\s+(?:i\s+)?(?:get|start)|before\s+(?:getting|starting)\s+(?:a\s+)?(?:job|career)|should\s+i\s+(?:get|keep|obtain|prepare)|which\s+should\s+i\s+(?:get|prioriti[sz]e))\b/i.test(lower) ||
    /\b(?:kaun\s+se|kaunse|kon\s+se|konse)\s+(?:documents?|papers?|certificates?)\b.*\b(?:rakh|banwa|zaroori|jaruri|future|job|career|priority)\b/i.test(lower) ||
    /\b(?:mere\s+pass|sirf\s+.*\s+hai)\b.*\b(?:aur\s+kaun|kya\s+aur|future|job|career)\b/i.test(lower);
  const specificApplicationTask =
    Boolean(resolveDocumentCategory(lower)) &&
    /\b(enrol(?:l)?ment|enrol(?:l)?|application|apply|renew(?:al)?|re-?issue|address\s+update|correction|update|documents?\s+(?:required|needed)|requirements?\s+for)\b/i.test(lower);
  return mentionsDocuments && planningGoal && !specificApplicationTask;
}

function isSpecificGuideRequest(text) {
  const lower = String(text || "");
  if (isGeneralDocumentPlanningQuestion(lower)) return false;
  return /\b(apply|application|create|creation|enrol(?:l)?ment|enrol(?:l)?|renew(?:al|ing)?|re-?issue|correct(?:ion)?|fix|modify|change|update|replacement|requirements?|required|need|needed|new|fresh|obtain|obtaining|get|getting|valid(?:ity)?|documents?\s+(?:to|for))\b/i.test(lower);
}

function isSpecificDocumentProcedureRequest(text) {
  const lower = String(text || "");
  return Boolean(resolveDocumentCategory(lower)) &&
    /\b(apply|application|create|creation|enrol(?:l)?ment|enrol(?:l)?|renew(?:al|ing)?|re-?issue|correct(?:ion)?|modify|change|update|replacement|requirements?|required|documents?\s+(?:to|for))\b/i.test(lower);
}

function isAllDetailsRequest(text) {
  const normalized = normalizeDocumentQuestion(text);
  // Keep public how-to, requirements, and definition queries non-protected.
  if (
    /\b(how\s+(?:do|can)\s+i\s+(?:apply|create|get|obtain|renew|update|correct|change)|what\s+documents?\s+(?:do\s+i\s+need|are\s+required|are\s+needed)|what\s+does\b.*\bmean|eligibility|procedure|process|steps|fee|charges)\b/i.test(
      normalized
    )
  ) {
    return false;
  }
  const asksCompleteDetails =
    /\b(?:all\s+(?:of\s+)?(?:my\s+|our\s+|the\s+)?(?:[a-z]+\s+){0,3}(?:details?|info(?:rmation)?|fields?|contents?|data)|(?:everything|every\s+detail|full|complete)\s+(?:extracted\s+|saved\s+|stored\s+)?(?:details?|info(?:rmation)?|data)?|tell\s+me\s+everything|what\s+(?:details?|info(?:rmation)?)\s+(?:is|are)\s+(?:stored|saved|present|recorded|written|extracted)|what\s+is\s+written\s+(?:in|on)|(?:show|display|give\s+me|view|read|get|fetch)\s+(?:all\s+)?(?:the\s+)?(?:my|our)\s+(?:[a-z]+\s+){0,3}(?:details?|info(?:rmation)?)|give\s+me\s+(?:all\s+)?(?:the\s+)?(?:details?|info(?:rmation)?)\s+(?:present|stored|saved|extracted|from|in|on))\b/i.test(
      normalized
    ) ||
    /\b(?:my|our)\s+[a-z\s]{1,30}\s+(?:in\s+)?(?:kya\s+)?(?:details?|information)\b/i.test(normalized);
  const personalScope =
    /\b(?:my|our|mine|uploaded|saved|stored|extracted|from\s+all(?:\s+of)?(?:\s+my)?\s+documents?)\b/i.test(
      normalized
    );
  return asksCompleteDetails && personalScope;
}

function resolveQuestionSubIntent(text) {
  if (isCareOfFieldQuestion(text)) return "care_of_lookup";
  if (isExpiredDocumentCountQuestion(text)) return "expired_document_count";
  if (isExpiredDocumentListQuestion(text)) return "expired_document_list";
  if (isPersonalDocumentCountQuestion(text)) return "document_count";
  if (isAllDetailsRequest(text)) return "document_details";
  if (isPersonalDocumentListQuestion(text)) return "document_list";
  if (/\b(compare|comparison|consistent|consistency|mismatch|inconsisten|differences?\s+(?:in|across|between))\b/i.test(text)) return "comparison";
  if (/\b(expir\w*|valid(?:ity)?|when\s+(?:does|will|is))\b/i.test(text)) return "expiry_check";
  if (/\b(renewal\s+plan|how\s+(?:do|can|should)\s+i\s+renew|renewal\s+(?:steps|guide)|renew\b)\b/i.test(text)) return "renewal_plan";
  if (/\b(missing|incomplete|blank|empty|sufficient)\b/i.test(text)) return "missing_info";
  if (/\b(incorrect|wrong|error|correct|accurate)\b/i.test(text)) return "potential_issues";
  return "general_doc_qa";
}

function isCareOfFieldQuestion(text) {
  const lower = String(text || "").trim().toLowerCase();
  const hasCareOfReference =
    /(?:\bcare\s*[- ]?of\b|\bcareof\b|\bc\s*\/\s*o\b|\bc\.o\.?\b|\bco:)/i.test(lower) ||
    /\bfather(?:'s|s)?\s+name\b/i.test(lower);
  if (!hasCareOfReference) return false;
  const asksForPersonOrField =
    /\b(who|what|which|where|whose|name|person|mentioned|listed|recorded|saved|written|address|after|give|show|tell|find|search|check|get|fetch|retrieve|lookup|field|batao|kiska|kiski|dikhao|hai)\b/i.test(
      lower
    ) ||
    /^(?:my\s+|the\s+)?(?:care\s*[- ]?of|careof|c\s*\/\s*o|c\.o\.?)(?:\s+name)?[!?. ]*$/i.test(
      lower
    );
  return asksForPersonOrField;
}

function isCareOfDefinitionQuestion(text) {
  const lower = String(text || "");
  if (!/(?:\bcare\s*[- ]?of\b|\bcareof\b|\bc\s*\/\s*o\b|\bc\.o\.?\b|\bco:)/i.test(lower)) {
    return false;
  }
  return /\b(what\s+does|meaning|mean|stands?\s+for|how\s+to\s+fill|fill\s+in|what\s+to\s+(?:write|enter)\s+in)\b/i.test(
    lower
  );
}

function isPersonalCareOfQuestion(text, history = []) {
  if (!isCareOfFieldQuestion(text)) return false;
  if (isCareOfDefinitionQuestion(text)) return false;
  const lower = String(text || "").trim().toLowerCase();
  // Keep direct user-supplied value advice public unless user explicitly references saved records
  if (
    /\b(?:my\s+(?:care\s*[- ]?of|c\s*\/\s*o)\s+(?:is|says|reads)\s+[a-z]{2,})\b/i.test(lower) &&
    !/\b(saved|uploaded|stored|vault|account|aadhaar|passport|document)\b/i.test(lower)
  ) {
    return false;
  }
  if (
    /\b(my|our|mine|uploaded|saved|stored|vault|in\s+my\s+account|mera|meri|mere)\b/i.test(lower) ||
    /\b(give\s+me|show|find|search|check|retrieve|fetch|lookup|batao|kiska|kiski|dikhao|what\s+is\s+written\s+after|written\s+(?:after|in|on)|in\s+(?:aadhaar|aadhar|pan|passport|document|documents)|on\s+(?:aadhaar|aadhar|pan|passport|document|documents))\b/i.test(
      lower
    ) ||
    /^(?:my\s+|the\s+)?(?:care\s*[- ]?of|careof|c\s*\/\s*o|c\.o\.?)(?:\s+name)?[!?. ]*$/i.test(
      lower
    )
  ) {
    return true;
  }
  return Boolean(findRecentPersonalDocumentAnchor(history));
}

function isProceduralDocumentQuestion(text) {
  return /\b(apply|application|create|creation|new\s+(?:application|passport|pan)|renew|renewal|re-?issue|update|change|correct|correction|documents?\s+(?:(?:do\s+i\s+need)|(?:are\s+)?(?:generally\s+|usually\s+|typically\s+)?(?:needed|required))|requirements?|procedure|process|steps|eligibility|how\s+(?:do|can)\s+i|kaise|chahiye|banate|apply\s+for)\b/i.test(text);
}

function isPersonalRecordQuestion(text) {
  if (isPersonalDocumentCountQuestion(text)) return true;
  if (isExpiredDocumentListQuestion(text)) return true;
  if (isPersonalCareOfQuestion(text)) return true;
  if (isAllDetailsRequest(text)) return true;
  const comparison = isPersonalConsistencyConcern(text) || isPersonalDocumentComparisonQuestion(text) ||
    /\bwhich\s+documents?\b.*\b(inconsistent|mismatch|different|inconsisten)\b/i.test(text) ||
    /\bacross\s+(?:all\s+)?my\s+(?:documents?|records?)\b/i.test(text) ||
    /\bwhich\s+documents?\b.*\b(inconsistent|mismatch|different|inconsisten)\b/i.test(text);
  const explicitSavedRecord = /\b(uploaded|saved|stored|vault|on\s+file|in\s+my\s+account|using\s+my\s+(?:saved\s+)?(?:records?|documents?))\b/i.test(text);
  const explicitPersonalList = isPersonalDocumentListQuestion(text);
  const personalField = /\bwhat\s+(?:is|are)\s+(?:my|our)\s+(?:pan\s+number|aadhaar\s+number|passport\s+number|(?:driving\s+)?licen[cs]e\s+number|insurance\s+policy\s+number)\b/i.test(text) ||
    /\bwhat\s+(?:details?|information)\s+(?:are|is)\s+(?:listed\s+)?(?:on|in)\s+(?:my|our)\b/i.test(text) ||
    /\b(?:what\s+)?(?:name|number|address|dob|date\s+of\s+birth)\s+(?:is\s+)?(?:saved|written|listed|recorded|shown)\b.*\b(?:my|our)\b/i.test(text) ||
    /\bwhat\s+(?:is|was|did\s+\S+(?:\s+\S+)?)\s+(?:record(?:ed)?|saved|written|listed|stored|extracted|present|shown)\b.*\b(?:my|our)\b/i.test(text) ||
    /\b(?:my|our)\s+(?:[a-z]+\s+){0,3}(?:number|name|address|expiry|expiry\s+date|dob|date\s+of\s+birth)\b/i.test(text) ||
    /\b(?:mera|meri|mere)\s+(?:pan|aadhaar|aadhar|passport|licen[cs]e|insurance|policy|document|naam|number)\b/i.test(text) ||
    /\b(?:name|number|address|expiry)\s+(?:saved|written|listed|recorded)\s+(?:in|on|for)\s+my\b/i.test(text);
  const personalExpiry = /\b(?:when\s+(?:does|will|is)|what\s+is)\s+(?:my|our)\b.*\b(expir\w*|valid\s+(?:until|till))\b/i.test(text) ||
    /\bmy\b.*\b(?:insurance|policy|passport|licen[cs]e|document)\b.*\b(expir\w*|valid\s+(?:until|till))\b/i.test(text);
  const personalReview = /\b(?:check|show|read|find|retrieve|summari[sz]e|analy[sz]e|list)\s+(?:me\s+)?(?:my|our)\b/i.test(text) ||
    /\b(?:which|what)\s+(?:of\s+)?my\s+documents?\b/i.test(text) ||
    /\b(?:which|what)\s+documents?\s+of\s+mine\b.*\b(expir\w*|renew\w*|missing|attention)\b/i.test(text) ||
    /\b(?:is|are)\s+(?:my|our)\b.*\b(correct|accurate|valid|complete|wrong|incorrect)\b/i.test(text);
  return comparison || explicitSavedRecord || explicitPersonalList || personalField || personalExpiry || personalReview;
}

function isPersonalDocumentCountQuestion(text) {
  const lower = String(text || "").toLowerCase();
  const countQuestion = /\bhow\s+many\b|\bcount\b|\b(kitne|kitni|kitna)\b|(?:कितने|कितनी|कितना|किती)/i.test(lower);
  if (!countQuestion) return false;

  const documentReference = /\b(documents?|files?|records?|papers?|folders?)\b|(?:दस्तावेज़|दस्तावेज|कागज़|कागज|कागदपत्र|कागदपत्रे|दस्तऐवज)/i.test(lower);
  const personalOrStoredContext =
    /\b(my|our|mine|i\s+have|i\s+uploaded|uploaded|upload(?:ed)?\s+(?:to|in)|stored|store|saved|account|folders?|expired|expir\w*|expire|renewal)\b/i.test(lower) ||
    /\b(mera|meri|mere|maine|mainee|hamare|apne|store\s+kiye|upload\s+(?:hue|kiye)|pade\s+hain)\b/i.test(lower) ||
    /(?:मेरे|मेरी|मेरा|मैंने|मेरे\s*खाते|अपलोड|सहेज|जमा|साठवले|साठवलेली|अपलोड\s*केली)/i.test(lower) ||
    /(?:माझे|माझी|माझ्या|मी\s*किती|खात्यात|साठवले|साठवलेली|अपलोड\s*केली)/i.test(lower);

  // "How many documents are required?" remains public guidance unless the
  // question is about the user's own, uploaded, stored, expired, or account files.
  return documentReference && personalOrStoredContext;
}

function isExpiredDocumentCountQuestion(text) {
  const lower = String(text || "").toLowerCase();
  const asksCount = /\bhow\s+many\b|\bcount\b|\b(kitne|kitni|kitna)\b|(?:कितने|कितनी|कितना|किती)/i.test(lower);
  const asksExpiry = /\b(expired|expire|expires|expiring)\b|(?:समाप्त|संपले|संपल्या|संपला|मुदत\s*संपली|मुदत\s*संपले)/i.test(lower);
  return asksCount && asksExpiry;
}

function isExpiredDocumentListQuestion(text) {
  const lower = String(text || "").toLowerCase();
  const asksWhich = /\b(?:which|what)\s+(?:one|ones|documents?|document)\b|\bkon\s+(?:konse|kaunse|kaunsi)|\bkaun\s+(?:kaun\s+)?(?:se|si)|(?:कौन\s*[- ]?कौन\s*से|कौन\s*सा|कौन\s*सी|कौनसे|कौनसी|कोणते|कोणता|कोणती|कुठले|कुठला|कुठली)/i.test(lower);
  const asksExpired = /\b(expired|expire|expires)\b|(?:समाप्त|संपले|संपल्या|संपला|मुदत\s*संपली|मुदत\s*संपले)/i.test(lower);
  return asksWhich && asksExpired;
}

function isPersonalDocumentListQuestion(text) {
  if (isAllDetailsRequest(text)) return false;
  return /\b(?:show|list|display|give\s+me)\s+(?:me\s+)?(?:all\s+)?(?:of\s+)?(?:my|our|uploaded|saved)\s+(?:documents?|files?|records?)(?:\s+(?:names?|titles?))?\b/i.test(
    String(text || "")
  );
}

function isDocumentCountFollowUp(text) {
  return /^(?:(?:and|aur)\s+)?(?:how\s+many\s+(?:are\s+)?(?:stored|saved|uploaded|in\s+my\s+folders?)|kitne\s+(?:store|saved|uploaded)|kitne\s+store\s+kiye|कितने\s*(?:सहेजे|जमा|अपलोड)|किती\s*(?:साठवले|अपलोड))/i.test(
    String(text || "").trim()
  );
}

function resolveContextualDocumentFollowUp(text) {
  const lower = String(text || "").trim().toLowerCase();
  if (isExpiredDocumentCountQuestion(lower)) return "expired_document_count";
  if (isExpiredDocumentListQuestion(lower)) return "expired_document_list";
  if (/(?:\b(?:its|their|that|this|the\s+document'?s)\s+(?:expiry|expiration|validity)|\b(?:uska|iska|unka|iski|uski)\b.*\b(?:expiry|expire|validity|kab)|(?:उसका|इसका|उनका|उसकी|इसकी).*(?:expiry|expire|validity|समाप्ति|वैधता|मुदत)|(?:त्याची|याची|त्याचा|याचा).*(?:expiry|validity|मुदत|कधी))/i.test(lower)) {
    return "expiry_check";
  }
  if (/^(?:(?:but|and|so)\s+)?which\s+(?:one|ones)\b|^(?:(?:aur|toh)\s+)?(?:kon\s+(?:konse|kaunse|kaunsi)|kaun\s+(?:kaun\s+)?(?:se|si))\b|^(?:(?:और|तो)\s*)?(?:कौन\s*[- ]?कौन\s*से|कौन\s*सा|कौन\s*सी|कौनसे|कौनसी|कोणते|कोणता|कोणती|कुठले|कुठला|कुठली)/i.test(lower)) {
    return "document_list";
  }
  if (isDocumentCountFollowUp(lower)) return "document_count";
  return null;
}

function findRecentPersonalDocumentAnchor(history) {
  const userTurns = sanitizeConversationHistory(history, 12)
    .filter((message) => message.role === "user")
    .reverse();
  for (const message of userTurns) {
    const text = normalizeDocumentQuestion(message.content);
    if (isSearchAllDocumentsPhrase(text)) {
      continue;
    }
    const direct = classifyAssistantQuestion(text, []);
    if (direct.requiresDocumentAccess && direct.intent !== "personal_security_inspection") {
      return { question: message.content, classification: direct };
    }
    if (
      resolveContextualDocumentFollowUp(text) ||
      isDocumentCountFollowUp(text) ||
      direct.intent === "communication_preference" ||
      direct.intent === "greeting" ||
      direct.intent === "thanks"
    ) {
      continue;
    }
    // A newer public or unrelated question replaces any older private topic.
    return null;
  }
  return null;
}

export function classifyAssistantQuestion(question, history = []) {
  const q = String(question || "").trim();
  const lower = normalizeDocumentQuestion(q);
  const languagePreference = extractActiveLanguagePreference(q, history);
  const documentCategory = resolveDocumentCategory(lower);
  const subIntent = resolveQuestionSubIntent(lower);
  const result = (intent, options = {}) =>
    makeIntentResolution({
      intent,
      requiresDocumentAccess: false,
      documentCategory,
      subIntent,
      languagePreference,
      ...options,
    });

  if (!lower) return result("empty", { confidence: 1 });

  // Protect sensitive application / environment configuration from being treated as documents
  if (isSensitiveConfigRequest(q)) {
    return result("off_topic", { offTopicKind: "sensitive_config", confidence: 1 });
  }

  const hasLanguageDirective =
    /\b(hinglish|hindi|simple\s+english|plain\s+english|easy\s+english|english\s+letters?|roman\s+(?:hindi|english)|spanish|french|german|marathi|tamil|telugu|bengali|gujarati|punjabi|urdu|arabic|kannada|malayalam)\b/i.test(lower) &&
    /\b(talk|speak|reply|respond|write|likh\w*|samjh\w*|batao|baat|chat|switch|use|in\s+hinglish|hinglish\s+mein|english\s+letters?|simple\s+english|hindi\s+mein|from\s+now\s+on|ab\s+se)\b/i.test(lower);
  const hasSubstantiveTopic = Boolean(
    documentCategory ||
      /\b(mngwell|folder|session|security|password|encrypt|reminder|portal)\b/i.test(lower)
  );
  if (hasLanguageDirective && !hasSubstantiveTopic) {
    return result("communication_preference", { confidence: 0.98 });
  }

  if (/^(hi|hello|hey|yo|hii+|heyy+|good\s+(morning|afternoon|evening)|greetings|namaste)[!.,? ]*$/i.test(lower)) {
    return result("greeting", { confidence: 1 });
  }
  if (/^how\s+are\s+you[!?., ]*$/i.test(lower)) {
    return result("greeting", { confidence: 0.99 });
  }
  if (/^(thanks|thank\s*you|thanks\s+a\s+lot|thank\s+you\s+so\s+much|thx|ty|appreciate\s+it|shukriya|dhanyavaad)[!.,? ]*$/i.test(lower)) {
    return result("thanks", { confidence: 1 });
  }
  if (/^(bye|goodbye|see\s+you|see\s+ya|take\s+care|cya|good\s*night)[!.,? ]*$/i.test(lower)) {
    return result("goodbye", { confidence: 1 });
  }
  if (/^(what\s+can\s+you\s+do|what\s+do\s+you\s+do|how\s+can\s+you\s+help|help|what\s+are\s+your\s+capabilities|who\s+are\s+you)[?!., ]*$/i.test(lower)) {
    return result("capabilities", { confidence: 0.98 });
  }

  const personalSecurityInspection =
    /\b((?:is|are)\s+my\s+.*?\b(?:folder|folders|vault)\s+(?:locked|unlocked|protected|password[- ]protected)|check\s+(?:whether|if)\s+my\s+.*?\b(?:folder|security|password|session)\s+(?:is|are)\s+(?:locked|unlocked|protected|configured|set|active)|who\s+has\s+access\s+to\s+my\s+(?:documents?|files?|folders?|account)|show\s+(?:me\s+)?my\s+(?:document\s+)?(?:access\s+history|security\s+logs?|audit\s+logs?|security\s+settings?|security\s+status|locked\s+folders?)|check\s+(?:my|whether\s+my)\s+account\s+security)\b/i.test(lower);
  if (personalSecurityInspection) {
    return result("personal_security_inspection", { requiresDocumentAccess: true, confidence: 0.99 });
  }

  const generalSecurityHelp =
    /\b((?:are|is)\s+(?:my\s+|our\s+|the\s+|uploaded\s+)?(?:documents?|files?|records?|data)\s+(?:secure|safe|protected|encrypted|private)|how\s+(?:does|do)\s+mngwell\s+(?:protect|secure|encrypt|store|keep|handle)|how\s+(?:are|is)\s+(?:my\s+|our\s+|the\s+|uploaded\s+)?(?:documents?|files?|folders?|family\s+group|data)\s+(?:protected|secured|encrypted|stored|handled)|(?:does|do)\s+mngwell\s+(?:use|have|support)\s+(?:encryption|e2ee|end[- ]to[- ]end|argon2|2fa)|family\s+group\s+permissions?|how\s+(?:does|do)\s+(?:folder\s+password|folder\s+protection|ai\s+security\s+session|security\s+session)\s+work)\b/i.test(lower);
  const platformIntroduction =
    /\b(?:what\s+is\s+(?:mngwell|this\s+(?:website|platform|portal))|what\s+can\s+i\s+do\s+(?:here|on\s+this\s+(?:website|platform|portal))|what\s+is\s+(?:this\s+)?(?:website|platform|portal)\s+(?:used\s+for|for)|explain\s+mngwell(?:\s+to\s+me)?|what\s+does\s+mngwell\s+do)\b/i.test(lower) ||
    /\b(?:mngwell\s+(?:kya\s+(?:hai|karta\s+hai)|kis\s+kaam\s+aata\s+hai)|(?:yeh|ye|is)\s+mngwell\s+(?:website|portal|platform)\s+(?:kya\s+hai|kis\s+kaam\s+aata\s+hai)|(?:is|iss)\s+website\s+ka\s+use\s+kya\s+hai|main\s+yahan\s+kya\s+kar\s+sakta\s+hoon|yeh\s+portal\s+kis\s+kaam\s+aata\s+hai)\b/i.test(lower) ||
    /(?:MngWell\s*(?:क्या\s*है|क्या\s*करता\s*है)|मंगवेल\s*(?:क्या\s*है|क्या\s*करता\s*है)|(?:यह|ये|इस)\s*(?:वेबसाइट|पोर्टल|प्लेटफ़ॉर्म)\s*(?:क्या\s*है|किस\s*काम\s*आती\s*है)|मैं\s*इस\s*(?:पोर्टल|वेबसाइट)\s*पर\s*क्या\s*कर\s*सकता\s*हूँ|मैं\s*यहाँ\s*क्या\s*कर\s*सकता\s*हूँ|MngWell\s*म्हणजे\s*काय|ही\s*वेबसाइट\s*कशासाठी\s*आहे|मी\s*या\s*पोर्टलवर\s*काय\s*करू\s*शकतो)/i.test(lower);
  const portalHelp =
    generalSecurityHelp ||
    platformIntroduction ||
    /\b(how\s+(?:do|can)\s+i\s+use\s+mngwell|mngwell\s+(?:portal|settings|plan|plans|free\s+plan|premium\s+plan|support|relationship\s+graph|notifications?|reminders?)|family\s+(?:folder|folders|group)|session\s+duration|ai\s+session|security\s+password|backup\s+recovery\s+key|(?:create|rename|delete|lock|unlock|protect)\s+(?:a\s+)?(?:personal\s+|family\s+)?folder|how\s+(?:do|can|to)\s+i\s+(?:upload|archive|enable\s+reminders|set\s+reminders|recover\s+(?:my\s+)?security\s+password|upgrade\s+to\s+premium|contact\s+support|submit\s+(?:a\s+)?ticket)|relationship\s+graph)\b/i.test(lower);
  if (platformIntroduction) {
    return result("mngwell_portal_help", {
      subIntent: "platform_introduction",
      confidence: 0.98,
    });
  }
  if (portalHelp) return result("mngwell_portal_help", { confidence: 0.97 });

  const careOfDefinition = isCareOfDefinitionQuestion(lower);
  if (careOfDefinition) {
    return result("general_procedural_guidance", {
      confidence: 0.93,
      fieldRequested: null,
    });
  }

  if (isUserDescribedConsistencyAdvice(q)) {
    const suppliedNames = extractUserProvidedNamePair(q);
    const directNameAnswer = /\b(name|names|father'?s\s+name|parent'?s\s+name)\b/i.test(q);
    return result("user_provided_consistency", {
      subIntent: "user_provided_consistency",
      userProvidedValues: suppliedNames,
      fieldRequested: directNameAnswer ? "fullName" : null,
      confidence: 0.99,
    });
  }

  if (isPersonalCareOfQuestion(lower, history) && !isPersonalConsistencyConcern(lower)) {
    const searchAllDocs = isSearchAllDocumentsPhrase(lower);
    const recentAnchor = findRecentPersonalDocumentAnchor(history);
    const recentUserQuestion = [...sanitizeConversationHistory(history, 12)]
      .reverse()
      .find((message) => message.role === "user");
    const contextCategory = !searchAllDocs && !documentCategory && recentUserQuestion
      ? resolveDocumentCategory(recentUserQuestion.content)
      : null;
    return result("personal_document_info", {
      requiresDocumentAccess: true,
      documentCategory: searchAllDocs ? null : (documentCategory || contextCategory || recentAnchor?.classification?.documentCategory || null),
      subIntent: "care_of_lookup",
      fieldRequested: "careOf",
      searchAllDocuments: searchAllDocs,
      confidence: 0.98,
      resolvedFollowUpTopic: contextCategory || recentAnchor ? (recentAnchor?.question || recentUserQuestion?.content || "").slice(0, 180) : null,
    });
  }

  const isCodingRequest =
    /\b(write|create|generate|build|debug|fix|explain|give\s+me)\s+(?:a\s+|an\s+|me\s+a\s+)?(python|javascript|typescript|java|c\+\+|c#|golang|rust|react|node|sql|html|css|code|script|program|algorithm|function|regex)\b/i.test(lower) ||
    /\b(python|javascript|typescript|java|c\+\+|html|css|sql)\s+(program|script|code|function|query)\b/i.test(lower);
  if (isCodingRequest) return result("off_topic", { offTopicKind: "coding", confidence: 0.99 });
  if (/\b(tell\s+me\s+a\s+joke|jokes?|riddles?|poems?|stories|lyrics|songs?|movies?|films?|animes?|manga|tv\s+shows?|web\s+series|memes?|horoscopes?|recommend\s+(?:me\s+)?(?:a|an|some)\s+(?:movie|film|anime|show|series|book|game))\b/i.test(lower)) {
    return result("off_topic", { offTopicKind: "entertainment", confidence: 0.98 });
  }
  if (/\b(math|mathematics|mathematical|algebra|calculus|geometry|physics|chemistry|biology|photosynthesis|quantum|solar\s+system|speed\s+of\s+light)\b/i.test(lower)) {
    return result("off_topic", { offTopicKind: "math_science", confidence: 0.98 });
  }
  if (/\b(capital\s+of|weather|forecast|recipe|cook|history\s+of|who\s+is\s+the\s+(president|prime\s+minister|ceo)|what\s+is\s+\d+\s*[+\-*/]|solve\s+\d|tallest\s+mountain)\b/i.test(lower)) {
    return result("off_topic", { offTopicKind: "general_knowledge", confidence: 0.98 });
  }

  if (isPersonalDocumentCountQuestion(lower)) {
    return result("personal_document_info", {
      requiresDocumentAccess: true,
      subIntent: isExpiredDocumentCountQuestion(lower)
        ? "expired_document_count"
        : "document_count",
      confidence: 0.98,
    });
  }

  if (isAllDetailsRequest(lower) && !isPersonalDocumentComparisonQuestion(lower) && !isPersonalConsistencyConcern(lower)) {
    const searchAllDocs =
      isSearchAllDocumentsPhrase(lower) ||
      /\ball(?:\s+of)?(?:\s+(?:my|our|uploaded|saved|accessible))?\s+documents?\b/i.test(lower);
    return result("personal_document_info", {
      requiresDocumentAccess: true,
      documentCategory: searchAllDocs ? null : documentCategory,
      subIntent: "document_details",
      searchAllDocuments: searchAllDocs,
      confidence: 0.98,
    });
  }

  // Handle "Search all documents!" / "Yes, search all documents!" / "Yes, all of them" / "What did you find?"
  // Must run BEFORE personalDocumentList so active follow-ups preserve their field/subIntent (e.g. care_of_lookup).
  if (isSearchAllDocumentsPhrase(lower)) {
    const anchor = findRecentPersonalDocumentAnchor(history);
    if (anchor) {
      return result(anchor.classification.intent || "personal_document_info", {
        requiresDocumentAccess: true,
        documentCategory: null,
        subIntent: anchor.classification.subIntent || "general_doc_qa",
        fieldRequested: anchor.classification.fieldRequested || null,
        searchAllDocuments: true,
        confidence: 0.96,
        resolvedFollowUpTopic: anchor.question.slice(0, 180),
      });
    }
    if (/\b(?:search|check)\s+all(?:\s+(?:my|our))?\s+documents?\b/i.test(lower)) {
      return result("personal_document_info", {
        requiresDocumentAccess: true,
        subIntent: "document_list",
        searchAllDocuments: true,
        confidence: 0.9,
      });
    }
    return result("clarification", { confidence: 0.45 });
  }

  const personalComparisonFollowUp = isPersonalComparisonFollowUp(lower, history);
  const personalConsistency = isPersonalConsistencyConcern(lower);
  const personalComparison = personalConsistency || isPersonalDocumentComparisonQuestion(lower) ||
    Boolean(personalComparisonFollowUp);
  const explicitSavedRecord = /\b(uploaded|saved|stored|vault|on\s+file|in\s+my\s+account|using\s+my\s+(?:saved\s+)?(?:records?|documents?))\b/i.test(lower);
  const personalDocumentList = isPersonalDocumentListQuestion(lower);
  const personalAnalysis = personalComparison ||
    /\b(sufficient|missing\s+(?:details|fields|info)|needs?\s+attention|personalized\s+renewal|renewal\s+plan\s+(?:using|for)\s+my|which\s+(?:of\s+)?my\s+documents?|which\s+documents?\s+of\s+mine|which\s+documents?\s+(?:have|contain)\s+(?:inconsistent|mismatched|different))\b/i.test(lower);
  const publicProcedure = isProceduralDocumentQuestion(lower);
  const explicitRecordValidation = /\b(?:is|are)\s+(?:my|our)\b.*\b(correct|accurate|valid|complete|wrong|incorrect)\b/i.test(lower);
  const explicitPersonal = personalComparison || explicitSavedRecord || personalDocumentList || explicitRecordValidation || personalAnalysis ||
    (isPersonalRecordQuestion(lower) && (!publicProcedure || resolveQuestionSubIntent(lower) === "expiry_check"));
  if (explicitPersonal) {
    const intent = personalAnalysis
      ? "personalized_document_assistance"
      : "personal_document_info";
    return result(intent, {
      requiresDocumentAccess: true,
      subIntent: personalDocumentList ? "document_list" : personalComparison ? "comparison" : subIntent,
      documentCategory: documentCategory || (personalComparisonFollowUp
        ? resolveDocumentCategory(normalizeDocumentQuestion(personalComparisonFollowUp))
        : null),
      resolvedFollowUpTopic: personalComparisonFollowUp?.slice(0, 180) || null,
      confidence: 0.97,
    });
  }

  if (isGeneralDocumentPlanningQuestion(lower)) {
    return result("general_document_planning", {
      subIntent: "document_planning",
      confidence: 0.95,
    });
  }

  const contextualSubIntent = resolveContextualDocumentFollowUp(lower);
  if (contextualSubIntent) {
    const anchor = findRecentPersonalDocumentAnchor(history);
    if (anchor) {
      return result("personal_document_info", {
        requiresDocumentAccess: true,
        documentCategory: anchor.classification.documentCategory || documentCategory,
        subIntent: contextualSubIntent,
        fieldRequested: anchor.classification.fieldRequested || null,
        confidence: 0.94,
        resolvedFollowUpTopic: anchor.question.slice(0, 180),
      });
    }
    return result("clarification", { confidence: 0.48 });
  }

  const cleanHistory = sanitizeConversationHistory(history, 12);
  const publicRequirementsOrCostFollowUp =
    /^(?:what\s+documents?|documents?)\s+(?:are\s+)?(?:needed|required)\b/i.test(lower) ||
    /\bhow\s+much\s+(?:does\s+)?(?:it|the\s+update|this)\s+cost\b/i.test(lower) ||
    /\bhow\s+many\s+times\s+can\b.*\b(?:updated?|changed?)\b/i.test(lower) ||
    /\bwhat\s+if\s+(?:the\s+)?(?:update\s+)?limit\s+is\s+exceeded\b/i.test(lower) ||
    /\bhow\s+(?:to|do\s+i|can\s+i)\s+track\b.*\b(?:update|request|application|status)\b/i.test(lower);
  const isFollowUp = !documentCategory && (
    /\b(it|its|they|them|their|that|this|these|those|for\s+it|about\s+it)\b/i.test(lower) ||
    /^(?:and\s+)?(?:what|how)\s+about\b/i.test(lower) ||
    publicRequirementsOrCostFollowUp ||
    /\b(expir\w*|validity|fees?|charges?|cost)\b/i.test(lower));

  if (isFollowUp) {
    const previousUserTurn = [...cleanHistory]
      .reverse()
      .find(
        (m) =>
          m.role === "user" &&
          !/\b(hinglish|simple english|hindi in english letters|talk to me in)\b/i.test(m.content) &&
          (Boolean(resolveDocumentCategory(m.content)) ||
            !publicRequirementsOrCostFollowUp)
      );
    const previousText = previousUserTurn?.content || "";
    const previousCategory = resolveDocumentCategory(previousText);
    if (!previousCategory) {
      return result("clarification", { confidence: 0.35 });
    }
    const previousWasPersonal = !publicRequirementsOrCostFollowUp &&
      (isPersonalRecordQuestion(previousText) ||
        /\b(compare|comparison|consistent|consistency|mismatch|inconsisten)\b/i.test(previousText));
    const resolvedFollowUpTopic = previousText.slice(0, 180);
    if (previousWasPersonal) {
      return makeIntentResolution({
        intent: "personal_document_info",
        requiresDocumentAccess: true,
        documentCategory: previousCategory,
        subIntent,
        confidence: 0.86,
        resolvedFollowUpTopic,
        languagePreference,
      });
    }
    return makeIntentResolution({
      intent: "general_procedural_guidance",
      requiresDocumentAccess: false,
      documentCategory: previousCategory,
      subIntent,
      confidence: 0.86,
      resolvedFollowUpTopic,
      languagePreference,
    });
  }

  if (isDocumentKnowledgeQuestion(lower)) {
    return result("document_knowledge", {
      subIntent: hasComparisonCue(lower) ? "general_comparison" : subIntent,
      confidence: 0.91,
    });
  }

  if (isProceduralDocumentQuestion(lower) || documentCategory || /\b(document|application|eligibility|requirements?|renewal|re-?issue|compliance)\b/i.test(lower)) {
    return result("general_procedural_guidance", { confidence: documentCategory ? 0.94 : 0.8 });
  }

  return result("off_topic", { offTopicKind: "general", confidence: 0.7 });
}

function hasStrongPersonalRecordSignal(question, fallback) {
  const lower = String(question || "").toLowerCase();
  if (!fallback?.requiresDocumentAccess) return false;
  if (
    [
      "personal_security_inspection",
      "personalized_document_assistance",
    ].includes(fallback.intent)
  ) {
    return true;
  }
  if (
    [
      "document_count",
      "expired_document_count",
      "document_list",
      "expired_document_list",
      "document_details",
      "care_of_lookup",
    ].includes(fallback.subIntent)
  ) {
    return true;
  }
  if (isPersonalCareOfQuestion(lower)) return true;
  if (
    /\b(uploaded|saved|stored|vault|on\s+file|in\s+my\s+account|using\s+my\s+(?:saved\s+)?(?:records?|documents?))\b/i.test(
      lower
    ) ||
    /\b(?:check|show|read|find|retrieve|summari[sz]e|analy[sz]e|list)\s+(?:me\s+)?(?:my|our)\b/i.test(
      lower
    ) ||
    /\b(?:which|what)\s+(?:of\s+)?my\s+documents?\b/i.test(lower) ||
    /\bwhat\s+(?:is|are)\s+(?:my|our)\s+(?:pan|aadhaar|aadhar|passport|(?:driving\s+)?licen[cs]e|insurance|policy)\b/i.test(
      lower
    ) ||
    /\b(?:mera|meri|mere)\s+(?:pan|aadhaar|aadhar|passport|licen[cs]e|insurance|policy|document)\b/i.test(
      lower
    ) ||
    /\bwhen\s+(?:does|will|is)\s+my\b.*\b(expir\w*|valid)\b/i.test(lower) ||
    /\b(?:is|are)\s+my\b.*\b(expir\w*|locked|unlocked|protected)\b/i.test(lower)
  ) {
    return true;
  }
  return false;
}

export async function classifyIntentSemantically(question, history = []) {
  const completeness = completenessResolution(question, history);
  if (completeness.subIntent === 'missing_info' && completeness.requiresDocumentAccess) return completeness;
  const validCategories = INTENT_CATEGORY_PATTERNS.map(([key]) => key);
  return routeAssistantIntent({
    question,
    history,
    validCategories,
    fallbackClassifier: classifyAssistantQuestion,
    hasStrongPersonalSignal: hasStrongPersonalRecordSignal,
    isSearchAllPhrase: isSearchAllDocumentsPhrase,
    isSpecificProcedureRequest: isSpecificDocumentProcedureRequest,
    normalizeQuestion: normalizeDocumentQuestion,
  });
}

function buildGeneralDocumentPlanningFallback(question = "") {
  const startingPoint =
    /\b(aadhaar|aadhar)\b/i.test(question) && /\b(only\s+have|already\s+have|have\s+an?\s+aadhaar)\b/i.test(question)
      ? "Since you already have Aadhaar, focus on other records that fit your goals; you do not need to treat Aadhaar enrolment as the next step."
      : "These are useful options to consider, not a checklist that every person must complete:";
  return [
    "## A practical document plan",
    startingPoint,
    "**Useful to arrange early**",
    "- **PAN Card:** Often useful for tax-related and financial services. Check the current official application requirements for your situation.",
    "- **Education and skill records:** Keep marksheets, certificates, degrees, and training records ready for jobs or further study.",
    "- **Voter registration/EPIC:** Relevant if you are eligible and want to vote; it is not a universal requirement for other applications.",
    "**Situation-dependent**",
    "- **Passport:** Prioritize it if you expect international travel; otherwise it can wait.",
    "- **Driving licence:** Apply when you plan to drive and meet the relevant learner and licensing requirements in your state.",
    "- **Other certificates** (such as domicile, income, caste, or professional credentials): Obtain these when a specific benefit, course, job, or service calls for them.",
    "**Preserve safely:** Keep your birth record, school certificates, existing identity documents, and any name-change or supporting certificates. Use the original issuing authority's guidance when applying or updating records.",
    "**Suggested order:** Organize your existing records first, then consider PAN and education records for your near-term goals; add voter registration, passport, driving licence, or other certificates when they fit your eligibility and plans.",
  ].join("\n\n");
}

function buildUserProvidedConsistencyAnswer(question, classification) {
  const values = classification?.userProvidedValues;
  const field = /\b(?:father'?s|parent'?s|mother'?s)\s+name\b/i.test(question)
    ? "parent name"
    : /\b(?:dob|date\s+of\s+birth|birth\s+date)\b/i.test(question)
      ? "date of birth"
      : /\baddress\b/i.test(question)
        ? "address"
        : "name";
  const blocks = [];

  if (Array.isArray(values) && values.length === 2) {
    blocks.push(`**Values you provided**\n- Document 1: ${values[0]}\n- Document 2: ${values[1]}`);
    const difference = classifyNameDifference(values);
    if (difference === "missing_or_additional_name_component" || difference === "missing_or_additional_surname") {
      const tokenLists = values.map((value) => value.match(/[\p{L}\p{N}]+/gu) || []);
      const normalized = tokenLists.map((tokens) => tokens.map((token) => token.toLowerCase()));
      const longerIndex = normalized[0].length < normalized[1].length ? 1 : 0;
      let index = 0;
      const added = tokenLists[longerIndex].filter((token) => {
        const other = normalized[1 - longerIndex];
        if (token.toLowerCase() === other[index]) { index += 1; return false; }
        return true;
      });
      const componentLabel = difference === "missing_or_additional_surname" ? "surname component" : "name component";
      blocks.push(`Document ${longerIndex + 1} includes the additional ${componentLabel}${added.length === 1 ? "" : "s"} ${added.join(" ")}, which is omitted from Document ${2 - longerIndex}.`);
    } else if (difference === "abbreviated_name_component") {
      blocks.push("The values appear to use an initial in one version and a fuller name component in the other.");
    } else if (difference === "different_name_order") {
      blocks.push("The same name components appear in a different order.");
    } else if (difference === "spacing_or_punctuation_variation") {
      blocks.push("The difference appears limited to spacing or punctuation.");
    } else if (difference === "possible_spelling_difference") {
      blocks.push("The values appear similar but may contain a spelling variation.");
    } else {
      blocks.push("The provided values differ; the correct version cannot be determined from these values alone.");
    }
  } else {
    blocks.push(`You have described a difference in your ${field}, but have not provided both exact values. I can explain general possibilities, but cannot determine which record is correct from that description alone.`);
  }

  const asksAboutImpact = /\b(problem|problems|difficult|difficulty|issues?|affect|impact|delay|reject|what\s+can\s+happen|what\s+might\s+happen|kya\s+karu|dikkat|mushkil)\b/i.test(question);
  if (asksAboutImpact) {
    blocks.push("**Possible impact:** Strict identity checks may prompt an institution to ask for supporting proof or clarification, and some applications may take longer. Acceptance varies by institution and application. A difference does not automatically mean a document is invalid or will be rejected.");
  }

  const asksWhatToDo = /\b(what\s+should\s+i\s+do|how\s+(?:do|can|should)\s+i|kya\s+karu|how\s+to\s+(?:fix|correct))\b/i.test(question);
  if (asksWhatToDo) {
    blocks.push("**Next step:** Check the original documents and the primary records that support the detail. The information here is not enough to decide which document should change. If a correction is needed, check the relevant issuing authority's current process and accepted proofs before applying.");
  } else {
    blocks.push("Check the original documents and the primary records that support the detail before deciding whether any correction is needed.");
  }

  return {
    answer: blocks.join("\n\n"),
    sources: [],
    requiresDocumentAccess: false,
  };
}

export function answerNonProtectedIntent(
  question,
  classification,
  guides = INDIA_RENEWAL_GUIDES,
  history = []
) {
  switch (classification.intent) {
    case "user_provided_consistency":
      return buildUserProvidedConsistencyAnswer(question, classification);
    case "general_document_planning":
      return {
        answer: buildGeneralDocumentPlanningFallback(question),
        sources: [],
        requiresDocumentAccess: false,
      };
    case "clarification":
      return {
        answer: "Are you asking about the general process for this document, or about a document saved in your MngWell account?",
        sources: [],
        requiresDocumentAccess: false,
        needsClarification: true,
      };
    case "communication_preference": {
      const pref = classification?.languagePreference || extractActiveLanguagePreference(question, history);
      if (pref?.code === "hinglish") {
        return {
          answer: "Bilkul! Ab se main Hindi ko English letters (Hinglish) mein likhkar jawab dunga. Aap apne documents ya MngWell ke baare mein kya puchna chahte hain?",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      if (pref?.code === "simple_english") {
        return {
          answer: "Sure! I'll use simple, clear English from now on. What would you like to ask about your documents or MngWell?",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      if (pref?.code === "hindi") {
        return {
          answer: "ज़रूर! अब से मैं आपसे हिंदी में बात करूँगा। बताइए, दस्तावेज़ों या MngWell के बारे में क्या मदद कर सकता हूँ?",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      return {
        answer: `Sure! ${pref?.instruction || "I'll follow your preferred language style from now on."} How can I help you with your documents or MngWell?`,
        sources: [],
        requiresDocumentAccess: false,
      };
    }
    case "greeting":
      return {
        answer:
          "Hey! Welcome back. What would you like to check today? I can help you understand your documents, track renewals and compare information across your records.",
        sources: [],
        requiresDocumentAccess: false,
      };
    case "thanks":
      return {
        answer: "You're welcome!",
        sources: [],
        requiresDocumentAccess: false,
      };
    case "goodbye":
      return {
        answer: "See you! Take care.",
        sources: [],
        requiresDocumentAccess: false,
      };
    case "capabilities":
      return {
        answer:
          "I can help with general document guidance (application steps, required documents, eligibility, corrections, and official renewal procedures), MngWell portal features (folders, Family Groups, Security Password & AI sessions, reminders), and your uploaded records (understand uploaded documents, check expiry dates, compare personal details, and create personalized renewal plans).",
        sources: [],
        requiresDocumentAccess: false,
      };
    case "mngwell_portal_help": {
      const lower = String(question || "").toLowerCase();
      if (classification?.subIntent === "platform_introduction") {
        return {
          answer:
            "### What MngWell Helps You Do\nMngWell is a personal document organizer. You can store documents in your account and organize them into folders, review details extracted from uploads, and track expiry dates with renewal reminders. The Smart Helper answers public document questions and can look up information in your saved documents after you verify your Security Password. Protected folders also keep their separate folder-level access checks.",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      if (
        /\b(secure|security|encrypt|encrypted|encryption|e2ee|end[- ]to[- ]end|protect|protection|safe|privacy|permissions?|session\s+work)\b/i.test(
          lower
        ) &&
        !/\b(change\s+.*\bsession|session\s+duration)\b/i.test(lower)
      ) {
        return {
          answer:
            "### How MngWell Protects Your Documents (Verified Implementation)\n- **Transport & Cloud Storage:** Uploaded files are sent over HTTPS/TLS (in production) and stored on Cloudinary (`mngwell/documents`), while metadata, OCR fields, and security logs are stored in MongoDB Atlas. MngWell does **not** currently apply client-side end-to-end encryption (E2EE) to uploaded file contents.\n- **Account Ownership & Family Groups:** All documents and folders are isolated per authenticated account (`userId` check via signed JWT login tokens); Family Group folders are Premium-tier folders under the account owner.\n- **Separate Security Password (Argon2id):** Your Security Password and Backup Recovery Key are hashed with **Argon2id** (never plaintext), rate-limited, and locked for 15 minutes after 5 failed attempts.\n- **Folder Locks & AI Sessions:** Protected folders (`isProtected`) require a signed 10-minute folder unlock token on the backend before opening or AI access, and AI document queries require a separate short-lived signed AI session token validated on the backend before retrieving records.",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      if (/\bfamily\s+(?:folder|folders|group)\b/i.test(lower)) {
        return {
          answer:
            "### Creating a Family Folder in MngWell\n- **Plan Requirement:** Family Group folders are available on the **Premium Plan** (Free Plan supports personal folders).\n- **How to Create:** Open your **Dashboard -> Documents / Folders**, click **Create Folder**, choose **Family** as the folder scope, enter a folder name, and save.\n- **Privacy Note:** Family folders remain isolated to your authorized account, and you can also enable folder-level Security Password protection on any folder.",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      if (/\b(session\s+duration|ai\s+session|security\s+password|change\s+.*\bsession)\b/i.test(lower)) {
        return {
          answer:
            "### Managing Your AI Security Session & Security Password\n1. Open **Settings -> Security & Privacy** in your MngWell Dashboard.\n2. Under **AI Session Duration**, choose **1, 2, 5, 10, 15 minutes**, or a **custom duration**, and save your preference.\n3. You can also create/change your Argon2id **Security Password**, regenerate your **Backup Recovery Key**, or manually end an active AI session anytime from the Smart Helper bar or Security Settings.",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      if (/\b(folder|lock|unlock|protect)\b/i.test(lower)) {
        return {
          answer:
            "### Folder Management & Folder Lock Protection\n- Click **Create Folder** in your Documents view to organize Personal folders (or Family Group folders on Premium).\n- Click the **Lock** toggle on any folder to enable or disable **Security Password** protection—locked folders require your security password before opening or AI access.",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      return {
        answer:
          "### MngWell Portal Help\nYou can manage document uploads (with OCR verification), Personal or Premium Family Group folders, folder-level Security Password locks, configurable AI Security Sessions (**Settings -> Security & Privacy**), and **30/7/2-day** expiry reminders (Email/In-App, plus WhatsApp on Premium). Let me know which MngWell feature you'd like help with!",
        sources: [],
        requiresDocumentAccess: false,
      };
    }
    case "document_knowledge":
      {
        const uidaiGuidance = buildAadhaarNameUpdateGuidance(question, guides);
        if (uidaiGuidance) return uidaiGuidance;
      }
      if (/\bnominee\b/i.test(question) || classification?.targetFields?.some((f) => /nominee/i.test(f))) {
        return {
          answer:
            "A **nominee** in an insurance policy, bank account, or investment is the person designated by the holder to receive the policy proceeds or funds in the event of the holder's death. A nominee generally acts as a custodian on behalf of the legal heirs unless local succession rules specify otherwise.",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      if (/\bname\s+(?:mis)?match\b/i.test(question)) {
        return {
          answer: "A **name mismatch** means the name recorded in two places is not written the same way. It can be a small variation, such as an initial or omitted middle name, or a larger difference. By itself, it does not prove that a record is wrong; the relevant authority decides what proof is acceptable for a specific application.",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      return {
        answer: "I can explain document terminology and common purposes. The exact legal effect, acceptance, and process can depend on the issuing authority and location, so verify current requirements with the relevant official authority.",
        sources: [],
        requiresDocumentAccess: false,
      };
    case "general_procedural_guidance":
    case "general_renewal_guide": {
      const topicContext =
        classification?.resolvedFollowUpTopic ||
        classification?.resolvedTopic ||
        sanitizeConversationHistory(history, 6)
          .filter((m) => m.role === "user")
          .map((m) => m.content)
          .join(" ");
      const authoritativeAadhaarNameGuidance = buildAadhaarNameUpdateGuidance(
        question,
        guides,
        topicContext
      );
      if (authoritativeAadhaarNameGuidance) return authoritativeAadhaarNameGuidance;
      const lower = String(question || "").toLowerCase();
      const guide = isSpecificGuideRequest(lower) ? findMatchingGuide(question, guides) : null;
      const isTatkaalQuery = /\btatkaal\b/i.test(lower);
      if (isTatkaalQuery) {
        return {
          answer:
            "### Tatkaal Passport Service (India)\n**Authority:** Passport Seva, Ministry of External Affairs\n\nTatkaal is an expedited passport processing category (available for eligible Fresh and Re-issue Indian passport applications) with faster dispatch in urgent situations.\n\n**Key Differences From Normal Processing:**\n- **Higher Prescribed Fee:** Tatkaal charges an additional expedited fee on top of the standard passport fee.\n- **Eligibility & Verification:** Certain applicant categories (for example, major name changes or some complex lost-passport/re-issue cases) may not be eligible for Tatkaal under Passport Seva rules.\n- **Documents & Appointment:** Carry your existing passport (for re-issue), standard DOB/address proofs, and any Passport Seva Document Advisor verification annexures to your PSK/POPSK appointment.\n\n**Official Portal:** [https://www.passportindia.gov.in/](https://www.passportindia.gov.in/)",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      const isExplicitRenewal =
        /\b(renew|renewal|renewing|revalidation|lapsed)\b/i.test(lower) ||
        (/\bpassport\b/i.test(lower) && /\bre-?issue\b/i.test(lower));
      const isCorrection =
        !isExplicitRenewal &&
        /\b(correct|correcting|correction|change|fix|modify|rectify|amend|update|updating|replace|replacement|endorsement)\b/i.test(
          lower
        );
      const isNewApplication =
        !isCorrection &&
        !isExplicitRenewal &&
        (/\b(create|creating|creation|new|fresh|apply|applying|application|make|making|get|getting|obtain|obtaining|request|requesting|register|registering|registration|buy|buying|first\s+time|steps|guide|checklist|eligibility|requirements?)\b/i.test(
          lower
        ) ||
          /\b(documents?|documentation)\s+(?:are\s+)?(?:needed|required)\b/i.test(lower));

      const GENERAL_GUIDANCE_CATALOG = {
        "driving-licence": {
          newApplication: {
            title: "New Driving Licence Application — General Requirements (India)",
            authority: "Parivahan Sewa, Ministry of Road Transport & Highways",
            officialUrl: "https://parivahan.gov.in/",
            requiredDocuments: [
              "Age proof (e.g., Birth Certificate, Class 10 Marksheet, PAN Card, or Passport)",
              "Address proof (e.g., Aadhaar Card, Passport, Voter ID, or recent utility bill)",
              "Application forms (Form 2; plus Form 1 self-declaration of physical fitness, or Form 1A medical certificate if applicable such as age 40+ or transport class)",
              "Valid Learner's Licence (obtained first before applying for a Permanent Driving Licence)",
              "Passport-size photographs and signature (as required by your state RTO / eKYC)",
            ],
            steps: [
              "Apply online for a Learner's Licence on Parivahan Sewa (Sarathi Parivahan) and upload identity/address proofs.",
              "Pass the Learner's Licence test (online or at your RTO, depending on state rules).",
              "After holding the Learner's Licence for the mandatory waiting period (typically 30 days), apply for a Permanent Driving Licence and book a driving skill test slot.",
              "Complete the driving test at the RTO to receive your Driving Licence.",
            ],
            eligibility:
              "Generally 18+ years for a standard motor vehicle with gear (16+ with guardian consent for gearless vehicles under 50cc), subject to state RTO rules.",
          },
          correction: {
            title: "Driving Licence Details Correction / Update — General Guidance (India)",
            authority: "Parivahan Sewa, Ministry of Road Transport & Highways",
            officialUrl: "https://parivahan.gov.in/",
            requiredDocuments: [
              "Existing Driving Licence",
              "Supporting proof for the detail being corrected (e.g., Aadhaar, Passport, or Birth Certificate for name/DOB/address changes)",
              "Passport-size photograph / signature if biometric update is required",
            ],
            steps: [
              "Visit Parivahan Sewa (Sarathi) -> Driving Licence Services -> Change of Address / Name / Replacement of DL.",
              "Authenticate with DL number/DOB or Aadhaar eKYC, upload supporting proof, and pay the applicable fee.",
              "Visit your RTO for verification if biometric re-capture or original document check is required by your state.",
            ],
            eligibility: "Holders of a valid Indian Driving Licence requesting demographic corrections or updates.",
          },
          renewal: {
            title: "Driving Licence Renewal — General Requirements (India)",
            authority: "Parivahan Sewa, Ministry of Road Transport & Highways",
            officialUrl: "https://parivahan.gov.in/",
            requiredDocuments: [
              "Existing / expired Driving Licence",
              "Completed online renewal application (Form 2 on Parivahan Sewa)",
              "Medical Certificate in Form 1A (if applicable, such as applicants aged 40+ or transport licence classes)",
              "Valid proof of address and identity (e.g., Aadhaar or Passport) if requested by your state RTO",
              "Recent passport-size photograph / signature (where required by state RTO)",
            ],
            steps: guide?.steps || [],
            eligibility:
              "Holders of an Indian Driving Licence whose licence is approaching expiry or has expired (late renewal and re-test rules depend on how long ago it expired and state RTO rules).",
          },
        },
        passport: {
          newApplication: {
            title: "New Indian Passport Application — General Requirements",
            authority: "Passport Seva, Ministry of External Affairs",
            officialUrl: "https://www.passportindia.gov.in/",
            requiredDocuments: [
              "Proof of Date of Birth (e.g., Birth Certificate, Class 10 certificate, PAN Card, or Aadhaar with full DOB)",
              "Proof of Present Address (e.g., Aadhaar Card, utility bill, bank passbook, or registered rent agreement)",
              "Passport Seva online application receipt and PSK appointment confirmation",
            ],
            steps: [
              "Register on the official Passport Seva portal and fill out the Fresh Passport application form.",
              "Pay the applicable fee online and schedule an appointment at your nearest Passport Seva Kendra (PSK / POPSK).",
              "Visit the PSK with original documents and self-attested copies for biometric and document verification.",
              "Complete police verification if required for your application.",
            ],
            eligibility:
              "Indian citizens with valid proof of identity, present residential address, and date of birth.",
          },
          correction: {
            title: "Indian Passport Details Correction / Re-issue — General Guidance",
            authority: "Passport Seva, Ministry of External Affairs",
            officialUrl: "https://www.passportindia.gov.in/",
            requiredDocuments: [
              "Existing passport in original with self-attested copies of first and last pages",
              "Supporting documentary proof for the requested change (e.g., gazette notification / newspaper ads for name change, Birth Certificate for DOB, or address proof)",
              "Passport Seva Re-issue application receipt and PSK appointment confirmation",
            ],
            steps: [
              "Apply for Re-issue of Passport on Passport Seva and select 'Change in Existing Personal Particulars'.",
              "Pay the fee, book a PSK appointment, and carry original supporting proofs for verification.",
            ],
            eligibility: "Existing passport holders updating personal details, address, or appearance.",
          },
          renewal: {
            title: "Indian Passport Renewal / Re-issue — General Requirements",
            authority: "Passport Seva, Ministry of External Affairs",
            officialUrl: "https://www.passportindia.gov.in/",
            requiredDocuments: [
              "Existing / old passport in original with self-attested copy of first and last pages",
              "Proof of present address (if changed or requested, e.g., Aadhaar Card, utility bill, or bank passbook)",
              "Passport Seva online re-issue application receipt and PSK appointment confirmation",
            ],
            steps: guide?.steps || [],
            eligibility:
              "Indian citizens eligible for passport re-issue (generally within 1 year before expiry, after expiry, or for change in particulars/exhausted pages).",
          },
        },
        "aadhaar-update": {
          newApplication: {
            title: "Aadhaar Enrolment — General Requirements (India)",
            authority: "UIDAI (Unique Identification Authority of India)",
            officialUrl: "https://uidai.gov.in/",
            requiredDocuments: [
              "Proof of Identity (PoI) from UIDAI's accepted document list",
              "Proof of Address (PoA) from UIDAI's accepted document list",
              "Proof of Date of Birth (PoB) if applicable",
            ],
            steps: [
              "Locate an authorized Aadhaar Enrolment Centre via the official UIDAI portal.",
              "Carry original PoI, PoA, and PoB documents for scanning and biometric capture.",
            ],
            eligibility: "Residents of India eligible under UIDAI enrolment rules.",
          },
          correction: {
            title: "Aadhaar Card Details Correction / Update — General Guidance",
            authority: "UIDAI (Unique Identification Authority of India)",
            officialUrl: "https://myaadhaar.uidai.gov.in/",
            requiredDocuments: [
              "Original Proof of Identity (PoI) or Proof of Address (PoA) from UIDAI's official List of Acceptable Documents",
              "For first-name or full-name changes: Gazette Notification (matching Aadhaar address) + old PoI with photograph showing the previous name",
              "For marriage/divorce surname updates where listed: supporting proof such as a Marriage Certificate or Divorce Decree (not universally mandatory for every surname change)",
            ],
            steps: [
              "Confirm the update route: online self-service on myAadhaar covers Address updates and PoI/PoA document re-uploads, while Name, DOB, Gender, Mobile, and Biometric updates must be submitted in person at an authorized Aadhaar Enrolment Centre / Aadhaar Seva Kendra (booking an appointment online only reserves a centre visit).",
              "Visit the centre with original documents for operator review and biometric/OTP authentication. Fee schedule: ₹75 for a demographic update performed separately; generally ₹125 for a separate biometric update (subject to exemptions); demographic updates performed together with a biometric update are free.",
              "Collect the acknowledgement slip with your URN / EID; processing times vary, and you can track status on myaadhaar.uidai.gov.in and download your updated e-Aadhaar PDF once approved.",
            ],
            eligibility: "Aadhaar holders updating demographic or biometric details (name updates are permitted up to 2 times in a lifetime under normal rules; Regional Office exception applies thereafter).",
          },
          renewal: {
            title: "Aadhaar Update — General Guidance",
            authority: "UIDAI (Unique Identification Authority of India)",
            officialUrl: "https://myaadhaar.uidai.gov.in/",
            requiredDocuments: [
              "Valid Proof of Address (PoA) or Proof of Identity (PoI) from UIDAI's accepted document list",
              "Registered mobile number for OTP authentication (for online address updates)",
            ],
            steps: guide?.steps || [],
            eligibility:
              "Aadhaar holders updating demographic details or refreshing PoI/PoA documents.",
          },
        },
        pan: {
          newApplication: {
            title: "New PAN Card Application — General Requirements (India)",
            authority: "Income Tax Department / Protean (NSDL) / UTIITSL",
            officialUrl: "https://www.incometax.gov.in/",
            requiredDocuments: [
              "Proof of Identity (e.g., Aadhaar Card, Passport, or Voter ID)",
              "Proof of Address (e.g., Aadhaar Card, Passport, or utility bill)",
              "Proof of Date of Birth (e.g., Aadhaar, Birth Certificate, or Class 10 certificate)",
              "Recent passport-size photographs (unless using Aadhaar eKYC / Instant e-PAN)",
            ],
            steps: [
              "Apply online via the Income Tax e-Filing portal (Instant e-PAN with Aadhaar) or Protean / UTIITSL Form 49A.",
              "Complete eKYC / document upload and submit the application.",
            ],
            eligibility: "Individuals and entities applying for a Permanent Account Number in India.",
          },
          correction: {
            title: "PAN Card Details Correction / Update — General Guidance (India)",
            authority: "Income Tax Department / Protean (NSDL) / UTIITSL",
            officialUrl: "https://www.incometax.gov.in/",
            requiredDocuments: [
              "Copy of existing PAN card or PAN allotment letter",
              "Proof of Identity (e.g., Aadhaar Card, Passport, or Voter ID) showing the corrected spelling",
              "Proof of Date of Birth / Address (if correcting DOB or address)",
              "Supporting proof of change (e.g., gazette notification or marriage certificate, if applicable for major name changes)",
            ],
            steps: [
              "Visit the official Protean (NSDL) or UTIITSL PAN services portal and choose 'Changes or Correction in existing PAN Data'.",
              "Enter your existing PAN, select only the fields to be corrected (Name, DOB, Father's Name, Photo, Signature, or Address), and verify via Aadhaar eKYC/e-Sign or document upload.",
              "Pay the processing fee and track your request using the acknowledgement number.",
            ],
            eligibility: "Existing PAN holders requesting corrections, demographic updates, or a card reprint.",
          },
          renewal: {
            title: "PAN Card Update / Reprint — General Guidance",
            authority: "Income Tax Department / Protean / UTIITSL",
            officialUrl: "https://www.incometax.gov.in/",
            requiredDocuments: [
              "Existing PAN number / copy",
              "Supporting Proof of Identity, Address, or Date of Birth for any requested correction",
            ],
            steps: [
              "Submit a PAN Change/Correction or Reprint request via Protean or UTIITSL with supporting proof.",
            ],
            eligibility: "Existing PAN holders requesting corrections or a physical reprint (PAN itself does not expire).",
          },
        },
        "vehicle-rc": {
          newApplication: {
            title: "Vehicle Registration Certificate (RC) — General Requirements (India)",
            authority: "Parivahan Vahan, Ministry of Road Transport & Highways",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: [
              "Application Form 20 along with dealer sale certificate (Form 21) and roadworthiness certificate (Form 22)",
              "Valid Motor Insurance policy and Pollution Under Control (PUC) certificate (where applicable)",
              "Owner Proof of Address & Identity (plus PAN/Form 60 and chassis/engine pencil print if required by RTO)",
            ],
            steps: [
              "Dealers typically submit temporary/permanent registration on Vahan; verify chassis/engine numbers and KYC proofs.",
              "Pay road tax and registration fees via Vahan / RTO and complete vehicle inspection if required.",
            ],
            eligibility: "Vehicle owners registering a new motor vehicle or transferring registration across states.",
          },
          correction: {
            title: "Vehicle RC Correction / Address Change / Hypothecation Removal — General Guidance",
            authority: "Parivahan Vahan / State RTO",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: [
              "Original Vehicle Registration Certificate (RC)",
              "Valid Motor Insurance and valid PUC certificate",
              "Updated address proof (for address change, Form 33) or Bank NOC & Form 35 (for hypothecation termination)",
            ],
            steps: [
              "Open Parivahan Vahan -> Online Services -> Vehicle Related Services and select your state/RTO.",
              "Select the service (Change of Address, Hypothecation Termination, or RC Particulars Correction), upload proofs, and pay the fee.",
            ],
            eligibility: "Registered vehicle owners updating RC records or ownership/loan status.",
          },
          renewal: {
            title: "Vehicle RC Renewal (Fitness / 15-Year Re-registration) — General Guidance",
            authority: "Parivahan Vahan / State RTO",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: [
              "Original Registration Certificate (RC)",
              "Application Form 25",
              "Valid Motor Insurance policy and valid PUC certificate",
              "Fitness inspection certificate from the RTO (note: age limits vary by state/NCR)",
            ],
            steps: [
              "Apply for Renewal of Registration on Vahan (Form 25) before RC expiry and pay applicable fees/green tax.",
              "Present the vehicle at the RTO/testing station for mandatory physical fitness inspection.",
            ],
            eligibility: "Owners of vehicles approaching the end of their registration validity period (subject to state/NCR age rules).",
          },
        },
        "vehicle-insurance": {
          newApplication: {
            title: "Vehicle Insurance — General Requirements (India)",
            authority: "IRDAI / Licensed Motor Insurers / Parivahan Vahan",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: [
              "Vehicle Registration Certificate (RC) or new vehicle invoice (Form 20)",
              "Owner KYC (Identity and Address proof)",
              "Valid Pollution Under Control (PUC) certificate (for existing vehicles)",
            ],
            steps: [
              "Choose third-party (mandatory) or comprehensive coverage with an IRDAI-licensed insurer.",
              "Verify vehicle registration/chassis details, complete KYC, and download the digitally signed policy (synced with Vahan).",
            ],
            eligibility: "All motor vehicles operated on public roads in India require at least third-party liability insurance.",
          },
          correction: {
            title: "Vehicle Insurance Policy Endorsement / Correction — General Guidance",
            authority: "Your Insurer / IRDAI Guidelines",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: [
              "Existing motor insurance policy copy",
              "Vehicle RC showing the correct owner name, registration number, or engine/chassis number",
              "KYC / supporting proof for name, address, or NCB correction",
            ],
            steps: [
              "Contact your insurer's endorsement desk or customer portal and request a policy endorsement.",
              "Submit the RC/KYC proof and verify the updated policy schedule.",
            ],
            eligibility: "Policyholders correcting registration, ownership, nominee, or vehicle details.",
          },
          renewal: {
            title: "Vehicle Insurance & PUC Renewal — General Guidance",
            authority: "IRDAI / Parivahan Vahan",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: [
              "Vehicle Registration Certificate (RC)",
              "Previous insurance policy number / insurer details",
              "Valid Pollution Under Control (PUC) certificate",
            ],
            steps: guide?.steps || [],
            eligibility:
              "Registered vehicle owners renewing before policy expiry (lapsed policies may require vehicle inspection by the insurer).",
          },
        },
        "health-insurance": {
          newApplication: {
            title: "Health Insurance Application — General Requirements",
            authority: "IRDAI / Licensed Health & General Insurers",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Proposer KYC (Identity, Address proof, and PAN / Aadhaar as applicable)",
              "Age proof for insured family members",
              "Past medical reports / prescriptions (if pre-existing conditions or medical screening apply)",
            ],
            steps: [
              "Compare coverage, sum insured, waiting periods, and hospital networks.",
              "Fill out the proposal form honestly disclosing pre-existing conditions, complete KYC/medical screening if needed, and pay the premium.",
            ],
            eligibility: "Individuals and families meeting the insurer's entry-age and underwriting criteria.",
          },
          correction: {
            title: "Health Insurance Policy Correction / Endorsement — General Guidance",
            authority: "Your Health Insurer / IRDAI",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Existing policy number / document",
              "Official ID/DOB proof for name, age, or nominee updates",
            ],
            steps: [
              "Submit a policy endorsement request via your insurer's portal or branch with supporting KYC.",
            ],
            eligibility: "Active health insurance policyholders updating member details, nominees, or contact information.",
          },
          renewal: {
            title: "Health Insurance Renewal — General Guidance",
            authority: "Your Health Insurer / IRDAI",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Existing health insurance policy number",
              "Updated KYC / proposer details if changed",
            ],
            steps: [
              "Renew before the due date (or within the grace period) via your insurer to preserve continuity benefits and waiting-period credits.",
              "Review sum insured, No-Claim Bonus, and member details on the renewed policy.",
            ],
            eligibility: "Existing policyholders (lifelong renewability generally applies under IRDAI rules).",
          },
        },
        "life-insurance": {
          newApplication: {
            title: "Life Insurance Application — General Requirements",
            authority: "IRDAI / Licensed Life Insurers",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Identity, Address, and Age proof (e.g., PAN, Aadhaar, Passport)",
              "Income proof (salary slips, ITR, or bank statements for higher sum assured / term plans)",
              "Nominee details and medical check-up reports (if required by underwriting)",
            ],
            steps: [
              "Select the policy type (term, endowment, etc.) and declare income, occupation, and health history accurately.",
              "Complete eKYC, medical tele-verification/tests if required, and verify nominee details after policy issuance.",
            ],
            eligibility: "Applicants meeting entry-age, residency, and financial underwriting rules.",
          },
          correction: {
            title: "Life Insurance Policy Correction / Nominee Update — General Guidance",
            authority: "Your Life Insurer / IRDAI",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Policy number / bond",
              "KYC proof for name/DOB/address endorsement or nominee KYC for nominee updates",
            ],
            steps: [
              "Submit an online or branch service request with your insurer along with supporting KYC proof.",
            ],
            eligibility: "Policyholders updating personal particulars, nominees, or premium payment mode.",
          },
          renewal: {
            title: "Life Insurance Premium Payment / Revival — General Guidance",
            authority: "Your Life Insurer / IRDAI",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Policy number and registered policyholder details",
              "Declaration of good health / medical reports (only if reviving a lapsed policy)",
            ],
            steps: [
              "Pay renewal premiums before the due date (or grace period) through your insurer's portal or auto-debit.",
              "If the policy has lapsed, request policy revival with arrears and health declaration as required.",
            ],
            eligibility: "Active or revivable life insurance policyholders.",
          },
        },
        "educational-certificate": {
          newApplication: {
            title: "Educational Certificate / Transcript Request — General Guidance",
            authority: "Issuing School/University Board / DigiLocker NAD",
            officialUrl: "https://www.digilocker.gov.in/",
            requiredDocuments: [
              "Roll number / Registration number and passing year",
              "Student ID proof (e.g., Aadhaar or institutional ID)",
              "Provisional certificate or marksheets (for degree/migration requests)",
            ],
            steps: [
              "Check DigiLocker (National Academic Depository / CBSE / State Boards) for digital certificates.",
              "For original hard copies or transcripts, apply through your board/university examination portal.",
            ],
            eligibility: "Graduates/students of the issuing school board, college, or university.",
          },
          correction: {
            title: "Educational Certificate Correction / Duplicate — General Guidance",
            authority: "Issuing School/University Board",
            officialUrl: "https://www.digilocker.gov.in/",
            requiredDocuments: [
              "Original certificate/marksheet containing the error (or FIR/affidavit for duplicate copy)",
              "School/college admission record, Birth Certificate, and gazette notification (if applicable for name change)",
            ],
            steps: [
              "Apply through your school/college or directly on the examining board/university portal within the board's correction window.",
              "Submit supporting school records and pay the board verification fee.",
            ],
            eligibility: "Alumni/students following the issuing board or university's correction timeline.",
          },
          renewal: {
            title: "Educational Certificate Duplicate / Verification — General Guidance",
            authority: "Issuing School/University Board / DigiLocker",
            officialUrl: "https://www.digilocker.gov.in/",
            requiredDocuments: [
              "Roll number / academic details and government photo ID",
              "Affidavit / police report (typically required when applying for a duplicate certificate)",
            ],
            steps: [
              "Download verified digital copies via DigiLocker or apply for a duplicate/verified copy through your board/university.",
            ],
            eligibility: "Students or graduates seeking re-issuance or attestation of academic records.",
          },
        },
        "property-document": {
          newApplication: {
            title: "Property Registration & Deed — General Requirements (India)",
            authority: "State Revenue / Stamps & Registration Department",
            officialUrl: "https://igrsup.gov.in/",
            requiredDocuments: [
              "Draft Sale Deed / Agreement, previous title chain / Mother Deed, and Encumbrance Certificate",
              "Identity & address proofs plus PAN cards of buyer, seller, and two witnesses",
              "Stamp duty and registration fee challan / e-Stamp receipt",
            ],
            steps: [
              "Verify title history and encumbrances at the Sub-Registrar Office (SRO) or state IGRS portal.",
              "Calculate and pay stamp duty, book an SRO appointment, and complete biometric execution with parties and witnesses.",
            ],
            eligibility: "Buyers, sellers, or transferees registering property in the state jurisdiction where the property is located.",
          },
          correction: {
            title: "Property Document Correction (Rectification Deed) — General Guidance",
            authority: "State Sub-Registrar Office (SRO) / Revenue Department",
            officialUrl: "https://igrsup.gov.in/",
            requiredDocuments: [
              "Original registered Sale/Title Deed",
              "Executed Rectification Deed signed by all original parties (buyer and seller)",
              "Identity proofs of parties and witnesses",
            ],
            steps: [
              "Draft a Rectification Deed specifying the clerical/factual correction in the registered deed.",
              "Register the Rectification Deed at the same Sub-Registrar Office with applicable stamp duty/registration fees.",
            ],
            eligibility: "Original parties to a registered property deed correcting factual or typographical errors.",
          },
          renewal: {
            title: "Property Records / Mutation / Encumbrance — General Guidance",
            authority: "State Revenue / Municipal / IGRS Department",
            officialUrl: "https://igrsup.gov.in/",
            requiredDocuments: [
              "Registered Sale Deed / Title Deed copy",
              "Latest property tax receipt and owner KYC",
            ],
            steps: [
              "Apply for property mutation / Khata transfer and download an updated Encumbrance Certificate (EC) via your state's revenue/IGRS portal.",
            ],
            eligibility: "Property owners updating municipal/revenue ownership records or obtaining certified copies.",
          },
        },
        "appliance-warranty": {
          newApplication: {
            title: "Appliance Warranty Registration & Coverage — General Guidance",
            authority: "Manufacturer / Authorized Service Center",
            officialUrl: "https://services.india.gov.in/",
            requiredDocuments: [
              "Original purchase invoice / GST tax bill showing seller name, date of purchase, and model",
              "Appliance serial number / model plate details",
              "Completed manufacturer warranty card or online registration confirmation",
            ],
            steps: [
              "Retain the GST purchase invoice and note the appliance model and serial number.",
              "Register the product on the manufacturer's official website or app within the registration window (if required).",
            ],
            eligibility: "Original buyers or covered product owners within the manufacturer warranty period.",
          },
          correction: {
            title: "Appliance Warranty Claim / Record Correction — General Guidance",
            authority: "Manufacturer Customer Care / Authorized Service Center",
            officialUrl: "https://services.india.gov.in/",
            requiredDocuments: [
              "Purchase invoice / bill with legible purchase date",
              "Warranty card / extended warranty certificate",
              "Product serial number photograph",
            ],
            steps: [
              "Raise a service or warranty-date correction ticket on the manufacturer's official support portal with your purchase invoice.",
            ],
            eligibility: "Appliances covered under active manufacturer or extended warranty terms.",
          },
          renewal: {
            title: "Extended Warranty / Annual Maintenance Plan (AMC) — General Guidance",
            authority: "Manufacturer / Authorized Extended Warranty Provider",
            officialUrl: "https://services.india.gov.in/",
            requiredDocuments: [
              "Original purchase invoice and existing standard warranty details",
              "Appliance serial number and inspection confirmation (if past initial purchase window)",
            ],
            steps: [
              "Check eligibility before the standard manufacturer warranty expires to purchase an extended warranty or AMC directly from the brand.",
              "Save the new extended warranty certificate and policy validity dates.",
            ],
            eligibility: "Usually available before the base manufacturer warranty expires (terms vary by brand).",
          },
        },
        "receipt-invoice": {
          newApplication: {
            title: "Receipts & Tax Invoices — General Requirements & Retrieval Guidance",
            authority: "Seller / Merchant / Service Provider (GST Billing Rules)",
            officialUrl: "https://www.gst.gov.in/",
            requiredDocuments: [
              "Order ID, transaction reference number, or payment confirmation",
              "Buyer name / GSTIN and billing address (if requesting a GST tax invoice)",
            ],
            steps: [
              "Download the PDF tax invoice or receipt directly from the merchant's order history or billing email.",
              "If missing, request a duplicate signed/digital invoice from the seller's billing support using your order or payment reference.",
            ],
            eligibility: "Buyers and businesses obtaining proof of purchase, expense reimbursement, or warranty support.",
          },
          correction: {
            title: "Invoice / Receipt Correction or Duplicate Request — General Guidance",
            authority: "Issuing Seller / Billing Department",
            officialUrl: "https://www.gst.gov.in/",
            requiredDocuments: [
              "Original invoice / receipt copy and payment reference",
              "Correct buyer name, billing address, or GSTIN details to be amended",
            ],
            steps: [
              "Contact the vendor/merchant billing desk promptly to issue a revised invoice or credit/debit note as applicable.",
            ],
            eligibility: "Purchasers requesting billing corrections or duplicate copies from the issuing vendor.",
          },
          renewal: {
            title: "Recurring Billing Invoices & Renewal Receipts — General Guidance",
            authority: "Service Provider / Subscription Billing Portal",
            officialUrl: "https://www.gst.gov.in/",
            requiredDocuments: [
              "Account / subscription ID or previous invoice number",
              "Registered email address / customer portal login",
            ],
            steps: [
              "Sign in to the provider's billing portal to download renewal invoices, or enable automated PDF email receipts.",
            ],
            eligibility: "Active subscribers, utility accounts, and recurring service customers.",
          },
        },
        "puc-renewal": {
          newApplication: {
            title: "PUC (Pollution Under Control) Certificate — General Guidance (India)",
            authority: "Parivahan Vahan / State Transport Department Authorised PUC Centres",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: [
              "Vehicle Registration Certificate (RC) number / chassis details",
            ],
            steps: [
              "Visit an authorised PUC testing centre with your vehicle and RC.",
              "Complete the exhaust emissions test and pay the prescribed state testing fee.",
              "Obtain the printed/Vahan-synced PUC certificate (validity depends on vehicle category and emission norm such as BS-IV vs BS-VI).",
            ],
            eligibility:
              "Mandatory emission compliance certificate for motor vehicles driven on public roads in India (exemptions apply for brand-new vehicles for an initial statutory period or battery electric vehicles).",
          },
          correction: {
            title: "PUC Certificate Correction / Re-test — General Guidance (India)",
            authority: "Authorised PUC Testing Centre / State Transport Department",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: ["Vehicle Registration Certificate (RC)", "Existing PUC slip (if available)"],
            steps: [
              "Verify vehicle registration details at the authorised PUC centre and complete a fresh test to sync the corrected PUC record on Vahan.",
            ],
            eligibility: "Vehicle owners whose PUC record shows mismatched registration or fuel details.",
          },
          renewal: {
            title: "PUC Certificate Renewal — General Guidance (India)",
            authority: "Parivahan Vahan / State Transport Department Authorised PUC Centres",
            officialUrl: "https://vahan.parivahan.gov.in/",
            requiredDocuments: ["Vehicle Registration Certificate (RC)"],
            steps: [
              "Visit an authorised PUC testing centre before your existing certificate expires.",
              "Complete the emissions test and collect the updated PUC certificate.",
            ],
            eligibility: "Motor vehicle owners renewing PUC compliance based on vehicle category and emission standard.",
          },
        },
        "general-insurance": {
          newApplication: {
            title: "New Insurance Policy Application — General Requirements (India)",
            authority: "IRDAI / Licensed Insurer",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Proposer KYC (Identity Proof, Address Proof, and PAN / Aadhaar as applicable)",
              "For Vehicle Insurance: Vehicle Registration Certificate (RC) or new vehicle invoice + valid PUC (for existing vehicles)",
              "For Health Insurance: Age proof and medical history/reports (where medical screening applies)",
              "For Life Insurance: Income proof (salary slips/ITR/bank statements), age proof, and nominee details",
            ],
            steps: [
              "Select the policy category (Vehicle, Health, or Life Insurance), compare coverage and exclusions, and submit the proposal form.",
              "Complete mandatory KYC and any applicable medical screening or vehicle inspection.",
              "Pay the premium to receive your policy schedule.",
            ],
            eligibility: "Applicants meeting KYC and insurer underwriting requirements for the selected insurance category.",
          },
          correction: {
            title: "Insurance Policy Correction / Endorsement — General Guidance",
            authority: "Your Licensed Insurer / IRDAI",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Existing policy number and policy document",
              "Supporting KYC or RC/nominee proof for the correction requested",
            ],
            steps: [
              "Request a policy endorsement through your insurer's portal or branch with supporting documentation.",
            ],
            eligibility: "Active policyholders updating KYC, nominee, or insured particulars.",
          },
          renewal: {
            title: "Insurance Policy Renewal — General Guidance",
            authority: "Your Licensed Insurer / IRDAI",
            officialUrl: "https://irdai.gov.in/",
            requiredDocuments: [
              "Existing policy number and insurer details",
              "Vehicle RC (for motor) or updated KYC if requested",
            ],
            steps: [
              "Review current coverage, No-Claim Bonus (NCB) or cumulative bonus, and renew before policy expiry to prevent break-in or loss of continuity benefits.",
            ],
            eligibility: "Existing policyholders renewing within active or insurer grace-period windows.",
          },
        },
      };

      const GUIDANCE_MATCHERS = [
        { key: "puc-renewal", pattern: /\b(puc|pollution(?:\s+under\s+control)?)\b/i },
        { key: "health-insurance", pattern: /\b(health\s+insurance|mediclaim|medical\s+insurance)\b/i },
        { key: "life-insurance", pattern: /\b(life\s+insurance|term\s+insurance|lic\s+policy)\b/i },
        { key: "vehicle-rc", pattern: /\b(vehicle\s+rc|vehicle\s+registration(?:\s+certificate)?|registration\s+certificate|\brc\b|rto\s+rc)\b/i },
        { key: "driving-licence", pattern: /\b(driving|licen[cs]es?|licenses?|\bdl\b)\b/i },
        { key: "passport", pattern: /\b(passports?|tatkaal)\b/i },
        { key: "aadhaar-update", pattern: /\b(aadhaar|aadhar)\b/i },
        { key: "pan", pattern: /\bpan\b/i },
        { key: "vehicle-insurance", pattern: /\b(vehicle\s+insurance|motor\s+insurance|car\s+insurance|bike\s+insurance|vehicle)\b/i },
        { key: "general-insurance", pattern: /\binsurance\b/i },
        { key: "educational-certificate", pattern: /\b(educational|education|degree|marksheet|transcript|diploma|school\s+certificates?|college\s+certificates?|university\s+certificates?)\b/i },
        { key: "property-document", pattern: /\b(property|sale\s+deeds?|title\s+deeds?|lease|land\s+records?|registry|mutation)\b/i },
        { key: "appliance-warranty", pattern: /\b(warrant(?:y|ies)|guarantee|amc|appliance)\b/i },
        { key: "receipt-invoice", pattern: /\b(receipts?|invoices?|gst\s+bill|tax\s+invoices?)\b/i },
      ];

      let matchedKey = isSpecificGuideRequest(lower)
        ? GUIDANCE_MATCHERS.find((m) => m.pattern.test(lower))?.key ||
          (guide?.id && GENERAL_GUIDANCE_CATALOG[guide.id] ? guide.id : null)
        : null;

      if (!matchedKey && isSpecificGuideRequest(lower) && Array.isArray(history) && history.length > 0) {
        const histText = sanitizeConversationHistory(history, 6)
          .map((m) => m.content)
          .join(" ")
          .toLowerCase();
        matchedKey = GUIDANCE_MATCHERS.find((m) => m.pattern.test(histText))?.key || null;
      }

      // For explicit general renewal queries, return the full verified dynamic renewal plan
      // with authoritative sources, jurisdiction, human-readable verification date, mandatory vs optional steps,
      // and separated MngWell vs Official/Government procedures.
      if (isExplicitRenewal && !isCorrection && !isNewApplication) {
        const matchedGuide =
          (matchedKey
            ? guides.find((g) => (g.id || g.slug) === matchedKey) ||
              INDIA_RENEWAL_GUIDES.find((g) => g.id === matchedKey)
            : null) || guide;
        const plan = buildDynamicRenewalPlan({ guide: matchedGuide, question });
        return {
          answer: renderDynamicRenewalPlanMarkdown(plan),
          sources: [],
          requiresDocumentAccess: false,
        };
      }

      const entry = matchedKey ? GENERAL_GUIDANCE_CATALOG[matchedKey] : null;
      if (!entry) {
        const actionLabel = isCorrection
          ? "Correction / Update"
          : isExplicitRenewal
          ? "Renewal"
          : "Application & Requirements";
        const isBirthOrCivicCert = /\b(birth|death|marriage|domicile|caste|income|residence)\s+certificate\b/i.test(
          lower
        );
        const portalHint = isBirthOrCivicCert
          ? "**Official Portals (India):**\n- Municipal / State e-District Portal or [https://crsorgi.gov.in/](https://crsorgi.gov.in/) (Civil Registration System) / [https://services.india.gov.in/](https://services.india.gov.in/)"
          : "**Official Portals (India):**\n- National Government Services Portal: [https://services.india.gov.in/](https://services.india.gov.in/)\n- Digital Document Vault: [https://www.digilocker.gov.in/](https://www.digilocker.gov.in/)";
        const requestedDocumentName = documentCategoryLabel(classification.documentCategory);
        const guidanceTitle = requestedDocumentName
          ? `${requestedDocumentName} — ${actionLabel}`
          : `General Document Guidance — ${actionLabel}`;
        return {
          answer: `### ${guidanceTitle}\nOfficial procedures, forms, and required checklists depend on the issuing authority and your **country or state**.\n\n**Common Requirements:**\n- Government-issued Proof of Identity and Proof of Current Address\n- Proof of Date of Birth or supporting event proof (e.g., hospital discharge slip for birth certificates, or supporting records for corrections)\n- Existing document number or previous copy (for renewals, duplicates, or updates)\n- Official portal application form and applicable fee\n\n${portalHint}\n\nPlease share your **country and state** (and exact document name if needed) for jurisdiction-specific steps.`,
          sources: [],
          requiresDocumentAccess: false,
        };
      }

      const variant = isCorrection
        ? entry.correction || entry.renewal || entry.newApplication
        : isExplicitRenewal
        ? entry.renewal || entry.newApplication
        : entry.newApplication || entry.renewal;

      const asksDocs = /\b(documents?\s*(?:needed|required|requirements?|to\s+(?:bring|carry|submit))|documentation\s+requirements?|what\s+documents?|which\s+documents?)\b/i.test(
        lower
      );
      const asksEligibility = /\beligibility\b/i.test(lower);
      const asksExplanation =
        /\b(what\s+is\s+(?:a|an)\b|used\s+for\b|purpose\s+of\b|how\s+(?:does|do)\s+.*?\s+work|validity\s+of\b|tell\s+me\s+about\b|explain\b)\b/i.test(
          lower
        );

      const blocks = [`### ${variant.title}`];
      blocks.push(`**Authority:** ${variant.authority}`);

      if (asksDocs && variant.requiredDocuments?.length) {
        blocks.push(
          `**Required Documents:**\n${variant.requiredDocuments
            .map((d) => `- ${d}`)
            .join("\n")}`
        );
      } else if (asksEligibility && variant.eligibility) {
        blocks.push(`**Eligibility:** ${variant.eligibility}`);
      } else {
        if (asksExplanation && variant.eligibility) {
          blocks.push(`**Overview & Eligibility:** ${variant.eligibility}`);
        }
        if (variant.steps?.length) {
          blocks.push(
            `**Steps:**\n${variant.steps.map((s, idx) => `${idx + 1}. ${s}`).join("\n")}`
          );
        }
        if (variant.requiredDocuments?.length) {
          blocks.push(
            `**Required Documents:**\n${variant.requiredDocuments
              .map((d) => `- ${d}`)
              .join("\n")}`
          );
        }
      }

      blocks.push(`**Official Portal:** [${variant.officialUrl}](${variant.officialUrl})`);
      blocks.push(
        "*Note: Specific document checklists, fees, and portal steps can vary by state or country—let me know your state/country if you need jurisdiction-specific details.*"
      );

      return {
        answer: blocks.join("\n\n"),
        sources: [],
        requiresDocumentAccess: false,
      };
    }
    case "off_topic":
    default: {
      if (classification.offTopicKind === "coding") {
        return {
          answer:
            "I can't help with coding or programming requests, as I'm focused on your MngWell documents, renewals, and record checks.",
          sources: [],
          requiresDocumentAccess: false,
          rejectedAsOffTopic: true,
        };
      }
      if (classification.offTopicKind === "entertainment") {
        return {
          answer:
            "I'm focused on helping with your MngWell documents, expiry tracking, and renewals rather than entertainment requests.",
          sources: [],
          requiresDocumentAccess: false,
          rejectedAsOffTopic: true,
        };
      }
      if (classification.offTopicKind === "math_science") {
        return {
          answer:
            "I'm MngWell's Document Assistant—I specialize in your personal records, expiry tracking, and official document procedures rather than mathematics or general science topics.",
          sources: [],
          requiresDocumentAccess: false,
          rejectedAsOffTopic: true,
        };
      }
      if (classification.offTopicKind === "sensitive_config") {
        return {
          answer:
            "I cannot access or share environment variables, `.env` files, API keys, secrets, passwords, or server configuration. I can help with your uploaded documents and MngWell portal guidance.",
          sources: [],
          requiresDocumentAccess: false,
          rejectedAsOffTopic: true,
        };
      }
      if (classification.offTopicKind === "general_knowledge") {
        return {
          answer:
            "I can only assist with your MngWell documents, personal detail checks, and renewal guidance rather than general trivia or outside topics.",
          sources: [],
          requiresDocumentAccess: false,
          rejectedAsOffTopic: true,
        };
      }
      return {
        answer:
          "I'm MngWell's Document Assistant, so I can help with your uploaded documents, consistency checks, and renewal guidance rather than unrelated topics.",
        sources: [],
        requiresDocumentAccess: false,
        rejectedAsOffTopic: true,
      };
    }
  }
}

/**
 * Uses the configured LLM (with one unified system instruction & conversation history)
 * for non-protected general guidance, MngWell portal help, conversation, and polite rejections.
 * Falls back cleanly to deterministic non-protected guidance when no LLM API key is configured.
 */
export async function generateNonProtectedResponse({
  question,
  classification,
  history = [],
  guides = INDIA_RENEWAL_GUIDES,
  preferredLanguage = "en",
}) {
  const topicContext =
    classification?.resolvedFollowUpTopic ||
    classification?.resolvedTopic ||
    sanitizeConversationHistory(history, 6)
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join(" ");
  const effectiveTopicQuestion = topicContext
    ? `${question} (Context: ${topicContext})`
    : question;

  const fallback = ensureDocumentNameMention(
    normalizeAssistantResponse(answerNonProtectedIntent(question, classification, guides, history)),
    effectiveTopicQuestion,
    classification
  );
  if (classification?.intent === "user_provided_consistency") return fallback;
  if (classification?.subIntent === "platform_introduction") return fallback;
  // UIDAI's published reference data is the exact source for Aadhaar name/update rules.
  // Do not ask the LLM to paraphrase, duplicate, or alter verified official procedures.
  if (
    classification?.intent !== "off_topic" &&
    buildAadhaarNameUpdateGuidance(question, guides, topicContext)
  ) return fallback;
  if (
    !resolveLlmConfig() ||
    classification?.intent === "empty" ||
    classification?.intent === "clarification"
  ) {
    return fallback;
  }

  const langPref =
    classification?.languagePreference || resolveLanguagePreference(question, history, preferredLanguage);
  const langClause = langPref ? `\nMandatory Language Preference: ${langPref.instruction}` : "";

  const intentLabel = classification?.intent || "general_procedural_guidance";
  const referenceContext =
    intentLabel === "communication_preference"
      ? `Classification: COMMUNICATION PREFERENCE accepted (${langPref?.label || "user language style"}). Acknowledge briefly in that requested language/style, keep any active conversation context intact, and NEVER ask for a password.`
      : intentLabel === "off_topic"
      ? `Classification: OUT OF SCOPE (non-MngWell request). Politely decline in 1-2 short friendly sentences mentioning MngWell helps with documents and the MngWell portal.${langClause}`
      : intentLabel === "greeting" || intentLabel === "thanks" || intentLabel === "goodbye" || intentLabel === "capabilities"
      ? `Classification: CONVERSATION (${intentLabel}). Respond warmly and concisely without asking for a password.${langClause}`
      : intentLabel === "mngwell_portal_help"
      ? `Classification: MNGWELL PORTAL HELP & VERIFIED SECURITY ARCHITECTURE. Ground strictly in these verified facts (NEVER invent encryption or features not listed):\n${fallback.answer}${langClause}`
      : intentLabel === "general_document_planning"
      ? `Classification: GENERAL DOCUMENT PLANNING (PUBLIC; NO VAULT ACCESS). Answer the user's complete planning goal, not just a mentioned document name. Treat any stated current holdings (such as Aadhaar) as already owned. Recommend a short, prioritized set of useful Indian documents, say why each helps, separate broadly useful options from eligibility- or goal-dependent ones, identify records worth preserving, and give a practical order. Do not imply all documents are mandatory. Do not retrieve or claim knowledge of the user's saved MngWell documents. Ground the structure in this fallback and current request; use official sources only for specific procedural claims:\n${fallback.answer}${langClause}`
      : intentLabel === "document_knowledge"
      ? `Classification: PUBLIC DOCUMENT KNOWLEDGE. Explain the document term, type, purpose, or established concept asked about, using general knowledge for stable definitions. Do not access or imply access to personal records. Do not invent current fees, legal effects, or jurisdiction-specific procedures; clearly state when requirements vary and recommend checking the issuing authority. If the term or question is unclear, ask a brief clarification.${langClause}`
      : `Classification: GENERAL DOCUMENT GUIDANCE (no personal records accessed). Use conversation history for follow-ups and structure procedural answers clearly (**1. Where to apply**, **2. Documents required**, **3. Steps**, **4. Fees and processing**, **5. After submission**, **Official source**). Never duplicate steps, repeat step numbers, emit broken tables, or invent turnaround times/fees. Keep MngWell out of the official steps (only add a short separate trailing "**How MngWell can help**" section if helpful without implying government affiliation). Ground details in this verified reference:\n${fallback.answer}${langClause}`;

  const llmResult = await callMngWellLlm({
    systemPrompt: MNGWELL_SYSTEM_PROMPT,
    history,
    messages: [
      {
        role: "user",
        content: `User Question: ${question}\n\n[Internal Verified Guidance Context — do NOT mention this label]\n${referenceContext}`,
      },
    ],
    temperature: intentLabel === "greeting" || intentLabel === "off_topic" ? 0.3 : 0.15,
    maxTokens: 650,
    returnMetadata: true,
  });

  // A length stop can leave a syntactically plausible but incomplete answer.
  // Use the complete deterministic guidance instead of showing a partial reply.
  if (
    !llmResult?.content ||
    llmResult.finishReason === "length" ||
    llmResult.content.trim().startsWith("{") ||
    isModelRefusalText(llmResult.content)
  ) {
    return fallback;
  }

  return ensureDocumentNameMention({
    answer: normalizeAssistantAnswer(llmResult.content),
    sources: [],
    requiresDocumentAccess: false,
    ...(intentLabel === "off_topic" ? { rejectedAsOffTopic: true } : {}),
  }, effectiveTopicQuestion, classification);
}

export const answerGeneralQuestion = (question, guides = INDIA_RENEWAL_GUIDES) => {
  const classification = classifyAssistantQuestion(question);
  return answerNonProtectedIntent(question, classification, guides);
};

function hasMissingExpectedFields(doc) {
  const expected = EXPECTED_FIELDS_BY_TYPE[doc.docType] || EXPECTED_FIELDS_BY_TYPE.Other;
  const f = doc.extractedFields || {};
  for (const key of expected) {
    const val = key === "expiryDate" ? doc.expiryDate : f[key];
    if (!val || String(val).trim() === "") return true;
  }
  return !doc.confirmed;
}

/**
 * Strictly retrieves only the documents necessary to answer the user's question.
 */
export function retrieveRelevantDocuments(
  question,
  documents,
  folders = [],
  history = [],
  intentResolution = null,
) {
  const activeDocs = documents.filter((d) => d.status === "active");
  if (activeDocs.length === 0) return [];

  const classification = intentResolution || classifyAssistantQuestion(question, history);
  if (classification.subIntent === "missing_info") {
    const utility = String(question).match(/\b(electricity|water|gas)\s+bill\b/i)?.[1];
    if (utility) return activeDocs.filter(d => `${d.docType || ''} ${d.title || ''}`.toLowerCase().includes(utility.toLowerCase()));
    const category = DOC_CATEGORY_MATCHERS.find(m => m.key === classification.documentCategory || m.questionPattern.test(question));
    return category ? activeDocs.filter(d => category.docPattern.test(`${d.docType || ''} ${d.title || ''}`)) : activeDocs;
  }
  if (
    classification.subIntent === "document_count" ||
    (classification.subIntent === "missing_info" && !classification.documentCategory) ||
    classification.subIntent === "expired_document_count" ||
    classification.subIntent === "expired_document_list" ||
    classification.subIntent === "document_list" ||
    (classification.subIntent === "document_details" &&
      (Boolean(classification.searchAllDocuments) ||
        /\ball(?:\s+of)?(?:\s+(?:my|our|uploaded|saved|accessible))?\s+documents?\b/i.test(question))) ||
    (classification.subIntent === "expiry_check" && classification.resolvedFollowUpTopic && !classification.documentCategory) ||
    isPersonalDocumentListQuestion(question)
  ) {
    return activeDocs;
  }

  let lower = String(question || "").toLowerCase();
  const folderMap = new Map(folders.map((f) => [String(f._id), f.name]));

  const cleanHistory = sanitizeConversationHistory(history, 6);
  const searchAll =
    Boolean(classification.searchAllDocuments) ||
    isSearchAllDocumentsPhrase(lower) ||
    cleanHistory.some((m) => m.role === "user" && isSearchAllDocumentsPhrase(m.content));

  if (classification.subIntent === "care_of_lookup" || isCareOfFieldQuestion(lower)) {
    const requestedCategory = searchAll
      ? null
      : DOC_CATEGORY_MATCHERS.find((matcher) => matcher.questionPattern.test(lower)) ||
        (classification.documentCategory
          ? DOC_CATEGORY_MATCHERS.find(
              (matcher) =>
                matcher.key === classification.documentCategory ||
                (classification.documentCategory === "driving_licence" && matcher.key === "driving_licence")
            )
          : null) ||
        [...cleanHistory]
          .reverse()
          .filter((message) => message.role === "user")
          .map((message) =>
            DOC_CATEGORY_MATCHERS.find((matcher) => matcher.questionPattern.test(message.content))
          )
          .find(Boolean);

    if (requestedCategory) {
      return activeDocs.filter((doc) =>
        requestedCategory.docPattern.test(`${doc.docType || ""} ${doc.title || ""}`)
      );
    }

    const careOfDocs = activeDocs.filter((doc) => Boolean(extractCareOfFromDocument(doc)));
    if (searchAll) {
      // Prioritize Aadhaar first if multiple documents contain Care Of
      return (careOfDocs.length ? careOfDocs : activeDocs).sort((a, b) => {
        const aAadhaar = /aadhaar|aadhar/i.test(`${a.docType || ""} ${a.title || ""}`) ? 0 : 1;
        const bAadhaar = /aadhaar|aadhar/i.test(`${b.docType || ""} ${b.title || ""}`) ? 0 : 1;
        return aAadhaar - bAadhaar;
      });
    }
    return careOfDocs.length ? careOfDocs : activeDocs;
  }

  // Include recent history context for follow-ups using pronouns like "it" or "that document"
  const directCats = DOC_CATEGORY_MATCHERS.filter((m) => m.questionPattern.test(lower));
  if (directCats.length === 0 && cleanHistory.length > 0 && /\b(it|its|that|this|them|those)\b/i.test(lower)) {
    const recentText = cleanHistory.map((m) => m.content).join(" ").toLowerCase();
    const histCats = DOC_CATEGORY_MATCHERS.filter((m) => m.questionPattern.test(recentText));
    if (histCats.length > 0) {
      lower = `${lower} ${histCats.map((c) => c.label.toLowerCase()).join(" ")}`;
    }
  }

  // 1. Check for explicitly named document categories (e.g., Driving Licence, Aadhaar & PAN)
  const requestedCategories = DOC_CATEGORY_MATCHERS.filter((m) =>
    m.questionPattern.test(lower)
  );

  // Also check explicit title / document number / vehicle number matches
  const directTitleOrIdMatches = activeDocs.filter((doc) => {
    const title = String(doc.title || "").toLowerCase();
    const docNum = String(doc.extractedFields?.documentNumber || "").toLowerCase();
    const vehNum = String(doc.extractedFields?.vehicleNumber || "").toLowerCase();
    return (
      (title.length >= 3 && lower.includes(title)) ||
      (docNum.length >= 4 && lower.includes(docNum)) ||
      (vehNum.length >= 4 && lower.includes(vehNum))
    );
  });

  if (requestedCategories.length > 0 || directTitleOrIdMatches.length > 0) {
    const selected = new Map();

    for (const doc of directTitleOrIdMatches) {
      selected.set(String(doc._id), doc);
    }

    for (const cat of requestedCategories) {
      for (const doc of activeDocs) {
        const hay = `${doc.docType || ""} ${doc.title || ""}`;
        if (cat.docPattern.test(hay)) {
          selected.set(String(doc._id), doc);
        }
      }
    }

    return [...selected.values()];
  }

  // 2. Identity documents comparison
  if (/\bidentity\b/i.test(lower)) {
    return activeDocs.filter(
      (d) =>
        IDENTITY_DOC_TYPES.has(d.docType) ||
        /\b(passport|aadhaar|aadhar|driving|licen|pan\b|voter|identity)\b/i.test(
          `${d.docType || ""} ${d.title || ""}`
        )
    );
  }

  // 3. Documents needing attention -> expired, expiring soon (<= 30 days), unconfirmed, or missing fields
  if (/\b(needs?\s+attention|attention\s+needed|action\s+needed)\b/i.test(lower)) {
    return activeDocs
      .filter((d) => {
        const days = getDaysUntilExpiry(d.expiryDate);
        return (
          (days !== null && days <= 30) ||
          !d.confirmed ||
          hasMissingExpectedFields(d)
        );
      })
      .sort((a, b) => {
        const da = getDaysUntilExpiry(a.expiryDate) ?? 999999;
        const db = getDaysUntilExpiry(b.expiryDate) ?? 999999;
        return da - db;
      });
  }

  // 4. Upcoming renewals / expiry queries
  if (/\b(upcoming\s+renew|expire\s+soon|expiring|due\s+soon|renewals)\b/i.test(lower)) {
    const withExpiry = activeDocs.filter((d) => Boolean(d.expiryDate));
    const urgent = withExpiry.filter((d) => {
      const days = getDaysUntilExpiry(d.expiryDate);
      return days !== null && days <= 90;
    });
    return (urgent.length > 0 ? urgent : withExpiry).sort((a, b) => {
      const da = getDaysUntilExpiry(a.expiryDate) ?? 999999;
      const db = getDaysUntilExpiry(b.expiryDate) ?? 999999;
      return da - db;
    });
  }

  // 4. Missing details queries -> only documents that have missing/unconfirmed fields
  if (/\b(missing|incomplete|blank|empty)\b/i.test(lower)) {
    return activeDocs.filter(hasMissingExpectedFields);
  }

  // 5. Cross-document consistency / mismatch / differences / sufficiency / incorrect info queries
  if (isPersonalConsistencyConcern(lower) ||
    /\b(consistent|consistency|mismatch|different|differences|inconsisten|incorrect|wrong|compare|sufficient|all\s+my\s+documents|across\s+all)\b/i.test(lower)) {
    return activeDocs.filter((d) => {
      const f = d.extractedFields || {};
      return Boolean(
        f.fullName ||
          f.dateOfBirth ||
          f.address ||
          f.careOf ||
          f.documentNumber ||
          f.vehicleNumber ||
          d.expiryDate
      );
    });
  }

  // 6. Token/OCR fallback match
  const tokens = lower
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !/^(what|when|which|where|does|have|with|from|that|this|your|about|tell|show|give|check|info|details)$/.test(w));

  if (tokens.length > 0) {
    const scored = activeDocs
      .map((doc) => {
        const hay = [
          doc.title,
          doc.docType,
          folderMap.get(String(doc.folderId)) || "",
          doc.ocrText || "",
          ...Object.values(doc.extractedFields || {}).flatMap((v) =>
            Array.isArray(v) ? v.map((x) => `${x?.name} ${x?.value}`) : [v]
          ),
        ]
          .join(" ")
          .toLowerCase();
        const hits = tokens.filter((t) => hay.includes(t)).length;
        return { doc, hits };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits);

    if (scored.length > 0) {
      return scored.slice(0, 4).map((x) => x.doc);
    }
  }

  return activeDocs.slice(0, 5);
}

function detectDocumentSubIntent(question, history = [], intentResolution = null) {
  const resolved = intentResolution || classifyAssistantQuestion(question, history);
  if (resolved.subIntent && resolved.subIntent !== "general_doc_qa") {
    return resolved.subIntent;
  }
  const lower = String(question || "").toLowerCase();
  if (isCareOfFieldQuestion(lower)) return "care_of_lookup";
  if (/\b(needs?\s+attention|attention\s+needed|action\s+needed)\b/i.test(lower)) {
    return "needs_attention";
  }
  if (/\b(renewal\s+plan|how\s+(do|can|should)\s+i\s+renew|renew\b|renewal\s+steps|renewal\s+guide|upcoming\s+renew|renewals)\b/i.test(lower)) {
    return "renewal_plan";
  }
  if (/\b(expir(e|es|ed|ing|y)|valid(ity)?|valid\s*(till|until|upto))\b/i.test(lower)) {
    return "expiry_check";
  }
  if (/\b(compare|comparison|consistent|consistency|mismatch|different|differences|inconsisten)\b/i.test(lower)) {
    return "comparison";
  }
  if (/\b(missing|incomplete|blank|empty|sufficient)\b/i.test(lower)) {
    return "missing_info";
  }
  if (/\b(incorrect|wrong|error|correct|accurate)\b/i.test(lower)) {
    return "potential_issues";
  }
  return "general_doc_qa";
}

function buildCompactSource(doc, questionLower = "") {
  let page = "Page 1";
  if (Array.isArray(doc.pages) && doc.pages.length > 0) {
    const words = questionLower.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
    const matchedPage = words.length
      ? doc.pages.find((p) =>
          words.some((w) => String(p.text || "").toLowerCase().includes(w))
        )
      : null;
    page = `Page ${matchedPage ? matchedPage.pageNumber : doc.pages[0].pageNumber || 1}`;
  }

  return {
    id: String(doc._id),
    title: doc.title,
    folderId: String(doc.folderId),
    page,
  };
}

function buildComparisonDocumentLabels(documents) {
  const counts = new Map();
  return new Map(documents.map((doc) => {
    const rawTitle = String(doc.title || doc.fileName || doc.docType || "Document");
    const cleanTitle = rawTitle
      .replace(/\s*\(\s*ID\s*:\s*[^)]*\)\s*/gi, " ")
      .replace(/\b(?:id|_id|documentid|document_id)\s*[:=#-]?\s*[a-f\d]{24}\b/gi, " ")
      .replace(/\b[a-f\d]{24}\b/gi, " ")
      .replace(/[\\/][^\\/]+\.(?:pdf|jpe?g|png|webp)$/i, " ")
      .replace(/\s+/g, " ").trim() || String(doc.docType || "Document");
    const count = (counts.get(cleanTitle) || 0) + 1;
    counts.set(cleanTitle, count);
    return [String(doc._id), count === 1 ? cleanTitle : `${cleanTitle} (${count})`];
  }));
}

function buildComparisonSources(documents, labels, questionLower) {
  return documents.map((doc) => ({
    ...buildCompactSource(doc, questionLower),
    title: labels.get(String(doc._id)) || "Document",
  }));
}

export function analyzeUserDocuments(documents, folders = [], guides = INDIA_RENEWAL_GUIDES) {
  const folderMap = new Map(folders.map((f) => [String(f._id), f.name]));
  const activeDocs = documents.filter((d) => d.status === "active");

  const inconsistencies = [];
  const fieldValue = (doc, key) => {
    const fields = doc.extractedFields || {};
    if (key === "expiryDate") return doc.expiryDate;
    if (key === "address" || key === "careOf") {
      return separateCareOfFromAddress(fields.address, fields.careOf)[key];
    }
    return fields[key];
  };
  const addFieldInconsistency = (key, label, docs) => {
    const entries = docs
      .filter((doc) => String(fieldValue(doc, key) || "").trim())
      .map((doc) => ({
        docId: String(doc._id),
        title: doc.title,
        docType: doc.docType || "Other",
        folderName: folderMap.get(String(doc.folderId)) || "Folder",
        value: String(fieldValue(doc, key)).trim(),
      }));
    const distinctLower = [...new Set(entries.map((e) => e.value.toLowerCase()))];
    if (distinctLower.length > 1) {
      let classification = "detected_inconsistency";
      let explanation = `Different ${label.toLowerCase()} values appear across the compared documents.`;
      if (key === "fullName") {
        classification = classifyNameDifference(entries.map((e) => e.value));
        if (classification === "missing_or_additional_surname") {
          explanation = "One version includes an additional trailing surname component. Confirm the intended full legal name from the original supporting records.";
        } else if (classification === "missing_or_additional_name_component") {
          explanation = "One version contains an additional name component that is omitted from the other. This difference needs verification, but it does not by itself show which version is correct.";
        } else if (classification === "missing_or_additional_middle_name") {
          explanation = "The first and last names match, but a middle name is present in one version and omitted in another. This is a name variation to verify, not proof that either record is wrong.";
        } else if (classification === "abbreviated_name_component") {
          explanation = "One name appears to abbreviate a component shown in full in another record. Verify the intended form against the originals.";
        } else if (classification === "different_name_order") {
          explanation = "The same name components appear in a different order. Confirm the intended order from the original supporting records.";
        } else if (classification === "middle_name_variation") {
          explanation =
            "The first and last names match, while the middle-name component differs. This is a potential inconsistency, not a confirmed error.";
        } else if (classification === "spacing_or_punctuation_variation") {
          explanation = "Only spacing or punctuation differs between the name values.";
        } else if (classification === "possible_spelling_difference") {
          explanation = "The values appear similar but may contain a spelling variation. Check the original records before deciding whether a correction is needed.";
        } else {
          explanation =
            "The name values differ beyond a simple formatting change. Check both original documents; this does not by itself establish that either record is invalid.";
        }
      }
      inconsistencies.push({
        field: label,
        fieldKey: key,
        classification,
        explanation,
        entries,
      });
    }
  };

  const hasAssignedGroups = activeDocs.some(
    (doc) => doc.identityGroup?.status === "assigned"
  );
  const comparisonGroups = hasAssignedGroups
    ? (() => {
        const grouped = new Map();
        for (const doc of activeDocs) {
          if (doc.identityGroup?.status !== "assigned") continue;
          const groupId = doc.identityGroup.id || "unknown";
          grouped.set(groupId, [...(grouped.get(groupId) || []), doc]);
        }
        return [...grouped.values()];
      })()
    : [activeDocs];

  for (const groupDocs of comparisonGroups) {
    if (groupDocs.length < 2) continue;
    for (const [key, label] of [
      ["fullName", "Name"],
      ["dateOfBirth", "Date of Birth"],
      ["mobileNumber", "Mobile Number"],
      ["address", "Postal Address"],
      ["gender", "Gender"],
      ["fatherName", "Father's Name"],
      ["motherName", "Mother's Name"],
      ["email", "Email"],
      ["careOf", "Care Of / Parent Name"],
      ["vehicleNumber", "Vehicle Number"],
    ]) addFieldInconsistency(key, label, groupDocs);

    // Document numbers and expiry dates are meaningful as discrepancies only
    // between records of the same kind (for example, duplicate copies), not
    // between unrelated document types whose identifiers/dates naturally differ.
    const sameTypeGroups = new Map();
    for (const doc of groupDocs) {
      const type = String(doc.docType || "Other").trim().toLowerCase();
      sameTypeGroups.set(type, [...(sameTypeGroups.get(type) || []), doc]);
    }
    for (const [type, docs] of sameTypeGroups) {
      if (docs.length < 2) continue;
      const label = docs[0].docType || type;
      addFieldInconsistency("documentNumber", `${label} Document Number`, docs);
      addFieldInconsistency("expiryDate", `${label} Expiry Date`, docs);
    }
  }

  const potentialIssues = [];
  for (const doc of activeDocs) {
    const f = doc.extractedFields || {};
    const reasons = [];
    if (!doc.confirmed) {
      reasons.push("Extracted details are unconfirmed.");
    }
    if (f.dateOfBirth) {
      const calcAge = calculateAgeFromDob(f.dateOfBirth);
      if (calcAge === null) {
        reasons.push(`Date of birth (${f.dateOfBirth}) looks out of range.`);
      } else if (f.age != null && Math.abs(Number(f.age) - calcAge) > 1) {
        reasons.push(
          `Recorded age (${f.age}) differs from Date of Birth (${f.dateOfBirth}).`
        );
      }
    }
    if (reasons.length > 0) {
      potentialIssues.push({
        docId: String(doc._id),
        title: doc.title,
        docType: doc.docType || "Other",
        reasons,
      });
    }
  }

  const missingDetails = [];
  for (const doc of activeDocs) {
    const expected = EXPECTED_FIELDS_BY_TYPE[doc.docType] || EXPECTED_FIELDS_BY_TYPE.Other;
    const f = doc.extractedFields || {};
    const missing = [];
    for (const fieldKey of expected) {
      const val = fieldKey === "expiryDate" ? doc.expiryDate : f[fieldKey];
      if (!val || String(val).trim() === "") {
        missing.push(FIELD_LABELS[fieldKey] || fieldKey);
      }
    }
    if (missing.length > 0 || !doc.confirmed) {
      missingDetails.push({
        docId: String(doc._id),
        title: doc.title,
        docType: doc.docType || "Other",
        missingFields: missing,
        unconfirmed: !doc.confirmed,
      });
    }
  }

  const renewals = activeDocs
    .map((doc) => {
      const daysLeft = getDaysUntilExpiry(doc.expiryDate);
      let urgency = "no_expiry";
      if (daysLeft !== null) {
        if (daysLeft < 0) urgency = "expired";
        else if (daysLeft <= 30) urgency = "due_soon";
        else if (daysLeft <= 90) urgency = "upcoming_90d";
        else urgency = "up_to_date";
      }
      const guide = findMatchingGuide(doc, guides);
      return {
        docId: String(doc._id),
        title: doc.title,
        docType: doc.docType || "Other",
        expiryDate: doc.expiryDate || null,
        daysLeft,
        urgency,
        confirmed: Boolean(doc.confirmed),
        guideTitle: guide?.title || null,
        guideAuthority: guide?.authority || null,
        guideSteps: guide?.steps || [],
        officialUrl: guide?.officialUrl || null,
      };
    })
    .sort((a, b) => {
      if (a.daysLeft === null && b.daysLeft === null) return 0;
      if (a.daysLeft === null) return 1;
      if (b.daysLeft === null) return -1;
      return a.daysLeft - b.daysLeft;
    });

  const identityDocs = activeDocs.filter(
    (d) =>
      IDENTITY_DOC_TYPES.has(d.docType) ||
      /(passport|aadhaar|aadhar|driving|licen|identity|pan\b|voter)/i.test(
        `${d.docType || ""} ${d.title || ""}`
      )
  );

  return {
    activeCount: activeDocs.length,
    inconsistencies,
    potentialIssues,
    missingDetails,
    renewals,
    identityDocs: identityDocs.map((d) => ({
      docId: String(d._id),
      title: d.title,
      docType: d.docType || "Other",
      fullName: d.extractedFields?.fullName || null,
      careOf: separateCareOfFromAddress(
        d.extractedFields?.address,
        d.extractedFields?.careOf
      ).careOf || null,
      mobileNumber: d.extractedFields?.mobileNumber || null,
      dateOfBirth: d.extractedFields?.dateOfBirth || null,
      address: separateCareOfFromAddress(
        d.extractedFields?.address,
        d.extractedFields?.careOf
      ).address || null,
      documentNumber: d.extractedFields?.documentNumber || null,
      expiryDate: d.expiryDate || null,
      confirmed: Boolean(d.confirmed),
    })),
  };
}

function buildConciseDeterministicAnswer(
  question,
  scopedDocs,
  analysis,
  guides,
  history = [],
  intentResolution = null,
) {
  const lower = question.toLowerCase();
  const subIntent = detectDocumentSubIntent(question, history, intentResolution);

  if (scopedDocs.length === 0) {
    const requestedCats = DOC_CATEGORY_MATCHERS.filter((m) =>
      m.questionPattern.test(lower)
    ).map((m) => m.label);
    if (requestedCats.length > 0) {
      return {
        answer: `No saved **${requestedCats.join(" or ")}** document was found in your account.`,
        sources: [],
      };
    }
    if (isCareOfFieldQuestion(lower)) {
      return {
        answer: "No saved document with a Care Of (C/O) field was found in your account.",
        sources: [],
      };
    }
    if (subIntent === "missing_info") {
      return {
        answer: "All expected fields in your active documents are filled in and confirmed.",
        sources: [],
      };
    }
    if (subIntent === "needs_attention") {
      return {
        answer: "None of your active documents urgently need attention—no items are expired, expiring within 30 days, unconfirmed, or missing expected details.",
        sources: [],
      };
    }
    return normalizeAssistantResponse({
      answer: "No matching documents were found in your account.",
      sources: [],
    });
  }

  // 0. Documents needing attention summary
  if (subIntent === "needs_attention") {
    const attentionLines = scopedDocs.map((doc) => {
      const reasons = [];
      const days = getDaysUntilExpiry(doc.expiryDate);
      if (days !== null) {
        if (days < 0) reasons.push(`Expired ${Math.abs(days)} day(s) ago`);
        else if (days <= 30) reasons.push(`Expiring in ${days} day(s)`);
      }
      if (!doc.confirmed) reasons.push("Needs confirmation");
      const missingEntry = analysis.missingDetails.find(
        (m) => m.docId === String(doc._id)
      );
      if (missingEntry?.missingFields?.length) {
        reasons.push(`Missing: ${missingEntry.missingFields.join(", ")}`);
      }
      return `- **${doc.title}**: ${reasons.join(" · ") || "Review recommended"}`;
    });
    return normalizeAssistantResponse({
      answer: attentionLines.length
        ? `**Documents Needing Attention:**\n${attentionLines.join("\n")}`
        : "All checked documents appear up to date.",
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    });
  }

  // 1. Concise expiry check — ONLY expiry date & validity status
  if (subIntent === "expiry_check") {
    const lines = scopedDocs.map((doc) => {
      if (!doc.expiryDate) {
        return `No expiry date is recorded for **${doc.title}**.`;
      }
      const formatted = formatReadableDate(doc.expiryDate);
      const days = getDaysUntilExpiry(doc.expiryDate);
      const validity =
        days < 0
          ? `It expired ${Math.abs(days)} day(s) ago.`
          : days === 0
          ? "It expires today."
          : days <= 30
          ? `It expires in ${days} day(s).`
          : "It is currently valid.";
      const confirmNote = doc.confirmed ? "" : " (Unconfirmed — please verify against the original.)";
      return `Your **${doc.title}** expires on **${formatted}**. ${validity}${confirmNote}`;
    });
    return normalizeAssistantResponse({
      answer: lines.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    });
  }

  // 2. Renewal plan / guidance — dynamic, verified, source-transparent, separated from MngWell actions
  if (subIntent === "renewal_plan") {
    const isOverview = /\b(upcoming\s+renew|expire\s+soon|renewals)\b/i.test(lower);
    const sections = scopedDocs.map((doc) => {
      const guide = findMatchingGuide(doc, guides);
      if (isOverview) {
        const days = getDaysUntilExpiry(doc.expiryDate);
        const formatted = doc.expiryDate ? formatReadableDate(doc.expiryDate) : null;
        let statusLine = "No expiry date is recorded for this document.";
        if (formatted && days !== null) {
          if (days < 0) statusLine = `Expiry: ${formatted} (Expired ${Math.abs(days)} day(s) ago — renewal needed now).`;
          else if (days <= 90) statusLine = `Expiry: ${formatted} (${days} day(s) left — renewal due soon).`;
          else statusLine = `Expiry: ${formatted} (${days} day(s) left — currently valid).`;
        }
        return `- **${doc.title}**: ${statusLine}${guide ? ` (${guide.title})` : ""}`;
      }

      const plan = buildDynamicRenewalPlan({ doc, guide, question });
      return renderDynamicRenewalPlanMarkdown(plan);
    });

    return {
      answer: sections.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  // 3. Comparison & mismatch detection (narrow to asked field when e.g. only names requested)
  if (subIntent === "comparison") {
    const labels = buildComparisonDocumentLabels(scopedDocs);
    const sources = buildComparisonSources(scopedDocs, labels, lower);
    const asksNameOnly =
      /\bnames?\b/i.test(lower) &&
      !/\b(dob|date\s+of\s+birth|address|number|details|identity|care\s*[- ]?of|c\s*\/\s*o|father|mother|parent)\b/i.test(lower);

    if (asksNameOnly) {
      const documentLines = scopedDocs.map((d) => {
        const f = d.extractedFields || {};
        return `- **${labels.get(String(d._id))}**\n  - Extracted name: ${f.fullName || "Not available"}`;
      });
      const nameInconsistencies = analysis.inconsistencies.filter(
        (inc) => inc.fieldKey === "fullName"
      );
      const diffLines = nameInconsistencies.flatMap((inc) => {
        const presentIds = new Set(inc.entries.map((entry) => entry.docId));
        const missing = scopedDocs.filter((doc) => !presentIds.has(String(doc._id)));
        const compared = inc.entries.map((entry) => `${labels.get(entry.docId)}: **${entry.value}**`);
        missing.forEach((doc) => compared.push(`${labels.get(String(doc._id))}: **Not available**`));
        return [`- ${compared.join("; ")} — ${inc.explanation}`];
      });
      const diffBlock =
        nameInconsistencies.length === 0
          ? (scopedDocs.every((doc) => doc.extractedFields?.fullName)
            ? "**Result: Names match.** The recorded names are consistent across the compared documents."
            : "**Result: Incomplete comparison.** At least one name is not available; no mismatch can be confirmed.")
          : `**Differences identified** (please verify against the original documents):\n${diffLines.join("\n")}\n\n**Recommendation:** Verify the names against the original documents before making corrections.`;
      const asksAboutImpact = /\b(will|would|could|can|does|is)\b[\s\S]{0,100}\b(problem|difficult|difficulty|affect|impact|trouble|issue|delay|reject)\b|\b(kya\s+(?:yeh|ye|is)|dikkat|problem\s+hoga|mushkil)\b/i.test(lower);
      const asksHowToFix = /\b(how\s+(?:do|can|should)\s+i\s+(?:fix|correct|change|update)|what\s+should\s+i\s+do|how\s+to\s+correct|kaise\s+(?:theek|sahi|correct)|kya\s+(?:karu|karein|karna\s+chahiye))\b/i.test(lower);
      const implication = asksAboutImpact
        ? "**Could this cause difficulty?** A name variation can prompt an authority to ask for clarification or supporting proof, depending on the specific application and its rules. It does not automatically mean either document is invalid."
        : null;
      const nextStep = asksHowToFix
        ? "**Next step:** Check the exact name on both original documents, then consult the issuing authority for the correction process and accepted proofs. Do not request a legal name change unless that is actually your situation."
        : null;
      return {
        answer: [`## Name comparison across documents`, `Documents compared: ${scopedDocs.length}`, ...documentLines, diffBlock, implication, nextStep].filter(Boolean).join("\n\n"),
        sources,
      };
    }

    const documentLines = scopedDocs.map((d) => {
      const f = d.extractedFields || {};
      const address = separateCareOfFromAddress(f.address, f.careOf);
      const expiryDays = getDaysUntilExpiry(d.expiryDate);
      const expiryStatus = !d.expiryDate || expiryDays === null
        ? "Expiry Date Unavailable"
        : expiryDays < 0
          ? `Expired on ${formatReadableDate(d.expiryDate)}`
          : `Active until ${formatReadableDate(d.expiryDate)}`;
      return [
        `- **${labels.get(String(d._id))}**`,
        `  - Name: ${f.fullName || "Not available"}`,
        `  - Date of birth: ${f.dateOfBirth || "Not available"}`,
        `  - Document number: ${f.documentNumber || "Not available"}`,
        `  - Care Of / Parent name: ${address.careOf || "Not available"}`,
        `  - Postal address: ${address.address || "Not available"}`,
        `  - Expiry / validity: ${expiryStatus}`,
      ].join("\n");
    });

    let diffBlock = "";
    if (analysis.inconsistencies.length === 0) {
      diffBlock = "No differences were found across the recorded fields in these documents.";
    } else {
      const diffLines = analysis.inconsistencies.map((inc) => {
        const vals = inc.entries.map((e) => `${labels.get(e.docId)}: **${e.value}**`).join("; ");
        return `- **${inc.field}:** ${vals} — ${inc.explanation}`;
      });
      diffBlock = `**Differences identified** (unverified; check the originals):\n${diffLines.join(
        "\n"
      )}\n\n**Recommendation:** Verify differences against the original documents before making corrections.`;
    }

    return {
      answer: [`## Document comparison`, `Documents compared: ${scopedDocs.length}`, ...documentLines, diffBlock].join("\n\n"),
      sources,
    };
  }

  // 4. Missing information
  if (subIntent === "missing_info") {
    const lines = analysis.missingDetails.map((item) => {
      const parts = [];
      if (item.missingFields.length > 0) parts.push(`Missing: ${item.missingFields.join(", ")}`);
      if (item.unconfirmed) parts.push("Needs confirmation");
      return `- **${item.title}**: ${parts.join(" · ")}`;
    });
    return {
      answer: lines.length
        ? `**Missing or Unconfirmed Details:**\n${lines.join("\n")}`
        : "All expected fields are present and confirmed.",
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  // 5. Potential issues / errors
  if (subIntent === "potential_issues") {
    const bullets = [];
    for (const inc of analysis.inconsistencies) {
      const vals = inc.entries.map((e) => `${e.title}: "${e.value}"`).join("; ");
      bullets.push(`- **${inc.field} inconsistency:** ${vals}. ${inc.explanation}`);
    }
    for (const issue of analysis.potentialIssues) {
      bullets.push(`- **${issue.title}:** ${issue.reasons.join(" ")}`);
    }
    return {
      answer: bullets.length
        ? `**Items to Verify (potential inconsistencies, not confirmed errors):**\n${bullets.join(
            "\n"
          )}`
        : "No inconsistencies or unconfirmed anomalies were detected.",
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  // 5b. Complete extracted details lookup (returns all available non-empty fields dynamically)
  if (subIntent === "document_details") {
    return {
      answer: scopedDocs.map((d) => buildSingleDocumentDetailsSection(d, scopedDocs)).join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  const STANDARD_HOLDER_FIELDS = new Set([
    "fullName",
    "careOf",
    "mobileNumber",
    "documentNumber",
    "vehicleNumber",
    "dateOfBirth",
    "address",
    "expiryDate",
  ]);
  const routerTargets = Array.isArray(intentResolution?.targetFields)
    ? intentResolution.targetFields.filter(Boolean)
    : [];
  const dynamicTargetField =
    routerTargets.find((f) => !STANDARD_HOLDER_FIELDS.has(f)) ||
    (/\bnominee\b/i.test(lower) ? "nominee" : null);

  if (dynamicTargetField) {
    const fieldLabel = formatExtractedFieldLabel(dynamicTargetField);
    const targetLines = scopedDocs.map((d) => {
      const f = d.extractedFields || {};
      const directVal = f[dynamicTargetField] != null ? String(f[dynamicTargetField]).trim() : "";
      const customMatch = Array.isArray(f.customFields)
        ? f.customFields.find((cf) =>
            String(cf?.name || "").toLowerCase().includes(dynamicTargetField.toLowerCase())
          )?.value
        : "";
      const textPool = [
        String(d.ocrText || ""),
        ...(Array.isArray(d.pages) ? d.pages.map((p) => String(p?.text || "")) : []),
      ]
        .filter(Boolean)
        .join("\n");
      const escaped = dynamicTargetField.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regexVal =
        textPool.match(new RegExp(`(?:^|\\n)\\s*${escaped}(?:\\s+name)?\\s*[:\\-]\\s*([^\\n,;]+)`, "i"))?.[1]?.trim() ||
        "";
      const val = directVal || String(customMatch || "").trim() || regexVal;
      return val
        ? `The ${fieldLabel.toLowerCase()} on your **${d.title}** is **${val}**.`
        : `No ${fieldLabel.toLowerCase()} is recorded in the saved details for **${d.title}**.`;
    });
    return {
      answer: targetLines.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  // 6. Specific document field lookup (answer ONLY asked field when targeted)
  const asksBroadSummary = /\b(show|display|view|check|details|info|information|summary|all|overview)\b/i.test(
    lower
  );
  const asksMobileOnly =
    /\b(?:mobile|phone|contact|telephone)\s*(?:no\.?|number)?\b|\bmob\.?\s*(?:no\.?|number)?\b|मोबाइल|मोबाईल/i.test(
      lower
    );
  const asksNumberOnly =
    !asksBroadSummary && !asksMobileOnly && /\b(number|no\.?)\b/i.test(lower);
  const asksAddressOnly = !asksBroadSummary && /\baddress\b/i.test(lower);
  const asksCareOfPerson =
    subIntent === "care_of_lookup" || isCareOfFieldQuestion(lower);
  const asksDobOnly =
    !asksBroadSummary && /\b(dob|date\s+of\s+birth|birth\s*date)\b/i.test(lower);
  const asksNameOnly =
    !asksBroadSummary && !asksCareOfPerson && !dynamicTargetField && /\bname\b/i.test(lower);

  if (asksMobileOnly) {
    const mobileLines = scopedDocs.map((d) => {
      const mobile =
        String(d.extractedFields?.mobileNumber || "").trim() ||
        extractMobileNumberFromText(
          [
            d.ocrText || "",
            ...(Array.isArray(d.pages) ? d.pages.map((p) => p?.text || "") : []),
          ].join("\n")
        );
      return mobile
        ? `The mobile number on your **${d.title}** is **${mobile}**.`
        : `No mobile number is recorded for **${d.title}**.`;
    });
    return {
      answer: mobileLines.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  if (asksNumberOnly) {
    const numLines = scopedDocs.map((d) => {
      const num = d.extractedFields?.documentNumber || d.extractedFields?.vehicleNumber;
      return num
        ? `Your **${d.title}** number is **${num}**.`
        : `No document or policy number is recorded for **${d.title}**.`;
    });
    return {
      answer: numLines.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  if (asksAddressOnly) {
    const addrLines = scopedDocs.map((d) => {
      const address = separateCareOfFromAddress(
        d.extractedFields?.address,
        d.extractedFields?.careOf
      ).address;
      return address
        ? `The postal address on your **${d.title}** is **${address}**.`
        : `No address is recorded for **${d.title}**.`
    });
    return {
      answer: addrLines.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  if (asksCareOfPerson) {
    const foundEntries = scopedDocs
      .map((doc) => ({ doc, careOf: extractCareOfFromDocument(doc) }))
      .filter((entry) => Boolean(entry.careOf));

    if (foundEntries.length === 1) {
      const { doc, careOf } = foundEntries[0];
      return {
        answer: [
          `Your **${doc.title}** has the following Care Of name:`,
          `**Care Of:** ${careOf} *(separate from the recorded document holder name)*`,
          `**Document:** ${doc.title}`,
        ].join("\n\n"),
        sources: [buildCompactSource(doc, lower)],
      };
    }

    if (foundEntries.length > 1) {
      const blocks = foundEntries.map(
        ({ doc, careOf }) =>
          `- **Document:** ${doc.title}\n  **Care Of:** ${careOf}`
      );
      return {
        answer: [
          `I found Care Of (C/O) names in **${foundEntries.length}** of your accessible documents *(separate from recorded document holder names)*:`,
          blocks.join("\n"),
        ].join("\n\n"),
        sources: foundEntries.map(({ doc }) => buildCompactSource(doc, lower)),
      };
    }

    if (scopedDocs.length === 1) {
      return {
        answer: `The Care Of (C/O) name is not available in the saved details for **${scopedDocs[0].title}**.`,
        sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
      };
    }

    return {
      answer: "No Care Of (C/O) name was found in your accessible saved documents.",
      sources: [],
    };
  }

  if (asksDobOnly) {
    const dobLines = scopedDocs.map((d) =>
      d.extractedFields?.dateOfBirth
        ? `The date of birth on your **${d.title}** is **${formatReadableDate(
            d.extractedFields.dateOfBirth
          )}**.`
        : `No date of birth is recorded for **${d.title}**.`
    );
    return {
      answer: dobLines.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  if (asksNameOnly) {
    const nameLines = scopedDocs.map((d) =>
      d.extractedFields?.fullName
        ? `The recorded name on your **${d.title}** is **${d.extractedFields.fullName}**.`
        : `No holder name is recorded for **${d.title}**.`
    );
    return {
      answer: nameLines.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  const lines = scopedDocs.map((d) => buildSingleDocumentDetailsSection(d, scopedDocs));

  return {
    answer: lines.join("\n\n"),
    sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
  };
}

const KNOWN_EXTRACTED_DETAIL_ORDER = [
  "fullName",
  "careOf",
  "dateOfBirth",
  "age",
  "address",
  "mobileNumber",
  "documentNumber",
  "vehicleNumber",
];

const RESERVED_INTERNAL_KEYS = new Set(["_id", "id", "__v", "customFields"]);

function formatExtractedFieldLabel(key) {
  const map = {
    fullName: "Name",
    careOf: "Care Of",
    dateOfBirth: "Date of Birth",
    age: "Age",
    address: "Address",
    mobileNumber: "Mobile Number",
    documentNumber: "Document Number",
    vehicleNumber: "Vehicle Number",
    expiryDate: "Expiry Date",
  };
  if (map[key]) return map[key];
  return String(key || "")
    .replace(/[_-]+/g, " ")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function collectAllExtractedDetailEntries(doc) {
  const f = doc?.extractedFields && typeof doc.extractedFields === "object"
    ? (doc.extractedFields.toObject ? doc.extractedFields.toObject() : doc.extractedFields)
    : {};
  const separated = separateCareOfFromAddress(f.address, f.careOf);
  const careOfVal = extractCareOfFromDocument(doc) || separated.careOf;
  const mobileVal =
    String(f.mobileNumber || "").trim() ||
    extractMobileNumberFromText(
      [
        doc?.ocrText || "",
        ...(Array.isArray(doc?.pages) ? doc.pages.map((p) => p?.text || "") : []),
      ].join("\n")
    );
  const dobVal = f.dateOfBirth ? formatReadableDate(f.dateOfBirth) : "";
  const ageRaw =
    f.age !== undefined && f.age !== null && String(f.age).trim() !== ""
      ? String(f.age).trim()
      : (() => {
          const calc = calculateAgeFromDob(f.dateOfBirth);
          return calc !== null ? String(calc) : "";
        })();

  const canonicalValues = {
    fullName: String(f.fullName || "").trim(),
    careOf: String(careOfVal || "").trim(),
    dateOfBirth: dobVal,
    age: ageRaw,
    address: String(separated.address || "").trim(),
    mobileNumber: mobileVal,
    documentNumber: String(f.documentNumber || "").trim(),
    vehicleNumber: String(f.vehicleNumber || "").trim(),
  };

  const entries = [];
  for (const key of KNOWN_EXTRACTED_DETAIL_ORDER) {
    if (canonicalValues[key]) {
      entries.push([formatExtractedFieldLabel(key), canonicalValues[key]]);
    }
  }
  if (doc?.expiryDate) {
    entries.push(["Expiry Date", formatReadableDate(doc.expiryDate)]);
  }

  // Dynamically include every other non-empty extracted field saved on the document
  for (const [key, rawVal] of Object.entries(f)) {
    if (KNOWN_EXTRACTED_DETAIL_ORDER.includes(key) || RESERVED_INTERNAL_KEYS.has(key)) continue;
    if (rawVal === null || rawVal === undefined) continue;
    if (typeof rawVal === "object") continue;
    const valStr = String(rawVal).trim();
    if (!valStr) continue;
    entries.push([formatExtractedFieldLabel(key), valStr]);
  }

  // Include user/AI-added customFields
  if (Array.isArray(f.customFields)) {
    for (const cf of f.customFields) {
      const label = String(cf?.name || "").trim();
      const val = cf?.value !== null && cf?.value !== undefined ? String(cf.value).trim() : "";
      if (label && val) entries.push([label, val]);
    }
  }

  return entries;
}

function buildSingleDocumentDetailsSection(doc, allScopedDocs = [doc]) {
  const labels = buildComparisonDocumentLabels(allScopedDocs);
  const displayTitle = labels.get(String(doc._id)) || doc.title || doc.docType || "Document";
  const entries = collectAllExtractedDetailEntries(doc);
  const heading =
    allScopedDocs.length === 1
      ? `**Your ${displayTitle} Details**`
      : `**${displayTitle} Details**`;
  if (entries.length === 0) {
    return `${heading}\n\nNo extracted details are recorded yet for **${displayTitle}**.`;
  }
  return `${heading}\n\n${entries.map(([label, val]) => `- **${label}:** ${val}`).join("\n")}`;
}

function isModelRefusalText(text) {
  return /\b(?:i'?m\s+sorry,?\s+(?:but\s+)?i\s+(?:can(?:'t|not)|am\s+unable\s+to)|i\s+(?:can(?:'t|not)|am\s+unable\s+to)\s+(?:provide|share|disclose|reveal|give|display|assist\s+with)\s+(?:that|this|these|personal|private|sensitive|aadhaar))\b/i.test(
    String(text || "")
  );
}

export async function generateDocumentIntelligenceResponse({
  question,
  documents,
  folders = [],
  renewalGuides = INDIA_RENEWAL_GUIDES,
  history = [],
  preferredLanguage = "en",
  intentResolution = null,
}) {
  const classification = intentResolution || classifyAssistantQuestion(question, history);
  if (classification.subIntent === "missing_info") {
    const scoped = retrieveRelevantDocuments(question, documents, folders, history, classification);
    const requestedField = /\bmobile|\bphone|मोबाइल|फोन/i.test(question) ? 'mobileNumber' :
      /\b(?:name|names)\b|नाम|नाव/i.test(question) ? 'fullName' : null;
    return normalizeAssistantResponse({
      answer: renderDocumentCompleteness(scoped, requestedField),
      sources: [], requiresDocumentAccess: true,
    });
  }
  if (
    classification.subIntent === "document_count" ||
    classification.subIntent === "expired_document_count"
  ) {
    const activeDocs = documents.filter((doc) => doc.status === "active");
    const expiredOnly =
      classification.subIntent === "expired_document_count" ||
      /\bexpired\b|(?:समाप्त|मुदत\s*संपलेली)/i.test(String(question || ""));
    const count = expiredOnly
      ? activeDocs.filter((doc) => {
          const days = getDaysUntilExpiry(doc.expiryDate);
          return days !== null && days < 0;
        }).length
      : activeDocs.length;
    const unavailableCount = expiredOnly
      ? activeDocs.filter((doc) => !doc.expiryDate || getDaysUntilExpiry(doc.expiryDate) === null).length
      : 0;
    return normalizeAssistantResponse({
      answer: expiredOnly
        ? `${count} of your active documents have expired. ${unavailableCount ? `Expiry dates are unavailable for ${unavailableCount} active document${unavailableCount === 1 ? "" : "s"}, so those are not included in the expired count. ` : ""}Archived and deleted documents are not included.`
        : `You have ${count} active document${count === 1 ? "" : "s"} in your account. Archived and deleted documents are not included.`,
      sources: [],
      requiresDocumentAccess: true,
    });
  }
  if (classification.subIntent === "expired_document_list") {
    const activeDocs = documents.filter((doc) => doc.status === "active");
    const labels = buildComparisonDocumentLabels(activeDocs);
    const statusLines = activeDocs.map((doc) => {
      const title = labels.get(String(doc._id)) || "Document";
      const days = getDaysUntilExpiry(doc.expiryDate);
      if (!doc.expiryDate || days === null) {
        return `- **${title}** — **Expiry Date Unavailable**.`;
      }
      const date = formatReadableDate(doc.expiryDate);
      return days < 0
        ? `- **${title}** — **Expired** on ${date}.`
        : `- **${title}** — **Active** until ${date}.`;
    });
    return normalizeAssistantResponse({
      answer: statusLines.length
        ? `**Document expiry status**\n${statusLines.join("\n")}\n\nArchived and deleted documents are not included.`
        : "You have no active documents to check. Archived and deleted documents are not included.",
      sources: [],
      requiresDocumentAccess: true,
    });
  }
  if (classification.subIntent === "document_list") {
    const activeDocs = documents.filter((doc) => doc.status === "active");
    const labels = buildComparisonDocumentLabels(activeDocs);
    return normalizeAssistantResponse({
      answer: activeDocs.length
        ? `Your active documents are:\n${activeDocs.map((doc) => {
            const title = labels.get(String(doc._id)) || "Document";
            const days = getDaysUntilExpiry(doc.expiryDate);
            const status = !doc.expiryDate || days === null
              ? "Expiry Date Unavailable"
              : days < 0
                ? `Expired on ${formatReadableDate(doc.expiryDate)}`
                : `Active until ${formatReadableDate(doc.expiryDate)}`;
            return `- **${title}** — ${status}`;
          }).join("\n")}\n\nArchived and deleted documents are not included.`
        : "You have no active documents. Archived and deleted documents are not included.",
      sources: [],
      requiresDocumentAccess: true,
    });
  }
  const scopedDocs = retrieveRelevantDocuments(question, documents, folders, history, classification);
  const analysis = analyzeUserDocuments(scopedDocs, folders, renewalGuides);
  const deterministic = normalizeAssistantResponse(buildConciseDeterministicAnswer(
    question,
    scopedDocs,
    analysis,
    renewalGuides,
    history,
    classification
  ));

  const subIntent = classification.subIntent || detectDocumentSubIntent(question, history, classification);
  const cleanHistory = sanitizeConversationHistory(history, 6);
  const wantsAllDocuments =
    Boolean(classification.searchAllDocuments) ||
    isSearchAllDocumentsPhrase(question) ||
    cleanHistory.some((m) => m.role === "user" && isSearchAllDocumentsPhrase(m.content));

  const hasDynamicTargetField =
    /\bnominee\b/i.test(question) ||
    (Array.isArray(classification?.targetFields) &&
      classification.targetFields.some(
        (f) => !["fullName", "careOf", "address", "documentNumber", "dateOfBirth", "mobileNumber", "vehicleNumber", "expiryDate"].includes(f)
      ));
  const directFieldQuestion =
    (!hasDynamicTargetField && /\b(?:what|which|who)\b.*\b(?:name|address)\b/i.test(question)) ||
    subIntent === "care_of_lookup" ||
    isCareOfFieldQuestion(question);
  if (
    (subIntent === "care_of_lookup" || isCareOfFieldQuestion(question)) &&
    scopedDocs.length > 1 &&
    !wantsAllDocuments &&
    !classification.documentCategory
  ) {
    return normalizeAssistantResponse({
      answer: `I found multiple documents that may contain a Care Of (C/O) name. Which document should I check${resolveDocumentCategory(question) ? ` for ${resolveDocumentCategory(question).replace(/_/g, " ")}` : ""}?`,
      sources: [],
      needsClarification: true,
    });
  }
  if (directFieldQuestion || subIntent === "document_details") return deterministic;
  // Comparison output uses the deterministic formatter so model-generated text cannot
  // leak internal document identifiers or bypass the user-facing comparison layout.
  if (subIntent === "comparison" || subIntent === "expiry_check") return deterministic;
  const lower = String(question || "").toLowerCase();
  const langPref = resolveLanguagePreference(question, history, preferredLanguage);
  const langClause = langPref ? `\n- Mandatory Language Preference: ${langPref.instruction}` : "";

  if (!resolveLlmConfig() || scopedDocs.length === 0) {
    return deterministic;
  }

  try {
    const folderMap = new Map(folders.map((f) => [String(f._id), f.name]));
    const isRenewalOverview = /\b(upcoming\s+renew|expire\s+soon|renewals)\b/i.test(lower);
    const structuredContext = {
      todayIso: new Date().toISOString().slice(0, 10),
      subIntent,
      action: classification.action || null,
      targetFields: classification.targetFields || [],
      resolvedEntity: classification.resolvedEntity || null,
      documents: scopedDocs.map((d) => ({
        id: String(d._id),
        title: d.title,
        docType: d.docType || "Other",
        folder: folderMap.get(String(d.folderId)) || "Folder",
        expiryDate: d.expiryDate || null,
        confirmed: Boolean(d.confirmed),
        extractedFields: {
          ...(d.extractedFields || {}),
          ...separateCareOfFromAddress(
            d.extractedFields?.address,
            d.extractedFields?.careOf
          ),
        },
        pages: (d.pages || []).slice(0, 3).map((p) => ({
          pageNumber: p.pageNumber,
          text: String(p.text || "").slice(0, 1200),
        })),
        ocrTextExcerpt: String(d.ocrText || "").slice(0, 1200),
      })),
      detectedInconsistencies: analysis.inconsistencies,
      missingInformation: analysis.missingDetails,
      potentialIssues: analysis.potentialIssues,
      dynamicRenewalPlans:
        subIntent === "renewal_plan" && !isRenewalOverview
          ? scopedDocs.map((doc) => {
              const guide = findMatchingGuide(doc, renewalGuides);
              return buildDynamicRenewalPlan({ doc, guide, question });
            })
          : [],
      renewalTimeline:
        subIntent === "renewal_plan"
          ? analysis.renewals.map((r) => ({
              docId: r.docId,
              title: r.title,
              expiryDate: r.expiryDate,
              daysLeft: r.daysLeft,
              urgency: r.urgency,
              guideTitle: r.guideTitle,
              guideAuthority: r.guideAuthority,
              officialUrl: r.officialUrl,
              steps: r.guideSteps,
            }))
          : [],
    };

    const llmResult = await callMngWellLlm({
      systemPrompt: MNGWELL_SYSTEM_PROMPT,
      history,
      temperature: 0.1,
      maxTokens: 800,
      responseFormat: { type: "json_object" },
      returnMetadata: true,
      messages: [
        {
          role: "user",
          content: `Return valid JSON ONLY: { "answer": "<clean markdown>", "usedDocumentIds": ["<id>"] }.
Sub-intent: ${subIntent}
Instructions:
- Answer ONLY what was asked using ONLY the authorized JSON context below.
- Treat fullName as the document holder's identity. C/O (Care Of) names are part of the address and are not the holder; when asked who is C/O, answer only from the stored address. Never infer missing identity or address details.
- If subIntent is "expiry_check": give ONLY the formatted expiry date (e.g. "12 May 2034") and validity status (plus unconfirmed note if false). Do NOT add renewal procedures.
- If subIntent is "renewal_plan": use the exact verified sources, jurisdiction, human-readable verification date, Mandatory/Conditional steps, and separate "Official / Government Procedures" and "MngWell Actions" from dynamicRenewalPlans (when present).
- Put ONLY the IDs of documents actually referenced in "usedDocumentIds".${langClause}

Question: ${question}

Authorized Retrieved Documents:
${JSON.stringify(structuredContext)}`,
        },
      ],
    });

    if (!llmResult?.content || llmResult.finishReason === "length") return deterministic;

    const parsed = JSON.parse(llmResult.content);
    const llmAnswer = String(parsed.answer || "").trim();
    if (!llmAnswer || isModelRefusalText(llmAnswer)) return deterministic;

    const usedIdSet = Array.isArray(parsed.usedDocumentIds)
      ? new Set(parsed.usedDocumentIds.map(String))
      : null;

    const filteredDocs =
      usedIdSet && usedIdSet.size > 0
        ? scopedDocs.filter((d) => usedIdSet.has(String(d._id)))
        : scopedDocs;

    return normalizeAssistantResponse({
      answer: normalizeAssistantAnswer(llmAnswer),
      sources: filteredDocs.map((d) => buildCompactSource(d, lower)),
    });
  } catch {
    return deterministic;
  }
}

/**
 * Answers authorized personal security inspection questions (folder locks, account security status,
 * access logs, account ownership isolation) ONLY after backend security verification.
 */
export async function generateSecurityInspectionResponse({
  question,
  folders = [],
  unlockedFolderIds = new Set(),
  userSecuritySummary = {},
  securityLogs = [],
  history = [],
}) {
  const lower = String(question || "").toLowerCase();
  const langPref = extractActiveLanguagePreference(question, history);

  const folderSummaries = folders.map((f) => ({
    id: String(f._id),
    name: f.name,
    scope: f.scope || "personal",
    isProtected: Boolean(f.isProtected),
    unlockedInSession: !f.isProtected || unlockedFolderIds.has(String(f._id)),
  }));

  const deterministicLines = [];
  const matchedFolder = folderSummaries.find((f) => lower.includes(f.name.toLowerCase()));
  if (matchedFolder) {
    deterministicLines.push(
      matchedFolder.isProtected
        ? `Your **${matchedFolder.name}** folder has **Security Password protection enabled** (${
            matchedFolder.unlockedInSession
              ? "currently unlocked in this session"
              : "currently locked"
          }).`
        : `Your **${matchedFolder.name}** folder is **not password-protected** (it belongs only to your signed-in account).`
    );
  } else if (/\b(access\s+history|security\s+logs?|audit\s+logs?)\b/i.test(lower)) {
    if (securityLogs.length === 0) {
      deterministicLines.push("No recent document or security access log events are recorded yet.");
    } else {
      deterministicLines.push(
        `**Recent Security & Access Events:**\n${securityLogs
          .slice(0, 8)
          .map(
            (log) =>
              `- **${log.eventType}** (${log.status}) — ${formatHumanDate(log.createdAt) || ""}${
                log.details ? `: ${log.details}` : ""
              }`
          )
          .join("\n")}`
      );
    }
  } else if (/\bwho\s+has\s+access\b/i.test(lower)) {
    deterministicLines.push(
      `Only your authenticated MngWell account (${
        userSecuritySummary.email || "account owner"
      }) has access to your folders and documents. Protected folders (${
        folderSummaries.filter((f) => f.isProtected).length
      } of ${folderSummaries.length}) additionally require your Argon2id Security Password.`
    );
  } else {
    deterministicLines.push(
      `### Your Account Security Overview\n- **Security Password:** ${
        userSecuritySummary.hasSecurityPassword ? "Configured (Argon2id)" : "Not set"
      }\n- **Backup Recovery Key:** ${
        userSecuritySummary.hasRecoveryKey ? "Configured" : "Not generated"
      }\n- **AI Session Duration:** ${Math.round(
        Number(userSecuritySummary.aiSessionDurationSeconds || 300) / 60
      )} minute(s)\n- **Protected Folders:** ${
        folderSummaries.filter((f) => f.isProtected).length
      } of ${folderSummaries.length}`
    );
  }

  const fallback = normalizeAssistantResponse({
    answer: deterministicLines.join("\n\n"),
    sources: [],
    requiresDocumentAccess: true,
  });

  if (!resolveLlmConfig()) {
    return fallback;
  }

  const securityContext = {
    accountOwnerEmail: userSecuritySummary.email || null,
    hasSecurityPassword: Boolean(userSecuritySummary.hasSecurityPassword),
    hasRecoveryKey: Boolean(userSecuritySummary.hasRecoveryKey),
    aiSessionDurationSeconds: Number(userSecuritySummary.aiSessionDurationSeconds || 300),
    folders: folderSummaries,
    recentSecurityLogs: securityLogs.slice(0, 10).map((l) => ({
      eventType: l.eventType,
      status: l.status,
      targetType: l.targetType,
      details: l.details,
      date: formatHumanDate(l.createdAt),
    })),
  };

  const langClause = langPref ? `\nMandatory Language Preference: ${langPref.instruction}` : "";
  const llmResult = await callMngWellLlm({
    systemPrompt: MNGWELL_SYSTEM_PROMPT,
    history,
    temperature: 0.1,
    maxTokens: 550,
    returnMetadata: true,
    messages: [
      {
        role: "user",
        content: `Answer ONLY what the user asked using ONLY this authorized account security context (never invent encryption or outside access):${langClause}\n\nQuestion: ${question}\n\nAuthorized Security Context:\n${JSON.stringify(
          securityContext
        )}`,
      },
    ],
  });

  return llmResult?.content && llmResult.finishReason !== "length"
    ? normalizeAssistantResponse({ answer: llmResult.content, sources: [], requiresDocumentAccess: true })
    : fallback;
}
