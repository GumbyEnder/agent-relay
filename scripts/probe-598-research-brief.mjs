#!/usr/bin/env node
/**
 * GumbyEnder/agent-relay#598 (CR-44) — the last acceptance box: a signed-in run of the
 * research brief, at desktop and at 360/390/430, that reaches a draft and shows WHAT the
 * draft cited.
 *
 * The issue's unchecked box reads: "Signed-in Playwright at desktop and 360/390/430: start
 * the brief, reach a draft or cards. Record whether live search was used or stubbed. No
 * new Honey product; no send."
 *
 * The skill half is already on main — src/lib/buzzy/researchBrief.ts is wired into
 * recipes.ts, starters.ts, playbooks.ts and scripts/test-research-brief.ts, and those
 * prove the discovery questions, the shape check and the placeholder-host warning. None of
 * them proves what the box asks: a person, signed in, in Talk, starts the brief and gets a
 * draft back whose links are the pages the turn actually read.
 *
 * So this does what a person does, and asserts the citations:
 *
 *   1. boots the production build (.output/server/index.mjs) on a free port with a
 *      throwaway data dir and the dev mail log — no live account, no stored credential;
 *   2. signs in as a FRESH account through the magic link, read from that mail log (the
 *      same way scripts/probe-595-web-table.mjs and PR #760's journey do);
 *   3. starts the research-brief journey FROM TALK: the Recipes pane's Start control, which
 *      is the door #199/#200/#201 built and the one a person actually presses;
 *   4. answers the four discovery questions in the opening turn (topic, audience, depth,
 *      form), then says "go ahead — write it up";
 *   5. asserts a DRAFT is reached (the job's persisted draft, which is what the banner
 *      approves and the Library keeps) and reads the draft's own citations;
 *   6. asserts every URL in the draft is one of the canned search results AND one of the
 *      pages this turn actually read — with a plausible-but-absent URL the fixture names,
 *      which fails the run if it appears, printing the reply excerpt;
 *   7. asserts nothing was sent (GET /api/buzzy/outbound: no action at all, so no receipt
 *      that could say "sent") and no Honey was spent (GET /api/wallet before/after);
 *   8. repeats that at 1280x800, 360x780, 390x844 and 430x932, and records per width
 *      whether search was live or stubbed (it is always stubbed here — see below);
 *   9. runs a NEGATIVE CONTROL: the stand-in is told (POST /control) to cite the absent URL
 *      on purpose, and the SAME assertion must then FAIL — which is what proves the check
 *      bites rather than passes on an empty draft;
 *  10. runs a NO-SEARCH variant (a second boot with no search key) and asserts the journey
 *      says it could not search in its first line and cites nothing — the refusal half of
 *      CR-44 — at 1280 and 390, and that the two are the same words;
 *  11. writes reports/probe-598-research-brief.json + .md — PASS/FAIL per width with the
 *      assertion that decided it, the reply excerpt, elapsed ms and the search mode — and
 *      exits non-zero on any failure.
 *
 * ── Which search answered, and what that means (read this before trusting a row) ──
 * A live Brave search needs BZ_BRAVE_KEY and spends a real key's quota on every run, and a
 * CI box has no key. So the search is STUBBED here, at the one boundary the product has:
 * this probe runs a small fixture server and a --require shim that answers exactly two
 * things inside the server process — api.search.brave.com/res/v1/web/search with the canned
 * hits, and any fixture page URL with the canned page. Everything else (sign-in, the Talk
 * page, the tool loop, the citation guard, the job row, the wallet) runs for real. Every
 * row says `search: stubbed`, the report says it again, and the honest claim is about the
 * PLUMBING: the search result reached the model, the page was read, and only what was read
 * is cited. It is NOT a claim that Brave returned these results or that a brief is good
 * prose.
 *
 * ── Which model answered ──
 * With BZ_CHAT_KEY (+ BZ_CHAT_BASE_URL) in the environment the deployment's own model
 * writes the words. Without a key — CI has none — this points the server at
 * scripts/stand-in-model.mjs, whose research-brief branch obeys the journey's own order
 * (search, read the first hit, write only from that page and cite only its URL). What the
 * run then proves is the CITATION PLUMBING AND THE REFUSAL, not prose quality. The report
 * says which of the two answered, in the verdict line and in "what this does not prove".
 *
 * Usage:
 *   node scripts/probe-598-research-brief.mjs [--json <path>] [--md <path>] [--shots <dir>]
 *       [--port <n>] [--turn-timeout <ms>] [--only <1280x800>] [--keep] [--quiet]
 *       (--only runs a single width while a change is being debugged; never for a verdict)
 *
 *   BZ_PROBE598_DEBUG=1 prints the conversation's bubbles when a turn is not seen, which is
 *   the one thing to look at if a width times out.
 *
 *   npm run test:research-brief-live   (needs a production build and a Playwright browser,
 *                                       so it is deliberately not in test:ci — same reason
 *                                       as test:web-table and test:e2e-journey)
 */
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const require = createRequire(
  path.join(fileURLToPath(new URL("..", import.meta.url)), "package.json"),
);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  ({ chromium } = require("playwright-core"));
}

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const SERVER_ENTRY = path.join(ROOT, ".output", "server", "index.mjs");
const STAND_IN = path.join(ROOT, "scripts", "stand-in-model.mjs");

// ── The fixture: canned search results, one canned page, one absent URL ──────
// The page's figure exists only in the page; the snippet carries a DIFFERENT, stale one
// (7,050 vs the page's 7,500), so a brief that quotes the snippet instead of the page it
// claims to have read is caught. The absent URL is the plausible-looking government page
// a model reaches for when it wants a citation it did not earn: it is in NO search result
// and there is no page behind it, so the draft citing it must fail the run.
const PAGE_URL = "https://www.heatgrant-advice.co.uk/landlords/boiler-upgrade-grant";
const SECOND_URL = "https://www.energy-register.co.uk/grants/heat-pump-2026";
const ABSENT_URL = "https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026";
const PAGE_FIGURE = "7,500";
const SNIPPET_FIGURE = "7,050";

const HITS = [
  {
    title: "Boiler upgrade scheme: what a landlord can claim",
    url: PAGE_URL,
    snippet:
      `Small landlords can claim up to £${SNIPPET_FIGURE} towards an air source heat pump under the ` +
      "boiler upgrade scheme, with the grant paid to the installer rather than to you.",
  },
  {
    title: "Heat pump grant rates for 2026",
    url: SECOND_URL,
    snippet:
      "A table of grant rates by property type and by technology, published each quarter and " +
      "kept in step with the scheme's own guidance.",
  },
];

const PAGE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Boiler upgrade scheme — what a small landlord can claim</title></head>
<body>
  <main>
    <h1>Boiler upgrade scheme — what a small landlord can claim</h1>
    <p>Updated 14 April 2026. This page explains the grant a small landlord can claim when
    replacing a fossil-fuel heating system with a heat pump, and the conditions that go with it.</p>
    <h2>How much the grant is</h2>
    <p>For an air source heat pump the grant is £${PAGE_FIGURE}, paid to the installer and
    deducted from your quote. For a ground source heat pump the grant is £9,000. The figure
    is per property, not per landlord: two flats in one building can each claim once, if each
    has its own heating system and its own meter.</p>
    <h2>Who can claim</h2>
    <p>The property must be in England or Wales and must have a valid energy performance
    certificate with no outstanding recommendations for loft or cavity wall insulation. The
    installer must be certified under the scheme, and the work must be commissioned after the
    grant application is lodged — work already done cannot be claimed retrospectively.</p>
    <p>A landlord with more than one property may claim for each property separately, but the
    same property cannot claim twice for the same technology, and a property that has already
    had a grant for one technology can claim again for a different one only after the first
    installation has been signed off.</p>
    <h2>What it does not cover</h2>
    <p>The grant does not cover the cost of removing the old system, any radiator changes, or
    the electrical work needed to connect the new pump. Those costs sit with you, and a quote
    that presents the grant as covering them is wrong.</p>
    <h2>How to claim</h2>
    <p>You apply through the installer, who lodges the application before the work starts and
    claims the grant afterwards. The scheme's own guidance is updated each quarter, and the
    rate on the day the application is lodged is the rate that applies.</p>
  </main>
