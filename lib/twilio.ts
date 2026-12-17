// Twilio client, webhook signature check and small TwiML helpers.

import twilio from "twilio";
import { env } from "./env";

let restClient: twilio.Twilio | null = null;

/** Lets scripts/simulate.ts replace the REST client with a recorder. Not used by the app. */
export function setTwilioClientForTests(client: unknown): void {
  restClient = client as twilio.Twilio;
}

export function tw(): twilio.Twilio {
  if (restClient) return restClient;
  // Prefer an API key (can be revoked separately); fall back to the Auth Token.
  restClient =
    env.apiKeySid && env.apiKeySecret
      ? twilio(env.apiKeySid, env.apiKeySecret, { accountSid: env.accountSid })
      : twilio(env.accountSid, env.authToken);
  return restClient;
}

export const VoiceResponse = twilio.twiml.VoiceResponse;
export type TwimlDoc = InstanceType<typeof VoiceResponse>;

/** Absolute URL of one of our endpoints, as Twilio must call it. */
export function url(path: string, query: Record<string, string> = {}): string {
  const qs = new URLSearchParams(query).toString();
  return `${env.baseUrl}${path}${qs ? `?${qs}` : ""}`;
}

export type TwilioParams = Record<string, string>;

/**
 * Reads a Twilio webhook (form POST) and checks X-Twilio-Signature with the Auth Token.
 * Returns the parameters, or null if the request is not from Twilio.
 * The URL is rebuilt from PUBLIC_BASE_URL because behind Vercel's proxy
 * request.url may differ from the address Twilio signed.
 */
export async function readTwilioRequest(request: Request): Promise<TwilioParams | null> {
  const form = await request.formData();
  const params: TwilioParams = {};
  form.forEach((value, key) => {
    if (typeof value === "string") params[key] = value;
  });

  if (env.skipSignatureCheck) return params;

  const signature = request.headers.get("x-twilio-signature");
  if (!signature) return null;
  const incoming = new URL(request.url);
  const signedUrl = `${env.baseUrl}${incoming.pathname}${incoming.search}`;
  return twilio.validateRequest(env.authToken, signature, signedUrl, params) ? params : null;
}

export function forbidden(): Response {
  return new Response("Invalid Twilio signature", { status: 403 });
}

export function twimlResponse(twiml: { toString(): string }): Response {
  return new Response(twiml.toString(), { headers: { "Content-Type": "text/xml" } });
}

/** End a call leg; works for ringing (canceled) and answered (completed) calls. Ignores "already over". */
export async function hangUp(callSid: string | undefined): Promise<void> {
  if (!callSid) return;
  try {
    await tw().calls(callSid).update({ status: "completed" });
  } catch {
    try {
      await tw().calls(callSid).update({ status: "canceled" });
    } catch {
      // The call is already finished.
    }
  }
}

/** Short readable Twilio error for the operator page. */
export function errorText(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const e = err as { message: string; code?: number };
    return e.code ? `${e.message} (Twilio ${e.code})` : e.message;
  }
  return String(err);
}
