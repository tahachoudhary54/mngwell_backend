import "dotenv/config";
import express from "express";
import cors from "cors";
import { connectDb } from "./config/db.js";
import authRoutes from "./routes/auth.js";
import folderRoutes from "./routes/folders.js";
import documentRoutes from "./routes/documents.js";
import assistantRoutes from "./routes/assistant.js";
import planRoutes from "./routes/plans.js";
import adminRoutes from "./routes/admin.js";
import supportRoutes from "./routes/support.js";
import notificationRoutes from "./routes/notifications.js";
import whatsappAdminRoutes from "./routes/whatsappAdmin.js";
import securityRoutes from "./routes/security.js";
import warrantyClaimRoutes from "./routes/warrantyClaims.js";
import consistencyRoutes from "./routes/consistency.js";
import familyRoutes from "./routes/family.js";
import {
  aiRateLimiter,
  apiRateLimiter,
  authRateLimiter,
  supportRateLimiter,
} from "./middleware/rateLimiter.js";
import { startExpiryReminderScheduler } from "./services/expiryReminders.js";
import { initWhatsApp, shutdownWhatsApp } from "./services/whatsapp.js";

const app = express();
app.set("trust proxy", 1);
const PORT = Number(process.env.PORT || 4000);
const CORS_ORIGINS = new Set(
  (process.env.CORS_ORIGIN || "http://localhost:3000,https://mngwell.xyz")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);

app.use(cors({
  origin(origin, callback) {
    const isLocalDevelopmentOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || "");
    callback(null, !origin || CORS_ORIGINS.has(origin) || isLocalDevelopmentOrigin);
  },
  credentials: true,
}));
app.use(express.json({ limit: "2mb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "mngwell_backend" });
});

app.use("/api", apiRateLimiter);
app.use(
  "/api/auth",
  (req, res, next) => {
    if (req.path.startsWith("/google/mobile-session")) return next();
    return authRateLimiter(req, res, next);
  },
  authRoutes
);
app.use("/api/folders", folderRoutes);
app.use("/api/family", familyRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/assistant", aiRateLimiter, assistantRoutes);
app.use("/api/plans", planRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/admin/whatsapp", whatsappAdminRoutes);
app.use("/api/support", supportRateLimiter, supportRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/security", securityRoutes);
app.use("/api/warranty-claims", warrantyClaimRoutes);
app.use("/api/consistency", consistencyRoutes);

app.use((err, _req, res, _next) => {
  console.error("[Server Error]", err?.name || "Error", err?.message || err);
  if (
    err?.name === "MongooseServerSelectionError" ||
    err?.name === "MongoNetworkError" ||
    err?.name === "MongoNotConnectedError" ||
    /buffering timed out/i.test(err?.message || "")
  ) {
    return res.status(503).json({
      error: "Database connection is temporarily unavailable. Please try again shortly.",
      code: "DATABASE_UNAVAILABLE",
    });
  }
  return res.status(500).json({ error: "Unexpected server error." });
});

connectDb()
  .then(() => {
    startExpiryReminderScheduler();
    const server = app.listen(PORT, () => {
      console.log(`MngWell Express backend listening on http://localhost:${PORT}`);
    });

    initWhatsApp().catch((err) => {
      console.error("[WhatsApp] Startup initialization error:", err.message);
    });

    let shuttingDown = false;
    const gracefulShutdown = async (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.info(`[Server] Received ${signal}, shutting down gracefully...`);
      await shutdownWhatsApp().catch(() => {});
      server.close(() => {
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 5000).unref?.();
    };

    process.on("SIGINT", () => gracefulShutdown("SIGINT"));
    process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  });
