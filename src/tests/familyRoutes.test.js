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
  const memberFolder = { _id: new mongoose.Types.ObjectId(), userId: member._id, familyGroupId: null, name: "My papers", isProtected: false, sharedWithUserIds: [] };
  const memberDocument = { _id: new mongoose.Types.ObjectId(), userId: member._id, folderId: memberFolder._id, title: "Member passport", fileUrl: "https://cdn.example.test/passport.pdf", status: "active", expiryDate: "2028-02-01", extractedFields: {} };
  const documents = [document, memberDocument];
  const folders = [folder, memberFolder];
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
  patch(FamilyGroup, "deleteOne", async (where) => {
    const deletedCount = group && String(group._id) === String(where._id) ? 1 : 0;
    if (deletedCount) group = null;
    return { deletedCount };
  });
  patch(Folder, "find", (where) => query(() => {
    if (where.familyGroupId) {
      const permitted = folder.familyGroupId && String(folder.familyGroupId) === String(where.familyGroupId) &&
        (where.sharedWithUserIds ? folder.sharedWithUserIds.map(String).includes(String(where.sharedWithUserIds)) : true) &&
        (where.isProtected?.$ne === true ? !folder.isProtected : true);
      return permitted ? [folder] : [];
    }
    if (where._id?.$in) return folders.filter((item) => where._id.$in.map(String).includes(String(item._id)) && !item.isProtected).map(({ _id }) => ({ _id }));
    return [];
  }));
  patch(Folder, "findOne", (where) => query(() => folders.find((item) => String(where._id) === String(item._id) && (!where.userId || String(where.userId) === String(item.userId)) && (!where.isProtected || item.isProtected)) || null));
  patch(Document, "find", (where) => query(() => {
    if (documentDeleted) return [];
    if (where.folderId?.$in) return documents.filter((item) => where.folderId.$in.map(String).includes(String(item.folderId)) && (!where.status || item.status === where.status));
    if (where.folderId) return documents.filter((item) => String(where.folderId) === String(item.folderId) && String(where.userId) === String(item.userId));
    if (where._id?.$in) return documents.filter((item) => where._id.$in.map(String).includes(String(item._id)) && item.status === where.status);
    return [];
  }));
  patch(Document, "deleteMany", async (where) => { if (String(where.folderId) === String(document.folderId)) documentDeleted = true; return { deletedCount: documentDeleted ? 1 : 0 }; });
  patch(Folder, "deleteOne", async (where) => { if (String(where._id) === String(folder._id)) folderDeleted = true; return { deletedCount: folderDeleted ? 1 : 0 }; });
  patch(Folder, "deleteMany", async (where) => { if (String(where.familyGroupId) === String(group?._id)) folderDeleted = true; return { deletedCount: folderDeleted ? 1 : 0 }; });
  patch(Folder, "updateMany", async () => ({ modifiedCount: 0 }));
  patch(Document, "findOne", (where) => query(() => documents.find((item) => String(where._id) === String(item._id) && String(where.userId) === String(item.userId) && (!where.status || item.status === where.status)) || null));
  patch(FamilyDocumentShare, "find", (where) => query(() => shares.filter((share) => String(share.familyGroupId) === String(where.familyGroupId))));
  patch(FamilyDocumentShare, "findOneAndUpdate", async (where, update) => {
    let share = shares.find((item) => String(item.documentId) === String(where.documentId) && String(item.familyGroupId) === String(where.familyGroupId));
    const inserted = !share;
    if (!share) {
      share = { documentId: where.documentId, familyGroupId: where.familyGroupId, sharedWithUserIds: [] };
      shares.push(share);
    }
    if (inserted && update.$setOnInsert) Object.assign(share, update.$setOnInsert);
    if (update.$set) Object.assign(share, update.$set);
    const additions = update.$addToSet?.sharedWithUserIds;
    if (additions) {
      const values = Array.isArray(additions.$each) ? additions.$each : [additions];
      for (const value of values) {
        if (!share.sharedWithUserIds.some((existing) => String(existing) === String(value))) share.sharedWithUserIds.push(value);
      }
    }
    return share;
  });
  patch(FamilyDocumentShare, "deleteOne", async (where) => {
    const before = shares.length;
    const remaining = shares.filter((share) => {
      const ownerMatches = where.ownerId
        ? String(share.ownerId) === String(where.ownerId)
        : where.$or?.some((condition) => condition.ownerId
          ? String(share.ownerId) === String(condition.ownerId)
          : share.sharedWithUserIds.map(String).includes(String(condition.sharedWithUserIds)));
      return !(String(share.documentId) === String(where.documentId) && String(share.familyGroupId) === String(where.familyGroupId) && ownerMatches);
    });
    shares.splice(0, shares.length, ...remaining);
    return { deletedCount: before - shares.length };
  });
  patch(FamilyDocumentShare, "deleteMany", async (where) => {
    const before = shares.length;
    const ids = new Set((where.documentId?.$in || []).map(String));
    const remaining = shares.filter((share) => !(String(share.familyGroupId) === String(where.familyGroupId) && (where.ownerId
      ? String(share.ownerId) === String(where.ownerId)
      : where.documentId?.$in
        ? ids.has(String(share.documentId))
        : true)));
    shares.splice(0, shares.length, ...remaining);
    return { deletedCount: before - shares.length };
  });
  patch(FamilyDocumentShare, "updateMany", async (where, update) => {
    let modifiedCount = 0;
    for (const share of shares) {
      if (String(share.familyGroupId) !== String(where.familyGroupId)) continue;
      const before = share.sharedWithUserIds.length;
      share.sharedWithUserIds = share.sharedWithUserIds.filter((id) => String(id) !== String(update.$pull.sharedWithUserIds));
      if (share.sharedWithUserIds.length !== before) modifiedCount += 1;
    }
    return { modifiedCount };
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

    const shareWithOwner = await call(`/groups/${group._id}/documents/${memberDocument._id}/share`, member, { method: "POST", body: { shareWithOwner: true } });
    assert.equal(shareWithOwner.status, 200, "An accepted member can share their own paper with the group owner");
    assert.equal(shareWithOwner.data.sharedWithOwner, true);
    const ownerReadsMemberPaper = await call(`/groups/${group._id}/documents`, owner);
    assert.equal(ownerReadsMemberPaper.status, 200);
    assert.ok(ownerReadsMemberPaper.data.documents.some((item) => item.title === "Member passport"), "The group owner can see the member's explicitly shared paper");
    const memberSeesOutgoingShare = await call(`/groups/${group._id}/documents`, member);
    assert.ok(memberSeesOutgoingShare.data.documents.some((item) => item.title === "Member passport" && item.canRevokeShare), "The member can see and revoke their outgoing share");
    const memberRevokesShare = await call(`/groups/${group._id}/documents/${memberDocument._id}/share`, member, { method: "DELETE" });
    assert.equal(memberRevokesShare.status, 200, "A member can revoke their own share");
    const ownerNoLongerReadsPaper = await call(`/groups/${group._id}/documents`, owner);
    assert.ok(!ownerNoLongerReadsPaper.data.documents.some((item) => item.title === "Member passport"), "Revoking a member share removes owner visibility");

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
    memberFolder.isProtected = true;
    const protectedShare = await call(`/groups/${group._id}/documents/${memberDocument._id}/share`, member, { method: "POST", body: { shareWithOwner: true } });
    assert.equal(protectedShare.status, 403, "Documents in password-protected folders cannot be shared");
    memberFolder.isProtected = false;
    folder.isProtected = false;
    folder.sharedWithUserIds = [];

    await call(`/groups/${group._id}/documents/${document._id}/share`, owner, { method: "POST", body: { memberIds: [String(member._id)] } });
    const folderDelete = await call(`/groups/${group._id}/folders/${folder._id}`, owner, { method: "DELETE" });
    assert.equal(folderDelete.status, 200, "Premium owner can delete a family folder");
    assert.equal(folderDelete.data.deletedDocuments, 1);
    assert.equal(documentDeleted, true, "Deleting the family folder removes its stored documents");
    assert.equal(folderDeleted, true, "The family folder record is removed");
    assert.equal(shares.length, 0, "Folder deletion also removes grants to documents stored in that folder");

    await call(`/groups/${group._id}/documents/${memberDocument._id}/share`, member, { method: "POST", body: { shareWithOwner: true } });
    const removeMember = await call(`/groups/${group._id}/members/${member._id}`, owner, { method: "DELETE" });
    assert.equal(removeMember.status, 200);
    const ownerAfterRemoval = await call(`/groups/${group._id}/documents`, owner);
    assert.ok(!ownerAfterRemoval.data.documents.some((item) => item.title === "Member passport"), "Removing a member revokes papers they shared with the owner");

    owner.planExpiresAt = new Date(Date.now() - 1000);
    const expiredOwnerWrite = await call(`/groups/${group._id}`, owner, { method: "PATCH", body: { name: "Changed after expiry" } });
    assert.equal(expiredOwnerWrite.status, 403, "Expired Premium owner is read-only for group management");
    assert.ok(group, "Subscription expiry preserves group data");

    owner.planId = "premium";
    owner.planExpiresAt = new Date(Date.now() + 86400000);
    const deleteGroup = await call(`/groups/${group._id}`, owner, { method: "DELETE" });
    assert.equal(deleteGroup.status, 200, "Premium owner can delete the family group");
    assert.equal(deleteGroup.data.deleted, true);
    assert.equal(group, null, "Group record is removed");
    assert.ok(documents.some((item) => item._id === memberDocument._id), "Group deletion preserves personal documents in member accounts");
  } finally {
    for (const [model, methods] of original) for (const [key, value] of methods) model[key] = value;
    globalThis.fetch = originalFetch;
    if (originalResendKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = originalResendKey;
    if (originalResendFrom === undefined) delete process.env.RESEND_FROM_EMAIL; else process.env.RESEND_FROM_EMAIL = originalResendFrom;
  }
});
