import { Router } from "express";
import mongoose from "mongoose";
import { requireAuth } from "../middleware/auth.js";
import { PLANS } from "../config/plans.js";
import { PlanCatalog } from "../models/PlanCatalog.js";
import { FamilyGroup } from "../models/FamilyGroup.js";
import { FamilyDocumentShare } from "../models/FamilyDocumentShare.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { User } from "../models/User.js";
import { extractUnlockedFolderIds, recordSecurityLog } from "../services/securityService.js";
import { isResendConfigured, sendFamilyInvitationEmail } from "../config/email.js";
import { hasAcceptedFamilyMembership, hasActiveFamilyPlan, hasExplicitFamilyAccess, isFamilyGroupOwner, serializeSharedDocument } from "../services/familyAccess.js";

const router = Router();
router.use(requireAuth);

const idIsValid = (value) => mongoose.isValidObjectId(value);
const memberAccepted = hasAcceptedFamilyMembership;
const memberCanAccess = (group, memberIds, userId) => hasExplicitFamilyAccess({ group, memberIds, userId });

async function requestingUserIsGroupOwner(group, user) {
  if (isFamilyGroupOwner(group, user)) return true;
  const email = user?.emailVerified !== false ? String(user?.email || "").trim().toLowerCase() : "";
  const ownerId = group?.ownerId?._id || group?.ownerId;
  if (!email || !ownerId) return false;
  const owner = await User.findById(ownerId);
  return Boolean(owner?.email && String(owner.email).trim().toLowerCase() === email);
}

async function requestingUserHasFamilyAccess(group, user) {
  return memberAccepted(group, user) || requestingUserIsGroupOwner(group, user);
}

async function familyPlan(user) {
  const catalog = await PlanCatalog.findOne({}).lean();
  const plan = { ...(PLANS[user.planId] || PLANS.free), ...(catalog?.plans?.[user.planId] || {}) };
  const active = await hasActiveFamilyPlan(user);
  const configuredLimit = Number(plan.familyMemberLimit);
  const familyMemberLimit = configuredLimit > 0 ? configuredLimit : Number(PLANS.premium.familyMemberLimit || 5);
  return { ...plan, familyFoldersAllowed: active && Boolean(plan.familyFoldersAllowed), familyMemberLimit, active };
}

async function requireGroupOwner(req, res, groupId, { management = false } = {}) {
  if (!idIsValid(groupId)) { res.status(400).json({ error: "Invalid family group id." }); return null; }
  const group = await FamilyGroup.findById(groupId);
  if (!group) { res.status(404).json({ error: "Family group not found." }); return null; }
  if (!(await requestingUserIsGroupOwner(group, req.user))) { res.status(403).json({ error: "Only the family group owner can manage this." }); return null; }
  if (management && !(await familyPlan(req.user)).familyFoldersAllowed) {
    res.status(403).json({ error: "An active Premium plan is required to manage the family group.", upgradeRequired: true, readOnly: true });
    return null;
  }
  return group;
}

async function resolveMemberIds(group, values, req, res, { allowEmpty = false } = {}) {
  if (!Array.isArray(values) || (!allowEmpty && values.length === 0)) { res.status(400).json({ error: "Select at least one accepted family member." }); return null; }
  const accepted = new Map(group.members.filter((m) => m.status === "accepted").map((m) => [String(m.userId), m]));
  const unique = [...new Set(values.map(String))];
  const requesterEmail = String(req.user.email || "").trim().toLowerCase();
  if (unique.some((id) => {
    const member = accepted.get(id);
    return !idIsValid(id) || !member || id === String(req.user._id) ||
      (requesterEmail && String(member.email || "").trim().toLowerCase() === requesterEmail);
  })) {
    res.status(400).json({ error: "Access can only be granted to accepted members of this family group." }); return null;
  }
  return unique;
}

