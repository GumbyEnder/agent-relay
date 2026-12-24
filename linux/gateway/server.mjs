import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { isIP } from "node:net";
import { join } from "node:path";
import { clientIpGroup } from "./client-ip.mjs";
import { connectPage, loginPage, logsPage, messagePage, safeNext, setupPage } from "./pages.mjs";
import { acceptsHtml, responseHeaders, SESSION_COOKIES, DEVICE_COOKIES, upgradeReply } from "./proxy.mjs";
import { CHECK_FINGERPRINT, loopbackHost } from "./tls.mjs";

const DAY = 86_400;
const BODY_LIMIT = 16 * 1024;
const BODY_DEADLINE = 10_000;
const GUEST_IDLE = 30_000;
const PROXY_IDLE = 600_000;
const MAX_CONNECTIONS = 2048;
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

const headerDigest = (value) => createHash("sha256").update(value).digest();

function getContext(req, { trustProxy, proxySecret, publicOrigin, publicHosts }) {
  const peer = req.socket.remoteAddress ?? "";
  const supplied = req.headers["x-beezilla-proxy"];
  const trusted = trustProxy && loopbackHost(peer) && (!proxySecret
    || (typeof supplied === "string" && timingSafeEqual(headerDigest(supplied), proxySecret)));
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
const hasBody = (req) => Number(req.headers["content-length"]) > 0 || Boolean(req.headers["transfer-encoding"]);
function busy(req, res) {
  res.setHeader("connection", "close");
  return json(req, res, 503, { ok: false, code: "gateway_busy" });
}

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

function deviceCookie(secure, value) {
  return DEVICE_COOKIES[Number(secure)] + "=" + value
    + "; HttpOnly; Path=/; SameSite=Strict; Max-Age=" + (365 * DAY) + (secure ? "; Secure" : "");
}

function readCookie(req, name) {
  for (const entry of (req.headers.cookie ?? "").split(";")) {
    const eq = entry.indexOf("=");
    if (eq !== -1 && entry.slice(0, eq).trim() === name) return entry.slice(eq + 1).trim();
  }
  return "";
}

const readSessionId = (req, secure) => readCookie(req, SESSION_COOKIES[Number(secure)]);

function requestPath(req, origin) {
  const raw = req.url;
  // eslint-disable-next-line no-control-regex -- deliberate: an address with control bytes is turned down
  if (!raw?.startsWith("/") || raw.startsWith("//") || /[\\\x00-\x20\x7f]/.test(raw)) return null;
  try { return new URL(raw, origin); } catch { return null; }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;

    function cleanup() {
      clearTimeout(timer);
      req.off("data", data).off("end", end).off("error", aborted).off("aborted", aborted);
    }

    function rejectBody(status, message) {
      cleanup();
      req.pause();
      reject(Object.assign(new Error(message), { status }));
    }

    function data(chunk) {
      length += chunk.length;
      if (length > BODY_LIMIT) return rejectBody(413, "Send a shorter request.");
      chunks.push(chunk);
    }

    function end() {
      cleanup();
      resolve(Buffer.concat(chunks, length).toString("utf8"));
    }

    function aborted() {
      cleanup();
      reject(new Error("The request ended before the body arrived."));
    }

    const timer = setTimeout(() => rejectBody(408, "The request body did not arrive within ten seconds."), BODY_DEADLINE);
    req.on("data", data).once("end", end).once("error", aborted).once("aborted", aborted);
  });
}

function socketLimits(server, secure) {
  const peers = new Map();
  const sockets = new Map();
  const socketKey = (socket) => socket.remoteAddress + ":" + socket.remotePort + ":" + socket.localPort;

  function leave(state) {
    if (state.group === undefined) return;
    const count = peers.get(state.group) - 1;
    if (count) peers.set(state.group, count);
    else peers.delete(state.group);
    state.group = undefined;
  }

  function admit(state, ip) {
    const group = clientIpGroup(ip);
    if (state.group === group) return true;
    leave(state);
    const count = peers.get(group) ?? 0;
    if (count >= 64) return false;
    peers.set(group, count + 1);
    state.group = group;
    return true;
  }

  function reject(socket) {
    // Send the refusal before ending the stream. The net.Server limit is a
    // backstop while admitted sockets and refusal responses are closing.
    upgradeReply(socket, 503, { connection: "close", "content-length": 0 });
  }

  server.maxConnections = MAX_CONNECTIONS;
  server.setTimeout(GUEST_IDLE);
  server.on("connection", (socket) => {
    const key = socketKey(socket);
    const state = {};
    state.denied = sockets.size >= MAX_CONNECTIONS - 1 || !admit(state, socket.remoteAddress ?? "");
    sockets.set(key, state);
    socket.once("close", () => { leave(state); sockets.delete(key); });
    if (state.denied && !secure) reject(socket);
  });
  if (secure) server.on("secureConnection", (socket) => {
    if (sockets.get(socketKey(socket))?.denied) reject(socket);
  });

  return (socket, ip, signed = false) => {
    const state = sockets.get(socketKey(socket));
    if (state?.denied) return false;
    if (signed) {
      if (state) leave(state);
      socket.setTimeout(PROXY_IDLE);
    } else {
      if (state && !admit(state, ip)) return false;
      socket.setTimeout(GUEST_IDLE);
    }
    return true;
  };
}

