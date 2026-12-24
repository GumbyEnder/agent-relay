/**
 * Nitro handler for /api/buzzy/capabilities — the truth about what this
 * deployment can actually do.
 *
 * Written because every "it said it couldn't" incident this week ended in an env
 * var: the empty Connect window was a missing signing key, the silent music was a
 * plan, the desktop had no key. None of that was visible to the owner, who could
 * only see the symptom.
 *
 * This endpoint answers from the same registry the chat loop uses, so it cannot
 * drift from behaviour: a tool listed as offered here is the tool the model is
 * offered, and a capability marked unavailable names the exact env var or plan.
 */
import { defineEventHandler } from "h3";
import { TOOL_POLICIES } from "./toolRegistry";
import { musicConfigured } from "./music";
import { getSql } from "@/lib/db";
import { ownKeyFor } from "./userKeys";
import { artConfigured } from "./art";
import { managedHere, noLocalAi } from "./localAi";
import { searchAvailable, searchNeedsReconnect, searchProvider } from "./search";
import { isLocalRuntime } from "./cloudSync";
import { browserAvailable } from "./browser";
import { threeDConfigured } from "./models3d";
import { signingSecret } from "./inferenceToken";
import { voiceGone } from "./voice";
import { voiceModelNow } from "./voiceModel";
import { resolveOperatorContext } from "@/lib/auth/verify.server";

const has = (key: string) => Boolean((process.env[key] ?? "").trim());

function headersFromEvent(event: any): Headers {
  const rawHeaders = event?.node?.req?.headers ?? event?.req?.headers ?? {};
  if (rawHeaders instanceof Headers) return rawHeaders;
  const init: [string, string][] = Object.entries(
    rawHeaders as Record<string, string | string[] | undefined>,
  ).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]);
  return new Headers(init);
}

/** Has the person using the app saved an AI key of their own that opens? */
async function ownKeyHere(): Promise<boolean> {
  try {
    const sql = await getSql();
    const [row] = await sql<{ user_id: string }>`SELECT user_id FROM buzzy_user_ai_keys LIMIT 1`;
    return !!row && (await ownKeyFor(sql, row.user_id)).kind === "ready";
  } catch {
    return false;
  }
}

