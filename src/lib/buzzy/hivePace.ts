/**
 * When BeeZilla does something on the Hive, so that no two things there look like one person's.
 *
 * Numbers, passes and signatures give nobody away. Moments did: three talks answered in one second, or two
 * begun in one round, were one person's for whoever watched (scripts/test-sweep-hive-linkability.ts). So:
 *
 *   - every number of a person's (a card with its talks, or a talk they began) has a clock of its own. It is looked at, and
 *     answered, when that comes round, and the next moment is drawn by lot. When two come round together, one goes some minutes later;
 *   - a new number goes out only some time after the last one, by lot too: hours between two talks they begin.
 *     What the person asks for themselves goes at once, unless another one of theirs went out just before;
 *   - passes are fetched in a round in which nothing else is done there.
 *
 * What ends needs none of this: the Hive itself tells others some days later (server.ts), so Lockdown is at once. When cards
 * show is told by the day (server.ts). The moments are written down among the counters (buzzy_advocate_use, "pace:…", in milliseconds),
 * so a server that starts again keeps to them. The rest of BeeZilla knows of all this only that a client may say `not_now`.
 */
import type { Sql } from "@/lib/db";
import { maskNumber, nothingWaits, type HiveClient, type Mask } from "@/lib/hive/public";
import { HiveNo, openMask } from "./hiveSide";

/** From and to, in minutes. */
type Between = readonly [number, number];
const EVERY = {
  /** A talk in which somebody may answer any minute, or that waits for the person or for goods; and one that is quiet, or a card nobody wrote to. */
  live: [5, 30], quiet: [30, 90],
  /** Another number had its turn in this round. Short, so that these two are near each other as often as any other two. */
  aside: [1, 10],
} as const satisfies Record<string, Between>;
/** Its moment went by so many minutes before this round, because no server ran: then it isn't now, or everything of theirs would be. */
const MISSED = 10;
const AFTER_ONE = {
  /** A talk BeeZilla begins by itself, or a second one for the same need. */
  talk: [60, 18 * 60],
  /** The first one for something the person asked for just now. */
  asked: [45, 8 * 60],
  /** A card. Others see it the next day, whenever it goes up: this is for whoever runs the server. */
  card: [20, 3 * 60],
} as const satisfies Record<string, Between>;
/** Fetching passes, once few are left; and putting a card up again after Lockdown. */
const PASSES: Between = [10, 2 * 60], AGAIN: Between = [6 * 60, 3 * 24 * 60];

const later = ([from, to]: Between): number => Math.round(Date.now() + (from + Math.random() * (to - from)) * 60_000);
const MARK = "pace:";
async function write(sql: Sql, userId: string, clocks: ReadonlyArray<readonly [string, number]>): Promise<void> {
  if (!clocks.length) return;
  await sql.query(`
    INSERT INTO buzzy_advocate_use (user_id, month, tokens) SELECT $1, k, t FROM unnest($2::text[], $3::bigint[]) AS c(k, t)
    ON CONFLICT (user_id, month) DO UPDATE SET tokens = EXCLUDED.tokens`, [userId, clocks.map(([k]) => MARK + k), clocks.map(([, t]) => t)]);
}
/** These cards were taken down because of Lockdown. When the person is back they go up again hours or days later, none with another. */
export const restAgain = async (sql: Sql, userId: string, goals: readonly string[]): Promise<void> => {
  if (!nothingWaits()) await write(sql, userId, goals.map((g) => ["up:" + g, later(AGAIN)] as const));
};

/** What is done with a number of theirs, and can be seen by when. Taking a card down and leaving a talk can't. */
const SEEN = new Set(["mine", "talk", "say", "offer", "answer", "close", "putGoods", "openBoth", "putHoney", "goods", "keep", "giveBack", "collect"]);
const NEW: Record<string, keyof typeof AFTER_ONE> = { startTalk: "talk", putUp: "card" };
const NOT_NOW = "not_now";
/** Another moment is better: nothing went out, and nothing is wrong. */
export const notNow = (e: unknown): boolean => e instanceof HiveNo && e.code === NOT_NOW;

export class Pace {
  private clocks: Map<string, number> | null = null;
  /** The number that had its turn in this round, or went out in it. */
  private actor = "";
  /** Those that came round in it too, and step aside. */
  private readonly aside = new Set<string>();
  /** A new one went out in it. */
  private sent = false;
  /** When something that had to wait may go, at the earliest. */
  private waits = Infinity;
  private readonly began = Date.now();
  constructor(private readonly sql: Sql, private readonly userId: string) {}

  private async at(key: string): Promise<number | undefined> {
    this.clocks ??= new Map((await this.sql<{ k: string; t: number }>`
      SELECT substr(month, ${MARK.length + 1}::int) AS k, tokens AS t FROM buzzy_advocate_use WHERE user_id = ${this.userId} AND month LIKE ${MARK + "%"}`).map((r) => [r.k, Number(r.t)]));
    return this.clocks.get(key);
  }
  private wait(until: number): false { this.waits = Math.min(this.waits, until); return false; }

