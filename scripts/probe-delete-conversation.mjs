// Deleting a conversation in History, in a real browser and by keyboard only: the bin turns the row
// into the question with the server's words, Esc and Keep put it back, a failure says so, and Delete
// takes the row and this browser's copies away. At 1280, 390 and 320 wide.
//
// Serves the real Talk page and its scripts from this checkout with a stubbed account (the way
// probe-bounding-box.mjs does), so no build, server or sign-in is needed.
//   node scripts/probe-delete-conversation.mjs
//   SHOTS=<folder>   keep a screenshot of the row and of the question at each size
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const file = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url));
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const origin = "http://127.0.0.1";
const TYPES = { css: "text/css", js: "text/javascript", mjs: "text/javascript", svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", woff2: "font/woff2" };
// nav.js goes before the last </body>, as pages.nitro.ts puts it (talk.html has one in a string too).
const talk = file("talk.html").toString("utf8");
const at = talk.lastIndexOf("</body>");
const servedTalk = talk.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>\n' + talk.slice(at);

let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  (" + (typeof detail === "string" ? detail : JSON.stringify(detail)) + ")"}`);
  if (!cond) failures++;
}

const ONE = "sess_probeone000000000001", TWO = "sess_probetwo000000000002";
const GOES = ["The conversation and its 12 messages", "Its Idea Board, with the board's earlier versions", "3 things BeeZilla remembered from it"];
const STAYS = ["2 files made or added in it, in your Library", "The project “A kitchen for the family house by the lake”, with its documents and what BeeZilla remembers for the work"];

async function open(browser, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  page.bzErrors = [];
  page.asked = [];
  page.failNext = false;
  page.on("pageerror", (e) => page.bzErrors.push(String((e && e.message) || e)));
  const row = (id, title, m) => ({ id, title, summary: "A plan for " + title.toLowerCase(), messageCount: m, updatedAt: new Date().toISOString(), pinned: false, category: "home", emoji: "🏠" });
  const sessions = [row(ONE, "Kitchen plan", 12), row(TWO, "Garden plan", 4)];
  const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/*", (route) => {
    const req = route.request(), url = req.url();
    if (!url.startsWith(origin + "/")) return route.abort();
    const path = url.slice(origin.length).split("?")[0];
    if (path === "/api/auth/get-session") return json(route, 200, { user: { id: "dc-user", email: "dc@buzzy.test", name: "DC" } });
    if (path === "/api/buzzy/sessions" && req.method() === "GET") return json(route, 200, { sessions, categories: [{ key: "home", label: "Home", emoji: "🏠" }] });
    const del = /^\/api\/buzzy\/conversations\/([^/]+)(\/deleting)?$/.exec(path);
    if (del) {
      page.asked.push(req.method() + " " + path + " " + (req.postData() || ""));
      if (del[2]) return json(route, 200, { ok: true, id: del[1], title: "Kitchen plan", goes: GOES, stays: STAYS });
      if (page.failNext) { page.failNext = false; return json(route, 500, { ok: false }); }
      return json(route, 200, { ok: true, deleted: del[1] });
    }
    if (path.startsWith("/api/")) return json(route, 404, { error: "no backend in this test" });
    if (path === "/buzzy/talk") return route.fulfill({ contentType: "text/html; charset=utf-8", body: servedTalk });
    const m = /^\/buzzy\/([\w./-]+\.(\w+))$/.exec(path);
    if (m && !m[1].includes("..") && TYPES[m[2]]) {
      try { return route.fulfill({ contentType: TYPES[m[2]], body: file(m[1]) }); } catch { /* not there */ }
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(origin + "/buzzy/talk", { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.bzBrowseSelect === "function");
  await page.evaluate(([one, two]) => {
    for (const k of ["bz.board." + one, "bz.board." + one + "~left", "bz.board.identity." + one, "bz.board." + two]) localStorage.setItem(k, "{}");
    window.bzBrowseSelect("history");
  }, [ONE, TWO]);
  await page.waitForSelector(`#bzPane [data-del="${ONE}"]`);
  return page;
}

