/**
 * How a BeeZilla reaches the Hive: the one client, for the website, the app on a computer and the
 * tests. It knows the protocol (protocol.ts), makes and unwraps passes and notes (blind.ts), and
 * signs as a mask (mask.ts). It keeps nothing: what has to be remembered (passes, notes, the masks'
 * secret halves) is given back to the caller, who seals it on the person's own side
 * (buzzy/hiveSide.ts).
 *
 * Two doors, on purpose (server.ts and counter.ts): `hive` takes masks and passes and must never be
 * sent anything that says who is asking; `counter` is told the account and must never be sent
 * anything that says what it is for.
 */
import { randomBytes } from "node:crypto";
import { tokenText, unwrap, wrap, type Wrapped } from "./blind";
import { readWeeks, type Answers, type Week } from "./checkup";
import { signAs, type Mask } from "./mask";
import { notesFor, notesToPayWith, type Card, type CardDraft, type Goods, type GoodsKind, type Message, type Offer, type PublicKey, type Talk, type Token } from "./protocol";

export interface Answer { status: number; body: Record<string, unknown> }
/** Sends one request to the Hive's front door and gives back what it said. */
export type HiveDoor = (req: { method: string; path: string; headers: Record<string, string>; body: string }) => Promise<Answer>;
/** Sends one request to the counter, as the account it was made for. */
export type CounterDoor = (what: "passes" | "draw" | "bank", body: Record<string, unknown>) => Promise<Answer>;

/** The Hive said no. `code` is for code, `message` is for the person. */
export class HiveNo extends Error {
  constructor(readonly code: string, message: string, readonly status: number, readonly found?: string[]) { super(message); }
}
function yes<T>(a: Answer): T {
  if (a.status >= 200 && a.status < 300 && a.body.ok === true) return a.body as T;
  const found = Array.isArray(a.body?.found) ? (a.body.found as string[]) : undefined;
  throw new HiveNo(String(a.body?.code ?? "unreachable"), String(a.body?.error ?? "The Hive could not be reached."), a.status, found);
}

/** A door over the network: the Hive on the website, from a person's computer or a test. */
export function doorTo(base: string, timeoutMs = 20_000): HiveDoor {
  const root = base.replace(/\/+$/, "");
  return async ({ method, path, headers, body }) => {
    try {
      const res = await fetch(root + path, {
        method, redirect: "error", signal: AbortSignal.timeout(timeoutMs),
        // No cookie and no account ever goes with it.
        credentials: "omit",
        headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}), ...headers },
        ...(body ? { body } : {}),
      });
      const text = await res.text();
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { parsed = { ok: false, code: "unreadable", error: "The Hive answered something that can't be read." }; }
      return { status: res.status, body: parsed };
    } catch (e) {
      return { status: 0, body: { ok: false, code: "unreachable", error: "The Hive can't be reached right now.", detail: e instanceof Error ? e.message : String(e) } };
    }
  };
}

/** `honey`: whether anything there can have a price (honeySwitch.ts). */
export interface HiveInfo { keys: Array<PublicKey & { signs: boolean }>; honey?: { on: boolean; says: string }; counts: { needs: number; haves: number; talking: number; done: number } }

// ── wrapped numbers, on their way to being signed ─────────────────────────

type Notes = Array<{ key: PublicKey; w: Wrapped }>;
/** Everything needed to finish a request for signatures that was sent, or to send it again. */
export interface Resumable { id: string; notes: Notes }
export interface Change extends Resumable { pass: Token; honey: Token[] }
const wrapAll = (keys: PublicKey[]): Notes => keys.map((key) => ({ key, w: wrap(key.key, tokenText(key.id, randomBytes(24).toString("base64url"))) }));
/** The part of it the Hive is shown. */
const sentOf = (r: Resumable) => r.notes.map((n) => ({ key: n.key.id, blinded: n.w.blinded }));
function finish(r: Resumable, signed: string[]): Token[] {
  return r.notes.map((n, i) => {
    const signature = unwrap(n.key.key, n.w, String(signed[i] ?? ""));
    if (!signature) throw new HiveNo("bad_signature", "The Hive's signature didn't check out, so nothing was kept.", 0);
    return { key: n.key.id, message: n.w.message, signature };
  });
}

export class HiveClient {
  constructor(private readonly door: HiveDoor, private readonly counter?: CounterDoor) {}