router.get("/", async (req, res, next) => {
  try {
    const ownerEmail = req.user.emailVerified !== false ? String(req.user.email || "").trim().toLowerCase() : "";
    const groups = await FamilyGroup.find({ $or: [
      { ownerId: req.user._id },
      { members: { $elemMatch: { userId: req.user._id, status: "accepted" } } },
      { members: { $elemMatch: { userId: req.user._id, status: "invited" } } },
      ...(ownerEmail ? [{ members: { $elemMatch: { email: ownerEmail, role: "owner", status: "accepted" } } }] : []),
    ] }).populate("ownerId", "name email").lean();
    const plan = await familyPlan(req.user);
    const results = await Promise.all(groups.map(async (group) => {
      const invitation = group.members.find((m) => String(m.userId) === String(req.user._id) && m.status === "invited");
      const acceptedMembers = group.members.filter((m) => m.status === "accepted");
      const isOwner = await requestingUserIsGroupOwner(group, req.user);
      return {
        id: String(group._id), name: group.name, owner: group.ownerId,
        members: acceptedMembers.map((m) => ({ id: String(m.userId), email: m.email, role: m.role, acceptedAt: m.acceptedAt })),
        pendingInvitations: isOwner ? group.members.filter((m) => m.status === "invited").map((m) => ({ id: String(m.userId), email: m.email, invitedAt: m.invitedAt, expiresAt: m.expiresAt, expired: m.expiresAt && new Date(m.expiresAt) <= new Date() })) : [],
        invitation: invitation ? { groupId: String(group._id), groupName: group.name, owner: group.ownerId } : null,
        isOwner, canManage: isOwner && plan.familyFoldersAllowed, readOnly: isOwner && !plan.familyFoldersAllowed,
        memberLimit: plan.familyMemberLimit, createdAt: group.createdAt,
      };
    }));
    res.json({ groups: results, premiumActive: plan.familyFoldersAllowed, memberLimit: plan.familyMemberLimit });
  } catch (err) { next(err); }
});

router.post("/groups", async (req, res, next) => {
  try {
    const plan = await familyPlan(req.user);
    if (!plan.familyFoldersAllowed) return res.status(403).json({ error: "Family Group is available with an active Premium plan.", upgradeRequired: true });
    const name = String(req.body?.name || "").trim();
    if (!name || name.length > 80) return res.status(400).json({ error: "Enter a family group name up to 80 characters." });
    const existing = await FamilyGroup.findOne({ ownerId: req.user._id });
    if (existing) return res.status(409).json({ error: "You already own a family group." });
    const group = await FamilyGroup.create({ ownerId: req.user._id, name, members: [{ userId: req.user._id, email: req.user.email, role: "owner", status: "accepted", invitedBy: req.user._id, acceptedAt: new Date() }] });
    await recordSecurityLog({ userId: req.user._id, eventType: "family_group_created", status: "success", targetType: "family_group", targetId: group._id, req, details: `Created family group "${name}".` });
    res.status(201).json({ group: { id: String(group._id), name: group.name, members: [{ id: String(req.user._id), email: req.user.email, role: "owner" }], isOwner: true, canManage: true } });
  } catch (err) { next(err); }
});

router.patch("/groups/:groupId", async (req, res, next) => {
  try {
    const group = await requireGroupOwner(req, res, req.params.groupId, { management: true }); if (!group) return;
    const name = String(req.body?.name || "").trim();
    if (!name || name.length > 80) return res.status(400).json({ error: "Enter a group name up to 80 characters." });
    group.name = name; await group.save(); res.json({ group: { id: String(group._id), name: group.name } });
  } catch (err) { next(err); }
});

router.delete("/groups/:groupId", async (req, res, next) => {
  try {
    const group = await requireGroupOwner(req, res, req.params.groupId, { management: true }); if (!group) return;
    const folders = await Folder.find({ familyGroupId: group._id }).select("_id").lean();
    const folderIds = folders.map((folder) => folder._id);
    const [documentsResult] = folderIds.length
      ? await Promise.all([Document.deleteMany({ folderId: { $in: folderIds } })])
      : [{ deletedCount: 0 }];
    await Promise.all([
      Folder.deleteMany({ familyGroupId: group._id }),
      FamilyDocumentShare.deleteMany({ familyGroupId: group._id }),
    ]);
    await FamilyGroup.deleteOne({ _id: group._id });
    await recordSecurityLog({ userId: req.user._id, eventType: "family_group_deleted", status: "success", targetType: "family_group", targetId: group._id, req, details: `Deleted family group "${group.name}", its family folders, and ${documentsResult.deletedCount || 0} stored family document(s). Personal documents shared with the group were preserved.` });
    res.json({ deleted: true, deletedFolders: folders.length, deletedDocuments: documentsResult.deletedCount || 0 });
  } catch (err) { next(err); }
});

