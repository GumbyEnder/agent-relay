// npx tsx scripts/test-sweep-app-ai.ts
// The BeeZilla app on a computer (BZ_RUNTIME=local): which AI it may use, and what it says when it
// can't. One run per state, because the settings are read when the engine starts:
//   expired  the BeeZilla sign-in ran out      nothing leaves, and the reason is the sign-in
//   lapsed   it ran out while the app was open        the same, without the engine starting again
//   none     nothing connected yet             nothing leaves, and it says what to connect
//   managed  a BeeZilla account (free plan)    pictures and music go to the gateway, whose no is said plainly
//   own      the person's own keys             no plan of ours stops them; their music key is used
// The real /api/buzzy handlers over PGlite; the provider is a stub, and any other address fails.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const STATE = process.env.APP_AI_STATE;
if (!STATE) {
  let bad = 0;
  for (const state of ["expired", "lapsed", "none", "managed", "own", "website"]) {
    console.log(`\n${state}`);
    const env: NodeJS.ProcessEnv = { ...process.env, APP_AI_STATE: state };
    for (const k of Object.keys(env)) if (/^(BZ_|DATABASE_URL|BETTER_AUTH|AUTH_SECRET)/.test(k) && !k.startsWith("BZ_PG")) delete env[k];
    if (spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], { stdio: "inherit", env }).status !== 0) bad++;
  }
  console.log(bad ? `\nFAIL: ${bad} state(s)` : "\nPASS: the app's AI in every state");
  process.exit(bad ? 1 : 0);
}

const GATE = "http://127.0.0.1:48790/api/inference";
const dir = mkdtempSync(join(tmpdir(), "bz-app-ai-"));
const TOKEN = "app-window-token";
process.env.VITE_AUTH_ENABLED = "true";
if (STATE !== "website") Object.assign(process.env, { BZ_RUNTIME: "local", BZ_DATA_DIR: dir, BZ_LOCAL_TOKEN: TOKEN });
process.env.BZ_CHAT_BASE_URL = GATE;
process.env.BZ_EXTRACT_MODEL = "aside";
process.env.BZ_SUMMARY_MODEL = "labels";
if (STATE === "expired") Object.assign(process.env, { BZ_MANAGED_EXPIRED: "1", BZ_SEARCH_EXPIRED: "1", BZ_CHAT_KEY: "" });
// A pass lasts minutes: this one was good when the engine started, and isn't by the first question.
if (STATE === "lapsed") {
  const pass = `bz1.${Buffer.from(JSON.stringify({ sub: "u", scope: "inference", exp: Math.floor(Date.now() / 1000) - 5 })).toString("base64url")}.c2ln`;
  Object.assign(process.env, { BZ_CHAT_KEY: pass, BZ_SEARCH_TOKEN: pass, BZ_SEARCH_GATEWAY_URL: "http://127.0.0.1:48790/api/search", BZ_MUSIC_VIA_GATEWAY: GATE });
}
if (STATE === "none") delete process.env.BZ_CHAT_BASE_URL;
if (STATE === "managed") Object.assign(process.env, { BZ_CHAT_KEY: "short-lived", BZ_SEARCH_TOKEN: "short-lived", BZ_SEARCH_GATEWAY_URL: "http://127.0.0.1:48790/api/search", BZ_MUSIC_VIA_GATEWAY: GATE, BZ_CHAT_MODEL: "answers" });
if (STATE === "own") Object.assign(process.env, { BZ_CHAT_KEY: "their-key", BZ_BRAVE_KEY: "theirs", BZ_SEARCH_TOKEN: "x", BZ_SEARCH_GATEWAY_URL: "http://127.0.0.1:48790/api/search", BZ_ELEVEN_KEY: "sk_theirs", BZ_MUSIC_VIA_GATEWAY: GATE, BZ_CHAT_MODEL: "answers" });
if (STATE === "website") Object.assign(process.env, { BZ_CHAT_KEY: "house", BZ_CHAT_MODEL: "answers", BZ_MANAGED_EXPIRED: "1" });

