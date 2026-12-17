/**
 * In-memory sliding-window rate limiter middleware for Express.
 * Protects shared API endpoints used by both Web (mng_frontend) and Mobile (mng_mobile).
 */

const buckets = new Map();
let lastCleanupAt = Date.now();
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

function cleanupExpiredBuckets(now, maxWindowMs) {
  if (now - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = now;
  const cutoff = now - maxWindowMs;
  for (const [key, timestamps] of buckets.entries()) {
    const active = timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      buckets.delete(key);
    } else {
      buckets.set(key, active);
    }
  }
}

export function getClientIp(req) {
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

export function createRateLimiter({
  name = "default",
  windowMs = 60 * 1000,
  max = 60,
  message = "Too many requests. Please wait a moment and try again.",
  keyGenerator = null,
} = {}) {
  return (req, res, next) => {
    const now = Date.now();
    cleanupExpiredBuckets(now, Math.max(windowMs, 15 * 60 * 1000));

    const identity = keyGenerator
      ? keyGenerator(req)
      : req.user?._id
      ? `user:${req.user._id}`
      : `ip:${getClientIp(req)}`;
    const bucketKey = `${name}:${identity}`;
    const cutoff = now - windowMs;

    const existing = (buckets.get(bucketKey) || []).filter((ts) => ts > cutoff);
    if (existing.length >= max) {
      const oldestTs = existing[0] || now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.setHeader("X-RateLimit-Limit", String(max));
      res.setHeader("X-RateLimit-Remaining", "0");
      return res.status(429).json({
        error: message,
        code: "RATE_LIMIT_EXCEEDED",
        retryAfterSeconds,
      });
    }

    existing.push(now);
    buckets.set(bucketKey, existing);
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - existing.length)));
    return next();
  };
}

export const apiRateLimiter = createRateLimiter({
  name: "api-global",
  windowMs: 60 * 1000,
  max: 240,
  message: "Too many API requests. Please slow down and try again shortly.",
});

export const authRateLimiter = createRateLimiter({
  name: "auth",
  windowMs: 60 * 1000,
  max: 100,
  message: "Too many authentication attempts. Please wait a minute before trying again.",
  keyGenerator: (req) => `ip:${getClientIp(req)}`,
});

export const ocrRateLimiter = createRateLimiter({
  name: "ocr",
  windowMs: 10 * 60 * 1000,
  max: 20,
  message: "Too many OCR scan requests. Please wait a few minutes and try again.",
  keyGenerator: (req) => `ip:${getClientIp(req)}`,
});

export const aiRateLimiter = createRateLimiter({
  name: "ai",
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: "AI rate limit reached. Please wait before sending another request.",
  keyGenerator: (req) => `ip:${req.ip || req.socket?.remoteAddress || "unknown"}`,
});

export const supportRateLimiter = createRateLimiter({
  name: "support",
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Too many support requests submitted. Please wait 15 minutes before submitting another.",
  keyGenerator: (req) => `ip:${getClientIp(req)}`,
});