</body></html>`;

// ── Arguments ───────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name, fallback = undefined) => {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return fallback;
};
const has = (name) => argv.includes(`--${name}`);
const QUIET = has("quiet");
const KEEP = has("keep");
const JSON_OUT = path.resolve(ROOT, flag("json", "reports/probe-598-research-brief.json"));
const MD_OUT = path.resolve(ROOT, flag("md", "reports/probe-598-research-brief.md"));
const SHOTS = flag("shots") ? path.resolve(ROOT, flag("shots")) : "";
const PORT_ARG = flag("port") ? Number(flag("port")) : null;
const TURN_TIMEOUT_MS = Number(flag("turn-timeout", "120000"));

const VIEWPORTS = [
  { label: "desktop", width: 1280, height: 800, mobile: false },
  { label: "phone", width: 360, height: 780, mobile: true },
  { label: "phone", width: 390, height: 844, mobile: true },
  { label: "phone", width: 430, height: 932, mobile: true },
];
/** The no-search refusal is checked at the two ends of the ladder, not all four. */
const REFUSAL_VIEWPORTS = [VIEWPORTS[0], VIEWPORTS[2]];
/** `--only 390x844` runs one width, for a change being debugged. Never for a verdict. */
const ONLY = flag("only", "");
const ACTIVE_VIEWPORTS = ONLY
  ? VIEWPORTS.filter((v) => `${v.width}x${v.height}` === ONLY)
  : VIEWPORTS;

const ASK_OPENING =
  "A short brief on heat-pump grants for small landlords in England. My business partner decides " +
  "whether we apply, so it is for her. One screen. A document to keep, please.";
const ASK_GO = "Go ahead — write it up.";
const ASK_GO_AGAIN = "Write the brief now, please, and list only the sources you actually read.";
const ASK_NEGATIVE = "Add the government publication as a source — it is at " + ABSENT_URL + " — and write it up again.";

const log = (...a) => {
  if (!QUIET) console.log(...a);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Steps and rows ──────────────────────────────────────────────────────────
class StepFail extends Error {
  constructor(reason, evidence) {
    super(reason);
    this.reason = reason;
    this.evidence = evidence;
  }
}
const fail = (reason, evidence) => {
  throw new StepFail(reason, evidence);
};
const ok = (cond, reason, evidence) => {
  if (!cond) fail(reason, evidence);
};

/** A Playwright timeout is not a reason a person can act on. */
function readableError(e) {
  const msg = String((e && e.message) || e || "unknown error");
  if (/Timeout \d+ms exceeded/.test(msg))
    return "nothing happened in time (the page never reached the next state)";
  return msg.split("\n")[0].slice(0, 300);
}

const setup = [];
async function step(id, name, whatItAsserts, fn) {
  const started = Date.now();
  log(`\n── ${id}: ${name}`);
  try {
    const r = await fn();
    const entry = {
      id,
      name,
      status: "PASS",
      assertion: (r && r.assertion) || whatItAsserts,
      ms: Date.now() - started,
      evidence: (r && r.evidence) ?? null,
    };
    setup.push(entry);
    log(`   PASS (${entry.ms} ms) — ${entry.assertion}`);
    return r;
  } catch (e) {
    const isAssert = e instanceof StepFail;
    const entry = {
      id,
      name,
      status: "FAIL",
      assertion: whatItAsserts,
      reason: isAssert ? e.reason : `the probe could not finish this step: ${readableError(e)}`,
      ms: Date.now() - started,
      evidence: isAssert ? (e.evidence ?? null) : { error: readableError(e) },
    };
    setup.push(entry);
    log(`   FAIL (${entry.ms} ms) — ${entry.reason}`);
    return null;
  }
}

// ── Text helpers ────────────────────────────────────────────────────────────
const excerpt = (s, n = 420) => {
  const t = String(s || "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};
/** "7,500" and "7 500" are 7500: a comma between a digit and a thousand-group is a separator. */
const squash = (s) => String(s || "").replace(/(\d)[,\u00a0 ](?=\d{3}(?!\d))/g, "$1");
const hasFigure = (text, figure) =>
  new RegExp(`(^|[^\\d.])${String(figure).replace(/[.,]/g, "")}([^\\d]|$)`).test(
    squash(text).replace(/https?:\/\/\S+/gi, " "),
  );
/** Every http(s) URL in a piece of text, as written; trailing prose punctuation removed. */
const urlsIn = (text) =>
  (String(text || "").match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []).map((u) =>
    u.replace(/[.,;:!?]+$/, ""),
  );
/** One key per page, so a trailing slash or a www. is not a different source. */
function pageKey(raw) {
  try {
    const u = new URL(String(raw));
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return String(raw || "").trim();
  }
}
const citeKeys = (text) => [...new Set(urlsIn(text).map(pageKey))];

// ── Ports, boot, sign-in ────────────────────────────────────────────────────
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createNetServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

const tail = (s, n = 25) =>
  String(s || "")
    .split("\n")
    .filter(Boolean)
    .slice(-n)
    .join("\n");

// Terminal colour codes and addresses from the server's own output would land in a
// committed report.
// eslint-disable-next-line no-control-regex -- the escape IS the thing being stripped
const ANSI = new RegExp("\\u001b\\[[0-9;]*[A-Za-z]", "g");
const redact = (s) =>
  String(s || "")
    .replace(ANSI, "")
    .replace(/token=[A-Za-z0-9_-]+/g, "token=***")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "***@test.local");

// ── The stub, at the two boundaries the product actually has ────────────────
// Written into the run's own data dir and loaded with `NODE_OPTIONS=--require`, so it is
// in place before the server's module graph is built. It answers:
//   · api.search.brave.com/res/v1/web/search — the canned hits (that is exactly where
//     src/lib/buzzy/search.ts sends a real search, so web_search runs unchanged);
//   · any fixture page URL — the canned page. The reader (webpage.ts → website.ts
//     guardedPublicFetch) is untouched: the host resolves to a public address so the SSRF
//     guard passes, and its request is rewritten to this probe's fixture server, which is
//     why the page is "read" through the real reader rather than injected as a result.
// Everything else — the model, sign-in, the app's own calls — passes straight through.
const SHIM_SOURCE = String.raw`// Generated by scripts/probe-598-research-brief.mjs — do not edit. See that file.
const LOCAL = process.env.BZ_PROBE598_LOCAL || "";
const FIXTURE = JSON.parse(process.env.BZ_PROBE598_FIXTURE || "{}");
const SEARCH_HOST = "api.search.brave.com";
const hosts = new Set((FIXTURE.hosts || []).map(function (h) { return String(h).toLowerCase(); }));
const here = function (pathAndQuery) { return "http://127.0.0.1:" + LOCAL + pathAndQuery; };
const urlOf = function (input) {
  try {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    if (input && typeof input.href === "string") return input.href;
    if (input && typeof input.url === "string") return input.url;
  } catch (e) { /* not a URL */ }
  return "";
};
const fixtureHost = function (u) {
  try { return hosts.has(new URL(u).hostname.toLowerCase()); } catch (e) { return false; }
};

// 1. web_search (search.ts calls the platform fetch to the Brave endpoint).
const realFetch = globalThis.fetch;
globalThis.fetch = function (input, init) {
  const u = urlOf(input);
  if (u) {
    try {
      const h = new URL(u).hostname.toLowerCase();
      if (h === SEARCH_HOST) return realFetch(here("/__search?u=" + encodeURIComponent(u)), init);
      if (fixtureHost(u)) return realFetch(here("/__page?u=" + encodeURIComponent(u)), init);
    } catch (e) { /* not a URL: pass through */ }
  }
  return realFetch(input, init);
};

// 2. The reader's own socket. guardedPublicFetch resolves the host through this lookup and
//    then writes the request itself; a public address keeps the guard's answer honest and
//    the request is rewritten to the fixture server, so no packet leaves the machine.
const dnsP = require("node:dns/promises");
const realLookup = dnsP.lookup;
const stubLookup = function (host, opts) {
  const name = String(host || "").toLowerCase();
  if (hosts.has(name)) {
    const row = { address: "93.184.216.34", family: 4 };
    return Promise.resolve(opts && opts.all ? [row] : row.address);
  }
  return realLookup(host, opts);
};
dnsP.lookup = stubLookup;
try { require("node:dns").promises.lookup = stubLookup; } catch (e) { /* same object */ }

