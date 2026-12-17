// Call state for the operator page, polled once a second.
// /api/calls/current returns the latest call. Protected by proxy.ts.

import { enforceDeadline } from "@/lib/decision";
import { currentCallId, getCall } from "@/lib/state";
import { operatorView } from "@/lib/view";

export async function GET(_request: Request, ctx: RouteContext<"/api/calls/[id]">) {
  const { id: raw } = await ctx.params;
  const id = raw === "current" ? await currentCallId() : raw;
  const call = id ? await getCall(id) : null;
  if (!call) return Response.json({ call: null }, { headers: { "Cache-Control": "no-store" } });
  const fresh = await enforceDeadline(call);
  return Response.json({ call: await operatorView(fresh) }, { headers: { "Cache-Control": "no-store" } });
}
