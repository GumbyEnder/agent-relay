/**
 * What BeeZilla may use of the Hive: the one door between the two (scripts/check-buzzy-boundary.mjs).
 *
 * The Hive is its own thing on purpose. BeeZilla on the website reaches it in the same process,
 * BeeZilla on a person's computer reaches it over the network, and both speak the same protocol
 * through the same client, so the Hive can move to a service of its own, or be opened up for others
 * to run, without BeeZilla changing (issue #874, open question 1: the owner has not chosen yet).
 */
import type { Sql } from "@/lib/db";
import { bankHoney, drawHoney, givePasses } from "./counter";
import { hiveRoute } from "./server";
import type { CounterDoor, HiveDoor } from "./client";

export { HiveClient, HiveNo, doorTo, type Answer, type Change, type CounterDoor, type HiveDoor, type HiveInfo, type Resumable } from "./client";
export { FIRST_HONEY, bankHoney, drawHoney, firstHoney, givePasses, honeyIn, passesLeft } from "./counter";
export { fingerprint } from "./blind";
export { CHANCE, LEAST, QUESTIONS, QUESTION_IDS, type Answers, type Question } from "./checkup";
export { HONEY_OFF, HONEY_OFF_NO, honeyMost, honeyOn } from "./honeySwitch";
export { maskName, maskNumber, newMask, type Mask } from "./mask";
export { cautionsIn, goodsPrint, hiveRoute, hiveSweep, lookAt, type HiveReply, type HiveRequest } from "./server";
export { oneEach, onlySoMany, textUpTo } from "./web";
export * from "./protocol";

/** The Hive in this very process (the website). The same requests, without a network in between. */
export function doorHere(sql: Sql): HiveDoor {
  return async ({ method, path, headers, body }) => {
    const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return hiveRoute(sql, { method, path, body, header: (n) => h.get(n.toLowerCase()) ?? null });
  };
}
/** The counter in this very process, for an account whose identity is already settled. `key`: the key for another agent that was sent, if one was. */
export function counterHere(sql: Sql, account: string, key: string | null = null): CounterDoor {
  return (what, body) => (what === "passes" ? givePasses(sql, account, body) : what === "draw" ? drawHoney(sql, account, body, key) : bankHoney(sql, account, body));
}