router.post("/groups/:groupId/invitations", async (req, res, next) => {
  try {
    const group = await requireGroupOwner(req, res, req.params.groupId, { management: true }); if (!group) return;
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email || email === req.user.email) return res.status(400).json({ error: "Enter another registered account's email." });
    const target = await User.findOne({ email, emailVerified: true, status: "active" }).select("name email emailVerified status");
    if (!target) return res.status(404).json({ error: "No verified, active MngWell account was found for that email." });
    const old = group.members.find((m) => String(m.userId) === String(target._id));
    if (old?.status === "accepted") return res.status(409).json({ error: "This user is already a member." });
    const isResend = old?.status === "invited" && (!old.expiresAt || new Date(old.expiresAt) > new Date());
    const plan = await familyPlan(req.user);
    const activeCount = group.members.filter((m) => m.status === "accepted" || (m.status === "invited" && new Date(m.expiresAt) > new Date())).length;
    if (activeCount >= plan.familyMemberLimit) return res.status(403).json({ error: `Your plan allows up to ${plan.familyMemberLimit} people, including you.` });
    if (old) { old.status = "invited"; old.email = target.email; old.invitedBy = req.user._id; old.invitedAt = new Date(); old.expiresAt = new Date(Date.now() + 14 * 86400000); old.acceptedAt = null; }
    else group.members.push({ userId: target._id, email: target.email, role: "member", status: "invited", invitedBy: req.user._id });
    await group.save();
    let emailSent = false;
    if (isResendConfigured()) {
      try {
        await sendFamilyInvitationEmail({ to: target.email, recipientName: target.name, inviterName: req.user.name, groupName: group.name });
        emailSent = true;
      } catch (err) {
        console.error("[Family Group] Invitation email failed:", err?.message || "Email delivery failed.");
      }
    }
    await recordSecurityLog({ userId: req.user._id, eventType: isResend ? "family_invitation_resent" : "family_invitation_sent", status: "success", targetType: "family_group", targetId: group._id, req, details: `${isResend ? "Resent invitation to" : "Invited"} verified account ${target.email}. Email ${emailSent ? "sent" : "not delivered"}.` });
    res.status(201).json({ invitation: { email: target.email, status: "invited" }, resent: isResend, emailSent, emailConfigured: isResendConfigured() });
  } catch (err) { next(err); }
});

router.post("/invitations/:groupId/respond", async (req, res, next) => {
  try {
    if (!idIsValid(req.params.groupId)) return res.status(400).json({ error: "Invalid family group id." });
    const group = await FamilyGroup.findOne({ _id: req.params.groupId, members: { $elemMatch: { userId: req.user._id, status: "invited" } } });
    if (!group) return res.status(404).json({ error: "Invitation not found for this account." });
    const invitation = group.members.find((m) => String(m.userId) === String(req.user._id) && m.status === "invited");
    if (invitation.email !== req.user.email || !req.user.emailVerified) return res.status(403).json({ error: "Verify the invited email account before responding." });
    if (invitation.expiresAt && new Date(invitation.expiresAt) <= new Date()) {
      invitation.status = "expired"; await group.save();
      return res.status(410).json({ error: "This family invitation has expired. Ask the owner to send a new one." });
    }
    const accepted = req.body?.accepted === true;
    if (accepted) {
      const owner = await User.findById(group.ownerId);
      if (!owner || !(await familyPlan(owner)).familyFoldersAllowed) return res.status(403).json({ error: "This family's Premium plan is inactive. The owner must renew it before new members can join.", readOnly: true });
    }
    invitation.status = accepted ? "accepted" : "rejected"; invitation.acceptedAt = accepted ? new Date() : null;
    await group.save();
    await recordSecurityLog({ userId: req.user._id, eventType: accepted ? "family_invitation_accepted" : "family_invitation_rejected", status: "success", targetType: "family_group", targetId: group._id, req, details: `${accepted ? "Accepted" : "Rejected"} family group invitation.` });
    res.json({ accepted, group: { id: String(group._id), name: group.name } });
  } catch (err) { next(err); }
});

