import mongoose from "mongoose";
import { FamilyGroup } from "../models/FamilyGroup.js";
import { FamilyDocumentShare } from "../models/FamilyDocumentShare.js";
import { Folder } from "../models/Folder.js";
import { PlanCatalog } from "../models/PlanCatalog.js";
import { PLANS } from "../config/plans.js";

export async function hasActiveFamilyPlan(user) {
  if (user?.planId !== "premium" || (user.planExpiresAt && new Date(user.planExpiresAt) <= new Date())) return false;
  if (mongoose.connection.readyState !== 1) return true;
  const catalog = await PlanCatalog.findOne({}).lean();
  const plan = { ...(PLANS[user.planId] || {}), ...(catalog?.plans?.[user.planId] || {}) };
  return Boolean(plan?.familyFoldersAllowed);
}

function familyUserIdentity(user) {
  const hasUserRecord = Boolean(user && typeof user === "object" && user._id);
  return {
    id: String(hasUserRecord ? user._id : user),
    email: hasUserRecord && user.emailVerified !== false
      ? String(user.email || "").trim().toLowerCase()
      : "",
  };
}

export function isFamilyGroupOwner(group, user) {
  const { id, email } = familyUserIdentity(user);
  const ownerId = String(group?.ownerId?._id || group?.ownerId || "");
  const ownerEmail = String(group?.ownerId?.email || "").trim().toLowerCase();
  return ownerId === id || Boolean(email && ownerEmail === email) || Boolean(group?.members?.some((member) =>
    member.role === "owner" && member.status === "accepted" &&
    (String(member.userId?._id || member.userId) === id ||
      (email && String(member.email || "").trim().toLowerCase() === email))
  ));
}

export function hasAcceptedFamilyMembership(group, user) {
  const { id } = familyUserIdentity(user);
  return Boolean(group && (
    isFamilyGroupOwner(group, user) ||
    group.members?.some((member) => String(member.userId?._id || member.userId) === id && member.status === "accepted")
  ));
}

export function hasExplicitFamilyAccess({ group, user, userId, memberIds = [], folder = null }) {
  const identity = familyUserIdentity(user || userId);
  if (!hasAcceptedFamilyMembership(group, user || userId) || folder?.isProtected) return false;
  if (isFamilyGroupOwner(group, user || userId)) return true;
  return memberIds.some((memberId) => String(memberId) === identity.id);
}

function familyModelsReady() {
  return mongoose.connection.readyState === 1 ||
    [FamilyGroup, FamilyDocumentShare, Folder].every((Model) => Object.prototype.hasOwnProperty.call(Model, "find"));
}

export async function acceptedFamilyGroupIds(user) {
  if (!familyModelsReady()) return [];
  const { id, email } = familyUserIdentity(user);
  const groups = await FamilyGroup.find({
    $or: [
      { ownerId: id },
      { members: { $elemMatch: { userId: id, status: "accepted" } } },
      ...(email ? [{ members: { $elemMatch: { email, role: "owner", status: "accepted" } } }] : []),
    ],
  }).select("_id").lean();
  return groups.map(({ _id }) => _id);
}

export async function authorizedFamilyDocuments(user) {
  if (!familyModelsReady()) {
    return { groupIds: [], groups: [], accessibleFolders: [], folderIds: [], personalShares: [], personalIds: [] };
  }
  const { id: userId, email } = familyUserIdentity(user);
  const groups = await FamilyGroup.find({
    $or: [
      { ownerId: userId },
      { members: { $elemMatch: { userId, status: "accepted" } } },
      ...(email ? [{ members: { $elemMatch: { email, role: "owner", status: "accepted" } } }] : []),
    ],
  }).select("_id ownerId members").lean();
  const groupIds = groups.map((group) => group._id);
  const acceptedGroups = groups.filter((group) => !isFamilyGroupOwner(group, user));
  const memberGroupIds = acceptedGroups.map((group) => group._id);
  const accessibleFolders = await Folder.find({
    familyGroupId: { $in: memberGroupIds },
    isProtected: { $ne: true },
    sharedWithUserIds: userId,
  }).select("_id familyGroupId userId sharedWithUserIds").lean();
  const folderIds = accessibleFolders.map((folder) => folder._id);
  const personalShares = await FamilyDocumentShare.find({
    familyGroupId: { $in: groupIds },
    sharedWithUserIds: userId,
  }).select("documentId familyGroupId ownerId").lean();
  const personalIds = personalShares.map((share) => share.documentId);
  return { groupIds, groups, accessibleFolders, folderIds, personalShares, personalIds };
}

export function serializeSharedDocument(document, folder, ownerName) {
  const { fileUrl, cloudinaryPublicId, ...safeDocument } = document;
  return {
    ...safeDocument,
    sharedReadOnly: true,
    sharedBy: ownerName || "Family member",
    folder: folder ? { id: String(folder._id), name: folder.name } : null,
    // Uploaded Cloudinary URLs are public in this app. Never return them through
    // the family API; a later private storage migration can enable secure previews.
    fileUrl: null,
  };
}
