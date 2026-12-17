import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { signToken } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { FamilyGroup } from "../models/FamilyGroup.js";
import { FamilyDocumentShare } from "../models/FamilyDocumentShare.js";
import { PlanCatalog } from "../models/PlanCatalog.js";
import familyRoutes from "../routes/family.js";

function query(value) {
  const q = {
    select() { return q; }, populate() { return q; }, sort() { return q; }, limit() { return q; },
    lean() { return Promise.resolve(typeof value === "function" ? value() : value); },
    then(resolve, reject) { return Promise.resolve(typeof value === "function" ? value() : value).then(resolve, reject); },
  };
  return q;
}

test("Family API enforces Premium, acceptance, selected access, and immediate revocation", async () => {
  const original = new Map();
  const patch = (model, key, fn) => {
    if (!original.has(model)) original.set(model, new Map());
    if (!original.get(model).has(key)) original.get(model).set(key, model[key]);
    model[key] = fn;
  };

  const owner = { _id: new mongoose.Types.ObjectId(), name: "Owner", email: "owner@example.test", emailVerified: true, status: "active", planId: "premium", planExpiresAt: new Date(Date.now() + 86400000), tokenVersion: 0 };
  const member = { _id: new mongoose.Types.ObjectId(), name: "Member", email: "member@example.test", emailVerified: true, status: "active", planId: "free", tokenVersion: 0 };
  const stranger = { _id: new mongoose.Types.ObjectId(), name: "Stranger", email: "stranger@example.test", emailVerified: true, status: "active", planId: "free", tokenVersion: 0 };
  const freeUser = { ...stranger, _id: new mongoose.Types.ObjectId(), email: "free@example.test" };
  const users = [owner, member, stranger, freeUser];
  let group = null;
  let documentDeleted = false;
  let folderDeleted = false;
  const folder = { _id: new mongoose.Types.ObjectId(), userId: owner._id, familyGroupId: null, name: "Shared papers", isProtected: false, sharedWithUserIds: [] };
  const document = { _id: new mongoose.Types.ObjectId(), userId: owner._id, folderId: folder._id, title: "Insurance", fileUrl: "https://cdn.example.test/insurance.pdf", status: "active", expiryDate: "2027-01-01", extractedFields: { policyNumber: "POL-1" } };
  const shares = [];
  const originalFetch = globalThis.fetch;
  const originalResendKey = process.env.RESEND_API_KEY;
  const originalResendFrom = process.env.RESEND_FROM_EMAIL;
  const saveGroup = (data) => {
    data.save = async () => data;
    return data;
  };

  patch(User, "findById", (id) => users.find((user) => String(user._id) === String(id)) || null);
  patch(User, "updateOne", async (where, update) => { const user = users.find((item) => String(item._id) === String(where._id)); if (user) Object.assign(user, update.$set || {}); return { modifiedCount: user ? 1 : 0 }; });
  patch(User, "findOne", (where) => query(() => users.find((user) => user.email === where.email && user.emailVerified === where.emailVerified && user.status === where.status) || null));
  patch(User, "find", (where) => query(() => users.filter((user) => (where._id?.$in || []).map(String).includes(String(user._id)))));
  patch(PlanCatalog, "findOne", () => query(null));
  patch(FamilyGroup, "findOne", (where) => query(() => {
    if (where.ownerId) return group && String(group.ownerId) === String(where.ownerId) ? group : null;
    return group && group.members.some((entry) => String(entry.userId) === String(where.members?.$elemMatch?.userId) && entry.status === where.members.$elemMatch.status) ? group : null;
  }));
  patch(FamilyGroup, "findById", (id) => query(() => group && String(group._id) === String(id) ? group : null));
  patch(FamilyGroup, "create", async (data) => {
    group = saveGroup({ _id: new mongoose.Types.ObjectId(), ...data });
    folder.familyGroupId = group._id;
    return group;
  });
  patch(FamilyGroup, "find", () => query(group ? [group] : []));
  patch(Folder, "find", (where) => query(() => {
    if (where.familyGroupId) {
      const permitted = folder.familyGroupId && String(folder.familyGroupId) === String(where.familyGroupId) &&
        (where.sharedWithUserIds ? folder.sharedWithUserIds.map(String).includes(String(where.sharedWithUserIds)) : true) &&
        (where.isProtected?.$ne === true ? !folder.isProtected : true);
      return permitted ? [folder] : [];
    }
    if (where._id?.$in) return where._id.$in.map(String).includes(String(folder._id)) && !folder.isProtected ? [{ _id: folder._id }] : [];
    return [];
  }));
  patch(Folder, "findOne", (where) => query(() => String(where._id) === String(folder._id) && (!where.isProtected || folder.isProtected) ? folder : null));
  patch(Document, "find", (where) => query(() => {
    if (documentDeleted) return [];
    if (where.folderId?.$in) return where.folderId.$in.map(String).includes(String(document.folderId)) && (!where.status || document.status === where.status) ? [document] : [];
    if (where.folderId) return String(where.folderId) === String(document.folderId) && String(where.userId) === String(document.userId) ? [document] : [];
    if (where._id?.$in) return where._id.$in.map(String).includes(String(document._id)) && document.status === where.status ? [document] : [];
    return [];
  }));
  patch(Document, "deleteMany", async (where) => { if (String(where.folderId) === String(document.folderId)) documentDeleted = true; return { deletedCount: documentDeleted ? 1 : 0 }; });
  patch(Folder, "deleteOne", async (where) => { if (String(where._id) === String(folder._id)) folderDeleted = true; return { deletedCount: folderDeleted ? 1 : 0 }; });
  patch(Document, "findOne", (where) => query(() => String(where._id) === String(document._id) && String(where.userId) === String(owner._id) ? document : null));
  patch(FamilyDocumentShare, "find", (where) => query(() => shares.filter((share) => String(share.familyGroupId) === String(where.familyGroupId))));
  patch(FamilyDocumentShare, "findOneAndUpdate", async (where, update) => {
    const share = { ...update };
    shares.push(share);
    return share;
  });
  patch(FamilyDocumentShare, "deleteOne", async (where) => {
    const before = shares.length;
    const remaining = shares.filter((share) => !(String(share.documentId) === String(where.documentId) && String(share.familyGroupId) === String(where.familyGroupId) && String(share.ownerId) === String(where.ownerId)));
    shares.splice(0, shares.length, ...remaining);
    return { deletedCount: before - shares.length };
  });
  patch(FamilyDocumentShare, "deleteMany", async (where) => {
    const before = shares.length;
    const ids = new Set((where.documentId?.$in || []).map(String));
    const remaining = shares.filter((share) => !(String(share.familyGroupId) === String(where.familyGroupId) && ids.has(String(share.documentId))));
    shares.splice(0, shares.length, ...remaining);
    return { deletedCount: before - shares.length };
  });

  const call = (path, user, { method = "GET", body } = {}) => new Promise((resolve, reject) => {
    const req = { method, url: path, originalUrl: path, baseUrl: "", headers: { authorization: `Bearer ${signToken(user)}` }, body, params: {}, query: {}, app: {} };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data }); return this; },
      end() { resolve({ status: this.statusCode, data: {} }); },
    };
    familyRoutes.handle(req, res, (error) => error ? reject(error) : resolve({ status: res.statusCode, data: {} }));
  });

  try {
    process.env.RESEND_API_KEY = "test-resend-key";
    process.env.RESEND_FROM_EMAIL = "MngWell <test@example.test>";
    globalThis.fetch = async (_url, options) => {
      const payload = JSON.parse(options.body);
      assert.deepEqual(payload.to, [member.email]);
      assert.match(payload.subject, /Choudhary family|Owner/);
      assert.match(payload.html, /Choudhary family/);
      return { ok: true, json: async () => ({ id: "test-email-id" }) };
    };
    const created = await call("/groups", owner, { method: "POST", body: { name: "Choudhary family" } });
    assert.equal(created.status, 201, "Premium owner can create group");
    const freeDenied = await call("/groups", freeUser, { method: "POST", body: { name: "No access" } });
    assert.equal(freeDenied.status, 403, "Free account cannot create a group through the API");

    const invited = await call(`/groups/${group._id}/invitations`, owner, { method: "POST", body: { email: member.email } });
    assert.equal(invited.status, 201, "Owner can invite a verified account");
    assert.equal(invited.data.emailSent, true, "Configured email delivery sends the invitation notice");
    const resent = await call(`/groups/${group._id}/invitations`, owner, { method: "POST", body: { email: member.email } });
    assert.equal(resent.status, 201, "Owner can resend an existing pending invitation");
    assert.equal(resent.data.resent, true);
    assert.equal(resent.data.emailSent, true);
    const pendingInvite = await call("/", member);
    assert.equal(pendingInvite.status, 200);
    assert.equal(pendingInvite.data.groups.length, 1, "Invited free-plan account can see its pending invitation in Family Group");
    assert.equal(pendingInvite.data.groups[0].invitation.groupName, "Choudhary family");
    const beforeAccept = await call(`/invitations/${group._id}/respond`, member, { method: "POST", body: { accepted: true } });
    assert.equal(beforeAccept.status, 200, "The invited account can accept its invitation");
    assert.equal(group.members.find((item) => String(item.userId) === String(member._id)).status, "accepted");
    const joinedGroups = await call("/", member);
    assert.equal(joinedGroups.status, 200);
    assert.equal(joinedGroups.data.groups[0].invitation, null, "Accepted invitation is replaced with joined family group membership");

    const duplicateOwnerIdentity = new mongoose.Types.ObjectId();
    group.members.push({ userId: duplicateOwnerIdentity, email: owner.email, role: "member", status: "accepted" });
    const selfShare = await call(`/groups/${group._id}/documents/${document._id}/share`, owner, { method: "POST", body: { memberIds: [String(duplicateOwnerIdentity)] } });
    assert.equal(selfShare.status, 400, "An account cannot grant access to another accepted membership with its own email");
    group.members.pop();

    const shareExisting = await call(`/groups/${group._id}/documents/${document._id}/share`, owner, { method: "POST", body: { memberIds: [String(member._id)] } });
    assert.equal(shareExisting.status, 200, "Owner can selectively share an existing personal document without moving it");
    folder.sharedWithUserIds = [];
    const strangerDenied = await call(`/groups/${group._id}/documents`, stranger);
    assert.equal(strangerDenied.status, 404, "Non-member cannot inspect another group by id");
    const memberRead = await call(`/groups/${group._id}/documents`, member);
    assert.equal(memberRead.status, 200);
    assert.equal(memberRead.data.documents.length, 1, "Selected member sees the explicitly shared existing document");
    assert.equal(memberRead.data.documents[0].fileUrl, null, "The shared response does not disclose the public storage URL");

    const revoked = await call(`/groups/${group._id}/documents/${document._id}/share`, owner, { method: "DELETE" });
    assert.equal(revoked.status, 200);

    const revokedRead = await call(`/groups/${group._id}/documents`, member);
    assert.equal(revokedRead.status, 200);
    assert.equal(revokedRead.data.documents.length, 0, "Removing the grant immediately removes API visibility");

    folder.sharedWithUserIds = [member._id];
    const folderShare = await call(`/groups/${group._id}/documents`, member);
    assert.equal(folderShare.data.documents.length, 1, "Accepted member can view a document in a specifically shared family folder");
    folder.isProtected = true;
    const protectedRead = await call(`/groups/${group._id}/documents`, member);
    assert.equal(protectedRead.data.documents.length, 0, "Adding folder protection suspends family reads");
    folder.isProtected = false;
    folder.sharedWithUserIds = [];

    await call(`/groups/${group._id}/documents/${document._id}/share`, owner, { method: "POST", body: { memberIds: [String(member._id)] } });
    const folderDelete = await call(`/groups/${group._id}/folders/${folder._id}`, owner, { method: "DELETE" });
    assert.equal(folderDelete.status, 200, "Premium owner can delete a family folder");
    assert.equal(folderDelete.data.deletedDocuments, 1);
    assert.equal(documentDeleted, true, "Deleting the family folder removes its stored documents");
    assert.equal(folderDeleted, true, "The family folder record is removed");
    assert.equal(shares.length, 0, "Folder deletion also removes grants to documents stored in that folder");

    owner.planExpiresAt = new Date(Date.now() - 1000);
    const expiredOwnerWrite = await call(`/groups/${group._id}`, owner, { method: "PATCH", body: { name: "Changed after expiry" } });
    assert.equal(expiredOwnerWrite.status, 403, "Expired Premium owner is read-only for group management");
    assert.ok(group, "Subscription expiry preserves group data");
  } finally {
    for (const [model, methods] of original) for (const [key, value] of methods) model[key] = value;
    globalThis.fetch = originalFetch;
    if (originalResendKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = originalResendKey;
    if (originalResendFrom === undefined) delete process.env.RESEND_FROM_EMAIL; else process.env.RESEND_FROM_EMAIL = originalResendFrom;
  }
});
