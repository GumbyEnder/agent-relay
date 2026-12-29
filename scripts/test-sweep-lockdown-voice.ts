// npx tsx scripts/test-sweep-lockdown-voice.ts
// Voice keeps Lockdown's promise: where every request of a spoken turn goes. In Lockdown the AI that
// answers typed turns answers spoken ones; with an own key nothing spoken reaches BeeZilla's account:
// it goes to their own provider when that one can hear and speak, and is off otherwise.
// The real /api/buzzy handler over PGlite; the providers are stubs, and any other address fails.
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
delete process.env.BETTER_AUTH_SECRET;
delete process.env.AUTH_SECRET;
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_DEFAULT_PLAN = "free";
process.env.BZ_FEEDBACK_PEPPER = "test-pepper";
process.env.BZ_KEY_SEAL_SECRET = "the-secret-a-key-was-sealed-with";
const HOUSE = "http://127.0.0.1:48774"; // BeeZilla's account
const THEIRS = "http://127.0.0.1:48775"; // an own provider nobody has tried voice on
const ROUTER = "https://openrouter.ai"; // an own provider that can hear and speak
process.env.BZ_CHAT_BASE_URL = `${HOUSE}/v1`;
process.env.BZ_CHAT_KEY = "house-key";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_CHAT_MODELS = JSON.stringify([{ label: "Marvin", model: "answers" }]);
process.env.BZ_EXTRACT_MODEL = "reads-aside";
process.env.BZ_SUMMARY_MODEL = "labels";
process.env.BZ_VOICE_MODEL = "speaks";
process.env.BZ_ASR_MODEL = "hears";
// The address of an own key is looked up before it is used; no name is looked up for real here.
dns.lookup = (async () => [{ address: "93.184.215.14", family: 4 }]) as unknown as typeof dns.lookup;
syncBuiltinESMExports();

interface Asked { origin: string; key: string; model: string; what: "hear" | "speak" | "answer"; text: string }
let asked: Asked[] = [];
let onCall: (a: Asked) => Promise<void> | void = () => {};
const REPLY = "A round one, with chocolate.";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.ok([HOUSE, THEIRS, ROUTER].includes(url.origin), `only the stand-in providers may be called, not ${url.origin}`);
  if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  assert.match(url.pathname, /\/v1\/chat\/completions$/);
  const body = JSON.parse(String(init?.body)) as { model: string; stream?: boolean; modalities?: string[]; messages: Array<{ content?: unknown }> };
  const text = JSON.stringify(body.messages);
  const call: Asked = {
    origin: url.origin, key: String(new Headers(init?.headers).get("authorization")).replace("Bearer ", ""), model: body.model, text,
    what: text.includes("input_audio") ? "hear" : body.modalities?.includes("audio") ? "speak" : "answer",
  };
  asked.push(call);
  await onCall(call);
  if (call.what === "hear") return Response.json({ choices: [{ message: { content: "Which cake?" } }] });
  if (call.what === "speak") {
    // Reading aloud says the words it was given; answering makes up its own.
    const say = /Read the last assistant message aloud/.test(text) ? String(body.messages.at(-2)?.content) : "Said by the audio model.";
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { audio: { data: "AAAAAA==", transcript: say } } }] })}\n\n`
      + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  }
  return Response.json({ model: body.model, choices: [{ message: { role: "assistant", content: REPLY }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
}) as typeof fetch;

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  asked = [];
  onCall = () => {};
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 6).join(" | ")}`); }
};

