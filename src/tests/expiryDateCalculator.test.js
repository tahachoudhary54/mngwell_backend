import test from "node:test";
import assert from "node:assert/strict";
import { resolveExpiryDate } from "../services/expiryDateCalculator.js";
import { normalizeParsedPayload } from "../config/groqOcr.js";

test("1. Paid date + 12 months calculates exact anniversary date", () => {
  const res = resolveExpiryDate({
    paidDate: "15 December 2026",
    duration: "12 months",
  });
  assert.equal(res.expiryDate, "2027-12-15");
  assert.equal(res.expiryCalculation.isCalculated, true);
  assert.equal(res.expiryCalculation.baseDateType, "paidDate");
});

test("2. Paid date + 6 months calculates exact calendar date", () => {
  const res = resolveExpiryDate({
    paidDate: "2026-06-15",
    duration: "6 months",
  });
  assert.equal(res.expiryDate, "2026-12-15");
  assert.equal(res.expiryCalculation.isCalculated, true);
});

test("3. Paid date + 90 days uses exact UTC day arithmetic", () => {
  const res = resolveExpiryDate({
    paidDate: "2026-01-01",
    duration: "90 days",
  });
  assert.equal(res.expiryDate, "2026-04-01");
  assert.equal(res.expiryCalculation.isCalculated, true);
});

test("4. Paid date + 1 year calculates 12 calendar months ahead", () => {
  const res = resolveExpiryDate({
    paidDate: "2026-12-15",
    duration: "1 year",
  });
  assert.equal(res.expiryDate, "2027-12-15");
  assert.equal(res.expiryCalculation.isCalculated, true);
});

test("5. Explicit expiry date wins over paid date + duration", () => {
  const res = resolveExpiryDate({
    explicitExpiryDate: "2028-01-31",
    paidDate: "2026-12-15",
    duration: "12 months",
  });
  assert.equal(res.expiryDate, "2028-01-31");
  assert.equal(res.expiryCalculation.isCalculated, false);
  assert.equal(res.expiryCalculation.source, "extracted");
});

test("6. Missing duration leaves expiryDate empty", () => {
  const res = resolveExpiryDate({
    paidDate: "2026-12-15",
    duration: "",
  });
  assert.equal(res.expiryDate, "");
  assert.equal(res.expiryCalculation.source, "none");
});

test("7. Missing paid/start date (or invoice date only) leaves expiryDate empty", () => {
  const res = resolveExpiryDate({
    ocrText: "Invoice Date: 15 December 2026\nPlan duration: 12 months",
  });
  assert.equal(res.expiryDate, "");
  assert.equal(res.expiryCalculation.source, "none");
});

test("8. Month-end dates clamp properly instead of overflowing", () => {
  assert.equal(
    resolveExpiryDate({ paidDate: "2026-01-31", duration: "1 month" }).expiryDate,
    "2026-02-28"
  );
  assert.equal(
    resolveExpiryDate({ paidDate: "2026-03-31", duration: "1 month" }).expiryDate,
    "2026-04-30"
  );
});

test("9. Leap-year dates handle Feb 29 accurately", () => {
  assert.equal(
    resolveExpiryDate({ paidDate: "2024-01-31", duration: "1 month" }).expiryDate,
    "2024-02-29"
  );
  assert.equal(
    resolveExpiryDate({ paidDate: "2024-02-29", duration: "1 year" }).expiryDate,
    "2025-02-28"
  );
  assert.equal(
    resolveExpiryDate({ paidDate: "2024-02-28", duration: "2 days" }).expiryDate,
    "2024-03-01"
  );
});

test("10. Gym receipt OCR extraction populates calculated expiryDate and rejects ambiguous durations", () => {
  const gymPayload = normalizeParsedPayload({
    title: "Gold's Gym Membership Receipt",
    docType: "Other",
    expiryDate: "",
    ocrText:
      "Gold's Gym\nPaid Date: 15 December 2026\nMembership valid for 12 months\nAmount: Rs 18,000",
  });
  assert.equal(gymPayload.fields.expiryDate, "2027-12-15");
  assert.equal(gymPayload.expiryCalculation.isCalculated, true);
  assert.equal(gymPayload.expiryCalculation.duration, "12 months");

  const startPreferred = resolveExpiryDate({
    startDate: "2026-12-20",
    paidDate: "2026-12-15",
    ocrText: "Subscription period: 3 months",
  });
  assert.equal(startPreferred.expiryDate, "2027-03-20");
  assert.equal(startPreferred.expiryCalculation.baseDateType, "startDate");

  const ambiguous = resolveExpiryDate({
    paidDate: "2026-12-15",
    duration: "1-2 years",
  });
  assert.equal(ambiguous.expiryDate, "");

  // Handwritten gym receipt format: DD/MM/YY + "yearly"
  const handwrittenGym = normalizeParsedPayload({
    title: "MN Fitness Receipt",
    docType: "Other",
    expiryDate: "",
    ocrText:
      "MN FITNESS\nRenewal only-Gym\nReceived with thanks from Taha chaudhary\nBY CASH/UPI/CHEQUE/CC/FULL Part Payment Of The Following Fees\nDate 31/07/26\nAdmission Fees: yearly\nGRAND TOTAL 5000",
  });
  assert.equal(handwrittenGym.fields.expiryDate, "2027-07-31");
  assert.equal(handwrittenGym.expiryCalculation.isCalculated, true);
  assert.equal(handwrittenGym.expiryCalculation.baseDate, "2026-07-31");
  assert.equal(handwrittenGym.expiryCalculation.duration, "1 year");
});

