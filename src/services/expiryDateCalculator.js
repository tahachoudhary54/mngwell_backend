const MONTH_NAMES = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function isValidYmd(year, month, day) {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function formatYmd(year, month, day) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(
    day
  ).padStart(2, "0")}`;
}

export function normalizeDateString(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";

  // YYYY-MM-DD or YYYY/MM/DD
  let match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (match) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    return isValidYmd(y, m, d) ? formatYmd(y, m, d) : "";
  }

  // DD/MM/YYYY or DD-MM-YYYY (Indian/standard receipt format)
  match = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (match) {
    const d = Number(match[1]);
    const m = Number(match[2]);
    const y = Number(match[3]);
    return isValidYmd(y, m, d) ? formatYmd(y, m, d) : "";
  }

  // DD/MM/YY or DD-MM-YY (handwritten/receipt 2-digit year format, e.g. 31/07/26 -> 2026-07-31)
  match = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})$/);
  if (match) {
    const d = Number(match[1]);
    const m = Number(match[2]);
    const yy = Number(match[3]);
    const y = yy <= 69 ? 2000 + yy : 1900 + yy;
    return isValidYmd(y, m, d) ? formatYmd(y, m, d) : "";
  }

  // "15 December 2026" or "15 Dec, 2026"
  match = text.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s+(\d{4})$/i);
  if (match) {
    const d = Number(match[1]);
    const m = MONTH_NAMES[match[2].toLowerCase()];
    const y = Number(match[3]);
    return m && isValidYmd(y, m, d) ? formatYmd(y, m, d) : "";
  }

  // "December 15, 2026" or "Dec 15 2026"
  match = text.match(/^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i);
  if (match) {
    const m = MONTH_NAMES[match[1].toLowerCase()];
    const d = Number(match[2]);
    const y = Number(match[3]);
    return m && isValidYmd(y, m, d) ? formatYmd(y, m, d) : "";
  }

  return "";
}

function daysInUtcMonth(year, month1To12) {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function addCalendarDuration(isoStartDate, amount, unit) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoStartDate || ""))) return "";
  const [y, m, d] = isoStartDate.split("-").map(Number);
  if (!isValidYmd(y, m, d)) return "";
  if (!Number.isInteger(amount) || amount <= 0 || amount > 1200) return "";

  const normalizedUnit = String(unit || "").toLowerCase();

  if (normalizedUnit === "day" || normalizedUnit === "days") {
    const dt = new Date(Date.UTC(y, m - 1, d + amount));
    return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  if (normalizedUnit === "week" || normalizedUnit === "weeks") {
    const dt = new Date(Date.UTC(y, m - 1, d + amount * 7));
    return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  let monthsToAdd = 0;
  if (normalizedUnit === "month" || normalizedUnit === "months") {
    monthsToAdd = amount;
  } else if (normalizedUnit === "year" || normalizedUnit === "years") {
    monthsToAdd = amount * 12;
  } else {
    return "";
  }

  const totalMonths = (m - 1) + monthsToAdd;
  const targetYear = y + Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = daysInUtcMonth(targetYear, targetMonth);
  const targetDay = Math.min(d, maxDay);

  return formatYmd(targetYear, targetMonth, targetDay);
}

const WORD_NUMBERS = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  nine: 9,
  twelve: 12,
};

export function parseDurationString(rawDuration) {
  const text = String(rawDuration || "").trim();
  if (!text) return null;

  // Reject ambiguous range expressions like "1-2 years" or "6 to 12 months"
  if (/\d+\s*[-–to]+\s*\d+\s*(day|week|month|year)/i.test(text)) {
    return null;
  }

  // Word/frequency durations (e.g. "yearly", "annual", "half-yearly", "quarterly", "monthly")
  if (/\b(half[- ]?yearly|semi[- ]?annual(?:ly)?|biannual(?:ly)?)\b/i.test(text)) {
    return { amount: 6, unit: "months", label: "6 months" };
  }
  if (/\bquarterly\b/i.test(text)) {
    return { amount: 3, unit: "months", label: "3 months" };
  }
  if (/\b(yearly|annual(?:ly)?)\b/i.test(text)) {
    return { amount: 1, unit: "years", label: "1 year" };
  }
  if (/\bmonthly\b/i.test(text)) {
    return { amount: 1, unit: "months", label: "1 month" };
  }
  if (/\bweekly\b/i.test(text)) {
    return { amount: 1, unit: "weeks", label: "1 week" };
  }

  // Word-number durations (e.g. "one year", "six months")
  const wordMatch = text.match(
    /\b(one|two|three|four|five|six|nine|twelve)\s+(days?|weeks?|months?|years?|yrs?|mos?)\b/i
  );
  if (wordMatch) {
    const amount = WORD_NUMBERS[wordMatch[1].toLowerCase()];
    const rawUnit = wordMatch[2].toLowerCase();
    let unit = "months";
    if (rawUnit.startsWith("day")) unit = "days";
    else if (rawUnit.startsWith("week")) unit = "weeks";
    else if (rawUnit.startsWith("mo")) unit = "months";
    else if (rawUnit.startsWith("y")) unit = "years";
    const canonicalUnit = amount === 1 ? unit.replace(/s$/, "") : unit;
    return { amount, unit, label: `${amount} ${canonicalUnit}` };
  }

  const match = text.match(
    /\b(\d{1,4})\s*(days?|weeks?|months?|years?|yrs?|mos?)\b/i
  );
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isInteger(amount) || amount <= 0) return null;

  const rawUnit = match[2].toLowerCase();
  let unit = "months";
  if (rawUnit.startsWith("day")) unit = "days";
  else if (rawUnit.startsWith("week")) unit = "weeks";
  else if (rawUnit.startsWith("mo")) unit = "months";
  else if (rawUnit.startsWith("y")) unit = "years";

  const canonicalUnit = amount === 1 ? unit.replace(/s$/, "") : unit;
  return {
    amount,
    unit,
    label: `${amount} ${canonicalUnit}`,
  };
}

const DATE_VALUE_CAPTURE =
  "(\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}[-/]\\d{1,2}[-/]\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)?\\s+[A-Za-z]+,?\\s+\\d{4}|[A-Za-z]+\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4})";

function extractLabeledDateFromText(ocrText, labelPatterns) {
  const text = String(ocrText || "");
  if (!text) return "";
  for (const label of labelPatterns) {
    const regex = new RegExp(`${label}\\s*[:\\-]?\\s*${DATE_VALUE_CAPTURE}`, "i");
    const match = text.match(regex);
    if (match && match[1]) {
      const normalized = normalizeDateString(match[1]);
      if (normalized) return normalized;
    }
  }
  return "";
}

function extractReceiptPaymentDateFallback(ocrText) {
  const text = String(ocrText || "");
  if (!text) return "";
  const isPaymentReceipt =
    /\b(receipt|received\s+with\s+thanks|payment\s+of|paid|admission\s+fees|membership|subscription|renewal)\b/i.test(
      text
    );
  if (!isPaymentReceipt) return "";

  // Match "Date: 31/07/26" or "Date 31/07/26" while excluding "Due Date", "Invoice Date", "Birth Date"
  const regex = new RegExp(
    `(?<!due\\s)(?<!invoice\\s)(?<!bill\\s)(?<!birth\\s)(?<!expiry\\s)\\bdate\\b\\s*[:\\-]?\\s*${DATE_VALUE_CAPTURE}`,
    "ig"
  );
  let match;
  while ((match = regex.exec(text)) !== null) {
    const normalized = normalizeDateString(match[1]);
    if (normalized) return normalized;
  }
  return "";
}

function extractDurationFromText(ocrText) {
  const text = String(ocrText || "");
  if (!text) return null;

  const patterns = [
    /(?:membership\s+valid\s+for|valid\s+for|validity|plan\s+duration|subscription\s+period|membership\s+duration|duration|tenure|period|term)\s*[:\-]?\s*([^\n.;,]{1,40})/i,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      const parsed = parseDurationString(match[1]);
      if (parsed) return parsed;
    }
  }

  // Standalone frequency keyword on receipts (e.g., handwritten "yearly", "quarterly", "half-yearly")
  const standaloneFreq = text.match(
    /\b(half[- ]?yearly|semi[- ]?annual(?:ly)?|quarterly|yearly|annual(?:ly)?|monthly)\b/i
  );
  if (standaloneFreq) {
    return parseDurationString(standaloneFreq[1]);
  }

  return null;
}

/**
 * Determine final expiryDate with strict priority:
 * 1. Explicit extracted expiryDate (never overwritten).
 * 2. Calculated from startDate (preferred) or paidDate + valid duration.
 * 3. Empty string if insufficient data.
 */
export function resolveExpiryDate({
  explicitExpiryDate = "",
  startDate = "",
  paidDate = "",
  duration = "",
  ocrText = "",
} = {}) {
  const normalizedExplicit = normalizeDateString(explicitExpiryDate);
  if (normalizedExplicit) {
    return {
      expiryDate: normalizedExplicit,
      expiryCalculation: {
        isCalculated: false,
        source: "extracted",
        baseDate: "",
        baseDateType: "",
        duration: "",
      },
    };
  }

  // Prefer explicit membership start/activation date, then paid date.
  // Never confuse generic invoice date with paid date.
  const resolvedStart =
    normalizeDateString(startDate) ||
    extractLabeledDateFromText(ocrText, [
      "membership\\s+start\\s+date",
      "start\\s+date",
      "activation\\s+date",
      "effective\\s+(?:from|date)",
      "valid\\s+from",
      "commencement\\s+date",
    ]);

  const resolvedPaid =
    normalizeDateString(paidDate) ||
    extractLabeledDateFromText(ocrText, [
      "paid\\s+date",
      "payment\\s+date",
      "date\\s+paid",
      "paid\\s+on",
    ]) ||
    extractReceiptPaymentDateFallback(ocrText);

  const baseDate = resolvedStart || resolvedPaid;
  const baseDateType = resolvedStart ? "startDate" : resolvedPaid ? "paidDate" : "";

  const parsedDuration =
    parseDurationString(duration) || extractDurationFromText(ocrText);

  if (baseDate && parsedDuration) {
    const calculated = addCalendarDuration(
      baseDate,
      parsedDuration.amount,
      parsedDuration.unit
    );
    if (calculated) {
      return {
        expiryDate: calculated,
        expiryCalculation: {
          isCalculated: true,
          source: "calculated",
          baseDate,
          baseDateType,
          duration: parsedDuration.label,
        },
      };
    }
  }

  return {
    expiryDate: "",
    expiryCalculation: {
      isCalculated: false,
      source: "none",
      baseDate: "",
      baseDateType: "",
      duration: "",
    },
  };
}

