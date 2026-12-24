// npx tsx scripts/test-sweep-no-private-labels.ts
// Something private gets no name of its own: no Health or Money topic on a new conversation, no
// health, family, legal or money place in the memory, and no model asked to put a line under it.
// What already has such a label keeps it. No database, no network: fakes only (the tidy's half,
// with a database, is in scripts/test-brain.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../src/lib/db";
import { GENERAL, SUBJECTS, domainsForJob, mapLabel, subjectOf, subjectOfAny, subjectOfJob } from "../src/lib/buzzy/brainMap";
import { SESSION_CATEGORIES, categorize, categoryOf, parseSummaryReply, publicCategories } from "../src/lib/buzzy/sessionCategories";
import { pinFields } from "../src/lib/buzzy/sessionList";
import { domainsFromSubjects } from "../src/lib/buzzy/orchestrate";

process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:48775/v1";
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_SUMMARY_MODEL = "labels";

let asked: string[] = [];
let answer = { title: "A new name", summary: "What it is about.", category: "writing" };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input instanceof Request ? input.url : input).endsWith("/models")) return Response.json({ data: [] });
  asked.push(String(init?.body));
  return Response.json({ model: "labels", choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: "stop" }] });
}) as typeof fetch;
const { summarizeSessionNow } = await import("../src/lib/buzzy/sessions");

const RETIRED_TOPICS = ["money", "health"];
const RETIRED_SUBJECTS = ["legal", "money", "health", "family"];

test("a conversation's topic is never Health or Money, however plain the words", () => {
  for (const c of SESSION_CATEGORIES) {
    const got = categorize(c.words.join(" "));
    assert.ok(!RETIRED_TOPICS.includes(got), `${c.key}: ${got}`);
  }
  assert.equal(categorize("My budget, a loan and my savings"), "chat");
  assert.equal(categorize("My diet, my sleep and my therapy"), "chat");
  assert.equal(categorize("Email me the budget"), "email", "the other topics still find theirs");
  for (const k of RETIRED_TOPICS) assert.equal(parseSummaryReply(JSON.stringify({ title: "Some name", category: k })).category, null);
});

test("a topic saved before still shows its name", () => {
  assert.deepEqual(RETIRED_TOPICS.map((k) => categoryOf(k).label), ["Money", "Health"]);
  assert.deepEqual(RETIRED_TOPICS.filter((k) => !publicCategories().some((c) => c.key === k)), []);
  assert.deepEqual([pinFields({ category: "health" }).category, pinFields({ category: "health" }).emoji], ["health", "❤️"]);
  assert.equal(pinFields({ category: null, title: "My diet and my sleep" }).category, "chat", "one never labelled is not labelled now");
});

test("a memory place is never health, family, legal or money", () => {
  for (const [text, want] of [
    ["The doctor said to exercise", "general"],
    ["I was diagnosed with diabetes last week", "general"],
    ["The kids and their mom", "general"],
    ["Ask the attorney about it", "general"],
    ["My taxes and my savings", "general"],
    ["My divorce, and a hotel for the week", "general"], // plainly private: not under travel either
    ["A budget for the kitchen remodel", "home"],
    ["The contract with our new customer", "business"],
  ] as const) assert.equal(subjectOf(text), want, text);
  for (const s of SUBJECTS) if (RETIRED_SUBJECTS.includes(s.id)) assert.equal(mapLabel(`knowledge/${s.id}`), s.label, "an old place keeps its name");
});

test("something private ends the search for a subject; nothing in particular does not", () => {
  assert.equal(subjectOfAny("", "Weekend", "Booked the hotel"), "travel");
  assert.equal(subjectOfAny("Kitchen remodel", "About my divorce"), "home", "the job it belongs to comes first");
  assert.equal(subjectOfAny("My divorce", "Booked the hotel"), GENERAL.id);
  assert.equal(subjectOfAny("Weekend", "Chemo starts on Monday", "Booked the hotel"), GENERAL.id);
  assert.equal(subjectOfAny(null, undefined), GENERAL.id);
});

test("an agent someone makes for such a job keeps its folder", () => {
  assert.equal(subjectOfJob("my taxes"), "money");
  assert.deepEqual(domainsForJob("my taxes"), ["knowledge/money"]);
  assert.deepEqual(domainsForJob("running"), ["knowledge/health"]);
  assert.deepEqual(domainsFromSubjects(["money", "lawyers", "the kids"], "x"), ["knowledge/money", "knowledge/legal", "knowledge/family"]);
});

