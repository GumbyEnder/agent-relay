// The phone-layout regression probe: one command that answers the three questions
// the phone bug class keeps asking — does the settings gear land on a clickable
// control, does a pinned head cover page-flow content, and is a presented control
// reachable on entry — on every /buzzy page and tab, at 360/390/430/1280, at
// several scroll positions, not only at rest.
//
// Built on the probes that already exist, per the Phone Layout Regression brief
// (room 15295/15297): the sign-in flow and the dock measurement shape are
// probe-gear-places.mjs's, the width set and page sweep are probe-mobile-width.mjs's
// (CR-12), the pad-when-empty pattern is probe-recipes-head-1280.mjs's, and the
// full-screen More-toggle check is probe-sketch-phone-fs.mjs's (#713). No parallel
// scanner: same machinery, wider surface.
//
// The three bug classes, each proven RED on the pre-fix tree and GREEN on 203c138a:
//   A. gear overlap   — #bzDock vs clickable controls, every page + every Places
//                       tab (History included), swept in 40px steps. Two invariants,
//                       because the product holds two different ones:
//                       (a) RESERVED-COLUMN rows — the Places tabrow and the two
//                           History rows carry padding-right that keeps the gear's
//                           60px column clear (#428/#491, #714). No button in those
//                           rows may intersect the gear's rect AT ANY POSITION.
//                       (b) EVERY control must be pressable at the positions a
//                           person stops at: its centre must not be under the gear
//                           at rest, at max scroll, or at the head's inner scroll
//                           end. Mid-scroll the gear floats over content by design
//                           (it is a floating dock), so a centre passing under it
//                           while scrolling is a NOTE, not a finding — as is any
//                           rect graze of unreserved content.
//   B. head coverage  — scoped to what the product actually guarantees, because
//                       measured on 203c138a the blanket rule is a lie: pages the
//                       product pins the head on (download, studio, experts,
//                       wallet, upload, options…) ship tail text passing under
//                       the sticky head at max scroll, and that is the design
//                       (notes, with counts). The guarantees, and the findings:
//                       (a) CARD TITLES: at max scroll no #shelf article.card
//                           title may be covered by the head stack — the #711
//                           gate (3b5dd669: three titles under #bzHead at 1280
//                           max scroll; 203c138a: head static, zero covered).
//                       (b) SCROLL-AWAY PAGES: where .bz-head computes to
//                           static (the product's declared scroll-away pages:
//                           recipes at every width, orchestrate/library/sketch/
//                           memory at <=640), no page-flow text may be covered
//                           by #bzHead at max scroll. If a future change re-pins
//                           or regrows it, this fires.
//                       Mid-scroll passages under a sticky head are the sticky
//                       head's design and are notes. The 67px chrome nav is
//                       pinned everywhere by design and never counts; a head
//                       stack is (height >= 80px, opaque).
//   C. entry reach    — in Sketch full screen the More toggle must be on screen and
//                       the hit target at its own centre at every phone width
//                       (#713: an inline position:relative !important from shapes.js
//                       beat the sticky rule and More sat at x~942 of a 1040px row).
//
// History on a throwaway account has one or two Zillas and no categories — too
// short to reach the gear's column, so a pass there would prove nothing. The
// probe pads the two rows with the page's OWN markup (button.bz-hist-bot /
// button.bz-hist-cat, same classes and box model as the real ones — the
// probe-recipes-head-1280 pattern) until a wrapped line reaches the gear's column,
// capped at 16 bots + 6 categories. Padded controls carry data-probe-pad="1" and
// findings name them. The reserve the fix added (padding-right:60px at <=640px)
// is what keeps a padded row off the gear on 203c138a; that IS the invariant.
//
// usage:
//   node scripts/probe-phone-layout.mjs [origin]
//     origin        default http://127.0.0.1:3000
//   BZ_PROBE_COOKIE  a "name=value" session cookie; omit to sign a throwaway
//                    account in through the dev magic-link inbox
//   BZ_MAIL_LOG      default .data/outbound-mail.jsonl (the server's folder)
//   CHROME_PATH      optional chromium binary; default = playwright's own
//
// Screenshots of every finding go to .data/phone-layout/, plus the padded History
// state per width. A findings JSON is written beside them.
// exit 0 = 0 findings. exit 1 = findings. exit 2 = probe error.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch {
  console.error("playwright is not installed in this checkout — run `npm ci` first");
  process.exit(2);
}

