// Actions on a live call. Each one asks Twilio to do something and records
// it as "pending"; the page shows the new status only after Twilio confirms
// it through /api/voice/status (or when Twilio fetches the new TwiML).

import { env } from "./env";
import { errorText, hangUp, tw, url } from "./twilio";
import { getCall, log, updateCall, type CallState, type OperatorAction } from "./state";

export class ActionError extends Error {}

/** The conference SID comes with the first conference event; look it up if it hasn't arrived yet. */
async function conferenceSid(call: CallState): Promise<string> {
  if (call.conferenceSid) return call.conferenceSid;
  const list = await tw().conferences.list({ friendlyName: call.conferenceName, status: "in-progress", limit: 1 });
  if (!list[0]) throw new ActionError("Conference not found: is the call still active?");
  await updateCall(call.id, { conferenceSid: list[0].sid });
  return list[0].sid;
}

function twiml(name: string, call: CallState): string {
  return url(`/api/voice/twiml/${name}`, { callId: call.id });
}

/** Put the caller (A) on hold: hold music instead of B's voice. Mute is not enough, a muted caller still hears. */
export async function holdCaller(call: CallState, opts: { thenWarn?: boolean } = {}): Promise<void> {
  if (call.ended || call.caller === "ended") throw new ActionError("The call has already ended");
  const sid = await conferenceSid(call);
  await updateCall(call.id, { warnAfterHold: !!opts.thenWarn });
  await tw()
    .conferences(sid)
    .participants(call.callerSid)
    .update({ hold: true, holdUrl: twiml("hold-music", call), holdMethod: "POST" });
  await log(call.id, opts.thenWarn ? "Hold requested (warning follows)" : "Hold requested");
}

/** Send B to the recorded warning. Only after the hold is confirmed, so the caller never hears it. */
export async function warnProtected(call: CallState): Promise<void> {
  if (call.caller !== "held") throw new ActionError("Hold the caller first: the warning plays only while the caller is on hold");
  if (!call.protectedSid || call.protected === "ended") throw new ActionError(`${env.protectedName}'s phone is not connected`);
  await tw().calls(call.protectedSid).update({ url: twiml("warn", call), method: "POST" });
  await log(call.id, "Warning requested for the protected person");
}

/** Take the caller off hold and bring B back into the conference. */
export async function reconnect(call: CallState): Promise<void> {
  if (call.ended || call.caller === "ended") throw new ActionError("The caller has already hung up");
  const sid = await conferenceSid(call);
  if (call.protectedSid && call.protected !== "connected" && call.protected !== "ended") {
    await tw().calls(call.protectedSid).update({ url: twiml("join", call), method: "POST" });
  }
  if (call.caller === "held") {
    await tw().conferences(sid).participants(call.callerSid).update({ hold: false });
  }
  await log(call.id, "Reconnect requested");
}

/** End both legs and the conference. */
export async function endAll(call: CallState, reason: string): Promise<void> {
  await updateCall(call.id, { endReason: reason });
  await Promise.all([hangUp(call.callerSid), hangUp(call.protectedSid)]);
  if (call.conferenceSid) {
    await tw().conferences(call.conferenceSid).update({ status: "completed" }).catch(() => undefined);
  }
  await log(call.id, `End requested (${reason})`);
}

/** End the caller; B hears a short message (ended / connecting to the caregiver) instead of a click. */
export async function endCallerAndTell(call: CallState, next: "ended" | "ended-timeout" | "caregiver"): Promise<void> {
  if (call.protectedSid && call.protected !== "ended") {
    // Redirect B first: it leaves the conference, so ending A cannot drop B.
    await tw().calls(call.protectedSid).update({ url: twiml(next, call), method: "POST" });
  }
  await hangUp(call.callerSid);
  await log(call.id, `Caller disconnected, protected person -> ${next}`);
}

/** Operator buttons (stage 3), with protection against double clicks. */
export async function operatorAction(callId: string, action: OperatorAction): Promise<CallState> {
  const call = await getCall(callId);
  if (!call) throw new ActionError("Call not found");
  try {
    await updateCall(callId, { pending: { action, at: Date.now() }, lastError: null });
    if (action === "hold") await holdCaller(call);
    else if (action === "warn") await warnProtected(call);
    else if (action === "reconnect") await reconnect(call);
    else await endAll(call, "operator");
  } catch (err) {
    const message = errorText(err);
    await updateCall(callId, { pending: null, lastError: `${action}: ${message}` });
    await log(callId, `Operator ${action} failed: ${message}`);
    throw err instanceof ActionError ? err : new ActionError(message);
  }
  return (await getCall(callId))!;
}
