// Layout-only guard for /buzzy/wallet phone fit (#20563 item 4): every data
// table the page mounts must sit inside a .table-scroll container, never be
// appended bare into #ledger / #salesledger / #sales. Pure static check — runs
// in node without a browser, no package.json edit (test-sweep-* glob).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "public/buzzy/wallet.html"), "utf8");

assert.match(html, /\.table-scroll\s*\{[^}]*overflow-x:\s*auto/, ".table-scroll CSS scrolls horizontally");
assert.match(html, /#sales,\s*#salesledger,\s*#ledger\s*\{[^}]*max-width:\s*100%/, "ledger containers capped at 100% width");
assert.match(html, /td\s*\{[^}]*overflow-wrap:\s*anywhere/, "table cells wrap long unbroken ids");

// Inline <script> blocks must parse.
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
assert.ok(scripts.length >= 2, "expected inline nav + page scripts");
for (const m of scripts) new Function(m[1]);

// Simulate the page IIFE's DOM calls enough to run renderLedger + renderSales
// and assert every <table> parent is a DIV.table-scroll.
function makeEl(tag) {
  return {
    tagName: tag.toUpperCase(), className: "", children: [], textContent: "",
    style: {}, setAttribute() {}, getAttribute() { return null; },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
  };
}
const ids = {};
for (const id of ["balance","earned","spent","owned","stats","statsnote","ledger","sales","salesledger","balance"]) ids[id] = makeEl("div");
ids.statsnote.hidden = true;
const documentStub = {
  getElementById: (id) => ids[id] || (ids[id] = makeEl("div")),
  createElement: makeEl,
  querySelector: () => null,
};
const responses = [
  { ok: true, json: async () => ({ balance: 1200, earned: 300, spent: 100, owned_count: 4, entries: [
    { created_at: "2026-12-30T05:04:12Z", reason: "recipe_purchase_refund_with_long_reason", ref: "bz_txn_1234567890abcdef", delta: -120, balance_after: 1200 },
  ] }) },
  { ok: true, json: async () => ({ sales: 3, distinctBuyers: 2, earned: 90, byRecipe: [
    { recipeId: "recipe_with_a_long_identifier_slug_12345", sales: 3, ratingCount: 2, avgRating: 4.5, earned: 90 },
  ], recent: [
    { sold_at: "2026-12-30T05:04:12Z", recipeId: "recipe_with_a_long_identifier_slug_12345", paid: 30, credit: 30 },
  ] }) },
];
let call = 0;
const fetchStub = () => Promise.resolve(responses[call++] || { ok: true, json: async () => ({ user: { name: "QA" } }) });
const windowStub = { location: { replace() {} } };
const fn = new Function("document", "fetch", "window", "Promise", scripts[scripts.length - 1][1] + "\n;return new Promise(r => setTimeout(r, 10));");
await fn(documentStub, fetchStub, windowStub, Promise);

let tables = 0;
function walk(n) {
  if (n.tagName === "TABLE") {
    tables++;
    assert.equal(n.parentNode.tagName, "DIV", "table wrapped in DIV");
    assert.equal(n.parentNode.className, "table-scroll", "table parent has .table-scroll");
  }
  for (const c of n.children || []) walk(c);
}
walk(ids.ledger); walk(ids.sales); walk(ids.salesledger);
assert.equal(tables, 3, `all three tables rendered and wrapped (got ${tables})`);
console.log(`ok - wallet tables wrapped in .table-scroll (${tables}/3), inline scripts parse, mobile CSS present`);