export function createGatewayServer({
  root, owner, bridge, connect, proxy, log = () => {}, logTail = () => "", isReady = () => true,
  managedExpired = () => false,
  publicOrigin, publicHosts = [], trustProxy = false, proxySecret, tls,
}) {
  const publicFiles = new Map([
    ["/_bz/static/bee.png", [join(root, "public/buzzy/brand/revision6_expressions_16-smiling.png"), "image/png"]],
    ["/_bz/static/setup.js", [new URL("./setup.js", import.meta.url), "application/javascript; charset=utf-8"]],
    ["/_bz/static/connect.js", [new URL("./connect.js", import.meta.url), "application/javascript; charset=utf-8"]],
    ["/_bz/bridge.js", [new URL("./bridge.js", import.meta.url), "application/javascript; charset=utf-8"]],
  ]);
  const config = { publicOrigin, publicHosts, trustProxy, proxySecret: proxySecret && headerDigest(proxySecret) };

  // A guest backlog cannot hold the trusted-device slot. Recheck at execution
  // because other requests can fail while an admitted attempt is waiting.
  const guestQueue = { tail: Promise.resolve(), size: 0 };
  const deviceQueue = { tail: Promise.resolve(), size: 0 };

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
    const deviceId = setup ? null : owner.devices.verify(readCookie(req, DEVICE_COOKIES[Number(ctx.secure)]));
    const firstCheck = owner.throttle.check(ip, deviceId);
    if (!firstCheck.allowed) return throttled(firstCheck.retryAfterMs);
    const queue = owner.throttle.trustsDevice(deviceId) ? deviceQueue : guestQueue;
    if (queue.size >= 30) return throttled(1000);
    queue.size++;
    const attempt = queue.tail.then(async () => {
      if (res.destroyed) return;
      if (setup && owner.hasOwner()) return notFound(req, res);
      const limit = owner.throttle.check(ip, deviceId);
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
      owner.throttle.record(ip, Boolean(session), deviceId);
      if (!setup) owner.audit(session ? "sign-in-succeeded" : "sign-in-failed", { ip, ok: Boolean(session) });
      else if (!session) owner.audit("setup-failed", { ip, ok: false });
      if (!session) {
        const wait = owner.throttle.check(ip, deviceId).retryAfterMs;
        const retryAfterSec = Math.ceil(wait / 1000);
        const headers = retryAfterSec ? { "retry-after": retryAfterSec } : {};
        return html(req, res, 401, page({ next, error: error ?? "The owner password is incorrect. Try again.", retryAfterSec }), headers);
      }
      const cookies = [sessionCookie(ctx.secure, session.id)];
      const remembered = owner.devices.issue(owner.throttle.trustsDevice(deviceId) ? deviceId : undefined);
      if (remembered) cookies.push(deviceCookie(ctx.secure, remembered));
      redirect(res, 303, setup ? "/buzzy/talk" : next, { "set-cookie": cookies });
    }).finally(() => queue.size--);
    queue.tail = attempt.catch(() => {});
    return attempt;
  }

  function notFound(req, res) {
    return html(req, res, 404, messagePage({ status: 404, body: "Check the address and try again." }));
  }

  async function route(req, res) {
    const isGet = req.method === "GET" || req.method === "HEAD";
    // The service health probe uses a bare loopback address even when every
    // browser route is restricted to named public hosts.
    if (req.method === "GET" && req.url === "/_bz/health") {
      if (hasBody(req)) await readBody(req);
      return json(req, res, 200, { ok: isReady() });
    }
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
    const owned = path === "/_bz" || path.startsWith("/_bz/");
    const id = readSessionId(req, ctx.secure);
    ctx.session = id ? await owner.verifySession(id) : null;
    if (!setAccess(req.socket, ctx.clientIp, Boolean(ctx.session))) return busy(req, res);
    const body = owned && hasBody(req) ? await readBody(req) : "";
    if (CHANGING.has(req.method) && !sameOrigin(req, ctx.origin)) {
      return json(req, res, 403, { ok: false, code: "cross_site" });
    }
    if (isGet && publicFiles.has(path)) {
      const [file, type] = publicFiles.get(path);
      return send(req, res, 200, type, await readFile(file));
    }

    if (path === "/_bz/setup" || path === "/_bz/login") {
      const setup = path === "/_bz/setup";
      if (setup && owner.hasOwner()) {
        if (isGet) return redirect(res, 303, ctx.session ? "/buzzy/talk" : "/_bz/login");
        return notFound(req, res);
      }
      if (!setup && isGet && ctx.session) return redirect(res, 303, safeNext(url.searchParams.get("next")));
      if (isGet) return html(req, res, 200, setup ? setupDocument() : loginDocument({ next: url.searchParams.get("next") }));
      if (req.method !== "POST") return notFound(req, res);
      if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
        return json(req, res, 415, { ok: false, error: "Submit the BeeZilla sign-in form." });
      }
      return authRequest(req, res, ctx, url, setup, new URLSearchParams(body));
    }

    if (path === "/_bz/logout") {
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        return json(req, res, 405, { ok: false, code: "method_not_allowed" });
      }
      if (ctx.session) {
        await owner.endSession(id);
        owner.audit("signed-out", { ip: ctx.clientIp });
      }
      return redirect(res, 303, "/_bz/login", { "set-cookie": sessionCookie(ctx.secure) });
    }

    const bridgeRoute = /^\/_bz\/bridge\/([a-z]+)\/([a-zA-Z]+)$/.exec(path);
    const ownerPage = path === "/_bz/connect" || path === "/_bz/connect/status" || path === "/_bz/logs";
    if (owned && !bridgeRoute && !ownerPage) {
      return notFound(req, res);
    }
    if (!ctx.session) {
      if (hasBody(req)) res.setHeader("connection", "close");
      return deny(req, res, req.url);
    }
    if (bridgeRoute) {
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        return json(req, res, 405, { ok: false, code: "method_not_allowed" });
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
        return json(req, res, 415, { ok: false, error: "Send JSON for this BeeZilla action." });
      }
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
      if (path === "/_bz/connect/status") return json(req, res, 200, connect?.status() ?? { state: "none" });
      return html(req, res, 200, path === "/_bz/logs" ? logsPage(logTail()) : connectPage(connect?.status()));
    }
    if (path === "/api/buzzy/chat" && req.method === "POST" && isReady() && managedExpired()) {
      // Nitro reports a downstream 401 as llm_error. Give Talk its existing
      // recovery signal before Nitro can save anything or call a provider.
      const result = { ok: false, code: "managed_expired", reply: "Reconnect your BeeZilla account to continue." };
      if (!req.complete) res.setHeader("connection", "close");
      req.resume();
      if (req.headers.accept?.includes("application/json")) return json(req, res, 200, result);
      return send(req, res, 200, "text/event-stream; charset=utf-8", "event: done\ndata: " + JSON.stringify(result) + "\n\n");
    }

    return proxy.handle(req, res, ctx);
  }

  const createListener = tls?.enabled ? createHttpsServer : createServer;
  const server = createListener({ ...tls?.options(), headersTimeout: 30_000, requestTimeout: 0, handshakeTimeout: GUEST_IDLE, keepAliveTimeout: GUEST_IDLE, keepAliveTimeoutBuffer: 0 }, (req, res) => {
    if (tls?.hsts()) res.setHeader("strict-transport-security", "max-age=31536000");
    route(req, res).catch((err) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      if (err.status === 408 || err.status === 413) {
        res.setHeader("connection", "close");
        res.once("finish", () => req.socket.destroy());
        return json(req, res, err.status, { ok: false, error: err.message });
      }
      if (err.code === "owner_unreadable") {
        log(err.message);
        return html(req, res, 503, messagePage({ title: "Owner credentials need attention", body: err.message, status: 503 }));
      }
      log("BeeZilla could not complete a gateway request.");
      return json(req, res, 500, { ok: false, code: "gateway_error" });
    });
  });
  const setAccess = socketLimits(server, Boolean(tls?.enabled));
  server.maxHeadersCount = 100;
  server.on("clientError", (err, socket) => {
    if (err.code === "ECONNRESET" || !socket.writable) return socket.destroy();
    // Node's default parser error response cannot add the gateway headers.
    upgradeReply(socket, err.code === "HPE_HEADER_OVERFLOW" ? 431 : 400, { connection: "close" });
  });
  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const reject = (status) => upgradeReply(socket, status, { connection: "close" });
    try {
      const ctx = getContext(req, config);
      if (!ctx) return reject(421);
      const url = requestPath(req, ctx.origin);
      if (!url) return reject(400);
      if (!sameOrigin(req, ctx.origin)) return reject(403);
      if (url.pathname === "/_bz" || url.pathname.startsWith("/_bz/")) return reject(404);
      ctx.session = await owner.verifySession(readSessionId(req, ctx.secure));
      if (!ctx.session) return reject(401);
      if (!setAccess(socket, ctx.clientIp, true)) return reject(503);
      ctx.hsts = tls?.hsts();
      proxy.handleUpgrade(req, socket, head, ctx);
    } catch {
      log("BeeZilla could not complete a WebSocket upgrade.");
      reject(503);
    }
  });
  return server;
}
