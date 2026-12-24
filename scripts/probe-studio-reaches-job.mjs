// Music studio opened on its own always reaches its ?job= address. It makes a track and
// moves to that address: through the shell (nav.js) when the shell is there, in place when
// it is not. It used to move only through the shell. nav.js is deferred, so a quick answer
// could get to the page first, which then stayed on "Creating a new track project…" for
// good (21 Dec 2026).
// The probe holds things back itself, so the order of events is the probe's, not the
// connection's:
//   1. The shell script arrives after the new track's answer.
//   2. The shell script never arrives.
//   3. The shell is up first: the hop stays inside this document (a live mic lives in it).
//   4. A link pressed while the track is being made is not overridden.
// 1–3 must end on the ?job= address, with that track read and one project made.
// usage: node scripts/probe-studio-reaches-job.mjs [origin]
//   BZ_PROBE_CDP, BZ_PROBE_COOKIE and BZ_MAIL_LOG as in probe-soft-nav.mjs.
//   BZ_PROBE_ENGINE=webkit|firefox runs another engine (the hang was first seen in WebKit),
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
  const email = `probe-studiojob-${Date.now().toString(36)}@test.local`;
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
  : await playwright[ENGINE].launch(ENGINE === "chromium" ? { args: ["--no-sandbox", "--mute-audio"] } : {});

// A fresh window that counts the projects the studio makes.
async function open() {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await context.addCookies([{
    name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
    domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
  }]);
  const page = await context.newPage();
  await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
  const made = { posts: 0 };
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/buzzy/jobs") made.posts++;
  });
  return { context, page, made };
}
const isShellScript = (url) => url.pathname === "/buzzy/nav.js";
// Generous: a busy machine must not turn a slow page into a failed one.
const WAIT = 60000;
// Set in the page by a timer once the new track's answer has arrived. The studio's own
// handler runs before any timer can, so a true flag means the studio has read the answer.
const flagAnswer = () => {
  const ask = window.fetch;
  window.fetch = (url, opts) => ask.call(window, url, opts).then((res) => {
    if (opts?.method === "POST" && url === "/api/buzzy/jobs") setTimeout(() => { window.__probeAnswered = true; }, 0);
    return res;
  });
};

// Where the studio ended up: its address, its status line, and whether the track was read
// (the three save buttons come on only then). The wait is for the status line, which only
// the page's own script writes: after a soft hop the new page is in the document, with its
// buttons still on, before that script has run.
async function state({ page, made }) {
  await page.waitForFunction(
    () => /[?&]job=job_music_/.test(location.search) && document.getElementById("savePlan")?.disabled === false &&
      /^No track yet/.test(document.getElementById("status")?.textContent || ""),
    null, { timeout: WAIT, polling: 200 },
  ).catch(() => {});
  const s = await page.evaluate(() => ({
    at: location.pathname + location.search,
    status: document.getElementById("status")?.textContent || "",
    canSave: document.getElementById("savePlan")?.disabled === false,
    shell: Boolean(window.BeeZillaShell),
    shellAt: window.BeeZillaShell?.currentKey || "",
    header: Boolean(document.getElementById("bzHead")),
    sameDocument: window.__probeSameDocument === true,
  }));
  return { ...s, projectsMade: made.posts };
}
const reached = (s) => /^\/buzzy\/studio\?job=job_music_/.test(s.at) && s.canSave &&
  /^No track yet/.test(s.status) && s.projectsMade === 1;

const results = [];
async function scenario(name, run) {
  let out;
  try { out = await run(); } catch (e) { out = { ok: false, threw: String(e).split("\n")[0] }; }
  results.push(out.ok);
  console.log(`${out.ok ? "  ok  " : "  FAIL"} ${name}${out.ok ? "" : "  " + JSON.stringify(out)}`);
}

