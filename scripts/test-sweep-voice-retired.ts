// npx tsx scripts/test-sweep-voice-retired.ts
// The voice model's maker switches it off on 2027-01-20. What a spoken turn does then: the model the
// maker names instead speaks, on the same account, and is remembered; when there is none, the answer
// comes in writing and says why. Typing never notices.
// The real /api/buzzy handler over PGlite; the provider is a stub that refuses the way real ones do.
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
delete process.env.BETTER_AUTH_SECRET;
delete process.env.AUTH_SECRET;
delete process.env.BZ_VOICE_MODEL; // the default, as it ships
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_DEFAULT_PLAN = "free";
process.env.BZ_KEY_SEAL_SECRET = "the-secret-a-key-was-sealed-with";
const HOUSE = "http://127.0.0.1:48774";
const ROUTER = "https://openrouter.ai";
process.env.BZ_CHAT_BASE_URL = `${HOUSE}/v1`;
process.env.BZ_CHAT_KEY = "house-key";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_CHAT_MODELS = JSON.stringify([{ label: "Marvin", model: "answers" }]);
process.env.BZ_EXTRACT_MODEL = "reads-aside";
process.env.BZ_SUMMARY_MODEL = "labels";
process.env.BZ_ASR_MODEL = "hears";
dns.lookup = (async () => [{ address: "93.184.215.14", family: 4 }]) as unknown as typeof dns.lookup;
syncBuiltinESMExports();

const MINI = "openai/gpt-audio-mini", NEXT = "openai/gpt-audio-1.5";
const REPLY = "A round one, with chocolate.";
const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const stream = (...frames: string[]) => new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
const sound = (words: string) => frame({ choices: [{ delta: { audio: { data: "AAAAAA==", transcript: words } } }] });
/** The ways a gateway says that a model is no more (OpenAI's own, OpenRouter's two, and one after the stream opened). */
const NOT_FOUND = () => Response.json({ error: { message: "The model `gpt-audio-mini` does not exist or you do not have access to it.", code: "model_not_found" } }, { status: 404 });
const GONE: Record<string, () => Response> = {
  "404": NOT_FOUND,
  "410": () => Response.json({ error: { message: "This model has been shut down." } }, { status: 410 }),
  "400, not a valid model": () => Response.json({ error: { message: "openai/gpt-audio-mini is not a valid model ID", code: 400 } }, { status: 400 }),
  "503, nobody serves it": () => Response.json({ error: { message: "No endpoints found for openai/gpt-audio-mini.", code: 503 } }, { status: 503 }),
  "502, through BeeZilla's own gateway": () => Response.json({ ok: false, code: "provider_error", error: "inference provider answered 404" }, { status: 502 }),
  "200, then an error in the stream": () => stream(frame({ error: { code: 404, message: "No endpoints found for openai/gpt-audio-mini." }, choices: [{ delta: {}, finish_reason: "error" }] })),
};