const { getSql, getPglite } = await import("../src/lib/db");
try {
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const { saveKey } = await import("../src/lib/buzzy/userKeys");
  const { LOCKDOWN_VOICE_SAYS, voiceOnOwnKey } = await import("../src/lib/buzzy/voiceAccount");
  const sql = await getSql();
  const app = new H3().all("/**", chat);

  const setMode = (id: string, mode: string) => sql`
    INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${mode})
    ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode`;
  let seq = 0;
  /** Someone in this mode, with an own key at `base` ("custom" or "openrouter") or none. */
  const person = async (mode: string, key?: "custom" | "openrouter") => {
    const id = `voice-${++seq}`;
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES (${id}, 'Voice test', ${`${id}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
      VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${`s-${id}`}, ${id}, 'New session')`;
    await setMode(id, mode);
    if (key) assert.equal((await saveKey(sql, id, { provider: key, baseUrl: `${THEIRS}/v1`, apiKey: "their-own-key", model: "their-model" })).ok, true);
    return id;
  };
  const send = (user: string, path: string, type: string, body: BodyInit) => app.fetch(new Request(`http://127.0.0.1:48776${path}`, {
    method: "POST", headers: { "content-type": type, authorization: `Bearer ${user}-token` }, body,
  }));
  /** Two seconds of a tone, as the page records it. */
  const clip = () => {
    const n = 32_000, b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(16_000, 24); b.writeUInt32LE(32_000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / 6)), 44 + i * 2);
    return new Uint8Array(b);
  };
  const hear = async (user: string, query = "", path = "/api/buzzy/transcribe") => {
    const r = await send(user, path + query, "audio/wav", clip());
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };
  const events = (text: string) => text.split("\n\n").map((f) => ({ name: /^event: (.*)/m.exec(f)?.[1], data: /^data: (.*)/m.exec(f)?.[1] }))
    .filter((e) => e.name && e.data).map((e) => ({ name: e.name!, data: JSON.parse(e.data!) as Record<string, any> }));
  const speak = async (user: string, extra: Record<string, unknown> = {}) => {
    const r = await send(user, "/api/buzzy/chat", "application/json",
      JSON.stringify({ message: "Which cake shall I get for Sam? He likes chocolate", sessionId: `s-${user}`, voice: true, ...extra }));
    const text = await r.text();
    const all = events(text);
    return { status: r.status, text, done: all.find((e) => e.name === "done")?.data ?? {}, sound: all.filter((e) => e.name === "audio").length };
  };
  /** Who was asked for what, leaving out the two side models that outside Lockdown work beside a turn. */
  const went = () => asked.filter((a) => a.model !== "reads-aside" && a.model !== "labels").map((a) => `${a.what} ${a.model} ${a.origin} ${a.key}`);
  const house = (...calls: string[]) => calls.map((c) => `${c} ${HOUSE} house-key`);

  await ok("the table: OpenRouter hears and speaks, every other address does not", () => {
    for (const yes of ["https://openrouter.ai/api/v1", "https://OPENROUTER.ai/api/v1/"]) assert.deepEqual(voiceOnOwnKey(yes), { hears: true, speaks: true }, yes);
    for (const no of ["https://api.openai.com/v1", "https://api.groq.com/openai/v1", "https://openrouter.ai.example.com/v1", "https://example.com/openrouter.ai",
      "http://openrouter.ai/api/v1", "https://openrouter.ai:8443/v1", "https://user@example.com", "constructor", "https://constructor", ""]) {
      assert.deepEqual(voiceOnOwnKey(no), { hears: false, speaks: false }, no);
    }
  });

  await ok("Lockdown, no own key: BeeZilla's account hears and reads aloud, and the AI that answers typed turns answers", async () => {
    for (const extra of [{}, { live: { heard: "Hello" } }]) {
      const u = await person("lockdown");
      asked = [];
      assert.equal((await hear(u)).json.text, "Which cake?");
      const r = await speak(u, extra);
      assert.equal(r.done.reply, REPLY, r.text);
      assert.ok(r.sound > 0 && !r.done.voiceOff && !r.done.voiceIncomplete, r.text);
      // #956 ships transcribeFirst: a short FINAL clip is asked exactly twice, to the
      // same permitted provider, key and model. The list below IS the expected count —
      // exact matching kept, and nothing may reach another provider.
      assert.deepEqual(went(), house("hear hears", "hear hears", "answer answers", "speak speaks"));
      const read = asked.at(-1)!;
      assert.ok(read.text.includes(REPLY) && !read.text.includes("Sam"), "the speech AI gets the answer, not the conversation");
    }
  });

  await ok("Lockdown, an own key that can't do voice: nothing spoken goes anywhere, and typing works", async () => {
    const u = await person("lockdown", "custom");
    for (const h of [await hear(u), await hear(u, "?partial=1"), await hear(u, "", "/api/buzzy/feedback/transcribe")]) {
      assert.deepEqual([h.status, h.json.code, h.json.error], [403, "lockdown_voice", LOCKDOWN_VOICE_SAYS]);
    }
    assert.deepEqual(went(), []);
    const r = await speak(u);
    assert.equal(r.done.reply, REPLY, r.text);
    assert.deepEqual(r.done.voiceOff, { code: "lockdown_voice", error: LOCKDOWN_VOICE_SAYS });
    assert.deepEqual([r.sound, r.done.voiceIncomplete], [0, undefined]);
    assert.deepEqual(went(), [`answer their-model ${THEIRS} their-own-key`]);
    const typed = await (await send(u, "/api/buzzy/chat", "application/json", JSON.stringify({ message: "And for Kim?", sessionId: `s-${u}` }))).json() as Record<string, any>;
    assert.deepEqual([typed.reply, typed.voiceOff], [REPLY, undefined]);
  });

  await ok("Lockdown, an own OpenRouter key: hearing, answering and reading aloud all go to their account", async () => {
    const u = await person("lockdown", "openrouter");
    assert.equal((await hear(u)).json.text, "Which cake?");
    assert.equal((await hear(u, "", "/api/buzzy/feedback/transcribe")).json.text, "Which cake?");
    const r = await speak(u);
    assert.equal(r.done.reply, REPLY, r.text);
    assert.ok(r.sound > 0 && !r.done.voiceOff);
    // The main route's final clip is asked twice (#956 transcribeFirst); the feedback
    // route's clip once. All three: same provider, same key, same model.
    assert.deepEqual(went(), ["hear hears", "hear hears", "hear hears", "answer their-model", "speak speaks"].map((c) => `${c} ${ROUTER} their-own-key`));
  });

  await ok("Lockdown, a saved key that no longer opens: no clip and no word is sent", async () => {
    const u = await person("lockdown", "openrouter");
    process.env.BZ_KEY_SEAL_SECRET = "another-secret";
    try {
      const h = await hear(u);
      assert.deepEqual([h.status, h.json.code], [403, "own_key_unusable"]);
      assert.equal((await speak(u)).status, 409);
      assert.deepEqual(asked, []);
    } finally { process.env.BZ_KEY_SEAL_SECRET = "the-secret-a-key-was-sealed-with"; }
  });

  await ok("outside Lockdown nothing changes: BeeZilla's voice hears, answers and speaks, own key or not", async () => {
    for (const mode of ["advocate", "open"]) {
      for (const key of [undefined, "custom", "openrouter"] as const) {
        const u = await person(mode, key);
        asked = [];
        await hear(u);
        const r = await speak(u);
        assert.equal(r.done.reply, "Said by the audio model.", r.text);
        // #956 transcribeFirst: the final clip is asked exactly twice — same provider,
        // key, model — then the answer is filtered out and the reading-aloud speaks once.
        assert.deepEqual(asked.filter((a) => a.what !== "answer").map((a) => `${a.what} ${a.model} ${a.origin} ${a.key}`),
          house("hear hears", "hear hears", "speak speaks"), `${mode} ${key}`);
      }
    }
  });

  await ok("Lockdown switched on during a Live conversation counts from the next request on", async () => {
    const u = await person("advocate", "custom");
    assert.equal((await speak(u, { live: {} })).done.reply, "Said by the audio model.");
    asked = [];
    assert.equal((await hear(u, "?privacy=lockdown")).json.code, "lockdown_voice", "the page chose it, the account does not have it yet");
    await setMode(u, "lockdown");
    assert.equal((await hear(u)).json.code, "lockdown_voice");
    assert.equal((await speak(u, { live: {} })).done.voiceOff.code, "lockdown_voice");
    assert.deepEqual(went(), [`answer their-model ${THEIRS} their-own-key`]);
  });

  await ok("Lockdown switched on while a long answer is read aloud: the parts after it are not sent", async () => {
    const u = await person("advocate", "custom");
    const { turnVoice } = await import("../src/lib/buzzy/voiceAccount");
    const { readAloud } = await import("../src/lib/buzzy/voiceReadout");
    const voice = turnVoice(sql, u, false);
    assert.equal(await voice.ready(), true);
    onCall = async (a) => { if (a.what === "speak") await setMode(u, "lockdown"); };
    const read = await readAloud({ onAudio() {} }, "This sentence is one of many in a long answer. ".repeat(20), voice.say);
    assert.equal(read.spoken, false);
    assert.equal(voice.off?.code, "lockdown_voice");
    assert.deepEqual(went(), house("speak speaks"));
    assert.equal(await voice.mayAnswer(), false);
  });

  await ok("the page is told before the microphone opens, in any mode", async () => {
    const asks = async (u: string) => ((await (await app.fetch(new Request("http://127.0.0.1:48776/api/buzzy/privacy",
      { headers: { authorization: `Bearer ${u}-token` } }))).json()) as Record<string, any>).lockdownVoice;
    for (const mode of ["lockdown", "advocate"]) {
      assert.equal(await asks(await person(mode)), null);
      assert.equal(await asks(await person(mode, "openrouter")), null);
      assert.equal(await asks(await person(mode, "custom")), LOCKDOWN_VOICE_SAYS);
    }
    assert.deepEqual(asked, []);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
} finally {
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
