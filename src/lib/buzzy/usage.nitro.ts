/**
 * /api/buzzy/usage — the person's own usage history, and its export (CR-67, #745).
 *
 *   GET /api/buzzy/usage                 → daily totals + the newest rows (JSON)
 *   GET /api/buzzy/usage?from=&to=&limit=&offset=
 *   GET /api/buzzy/usage/export.csv      → exactly those rows as CSV
 *
 * Access is the wallet pattern (wallet.nitro.ts): the account comes from the verified
 * session cookie and from nowhere else. There is no `userId` parameter, and a request
 * that supplies one is answered from the session anyway — a person sees their own rows
 * or none.
 *
 * Numbers only, always: the ledger has no column that can hold a message, so nothing
 * this endpoint returns can carry one.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { myUsageCsv, myUsageHistory, type UsageWindow } from "./usageLedger";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function headersFromEvent(event: any): Headers {
  const rawHeaders = event.node?.req?.headers ?? event.req?.headers;
  if (rawHeaders instanceof Headers) return rawHeaders;
  const init: [string, string][] = Object.entries(
    (rawHeaders ?? {}) as Record<string, string | string[] | undefined>,
  ).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]);
  return new Headers(init);
}

/** `?from=2026-01-01&to=2026-02-01&limit=50&offset=0` — anything unparsable is ignored. */
function windowFromQuery(qs: string): UsageWindow {
  const q = new URLSearchParams(qs);
  const date = (k: string) => {
    const v = (q.get(k) ?? "").trim();
    if (!v) return null;
    const t = new Date(v);
    return Number.isNaN(t.getTime()) ? null : t.toISOString();
  };
  const num = (k: string) => {
    // Missing must stay undefined, not become 0: Number("") is 0, and a 0 limit
    // would clamp to a one-row page instead of the 200-row default (#778).
    const raw = q.get(k);
    if (raw === null || raw.trim() === "") return undefined;
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 ? Math.trunc(v) : undefined;
  };
  return { from: date("from"), to: date("to"), limit: num("limit"), offset: num("offset") };
}

export default defineEventHandler(async (event: any) => {
  const method = getMethod(event);
  if (method !== "GET" && method !== "HEAD") {
    return json(405, { ok: false, error: "Use GET", code: "method_not_allowed" });
  }

  const user = await getSessionUserFromHeaders(headersFromEvent(event));
  if (!user) return json(401, { ok: false, error: "Sign in required", code: "signed_out" });

  const fullPath = event.path ?? "";
  const qs = fullPath.includes("?") ? fullPath.slice(fullPath.indexOf("?") + 1) : "";
  const path = fullPath.split("?")[0] ?? "";
  const rest = path.replace(/^\/api\/buzzy\/usage\/?/, "").split("/").filter(Boolean);
  const wantsCsv = rest[0] === "export.csv" || rest[0] === "usage.csv" || rest[0] === "export";

  const sql = await getSql();
  const window = windowFromQuery(qs);

  try {
    if (wantsCsv) {
      const body = await myUsageCsv(sql, user.id, window);
      const stamp = new Date().toISOString().slice(0, 10);
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="beezilla-usage-${stamp}.csv"`,
          "cache-control": "no-store",
        },
      });
    }
    const history = await myUsageHistory(sql, user.id, window);
    return json(200, {
      ok: true,
      // Named so the screen can say what it is showing without guessing.
      currency: "usd",
      from: history.from,
      to: history.to,
      limit: history.limit,
      offset: history.offset,
      totals: history.totals,
      days: history.days,
      entries: history.entries,
      export: "/api/buzzy/usage/export.csv" + (qs ? `?${qs}` : ""),
      note: "Model calls and capability uses for this account only. Numbers only — no message text is kept.",
    });
  } catch (err) {
    // A ledger that cannot be read must say so, not answer zero: "0 tokens" is a claim
    // about the person's spend and a broken query is not evidence for it.
    console.error("[buzzy/usage] could not read the usage ledger:", err instanceof Error ? err.message : err);
    return json(503, { ok: false, error: "Usage history is unavailable right now", code: "usage_unavailable" });
  }
});
