/** BZ021: web music, Studio renders/edits and the desktop gateway share a reservation. */
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
delete process.env.BZ_MUSIC_VIA_GATEWAY;
process.env.BZ_DEFAULT_PLAN = "starter";
process.env.BZ_ELEVEN_KEY = "bz021-http-local-test";
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_INFERENCE_SIGNING_KEY = "bz021-local-only-signing-key-for-tests";

const originalFetch = globalThis.fetch;
let providerCalls = 0;
let providerWait = Promise.resolve();
let release = () => {};
globalThis.fetch = (async (input, init) => {
  // A complete provider stand-in: no HTTP request or real key can leave this test.
  assert.equal(String(input), "https://api.elevenlabs.io/v1/music");
  assert.equal(new Headers(init?.headers).get("xi-api-key"), "bz021-http-local-test");
  const body = JSON.parse(String(init?.body));
  assert.equal(body.music_length_ms, 20000);
  const number = ++providerCalls;
  await providerWait;
  return new Response(`BZ021 stand-in audio ${number}`, { headers: { "content-type": "audio/mpeg" } });
}) as typeof fetch;

const { getSql, getPglite } = await import("../src/lib/db");
try {
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const studio = (await import("../src/lib/buzzy/studio.nitro")).default;
  const gateway = (await import("../src/lib/music-gateway.nitro")).default;
  const { mintInferenceToken } = await import("../src/lib/buzzy/inferenceToken");
  const { unitsInWindow, PLANS } = await import("../src/lib/buzzy/entitlements");
  const sql = await getSql();
  const userId = "bz021-http-user";
  const sessionToken = "bz021-local-session";
  const jobId = "bz021-http-track";
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    VALUES (${userId}, 'BZ021 test', 'bz021-http@example.test', true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
    VALUES ('bz021-session', ${sessionToken}, ${userId}, now() + interval '1 day', now(), now())`;
  await sql`INSERT INTO buzzy_jobs (id, user_id, title, data)
    VALUES (${jobId}, ${userId}, 'Allowance test', '{"music":{"prompt":"Instrumental","seconds":20}}'::jsonb)`;
  const musicToken = mintInferenceToken({ userId, scope: "music" }).token!;
  assert.ok(musicToken);
  const apps = {
    web: new H3().all("/**", chat),
    studio: new H3().all("/**", studio),
    desktop: new H3().all("/**", gateway),
  };
  type Lane = "web" | "studio-render" | "studio-edit" | "desktop";
  const call = async (lane: Lane) => {
    const desktop = lane === "desktop";
    const isStudio = lane.startsWith("studio-");
    const path = desktop ? "/api/inference/music" : isStudio ? "/api/buzzy/studio" : "/api/buzzy/music";
    const body = isStudio
      ? { jobId, action: lane === "studio-edit" ? "edit" : "render", instruction: "Add strings", fromMs: 0, toMs: 10000 }
      : { prompt: "A short instrumental", seconds: 20 };
    const response = await apps[desktop ? "desktop" : isStudio ? "studio" : "web"].fetch(new Request(`http://bz021.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${desktop ? musicToken : sessionToken}` },
      body: JSON.stringify(body),
    }));
    return { lane, status: response.status, text: await response.text() };
  };

  for (const lanes of [["web"], ["studio-render"], ["studio-edit"], ["desktop"],
    ["web", "studio-render", "studio-edit", "desktop"]] as Lane[][]) {
    await sql`DELETE FROM bz_usage WHERE user_id = ${userId}`;
    const limit = PLANS.starter.musicSecondsPerDay;
    await sql`INSERT INTO bz_usage (user_id, scope, units, status) VALUES (${userId}, 'music', ${limit - 20}, 'ok')`;
    providerWait = new Promise<void>((resolve) => { release = resolve; });
    const before = providerCalls;
    const completed: Array<{ status: number; text: string }> = [];
    const pending = Array.from({ length: 12 }, (_, i) => call(lanes[i % lanes.length]).then((r) => { completed.push(r); return r; }));
    try {
      const deadline = Date.now() + 10000;
      while ((completed.length !== 11 || providerCalls === before) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(completed.length, 11, JSON.stringify(completed));
      assert.equal(providerCalls - before, 1, "only the admitted request may reach the provider");
      assert.ok(completed.every((r) => r.status === 429 && JSON.parse(r.text).code === "quota_exhausted"), JSON.stringify(completed));
      assert.equal(await unitsInWindow(userId, "music"), limit, "pending audio already occupies the last seconds");
    } finally { release(); await Promise.all(pending); }
    const results = await Promise.all(pending);
    const success = results.filter((r) => r.status === 200);
    assert.equal(success.length, 1, JSON.stringify(results));
    assert.equal(await unitsInWindow(userId, "music"), limit, "settlement adds no second charge");
    if (success[0].lane === "desktop") {
      assert.match(success[0].text, /BZ021 stand-in audio/);
    } else {
      const body = JSON.parse(success[0].text);
      assert.equal(body.ok, true);
      assert.ok(body.asset?.id || body.assetId, "success includes the stored audio asset");
    }
    const [counts] = await sql<{ charged: number; refused: number }>`SELECT
      COUNT(*) FILTER (WHERE status = 'ok') AS charged,
      COUNT(*) FILTER (WHERE status = 'refused' AND units = 0) AS refused
      FROM bz_usage WHERE user_id = ${userId}`;
    assert.equal(counts.charged, 2, "one seed plus one settled reservation");
    assert.equal(counts.refused, 11);
    console.log(`PASS ${lanes.join("+")}: 1 success, 11 HTTP 429 refusals before provider completion; 900/900 seconds`);
  }
} finally {
  release();
  await (await getPglite()).close();
  globalThis.fetch = originalFetch;
}
