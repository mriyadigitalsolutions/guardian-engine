// End-to-end rehearsal of a whole call without phones, Twilio or Redis.
//   npm run simulate
// Runs the real route handlers against an in-memory Redis (Upstash REST
// emulator) and a fake Twilio client that records every request. Claude is
// not called (no key), so the rules decide, as in the "Claude down" case.

import http from "node:http";
import type { AddressInfo } from "node:net";

// ---------- In-memory Upstash REST emulator ----------
type Value = string | string[] | Map<string, string>;
const db = new Map<string, Value>();
const expiry = new Map<string, number>();

function alive(key: string) {
  const exp = expiry.get(key);
  if (exp !== undefined && Date.now() > exp) {
    db.delete(key);
    expiry.delete(key);
  }
  return db.has(key);
}

function run(cmd: (string | number)[]): unknown {
  const [name, ...a] = cmd.map(String);
  const key = a[0];
  switch (name.toLowerCase()) {
    case "set": {
      const opts = a.slice(2).map((s) => s.toLowerCase());
      if (opts.includes("nx") && alive(key)) return null;
      db.set(key, a[1]);
      expiry.delete(key);
      const ex = opts.indexOf("ex");
      const px = opts.indexOf("px");
      if (ex >= 0) expiry.set(key, Date.now() + Number(a[2 + ex + 1]) * 1000);
      if (px >= 0) expiry.set(key, Date.now() + Number(a[2 + px + 1]));
      return "OK";
    }
    case "get":
      return alive(key) ? (db.get(key) as string) : null;
    case "getdel": {
      const v = alive(key) ? (db.get(key) as string) : null;
      db.delete(key);
      return v;
    }
    case "del":
      return a.filter((k) => db.delete(k)).length;
    case "expire":
      if (!alive(key)) return 0;
      expiry.set(key, Date.now() + Number(a[1]) * 1000);
      return 1;
    case "hset": {
      if (!alive(key)) db.set(key, new Map());
      const h = db.get(key) as Map<string, string>;
      for (let i = 1; i < a.length; i += 2) h.set(a[i], a[i + 1]);
      return (a.length - 1) / 2;
    }
    case "hgetall": {
      if (!alive(key)) return [];
      return [...(db.get(key) as Map<string, string>).entries()].flat();
    }
    case "rpush": {
      if (!alive(key)) db.set(key, []);
      const l = db.get(key) as string[];
      l.push(...a.slice(1));
      return l.length;
    }
    case "lrange": {
      if (!alive(key)) return [];
      const l = db.get(key) as string[];
      const n = l.length;
      let start = Number(a[1]);
      let stop = Number(a[2]);
      if (start < 0) start = Math.max(0, n + start);
      if (stop < 0) stop = n + stop;
      return l.slice(start, stop + 1);
    }
    case "ltrim": {
      if (!alive(key)) return "OK";
      const l = db.get(key) as string[];
      const n = l.length;
      let start = Number(a[1]);
      let stop = Number(a[2]);
      if (start < 0) start = Math.max(0, n + start);
      if (stop < 0) stop = n + stop;
      db.set(key, l.slice(start, stop + 1));
      return "OK";
    }
    default:
      throw new Error(`emulator: unsupported command ${name}`);
  }
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const parsed = JSON.parse(body);
    const out =
      req.url?.startsWith("/pipeline") || req.url?.startsWith("/multi-exec")
        ? (parsed as (string | number)[][]).map((c) => ({ result: run(c) }))
        : { result: run(parsed) };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(out));
  });
});