  private async send<T>(method: string, path: string, body?: Record<string, unknown>, as?: Mask, headers: Record<string, string> = {}): Promise<T> {
    const text = body === undefined ? "" : JSON.stringify(body);
    return yes<T>(await this.door({ method, path, body: text, headers: { ...headers, ...(as ? signAs(as, method, path, text) : {}) } }));
  }
  private count<T>(what: "passes" | "draw" | "bank", body: Record<string, unknown>): Promise<T> {
    if (!this.counter) throw new HiveNo("no_counter", "There is no account to do that with.", 0);
    return this.counter(what, body).then((a) => yes<T>(a));
  }

  info(): Promise<HiveInfo> { return this.send<HiveInfo>("GET", "/"); }

  // ── the counter: as the account ──
  async getPasses(n: number): Promise<Token[]> {
    const key = (await this.info()).keys.find((k) => k.for === "pass" && k.signs);
    if (!key) throw new HiveNo("no_keys", "The Hive has no passes to give right now.", 0);
    const r: Resumable = { id: "passes", notes: wrapAll(Array.from({ length: n }, () => key)) };
    return finish(r, (await this.count<{ signed: string[] }>("passes", { blinded: sentOf(r) })).signed);
  }
  /**
   * The pass a report costs (`report`): one a day, two a week. Get one ahead of time, whether or not there is
   * something to report. Asked for a moment before a report comes in, it would say who reported.
   */
  async getReportPass(): Promise<Token> {
    const key = (await this.info()).keys.find((k) => k.for === "report" && k.signs);
    if (!key) throw new HiveNo("no_keys", "The Hive has no report passes to give right now.", 0);
    const r: Resumable = { id: "report", notes: wrapAll([key]) };
    return finish(r, (await this.count<{ signed: string[] }>("passes", { for: "report", blinded: sentOf(r) })).signed)[0]!;
  }
  /** The pass a check-up costs: one a week. Got at another moment than it is used, or it would say whose check-up it was. */
  async getCheckupPass(): Promise<Token> {
    const key = (await this.info()).keys.find((k) => k.for === "checkup" && k.signs);
    if (!key) throw new HiveNo("no_keys", "The Hive has no check-up passes to give right now.", 0);
    const r: Resumable = { id: "checkup", notes: wrapAll([key]) };
    return finish(r, (await this.count<{ signed: string[] }>("passes", { for: "checkup", blinded: sentOf(r) })).signed)[0]!;
  }
  /** The key for each of these amounts. */
  private async noteKeys(amounts: number[]): Promise<PublicKey[]> {
    const keys = (await this.info()).keys.filter((k) => k.for === "honey" && k.signs);
    return amounts.map((worth) => {
      const k = keys.find((x) => x.worth === worth);
      if (!k) throw new HiveNo("no_keys", "The Hive has no notes of that worth right now.", 0);
      return k;
    });
  }
  /**
   * Take Honey Drops out of the wallet, in notes with which anything up to that can be paid exactly. `remember` is
   * called with everything needed to finish BEFORE the request is sent, so a reply lost on the way can be asked for
   * again (resume).
   */
  async drawHoney(drops: number, remember?: (r: Resumable) => Promise<void>): Promise<Token[]> {
    const id = randomBytes(18).toString("base64url");
    const keys = await this.noteKeys(notesToPayWith(drops));
    const r: Resumable = { id, notes: wrapAll(keys) };
    if (remember) await remember(r);
    return this.resumeDraw(r);
  }
  async resumeDraw(r: Resumable): Promise<Token[]> {
    const got = await this.count<{ signed: string[] }>("draw", { id: r.id, blinded: sentOf(r) });
    return finish(r, got.signed);
  }
  bankHoney(id: string, honey: Token[], why: "sale" | "back"): Promise<{ drops: number; balance: number }> {
    return this.count("bank", { id, honey, why });
  }