interface Session { title: string; title_custom?: boolean; summary: string | null; category: string | null; summary_messages: number }
/** The tables the summariser reads, just enough of them. */
function fake(session: Session, messages: Array<{ role: string; content: string }>, mode = "advocate", newest = Infinity) {
  return (async (strings: TemplateStringsArray, ...v: unknown[]) => {
    const q = strings.join("?").replace(/\s+/g, " ");
    if (q.includes("FROM buzzy_privacy_mode")) return [{ mode }];
    if (q.includes("s.summary_messages > 0")) return !session.summary && !session.category && session.summary_messages > 0 && session.summary_messages >= messages.length ? [{ one: 1 }] : [];   // called private already
    if (q.includes("count(*)")) return [{ n: messages.length }];
    if (q.includes("SELECT role, content")) return [...messages].reverse().slice(0, newest);
    if (q.includes("SELECT content")) return messages.filter((m) => m.role === "user");
    if (q.includes("summary = NULL")) { // what a private conversation is called (sessions.ts)
      if (!session.title_custom) session.title = v[0] as string;
      session.summary = null; session.category = null; session.summary_messages = 0;
      return [];
    }
    if (q.includes("FROM buzzy_sessions")) return [{ ...session }];
    if (q.includes("SET summary =")) { session.summary = v[0] as string; session.category = v[1] as string; session.summary_messages = v[2] as number; return []; }
    if (q.includes("SET title =")) {
      if (!session.title_custom && (!q.includes("'New session'") || ["New session", "Private conversation"].includes(session.title))) session.title = v[0] as string;
      return [];
    }
    throw new Error("unexpected query: " + q);
  }) as unknown as Sql;
}
const said = (...lines: string[]) => lines.flatMap((content) => [{ role: "user", content }, { role: "assistant", content: "Noted." }]);
const fresh = (over: Partial<Session> = {}): Session => ({ title: "New session", summary: null, category: null, summary_messages: 0, ...over });
const label = async (session: Session, messages: Array<{ role: string; content: string }>, mode?: string) => {
  asked = [];
  await summarizeSessionNow(fake(session, messages, mode), "s", "u");
  return session;
};

test("a private conversation: no model is asked, its name says only that, and it has no line and no topic", async () => {
  for (const mode of ["advocate", "open", "lockdown"]) {
    const s = await label(fresh(), said("Help me plan the week. Thanks", "I was diagnosed with diabetes on Monday"), mode);
    assert.deepEqual(asked, [], mode);
    assert.deepEqual(s, { title: "Private conversation", summary: null, category: null, summary_messages: 0 }, mode);
  }
  const had = { title: "Week plan", summary: "Planning the week.", category: "plans", summary_messages: 2 };
  const talk = said("Help me plan the week", "My divorce is on Tuesday");
  assert.equal((await label({ ...had }, talk)).title, "Private conversation", "also one that turns into that");
  assert.equal((await label({ ...had, title_custom: true }, talk)).title, "Week plan", "a name they typed is theirs");
});

test("one the rules only suspect: no model is asked, and none of what they suspect is a name or a line", async () => {
  for (const mode of ["advocate", "open", "lockdown"]) {
    const s = await label(fresh(), said("the lump is bigger", "Help me plan the week. Thanks"), mode);
    assert.deepEqual([asked, s], [[], { title: "Help me plan the week", summary: "Help me plan the week. Thanks", category: "chat", summary_messages: 4 }], mode);
    assert.deepEqual([(await label(fresh(), said("the lump is bigger"), mode)).title, asked], ["Private conversation", []], mode);
  }
  const kept = await label(fresh({ title: "Week plan", summary: "Planning the week.", category: "plans", summary_messages: 2 }), said("the lump is bigger", "blood sugar chart"));
  assert.deepEqual([asked, kept], [[], { title: "Week plan", summary: "Planning the week.", category: "plans", summary_messages: 4 }], "labels it had stay, and the count still moves");
});

test("one about work with a private line in it is named for the work, and the line goes nowhere", async () => {
  const s = await label(fresh(), said("Write a poster headline", "Make the poster bigger", "My divorce is on Tuesday", "Change the poster colours"));
  assert.deepEqual([s.title, asked.length], ["A new name", 1]);
  assert.doesNotMatch(JSON.parse(asked[0]!).messages.at(-1).content, /divorce|Tuesday/);
});

test("asked to name it, BeeZilla does, whatever it is about; and that name is not taken away later", async () => {
  const talk = said("My wife and I are separating.", "the lump is bigger", "Call this chat Separation papers");
  assert.deepEqual([(await label(fresh(), talk)).title, asked.length], ["A new name", 1]);
  const lots = said("Call this chat Separation papers", ...Array.from({ length: 30 }, () => "My wife and I are separating."));
  asked = [];
  const s = fresh({ title: "A new name", summary: "What it is about.", category: "chat" });
  await summarizeSessionNow(fake(s, lots, "advocate", 40), "s", "u");
  assert.deepEqual([s.title, s.summary, asked], ["A new name", "What it is about.", []], "the ask is long past, and still counts");
  assert.doesNotMatch((await label(fresh(), talk, "lockdown")).title, /wife|separating|lump/i, "in Lockdown no model names it, and neither do its private words");
});

test("a private name is not sent out either, once the words behind it are long past", async () => {
  await label(fresh({ title: "My divorce", summary: "My divorce", category: "chat" }), said("And the poster?"));
  assert.deepEqual(asked, []);
});

test("an ordinary conversation is still named by the model, which is not offered the old topics", async () => {
  const s = await label(fresh(), said("Write a poster headline"));
  assert.deepEqual([s.title, s.summary, s.category], ["A new name", "What it is about.", "writing"]);
  assert.equal(asked.length, 1);
  assert.doesNotMatch(asked[0]!, /health \(Health\)|money \(Money\)/);
  assert.match(asked[0]!, /writing \(Articles and writing\)/);
  answer = { ...answer, category: "money" };
  assert.equal((await label(fresh(), said("Write a poster headline"))).category, "writing", "one it names anyway is not taken");
});

test("a Health or Money topic saved before stays when the conversation goes on", async () => {
  answer = { ...answer, category: "writing" };
  const s = await label(fresh({ title: "Gym days", summary: "Old line.", category: "health" }), said("Write a poster headline"));
  assert.deepEqual([s.title, s.category, asked.length], ["A new name", "health", 1]);
  assert.equal((await label(fresh({ category: "email" }), said("Write a poster headline"))).category, "writing", "any other topic still follows the talk");
});
