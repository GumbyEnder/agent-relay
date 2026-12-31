#!/usr/bin/env node
/**
 * CR-35a — the Inspector's tool picker, on the built server, signed in.
 *
 * Not part of the PR: a local QA probe. It needs `node .output/server/index.mjs` on
 * 127.0.0.1:4020 (PGlite, dev inbox) — see buzzy-ops references/local-page-e2e.md.
 *
 *   node scripts/probe-cr35a-inspector.mjs
 */
import { chromium } from "playwright";
import { readFileSync, existsSync, mkdirSync } from "node:fs";

const BASE = process.env.BASE || "http://127.0.0.1:4020";
const MAIL = ".data/outbound-mail.jsonl";
const SHOTS = "/home/gumbyender/.hermes/profiles/buzzy/cache/scratch/cr35a-shots";
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
const check = (name, cond, detail = "") => {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
};

const N = (id, type, name, x, y, config) => ({ id, type, name, x, y, notes: "", config });
const E = (id, from, fromPort, to, toPort = "in", label = "") => ({
  id,
  from: { node: from, port: fromPort },
  to: { node: to, port: toPort },
  label,
  condition: null,
});
const base = (nodes, edges) => ({
  schema: "beezilla/orchestration",
  schemaVersion: 1,
  name: "CR-35a QA flow",
  direction: "TD",
  grid: 16,
  entry: "n_start",
  params: [],
  policy: { maxConcurrency: 4, budgetSec: 900, onError: "stop" },
  nodes,
  edges,
  meta: {},
});
const toolConfig = (tool) => ({
  tool,
  args: {},
  inputs: {},
  output: { name: "output" },
  timeoutSec: 120,
  retries: 0,
  onError: { policy: "stop" },
  needsApproval: false,
});
const approvalConfig = { prompt: "Approve the send", approver: "owner", timeoutSec: 86400, onTimeout: "stop" };

// A — an outbound tool with NO approval on the path: ORCH021 at boot.
const BLOCKED = base(
  [N("n_start", "start", "Start", 64, 64, {}), N("n_tool", "tool", "Send the email", 64, 220, toolConfig("send_email")), N("n_end", "end", "End", 64, 380, { outputs: {} })],
  [E("e1", "n_start", "out", "n_tool"), E("e2", "n_tool", "out", "n_end")],
);
// B — the same step behind an approval's approved exit: valid.
const APPROVED = base(
  [
    N("n_start", "start", "Start", 64, 64, {}),
    N("n_appr", "approval", "Owner approves", 64, 190, approvalConfig),
    N("n_tool", "tool", "Send the email", 64, 330, toolConfig("send_email")),
    N("n_end", "end", "End", 64, 470, { outputs: {} }),
  ],
  [
    E("e1", "n_start", "out", "n_appr"),
    E("e2", "n_appr", "approved", "n_tool", "in", "approved"),
    E("e3", "n_tool", "out", "n_end"),
    E("e4", "n_appr", "rejected", "n_end", "in", "rejected"),
  ],
);

async function readMailUrl(email) {
  for (let i = 0; i < 40; i++) {
    if (existsSync(MAIL)) {
      const lines = readFileSync(MAIL, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to !== email) continue;
          const url =
            mail.actionUrl ||
            (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1] ||
            (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
          if (url) return url.replace(/&amp;/g, "&");
        } catch { /* a partial line, keep reading */ }
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email}`);
}

async function signIn(email) {
  const res = await fetch(`${BASE}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}: ${await res.text()}`);
  const url = await readMailUrl(email);
  const vres = await fetch(url, { redirect: "manual" });
  const raw = vres.headers.getSetCookie?.() ?? [];
  const pairs = raw.map((c) => c.split(";")[0]).filter((c) => c.includes("="));
  if (!pairs.some((c) => /(^|\.)session_token=/.test(c))) throw new Error("no session_token cookie: " + JSON.stringify(pairs.map((c) => c.split("=")[0])));
  return { pairs, location: vres.headers.get("location") || "" };
}

const email = `cr35a-qa-${Date.now()}@example.test`;
const { pairs, location } = await signIn(email);
console.log(`signed in as ${email} (verify -> ${location})`);

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const cookies = pairs.map((c) => {
  const at = c.indexOf("=");
  return { name: c.slice(0, at), value: c.slice(at + 1), domain: "127.0.0.1", path: "/" };
});

async function open(spec, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addCookies(cookies);
  await ctx.addInitScript((s) => {
    localStorage.setItem("bz_orch_spec", JSON.stringify({ spec: s }));
  }, spec);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/buzzy/orchestrate`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-node="n_start"]', { timeout: 15000 });
  return { ctx, page, errors };
}

const issueText = async (page) => (await page.locator("#issueList").innerText()).replace(/\s+/g, " ");
const toolPath = '[data-path$=".config.tool"]';

