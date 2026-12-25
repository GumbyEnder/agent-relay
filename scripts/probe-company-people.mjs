// People in a company, and one board shared with them, in a real browser: two real signed-in people against a
// built server (owner, 2026-12-25: "there is a company in which you can share what you know with a company or a
// group of people").
//   1. Ana makes a company by its name; the next thing is who is in it. She adds Ben and gets a link.
//   2. Ben opens the link: it says whose company it is. He joins, and the company stands at his bottom left.
//   3. Ana shares one of her two boards with it, from Share board. The other stays hers.
//   4. Ben finds that one under From your team, with her name and the company's, and can look at it.
//   5. He shares one of his with the same company; she finds it. She takes him out: both are gone at once.
// usage: NODE_ENV=production npm run build && node scripts/probe-company-people.mjs
//        It starts the build itself, with an empty database that is gone afterwards. Or name a server that runs:
//        node scripts/probe-company-people.mjs <origin>   with BZ_MAIL_LOG=<server>/.data/outbound-mail.jsonl
//        SHOTS=<folder> writes a picture of each state
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOT = process.env.SHOTS || process.env.BZ_SHOT || "";
if (SHOT) mkdirSync(SHOT, { recursive: true });
let ORIGIN = (process.argv[2] || "").replace(/\/+$/, ""), MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
let app = null, tmp = "";
const stop = () => { app?.kill("SIGKILL"); if (tmp) rmSync(tmp, { recursive: true, force: true }); };
if (!ORIGIN) {
  if (!existsSync(path.join(ROOT, ".output/server/index.mjs"))) { console.error("no .output/server/index.mjs: run `npm run build` first"); process.exit(1); }
  const port = await new Promise((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  ORIGIN = `http://127.0.0.1:${port}`;
  tmp = mkdtempSync(path.join(tmpdir(), "bz-company-people-"));
  MAIL_LOG = path.join(tmp, "outbound-mail.jsonl");
  app = spawn(process.execPath, [".output/server/index.mjs"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", PORT: String(port), NITRO_PORT: String(port), HOST: "127.0.0.1",
    BETTER_AUTH_URL: ORIGIN, BETTER_AUTH_TRUSTED_ORIGINS: ORIGIN, BETTER_AUTH_SECRET: "probe-company-people-secret-of-32-chars-and-more",
    BZ_CONSUMER_HOSTS: "127.0.0.1", BZ_CONSUMER_ORIGIN: ORIGIN, BZ_DEFAULT_PLAN: "pro", AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: tmp,
  } });
  let said = "";
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => { said += d; });
  for (let i = 0; !(await fetch(ORIGIN + "/api/agent/health").catch(() => null))?.ok; i++) {
    if (app.exitCode !== null || i > 400) { console.error("the server did not start: " + said.slice(-1500)); stop(); process.exit(1); }
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function signIn(who, email) {
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST", headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, name: who, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 60; i++) {
    const lines = existsSync(MAIL_LOG) ? readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse() : [];
    for (const line of lines) {
      let mail;
      try { mail = JSON.parse(line); } catch { continue; }
      const link = mail.to === email && (mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0]);
      if (!link) continue;
      const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
      const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
      if (cookie) return cookie;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}
const browser = await chromium.launch({ args: ["--no-sandbox"], ...(process.env.BZ_CHROME ? { executablePath: process.env.BZ_CHROME } : {}) });
const errors = [];
async function person(who, viewport) {
  const email = `probe-${who.split(" ")[0].toLowerCase()}-${Date.now().toString(36)}@test.local`;
  const cookie = await signIn(who, email), eq = cookie.indexOf("=");
  const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
  await context.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.route(/openpanel\.dev/, (r) => r.abort());
  page.on("pageerror", (e) => errors.push(`${who}: ${String(e).slice(0, 200)}`));
  const api = async (method, p, data) => {
    const res = await context.request.fetch(ORIGIN + p, { method, data, headers: data ? { "content-type": "application/json" } : {} });
    return { status: res.status(), json: await res.json().catch(() => null) };
  };
  return { email, page, api };
}
let failed = 0;
const check = (name, ok, more = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || more === "" ? "" : " — " + (typeof more === "string" ? more : JSON.stringify(more)).slice(0, 400)}`);
};
const shot = (p, name) => (SHOT ? p.page.screenshot({ path: path.join(SHOT, name + ".png") }) : null);
const talk = async (p) => {
  await p.page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
  await p.page.waitForFunction(() => window.BZCompanies && window.BZCompanies.ready() && window.BeeZillaBoardShare && window.BeeZillaOpenBoards, null, { timeout: 30000 });
  await p.page.waitForSelector('[data-panel="team"][aria-busy="false"]', { timeout: 20000 });
};
const board = async (p, title, words) => {
  const r = await p.api("POST", "/api/buzzy/sessions", { title, fresh: true });
  const id = r.json?.id || r.json?.session?.id;
  const put = await p.api("PUT", `/api/buzzy/whiteboards/${id}`, { baseRev: null, state: { v: 2, links: [], view: { x: 0, y: 0, z: 1 },
    cards: words.map((t, i) => ({ id: "c" + i, kind: "note", title: t, body: "", url: "", x: 40 + i * 320, y: 40 })) } });
  if (put.status !== 200) throw new Error("board not saved: " + JSON.stringify(put));
  return id;
};

try {
  const ana = await person("Ana Maker", { width: 1366, height: 900 });
  const ben = await person("Ben Baker", { width: 390, height: 844 });
  const menu = await board(ana, "Spring plans", ["Spring menu", "Rhubarb buns"]);
  await board(ana, "Private thoughts", ["Move to the coast"]);

  // 1. a company by its name, then who is in it
  await talk(ana);
  await ana.page.locator("#bzagCompany select").selectOption("__add");
  const win = ana.page.locator("#bzCoWindow");
  await win.locator('input[name="name"]').fill("Harbour Bread");
  await win.getByRole("button", { name: "Next" }).click();
  await win.locator('[data-site="no"]').click();
  await win.getByText("People in Harbour Bread").waitFor();
  check("1: made by its name, the next thing is who is in it", /Nobody is in it yet/.test(await win.innerText().then(async (t) => (/Looking/.test(t) ? (await win.getByText("Nobody is in it yet").waitFor(), win.innerText()) : t))));
  await win.locator('input[name="email"]').fill(ben.email);
  await win.locator(".bz-co-person-form button").click();
  await win.locator(".bz-co-invite").waitFor();
  const link = await win.locator(".bz-co-linkrow input").inputValue();
  check("1: Ana gets a link to give him", new RegExp(`^${ORIGIN}/buzzy/join\\?company=ci_[a-f0-9]{40}$`).test(link), link);
  await shot(ana, "1-people");
  await ana.page.keyboard.press("Escape");

  // 2. Ben joins
  await ben.page.goto(link, { waitUntil: "load" });
  await ben.page.locator("#joinBtn").waitFor();
  const asked = await ben.page.locator("main").innerText();
  check("2: the link says whose company it is, and what he will see", /Ana Maker invited you to Harbour Bread/.test(asked) && /You will see the boards shared with Harbour Bread\. Your own work stays yours\./.test(asked), asked);
  check("2: its token has left the address bar", !/ci_/.test(ben.page.url()), ben.page.url());
  await shot(ben, "2-invitation");
  await ben.page.locator("#joinBtn").click();
  await ben.page.getByRole("link", { name: "Go to BeeZilla" }).waitFor();
  check("2: he is in", /You're in Harbour Bread/.test(await ben.page.locator("main").innerText()));
  await talk(ben);
  check("2: before anything is shared he sees nothing of hers", !/Spring menu|Move to the coast/.test(await ben.page.locator('[data-panel="team"]').innerText()));
  const corner = () => /Harbour Bread/.test(document.querySelector(".bz-co-wrap .bz-co-name")?.textContent || "");
  await ben.page.waitForFunction(corner, null, { timeout: 5000 }).catch(() => {});
  check("2: the company stands at his bottom left", await ben.page.evaluate(corner));

  // 3. one board, shared from Share board
  await ana.page.evaluate((id) => window.BeeZillaBoardShare.open(id), menu);
  const row = ana.page.locator(".bsh-way", { hasText: "With Harbour Bread" });
  await row.waitFor();
  check("3: her company is a way to share, with one person in it", /Off · 1 person/.test(await row.innerText()), await row.innerText());
  await shot(ana, "3-share");
  await row.getByRole("button", { name: /^Share/ }).click();
  const question = await ana.page.locator(".bsh-box").innerText();
  check("3: it asks, and says who will see what", /Share with Harbour Bread\?/.test(question) && /The people in Harbour Bread \(1 person now, and anyone you add later\) will see this board: 2 cards/.test(question), question);
  await shot(ana, "3-asks");
  await ana.page.getByRole("button", { name: "Yes, share it" }).click();
  await ana.page.locator(".bsh-way.is-on", { hasText: "With Harbour Bread" }).waitFor();
  await ana.page.keyboard.press("Escape");

  // 4. Ben finds it
  await talk(ben);
  const team = ben.page.locator('[data-panel="team"]');
  await team.getByText("Spring menu").first().waitFor();
  const wall = await team.innerText();
  check("4: it is under From your team, with her name and the company's", /Spring menu/.test(wall) && /Ana Maker · Harbour Bread/.test(wall), wall);
  check("4: her other board is not", !/Move to the coast/.test(await ben.page.locator("body").innerText()));
  await team.scrollIntoViewIfNeeded();
  await shot(ben, "4-from-your-team");
  await team.getByRole("button", { name: "Look" }).first().click();
  await ben.page.locator(".obd-dlg").getByText("Rhubarb buns").first().waitFor();
  check("4: he can look at it", true);
  await shot(ben, "4-look");
  await ben.page.keyboard.press("Escape");

  // 5. he shares back, and out is out
  const his = await board(ben, "Ben's own", ["Sourdough times"]);
  await ben.page.evaluate((id) => window.BeeZillaBoardShare.open(id), his);
  const back = ben.page.locator(".bsh-way", { hasText: "With Harbour Bread" });
  await back.waitFor();
  check("5: Ben can share with it too", /Off · 1 person/.test(await back.innerText()), await back.innerText());
  await back.getByRole("button", { name: /^Share/ }).click();
  await ben.page.getByRole("button", { name: "Yes, share it" }).click();
  await ben.page.locator(".bsh-way.is-on", { hasText: "With Harbour Bread" }).waitFor();
  await ben.page.keyboard.press("Escape");
  await talk(ana);
  const hers = ana.page.locator('[data-panel="team"]');
  await hers.getByText("Sourdough times").first().waitFor();
  check("5: Ana finds it, with his name and the company's", /Ben Baker · Harbour Bread/.test(await hers.innerText()), await hers.innerText());
  await shot(ana, "5-shared-back");
  await ana.page.evaluate(() => window.BZCompanies.openPeople());
  const him = ana.page.locator("#bzCoWindow .bz-co-persons li", { hasText: "Ben Baker" });
  await him.waitFor();
  check("5: Ana sees that he joined, and what is shared with them", /Joined/.test(await him.innerText()) && /Shared with them/.test(await win.innerText()) && /Spring plans/.test(await win.innerText()), await win.innerText());
  await shot(ana, "5-people");
  await him.getByRole("button", { name: /Remove/ }).click();
  await win.getByRole("button", { name: "Yes, remove" }).click();
  await win.getByText("Nobody is in it yet").waitFor();
  await talk(ben);
  await talk(ana);
  check("5: and what he shared is gone for her", !/Sourdough times/.test(await ana.page.locator('[data-panel="team"]').innerText()));
  check("5: for Ben it is gone at once", !/Spring menu/.test(await ben.page.locator('[data-panel="team"]').innerText()), await ben.page.locator('[data-panel="team"]').innerText());
} catch (e) {
  check("the walk went to its end", false, String(e).slice(0, 600));
}
check("no errors on the pages", !errors.length, errors.join(" | "));
await browser.close();
stop();
console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