let asked: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; modalities?: string[] };
  asked.push(`${url.origin}${url.pathname} ${body.modalities?.includes("image") ? "picture" : body.model ?? ""}`.trim());
  if (url.origin === "https://api.elevenlabs.io") return new Response("mp3-bytes", { headers: { "content-type": "audio/mpeg" } });
  assert.equal(url.origin, "http://127.0.0.1:48790", `only the stand-in may be called, not ${url.origin}`);
  if (url.pathname.endsWith("/music")) return Response.json({ ok: false, code: "plan_required", plan: "free", error: "the free plan does not include BeeZilla music" }, { status: 402 });
  if (body.modalities?.includes("image")) {
    return Response.json({ ok: false, code: "model_not_allowed", plan: "free", error: `the free plan does not include ${body.model}` }, { status: 403 });
  }
  return Response.json({ model: body.model, choices: [{ message: { role: "assistant", content: "Hello from the model." }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
}) as typeof fetch;

let fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  asked = [];
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 5).join(" | ")}`); }
};

const { H3 } = await import("h3");
const { getSql, getPglite } = await import("../src/lib/db");
try {
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const caps = (await import("../src/lib/buzzy/capabilities.nitro")).default;
  const { generateImage } = await import("../src/lib/buzzy/art");
  const { gatedMusic } = await import("../src/lib/buzzy/music");
  const { checkQuota, reserveInference } = await import("../src/lib/buzzy/entitlements");
  const { chatCompletion } = await import("../src/lib/buzzy/llm");
  const sql = await getSql();
  const app = new H3().all("/api/buzzy/capabilities", caps).all("/**", chat);
  let me = "local_owner";
  if (STATE === "website") {
    me = "web-person";
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${me}, 'Web', 'web@example.test', true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES ('web-s', ${TOKEN}, ${me}, now() + interval '1 day', now(), now())`;
  }
  const call = async (method: string, path: string, body?: unknown, type = "application/json") => {
    const r = await app.fetch(new Request(`http://127.0.0.1:48791${path}`, {
      method, headers: { "content-type": type, authorization: `Bearer ${TOKEN}`, host: "127.0.0.1" },
      ...(body === undefined ? {} : { body: type === "application/json" ? JSON.stringify(body) : (body as BodyInit) }),
    }));
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };
  const talk = (message = "Hello there") => call("POST", "/api/buzzy/chat", { message, fresh: true });
  const capability = async (id: string) => ((await call("GET", "/api/buzzy/capabilities")).json.capabilities as Array<{ id: string; ok: boolean; detail: string; provider?: string }>).find((c) => c.id === id);

  const ranOut = STATE === "expired" || STATE === "lapsed";
  if (ranOut || STATE === "none") {
    const code = ranOut ? "managed_expired" : "no_ai";
    await ok("a chat turn is stopped before anything is sent, with the right reason", async () => {
      const { json } = await talk();
      assert.equal(json.code, code, JSON.stringify(json));
      assert.match(json.reply, ranOut ? /sign-in .*expired.*nothing was sent.*reconnect/i : /No AI is connected.*nothing was sent.*connect your BeeZilla account or add your own AI key/i);
      assert.equal(json.error, json.reply, "the page shows `error`");
      assert.deepEqual(asked, []);
    });
    await ok("every other call to the AI stops the same way: work in the background, voice, pictures", async () => {
      await assert.rejects(chatCompletion([{ role: "user", content: "hi" }]), (e: Error & { code?: string }) => e.code === code);
      const heard = await call("POST", "/api/buzzy/transcribe", new Uint8Array(4000), "audio/wav");
      assert.equal(heard.json.code, code, JSON.stringify(heard.json));
      const picture = await generateImage("a bee");
      assert.equal(picture.ok, false);
      assert.match(picture.error ?? "", /nothing was sent/);
      assert.deepEqual(asked, []);
    });
    await ok("what BeeZilla can do says so too", async () => {
      assert.equal((await capability("chat"))!.ok, false);
      assert.match((await capability("chat"))!.detail, /nothing was sent/);
      if (STATE !== "lapsed") assert.equal((await capability("image"))!.ok, false);
      assert.equal(await capability("desktop_connect"), undefined);
      if (ranOut) assert.match((await capability("search"))!.detail, /reconnect/);
    });
    if (STATE === "none") {
      await ok("a key saved under Your AI key is enough to chat, and the list says so", async () => {
        const { saveKey } = await import("../src/lib/buzzy/userKeys");
        assert.equal((await saveKey(sql, me, { provider: "custom", baseUrl: "http://127.0.0.1:48790/v1", apiKey: "saved-in-talk", model: "answers" })).ok, true);
        const { json } = await talk();
        assert.equal(json.ok, true, JSON.stringify(json));
        assert.ok(asked.length > 0);
        assert.equal((await capability("chat"))!.ok, true);
      });
    }
    if (ranOut) {
      await ok("a lookup says the search sign-in ran out, not that search is missing", async () => {
        const { buildVoiceWebContext } = await import("../src/lib/buzzy/voiceTools");
        const web = await buildVoiceWebContext("What is the current price of a first class stamp?");
        assert.match(web.block, /expired.*reconnect/);
        const track = await gatedMusic(me, "a calm pad", 20000);
        assert.equal(track.ok, false);
        assert.match(track.error ?? "", /nothing was sent/);
        assert.deepEqual(asked, []);
      });
    }
  }

  if (STATE === "managed") {
    await ok("a chat turn goes to the gateway", async () => {
      const { json } = await talk();
      assert.equal(json.ok, true, JSON.stringify(json));
      assert.ok(asked.length > 0 && asked.every((a) => a.startsWith(GATE)), asked.join("\n"));
    });
    await ok("a picture goes to the gateway, and the plan's no is said in words", async () => {
      assert.equal((await checkQuota({ userId: me, scope: "image", units: 1 })).ok, true, "the app itself has no picture plan");
      const made = await generateImage("a bee");
      assert.equal(asked.length, 1);
      assert.equal(made.code, "provider_plan_required");
      assert.match(made.error ?? "", /free plan.*doesn't include pictures/);
      const c = (await capability("image"))!;
      assert.ok(c.ok && /paid plans/.test(c.detail), c.detail);
    });
    await ok("search is their account's", async () => {
      const c = (await capability("search"))!;
      assert.deepEqual([c.ok, c.provider], [true, "beezilla"]);
    });
    await ok("music is offered, goes to the gateway, and the gateway's reason comes back", async () => {
      assert.equal((await call("GET", "/api/buzzy/music")).json.configured, true);
      assert.match((await capability("music"))!.detail, /paid plans/);
      const made = await gatedMusic(me, "a lullaby", 20_000);
      assert.deepEqual(asked, [`${GATE}/music`]);
      assert.equal(made.code, "plan_required");
    });
  }

  if (STATE === "own") {
    await ok("their own key: no plan of ours refuses a model or counts them out", async () => {
      assert.equal((await reserveInference({ userId: me, model: "some-lab/some-model" })).ok, true);
      await sql`INSERT INTO bz_usage (user_id, scope, units, ms, status) VALUES (${me}, 'inference', 500, 0, 'ok')`;
      const { json } = await call("POST", "/api/buzzy/chat", { message: "Hello there", fresh: true });
      assert.equal(json.ok, true, JSON.stringify(json));
    });
    await ok("their own music key is used, account or not", async () => {
      const made = await gatedMusic(me, "a lullaby", 20_000);
      assert.equal(made.ok, true, made.error);
      assert.deepEqual(asked, ["https://api.elevenlabs.io/v1/music"]);
    });
    await ok("their own search key wins over the account's", async () => {
      assert.equal((await capability("search"))!.provider, "brave");
    });
    await ok("the app shows no plan of its own", async () => {
      const { json } = await call("GET", "/api/buzzy/entitlement");
      const { APP_PLAN_SAYS } = await import("../src/lib/buzzy/appMode");
      assert.deepEqual(json, { ok: true, local: true, says: APP_PLAN_SAYS });
    });
  }

  if (STATE === "website") {
    await ok("only the app may be given an AI on its own computer", async () => {
      const { cleanBaseUrl } = await import("../src/lib/buzzy/userKeys");
      process.env.BZ_CHAT_BASE_URL = "https://ai.example.test/v1";
      assert.equal(cleanBaseUrl("http://localhost:11434/v1"), null);
      process.env.BZ_CHAT_BASE_URL = GATE;
    });
    await ok("the website is as it was: its plans count, and none of the app's states apply", async () => {
      assert.equal((await checkQuota({ userId: me, scope: "image", units: 1 })).code, "plan_required");
      assert.equal((await reserveInference({ userId: me, model: "some-lab/some-model" })).code, "model_not_allowed");
      assert.equal((await call("GET", "/api/buzzy/entitlement")).json.plan, "free");
      const { json } = await talk();
      assert.equal(json.ok, true, JSON.stringify(json));
      assert.equal(await capability("image"), undefined);
      assert.ok(!("provider" in (await capability("search"))!));
      assert.ok(await capability("desktop_connect"));
    });
  }
} finally {
  await (await getPglite()).close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(fail ? 1 : 0);