export default defineEventHandler(async (event) => {
  // Model ids and provider endpoints are deployment internals. The page is
  // reachable by every signed-in customer, so a non-admin gets the honest
  // "this is configured" answer without the wiring; an admin (a name in
  // AGENT_RELAY_ADMIN_EMAILS) gets the model and the base URL they need to
  // debug it. Everything else — what is on, what is missing — stays visible to
  // everyone, because that is the question this endpoint exists to answer.
  // `resolveOperatorContext` reports role "admin" for a deployment that runs with
  // human auth OFF (AGENT_RELAY_HUMAN_AUTH=0 / VITE_AUTH_ENABLED=false): that is
  // a dev convenience for the write paths, not a human with a session. Taking it
  // as admin here handed the whole deployment inventory — env var names, model
  // ids, provider endpoints — to an anonymous GET on any deployment where auth
  // is not enforced (verified: a local build with auth off returned BZ_ELEVEN_KEY,
  // BZ_BRAVE_KEY, BZ_ASR_MODEL and the chat model id to an unauthenticated
  // caller). Wiring requires a real session plus the admin role, so gate on
  // authRequired as well and fail closed everywhere else.
  let isAdmin = false;
  try {
    const ctx = await resolveOperatorContext(headersFromEvent(event));
    isAdmin = ctx.authRequired === true && ctx.role === "admin";
  } catch {
    isAdmin = false;
  }

  // Availability is public; wiring is not. Vendor names, model ids, env var
  // names and internal route paths are deployment internals, and this route is
  // reachable by every visitor on the consumer host — an anonymous GET used to
  // read the whole deployment inventory back out of these `detail` strings.
  // Same rule the chat and voice lanes already follow: a non-admin is told
  // whether a capability works, never what it is built from.
  const detail = (adminText: string, publicText: string) =>
    isAdmin ? adminText : publicText;

  const tools = TOOL_POLICIES.map((p) => ({
    name: p.name,
    offered: p.offered,
    gate: p.gate,
    cost: p.cost,
    timeoutMs: p.timeoutMs,
    withheld: p.offered ? null : (p.withheldReason ?? "retired"),
  }));

  // The app on a computer with no AI connected, or a sign-in that ran out (localAi.ts).
  // Their own key saved under "Your AI key" answers chat too.
  const noAi = noLocalAi() && !(await ownKeyHere()) ? noLocalAi() : null;

  const capabilities = [
    {
      id: "chat",
      label: "Conversation and drafting",
      ok: isLocalRuntime() ? !noAi : has("BZ_CHAT_KEY") || has("BZ_CHAT_BASE_URL"),
      detail: noAi ? noAi.says : has("BZ_CHAT_KEY") || isLocalRuntime()
        ? detail(
            `model ${process.env.BZ_CHAT_MODEL?.trim() || "z-ai/glm-5.3-flash"} via ${process.env.BZ_CHAT_BASE_URL?.trim() || "Nous inference"}`,
            "connected — the model this deployment is configured with",
          )
        : detail(
            "no provider key on this deployment (BZ_CHAT_KEY)",
            "no provider key on this deployment — chat cannot answer here",
          ),
    },
    {
      id: "documents",
      label: "Documents, sheets and presentations",
      ok: true,
      detail: "render tools save versioned files to the Library",
    },
    ...(isLocalRuntime() ? [{
      id: "image",
      label: "Images from a sketch or a prompt",
      ok: artConfigured(),
      detail: !artConfigured()
        ? "no AI that makes pictures is connected"
        : managedHere()
          ? "through your BeeZilla account — pictures are part of the paid plans"
          : "through your own AI key, if its provider offers a picture model",
    }] : []),
    {
      id: "music",
      label: "Music generation",
      ok: musicConfigured(),
      detail: musicConfigured() && managedHere() && !has("BZ_ELEVEN_KEY")
        ? "through your BeeZilla account — music is part of the paid plans"
        : musicConfigured()
        ? detail(
            "ElevenLabs music_v2_5 through the generate_music tool",
            "connected — music can be produced here",
          )
        : detail(
            "BZ_ELEVEN_KEY is unset — music cannot be produced here",
            "no music provider on this deployment — music cannot be produced here",
          ),
    },
    {
      id: "search",
      label: "Live web search and page reading",
      // Whose search it is, in the app: their own key, or their BeeZilla account.
      ...(isLocalRuntime() ? { provider: searchProvider() } : {}),
      ok: searchAvailable(),
      detail: searchNeedsReconnect()
        ? "your BeeZilla sign-in on this computer has expired — open Settings and reconnect"
        : searchAvailable()
        ? detail(
            "Brave search behind /api/search, pages read server-side",
            "connected — live search and server-side page reading",
          )
        : detail(
            "BZ_BRAVE_KEY is unset — search will refuse rather than guess",
            "no search provider on this deployment — search will refuse rather than guess",
          ),
    },
    {
      id: "transcription",
      label: "Speech to text",
      ok: has("BZ_CHAT_KEY"),
      detail: has("BZ_CHAT_KEY")
        ? detail(
            "rides the chat key (BZ_ASR_MODEL)",
            "connected — speech is transcribed here",
          )
        : detail("needs BZ_CHAT_KEY", "needs the chat provider"),
    },
    {
      id: "voice",
      label: "Spoken replies",
      ok: has("BZ_CHAT_KEY"),
      detail: has("BZ_CHAT_KEY")
        ? detail(
            `audio lane ${voiceModelNow()}${voiceGone() ? ", not available at the provider: answers are written" : ""}`,
            "spoken replies in one voice",
          )
        : detail("needs BZ_CHAT_KEY", "needs the chat provider"),
    },
    {
      id: "browser",
      label: "Headless browser for hard pages",
      ok: browserAvailable(),
      detail: browserAvailable()
        ? detail("Hyperbrowser available", "a headless browser is available for hard pages")
        : detail("plain fetch only", "plain page fetch only"),
    },
    {
      id: "three_d",
      label: "3D model generation",
      ok: threeDConfigured(),
      detail: threeDConfigured()
        ? "configured"
        : detail("no 3D provider key", "no 3D provider on this deployment"),
    },
    // Whether THIS server can let desktop apps in. The app itself lets nobody in, so it says nothing.
    ...(isLocalRuntime() ? [] : [{
      id: "desktop_connect",
      label: "Desktop app connection (managed inference)",
      ok: Boolean(signingSecret()),
      detail: signingSecret()
        ? detail(
            "mints short-lived bz1 tokens; provider key stays server-side",
            "connected — desktop sessions get short-lived tokens, the provider key stays server-side",
          )
        : detail(
            "BZ_INFERENCE_SIGNING_KEY is unset — the desktop will get 503 not_configured",
            "not configured — the desktop app cannot connect here yet",
          ),
    }]),
  ];

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    capabilities,
    tools,
  };
});
