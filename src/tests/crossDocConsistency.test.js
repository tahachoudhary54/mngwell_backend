import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import consistencyRoutes from "../routes/consistency.js";
import {
  buildConsistencyReport as buildRealConsistencyReport,
  normalizeIdentityGroup,
} from "../services/consistencyEngine.js";

// Older unit fixtures describe already confirmed people using their fixture IDs.
function buildConsistencyReport(docs, ...args) {
  return buildRealConsistencyReport(docs.map(doc => doc.identityGroup?.status === 'assigned'
    ? { ...doc, identityGroup: { ...doc.identityGroup, personId: doc.identityGroup.id } } : doc), ...args);
}
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { ConsistencyResolution } from "../models/ConsistencyResolution.js";
import { ConsistencyIssue } from '../models/ConsistencyIssue.js';
import { PersonIdentity } from '../models/PersonIdentity.js';
import { resolvePersonAssignment } from '../services/personIdentityService.js';
import { signToken } from "../middleware/auth.js";

const DOC_A_ID = "507f1f77bcf86cd799439201";
const DOC_B_ID = "507f1f77bcf86cd799439202";
const DOC_FATHER_ID = "507f1f77bcf86cd799439203";
const DOC_MOTHER_ID = "507f1f77bcf86cd799439204";
const DOC_UNKNOWN_ID = "507f1f77bcf86cd799439205";
const DOC_LOCKED_ID = "507f1f77bcf86cd799439206";
const USER_ID = "507f1f77bcf86cd799439210";
const OTHER_USER_ID = "507f1f77bcf86cd799439211";
const OPEN_FOLDER_ID = "507f1f77bcf86cd799439220";
const LOCKED_FOLDER_ID = "507f1f77bcf86cd799439221";

test('unconfirmed documents require ownership confirmation before comparison', () => {
  const docs = [
    ['p', 'Passport', 'Aarav Sharma'], ['a', 'Aadhaar Card', 'Aarav K Sharma'],
    ['d', 'Driving Licence', 'Aarav Kumar Sharma'], ['f', 'PAN Card', 'Rajesh Sharma'],
    ['e', 'Electricity Bill', ''],
  ].map(([id, title, fullName]) => ({ _id: id, title, docType: title, status: 'active',
    extractedFields: { fullName, dateOfBirth: id === 'p' ? '1990-01-01' : '1960-01-01' } }));
  const report = buildConsistencyReport(docs);
  assert.equal(report.mismatches.length, 0);
  assert.equal(report.unassignedDocuments.length, 5);
  assert.ok(report.missingFields.find(m => m.docId === 'e').fieldKeys.includes('fullName'));
});

test('address punctuation and city aliases are consistent within an assigned person', () => {
  const identityGroup = { id: 'self', relation: 'self', status: 'assigned' };
  const docs = ['12 MG Road, Bengaluru', '12 M.G. Road, Bangalore'].map((address, i) => ({
    _id: String(i), title: 'Record', status: 'active', identityGroup, extractedFields: { address },
  }));
  const report = buildConsistencyReport(docs);
  assert.equal(report.mismatches.some(m => m.fieldKey === 'address'), false);
  assert.ok(report.consistentFields.some(f => f.fieldKey === 'address'));
});

test('legacy sibling groups require confirmation and person IDs distinguish people', async (t) => {
  assert.equal(normalizeIdentityGroup({ id: 'sibling', relation: 'sibling', status: 'assigned' }).status, 'unknown');
  const records = new Map();
  t.mock.method(PersonIdentity, 'findOneAndUpdate', (filter, update) => ({ lean: async () => {
    if (!records.has(filter.key)) records.set(filter.key, { ...update.$setOnInsert, _id: String(records.size + 1).padStart(24, '0') });
    return records.get(filter.key);
  } }));
  const first = await resolvePersonAssignment(USER_ID, { relation: 'self' });
  const second = await resolvePersonAssignment(USER_ID, { relation: 'self' });
  assert.equal(first.id, second.id);
  const report = buildConsistencyReport([
    { _id: DOC_A_ID, title: 'Record A', identityGroup: first, extractedFields: { fullName: 'Aarav Sharma', dateOfBirth: '1990-01-01' } },
    { _id: DOC_B_ID, title: 'Record B', identityGroup: second, extractedFields: { fullName: 'Aarav Kumar Sharma', dateOfBirth: '1992-02-02' } },
  ]);
  assert.deepEqual(new Set(report.mismatches.map(m => m.fieldKey)), new Set(['fullName', 'dateOfBirth']));
  const brotherA = await resolvePersonAssignment(USER_ID, { relation: 'brother', createPerson: true });
  const brotherB = await resolvePersonAssignment(USER_ID, { relation: 'brother', createPerson: true });
  assert.notEqual(brotherA.id, brotherB.id);
  await assert.rejects(resolvePersonAssignment(USER_ID, { relation: 'brother' }), { status: 409 });
});

