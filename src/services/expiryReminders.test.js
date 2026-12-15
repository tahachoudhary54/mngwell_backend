import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  isUserAllowedForWhatsAppReminders,
  isWhatsAppPlanEligible,
} from "./expiryReminders.js";

const originalAutoReminders = process.env.WHATSAPP_AUTO_REMINDERS;
const originalAllowlist = process.env.WHATSAPP_TEST_ALLOWLIST_EMAILS;

after(() => {
  if (originalAutoReminders === undefined) delete process.env.WHATSAPP_AUTO_REMINDERS;
  else process.env.WHATSAPP_AUTO_REMINDERS = originalAutoReminders;
  if (originalAllowlist === undefined) delete process.env.WHATSAPP_TEST_ALLOWLIST_EMAILS;
  else process.env.WHATSAPP_TEST_ALLOWLIST_EMAILS = originalAllowlist;
});

test("WhatsApp reminder eligibility always requires an active Premium user", () => {
  process.env.WHATSAPP_TEST_ALLOWLIST_EMAILS =
    " free@example.com, PREMIUM-TEST@example.com ";

  process.env.WHATSAPP_AUTO_REMINDERS = "true";
  assert.equal(
    isWhatsAppPlanEligible({ planId: "free", status: "active" }),
    false,
    "Free plan is not eligible for WhatsApp reminders"
  );
  assert.equal(
    isUserAllowedForWhatsAppReminders({
      email: "free@example.com",
      planId: "free",
      status: "active",
    }),
    false,
    "Allowlisting a Free user must not grant eligibility"
  );
  assert.equal(
    isUserAllowedForWhatsAppReminders({
      email: "free-unlisted@example.com",
      planId: "free",
      status: "active",
    }),
    false,
    "An unlisted Free user must not be eligible"
  );
  assert.equal(
    isUserAllowedForWhatsAppReminders({
      email: "premium@example.com",
      planId: "premium",
      status: "active",
    }),
    true,
    "An unlisted Premium user is eligible when production auto reminders are enabled"
  );

  process.env.WHATSAPP_AUTO_REMINDERS = "false";
  assert.equal(
    isUserAllowedForWhatsAppReminders({
      email: "premium-test@example.com",
      planId: "premium",
      status: "active",
    }),
    true,
    "An allowlisted Premium user may bypass the production auto-send flag"
  );
  assert.equal(
    isUserAllowedForWhatsAppReminders({
      email: "premium@example.com",
      planId: "premium",
      status: "active",
    }),
    false,
    "An unlisted Premium user remains gated by the production auto-send flag"
  );

  process.env.WHATSAPP_AUTO_REMINDERS = "true";
  assert.equal(
    isUserAllowedForWhatsAppReminders({
      email: "premium-test@example.com",
      planId: "premium",
      status: "suspended",
    }),
    false,
    "Suspended Premium users are not eligible, including allowlisted users"
  );
});
