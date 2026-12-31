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

// Gap 8 (round 2): a ci:* artifact feeds the badge even though the chip is hidden.
assert.equal(extractCiStatus({ tags: ["ui"], artifacts: ["https://example.pr/1", "ci:failing"] })?.tone, "fail");
assert.equal(extractCiStatus({ tags: [], artifacts: ["ci:pending"] })?.tone, "pending");
assert.equal(extractCiStatus({ tags: [], artifacts: ["https://example.pr/1"] }), null, "plain artifact is not CI state");

// Round 2: review-time duplicates collapse to a single row.

// 1. Delivered = the same event as the Running → Review transition.
const tlDelivered = buildOverviewTimeline({
  missionId: "m2",
  missionTitle: "Ship report",
  events: [{ id: "evd1", missionId: "m2", agentId: "a1", kind: "delivery" as const, message: "Delivered for review · Ship report", at: now - 100_000 }],
  history: [{ id: "hd1", missionId: "m2", actorId: "a1", actorName: "frodo", actorKind: "agent", fromColumn: "running", toColumn: "review", at: now - 99_700, note: "move → review" }],
  resolveAgentName: (id) => (id === "a1" ? "frodo" : undefined),
});
assert.equal(tlDelivered.length, 1, `delivery must dedupe with transition, got ${JSON.stringify(tlDelivered)}`);
assert.ok(tlDelivered[0]!.text.toLowerCase().includes("delivered"), "keep the delivery row");

// 2. New → Ready is the same event as Created.
const tlCreated = buildOverviewTimeline({
  missionId: "m3",
  missionTitle: "Scaffold",
  events: [{ id: "evc1", missionId: "m3", agentId: null, kind: "mission_created" as const, message: "Mission queued in Ready for any harness", at: now - 100_000 }],
  history: [{ id: "hc1", missionId: "m3", actorId: "system", actorName: "seed", actorKind: "system", fromColumn: null, toColumn: "ready", at: now - 99_500, note: "Seeded mission state" }],
  resolveAgentName: () => undefined,
});
assert.equal(tlCreated.length, 1, `created must dedupe with New→Ready history, got ${JSON.stringify(tlCreated)}`);
assert.ok(tlCreated[0]!.text.toLowerCase().includes("queued"), "keep the created row");

// 3. A human reply moves needs_human → running AND logs the reply — one row.
const tlReply = buildOverviewTimeline({
  missionId: "m4",
  missionTitle: "Fix latency",
  events: [{ id: "evr1", missionId: "m4", agentId: "a1", kind: "human_reply" as const, message: "Human replied · Use the 6h timeout", at: now - 100_000 }],
  history: [{ id: "hr1", missionId: "m4", actorId: "operator", actorName: "operator", actorKind: "operator", fromColumn: "needs_human", toColumn: "running", at: now - 99_600, note: "Use the 6h timeout" }],
  resolveAgentName: (id) => (id === "a1" ? "frodo" : undefined),
});
assert.equal(tlReply.length, 1, `human reply must dedupe with needs_human→running, got ${JSON.stringify(tlReply)}`);
assert.ok(tlReply[0]!.text.toLowerCase().includes("human replied"), "keep the human reply row");

// Distinct legitimate history transitions are NOT merged when no matching
// delivery/created/reply exists (bulk accept to Done by an operator, no event).
const tlBulk = buildOverviewTimeline({
  missionId: "m5",
  events: [],
  history: [{ id: "hb1", missionId: "m5", actorId: "op", actorName: "operator", actorKind: "operator", fromColumn: "review", toColumn: "done", at: now - 100_000, note: "bulk accept" }],
});
assert.equal(tlBulk.length, 1, "operator bulk accept to Done without a delivery stays a single row");
assert.ok(tlBulk[0]!.text.includes("Review → Done"), tlBulk[0]!.text);

// Round 3 guards: topbar must never clip dropdown menus or overflow its bar;
// mobile Overview must stack with a non-collapsing Queue and a full-screen detail sheet.
import { readFileSync } from "node:fs";
const afoCss = readFileSync(new URL("../src/components/agent-first-overview.css", import.meta.url), "utf8");
assert.ok(!/\.topbar\s*\{[^}]*overflow-x:\s*auto/.test(afoCss), "topbar must not use overflow-x:auto (clips dropdowns)");
assert.ok(/\.afo-root \.topbar\s*\{\s*overflow:\s*visible/.test(afoCss), "topbar explicitly allows visible overflow for menus");
assert.ok(afoCss.includes("position: fixed; inset: 0") && afoCss.includes("max-height: 100dvh"), "mobile detail is a full-screen sheet");
assert.ok(afoCss.includes("grid-template-columns: minmax(0, 1fr) auto"), "mobile running rows have a full-width title track");
assert.ok(afoCss.includes(".afo-root .queue-panel, .afo-root #queue-panel"), "mobile Queue has an explicit non-zero sizing rule");

const topbarSrc = readFileSync(new URL("../src/components/overview-topbar.tsx", import.meta.url), "utf8");
assert.ok(topbarSrc.includes('data-testid="missions-active-filters"'), "Missions shows active filters after popover closes");
assert.ok(topbarSrc.includes('data-testid="afo-stale-pill"'), "stale warning is visible outside More");

const shellSrc = readFileSync(new URL("../src/components/app-shell.tsx", import.meta.url), "utf8");
assert.ok(shellSrc.includes("prevProjectSlugRef"), "Back to URL without ?project= resets board scope to match URL");

// Round 4 guards: nav tabs never shrink/scroll; tablet Needs-you cards auto-fit with natural
// height and wrapping actions; legacy slug "default" keeps an explicit ?project= param.
assert.ok(!/\.topbar \.nav\s*\{[^}]*overflow-x:\s*auto/.test(afoCss), "nav tabs must not scroll inside the topbar");
assert.ok(afoCss.includes(".afo-root .topbar .nav { flex: none; flex-shrink: 0;"), "nav tabs never shrink in the topbar");
assert.ok(afoCss.includes("@media (max-width: 1380px)") && afoCss.includes(".afo-root .presence > span:last-child"), "search shrinks to icon and presence label drops before nav collapses");
assert.ok(afoCss.includes("grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr))"), "tablet Needs-you grid auto-fits columns");
assert.ok(afoCss.includes(".afo-root .attention-card, .afo-root.show-detail .attention-card { height: auto; min-height: 160px; }"), "Needs-you cards drop fixed height");
assert.ok(afoCss.includes("position: fixed; top: 54px; left: 8px; right: 8px"), "narrow filter popover stays inside viewport");
assert.ok(shellSrc.includes('project: p?.slug || (p?.id !== "proj_default" ? p?.id : "default")'), "selectBoard keeps explicit ?project=default so fallback effect cannot undo it");

console.log("agent-overview utils: all assertions passed");
