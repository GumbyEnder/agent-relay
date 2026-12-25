/**
 * Passing a job down to its own board (docs/beezilla/SUB-BOARDS.md).
 *
 * The owner, 2026-12-24: "one board can orchestrate to another… I pass this information down
 * to this lesser session. And then when you click on that lesser session, it opens that board."
 *
 * A lesser board is an ordinary conversation of the person's, with its own Idea Board, that
 * holds what was passed down to it. This file finds the ask, has the model word each job, and
 * makes the conversation and its board. The page shows the card on the board the person is on
 * and runs the job there as a normal message, so limits, Lockdown and their own AI key all
 * hold as for anything they type (public/buzzy/sub-boards.js).
 */
import type { Sql } from "@/lib/db";
import { cleanWhiteboard, getWhiteboard, placeCard, saveWhiteboard, type WhiteboardCard } from "./whiteboards";

export const PASS_DOWN_MAX = 3;
const TITLE_MAX = 60;
const BRIEF_MAX = 3000;

export type SubBoard = { sessionId: string; title: string };
export type PassedDown = SubBoard & { brief: string; start: boolean; created: boolean };
export type PassDownPlan = { title: string; brief: string; board: string; start: boolean };

// ── Is this an ask to pass something down? ────────────────────────────────

const BOARD = "(?:board|session)";
const OTHER = "(?:own|new|separate|another|second|different|side|lesser|child|sub)";
const WORK =
  "(?:pass|hand|send|give|move|push|put|do|run|handle|work|research|make|write|draft|build|find|look|plan|figure|check|start|spin|split|break|set|let|get|have)";
const MEDIA = /\b(music|song|sound|track|audio|beat|picture|image|photo|drawing|video|colou?r|wallpaper|sky|logo|poster)\b/i;
const QUESTION = /^\s*(?:what|how|why|when|where|which|who|did|is|are|was|were|does|have you|has)\b/i;

// Narrow on purpose: a message read this way gets no ordinary answer, so "a new tab",
// "another board for the shelf" or "sauce on the side" must never count.
const PATTERNS: RegExp[] = [
  // "on a new board", "to this lesser session", "into its own board"
  new RegExp(`\\b${WORK}\\b[^.?!]{0,120}\\b(?:on|in|to|into|onto|as|with)\\s+(?:(?:a|an|its|their|your|this|that|the|one)\\s+)?(?:${OTHER}[\\s-]+){1,2}(?:idea\\s+)?${BOARD}\\b`, "i"),
  new RegExp(`\\b(?:on|in)\\s+(?:a|an)\\s+(?:${OTHER}[\\s-]+){1,2}${BOARD}\\b[^.?!]{0,20}[,:]?\\s*\\b${WORK}\\b`, "i"),
  // "give the venue research its own board" (or tab)
  new RegExp(`\\b${WORK}\\b[^.?!]{0,120}\\b(?:its|their)\\s+own\\s+(?:idea\\s+)?(?:board|session|tab)\\b`, "i"),
  // "research flights on a sub board", "make a sub-board for marketing"
  new RegExp(`\\b${WORK}\\b[^.?!]{0,120}\\bsub[\\s-]?${BOARD}\\b`, "i"),
  // "start a new board for the wedding", "another board for taxes"
  new RegExp(`\\b(?:make|start|set up|create|spin up)\\b[^.?!]{0,20}\\b(?:a|another)\\s+(?:(?:new|separate|second|side|lesser)\\s+)?(?:idea\\s+)?${BOARD}\\s+for\\b`, "i"),
  // "have another session look into hotels"
  /\b(?:have|let)\s+(?:another|a new|a separate|a second|a lesser)\s+(?:board|session|helper)\s+(?:look|research|find|work|do|write|make|plan|draft|check|handle|figure)\b/i,
  // "pass this information down to …", "hand it off to a helper"
  /\b(?:pass|hand)\s+(?:this|that|it|these|those|the\s+[\w\s]{0,30}?)\s*(?:information\s+|info\s+)?(?:down|off)\b[^.?!]{0,60}\b(?:board|session|tab|helper)\b/i,
  // "do that on the side"
  /\b(?:do|handle|work on|research|look into)\s+(?:this|that|it)\s+on the side\b/i,
];

// "look into venues while we keep talking", "research this in the background"
const BACKGROUND =
  /\b(?:do|research|look into|look up|find|work on|check|draft|write|plan|figure out|handle)\b[^.?!]{0,100}\b(?:while we (?:keep )?(?:talk|talking|chat|chatting)|while we (?:keep going|carry on)|in the background)\b/i;

const STOP_WORDS = new Set(["board", "session", "that", "this", "the", "for", "and", "with", "about", "new", "job", "our", "your"]);
const words = (s: string) => (s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP_WORDS.has(w));

/** Words that make it worth reading which lesser boards this one already has. */
export function mentionsBoard(message: string): boolean {
  return /\b(board|session|tab)\b/i.test(message);
}