// ── 1. ORCH021 at boot, then fix it with the picker ──────────────────────
{
  const { ctx, page, errors } = await open(BLOCKED);
  let txt = await issueText(page);
  check("boot: an outbound step with no approval shows ORCH021", /ORCH021/.test(txt), txt);
  check("boot: ORCH021 is worded for a person", /acts outside BeeZilla/.test(txt), txt);
  check("boot: the flow is reported as blocking", /needs fixing/.test(await page.locator("#status").innerText()) && /bad/.test(await page.locator("#status").getAttribute("class")), (await page.locator("#status").innerText()) + " / " + (await page.locator("#status").getAttribute("class")));

  // clicking the issue selects its node — the page's own navigation
  await page.locator("#issueList .issue").first().click();
  await page.waitForSelector(`#inspector select[data-tool-pick]`, { timeout: 5000 });
  const picker = page.locator("#inspector select[data-tool-pick]");
  check("inspector: the tool field is a picker", (await picker.count()) === 1);
  check("inspector: the picker holds every step tool", (await picker.locator("option").count()) >= 31, String(await picker.locator("option").count()));
  check("inspector: three scope groups", (await picker.locator("optgroup").count()) === 3, String(await picker.locator("optgroup").count()));
  const groups = await picker.locator("optgroup").evaluateAll((els) => els.map((e) => e.getAttribute("label")));
  check("inspector: the groups say Read / Write / Outbound", /Read/.test(groups[0]) && /Write/.test(groups[1]) && /Outbound/.test(groups[2]), JSON.stringify(groups));
  const sendEmailOpt = picker.locator('option[value="send_email"]');
  check("inspector: an outbound tool is marked declared, not runnable", /declared, not runnable/.test(await sendEmailOpt.innerText()), await sendEmailOpt.innerText());
  check("inspector: the current name is selected", (await picker.inputValue()) === "send_email", await picker.inputValue());

  // pick a read tool
  await picker.selectOption("web_search");
  await page.waitForTimeout(150);
  txt = await issueText(page);
  const specTool = await page.evaluate(() => {
    const d = window.BZ_ORCH_DEBUG;
    return (d.spec.nodes.find((n) => n.id === "n_tool") || {}).config?.tool;
  });
  check("picker: choosing web_search writes config.tool", specTool === "web_search", String(specTool));
  check("picker: ORCH021 clears", !/ORCH021/.test(txt), txt);
  check("picker: the text box follows the pick", (await page.locator(`#inspector input${toolPath}`).inputValue()) === "web_search");

  // free text: a placeholder saves with a warning
  const box = page.locator(`#inspector input${toolPath}`);
  await box.fill("blog_publish");
  await box.dispatchEvent("change");
  await page.waitForTimeout(150);
  txt = await issueText(page);
  check("free text: an unknown name warns (ORCH022)", /ORCH022/.test(txt) && /not a tool BeeZilla has/.test(txt), txt);
  check("free text: a placeholder does not block", !/ORCH021/.test(txt) && (await page.locator("#status").innerText()) === "valid", (await page.locator("#status").innerText()) + " | " + txt);
  check("free text: the inspector says a run will refuse it", /a run will refuse this step/.test(await page.locator("#inspector").innerText()));

  // and back to an outbound name: the blocking rule returns
  await page.locator("#inspector select[data-tool-pick]").selectOption("send_email");
  await page.waitForTimeout(150);
  txt = await issueText(page);
  check("picker: re-picking send_email brings ORCH021 back", /ORCH021/.test(txt), txt);
  check("no page errors while editing", errors.length === 0, errors.join(" | "));
  await page.screenshot({ path: `${SHOTS}/picker-desktop-1280.png`, fullPage: false });
  await ctx.close();
}

// ── 2. the approved flow is valid, and the node click opens the picker ───
{
  const { ctx, page, errors } = await open(APPROVED);
  const txt = await issueText(page);
  check("approved flow: no ORCH021", !/ORCH021/.test(txt), txt);
  check("approved flow: nothing blocking", (await page.locator("#status").innerText()) === "valid", await page.locator("#status").innerText());
  await page.locator('[data-node="n_tool"]').click({ force: true });
  await page.waitForSelector("#inspector select[data-tool-pick]", { timeout: 5000 });
  check("approved flow: clicking the card opens its picker", (await page.locator("#inspector select[data-tool-pick]").inputValue()) === "send_email");
  check("approved flow: no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
}

// ── 3. phone widths ─────────────────────────────────────────────────────
for (const width of [430, 390, 360]) {
  const { ctx, page, errors } = await open(APPROVED, { width, height: 900 });
  await page.locator('[data-node="n_tool"]').click({ force: true });
  await page.waitForSelector("#inspector select[data-tool-pick]", { timeout: 5000 });
  const m = await page.evaluate(() => {
    const el = document.querySelector("#inspector select[data-tool-pick]");
    const r = el.getBoundingClientRect();
    const panel = document.querySelector("#inspector").getBoundingClientRect();
    return {
      docScroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
      selectW: Math.round(r.width),
      selectH: Math.round(r.height),
      inViewport: r.left >= 0 && r.right <= window.innerWidth + 1 && r.width > 40 && r.height > 10,
      panelW: Math.round(panel.width),
    };
  });
  check(`phone ${width}: no horizontal overflow`, m.docScroll <= m.client + 1, JSON.stringify(m));
  check(`phone ${width}: the picker is laid out and inside the viewport`, m.inViewport, JSON.stringify(m));
  check(`phone ${width}: no page errors`, errors.length === 0, errors.join(" | "));
  await page.screenshot({ path: `${SHOTS}/picker-${width}.png`, fullPage: false });
  console.log(`  ${width}px ${JSON.stringify(m)}`);
  await ctx.close();
}

await browser.close();
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
