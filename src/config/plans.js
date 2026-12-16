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
      "Document relationship graph connecting related records",
    ],
  },
};

export const INDIA_RENEWAL_GUIDES = [
  {
    id: "passport",
    title: "Indian Passport Renewal",
    authority: "Passport Seva, Ministry of External Affairs",
    officialUrl: "https://www.passportindia.gov.in/",
    lastUpdated: "2026-12-10",
    steps: [
      "Check your current passport expiry date and whether you need normal or Tatkaal renewal.",
      "Keep your current address proof and old passport ready.",
      "Submit the online renewal form on Passport Seva and book a PSK appointment.",
      "Upload your renewed passport in MngWell and archive the old copy.",
    ],
  },
  {
    id: "driving-licence",
    title: "Driving Licence Renewal (India)",
    authority: "Parivahan Sewa, Ministry of Road Transport & Highways",
    officialUrl: "https://parivahan.gov.in/",
    lastUpdated: "2026-12-10",
    steps: [
      "Check your licence expiry date and state RTO rules on Parivahan Sewa.",
      "Prepare Form 1A (medical certificate) if required for your age or class.",
      "Apply online under Driving Licence Services, pay the state fee, and complete RTO verification.",
      "Upload the renewed licence in MngWell and archive the old copy.",
    ],
  },
  {
    id: "vehicle-insurance",
    title: "Vehicle Insurance & PUC Check",
    authority: "IRDAI / Parivahan Vahan",
    officialUrl: "https://vahan.parivahan.gov.in/",
    lastUpdated: "2026-12-10",
    steps: [
      "Review your policy number, coverage terms, and No-Claim Bonus (NCB) eligibility.",
      "Confirm your Pollution Under Control (PUC) certificate is valid.",
      "Renew before the expiry date to avoid policy lapse.",
      "Upload the new policy PDF in MngWell to update reminders.",
    ],
  },
  {
    id: "aadhaar-update",
    title: "Aadhaar Address / Detail Update",
    authority: "UIDAI (Unique Identification Authority of India)",
    officialUrl: "https://myaadhaar.uidai.gov.in/",
    lastUpdated: "2026-12-10",
    steps: [
      "Check which detail needs updating (name spelling, address, or date of birth) and keep valid supporting proof ready.",
      "Sign in to myAadhaar with OTP for online address updates, or book an appointment at an Aadhaar Seva Kendra for biometric/demographic changes.",
      "Download the updated e-Aadhaar PDF once approved and upload it in MngWell.",
    ],
  },
];