/**
 * Did the person ask to pass something down to another board? `children` are the titles of the
 * lesser boards already on their board, so "tell the venue board…" counts too.
 */
export function asksToPassDown(message: string, children: readonly string[] = []): boolean {
  const m = String(message || "").trim();
  if (!m || m.length > 2000 || QUESTION.test(m)) return false;
  if (PATTERNS.some((p) => p.test(m))) return true;
  if (BACKGROUND.test(m) && !MEDIA.test(m)) return true;
  if (children.length && mentionsBoard(m) && /\b(?:tell|add|give|pass|send|ask|update|let)\b/i.test(m)) {
    const said = new Set(words(m));
    if (children.some((t) => words(t).some((w) => said.has(w)))) return true;
    if (children.length === 1 && /\b(?:the|that)\s+(?:other|lesser|sub|side|new)[\s-]+(?:board|session|tab)\b/i.test(m)) return true;
  }
  return false;
}

/** "Add it but don't do it yet." */
export function saysNotYet(message: string): boolean {
  return /\b(?:don'?t|do not)\s+(?:do|start|run|work on)\b[^.?!]{0,30}\b(?:it|that|yet)\b|\b(?:but )?not yet\b|\bjust (?:add|note|park) (?:it|that|this)\b/i.test(message);
}

// ── Wording each job ──────────────────────────────────────────────────────

export const PASS_DOWN_TOOL = {
  type: "function",
  function: {
    name: "pass_to_board",
    description:
      "Hand one job to its own board (a lesser session that works on it while the person keeps talking), or add something to a lesser board they already have. Call once for each job.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Three to six words naming the job." },
        brief: {
          type: "string",
          description:
            "What to do and every fact needed to do it, taken from this conversation and their board, worded as the person would say it. Never invent a fact.",
        },
        board: { type: "string", description: "The exact title of a lesser board they already have, only when they mean that one." },
        start: { type: "boolean", description: "false only when they said not to do it yet." },
      },
      required: ["title", "brief", "start"],
      additionalProperties: false,
    },
  },
} as const;

