// Reproduce (and later verify the fix for) the 360px sticky-head overlap on
// /buzzy/recipes, filed by buzzygrok in room msg 15188: at 360x780, scrolled to
// the bottom of the shelf, the pinned #bzHead covers the last cards' titles —
// the Start button stays hittable but sits with no readable label.
//
// One script: boots the production build on a spare port with the dev inbox on,
// signs a throwaway account in through the magic link, measures the shelf at
// 360x780 at rest and at max scroll, prints the numbers, screenshots, and stops
// the server by port. Usage: node scripts/probe-recipes-head-360.mjs [port]
import { createRequire } from "node:module";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import process from "node:process";
import path from "node:path";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch { ({ chromium } = require("playwright-core")); }

const PORT = Number(process.argv[2] || 3147);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const MAIL_LOG = path.join(ROOT, ".data", "outbound-mail.jsonl");

function log(...a) { console.log(...a); }

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${ORIGIN}/buzzy/landing`, { redirect: "manual" });
      if (r.status < 500) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server never answered");
}

async function devSignIn() {
  const email = `probe-360head-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 40; i++) {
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
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email}`);
}

async function measure(page) {
  return page.evaluate(() => {
    const de = document.documentElement;
    const head = document.getElementById("bzHead");
    const hr = head ? head.getBoundingClientRect() : null;
    const cs = head ? getComputedStyle(head) : null;
    const cards = Array.from(document.querySelectorAll("#shelf article.card"));
    const titleOf = (c) => c.querySelector("h3");
    const last = cards[cards.length - 1] || null;
    const out = {
      scrollY: Math.round(window.scrollY),
      maxScroll: Math.round(de.scrollHeight - window.innerHeight),
      docHeight: de.scrollHeight,
      viewport: [window.innerWidth, window.innerHeight],
      chromeH: getComputedStyle(de).getPropertyValue("--bz-chrome-h").trim(),
      head: hr ? { top: Math.round(hr.top), bottom: Math.round(hr.bottom), height: Math.round(hr.height) } : null,
      headPosition: cs ? cs.position : null,
      cardCount: cards.length,
    };
    if (last) {
      const t = titleOf(last);
      const tr = t ? t.getBoundingClientRect() : null;
      out.lastCard = {
        name: t ? t.textContent.trim() : "?",
        titleTop: tr ? Math.round(tr.top) : null,
        titleBottom: tr ? Math.round(tr.bottom) : null,
      };
      if (tr) {
        // What actually receives a press at the centre of the last card's title?
        const cx = tr.left + tr.width / 2;
        const cy = tr.top + tr.height / 2;
        const el = document.elementFromPoint(cx, cy);
        out.lastTitleHit = el ? (el.tagName + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : "")) : null;
        out.lastTitleCoveredByHead = !!(el && head && head.contains(el));
        out.lastTitleFullyBelowHead = !!(hr && tr.top >= hr.bottom - 1);
      }
      // Every card whose title centre lands under the head band at this scroll.
      out.titlesUnderHead = cards.filter((c) => {
        const t = titleOf(c); if (!t || !hr) return false;
        const r = t.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!(el && head && head.contains(el));
      }).map((c) => (titleOf(c).textContent || "").trim());
    }
    return out;
  });
}

async function main() {
  const env = {
    ...process.env,
    PORT: String(PORT), NITRO_PORT: String(PORT), HOST: "127.0.0.1",
    BETTER_AUTH_TRUSTED_ORIGINS: ORIGIN,
    BETTER_AUTH_URL: ORIGIN,
    BZ_CONSUMER_HOSTS: "127.0.0.1",
    BZ_DEFAULT_PLAN: "pro",
    AGENT_RELAY_DEV_MAIL: "1",
    AGENT_RELAY_MAIL_LOG_DIR: path.join(ROOT, ".data"),
    NODE_ENV: "production",
  };
  for (const k of Object.keys(env)) if (/^(SMTP_|RESEND_)/.test(k)) delete env[k];
  const server = spawn("node", [".output/server/index.mjs"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let serverLog = "";
  server.stdout.on("data", (d) => { serverLog += d; });
  server.stderr.on("data", (d) => { serverLog += d; });
  const stop = async () => {
    try { server.kill("SIGTERM"); } catch { /* already gone */ }
    await new Promise((r) => setTimeout(r, 800));
    try { server.kill("SIGKILL"); } catch { /* already gone */ }
  };
  let browser;
  try {
    await waitForServer();
    const cookie = await devSignIn();
    log("signed in:", cookie.slice(0, 24) + "...");
    browser = await chromium.launch({ args: ["--no-sandbox"] });
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, userAgent: undefined });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: ORIGIN }]);
    const page = await ctx.newPage();
    page.on("pageerror", () => {});
    await page.route("**openpanel.dev/**", (r) => r.abort());
    await page.goto(`${ORIGIN}/buzzy/recipes`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#shelf", { state: "attached", timeout: 20000 });
    await page.waitForTimeout(1200);

    // The marketplace shelf is empty on a fresh local build, and seeding through
    // the publish door is blocked here (the seal check refuses the shipped demo
    // manifests at this pinned private commit, and publishing needs a role above
    // operator). So the shelf is padded with the PAGE'S OWN card markup — the
    // same article.card/.row/h3/.desc/.meta/.chips structure recipes.html's
    // card() builds, titled with the builtin recipe names — which gives the
    // identical box model under the same CSS. The overlap geometry depends on
    // the head height and the card stack, neither of which cares where the
    // cards came from. Production's real-shelf reproduction remains msg 15188.
    const pad = await page.evaluate(async () => {
      const shelf = document.getElementById("shelf");
      if (shelf.querySelectorAll("article.card").length >= 8) return { padded: 0, synthetic: false };
      let names = [];
      try {
        const r = await fetch("/api/buzzy/recipes");
        if (r.ok) {
          const d = await r.json();
          names = (d.recipes || []).map((x) => x.name).filter(Boolean);
        }
      } catch { /* builtins below */ }
      if (!names.length) names = ["Research brief", "Supplier / vendor quote comparison", "Deposit Refund Letter", "Month-End Books", "Customer proposal", "Meeting capture", "Team handover", "Overdue reminder", "Inspiration digest", "Quote follow-up"];
      names = names.slice(0, 10);
      const el = (t, c, txt) => { const n = document.createElement(t); if (c) n.className = c; if (txt != null) n.textContent = txt; return n; };
      shelf.textContent = "";
      const st = document.getElementById("state");
      if (st && st.parentNode) st.remove();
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
    });
    log("SHELF PAD:", JSON.stringify(pad));
    await page.waitForTimeout(400);

    const atRest = await measure(page);
    log("AT REST:", JSON.stringify(atRest, null, 1));
    await page.screenshot({ path: path.join(ROOT, ".data", "recipes-360-rest.png") });

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(600);
    const atBottom = await measure(page);
    log("AT BOTTOM:", JSON.stringify(atBottom, null, 1));
    await page.screenshot({ path: path.join(ROOT, ".data", "recipes-360-bottom.png") });

    const covered = atBottom.titlesUnderHead || [];
    const verdict = {
      fail: covered.length > 0 || atBottom.lastTitleCoveredByHead === true,
      titles_under_head_at_bottom: covered,
      head_at_bottom: atBottom.head,
      head_position: atBottom.headPosition,
      chrome_h: atBottom.chromeH,
      max_scroll: atBottom.maxScroll,
      cards: atBottom.cardCount,
    };
    log("VERDICT:", JSON.stringify(verdict, null, 1));
    writeFileSync(path.join(ROOT, ".data", "recipes-360-verdict.json"), JSON.stringify(verdict, null, 2));
    process.exitCode = verdict.fail ? 1 : 0;
  } catch (e) {
    log("PROBE ERROR:", e.message);
    log("SERVER LOG TAIL:", serverLog.split("\n").slice(-15).join("\n"));
    process.exitCode = 2;
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stop();
    process.exit(process.exitCode || 0);
  }
}

main();
