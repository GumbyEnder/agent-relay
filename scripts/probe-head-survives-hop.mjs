// The website's header survives a page that changes its address while the header is on its
// way. Music studio opened on its own lost it (21 Dec 2026): no Talk box, no search, no
// row of places, and "null is not an object (… 'chatSend' …)". The studio hops to its own
// ?job= address as it opens, and that hop took the header's placeholder away with the page
// it left, so the header arrived inside a page that was gone.
// The probe holds Talk's answer (the header), or one of Talk's scripts, until the hop has
// happened, so the order of events is the probe's, not the connection's:
//   1. Music studio opened on its own, hopping to its ?job= address.
//   2. The same load with Talk's answer not held.
//   3. A link pressed on another page while its header is on the way.
//   4. Talk pressed while the header is on the way: one Talk, asked for once.
//   5. A Talk ?job= address opened in that same wait: the job still reaches Talk.
//   6. The header never comes while Talk waits for it: Talk loads by itself.
//   7. A Talk ?job= address once the header is in but Talk's scripts are still loading.
// usage: node scripts/probe-head-survives-hop.mjs [origin]
//   BZ_PROBE_CDP, BZ_PROBE_COOKIE and BZ_MAIL_LOG as in probe-soft-nav.mjs.
//   BZ_PROBE_ENGINE=webkit|firefox runs another engine (the loss was first seen in WebKit),
//   BZ_PROBE_PLAYWRIGHT=<path> takes a Playwright whose installed engines match this machine.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const playwright = require(process.env.BZ_PROBE_PLAYWRIGHT || "playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const ENGINE = process.env.BZ_PROBE_ENGINE || "chromium";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function devSignIn() {
  const email = `probe-headhop-${Date.now().toString(36)}@test.local`;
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
    await sleep(500);
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eq = cookie.indexOf("=");
const browser = process.env.BZ_PROBE_CDP
  ? await playwright.chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
  : await playwright[ENGINE].launch(ENGINE === "chromium" ? { args: ["--no-sandbox"] } : {});

// A fresh window. `hold` keeps Talk's answer until release(); `failHeader` also drops the
// first one asked for. `talkAsked` resolves when the header is first asked for.
// `holdScript` keeps one of Talk's scripts instead (or as well) until release().
async function open({ hold = true, failHeader = false, holdScript = "" } = {}) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await context.addCookies([{
    name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
    domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
  }]);
  const page = await context.newPage();
  await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
  const errors = [];
  // WebKit reports "ResizeObserver loop completed…" as a page error. It breaks nothing, and
  // Memory raises it on any hop there, with or without this fix.
  page.on("pageerror", (e) => { if (!/ResizeObserver loop/.test(String(e))) errors.push(String(e).slice(0, 200)); });
  let release, asked;
  const held = new Promise((r) => (release = r));
  const talkAsked = new Promise((r) => (asked = r));
  const talk = { requests: 0 };
  await page.route((url) => url.pathname === "/buzzy/talk", async (route) => {
    const first = ++talk.requests === 1;
    asked();
    if (hold) await held;
    await (failHeader && first ? route.abort() : route.continue()).catch(() => {});
  });
  if (holdScript) {
    await page.route((url) => url.pathname === holdScript, async (route) => {
      talk.scriptHeld = true;
      await held;
      await route.continue().catch(() => {});
    });
  }
  return { context, page, errors, release, talkAsked, talk };
}
const shellAt = async (page, re) => {
  try {
    await page.waitForFunction(
      (source) => window.BeeZillaShell && new RegExp(source).test(window.BeeZillaShell.currentKey) && !window.BeeZillaShell.busy,
      re.source, { timeout: 20000 },
    );
  } catch {
    const at = await page.evaluate(() => ({ key: window.BeeZillaShell?.currentKey, busy: window.BeeZillaShell?.busy, head: Boolean(document.getElementById("bzHead")), waiting: Boolean(document.getElementById("bzHeadSoon")) }));
    throw new Error(`the shell never settled on ${re}: ${JSON.stringify(at)}`);
  }
};
const placeholderHolds = (page) => page.evaluate(() => document.getElementById("bzHeadSoon")?.parentElement === document.body);
// A nav link, pressed on the element itself: the row is still settling while the header is
// on its way, and a click by position can land between two links.
const press = (page, href) => page.locator(`#bzNav a[href="${href}"]`).evaluate((a) => a.click());
async function makeJob({ context }) {
  const id = `job_probe_headhop_${Date.now().toString(36)}`;
  const made = await context.request.post(`${ORIGIN}/api/buzzy/jobs`, {
    headers: { origin: ORIGIN }, data: { id, title: "Probe job", status: "In progress", data: {} },
  });
  if (!made.ok()) throw new Error(`could not make the job ${made.status()}`);
  return id;
}
// Did Talk take the job: its ?job= in the address and its back-to-recent button up.
const jobOpened = (page) => page.evaluate(() => ({
  asked: new URLSearchParams(location.search).get("job"),
  back: !document.getElementById("backToRecent")?.classList.contains("hidden"),
}));