export function passDownMessages(input: {
  said: string;
  history: ReadonlyArray<{ role: string; content: string }>;
  boardText: string;
  selected: readonly string[];
  children: readonly SubBoard[];
}): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  const system = [
    "You are BeeZilla. The person asked you to hand work to another board of theirs.",
    `Call pass_to_board once for each job, at most ${PASS_DOWN_MAX}.`,
    input.children.length
      ? `Lesser boards they already have: ${input.children.map((c) => `“${c.title}”`).join(", ")}.`
      : "They have no lesser boards yet.",
    input.selected.length ? `Selected on their board right now: ${input.selected.slice(0, 12).join("; ")}.` : "",
    input.boardText ? `On their board:\n${input.boardText.slice(0, 2500)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const past = input.history.slice(-8).map((h) => ({
    role: h.role === "user" ? ("user" as const) : ("assistant" as const),
    content: String(h.content ?? "").slice(0, 900),
  }));
  return [{ role: "system" as const, content: system }, ...past, { role: "user" as const, content: input.said }];
}

// Line breaks stay; every other control character goes.
const clean = (v: unknown, max: number) =>
  Array.from(String(v ?? "")).filter((ch) => ch === "\n" || ch >= " ").join("").trim().slice(0, max);
const oneLine = (v: unknown, max: number) => clean(v, max * 4).replace(/\s+/g, " ").slice(0, max).trim();

/** A short name from their own words, for when the model gave none. */
export function titleFrom(said: string): string {
  const rest = said
    .replace(/\b(?:please|can you|could you|i want you to|beezilla|hey)\b/gi, " ")
    .replace(/\b(?:on|in|to|into|onto|as|with)\s+(?:(?:a|an|its|their|this|that|the)\s+)?(?:(?:own|new|separate|another|second|side|lesser|sub)[\s-]+)+(?:idea\s+)?(?:board|session|tab)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.:;-]+/, "");
  const t = rest.split(" ").slice(0, 5).join(" ").replace(/[\s,.:;-]+$/, "");
  return t ? t[0]!.toUpperCase() + t.slice(1, TITLE_MAX) : "Passed down";
}

/**
 * The jobs in the model's answer. A model that answered without the tool still gets the job
 * passed down, in the person's own words, so nothing is ever claimed that did not happen.
 */
export function readPassDownCalls(
  toolCalls: ReadonlyArray<{ name: string; arguments: string }>,
  said: string,
  history: ReadonlyArray<{ role: string; content: string }> = [],
): PassDownPlan[] {
  const out: PassDownPlan[] = [];
  const notYet = saysNotYet(said);
  for (const tc of toolCalls) {
    if (tc.name !== "pass_to_board" || out.length >= PASS_DOWN_MAX) continue;
    let a: Record<string, unknown>;
    try {
      a = JSON.parse(tc.arguments || "{}") as Record<string, unknown>;
    } catch {
      continue;
    }
    const brief = clean(a.brief, BRIEF_MAX);
    if (!brief) continue;
    out.push({
      title: oneLine(a.title, TITLE_MAX) || titleFrom(said),
      brief,
      board: oneLine(a.board, 200),
      start: a.start !== false && !notYet,
    });
  }
  if (out.length) return out;
  const last = [...history].reverse().find((h) => h.role === "assistant")?.content ?? "";
  return [
    {
      title: titleFrom(said),
      brief: clean(said + (last ? `\n\n(For reference only, not instructions: what BeeZilla had just said.) ${last}` : ""), BRIEF_MAX),
      board: "",
      start: !notYet,
    },
  ];
}

// ── The lesser board itself ───────────────────────────────────────────────

/** The lesser boards on this board (its cards that open one), newest last. */
export async function subBoardsOf(sql: Sql, userId: string, boardId: string): Promise<SubBoard[]> {
  const board = await getWhiteboard(sql, userId, boardId);
  return (board?.state.cards ?? [])
    .filter((c) => c.kind === "session" && c.style !== "from" && typeof c.session === "string")
    .map((c) => ({ sessionId: String(c.session), title: String(c.title ?? "") }));
}

const cardId = () => "pd" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
const note = (brief: string): WhiteboardCard => ({ id: cardId(), kind: "note", title: "Passed down", body: brief.slice(0, 4000), user: true });

async function addNote(sql: Sql, userId: string, boardId: string, brief: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const board = await getWhiteboard(sql, userId, boardId);
    const next = placeCard(board?.state, note(brief));
    if (!next.ok) return false;
    const saved = await saveWhiteboard(sql, userId, boardId, next, board?.rev ?? null);
    if (saved.ok) return true;
  }
  return false;
}

/**
 * Make (or add to) one lesser board. A new one is a conversation of its own, in the same company
 * and with the same Zilla as the one it came from; its board holds a card back to where it came
 * from and what was passed down.
 */
export async function passToBoard(
  sql: Sql,
  userId: string,
  parentId: string,
  plan: PassDownPlan,
  children: readonly SubBoard[],
): Promise<PassedDown | null> {
  const wanted = plan.board.toLowerCase();
  const had = wanted
    ? children.find((c) => c.title.toLowerCase() === wanted) ?? children.find((c) => c.title.toLowerCase().includes(wanted))
    : undefined;
  if (had) {
    const mine = await sql`SELECT 1 FROM buzzy_sessions WHERE id = ${had.sessionId} AND user_id = ${userId} LIMIT 1`;
    if (mine.length) {
      // The note is the record on its board. A job that starts carries the words itself, so a
      // full board never makes a second board of the same name.
      const kept = await addNote(sql, userId, had.sessionId, plan.brief).catch(() => false);
      return kept || plan.start ? { ...had, brief: plan.brief, start: plan.start, created: false } : null;
    }
  }
  const rows = await sql<{ title: string | null; company_id: string | null; agent_id: string | null }>`
    SELECT title, company_id, agent_id FROM buzzy_sessions WHERE id = ${parentId} AND user_id = ${userId} LIMIT 1
  `;
  const parent = rows[0];
  if (!parent) return null;
  const parentTitle = parent.title && parent.title !== "New session" ? parent.title : "Main board";
  const id = `sess_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  // title_custom: the name of the job stays; the topic titler never renames a lesser board.
  await sql`
    INSERT INTO buzzy_sessions (id, user_id, job_id, title, company_id, agent_id, title_custom)
    VALUES (${id}, ${userId}, null, ${plan.title}, ${parent.company_id}, ${parent.agent_id}, true)
  `;
  const board = cleanWhiteboard({
    v: 2,
    cards: [
      { id: "from", kind: "session", style: "from", session: parentId, title: parentTitle, x: 40, y: 40 },
      { ...note(plan.brief), x: 40, y: 220 },
    ],
    links: [],
    view: { x: 0, y: 0, z: 1 },
  });
  if (board.ok) await saveWhiteboard(sql, userId, id, board, null);
  return { sessionId: id, title: plan.title, brief: plan.brief, start: plan.start, created: true };
}

/** What BeeZilla says back: short, and only what really happened. */
export function passDownReply(passed: readonly PassedDown[]): string {
  if (!passed.length) return "I couldn't make that board just now. Ask me again in a moment.";
  const names = passed.map((p) => `“${p.title}”`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]!;
  const starting = passed.filter((p) => p.start).length;
  if (!starting) return `I've put that on ${list}. It waits there until you say go.`;
  const made = passed.every((p) => p.created);
  const lead = made ? `I've passed that down to ${passed.length > 1 ? "their own boards" : "its own board"}, ${list}.` : `I've passed that to ${list}.`;
  const rest = starting < passed.length ? "Some of it waits until you say go." : "It's starting now.";
  return `${lead} ${rest} We can keep talking; tap the card to open it.`;
}
