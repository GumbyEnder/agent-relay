import { request, STATUS_CODES } from "node:http";
import { Readable } from "node:stream";
import { messagePage } from "./pages.mjs";

const BRIDGE = '<script src="/_bz/bridge.js"></script>';
const HTML_LIMIT = 8 * 1024 * 1024;
const HOP = new Set(["connection", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade"]);
export const SESSION_COOKIES = ["bz_session", "__Host-bz_session"];
export const DEVICE_COOKIES = ["bz_device", "__Host-bz_device"];
const PRIVATE_COOKIES = new Set([...SESSION_COOKIES, ...DEVICE_COOKIES]);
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
    .filter((cookie) => cookie && !PRIVATE_COOKIES.has(cookie.split("=", 1)[0].trim()));

  delete headers.cookie;
  if (cookies.length) headers.cookie = cookies.join("; ");
  // A direct client can send its own forwarding headers. Only the gateway may
  // supply a trusted chain, and the verified client goes at the end.
  for (const name of Object.keys(headers)) {
    if (name === "x-beezilla-proxy" || name === "forwarded" || name.startsWith("x-forwarded-")) delete headers[name];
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
    if (sandbox && (!sandbox.includes("allow-scripts") || !sandbox.includes("allow-same-origin"))) return false;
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

function openingEnd(text, start) {
  let quote;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return i + 1;
  }
  return -1;
}

function attributes(text, start, end) {
  const result = new Map();
  const special = " \r\n\t\f/=>";
  for (let i = start; i < end;) {
    if (special.includes(text[i])) { i++; continue; }
    let next = i;
    while (next < end && !special.includes(text[next])) next++;
    const name = text.slice(i, next).toLowerCase();
    i = next;
    while (i < end && text[i].trim() === "") i++;
    if (text[i] !== "=") continue;
    i++;
    while (i < end && text[i].trim() === "") i++;
    const quote = text[i] === '"' || text[i] === "'" ? text[i++] : null;
    next = i;
    while (next < end && (quote ? text[next] !== quote : text[next] !== ">" && text[next].trim() !== "")) next++;
    if (!result.has(name)) result.set(name, text.slice(i, next));
    i = next + Number(Boolean(quote));
  }
  return result;
}

function injectBridge(body, origin) {
  // Cap work even for malformed HTML. Byte offsets preserve the original
  // encoding and comments/raw-text tags cannot supply a fake head or script.
  const text = body.subarray(0, 64 * 1024).toString("latin1");
  const lower = text.toLowerCase();
  let fallback = body.subarray(0, 3).equals(Buffer.of(0xef, 0xbb, 0xbf)) ? 3 : 0;
  let head = 0;
  let headClosed = false;
  const existing = [];
  for (let cursor = 0; cursor < text.length;) {
    const start = text.indexOf("<", cursor);
    if (start < 0) break;
    if (text.startsWith("<!--", start)) {
      const end = text.indexOf("-->", start + 4);
      if (end < 0) break;
      cursor = end + 3;
      continue;
    }
    let nameEnd = start + 1;
    if (text[nameEnd] === "/") nameEnd++;
    while (nameEnd < text.length && /[a-z0-9!-]/.test(lower[nameEnd])) nameEnd++;
    if (nameEnd === start + 1 || !(" \t\r\n\f/>".includes(text[nameEnd]))) {
      cursor = start + 1;
      continue;
    }
    const tag = lower.slice(start + 1, nameEnd);
    const end = openingEnd(text, nameEnd);
    if (end < 0) break;
    cursor = end;
    if (tag === "!doctype" || tag === "html") fallback = end;
    if (tag === "head" && !head) head = end;
    if (tag === "/head" || tag === "body") headClosed = true;
    if (tag === "meta" && !headClosed) {
      const attrs = attributes(text, nameEnd, end);
      if (attrs.get("http-equiv")?.trim().toLowerCase() === "content-security-policy"
        && !canLoadBridge(attrs.get("content") ?? "", origin)) return body;
      // A same-origin script must be inserted after a policy delivered in HTML.
      if (attrs.get("http-equiv")?.trim().toLowerCase() === "content-security-policy") head = end;
    }
    if (["script", "style", "title", "textarea"].includes(tag)) {
      const close = lower.indexOf("</" + tag, end);
      if (close < 0) break;
      const closeEnd = text.indexOf(">", close);
      if (closeEnd < 0) break;
      cursor = closeEnd + 1;
      if (tag === "script" && attributes(text, nameEnd, end).get("src") === "/_bz/bridge.js") {
        existing.push([start, cursor]);
      }
    }
  }
  if (body.length > text.length && !headClosed) return body;
  const where = head || fallback;
  const pieces = [];
  let start = 0;
  let inserted = false;
  for (const [left, right] of existing) {
    if (!inserted && left >= where) {
      pieces.push(body.subarray(start, where), Buffer.from(BRIDGE));
      start = where;
      inserted = true;
    }
    pieces.push(body.subarray(start, left));
    start = right;
  }
  if (!inserted) {
    pieces.push(body.subarray(start, where), Buffer.from(BRIDGE));
    start = where;
  }
  pieces.push(body.subarray(start));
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
  else socket.end(response, () => socket.destroy());
}

export function createProxy({ getUpstream, log = () => {}, agent } = {}) {
  let warnedLarge = false;
  const warnedPolicy = new Set();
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
      for (const policy of ["content-security-policy", "content-security-policy-report-only"]) {
        if (incoming.headers[policy] !== undefined) headers[policy] = incoming.headers[policy];
      }
      // The gateway knows if it is serving a public certificate or a fallback.
      delete headers["strict-transport-security"];
      const contentType = String(headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();
      const encoding = String(headers["content-encoding"] ?? "identity").toLowerCase();
      const pathname = new URL(req.url, ctx.publicOrigin).pathname;
      const appPage = pathname.startsWith("/buzzy/");
      const html = incoming.statusCode === 200 && contentType === "text/html"
        && encoding === "identity" && appPage && req.method !== "HEAD";
      const policy = headers["content-security-policy"];
      const blocked = html && policy && !canLoadBridge(policy, ctx.origin ?? ctx.publicOrigin);
      if (blocked && !warnedPolicy.has(pathname) && warnedPolicy.size < 1024) {
        warnedPolicy.add(pathname);
        log("BeeZilla skipped the settings bridge because the page CSP blocks it: " + pathname);
      }

      if (!html || blocked || Number(headers["content-length"]) > HTML_LIMIT) {
        if (html && !blocked) warnLarge();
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
        const modified = injectBridge(original, ctx.origin ?? ctx.publicOrigin);
        headers["content-length"] = modified.length;
        if (modified !== original) {
          for (const name of ["etag", "content-md5", "digest", "content-digest", "accept-ranges"]) delete headers[name];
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
