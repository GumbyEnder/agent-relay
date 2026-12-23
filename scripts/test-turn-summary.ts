/**
 * CR-63 (#741) AC5 clause A — the daily summary.
 *
 * Run: npx tsx scripts/test-turn-summary.ts   (wired into `test:ci`)
 *
 * GET /api/buzzy/admin/turns/summary?day=YYYY-MM-DD counts one day of buzzy_turns:
 *   · UTC day boundaries, the SAME predicate ?day= uses on the list — a turn at
 *     23:59:59.999Z belongs to its own day, 00:00:00.000Z to the next;
 *   · errors = ok=false OR error_code set, a turn carrying both counts once;
 *   · guardFires unnests guards_fired — one turn with two guards fires twice here and
 *     once in turns (turnsWithGuards is the per-turn count);
 *   · costUsd = sum of KNOWN costs; null only when the day has turns and none is known;
 *     an empty day is 0 (docs/trace.md states which);
 *   · the list's access door, unchanged: owner/admin 200 scoped, member/reviewer 403,
 *     signed out 401, ?account= for BZ_ADMIN_EMAILS only;
 *   · and the route itself: /summary must return the summary, never be swallowed by the
 *     :turnId branch as a 404 turn lookup.
 *
 * Hermetic: in-memory PGlite with every migration, no network, no model calls. The
 * "clock" is faked twice: fixtures carry explicit UTC timestamps (the boundary proof),
 * and the omitted-day default is proven under a frozen Date.
 */

