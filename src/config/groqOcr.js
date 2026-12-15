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

function normalizeParsedPayload(parsed) {
  const dateOfBirth = /^\d{4}-\d{2}-\d{2}$/.test(parsed.dateOfBirth || "")
    ? parsed.dateOfBirth
    : "";
  const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(parsed.expiryDate || "")
    ? parsed.expiryDate
    : "";

  return {
    title: String(parsed.title || "").trim(),
    docType: String(parsed.docType || "").trim(),
    rawText: String(parsed.ocrText || "").trim(),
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
- Format dateOfBirth and expiryDate as YYYY-MM-DD when complete, otherwise "".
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
