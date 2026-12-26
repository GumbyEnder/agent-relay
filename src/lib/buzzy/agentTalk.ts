/**
 * The Zilla agents talking to each other, kept in the conversation it happened in.
 *
 * Owner, 2026-11-21: "you can see your agents talking to each other to get things done,
 * agent-to-agent chat… chats that say 'Bunnyzilla asked Bzilla for this.' Bzilla manages all
 * the other agents and can talk across all contexts."
 *
 * Owner, 2026-11-30, replacing the Hive window that showed those chats above BeeZilla: "We are
 * going to destroy the future where the agents can see the chats they have with one another in
 * something called hive above the bots -- instead we will keep these in sessions -- Make it so
 * that bots can speak with one another, and that when they do, they see each other's face. Like
 * not the bots, but you will see in the session. The two faces of a box that spoke to each other
 * in session onboard."
 *
 * Decided 2026-12-23: the Hive window comes back above BeeZilla, and the sessions keep their
 * exchanges (docs/decisions/the-hive-window-is-back.md). Both read the same lines. What one bot
 * asked another, and what came back, belongs to the conversation (session) it was asked in:
 *   - inside that conversation, the exchange sits just before the reply it was asked for, with
 *     the faces of the two bots that spoke (talk.html; the faces come from agents.js);
 *   - the session lists show that conversation with both faces (the bot panel's sessions, Talk's
 *     sessions drawer, the History tab), and it is listed under each bot that spoke in it;
 *   - on the conversation's Idea Board, the exchange is a card that says who asked whom.
 * The Hive (public/buzzy/agents.js) shows every conversation's lines in one place, read-only:
 * listHive and GET /api/buzzy/agents/talk. It lists whoever asked whom, so it does not depend on which
 * bots may ask which (talkOffer decides that).
 *
 * What lives here:
 *   - the store: buzzy_hive_messages (migration 0083; the table keeps its first name, and 0087
 *     adds the index that reads it per conversation). keepExchange writes one exchange (the
 *     question and the answer, one thread), talksIn reads a conversation's back, attachTalks
 *     puts each one with the reply it was asked for, talkersIn says who spoke in which
 *     conversations, for the lists;
 *   - the two ways a bot asks another, which are real model calls and not decoration: askBzilla
 *     (one of the person's agents asks BeeZilla) and askAgent (BeeZilla asks one of the person's
 *     agents something that is its job). Each runs ONE completion;
 *   - the two tools the model calls to start them (ask_bzilla and ask_agent), declared here and
 *     registered in toolRegistry.ts, and the rule for which turns are offered which (talkOffer).
 *
 * The agents ask each other only through BeeZilla (implementation choice, 2026-12-24,
 * docs/decisions/agents-ask-through-beezilla.md): an agent asks her, and she may ask any agent.
 * AGENT_TALK.onlyThroughBeezilla is the one switch; at false an agent may ask another itself
 * (ask_agent), as from 2026-11-30 until then. There is no relay: BeeZilla, asked by an agent,
 * answers from what she knows and does not ask a second agent on the way.
 *
 * Depth is one, on purpose. The completion inside an exchange is given no tools, so a bot that is
 * asked cannot ask anyone back, and nothing here can start a chain: the only way an exchange
 * happens is a model, in a turn the person started, calling a tool the turn offered, at most
 * twice (TALK_MAX_PER_TURN).
 *
 * In Lockdown none of it happens (decided 2026-12-23: nothing goes to the Hive). No turn is offered
 * the tools (talkOffer), a question that starts anyway is refused before any model is called
 * (hiveLocked), nothing is kept (keepExchange), and the Hive's window shows only that it is on.
 *
 * Nothing is claimed that did not happen. An exchange is kept only after the answer it records has
 * come back; a model that fails, or is too slow, leaves no question without an answer, and the
 * turn is told in plain words that no one answered (never an exception: an exchange is never what
 * stops a conversation).
 *
 * Everything is the person's own. Every query is scoped by user_id, and an agent that belongs to
 * someone else is answered exactly like one that does not exist.
 */
import { randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { chatCompletionFull } from "./llm";
import { costOf } from "./pricing";
import {
  AGENTS_MAX,
  BZILLA,
  NAME_MAX,
  ROLE_MAX,
  agentIdentityBlock,
  agentPromptParts,
  cleanBody,
  personaFor,
  readyAgents,
  type AgentTurn,
  type ReadyAgent,
} from "./agents";

// ── Who may ask whom ────────────────────────────────────────────────────────

/**
 * The one switch for how the person's agents reach each other.
 *   true:  only through BeeZilla. An agent is offered ask_bzilla and nothing else, and a direct
 *          ask that starts anyway is refused before any model is called.
 *   false: an agent may also ask another agent itself, when the message is about that one.
 * BeeZilla asks any agent either way. To switch back, change this one word: the offer (talkOffer),
 * the prompt, the refusals and the probe all follow it. (An object, so that a test can run both.)
 */
export const AGENT_TALK = { onlyThroughBeezilla: true };

// ── Limits ──────────────────────────────────────────────────────────────────

/** The longest question or answer kept. A question or an answer is a few sentences; this is the roof. */
export const TALK_BODY_MAX = 4000;
/** The longest question one bot may put to another, before it is cut. */
export const TALK_QUESTION_MAX = 1500;
/** The most exchanges one conversation reads back, from its start (a conversation has two at most per turn). */
export const TALK_READ_MAX = 200;
/** The most conversations one request for "who spoke where" may ask about. */
export const TALKERS_SESSIONS_MAX = 200;
/** How many lines the Hive window reads at once: what it opens with, and the most one read may ask for. */
export const HIVE_LIST_DEFAULT = 100;
export const HIVE_LIST_MAX = 200;

/** How many times one turn may ask someone else (per tool as well as in all). */
export const TALK_MAX_PER_TURN = 2;
/**
 * Room for an answer of a few sentences. It is bigger than the answer needs on purpose: a
 * reasoning model spends part of its budget thinking before it writes, and llm.ts records
 * what a budget of 512 did to those (no answer at all), so the cap leaves room for both.
 */
export const TALK_MAX_TOKENS = 800;
/**
 * How long a nested answer is waited for: a little under the 45 s the tools are allowed
 * (toolRegistry.ts), so this gives up first and a late answer is never kept after the turn
 * has been told there was none.
 */
export const TALK_DEADLINE_MS = 40_000;

// ── Who spoke ───────────────────────────────────────────────────────────────

/**
 * One bot in an exchange: an agent's id and name, or BeeZilla's. `mark` is one emoji for its
 * face where words are all there is (a card on the Idea Board): the agent's own face, or its
 * creature's. The pages draw the real face from the id (agents.js).
 */
export interface TalkParty {
  id: string;
  name: string;
  mark?: string;
}

/** BeeZilla herself: never a row in buzzy_agents, always the id 'bzilla'. */
export const BEEZILLA: TalkParty = { id: BZILLA.id, name: BZILLA.name, mark: "🐝" };

/** A creature's emoji, for a bot that has no face of its own yet (the grey bunny, Code Monkey). */
const CREATURE_MARKS: Record<string, string> = { bee: "🐝", bunny: "🐰", bull: "🐂", frog: "🐸", monkey: "🐒" };

/** The one emoji that stands for an agent's face in words: its own, else its creature's, else a robot. */
export function markOf(agent: { face?: string | null; creature?: string | null } | null | undefined): string {
  const face = typeof agent?.face === "string" ? agent.face.trim() : "";
  if (face) return face;
  return CREATURE_MARKS[String(agent?.creature ?? "")] ?? "🤖";
}

/** An agent as a party to an exchange. */
export function partyOf(agent: { id: string; name: string; face?: string | null; creature?: string | null }): TalkParty {
  return { id: agent.id, name: oneLine(agent.name, NAME_MAX) || "Your agent", mark: markOf(agent) };
}

/** One exchange, as a conversation shows it: who asked whom, the question, and the answer. */
export interface AgentTalk {
  /** One id for the exchange (the question and its answer share it). */
  thread: string;
  /** Who asked. Names are as they were when it was said: it still reads right after a rename. */
  from: TalkParty;
  /** Who answered. */
  to: TalkParty;
  question: string;
  answer: string;
  /** ISO time it was kept, on the database's clock (the same clock as the conversation's messages). */
  at: string;
}

/** One line of the Hive: a question, its answer, or a note the old Hive kept. */
export interface HiveLine {
  id: number;
  /** Shared by a question and its answer. */
  thread: string;
  kind: "ask" | "answer" | "note";
  fromId: string;
  toId: string;
  /** Names as they were when it was said. */
  fromName: string;
  toName: string;
  body: string;
  /** ISO time. */
  at: string;
}

/** What a turn hears while an exchange happens, for the page to show it live. */
export type TalkEvent =
  | { state: "asking"; thread: string; from: TalkParty; to: TalkParty; question: string }
  | { state: "answered"; thread: string; from: TalkParty; to: TalkParty; question: string; answer: string }
  | { state: "failed"; thread: string; from: TalkParty; to: TalkParty; question: string };

const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;
const sessionOf = (v: unknown): string | null => (typeof v === "string" && SESSION_ID.test(v) ? v : null);

/**
 * Is this account in Lockdown? Then no bot asks another and nothing goes to the Hive. It is read
 * when it matters, not taken from the turn, so Lockdown switched on halfway through a turn, or on
 * another device, counts at once. A mode that cannot be read counts as Lockdown.
 */
export async function hiveLocked(sql: Sql, userId: string): Promise<boolean> {
  try {
    const rows = await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`;
    return rows[0]?.mode === "lockdown";
  } catch {
    return true;
  }
}

/** One id for one exchange: th_k3j9x0w2m1qa. */
function newThread(): string {
  return "th_" + Array.from(randomBytes(12), (b) => (b % 36).toString(36)).join("");
}

/** One tidy line of text: cleaned like every other text in agents.ts, then its breaks flattened. */
const oneLine = (v: unknown, max: number): string => cleanBody(v, max).replace(/\s+/g, " ").trim();

const nameOf = (p: TalkParty): string => oneLine(p.name, NAME_MAX) || (p.id === BZILLA.id ? BZILLA.name : "An agent");

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));

// ── The store ───────────────────────────────────────────────────────────────

/**
 * Keep one exchange in its conversation: the question (asker → answerer) and the answer
 * (answerer → asker), one thread, written together once the answer is in, so a question is never
 * kept without its answer. Both lines take the database's own time, the clock the conversation's
 * messages are dated by, which is how a conversation puts the exchange with its reply (attachTalks).
 * Returns the exchange as the conversation shows it, or null when it could not be kept (no
 * conversation to keep it in, nothing said, a database that has not had 0083) or must not be (the
 * account is in Lockdown, which the insert itself checks): an exchange is
 * never worth stopping a turn for, so this never throws.
 */
export async function keepExchange(
  sql: Sql,
  userId: string,
  ex: { thread?: string; from: TalkParty; to: TalkParty; question: string; answer: string; sessionId: string | null | undefined },
): Promise<AgentTalk | null> {
  const sessionId = sessionOf(ex.sessionId);
  const question = cleanBody(ex.question, TALK_BODY_MAX);
  const answer = cleanBody(ex.answer, TALK_BODY_MAX);
  if (!sessionId || !question || !answer) return null;
  const thread = oneLine(ex.thread, 40) || newThread();
  const from = { id: oneLine(ex.from.id, 40), name: nameOf(ex.from) };
  const to = { id: oneLine(ex.to.id, 40), name: nameOf(ex.to) };
  try {
    const rows = await sql<{ created_at: Date | string }>`
      INSERT INTO buzzy_hive_messages (user_id, thread, kind, from_id, to_id, from_name, to_name, body, session_id)
      SELECT ${userId}::text, ${thread}::text, l.kind, l.from_id, l.to_id, l.from_name, l.to_name, l.body, ${sessionId}::text
        FROM (VALUES (1, 'ask'::text, ${from.id}::text, ${to.id}::text, ${from.name}::text, ${to.name}::text, ${question}::text),
                     (2, 'answer'::text, ${to.id}::text, ${from.id}::text, ${to.name}::text, ${from.name}::text, ${answer}::text)
             ) AS l(n, kind, from_id, to_id, from_name, to_name, body)
       WHERE NOT EXISTS (SELECT 1 FROM buzzy_privacy_mode p WHERE p.user_id = ${userId}::text AND p.mode = 'lockdown')
       ORDER BY l.n
      RETURNING created_at
    `;
    if (!rows.length) return null;                       // Lockdown: nothing goes to the Hive
    const at = rows[0]?.created_at;
    return {
      thread,
      from: { ...from, ...(ex.from.mark ? { mark: ex.from.mark } : {}) },
      to: { ...to, ...(ex.to.mark ? { mark: ex.to.mark } : {}) },
      question,
      answer,
      at: at ? iso(at) : new Date().toISOString(),
    };
  } catch (err) {
    console.warn("[buzzy/agent-talk] an exchange was not kept:", err instanceof Error ? err.message : err);
    return null;
  }
}

interface LineRow {
  id: number | string;
  thread: string;
  kind: string;
  from_id: string;
  to_id: string;
  from_name: string;
  to_name: string;
  body: string;
  session_id?: string | null;
  created_at: Date | string;
}

/**
 * Pair a conversation's lines up into exchanges, oldest first: each question with the answer of
 * its thread. A question with no answer (none is ever written that way, but an old database may
 * hold one) and a note (the old Hive's "Bunnyzilla took on a job") are not exchanges and are left out.
 */
export function pairLines(rows: LineRow[]): AgentTalk[] {
  const asks = new Map<string, LineRow>();
  const out: Array<AgentTalk & { order: number }> = [];
  const sorted = [...rows].sort((a, b) => Number(a.id) - Number(b.id));
  for (const r of sorted) {
    if (r.kind === "ask") { if (!asks.has(r.thread)) asks.set(r.thread, r); continue; }
    if (r.kind !== "answer") continue;
    const q = asks.get(r.thread);
    if (!q) continue;
    asks.delete(r.thread);
    out.push({
      thread: r.thread,
      from: { id: q.from_id, name: q.from_name },
      to: { id: q.to_id, name: q.to_name },
      question: q.body,
      answer: r.body,
      at: iso(r.created_at),
      order: Number(r.id),
    });
  }
  return out.sort((a, b) => a.order - b.order).map(({ order: _order, ...t }) => t);
}

/**
 * The exchanges kept in one conversation, oldest first: the first TALK_READ_MAX of them, read from
 * the conversation's start, as the transcript reads its messages from the start (a reopened
 * conversation shows its first 50 messages, so the exchanges it needs are the early ones). Only
 * the person's own. [] when there are none, or when the database cannot say.
 */
export async function talksIn(sql: Sql, userId: string, sessionId: string): Promise<AgentTalk[]> {
  const sid = sessionOf(sessionId);
  if (!sid) return [];
  try {
    const rows = await sql<LineRow>`
      SELECT id, thread, kind, from_id, to_id, from_name, to_name, body, created_at
      FROM buzzy_hive_messages
      WHERE user_id = ${userId} AND session_id = ${sid} AND kind IN ('ask', 'answer')
      ORDER BY id ASC
      LIMIT ${TALK_READ_MAX * 2}
    `;
    return pairLines(rows);
  } catch (err) {
    console.warn("[buzzy/agent-talk] a conversation's exchanges could not be read:", err instanceof Error ? err.message : err);
    return [];
  }
}

const wholeNumber = (v: unknown): number | null => {
  const n = typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/**
 * The Hive's lines from every conversation of one person, oldest first: the newest ones, or the
 * ones after `after` (what an open window asks for every few seconds). Reading only: a line is
 * written by keepExchange and by nothing else, and no request can add one.
 */
export async function listHive(
  sql: Sql,
  userId: string,
  opts: { after?: unknown; limit?: unknown } = {},
): Promise<HiveLine[]> {
  const limit = Math.min(wholeNumber(opts.limit) || HIVE_LIST_DEFAULT, HIVE_LIST_MAX);
  const after = wholeNumber(opts.after);
  const rows = after !== null
    ? await sql<LineRow>`
        SELECT id, thread, kind, from_id, to_id, from_name, to_name, body, created_at
        FROM buzzy_hive_messages
        WHERE user_id = ${userId} AND id > ${after}
        ORDER BY id ASC
        LIMIT ${limit}
      `
    : await sql<LineRow>`
        SELECT id, thread, kind, from_id, to_id, from_name, to_name, body, created_at FROM (
          SELECT id, thread, kind, from_id, to_id, from_name, to_name, body, created_at
          FROM buzzy_hive_messages
          WHERE user_id = ${userId}
          ORDER BY id DESC
          LIMIT ${limit}
        ) latest
        ORDER BY id ASC
      `;
  return rows.map((r) => ({
    id: Number(r.id),
    thread: r.thread,
    kind: r.kind as HiveLine["kind"],
    fromId: r.from_id,
    toId: r.to_id,
    fromName: r.from_name,
    toName: r.to_name,
    body: r.body,
    at: iso(r.created_at),
  }));
}

const timeOf = (v: unknown): number => {
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? t : NaN;
};

/**
 * Put each exchange with the turn it happened in, for a conversation read back from the database
 * (oldest first, each message with its createdAt). A turn keeps the person's message first, then
 * the exchanges its bot had, then the reply, all on the database's clock. So an exchange belongs
 * to the last message of the person's kept at or before it (its turn), and is shown just before
 * that turn's reply: the first reply after that message, before the person's next one, kept at or
 * after the exchange. A turn whose reply was never kept (it failed after the bots talked) keeps
 * its exchanges with the person's message, shown after it, never with a later turn's reply.
 * An exchange from before the first message read, or with no time, is left out.
 *
 * Pure: it returns new message objects and never changes the ones it was given.
 */
export function attachTalks<M extends { role: string; createdAt?: unknown }>(
  messages: M[],
  talks: AgentTalk[],
): Array<M & { talks?: AgentTalk[] }> {
  const out: Array<M & { talks?: AgentTalk[] }> = messages.map((m) => ({ ...m }));
  if (!talks.length || !out.length) return out;
  const add = (i: number, t: AgentTalk) => { const m = out[i]!; m.talks = [...(m.talks ?? []), t]; };
  const times = out.map((m) => timeOf(m.createdAt));
  for (const t of talks) {
    const at = timeOf(t.at);
    if (!Number.isFinite(at)) continue;
    // The turn: the person's last message kept at or before the exchange.
    let asked = -1;
    for (let i = 0; i < out.length; i++) {
      if (out[i]!.role === "user" && Number.isFinite(times[i]!) && times[i]! <= at) asked = i;
    }
    if (asked < 0) continue;
    // Its reply: the first one after it, before the person's next message, kept at or after the exchange.
    let reply = -1;
    for (let i = asked + 1; i < out.length; i++) {
      const m = out[i]!;
      if (m.role === "user") break;
      if (m.role === "assistant" && Number.isFinite(times[i]!) && times[i]! >= at) { reply = i; break; }
    }
    add(reply >= 0 ? reply : asked, t);
  }
  return out;
}

/**
 * Who spoke to whom in each of these conversations, for the lists that show them: for every
 * conversation that has an exchange, the bots in it, in the order they first spoke (the first
 * asker first). The names are the newest ones kept. Conversations with no exchange are not in the
 * map. Only the person's own; an empty map when the database cannot say.
 */
export async function talkersIn(sql: Sql, userId: string, sessionIds: string[]): Promise<Map<string, TalkParty[]>> {
  const ids = [...new Set(sessionIds.map(sessionOf).filter((s): s is string => Boolean(s)))].slice(0, TALKERS_SESSIONS_MAX);
  const out = new Map<string, TalkParty[]>();
  if (!ids.length) return out;
  try {
    // Only questions that were answered: an exchange is a question and its answer (talksIn reads
    // the same pairs), so a list never shows faces for a conversation that shows no exchange.
    const rows = await sql.query<{ session_id: string; from_id: string; from_name: string; to_id: string; to_name: string }>(
      `SELECT h.session_id, h.from_id, h.from_name, h.to_id, h.to_name FROM buzzy_hive_messages h
        WHERE h.user_id = $1 AND h.kind = 'ask' AND h.session_id IN (SELECT jsonb_array_elements_text($2::jsonb))
          AND EXISTS (SELECT 1 FROM buzzy_hive_messages a
                      WHERE a.user_id = h.user_id AND a.session_id = h.session_id AND a.thread = h.thread AND a.kind = 'answer')
        ORDER BY h.id ASC`,
      [userId, JSON.stringify(ids)],
    );
    for (const r of rows) {
      const list = out.get(r.session_id) ?? [];
      for (const p of [{ id: r.from_id, name: r.from_name }, { id: r.to_id, name: r.to_name }]) {
        const had = list.find((x) => x.id === p.id);
        if (had) had.name = p.name || had.name;
        else list.push(p);
      }
      out.set(r.session_id, list);
    }
  } catch (err) {
    console.warn("[buzzy/agent-talk] who spoke where could not be read:", err instanceof Error ? err.message : err);
  }
  return out;
}

/**
 * The same, with the conversation's own bot first: the one the conversation belongs to (an agent,
 * or BeeZilla for her own), then whoever else spoke in it. A conversation where no bot asked
 * another has no list (undefined): its list row shows the one face it always did.
 */
export function facesFor(owner: TalkParty, talkers: TalkParty[] | undefined): TalkParty[] | undefined {
  if (!talkers || !talkers.length) return undefined;
  const rest = talkers.filter((p) => p.id !== owner.id);
  if (!rest.length) return undefined;
  const own = talkers.find((p) => p.id === owner.id);
  return [{ id: owner.id, name: own?.name || owner.name }, ...rest];
}

// ── Which turns may ask ─────────────────────────────────────────────────────
//
// The two tools are never in the always-on list. A tool list that is not empty makes a turn
// buffered instead of streamed (server.ts), which is the price of a bot that can ask another,
// and it is a price only a turn that can use the tool should pay. So a turn is offered a tool
// to ask with only where it makes sense, and the answer is worked out here, once, before the
// prompt is written (the prompt mentions a tool only when the tool is really there, so the two
// can never disagree).

/** Which of the two tools a turn is offered. */
export interface TalkOffer {
  askBzilla: boolean;
  askAgent: boolean;
}

/**
 * Words that carry no job. A message and a job that only share these have nothing in common
 * ("I need help with that" is not about "helping with calendars"). Only words of four letters
 * or more are written down: shorter ones are never compared at all.
 */
const STOP = new Set(
  (
    "about above after again agent agents also always another anyone anything around asked asking asks assistant because been " +
    "before beezilla being below between both cannot care check checked checks could does doing done dont down during each " +
    "either else enough even ever every everyone everything find finds from further gets getting give goes going gonna good " +
    "great handling have having help helped helping helps here hers however into just keep keeping kind know like look " +
    "looking looks made make makes making managing many might more most much must myself need needs never next nice nothing " +
    "often okay once only onto other ours over please really right said same shall should show shows since some someone " +
    "something still stuff such sure take taking tell than thank thanks that their theirs them then there these they thing " +
    "things think this those though through today told tomorrow toward under until upon very want wants well were what " +
    "whatever when where whether which while whom whose will with within without work worked working works would yeah your " +
    "yours yourself zilla"
  ).split(/\s+/),
);

/** "calendars" and "calendar", "taxes" and "tax", "trips" and "trip" are one word; "business" stays as it is. */
function fold(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (/(?:ss|us|is)$/.test(w)) return w;
  if (w.length > 4 && /(?:ches|shes|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s")) return w.slice(0, -1);
  return w;
}

/** The words of a text that could name a job: four letters or more, not a stop word, plurals folded. */
function jobWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/\p{L}[\p{L}'’]*/gu)) {
    const w = m[0].replace(/['’]s?$/, "");
    if (w.length >= 4 && !STOP.has(w)) out.add(fold(w));
  }
  return out;
}

/** The short words that are never a job and never a name worth matching: "to", "my", "the", "can". */
const SHORT_COMMON = new Set(
  (
    "am an as at be by do go he hi if in is it me my no of oh ok on or so to up us we " +
    "all and any are but can did for get got had has her him his how its let may new nor not now off one our out own " +
    "say see she the too use was who why yes yet you"
  ).split(/\s+/),
);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What a person might call an agent: its name, and the name without its "zilla" ("Blue
 * Frogzilla" is also "Blue Frog"). A one-letter name, or one that is only a common word, is
 * left out: it would be "named" by almost every message there is.
 */
function aliasesOf(name: string): string[] {
  const full = name.replace(/\s+/g, " ").trim();
  const short = full.replace(/zilla(?=\s|$)/i, "").replace(/\s+/g, " ").trim();
  return [...new Set([full, short])].filter((a) => {
    const w = a.toLowerCase();
    return a.length >= 2 && !STOP.has(w) && !SHORT_COMMON.has(w);
  });
}

/** Does the message say this agent's name, as a whole word (any case, any alphabet)? */
function namedIn(message: string, name: string): boolean {
  return aliasesOf(name).some((alias) =>
    new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(alias)}(?![\\p{L}\\p{N}_])`, "iu").test(message),
  );
}

