// Connect only to an existing external browser through BZ_PROBE_CDP.
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-memory-${Date.now().toString(36)}@test.local`;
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


if (!process.env.BZ_PROBE_CDP) throw new Error("Set BZ_PROBE_CDP to your external browser's DevTools endpoint");
const cookie = process.env.BZ_PROBE_COOKIE || await devSignIn();
const eq = cookie.indexOf("=");
const browser = await chromium.connectOverCDP(process.env.BZ_PROBE_CDP);
const context = await browser.newContext({viewport:{width:1440,height:900}});
await context.addCookies([{name:cookie.slice(0,eq),value:cookie.slice(eq+1),domain:new URL(ORIGIN).hostname,path:"/",httpOnly:true,secure:ORIGIN.startsWith("https:"),sameSite:"Lax"}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, r => r.abort());
let fails = 0;
function check(name, ok, detail) { console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`); if (!ok) fails++; }
try {
  await page.goto(`${ORIGIN}/buzzy/memory`, {waitUntil:"load"});
  await page.waitForSelector('.bzb-main-shortcuts-list [data-path="systems"]', {timeout:20000});
  const desktop = await page.evaluate(() => {
    const host=document.querySelector('#content').getBoundingClientRect(), left=document.querySelector('.bzb-shortcuts').getBoundingClientRect(), right=document.querySelector('.bzb-right').getBoundingClientRect();
    const rows=[...document.querySelectorAll('.bzb-shortcuts .bzb-shortcut')];
    return {host:{left:host.left,right:host.right,height:host.height}, left:{left:left.left,right:left.right,width:left.width,height:left.height},right:{left:right.left,right:right.right,width:right.width,height:right.height}, maxRow:Math.max(...rows.map(r=>r.getBoundingClientRect().height)), labels:document.querySelector('.bzb-shortcuts').innerText, icons:document.querySelectorAll('.bzb-shortcuts .bzb-folder-icon').length};
  });
  check('two panes fill the available workspace', desktop.left.width>0 && desktop.right.width>0 && Math.abs(desktop.left.left-desktop.host.left)<2 && Math.abs(desktop.left.right-desktop.right.left)<2 && Math.abs(desktop.right.right-desktop.host.right)<2 && desktop.host.height>0 && Math.abs(desktop.left.height-desktop.host.height)<2 && Math.abs(desktop.right.height-desktop.host.height)<2, desktop);
  check('Remembered, Recents and Shortcuts are present', /Remembered/.test(desktop.labels) && /Recents/.test(desktop.labels) && /Shortcuts/.test(desktop.labels));
  check('shortcut rows have small folder icons and are at most 36px', desktop.icons>=3 && desktop.maxRow<=36, {icons:desktop.icons,maxRow:desktop.maxRow});
  const recents = await page.locator('.bzb-recents-list .bzb-shortcut').evaluateAll(rows => rows.map(r=>({key:(r.dataset.path+'|'+(r.querySelector('.bzb-shortcut-name')?.textContent||'')).toLowerCase(),item:!!r.dataset.recentItem,label:r.querySelector('.bzb-shortcut-name')?.textContent||''})));
  check('recent items include their parent and do not repeat',recents.length<=8 && new Set(recents.map(r=>r.key)).size===recents.length && recents.every(r=>r.label.includes(' · ')),recents);
  await page.locator('.bzb-main-shortcuts-list [data-path="systems"]').click();
  check('systems breadcrumb starts at brain', await page.locator('.bzb-crumbs').innerText().then(t=>/brain\s*›\s*systems/i.test(t)));
  await page.locator('.bzb-crumbs [data-path=""]').click();
  check('brain breadcrumb returns to root', await page.locator('.bzb-full').getAttribute('data-here') === '');
  await page.locator('.bzb-remembered-link').click();
  check('Remembered opens in the right pane', await page.locator('#remembered').isVisible() && !(await page.locator('.bzb-main').isVisible()));
  await page.setViewportSize({width:390,height:844});
  await page.locator('.bzb-phone-back').click();
  check('phone starts at shortcuts', await page.locator('.bzb-shortcuts').isVisible() && !(await page.locator('.bzb-right').isVisible()));
  await page.locator('.bzb-main-shortcuts-list [data-path="systems"]').click();
  check('phone opens only the tree pane', !(await page.locator('.bzb-shortcuts').isVisible()) && await page.locator('.bzb-right').isVisible());
  await page.locator('.bzb-phone-back').click();
  check('phone back returns to shortcuts', await page.locator('.bzb-shortcuts').isVisible() && !(await page.locator('.bzb-right').isVisible()));
  if (SHOTS) await page.screenshot({path:`${SHOTS}/memory-panes-phone.png`});
} finally { await context.close(); await browser.close(); }
if (fails) process.exitCode=1;
