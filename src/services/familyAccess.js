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

export function isFamilyGroupOwner(group, userId) {
  const id = String(userId);
  const ownerId = String(group?.ownerId?._id || group?.ownerId || "");
  return ownerId === id || Boolean(group?.members?.some((member) =>
    member.role === "owner" && member.status === "accepted" &&
    String(member.userId?._id || member.userId) === id
  ));
}

export function hasAcceptedFamilyMembership(group, userId) {
  return Boolean(group && (
    isFamilyGroupOwner(group, userId) ||
    group.members?.some((member) => String(member.userId?._id || member.userId) === String(userId) && member.status === "accepted")
  ));
}

export function hasExplicitFamilyAccess({ group, userId, memberIds = [], folder = null }) {
  if (!hasAcceptedFamilyMembership(group, userId) || folder?.isProtected) return false;
  if (isFamilyGroupOwner(group, userId)) return true;
  return memberIds.some((memberId) => String(memberId) === String(userId));
}

export async function acceptedFamilyGroupIds(userId) {
  if (mongoose.connection.readyState !== 1) return [];
  const groups = await FamilyGroup.find({
    $or: [
      { ownerId: userId },
      { members: { $elemMatch: { userId, status: "accepted" } } },
    ],
  }).select("_id").lean();
  return groups.map(({ _id }) => _id);
}

export async function authorizedFamilyDocuments(userId) {
  if (mongoose.connection.readyState !== 1) {
    return { groupIds: [], groups: [], accessibleFolders: [], folderIds: [], personalShares: [], personalIds: [] };
  }
  const groups = await FamilyGroup.find({
    $or: [
      { ownerId: userId },
      { members: { $elemMatch: { userId, status: "accepted" } } },
    ],
  }).select("_id ownerId members").lean();
  const groupIds = groups.map((group) => group._id);
  const acceptedGroups = groups.filter((group) => !isFamilyGroupOwner(group, userId));
  const memberGroupIds = acceptedGroups.map((group) => group._id);
  const accessibleFolders = await Folder.find({
    familyGroupId: { $in: memberGroupIds },
    isProtected: { $ne: true },
    sharedWithUserIds: userId,
  }).select("_id familyGroupId userId sharedWithUserIds").lean();
  const folderIds = accessibleFolders.map((folder) => folder._id);
  const personalShares = await FamilyDocumentShare.find({
    familyGroupId: { $in: memberGroupIds },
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
