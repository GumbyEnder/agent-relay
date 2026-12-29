/**
 * The person's agents ask each other only through BeeZilla (docs/decisions/agents-ask-through-beezilla.md).
 *
 * One constant decides it (AGENT_TALK.onlyThroughBeezilla, agentTalk.ts), and both of its values are
 * checked here: what a turn is offered, what the asking agent is told, and what a direct ask that starts
 * anyway hears. No database and no model: the store is a stand-in that counts what it is asked, and any
 * request that would leave fails the test. Whole turns are in scripts/test-agent-talk.ts.
 *
 * Usage: npx tsx scripts/test-sweep-through-beezilla.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

delete process.env.DATABASE_URL;
const hv = await import("../src/lib/buzzy/agentTalk");
const ag = await import("../src/lib/buzzy/agents");
const reg = await import("../src/lib/buzzy/toolRegistry");

let ran = 0;
const ok = async (name: string, fn: () => unknown) => { await fn(); ran++; console.log(`  ok   ${name}`); };
/** Run with the constant set to `on`, and put it back as it was. */
const withRule = async <T>(on: boolean, fn: () => T | Promise<T>): Promise<T> => {
  const was = hv.AGENT_TALK.onlyThroughBeezilla;
  hv.AGENT_TALK.onlyThroughBeezilla = on;
  try { return await fn(); } finally { hv.AGENT_TALK.onlyThroughBeezilla = was; }
};

const bunny = { id: "ag_bunny", name: "Bunnyzilla", role: "calendars", instructions: "", face: "" };
const bull = { id: "ag_bull", name: "Bullzilla", role: "trips", instructions: "", face: "" };
const ready = [bunny, bull];
const named = "Please ask Bullzilla about the trip";
const plain = "What should I make for dinner on Friday?";

await ok("it is on as BeeZilla comes, and it is one constant in one file", () => {
  assert.equal(hv.AGENT_TALK.onlyThroughBeezilla, true);
  const src = readFileSync(new URL("../src/lib/buzzy/agentTalk.ts", import.meta.url), "utf8");
  assert.equal((src.match(/onlyThroughBeezilla: (?:true|false)/g) ?? []).length, 1);
});

