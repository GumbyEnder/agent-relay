// npx tsx scripts/test-sweep-lockdown-midway.ts
// Lockdown switched on while something is already under way: a file being given its search words, and
// a model that fails in the middle of a turn or a job. No database, no network: fakes only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../src/lib/db";

process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:48776/v1";
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_CHAT_MODELS = JSON.stringify([{ label: "Marvin", model: "answers" }, { label: "Other", model: "neighbour" }]);

let asked: string[] = [];
let answer: () => Response | Promise<Response> = () => { throw new Error("no model may be asked"); };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input instanceof Request ? input.url : input).endsWith("/models")) return Response.json({ data: [] });
  asked.push(JSON.parse(String(init?.body)).model);
  return answer();
}) as typeof fetch;

const { enrichLater } = await import("../src/lib/buzzy/tags");
const { onTheirAi, theirAiRunner } = await import("../src/lib/buzzy/theirAi");
const { chatCompletion, chatCompletionStream, sameModelOnly, withSameModelOnly } = await import("../src/lib/buzzy/llm");

/** The saved mode, and the search words that get written. */
function account(mode: string | Error) {
  const a = { mode, reads: 0, source: "", sql: null as unknown as Sql };
  a.sql = (async (strings: TemplateStringsArray, ...v: unknown[]) => {
    const q = strings.join("?").replace(/\s+/g, " ");
    if (q.includes("FROM buzzy_privacy_mode")) { a.reads++; if (a.mode instanceof Error) throw a.mode; return [{ mode: a.mode }]; }
    if (q.includes("INSERT INTO buzzy_asset_tags")) { a.source = String(v[5]); return []; }
    if (q.includes("FROM buzzy_asset_tags") || q.includes("FROM buzzy_user_ai_keys")) return [];
    throw new Error("unexpected query: " + q);
  }) as unknown as Sql;
  return a;
}
const words = (n: number) => Response.json({ model: "answers", choices: [{ finish_reason: "stop", message: {
  content: JSON.stringify({ description: "A barn.", tags: Array.from({ length: n }, (_, i) => `barn word ${i}`) }) } }] });
const file = { prompt: "a red barn at dusk", filename: "barn.png", contentType: "image/png" };
const tagged = async (a: ReturnType<typeof account>) => { asked = []; await enrichLater(a.sql, "u", 7, file); return [a.source, asked.length]; };

test("a file made as Lockdown comes on gets its search words here, whoever saved it", async () => {
  answer = () => words(50);
  assert.deepEqual(await tagged(account("lockdown")), ["words", 0]);
  assert.deepEqual(await tagged(account(new Error("connection reset"))), ["words", 0]);
  assert.deepEqual(await withSameModelOnly(true, () => tagged(account("advocate"))), ["words", 0]);
  assert.deepEqual(await tagged(account("advocate")), ["model", 1], "outside Lockdown the model still writes them");
});

test("Lockdown between the two asks for search words: the second is not sent", async () => {
  const a = account("advocate");
  answer = () => { a.mode = "lockdown"; return words(5); };
  assert.deepEqual(await tagged(a), ["model", 1]);
  answer = () => words(5);
  assert.deepEqual(await tagged(account("advocate")), ["model", 2]);
});

const hi = [{ role: "user", content: "hi" }];
const lanes = {
  whole: () => chatCompletion(hi),
  streamed: () => chatCompletionStream(hi, undefined, () => {}),
};
const failures = {
  "an error": () => new Response("busy", { status: 500 }),
  silence: () => new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } }),
};

test("a model that fails after Lockdown came on is not replaced, and stays unreplaced", async () => {
  for (const [lane, ask] of Object.entries(lanes)) for (const [how, failure] of Object.entries(failures)) {
    const silentWhole = lane === "whole" && how === "silence";
    const fails = silentWhole ? () => Response.json({ model: "x", choices: [{ message: { content: "" }, finish_reason: "stop" }] }) : failure;
    for (const flip of [true, false]) {
      const a = account("advocate");
      asked = [];
      answer = () => { if (flip) a.mode = "lockdown"; return fails(); };
      const run = await theirAiRunner(a.sql, "u");
      await run(async () => {
        await ask().catch(() => {});
        assert.equal(asked.includes("neighbour"), !flip, `${lane}, ${how}, ${flip ? "Lockdown came on" : "outside Lockdown"}: ${asked}`);
        if (!flip) return;
        // Off again before the work ends: what began under Lockdown keeps its one AI to the end.
        a.mode = "advocate";
        asked = [];
        answer = fails;
        assert.equal(sameModelOnly(), true);
        await ask().catch(() => {});
        assert.deepEqual([...new Set(asked)], ["answers"]);
      });
    }
  }
});

test("the mode is only asked for again when a model has failed", async () => {
  const a = account("advocate");
  answer = () => Response.json({ model: "answers", choices: [{ message: { content: "Fine." }, finish_reason: "stop" }] });
  await onTheirAi(a.sql, "u", async () => { for (let i = 0; i < 3; i++) await lanes.whole(); });
  assert.equal(a.reads, 1, "once, when the work began");
});

test("one check inside another: either says Lockdown, and neither undoes the other", async () => {
  answer = failures["an error"];
  const tried = async (outer: boolean, inner: boolean) => {
    asked = [];
    await withSameModelOnly(async () => outer, () => withSameModelOnly(async () => inner, () => lanes.whole())).catch(() => {});
    return asked.includes("neighbour");
  };
  assert.deepEqual([await tried(true, false), await tried(false, true), await tried(false, false)], [false, false, true]);
  asked = [];
  await withSameModelOnly(async () => { throw new Error("no answer"); }, () => lanes.whole()).catch(() => {});
  assert.equal(asked.includes("neighbour"), false, "a check that fails counts as Lockdown");
});