router.delete("/groups/:groupId/members/:userId", async (req, res, next) => {
  try {
    const group = await requireGroupOwner(req, res, req.params.groupId, { management: true }); if (!group) return;
    if (!idIsValid(req.params.userId) || String(req.params.userId) === String(req.user._id)) return res.status(400).json({ error: "Choose a family member to remove." });
    const member = group.members.find((m) => String(m.userId) === req.params.userId && ["accepted", "invited"].includes(m.status));
    if (!member) return res.status(404).json({ error: "Family member or invitation not found." });
    const wasPending = member.status === "invited";
    member.status = "removed"; await group.save();
    await Promise.all([
      Folder.updateMany({ familyGroupId: group._id }, { $pull: { sharedWithUserIds: req.params.userId } }),
      FamilyDocumentShare.updateMany({ familyGroupId: group._id }, { $pull: { sharedWithUserIds: req.params.userId } }),
      FamilyDocumentShare.deleteMany({ familyGroupId: group._id, ownerId: req.params.userId }),
    ]);
    await recordSecurityLog({ userId: req.user._id, eventType: wasPending ? "family_invitation_cancelled" : "family_member_removed", status: "success", targetType: "family_group", targetId: group._id, req, details: `Removed family account ${member.email} and revoked its group grants.` });
    res.json({ removed: true });
  } catch (err) { next(err); }
});

router.post("/groups/:groupId/folders", async (req, res, next) => {
  try {
    const group = await requireGroupOwner(req, res, req.params.groupId, { management: true }); if (!group) return;
    const name = String(req.body?.name || "").trim(); if (!name) return res.status(400).json({ error: "Folder name is required." });
    const sharedWithUserIds = await resolveMemberIds(group, req.body?.memberIds, req, res); if (!sharedWithUserIds) return;
    const folder = await Folder.create({ userId: req.user._id, name, scope: "family", familyGroupId: group._id, sharedWithUserIds });
    await recordSecurityLog({ userId: req.user._id, eventType: "family_folder_shared", status: "success", targetType: "folder", targetId: folder._id, req, details: `Created family folder "${name}" with selected-member access.` });
    res.status(201).json({ folder: { id: String(folder._id), name, familyGroupId: String(group._id), sharedWithUserIds: sharedWithUserIds.map(String) } });
  } catch (err) { next(err); }
});

router.patch("/groups/:groupId/folders/:folderId/access", async (req, res, next) => {
  try {
    const group = await requireGroupOwner(req, res, req.params.groupId, { management: true }); if (!group) return;
    if (!idIsValid(req.params.folderId)) return res.status(400).json({ error: "Invalid folder id." });
    const folder = await Folder.findOne({ _id: req.params.folderId, familyGroupId: group._id, userId: req.user._id });
    if (!folder) return res.status(404).json({ error: "Family folder not found." });
    if (folder.isProtected) return res.status(403).json({ error: "Unlock and remove password protection before sharing a folder." });
    const ids = await resolveMemberIds(group, req.body?.memberIds, req, res, { allowEmpty: true }); if (!ids) return;
    folder.sharedWithUserIds = ids; await folder.save();
    await recordSecurityLog({ userId: req.user._id, eventType: "family_folder_permissions_changed", status: "success", targetType: "folder", targetId: folder._id, req, details: "Changed the selected family folder members." });
    res.json({ updated: true, memberIds: ids });
  } catch (err) { next(err); }
});

