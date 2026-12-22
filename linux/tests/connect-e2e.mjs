#!/usr/bin/env node
/**
 * BeeZilla for Linux: "Connect BeeZilla account", end to end, against a LOCAL copy of the website.
 *
 * What it proves (RFC 8628 device-code flow, both halves running for real):
 *   - a Linux server asks the account service for a code, someone approves it as a signed-in user,
 *     the server exchanges it, keeps the credential encrypted (mode 0600) and mints managed tokens;
 *   - a chat request leaves the BeeZilla runtime, goes through the gateway's loopback relay with the
 *     managed token to the website's inference gateway, and reaches a stub model provider (search too);
 *   - sign-out revokes the grant on the website and clears local state; a restart keeps the connection;
 *   - the unhappy paths: denied, expired, slow_down, too many codes, a wrong or reused code, a revoked
 *     grant, and the website being down (before, during and after a connection).
 *
 * Nothing here can touch the real beezilla.net or any real account: the website is a build of the
 * repository run in memory (embedded Postgres, no DATABASE_URL, no mail or provider keys, a clean
 * environment), BZ_CLOUD_URL points at a loopback "front door" this script owns, and the only user
 * is a throwaway one signed in with the website's dev mail inbox.
 *
 *   node linux/tests/connect-e2e.mjs
 *
 * Needs (all local, nothing is downloaded):
 *   BZ_E2E_SITE   path to a BUILT checkout of the website half, main at or after PR #708:
 *                   (cd <checkout> && npm ci && node scripts/sync-private.mjs && NODE_ENV=production npm run build)
 *                 (the build's missing database payload is restored from node_modules, as the product's launcher does)
 *   this checkout installed (npm ci); for the "gateway" part also built (npm run build), because the
 *   gateway starts the real local runtime from .output/server/index.mjs.
 *
 * Optional:
 *   BZ_E2E_CDP      DevTools address of a windowless browser (ai-screen.sh browser): the approval is then
 *                   done on the real /buzzy/device page instead of the API call the page makes.
 *   BZ_E2E_ONLY     "protocol", "gateway", or both (default): protocol = connect.mjs driven directly,
 *                   gateway = the packaged linux/gateway.mjs with its runtime, relay and bridge.
 *   BZ_E2E_REPORT   write a plain markdown report of every check to this file.
 *   BZ_E2E_KEEP=1   keep the scratch folder (linux/.cache/connect-e2e-*) for a look afterwards.
 *   BZ_E2E_BAIL=1   stop at the first failed check (handy when you break something on purpose to see it caught).
 *
 * Exit code: 0 all checks passed, 1 a check failed, 2 a prerequisite is missing.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { hostname as machineHostname, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadInference } from "../../scripts/lib/inference.mjs";
import { loadManagedSearch } from "../../scripts/lib/search-keys.mjs";
import { loadCipher } from "../gateway/cipher.mjs";
import { createConnect } from "../gateway/connect.mjs";

const ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const SITE = process.env.BZ_E2E_SITE ? resolve(process.env.BZ_E2E_SITE) : "";
const CDP = process.env.BZ_E2E_CDP?.trim() ?? "";
const ONLY = new Set((process.env.BZ_E2E_ONLY ?? "protocol,gateway").split(",").map((part) => part.trim()).filter(Boolean));
const UNKNOWN_PARTS = [...ONLY].filter((part) => !["protocol", "gateway"].includes(part));
const REPORT = process.env.BZ_E2E_REPORT?.trim() ?? "";
const KEEP = process.env.BZ_E2E_KEEP === "1";
const BAIL = process.env.BZ_E2E_BAIL === "1";
const SITE_ENTRY = SITE && join(SITE, ".output/server/index.mjs");
const RUNTIME_ENTRY = join(ROOT, ".output/server/index.mjs");
const MODEL = "e2e-chat-model";
const STUB_REPLY = "Hello from the BeeZilla end-to-end stub model.";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ──────────────────────────────────────────────────────────────── prerequisites
const missing = [];
if (!SITE) missing.push("Set BZ_E2E_SITE to a built checkout of the website half (main at or after PR #708).");
else if (!existsSync(join(SITE, "src/lib/device-grants.server.ts"))) missing.push(SITE + " has no device-code code (src/lib/device-grants.server.ts). Use main at or after PR #708.");
else if (!existsSync(SITE_ENTRY)) missing.push("No built website at " + SITE_ENTRY + ". Build it: npm ci && node scripts/sync-private.mjs && NODE_ENV=production npm run build");
if (!existsSync(join(ROOT, "node_modules"))) missing.push("Run npm ci in " + ROOT + " first.");
if (UNKNOWN_PARTS.length || !ONLY.size) missing.push("BZ_E2E_ONLY must be protocol, gateway, or both separated by a comma (got " + JSON.stringify(process.env.BZ_E2E_ONLY ?? "") + ").");
if (CDP && !missing.length) {
  const alive = await fetch(CDP.replace(/\/$/, "") + "/json/version", { signal: AbortSignal.timeout(5_000) }).then((res) => res.ok, () => false);
  if (!alive) missing.push("BZ_E2E_CDP is set but nothing answers at " + CDP + ". Start a windowless browser, or leave BZ_E2E_CDP out to use the API the pages call.");
}
if (missing.length) {
  console.error(missing.join("\n"));
  process.exit(2);
}

// ──────────────────────────────────────────────────────────────── reporting
// Every value that must never be printed is registered here; redact() also masks the shapes of the
// device credential, managed tokens and 43-character secrets.
const secrets = new Set();
const keep = (value) => { if (typeof value === "string" && value.length >= 12) secrets.add(value); return value; };
const MACHINE = machineHostname();
function redact(value) {
  let text = String(value ?? "");
  for (const secret of secrets) text = text.split(secret).join("<redacted>");
  return text
    .replace(/bzd_[A-Za-z0-9_-]{8,}/g, "bzd_<redacted>")
    .replace(/\bbz1\.[\w.-]{8,}/g, "bz1.<redacted>")
    .replace(/(?<![\w-])[A-Za-z0-9_-]{43}(?![\w-])/g, "<43-char secret>")
    .split(MACHINE || "\0").join("<this-machine>")
    .split(ROOT).join("<repo>")
    .split(process.env.HOME || "\0").join("~");
}

const results = [];
const cleanups = [];
let failures = 0;
let group = "";
class Abort extends Error {}
class Bail extends Error {}
class Fatal extends Error {}
function record(status, name, detail, ms = 0) {
  results.push({ group: redact(group), status, name: redact(name), detail: redact(detail ?? ""), ms });
  const mark = status === "pass" ? "PASS" : status === "skip" ? "SKIP" : "FAIL";
  const line = mark + "  " + name + (detail ? "  — " + redact(detail) : "");
  if (status === "fail") console.error(line); else console.log(line);
}
async function check(name, run, { required = false } = {}) {
  const started = Date.now();
  try {
    const detail = await run();
    if (detail === false) throw new Error("the check came back false (a check must throw, or return text, or nothing)");
    record("pass", name, typeof detail === "string" ? detail : "", Date.now() - started);
    return true;
  } catch (err) {
    failures++;
    record("fail", name, err?.message ?? String(err), Date.now() - started);
    if (BAIL) throw new Bail(name);
    if (required) throw new Abort(name);
    return false;
  }
}
const step = (name, run) => check(name, run, { required: true });
const skip = (name, why) => record("skip", name, why);
async function scenario(title, run) {
  group = title;
  console.log("\n== " + title);
  try { await run(); } catch (err) {
    if (err instanceof Bail) throw err;
    if (err instanceof Abort) console.log("   (the rest of this part is skipped: a step it needs failed)");
    else { failures++; record("fail", "unexpected error", err?.stack ?? String(err)); if (BAIL) throw new Bail("unexpected error"); }
  } finally {
    // Whatever a scenario left running (a connection still polling for an approval that never came) must not
    // leak into the next one's counts: one failure should stay one failure.
    while (cleanups.length) await Promise.resolve(cleanups.pop()()).catch(() => {});
  }
}

// ──────────────────────────────────────────────────────────────── small helpers
async function freePort() {
  const probe = createNetServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}
async function waitFor(run, { timeout = 30_000, every = 200, what = "the condition" } = {}) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    try { const value = await run(); if (value) return value; } catch (err) { if (err instanceof Fatal) throw err; last = err; }
    if (Date.now() > end) throw new Error("gave up after " + timeout / 1000 + " s waiting for " + what + (last ? " (" + last.message + ")" : ""));
    await sleep(every);
  }
}
const mode = (path) => statSync(path).mode & 0o777;
const sha = (value) => createHash("sha256").update(value).digest("hex").slice(0, 10);
const parseJson = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
const seconds = (ms) => (ms / 1000).toFixed(1) + " s";
const octal = (value) => value.toString(8);

const children = new Set();
function spawnLogged(label, args, { env, cwd }) {
  const child = spawn(process.execPath, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
  const proc = { label, child, text: "", exited: false, code: null };
  const add = (chunk) => { proc.text += chunk; if (proc.text.length > 4_000_000) proc.text = proc.text.slice(-3_000_000); };
  child.stdout.on("data", add);
  child.stderr.on("data", add);
  proc.done = new Promise((done) => child.once("exit", (code, signal) => { proc.exited = true; proc.code = code ?? signal; children.delete(proc); done(proc.code); }));
  children.add(proc);
  return proc;
}
async function stopProc(proc, patience = 25_000) {
  if (proc.exited) return proc.code;
  proc.child.kill("SIGTERM");
  const timer = setTimeout(() => proc.child.kill("SIGKILL"), patience);
  await proc.done;
  clearTimeout(timer);
  return proc.code;
}
// Newest first: the gateway (which stops its own runtime) goes before the website it talks to.
async function stopChildren() {
  for (const proc of [...children].reverse()) await stopProc(proc, 30_000).catch(() => {});
}
process.on("exit", () => { for (const proc of children) proc.child.kill("SIGKILL"); });
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    stopChildren().finally(() => process.exit(130));
  });
}

const cacheDir = join(ROOT, "linux/.cache");
mkdirSync(cacheDir, { recursive: true });
const scratch = mkdtempSync(join(cacheDir, "connect-e2e-"));
const existsFile = (path) => existsSync(path);

// ──────────────────────────────────────────────────────────────── a guard: nothing may leave this machine
// Every process this script starts is told to send anything that is not loopback to a proxy that refuses it
// and writes it down (Node 24 and later honour these variables for fetch and http). At the end the run can then
// say that nothing in the website, the gateway or its runtime that uses Node's own HTTP clients tried to reach
// beezilla.net or anywhere else. It cannot see a program that opens raw sockets or ignores the variables, so the
// run is also pointed at loopback by configuration: BZ_CLOUD_URL, the provider URLs and the update feed.
// A probe at the start shows whether the guard works on this Node.
const PROBE_HOST = "guard-selftest.invalid";
async function startGuard() {
  const hits = [];
  const note = (method, target) => hits.push({ at: Date.now(), method, target: String(target).replace(/[?#].*$/, "") });
  const server = http.createServer((req, res) => { note(req.method, req.url); res.writeHead(403, { connection: "close" }); res.end("refused by the end-to-end guard"); });
  server.on("connect", (req, socket) => { note("CONNECT", req.url); socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n"); });
  server.listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const url = "http://127.0.0.1:" + server.address().port;
  const loopback = "127.0.0.1,localhost,::1";
  const env = { NODE_USE_ENV_PROXY: "1", HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY: loopback, no_proxy: loopback };
  const probe = spawn(process.execPath, ["-e", "fetch('http://" + PROBE_HOST + "/probe').catch(() => {}).finally(() => setTimeout(() => process.exit(0), 200));"], { env: { PATH: process.env.PATH, ...env }, stdio: "ignore" });
  await new Promise((done) => { probe.once("exit", done); probe.once("error", done); setTimeout(done, 10_000); });
  probe.kill("SIGKILL");
  const active = hits.some((hit) => hit.target.includes(PROBE_HOST));
  return { hits, env, active, close: () => { server.close(); server.closeAllConnections(); } };
}
let guard = null;
const guardEnv = () => guard?.env ?? {};

// ──────────────────────────────────────────────────────────────── the stub model + search provider
async function startStub() {
  const providerKey = keep("stub-provider-" + randomBytes(12).toString("hex"));
  const braveKey = keep("stub-search-" + randomBytes(12).toString("hex"));
  const calls = { chat: [], models: [], search: [], other: [] };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://stub");
    const entry = { at: Date.now(), method: req.method, path: url.pathname, query: url.search, authorization: req.headers.authorization, subscription: req.headers["x-subscription-token"], raw };
    const send = (status, body, type = "application/json") => { res.writeHead(status, { "content-type": type }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      calls.chat.push(entry);
      if (req.headers.authorization !== "Bearer " + providerKey) return send(401, { error: { message: "wrong provider key" } });
      const body = parseJson(raw) ?? {};
      const created = Math.floor(Date.now() / 1000);
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        const chunk = (delta, finish = null) => "data: " + JSON.stringify({ id: "stub-1", object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n";
        res.write(chunk({ role: "assistant", content: "" }));
        const slow = raw.includes("e2e-slow-stream");
        for (const [index, word] of STUB_REPLY.split(" ").entries()) {
          res.write(chunk({ content: word + " " }));
          if (slow && index === 0) await sleep(900);
        }
        res.write(chunk({}, "stop"));
        return res.end("data: [DONE]\n\n");
      }
      return send(200, { id: "stub-1", object: "chat.completion", created, model: body.model, choices: [{ index: 0, message: { role: "assistant", content: STUB_REPLY }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 8, total_tokens: 13 } });
    }
    if (req.method === "GET" && url.pathname === "/v1/models") {
      calls.models.push(entry);
      if (req.headers.authorization !== "Bearer " + providerKey) return send(401, { error: { message: "wrong provider key" } });
      return send(200, { object: "list", data: [{ id: MODEL, object: "model" }] });
    }
    if (req.method === "GET" && url.pathname === "/brave/search") {
      calls.search.push(entry);
      if (req.headers["x-subscription-token"] !== braveKey) return send(401, { error: "wrong search key" });
      const q = url.searchParams.get("q") ?? "";
      return send(200, { web: { results: [{ title: "Stub result for " + q, url: "https://example.test/" + encodeURIComponent(q), description: "From the end-to-end stub search provider." }] } });
    }
    calls.other.push(entry);
    return send(404, { error: "not found" });
  });
  server.listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  return { origin, providerKey, braveKey, calls, close: () => { server.close(); server.closeAllConnections(); } };
}

// ──────────────────────────────────────────────────────────────── the front door
// A pass-through in front of the website. It is the one address the gateway's BZ_CLOUD_URL names, so
// the website can be switched off and on without losing its in-memory data, every call to the account
// service is recorded (for the checks, never printed), and the address the website sees can be chosen
// per part of the run (the website allows 3 open codes and 10 codes an hour per address).
function createFront({ port, targetPort }) {
  const calls = [];
  const injections = [];
  let server = null;
  let clientIp = "127.0.0.1";
  const handler = (req, res) => {
    const started = Date.now();
    const path = req.url.split("?")[0];
    const recorded = path.startsWith("/api/device/");
    const chunks = [];
    const entry = { at: started, ip: clientIp, method: req.method, path: req.url, status: 0, auth: req.headers.authorization ? sha(req.headers.authorization) : "", injected: false };
    if (!recorded) {
      const up = http.request({ host: "127.0.0.1", port: targetPort, method: req.method, path: req.url, agent: false, headers: { ...req.headers, "x-real-ip": clientIp } }, (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
        answer.on("end", () => { entry.status = answer.statusCode; entry.ms = Date.now() - started; calls.push(entry); });
      });
      up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      res.on("close", () => up.destroy());
      return void req.pipe(up);
    }
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      entry.reqBody = parseJson(body.toString("utf8"));
      const injection = injections.find((item) => item.times > 0 && path.startsWith(item.path));
      if (injection) {
        injection.times--;
        entry.status = injection.status;
        entry.injected = true;
        entry.resBody = injection.body;
        calls.push(entry);
        res.writeHead(injection.status, { "content-type": "application/json" });
        return void res.end(JSON.stringify(injection.body));
      }
      const up = http.request({ host: "127.0.0.1", port: targetPort, method: req.method, path: req.url, agent: false, headers: { ...req.headers, "x-real-ip": clientIp } }, (answer) => {
        const parts = [];
        answer.on("data", (chunk) => parts.push(chunk));
        answer.on("end", () => {
          const text = Buffer.concat(parts);
          entry.status = answer.statusCode;
          entry.resBody = parseJson(text.toString("utf8"));
          entry.ms = Date.now() - started;
          calls.push(entry);
          res.writeHead(answer.statusCode, answer.headers);
          res.end(text);
        });
      });
      up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      up.end(body);
    });
  };
  async function listen() {
    server = http.createServer(handler);
    server.keepAliveTimeout = 30_000;
    server.listen(port, "127.0.0.1");
    await new Promise((done, fail) => { server.once("listening", done); server.once("error", fail); });
  }
  async function close() {
    if (!server) return;
    const closing = server;
    server = null;
    await new Promise((done) => { closing.close(done); closing.closeAllConnections(); });
  }
  return {
    port, calls, injections, up: listen, down: close, isUp: () => Boolean(server),
    setClientIp: (ip) => { clientIp = ip; },
    inject: (item) => injections.push({ times: 1, ...item }),
    since: (at, prefix = "") => calls.filter((call) => call.at >= at && call.path.startsWith("/api/device/" + prefix)),
  };
}

// ──────────────────────────────────────────────────────────────── a clock that can be moved forward
// A tiny preload that makes `Date` read an offset file, so "15 minutes later" needs no waiting.
function makeClock(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "clock-offset-ms");
  writeFileSync(file, "0");
  const preload = join(dir, "clock.mjs");
  writeFileSync(preload, [
    'import { readFileSync } from "node:fs";',
    "const RealDate = Date;",
    "let cached = 0, readAt = 0;",
    'const offset = () => { const t = RealDate.now(); if (t - readAt > 25) { readAt = t; try { cached = Number(readFileSync(process.env.BZ_E2E_CLOCK_FILE, "utf8")) || 0; } catch { cached = 0; } } return cached; };',
    "class ShiftedDate extends RealDate {",
    "  constructor(...args) { if (args.length === 0) super(RealDate.now() + offset()); else super(...args); }",
    "  static now() { return RealDate.now() + offset(); }",
    "}",
    "globalThis.Date = ShiftedDate;",
  ].join("\n"));
  return { preload, file, shift: async (ms) => { writeFileSync(file, String(ms)); await sleep(120); } };
}

// ──────────────────────────────────────────────────────────────── the local website
function ipBucket() {
  let next = 10;
  return () => "198.51.100." + (10 + (next++ - 10) % 240);
}
const freshIp = ipBucket();

async function startSite(stub) {
  const sitePort = await freePort();
  const frontPort = await freePort();
  const origin = "http://127.0.0.1:" + frontPort;
  const front = createFront({ port: frontPort, targetPort: sitePort });
  await front.up();
  const dir = join(scratch, "site");
  const mailDir = join(dir, "mail");
  mkdirSync(mailDir, { recursive: true });
  // The website's clock can be moved forward from here (a code "ten minutes later") without waiting.
  // The shifted Date also moves the embedded Postgres, whose now() reads the JavaScript clock.
  const { preload, file: clockFile } = makeClock(dir);
  const signingKey = keep(randomBytes(32).toString("hex"));
  const env = {
    PATH: process.env.PATH, HOME: dir, TMPDIR: dir, LANG: "C.UTF-8",
    NODE_ENV: "production", PORT: String(sitePort), HOST: "127.0.0.1",
    AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: mailDir,
    BETTER_AUTH_URL: origin, BETTER_AUTH_TRUSTED_ORIGINS: origin, BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    BZ_CONSUMER_HOSTS: "127.0.0.1", BZ_DEFAULT_PLAN: "pro",
    BZ_INFERENCE_SIGNING_KEY: signingKey, BZ_INFERENCE_BASE_URL: origin + "/api/inference", BZ_INFERENCE_MODEL: MODEL,
    BZ_CHAT_BASE_URL: stub.origin + "/v1", BZ_CHAT_KEY: stub.providerKey,
    BZ_SEARCH_GATEWAY_URL: origin + "/api/search", BZ_BRAVE_KEY: stub.braveKey, BZ_BRAVE_URL: stub.origin + "/brave/search",
    BZ_E2E_CLOCK_FILE: clockFile, ...guardEnv(),
  };
  // A plain build leaves out the embedded database's wasm and data files (Nitro bundles the JavaScript only). The
  // product's own launcher, scripts/beezilla-local.mjs, restores them from node_modules the same way before it starts.
  const payloadDir = join(SITE, ".output/server/_libs");
  for (const file of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
    if (existsSync(join(payloadDir, file))) continue;
    const source = join(SITE, "node_modules/@electric-sql/pglite/dist", file);
    if (!existsSync(source)) throw new Fatal("the website build has no " + file + " and " + source.replace(SITE, "<website>") + " is missing too: run npm ci in the website checkout");
    copyFileSync(source, join(payloadDir, file));
    console.log("note: restored " + file + " into the website's build (.output/server/_libs), as scripts/beezilla-local.mjs does");
  }
  const proc = spawnLogged("website", ["--import", pathToFileURL(preload).href, SITE_ENTRY], { env, cwd: SITE });
  await waitFor(async () => {
    if (proc.exited) throw new Fatal("the local website exited (" + proc.code + "): " + redact(proc.text.split("\n").slice(-8).join(" | ")));
    return (await fetch("http://127.0.0.1:" + sitePort + "/buzzy/device", { signal: AbortSignal.timeout(5000) })).status === 200;
  }, { timeout: 150_000, every: 400, what: "the local website to answer" });

  async function api(method, path, { cookie, json, headers = {}, from = origin } = {}) {
    // A busy machine can make the website slow; allow it plenty of time, and say which call gave up.
    try {
      const res = await fetch(origin + path, {
        method, redirect: "manual", signal: AbortSignal.timeout(90_000),
        headers: { connection: "close", ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(from ? { origin: from } : {}), ...(cookie ? { cookie } : {}), ...headers },
        body: json === undefined ? undefined : JSON.stringify(json),
      });
      const text = await res.text();
      return { status: res.status, body: parseJson(text) ?? text, headers: res.headers };
    } catch (err) { throw new Error("the website call " + method + " " + path + " failed: " + (err?.message ?? err)); }
  }
  const users = new Map();
  async function signIn(email, name) {
    const asked = await api("POST", "/api/auth/sign-in/magic-link", { json: { email, callbackURL: "/" } });
    assert.equal(asked.status, 200, "magic-link request answered " + asked.status);
    const link = await waitFor(() => {
      const file = join(mailDir, "outbound-mail.jsonl");
      if (!existsSync(file)) return null;
      for (const line of readFileSync(file, "utf8").trim().split("\n").reverse()) {
        const mail = parseJson(line);
        if (mail?.to === email && mail.actionUrl) return mail.actionUrl;
      }
      return null;
    }, { timeout: 15_000, what: "the sign-in mail in the dev inbox" });
    assert.equal(new URL(link).origin, origin, "the sign-in mail points somewhere other than the local website");
    const verified = await fetch(link, { redirect: "manual", signal: AbortSignal.timeout(90_000), headers: { connection: "close" } });
    const cookie = verified.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    assert.ok(cookie.includes("session_token"), "no session cookie after the magic link (" + verified.status + ")");
    if (name) assert.equal((await api("POST", "/api/auth/update-user", { cookie, json: { name } })).status, 200);
    const session = await api("GET", "/api/auth/get-session", { cookie });
    const user = { email, name, cookie, id: session.body?.user?.id };
    assert.ok(user.id, "the test user has no id");
    users.set(email, user);
    return user;
  }
  const decide = (user, userCode, approve = true) => api("POST", "/api/device/approve", { cookie: user.cookie, json: { user_code: userCode, approve } });
  const grants = async (user) => (await api("GET", "/api/device/grants", { cookie: user.cookie })).body.grants ?? [];
  const mint = (credential, scopes = ["inference", "search", "music"]) => api("POST", "/api/device/mint", { headers: credential ? { authorization: "Bearer " + credential } : {}, json: { scopes } });
  const shiftClock = async (ms) => { writeFileSync(clockFile, String(ms)); await sleep(120); };
  const log = () => proc.text;
  return { origin, front, proc, api, signIn, decide, grants, mint, shiftClock, log, users,
    stop: async () => { await front.down(); await stopProc(proc, 8000); } };
}

// ──────────────────────────────────────────────────────────────── the real approval page (optional)
function cookieList(header, url) {
  return header.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), url }));
}
async function withPage(site, user, run) {
  const { chromium } = await import("playwright");
  const browser = await chromium.connectOverCDP(CDP);
  const context = await browser.newContext();
  try {
    // Only the local website may be reached; the page's analytics script and everything else is refused.
    await context.route("**/*", (route) => (new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort()));
    if (user) await context.addCookies(cookieList(user.cookie, site.origin));
    const page = await context.newPage();
    const unexpected = [];
    page.on("dialog", (dialog) => {
      // The only prompt a page of ours may raise is "Revoke BeeZilla access for <server>?"; anything else is a finding.
      if (/^Revoke BeeZilla access for /.test(dialog.message())) void dialog.accept();
      else { unexpected.push(dialog.message()); void dialog.dismiss(); }
    });
    const result = await run(page);
    assert.deepEqual(unexpected, [], "the page raised an unexpected prompt: " + unexpected.join(" / "));
    return result;
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}
async function approveInPage(site, user, link, expected) {
  return withPage(site, user, async (page) => {
    await page.goto(link, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#device-review:not([hidden])", { timeout: 20_000 });
    const details = await page.locator("#device-details").innerText();
    for (const part of expected) assert.ok(details.includes(part), "the approval page does not show " + part + ": " + details.replace(/\s+/g, " "));
    assert.equal(await page.locator("#device-approve").isVisible(), false, "Approve is clickable before the checkbox is ticked");
    await page.check("#device-confirm");
    await page.click("#device-approve");
    await page.waitForFunction(() => document.getElementById("device-status")?.textContent?.includes("Done"), null, { timeout: 15_000 });
    return { details: details.replace(/\s+/g, " "), servers: (await page.locator("#device-grants").innerText()).replace(/\s+/g, " ") };
  });
}

// ──────────────────────────────────────────────────────────────── Part 1: connect.mjs against the real website
function manualScheduler() {
  const timers = [];
  return {
    schedule(fn, ms) { const timer = { fn, ms, active: true }; timers.push(timer); return () => { timer.active = false; }; },
    delays: () => timers.map((timer) => timer.ms),
    async firePoll() {
      const timer = timers.filter((item) => item.active && item.ms <= 20_000).at(-1);
      if (!timer) throw new Error("no poll is scheduled");
      timer.active = false;
      await timer.fn();
    },
  };
}

async function protocolPart(site, cipher) {
  const { front } = site;
  const owner = await site.signIn("e2e-owner@test.local", "Ava E2E");
  const other = await site.signIn("e2e-other@test.local", 'Mal <b>"Mallory"</b> & Co');
  const hostIs = (name) => "e2e-" + name;

  function newConnect(name, { schedule, now, keepOpen = false } = {}) {
    const dir = join(scratch, "a-" + name);
    const stateDir = join(dir, "gateway");
    const dataDir = join(dir, "data");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const events = { changes: [], logs: [], audits: [] };
    const conn = createConnect({
      cloudUrl: site.origin, stateDir, dataDir, cipher, allowPlaintextKeys: false, version: "0.0.0-e2e",
      hostname: hostIs(name), publicHost: hostIs(name) + ".example.test",
      log: (message) => events.logs.push(message), audit: (name) => events.audits.push(name),
      onChange: async (change) => { events.changes.push(change); return {}; },
      ...(schedule ? { schedule } : {}), ...(now ? { now } : {}),
    });
    if (!keepOpen) cleanups.push(() => conn.close());
    return { conn, name, hostname: hostIs(name), stateDir, dataDir, file: join(stateDir, "device.json"), identityFile: join(dataDir, "identity.json"), ...events };
  }
  const savedCredential = (c) => keep(cipher.decrypt(Buffer.from(JSON.parse(readFileSync(c.file, "utf8")).credential, "base64")));
  const connected = (c) => c.conn.status().state === "connected";
  async function connectNow(c, user = owner) {
    const t0 = Date.now();
    const started = await c.conn.start();
    assert.equal((await site.decide(user, started.userCode)).status, 200);
    await waitFor(() => connected(c), { timeout: 25_000, what: c.name + " to finish connecting" });
    return { started, took: Date.now() - t0 };
  }
  const deviceCodeOf = (at) => keep(front.since(at, "code").find((call) => call.status === 200)?.resBody?.device_code);

  // ── the whole happy path, with the credential and token checks ──
  let a;
  let aStart;
  let aCode;
  await scenario("1. Connect: code, approval, credential, managed tokens", async () => {
    front.setClientIp(freshIp());
    a = newConnect("happy", { keepOpen: true });
    const t0 = Date.now();
    await step("the website hands out a code and an approval link", async () => {
      aStart = await a.conn.start();
      assert.match(aStart.userCode, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
      assert.equal(aStart.verificationUri, site.origin + "/buzzy/device");
      assert.equal(aStart.verificationUriComplete, site.origin + "/buzzy/device?code=" + aStart.userCode);
      const lives = Date.parse(aStart.expiresAt) - Date.now();
      assert.ok(lives > 590_000 && lives <= 600_500, "the code lives " + lives + " ms, not ten minutes");
      aCode = deviceCodeOf(t0);
      assert.ok(aCode, "the front door did not see the device code");
      return "code shape XXXX-XXXX, expires in " + Math.round(lives / 1000) + " s";
    });
    await check("while waiting the server shows the code and keeps the device code to itself", () => {
      const status = a.conn.status();
      assert.equal(status.state, "pending");
      assert.equal(status.userCode, aStart.userCode);
      assert.ok(!JSON.stringify(status).includes(aCode), "the device code is in the status");
    });
    await check("the website tells the approver which server is asking", async () => {
      const seen = await site.api("GET", "/api/device/lookup?user_code=" + aStart.userCode, { cookie: owner.cookie });
      assert.equal(seen.status, 200);
      assert.equal(seen.body.client_name, a.hostname);
      assert.equal(seen.body.client_host, a.hostname + ".example.test");
      assert.equal(seen.body.client_version, "0.0.0-e2e");
      assert.match(seen.body.client_ip, /^198\.51\.100\./);
    });
    await check("nobody can approve without signing in, or from another site", async () => {
      const nobody = await site.api("POST", "/api/device/approve", { json: { user_code: aStart.userCode, approve: true } });
      assert.equal(nobody.status, 401, "signed-out approve answered " + nobody.status);
      const elsewhere = await site.api("POST", "/api/device/approve", { cookie: owner.cookie, json: { user_code: aStart.userCode, approve: true }, from: "https://evil.example" });
      assert.equal(elsewhere.status, 403, "cross-site approve answered " + elsewhere.status);
      const stillPending = await site.api("GET", "/api/device/lookup?user_code=" + aStart.userCode, { cookie: owner.cookie });
      assert.equal(stillPending.status, 200, "the refused approvals changed the code");
    });
    await check("while nobody has approved, the server polls at the website's pace and hears 'pending' every time", async () => {
      await waitFor(() => front.since(t0, "token").length >= 2, { timeout: 25_000, every: 300, what: "two polls" });
      const polls = front.since(t0, "token");
      assert.ok(polls.every((call) => call.status === 400 && call.resBody.error === "authorization_pending"));
      assert.ok(polls[1].at - polls[0].at >= 4_900, "the second poll came after only " + (polls[1].at - polls[0].at) + " ms");
      return polls.length + " polls so far, " + seconds(polls[1].at - polls[0].at) + " apart";
    });
    const approvedAt = Date.now();
    await step(CDP ? "the signed-in test user approves it on the real /buzzy/device page" : "the signed-in test user approves it (the call the page makes)", async () => {
      if (!CDP) {
        const approved = await site.decide(owner, aStart.userCode);
        assert.equal(approved.status, 200, "approve answered " + approved.status);
        return "approved through the API (no browser address given)";
      }
      const page = await approveInPage(site, owner, aStart.verificationUriComplete, [a.hostname, "0.0.0-e2e", "198.51.100."]);
      return "approved on the page; it showed: " + page.details;
    });
    await step("the server notices within one poll and ends up connected", async () => {
      await waitFor(() => connected(a), { timeout: 25_000, what: "the server to connect" });
      return "connected " + seconds(Date.now() - approvedAt) + " after the approval";
    });
    await check("the credential is saved encrypted, mode 0600, and decrypts to a device credential", () => {
      assert.equal(mode(a.file), 0o600, "device.json is mode " + octal(mode(a.file)));
      const raw = readFileSync(a.file, "utf8");
      const saved = JSON.parse(raw);
      assert.equal(saved.encrypted, true);
      assert.ok(!raw.includes("bzd_"), "the credential is readable in device.json");
      assert.match(savedCredential(a), /^bzd_[A-Za-z0-9_-]{43}$/);
      return "device.json " + octal(mode(a.file)) + ", AES-256-GCM blob " + Buffer.from(saved.credential, "base64").length + " bytes";
    });
    await check("the server takes over the account's name and email, mode 0600", () => {
      assert.equal(mode(a.identityFile), 0o600);
      const identity = JSON.parse(readFileSync(a.identityFile, "utf8"));
      assert.equal(identity.name, "Ava E2E");
      assert.equal(identity.email, "e2e-owner@test.local");
      assert.deepEqual(a.conn.status().account, { name: "Ava E2E", email: "e2e-owner@test.local" });
    });
    await check("it minted an inference token and a search token, 15 minutes each, pointing at the website", () => {
      const inference = a.conn.getToken("inference");
      const search = a.conn.getToken("search");
      assert.ok(inference && search, "a token is missing");
      assert.match(inference.token, /^bz1\./);
      assert.match(search.token, /^bz1\./);
      keep(inference.token); keep(search.token);
      assert.equal(inference.url, site.origin + "/api/inference");
      assert.equal(search.url, site.origin + "/api/search");
      assert.equal(inference.model, MODEL);
      const left = Date.parse(a.conn.status().tokensExpireAt) - Date.now();
      assert.ok(left > 850_000 && left <= 900_500, "the tokens last " + left + " ms");
      assert.equal(a.conn.getToken("music"), null, "a music token appeared although this website has no music gateway");
      return "tokens last " + Math.round(left / 60_000) + " min; music not offered (the local website has no music gateway)";
    });
    await check("the account service saw exactly: one code, polls at the advertised pace, one mint with all three scopes", () => {
      const seen = front.since(t0);
      const codes = seen.filter((call) => call.path === "/api/device/code");
      const polls = seen.filter((call) => call.path === "/api/device/token");
      const mints = seen.filter((call) => call.path === "/api/device/mint");
      assert.equal(codes.length, 1);
      assert.deepEqual(codes[0].reqBody, { client_name: a.hostname, client_host: a.hostname + ".example.test", client_version: "0.0.0-e2e" });
      assert.ok(polls.length >= 1 && polls.at(-1).status === 200, "the last poll did not succeed");
      assert.ok(polls.slice(0, -1).every((call) => call.status === 400 && call.resBody.error === "authorization_pending"), "an earlier poll was not 'pending'");
      for (let i = 1; i < polls.length; i++) assert.ok(polls[i].at - polls[i - 1].at >= 4_900, "polled after only " + (polls[i].at - polls[i - 1].at) + " ms");
      assert.equal(mints.length, 1);
      assert.deepEqual(mints[0].reqBody.scopes, ["inference", "search", "music"]);
      assert.equal(mints[0].status, 200);
      assert.ok(mints[0].auth && mints[0].auth !== polls.at(-1).auth, "the mint carried no bearer credential");
      return polls.length + " polls (" + (polls.length - 1) + " pending, then redeemed); one mint, scopes inference+search+music";
    });
    await check("the runtime was told once: ready", () => {
      assert.deepEqual(a.changes, ["ready"]);
      assert.ok(a.audits.includes("account-connected"));
    });
    await check("the website lists this server under the account", async () => {
      const mine = (await site.grants(owner)).filter((grant) => grant.client_name === a.hostname);
      assert.equal(mine.length, 1);
      assert.equal(mine[0].status, "redeemed");
      assert.ok(mine[0].credential_last_used_at, "the grant shows no use although a mint happened");
    });
  });

  await scenario("2. A wrong or reused code gets nothing", async () => {
    if (!a || !connected(a)) return skip("needs the connection from part 1", "part 1 did not finish");
    await check("approving the same code again is refused", async () => {
      assert.equal((await site.decide(owner, aStart.userCode)).status, 404);
      assert.equal((await site.api("GET", "/api/device/lookup?user_code=" + aStart.userCode, { cookie: owner.cookie })).status, 404);
    });
    await check("the used device code buys no second credential", async () => {
      const again = await site.api("POST", "/api/device/token", { json: { device_code: aCode } });
      assert.equal(again.status, 400);
      assert.equal(again.body.error, "expired_token");
      assert.equal(again.body.credential, undefined);
    });
    await check("a made-up or malformed device code is refused the same way", async () => {
      for (const device_code of [randomBytes(32).toString("base64url"), "short", "", 7, null]) {
        const answer = await site.api("POST", "/api/device/token", { json: { device_code } });
        assert.deepEqual([answer.status, answer.body.error], [400, "expired_token"], JSON.stringify(device_code) + " answered " + answer.status);
      }
    });
    await check("a mistyped, malformed or never-issued code cannot be approved", async () => {
      for (const user_code of ["BCDF-GHJK", "1234-ABCD", "bcdfghjk1", "", null]) {
        const answer = await site.api("POST", "/api/device/approve", { cookie: owner.cookie, json: { user_code, approve: true } });
        assert.equal(answer.status, 404, JSON.stringify(user_code) + " answered " + answer.status);
      }
    });
    await check("minting needs this server's own credential: none, a forged one, or another account's all fail", async () => {
      const secondCredential = savedCredential(a);
      for (const bearer of [undefined, "bzd_" + randomBytes(32).toString("base64url"), "bzd_short", "not-a-credential"]) {
        const answer = await site.mint(bearer);
        assert.deepEqual([answer.status, answer.body.code], [401, "device_revoked"], String(bearer?.slice(0, 8)) + " answered " + answer.status);
      }
      const good = await site.mint(secondCredential);
      assert.equal(good.status, 200);
      assert.equal((await site.mint(secondCredential, ["root"])).status, 400, "an unknown scope was accepted");
    });
    await check("another signed-in user cannot see or revoke this server's grant", async () => {
      assert.equal((await site.grants(other)).filter((grant) => grant.client_name === a.hostname).length, 0);
      const grant = (await site.grants(owner)).find((item) => item.client_name === a.hostname);
      assert.equal((await site.api("POST", "/api/device/revoke", { cookie: other.cookie, json: { id: grant.id } })).status, 404);
      assert.equal((await site.grants(owner)).some((item) => item.id === grant.id), true, "the grant vanished");
    });
  });

  await scenario("2b. One approval buys exactly one credential, however many polls arrive at once", async () => {
    front.setClientIp(freshIp());
    let issued;
    await step("a code is issued and polled once: still pending", async () => {
      const answer = await site.api("POST", "/api/device/code", { json: { client_name: "race-probe", client_host: "race-probe", client_version: "0" } });
      assert.equal(answer.status, 200);
      issued = answer.body;
      keep(issued.device_code);
      const polled = await site.api("POST", "/api/device/token", { json: { device_code: issued.device_code } });
      assert.deepEqual([polled.status, polled.body.error], [400, "authorization_pending"]);
    });
    await check("a person may type the code in lower case, without the hyphen, with spaces around it", async () => {
      const typed = "  " + issued.user_code.toLowerCase().replace("-", "") + "  ";
      const seen = await site.api("GET", "/api/device/lookup?user_code=" + encodeURIComponent(typed), { cookie: owner.cookie });
      assert.equal(seen.status, 200, "the typed code answered " + seen.status);
    });
    await check("approved once, then six polls at the same instant: exactly one of them gets a credential, and it works", async () => {
      // Past the website's polling interval, so the polls race to redeem instead of all being told to slow down.
      await sleep(5_400);
      assert.equal((await site.decide(owner, issued.user_code)).status, 200);
      const answers = await Promise.all(Array.from({ length: 6 }, () => site.api("POST", "/api/device/token", { json: { device_code: issued.device_code } })));
      const winners = answers.filter((answer) => answer.status === 200 && answer.body.credential);
      for (const winner of winners) keep(winner.body.credential);
      const summary = answers.map((answer) => answer.status === 200 ? "credential" : answer.body.error).join(", ");
      assert.equal(winners.length, 1, winners.length + " credentials were issued for one approval (" + summary + ")");
      const credential = winners[0].body.credential;
      assert.equal((await site.mint(credential)).status, 200, "the credential does not mint");
      assert.equal((await site.api("POST", "/api/device/disconnect", { headers: { authorization: "Bearer " + credential }, json: {} })).status, 200);
      return "six polls answered: " + summary;
    });
  });

  await scenario("3. Refresh, and the website going away while connected", async () => {
    if (!a || !connected(a)) return skip("needs the connection from part 1", "part 1 did not finish");
    const before = a.conn.getToken("inference").token;
    await check("a forced refresh mints fresh tokens without bothering the runtime", async () => {
      const result = await a.conn.mint({ force: true });
      assert.equal(result.ok, true);
      assert.notEqual(a.conn.getToken("inference").token, before, "the token did not change");
      keep(a.conn.getToken("inference").token);
      assert.deepEqual(a.changes, ["ready"], "the runtime was restarted for a plain refresh");
    });
    await check("the website down: the refresh fails politely, the credential and live tokens stay", async () => {
      await front.down();
      try {
        const down = await a.conn.mint({ force: true });
        assert.equal(down.ok, false);
        assert.match(down.error, /could not refresh account access/);
        assert.notEqual(down.needsSignIn, true, "an outage was reported as 'sign in again'");
        assert.equal(connected(a), true, "state is " + a.conn.status().state);
        assert.ok(a.conn.getToken("inference"), "the unexpired token was dropped");
        assert.ok(existsFile(a.file), "the credential file was removed");
      } finally { await front.up(); }
    });
    await check("the website back: the very next refresh works, no new approval", async () => {
      const result = await a.conn.mint({ force: true });
      assert.equal(result.ok, true);
      assert.equal(a.conn.status().lastError, undefined);
    });
  });

  await scenario("4. Sign out: the website revokes, local state goes", async () => {
    if (!a || !connected(a)) return skip("needs the connection from part 1", "part 1 did not finish");
    const credential = savedCredential(a);
    const t0 = Date.now();
    let outcome;
    await step("disconnect() reports the cloud grant revoked and the identity deleted", async () => {
      outcome = await a.conn.disconnect();
      assert.equal(outcome.cloudDisconnected, true);
      assert.equal(outcome.identityDeleted, true);
    });
    await check("the credential file, the identity file and every token are gone", () => {
      assert.equal(existsFile(a.file), false);
      assert.equal(existsFile(a.identityFile), false);
      assert.equal(a.conn.getToken("inference"), null);
      assert.equal(a.conn.getToken("search"), null);
      assert.equal(a.conn.status().state, "none");
      assert.ok(a.changes.includes("disconnected") && a.audits.includes("account-disconnected"));
    });
    await check("the website revoked it: gone from the account's servers, the old credential gets 401", async () => {
      assert.equal((await site.grants(owner)).some((grant) => grant.client_name === a.hostname), false);
      const answer = await site.mint(credential);
      assert.deepEqual([answer.status, answer.body.code], [401, "device_revoked"]);
      const call = front.since(t0, "disconnect").at(-1);
      assert.equal(call.status, 200);
      assert.ok(call.auth, "the disconnect carried no bearer credential");
    });
    await check("disconnecting twice is harmless", async () => {
      const again = await a.conn.disconnect();
      assert.equal(again.identityDeleted, true);
      assert.equal(a.conn.status().state, "none");
    });
    a.conn.close();
  });
  a?.conn.close(); // the happy-path connection lives through parts 1 to 4, and must not poll on if one of them failed

  await scenario("5. Access denied", async () => {
    front.setClientIp(freshIp());
    const c = newConnect("denied");
    const t0 = Date.now();
    let started;
    await step("a code is issued", async () => { started = await c.conn.start(); });
    await step("the user chooses 'Don't approve'", async () => assert.equal((await site.decide(owner, started.userCode, false)).status, 200));
    await check("the server stops with 'denied' within one poll and saves nothing", async () => {
      await waitFor(() => c.conn.status().state === "error", { timeout: 15_000, what: "the denial to arrive" });
      assert.equal(c.conn.status().lastError, "The account approval was denied. Start again to reconnect.");
      assert.equal(existsFile(c.file), false);
      assert.equal(c.conn.status().userCode, undefined, "the code is still shown");
      const polls = front.since(t0, "token");
      assert.equal(polls.at(-1).resBody.error, "access_denied");
      const quiet = polls.length;
      await sleep(5_500);
      assert.equal(front.since(t0, "token").length, quiet, "it kept polling a denied code");
      return "access_denied after " + polls.length + " poll(s); polling stopped";
    });
    await check("the denied code cannot be revived and a new start gives a new code", async () => {
      assert.equal((await site.decide(owner, started.userCode)).status, 404);
      const next = await c.conn.start();
      assert.notEqual(next.userCode, started.userCode);
    });
    c.conn.close();
  });

  await scenario("6. Expired code", async () => {
    front.setClientIp(freshIp());
    const sch = manualScheduler();
    const c = newConnect("expired", { schedule: sch.schedule });
    let started;
    await step("a code is issued", async () => { started = await c.conn.start(); });
    try {
      await step("the website's clock moves 11 minutes on, and the next poll is told the code expired", async () => {
        await site.shiftClock(11 * 60_000);
        await sch.firePoll();
        assert.equal(c.conn.status().state, "error");
        assert.equal(c.conn.status().lastError, "The sign-in code expired. Start again to get a new code.");
        assert.equal(front.since(Date.now() - 10_000, "token").at(-1).resBody.error, "expired_token");
      });
      await check("the expired code can no longer be looked up or approved", async () => {
        assert.equal((await site.api("GET", "/api/device/lookup?user_code=" + started.userCode, { cookie: owner.cookie })).status, 404);
        assert.equal((await site.decide(owner, started.userCode)).status, 404);
      });
    } finally { await site.shiftClock(0); }
    await check("starting again gives a fresh code that works", async () => {
      const again = await c.conn.start();
      assert.notEqual(again.userCode, started.userCode);
      assert.equal((await site.api("GET", "/api/device/lookup?user_code=" + again.userCode, { cookie: owner.cookie })).status, 200);
    });
    c.conn.close();
  });

  await scenario("7. slow_down and a rate limiter in front of the website", async () => {
    front.setClientIp(freshIp());
    const sch = manualScheduler();
    const c = newConnect("slowdown", { schedule: sch.schedule });
    const t0 = Date.now();
    await step("start", () => c.conn.start());
    await step("polling twice in a row: the website says slow_down and the client waits five seconds longer", async () => {
      await sch.firePoll();
      assert.equal(front.since(t0, "token").at(-1).resBody.error, "authorization_pending");
      await sch.firePoll();
      assert.equal(front.since(t0, "token").at(-1).resBody.error, "slow_down");
      assert.deepEqual(sch.delays(), [5000, 5000, 10000]);
    });
    await check("a 429 from something in front of the website is treated the same way", async () => {
      front.inject({ path: "/api/device/token", status: 429, body: { error: "rate_limited" } });
      await sch.firePoll();
      assert.deepEqual(sch.delays(), [5000, 5000, 10000, 15000]);
      assert.equal(c.conn.status().state, "pending", "a 429 ended the flow");
    });
    await check("a 503 is a hiccup: it keeps the pace and keeps trying", async () => {
      front.inject({ path: "/api/device/token", status: 503, body: { error: "unavailable" } });
      await sch.firePoll();
      assert.deepEqual(sch.delays(), [5000, 5000, 10000, 15000, 15000]);
      assert.equal(c.conn.status().state, "pending");
    });
    await check("after the longer wait it is approved and connects (the website accepts the new pace)", async () => {
      assert.equal((await site.decide(owner, c.conn.status().userCode)).status, 200);
      await sleep(15_300);
      await sch.firePoll();
      assert.equal(connected(c), true, "state is " + c.conn.status().state + " " + (c.conn.status().lastError ?? ""));
    });
    // The website's side of the same rule, on a separate grant so the one above stays untouched.
    await check("the website really raised its own interval: five seconds after a slow_down is still too soon", async () => {
      const code = await site.api("POST", "/api/device/code", { json: { client_name: "probe", client_host: "probe", client_version: "0" } });
      const device_code = keep(code.body.device_code);
      const poll = () => site.api("POST", "/api/device/token", { json: { device_code } }).then((answer) => answer.body.error);
      assert.equal(await poll(), "authorization_pending");
      assert.equal(await poll(), "slow_down");
      await sleep(5_300);
      assert.equal(await poll(), "slow_down", "the interval did not grow");
      await site.decide(owner, code.body.user_code, false);
    });
    c.conn.close();
  });

  await scenario("8. Too many codes", async () => {
    const ip = freshIp();
    front.setClientIp(ip);
    const ask = () => site.api("POST", "/api/device/code", { json: { client_name: "flood", client_host: "flood", client_version: "0" } });
    await check("a fourth open code from one address is refused with 429 slow_down", async () => {
      const open = [];
      for (let i = 0; i < 3; i++) { const answer = await ask(); assert.equal(answer.status, 200); open.push(answer.body.user_code); }
      const fourth = await ask();
      assert.deepEqual([fourth.status, fourth.body.error], [429, "slow_down"]);
      const c = newConnect("flooded");
      await assert.rejects(c.conn.start(), /receiving too many sign-in requests/);
      assert.equal(c.conn.status().state, "error");
      assert.match(c.conn.status().lastError, /too many sign-in requests/);
      assert.equal(c.conn.status().userCode, undefined);
      for (const code of open) await site.decide(owner, code, false);
      const retry = await c.conn.start();
      assert.match(retry.userCode, /^[A-Z]{4}-[A-Z]{4}$/);
      c.conn.close();
      return "the server told the user to wait; after the open codes were answered it got a code";
    });
    await check("the eleventh code within an hour from one address is refused too", async () => {
      front.setClientIp(freshIp());
      for (let i = 0; i < 10; i++) {
        const answer = await ask();
        assert.equal(answer.status, 200, "code " + (i + 1) + " answered " + answer.status);
        await site.decide(owner, answer.body.user_code, false);
      }
      const eleventh = await ask();
      assert.deepEqual([eleventh.status, eleventh.body.error], [429, "slow_down"]);
    });
  });

  await scenario("9. The website down while a code is being set up", async () => {
    front.setClientIp(freshIp());
    const sch = manualScheduler();
    const c = newConnect("outage", { schedule: sch.schedule });
    await step("down before the code: start says so in plain words and leaves nothing behind", async () => {
      await front.down();
      try {
        await assert.rejects(c.conn.start(), /could not get a sign-in code\. Check the account service/);
        assert.equal(c.conn.status().state, "error");
        assert.equal(sch.delays().length, 0, "it scheduled polls without a code");
      } finally { await front.up(); }
    });
    await step("back up: a code is issued", () => c.conn.start());
    await check("down while waiting for approval: polls fail quietly and the flow carries on", async () => {
      await front.down();
      try {
        await sch.firePoll();
        await sch.firePoll();
        assert.equal(c.conn.status().state, "pending");
        assert.equal(c.conn.status().lastError, undefined);
      } finally { await front.up(); }
    });
    await check("back up and approved: the very same code connects", async () => {
      assert.equal((await site.decide(owner, c.conn.status().userCode)).status, 200);
      await sch.firePoll();
      assert.equal(connected(c), true, "state is " + c.conn.status().state + " " + (c.conn.status().lastError ?? ""));
    });
    c.conn.close();
  });

  await scenario("10. The owner removes the server on the website, then reconnects", async () => {
    front.setClientIp(freshIp());
    const c = newConnect("revoked");
    await step("connected", async () => (await connectNow(c)) && "connected");
    const first = savedCredential(c);
    const grant = (await site.grants(owner)).find((item) => item.client_name === c.hostname);
    await step(CDP ? "'Revoke' on the website's Your servers list" : "'Revoke' on the website (the call the page makes)", async () => {
      if (CDP) {
        await withPage(site, owner, async (page) => {
          await page.goto(site.origin + "/buzzy/device", { waitUntil: "domcontentloaded" });
          await page.waitForSelector("#device-grants article", { timeout: 15_000 });
          await page.getByRole("button", { name: "Revoke access for " + c.hostname }).click();
          await page.waitForFunction(() => document.getElementById("device-server-status")?.textContent?.includes("revoked"), null, { timeout: 10_000 });
        });
      } else assert.equal((await site.api("POST", "/api/device/revoke", { cookie: owner.cookie, json: { id: grant.id } })).status, 200);
      assert.equal((await site.grants(owner)).some((item) => item.id === grant.id), false);
    });
    await check("the next refresh is refused and the server says plainly it must be connected again", async () => {
      const result = await c.conn.mint({ force: true });
      assert.deepEqual([result.ok, result.needsSignIn], [false, true]);
      assert.equal(c.conn.status().state, "revoked");
      assert.equal(c.conn.status().lastError, "This device's BeeZilla access was revoked. Sign in again to reconnect.");
      assert.equal(existsFile(c.file), false);
      assert.equal(existsFile(c.identityFile), false);
      assert.equal(c.conn.getToken("inference"), null);
      assert.ok(c.changes.includes("revoked") && c.audits.includes("account-revoked"));
    });
    await check("connecting again works and the new credential is a different one", async () => {
      await connectNow(c);
      assert.notEqual(savedCredential(c), first);
      assert.equal((await site.mint(first)).status, 401, "the revoked credential works again");
    });
    await check("signing out while the website is down: local state goes, the grant stays until revoked on the website", async () => {
      const credential = savedCredential(c);
      await front.down();
      let outcome;
      try { outcome = await c.conn.disconnect(); } finally { await front.up(); }
      assert.equal(outcome.cloudDisconnected, false);
      assert.equal(outcome.identityDeleted, true);
      assert.equal(existsFile(c.file), false);
      assert.ok(c.logs.some((line) => /could not revoke the cloud grant/.test(line)), "nothing told the owner to revoke it on the website");
      const left = (await site.grants(owner)).find((item) => item.client_name === c.hostname);
      assert.ok(left, "the grant vanished although the website was unreachable");
      assert.equal((await site.api("POST", "/api/device/revoke", { cookie: owner.cookie, json: { id: left.id } })).status, 200);
      assert.equal((await site.mint(credential)).status, 401);
      return "cloudDisconnected:false, log tells the owner to revoke it on Your servers, which then worked";
    });
    c.conn.close();
  });

  await scenario("11. Account text from the website cannot become markup", async () => {
    front.setClientIp(freshIp());
    const c = newConnect("markup");
    await step("an account named with markup connects", async () => (await connectNow(c, other)) && "connected");
    await check("the adopted name has no < > \" ' & left in it", () => {
      for (const text of [c.conn.status().account.name, JSON.parse(readFileSync(c.identityFile, "utf8")).name]) assert.ok(!/[<>"'&]/.test(text), "unsafe characters in " + text);
      return "shown as " + c.conn.status().account.name;
    });
    await c.conn.disconnect();
    c.conn.close();
  });

  if (!CDP) skip("12. The /buzzy/device page in a real browser", "no BZ_E2E_CDP address; the API calls the page makes were used above");
  else await scenario("12. The /buzzy/device page in a real browser", async () => {
    front.setClientIp(freshIp());
    const ask = () => site.api("POST", "/api/device/code", { json: { client_name: "page-probe", client_host: "page-probe", client_version: "0" } });
    const issued = await ask();
    await check("signed out, the page asks for a sign-in and shows no approve button", async () => {
      await withPage(site, null, async (page) => {
        await page.goto(site.origin + "/buzzy/device?code=" + issued.body.user_code, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("#device-sign-in:not([hidden])", { timeout: 15_000 });
        assert.equal(await page.locator("#device-review").isVisible(), false);
        assert.equal(await page.locator("#device-approve").isVisible(), false);
        assert.match(await page.locator("#device-login").getAttribute("href"), /next=/);
      });
    });
    await check("a wrong code typed in by a signed-in user is turned away in words", async () => {
      await withPage(site, owner, async (page) => {
        await page.goto(site.origin + "/buzzy/device", { waitUntil: "domcontentloaded" });
        await page.fill("#device-code", "BCDF-GHJK");
        await page.click("#device-form button");
        await page.waitForFunction(() => document.getElementById("device-status")?.textContent?.includes("no longer available"), null, { timeout: 10_000 });
        assert.equal(await page.locator("#device-review").isVisible(), false);
      });
    });
    await check("'Don't approve' on the page denies the code", async () => {
      await withPage(site, owner, async (page) => {
        await page.goto(site.origin + "/buzzy/device?code=" + issued.body.user_code, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("#device-review:not([hidden])", { timeout: 15_000 });
        await page.click("#device-deny");
        await page.waitForFunction(() => document.getElementById("device-status")?.textContent?.includes("declined"), null, { timeout: 10_000 });
      });
      const polled = await site.api("POST", "/api/device/token", { json: { device_code: issued.body.device_code } });
      assert.equal(polled.body.error, "access_denied");
    });
  });
}

// ──────────────────────────────────────────────────────────────── Part 2: the packaged gateway, runtime and relay
async function gatewayPart(site, stub, keyFile) {
  const { front } = site;
  const cipher = loadCipher({ keyFile });
  const owner = site.users.get("e2e-owner@test.local") ?? await site.signIn("e2e-owner@test.local", "Ava E2E");
  const dir = join(scratch, "gw");
  const stateDir = join(dir, "state");
  const gatewayDir = join(stateDir, "gateway");
  const dataDir = join(stateDir, "data");
  const home = join(dir, "home");
  const tmp = join(dir, "tmp");
  for (const path of [stateDir, home, tmp]) mkdirSync(path, { recursive: true, mode: 0o700 });
  const gport = await freePort();
  let rport = await freePort();
  while (Math.abs(rport - gport) < 40) rport = await freePort();
  const origin = "http://127.0.0.1:" + gport;
  const password = "purple bees build tall hives at dawn";
  const files = { device: join(gatewayDir, "device.json"), identity: join(dataDir, "identity.json"), inference: join(dataDir, "inference.json") };
  let proc;
  let cookie = "";
  const transcripts = [];
  // The gateway's own clock can be moved forward too ("15 minutes later") without waiting.
  const gwClock = makeClock(join(dir, "clock"));

  const gw = {
    async start({ cloud = site.origin } = {}) {
      const began = Date.now();
      proc = spawnLogged("gateway", ["--import", pathToFileURL(gwClock.preload).href, join(ROOT, "linux/gateway.mjs")], { cwd: dir, env: {
        PATH: process.env.PATH, HOME: home, TMPDIR: tmp, LANG: "C.UTF-8", NODE_ENV: "production",
        BZ_STATE_DIR: stateDir, BZ_SECRET_KEY_FILE: keyFile, BZ_LISTEN: "127.0.0.1:" + gport, BZ_TLS: "off",
        BZ_RUNTIME_PORT: String(rport), BZ_CLOUD_URL: cloud, BZ_CONTAINER: "0", BZ_E2E_CLOCK_FILE: gwClock.file,
        // The update check would otherwise ask GitHub; point it at the stub, which answers 404.
        BZ_LINUX_FEED_URL: stub.origin + "/linux-channel", ...guardEnv(),
      } });
      transcripts.push(proc);
      await gw.ready(180_000);
      return Date.now() - began;
    },
    clock: (ms) => gwClock.shift(ms),
    async ready(timeout = 120_000) {
      await waitFor(async () => {
        if (proc.exited) throw new Fatal("the gateway exited (" + proc.code + "): " + redact(proc.text.split("\n").slice(-6).join(" | ")));
        return (await fetch(origin + "/_bz/health", { signal: AbortSignal.timeout(2000) }).then((res) => res.json())).ok === true;
      }, { timeout, every: 400, what: "the gateway and its runtime to be ready" });
    },
    async stop() {
      const code = await stopProc(proc, 30_000);
      await waitFor(async () => !(await fetch(origin + "/_bz/health", { signal: AbortSignal.timeout(500) }).then(() => true, () => false)), { timeout: 10_000, what: "the gateway port to be released" });
      return code;
    },
    async request(method, path, { json, form, headers = {}, auth = true, timeout = 120_000 } = {}) {
      try {
        const res = await fetch(origin + path, {
          method, redirect: "manual", signal: AbortSignal.timeout(timeout),
          headers: { connection: "close", ...(json !== undefined ? { "content-type": "application/json" } : form ? { "content-type": "application/x-www-form-urlencoded" } : {}), origin, ...(auth && cookie ? { cookie } : {}), ...headers },
          body: json !== undefined ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : undefined,
        });
        const text = await res.text();
        return { status: res.status, text, body: parseJson(text) ?? text, headers: res.headers };
      } catch (err) { throw new Error("the server call " + method + " " + path + " failed: " + (err?.message ?? err)); }
    },
    bridge: async (area, action, payload = null) => (await gw.request("POST", "/_bz/bridge/" + area + "/" + action, { json: payload })).body,
    status: async () => (await gw.request("GET", "/_bz/connect/status")).body,
    async setupOwner() {
      const code = readFileSync(join(gatewayDir, "setup-code.txt"), "utf8").split("\n")[0].trim();
      const res = await gw.request("POST", "/_bz/setup", { form: { code, password }, auth: false });
      assert.equal(res.status, 303, "setup answered " + res.status + " " + String(res.text).slice(0, 120));
      cookie = res.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
      assert.ok(cookie, "setup gave no session cookie");
    },
    async signInAgain() {
      const probe = await gw.request("GET", "/_bz/connect/status");
      if (probe.status === 200) return "the owner's session survived the restart";
      assert.ok(DENIED.includes(probe.status), "the status page answered " + probe.status + ": neither signed in nor asking for a sign-in");
      const res = await gw.request("POST", "/_bz/login", { form: { password }, auth: false });
      assert.equal(res.status, 303, "login answered " + res.status);
      cookie = res.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
      return "the owner signed in again";
    },
    hasSession: () => Boolean(cookie),
    log: () => (existsSync(join(gatewayDir, "gateway.log")) ? readFileSync(join(gatewayDir, "gateway.log"), "utf8") : "") + "\n" + (proc?.text ?? ""),
    async waitState(state, timeout = 60_000) {
      return waitFor(async () => { const now = await gw.status(); return now.state === state ? now : null; }, { timeout, every: 500, what: "the account state to become " + state });
    },
  };
  const relay = () => {
    const stored = loadInference(dataDir, cipher);
    assert.equal(stored?.provider, "beezilla", "the gateway stored no managed inference settings");
    keep(stored.key);
    const search = loadManagedSearch(dataDir, cipher);
    return { chat: stored.baseUrl, key: stored.key, search: search?.gateway, model: stored.model };
  };
  const savedCredential = () => keep(cipher.decrypt(Buffer.from(JSON.parse(readFileSync(files.device, "utf8")).credential, "base64")));
  const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // What a signed-out visitor may be answered with: a refusal or a redirect to the sign-in page, never the page itself.
  const DENIED = [301, 302, 303, 307, 308, 401, 403];
  // A POST with the path exactly as written (fetch would tidy "/../" away before the relay ever saw it).
  const rawPost = (port, path, key, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "POST", agent: false,
      headers: { authorization: "Bearer " + key, "content-type": "application/json", "content-length": Buffer.byteLength(body), connection: "close" } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.setTimeout(20_000, () => req.destroy(new Error("the relay did not answer")));
    req.on("error", reject);
    req.end(body);
  });
  const viaRelay = (url, key, { method = "POST", json } = {}) => fetch(url, {
    method, redirect: "manual", signal: AbortSignal.timeout(60_000),
    headers: { connection: "close", authorization: "Bearer " + key, ...(json ? { "content-type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const approve = async (started, name) => {
    if (!CDP) {
      const lookup = await site.api("GET", "/api/device/lookup?user_code=" + started.userCode, { cookie: owner.cookie });
      assert.equal(lookup.status, 200, "the approval page's lookup answered " + lookup.status);
      assert.equal(lookup.body.client_name, MACHINE, "the approval page's data does not name this server");
      assert.ok(lookup.body.client_version, "the approval page's data holds no version");
      assert.equal((await site.decide(owner, started.userCode)).status, 200);
      return "approved through the API after the lookup named this server and its version";
    }
    const page = await approveInPage(site, owner, started.verificationUriComplete, [MACHINE]);
    return "approved on the real page; it showed: " + page.details;
  };
  const stubChats = () => stub.calls.chat.length;
  const usageLines = () => (site.log().match(new RegExp("\\[buzzy/inference\\] " + escapeRegExp(owner.id) + " plan=pro ok=200", "g")) ?? []).length;
  let managedSeen = [];

  front.setClientIp(freshIp());
  let started;
  let credentialHash;

  await scenario("G1. A real Linux gateway starts with no account", async () => {
    await step("it starts its own runtime and answers health (first start, empty state)", async () => "ready in " + seconds(await gw.start()));
    await check("the account actions need the owner to be signed in", async () => {
      const refused = await gw.request("POST", "/_bz/bridge/account/signin", { json: null, auth: false });
      assert.equal(refused.status, 401);
    });
    await step("the owner is set up with the one-time code", () => gw.setupOwner());
    await check("nothing is connected: no credential file, no managed settings", async () => {
      assert.equal((await gw.status()).state, "none");
      assert.equal(existsFile(files.device), false);
      assert.equal(loadInference(dataDir, cipher), null);
      assert.equal((await gw.bridge("settings", "get")).data.inference ?? null, null);
    });
  });

  await scenario("G2. Connect BeeZilla account from the server's own page", async () => {
    if (!gw.hasSession() || !(await gw.ready(3_000).then(() => true, () => false))) return skip("needs the running, set-up gateway from G1", "G1 did not finish");
    const t0 = Date.now();
    await step("'Connect' asks the website for a code (bridge account/signin)", async () => {
      const answer = await gw.bridge("account", "signin");
      assert.equal(answer.ok, true, JSON.stringify(answer));
      started = answer.data;
      assert.equal(answer.data.pending, true);
      assert.match(answer.data.userCode, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
      assert.equal(answer.data.verificationUriComplete, site.origin + "/buzzy/device?code=" + answer.data.userCode);
      return "code issued in " + seconds(Date.now() - t0) + ", approval page " + site.origin.replace(/:\d+$/, ":<port>") + "/buzzy/device";
    });
    await check("the Connect page shows the code and the approval link; asking again keeps the same code and asks the website for no second one; the secret device code is shown nowhere", async () => {
      const page = await gw.request("GET", "/_bz/connect");
      assert.equal(page.status, 200);
      assert.ok(page.text.includes(started.userCode), "the page does not show the code");
      assert.ok(page.text.includes(started.verificationUriComplete), "the page does not link to the approval page");
      const status = await gw.status();
      assert.equal(status.state, "pending");
      const issuedCodes = front.since(t0, "code").filter((call) => call.status === 200);
      assert.equal(issuedCodes.length, 1, issuedCodes.length + " codes were issued for one click");
      const deviceCode = keep(issuedCodes[0].resBody?.device_code);
      assert.ok(deviceCode, "the website's answer held no device code to look for");
      const second = await gw.bridge("account", "signin");
      assert.equal(second.data.userCode, started.userCode, "a second click started a second flow");
      assert.equal(front.since(t0, "code").length, 1, "a second click asked the website for another code");
      for (const [where, text] of [["the Connect page", page.text], ["the status answer", JSON.stringify(status)], ["the first sign-in answer", JSON.stringify(started)], ["the second sign-in answer", JSON.stringify(second)]]) {
        assert.ok(!text.includes(deviceCode), where + " shows the secret device code");
      }
    });
    await check("someone who is not signed in as the owner cannot see the code, the link or the account", async () => {
      for (const path of ["/_bz/connect", "/_bz/connect/status"]) {
        const seen = await gw.request("GET", path, { auth: false });
        assert.ok(DENIED.includes(seen.status), path + " answered a stranger with " + seen.status);
        assert.ok(!String(seen.text).includes(started.userCode) && !String(seen.text).includes("Ava E2E"), path + " showed the code or the account to a stranger");
      }
      assert.equal((await gw.request("POST", "/_bz/bridge/account/signin", { json: null, auth: false })).status, 401);
    });
    await check("the gateway polls at the website's pace while nobody has approved", async () => {
      await waitFor(() => front.since(t0, "token").length >= 2, { timeout: 25_000, every: 300, what: "two polls" });
      const polls = front.since(t0, "token");
      assert.ok(polls.every((call) => call.resBody?.error === "authorization_pending"));
      const wanted = (front.since(t0, "code").find((call) => call.status === 200)?.resBody?.interval ?? 5) * 1000;
      const gap = polls[1].at - polls[0].at;
      assert.ok(gap >= wanted - 500 && gap <= wanted + 7_000, "polled after " + gap + " ms; the website asked for " + wanted + " ms");
      return polls.length + " polls so far, all 'pending', " + seconds(gap) + " apart (the website asked for " + seconds(wanted) + ")";
    });
    const approvedAt = Date.now();
    await step("the test user approves it", () => approve(started));
    await step("the gateway is connected on the first poll after the approval, and its runtime has been restarted onto the account", async () => {
      await gw.waitState("connected", 60_000);
      await gw.ready(90_000);
      credentialHash = sha(readFileSync(files.device));
      const polls = front.since(approvedAt, "token");
      const redeeming = polls.findIndex((call) => call.status === 200 && call.resBody?.credential);
      assert.ok(redeeming >= 0 && redeeming <= 2, "the credential was collected by poll " + (redeeming + 1) + " after the approval (" + polls.length + " polls in all)");
      return "connected " + seconds(Date.now() - approvedAt) + " after the approval, collected by poll " + (redeeming + 1) + " (includes the runtime restart)";
    });
    await check("credential saved encrypted and 0600; identity adopted; managed settings point at the loopback relay", async () => {
      assert.equal(mode(files.device), 0o600);
      assert.equal(mode(gatewayDir), 0o700, "the folder holding the credential is mode " + octal(mode(gatewayDir)));
      assert.equal(mode(dataDir), 0o700, "the data folder is mode " + octal(mode(dataDir)));
      const raw = readFileSync(files.device, "utf8");
      assert.equal(JSON.parse(raw).encrypted, true);
      const plain = savedCredential();
      assert.match(plain, /^bzd_/, "the file does not hold a device credential once decrypted with the server's key");
      assert.ok(!raw.includes(plain) && !raw.includes(Buffer.from(plain).toString("base64")), "the credential can be read in the file");
      assert.equal(mode(files.identity), 0o600);
      assert.deepEqual({ name: JSON.parse(readFileSync(files.identity, "utf8")).name, email: JSON.parse(readFileSync(files.identity, "utf8")).email }, { name: "Ava E2E", email: "e2e-owner@test.local" });
      const { chat, search, model } = relay();
      assert.match(chat, /^http:\/\/127\.0\.0\.1:\d+\/inference$/);
      assert.match(search, /^http:\/\/127\.0\.0\.1:\d+\/search$/);
      assert.equal(model, MODEL);
      assert.ok(!readFileSync(files.inference, "utf8").includes(relay().key), "the relay key is stored in clear");
      const settingsAnswer = await gw.bridge("settings", "get");
      assert.equal(settingsAnswer.ok, true, "settings/get answered " + JSON.stringify(settingsAnswer).slice(0, 120));
      const settings = settingsAnswer.data;
      assert.equal(settings.inference.provider, "beezilla");
      assert.equal(settings.inference.key, null);
      assert.equal(settings.inference.expired, false);
      assert.equal(settings.search.provider, "beezilla");
      return "device.json " + octal(mode(files.device)) + " in a " + octal(mode(gatewayDir)) + " folder; managed inference + search both behind the relay";
    });
    await check("the account service saw one mint with all three scopes, then nothing more", () => {
      const mints = front.since(t0, "mint");
      assert.equal(mints.length, 1, mints.length + " mints");
      assert.deepEqual([...mints[0].reqBody.scopes].sort(), ["inference", "music", "search"]);
      assert.equal(mints[0].resBody.inference.ok, true);
      assert.equal(mints[0].resBody.search.ok, true);
      managedSeen = [keep(mints[0].resBody.inference.token), keep(mints[0].resBody.search.token)];
    });
    await check("the website lists the server with its name and address, and counts the mint as use", async () => {
      const mine = (await site.grants(owner)).filter((grant) => grant.client_name === MACHINE);
      assert.equal(mine.length, 1);
      assert.equal(mine[0].status, "redeemed");
      assert.ok(mine[0].client_host, "the listing has no address for the server");
      assert.ok(mine[0].credential_last_used_at);
    });
    await check("'refresh' inside the minted interval answers from the cache and does not hammer the website", async () => {
      const before = front.since(t0, "mint").length;
      const answer = await gw.bridge("account", "refresh");
      assert.equal(answer.ok, true);
      assert.ok(Date.parse(answer.data.expiresAt) - Date.now() > 800_000);
      assert.equal(front.since(t0, "mint").length, before);
    });
  });

  await scenario("G3. A chat request goes through the relay with the managed token", async () => {
    if (!existsSync(files.device)) return skip("needs the connection from G2", "G2 did not finish");
    let chat, key, search;
    await step("the managed settings give a chat relay and a search relay to use", () => {
      ({ chat, key, search } = relay());
      assert.ok(chat && key && search, "the managed settings are incomplete");
    });
    {
      // "Did not answer" only means something for an address that does answer when something listens. So a listener
      // on every address is the control: only the addresses that reach it are used to try the relay's port.
      const name = "the relay listens on this machine only: its port is not reachable on the machine's network address";
      const port = Number(new URL(chat).port);
      const tryConnect = (host, to) => new Promise((done) => {
        const socket = netConnect({ host, port: to });
        const timer = setTimeout(() => { socket.destroy(); done("no answer"); }, 3_000);
        socket.once("connect", () => { clearTimeout(timer); socket.destroy(); done("connected"); });
        socket.once("error", (err) => { clearTimeout(timer); done(err.code ?? "error"); });
      });
      const control = createNetServer((socket) => socket.destroy());
      await new Promise((done) => control.listen(0, "0.0.0.0", done));
      const controlPort = control.address().port;
      const reachable = [];
      try {
        const addresses = Object.values(networkInterfaces()).flat().filter((item) => item && item.family === "IPv4" && !item.internal).map((item) => item.address);
        for (const host of addresses) if ((await tryConnect(host, controlPort)) === "connected") reachable.push(host);
      } finally { control.close(); }
      if (!reachable.length) skip(name, "none of this machine's network addresses can be reached from here, even by a listener made for the purpose, so there is nothing to try");
      else {
        await check(name, async () => {
          const outcomes = [];
          for (const host of reachable.slice(0, 3)) {
            const outcome = await tryConnect(host, port);
            outcomes.push(outcome);
            assert.notEqual(outcome, "connected", "the relay port answers on this machine's network address");
          }
          return reachable.length + " network address(es) of this machine reach a test listener, and none reaches the relay's port (" + outcomes.join(", ") + ")";
        });
      }
    }
    const marker = "relay check one " + randomBytes(4).toString("hex");
    const body = { model: MODEL, messages: [{ role: "user", content: marker }] };
    const mine = () => stub.calls.chat.filter((call) => call.raw.includes(marker));
    const used = usageLines();
    await check("a request with the relay key reaches the stub model provider and the reply comes back", async () => {
      const res = await viaRelay(chat + "/chat/completions", key, { json: body });
      const text = await res.text();
      assert.equal(res.status, 200, "the relay answered " + res.status + " " + redact(text.slice(0, 160)));
      assert.equal(parseJson(text)?.choices?.[0]?.message?.content, STUB_REPLY);
      assert.equal(mine().length, 1, mine().length + " calls carrying this request reached the provider");
      assert.deepEqual(JSON.parse(mine()[0].raw), body, "the provider got a different request body");
      return "reply " + JSON.stringify(STUB_REPLY.slice(0, 20)) + "…";
    });
    await check("the provider only ever sees the provider key, never the managed tokens or the relay key", () => {
      assert.equal(managedSeen.length, 2, "the managed tokens from G2 are not known");
      assert.ok(stub.calls.chat.length > 0);
      for (const call of stub.calls.chat) {
        assert.ok(call.authorization === "Bearer " + stub.providerKey, "a model call carried something other than the provider key");
        const seen = String(call.authorization) + call.raw;
        assert.ok(!seen.includes(key), "the relay key reached the provider");
        for (const token of managedSeen) assert.ok(!seen.includes(token), "a managed token reached the provider");
        assert.ok(!/bz1\./.test(seen), "something shaped like a managed token reached the provider");
      }
    });
    await check("the website checked the managed token and metered this account (usage line in its log)", async () => {
      await waitFor(() => usageLines() > used, { timeout: 20_000, every: 250, what: "the website's usage line" });
    });
    await check("streaming works through the relay: the first words arrive while the answer is still being written", async () => {
      const slow = { model: MODEL, stream: true, messages: [{ role: "user", content: "e2e-slow-stream " + marker }] };
      const begun = Date.now();
      const res = await viaRelay(chat + "/chat/completions", key, { json: slow });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      let firstAt = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (!firstAt && text.includes("Hello")) firstAt = Date.now();
      }
      const endedAt = Date.now();
      assert.ok(text.includes("data: [DONE]") && firstAt, redact(text.slice(0, 160)));
      assert.ok(endedAt - firstAt >= 500, "the first words arrived only when the whole answer did (" + (endedAt - firstAt) + " ms apart): something holds the stream back");
      return "first words after " + seconds(firstAt - begun) + ", the rest " + seconds(endedAt - firstAt) + " later";
    });
    await check("a wrong relay key, a missing key and odd paths are refused before anything leaves the machine", async () => {
      const sent = stub.calls.chat.length;
      const websiteSaw = () => front.calls.filter((call) => call.path.startsWith("/api/inference/")).length;
      const before = websiteSaw();
      assert.equal((await viaRelay(chat + "/chat/completions", "not-the-key", { json: body })).status, 401);
      assert.equal((await fetch(chat + "/chat/completions", { method: "POST", redirect: "manual", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status, 401);
      const { port } = new URL(chat);
      const odd = ["/inference/../x", "/inference/%2e%2e/x", "/inference/..%2fx", "/inference/%252e%252e/x", "/inference/%2e%2e%2fx"];
      const answers = [];
      for (const path of odd) {
        const answer = await rawPost(Number(port), path, key, JSON.stringify(body));
        answers.push(answer.status);
        assert.ok([400, 404].includes(answer.status), path + " answered " + answer.status);
      }
      assert.equal(stub.calls.chat.length, sent, "something reached the provider");
      assert.equal(websiteSaw(), before, "something reached the website's inference gateway");
      return odd.length + " traversal spellings refused (" + answers.join(", ") + ")";
    });
    await check("the search token works through the relay too (the provider sees only its own key)", async () => {
      const res = await viaRelay(search + "?q=bees", key, { method: "GET" });
      assert.equal(res.status, 200, "search answered " + res.status);
      assert.match((await res.json()).web.results[0].title, /Stub result for bees/);
      assert.equal(stub.calls.search.at(-1).subscription, stub.braveKey);
      for (const token of managedSeen) assert.ok(!JSON.stringify(stub.calls.search.at(-1)).includes(token), "a managed token reached the search provider");
    });
    await check("a real chat turn in the BeeZilla runtime goes the same way and the stub's reply reaches the owner", async () => {
      const before = stubChats();
      const reply = await gw.request("POST", "/api/buzzy/chat", { json: { message: "Say hello", mode: "chat" }, headers: { accept: "application/json" }, timeout: 180_000 });
      assert.equal(reply.status, 200, "chat answered " + reply.status + " " + String(reply.text).slice(0, 200));
      assert.ok(String(reply.text).includes("stub model"), "the reply is not the stub's: " + String(reply.text).slice(0, 300));
      assert.ok(stubChats() > before);
      const reached = stub.calls.chat.slice(before);
      const seen = reached.map((call) => { try { return JSON.parse(call.raw).model; } catch { return "(a body that is not JSON)"; } });
      assert.ok(seen.includes(MODEL), "the runtime never asked for the account's model; it asked for " + seen.join(","));
      for (const call of reached) assert.ok(call.authorization === "Bearer " + stub.providerKey, "a model call carried something other than the provider key");
      // The runtime also makes small helper calls (a summary) with its own cheap model; they take the same road.
      const helpers = [...new Set(seen.filter((model) => model !== MODEL))];
      return reached.length + " model call(s) from the runtime: the answer as " + MODEL + (helpers.length ? ", helper call(s) as " + helpers.join(", ") : "") + "; all through the relay";
    });
  });

  // ──────────────────────────────────────────── restarts, outages, revocation, sign-out
  const logFile = () => (existsSync(join(gatewayDir, "gateway.log")) ? readFileSync(join(gatewayDir, "gateway.log"), "utf8") : "");
  const runtimeStarts = () => (logFile().match(/BeeZilla restarted the local runtime\./g) ?? []).length;
  const redeemedGrant = async () => (await site.grants(owner)).find((grant) => grant.client_name === MACHINE && grant.status === "redeemed");
  const chatBody = { model: MODEL, messages: [{ role: "user", content: "relay check" }] };
  const ownerChat = async () => {
    const sent = stubChats();
    const reply = await gw.request("POST", "/api/buzzy/chat", { json: { message: "Say hello", mode: "chat" }, headers: { accept: "application/json" }, timeout: 120_000 });
    return { reply, answer: parseJson(reply.text), reachedProvider: stubChats() - sent };
  };
  const afterRestart = async (starts) => {
    await waitFor(() => runtimeStarts() > starts, { timeout: 90_000, every: 300, what: "the runtime to restart" });
    await gw.ready(90_000);
  };
  const revokeOnWebsite = async (grant) => {
    if (CDP) {
      await withPage(site, owner, async (page) => {
        await page.goto(site.origin + "/buzzy/device", { waitUntil: "domcontentloaded" });
        await page.waitForSelector("#device-grants article", { timeout: 15_000 });
        await page.getByRole("button", { name: "Revoke access for " + MACHINE }).click();
        await page.waitForFunction(() => document.getElementById("device-server-status")?.textContent?.includes("revoked"), null, { timeout: 10_000 });
      });
    } else assert.equal((await site.api("POST", "/api/device/revoke", { cookie: owner.cookie, json: { id: grant.id } })).status, 200);
    assert.equal((await site.grants(owner)).some((item) => item.id === grant.id), false, "the website still lists the server");
  };
  const connectAgain = async (label) => {
    const issued = (await gw.bridge("account", "signin")).data;
    assert.equal(issued?.pending, true, label + ": no code was issued");
    await approve(issued);
    await gw.waitState("connected", 60_000);
    await gw.ready(90_000);
  };

  await scenario("G4. The account tokens are renewed before they run out, and an expired one is never sent", async () => {
    if (!existsSync(files.device)) return skip("needs the connection from G2", "G2 did not finish");
    const t0 = Date.now();
    const starts = runtimeStarts();
    const { chat, key } = relay();
    const inferenceCalls = () => front.calls.filter((call) => call.path.startsWith("/api/inference/"));
    const earlier = inferenceCalls().at(-1);
    assert.ok(earlier, "no earlier request reached the website's inference gateway");
    const cached = await gw.bridge("account", "refresh");
    assert.equal(cached.ok, true);
    // "Later" means later for everyone: the website states each token's expiry as a time of its own clock.
    const later = async (minutes) => { await gw.clock(minutes * 60_000); await site.shiftClock(minutes * 60_000); };
    let renewed;
    try {
      await later(13);
      await step("13 minutes later the server's refresh goes to the website and brings new tokens", async () => {
        renewed = await gw.bridge("account", "refresh");
        assert.equal(renewed.ok, true, JSON.stringify(renewed));
        const mints = front.since(t0, "mint");
        assert.equal(mints.length, 1, mints.length + " mints");
        keep(mints[0].resBody.inference.token); keep(mints[0].resBody.search.token);
        assert.ok(Date.parse(renewed.data.expiresAt) - Date.parse(cached.data.expiresAt) > 12 * 60_000, "the new tokens do not last longer");
        return "one mint; the new tokens last 15 more minutes";
      });
      await check("the relay uses the new token at once: no restart, the same relay key, the website sees a different bearer", async () => {
        const res = await viaRelay(chat + "/chat/completions", key, { json: chatBody });
        assert.equal(res.status, 200);
        assert.notEqual(inferenceCalls().at(-1).auth, earlier.auth, "the website was sent the old token again");
        assert.equal(runtimeStarts(), starts, "the runtime was restarted for a renewal");
        assert.equal(relay().key, key);
      });
      await check("the search token was renewed with it and still works", async () => {
        assert.equal((await viaRelay(relay().search + "?q=bees", key, { method: "GET" })).status, 200);
      });
      await later(30);
      await check("if the server slept through a renewal, an expired token is never sent: the relay refuses on the spot", async () => {
        const sent = inferenceCalls().length;
        const res = await viaRelay(chat + "/chat/completions", key, { json: chatBody });
        assert.equal(res.status, 401);
        assert.equal((await res.json()).code, "invalid_token");
        assert.equal(inferenceCalls().length, sent, "an expired token was sent to the website");
      });
      await step("the next refresh heals it with no new approval and no restart", async () => {
        const healed = await gw.bridge("account", "refresh");
        assert.equal(healed.ok, true, JSON.stringify(healed));
        const res = await viaRelay(chat + "/chat/completions", key, { json: chatBody });
        assert.equal(res.status, 200);
        assert.equal(runtimeStarts(), starts, "the runtime was restarted to heal an expired token");
        assert.equal(front.since(t0, "code").length, 0);
        return "two mints in all, no new code";
      });
    } finally { await gw.clock(0); await site.shiftClock(0); }
  });

  await scenario("G5. The website goes down while the server is connected", async () => {
    if (!existsSync(files.device)) return skip("needs the connection from G2", "G2 did not finish");
    const { chat, key } = relay();
    await front.down();
    try {
      await check("a request through the relay is answered 'unavailable' on the spot; nothing reaches the provider", async () => {
        const sent = stubChats();
        const res = await viaRelay(chat + "/chat/completions", key, { json: chatBody });
        assert.equal(res.status, 502);
        assert.equal((await res.json()).code, "upstream_unavailable");
        assert.equal(stubChats(), sent);
      });
      await check("the owner's chat does not hang and does not pretend; the stub model was not reached", async () => {
        const { reply, answer, reachedProvider } = await ownerChat();
        assert.equal(reachedProvider, 0);
        assert.ok(!String(reply.text).includes("stub model"), "the reply looks like the stub's");
        return "the chat answered " + reply.status + ": " + JSON.stringify(String(answer?.reply ?? reply.text).slice(0, 110));
      });
      await check("the server stays connected and keeps its credential: a short outage is not a sign-out", async () => {
        assert.equal((await gw.status()).state, "connected");
        assert.equal(sha(readFileSync(files.device)), credentialHash);
        assert.equal(existsFile(files.identity), true);
      });
    } finally { await front.up(); }
    await check("when the website is back, the same relay key works again with no sign-in", async () => {
      const res = await viaRelay(chat + "/chat/completions", key, { json: chatBody });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).choices[0].message.content, STUB_REPLY);
    });
  });

  await scenario("G6. Restarting the server keeps the connection: nobody has to approve again", async () => {
    if (!existsSync(files.device)) return skip("needs the connection from G2", "G2 did not finish");
    const relayBefore = relay();
    await step("it stops cleanly (SIGTERM, exit code 0) and the website still lists it as connected", async () => {
      assert.equal(await gw.stop(), 0, "the gateway did not exit with 0");
      assert.equal((await redeemedGrant())?.status, "redeemed", "stopping the server signed it out on the website");
      assert.equal(sha(readFileSync(files.device)), credentialHash);
    });
    const t1 = Date.now();
    await step("it starts again and is connected on its own: one refresh at boot, no new code, the same credential", async () => {
      const took = await gw.start();
      await gw.signInAgain();
      const status = await gw.status();
      assert.equal(status.state, "connected", JSON.stringify(status));
      assert.equal(status.account?.name, "Ava E2E");
      assert.equal(front.since(t1, "code").length, 0, "a new sign-in code was asked for");
      assert.equal(front.since(t1, "mint").length, 1, front.since(t1, "mint").length + " mints at boot");
      assert.equal(sha(readFileSync(files.device)), credentialHash);
      return "ready in " + seconds(took) + "; one mint at boot";
    });
    await check("the Connect page says connected and shows no secret", async () => {
      const page = await gw.request("GET", "/_bz/connect");
      assert.equal(page.status, 200);
      assert.ok(page.text.includes("Connected"), "the page does not say connected");
      assert.ok(!/bzd_|\bbz1\./.test(page.text) && !page.text.includes(relay().key));
    });
    await check("the relay has a new key after a restart, carries a chat again, and the owner's own chat works", async () => {
      const { chat, key } = relay();
      assert.notEqual(key, relayBefore.key, "the relay key survived a restart");
      const res = await viaRelay(chat + "/chat/completions", key, { json: chatBody });
      assert.equal(res.status, 200);
      const { reply, reachedProvider } = await ownerChat();
      assert.equal(reply.status, 200);
      assert.ok(String(reply.text).includes("stub model") && reachedProvider > 0, "the owner's chat did not reach the stub: " + String(reply.text).slice(0, 200));
    });
  });

  await scenario("G7. The server restarts while the website is down, then finds its way back by itself", async () => {
    if (!existsSync(files.device)) return skip("needs the connection from G2", "G2 did not finish");
    await step("it stops cleanly", async () => { assert.equal(await gw.stop(), 0); });
    await front.down();
    const began = Date.now();
    let startsAtBoot;
    let upAt;
    try {
      await step("with the website unreachable the server still starts", async () => "ready in " + seconds(await gw.start()));
      startsAtBoot = runtimeStarts();
      await gw.signInAgain();
      await check("it keeps the credential and says it could not refresh; it is not signed out", async () => {
        const status = await gw.status();
        assert.equal(sha(readFileSync(files.device)), credentialHash);
        assert.match(status.lastError ?? "", /try again shortly/i, JSON.stringify(status));
        assert.ok(!["none", "revoked"].includes(status.state), "the state is " + status.state);
        return "state " + status.state + ": " + status.lastError;
      });
      await check("the owner's chat is stopped on the server itself and nothing leaves the machine", async () => {
        const { answer, reachedProvider } = await ownerChat();
        assert.equal(reachedProvider, 0);
        assert.equal(answer?.ok, false, JSON.stringify(answer));
        return "the owner sees " + JSON.stringify(String(answer?.reply).slice(0, 80));
      });
    } finally { upAt = Date.now(); await front.up(); }
    await step("the website is back: the server connects at its next retry with no new code and the same credential", async () => {
      await gw.waitState("connected", 120_000);
      await afterRestart(startsAtBoot);
      assert.equal(front.since(began, "code").length, 0, "a new sign-in code was asked for");
      assert.equal(sha(readFileSync(files.device)), credentialHash);
      return "connected again " + seconds(Date.now() - upAt) + " after the website returned";
    });
    await check("the owner's chat works again", async () => {
      const { reply, reachedProvider } = await ownerChat();
      assert.ok(String(reply.text).includes("stub model") && reachedProvider > 0, String(reply.text).slice(0, 200));
    });
  });

  await scenario("G8. The owner removes the server on the website; it notices and asks to be connected again", async () => {
    if (!existsSync(files.device)) return skip("needs the connection from G2", "G2 did not finish");
    const grant = await redeemedGrant();
    assert.ok(grant, "the website lists no connected server");
    const oldCredential = savedCredential();
    const old = relay();
    await step(CDP ? "'Revoke' on the website's Your servers page" : "'Revoke' on the website (the call that page makes)", () => revokeOnWebsite(grant));
    const starts = runtimeStarts();
    await gw.clock(13 * 60_000);
    try {
      await step("at its next renewal the server is refused and says plainly that it must be connected again", async () => {
        const answer = await gw.bridge("account", "refresh");
        assert.equal(answer.ok, false);
        assert.equal(answer.needsSignIn, true);
        assert.match(answer.error, /revoked/i);
        const status = await gw.status();
        assert.equal(status.state, "revoked");
        assert.equal(existsFile(files.device), false);
        assert.equal(existsFile(files.identity), false);
        return status.lastError;
      });
    } finally { await gw.clock(0); }
    await afterRestart(starts);
    await check("the old relay key and the old credential are dead; the owner's chat asks to reconnect; nothing reaches the provider", async () => {
      const sent = stubChats();
      assert.equal((await viaRelay(old.chat + "/chat/completions", old.key, { json: chatBody })).status, 401);
      assert.equal((await site.mint(oldCredential)).status, 401);
      const { answer } = await ownerChat();
      assert.equal(answer?.code, "managed_expired", JSON.stringify(answer));
      assert.equal(stubChats(), sent);
      assert.equal(loadInference(dataDir, cipher)?.provider === "beezilla", false, "the managed inference settings were left behind");
    });
    await check("a restart does not bring it back; it starts clean and does not ask the website for anything", async () => {
      assert.equal(await gw.stop(), 0);
      const t2 = Date.now();
      await gw.start();
      await gw.signInAgain();
      assert.equal((await gw.status()).state, "none");
      assert.equal(front.since(t2, "").length, 0, "the server called the website at boot with nothing to refresh");
    });
    await step("connecting again works with a new code, and the old credential stays dead", async () => {
      await connectAgain("after the removal");
      assert.notEqual(sha(readFileSync(files.device)), credentialHash, "the credential did not change");
      credentialHash = sha(readFileSync(files.device));
      assert.equal((await site.mint(oldCredential)).status, 401);
      const { reply } = await ownerChat();
      assert.ok(String(reply.text).includes("stub model"), String(reply.text).slice(0, 200));
    });
  });

  await scenario("G9. Signing out of BeeZilla from the server's own page", async () => {
    if (!existsSync(files.device)) return skip("needs a connection", "the previous steps did not finish");
    const credential = savedCredential();
    const before = relay();
    await check("a page on another site cannot sign the server out, and a stranger cannot either", async () => {
      const cross = await gw.request("POST", "/_bz/bridge/account/signout", { json: null, headers: { origin: "https://evil.example" } });
      assert.equal(cross.status, 403);
      assert.notEqual((await gw.request("POST", "/_bz/bridge/account/signout", { json: null, auth: false })).status, 200);
      assert.equal((await gw.status()).state, "connected");
    });
    const starts = runtimeStarts();
    let outcome;
    await step("'Sign out' revokes the server on the website and clears it here", async () => {
      const answer = await gw.bridge("account", "signout");
      assert.equal(answer.ok, true, JSON.stringify(answer));
      outcome = answer.data;
      assert.equal(outcome.cloudDisconnected, true);
      assert.equal(outcome.identityDeleted, true);
      return "cloudDisconnected:true, identityDeleted:true";
    });
    await afterRestart(starts);
    await check("the credential, the identity and the managed settings are gone from the disk", () => {
      assert.equal(existsFile(files.device), false);
      assert.equal(existsFile(files.identity), false);
      assert.equal(loadInference(dataDir, cipher), null);
      assert.equal(loadManagedSearch(dataDir, cipher), null);
    });
    await check("the website no longer lists the server and the old credential is refused", async () => {
      assert.equal(await redeemedGrant(), undefined);
      assert.equal((await site.mint(credential)).status, 401);
    });
    await check("the old relay key carries nothing any more, and nothing reaches the provider", async () => {
      const sent = stubChats();
      assert.equal((await viaRelay(before.chat + "/chat/completions", before.key, { json: chatBody })).status, 401);
      assert.equal(stubChats(), sent);
    });
    await check("the Connect page offers a fresh start, and a restart keeps it signed out", async () => {
      assert.equal((await gw.status()).state, "none");
      assert.equal(await gw.stop(), 0);
      const t3 = Date.now();
      await gw.start();
      await gw.signInAgain();
      assert.equal((await gw.status()).state, "none");
      assert.equal(front.since(t3, "").length, 0, "the server called the website at boot");
    });
  });

  await scenario("G10. Unhappy paths from the server's own page: website unreachable, declined, expired", async () => {
    await check("website unreachable when asking for a code: a plain message and nothing left waiting", async () => {
      await front.down();
      try {
        const answer = await gw.bridge("account", "signin");
        assert.equal(answer.ok, false);
        assert.match(answer.error, /could not get a sign-in code/i, JSON.stringify(answer));
        assert.notEqual((await gw.status()).state, "pending");
        return answer.error;
      } finally { await front.up(); }
    });
    await check("declined on the website: the server shows it was declined and stays disconnected", async () => {
      const issued = (await gw.bridge("account", "signin")).data;
      assert.equal(issued?.pending, true);
      assert.equal((await site.decide(owner, issued.userCode, false)).status, 200);
      const status = await waitFor(async () => { const now = await gw.status(); return now.state === "error" ? now : null; }, { timeout: 40_000, every: 500, what: "the declined message" });
      assert.match(status.lastError, /denied/i);
      assert.equal(existsFile(files.device), false);
      const page = await gw.request("GET", "/_bz/connect");
      assert.ok(page.text.includes("denied") && page.text.includes("Start again"), "the page does not say it was declined");
      return status.lastError;
    });
    await check("a code nobody approves in ten minutes expires, and the server says so", async () => {
      const issued = (await gw.bridge("account", "signin")).data;
      assert.equal(issued?.pending, true);
      await site.shiftClock(11 * 60_000);
      try {
        const status = await waitFor(async () => { const now = await gw.status(); return now.state === "error" ? now : null; }, { timeout: 40_000, every: 500, what: "the expired message" });
        assert.match(status.lastError, /expired/i);
        assert.equal((await site.decide(owner, issued.userCode)).status, 404, "an expired code could still be approved");
        return status.lastError;
      } finally { await site.shiftClock(0); }
    });
  });

  if (!CDP) skip("G11. The server's own Connect page in a real browser", "no BZ_E2E_CDP address; the same calls were made through the bridge above");
  else await scenario("G11. The server's own Connect page and the website's approval page, both in a real browser", async () => {
    let link;
    await withPage(site, null, async (page) => {
      await step("the owner signs in to the server and presses 'Start sign-in' on the Connect page; a code and a link appear", async () => {
        await page.goto(origin + "/_bz/login", { waitUntil: "domcontentloaded" });
        await page.fill("#password", password);
        await page.click("form button[type=submit]");
        await page.waitForURL((url) => !url.pathname.startsWith("/_bz/login"), { timeout: 20_000, waitUntil: "commit" });
        await page.goto(origin + "/_bz/connect", { waitUntil: "domcontentloaded" });
        await page.click("#connect-start");
        await page.waitForSelector("#connect-code:not([hidden])", { timeout: 20_000 });
        const code = (await page.locator("#connect-code").innerText()).trim();
        assert.match(code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
        link = await page.locator("#connect-approve").getAttribute("href");
        assert.equal(link, site.origin + "/buzzy/device?code=" + code);
        assert.match(await page.locator("#connect-status").innerText(), /Waiting for approval/);
        return "the page showed a code and the approval link";
      });
      const sent = front.since(0, "mint").length;
      await step("the test user approves it on the website's page", async () => {
        const details = await approveInPage(site, owner, link, [MACHINE]);
        return "the page showed: " + details.details;
      });
      await check("the Connect page turns to 'Connected' by itself", async () => {
        await page.waitForFunction(() => document.getElementById("connect-status")?.textContent?.includes("Connected"), null, { timeout: 60_000 });
        assert.equal(await page.locator("#connect-start").isVisible(), false);
        assert.ok(front.since(0, "mint").length > sent, "no mint followed the approval");
      });
    });
    await gw.ready(90_000);
    await check("the owner's chat works on the account that was just connected", async () => {
      const { reply, reachedProvider } = await ownerChat();
      assert.ok(String(reply.text).includes("stub model") && reachedProvider > 0, String(reply.text).slice(0, 200));
    });
    await step("signing out again leaves it clean", async () => {
      const answer = await gw.bridge("account", "signout");
      assert.equal(answer.data?.cloudDisconnected, true);
      assert.equal(existsFile(files.device), false);
    });
  });

  await scenario("G12. A clean stop, and nothing secret in the server's logs", async () => {
    await step("it stops on SIGTERM with exit code 0 and frees its ports", async () => {
      assert.equal(await gw.stop(), 0);
      for (const port of [gport, rport]) {
        const open = await fetch("http://127.0.0.1:" + port + "/", { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
        assert.equal(open, false, "port " + port + " is still answering");
      }
    });
    await check("the logs and the process output hold no device code, credential, token, relay key or provider key", () => {
      const issued = front.calls.filter((item) => item.path.startsWith("/api/device/code") && item.resBody);
      for (const call of issued) if (call.resBody.device_code) keep(call.resBody.device_code);
      const text = logFile() + "\n" + transcripts.map((item) => item.text).join("\n");
      for (const secret of secrets) assert.ok(!text.includes(secret), "a secret value is in the server's log or output");
      for (const call of issued) if (call.resBody.user_code) assert.ok(!text.includes(call.resBody.user_code), "a sign-in code is in the server's log or output");
      assert.ok(!/bzd_[A-Za-z0-9_-]{20,}/.test(text) && !/\bbz1\.[\w.-]{20,}/.test(text), "a credential-shaped value is in the server's log or output");
      const audit = existsSync(join(gatewayDir, "audit.log")) ? readFileSync(join(gatewayDir, "audit.log"), "utf8") : "";
      for (const secret of secrets) assert.ok(!audit.includes(secret), "a secret value is in the audit log");
      return text.split("\n").length + " log lines checked against " + secrets.size + " secret values and " + issued.length + " sign-in codes";
    });
    await check("no credential, token, relay key or provider key was ever written to the disk in clear, anywhere under the server's folders", () => {
      let files = 0;
      const walk = (folder) => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          const full = join(folder, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile() && statSync(full).size < 64_000_000) {
            files++;
            const text = readFileSync(full, "latin1");
            const where = full.replace(dir, "<server folder>");
            for (const secret of secrets) assert.ok(!text.includes(secret), "a secret value is in clear in " + where);
            assert.ok(!/bzd_[A-Za-z0-9_-]{20,}/.test(text) && !/\bbz1\.[\w.-]{20,}/.test(text), "a credential-shaped value is in " + where);
          }
        }
      };
      walk(dir);
      return files + " files read under the server's state, home and temp folders";
    });
  });
}

// ──────────────────────────────────────────────────────────────── main
async function main() {
  console.log("BeeZilla Linux · connect to an account, end to end · website " + SITE.replace(process.env.HOME ?? "\0", "~"));
  const stub = await startStub();
  guard = await startGuard();
  console.log(guard.active ? "Outside-traffic guard is on: any request beyond loopback is refused and recorded." : "Outside-traffic guard is OFF: this Node ignores NODE_USE_ENV_PROXY (Node 24 or later needed).");
  let site;
  try {
    site = await startSite(stub);
    const keyFile = join(scratch, "secret.key");
    writeFileSync(keyFile, randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
    chmodSync(keyFile, 0o600);
    const cipher = loadCipher({ keyFile });
    assert.equal(cipher.encrypted, true);
    if (ONLY.has("protocol")) await protocolPart(site, cipher);
    if (ONLY.has("gateway")) {
      if (!existsSync(RUNTIME_ENTRY)) { group = "Gateway"; skip("the packaged gateway part", "no built runtime at .output/server/index.mjs (run npm run build)"); }
      else await gatewayPart(site, stub, keyFile);
    }
    // No secret may have been printed or logged by the website while it ran, or reached a provider.
    await scenario("Logs, providers and outside traffic", async () => {
      await check("the website's own log holds no device code, credential or token", () => {
        const text = site.log();
        for (const secret of secrets) assert.ok(!text.includes(secret), "a secret value is in the website log");
        assert.ok(!/bzd_[A-Za-z0-9_-]{20,}/.test(text) && !/\bbz1\.[\w.-]{20,}/.test(text), "a credential-shaped value is in the website log");
      });
      await check("the stub model and search providers only ever received their own keys: no credential, token or relay key", () => {
        const all = [...stub.calls.chat, ...stub.calls.search, ...stub.calls.models, ...stub.calls.other];
        const hidden = [...secrets].filter((value) => value !== stub.providerKey && value !== stub.braveKey);
        for (const call of all) {
          const seen = JSON.stringify(call);
          for (const secret of hidden) assert.ok(!seen.includes(secret), "a provider received a secret value");
          assert.ok(!/bzd_|\bbz1\./.test(seen), "a provider received a credential-shaped value");
        }
        return all.length + " provider requests checked (" + stub.calls.chat.length + " chat, " + stub.calls.search.length + " search)";
      });
      if (!guard.active) skip("nothing tried to reach beyond this machine", "this Node ignores NODE_USE_ENV_PROXY (Node 24 or later needed); everything is still pointed at loopback by configuration");
      else await check("nothing the website, the gateway or its runtime did tried to reach beezilla.net or anywhere else", () => {
        const outside = guard.hits.filter((hit) => !hit.target.includes(PROBE_HOST));
        assert.equal(outside.length, 0, outside.length + " outside request(s): " + [...new Set(outside.map((hit) => hit.method + " " + hit.target))].slice(0, 8).join(", "));
        return "0 outside requests from anything using Node's HTTP clients (the guard was shown to catch a probe first)";
      });
    });
  } finally {
    await stopChildren();
    await site?.stop();
    stub.close();
    guard?.close();
  }
}

function writeReport() {
  const icon = { pass: "✅", fail: "❌", skip: "⏭" };
  const lines = ["| | Check | Detail |", "|---|---|---|"];
  let current = "";
  for (const item of results) {
    if (item.group !== current) { current = item.group; lines.push("| | **" + current + "** | |"); }
    lines.push("| " + icon[item.status] + " | " + item.name.replace(/\|/g, "\\|") + " | " + item.detail.replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 300) + " |");
  }
  writeFileSync(REPORT, lines.join("\n") + "\n");
}

try {
  await main();
} catch (err) {
  if (err instanceof Bail) console.error("   (stopped at the first failure: BZ_E2E_BAIL=1)");
  else {
    failures++;
    console.error("FAIL  the run itself broke — " + redact(err?.stack ?? err));
  }
}
if (!results.length) { failures++; console.error("FAIL  no check ran at all"); }
const passed = results.filter((item) => item.status === "pass").length;
const skipped = results.filter((item) => item.status === "skip").length;
console.log("\n== " + passed + " passed, " + failures + " failed, " + skipped + " skipped");
if (REPORT) writeReport();
if (!KEEP) rmSync(scratch, { recursive: true, force: true });
else console.log("scratch kept at " + scratch.replace(ROOT, "<repo>"));
process.exit(failures ? 1 : 0);
