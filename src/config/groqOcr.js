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

export function normalizeParsedPayload(parsed) {
  const dateOfBirth = /^\d{4}-\d{2}-\d{2}$/.test(parsed.dateOfBirth || "")
    ? parsed.dateOfBirth
    : "";
  const ocrText = String(parsed.ocrText || "").trim();
  const { expiryDate, expiryCalculation } = resolveExpiryDate({
    explicitExpiryDate: parsed.expiryDate || "",
    startDate: parsed.startDate || "",
    paidDate: parsed.paidDate || "",
    duration: parsed.duration || "",
    ocrText,
  });

  return {
    title: String(parsed.title || "").trim(),
    docType: String(parsed.docType || "").trim(),
    rawText: ocrText,
    expiryCalculation,
    fields: {
      fullName: String(parsed.fullName || "").trim(),
      dateOfBirth,
      age: calculateAgeFromDob(dateOfBirth),
      address: String(parsed.address || "").trim(),
      documentNumber: String(parsed.documentNumber || "").trim(),
      vehicleNumber: String(parsed.vehicleNumber || "").trim(),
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
- Do NOT return age; it will be calculated from dateOfBirth.
- Put a clean plain-text transcript of all clearly readable labels and text lines in "ocrText" (or "" if unavailable).

JSON keys required:
{
  "title": "",
  "docType": "",
  "fullName": "",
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
