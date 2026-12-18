import {
  normalizeMobileNumber,
  separateCareOfFromAddress,
} from "../config/groqOcr.js";
import {
  classifyNameDifference,
  normalizeNameTokens,
} from "./documentIntelligence.js";

export const IDENTITY_RELATIONS = [
  "self",
  "father",
  "mother",
  "brother",
  "sister",
  "sibling",
  "spouse",
  "child",
  "other",
  "unknown",
];

export const IDENTITY_GROUP_PRESETS = {
  self: { id: "self", label: "Self (Account Owner)", relation: "self" },
  father: { id: "father", label: "Father", relation: "father" },
  mother: { id: "mother", label: "Mother", relation: "mother" },
  sibling: { id: "sibling", label: "Brother / Sister", relation: "sibling" },
  spouse: { id: "spouse", label: "Spouse", relation: "spouse" },
  child: { id: "child", label: "Child", relation: "child" },
  other: { id: "other", label: "Other Family Member", relation: "other" },
  unknown: { id: "unknown", label: "Unknown / Unassigned", relation: "unknown" },
};

const OCR_CONFUSION_PAIRS = new Set([
  "0:o", "o:0",
  "1:i", "i:1", "1:l", "l:1",
  "5:s", "s:5",
  "8:b", "b:8",
  "2:z", "z:2",
  "6:g", "g:6",
  "c:g", "g:c",
  "u:v", "v:u",
]);

const EXPECTED_CRITICAL_FIELDS = {
  "Aadhaar Card": ["fullName", "dateOfBirth", "address", "aadhaarNumber", "gender"],
  Passport: ["fullName", "dateOfBirth", "address", "passportNumber", "expiryDate", "gender"],
  "Driving Licence": ["fullName", "dateOfBirth", "address", "drivingLicenceNumber", "expiryDate"],
  PAN: ["fullName", "dateOfBirth", "fatherName", "panNumber"],
  "PAN Card": ["fullName", "dateOfBirth", "fatherName", "panNumber"],
  Insurance: ["fullName", "documentNumber", "expiryDate"],
  "Health Insurance": ["fullName", "documentNumber", "expiryDate"],
  "Vehicle Record": ["fullName", "vehicleNumber", "expiryDate"],
  Warranty: ["fullName", "documentNumber", "expiryDate"],
  Other: ["fullName"],
};

const FIELD_METADATA = {
  fullName: { label: "Full Name", type: "name" },
  dateOfBirth: { label: "Date of Birth", type: "dob" },
  mobileNumber: { label: "Mobile Number", type: "mobile" },
  address: { label: "Address", type: "address" },
  gender: { label: "Gender", type: "gender" },
  fatherName: { label: "Father's Name", type: "name" },
  motherName: { label: "Mother's Name", type: "name" },
  email: { label: "Email Address", type: "email" },
  panNumber: { label: "PAN Number", type: "identifier" },
  aadhaarNumber: { label: "Aadhaar Number", type: "identifier" },
  passportNumber: { label: "Passport Number", type: "identifier" },
  drivingLicenceNumber: { label: "Driving Licence Number", type: "identifier" },
  vehicleNumber: { label: "Vehicle Registration Number", type: "vehicle" },
  documentNumber: { label: "Document Number", type: "same_type_identifier" },
  expiryDate: { label: "Expiry / Validity Date", type: "date" },
};

export function normalizeIdentityGroup(rawGroup) {
  if (!rawGroup || typeof rawGroup !== "object") {
    return { ...IDENTITY_GROUP_PRESETS.unknown, status: "unknown" };
  }
  const rawRelation = String(rawGroup.relation || "").trim().toLowerCase();
  const relation = IDENTITY_RELATIONS.includes(rawRelation) ? rawRelation : "unknown";
  if (rawGroup.personId && rawStatusIsAssigned(rawGroup)) {
    return { id: String(rawGroup.personId), personId: String(rawGroup.personId),
      label: String(rawGroup.label || relation), relation, status: 'assigned' };
  }
  if (['sibling', 'spouse', 'child'].includes(relation) ||
      (['brother', 'sister', 'other'].includes(relation) && (!rawGroup.id || rawGroup.id === relation))) {
    return { id: 'unknown', label: 'Unassigned', relation: 'unknown', status: 'unknown' };
  }
  const preset = IDENTITY_GROUP_PRESETS[relation] || IDENTITY_GROUP_PRESETS.unknown;
  const rawId = String(rawGroup.id || "")
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  const rawStatus = String(rawGroup.status || "").trim().toLowerCase();

  if (relation === "unknown" || rawStatus === "unknown" || rawId === "unknown") {
    return {
      id: "unknown",
      label: String(rawGroup.label || preset.label).trim() || preset.label,
      relation: relation === "unknown" ? "unknown" : relation,
      status: "unknown",
    };
  }

  const id = rawId || preset.id;
  const label = String(rawGroup.label || preset.label).trim().slice(0, 80) || preset.label;
  return {
    id,
    label,
    relation,
    status: "assigned",
  };
}

