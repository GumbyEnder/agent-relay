// The agents strip → Code Monkey's workshop (docs/beezilla/CODE-MONKEY.md "Screen").
//
//   1. A new account's strip has Code Monkey under BeeZilla, wearing the monkey picture.
//   2. Pressing it opens the workshop (aside#bzCodeMonkey, "Workshop") — and the press
//      still does what every face's press does: its panel opens beside the strip, the page
//      moves over, and Talk is selected as it ("Talk to Code Monkey").
//   3. The workshop's list came from GET /api/buzzy/code (200), and a fresh account is
//      told nothing is being made yet.
//   4. Esc closes the workshop only — its panel keeps its place (Esc with the workshop
//      open is the workshop's). Enter on the row opens it again; its X closes it.
//   5. Pressing a normal agent (the grey bunny) still opens Talk as it.
//
// usage: node scripts/probe-code-monkey-strip.mjs [origin]
//   BZ_MAIL_LOG=<server cwd>/.data/outbound-mail.jsonl (AGENT_RELAY_DEV_MAIL=1 on the server)
//   BZ_PROBE_SHOTS=<folder> to keep pictures
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-cm-strip-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 30; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eq = cookie.indexOf("=");
const browser = process.env.BZ_PROBE_CDP
  ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
  : await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1366, height: 800 } });
await context.addCookies([{
  name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
const problems = [];
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 200)));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push("console: " + m.text().slice(0, 200)); });
const codeCalls = [];
page.on("response", (r) => { try { if (new URL(r.url()).pathname === "/api/buzzy/code") codeCalls.push({ method: r.request().method(), status: r.status() }); } catch { /* ignore */ } });

let fails = 0;
const check = (name, cond, detail) => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : "  " + JSON.stringify(detail)}`);
};
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const rows = () => page.evaluate(() => [...document.querySelectorAll("#bzAgents .bzag-item[data-agent]")].map((n) => ({
  id: n.getAttribute("data-agent"),
  label: n.getAttribute("aria-label"),
  pic: n.querySelector("img.bzag-pic")?.getAttribute("src") || null,
})));
const state = () => page.evaluate(() => {
  const p = document.getElementById("bzCodeMonkey");
  const panel = document.getElementById("bzAgentPanel");
  const mic = document.querySelector("#micBtn");
  return {
    path: location.pathname,
    agentAttr: document.documentElement.getAttribute("data-bz-agent"),
    mic: (mic && (mic.querySelector(".tb-label") || mic).textContent || "").trim(),
    pad: getComputedStyle(document.documentElement).paddingLeft,
    panelOpen: !!panel && !panel.hidden,
    panelLeft: panel && !panel.hidden ? Math.round(panel.getBoundingClientRect().left) : null,
    panelName: panel?.querySelector(".bzap-name")?.textContent || null,
    workshop: !!p && p.classList.contains("is-open"),
    workshopDisplay: p ? getComputedStyle(p).display : null,
    workshopTitle: p?.querySelector(".bzcm-title")?.textContent || null,
    workshopBody: (p?.querySelector(".bzcm-body")?.innerText || "").replace(/\s+/g, " ").slice(0, 200),
  };
});

// 1. The strip, on Talk, for a new account.
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
await page.waitForSelector("#bzAgents .bzag-item[data-agent]", { timeout: 20000 });
const all = await rows();
const monkey = all.find((r) => r.pic === "/buzzy/zillas/monkey.webp") || all.find((r) => /^Code Monkey/.test(r.label || ""));
check("a new account's strip has Code Monkey, in the monkey picture, under BeeZilla",
  !!monkey && all[0]?.id === "bzilla" && all.indexOf(monkey) === 1, all);
if (!monkey) {
  console.log("\nno Code Monkey row on a fresh account's strip — the rest of the walk cannot run");
  await context.close();
  await browser.close();
  process.exit(1);
}
const before = await state();
check("Talk starts as BeeZilla, with no workshop and no panel",
  before.agentAttr === null && before.path === "/buzzy/talk" && !before.workshop && !before.panelOpen && before.mic === "Talk to BeeZilla", before);
await shot("1-strip");

// 2. Press Code Monkey: the workshop, and the press's usual panel + Talk selection.
await page.locator(`#bzAgents .bzag-item[data-agent="${monkey.id}"]`).click();
await page.waitForFunction(() => document.getElementById("bzCodeMonkey")?.classList.contains("is-open"), null, { timeout: 10000 }).catch(() => {});
await page.waitForFunction(() => /Talk to Code Monkey/.test(document.querySelector("#micBtn")?.textContent || ""), null, { timeout: 15000 }).catch(() => {});
await page.waitForSelector("#bzAgentPanel .bzap-folder", { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(400); // the page slides over (0.16s)
const pressed = await state();
check("pressing Code Monkey opens its workshop, over the page",
  pressed.workshop && pressed.workshopDisplay === "flex" && pressed.workshopTitle === "Workshop", pressed);
check("...and still selects it in Talk with its panel (folders, History)",
  pressed.panelOpen && pressed.panelLeft === 72 && pressed.pad === "372px" && pressed.panelName === "Code Monkey" && pressed.mic === "Talk to Code Monkey" && !!pressed.agentAttr && pressed.path === "/buzzy/talk", pressed);

// 3. Its list came from the real route, and a fresh account is told it has no project yet.
await page.waitForFunction(() => /Nothing being made yet|Could not load/.test(document.querySelector("#bzCodeMonkey .bzcm-body")?.innerText || ""), null, { timeout: 8000 }).catch(() => {});
const listed = await state();
const listCall = codeCalls.find((c) => c.method === "GET" && c.status === 200);
check("the workshop read GET /api/buzzy/code (200)", !!listCall, codeCalls);
check("a new account sees \"Nothing being made yet\"", /Nothing being made yet/.test(listed.workshopBody), listed.workshopBody);
await shot("2-workshop");

// 4. Esc closes the workshop and leaves the panel where it was; Enter opens it again; X closes it.
await page.keyboard.press("Escape");
await page.waitForFunction(() => !document.getElementById("bzCodeMonkey")?.classList.contains("is-open"), null, { timeout: 4000 }).catch(() => {});
const escaped = await state();
check("Esc closes the workshop", !escaped.workshop);
check("Esc does not take the agent panel with it", escaped.panelOpen && escaped.pad === "372px" && escaped.mic === "Talk to Code Monkey", escaped);
await page.evaluate((id) => document.querySelector(`#bzAgents .bzag-item[data-agent="${id}"]`).focus(), monkey.id);
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.getElementById("bzCodeMonkey")?.classList.contains("is-open"), null, { timeout: 4000 }).catch(() => {});
check("Enter on Code Monkey's row opens it too", (await state()).workshop);
await page.click("#bzCodeMonkey .bzcm-x");
await page.waitForTimeout(300);
check("its X closes it", !(await state()).workshop);

// 5. A normal agent still opens Talk as itself.
const bunny = all.find((r) => /^Bunnyzilla, waiting for a job/.test(r.label || ""));
check("the grey bunny is still there to press", !!bunny, all);
await page.locator("#bzAgents .bzag-item.is-unset").click();
await page.waitForFunction(() => !!document.documentElement.getAttribute("data-bz-agent"), null, { timeout: 8000 }).catch(() => {});
const bun = await state();
check("pressing the bunny still opens Talk as Bunnyzilla", bun.mic === "Talk to Bunnyzilla" && !bun.workshop, bun);
await shot("3-bunny");

check("no page errors", problems.length === 0, problems.slice(0, 5));

await context.close();
await browser.close();
console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
