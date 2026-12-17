import mongoose from "mongoose";

export function isValidEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isValidIsoDate(value) {
  const str = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidObjectId(value) {
  return Boolean(value && mongoose.Types.ObjectId.isValid(String(value)));
}

export function requireValidObjectIdParam(paramName = "id") {
  return (req, res, next) => {
    const val = req.params?.[paramName];
    if (!isValidObjectId(val)) {
      return res.status(400).json({
        error: `Invalid ${paramName} parameter.`,
        code: "VALIDATION_ERROR",
      });
    }
    return next();
  };
}

