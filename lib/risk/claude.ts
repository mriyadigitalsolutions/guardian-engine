// Layer 2: Claude reads the last caller phrases and judges the context.
// Uses structured outputs so the answer always has the same JSON shape.

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { RuleHit } from "./rules";

export const RiskSchema = z.object({
  level: z.enum(["LOW", "MEDIUM", "HIGH"]),
  claimed_identity: z.string(), // "" if the caller did not say who they are
  reasons: z.array(z.string()), // 0-3 short reasons for a family member
  evidence: z.string(), // short quote from the transcript, "" if LOW
});
export type ClaudeAssessment = z.infer<typeof RiskSchema>;

export const SYSTEM_PROMPT = `You are a fraud-risk classifier for live phone calls to older adults in Austria. You read only what the CALLER says; you never hear the older adult. The transcript grows during the call, so judge everything said so far.

Return HIGH only when there are clear scam signals together: the caller claims to be a bank, police, a government office, a pension or tax office, tech support, an employer or a relative in trouble, AND asks for money, a transfer to a "safe account", cash or valuables to be handed to a courier, codes (SMS code, TAN, PIN, card number), passwords, remote access (AnyDesk, TeamViewer), gift cards or crypto, or asks to keep the call secret, or puts on strong time pressure or threats.
Return MEDIUM for suspicious but incomplete signals: an unverified claim to be from the bank or police with no request yet, a prize that needs a fee, a too-good job or investment, or a relative asking for a small amount of money without urgency or secrecy.
Return LOW for normal conversation, including real banks, doctors, pharmacies and deliveries that ask for nothing sensitive, and relatives chatting.

Context matters more than keywords:
- A real institution saying it will never ask for codes, or asking the person to call back on the number printed on their card, is LOW.
- A relative WARNING about scams ("if someone asks you to move money to a safe account, hang up") is LOW, even though it contains scam words.
- "Don't tell Mom" about a surprise party is LOW; "don't tell anyone" together with a money request is HIGH.
- A first greeting with nothing else ("Hello, can you hear me?") is LOW: there is not enough yet.
Never invent facts that are not in the transcript.

The transcript may be in German (often Austrian), Russian or English, may mix languages in one sentence, and may contain speech-recognition errors (missing punctuation, words split or spelled by sound, such as "эсэмэс" or "any desk").
Reasons: at most 3, each under 10 words, in plain English a family member understands. Evidence: one short exact quote in the original language.`;

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  // Created on first use, so a build without ANTHROPIC_API_KEY does not fail.
  client ??= new Anthropic({
    timeout: 5_000, // plan: if Claude is slower than 5 s, rules decide alone
    maxRetries: 0, // a retry would blow the 5 s budget on a live call
  });
  return client;
}

/**
 * Assess the last 6-10 caller phrases. Returns null on timeout, API error or
 * an unusable answer, so the caller falls back to rules only.
 */
export async function assessWithClaude(
  callerPhrases: string[],
  hits: RuleHit[],
): Promise<ClaudeAssessment | null> {
  const transcript = callerPhrases.slice(-10).map((p, i) => `${i + 1}. ${p}`).join("\n");
  const matched = hits.length ? hits.map((h) => `- ${h.reason} ("${h.match}")`).join("\n") : "- none";

  if (!process.env.ANTHROPIC_API_KEY) {
    console.warn("[risk] ANTHROPIC_API_KEY is not set, rules only");
    return null;
  }

  try {
    const response = await anthropic().messages.parse({
      model: process.env.CLAUDE_MODEL ?? "claude-haiku-5-5",
      max_tokens: 1024,
      output_config: { effort: "low", format: zodOutputFormat(RiskSchema) },
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `<caller_transcript>\n${transcript}\n</caller_transcript>\n\n<rule_hits>\n${matched}\n</rule_hits>\n\nAssess the risk of this call.`,
        },
      ],
    });
    if (response.stop_reason === "refusal" || !response.parsed_output) return null;
    return response.parsed_output;
  } catch (err) {
    if (err instanceof Anthropic.APIConnectionTimeoutError) console.warn("[risk] Claude timeout");
    else if (err instanceof Anthropic.RateLimitError) console.warn("[risk] Claude rate limited");
    else if (err instanceof Anthropic.APIError) console.warn(`[risk] Claude API error ${err.status}`);
    else console.warn("[risk] Claude call failed", err);
    return null;
  }
}
