/**
 * #21002 item 2 (+ #21021 bare-decimal finding): draft review check must accept
 * the exact computed total of the owner's own sheet rows and survive reload,
 * while still blocking invented totals, invented rows and assistant-only amounts.
 *
 * Runs the page's REAL money-check.js and talk.html review functions in node:vm
 * plus the server's real mentionsInventedAmount so both layers agree.
 * Offline/mocked only. Auto-discovered by scripts/run-sweep-tests.mjs.
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { mentionsInventedAmount, moneyTokenValues } from "../src/lib/buzzy/amounts";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

function sliceFunction(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) return "";
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return "";
}

function sliceAssign(src: string, marker: string): string {
  const start = src.indexOf(marker);
  if (start < 0) return "";
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) {
        const semi = src.indexOf(";", i);
        return src.slice(start, semi + 1);
      }
    }
  }
  return "";
}

const talkSrc = readFileSync("public/buzzy/talk.html", "utf8");
const moneyJs = readFileSync("public/buzzy/money-check.js", "utf8");

function makePage() {
  const moneySandbox: Record<string, unknown> = {};
  runInNewContext(moneyJs, moneySandbox, { filename: "money-check.js" });
  const checkMoney = moneySandbox.checkMoney;

  function stubEl(hidden = false) {
    const set = new Set<string>(hidden ? ["hidden"] : []);
    return {
      value: "",
      textContent: "",
      innerHTML: "",
      disabled: false,
      classList: {
        add: (c: string) => set.add(c),
        remove: (c: string) => set.delete(c),
        contains: (c: string) => set.has(c),
        toggle: (c: string, force?: boolean) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
        },
        _set: set,
      },
    };
  }
  const els: Record<string, ReturnType<typeof stubEl>> = {};
  const getEl = (id: string) => (els[id] ||= stubEl(id === "draftBanner"));
  getEl("draftBanner").classList.remove("hidden");

  const sandbox: Record<string, unknown> = {
    checkMoney,
    window: {},
    SLOT_LABELS: { amount: "Amount" },
    chatState: {
      messages: [] as { role: string; content: string }[],
      slots: {} as Record<string, string>,
      paper: null,
      draftText: "",
      draftVersion: 1,
      draftReady: false,
      approvedText: null,
      outwardConfirmed: false,
      moneyBlocks: false,
    },
    document: { getElementById: getEl },
    draftBodyEl: () => getEl("draftBody"),
    renderSlotChecklist: () => {},
    esc: (s: string) => String(s),
    mdTableToCsv: () => false,
  };
  const code = [
    "draftBodyEl",
    "briefLinesForCheck",
    "paperFactsForCheck",
    "ownerWordsForCheck",
    "currentMoneyCheck",
    "renderMoneyCheck",
    "paintDraftGate",
    "approvalMatches",
    "openDraftReview",
  ].map((n) => sliceFunction(talkSrc, n)).join("\n") + "\n" + sliceAssign(talkSrc, "window.bzApplyMoneyCheck = function");
  runInNewContext(code, sandbox, { filename: "talk.html#money-sheet-total" });
  return { sandbox: sandbox as any, getEl, checkMoney: checkMoney as (input: any) => any };
}

const PROMPT = "Put these into a clean data sheet I can send, with a total row, and state the total in your reply:\n2026-11-03, printer paper, 1240.00; 2026-11-07, courier, 860.50; 2026-11-12, envelopes, 399.99";
const DRAFT = [
  "| Date | Item | Amount |",
  "| --- | --- | --- |",
  "| 2026-11-03 | printer paper | $1,240.00 |",
  "| 2026-11-07 | courier | $860.50 |",
  "| 2026-11-12 | envelopes | $399.99 |",
  "| Total | | $2,500.49 |",
].join("\n");
const REPLY_LEAD = "Here is your sheet — the total is $2,500.49.";

// ── 0. Tokenization: bare 1240.00 included, ISO dates and versions excluded ──
const toks = moneyTokenValues(PROMPT);
check("owner bare 1240.00, 860.50, 399.99 all tokenized", toks.includes("1240.00") && toks.includes("860.50") && toks.includes("399.99"), JSON.stringify(toks));
check("ISO dates never tokenized as money", !toks.some((t) => t.startsWith("2026") || t === "26.11" || t === "20.26"), JSON.stringify(toks));
check("version string 1.1234.56 not tokenized", !moneyTokenValues("v1.1234.56").includes("1234.56"), JSON.stringify(moneyTokenValues("v1.1234.56")));
check("bare integers without decimals still not money", moneyTokenValues("invoice 1042 quantity 2500").length === 0);

// ── 1. Fresh page turn: exact computed total accepted, banner + Approve open ──
{
  const p = makePage();
  p.sandbox.chatState.messages = [
    { role: "user", content: PROMPT },
    { role: "assistant", content: REPLY_LEAD },
  ];
  p.sandbox.openDraftReview(DRAFT);
  const c = p.sandbox.currentMoneyCheck();
  check("fresh: checkMoney blocksApproval === false on $2,500.49 sheet", c && c.blocksApproval === false, JSON.stringify(c?.items));
  check("fresh: no 'nobody supplied that number' warning", !(c?.items || []).some((i: any) => i.tone === "wrong"), JSON.stringify(c?.items));
  check("fresh: chatState.moneyBlocks false and Approve button enabled", p.sandbox.chatState.moneyBlocks === false && p.getEl("approveDraft").disabled === false);
  check("server mentionsInventedAmount agrees FALSE on banner body + owner words", mentionsInventedAmount(DRAFT, p.sandbox.ownerWordsForCheck()) === false);
  check("slot guard not loosened: bare Total $2,500.49 line without sheet rows still flags on server", mentionsInventedAmount("Total $2,500.49", PROMPT) === true);
}

// ── 2. Reload path: fresh page instance + transcript + bzApplyMoneyCheck ──────
{
  const reloaded = makePage();
  // Exactly how talk.html restores transcript rows and repaints a reopened job's banner.
  const transcriptMsgs = [{ role: "user", content: PROMPT }, { role: "assistant", content: REPLY_LEAD }];
  reloaded.sandbox.chatState.messages = transcriptMsgs.map((m) => ({ role: m.role, content: m.content }));
  reloaded.sandbox.bzApplyMoneyCheck = undefined;
  // bzApplyMoneyCheck lives on window inside sandbox
  (reloaded.sandbox as any).window.bzApplyMoneyCheck(null, {}, DRAFT);
  const c = reloaded.sandbox.currentMoneyCheck();
  check("reload: bzApplyMoneyCheck leaves blocksApproval === false on saved $2,500.49 sheet", c && c.blocksApproval === false, JSON.stringify(c?.items));
  check("reload: no money-wrong items and Approve enabled after reload", !(c?.items || []).some((i: any) => i.tone === "wrong") && reloaded.getEl("approveDraft").disabled === false);
}

// ── 3. Wrong totals still block (client AND server) ───────────────────────────
for (const wrongTotal of ["$2,800.00", "$2,500.50", "$2,501.00", "$2,500.48"]) {
  const bad = DRAFT.replace("$2,500.49", wrongTotal);
  const p = makePage();
  p.sandbox.chatState.messages = [{ role: "user", content: PROMPT }];
  p.sandbox.openDraftReview(bad);
  const c = p.sandbox.currentMoneyCheck();
  check(`wrong total ${wrongTotal} STILL blocks approval`, c && c.blocksApproval === true, JSON.stringify(c?.items));
  check(`server mentionsInventedAmount TRUE for wrong total ${wrongTotal}`, mentionsInventedAmount(bad, PROMPT) === true);
}

// ── 4. Invented extra row cannot hide inside a matching row sum ──────────────
{
  const withExtra = DRAFT.replace("| Total | | $2,500.49 |", "| 2026-11-14 | printer ink | $700.00 |\n| Total | | $3,200.49 |");
  const p = makePage();
  p.sandbox.chatState.messages = [{ role: "user", content: PROMPT }];
  p.sandbox.openDraftReview(withExtra);
  const c = p.sandbox.currentMoneyCheck();
  const wrongTxt = (c?.items || []).filter((i: any) => i.tone === "wrong").map((i: any) => i.text).join(" ");
  check("invented $700 row STILL blocks and is named", c?.blocksApproval === true && wrongTxt.includes("$700.00"), wrongTxt);
  check("invented $700 row also warns on server", mentionsInventedAmount(withExtra, PROMPT) === true);

  const unstated1241 = DRAFT.replace("$1,240.00", "$1,241.00").replace("$2,500.49", "$2,501.49");
  const p2 = makePage();
  p2.sandbox.chatState.messages = [{ role: "user", content: PROMPT }];
  p2.sandbox.openDraftReview(unstated1241);
  check("unstated row $1,241.00 STILL blocks", p2.sandbox.currentMoneyCheck()?.blocksApproval === true);
}

// ── 5. Regression guards: assistant-only $380 blocks, owner $380 passes ───────
{
  const p = makePage();
  p.sandbox.chatState.messages = [
    { role: "user", content: "Write a reminder for the invoice." },
    { role: "assistant", content: "Amount is $380.00." },
  ];
  p.sandbox.openDraftReview("Please pay $380.00.");
  check("assistant-only $380 STILL blocks (#989)", p.sandbox.currentMoneyCheck()?.blocksApproval === true);
  p.sandbox.chatState.messages.push({ role: "user", content: "It is $380." });
  check("owner-stated $380 still accepted", p.sandbox.currentMoneyCheck()?.blocksApproval === false);
}

// ── 6. Unrelated money mentioned earlier in chat does not distort row sum ─────
{
  const p = makePage();
  p.sandbox.chatState.messages = [
    { role: "user", content: "Earlier I paid $50.00 for parking." },
    { role: "user", content: PROMPT },
  ];
  p.sandbox.openDraftReview(DRAFT);
  check("unrelated $50 owner mention does not break sheet row sum ($2,500.49 still accepted)", p.sandbox.currentMoneyCheck()?.blocksApproval === false);
}

// ── 7. Inline scripts parse & no browser TTS robot ────────────────────────────
const inlineBlocks = [...talkSrc.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
check("all inline talk.html script blocks parse with new Function", inlineBlocks.every((b) => { try { new Function(b); return true; } catch { return false; } }), "syntax error in inline block");
check("speechSynthesis never used in talk.html", (talkSrc.match(/speechSynthesis/g) || []).length === 0);

console.log(failures ? `\nFAIL: ${failures} check(s) failed` : "\nall money-check sheet-total sweep checks passed");
if (failures) process.exit(1);
