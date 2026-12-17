// Stage 5 (HIGH action) and stage 6 (caregiver decision and timeout).

import { env } from "./env";
import { endCallerAndTell, holdCaller, reconnect } from "./calls";
import { createDecisionLink, sendCaregiverSms, smsText } from "./sms";
import { errorText } from "./twilio";
import { getCall, log, once, releaseOnce, updateCall, type CallState, type CaregiverAction } from "./state";

/**
 * HIGH risk: runs once per call. Hold A -> (after Twilio confirms the hold)
 * warning for B -> SMS to the caregiver with the decision link.
 */
export async function onHighRisk(call: CallState): Promise<void> {
  if (call.ended || call.caller !== "connected") return;
  if (!(await once(call.id, "high"))) return;

  await updateCall(call.id, { highAt: Date.now() });
  await log(call.id, "HIGH risk: holding the caller");
  try {
    await holdCaller(call, { thenWarn: true });
  } catch (err) {
    await updateCall(call.id, { lastError: `auto hold: ${errorText(err)}` });
    await log(call.id, `Auto hold failed: ${errorText(err)}`);
    return;
  }

  const { link } = await createDecisionLink(call);
  await updateCall(call.id, { deadlineAt: Date.now() + env.caregiverTimeoutSeconds * 1000 });
  const fresh = (await getCall(call.id)) ?? call;
  await sendCaregiverSms(fresh, smsText(link, fresh.risk?.claimedIdentity ?? "", fresh.risk?.reasons[0]));
}

export type DecisionResult =
  | { ok: true; call: CallState }
  | { ok: false; status: number; error: string; call?: CallState };

/** The first decision wins; repeated clicks or a second open link change nothing. */
export async function decide(
  callId: string,
  action: CaregiverAction,
  by: "caregiver" | "timeout",
): Promise<DecisionResult> {
  const call = await getCall(callId);
  if (!call) return { ok: false, status: 404, error: "Call not found" };
  if (call.ended && !call.decision) return { ok: false, status: 409, error: "The call has already ended", call };
  if (!(await once(callId, "decision"))) {
    return { ok: false, status: 409, error: "A decision has already been made", call };
  }

  await updateCall(callId, { decision: { action, by, at: Date.now(), status: "sending" } });
  await log(callId, `Decision: ${action} (${by})`);
  try {
    if (action === "end") await endCallerAndTell(call, by === "timeout" ? "ended-timeout" : "ended");
    else if (action === "talk") await endCallerAndTell(call, "caregiver");
    else await reconnect(call);
    await updateCall(callId, { decision: { action, by, at: Date.now(), status: "sent" } });
  } catch (err) {
    const error = errorText(err);
    await updateCall(callId, { decision: { action, by, at: Date.now(), status: "failed", error } });
    await log(callId, `Decision ${action} failed: ${error}`);
    await releaseOnce(callId, "decision"); // let the caregiver try again
    return { ok: false, status: 502, error, call: (await getCall(callId)) ?? call };
  }
  return { ok: true, call: (await getCall(callId))! };
}

/**
 * No answer from the caregiver within CAREGIVER_TIMEOUT_SECONDS: end the
 * caller's leg automatically. Checked lazily on every poll of the pages and
 * on every loop of B's waiting music, so it works without a cron job.
 */
export async function enforceDeadline(call: CallState): Promise<CallState> {
  if (!call.deadlineAt || call.decision || call.ended || Date.now() < call.deadlineAt) return call;
  await decide(call.id, "end", "timeout");
  return (await getCall(call.id)) ?? call;
}