router.delete("/groups/:groupId/folders/:folderId", async (req, res, next) => {
  try {
    const group = await requireGroupOwner(req, res, req.params.groupId, { management: true }); if (!group) return;
    if (!idIsValid(req.params.folderId)) return res.status(400).json({ error: "Invalid folder id." });
    const folder = await Folder.findOne({ _id: req.params.folderId, familyGroupId: group._id, userId: req.user._id });
    if (!folder) return res.status(404).json({ error: "Family folder not found." });
    if (folder.isProtected && !extractUnlockedFolderIds(req, req.user).has(String(folder._id))) {
      await recordSecurityLog({ userId: req.user._id, eventType: "protected_api_access_blocked", status: "blocked", targetType: "folder", targetId: folder._id, req, details: "Blocked deletion of a locked protected family folder." });
      return res.status(403).json({ error: "Unlock this password-protected folder before deleting it.", code: "FOLDER_LOCKED", folderId: String(folder._id) });
    }
    const documents = await Document.find({ folderId: folder._id, userId: req.user._id }).select("_id").lean();
    const documentIds = documents.map((document) => document._id);
    if (documentIds.length) {
      await FamilyDocumentShare.deleteMany({ familyGroupId: group._id, documentId: { $in: documentIds } });
      await Document.deleteMany({ folderId: folder._id, userId: req.user._id });
    }
    await Folder.deleteOne({ _id: folder._id, familyGroupId: group._id, userId: req.user._id });
    await recordSecurityLog({ userId: req.user._id, eventType: "family_folder_deleted", status: "success", targetType: "folder", targetId: folder._id, req, details: `Deleted family folder "${folder.name}" and its ${documentIds.length} stored document(s).` });
    return res.json({ deleted: true, deletedDocuments: documentIds.length });
  } catch (err) { return next(err); }
});

router.get("/groups/:groupId/folders", async (req, res, next) => {
  try {
    if (!idIsValid(req.params.groupId)) return res.status(400).json({ error: "Invalid family group id." });
    const group = await FamilyGroup.findById(req.params.groupId).lean();
    if (!group || !(await requestingUserHasFamilyAccess(group, req.user))) return res.status(404).json({ error: "Family group not found." });
    const isOwner = await requestingUserIsGroupOwner(group, req.user);
    const folders = await Folder.find({ familyGroupId: group._id, ...(isOwner ? { userId: req.user._id } : { sharedWithUserIds: req.user._id, isProtected: { $ne: true } }) }).select("name isProtected sharedWithUserIds createdAt").lean();
    res.json({ folders: folders.map((folder) => ({ id: String(folder._id), name: folder.name, protected: Boolean(folder.isProtected), memberIds: isOwner ? folder.sharedWithUserIds.map(String) : undefined })) });
  } catch (err) { next(err); }
});

router.post("/groups/:groupId/documents/:documentId/share", async (req, res, next) => {
  try {
    if (!idIsValid(req.params.groupId)) return res.status(400).json({ error: "Invalid family group id." });
    const group = await FamilyGroup.findById(req.params.groupId);
    if (!group || !(await requestingUserHasFamilyAccess(group, req.user))) return res.status(404).json({ error: "Family group not found." });
    if (!idIsValid(req.params.documentId)) return res.status(400).json({ error: "Invalid document id." });
    const isOwner = await requestingUserIsGroupOwner(group, req.user);
    if (!isOwner) {
      const owner = await User.findById(group.ownerId);
      if (!owner || !(await familyPlan(owner)).familyFoldersAllowed) {
        return res.status(403).json({ error: "The group owner's Premium plan must be active to share papers with the group." });
      }
    } else if (!(await familyPlan(req.user)).familyFoldersAllowed) {
      return res.status(403).json({ error: "An active Premium plan is required to manage family sharing.", upgradeRequired: true, readOnly: true });
    }
    const doc = await Document.findOne({ _id: req.params.documentId, userId: req.user._id, status: "active" });
    if (!doc) return res.status(404).json({ error: "Document not found." });
    const folder = await Folder.findOne({ _id: doc.folderId, userId: req.user._id });
    if (!folder || folder.isProtected) return res.status(403).json({ error: "Documents in protected folders cannot be shared. Remove folder protection first." });
    let ids;
    if (isOwner) {
      ids = await resolveMemberIds(group, req.body?.memberIds, req, res);
      if (!ids) return;
    } else {
      if (Array.isArray(req.body?.memberIds)) {
        ids = await resolveMemberIds(group, req.body.memberIds, req, res);
        if (!ids) return;
      } else if (req.body?.shareWithOwner === true) {
        ids = [group.ownerId];
      } else {
        return res.status(403).json({ error: "Select one or more accepted family members to share this paper with." });
      }
    }
    const shareUpdate = isOwner
      ? { $set: { documentId: doc._id, familyGroupId: group._id, ownerId: req.user._id, sharedWithUserIds: ids } }
      : { $setOnInsert: { documentId: doc._id, familyGroupId: group._id, ownerId: req.user._id }, $addToSet: { sharedWithUserIds: { $each: ids } } };
    await FamilyDocumentShare.findOneAndUpdate({ documentId: doc._id, familyGroupId: group._id }, shareUpdate, { upsert: true, new: true, setDefaultsOnInsert: true });
    await recordSecurityLog({ userId: req.user._id, eventType: isOwner ? "family_document_shared" : "family_document_shared_with_members", status: "success", targetType: "document", targetId: doc._id, req, details: `Shared document "${doc.title}" with selected family members.` });
    res.json({ shared: true, memberIds: ids.map(String), sharedWithOwner: ids.some((id) => String(id) === String(group.ownerId)) });
  } catch (err) { next(err); }
});

