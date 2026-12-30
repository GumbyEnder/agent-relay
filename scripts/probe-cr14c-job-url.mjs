/**
 * CR-14c proof: the address names the job the page is in.
 *
 * #415 fixed which paper may paint; it left the address behind. Opening
 * /buzzy/talk?job=<id> read the job, painted the sheet, then replaceState'd to a
 * bare /buzzy/talk — so the sheet stood on screen beside an address that no
 * longer named it, and the next refresh was a blank landing with the job
 * unreachable by link (buzzygrok, signed-in QA of 8c5752b, 2026-11-25).
 *
 * Runs against the BUILT server (real Nitro output, PGlite fallback) signed in
 * with a real session from the app's own magic-link route and the dev mail log.
 * Every job and paper here is created through the app's own endpoints.
 *
 *   1. blank /buzzy/talk                     → no panel, address bare
 *   2. paste a letter                        → panel + ?job=<id> in the address
 *   3. fresh document load of that address   → the address KEEPS ?job= and the
 *                                              job's sheet paints
 *   4. reload                                → still ?job=, still the sheet
 *   5. a second page opens the same link     → same job, same sheet
 *   6. /buzzy/library?job=<id>               → the header-donor run does not
 *                                              rewrite another page's ?job=
 *   6b. from the Library to Talk in place    → the Talk that ran as its header
 *                                              keeps ?job=, and so does a reload
 *   6c. a job opened while the Library shows → the Library's address is left
 *                                              alone; back on Talk it is named
 *   7. opening the job from recent work      → the address gains ?job=
 *   8. back to recent                        → job, sheet and ?job= all gone
 *   9. New conversation                      → no ?job=, no sheet
 *
 * Usage: node scripts/probe-cr14c-job-url.mjs [origin]
 * Prints PASS/FAIL per check plus a JSON blob; exits 1 on any failure.
 */
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ORIGIN = process.argv[2] || process.env.ORIGIN || "http://127.0.0.1:8231";
const EMAIL = "cr14c-walk@example.test";
const ROOT = join(import.meta.dirname, "..");
// CR-30: the same journey is run at a desktop and a phone width (BZ_PROBE_WIDTH=390).
const WIDTH = Number(process.env.BZ_PROBE_WIDTH || 1280) || 1280;
const HEIGHT = WIDTH <= 480 ? 844 : 900;

let failures = 0;
const report = {};
function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── a real session: magic link issued by the app, read from the dev mail log ──
const linkRes = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
  method: "POST",
  headers: { "content-type": "application/json", Origin: ORIGIN },
  body: JSON.stringify({ email: EMAIL, callbackURL: "/buzzy/talk" }),
});
check("the app issued a sign-in link", linkRes.status === 200, `status ${linkRes.status}`);

let actionUrl = null;
for (let i = 0; i < 40 && !actionUrl; i++) {
  try {
    const lines = readFileSync(join(ROOT, ".data/outbound-mail.jsonl"), "utf8").trim().split("\n");
    for (const line of lines.reverse()) {
      const rec = JSON.parse(line || "{}");
      if (rec.to === EMAIL && rec.actionUrl) { actionUrl = rec.actionUrl; break; }
    }
  } catch (_) { /* the log is written a moment after the POST returns */ }
  if (!actionUrl) await sleep(250);
}
check("the dev mailbox holds its action link", Boolean(actionUrl), "no outbound-mail.jsonl line for the walk account");

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
await context.route("**/*", (r) => {
  const u = r.request().url();
  if (/fonts\.(googleapis|gstatic)\.com/.test(u)) return r.abort();
  return r.continue();
});

if (actionUrl) {
  const fixed = new URL(actionUrl);
  const here = new URL(ORIGIN);
  fixed.protocol = here.protocol; fixed.host = here.host;
  const verify = await context.request.get(fixed.toString(), { maxRedirects: 5 });
  check("the magic link set a session cookie", verify.status() < 500, `status ${verify.status()}`);
}

const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e && e.message)));

const state = () => page.evaluate(() => {
  const panel = document.getElementById("paperPanel");
  return {
    path: location.pathname + location.search,
    hasJob: new URLSearchParams(location.search).get("job"),
    panelHidden: !panel || panel.classList.contains("hidden"),
    panelText: panel ? panel.innerText.replace(/\s+/g, " ").slice(0, 160) : "",
  };
});
const settle = (ms = 6000) => page.waitForTimeout(ms);

