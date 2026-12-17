import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { signToken } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { FamilyGroup } from "../models/FamilyGroup.js";
import { Announcement } from "../models/Announcement.js";
import { Document } from "../models/Document.js";
import { Folder } from "../models/Folder.js";
import notificationRoutes from "../routes/notifications.js";

function query(value) {
  const q = {
    select() { return q; }, populate() { return q; }, sort() { return q; }, limit() { return q; },
    lean() { return Promise.resolve(value); },
  };
  return q;
}

test("notifications expose only the signed-in recipient's live family invitations", async () => {
  const originals = new Map();
  const patch = (model, key, value) => {
    originals.set(`${model.modelName}.${key}`, { model, key, value: model[key] });
    model[key] = value;
  };
  const recipient = { _id: new mongoose.Types.ObjectId(), email: "free@example.test", emailVerified: true, status: "active", tokenVersion: 0, planId: "free" };
  const inviter = { _id: new mongoose.Types.ObjectId(), name: "Premium Owner", email: "owner@example.test" };
  const groupId = new mongoose.Types.ObjectId();
  patch(User, "findById", async (id) => String(id) === String(recipient._id) ? recipient : null);
  patch(Announcement, "find", () => query([]));
  patch(Document, "find", () => query([]));
  patch(Folder, "find", () => query([]));
  patch(FamilyGroup, "find", () => query([{
    _id: groupId,
    name: "Choudhary family",
    ownerId: inviter,
    members: [{ userId: recipient._id, status: "invited", invitedAt: new Date(), expiresAt: new Date(Date.now() + 86400000) }],
  }]));

  try {
    const result = await new Promise((resolve, reject) => {
      const req = { method: "GET", url: "/", originalUrl: "/", headers: { authorization: `Bearer ${signToken(recipient)}` }, body: {}, params: {}, query: {} };
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { resolve({ status: this.statusCode, data }); } };
      notificationRoutes.handle(req, res, (error) => error ? reject(error) : reject(new Error("Notification route did not respond.")));
    });
    assert.equal(result.status, 200);
    assert.equal(result.data.familyInvitations.length, 1);
    assert.equal(result.data.familyInvitations[0].id, String(groupId));
    assert.equal(result.data.familyInvitations[0].groupName, "Choudhary family");
    assert.equal(result.data.familyInvitations[0].inviterName, "Premium Owner");
  } finally {
    for (const { model, key, value } of originals.values()) model[key] = value;
  }
});
