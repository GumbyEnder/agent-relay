#!/usr/bin/env node
// Honey Drops on the wallet page: never print a figure the server has not sent.
//
// BZ-12 (ledger, 2026-11-10), restated as a rule rather than a cosmetic: the four
// stat cards shipped "—" and stayed there when /api/wallet failed, so a wallet the
// page never read reported the same thing as an empty one. The nav chip already
// does this right ("…" while asking, then "Couldn't load your balance"), and this
// probe makes the page agree with it:
//
//   loading   four values are "…", the grid says aria-busy="true"
//   loaded    four values are the server's numbers, aria-busy="false", note hidden
//   failed    four values stay "…" — NOT "—" and NOT a digit — aria-busy="false",
//             the note under the cards is visible and names the failure
//
// usage: node scripts/probe-wallet-honesty.mjs [origin]
//   ORIGIN defaults to http://127.0.0.1:8177 and needs a built server that writes
//   .data/outbound-mail.jsonl (BZ_MAIL_LOG overrides the path).
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || process.env.ORIGIN || "http://127.0.0.1:8177").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const IDS = ["balance", "earned", "spent", "owned"];

async function devSignIn(email) {
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status} ${await res.text()}`);
  const log = resolve(MAIL_LOG);
  for (let i = 0; i < 60; i++) {
    if (existsSync(log)) {
      for (const line of readFileSync(log, "utf8").trim().split("\n").reverse()) {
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
  throw new Error(`no magic-link mail for ${email} in ${log}`);
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn(process.env.BZ_PROBE_EMAIL || `walleth-${Date.now().toString(36)}@test.local`));

// The four figures are proved against a body the probe controls, because the
// wallet this page reads is the body it is given: a fresh account answers 0 for
// everything, and a page that printed a hard-coded 0 would pass that.
const API_BODY = { balance: 1234, earned: 99, spent: 5, owned_count: 7, entries: [] };

const name = cookie.split("=")[0];
const value = cookie.slice(name.length + 1);

let failed = 0;
function check(label, ok, detail) {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  if (!ok) failed++;
}

const browser = await chromium.launch();
try {
  async function open(route, pattern = "**/api/wallet") {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addCookies([{ name, value, domain: new URL(ORIGIN).hostname, path: "/" }]);
    const page = await ctx.newPage();
    await page.route("**/openpanel.dev/**", (r) => r.abort());
    await page.route("**/fonts.(googleapis|gstatic).com/**", (r) => r.abort());
    await page.route(pattern, route);
    await page.goto(`${ORIGIN}/buzzy/wallet`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#balance", { timeout: 20000 });
    return { ctx, page };
  }
  const read = (page) => page.evaluate((ids) => {
    const grid = document.getElementById("stats");
    const note = document.getElementById("statsnote");
    const out = { values: {}, busy: grid ? grid.getAttribute("aria-busy") : null };
    ids.forEach((id) => { const n = document.getElementById(id); out.values[id] = n ? n.textContent.trim() : null; });
    out.note = note ? { hidden: note.hidden, text: note.textContent.replace(/\s+/g, " ").trim() } : null;
    out.ledger = (document.getElementById("ledger") || {}).textContent || "";
    return out;
  }, IDS);

  // 1. The answer is still in flight: "…", busy, and nothing that reads as a number.
  {
    const { ctx, page } = await open(async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(API_BODY) });
    });
    await page.waitForTimeout(700);
    const held = await read(page);
    check("loading: four values are the unknown sign, not a claim", IDS.every((id) => held.values[id] === "\u2026"), held.values);
    check("loading: no value is a digit or a dash", IDS.every((id) => !/[0-9\u2014]/.test(held.values[id] || "")), held.values);
    check("loading: the grid says it is busy", held.busy === "true", held.busy);
    check("loading: the failure note is not shown", held.note && held.note.hidden === true, held.note);

    await page.waitForFunction((ids) => ids.every((id) => !/[^0-9,]/.test((document.getElementById(id) || {}).textContent.trim() || "x")), IDS, { timeout: 20000 });
    const done = await read(page);
    const expected = { balance: API_BODY.balance, earned: API_BODY.earned, spent: API_BODY.spent, owned: API_BODY.owned_count };
    const same = IDS.every((id) => Number(done.values[id].replace(/,/g, "")) === Number(expected[id]));
    check("loaded: the four values are exactly the numbers the API sent", same, { shown: done.values, server: expected });
    check("loaded: the grid is no longer busy", done.busy === "false", done.busy);
    check("loaded: the failure note stays hidden", done.note && done.note.hidden === true, done.note);
    await ctx.close();
  }

  // 2. The read fails: the numbers are unknown, and the page says so in words.
  {
    const { ctx, page } = await open((route) => route.abort("failed"));
    await page.waitForTimeout(1500);
    const bad = await read(page);
    check("failed: no value claims zero (a dash or a digit)", IDS.every((id) => !/[0-9\u2014]/.test(bad.values[id] || "")), bad.values);
    check("failed: the grid stops saying busy", bad.busy === "false", bad.busy);
    check("failed: the note is visible", bad.note && bad.note.hidden === false, bad.note);
    check("failed: the note names the failure", !!bad.note && /Couldn.t load your balance/.test(bad.note.text), bad.note && bad.note.text);
    check("failed: the movements panel says it could not load", /Couldn.t load your balance movements/.test(bad.ledger), bad.ledger.slice(0, 80));
    await ctx.close();
  }

  // 3. The sales read fails too: "Nothing sold yet" is a claim, not a placeholder.
  {
    const { ctx, page } = await open((route) => route.abort("failed"), "**/api/wallet**");
    await page.waitForTimeout(1500);
    const sales = await page.evaluate(() => ({
      sales: (document.getElementById("sales") || {}).textContent || "",
      ledger: (document.getElementById("salesledger") || {}).textContent || "",
    }));
    check("failed: sales does not claim nothing was sold", !/Nothing sold yet/.test(sales.sales), sales.sales.slice(0, 60));
    check("failed: sales says it could not load", /Couldn.t load your sales/.test(sales.sales), sales.sales.slice(0, 60));
    check("failed: transactions say they could not load", /Couldn.t load your transactions/.test(sales.ledger), sales.ledger.slice(0, 60));
    await ctx.close();
  }
} finally {
  await browser.close();
}

console.log(`\n${failed ? `VERDICT: FAIL (${failed})` : "VERDICT: PASS"}`);
process.exit(failed ? 1 : 0);
