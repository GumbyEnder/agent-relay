// npx tsx scripts/test-sweep-lockdown-labels.ts
// A conversation's title, line and topic in Lockdown: made from the person's words, no model asked.
// And how work outside a chat turn picks its AI (theirAi.ts). No database, no network: fakes only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../src/lib/db";

process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:48774/v1";
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_CHAT_MODELS = JSON.stringify([{ label: "Marvin", model: "answers" }, { label: "Other", model: "neighbour" }]);
process.env.BZ_SUMMARY_MODEL = "labels";

let asked: Array<{ url: string; model: string }> = [];
let answer: () => Response = () => { throw new Error("no model may be asked"); };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.endsWith("/models")) return Response.json({ data: [] });
  asked.push({ url, model: JSON.parse(String(init?.body)).model });
  return answer();
}) as typeof fetch;

const { summarizeSessionNow } = await import("../src/lib/buzzy/sessions");
const { onTheirAi, theirAiRunner, OwnKeyUnusable } = await import("../src/lib/buzzy/theirAi");
// Keys are only sealed with a real secret.
process.env.BZ_KEY_SEAL_SECRET = "test-only-seal-secret-for-lockdown-labels";
const { ownKeyFor, overrideFor, sealSecret } = await import("../src/lib/buzzy/userKeys");
const { chatCompletion, withSameModelOnly } = await import("../src/lib/buzzy/llm");

interface Session { title: string; title_custom?: boolean; summary: string | null; category: string | null; summary_messages: number }
/** The three tables these functions read, just enough of them. */
function fake(o: { mode?: string | Error; session?: Session; messages?: Array<{ role: string; content: string }>; key?: Record<string, unknown> | Error }) {
  const s = o.session;
  return (async (strings: TemplateStringsArray, ...v: unknown[]) => {
    const q = strings.join("?").replace(/\s+/g, " ");
    if (q.includes("FROM buzzy_privacy_mode")) { if (o.mode instanceof Error) throw o.mode; return o.mode ? [{ mode: o.mode }] : []; }
    if (q.includes("FROM buzzy_user_ai_keys")) { if (o.key instanceof Error) throw o.key; return o.key ? [o.key] : []; }
    if (q.includes("s.summary_messages > 0")) return s && !s.summary && !s.category && s.summary_messages > 0 && s.summary_messages >= (o.messages?.length ?? 0) ? [{ one: 1 }] : [];   // called private already
    if (q.includes("count(*)")) return [{ n: o.messages?.length ?? 0 }];
    if (q.includes("SELECT role, content")) return [...(o.messages ?? [])].reverse();
    if (q.includes("FROM buzzy_sessions")) return s ? [{ ...s }] : [];
    if (q.includes("SET summary =")) { s!.summary = v[0] as string; s!.category = v[1] as string; s!.summary_messages = v[2] as number; return []; }
    if (q.includes("SET title =")) {
      const derived = q.includes("'New session'");
      if (!s!.title_custom && (!derived || !s!.title.trim() || s!.title === "New session")) s!.title = v[0] as string;
      return [];
    }
    throw new Error("unexpected query: " + q);
  }) as unknown as Sql;
}
const talk = [
  { role: "user", content: "Please schedule a meeting for tomorrow. Thanks" },
  { role: "assistant", content: "Done." },
  { role: "user", content: "And the budget, what will it cost?" },
  { role: "assistant", content: "About ten." },
];
const fresh = (): Session => ({ title: "New session", summary: null, category: null, summary_messages: 0 });

test("Lockdown: title, line and topic come from the person's words, with no request", async () => {
  asked = [];
  const session = fresh();
  await summarizeSessionNow(fake({ mode: "lockdown", session, messages: talk.slice(0, 2) }), "s", "u");
  assert.deepEqual(session, { title: "Please schedule a meeting for tomorrow", summary: talk[0]!.content, category: "plans", summary_messages: 2 });
  assert.deepEqual(asked, []);
});

test("Lockdown: labels a conversation already has are kept, and the count still moves", async () => {
  asked = [];
  const session = { title: "Team meeting", summary: "Set up tomorrow's meeting.", category: "email", summary_messages: 2 };
  await summarizeSessionNow(fake({ mode: "lockdown", session, messages: talk }), "s", "u");
  assert.deepEqual(session, { title: "Team meeting", summary: "Set up tomorrow's meeting.", category: "email", summary_messages: 4 });
  const named = { ...fresh(), title: "New session", title_custom: true };
  await summarizeSessionNow(fake({ mode: "lockdown", session: named, messages: talk }), "s", "u");
  assert.equal(named.title, "New session", "a name the person typed is theirs");
  assert.deepEqual(asked, []);
});

