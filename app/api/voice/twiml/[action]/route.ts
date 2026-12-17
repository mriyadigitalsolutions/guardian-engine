// TwiML documents Twilio fetches while a call is running: B joining the
// conference, the warning, waiting music, final messages. Fetching one of
// them is also Twilio's confirmation that the redirect really happened.

import { env } from "@/lib/env";
import { enforceDeadline } from "@/lib/decision";
import { getCall, log, updateCall, type CallState } from "@/lib/state";
import { forbidden, readTwilioRequest, twimlResponse, url, VoiceResponse, type TwimlDoc } from "@/lib/twilio";
import { RINGBACK, speak, WAIT_MUSIC } from "@/lib/voice";

export const maxDuration = 30;

type Handler = (call: CallState, twiml: TwimlDoc) => Promise<void> | void;

const statusUrl = (call: CallState) => url("/api/voice/status", { callId: call.id });

const HANDLERS: Record<string, Handler> = {
  // B answers (or comes back after Reconnect) and joins A's conference.
  join(call, twiml) {
    twiml.dial({ timeLimit: env.callTimeLimitSeconds }).conference(
      {
        participantLabel: "protected",
        startConferenceOnEnter: true,
        // B must be able to leave for the warning without ending the conference;
        // B hanging up is handled through its call status instead.
        endConferenceOnExit: false,
        beep: "false",
        statusCallback: statusUrl(call),
        statusCallbackMethod: "POST",
        statusCallbackEvent: ["start", "end", "join", "leave", "hold"],
      },
      call.conferenceName,
    );
  },

  // What A hears while waiting for B to answer.
  ringback(_call, twiml) {
    twiml.play({ loop: 0 }, url(RINGBACK));
  },

  // What A hears on hold. Loops until the hold ends.
  "hold-music"(_call, twiml) {
    twiml.play({ loop: 0 }, url(WAIT_MUSIC));
  },

  // Stage 3: B hears the warning, then waits.
  async warn(call, twiml) {
    await updateCall(call.id, { protected: "warning", pending: call.pending?.action === "warn" ? null : call.pending });
    await log(call.id, "Protected person hears the warning");
    speak(twiml, "warning");
    twiml.redirect({ method: "POST" }, url("/api/voice/twiml/wait", { callId: call.id }));
  },

  async wait(call, twiml) {
    await updateCall(call.id, { protected: "waiting" });
    speak(twiml, "wait");
    twiml.redirect({ method: "POST" }, url("/api/voice/twiml/wait-loop", { callId: call.id }));
  },

  // ~12 s of soft music per loop. Each loop also checks the caregiver's
  // deadline, so the 90 s timeout works without a cron job.
  async "wait-loop"(call, twiml) {
    const fresh = await enforceDeadline(call);
    if (fresh.decision && fresh.decision.status !== "failed") {
      // A decision redirected this call already; this loop is a leftover.
      twiml.pause({ length: 1 });
      return;
    }
    twiml.play(url(WAIT_MUSIC));
    twiml.redirect({ method: "POST" }, url("/api/voice/twiml/wait-loop", { callId: call.id }));
  },

  ended(_call, twiml) {
    speak(twiml, "ended");
    twiml.hangup();
  },

  "ended-timeout"(_call, twiml) {
    speak(twiml, "endedTimeout");
    twiml.hangup();
  },

  // "Talk to Mom": B is connected to the caregiver's phone.
  async caregiver(call, twiml) {
    await updateCall(call.id, { protected: "with_caregiver" });
    if (!env.caregiverPhone) {
      speak(twiml, "caregiverUnreachable");
      twiml.hangup();
      return;
    }
    speak(twiml, "connectingCaregiver");
    twiml.dial({ callerId: env.twilioNumber, timeout: 30 }, env.caregiverPhone);
    speak(twiml, "caregiverUnreachable");
    twiml.hangup();
  },

  "caller-left"(_call, twiml) {
    speak(twiml, "callerLeft");
    twiml.hangup();
  },

  unavailable(_call, twiml) {
    speak(twiml, "unavailable");
    twiml.hangup();
  },
};

export async function POST(request: Request, ctx: RouteContext<"/api/voice/twiml/[action]">) {
  const params = await readTwilioRequest(request);
  if (!params) return forbidden();

  const { action } = await ctx.params;
  const handler = HANDLERS[action];
  const id = new URL(request.url).searchParams.get("callId");
  const call = id ? await getCall(id) : null;
  const twiml = new VoiceResponse();

  if (!handler) return new Response("Unknown TwiML action", { status: 404 });
  if (!call) {
    // Music endpoints still work; everything else ends politely.
    if (action === "ringback" || action === "hold-music") await handler({} as CallState, twiml);
    else twiml.hangup();
    return twimlResponse(twiml);
  }

  await handler(call, twiml);
  return twimlResponse(twiml);
}
