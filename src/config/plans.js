import { getNormalizedRenewalGuides } from "../services/renewalGuidanceService.js";

export const TERMS_VERSION = "v1.0";
export const TERMS_EFFECTIVE_DATE = "2026-12-01";

export const PLANS = {
  free: {
    id: "free",
    name: "Free Plan",
    folderFileLimit: 5,
    folderCountLimit: 2,
    familyFoldersAllowed: false,
    whatsappRemindersAllowed: false,
    relationshipGraphAllowed: true,
    reminderDaysAllowed: [30, 7, 2],
    channelsAllowed: ["email", "inApp"],
    features: [
      "Personal folders",
      "Up to 5 files in each folder",
      "Chatbot access across your own folders",
      "Email and in-website expiry reminders",
      "User-selected 30-day, 7-day, and/or 2-day reminder schedule",
      "Document relationship graph connecting related records",
    ],
  },
  premium: {
    id: "premium",
    name: "Premium Plan",
    durationValue: 1,
    durationUnit: "years",
    folderFileLimit: null, // Exact cap TBD per Flow.md
    folderCountLimit: null,
    familyFoldersAllowed: true,
    whatsappRemindersAllowed: true,
    relationshipGraphAllowed: true,
    reminderDaysAllowed: [30, 7, 2],
    channelsAllowed: ["email", "inApp", "whatsapp"],
    features: [
      "Higher per-folder file limit (exact cap TBD)",
      "Family group folders",
      "WhatsApp reminders, when selected",
    ],
  },
};

export const INDIA_RENEWAL_GUIDES = getNormalizedRenewalGuides();

