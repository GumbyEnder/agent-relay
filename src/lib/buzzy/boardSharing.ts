/**
 * Sharing one board — by link, with a company, with my business, with the world.
 *
 * Decided 2026-12-23 (issue #874): the mode is a setting for the whole account and not for each board. A
 * board can be shared by itself instead, in Advocate as well as in Open.
 *
 * So the mode is one main setting, and the board has a Share button (board-share.js) with these:
 *   - World: everyone signed in to BeeZilla can look at this one board and build on a copy. It shows
 *     exactly what a board of someone in Open shows (openBoards.ts openStateOf), but under a name of
 *     its own (`handle`) and without the person's name, so two boards can't be tied to one person.
 *   - Company: the people in one of the person's companies, their own or one they were added to
 *     (companyPeople.ts), can look and build on it, and see whose it is. Each company by itself: one never
 *     sees what another one is shown (owner, 2026-12-25: "share what you know with a company or a group of people").
 *   - Business: the same for the people on the person's team account (team.ts, active).
 *   - Link: pageShare.ts, as it was. This only says whether there is one.
 * Who may see what is decided in openBoards.ts, in one place. This file only keeps the switches.
 *
 * Nothing is shared until the person says yes: turning something on without `confirm: true` changes
 * nothing and answers with the sentence to ask. Turning it off works at once. This is the person's own
 * act, so it needs no question from approvals.ts. Lockdown refuses all of it, before and after a switch is
 * written; so does a mode that can't be read, or one this app doesn't know.
 *
 *   GET /api/buzzy/board-sharing/<board>   { mode, cards, team, world: Way, business: Way, link: Way, companies: [CompanyWay] }
 *   PUT /api/buzzy/board-sharing/<board>   { world?: boolean, business?: boolean, confirm?: true }
 *                                          or { company: <id>, on: boolean, confirm?: true }
 *   Way = { on, since, can, says, ask, all?, url? }
 *     can   may it be turned on now;  says  what it means now, or why it can't;
 *     ask   the question before a yes;  all  it is on because Open shares every board.
 */
import { randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { notFound, reply, said, wrongMethod, type Reply } from "./door";
import { openStateOf, readMode, SHARING_NOT_HERE, sharingWorksHere, type ModeState, type PrivacyMode } from "./openBoards";
import { liveFor } from "./pageShare";
import { getWhiteboard, ownsBoard, SCRATCH_BOARD } from "./whiteboards";

export interface Way { on: boolean; since: string; can: boolean; says: string; ask: string; all?: true; url?: string }
/** `people` are in it; `waiting` were added and haven't joined yet. */
export interface CompanyWay extends Way { id: string; name: string; people: number; waiting: number }

// A Date stays itself: through String() it would lose its milliseconds.
const iso = (v: unknown) => (v ? (v instanceof Date ? v : new Date(String(v))).toISOString() : "");
const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** Said in the window and held true by test-sweep-board-sharing.ts. */
export const SAYS = {
  lockdown: "Lockdown is on, so nothing goes outside. Change your main setting first.",
  unread: "Your main setting can't be read right now, so nothing new is shared. Try again in a moment.",
  empty: "Put something on the board first.",
  first: "Say something to BeeZilla first. Then this board can be shared.",
  noTeam: "Nobody is on your team yet. Invite them first: press your name at the top, then Team account.",
  noPeople: "Nobody is in it yet. Add the people first.",
  world: "Everyone signed in to BeeZilla can look at it and build on a copy.",
  open: "Open is on, so all your boards are shared with everyone.",
  link: "Anyone with the link can read a copy of this board and its conversation.",
};

/** For sharing, a mode that can't be read is Lockdown: the worst a failed read may cost is a refused yes. */
async function modeNow(sql: Sql, userId: string): Promise<Pick<ModeState, "mode" | "sharing"> & { unread?: true }> {
  try { return await readMode(sql, userId); } catch { return { mode: "lockdown", sharing: false, unread: true }; }
}
const refusal = (n: { mode: PrivacyMode; unread?: boolean }) => (n.unread ? SAYS.unread : n.mode === "lockdown" ? SAYS.lockdown : "");

interface Company { id: string; name: string; since: string; people: number; waiting: number }
interface Now { mode: PrivacyMode; unread?: boolean; sharing: boolean; cards: number; files: number; team: number; world: string; business: string; url: string; linkSince: string; companies: Company[] }

async function now(sql: Sql, userId: string, board: string): Promise<Now> {
  const mode = await modeNow(sql, userId);
  const shown = openStateOf((await getWhiteboard(sql, userId, board))?.state).cards;
  const team = await sql<{ n: number }>`
    SELECT count(DISTINCT member_user_id)::int AS n FROM buzzy_team_members
    WHERE owner_user_id = ${userId} AND status = 'active' AND member_user_id IS NOT NULL AND member_user_id <> ${userId}`;
  const row = (await sql<{ world_at: unknown; business_at: unknown }>`
    SELECT world_at, business_at FROM buzzy_board_sharing WHERE user_id = ${userId} AND session_id = ${board} LIMIT 1`)[0];
  const link = await liveFor(sql, userId, board);
  // Mine, then those I was added to. Who sees it there: everybody in it but me, its owner too. Whom its owner
  // still waits for is said to its owner only.
  const companies = await sql<{ id: string; name: string; shared_at: unknown; people: number; waiting: number }>`
    SELECT c.id, c.name, b.shared_at,
      (SELECT count(DISTINCT p.member_user_id)::int FROM buzzy_company_people p WHERE p.company_id = c.id AND p.member_user_id <> ${userId} AND p.member_user_id <> c.user_id)
        + CASE WHEN c.user_id <> ${userId} THEN 1 ELSE 0 END AS people,
      CASE WHEN c.user_id = ${userId} THEN (SELECT count(*)::int FROM buzzy_company_people p WHERE p.company_id = c.id AND p.member_user_id IS NULL) ELSE 0 END AS waiting
    FROM buzzy_companies c LEFT JOIN buzzy_board_companies b ON b.company_id = c.id AND b.user_id = ${userId} AND b.session_id = ${board}
    WHERE c.user_id = ${userId} OR EXISTS (SELECT 1 FROM buzzy_company_people m WHERE m.company_id = c.id AND m.member_user_id = ${userId})
    ORDER BY (c.user_id <> ${userId}), c.created_at, c.id LIMIT 100`;
  return {
    mode: mode.mode, unread: mode.unread, sharing: mode.sharing, cards: shown.length, files: shown.filter((c) => c.file !== undefined).length,
    team: Number(team[0]?.n ?? 0), world: iso(row?.world_at), business: iso(row?.business_at),
    url: link ? "/buzzy/p/" + link.token : "", linkSince: iso(link?.created_at),
    companies: companies.map((c) => ({ id: c.id, name: c.name, since: iso(c.shared_at), people: Number(c.people), waiting: Number(c.waiting) })),
  };
}

/** Since when everyone signed in can really see this one board, or "": the mode closes it or says it already, or there is nothing on it. */
export async function worldSince(sql: Sql, userId: string, board: string, env: Record<string, string | undefined> = process.env): Promise<string> {
  if (!sharingWorksHere(env) || board === SCRATCH_BOARD || !(await ownsBoard(sql, userId, board))) return "";
  const n = await now(sql, userId, board);
  return n.sharing || n.mode === "lockdown" || !n.cards ? "" : n.world;
}

/** What would show, in numbers: the same cards openStateOf lets out. */
const whatShows = (n: Now) => count(n.cards, "card") + (n.files ? ` and ${count(n.files, "file")} (pictures, music, videos, 3D models)` : "");
const stays = "Your conversation stays private.";

function waysOf(n: Now, here: boolean, board: string): { world: Way; business: Way; link: Way; companies: CompanyWay[] } {
  const people = count(n.team, "person", "people");
  // The blank board in front of a new conversation belongs to nothing yet (openBoards.ts ofConversation).
  const stop = !here ? SHARING_NOT_HERE : board === SCRATCH_BOARD ? SAYS.first : !n.cards ? SAYS.empty : "";
  const outside = !here ? SHARING_NOT_HERE : refusal(n);
  const worldStop = outside || stop;
  const businessStop = outside || stop || (!n.team ? SAYS.noTeam : "");
  const world: Way = n.sharing
    ? { on: true, since: "", can: false, says: SAYS.open, ask: "", all: true }
    : { on: !!n.world, since: n.world, can: !worldStop, says: n.world ? SAYS.world : worldStop || SAYS.world,
      ask: `Everyone signed in to BeeZilla will see this board: ${whatShows(n)}, and what you add later. They can build on a copy. Your name is not shown. ${stays}` };
  const business: Way = {
    on: !!n.business, since: n.business, can: !businessStop,
    says: n.business || !businessStop ? `The people on your team (${people} now) can look at it and build on a copy.` : businessStop,
    ask: `The people on your team (${people} now, and anyone you add later) will see this board: ${whatShows(n)}, and what you add later. They see it is yours. ${stays}`,
  };
  const link: Way = { on: !!n.url, since: n.linkSince, can: !outside, says: n.url ? SAYS.link : outside || SAYS.link, ask: "", ...(n.url ? { url: n.url } : {}) };
  const companies = n.companies.map((c): CompanyWay => {
    const no = outside || stop || (!c.people && !c.waiting ? SAYS.noPeople : "");
    const now = c.people ? `${count(c.people, "person", "people")} now, and anyone you add later` : "nobody has joined yet; whoever you added, once they do";
    return {
      id: c.id, name: c.name, people: c.people, waiting: c.waiting, on: !!c.since, since: c.since, can: !no,
      says: !c.since && no ? no : c.people ? "The people in it can look at it and build on a copy." : "Nobody has joined yet. Whoever does can look at it and build on a copy.",
      ask: `The people in ${c.name} (${now}) will see this board: ${whatShows(n)}, and what you add later. They see it is yours. ${stays}`,
    };
  });
  return { world, business, link, companies };
}

async function shown(sql: Sql, userId: string, board: string, here: boolean): Promise<Reply> {
  const n = await now(sql, userId, board);
  return reply(200, { ok: true, board, mode: n.mode, cards: n.cards, team: n.team, ...waysOf(n, here, board) });
}

/** One switch on or off. The board gets a name of its own the first time, and loses it when nothing is on. */
async function set(sql: Sql, userId: string, board: string, world: boolean | null, business: boolean | null): Promise<void> {
  await sql.query(
    `INSERT INTO buzzy_board_sharing AS s (user_id, session_id, world_at, business_at, handle, updated_at)
     VALUES ($1, $2, CASE WHEN $3::boolean THEN now() END, CASE WHEN $4::boolean THEN now() END,
       CASE WHEN $3::boolean OR $4::boolean THEN $5 END, now())
     ON CONFLICT (user_id, session_id) DO UPDATE SET
       world_at = CASE WHEN $3::boolean IS NULL THEN s.world_at WHEN $3::boolean THEN COALESCE(s.world_at, now()) END,
       business_at = CASE WHEN $4::boolean IS NULL THEN s.business_at WHEN $4::boolean THEN COALESCE(s.business_at, now()) END,
       handle = CASE WHEN COALESCE($3::boolean, s.world_at IS NOT NULL) OR COALESCE($4::boolean, s.business_at IS NOT NULL)
         OR EXISTS (SELECT 1 FROM buzzy_board_companies c WHERE c.user_id = s.user_id AND c.session_id = s.session_id)
         THEN COALESCE(s.handle, $5) END,
       updated_at = now()`,
    [userId, board, world, business, "oh_" + randomBytes(10).toString("hex")],
  );
}

/** One company on or off, with the board's name of its own as above. The person is in that company (companySwitch looks). */
async function setCompany(sql: Sql, userId: string, board: string, company: string, on: boolean): Promise<void> {
  if (on) {
    await sql.query(
      `WITH one AS (INSERT INTO buzzy_board_companies (user_id, session_id, company_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING)
       INSERT INTO buzzy_board_sharing AS s (user_id, session_id, handle, updated_at) VALUES ($1, $2, $4, now())
       ON CONFLICT (user_id, session_id) DO UPDATE SET handle = COALESCE(s.handle, $4), updated_at = now()`,
      [userId, board, company, "oh_" + randomBytes(10).toString("hex")],
    );
    return;
  }
  await sql.query(
    `WITH one AS (DELETE FROM buzzy_board_companies WHERE user_id = $1 AND session_id = $2 AND company_id = $3)
     UPDATE buzzy_board_sharing s SET updated_at = now(), handle = CASE WHEN s.world_at IS NOT NULL OR s.business_at IS NOT NULL
       OR EXISTS (SELECT 1 FROM buzzy_board_companies c WHERE c.user_id = $1 AND c.session_id = $2 AND c.company_id <> $3) THEN s.handle END
     WHERE s.user_id = $1 AND s.session_id = $2`,
    [userId, board, company],
  );
}

/** PUT { company, on, confirm? }: as for the other ways, off works at once and on asks first. */
async function companySwitch(sql: Sql, userId: string, board: string, body: Record<string, unknown>, here: boolean): Promise<Reply> {
  if (typeof body.company !== "string" || typeof body.on !== "boolean") return said(400, "bad_request", "Say which company, on or off.");
  const id = body.company;
  const of = async () => waysOf(await now(sql, userId, board), here, board).companies.find((c) => c.id === id);
  const way = await of();
  if (!way) return notFound();
  if (!body.on) { await setCompany(sql, userId, board, id, false); return shown(sql, userId, board, here); }
  if (way.on) return shown(sql, userId, board, here);
  if (!way.can) return said(409, "cant_share", way.says, { way: "company" });
  if (body.confirm !== true) return said(409, "confirm_needed", "Nothing is shared until you say yes.", { ask: way.ask });
  await setCompany(sql, userId, board, id, true);
  // As below: Lockdown chosen at this very moment wins.
  const after = refusal(await modeNow(sql, userId));
  if (after) { await setCompany(sql, userId, board, id, false); return said(409, "cant_share", after, { way: "company" }); }
  return shown(sql, userId, board, here);
}

const NAMES = ["world", "business"] as const;

/** /api/buzzy/board-sharing/<board> for a signed-in person (door.ts personDoor checks the session). */
export async function boardSharingRoute(
  sql: Sql, userId: string, method: string, rest: string, body: Record<string, unknown>, _query?: URLSearchParams,
  env: Record<string, string | undefined> = process.env,
): Promise<Reply> {
  // Somebody else's board answers exactly like one that does not exist.
  if (!rest || rest.includes("/") || !(await ownsBoard(sql, userId, rest))) return notFound();
  const board = rest;
  const here = sharingWorksHere(env);
  if (method === "GET") return shown(sql, userId, board, here);
  if (method !== "PUT") return wrongMethod("GET or PUT");
  if (body.company !== undefined) return companySwitch(sql, userId, board, body, here);

  const asked = NAMES.filter((w) => body[w] !== undefined);
  if (!asked.length || asked.some((w) => typeof body[w] !== "boolean")) return said(400, "bad_request", "Say what to share: world or business, on or off.");
  // Off first, and always: nothing that refuses a "yes" may stand in the way of a "stop".
  const off = asked.filter((w) => body[w] === false);
  if (off.length) await set(sql, userId, board, off.includes("world") ? false : null, off.includes("business") ? false : null);
  const on = asked.filter((w) => body[w] === true);
  if (on.length) {
    const ways = waysOf(await now(sql, userId, board), here, board);
    const refused = on.find((w) => !ways[w].can && !ways[w].on);
    if (refused) return said(409, "cant_share", ways[refused].says, { way: refused });
    const fresh = on.filter((w) => !ways[w].on);
    if (fresh.length && body.confirm !== true) return said(409, "confirm_needed", "Nothing is shared until you say yes.", { ask: fresh.map((w) => ways[w].ask).join(" ") });
    if (fresh.length) {
      await set(sql, userId, board, fresh.includes("world") ? true : null, fresh.includes("business") ? true : null);
      // Lockdown may have been chosen on another screen at this very moment. It wins (setMode looks after us, we after it).
      const after = refusal(await modeNow(sql, userId));
      if (after) {
        await set(sql, userId, board, fresh.includes("world") ? false : null, fresh.includes("business") ? false : null);
        return said(409, "cant_share", after, { way: fresh[0] });
      }
    }
  }
  return shown(sql, userId, board, here);
}
