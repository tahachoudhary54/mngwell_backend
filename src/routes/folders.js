import { Router } from "express";
import mongoose from "mongoose";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
import { requireAuth } from "../middleware/auth.js";
import { PLANS } from "../config/plans.js";

const router = Router();
router.use(requireAuth);

router.get("/", async (req, res, next) => {
  try {
    const plan = PLANS[req.user.planId] || PLANS.free;
    const folders = await Folder.find({ userId: req.user._id }).lean();
    const docs = await Document.find({
      userId: req.user._id,
      status: "active",
    })
      .select("folderId")
      .lean();

    const enriched = folders.map((f) => ({
      ...f,
      id: String(f._id),
      fileCount: docs.filter((d) => String(d.folderId) === String(f._id)).length,
      fileLimit: plan.folderFileLimit,
    }));

    return res.json({ folders: enriched, planId: plan.id });
  } catch (err) {
    return next(err);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const { name, scope = "personal" } = req.body || {};
    const trimmed = String(name || "").trim();
    if (!trimmed) {
      return res.status(400).json({ error: "Folder name is required." });
    }

    const plan = PLANS[req.user.planId] || PLANS.free;
    if (scope === "family" && !plan.familyFoldersAllowed) {
      return res.status(403).json({
        error: "Family group folders are available on the Premium Plan.",
      });
    }

    if (plan.folderCountLimit !== null) {
      const folderCount = await Folder.countDocuments({ userId: req.user._id });
      if (folderCount >= plan.folderCountLimit) {
        return res.status(403).json({
          error: `${plan.name} allows up to ${plan.folderCountLimit} folders. Remove a folder or upgrade your plan.`,
        });
      }
    }

    const folder = await Folder.create({
      userId: req.user._id,
      name: trimmed,
      scope: scope === "family" ? "family" : "personal",
    });

    return res.status(201).json({ folder });
  } catch (err) {
    return next(err);
  }
});

router.patch("/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid folder id." });
    }
    const name = String(req.body?.name || "").trim();
    if (!name) {
      return res.status(400).json({ error: "Folder name is required." });
    }
    const folder = await Folder.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id },
      { $set: { name } },
      { new: true, runValidators: true }
    );
    if (!folder) {
      return res.status(404).json({ error: "Folder not found." });
    }
    return res.json({ folder });
  } catch (err) {
    return next(err);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid folder id." });
    }
    const target = await Folder.findOne({
      _id: req.params.id,
      userId: req.user._id,
    });
    if (!target) {
      return res.status(404).json({ error: "Folder not found." });
    }

    await Promise.all([
      Document.deleteMany({ folderId: target._id, userId: req.user._id }),
      Folder.deleteOne({ _id: target._id }),
    ]);

    return res.json({ deleted: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
