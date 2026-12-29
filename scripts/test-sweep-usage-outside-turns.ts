/**
 * AI calls that run outside a chat turn are in the person's usage numbers too: a step of a saved flow
 * (runner.ts) and the search words for a file they uploaded (tags.ts). Each is one row, for the right
 * account; what already runs inside a turn stays that turn's and isn't counted twice.
 *
 * The real database helper with every migration, and a stand-in for the AI: nothing leaves this machine.
 *
 * Run: npx tsx scripts/test-sweep-usage-outside-turns.ts   (CI runs every test-sweep-* by name)
 */
import assert from "node:assert/strict";

delete process.env.DATABASE_URL;
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: "https://house.stand-in.test/v1", BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "answers", BZ_LLM_RETRY_MS: "1",
  BZ_CHAT_MODELS: JSON.stringify([{ label: "Marvin", model: "answers" }]),
});
let calls = 0, broken = false;
const TAGS = JSON.stringify({ description: "A harbour", tags: Array.from({ length: 60 }, (_, i) => `harbour word ${String.fromCharCode(97 + (i % 26))}${i}`) });
globalThis.fetch = (async (input: RequestInfo | URL) => {
  if (String(input).endsWith("/models")) return Response.json({ data: [{ id: "answers", pricing: { prompt: "0.000001", completion: "0.000002" } }] });
  calls++;
  if (broken) return new Response("no", { status: 400 });
  return Response.json({ model: "answers", choices: [{ message: { role: "assistant", content: TAGS }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
}) as typeof fetch;

const { getSql } = await import("../src/lib/db");
const { saveGraph } = await import("../src/lib/buzzy/graphs");
const { startRun } = await import("../src/lib/buzzy/runner");
const { enrichLater } = await import("../src/lib/buzzy/tags");
const { withUsageTurn } = await import("../src/lib/buzzy/usageLedger");
const sql = await getSql();

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void>) => {
  calls = 0; broken = false;
  try { await fn(); pass++; console.log(`ok ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}: ${(e as Error).stack}`); }
};
const rows = (user: string) => sql.query<Record<string, any>>("SELECT * FROM bz_usage_ledger WHERE user_id = $1 ORDER BY id", [user]);
const runOf = async (user: string) => {
  const g = await saveGraph(user, { title: "Two steps", nodes: [{ key: "a", kind: "agent", title: "Think" }, { key: "b", kind: "agent", title: "Write" }], edges: [{ from: "a", to: "b" }] } as unknown as Parameters<typeof saveGraph>[1]);
  const { runId } = await startRun(user, g.id);
  for (let i = 0; i < 200; i++) {
    const [r] = await sql.query<{ status: string }>("SELECT status FROM buzzy_graph_runs WHERE id = $1", [runId]);
    if (r!.status !== "running") return r!.status;
    await new Promise((d) => setTimeout(d, 20));
  }
  return "running";
};

await ok("each step of a saved flow is one row of the person's, with its tokens and price", async () => {
  assert.equal(await runOf("ann"), "done");
  const got = await rows("ann");
  assert.equal(got.length, calls);
  assert.ok(calls >= 2);
  for (const r of got) assert.deepEqual([r.kind, r.model, r.status, Number(r.prompt_tokens), Number(r.completion_tokens)], ["model_call", "answers", "ok", 10, 5]);
  assert.ok(got.every((r) => r.cost_usd !== null));
  assert.equal((await rows("ben")).length, 0);
});
await ok("search words for an upload are a row, and a failed call is one without numbers", async () => {
  await enrichLater(sql, "ben", 1, { prompt: "", filename: "harbour.png", contentType: "image/png" });
  assert.deepEqual([(await rows("ben")).length, calls], [1, 1]);
  broken = true;
  await enrichLater(sql, "ben", 2, { prompt: "", filename: "boat.png", contentType: "image/png" });
  const last = (await rows("ben")).at(-1)!;
  assert.deepEqual([last.status, last.prompt_tokens, last.cost_usd], ["error", null, null]);
});
await ok("inside a chat turn both stay that turn's, once", async () => {
  await withUsageTurn({ userId: "cat", turnId: "turn-cat", sessionId: "s1" }, async () => {
    await enrichLater(sql, "cat", 3, { prompt: "", filename: "harbour.png", contentType: "image/png" });
    assert.equal(await runOf("cat"), "done");
  });
  const got = await rows("cat");
  assert.equal(got.length, calls);
  assert.deepEqual([...new Set(got.map((r) => r.turn_id))], ["turn-cat"]);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
