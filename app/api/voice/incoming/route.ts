// Stage 1-2 (+4): Twilio calls this when someone dials our number.
// The caller (A) goes into a conference; then we dial the protected person (B)
// into the same conference. Live transcription of A starts here (stage 4).

import { env } from "@/lib/env";
import { createCall, linkSid, log, updateCall } from "@/lib/state";
import { errorText, forbidden, readTwilioRequest, tw, twimlResponse, url, VoiceResponse } from "@/lib/twilio";
import { speak, transcriptionHints } from "@/lib/voice";

export const maxDuration = 30;

const CONFERENCE_EVENTS = ["start", "end", "join", "leave", "hold"] as const;

export async function POST(request: Request) {
  const params = await readTwilioRequest(request);
  if (!params) return forbidden();

  const callSid = params.CallSid;
  const id = callSid; // the caller's CallSid is unique: it is our call ID
  const conferenceName = `call-${id}`;
  const twiml = new VoiceResponse();

  let protectedPhone: string;
  try {
    protectedPhone = env.protectedPhone;
    if (!env.baseUrl) throw new Error("PUBLIC_BASE_URL is empty");
  } catch (err) {
    console.error(errorText(err));
    speak(twiml, "notConfigured");
    return twimlResponse(twiml);
  }

  await createCall({
    id,
    createdAt: Date.now(),
    from: params.From ?? "",
    conferenceName,
    callerSid: callSid,
    caller: "waiting",
    protected: "dialing",
    transcription: "off",
    analysis: "idle",
  });
  await log(id, `Incoming call from ${params.From ?? "unknown"}`);

  // Stage 4: transcribe only the caller's voice.
  twiml.start().transcription({
    statusCallbackUrl: url("/api/transcription", { callId: id }),
    track: "inbound_track",
    transcriptionEngine: env.transcriptionEngine,
    languageCode: env.transcriptionLanguage,
    partialResults: true,
    hints: transcriptionHints(),
  });

  // Stage 2: A waits (hearing a ring tone) until B joins.
  const dial = twiml.dial({ timeLimit: env.callTimeLimitSeconds });
  dial.conference(
    {
      participantLabel: "caller",
      startConferenceOnEnter: false,
      endConferenceOnExit: true, // A hangs up -> everything ends
      beep: "false",
      waitUrl: url("/api/voice/twiml/ringback"),
      waitMethod: "POST",
      statusCallback: url("/api/voice/status", { callId: id }),
      statusCallbackMethod: "POST",
      statusCallbackEvent: [...CONFERENCE_EVENTS],
    },
    conferenceName,
  );

  // Dial B with instructions to join the same conference.
  try {
    const outbound = await tw().calls.create({
      to: protectedPhone,
      from: env.twilioNumber,
      url: url("/api/voice/twiml/join", { callId: id }),
      method: "POST",
      timeout: 30,
      timeLimit: env.callTimeLimitSeconds,
      statusCallback: url("/api/voice/status", { callId: id, leg: "protected" }),
      statusCallbackMethod: "POST",
      statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
    });
    await linkSid(outbound.sid, id);
    await updateCall(id, { protectedSid: outbound.sid });
    await log(id, `Dialing ${env.protectedName}`);
  } catch (err) {
    await updateCall(id, { lastError: `dial B: ${errorText(err)}`, protected: "ended" });
    await log(id, `Could not dial ${env.protectedName}: ${errorText(err)}`);
    const fail = new VoiceResponse();
    speak(fail, "unavailable");
    fail.hangup();
    return twimlResponse(fail);
  }

  return twimlResponse(twiml);
}
