/**
 * /api/buzzy/sync — "the cloud comes down; this computer stays here" (cloudSync.ts).
 *
 * Its own handler (registered before the /api/buzzy/** wildcard in vite.config.ts), like
 * openBoards.nitro.ts, so everything about what moves between the cloud and a computer is here.
 *
 * On the website (the cloud):
 *   POST /device/start            a computer asks for a link code (nobody signed in yet)
 *   POST /device/key              the computer collects its key once the person said yes
 *   GET  /device/status           (key) which account, and its privacy mode
 *   POST /device/unlink           (key) the computer unlinks itself
 *   GET  /pull?kind&s&k           (key) the person's rows changed since the computer's cursor
 *   GET  /file/:id                (key) a file's bytes
 *   PUT  /file                    (key) a file the person pushed
 *   POST /push                    (key) rows the person pushed
 *   GET  /link-code?code=         (signed in) what computer is asking
 *   POST /approve                 (signed in) the person's yes, with `confirm: true`
 *   GET  /status                  (signed in) the words and the linked computers
 *   POST /devices/:id/unlink      (signed in) Unlink, with `confirm: true`
 *
 * In the BeeZilla app on a computer (BZ_RUNTIME=local), all signed in:
 *   GET  /status                  linked or not, what is only here, what changed in both places
 *   POST /link, /link/check       link this computer; did they say yes yet
 *   POST /unlink                  with `confirm: true`
 *   POST /pull                    bring things down now
 *   POST /push                    push what they chose — refused without `confirm: true`
 *   POST /resolve                 keep this computer's version, or take the cloud's
 *   GET  /cloud-file/:id          a file named by its cloud number: fetched once, then shown
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql, type Sql } from "@/lib/db";
import { modeWhere } from "./appMode";
import { CLOUD_COMES_DOWN, NEVER_OVERWRITTEN, isLocalRuntime } from "./cloudSync";
import { CONSUMER_ORIGIN } from "@/lib/product-hosts";
import {
  FILE_MAX_BYTES, approveLinkCode, collectDeviceKey, describeLinkCode, deviceOf, deviceStatus, fileForDevice, listDevices,
  pullPage, receiveFile, receiveRows, startLinkCode, unlinkDevice,
} from "./cloudSyncCloud";
import { MODE_NAMES, readMode } from "./openBoards";
import {
  checkLink, cloudFileHere, ensureCloudPuller, linkStatus, pullNow, pushUnits, resolveConflict, startLink, unlink,
} from "./cloudSyncLocal";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Matches openBoards.nitro.ts: h3 hands us node headers in dev, and the auth helper wants a Headers.
function headersFromEvent(event: any): Headers {
  const raw = event.req?.headers ?? event.node?.req?.headers;
  if (raw instanceof Headers) return raw;
  const init: [string, string][] = Object.entries((raw ?? {}) as Record<string, string | string[] | undefined>)
    .map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]);
  return new Headers(init);
}

/** This site's own address as the visitor reached it (behind Railway's proxy too). */
function originOf(h: Headers): string {
  const host = (h.get("x-forwarded-host") || h.get("host") || "").split(",")[0]!.trim();
  const proto = (h.get("x-forwarded-proto") || "").split(",")[0]!.trim() || (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https");
  return host ? `${proto}://${host}` : CONSUMER_ORIGIN;
}

const bearer = (h: Headers) => {
  const m = /^Bearer\s+(\S+)$/i.exec(h.get("authorization") ?? "");
  return m ? m[1]! : null;
};

async function body(event: any): Promise<Record<string, unknown>> {
  try {
    const b = await event.req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? b : {};
  } catch {
    return {};
  }
}

/** Which mode this side is in, and that the other side keeps its own. Nothing on the website until a computer is linked. */
async function modeOnPage(sql: Sql, userId: string): Promise<{ mode?: { name: string; says: string; link?: { label: string; url: string } } }> {
  const where = await modeWhere(sql, userId);
  if (!where) return {};
  try { return { mode: { name: MODE_NAMES[(await readMode(sql, userId)).mode], says: where.says, ...(where.link ? { link: where.link } : {}) } }; }
  catch { return {}; } // a mode that can't be read isn't named
}

const status = (r: { ok: boolean; status?: number }) => (r.ok ? 200 : r.status ?? 400);

export default defineEventHandler(async (event) => {
  const method = getMethod(event);
  const full = event.path ?? "";
  const path = (full.split("?")[0] ?? "").replace(/\/+$/, "");
  const rest = /^\/api\/buzzy\/sync(?:\/(.*))?$/.exec(path);
  if (!rest) return json(404, { ok: false, error: "Not found", code: "not_found" });
  const which = rest[1] ?? "";
  const query = new URLSearchParams(full.split("?")[1] ?? "");
  const h = headersFromEvent(event);
  const sql = await getSql();

  // ── The app on a computer ──────────────────────────────────────────────
  if (isLocalRuntime()) {
    ensureCloudPuller();
    const user = await getSessionUserFromHeaders(h);
    if (!user) return json(401, { ok: false, error: "Sign in required", code: "signed_out" });
    if (which === "status" && method === "GET") return json(200, { ...(await linkStatus(sql, user.id)), ...(await modeOnPage(sql, user.id)) });
    if (which === "link" && method === "POST") {
      const r = await startLink(sql, user.id, {}, (await body(event)).name);
      return json(status(r), r);
    }
    if (which === "link/check" && method === "POST") return json(200, await checkLink(sql, user.id));
    if (which === "unlink" && method === "POST") {
      if ((await body(event)).confirm !== true) return json(400, { ok: false, code: "confirm_required", error: "Unlinking needs your yes." });
      const r = await unlink(sql, user.id);
      return json(status(r), r);
    }
    if (which === "pull" && method === "POST") {
      const r = await pullNow(sql, user.id);
      return json(status(r), r);
    }
    if (which === "push" && method === "POST") {
      // The Cloud page's Push button, after its "Push this to the cloud?" question. The page
      // sends confirm: true only from that question's Yes; pushUnits refuses anything else.
      const b = await body(event);
      const r = await pushUnits(sql, user.id, b.items, { confirm: b.confirm, force: b.force });
      return json(status(r), r);
    }
    if (which === "resolve" && method === "POST") {
      const b = await body(event);
      const r = await resolveConflict(sql, user.id, b.kind, b.key, b.keep);
      return json(status(r), r);
    }
    const cf = /^cloud-file\/(\d{1,15})$/.exec(which);
    if (cf && (method === "GET" || method === "HEAD")) {
      const r = await cloudFileHere(sql, user.id, cf[1]);
      if (!r.ok) return json(r.status, r);
      return new Response(null, { status: 302, headers: { location: `/api/buzzy/assets/${r.localId}`, "cache-control": "no-store" } });
    }
    return json(404, { ok: false, error: "Not here: this is the BeeZilla app on a computer.", code: "not_found" });
  }

  // ── The website: a computer, with its key ──────────────────────────────
  if (which === "device/start" && method === "POST") {
    return json(200, await startLinkCode(sql, { deviceName: (await body(event)).name, origin: originOf(h) }));
  }
  if (which === "device/key" && method === "POST") {
    const r = await collectDeviceKey(sql, (await body(event)).deviceCode);
    return json(status(r), r);
  }
  const keyed = ["device/status", "device/unlink", "pull", "push"].includes(which) || which === "file" || /^file\/\d{1,15}$/.test(which);
  if (keyed) {
    const device = await deviceOf(sql, bearer(h));
    if (!device) return json(401, { ok: false, error: "This computer isn't linked (or was unlinked on the website).", code: "unlinked" });
    if (which === "device/status" && method === "GET") return json(200, await deviceStatus(sql, device));
    if (which === "device/unlink" && method === "POST") {
      await unlinkDevice(sql, device.userId, device.id);
      return json(200, { ok: true });
    }
    if (which === "pull" && method === "GET") {
      try {
        const r = await pullPage(sql, device, query.get("kind"), { s: query.get("s") ?? "", k: query.get("k") ?? "" });
        return json(status(r), r);
      } catch (e) {
        // Nothing handed out rather than a guess: the computer asks again next round.
        if ((e as { code?: string }).code === "busy") return json(503, { ok: false, code: "busy", error: (e as Error).message });
        throw e;
      }
    }
    const f = /^file\/(\d{1,15})$/.exec(which);
    if (f && method === "GET") {
      const file = await fileForDevice(sql, device, f[1]);
      if (!file) return json(404, { ok: false, error: "No such file on this account.", code: "not_found" });
      const bytes = new Uint8Array(file.body);
      return new Response(bytes as unknown as BodyInit, {
        status: 200,
        headers: {
          "content-type": file.content_type || "application/octet-stream",
          "x-bz-filename": encodeURIComponent(file.filename),
          "x-bz-sha256": file.sha256,
          "content-length": String(bytes.byteLength),
          "cache-control": "no-store",
        },
      });
    }
    if (which === "file" && method === "PUT") {
      const declared = Number(h.get("content-length") ?? 0);
      if (declared > FILE_MAX_BYTES) return json(413, { ok: false, code: "too_big", error: `That file is over ${FILE_MAX_BYTES / 1048576} MB.` });
      const bytes = new Uint8Array(await event.req.arrayBuffer());
      const dec = (v: string | null) => { try { return decodeURIComponent(v ?? ""); } catch { return ""; } };
      const r = await receiveFile(sql, device, {
        sha256: h.get("x-bz-sha256"), filename: dec(h.get("x-bz-filename")), relPath: dec(h.get("x-bz-rel-path")),
        contentType: h.get("x-bz-content-type"), sessionId: h.get("x-bz-session-id"), jobId: h.get("x-bz-job-id"),
      }, bytes);
      return json(status(r), r);
    }
    if (which === "push" && method === "POST") {
      const b = await body(event);
      const r = await receiveRows(sql, device, b.rows, b.force === true);
      if (!Array.isArray(r)) return json(r.status, r);
      return json(200, { ok: true, results: r });
    }
    return json(405, { ok: false, error: "Not that way.", code: "method_not_allowed" });
  }

  // ── The website: the person, signed in ─────────────────────────────────
  const user = await getSessionUserFromHeaders(h);
  if (!user) return json(401, { ok: false, error: "Sign in required", code: "signed_out" });
  if (which === "status" && method === "GET") {
    return json(200, { ok: true, local: false, words: { cloud: CLOUD_COMES_DOWN, neverOverwritten: NEVER_OVERWRITTEN }, devices: await listDevices(sql, user.id), ...(await modeOnPage(sql, user.id)) });
  }
  if (which === "link-code" && method === "GET") {
    const r = await describeLinkCode(sql, query.get("code"));
    return json(status(r), r);
  }
  if (which === "approve" && method === "POST") {
    const r = await approveLinkCode(sql, user, await body(event));
    return json(status(r), r);
  }
  const un = /^devices\/(dev_[a-f0-9]{24})\/unlink$/.exec(which);
  if (un && method === "POST") {
    if ((await body(event)).confirm !== true) return json(400, { ok: false, code: "confirm_required", error: "Unlinking needs your yes." });
    const done = await unlinkDevice(sql, user.id, un[1]!);
    return json(done ? 200 : 404, done ? { ok: true } : { ok: false, code: "not_found", error: "No such computer on your account." });
  }
  return json(404, { ok: false, error: "Not found", code: "not_found" });
});
