import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { isIP } from "node:net";
import { join } from "node:path";
import { CONNECT_UNAVAILABLE } from "./bridge-routes.mjs";
import { connectPage, loginPage, logsPage, messagePage, safeNext, setupPage } from "./pages.mjs";
import { acceptsHtml, responseHeaders, SESSION_COOKIES, upgradeReply } from "./proxy.mjs";
import { CHECK_FINGERPRINT, loopbackHost } from "./tls.mjs";

const DAY = 86_400;
const BODY_LIMIT = 16 * 1024;
const NO_CACHE = { "cache-control": "no-store" };
const CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function authority(value) {
  if (typeof value !== "string" || !/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(value)) return null;
  try {
    // Preserve an explicitly supplied port even if it is HTTP's default.
    new URL("http://" + value);
    return value.toLowerCase();
  } catch {
    return null;
  }
}

function rightmost(value) {
  return typeof value === "string" ? value.split(",").at(-1).trim() : "";
}

function getContext(req, { trustProxy, publicOrigin, publicHosts }) {
  const peer = req.socket.remoteAddress ?? "";
  const trusted = trustProxy && loopbackHost(peer);
  const forwardedProto = trusted ? rightmost(req.headers["x-forwarded-proto"]) : "";
  const scheme = /^(http|https)$/.test(forwardedProto) ? forwardedProto : req.socket.encrypted ? "https" : "http";
  const forwardedHost = trusted ? rightmost(req.headers["x-forwarded-host"]) : "";
  const host = authority(forwardedHost || req.headers.host);
  if (!host || (publicHosts.length && !publicHosts.includes(host))) return null;
  const origin = new URL(scheme + "://" + host).origin;
  // The immediate proxy is the only trusted hop. A client's earlier XFF
  // entries are unverified and must not become its throttle or audit identity.
  const forwardedIp = trusted ? rightmost(req.headers["x-forwarded-for"]) : "";
  const clientIp = isIP(forwardedIp) ? forwardedIp : peer;
  return { origin, publicOrigin: publicOrigin ?? origin, clientIp, secure: scheme === "https" };
}

function sameOrigin(req, origin) {
  if (req.headers.origin !== undefined) return req.headers.origin === origin;
  return req.headers["sec-fetch-site"] === "same-origin";
}

function send(req, res, status, type, body, headers = {}) {
  res.writeHead(status, responseHeaders({
    ...NO_CACHE, "content-type": type, "content-length": Buffer.byteLength(body), ...headers,
  }));
  res.end(req.method === "HEAD" ? undefined : body);
}

const html = (req, res, status, body, headers) => send(req, res, status, "text/html; charset=utf-8", body, headers);
const json = (req, res, status, body) => send(req, res, status, "application/json; charset=utf-8", JSON.stringify(body));

function redirect(res, status, location, headers = {}) {
  res.writeHead(status, responseHeaders({ ...NO_CACHE, "content-length": 0, location, ...headers }));
  res.end();
}

function deny(req, res, path) {
  if (req.method === "GET" && acceptsHtml(req)) {
    return redirect(res, 302, "/_bz/login?next=" + encodeURIComponent(safeNext(path)));
  }
  return json(req, res, 401, { ok: false, code: "signin_required" });
}

function sessionCookie(secure, id = "") {
  const name = SESSION_COOKIES[Number(secure)];
  return name + "=" + id + "; HttpOnly; Path=/; SameSite=Lax; Max-Age=" + (id ? 30 * DAY : 0)
    + (secure ? "; Secure" : "");
}

function readSessionId(req, secure) {
  const name = SESSION_COOKIES[Number(secure)];
  for (const entry of (req.headers.cookie ?? "").split(";")) {
    const eq = entry.indexOf("=");
    if (eq !== -1 && entry.slice(0, eq).trim() === name) return entry.slice(eq + 1).trim();
  }
  return "";
}

function requestPath(req, origin) {
  const raw = req.url;
  if (!raw?.startsWith("/") || raw.startsWith("//") || /[\\\x00-\x20\x7f]/.test(raw)) return null;
  try { return new URL(raw, origin); } catch { return null; }
}

