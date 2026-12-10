// CR-23 follow-up — the paper's confirm gate must have a box a person can click.
//
// Signed-in QA on 990c61c7 could not click "That's right": the fact list was
// written only into #paperBrief, which lives inside the brief strip, and
// updateChrome() hides that strip permanently (showBrief = false). Every button
// rendered into a display:none subtree.
//
// This probe loads the real talk.html, paints a paper through the page's own
// renderPaper(), and measures the confirm button: does it exist, does it have a
// box, is it inside the viewport/scrollable page, and does clicking it POST the
// confirm for the right line to /api/buzzy/papers/:id/lines.
//
// usage: node scripts/probe-paper-confirm.mjs
// exit 0 = PASS.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = normalize(join(import.meta.dirname, "..", "public"));

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const override = process.env.BZ_TALK_HTML && url.pathname.endsWith("/buzzy/talk.html") ? process.env.BZ_TALK_HTML : null;
  let file = override || join(ROOT, decodeURIComponent(url.pathname));
  if (!override && (!existsSync(file) || !extname(file))) file = join(ROOT, "buzzy", "talk.html");
  try {
    const body = readFileSync(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("no");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const PAPER = {
  id: "pp_probe00001",
  jobId: "job_probe",
  companyId: "co_probe01a1b2c3d4",
  filename: "invoice-0412.pdf",
  kind: "invoice",
  place: "the file invoice-0412.pdf",
  text: [
    "Northwind Ltd — 4 Harbour Road",
    "From: Northwind Ltd",
    "To: Beta LLC",
    "",
    "  Invoice 0412",
    "  Payment terms: Net 30",
    "  Total due: $2,400",
  ].join("\n"),
  question: "Is this the amount you expected?",
  gaps: ["No purchase order number on the page."],
  facts: [
    { id: "pf_aa1", key: "total", label: "Total due", value: "$2,400", status: "proposed", place: "the file invoice-0412.pdf, line 7", source: "From the paper" },
    { id: "pf_aa2", key: "terms", label: "Payment terms", value: "Net 30", status: "proposed", place: "the file invoice-0412.pdf, line 6", source: "From the paper" },
    { id: "pf_aa3", key: "from", label: "From", value: "Northwind Ltd", status: "confirmed", place: "the file invoice-0412.pdf, line 2", source: "You confirmed this" },
  ],
};

let failures = 0;
const check = (name, cond, detail = "") => {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1366, height: 800 } });
await context.addInitScript(() => { HTMLMediaElement.prototype.play = () => Promise.resolve(); });
const posts = [];
await context.route("**/api/**", async (route) => {
  const req = route.request();
  const path = new URL(req.url()).pathname;
  if (path === "/api/auth/get-session") {
    // Signed in, so the page's account gate does not send the tab to /buzzy/landing.
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ user: { id: "u_probe", email: "probe@test.local" }, session: { id: "s_probe" } }),
    });
  }
  if (req.method() === "POST") {
    posts.push({ url: req.url(), body: req.postData() });
    if (/\/lines$/.test(path)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ paper: { ...PAPER, facts: PAPER.facts.map((f) => (f.id === "pf_aa1" ? { ...f, status: "confirmed" } : f)) } }),
      });
    }
    // The Read path: the sheet comes back with the reply that goes above it, which
    // is what grows the page and pushes the panel down on the signed-in page.
    if (path === "/api/buzzy/papers") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          paper: PAPER,
          reply: "Read it. Invoice 0412 from Northwind Ltd, $2,400 due on Net 30. I have proposed the lines below — confirm each one that is right.",
        }),
      });
    }
    if (/\/sessions$/.test(path)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, session: { id: "s_probe", companyId: PAPER.companyId } }),
      });
    }
  }
  return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, paper: null, session: null }) });
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
// The page's signed-out branch sends the tab to /buzzy/landing. There is no server
// behind this harness, so abort that navigation instead of letting it destroy the
// context mid-measure — the paper render does not depend on it.
await context.route("**/buzzy/landing*", (route) => route.abort());
await page.goto(`${origin}/buzzy/talk.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => typeof window.renderPaper === "function", null, { timeout: 5000 }).catch(() => {});
const hasFn = await page.evaluate(() => typeof window.renderPaper);
check("the page's renderPaper is reachable", hasFn === "function", hasFn);

await page.evaluate((paper) => { window.renderPaper(paper); }, PAPER);
await page.waitForTimeout(150);

const seen = await page.evaluate(() => {
  const panel = document.getElementById("paperPanel");
  const btns = Array.from(panel.querySelectorAll('button[data-act="confirm"]'));
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), left: Math.round(r.left), visible: !!(el.offsetWidth || el.offsetHeight) && getComputedStyle(el).visibility !== "hidden" };
  };
  return {
    panelHidden: panel.classList.contains("hidden"),
    panelBox: box(panel),
    usesAsks: !!panel.querySelector(".paper-asks"),
    heading: (panel.querySelector(".paper-asks h3") || {}).textContent || "",
    confirmCount: btns.length,
    confirmLabels: btns.map((b) => b.textContent),
    firstConfirm: box(btns[0]),
    docText: (panel.querySelector(".paper-doc") || {}).textContent || "",
    briefHidden: (() => { const b = document.getElementById("paperBrief"); return !b || !(b.offsetWidth || b.offsetHeight); })(),
  };
});

check("the panel is open", seen.panelHidden === false);
check("the asks are painted on the panel", seen.usesAsks && seen.heading === "From the paper", JSON.stringify(seen));
check("proposed lines carry a confirm button (2 of 3)", seen.confirmCount === 2, JSON.stringify(seen.confirmLabels));
check("the first confirm button has a real box", !!seen.firstConfirm && seen.firstConfirm.w > 20 && seen.firstConfirm.h > 10, JSON.stringify(seen.firstConfirm));
check("the panel starts above the fold at 1366x800", !!seen.panelBox && seen.panelBox.top >= 0 && seen.panelBox.top < 800, JSON.stringify(seen.panelBox));
check("the document is the page as pasted (no BZMETA line)", seen.docText.startsWith("Northwind Ltd — 4 Harbour Road") && !seen.docText.includes("BZMETA"), seen.docText.slice(0, 60));
check("the hidden brief copy is not the only one", seen.briefHidden === true && seen.confirmCount > 0);

// Phone width: the same gate has to be reachable there too — measured before the
// click, because on a baseline page the click can navigate the page away.
await page.setViewportSize({ width: 390, height: 844 });
await page.evaluate((paper) => { window.renderPaper(paper); }, PAPER);
await page.waitForTimeout(120);
const phone = await page.evaluate(() => {
  const b = document.querySelector('#paperPanel button[data-act="confirm"]');
  const r = b ? b.getBoundingClientRect() : null;
  return {
    w: r ? Math.round(r.width) : 0,
    h: r ? Math.round(r.height) : 0,
    docScroll: document.documentElement.scrollHeight,
    inPage: !!r && r.top >= 0 && r.top < document.documentElement.scrollHeight,
  };
});
check("390px: the confirm button keeps a box and sits in the page", phone.w > 20 && phone.h > 10 && phone.inPage, JSON.stringify(phone));

await page.setViewportSize({ width: 1366, height: 800 });
let clicked = true;
try {
  await page.evaluate((paper) => {
    window.renderPaper(paper);
    document.querySelector('#paperPanel button[data-act="confirm"]').click();
  }, PAPER);
  await page.waitForTimeout(300);
} catch (e) {
  clicked = false;
  console.log(`      (click could not be evaluated: ${String(e).split("\n")[0]})`);
}
const posted = posts.find((p) => /\/api\/buzzy\/papers\/pp_probe00001\/lines$/.test(p.url));
check("clicking confirm posts the confirm for the right line",
  clicked && !!posted && posted.body === JSON.stringify({ lineId: "pf_aa1", action: "confirm" }),
  JSON.stringify(posted || posts));

// ---- #449: a conversation above the sheet must not hide the gate after Read -------
//
// Signed-in QA on e108e45 pressed Read at 1280x800 and got a letter with the panel at
// top 878.9 — below the fold, because the conversation chrome sits above it. This
// drives the real Read path (paste + #paperRead, POST /api/buzzy/papers mocked) on a
// page that already has a conversation in it, and measures the gate with no wheel or
// touch of any kind between the click and the measurement.
async function readWithConversationAbove(width, height, label) {
  const p = await context.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.setViewportSize({ width, height });
  await p.goto(`${origin}/buzzy/talk.html`, { waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => typeof window.renderPaper === "function", null, { timeout: 5000 }).catch(() => {});
  const before = await p.evaluate((paper) => {
    /* eslint-disable no-undef -- these are the page's own globals: this callback runs
       inside talk.html, where chatState and renderChatMessages are the real ones (a
       classic script's top-level `let`/`function`), not imports. */
    chatState.boundCompanyId = paper.companyId;
    chatState.messages = [];
    for (let i = 0; i < 6; i++) {
      chatState.messages.push({ role: "user", content: `turn ${i}: what we said before the paper, long enough to take a line or two of the column.` });
      chatState.messages.push({ role: "assistant", content: `reply ${i}: the answer from before the paper, long enough to take a line or two of the column.` });
    }
    renderChatMessages();
    /* eslint-enable no-undef */
    document.getElementById("paperPaste").value = "Invoice 0412 — Payment terms: Net 30 — Total due: $2,400";
    const panel = document.getElementById("paperPanel");
    return {
      scrollY: Math.round(window.scrollY),
      panelTop: Math.round(panel.getBoundingClientRect().top),
      panelHidden: panel.classList.contains("hidden"),
      view: window.innerHeight,
    };
  }, PAPER);
  check(`${label}: no sheet and no asks before Read`, before.panelHidden === true, JSON.stringify(before));
  // Press Read, then wait for the panel to carry the asks — no scrolling of our own.
  await p.evaluate(() => document.getElementById("paperRead").click());
  await p.waitForSelector("#paperPanel:not(.hidden) .paper-asks button[data-act='confirm']", { timeout: 5000 }).catch(() => {});
  const after = await p.evaluate(() => {
    const gate = document.querySelector("#paperPanel .paper-asks button[data-act='confirm']");
    const asks = document.querySelector("#paperPanel .paper-asks");
    const g = gate ? gate.getBoundingClientRect() : null;
    const a = asks ? asks.getBoundingClientRect() : null;
    return {
      scrollY: Math.round(window.scrollY),
      view: window.innerHeight,
      gate: g ? { top: Math.round(g.top), bottom: Math.round(g.bottom), w: Math.round(g.width), h: Math.round(g.height) } : null,
      asks: a ? { top: Math.round(a.top), bottom: Math.round(a.bottom) } : null,
      hasAsks: !!asks,
    };
  });
  check(`${label}: Read paints the asks`, after.hasAsks && !!after.gate, JSON.stringify(after));
  console.log(`      ${label}: panel hidden before Read=${before.panelHidden} · gate top ${after.gate ? after.gate.top : "none"} of view ${after.view} (bottom ${after.gate ? after.gate.bottom : "-"}) · scrollY ${before.scrollY}→${after.scrollY} · asks ${after.asks ? `${after.asks.top}..${after.asks.bottom}` : "-"}`);
  check(`${label}: the gate is fully in view with no scroll from the person`,
    !!after.gate && after.gate.top >= 0 && after.gate.bottom <= after.view,
    `before panelTop ${before.panelTop} / view ${before.view}; after ${JSON.stringify(after.gate)}`);
  check(`${label}: the page moved only to reveal it`,
    after.scrollY > before.scrollY,
    `before ${before.scrollY} after ${after.scrollY}`);
  // A re-render (what a line click does) must not move the page under the finger.
  const stable = await p.evaluate((paper) => {
    const y0 = Math.round(window.scrollY);
    window.renderPaper(paper);
    return { y0, y1: Math.round(window.scrollY) };
  }, PAPER);
  check(`${label}: a re-render leaves the page where it was`, stable.y0 === stable.y1, JSON.stringify(stable));
  await p.close();
}

await readWithConversationAbove(1280, 800, "1280x800");
await readWithConversationAbove(390, 844, "390x844");

check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
server.close();
console.log(failures === 0 ? "\nPASS — paper confirm gate is visible and clickable" : `\nFAIL — ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