function rawStatusIsAssigned(group) { return String(group.status || '').toLowerCase() === 'assigned'; }

function getCustomFieldValue(doc, pattern) {
  const customFields = doc?.extractedFields?.customFields;
  if (!Array.isArray(customFields)) return "";
  for (const cf of customFields) {
    const label = String(cf?.name || cf?.label || "").trim();
    const val = cf?.value !== null && cf?.value !== undefined ? String(cf.value).trim() : "";
    if (label && val && pattern.test(label)) return val;
  }
  return "";
}

function inferIdentifierCategory(doc) {
  const text = `${doc?.docType || ""} ${doc?.title || ""}`.toLowerCase();
  if (/\bpan\b|permanent\s+account/i.test(text)) return "panNumber";
  if (/aadhaar|aadhar|uidai/i.test(text)) return "aadhaarNumber";
  if (/passport/i.test(text)) return "passportNumber";
  if (/driving\s*licen[cs]e|\bdl\b/i.test(text)) return "drivingLicenceNumber";
  return null;
}

function normalizeGenderValue(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (!val) return "";
  if (val === "male" || val === "m" || val === "man") return "Male";
  if (val === "female" || val === "f" || val === "woman") return "Female";
  if (val === "other" || val === "transgender" || val === "t") return "Other";
  return String(raw).trim();
}

function normalizeEmailValue(raw) {
  const val = String(raw || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val) ? val : "";
}

