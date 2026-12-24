// The privacy modes keep their own colours (owner, 2026-11-21): "open should be green,
// advocate should be yellow, lockdown should be red. But right now, the open icon is yellow…
// So be careful with that."
//
// A guard that needs no browser, so CI can run it: it reads public/buzzy/privacy.css and holds
// it to three rules.
//   1. Every colour a rule gives to ONE mode (its selector names data-mode="open" / "advocate" /
//      "lockdown") is that mode's: green, yellow, red. Greys (white or dark label text) are fine.
//   2. The button is an ordinary button (buttons.css), which takes every colour it shows, in every
//      state, from two names: --btn-ink (its words, line, glow and focus ring) and --btn-tone (what
//      a filled one is made of). Each mode sets both to its own colour, and in the light theme the
//      words again. (Hover and the open picker once painted EVERY mode yellow, and Open had none.)
//   3. No rule for a state or a theme that names no mode sets a hue, because it would land on all three.
// The picture itself is scripts/probe-mode-colors.mjs (a real browser, both themes).
//   usage: node scripts/test-mode-colors.mjs
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const sheet = (name) => readFileSync(path.join(root, "public/buzzy", name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = sheet("privacy.css"), buttons = sheet("buttons.css");

let failed = 0;
const check = (name, ok, detail) => {
  if (ok) console.log("ok   ", name);
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

// ── a small rule reader: top-level blocks, and the blocks inside an @media ───────────────
function blocks(text) {
  const out = [];
  let depth = 0, start = 0, head = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") { if (depth === 0) { head = text.slice(start, i).trim(); start = i + 1; } depth++; }
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const body = text.slice(start, i);
        if (head.startsWith("@")) { if (/^@media/.test(head)) out.push(...blocks(body)); }
        else out.push({ selector: head, body });
        start = i + 1;
      }
    }
  }
  return out;
}
const rules = [];
for (const b of blocks(css)) {
  const decls = {};
  for (const d of b.body.split(";")) {
    const at = d.indexOf(":");
    if (at > 0) decls[d.slice(0, at).trim().toLowerCase()] = d.slice(at + 1).trim();
  }
  for (const sel of selectors(b.selector)) rules.push({ selector: sel, decls });
}
// ":is(a, b)[c], d" → "a[c]", "b[c]", "d": commas inside brackets belong to the brackets.
function selectors(text) {
  const parts = [""];
  let deep = 0;
  for (const ch of text) {
    if (ch === "(") deep++;
    if (ch === ")") deep--;
    if (ch === "," && deep === 0) parts.push(""); else parts[parts.length - 1] += ch;
  }
  return parts.map((s) => s.trim()).filter(Boolean).flatMap((s) => {
    const m = /^(.*?):is\(([^()]*)\)(.*)$/.exec(s);
    return m ? m[2].split(",").flatMap((x) => selectors(m[1] + x.trim() + m[3])) : [s];
  });
}

// ── colours → family ─────────────────────────────────────────────────────────────────────
const COLOR_PROPS = ["--btn-ink", "--btn-tone", "color", "background", "background-color", "border-color", "border", "outline", "outline-color"];
function hexes(value) {
  return [...String(value || "").matchAll(/#([0-9a-f]{3}|[0-9a-f]{6})\b/gi)].map((m) => {
    let h = m[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  });
}
function family([r8, g8, b8]) {
  const r = r8 / 255, g = g8 / 255, b = b8 / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 0.02) return "grey";
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h >= 85 && h <= 170) return "green";
  if (h >= 38 && h < 65) return "yellow";
  if (h >= 340 || h <= 14) return "red";
  return "other";
}
const WANT = { open: "green", advocate: "yellow", lockdown: "red" };
const modeOf = (sel) => {
  const m = [...sel.matchAll(/data-mode="(open|advocate|lockdown)"/g)].map((x) => x[1]);
  return m.length === 1 ? m[0] : null;
};
const hued = (decls) => COLOR_PROPS.flatMap((p) => hexes(decls[p]).map((rgb) => ({ prop: p, family: family(rgb) }))).filter((c) => c.family !== "grey");

// 1. a colour given to one mode is that mode's
const wrong = [];
let seen = 0;
for (const r of rules) {
  const mode = modeOf(r.selector);
  if (!mode) continue;
  for (const c of hued(r.decls)) {
    seen++;
    if (c.family !== WANT[mode]) wrong.push(`${r.selector} { ${c.prop} } is ${c.family}, a ${mode} colour must be ${WANT[mode]}`);
  }
}
check("every colour given to one mode is that mode's colour (" + seen + " checked)", wrong.length === 0, wrong.join("; "));
check("the stylesheet colours all three modes", ["open", "advocate", "lockdown"].every((m) => rules.some((r) => modeOf(r.selector) === m && hued(r.decls).length)));

// 2. the button, the small pill and the picker's three choices each have both of the button's colours
const PIECES = [".privacy-btn", ".privacy-chip", ".pp-slider button"];
const colourOf = (selector, name) => rules.filter((r) => r.selector === selector && r.decls[name]).flatMap((r) => hexes(r.decls[name]).map(family));
for (const mode of ["open", "advocate", "lockdown"]) {
  for (const piece of PIECES) for (const name of ["--btn-ink", "--btn-tone"]) {
    const got = colourOf(`${piece}[data-mode="${mode}"]`, name);
    check(`dark: ${piece} in ${mode} has its own ${name}`, got.length === 1 && got[0] === WANT[mode], got.join() || "none");
  }
  for (const piece of PIECES.slice(0, 2)) {
    const got = colourOf(`:root[data-theme="light"] ${piece}[data-mode="${mode}"]`, "--btn-ink");
    check(`light: ${piece} in ${mode} has its own --btn-ink`, got.length === 1 && got[0] === WANT[mode], got.join() || "none");
  }
}
// …and the button draws nothing but those two, so no state (pointer over it, its picker open) can bring the accent back.
check("buttons.css paints a button's words with --btn-ink", /color: var\(--btn-ink\) !important;/.test(buttons));
const main = /--btn-main:\s*linear-gradient\(([\s\S]*?)\);/.exec(buttons);
check("and a filled one with --btn-tone alone", !!main && /var\(--btn-tone\)/.test(main[1]) && !/--bz-accent|#(?!ffffff|000000)[0-9a-f]{3,6}/i.test(main[1]), main ? main[1].replace(/\s+/g, " ") : "no --btn-main");
check("the focus ring is in the mode's colour", rules.some((r) => r.selector === ".privacy-btn:focus-visible" && /var\(--btn-ink\)/.test(r.decls.outline || "")));

// 3. a rule for the button that names no mode sets no hue
const shared = rules.filter((r) => /(^|\s)\.privacy-(btn|chip)(?![\w-])[^\s]*$/.test(r.selector) && !modeOf(r.selector));
check("the button's mode-free rules set no hue (it would land on all three modes)", shared.length > 0 && shared.every((r) => hued(r.decls).length === 0), shared.filter((r) => hued(r.decls).length).map((r) => r.selector).join("; ") || "none found");

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