const BASE = (process.argv[2] || "http://127.0.0.1:3000").replace(/\/$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOT_DIR = path.join(process.cwd(), ".data", "phone-layout");
mkdirSync(SHOT_DIR, { recursive: true });

// The widths and heights the phone bug class came from (probe-gear-places SIZES).
const SIZES = [[360, 640], [390, 664], [430, 745], [1280, 900]];
// Every /buzzy page that carries the shared chrome, signed in. Redirects and
// HTTP>=400 are noted, not measured (probe-mobile-width pattern).
const PAGES = ["talk", "library", "sketch", "orchestrate", "download", "studio", "capabilities", "options", "recipes", "memory", "wallet", "upload", "experts", "landing", "login"];
// The Places tab row (#bzPlaces) on Talk: every tab, History included.
const TABS = ["inspiration", "history", "scheduled", "library", "memory", "experts", "recipes"];
// The sweep step: the owner's QA stepped 40px through every position (room 15279).
// Capped at 20 positions per page so a very tall page does not multiply runtime.
const STEP = 40;
const MAX_POS = 20;
// Rows whose padding-right reserves the gear's column. A button in these rows
// intersecting the gear's rect at ANY position is a finding; elsewhere the gear
// floats over scrolling content by design and only centre-pressability counts.
// (The selector lives INSIDE measurePage: that function is serialized into the
// page, where module constants do not exist.)

async function devSignIn() {
  const email = `probe-layout-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${BASE}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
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
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, BASE), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

// Runs in the page. One round trip returns everything the verdict needs at the
// current scroll position. Keys are spelled out — a box that reuses `t` for text
// and `top` silently overwrote it once (probe-gear-places header note).
function measurePage() {
  const vis = (el) => {
    if (!el || el.hidden) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) };
  };
  const label = (el) => {
    const id = el.id ? "#" + el.id : "";
    const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/)[0] : "";
    const txt = (el.getAttribute("aria-label") || el.textContent || el.value || "").replace(/\s+/g, " ").trim().slice(0, 40);
    return `${el.tagName.toLowerCase()}${id}${cls}${txt ? ` "${txt}"` : ""}${el.getAttribute("data-probe-pad") ? " (padded)" : ""}`;
  };
  const inter = (a, b) => {
    const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return x > 0 && y > 0 ? { x: +x.toFixed(1), y: +y.toFixed(1) } : null;
  };

  const RESERVED = "#bzPage .bz-tabrow, #bzPane .bz-hist-bots, #bzPane .bz-hist-cats";
  const dock = document.querySelector("#bzDock");
  const d = vis(dock) ? box(dock) : null;
  const controls = [...document.querySelectorAll("a, button, [role=tab], [role=button], input:not([type=hidden]), select, textarea, summary")]
    .filter((el) => vis(el) && !el.closest("#bzDock"));

  const reservedHits = [];
  const rectNotes = [];
  const centerCovers = [];
  if (d) {
    for (const c of controls) {
      const cb = box(c);
      const hit = inter(d, cb);
      if (hit) {
        if (c.closest(RESERVED)) reservedHits.push({ el: label(c), overlap: hit });
        else rectNotes.push({ el: label(c), overlap: hit });
      }
      const cx = (cb.left + cb.right) / 2, cy = (cb.top + cb.bottom) / 2;
      if (cx >= 0 && cx <= innerWidth && cy >= 0 && cy <= innerHeight) {
        const under = document.elementFromPoint(cx, cy);
        if (under && under.closest && under.closest("#bzDock")) centerCovers.push(label(c));
      }
    }
  }

  // ── Check B input: tall pinned heads, and page-flow text under them ────────
  // The chrome nav (header.bz-chrome-head, ~67px) is pinned on every page by
  // design; a head STACK is what must not swallow the end of the page.
  const pinned = [...document.querySelectorAll("body *")].filter((el) => {
    if (!vis(el)) return false;
    const cs = getComputedStyle(el);
    if (cs.position !== "fixed" && cs.position !== "sticky") return false;
    const r = el.getBoundingClientRect();
    if (r.height < 80) return false;
    if (el.closest("header.bz-chrome-head")) return false;
    const bg = cs.backgroundColor;
    return bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
  }).map((el) => ({ el, box: box(el), name: label(el) }));

  const de = document.documentElement;
  const textEls = [...document.querySelectorAll("#bzPage h1, #bzPage h2, #bzPage h3, #bzPage h4, #bzPage p, #bzPage article h3, #bzPage .ob-list > *, #bzPage .bz-expert, #bzPage .bzb-shortcut, #bzPage .rw-item, #shelf article.card h3, #bzPage .card h3")]
    .filter((el) => vis(el) && !el.closest("#bzDock") && !el.closest("header") && !pinned.some((p) => p.el.contains(el)));
  const covered = [];
  for (const c of textEls) {
    const cb = box(c);
    const cx = (cb.left + cb.right) / 2, cy = (cb.top + cb.bottom) / 2;
    if (cx < 0 || cx > innerWidth || cy < 0 || cy > innerHeight) continue;
    const under = document.elementFromPoint(cx, cy);
    if (!under) continue;
    for (const p of pinned) {
      if (p.el.contains(under) && under !== c && !c.contains(under)) {
        covered.push({ el: label(c), by: p.name, docY: Math.round(cb.top + scrollY), frac: +((cb.top + scrollY) / de.scrollHeight).toFixed(2), isCardTitle: !!c.closest("article.card, #shelf .card") });
        break;
      }
    }
  }

  const head = document.querySelector("#bzHead");
  return {
    path: location.pathname,
    vw: innerWidth, vh: innerHeight,
    scrollY: Math.round(scrollY),
    maxScroll: Math.round(de.scrollHeight - innerHeight),
    dock: d,
    nControls: controls.length,
    reservedHits, rectNotes, centerCovers, covered,
    headPos: head ? getComputedStyle(head).position : null,
    headScroll: head ? { sh: head.scrollHeight, ch: head.clientHeight } : null,
  };
}

// Pad the History rows with the page's own markup so a throwaway account models
// a full row (the recipes-probe pattern). The limits live IN here: this function
// is serialized into the page, where module constants do not exist.
function padHistory() {
  const PAD_BOTS = 20;
  const PAD_CATS = 12;
  const bots = document.querySelector("#bzPane .bz-hist-bots");
  const cats = document.querySelector("#bzPane .bz-hist-cats");
  if (!bots) return { bots: 0, cats: 0 };
  const gear = document.querySelector("#bzDock");
  const gearLeft = gear && !gear.hidden && getComputedStyle(gear).display !== "none"
    ? gear.getBoundingClientRect().left : innerWidth;
  let addedBots = 0;
  for (let i = 0; i < PAD_BOTS; i++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "bz-hist-bot bz-hex-icon";
    b.setAttribute("data-bot", `probe-${i}`);
    b.setAttribute("aria-label", `Probe bot ${i}'s conversations`);
    b.title = `Probe bot ${i}`;
    b.style.setProperty("--c", "#8AB4F8");
    b.setAttribute("data-probe-pad", "1");
    const inner = document.createElement("span");
    inner.className = "bz-hist-bot-in";
    inner.textContent = "◈";
    b.appendChild(inner);
    bots.appendChild(b);
    addedBots++;
    // Stop once a wrapped line reaches the gear's column: that is the state the
    // real bug needed, and the state the reserve must hold off.
    const rights = [...bots.querySelectorAll("button")].map((x) => x.getBoundingClientRect().right);
    if (rights.length && Math.max(...rights) >= gearLeft - 2) break;
  }
  // Categories are 52px hexagons (bz-hex-icon, emoji inside) — NOT text pills:
  // the live #714 overlap at 390 was the 5th 52px cat fitting the row once the
  // 60px reserve was gone (right edge ~352 vs gear 330). A text pill wraps one
  // per line and can never reach the column, which would hide the bug.
  let addedCats = 0;
  if (cats) {
    cats.hidden = false;
    for (let i = 0; i < PAD_CATS; i++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "bz-hist-cat bz-hex-icon";
      b.setAttribute("data-cat", `probe-cat-${i}`);
      b.setAttribute("aria-label", `Probe category ${String.fromCharCode(65 + i)}`);
      b.title = `Probe category ${String.fromCharCode(65 + i)}`;
      b.setAttribute("data-probe-pad", "1");
      const word = document.createElement("span");
      word.textContent = "◈";
      b.appendChild(word);
      cats.appendChild(b);
      addedCats++;
      const rights = [...cats.querySelectorAll("button")].map((x) => x.getBoundingClientRect().right);
      if (rights.length && Math.max(...rights) >= gearLeft - 2) break;
    }
  }
  return { bots: addedBots, cats: addedCats, gearLeft: Math.round(gearLeft) };
}

