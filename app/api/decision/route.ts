// Stage 6: the caregiver's decision page talks to this endpoint.
// GET  ?token=...                 -> what the page shows (polled once a second)
// POST {token, action}            -> End / Talk to Mom / Reconnect
// The token is the only credential: 128 random bits, valid DECISION_LINK_TTL_MINUTES.

import { decide, enforceDeadline } from "@/lib/decision";
import { callIdForToken, getCall, type CaregiverAction } from "@/lib/state";
import { caregiverView } from "@/lib/view";

const ACTIONS: CaregiverAction[] = ["end", "talk", "reconnect"];
const noStore = { "Cache-Control": "no-store" };

async function callForToken(token: string | null | undefined) {
  const id = token ? await callIdForToken(token) : null;
  const call = id ? await getCall(id) : null;
  return call && call.token === token ? call : null;
}

export async function GET(request: Request) {
  const call = await callForToken(new URL(request.url).searchParams.get("token"));
  if (!call) return Response.json({ error: "This link is invalid or has expired" }, { status: 404, headers: noStore });
  const fresh = await enforceDeadline(call);
  return Response.json({ call: await caregiverView(fresh) }, { headers: noStore });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { token?: string; action?: string };
  const action = body.action as CaregiverAction;
  if (!ACTIONS.includes(action)) return Response.json({ error: "Unknown action" }, { status: 400 });

  const call = await callForToken(body.token);
  if (!call) return Response.json({ error: "This link is invalid or has expired" }, { status: 404 });

  const result = await decide(call.id, action, "caregiver");
  if (!result.ok) {
    return Response.json(
      { error: result.error, call: result.call ? await caregiverView(result.call) : null },
      { status: result.status },
    );
  }
  return Response.json({ call: await caregiverView(result.call) });
}