// ---------- Fake Twilio REST client ----------
const requests: string[] = [];
let outboundSeq = 0;
const fakeTwilio = {
  calls: Object.assign(
    (sid: string) => ({
      update: async (opts: Record<string, unknown>) => {
        requests.push(`calls(${sid}).update ${JSON.stringify(opts)}`);
        return { sid };
      },
    }),
    {
      create: async (opts: Record<string, unknown>) => {
        const sid = `CAprotected${++outboundSeq}`;
        requests.push(`calls.create to=${opts.to} url=${opts.url}`);
        return { sid };
      },
    },
  ),
  conferences: Object.assign(
    (sid: string) => ({
      update: async (opts: Record<string, unknown>) => {
        requests.push(`conferences(${sid}).update ${JSON.stringify(opts)}`);
        return {};
      },
      participants: (p: string) => ({
        update: async (opts: Record<string, unknown>) => {
          requests.push(`conferences(${sid}).participants(${p}).update ${JSON.stringify(opts)}`);
          return {};
        },
      }),
    }),
    { list: async () => [{ sid: "CFconf" }] },
  ),
  messages: {
    create: async (opts: { to: string; body: string }) => {
      requests.push(`messages.create to=${opts.to} body=${opts.body}`);
      return { sid: "SMfake" };
    },
  },
};