import { getSql, type Sql } from "../src/lib/db";
import { readTurnSummary } from "../src/lib/buzzy/turnTrace";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean, detail?: unknown) {
  if (cond) {
    passed += 1;
    console.log(`ok   ${label}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${label}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}
const eq = (label: string, got: unknown, want: unknown) =>
  ok(label, JSON.stringify(got) === JSON.stringify(want), { got, want });
const near = (label: string, got: unknown, want: number) =>
  ok(label, typeof got === "number" && Math.abs(got - want) < 1e-9, { got, want });

const rows = async (sql: Sql, q: string, params: unknown[] = []) =>
  (await sql.query(q, params)) as Array<Record<string, unknown>>;

/** A turn row at an exact instant — the fixture IS the clock. */
async function putTurn(
  sql: Sql,
  o: {
    turnId: string;
    userId: string;
    at: string; // ISO UTC timestamp
    costUsd?: string | null;
    ok?: boolean | null;
    errorCode?: string | null;
    guards?: string[];
    toolLimit?: boolean;
  },
) {
  await sql.query(
    `INSERT INTO buzzy_turns
       (turn_id, user_id, started_at, cost_usd, ok, error_code, guards_fired, tool_limit_hit)
     VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7::jsonb, $8)`,
    [
      o.turnId,
      o.userId,
      o.at,
      o.costUsd ?? null,
      o.ok ?? null,
      o.errorCode ?? null,
      JSON.stringify(o.guards ?? []),
      o.toolLimit ?? false,
    ],
  );
}

interface SummaryBody {
  ok?: boolean;
  account?: string;
  day?: string;
  summary?: {
    turns: number;
    errors: number;
    toolLimitHit: number;
    guardFires: number;
    turnsWithGuards: number;
    costUsd: number | null;
    costUnknownTurns: number;
  };
  error?: string;
  code?: string;
}

async function main() {
  const sql = await getSql();

  // ── the fixture: two full days plus an all-unknown day and an empty one ──
  // Account owner; day 2026-12-15 and 2026-12-16 carry boundary turns on purpose.
  const uid = `user_cr63ac5_${Date.now().toString(36)}`;
  const otherUid = `${uid}_stranger`;

  // 2026-12-15 — f1 sits exactly at 00:00:00.000Z (belongs to THIS day),
  // f3 exactly at 23:59:59.999Z (its own day), f3's cost is unknown.
  await putTurn(sql, { turnId: "f15a", userId: uid, at: "2026-12-15T00:00:00.000Z", costUsd: "0.05", ok: true });
  await putTurn(sql, { turnId: "f15b", userId: uid, at: "2026-12-15T12:00:00.000Z", costUsd: "0.25", ok: true });
  await putTurn(sql, { turnId: "f15c", userId: uid, at: "2026-12-15T23:59:59.999Z", costUsd: null, ok: null, errorCode: "exception" });
  // 2026-12-16 — f16a sits exactly at 00:00:00.000Z: the NEXT day's first instant,
  // never day 15's. f16b failed with no code (ok=false alone must count), f16c guards.
  await putTurn(sql, { turnId: "f16a", userId: uid, at: "2026-12-16T00:00:00.000Z", costUsd: "0.50", ok: true, guards: ["citation_markers", "weekday_dates"] });
  await putTurn(sql, { turnId: "f16b", userId: uid, at: "2026-12-16T10:00:00.000Z", costUsd: null, ok: false, errorCode: null, toolLimit: true });
  await putTurn(sql, { turnId: "f16c", userId: uid, at: "2026-12-16T23:59:59.999Z", costUsd: "0.10", ok: true, guards: ["bracket_blanks"] });
  // 2026-12-14 — one turn, cost unknown: the day-total must stay null, never 0.
  await putTurn(sql, { turnId: "f14a", userId: uid, at: "2026-12-14T08:00:00.000Z", costUsd: null, ok: true });
  // 2026-12-17 — the stranger's day, to prove scoping.
  await putTurn(sql, { turnId: "f17a", userId: otherUid, at: "2026-12-17T09:00:00.000Z", costUsd: "9.99", ok: true });

  const owner = { accountId: uid, role: "owner" };

  // ── day boundaries: UTC, and the list's predicate ─────────────────────────
  {
    const d15 = (await readTurnSummary(sql, owner, { day: "2026-12-15" })).body as SummaryBody;
    eq("day 15 answers 200", d15.ok, true);
    eq("the 00:00:00.000Z turn belongs to its own day", d15.summary!.turns, 3); // f15a+b+c, not f16a
    eq("23:59:59.999Z is still that day", d15.summary!.costUnknownTurns, 1);
    eq("errors counts ok=false OR error_code, once per turn", d15.summary!.errors, 1); // f15c only
    near("cost is the sum of the known two", d15.summary!.costUsd, 0.3);

    const d16 = (await readTurnSummary(sql, owner, { day: "2026-12-16" })).body as SummaryBody;
    eq("the next day starts at its own 00:00:00.000Z", d16.summary!.turns, 3); // f16a+b+c
    eq("ok=false without a code still counts as an error", d16.summary!.errors, 1); // f16b
    eq("tool_limit_hit is counted", d16.summary!.toolLimitHit, 1);
    eq("guardFires unnests: 2 + 0 + 1", d16.summary!.guardFires, 3);
    eq("turnsWithGuards counts the turn once each", d16.summary!.turnsWithGuards, 2);
    near("cost sums the known two, third unknown", d16.summary!.costUsd, 0.6);
    eq("and says how many are unknown", d16.summary!.costUnknownTurns, 1);
  }

  // ── cost: unknown is null, never 0; an empty day is 0, stated ─────────────
  {
    const allUnknown = (await readTurnSummary(sql, owner, { day: "2026-12-14" })).body as SummaryBody;
    eq("a day with turns but no known cost is unknown", allUnknown.summary!.costUsd, null);
    eq("and counts the unknowns", allUnknown.summary!.costUnknownTurns, 1);
    eq("with no errors of its own", allUnknown.summary!.errors, 0);

    const empty = (await readTurnSummary(sql, owner, { day: "2001-01-01" })).body as SummaryBody;
    eq("an empty day: zero turns", empty.summary!.turns, 0);
    eq("an empty day: zero errors", empty.summary!.errors, 0);
    eq("an empty day: zero guard fires", empty.summary!.guardFires, 0);
    eq("an empty day answers cost 0, not null (docs/trace.md states it)", empty.summary!.costUsd, 0);
    eq("an empty day has no unknown costs", empty.summary!.costUnknownTurns, 0);
  }

  // ── the omitted day is today, under a frozen clock ────────────────────────
  {
    const RealDate = globalThis.Date;
    const FROZEN = RealDate.parse("2026-12-16T08:00:00.000Z");
    class FrozenDate extends RealDate {
      constructor(...args: unknown[]) {
        // Only the no-arg form is faked; every other form passes through untouched.
        // The cast is a type-checker bridge — the runtime spread is `args` as-is.
        super(...((args.length === 0 ? [FROZEN] : args) as [number]));
      }
      static now() {
        return FROZEN;
      }
    }
    (globalThis as { Date: unknown }).Date = FrozenDate;
    let body: SummaryBody;
    try {
      body = (await readTurnSummary(sql, owner, {})).body as SummaryBody;
    } finally {
      (globalThis as { Date: unknown }).Date = RealDate;
    }
    eq("no day given: the current UTC day", body.day, "2026-12-16");
    eq("and the frozen clock's day, counted", body.summary!.turns, 3);
  }

  // ── a day that is not a day ───────────────────────────────────────────────
  eq("a day that is not a day is refused", (await readTurnSummary(sql, owner, { day: "yesterday" })).status, 400);
  eq("with the list's code", ((await readTurnSummary(sql, owner, { day: "yesterday" })).body as SummaryBody).code, "bad_day");

  // ── access: the list's door, unchanged ────────────────────────────────────
  {
    eq("a member is refused", (await readTurnSummary(sql, { accountId: uid, role: "member" }, { day: "2026-12-15" })).status, 403);
    eq("a reviewer is refused", (await readTurnSummary(sql, { accountId: uid, role: "reviewer" }, { day: "2026-12-15" })).status, 403);
    eq("an admin of the account is served", (await readTurnSummary(sql, { accountId: uid, role: "admin" }, { day: "2026-12-15" })).status, 200);

    const cross = await readTurnSummary(sql, { accountId: otherUid, role: "owner" }, { day: "2026-12-15", account: uid });
    eq("an ordinary owner cannot read another account's day", cross.status, 403);

    const platform = await readTurnSummary(
      sql,
      { accountId: otherUid, role: "owner", platformAdmin: true },
      { day: "2026-12-15", account: uid },
    );
    eq("a platform admin may", platform.status, 200);
    const pbody = platform.body as SummaryBody;
    eq("scoped to the named account", pbody.account, uid);
    eq("counting that account's rows only", pbody.summary!.turns, 3);

    // Scoping the other way: the stranger's own day sees only the stranger's turns.
    const own = await readTurnSummary(sql, { accountId: otherUid, role: "owner" }, { day: "2026-12-17" });
    eq("the stranger's own day is theirs alone", (own.body as SummaryBody).summary!.turns, 1);
    near("and carries their cost", (own.body as SummaryBody).summary!.costUsd, 9.99);
  }

  // ── the route itself: /summary is the summary, not a turn lookup ──────────
  // In-process h3, real magic-link sign-in, the real handler — the same harness
  // test-model-prefs-http.ts runs in CI.
  {
    const { H3 } = await import("h3");
    const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
    const { handleAuthRequest } = await import("../src/lib/auth/server");
    const { latestDevMailFor } = await import("../src/lib/mailer");

    const ORIGIN = "http://127.0.0.1:8090";
    const app = new H3();
    app.all("/**", chat);
    const call = async (path: string, cookie?: string) => {
      const headers: Record<string, string> = { host: "127.0.0.1:8090", origin: ORIGIN };
      if (cookie) headers.cookie = cookie;
      const res = await app.fetch(new Request(ORIGIN + path, { method: "GET", headers }));
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, json: json as SummaryBody & Record<string, unknown> };
    };

    const signIn = async (email: string) => {
      const send = await handleAuthRequest(
        new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN, accept: "application/json" },
          body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
        }),
      );
      if (!send.ok) throw new Error(`magic link send failed: ${send.status}`);
      const link = latestDevMailFor(email)?.actionUrl;
      if (!link) throw new Error("magic link not captured in the dev inbox");
      const verify = await handleAuthRequest(new Request(link, { headers: { accept: "text/html" } }));
      const cookie = verify.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .filter((c) => /session_token=./.test(c) || /session_data=./.test(c))
        .join("; ");
      if (!/session_token=/.test(cookie)) throw new Error(`the link did not sign in (status ${verify.status})`);
      const session = await handleAuthRequest(
        new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie, accept: "application/json" } }),
      );
      const userId = ((await session.json()) as { user?: { id?: string } })?.user?.id;
      if (!userId) throw new Error("the session names no account");
      return { cookie, userId };
    };

    const stamp = Date.now().toString(36);
    const ownerEmail = `cr63ac5-owner-${stamp}@example.com`;
    const memberEmail = `cr63ac5-member-${stamp}@example.com`;
    const strangerEmail = `cr63ac5-stranger-${stamp}@example.com`;
    const me = await signIn(ownerEmail);
    const member = await signIn(memberEmail);
    const stranger = await signIn(strangerEmail);

    // The fixture account above is a bare id; the route resolves the SIGNED-IN
    // account, so give the signed-in owner its own copy of day 15's shape.
    const meUid = me.userId;
    await putTurn(sql, { turnId: "r15a", userId: meUid, at: "2026-12-15T00:00:00.000Z", costUsd: "0.05", ok: true });
    await putTurn(sql, { turnId: "r15b", userId: meUid, at: "2026-12-15T12:00:00.000Z", costUsd: "0.25", ok: true });
    await putTurn(sql, { turnId: "r15c", userId: meUid, at: "2026-12-15T23:59:59.999Z", costUsd: null, ok: null, errorCode: "exception" });
    // The member is a real member of the owner's account: resolveActingAccount
    // scopes them to it, and the door still says no.
    await sql.query(
      `INSERT INTO buzzy_team_members (id, owner_user_id, member_user_id, email, role, status, accepted_at)
       VALUES ($1, $2, $3, $4, 'member', 'active', now())`,
      [`crm_${stamp}`, meUid, member.userId, memberEmail],
    );

    // signed out → 401
    const anon = await call("/api/buzzy/admin/turns/summary?day=2026-12-15");
    eq("the route refuses the signed out", anon.status, 401);
    eq("and says signed_out", anon.json?.code, "signed_out");

    // THE PIN: /summary answers with the summary — not a 404 turn lookup.
    const sum = await call("/api/buzzy/admin/turns/summary?day=2026-12-15", me.cookie);
    eq("/summary is 200, not a swallowed 404", sum.status, 200);
    eq("it is the summary shape", sum.json?.ok, true);
    eq("scoped to the signed-in account", sum.json?.account, meUid);
    eq("for the day asked", sum.json?.day, "2026-12-15");
    eq("with the day's counts", sum.json?.summary?.turns, 3);
    near("and the cost sum", sum.json?.summary?.costUsd, 0.3);
    ok("and it is NOT a turn view (no turn, no toolCalls)", sum.json?.turn === undefined && sum.json?.toolCalls === undefined, sum.json);

    // no day → today, computed on read
    const today = new Date().toISOString().slice(0, 10);
    const bare = await call("/api/buzzy/admin/turns/summary", me.cookie);
    eq("no day given: today", bare.json?.day, today);
    eq("with today's counts (zero for this fresh account)", bare.json?.summary?.turns, 0);

    // a member of the account is still refused — the door is the list's door
    const asMember = await call(`/api/buzzy/admin/turns/summary?day=2026-12-15&owner=${meUid}`, member.cookie);
    eq("a member gets 403 at the route", asMember.status, 403);
    // joining a team never changes which account an unchosen request means (BZ016)
    const unchosen = await call("/api/buzzy/admin/turns/summary?day=2026-12-15", member.cookie);
    eq("with no account chosen, a member reads their own", unchosen.json?.account, member.userId);
    eq("and none of the team's turns", unchosen.json?.summary?.turns, 0);

    // the :turnId branch still works, and still 404s an unknown turn
    const unknownTurn = await call("/api/buzzy/admin/turns/no_such_turn_123", me.cookie);
    eq("a real unknown turn id is still 404", unknownTurn.status, 404);

    // ?account= : an ordinary owner cannot, a deployment admin can
    const beforeAdmin = await call(`/api/buzzy/admin/turns/summary?day=2026-12-15&account=${meUid}`, stranger.cookie);
    eq("another owner cannot read across", beforeAdmin.status, 403);
    const prevAdmins = process.env.BZ_ADMIN_EMAILS;
    process.env.BZ_ADMIN_EMAILS = `${prevAdmins ? prevAdmins + "," : ""}${strangerEmail}`;
    try {
      const asPlatform = await call(`/api/buzzy/admin/turns/summary?day=2026-12-15&account=${meUid}`, stranger.cookie);
      eq("BZ_ADMIN_EMAILS opens the cross-account read", asPlatform.status, 200);
      eq("scoped to the named account", asPlatform.json?.account, meUid);
      eq("counting the named account's day", asPlatform.json?.summary?.turns, 3);
    } finally {
      if (prevAdmins === undefined) delete process.env.BZ_ADMIN_EMAILS;
      else process.env.BZ_ADMIN_EMAILS = prevAdmins;
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});