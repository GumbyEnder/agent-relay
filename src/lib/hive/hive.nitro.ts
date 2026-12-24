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
import { hiveRoute } from "./server";

const MAX_BODY = 600_000;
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
    if (Number(event.req.headers.get("content-length") ?? 0) > MAX_BODY) return json(413, { ok: false, code: "too_big", error: "That is too much at once." });
    body = await event.req.text();
    if (body.length > MAX_BODY) return json(413, { ok: false, code: "too_big", error: "That is too much at once." });
  }
  try {
    const out = await hiveRoute(await getSql(), { method, path: full.slice(HIVE_BASE.length) || "/", body, header: (n) => own.get(n.toLowerCase()) ?? null });
    return json(out.status, out.body);
  } catch (e) {
    console.error("[hive] a request failed:", e instanceof Error ? e.message : e);
    return json(500, { ok: false, code: "failed", error: "Something went wrong on the Hive. Try again in a moment." });
  }
});