// ---------- Helpers ----------
let failures = 0;
function check(ok: boolean, label: string, detail?: unknown) {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== undefined ? `\n       got: ${JSON.stringify(detail)}` : ""}`);
}
const took = (pattern: RegExp) => requests.some((r) => pattern.test(r));
const BASE = "https://guardian.example";

function twilioPost(path: string, params: Record<string, string>) {
  return new Request(`${BASE}${path}`, { method: "POST", body: new URLSearchParams(params) });
}

async function main() {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;

  Object.assign(process.env, {
    SKIP_TWILIO_SIGNATURE: "1",
    PUBLIC_BASE_URL: BASE,
    TWILIO_ACCOUNT_SID: "ACtest",
    TWILIO_AUTH_TOKEN: "test",
    TWILIO_PHONE_NUMBER: "+16076083774",
    PROTECTED_PERSON_PHONE: "+43660000001",
    CAREGIVER_PHONE: "+43660000002",
    PROTECTED_PERSON_NAME: "Maria",
    CAREGIVER_NAME: "Anna",
    TRANSCRIPTION_LANGUAGE: "en-US",
    KV_REST_API_URL: `http://127.0.0.1:${port}`,
    KV_REST_API_TOKEN: "test",
    CAREGIVER_TIMEOUT_SECONDS: "90",
  });
  delete process.env.ANTHROPIC_API_KEY;

  const { setTwilioClientForTests } = await import("../lib/twilio");
  setTwilioClientForTests(fakeTwilio);
  const incoming = await import("../app/api/voice/incoming/route");
  const status = await import("../app/api/voice/status/route");
  const twimlRoute = await import("../app/api/voice/twiml/[action]/route");
  const transcription = await import("../app/api/transcription/route");
  const decision = await import("../app/api/decision/route");
  const { addPhrase, getCall, updateCall } = await import("../lib/state");
  const { analyzeCall } = await import("../lib/risk/engine");
  const { operatorAction } = await import("../lib/calls");

  const twiml = (action: string, id: string) =>
    twimlRoute
      .POST(twilioPost(`/api/voice/twiml/${action}?callId=${id}`, { CallSid: "x" }), {
        params: Promise.resolve({ action }),
      })
      .then((r) => r.text());
  const conf = (id: string, p: Record<string, string>) =>
    status.POST(twilioPost(`/api/voice/status?callId=${id}`, { ConferenceSid: "CFconf", ...p }));

  // ---- Stage 1-2: incoming call, conference, dialing B ----
  console.log("Stage 1-2: answer and conference");
  const A = "CAcaller1";
  let res = await incoming.POST(twilioPost("/api/voice/incoming", { CallSid: A, From: "+43699111222" }));
  const xml = await res.text();
  check(res.headers.get("content-type") === "text/xml", "TwiML response");
  check(xml.includes("<Transcription") && xml.includes('track="inbound_track"'), "transcription of the caller starts", xml);
  check(xml.includes(`<Conference`) && xml.includes(`call-${A}`), "caller goes into the conference");
  check(took(/calls\.create to=\+43660000001/), "protected person is dialed");
  const B = "CAprotected1";

  await conf(A, { StatusCallbackEvent: "participant-join", CallSid: A, ParticipantLabel: "caller" });
  await status.POST(twilioPost(`/api/voice/status?callId=${A}&leg=protected`, { CallSid: B, CallStatus: "ringing" }));
  check((await getCall(A))?.protected === "ringing", "B ringing");
  const joinXml = await twiml("join", A);
  check(joinXml.includes('participantLabel="protected"') && joinXml.includes('endConferenceOnExit="false"'), "B joins, can leave without ending");
  await conf(A, { StatusCallbackEvent: "conference-start" });
  await conf(A, { StatusCallbackEvent: "participant-join", CallSid: B, ParticipantLabel: "protected" });
  let call = await getCall(A);
  check(call?.caller === "connected" && call?.protected === "connected", "both connected", call);

  // ---- Stage 4: transcription ----
  console.log("Stage 4: transcription");
  res = await transcription.POST(
    twilioPost(`/api/transcription?callId=${A}`, {
      TranscriptionEvent: "transcription-content",
      TranscriptionData: JSON.stringify({ transcript: "Hello, I'm calling from", confidence: 0.9 }),
      Final: "false",
    }),
  );
  check((await getCall(A))?.partial === "Hello, I'm calling from", "partial phrase shown, not analysed");

  // Final phrases go through after() in the route; here we store and analyse directly.
  console.log("Stage 5: risk engine (rules only, Claude unavailable)");
  for (const phrase of [
    "Good afternoon, this is the security department of your bank.",
    "We have detected suspicious activity on your account.",
    "Please move your money to a safe account today.",
    "Read me the code you just received by SMS, and don't tell anyone about this call.",
  ]) {
    await addPhrase(A, phrase);
  }
  await analyzeCall(A);
  call = await getCall(A);
  check(call?.risk?.level === "HIGH", "bank scam -> HIGH", call?.risk);
  check(call?.analysis === "unavailable", "operator sees 'Analysis unavailable'");
  check(took(new RegExp(`participants\\(${A}\\)\\.update .*"hold":true`)), "caller put on hold");
  check(!took(/twiml\/warn/), "warning waits for the hold confirmation");
  check(took(/messages\.create to=\+43660000002 body=Guardian: suspicious call to Maria\./), "SMS to caregiver");
  const token = call?.token ?? "";
  check(token.length >= 22, "decision token (128 bit)");

  const holdsBefore = requests.filter((r) => r.includes('"hold":true')).length;
  await updateCall(A, {}); // no-op
  await analyzeCall(A);
  check(requests.filter((r) => r.includes('"hold":true')).length === holdsBefore, "HIGH action runs once per call");

  await conf(A, { StatusCallbackEvent: "participant-hold", CallSid: A, ParticipantLabel: "caller", Hold: "true" });
  check(took(new RegExp(`calls\\(${B}\\)\\.update .*twiml/warn`)), "after hold confirmed: B gets the warning");
  const warnXml = await twiml("warn", A);
  check(/This call may be unsafe/.test(warnXml) && warnXml.includes("/api/voice/twiml/wait"), "warning text, then wait");
  check((await getCall(A))?.protected === "warning", "B status: warning");
  await twiml("wait", A);
  const loopXml = await twiml("wait-loop", A);
  check(loopXml.includes("wait-music.mp3") && loopXml.includes("wait-loop"), "waiting music loops");

  // ---- Stage 6: decision page ----
  console.log("Stage 6: caregiver decision");
  res = await decision.GET(new Request(`${BASE}/api/decision?token=${token}`));
  const view = (await res.json()) as { call: { reasons: string[]; caller: string; deadlineAt: number } };
  check(res.status === 200 && view.call.caller === "held" && view.call.reasons.length > 0, "page shows paused call and reasons", view);
  res = await decision.GET(new Request(`${BASE}/api/decision?token=wrongwrongwrongwrongwrong`));
  check(res.status === 404, "unknown token rejected");

  const post = (action: string) =>
    decision.POST(
      new Request(`${BASE}/api/decision`, { method: "POST", body: JSON.stringify({ token, action }) }),
    );
  res = await post("end");
  check(res.status === 200, "End accepted");
  check(took(new RegExp(`calls\\(${B}\\)\\.update .*twiml/ended`)), "B hears 'we ended the call'");
  check(took(new RegExp(`calls\\(${A}\\)\\.update .*completed`)), "caller hung up");
  let d = (await getCall(A))?.decision;
  check(d?.status === "sent", "not shown as done before Twilio confirms", d);
  res = await post("reconnect");
  check(res.status === 409, "second decision ignored (first wins)");
  await conf(A, { StatusCallbackEvent: "participant-leave", CallSid: A, ParticipantLabel: "caller" });
  d = (await getCall(A))?.decision;
  check(d?.status === "confirmed", "confirmed after Twilio event");
  const endedXml = await twiml("ended", A);
  check(endedXml.includes("Anna will call you back") && endedXml.includes("<Hangup"), "B message mentions Anna");
  await status.POST(twilioPost(`/api/voice/status?callId=${A}&leg=protected`, { CallSid: B, CallStatus: "completed" }));
  check((await getCall(A))?.ended === true, "call finished");

  // ---- Normal call: nothing happens ----
  console.log("Normal call (pharmacy)");
  const A2 = "CAcaller2";
  await incoming.POST(twilioPost("/api/voice/incoming", { CallSid: A2, From: "+43111" }));
  await conf(A2, { StatusCallbackEvent: "participant-join", CallSid: "CAprotected2", ParticipantLabel: "protected" });
  for (const phrase of ["Hello, this is the pharmacy on Main Street.", "Your prescription is ready, you can pick it up today."]) {
    await addPhrase(A2, phrase);
  }
  await new Promise((r) => setTimeout(r, 2100)); // throttle window
  await analyzeCall(A2);
  call = await getCall(A2);
  check(call?.risk?.level === "LOW" && !call?.highAt, "LOW, call untouched", call?.risk);

  // ---- Stage 3: operator buttons ----
  console.log("Stage 3: operator buttons");
  let err = "";
  try {
    await operatorAction(A2, "warn");
  } catch (e) {
    err = String(e);
  }
  check(err.includes("Hold the caller first"), "Warn refused before Hold");
  await operatorAction(A2, "hold");
  check((await getCall(A2))?.pending?.action === "hold", "Hold pending until Twilio confirms");
  await conf(A2, { StatusCallbackEvent: "participant-hold", CallSid: A2, ParticipantLabel: "caller" });
  call = await getCall(A2);
  check(call?.caller === "held" && !call?.pending, "Hold confirmed");
  check(!took(/calls\(CAprotected2\)\.update .*twiml\/warn/), "manual Hold does not warn by itself");
  await operatorAction(A2, "reconnect");
  await conf(A2, { StatusCallbackEvent: "participant-unhold", CallSid: A2, ParticipantLabel: "caller" });
  check((await getCall(A2))?.caller === "connected", "Reconnect: caller off hold");

  // ---- Timeout ----
  console.log("Stage 6: caregiver timeout");
  const A3 = "CAcaller3";
  await incoming.POST(twilioPost("/api/voice/incoming", { CallSid: A3, From: "+43222" }));
  await conf(A3, { StatusCallbackEvent: "participant-join", CallSid: "CAprotected3", ParticipantLabel: "protected" });
  await addPhrase(A3, "This is the police. Your grandson had an accident, we need bail money, a courier will come to collect the cash.");
  await addPhrase(A3, "Don't tell anyone, this is confidential.");
  await analyzeCall(A3);
  await conf(A3, { StatusCallbackEvent: "participant-hold", CallSid: A3, ParticipantLabel: "caller" });
  call = await getCall(A3);
  check(!!call?.deadlineAt, "deadline set", call?.risk);
  await updateCall(A3, { deadlineAt: Date.now() - 1 });
  await twiml("wait-loop", A3);
  d = (await getCall(A3))?.decision;
  check(d?.action === "end" && d?.by === "timeout", "no answer -> call ended automatically", d);
  check(took(/calls\(CAprotected3\)\.update .*twiml\/ended-timeout/), "B hears the timeout message");

  console.log(`\n${failures === 0 ? "All simulation checks passed" : `${failures} check(s) failed`}`);
  server.close();
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
