// One yellow, and no button that turns another one under the pointer.
//
// Owner, 2026-12-23: "Now you're using a different yellow for the hover state. Never do that. And why
// are you using blue in the first place for this button? You need to have design consistency across
// the board here."
//
// So on every BeeZilla page:
//   1. Under the pointer (or open, or pressed) nothing is filled, lined or lit in a yellow other than
//      the page's own accent (#FFC107, --bz-accent, or the colour of the agent you are talking to).
//      A filled button keeps its colour and takes a white line; an outlined one takes the accent line.
//   2. No filter that shifts a colour (brightness, saturate, hue-rotate) stands in for a hover.
//   3. No sheet brings an accent of its own: the shared boards had a blue one.
//
// No browser, no server: it reads the styles as text, from the sheets, the pages and the scripts that
// write their own.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const DIR = "public/buzzy/";
const files = readdirSync(DIR).filter((f) => /\.(css|html|js)$/.test(f));
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");

/** Every "selector { declarations }" in a file. A script writes its styles in "…" strings, so there a
    selector ends at a double quote; in a sheet the quotes are the selector's own ([data-mode="open"]). */
function rules(text, script) {
  const out = [];
  for (const m of strip(text).matchAll(script ? /([^{}"`;]+)\{([^{}"]*)\}/g : /([^{};]+)\{([^{}]*)\}/g)) out.push({ selector: m[1].trim().replace(/\s+/g, " "), body: m[2] });
  return out;
}
function hsl(hex) {
  let h = hex.slice(1);
  if (h.length < 6) h = [...h.slice(0, 3)].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (hue * 60 + 360) % 360, s, l };
}
const yellowish = (hex) => { const c = hsl(hex); return c.h >= 36 && c.h <= 62 && c.s > 0.45 && c.l > 0.2 && c.l < 0.9; };
const OWN = /^#(ffc107|8a6d00)$/i;   // the yellow, and what it is on a white page (the Advocate button, privacy.css)
const LIT = /:hover|:active|\[aria-expanded=["']?true["']?\]/;

const problems = [];
let looked = 0;
for (const file of files) {
  for (const { selector, body } of rules(readFileSync(DIR + file, "utf8"), file.endsWith(".js"))) {
    if (!LIT.test(selector)) continue;
    looked++;
    const where = `${file}: ${selector.slice(0, 90)}`;
    for (const hex of body.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) || []) {
      if (yellowish(hex) && !OWN.test(hex)) problems.push(`${where}  uses another yellow, ${hex}`);
    }
    if (/--bz-yellow-dim|--bzag-hi\b|--bzag-lo\b/.test(body)) problems.push(`${where}  uses a lighter or darker accent`);
    if (/filter\s*:[^;]*(brightness|saturate|hue-rotate)\(/.test(body)) problems.push(`${where}  shifts the colour with a filter`);
  }
}
assert.ok(looked > 100, `read the pointer rules of every page (${looked})`);   // 141 since no page says how a button looks (buttons.css)
assert.deepEqual(problems, [], "under the pointer nothing changes to another yellow:\n  " + problems.join("\n  "));

// The shared boards (Inspiration): the page's accent, never a colour of their own.
const boards = strip(readFileSync(DIR + "open-boards.css", "utf8"));
assert.doesNotMatch(boards, /--obd-accent/, "their buttons are everyone's (buttons.css), so they need no accent of their own");
assert.match(boards, /--obd-focus:\s*var\(--bz-accent\)/, "a focus ring is the page's accent");
assert.match(boards, /--obd-link:\s*var\(--bzag-text, var\(--bz-accent\)\)/, "and so is a link");
for (const hex of boards.match(/#[0-9a-fA-F]{6}\b/g) || []) {
  const c = hsl(hex);
  assert.ok(!(c.h > 180 && c.h < 260 && c.s > 0.3), `no blue in the shared boards (${hex})`);
}
console.log(`one yellow: ${looked} pointer rules on ${files.length} files keep the page's own accent`);
