/**
 * The Hive check-up, on the Hive's side: is the Hive any use to the people on it? (docs/beezilla/HIVE-CHECKUP.md)
 *
 * What comes in is made so that it can't say anything about anybody:
 *   - Only the questions below, and for each only its fixed answers. No sentence, no number, no name: anything else is refused whole.
 *   - It comes with a pass of its own (one a week for an account), which the counter signed without seeing it.
 *   - It is never written down as it came. It is added to that week's totals, and that is all there is.
 *   - One answer in five was drawn by lot before it left (`CHANCE`), so no single answer proves anything, not even to
 *     somebody who can read the database.
 *
 * What goes out, to anyone (GET /checkups): only weeks that are over and can't change any more, only when at least `LEAST`
 * installs took part, and then only words like "some" or "most". A week with fewer is deleted, and nobody is told how many
 * there were. With two installs on the Hive that means: nothing. Each of the two still sees their own check-up, in their own account.
 *
 * It is also the only thing the scheduled job on GitHub ever reads from the live Hive, and it reads it with `readWeeks`, which
 * takes known words and nothing else: a check-up can't steer the job.
 */
import type { Sql } from "@/lib/db";

/** Every question, what it asks, and its answers. The first pillar questions follow the owner's three; the last ones are the trade itself. */
export const QUESTIONS = {
  security: { asks: "Is the set-up safe?", answers: ["fix", "look", "fine"] },
  efficiency: { asks: "Is AI use being wasted?", answers: ["waste", "fine", "cant_tell"] },
  bought_used: { asks: "Is what came from the Hive used?", answers: ["none_yet", "not_used", "used"] },
  offers: { asks: "How much do they offer?", answers: ["none", "one", "more"] },
  interest: { asks: "Did anyone write about it?", answers: ["nothing_up", "no", "yes"] },
  needs: { asks: "How much do they look for?", answers: ["none", "one", "more"] },
  swaps: { asks: "How far did a swap get?", answers: ["none", "proposed", "agreed", "done"] },
  trades: { asks: "How far did any trade get?", answers: ["none", "talked", "agreed", "done"] },
  stopped_by: { asks: "What ended most talks that came to nothing?", answers: ["nothing", "own_no", "other_side", "not_as_promised"] },
} as const satisfies Record<string, { asks: string; answers: readonly string[] }>;
export type Question = keyof typeof QUESTIONS;
export type Answers = { [Q in Question]: (typeof QUESTIONS)[Q]["answers"][number] };
export const QUESTION_IDS = Object.keys(QUESTIONS) as Question[];

/** One in this many answers is drawn by lot before it leaves (buzzy/hiveCheckup.ts). */
export const CHANCE = 5;
/** Fewer installs than this in a week, and nobody hears anything about that week. Not a setting: a promise. */
export const LEAST = 10;
/** Days after a week's Monday when its last pass has run out (keys.ts), so its totals can't change any more. */
export const CLOSED_AFTER = 10;
const KEEP_WEEKS = 26;

/** How many, in words. The numbers stay here: with few installs an exact share is a clue. */
export const BANDS = ["hardly any", "some", "about half", "most", "nearly all"] as const;
export type Band = (typeof BANDS)[number];
export interface Week { week: string; answers: Record<Question, Record<string, Band>> }

/** Exactly every question, each with one of its own answers; else null. */
export function readAnswers(v: unknown): Answers | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const given = v as Record<string, unknown>;
  if (Object.keys(given).length !== QUESTION_IDS.length) return null;
  const out: Record<string, string> = {};
  for (const q of QUESTION_IDS) {
    const a = Object.prototype.hasOwnProperty.call(given, q) ? given[q] : undefined;
    if (typeof a !== "string" || !(QUESTIONS[q].answers as readonly string[]).includes(a)) return null;
    out[q] = a;
  }
  return out as Answers;
}

/** The week a pass is for: its key says so ("checkup-2026-12-21"). */
export const weekOfKey = (key: unknown): string | null => /^checkup-(\d{4}-\d{2}-\d{2})(?:-[0-9a-f]{6})?$/.exec(String(key ?? ""))?.[1] ?? null;