/** Is the message about this agent: does it say its name, or share a word with its job? */
function about(text: string, said: Set<string>, a: ReadyAgent): boolean {
  return namedIn(text, a.name) || [...jobWords(a.role)].some((w) => said.has(w));
}

/**
 * Which tool to ask with, if any, a turn is offered:
 *
 *   - ask_bzilla, in a turn spoken by one of the person's agents that has a job: it is how such an
 *     agent gets something outside its job. An agent with no job yet has nothing to ask for (it is
 *     asking the person what its job is).
 *   - ask_agent, when the person has other agents with a job AND the message is about one of them:
 *     it names one (a whole word, any case; the name without "zilla" counts too) or shares a
 *     significant word with its job (four letters or more, not a stop word, plural and singular
 *     the same). In BeeZilla's own turn the other agents are all of them. An agent's turn is offered
 *     it only while AGENT_TALK.onlyThroughBeezilla is false; then they are every agent but itself,
 *     and only an agent that has a job may ask. While it is true the agent is told to ask BeeZilla
 *     about them instead (aboutAgents, agents.ts askThroughBeezillaBlock). A plain turn is offered
 *     neither and is exactly what it was before.
 *   - neither, on a spoken turn that will run on the voice lane: that lane has no tools at all,
 *     and forcing it onto the text lane for a possible question would slow every spoken
 *     conversation with an agent to the speed of a tool turn.
 *
 * `ready` is every agent of the person that has a job (ids, names and jobs are all that is read).
 */
