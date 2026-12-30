#!/usr/bin/env node
/**
 * Packaged-app smoke test.
 *
 * Every desktop release so far was verified by hand, and two release-blocking
 * defects shipped anyway: 0.2.0 could not launch (an in-asar import resolved to a
 * path that only exists on the build machine), and every build up to 0.2.11 failed
 * its readiness probe whenever loopback name resolution was unavailable.
 *
 * This starts the runtime **from the packaged tree** — the same bytes the window
 * loads — and asserts the three things a person would notice first:
 *
 *   1. the runtime answers /api/agent/health with 200
 *   2. /buzzy/talk renders (it contains #chatInput)
 *   3. /buzzy/capabilities answers with a JSON tool list
 *
 * Exit codes: 0 pass, 1 failure (with the reason), 2 could not even start.
 */
import { spawn, spawnSync } from "node:child_process";
import * as nodeModule from "node:module";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { request as httpRequest } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";
import { runInNewContext } from "node:vm";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CANDIDATES = [
  process.argv[2],
  join(ROOT, "dist-desktop/win-unpacked/resources/app"),
  join(ROOT, "dist-desktop/linux-unpacked/resources/app"),
  join(ROOT, "dist-desktop/mac/BeeZilla.app/Contents/Resources/app"),
  // dist.mjs stages to desktop/stage/app (STAGE = join(DESKTOP, "stage")), not
  // <repo>/stage/app — the old candidate here could never resolve.
  join(ROOT, "desktop", "stage", "app"),
].filter(Boolean);

const APP = CANDIDATES.find((p) => existsSync(join(p, ".output/server/index.mjs")));
if (!APP) {
  console.error(`smoke: no packaged runtime found. Looked in:\n  ${CANDIDATES.join("\n  ")}`);
  process.exit(2);
}

const PORT = Number(process.env.SMOKE_PORT || 7599);
const TOKEN = process.env.SMOKE_TOKEN || randomUUID();

// Server output buffer, declared up here so fail() can dump its tail — a bare
// "FAIL /api/agent/health -> 500" with no server output cost a full debug
// cycle once (the 500 came from an orphaned day-old server on the port, not
// from the build under test).
let output = "";

const reachable = (port, host = "127.0.0.1") =>
  new Promise((done) => {
    const sock = connect(port, host);
    const finish = (ok) => { try { sock.destroy(); } catch { /* closed */ } done(ok); };
    sock.setTimeout(800);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });

let child;
let smokeData;
// Stop the runtime and exit. SIGTERM, wait briefly for the exit, SIGKILL if the
// child ignores it — the old version armed an unref'd SIGKILL timer and called
// process.exit() immediately, so the timer never ran and a child that ignored
// SIGTERM was orphaned, still holding SMOKE_PORT, so the next check (or the next
// job on the same machine) hit EADDRINUSE and the failure this probe was meant
// to surface was the first thing lost. Then remove the disposable fixture.
const stop = async (code) => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((done) => child.once("exit", done));
    try { child.kill("SIGTERM"); } catch { /* already gone */ }
    await Promise.race([gone, new Promise((r) => setTimeout(r, 1500))]);
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL"); } catch { /* gone */ }
      await Promise.race([gone, new Promise((r) => setTimeout(r, 1000))]);
    }
  }
  if (smokeData) {
    try { rmSync(smokeData, { recursive: true, force: true, maxRetries: 3 }); }
    catch { console.error("smoke: could not clean up the temporary fixture"); }
  }
  process.exit(code);
};

// A bare "FAIL /api/agent/health -> 500" with no server output cost a full
// debug cycle once (the 500 came from an orphaned day-old server on the port,
// not from the build under test) — so dump the tail, then stop(1) kills the
// runtime and removes the fixture before exiting.
const fail = (msg) => {
  console.error(`FAIL  ${msg}`);
  console.error(`smoke: app dir ${APP}`);
  const tail = output.trim().split("\n").slice(-20).join("\n");
  if (tail) console.error(`--- server output (tail) ---\n${tail}`);
  stop(1);
};

