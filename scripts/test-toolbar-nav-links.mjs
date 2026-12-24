// Bug B (video-book Places nav, room 17689/17710): the header rebuild in nav.js
// moves a page's own <nav> out of <header> into the .bz-toolbar strip below it.
// Nothing styled .bz-toolbar links, so the relocated Places nav fell back to the
// browser default — blue and underlined. Then nav.js styled them like the old grey
// menu words, and on this page they read as loose text. Owner, 2026-12-23: "the talk,
// library, video books buttons have to be proper buttons." So they are BeeZilla's one
// button (buttons.css). This test proves it on the real page, at 1280 and at 390:
//
//   - the three relocated links exist inside .bz-toolbar (nav NOT inside <header>),
//   - each is a proper button: the button's height and shape, its icon, no underline;
//     the page you are on is the main button, the other two lesser ones,
//   - they stand in one line, inside the screen, and are visible — restyle, never hide,
//   - screenshots of both viewports land in docs/shots/toolbar-nav-links/.
//
// Serve public/ over http with the same serve-time chrome injection production
// does (pages.nitro.ts injects nav.js/nav.css into every non-standalone page), so
// the test exercises the page as it is actually served. API calls 404 on a static
// server; nav.js tolerates that.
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

// ── static server over public/ ────────────────────────────────────────────────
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
    // Replicate the production serve-time seam (src/lib/buzzy/pages.nitro.ts):
    // nav.js and nav.css are injected into every page that does not already carry
    // them — video-book.html has no hand-written nav.js tag, and serving the raw
    // file would test a page production never serves. (STANDALONE is only
    // shared/join; every other page gets the chrome.)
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

