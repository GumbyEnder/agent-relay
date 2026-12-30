import assert from "node:assert/strict";
import {
  blockReasonFor,
  buildOverviewTimeline,
  cleanQuestionText,
  extractCiStatus,
  extractPullRequest,
  isActiveAgent,
  parseAcceptance,
  quickReplies,
  shortAge,
  cleanFeedText,
  stripReplyOptions,
  visibleTags,
} from "../src/lib/agent-overview-utils";
import { heartbeatDotTone } from "../src/lib/stale-heartbeat";
import type { Agent, MissionEvent, MissionHistoryEntry } from "../src/lib/types";

const now = 1_800_000_000_000;
assert.equal(shortAge(now - 4_000, now), "4s");
assert.equal(shortAge(now - 42 * 60_000, now), "42m");
assert.equal(shortAge(now - 3 * 3600_000, now), "3h");
assert.equal(shortAge(now - 2 * 86400_000, now), "2d");

assert.equal(
  extractPullRequest({ artifacts: ["https://github.com/GumbyEnder/agent-relay/pull/967"], delivery: "", progressNote: "" })?.number,
  "967",
);
assert.equal(extractPullRequest({ artifacts: [], delivery: "PR #42 ready", progressNote: "" })?.number, "42");
assert.equal(extractPullRequest({ artifacts: [], delivery: "", progressNote: "no pr" }), null);

assert.equal(extractCiStatus({ tags: ["ui", "ci:passing"] })?.tone, "pass");
assert.equal(extractCiStatus({ tags: ["ui"] }), null, "never invent CI status");

const acc = parseAcceptance("- [x] First check\n- [ ] Second check\n3. Third item");
assert.deepEqual(acc.map((a) => a.checked), [true, false, false]);
assert.equal(acc[2]!.text, "Third item");
assert.equal(parseAcceptance("(1) A single long criterion\nthat wraps").length, 1);

const baseAgent: Agent = {
  id: "a1",
  name: "frodo",
  harness: "hermes",
  role: "pm",
  status: "busy",
  skills: [],
  lastHeartbeat: now - 30_000,
  currentMissionId: "m1",
};
assert.equal(isActiveAgent(baseAgent, now), true);
assert.equal(isActiveAgent({ ...baseAgent, name: "qa-509-agent-x" }, now), false);
assert.equal(isActiveAgent({ ...baseAgent, lastHeartbeat: now - 11 * 86400_000 }, now), false, "11-day stale heartbeat is not live");
assert.equal(isActiveAgent({ ...baseAgent, status: "offline" }, now), false);

assert.equal(quickReplies("Should I hold?\n- Hold for credentials\n- Keep current sign-in").length, 2);
assert.deepEqual(quickReplies("Can I proceed?"), ["Proceed", "Hold for now"]);
assert.equal(cleanFeedText("hello\\nworld\n  again"), "hello world again");

// Gap 14: ci:* tags hidden from chip/tag display
assert.deepEqual(visibleTags(["ci:passing", "ui", "ci:failing"]), ["ui"]);
assert.deepEqual(visibleTags(["ci:pending"]), []);

// Gap 4: decision option lines stripped from card + detail activity text
const qWithOpts = "Should I hold or ship?\n- Hold for credentials\n- Ship behind flag";
assert.deepEqual(quickReplies(qWithOpts), ["Hold for credentials", "Ship behind flag"]);
assert.equal(stripReplyOptions(qWithOpts), "Should I hold or ship?");
assert.equal(cleanQuestionText("Ship or hold?\\n- Ship now\\n- Hold tonight"), "Ship or hold?");
assert.equal(quickReplies("Ship or hold?\\n- Ship now\\n- Hold tonight").length, 2);
assert.equal(stripReplyOptions("Plain question without options?"), "Plain question without options?");

// Gap 2: block reason never falls back to Context
assert.equal(
  blockReasonFor({ progressNote: "" }, [
    { toColumn: "blocked", note: "move → blocked", at: 100 },
    { toColumn: "blocked", note: "Waiting on credentials from Shane", at: 200 },
  ]),
  "Waiting on credentials from Shane",
);
assert.equal(blockReasonFor({ progressNote: "Blocked: missing source path" }), "missing source path");
assert.equal(
  blockReasonFor({ progressNote: "Blocked: missing source sheet path from operator." }, [
    { toColumn: "blocked", note: "Seeded mission state", at: 300 },
  ]),
  "missing source sheet path from operator.",
);
assert.equal(blockReasonFor({ progressNote: "" }), "No reason given");
assert.equal(blockReasonFor({ progressNote: "   " }, []), "No reason given");

// Gap 12: a 516-day-old heartbeat never renders green/ok
const hbOld = { column: "running" as const, claimedBy: "agent-1", lastHeartbeat: now - 516 * 86400_000, claimedAt: now - 520 * 86400_000, tags: [] };
assert.equal(heartbeatDotTone(hbOld, now), "warn");
assert.equal(heartbeatDotTone({ ...hbOld, claimedBy: null }, now), "bad");
assert.equal(heartbeatDotTone({ ...hbOld, lastHeartbeat: now - 10_000, claimedAt: now - 20_000 }, now), "ok");

// Gap 13: timeline dedupes claim + history "claim", and escalation text + options repeat
const evs: MissionEvent[] = [
  { id: "e1", missionId: "m1", agentId: "a1", kind: "mission_claimed", message: "frodo claimed · My mission", at: now - 100_000 } as MissionEvent,
  { id: "e2", missionId: "m1", agentId: "a1", kind: "escalation", message: `Needs human · ${qWithOpts}`, at: now - 50_000 } as MissionEvent,
];
const hist: MissionHistoryEntry[] = [
  { id: "h1", missionId: "m1", actorId: "a1", actorName: "frodo", actorKind: "agent", fromColumn: "ready", toColumn: "running", at: now - 99_500, note: "claim" },
  { id: "h2", missionId: "m1", actorId: "a1", actorName: "frodo", actorKind: "agent", fromColumn: "running", toColumn: "needs_human", at: now - 49_800, note: qWithOpts },
];
const tl = buildOverviewTimeline({
  missionId: "m1",
  missionTitle: "My mission",
  events: evs,
  history: hist,
  resolveAgentName: (id) => (id === "a1" ? "frodo" : undefined),
});
assert.equal(tl.length, 2, `expected 2 deduped rows, got ${JSON.stringify(tl)}`);
const claimRows = tl.filter((t) => t.text.toLowerCase().includes("claim"));
assert.equal(claimRows.length, 1);
assert.equal(claimRows[0]!.agentName, "frodo");
assert.equal(claimRows[0]!.text, "claimed");
const escRows = tl.filter((t) => t.body);
assert.equal(escRows.length, 1);
assert.equal(escRows[0]!.body, "Should I hold or ship?");
const joinedTl = JSON.stringify(tl);
assert.ok(!joinedTl.includes("Hold for credentials"), "option lines must not appear in timeline body");
assert.ok(!joinedTl.includes("Needs human ·"), "escalation prefix stripped");

console.log("agent-overview utils: all assertions passed");
