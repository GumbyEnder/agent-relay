/**
 * The Hive's front door on the web: /api/hive/v1/**.
 *
 * It passes on the method, the address, the body and four headers of the Hive's own
 * (x-hive-mask, -time, -sign, -visit). Nothing else is read: not a cookie, not a key, not where the
 * request came from, so there is nothing about a person here to keep, by accident or on purpose
 * (scripts/test-sweep-hive.ts reads this file for it). Accounts are the counter's business
 * (/api/buzzy/hive/counter/**).
 *
 * The app on a person's computer (BZ_RUNTIME=local) is not a Hive: it goes to the one on the website.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSql } from "@/lib/db";
import { HIVE_BASE } from "./protocol";
import { hiveRoute, type HiveReply } from "./server";
import { onlySoMany, textUpTo } from "./web";

const MAX_BODY = 600_000;
/** Four at a time with the database, and two hundred in line behind them (web.ts says why). */
const oneOfFew = onlySoMany(4, 200);
/** Looking through the cards is the heavy part, so of the four places it never has more than two: whoever is in a talk still gets through. */
const looking = onlySoMany(2, 100);
const LOOKS = /^\/cards(?:\/look)?\/?(?:\?|$)/;
/** The front page (keys and counts) is the same for everyone and costs a count of every card: it is worked out once in ten seconds. */
const FRONT_MS = 10_000;
let front: { at: number; answer: Promise<HiveReply | null> } | null = null;
const OWN = ["x-hive-mask", "x-hive-time", "x-hive-sign", "x-hive-visit"];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });

export default defineEventHandler(async (event) => {
  if ((process.env.BZ_RUNTIME ?? "").trim().toLowerCase() === "local") {
    return json(404, { ok: false, code: "not_here", error: "The Hive is on the website, not on this computer." });
  }
  const full = event.path ?? "";
  if (full !== HIVE_BASE && !full.startsWith(HIVE_BASE + "/") && !full.startsWith(HIVE_BASE + "?")) {
    return json(404, { ok: false, code: "not_found", error: "There is nothing here." });
  }
  const method = getMethod(event);
  if (method === "OPTIONS") return new Response(null, { status: 204 });
  const own = new Map(OWN.map((n) => [n, event.req.headers.get(n)]));
  let body = "";
  if (method !== "GET" && method !== "HEAD") {
    const read = await textUpTo(event.req, MAX_BODY);
    if (read === null) return json(413, { ok: false, code: "too_big", error: "That is too much at once." });
    body = read;
  }
  try {
    const path = full.slice(HIVE_BASE.length) || "/";
    const answer = async () => { const sql = await getSql(); return oneOfFew(() => hiveRoute(sql, { method, path, body, header: (n) => own.get(n.toLowerCase()) ?? null })); };
    const ask = () => (LOOKS.test(path) && (method === "GET" || path.startsWith("/cards/look")) ? looking(answer) : answer());
    let out: HiveReply | null;
    if (method === "GET" && /^\/?(?:\?|$)/.test(path)) {
      if (!front || Date.now() - front.at > FRONT_MS) {
        const mine = { at: Date.now(), answer: ask() };
        front = mine;
        // Only a good answer is kept.
        mine.answer.then((a) => { if (a?.status !== 200 && front === mine) front = null; }, () => { if (front === mine) front = null; });
      }
      out = await front.answer;
    } else out = await ask();
    if (!out) return json(503, { ok: false, code: "busy", error: "The Hive is very busy. Try again in a moment." });
    return json(out.status, out.body);
  } catch (e) {
    console.error("[hive] a request failed:", e instanceof Error ? e.message : e);
    return json(500, { ok: false, code: "failed", error: "Something went wrong on the Hive. Try again in a moment." });
  }
});
