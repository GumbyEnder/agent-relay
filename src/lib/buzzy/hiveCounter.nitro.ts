/**
 * The counter on the web: /api/buzzy/hive/counter/{passes,draw,bank,wallet} (issue #874). What it does and
 * who may ask is hiveCounter in hiveCounter.ts. It isn't a personDoor (door.ts) because a linked
 * computer and an outside agent come here without a session, with a key.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { answerJson, bodyOf, fromOurPages, headersOf, said } from "./door";
import { hiveCounter } from "./hiveCounter";

const BASE = "/api/buzzy/hive/counter";

export default defineEventHandler(async (event) => {
  const method = getMethod(event);
  const headers = headersOf(event as never);
  try {
    return answerJson(await hiveCounter(await getSql(), {
      method,
      what: new URL(event.path ?? "/", "http://bz.invalid").pathname.slice(BASE.length).replace(/^\/+|\/+$/g, ""),
      authorization: headers.get("authorization"),
      // A key is sent on purpose; a session goes along by itself, so it counts only from our own pages.
      signedIn: async () => (method !== "GET" && !fromOurPages(headers) ? null : (await getSessionUserFromHeaders(headers))?.id ?? null),
      body: () => bodyOf(event as never, method),
    }));
  } catch (e) {
    // In JSON like every other answer: an outside agent reads this, not a person with a browser.
    console.error("[hive counter] a request failed:", e instanceof Error ? e.message : e);
    return answerJson(said(500, "failed", "Something went wrong at the counter. Try again in a moment."));
  }
});
