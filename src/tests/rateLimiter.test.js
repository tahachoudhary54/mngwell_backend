import test from "node:test";
import assert from "node:assert/strict";
import { aiRateLimiter, createRateLimiter } from "../middleware/rateLimiter.js";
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

test("AI rate limit allows 30 requests per 15 minutes per client IP", () => {
  const makeRes = () => {
    const headers = {};
    return {
      statusCode: 200,
      body: null,
      headers,
      setHeader(k, v) { headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
  };

  const ip = `192.0.2.${Math.floor(Math.random() * 200) + 1}`;
  for (let i = 0; i < 30; i += 1) {
    const res = makeRes();
    let continued = false;
    aiRateLimiter({ ip, headers: {} }, res, () => { continued = true; });
    assert.equal(continued, true);
    assert.equal(res.statusCode, 200);
  }

  const blocked = makeRes();
  let blockedContinued = false;
  aiRateLimiter({ ip, headers: {} }, blocked, () => { blockedContinued = true; });
  assert.equal(blockedContinued, false);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.body.code, "RATE_LIMIT_EXCEEDED");
  assert.ok(Number(blocked.headers["Retry-After"]) > 0);

  const otherIp = makeRes();
  let otherIpContinued = false;
  aiRateLimiter({ ip: `198.51.100.${Math.floor(Math.random() * 200) + 1}`, headers: {} }, otherIp, () => { otherIpContinued = true; });
  assert.equal(otherIpContinued, true);
  assert.equal(otherIp.statusCode, 200);
});

test("validate helpers check email and strict calendar ISO dates", () => {
  assert.equal(isValidEmail("user@example.com"), true);
  assert.equal(isValidEmail("bad-email"), false);
  assert.equal(isValidIsoDate("2024-02-29"), true);
  assert.equal(isValidIsoDate("2025-02-29"), false);
  assert.equal(isValidIsoDate("31-07-2026"), false);
});

