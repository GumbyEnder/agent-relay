#!/usr/bin/env node
/**
 * test-library-search.mjs — the Library search (L-03, buzzygrok 15541).
 *
 * No browser in CI, so this pins the contract two ways:
 *
 *   1. MARKUP + WIRING (the page is the product):
 *      - a real <label for=…> names the input (condition 5), the clear
 *        control is a real <button> (keyboard reachable), the row is a
 *        role="search" island BETWEEN the back button and the lists
 *      - the input carries no fixed size/style (the 390px clip trap,
 *        see test-search-placeholder.mjs)
 *      - a keystroke re-renders only the lists (fwApplyQuery touches the
 *        section and the folders, never the row/app innerHTML), so the
 *        typed query and the caret survive every list re-render
 *        (condition 3)
 *      - the query never becomes URL state and the ?job= deep link wiring
 *        is untouched (condition 4)
 *
 *   2. BEHAVIOUR: the real functions are sliced out of the HTML and run in
 *      node:vm with stub DOM — seeding 72 items and typing a query must
 *      narrow the grid, show the "N of M" count, and a query that misses
 *      shows the "nothing matches" line, NOT "Nothing finished yet"
 *      (conditions 1 and 2). Matching is case-insensitive and trimmed.
 *
 * Per the buzzy-ops rule, the guard must be watched failing on the pre-fix
 * source: run it against main's copy of library.html first.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log("PASS  " + name);
  else { failed++; console.log("FAIL  " + name + (detail ? " — " + detail : "")); }
}

const page = readFileSync("public/buzzy/library.html", "utf8");

// ── 1. Markup and wiring ───────────────────────────────────────────────────
const labelM = page.match(/<label class='fw-search-label' for='fwSearchInput'[^>]*>([^<]*)<\/label>/);
ok("the input has a real <label for=…> (condition 5)", !!labelM, "no label element for fwSearchInput");

const inputM = page.match(/<input id='fwSearchInput'[^>]*>/);
ok("the search input exists", !!inputM);
const inputTag = inputM ? inputM[0] : "";
ok("the input is a search field with autocomplete off",
  /type='search'/.test(inputTag) && /autocomplete='off'/.test(inputTag), inputTag);
ok("the input carries no fixed size/style (390px clip trap)",
  !/\bsize\s*=/.test(inputTag) && !/\bstyle\s*=/.test(inputTag), inputTag);

const clearM = page.match(/<button type='button' id='fwSearchClear'[^>]*>/);
ok("the clear control is a real button (keyboard reachable, condition 5)", !!clearM);

// The settings gear (#bzDock) owns the rightmost 60px of a phone screen at any
// scroll position; without the reserve it sits on the input's right end and on
// Clear, and the Clear tap lands on the gear (buzzygrok 15553, condition 5).
ok("the row reserves the #bzDock gear column on phones (condition 5)",
  /@media \(max-width: 640px\)\s*\{\s*\.fw-search-row \{ padding-right: 60px; \}/.test(page));

const rowM = page.match(/<div class='fw-search-row' role='search'>/);
ok("the row is a role=search island", !!rowM);
if (rowM && inputM) {
  // Compare the order inside goDocs' markup construction, not the first
  // occurrence anywhere (the CSS block also names the class).
  const gd = page.indexOf("function goDocs");
  const rowI = page.indexOf("fw-search-row", gd);
  const secI = page.indexOf("id='finishedWork'", gd);
  const backI = page.indexOf("docsBackJobs", gd);
  ok("the row sits above the finished-work section, below the back button (L-03: above #finishedWork)",
    gd > -1 && backI > gd && rowI > backI && secI > rowI, `goDocs=${gd} back=${backI} row=${rowI} section=${secI}`);
}

// A keystroke must re-render only the lists: fwApplyQuery's own body never
// touches the app or the search row's DOM.
const applyM = page.match(/function fwApplyQuery\(\) \{[\s\S]*?\n {4}\}/);
ok("fwApplyQuery exists", !!applyM);
if (applyM) {
  const body = applyM[0];
  ok("fwApplyQuery re-renders only the lists (condition 3)",
    /renderFinished/.test(body) && /fwRenderFolders\(\)/.test(body) &&
    !/getElementById\("app"\)/.test(body) && !/innerHTML\s*=/.test(body));
}
const bindM = page.match(/function bindSearchRow\([\s\S]*?\n {4}\}/);
ok("bindSearchRow wires input, Esc and Clear", !!bindM);
if (bindM) {
  const b = bindM[0];
  ok("a keystroke stores the query and re-renders the lists (condition 3)",
    /si\.oninput = \(\) => \{ fwQuery = si\.value; fwApplyQuery\(\); \}/.test(b));
  ok("Esc resets the query (L-03 brief)",
    /e\.key === "Escape"/.test(b) && /fwQuery = ""/.test(b));
  ok("Clear resets the query and returns focus to the input",
    /clear\.onclick = \(\) => \{ fwQuery = ""; si\.value = ""; fwApplyQuery\(\); si\.focus\(\); \}/.test(b));
  ok("goDocs() re-render restores the caret position (condition 3)",
    /setSelectionRange/.test(b) && /caret/.test(b));
}
// The async load path never rebuilds the page: only the section's host.
const loadM = page.match(/function loadFinishedWork\(co\) \{[\s\S]*?\n {4}\}/);
ok("loadFinishedWork exists", !!loadM);
if (loadM) ok("the async load re-renders only its section (condition 3)",
  !/app\.innerHTML/.test(loadM[0]), "loadFinishedWork writes app.innerHTML");

// Query is page state, never URL state; the ?job= deep link is untouched.
ok("no pushState/replaceState anywhere in the page script",
  !/pushState|replaceState/.test(page));
ok("the ?job= deep link still drives the focus (condition 4)",
  /new URLSearchParams\(window\.location\.search\)\.get\("job"\)/.test(page) &&
  /fwFocused\(y\) - fwFocused\(x\)/.test(page) &&
  /fwScrolled = true; focus\.scrollIntoView/.test(page));
ok("the Jobs 'Hide completed work' checkbox is untouched (condition 6): its wiring is exactly main's",
  /<label class='filter'><input type='checkbox' id='hideDone'" \+ \(catalog\.hideCompleted \? " checked" : ""\) \+ "> Hide completed work<\/label>"/.test(page) &&
  !/fwQuery|fwMatches|fwApplyQuery|bindSearchRow/.test((page.match(/id='hideDone'[\s\S]{0,400}/) || [""])[0]));

// ── 2. Behaviour: the real functions in node:vm ────────────────────────────
// Slice the finished-work block (state, matching, render) and the escapers
// out of the shipped HTML — a lookalike copy would test nothing. The block
// runs from FW_FIRST up to fwFetchAll, so every search helper is included.
const sliceStart = page.indexOf("const FW_FIRST = 24;");
const sliceEnd = page.indexOf("async function fwFetchAll");
ok("the finished-work block is sliceable", sliceStart > -1 && sliceEnd > sliceStart);
const escHtmlM = page.match(/function escHtml\(s\) \{[^\n]*\}/);
const escAttrM = page.match(/function escAttr\(s\) \{[\s\S]*?\n {4}\}/);
ok("the escapers are sliceable", !!escHtmlM && !!escAttrM);
if (sliceStart > -1 && escHtmlM && escAttrM) {
  const host = { innerHTML: "", querySelectorAll: () => [], querySelector: () => null };
  const folderWrap = { innerHTML: "", textContent: "", querySelectorAll: () => [] };
  const items = [];
  for (let i = 0; i < 72; i++) {
    items.push({
      key: "k" + i,
      kind: i === 3 ? "doc" : (i === 5 ? "image" : "file"),
      title: i < 5 ? "Bakery Q3 pricing " + i : "Plain card " + i,
      jobTitle: i === 9 ? "Kitchen remodel" : "",
      fileName: i === 3 ? "invoice_1042.pdf" : (i < 5 ? "bakery-sheet-" + i + ".xlsx" : "plain-" + i + ".txt"),
      when: Date.now() - i * 1000,
      status: "",
      content: i === 3 ? "# Invoice\nKeeping invoice 1042 paid in full" : "",
      docId: i === 3 ? "d3" : null,
      jobId: null,
    });
  }
  const folders = [
    { id: "fence-job", job: { title: "Fence Repair" }, docs: [{ name: "fence-repair-v1.md", createdAt: Date.now() }] },
    { id: "orphan-77", job: null, docs: [{ name: "unrelated.md", createdAt: Date.now() }] },
  ];
  const sandbox = {
    console, Date, Math, JSON, Object, String, Number, Array, window: {},
    docsFocusJob: null, docsOpenFolder: null, docsOpenDoc: null, docsOpenServerDoc: null,
    jobTitle: (j) => (j && j.title) || "Job",
    jobComplete: () => false,
    document: { getElementById: (id) => (id === "fwFolders" || id === "fwFolderCount" ? folderWrap : null) },
    host, items, folders,
  };
  vm.createContext(sandbox);
  vm.runInContext(escHtmlM[0], sandbox);
  vm.runInContext(escAttrM[0], sandbox);
  vm.runInContext(page.slice(sliceStart, sliceEnd), sandbox);

  // A `let` in vm land is not a sandbox property — drive the query through
  // code strings, and read results off the host objects we passed in.
  const runJS = (code) => vm.runInContext(code, sandbox);
  const cards = () => (host.innerHTML.match(/fw-card/g) || []).length;
  const folderCards = () => (folderWrap.innerHTML.match(/docfolder/g) || []).length;

  // No query: the 24-card cap and the toggle behave exactly as before.
  runJS('fwQuery = ""; renderFinished(host, items, "");');
  ok("no query: the grid is capped at FW_FIRST=24 cards", cards() === 24, `got ${cards()}`);
  ok("no query: the Show all toggle reads 72", /Show all 72</.test(host.innerHTML),
    host.innerHTML.match(/Show all[^<]*/)?.[0]);

  // Condition 1: case-insensitive and trimmed.
  runJS('fwQuery = "  BAKERY  "; renderFinished(host, items, "");');
  ok("a trimmed, case-insensitive query narrows the grid to its 5 matches",
    cards() === 5, `got ${cards()}`);
  ok("the count line reads \"5 of 72 matches\"", /5 of 72 matches/.test(host.innerHTML),
    host.innerHTML.match(/\d+ of \d+ match/)?.[0]);
  ok("a query lifts the Show all cap (no toggle under a search)", !/fwToggle/.test(host.innerHTML));

  // The count line matches for one result, singular.
  runJS('fwQuery = "Kitchen remodel"; renderFinished(host, items, "");');
  ok("one match reads \"1 of 72 match\"", /1 of 72 match</.test(host.innerHTML),
    host.innerHTML.match(/\d+ of \d+ match/)?.[0]);

  // Matching fields: fileName, the kind word, and a doc's snippet text.
  runJS('fwQuery = "invoice_1042"; renderFinished(host, items, "");');
  ok("a query matches a file name", cards() === 1, `got ${cards()}`);
  runJS('fwQuery = "PICTURE"; renderFinished(host, items, "");');
  ok("a query matches the kind word (\"Picture\")", cards() === 1, `got ${cards()}`);
  runJS('fwQuery = "paid in full"; renderFinished(host, items, "");');
  ok("a document's snippet text is searchable", cards() === 1, `got ${cards()}`);

  // Condition 2: a query with no matches is its own line, not "Nothing finished yet".
  runJS('fwQuery = "zzz-nothing-here"; renderFinished(host, items, "");');
  ok("no matches shows the \"nothing matches\" line",
    /Nothing matches/.test(host.innerHTML) && !/Nothing finished yet/.test(host.innerHTML));
  runJS('fwQuery = ""; renderFinished(host, [], "");');
  ok("an empty library still reads \"Nothing finished yet\" (the line is not conflated)",
    /Nothing finished yet/.test(host.innerHTML) && !/Nothing matches/.test(host.innerHTML));

  // Condition 2, second half: folders are judged on their own. (On the
  // pre-fix source fwRenderFolders does not exist — the guard FAILs here
  // instead of crashing.)
  const hasFoldersRender = vm.runInContext("typeof fwRenderFolders", sandbox) === "function";
  if (!hasFoldersRender) {
    ok("the local-folders list is query-filterable (fwRenderFolders)", false, "function missing on this source");
  } else {
  runJS('fwFolders = folders; fwQuery = ""; fwRenderFolders();');
  ok("no query: all folders render", folderCards() === 2, `got ${folderCards()}`);
  runJS('fwQuery = "  FENCE  "; fwRenderFolders();');
  ok("folders match by job title, case-insensitively and trimmed",
    folderCards() === 1 && /Fence Repair/.test(folderWrap.innerHTML),
    folderWrap.innerHTML.slice(0, 120));
  runJS('fwQuery = "v1.md"; fwRenderFolders();');
  ok("folders match by document name too",
    folderCards() === 1, folderWrap.innerHTML.slice(0, 120));
  runJS('fwQuery = "orphan-77"; fwRenderFolders();');
  ok("a folder with no job is still searchable by id",
    folderCards() === 1, folderWrap.innerHTML.slice(0, 120));
  runJS('fwQuery = "zzz"; fwRenderFolders();');
  ok("a query missing the folders says so inside the folders block",
    /Nothing matches/.test(folderWrap.innerHTML) && !/docfolder/.test(folderWrap.innerHTML));
  // Only folders match: the finished-work section still says nothing matches.
  runJS('fwQuery = "Fence Repair"; renderFinished(host, items, "");');
  ok("when only folders match, the finished-work section still says nothing matches (condition 2)",
    /Nothing matches/.test(host.innerHTML) && !/fw-grid/.test(host.innerHTML));
  }
}

// ── 3. The inline script still parses (vite never reads it) ────────────────
const scripts = [...page.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
ok("the page has inline scripts to check", scripts.length > 0, String(scripts.length));
let parseOk = true, parseErr = "";
for (const s of scripts) {
  try { new Function(s); } catch (e) { parseOk = false; parseErr = String(e); break; }
}
ok("every inline <script> block parses (new Function check)", parseOk, parseErr);

console.log(failed ? `test-library-search: ${failed} check(s) failed` : "test-library-search: all checks passed");
process.exit(failed ? 1 : 0);