test("validity dates are compared only between documents of the same type", () => {
  const passportA = {
    _id: DOC_A_ID,
    title: "Current Passport",
    docType: "Passport",
    status: "active",
    identityGroup: { id: "self", label: "Self", relation: "self", status: "assigned" },
    expiryDate: "2030-05-01",
    extractedFields: { fullName: "Aarav Sharma" },
  };
  const passportB = {
    ...passportA,
    _id: DOC_B_ID,
    title: "Old Passport",
    expiryDate: "2027-05-01",
  };
  const aadhaar = {
    ...passportA,
    _id: DOC_FATHER_ID,
    title: "Aadhaar Card",
    docType: "Aadhaar Card",
    expiryDate: null,
  };

  const report = buildConsistencyReport([passportA, passportB, aadhaar]);
  assert.ok(report.mismatches.some((item) => item.fieldKey === "expiryDate"));
  assert.equal(
    report.mismatches.some((item) => item.fieldKey === "expiryDate" && item.documents.some((doc) => doc.docId === DOC_FATHER_ID)),
    false
  );
});

test("Cross-document consistency engine handles spelling variations, DOB/mobile/address diffs, family separation, and unrelated IDs", () => {
  const docs = [
    {
      _id: DOC_A_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "Aadhaar Card",
      docType: "Aadhaar Card",
      status: "active",
      confirmed: true,
      identityGroup: { id: "self", label: "Self (Account Owner)", relation: "self", status: "assigned" },
      extractedFields: {
        fullName: "Aarav Sharma",
        dateOfBirth: "1995-04-12",
        mobileNumber: "9876543210",
        address: "14 Park Street, Kolkata 700016",
        gender: "Male",
        fatherName: "Rajesh Sharma",
        motherName: "Sunita Sharma",
        email: "aarav@example.com",
        documentNumber: "1234 5678 9012",
      },
    },
    {
      _id: DOC_B_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "PAN Card",
      docType: "PAN Card",
      status: "active",
      confirmed: false,
      identityGroup: { id: "self", label: "Self (Account Owner)", relation: "self", status: "assigned" },
      extractedFields: {
        fullName: "Aaraav Sharma", // minor spelling variation
        dateOfBirth: "1996-08-21", // genuinely different DOB
        mobileNumber: "+91 9123456789", // different mobile
        address: "88 Salt Lake Sector V, Kolkata 700091", // old/new address
        gender: "Male",
        fatherName: "Rajesh K Sharma",
        motherName: "Sunita Sharma",
        email: "aarav@example.com",
        documentNumber: "ABCDE1234F", // PAN must NOT be compared against Aadhaar number
      },
    },
    {
      _id: DOC_FATHER_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "Father Passport",
      docType: "Passport",
      status: "active",
      confirmed: true,
      identityGroup: { id: "father", label: "Father", relation: "father", status: "assigned" },
      extractedFields: {
        fullName: "Rajesh Sharma",
        dateOfBirth: "1968-02-03",
        mobileNumber: "+91 9811122233",
        address: "14 Park Street, Kolkata 700016",
        gender: "Male",
        documentNumber: "Z9988776",
      },
    },
    {
      _id: DOC_MOTHER_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "Mother Aadhaar",
      docType: "Aadhaar Card",
      status: "active",
      confirmed: true,
      identityGroup: { id: "mother", label: "Mother", relation: "mother", status: "assigned" },
      extractedFields: {
        fullName: "Sunita Sharma",
        dateOfBirth: "1971-11-19",
        mobileNumber: "+91 9822233344",
        gender: "Female",
        documentNumber: "9988 7766 5544",
      },
    },
    {
      _id: DOC_UNKNOWN_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "Unassigned ID",
      docType: "Other",
      status: "active",
      confirmed: false,
      identityGroup: { id: "unknown", label: "Unknown / Unassigned", relation: "unknown", status: "unknown" },
      extractedFields: {
        fullName: "Rajesh Sharma",
        dateOfBirth: "1968-02-03",
      },
    },
  ];

  const report = buildConsistencyReport(docs, [], [
    { _id: OPEN_FOLDER_ID, name: "Personal" },
  ]);

  assert.equal(report.summary.totalDocumentsAnalysed, 5);
  assert.equal(report.summary.identityGroupsCount, 3);
  assert.equal(report.summary.unassignedDocumentsCount, 1);

  // Unknown document asks user to identify person without blindly comparing with Self
  assert.equal(report.unassignedDocuments[0].docId, DOC_UNKNOWN_ID);
  assert.match(report.unassignedDocuments[0].suggestion?.reason || "", /Father's Name|Father Passport/i);

  // Father & Mother documents must NEVER produce cross-person mismatches against Self
  assert.ok(report.mismatches.every((m) => m.identityGroupId === "self"));
  assert.ok(
    report.mismatches.every(
      (m) => !m.documents.some((d) => [DOC_FATHER_ID, DOC_MOTHER_ID, DOC_UNKNOWN_ID].includes(d.docId))
    )
  );

  // Specific detections inside Self group
  const nameMismatch = report.mismatches.find((m) => m.fieldKey === "fullName");
  assert.ok(nameMismatch);
  assert.equal(nameMismatch.differenceKind, "minor_spelling_variation");
  assert.equal(nameMismatch.isVariation, true);
  assert.equal(nameMismatch.severity, "low");
  // Must NEVER auto-resolve simply from comparison
  assert.equal(nameMismatch.reviewStatus, "pending_review");

  const dobMismatch = report.mismatches.find((m) => m.fieldKey === "dateOfBirth");
  assert.ok(dobMismatch);
  assert.equal(dobMismatch.differenceKind, "different_dob");
  assert.equal(dobMismatch.severity, "high");

  const mobileMismatch = report.mismatches.find((m) => m.fieldKey === "mobileNumber");
  assert.ok(mobileMismatch);
  assert.equal(mobileMismatch.differenceKind, "different_mobile");

  const addrMismatch = report.mismatches.find((m) => m.fieldKey === "address");
  assert.ok(addrMismatch);
  assert.equal(addrMismatch.differenceKind, "address_difference");

  const fatherMismatch = report.mismatches.find((m) => m.fieldKey === "fatherName");
  assert.ok(fatherMismatch);
  assert.equal(fatherMismatch.differenceKind, "name_variation");

  // Unrelated IDs (Aadhaar 1234... vs PAN ABCDE...) must NOT be reported as conflicting identifiers
  assert.equal(
    report.mismatches.some((m) => ["aadhaarNumber", "panNumber", "documentNumber"].includes(m.fieldKey)),
    false
  );

  // Exact matching fields inside Self group are counted as consistent
  const consistentKeys = report.consistentFields.map((cf) => cf.fieldKey);
  assert.ok(consistentKeys.includes("gender"));
  assert.ok(consistentKeys.includes("motherName"));
  assert.ok(consistentKeys.includes("email"));
});

test("DD/MM swapped DOB and OCR lookalike identifiers are classified as potential OCR extraction errors", () => {
  const report = buildConsistencyReport([
    {
      _id: DOC_A_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "Passport Copy",
      docType: "Passport",
      status: "active",
      confirmed: true,
      identityGroup: { id: "self", label: "Self", relation: "self", status: "assigned" },
      extractedFields: {
        dateOfBirth: "1995-04-08",
        mobileNumber: "+91 9876543210",
        documentNumber: "Z4819204",
      },
    },
    {
      _id: DOC_B_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "Passport Scan 2",
      docType: "Passport",
      status: "active",
      confirmed: false,
      identityGroup: { id: "self", label: "Self", relation: "self", status: "assigned" },
      extractedFields: {
        dateOfBirth: "1995-08-04", // DD/MM swap
        mobileNumber: "+91 9876543219", // 1-digit OCR diff
        documentNumber: "Z4B192O4", // 8->B, 0->O OCR lookalikes
      },
    },
  ]);

  for (const fieldKey of ["dateOfBirth", "mobileNumber", "passportNumber"]) {
    const mismatch = report.mismatches.find((m) => m.fieldKey === fieldKey);
    assert.ok(mismatch, `Expected mismatch for ${fieldKey}`);
    assert.equal(mismatch.differenceKind, "possible_ocr_error");
    assert.equal(mismatch.possibleOcrError, true);
  }
});

test("Consistency API persists resolutions, prevents stale repeats, preserves original OCR data, reopens on change/reupload, and enforces security", async (t) => {
  const user = {
    _id: USER_ID,
    name: "Aarav Sharma",
    email: "aarav@example.com",
    tokenVersion: 0,
  };
  const docsStore = [
    {
      _id: DOC_A_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "Aadhaar Card",
      docType: "Aadhaar Card",
      status: "active",
      confirmed: true,
      identityGroup: { id: "self", label: "Self (Account Owner)", relation: "self", status: "assigned" },
      extractedFields: {
        fullName: "Aarav Sharma",
        dateOfBirth: "1995-04-12",
        address: "14 Park Street, Kolkata 700016",
      },
      originalOcrFields: {
        fullName: "Aarav Sharma",
        dateOfBirth: "1995-04-12",
        address: "14 Park Street, Kolkata 700016",
      },
      fieldCorrections: [],
    },
    {
      _id: DOC_B_ID,
      userId: USER_ID,
      folderId: OPEN_FOLDER_ID,
      title: "PAN Card",
      docType: "PAN Card",
      status: "active",
      confirmed: false,
      identityGroup: { id: "self", label: "Self (Account Owner)", relation: "self", status: "assigned" },
      extractedFields: {
        fullName: "Aaraav Sharna", // OCR typo
        dateOfBirth: "1995-04-12",
        address: "88 Salt Lake, Kolkata 700091",
      },
      originalOcrFields: {
        fullName: "Aaraav Sharna",
        dateOfBirth: "1995-04-12",
        address: "88 Salt Lake, Kolkata 700091",
      },
      fieldCorrections: [],
    },
    {
      _id: DOC_LOCKED_ID,
      userId: USER_ID,
      folderId: LOCKED_FOLDER_ID,
      title: "Locked Secret Passport",
      docType: "Passport",
      status: "active",
      confirmed: true,
      identityGroup: { id: "self", label: "Self (Account Owner)", relation: "self", status: "assigned" },
      extractedFields: { fullName: "Different Locked Name" },
    },
  ];
  const resolutionsStore = [];
  const people = new Map();
  t.mock.method(PersonIdentity, 'findOneAndUpdate', (filter, update) => ({ lean: async () => {
    if (!people.has(filter.key)) people.set(filter.key, { ...update.$setOnInsert, _id: `507f1f77bcf86cd79943${String(1000 + people.size)}` });
    return people.get(filter.key);
  } }));
  t.mock.method(PersonIdentity, 'find', () => ({ select() { return this; }, sort() { return this; }, lean: async () => [...people.values()] }));
  t.mock.method(Document, 'updateOne', async (filter, update) => {
    const doc = docsStore.find(d => String(d._id) === String(filter._id));
    if (!doc) return { modifiedCount: 0 };
    doc.identityGroup = update.$set.identityGroup;
    return { modifiedCount: 1 };
  });
  t.mock.method(ConsistencyResolution, 'updateMany', async () => ({}));
  const issueStore = new Map();
  t.mock.method(ConsistencyIssue, 'bulkWrite', async operations => {
    for (const { updateOne } of operations) {
      issueStore.set(updateOne.filter.pairKey, { ...updateOne.filter, ...structuredClone(updateOne.update.$set) });
    }
  });
  t.mock.method(ConsistencyIssue, 'updateMany', async () => ({}));
  t.mock.method(ConsistencyIssue, 'find', query => ({ lean: async () =>
    [...issueStore.values()].filter(i => query.pairKey.$in.includes(i.pairKey)) }));

  const originalUserFindById = User.findById;
  const originalDocFind = Document.find;
  const originalDocFindOne = Document.findOne;
  const originalFolderFind = Folder.find;
  const originalResFind = ConsistencyResolution.find;
  const originalResFindOne = ConsistencyResolution.findOne;
  const originalResCreate = ConsistencyResolution.create;
  const originalResUpdateOne = ConsistencyResolution.updateOne;

  const wrapSaveableDoc = (record) => {
    if (!record) return null;
    record.markModified = () => {};
    record.save = async () => record;
    return record;
  };
  const wrapSaveableResolution = (record) => {
    if (!record) return null;
    record.save = async () => record;
    return record;
  };

  User.findById = async (id) => String(id) === USER_ID ? user : null;
  Folder.find = (query) => {
    const all = [
      { _id: OPEN_FOLDER_ID, userId: USER_ID, name: "Personal", isProtected: false },
      { _id: LOCKED_FOLDER_ID, userId: USER_ID, name: "Private", isProtected: true },
    ];
    const filtered = all.filter((f) =>
      query?.isProtected !== undefined ? Boolean(f.isProtected) === Boolean(query.isProtected) : true
    );
    return {
      select() { return this; },
      lean: async () => filtered,
    };
  };
  Document.find = (query) => {
    const matching = docsStore.filter((d) => {
      if (query?.userId && String(d.userId) !== String(query.userId)) return false;
      if (query?.status && d.status !== query.status) return false;
      if (query?._id?.$in && !query._id.$in.some((id) => String(id) === String(d._id))) return false;
      return true;
    });
    return {
      select() { return this; },
      sort() { return this; },
      lean: async () => matching.map((d) => {
        const { save: _save, markModified: _markModified, ...persisted } = d;
        return structuredClone(persisted);
      }),
    };
  };
  Document.findOne = async (query) => {
    const found = docsStore.find(
      (d) =>
        String(d._id) === String(query._id) &&
        String(d.userId) === String(query.userId) &&
        (!query.status || d.status === query.status)
    );
    return wrapSaveableDoc(found);
  };
  ConsistencyResolution.find = (query) => ({
    lean: async () =>
      resolutionsStore
        .filter((r) => String(r.userId) === String(query.userId))
        .map((r) => {
          const { save: _save, ...persisted } = r;
          return structuredClone(persisted);
        }),
  });
  ConsistencyResolution.findOne = async (query) => {
    const found = resolutionsStore.find((r) => {
      if (query._id && String(r._id) !== String(query._id)) return false;
      if (query.pairKey && r.pairKey !== query.pairKey) return false;
      return String(r.userId) === String(query.userId);
    });
    return wrapSaveableResolution(found);
  };
  ConsistencyResolution.create = async (payload) => {
    const created = wrapSaveableResolution({
      ...structuredClone(payload),
      _id: `507f1f77bcf86cd799439${900 + resolutionsStore.length}`,
    });
    resolutionsStore.push(created);
    return created;
  };
  ConsistencyResolution.updateOne = async (filter, update) => {
    const target = resolutionsStore.find(
      (r) => String(r._id) === String(filter._id) && String(r.userId) === String(filter.userId)
    );
    if (target) {
      if (update.$set) Object.assign(target, update.$set);
      if (update.$push?.history) target.history.push(update.$push.history);
    }
    return { modifiedCount: target ? 1 : 0 };
  };

  const app = express();
  app.use(express.json());
  app.use("/api/consistency", consistencyRoutes);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });

  t.after(async () => {
    User.findById = originalUserFindById;
    Document.find = originalDocFind;
    Document.findOne = originalDocFindOne;
    Folder.find = originalFolderFind;
    ConsistencyResolution.find = originalResFind;
    ConsistencyResolution.findOne = originalResFindOne;
    ConsistencyResolution.create = originalResCreate;
    ConsistencyResolution.updateOne = originalResUpdateOne;
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  const base = `http://127.0.0.1:${server.address().port}/api/consistency`;
  const headers = {
    Authorization: `Bearer ${signToken(user)}`,
    "Content-Type": "application/json",
  };
  const otherUserHeaders = {
    Authorization: `Bearer ${signToken({ _id: OTHER_USER_ID, email: "other@example.com", tokenVersion: 0 })}`,
    "Content-Type": "application/json",
  };

  // 1. Initial GET /api/consistency excludes locked folder doc & shows pending mismatches
  const initialRes = await fetch(base, { headers });
  assert.equal(initialRes.status, 200);
  const initialData = await initialRes.json();
  assert.equal(initialData.lockedFolderCount, 1);
  assert.equal(initialData.summary.totalDocumentsAnalysed, 2);
  assert.equal(initialData.summary.pendingReviews, 2); // fullName + address
  assert.equal([...issueStore.values()].filter(i => i.kind === 'mismatch').length, 2);
  const initialIssueCount = issueStore.size;
  await fetch(base, { headers });
  assert.equal(issueStore.size, initialIssueCount, 'reanalysis must not duplicate issues');

  // Security: Locked folder access blocked with 403 FOLDER_LOCKED
  const lockedIdentityRes = await fetch(`${base}/documents/${DOC_LOCKED_ID}/identity`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ relation: "father" }),
  });
  assert.equal(lockedIdentityRes.status, 403, await lockedIdentityRes.clone().text());
  assert.equal((await lockedIdentityRes.json()).code, "FOLDER_LOCKED");

  // Security: Another user cannot access or mutate owner's documents
  const crossUserRes = await fetch(`${base}/documents/${DOC_A_ID}/identity`, {
    method: "PATCH",
    headers: otherUserHeaders,
    body: JSON.stringify({ relation: "father" }),
  });
  assert.equal(crossUserRes.status, 401);

  // 2. Resolve address mismatch ("same_person_old_or_updated") -> persists & updates counts
  const resolveAddrRes = await fetch(`${base}/resolutions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      documentIds: [DOC_A_ID, DOC_B_ID],
      fieldKey: "address",
      fieldLabel: "Address",
      resolutionType: "same_person_old_or_updated",
      notes: "Moved from Park Street to Salt Lake in 2025",
    }),
  });
  assert.equal(resolveAddrRes.status, 200);
  const afterAddr = await resolveAddrRes.json();
  assert.equal(afterAddr.summary.resolvedMismatches, 1);
  assert.equal(afterAddr.summary.pendingReviews, 1);
  const resolvedAddrEntry = afterAddr.mismatches.find((m) => m.fieldKey === "address");
  assert.equal(resolvedAddrEntry.reviewStatus, "resolved");
  assert.equal(resolvedAddrEntry.resolution.history.length, 1);

  // Repeated GET does NOT resurface resolved mismatch as pending_review
  const secondGet = await (await fetch(base, { headers })).json();
  assert.equal(secondGet.summary.pendingReviews, 1);
  assert.equal(secondGet.summary.resolvedMismatches, 1);

  // 3. Reopen address mismatch and verify audit trail
  const reopenRes = await fetch(
    `${base}/resolutions/${resolvedAddrEntry.resolution.id}/reopen`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ notes: "Need to double check rental proof" }),
    }
  );
  assert.equal(reopenRes.status, 200);
  const afterReopen = await reopenRes.json();
  const reopenedAddr = afterReopen.mismatches.find((m) => m.fieldKey === "address");
  assert.equal(reopenedAddr.reviewStatus, "reopened");
  assert.equal(reopenedAddr.resolution.history.length, 2);
  assert.equal(afterReopen.summary.pendingReviews, 2);

  // Resolve address again so we can test auto-reopen on reupload
  await fetch(`${base}/resolutions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      documentIds: [DOC_A_ID, DOC_B_ID],
      fieldKey: "address",
      fieldLabel: "Address",
      resolutionType: "same_person_old_or_updated",
    }),
  });

  // 4. Explicit OCR correction on DOC_B_ID fullName preserves originalOcrFields & logs audit
  const ocrFixRes = await fetch(`${base}/documents/${DOC_B_ID}/correct-ocr`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      fieldKey: "fullName",
      correctedValue: "Aarav Sharma",
      reason: "Scan misread v as a and m as rn",
    }),
  });
  assert.equal(ocrFixRes.status, 200);
  const afterOcrFix = await ocrFixRes.json();
  assert.equal(afterOcrFix.document.extractedFields.fullName, "Aarav Sharma");
  // Original OCR value MUST remain untouched!
  assert.equal(afterOcrFix.document.originalOcrFields.fullName, "Aaraav Sharna");
  assert.equal(afterOcrFix.document.fieldCorrections.length, 1);
  // fullName now matches across both docs -> moves into consistentFields!
  assert.ok(afterOcrFix.consistentFields.some((cf) => cf.fieldKey === "fullName"));

  // 5. Re-upload DOC_B_ID with a brand-new address -> previously resolved address mismatch reopens automatically!
  const reuploadRes = await fetch(`${base}/documents/${DOC_B_ID}/reupload`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      address: "99 MG Road, Bengaluru 560001",
    }),
  });
  assert.equal(reuploadRes.status, 200);
  const afterReupload = await reuploadRes.json();
  const reuploadedAddr = afterReupload.mismatches.find((m) => m.fieldKey === "address");
  assert.equal(reuploadedAddr.reviewStatus, "pending_review");
  assert.equal(reuploadedAddr.staleResolution, true);
  assert.equal(afterReupload.summary.pendingReviews, 1);
});
