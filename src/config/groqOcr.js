import { resolveExpiryDate } from "../services/expiryDateCalculator.js";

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

const CARE_OF_MARKER = /^(?:c\s*\/\s*o|c\.o\.?|co(?=:|$)|care\s+of)(?=\s|:|-|$)\s*[:\-]?\s*/i;

const DEVANAGARI_DIGITS = {
  "०": "0",
  "१": "1",
  "२": "2",
  "३": "3",
  "४": "4",
  "५": "5",
  "६": "6",
  "७": "7",
  "८": "8",
  "९": "9",
};

function toAsciiDigits(text) {
  return String(text || "").replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] || ch);
}

const MOBILE_LABEL_SOURCE = String.raw`(?:mobile\s*(?:no\.?|number)?|mob\.?\s*(?:no\.?|number)?|phone\s*\/\s*mobile|mobile\s*\/\s*phone|(?:tele)?phone\s*(?:no\.?|number)?|contact\s*(?:no\.?|number)?|tel\.?\s*(?:no\.?|number)?|ph\.?\s*(?:no\.?|number)?|मोबाइल\s*(?:नंबर|नं\.?)?|मोबाईल\s*(?:नंबर|नं\.?)?)`;
const MOBILE_LABEL_PREFIX_RE = new RegExp(`(?:^|[^\\p{L}\\d])${MOBILE_LABEL_SOURCE}(?:\\s*[:\\-–—=.]|\\s+(?=[+(0-9०-९]))\\s*`, "iu");
const STANDALONE_MOBILE_LABEL_RE = new RegExp(`^${MOBILE_LABEL_SOURCE}\\s*[:\\-–—=.]?$`, "iu");
const NON_PHONE_LINE_RE = /\b(?:aadhaar|aadhar|uidai|vid|pan\b|passport|driving\s*licen[cs]e|dl\s*no|policy\s*no|vehicle\s*no|reg(?:istration)?\s*no|chassis|engine|account\s*no|ifsc|gst|cin|serial\s*no|pin\s*code|pincode|dob|date\s+of\s+birth)\b/i;

function normalizeMobileCandidate(rawCandidate, exclusions = []) {
  const ascii = toAsciiDigits(rawCandidate).trim();
  if (!ascii) return "";
  // Reject values containing letters (e.g. PAN ABCDE1234F, DL MH01..., alphanumeric IDs)
  if (/[A-Za-z]/.test(ascii)) return "";
  // Reject 4-4-4 Aadhaar spacing even if digits start with 91
  if (/^\d{4}[\s-]\d{4}[\s-]\d{4}$/.test(ascii)) return "";

  const compact = ascii.replace(/[\s().-]+/g, "");
  if (!/^\+?\d+$/.test(compact)) return "";

  // Match Indian mobile numbers with optional +91, 91, or 0 prefix and strict 10-digit [6-9] subscriber part.
  let tenDigit = "";
  const plus91 = compact.match(/^\+91([6-9]\d{9})$/);
  const code91 = compact.match(/^91([6-9]\d{9})$/);
  const leadingZero = compact.match(/^0([6-9]\d{9})$/);
  const bare10 = compact.match(/^([6-9]\d{9})$/);

  if (plus91) tenDigit = plus91[1];
  else if (code91) tenDigit = code91[1];
  else if (leadingZero) tenDigit = leadingZero[1];
  else if (bare10) tenDigit = bare10[1];
  else return "";

  const excludedDigits = (Array.isArray(exclusions) ? exclusions : [exclusions])
    .map((v) => toAsciiDigits(v).replace(/\D/g, ""))
    .filter(Boolean);
  if (excludedDigits.some((digits) => digits === tenDigit || (digits.length >= 11 && digits.includes(tenDigit)))) {
    return "";
  }

  return `+91 ${tenDigit}`;
}

