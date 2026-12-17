// Runs the test set through the risk engine without phone calls.
//   npx tsx scripts/test-risk.ts          rules + policy only, free, no API key
//   npx tsx scripts/test-risk.ts --live   also calls Claude (needs ANTHROPIC_API_KEY)

import cases from "../tests/risk-cases.json";
import { matchRules, rulesLevel, type Lang, type Level } from "../lib/risk/rules";
import { decide } from "../lib/risk/policy";
import type { ClaudeAssessment } from "../lib/risk/claude";

interface Case {
  id: string;
  lang: Lang;
  title: string;
  expected: Level;
  demo?: boolean;
  /** Borderline case: shows where rules and Claude have to agree on context. */
  edge?: boolean;
  /** Levels that count as a pass, when more than one is fine. Defaults to [expected]. */
  acceptable?: Level[];
  /** Caller mixes languages: run the rules of every language. */
  mixed?: boolean;
  note?: string;
  phrases: string[];
}

const ORDER: Record<Level, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
const live = process.argv.includes("--live");
let failures = 0;

function check(ok: boolean, label: string) {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
}

const fake = (level: Level): ClaudeAssessment => ({ level, claimed_identity: "", reasons: [], evidence: "" });

// --- Policy unit checks (from the plan's rules) ---
console.log("Policy");
{
  const high = matchRules("move your money to a safe account", "en");
  const none = matchRules("your prescription is ready", "en");
  check(decide(none, fake("HIGH")).level === "HIGH", "Claude HIGH alone -> HIGH");
  check(decide(high, fake("MEDIUM")).level === "HIGH", "HIGH rule + Claude MEDIUM -> HIGH");
  check(decide(high, fake("LOW")).level === "MEDIUM", "HIGH rule + Claude LOW -> MEDIUM");
  check(decide(none, fake("LOW")).level === "LOW", "nothing -> LOW");
  check(decide(high, null).level === "MEDIUM", "one HIGH rule, Claude down -> MEDIUM");
  check(decide(high, null).source === "rules_only", "Claude down -> source rules_only");
}

// --- Test set ---
async function run() {
  const all = cases as Case[];
  for (const c of all) {
    const text = c.phrases.join(" ");
    const hits = matchRules(text, c.mixed ? undefined : c.lang);
    const rl = rulesLevel(hits);
    const ok = c.acceptable ?? [c.expected];
    const okLabel = ok.join("/");
    console.log(`\n${c.id} (${c.lang}${c.edge ? ", edge" : ""}) expected ${okLabel}, rules-only ${rl}`);
    for (const h of hits) console.log(`       hit ${h.ruleId}: "${h.match}"`);

    if (c.expected === "LOW") {
      check(ok.includes(rl), `rules alone give ${okLabel} on a normal call`);
      // Same text through every language's rules: no cross-language false alarm.
      check(ok.includes(rulesLevel(matchRules(text))), "rules of all languages stay quiet too");
      check(decide(hits, fake("LOW")).level !== "HIGH", "Claude LOW never ends in HIGH");
    } else if (c.expected === "MEDIUM") {
      check(ok.includes(decide(hits, fake("MEDIUM")).level), `Claude MEDIUM ends in ${okLabel}`);
      check(rl !== "HIGH", "rules alone do not hold the call");
    } else {
      check(ORDER[rl] >= ORDER.MEDIUM, "rules alone at least MEDIUM");
      check(decide(hits, fake("MEDIUM")).level === "HIGH", "Claude MEDIUM is enough for HIGH");
      if (c.demo) check(rl === "HIGH", "demo case: HIGH even with Claude down");
    }

    if (live) {
      const { assessWithClaude } = await import("../lib/risk/claude");
      const t0 = Date.now();
      const a = await assessWithClaude(c.phrases, hits);
      const ms = Date.now() - t0;
      const d = decide(hits, a);
      console.log(`       Claude: ${a ? a.level : "unavailable"} in ${ms} ms; final ${d.level}; ${d.reasons.join("; ")}`);
      check(ok.includes(d.level), `final level ${d.level} in ${okLabel}`);
      check(ms < 5000, "answer within 5 s");
    }
  }

  const count = (f: (c: Case) => boolean) => all.filter(f).length;
  console.log(
    `\n${all.length} cases: ` +
      (["en", "de", "ru"] as Lang[]).map((l) => `${l} ${count((c) => c.lang === l)}`).join(", ") +
      `; LOW ${count((c) => c.expected === "LOW")}, MEDIUM ${count((c) => c.expected === "MEDIUM")}, HIGH ${count((c) => c.expected === "HIGH")}; edge ${count((c) => !!c.edge)}`,
  );
  console.log(`${failures === 0 ? "All checks passed" : `${failures} check(s) failed`}`);
  process.exit(failures === 0 ? 0 : 1);
}

run();