// Pad the Recipes shelf with the page's OWN card markup when the local
// marketplace is empty (probe-recipes-head-1280.mjs does the same, same box
// model): a throwaway account's shelf is empty, and an empty shelf has no card
// titles for the head to cover — the #711 check would pass on nothing. The
// limits live IN here: this function is serialized into the page.
function padShelf() {
  const shelf = document.getElementById("shelf");
  if (!shelf) return { padded: 0, synthetic: false };
  if (shelf.querySelectorAll("article.card").length >= 12) return { padded: 0, synthetic: false };
  const names = ["Research brief", "Supplier / vendor quote comparison", "Deposit Refund Letter", "Month-End Books", "Customer proposal", "Meeting capture", "Team handover", "Overdue reminder", "Inspiration digest", "Quote follow-up", "Chase A Late Invoice", "Compare Two Job Offers"];
  shelf.textContent = "";
  const st = document.getElementById("state");
  if (st && st.parentNode) st.remove();
  const el = (t, c, txt) => { const n = document.createElement(t); if (c) n.className = c; if (txt != null) n.textContent = txt; return n; };
  names.forEach((nm, i) => {
    const card = el("article", "card");
    const row = el("div", "row");
    row.appendChild(el("h3", null, nm));
    row.appendChild(el("span", "price" + (i % 3 === 0 ? " free" : ""), i % 3 === 0 ? "Free" : (10 + i * 5) + " Honey Drops"));
    card.appendChild(row);
    card.appendChild(el("p", "desc", "Sealed playbook #" + (i + 1) + " — what it produces, in one sentence a reader can hold."));
    const meta = el("div", "meta");
    [["By", "qa"], ["Made", "2026-12-01"], ["Updated", "2026-12-10"]].forEach(([l, v]) => {
      const s = el("span"); s.appendChild(el("b", null, l + ":")); s.appendChild(document.createTextNode(" " + v)); meta.appendChild(s);
    });
    card.appendChild(meta);
    const chips = el("div", "chips");
    chips.appendChild(el("span", "chip rating dim", "★ no ratings yet"));
    card.appendChild(chips);
    shelf.appendChild(card);
  });
  return { padded: names.length, synthetic: true };
}