router.delete("/groups/:groupId/documents/:documentId/share", async (req, res, next) => {
  try {
    if (!idIsValid(req.params.groupId)) return res.status(400).json({ error: "Invalid family group id." });
    if (!idIsValid(req.params.documentId)) return res.status(400).json({ error: "Invalid document id." });
    const group = await FamilyGroup.findById(req.params.groupId);
    if (!group || !(await requestingUserHasFamilyAccess(group, req.user))) return res.status(404).json({ error: "Family group not found." });
    const isOwner = await requestingUserIsGroupOwner(group, req.user);
    const result = await FamilyDocumentShare.deleteOne({
      documentId: req.params.documentId,
      familyGroupId: group._id,
      ...(isOwner ? { $or: [{ ownerId: req.user._id }, { sharedWithUserIds: req.user._id }] } : { ownerId: req.user._id }),
    });
    if (!result.deletedCount) return res.status(404).json({ error: "Shared document not found." });
    await recordSecurityLog({ userId: req.user._id, eventType: "family_document_access_revoked", status: "success", targetType: "document", targetId: req.params.documentId, req, details: "Revoked family document access." });
    res.json({ revoked: true });
  } catch (err) { next(err); }
});

router.get("/groups/:groupId/documents", async (req, res, next) => {
  try {
    if (!idIsValid(req.params.groupId)) return res.status(400).json({ error: "Invalid family group id." });
    const group = await FamilyGroup.findById(req.params.groupId).lean();
    if (!group || !(await requestingUserHasFamilyAccess(group, req.user))) return res.status(404).json({ error: "Family group not found." });
    const isOwner = await requestingUserIsGroupOwner(group, req.user);
    const permittedFolders = await Folder.find({ familyGroupId: group._id, isProtected: { $ne: true }, ...(isOwner ? { userId: req.user._id } : { sharedWithUserIds: req.user._id }) }).lean();
    const folderIds = permittedFolders.map((folder) => folder._id);
    const directShares = isOwner
      ? await FamilyDocumentShare.find({ familyGroupId: group._id, $or: [{ ownerId: req.user._id }, { sharedWithUserIds: req.user._id }] }).lean()
      : await FamilyDocumentShare.find({ familyGroupId: group._id, sharedWithUserIds: req.user._id }).lean();
    const directIds = directShares.map((share) => share.documentId);
    const [folderDocs, directDocs, users] = await Promise.all([
      Document.find({ folderId: { $in: folderIds }, status: "active" }).lean(),
      Document.find({ _id: { $in: directIds }, status: "active" }).lean(),
      User.find({ _id: { $in: [...new Set([...permittedFolders.map((f) => String(f.userId)), ...directShares.map((s) => String(s.ownerId))])] } }).select("name").lean(),
    ]);
    const directFolders = await Folder.find({ _id: { $in: directDocs.map((doc) => doc.folderId) }, isProtected: { $ne: true } }).select("_id").lean();
    const directFolderIds = new Set(directFolders.map((folder) => String(folder._id)));
    const folderMap = new Map(permittedFolders.map((f) => [String(f._id), f]));
    const names = new Map(users.map((u) => [String(u._id), u.name]));
    const uniqueDocs = new Map([...folderDocs, ...directDocs].map((doc) => [String(doc._id), doc]));
    const documents = [...uniqueDocs.values()].filter((doc) => {
      const f = folderMap.get(String(doc.folderId));
      if (f) return isOwner || memberCanAccess(group, f.sharedWithUserIds || [], req.user);
      const share = directShares.find((item) => String(item.documentId) === String(doc._id));
      if (share && String(share.ownerId) === String(req.user._id)) return directFolderIds.has(String(doc.folderId));
      return share && directFolderIds.has(String(doc.folderId)) && memberCanAccess(group, share.sharedWithUserIds || [], req.user);
    }).map((doc) => {
      const folder = folderMap.get(String(doc.folderId)) || null;
      const share = directShares.find((item) => String(item.documentId) === String(doc._id));
      const sharedBy = share
        ? names.get(String(share.ownerId))
        : names.get(String(folder?.userId || doc.userId));
      return { ...serializeSharedDocument(doc, folder, sharedBy), shareType: share ? "document" : "folder", canRevokeShare: Boolean(share && (isOwner || String(share.ownerId) === String(req.user._id))) };
    });
    res.json({ documents });
  } catch (err) { next(err); }
});

