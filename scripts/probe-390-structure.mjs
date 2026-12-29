// Probe: header structure at 390px, desktop staged vs beezilla.net — find the 23px.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";

const APP = "/home/gumbyender/agents/agent-relay-recipes/wt-cr8i3/desktop/stage/app";
const PORT = 7612;
const data = mkdtempSync(join(tmpdir(), "bz390p-"));
const TOKEN = "probe-token-390";
const reachable = (port) => new Promise((done) => {
  const s = connect(port, "127.0.0.1");
  const fin = (ok) => { try { s.destroy(); } catch {} done(ok); };
  s.setTimeout(600); s.once("connect", () => fin(true)); s.once("timeout", () => fin(false)); s.once("error", () => fin(false));
});
const child = spawn(process.execPath, [".output/server/index.mjs"], {
  cwd: APP,
  env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", NODE_ENV: "production",
    BZ_RUNTIME: "local", BZ_RUNTIME_TOKEN: TOKEN, BZ_DATA_DIR: data, BZ_LOCAL_TOKEN: TOKEN,
    DATABASE_URL: "", BZ_LOCAL_OWNER_NAME: "Probe", BZ_LOCAL_OWNER_EMAIL: "probe@example.invalid" },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = ""; child.stdout.on("data", (b) => { out += b; }); child.stderr.on("data", (b) => { out += b; });
const deadline = Date.now() + 60_000; let up = false;
while (Date.now() < deadline) { if (await reachable(PORT)) { up = true; break; } await new Promise((r) => setTimeout(r, 400)); }
if (!up) { console.error("never listened:\n" + out.slice(-1200)); process.exit(2); }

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

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`http://127.0.0.1:${PORT}/buzzy/talk`, { waitUntil: "networkidle", timeout: 30_000 });
  await page.waitForTimeout(900);
  console.log("=== DESKTOP ==="); console.log(JSON.stringify(await page.evaluate(probe), null, 1));
  await page.goto("https://beezilla.net/buzzy/talk", { waitUntil: "networkidle", timeout: 30_000 });
  await page.waitForTimeout(900);
  console.log("=== WEB ==="); console.log(JSON.stringify(await page.evaluate(probe), null, 1));
} finally { await browser.close(); child.kill("SIGTERM"); }
