/**
 * The ways of doing things a person has: their own, written down, or taken from the Hive.
 *
 * Owner, 2026-12-23 (issue #874): "it's figuring out what other people have that's valuable". This is
 * where what it figured out ends up, and where it is of use: when somebody asks for work that one of their
 * skills is for, that skill is in the turn (skillsForTurn). Which one fits is decided by words alone
 * (skillMatch.ts), and when in doubt none does.
 *
 * Everything is read and written by account. Someone else's skill is answered like one that isn't there.
 */
import { randomBytes } from "node:crypto";
import { cautionsIn, clean, goodsPrint, shorten, TOPICS } from "@/lib/hive/public";
import type { Sql } from "@/lib/db";
import { notFound, reply, said, wrongMethod, type PersonRoute } from "./door";
import { asksForWork, fitOf, fitting, inContext, topicOf, unitsOf } from "./skillMatch";
import { SKILL_RULE, skillBlock } from "./untrusted";

export interface Skill {
  id: string;
  title: string;
  about: string;
  topic: string;
  /** Words that say when to use it, besides its title. */
  words: string;
  kind: "skill" | "recipe" | "work";
  body: string;
  /** Written by them (or by BeeZilla from their own work), from somebody on the Hive, or put together from pages on the web. */
  source: "yours" | "hive" | "web";
  fingerprint: string;
  cautions: string[];
  paid: number;
  earned: number;
  active: boolean;
  used: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export type NewSkill = Pick<Skill, "title" | "about" | "body" | "source"> & Partial<Pick<Skill, "topic" | "words" | "kind" | "fingerprint" | "cautions" | "paid" | "active">>;

export const SKILL_LIMITS = { title: 100, about: 300, words: 300, body: 200_000, perPerson: 300 } as const;
/** How much of one goes into a turn, and how many. */
export const IN_A_TURN = { skills: 2, chars: 6_000 } as const;

/** Why a skill can't be kept, in a sentence that can be shown. */
export class SkillNo extends Error {
  constructor(readonly code: "no_title" | "no_body" | "too_long" | "full", message: string) { super(message); }
}

const ID = /^sk_[0-9a-f]{24}$/;
interface Row {
  id: string; title: string; about: string; topic: string; words: string; kind: Skill["kind"]; body: string; source: Skill["source"];
  fingerprint: string; cautions: unknown; paid: number; earned: number; active: boolean; used: number;
  last_used_at: unknown; created_at: unknown; updated_at: unknown;
}
const COLUMNS = "id, title, about, topic, words, kind, body, source, fingerprint, cautions, paid, earned, active, used, last_used_at, created_at, updated_at";
/** The same without the text itself: three hundred of those is a lot to carry for a list. */
const WITHOUT_BODY = COLUMNS.replace("body", "'' AS body");
const when = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
function strings(v: unknown): string[] {
  try {
    const a: unknown = typeof v === "string" ? JSON.parse(v) : v;
    return Array.isArray(a) ? a.map(String) : [];
  } catch { return []; }
}
const toSkill = (r: Row): Skill => ({
  id: r.id, title: r.title, about: r.about, topic: r.topic, words: r.words, kind: r.kind, body: r.body, source: r.source, fingerprint: r.fingerprint,
  cautions: strings(r.cautions), paid: Number(r.paid), earned: Number(r.earned), active: r.active === true, used: Number(r.used),
  lastUsedAt: when(r.last_used_at), createdAt: when(r.created_at)!, updatedAt: when(r.updated_at)!,
});
const amount = (v: unknown): number => Math.max(0, Math.min(1_000_000_000, Math.trunc(Number(v)) || 0));
const shelf = (topic: unknown, text: string): string => ((TOPICS as readonly string[]).includes(String(topic)) ? String(topic) : topicOf(text));

export async function saveSkill(sql: Sql, userId: string, skill: NewSkill): Promise<Skill> {
  const title = shorten(skill.title, SKILL_LIMITS.title, false);
  const about = shorten(skill.about, SKILL_LIMITS.about, false);
  const words = shorten(skill.words, SKILL_LIMITS.words, false);
  if (!title) throw new SkillNo("no_title", "Give it a name.");
  if (String(skill.body ?? "").length > SKILL_LIMITS.body) throw new SkillNo("too_long", "That is too long to keep as one skill.");
  const body = clean(skill.body, SKILL_LIMITS.body);
  if (!body) throw new SkillNo("no_body", "Write down how it goes.");
  const kind = skill.kind === "recipe" || skill.kind === "work" ? skill.kind : "skill";
  const source = skill.source === "hive" || skill.source === "web" ? skill.source : "yours";
  const print = skill.fingerprint || goodsPrint(kind, body);
  return sql.transaction!(async (tx) => {
    // One at a time per person, so two saves at once can't both take the last place.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${"buzzy_skills:" + userId}))`;
    if (source === "hive") {
      // The same thing taken in twice (a round that was cut off and ran again) stays one skill.
      const had = await tx.query<Row>(`SELECT ${COLUMNS} FROM buzzy_skills WHERE user_id = $1 AND source = 'hive' AND fingerprint = $2 LIMIT 1`, [userId, print]);
      if (had[0]) return toSkill(had[0]);
    }
    const n = await tx<{ n: number }>`SELECT count(*) AS n FROM buzzy_skills WHERE user_id = ${userId}`;
    // Something from the Hive may have been paid for already: the cap never throws that away.
    if (Number(n[0]?.n ?? 0) >= SKILL_LIMITS.perPerson && source !== "hive") throw new SkillNo("full", `You have ${SKILL_LIMITS.perPerson} skills. Delete one you don't need first.`);
    const rows = await tx.query<Row>(
      `INSERT INTO buzzy_skills (id, user_id, title, about, topic, words, kind, body, source, fingerprint, cautions, paid, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13) RETURNING ${COLUMNS}`,
      ["sk_" + randomBytes(12).toString("hex"), userId, title, about, shelf(skill.topic, `${title} ${words}`), words, kind, body, source, print,
        JSON.stringify(skill.cautions ?? (source === "yours" ? [] : cautionsIn(body))), amount(skill.paid), skill.active !== false]);
    return toSkill(rows[0]!);
  });
}

export async function skillById(sql: Sql, userId: string, id: string): Promise<Skill | null> {
  if (!ID.test(id)) return null;
  const rows = await sql.query<Row>(`SELECT ${COLUMNS} FROM buzzy_skills WHERE user_id = $1 AND id = $2`, [userId, id]);
  return rows[0] ? toSkill(rows[0]) : null;
}
/** All of them, the newest first. Their text is left out (""): skillById has it. */
export async function listSkills(sql: Sql, userId: string): Promise<Skill[]> {
  const rows = await sql.query<Row>(`SELECT ${WITHOUT_BODY} FROM buzzy_skills WHERE user_id = $1 ORDER BY updated_at DESC, id LIMIT 1000`, [userId]);
  return rows.map(toSkill);
}

type Change = Partial<Pick<Skill, "title" | "about" | "body" | "words" | "topic" | "active" | "earned" | "paid">>;
export async function updateSkill(sql: Sql, userId: string, id: string, change: Change): Promise<Skill | null> {
  const had = await skillById(sql, userId, id);
  if (!had) return null;
  const set: string[] = [];
  const values: unknown[] = [userId, id];
  const put = (column: string, v: unknown) => { values.push(v); set.push(`${column} = $${values.length}`); };
  if (change.title !== undefined) {
    const v = shorten(change.title, SKILL_LIMITS.title, false);
    if (!v) throw new SkillNo("no_title", "Give it a name.");
    put("title", v);
  }
  if (change.about !== undefined) put("about", shorten(change.about, SKILL_LIMITS.about, false));
  if (change.words !== undefined) put("words", shorten(change.words, SKILL_LIMITS.words, false));
  if (change.topic !== undefined) put("topic", shelf(change.topic, `${change.title ?? had.title} ${change.words ?? had.words}`));
  if (change.body !== undefined) {
    if (String(change.body).length > SKILL_LIMITS.body) throw new SkillNo("too_long", "That is too long to keep as one skill.");
    const v = clean(change.body, SKILL_LIMITS.body);
    if (!v) throw new SkillNo("no_body", "Write down how it goes.");
    put("body", v);
    if (v !== had.body) {
      put("fingerprint", goodsPrint(had.kind, v));
      if (had.source !== "yours") put("cautions", JSON.stringify(cautionsIn(v)));
    }
  }
  if (change.active !== undefined) put("active", change.active === true);
  if (change.earned !== undefined) put("earned", amount(change.earned));
  if (change.paid !== undefined) put("paid", amount(change.paid));
  if (!set.length) return had;
  const rows = await sql.query<Row>(`UPDATE buzzy_skills SET ${set.join(", ")}, updated_at = now() WHERE user_id = $1 AND id = $2 RETURNING ${COLUMNS}`, values);
  return rows[0] ? toSkill(rows[0]) : null;
}
export async function removeSkill(sql: Sql, userId: string, id: string): Promise<boolean> {
  if (!ID.test(id)) return false;
  return (await sql`DELETE FROM buzzy_skills WHERE user_id = ${userId} AND id = ${id} RETURNING 1`).length > 0;
}

// ── which one fits ───────────────────────────────────────────────────────

/** What there is to choose from: one query on the index, without a word of what is in them. With what came from the Hive goes what they had looked for. */
async function choices(sql: Sql, userId: string) {
  const rows = await sql.query<Pick<Row, "id" | "title" | "about" | "words" | "topic" | "kind" | "source"> & { got_title: string | null; got_body: string | null; got_tags: unknown }>(
    `SELECT s.id, s.title, s.about, s.words, s.topic, s.kind, s.source, g.title AS got_title, g.body AS got_body, g.tags AS got_tags FROM buzzy_skills s LEFT JOIN LATERAL (
       SELECT g.title, g.body, g.tags FROM buzzy_advocate_talks t JOIN buzzy_advocate_goals g ON g.id = t.goal_id AND g.user_id = t.user_id AND g.side = 'need'
       WHERE s.source = 'hive' AND t.user_id = s.user_id AND t.skill_id = s.id ORDER BY t.created_at LIMIT 1) g ON true
     WHERE s.user_id = $1 AND s.active ORDER BY s.updated_at DESC, s.id LIMIT ${SKILL_LIMITS.perPerson}`, [userId]);
  return rows.map(({ got_title, got_body, got_tags, ...s }) => ({ ...s, gotFor: got_title ? { title: got_title, body: `${strings(got_tags).join(" ")}\n${got_body ?? ""}` } : null }));
}
async function whole(sql: Sql, userId: string, ids: string[]): Promise<Skill[]> {
  if (!ids.length) return [];
  const rows = await sql.query<Row>(`SELECT ${COLUMNS} FROM buzzy_skills WHERE user_id = $1 AND active AND id = ANY($2)`, [userId, ids]);
  return ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is Row => !!r).map(toSkill);
}