for (const on of [true, false]) {
  const label = on ? "through BeeZilla" : "directly";
  await ok(`${label}: what each turn is offered`, () => withRule(on, () => {
    const offer = (agent: typeof bunny | null, message: string, more = {}) => hv.talkOffer({ agent, ready, message, ...more });
    assert.deepEqual(offer(bunny, named), { askBzilla: true, askAgent: !on });
    assert.deepEqual(offer(bunny, "plan the trips"), { askBzilla: true, askAgent: !on }, "a word of the job counts as the name does");
    assert.deepEqual(offer(bunny, plain), { askBzilla: true, askAgent: false });
    assert.deepEqual(offer({ ...bunny, role: "" }, named), { askBzilla: false, askAgent: false }, "no job yet");
    assert.deepEqual(offer(null, named), { askBzilla: false, askAgent: true }, "BeeZilla still asks any agent");
    assert.deepEqual(offer(null, plain), { askBzilla: false, askAgent: false });
    for (const shut of [{ lockdown: true }, { spoken: true }]) for (const who of [null, bunny]) {
      assert.deepEqual(offer(who, named, shut), { askBzilla: false, askAgent: false }, JSON.stringify(shut));
    }
  }));
  await ok(`${label}: a call to ask_agent that was never offered is refused in words that fit`, () => withRule(on, () => {
    const words = reg.refusalFor("ask_agent", { draftGateOpen: false, hive: { askBzilla: true } }) ?? "";
    assert.match(words, /not available in this conversation/);
    if (on) { assert.match(words, /ask BeeZilla \(ask_bzilla\) instead/); assert.doesNotMatch(words, /one of the person's agents that has a job can ask another/); }
    else assert.match(words, /BeeZilla or one of the person's agents that has a job can ask another/);
    assert.equal(reg.refusalFor("ask_agent", { draftGateOpen: false, hive: { askAgent: true } }), null, "offered to BeeZilla, it runs");
    assert.match(reg.refusalFor("ask_agent", { draftGateOpen: true, lockdown: true, hive: { askAgent: true } }) ?? "", /off in Lockdown/);
  }));
}

await ok("the asking agent is told who the words are about, and to ask BeeZilla", () => {
  const about = hv.aboutAgents({ agent: bunny, ready, message: named });
  assert.deepEqual(about.map((a) => a.name), ["Bullzilla"], "only the agent the words are about, never itself");
  assert.deepEqual(hv.aboutAgents({ agent: bunny, ready, message: "Bunnyzilla, my calendar" }), [], "itself is nobody else");
  const told = ag.agentPromptParts(bunny, "You are BeeZilla.", [], true, [], about).section;
  assert.match(told, /- Bullzilla: helps with trips/);
  assert.match(told, /Call ask_bzilla/);
  assert.match(told, /never say that agent was asked/i, "she does not ask it inside her answer, so nobody may claim it");
  assert.doesNotMatch(told, /ask_agent/);
});
await ok("a turn about nobody else reads exactly as it did", () => {
  assert.equal(ag.agentPromptParts(bunny, "You are BeeZilla.", [], true, [], []).section, ag.agentPromptParts(bunny, "You are BeeZilla.", [], true).section);
  assert.equal(ag.askThroughBeezillaBlock([]), "");
});

// ── A direct ask that starts anyway ─────────────────────────────────────────
const realFetch = globalThis.fetch;
let sent = 0;
globalThis.fetch = (async () => { sent++; throw new Error("nothing may leave in this test"); }) as typeof fetch;
let mode = "open";
const seen: string[] = [];
const sql = (async (strings: TemplateStringsArray) => {
  const q = strings.join("?");
  seen.push(q);
  if (/buzzy_privacy_mode/.test(q)) return [{ mode }];
  return [];
}) as never;
const heard: string[] = [];
const direct = () => hv.askAgent(sql, "u1", { agentRef: "Bullzilla", asker: bunny, question: "Which trip?", sessionId: "s1", onTalk: (e) => heard.push(e.state) });

await ok("one agent asking another is refused before anyone is looked up or asked, and pointed to BeeZilla", () => withRule(true, async () => {
  const r = await direct();
  assert.ok(!r.ok);
  assert.equal(r.code, "through_beezilla");
  assert.match(r.message, /ask_bzilla/);
  assert.match(r.message, /Nobody has been asked/);
  assert.deepEqual(heard, [], "no page ever shows two faces for it");
  assert.equal(sent, 0);
  assert.ok(!seen.some((q) => /buzzy_agents|INSERT/.test(q)), "no agent read and nothing kept");
}));
await ok("in Lockdown it hears about Lockdown, not to ask BeeZilla", () => withRule(true, async () => {
  mode = "lockdown";
  const r = await direct();
  mode = "open";
  assert.ok(!r.ok && r.code === "lockdown");
}));
await ok("with the other value it goes on as before; and BeeZilla's own ask always does", async () => {
  const other = await withRule(false, direct);
  assert.ok(!other.ok && other.code === "no_agents", "it got as far as looking for the agent (the stand-in has none)");
  const hers = await withRule(true, () => hv.askAgent(sql, "u1", { agentRef: "Bullzilla", question: "Which trip?" }));
  assert.ok(!hers.ok && hers.code === "no_agents");
});
globalThis.fetch = realFetch;

await ok("one hop and two asks a turn, as before", () => {
  assert.equal(hv.TALK_MAX_PER_TURN, 2);
  const src = readFileSync(new URL("../src/lib/buzzy/agentTalk.ts", import.meta.url), "utf8");
  assert.equal((src.match(/chatCompletionFull\(/g) ?? []).length, 1, "one nested model call in the file");
  assert.doesNotMatch(src.slice(src.indexOf("async function converse"), src.indexOf("function tell(")), /tools\s*:/, "and it is given no tools");
});

console.log(`\nPASS agents ask through BeeZilla (${ran} checks)`);
process.exit(0); // the registry's imports open the local database; nothing here needs it
