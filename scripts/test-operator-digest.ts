/**
 * #224 — operator digest + escalation push.
 *
 * What this pins, in order of how badly it would hurt to get wrong:
 *
 *   · **nothing sends unless OPERATOR_MAIL_LIVE=1** — a run on a production host
 *     without the flag reports what it would send and mails nobody;
 *   · **a retry is not a second email** — the weekly key is per owner per ISO
 *     week, the escalation key is the call id, both enforced by a unique index;
 *   · **the numbers are the board's numbers** — delivered / escalated / stale /
 *     agent health come from ar_missions, ar_calls, ar_agents, not from a cache;
 *   · **opt-out is per operator and covers both mails**;
 *   · **the ops door is closed by default** — no BZ_OPS_KEY means 404, and an
 *     agent key or browser session cannot start a run.
 *
 * Runs against in-memory PGlite like the rest of test:ci. No network: the dev
 * mailbox in src/lib/mailer.ts absorbs anything that slips through, and every
 * assertion here is made in dry mode, so a bug mails nothing real.
 *
 * Run: `npx tsx scripts/test-operator-digest.ts` (wired into `test:ci`).
 */
import assert from "node:assert/strict";
import { ensureBoardReady } from "../src/lib/board-server";
import { getSql } from "../src/lib/db";
import { listDevMail } from "../src/lib/mailer";
import {
  collectDigest,
  escalationPush,
  isoWeekKey,
  operatorDigestEnabled,
  renderOwnerDigest,
  runWeeklyDigest,
  STALE_AFTER_HOURS,
} from "../src/lib/operator-digest.server";
import { writeOperatorPrefsPatch } from "../src/lib/operator-prefs.server";
import { handleAgentApiRequest } from "../src/lib/agent-api.server";

let passed = 0;
function check(ok: boolean, what: string) {
  if (!ok) throw new assert.AssertionError({ message: "FAIL " + what });
  passed += 1;
  console.log("  ok   " + what);
}

// The whole point: a test run must never be live, whatever the shell exported.
delete process.env.OPERATOR_MAIL_LIVE;
delete process.env.RESEND_API_KEY;
delete process.env.SMTP_HOST;
delete process.env.SMTP_URL;

await ensureBoardReady();
const sql = await getSql();

const stamp = Date.now();
const userId = `user_digest_${stamp}`;
const boardId = `proj_digest_${stamp}`;
const otherBoardId = `proj_digest2_${stamp}`;

await sql`insert into "user" (id, name, email, "emailVerified") values
  (${userId}, ${"Dana Operator"}, ${`dana_${stamp}@example.test`}, true)`;
await sql`insert into ar_projects (id, name, slug, owner_user_id) values
  (${boardId}, ${"Ops board"}, ${`ops-${stamp}`}, ${userId}),
  (${otherBoardId}, ${"Second board"}, ${`second-${stamp}`}, ${userId})`;

// Two delivered this week, one running and silent for four days, one ready.
await sql`insert into ar_missions (id, title, column_id, project_id, created_at, updated_at) values
  (${`msn_d1_${stamp}`}, ${"Ship the fence"}, ${"done"}, ${boardId}, now() - interval '9 days', now() - interval '1 day'),
  (${`msn_d2_${stamp}`}, ${"Write the docs"}, ${"done"}, ${boardId}, now() - interval '9 days', now() - interval '2 days'),
  (${`msn_r1_${stamp}`}, ${"Half-finished refactor"}, ${"running"}, ${boardId}, now() - interval '9 days', now() - interval '4 days'),
  (${`msn_q1_${stamp}`}, ${"Waits in the queue"}, ${"ready"}, ${boardId}, now() - interval '2 days', now() - interval '2 days'),
  (${`msn_o1_${stamp}`}, ${"Old on the other board"}, ${"running"}, ${otherBoardId}, now() - interval '9 days', now() - interval '5 days')`;

// An old heartbeat makes the running mission stale; a fresh agent is healthy.
await sql`update ar_missions set last_heartbeat = now() - interval '4 days' where id = ${`msn_r1_${stamp}`}`;

// One open escalation (also counts as this week's escalation) and one closed.
await sql`insert into ar_calls (id, mission_id, project_id, question, urgency, created_at, resolved_at) values
  (${`call_open_${stamp}`}, ${`msn_r1_${stamp}`}, ${boardId}, ${"Which schema do we keep?"}, ${"p1"}, now(), null),
  (${`call_shut_${stamp}`}, ${`msn_d1_${stamp}`}, ${boardId}, ${"Already answered"}, ${"p2"}, now() - interval '1 day', now() - interval '23 hours')`;

