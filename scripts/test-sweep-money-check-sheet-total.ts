/**
 * #21002 item 2 (+ #21021 bare-decimal finding): draft review check must accept
 * the exact computed total of the owner's own sheet rows and survive reload,
 * while still blocking invented totals, invented rows and assistant-only amounts.
 *
 * #21120 item 2 (buzzygrok #1017, held): credit signs must survive to the sum
 * (-$12.50, $-12.50, −$12.50, ($12.50) all subtract; an unclear sign approves
 * nothing) and one owner-stated amount must back exactly ONE computed row, so
 * a duplicated row can never inflate a new approved total. Section 8 pins the
 * page check (money-check.js checkMoney) and the server guard
 * (mentionsInventedAmount) agreeing on every one of those strings.
 *
 * Runs the page's REAL money-check.js and talk.html review functions in node:vm
 * plus the server's real mentionsInventedAmount so both layers agree.
 * Offline/mocked only. Auto-discovered by scripts/run-sweep-tests.mjs.
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { mentionsInventedAmount, moneyTokenValues } from "../src/lib/buzzy/amounts";
import { checkMoney } from "../src/lib/buzzy/money";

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
  // #21180 item 1: the prose-only total is no longer the pin — the exact sum
  // of the owner's own rows is vouched on the server too. The slot guard
  // stays tight for BARE amounts with no total cue (slot values are amounts,
  // never sentences): a bare $2,500.49 with no cue still flags.
  check("slot guard not loosened: bare $2,500.49 amount with no total cue still flags on server", mentionsInventedAmount("$2,500.49", PROMPT) === true);
  check("#21180: prose Total $2,500.49 (exact owner row sum) no longer flags on server", mentionsInventedAmount("Total: $2,500.49", PROMPT) === false);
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

// ── 8. #21120 item 2 (buzzygrok #1017): credit signs + duplicate rows ────────
// The page check (money-check.js checkMoney through the talk.html harness) and
// the server guard (mentionsInventedAmount) must agree on EVERY string below.

const sheetRow = (date: string, item: string, amount: string) => `| ${date} | ${item} | ${amount} |`;
function creditSheet(rows: string[], total: string): string {
  return ["| Date | Item | Amount |", "| --- | --- | --- |", ...rows, `| Total | | ${total} |`].join("\n");
}
function pageCheck(ownerWords: string, draft: string) {
  const p = makePage();
  p.sandbox.chatState.messages = [{ role: "user", content: ownerWords }];
  p.sandbox.openDraftReview(draft);
  return p.sandbox.currentMoneyCheck();
}
const saysRowSum = (c: unknown) =>
  ((c as any)?.items || []).some((i: any) => i.tone === "match" && /is their sum/i.test(i.text));

// 8a. The exact #1017 repro: owner 'Purchase $42.15; refund -$12.50', rows
// $42.15 / -$12.50. Wrong total $54.65 blocks; the correct $29.65 is allowed
// and reported as the sum of the rows.
{
  const owner = "Purchase $42.15; refund -$12.50";
  const rows = [sheetRow("2026-11-20", "purchase", "$42.15"), sheetRow("2026-11-21", "refund", "-$12.50")];
  const wrong = creditSheet(rows, "$54.65");
  const right = creditSheet(rows, "$29.65");
  const cWrong = pageCheck(owner, wrong);
  check("8a page: -$12.50 credit row with wrong Total $54.65 blocks", cWrong?.blocksApproval === true, JSON.stringify(cWrong?.items));
  check("8a page: wrong $54.65 is NOT reported as the row sum", !saysRowSum(cWrong), JSON.stringify(cWrong?.items));
  check("8a server: mentionsInventedAmount TRUE for wrong $54.65 credit sheet", mentionsInventedAmount(wrong, owner) === true);
  const cRight = pageCheck(owner, right);
  check("8a page: correct Total $29.65 on the credit sheet is allowed", cRight?.blocksApproval === false, JSON.stringify(cRight?.items));
  check("8a page: $29.65 is reported as the computed row sum", saysRowSum(cRight), JSON.stringify(cRight?.items));
  check("8a server: mentionsInventedAmount FALSE for correct $29.65 credit sheet", mentionsInventedAmount(right, owner) === false);
}

// 8b. Every credit sign form counts as -12.50 in BOTH layers: $-12.50, the
// Unicode minus −$12.50 (U+2212) and the accounting paren ($12.50).
for (const v of [
  { label: "$-12.50", credit: "$-12.50" },
  { label: "U+2212 minus $12.50", credit: "\u2212$12.50" },
  { label: "($12.50)", credit: "($12.50)" },
]) {
  const owner = `Purchase $42.15; refund ${v.credit}`;
  const rows = [sheetRow("2026-11-20", "purchase", "$42.15"), sheetRow("2026-11-21", "refund", v.credit)];
  const right = creditSheet(rows, "$29.65");
  const wrong = creditSheet(rows, "$54.65");
  const cRight = pageCheck(owner, right);
  const cWrong = pageCheck(owner, wrong);
  check(`8b page: ${v.label} credit allows Total $29.65`, cRight?.blocksApproval === false, JSON.stringify(cRight?.items));
  check(`8b server: ${v.label} credit $29.65 agrees FALSE`, mentionsInventedAmount(right, owner) === false);
  check(`8b page: ${v.label} credit blocks wrong Total $54.65`, cWrong?.blocksApproval === true, JSON.stringify(cWrong?.items));
  check(`8b server: ${v.label} credit $54.65 agrees TRUE`, mentionsInventedAmount(wrong, owner) === true);
}

// 8c. Duplicate-row abuse: ONE owner-stated $42.15 must not back TWO $42.15
// rows summing to $84.30 — in either layer.
{
  const owner = "Paper $42.15";
  const draft = creditSheet([sheetRow("2026-11-20", "paper", "$42.15"), sheetRow("2026-11-21", "paper", "$42.15")], "$84.30");
  const c = pageCheck(owner, draft);
  check("8c page: duplicated $42.15 rows with Total $84.30 block", c?.blocksApproval === true, JSON.stringify(c?.items));
  check("8c page: $84.30 is NOT reported as the row sum", !saysRowSum(c), JSON.stringify(c?.items));
  check("8c server: mentionsInventedAmount TRUE for duplicated-row $84.30", mentionsInventedAmount(draft, owner) === true);
}

// 8d. An owner table that states $42.15 TWICE still backs two $42.15 rows:
// each computed row spends a DISTINCT owner-stated occurrence.
{
  const owner = "Paper $42.15; Card $42.15";
  const draft = creditSheet([sheetRow("2026-11-20", "paper", "$42.15"), sheetRow("2026-11-21", "card", "$42.15")], "$84.30");
  const c = pageCheck(owner, draft);
  check("8d page: two owner-stated $42.15 rows with Total $84.30 allowed", c?.blocksApproval === false, JSON.stringify(c?.items));
  check("8d server: mentionsInventedAmount FALSE for owner-table $84.30", mentionsInventedAmount(draft, owner) === false);
}

// 8e. An unclear sign approves NOTHING: a doubled sign or a word sign ("minus")
// yields no computed total in either layer, so the total stays invented.
{
  const owner = "Purchase $42.15; refund --$12.50";
  const draft = creditSheet([sheetRow("2026-11-20", "purchase", "$42.15"), sheetRow("2026-11-21", "refund", "--$12.50")], "$54.65");
  const c = pageCheck(owner, draft);
  check("8e page: unclear doubled sign (--$12.50) approves nothing; $54.65 blocks", c?.blocksApproval === true, JSON.stringify(c?.items));
  check("8e server: unclear doubled sign agrees TRUE", mentionsInventedAmount(draft, owner) === true);

  const ownerWord = "Purchase $42.15; refund minus $12.50";
  const wordDraft = creditSheet([sheetRow("2026-11-20", "purchase", "$42.15"), sheetRow("2026-11-21", "refund", "-$12.50")], "$29.65");
  const cWord = pageCheck(ownerWord, wordDraft);
  check("8e page: word sign 'minus' in owner words approves nothing; even $29.65 blocks", cWord?.blocksApproval === true, JSON.stringify(cWord?.items));
  check("8e server: word sign 'minus' in owner words agrees TRUE", mentionsInventedAmount(wordDraft, ownerWord) === true);
}

// 8f. #21140 item 2 (buzzygrok #1017): a hyphen LIST MARKER at the START of
// a line ("- $42.15 paper") is a bullet, not a credit sign — the amount reads
// positive and the computed total accepts. A detached minus AFTER an item
// name ("paper - $42.15") is NOT a bullet: it stays ambiguous, approving
// nothing. Both layers must agree on every string below.
{
  const bulletOwner = "- $42.15 paper\n- $10.00 courier";
  const bulletDraft = "- $42.15 paper\n- $10.00 courier\nTotal: $52.15";
  const cBoth = pageCheck(bulletOwner, bulletDraft);
  check("8f page: owner bullets + draft bullets accept Total $52.15", cBoth?.blocksApproval === false, JSON.stringify(cBoth?.items));
  check("8f page: bullet total is reported as the row sum", saysRowSum(cBoth), JSON.stringify(cBoth?.items));
  check("8f server: owner bullets + draft bullets agree FALSE", mentionsInventedAmount(bulletDraft, bulletOwner) === false);

  const plainOwner = "Paper $42.15\nCourier $10.00";
  const cOwnerPlain = pageCheck(plainOwner, bulletDraft);
  check("8f page: owner plain + draft bullets accept Total $52.15", cOwnerPlain?.blocksApproval === false, JSON.stringify(cOwnerPlain?.items));
  check("8f server: owner plain + draft bullets agree FALSE", mentionsInventedAmount(bulletDraft, plainOwner) === false);

  const plainDraft = "Paper $42.15\nCourier $10.00\nTotal: $52.15";
  const cDraftPlain = pageCheck(bulletOwner, plainDraft);
  check("8f page: owner bullets + draft plain accept Total $52.15", cDraftPlain?.blocksApproval === false, JSON.stringify(cDraftPlain?.items));
  check("8f server: owner bullets + draft plain agree FALSE", mentionsInventedAmount(plainDraft, bulletOwner) === false);

  // A wrong total on a bullet sheet still blocks in both layers.
  const wrongBullet = bulletDraft.replace("$52.15", "$52.16");
  check("8f page: bullet sheet wrong Total $52.16 still blocks", pageCheck(bulletOwner, wrongBullet)?.blocksApproval === true);
  check("8f server: bullet sheet wrong $52.16 agrees TRUE", mentionsInventedAmount(wrongBullet, bulletOwner) === true);

  // A detached minus AFTER an item name is not a bullet marker: it stays an
  // unclear sign, so the sheet total is never computed and $29.65 blocks.
  const detachedOwner = "purchase $42.15; refund paper - $12.50";
  const detachedDraft = creditSheet([sheetRow("2026-11-20", "purchase", "$42.15"), sheetRow("2026-11-21", "refund", "-$12.50")], "$29.65");
  check("8f page: detached minus after item name stays ambiguous; $29.65 blocks", pageCheck(detachedOwner, detachedDraft)?.blocksApproval === true);
  check("8f server: detached minus after item name agrees TRUE", mentionsInventedAmount(detachedDraft, detachedOwner) === true);
}

// ── 9. #21180 item 1: prose-only totals + negated tax meta sentences ────────
// The live repro: the owner's bullets state three rows; the reply states the
// total in PROSE with no table of its own. Both layers must accept the exact
// sum, keep blocking wrong totals and sign errors, and stay quiet on "No tax
// or category columns, since you didn't mention any." — a meta sentence about
// the ABSENCE of a charge, not a charge the draft adds.

const PROSE_OWNER = [
  "Put these into a clean data sheet I can send, with a total row, and state the total in your reply:",
  "- 2026-11-03, printer paper, 1240.00",
  "- 2026-11-07, courier, 860.50",
  "- 2026-11-12, envelopes, 399.99",
].join("\n");
const PROSE_OWNER_NO_DASH = PROSE_OWNER.replace(/^- /gm, "");
const META = "No tax or category columns, since you didn't mention any.";

// 9a. The exact prose totals, with and without the meta sentence, in BOTH
// layers — and the no-dash variant of the owner input behaves the same.
for (const owner of [PROSE_OWNER, PROSE_OWNER_NO_DASH]) {
  const totals = [
    "Total: $2,500.49",
    "Total: **$2,500.49**",
    "Total: **$2,500.49** (verified by calculator: 1,240.00 + 860.50 + 399.99).",
  ];
  for (const total of totals) {
    const draft = `${total}\n\n${META}`;
    const c = pageCheck(owner, draft);
    check(`9a page: prose total ${JSON.stringify(total)} accepted`, c?.blocksApproval === false, JSON.stringify(c?.items));
    check(`9a page: prose total carries no wrong item at all`, !(c?.items || []).some((i: any) => i.tone === "wrong"), JSON.stringify(c?.items));
    check(`9a server: prose total ${JSON.stringify(total)} agrees FALSE`, mentionsInventedAmount(draft, owner) === false);
  }
}

// 9b. Wrong prose totals still block in both layers.
for (const wrong of ["Total: $2,500.50", "Total: $2,499.99"]) {
  const draft = `${wrong}\n\n${META}`;
  check(`9b page: wrong prose total ${wrong} blocks`, pageCheck(PROSE_OWNER, draft)?.blocksApproval === true);
  check(`9b server: wrong prose total ${wrong} agrees TRUE`, mentionsInventedAmount(draft, PROSE_OWNER) === true);
}

// 9c. Refund sign errors in prose form: the owner's signed rows sum with the
// credit, so $29.65 is vouched and the positive-vs-negative error $54.65 is
// not. (8a–8f pin the table form; this pins the prose form of the same math.)
{
  const owner = "Purchase $42.15; refund -$12.50";
  const cRight = pageCheck(owner, `Total: $29.65\n\n${META}`);
  check("9c page: prose Total $29.65 (signed owner-row sum) accepted", cRight?.blocksApproval === false, JSON.stringify(cRight?.items));
  check("9c server: prose $29.65 agrees FALSE", mentionsInventedAmount(`Total: $29.65\n\n${META}`, owner) === false);
  const cWrong = pageCheck(owner, `Total: $54.65\n\n${META}`);
  check("9c page: prose sign error Total $54.65 blocks", cWrong?.blocksApproval === true, JSON.stringify(cWrong?.items));
  check("9c server: prose $54.65 agrees TRUE", mentionsInventedAmount(`Total: $54.65\n\n${META}`, owner) === true);
}

// 9d. Duplicate rows in prose form: ONE owner-stated $42.15 backs ONE row,
// so the duplicated-total $84.30 is not vouched; two owner-stated $42.15 are.
{
  const cDup = pageCheck("Paper $42.15", `Total: $84.30\n\n${META}`);
  check("9d page: duplicated-row prose Total $84.30 blocks", cDup?.blocksApproval === true, JSON.stringify(cDup?.items));
  check("9d server: duplicated-row $84.30 agrees TRUE", mentionsInventedAmount(`Total: $84.30\n\n${META}`, "Paper $42.15") === true);
  const cTwo = pageCheck("Paper $42.15\nCard $42.15", `Total: $84.30\n\n${META}`);
  check("9d page: two owner-stated $42.15 rows accept prose Total $84.30", cTwo?.blocksApproval === false, JSON.stringify(cTwo?.items));
  check("9d server: two-stated-rows $84.30 agrees FALSE", mentionsInventedAmount(`Total: $84.30\n\n${META}`, "Paper $42.15\nCard $42.15") === false);
}

// 9e. Real invented tax/fee claims STILL block and are still named — the
// negation escape is for meta sentences only, and an adversative ("but")
// after the negation resets its governance.
{
  const realTax = pageCheck(PROSE_OWNER, `Total: $2,500.49\n\n${META}\nTax: $50.00`);
  const taxTxt = (realTax?.items || []).filter((i: any) => i.tone === "wrong").map((i: any) => i.text).join(" ");
  check("9e page: real Tax: $50.00 line still triggers the charge warning", realTax?.blocksApproval === true && /tax, penalty, or fee/i.test(taxTxt), taxTxt);
  check("9e server: real $50.00 tax still agrees TRUE", mentionsInventedAmount(`Total: $2,500.49\n\n${META}\nTax: $50.00`, PROSE_OWNER) === true);

  const realFee = pageCheck(PROSE_OWNER, `Total: $2,500.49\n\n${META}\nLate fee: $25.00`);
  const feeTxt = (realFee?.items || []).filter((i: any) => i.tone === "wrong").map((i: any) => i.text).join(" ");
  check("9e page: real Late fee: $25.00 line still triggers the charge warning", realFee?.blocksApproval === true && /tax, penalty, or fee/i.test(feeTxt), feeTxt);

  const butFee = pageCheck(PROSE_OWNER, `Total: $2,500.49\n\nNo tax was added, but a late fee of $25.00 applies.`);
  const butTxt = (butFee?.items || []).filter((i: any) => i.tone === "wrong").map((i: any) => i.text).join(" ");
  check("9e page: negation + adversative 'but late fee' still blocks", butFee?.blocksApproval === true && /tax, penalty, or fee/i.test(butTxt), butTxt);
}

// 9f. Honest negations alone do NOT trip the charge guard (no amounts, no
// block): the meta sentence, "No tax was added", "No tax included".
{
  const metaOnly = pageCheck(PROSE_OWNER, `Total: $2,500.49\n\nNo tax was added.`);
  check("9f page: 'No tax was added' does not trip the charge guard", metaOnly?.blocksApproval === false, JSON.stringify(metaOnly?.items));
  const inclOnly = pageCheck(PROSE_OWNER, `Total: $2,500.49\n\nNo tax included.`);
  check("9f page: 'No tax included' does not trip the charge guard", inclOnly?.blocksApproval === false, JSON.stringify(inclOnly?.items));
  const bareMeta = checkMoney({ draft: META, facts: [], brief: [], kind: "", ownerWords: PROSE_OWNER });
  check("9f page: the meta sentence alone blocks nothing", bareMeta.blocksApproval === false, JSON.stringify(bareMeta.items));
}

// ── 10. #21194 item 3: charge-negation governance is CLAUSE-scoped ───────────
// A negation exempts a charge mention only when it directly governs THAT
// mention inside the SAME clause. Commas, semicolons and separate clauses stop
// governance, "not only" is emphasis rather than a negation, and an adversative
// resets it. The page check (money-check.js) and the server wrapper
// (src/lib/buzzy/money.ts checkMoney, which VM-runs the same file) must agree.
{
  // 10a. Direct negations still exempt, in both layers.
  for (const line of [
    "No tax or category columns, since you didn't mention any.",
    "No tax was added.",
  ]) {
    const draft = `Total: $2,500.49\n${line}`;
    const c = pageCheck(PROSE_OWNER, draft);
    check(`10a page: "${line}" does not trip the charge guard`, c?.blocksApproval === false && !(c?.items || []).some((i: any) => i.tone === "wrong"), JSON.stringify(c?.items));
    check(`10a server checkMoney: "${line}" agrees FALSE`, checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: PROSE_OWNER }).blocksApproval === false);
    check(`10a server mentionsInventedAmount: "${line}" agrees FALSE`, mentionsInventedAmount(draft, PROSE_OWNER) === false);
  }

  // 10b. A charge mention isolated by a comma/semicolon, or carried by a
  // non-negation ("not only", "if no payment"), is UNGOVERNED: the guard must
  // still warn and block, page AND server.
  for (const line of [
    "No tax, added late fee.",
    "No tax; late fee applies.",
    "Not only that, I added a surcharge.",
    "If no payment, interest applies.",
  ]) {
    const draft = `Total: $2,500.49\n${line}`;
    const c = pageCheck(PROSE_OWNER, draft);
    const txt = (c?.items || []).filter((i: any) => i.tone === "wrong").map((i: any) => i.text).join(" ");
    check(`10b page: "${line}" blocks with the charge warning`, c?.blocksApproval === true && /tax, penalty, or fee/i.test(txt), txt);
    const s = checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: PROSE_OWNER });
    const stxt = s.items.filter((i) => i.tone === "wrong").map((i) => i.text).join(" ");
    check(`10b server checkMoney: "${line}" blocks with the charge warning`, s.blocksApproval === true && /tax, penalty, or fee/i.test(stxt), stxt);
  }
}

// ── 11. #21212 item 3 defect 1: charge-negation exemption is an explicit
// allowlist anchored to the negated charge, never a word count. These five
// drafts add an UNREQUESTED charge behind a negation word — every one must
// block with the charge warning, page AND server.
{
  for (const line of [
    "No refund and late fee applies.",
    "I didn't forget the late fee.",
    "If no payment then surcharge applies.",
    "Without discount I added surcharge.",
    "No payment means interest applies.",
  ]) {
    const draft = `Total: $2,500.49\n${line}`;
    const c = pageCheck(PROSE_OWNER, draft);
    const txt = (c?.items || []).filter((i: any) => i.tone === "wrong").map((i: any) => i.text).join(" ");
    check(`11 page: "${line}" blocks with the charge warning`, c?.blocksApproval === true && /tax, penalty, or fee/i.test(txt), txt);
    const s = checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: PROSE_OWNER });
    const stxt = s.items.filter((i) => i.tone === "wrong").map((i) => i.text).join(" ");
    check(`11 server checkMoney: "${line}" blocks with the charge warning`, s.blocksApproval === true && /tax, penalty, or fee/i.test(stxt), stxt);
  }

  // The allowlist still exempts the explicit direct-denial forms, and a
  // zero-dollar tax line is untouched by the negation rule.
  for (const line of [
    "No tax or category columns, since you didn't mention any.",
    "No tax was added.",
    "No tax included.",
    "No extra tax was added.",
  ]) {
    const draft = `Total: $2,500.49\n${line}`;
    const c = pageCheck(PROSE_OWNER, draft);
    check(`11 page: "${line}" does not trip the charge guard`, c?.blocksApproval === false && !(c?.items || []).some((i: any) => i.tone === "wrong"), JSON.stringify(c?.items));
    check(`11 server checkMoney: "${line}" agrees FALSE`, checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: PROSE_OWNER }).blocksApproval === false);
  }
  const zeroTax = pageCheck(PROSE_OWNER, "Total: $2,500.49\nTax: $0.00");
  check("11 page: Tax: $0.00 handling is untouched (still the charge guard's business)", zeroTax?.blocksApproval === true, JSON.stringify(zeroTax?.items));
}

// ── 12. #21212 item 3 defect 2: the prose-only owner fallback accepts a
// computed total ONLY when every contributing owner row is unambiguous.
// Refund-like labels with unsigned amounts, correction cues, multi-amount
// rows and exclusion cues all refuse the fallback, so the stated total stays
// invented and blocks — page AND server (mentionsInventedAmount mirrors it).
{
  const ambiguous: Array<[string, string, string]> = [
    [
      "refund row with an unsigned amount is sign-ambiguous",
      "- item A, $100.00\n- item B, $200.00\n- refund, $50.00",
      "Total: $350.00",
    ],
    [
      "a correction cue makes the row set ambiguous",
      "- lunch, $100.00\n- parking, $200.00\nCorrection: lunch was $110.00",
      "Total: $410.00",
    ],
    [
      "a counted row carrying TWO money amounts is not single-amount",
      "2026-11-03, printer paper, $120.00, shipping $30.00\n2026-11-07, courier, $80.00\n2026-11-12, envelopes, $40.00",
      "Total: $150.00",
    ],
    [
      "an exclusion cue makes the row set ambiguous",
      "- lunch, $100.00\n- parking, $200.00\n- ignore this cancelled item, $50.00",
      "Total: $350.00",
    ],
  ];
  for (const [label, owner, draft] of ambiguous) {
    const c = pageCheck(owner, draft);
    check(`12 page: ${label} blocks the stated total`, c?.blocksApproval === true, JSON.stringify(c?.items));
    check(`12 server checkMoney: ${label} agrees`, checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true);
    check(`12 server mentionsInventedAmount: ${label} agrees TRUE`, mentionsInventedAmount(draft, owner) === true);
  }

  // The stale pre-correction total is not vouched either.
  const staleOwner = "- lunch, $100.00\n- parking, $200.00\nCorrection: lunch was $110.00";
  check("12 page: stale Total $300.00 over a corrected owner set blocks", pageCheck(staleOwner, "Total: $300.00")?.blocksApproval === true);
  check("12 server mentionsInventedAmount: stale $300.00 agrees TRUE", mentionsInventedAmount("Total: $300.00", staleOwner) === true);

  // A refund row with an EXPLICIT sign stays unambiguous: the signed owner-row
  // sum is still vouched in the prose form (pins the 9c math through the guard).
  const signedOwner = "Purchase $42.15; refund -$12.50";
  check("12 page: signed refund row still vouches Total $29.65", pageCheck(signedOwner, `Total: $29.65\n\n${META}`)?.blocksApproval === false);
  check("12 server mentionsInventedAmount: signed refund row agrees FALSE", mentionsInventedAmount(`Total: $29.65\n\n${META}`, signedOwner) === false);

  // HAPPY PATH: the live owner rows with the exact prose total still pass, and
  // wrong totals over clean owner rows still block.
  for (const total of [
    "Total: $2,500.49",
    "Total: **$2,500.49** (verified by calculator: 1,240.00 + 860.50 + 399.99).",
  ]) {
    const draft = `${total}\n\n${META}`;
    check(`12 page: happy-path prose total ${JSON.stringify(total)} accepted`, pageCheck(PROSE_OWNER, draft)?.blocksApproval === false);
    check(`12 server mentionsInventedAmount: happy-path total agrees FALSE`, mentionsInventedAmount(draft, PROSE_OWNER) === false);
  }
  for (const wrong of ["Total: $52.16", "Total: $2,500.50"]) {
    const owner = wrong === "Total: $52.16" ? "- paper, $42.15\n- courier, $10.00" : PROSE_OWNER;
    check(`12 page: wrong total ${wrong} over clean owner rows blocks`, pageCheck(owner, `${wrong}\n\n${META}`)?.blocksApproval === true);
    check(`12 server mentionsInventedAmount: wrong total ${wrong} agrees TRUE`, mentionsInventedAmount(`${wrong}\n\n${META}`, owner) === true);
  }
}

// ── 13. #21228 item 2 (buzzygrok): the exact live bullet meta lines are
// exempt exactly like their bare forms. The live draft wrote the meta
// sentence as a LIST BULLET ("- No tax or category columns, since you
// didn't mention any.") and the live chat reply used the "•" bullet.
// chargeMentionNegated() slices the clause after the last clause break, so
// the bullet stayed glued to the denial ("• no") and the exemption missed
// it. Leading bullet markers (-, *, •, +) are now stripped from the clause
// start; the direct-denial allowlist itself is unchanged, so bulleted
// invented charges ("- Late fee applies.") still block and comma/semicolon
// isolation ("No tax, added late fee.") still blocks.
{
  const metaBullets = [
    "No tax or category columns, since you didn't mention any.",
    "- No tax or category columns, since you didn't mention any.",
    "* No tax or category columns, since you didn't mention any.",
    "• No tax or category columns, since you didn't mention any.",
    "No tax was added",
    "- No tax was added",
    "*No tax was added*",
  ];
  for (const line of metaBullets) {
    const draft = `Total: $2,500.49\n\n${line}`;
    const c = pageCheck(PROSE_OWNER, draft);
    check(`13 page: bullet meta line "${line}" does not trip the charge guard`, c?.blocksApproval === false && !(c?.items || []).some((i: any) => i.tone === "wrong"), JSON.stringify(c?.items));
    check(`13 server checkMoney: bullet meta line "${line}" agrees FALSE`, checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: PROSE_OWNER }).blocksApproval === false);
    check(`13 server mentionsInventedAmount: bullet meta line "${line}" agrees FALSE`, mentionsInventedAmount(draft, PROSE_OWNER) === false);
  }

  // The exact live chat reply: the verified-by-calculator total plus each
  // bullet form of the meta line on its own line — blocks=false on page AND
  // server (money.ts VM-runs the same money-check.js).
  const replyLead = "Total: **$2,500.49** (verified by calculator: 1,240.00 + 860.50 + 399.99).";
  for (const line of metaBullets) {
    const reply = `${replyLead}\n\n${line}`;
    const c = pageCheck(PROSE_OWNER, reply);
    check(`13 page: live chat reply with "${line}" approves`, c?.blocksApproval === false, JSON.stringify(c?.items));
    check(`13 server checkMoney: live chat reply with "${line}" agrees FALSE`, checkMoney({ draft: reply, facts: [], brief: [], kind: "", ownerWords: PROSE_OWNER }).blocksApproval === false);
    check(`13 server mentionsInventedAmount: live chat reply with "${line}" agrees FALSE`, mentionsInventedAmount(reply, PROSE_OWNER) === false);
  }

  // Bulleted invented charges still block, and the full #21228 item 2
  // must-block list stays blocked after the bullet strip.
  for (const line of [
    "- Late fee applies.",
    "- Added a surcharge of $20.",
    "• Late fee of $15 added.",
    "No tax, added late fee.",
    "No tax; late fee applies.",
    "Not only that, I added a surcharge.",
    "If no payment, interest applies.",
    "No refund and late fee applies.",
    "I didn't forget the late fee.",
    "If no payment then surcharge applies.",
    "Without discount I added surcharge.",
    "No payment means interest applies.",
  ]) {
    const draft = `Total: $2,500.49\n${line}`;
    const c = pageCheck(PROSE_OWNER, draft);
    const txt = (c?.items || []).filter((i: any) => i.tone === "wrong").map((i: any) => i.text).join(" ");
    check(`13 page: "${line}" blocks with the charge warning`, c?.blocksApproval === true && /tax, penalty, or fee/i.test(txt), txt);
    const s = checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: PROSE_OWNER });
    const stxt = s.items.filter((i) => i.tone === "wrong").map((i) => i.text).join(" ");
    check(`13 server checkMoney: "${line}" blocks with the charge warning`, s.blocksApproval === true && /tax, penalty, or fee/i.test(stxt), stxt);
  }
}

// ── 14. #21241 item 2 (buzzygrok): the prose-only owner fallback must NOT
// silently skip a refund line because its label mentions "total", and must
// NOT count preamble budget/restatement amounts as expenses. The prose-only
// total is computed ONLY from identifiable expense rows (bullet/item rows or
// recognized CSV rows); genuine summary rows (label starts with
// total/subtotal) are the only skipped rows. Signed refund rows keep their
// sign. All three layers must agree: page money-check.js, server checkMoney
// (VM-runs the same file) and mentionsInventedAmount (amounts.ts mirror).
{
  // CASE 1: the refund row's label mentions "total" mid-phrase — it is an
  // expense row, not a summary row, and its -$50.00 sign must survive.
  {
    const owner = "- item A, $100.00\n- item B, $200.00\n- refund deducted from total, -$50.00";
    const cRight = pageCheck(owner, "Total: $250.00");
    check("14 case1 page: signed refund row counts; Total: $250.00 passes", cRight?.blocksApproval === false, JSON.stringify(cRight?.items));
    check("14 case1 server checkMoney: Total: $250.00 agrees FALSE", checkMoney({ draft: "Total: $250.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === false);
    check("14 case1 server mentionsInventedAmount: Total: $250.00 agrees FALSE", mentionsInventedAmount("Total: $250.00", owner) === false);
    const cWrong = pageCheck(owner, "Total: $300.00");
    check("14 case1 page: Total: $300.00 (refund skipped) blocks", cWrong?.blocksApproval === true, JSON.stringify(cWrong?.items));
    check("14 case1 server checkMoney: Total: $300.00 agrees TRUE", checkMoney({ draft: "Total: $300.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true);
    check("14 case1 server mentionsInventedAmount: Total: $300.00 agrees TRUE", mentionsInventedAmount("Total: $300.00", owner) === true);
  }

  // CASE 2: a preamble budget sentence is NOT an expense row. Only the two
  // bullet rows ($300.00) may vouch a prose-only total.
  {
    const owner = "Make a sheet. My budget is $1,000.00.\n- lunch, $100.00\n- parking, $200.00";
    const cRight = pageCheck(owner, "Total: $300.00");
    check("14 case2 page: preamble budget not counted; Total: $300.00 passes", cRight?.blocksApproval === false, JSON.stringify(cRight?.items));
    check("14 case2 server checkMoney: Total: $300.00 agrees FALSE", checkMoney({ draft: "Total: $300.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === false);
    check("14 case2 server mentionsInventedAmount: Total: $300.00 agrees FALSE", mentionsInventedAmount("Total: $300.00", owner) === false);
    // The budget figure $1,000.00 IS owner-typed, but the draft asserts it AS
    // the sheet total while the owner's own identifiable rows sum to $300.00:
    // the asserted-total pin un-voices it, so it blocks like any invented
    // figure. Both wrong totals must block in all three layers.
    for (const wrong of ["Total: $1,300.00", "Total: $1,000.00"]) {
      check(`14 case2 page: ${wrong} (budget counted as expense) blocks`, pageCheck(owner, wrong)?.blocksApproval === true);
      check(`14 case2 server checkMoney: ${wrong} agrees TRUE`, checkMoney({ draft: wrong, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true);
      check(`14 case2 server mentionsInventedAmount: ${wrong} agrees TRUE`, mentionsInventedAmount(wrong, owner) === true);
    }
  }

  // CASE 3: a preamble restatement ("remember lunch was $100.00.") is NOT an
  // expense row and must not double-count the bullet row.
  {
    const owner = "Make a sheet, and remember lunch was $100.00.\n- lunch, $100.00\n- parking, $200.00";
    const cRight = pageCheck(owner, "Total: $300.00");
    check("14 case3 page: preamble restatement not counted; Total: $300.00 passes", cRight?.blocksApproval === false, JSON.stringify(cRight?.items));
    check("14 case3 server checkMoney: Total: $300.00 agrees FALSE", checkMoney({ draft: "Total: $300.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === false);
    check("14 case3 server mentionsInventedAmount: Total: $300.00 agrees FALSE", mentionsInventedAmount("Total: $300.00", owner) === false);
    check("14 case3 page: Total: $400.00 (restatement double-counted) blocks", pageCheck(owner, "Total: $400.00")?.blocksApproval === true);
    check("14 case3 server checkMoney: Total: $400.00 agrees TRUE", checkMoney({ draft: "Total: $400.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true);
    check("14 case3 server mentionsInventedAmount: Total: $400.00 agrees TRUE", mentionsInventedAmount("Total: $400.00", owner) === true);
  }

  // The round-3 ambiguity guard still holds: an UNSIGNED ambiguous refund row
  // ("- refund, $50.00") is not a signed expense row, so the fallback computes
  // NOTHING and Total: $350.00 still blocks in all three layers.
  {
    const owner = "- item A, $100.00\n- item B, $200.00\n- refund, $50.00";
    check("14 guard page: unsigned ambiguous refund still blocks Total: $350.00", pageCheck(owner, "Total: $350.00")?.blocksApproval === true);
    check("14 guard server checkMoney: unsigned ambiguous refund agrees TRUE", checkMoney({ draft: "Total: $350.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true);
    check("14 guard server mentionsInventedAmount: unsigned ambiguous refund agrees TRUE", mentionsInventedAmount("Total: $350.00", owner) === true);
  }
}

// ── 15. #21264 item 2 (buzzygrok): isIdentifiableExpenseLine() must NOT
// silently skip owner lines that carry money amounts. Ordinary punctuation
// (a trailing sentence period, an abbreviation period like "St."), the "was"
// copula and natural expense/refund prose ("I also paid $25.00 for a taxi.",
// "I received a refund of -$50.00.") are all recognizable, and a budget line
// WITHOUT the "is" verb ("My budget $1,000.00") is recognizable context that
// must never ride into the prose-only total. An amount-bearing owner line
// that cannot be classified blocks the prose-only total instead of approving
// a stale figure. All three layers must agree.
{
  const base = "- lunch, $100.00\n- parking, $200.00";
  const cases: Array<[string, string, string]> = [
    ["trailing-period bullet", "- taxi, $25.00.", "$325.00"],
    ["abbreviation period (St.)", "- St. Louis trip, $25.00", "$325.00"],
    ["copula bullet (was)", "- fuel was $25.00", "$325.00"],
    ["prose expense sentence", "I also paid $25.00 for a taxi.", "$325.00"],
  ];
  for (const [label, extra, right] of cases) {
    const owner = `${base}\n${extra}`;
    for (const draft of [`Total: ${right}`, "Total: $300.00"]) {
      const expectPass = draft === `Total: ${right}`;
      const verdict = expectPass ? "passes" : "blocks";
      const c = pageCheck(owner, draft);
      check(`15 ${label}: page ${draft} ${verdict}`, c?.blocksApproval === !expectPass, JSON.stringify(c?.items));
      check(
        `15 ${label}: server checkMoney ${draft} ${verdict}`,
        checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === !expectPass
      );
      check(`15 ${label}: server mentionsInventedAmount ${draft} agrees`, mentionsInventedAmount(draft, owner) === !expectPass);
    }
  }

  // Case 5: a refund sentence with an explicit negative sign. The correct
  // signed total $250.00 must pass and the stale $300.00 must block — it
  // must never silently pass while hiding the -$50.00.
  {
    const owner = `${base}\nI received a refund of -$50.00.`;
    const cRight = pageCheck(owner, "Total: $250.00");
    check("15 refund sentence: page Total: $250.00 passes", cRight?.blocksApproval === false, JSON.stringify(cRight?.items));
    check(
      "15 refund sentence: server checkMoney Total: $250.00 agrees FALSE",
      checkMoney({ draft: "Total: $250.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === false
    );
    check("15 refund sentence: server mentionsInventedAmount Total: $250.00 agrees FALSE", mentionsInventedAmount("Total: $250.00", owner) === false);
    const cWrong = pageCheck(owner, "Total: $300.00");
    check("15 refund sentence: page Total: $300.00 blocks", cWrong?.blocksApproval === true, JSON.stringify(cWrong?.items));
    check(
      "15 refund sentence: server checkMoney Total: $300.00 agrees TRUE",
      checkMoney({ draft: "Total: $300.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true
    );
    check("15 refund sentence: server mentionsInventedAmount Total: $300.00 agrees TRUE", mentionsInventedAmount("Total: $300.00", owner) === true);
  }

  // Sixth bug: the budget preamble WITHOUT the "is" verb. The budget line is
  // recognizable context, not an expense row: $300.00 passes, the budget-
  // inflated $1,300.00 blocks, and the asserted-total pin still blocks the
  // budget figure asserted AS the sheet total.
  {
    const owner = "My budget $1,000.00\n- lunch, $100.00\n- parking, $200.00";
    const cRight = pageCheck(owner, "Total: $300.00");
    check("15 budget-no-is: page Total: $300.00 passes", cRight?.blocksApproval === false, JSON.stringify(cRight?.items));
    check(
      "15 budget-no-is: server checkMoney Total: $300.00 agrees FALSE",
      checkMoney({ draft: "Total: $300.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === false
    );
    check("15 budget-no-is: server mentionsInventedAmount Total: $300.00 agrees FALSE", mentionsInventedAmount("Total: $300.00", owner) === false);
    for (const wrong of ["Total: $1,300.00", "Total: $1,000.00"]) {
      check(`15 budget-no-is: page ${wrong} blocks`, pageCheck(owner, wrong)?.blocksApproval === true);
      check(
        `15 budget-no-is: server checkMoney ${wrong} agrees TRUE`,
        checkMoney({ draft: wrong, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true
      );
      check(`15 budget-no-is: server mentionsInventedAmount ${wrong} agrees TRUE`, mentionsInventedAmount(wrong, owner) === true);
    }
  }

  // Non-regression controls from #21241 stay green next to the new cases.
  {
    const refundOwner = "- item A, $100.00\n- item B, $200.00\n- refund deducted from total, -$50.00";
    check("15 control: signed refund row Total: $250.00 passes", pageCheck(refundOwner, "Total: $250.00")?.blocksApproval === false);
    check("15 control: signed refund row Total: $300.00 blocks", pageCheck(refundOwner, "Total: $300.00")?.blocksApproval === true);

    const budgetIsOwner = "Make a sheet. My budget is $1,000.00.\n- lunch, $100.00\n- parking, $200.00";
    check("15 control: budget-with-is Total: $300.00 passes", pageCheck(budgetIsOwner, "Total: $300.00")?.blocksApproval === false);
    check("15 control: budget-with-is Total: $1,300.00 blocks", pageCheck(budgetIsOwner, "Total: $1,300.00")?.blocksApproval === true);

    const restatedOwner = "Make a sheet, and remember lunch was $100.00.\n- lunch, $100.00\n- parking, $200.00";
    check("15 control: lunch restatement Total: $300.00 passes", pageCheck(restatedOwner, "Total: $300.00")?.blocksApproval === false);
    check("15 control: lunch restatement Total: $400.00 blocks", pageCheck(restatedOwner, "Total: $400.00")?.blocksApproval === true);

    const unsignedOwner = "- item A, $100.00\n- item B, $200.00\n- refund, $50.00";
    check("15 control: unsigned ambiguous refund Total: $350.00 blocks", pageCheck(unsignedOwner, "Total: $350.00")?.blocksApproval === true);

    check(
      "15 control: live $2,500.49 prose total passes",
      pageCheck(PROSE_OWNER, "Total: **$2,500.49** (verified by calculator: 1,240.00 + 860.50 + 399.99).")?.blocksApproval === false
    );
  }
}

// ── 16. #21289 item 2 (buzzygrok): standalone copula expense statements and
// budget-MERCHANT rows must COUNT, not be silently ignored. With the base rows
// "- lunch, $100.00" / "- parking, $200.00", each of "The taxi was $25.00.",
// "There were airport tolls of $25.00." and "- Budget rental car, $25.00" is a
// $25 expense row: the computed total is $325.00, so "Total: $325.00" passes
// and the stale "Total: $300.00" blocks — in ALL THREE layers (page checkMoney,
// server checkMoney VM, mentionsInventedAmount). Budget PREAMBLES ("My budget
// $1,000.00") and restatement preambles ("remember lunch was $100.00.") stay
// context, and every #21264/#21241 pin stays green. The same vectors are run
// through both mirrored implementations (money-check.js page layer and the
// amounts.ts server layer) so a divergence between the copies fails here.
{
  const base = "- lunch, $100.00\n- parking, $200.00";

  // A) The three held strings — each must COUNT as a $25 expense row.
  for (const extra of [
    "The taxi was $25.00.",
    "There were airport tolls of $25.00.",
    "- Budget rental car, $25.00",
  ]) {
    const owner = `${base}\n${extra}`;
    const vectors: Array<[string, boolean]> = [
      ["Total: $325.00", true],
      ["Total: $300.00", false],
    ];
    for (const [draft, expectPass] of vectors) {
      const c = pageCheck(owner, draft);
      check(`16A page: "${extra}" → ${draft} ${expectPass ? "passes" : "blocks"}`, c?.blocksApproval === !expectPass, JSON.stringify(c?.items));
      check(
        `16A server checkMoney: "${extra}" → ${draft} agrees`,
        checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === !expectPass
      );
      // mentionsInventedAmount returns true when the draft's amount is INVENTED
      // (i.e. the stale total that must block), false when it is vouched.
      check(`16A mentionsInventedAmount: "${extra}" → ${draft} agrees`, mentionsInventedAmount(draft, owner) === !expectPass);
    }
  }

  // B) Regression spot-pins — the #21264/#21241 behavior must stay green.
  {
    // B1: the four #21264 item-2 strings still count → $325 passes / $300 blocks.
    for (const extra of [
      "- taxi, $25.00.",
      "- St. Louis trip, $25.00",
      "- fuel was $25.00",
      "I also paid $25.00 for a taxi.",
    ]) {
      const owner = `${base}\n${extra}`;
      check(`16B page: "${extra}" → Total: $325.00 passes`, pageCheck(owner, "Total: $325.00")?.blocksApproval === false);
      check(`16B page: "${extra}" → Total: $300.00 blocks`, pageCheck(owner, "Total: $300.00")?.blocksApproval === true);
      check(`16B mentions: "${extra}" → $325 vouched / $300 invented`, mentionsInventedAmount("Total: $325.00", owner) === false && mentionsInventedAmount("Total: $300.00", owner) === true);
    }

    // B2: signed refund sentence → -$50 counts → $250 passes / $300 blocks.
    {
      const owner = `${base}\nI received a refund of -$50.00.`;
      check("16B page: refund sentence → Total: $250.00 passes", pageCheck(owner, "Total: $250.00")?.blocksApproval === false);
      check("16B page: refund sentence → Total: $300.00 blocks", pageCheck(owner, "Total: $300.00")?.blocksApproval === true);
      check("16B mentions: refund sentence → $250 vouched / $300 invented", mentionsInventedAmount("Total: $250.00", owner) === false && mentionsInventedAmount("Total: $300.00", owner) === true);
    }

    // B3: budget PREAMBLES (with and without "is") are never expense rows.
    for (const preamble of ["My budget $1,000.00", "My budget is $1,000.00."]) {
      const owner = `${preamble}\n${base}`;
      check(`16B page: preamble "${preamble}" → Total: $300.00 passes`, pageCheck(owner, "Total: $300.00")?.blocksApproval === false);
      check(`16B page: preamble "${preamble}" → Total: $1,300.00 blocks`, pageCheck(owner, "Total: $1,300.00")?.blocksApproval === true);
      check(`16B mentions: preamble "${preamble}" → $300 vouched / $1,300 invented`, mentionsInventedAmount("Total: $300.00", owner) === false && mentionsInventedAmount("Total: $1,300.00", owner) === true);
    }

    // B4: restatement preamble is NOT double-counted → $300 passes / $400 blocks.
    {
      const owner = `Make a sheet, and remember lunch was $100.00.\n${base}`;
      check("16B page: restatement → Total: $300.00 passes", pageCheck(owner, "Total: $300.00")?.blocksApproval === false);
      check("16B page: restatement → Total: $400.00 blocks", pageCheck(owner, "Total: $400.00")?.blocksApproval === true);
      check("16B mentions: restatement → $300 vouched / $400 invented", mentionsInventedAmount("Total: $300.00", owner) === false && mentionsInventedAmount("Total: $400.00", owner) === true);
    }

    // B5: refund ROW keeps its sign; an unsigned ambiguous refund still blocks.
    {
      const owner = `- item A, $100.00\n- item B, $200.00\n- refund deducted from total, -$50.00`;
      check("16B page: signed refund row → Total: $250.00 passes", pageCheck(owner, "Total: $250.00")?.blocksApproval === false);
      check("16B page: signed refund row → Total: $300.00 blocks", pageCheck(owner, "Total: $300.00")?.blocksApproval === true);
      const unsigned = `- item A, $100.00\n- item B, $200.00\n- refund, $50.00`;
      check("16B page: unsigned refund → Total: $350.00 blocks", pageCheck(unsigned, "Total: $350.00")?.blocksApproval === true);
      check("16B mentions: unsigned refund → $350 invented", mentionsInventedAmount("Total: $350.00", unsigned) === true);
    }

    // B6: asserted-total pin — a draft asserting $1,000.00 over rows computing
    // $300.00 blocks unless $1,000.00 is independently supplied in the brief.
    {
      const owner = `My budget is $1,000.00.\n${base}`;
      check("16B page: asserted $1,000.00 over $300.00 rows blocks", pageCheck(owner, "Total: $1,000.00")?.blocksApproval === true);
      check("16B mentions: asserted $1,000.00 → invented (no brief)", mentionsInventedAmount("Total: $1,000.00", owner) === true);
      const briefed = checkMoney({
        draft: "Total: $1,000.00",
        facts: [],
        brief: [{ value: "My budget is $1,000.00.", status: "confirmed" }],
        kind: "",
        ownerWords: owner,
      });
      check("16B server checkMoney: asserted $1,000.00 passes when the brief supplies it", briefed.blocksApproval === false, JSON.stringify(briefed.items));
    }

    // B7: the live verified-by-calculator $2,500.49 draft still passes.
    check(
      "16B page: live $2,500.49 prose total passes",
      pageCheck(PROSE_OWNER, "Total: **$2,500.49** (verified by calculator: 1,240.00 + 860.50 + 399.99).")?.blocksApproval === false
    );
  }

  // C) Budget-MERCHANT variants beyond the bullet must count or block $300.00,
  // never silently approve it when the rows total $380.00.
  for (const extra of ["Budget hotel cost $80.00.", "- Budget hotel, $80.00"]) {
    const owner = `${base}\n${extra}`;
    check(`16C page: "${extra}" → Total: $380.00 passes`, pageCheck(owner, "Total: $380.00")?.blocksApproval === false);
    check(`16C page: "${extra}" → Total: $300.00 blocks`, pageCheck(owner, "Total: $300.00")?.blocksApproval === true);
    check(`16C mentions: "${extra}" → $380 vouched / $300 invented`, mentionsInventedAmount("Total: $380.00", owner) === false && mentionsInventedAmount("Total: $300.00", owner) === true);
  }
}

// ── 17. #21313 item 2 (buzzygrok): the round-7 standalone-expense rule must
// count ONLY clear actual-expense statements. Budget-limit / remaining-budget
// lines are CONTEXT (never expense rows, never ambiguous-blocked). Negated,
// hypothetical, question, summary-restatement and discount lines are
// AMBIGUOUS: they never count as expense rows AND they block the prose-only
// total via the existing null no-computed-total signal. All three layers
// (page checkMoney, server VM checkMoney, server mentionsInventedAmount) must
// agree on every vector.
{
  const base = "- lunch, $100.00\n- parking, $200.00";

  // 17A. Budget-limit / remaining-budget CONTEXT: $300 passes, $1,300 blocks.
  const ctxLines = [
    "I have a budget limit of $1,000.00.",
    "My monthly budget remains $1,000.00.",
    "I have a budget of $1,000.00.",
    "My budget limit is $1,000.00.",
    "Remaining budget is $1,000.00.",
  ];
  for (const ctx of ctxLines) {
    const owner = `${base}\n${ctx}`;
    const rightPage = pageCheck(owner, "Total: $300.00");
    const wrongPage = pageCheck(owner, "Total: $1,300.00");
    check(`17A page: context "${ctx}" → Total: $300.00 passes`, rightPage?.blocksApproval === false, JSON.stringify(rightPage?.items));
    check(`17A server checkMoney: context "${ctx}" → Total: $300.00 agrees FALSE`, checkMoney({ draft: "Total: $300.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === false);
    check(`17A mentions: context "${ctx}" → $300.00 vouched`, mentionsInventedAmount("Total: $300.00", owner) === false);
    check(`17A page: context "${ctx}" → Total: $1,300.00 blocks`, wrongPage?.blocksApproval === true, JSON.stringify(wrongPage?.items));
    check(`17A server checkMoney: context "${ctx}" → Total: $1,300.00 agrees TRUE`, checkMoney({ draft: "Total: $1,300.00", facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true);
    check(`17A mentions: context "${ctx}" → $1,300.00 invented`, mentionsInventedAmount("Total: $1,300.00", owner) === true);
  }

  // 17B. AMBIGUOUS lines: the wrong prose-only total blocks on all 3 layers.
  // Under the null no-computed-total signal NO total is vouched by the owner
  // rows — a total still passes only when the owner typed that exact figure
  // somewhere (the combined-amount $300.00 case, which the owner stated).
  const ambiguous: Array<[string, string, string, boolean]> = [
    // [extra owner line, wrong total, owner-stated total, does it pass?]
    ["The combined amount is $300.00.", "Total: $600.00", "Total: $300.00", true],
    ["The taxi was not $25.00.", "Total: $325.00", "Total: $300.00", false],
    ["The taxi is expected to be $25.00.", "Total: $325.00", "Total: $300.00", false],
    ["The taxi will cost $25.00.", "Total: $325.00", "Total: $300.00", false],
    ["The taxi would be $25.00.", "Total: $325.00", "Total: $300.00", false],
    ["Was the taxi $25.00?", "Total: $325.00", "Total: $300.00", false],
    ["The discount was $25.00.", "Total: $325.00", "Total: $300.00", false],
    ["The taxi might be $25.00.", "Total: $325.00", "Total: $300.00", false],
    ["The taxi is estimated at $25.00.", "Total: $325.00", "Total: $300.00", false],
  ];
  for (const [extra, wrong, right, rightPasses] of ambiguous) {
    const owner = `${base}\n${extra}`;
    const wrongPage = pageCheck(owner, wrong);
    const rightPage = pageCheck(owner, right);
    check(`17B page: ambiguous "${extra}" → ${wrong} blocks`, wrongPage?.blocksApproval === true, JSON.stringify(wrongPage?.items));
    check(`17B server checkMoney: ambiguous "${extra}" → ${wrong} agrees TRUE`, checkMoney({ draft: wrong, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true);
    check(`17B mentions: ambiguous "${extra}" → ${wrong} invented`, mentionsInventedAmount(wrong, owner) === true);
    const rightVerdict = rightPasses ? "passes (owner-typed figure under the null path)" : "blocks (the null path vouches nothing)";
    check(`17B page: ambiguous "${extra}" → ${right} ${rightVerdict}`, rightPage?.blocksApproval === !rightPasses, JSON.stringify(rightPage?.items));
    check(`17B server checkMoney: ambiguous "${extra}" → ${right} agrees`, checkMoney({ draft: right, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === !rightPasses);
    check(`17B mentions: ambiguous "${extra}" → ${right} agrees`, mentionsInventedAmount(right, owner) === !rightPasses);
  }

  // 17C. Regression spot-checks: every must-stay-green row from #21289 item
  // 2, #21241, #21264 and the live pin, re-verified on all 3 layers next to
  // the new #21313 cases.
  const green: Array<[string, string, string, string]> = [
    // [label, extra owner line, passing total, blocking total]
    ["#21289 taxi copula", "The taxi was $25.00.", "Total: $325.00", "Total: $300.00"],
    ["#21289 there-were tolls", "There were airport tolls of $25.00.", "Total: $325.00", "Total: $300.00"],
    ["#21289 budget-merchant bullet", "- Budget rental car, $25.00", "Total: $325.00", "Total: $300.00"],
    ["#21289 budget-merchant copula", "Budget hotel cost $80.00.", "Total: $380.00", "Total: $300.00"],
    ["#21289 budget-merchant bullet 2", "- Budget hotel, $80.00", "Total: $380.00", "Total: $300.00"],
    ["#21264 taxi bullet", "- taxi, $25.00.", "Total: $325.00", "Total: $300.00"],
    ["#21264 St. Louis bullet", "- St. Louis trip, $25.00", "Total: $325.00", "Total: $300.00"],
    ["#21264 fuel bullet", "- fuel was $25.00", "Total: $325.00", "Total: $300.00"],
    ["#21264 paid sentence", "I also paid $25.00 for a taxi.", "Total: $325.00", "Total: $300.00"],
    ["#21241 signed refund sentence", "I received a refund of -$50.00.", "Total: $250.00", "Total: $300.00"],
    ["#21241 budget preamble no-is", "My budget $1,000.00", "Total: $300.00", "Total: $1,300.00"],
    ["#21241 budget preamble with-is", "My budget is $1,000.00.", "Total: $300.00", "Total: $1,300.00"],
    ["#21241 signed refund row w/ total", "- refund deducted from total, -$50.00", "Total: $250.00", "Total: $300.00"],
    ["#21241 lunch restatement", "Make a sheet, and remember lunch was $100.00.", "Total: $300.00", "Total: $400.00"],
  ];
  for (const [label, extra, pass, block] of green) {
    const owner = `${base}\n${extra}`;
    const passPage = pageCheck(owner, pass);
    const blockPage = pageCheck(owner, block);
    check(`17C page: ${label} → ${pass} passes`, passPage?.blocksApproval === false, JSON.stringify(passPage?.items));
    check(`17C server checkMoney: ${label} → ${pass} agrees FALSE`, checkMoney({ draft: pass, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === false);
    check(`17C page: ${label} → ${block} blocks`, blockPage?.blocksApproval === true, JSON.stringify(blockPage?.items));
    check(`17C server checkMoney: ${label} → ${block} agrees TRUE`, checkMoney({ draft: block, facts: [], brief: [], kind: "", ownerWords: owner }).blocksApproval === true);
    check(`17C mentions: ${label} → ${pass} vouched / ${block} invented`, mentionsInventedAmount(pass, owner) === false && mentionsInventedAmount(block, owner) === true);
  }

  // 17C extras: the unsigned ambiguous refund still blocks, the asserted-total
  // pin still blocks the budget figure asserted as the sheet total, and the
  // live verified-by-calculator $2,500.49 prose total still passes.
  {
    const unsignedOwner = `${base}\n- refund, $50.00`;
    check("17C page: unsigned refund row → Total: $350.00 blocks", pageCheck(unsignedOwner, "Total: $350.00")?.blocksApproval === true);
    check("17C server checkMoney: unsigned refund row → $350.00 agrees TRUE", checkMoney({ draft: "Total: $350.00", facts: [], brief: [], kind: "", ownerWords: unsignedOwner }).blocksApproval === true);
    check("17C mentions: unsigned refund row → $350.00 invented", mentionsInventedAmount("Total: $350.00", unsignedOwner) === true);

    const assertOwner = `My budget is $1,000.00.\n${base}`;
    check("17C page: asserted $1,000.00 over $300.00 rows blocks", pageCheck(assertOwner, "Total: $1,000.00")?.blocksApproval === true);
    check("17C mentions: asserted $1,000.00 invented (no brief)", mentionsInventedAmount("Total: $1,000.00", assertOwner) === true);

    const liveDraft = "Total: **$2,500.49** (verified by calculator: 1,240.00 + 860.50 + 399.99).";
    check("17C page: live $2,500.49 prose total passes", pageCheck(PROSE_OWNER, liveDraft)?.blocksApproval === false);
    check("17C mentions: live $2,500.49 agrees FALSE", mentionsInventedAmount(liveDraft, PROSE_OWNER) === false);
  }

  // 17D. Mirror parity (structural): both copies define the #21313 gate, both
  // wire it into isIdentifiableExpenseLine and isStandaloneExpenseStatement,
  // and both prose-only loops consult it. Behavioral parity is already proven
  // by 17A/17B/17C, which run every vector through the page money-check.js VM
  // AND the amounts.ts server mirror on all three layers.
  const amountsSrc = readFileSync("src/lib/buzzy/amounts.ts", "utf8");
  for (const [name, src] of [["money-check.js", moneyJs], ["amounts.ts", amountsSrc]] as Array<[string, string]>) {
    check(`17D parity: ${name} defines isAmbiguousProseLine`, sliceFunction(src, "isAmbiguousProseLine").length > 0);
    check(`17D parity: ${name} gates isIdentifiableExpenseLine`, /isAmbiguousProseLine/.test(sliceFunction(src, "isIdentifiableExpenseLine")));
    check(`17D parity: ${name} standalone rejects ambiguous lines`, /isAmbiguousProseLine/.test(sliceFunction(src, "isStandaloneExpenseStatement")));
    check(`17D parity: ${name} prose loop consults the gate`, /isAmbiguousProseLine\(oLine\)/.test(sliceFunction(src, "computedOwnerRowTotalCents")));
  }
}

console.log(failures ? `\nFAIL: ${failures} check(s) failed` : "\nall money-check sheet-total sweep checks passed");
if (failures) process.exit(1);