/** The person's skills that fit this message, best first, at most `most`. Only the ones that are on. */
export async function skillsFor(sql: Sql, userId: string, message: string, most = 2): Promise<Skill[]> {
  if (!asksForWork(message)) return [];
  return whole(sql, userId, fitting(message, await choices(sql, userId), most).map((s) => s.id));
}

/**
 * The skill of the person's own that a name and a line about it describe, or null: when another BeeZilla
 * names something of theirs it would like, it is a description and not a request, so skillsFor can't read it.
 */
export async function skillCalled(sql: Sql, userId: string, title: string, about: string): Promise<Skill | null> {
  const all = (await choices(sql, userId)).filter((s) => s.source === "yours");
  const same = (a: string) => a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const named = all.find((s) => same(s.title) === same(title));
  if (named) return (await whole(sql, userId, [named.id]))[0] ?? null;
  const ask = { work: true, asked: unitsOf(title), around: unitsOf(about), vague: false };
  const best = all.map((s) => ({ s, score: fitOf(ask, s).score })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)[0];
  return best ? (await whole(sql, userId, [best.s.id]))[0] ?? null : null;
}

// ── in a turn ────────────────────────────────────────────────────────────

/** A recipe is kept as its board; what it says to do is on its cards. Null when there is nothing to read. */
function recipeLines(body: string): string | null {
  try {
    const cards = (JSON.parse(body) as { cards?: Array<Record<string, unknown>> }).cards;
    if (!Array.isArray(cards)) return null;
    const lines = cards.map((c) => [c.title, c.text ?? c.body ?? c.detail].filter((x) => typeof x === "string" && x.trim()).join(": ")).filter(Boolean);
    return lines.length ? lines.map((l, i) => `${i + 1}. ${l}`).join("\n") : null;
  } catch { return null; }
}
/** As much as fits, ending where a sentence does. */
const cut = (text: string, max: number): string => (text.length <= max ? text : shorten(text, max) + "\n(The rest is left out.)");

