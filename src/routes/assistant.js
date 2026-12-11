import { Router } from "express";
import { Document } from "../models/Document.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
router.use(requireAuth);

router.post("/ask", async (req, res, next) => {
  try {
    const q = String(req.body?.question || "").trim();
    if (!q) {
      return res.status(400).json({ error: "Please enter a question." });
    }

    const activeDocs = await Document.find({
      userId: req.user._id,
      status: "active",
    }).lean();

    if (activeDocs.length === 0) {
      return res.json({
        answer:
          "You do not have any saved documents yet. Upload a document first so I can link answers to your source files.",
        sources: [],
      });
    }

    const lower = q.toLowerCase();
    const matched = activeDocs.filter(
      (d) =>
        lower.includes(d.docType.toLowerCase()) ||
        lower.includes(d.title.toLowerCase()) ||
        d.title
          .toLowerCase()
          .split(" ")
          .some((w) => w.length > 3 && lower.includes(w))
    );

    const sources = (matched.length > 0 ? matched : activeDocs.slice(0, 2)).map(
      (d) => ({
        id: String(d._id),
        title: d.title,
        folderId: String(d.folderId),
        expiryDate: d.expiryDate,
        confirmed: d.confirmed,
      })
    );

    const summary = sources
      .map(
        (s) =>
          `${s.title}: ${s.expiryDate || "No expiry date"} (${
            s.confirmed ? "Confirmed" : "Needs confirmation"
          })`
      )
      .join("; ");

    return res.json({
      answer: `Based on your saved documents: ${summary}.`,
      sources,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
