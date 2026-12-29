import assert from "node:assert/strict";
import {
  extractCiStatus,
  extractPullRequest,
  isActiveAgent,
  parseAcceptance,
  quickReplies,
  shortAge,
  cleanFeedText,
} from "../src/lib/agent-overview-utils";
import type { Agent } from "../src/lib/types";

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

console.log("agent-overview utils: all assertions passed");
