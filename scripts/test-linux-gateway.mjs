#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Agent, createServer, request } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { join } from "node:path";
import { createConnection } from "node:net";
import { duplexPair, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { createBridge } from "../linux/gateway/bridge-routes.mjs";
import { createKeyFile, loadCipher } from "../linux/gateway/cipher.mjs";
import { createOwnerStore } from "../linux/gateway/owner.mjs";
import { createProxy } from "../linux/gateway/proxy.mjs";
import { createGatewayServer } from "../linux/gateway/server.mjs";
import { createRuntimeEnv } from "../linux/gateway/runtime-env.mjs";
import { saveInference } from "./lib/inference.mjs";
import { saveMusicKey } from "./lib/music-keys.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cache = join(root, "linux/.cache");
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(join(cache, "test-gateway-"));
const appEntry = join(root, ".output/server/index.mjs");
const password = "purple bees build tall hives";
const runtimeToken = "fixture-runtime-token";
const bridgeTag = '<script src="/_bz/bridge.js"></script>';
const sseEnded = new Map();
let failures = 0;

async function check(name, run) {
  try {
    await run();
    console.log("PASS  " + name);
  } catch (err) {
    failures++;
    console.log("FAIL  " + name + " — " + err.message);
  }
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

function memoryAgent(server) {
  const agent = new Agent({ keepAlive: false });
  agent.createConnection = () => {
    // Exercise Node's HTTP client/server parsers, stream backpressure and
    // upgrade events as usual when the execution sandbox denies TCP bind.
    const [client, peer] = duplexPair();
    for (const socket of [client, peer]) {
      for (const method of ["setTimeout", "setNoDelay", "setKeepAlive", "ref", "unref"]) socket[method] = () => socket;
      socket.remoteAddress = "127.0.0.1";
    }
    setImmediate(() => server.emit("connection", peer));
    return client;
  };
  return agent;
}

function open(port, path, { method = "GET", headers = {}, body, agent, secure } = {}) {
  return new Promise((resolve, reject) => {
    const send = secure ? httpsRequest : request;
    const req = send({ hostname: "127.0.0.1", port, path, method, headers, agent, signal: AbortSignal.timeout(15_000) });
    req.once("error", reject);
    req.once("response", resolve);
    if (body instanceof Readable) body.once("error", reject).pipe(req);
    else req.end(body);
  });
}

async function exchange(port, path, options) {
  const res = await open(port, path, options);
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  return { status: res.statusCode, headers: res.headers, buffer, text: buffer.toString("utf8") };
}

const form = (origin, values) => ({
  method: "POST",
  headers: { origin, "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
  body: new URLSearchParams(values).toString(),
});
const json = (origin, data, cookie) => ({
  method: "POST",
  headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(data),
});

function fixtureUpstream() {
  const server = createServer(async (req, res) => {
    if (req.url === "/events") {
      sseEnded.set(req.url, false);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
      await delay(300);
      res.write("data: second\n\n");
      await delay(300);
      sseEnded.set(req.url, true);
      res.end("data: last\n\n");
      return;
    }
    if (req.url === "/upload") {
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of req) {
        hash.update(chunk);
        size += chunk.length;
      }
      res.end(JSON.stringify({ size, hash: hash.digest("hex") }));
      return;
    }
    if (req.url === "/reset") return req.socket.destroy();
    if (req.url === "/buzzy/large") {
      res.writeHead(200, { "content-type": "text/html", "content-security-policy": "script-src 'self'" });
      res.write("<head></head>");
      const chunk = Buffer.alloc(1024 * 1024, 120);
      for (let i = 0; i < 9; i++) {
        if (!res.write(chunk)) await once(res, "drain");
      }
      return res.end();
    }
    const page = req.url.replace(/^\/buzzy(?=\/)/, "");
    if (["/html", "/already", "/blocked", "/compressed", "/no-head", "/large-head"].includes(page)) {
      const markup = page === "/no-head" ? "<!doctype html><html lang=en><p>Hello</p>" :
        page === "/large-head" ? ("<!--" + "a".repeat(65536) + "--><head></head>") :
        '<!doctype html><!-- <head> --><head data-value="a>b"><title>Bee 🐝</title>'
        + (page === "/already" ? bridgeTag : "") + "</head><body>Hello</body>";
      const body = page === "/compressed" ? gzipSync(markup) : Buffer.from(markup);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8", "content-length": body.length, etag: '"before"',
        "content-security-policy": page === "/blocked" ? "default-src 'self'; script-src-elem 'none'; sandbox; frame-ancestors 'none'" : "script-src 'self'",
        "permissions-policy": "microphone=()", server: "private", "x-powered-by": "private",
        ...(page === "/compressed" ? { "content-encoding": "gzip" } : {}),
      });
      return res.end(body);
    }
    return res.end(JSON.stringify(req.headers));
  });
  server.on("upgrade", (req, socket, head) => {
    const key = req.headers["sec-websocket-key"];
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    const frame = Buffer.from([0x81, 0x02, 0x6f, 0x6b]);
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
      + "Sec-WebSocket-Accept: " + accept + "\r\nX-Checked: " + (req.headers.authorization === "Bearer " + runtimeToken)
      + "\r\nServer: private\r\n\r\n");
    if (head.length) socket.write(frame);
    else socket.once("data", () => socket.write(frame));
  });
  return server;
}

function websocket(port, { headers, agent }) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port, path: "/live", agent, signal: AbortSignal.timeout(5000),
      headers: {
        ...headers, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
      },
    });
    req.once("response", (res) => { res.resume(); resolve({ status: res.statusCode, headers: res.headers }); });
    req.once("error", reject);
    req.once("upgrade", (res, socket, head) => {
      socket.once("error", reject);
      const receive = (frame) => {
        socket.destroy();
        resolve({ status: res.statusCode, headers: res.headers, frame });
      };
      if (head.length) receive(head);
      else {
        socket.once("data", receive);
        // One masked text frame containing "hi", with a fixed mask for the fixture.
        socket.write(Buffer.from([0x81, 0x82, 1, 2, 3, 4, 0x69, 0x6b]));
      }
    });
    req.end();
  });
}