test("a mode that can't be read, or a turn already kept to one model, asks nobody either", async () => {
  asked = [];
  await summarizeSessionNow(fake({ mode: new Error("connection reset"), session: fresh(), messages: talk }), "s", "u");
  await withSameModelOnly(true, () => summarizeSessionNow(fake({ mode: "advocate", session: fresh(), messages: talk }), "s", "u"));
  assert.deepEqual(asked, []);
});

test("outside Lockdown the model still names it, over what was there", async () => {
  asked = [];
  answer = () => Response.json({ model: "labels", choices: [{ message: { content: '{"title":"Meeting budget","summary":"What it costs.","category":"research"}' }, finish_reason: "stop" }] });
  for (const mode of ["advocate", "open", undefined]) {
    const session = { title: "Team meeting", summary: "Old line.", category: "plans", summary_messages: 2 };
    await summarizeSessionNow(fake({ mode, session, messages: talk }), "s", "u");
    assert.deepEqual(session, { title: "Meeting budget", summary: "What it costs.", category: "research", summary_messages: 4 });
  }
  assert.deepEqual(asked.map((a) => a.model), ["labels", "labels", "labels"]);
});

const saved = (over: Record<string, unknown> = {}) => ({ base_url: "http://127.0.0.1:48775/v1", model: "their-model", key_sealed: sealSecret("their-own-key"), ...over });
const noTable = Object.assign(new Error("no table"), { code: "42P01" });

test("a saved key that can't be used is told apart from no key", async () => {
  assert.deepEqual(await ownKeyFor(fake({}), "u"), { kind: "none" });
  assert.deepEqual(await ownKeyFor(fake({ key: noTable }), "u"), { kind: "none" });
  assert.deepEqual(await ownKeyFor(fake({ key: saved() }), "u"),
    { kind: "ready", override: { baseUrl: "http://127.0.0.1:48775/v1", apiKey: "their-own-key", model: "their-model" } });
  for (const key of [saved({ key_sealed: "v1.a.b.c" }), saved({ base_url: "ftp://example.test" }), new Error("connection reset")]) {
    assert.deepEqual(await ownKeyFor(fake({ key }), "u"), { kind: "unusable" });
    assert.equal(await overrideFor(fake({ key }), "u"), null, "outside Lockdown it still counts as no key");
  }
});

test("work outside a turn: unchanged outside Lockdown, their one AI inside it, never BeeZilla's instead of theirs", async () => {
  answer = () => Response.json({ model: "x", choices: [{ message: { content: "Fine." }, finish_reason: "stop" }] });
  const go = () => chatCompletion([{ role: "user", content: "hi" }]);
  const lost = saved({ key_sealed: "v1.a.b.c" });
  asked = [];
  await onTheirAi(fake({ mode: "advocate", key: saved() }), "u", go);
  await onTheirAi(fake({ mode: "advocate", key: lost }), "u", go);
  await onTheirAi(fake({ mode: "lockdown", key: saved() }), "u", go);
  await onTheirAi(fake({ mode: "lockdown" }), "u", go);
  assert.deepEqual(asked.map((a) => [new URL(a.url).port, a.model]),
    [["48774", "answers"], ["48774", "answers"], ["48775", "their-model"], ["48774", "answers"]]);
  asked = [];
  let ran = false;
  await assert.rejects(onTheirAi(fake({ mode: "lockdown", key: lost }), "u", async () => { ran = true; return go(); }),
    (e: unknown) => e instanceof OwnKeyUnusable && e.code === "own_key_unusable");
  assert.deepEqual([ran, asked], [false, []]);
  let through = 0;
  const outside = <T>(fn: () => Promise<T>) => { through++; return fn(); };
  await (await theirAiRunner(fake({ mode: "open" }), "u", outside))(go);
  assert.deepEqual([through, asked.length], [1, 1], "outside Lockdown the work goes the caller's own way");
  await (await theirAiRunner(fake({ mode: "lockdown" }), "u", outside))(go);
  assert.equal(through, 1);
});

test("one model only: a silent model is asked twice, and no neighbour is tried", async () => {
  answer = () => Response.json({ model: "x", choices: [{ message: { content: "" }, finish_reason: "stop" }] });
  const tried = async (on: boolean) => {
    asked = [];
    await withSameModelOnly(on, () => chatCompletion([{ role: "user", content: "hi" }])).catch(() => {});
    return asked.map((a) => a.model);
  };
  assert.deepEqual(await tried(true), ["answers", "answers"]);
  assert.deepEqual(await tried(false), ["answers", "answers", "neighbour", "neighbour"]);
});
