"use client";

// Stage 3-5: operator page. Shows the current call, live transcript, risk
// and the four manual buttons. Polls the server once a second (more reliable
// on Vercel than a long-lived connection). Statuses change only after
// Twilio confirms them.

import { useCallback, useEffect, useRef, useState } from "react";
import type { OperatorView } from "@/lib/view";

type Action = "hold" | "warn" | "reconnect" | "end";

const BUTTONS: { action: Action; label: string; className?: string }[] = [
  { action: "hold", label: "Hold caller" },
  { action: "warn", label: "Warn" },
  { action: "reconnect", label: "Reconnect", className: "secondary" },
  { action: "end", label: "End", className: "primary" },
];

const CALLER_LABEL: Record<string, string> = {
  waiting: "waiting for the protected person",
  connected: "talking",
  held: "on hold",
  ended: "hung up",
};

const PROTECTED_LABEL: Record<string, string> = {
  dialing: "dialing",
  ringing: "ringing",
  connected: "talking",
  warning: "hearing the warning",
  waiting: "waiting (music)",
  with_caregiver: "connected to caregiver",
  ended: "hung up",
};

function seconds(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function OperatorPage() {
  const [call, setCall] = useState<OperatorView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/calls/current", { cache: "no-store" });
      if (!res.ok) throw new Error(`Server answered ${res.status}`);
      const data = (await res.json()) as { call: OperatorView | null };
      setCall(data.call);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight });
  }, [call?.transcript.length, call?.partial]);

  async function act(action: Action) {
    if (!call || busy) return; // no second request while the first is running
    setBusy(action);
    setActionError(null);
    try {
      const res = await fetch("/api/operator/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: call.id, action }),
      });
      const data = (await res.json()) as { call?: OperatorView; error?: string };
      if (!res.ok) setActionError(`Did not work: ${data.error ?? res.status}`);
      if (data.call) setCall(data.call);
    } catch {
      setActionError("Did not work: no connection to the server");
    } finally {
      setBusy(null);
    }
  }

  if (!call) {
    return (
      <main className="page">
        <h1>Guardian operator</h1>
        {loadError && <div className="banner error">Cannot load state: {loadError}</div>}
        <div className="card muted">No calls yet. Call the Twilio number from phone A.</div>
      </main>
    );
  }

  const risk = call.risk;
  const pending = call.pending;
  const live = !call.ended;
  const holdFor = call.caller === "held" && call.heldAt ? seconds(call.now - call.heldAt) : null;
  const deadlineIn = call.deadlineAt && !call.decision ? seconds(call.deadlineAt - call.now) : null;

  return (
    <main className="page">
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
        <h1>Guardian operator</h1>
        <span className="pill">{live ? "Call in progress" : `Finished: ${call.endReason ?? ""}`}</span>
      </div>

      {loadError && <div className="banner error">Cannot refresh: {loadError}</div>}
      {actionError && <div className="banner error">{actionError}</div>}
      {call.lastError && <div className="banner error">Last error: {call.lastError}</div>}
      {pending && <div className="banner warn">Waiting for Twilio to confirm “{pending.action}”…</div>}
      {call.analysis === "unavailable" && live && (
        <div className="banner warn">Analysis unavailable: Claude did not answer in 5 s, rules only.</div>
      )}
      {call.transcription === "error" && <div className="banner error">Transcription error, see the log.</div>}

      <div className="grid">
        <div>
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <div className="muted small">Caller (A) {call.from}</div>
                <strong>{CALLER_LABEL[call.caller] ?? call.caller}</strong>
                {holdFor && <span className="timer"> · {holdFor}</span>}
              </div>
              <div>
                <div className="muted small">{call.protectedName} (B)</div>
                <strong>{PROTECTED_LABEL[call.protected] ?? call.protected}</strong>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="row">
              {BUTTONS.map((b) => (
                <button
                  key={b.action}
                  className={b.className}
                  disabled={!live || busy !== null || pending?.action === b.action}
                  onClick={() => act(b.action)}
                >
                  {busy === b.action ? "…" : b.label}
                </button>
              ))}
            </div>
          </div>

          <div className="card">
            <h3>Live transcript (caller)</h3>
            <div className="transcript" ref={transcriptRef}>
              {call.transcript.length === 0 && !call.partial && (
                <p className="muted">{call.transcription === "on" ? "Listening…" : "Transcription has not started yet."}</p>
              )}
              {call.transcript.map((p, i) => (
                <p key={i}>{p.text}</p>
              ))}
              {call.partial && <p className="partial">{call.partial}</p>}
            </div>
          </div>
        </div>

        <div>
          <div className="card">
            <h3>Risk</h3>
            <div className={`level ${risk?.level ?? "LOW"}`}>{risk?.level ?? "—"}</div>
            {risk && (
              <>
                <div className="muted small">
                  {risk.source === "rules_only" ? "rules only" : "Claude + rules"}
                  {risk.claimedIdentity && ` · claims to be: ${risk.claimedIdentity}`}
                </div>
                {risk.reasons.length > 0 && (
                  <ul className="reasons">
                    {risk.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                )}
                {risk.evidence && <p className="muted small">“{risk.evidence}”</p>}
              </>
            )}
          </div>

          {call.decisionUrl && (
            <div className="card">
              <h3>Caregiver</h3>
              <p className="small">
                SMS: <strong>{call.sms ?? "—"}</strong>
                {deadlineIn && (
                  <>
                    {" "}
                    · auto end in <span className="timer">{deadlineIn}</span>
                  </>
                )}
              </p>
              {call.decision ? (
                <p className="small">
                  Decision: <strong>{call.decision.action}</strong> ({call.decision.by}) — {call.decision.status}
                  {call.decision.error && `: ${call.decision.error}`}
                </p>
              ) : (
                <p className="small">
                  Decision link: <a href={call.decisionUrl}>{call.decisionUrl}</a>
                </p>
              )}
            </div>
          )}

          <div className="card">
            <h3>Events</h3>
            <div className="log">{[...call.events].reverse().join("\n")}</div>
          </div>
        </div>
      </div>
    </main>
  );
}
