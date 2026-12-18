import test, { describe, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { createHmac } from "node:crypto";
import { signToken } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { Invoice } from "../models/Invoice.js";
import { Announcement } from "../models/Announcement.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { AdminActivity } from "../models/AdminActivity.js";
import { RenewalGuide } from "../models/RenewalGuide.js";
import { PlanCatalog } from "../models/PlanCatalog.js";
import authRoutes from "../routes/auth.js";
import folderRoutes from "../routes/folders.js";
import documentRoutes from "../routes/documents.js";
import assistantRoutes from "../routes/assistant.js";
import planRoutes from "../routes/plans.js";
import supportRoutes from "../routes/support.js";
import notificationRoutes from "../routes/notifications.js";
import { generateDocumentIntelligenceResponse } from "../services/documentIntelligence.js";

// Isolate tests from real external services.
const ENV_KEYS = [
  "WHATSAPP_ENABLED",
  "RESEND_API_KEY",
  "GROQ_API_KEY",
  "RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
process.env.WHATSAPP_ENABLED = "false";
delete process.env.RESEND_API_KEY;
delete process.env.GROQ_API_KEY;
delete process.env.RAZORPAY_KEY_ID;
delete process.env.RAZORPAY_KEY_SECRET;

const VERIFICATION_SECRET = process.env.JWT_SECRET || "dev-mngwell-secret-change-me";
const hashCode = (code) =>
  createHmac("sha256", VERIFICATION_SECRET).update(String(code)).digest("hex");
const OID = () => new mongoose.Types.ObjectId();

// ---------------------------------------------------------------------------
// In-memory model harness (small Mock Store, no network or database needed)
// ---------------------------------------------------------------------------
const store = {
  users: [],
  folders: [],
  documents: [],
  invoices: [],
  announcements: [],
  supportTickets: [],
  adminActivities: [],
  renewalGuides: [],
  planCatalog: null,
};

function resetStore() {
  for (const key of Object.keys(store)) {
    if (key === "planCatalog") store[key] = null;
    else store[key] = [];
  }
}

function getPath(doc, key) {
  return key.split(".").reduce((obj, part) => (obj == null ? obj : obj[part]), doc);
}

function matchField(docVal, cond) {
  const isObjectId = cond instanceof mongoose.Types.ObjectId;
  const isDate = cond instanceof Date;
  if (cond && typeof cond === "object" && !Array.isArray(cond) && !isObjectId && !isDate) {
    for (const [op, target] of Object.entries(cond)) {
      if (op === "$ne") {
        if (String(docVal) === String(target)) return false;
      } else if (op === "$in") {
        if (!target.map(String).includes(String(docVal))) return false;
      } else if (op === "$type") {
        if (typeof docVal !== target) return false;
      } else {
        return false;
      }
    }
    return true;
  }
  if (Array.isArray(docVal)) return docVal.map(String).includes(String(cond));
  return String(docVal) === String(cond);
}

function matches(doc, query = {}) {
  for (const [key, cond] of Object.entries(query || {})) {
    if (key === "$or") {
      if (!cond.some((sub) => matches(doc, sub))) return false;
      continue;
    }
    if (!matchField(getPath(doc, key), cond)) return false;
  }
  return true;
}

function listQuery(itemsGetter) {
  const q = {
    select() { return q; },
    sort() { return q; },
    limit() { return q; },
    populate() { return q; },
    lean: async () => itemsGetter(),
    then: (resolve, reject) => Promise.resolve(itemsGetter()).then(resolve, reject),
  };
  return q;
}

function singleQuery(itemGetter) {
  const q = {
    select() { return q; },
    sort() { return q; },
    limit() { return q; },
    populate() { return q; },
    lean: async () => itemGetter(),
    then: (resolve, reject) => Promise.resolve(itemGetter()).then(resolve, reject),
    catch: (reject) => Promise.resolve(itemGetter()).catch(reject),
  };
  return q;
}

function makeSaveable(doc) {
  doc.save = async function save() {
    return this;
  };
  return doc;
}

function buildUserDoc(data) {
  return makeSaveable({
    _id: data._id || OID(),
    name: data.name,
    email: data.email,
    phone: data.phone || "",
    passwordHash: data.passwordHash ?? null,
    authProvider: "local",
    googleId: "",
    planId: data.planId || "free",
    planExpiresAt: null,
    role: data.role || "user",
    status: data.status || "active",
    emailVerified: data.emailVerified !== undefined ? data.emailVerified : true,
    emailVerificationCodeHash: data.emailVerificationCodeHash,
    emailVerificationExpiresAt: data.emailVerificationExpiresAt,
    emailVerificationSentAt: data.emailVerificationSentAt,
    emailVerificationAttempts: data.emailVerificationAttempts || 0,
    tokenVersion: data.tokenVersion || 0,
    securityPasswordSetAt: data.securityPasswordSetAt ?? null,
    securityPasswordVersion: 0,
    termsAcceptedVersion: data.termsAcceptedVersion || "v1.0",
    termsAcceptedAt: data.termsAcceptedAt || new Date(),
    createdAt: new Date(),
  });
}

function buildFolderDoc(data) {
  return makeSaveable({
    _id: data._id || OID(),
    userId: data.userId,
    name: data.name,
    scope: data.scope || "personal",
    isProtected: Boolean(data.isProtected),
    protectedAt: null,
    createdAt: new Date(),
  });
}

function buildDocumentDoc(data) {
  return makeSaveable({
    _id: data._id || OID(),
    userId: data.userId,
    folderId: data.folderId,
    title: data.title,
    docType: data.docType || "Other",
    fileName: data.fileName ?? null,
    fileUrl: data.fileUrl ?? null,
    cloudinaryPublicId: null,
    cloudinaryResourceType: null,
    expiryDate: data.expiryDate ?? null,
    confirmed: Boolean(data.confirmed),
    extractedFields: data.extractedFields || {},
    ocrText: "",
    pages: [],
    reminders: data.reminders || {
      days: [30, 7, 2],
      email: true,
      inApp: true,
      whatsapp: false,
      sentEmailKeys: [],
      sentWhatsappKeys: [],
    },
    relatedDocumentIds: data.relatedDocumentIds || [],
    status: data.status || "active",
    createdAt: new Date(),
  });
}

function applyUpdate(doc, update) {
  for (const [op, fields] of Object.entries(update || {})) {
    if (op === "$set") {
      Object.assign(doc, fields);
    } else if (op === "$addToSet") {
      for (const [key, value] of Object.entries(fields)) {
        const arr = doc[key] || (doc[key] = []);
        if (!arr.map(String).includes(String(value))) arr.push(value);
      }
    } else if (op === "$pull") {
      for (const [key, value] of Object.entries(fields)) {
        if (Array.isArray(doc[key])) {
          doc[key] = doc[key].filter((item) => String(item) !== String(value));
        }
      }
    }
  }
  return doc;
}

const originalStatics = new Map();
function patchModel(model, overrides) {
  for (const [key, fn] of Object.entries(overrides)) {
    if (!originalStatics.has(model)) originalStatics.set(model, new Map());
    if (!originalStatics.get(model).has(key)) {
      originalStatics.get(model).set(key, model[key]);
    }
    model[key] = fn;
  }
}

function installMocks() {
  patchModel(User, {
    findOne: (query) =>
      singleQuery(() => store.users.find((u) => matches(u, query)) || null),
    findById: (id) =>
      singleQuery(() => store.users.find((u) => String(u._id) === String(id)) || null),
    exists: async (query) => Boolean(store.users.find((u) => matches(u, query))),
    create: async (payload) => {
      const doc = buildUserDoc(payload);
      store.users.push(doc);
      return doc;
    },
    updateOne: async (query, update) => {
      const doc = store.users.find((u) => matches(u, query));
      if (doc) applyUpdate(doc, update);
      return { modifiedCount: doc ? 1 : 0 };
    },
    deleteOne: async (query) => {
      const before = store.users.length;
      store.users = store.users.filter((u) => !matches(u, query));
      return { deletedCount: before - store.users.length };
    },
  });

  patchModel(Folder, {
    find: (query) => listQuery(() => store.folders.filter((f) => matches(f, query))),
    findOne: (query) =>
      singleQuery(() => store.folders.find((f) => matches(f, query)) || null),
    countDocuments: async (query) =>
      store.folders.filter((f) => matches(f, query)).length,
    create: async (payload) => {
      const doc = buildFolderDoc(payload);
      store.folders.push(doc);
      return doc;
    },
    deleteOne: async (query) => {
      const before = store.folders.length;
      store.folders = store.folders.filter((f) => !matches(f, query));
      return { deletedCount: before - store.folders.length };
    },
    deleteMany: async (query) => {
      const before = store.folders.length;
      store.folders = store.folders.filter((f) => !matches(f, query));
      return { deletedCount: before - store.folders.length };
    },
  });

  patchModel(Document, {
    find: (query) => listQuery(() => store.documents.filter((d) => matches(d, query))),
    findById: (id) =>
      singleQuery(() => store.documents.find((d) => String(d._id) === String(id)) || null),
    findOne: (query) =>
      singleQuery(() => store.documents.find((d) => matches(d, query)) || null),
    countDocuments: async (query) =>
      store.documents.filter((d) => matches(d, query)).length,
    create: async (payload) => {
      const doc = buildDocumentDoc(payload);
      store.documents.push(doc);
      return doc;
    },
    updateOne: async (query, update) => {
      const doc = store.documents.find((d) => matches(d, query));
      if (doc) applyUpdate(doc, update);
      return { modifiedCount: doc ? 1 : 0 };
    },
    updateMany: async (query, update) => {
      store.documents.filter((d) => matches(d, query)).forEach((d) => applyUpdate(d, update));
      return { modifiedCount: 1 };
    },
    deleteOne: async (query) => {
      const before = store.documents.length;
      store.documents = store.documents.filter((d) => !matches(d, query));
      return { deletedCount: before - store.documents.length };
    },
    deleteMany: async (query) => {
      const before = store.documents.length;
      store.documents = store.documents.filter((d) => !matches(d, query));
      return { deletedCount: before - store.documents.length };
    },
  });

  patchModel(Invoice, {
    create: async (payload) => {
      const doc = makeSaveable({ _id: OID(), ...payload });
      store.invoices.push(doc);
      return doc;
    },
    find: (query) => listQuery(() => store.invoices.filter((i) => matches(i, query))),
    deleteMany: async (query) => {
      store.invoices = store.invoices.filter((i) => !matches(i, query));
      return { deletedCount: 1 };
    },
  });

  patchModel(Announcement, {
    find: (query) => listQuery(() => store.announcements.filter((a) => matches(a, query))),
  });

  patchModel(RenewalGuide, {
    find: (query) => listQuery(() => store.renewalGuides.filter((g) => matches(g, query))),
  });

  patchModel(PlanCatalog, {
    findOne: () => singleQuery(() => store.planCatalog),
  });

  patchModel(SupportTicket, {
    create: async (payload) => {
      const doc = { _id: OID(), ...payload };
      store.supportTickets.push(doc);
      return doc;
    },
  });

  patchModel(AdminActivity, {
    create: async (payload) => {
      store.adminActivities.push(payload);
      return payload;
    },
  });
}

function restoreStatics() {
  for (const [model, map] of originalStatics.entries()) {
    for (const [key, original] of map.entries()) model[key] = original;
  }
  originalStatics.clear();
}

// ---------------------------------------------------------------------------
// Express app and helpers
// ---------------------------------------------------------------------------
let server;
let baseUrl;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRoutes);
  app.use("/api/folders", folderRoutes);
  app.use("/api/documents", documentRoutes);
  app.use("/api/assistant", assistantRoutes);
  app.use("/api/plans", planRoutes);
  app.use("/api/support", supportRoutes);
  app.use("/api/notifications", notificationRoutes);
  app.use((err, _req, res, _next) => {
    res.status(500).json({ error: err.message || "Unexpected server error." });
  });
  return app;
}

