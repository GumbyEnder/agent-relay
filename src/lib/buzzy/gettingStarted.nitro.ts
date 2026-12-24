/**
 * Getting started, step by step (issue #874). The routes themselves are in gettingStarted.ts.
 * One of them answers with sound as it is made and not with JSON: …/read, what BeeZilla just answered,
 * out loud, for somebody who spoke. The frames are the same as a spoken turn's in Talk (chat.nitro.ts).
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { answerJson, bodyOf, fromOurPages, headersOf, personDoor, said, wrongMethod } from "./door";
import { recordUsage, unitsInWindow } from "./entitlements";
import { aloud, gettingStartedRoute, READ_A_DAY } from "./gettingStarted";
import { voiceAvailable, voiceCompletion } from "./voice";
import { readAloud } from "./voiceReadout";

const BASE = "/api/buzzy/getting-started";
const door = personDoor(BASE, gettingStartedRoute);

export default defineEventHandler(async (event) => {
  if (new URL(event.path ?? "/", "http://bz.invalid").pathname.replace(/\/+$/, "") !== BASE + "/read") return door(event);
  const method = getMethod(event);
  if (method !== "POST") return answerJson(wrongMethod("POST"));
  const headers = headersOf(event as never);
  if (!fromOurPages(headers)) return answerJson(said(403, "bad_origin", "That request came from another site."));
  const user = await getSessionUserFromHeaders(headers);
  if (!user) return answerJson(said(401, "signed_out", "Sign in first."));
  const body = await bodyOf(event as never, method);
  // The page sends the step and the person's words, never what to say: only a sentence of ours is read here.
  const text = body && aloud(body.step, body.words);
  if (!text) return answerJson(said(404, "nothing_to_read", "There is nothing to read out."));
  if (!voiceAvailable()) return answerJson(said(503, "no_voice", "BeeZilla has no voice here."));
  try {
    if ((await unitsInWindow(user.id, "getting-started-voice")) >= READ_A_DAY) return answerJson(said(429, "enough_today", "That's enough reading out for today."));
  } catch {
    return answerJson(said(503, "usage_unknown", "BeeZilla can't read out just now."));
  }
  const gone = new AbortController();
  const encoder = new TextEncoder();
  const started = Date.now();
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (name: string, data: unknown) => {
        if (gone.signal.aborted) return;
        try { controller.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { gone.abort(); }
      };
      const read = await readAloud({ signal: gone.signal, onAudio: (b64, format) => send("audio", { b64, format }) }, text, voiceCompletion);
      send("done", { ok: true, spoken: read.spoken });
      await recordUsage({ userId: user.id, scope: "getting-started-voice", units: 1, ms: Date.now() - started, status: "ok", usage: read.usage });
      try { controller.close(); } catch { /* they left */ }
    },
    cancel() { gone.abort(); },
  }), { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
});