interface Asked { origin: string; key: string; model: string; what: "hear" | "speak" | "answer"; text: string }
let asked: Asked[] = [];
/** What a speaking model answers with; undefined speaks as usual. */
let speaking: (model: string, call: Asked) => Response | undefined = () => undefined;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.ok([HOUSE, ROUTER].includes(url.origin), `only the stand-in provider may be called, not ${url.origin}`);
  if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  const body = JSON.parse(String(init?.body)) as { model: string; modalities?: string[]; messages: Array<{ content?: unknown }> };
  const text = JSON.stringify(body.messages);
  const call: Asked = {
    origin: url.origin, key: String(new Headers(init?.headers).get("authorization")).replace("Bearer ", ""), model: body.model, text,
    what: text.includes("input_audio") ? "hear" : body.modalities?.includes("audio") ? "speak" : "answer",
  };
  asked.push(call);
  if (call.what === "hear") return Response.json({ choices: [{ message: { content: "Which cake?" } }] });
  if (call.what === "speak") {
    const refused = speaking(body.model, call);
    if (refused) return refused;
    const say = /Read the last assistant message aloud/.test(text) ? String(body.messages.at(-2)?.content) : "Said by the audio model.";
    return stream(sound(say), frame({ choices: [{ delta: {}, finish_reason: "stop" }] }), "data: [DONE]\n\n");
  }
  return Response.json({ model: body.model, choices: [{ message: { role: "assistant", content: REPLY }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
}) as typeof fetch;

const realNow = Date.now;
let pass = 0, fail = 0;
const { getSql, getPglite } = await import("../src/lib/db");
const model = await import("../src/lib/buzzy/voiceModel").catch(() => null);
const ok = async (name: string, fn: () => Promise<void> | void) => {
  asked = [];
  speaking = () => undefined;
  model?.__resetVoiceModelForTests();
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 6).join(" | ")}`); }
  finally { Date.now = realNow; }
};

try {
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const { saveKey } = await import("../src/lib/buzzy/userKeys");
  const sql = await getSql();
  const app = new H3().all("/**", chat);
  let seq = 0;
  const person = async (mode: string, own = false) => {
    const id = `retired-${++seq}`;
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES (${id}, 'Voice test', ${`${id}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
      VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${`s-${id}`}, ${id}, 'New session')`;
    await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${mode})`;
    if (own) assert.equal((await saveKey(sql, id, { provider: "openrouter", baseUrl: "", apiKey: "their-own-key", model: "their-model" })).ok, true);
    return id;
  };
  const send = (user: string, extra: Record<string, unknown>) => app.fetch(new Request("http://127.0.0.1:48776/api/buzzy/chat", {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${user}-token` },
    body: JSON.stringify({ message: "Which cake shall I get for Sam? He likes chocolate", sessionId: `s-${user}`, ...extra }),
  }));
  const speak = async (user: string, extra: Record<string, unknown> = {}) => {
    asked = [];
    const text = await (await send(user, { voice: true, ...extra })).text();
    const all = text.split("\n\n").map((f) => ({ name: /^event: (.*)/m.exec(f)?.[1], data: /^data: (.*)/m.exec(f)?.[1] })).filter((e) => e.name && e.data);
    const done = JSON.parse(all.find((e) => e.name === "done")?.data ?? "{}") as Record<string, any>;
    return { text, done, sound: all.filter((e) => e.name === "audio").length, voices: asked.filter((a) => a.what === "speak").map((a) => a.model) };
  };

  for (const [how, refuse] of Object.entries(GONE)) {
    await ok(`gone (${how}): the replacement speaks in the same turn, and is asked first from then on`, async () => {
      speaking = (m) => (m === MINI ? refuse() : undefined);
      const u = await person("open");
      const first = await speak(u);
      assert.equal(first.done.reply, "Said by the audio model.", first.text);
      assert.deepEqual([first.voices, first.sound, first.done.voiceOff], [[MINI, NEXT], 1, undefined]);
      assert.deepEqual((await speak(u, { live: {} })).voices, [NEXT]);
      assert.deepEqual((await speak(await person("open"))).voices, [NEXT], "for everyone on BeeZilla's account");
    });
  }

  for (const extra of [{}, { live: { heard: "Hello" } }]) {
    await ok(`neither is there (${extra.live ? "Live" : "dictated"}): the answer comes in writing and says why`, async () => {
      speaking = () => NOT_FOUND();
      const u = await person("open");
      const r = await speak(u, extra);
      assert.equal(r.done.ok, true, r.text);
      assert.equal(r.done.reply, REPLY);
      assert.deepEqual(r.voices, [MINI, NEXT]);
      assert.equal(r.done.voiceOff?.code, "voice_gone", r.text);
      assert.match(r.done.voiceOff.error, /in writing/);
      assert.deepEqual([r.sound, r.done.voiceIncomplete], [0, undefined]);
      const next = await speak(u, extra);
      assert.deepEqual([next.done.reply, next.voices, next.done.voiceOff?.code], [REPLY, [], "voice_gone"], "nobody waits for two refusals on every turn");
      const saved = await sql<{ role: string; content: string }>`SELECT role, content FROM buzzy_chat_messages WHERE user_id = ${u} ORDER BY id`;
      assert.deepEqual(saved.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
      const typed = await (await send(u, {})).json() as Record<string, any>;
      assert.deepEqual([typed.reply, typed.voiceOff], [REPLY, undefined]);
      // Asked again after a while, so a voice that comes back is heard without a restart.
      speaking = () => undefined;
      Date.now = () => realNow() + 11 * 60_000;
      assert.deepEqual((await speak(u, extra)).voices, [MINI]);
    });
  }

  await ok("Lockdown, an own key: the replacement is asked on their account, and what theirs lacks says nothing about ours", async () => {
    speaking = (m, call) => (m === MINI && call.origin === ROUTER ? NOT_FOUND() : undefined);
    const u = await person("lockdown", true);
    const r = await speak(u);
    assert.equal(r.done.reply, REPLY, r.text);
    assert.deepEqual([r.voices, r.sound], [[MINI, NEXT], 1]);
    assert.ok(asked.every((a) => a.origin === ROUTER && a.key === "their-own-key"), JSON.stringify(asked.map((a) => a.origin)));
    assert.deepEqual((await speak(await person("open"))).voices, [MINI]);
  });
  await ok("Lockdown, an own key with neither: the answer comes in writing, and nothing is sent to BeeZilla's account", async () => {
    speaking = () => NOT_FOUND();
    const u = await person("lockdown", true);
    const r = await speak(u);
    assert.equal(r.done.reply, REPLY, r.text);
    assert.equal(r.done.voiceOff?.code, "voice_gone");
    assert.ok(asked.every((a) => a.origin === ROUTER && a.key === "their-own-key"));
  });

  await ok("a busy or broken voice is not a missing one: written this time, and the same model is asked again", async () => {
    for (const status of [429, 500, 503]) {
      speaking = () => Response.json({ error: { message: "Provider returned error" } }, { status });
      const u = await person("open");
      const r = await speak(u);
      assert.equal(r.done.reply, REPLY, `${status} ${r.text}`);
      assert.ok(r.voices.length > 0 && r.voices.every((m) => m === MINI), `${status} ${r.voices}`);
      assert.equal(r.done.voiceOff, undefined);
      assert.equal(r.done.voiceIncomplete, true, "the page says the voice was missing");
      speaking = () => undefined;
      assert.deepEqual((await speak(u)).voices, [MINI]);
    }
  });
  await ok("a wrong key is not a missing model", async () => {
    speaking = () => Response.json({ error: { message: "Invalid credentials" } }, { status: 401 });
    const r = await speak(await person("open"));
    assert.ok(r.voices.every((m) => m === MINI));
    assert.deepEqual([r.done.reply, r.done.voiceOff], [REPLY, undefined]);
  });
  await ok("from the day on, any refusal of the old model tries the new one; the day before, it does not", async () => {
    const refuse = () => Response.json({ error: { message: "Provider returned error" } }, { status: 502 });
    for (const [day, voices] of [["2027-01-19T12:00:00Z", [MINI]], ["2027-01-20T12:00:00Z", [MINI, NEXT]]] as const) {
      model!.__resetVoiceModelForTests();
      speaking = (m) => (m === MINI ? refuse() : undefined);
      const { voiceCompletion } = await import("../src/lib/buzzy/voice");
      asked = [];
      Date.now = () => Date.parse(day);
      await voiceCompletion([{ role: "user", content: "Hi" }], {}).catch(() => {});
      assert.deepEqual(asked.map((a) => a.model), voices, day);
    }
  });
  await ok("the voice breaks off in the middle: the whole answer is on screen, and nothing is said twice", async () => {
    speaking = () => stream(sound("Get a"), frame({ error: { code: 502, message: "Provider disconnected" }, choices: [{ delta: {}, finish_reason: "error" }] }));
    const r = await speak(await person("open"));
    assert.equal(r.done.reply, REPLY, r.text);
    assert.deepEqual([r.voices, r.sound, r.done.voiceIncomplete], [[MINI], 1, true]);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
} finally {
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