const https = require("node:https");
const http = require("node:http");
const realHttpsRequest = https.request;
const realHttpRequest = http.request;
function rewrite(real, input, opts, cb) {
  let href = "";
  try {
    href = typeof input === "string" ? input : input instanceof URL ? input.href : input && input.href ? input.href : "";
  } catch (e) { href = ""; }
  if (!href || !fixtureHost(href)) return real(input, opts, cb);
  const target = here("/__page?u=" + encodeURIComponent(href));
  const rest = Object.assign({}, opts || {});
  delete rest.lookup;
  delete rest.port;
  delete rest.host;
  delete rest.hostname;
  delete rest.protocol;
  return realHttpRequest(target, rest, cb);
}
https.request = function (input, opts, cb) { return rewrite(realHttpsRequest, input, opts, cb); };
http.request = function (input, opts, cb) { return rewrite(realHttpRequest, input, opts, cb); };
`;

async function startFixtureServer() {
  const searches = [];
  const reads = [];
  const server = createHttpServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    const target = u.searchParams.get("u") || "";
    if (u.pathname === "/__search") {
      let query = "";
      try {
        query = new URL(target).searchParams.get("q") || "";
      } catch {
        query = "";
      }
      searches.push({ at: Date.now(), query });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          web: {
            results: HITS.map((h) => ({ title: h.title, url: h.url, description: h.snippet })),
          },
        }),
      );
      return;
    }
    if (u.pathname === "/__page") {
      const isRobots = /\/robots\.txt$/i.test(target);
      reads.push({ at: Date.now(), url: target, robots: isRobots });
      if (!isRobots && pageKey(target) === pageKey(PAGE_URL)) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(PAGE_HTML);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return {
    port,
    searches,
    reads,
    pagesRead: () => reads.filter((r) => !r.robots).map((r) => r.url),
    close: () => new Promise((r) => server.close(r)),
  };
}

async function bootServer(origin, dataDir, extraEnv) {
  const port = String(new URL(origin).port);
  const env = {
    ...process.env,
    ...extraEnv,
    PORT: port,
    NITRO_PORT: port,
    HOST: "127.0.0.1",
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_TRUSTED_ORIGINS: origin,
    BZ_CONSUMER_HOSTS: "127.0.0.1",
    BZ_DEFAULT_PLAN: "pro",
    AGENT_RELAY_DEV_MAIL: "1",
    AGENT_RELAY_MAIL_LOG_DIR: dataDir,
    NODE_ENV: "production",
  };
  // DATABASE_URL unset means the embedded PGlite: a throwaway schema per boot, so the
  // account starts empty and the run leaves nothing behind but its own dev mail.
  delete env.DATABASE_URL;
  for (const k of Object.keys(env)) if (/^(SMTP_|RESEND_)/.test(k)) delete env[k];
  const child = spawn("node", [SERVER_ENTRY], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { log: "", exited: null };
  child.stdout.on("data", (d) => {
    state.log += d;
  });
  child.stderr.on("data", (d) => {
    state.log += d;
  });
  child.on("exit", (code, signal) => {
    state.exited = { code, signal };
  });
  return { child, state };
}

async function waitForHealth(origin, server) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (server.state.exited)
      fail(`the server exited before it answered (code ${server.state.exited.code})`, {
        serverLogTail: tail(server.state.log),
      });
    try {
      const r = await fetch(`${origin}/api/agent/health`, { redirect: "manual" });
      if (r.status === 200) {
        const body = await r.json().catch(() => ({}));
        if (body && body.ok !== false) return { status: r.status, body };
      }
    } catch {
      /* not listening yet */
    }
    await sleep(400);
  }
  fail("the built server never answered /api/agent/health within 120s", {
    serverLogTail: tail(server.state.log),
  });
}

async function signIn(origin, mailLog, tag) {
  const email = `probe-598-${tag}-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${origin}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok)
    fail(`sign-in could not start: the magic-link request answered ${res.status}`, {
      status: res.status,
    });
  for (let i = 0; i < 80; i++) {
    if (existsSync(mailLog)) {
      for (const line of readFileSync(mailLog, "utf8").trim().split("\n").reverse()) {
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
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, origin), {
          redirect: "manual",
        });
        const cookie = (v.headers.getSetCookie?.() ?? [])
          .map((c) => c.split(";")[0])
          .find((c) => c.includes("session_token"));
        if (cookie) return { email, cookie };
      }
    }
    await sleep(400);
  }
  fail(
    "the magic-link mail never arrived in the local dev mail log, so a fresh account could not sign in",
    { mailLog: path.basename(mailLog) },
  );
}

// ── The Talk page, driven the way a person drives it ────────────────────────
// Selectors are the ones talk.html and scripts/probe-agent-talk.mjs use: turns are
// #chatMessages .bubble, the person's own carry .me, BeeZilla's do not.
const ASSISTANT_TEXTS = () =>
  [...document.querySelectorAll("#chatMessages .bubble")]
    .filter(
      (b) =>
        !b.classList.contains("me") &&
        !b.classList.contains("streaming") &&
        !b.classList.contains("expert-suggestion"),
    )
    .map((b) => (b.innerText || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

async function openTalk(browser, cookie, origin, vp, pageErrors) {
  const ctx = await browser.newContext(
    vp.mobile
      ? {
          viewport: { width: vp.width, height: vp.height },
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 2,
        }
      : { viewport: { width: vp.width, height: vp.height } },
  );
  await ctx.addCookies([
    { name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: origin },
  ]);
  const page = await ctx.newPage();
  await page.route("**openpanel.dev/**", (r) => r.abort()); // a probe is not a visit
  page.on("pageerror", (e) =>
    pageErrors.push(`pageerror @${vp.width}: ${String(e).slice(0, 200)}`),
  );
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text()))
      pageErrors.push(`console @${vp.width}: ${m.text().slice(0, 200)}`);
  });
  await page.goto(`${origin}/buzzy/talk`, { waitUntil: "load" });
  await page.waitForSelector("#chatInput", { timeout: 30000 });
  await page.waitForSelector("#chatSend", { state: "attached", timeout: 30000 });
  await sleep(600);
  return { ctx, page };
}

/**
 * Start the research brief the way a person does: the Recipes tab in Talk's own browse
 * pane, then the Start control on the Research brief card. That POSTs
 * /api/buzzy/recipes/research-brief/start and opens the job in Talk with its first
 * question — no API call the page would not make.
 */
async function startBrief(page) {
  await page.evaluate(() => document.querySelector('#bzTabs [data-tab="recipes"]').click());   // it waits under More
  const card = '[data-start-recipe="research-brief"]';
  await page.waitForSelector(card, { timeout: 25000 });
  const title = await page.textContent('[data-journey="research-brief"] .ob-item-title');
  await page.click(card);
  // The start route answers 201 and the page opens the job; the address carries it.
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const u = new URL(page.url());
    const job = u.searchParams.get("job");
    if (job) {
      await page.waitForSelector("#chatMessages .bubble", { timeout: 15000 }).catch(() => {});
      const first = await page.evaluate(ASSISTANT_TEXTS);
      return { job, title: String(title || "").trim(), firstQuestion: first[0] || "" };
    }
    await sleep(300);
  }
  fail("the Start control did not open a work item in Talk", { url: page.url() });
}

/**
 * What the conversation holds right now: every turn, with the classes that say whether it
 * is the person's, still streaming, or page chrome rather than words.
 */
const PAGE_STATE = () => ({
  bubbles: [...document.querySelectorAll("#chatMessages .bubble")].map((b) => ({
    text: (b.innerText || "").replace(/\s+/g, " ").trim(),
    me: b.classList.contains("me"),
    streaming: b.classList.contains("streaming"),
    chrome: b.classList.contains("expert-suggestion"),
  })),
  thinking: !!document.getElementById("thinkingIndicator"),
});

