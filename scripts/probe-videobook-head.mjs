// QA bug F (buzzygrok, room 17135): the Talk composer, See board, Inspiration search
// and tab strip rendered ABOVE the video book list at 360/390/430, and the list —
// the page — was unreachable without scrolling past a pinned stack. Fix: the
// bz-on-video-book class (nav.js) unpins .bz-head at every width, the same call the
// recipes shelf took in 15239. This probe is the F gate, run at the QA widths plus
// desktop: sign in on a local production build, open /buzzy/video-book, and assert
//   1. <html> carries bz-on-video-book,
//   2. #bzHead's computed position is static at every width,
//   3. at max scroll nothing of the page's main content sits under the head.
// Usage: NODE_ENV=production node scripts/probe-videobook-head.mjs
import { execFileSync } from "node:child_process";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const EXE = execFileSync("bash", ["-c", "find /home/gumbyender/.cache/ms-playwright* -name chrome -type f 2>/dev/null | sort | tail -1"]).toString().trim();
const WIDTHS = [360, 390, 430, 1280];
const base = process.env.BASE_URL || "";
let server, port = Number(base.match(/:(\d+)/)?.[1] || 0);
if (!server) for (let i = 0; i < 30 && !port; i++) { try { port = await new Promise((res, rej) => { const s = createServer(); s.on("error", rej); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); }); } catch { await delay(200); } }
if (!port) throw new Error("no local port could be reserved");
const root = mkdtempSync(join(tmpdir(), "probe-vb-head-"));
if (!server) server = spawn("node", [".output/server/index.mjs"], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", NODE_ENV: "production", AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: root, BZ_DEV_AUTH: "1", DATA_DIR: root, BETTER_AUTH_URL: `http://127.0.0.1:${port}`, BETTER_AUTH_TRUSTED_ORIGINS: `http://127.0.0.1:${port}`, BZ_CONSUMER_HOSTS: "127.0.0.1", ...(process.env.DATABASE_URL ? { DB_PROVIDER: "postgres", DIRECT_URL: process.env.DIRECT_URL || "", DATABASE_URL: process.env.DATABASE_URL } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
const url = base || `http://127.0.0.1:${port}`;
const logs = [];
if (server) { server.stdout.on("data", (d) => { const s = String(d); if (/error|EADDRINUSE/i.test(s) && !/email error/i.test(s)) logs.push(s.trim()); }); server.stderr.on("data", (d) => logs.push(String(d).trim())); }
let browser;
const out = { url, widths: {}, ok: false, failures: [] };
try {
  if (!base) { for (let i = 0; i < 150; i++) { try { const r = await fetch(url + "/buzzy/video-book", { redirect: "manual" }); if (r.status < 500) break; } catch { /* not serving yet */ } await delay(200); } }
  browser = await chromium.launch({ executablePath: EXE, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const ctx = await browser.newContext({ viewport: { width: WIDTHS[0], height: 780 }, locale: "en-US" });
  const page = await ctx.newPage();
  // Dev sign-in: magic-link request, read the link from the dev mail log, verify it
  // out-of-band, inject the session cookie. Same pattern as probe-agent-talk.mjs.
  const MAIL_LOG = join(root, "outbound-mail.jsonl");
  async function devSignIn() {
    const email = `probe-vb-head-${Date.now().toString(36)}@test.local`;
    const res = await fetch(url + "/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json", origin: url },
      body: JSON.stringify({ email, callbackURL: "/buzzy/video-book" }),
    });
    if (!res.ok) { logs.push(`magic-link request failed ${res.status}`); return null; }
    for (let i = 0; i < 40; i++) {
      try {
        const { readFileSync, existsSync } = await import("node:fs");
        if (existsSync(MAIL_LOG)) {
          for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
            let mail; try { mail = JSON.parse(line); } catch { continue; }
            if (mail.to !== email) continue;
            const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
            if (!link) continue;
            const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, url), { redirect: "manual" });
            const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
            if (cookie) { const eq = cookie.indexOf("="); return { name: cookie.slice(0, eq), value: cookie.slice(eq + 1) }; }
          }
        }
      } catch { /* the mail log isn't written yet */ }
      await delay(250);
    }
    return null;
  }
  let signedIn = false;
  if (!base) {
    const cookie = await devSignIn();
    if (cookie) {
      await ctx.addCookies([{ name: cookie.name, value: cookie.value, domain: "127.0.0.1", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
      signedIn = true;
    } else logs.push("dev sign-in failed: no magic-link cookie");
  }
  await page.goto(url + "/buzzy/video-book", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  if (/sign in/i.test(await page.locator("body").innerText()) && !signedIn) {
    out.failures.push("not signed in and no cookie — probe cannot see the page");
  }

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 780 });
    // QA bug F steps name both URLs: the list and a book by id. The head geometry
    // is the same shell on both; the ?id= leg proves the class survives a book
    // route too (a missing id renders the page shell with its own empty state).
    for (const href of ["/buzzy/video-book", "/buzzy/video-book?id=vb_vv9G86MdGlo8C4"]) {
      await page.goto(url + href, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1500);
      const m = await page.evaluate(() => {
        const head = document.getElementById("bzHead") || document.querySelector(".bz-head");
        const hs = head ? getComputedStyle(head) : null;
        // main content = the page body nav.js mounts into; find its first visible block
        window.scrollTo(0, document.documentElement.scrollHeight);
        const pageEl = document.getElementById("bzPage");
        let cover = null, firstBlock = null;
        if (pageEl) {
          const blocks = Array.from(pageEl.querySelectorAll("h1, h2, h3, p, button, a, li, div"));
          for (const b of blocks) { const r = b.getBoundingClientRect(); if (r.width > 8 && r.height > 8 && r.bottom > 0 && r.top < innerHeight) { firstBlock = b; break; } }
          if (firstBlock) { const r = firstBlock.getBoundingClientRect(); const el = document.elementFromPoint(Math.max(2, Math.min(innerWidth - 3, r.left + r.width / 2)), Math.max(2, Math.min(innerHeight - 3, r.top + Math.min(r.height / 2, 24)))); if (el && head && (el === head || head.contains(el))) cover = { tag: firstBlock.tagName, text: firstBlock.innerText?.slice(0, 48) }; }
        }
        return {
          htmlClass: document.documentElement.className,
          headPos: hs?.position || null,
          headTop: head ? Math.round(head.getBoundingClientRect().top) : null,
          scrollY: Math.round(window.scrollY),
          pageTop: pageEl ? Math.round(pageEl.getBoundingClientRect().top) : null,
          firstBlock: firstBlock ? { tag: firstBlock.tagName, text: firstBlock.innerText?.slice(0, 48), top: Math.round(firstBlock.getBoundingClientRect().top) } : null,
          coveredByHead: cover,
          bodyText: document.body.innerText.slice(0, 200),
        };
      });
      const key = String(width) + (href.includes("?id=") ? "-book" : "");
      out.widths[key] = m;
      const label = `${width}px ${href.includes("?id=") ? "(book id)" : "(list)"}`;
      if (!/bz-on-video-book/.test(m.htmlClass)) out.failures.push(`${label}: <html> missing bz-on-video-book`);
      if (m.headPos !== "static") out.failures.push(`${label}: #bzHead position is ${m.headPos}, expected static`);
      if (m.coveredByHead) out.failures.push(`${label}: first content block is covered by the head`);
      if (!m.firstBlock) out.failures.push(`${label}: no visible content block on the video-book page`);
    }
  }
  out.ok = out.failures.length === 0 && Object.keys(out.widths).length === WIDTHS.length * 2;
  console.log(JSON.stringify(out, null, 2));
} catch (e) { out.error = String(e.stack || e); console.log(JSON.stringify(out, null, 2)); process.exitCode = 1; }
finally { await browser?.close(); if (server) { server.kill("SIGTERM"); await delay(300); if (server.exitCode == null) server.kill("SIGKILL"); } rmSync(root, { recursive: true, force: true }); }
if (logs.length) console.error(logs.join("\n"));