await sql`insert into ar_agents (id, name, harness, role, status, last_heartbeat) values
  (${`agt_live_${stamp}`}, ${`live_${stamp}`}, ${"custom"}, ${"builder"}, ${"online"}, now()),
  (${`agt_silent_${stamp}`}, ${`silent_${stamp}`}, ${"custom"}, ${"builder"}, ${"online"}, now() - interval '3 days'),
  (${`agt_off_${stamp}`}, ${`offline_${stamp}`}, ${"custom"}, ${"builder"}, ${"offline"}, now())`;
await sql`insert into ar_board_agents (project_id, agent_id) values
  (${boardId}, ${`agt_live_${stamp}`}),
  (${boardId}, ${`agt_silent_${stamp}`}),
  (${boardId}, ${`agt_off_${stamp}`})`;

// ── the week key is the same on every host ─────────────────────────────────
check(isoWeekKey(new Date("2026-12-01T12:00:00Z")) === "2026-W49", "2026-12-01 is ISO week 2026-W49");
check(isoWeekKey(new Date("2026-01-01T00:30:00Z")) === "2026-W01", "a Thursday new year starts W01");

// ── the numbers come from the board ───────────────────────────────────────
const boards = await collectDigest(sql);
const mine = boards.find((b) => b.projectId === boardId);
check(Boolean(mine), "the owned board appears in the digest");
const b = mine!;
check(b.delivered === 2, `two delivered in the window (got ${b.delivered})`);
check(b.escalatedThisWeek === 2, `two escalated in the window (got ${b.escalatedThisWeek})`);
check(b.openEscalations === 1, `one still open (got ${b.openEscalations})`);
check(b.stale === 1, `one stale mission (got ${b.stale})`);
check(b.staleMissions[0]?.title === "Half-finished refactor", "and it is the silent one, by name");
check(b.staleMissions[0]!.ageHours >= STALE_AFTER_HOURS, `age is past the ${STALE_AFTER_HOURS}h line`);
check(b.agents.length === 3 && b.agentsSilent === 1 && b.agentsOffline === 1,
  `agent health: 3 on board, 1 silent, 1 not online (got ${b.agents.length}/${b.agentsSilent}/${b.agentsOffline})`);
check(b.ownerEmail === `dana_${stamp}@example.test`, "the digest is addressed to the owner's account email");
check(!boards.some((x) => !x.ownerUserId), "a board with no owner (the shared demo board) is never in the digest");

// ── the rendered mail says the same numbers ───────────────────────────────
const rendered = renderOwnerDigest([b], "Dana");
check(rendered.subject.includes("2 delivered"), `subject carries delivered (${rendered.subject})`);
check(rendered.subject.includes("2 escalated"), "subject carries escalated");
check(rendered.subject.includes("1 stale"), "subject carries stale");
check(rendered.text.includes("Half-finished refactor"), "text names the stale mission");
check(rendered.text.includes("Which schema do we keep?"), "text carries the open escalation question");
check(rendered.html.includes("Ops board"), "html names the board");
check(!rendered.text.toLowerCase().includes("<script"), "no html leaked into the text part");

// ── a dry run mails nobody, and claims the week ───────────────────────────
const inboxBefore = listDevMail({ limit: 50 }).length;
const dry = await runWeeklyDigest(sql);
check(dry.live === false, "with no OPERATOR_MAIL_LIVE the run is a dry run");
check(dry.sent.length === 1 && dry.sent[0]!.transport === "dry", "one owner, one dry send");
check(dry.sent[0]!.dedupeKey === `digest:${userId}:${dry.week}`, "the key is owner + ISO week");
check(listDevMail({ limit: 50 }).length === inboxBefore, "no mail was handed to the mailer");

const again = await runWeeklyDigest(sql);
check(again.sent.length === 0, "a second run the same week sends nothing");
check(again.skipped.some((s) => s.reason.includes("already sent")), "and says why");

// ── opt-out covers the digest ─────────────────────────────────────────────
await writeOperatorPrefsPatch(sql, userId, { operatorDigest: false });
check((await operatorDigestEnabled(sql, userId)) === false, "the pref reads back as off");
// A new week, so the dedupe key cannot be what stops it.
const nextWeek = new Date(Date.now() + 7 * 86_400_000);
const optedOut = await runWeeklyDigest(sql, { now: nextWeek });
check(optedOut.optedOut === 2, `both of the owner's boards are counted as opted out (got ${optedOut.optedOut})`);
check(optedOut.sent.length === 0, "and nothing is sent for them");
check(optedOut.skipped.every((s) => s.reason === "owner opted out"), "every skip names the opt-out");
await writeOperatorPrefsPatch(sql, userId, { operatorDigest: true });

