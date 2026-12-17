// Layer 3: combines rules and Claude into one decision.
// From the plan: HIGH if Claude says HIGH, or a HIGH rule matched and Claude
// says at least MEDIUM. One rule without Claude's confirmation gives MEDIUM.
// If Claude is unavailable (timeout > 5 s or error), rules decide alone.

import type { Level, RuleHit } from "./rules";
import { rulesLevel } from "./rules";
import type { ClaudeAssessment } from "./claude";

export type Action = "none" | "warn_operator" | "hold_and_alert";

export interface Decision {
  level: Level;
  action: Action;
  reasons: string[];
  source: "claude+rules" | "rules_only";
  claudeAvailable: boolean;
}

const ORDER: Record<Level, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
const max = (a: Level, b: Level): Level => (ORDER[a] >= ORDER[b] ? a : b);
const min = (a: Level, b: Level): Level => (ORDER[a] <= ORDER[b] ? a : b);

export const ACTION_FOR: Record<Level, Action> = {
  LOW: "none",
  MEDIUM: "warn_operator", // show warning on operator page, call untouched
  HIGH: "hold_and_alert", // hold caller -> warn protected person -> SMS caregiver
};

export function decide(hits: RuleHit[], claude: ClaudeAssessment | null): Decision {
  const fromRules = rulesLevel(hits);
  const anyHighRule = hits.some((h) => h.weight === "HIGH");
  const ruleReasons = [...new Set(hits.map((h) => h.reason))];

  if (!claude) {
    return {
      level: fromRules,
      action: ACTION_FOR[fromRules],
      reasons: ruleReasons,
      source: "rules_only",
      claudeAvailable: false,
    };
  }

  let level: Level;
  if (claude.level === "HIGH") level = "HIGH";
  else if (claude.level === "MEDIUM" && anyHighRule) level = "HIGH";
  // Claude says LOW or MEDIUM without a HIGH rule: rules may raise to MEDIUM at most.
  else level = max(claude.level, min(fromRules, "MEDIUM"));

  const reasons = [...new Set([...claude.reasons, ...ruleReasons])].slice(0, 4);
  return { level, action: ACTION_FOR[level], reasons, source: "claude+rules", claudeAvailable: true };
}
