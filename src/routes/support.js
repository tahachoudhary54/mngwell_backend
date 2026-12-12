import { Router } from "express";
import { SupportTicket } from "../models/SupportTicket.js";

const router = Router();

router.post("/", async (req, res, next) => {
  try {
    const { name, email, subject, message } = req.body || {};
    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (!String(name || "").trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || !String(subject || "").trim() || !String(message || "").trim()) {
      return res.status(400).json({ error: "Enter your name, a valid email, subject, and message." });
    }
    const ticket = await SupportTicket.create({
      name: String(name).trim().slice(0, 120),
      email: normalizedEmail.slice(0, 254),
      subject: String(subject).trim().slice(0, 180),
      message: String(message).trim().slice(0, 8000),
    });
    return res.status(201).json({ submitted: true, ticketId: ticket._id });
  } catch (err) { return next(err); }
});

export default router;
