import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  hasAcceptedFamilyMembership,
  hasExplicitFamilyAccess,
  isFamilyGroupOwner,
  serializeSharedDocument,
} from "../services/familyAccess.js";

const ownerId = new mongoose.Types.ObjectId();
const memberId = new mongoose.Types.ObjectId();
const otherId = new mongoose.Types.ObjectId();
const group = {
  _id: new mongoose.Types.ObjectId(),
  ownerId,
  members: [
    { userId: ownerId, role: "owner", status: "accepted" },
    { userId: memberId, role: "member", status: "accepted" },
    { userId: otherId, role: "member", status: "invited" },
  ],
};

test("family membership requires an accepted invitation", () => {
  assert.equal(hasAcceptedFamilyMembership(group, memberId), true);
  assert.equal(hasAcceptedFamilyMembership(group, otherId), false);
  assert.equal(hasAcceptedFamilyMembership(group, new mongoose.Types.ObjectId()), false);
});

test("an accepted owner role keeps owner access if the group owner reference is stale", () => {
  const legacyGroup = { ...group, ownerId: otherId };
  assert.equal(isFamilyGroupOwner(legacyGroup, ownerId), true);
  assert.equal(hasExplicitFamilyAccess({ group: legacyGroup, userId: ownerId }), true);
});

test("a verified owner email restores owner access when legacy user IDs differ", () => {
  const legacyGroup = {
    ...group,
    ownerId: otherId,
    members: [{
      userId: ownerId,
      email: "owner@example.test",
      role: "owner",
      status: "accepted",
    }],
  };
  const currentUser = {
    _id: new mongoose.Types.ObjectId(),
    email: "Owner@Example.Test",
    emailVerified: true,
  };

  assert.equal(isFamilyGroupOwner(legacyGroup, currentUser), true);
  assert.equal(hasAcceptedFamilyMembership(legacyGroup, currentUser), true);
  assert.equal(hasExplicitFamilyAccess({ group: legacyGroup, user: currentUser }), true);
});

test("a populated owner record restores owner access by verified email", () => {
  const populatedGroup = { ...group, ownerId: { _id: otherId, email: "Owner@Example.Test" }, members: [] };
  const currentUser = {
    _id: new mongoose.Types.ObjectId(),
    email: "owner@example.test",
    emailVerified: true,
  };

  assert.equal(isFamilyGroupOwner(populatedGroup, currentUser), true);
});

test("joining a family group alone does not grant access to any item", () => {
  assert.equal(hasExplicitFamilyAccess({ group, userId: memberId }), false);
  assert.equal(hasExplicitFamilyAccess({ group, userId: otherId, memberIds: [otherId] }), false);
});

test("only explicitly selected accepted members can read a shared item", () => {
  assert.equal(hasExplicitFamilyAccess({ group, userId: memberId, memberIds: [memberId] }), true);
  assert.equal(hasExplicitFamilyAccess({ group, userId: otherId, memberIds: [otherId] }), false);
  assert.equal(hasExplicitFamilyAccess({ group, userId: new mongoose.Types.ObjectId(), memberIds: [memberId] }), false);
});

test("folder password protection blocks family reads despite an explicit grant", () => {
  assert.equal(hasExplicitFamilyAccess({ group, userId: memberId, memberIds: [memberId], folder: { isProtected: true } }), false);
  assert.equal(hasExplicitFamilyAccess({ group, userId: memberId, memberIds: [memberId], folder: { isProtected: false } }), true);
});

test("a shared family response strips public file URLs and Cloudinary identifiers", () => {
  const response = serializeSharedDocument({
    _id: new mongoose.Types.ObjectId(),
    title: "Vehicle insurance",
    fileUrl: "https://res.cloudinary.com/public/file.pdf",
    cloudinaryPublicId: "mngwell/documents/private-file",
    extractedFields: { policyNumber: "P-123" },
  }, { _id: new mongoose.Types.ObjectId(), name: "Vehicle papers" }, "Owner");

  assert.equal(response.fileUrl, null);
  assert.equal("cloudinaryPublicId" in response, false);
  assert.equal(response.sharedReadOnly, true);
  assert.equal(response.sharedBy, "Owner");
  assert.equal(response.extractedFields.policyNumber, "P-123");
});

test("removed or rejected membership is revoked immediately", () => {
  const revokedGroup = { ...group, members: group.members.map((member) => String(member.userId) === String(memberId) ? { ...member, status: "removed" } : member) };
  assert.equal(hasAcceptedFamilyMembership(revokedGroup, memberId), false);
  assert.equal(hasExplicitFamilyAccess({ group: revokedGroup, userId: memberId, memberIds: [memberId] }), false);
});
