import test from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import { isValidEmail, isValidIsoDate } from "../middleware/validate.js";

test("rateLimiter allows requests within window and returns 429 with Retry-After when exceeded", () => {
  const limiter = createRateLimiter({
    name: `test-limiter-${Date.now()}`,
    windowMs: 60_000,
    max: 2,
    message: "Slow down",
    keyGenerator: () => "test-client",
  });

  const makeRes = () => {
    const headers = {};
    return {
      statusCode: 200,
      body: null,
      headers,
      setHeader(k, v) {
        headers[k] = v;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
  };

  let nextCalls = 0;
  limiter({ headers: {} }, makeRes(), () => { nextCalls += 1; });
  limiter({ headers: {} }, makeRes(), () => { nextCalls += 1; });
  assert.equal(nextCalls, 2);

  const blockedRes = makeRes();
  limiter({ headers: {} }, blockedRes, () => { nextCalls += 1; });
  assert.equal(nextCalls, 2);
  assert.equal(blockedRes.statusCode, 429);
  assert.equal(blockedRes.body.code, "RATE_LIMIT_EXCEEDED");
  assert.equal(blockedRes.body.error, "Slow down");
  assert.ok(Number(blockedRes.headers["Retry-After"]) >= 1);
});

test("validate helpers check email and strict calendar ISO dates", () => {
  assert.equal(isValidEmail("user@example.com"), true);
  assert.equal(isValidEmail("bad-email"), false);
  assert.equal(isValidIsoDate("2024-02-29"), true);
  assert.equal(isValidIsoDate("2025-02-29"), false);
  assert.equal(isValidIsoDate("31-07-2026"), false);
});

