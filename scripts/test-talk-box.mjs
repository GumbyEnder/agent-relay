// The Talk button keeps its size however much is typed or pasted (owner, 2026-11-22):
//   "the talk to it button gets larger the more text I put in the text field, especially
//    when I copy and paste a large amount. It really goes out of proportion. Massive
//    button, little text. Maybe we just pin the button to the top of it and allow the
//    text box to grow without growing the button."
//
// A guard that needs no browser, so CI can run it. The picture itself is
// scripts/probe-talk-box.mjs (a real browser: a 40-line and a 400-line paste, the page's
// bar, the board's top edge, a phone).
//
//   1. The bar lines its parts up at the TOP (never `stretch`, which made the button as
//      tall as the box). The button, the paper clip row and Do it / Send are all given the
//      height of one line of the box (--tb-h), worked out from the box's own line and
//      padding, so they can't grow with it.
//   2. Every place the bar lives (the page, the board's top edge, a phone) sets what that
//      one-line height is made of, and nothing sets the box's own padding any other way.
//   3. The box's limit is a CSS variable (--tf-max) the script reads back; there is no
//      second, hard-coded limit that could drift from it.
//   4. Pressing into the box opens it to two lines at least, and the clip, See board and the
//      privacy button go below it, all one height (owner, 2026-12-23: "When you click into the
//      box, it should naturally open up to 2 lines minimum, moving the other buttons below. All
//      the other buttons below got to be the same height instead of all sorts of different
//      heights"; "The C board button … next left of advocate and the little clip icon … between
//      those two").
//   5. fit(), the function that sizes the box, behaves: the box takes the height of the
//      words up to the limit and then scrolls; two lines make the bar a rounded box (not a
//      pill that cuts into the words); a box that is hidden is left alone (it measures 0
//      tall and would otherwise collapse to nothing).
//
//   usage: node scripts/test-talk-box.mjs
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "..");
const read = (f) => readFileSync(path.join(root, f), "utf8");

let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

// ── a small stylesheet reader: every rule, with the @media it sits in ─────────────────────
function rulesOf(css, media = "") {
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  let depth = 0, start = 0, head = "";
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") { if (depth === 0) { head = css.slice(start, i).trim(); start = i + 1; } depth++; }
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const body = css.slice(start, i);
        if (head.startsWith("@media")) out.push(...rulesOf(body, head.replace(/^@media\s*/, "")));
        else if (!head.startsWith("@")) {
          const decls = {};
          for (const d of body.split(";")) {
            const at = d.indexOf(":");
            if (at > 0) decls[d.slice(0, at).trim().toLowerCase()] = d.slice(at + 1).trim().replace(/\s+/g, " ");
          }
          for (const selector of head.split(",").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean)) out.push({ selector, media, decls });
        }
        start = i + 1;
      }
    }
  }
  return out;
}

