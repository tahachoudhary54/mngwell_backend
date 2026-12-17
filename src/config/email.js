export function isResendConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}

export async function sendEmail({ to, subject, html }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured in mng_backend/.env.");
  }

  const from = process.env.RESEND_FROM_EMAIL || "MngWell <onboarding@resend.dev>";

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ from, to: Array.isArray(to) ? to : [to], subject, html }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || "Failed to send email via Resend.");
  }
  return data;
}

export async function sendVerificationCodeEmail({ to, userName, code }) {
  const safeName = String(userName || "there").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
  return sendEmail({
    to,
    subject: "Your MngWell verification code",
    html: `<div style="font-family:Arial,sans-serif;color:#071A42;max-width:560px;margin:0 auto;padding:28px;border:1px solid #DDE7FF;border-radius:16px"><h1 style="font-size:24px;margin:0 0 16px">Verify your email</h1><p style="color:#536078">Hi ${safeName}, enter this code to finish creating your MngWell account.</p><div style="margin:24px 0;padding:18px;text-align:center;border-radius:12px;background:#EEF3FF;color:#1557E8;font-size:32px;font-weight:700;letter-spacing:8px">${code}</div><p style="color:#536078">This code expires in 10 minutes. If you did not create this account, you can ignore this email.</p></div>`,
  });
}

export async function sendAccountChangeCodeEmail({ to, userName, code }) {
  const safeName = String(userName || "there").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
  return sendEmail({
    to,
    subject: "MngWell account change verification code",
    html: `<div style="font-family:Arial,sans-serif;color:#071A42;max-width:560px;margin:0 auto;padding:28px;border:1px solid #DDE7FF;border-radius:16px"><h1 style="font-size:24px;margin:0 0 16px">Confirm your account change</h1><p style="color:#536078">Hi ${safeName}, enter this code in MngWell to verify updating your email address or password.</p><div style="margin:24px 0;padding:18px;text-align:center;border-radius:12px;background:#EEF3FF;color:#1557E8;font-size:32px;font-weight:700;letter-spacing:8px">${code}</div><p style="color:#536078">This code expires in 10 minutes. If you did not request this change, please secure your account.</p></div>`,
  });
}

export async function sendSecurityRecoveryCodeEmail({ to, userName, code }) {
  const safeName = String(userName || "there").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
  return sendEmail({
    to,
    subject: "MngWell Security Password Recovery Code",
    html: `<div style="font-family:Arial,sans-serif;color:#071A42;max-width:560px;margin:0 auto;padding:28px;border:1px solid #DDE7FF;border-radius:16px"><h1 style="font-size:22px;margin:0 0 16px">Security Password Recovery</h1><p style="color:#536078">Hi ${safeName}, use this verification code to reset your MngWell Security Password.</p><div style="margin:24px 0;padding:18px;text-align:center;border-radius:12px;background:#EEF3FF;color:#1557E8;font-size:32px;font-weight:700;letter-spacing:8px">${code}</div><p style="color:#536078">This code expires in 10 minutes. If you did not request a security password recovery, review your account immediately.</p></div>`,
  });
}

export async function sendExpiryReminderEmail({
  to,
  userName,
  docTitle,
  expiryDate,
  daysLeftLabel,
}) {
  return sendEmail({
    to,
    subject: `MngWell Reminder: ${docTitle} (${daysLeftLabel})`,
    html: `
      <div style="font-family:Inter,Arial,sans-serif;color:#171C28;max-width:560px;margin:0 auto;padding:24px;border:1px solid #E7EAF0;border-radius:12px;">
        <h2 style="color:#071A42;margin:0 0 12px;">MngWell Expiry Reminder</h2>
        <p style="margin:0 0 12px;">Hi ${userName || "there"},</p>
        <p style="margin:0 0 16px;">Your saved document <strong>${docTitle}</strong> has an upcoming expiry date:</p>
        <div style="background:#EEF3FF;border:1px solid #D6E0F5;border-radius:8px;padding:12px 16px;margin-bottom:16px;">
          <p style="margin:0;color:#071A42;font-weight:600;">Expiry Date: ${expiryDate}</p>
          <p style="margin:4px 0 0;color:#1557E8;font-size:13px;">Status: ${daysLeftLabel}</p>
        </div>
        <p style="color:#747B89;font-size:13px;margin:0;">Open your MngWell Dashboard to review next steps and renewal checklists.</p>
      </div>
    `,
  });
}

export async function sendFamilyInvitationEmail({ to, recipientName, inviterName, groupName }) {
  const escapeHtml = (value) => String(value || "").replace(/[&<>\"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '\"': "&quot;", "'": "&#39;",
  })[character]);
  const safeRecipient = escapeHtml(recipientName || "there");
  const safeInviter = escapeHtml(inviterName || "A MngWell member");
  const safeGroup = escapeHtml(groupName || "Family Group");
  const appUrl = String(process.env.APP_URL || "https://mngwell.xyz").replace(/\/$/, "");
  return sendEmail({
    to,
    subject: `${safeInviter} invited you to a MngWell Family Group`,
    html: `<div style="font-family:Arial,sans-serif;color:#071A42;max-width:560px;margin:0 auto;padding:28px;border:1px solid #DDE7FF;border-radius:16px"><h1 style="font-size:24px;margin:0 0 16px">You have a Family Group invitation</h1><p style="color:#536078">Hi ${safeRecipient}, ${safeInviter} invited you to join <strong>${safeGroup}</strong> on MngWell.</p><p style="color:#536078">You will only see folders and papers that the group owner chooses to share with you. Sign in to accept or decline this invitation.</p><p style="margin:24px 0"><a href="${appUrl}/dashboard" style="display:inline-block;padding:12px 18px;border-radius:10px;background:#1557E8;color:#fff;text-decoration:none;font-weight:700">Open MngWell</a></p><p style="color:#747B89;font-size:13px">If you did not expect this invitation, you can ignore this email.</p></div>`,
  });
}

export async function sendInvoiceEmail({ to, userName, invoiceId, planId }) {
  const planName = planId === "premium" ? "Premium Plan" : "Free Plan";
  return sendEmail({
    to,
    subject: `MngWell Invoice ${invoiceId} — ${planName} Confirmed`,
    html: `
      <div style="font-family:Inter,Arial,sans-serif;color:#171C28;max-width:560px;margin:0 auto;padding:24px;border:1px solid #E7EAF0;border-radius:12px;">
        <h2 style="color:#071A42;margin:0 0 12px;">MngWell Plan & Invoice Confirmation</h2>
        <p style="margin:0 0 12px;">Hi ${userName || "there"},</p>
        <p style="margin:0 0 16px;">Your payment has been confirmed and your account is now associated with the <strong>${planName}</strong>.</p>
        <div style="background:#F8F9FC;border:1px solid #E7EAF0;border-radius:8px;padding:12px 16px;margin-bottom:16px;">
          <p style="margin:0;color:#071A42;"><strong>Invoice ID:</strong> ${invoiceId}</p>
          <p style="margin:4px 0 0;color:#071A42;"><strong>Plan:</strong> ${planName}</p>
        </div>
        <p style="color:#747B89;font-size:13px;margin:0;">Thank you for using MngWell.</p>
      </div>
    `,
  });
}
