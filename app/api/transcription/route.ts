// Stage 4: Twilio Real-Time Transcription posts the caller's words here.
// Final phrases are stored and analysed (stage 5); partial ones are only
// shown on the operator page.

import { after } from "next/server";
import { analyzeCall } from "@/lib/risk/engine";
import { addPhrase, getCall, log, updateCall } from "@/lib/state";
import { forbidden, readTwilioRequest } from "@/lib/twilio";

// Room for the analysis that runs after the response (Claude timeout is 5 s).
export const maxDuration = 60;

export async function POST(request: Request) {
  const params = await readTwilioRequest(request);
  if (!params) return forbidden();

  const id = new URL(request.url).searchParams.get("callId");
  const call = id ? await getCall(id) : null;
  if (!call) return new Response(null, { status: 204 });

  switch (params.TranscriptionEvent) {
    case "transcription-started":
      await updateCall(call.id, { transcription: "on" });
      await log(call.id, "Transcription started");
      break;

    case "transcription-content": {
      let text = "";
      try {
        text = (JSON.parse(params.TranscriptionData ?? "{}") as { transcript?: string }).transcript?.trim() ?? "";
      } catch {
        // Malformed payload: ignore this phrase.
      }
      if (!text) break;
      if (params.Final === "true") {
        await addPhrase(call.id, text);
        await updateCall(call.id, { partial: "" });
        after(() => analyzeCall(call.id));
      } else {
        await updateCall(call.id, { partial: text });
      }
      break;
    }

    case "transcription-error":
      await updateCall(call.id, { transcription: "error" });
      await log(call.id, `Transcription error ${params.TranscriptionErrorCode ?? ""}: ${params.TranscriptionError ?? ""}`);
      break;

    case "transcription-stopped":
      await updateCall(call.id, { transcription: "stopped", partial: "" });
      break;
  }
  return new Response(null, { status: 204 });
}