// ── 1. blank landing ────────────────────────────────────────────────────
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await settle();
const signedIn = await page.evaluate(async () => (await fetch("/api/buzzy/jobs", { credentials: "same-origin" })).status);
check("the browser is really signed in (/api/buzzy/jobs 200)", signedIn === 200, `status ${signedIn}`);

// an account needs a company before a paper can belong to one
const companies = await page.evaluate(async () => {
  const r = await fetch("/api/buzzy/companies", { credentials: "same-origin" });
  return r.ok ? r.json() : null;
});
if (!companies || !(companies.companies || []).length) {
  await page.evaluate(async () => {
    await fetch("/api/buzzy/companies", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Proof Co" }),
    });
  });
  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
  await settle();
}
let s = await state();
report.blank = s;
check("blank landing stays on a bare /buzzy/talk", s.path === "/buzzy/talk", s.path);
check("blank landing shows no paper", s.panelHidden === true, JSON.stringify(s.panelText));

// ── 2. the door on the Talk bar opens the paper card (CR-30) ────────────
// No forced-open here. #paperDrop is closed on load and the only door is the bar's
// "Attach a paper"; this probe must fail, not help, when that control is missing —
// CI propping the card open by hand is how the missing door passed in the first place.
const doorBox = await page.evaluate(() => {
  const t = document.getElementById("paperToggle");
  if (!t) return null;
  const r = t.getBoundingClientRect();
  const cs = getComputedStyle(t);
  return { w: Math.round(r.width), h: Math.round(r.height), display: cs.display, visibility: cs.visibility };
});
check(`the Attach a paper control has a real box at ${WIDTH}px`,
  !!doorBox && doorBox.w > 0 && doorBox.h > 0 && doorBox.display !== "none" && doorBox.visibility !== "hidden",
  JSON.stringify(doorBox));

let door = { ok: false, why: "no #paperToggle on the page" };
if (doorBox) {
  door = await page.evaluate(() => {
    const t = document.getElementById("paperToggle");
    const zone = document.getElementById("paperDrop");
    if (!zone) return { ok: false, why: "no #paperDrop on the page" };
    const before = zone.classList.contains("hidden");
    t.click();
    return {
      ok: before && !zone.classList.contains("hidden") && t.getAttribute("aria-expanded") === "true",
      why: `before hidden=${before} after hidden=${zone.classList.contains("hidden")} aria-expanded=${t.getAttribute("aria-expanded")}`,
    };
  });
}
check("Attach a paper on the Talk bar opens the paper card", door.ok, door.why);

// ...and it is a real control, not a decoration: Enter opens it, Escape closes it and
// gives the keyboard back to the button.
let keyboardOk = false, keyboardWhy = "no #paperToggle to focus";
if (doorBox) {
  // Start from closed: the click test above left the card open, and Enter on an open
  // card would close it (which is correct behaviour, but not the thing under test).
  await page.evaluate(() => {
    const z = document.getElementById("paperDrop");
    if (z && !z.classList.contains("hidden")) document.getElementById("paperToggle").click();
  });
  await page.focus("#paperToggle");
  await page.keyboard.press("Enter");
  const openedByKey = await page.evaluate(() => !document.getElementById("paperDrop").classList.contains("hidden"));
  await page.keyboard.press("Escape");
  const closedByKey = await page.evaluate(() => {
    const z = document.getElementById("paperDrop");
    return z.classList.contains("hidden") && !!document.activeElement && document.activeElement.id === "paperToggle";
  });
  keyboardOk = openedByKey && closedByKey;
  keyboardWhy = `Enter opened=${openedByKey} Escape closed and returned focus=${closedByKey}`;
}
check("...and from the keyboard (Enter opens, Escape closes and returns focus)", keyboardOk, keyboardWhy);

if (doorBox) await page.click("#paperToggle");
const openForPaste = await page.evaluate(() => !document.getElementById("paperDrop").classList.contains("hidden"));
if (openForPaste) {
  await page.fill("#paperPaste", "Dear Landlord, the rent receipt for March is attached. Amount due $900 by the 5th.");
  await page.click("#paperRead");
}
await settle(9000);
s = await state();
report.pasted = s;
const JOB = s.hasJob;
check("pasting a letter paints its sheet", s.panelHidden === false,
  JSON.stringify(s) + (openForPaste ? "" : ` (the card never opened: ${door.why})`));
check("pasting a letter names the job in the address", /^job_/.test(JOB || ""), s.path);