export function extractMobileNumberFromText(ocrText, exclusions = []) {
  const text = toAsciiDigits(ocrText);
  if (!text.trim()) return "";

  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  // Collect explicit 12-digit Aadhaar / longer ID numbers present for Pass 2 fallback only
  const longIdMatches = text.match(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4,}\b/g) || [];
  const blockedIds = [...exclusions, ...longIdMatches];

  // Pass 1: Look beside explicit recognized phone/mobile aliases (same line or immediately following line)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let afterLabel = "";

    const labelMatch = line.match(MOBILE_LABEL_PREFIX_RE);
    if (labelMatch) {
      const startIdx = labelMatch.index + labelMatch[0].length;
      afterLabel = line.slice(startIdx).trim();
    } else if (STANDALONE_MOBILE_LABEL_RE.test(line) && i + 1 < lines.length) {
      afterLabel = lines[i + 1].trim();
    }

    if (!afterLabel) continue;
    // Trim off unrelated trailing fields on the same line
    const segment = afterLabel.split(/[|;]|(?=\b(?:aadhaar|aadhar|pan|dob|date\s+of\s+birth|email|address|uid|vid|policy)\b)/i)[0].trim();

    // Extract contiguous phone-like token starting at start of segment (supports +91 98765 43210, 98765-43210, (91) 9876543210)
    const tokenMatch = segment.match(/(?:\+?\s*91[\s().-]*|0\s*)?\d(?:[\d\s().-]{8,18}\d)/);
    if (!tokenMatch) continue;
    // Pass only caller exclusions so labeled mobile numbers aren't invalidated by an unrelated Aadhaar on another line
    const normalized = normalizeMobileCandidate(tokenMatch[0], exclusions);
    if (normalized) return normalized;
  }

  // Pass 2: Context fallback — ONLY explicit +91-prefixed Indian mobile numbers not appearing on non-phone ID lines
  for (const line of lines) {
    if (NON_PHONE_LINE_RE.test(line)) continue;
    const intlMatch = line.match(/(?:^|\s)(\+91[\s().-]*[6-9](?:[\d\s().-]{8,14}\d))(?=\s|$|[.,;])/);
    if (!intlMatch) continue;
    const normalized = normalizeMobileCandidate(intlMatch[1], blockedIds);
    if (normalized) return normalized;
  }

  return "";
}

export function normalizeMobileNumber(rawValue, ocrText = "", exclusions = []) {
  const labeledInOcr = extractMobileNumberFromText(ocrText);
  if (labeledInOcr && !rawValue) {
    return labeledInOcr;
  }
  const normalizedDirect = normalizeMobileCandidate(rawValue, labeledInOcr ? [] : exclusions);
  if (normalizedDirect) {
    const digits10 = normalizedDirect.replace(/\D/g, "").slice(-10);
    const asciiOcr = toAsciiDigits(ocrText);
    const longIdBlocks = asciiOcr.match(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4,}\b/g) || [];
    const collidesWithLongId = longIdBlocks.some((blk) => blk.replace(/\D/g, "").includes(digits10));
    if (!collidesWithLongId || labeledInOcr) {
      return normalizedDirect;
    }
  }
  return labeledInOcr || extractMobileNumberFromText(ocrText, exclusions);
}

export function separateCareOfFromAddress(rawAddress, existingCareOf = "") {
  const postalLines = [];
  let extractedCareOf = "";
  for (const rawLine of String(rawAddress || "").split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^address\s*[:\-]?\s*/i, "");
    if (!line) continue;
    const marker = line.match(CARE_OF_MARKER);
    if (!marker) {
      postalLines.push(line);
      continue;
    }

    const remainder = line.slice(marker[0].length).trim();
    const boundary = remainder.search(/[,;]/);
    const digitBoundary = remainder.search(/\s+\d/);
    const end = boundary >= 0
      ? boundary
      : digitBoundary >= 0
      ? digitBoundary
      : remainder.length;
    const person = remainder.slice(0, end).trim().replace(/[,:;\s]+$/, "");
    if (!extractedCareOf && person) extractedCareOf = person;
    const postalRemainder = remainder.slice(end).replace(/^[,;\s]+/, "").trim();
    if (postalRemainder) postalLines.push(postalRemainder);
  }
  return {
    careOf: String(existingCareOf || extractedCareOf).trim(),
    address: postalLines.join(", ").trim(),
  };
}

