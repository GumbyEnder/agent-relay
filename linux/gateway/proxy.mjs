import { request, STATUS_CODES } from "node:http";
import { Readable } from "node:stream";
import { messagePage } from "./pages.mjs";

const BRIDGE = '<script src="/_bz/bridge.js"></script>';
const HTML_LIMIT = 8 * 1024 * 1024;
const HOP = new Set(["connection", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade"]);
export const SESSION_COOKIES = ["bz_session", "__Host-bz_session"];
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "SAMEORIGIN",
  "permissions-policy": "microphone=(self), camera=(), geolocation=()",
};

export function responseHeaders(headers = {}) {
  const clean = { ...headers };
  delete clean.server;
  delete clean["x-powered-by"];
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) clean[name] ??= value;
  return clean;
}

function stripHop(headers) {
  const named = new Set(String(headers.connection ?? "").toLowerCase().split(",").map((part) => part.trim()));
  return Object.fromEntries(Object.entries(headers).filter(([name]) =>
    !HOP.has(name) && !named.has(name) && !name.startsWith("proxy-")));
}

export const acceptsHtml = (req) => /\btext\/html\b/i.test(req.headers.accept ?? "");
const mayBeHtml = (req) => ["GET", "HEAD"].includes(req.method) && (!req.headers.accept || acceptsHtml(req));

function forwardHeaders(req, upstream, { publicOrigin, clientIp, forwardedFor }, upgrade) {
  const headers = stripHop(req.headers);
  const origin = new URL(publicOrigin);
  const cookies = String(headers.cookie ?? "").split(";").map((cookie) => cookie.trim())
    .filter((cookie) => cookie && !SESSION_COOKIES.includes(cookie.split("=", 1)[0].trim()));

  delete headers.cookie;
  if (cookies.length) headers.cookie = cookies.join("; ");
  // A direct client can send its own forwarding headers. Only the gateway may
  // supply a trusted chain, and the verified client goes at the end.
  for (const name of Object.keys(headers)) {
    if (name === "forwarded" || name.startsWith("x-forwarded-")) delete headers[name];
  }
  headers.authorization = "Bearer " + upstream.token;
  headers.host = "127.0.0.1:" + upstream.port;
  headers["x-forwarded-for"] = [forwardedFor, clientIp].filter(Boolean).join(", ");
  headers["x-forwarded-proto"] = origin.protocol.slice(0, -1);
  headers["x-forwarded-host"] = origin.host;
  if (mayBeHtml(req)) headers["accept-encoding"] = "identity";
  if (upgrade) {
    headers.connection = "Upgrade";
    headers.upgrade = "websocket";
  }
  return headers;
}

function canLoadBridge(policy, origin) {
  // All enforced policies apply. An element-specific directive overrides the
  // general script directive, and a nonce with strict-dynamic disables 'self'.
  return String(policy).split(",").every((part) => {
    const directives = new Map();
    for (const line of part.split(";")) {
      const [name, ...values] = line.trim().split(/\s+/);
      if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), values);
    }
    const sandbox = directives.get("sandbox");
    if (sandbox && !sandbox.includes("allow-scripts")) return false;
    const sources = directives.get("script-src-elem") ?? directives.get("script-src") ?? directives.get("default-src");
    if (!sources) return true;
    if (sources.includes("'strict-dynamic'")) return false;
    const target = new URL("/_bz/bridge.js", origin);
    return sources.some((source) => {
      if (["'self'", "*", target.protocol].includes(source)) return true;
      try {
        const allowed = new URL(source.includes("://") ? source : target.protocol + "//" + source);
        if (allowed.origin !== target.origin) return false;
        return allowed.pathname.endsWith("/")
          ? target.pathname.startsWith(allowed.pathname)
          : allowed.pathname === target.pathname;
      } catch {
        return false;
      }
    });
  });
}