function extractFatherNameValue(doc) {
  const f = doc?.extractedFields || {};
  if (String(f.fatherName || "").trim()) return String(f.fatherName).trim();
  const customFather = getCustomFieldValue(doc, /^father(?:'s)?\s*(?:name)?$/i);
  if (customFather) return customFather;

  // Distinguish explicit S/O or D/O from W/O spouse careOf markers in OCR text
  const ocr = String(doc?.ocrText || "");
  const fatherLine = ocr.match(/(?:^|\n)\s*(?:father(?:'s)?\s*name|pita\s*ka\s*naam)\s*[:\-]\s*([^\n,;]+)/i)?.[1]?.trim();
  if (fatherLine) return fatherLine;

  const parentMarker = ocr.match(/(?:^|\n|,)\s*(?:s\s*\/\s*o|d\s*\/\s*o)\s*[:\-]?\s*([^\n,;]+)/i)?.[1]?.trim();
  if (parentMarker) return parentMarker;

  return "";
}

function extractMotherNameValue(doc) {
  const f = doc?.extractedFields || {};
  if (String(f.motherName || "").trim()) return String(f.motherName).trim();
  const customMother = getCustomFieldValue(doc, /^mother(?:'s)?\s*(?:name)?$/i);
  if (customMother) return customMother;
  const ocr = String(doc?.ocrText || "");
  return ocr.match(/(?:^|\n)\s*(?:mother(?:'s)?\s*name|mata\s*ka\s*naam)\s*[:\-]\s*([^\n,;]+)/i)?.[1]?.trim() || "";
}

function extractGenderValue(doc) {
  const f = doc?.extractedFields || {};
  if (String(f.gender || "").trim()) return normalizeGenderValue(f.gender);
  const customGender = getCustomFieldValue(doc, /^(?:gender|sex)$/i);
  if (customGender) return normalizeGenderValue(customGender);
  const ocrMatch = String(doc?.ocrText || "").match(/(?:^|\n)\s*(?:gender|sex)\s*[:\-]\s*(male|female|transgender|other|m|f)\b/i)?.[1];
  return ocrMatch ? normalizeGenderValue(ocrMatch) : "";
}

function extractEmailValue(doc) {
  const f = doc?.extractedFields || {};
  if (String(f.email || "").trim()) return normalizeEmailValue(f.email);
  const customEmail = getCustomFieldValue(doc, /e-?mail/i);
  if (customEmail) return normalizeEmailValue(customEmail);
  const ocrMatch = String(doc?.ocrText || "").match(/(?:e-?mail\s*(?:id|address)?\s*[:\-]?\s*)([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i)?.[1];
  return ocrMatch ? normalizeEmailValue(ocrMatch) : "";
}

export function extractSemanticFieldsForDocument(doc) {
  const f = doc?.extractedFields || {};
  const idBucket = inferIdentifierCategory(doc);
  const docNum = String(f.documentNumber || "").trim();
  const mobile = normalizeMobileNumber(f.mobileNumber || getCustomFieldValue(doc, /mobile|phone|contact/i) || "", "");
  const cleanAddress = separateCareOfFromAddress(f.address, f.careOf).address;

  const panNumber =
    getCustomFieldValue(doc, /\bpan\b/i) ||
    (idBucket === "panNumber" ? docNum : "");
  const aadhaarNumber =
    getCustomFieldValue(doc, /aadhaar|aadhar|\buid\b/i) ||
    (idBucket === "aadhaarNumber" ? docNum : "");
  const passportNumber =
    getCustomFieldValue(doc, /passport/i) ||
    (idBucket === "passportNumber" ? docNum : "");
  const drivingLicenceNumber =
    getCustomFieldValue(doc, /driving\s*licen[cs]e|\bdl\b/i) ||
    (idBucket === "drivingLicenceNumber" ? docNum : "");

  return {
    fullName: String(f.fullName || "").trim(),
    dateOfBirth: String(f.dateOfBirth || "").trim(),
    mobileNumber: mobile || String(f.mobileNumber || "").trim(),
    address: cleanAddress || String(f.address || "").trim(),
    gender: extractGenderValue(doc),
    fatherName: extractFatherNameValue(doc),
    motherName: extractMotherNameValue(doc),
    email: extractEmailValue(doc),
    panNumber,
    aadhaarNumber,
    passportNumber,
    drivingLicenceNumber,
    vehicleNumber: String(f.vehicleNumber || "").trim(),
    // Generic documentNumber only applies within the exact same docType when not one of the four dedicated ID buckets
    documentNumber: idBucket ? "" : docNum,
    expiryDate: String(doc?.expiryDate || "").trim(),
  };
}

function getOriginalOcrValue(doc, fieldKey) {
  const orig = doc?.originalOcrFields;
  if (!orig || typeof orig !== "object") return "";
  if (orig[fieldKey] !== undefined && orig[fieldKey] !== null) {
    return String(orig[fieldKey]).trim();
  }
  const idBucket = inferIdentifierCategory(doc);
  if (idBucket === fieldKey && orig.documentNumber) {
    return String(orig.documentNumber).trim();
  }
  return "";
}

function levenshtein(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (s1 === s2) return 0;
  if (!s1.length) return s2.length;
  if (!s2.length) return s1.length;
  const dp = Array.from({ length: s2.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s1.length; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= s2.length; j += 1) {
      const tmp = dp[j];
      if (s1[i - 1] === s2[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = Math.min(prev, dp[j - 1], dp[j]) + 1;
      }
      prev = tmp;
    }
  }
  return dp[s2.length];
}

function hasOcrLookalikeSubstitution(a, b) {
  const s1 = String(a || "").toLowerCase().replace(/[\s-]+/g, "");
  const s2 = String(b || "").toLowerCase().replace(/[\s-]+/g, "");
  if (s1.length !== s2.length || s1.length < 3) return false;
  let diffs = 0;
  let lookalikes = 0;
  for (let i = 0; i < s1.length; i += 1) {
    if (s1[i] !== s2[i]) {
      diffs += 1;
      if (OCR_CONFUSION_PAIRS.has(`${s1[i]}:${s2[i]}`)) {
        lookalikes += 1;
      }
    }
  }
  return diffs > 0 && diffs <= 2 && lookalikes === diffs;
}

function normalizeAddressTokens(address) {
  const replacements = {
    rd: "road",
    st: "street",
    ave: "avenue",
    apt: "apartment",
    bldg: "building",
    flr: "floor",
    no: "number",
    opp: "opposite",
    nr: "near",
    bengaluru: "bengaluru",
    bangalore: "bengaluru",
    mumbai: "mumbai",
    bombay: "mumbai",
    delhi: "delhi",
    newdelhi: "delhi",
  };
  return String(address || "")
    .toLowerCase()
    .replace(/\b([a-z])\.([a-z])\.?(?=\s|,|$)/g, '$1$2')
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => replacements[t] || t);
}

function isSwappedMonthDayDob(dobA, dobB) {
  const mA = String(dobA || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const mB = String(dobB || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!mA || !mB) return false;
  return (
    mA[1] === mB[1] &&
    mA[2] === mB[3] &&
    mA[3] === mB[2] &&
    Number(mA[2]) <= 12 &&
    Number(mA[3]) <= 12 &&
    mA[2] !== mA[3]
  );
}

export function buildPairKey(docIdA, docIdB, fieldKey) {
  const [first, second] = [String(docIdA), String(docIdB)].sort();
  return `${first}::${second}::${fieldKey}`;
}

export function buildValuesFingerprint(entries) {
  return [...entries]
    .sort((a, b) => String(a.docId).localeCompare(String(b.docId)))
    .map((e) => `${String(e.docId)}=${String(e.value || "").trim().toLowerCase()}`)
    .join("|");
}

function comparePairField(fieldKey, valA, valB, docA, docB) {
  const meta = FIELD_METADATA[fieldKey] || { label: fieldKey, type: "text" };
  const a = String(valA || "").trim();
  const b = String(valB || "").trim();
  if (!a || !b) return { status: "skipped" };

  if (meta.type === "date") {
    const dateA = new Date(a);
    const dateB = new Date(b);
    if (Number.isNaN(dateA.getTime()) || Number.isNaN(dateB.getTime())) return { status: "skipped" };
    if (dateA.toISOString().slice(0, 10) === dateB.toISOString().slice(0, 10)) {
      return { status: "consistent" };
    }
    return {
      status: "mismatch",
      differenceKind: "different_validity_dates",
      severity: "low",
      isVariation: true,
      possibleOcrError: false,
      explanation: "These same-type documents have different expiry or validity dates. They may be from different issue or renewal periods; check the printed dates on both originals.",
    };
  }

  if (fieldKey === "mobileNumber") {
    const digitsA = a.replace(/\D/g, "").slice(-10);
    const digitsB = b.replace(/\D/g, "").slice(-10);
    if (digitsA && digitsA === digitsB) {
      return { status: "consistent" };
    }
    const dist = levenshtein(digitsA, digitsB);
    const hasUnconfirmed = !docA.confirmed || !docB.confirmed;
    if (digitsA.length === 10 && digitsB.length === 10 && (dist <= 2 || hasOcrLookalikeSubstitution(digitsA, digitsB))) {
      return {
        status: "mismatch",
        differenceKind: "possible_ocr_error",
        severity: "medium",
        isVariation: false,
        possibleOcrError: true,
        explanation:
          "Mobile numbers differ by only 1-2 digits. Check whether one value is an OCR reading error before updating either record.",
      };
    }
    return {
      status: "mismatch",
      differenceKind: "different_mobile",
      severity: hasUnconfirmed ? "medium" : "medium",
      isVariation: false,
      possibleOcrError: hasUnconfirmed,
      explanation:
        "Different mobile numbers appear across these documents. This may reflect an old vs current phone number or a mismatch to review.",
    };
  }

  if (fieldKey === "dateOfBirth") {
    if (a.toLowerCase() === b.toLowerCase()) {
      return { status: "consistent" };
    }
    if (isSwappedMonthDayDob(a, b) || levenshtein(a.replace(/\D/g, ""), b.replace(/\D/g, "")) === 1) {
      return {
        status: "mismatch",
        differenceKind: "possible_ocr_error",
        severity: "medium",
        isVariation: false,
        possibleOcrError: true,
        explanation: isSwappedMonthDayDob(a, b)
          ? "Day and month values appear swapped (DD/MM vs MM/DD). Verify against the original documents for a date-format OCR error."
          : "Dates of birth differ by a single digit. Check the original scans to rule out an OCR digit error.",
      };
    }
    return {
      status: "mismatch",
      differenceKind: "different_dob",
      severity: "high",
      isVariation: false,
      possibleOcrError: !docA.confirmed || !docB.confirmed,
      explanation:
        "Different dates of birth were found for the same person group. Compare the original official documents to confirm which record is accurate.",
    };
  }

  if (meta.type === "name") {
    if (a.toLowerCase().replace(/\s+/g, " ") === b.toLowerCase().replace(/\s+/g, " ")) {
      return { status: "consistent" };
    }
    const nameDiff = classifyNameDifference([a, b]);
    const compactA = a.toLowerCase().replace(/[^a-z0-9]/g, "");
    const compactB = b.toLowerCase().replace(/[^a-z0-9]/g, "");
    const editDistance = levenshtein(compactA, compactB);

    if (nameDiff === "spacing_or_punctuation_variation") {
      return { status: "consistent" };
    }
    if (nameDiff === "different_name_order") {
      return {
        status: "mismatch",
        differenceKind: "name_order_difference",
        severity: "low",
        isVariation: true,
        possibleOcrError: false,
        explanation:
          "The same name parts appear in a different order (for example, surname first). This is a formatting/order variation to confirm, not necessarily an error.",
      };
    }
    if (
      [
        "abbreviated_name_component",
        "missing_or_additional_middle_name",
        "middle_name_variation",
        "missing_or_additional_surname",
        "missing_or_additional_name_component",
      ].includes(nameDiff)
    ) {
      return {
        status: "mismatch",
        differenceKind: "name_variation",
        severity: "low",
        isVariation: true,
        possibleOcrError: false,
        explanation:
          "First/surname tokens match while a middle name, initial, or component is abbreviated or omitted. Confirm whether this is an acceptable variation for the same person.",
      };
    }
    if (nameDiff === "possible_spelling_difference" || editDistance <= 2 || hasOcrLookalikeSubstitution(compactA, compactB)) {
      const lookalike = hasOcrLookalikeSubstitution(compactA, compactB);
      return {
        status: "mismatch",
        differenceKind: lookalike ? "possible_ocr_error" : "minor_spelling_variation",
        severity: "low",
        isVariation: true,
        possibleOcrError: lookalike || !docA.confirmed || !docB.confirmed,
        explanation:
          "Minor spelling difference detected (1-2 characters apart). This could be a minor spelling variation or an OCR scan error.",
      };
    }
    return {
      status: "mismatch",
      differenceKind: "substantive_name_difference",
      severity: "high",
      isVariation: false,
      possibleOcrError: !docA.confirmed || !docB.confirmed,
      explanation:
        "Substantively different names appear in the same identity group. Confirm whether one document belongs to a different family member or reflects a legal name change.",
    };
  }

  if (fieldKey === "address") {
    const tokensA = normalizeAddressTokens(a);
    const tokensB = normalizeAddressTokens(b);
    if (tokensA.join(" ") === tokensB.join(" ")) {
      return { status: "consistent" };
    }
    const setA = new Set(tokensA);
    const setB = new Set(tokensB);
    const shared = [...setA].filter((t) => setB.has(t)).length;
    const unionSize = new Set([...setA, ...setB]).size || 1;
    const overlap = shared / unionSize;
    const pinA = a.match(/\b\d{6}\b/)?.[0] || "";
    const pinB = b.match(/\b\d{6}\b/)?.[0] || "";
    if (overlap >= 0.65 && (!pinA || !pinB || pinA === pinB)) {
      return {
        status: "mismatch",
        differenceKind: "minor_address_variation",
        severity: "low",
        isVariation: true,
        possibleOcrError: !docA.confirmed || !docB.confirmed,
        explanation:
          "Addresses match closely with minor wording or abbreviation differences. Review if an exact match is needed for verification.",
      };
    }
    return {
      status: "mismatch",
      differenceKind: "address_difference",
      severity: "medium",
      isVariation: false,
      possibleOcrError: false,
      explanation:
        "Addresses differ across these documents. This commonly happens when one record holds an older address and the other has an updated address.",
    };
  }

  if (fieldKey === "gender") {
    if (a.toLowerCase() === b.toLowerCase()) return { status: "consistent" };
    return {
      status: "mismatch",
      differenceKind: "gender_difference",
      severity: "high",
      isVariation: false,
      possibleOcrError: !docA.confirmed || !docB.confirmed,
      explanation:
        "Gender values differ within the same person group. Check whether one document belongs to another person or was misread by OCR.",
    };
  }

  if (fieldKey === "email") {
    if (a.toLowerCase() === b.toLowerCase()) return { status: "consistent" };
    const dist = levenshtein(a.toLowerCase(), b.toLowerCase());
    if (dist <= 2) {
      return {
        status: "mismatch",
        differenceKind: "possible_ocr_error",
        severity: "medium",
        isVariation: false,
        possibleOcrError: true,
        explanation:
          "Email addresses differ by only 1-2 characters. Verify whether OCR misread a letter or digit.",
      };
    }
    return {
      status: "mismatch",
      differenceKind: "email_difference",
      severity: "medium",
      isVariation: false,
      possibleOcrError: false,
      explanation: "Different email addresses are recorded across these documents.",
    };
  }

  if (fieldKey === "vehicleNumber") {
    const cleanA = a.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const cleanB = b.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (cleanA === cleanB) return { status: "consistent" };
    const ocrLike = levenshtein(cleanA, cleanB) <= 2 || hasOcrLookalikeSubstitution(cleanA, cleanB);
    return {
      status: "mismatch",
      differenceKind: ocrLike ? "possible_ocr_error" : "different_vehicle_number",
      severity: ocrLike ? "medium" : "low",
      isVariation: !ocrLike,
      possibleOcrError: ocrLike,
      explanation: ocrLike
        ? "Vehicle registration numbers differ slightly (possible OCR character confusion). Verify against the RC or policy copy."
        : "Different vehicle registration numbers appear. Confirm whether these records belong to two separate vehicles.",
    };
  }

  // Identifiers (PAN, Aadhaar, Passport, Driving Licence, or same-type documentNumber)
  const cleanA = a.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const cleanB = b.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (cleanA === cleanB) return { status: "consistent" };
  const ocrLike = levenshtein(cleanA, cleanB) <= 2 || hasOcrLookalikeSubstitution(cleanA, cleanB);
  return {
    status: "mismatch",
    differenceKind: ocrLike ? "possible_ocr_error" : "conflicting_identifier",
    severity: ocrLike ? "medium" : "high",
    isVariation: false,
    possibleOcrError: ocrLike || !docA.confirmed || !docB.confirmed,
    explanation: ocrLike
      ? `${meta.label} values differ by 1-2 characters or lookalike symbols (e.g. 0/O, 1/I, 5/S). Verify for an OCR extraction error.`
      : `Conflicting ${meta.label} values found for the same person group. Verify whether these are two different people's documents or a clerical discrepancy.`,
  };
}

function suggestIdentityHint(doc, assignedDocs) {
  const fields = extractSemanticFieldsForDocument(doc);
  const nameLower = fields.fullName.toLowerCase();
  if (!nameLower) return null;

  for (const assigned of assignedDocs) {
    const assignedDocument = assigned.raw || assigned;
    const aFields = extractSemanticFieldsForDocument(assignedDocument);
    if (aFields.fatherName && normalizeNameTokens(aFields.fatherName).join(" ") === normalizeNameTokens(fields.fullName).join(" ")) {
      return { suggestedRelation: "father", reason: `Matches Father's Name on "${assigned.title}".` };
    }
    if (aFields.motherName && normalizeNameTokens(aFields.motherName).join(" ") === normalizeNameTokens(fields.fullName).join(" ")) {
      return { suggestedRelation: "mother", reason: `Matches Mother's Name on "${assigned.title}".` };
    }
    if (
      aFields.fullName &&
      normalizeNameTokens(aFields.fullName).join(" ") === normalizeNameTokens(fields.fullName).join(" ")
    ) {
      const aGroup = normalizeIdentityGroup(assignedDocument.identityGroup);
      return {
        suggestedRelation: aGroup.relation,
        reason: `Holder name matches "${assigned.title}" (${aGroup.label}).`,
      };
    }
  }
  return null;
}

/**
 * Unified Cross-Document Consistency & Mismatch Analysis.
 * Compares only documents assigned to the same person/identity group by default,
 * prompts for ownership when unknown, distinguishes variations from genuine discrepancies,
 * and reconciles persisted user resolution decisions.
 */
export function buildConsistencyReport(documents = [], resolutions = [], folders = []) {
  // Archived records remain useful when checking the history of a person's documents.
  const analysedDocs = documents.filter((d) => !d.status || ["active", "archived"].includes(d.status));
  const folderMap = new Map(folders.map((f) => [String(f._id || f.id), f.name]));
  const resolutionByPair = new Map(
    (resolutions || []).map((r) => [r.pairKey, r])
  );

  const docsWithMeta = analysedDocs.map((doc) => {
    const docId = String(doc._id || doc.id);
    const identityGroup = doc.identityGroup?.personId
      ? normalizeIdentityGroup(doc.identityGroup)
      : { id: 'unknown', label: 'Unassigned', relation: 'unknown', status: 'unknown' };
    const semanticFields = extractSemanticFieldsForDocument(doc);
    return {
      raw: doc,
      docId,
      title: doc.title || "Untitled document",
      docType: doc.docType || "Other",
      folderId: String(doc.folderId || ""),
      folderName: folderMap.get(String(doc.folderId || "")) || "Folder",
      confirmed: Boolean(doc.confirmed),
      identityGroup,
      semanticFields,
    };
  });

  const assignedDocs = docsWithMeta.filter((d) => d.identityGroup.status === "assigned");
  const unassignedDocs = docsWithMeta.filter((d) => d.identityGroup.status !== "assigned");

  const unassignedDocuments = unassignedDocs.map((d) => ({
    docId: d.docId,
    title: d.title,
    docType: d.docType,
    folderId: d.folderId,
    folderName: d.folderName,
    fullName: d.semanticFields.fullName || "",
    dateOfBirth: d.semanticFields.dateOfBirth || "",
    identityGroup: d.identityGroup,
    suggestion: suggestIdentityHint(d.raw, assignedDocs),
  }));

  const groupMap = new Map();
  for (const item of assignedDocs) {
    const gId = item.identityGroup.id;
    if (!groupMap.has(gId)) {
      groupMap.set(gId, {
        id: gId,
        label: item.identityGroup.label,
        relation: item.identityGroup.relation,
        documents: [],
      });
    }
    groupMap.get(gId).documents.push(item);
  }

  const consistentFields = [];
  const mismatches = [];
  const stalePairKeys = [];

  const comparableFieldKeys = [
    "fullName",
    "dateOfBirth",
    "mobileNumber",
    "address",
    "gender",
    "fatherName",
    "motherName",
    "email",
    "panNumber",
    "aadhaarNumber",
    "passportNumber",
    "drivingLicenceNumber",
    "vehicleNumber",
    "documentNumber",
    "expiryDate",
  ];

  for (const group of groupMap.values()) {
    const docs = group.documents;
    // Track consistent values per field inside this group
    for (const fieldKey of comparableFieldKeys) {
      const meta = FIELD_METADATA[fieldKey];
      const populated = docs.filter((d) => Boolean(d.semanticFields[fieldKey]));
      if (populated.length < 2) continue;

      const consistentDocValues = [];
      let pairHadMismatch = false;

      for (let i = 0; i < populated.length; i += 1) {
        for (let j = i + 1; j < populated.length; j += 1) {
          const left = populated[i];
          const right = populated[j];
          // For generic fallback documentNumber, only compare identical docType records
          if (
            fieldKey === "documentNumber" &&
            left.docType.toLowerCase() !== right.docType.toLowerCase()
          ) {
            continue;
          }
          if (
            fieldKey === "expiryDate" &&
            left.docType.toLowerCase() !== right.docType.toLowerCase()
          ) {
            continue;
          }

          const comparison = comparePairField(
            fieldKey,
            left.semanticFields[fieldKey],
            right.semanticFields[fieldKey],
            left.raw,
            right.raw
          );

          if (comparison.status === "consistent") {
            consistentDocValues.push(left, right);
            continue;
          }

          if (comparison.status !== "mismatch") continue;
          pairHadMismatch = true;

          const pairKey = buildPairKey(left.docId, right.docId, fieldKey);
          const docEntries = [left, right]
            .sort((a, b) => a.docId.localeCompare(b.docId))
            .map((entry) => ({
              docId: entry.docId,
              docTitle: entry.title,
              docType: entry.docType,
              folderId: entry.folderId,
              folderName: entry.folderName,
              value: entry.semanticFields[fieldKey],
              originalOcrValue: getOriginalOcrValue(entry.raw, fieldKey),
              confirmed: entry.confirmed,
            }));

          const valuesFingerprint = buildValuesFingerprint(docEntries);
          const saved = resolutionByPair.get(pairKey) || null;
          let reviewStatus = "pending_review";
          let staleResolution = false;
          let reopenReason = "";

          if (saved) {
            const groupChanged =
              saved.identityGroupId &&
              saved.identityGroupId !== "unknown" &&
              saved.identityGroupId !== group.id;
            if (saved.valuesFingerprint !== valuesFingerprint || groupChanged) {
              reviewStatus = "pending_review";
              staleResolution = true;
              reopenReason =
                saved.reopenReason ||
                "Document extracted values or identity group changed after the prior decision.";
              if (saved.status !== "pending_review") {
                stalePairKeys.push({
                  resolutionId: String(saved._id),
                  pairKey,
                  reopenReason,
                });
              }
            } else if (saved.status === "resolved") {
              reviewStatus = "resolved";
            } else if (saved.status === "ignored") {
              reviewStatus = "ignored";
            } else if (saved.status === "reopened") {
              reviewStatus = "reopened";
            }
          }

          mismatches.push({
            id: pairKey,
            pairKey,
            fieldKey,
            fieldLabel: meta.label,
            identityGroupId: group.id,
            identityGroupLabel: group.label,
            identityRelation: group.relation,
            documents: docEntries,
            differenceKind: comparison.differenceKind,
            severity: comparison.severity,
            isVariation: Boolean(comparison.isVariation),
            possibleOcrError: Boolean(comparison.possibleOcrError),
            confidence: comparison.isVariation ? 0.85 : 0.9,
            explanation: comparison.explanation,
            reviewStatus,
            staleResolution,
            reopenReason,
            valuesFingerprint,
            resolution: saved
              ? {
                  id: String(saved._id),
                  resolutionType: saved.resolutionType,
                  status: saved.status,
                  notes: saved.notes || "",
                  resolvedAt: saved.resolvedAt || null,
                  reopenedAt: saved.reopenedAt || null,
                  originalExtractedValues: saved.originalExtractedValues || [],
                  history: saved.history || [],
                }
              : null,
          });
        }
      }

      if (!pairHadMismatch && consistentDocValues.length >= 2) {
        const uniqueDocs = [];
        const seen = new Set();
        for (const item of consistentDocValues) {
          if (!seen.has(item.docId)) {
            seen.add(item.docId);
            uniqueDocs.push({
              docId: item.docId,
              docTitle: item.title,
              docType: item.docType,
              value: item.semanticFields[fieldKey],
            });
          }
        }
        consistentFields.push({
          id: `${group.id}::${fieldKey}`,
          fieldKey,
          fieldLabel: meta.label,
          identityGroupId: group.id,
          identityGroupLabel: group.label,
          value: uniqueDocs[0].value,
          documents: uniqueDocs,
        });
      }
    }
  }

  // Unassigned documents remain in the ownership confirmation list.

  // Missing critical fields across analysed docs
  const missingFields = [];
  for (const item of docsWithMeta) {
    const expected = /electricity|water bill|gas bill|utility bill/i.test(`${item.docType} ${item.title}`)
      ? ['fullName', 'address', 'documentNumber']
      : EXPECTED_CRITICAL_FIELDS[item.docType] || EXPECTED_CRITICAL_FIELDS.Other;
    const missing = [];
    const fieldKeys = [];
    for (const key of expected) {
      const val =
        key === "expiryDate"
          ? item.raw.expiryDate
          : item.semanticFields[key];
      if (!val || String(val).trim() === "") {
        missing.push(FIELD_METADATA[key]?.label || (key === "expiryDate" ? "Expiry Date" : key));
        fieldKeys.push(key);
      }
    }
    if (missing.length > 0) {
      missingFields.push({
        docId: item.docId,
        docTitle: item.title,
        docType: item.docType,
        identityGroup: item.identityGroup,
        missing,
        fieldKeys,
      });
    }
  }

  const pendingReviews = mismatches.filter(
    (m) => m.reviewStatus === "pending_review" || m.reviewStatus === "reopened"
  ).length;
  const resolvedMismatches = mismatches.filter(
    (m) => m.reviewStatus === "resolved"
  ).length;
  const ignoredMismatches = mismatches.filter(
    (m) => m.reviewStatus === "ignored"
  ).length;

  return {
    summary: {
      totalDocumentsAnalysed: analysedDocs.length,
      assignedDocumentsCount: assignedDocs.length,
      unassignedDocumentsCount: unassignedDocuments.length,
      identityGroupsCount: groupMap.size,
      consistentFieldsCount: consistentFields.length,
      mismatchesDetected: mismatches.length,
      pendingReviews,
      resolvedMismatches,
      ignoredMismatches,
      missingFieldsCount: missingFields.length,
    },
    identityGroups: [...groupMap.values()].map((g) => ({
      id: g.id,
      label: g.label,
      relation: g.relation,
      documentCount: g.documents.length,
      documents: g.documents.map((d) => ({
        docId: d.docId,
        title: d.title,
        docType: d.docType,
      })),
    })),
    unassignedDocuments,
    consistentFields,
    mismatches,
    missingFields,
    stalePairKeys,
  };
}
