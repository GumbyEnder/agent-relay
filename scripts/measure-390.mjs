// CR-8 increment 3: re-measure the 390px header bar, desktop staged build vs beezilla.net.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";

const APP = "/home/gumbyender/agents/agent-relay-recipes/wt-cr8i3/desktop/stage/app";
const PORT = 7611;
const data = mkdtempSync(join(tmpdir(), "bz390-"));
const TOKEN = "measure-token-390";

const reachable = (port) => new Promise((done) => {
  const s = connect(port, "127.0.0.1");
  const fin = (ok) => { try { s.destroy(); } catch {} done(ok); };
  s.setTimeout(600); s.once("connect", () => fin(true)); s.once("timeout", () => fin(false)); s.once("error", () => fin(false));
});

const child = spawn(process.execPath, [".output/server/index.mjs"], {
  cwd: APP,
  env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", NODE_ENV: "production",
    BZ_RUNTIME: "local", BZ_RUNTIME_TOKEN: TOKEN, BZ_DATA_DIR: data, BZ_LOCAL_TOKEN: TOKEN,
    DATABASE_URL: "", BZ_LOCAL_OWNER_NAME: "Measure", BZ_LOCAL_OWNER_EMAIL: "measure@example.invalid" },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
child.stdout.on("data", (b) => { out += b; });
child.stderr.on("data", (b) => { out += b; });

const deadline = Date.now() + 60_000;
let up = false;
while (Date.now() < deadline) {
  if (await reachable(PORT)) { up = true; break; }
  await new Promise((r) => setTimeout(r, 400));
}
if (!up) { console.error("server never listened:\n" + out.slice(-1500)); process.exit(2); }

const measure = () => ({
  header: Math.round(document.querySelector("#bzNav")?.closest("header")?.getBoundingClientRect().height ?? -1),
  nav: Math.round(document.querySelector("#bzNav")?.getBoundingClientRect().height ?? -1),
  navLinks: document.querySelectorAll("#bzNav a[data-nav]").length,
  headerRows: document.querySelector("#bzNav")?.closest("header")?.querySelectorAll(":scope > div").length ?? -1,
  overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
});

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`http://127.0.0.1:${PORT}/buzzy/talk`, { waitUntil: "networkidle", timeout: 30_000 });
  await page.waitForTimeout(900); // nav.js rebuilds the row deferred
  const desk = await page.evaluate(measure);
  await page.goto("https://beezilla.net/buzzy/talk", { waitUntil: "networkidle", timeout: 30_000 });
  await page.waitForTimeout(900);
  const web = await page.evaluate(measure);
  console.log("DESKTOP " + JSON.stringify(desk));
  console.log("WEB     " + JSON.stringify(web));
  console.log("HEADER GAP " + (desk.header - web.header) + " px | NAV GAP " + (desk.nav - web.nav) + " px");
} finally {
  await browser.close();
  child.kill("SIGTERM");
}
