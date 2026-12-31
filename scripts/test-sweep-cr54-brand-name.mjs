// CR-54: the product's own name survives a clipped transcription.
//
// QA (M-16) heard the reply call the product "Beezill": Chrome's recogniser
// returned "Beezill" for a spoken "BeeZilla", and talk.html's brandName() only
// repaired words that ended in "a". The half-word reached the model verbatim.
//
// This runs the REAL function out of public/buzzy/talk.html (the file the
// browser gets), not a copy of it, so the guard cannot drift from the page.
//
//   usage: npx tsx scripts/
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const talk = readFileSync(path.join(root, "public/buzzy/talk.html"), "utf8");

let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

const m = talk.match(/function brandName\(t\) \{\n([\s\S]*?)\n {4}\}/);
check("brandName() is still in talk.html", !!m);
let brandName = () => "";
if (m) {
  try {
    brandName = new Function("t", m[1]);
  } catch (e) {
    check("brandName() parses", false, e.message);
  }
}

const cases = [
  // The QA shape: the last syllable clipped.
  ["Beezill", "BeeZilla"],
  ["beezill", "BeeZilla"],
  ["Beezill, can you draft that?", "BeeZilla, can you draft that?"],
  ["I said beezill twice.", "I said BeeZilla twice."],
  // The M-06 daily-run mishearing (2026-12-28): trailing -ic.
  ["Beezillic", "BeeZilla"],
  ["beezillic", "BeeZilla"],
  ["Tell me in one sentence what Beezillic can do for a small bakery.", "Tell me in one sentence what BeeZilla can do for a small bakery."],
  // What already worked, still works.
  ["Bezilla", "BeeZilla"],
  ["bee zilla", "BeeZilla"],
  ["Bee-Zilla", "BeeZilla"],
  ["BeeZilla", "BeeZilla"],
  // Domain spelling is lowercase, distinct from the spoken product name.
  ["beezilla.net", "beezilla.net"],
];
for (const [input, want] of cases) {
  const got = brandName(input);
  check(`brandName(${JSON.stringify(input)}) → ${JSON.stringify(want)}`, got === want, `got ${JSON.stringify(got)}`);
}

// The boundary still holds: no repair inside a longer word.
for (const kept of ["a zillion things", "Brazilian", "gorilla", "vanilla", "Beezilliant", "Beezillica", "Beezillary"]) {
  const got = brandName(kept);
  check(`brandName(${JSON.stringify(kept)}) leaves it alone`, got === kept, `got ${JSON.stringify(got)}`);
}

// The page may not reach for the browser's robot voice (surface rule).
check("talk.html never uses speechSynthesis", !/speechSynthesis/.test(talk));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
