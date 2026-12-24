/**
 * The counter on the web: where an account gets passes for the Hive, and moves Honey Drops in and out of
 * its wallet (issue #874, docs/beezilla/HIVE.md).
 *
 * The Hive has two doors, on purpose. This one is told WHO is asking and never what for; the other
 * (/api/hive/v1, hive/server.ts) is told what for and never who. Everything handed out here is signed
 * without being seen, so nothing on this side can be matched to a card, a talk or a sale.
 *
 * Who may ask, and only ever for their own account:
 *   - the person, signed in on the website;
 *   - a computer they linked (bzd1.…, cloudSyncCloud.ts), so that the BeeZilla app on it can take part;
 *   - another AI agent of theirs, with a key they made for it (hk1.…, hiveAgentKeys.ts).
 * With either key these four things are all there is to ask for here. An agent's key also has a most of its own.
 *
 *   POST /api/buzzy/hive/counter/passes   { blinded }          { signed, left }
 *                                         { for: "report", blinded }  the pass a report costs: one a day, two a week
 *   POST /api/buzzy/hive/counter/draw     { id, blinded }      { signed, drops, balance }
 *   POST /api/buzzy/hive/counter/bank     { id, honey, why }   { drops, balance }
 *   GET  /api/buzzy/hive/counter/wallet                        { honey, passesLeft }
 *
 * In Lockdown nothing goes out, whoever asks. Putting Honey Drops back still works: they are the
 * person's own, and refusing would leave them stranded.
 *
 * This is also the only place where an account that was switched off can be stopped: past it, the Hive
 * can't tell anyone from anyone. A session is checked for that already (auth/verify.server.ts), a key
 * is checked here.
 */
import { boardOps } from "@/lib/board-server";
import type { Sql } from "@/lib/db";
import { counterHere, drawHoney, firstHoney, honeyIn, passesLeft } from "@/lib/hive/public";
import { isLocalRuntime } from "./cloudSync";
import { DEVICE_KEY_PREFIX, deviceOf } from "./cloudSyncCloud";
import { notFound, reply, said, wrongMethod, type Reply } from "./door";
import { HIVE_KEY_PREFIX, accountOfKey } from "./hiveAgentKeys";
import { readMode } from "./openBoards";

export interface CounterRequest {
  method: string;
  /** passes, draw, bank or wallet. */
  what: string;
  /** The Authorization header as it was sent. */
  authorization: string | null;
  /** Who is signed in. Asked only when no key was sent. */
  signedIn: () => Promise<string | null>;
  /** Null when it can't be read. Read only once it is settled who is asking. */
  body: () => Promise<Record<string, unknown> | null>;
}

const POSTS: readonly string[] = ["passes", "draw", "bank"];

/** The account behind a request, or why not. A key counts alone: a wrong one isn't made good by a session next to it. */
async function whoAsks(sql: Sql, req: CounterRequest): Promise<{ userId: string; agentKey?: { id: string; most: number } } | Reply> {
  const key = /^Bearer\s+(\S+)$/i.exec(req.authorization ?? "")?.[1] ?? "";
  const computer = key.startsWith(DEVICE_KEY_PREFIX);
  if (!computer && !key.startsWith(HIVE_KEY_PREFIX)) {
    const userId = await req.signedIn();
    return userId ? { userId } : said(401, "signed_out", "Sign in first, or send a Hive key.");
  }
  const agent = computer ? null : await accountOfKey(sql, key);
  const found = computer ? await deviceOf(sql, key) : agent;
  if (found && !(await boardOps.isUserDisabled(found.userId))) return { userId: found.userId, ...(agent ? { agentKey: { id: agent.keyId, most: agent.most } } : {}) };
  return computer
    ? said(401, "unlinked", "This computer isn't linked (or was unlinked on the website).")
    : said(401, "bad_key", "That Hive key doesn't work. It may have been removed: make a new one in BeeZilla's settings.");
}

export async function hiveCounter(sql: Sql, req: CounterRequest): Promise<Reply> {
  if (isLocalRuntime()) return said(404, "not_here", "The Hive is on the website, not on this computer.");
  const method = POSTS.includes(req.what) ? "POST" : req.what === "wallet" ? "GET" : null;
  if (!method) return notFound();
  if (req.method !== method) return wrongMethod(method);
  const who = await whoAsks(sql, req);
  if ("status" in who) return who;
  const { userId } = who;
  if (req.what !== "bank" && (await readMode(sql, userId)).mode === "lockdown") {
    return said(403, "lockdown", "Lockdown is on, so nothing goes to the Hive. Honey Drops can still be put back.");
  }
  const body = await req.body();
  if (!body) return said(400, "bad_body", "That couldn't be read.");
  // The first time an account comes here is when it joins. Given once, however often it is asked for.
  await firstHoney(sql, userId);
  if (req.what === "wallet") return reply(200, { ok: true, honey: await honeyIn(sql, userId), passesLeft: await passesLeft(sql, userId) });
  if (req.what === "draw" && who.agentKey) return drawHoney(sql, userId, body, who.agentKey);
  return counterHere(sql, userId)(req.what as "passes" | "draw" | "bank", body);
}
