// Stage 5 orchestration: runs on every new final caller phrase.
// Rules (instant) + Claude (1-2 s, 5 s timeout) -> policy -> action.
// At most one Claude request per call every 2 seconds; a phrase that
// arrives meanwhile marks the call "dirty" and is picked up right after.

import { onHighRisk } from "../decision";
import { extendLock, getCall, getPhrases, lock, log, setFlag, takeFlag, updateCall } from "../state";
import { assessWithClaude } from "./claude";
import { decide } from "./policy";
import { matchRules } from "./rules";

const MIN_INTERVAL_MS = 2_000;
const MAX_ROUNDS = 4; // stay well inside the function's time limit

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function analyzeCall(callId: string): Promise<void> {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    // Held for the whole run (Claude may take up to 5 s), then trimmed to the 2 s window.
    if (!(await lock(callId, "risk", 15_000))) {
      // Another run is in its 2-second window: leave a note for it.
      await setFlag(callId, "risk-dirty", 30);
      return;
    }
    const started = Date.now();
    try {
      await analyzeOnce(callId);
    } finally {
      await extendLock(callId, "risk", MIN_INTERVAL_MS - (Date.now() - started));
    }
    if (!(await takeFlag(callId, "risk-dirty"))) return;
    // New phrases came in while we were busy: wait out the 2 s window, then go again.
    await sleep(Math.max(0, MIN_INTERVAL_MS - (Date.now() - started)) + 50);
  }
}

async function analyzeOnce(callId: string): Promise<void> {
  const call = await getCall(callId);
  // Paused while the caller is on hold or the call is over (plan, stage 5 step 7).
  if (!call || call.ended || call.caller === "held" || call.caller === "ended") return;

  const phrases = (await getPhrases(callId, 10)).map((p) => p.text);
  if (!phrases.length) return;

  // All languages at once: callers may switch or mix languages; rules match requests, not topics.
  const hits = matchRules(phrases.join(" "));
  const claude = await assessWithClaude(phrases, hits);
  const decision = decide(hits, claude);

  await updateCall(callId, {
    analysis: claude ? "ok" : "unavailable",
    risk: {
      ...decision,
      claimedIdentity: claude?.claimed_identity ?? "",
      evidence: claude?.evidence || hits[0]?.match || "",
      at: Date.now(),
    },
  });

  const prev = call.risk?.level;
  if (prev !== decision.level) {
    await log(
      callId,
      `Risk ${decision.level} (${decision.source}${claude ? "" : ", Claude unavailable"}): ${decision.reasons.join("; ") || "no signals"}`,
    );
  }

  if (decision.level === "HIGH") {
    const fresh = await getCall(callId);
    if (fresh) await onHighRisk(fresh);
  }
}