// When run from a source checkout on modern Node, exercise the embedded
// database itself, including a forced rollback. Packaged-only smoke runs
// still check the same behavior through the authenticated loopback API.
const storageTest = join(ROOT, "scripts/test-desktop-graph-history.mjs");
if (typeof nodeModule.registerHooks === "function" && existsSync(storageTest) &&
    existsSync(join(ROOT, "src/lib/buzzy/graphs.ts")) &&
    existsSync(join(ROOT, "node_modules/@electric-sql/pglite"))) {
  const store = spawnSync(process.execPath, ["--experimental-strip-types", storageTest], {
    cwd: ROOT, stdio: "inherit", timeout: 120_000,
  });
  if (store.status !== 0) fail("the embedded graph history regression failed");
} else {
  console.log("SKIP  source graph regression: requires Node module hooks and a checkout with PGlite");
}

if (await reachable(PORT)) fail("the smoke-test port is already occupied");
smokeData = mkdtempSync(join(tmpdir(), "bz-smoke-"));
child = spawn(process.execPath, [".output/server/index.mjs"], {
  cwd: APP,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: "127.0.0.1",
    NODE_ENV: "production",
    BZ_RUNTIME: "local",
    BZ_RUNTIME_TOKEN: TOKEN,
    BZ_DATA_DIR: smokeData,
    BZ_LOCAL_TOKEN: TOKEN,
    DATABASE_URL: "",
    BZ_LOCAL_OWNER_NAME: "Smoke Test",
    BZ_LOCAL_OWNER_EMAIL: "smoke@example.invalid",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

child.stdout.on("data", (b) => { output += String(b); });
child.stderr.on("data", (b) => { output += String(b); });

// 60 s: the first boot also runs every migration.
const deadline = Date.now() + 60_000;
let up = false;
while (Date.now() < deadline) {
  if (child.exitCode !== null) {
    console.error(output.slice(-2000));
    fail(`the runtime exited with code ${child.exitCode} before answering — this is the 0.2.0 defect`);
  }
  if (await reachable(PORT)) { up = true; break; }
  await new Promise((r) => setTimeout(r, 500));
}
if (!up) {
  console.error(output.slice(-2000));
  fail(`the runtime never listened on 127.0.0.1:${PORT} within 60 s`);
}

const get = async (path) => {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    redirect: "error",
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, body: await res.text() };
};

// node:http, not fetch: fetch follows redirects and hides the 301 + Location
// header, so the .html -> clean-route hop is asserted without following it.
const rawGet = (path) =>
  new Promise((res0, rej) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: PORT, path, method: "GET", headers: { Authorization: `Bearer ${TOKEN}` } },
      (res) => { res.resume(); res0({ status: res.statusCode ?? 0, location: res.headers.location ?? "" }); },
    );
    req.on("error", rej);
    req.setTimeout(20_000, () => req.destroy(new Error("rawGet timeout")));
    req.end();
  });

