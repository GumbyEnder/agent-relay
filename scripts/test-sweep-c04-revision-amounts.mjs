/**
 * C-04 (room #20599 / #20597): two remaining defects on chat-born drafts.
 *
 * 1. Only owner-supplied amounts count — an amount that appears ONLY in an
 *    assistant reply must STILL block approval, exercised through the page's
 *    REAL ownerWordsForCheck() + currentMoneyCheck() + checkMoney (money-check.js)
 *    running in node:vm, not a re-typed copy.
 * 2. A revision turn replaces the open banner body — v1 must not stay open in
 *    the textarea / chatState.draftText while v2's reply lands in chat. And the
 *    server persists the reviewed body (renderedDocText ?? cleanReply) into
 *    buzzy_jobs.data.draft, not the lead-in cleanReply alone.
 *
 * Auto-discovered by scripts/run-sweep-tests.mjs (part of npm run test:ci).
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

let failures = 0;
function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

function sliceFunction(src, name) {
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

const talkSrc = readFileSync("public/buzzy/talk.html", "utf8");
const serverSrc = readFileSync("src/lib/buzzy/server.ts", "utf8");
const moneyJs = readFileSync("public/buzzy/money-check.js", "utf8");

// Real shared money-check.js, loaded the way the page loads it.
const moneySandbox = {};
runInNewContext(moneyJs, moneySandbox, { filename: "money-check.js" });
const checkMoney = moneySandbox.checkMoney;
check("money-check.js exports checkMoney", typeof checkMoney === "function");

function stubEl(hidden = false) {
  const set = new Set(hidden ? ["hidden"] : []);
  return {
    value: "",
    textContent: "",
    innerHTML: "",
    disabled: false,
    classList: {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, force) => { const on = force === undefined ? !set.has(c) : force; if (on) set.add(c); else set.delete(c); },
    },
  };
}

const els = {};
const getEl = (id) => (els[id] || (els[id] = stubEl(id === "draftBanner")));
// Reset banner to visible before each run like an open banner.
getEl("draftBanner").classList.remove("hidden");

const pageFns = [
  "briefLinesForCheck",
  "paperFactsForCheck",
  "ownerWordsForCheck",
  "currentMoneyCheck",
  "renderMoneyCheck",
  "openDraftReview",
  "approvalMatches",
  "paintDraftGate",
].map((n) => sliceFunction(talkSrc, n));

check("all page money/banner functions sliced", pageFns.every((s) => s.length > 0));

const sandbox = {
  checkMoney,
  SLOT_LABELS: { amount: "Amount" },
  chatState: {
    messages: [],
    slots: {},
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
  esc: (s) => String(s),
  mdTableToCsv: () => false,
};
// paintDraftGate is sliced from the page and touches draftMeta/confirmOutward —
// our stub elements satisfy it.
runInNewContext(pageFns.join("\n"), sandbox, { filename: "talk.html#money" });

// ── 1. Assistant-only amount STILL blocks approval ──────────────────────
const assistantOnlyDraft = "Subject: Payment reminder\n\nPlease pay $380.00 by Friday.";
sandbox.chatState.messages = [
  { role: "user", content: "Write a payment reminder to Northwind for the overdue invoice." },
  { role: "assistant", content: "Here is a reminder. Their balance is $380.00." },
];
sandbox.chatState.draftText = "";
getEl("draftBody").value = "";
sandbox.openDraftReview(assistantOnlyDraft);

const ownerWords = sandbox.ownerWordsForCheck();
check("ownerWordsForCheck excludes the assistant's $380", !ownerWords.includes("380"), ownerWords);
check("ownerWordsForCheck keeps the user's own turn", ownerWords.includes("Northwind"), ownerWords);
const blockCheck = sandbox.currentMoneyCheck();
check("amount appearing ONLY in an assistant reply blocks approval", blockCheck && blockCheck.blocksApproval === true, JSON.stringify(blockCheck && blockCheck.items));
check("banner Approve button is disabled on assistant-only amount", getEl("approveDraft").disabled === true);
check("chatState.moneyBlocks set on assistant-only amount", sandbox.chatState.moneyBlocks === true);
const wrongText = (blockCheck?.items || []).filter((i) => i.tone === "wrong").map((i) => i.text).join(" | ");
check("block names $380.00 and says nobody supplied it (no phantom paper)", wrongText.includes("$380.00") && wrongText.includes("nobody supplied") && !wrongText.includes("on the paper"), wrongText);

// Same figure in an OWNER message clears the block ($380 == $380.00).
sandbox.chatState.messages.push({ role: "user", content: "The invoice balance is $380." });
sandbox.renderMoneyCheck();
check("owner-supplied $380 clears the block on the same $380.00 draft", sandbox.currentMoneyCheck().blocksApproval === false && getEl("approveDraft").disabled === false);

// Paper branch keeps its original wording when paper exists.
const paperNoPrice = checkMoney({ draft: "Pay $50.00", facts: [{ key: "parties", value: "A to B", status: "confirmed" }], brief: [], kind: "invoice", ownerWords: "" });
check("paper-present block keeps 'No price was on the invoice' wording", paperNoPrice.blocksApproval && paperNoPrice.items.some((i) => i.text.includes("No price was on the invoice")), JSON.stringify(paperNoPrice.items));

// ── 2. Revision turn replaces v1 in the banner (v1 does not stay open) ────
sandbox.chatState.messages = [{ role: "user", content: "Make a payment reminder for $380." }];
sandbox.chatState.slots = {};
sandbox.chatState.paper = null;
sandbox.chatState.draftText = "";
sandbox.chatState.draftVersion = 1;
sandbox.chatState.approvedText = null;
sandbox.chatState.outwardConfirmed = false;
getEl("draftBody").value = "";

const V1 = "Subject: Reminder\n\nPlease pay the overdue invoice.";
const V2 = "Subject: Reminder (revised)\n\nPlease pay $380.00 on the overdue invoice.";
sandbox.openDraftReview(V1);
check("v1 opens at version 1 with v1 in the textarea", getEl("draftBody").value === V1 && sandbox.chatState.draftVersion === 1 && !sandbox.chatState.moneyBlocks);

// Owner approves v1 (gate satisfied), then asks for a revision adding $380.
sandbox.chatState.approvedText = V1;
sandbox.chatState.outwardConfirmed = true;
sandbox.openDraftReview(V2);
check("revision replaces textarea value with v2", getEl("draftBody").value === V2, `body=${getEl("draftBody").value}`);
check("revision updates chatState.draftText to v2 (what Approve PATCHes)", sandbox.chatState.draftText === V2);
check("revision bumps draftVersion to 2 and clears v1 approval", sandbox.chatState.draftVersion === 2 && sandbox.chatState.approvedText === null && sandbox.chatState.outwardConfirmed === false);
check("money check ran on v2 body with owner $380 -> unblocked", !sandbox.chatState.moneyBlocks && getEl("approveDraft").disabled === false);

// Idempotent re-open of the SAME body does not bump version or drop approval.
sandbox.chatState.approvedText = V2;
sandbox.openDraftReview(V2);
check("re-opening identical body keeps version and approval", sandbox.chatState.draftVersion === 2 && sandbox.chatState.approvedText === V2);

// ── 3. Server persists the reviewed body into buzzy_jobs.data.draft ─────
check("jobData.draft persists renderedDocText ?? cleanReply (not bare cleanReply)",
  /: \{ draft: renderedDocText \?\? cleanReply, slots: slotValues/.test(serverSrc) &&
  !/: \{ draft: cleanReply, slots: slotValues/.test(serverSrc),
  "jobData still writes cleanReply only");

// ── 4. Explicit currency words in OWNER messages ("380 dollars", "380 USD") ──
// Reported daily E2E case (#20596 / review #20623): owner writes "380 dollars",
// draft says $380.00. Bare numbers (invoice 1042, 30 days) are NOT amounts, and
// assistant-only amounts still block.
const REPORTED_DRAFT = "Subject: Friendly payment reminder — invoice 1042\n\nHi,\n\nInvoice 1042 ($380.00) is now 30 days past due. Could you arrange payment of $380.00 this week?\n\nThank you.";
sandbox.chatState.slots = {};
sandbox.chatState.paper = null;
sandbox.chatState.draftText = "";
sandbox.chatState.draftVersion = 1;
sandbox.chatState.approvedText = null;
sandbox.chatState.outwardConfirmed = false;
sandbox.chatState.messages = [
  { role: "user", content: "Write a polite payment reminder to a customer 30 days late on invoice 1042 for 380 dollars" },
];
sandbox.openDraftReview(REPORTED_DRAFT);
check("exact reported case: '380 dollars' supplies draft $380.00 (unblocked)",
  sandbox.currentMoneyCheck().blocksApproval === false && getEl("approveDraft").disabled === false && sandbox.chatState.moneyBlocks === false,
  JSON.stringify(sandbox.currentMoneyCheck().items));

sandbox.chatState.messages = [{ role: "user", content: "Reminder for invoice 1042, 380 USD please" }];
sandbox.renderMoneyCheck();
check("'380 USD' also supplies $380.00", sandbox.currentMoneyCheck().blocksApproval === false);

sandbox.chatState.messages = [{ role: "user", content: "Write a polite payment reminder to a customer 30 days late on invoice 1042" }];
sandbox.renderMoneyCheck();
check("bare invoice number 1042 and '30 days' do NOT supply $380.00 (blocks)",
  sandbox.currentMoneyCheck().blocksApproval === true && getEl("approveDraft").disabled === true);

sandbox.chatState.messages = [{ role: "user", content: "Customer 30 days late on invoice 1042, pay 30 within 5 days" }];
sandbox.renderMoneyCheck();
check("'30 days' / bare '30' do NOT supply $30.00 draft (blocks)",
  checkMoney({ draft: "Please pay $30.00.", facts: [], brief: [], kind: "", ownerWords: sandbox.ownerWordsForCheck() }).blocksApproval === true);

sandbox.chatState.messages = [{ role: "user", content: "Invoice 1042 for 380 dollars is overdue." }];
sandbox.renderMoneyCheck();
check("owner's 380 dollars does NOT supply a different $400.00 draft (blocks)",
  checkMoney({ draft: "Please pay $400.00.", facts: [], brief: [], kind: "", ownerWords: sandbox.ownerWordsForCheck() }).blocksApproval === true);

check("owner's 380 dollars does NOT supply $3,800.00 (blocks)",
  checkMoney({ draft: "Please pay $3,800.00.", facts: [], brief: [], kind: "", ownerWords: "380 dollars" }).blocksApproval === true);

sandbox.chatState.messages = [
  { role: "user", content: "Write a payment reminder for invoice 1042." },
  { role: "assistant", content: "The amount owed is 380 dollars." },
];
sandbox.renderMoneyCheck();
check("'380 dollars' ONLY in an assistant reply still blocks $380.00",
  sandbox.currentMoneyCheck().blocksApproval === true && getEl("approveDraft").disabled === true);

console.log(failures === 0 ? "\nc04-revision-amounts: all checks passed" : `\nc04-revision-amounts: ${failures} failed`);
process.exit(failures ? 1 : 0);
