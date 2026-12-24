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
 * Then, with the installed program itself, smoke-features.mjs uses BeeZilla from its first start to
 * its last, and smoke-window.mjs opens the window and looks at it. Both run, whatever the first says.
 *
 * Exit codes: 0 pass, 1 failure (with the reason), 2 could not even start.
 */
import { spawn, spawnSync } from "node:child_process";
import * as nodeModule from "node:module";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";
import { packagedApp } from "./smoke-kit.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CANDIDATES = [
  process.argv[2],
  join(ROOT, "dist-desktop/win-unpacked/resources/app"),
  join(ROOT, "dist-desktop/linux-unpacked/resources/app"),
  join(ROOT, "dist-desktop/mac/BeeZilla.app/Contents/Resources/app"),
  join(ROOT, "dist-desktop/mac-arm64/BeeZilla.app/Contents/Resources/app"),
  // `desktop/dist.mjs stage` writes to desktop/stage, not <repo>/stage. Both are
  // tried because the packaging output has moved once already and a smoke that
  // silently reports "nothing to test" (exit 2) reads exactly like a pass in CI.
  join(ROOT, "desktop/stage/app"),
  join(ROOT, "stage/app"),
].filter(Boolean);

const APP = CANDIDATES.find((p) => existsSync(join(p, ".output/server/index.mjs")));
if (!APP) {
  console.error(`smoke: no packaged runtime found. Looked in:\n  ${CANDIDATES.join("\n  ")}`);
  process.exit(2);
}

const PORT = Number(process.env.SMOKE_PORT || 7599);
const TOKEN = process.env.SMOKE_TOKEN || randomUUID();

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
const stop = (code) => {
  const finish = () => {
    if (smokeData) {
      try { rmSync(smokeData, { recursive: true, force: true, maxRetries: 3 }); }
      catch { console.error("smoke: could not clean up the temporary fixture"); }
    }
    process.exit(code);
  };
  if (!child || child.exitCode !== null || child.signalCode !== null) return finish();
  if (code !== 0) { child.kill("SIGKILL"); return finish(); }
  child.once("exit", finish);
  child.kill("SIGTERM");
  setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 1500).unref();
};

const fail = (msg) => { console.error(`FAIL  ${msg}`); console.error(`smoke: app dir ${APP}`); stop(1); };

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

let output = "";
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
  const prior = JSON.parse((await get(route + "/revisions/1")).body);
  const head = JSON.parse((await get(route)).body).graph;
  if (!history.ok || history.revisions.map(r => r.revision).join(",") !== "2,1" ||
      !prior.ok || prior.spec.title !== "Smoke draft one" || prior.spec.nodes[0].kind !== "gate" ||
      head.title !== "Smoke draft two" || head.edges[0].kind !== "gate") {
    fail("workflow history did not preserve the old draft and the current gate");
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
  // while the served row (and nav.js) carried twelve links, so the smoke failed
  // on a correct build. A copy of a canonical list is a bug with a delay fuse.
  const navSrc = readFileSync(join(APP, "public/buzzy/nav.js"), "utf8");
  const linksAt = navSrc.indexOf("var LINKS = [");
  const linksBlock = linksAt === -1 ? "" : navSrc.slice(linksAt, navSrc.indexOf("];", linksAt));
  const NAV_ORDER = [...linksBlock.matchAll(/\{ id: "([^"]+)", href: "[^"]*", label: "([^"]+)"/g)].map(
    (m) => [m[1], m[2]],
  ).filter(([id]) => id !== "download"); // the installer's page is for people without the app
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
} catch (err) {
  fail(`threw: ${err?.message ?? err}`);
}

// The installer leaves node_modules out, so whatever the server imports by name has to be in the
// bundle or in Node itself. A missing one shows only when somebody first uses that feature.
{
  const server = join(APP, ".output/server");
  const missing = new Set();
  for (const f of readdirSync(server, { recursive: true }).map(String).filter((f) => /\.m?js$/.test(f))) {
    const text = readFileSync(join(server, f), "utf8");
    const from = nodeModule.createRequire(join(server, f));
    for (const m of text.matchAll(/^(?:import|export)\s[^"'\n;]*?from\s*["']([^"'./][^"']*)["']|^import\s*["']([^"'./][^"']*)["']|\bimport\(["']([^"'./][^"']*)["']\)/gm)) {
      const name = m[1] ?? m[2] ?? m[3];
      if (nodeModule.isBuiltin(name) || name.startsWith("#")) continue;
      try { from.resolve(name); } catch (err) { if (err.code === "MODULE_NOT_FOUND") missing.add(`${name} (${f})`); }
    }
  }
  if (missing.size) fail(`the installed server imports what it doesn't carry: ${[...missing].join(", ")}`);
  console.log("PASS  everything the server imports by name is inside the app");
  ok++;
}

console.log(`\nsmoke: ${ok}/8 checks passed against ${APP}`);

// The two below start the app themselves, on folders of their own.
await new Promise((gone) => {
  if (child.exitCode !== null || child.signalCode !== null) return gone();
  child.once("exit", gone);
  child.kill("SIGTERM");
  setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 3000).unref();
});
const installed = packagedApp();
const program = installed?.app === APP ? installed.program : null;
const run = (script, bin, arg, env, minutes) => {
  console.log(`\n${script}`);
  const r = spawnSync(bin, [join(ROOT, "desktop", script), arg], { cwd: ROOT, stdio: "inherit", timeout: minutes * 60_000, killSignal: "SIGKILL", env: { ...process.env, ...env } });
  if (r.error?.code === "ETIMEDOUT") console.error(`FAIL  ${script} was still going after ${minutes} minutes`);
  return r.status === 0;
};
const bad = [];
// Under the installed program's own Node when there is one: that is what runs the runtime for a person.
if (!run("smoke-features.mjs", program ?? process.execPath, APP, program ? { ELECTRON_RUN_AS_NODE: "1" } : {}, 4)) bad.push("smoke-features");
if (program) {
  if (!run("smoke-window.mjs", process.execPath, program, {}, 4)) bad.push("smoke-window");
} else if (process.env.CI) {
  console.error("FAIL  the packaged program was not found, so its window was not opened");
  bad.push("smoke-window");
} else {
  console.log("SKIP  smoke-window: only the staged runtime is here, not the packaged program, so NO window was opened");
}
// The desktop line's own suites, where the checkout, its build and Electron are all at hand. Left
// out: the two that talk to the real beezilla.net and to a real search account.
if (process.env.CI) {
  console.log("\nrun-local-suites.mjs");
  const suites = ["local runtime", "cli", "orphans", "supervisor", "settings", "first run", "inference", "expiry", "search credentials", "search managed", "search reconnect", "recipe"];
  const r = spawnSync("xvfb-run", ["-a", process.execPath, join(ROOT, "scripts/run-local-suites.mjs"), ...suites], { cwd: ROOT, stdio: "inherit", timeout: 12 * 60_000, killSignal: "SIGKILL" });
  if (r.status !== 0) bad.push("the desktop suites");
}
if (bad.length) fail(`${bad.join(" and ")} did not pass`);
stop(0);
