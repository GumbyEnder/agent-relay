// npx tsx scripts/test-sweep-voice-only-own-key.ts
// A BeeZilla with no AI account of its own, only the key the person saved: the app on a computer before
// an account is connected. Voice runs on that key in every mode when it can, and says why when it can't.
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

for (const k of ["DATABASE_URL", "BZ_CHAT_KEY", "BZ_CHAT_BASE_URL", "BZ_VOICE_MODEL", "BZ_ASR_MODEL"]) delete process.env[k];
process.env.BZ_KEY_SEAL_SECRET = "the-secret-a-key-was-sealed-with";
dns.lookup = (async () => [{ address: "93.184.215.14", family: 4 }]) as unknown as typeof dns.lookup;
syncBuiltinESMExports();
const asked: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  asked.push(`${url.host} ${new Headers(init?.headers).get("authorization")}`);
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { audio: { data: "AAAAAA==", transcript: "Hello." } } }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}) as typeof fetch;

const { getSql, getPglite } = await import("../src/lib/db");
const { saveKey } = await import("../src/lib/buzzy/userKeys");
const { turnVoice, voiceAccountFor, LOCKDOWN_VOICE_SAYS } = await import("../src/lib/buzzy/voiceAccount");
const { readAloud } = await import("../src/lib/buzzy/voiceReadout");
try {
  const sql = await getSql();
  const person = async (id: string, mode: string, provider?: string, baseUrl = "") => {
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'x', ${`${id}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${mode})`;
    if (provider) assert.equal((await saveKey(sql, id, { provider, baseUrl, apiKey: "their-own-key", model: "m" })).ok, true);
    return id;
  };
  for (const mode of ["advocate", "open", "lockdown"]) {
    const u = await person(`router-${mode}`, mode, "openrouter");
    asked.length = 0;
    const voice = turnVoice(sql, u, false);
    assert.equal(await voice.ready(), true, mode);
    assert.equal((await readAloud({ onAudio() {} }, "Hello.", voice.say)).spoken, true, mode);
    assert.deepEqual(asked, ["openrouter.ai Bearer their-own-key"], mode);

    const deaf = await voiceAccountFor(sql, await person(`deaf-${mode}`, mode, "groq"));
    assert.equal(deaf.kind, "off");
    assert.equal(deaf.kind === "off" && deaf.code, "lockdown_voice", "the code the page ends Live for");
    assert.equal(deaf.kind === "off" && deaf.says === LOCKDOWN_VOICE_SAYS, mode === "lockdown", "Lockdown is only named in Lockdown");

    assert.equal(await turnVoice(sql, await person(`none-${mode}`, mode), false).ready(), false, "no key at all");
  }
  console.log("ok: voice on the only key there is, in every mode");
} finally {
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
