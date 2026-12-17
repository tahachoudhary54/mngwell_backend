const DAY_MS = 24 * 60 * 60 * 1000;
const ASSESSMENT_DISCLAIMER =
  "AI assessment is informational only and does not guarantee manufacturer claim approval.";

const VERIFIED_MANUFACTURER_PORTALS = [
  {
    pattern: /\b(apple|iphone|ipad|macbook|airpods|imac)\b/i,
    brand: "Apple",
    portalUrl: "https://support.apple.com/en-in",
  },
  {
    pattern: /\bsamsung\b/i,
    brand: "Samsung",
    portalUrl: "https://www.samsung.com/in/support/",
  },
  {
    pattern: /\blg\b/i,
    brand: "LG",
    portalUrl: "https://www.lg.com/in/support",
  },
  {
    pattern: /\bsony\b/i,
    brand: "Sony",
    portalUrl: "https://www.sony.co.in/electronics/support",
  },
  {
    pattern: /\bdell\b/i,
    brand: "Dell",
    portalUrl: "https://www.dell.com/support/home/en-in",
  },
  {
    pattern: /\b(hp|hewlett)\b/i,
    brand: "HP",
    portalUrl: "https://support.hp.com/in-en",
  },
  {
    pattern: /\blenovo\b/i,
    brand: "Lenovo",
    portalUrl: "https://support.lenovo.com/in/en",
  },
  {
    pattern: /\bwhirlpool\b/i,
    brand: "Whirlpool",
    portalUrl: "https://www.whirlpoolindia.com/support",
  },
  {
    pattern: /\bbosch\b/i,
    brand: "Bosch",
    portalUrl: "https://www.bosch-home.in/service",
  },
  {
    pattern: /\bdyson\b/i,
    brand: "Dyson",
    portalUrl: "https://www.dyson.in/support",
  },
  {
    pattern: /\b(xiaomi|redmi|mi\s)\b/i,
    brand: "Xiaomi",
    portalUrl: "https://www.mi.com/in/service/warranty/",
  },
  {
    pattern: /\boneplus\b/i,
    brand: "OnePlus",
    portalUrl: "https://service.oneplus.com/in",
  },
  {
    pattern: /\basus\b/i,
    brand: "Asus",
    portalUrl: "https://www.asus.com/in/support/",
  },
  {
    pattern: /\bacer\b/i,
    brand: "Acer",
    portalUrl: "https://www.acer.com/in-en/support",
  },
  {
    pattern: /\bpanasonic\b/i,
    brand: "Panasonic",
    portalUrl: "https://www.panasonic.com/in/support.html",
  },
];

