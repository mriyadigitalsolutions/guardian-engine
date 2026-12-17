// Twilio events: conference (join / leave / hold / unhold / start / end)
// and the protected person's call status. This is where pending actions
// become confirmed, so pages never show a success Twilio did not report.

import { hangUp, forbidden, readTwilioRequest, tw, url } from "@/lib/twilio";
import { warnProtected } from "@/lib/calls";
import { getCall, log, updateCall, type CallState } from "@/lib/state";

export const maxDuration = 30;

export async function POST(request: Request) {
  const params = await readTwilioRequest(request);
  if (!params) return forbidden();

  const id = new URL(request.url).searchParams.get("callId");
  const call = id ? await getCall(id) : null;
  if (!call) return new Response(null, { status: 204 });

  try {
    if (params.StatusCallbackEvent) await onConferenceEvent(call, params);
    else if (params.CallStatus) await onProtectedCallStatus(call, params);
  } catch (err) {
    console.error("[status]", err);
    await log(call.id, `Error handling Twilio event: ${String(err)}`);
  }
  return new Response(null, { status: 204 });
}

function who(call: CallState, p: Record<string, string>): "caller" | "protected" | null {
  if (p.ParticipantLabel === "caller" || p.CallSid === call.callerSid) return "caller";
  if (p.ParticipantLabel === "protected" || (call.protectedSid && p.CallSid === call.protectedSid)) return "protected";
  return null;
}

async function onConferenceEvent(call: CallState, p: Record<string, string>) {
  const event = p.StatusCallbackEvent;
  const leg = who(call, p);
  const pending = call.pending?.action;

  switch (event) {
    case "conference-start":
      await updateCall(call.id, { conferenceSid: p.ConferenceSid });
      await log(call.id, "Conference started: both phones connected");
      break;

    case "conference-end":
      await log(call.id, `Conference ended (${p.ReasonConferenceEnded ?? "unknown"})`);
      break;

    case "participant-join":
      if (p.ConferenceSid && !call.conferenceSid) await updateCall(call.id, { conferenceSid: p.ConferenceSid });
      if (leg === "caller") {
        await updateCall(call.id, { caller: call.protected === "connected" ? "connected" : "waiting" });
      } else if (leg === "protected") {
        const fields: Partial<CallState> = { protected: "connected" };
        if (call.caller === "waiting") fields.caller = "connected";
        if (pending === "reconnect" && call.caller !== "held") fields.pending = null;
        if (call.decision?.action === "reconnect" && call.caller !== "held") {
          fields.decision = { ...call.decision, status: "confirmed" };
        }
        await updateCall(call.id, fields);
        await log(call.id, "Protected person joined the conference");
      }
      break;

    case "participant-hold":
      if (leg === "caller") {
        await updateCall(call.id, {
          caller: "held",
          heldAt: Date.now(),
          pending: pending === "hold" ? null : call.pending,
        });
        await log(call.id, "Caller is on hold (confirmed by Twilio)");
        if (call.warnAfterHold) {
          await updateCall(call.id, { warnAfterHold: false });
          const fresh = await getCall(call.id);
          if (fresh) await warnProtected(fresh);
        }
      }
      break;

    case "participant-unhold":
      if (leg === "caller") {
        const fresh = (await getCall(call.id))!;
        const fields: Partial<CallState> = { caller: "connected", heldAt: 0 };
        // Reconnect is confirmed when the caller is off hold and B is back in the room.
        if (fresh.protected === "connected") {
          if (pending === "reconnect") fields.pending = null;
          if (fresh.decision?.action === "reconnect") fields.decision = { ...fresh.decision, status: "confirmed" };
        }
        await updateCall(call.id, fields);
        await log(call.id, "Caller is off hold");
      }
      break;

    case "participant-leave":
      if (leg === "caller") await onCallerLeft(call);
      else if (leg === "protected") {
        // B leaves either because we redirected it (warning, caregiver) or because B hung up;
        // the second case arrives as call status "completed".
        await log(call.id, "Protected person left the conference");
      }
      break;
  }
}

async function onCallerLeft(call: CallState) {
  const fresh = (await getCall(call.id)) ?? call;
  const fields: Partial<CallState> = { caller: "ended" };
  if (fresh.decision && (fresh.decision.action === "end" || fresh.decision.action === "talk")) {
    fields.decision = { ...fresh.decision, status: "confirmed" };
  }
  if (fresh.pending?.action === "end") fields.pending = null;
  await updateCall(call.id, fields);
  await log(call.id, "Caller left the call");

  // Caller hung up on their own while B is waiting outside the conference: tell B.
  const bOutside = fresh.protected === "warning" || fresh.protected === "waiting";
  if (!fresh.decision && bOutside && fresh.protectedSid) {
    await tw()
      .calls(fresh.protectedSid)
      .update({ url: url("/api/voice/twiml/caller-left", { callId: call.id }), method: "POST" })
      .catch(() => undefined);
  }
  // B never answered or is still ringing: stop dialing.
  if (fresh.protected === "dialing" || fresh.protected === "ringing") await hangUp(fresh.protectedSid);
  if (fresh.protected === "connected" || fresh.protected === "dialing" || fresh.protected === "ringing") {
    await markEnded(call.id, "caller hung up");
  }
}

async function onProtectedCallStatus(call: CallState, p: Record<string, string>) {
  const status = p.CallStatus;
  if (status === "ringing") {
    if (call.protected === "dialing") await updateCall(call.id, { protected: "ringing" });
    await log(call.id, "Protected person's phone is ringing");
    return;
  }
  if (status === "in-progress") {
    await log(call.id, "Protected person answered");
    return;
  }
  if (["completed", "busy", "no-answer", "failed", "canceled"].includes(status)) {
    await updateCall(call.id, { protected: "ended" });
    await log(call.id, `Protected person's call ${status}`);
    // B is gone: the caller has nobody to talk to.
    const fresh = (await getCall(call.id)) ?? call;
    if (fresh.caller !== "ended") {
      if (status !== "completed") {
        // B never picked up: tell A politely, then hang up.
        await tw()
          .calls(fresh.callerSid)
          .update({ url: url("/api/voice/twiml/unavailable", { callId: call.id }), method: "POST" })
          .catch(() => hangUp(fresh.callerSid));
      } else {
        await hangUp(fresh.callerSid);
      }
    }
    await markEnded(call.id, fresh.endReason ?? `protected ${status}`);
  }
}

async function markEnded(id: string, reason: string) {
  const call = await getCall(id);
  if (!call || call.ended) return;
  await updateCall(id, { ended: true, endedAt: Date.now(), endReason: call.endReason ?? reason, pending: null });
  await log(id, `Call finished (${call.endReason ?? reason})`);
}
