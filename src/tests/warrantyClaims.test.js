import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import mongoose from "mongoose";
import { signToken } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { SecurityLog } from "../models/SecurityLog.js";
import { CLAIM_STATUSES, WarrantyClaim } from "../models/WarrantyClaim.js";
import { createWarrantyClaimsRouter } from "../routes/warrantyClaims.js";
import {
  assessWarrantyClaim,
  buildDocumentChecklist,
  buildVerifiedWarrantyFacts,
  generateWarrantyClaimLetter,
  resolveManufacturerSupport,
} from "../services/warrantyClaimAi.js";

function withMockedMethods(patches, fn) {
  const originals = patches.map(([obj, key]) => [obj, key, obj[key]]);
  for (const [obj, key, impl] of patches) {
    obj[key] = impl;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [obj, key, orig] of originals) {
        obj[key] = orig;
      }
    });
}

async function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use("/api/warranty-claims", createWarrantyClaimsRouter());
  await new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function createServerApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/warranty-claims", createWarrantyClaimsRouter());
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test("buildVerifiedWarrantyFacts and checklist accurately separate verified state", () => {
  const futureDate = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const doc = {
    title: "Samsung Refrigerator Warranty",
    docType: "Warranty",
    expiryDate: futureDate,
    fileUrl: "https://example.com/warranty.pdf",
    extractedFields: { documentNumber: "SN-998877" },
    status: "active",
  };
  const relatedDocs = [
    { title: "Tax Invoice", docType: "Other", fileName: "invoice.pdf" },
  ];

  const verified = buildVerifiedWarrantyFacts(doc, relatedDocs);
  assert.equal(verified.warrantyStatus, "Active");
  assert.equal(verified.hasInvoiceOrReceipt, true);
  assert.equal(verified.hasWarrantyCard, true);

  const checklist = buildDocumentChecklist({
    doc,
    verified,
    serialNumber: "",
    issueDescription: "Compressor is not cooling properly since yesterday.",
  });
  assert.equal(checklist.every((c) => c.satisfied), true);
});

test("resolveManufacturerSupport returns verified portal or null without inventing URLs", () => {
  const known = resolveManufacturerSupport({
    brand: "Samsung",
    productTitle: "Samsung AC",
  });
  assert.equal(known.portalUrl, "https://www.samsung.com/in/support/");

  const unknown = resolveManufacturerSupport({
    brand: "LocalBrandXYZ",
    productTitle: "Custom Toaster",
  });
  assert.equal(unknown.portalUrl, null);
});

test("assessWarrantyClaim and generateWarrantyClaimLetter handle missing GROQ_API_KEY gracefully", async () => {
  const prevKey = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    const doc = {
      title: "LG Washing Machine Warranty",
      docType: "Warranty",
      expiryDate: "2020-01-01",
      status: "active",
    };
    const assessment = await assessWarrantyClaim({
      doc,
      relatedDocs: [],
      issueDescription: "Drum spin error UE",
      brand: "LG",
    });
    assert.equal(assessment.verified.warrantyStatus, "Expired");
    assert.equal(assessment.ai.generatedBy, "rule-based-fallback");
    assert.match(assessment.ai.disclaimer, /does not guarantee/i);

    const letterRes = await generateWarrantyClaimLetter({
      user: { name: "Aarav", email: "aarav@example.com" },
      doc,
      brand: "LG",
      issueDescription: "Drum spin error UE",
    });
    assert.equal(letterRes.generatedBy, "template-fallback");
    assert.match(letterRes.letter, /LG Washing Machine Warranty/);
  } finally {
    if (prevKey !== undefined) process.env.GROQ_API_KEY = prevKey;
  }
});