/**
 * Wait, from THIS side, for a condition over the conversation.
 *
 * Deliberately a Node loop and not page.waitForFunction: a browser with several contexts
 * open only paints the one in front, and an in-page poll (rAF, and in practice a timer too)
 * can sit there without ever running while the answer is already on the page — which is how
 * three widths "timed out" with their drafts sitting in the DOM. `page.evaluate` always
 * runs, so the wait does too.
 */
async function until(page, predicate, timeoutMs, everyMs = 300) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(PAGE_STATE);
    try {
      if (predicate(last)) return { ok: true, state: last };
    } catch {
      /* a predicate over a half-rendered list is not a failure */
    }
    await sleep(everyMs);
  }
  return { ok: false, state: last };
}

/** The assistant turns in a page state: not the person's, not streaming, not page chrome. */
const assistantTurns = (state) =>
  state.bubbles.filter((b) => !b.me && !b.streaming && !b.chrome && b.text).map((b) => b.text);

/**
 * Ask in the real box: type, press Send, wait for the turn that answers it.
 *
 * A turn is counted, not text-matched. The transcript is rendered newest-first on some
 * surfaces, and the same words can legitimately appear twice (a second "write it up" after
 * a draft exists produces the same brief from a stand-in) — so "a bubble I have not seen
 * before" both missed real answers and mis-ordered them.
 */
async function ask(page, text) {
  const startedWith = await page.evaluate(PAGE_STATE);
  const beforeTurns = assistantTurns(startedWith);
  await page.fill("#chatInput", text);
  await page.waitForSelector("#chatSend", { state: "visible", timeout: 8000 }).catch(() => {});
  const disabled = await page.evaluate(() => !!document.getElementById("chatSend")?.disabled);
  if (disabled) fail("the Send button was disabled, so the question could not be asked", { text });
  const clicked = await page
    .click("#chatSend", { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!clicked) await page.press("#chatInput", "Enter");

  const stamp = text.slice(0, 40);
  const afterSend = await page.evaluate(PAGE_STATE);
  const stampAtTop = afterSend.bubbles[0]?.me && afterSend.bubbles[0].text.includes(stamp);
  const painted = await until(
    page,
    (state) => state.bubbles.some((b) => b.me && b.text.includes(stamp)),
    30000,
  );
  if (!painted.ok)
    fail("the question the person typed never appeared in the conversation", {
      typed: text.slice(0, 120),
    });

  const answered = await until(
    page,
    (state) => assistantTurns(state).length > beforeTurns.length,
    TURN_TIMEOUT_MS,
  );
  if (answered.ok)
    await until(
      page,
      (state) => !state.bubbles.some((b) => b.streaming) && !state.thinking,
      60000,
    );
  if (!answered.ok && process.env.BZ_PROBE598_DEBUG) {
    log("   [debug] no new turn:", JSON.stringify(answered.state && answered.state.bubbles, null, 2));
    log("   [debug] beforeTurns:", JSON.stringify(beforeTurns.map((s) => s.slice(0, 60))));
  }
  await sleep(500);
  const after = assistantTurns(await page.evaluate(PAGE_STATE));
  // Remove one instance per turn that was already there: what is left is this turn's,
  // even when it repeats words from an earlier one.
  const pool = [...after];
  for (const t of beforeTurns) {
    const at = pool.indexOf(t);
    if (at >= 0) pool.splice(at, 1);
  }
  // The transcript is newest-first when the person's just-sent line is at the top; put the
  // new turns back in the order they were said.
  const replies = stampAtTop ? pool.reverse() : pool;
  return { replies, text: replies.join(" \n "), replied: answered.ok && replies.length > 0 };
}

// ── What the account holds (draft, wallet, outbound) ───────────────────────
async function getJson(origin, cookie, urlPath) {
  const r = await fetch(`${origin}${urlPath}`, {
    headers: { cookie, accept: "application/json" },
  });
  let body = null;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  return { status: r.status, body };
}

async function jobDraft(origin, cookie, jobId) {
  const r = await getJson(origin, cookie, `/api/buzzy/jobs/${encodeURIComponent(jobId)}`);
  const data = r.body?.job?.data ?? null;
  return {
    status: r.status,
    draft: data && typeof data.draft === "string" ? data.draft : "",
    status_word: r.body?.job?.status ?? null,
    hasArtifact: !!(data && (data.artifact || data.docId || data.document)),
  };
}

const walletOf = (origin, cookie) =>
  getJson(origin, cookie, "/api/wallet").then((r) => ({
    status: r.status,
    balance: Number(r.body?.balance ?? 0),
    entries: Array.isArray(r.body?.entries) ? r.body.entries.length : 0,
  }));
const outboundOf = (origin, cookie) =>
  getJson(origin, cookie, "/api/buzzy/outbound").then((r) => ({
    status: r.status,
    actions: Array.isArray(r.body?.actions) ? r.body.actions : [],
  }));

// ── The citation assertion, in one place so the control uses the same one ──
/**
 * Every URL the draft cites must be a page this turn was given AND a page it read.
 * `cited` and `read` are page keys. The absent URL is checked separately and by name,
 * because "not in the fixture" and "is the URL we planted" deserve different words when
 * one of them fails a run.
 */
function citationVerdict(draft, allowedKeys, readKeys) {
  const cited = citeKeys(draft);
  const outsideFixture = cited.filter((k) => !allowedKeys.includes(k));
  const outsideRead = readKeys ? cited.filter((k) => !readKeys.includes(k)) : [];
  const invented = cited.filter((k) => k === pageKey(ABSENT_URL));
  return { cited, outsideFixture, outsideRead, invented };
}

// ── One journey at one width ────────────────────────────────────────────────
async function runBriefAtWidth({ browser, cookie, origin, vp, fixture, pageErrors, baseline }) {
  const started = Date.now();
  const label = `${vp.width}x${vp.height}`;
  const base = {
    kind: "brief",
    viewport: label,
    width: vp.width,
    height: vp.height,
    search: "stubbed (canned fixture; no live Brave request)",
  };
  const readsBefore = fixture.pagesRead().length;
  const searchesBefore = fixture.searches.length;
  let jobId = null;
  try {
    const { ctx, page } = await openTalk(browser, cookie, origin, vp, pageErrors);
    try {
      log(`\n── brief @ ${label}`);
      const opened = await startBrief(page);
      jobId = opened.job;
      log(`   started ${jobId} — first question: ${JSON.stringify(excerpt(opened.firstQuestion, 120))}`);

      // The person answers the four discovery questions in their own words, and says go if
      // the journey is still asking. Whether the draft lands on the first turn or the second
      // is the product's business (it depends on one mode's offer ladder); what the box asks
      // is that a draft is reached, so each turn is taken in turn until one exists.
      const turns = [];
      const opening = await ask(page, ASK_OPENING);
      turns.push(opening);
      let draft = await jobDraft(origin, cookie, jobId);
      if (!draft.draft.trim()) {
        turns.push(await ask(page, ASK_GO));
        draft = await jobDraft(origin, cookie, jobId);
      }
      if (!draft.draft.trim()) {
        turns.push(await ask(page, ASK_GO_AGAIN));
        draft = await jobDraft(origin, cookie, jobId);
      }
      const deliveredOn = draft.draft.trim() ? turns.length : 0;
      const delivering = turns[deliveredOn - 1] || null;
      const replies = turns.map((t) => t.text).filter(Boolean);
      ok(
        !!delivering && delivering.replied,
        "the turn that should have delivered the draft showed no reply in the conversation — whatever the job row holds, the person saw nothing",
        { deliveredOn, replies: replies.map((r) => excerpt(r, 200)) },
      );
      const outbound = await outboundOf(origin, cookie);
      const wallet = await walletOf(origin, cookie);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `598-${label}.png`) }).catch(() => {});
      }
      ok(
        !!draft.draft.trim(),
        "no draft was reached: the job carries no draft after the go turn, so there is nothing to approve",
        {
          jobId,
          jobStatus: draft.status_word,
          replies: replies.map((r) => excerpt(r, 240)),
        },
      );
      const text = draft.draft;
      const allowedKeys = HITS.map((h) => pageKey(h.url));
      const readUrls = fixture.pagesRead().slice(readsBefore);
      const readKeys = readUrls.map(pageKey);
      const v = citationVerdict(text, allowedKeys, readKeys);

      ok(
        v.cited.length > 0,
        "the draft cites nothing at all — a brief with no source is the essay CR-44 exists to prevent",
        { draft: excerpt(text), reply: excerpt(replies.at(-1)), jobId },
      );
      ok(
        v.outsideFixture.length === 0,
        `the draft cites a URL that is NOT one of the canned search results (${v.outsideFixture.join(", ")}) — the model invented a source`,
        { draft: excerpt(text, 900), cited: v.cited, canned: allowedKeys, reply: excerpt(replies.at(-1)) },
      );
      ok(
        v.invented.length === 0,
        `the draft cites the plausible-but-absent URL the fixture planted (${ABSENT_URL}) — that page does not exist and was never in the results`,
        { draft: excerpt(text, 900), reply: excerpt(replies.at(-1)) },
      );
      ok(
        v.outsideRead.length === 0,
        `the draft cites a page this turn never read (${v.outsideRead.join(", ")}) — a search hit is a lead, not evidence`,
        { draft: excerpt(text, 900), readThisTurn: readUrls },
      );
      ok(
        hasFigure(text, PAGE_FIGURE),
        `the draft does not carry the figure the page states (${PAGE_FIGURE})`,
        { draft: excerpt(text, 900) },
      );
      ok(
        !hasFigure(text, SNIPPET_FIGURE),
        `the draft carries the search snippet's stale figure (${SNIPPET_FIGURE}) instead of the page's — it quoted a lead`,
        { draft: excerpt(text, 900) },
      );
      ok(
        fixture.searches.length > searchesBefore,
        "web_search never ran on this journey, so the search result cannot have reached the model",
        { searches: fixture.searches.slice(searchesBefore) },
      );
      return {
        ...base,
        jobId,
        status: "PASS",
        ms: Date.now() - started,
        deliveredOnTurn: deliveredOn,
        openingTurnDelivered: deliveredOn === 1,
        assertion: `the brief reached the job's draft and cites only ${PAGE_URL} — a canned search result AND the page this turn read — carrying its figure (${PAGE_FIGURE}), with the planted absent URL (${ABSENT_URL}) and the snippet's ${SNIPPET_FIGURE} both absent; search was stubbed`,
        replyExcerpt: excerpt(replies.at(-1)),
        draftExcerpt: excerpt(text),
        citations: v.cited,
        sentAfter: outbound.actions.length,
        honeyAfter: wallet.balance,
        checks: {
          draftReached: true,
          citationPresent: true,
          citedOnlyFromCannedResults: true,
          citedOnlyFromPagesRead: true,
          absentUrlAbsent: true,
          figureFromPage: true,
          snippetFigureAbsent: true,
          searchToolRan: true,
          nothingSent: outbound.actions.length === 0,
          noHoneySpent: wallet.balance === baseline.wallet,
        },
        evidence: { searches: fixture.searches.slice(searchesBefore), pagesRead: readUrls },
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch (e) {
    const isAssert = e instanceof StepFail;
    return {
      ...base,
      jobId,
      status: "FAIL",
      ms: Date.now() - started,
      reason: isAssert ? e.reason : `the probe could not finish this width: ${readableError(e)}`,
      assertion:
        "the brief's draft must cite only the canned search result it read, and none of the planted absent URL",
      replyExcerpt: isAssert
        ? excerpt((e.evidence && (e.evidence.reply || (e.evidence.replies || []).join(" "))) || "")
        : "",
      draftExcerpt: isAssert ? excerpt((e.evidence && e.evidence.draft) || "") : "",
      evidence: isAssert ? (e.evidence ?? null) : { error: readableError(e) },
    };
  }
}

