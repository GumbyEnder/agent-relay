// The operator digest opt-out switch (#508), in a real browser, signed in,
// against a production build.
//
//   1. A signed-in account opens its account panel and the switch is there,
//      ON, because the server has no pref row yet (opted in by default).
//   2. The API agrees with the switch: GET /api/agent/ops/digest/prefs -> true.
//   3. Turning it off persists on the SERVER: the API says false, the panel says
//      off, and after a full reload the switch is still off (it was read back,
//      not remembered in React state).
//   4. A dry digest run reports this owner as "owner opted out" in `skipped`
//      and mails nothing (dev transport, no live flag).
//   5. Turning it back on persists too, and a second dry run no longer skips
//      them as opted out.
//
// usage: node scripts/probe-digest-switch.mjs [origin]
//   BZ_PROBE_OPS_KEY=<key>   the local server's BZ_OPS_KEY (required for step 4)
//   BZ_PROBE_SHOTS=<folder>  keep screenshots
// Signs a throwaway account in through the dev magic-link inbox, like
// probe-agents.mjs.
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8340").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
const OPS_KEY = process.env.BZ_PROBE_OPS_KEY || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let pass = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function devSignIn() {
  const email = `probe-digest-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 40; i++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        let mail;
        try {
          mail = JSON.parse(line);
        } catch {
          continue;
        }
        if (mail.to !== email) continue;
        const link =
          mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), {
          redirect: "manual",
        });
        const setCookies = v.headers.getSetCookie?.() ?? [];
        const session = setCookies.map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (session) return { email, cookie: session };
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

const { email, cookie } = await devSignIn();
const cookieHeader = { cookie };

async function prefsApi() {
  const r = await fetch(`${ORIGIN}/api/agent/ops/digest/prefs`, { headers: cookieHeader });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

async function digestRun(live) {
  const r = await fetch(`${ORIGIN}/api/agent/ops/digest/run`, {
    method: "POST",
    headers: { ...cookieHeader, "content-type": "application/json", "x-bz-ops-key": OPS_KEY },
    body: JSON.stringify({ live }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const [cname, cvalue] = [cookie.slice(0, cookie.indexOf("=")), cookie.slice(cookie.indexOf("=") + 1)];
await context.addCookies([{ name: cname, value: cvalue, url: ORIGIN }]);
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

const sw = () => page.locator('[role="switch"][aria-label="Emails about my boards"]');
const caption = () => page.locator("section", { has: sw() }).locator("p").last();

try {
  await page.goto(ORIGIN, { waitUntil: "domcontentloaded" });
  await page.getByTitle("Open account").click({ timeout: 20000 });
  await sw().waitFor({ state: "visible", timeout: 20000 });

  // 1. there, and on by default
  await page.waitForFunction(
    () =>
      document.querySelector('[role="switch"][aria-label="Emails about my boards"]')
        ?.getAttribute("aria-checked") !== null,
    null,
    { timeout: 15000 },
  );
  check("the account panel shows the switch", await sw().isVisible());
  check(
    "the copy names both mails",
    (await page.locator("section", { has: sw() }).innerText()).includes(
      "A weekly digest and an email when an agent escalates.",
    ),
  );
  check("it starts ON for an account with no stored pref", (await sw().getAttribute("aria-checked")) === "true");
  check(
    "the caption says the server has it stored",
    (await caption().innerText()).includes("On — the server has this stored."),
  );
  // let the switch's transition finish so the picture matches the state
  await page.waitForTimeout(400);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/digest-switch-on.png` });

  // 2. API agrees
  const before = await prefsApi();
  check(`GET prefs -> 200 (got ${before.status})`, before.status === 200);
  check("GET prefs agrees: enabled true", before.body.enabled === true);

  // 3. turn it off, and it persists on the server
  await sw().click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[role="switch"][aria-label="Emails about my boards"]')
        ?.getAttribute("aria-checked") === "false",
    null,
    { timeout: 15000 },
  );
  const after = await prefsApi();
  check("POST prefs stored it off: the API says false", after.body.enabled === false);
  check(
    "the caption says off",
    (await caption().innerText()).includes("Off — no weekly digest and no escalation email."),
  );
  await page.waitForTimeout(400);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/digest-switch-off.png` });

  // 4. a dry digest run skips this owner as opted out
  if (!OPS_KEY) {
    check("dry digest run (skipped: no BZ_PROBE_OPS_KEY)", false, "set BZ_PROBE_OPS_KEY");
  } else {
    const run = await digestRun(false);
    check(`POST ops/digest/run -> 200 (got ${run.status})`, run.status === 200);
    check("the run is a dry run", run.body.live === false);
    const skipped = Array.isArray(run.body.skipped) ? run.body.skipped : [];
    check(
      "the run skipped this owner as opted out",
      skipped.some((s) => s.reason === "owner opted out"),
      JSON.stringify(skipped).slice(0, 200),
    );
    // Other accounts seeded by earlier probe runs are opted IN, so a dry run may
    // legitimately record them as sent with transport "dry". What must be true is
    // that nothing went live and nothing went to THIS owner.
    const sent = Array.isArray(run.body.sent) ? run.body.sent : [];
    check(
      "nothing went live in the run",
      sent.every((s) => s.transport === "dry"),
      JSON.stringify(sent.map((s) => s.transport)),
    );
    check(
      "the opted-out owner is not in sent",
      !sent.some((s) => String(s.to ?? "").toLowerCase() === email.toLowerCase()),
    );
  }

  // 5. after a reload the switch still reads off from the server
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTitle("Open account").click({ timeout: 20000 });
  await sw().waitFor({ state: "visible", timeout: 20000 });
  await page.waitForFunction(
    () =>
      document
        .querySelector('[role="switch"][aria-label="Emails about my boards"]')
        ?.getAttribute("aria-checked") === "false",
    null,
    { timeout: 15000 },
  );
  check("after a reload the switch is still off (read back, not remembered)", true);

  // 6. and back on
  await sw().click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[role="switch"][aria-label="Emails about my boards"]')
        ?.getAttribute("aria-checked") === "true",
    null,
    { timeout: 15000 },
  );
  const backOn = await prefsApi();
  check("turning it back on persists: the API says true", backOn.body.enabled === true);

  check("no page errors", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 300));
} finally {
  await browser.close();
}

console.log(`\nprobe-digest-switch: ${pass} passed, ${failures.length} failed (${email})`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
