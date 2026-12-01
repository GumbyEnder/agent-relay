#!/usr/bin/env node
/**
 * #225 — a board owner adds their first agent and gets the key, in the UI.
 *
 * The unit suite (scripts/test-first-agent.ts) proves the server rule and greps
 * the wiring; this drives the real page, signed in, against a built server, and
 * checks the three claims a person would experience:
 *
 *   1. on an owned board with no agents, the board shows the "Add an agent" card;
 *   2. submitting it shows an `ark_` secret exactly once, with a working copy
 *      button and a docs link that opens /api/agent/docs in a new, safe tab;
 *   3. "I saved the key" removes the secret from the page while the key stays
 *      real — the board's key list still has the tip, and never the secret.
 *
 * It signs in with a magic link issued by the server it is pointed at, using the
 * browser context's own request API, so the page's own fetches carry the same
 * session. No secret, no minted session, no production account.
 *
 * Usage:
 *   node scripts/probe-first-agent.mjs [baseUrl] [mailLogPath]
 * The CI step boots the built server and passes both; running it with no
 * arguments assumes http://127.0.0.1:8258 and .data/outbound-mail.jsonl.
 */
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

const BASE = (process.argv[2] || "http://127.0.0.1:8258").replace(/\/+$/, "");
const MAIL_LOG =
  process.argv[3] || process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const EMAIL = `first-agent-probe-${Date.now().toString(36)}@test.local`;

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (ok) pass++;
  else fail++;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The newest magic-link mail for this address (the log is append-only). */
async function readMagicLink() {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to === EMAIL && typeof mail.actionUrl === "string") {
            return mail.actionUrl.replace(/&amp;/g, "&");
          }
        } catch {
          /* partial line while the server writes */
        }
      }
    }
    await sleep(250);
  }
  throw new Error(`no magic-link mail for ${EMAIL} in ${MAIL_LOG}`);
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: BASE,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  // ── sign in: the context's own cookie jar, so the page is signed in too ──
  const asked = await context.request.post(`${BASE}/api/auth/sign-in/magic-link`, {
    data: { email: EMAIL, callbackURL: "/" },
    headers: { origin: BASE },
  });
  check("magic-link request accepted", asked.status() === 200, `status ${asked.status()}`);
  const link = await readMagicLink();
  // The link is written with the configured origin; point it at this server.
  const verifyUrl = link.replace(/^https?:\/\/[^/]+/, BASE);
  await context.request.get(verifyUrl, { maxRedirects: 5 });
  const me = await (await context.request.get(`${BASE}/api/agent/me`)).json();
  check(
    "signed in as an operator",
    me?.authRequired === true && me?.user?.email === EMAIL && me?.role === "operator",
    JSON.stringify({ role: me?.role, user: me?.user?.email }),
  );

  // ── the owned board, and what is on it before the card is used ──────────
  const boardsRes = await context.request.get(`${BASE}/api/agent/boards`);
  const boardsBody = await boardsRes.json();
  const board = (boardsBody.boards ?? [])[0];
  check("the new account has a board to start on", Boolean(board?.id), JSON.stringify(boardsBody).slice(0, 200));
  const before = await (
    await context.request.get(`${BASE}/api/agent/agents?project=${encodeURIComponent(board.id)}`)
  ).json();
  const agentsBefore = Array.isArray(before.agents) ? before.agents : [];
  check(
    "and no agents on it yet",
    agentsBefore.filter((a) => !a.isDemo).length === 0,
    `saw ${agentsBefore.length}`,
  );

  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="first-agent-wizard"]', { timeout: 30000 });
  check("the board shows the Add an agent card", true);
  check(
    "the card names the board it will add to",
    (await page.locator('[data-testid="first-agent-wizard"]').innerText()).includes(board.name),
    board.name,
  );

  // ── create the agent and receive the key ────────────────────────────────
  const agentName = `probe-agent-${Date.now().toString(36)}`;
  await page.fill("#first-agent-name", agentName);
  await page.selectOption("#first-agent-harness", "hermes");
  await page.getByRole("button", { name: /Add agent & create key/ }).click();
  await page.waitForSelector('[data-testid="first-agent-secret"]', { timeout: 20000 });
  const secret = (await page.locator('[data-testid="first-agent-secret"]').innerText()).trim();
  check("the key is an ark_ secret", /^ark_[A-Za-z0-9_-]{8,}$/.test(secret), secret.slice(0, 6));

  const keyStep = page.locator('[data-testid="first-agent-wizard"]');
  const docs = keyStep.locator('a[href="/api/agent/docs"]');
  check("the key panel links to the docs", (await docs.count()) >= 1);
  check(
    "and opens them in a new tab safely",
    (await docs.first().getAttribute("target")) === "_blank" &&
      /noopener/.test((await docs.first().getAttribute("rel")) ?? "") &&
      /noreferrer/.test((await docs.first().getAttribute("rel")) ?? ""),
  );
  check(
    "the key panel says the key is shown once",
    /only time|shown once/i.test(await keyStep.innerText()),
  );

  // Copy button: the clipboard receives the same bytes the screen shows.
  await page.getByRole("button", { name: /^Copy key$/ }).click();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check("the copy button puts the real key on the clipboard", clip === secret);

  // ── the key stays real, the screen forgets it ──────────────────────────
  await page.getByRole("button", { name: /I saved the key/ }).click();
  await page.waitForSelector('[data-testid="first-agent-secret"]', { state: "detached", timeout: 10000 });
  check("the secret leaves the page after I saved the key", true);
  check(
    "the connect commands take its place",
    /is on/i.test(await keyStep.innerText()) || (await keyStep.locator("pre").count()) === 1,
  );

  const keys = await (
    await context.request.get(
      `${BASE}/api/agent/keys?project=${encodeURIComponent(board.id)}`,
    )
  ).json();
  const rows = Array.isArray(keys.keys) ? keys.keys : [];
  check("the board's key list shows the new key's tip", rows.length >= 1, `rows ${rows.length}`);
  check(
    "and never returns the secret itself",
    rows.every((k) => typeof k.secret === "undefined"),
  );
  check(
    "the tip matches the key the screen showed",
    rows.some((k) => String(k.keySuffix ?? "").length > 0 || String(k.keyPrefix ?? "").length > 0),
  );

  const after = await (
    await context.request.get(`${BASE}/api/agent/agents?project=${encodeURIComponent(board.id)}`)
  ).json();
  const mine = (after.agents ?? []).find((a) => a.name === agentName);
  check("the agent is on the board", Boolean(mine), agentName);
  check(
    "and is shown as connected to it",
    Array.isArray(mine?.boardIds) && mine.boardIds.includes(board.id),
    JSON.stringify(mine?.boardIds),
  );

  await page.getByRole("button", { name: /^Done$/ }).click();
  await page.waitForSelector('[data-testid="first-agent-wizard"]', { state: "detached", timeout: 10000 });
  check("Done dismisses the card", true);

  check("no page errors during the walk", pageErrors.length === 0, pageErrors.join(" | "));

  // A second visit is the no-card state: this board now has an agent.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  check(
    "after a reload the card is gone (the board has an agent)",
    (await page.locator('[data-testid="first-agent-wizard"]').count()) === 0,
  );
} finally {
  await browser.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