export function talkOffer(input: {
  agent?: Pick<AgentTurn, "id" | "name" | "role"> | null;
  ready: ReadyAgent[];
  message: string;
  spoken?: boolean;
  /** The turn is in Lockdown: no bot asks another. */
  lockdown?: boolean;
}): TalkOffer {
  const none: TalkOffer = { askBzilla: false, askAgent: false };
  if (input.spoken || input.lockdown) return none;
  const speaker = input.agent ?? null;
  if (speaker && !speaker.role) return none;
  const mayAskAgents = !speaker || !AGENT_TALK.onlyThroughBeezilla;
  return { askBzilla: Boolean(speaker), askAgent: mayAskAgents && aboutAgents(input).length > 0 };
}

/** The person's agents the message is about, never the one speaking: it names them, or shares a word with their job. */
export function aboutAgents(input: {
  agent?: Pick<AgentTurn, "id" | "name"> | null;
  ready: ReadyAgent[];
  message: string;
}): ReadyAgent[] {
  const speaker = input.agent ?? null;
  const text = String(input.message ?? "").replace(/\s+/g, " ");
  const said = jobWords(text);
  return (input.ready ?? []).filter((a) => a && a.name && a.role && !(speaker && isSelf(a, speaker)) && about(text, said, a));
}

/** Is this one of the person's agents the speaker itself? By id when both have one, else by name. */
function isSelf(a: ReadyAgent, speaker: Pick<AgentTurn, "id" | "name">): boolean {
  if (a.id && speaker.id) return a.id === speaker.id;
  return a.name.trim().toLowerCase() === String(speaker.name ?? "").trim().toLowerCase();
}

