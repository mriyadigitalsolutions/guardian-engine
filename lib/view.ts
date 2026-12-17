// What the pages see. The caregiver's view is deliberately smaller than the operator's.

import { env } from "./env";
import { getLog, getPhrases, type CallState } from "./state";

export async function operatorView(call: CallState) {
  const [transcript, events] = await Promise.all([getPhrases(call.id), getLog(call.id, 40)]);
  return {
    ...call,
    protectedName: env.protectedName,
    caregiverName: env.caregiverName,
    transcript,
    events,
    now: Date.now(),
  };
}
export type OperatorView = Awaited<ReturnType<typeof operatorView>>;

export async function caregiverView(call: CallState) {
  const last = await getPhrases(call.id, 1);
  return {
    protectedName: env.protectedName,
    protectedPhone: process.env.PROTECTED_PERSON_PHONE ?? "",
    caregiverName: env.caregiverName,
    from: call.from,
    claimedIdentity: call.risk?.claimedIdentity ?? "",
    reasons: call.risk?.reasons ?? [],
    lastPhrase: last[0]?.text ?? "",
    caller: call.caller,
    protected: call.protected,
    heldAt: call.heldAt || null,
    deadlineAt: call.deadlineAt ?? null,
    decision: call.decision ?? null,
    ended: !!call.ended,
    now: Date.now(),
  };
}
export type CaregiverView = Awaited<ReturnType<typeof caregiverView>>;
