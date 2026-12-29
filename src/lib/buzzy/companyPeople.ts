/**
 * The people in a company: who you share with when you share a board with it.
 *
 * Owner, 2026-12-25: "there is a company in which you can share what you know with a company or a
 * group of people."
 *
 * A company is any group with a name (public/buzzy/companies.js). Whoever made it adds people by their
 * email and gives each of them a link; whoever opens it signed in with that address and says yes is in.
 * Being in a company shows a person the boards shared with that company (boardSharing.ts, openBoards.ts)
 * and nothing else, and lets them share boards of their own with it. It is not the team account (team.ts),
 * which lets somebody work inside the account. Who else is in it only its owner sees.
 * The desktop app has nobody to share with, and a link made there would open for nobody: it says so.
 *
 *   GET    /api/buzzy/company-people                      companies of other people that I am in
 *   GET    /api/buzzy/company-people/<company>            my company: { company, people, boards }
 *   POST   /api/buzzy/company-people/<company>            { email } → { person, days }: added, with a link to give them
 *   DELETE /api/buzzy/company-people/<company>            I leave a company of somebody else's
 *   DELETE /api/buzzy/company-people/<company>/<person>   out of my company, at once
 *   GET    /api/buzzy/company-people/invitation/<token>   whose company the link is for
 *   POST   /api/buzzy/company-people/join                 { token } → I am in
 */
import { randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { notFound, reply, said, wrongMethod, type Reply } from "./door";
import { SHARING_NOT_HERE, sharingWorksHere } from "./openBoards";

/** People one company holds, invited ones included. */
export const MAX_PEOPLE = 200;
/** How long a link works, as with a team invitation. */
export const INVITE_DAYS = 7;

const COMPANY = /^co_[a-z0-9]{8,32}$/;
const PERSON = /^cp_[a-f0-9]{16}$/;
const TOKEN = /^ci_[a-f0-9]{40}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const iso = (v: unknown) => (v ? (v instanceof Date ? v : new Date(String(v))).toISOString() : "");
/** A name for people to read. An email never stands in for one. */
const named = (v: unknown, or: string) => { const s = String(v ?? "").trim().slice(0, 80); return s && !s.includes("@") ? s : or; };

interface Row { id: string; email: string; member_user_id: string | null; token: string | null; expires_at: unknown; invited_at: unknown; joined_at: unknown; name: string | null }
const personOf = (r: Row) => {
  const works = !!r.token && new Date(String(r.expires_at)).getTime() > Date.now();
  return {
    id: r.id, email: r.email, name: r.member_user_id ? named(r.name, "") : "", joined: !!r.member_user_id,
    since: iso(r.member_user_id ? r.joined_at : r.invited_at),
    // Only until they have joined, and only while it works. The page puts its own address in front.
    link: !r.member_user_id && works ? "/buzzy/join?company=" + r.token : "",
  };
};

const mine = async (sql: Sql, userId: string, company: string) =>
  (await sql<{ id: string; name: string }>`SELECT id, name FROM buzzy_companies WHERE id = ${company} AND user_id = ${userId} LIMIT 1`)[0];

async function list(sql: Sql, userId: string, company: { id: string; name: string }): Promise<Reply> {
  const people = await sql<Row>`
    SELECT p.id, p.email, p.member_user_id, p.token, p.expires_at, p.invited_at, p.joined_at, u.name
    FROM buzzy_company_people p LEFT JOIN "user" u ON u.id = p.member_user_id
    WHERE p.company_id = ${company.id} ORDER BY p.invited_at, p.id LIMIT ${MAX_PEOPLE}`;
  const boards = await sql<{ board: string; title: string | null; shared_at: unknown }>`
    SELECT b.session_id AS board, c.title, b.shared_at FROM buzzy_board_companies b
    JOIN buzzy_sessions c ON c.id = b.session_id AND c.user_id = b.user_id
    WHERE b.user_id = ${userId} AND b.company_id = ${company.id} ORDER BY b.shared_at DESC LIMIT 60`;
  return reply(200, {
    ok: true, company: { id: company.id, name: company.name }, people: people.map(personOf),
    boards: boards.map((b) => ({ board: b.board, title: String(b.title ?? "").trim() || "Untitled", since: iso(b.shared_at) })),
  });
}

async function add(sql: Sql, userId: string, company: { id: string; name: string }, raw: unknown): Promise<Reply> {
  const email = typeof raw === "string" ? raw.trim().toLowerCase().slice(0, 200) : "";
  if (!EMAIL.test(email)) return said(400, "bad_email", "Type one email address.");
  const me = (await sql<{ email: string | null }>`SELECT email FROM "user" WHERE id = ${userId}`)[0];
  if (email === String(me?.email ?? "").toLowerCase()) return said(400, "bad_email", "That's your own address. The company is yours, so you are in it.");
  const there = (await sql<{ n: number; joined: number }>`
    SELECT count(*)::int AS n, count(*) FILTER (WHERE email = ${email} AND member_user_id IS NOT NULL)::int AS joined
    FROM buzzy_company_people WHERE company_id = ${company.id}`)[0]!;
  if (Number(there.joined)) return said(409, "already_in", `${email} is in ${company.name} already.`);
  if (Number(there.n) >= MAX_PEOPLE) return said(409, "full", `A company holds up to ${MAX_PEOPLE} people.`);
  // Asked again, the same person gets a new link and the old one stops.
  const rows = await sql<Row>`
    INSERT INTO buzzy_company_people AS p (id, company_id, owner_user_id, email, token, expires_at)
    VALUES (${"cp_" + randomBytes(8).toString("hex")}, ${company.id}, ${userId}, ${email}, ${"ci_" + randomBytes(20).toString("hex")}, now() + ${INVITE_DAYS + " days"}::interval)
    ON CONFLICT (company_id, email) DO UPDATE SET token = EXCLUDED.token, expires_at = EXCLUDED.expires_at, invited_at = now()
      WHERE p.member_user_id IS NULL
    RETURNING id, email, member_user_id, token, expires_at, invited_at, joined_at, NULL::text AS name`;
  if (!rows[0]) return said(409, "already_in", `${email} is in ${company.name} already.`);
  // No mail goes out from here, and nobody is told that one did.
  return reply(201, { ok: true, person: personOf(rows[0]), days: INVITE_DAYS });
}

interface Invitation { id: string; company: string; name: string; owner_id: string; owner: string | null; email: string; works: boolean }
const invitationOf = async (sql: Sql, token: string) => (await sql<Invitation>`
  SELECT p.id, p.company_id AS company, c.name, p.owner_user_id AS owner_id, u.name AS owner, p.email, (p.expires_at > now()) AS works
  FROM buzzy_company_people p JOIN buzzy_companies c ON c.id = p.company_id LEFT JOIN "user" u ON u.id = p.owner_user_id
  WHERE p.token = ${token} AND p.member_user_id IS NULL LIMIT 1`)[0];
const GONE = "That invitation was used, was taken back, or never existed. Ask for a new link.";
const LATE = "That invitation has run out. Ask for a new link.";

async function join(sql: Sql, userId: string, raw: unknown): Promise<Reply> {
  const token = typeof raw === "string" ? raw.trim() : "";
  const i = TOKEN.test(token) ? await invitationOf(sql, token) : undefined;
  if (!i) return said(404, "not_found", GONE);
  if (!i.works) return said(409, "expired", LATE);
  if (i.owner_id === userId) return said(409, "already_owner", `${i.name} is your own company.`);
  const me = (await sql<{ email: string | null }>`SELECT email FROM "user" WHERE id = ${userId}`)[0];
  if (String(me?.email ?? "").toLowerCase() !== i.email) {
    return said(403, "wrong_account", `This invitation is for ${i.email}. Sign in with that address to accept it.`);
  }
  const done = await sql<{ id: string }>`
    UPDATE buzzy_company_people SET member_user_id = ${userId}, joined_at = now(), token = NULL, expires_at = NULL
    WHERE id = ${i.id} AND token = ${token} AND member_user_id IS NULL AND expires_at > now() RETURNING id`;
  if (!done.length) return said(409, "invite_unavailable", GONE);
  return reply(200, { ok: true, company: { id: i.company, name: i.name, owner: named(i.owner, "Its owner") } });
}

/** Out of it: they see nothing there any more, and what they shared with it is not shared with it any more. */
async function out(sql: Sql, company: string, where: "id" | "member_user_id", who: string): Promise<boolean> {
  const rows = await sql.query<{ n: number }>(
    `WITH gone AS (DELETE FROM buzzy_company_people WHERE company_id = $1 AND ${where} = $2 RETURNING company_id, member_user_id),
      boards AS (DELETE FROM buzzy_board_companies b USING gone g WHERE b.company_id = g.company_id AND b.user_id = g.member_user_id RETURNING b.user_id, b.session_id),
      names AS (UPDATE buzzy_board_sharing s SET handle = NULL, updated_at = now() FROM boards b
        WHERE s.user_id = b.user_id AND s.session_id = b.session_id AND s.world_at IS NULL AND s.business_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM buzzy_board_companies o WHERE o.user_id = s.user_id AND o.session_id = s.session_id AND o.company_id <> $1))
    SELECT count(*)::int AS n FROM gone`, [company, who]);
  return Number(rows[0]?.n ?? 0) > 0;
}

/** /api/buzzy/company-people… for a signed-in person (door.ts personDoor checks the session). */
export async function companyPeopleRoute(
  sql: Sql, userId: string, method: string, rest: string, body: Record<string, unknown>, _query?: URLSearchParams,
  env: Record<string, string | undefined> = process.env,
): Promise<Reply> {
  const [first = "", second = "", ...more] = rest.split("/");
  if (more.length) return notFound();
  if (!first) {
    if (method !== "GET") return wrongMethod("GET");
    const rows = await sql<{ id: string; name: string; owner: string | null }>`
      SELECT DISTINCT c.id, c.name, u.name AS owner FROM buzzy_company_people p
      JOIN buzzy_companies c ON c.id = p.company_id LEFT JOIN "user" u ON u.id = c.user_id
      WHERE p.member_user_id = ${userId} ORDER BY c.name, c.id LIMIT 100`;
    return reply(200, { ok: true, companies: rows.map((r) => ({ id: r.id, name: r.name, owner: named(r.owner, "Its owner") })) });
  }
  if (first === "join" && !second) return method === "POST" ? join(sql, userId, body.token) : wrongMethod("POST");
  if (first === "invitation") {
    if (method !== "GET") return wrongMethod("GET");
    const i = TOKEN.test(second) ? await invitationOf(sql, second) : undefined;
    if (!i) return said(404, "not_found", GONE);
    if (!i.works) return said(409, "expired", LATE);
    return reply(200, { ok: true, company: { name: i.name, owner: named(i.owner, "Its owner") } });
  }

  if (!COMPANY.test(first)) return notFound();
  const company = await mine(sql, userId, first);
  if (!company) {
    // Somebody else's company answers like one that doesn't exist, except that whoever is in it can leave.
    if (method === "DELETE" && !second && await out(sql, first, "member_user_id", userId)) return reply(200, { ok: true });
    return notFound();
  }
  if (!second) {
    if (method === "GET") return list(sql, userId, company);
    if (method === "POST") return sharingWorksHere(env) ? add(sql, userId, company, body.email) : said(409, "not_available_here", SHARING_NOT_HERE);
    return wrongMethod("GET or POST");
  }
  if (method !== "DELETE") return wrongMethod("DELETE");
  if (!PERSON.test(second)) return notFound();
  return (await out(sql, company.id, "id", second)) ? reply(200, { ok: true }) : notFound();
}