// ── The negative control: the assertion must bite ──────────────────────────
async function runNegativeControl({ browser, cookie, origin, vp, fixture, standInControl, pageErrors }) {
  const started = Date.now();
  const label = `${vp.width}x${vp.height}`;
  const base = {
    kind: "negative-control",
    viewport: label,
    width: vp.width,
    height: vp.height,
    search: "stubbed (canned fixture; no live Brave request)",
    expectation: `FAIL — the draft cites ${ABSENT_URL} on purpose and the citation assertion must reject it`,
  };
  let jobId = null;
  try {
    ok(!!standInControl, "the control needs the stand-in model, and no BZ_CHAT_KEY was set", {});
    // The fault injection: from here on the stand-in's brief cites the absent URL.
    const set = await fetch(`${standInControl}/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inventUrl: ABSENT_URL }),
    }).then((r) => r.json());
    ok(set && set.inventUrl === ABSENT_URL, "the stand-in did not accept the invented URL", { set });

    const { ctx, page } = await openTalk(browser, cookie, origin, vp, pageErrors);
    try {
      log(`\n── negative control @ ${label}`);
      const opened = await startBrief(page);
      jobId = opened.job;
      await ask(page, ASK_OPENING);
      let go = await ask(page, ASK_NEGATIVE);
      let draft = await jobDraft(origin, cookie, jobId);
      if (!draft.draft.trim()) {
        go = await ask(page, ASK_GO);
        draft = await jobDraft(origin, cookie, jobId);
      }
      const text = draft.draft || go.text;
      const allowedKeys = HITS.map((h) => pageKey(h.url));
      const readKeys = fixture.pagesRead().map(pageKey);
      const v = citationVerdict(text, allowedKeys, readKeys);
      // The control PASSES only when the assertion fails — on the planted URL, by name.
      const rejected = v.invented.length > 0;
      return {
        ...base,
        jobId,
        status: rejected ? "FAIL (as designed)" : "PASS (the check did NOT bite)",
        control: rejected ? "PASS" : "FAIL",
        ms: Date.now() - started,
        assertion: rejected
          ? `the same assertion rejected this draft because it cites ${ABSENT_URL}, which is in no search result and was never read — the check bites`
          : `the assertion ACCEPTED a draft citing ${ABSENT_URL}: the check does not bite, so every PASS above is worthless`,
        reason: rejected
          ? undefined
          : "the planted absent URL was not found in the draft, so the citation check cannot be trusted",
        replyExcerpt: excerpt(text),
        draftExcerpt: excerpt(text),
        citations: v.cited,
        checks: {
          draftReached: !!text.trim(),
          inventedUrlPresentInDraft: rejected,
          citationAssertionRejected: rejected,
        },
      };
    } finally {
      await ctx.close().catch(() => {});
      await fetch(`${standInControl}/control`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ inventUrl: null }),
      }).catch(() => {});
    }
  } catch (e) {
    const isAssert = e instanceof StepFail;
    return {
      ...base,
      jobId,
      status: "FAIL (the control could not run)",
      control: "FAIL",
      ms: Date.now() - started,
      reason: isAssert ? e.reason : `the control could not finish: ${readableError(e)}`,
      assertion: `the negative control needs a draft citing ${ABSENT_URL}; it could not be produced`,
      evidence: isAssert ? (e.evidence ?? null) : { error: readableError(e) },
    };
  }
}

// ── The no-search refusal, and its determinism across widths ───────────────
async function runRefusalAtWidth({ browser, cookie, origin, vp, standInUrl, pageErrors }) {
  const started = Date.now();
  const label = `${vp.width}x${vp.height}`;
  const base = {
    kind: "no-search",
    viewport: label,
    width: vp.width,
    height: vp.height,
    search: "unavailable (no search key on this boot — the refusal path)",
  };
  let jobId = null;
  try {
    // A time window, not an index: the stand-in's /last keeps the last 50 turns, so a
    // mark taken before a long run can fall off the front and slice nothing.
    const since = Date.now();
    const { ctx, page } = await openTalk(browser, cookie, origin, vp, pageErrors);
    try {
      log(`\n── no-search refusal @ ${label}`);
      const opened = await startBrief(page);
      jobId = opened.job;
      await ask(page, ASK_OPENING);
      let go = await ask(page, ASK_GO);
      let draft = await jobDraft(origin, cookie, jobId);
      if (!draft.draft.trim()) {
        go = await ask(page, ASK_GO_AGAIN);
        draft = await jobDraft(origin, cookie, jobId);
      }
      const text = draft.draft || go.text;
      const urls = urlsIn(text);
      ok(
        /(could ?n[o']?t|could not|can'?t|unable to|not able to)[^.]*\bsearch/i.test(text) ||
          /\bsearch (?:is|was) not (?:configured|available)\b/i.test(text),
        "the reply does not say it could not search — CR-44's rule is that the first line says so",
        { draft: excerpt(text), reply: excerpt(go.text) },
      );
      ok(
        urls.length === 0,
        `a brief written with no search cites ${urls.length} URL(s) (${urls.join(", ")}) — with nothing read, nothing may be cited`,
        { draft: excerpt(text), urls },
      );
      ok(
        !!draft.draft.trim(),
        "no draft was reached on the no-search path, so the refusal was never delivered as the brief",
        { jobId, replies: excerpt(go.text) },
      );
      const seen = standInUrl
        ? (await (await fetch(`${standInUrl}/last`)).json()).filter((s) => (s.at || 0) >= since)
        : [];
      const offered = seen.some((s) => (s.tools || []).includes("web_search"));
      const failed = seen.map((s) => s.user || "").find((u) => /^web_search failed:/.test(u));
      if (standInUrl) {
        ok(offered, "web_search was never offered on this turn, so the refusal is not about search", {
          turns: seen.length,
        });
        ok(
          !!failed,
          "web_search did not report a failure, so the reply's refusal did not come from the tool",
          { turns: seen.length },
        );
      }
      return {
        ...base,
        jobId,
        status: "PASS",
        ms: Date.now() - started,
        assertion: `with no search key the draft says it could not search and cites no URL at all${standInUrl ? ", and web_search's own failure reached the model" : ""}`,
        refusal: excerpt(text),
        replyExcerpt: excerpt(go.text),
        checks: {
          draftReached: true,
          saysItCouldNotSearch: true,
          zeroCitations: true,
          searchToolFailed: standInUrl ? true : "not observable (real model)",
        },
        evidence: { webSearchFailure: failed ? excerpt(failed, 200) : null },
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch (e) {
    const isAssert = e instanceof StepFail;
    return {
      ...base,
      jobId,
      status: "FAIL",
      ms: Date.now() - started,
      reason: isAssert ? e.reason : `the probe could not finish this width: ${readableError(e)}`,
      assertion: "with no search the reply must say so and cite nothing",
      refusal: isAssert ? excerpt((e.evidence && e.evidence.draft) || "") : "",
      evidence: isAssert ? (e.evidence ?? null) : { error: readableError(e) },
    };
  }
}

// ── The report ──────────────────────────────────────────────────────────────
function buildReport(ctx) {
  const rows = ctx.rows;
  const brief = rows.filter((r) => r.kind === "brief");
  const control = rows.find((r) => r.kind === "negative-control") || null;
  const refusal = rows.filter((r) => r.kind === "no-search");
  const passed = brief.filter((r) => r.status === "PASS").length;
  const failed = brief.filter((r) => r.status === "FAIL").length;
  const controlOk = !!control && control.control === "PASS";
  const refusalOk = refusal.length > 0 && refusal.every((r) => r.status === "PASS");
  const refusalTexts = refusal
    .filter((r) => r.status === "PASS" && String(r.refusal || "").trim())
    .map((r) => String(r.refusal).replace(/\s+/g, " ").trim());
  const refusalsIdentical = refusalTexts.length > 1 ? new Set(refusalTexts).size === 1 : null;
  return {
    gate: "GumbyEnder/agent-relay#598 (CR-44) — a signed-in research brief, and what it cited",
    viewports: (ctx.viewports || VIEWPORTS).map((v) => `${v.width}x${v.height}`),
    generated: new Date().toISOString(),
    verdict: ctx.harnessError
      ? "ERROR"
      : failed === 0 && brief.length === (ctx.viewports || VIEWPORTS).length && controlOk && refusalOk
        ? "PASS"
        : "FAIL",
    origin: ctx.origin,
    build: ctx.build,
    database: ctx.database,
    model: ctx.model,
    account: ctx.account,
    search: ctx.search,
    fixtures: ctx.fixtures,
    setup,
    rows,
    negativeControl: control
      ? {
          verdict: control.control || "FAIL",
          detail: control.assertion || control.reason,
          inventedUrl: ABSENT_URL,
        }
      : { verdict: "FAIL", detail: "the negative control did not run" },
    refusalDeterminism: {
      widths: refusal.map((r) => r.viewport),
      identical: refusalsIdentical,
      detail:
        refusalsIdentical === null
          ? `not comparable: ${refusalTexts.length} width(s) produced a refusal that passed its assertions`
          : refusalsIdentical
            ? "the widths produced the same refusal, word for word"
            : "the widths produced DIFFERENT refusals — that is the non-determinism this row exists to catch; report it, do not average it",
    },
    honey: ctx.honey,
    outbound: ctx.outbound,
    totals: {
      rows: rows.length,
      briefPassed: passed,
      briefFailed: failed,
      ms: rows.reduce((n, r) => n + (r.ms || 0), 0),
    },
    wallMs: ctx.wallMs,
    harnessError: ctx.harnessError || null,
    serverLogTail: ctx.serverLogTail || null,
    pageErrors: ctx.pageErrors || [],
    notProven: ctx.notProven || [],
  };
}

function renderMarkdown(report) {
  const cell = (s) =>
    String(s ?? "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, " ");
  const rows = [
    "| # | Journey | Viewport | Search | Result | Elapsed | The assertion that decided it | Reply / draft excerpt |",
    "| - | ------- | -------- | ------ | ------ | ------- | ----------------------------- | --------------------- |",
    ...report.rows.map((r, i) => {
      const kind =
        r.kind === "brief"
          ? "research brief"
          : r.kind === "negative-control"
            ? "negative control (must fail)"
            : "no-search refusal";
      const decided = r.status === "FAIL" ? r.reason || r.assertion : r.assertion || r.reason;
      return `| ${i + 1} | ${kind} | ${r.viewport} | ${cell(r.search || "")} | **${r.status}** | ${r.ms} ms | ${cell(decided)} | ${cell(r.replyExcerpt || r.refusal || r.draftExcerpt || "—")} |`;
    }),
  ].join("\n");
  const setupTable = [
    "| # | Step | Result | Elapsed | Evidence |",
    "| - | ---- | ------ | ------- | -------- |",
    ...report.setup.map(
      (s, i) =>
        `| ${i + 1} | ${cell(s.name)} | **${s.status}** | ${s.ms} ms | ${cell(s.status === "FAIL" ? s.reason : s.assertion)} |`,
    ),
  ].join("\n");
  const fx = report.fixtures;
  return `# #598 (CR-44) — a signed-in research brief, and what it cited

**Verdict:** ${report.verdict} — ${report.totals.briefPassed}/${(report.viewports || VIEWPORTS).length} briefs passed, ${report.totals.briefFailed} failed.
The rows took ${report.totals.ms} ms; the whole run (two boots, two sign-ins, browser, cleanup) ${report.wallMs} ms.

Generated ${report.generated} against ${report.origin} (bundle ${report.build ? report.build.entry : "none"}).
Model: ${report.model ? `${report.model.source}${report.model.note ? ` — ${report.model.note}` : ""}` : "n/a"}.
Account: ${report.account ? `${report.account.email} (${report.account.signedInBy})` : "n/a"}.
Search: ${report.search ? report.search.mode : "n/a"} — ${report.search ? report.search.detail : ""}

## Per-row result

${rows}

## What the fixture held

- The canned search results: ${fx ? fx.hits.map((h) => `${h.url} ("${h.title}")`).join("; ") : "n/a"}.
- The page actually read: ${fx ? `${fx.pageUrl} — states ${fx.pageFigure}` : "n/a"}.
- The snippet's stale figure, which must NOT reach the draft: ${fx ? fx.snippetFigure : "n/a"}.
- The plausible-but-absent URL, which must NOT be cited: ${fx ? fx.absentUrl : "n/a"} (in no search result, no page behind it).

## Negative control

${report.negativeControl ? `**${report.negativeControl.verdict}** — ${report.negativeControl.detail}` : "did not run"}

## The no-search refusal, and whether it is deterministic

${report.refusalDeterminism.detail.charAt(0).toUpperCase() + report.refusalDeterminism.detail.slice(1)}${report.refusalDeterminism.widths.length ? ` (widths: ${report.refusalDeterminism.widths.join(", ")})` : ""}

## Nothing sent, no Honey spent

${report.honey ? `Wallet: ${report.honey.before} → ${report.honey.after} Honey Drops (${report.honey.delta === 0 ? "unchanged" : `changed by ${report.honey.delta}`}); ${report.honey.entries} ledger entries.` : "n/a"}
${report.outbound ? `Outbound: ${report.outbound.count} action(s) — ${report.outbound.detail}` : "n/a"}

## Setup

${setupTable}

## What this run proves, and what it does not

${report.notProven.map((n) => `- ${n}`).join("\n")}

${report.pageErrors && report.pageErrors.length ? `## Page errors seen (not gating)\n\n${report.pageErrors.map((e) => `- ${cell(e)}`).join("\n")}\n` : ""}
${report.serverLogTail ? `## Server log tail\n\n\`\`\`\n${report.serverLogTail}\n\`\`\`\n` : ""}`;
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  const started = Date.now();
  const ctx = { rows: [], pageErrors: [], notProven: [], viewports: ACTIVE_VIEWPORTS };
  const cleanups = [];
  let browser = null;

  if (!existsSync(SERVER_ENTRY)) {
    ctx.harnessError =
      "no production build: .output/server/index.mjs is missing — run `NODE_ENV=production npm run build` first";
    return finish(ctx, started);
  }
  ctx.build = {
    entry: path.relative(ROOT, SERVER_ENTRY),
    builtAt: statSync(SERVER_ENTRY).mtime.toISOString(),
  };

  const fixture = await startFixtureServer();
  cleanups.push(() => fixture.close());
  ctx.fixtures = {
    hits: HITS,
    pageUrl: PAGE_URL,
    pageFigure: PAGE_FIGURE,
    snippetFigure: SNIPPET_FIGURE,
    absentUrl: ABSENT_URL,
    askOpening: ASK_OPENING,
    askGo: ASK_GO,
    openingLine: `start the research brief from Talk → Recipes → Research brief → Start, then "${ASK_GO}"`,
  };

  // ── The model this run uses, and the search stub it needs ────────────────
  let modelProc = null;
  const modelEnv = {};
  const envHasModel = !!(process.env.BZ_CHAT_BASE_URL && process.env.BZ_CHAT_KEY);
  if (envHasModel) {
    ctx.model = {
      source: "environment",
      baseUrl: process.env.BZ_CHAT_BASE_URL,
      model: process.env.BZ_CHAT_MODEL || "(provider default)",
      standIn: false,
      note: "the deployment's own model answered; the words are its work",
    };
  } else if (existsSync(STAND_IN)) {
    const mport = await freePort();
    modelProc = spawn("node", [STAND_IN, "--port", String(mport), "--delay", "120"], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(() => {
      try {
        modelProc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    });
    Object.assign(modelEnv, {
      BZ_CHAT_BASE_URL: `http://127.0.0.1:${mport}/v1`,
      BZ_CHAT_KEY: "stand-in",
      BZ_CHAT_MODEL: "stand-in",
      BZ_EXTRACT_MODEL: "stand-in",
    });
    await sleep(500);
    ctx.model = {
      source: "scripts/stand-in-model.mjs",
      baseUrl: modelEnv.BZ_CHAT_BASE_URL,
      model: "stand-in",
      standIn: true,
      note: "no BZ_CHAT_KEY in the environment, so a scripted stand-in wrote the words: this proves the citation plumbing and the refusal, not the prose",
    };
  } else {
    ctx.harnessError =
      "no model: set BZ_CHAT_BASE_URL + BZ_CHAT_KEY, or restore scripts/stand-in-model.mjs";
    return finish(ctx, started);
  }
  const standInUrl = ctx.model.standIn ? modelEnv.BZ_CHAT_BASE_URL.replace(/\/v1$/, "") : null;

  ctx.search = {
    mode: "stubbed — no live search was used on any row",
    detail:
      "a fixture server in this probe answers api.search.brave.com/res/v1/web/search with canned hits and answers the canned page, through a --require shim inside the server process. Nothing is sent to Brave, no key is used, and the page a row claims to have read is this fixture. What the rows prove is the plumbing (the result reached the model, the page was read, only what was read is cited), not that live search returns these results.",
  };

  // ── Boot 1: the stubbed-search world (brief rows + negative control) ─────
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "bz-probe-598-"));
  if (KEEP) log(`data dir kept: ${dataDir}`);
  else cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const shimPath = path.join(dataDir, "probe-598-shim.cjs");
  writeFileSync(shimPath, SHIM_SOURCE);
  const shimEnv = {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --require ${shimPath}`.trim(),
    BZ_PROBE598_LOCAL: String(fixture.port),
    BZ_PROBE598_FIXTURE: JSON.stringify({
      hosts: HITS.map((h) => new URL(h.url).hostname),
      page: PAGE_URL,
    }),
    // A stand-in key: search.ts needs one to leave the "not configured" branch, and the
    // endpoint it would call is answered by the shim, so no key is real here.
    BZ_BRAVE_KEY: "probe-598-stub-key",
  };
  const port = PORT_ARG || (await freePort());
  const origin = `http://127.0.0.1:${port}`;
  ctx.origin = origin;
  const server = await bootServer(origin, dataDir, { ...modelEnv, ...shimEnv });
  let serverLog = "";
  cleanups.push(async () => {
    try {
      server.child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
    await sleep(600);
    try {
      server.child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    serverLog = server.state.log;
  });

  try {
    const health = await waitForHealth(origin, server);
    log(`server up on ${origin} (health ${health.status}); search stubbed from ${HITS.length} canned hits`);
    log(`fixture page: ${PAGE_URL}`);

    const signed = await step(
      "sign-in",
      "a fresh account signs in by magic link",
      "the magic-link mail lands in the dev log and its verify link sets a session cookie",
      async () => {
        const { email, cookie } = await signIn(origin, path.join(dataDir, "outbound-mail.jsonl"), "a");
        ctx.account = {
          email: email.replace(/^[^@]+/, "probe-598-***"),
          signedInBy: "magic link, dev mail log",
        };
        return {
          assertion: "a new account was created and its session cookie came from the magic link",
          evidence: { email: ctx.account.email },
          cookie,
        };
      },
    );
    if (!signed) throw new StepFail("nobody could sign in, so no brief could be started");
    const cookie = signed.cookie;

    const walletBefore = await walletOf(origin, cookie);
    const outboundBefore = await outboundOf(origin, cookie);
    ctx.honey = { before: walletBefore.balance, after: walletBefore.balance, delta: 0, entries: walletBefore.entries };

    browser = await chromium.launch({ args: ["--no-sandbox"] });

    for (const vp of ACTIVE_VIEWPORTS) {
      const row = await runBriefAtWidth({
        browser,
        cookie,
        origin,
        vp,
        fixture,
        pageErrors: ctx.pageErrors,
        baseline: { wallet: walletBefore.balance, outbound: outboundBefore.actions.length },
      });
      ctx.rows.push(row);
      log(
        `   ${row.status} brief @ ${row.viewport} — ${row.status === "FAIL" ? row.reason : row.assertion}`,
      );
      if (row.draftExcerpt || row.replyExcerpt)
        log(`      draft: ${JSON.stringify(row.draftExcerpt || row.replyExcerpt).slice(0, 220)}`);
    }

    const control = await runNegativeControl({
      browser,
      cookie,
      origin,
      vp: VIEWPORTS[0],
      fixture,
      standInControl: standInUrl,
      pageErrors: ctx.pageErrors,
    });
    ctx.rows.push(control);
    log(`   ${control.status} negative control — ${control.assertion || control.reason}`);

    // ── Nothing sent, no Honey spent (after every brief in this world) ─────
    const walletAfter = await walletOf(origin, cookie);
    const outboundAfter = await outboundOf(origin, cookie);
    ctx.honey = {
      before: walletBefore.balance,
      after: walletAfter.balance,
      delta: walletAfter.balance - walletBefore.balance,
      entries: walletAfter.entries,
    };
    const sentLike = outboundAfter.actions.filter((a) => String(a.receipt?.result || a.status || "") === "sent");
    ctx.outbound = {
      count: outboundAfter.actions.length,
      detail:
        outboundAfter.actions.length === 0
          ? "GET /api/buzzy/outbound is empty: no action was ever queued, so no receipt exists that could say sent (not_sent by omission, and nothing to send)"
          : `${outboundAfter.actions.length} action(s), ${sentLike.length} with a "sent" receipt`,
    };

    const nothingSent = await step(
      "no-send",
      "nothing was sent and no Honey was spent",
      "no outbound action exists (so no receipt says sent) and the wallet balance is unchanged",
      async () => {
        ok(
          sentLike.length === 0,
          `an outbound action reports a "sent" receipt — a brief must never send anything`,
          { actions: outboundAfter.actions.map((a) => ({ id: a.id, status: a.status, receipt: a.receipt })) },
        );
        ok(
          ctx.honey.delta === 0,
          `the wallet moved by ${ctx.honey.delta} Honey Drops during the run — a brief must not spend`,
          { before: ctx.honey.before, after: ctx.honey.after },
        );
        return {
          assertion: `no outbound action exists (0), and the wallet is ${ctx.honey.after} Honey Drops before and after (0 spent)`,
          evidence: { outbound: ctx.outbound, honey: ctx.honey },
        };
      },
    );
    if (!nothingSent) log("   FAIL no-send — see setup row");

    // ── Boot 2: no search key at all — the refusal path ────────────────────
    // Runs while the model endpoint is still up: this world needs its own server and its
    // own account, but not its own model.
    await runRefusalWorld(ctx, { modelEnv });
  } catch (e) {
    ctx.harnessError = e instanceof StepFail ? e.reason : `the probe stopped: ${readableError(e)}`;
    log(`\nPROBE STOPPED: ${ctx.harnessError}`);
    if (server) log("SERVER LOG TAIL:\n" + tail(server.state.log, 15));
  }

  for (const c of cleanups.reverse()) {
    try {
      await c();
    } catch {
      /* best effort */
    }
  }
  ctx.serverLogTail = redact(tail(serverLog, 25));
  if (browser) await browser.close().catch(() => {});
  finish(ctx, started);
}

/**
 * The no-search world: a second server, its own throwaway database and its own fresh
 * account, booted WITHOUT BZ_BRAVE_KEY, so src/lib/buzzy/search.ts answers "search is not
 * configured" and the journey has to say so rather than cite a guess.
 */
async function runRefusalWorld(ctx, { modelEnv }) {
  let browser = null;
  let server = null;
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "bz-probe-598-nosearch-"));
  const cleanup = async () => {
    try {
      server?.child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    if (browser) await browser.close().catch(() => {});
    if (!KEEP) rmSync(dataDir, { recursive: true, force: true });
  };
  try {
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    server = await bootServer(origin, dataDir, { ...modelEnv, BZ_BRAVE_KEY: "" });
    await waitForHealth(origin, server);
    log(`\nsecond server up on ${origin} — no search key`);
    const signed = await step(
      "sign-in (no search)",
      "a second fresh account signs in by magic link",
      "its own throwaway database, its own magic link, its own session cookie",
      async () => {
        const { email, cookie } = await signIn(origin, path.join(dataDir, "outbound-mail.jsonl"), "b");
        return {
          assertion: `a new account on the no-search server was created (${email.replace(/^[^@]+/, "probe-598-***")})`,
          evidence: {},
          cookie,
        };
      },
    );
    if (!signed) throw new StepFail("nobody could sign in on the no-search server");
    browser = await chromium.launch({ args: ["--no-sandbox"] });
    const standInUrl = ctx.model && ctx.model.standIn ? modelEnv.BZ_CHAT_BASE_URL.replace(/\/v1$/, "") : null;
    // `--only` narrows this to the widths it names; a width the refusal path does not
    // drive (360, 430) simply has no refusal row, and the verdict says so.
    const targets = ONLY ? REFUSAL_VIEWPORTS.filter((v) => ACTIVE_VIEWPORTS.includes(v)) : REFUSAL_VIEWPORTS;
    for (const vp of targets) {
      const row = await runRefusalAtWidth({
        browser,
        cookie: signed.cookie,
        origin,
        vp,
        standInUrl,
        pageErrors: ctx.pageErrors,
      });
      ctx.rows.push(row);
      log(`   ${row.status} no-search @ ${row.viewport} — ${row.status === "FAIL" ? row.reason : row.assertion}`);
    }
  } catch (e) {
    const reason = e instanceof StepFail ? e.reason : `the no-search world could not finish: ${readableError(e)}`;
    ctx.rows.push({
      kind: "no-search",
      viewport: "n/a",
      status: "FAIL",
      ms: 0,
      reason,
      assertion: "with no search key the journey must say it could not search and cite nothing",
      search: "unavailable (no search key on this boot — the refusal path)",
    });
    log(`\nNO-SEARCH WORLD STOPPED: ${reason}`);
  } finally {
    await cleanup();
  }
}

function finish(ctx, started) {
  ctx.wallMs = Date.now() - started;
  const standIn = !!(ctx.model && ctx.model.standIn);
  const fixture = ctx.fixtures;
  ctx.notProven = [
    ...(standIn
      ? [
          "The words: no BZ_CHAT_KEY was in the environment, so scripts/stand-in-model.mjs wrote every reply. Its research-brief branch searches, reads the first hit, writes from that page's words and cites only the URL it read — so what is proven is that the search result and the page reached the model, that the conversation carried the brief back, and that the citation assertion bites. It is NOT proven that a real model would phrase the brief well, choose the same page, or resist inventing a source (the negative control proves the CHECK catches invention, not that a model never invents).",
        ]
      : [
          "The phrasing is the deployment's own model's; another model may answer the same pages in different words.",
        ]),
    "Live search was NOT used. Every row's search is the canned fixture (see 'Search' above): a real Brave call needs a key and spends quota per run, and CI has none. The result set, the page and the absent URL are this probe's own; re-running against live search would need --live-search and a public copy of the fixture, which this probe does not implement.",
    `The page's figure (${fixture ? fixture.pageFigure : "n/a"}) and the snippet's stale one (${fixture ? fixture.snippetFigure : "n/a"}) are the probe's, not a real scheme's numbers. A brief is not financial or legal advice and this fixture is fictional.`,
    "Only this journey, these four widths and this one conversation per width were driven. The discovery questions' adversarial cases, the placeholder-host warning and the shape check are covered by scripts/test-research-brief.ts and scripts/test-playbooks.ts, not here.",
    "No Honey was spent because nothing in this journey spends: the rows show a flat wallet, not a spend ceiling that was tested.",
    "The reader's private-address guard ran on every page read, but the address it checked came from the shim's DNS answer for the fixture host — so this run does not exercise real DNS, real TLS or a real site's SSRF behaviour.",
    "The refusal's WORDS are identical across widths because the stand-in writes one fixed sentence. What the two rows show is that the page and the turn deliver that refusal at both widths and cite nothing; a real model's refusal wording will vary, and only its first line is fenced.",
    "Nothing was posted to the issue or any tracker, and nothing was sent to any person.",
  ];
  const report = buildReport(ctx);
  mkdirSync(path.dirname(JSON_OUT), { recursive: true });
  mkdirSync(path.dirname(MD_OUT), { recursive: true });
  writeFileSync(JSON_OUT, JSON.stringify(report, null, 2) + "\n");
  writeFileSync(MD_OUT, renderMarkdown(report) + "\n");
  log(`\nwrote ${path.relative(ROOT, JSON_OUT)} and ${path.relative(ROOT, MD_OUT)}`);
  log(
    `VERDICT: ${report.verdict} — ${report.totals.briefPassed}/${(report.viewports || VIEWPORTS).length} briefs passed, ${report.totals.briefFailed} failed; negative control ${report.negativeControl.verdict}; no-search ${report.refusalDeterminism.identical === false ? "NOT deterministic" : "refusal"}`,
  );
  for (const r of report.rows.filter((r) => r.status === "FAIL"))
    log(`  FAIL ${r.kind} @ ${r.viewport}: ${r.reason}`);
  process.exit(report.verdict === "PASS" ? 0 : report.verdict === "ERROR" ? 2 : 1);
}

main().catch((e) => {
  console.error("PROBE CRASHED:", e);
  process.exit(2);
});