/**
 * Every agent of the person that has a job, by id, name and job, for matching a message against:
 * the list BeeZilla is shown stops at ROSTER_LINES, and a person may name the thirtieth.
 * [] when it cannot be read, which leaves the caller with the shorter list it already had.
 */
export async function readyNames(sql: Sql, userId: string): Promise<ReadyAgent[]> {
  try {
    return await sql<ReadyAgent>`
      SELECT id, name, role FROM buzzy_agents
      WHERE user_id = ${userId} AND role <> ''
      ORDER BY pos ASC, created_at ASC, id ASC
      LIMIT ${AGENTS_MAX}
    `;
  } catch {
    return [];
  }
}

// ── The tools ───────────────────────────────────────────────────────────────

export const ASK_BZILLA_TOOL = {
  type: "function",
  function: {
    name: "ask_bzilla",
    description:
      "Ask BeeZilla, the person's executive assistant who looks after all their agents and can see across them, for something " +
      "outside your job. She answers in a few sentences. Use it instead of guessing about another area.",
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "What you need from her, in a sentence or two, with what she needs to know to answer it.",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
  },
} as const;

export const ASK_AGENT_TOOL = {
  type: "function",
  function: {
    name: "ask_agent",
    description:
      "Ask another of the person's agents (by name) something that is its job, then tell the person what it said and who said it.",
    parameters: {
      type: "object",
      properties: {
        agent: {
          type: "string",
          description: "The agent's name, as it is in the list of the person's agents.",
        },
        question: {
          type: "string",
          description: "What you want to know from it, in a sentence or two, with what it needs to know to answer.",
        },
      },
      required: ["agent", "question"],
      additionalProperties: false,
    },
  },
} as const;