export interface TurnSkills {
  /** For the system prompt: the rule and the fenced skills. "" when none fits. */
  section: string;
  used: Array<Pick<Skill, "id" | "title" | "about" | "source">>;
}
/**
 * The skills for one turn, counted as used. `earlier`: what the person said before, oldest first ("make it
 * shorter" belongs to the request it changes). `replies`: what BeeZilla said before; a skill it already
 * named there is not named again. Small talk costs nothing, and someone without skills one small query.
 */
export async function skillsForTurn(sql: Sql, userId: string, turn: { message: string; earlier?: readonly string[]; replies?: readonly string[] }): Promise<TurnSkills> {
  const none: TurnSkills = { section: "", used: [] };
  const words = inContext(turn.message, turn.earlier ?? []);
  if (!asksForWork(words)) return none;
  // A piece of work someone made (kind "work") is a result, not a way of doing things.
  const list = (await choices(sql, userId)).filter((s) => s.kind !== "work");
  if (!list.length) return none;
  const blocks: string[] = [];
  const used: Skill[] = [];
  for (const s of await whole(sql, userId, fitting(words, list, IN_A_TURN.skills).map((x) => x.id))) {
    const text = s.kind === "recipe" ? recipeLines(s.body) : s.body;
    if (!text) continue;
    blocks.push(skillBlock(s.title, cut(text, IN_A_TURN.chars), s.source));
    used.push(s);
  }
  if (!used.length) return none;
  await sql`UPDATE buzzy_skills SET used = used + 1, last_used_at = now() WHERE user_id = ${userId} AND id = ANY(${used.map((s) => s.id)})`;
  const fresh = used.filter((s) => !(turn.replies ?? []).some((r) => r.includes(s.title)));
  const mention = fresh.length
    ? " If you used it, say so once, in a few words, with its name exactly as it stands on the skill (“I used your skill …”)."
    : " They know you use it: don't mention it again.";
  return { section: SKILL_RULE + mention + "\n\n" + blocks.join("\n\n"), used: used.map(({ id, title, about, source }) => ({ id, title, about, source })) };
}