test("Warranty claims routes enforce auth, ownership, locked folders, duplicate drafts, and submission confirmation", async () => {
  const userId = new mongoose.Types.ObjectId();
  const otherUserId = new mongoose.Types.ObjectId();
  const folderId = new mongoose.Types.ObjectId();
  const lockedFolderId = new mongoose.Types.ObjectId();
  const docId = new mongoose.Types.ObjectId();
  const lockedDocId = new mongoose.Types.ObjectId();
  const claimId = new mongoose.Types.ObjectId();

  const authUser = {
    _id: userId,
    name: "Test User",
    email: "user@example.com",
    role: "user",
    status: "active",
    tokenVersion: 0,
  };
  const token = signToken(authUser);

  const docsById = new Map([
    [
      String(docId),
      {
        _id: docId,
        userId,
        folderId,
        title: "Sony Bravia TV Warranty",
        docType: "Warranty",
        expiryDate: "2028-12-31",
        status: "active",
        relatedDocumentIds: [],
        extractedFields: { documentNumber: "SONY-123" },
      },
    ],
    [
      String(lockedDocId),
      {
        _id: lockedDocId,
        userId,
        folderId: lockedFolderId,
        title: "Locked Laptop Warranty",
        docType: "Warranty",
        expiryDate: "2028-12-31",
        status: "active",
        relatedDocumentIds: [],
      },
    ],
  ]);

  let savedClaim = null;
  const { server, baseUrl } = await createServerApp();

  try {
    await withMockedMethods(
      [
        [
          User,
          "findById",
          async () => authUser,
        ],
        [
          SecurityLog,
          "create",
          async (entry) => entry,
        ],
        [
          Folder,
          "find",
          () => ({
            select: () => ({
              lean: async () => [{ _id: lockedFolderId }],
            }),
          }),
        ],
        [
          Document,
          "findOne",
          (query) => ({
            select: () => ({
              lean: async () => {
                const found = docsById.get(String(query._id));
                if (!found || String(found.userId) !== String(query.userId)) {
                  return null;
                }
                return found;
              },
            }),
            lean: async () => {
              const found = docsById.get(String(query._id));
              if (!found || String(found.userId) !== String(query.userId)) {
                return null;
              }
              return found;
            },
          }),
        ],
        [
          Document,
          "find",
          () => ({
            select: () => ({
              sort: () => ({
                lean: async () => Array.from(docsById.values()),
              }),
              limit: () => ({
                lean: async () => [],
              }),
            }),
          }),
        ],
        [
          WarrantyClaim,
          "find",
          () => ({
            sort: () => ({
              lean: async () => (savedClaim ? [savedClaim] : []),
            }),
          }),
        ],
        [
          WarrantyClaim,
          "findOne",
          (query) => {
            const match =
              savedClaim &&
              String(savedClaim.userId) === String(query.userId) &&
              (!query._id || String(savedClaim._id) === String(query._id)) &&
              (!query.documentId ||
                String(savedClaim.documentId) === String(query.documentId)) &&
              (!query.status?.$in || query.status.$in.includes(savedClaim.status));

            return {
              select: () => ({
                lean: async () => (match ? savedClaim : null),
              }),
              then: (resolve, reject) =>
                Promise.resolve(match ? savedClaim : null).then(resolve, reject),
            };
          },
        ],
        [
          WarrantyClaim,
          "create",
          async (payload) => {
            savedClaim = {
              _id: claimId,
              ...payload,
              save: async () => savedClaim,
            };
            return savedClaim;
          },
        ],
      ],
      async () => {
        // 1. Unauthenticated access rejected
        const unauthRes = await fetch(`${baseUrl}/api/warranty-claims`);
        assert.equal(unauthRes.status, 401);

        // 2. Locked protected folder rejected
        const lockedRes = await fetch(`${baseUrl}/api/warranty-claims/assess`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            documentId: String(lockedDocId),
            issueDescription: "Screen flicker",
          }),
        });
        assert.equal(lockedRes.status, 403);
        const lockedData = await lockedRes.json();
        assert.equal(lockedData.code, "FOLDER_LOCKED");

        // 3. Create claim (Draft)
        const createRes = await fetch(`${baseUrl}/api/warranty-claims`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            documentId: String(docId),
            brand: "Sony",
            issueDescription: "HDMI port not detecting signal",
          }),
        });
        assert.equal(createRes.status, 201);

        // 4. Duplicate active draft prevented
        const dupRes = await fetch(`${baseUrl}/api/warranty-claims`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            documentId: String(docId),
            brand: "Sony",
            issueDescription: "Second draft",
          }),
        });
        assert.equal(dupRes.status, 409);
        const dupData = await dupRes.json();
        assert.equal(dupData.code, "DUPLICATE_ACTIVE_DRAFT");

        // 5. Submitted requires explicit confirmSubmit === true
        const unconfirmedSubmit = await fetch(
          `${baseUrl}/api/warranty-claims/${claimId}`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ status: "Submitted" }),
          }
        );
        assert.equal(unconfirmedSubmit.status, 400);

        const confirmedSubmit = await fetch(
          `${baseUrl}/api/warranty-claims/${claimId}`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ status: "Submitted", confirmSubmit: true }),
          }
        );
        assert.equal(confirmedSubmit.status, 200);
        const confirmedData = await confirmedSubmit.json();
        assert.equal(confirmedData.claim.status, "Submitted");
        assert.ok(confirmedData.claim.submittedConfirmedAt);
        assert.equal(confirmedData.claim.activityLog.length, 2);

        // 6. Another user cannot access this claim
        const otherToken = signToken({
          _id: otherUserId,
          email: "other@example.com",
          role: "user",
          tokenVersion: 0,
        });
        const prevFindById = User.findById;
        User.findById = async () => ({
          _id: otherUserId,
          email: "other@example.com",
          role: "user",
          status: "active",
          tokenVersion: 0,
        });
        const otherPatch = await fetch(
          `${baseUrl}/api/warranty-claims/${claimId}`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${otherToken}`,
            },
            body: JSON.stringify({ status: "Closed" }),
          }
        );
        assert.equal(otherPatch.status, 404);
        User.findById = prevFindById;

        // 7. GET /api/warranty-claims excludes locked folder docs
        const listRes = await fetch(`${baseUrl}/api/warranty-claims`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(listRes.status, 200);
        const listData = await listRes.json();
        assert.equal(listData.eligibleDocuments.length, 1);
        assert.equal(listData.eligibleDocuments[0].title, "Sony Bravia TV Warranty");
        assert.ok(CLAIM_STATUSES.includes("Service Visit Scheduled"));
      }
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