let ok = 0;
try {
  const health = await get("/api/agent/health");
  if (health.status !== 200) fail(`/api/agent/health -> ${health.status}`);
  console.log(`PASS  health 200`);
  ok++;

  const talk = await get("/buzzy/talk");
  if (talk.status !== 200) fail(`/buzzy/talk -> ${talk.status}`);
  if (!talk.body.includes('id="chatInput"')) fail("/buzzy/talk rendered without #chatInput");
  console.log(`PASS  /buzzy/talk ${talk.body.length} B, composer present`);
  ok++;

  const caps = await get("/api/buzzy/capabilities");
  if (caps.status !== 200) fail(`/api/buzzy/capabilities -> ${caps.status}`);
  const parsed = JSON.parse(caps.body);
  if (!Array.isArray(parsed.tools) || parsed.tools.length === 0) fail("capabilities returned no tools");
  console.log(`PASS  /api/buzzy/capabilities: ${parsed.tools.length} tools, ${parsed.capabilities.length} capabilities`);
  ok++;

  // Exercise the packaged, authenticated graph API on disposable data only.
  // This fixture never calls /run, a provider or an approval endpoint.
  const saveDraft = async (title, id) => {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/buzzy/graphs`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        title, id, nodes: [{ key: "a", kind: "gate" }, { key: "b", kind: "review" }],
        edges: [{ from: "a", to: "b", kind: "gate" }],
      }),
    });
    if (!r.ok) fail(`saving a local workflow returned ${r.status}`);
    return r.json();
  };
  const first = await saveDraft("Smoke draft one");
  if (!first.ok || !/^graph_[a-z0-9]+$/.test(first.id) || first.version !== 1) fail("first draft was not saved");
  const second = await saveDraft("Smoke draft two", first.id);
  if (!second.ok || second.id !== first.id || second.version !== 2) fail("second draft was not saved");
  const route = "/api/buzzy/graphs/" + first.id;
  const history = JSON.parse((await get(route + "/revisions")).body);
  const head = JSON.parse((await get(route)).body).graph;
  if (!history.ok || history.revisions.map(r => r.revision).join(",") !== "2,1" ||
      head.title !== "Smoke draft two" || head.edges[0].kind !== "gate") {
    fail("workflow history did not preserve the old draft count and the current gate");
  }
  // Main's /revisions/:n reader serves orchestration specs (loadGraphRevision
  // validates OrchSpec). Exercise that exact production read path via HTTP too.
  const orchSpec = (name) => ({
    schema: "beezilla/orchestration", schemaVersion: 1, name, direction: "TD", grid: 16,
    entry: "n_start", params: [], policy: { maxConcurrency: 1, budgetSec: 900, onError: "stop" },
    nodes: [
      { id: "n_start", type: "start", name: "start", config: {}, x: 0, y: 0 },
      { id: "n_end", type: "end", name: "end", config: { outputs: {} }, x: 0, y: 160 },
    ],
    edges: [{ from: { node: "n_start", port: "out" }, to: { node: "n_end", port: "in" } }],
    meta: {},
  });
  const orchSave = await fetch(`http://127.0.0.1:${PORT}/api/buzzy/graphs`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ spec: orchSpec("Smoke orchestration one") }),
  });
  if (!orchSave.ok) fail(`saving an orchestration returned ${orchSave.status}`);
  const orch = await orchSave.json();
  const prior = JSON.parse((await get(`/api/buzzy/graphs/${orch.id}/revisions/1`)).body);
  if (!prior.ok || prior.revision !== 1 || prior.spec?.name !== "Smoke orchestration one") {
    fail("orchestration revision snapshot was not readable via /revisions/1");
  }
  console.log("PASS  desktop graph history: two revisions, gate intact");
  ok++;

  const lib = await get("/buzzy/library");
  if (lib.status !== 200) fail(`/buzzy/library -> ${lib.status}`);
  console.log(`PASS  /buzzy/library 200`);
  ok++;

  // CR-8: the desktop's chrome must be the website's chrome, not a lookalike. The row
  // is written once in src/lib/buzzy/pages.nitro.ts (NAV_ROW) and substituted into
  // every page, so a single assertion on the served markup catches the drift that
  // mattered: a different order (Capabilities before Sketch), different words
  // ("Capabilities", "Honey Drops"), Library opening a new tab, and a literal
  // "Sign in" for a signed-in reader.
  // Read the order from the row's own source of truth, not a copy of it. This
  // list was hard-coded and had silently drifted — it was missing "orchestrate"
  // while the served row (and nav.js) carried the full set, so the smoke failed
  // on a correct build. A copy of a canonical list is a bug with a delay fuse.
  const navSrc = readFileSync(join(APP, "public/buzzy/nav.js"), "utf8");
  const linksAt = navSrc.indexOf("var LINKS = [");
  const linksBlock = linksAt === -1 ? "" : navSrc.slice(linksAt, navSrc.indexOf("];", linksAt));
  const NAV_ORDER = [...linksBlock.matchAll(/\{ id: "([^"]+)", href: "[^"]*", label: "([^"]+)"/g)].map(
    (m) => [m[1], m[2]],
  );
  if (NAV_ORDER.length < 5) fail(`nav.js LINKS did not parse (${NAV_ORDER.length} entries)`);
  const row = talk.body.slice(talk.body.indexOf('<nav id="bzNav"'));
  const rowEnd = row.indexOf("</nav>");
  const served = row.slice(0, rowEnd === -1 ? row.length : rowEnd);
  const found = [...served.matchAll(/<a href="([^"]+)" data-nav="([^"]+)">([^<]*)<\/a>/g)].map(
    (m) => [m[2], m[3]],
  );
  if (found.length !== NAV_ORDER.length) {
    fail(`#bzNav carries ${found.length} links, expected ${NAV_ORDER.length}: ${JSON.stringify(found)}`);
  }
  NAV_ORDER.forEach(([id, label], i) => {
    if (found[i][0] !== id || found[i][1] !== label) {
      fail(`#bzNav slot ${i + 1} is ${JSON.stringify(found[i])}, expected ${JSON.stringify([id, label])}`);
    }
  });
  if (/data-nav="library"[^>]*target=/.test(served)) fail('Library still opens a new tab');
  if (!talk.body.includes('src="/buzzy/nav.js"')) fail("/buzzy/talk never loads nav.js");
  if (!talk.body.includes('href="/buzzy/nav.css"')) fail("/buzzy/talk never loads nav.css");
  console.log(`PASS  #bzNav ${found.length} links in web order, nav.js + nav.css linked`);
  ok++;

  // CR-8: every link the row names must answer 200 on this line. The row is shared
  // with the website, so a 404 here is the desktop having inherited a word it cannot
  // keep — /buzzy/studio and /buzzy/download were exactly that until this increment.
  for (const [id] of NAV_ORDER) {
    const href = served.match(new RegExp(`<a href="([^"]+)" data-nav="${id}"`))?.[1];
    if (!href) fail(`#bzNav has no anchor for ${id}`);
    const page = await get(href);
    if (page.status !== 200) fail(`#bzNav link ${id} → ${href} answered ${page.status}`);
    if (!page.body.includes('id="bzNav"')) fail(`${href} rendered without the nav`);
    if (id === "planner" && !page.body.includes('data-bz-active="planner"')) fail("Planner route served the wrong page");
  }
  console.log(`PASS  every #bzNav link answers 200 and carries the nav`);
  ok++;

  // CR-8 review fix (main parity, #943): the .html -> clean-route 301 must
  // carry the query string across the hop. talk.html?job=abc must land on
  // /buzzy/talk?job=abc, or a deep link into a job silently loses the job.
  const hopQ = await rawGet("/buzzy/talk.html?job=abc");
  if (hopQ.status !== 301) fail(`/buzzy/talk.html?job=abc -> ${hopQ.status}, expected 301`);
  if (hopQ.location !== "/buzzy/talk?job=abc") {
    fail(`redirect Location for talk.html?job=abc is ${hopQ.location || "(none)"}, expected /buzzy/talk?job=abc`);
  }
  const hopBare = await rawGet("/buzzy/talk.html");
  if (hopBare.status !== 301 || hopBare.location !== "/buzzy/talk") {
    fail(`/buzzy/talk.html -> ${hopBare.status} ${hopBare.location || "(none)"}, expected 301 /buzzy/talk`);
  }
  console.log(`PASS  talk.html?job=abc -> 301 /buzzy/talk?job=abc (query carried; bare hop clean)`);
  ok++;

  // CR-8 increment 3: the active-section script must bite. The served /buzzy/talk
  // carries an inline script OUTSIDE the replaced <nav>, so it is served verbatim,
  // and the deferred nav.js then recomputes the same state ("Active state from the
  // path — the single implementation"). Both must light the anchor the path names.
  // The old inline script defaulted every route it did not name to Library, so this
  // evaluates the SERVED bytes — the inline script and nav.js's own section()+toggle
  // — against the served row with a stub DOM (node:vm, no browser): on /buzzy/studio
  // studio must be active and Library must not. On the pre-fix tree the inline
  // script lights Library and this check fails.
  const navJs = await get("/buzzy/nav.js");
  if (navJs.status !== 200) fail(`/buzzy/nav.js -> ${navJs.status}`);
  const inlineScript = talk.body.match(/<\/nav>\s*<script>([\s\S]*?)<\/script>/)?.[1];
  if (!inlineScript) fail("the served /buzzy/talk carries no active-section script after the nav");
  const navJsSource = (() => {
    const js = navJs.body;
    const s0 = js.indexOf("function section(pathname)");
    if (s0 < 0) fail("nav.js no longer defines section(pathname)");
    let depth = 0, s1 = -1;
    for (let i = js.indexOf("{", s0); i < js.length; i++) {
      if (js[i] === "{") depth++;
      else if (js[i] === "}" && --depth === 0) { s1 = i + 1; break; }
    }
    if (s1 < 0) fail("nav.js section() braces do not close");
    const t0 = js.indexOf("var active = section();");
    const t1 = t0 < 0 ? -1 : js.indexOf("});", t0);
    if (t0 < 0 || t1 < 0) fail("nav.js no longer carries the active-state toggle block");
    return `${js.slice(s0, s1)}\n${js.slice(t0, t1 + 3)}`;
  })();
  const litIds = (links) => links.filter((l) => l.classList.contains("active")).map((l) => l.id);
  const runScript = (scriptSrc, pathname) => {
    const links = [...served.matchAll(/data-nav="([^"]+)"/g)].map((m) => {
      const classes = new Set();
      const attrs = { "data-nav": m[1] };
      return {
        id: m[1],
        getAttribute: (n) => (n in attrs ? attrs[n] : null),
        setAttribute: (n, v) => { attrs[n] = String(v); },
        removeAttribute: (n) => { delete attrs[n]; },
        classList: {
          toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); },
          contains: (c) => classes.has(c),
        },
      };
    });
    const document = {
      querySelector: (sel) => {
        const m = /^#bzNav a\[data-nav="([^"]+)"\]$/.exec(sel);
        return m ? (links.find((l) => l.id === m[1]) ?? null) : null;
      },
      querySelectorAll: (sel) => (sel.includes("data-nav") ? links : []),
    };
    const nav = {
      querySelectorAll: (sel) => (sel.includes("data-nav") ? links : []),
      querySelector: (sel) => (sel === ".bz-more-btn" ? { classList: { toggle: () => {} }, style: {} } : null),
    };
    runInNewContext(scriptSrc, { location: { pathname }, document, nav });
    return litIds(links);
  };
  // CR-8 follow-up §1: EVERY fixed page's own served inline script AND nav.js
  // must light the anchor the route names. remember→memory and upload→publish
  // are the renames; profile lights nothing (graph 301s to orchestrate) (their segment names no
  // data-nav anchor); Library lights only on /buzzy/library. The nav row is
  // shared, so talk's served row is the stub DOM for every page — what varies
  // is each page's OWN inline script. A page may instead delegate the active
  // state entirely to nav.js (main's studio.html ships no inline script of its
  // own): the inline assertion applies to the pages that carry one, and
  // nav.js — which the serve seam injects into every page — is asserted for
  // every route either way.
  const ACTIVE_CASES = [
    ["/buzzy/experts", "experts"],
    ["/buzzy/library", "library"],
    ["/buzzy/memory", "memory"],
    ["/buzzy/remember", "memory"],
    ["/buzzy/recipes", "recipes"],
    ["/buzzy/upload", "publish"],
    ["/buzzy/wallet", "wallet"],
    ["/buzzy/studio", "studio"],
    ["/buzzy/talk", "talk"],
    ["/buzzy/profile", ""],
    ["/buzzy/orchestrate", "orchestrate"],
  ];
  for (const [pathname, want] of ACTIVE_CASES) {
    const pg = pathname === "/buzzy/talk" ? talk : await get(pathname);
    if (pg.status !== 200) fail(`${pathname} -> ${pg.status}`);
    const inline = pg.body.match(/<\/nav>\s*<script>([\s\S]*?)<\/script>/)?.[1];
    const wantIds = want ? [want] : [];
    if (inline) {
      const litInline = runScript(inline, pathname);
      if (JSON.stringify(litInline) !== JSON.stringify(wantIds)) {
        fail(`${pathname}: the served inline script lights ${JSON.stringify(litInline)}, expected ${JSON.stringify(wantIds)}`);
      }
      if (want !== "library" && litInline.includes("library")) {
        fail(`${pathname}: Library lit on a non-library route`);
      }
    }
    const litNav = runScript(navJsSource, pathname);
    if (JSON.stringify(litNav) !== JSON.stringify(wantIds)) {
      fail(`${pathname}: nav.js lights ${JSON.stringify(litNav)}, expected ${JSON.stringify(wantIds)}`);
    }
  }
  console.log(`PASS  active-section script: ${ACTIVE_CASES.length} routes light the right anchor (inline where present + nav.js); library only on /buzzy/library; unnamed routes light nothing`);
  ok++;
} catch (err) {
  fail(`threw: ${err?.message ?? err}${err?.cause?.message ? ` (cause: ${err.cause.message})` : ""}`);
}

console.log(`\nsmoke: ${ok}/9 checks passed against ${APP}`);
await stop(0);