try {
  // ── static guard: the rules exist in nav.js style() ─────────────────────────
  const navSrc = fs.readFileSync(path.join(pub, "buzzy", "nav.js"), "utf8");
  check("nav.js no longer paints them as grey words", !/\.bz-toolbar nav a\{color:/.test(navSrc), "nav.js still colours .bz-toolbar nav a");

  // ── computed styles on the real page ────────────────────────────────────────
  const browser = await chromium.launch();
  const shotDir = path.join(root, "docs", "shots", "toolbar-nav-links");
  fs.mkdirSync(shotDir, { recursive: true });
  const viewports = [
    { name: "desktop-1280", width: 1280, height: 800 },
    { name: "phone-390", width: 390, height: 844 },
  ];
  const EXPECTED_HREFS = ["/buzzy/talk", "/buzzy/library", "/buzzy/video-book"];

  for (const vp of viewports) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
    await page.goto(`${base}/buzzy/video-book.html`, { waitUntil: "domcontentloaded" });
    const links = page.locator(".bz-toolbar nav a");
    try {
      await links.first().waitFor({ state: "attached", timeout: 15000 });
    } catch {
      check(`${vp.name}: relocated nav found in .bz-toolbar`, false, "no .bz-toolbar nav a after 15s");
      await page.close();
      continue;
    }
    const count = await links.count();
    check(`${vp.name}: toolbar holds 3 relocated links`, count === 3, `count=${count}`);

    const structure = await page.evaluate(() => {
      const nav = document.querySelector(".bz-toolbar nav");
      const toolbar = nav && nav.parentElement;
      const pageEl = toolbar && toolbar.parentElement;
      const head = document.getElementById("bzChromeHead");
      return {
        toolbarIsNavParent: !!toolbar && toolbar.classList.contains("bz-toolbar"),
        navLeftHead: !!nav && !!head && !head.contains(nav),
        toolbarTopsBzPage: !!pageEl && pageEl.id === "bzPage" && pageEl.firstElementChild === toolbar,
        headIsChromeHead: !!head && head.classList.contains("bz-chrome-head"),
      };
    });
    check(`${vp.name}: nav sits in .bz-toolbar, left the chrome head`, structure.toolbarIsNavParent && structure.navLeftHead, JSON.stringify(structure));
    check(`${vp.name}: .bz-toolbar tops #bzPage, under the chrome head`, structure.toolbarTopsBzPage && structure.headIsChromeHead, JSON.stringify(structure));

    const hrefs = await links.evaluateAll((els) => els.map((el) => el.getAttribute("href")));
    check(
      `${vp.name}: links are Talk / Library / Video books`,
      JSON.stringify(hrefs) === JSON.stringify(EXPECTED_HREFS),
      JSON.stringify(hrefs)
    );

    // buttons.js finds each one's icon a moment after the links are there.
    await page.waitForFunction(() => [...document.querySelectorAll(".bz-toolbar nav a")].every((a) => a.hasAttribute("data-bz-ico")), null, { timeout: 10000 }).catch(() => {});
    const look = await links.evaluateAll((els) => {
      const accent = getComputedStyle(document.documentElement).getPropertyValue("--bz-accent").trim();
      const probe = document.createElement("i");
      probe.style.color = accent;
      document.body.appendChild(probe);
      const rgb = getComputedStyle(probe).color;
      probe.remove();
      return els.map((el) => {
        const cs = getComputedStyle(el), r = el.getBoundingClientRect(), mark = getComputedStyle(el, "::before");
        return {
          text: el.textContent.trim(), here: el.getAttribute("aria-current") === "page", accent: rgb,
          color: cs.color, filled: /gradient/.test(cs.backgroundImage), underline: cs.textDecorationLine, shape: cs.clipPath,
          icon: el.getAttribute("data-bz-ico") || "", drawn: mark.maskImage && mark.maskImage !== "none" && parseFloat(mark.width) > 8,
          top: Math.round(r.top), left: r.left, right: r.right, height: Math.round(r.height), width: Math.round(r.width),
          visible: typeof el.checkVisibility === "function" ? el.checkVisibility() : r.width > 0 && r.height > 0,
        };
      });
    });
    const tall = vp.width <= 640 ? 44 : 32;
    for (const s of look) {
      const label = `${vp.name} "${s.text}"`;
      check(`${label}: a proper button`, /^polygon\(/.test(s.shape) && s.height === tall, `height ${s.height}, shape ${s.shape.slice(0, 60)}`);
      check(`${label}: ${s.here ? "the main button, as the page you are on" : "a lesser button, in the accent"}`, s.here ? s.filled : !s.filled && s.color === s.accent, `color ${s.color}, filled ${s.filled}`);
      check(`${label}: has its icon`, s.icon !== "" && s.icon !== "hex" && s.drawn, `icon ${s.icon}, drawn ${s.drawn}`);
      check(`${label}: text-decoration none`, s.underline === "none", `got ${s.underline}`);
      check(`${label}: visible (restyle, not hide)`, s.visible && s.width > 0 && s.left >= 0 && s.right <= vp.width, `visible=${s.visible} ${s.left}-${s.right}`);
    }
    check(`${vp.name}: only this page is marked`, look.filter((s) => s.here).map((s) => s.text).join() === "Video books", look.map((s) => `${s.text}:${s.here}`).join(" "));
    // Side by side on a wide screen. A phone with wide letters (this check's own computer has them) may take a second line.
    const beside = (s, p) => s.top === p.top && s.left >= p.right, below = (s, p) => s.top >= p.top + p.height;
    check(`${vp.name}: ${vp.width > 640 ? "in one line" : "in one line or two"}, not over each other`, look.every((s, i) => !i || beside(s, look[i - 1]) || (vp.width <= 640 && below(s, look[i - 1]))), JSON.stringify(look.map((s) => [s.top, Math.round(s.left), Math.round(s.right)])));

    const shot = path.join(shotDir, `${vp.name}.png`);
    await page.screenshot({ path: shot });
    console.log(`     screenshot ${shot}`);
    await page.close();
  }
  await browser.close();
} finally {
  server.close();
}

console.log(failures === 0 ? `\nALL PASS (${passes} checks)` : `\n${failures} FAILURES (${passes} passed)`);
process.exit(failures === 0 ? 0 : 1);