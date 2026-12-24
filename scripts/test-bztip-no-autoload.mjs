// Bug (room 18726, mobile QA on 77c1fe22): on a fresh load of a BeeZilla page at phone
// widths (360/390/430), div#bzTip ("Your Zilla agents") rendered visible with no hover,
// tap or keypress, overlapping the nav links. Cause: a programmatic or restored focus on
// load matches :focus-visible in Chrome, and the tooltip's focusin handler opened the tip.
//
// Fix (nav.js tooltip IIFE): the focus tooltip now requires (a) a real user action to have
// happened this page load, and (b) a viewport wider than the phone breakpoint. This test
// proves it on real Chromium at the QA widths:
//
//   1. phone-390, phantom focus: programmatic .focus() with no interaction → no #bzTip
//      (on the unfixed code this is the bug: the tip pops over the nav).
//   2. phone-390, after a real tap: focus still shows no tip (narrow-viewport guard).
//   3. desktop-1280, keyboard: Tab away then Shift+Tab back → the tip DOES show (a11y kept).
//   4. desktop-1280, hover: unchanged (regression guard on the pointer path).
//
// QA (room 18811, live QA on 3c17d596) found the pointer path had the same class of bug:
// on a signed-in load at 360/390/430 the tip popped over the nav with zero taps. Chrome
// fires a phantom pointerover at load — the page rendering under a stationary cursor,
// movement 0, no pointermove behind it (scripts/probe-bztip-phantom.mjs) — and on the
// signed-in nav that phantom landed on a titled link. Tests 5–7 pin the guard:
//
//   5. phone-390, phantom pointerover on load → no tip (narrow-viewport guard).
//   6. desktop-1280, phantom pointerover, zero interaction → no tip (pre-interaction gate).
//   7. wide touch screen (hover: none), phantom pointerover → no tip (hover-capability guard).
//
// Serve public/ over http with the same serve-time chrome injection production does, the
// way scripts/test-toolbar-nav-links.mjs does. API calls 404 on a static server; nav.js
// tolerates that.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const pub = path.join(root, "public");

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) {
    passes += 1;
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// ── static guard: the gate exists in nav.js's tooltip IIFE ────────────────────
const navSrc = fs.readFileSync(path.join(pub, "buzzy", "nav.js"), "utf8");
check(
  "nav.js focusin tooltip is gated on a prior user action",
  /if \(!userActed \|\| narrow\.matches\) return;/.test(navSrc),
  "the focusin handler has no userActed/narrow guard",
);
check(
  "nav.js pointerover tooltip is gated on viewport width and hover capability",
  /if \(narrow\.matches \|\| !hoverCapable\.matches\) return;/.test(navSrc),
  "the pointerover handler has no narrow/hover-capability guard",
);
check(
  "nav.js tip show is gated on real pointer movement or a prior user action",
  /if \(!userActed && !pointerMoved\) \{ hide\(\); return; \}/.test(navSrc),
  "start() has no phantom-pointer show-time gate",
);

// ── static server over public/ (same injection seam as the toolbar test) ──────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://localhost");
  const p = path.normalize(path.join(pub, decodeURIComponent(u.pathname)));
  if (!p.startsWith(pub)) {
    res.writeHead(403);
    return res.end("forbidden");
  }
  fs.readFile(p, (err, buf) => {
    if (err) {
      res.writeHead(404);
      return res.end("not found");
    }
    let body = buf;
    if (path.extname(p) === ".html") {
      let page = buf.toString("utf8");
      if (!page.includes("/buzzy/nav.js")) {
        const at = page.lastIndexOf("</body>");
        if (at > 0) page = page.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>' + page.slice(at);
      }
      if (!page.includes("/buzzy/nav.css")) {
        const at = page.lastIndexOf("</head>");
        if (at > 0) page = page.slice(0, at) + '<link rel="stylesheet" href="/buzzy/nav.css" />' + page.slice(at);
      }
      body = Buffer.from(page, "utf8");
    }
    res.writeHead(200, { "content-type": MIME[path.extname(p)] || "application/octet-stream" });
    res.end(body);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// The tip element is created lazily and hidden via the hidden attribute when not showing.
const TIP_STATE = `(() => {
  const t = document.getElementById("bzTip");
  if (!t) return "absent";
  if (t.hidden) return "hidden";
  const cs = getComputedStyle(t);
  if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return "hidden";
  return "visible:" + (t.textContent || "");
})()`;

// A stand-in for the agents tab: same title, same shape, injected after load.
const INJECT = `(() => {
  const b = document.createElement("button");
  b.id = "testTipTarget";
  b.type = "button";
  b.title = "Your Zilla agents";
  b.textContent = "tip target";
  document.body.appendChild(b);
  return true;
})()`;

// The load-time phantom, verbatim (probe-bztip-phantom.mjs): the pointerover Chrome fires
// when the page renders under a stationary cursor — pointerType "mouse", movement 0, and
// no pointermove behind it. movementX/Y are read-only, so a synthetic PointerEvent carries
// 0/0: exactly the phantom profile, and exactly what a real hover's pointermove is not.
const PHANTOM_OVER = `(() => {
  document.getElementById("testTipTarget").dispatchEvent(
    new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })
  );
  return true;
})()`;

try {
  const browser = await chromium.launch();

  async function newPage(vp) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
    await page.goto(`${base}/buzzy/video-book.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction("!!window.BeeZillaTips", null, { timeout: 15000 });
    // Give any load-time focus phantom every chance to fire (and misfire) before we touch anything.
    await page.waitForTimeout(800);
    await page.evaluate(INJECT);
    return page;
  }

  // ── 1. phone-390, phantom focus: the bug itself ─────────────────────────────
  {
    const page = await newPage({ width: 390, height: 844 });
    const before = await page.evaluate(TIP_STATE);
    await page.evaluate(`document.getElementById("testTipTarget").focus()`);
    await page.waitForTimeout(600); // focus tooltip delay is 120ms; 600ms is generous
    const after = await page.evaluate(TIP_STATE);
    check(
      "phone-390: programmatic focus with no interaction shows no tooltip",
      after === "absent" || after === "hidden",
      `tip state before=${before} after=${after}`,
    );
    await page.close();
  }

  // ── 2. phone-390, after a real tap: still no tooltip (narrow guard) ─────────
  {
    const page = await newPage({ width: 390, height: 844 });
    await page.mouse.click(200, 700); // real pointerdown → userActed
    await page.evaluate(`document.getElementById("testTipTarget").focus()`);
    await page.waitForTimeout(600);
    const after = await page.evaluate(TIP_STATE);
    check(
      "phone-390: focus after a real tap still shows no tooltip (narrow viewport)",
      after === "absent" || after === "hidden",
      `tip state after=${after}`,
    );
    await page.close();
  }

  // ── 3. desktop-1280, keyboard: Tab away, Shift+Tab back → tooltip shows ─────
  {
    const page = await newPage({ width: 1280, height: 800 });
    await page.evaluate(`document.getElementById("testTipTarget").focus()`);
    await page.keyboard.press("Tab"); // real keydown (userActed) and focus leaves
    await page.waitForTimeout(200);
    await page.keyboard.press("Shift+Tab"); // keyboard focus returns to the target
    await page.waitForTimeout(600);
    const after = await page.evaluate(TIP_STATE);
    check(
      "desktop-1280: keyboard focus still shows the tooltip (a11y kept)",
      after.startsWith("visible:") && after.includes("Your Zilla agents"),
      `tip state after=${after}`,
    );
    await page.close();
  }

  // ── 4. desktop-1280, hover: unchanged ───────────────────────────────────────
  {
    const page = await newPage({ width: 1280, height: 800 });
    await page.hover("#testTipTarget");
    await page.waitForTimeout(900); // hover delay is 380ms
    const after = await page.evaluate(TIP_STATE);
    check(
      "desktop-1280: hover still shows the tooltip",
      after.startsWith("visible:") && after.includes("Your Zilla agents"),
      `tip state after=${after}`,
    );
    await page.close();
  }

  // ── 5. phone-390, phantom pointerover on load: the QA 18811 bug itself ─────
  {
    const page = await newPage({ width: 390, height: 844 });
    await page.evaluate(PHANTOM_OVER);
    await page.waitForTimeout(700); // hover delay is 380ms; 700ms is generous
    const after = await page.evaluate(TIP_STATE);
    check(
      "phone-390: phantom pointerover on load shows no tooltip",
      after === "absent" || after === "hidden",
      `tip state after=${after}`,
    );
    await page.close();
  }

  // ── 6. desktop-1280, phantom pointerover, zero interaction ─────────────────
  {
    const page = await newPage({ width: 1280, height: 800 });
    await page.evaluate(PHANTOM_OVER);
    await page.waitForTimeout(700);
    const after = await page.evaluate(TIP_STATE);
    check(
      "desktop-1280: phantom pointerover with no pointer movement shows no tooltip",
      after === "absent" || after === "hidden",
      `tip state after=${after}`,
    );
    await page.close();
  }

  // ── 7. wide touch screen (hover: none): the hover-capability guard ─────────
  {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 800 }, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(`${base}/buzzy/video-book.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction("!!window.BeeZillaTips", null, { timeout: 15000 });
    await page.waitForTimeout(800);
    const hoverCapable = await page.evaluate(`matchMedia("(hover: hover)").matches`);
    check(
      "wide touch context emulates (hover: hover) === false",
      hoverCapable === false,
      `matchMedia("(hover: hover)").matches said ${hoverCapable}`,
    );
    await page.evaluate(INJECT);
    await page.evaluate(PHANTOM_OVER);
    await page.waitForTimeout(700);
    const after = await page.evaluate(TIP_STATE);
    check(
      "wide touch screen: phantom pointerover shows no tooltip (hover guard)",
      after === "absent" || after === "hidden",
      `tip state after=${after}`,
    );
    await ctx.close();
  }

  await browser.close();
} finally {
  server.close();
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);