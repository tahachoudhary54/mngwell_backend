function formatDisplayDate(rawDate) {
  const key = String(rawDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return String(rawDate || "Upcoming");
  const date = new Date(`${key}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return key;
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function classifyReminderCategory(doc) {
  const text = `${doc?.docType || ""} ${doc?.title || ""}`.toLowerCase();

  if (/(driving\s*licen[cs]e|driver'?s?\s*licen[cs]e|\bdl\b)/.test(text)) {
    return "driving_licence";
  }
  if (/(vehicle\s*insurance|car\s*insurance|bike\s*insurance|motor\s*insurance|two[\s-]*wheeler\s*insurance|insurance)/.test(text)) {
    return "vehicle_insurance";
  }
  if (/(warranty|appliance|fridge|refrigerator|washing\s*machine|air\s*conditioner|\bac\b|tv|laptop|electronics)/.test(text)) {
    return "appliance_warranty";
  }
  if (/(electricity|power\s*bill|water\s*bill|gas\s*bill|broadband|internet\s*bill|utility|bill\b|invoice)/.test(text)) {
    return "bill_payment";
  }
  if (/(subscription|membership|renewal\s*plan|gym|ott|saas|plan\b)/.test(text)) {
    return "subscription_renewal";
  }
  if (/(appointment|visit|consultation|checkup|slot|booking)/.test(text)) {
    return "appointment";
  }
  return "document_expiry";
}

function buildTimingLine(diffDays) {
  if (diffDays === 0) return "Due Today";
  if (diffDays === 1) return "1 day remaining";
  if (typeof diffDays === "number" && diffDays > 1) return `${diffDays} days remaining`;
  return null;
}

export function buildWhatsAppReminderMessage({ user, doc, diffDays }) {
  const category = classifyReminderCategory(doc);
  const greetingName = user?.name ? ` ${String(user.name).trim()}` : "";
  const title = String(doc?.title || doc?.docType || "record").trim();
  const formattedDate = formatDisplayDate(doc?.expiryDate);
  const timing = buildTimingLine(diffDays);
  const timingSuffix = timing ? ` (${timing})` : "";

  switch (category) {
    case "driving_licence":
      return {
        category,
        text: [
          `Hello${greetingName}!`,
          "",
          `Your driving licence (${title}) is expiring soon.`,
          `Expiry Date: ${formattedDate}${timingSuffix}`,
          "",
          "Please renew it before the expiry date to avoid any inconvenience.",
          "",
          "Manage your documents on MngWell.",
        ].join("\n"),
      };

    case "vehicle_insurance":
      return {
        category,
        text: [
          `Hello${greetingName}!`,
          "",
          `Your vehicle insurance (${title}) is due for renewal soon.`,
          `Expiry Date: ${formattedDate}${timingSuffix}`,
          "",
          "Please renew your policy on time to keep your coverage active.",
          "",
          "Manage your documents on MngWell.",
        ].join("\n"),
      };

    case "appliance_warranty":
      return {
        category,
        text: [
          `Hello${greetingName}!`,
          "",
          `Your warranty for ${title} is expiring soon.`,
          `Warranty Expiry Date: ${formattedDate}${timingSuffix}`,
          "",
          "Please review your warranty terms or schedule any covered service before it expires.",
          "",
          "Manage your documents on MngWell.",
        ].join("\n"),
      };

    case "bill_payment":
      return {
        category,
        text: [
          `Hello${greetingName}!`,
          "",
          `Reminder: Your ${title} payment is due soon.`,
          `Due Date: ${formattedDate}${timingSuffix}`,
          "",
          "Please complete the payment before the due date to avoid late fees.",
          "",
          "Manage your documents on MngWell.",
        ].join("\n"),
      };

    case "subscription_renewal":
      return {
        category,
        text: [
          `Hello${greetingName}!`,
          "",
          `Your ${title} subscription is up for renewal soon.`,
          `Renewal Date: ${formattedDate}${timingSuffix}`,
          "",
          "Please review or renew your subscription before the renewal date.",
          "",
          "Manage your documents on MngWell.",
        ].join("\n"),
      };

    case "appointment":
      return {
        category,
        text: [
          `Hello${greetingName}!`,
          "",
          `Reminder: You have an upcoming appointment (${title}).`,
          `Appointment Date: ${formattedDate}${timingSuffix}`,
          "",
          "Please keep any required documents ready ahead of time.",
          "",
          "Manage your documents on MngWell.",
        ].join("\n"),
      };

    case "document_expiry":
    default:
      return {
        category: "document_expiry",
        text: [
          `Hello${greetingName}!`,
          "",
          `Your document (${title}) is expiring soon.`,
          `Expiry Date: ${formattedDate}${timingSuffix}`,
          "",
          "Please renew or update it before the expiry date to avoid any inconvenience.",
          "",
          "Manage your documents on MngWell.",
        ].join("\n"),
      };
  }
}