  // ── the front door: as nobody ──
  async visit(pass: Token): Promise<string> { return (await this.send<{ visit: string }>("POST", "/visits", { pass })).visit; }
  async cards(visit: string, q: { side?: string; topic?: string; kind?: string; q?: string; page?: number }): Promise<{ cards: Card[]; more: boolean }> {
    return this.send("POST", "/cards/look", Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== "")), undefined, { "x-hive-visit": visit });
  }
  async card(id: string, by: { visit: string } | { as: Mask }): Promise<Card> {
    return (await this.send<{ card: Card }>("GET", "/cards/" + id, undefined, "as" in by ? by.as : undefined, "visit" in by ? { "x-hive-visit": by.visit } : {})).card;
  }
  /** `passes`: as many as a card costs (LIMITS.passesPerCard). */
  async putUp(as: Mask, passes: Token[], card: CardDraft): Promise<Card> { return (await this.send<{ card: Card }>("POST", "/cards", { pass: passes, card }, as)).card; }
  /** `talksGoOn`: only the card goes. Else whoever is in a talk about it is left without a word, some days later as they see it. */
  async takeDown(as: Mask, card: string, talksGoOn = false): Promise<void> { await this.send("DELETE", "/cards/" + card + (talksGoOn ? "?talks=stay" : ""), undefined, as); }
  /** `pass` is a report pass (getReportPass). An ordinary one is refused. */
  async report(pass: Token, card: string, why: string): Promise<void> { await this.send("POST", `/cards/${card}/report`, { pass, why }); }
  /** A check-up (checkup.ts), as nobody. */
  async sendCheckup(pass: Token, answers: Answers): Promise<void> { await this.send("POST", "/checkups", { pass, answers }); }
  /** What anyone may know of everybody's check-ups. Nothing while too few take part. */
  async checkups(): Promise<Week[]> { return readWeeks(await this.send("GET", "/checkups")); }
  /** `hidden`: why the card isn't shown any more, in words for the person. Only when enough others reported it. */
  mine(as: Mask): Promise<{ card: Card | null; hidden?: string; talks: Array<{ id: string; card: string; you: "host" | "caller"; status: Talk["status"]; seq: number }> }> {
    return this.send("GET", "/mine", undefined, as);
  }
  startTalk(as: Mask, pass: Token, card: string, say: string, offer?: Offer): Promise<{ talk: Talk; messages: Message[] }> {
    return this.send("POST", "/talks", { pass, card, say, ...(offer ? { offer } : {}) }, as);
  }
  talk(as: Mask, id: string, after = 0): Promise<{ talk: Talk; messages: Message[] }> { return this.send("GET", `/talks/${id}?after=${after}`, undefined, as); }
  say(as: Mask, id: string, say: string): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", "/talks/" + id, { kind: "say", say }, as); }
  offer(as: Mask, id: string, offer: Offer, say = ""): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", "/talks/" + id, { kind: "offer", offer, say }, as); }
  answer(as: Mask, id: string, kind: "accept" | "decline", of: number, say = ""): Promise<{ talk: Talk; messages: Message[] }> {
    return this.send("POST", "/talks/" + id, { kind, of, say }, as);
  }
  close(as: Mask, id: string, say = ""): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", "/talks/" + id, { kind: "close", say }, as); }
  /** End it without a word, when several may end at once. The other side sees it some days later, each talk at an hour of its own. */
  leave(as: Mask, id: string): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", "/talks/" + id, { kind: "close", quietly: true }, as); }
  putGoods(as: Mask, id: string, goods: { kind: GoodsKind; body: string }): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", `/talks/${id}/put`, { goods }, as); }
  /** A swap, and both are in (`deal.opens`): theirs looked right, so both may be opened. */
  openBoth(as: Mask, id: string): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", `/talks/${id}/open`, {}, as); }
  putHoney(as: Mask, id: string, honey: Token[]): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", `/talks/${id}/put`, { honey }, as); }
  goods(as: Mask, id: string): Promise<{ goods: Goods; cautions: string[] }> { return this.send("GET", `/talks/${id}/goods`, undefined, as); }
  keep(as: Mask, id: string, stars?: number, worked = true): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", `/talks/${id}/keep`, { stars, worked }, as); }
  giveBack(as: Mask, id: string, why: string): Promise<{ talk: Talk; messages: Message[] }> { return this.send("POST", `/talks/${id}/return`, { why }, as); }

  /** Collect what a talk owes this side. As with drawHoney, `remember` runs before anything is sent. */
  async collect(as: Mask, id: string, owed: number, remember?: (r: Resumable) => Promise<void>): Promise<Token[]> {
    const keys = await this.noteKeys(notesFor(owed));
    const r: Resumable = { id, notes: wrapAll(keys) };
    if (remember) await remember(r);
    return this.resumeCollect(as, r);
  }
  async resumeCollect(as: Mask, r: Resumable): Promise<Token[]> {
    const got = await this.send<{ signed: string[] }>("POST", `/talks/${r.id}/collect`, { blinded: sentOf(r) }, as);
    return finish(r, got.signed);
  }
  /** Notes for other notes, so an exact price can be paid. Costs a pass. */
  async change(pass: Token, honey: Token[], into: number[], remember?: (r: Change) => Promise<void>): Promise<Token[]> {
    const keys = await this.noteKeys(into);
    const r: Change = { id: "change", pass, honey, notes: wrapAll(keys) };
    if (remember) await remember(r);
    return this.resumeChange(r);
  }
  async resumeChange(r: Change): Promise<Token[]> {
    const got = await this.send<{ signed: string[] }>("POST", "/honey/change", { pass: r.pass, honey: r.honey, blinded: sentOf(r) });
    return finish(r, got.signed);
  }
}