function extractAddressBlock(ocrText) {
  const lines = String(ocrText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const start = lines.findIndex((line) =>
    /^(?:address|addr)\b/i.test(line) || CARE_OF_MARKER.test(line)
  );
  if (start < 0) return "";
  const block = [];
  for (const line of lines.slice(start, start + 4)) {
    if (block.length > 0 && /^(?:dob|date\s+of\s+birth|gender|sex|uid|aadhaar\s+no|mob(?:ile)?|phone|contact|tel(?:ephone)?|मोबाइल|मोबाईल)\b/i.test(line)) break;
    block.push(line);
    if (/\b\d{6}\b/.test(line)) break;
  }
  return block.join("\n");
}

export function normalizeParsedPayload(parsed) {
  const ocrText = String(parsed.ocrText || "").trim();
  const dateOfBirth = /^\d{4}-\d{2}-\d{2}$/.test(parsed.dateOfBirth || "")
    ? parsed.dateOfBirth
    : "";
  const { expiryDate, expiryCalculation } = resolveExpiryDate({
    explicitExpiryDate: parsed.expiryDate || "",
    startDate: parsed.startDate || "",
    paidDate: parsed.paidDate || "",
    duration: parsed.duration || "",
    ocrText,
  });

  let fullName = String(parsed.fullName || "").trim();
  const ocrAddress = separateCareOfFromAddress(extractAddressBlock(ocrText));
  const careOfName = ocrAddress.careOf;
  if (careOfName && fullName.toLowerCase() === careOfName.toLowerCase()) {
    const explicitHolderName = ocrText.match(
      /(?:^|\n)\s*(?:name|holder|insured\s*name)\s*[:\-]\s*([^\n]+)/i
    )?.[1]?.trim();
    fullName = explicitHolderName && explicitHolderName.toLowerCase() !== careOfName.toLowerCase()
      ? explicitHolderName
      : "";
  }

  const parsedAddress = String(parsed.address || "").trim();
  const normalizedAddress = separateCareOfFromAddress(
    parsedAddress,
    String(ocrAddress.careOf || careOfName || "").trim()
  );
  const address = normalizedAddress.address || ocrAddress.address;
  const parsedCareOfIsMarked = Boolean(
    CARE_OF_MARKER.test(parsedAddress) || ocrAddress.careOf
  );
  const careOf = normalizedAddress.careOf || (parsedCareOfIsMarked ? String(parsed.careOf || "").trim() : "");

  let documentNumber = String(parsed.documentNumber || "").trim();
  const vehicleNumber = String(parsed.vehicleNumber || "").trim();
  const labeledMobileInOcr = extractMobileNumberFromText(ocrText);
  const mobileNumber = normalizeMobileNumber(
    parsed.mobileNumber || parsed.phoneNumber || "",
    ocrText,
    [documentNumber, vehicleNumber]
  );

  // If the AI placed a labeled mobile number into documentNumber by mistake, strip it from documentNumber
  if (documentNumber && mobileNumber) {
    const docDigits = toAsciiDigits(documentNumber).replace(/\D/g, "");
    const mob10 = mobileNumber.replace(/\D/g, "").slice(-10);
    if (
      labeledMobileInOcr &&
      (docDigits === mob10 || docDigits === `91${mob10}` || docDigits === `0${mob10}`) &&
      !/[A-Za-z]/.test(documentNumber)
    ) {
      documentNumber = "";
    }
  }

  const normalizeGender = (rawGender, text) => {
    const candidate =
      String(rawGender || "").trim() ||
      String(text || "").match(/(?:^|\n)\s*(?:gender|sex)\s*[:\-]\s*(male|female|transgender|other|m|f)\b/i)?.[1] ||
      "";
    const lower = candidate.toLowerCase();
    if (lower === "male" || lower === "m") return "Male";
    if (lower === "female" || lower === "f") return "Female";
    if (lower === "transgender" || lower === "other" || lower === "t") return "Other";
    return "";
  };

  const fatherNameFromText =
    ocrText.match(/(?:^|\n)\s*(?:father(?:'s)?\s*name|pita\s*ka\s*naam)\s*[:\-]\s*([^\n,;]+)/i)?.[1]?.trim() ||
    "";
  const fatherName = String(parsed.fatherName || fatherNameFromText || "").trim();

  const motherNameFromText =
    ocrText.match(/(?:^|\n)\s*(?:mother(?:'s)?\s*name|mata\s*ka\s*naam)\s*[:\-]\s*([^\n,;]+)/i)?.[1]?.trim() ||
    "";
  const motherName = String(parsed.motherName || motherNameFromText || "").trim();

  const rawEmail =
    String(parsed.email || "").trim() ||
    String(ocrText || "").match(/(?:e-?mail\s*(?:id|address)?\s*[:\-]?\s*)?([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i)?.[1] ||
    "";
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail.toLowerCase() : "";

  return {
    title: String(parsed.title || "").trim(),
    docType: String(parsed.docType || "").trim(),
    rawText: ocrText,
    expiryCalculation,
    fields: {
      fullName,
      careOf,
      fatherName,
      motherName,
      gender: normalizeGender(parsed.gender, ocrText),
      email,
      mobileNumber,
      dateOfBirth,
      age: calculateAgeFromDob(dateOfBirth),
      address,
      documentNumber,
      vehicleNumber,
      expiryDate,
    },
  };
}

const EXTRACTION_RULES = `You are a careful document OCR parser for Indian and personal documents.
Extract ONLY clearly readable details into strict JSON.

Rules:
- Identify docType as one of: "Aadhaar Card", "Passport", "Driving Licence", "Insurance", "Warranty", "Vehicle Record", "Other", or "" if unclear.
- Set title to a clear short document title (e.g. "Indian Passport", "Aadhaar Card", "Driving Licence", "Car Insurance"), or "" if unclear.
- Return empty string "" for any field that is missing, unreadable, or uncertain. NEVER guess or invent values.
- For an Aadhaar Card, DO NOT invent an expiryDate unless an explicit validity/expiry date is printed.
- Read handwritten dates and durations carefully character-by-character. Indian receipts use DD/MM/YY or DD/MM/YYYY (day first, month second, year last).
- Format dateOfBirth, expiryDate, startDate, and paidDate as YYYY-MM-DD when complete, otherwise "". Convert 2-digit years like DD/MM/YY (e.g. 26 -> 2026) to YYYY-MM-DD.
- If an explicit expiry/valid-until date is printed, put it in expiryDate. Do NOT invent expiryDate if only startDate/paidDate and duration are printed.
- Extract startDate only for an explicit membership start, activation, or valid-from date.
- Extract paidDate for an explicit paid date, payment date, or receipt payment Date (do NOT use Due Date, DOB, or generic Invoice Date).
- Extract duration when a clear membership/plan/warranty validity period or frequency is printed or handwritten (e.g. "12 months", "1 year", "yearly" -> "1 year", "half-yearly" -> "6 months", "quarterly" -> "3 months", "90 days").
- C/O, C.O., CO, or "Care of" followed by a person's name is a relationship line, not the document holder's name. Apply this rule to any supported document that uses this notation.
- Return the C/O / C.O. / CO: / Care Of person's name in the separate "careOf" field. Exclude the C/O line and person's name from the postal "address" field; retain the actual postal address there.
- Extract explicit "fatherName" and "motherName" when clearly labeled (e.g., "Father's Name", "Mother's Name"). Do not guess them if unlabeled.
- Extract "gender" ("Male", "Female", or "Other") only when explicitly stated, and "email" when an email address appears.
- Extract fullName only from an explicit holder/name field or other clear holder identity text. If the holder cannot be distinguished from a C/O person, leave fullName empty rather than guessing.
- Extract ONLY phone/mobile/contact numbers into "mobileNumber" (normalize Indian mobile numbers with optional +91/91 prefix to "+91 9876543210"). Recognize labels: Mobile Number, Mobile No, Mob No, Phone Number, Phone No, Contact Number, Telephone Number, Phone / Mobile, मोबाइल नंबर, मोबाईल नंबर.
- Strictly distinguish "mobileNumber" from document IDs: when a document says "Mobile No.", store it in "mobileNumber", NEVER in "documentNumber". NEVER extract a 12-digit Aadhaar number, 10-character PAN number, Passport number, Driving Licence number, policy number, or vehicle registration number into "mobileNumber". If no phone/mobile number is present, return "".
- Do NOT return age; it will be calculated from dateOfBirth.
- Put a clean plain-text transcript of all clearly readable labels and text lines in "ocrText" (or "" if unavailable).

JSON keys required:
{
  "title": "",
  "docType": "",
  "fullName": "",
  "careOf": "",
  "fatherName": "",
  "motherName": "",
  "gender": "",
  "email": "",
  "mobileNumber": "",
  "dateOfBirth": "",
  "address": "",
  "documentNumber": "",
  "vehicleNumber": "",
  "expiryDate": "",
  "startDate": "",
  "paidDate": "",
  "duration": "",
  "ocrText": ""
}`;

export async function parseDocumentImageWithGroq(buffer, mimeType, fileName = "") {
  const apiKey = process.env.GROQ_API_KEY;
  const visionModel = process.env.GROQ_VISION_MODEL;
  if (!apiKey || !visionModel) {
    throw new Error("GROQ_API_KEY or GROQ_VISION_MODEL is not configured.");
  }

  const base64 = buffer.toString("base64");
  const safeMime = mimeType || "image/jpeg";

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: visionModel,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `${EXTRACTION_RULES}\n\nFilename: ${fileName}`,
            },
            {
              type: "image_url",
              image_url: { url: `data:${safeMime};base64,${base64}` },
            },
          ],
        },
      ],
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || "Groq Vision OCR failed.");
  }

  const content = data.choices?.[0]?.message?.content || "{}";
  return normalizeParsedPayload(JSON.parse(content));
}

export async function parseDocumentTextWithGroq(rawText, fileName = "") {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not configured in mng_backend/.env.");
  }

  const prompt = `${EXTRACTION_RULES}\n\nFilename: ${fileName}\nOCR Text:\n${String(
    rawText || ""
  ).slice(0, 8000)}`;

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "openai/gpt-oss-20b",
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You extract structured fields from OCR text as valid JSON only. Never guess missing fields.",
        },
        { role: "user", content: prompt },
      ],
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || "Groq OCR parsing failed.");
  }

  const content = data.choices?.[0]?.message?.content || "{}";
  return normalizeParsedPayload(JSON.parse(content));
}