await scenario("1 the shell script arrives after the new track's answer", async () => {
  const w = await open();
  let release, held = new Promise((r) => (release = r)), first = true;
  await w.page.route(isShellScript, async (route) => {
    if (first) { first = false; await held; }
    await route.continue().catch(() => {}); // gone already if the studio left this document
  });
  await w.page.addInitScript(flagAnswer);
  // "commit": a deferred script still on its way holds the load events back.
  await w.page.goto(`${ORIGIN}/buzzy/studio`, { waitUntil: "commit", timeout: WAIT });
  // Either the studio has read the answer with no shell, or it has already left for ?job=.
  await w.page.waitForFunction(() => window.__probeAnswered || location.search.includes("job="),
    null, { timeout: WAIT, polling: 200 });
  release();
  await w.page.waitForSelector("#bzHead", { state: "attached", timeout: WAIT }).catch(() => {});
  const s = await state(w);
  await w.context.close();
  // The shell that arrives late must know this page by the address it took.
  return { ok: reached(s) && s.shell && s.shellAt === s.at && s.header, ...s };
});

await scenario("2 the shell script never arrives", async () => {
  const w = await open();
  await w.page.route(isShellScript, (route) => route.abort());
  await w.page.goto(`${ORIGIN}/buzzy/studio`, { waitUntil: "commit", timeout: WAIT });
  const s = await state(w);
  await w.context.close();
  return { ok: reached(s) && !s.shell, ...s };
});

await scenario("3 the shell is up first: the hop stays inside this document", async () => {
  const w = await open();
  await w.page.route((url) => url.pathname === "/api/buzzy/jobs", async (route) => {
    if (route.request().method() === "POST") {
      await w.page.waitForFunction(() => window.BeeZillaShell, null, { timeout: WAIT, polling: 200 });
      await w.page.evaluate(() => { window.__probeSameDocument = true; });
    }
    await route.continue();
  });
  await w.page.goto(`${ORIGIN}/buzzy/studio`, { waitUntil: "load", timeout: WAIT });
  const s = await state(w);
  await w.context.close();
  return { ok: reached(s) && s.shell && s.sameDocument, ...s };
});

await scenario("4 a link pressed while the new track is being made still wins", async () => {
  const w = await open();
  await w.page.route(isShellScript, (route) => route.abort()); // no shell: links are ordinary links
  let answer, arrive;
  const postHeld = new Promise((r) => (answer = r));
  const libraryHeld = new Promise((r) => (arrive = r));
  await w.page.route((url) => url.pathname === "/api/buzzy/jobs", async (route) => {
    if (route.request().method() === "POST") await postHeld;
    await route.continue().catch(() => {});
  });
  await w.page.route((url) => url.pathname === "/buzzy/library", async (route) => {
    await libraryHeld; // the pressed link has not arrived when the track's answer does
    await route.continue().catch(() => {});
  });
  // Watched from outside: Chromium answers no question put to a page while its link is on the way.
  const newTrack = (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/buzzy/jobs";
  const settled = new Promise((r) => {
    w.page.on("requestfinished", (req) => { if (newTrack(req)) r("answered"); });
    w.page.on("requestfailed", (req) => { if (newTrack(req)) r("cancelled by the press"); }); // Safari, Firefox
  });
  await w.page.goto(`${ORIGIN}/buzzy/studio`, { waitUntil: "commit", timeout: WAIT });
  await w.page.waitForSelector('#bzNav a[href="/buzzy/library"]', { state: "attached", timeout: WAIT });
  const asked = w.page.waitForRequest((r) => new URL(r.url()).pathname === "/buzzy/library", { timeout: WAIT });
  await w.page.locator('#bzNav a[href="/buzzy/library"]').evaluate((a) => a.click());
  await asked;
  answer();
  // A request whose page is left may report neither, so the wait has an end.
  const newTrackEnded = await Promise.race([settled, sleep(10000).then(() => "not reported")]);
  await sleep(3000); // anything the studio does about the answer has begun
  arrive();
  await w.page.waitForURL(/\/buzzy\/library$/, { timeout: 15000 }).catch(() => {});
  await sleep(1000);
  const end = new URL(w.page.url());
  const at = end.pathname + end.search;
  await w.context.close();
  return { ok: at === "/buzzy/library", at, newTrackEnded };
});

if (!process.env.BZ_PROBE_CDP) await browser.close();
const pass = results.length === 4 && results.every(Boolean);
console.log(`VERDICT: ${pass ? "PASS" : "FAIL"} (${results.filter(Boolean).length}/${results.length}, ${ENGINE}, ${ORIGIN})`);
process.exit(pass ? 0 : 1);