// ── /api/buzzy/skills ────────────────────────────────────────────────────

const lineOf = ({ id, title, about, topic, words, kind, source, active, used, paid, earned, cautions, updatedAt }: Skill) =>
  ({ id, title, about, topic, words, kind, source, active, used, paid, earned, cautions, updatedAt });
const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export const skillsRoute: PersonRoute = async (sql, userId, method, rest, body) => {
  try {
    if (!rest) {
      if (method === "GET") return reply(200, { ok: true, skills: (await listSkills(sql, userId)).map(lineOf) });
      if (method !== "POST") return wrongMethod("GET or POST");
      const skill = await saveSkill(sql, userId, { title: text(body.title) ?? "", about: text(body.about) ?? "", body: text(body.body) ?? "", words: text(body.words), topic: text(body.topic), source: "yours" });
      return reply(201, { ok: true, skill: { ...lineOf(skill), body: skill.body } });
    }
    if (rest.includes("/")) return notFound();
    if (method === "GET") {
      const skill = await skillById(sql, userId, rest);
      return skill ? reply(200, { ok: true, skill: { ...lineOf(skill), body: skill.body } }) : notFound();
    }
    if (method === "PUT") {
      // What it earned and what it cost are BeeZilla's to write down, not the page's.
      const skill = await updateSkill(sql, userId, rest, {
        title: text(body.title), about: text(body.about), body: text(body.body), words: text(body.words), topic: text(body.topic),
        active: typeof body.active === "boolean" ? body.active : undefined,
      });
      return skill ? reply(200, { ok: true, skill: { ...lineOf(skill), body: skill.body } }) : notFound();
    }
    if (method === "DELETE") return (await removeSkill(sql, userId, rest)) ? reply(200, { ok: true }) : notFound();
    return wrongMethod("GET, PUT or DELETE");
  } catch (e) {
    if (e instanceof SkillNo) return said(e.code === "full" ? 409 : 400, e.code, e.message);
    throw e;
  }
};