/** Add one check-up to the totals of its week, inside the caller's transaction. */
export async function addToTotals(tx: Sql, week: string, answers: Answers): Promise<void> {
  for (const q of QUESTION_IDS) {
    await tx`
      INSERT INTO hive_checkup_counts (week, question, answer, n) VALUES (${week}::date, ${q}, ${answers[q]}, 1)
      ON CONFLICT (week, question, answer) DO UPDATE SET n = hive_checkup_counts.n + 1`;
  }
}

/** What share really gave this answer, when one in CHANCE was drawn by lot out of `of` answers. */
export function shareOf(n: number, all: number, of: number): number {
  const byLot = 1 / CHANCE;
  return Math.min(1, Math.max(0, (n / all - byLot / of) / (1 - byLot)));
}
export const bandOf = (share: number): Band => BANDS[share < 0.15 ? 0 : share < 0.4 ? 1 : share <= 0.6 ? 2 : share <= 0.85 ? 3 : 4]!;

/** What anyone may read: the weeks that are over, with enough installs in them. */
export async function weeksForAll(sql: Sql): Promise<Week[]> {
  const rows = await sql<{ week: string; question: string; answer: string; n: number }>`
    SELECT to_char(week, 'YYYY-MM-DD') AS week, question, answer, n FROM hive_checkup_counts
    WHERE week <= (now() AT TIME ZONE 'UTC')::date - ${CLOSED_AFTER}::int ORDER BY week DESC`;
  const weeks = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const w = weeks.get(r.week) ?? new Map<string, number>();
    w.set(`${r.question}:${r.answer}`, Number(r.n));
    weeks.set(r.week, w);
  }
  const out: Week[] = [];
  for (const [week, n] of weeks) {
    const all = (q: Question) => QUESTIONS[q].answers.reduce((sum, a) => sum + (n.get(`${q}:${a}`) ?? 0), 0);
    if (QUESTION_IDS.some((q) => all(q) < LEAST)) continue;
    out.push({
      week,
      answers: Object.fromEntries(QUESTION_IDS.map((q) => [q, Object.fromEntries(
        QUESTIONS[q].answers.map((a) => [a, bandOf(shareOf(n.get(`${q}:${a}`) ?? 0, all(q), QUESTIONS[q].answers.length))]))])) as Week["answers"],
    });
  }
  return out;
}

/** What is over and may not be told is deleted, and so is what is old. */
export async function sweepCheckups(sql: Sql): Promise<void> {
  await sql`
    DELETE FROM hive_checkup_counts c WHERE c.week <= (now() AT TIME ZONE 'UTC')::date - ${CLOSED_AFTER}::int
      AND ${LEAST}::int > (SELECT sum(n) FROM hive_checkup_counts x WHERE x.week = c.week AND x.question = ${QUESTION_IDS[0]!})`;
  await sql`DELETE FROM hive_checkup_counts WHERE week < (now() AT TIME ZONE 'UTC')::date - ${KEEP_WEEKS * 7}::int`;
}

/** Read the weeks back from outside, trusting nothing: only known questions, known answers and known words come through. */
export function readWeeks(v: unknown): Week[] {
  const list = v && typeof v === "object" && Array.isArray((v as { weeks?: unknown }).weeks) ? (v as { weeks: unknown[] }).weeks : [];
  const out: Week[] = [];
  for (const w of list.slice(0, KEEP_WEEKS)) {
    const { week, answers } = (w ?? {}) as { week?: unknown; answers?: Record<string, Record<string, unknown>> };
    if (typeof week !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(week) || !answers || typeof answers !== "object") continue;
    const read: Record<string, Record<string, Band>> = {};
    const whole = QUESTION_IDS.every((q) => {
      read[q] = {};
      return QUESTIONS[q].answers.every((a) => {
        const band = BANDS.find((b) => b === answers[q]?.[a]);
        if (band) read[q]![a] = band;
        return !!band;
      });
    });
    if (whole) out.push({ week, answers: read as Week["answers"] });
  }
  return out;
}
