"use client";

// Stage 6: the caregiver's mobile decision page, opened from the SMS link.
// Shows who is calling, why it looks suspicious and how long the pause has
// lasted; three big buttons decide. The result is shown only after Twilio
// confirms it.

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { CaregiverView } from "@/lib/view";

type Action = "end" | "talk" | "reconnect";

function clock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function DecisionPage() {
  const { token } = useParams<{ token: string }>();
  const [call, setCall] = useState<CaregiverView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [sending, setSending] = useState<Action | null>(null);
  const [confirmReconnect, setConfirmReconnect] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/decision?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      if (res.status === 404) {
        setNotFound(true);
        return;
      }
      const data = (await res.json()) as { call?: CaregiverView };
      if (data.call) setCall(data.call);
    } catch {
      // Keep the last state; the next poll will retry.
    }
  }, [token]);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);

  async function send(action: Action) {
    if (sending || (call?.decision && call.decision.status !== "failed")) return;
    setSending(action);
    setError(null);
    try {
      const res = await fetch("/api/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, action }),
      });
      const data = (await res.json()) as { call?: CaregiverView; error?: string };
      if (data.call) setCall(data.call);
      if (!res.ok && !data.call?.decision) setError(data.error ?? "Did not work");
    } catch {
      setError("No connection. Please try again.");
    } finally {
      setSending(null);
      setConfirmReconnect(false);
    }
  }

  if (notFound) {
    return (
      <main className="page narrow">
        <h1>Guardian</h1>
        <div className="card">This link is invalid or has expired.</div>
      </main>
    );
  }
  if (!call) {
    return (
      <main className="page narrow">
        <h1>Guardian</h1>
        <p className="muted">Loading…</p>
      </main>
    );
  }

  const name = call.protectedName;
  const d = call.decision;
  const failed = d?.status === "failed";
  const pausedFor = call.heldAt && call.caller === "held" ? clock(call.now - call.heldAt) : null;
  const autoEndIn = call.deadlineAt && !d ? clock(call.deadlineAt - call.now) : null;

  let status: { text: string; kind: "ok" | "warn" | "error" };
  if (failed) status = { text: "Did not work. Please try again.", kind: "error" };
  else if (d?.status === "confirmed") {
    status = {
      kind: "ok",
      text:
        d.action === "reconnect"
          ? "Call reconnected ✓"
          : d.action === "talk"
            ? `Call ended ✓ Connecting you with ${name}.`
            : d.by === "timeout"
              ? "Call ended automatically ✓"
              : "Call ended ✓",
    };
  } else if (d) status = { text: "Working on it…", kind: "warn" };
  else if (call.caller === "held") status = { text: `Call paused${pausedFor ? ` · ${pausedFor}` : ""}`, kind: "warn" };
  else if (call.ended || call.caller === "ended") status = { text: "The call has ended.", kind: "ok" };
  else status = { text: "Call in progress", kind: "warn" };

  const canDecide = (!d || failed) && !call.ended && call.caller !== "ended";

  return (
    <main className="page narrow">
      <h1>Suspicious call to {name}</h1>
      <div className={`banner ${status.kind}`}>{status.text}</div>

      <div className="card">
        <div className="muted small">Caller</div>
        <strong>{call.claimedIdentity || "Unknown"}</strong>
        {call.from && <div className="muted small">{call.from}</div>}
        {call.reasons.length > 0 && (
          <>
            <div className="muted small" style={{ marginTop: 10 }}>
              Why it looks suspicious
            </div>
            <ul className="reasons">
              {call.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </>
        )}
        {call.lastPhrase && <p className="muted small">Last words: “{call.lastPhrase}”</p>}
        {autoEndIn && (
          <p className="small">
            If you do nothing, the call ends automatically in <span className="timer">{autoEndIn}</span>.
          </p>
        )}
      </div>

      {error && <div className="banner error">{error}</div>}
      {(failed || error) && call.protectedPhone && (
        <div className="big-buttons" style={{ marginBottom: 12 }}>
          <a className="button" href={`tel:${call.protectedPhone}`}>
            Call {name}
          </a>
        </div>
      )}

      {canDecide && (
        <div className="big-buttons">
          <button className="primary" disabled={!!sending} onClick={() => send("end")}>
            {sending === "end" ? "…" : "End the call"}
          </button>
          <button className="secondary" disabled={!!sending} onClick={() => send("talk")}>
            {sending === "talk" ? "…" : `Talk to ${name}`}
          </button>
          {confirmReconnect ? (
            <button disabled={!!sending} onClick={() => send("reconnect")}>
              {sending === "reconnect" ? "…" : "Yes, reconnect the caller"}
            </button>
          ) : (
            <button disabled={!!sending} onClick={() => setConfirmReconnect(true)}>
              Reconnect
            </button>
          )}
          {confirmReconnect && <p className="muted small">Are you sure? The caller will talk to {name} again.</p>}
        </div>
      )}
    </main>
  );
}
