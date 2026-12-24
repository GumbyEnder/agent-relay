// npx tsx scripts/test-sweep-scheduled-lockdown.ts
// A due scheduled job in Lockdown runs as a Lockdown turn on the person's own AI; outside it, it runs
// exactly as it did. The turn is handed in, the database is a fake, and no network is touched.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../src/lib/db";

process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:48791/v1"; // lets a key point at this machine
process.env.BZ_CHAT_KEY = "local-test";
globalThis.fetch = (async () => { throw new Error("no network in this test"); }) as typeof fetch;

const { runScheduledJob } = await import("../src/lib/buzzy/scheduledRun");
// Keys are only sealed with a real secret.
process.env.BZ_KEY_SEAL_SECRET = "test-only-seal-secret-for-scheduled-lockdown";
const { sealSecret } = await import("../src/lib/buzzy/userKeys");
const { sameModelOnly, usingOwnKey } = await import("../src/lib/buzzy/llm");
type Turn = Parameters<typeof runScheduledJob>[2]["turn"];

const job = { id: "job_1", user_id: "u", company_id: null, name: "Weekly note", prompt: "Write the weekly note", cadence: "weekly" };
const goodKey = () => ({ base_url: "http://127.0.0.1:48792/v1", model: "their-model", key_sealed: sealSecret("their-own-key") });
const lostKey = () => ({ ...goodKey(), key_sealed: "v1.a.b.c" });

async function run(o: { mode?: string | Error; key?: Record<string, unknown>; says?: Record<string, unknown> | Error }) {
  const wrote: string[] = [], asked: Array<{ req: Record<string, unknown>; ownKey: boolean; oneModel: boolean }> = [];
  const sql = (async (strings: TemplateStringsArray, ...v: unknown[]) => {
    const q = strings.join("?").replace(/\s+/g, " ").trim();
    if (q.includes("FROM buzzy_privacy_mode")) { if (o.mode instanceof Error) throw o.mode; return o.mode ? [{ mode: o.mode }] : []; }
    if (q.includes("FROM buzzy_user_ai_keys")) return o.key ? [o.key] : [];
    if (q.startsWith("UPDATE buzzy_scheduled_jobs")) wrote.push("result: " + v.find((x) => typeof x === "string" && /^(draft|run)/.test(x)));
    else if (q.startsWith("INSERT INTO buzzy_jobs")) { wrote.push("draft"); return [{ id: v[0] }]; }
    return [];
  }) as unknown as Sql;
  const turn = (async (req: Record<string, unknown>) => {
    asked.push({ req, ownKey: usingOwnKey(), oneModel: sameModelOnly() });
    if (o.says instanceof Error) throw o.says;
    return o.says ?? { ok: true, reply: "The weekly note." };
  }) as unknown as Turn;
  const outcome = await runScheduledJob(sql, job, { turn });
  return { outcome, asked, wrote };
}

const asBefore = {
  userId: "u", jobId: null, sessionId: null, unattended: true, jobContext: undefined, companyName: null, companyFacts: [],
  message: "Write the weekly note\n\n(This is a scheduled run — produce the draft; it will wait for approval.)",
};

test("outside Lockdown the turn is the one it was: no mode, BeeZilla's account, any model", async () => {
  for (const mode of ["advocate", "open", undefined]) {
    for (const key of [undefined, goodKey(), lostKey()]) {
      const r = await run({ mode, key });
      assert.deepEqual(r.asked, [{ req: asBefore, ownKey: false, oneModel: false }]);
      assert.ok(!("privacy" in r.asked[0]!.req));
      assert.ok(r.outcome.draftId && !r.outcome.error);
      assert.deepEqual(r.wrote, ["draft", "result: draft created: " + r.outcome.draftId]);
    }
  }
});

test("in Lockdown it is a Lockdown turn, on one model, and on their own key when there is one", async () => {
  for (const mode of ["lockdown", new Error("connection reset")]) {
    assert.deepEqual((await run({ mode })).asked, [{ req: { ...asBefore, privacy: "lockdown" }, ownKey: false, oneModel: true }]);
    assert.deepEqual((await run({ mode, key: goodKey() })).asked, [{ req: { ...asBefore, privacy: "lockdown" }, ownKey: true, oneModel: true }]);
  }
});

test("in Lockdown a saved key that can't be used stops the job before its turn, and the job says why", async () => {
  const r = await run({ mode: "lockdown", key: lostKey() });
  assert.deepEqual(r.asked, []);
  assert.match(r.outcome.error ?? "", /own AI key can't be used/);
  assert.equal(r.wrote.length, 1);
  assert.match(r.wrote[0]!, /^result: run failed: Your own AI key/);
});

test("a turn that fails or throws is recorded as before, and never stops the next job", async () => {
  const failed = await run({ says: { ok: false, error: "no answer" } });
  assert.deepEqual([failed.outcome, failed.wrote], [{ id: "job_1", error: "no answer" }, ["result: run failed: no answer"]]);
  const threw = await run({ says: new Error("broken") });
  assert.deepEqual([threw.outcome, threw.wrote], [{ id: "job_1", error: "Error: broken" }, ["result: run threw: Error: broken"]]);
});
