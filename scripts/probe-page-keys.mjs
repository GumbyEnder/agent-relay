// A page you have left must not keep your keys. nav.js takes a page out when you go elsewhere, but
// cannot take back what the page hung on window and document: Sketch went on swallowing Copy,
// Backspace, Space and Paste everywhere after it, and Orchestrate Backspace, Delete and Select All.
// Nor may it save its old drawing over what was drawn on a later visit.
// Signed in against a running build, for each page: open it from Talk, go back, press everyday keys.
// usage: node scripts/probe-page-keys.mjs [origin]
//   BZ_PROBE_CDP=<DevTools URL>  drive that browser; unset, a headless browser with no window starts
//   BZ_PROBE_COOKIE="name=value" a signed-in session; unset, a throwaway account is signed in
//                                through the dev magic-link inbox (BZ_MAIL_LOG)
// exit 0 = every check passes. exit 1 = at least one failed. exit 2 = the probe could not run.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const PAGES = ["/buzzy/sketch", "/buzzy/orchestrate"];
const KEYS = ["ControlOrMeta+c", "ControlOrMeta+x", "ControlOrMeta+a", "ControlOrMeta+z", "Space", "Backspace", "Delete", "a", "+", "0", "ArrowDown", "Enter", "Escape", "Tab"];

let failed = 0;
const check = (what, pass, why) => {
  if (!pass) failed++;
  console.log(pass ? `ok    ${what}` : `FAIL  ${what}\n      ${why}`);
};

async function devSignIn() {
  const email = `probe-keys-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 30; i++) {
    for (const line of existsSync(MAIL_LOG) ? readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse() : []) {
      let mail;
      try { mail = JSON.parse(line); } catch { continue; }
      if (mail.to !== email || !mail.actionUrl) continue;
      const v = await fetch(mail.actionUrl.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
      const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
      if (cookie) return cookie;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

let browser;
let exitCode = 2;
try {
  const { chromium } = require("playwright");
  const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
  browser = process.env.BZ_PROBE_CDP
    ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
    : await chromium.launch({ args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const [name, value] = [cookie.slice(0, cookie.indexOf("=")), cookie.slice(cookie.indexOf("=") + 1)];
  await context.addCookies([{ name, value, url: ORIGIN }]);

  for (const path of PAGES) {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
    // Soft moves, as a click on a link makes them: the listeners only stay when the page is kept.
    const go = (to) => page.evaluate((to) => {
      const a = document.createElement("a");
      a.href = to;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, to);
    await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
    await page.waitForFunction(() => window.BeeZillaShell);
    await page.evaluate(() => { window.__sameDocument = true; });
    await go(path);
    await page.waitForFunction((p) => location.pathname === p && !window.BeeZillaShell.busy, path);
    await page.waitForTimeout(1500);
    await go("/buzzy/talk");
    await page.waitForFunction(() => location.pathname === "/buzzy/talk" && !window.BeeZillaShell.busy);
    await page.waitForTimeout(800);
    check(`${path}: left without a reload`, await page.evaluate(() => window.__sameDocument === true), "the document was loaded again, so this check proved nothing");

    await page.evaluate(() => {
      const p = document.createElement("p");
      p.textContent = "words to copy";
      document.body.appendChild(p);
      document.activeElement?.blur();
      const range = document.createRange();
      range.selectNodeContents(p);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      window.__keys = [];
      document.addEventListener("copy", () => { window.__copied = true; });
      window.addEventListener("keydown", (e) => window.__keys.push(e.defaultPrevented ? e.key : ""));
    });
    for (const key of KEYS) await page.keyboard.press(key);
    const { keys, copied } = await page.evaluate(() => ({ keys: window.__keys, copied: !!window.__copied }));
    const taken = keys.filter(Boolean).map((k) => (k === " " ? "Space" : k));
    check(`${path}: Copy still copies`, copied, "no copy event after Ctrl/Cmd+C");
    check(`${path}: no key is swallowed afterwards`, taken.length === 0 && keys.length >= KEYS.length, `swallowed: ${taken.join(" ") || "(a key never arrived)"}`);
    check(`${path}: no script errors`, errors.length === 0, errors.slice(0, 2).join(" | "));
    await page.close();
  }

  // Come back to a board and the earlier visit is still in memory. If its save had failed, its
  // retry must not put the older drawing over what was drawn since.
  {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 1100 });
    let down = true;
    const sent = [];                                   // { board, accepted }
    await page.route("**/api/buzzy/art", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const body = JSON.parse(route.request().postData() || "{}");
      if (body.action !== "save") return route.continue();
      sent.push({ board: JSON.stringify(body.board), accepted: !down });
      return down ? route.fulfill({ status: 500, body: "{}" }) : route.continue();
    });
    const go = (to) => page.evaluate((to) => {
      const a = document.createElement("a");
      a.href = to;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, to);
    const arrive = (p) => page.waitForFunction((p) => location.pathname === p && !window.BeeZillaShell.busy, p);
    const draw = async (dy) => {
      await page.locator('[data-tool="pencil"]').click();
      await page.locator("#board").scrollIntoViewIfNeeded();
      const b = await page.locator("#board").boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + dy);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2 + 120, b.y + b.height / 2 + dy + 40, { steps: 8 });
      await page.mouse.up();
    };
    await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
    await page.waitForFunction(() => window.BeeZillaShell);
    await go("/buzzy/sketch");
    await arrive("/buzzy/sketch");
    await page.waitForTimeout(1500);
    await draw(-80);
    await page.waitForFunction(() => new URLSearchParams(location.search).get("job"));
    const job = await page.evaluate(() => new URLSearchParams(location.search).get("job"));
    await page.waitForTimeout(2000);                   // the save is tried, and fails
    await go("/buzzy/talk");
    await arrive("/buzzy/talk");
    await go(`/buzzy/sketch?job=${encodeURIComponent(job)}`);
    await arrive("/buzzy/sketch");
    await page.waitForTimeout(2000);
    const older = sent[0]?.board;
    down = false;
    await draw(80);
    await page.waitForTimeout(20000);                  // past the earlier visit's next retries
    const landed = sent.filter((s) => s.accepted);
    check("a new drawing on a board you came back to is saved", landed.length > 0, `${sent.length} saves tried, none accepted`);
    check("…and the earlier visit does not save its older drawing over it", !!older && !landed.some((s) => s.board === older), `the older drawing was sent again (${landed.length} accepted saves)`);
    await page.close();
  }
  exitCode = failed ? 1 : 0;
  console.log(failed ? `PROBE FAIL (${failed})` : "PROBE PASS");
} catch (e) {
  console.error("probe could not run:", e?.message || e);
} finally {
  await browser?.close().catch(() => {});
}
process.exit(exitCode);
