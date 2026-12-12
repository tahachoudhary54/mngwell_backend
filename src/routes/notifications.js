import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { Announcement } from "../models/Announcement.js";

const router = Router();
router.use(requireAuth);

router.get("/", async (req, res, next) => {
  try {
    const announcements = await Announcement.find({
      $or: [
        { audience: "all" },
        { audience: req.user.planId },
        { audience: "selected", recipientIds: req.user._id },
      ],
    }).select("title message type publishedAt").sort({ publishedAt: -1 }).limit(100).lean();
    return res.json({ announcements });
  } catch (err) { return next(err); }
});

export default router;