function computeDaysUntil(isoDate) {
  const key = String(isoDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const targetMs = Date.parse(`${key}T00:00:00Z`);
  const now = new Date();
  const todayKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(
    now.getUTCDate()
  ).padStart(2, "0")}`;
  const todayMs = Date.parse(`${todayKey}T00:00:00Z`);
  if (!Number.isFinite(targetMs) || !Number.isFinite(todayMs)) return null;
  return Math.round((targetMs - todayMs) / DAY_MS);
}

export function resolveManufacturerSupport({
  brand = "",
  productTitle = "",
  ocrText = "",
}) {
  const combined = `${brand} ${productTitle} ${ocrText}`.trim();
  for (const entry of VERIFIED_MANUFACTURER_PORTALS) {
    if (entry.pattern.test(combined)) {
      return {
        brandDetected: brand.trim() || entry.brand,
        portalUrl: entry.portalUrl,
        note: `Official ${entry.brand} support portal.`,
      };
    }
  }
  return {
    brandDetected: brand.trim(),
    portalUrl: null,
    note: "No verified support portal matched automatically. Check your warranty card or invoice for the official manufacturer contact.",
  };
}

export function buildVerifiedWarrantyFacts(doc, relatedDocs = []) {
  const allDocs = [doc, ...relatedDocs].filter(Boolean);
  const diffDays = computeDaysUntil(doc?.expiryDate);

  let warrantyStatus = "Expiry Date Missing";
  if (doc?.status === "archived") {
    warrantyStatus = "Archived";
  } else if (diffDays !== null) {
    if (diffDays < 0) warrantyStatus = "Expired";
    else if (diffDays <= 30) warrantyStatus = "Expiring Soon";
    else warrantyStatus = "Active";
  }

  const hasInvoiceOrReceipt = allDocs.some((d) =>
    /(invoice|bill|receipt|tax|order)/i.test(
      `${d.title || ""} ${d.docType || ""} ${d.fileName || ""}`
    )
  );
  const hasWarrantyCard = allDocs.some((d) =>
    /(warranty|guarantee|certificate|care|protection)/i.test(
      `${d.title || ""} ${d.docType || ""} ${d.fileName || ""}`
    )
  );

  return {
    warrantyStatus,
    daysRemaining: diffDays,
    expiryDate: doc?.expiryDate ? String(doc.expiryDate).slice(0, 10) : null,
    hasInvoiceOrReceipt,
    hasWarrantyCard,
    documentTitle: doc?.title || "Warranty Document",
  };
}

export function buildDocumentChecklist({
  doc,
  verified,
  serialNumber = "",
  issueDescription = "",
}) {
  const hasSerial = Boolean(
    String(serialNumber || "").trim() ||
      String(doc?.extractedFields?.documentNumber || "").trim()
  );
  return [
    {
      id: "warranty-record",
      label: "Warranty document or certificate",
      satisfied: Boolean(verified.hasWarrantyCard || doc?.fileUrl),
      source: doc?.title || "",
    },
    {
      id: "purchase-invoice",
      label: "Purchase invoice or tax receipt",
      satisfied: Boolean(verified.hasInvoiceOrReceipt),
      source: verified.hasInvoiceOrReceipt ? "Found in saved records" : "Missing",
    },
    {
      id: "serial-number",
      label: "Product serial / model number",
      satisfied: hasSerial,
      source: hasSerial ? "Provided" : "Missing",
    },
    {
      id: "issue-summary",
      label: "Clear description of the product issue",
      satisfied: String(issueDescription || "").trim().length >= 10,
      source:
        String(issueDescription || "").trim().length >= 10
          ? "Provided"
          : "Missing",
    },
  ];
}

function buildFallbackAssessment({ verified, checklist, issueDescription }) {
  const missingInfo = checklist
    .filter((item) => !item.satisfied)
    .map((item) => item.label);

  let eligibility =
    "Coverage cannot be confirmed without a verified warranty expiry date.";
  if (verified.warrantyStatus === "Active" || verified.warrantyStatus === "Expiring Soon") {
    eligibility =
      "Based on the saved expiry date, the product appears to be within its warranty window, subject to manufacturer inspection and terms.";
  } else if (verified.warrantyStatus === "Expired") {
    eligibility =
      "The saved warranty expiry date has passed. Standard manufacturer warranty coverage may no longer apply unless an extended plan or grace policy exists.";
  } else if (verified.warrantyStatus === "Archived") {
    eligibility =
      "This warranty record is archived. Verify whether a newer active warranty document exists.";
  }

  return {
    eligibility,
    conditions: [
      "Original purchase invoice or proof of purchase is typically required.",
      "Manufacturing defects during normal residential/personal use are generally covered.",
    ],
    exclusions: [
      "Physical damage, liquid spills, or unauthorized third-party repairs are commonly excluded.",
      "Consumable parts and normal wear and tear are usually not covered.",
    ],
    missingInfo,
    nextSteps: [
      ...(missingInfo.length > 0
        ? [`Gather missing items: ${missingInfo.join(", ")}.`]
        : []),
      ...(String(issueDescription || "").trim()
        ? ["Generate and review the claim letter before contacting support."]
        : ["Add a clear description of the defect or issue."]),
      "Submit the claim through the official manufacturer support portal.",
    ],
    disclaimer: ASSESSMENT_DISCLAIMER,
    generatedBy: "rule-based-fallback",
  };
}

export async function assessWarrantyClaim({
  doc,
  relatedDocs = [],
  issueDescription = "",
  brand = "",
  modelNumber = "",
  serialNumber = "",
  purchaseDate = "",
}) {
  const verified = buildVerifiedWarrantyFacts(doc, relatedDocs);
  const checklist = buildDocumentChecklist({
    doc,
    verified,
    serialNumber,
    issueDescription,
  });
  const manufacturerSupport = resolveManufacturerSupport({
    brand,
    productTitle: doc?.title || "",
    ocrText: doc?.ocrText || "",
  });

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return {
      verified,
      ai: buildFallbackAssessment({ verified, checklist, issueDescription }),
      checklist,
      manufacturerSupport,
    };
  }

  const model = process.env.GROQ_TEXT_MODEL || "llama-3.3-70b-versatile";
  const contextPayload = {
    verifiedFacts: verified,
    productTitle: doc?.title || "",
    brand: brand || manufacturerSupport.brandDetected || "",
    modelNumber,
    serialNumber: serialNumber || doc?.extractedFields?.documentNumber || "",
    purchaseDate,
    issueDescription,
    savedOcrExcerpt: String(doc?.ocrText || "").slice(0, 1800),
    relatedDocuments: relatedDocs.map((d) => ({
      title: d.title,
      docType: d.docType,
      expiryDate: d.expiryDate,
    })),
  };

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You are a cautious warranty claim assistant. Analyze the provided verified document facts and user issue description. Never guarantee claim approval. Never invent dates, serial numbers, or URLs. Return strict JSON with keys: eligibility (string), conditions (array of short strings), exclusions (array of short strings), missingInfo (array of short strings), nextSteps (array of short strings).",
          },
          { role: "user", content: JSON.stringify(contextPayload) },
        ],
      }),
    });

    if (!res.ok) {
      throw new Error(`Groq API returned ${res.status}`);
    }
    const json = await res.json();
    const raw = json?.choices?.[0]?.message?.content;
    const parsed = JSON.parse(raw || "{}");
    const toStringList = (val) =>
      Array.isArray(val)
        ? val.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 6)
        : [];

    const ai = {
      eligibility:
        String(parsed.eligibility || "").trim() ||
        buildFallbackAssessment({ verified, checklist, issueDescription }).eligibility,
      conditions: toStringList(parsed.conditions),
      exclusions: toStringList(parsed.exclusions),
      missingInfo: toStringList(parsed.missingInfo),
      nextSteps: toStringList(parsed.nextSteps),
      disclaimer: ASSESSMENT_DISCLAIMER,
      generatedBy: "groq-ai",
    };

    return { verified, ai, checklist, manufacturerSupport };
  } catch {
    return {
      verified,
      ai: buildFallbackAssessment({ verified, checklist, issueDescription }),
      checklist,
      manufacturerSupport,
    };
  }
}

function buildFallbackLetter({
  user,
  doc,
  brand,
  modelNumber,
  serialNumber,
  purchaseDate,
  issueDescription,
}) {
  const today = new Date().toISOString().slice(0, 10);
  const product = doc?.title || "Product";
  const resolvedSerial =
    serialNumber || doc?.extractedFields?.documentNumber || "Not specified";

  return [
    `Date: ${today}`,
    `To: Customer Support / Warranty Claims Department${brand ? ` (${brand})` : ""}`,
    `Subject: Warranty Claim Request – ${product}`,
    "",
    "Dear Support Team,",
    "",
    `I am writing to request warranty service for my ${product}.`,
    "",
    "Product & Warranty Details:",
    `- Product: ${product}`,
    ...(brand ? [`- Brand: ${brand}`] : []),
    ...(modelNumber ? [`- Model Number: ${modelNumber}`] : []),
    `- Serial / Document Number: ${resolvedSerial}`,
    ...(purchaseDate ? [`- Purchase Date: ${purchaseDate}`] : []),
    ...(doc?.expiryDate ? [`- Warranty Expiry Date: ${String(doc.expiryDate).slice(0, 10)}`] : []),
    "",
    "Issue Description:",
    issueDescription || "Please advise on the warranty inspection and service process.",
    "",
    "Supporting documents (warranty record / invoice) are available and attached as required.",
    "Please let me know the next steps to schedule inspection or service.",
    "",
    "Sincerely,",
    user?.name || "Customer",
    ...(user?.email ? [user.email] : []),
    ...(user?.phone ? [user.phone] : []),
  ].join("\n");
}

export async function generateWarrantyClaimLetter({
  user,
  doc,
  brand = "",
  modelNumber = "",
  serialNumber = "",
  purchaseDate = "",
  issueDescription = "",
}) {
  const fallback = buildFallbackLetter({
    user,
    doc,
    brand,
    modelNumber,
    serialNumber,
    purchaseDate,
    issueDescription,
  });

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return { letter: fallback, generatedBy: "template-fallback" };
  }

  const model = process.env.GROQ_TEXT_MODEL || "llama-3.3-70b-versatile";
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        messages: [
          {
            role: "system",
            content:
              "Draft a polite, concise, factual warranty claim letter in plain text using only the provided product, warranty, and customer details. Do not invent facts or promise approval.",
          },
          {
            role: "user",
            content: JSON.stringify({
              customerName: user?.name || "Customer",
              customerEmail: user?.email || "",
              customerPhone: user?.phone || "",
              productTitle: doc?.title || "Product",
              brand,
              modelNumber,
              serialNumber: serialNumber || doc?.extractedFields?.documentNumber || "",
              purchaseDate,
              expiryDate: doc?.expiryDate || "",
              issueDescription,
            }),
          },
        ],
      }),
    });

    if (!res.ok) throw new Error(`Groq API returned ${res.status}`);
    const json = await res.json();
    const letter = String(json?.choices?.[0]?.message?.content || "").trim();
    if (!letter) return { letter: fallback, generatedBy: "template-fallback" };
    return { letter, generatedBy: "groq-ai" };
  } catch {
    return { letter: fallback, generatedBy: "template-fallback" };
  }
}