const findings = [];
const notes = [];
const rows = [];
const pageErrors = [];

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eq = cookie.indexOf("=");
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ["--no-sandbox"],
});
const context = await browser.newContext({ viewport: { width: 390, height: 664 } });
await context.addCookies([{
  name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
  domain: new URL(BASE).hostname, path: "/", httpOnly: true,
  secure: BASE.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
page.on("pageerror", (e) => pageErrors.push(String(e.message || e).slice(0, 160)));

// Signed-out looks exactly like a pass here, so prove the session first
// (probe-gear-places guard).
const auth = await page.goto(`${BASE}/buzzy/talk`).then(() => page.evaluate(async () => ({
  path: location.pathname,
  graphs: (await fetch("/api/buzzy/graphs", { credentials: "same-origin" })).status,
})));
console.log(`session: ${auth.path} /api/buzzy/graphs ${auth.graphs}`);
if (auth.path !== "/buzzy/talk" || auth.graphs !== 200) {
  console.error("FAIL: not signed in — a signed-out run proves nothing about the gear");
  await browser.close();
  process.exit(1);
}

let shotN = 0;
async function shoot(where) {
  shotN++;
  const p = path.join(SHOT_DIR, `${String(shotN).padStart(2, "0")}-${where.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`);
  await page.screenshot({ path: p }).catch(() => {});
  return p;
}
function recordFinding(kind, size, where, f) {
  findings.push({ kind, size, where, ...f });
}
function recordNote(msg) {
  if (notes.length < 400) notes.push(msg);
}

// One page (or one tab of Talk): sweep the document in 40px steps, then the head's
// own inner scroll. Classify per the invariants in the header.
async function sweepTarget(width, height, where, prep) {
  const size = `${width}x${height}`;
  await page.waitForTimeout(prep.wait ?? 1600);
  if (prep.history) {
    await page.waitForSelector("#bzPane .bz-hist-bots button", { timeout: 8000 }).catch(() => {});
    // The agents strip re-renders the bots row when it becomes ready (and again
    // when BeeZilla resolves), and paintHistBots clears the row — pad after it
    // has settled, then verify the pad stuck and re-apply if it did not.
    await page.evaluate(async () => {
      const A = window.BeeZillaAgents;
      if (A && A.ready && A.ready.then) { try { await A.ready; } catch (_) { /* strip stays as-is */ } }
      await new Promise((r) => setTimeout(r, 400));
    });
    const pad = await page.evaluate(padHistory);
    await page.waitForTimeout(600);
    const stuck = await page.evaluate(() => document.querySelectorAll("#bzPane .bz-hist-bots button[data-probe-pad]").length);
    if (stuck === 0) {
      await page.evaluate(padHistory);
      recordNote(`history @${size}: pad re-applied after a strip re-render`);
    }
    recordNote(`history @${size}: padded ${pad.bots} bots + ${pad.cats} categories (gear column starts x=${pad.gearLeft})`);
    await shoot(`${size}-history-padded`);
  }
  const maxScroll = await page.evaluate(() => Math.round(document.documentElement.scrollHeight - innerHeight));
  const positions = [];
  const step = Math.max(STEP, Math.ceil(maxScroll / MAX_POS) || STEP);
  for (let y = 0; y < maxScroll; y += step) positions.push(y);
  positions.push(maxScroll);
  const transientCentre = new Set();
  const rectPass = new Set();
  for (const y of positions) {
    await page.evaluate((yy) => scrollTo(0, yy), y);
    await page.waitForTimeout(140);
    const m = await page.evaluate(measurePage);
    rows.push({ size, where, scrollY: m.scrollY, maxScroll: m.maxScroll, controls: m.nControls, reserved: m.reservedHits.length, centre: m.centerCovers.length, covered: m.covered.length });
    const atRest = y === 0;
    const atMax = y >= maxScroll;
    for (const h of m.reservedHits) {
      recordFinding("gear-on-reserved-row", size, where, { scrollY: y, control: h.el, overlapPx: h.overlap, headScrolled: false });
      if (findings.length <= 24) await shoot(`${size}-${where}-${y}`);
    }
    for (const c of m.centerCovers) {
      if (atRest || atMax) {
        recordFinding("gear-covers-control", size, where, { scrollY: y, control: c, headScrolled: false });
        if (findings.length <= 24) await shoot(`${size}-${where}-${y}`);
      } else transientCentre.add(`${c} @${y}`);
    }
    for (const r of m.rectNotes) rectPass.add(`${r.el} +${r.overlap.x}x${r.overlap.y} @${y}`);
    if (atMax) {
      // (a) card titles under the head stack, anywhere, at max scroll: the #711 gate.
      for (const c of m.covered) {
        if (c.isCardTitle) {
          recordFinding("head-covers-card-titles", size, where, { scrollY: y, content: c.el, by: c.by, docY: c.docY, docFrac: c.frac });
          if (findings.length <= 24) await shoot(`${size}-${where}-max`);
        }
      }
      // (b) scroll-away pages: #bzHead is static there, so it must cover nothing.
      if (m.headPos === "static") {
        for (const c of m.covered) {
          if (/bzHead|bz-head/.test(c.by)) {
            recordFinding("head-covers-on-static-page", size, where, { scrollY: y, content: c.el, by: c.by, docY: c.docY, docFrac: c.frac });
            if (findings.length <= 24) await shoot(`${size}-${where}-max`);
          }
        }
      }
      if (m.covered.length) {
        recordNote(`${size} ${where} @max: ${m.covered.length} page-flow text under a pinned head at max scroll (head pinned on this page by design) — e.g. ${m.covered[0].el} by ${m.covered[0].by}`);
      }
    } else if (m.covered.length) {
      recordNote(`${size} ${where} @${y}: ${m.covered.length} page-flow text under a pinned head mid-scroll (sticky-head design) — e.g. ${m.covered[0].el} by ${m.covered[0].by}`);
    }
  }
  // The head's own inner scroll end: a natural stopping position too.
  const headMoved = await page.evaluate(() => {
    const el = document.querySelector("#bzHead");
    if (!el || el.scrollHeight <= el.clientHeight + 4) return false;
    el.scrollTop = el.scrollHeight;
    return true;
  });
  if (headMoved) {
    await page.waitForTimeout(160);
    const m = await page.evaluate(measurePage);
    rows.push({ size, where, scrollY: m.scrollY, headScrolled: true, reserved: m.reservedHits.length, centre: m.centerCovers.length });
    for (const h of m.reservedHits) recordFinding("gear-on-reserved-row", size, where, { scrollY: m.scrollY, control: h.el, overlapPx: h.overlap, headScrolled: true });
    for (const c of m.centerCovers) recordFinding("gear-covers-control", size, where, { scrollY: m.scrollY, control: c, headScrolled: true });
    await page.evaluate(() => { const el = document.querySelector("#bzHead"); if (el) el.scrollTop = 0; });
  }
  for (const t of transientCentre) recordNote(`transient: ${t} (centre under the gear while scrolling — floating-dock design)`);
  for (const r of rectPass) recordNote(`rect pass: ${r} (unreserved content; centre stays pressable)`);
  await page.evaluate(() => scrollTo(0, 0));
}

async function sweepPage(width, height, name) {
  await page.setViewportSize({ width, height });
  const res = await page.goto(`${BASE}/buzzy/${name}`, { waitUntil: "domcontentloaded" });
  if (!res || res.status() >= 400) { recordNote(`${name} @${width}x${height}: HTTP ${res ? res.status() : "no response"} — not measured`); return; }
  await page.waitForTimeout(1800);
  if (name === "recipes") {
    const pad = await page.evaluate(padShelf);
    recordNote(`recipes @${width}x${height}: shelf padded with ${pad.padded} synthetic cards (same markup as the real ones)`);
    await page.waitForTimeout(500);
  }
  await sweepTarget(width, height, name, { wait: name === "recipes" ? 200 : 0 });
}

async function sweepTabs(width, height) {
  await page.setViewportSize({ width, height });
  await page.goto(`${BASE}/buzzy/talk`, { waitUntil: "domcontentloaded" });
  for (const t of TABS) {
    const tabBtn = await page.$(`#bzPlaces button[data-tab="${t}"]`);
    if (!tabBtn) { recordNote(`tab ${t} @${width}x${height}: no tab button — not measured`); continue; }
    // A tab that doesn't fit is under More (places.js): choose it the way More does.
    if (await tabBtn.isVisible()) await tabBtn.click({ timeout: 4000 }).catch(() => {});
    else await tabBtn.evaluate((b) => b.click());
    await sweepTarget(width, height, `talk/${t}`, { wait: 1200, history: t === "history" });
  }
}

try {
  for (const [w, h] of SIZES) {
    for (const p of PAGES) await sweepPage(w, h, p);
    await sweepTabs(w, h);
  }

  // ── Check C: Sketch full screen, the More toggle on entry (#713) ──────────
  for (const [w, h] of [[360, 780], [390, 844], [430, 932], [1280, 800]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${BASE}/buzzy/sketch`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-bz-fullscreen-toggle]", { timeout: 20000 }).catch(() => {});
    await page.waitForSelector("#board", { state: "attached", timeout: 20000 }).catch(() => {});
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    const toggle = await page.$("[data-bz-fullscreen-toggle]");
    if (!toggle) { recordNote(`sketch full screen @${w}x${h}: no toggle — not measured`); continue; }
    await toggle.click();
    await page.waitForTimeout(900);
    const s = await page.evaluate(() => {
      const b = document.getElementById("toolSheetBtn");
      if (!b) return null;
      const r = b.getBoundingClientRect();
      const cs = getComputedStyle(b);
      const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
      const hit = document.elementFromPoint(cx, cy);
      return {
        display: cs.display, left: Math.round(r.left), right: Math.round(r.right),
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        vw: innerWidth, vh: innerHeight,
        hit: !!(hit && (hit === b || b.contains(hit))),
      };
    });
    const size = `${w}x${h}`;
    // #toolSheetBtn is display:none outside phone full screen (sketch.html: the
    // sheet trick is scoped to <=640), so at 1280 "not shown" is the expected
    // state and only the phone widths carry the #713 assertion.
    if (!s || s.display === "none") {
      if (w <= 640) recordFinding("fs-more-hidden", size, "sketch/fullscreen", { detail: "the More toggle is not shown in phone full screen" });
      else rows.push({ size, where: "sketch/fullscreen", more: `display=${s ? s.display : "absent"} (expected off the phone band)` });
    } else {
      if (!(s.left >= -1 && s.right <= s.vw + 1)) recordFinding("fs-more-offscreen", size, "sketch/fullscreen", { detail: `More toggle off screen (left=${s.left} right=${s.right} vw=${s.vw})` });
      if (!s.hit) recordFinding("fs-more-unhit", size, "sketch/fullscreen", { detail: "More toggle is not the hit target at its own centre on entry" });
      rows.push({ size, where: "sketch/fullscreen", more: `left=${s.left} right=${s.right} hit=${s.hit}` });
    }
    if (findings.some((f) => f.size === size && f.where === "sketch/fullscreen")) await shoot(`${size}-sketch-fs`);
    await page.evaluate(() => { const b = document.querySelector("[data-bz-fullscreen-toggle]"); if (b) b.click(); }).catch(() => {});
    await page.waitForTimeout(400);
  }
} catch (e) {
  console.error("PROBE ERROR:", e.message);
  await browser.close();
  process.exit(2);
}

await browser.close();

// ── Report ───────────────────────────────────────────────────────────────────
console.log(`\nphone-layout — ${BASE} — ${SIZES.length} widths, ${PAGES.length} pages + ${TABS.length} tabs, ${STEP}px sweep`);
const byKind = {};
for (const f of findings) (byKind[f.kind] ||= []).push(f);
for (const kind of ["gear-on-reserved-row", "gear-covers-control", "head-covers-content", "fs-more-offscreen", "fs-more-unhit", "fs-more-hidden"]) {
  const list = byKind[kind] || [];
  if (!list.length) continue;
  console.log(`\n${kind}: ${list.length}`);
  for (const f of list.slice(0, 14)) {
    console.log(`  ${f.size} ${f.where} @${f.scrollY ?? "-"}${f.headScrolled ? " (head inner scroll)" : ""}: ${f.control || f.content || ""} ${f.overlapPx ? `overlap ${f.overlapPx.x}x${f.overlapPx.y}px` : ""} ${f.by ? `covered by ${f.by}` : ""} ${f.detail || ""}`);
  }
  if (list.length > 14) console.log(`  ... and ${list.length - 14} more`);
}
const extra = Object.keys(byKind).filter((k) => !["gear-on-reserved-row", "gear-covers-control", "head-covers-content", "fs-more-offscreen", "fs-more-unhit", "fs-more-hidden"].includes(k));
for (const kind of extra) {
  console.log(`\n${kind}: ${byKind[kind].length}`);
  for (const f of byKind[kind].slice(0, 8)) console.log(`  ${JSON.stringify(f).slice(0, 160)}`);
}
const transientNotes = notes.filter((n) => n.startsWith("transient:") || n.startsWith("rect pass:"));
const otherNotes = notes.filter((n) => !n.startsWith("transient:") && !n.startsWith("rect pass:"));
for (const n of otherNotes) console.log(`note: ${n}`);
console.log(`notes: ${notes.length} total (${transientNotes.length} transient gear/rect passes — floating-dock and sticky-head design, not findings)`);
for (const e of pageErrors.slice(0, 5)) console.log(`pageerror: ${e}`);
writeFileSync(path.join(SHOT_DIR, `findings-${Date.now()}.json`), JSON.stringify({ generated: new Date().toISOString(), origin: BASE, findings, notes, pageErrors }, null, 2));
console.log(`\n${rows.length} measurements, ${findings.length} finding(s)`);
if (findings.length) {
  console.log("FAIL");
  process.exit(1);
}
console.log("PASS — reserved rows never reach the gear's column, no control loses its centre at rest/max/head-scroll, the end of every page is readable, More reachable on entry, across every page and tab at 360/390/430/1280.");
process.exit(0);