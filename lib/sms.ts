// Stage 6: one-time decision link for the caregiver and the SMS with it.

import { randomBytes } from "node:crypto";
import { env } from "./env";
import { errorText, tw, url } from "./twilio";
import { log, saveToken, updateCall, type CallState } from "./state";

/** 128-bit random token, URL-safe. */
export function newToken(): string {
  return randomBytes(16).toString("base64url");
}

export async function createDecisionLink(call: CallState): Promise<{ token: string; link: string }> {
  const token = newToken();
  await saveToken(token, call.id, env.decisionLinkTtlMinutes * 60);
  const link = url(`/d/${token}`);
  await updateCall(call.id, { token, decisionUrl: link });
  return { token, link };
}

/** Short text, no transcript details (plan, stage 6 step 2). */
export function smsText(link: string, claimedIdentity: string, reason: string | undefined): string {
  const who = claimedIdentity ? `The caller claims to be ${claimedIdentity.replace(/\.$/, "")}` : "";
  const why = reason ? reason.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase()) : "";
  const detail = who && why ? `${who} and ${why}.` : who ? `${who}.` : why ? `${why[0].toUpperCase()}${why.slice(1)}.` : "";
  return `Guardian: suspicious call to ${env.protectedName}. ${detail} The call is paused. Decide: ${link}`.replace(/\s+/g, " ");
}

export async function sendCaregiverSms(call: CallState, body: string): Promise<boolean> {
  if (!env.caregiverPhone) {
    await updateCall(call.id, { sms: "not_configured" });
    await log(call.id, "SMS skipped: CAREGIVER_PHONE is not set (link is on the operator page)");
    return false;
  }
  try {
    const msg = await tw().messages.create({ from: env.twilioNumber, to: env.caregiverPhone, body });
    await updateCall(call.id, { sms: "sent" });
    await log(call.id, `SMS sent to caregiver (${msg.sid})`);
    return true;
  } catch (err) {
    await updateCall(call.id, { sms: "failed" });
    await log(call.id, `SMS failed: ${errorText(err)} (link is on the operator page)`);
    return false;
  }
}