// ── The two ways one bot asks another ───────────────────────────────────────

/** What an exchange comes back with: the answer, or, in plain words, why there is none. */
export type Delegation =
  | {
      ok: true;
      text: string;
      /** The agent that answered (askAgent). */
      agentName?: string;
      /** The exchange as its conversation shows it, once kept; null when there was no conversation to keep it in. */
      talk: AgentTalk | null;
    }
  | { ok: false; code: string; message: string };

const refused = (code: string, message: string): Delegation => ({ ok: false, code, message });

const lockedOut = (): Delegation =>
  refused(
    "lockdown",
    "Lockdown is on, so the person's agents and BeeZilla do not ask each other and nothing goes to the Hive. " +
      "Nobody has been asked. The privacy control on the Talk bar switches it back.",
  );

/** `names`, at most `max` of them, and "and 3 more" for the rest. */
function nameList(names: string[], max: number): string {
  const shown = names.slice(0, max).join(", ");
  return names.length > max ? `${shown}, and ${names.length - max} more` : shown;
}

/** A text as a sentence that can be followed by another: with an end mark, which it is given if it has none. */
export const sentence = (q: string): string => (/[.?!…)"'”]$/.test(q) ? q : `${q}.`);

/**
 * BeeZilla's own persona, the one she speaks in conversation: ONE_PERSONA in oneMode.ts (there is
 * one mode and one persona). Fetched when an exchange runs, so nothing is imported in a cycle at
 * load time.
 */
async function chatPersona(): Promise<string> {
  const { ONE_PERSONA } = await import("./oneMode");
  return ONE_PERSONA;
}

/**
 * ONE completion with no tools: a system prompt and a message, answered in a few sentences.
 * The person's own key applies when the turn runs on it (llm.ts keeps it per request), and
 * `model` is the one the turn was routed to, so a person who chose a local or a cheaper model
 * is not quietly sent to another. Gives up after `deadlineMs` (a late answer is dropped, not
 * kept as an exchange). Completed calls are metered even if their answer arrived late
 * or the parent turn later fails. The text, or null for any failure: the model erred,
 * the request failed, it was too slow, or it said nothing.
 */
async function converse(
  userId: string,
  code: "ask_bzilla" | "ask_agent",
  system: string,
  user: string,
  opts: { model?: string; deadlineMs?: number },
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Reading agent/brain helpers must not bootstrap the database. Load the
    // ledger only when a delegation actually runs, still before provider spend.
    const { recordUsage, reserveInference } = await import("./entitlements");
    // Nested completions share the parent's daily ledger; reserve before spend.
    const reservation = await reserveInference({ userId });
    if (!reservation.ok) return null;
    const answered = chatCompletionFull(
      [{ role: "system", content: system }, { role: "user", content: user }],
      { model: opts.model, maxTokens: TALK_MAX_TOKENS },
    ).then(async (done) => {
      const costUsd = await costOf(done.model, done.usage?.promptTokens, done.usage?.completionTokens).catch(() => null);
      await recordUsage({
        userId, scope: "inference", units: 1, ms: done.latencyMs, status: "ok",
        code, model: done.model, usage: done.usage, costUsd,
        reservationId: reservation.reservationId,
      });
      return done;
    }, async (err: unknown) => {
      await recordUsage({
        userId, scope: "inference", units: 0, ms: 0, status: "failed", code,
        model: opts.model, reservationId: reservation.reservationId,
      });
      throw err;
    });
    const tooSlow = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no answer in time")), opts.deadlineMs ?? TALK_DEADLINE_MS);
    });
    const done = await Promise.race([answered, tooSlow]);
    return cleanBody(done.content, TALK_BODY_MAX) || null;
  } catch (err) {
    console.warn("[buzzy/agent-talk] a nested answer failed:", err instanceof Error ? err.message : err);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Tell the turn what is happening (the page shows it live); a listener that throws changes nothing. */
function tell(onTalk: ((e: TalkEvent) => void) | undefined, e: TalkEvent): void {
  if (!onTalk) return;
  try { onTalk(e); } catch { /* the page missing a line never stops the exchange */ }
}

/**
 * One of the person's agents asks BeeZilla for something. Her prompt is her own conversational
 * persona and the roster of the person's agents and colonies (the same text she is given in
 * her own conversation, with its caution that she cannot hand anything over, because here
 * she has no tools), and the question is put to her as the agent's. She answers as the
 * person's executive assistant, in a few sentences, from what she knows about their agents
 * and about this exchange.
 *
 * Once the answer is in, the exchange is kept in the conversation it was asked in (keepExchange).
 * A model that fails keeps nothing.
 */
export async function askBzilla(
  sql: Sql,
  userId: string,
  args: {
    agent: Pick<AgentTurn, "id" | "name" | "role"> & { face?: string | null; creature?: string | null };
    question: string;
    sessionId?: string | null;
    model?: string;
    deadlineMs?: number;
    onTalk?: (e: TalkEvent) => void;
  },
): Promise<Delegation> {
  const question = cleanBody(args.question, TALK_QUESTION_MAX);
  if (!question) return refused("no_question", "There was no question to pass on. Say what you need from BeeZilla, in a sentence or two.");
  if (await hiveLocked(sql, userId)) return lockedOut();
  const asker = partyOf(args.agent);
  const job = oneLine(args.agent.role, ROLE_MAX);

  let ready: ReadyAgent[] = [];
  try { ready = await readyAgents(sql, userId); } catch { ready = []; }
  const parts = agentPromptParts(null, await chatPersona(), ready);
  const who = job ? `${asker.name} (who helps with ${job})` : asker.name;

  const thread = newThread();
  tell(args.onTalk, { state: "asking", thread, from: asker, to: BEEZILLA, question });
  const text = await converse(
    userId, "ask_bzilla",
    parts.persona + parts.section,
    `${who} asks you: ${sentence(question)} Answer it as the person's executive assistant, in a few sentences, only from what you ` +
      `know about their agents and this conversation; never claim you did something you did not.`,
    args,
  );
  if (!text) {
    tell(args.onTalk, { state: "failed", thread, from: asker, to: BEEZILLA, question });
    return refused(
      "ask_failed",
      "BeeZilla could not be reached just now, so there is no answer to pass on. Tell the person you could not ask her, and do not guess what she would say.",
    );
  }
  if (await hiveLocked(sql, userId)) {                   // switched on while she was answering
    tell(args.onTalk, { state: "failed", thread, from: asker, to: BEEZILLA, question });
    return lockedOut();
  }
  const talk = await keepExchange(sql, userId, { thread, from: asker, to: BEEZILLA, question, answer: text, sessionId: args.sessionId });
  tell(args.onTalk, { state: "answered", thread, from: asker, to: BEEZILLA, question, answer: text });
  return { ok: true, text, talk };
}

interface ReadyRow {
  id: string;
  name: string;
  role: string;
  instructions: string;
  face: string;
  creature: string;
}

/**
 * Which of the person's agents that have a job `ref` means: the one whose name is exactly it
 * (any case); else the one whose name starts with it; else the one whose name contains it.
 * Each step is taken only when the one before found nobody, and a step that finds more than one
 * is ambiguous (the refusal names the choices, with what each helps with, so two agents of one
 * name can still be told apart). Nobody found is a refusal that lists the agents that do have a
 * job. An agent with no job yet is not there to be found, and neither is anyone else's, nor the
 * agent that is asking (`exceptId`): a bot does not ask itself.
 */
async function findReadyAgent(
  sql: Sql,
  userId: string,
  ref: unknown,
  exceptId?: string | null,
): Promise<{ ok: true; agent: AgentTurn & { creature: string } } | { ok: false; code: string; message: string }> {
  const wanted = oneLine(ref, NAME_MAX * 2);
  const all = await sql<ReadyRow>`
    SELECT id, name, role, instructions, face, creature FROM buzzy_agents
    WHERE user_id = ${userId} AND role <> ''
    ORDER BY pos ASC, created_at ASC, id ASC
    LIMIT ${AGENTS_MAX}
  `;
  const self = exceptId ? all.find((r) => r.id === exceptId) : undefined;
  const rows = self ? all.filter((r) => r.id !== self.id) : all;
  if (!rows.length) {
    return {
      ok: false,
      code: "no_agents",
      message: self
        ? "The person has no other agents with a job yet, so there is no one else to ask. Tell them that, and do not pretend anyone answered."
        : "The person has no agents with a job yet, so there is no one to ask. An agent needs a job first: they open it in the " +
          "sidebar and tell it what it helps with. Tell them that, and do not pretend anyone answered.",
    };
  }
  const names = rows.map((r) => r.name);
  if (!wanted) {
    return { ok: false, code: "not_found", message: `Say which agent to ask. The agents that have a job are: ${nameList(names, 20)}.` };
  }
  const low = wanted.toLowerCase();
  if (self && self.name.trim().toLowerCase() === low && !rows.some((r) => r.name.trim().toLowerCase() === low)) {
    return {
      ok: false,
      code: "self",
      message: `"${wanted}" is you: answer that yourself. The other agents you can ask are: ${nameList(names, 20)}.`,
    };
  }
  for (const group of [
    rows.filter((r) => r.name.trim().toLowerCase() === low),
    rows.filter((r) => r.name.toLowerCase().startsWith(low)),
    rows.filter((r) => r.name.toLowerCase().includes(low)),
  ]) {
    if (group.length === 1) {
      const r = group[0]!;
      return { ok: true, agent: { id: r.id, name: r.name, role: r.role, instructions: r.instructions ?? "", face: r.face ?? "", creature: r.creature ?? "" } };
    }
    if (group.length > 1) {
      return {
        ok: false,
        code: "ambiguous",
        message:
          `More than one of the person's agents fits "${wanted}": ${nameList(group.map((r) => `${r.name} (helps with ${r.role})`), 8)}. ` +
          `Ask again with the full name of one of them, or ask the person which they mean. Nobody has been asked.`,
      };
    }
  }
  return {
    ok: false,
    code: "not_found",
    message:
      `None of the person's agents is called "${wanted}". The agents that have a job are: ${nameList(names, 20)}. ` +
      `Ask again with one of those names, or tell the person you could not find it. Nobody has been asked.`,
  };
}

/**
 * BeeZilla asks one of the person's agents something that is its job. An agent asking (`asker`) is
 * refused, and pointed to BeeZilla, while AGENT_TALK.onlyThroughBeezilla is true. `agentRef` is whatever the asker called it (findReadyAgent says how it is
 * matched; an agent never finds itself). The agent answers from its own prompt, the same persona
 * and job it speaks with in its own conversations, put the question by the asker, in a few
 * sentences. It has no tools here, and it does not see its own conversations: what it can answer
 * from is its job, what the person said to set it up, and what it was asked.
 *
 * Once the answer is in, the exchange is kept in the conversation it was asked in. An agent that
 * cannot be found, or is not clear, is refused in plain words and nothing is kept (nobody was asked).
 */
export async function askAgent(
  sql: Sql,
  userId: string,
  args: {
    agentRef: string;
    question: string;
    /** The agent asking; null or absent: BeeZilla. */
    asker?: (Pick<AgentTurn, "id" | "name" | "role"> & { face?: string | null; creature?: string | null }) | null;
    sessionId?: string | null;
    model?: string;
    deadlineMs?: number;
    onTalk?: (e: TalkEvent) => void;
  },
): Promise<Delegation> {
  const question = cleanBody(args.question, TALK_QUESTION_MAX);
  if (!question) return refused("no_question", "There was no question to ask. Say what you want to know from the agent, in a sentence or two.");
  if (await hiveLocked(sql, userId)) return lockedOut();
  const asking = args.asker ?? null;
  if (asking && AGENT_TALK.onlyThroughBeezilla) {
    return refused(
      "through_beezilla",
      "The person's agents ask each other only through BeeZilla. Nobody has been asked. Ask BeeZilla instead: call ask_bzilla " +
        "with your question and the name of the agent it is about.",
    );
  }
  const found = await findReadyAgent(sql, userId, args.agentRef, asking?.id ?? null);
  if (!found.ok) return refused(found.code, found.message);
  const agent = found.agent;
  const replier = partyOf(agent);
  const from = asking ? partyOf(asking) : BEEZILLA;
  const job = asking ? oneLine(asking.role, ROLE_MAX) : "";
  const who = asking
    ? `${from.name}${job ? ` (who helps with ${job})` : ""}, another of the person's agents,`
    : "BeeZilla (the person's executive assistant)";

  const system = personaFor(agent, await chatPersona()) + agentIdentityBlock(agent);
  const thread = newThread();
  tell(args.onTalk, { state: "asking", thread, from, to: replier, question });
  const text = await converse(
    userId, "ask_agent",
    system,
    `${who} asks you: ${sentence(question)} Answer in a few sentences, as the agent you are, ` +
      `only from what you know about your job; never claim you did something you did not.`,
    args,
  );
  if (!text) {
    tell(args.onTalk, { state: "failed", thread, from, to: replier, question });
    return refused(
      "ask_failed",
      `${agent.name} could not be reached just now, so there is no answer to pass on. Tell the person you could not ask it, and do not guess what it would say.`,
    );
  }
  if (await hiveLocked(sql, userId)) {                   // switched on while it was answering
    tell(args.onTalk, { state: "failed", thread, from, to: replier, question });
    return lockedOut();
  }
  const talk = await keepExchange(sql, userId, { thread, from, to: replier, question, answer: text, sessionId: args.sessionId });
  tell(args.onTalk, { state: "answered", thread, from, to: replier, question, answer: text });
  return { ok: true, text, agentName: agent.name, talk };
}

/** "🐰 Bunnyzilla asked 🐝 BeeZilla": who asked whom, with their faces, for a card on the Idea Board. */
export function talkTitle(from: TalkParty, to: TalkParty): string {
  const one = (p: TalkParty) => (p.mark ? `${p.mark} ${p.name}` : p.name);
  return `${one(from)} asked ${one(to)}`;
}
