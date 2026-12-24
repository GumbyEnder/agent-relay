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
function fake(session: Session, messages: Array<{ role: string; content: string }>, mode = "advocate") {
  return (async (strings: TemplateStringsArray, ...v: unknown[]) => {
    const q = strings.join("?").replace(/\s+/g, " ");
    if (q.includes("FROM buzzy_privacy_mode")) return [{ mode }];
    if (q.includes("count(*)")) return [{ n: messages.length }];
    if (q.includes("SELECT role, content")) return [...messages].reverse();
    if (q.includes("FROM buzzy_sessions")) return [{ ...session }];
    if (q.includes("SET summary =")) { session.summary = v[0] as string; session.category = v[1] as string; session.summary_messages = v[2] as number; return []; }
    if (q.includes("SET title =")) {
      if (!session.title_custom && (!q.includes("'New session'") || session.title === "New session")) session.title = v[0] as string;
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

test("a private conversation: no model is asked, its topic is Chat, its line is the person's own words", async () => {
  for (const mode of ["advocate", "open", "lockdown"]) {
    const s = await label(fresh(), said("Help me plan the week. Thanks", "I was diagnosed with diabetes on Monday"), mode);
    assert.deepEqual(asked, [], mode);
    assert.deepEqual(s, { title: "Help me plan the week", summary: "Help me plan the week. Thanks", category: "chat", summary_messages: 4 }, mode);
  }
});

test("one that turns private keeps the labels it had, and the count still moves", async () => {
  const s = await label(fresh({ title: "Week plan", summary: "Planning the week.", category: "plans", summary_messages: 2 }), said("Help me plan the week", "My divorce is on Tuesday"));
  assert.deepEqual([asked, s], [[], { title: "Week plan", summary: "Planning the week.", category: "plans", summary_messages: 4 }]);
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
