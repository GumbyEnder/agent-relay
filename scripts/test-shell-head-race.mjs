#!/usr/bin/env node
/**
 * test-shell-head-race.mjs — the shell's head placeholder must survive a page swap.
 *
 * WHY THIS EXISTS: a page opened directly gets Talk's header by a quiet fetch
 * (ensureHead in nav.js): a #bzHeadSoon placeholder holds the spot, the fetch runs, and
 * when the response arrives the header replaces the placeholder and Talk's scripts run,
 * so talking works from the page. Music studio soft-navigates to its own ?job= address
 * as it opens (studio.html load() -> BeeZillaShell.go), and any direct load of a page
 * that navigates again inside that fetch window races the same way. If the hop runs
 * while the fetch is in flight, go() -> adoptStrays() used to sweep #bzHeadSoon into
 * the stashed page, because it was not in DOCUMENT_OWNED. The header then replaced a
 * DETACHED node: #bzHead/#chatSend never reached the live document, and Talk's flushed
 * inline script died on `document.getElementById("chatSend").onclick` —
 * "Cannot set properties of null (setting 'onclick')" (reproduced on production
 * 2026-12-22: direct load of /buzzy/studio, throw at the flush in nav.js).
 *
 * The witnesses run the REAL adoptStrays and the REAL header-landing statements sliced
 * out of nav.js in node:vm against a stub DOM, so a page rewrite cannot quietly drop
 * the guard (same pattern as test-studio-load-gate.mjs).
 *
 * The mutant to run against it: remove "bzHeadSoon" from DOCUMENT_OWNED — GATE-2 and
 * GATE-3 go red while GATE-0/GATE-1 stay green (a genuine stray is still adopted).
 *
 * Usage: node scripts/test-shell-head-race.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "public", "buzzy", "nav.js"), "utf8");

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  ok   " + name); return; }
  fails.push(name + (detail ? " — " + detail : ""));
  console.log("  FAIL " + name + (detail ? " — " + detail : ""));
}

// The full `function NAME(...) {...}` declaration, by brace count.
function body(name) {
  const start = SRC.indexOf("function " + name + "(");
  if (start < 0) return "";
  const open = SRC.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}") { depth--; if (depth === 0) return SRC.slice(start, i + 1); }
  }
  return "";
}

// ── a stub DOM just big enough for adoptStrays + the header landing ──────────
function el(id, tagName) {
  const node = {
    id: id || "",
    tagName: tagName || "DIV",
    children: [],
    parentNode: null,
    classList: { contains: () => false },
    getAttribute: () => null,
    querySelector: () => null,
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = node; node.children.push(c); return c; },
    removeChild(c) { const i = node.children.indexOf(c); if (i >= 0) node.children.splice(i, 1); c.parentNode = null; return c; },
    replaceChild(nu, old) {
      const i = node.children.indexOf(old);
      if (i < 0) throw new Error("replaceChild: node is not a child");
      node.children[i] = nu; nu.parentNode = node; old.parentNode = null;
      return old;
    },
    remove() { if (node.parentNode) node.parentNode.removeChild(node); },
  };
  return node;
}

function runRace() {
  // The document mid-hop: the page being stashed, the placeholder above it, the cache.
  const page = el("bzPage");
  const soon = el("bzHeadSoon");
  const cache = el("bzPageCache");
  const stray = el("someStray"); // a genuine page stray: must still be adopted
  const bodyNode = el("", "BODY");
  [page, soon, cache, stray].forEach((n) => bodyNode.appendChild(n));

  const registry = { bzPage: page, bzHeadSoon: soon, bzPageCache: cache };
  const sandbox = {
    document: { body: bodyNode, getElementById: (id) => registry[id] || null },
    window: {},
  };
  vm.createContext(sandbox);

  // The REAL owned list + the REAL function, out of nav.js.
  const ownedDecl = (SRC.match(/var DOCUMENT_OWNED = \[[^\]]*\];/) || [""])[0];
  vm.runInContext(ownedDecl + "\n" + body("adoptStrays"), sandbox);
  vm.runInContext("adoptStrays(document.getElementById('bzPage'))", sandbox);

  const adoptedStray = page.children.indexOf(stray) >= 0;
  const soonStillInBody = bodyNode.children.indexOf(soon) >= 0;

  // The REAL header-landing statements from ensureHead's continuation.
  const lines = [
    'if (document.getElementById("bzHead")) { ph.remove(); return; }',
    "ph.parentNode.replaceChild(head, ph);",
  ];
  const present = lines.every((s) => SRC.indexOf(s) >= 0);
  const head = el("bzHead");
  sandbox.__ph = soon;
  sandbox.__head = head;
  vm.runInContext("(function(){ var ph = __ph, head = __head;\n" + lines.join("\n") + "\n; })()", sandbox);

  return { adoptedStray, soonStillInBody, landedInBody: head.parentNode === bodyNode, present };
}

console.log("shell head race — public/buzzy/nav.js");

const r = runRace();
check("GATE-0 the sliced statements exist verbatim in nav.js (the witness is real)", r.present,
  "ensureHead's header-landing lines moved or changed — re-slice the witness");
check("GATE-1 adoptStrays still adopts a genuine stray", r.adoptedStray,
  "the harness broke: a plain div must still move into the stashed page");
check("GATE-2 the head placeholder survives the page swap", r.soonStillInBody,
  "#bzHeadSoon was adopted into the stashed page: DOCUMENT_OWNED must list it");
check("GATE-3 the arriving header lands in the LIVE document", r.landedInBody,
  "the header replaced a detached node — #chatSend never reaches the page and Talk's scripts crash on it");

if (fails.length) {
  console.log("\nSHELL HEAD-RACE CHECKS FAILED (" + pass + " passed, " + fails.length + " failed)");
  for (const f of fails) console.log("  - " + f);
  process.exit(1);
}
console.log("\nSHELL HEAD-RACE OK (" + pass + " checks)");