const look = (page) => page.evaluate(() => {
  const box = (n) => { const r = n.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height), t: n.textContent.trim() || n.getAttribute("aria-label") }; };
  const q = document.querySelector("#bzPane .bz-del-ask"), on = document.activeElement;
  return {
    vw: document.documentElement.clientWidth,
    pan: document.documentElement.scrollWidth - innerWidth,
    question: q && { ...box(q), words: q.innerText, buttons: [...q.querySelectorAll("button")].map(box) },
    bins: [...document.querySelectorAll("#bzPane [data-del]")].map(box),
    note: (document.querySelector("#bzPane .bz-hist-note") || {}).textContent || "",
    focus: on ? ["data-del", "data-del-yes", "data-del-keep"].filter((a) => on.hasAttribute(a)).map((a) => a + "=" + on.getAttribute(a)).join() || on.className : "",
    kept: Object.keys(localStorage).filter((k) => k.startsWith("bz.board.sess_") || k.startsWith("bz.board.identity.sess_")).sort(),
  };
});
const inView = (m, b) => b.l >= 0 && b.r <= m.vw + 1;

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args: ["--no-sandbox"] });
try {
  for (const [w, h] of [[1280, 800], [390, 844], [320, 640]]) {
    const on = `[${w}]`;
    const page = await open(browser, w, h);
    const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/delete-${w}-${name}.png` }); };
    const ask = async () => { await page.focus(`#bzPane [data-del="${ONE}"]`); await page.keyboard.press("Enter"); await page.waitForSelector("#bzPane [data-del-yes]"); };

    const first = await look(page);
    check(`${on} every row has a bin at least 36px each way, named after the conversation`, first.bins.length === 2 && first.bins.every((b) => b.w >= 36 && b.h >= 36 && inView(first, b)) && first.bins[0].t === "Delete Kitchen plan", first.bins);
    await page.focus(`#bzPane [data-del="${ONE}"]`);
    await shot("row");

    await ask();
    await shot("question");
    const m = await look(page);
    check(`${on} Enter on it asks, with everything the server said`, !!m.question && [...GOES, ...STAYS, "Kitchen plan"].every((t) => m.question.words.includes(t)), m.question);
    check(`${on} the question and its two buttons fit, at least 36px high`, m.question && inView(m, m.question) && m.question.buttons.length === 2 && m.question.buttons.every((b) => b.h >= 36 && inView(m, b)), m.question);
    check(`${on} the page does not scroll sideways`, m.pan <= first.pan, { before: first.pan, after: m.pan });
    check(`${on} the focus is on Keep, not on Delete`, m.focus.startsWith("data-del-keep"), m.focus);

    await page.click("#bzPane .bz-pane-head h2");
    check(`${on} a press outside leaves the question open`, !!(await look(page)).question, "it closed");
    await page.focus("#bzPane [data-del-keep]");
    await page.keyboard.press("Escape");
    const kept = await look(page);
    check(`${on} Esc puts the row back, with the focus on its bin`, !kept.question && kept.bins.length === 2 && kept.focus === `data-del=${ONE}`, kept);
    await ask();
    await page.keyboard.press("Enter");
    const again = await look(page);
    check(`${on} Enter on Keep does the same, and nothing was sent but the question`, !again.question && again.focus === `data-del=${ONE}` && page.asked.every((a) => a.startsWith("GET ")), { focus: again.focus, asked: page.asked });

    await ask();
    page.failNext = true;
    await page.keyboard.press("Shift+Tab");
    check(`${on} Shift+Tab from Keep reaches Delete`, (await look(page)).focus.startsWith("data-del-yes"), "it did not");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#bzPane .bz-del-error");
    const failed = await look(page);
    await shot("failed");
    check(`${on} a failure is said in the question, which stays, with Delete ready to press again`, !!failed.question && failed.question.words.includes("try again") && failed.focus.startsWith("data-del-yes") && failed.kept.length === 4, failed);
    await page.keyboard.press("Enter");
    await page.waitForSelector("#bzPane .bz-hist-note");
    const done = await look(page);
    check(`${on} then it goes: the row leaves, and a line says which`, !done.question && done.bins.length === 1 && done.note === "Deleted: Kitchen plan" && done.focus === "bz-hist-note", done);
    check(`${on} the yes went with it`, page.asked.filter((a) => a === `DELETE /api/buzzy/conversations/${ONE} {"confirm":true}`).length === 2, page.asked);
    check(`${on} this browser's copies of it are gone, the other conversation's stay`, done.kept.join() === "bz.board." + TWO, done.kept);
    check(`${on} no page errors`, page.bzErrors.length === 0, page.bzErrors);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `\ndelete a conversation probe: ${failures} FAILED` : "\ndelete a conversation probe: all passed");
process.exit(failures ? 1 : 0);
