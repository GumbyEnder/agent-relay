// node scripts/probe-composer-320.mjs — measure the Talk composer placeholder
// with the board CLOSED and OPEN at 360/320, with and without the agents rail.
// Scratch probe for the 16992 follow-up; not part of test:ci.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const source = name => readFileSync(new URL("../public/buzzy/" + name, import.meta.url), "utf8");
const html = source("talk.html");
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  if (a < 0 || b <= a) throw new Error(start);
  return html.slice(a, b);
}
const header = section('<div id="bzHead" class="bz-head">', "<!-- The brief is one line") + "</div>";
const fit = section("(function wireTalkBar()", "(function wirePaperDrop()");
const sheetNames = [...html.matchAll(/<link rel="stylesheet" href="\/buzzy\/([\w-]+\.css)"/g)].map(m => m[1]);
const origin = "http://127.0.0.1";
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });

const measure = () => {
  const ta = document.getElementById("chatInput");
  const tcs = getComputedStyle(ta), pcs = getComputedStyle(ta, "::placeholder");
  const ctx = document.createElement("canvas").getContext("2d");
  ctx.font = `${pcs.fontStyle} ${pcs.fontWeight} ${pcs.fontSize} ${pcs.fontFamily}`;
  const r = ta.getBoundingClientRect();
  const rect = s => { const el = document.querySelector(s); if (!el) return null;
    const q = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return { w: Math.round(q.width), display: cs.display, visible: cs.visibility }; };
  return {
    placeholder: ta.placeholder,
    font: pcs.fontSize,
    text: Math.round(ctx.measureText(ta.placeholder).width),
    usable: Math.round(r.width - parseFloat(tcs.paddingLeft) - parseFloat(tcs.paddingRight)),
    fieldW: Math.round(r.width),
    bar: rect("#talkBar"), mic: rect("#micBtn"), extras: rect(".talk-extras"),
    paper: rect("#paperToggle"), privacy: rect("#privacyBtn"), send: rect(".talk-send"),
    actions: rect(".talk-actions"), field: rect(".talk-field"),
    barPadding: getComputedStyle(document.querySelector("#talkBar")).padding,
    fieldPad: getComputedStyle(document.querySelector(".talk-field")).padding,
  };
};

for (const width of [360, 320]) {
  for (const agents of [false, true]) {
    for (const board of [false, true]) {
      const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
      page.setDefaultTimeout(4000);
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/*", route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/buzzy/orchestrate" && req.isNavigationRequest()) {
          return route.fulfill({ contentType: "text/html", body:
            '<!doctype html><html class="bz-has-head"><head><meta charset="utf-8">' +
            section("<style>", "</style>") + "</style></head><body>" + header + "</body></html>" });
        }
        return route.fulfill({ status: 404, body: "" });
      });
      await page.goto(origin + "/buzzy/orchestrate");
      // buttons.css and icons.css are on every page (nav.js): every button's size, shape and icon come from there.
      for (const name of [...sheetNames, "agents.css", "shapes.css", "icons.css", "buttons.css"]) {
        await page.addStyleTag({ content: source(name) });
      }
      await page.evaluate(() => {
        window.fetch = async url => url === "/api/buzzy/privacy"
          ? Response.json({ ok: true, mode: "advocate" }) : new Response("{}", { status: 404 });
        document.getElementById("chatInput").disabled = false;
        document.getElementById("chatSend").disabled = false;
      });
      await page.addScriptTag({ content: fit });
      for (const name of ["privacy.js", "whiteboard.js", "voice-stage.js", "shapes.js", "buttons.js"]) {
        await page.addScriptTag({ content: source(name) });
      }
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(on => document.documentElement.classList.toggle("bz-has-agents", on), agents);
      if (board) await page.locator(".ob-see-board").click();
      await page.locator("#chatInput").fill("");
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await page.evaluate(measure);
      console.log(JSON.stringify({ width, agents, board, ...m, errors }));
      await page.close();
    }
  }
}
await browser.close();