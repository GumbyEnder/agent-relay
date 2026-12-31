// Probe: header structure at 390px, desktop staged vs beezilla.net — find the 23px.
// CR-8 follow-up §3: portable — the app dir is argv[2] or smoke.mjs's CANDIDATES verbatim;
// one cleanup() on EVERY exit path (never-listened, occupied port, Ctrl-C, happy path).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Fix A — the app directory: argv[2] wins; otherwise desktop/smoke.mjs:31-45 CANDIDATES
// verbatim. First entry containing .output/server/index.mjs wins; none found → exit 2.
const CANDIDATES = [
  process.argv[2],
  join(ROOT, "dist-desktop/win-unpacked/resources/app"),
  join(ROOT, "dist-desktop/linux-unpacked/resources/app"),
  join(ROOT, "dist-desktop/mac/BeeZilla.app/Contents/Resources/app"),
  join(ROOT, "desktop", "stage", "app"),
].filter(Boolean);
const APP = CANDIDATES.find((p) => existsSync(join(p, ".output/server/index.mjs")));
if (!APP) {
  console.error(`probe-390-structure: no packaged runtime found. Looked in:\n  ${CANDIDATES.join("\n  ")}`);
  process.exit(2);
}

const PORT = Number(process.env.PROBE_PORT || 7612);
const data = mkdtempSync(join(tmpdir(), "bz390p-"));
const TOKEN = "probe-token-390";
const reachable = (port) => new Promise((done) => {
  const s = connect(port, "127.0.0.1");
  // eslint-disable-next-line no-empty
  const fin = (ok) => { try { s.destroy(); } catch {} done(ok); };
  s.setTimeout(600); s.once("connect", () => fin(true)); s.once("timeout", () => fin(false)); s.once("error", () => fin(false));
});

// Fix B — one cleanup for every exit path: kill the server child if alive, remove the
// temp data dir, close the browser if launched. process.exit() does not run finally
// blocks, so the signal handlers and the error paths all route through this.
let child = null;
let browser = null;
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  // eslint-disable-next-line no-empty
  if (child && child.exitCode === null && child.signalCode === null) { try { child.kill("SIGTERM"); } catch {} }
  // eslint-disable-next-line no-empty
  try { rmSync(data, { recursive: true, force: true }); } catch {}
  // eslint-disable-next-line no-empty
  if (browser) { try { await browser.close(); } catch {} }
}
process.on("SIGINT", () => { cleanup().then(() => process.exit(130)); });
process.on("SIGTERM", () => { cleanup().then(() => process.exit(143)); });

const probe = () => {
  const h = document.querySelector("#bzNav")?.closest("header");
  if (!h) return { err: "no header" };
  const hr = h.getBoundingClientRect();
  const cs = getComputedStyle(h);
  const rows = [];
  const walk = (el, depth) => {
    if (depth > 2) return;
    for (const c of el.children) {
      const cr = c.getBoundingClientRect();
      if (cr.height === 0 && cr.width === 0) continue;
      rows.push(`${"  ".repeat(depth)}${c.tagName.toLowerCase()}${c.id ? "#" + c.id : ""}${c.className ? "." + String(c.className).split(/\s+/).slice(0, 3).join(".") : ""} h=${Math.round(cr.height)} y=${Math.round(cr.top - hr.top)}`);
      walk(c, depth + 1);
    }
  };
  walk(h, 0);
  return { headerH: Math.round(hr.height), padT: cs.paddingTop, padB: cs.paddingBottom, gap: cs.rowGap, flexWrap: cs.flexWrap, rows };
};

let exitCode = 0;
try {
  // Fixed port, kept — but fail fast with a clear message if it is occupied.
  if (await reachable(PORT)) {
    console.error(`probe-390-structure: port ${PORT} is already occupied — stop whatever is listening there, or set PROBE_PORT to another port.`);
    exitCode = 2;
  } else {
    child = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: APP,
      env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", NODE_ENV: "production",
        BZ_RUNTIME: "local", BZ_RUNTIME_TOKEN: TOKEN, BZ_DATA_DIR: data, BZ_LOCAL_TOKEN: TOKEN,
        DATABASE_URL: "", BZ_LOCAL_OWNER_NAME: "Probe", BZ_LOCAL_OWNER_EMAIL: "probe@example.invalid" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = ""; child.stdout.on("data", (b) => { out += b; }); child.stderr.on("data", (b) => { out += b; });
    const deadline = Date.now() + 60_000; let up = false;
    while (Date.now() < deadline) { if (await reachable(PORT)) { up = true; break; } await new Promise((r) => setTimeout(r, 400)); }
    if (!up) {
      console.error("never listened:\n" + out.slice(-1200));
      exitCode = 2;
    } else {
      browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(`http://127.0.0.1:${PORT}/buzzy/talk`, { waitUntil: "networkidle", timeout: 30_000 });
      await page.waitForTimeout(900);
      console.log("=== DESKTOP ==="); console.log(JSON.stringify(await page.evaluate(probe), null, 1));
      await page.goto("https://beezilla.net/buzzy/talk", { waitUntil: "networkidle", timeout: 30_000 });
      await page.waitForTimeout(900);
      console.log("=== WEB ==="); console.log(JSON.stringify(await page.evaluate(probe), null, 1));
    }
  }
} catch (err) {
  console.error("probe-390-structure: " + (err?.message ?? err));
  exitCode = 2;
} finally {
  await cleanup();
}
process.exit(exitCode);