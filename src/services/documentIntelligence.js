import { INDIA_RENEWAL_GUIDES } from "../config/plans.js";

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
    key: "insurance",
    label: "Insurance",
    questionPattern: /\b(insurance|policy)\b/i,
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
    questionPattern: /\b(vehicle|car|bike|motor|\brc\b|registration\s*certificate)\b/i,
    docPattern: /\b(vehicle|car|bike|motor|\brc\b|registration|puc|insurance)\b/i,
  },
  {
    key: "warranty",
    label: "Warranty",
    questionPattern: /\b(warranty|guarantee)\b/i,
    docPattern: /\b(warranty|guarantee)\b/i,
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
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(String(isoDate))) return String(isoDate || "");
  const d = new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(isoDate);
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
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

function normalizeNameTokens(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function classifyNameDifference(values) {
  if (values.length <= 1) return "consistent";
  const tokenLists = values.map((v) => normalizeNameTokens(v));
  const firstTokens = new Set(tokenLists.map((t) => t[0]).filter(Boolean));
  const lastTokens = new Set(tokenLists.map((t) => t[t.length - 1]).filter(Boolean));

  if (firstTokens.size === 1 && lastTokens.size === 1) {
    return "middle_initial_or_formatting_variation";
  }
  const joinedNoSpaces = new Set(
    values.map((v) => v.toLowerCase().replace(/[^a-z0-9]/g, ""))
  );
  if (joinedNoSpaces.size === 1) {
    return "spacing_or_punctuation_variation";
  }
  return "substantive_name_difference";
}

function findMatchingGuide(docOrText, guides = INDIA_RENEWAL_GUIDES) {
  const hay =
    typeof docOrText === "string"
      ? docOrText.toLowerCase()
      : `${docOrText?.docType || ""} ${docOrText?.title || ""}`.toLowerCase();

  if (hay.includes("passport")) {
    return guides.find((g) => /passport/i.test(`${g.id} ${g.title}`)) || null;
  }
  if (hay.includes("driving") || hay.includes("licen")) {
    return guides.find((g) => /driving|licence|license/i.test(`${g.id} ${g.title}`)) || null;
  }
  if (hay.includes("insurance") || hay.includes("puc") || hay.includes("vehicle")) {
    return guides.find((g) => /insurance|vehicle|puc/i.test(`${g.id} ${g.title}`)) || null;
  }
  if (hay.includes("aadhaar") || hay.includes("aadhar")) {
    return guides.find((g) => /aadhaar|aadhar/i.test(`${g.id} ${g.title}`)) || null;
  }
  return null;
}

/**
 * Classifies user intent strictly from the question string BEFORE touching any documents.
 * Priority:
 * 1. Greeting / Thanks / Goodbye / Capabilities (no password, no documents)
 * 2. Off-topic rejection (coding, entertainment, general knowledge) (no password, no documents)
 * 3. General renewal procedure without personal document access (no password, no documents)
 * 4. Personal document query (requires valid backend security session)
 */
export function classifyAssistantQuestion(question) {
  const q = String(question || "").trim();
  const lower = q.toLowerCase();

  if (!lower) {
    return {
      requiresDocumentAccess: false,
      intent: "empty",
    };
  }

  // 1. Conversational interactions (never require password)
  if (
    /^(hi|hello|hey|yo|hii+|heyy+|good\s+(morning|afternoon|evening)|greetings|namaste)[!.,? ]*$/i.test(
      lower
    )
  ) {
    return { requiresDocumentAccess: false, intent: "greeting" };
  }

  if (
    /^(thanks|thank\s*you|thanks\s+a\s+lot|thank\s+you\s+so\s+much|thx|ty|appreciate\s+it)[!.,? ]*$/i.test(
      lower
    )
  ) {
    return { requiresDocumentAccess: false, intent: "thanks" };
  }

  if (/^(bye|goodbye|see\s+you|see\s+ya|take\s+care|cya|good\s*night)[!.,? ]*$/i.test(lower)) {
    return { requiresDocumentAccess: false, intent: "goodbye" };
  }

  if (
    /^(what\s+can\s+you\s+do|what\s+do\s+you\s+do|how\s+can\s+you\s+help|help|what\s+are\s+your\s+capabilities|who\s+are\s+you)[?!., ]*$/i.test(
      lower
    )
  ) {
    return { requiresDocumentAccess: false, intent: "capabilities" };
  }

  // 2. Reject unrelated topics cleanly with context-aware messages
  const isCodingRequest =
    /\b(write|create|generate|build|debug|fix|explain|give\s+me)\s+(a\s+|an\s+|me\s+a\s+)?(python|javascript|typescript|java|c\+\+|c#|golang|rust|react|node|sql|html|css|code|script|program|algorithm|function|regex)\b/i.test(
      lower
    ) ||
    /\b(python|javascript|typescript|java|c\+\+|html|css|sql)\s+(program|script|code|function|query)\b/i.test(
      lower
    );
  if (isCodingRequest) {
    return {
      requiresDocumentAccess: false,
      intent: "off_topic",
      offTopicKind: "coding",
    };
  }

  const isEntertainmentRequest =
    /\b(tell\s+me\s+a\s+joke|joke|riddle|poem|haiku|story|lyrics|song|movie|film|meme|horoscope|play\s+a\s+game)\b/i.test(
      lower
    );
  if (isEntertainmentRequest) {
    return {
      requiresDocumentAccess: false,
      intent: "off_topic",
      offTopicKind: "entertainment",
    };
  }

  const isGeneralTrivia =
    /\b(capital\s+of|weather|forecast|recipe|cook|photosynthesis|quantum|history\s+of|who\s+is\s+the\s+(president|prime\s+minister|ceo)|what\s+is\s+\d+\s*[+\-*/]|solve\s+\d|tallest\s+mountain|speed\s+of\s+light|solar\s+system|explain\s+react)\b/i.test(
      lower
    );
  if (isGeneralTrivia) {
    return {
      requiresDocumentAccess: false,
      intent: "off_topic",
      offTopicKind: "general_knowledge",
    };
  }

  // 3. General renewal / update procedure (NO personal record markers -> NO password)
  const hasPersonalRecordMarker =
    /\b(my|mine|our|me|i\s+have|uploaded|saved|stored|vault|folder|folders|compare|comparison|mismatch|consistent|consistency|inconsisten|missing|incorrect|wrong|expire|expires|expired|when\s+does|check\s+my)\b/i.test(
      lower
    );

  const asksGeneralProcedure =
    /\b(how\s+(do|can|to)\s+(i\s+)?(renew|update|apply\s+for)|general\s+(process|steps|guide|procedure)|steps\s+(to|for)\s+(renew|updat)|what\s+is\s+the\s+(process|procedure)\s+(to|for)\s+(renew|updat))\b/i.test(
      lower
    );

  const mentionedCategories = DOC_CATEGORY_MATCHERS.filter((m) =>
    m.questionPattern.test(lower)
  );

  if (!hasPersonalRecordMarker && asksGeneralProcedure && mentionedCategories.length > 0) {
    return {
      requiresDocumentAccess: false,
      intent: "general_renewal_guide",
    };
  }

  // 4. Personal document query detection
  const documentEntities =
    /\b(document|documents|doc|docs|record|records|file|files|folder|folders|passport|aadhaar|aadhar|driving\s*licen[cs]e|licen[cs]e|license|\bdl\b|insurance|warranty|guarantee|vehicle|puc|rc\b|pan\b|voter|ration|visa|policy|deed|lease|certificate|id\s*card|identity|card|bill|invoice|receipt|statement|agreement|contract|tax|itr|property|registration|marksheet|degree|diploma|medical|prescription|health)\b/i;

  const documentOperations =
    /\b(expir(e|es|ed|ing|y)|valid(ity)?|valid\s*(till|until|upto)|issue[ds]?|renew(al|als|ed|ing)?|due\s+soon|mismatch(es)?|inconsisten(t|cy|cies)|consisten(t|cy)|compare|comparison|missing|incomplete|blank|empty|incorrect|wrong|full\s*name|name\s+(different|differ|same|spelling)|date\s*of\s*birth|dob|address|document\s*number|vehicle\s*number|policy\s*number|serial\s*number|holder|owner|insurer|nominee|premium|coverage|uploaded|saved|vault|summar(y|ize)|overview)\b/i;

  const hasDocumentContext =
    documentEntities.test(lower) ||
    documentOperations.test(lower) ||
    (/\b(my|mine|our)\b/i.test(lower) &&
      /\b(name|age|address|birth|details|info|information|summary|status|check|list|what|when|which|why|compare|are|is)\b/i.test(
        lower
      ));

  if (hasDocumentContext) {
    return {
      requiresDocumentAccess: true,
      intent: "document_query",
    };
  }

  return {
    requiresDocumentAccess: false,
    intent: "off_topic",
    offTopicKind: "general",
  };
}

export function answerNonProtectedIntent(
  question,
  classification,
  guides = INDIA_RENEWAL_GUIDES
) {
  switch (classification.intent) {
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
          "I can help you understand uploaded documents, check expiry dates, identify differences in personal details and get renewal guidance.",
        sources: [],
        requiresDocumentAccess: false,
      };
    case "general_renewal_guide": {
      const guide = findMatchingGuide(question, guides);
      if (!guide) {
        return {
          answer:
            "I don't have an official renewal checklist for that document type yet. You can check the official issuing authority portal or ask about your uploaded document once verified.",
          sources: [],
          requiresDocumentAccess: false,
        };
      }
      const stepsMarkdown = (guide.steps || [])
        .map((step, idx) => `${idx + 1}. ${step}`)
        .join("\n");
      const authorityLine = guide.authority ? `**Authority:** ${guide.authority}\n` : "";
      const linkLine = guide.officialUrl
        ? `\n**Official Portal:** [${guide.officialUrl}](${guide.officialUrl})`
        : "";
      return {
        answer: `### ${guide.title}\n${authorityLine}\n${stepsMarkdown}${linkLine}`,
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
export function retrieveRelevantDocuments(question, documents, folders = []) {
  const activeDocs = documents.filter((d) => d.status === "active");
  if (activeDocs.length === 0) return [];

  const lower = String(question || "").toLowerCase();
  const folderMap = new Map(folders.map((f) => [String(f._id), f.name]));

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

  // 3. Upcoming renewals / expiry queries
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

  // 5. Cross-document consistency / mismatch / incorrect info queries
  if (
    /\b(consistent|consistency|mismatch|different|inconsisten|incorrect|wrong|compare|all\s+my\s+documents|across\s+all)\b/i.test(
      lower
    )
  ) {
    return activeDocs.filter((d) => {
      const f = d.extractedFields || {};
      return Boolean(
        f.fullName ||
          f.dateOfBirth ||
          f.address ||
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

function detectDocumentSubIntent(question) {
  const lower = String(question || "").toLowerCase();
  if (/\b(renewal\s+plan|how\s+(do|can|should)\s+i\s+renew|renew\b|renewal\s+steps|renewal\s+guide|upcoming\s+renew|renewals)\b/i.test(lower)) {
    return "renewal_plan";
  }
  if (/\b(expir(e|es|ed|ing|y)|valid(ity)?|valid\s*(till|until|upto))\b/i.test(lower)) {
    return "expiry_check";
  }
  if (/\b(compare|comparison|consistent|consistency|mismatch|different|inconsisten)\b/i.test(lower)) {
    return "comparison";
  }
  if (/\b(missing|incomplete|blank|empty)\b/i.test(lower)) {
    return "missing_info";
  }
  if (/\b(incorrect|wrong|error)\b/i.test(lower)) {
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

export function analyzeUserDocuments(documents, folders = [], guides = INDIA_RENEWAL_GUIDES) {
  const folderMap = new Map(folders.map((f) => [String(f._id), f.name]));
  const activeDocs = documents.filter((d) => d.status === "active");

  const inconsistencies = [];
  for (const [key, label] of [
    ["fullName", "Full Name"],
    ["dateOfBirth", "Date of Birth"],
    ["address", "Address"],
    ["vehicleNumber", "Vehicle Number"],
  ]) {
    const entries = activeDocs
      .filter((d) => String(d.extractedFields?.[key] || "").trim())
      .map((d) => ({
        docId: String(d._id),
        title: d.title,
        docType: d.docType || "Other",
        folderName: folderMap.get(String(d.folderId)) || "Folder",
        value: String(d.extractedFields[key]).trim(),
      }));

    const distinctLower = [...new Set(entries.map((e) => e.value.toLowerCase()))];
    if (distinctLower.length > 1) {
      let classification = "detected_inconsistency";
      let explanation = `Different ${label.toLowerCase()} values appear across the compared documents.`;
      if (key === "fullName") {
        classification = classifyNameDifference(entries.map((e) => e.value));
        if (classification === "middle_initial_or_formatting_variation") {
          explanation =
            "First and last names match, while a middle initial or formatting differs (a potential inconsistency rather than a confirmed error).";
        } else if (classification === "spacing_or_punctuation_variation") {
          explanation = "Only spacing or punctuation differs between the name values.";
        } else {
          explanation =
            "Different name spellings appear across these documents. Check against the original printed documents to confirm.";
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
      dateOfBirth: d.extractedFields?.dateOfBirth || null,
      address: d.extractedFields?.address || null,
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
  guides
) {
  const lower = question.toLowerCase();
  const subIntent = detectDocumentSubIntent(question);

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
    if (subIntent === "missing_info") {
      return {
        answer: "All expected fields in your active documents are filled in and confirmed.",
        sources: [],
      };
    }
    return {
      answer: "No matching documents were found in your account.",
      sources: [],
    };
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
    return {
      answer: lines.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  // 2. Renewal plan / guidance — check expiry, necessity, and verified guide steps
  if (subIntent === "renewal_plan") {
    const sections = scopedDocs.map((doc) => {
      const days = getDaysUntilExpiry(doc.expiryDate);
      const formatted = doc.expiryDate ? formatReadableDate(doc.expiryDate) : null;
      let statusLine = "No expiry date is recorded for this document.";
      if (formatted && days !== null) {
        if (days < 0) {
          statusLine = `**Expiry:** ${formatted} (Expired ${Math.abs(days)} day(s) ago — **renewal is needed now**).`;
        } else if (days <= 90) {
          statusLine = `**Expiry:** ${formatted} (${days} day(s) left — **renewal should be started soon**).`;
        } else {
          statusLine = `**Expiry:** ${formatted} (${days} day(s) left — **currently valid; renewal is not urgently needed yet**).`;
        }
      }

      const guide = findMatchingGuide(doc, guides);
      if (!guide || /\b(upcoming\s+renew|expire\s+soon|renewals)\b/i.test(lower)) {
        return `- **${doc.title}**: ${statusLine.replace(/\*\*/g, "")}${
          guide ? ` (${guide.title})` : ""
        }`;
      }

      const stepsList = (guide.steps || [])
        .map((s, idx) => `${idx + 1}. ${s}`)
        .join("\n");
      const authority = guide.authority ? `\n**Authority:** ${guide.authority}` : "";
      const portal = guide.officialUrl
        ? `\n**Official Portal:** [${guide.officialUrl}](${guide.officialUrl})`
        : "";
      return `### ${doc.title} Renewal Plan\n${statusLine}${authority}\n\n${stepsList}${portal}`;
    });

    return {
      answer: sections.join("\n\n"),
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
    };
  }

  // 3. Comparison & mismatch detection
  if (subIntent === "comparison") {
    const rows = scopedDocs.map((d) => {
      const f = d.extractedFields || {};
      return `| ${d.title} | ${f.fullName || "—"} | ${f.dateOfBirth || "—"} | ${
        f.documentNumber || "—"
      } | ${f.address || "—"} |`;
    });
    const table = [
      "| Document | Name | DOB | Document No. | Address |",
      "| --- | --- | --- | --- | --- |",
      ...rows,
    ].join("\n");

    let diffBlock = "";
    if (analysis.inconsistencies.length === 0) {
      diffBlock = "No differences were found across the recorded fields in these documents.";
    } else {
      const diffLines = analysis.inconsistencies.map((inc) => {
        const vals = inc.entries.map((e) => `${e.title}: **${e.value}**`).join(" vs. ");
        return `- **${inc.field}:** ${vals} — ${inc.explanation}`;
      });
      diffBlock = `**Detected Inconsistencies (unverified differences, not confirmed errors):**\n${diffLines.join(
        "\n"
      )}`;
    }

    return {
      answer: `${table}\n\n${diffBlock}`,
      sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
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

  // 6. Specific document field lookup
  const lines = scopedDocs.map((d) => {
    const f = d.extractedFields || {};
    const parts = [
      f.fullName ? `**Name:** ${f.fullName}` : null,
      f.documentNumber ? `**Number:** ${f.documentNumber}` : null,
      f.dateOfBirth ? `**DOB:** ${formatReadableDate(f.dateOfBirth)}` : null,
      f.vehicleNumber ? `**Vehicle:** ${f.vehicleNumber}` : null,
      f.address ? `**Address:** ${f.address}` : null,
      d.expiryDate ? `**Expiry:** ${formatReadableDate(d.expiryDate)}` : null,
    ].filter(Boolean);
    return parts.length
      ? `**${d.title}**\n${parts.map((p) => `- ${p}`).join("\n")}`
      : `**${d.title}**: No extracted fields are recorded yet.`;
  });

  return {
    answer: lines.join("\n\n"),
    sources: scopedDocs.map((d) => buildCompactSource(d, lower)),
  };
}

export async function generateDocumentIntelligenceResponse({
  question,
  documents,
  folders = [],
  renewalGuides = INDIA_RENEWAL_GUIDES,
}) {
  const scopedDocs = retrieveRelevantDocuments(question, documents, folders);
  const analysis = analyzeUserDocuments(scopedDocs, folders, renewalGuides);
  const deterministic = buildConciseDeterministicAnswer(
    question,
    scopedDocs,
    analysis,
    renewalGuides
  );

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey || scopedDocs.length === 0) {
    return deterministic;
  }

  const subIntent = detectDocumentSubIntent(question);

  try {
    const folderMap = new Map(folders.map((f) => [String(f._id), f.name]));
    const structuredContext = {
      todayIso: new Date().toISOString().slice(0, 10),
      subIntent,
      documents: scopedDocs.map((d) => ({
        id: String(d._id),
        title: d.title,
        docType: d.docType || "Other",
        folder: folderMap.get(String(d.folderId)) || "Folder",
        expiryDate: d.expiryDate || null,
        confirmed: Boolean(d.confirmed),
        extractedFields: d.extractedFields || {},
        pages: (d.pages || []).slice(0, 3).map((p) => ({
          pageNumber: p.pageNumber,
          text: String(p.text || "").slice(0, 1200),
        })),
        ocrTextExcerpt: String(d.ocrText || "").slice(0, 1200),
      })),
      detectedInconsistencies: analysis.inconsistencies,
      missingInformation: analysis.missingDetails,
      potentialIssues: analysis.potentialIssues,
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

    const systemPrompt = `You are MngWell's Document Assistant.
Return valid JSON ONLY: { "answer": "<clean markdown>", "usedDocumentIds": ["<id>"] }.

STRICT RULES:
1. Answer ONLY what the user asked using ONLY the provided JSON context.
2. If subIntent is "expiry_check", state ONLY the expiry date (formatted like "12 May 2034") and validity status (and whether unconfirmed/missing). Do NOT add renewal procedures, fees, or unrelated details.
3. If subIntent is "renewal_plan", state the document's expiry date, whether renewal is currently needed, and concise steps ONLY from the provided renewalTimeline guide (never invent fees or procedures).
4. Never repeat the user's question. Never add filler paragraphs, general legal advice, or unmentioned documents.
5. Distinguish detected inconsistencies from confirmed errors; never claim a document is legally invalid without verified evidence.
6. Put ONLY the IDs of documents you actually used in "usedDocumentIds".
7. Format "answer" cleanly in standard Markdown (headings, bold, lists, links, or tables when comparing).`;

    const model = process.env.GROQ_CHAT_MODEL || "openai/gpt-oss-20b";
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: 700,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `Question: ${question}\n\nAuthorized Retrieved Documents:\n${JSON.stringify(
              structuredContext
            )}`,
          },
        ],
      }),
    });

    if (!res.ok) return deterministic;
    const data = await res.json();
    const rawContent = String(data.choices?.[0]?.message?.content || "").trim();
    if (!rawContent) return deterministic;

    const parsed = JSON.parse(rawContent);
    const llmAnswer = String(parsed.answer || "").trim();
    if (!llmAnswer) return deterministic;

    const usedIdSet = Array.isArray(parsed.usedDocumentIds)
      ? new Set(parsed.usedDocumentIds.map(String))
      : null;

    const filteredDocs =
      usedIdSet && usedIdSet.size > 0
        ? scopedDocs.filter((d) => usedIdSet.has(String(d._id)))
        : scopedDocs;

    return {
      answer: llmAnswer,
      sources: filteredDocs.map((d) => buildCompactSource(d, lower)),
    };
  } catch {
    return deterministic;
  }
}
