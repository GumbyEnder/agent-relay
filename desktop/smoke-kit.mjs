/**
 * What smoke-features.mjs and smoke-window.mjs share. Test-only: desktop/package.json's
 * build.files does not list it, so it is in no installer.
 *
 * The stand-ins answer on 127.0.0.1 and keep what they were asked. No AI provider, no BeeZilla
 * cloud and no account is ever called.
 */
import { createServer, request } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..");
const DIST = join(ROOT, "dist-desktop");

/** What the stand-in model says to everything. Unlikely enough to be found in a page or a row. */
export const STANDIN_SAYS = "Stand-in hello from the practice model.";

/** Where the packaged app can be: its runtime tree, and the program that opens the window. */
export function packagedApp() {
  const places = [
    [join(DIST, "linux-unpacked"), "resources"],
    [join(DIST, "win-unpacked"), "resources"],
    ...["mac-arm64", "mac", "mac-universal"].map((d) => [join(DIST, d, "BeeZilla.app/Contents"), "Resources"]),
  ];
  for (const [dir, resources] of places) {
    if (!existsSync(join(dir, resources, "app/.output/server/index.mjs"))) continue;
    return { resources: join(dir, resources), app: join(dir, resources, "app"), program: programIn(dir) };
  }
  return null;
}

/** electron-builder names the program after the package on Linux and after the product elsewhere. */
function programIn(dir) {
  for (const name of ["beezilla-desktop", "beezilla", "BeeZilla", "BeeZilla.exe", "MacOS/BeeZilla"]) {
    const file = join(dir, name);
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Asks until `find` gives something, or says what it was still waiting for. */
export async function until(what, find, ms = 20_000, every = 250) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = undefined; const got = await find(); if (got) return got; }
    catch (err) { last = err; }
    if (Date.now() > end) throw new Error(`waited ${Math.round(ms / 1000)} s for ${what}${last ? ` (${last.message})` : ""}`);
    await sleep(every);
  }
}

export function must(yes, message, seen) {
  if (yes) return;
  throw new Error(message + (seen === undefined ? "" : ` · got ${show(seen)}`));
}
const show = (v) => (typeof v === "string" ? v : JSON.stringify(v) ?? String(v)).slice(0, 600);

/** Log lines without anything that opens something: the secrets this run knows, and look-alikes. */
export function redactor() {
  const known = new Set();
  const clean = (text) => {
    let out = String(text);
    for (const s of known) out = out.replaceAll(s, "[hidden]");
    return out.replace(/\b(Bearer\s+)[\w.~+/=-]{8,}/gi, "$1[hidden]").replace(/\bsk-[\w-]{8,}/g, "sk-[hidden]");
  };
  return { hide: (s) => { if (s && String(s).length >= 6) known.add(String(s)); }, clean };
}

/** Runs named steps one after the other. The first failure stops them and shows the end of the log. */
export function stepper(title, { log, clean }) {
  const began = Date.now();
  let passed = 0;
  return {
    async step(name, fn) {
      const t = Date.now();
      try {
        const note = await fn();
        passed++;
        console.log(`PASS  ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)${note ? ` · ${clean(note)}` : ""}`);
      } catch (err) {
        console.error(`FAIL  ${title}, step ${passed + 1}: ${name}`);
        console.error(`      ${clean(err?.message ?? err)}`);
        const lines = log().flatMap((l) => String(l).split("\n")).filter((l) => l.trim()).slice(-60);
        console.error(`      the last ${lines.length} lines of its log:`);
        for (const l of lines) console.error(`      | ${clean(l).slice(0, 400)}`);
        throw Object.assign(new Error(name), { shown: true });
      }
    },
    done: () => console.log(`\n${title}: ${passed} steps passed in ${Math.round((Date.now() - began) / 1000)} s`),
  };
}

const bodyOf = (req) => new Promise((done, bad) => {
  const parts = [];
  req.on("data", (c) => parts.push(c));
  req.on("end", () => done(Buffer.concat(parts)));
  req.on("error", bad);
});
const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const listen = (server) => new Promise((done, bad) => {
  server.once("error", bad);
  server.listen(0, "127.0.0.1", () => done(server.address().port));
});
const closer = (server) => () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); });

/** An OpenAI-shaped model that always says the same. `asked` holds each question it got. */
export async function standInModel({ key, says = STANDIN_SAYS } = {}) {
  const asked = [];
  const server = createServer(async (req, res) => {
    const raw = await bodyOf(req).catch(() => Buffer.alloc(0));
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && path.endsWith("/models")) {
      return json(res, 200, { object: "list", data: ["answers", "own-model"].map((id) => ({ id, object: "model", context_length: 32000 })) });
    }
    if (!path.endsWith("/chat/completions")) { asked.push({ other: `${req.method} ${path}` }); return json(res, 404, { error: "not here" }); }
    let b = {};
    try { b = JSON.parse(raw.toString("utf8")); } catch { /* recorded as a question with no model */ }
    asked.push({ model: b.model ?? "", stream: b.stream === true, keyOk: !key || req.headers.authorization === `Bearer ${key}` });
    if (key && req.headers.authorization !== `Bearer ${key}`) return json(res, 401, { error: { message: "wrong key" } });
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
    if (b.stream !== true) {
      return json(res, 200, { model: b.model, choices: [{ index: 0, message: { role: "assistant", content: says }, finish_reason: "stop" }], usage });
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (o) => res.write(`data: ${JSON.stringify({ model: b.model, ...o })}\n\n`);
    send({ choices: [{ index: 0, delta: { content: says }, finish_reason: null }] });
    send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
    res.end("data: [DONE]\n\n");
  });
  const port = await listen(server);
  return { port, url: `http://127.0.0.1:${port}/v1`, asked, close: closer(server) };
}

