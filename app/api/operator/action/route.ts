// Stage 3: operator buttons Hold / Warn / Reconnect / End. Protected by proxy.ts.

import { ActionError, operatorAction } from "@/lib/calls";
import { lock, unlock, type OperatorAction } from "@/lib/state";
import { operatorView } from "@/lib/view";

const ACTIONS: OperatorAction[] = ["hold", "warn", "reconnect", "end"];

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { callId?: string; action?: string };
  const action = body.action as OperatorAction;
  if (!body.callId || !ACTIONS.includes(action)) {
    return Response.json({ error: "callId and a valid action are required" }, { status: 400 });
  }

  // A second click does not reach Twilio while the first request is still running.
  if (!(await lock(body.callId, "operator", 15_000))) {
    return Response.json({ error: "The previous action is still running" }, { status: 429 });
  }
  try {
    const call = await operatorAction(body.callId, action);
    return Response.json({ call: await operatorView(call) });
  } catch (err) {
    const message = err instanceof ActionError ? err.message : "Twilio request failed";
    return Response.json({ error: message }, { status: 502 });
  } finally {
    await unlock(body.callId, "operator");
  }
}