async function fakeLayer() {
  const upstream = fixtureUpstream();
  let upstreamPort;
  let restriction;
  try {
    upstreamPort = await listen(upstream);
  } catch (err) {
    if (!["EPERM", "EACCES"].includes(err.code)) throw err;
    restriction = err.code;
    upstreamPort = 17301;
    console.log("INFO  fake upstream uses in-memory HTTP because loopback TCP bind was denied (" + restriction + ")");
  }
  const stateDir = join(scratch, "fake-owner");
  const dataDir = join(scratch, "fake-data");
  mkdirSync(dataDir, { mode: 0o700 });
  const keyFile = join(scratch, "fake.key");
  createKeyFile(keyFile);
  const cipher = loadCipher({ keyFile });
  let at = Date.now();
  const owner = createOwnerStore({ stateDir, now: () => at });
  const setup = owner.ensureSetupCode();
  let cookie = "";
  let deviceCookie = "";
  const ui = [];
  let restarts = 0;
  let searchAtRestart;
  const externalSearch = process.env.BZ_BRAVE_KEY;
  delete process.env.BZ_BRAVE_KEY;
  const bridge = createBridge({
    dataDir, cipher, version: "0.3.7",
    supervisor: { isHealthy: () => true },
    restartRuntime: () => {
      restarts++;
      searchAtRestart = process.env.BZ_BRAVE_KEY;
      return {};
    },
    logPaths: () => ({ dir: stateDir, file: join(stateDir, "gateway.log") }),
    log: (line) => ui.push(line), audit: owner.audit,
  });
  let target = { host: "127.0.0.1", port: upstreamPort, token: runtimeToken };
  const proxyLogs = [];
  const upstreamAgent = restriction ? memoryAgent(upstream) : new Agent({ keepAlive: true });
  const proxy = createProxy({ getUpstream: () => target, agent: upstreamAgent, log: (line) => proxyLogs.push(line) });
  const gateway = createGatewayServer({
    root, proxy, owner, bridge, publicOrigin: "https://published.example:7443", trustProxy: true,
    publicHosts: ["bee.example"], logTail: () => "<script>log</script>",
  });
  const gatewayAgent = restriction ? memoryAgent(gateway) : new Agent({ keepAlive: true });
  const sockets = new Set();
  for (const server of [upstream, gateway]) {
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
  }
  let port = 17302;
  const origin = "http://bee.example";
  const go = (path, options = {}) => exchange(port, path, {
    ...options, agent: gatewayAgent, headers: { host: "bee.example", cookie, ...options.headers },
  });

  try {
    if (!restriction) port = await listen(gateway);
    await check("gateway setup rejects a short password and issues a cookie only after setup succeeds", async () => {
      const guest = await go("/buzzy/talk", { headers: { accept: "text/html" } });
      assert.equal(guest.status, 302);
      assert.equal(guest.headers.location, "/_bz/login?next=%2Fbuzzy%2Ftalk");
      assert.equal((await go("/api/auth/get-session")).status, 401);
      const setupPage = await go("/_bz/setup");
      assert.match(setupPage.text, /\/_bz\/static\/setup\.js/);
      assert.ok(!setupPage.text.includes(setup.code));
      const originCheck = await go("/_bz/setup", form("https://evil.example", { code: setup.code, password }));
      assert.equal(originCheck.status, 403);
      const short = await go("/_bz/setup", form(origin, { code: setup.code, password: "short" }));
      assert.equal(short.status, 401);
      assert.match(short.text, /at least 15/);
      const complete = await go("/_bz/setup", form(origin, { code: setup.code, password }));
      assert.equal(complete.status, 303);
      assert.equal(complete.headers.location, "/buzzy/talk");
      cookie = complete.headers["set-cookie"][0].split(";", 1)[0];
      assert.match(complete.headers["set-cookie"][1], /^bz_device=[^;]+; HttpOnly; Path=\/; SameSite=Strict; Max-Age=31536000$/);
      deviceCookie = complete.headers["set-cookie"][1].split(";", 1)[0];
      assert.match(complete.headers["set-cookie"][0], /^bz_session=.+; HttpOnly; Path=\/; SameSite=Lax; Max-Age=2592000$/);
      const setupAgain = await go("/_bz/setup");
      assert.equal(setupAgain.status, 303);
      assert.equal(setupAgain.headers.location, "/buzzy/talk");
      const mascot = await go("/_bz/static/bee.png");
      assert.equal(mascot.headers["content-type"], "image/png");
      assert.deepEqual(mascot.buffer.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    });

    await check("signed-in visitors skip login and stale setup links go to the proper page", async () => {
      for (const [path, expected] of [
        ["/_bz/login", "/buzzy/talk"],
        ["/_bz/login?next=%2Fbuzzy%2Flibrary%3Fview%3Dfiles", "/buzzy/library?view=files"],
        ["/_bz/login?next=%2F%2Foutside.example", "/buzzy/talk"],
        ["/_bz/login?next=%2F%5Coutside.example", "/buzzy/talk"],
        ["/_bz/setup", "/buzzy/talk"],
      ]) {
        const result = await go(path);
        assert.equal(result.status, 303, path);
        assert.equal(result.headers.location, expected, path);
      }
      const stale = await go("/_bz/setup", { headers: { cookie: "" } });
      assert.equal(stale.status, 303);
      assert.equal(stale.headers.location, "/_bz/login");
      const unsigned = await go(stale.headers.location, { headers: { cookie: "bz_session=" + "x".repeat(43) } });
      assert.equal(unsigned.status, 200);
      const reused = await go("/_bz/setup", form(origin, { code: setup.code, password }));
      assert.equal(reused.status, 404);
    });

    await check("proxy replaces authorization, strips gateway cookies and forwards the request authority", async () => {
      const result = await go("/headers", { headers: {
        authorization: "Bearer client", cookie: "keep=1; " + cookie + "; __Host-bz_session=unused; theme=dark",
        connection: "X-Hop, keep-alive", "x-hop": "remove", "proxy-authorization": "remove",
        accept: "application/json", "accept-encoding": "gzip, br", "x-forwarded-for": "203.0.113.8, 198.51.100.20",
      } });
      const echoed = JSON.parse(result.text);
      assert.equal(echoed.authorization, "Bearer " + runtimeToken);
      assert.equal(echoed.cookie, "keep=1; theme=dark");
      assert.equal(echoed.host, "127.0.0.1:" + upstreamPort);
      assert.equal(echoed["x-forwarded-for"], "198.51.100.20");
      assert.equal(echoed["x-forwarded-proto"], "https");
      assert.equal(echoed["x-forwarded-host"], "published.example:7443");
      assert.equal(echoed["accept-encoding"], "gzip, br");
      assert.equal(echoed["x-hop"], undefined);
      assert.equal(echoed["proxy-authorization"], undefined);
      assert.equal(result.headers["x-content-type-options"], "nosniff");
      assert.equal(result.headers["referrer-policy"], "same-origin");
      assert.equal(result.headers["x-frame-options"], "SAMEORIGIN");
      assert.equal(result.headers["permissions-policy"], "microphone=(self), camera=(), geolocation=()");
      for (const headers of [{ accept: "text/html" }, {}]) {
        const response = await go("/headers", { headers: { "accept-encoding": "gzip", ...headers } });
        assert.equal(JSON.parse(response.text)["accept-encoding"], "identity");
      }
    });

    await check("bridge injection is limited to app HTML, preserves blocking CSP and follows the doctype", async () => {
      for (const path of ["/html", "/buzzy/html", "/buzzy/already", "/buzzy/blocked", "/buzzy/no-head", "/buzzy/large-head"]) {
        const response = await go(path, { headers: { accept: "text/html" } });
        assert.equal(response.status, 200);
        assert.equal(response.headers["content-length"], String(response.buffer.length));
        const shouldInject = ["/buzzy/html", "/buzzy/already", "/buzzy/no-head"].includes(path);
        assert.equal(response.text.split(bridgeTag).length - 1, Number(shouldInject));
        if (shouldInject) assert.ok(response.text.includes(path.endsWith("no-head")
          ? "<!doctype html><html lang=en>" + bridgeTag + "<p>" : '<head data-value="a>b">' + bridgeTag));
        assert.equal(response.headers["content-security-policy"], path.endsWith("/blocked")
          ? "default-src 'self'; script-src-elem 'none'; sandbox; frame-ancestors 'none'" : "script-src 'self'");
        assert.equal(response.headers["permissions-policy"], "microphone=()");
        assert.equal(response.headers.server, undefined);
        assert.equal(response.headers["x-powered-by"], undefined);
        assert.equal(response.headers.etag, shouldInject ? undefined : '"before"');
      }
      await go("/buzzy/blocked");
      assert.equal(proxyLogs.filter((line) => line.includes("page CSP blocks it")).length, 1);
    });

    await check("compressed and oversized HTML pass through, with one warning for large HTML", async () => {
      const compressed = await go("/buzzy/compressed");
      assert.equal(compressed.headers["content-encoding"], "gzip");
      assert.equal(compressed.headers["content-security-policy"], "script-src 'self'");
      assert.ok(!compressed.buffer.includes(bridgeTag));
      for (let i = 0; i < 2; i++) {
        const response = await go("/buzzy/large");
        assert.equal(response.buffer.length, 9 * 1024 * 1024 + "<head></head>".length);
        assert.equal(response.text.slice(0, 13), "<head></head>");
        assert.equal(response.headers["content-security-policy"], "script-src 'self'");
      }
      assert.equal(proxyLogs.filter((line) => line.includes("8 MiB")).length, 1);
    });

    await check("SSE delivers the first event before the upstream stream ends", async () => {
      const res = await open(port, "/events", { agent: gatewayAgent, headers: {
        host: "bee.example", cookie, accept: "text/event-stream", "accept-encoding": "gzip",
      } });
      assert.equal(res.headers["content-type"], "text/event-stream");
      let text = "";
      for await (const chunk of res) {
        if (!text) {
          assert.match(chunk.toString(), /data: first/);
          assert.equal(sseEnded.get("/events"), false);
        }
        text += chunk;
      }
      assert.match(text, /data: last/);
    });

    await check("proxy streams a 20 MiB upload without altering its SHA-256", async () => {
      const piece = Buffer.alloc(64 * 1024, 0x61);
      const hash = createHash("sha256");
      for (let i = 0; i < 320; i++) hash.update(piece);
      const body = Readable.from((function* () {
        for (let i = 0; i < 320; i++) yield piece;
      }()), { objectMode: false });
      const result = await go("/upload", { method: "POST", headers: { origin, "content-type": "application/octet-stream" }, body });
      assert.deepEqual(JSON.parse(result.text), { size: 20 * 1024 * 1024, hash: hash.digest("hex") });
    });

    await check("WebSocket requires an owner session and matching origin, and carries frames", async () => {
      const ws = (headers) => websocket(port, { agent: gatewayAgent, headers: { host: "bee.example", origin, ...headers } });
      assert.equal((await ws({})).status, 401);
      assert.equal((await ws({ cookie, origin: "https://evil.example" })).status, 403);
      const result = await ws({ cookie });
      assert.equal(result.status, 101);
      assert.equal(result.headers["x-checked"], "true");
      assert.equal(result.headers.server, undefined);
      assert.equal(result.headers["x-frame-options"], "SAMEORIGIN");
      assert.deepEqual(result.frame, Buffer.from([0x81, 0x02, 0x6f, 0x6b]));
    });

    await check("runtime reset and unavailability return a refreshing page or JSON", async () => {
      const reset = await go("/reset", { headers: { accept: "application/json" } });
      assert.equal(reset.status, 503);
      assert.deepEqual(JSON.parse(reset.text), { ok: false, code: "runtime_unavailable" });
      target = null;
      const down = await go("/html", { headers: { accept: "text/html" } });
      assert.equal(down.status, 503);
      assert.match(down.text, /BeeZilla is starting/);
      assert.match(down.text, /http-equiv="refresh" content="3"/);
      assert.deepEqual(JSON.parse((await go("/api")).text),
        { ok: false, code: "runtime_unavailable" });
      target = { host: "127.0.0.1", port: upstreamPort, token: runtimeToken };
    });

    await check("gateway enforces public hosts, forwarded HTTPS, and protected diagnostics", async () => {
      const bare = await go("/_bz/health", { headers: { host: "different.example" } });
      assert.deepEqual(JSON.parse(bare.text), { ok: true });
      const wrong = await go("/_bz/login", { headers: { host: "different.example" } });
      assert.equal(wrong.status, 421);
      assert.match(wrong.text, /https:\/\/published.example:7443/);
      assert.equal((await go("/_bz/logs", { headers: { cookie: "", accept: "text/html" } })).status, 302);
      assert.match((await go("/_bz/logs")).text, /&lt;script&gt;log&lt;\/script&gt;/);
      assert.equal((await go("/_bz/unknown")).status, 404);
      const signedIn = form("https://bee.example", { password, next: "//evil.example" });
      signedIn.headers["x-forwarded-proto"] = "https";
      const result = await go("/_bz/login", signedIn);
      assert.equal(result.status, 303);
      assert.equal(result.headers.location, "/buzzy/talk");
      assert.match(result.headers["set-cookie"][0], /^__Host-bz_session=.+; HttpOnly; Path=\/; SameSite=Lax; Max-Age=2592000; Secure$/);
    });

    await check("settings refresh credentials before restart and audit key changes without values", async () => {
      const fixtureKey = "fixture-search-value";
      const saved = await go("/_bz/bridge/settings/saveSearch", json(origin, { key: fixtureKey }));
      assert.equal(JSON.parse(saved.text).ok, true);
      assert.equal(searchAtRestart, fixtureKey);
      assert.equal(restarts, 1);
      const cleared = await go("/_bz/bridge/settings/clear", json(origin, "search"));
      assert.equal(JSON.parse(cleared.text).ok, true);
      assert.equal(restarts, 2);
      assert.equal(searchAtRestart, undefined);
      const entries = readFileSync(join(stateDir, "audit.log"), "utf8");
      assert.ok(entries.includes('"event":"settings.saved"') && entries.includes('"event":"settings.cleared"'));
      assert.ok(!entries.includes(fixtureKey));
      const openLogs = await go("/_bz/bridge/app/openLogs", json(origin, null));
      assert.equal(JSON.parse(openLogs.text).data.journal, "journalctl -u beezilla");
      const updates = await go("/_bz/bridge/updates/check", json(origin, null));
      assert.equal(JSON.parse(updates.text).ok, false);
    });

    await check("UI diagnostics are single-line, redact credentials, and admit 20 entries per session", async () => {
      for (let i = 0; i < 20; i++) {
        const message = i === 0 ? "password: keep-this-out" : "x".repeat(610) + "\nnew line";
        const result = await go("/_bz/bridge/app/log", json(origin, message));
        assert.equal(JSON.parse(result.text).ok, true);
      }
      const overflow = await go("/_bz/bridge/app/log", json(origin, "overflow"));
      assert.equal(JSON.parse(overflow.text).ok, false);
      assert.equal(ui.length, 20);
      assert.equal(ui[0], "[ui] Credential details omitted.");
      assert.equal(ui[1].length, 605);
    });

    await check("gateway login backs off across five failures and logout revokes the cookie", async () => {
      const input = form(origin, { password: "a different wrong password" });
      for (let attempt = 0; attempt < 5; attempt++) {
        const result = await go("/_bz/login", input);
        assert.equal(result.status, 401);
        if (attempt < 2) continue;
        const seconds = 2 ** (attempt - 2);
        assert.equal(Number(result.headers["retry-after"]), seconds);
        const blocked = await go("/_bz/login", input);
        assert.equal(blocked.status, 429);
        assert.equal(Number(blocked.headers["retry-after"]), seconds);
        at += seconds * 1000;
      }
      const entries = readFileSync(join(stateDir, "audit.log"), "utf8");
      assert.equal(entries.split('"event":"sign-in-failed"').length - 1, 5);
      assert.ok(!entries.includes("a different wrong password"));
      const logout = await go("/_bz/logout", { method: "POST", headers: { origin } });
      assert.equal(logout.status, 303);
      assert.match(logout.headers["set-cookie"][0], /Max-Age=0/);
      assert.equal((await go("/api")).status, 401);
    });
    await check("a stalled gateway form receives 408 and its raw connection closes", async () => {
      const socket = createConnection({ host: "127.0.0.1", port });
      const chunks = [];
      socket.on("data", (chunk) => chunks.push(chunk));
      const closed = once(socket, "close");
      socket.setTimeout(14_000, () => socket.destroy());
      try {
        await once(socket, "connect");
        socket.write("POST /_bz/login HTTP/1.1\r\nHost: bee.example\r\nOrigin: http://bee.example\r\n"
          + "Content-Type: application/x-www-form-urlencoded\r\nContent-Length: 16\r\n\r\nx");
        await closed;
        assert.match(Buffer.concat(chunks).toString(), /^HTTP\/1\.1 408 /);
      } finally { socket.destroy(); }
    });

    await check("forwarded headers require the shared secret when configured", async () => {
      const proxySecret = "test-shared-secret";
      const secured = createGatewayServer({
        root, proxy, owner, bridge, trustProxy: true, proxySecret,
        publicHosts: ["bee.example"],
      });
      const securedPort = await listen(secured);
      const pool = new Agent({ keepAlive: true });
      const login = form("https://bee.example", { password });
      const send = (secret) => exchange(securedPort, "/_bz/login", {
        ...login, agent: pool, headers: { ...login.headers, host: "bee.example", "x-forwarded-proto": "https",
          "x-forwarded-for": "198.51.100.42", ...(secret ? { "x-beezilla-proxy": secret } : {}) },
      });
      try {
        assert.equal((await send()).status, 403);
        assert.equal((await send("the-wrong-secret")).status, 403);
        assert.match((await send(proxySecret)).headers["set-cookie"][0], /^__Host-bz_session=/);
      } finally { pool.destroy(); secured.closeAllConnections(); await new Promise((resolve) => secured.close(resolve)); }
    });

    await check("an unauthenticated client gets 503 above 64 concurrent sockets", async () => {
      const limited = createGatewayServer({ root, proxy, owner, bridge });
      const limitedPort = await listen(limited);
      const connections = [];
      try {
        for (let i = 0; i < 64; i++) {
          const socket = createConnection({ host: "127.0.0.1", port: limitedPort });
          connections.push(socket);
          await once(socket, "connect");
        }
        assert.equal(limited.maxConnections, 2048);
        assert.equal((await exchange(limitedPort, "/_bz/health")).status, 503);
      } finally {
        for (const socket of connections) socket.destroy();
        limited.closeAllConnections();
        await new Promise((resolve) => limited.close(resolve));
      }
    });

    await check("per-IP throttling rejects before queueing behind a pending sign-in", async () => {
      at += 15 * 60_000;
      const badIp = "2001:db8:33:42::7";
      for (let i = 0; i < 3; i++) owner.throttle.record(badIp, false);
      const original = owner.signIn;
      let reached, release;
      const started = new Promise((resolve) => { reached = resolve; });
      const barrier = new Promise((resolve) => { release = resolve; });
      const input = (ip) => {
        const options = form(origin, { password });
        options.headers["x-forwarded-for"] = ip;
        return go("/_bz/login", options);
      };
      owner.signIn = async (details) => { reached(); await barrier; return original(details); };
      const pending = input("192.0.2.99");
      try {
        await started;
        const blocked = await Promise.race([input("2001:db8:33:42::9"), delay(800, null)]);
        assert.equal(blocked?.status, 429);
      } finally {
        release();
        owner.signIn = original;
        await pending;
      }
    });

    await check("a flood from many IPs blocks guests but lets a remembered owner sign in", async () => {
      at += 15 * 60_000;
      for (let i = 1; i <= 30; i++) owner.throttle.record("198.51.100." + i, false);
      const credentials = (cookie) => {
        const options = form(origin, { password });
        options.headers.cookie = cookie;
        return go("/_bz/login", options);
      };
      assert.equal((await credentials("")).status, 429);
      assert.equal((await credentials(deviceCookie + "a")).status, 429);
      assert.equal((await credentials(deviceCookie)).status, 303);
    });

    await check("Settings fails closed without a cipher and allows only explicit plaintext saves", async () => {
      const badKey = join(scratch, "malformed-settings.key");
      writeFileSync(badKey, "malformed");
      const settingsDir = join(scratch, "settings-storage");
      mkdirSync(settingsDir);
      const options = {
        dataDir: settingsDir, cipher: loadCipher({ keyFile: badKey }), supervisor: { isHealthy: () => true },
        restartRuntime: () => ({}),
      };
      const closed = createBridge(options);
      const state = (await closed.handle("settings", "get")).data;
      assert.equal(state.keysEncrypted, false);
      assert.match(state.keysEncryptionReason, /hexadecimal/);
      const result = await closed.handle("settings", "saveInference", { key: "fixture-plaintext-opt-in" });
      assert.equal(result.ok, false);
      assert.match(result.error, /cannot encrypt keys.*sudo beezilla doctor/);
      assert.equal(existsSync(join(settingsDir, "inference.json")), false);
      const open = createBridge({ ...options, allowPlaintextKeys: true });
      assert.equal((await open.handle("settings", "saveInference", { key: "fixture-plaintext-opt-in" })).ok, true);
      assert.equal(JSON.parse(readFileSync(join(settingsDir, "inference.json"), "utf8")).encrypted, false);
      await open.handle("settings", "clear", "inference");
    });

    await check("an undecryptable provider key leaves other runtime providers configured", () => {
      const settingsDir = join(scratch, "runtime-storage");
      const wrongKey = join(scratch, "runtime-wrong.key");
      mkdirSync(settingsDir);
      createKeyFile(wrongKey);
      saveInference(settingsDir, { provider: "byok", key: "wrong-inference-key" }, loadCipher({ keyFile: wrongKey }));
      saveMusicKey(settingsDir, { key: "sk_fixture_music_key" }, cipher);
      const previous = process.env.BZ_ELEVEN_KEY;
      delete process.env.BZ_ELEVEN_KEY;
      const messages = [];
      try {
        createRuntimeEnv({ dataDir: settingsDir, cipher, log: (line) => messages.push(line) })();
        assert.equal(process.env.BZ_CHAT_KEY, undefined);
        assert.equal(process.env.BZ_ELEVEN_KEY, "sk_fixture_music_key");
        assert.deepEqual(messages, ["BeeZilla could not load the stored inference key."]);
      } finally {
        if (previous === undefined) delete process.env.BZ_ELEVEN_KEY;
        else process.env.BZ_ELEVEN_KEY = previous;
      }
    });

    await check("operator inference defaults survive until Settings saves a key and return when it is cleared", () => {
      const settingsDir = join(scratch, "operator-inference");
      mkdirSync(settingsDir);
      const configured = {
        BZ_CHAT_KEY: "fixture-operator-key", BZ_CHAT_BASE_URL: "https://inference.example.test/v1", BZ_CHAT_MODEL: "fixture/operator",
      };
      const saved = Object.fromEntries([...Object.keys(configured), "BZ_MUSIC_VIA_GATEWAY", "BZ_MANAGED_EXPIRED"]
        .map((name) => [name, process.env[name]]));
      const observed = () => Object.fromEntries(Object.keys(configured).map((name) => [name, process.env[name]]));
      try {
        Object.assign(process.env, configured);
        const apply = createRuntimeEnv({ dataDir: settingsDir, cipher });
        apply();
        assert.deepEqual(observed(), configured);
        saveInference(settingsDir, { provider: "byok", key: "fixture-saved-key", baseUrl: "https://saved.example.test/v1", model: "fixture/saved" }, cipher);
        apply();
        assert.deepEqual(observed(), {
          BZ_CHAT_KEY: "fixture-saved-key", BZ_CHAT_BASE_URL: "https://saved.example.test/v1", BZ_CHAT_MODEL: "fixture/saved",
        });
        rmSync(join(settingsDir, "inference.json"));
        apply();
        assert.deepEqual(observed(), configured);
      } finally {
        for (const [name, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });
  } finally {
    if (externalSearch === undefined) delete process.env.BZ_BRAVE_KEY;
    else process.env.BZ_BRAVE_KEY = externalSearch;
    for (const agent of [upstreamAgent, gatewayAgent]) agent?.destroy();
    for (const socket of sockets) socket.destroy();
    for (const server of [gateway, upstream]) {
      server.closeAllConnections();
      // An upgraded (WebSocket) socket is no longer tracked by the HTTP server, so
      // close() can wait on it forever over real TCP. The in-memory transport used
      // inside the build sandbox never showed this; the architect's TCP run hung here.
      if (server.listening) {
        await Promise.race([
          new Promise((resolve) => server.close(resolve)),
          new Promise((resolve) => setTimeout(resolve, 1000).unref()),
        ]);
      }
    }
  }
  return restriction;
}

async function scriptLayer() {
  const script = (name) => readFileSync(join(root, "linux/gateway", name), "utf8");
  await check("bridge methods post JSON and resolve failed requests without a browser", async () => {
    const requests = [];
    const opened = [];
    const navigations = [];
    const tabNavigations = [];
    const location = { pathname: "/buzzy/talk", search: "?x=1", assign: (path) => navigations.push(path) };
    let mode = 200;
    let listener;
    let navigated;
    const tabReady = new Promise((resolve) => { navigated = resolve; });
    const window = {
      location, open: (...args) => {
        opened.push(args);
        return { close() {}, location: { replace: (path) => { tabNavigations.push(path); navigated(); } } };
      },
      fetch: async (path, options) => {
        requests.push({ path, options });
        if (mode === 0) throw new Error("offline");
        return { status: mode, json: async () => ({ ok: true, data: {} }) };
      },
      BroadcastChannel: class {
        // eslint-disable-next-line @typescript-eslint/no-this-alias -- the test speaks to the page's one listener
        constructor(name) { assert.equal(name, "beezilla-connect"); listener = this; }
        close() {}
      },
      setTimeout: () => 1, clearTimeout: () => {},
    };
    runInNewContext(script("bridge.js"), { window });
    assert.equal(window.beezilla.server, true);
    await window.beezilla.settings.saveMusic({ key: "fixture" });
    assert.equal(requests[0].path, "/_bz/bridge/settings/saveMusic");
    assert.equal(requests[0].options.method, "POST");
    assert.equal(requests[0].options.credentials, "same-origin");
    assert.equal(requests[0].options.body, '{"key":"fixture"}');
    await window.beezilla.app.openLogs();
    assert.equal(opened[0][0], "/_bz/logs");
    const connect = window.beezilla.account.signin();
    assert.equal(opened[1][0], "about:blank");
    await tabReady;
    assert.equal(tabNavigations[0], "/_bz/connect");
    const account = { name: "Fixture Owner" };
    let broadcast;
    const announced = new Promise((resolve) => { broadcast = resolve; });
    runInNewContext(script("connect.js"), {
      document: { getElementById: () => ({ addEventListener() {}, removeAttribute() {} }) },
      window: {
        fetch: async (path) => {
          assert.equal(path, "/_bz/connect/status");
          return { ok: true, status: 200, json: async () => ({ state: "connected", account }) };
        },
        setTimeout: () => 1,
        BroadcastChannel: class {
          constructor(name) { assert.equal(name, "beezilla-connect"); }
          postMessage(answer) { listener.onmessage({ data: answer }); broadcast(); }
          close() {}
        },
      },
    });
    await announced;
    const answer = await connect;
    assert.equal(answer.data.ok, true);
    assert.equal(answer.data.account.name, account.name);
    mode = 401;
    assert.equal((await window.beezilla.settings.get()).ok, false);
    assert.equal(navigations[0], "/_bz/login?next=%2Fbuzzy%2Ftalk%3Fx%3D1");
    mode = 0;
    assert.match((await window.beezilla.app.version()).error, /Try again/);
    assert.match((await window.beezilla.settings.connect()).error, /Try again/);
  });

  await check("setup script fills the fragment code and clears it without a navigation", () => {
    const input = {};
    const calls = [];
    runInNewContext(script("setup.js"), {
      window: {
        location: { hash: "#code=ABCDE-FGHJK", pathname: "/_bz/setup", search: "?ready=1" },
        history: { replaceState: (...args) => calls.push(args) },
      },
      document: { getElementById: () => input },
    });
    assert.equal(input.value, "ABCDE-FGHJK");
    assert.deepEqual(calls, [[null, "", "/_bz/setup?ready=1"]]);
  });
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { if (err.code === "ESRCH") return false; throw err; }
}

async function until(test, timeout, message) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await test()) return;
    if (Date.now() >= deadline) throw new Error(message);
    await delay(100);
  }
}

async function realLayer() {
  let port;
  // Leave enough room at the end of the TCP range for the shifted scan.
  do {
    const reserved = createServer();
    port = await listen(reserved);
    await new Promise((resolve) => reserved.close(resolve));
  } while (port >= 65511);
  const state = mkdtempSync(join(scratch, "real-"));
  const keyFile = join(state, "secret.key");
  createKeyFile(keyFile);
  let cloudUrl;
  const cloudKey = "bzd_fixture_device_for_gateway_process";
  const cloudToken = "bz1.fixture_gateway_inference.signature";
  const identity = { name: "Linux Fixture Owner", email: "owner@example.test" };
  let revokeCloud = false;
  const cloud = createServer(async (req, res) => {
    for await (const _ of req) { /* Drain the device request body before answering. */ }
    let answer;
    if (req.url === "/api/device/code") answer = {
      device_code: "fixture_gateway_device_code", user_code: "BEEZ-1234", verification_uri: cloudUrl + "/device",
      verification_uri_complete: cloudUrl + "/device?code=BEEZ-1234", expires_in: 600, interval: 1,
    };
    else if (req.url === "/api/device/token") answer = { credential: cloudKey, account: identity, grant_id: "fixture-grant" };
    else if (req.url === "/api/device/mint" && req.headers.authorization === "Bearer " + cloudKey) {
      if (revokeCloud) return res.writeHead(403, { "content-type": "text/plain" }).end("forbidden");
      answer = {
        ok: true, account: identity,
        inference: { ok: true, token: cloudToken, expiresInSeconds: 10, baseUrl: cloudUrl + "/inference", model: "fixture/cloud-model" },
        search: { ok: false, notDeployed: true }, music: { ok: false, notDeployed: true },
      };
    }
    else if (req.url === "/inference/models" && req.headers.authorization === "Bearer " + cloudToken) answer = { data: ["fixture/cloud-model"] };
    res.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(answer ?? {}));
  });
  cloudUrl = "http://127.0.0.1:" + await listen(cloud);
  const origin = "https://127.0.0.1:" + port;
  // Use a dedicated keep-alive pool for the service. Its test-only certificate
  // is verified separately by the TLS suite, never through the public trust store.
  const agent = new HttpsAgent({ keepAlive: true, rejectUnauthorized: false });
  const child = spawn(process.execPath, [join(root, "linux/gateway.mjs")], {
    cwd: root, stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env, BZ_STATE_DIR: state, BZ_LISTEN: "127.0.0.1:" + port, BZ_TLS: "self-signed",
      // PORT also forces the collision on gateways that predate BZ_RUNTIME_PORT.
      BZ_RUNTIME_PORT: String(port), PORT: String(port),
      BZ_SECRET_KEY_FILE: keyFile, BZ_PUBLIC_URL: "", BZ_PUBLIC_HOSTS: "", BZ_TRUST_PROXY: "loopback", BZ_PROXY_SECRET: "", BZ_CONTAINER: "0",
      BZ_CLOUD_URL: cloudUrl, BZ_CHAT_KEY: "", BZ_CHAT_BASE_URL: "", BZ_CHAT_MODEL: "",
    },
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => { output = (output + chunk).slice(-16_384); });
  }
  const exited = once(child, "exit");
  exited.catch(() => {});
  const runtimeFile = join(state, "data/runtime.json");
  const go = (path, options) => exchange(port, path, { ...options, secure: true, agent });
  try {
    await until(async () => {
      if (child.exitCode != null || child.signalCode) {
        if (!existsSync(appEntry) || output.includes("The built local runtime is missing")) {
          throw Object.assign(new Error("The built runtime disappeared while starting."), { code: "BUILD_MISSING" });
        }
        throw new Error("Gateway exited early with code " + child.exitCode + ". " + output.trim().split("\n").slice(-6).join(" "));
      }
      try { return JSON.parse((await go("/_bz/health")).text).ok === true; } catch { return false; }
    }, 95_000, "The real gateway did not become ready.");
    const setupCode = readFileSync(join(state, "gateway/setup-code.txt"), "utf8").trim();
    const { pid, port: runtimePort } = JSON.parse(readFileSync(runtimeFile, "utf8"));
    let runningPid = pid;
    let cookie;

    await check("the service journal points to setup while keeping the code private", () => {
      assert.match(output, /Run sudo beezilla setup to see the one-time setup code/);
      assert.equal(output.split("Local users can spoof client addresses.").length - 1, 1);
      assert.ok(!output.includes(setupCode));
      assert.ok(!output.includes("#code="));
    });

    await check("real gateway stays healthy when the requested runtime port equals the listener", async () => {
      const health = await go("/_bz/health");
      assert.equal(health.status, 200);
      assert.deepEqual(JSON.parse(health.text), { ok: true });
      assert.ok(Number.isInteger(runtimePort) && runtimePort > port && runtimePort <= port + 25);
    });

    await check("real gateway redirects unsigned HTML and returns 401 for unsigned APIs", async () => {
      const page = await go("/buzzy/talk", { headers: { accept: "text/html" } });
      assert.equal(page.status, 302);
      assert.equal(page.headers.location, "/_bz/login?next=%2Fbuzzy%2Ftalk");
      const api = await go("/api/auth/get-session");
      assert.equal(api.status, 401);
      assert.deepEqual(JSON.parse(api.text), { ok: false, code: "signin_required" });
    });

    await check("real setup rejects a short password and then creates an owner cookie", async () => {
      const page = await go("/_bz/setup");
      assert.match(page.text, /\/_bz\/static\/setup\.js/);
      assert.ok(!page.text.includes(setupCode));
      assert.match(page.text, /SHA-256 fingerprint/);
      const short = await go("/_bz/setup", form(origin, { code: setupCode, password: "short" }));
      assert.equal(short.status, 401);
      assert.match(short.text, /at least 15/);
      const setup = await go("/_bz/setup", form(origin, { code: setupCode, password }));
      assert.equal(setup.status, 303);
      assert.equal(setup.headers.location, "/buzzy/talk");
      assert.match(setup.headers["set-cookie"][0], /^__Host-bz_session=.+; HttpOnly; Path=\/; SameSite=Lax; Max-Age=2592000; Secure$/);
      cookie = setup.headers["set-cookie"][0].split(";", 1)[0];
      const stale = await go("/_bz/setup", { headers: { cookie: "" } });
      assert.equal(stale.status, 303);
      assert.equal(stale.headers.location, "/_bz/login");
      const login = await go("/_bz/login", { headers: { cookie } });
      assert.equal(login.status, 303);
      assert.equal(login.headers.location, "/buzzy/talk");
    });

    await check("real gateway serves Talk, local_owner, capabilities, and Settings", async () => {
      const talk = await go("/buzzy/talk", { headers: { accept: "text/html", cookie } });
      assert.equal(talk.status, 200);
      assert.match(talk.text, /id="chatInput"/);
      assert.equal(talk.text.split(bridgeTag).length - 1, 1);
      const session = await go("/api/auth/get-session", { headers: { cookie } });
      assert.equal(session.status, 200);
      assert.equal(JSON.parse(session.text).user.id, "local_owner");
      assert.equal((await go("/api/buzzy/capabilities", { headers: { cookie } })).status, 200);
      const settings = await go("/_bz/bridge/settings/get", json(origin, null, cookie));
      assert.equal(JSON.parse(settings.text).ok, true);
    });

    await check("real gateway rejects a cross-site POST", async () => {
      const response = await go("/_bz/bridge/settings/get", json("https://evil.example", null, cookie));
      assert.equal(response.status, 403);
      assert.equal(JSON.parse(response.text).code, "cross_site");
    });

    await check("real gateway connects through the device flow and hands Nitro the relay and adopted identity", async () => {
      const start = await go("/_bz/bridge/account/signin", json(origin, null, cookie));
      assert.equal(JSON.parse(start.text).data.userCode, "BEEZ-1234");
      await until(async () => {
        const status = await go("/_bz/connect/status", { headers: { cookie } });
        return JSON.parse(status.text).state === "connected";
      }, 35_000, "The gateway did not complete account connect.");
      runningPid = JSON.parse(readFileSync(runtimeFile, "utf8")).pid;
      assert.notEqual(runningPid, pid);
      assert.equal(alive(pid), false);
      const session = await go("/api/auth/get-session", { headers: { cookie } });
      assert.equal(JSON.parse(session.text).user.name, identity.name);
      const settings = JSON.parse((await go("/_bz/bridge/settings/get", json(origin, null, cookie))).text).data;
      assert.equal(settings.inference.provider, "beezilla");
      assert.match(settings.inference.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/inference$/);
      const cipher = loadCipher({ keyFile });
      const saved = JSON.parse(readFileSync(join(state, "data/inference.json"), "utf8"));
      const relayKey = cipher.decrypt(saved.keyCipher);
      const relay = await fetch(settings.inference.baseUrl + "/models", {
        headers: { authorization: "Bearer " + relayKey }, signal: AbortSignal.timeout(4000),
      });
      assert.deepEqual(await relay.json(), { data: ["fixture/cloud-model"] });
      assert.ok(!output.includes(cloudKey) && !output.includes(cloudToken) && !output.includes(relayKey));
    });

    await check("real gateway removes revoked account access, reloads Nitro, and signals Talk to reconnect", async () => {
      revokeCloud = true;
      const managedPid = runningPid;
      await until(async () => {
        const status = await go("/_bz/connect/status", { headers: { cookie } });
        if (JSON.parse(status.text).state !== "revoked" || !existsSync(runtimeFile)) return false;
        const runtime = JSON.parse(readFileSync(runtimeFile, "utf8"));
        if (runtime.pid === managedPid || JSON.parse((await go("/_bz/health")).text).ok !== true) return false;
        runningPid = runtime.pid;
        return true;
      }, 35_000, "The real gateway did not reload Nitro after revocation.");
      assert.equal(alive(managedPid), false);
      assert.equal(existsSync(join(state, "gateway/device.json")), false);
      assert.equal(existsSync(join(state, "data/inference.json")), false);
      const session = await go("/api/auth/get-session", { headers: { cookie } });
      assert.notEqual(JSON.parse(session.text).user.name, identity.name);
      const settings = JSON.parse((await go("/_bz/bridge/settings/get", json(origin, null, cookie))).text).data;
      assert.equal(settings.inference.expired, true);
      assert.equal(settings.inference.baseUrl, undefined);
      const turn = await go("/api/buzzy/chat", json(origin, { message: "This should not reach a provider." }, cookie));
      assert.match(turn.text, /^event: done\ndata: .*"code":"managed_expired"/);
    });

    await check("five real wrong passwords back off and produce audit lines", async () => {
      const waits = [];
      const login = form(origin, { password: "this is a wrong password" });
      for (let i = 0; i < 5; i++) {
        const result = await go("/_bz/login", login);
        assert.equal(result.status, 401);
        if (i < 2) continue;
        waits.push(Number(result.headers["retry-after"]));
        if (i === 2) assert.equal((await go("/_bz/login", login)).status, 429);
        if (i < 4) await delay(waits.at(-1) * 1000 + 100);
      }
      assert.deepEqual(waits, [1, 2, 4]);
      const log = readFileSync(join(state, "gateway/audit.log"), "utf8");
      assert.equal(log.trim().split("\n").map((line) => JSON.parse(line))
        .filter((entry) => entry.event === "sign-in-failed").length, 5);
      assert.ok(!log.includes("this is a wrong password"));
    });

    await check("real logout revokes the cookie and returns the API to 401", async () => {
      const logout = await go("/_bz/logout", { method: "POST", headers: { origin, cookie } });
      assert.equal(logout.status, 303);
      assert.match(logout.headers["set-cookie"][0], /Max-Age=0/);
      assert.equal((await go("/api/auth/get-session", { headers: { cookie } })).status, 401);
    });

    await check("SIGTERM stops the real runtime and removes its handshake within 40 seconds", async () => {
      child.kill("SIGTERM");
      await until(() => child.exitCode !== null || child.signalCode, 39_500, "Gateway did not exit within 40 seconds.");
      assert.deepEqual(await exited, [0, null]);
      assert.equal(alive(runningPid), false);
      assert.equal(existsSync(runtimeFile), false);
    });
  } finally {
    agent.destroy();
    if (child.exitCode === null && !child.signalCode) {
      child.kill("SIGTERM");
      if (!(await Promise.race([exited.then(() => true, () => true), delay(40_000, false, { ref: false })]))) {
        child.kill("SIGKILL");
        await exited.catch(() => {});
      }
    }
    cloud.closeAllConnections();
    await new Promise((resolve) => cloud.close(resolve));
    rmSync(state, { recursive: true, force: true });
  }
}

try {
  const restriction = await fakeLayer();
  await scriptLayer();

  let retried = false;
  for (;;) {
    try {
      if (!existsSync(appEntry)) throw Object.assign(new Error("Missing built runtime."), { code: "BUILD_MISSING" });
      if (restriction) {
        console.log("SKIP  real runtime — this environment denied loopback TCP bind (" + restriction + ")");
        break;
      }
      await realLayer();
      break;
    } catch (err) {
      if (err.code !== "BUILD_MISSING") {
        await check("real gateway starts and answers health", () => { throw err; });
        break;
      }
      if (retried) {
        console.log("SKIP  real runtime — .output/server/index.mjs is missing after a 30-second retry");
        break;
      }
      retried = true;
      console.log("INFO  waiting 30 seconds for the runtime build");
      await delay(30_000);
    }
  }
} catch (error) {
  await check("gateway test fixtures started", () => { throw error; });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;