const talkHtml = read("public/buzzy/talk.html");
const styleText = [...talkHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
const sheets = {
  "talk.html": rulesOf(styleText),
  "whiteboard.css": rulesOf(read("public/buzzy/whiteboard.css")),
  "oneboard.css": rulesOf(read("public/buzzy/oneboard.css")),
  "calm.css": rulesOf(read("public/buzzy/calm.css")),
};
const all = Object.entries(sheets).flatMap(([file, rules]) => rules.map((r) => ({ ...r, file })));
const find = (selector, media = "") => all.filter((r) => r.selector === selector && r.media === media);
const declared = (selector, prop, media = "") => find(selector, media).map((r) => r.decls[prop]).filter(Boolean).pop();

// ── 1. the parts line up at the top, at one line's height ────────────────────────────────
console.log("The bar lines its parts up at the top");
check(".talk-bar aligns at the top, not stretched", declared(".talk-bar", "align-items") === "flex-start", String(declared(".talk-bar", "align-items")));
check("nothing makes a part of the bar stretch with the box",
  !all.some((r) => /(^|\s)\.(talk-btn|talk-extras|talk-actions)\b/.test(r.selector) && r.decls["align-self"] === "stretch"));
check("the Talk button is one line tall (height: var(--tb-h))", declared(".talk-btn", "height") === "var(--tb-h)", String(declared(".talk-btn", "height")));
check("the clip, See board and privacy row is at least one line tall and at the top",
  declared(".talk-extras", "min-height") === "var(--tb-h)" && declared(".talk-extras", "align-self") === "flex-start",
  `${declared(".talk-extras", "min-height")} ${declared(".talk-extras", "align-self")}`);
check("Do it and Send stay on the first line", declared(".talk-actions", "align-self") === "flex-start");
check("the box itself is at least one line (min-height: var(--tb-h))", declared(".talk-field", "min-height") === "var(--tb-h)");
check("the one-line height is the box's own line plus its padding plus its border (or the button's own least height)",
  /^max\(calc\(var\(--tf-line\) \+ var\(--tf-padt\) \+ var\(--tf-padb\) \+ 2px\), var\(--tb-min\)\)$/.test(declared(".talk-bar", "--tb-h") || ""),
  String(declared(".talk-bar", "--tb-h")));

// ── 2. every place the bar lives says what one line is made of ───────────────────────────
console.log("\nEvery place the bar lives");
check("the box's padding and line height come from the variables, in one place",
  declared(".composer-card .talk-field #chatInput", "padding") === "var(--tf-padt) 0 var(--tf-padb)" &&
  declared(".composer-card .talk-field #chatInput", "line-height") === "var(--tf-line)");
const padders = all.filter((r) => /#chatInput/.test(r.selector) && /talk-field/.test(r.selector) && r.decls["padding"] && r.decls["padding"] !== "var(--tf-padt) 0 var(--tf-padb)");
check("no other rule gives the box a padding of its own (it would break the one-line height)", padders.length === 0, padders.map((r) => `${r.file}: ${r.selector} { padding: ${r.decls.padding} }`).join("; "));
check("the board's top edge sets its own padding, limit and least button height",
  ["--tf-padt", "--tf-padb", "--tf-max", "--tb-min"].every((v) => declared(".wb-dock .talk-bar", v)));
check("the page's bar sets the button's least height", declared(".ob-start .talk-bar", "--tb-min") === declared(".ob-start .talk-btn", "min-height"),
  `${declared(".ob-start .talk-bar", "--tb-min")} vs ${declared(".ob-start .talk-btn", "min-height")}`);
check("the board's bar sets the button's least height to match the button's own",
  declared(".wb-dock .talk-bar", "--tb-min") === declared(".wb-dock .talk-btn", "min-height"));
check("a phone sets the box's padding too", ["--tf-padt", "--tf-padb"].every((v) => declared(".talk-bar", v, "(max-width: 640px)")));

// ── 3. one limit, a variable the script reads back ───────────────────────────────────────
console.log("\nThe box's limit");
check("the box's limit is var(--tf-max)", declared(".composer-card .talk-field #chatInput", "max-height") === "var(--tf-max)");
check("the box scrolls once it reaches the limit", declared(".composer-card .talk-field #chatInput", "overflow-y") === "auto");
check("the page's limit is a share of the window's height, between a floor and a ceiling", /^clamp\([\d.]+rem, [\d.]+vh, [\d.]+rem\)$/.test(declared(".talk-bar", "--tf-max") || ""));
check("the board's top edge has a lower limit than the page", (() => {
  const pg = (declared(".talk-bar", "--tf-max") || "").match(/clamp\(([\d.]+)rem, ([\d.]+)vh, ([\d.]+)rem\)/);
  const bd = (declared(".wb-dock .talk-bar", "--tf-max") || "").match(/clamp\(([\d.]+)rem, ([\d.]+)vh, ([\d.]+)rem\)/);
  return !!(pg && bd) && +bd[2] < +pg[2] && +bd[3] < +pg[3];
})());
check("no hard-coded limit in the script (it reads max-height back from the CSS)", !/Math\.min\([^)]*,\s*144\)/.test(talkHtml));

// ── 3b. in the box: two lines, and the buttons below, all one height ─────────────────────
console.log("\nIn the box: two lines at least, the buttons below it, all one height");
check("pressed into, the box is at least two lines",
  declared(".talk-bar.is-open .talk-field #chatInput", "min-height") === "calc(var(--tf-line) * 2)");
check("in the open board's top edge it always is, so a press never moves the board",
  declared(".wb-dock .talk-bar .talk-field #chatInput", "min-height") === "calc(var(--tf-line) * 2)");
check("…and at rest on the page it is one", declared(".composer-card .talk-field #chatInput", "min-height") === "var(--tf-line)");
check("open, the buttons take the whole next line", declared(".talk-bar", "flex-wrap") === "wrap" && /^1 0 100%$/.test(declared(".talk-bar.is-open .talk-extras", "flex") || ""));
check("wireTalkBar opens it on focus and lets it go only when it is empty, left and nothing is pressed",
  /input\.addEventListener\("focus", settle\)/.test(talkHtml) && /if \(\(!open && pressing\) \|\|/.test(talkHtml));
// They are ordinary buttons, and buttons.css gives every one of those the same height, --btn-h: 32px, the
// Feedback button's (owner, 2026-12-23: "I think the feedback button has the right size and shape … Let's just
// do that across the board"), and 44px where a finger presses. A height of its own on one of them would do
// nothing there, so none is written: that is how they came to be five different heights.
const buttons = read("public/buzzy/buttons.css").replace(/\/\*[\s\S]*?\*\//g, "");
check("every button has one height, --btn-h, whatever a page says", /\n {2}height: auto !important;\s*min-height: var\(--btn-h\) !important;/.test(buttons) && /:root \{\s*--btn-h: 2rem;/.test(buttons));
check("44px, the least a finger needs, on a phone and on any touch screen", /@media \(max-width: 640px\), \(pointer: coarse\) \{ :root \{ --btn-h: 2\.75rem;/.test(buttons));
const row = { "the clip": ".talk-icon", "See board": ".ob-see-board", "the privacy button": ".privacy-btn", "Fold away and the board's other buttons": ".wb-tools .wb-btn" };
const notButtons = (buttons.match(/\n:where\(button, [\s\S]*?\):not\(:where\(([\s\S]*?)\)\)\s*\{/) || [])[1] || "";
for (const [what, selector] of Object.entries(row)) {
  const name = selector.split(" ").pop();
  const own = all.filter((r) => r.selector.endsWith(name)).flatMap((r) => [r.decls.height, r.decls["min-height"]]).filter((v) => v && v !== "0" && v !== "auto");
  check(`${what}: an ordinary button, with no height of its own`, notButtons !== "" && !notButtons.includes(name) && own.length === 0, own.join(", "));
}
const stage = read("public/buzzy/voice-stage.js");
check("See board stands right after the clip, so between it and the privacy button",
  /paperToggle/.test(stage) && /insertBefore\(\s*seeBoard\s*,\s*[\w.]*nextSibling\s*\)|\.after\(\s*\w+\s*\)|insertAdjacentElement\(\s*"afterend"/.test(stage));

// ── 4. a bar of two lines is a rounded box ───────────────────────────────────────────────
console.log("\nA grown bar is a rounded box");
check("the page's grown bar and box have their own corners (wider windows)",
  declared(".talk-bar.is-grown", "border-radius", "(min-width: 641px)") && declared(".talk-bar.is-grown .talk-field", "border-radius", "(min-width: 641px)"));
check("the board's grown bar and box have theirs",
  declared(".wb-dock .talk-bar.is-grown", "border-radius", "(min-width: 641px)") && declared(".wb-dock .talk-bar.is-grown .talk-field", "border-radius", "(min-width: 641px)"));
check("the drop hint takes the bar's corners, whatever they are", declared(".talk-drop-hint", "border-radius") === "inherit");
const GROWN_HEAD = ".wb-head:has(.talk-bar.is-grown)";
check("the board's title and buttons stay level with the first line of a grown bar (wide windows)",
  declared(GROWN_HEAD, "align-items", "(min-width: 761px)") === "flex-start" &&
  [`${GROWN_HEAD} .wb-title`, `${GROWN_HEAD} .wb-tools`].every((s) => declared(s, "min-height", "(min-width: 761px)") === "3.75rem"));
check("…and nothing moves while the bar is one line (the rule only applies to a grown bar)",
  !find(".wb-head", "(min-width: 761px)").some((r) => r.decls["align-items"] === "flex-start") &&
  !find(".wb-title", "(min-width: 761px)").some((r) => r.decls["min-height"]));
check("3.75rem is the board's bar as one line (its box's line and padding, its padding and its border)", (() => {
  const rem = (v) => parseFloat(v) * 16;
  const dock = ".wb-dock .talk-bar";
  const oneLine = Math.max(rem(declared(".talk-bar", "--tf-line")) + rem(declared(dock, "--tf-padt")) + rem(declared(dock, "--tf-padb")) + 2, rem(declared(dock, "--tb-min")));
  const outer = oneLine + 2 * rem(declared(dock, "padding")) + 2;
  return Math.abs(outer - rem("3.75rem")) < 0.5;
})());

// ── 5. fit(), the function that sizes the box ────────────────────────────────────────────
console.log("\nfit()");
const from = talkHtml.indexOf("function fit() {");
const to = talkHtml.indexOf('input.addEventListener("input", fit);', from);
check("fit() is in the page", from > 0 && to > from);
const fitSource = talkHtml.slice(from, to);

function runFit({ scrollHeight, pad = 30.4, max = "304px", hidden = false, value = "x", scrollTop = 0, height = "55px" }) {
  let settled = 0;
  const classes = new Set(["is-grown"]);
  const real = { height };
  const setLog = [];
  const input = {
    value, scrollHeight, scrollTop,
    style: new Proxy(real, { set(t, k, v) { if (k === "height") setLog.push(v); t[k] = v; return true; } }),
    getClientRects: () => (hidden ? [] : [{}]),
  };
  const bar = { classList: { toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); }, remove: (c) => classes.delete(c), add: (c) => classes.add(c) } };
  const win = { getComputedStyle: () => ({ paddingTop: String(pad / 2) + "px", paddingBottom: String(pad / 2) + "px", lineHeight: "25.6px", maxHeight: max }) };
  // the function reads input, bar and window from the code around it
  vm.runInNewContext(`(function (input, bar, window, settleSoon) { ${fitSource}; fit(); })`, {})(input, bar, win, () => { settled++; });
  return { height: real.height, setLog, classes: [...classes].sort(), scrollTop: input.scrollTop, settled };
}

const one = runFit({ scrollHeight: 56 });
check("one line: the box is one line tall", parseFloat(one.height) === 25.6, JSON.stringify(one));
check("one line: has-text is set when there are words", one.classes.includes("has-text"));
check("words in the box keep it open", one.classes.includes("is-open"));
const three = runFit({ scrollHeight: 30.4 + 25.6 * 3 });
check("three lines: the box is three lines tall", Math.abs(parseFloat(three.height) - 76.8) < 0.01, JSON.stringify(three));
const huge = runFit({ scrollHeight: 20505 });
check("a huge paste: the box stops at the limit (304px)", parseFloat(huge.height) === 304, JSON.stringify(huge));
const none = runFit({ scrollHeight: 20505, max: "none" });
check("if the limit can't be read the box still stops somewhere sensible (144px)", parseFloat(none.height) === 144, JSON.stringify(none));
const spaces = runFit({ scrollHeight: 56, value: "   " });
check("only spaces: no has-text", !spaces.classes.includes("has-text"));
const empty = runFit({ scrollHeight: 400, value: "" });
check("an empty box is one line whatever its hint does (a hint that wraps in a narrow box must not grow it)",
  empty.height === "" && !empty.classes.includes("has-text"), JSON.stringify(empty));
check("…and asks whether to go back to one line (it does once nobody is in it)", empty.settled === 1);
const hidden = runFit({ scrollHeight: 0, hidden: true, value: "hello" });
check("a hidden box is left alone, not collapsed to 0 tall (but still knows it has words)", hidden.setLog.length === 0 && hidden.classes.includes("has-text"), JSON.stringify(hidden));
const kept = runFit({ scrollHeight: 900, scrollTop: 321 });
check("the box keeps its scroll position while it is measured", kept.scrollTop === 321, String(kept.scrollTop));
check("fit() runs again when the window or the box's width changes",
  /window\.addEventListener\("resize", fit\)/.test(talkHtml) && /new ResizeObserver\(function \(\) \{[\s\S]*?fit\(\);/.test(talkHtml));

// paintGrown(): two lines or more make the bar a rounded box, whoever set the height
const gFrom = talkHtml.indexOf("function paintGrown() {");
const gTo = talkHtml.indexOf("// The words wrap differently when the bar moves", gFrom);
check("paintGrown() is in the page, and the observer calls it", gFrom > 0 && gTo > gFrom && /new ResizeObserver\(function \(\) \{[\s\S]*?paintGrown\(\);/.test(talkHtml));
function runGrown(clientHeight) {
  const classes = new Set();
  const input = { clientHeight };
  const bar = { classList: { toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); } } };
  const win = { getComputedStyle: () => ({ paddingTop: "15.2px", paddingBottom: "15.2px", lineHeight: "25.6px" }) };
  vm.runInNewContext(`(function (input, bar, window) { ${talkHtml.slice(gFrom, gTo)}; paintGrown(); })`, {})(input, bar, win);
  return classes.has("is-grown");
}
check("one line is not 'grown'", runGrown(56) === false);
check("two lines are 'grown'", runGrown(30.4 + 25.6 * 2) === true);
check("a hidden box (0 tall) is not 'grown'", runGrown(0) === false);

// ── 6. BeeZilla's own Talk button is as alive as an agent's ──────────────────────────────
// Owner, 2026-12-01: "the Talk to Zilla button is lost its randomness, like the Talk to Code
// Monkey button has a randomness still". calm.css had switched BeeZilla's glow off (filter:
// none, and no pulse while it listens) while an agent's button (agents.css) kept its shine,
// glow and pulse. calm.css loads last, so what it says is what BeeZilla's button shows.
console.log("\nBeeZilla's Talk button glows like an agent's");
const calmCss = read("public/buzzy/calm.css");
const agentsCss = read("public/buzzy/agents.css");
const lastOf = (selector, prop, media = "") => {
  const hits = all.filter((r) => r.selector === selector && r.media === media && r.decls[prop]);
  return hits.length ? hits[hits.length - 1] : null;
};
const rest = lastOf(".talk-btn", "filter");
check("at rest the button glows (the last word on .talk-btn's filter is a drop-shadow)",
  !!rest && /^drop-shadow\(/.test(rest.decls.filter), rest ? `${rest.file}: ${rest.decls.filter}` : "no filter");
const hover = lastOf(".talk-btn:hover", "filter");
const px = (v) => +((String(v || "").match(/drop-shadow\(0 0 (\d+)px/) || [])[1] || 0);
check("under the pointer it glows more than at rest", !!hover && px(hover.decls.filter) > px(rest && rest.decls.filter),
  hover ? hover.decls.filter : "no hover filter");
const shineVar = lastOf(".talk-btn", "--bz-talk-shine");
const shineBg = lastOf(".talk-btn", "background");
const shine = shineVar && shineBg && shineBg.decls.background === "var(--bz-talk-shine)" ? { file: shineVar.file, decls: { background: shineVar.decls["--bz-talk-shine"] } } : shineBg;
check("it has a shine from top to bottom (a gradient with a lighter top and darker bottom, like an agent's)",
  !!shine && /linear-gradient\(180deg/.test(shine.decls.background) && /#ffffff/i.test(shine.decls.background) && /#000000/i.test(shine.decls.background),
  shine ? `${shine.file}: ${shine.decls.background}` : "no background");
const hoverBg = lastOf(".talk-btn:hover", "background");
check("under the pointer it keeps its shine (Talk's plain button:hover would dim it to a flat yellow)",
  !!hoverBg && hoverBg.decls.background === "var(--bz-talk-shine)", hoverBg ? hoverBg.decls.background : "no hover background");
const on = lastOf(".talk-btn.on", "animation");
const pulseName = on ? on.decls.animation.split(" ")[0] : "";
check("while it listens the glow breathes (an animation, not none)", !!on && pulseName && pulseName !== "none",
  on ? `${on.file}: ${on.decls.animation}` : "no animation");
check("…and that animation exists", !!pulseName && new RegExp("@keyframes\\s+" + pulseName + "\\b").test(calmCss + styleText));
check("someone who asks for less motion gets no pulse",
  /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.talk-btn\.on\s*\{\s*animation:\s*none;?\s*\}/.test(calmCss.replace(/\/\*[\s\S]*?\*\//g, "")));
check("an agent's button still wears its own colour over BeeZilla's (agents.css is more specific)",
  /html\[data-bz-agent\] #micBtn\.talk-btn\s*\{[^}]*linear-gradient\(180deg, var\(--bzag-hi\)/.test(agentsCss) &&
  /html\[data-bz-agent\] #micBtn\.talk-btn\.on\s*\{\s*animation: bzagPulse/.test(agentsCss));

// The button and the box it fills belong together, so they fold into each other (decided 2026-12-23),
// also while dictation is paused, when the box says how to go on.
const shapesCss = readFileSync(new URL("../public/buzzy/shapes.css", import.meta.url), "utf8"), shapesJs = readFileSync(new URL("../public/buzzy/shapes.js", import.meta.url), "utf8");
const notch = /@media \(min-width: 641px\) \{\s*\.talk-btn \+ \.talk-field \{([^}]*)\}/.exec(shapesCss)?.[1] ?? "";
check("the box takes the button's point into a notch as tall as the button, however tall it grows",
  /clip-path: polygon\(0 0, [^;]*0 var\(--tb-h\), var\(--bz-tip\) calc\(var\(--tb-h\) \/ 2\)\) !important/.test(notch) && /margin-inline-start: calc\(4px - var\(--bz-tip\) - \.6rem\)/.test(notch), notch);
check("…and its line goes along that notch", /el\.matches\('\.talk-btn \+ \.talk-field'\)/.test(shapesJs) && /\[\[0,h\],\[0,notch\],\[tip,notch\/2\],\[0,0\]\]/.test(shapesJs));

console.log(failed ? `\n${failed} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed`);
process.exit(failed ? 1 : 0);