// Wait for the header and Talk's scripts, then say what is on screen.
async function state({ page, errors, talk }) {
  await page.waitForFunction(
    () => document.querySelector("#bzHead") && document.querySelector(".bz-totop") && !window.BeeZillaShell.busy,
    null, { timeout: 15000 },
  ).catch(() => {});
  await page.waitForTimeout(1000);
  const s = await page.evaluate(() => ({
    at: window.BeeZillaShell.currentKey,
    heads: document.querySelectorAll("#bzHead").length,
    talkBar: document.querySelectorAll("#talkBar").length,
    search: Boolean(document.querySelector("#bzHead .bz-search")),
    places: document.querySelectorAll("#bzPlaces a[data-place]").length,
    hasHead: document.documentElement.classList.contains("bz-has-head"),
    placeholder: Boolean(document.getElementById("bzHeadSoon")),
    // Talk's scripts hang one of each on <body> every time they run: two means two Talks.
    ran: [document.querySelectorAll(".bz-totop").length, document.querySelectorAll(".bz-dropstrip").length],
  }));
  return { ...s, talkRequests: talk.requests, errors };
}
const whole = (s) => s.heads === 1 && s.talkBar === 1 && s.search && s.places > 0 && s.hasHead &&
  !s.placeholder && s.ran[0] === 1 && s.ran[1] === 1 && s.errors.length === 0;

const results = [];
async function scenario(name, run) {
  let out;
  try { out = await run(); } catch (e) { out = { ok: false, threw: String(e).split("\n")[0] }; }
  results.push(out.ok);
  console.log(`${out.ok ? "  ok  " : "  FAIL"} ${name}${out.ok ? "" : "  " + JSON.stringify(out)}`);
}

await scenario("1 Music studio keeps the header while it hops to its ?job= address", async () => {
  const w = await open();
  // The studio's new track answers once the header has been asked for, not before.
  await w.page.route("**/api/buzzy/jobs", async (r) => {
    if (r.request().method() === "POST") await w.talkAsked;
    await r.continue();
  });
  await w.page.goto(`${ORIGIN}/buzzy/studio`, { waitUntil: "load" });
  await shellAt(w.page, /^\/buzzy\/studio\?job=/);
  const holds = await placeholderHolds(w.page);
  w.release();
  const s = await state(w);
  await w.context.close();
  return { ok: whole(s) && holds, holds, ...s };
});

await scenario("2 Music studio with Talk's answer not held", async () => {
  const w = await open({ hold: false });
  // The studio's new track answers once the shell script has run, so this load hops
  // through the shell. With no shell yet the studio loads its ?job= address in full:
  // that order is probe-studio-reaches-job.mjs's.
  await w.page.route("**/api/buzzy/jobs", async (r) => {
    if (r.request().method() === "POST") await w.page.waitForFunction(() => window.BeeZillaShell);
    await r.continue();
  });
  await w.page.goto(`${ORIGIN}/buzzy/studio`, { waitUntil: "load" });
  await shellAt(w.page, /^\/buzzy\/studio\?job=/);
  const s = await state(w);
  await w.context.close();
  return { ok: whole(s), ...s };
});