function injectBridge(body) {
  // Look past comments and quoted attributes so a literal "<head>" in a
  // comment or a ">" inside a head attribute cannot shift the insertion point.
  const text = body.toString("latin1");
  const tags = /<!--[\s\S]*?-->|<head(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|<script(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/script\s*>/gi;
  let where = 0;
  const existing = [];
  for (const match of text.matchAll(tags)) {
    const tag = match[0];
    if (/^<head/i.test(tag) && !where) where = match.index + tag.length;
    if (!/^<script/i.test(tag)) continue;
    const opening = /^<script(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(tag)[0];
    const attributes = opening.matchAll(/\s+([^\s/=<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g);
    for (const [, name, quoted, single, bare] of attributes) {
      if (name.toLowerCase() !== "src") continue;
      if ((quoted ?? single ?? bare) === "/_bz/bridge.js") existing.push(match);
      break;
    }
  }
  // Byte offsets preserve the UTF-8 bytes and any legacy encoding verbatim.
  if (existing.length === 1 && existing[0].index === where && existing[0][0] === BRIDGE) return body;
  const pieces = [];
  let cursor = 0;
  for (const match of existing) {
    if (match.index < where) {
      pieces.push(body.subarray(cursor, match.index));
      cursor = match.index + match[0].length;
    }
  }
  pieces.push(body.subarray(cursor, where), Buffer.from(BRIDGE));
  cursor = where;
  for (const match of existing) {
    if (match.index >= where) {
      pieces.push(body.subarray(cursor, match.index));
      cursor = match.index + match[0].length;
    }
  }
  pieces.push(body.subarray(cursor));
  return Buffer.concat(pieces);
}

function sendUnavailable(req, res) {
  const wantsHtml = acceptsHtml(req);
  const body = wantsHtml
    ? messagePage({ title: "BeeZilla is starting — this page will refresh", body: "Try again in a moment.", status: 503, refreshSeconds: 3 })
    : JSON.stringify({ ok: false, code: "runtime_unavailable" });
  res.writeHead(503, responseHeaders({
    "cache-control": "no-store",
    "content-type": wantsHtml ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  }));
  res.end(req.method === "HEAD" ? undefined : body);
}

export function upgradeReply(socket, status, headers = {}) {
  if (socket.destroyed) return;
  const lines = Object.entries(responseHeaders(headers)).flatMap(([name, value]) =>
    [].concat(value).map((part) => name + ": " + part));
  const response = ["HTTP/1.1 " + status + " " + (STATUS_CODES[status] ?? ""), ...lines, "", ""].join("\r\n");
  if (status === 101) socket.write(response);
  else socket.end(response);
}

export function createProxy({ getUpstream, log = () => {}, agent } = {}) {
  let warnedLarge = false;
  function warnLarge() {
    if (warnedLarge) return;
    warnedLarge = true;
    log("BeeZilla served an HTML response over 8 MiB without the settings bridge.");
  }

  function handle(req, res, ctx) {
    const upstream = getUpstream();
    if (!upstream) return sendUnavailable(req, res);

    let incoming;
    let bodyStream;
    let failed = false;
    function fail() {
      if (failed || res.destroyed || res.writableEnded) return;
      failed = true;
      log("BeeZilla lost its connection to the local runtime.");
      if (res.headersSent) res.destroy();
      else sendUnavailable(req, res);
    }

    const outgoing = request({
      hostname: upstream.host, port: upstream.port, path: req.url, method: req.method,
      headers: forwardHeaders(req, upstream, ctx, false), agent,
    });

    // The upload and the reply have independent lifetimes. A completed request
    // body may still have a long-lived response when its client disconnects.
    const abort = () => {
      outgoing.destroy();
      incoming?.destroy();
      bodyStream?.destroy();
    };
    req.once("error", abort);
    res.once("close", () => { if (!res.writableFinished) abort(); });
    outgoing.once("error", fail);
    outgoing.once("response", (response) => {
      incoming = response;
      incoming.once("error", fail);
      incoming.once("aborted", fail);
      const headers = responseHeaders(stripHop(incoming.headers));
      // The gateway knows if it is serving a public certificate or a fallback.
      delete headers["strict-transport-security"];
      const contentType = String(headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();
      const encoding = String(headers["content-encoding"] ?? "identity").toLowerCase();
      const pathname = req.url.split("?", 1)[0];
      const html = incoming.statusCode === 200 && contentType === "text/html"
        && encoding === "identity" && !pathname.startsWith("/_bz/") && req.method !== "HEAD";

      if (!html || Number(headers["content-length"]) > HTML_LIMIT) {
        if (html) warnLarge();
        res.writeHead(incoming.statusCode, headers);
        if (contentType === "text/event-stream") {
          res.socket?.setTimeout(0);
          incoming.socket?.setTimeout(0);
          res.flushHeaders();
        }
        incoming.pipe(res);
        return;
      }

      async function* htmlBody() {
        let buffered = [];
        let length = 0;
        let streaming = false;
        for await (const chunk of incoming) {
          if (!streaming && length + chunk.length > HTML_LIMIT) {
            warnLarge();
            streaming = true;
            res.writeHead(incoming.statusCode, headers);
            yield* buffered;
            buffered = [];
          }
          if (streaming) yield chunk;
          else {
            buffered.push(chunk);
            length += chunk.length;
          }
        }
        if (streaming) return;
        const original = Buffer.concat(buffered, length);
        const modified = injectBridge(original);
        headers["content-length"] = modified.length;
        if (modified !== original) {
          for (const name of ["etag", "content-md5", "digest", "content-digest", "accept-ranges"]) delete headers[name];
        }
        if (headers["content-security-policy"] && !canLoadBridge(headers["content-security-policy"], ctx.publicOrigin)) {
          delete headers["content-security-policy"];
        }
        res.writeHead(incoming.statusCode, headers);
        yield modified;
      }
      bodyStream = Readable.from(htmlBody(), { objectMode: false });
      bodyStream.once("error", fail);
      bodyStream.pipe(res);
    });
    req.pipe(outgoing);
  }

  function handleUpgrade(req, socket, head, ctx) {
    socket.on("error", () => socket.destroy());
    if (!ctx.session) return upgradeReply(socket, 401, { connection: "close" });
    if (String(req.headers.upgrade).toLowerCase() !== "websocket") {
      return upgradeReply(socket, 400, { connection: "close" });
    }
    const upstream = getUpstream();
    if (!upstream) return upgradeReply(socket, 503, { connection: "close" });

    let peer;
    const outgoing = request({
      hostname: upstream.host, port: upstream.port, path: req.url, method: req.method,
      headers: forwardHeaders(req, upstream, ctx, true), agent,
    });
    socket.once("close", () => { outgoing.destroy(); peer?.destroy(); });
    outgoing.once("error", () => {
      if (peer) socket.destroy();
      else upgradeReply(socket, 503, { connection: "close" });
    });
    outgoing.once("response", (response) => {
      response.destroy();
      upgradeReply(socket, response.statusCode, { connection: "close" });
    });
    outgoing.once("upgrade", (response, upstreamSocket, upstreamHead) => {
      peer = upstreamSocket;
      peer.once("error", () => socket.destroy());
      peer.once("close", () => socket.destroy());
      if (socket.destroyed) return peer.destroy();
      if (String(response.headers.upgrade).toLowerCase() !== "websocket") {
        peer.destroy();
        return upgradeReply(socket, 502, { connection: "close" });
      }
      const headers = stripHop(response.headers);
      delete headers["strict-transport-security"];
      if (ctx.hsts) headers["strict-transport-security"] = "max-age=31536000";
      upgradeReply(socket, 101, { ...headers, connection: "Upgrade", upgrade: "websocket" });
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) peer.write(head);
      socket.pipe(peer).pipe(socket);
    });
    outgoing.end();
  }

  return { handle, handleUpgrade };
}
