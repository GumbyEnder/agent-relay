// CR-8 follow-up (web): the segment-naming nav IIFE is byte-identical to the
// talk.html reference on every edited page; options.html is untouched; the
// functions.json note names library.html for web (never "index.html on both
// surfaces"); every inline <script> parses.
//
//   usage: npx tsx scripts/test-sweep-cr8-nav-block-web.mjs
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const execGit = (args, cwd = root) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });
const buz = path.join(root, "public/buzzy");
const functions = JSON.parse(readFileSync(path.join(root, "docs/parity/functions.json"), "utf8"));

let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? " — " + detail : ""); }
};

// The reference block: what talk.html carries (CR-8i3 put it there verbatim).
const base = readFileSync(path.join(buz, "talk.html"), "utf8");
const refStart = base.indexOf("(function () {\n      var path = location.pathname");
if (refStart < 0) {
  check("talk.html carries the segment-naming IIFE", false, "marker not found");
  process.exit(1);
}
const ref = base.slice(refStart, base.indexOf("})();", refStart) + "})();".length);

// Every edited page must carry the byte-identical block.
const edited = ["experts", "library", "memory", "profile", "recipes", "remember", "upload", "wallet", "graph"];
for (const name of edited) {
  const html = readFileSync(path.join(buz, name + ".html"), "utf8");
  const s = html.indexOf("(function () {\n      var path = location.pathname");
  const block = s < 0 ? null : html.slice(s, html.indexOf("})();", s) + "})();".length);
  check(`${name}.html nav IIFE == talk.html reference`, block === ref);
}

// The 8 stale pages + graph.html must be byte-identical to the talk.html
// reference. options.html already carried the reference block and is left
// UNTOUCHED: assert it is exactly what main carries (and its block has the
// segment-naming logic + anchor guard, never a library fallback).
const optionsHtml = readFileSync(path.join(buz, "options.html"), "utf8");
const os = optionsHtml.indexOf("(function () {\n      var path = location.pathname");
const oblock = os < 0 ? null : optionsHtml.slice(os, optionsHtml.indexOf("})();", os) + "})();".length);
check("options.html nav block carries the segment-naming logic",
  !!oblock && /var seg = \(path\.match/.test(oblock)
    && /remember/.test(oblock) && /upload/.test(oblock)
    && /!document\.querySelector/.test(oblock)
    && !/section = "library"/.test(oblock),
  "options.html must keep its craft-spot variant, not the library fallback");
check("options.html is untouched vs github/main",
  readFileSync(path.join(buz, "options.html"), "utf8")
    === execGit(["show", "github/main:public/buzzy/options.html"]));
check("talk.html is the reference (untouched by this branch)",
  readFileSync(path.join(buz, "talk.html"), "utf8")
    === execGit(["show", "github/main:public/buzzy/talk.html"]));

// Every inline <script> block on every edited page must parse.
const parseAll = (name) => {
  const html = readFileSync(path.join(buz, name + ".html"), "utf8");
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
  let m, count = 0, bad = 0;
  while ((m = re.exec(html)) !== null) {
    const body = m[1];
    if (!body.trim()) continue;
    count++;
    try { new Function(body); }
    catch (e) { bad++; check(`${name}.html inline script ${count} parses`, false, e.message); }
  }
  check(`${name}.html inline scripts all parse`, bad === 0, `${bad} of ${count} failed`);
  return count;
};
for (const name of [...edited, "options", "talk"]) parseAll(name);

// The unknown-route rule is behavior we cannot run headless here, but the block
// source must contain the guard so an unknown route lights nothing.
check("reference block guards on a matching anchor",
  /if \(section && !document\.querySelector\(/.test(ref));

// functions.json §4 note: never claims index.html serves both surfaces; must
// name library.html for web.
const note = JSON.stringify(functions).match(/"\/buzzy\/library serves[^"]*"/);
const noteText = note ? note[0] : "";
check("functions.json notes /buzzy/library serves library.html on web",
  /\/buzzy\/library serves public\/buzzy\/library\.html on web/.test(noteText));
check("functions.json no 'serves index.html on both surfaces'",
  !/serves index\.html on both surfaces/.test(noteText));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