async function request(path, { method = "GET", token = null, body } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function seedUser(overrides = {}) {
  const user = buildUserDoc({
    name: "Test User",
    email: `user-${Math.random().toString(16).slice(2)}@example.com`,
    ...overrides,
  });
  store.users.push(user);
  return user;
}

function seedFolder(user, overrides = {}) {
  const folder = buildFolderDoc({
    userId: user._id,
    name: "Personal Records",
    ...overrides,
  });
  store.folders.push(folder);
  return folder;
}

function seedDocument(user, folder, overrides = {}) {
  const doc = buildDocumentDoc({
    userId: user._id,
    folderId: folder._id,
    title: "Document",
    ...overrides,
  });
  store.documents.push(doc);
  return doc;
}

before(async () => {
  installMocks();
  await new Promise((resolve) => {
    server = buildApp().listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  restoreStatics();
  await new Promise((resolve) => server.close(resolve));
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
describe("auth flow", () => {
  test("signup rejects missing or invalid fields before touching the database", async () => {
    resetStore();
    const cases = [
      [{}, "Full name is required."],
      [{ name: "A", email: "bad", password: "Password1", acceptedTerms: true }, "A valid email address is required."],
      [{ name: "A", email: "a@b.com", phone: "123", password: "Password1", acceptedTerms: true }, "Phone number must be exactly 10 digits."],
      [{ name: "A", email: "a@b.com", password: "short", acceptedTerms: true }, "Password must be at least 8 characters long."],
      [{ name: "A", email: "a@b.com", password: "Password1", acceptedTerms: false }, "You must review and accept the Terms & Conditions to sign up."],
    ];
    for (const [body, message] of cases) {
      const res = await request("/api/auth/signup", { method: "POST", body });
      assert.equal(res.status, 400, message);
      assert.equal(res.data.error, message);
    }
    assert.equal(store.users.length, 0);
  });

  test("signup rejects duplicate email, then creates user and default folder", async () => {
    resetStore();
    seedUser({ email: "taken@example.com" });
    const dup = await request("/api/auth/signup", {
      method: "POST",
      body: { name: "New User", email: "taken@example.com", phone: "9876543210", password: "Password1", acceptedTerms: true },
    });
    assert.equal(dup.status, 409);

    const res = await request("/api/auth/signup", {
      method: "POST",
      body: { name: "New User", email: "New@Example.com", phone: "9876543210", password: "Password1", acceptedTerms: true },
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.verificationRequired, true);
    assert.equal(res.data.email, "new@example.com");
    assert.equal(res.data.deliveryStatus, "failed");
    const created = store.users.find((u) => u.email === "new@example.com");
    assert.ok(created);
    assert.equal(created.emailVerified, false);
    assert.equal(created.planId, "free");
    assert.equal(created.termsAcceptedVersion, "v1.0");
    assert.equal(store.folders.filter((f) => String(f.userId) === String(created._id)).length, 1);
    assert.equal(store.folders[0].name, "Personal Records");
  });

  test("login handles validation, wrong password, unverified, suspended and success", async () => {
    resetStore();
    const passwordHash = await bcrypt.hash("Password1", 4);
    const verified = seedUser({ email: "ok@example.com", passwordHash });
    seedUser({ email: "unverified@example.com", passwordHash, emailVerified: false });
    seedUser({ email: "suspended@example.com", passwordHash, status: "suspended" });
    seedUser({ email: "google@example.com", passwordHash: null });

    assert.equal((await request("/api/auth/login", { method: "POST", body: {} })).status, 400);
    assert.equal(
      (await request("/api/auth/login", { method: "POST", body: { email: "ok@example.com", password: "WrongPass1" } })).status,
      401
    );
    assert.equal(
      (await request("/api/auth/login", { method: "POST", body: { email: "google@example.com", password: "Password1" } })).status,
      400
    );
    const unverified = await request("/api/auth/login", {
      method: "POST",
      body: { email: "unverified@example.com", password: "Password1" },
    });
    assert.equal(unverified.status, 403);
    assert.equal(unverified.data.code, "EMAIL_NOT_VERIFIED");
    assert.equal(
      (await request("/api/auth/login", { method: "POST", body: { email: "suspended@example.com", password: "Password1" } })).status,
      401
    );

    const ok = await request("/api/auth/login", {
      method: "POST",
      body: { email: "OK@example.com", password: "Password1" },
    });
    assert.equal(ok.status, 200);
    assert.ok(ok.data.token);
    assert.equal(ok.data.user.email, "ok@example.com");
    assert.equal(ok.data.user.passwordHash, undefined);

    // /me requires a token and returns the signed-in user
    assert.equal((await request("/api/auth/me")).status, 401);
    const me = await request("/api/auth/me", { token: ok.data.token });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.id, String(verified._id));
    assert.equal(me.data.user.role, "user");
  });

  test("verify-email rejects wrong codes and confirms the right code", async () => {
    resetStore();
    const user = seedUser({
      email: "verify@example.com",
      emailVerified: false,
      emailVerificationCodeHash: hashCode("123456"),
      emailVerificationExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
      emailVerificationAttempts: 0,
    });

    assert.equal((await request("/api/auth/verify-email", { method: "POST", body: { email: user.email, code: "12" } })).status, 400);

    const wrong = await request("/api/auth/verify-email", {
      method: "POST",
      body: { email: user.email, code: "000000" },
    });
    assert.equal(wrong.status, 400);
    assert.equal(user.emailVerificationAttempts, 1);

    const ok = await request("/api/auth/verify-email", {
      method: "POST",
      body: { email: user.email, code: "123456" },
    });
    assert.equal(ok.status, 200);
    assert.ok(ok.data.token);
    assert.equal(ok.data.user.email, user.email);
    assert.equal(user.emailVerified, true);
    assert.equal(user.emailVerificationCodeHash, undefined);
  });

  test("email verification code attempts are rate limited after 5 failures", async () => {
    resetStore();
    const user = seedUser({
      email: "limit@example.com",
      emailVerified: false,
      emailVerificationCodeHash: hashCode("123456"),
      emailVerificationExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
      emailVerificationAttempts: 5,
    });
    const res = await request("/api/auth/verify-email", {
      method: "POST",
      body: { email: user.email, code: "123456" },
    });
    assert.equal(res.status, 429);
  });
});

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------
describe("folders flow", () => {
  test("lists folders with file counts and plan limits", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user, { name: "Identity" });
    seedDocument(user, folder, { title: "Passport" });
    seedDocument(user, folder, { title: "Aadhaar" });

    const res = await request("/api/folders", { token: signToken(user) });
    assert.equal(res.status, 200);
    assert.equal(res.data.planId, "free");
    assert.equal(res.data.folders.length, 1);
    assert.equal(res.data.folders[0].fileCount, 2);
    assert.equal(res.data.folders[0].fileLimit, 5);
    assert.equal(res.data.folders[0].unlocked, true);
    assert.equal((await request("/api/folders")).status, 401);
  });

  test("creates folders and enforces name, family scope and count limits", async () => {
    resetStore();
    const user = seedUser();
    const token = signToken(user);

    assert.equal((await request("/api/folders", { method: "POST", token, body: { name: "  " } })).status, 400);

    const family = await request("/api/folders", { method: "POST", token, body: { name: "Family", scope: "family" } });
    assert.equal(family.status, 400);
    assert.match(family.data.error, /Premium/);

    seedFolder(user, { name: "One" });
    seedFolder(user, { name: "Two" });
    const overLimit = await request("/api/folders", { method: "POST", token, body: { name: "Three" } });
    assert.equal(overLimit.status, 403);
    assert.match(overLimit.data.error, /up to 2 folders/);
  });

  test("renames and deletes a folder, cascading its documents", async () => {
    resetStore();
    const user = seedUser();
    const other = seedUser();
    const folder = seedFolder(user, { name: "Old Name" });
    seedDocument(user, folder, { title: "Doc in folder" });
    seedDocument(other, seedFolder(other), { title: "Other user doc" });
    const token = signToken(user);

    assert.equal((await request("/api/folders/not-an-id", { method: "PATCH", token, body: { name: "X" } })).status, 400);
    assert.equal((await request("/api/folders", { method: "PATCH", token, body: { name: "" } })).status, 404);
    assert.equal((await request(`/api/folders/${folder._id}`, { method: "PATCH", token, body: { name: " " } })).status, 400);

    const renamed = await request(`/api/folders/${folder._id}`, {
      method: "PATCH",
      token,
      body: { name: "New Name" },
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.folder.name, "New Name");

    const otherFolder = store.folders.find((f) => String(f.userId) === String(other._id));
    assert.equal(
      (await request(`/api/folders/${otherFolder._id}`, { method: "PATCH", token, body: { name: "Hijack" } })).status,
      404
    );

    const deleted = await request(`/api/folders/${folder._id}`, { method: "DELETE", token });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.deleted, true);
    assert.equal(store.folders.some((f) => String(f._id) === String(folder._id)), false);
    assert.equal(store.documents.some((d) => String(d.folderId) === String(folder._id)), false);
    assert.equal(store.documents.length, 1);
  });
});

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------
describe("documents flow", () => {
  test("creates a document, validates title/folder, and sets default reminders", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user);
    const token = signToken(user);

    assert.equal((await request("/api/documents", { method: "POST", token, body: { title: " " } })).status, 400);

    const missingFolder = await request("/api/documents", {
      method: "POST",
      token,
      body: { title: "Passport", folderId: String(OID()) },
    });
    assert.equal(missingFolder.status, 404);

    const created = await request("/api/documents", {
      method: "POST",
      token,
      body: {
        title: "Passport",
        docType: "Passport",
        folderId: String(folder._id),
        expiryDate: "2027-01-01",
        fullName: "Asha Rao",
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.document.title, "Passport");
    assert.equal(created.data.document.confirmed, true);
    assert.deepEqual(created.data.document.reminders.days, [30, 7, 2]);
    assert.equal(created.data.document.reminders.email, true);
    assert.equal(created.data.document.reminders.whatsapp, false);
  });

  test("enforces the Free plan limit of five active files per folder", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user);
    for (let i = 0; i < 5; i += 1) seedDocument(user, folder, { title: `Doc ${i}` });
    const res = await request("/api/documents", {
      method: "POST",
      token: signToken(user),
      body: { title: "Sixth", folderId: String(folder._id) },
    });
    assert.equal(res.status, 403);
    assert.match(res.data.error, /up to 5 files per folder/);
  });

  test("lists documents with folder filtering and cross-document mismatch detection", async () => {
    resetStore();
    const user = seedUser();
    const folderA = seedFolder(user, { name: "A" });
    const folderB = seedFolder(user, { name: "B" });
    seedDocument(user, folderA, {
      title: "Passport",
      extractedFields: { fullName: "Asha Rao", vehicleNumber: "KA-01-MJ-4410" },
    });
    seedDocument(user, folderB, {
      title: "Driving Licence",
      extractedFields: { fullName: "Asha R. Rao", vehicleNumber: "KA-01-MJ-4410" },
    });
    const token = signToken(user);

    const all = await request("/api/documents", { token });
    assert.equal(all.status, 200);
    assert.equal(all.data.documents.length, 2);
    const nameMismatch = all.data.mismatches.find((m) => m.field === "Name spelling");
    assert.ok(nameMismatch);
    assert.equal(nameMismatch.entries.length, 2);
    assert.equal(all.data.mismatches.some((m) => m.field === "Vehicle registration"), false);

    const filtered = await request(`/api/documents?folderId=${folderB._id}`, { token });
    assert.equal(filtered.data.documents.length, 1);
    assert.equal(filtered.data.documents[0].title, "Driving Licence");
  });

  test("confirm updates title and expiry and rejects empty title", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user);
    const doc = seedDocument(user, folder, { title: "Old", confirmed: false });
    const token = signToken(user);

    assert.equal(
      (await request(`/api/documents/${doc._id}/confirm`, { method: "PATCH", token, body: { title: "  " } })).status,
      400
    );
    const res = await request(`/api/documents/${doc._id}/confirm`, {
      method: "PATCH",
      token,
      body: { title: "New Title", expiryDate: "2028-03-01", extractedFields: { documentNumber: "X1" } },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.document.title, "New Title");
    assert.equal(res.data.document.confirmed, true);
    assert.equal(res.data.document.extractedFields.documentNumber, "X1");
    assert.equal(res.data.document.expiryDate, "2028-03-01");
  });

  test("reminders block WhatsApp on Free plan and filter allowed days", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user);
    const doc = seedDocument(user, folder, { title: "Passport" });
    const token = signToken(user);

    const blocked = await request(`/api/documents/${doc._id}/reminders`, {
      method: "PATCH",
      token,
      body: { whatsapp: true },
    });
    assert.equal(blocked.status, 403);
    assert.match(blocked.data.error, /WhatsApp reminders are available on the Premium Plan/);

    const res = await request(`/api/documents/${doc._id}/reminders`, {
      method: "PATCH",
      token,
      body: { days: [30, 7, 2, 5, 99], email: false },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.document.reminders.days, [30, 7, 2]);
    assert.equal(res.data.document.reminders.email, false);
  });

  test("relationship graph derives edges and manual links can be added and removed", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user);
    const carInsurance = seedDocument(user, folder, {
      title: "Car Insurance",
      docType: "Insurance",
      extractedFields: { vehicleNumber: "KA-01-MJ-4410", fullName: "Asha Rao" },
    });
    const puc = seedDocument(user, folder, {
      title: "PUC Certificate",
      docType: "Vehicle Record",
      extractedFields: { vehicleNumber: "KA-01-MJ-4410", fullName: "Asha Rao" },
    });
    const token = signToken(user);

    const graph = await request("/api/documents/relationship-graph", { token });
    assert.equal(graph.status, 200);
    assert.equal(graph.data.nodes.length, 2);
    assert.ok(graph.data.edges.some((e) => e.kind === "vehicle"));
    assert.ok(graph.data.edges.some((e) => e.kind === "holder"));

    const selfLink = await request(`/api/documents/${carInsurance._id}/links`, {
      method: "POST",
      token,
      body: { targetDocumentId: String(carInsurance._id) },
    });
    assert.equal(selfLink.status, 400);

    const linked = await request(`/api/documents/${carInsurance._id}/links`, {
      method: "POST",
      token,
      body: { targetDocumentId: String(puc._id) },
    });
    assert.equal(linked.status, 200);
    assert.equal(linked.data.linked, true);
    assert.ok(carInsurance.relatedDocumentIds.map(String).includes(String(puc._id)));
    assert.ok(puc.relatedDocumentIds.map(String).includes(String(carInsurance._id)));

    const unlinked = await request(`/api/documents/${carInsurance._id}/links/${puc._id}`, {
      method: "DELETE",
      token,
    });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.data.unlinked, true);
    assert.equal(carInsurance.relatedDocumentIds.length, 0);
  });

  test("renew archives the old document and creates an active replacement", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user);
    const doc = seedDocument(user, folder, {
      title: "Passport",
      expiryDate: "2020-01-01",
      confirmed: true,
      extractedFields: { fullName: "Asha Rao" },
    });
    const token = signToken(user);

    assert.equal(
      (await request(`/api/documents/${doc._id}/renew`, { method: "POST", token, body: {} })).status,
      400
    );

    const res = await request(`/api/documents/${doc._id}/renew`, {
      method: "POST",
      token,
      body: { newExpiryDate: "2030-01-01" },
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.archivedDocumentId, String(doc._id));
    assert.equal(res.data.renewedDocument.status, "active");
    assert.equal(res.data.renewedDocument.expiryDate, "2030-01-01");
    assert.equal(res.data.renewedDocument.title, "Passport (Renewed)");
    assert.equal(doc.status, "archived");
  });

  test("deleting a document removes it and its graph links", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user);
    const doc = seedDocument(user, folder, { title: "Old" });
    const other = seedDocument(user, folder, { title: "Other", relatedDocumentIds: [doc._id] });
    const token = signToken(user);

    const res = await request(`/api/documents/${doc._id}`, { method: "DELETE", token });
    assert.equal(res.status, 200);
    assert.equal(res.data.deleted, true);
    assert.equal(store.documents.some((d) => String(d._id) === String(doc._id)), false);
    assert.equal(other.relatedDocumentIds.length, 0);
    assert.equal((await request(`/api/documents/${doc._id}`, { method: "DELETE", token })).status, 404);
  });

  test("OCR preview endpoint requires auth and returns empty fields for no content", async () => {
    resetStore();
    const unauthenticated = await fetch(`${baseUrl}/api/documents/ocr`, { method: "POST" });
    assert.equal(unauthenticated.status, 401);

    const user = seedUser();
    const res = await fetch(`${baseUrl}/api/documents/ocr`, {
      method: "POST",
      headers: { Authorization: `Bearer ${signToken(user)}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.docType, "");
    assert.equal(data.fields.expiryDate, "");
  });
});

// ---------------------------------------------------------------------------
// Notifications, plans, support and assistant
// ---------------------------------------------------------------------------
describe("notifications, plans, support and assistant flow", () => {
  test("notifications return announcements and due expiry reminders", async () => {
    resetStore();
    const user = seedUser();
    const folder = seedFolder(user);
    store.announcements.push({
      _id: OID(),
      title: "Welcome",
      message: "Hello",
      type: "general",
      audience: "all",
      publishedAt: new Date(),
    });
    const todayIso = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const expiry = new Date(`${todayIso}T00:00:00Z`);
    expiry.setUTCDate(expiry.getUTCDate() + 30);
    const expiryIso = expiry.toISOString().slice(0, 10);
    seedDocument(user, folder, {
      title: "Passport",
      confirmed: true,
      expiryDate: expiryIso,
      reminders: { days: [30, 7, 2], email: true, inApp: true, whatsapp: false },
    });
    seedDocument(user, folder, {
      title: "Far away",
      confirmed: true,
      expiryDate: "2099-01-01",
      reminders: { days: [30, 7, 2], email: true, inApp: true, whatsapp: false },
    });

    const res = await request("/api/notifications", { token: signToken(user) });
    assert.equal(res.status, 200);
    assert.equal(res.data.announcements.length, 1);
    assert.equal(res.data.expiryReminders.length, 1);
    assert.equal(res.data.expiryReminders[0].title, "Passport");
    assert.equal(res.data.expiryReminders[0].daysLeft, 30);
    assert.equal(res.data.expiryReminders[0].scheduledDay, 30);
    assert.equal((await request("/api/notifications")).status, 401);
  });

  test("plans catalog, renewal guides and free plan selection", async () => {
    resetStore();
    const user = seedUser();
    const token = signToken(user);

    const plans = await request("/api/plans");
    assert.equal(plans.status, 200);
    assert.equal(plans.data.plans.length, 2);
    assert.equal(plans.data.revision, 1);

    const guides = await request("/api/plans/renewal-guides");
    assert.equal(guides.status, 200);
    assert.equal(guides.data.guides.length, 13);
    for (const guide of guides.data.guides) {
      assert.ok(guide.id && guide.title && guide.officialUrl && guide.steps.length > 0 && guide.lastUpdated);
    }

    assert.equal((await request("/api/plans/select", { method: "POST", token, body: { planId: "gold" } })).status, 400);
    const free = await request("/api/plans/select", { method: "POST", token, body: { planId: "free" } });
    assert.equal(free.status, 200);
    assert.equal(free.data.planId, "free");
    assert.equal(free.data.invoice, null);

    const invoices = await request("/api/plans/invoices", { token });
    assert.equal(invoices.status, 200);
    assert.deepEqual(invoices.data.invoices, []);
  });

  test("checkout returns 503 when Razorpay is not configured and verifies signatures", async () => {
    resetStore();
    const user = seedUser();
    const token = signToken(user);

    const notConfigured = await request("/api/plans/create-order", {
      method: "POST",
      token,
      body: { planId: "premium" },
    });
    assert.equal(notConfigured.status, 503);

    process.env.RAZORPAY_KEY_ID = "test_key";
    process.env.RAZORPAY_KEY_SECRET = "test_secret";
    try {
      const badSignature = await request("/api/plans/verify-payment", {
        method: "POST",
        token,
        body: {
          razorpay_order_id: "order_1",
          razorpay_payment_id: "pay_1",
          razorpay_signature: "deadbeef",
        },
      });
      assert.equal(badSignature.status, 400);
      assert.equal(badSignature.data.error, "Payment signature did not match.");
    } finally {
      delete process.env.RAZORPAY_KEY_ID;
      delete process.env.RAZORPAY_KEY_SECRET;
    }
  });

  test("support requires all fields and creates a ticket on success", async () => {
    resetStore();
    const bad = await request("/api/support", { method: "POST", body: { name: "A", email: "bad" } });
    assert.equal(bad.status, 400);

    const ok = await request("/api/support", {
      method: "POST",
      body: {
        name: "Asha Rao",
        email: "Asha@Example.com",
        subject: "Help",
        message: "Need help with my account.",
      },
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.submitted, true);
    assert.ok(ok.data.ticketId);
    assert.equal(store.supportTickets.length, 1);
    assert.equal(store.supportTickets[0].email, "asha@example.com");
  });

  test("assistant handles empty, greeting, general guide and document-access gating", async () => {
    resetStore();
    const user = seedUser();
    const token = signToken(user);

    assert.equal((await request("/api/assistant/ask", { method: "POST", token, body: {} })).status, 400);

    const greeting = await request("/api/assistant/ask", {
      method: "POST",
      token,
      body: { question: "Hi!" },
    });
    assert.equal(greeting.status, 200);
    assert.equal(greeting.data.requiresDocumentAccess, false);
    assert.match(greeting.data.answer, /Welcome back/);

    const guide = await request("/api/assistant/ask", {
      method: "POST",
      token,
      body: { question: "How do I renew a driving licence?" },
    });
    assert.equal(guide.status, 200);
    assert.equal(guide.data.requiresDocumentAccess, false);
    assert.match(guide.data.answer, /Parivahan Sewa/);

    const personal = await request("/api/assistant/ask", {
      method: "POST",
      token,
      body: { question: "When does my passport expire?" },
    });
    assert.equal(personal.status, 403);
    assert.equal(personal.data.code, "SECURITY_PASSWORD_NOT_SET");

    assert.equal((await request("/api/assistant/ask", { method: "POST", body: { question: "Hi" } })).status, 401);
  });

  test("assistant uses the configured AI answer when Groq responds", async () => {
    resetStore();
    const user = seedUser({ securityPasswordSetAt: new Date() });
    const folder = seedFolder(user);
    const doc = seedDocument(user, folder, {
      title: "Driving Licence",
      docType: "Driving Licence",
      confirmed: true,
      expiryDate: "2034-05-12",
      extractedFields: { fullName: "Asha Rao" },
    });

    const originalFetch = globalThis.fetch;
    process.env.GROQ_API_KEY = "test-key";
    globalThis.fetch = async (url) => {
      if (String(url).includes("api.groq.com")) {
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({ answer: "AI answer", usedDocumentIds: [String(doc._id)] }),
                },
              },
            ],
          }),
        };
      }
      return originalFetch(url);
    };
    try {
      const result = await generateDocumentIntelligenceResponse({
        question: "Summarize my driving licence",
        documents: [doc],
        folders: [folder],
      });
      assert.equal(result.answer, "AI answer");
      assert.equal(result.sources.length, 1);
      assert.equal(result.sources[0].title, "Driving Licence");
    } finally {
      globalThis.fetch = originalFetch;
      delete process.env.GROQ_API_KEY;
    }
  });
});

// ---------------------------------------------------------------------------
// End-to-end user journey
// ---------------------------------------------------------------------------
describe("end-to-end user journey", () => {
  test("verify -> me -> create folder -> upload document -> confirm -> reminders -> notifications -> support -> delete account", async () => {
    resetStore();
    const passwordHash = await bcrypt.hash("Password1", 4);
    const user = seedUser({
      email: "journey@example.com",
      name: "Journey User",
      passwordHash,
      emailVerified: false,
      emailVerificationCodeHash: hashCode("654321"),
      emailVerificationExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
      emailVerificationAttempts: 0,
    });

    // 1. Verify email and receive a session token
    const verify = await request("/api/auth/verify-email", {
      method: "POST",
      body: { email: user.email, code: "654321" },
    });
    assert.equal(verify.status, 200);
    const token = verify.data.token;
    assert.ok(token);

    // 2. Sign in with the new credentials
    const login = await request("/api/auth/login", {
      method: "POST",
      body: { email: "journey@example.com", password: "Password1" },
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.email, "journey@example.com");

    // 3. Load account
    const me = await request("/api/auth/me", { token });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.name, "Journey User");

    // 4. Create a folder
    const folderRes = await request("/api/folders", {
      method: "POST",
      token,
      body: { name: "Travel" },
    });
    assert.equal(folderRes.status, 201);
    const folderId = folderRes.data.folder._id;

    // 5. Add a document to the folder
    const docRes = await request("/api/documents", {
      method: "POST",
      token,
      body: {
        title: "Passport",
        docType: "Passport",
        folderId: String(folderId),
        expiryDate: "2027-06-01",
        fullName: "Journey User",
        documentNumber: "Z1234567",
      },
    });
    assert.equal(docRes.status, 201);
    const docId = docRes.data.document._id;

    // 6. Confirm the document details and set reminders
    const confirm = await request(`/api/documents/${docId}/confirm`, {
      method: "PATCH",
      token,
      body: { title: "Indian Passport", expiryDate: "2027-06-01" },
    });
    assert.equal(confirm.status, 200);
    assert.equal(confirm.data.document.confirmed, true);

    const reminders = await request(`/api/documents/${docId}/reminders`, {
      method: "PATCH",
      token,
      body: { days: [30, 7], inApp: true, email: true },
    });
    assert.equal(reminders.status, 200);
    assert.deepEqual(reminders.data.document.reminders.days, [30, 7]);

    // 7. Folder list shows the new document count
    const folders = await request("/api/folders", { token });
    const travel = folders.data.folders.find((f) => f.name === "Travel");
    assert.ok(travel);
    assert.equal(travel.fileCount, 1);

    // 8. Notifications, support and assistant are reachable
    const notifications = await request("/api/notifications", { token });
    assert.equal(notifications.status, 200);
    assert.ok(Array.isArray(notifications.data.announcements));
    assert.ok(Array.isArray(notifications.data.expiryReminders));

    const support = await request("/api/support", {
      method: "POST",
      body: { name: "Journey User", email: "journey@example.com", subject: "Question", message: "Hello" },
    });
    assert.equal(support.status, 201);

    const assistant = await request("/api/assistant/ask", {
      method: "POST",
      token,
      body: { question: "Hello" },
    });
    assert.equal(assistant.status, 200);

    // 9. Delete the account and its data
    const deleted = await request("/api/auth/me", { method: "DELETE", token });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.deleted, true);
    assert.equal(store.users.some((u) => String(u._id) === String(user._id)), false);
    assert.equal(store.documents.some((d) => String(d.userId) === String(user._id)), false);
    assert.equal(store.folders.some((f) => String(f.userId) === String(user._id)), false);
  });
});
