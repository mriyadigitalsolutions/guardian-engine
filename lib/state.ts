// Call state in Upstash Redis. Vercel functions keep nothing between
// requests, so everything the next webhook needs lives here.
//
// Keys (all expire after a day, nothing is kept longer):
//   call:<id>             hash, see CallState
//   call:<id>:transcript  list of final caller phrases
//   call:<id>:log         list of short event lines for the operator page
//   sid:<CallSid>         -> call id, for both legs
//   token:<token>         -> call id, the caregiver's decision link
//   calls:current         -> id of the latest call (operator page)

import { Redis } from "@upstash/redis";
import type { Decision as RiskDecision } from "./risk/policy";

export const TTL_SECONDS = 24 * 60 * 60;

let client: Redis | null = null;
export function redis(): Redis {
  if (client) return client;
  // Vercel Marketplace adds KV_REST_API_*; a direct Upstash setup uses UPSTASH_REDIS_REST_*.
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("Missing KV_REST_API_URL / KV_REST_API_TOKEN for Upstash Redis");
  client = new Redis({ url, token });
  return client;
}

/** Caller (phone A) as seen by the conference. */
export type CallerLeg = "waiting" | "connected" | "held" | "ended";
/** Protected person (phone B). */
export type ProtectedLeg =
  | "dialing"
  | "ringing"
  | "connected" // in the conference, talking to A
  | "warning" // hearing the recorded warning
  | "waiting" // "we have notified your family", soft music
  | "with_caregiver" // being connected to the caregiver
  | "ended";

export type OperatorAction = "hold" | "warn" | "reconnect" | "end";
export type CaregiverAction = "end" | "talk" | "reconnect";

export interface Pending {
  action: OperatorAction | CaregiverAction;
  at: number;
}

export interface RiskState extends RiskDecision {
  claimedIdentity: string;
  evidence: string;
  at: number;
}

export interface DecisionState {
  action: CaregiverAction;
  by: "caregiver" | "timeout";
  at: number;
  /** sent: Twilio accepted the request; confirmed: Twilio reported the result. */
  status: "sending" | "sent" | "confirmed" | "failed";
  error?: string;
}

export interface CallState {
  id: string; // = CallSid of the caller's leg (A)
  createdAt: number;
  from: string;
  conferenceName: string;
  conferenceSid?: string;
  callerSid: string;
  protectedSid?: string;
  caller: CallerLeg;
  protected: ProtectedLeg;
  ended?: boolean;
  endedAt?: number;
  endReason?: string;
  heldAt?: number;
  /** Operator button waiting for Twilio's confirmation. */
  pending?: Pending | null;
  lastError?: string | null;
  /** After the hold is confirmed, send B to the warning (HIGH flow or "Hold + Warn"). */
  warnAfterHold?: boolean;
  partial?: string;
  transcription?: "off" | "on" | "error" | "stopped";
  analysis?: "idle" | "ok" | "unavailable";
  risk?: RiskState;
  highAt?: number;
  token?: string;
  decisionUrl?: string;
  sms?: "sent" | "failed" | "not_configured";
  deadlineAt?: number;
  decision?: DecisionState;
}

const callKey = (id: string) => `call:${id}`;

export async function createCall(state: CallState): Promise<void> {
  const r = redis();
  await r
    .pipeline()
    .hset(callKey(state.id), state as unknown as Record<string, unknown>)
    .expire(callKey(state.id), TTL_SECONDS)
    .set(`sid:${state.callerSid}`, state.id, { ex: TTL_SECONDS })
    .set("calls:current", state.id, { ex: TTL_SECONDS })
    .exec();
}

export async function getCall(id: string): Promise<CallState | null> {
  const data = await redis().hgetall<Record<string, unknown>>(callKey(id));
  if (!data || !data.id) return null;
  return data as unknown as CallState;
}

/** Update single fields. Each field is written atomically, so parallel webhooks don't overwrite each other. */
export async function updateCall(id: string, fields: Partial<CallState>): Promise<void> {
  const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  if (Object.keys(clean).length) await redis().hset(callKey(id), clean);
}

export async function linkSid(callSid: string, id: string): Promise<void> {
  await redis().set(`sid:${callSid}`, id, { ex: TTL_SECONDS });
}

export async function callIdForSid(callSid: string): Promise<string | null> {
  return redis().get<string>(`sid:${callSid}`);
}

export async function currentCallId(): Promise<string | null> {
  return redis().get<string>("calls:current");
}

export async function addPhrase(id: string, text: string): Promise<void> {
  const key = `${callKey(id)}:transcript`;
  await redis().pipeline().rpush(key, JSON.stringify({ t: Date.now(), text })).expire(key, TTL_SECONDS).exec();
}

export interface Phrase {
  t: number;
  text: string;
}

export async function getPhrases(id: string, last = 0): Promise<Phrase[]> {
  const raw = await redis().lrange<Phrase | string>(`${callKey(id)}:transcript`, last ? -last : 0, -1);
  return raw.map((p) => (typeof p === "string" ? (JSON.parse(p) as Phrase) : p));
}

export async function log(id: string, line: string): Promise<void> {
  const key = `${callKey(id)}:log`;
  const stamp = new Date().toISOString().slice(11, 19);
  console.log(`[call ${id.slice(-6)}] ${line}`);
  await redis().pipeline().rpush(key, `${stamp} ${line}`).ltrim(key, -200, -1).expire(key, TTL_SECONDS).exec();
}

export async function getLog(id: string, last = 50): Promise<string[]> {
  return redis().lrange<string>(`${callKey(id)}:log`, -last, -1);
}

/** One-shot flag: true only for the first caller. Used for "HIGH once per call" and "first decision wins". */
export async function once(id: string, name: string): Promise<boolean> {
  const ok = await redis().set(`once:${id}:${name}`, "1", { nx: true, ex: TTL_SECONDS });
  return ok === "OK";
}

export async function releaseOnce(id: string, name: string): Promise<void> {
  await redis().del(`once:${id}:${name}`);
}

/** Short lock against double clicks and parallel runs. */
export async function lock(id: string, name: string, ms: number): Promise<boolean> {
  const ok = await redis().set(`lock:${id}:${name}`, "1", { nx: true, px: ms });
  return ok === "OK";
}

/** Keep an existing lock for `ms` more milliseconds (used for "one Claude request per 2 s"). */
export async function extendLock(id: string, name: string, ms: number): Promise<void> {
  if (ms <= 0) await unlock(id, name);
  else await redis().set(`lock:${id}:${name}`, "1", { px: ms });
}

export async function unlock(id: string, name: string): Promise<void> {
  await redis().del(`lock:${id}:${name}`);
}

export async function setFlag(id: string, name: string, seconds: number): Promise<void> {
  await redis().set(`flag:${id}:${name}`, "1", { ex: seconds });
}

export async function takeFlag(id: string, name: string): Promise<boolean> {
  const v = await redis().getdel(`flag:${id}:${name}`);
  return v !== null;
}

export async function saveToken(token: string, id: string, ttlSeconds: number): Promise<void> {
  await redis().set(`token:${token}`, id, { ex: ttlSeconds });
}

export async function callIdForToken(token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  return redis().get<string>(`token:${token}`);
}
