/**
 * /api/buzzy/code — Code Monkey's workshop (src/lib/buzzy/codeMonkey.server.ts).
 *
 *   GET  /api/buzzy/code                → { projects: [...] } the person's coding projects
 *   GET  /api/buzzy/code?job=<id>       → one project: result card, slices, proof, questions
 *   POST /api/buzzy/code                → { action: "tick", jobId } the poll: moves the project
 *                                         along and answers with the same project shape as GET
 *                                       → { action: "start", card, slices, words?, budgetDollars?, minStakes? }
 *                                       → { action: "answer", jobId, callId, text }
 *                                       → { action: "looks-right", jobId, slice }
 *                                       → { action: "not-yet", jobId, slice, text }
 *                                       → { action: "add-budget", jobId, dollars }
 *
 * In Lockdown a tick only reads (and says so in `paused`), and every other action is refused.
 *
 * GET is a read and a read only: a poll must never release a slice, open a review
 * mission (which is spend), move a mission or count money. Every bit of movement lives
 * in POST { action: "tick" }, which is what the workshop page polls.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { advanceCodeProject, startCodeProject, readCodeProject, ownerActs, listCodeProjects } from "./codeMonkey.server";
import type { Stakes } from "./codeMonkey";
import { LOCKDOWN_CODE, LOCKDOWN_WHERE, lockdownNow } from "./lockdown";

/** The agents that build use their own AI providers, so in Lockdown nothing new is handed to them. */
const LOCKDOWN_SAYS = `Lockdown is on, so nothing new goes to the agents that build. What they already have, they may go on with. ${LOCKDOWN_WHERE}`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const MAX_BODY_BYTES = 64 * 1024;

// Matches art.nitro.ts: h3 hands us node headers, and the auth helper wants a Headers.
function headersFromEvent(event: any): Headers {
  const rawHeaders = event.node?.req?.headers ?? event.req?.headers;
  if (rawHeaders instanceof Headers) return rawHeaders;
  const init: [string, string][] = Object.entries(
    (rawHeaders ?? {}) as Record<string, string | string[] | undefined>,
  ).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]);
  return new Headers(init);
}

export default defineEventHandler(async (event) => {
  const method = getMethod(event);
  const user = await getSessionUserFromHeaders(headersFromEvent(event));
  if (!user) return json(401, { error: "Sign in required", code: "signed_out" });
  const sql = await getSql();
  const fullPath = event.path ?? "";
  const params = new URLSearchParams(fullPath.includes("?") ? fullPath.slice(fullPath.indexOf("?") + 1) : "");

  if (method === "GET") {
    const jobId = params.get("job");
    if (!jobId) return json(200, { ok: true, projects: await listCodeProjects(sql, user.id) });
    const project = await readCodeProject(sql, user.id, jobId);
    if (!project) return json(404, { error: "No such coding project", code: "not_found" });
    return json(200, { ok: true, project });
  }
  if (method !== "POST") return json(405, { error: "method not allowed" });

  let body: Record<string, unknown>;
  try {
    const raw = await event.req.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: "Too big", code: "too_big" });
    body = JSON.parse(raw || "{}");
  } catch {
    return json(400, { error: "Bad JSON", code: "bad_request" });
  }
  const action = String(body.action || "");
  const jobId = String(body.jobId || "");

  if (action === "tick") {
    // The workshop's poll. Progression is a write — new review missions are spend — so it
    // is reached here and never from GET.
    if (!jobId) return json(400, { error: "jobId is required", code: "bad_request" });
    const locked = await lockdownNow(sql, user.id);
    const project = locked ? await readCodeProject(sql, user.id, jobId) : await advanceCodeProject(sql, user.id, jobId);
    if (!project) return json(404, { error: "No such coding project", code: "not_found" });
    return json(200, { ok: true, project, ...(locked ? { paused: LOCKDOWN_SAYS } : {}) });
  }
  if (await lockdownNow(sql, user.id)) return json(403, { ok: false, error: LOCKDOWN_SAYS, code: LOCKDOWN_CODE });
  if (action === "start") {
    // One mode's reading of the request, when the caller already has it: the card is
    // raised to it and never lowered (startCodeProject). A caller that has no reading
    // leaves the field out and the card settles its own stakes, exactly as before.
    // A value that is not a tier is a caller bug: refuse it rather than silently drop it.
    const minStakes = body.minStakes;
    if (minStakes !== undefined && minStakes !== null && minStakes !== "play" && minStakes !== "product" && minStakes !== "critical") {
      return json(400, { error: "minStakes must be play, product or critical", code: "bad_request" });
    }
    const r = await startCodeProject(sql, user.id, {
      card: body.card,
      slices: body.slices,
      words: typeof body.words === "string" ? body.words.slice(0, 4000) : undefined,
      budgetDollars: body.budgetDollars,
      minStakes: (minStakes ?? null) as Stakes | null,
      companyId: typeof body.companyId === "string" ? body.companyId : null,
    });
    return r.ok ? json(200, r) : json(422, r);
  }
  const owner = user.email || "owner";
  if (action === "add-budget") {
    // The owner's own tap is the only way a budget grows.
    const r = await ownerActs(sql, user.id, jobId, { kind: "add-budget", dollars: Number(body.dollars) }, owner);
    return json(r.ok ? 200 : r.error === "not_found" ? 404 : 400, r);
  }
  if (action === "answer") {
    const r = await ownerActs(sql, user.id, jobId, { kind: "answer", callId: String(body.callId || ""), text: String(body.text || "") }, owner);
    return json(r.ok ? 200 : r.error === "not_found" ? 404 : 400, r);
  }
  if (action === "looks-right" || action === "not-yet") {
    const sliceKey = String(body.slice || "");
    const r = await ownerActs(
      sql,
      user.id,
      jobId,
      action === "looks-right" ? { kind: "looks-right", sliceKey } : { kind: "not-yet", sliceKey, text: String(body.text || "") },
      owner,
    );
    return json(r.ok ? 200 : r.error === "not_found" ? 404 : 409, r);
  }
  return json(400, { error: "Unknown action", code: "bad_request" });
});