router.get("/groups/:groupId/expiries", async (req, res, next) => {
  try {
    if (!idIsValid(req.params.groupId)) return res.status(400).json({ error: "Invalid family group id." });
    const group = await FamilyGroup.findById(req.params.groupId).lean();
    if (!group || !(await requestingUserHasFamilyAccess(group, req.user))) return res.status(404).json({ error: "Family group not found." });
    const isOwner = await requestingUserIsGroupOwner(group, req.user);
    const folders = await Folder.find({ familyGroupId: group._id, isProtected: { $ne: true }, ...(isOwner ? { userId: req.user._id } : { sharedWithUserIds: req.user._id }) }).lean();
    const allowedIds = new Set(folders.map((f) => String(f._id)));
    const shares = isOwner
      ? await FamilyDocumentShare.find({ familyGroupId: group._id, $or: [{ ownerId: req.user._id }, { sharedWithUserIds: req.user._id }] }).lean()
      : await FamilyDocumentShare.find({ familyGroupId: group._id, sharedWithUserIds: req.user._id }).lean();
    const directIds = shares.map((s) => s.documentId);
    const docs = await Document.find({ $or: [{ folderId: { $in: [...allowedIds] }, status: "active" }, { _id: { $in: directIds }, status: "active" }] }).lean();
    const shareMap = new Map(shares.map((s) => [String(s.documentId), s]));
    const directSourceFolders = await Folder.find({ _id: { $in: docs.map((doc) => doc.folderId) }, isProtected: { $ne: true } }).select("_id").lean();
    const directSourceFolderIds = new Set(directSourceFolders.map((folder) => String(folder._id)));
    const permitted = docs.filter((doc) => allowedIds.has(String(doc.folderId)) || (directSourceFolderIds.has(String(doc.folderId)) && (isOwner || (shareMap.get(String(doc._id))?.sharedWithUserIds || []).some((id) => String(id) === String(req.user._id)))));
    const owners = await User.find({ _id: { $in: permitted.map((doc) => doc.userId) } }).select("name").lean();
    const ownerNames = new Map(owners.map((u) => [String(u._id), u.name]));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    res.json({ documents: permitted.filter((doc) => doc.expiryDate).map((doc) => {
      const expiry = new Date(doc.expiryDate); expiry.setHours(0, 0, 0, 0);
      const days = Math.ceil((expiry - today) / 86400000);
      return { id: String(doc._id), name: doc.title, ownerName: ownerNames.get(String(doc.userId)) || "Family member", expiryDate: doc.expiryDate, status: days < 0 ? "Expired" : days <= 30 ? "Expiring Soon" : "Active" };
    }).sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate)) });
  } catch (err) { next(err); }
});

export default router;
