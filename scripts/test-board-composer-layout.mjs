// node scripts/test-board-composer-layout.mjs
// Render the shared Talk bar on an Orchestrate URL. No live site, accounts,
// audio, uploads or model calls: all resources are local or intercepted.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const source = name => readFileSync(new URL("../public/buzzy/" + name, import.meta.url), "utf8");
const html = source("talk.html");
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return html.slice(a, b);
}
const header = section('<div id="bzHead" class="bz-head">', "<!-- The brief is one line") + "</div>";
const fit = section("(function wireTalkBar()", "(function wirePaperDrop()");
const sheetNames = [...html.matchAll(/<link rel="stylesheet" href="\/buzzy\/([\w-]+\.css)"/g)].map(m => m[1]);
// Share stands where the privacy button was: the mode is one main setting now, not a button on each
// board (decided 2026-12-23).
const controls = ["#liveBtn", "#paperToggle", ".wb-share", ".wb-new", ".wb-sell-btn", ".wb-fold"];
const cases = [[1280, false], [1024, true], [768, true], [640, false], [390, true], [360, false], [360, true], [320, false], [320, true]];
const origin = "http://127.0.0.1";
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });
async function run(base, closed) {
  const read = name => base && ["oneboard.css", "voice-stage.js"].includes(name)
    ? execFileSync("git", ["show", base + ":public/buzzy/" + name], { encoding: "utf8" }) : source(name);
  const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  const errors = [], external = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) { external.push(url.origin); return route.abort(); }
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
    await page.addStyleTag({ content: read(name) });
  }
  await page.evaluate(() => {
    // No API calls leave this page. Only mock the initial, private-by-default read.
    window.calls = [];
    window.fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      window.calls.push(method + " " + url);
      return url === "/api/buzzy/privacy" && method === "GET"
        ? Response.json({ ok: true, mode: "advocate" }) : new Response("{}", { status: 404 });
    };
    document.getElementById("chatInput").disabled = false;
    document.getElementById("chatSend").disabled = false;
    window.freshClicks = 0;
    document.getElementById("newSessionBtn").addEventListener("click", () => window.freshClicks++);
    window.originalPrivacy = document.getElementById("privacyBtn");
  });
  await page.addScriptTag({ content: fit });
  for (const name of ["privacy.js", "board-share.js", "whiteboard.js", "voice-stage.js", "shapes.js", "buttons.js"]) {
    await page.addScriptTag({ content: read(name) });
  }
  const input = page.locator("#chatInput");
  assert.deepEqual(errors, []);
  if (!closed) await page.locator(".ob-see-board").click();
  assert.deepEqual(errors, []);
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  // The placeholder is only visible while the box is empty — and then the send
  // button is hidden, so the box is at its widest. Measure the fit in that state.
  const phMeasure = () => {
    const ta = document.getElementById("chatInput");
    const tcs = getComputedStyle(ta), pcs = getComputedStyle(ta, "::placeholder");
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${pcs.fontStyle} ${pcs.fontWeight} ${pcs.fontSize} ${pcs.fontFamily}`;
    const r = ta.getBoundingClientRect();
    return { text: Math.round(ctx.measureText(ta.placeholder).width),
             usable: Math.round(r.width - parseFloat(tcs.paddingLeft) - parseFloat(tcs.paddingRight)),
             overflow: pcs.textOverflow, whiteSpace: pcs.whiteSpace };
  };
  const measurements = [];
  for (const [width, agents] of cases) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(on => document.documentElement.classList.toggle("bz-has-agents", on), agents);
    // The <=360px copy swap hangs off a matchMedia event; call it directly so
    // the measurement never races the event queue.
    await page.evaluate(() => window.bzFitNarrowPlaceholder && window.bzFitNarrowPlaceholder());
    if (closed) {
      // Board closed: the composer on the Talk page. The rail eats 40px here
      // too (agents.css), and before the widened nowrap rule the placeholder
      // wrapped to a clipped second line (review 16992).
      await input.fill("");
      await settle();
      const cph = await page.evaluate(phMeasure);
      console.log("Closed", width, agents ? "agents" : "", JSON.stringify(cph));
      assert.ok(cph.text <= cph.usable, `placeholder fits closed at ${width}: ${cph.text}px text in ${cph.usable}px`);
      if (agents) assert.ok(cph.whiteSpace === "nowrap", `rail placeholder stays one line closed at ${width}: ${cph.whiteSpace}`);
      continue;
    }
    // On the old layout the box can collapse to zero pixels. Measure that
    // failure even when browser-visible input would be impossible.
    if (base) await input.evaluate(el => { el.value = "A message"; });
    else await input.fill("A message");
    await settle();
    const metrics = await page.evaluate(selectors => {
      const rect = s => document.querySelector(s).getBoundingClientRect();
      const head = rect(".wb-head"), message = rect("#chatInput"), bar = rect("#talkBar");
      const buttons = selectors.map(rect);
      const visible = buttons.every((r, i) => {
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.width > 0 && r.height > 0 && r.left >= head.left && r.right <= head.right &&
          document.querySelector(selectors[i]).contains(hit);
      });
      const overlap = buttons.some((a, i) => buttons.slice(i + 1).some(b =>
        Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)));
      return {
        input: Math.round(message.width), header: Math.round(head.width), visible, overlap,
        ...(overlap ? { bounds: buttons.map(r => [r.x, r.y, r.width, r.height].map(Math.round)) } : {}),
        below: buttons.every(r => r.top >= bar.bottom - 1),
        // A finger gets 44px; a pointer gets the one button height, --btn-h, 32px (owner, 2026-12-23).
        fold: rect(".wb-fold .wb-btn-label").width > 0 && rect(".wb-fold").height >= (innerWidth <= 640 ? 44 : 32),
        // "Fold away" stays on one line: a wrapped label grows the button past
        // the 44px touch target (review 17019/17023). A Range's client rects
        // are one per line fragment, so 1 rect == one rendered line.
        foldLines: (() => {
          const r = document.createRange();
          r.selectNodeContents(document.querySelector(".wb-fold .wb-btn-label"));
          return r.getClientRects().length;
        })(),
        // sell / share / the clip and share together must stay inside their grid cells: no
        // horizontal content overflow, and every visible child inside the
        // element box. Hidden children (.wb-soon <=760px, .pv-icons <=640px)
        // report 0x0 and are skipped. Review 17023.
        cellFit: (() => {
          const out = {};
          for (const [name, sel] of [["sell", ".wb-sell-btn"], ["share", ".wb-share"], ["near", ".wb-near"]]) {
            const el = document.querySelector(sel);
            if (!el) { out[name] = false; continue; }
            const er = el.getBoundingClientRect();
            let fits = el.scrollWidth <= el.clientWidth + 1;
            for (const kid of el.querySelectorAll("button, span, svg")) {
              const kr = kid.getBoundingClientRect();
              if (kr.width === 0 && kr.height === 0) continue;
              if (kr.left < er.left - 1 || kr.right > er.right + 1 ||
                  kr.top < er.top - 1 || kr.bottom > er.bottom + 1) { fits = false; break; }
            }
            out[name] = fits;
          }
          return out;
        })(),
        spills: document.querySelector(".wb-head").scrollWidth > head.width + 1,
      };
    }, controls);
    measurements.push(metrics.input);
    console.log(base ? "Before" : "After", width, agents ? "agents" : "", JSON.stringify(metrics));
    if (base) continue;
    assert.ok(metrics.input >= metrics.header * 0.4 && metrics.input >= 100, "room for text at " + width);
    await input.fill("");
    await settle();
    const ph = await page.evaluate(phMeasure);
    await input.fill("A message");
    await settle();
    // With the <=360px copy swap and the 0.8em/0.75em placeholder steps, the
    // sentence fits at every case now — including the agents rail, where the
    // old "graceful nowrap is enough" ruling was upgraded by review 16992.
    // The nowrap stays as a one-line safety net, not an excuse for a clip.
    assert.ok(ph.text <= ph.usable, `placeholder fits at ${width}: ${ph.text}px text in ${ph.usable}px`);
    if (agents) assert.ok(ph.whiteSpace === "nowrap", `rail placeholder stays one line at ${width}: ${ph.whiteSpace}`);
    assert.ok(metrics.visible && metrics.below && metrics.fold && !metrics.overlap && !metrics.spills, "controls at " + width);
    // Review 17023: the fold label stays on one line (a wrap grows the button
    // past the 44px touch target) and sell/share/near hold their content
    // inside their cells — at every width and both rail states.
    assert.ok(metrics.foldLines === 1, `fold label on one line at ${width}${agents ? " + rail" : ""}: ${metrics.foldLines} line rects`);
    assert.ok(metrics.cellFit.sell && metrics.cellFit.share && metrics.cellFit.near,
      `cells hold their content at ${width}${agents ? " + rail" : ""}: ${JSON.stringify(metrics.cellFit)}`);
    await input.fill("Long message\n".repeat(10));
    await settle();
    assert.ok(await page.evaluate(() => document.querySelector(".wb-tools").getBoundingClientRect().top >=
      document.querySelector("#talkBar").getBoundingClientRect().bottom - 1));
    await input.fill("A message");
    await settle();
    await input.focus();
    for (const selector of ["#chatSend", ...controls]) {
      await page.keyboard.press("Tab");
      assert.ok(await page.locator(selector).evaluate(el => document.activeElement === el), "Tab to " + selector);
    }
    await page.keyboard.press("Shift+Tab");
    assert.ok(await page.locator(".wb-sell-btn").evaluate(el => document.activeElement === el));
    assert.equal(await page.locator("#privacyBtn").isVisible(), false, "no privacy mode on the board");
    await page.locator(".wb-share").click();
    assert.ok(await page.locator(".bsh-box").isVisible());
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".bsh-box").count(), 0);
    assert.ok(await page.locator(".wb-share").evaluate(el => document.activeElement === el));
    assert.equal(await input.inputValue(), "A message");
  }
  if (!base && !closed) {
    await page.locator(".wb-new").click();
    assert.equal(await page.evaluate(() => window.freshClicks), 1);
    await page.locator(".wb-sell-btn").click();
    assert.ok(await page.locator(".wb-sellpanel").isVisible());
    const fold = page.locator(".wb-fold");
    await fold.focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#obStart #privacyBtn").count(), 1);
    assert.equal(await page.locator("#obStart .talk-extras > #paperToggle").count(), 1, "the clip is back in the bar");
    assert.equal(await page.locator("#obStart .talk-extras > #liveBtn").count(), 1, "and so is Live");
    // Since 24 December 2026 the Talk bar has Share board where the privacy button was; the main setting is in
    // Settings (nav.js moves its button into the gear).
    assert.equal(await page.locator("#privacyBtn").isVisible(), false);
    await page.locator("#talkShare").click();
    assert.equal(await page.locator(".bsh-box").count(), 1, "Share board opens this board's Share window");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".bsh-box").count(), 0);
    assert.equal(await page.evaluate(() => window.bzPrivacy()), "advocate");
    assert.equal(await input.inputValue(), "A message");
    await page.locator(".ob-see-board").click();
    assert.equal(await page.locator("#obBoard .wb-near > #paperToggle").count(), 1);
    assert.equal(await page.locator("#obBoard .wb-near > #liveBtn").count(), 1, "Live can be begun and ended while the board is open");
    assert.equal(await page.locator("#privacyBtn").isVisible(), false);
    assert.ok(await page.evaluate(() => document.getElementById("privacyBtn") === window.originalPrivacy));
    assert.ok(await page.evaluate(() => !window.calls.includes("POST /api/buzzy/privacy")));
  }
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  await page.close();
  return measurements;
}

try {
  const base = process.env.COMPARE_TO;
  if (base) assert.match(base, /^[a-f0-9]{40}$/);
  const before = base && await run(base);
  const after = await run();
  await run(null, true);
  if (before) assert.ok(after[0] > before[0], "desktop composer grew");
} finally {
  await browser.close();
}
