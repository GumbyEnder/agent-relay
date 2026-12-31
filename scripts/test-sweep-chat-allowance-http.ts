/** BZ012: real web/board/desktop handlers share one allowance, even in flight. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
process.env.BZ_DEFAULT_PLAN = "free";
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_INFERENCE_SIGNING_KEY = "bz012-local-only-signing-key-for-tests";

let release = () => {};
let waitForProvider = Promise.resolve();
let providerCalls = 0;
let providerStatus = 200;
const provider = createServer(async (req, res) => {
  if (req.url === "/v1/models") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "stand-in", context_length: 32000 }] }));
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  // The conversation summary written in the background after a saved turn is not a turn: it
  // is answered at once and not counted (it can land while the next lane is being measured).
  if (body.model === "summary-stand-in") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: '{"title":"Hello","summary":"Hello","category":"other"}' } }] }));
    return;
  }
  providerCalls++;
  await waitForProvider;
  res.setHeader("content-type", "application/json");
  if (providerStatus !== 200) { res.writeHead(providerStatus).end("{}"); return; }
  const content = "Hello. How can I help?";
  if (body.stream) {
    res.setHeader("content-type", "text/event-stream");
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`
      + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  } else {
    res.end(JSON.stringify({ model: "stand-in", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
  }
});
await new Promise<void>((resolve, reject) => {
  const listen = () => provider.listen(40000 + Math.floor(Math.random() * 20000), "127.0.0.1", resolve);
  provider.on("error", (e: NodeJS.ErrnoException) => e.code === "EADDRINUSE" ? listen() : reject(e));
  listen();
});
const providerOrigin = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
process.env.BZ_CHAT_BASE_URL = `${providerOrigin}/v1`;
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "stand-in";
process.env.BZ_EXTRACT_MODEL = "stand-in";
process.env.BZ_SUMMARY_MODEL = "summary-stand-in";

// Neither an inherited key nor a background enrichment may reach a paid service.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.origin, providerOrigin, "this regression test only permits the local stand-in provider");
  return realFetch(input, init);
}) as typeof fetch;
const { getSql, getPglite } = await import("../src/lib/db");

try {
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const gateway = (await import("../src/lib/inference-gateway.nitro")).default;
  const { mintInferenceToken } = await import("../src/lib/buzzy/inferenceToken");
  const { unitsInWindow } = await import("../src/lib/buzzy/entitlements");
  const sql = await getSql();
  const userId = "bz012-http-user";
  const sessionToken = "bz012-local-session";
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    VALUES (${userId}, 'BZ012 test', 'bz012@example.test', true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
    VALUES ('bz012-session', ${sessionToken}, ${userId}, now() + interval '1 day', now(), now())`;
  const inferenceToken = mintInferenceToken({ userId }).token!;
  assert.ok(inferenceToken);
  const chatApp = new H3().all("/**", chat);
  const gatewayApp = new H3().all("/**", gateway);
  type Lane = "chat" | "board" | "desktop";
  const call = async (lane: Lane) => {
    const desktop = lane === "desktop";
    const path = desktop ? "/api/inference/chat/completions" : lane === "chat" ? "/api/buzzy/chat" : "/api/buzzy/board-orchestrate";
    const body = desktop ? { messages: [{ role: "user", content: "Hello" }] }
      : lane === "chat" ? { message: "Hello" } : { request: "Make a start and an end", map: "", known: [] };
    const response = await (desktop ? gatewayApp : chatApp).fetch(new Request(`http://127.0.0.1:48761${path}`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${desktop ? inferenceToken : sessionToken}` },
      body: JSON.stringify(body),
    }));
    return { status: response.status, text: await response.text() };
  };
  const waitUntil = async (condition: () => boolean) => {
    const deadline = Date.now() + 10000;
    while (!condition() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    assert.ok(condition(), "all excess requests must be refused while the admitted provider call is still pending");
  };

  for (const lanes of [["chat"], ["board"], ["desktop"], ["chat", "board", "desktop"]] as Lane[][]) {
    await sql`DELETE FROM bz_usage WHERE user_id = ${userId}`;
    await sql`INSERT INTO bz_usage (user_id, scope, units, status) VALUES (${userId}, 'inference', 99, 'ok')`;
    waitForProvider = new Promise<void>((resolve) => { release = resolve; });
    const before = providerCalls;
    const requests = Array.from({ length: 8 }, (_, i) => lanes[i % lanes.length]);
    const completed: Array<{ status: number; text: string }> = [];
    const pending = requests.map((lane) => call(lane).then((r) => { completed.push(r); return r; }));
    try {
      await waitUntil(() => completed.length === 7 && providerCalls > before);
      assert.equal(providerCalls - before, 1, "excess requests cannot reach the provider");
      assert.ok(completed.every((r) => r.status === 429 && JSON.parse(r.text).code === "quota_exhausted"), JSON.stringify(completed));
      assert.equal(await unitsInWindow(userId, "inference"), 100, "in-flight work already occupies the last slot");
    } finally { release(); }
    const results = await Promise.all(pending);
    assert.equal(results.filter((r) => r.status === 200).length, 1, JSON.stringify(results));
    assert.equal(await unitsInWindow(userId, "inference"), 100);
    console.log(`PASS ${lanes.join("+")}: 1 admitted, 7 refused before provider completion, usage 100/100`);
  }

  // Gateway errors release their reservation; settling a success charges once.
  for (const status of [401, 429, 500]) {
    await sql`DELETE FROM bz_usage WHERE user_id = ${userId}`;
    providerStatus = status;
    const failed = await call("desktop");
    assert.equal(failed.status, status === 429 ? 429 : 502);
    assert.equal(await unitsInWindow(userId, "inference"), 0);
    providerStatus = 200;
    assert.equal((await call("desktop")).status, 200);
    assert.equal(await unitsInWindow(userId, "inference"), 1);
  }
  console.log("PASS desktop provider auth/rate/error refunds and successful retries charge exactly once");
} finally {
  release();
  provider.closeAllConnections();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