// The sheet has to be what the person is looking at — an open board must not cover it —
// and the bar's new control must not make the page scroll sideways at a phone width.
const pastedView = await page.evaluate(() => {
  const p = document.getElementById("paperPanel");
  const r = p.getBoundingClientRect();
  return {
    top: Math.round(r.top), innerHeight: window.innerHeight,
    scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
    buttonBox: (() => { const t = document.getElementById("paperToggle"); if (!t) return null; const b = t.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), left: Math.round(b.left) }; })(),
  };
});
report.pastedView = pastedView;
check("the sheet's head is on screen after Read (below the pinned bar, not scrolled past)",
  s.panelHidden === false && pastedView.top >= 0 && pastedView.top < pastedView.innerHeight, JSON.stringify(pastedView));
check(`the page does not scroll sideways at ${WIDTH}px`, pastedView.scrollWidth === pastedView.innerWidth, JSON.stringify(pastedView));
await page.screenshot({ path: join(ROOT, `.data/cr14c-${WIDTH}-sheet.png`) });

// ── 2b. a read with the Idea Board open folds it, and the sheet is what shows ──
// The board covers the chat column, so a read started while it is open must fold it
// first (CR-30). Drive the card by DOM here: with the board up, #paperDrop sits in the
// column the board covers, and Playwright's hit-test would refuse the click for a reason
// that is the subject of the test, not a failure of it.
const openedBoard = await page.evaluate(() => {
  const b = document.getElementById("boardToggle");
  if (!b) return false;
  b.click();
  return true;
});
if (openedBoard) await settle(4000);
const boardOpen = await page.evaluate(() => document.documentElement.classList.contains("ob-open"));
if (boardOpen) {
  await page.evaluate(() => {
    const t = document.getElementById("paperToggle");
    if (t) t.click();
    const p = document.getElementById("paperPaste");
    if (p) p.value = "Second letter: total due $1200 by 20 June.";
    const r = document.getElementById("paperRead");
    if (r) r.click();
  });
  await settle(9000);
  const afterFold = await page.evaluate(() => {
    const p = document.getElementById("paperPanel");
    const b = p.getBoundingClientRect();
    return {
      boardOpen: document.documentElement.classList.contains("ob-open"),
      hidden: p.classList.contains("hidden"),
      top: Math.round(b.top), innerHeight: window.innerHeight,
    };
  });
  report.boardRead = afterFold;
  check("a read with the board open folds the board and leaves the sheet in view",
    afterFold.boardOpen === false && afterFold.hidden === false && afterFold.top >= 0 && afterFold.top < afterFold.innerHeight,
    JSON.stringify(afterFold));
} else {
  report.boardRead = "the board did not open on this page; not exercised";
}

// ── 3. a fresh document load of that address KEEPS ?job= ────────────────
await page.goto(`${ORIGIN}/buzzy/talk?job=${JOB}`, { waitUntil: "domcontentloaded" });
await settle(7000);
s = await state();
report.boot = s;
check("a ?job= load keeps ?job= in the address (CR-14b residual)", s.hasJob === JOB, s.path);
check("...and paints that job's sheet", s.panelHidden === false, JSON.stringify(s.panelText));

// ── 4. reload: still the same job, still the sheet ──────────────────────
await page.reload({ waitUntil: "domcontentloaded" });
await settle(7000);
s = await state();
report.reloaded = s;
check("a reload of that address is still the job (not a blank landing)", s.hasJob === JOB, s.path);
check("...and the sheet is still there", s.panelHidden === false, JSON.stringify(s.panelText));

// ── 5. the link, opened in a second page ────────────────────────────────
const other = await context.newPage();
await other.goto(`${ORIGIN}/buzzy/talk?job=${JOB}`, { waitUntil: "domcontentloaded" });
await other.waitForTimeout(7000);
const shared = await other.evaluate(() => {
  const panel = document.getElementById("paperPanel");
  return { path: location.pathname + location.search, panelHidden: !panel || panel.classList.contains("hidden") };
});
report.shared = shared;
check("a shared job link keeps ?job= for the next reader", new URLSearchParams(shared.path.split("?")[1] || "").get("job") === JOB, shared.path);
check("a shared job link paints the job's sheet", shared.panelHidden === false, JSON.stringify(shared));
await other.close();

// ── 6. the donor guard: another page's ?job= is not ours to rewrite ─────
await page.goto(`${ORIGIN}/buzzy/library?job=${JOB}`, { waitUntil: "domcontentloaded" });
await settle(6000);
const lib = await page.evaluate(() => location.pathname + location.search);
report.library = lib;
check("a header-donor run on the Library leaves its own ?job= alone", lib.includes(`job=${JOB}`), lib);