/** BeeZilla's cloud, as far as linking, pulling and pushing go. It has nothing to bring down. */
export async function standInCloud() {
  const asked = [];
  const hive = []; // what came for the Hive or its counter, and with which key
  const key = "practice-device-key-" + Math.random().toString(36).slice(2);
  const server = createServer(async (req, res) => {
    await bodyOf(req).catch(() => null);
    const path = (req.url ?? "/").split("?")[0];
    asked.push(`${req.method} ${path}`);
    if (/^\/api\/(hive\/v1|buzzy\/hive)(\/|$)/.test(path)) hive.push({ path, auth: req.headers.authorization ?? "", cookie: req.headers.cookie ?? "" });
    const what = path.replace(/^\/api\/buzzy\/sync\//, "");
    if (what === "device/start") {
      return json(res, 200, { ok: true, deviceCode: "practice-device-code", userCode: "ABCD-EFGH", verifyUrl: "http://127.0.0.1/buzzy/cloud?code=ABCD-EFGH", expiresIn: 600, interval: 5 });
    }
    if (what === "device/key") return json(res, 200, { ok: true, key, deviceId: "dev_" + "0".repeat(24), email: "practice@example.invalid", account: "practice" });
    if (what === "device/status") return json(res, 200, { ok: true, email: "practice@example.invalid", mode: "advocate" });
    if (what === "device/unlink") return json(res, 200, { ok: true });
    if (what === "pull") return json(res, 200, { ok: true, rows: [], more: false, next: { s: "", k: "" } });
    // It only has to be seen to arrive: what a push does is scripts/test-cloud-sync.ts.
    return json(res, 503, { ok: false, code: "practice", error: "This practice cloud keeps nothing." });
  });
  const port = await listen(server);
  const took = (re) => asked.filter((a) => re.test(a)).length;
  return {
    port, url: `http://127.0.0.1:${port}`, asked, hive, key, close: closer(server),
    pulls: () => took(/^GET .*\/sync\/pull$/), pushes: () => took(/\/sync\/(push|file)$/),
  };
}

/** One request with whatever Host header is asked for: fetch() refuses to send another one. */
export function askAs(port, path, headers) {
  return new Promise((done, bad) => {
    const req = request({ host: "127.0.0.1", port, path, headers, timeout: 15_000 }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { text += c; });
      res.on("end", () => done({ status: res.statusCode, text }));
    });
    req.on("timeout", () => req.destroy(new Error("no answer within 15 s")));
    req.on("error", bad);
    req.end();
  });
}

/** Processes (other than this one) started with `mark` in their environment. Linux only: null elsewhere. */
export function processesWith(mark) {
  if (process.platform !== "linux") return null;
  const found = [];
  for (const pid of readdirSync("/proc").filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid)) {
    try {
      if (!readFileSync(`/proc/${pid}/environ`, "utf8").includes(mark)) continue;
      // A process that has ended and only waits to be collected still has an entry.
      if (/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"))) continue;
      found.push({ pid: Number(pid), what: readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").slice(0, 160) });
    } catch { /* it ended meanwhile, or it is somebody else's */ }
  }
  return found;
}

/** Every file under `dir` that holds one of `words` as plain text. */
export function filesHolding(dir, words) {
  const needles = words.map((w) => Buffer.from(w, "utf8"));
  const hits = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const bytes = readFileSync(file);
    if (needles.some((n) => bytes.includes(n))) hits.push(file.slice(dir.length + 1));
  }
  return hits;
}

/** What a page would fetch from another site while it loads, and any visitor counter in it. */
export function outsideIn(html) {
  const found = [];
  for (const m of html.matchAll(/<(script|link|img|iframe|source|video|audio|embed|object)\b[^>]*>/gi)) {
    const tag = m[0];
    if (/^<link/i.test(tag) && !/\brel=["']?[^"'>]*(stylesheet|icon|preload|prefetch|preconnect|dns-prefetch|manifest)/i.test(tag)) continue;
    const at = /\b(?:src|href|data)=["']?((?:https?:)?\/\/[^"'\s>]+)/i.exec(tag);
    if (at) found.push(at[1]);
  }
  for (const name of ["openpanel.dev", "googletagmanager", "google-analytics", "plausible.io", "posthog", "fonts.googleapis"]) {
    if (html.includes(name)) found.push(name);
  }
  return found;
}

export const isLoopback = (host) => /^(127\.\d+\.\d+\.\d+|::1|localhost)$/i.test(String(host).replace(/^\[|\]$/g, ""));
