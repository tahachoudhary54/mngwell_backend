import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import authRoutes from "../routes/auth.js";
import { authRateLimiter } from "../middleware/rateLimiter.js";

test("mobile Google OAuth session polling bypasses 3/min authRateLimiter and returns pending state", async () => {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/auth",
    (req, res, next) => {
      if (req.path.startsWith("/google/mobile-session")) return next();
      return authRateLimiter(req, res, next);
    },
    authRoutes
  );

  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const validSessionId = "0123456789abcdef0123456789abcdef";

    // Poll 5 times (> authRateLimiter max of 3/min) — must never 429
    for (let i = 0; i < 5; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/google/mobile-session/${validSessionId}`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, "pending");
    }

    // Invalid session id returns 400
    const badRes = await fetch(`${baseUrl}/api/auth/google/mobile-session/invalid`);
    assert.equal(badRes.status, 400);
  } finally {
    server.close();
  }
});