async function readBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > BODY_LIMIT) {
      req.resume();
      throw Object.assign(new Error("Send a shorter request."), { status: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length).toString("utf8");
}

export function createGatewayServer({
  root, owner, bridge, proxy, log = () => {}, logTail = () => "", isReady = () => true,
  publicOrigin, publicHosts = [], trustProxy = false, tls,
}) {
  const publicFiles = new Map([
    ["/_bz/static/bee.png", [join(root, "public/buzzy/brand/revision6_expressions_16-smiling.png"), "image/png"]],
    ["/_bz/static/setup.js", [new URL("./setup.js", import.meta.url), "application/javascript; charset=utf-8"]],
    ["/_bz/static/connect.js", [new URL("./connect.js", import.meta.url), "application/javascript; charset=utf-8"]],
    ["/_bz/bridge.js", [new URL("./bridge.js", import.meta.url), "application/javascript; charset=utf-8"]],
  ]);
  const config = { publicOrigin, publicHosts, trustProxy };

  // Check the throttle at admission, after previous attempts have recorded
  // their result. A concurrent burst cannot queue unlimited scrypt requests
  // or race past the per-IP and global thresholds.
  let attempts = Promise.resolve();
  let queued = 0;

  function setupDocument(params) {
    const selfSigned = tls?.selfSigned();
    return setupPage({
      ...params, fingerprint: selfSigned ? tls.fingerprint() : undefined,
      fingerprintHint: selfSigned ? CHECK_FINGERPRINT : undefined,
    });
  }

  const loginDocument = (params) => loginPage({ ...params, notice: tls?.notice() });

  function authRequest(req, res, ctx, url, setup, form) {
    const next = safeNext(form?.get("next") ?? url.searchParams.get("next"));
    const page = setup ? setupDocument : loginDocument;
    const ip = ctx.clientIp;
    function throttled(ms) {
      const retryAfterSec = Math.ceil(ms / 1000);
      return html(req, res, 429, page({ next, retryAfterSec, error: "Too many attempts. Wait and try again." }),
        { "retry-after": retryAfterSec });
    }
    if (queued >= 30) return throttled(1000);
    queued++;
    const attempt = attempts.then(async () => {
      if (res.destroyed) return;
      if (setup && owner.hasOwner()) return notFound(req, res);
      const limit = owner.throttle.check(ip);
      if (!limit.allowed) return throttled(limit.retryAfterMs);
      const details = { password: form.get("password"), ip, userAgent: req.headers["user-agent"] };
      let error;
      let session;
      if (setup) {
        try {
          session = await owner.completeSetup({ ...details, code: form.get("code") });
        } catch (err) {
          if (err.code === "owner_exists") return notFound(req, res);
          if (!["invalid_code", "code_expired", "invalid_password"].includes(err.code)) throw err;
          error = err.message;
        }
      } else {
        session = await owner.signIn(details);
      }
      owner.throttle.record(ip, Boolean(session));
      if (!setup) owner.audit(session ? "sign-in-succeeded" : "sign-in-failed", { ip, ok: Boolean(session) });
      else if (!session) owner.audit("setup-failed", { ip, ok: false });
      if (!session) {
        const wait = owner.throttle.check(ip).retryAfterMs;
        const retryAfterSec = Math.ceil(wait / 1000);
        const headers = retryAfterSec ? { "retry-after": retryAfterSec } : {};
        return html(req, res, 401, page({ next, error: error ?? "The owner password is incorrect. Try again.", retryAfterSec }), headers);
      }
      redirect(res, 303, setup ? "/buzzy/talk" : next, { "set-cookie": sessionCookie(ctx.secure, session.id) });
    }).finally(() => queued--);
    attempts = attempt.catch(() => {});
    return attempt;
  }

  function notFound(req, res) {
    return html(req, res, 404, messagePage({ status: 404, body: "Check the address and try again." }));
  }

  async function route(req, res) {
    const isGet = req.method === "GET" || req.method === "HEAD";
    // The service health probe uses a bare loopback address even when every
    // browser route is restricted to named public hosts.
    if (req.method === "GET" && req.url === "/_bz/health") return json(req, res, 200, { ok: isReady() });
    const ctx = getContext(req, config);
    if (!ctx) {
      const address = publicOrigin ?? publicHosts.join(", ");
      return html(req, res, 421, messagePage({
        title: "Use the configured BeeZilla address",
        body: address ? "Open BeeZilla at " + address + "." : "Check the server address and try again.",
        status: 421,
      }));
    }
    const url = requestPath(req, ctx.origin);
    if (!url) return json(req, res, 400, { ok: false, code: "invalid_path" });
    const path = url.pathname;
    if (CHANGING.has(req.method) && !sameOrigin(req, ctx.origin)) {
      return json(req, res, 403, { ok: false, code: "cross_site" });
    }
    if (isGet && publicFiles.has(path)) {
      const [file, type] = publicFiles.get(path);
      return send(req, res, 200, type, await readFile(file));
    }

    if (path === "/_bz/setup" || path === "/_bz/login") {
      const setup = path === "/_bz/setup";
      if (setup && owner.hasOwner()) return notFound(req, res);
      if (isGet) return html(req, res, 200, setup ? setupDocument() : loginDocument({ next: url.searchParams.get("next") }));
      if (req.method !== "POST") return notFound(req, res);
      if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
        return json(req, res, 415, { ok: false, error: "Submit the BeeZilla sign-in form." });
      }
      return authRequest(req, res, ctx, url, setup, new URLSearchParams(await readBody(req)));
    }

    const id = readSessionId(req, ctx.secure);
    if (path === "/_bz/logout") {
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        return json(req, res, 405, { ok: false, code: "method_not_allowed" });
      }
      if (owner.verifySession(id)) {
        owner.endSession(id);
        owner.audit("signed-out", { ip: ctx.clientIp });
      }
      return redirect(res, 303, "/_bz/login", { "set-cookie": sessionCookie(ctx.secure) });
    }

    const bridgeRoute = /^\/_bz\/bridge\/([a-z]+)\/([a-zA-Z]+)$/.exec(path);
    const ownerPage = path === "/_bz/connect" || path === "/_bz/logs";
    if ((path === "/_bz" || path.startsWith("/_bz/")) && !bridgeRoute && !ownerPage) {
      return notFound(req, res);
    }
    ctx.session = owner.verifySession(id);
    if (!ctx.session) return deny(req, res, req.url);
    if (bridgeRoute) {
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        return json(req, res, 405, { ok: false, code: "method_not_allowed" });
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
        return json(req, res, 415, { ok: false, error: "Send JSON for this BeeZilla action." });
      }
      const body = await readBody(req);
      let payload;
      try {
        payload = body ? JSON.parse(body) : null;
      } catch {
        return json(req, res, 400, { ok: false, error: "Send valid JSON for this BeeZilla action." });
      }
      ctx.sessionKey = createHash("sha256").update(id).digest("hex");
      return json(req, res, 200, await bridge.handle(bridgeRoute[1], bridgeRoute[2], payload, ctx));
    }
    if (ownerPage) {
      if (!isGet) return notFound(req, res);
      return html(req, res, 200, path === "/_bz/logs" ? logsPage(logTail()) : connectPage(CONNECT_UNAVAILABLE));
    }

    return proxy.handle(req, res, ctx);
  }

  const createListener = tls?.enabled ? createHttpsServer : createServer;
  const server = createListener({ ...tls?.options(), headersTimeout: 30_000, requestTimeout: 0, keepAliveTimeout: 65_000 }, (req, res) => {
    if (tls?.hsts()) res.setHeader("strict-transport-security", "max-age=31536000");
    route(req, res).catch((err) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      if (err.status === 413) {
        res.setHeader("connection", "close");
        return json(req, res, 413, { ok: false, error: err.message });
      }
      if (err.code === "owner_unreadable") {
        log(err.message);
        return html(req, res, 503, messagePage({ title: "Owner credentials need attention", body: err.message, status: 503 }));
      }
      log("BeeZilla could not complete a gateway request.");
      return json(req, res, 500, { ok: false, code: "gateway_error" });
    });
  });
  server.maxHeadersCount = 100;
  server.on("clientError", (err, socket) => {
    if (err.code === "ECONNRESET" || !socket.writable) return socket.destroy();
    // Node's default parser error response cannot add the gateway headers.
    upgradeReply(socket, err.code === "HPE_HEADER_OVERFLOW" ? 431 : 400, { connection: "close" });
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const reject = (status) => upgradeReply(socket, status, { connection: "close" });
    try {
      const ctx = getContext(req, config);
      if (!ctx) return reject(421);
      const url = requestPath(req, ctx.origin);
      if (!url) return reject(400);
      if (!sameOrigin(req, ctx.origin)) return reject(403);
      if (url.pathname === "/_bz" || url.pathname.startsWith("/_bz/")) return reject(404);
      ctx.session = owner.verifySession(readSessionId(req, ctx.secure));
      if (!ctx.session) return reject(401);
      ctx.hsts = tls?.hsts();
      proxy.handleUpgrade(req, socket, head, ctx);
    } catch {
      log("BeeZilla could not complete a WebSocket upgrade.");
      reject(503);
    }
  });
  return server;
}