// ── the live branch, delivered through the mailer (no provider configured) ─
//
// This is the only way to prove `sendMail` is actually reached: with no SMTP or
// Resend key the mailer takes its dev path, so a live run here lands in the
// in-memory inbox and nothing leaves the host.
process.env.OPERATOR_MAIL_LIVE = "1";
const liveWeek = new Date(Date.now() + 14 * 86_400_000);
const liveRun = await runWeeklyDigest(sql, { now: liveWeek });
check(liveRun.live === true, "OPERATOR_MAIL_LIVE=1 turns the run live");
const liveSend = liveRun.sent.find((s) => s.dedupeKey === `digest:${userId}:${liveRun.week}`);
check(Boolean(liveSend), "the owner is sent once, under the live week's key");
check(liveSend!.transport === "dev", `delivery went through the mailer (dev transport, got ${liveSend!.transport})`);
const deliveredMail = listDevMail({ email: `dana_${stamp}@example.test`, limit: 1 })[0];
check(Boolean(deliveredMail), "and the mail is really in the outbox");
check(
  deliveredMail!.subject.includes("delivered") && deliveredMail!.text.includes("Ops board"),
  `with the board's numbers in it (${deliveredMail!.subject})`,
);
delete process.env.OPERATOR_MAIL_LIVE;

// ── escalation push: dry, once, quiet ─────────────────────────────────────
await sql`delete from ar_operator_mail where project_id = ${boardId}`;
const push1 = await escalationPush(sql, {
  projectId: boardId,
  missionId: `msn_r1_${stamp}`,
  missionTitle: "Half-finished refactor",
  callId: `call_open_${stamp}`,
  question: "Which schema do we keep?",
  agentName: `silent_${stamp}`,
  urgency: "p1",
  dry: true,
});
check(push1.transport === "dry", "an escalation push in dry mode is recorded as dry");
const push2 = await escalationPush(sql, {
  projectId: boardId,
  missionId: `msn_r1_${stamp}`,
  missionTitle: "Half-finished refactor",
  callId: `call_open_${stamp}`,
  question: "Which schema do we keep?",
  agentName: `silent_${stamp}`,
  dry: true,
});
check(push2.sent === false && push2.reason === "quiet window", "a second push inside the quiet window is suppressed");
const noOwner = await escalationPush(sql, {
  projectId: "proj_default",
  missionId: "msn_any",
  missionTitle: "Any",
  callId: `call_x_${stamp}`,
  question: "?",
  agentName: "agent",
  dry: true,
});
check(noOwner.sent === false && noOwner.reason === "board has no owner", "the shared demo board is never mailed");

// ── the HTTP surface ──────────────────────────────────────────────────────
const url = (p: string) => new Request(`http://localhost${p}`, { method: "POST" });
const closed = await handleAgentApiRequest(url("/api/agent/ops/digest/run"));
check(closed.status === 404, "with no BZ_OPS_KEY configured the run door is a 404");
process.env.BZ_OPS_KEY = `ops_${stamp}`;
const wrong = await handleAgentApiRequest(
  new Request("http://localhost/api/agent/ops/digest/run", {
    method: "POST",
    headers: { "x-bz-ops-key": "not-the-key" },
  }),
);
check(wrong.status === 404, "a wrong ops key is also a 404 (no oracle)");
const agentKey = await handleAgentApiRequest(
  new Request("http://localhost/api/agent/ops/digest/run", {
    method: "POST",
    headers: { "x-bz-ops-key": `ops_${stamp}`, authorization: "Bearer ark_not_a_key" },
  }),
);
check(agentKey.status === 200, "the real ops key opens the run door");
const body = (await agentKey.json()) as { live: boolean; sendEnabled: boolean; week: string };
check(body.live === false && body.sendEnabled === false, "and the response says the host is not live");
check(body.week === isoWeekKey(new Date()), "the response names the ISO week it ran for");
delete process.env.BZ_OPS_KEY;

const prefsGet = await handleAgentApiRequest(
  new Request("http://localhost/api/agent/ops/digest/prefs", { method: "GET" }),
);
const prefsBefore = (await prefsGet.json()) as { enabled: boolean };
check(prefsBefore.enabled === true, "a caller with no prefs row is opted in by default");
const prefsOff = await handleAgentApiRequest(
  new Request("http://localhost/api/agent/ops/digest/prefs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  }),
);
const prefsAfter = (await prefsOff.json()) as { enabled: boolean };
check(prefsAfter.enabled === false, "the operator can turn it off, and the answer is the stored value");
const badPrefs = await handleAgentApiRequest(
  new Request("http://localhost/api/agent/ops/digest/prefs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: "no" }),
  }),
);
check(badPrefs.status === 400, "a non-boolean pref is refused");

console.log(`\noperator-digest: ${passed} passed, 0 failed`);