  /** The same client, which says `not_now` when it isn't this number's turn. */
  over(hive: HiveClient): HiveClient {
    if (nothingWaits()) return hive;
    return new Proxy(hive, {
      get: (on, what: string) => {
        const does: unknown = Reflect.get(on, what, on);
        if (typeof does !== "function") return does;
        if (!SEEN.has(what) && !NEW[what]) return does.bind(on);
        return async (as: Mask, ...more: unknown[]) => {
          const number = maskNumber(as.mask);
          if (SEEN.has(what) && !(await this.turn(number))) throw new HiveNo(NOT_NOW, "This one has its turn at another moment.", 0);
          const out: unknown = await does.call(on, as, ...more);
          if (NEW[what]) await this.wentOut(NEW[what], number);
          return out;
        };
      },
    });
  }
  private async turn(number: string): Promise<boolean> {
    if (this.actor === number) return true;
    // One without a clock gets it at the end of this round.
    const at = await this.at(number);
    if (at === undefined || at > Date.now() || at < this.began - MISSED * 60_000) return false;
    if (this.actor) { this.aside.add(number); return false; }
    this.actor = number;
    return true;
  }
  private async wentOut(what: "talk" | "asked" | "card", number: string): Promise<void> {
    this.sent = true;
    this.actor = number;
    const set = (what === "card" ? ["card"] as const : ["talk", "asked"] as const).map((k) => [k, later(AFTER_ONE[k])] as const);
    for (const [k, t] of set) this.clocks?.set(k, t);
    await write(this.sql, this.userId, set);
  }

  /** May a new number go out now? Asked before a pass is taken for it. `asked`: the person asked for this just now. `goal`: whose card. */
  async room(what: "talk" | "card", { asked = false, goal = "" } = {}): Promise<boolean> {
    if (nothingWaits()) return true;
    if (this.sent) return this.wait(later(EVERY.live));
    const from = Math.max((await this.at(asked ? "asked" : what)) ?? 0, (goal && (await this.at("up:" + goal))) || 0);
    return from <= Date.now() || this.wait(from);
  }
  /** Is nothing else of theirs done in this round? For what goes to the Hive under no number (hiveCheckup.ts). Else it comes round again in some minutes. */
  async alone(): Promise<boolean> { return nothingWaits() || (!this.actor && !this.sent) || this.wait(later(EVERY.aside)); }
  /** Is this a moment to fetch passes? Few are left, and nothing else is done in this round. */
  async mayFetch(): Promise<boolean> {
    if (nothingWaits()) return true;
    const at = await this.at("passes");
    if (at !== undefined && at <= Date.now() && !this.actor) { this.clocks!.set("passes", 0); return true; }
    const next = at && at > Date.now() ? at : later(PASSES);
    if (next !== at) { this.clocks!.set("passes", next); await write(this.sql, this.userId, [["passes", next]]); }
    return this.wait(next);
  }

  /** At the end of a round: a moment for every number that had its turn or has none yet, and in how many minutes the next round is due. `atOnce`: when nothing waits. */
  async next(most: number, atOnce: number): Promise<number> {
    if (nothingWaits()) return atOnce;
    const talks = await this.sql<{ number: string; live: boolean }>`
      SELECT number, bool_or(state <> 'talking' OR updated_at > now() - interval '3 hours') AS live FROM buzzy_advocate_talks
      WHERE user_id = ${this.userId} AND state IN ('talking', 'asking', 'dealt') GROUP BY number`;
    const cards = await this.sql<{ mask: string }>`SELECT mask FROM buzzy_advocate_goals WHERE user_id = ${this.userId} AND mask IS NOT NULL`;
    const open = new Map<string, boolean>(cards.flatMap((c) => { const m = openMask(c.mask); return m ? [[maskNumber(m.mask), false]] : []; }));
    for (const t of talks) open.set(t.number, t.live || open.get(t.number) === true);
    const drawn: Array<readonly [string, number]> = [];
    for (const [number, live] of open) {
      let at = (await this.at(number)) ?? 0;
      if (this.aside.has(number)) drawn.push([number, at = later(EVERY.aside)]);
      // Due since this round began: the next one comes at once.
      else if (number === this.actor || at < this.began - MISSED * 60_000) drawn.push([number, at = later(live ? EVERY.live : EVERY.quiet)]);
      this.wait(at);
    }
    await write(this.sql, this.userId, drawn);
    await this.sql`
      DELETE FROM buzzy_advocate_use WHERE user_id = ${this.userId} AND month LIKE ${MARK + "%"} AND tokens < ${Date.now() - 60 * 60_000}::bigint`;
    return Math.max(1, Math.min(most, Math.ceil((this.waits - Date.now()) / 60_000)));
  }
}