// ── 6b. the copy of Talk that ran as that header, shown as Talk ─────────
// Its scripts do not run again, so a guard decided as they ran (on the Library) stayed
// false for good: the job showed under a bare /buzzy/talk and a reload lost it.
await page.goto(`${ORIGIN}/buzzy/library`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.BeeZillaTalk && document.getElementById("bzHead"), null, { timeout: 30000 });
await page.evaluate((job) => window.BeeZillaShell.go("/buzzy/talk?job=" + job), JOB);
await settle(5000);
s = await state();
report.donorThenTalk = s;
check("Talk first borrowed as a header, then shown, names the job it opens", s.hasJob === JOB, s.path);
await page.reload({ waitUntil: "domcontentloaded" });
await settle(7000);
s = await state();
report.donorReload = s;
check("...so a reload is still that job and its sheet", s.hasJob === JOB && s.panelHidden === false, JSON.stringify(s));

// ── 6c. a Talk loaded first, while another page shows ───────────────────
// Loaded without a query: the shell keeps a Talk loaded as ?job=… under that address
// and builds a second one on the way back, a separate fault this step is not about.
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await settle(6000);
await page.evaluate(() => window.BeeZillaShell.go("/buzzy/library"));
await settle(4000);
await page.evaluate((job) => window.BeeZillaTalk.openJob(job), JOB);
await settle(2000);
const libAfter = await page.evaluate(() => location.pathname + location.search);
report.libraryAfterOpen = libAfter;
check("a job opened from the header leaves the Library's address alone", libAfter === "/buzzy/library", libAfter);
await page.evaluate(() => window.BeeZillaShell.go("/buzzy/talk"));
await settle(3000);
s = await state();
report.backOnTalk = s;
check("...and back on Talk the address names it", s.hasJob === JOB, s.path);

// ── 7. opening a job from recent work names it in the address ───────────
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await settle(6000);
let rows = await page.$$(".rw-item");
if (!rows.length) {
  const back = await page.$("#backToRecent:not(.hidden)");
  if (back) { await back.click(); await settle(2500); rows = await page.$$(".rw-item"); }
}
check("the recent-work list has a row to open", rows.length > 0, `${rows.length} rows`);
if (rows.length) {
  // The row is styled as a card whose click handler sits on the container; a DOM
  // click exercises that handler (Playwright's hit-test calls the container
  // invisible, which is a layout quirk of the row, not a dead control).
  await page.evaluate(() => document.querySelectorAll(".rw-item")[0].click());
  await settle(7000);
  s = await state();
  report.fromRecent = s;
  check("opening a job's conversation from recent work names the job in the address", /^job_/.test(s.hasJob || ""), s.path);
  check("...and its sheet comes back with it", s.panelHidden === false, JSON.stringify(s.panelText));
}

// ── 8. back to recent clears the job, the sheet and the param ───────────
const backBtn = await page.$("#backToRecent");
if (backBtn) {
  await page.evaluate(() => document.getElementById("backToRecent").click());
  await settle(3000);
  s = await state();
  report.backToRecent = s;
  check("back to recent clears ?job=", s.hasJob === null, s.path);
  check("back to recent clears the sheet", s.panelHidden === true, JSON.stringify(s.panelText));
  await page.reload({ waitUntil: "domcontentloaded" });
  await settle(6000);
  s = await state();
  report.afterBackReload = s;
  check("a reload after back-to-recent is a blank landing", s.hasJob === null && s.panelHidden === true, JSON.stringify(s));
}

// ── 9. New conversation ─────────────────────────────────────────────────
await page.goto(`${ORIGIN}/buzzy/talk?job=${JOB}`, { waitUntil: "domcontentloaded" });
await settle(7000);
await page.evaluate(() => document.getElementById("newChatBtn").click());
await settle(3500);
s = await state();
report.newChat = s;
check("New conversation clears ?job=", s.hasJob === null, s.path);
check("New conversation clears the sheet", s.panelHidden === true, JSON.stringify(s.panelText));

await page.screenshot({ path: join(ROOT, ".data/cr14c-newchat.png") });

check("no page errors", errors.length === 0, errors.join(" | "));

report.job = JOB;
report.failures = failures;
console.log("\nREPORT=" + JSON.stringify(report, null, 1));
await browser.close();
process.exit(failures ? 1 : 0);