await scenario("3 a link pressed while the header is on its way", async () => {
  const w = await open();
  await w.page.goto(`${ORIGIN}/buzzy/library`, { waitUntil: "load" });
  await w.talkAsked;
  await press(w.page, "/buzzy/memory");
  await shellAt(w.page, /^\/buzzy\/memory$/);
  const holds = await placeholderHolds(w.page);
  w.release();
  const s = await state(w);
  await w.context.close();
  return { ok: whole(s) && holds && s.at === "/buzzy/memory", holds, ...s };
});

await scenario("4 Talk pressed while the header is on its way: one Talk", async () => {
  const w = await open();
  await w.page.goto(`${ORIGIN}/buzzy/library`, { waitUntil: "load" });
  await w.talkAsked;
  await press(w.page, "/buzzy/talk");
  await w.page.waitForTimeout(500); // long enough for a second ask of Talk, if there were one
  w.release();
  await shellAt(w.page, /^\/buzzy\/talk$/);
  const s = await state(w);
  await w.context.close();
  return { ok: whole(s) && s.talkRequests === 1 && s.at === "/buzzy/talk", ...s };
});

await scenario("5 a Talk ?job= address in that wait still opens the job", async () => {
  const w = await open();
  const job = await makeJob(w);
  await w.page.goto(`${ORIGIN}/buzzy/library`, { waitUntil: "load" });
  await w.talkAsked;
  await w.page.evaluate((j) => { window.BeeZillaShell.go(`/buzzy/talk?job=${j}`); }, job);
  await w.page.waitForTimeout(500);
  w.release();
  await shellAt(w.page, /^\/buzzy\/talk($|\?)/);
  const s = await state(w);
  const opened = await jobOpened(w.page);
  await w.context.close();
  return { ok: whole(s) && s.talkRequests === 1 && opened.asked === job && opened.back, ...opened, ...s };
});

await scenario("6 the header never comes while Talk waits: Talk loads by itself", async () => {
  const w = await open({ failHeader: true });
  await w.page.goto(`${ORIGIN}/buzzy/library`, { waitUntil: "load" });
  await w.talkAsked;
  await press(w.page, "/buzzy/talk");
  await w.page.waitForTimeout(500);
  w.release();
  await shellAt(w.page, /^\/buzzy\/talk$/);
  const s = await state(w);
  await w.context.close();
  return { ok: whole(s) && s.talkRequests === 2, ...s };
});

await scenario("7 a Talk ?job= address while Talk's scripts are still loading opens the job", async () => {
  const w = await open({ hold: false, holdScript: "/buzzy/money-check.js" }); // Talk's own, before the rest
  const job = await makeJob(w);
  // Not "load": a script still on its way can hold that event back (Chromium does).
  await w.page.goto(`${ORIGIN}/buzzy/library`, { waitUntil: "domcontentloaded" });
  await w.page.waitForSelector("#bzHead", { state: "attached", timeout: 20000 });
  await w.page.evaluate((j) => { window.BeeZillaShell.go(`/buzzy/talk?job=${j}`); }, job);
  await w.page.waitForTimeout(500);
  w.release();
  await shellAt(w.page, /^\/buzzy\/talk($|\?)/);
  const s = await state(w);
  const opened = await jobOpened(w.page);
  await w.context.close();
  // Talk must really have asked for that script, or nothing was held and nothing was tried.
  const scriptHeld = Boolean(w.talk.scriptHeld);
  return { ok: scriptHeld && whole(s) && s.talkRequests === 1 && opened.asked === job && opened.back, scriptHeld, ...opened, ...s };
});

if (!process.env.BZ_PROBE_CDP) await browser.close();
const pass = results.length === 7 && results.every(Boolean);
console.log(`VERDICT: ${pass ? "PASS" : "FAIL"} (${results.filter(Boolean).length}/${results.length}, ${ENGINE}, ${ORIGIN})`);
process.exit(pass ? 0 : 1);
