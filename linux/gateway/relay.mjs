import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

const LOOPBACK = "127.0.0.1";
const INVALID_TOKEN = { ok: false, code: "invalid_token", error: "this token is not valid for this endpoint" };
const REQUEST_HEADERS = ["accept", "accept-encoding", "content-type", "content-encoding", "content-length", "range"];
const RESPONSE_HEADERS = ["content-type", "content-encoding", "content-length", "content-disposition",
  "cache-control", "retry-after", "accept-ranges", "content-range"];
const METHODS = ["GET", "POST", "HEAD"];

function safeSegment(segment) {
  // An upstream may decode more than once before routing. Bound the work and
  // reject ambiguous escapes rather than letting its parser choose the path.
  for (let depth = 0; depth < 8; depth++) {
    // eslint-disable-next-line no-control-regex -- deliberate: a path with control bytes is turned down
    if (segment === "." || segment === ".." || /[;/\\\x00-\x20\x7f]/.test(segment)) return false;
    if (!segment.includes("%")) return true;
    try { segment = decodeURIComponent(segment); } catch { return false; }
  }
  return false;
}

const safePath = (path) => path.split("/").every(safeSegment);
export const explicitlyHttpCloud = (value = process.env.BZ_CLOUD_URL) => /^http:\/\//i.test(value?.trim() ?? "");

export function mintedEndpoint(value, allowHttp = false) {
  const rawPath = typeof value === "string" && /^https?:\/\/[^/\\?#\s]+(\/[^?#]*)(?:\?[^#]*)?$/i.exec(value)?.[1];
  if (!rawPath || !safePath(rawPath)) return null;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.hash ||
    (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:"))) return null;
  return url.pathname.replace(/\/+$/, "") ? url : null;
}

function select(headers, names) {
  const connection = new Set(String(headers.connection ?? "").toLowerCase().split(",").map((part) => part.trim()));
  return Object.fromEntries(names.filter((name) => headers[name] !== undefined && !connection.has(name))
    .map((name) => [name, headers[name]]));
}

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "connection": "close", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function createRelay({ getToken, reservedPorts = [], allowHttp = explicitlyHttpCloud() }) {
  const key = randomBytes(32).toString("base64url");
  const digest = (value) => createHash("sha256").update(value).digest();
  const expected = digest("Bearer " + key);

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 0 }, (req, res) => {
    // Only the runtime knows the bearer and uses the literal loopback authority.
    // Check both before reading any body, including for requests from a browser.
    if (req.headers.host !== server.address()?.address + ":" + server.address()?.port
      || !timingSafeEqual(expected, digest(req.headers.authorization ?? ""))) {
      return json(res, 401, { ok: false, code: "unauthenticated", error: "A local runtime credential is required." });
    }
    if (!METHODS.includes(req.method)) {
      res.setHeader("allow", METHODS.join(", "));
      return json(res, 405, { ok: false, code: "method_not_allowed" });
    }
    // eslint-disable-next-line no-control-regex -- deliberate: an address may not hold control bytes
    const match = /^\/(inference|search)(\/[^?#\\\x00-\x20]*)?(\?[^#\x00-\x20]*)?$/.exec(req.url);
    if (!match || (match[1] === "inference" && !match[2])) return json(res, 404, { ok: false, code: "not_found" });
    const [, scope, tail = "", query] = match;
    if (!safePath(tail)) return json(res, 404, { ok: false, code: "not_found" });
    const current = getToken(scope);
    if (!current) return json(res, 401, INVALID_TOKEN);

    // search.ts calls the endpoint itself with a query, while the inference
    // clients append paths to their base. Use only the minted URL's authority.
    const base = mintedEndpoint(current.url, allowHttp);
    if (!base) return json(res, 401, INVALID_TOKEN);
    const prefix = base.pathname.replace(/\/+$/, "");
    const search = [base.search.slice(1), query?.slice(1)].filter(Boolean).join("&");
    const target = new URL(prefix + tail + (search ? "?" + search : ""), base);
    if (target.origin !== base.origin ||
      (target.pathname !== prefix && !target.pathname.startsWith(prefix + "/"))) {
      return json(res, 404, { ok: false, code: "not_found" });
    }
    const request = target.protocol === "https:" ? httpsRequest : httpRequest;
    const unavailable = () => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else json(res, 502, { ok: false, code: "upstream_unavailable", error: "The BeeZilla cloud gateway is unavailable." });
    };
    const up = request(target, {
      method: req.method,
      headers: { ...select(req.headers, REQUEST_HEADERS), authorization: "Bearer " + current.token },
    }, (answer) => {
      answer.on("error", unavailable);
      res.writeHead(answer.statusCode, select(answer.headers, RESPONSE_HEADERS));
      res.flushHeaders();
      answer.pipe(res);
    });
    up.on("error", unavailable);
    req.on("error", () => up.destroy());
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  server.setTimeout(600_000, (socket) => socket.destroy());
  function close() {
    const done = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return done;
  }
  for (;;) {
    server.listen(0, LOOPBACK);
    await once(server, "listening");
    // The relay is ready before Nitro and the public listener. Port 0 can
    // select the operator's public port when it falls in the ephemeral range.
    if (!reservedPorts.includes(server.address().port)) break;
    await close();
  }
  const origin = "http://" + LOOPBACK + ":" + server.address().port;
  return { key, origin, close };
}
