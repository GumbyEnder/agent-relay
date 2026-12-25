// The one button, its icons and the panels: BeeZilla's design system (docs/BEEZILLA-SCREEN-RULES.md).
//
// Owner, 23 December 2026: "We've got to have like one way of having a button. We have like 19 different types of
// buttons on the screen. And that one way has got to be the only way. … Every button is like that. And then new
// conversation would be the lesser button. And having a little emoji on the side is just going to be standard
// across the board. The emojis have to have hard edges, though … make that just generally across the board a design
// system here. So we have the main button, the lesser button."
//
// A source check, no browser (scripts/probe-one-button.mjs looks at the real pages):
//   1. buttons.css says how a button looks, and no other sheet can overrule it,
//   2. every icon a button can get exists, and icons.css is made from the icon file,
//   3. the icons have hard edges, but for the few that draw something round,
//   4. a button's words find the icon a person would expect, and no label has a sign typed into it,
//   5. panels are cut at two corners, with a line that follows the cut.
//   usage: node scripts/test-buttons.mjs
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";
import { iconNames, iconsCss } from "./build-icons.mjs";

const read = (p) => readFileSync(new URL("../public/buzzy/" + p, import.meta.url), "utf8");
const plain = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
let failed = 0, passed = 0;
const check = (name, ok, detail) => {
  if (ok) passed++;
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

const buttons = plain(read("buttons.css")), shapes = plain(read("shapes.css")), sprite = read("icons/bz-icons.svg"), script = read("buttons.js");
const files = readdirSync(new URL("../public/buzzy/", import.meta.url), { recursive: true }).map(String).filter((f) => /\.(css|html|js)$/.test(f) && !/(^|\/)(vendor|lib)\//.test(f));

// ── 1. one button ────────────────────────────────────────────────────────────────────────
const rule = /\n:where\((button, [\s\S]*?)\):not\(:where\(([\s\S]*?)\)\)\s*\{([\s\S]*?)\n\}/.exec(buttons);
check("one rule draws every button", !!rule && (buttons.match(/\n:where\(button, a\[class\*="btn"\]/g) || []).length === 1);
const body = rule ? rule[3] : "";
for (const prop of ["height", "min-height", "padding", "border", "background", "color", "box-shadow", "font-size", "font-weight", "clip-path"])
  check(`it decides the ${prop}, whatever a page says`, new RegExp(`\\n  ${prop}: [^;]+ !important;`).test(body));
check("the main one is filled flat (owner, 2026-12-24: \"everything should go back to being flat, except for the talk to beezilla … button\")",
  /--btn-main: var\(--btn-tone\);/.test(buttons) && !/gradient\(/.test(buttons) && /&:where\(\.primary,[\s\S]*?\)\s*\{\s*--btn-fill: var\(--btn-main\);/.test(body));
check("an icon alone stands in the middle of its hexagon: no gap to the hidden sign beside it (owner, 2026-12-24)",
  /&:where\(\[data-bz-only\]\) \{[^}]*?padding: 0 !important;[^}]*?gap: 0 !important;/.test(body));
check("a choice that is on wears the main look", /\[aria-pressed="true"\], \[aria-checked="true"\], \[aria-selected="true"\], \[aria-current="page"\]\)\s*\{\s*--btn-fill: var\(--btn-main\)/.test(body));
check("under the pointer it takes a white line, never another yellow (owner, 2026-12-23: \"Now you're using a different yellow for the hover state. Never do that\")",
  /--btn-over: var\(--btn-main\);\s*--btn-over-edge: var\(--bz-hover-line, #ffffff\);/.test(body));
check("pressed, it gives a little and stays where it is", /:active:not\([^{]*\{ scale: \.98; \}/.test(buttons));
for (const f of files) {
  const moved = [...plain(read(f)).matchAll(/([^{}\s,;"'][^{},;"']*:active(?![\w-])[^{},;"']*)[^{};"']*\{[^{}]*\b(?:transform|translate)\s*:/g)].map((m) => m[1].trim());
  if (moved.length) check(`${f}: a pressed button is not moved by a transform`, false, moved.join(", "));
}
check("Feedback's height for a pointer, 44px for a finger", /--btn-h: 2rem;/.test(buttons) && /@media \(max-width: 640px\), \(pointer: coarse\) \{ :root \{ --btn-h: 2\.75rem;/.test(buttons));
for (const f of files.filter((x) => /\.(css|html)$/.test(x) && !/^(buttons|shapes)\.css$/.test(x))) {
  const css = f.endsWith(".css") ? plain(read(f)) : [...read(f).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => plain(m[1])).join("\n");
  check(`${f}: no clip-path of its own that would beat the button's`, !/clip-path\s*:[^;{}]*!important/.test(css));
  // --btn-h, --btn-icon and the rest may be set smaller or larger where a place needs it; the colours belong to the
  // button. Only the privacy modes, whose colour is their meaning, have their own.
  if (f !== "privacy.css") check(`${f}: gives no button a colour of its own`, !/--btn-(main|fill|ink|edge|over|over-edge|tone|dark)\s*:/.test(css));
}

// No page says how a button looks: not for `button`, and not for a class a button is made with. Such a rule would do
// nothing (every line of buttons.css wins), and the next person would believe it. What places a button (margin, width,
// flex, position) is the page's. "Not buttons" in buttons.css is the only way out.
const LOOK = /^(?:background(?:-color|-image)?|color|border(?:-.+)?|padding(?:-.+)?|font(?:-(?:size|weight|family|style))?|height|min-height|box-shadow|letter-spacing|line-height|text-transform|text-decoration(?:-.+)?)$/;
const outOf = (rule ? rule[2] : "").split(",").map((s) => s.trim().replace(/\s*>\s*\*$/, "")).filter((s) => /^[.#]/.test(s)).map((s) => new RegExp(s.replace(/[.#]/g, "\\$&").replace(/\s+/g, "\\s+(?:.*\\s)?") + "(?![\\w-])"));
const madeWith = new Set(files.flatMap((f) => [...read(f).matchAll(/<(?:button|a)\b[^<>]*?class=\\?["']([^"'\\]+)|\b\w+\(\s*["']button["']\s*,\s*["']([^"']+)["']|\bbutton\(\s*["']([\w -]+)["']|createElement\(["']button["']\)[^}]{0,240}?className = ["']([^"']+)["']/g)]
  .filter((m) => !m[0].startsWith("<a") || /btn|button|chip|\b(?:primary|secondary|ob-go|wb-open)\b/.test(m[1])).flatMap((m) => (m[1] || m[2] || m[3] || m[4]).match(/[A-Za-z][\w-]*/g) || [])));
for (const w of ["on", "here", "open", "active", "hidden", "code", "back", "confirm", "wb-zlabel", "bzb-remembered-link"]) madeWith.delete(w);   // words other things are called by too
// settings.html opens in the desktop app without the shared sheets; shared.html and join.html are public pages that load none.
for (const f of files.filter((x) => /\.(css|html)$/.test(x) && !/^(?:(?:buttons|shapes|privacy)\.css|(?:settings|shared|join)\.html)$/.test(x))) {
  const css = f.endsWith(".css") ? plain(read(f)) : [...read(f).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => plain(m[1])).join("\n");
  for (const [, heads, inside] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const looks = inside.split(";").map((d) => d.split(":")[0].trim()).filter((d) => LOOK.test(d));
    if (!looks.length) continue;
    for (const s of heads.split(/,(?![^()]*\))/).map((x) => x.trim().replace(/\s+/g, " "))) {
      const last = s.split(/[\s>+~]+(?![^()]*\))/).pop().replace(/:(?:not|where|is|has)\([^)]*\)/g, "");
      if (s.includes("::") || outOf.some((r) => r.test(s))) continue;
      if (/^button(?![\w-])/.test(last) || (last.match(/\.([\w-]+)/g) || []).some((c) => madeWith.has(c.slice(1))))
        check(`${f}: "${s}" doesn't say how a button looks`, false, looks.join(", "));
    }
  }
}
// A link that looks like a button is the button: it takes a class buttons.css knows (btn-secondary, primary). A plain
// `a` with a line and room round its words is one more kind (the links on a finished file in Talk were).
for (const f of files.filter((x) => /\.(css|html)$/.test(x) && !/^(?:(?:buttons|shapes)\.css|(?:settings|shared|join)\.html)$/.test(x))) {
  const css = f.endsWith(".css") ? plain(read(f)) : [...read(f).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => plain(m[1])).join("\n");
  for (const [, heads, inside] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?:^|;)\s*border\s*:(?!\s*(?:0|none|inherit))/.test(inside) || !/(?:^|;)\s*padding\s*:(?!\s*0\s*(?:;|$))/.test(inside)) continue;
    for (const s of heads.split(/,(?![^()]*\))/).map((x) => x.trim().replace(/\s+/g, " ")))
      if (/(?:^|[\s>+~])a$/.test(s)) check(`${f}: "${s}" is a link drawn as a button of its own`, false, 'give the link class="btn-secondary" or class="primary"');
  }
}
check("buttons are known by their classes too", madeWith.size > 150 && outOf.length > 25, `${madeWith.size} classes, ${outOf.length} things that are no button`);
check("only the menu's words are left out, not everything called a tab", !/\[role="?tab/.test(rule ? rule[2] : ""));
check("what is no button starts as plain words, never as the browser's own grey box", /\n:where\(button\) \{ border: 0; padding: 0; background: none; color: inherit; font: inherit; cursor: pointer; \}/.test(buttons));

// ── 2. every icon exists ─────────────────────────────────────────────────────────────────
const names = iconNames(sprite), has = new Set(names);
check("each icon is there once", has.size === names.length, names.filter((n, i) => names.indexOf(n) !== i).join(", "));
check("icons.css is up to date (node scripts/build-icons.mjs)", read("icons.css") === iconsCss(sprite));
const fromScript = [...script.matchAll(/\/, "([\w-]+)"\]/g), ...script.matchAll(/": "([\w-]+)"/g)].map((m) => m[1]);
check("buttons.js names only icons there are", fromScript.length > 100 && fromScript.every((n) => has.has(n)), [...new Set(fromScript.filter((n) => !has.has(n)))].join(", ") || String(fromScript.length));
const asked = [];
for (const f of files) {
  if (/^(icons\.css|buttons\.(css|js))$/.test(f)) continue;
  for (const m of read(f).matchAll(/data-bz-ico(?:n)?\\?(?:=|"?'?,\s*)\\?["']([a-z][\w-]*)\\?["']/g)) if (m[1] !== "own") asked.push([f, m[1]]);
}
check("so does every page and script", asked.length > 20 && asked.every(([, n]) => has.has(n)), asked.filter(([, n]) => !has.has(n)).map((x) => x.join(": ")).join(", ") || String(asked.length));

// ── 3. hard edges ────────────────────────────────────────────────────────────────────────
// "No rounded stuff if we can avoid it. For a hand icon, probably we'll need" — and the two Sketch tools that draw something round.
const ROUND = new Set(["i-hand", "tool-pan", "tool-ellipse", "tool-rrect"]);
for (const [, id, art] of sprite.matchAll(/<symbol id="([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g)) {
  const soft = /<(circle|ellipse)\b|\brx=|stroke-line(cap|join)="round"/.test(art) || [...art.matchAll(/\bd="([^"]+)"/g)].some((m) => /[csqta]/i.test(m[1]));
  if (soft !== ROUND.has(id)) check(`icon ${id} has hard edges`, false, soft ? "it has a curve" : "it is on the list of round ones and has none");
}
check("icons a page still draws itself end square too", /:where\(svg, svg \*\) \{ stroke-linecap: square; stroke-linejoin: miter; \}/.test(buttons));

// ── 4. the words find their icon ─────────────────────────────────────────────────────────
const win = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
vm.runInNewContext(script, {
  window: win, Set, Object, MutationObserver: class { observe() {} },
  document: { documentElement: { nodeType: 1, matches: () => false, querySelectorAll: () => [] } },
});
const icon = win.BeeZillaButtons.iconFor;
const expected = {
  "Talk to BeeZilla": "mic", "New conversation": "plus", Feedback: "feedback", Save: "save", "Save to Library": "books", Delete: "bin", Cancel: "close",
  "Download PDF": "download", Upload: "upload", Copy: "copy", Share: "share", Send: "send", "Send back": "send", Edit: "pencil", Open: "open", Look: "eye", "Build on it": "build",
  "See board": "eye", "Fold away": "shrink", Advocate: "shield", Lockdown: "lock", Music: "kind-audio", Pictures: "kind-image", Videos: "kind-video", Documents: "kind-doc", "3D": "kind-model",
  All: "all", Talk: "", Library: "books", "Video books": "kind-book", History: "clock", Memory: "comb", "Sign out": "signout", "Try again": "retry", Accept: "check", Decline: "close",
  "No": "close", "No website — use a name": "company", "Create invitation": "people", "Create public link": "share", "Exit full screen": "shrink",
  Eraser: "tool-eraser", "Erase all": "bin", Thin: "line-thin", Thick: "line-thick", Small: "size-small", Large: "size-large", "List it": "share", "CC on": "captions",
  "×": "close", "✕": "close", "+": "plus", "←": "back",
};
for (const [words, want] of Object.entries(expected)) if (want) check(`"${words}" gets the ${want} icon`, icon(words) === want, icon(words) || "none");
check("words nobody foresaw say nothing, and get a plain hexagon", icon("Zxqv") === "" && has.has("hex") && /\|\| "hex"|: "hex"/.test(script));
// A sign typed into a label is an icon that doesn't match the others. (A label that is one sign alone becomes the icon.)
const SIGN = /[✕✖✗×→←↑↓↗⤢⛶✎✏🗑＋⋯▶⏸■↻↺⟳⚙★☆🎤📎➤]/u;
for (const f of files.filter((x) => !/^(buttons\.js|options-data\.js)$/.test(x))) {
  for (const m of read(f).matchAll(/<button\b[^>]*>([^<>{}$]*)<\/button>/g)) {
    const label = m[1].replace(/&times;/g, "×").replace(/&rarr;/g, "→").replace(/&larr;/g, "←").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).trim();
    if (SIGN.test(label) && label.replace(SIGN, "").trim()) check(`${f}: no sign typed into "${label}"`, false, 'name the icon instead: data-bz-icon="…"');
  }
}

// A sign drawn as filled shapes is black unless it is told its colour, and black on black is nothing (24 pages had it).
check("the three dots beside an agent take their button's colour", /\.bzag-more svg \{[^}]*fill: currentColor/.test(read("agents.css")));

// ── 5. panels ────────────────────────────────────────────────────────────────────────────
// "the top left corner and the bottom right corner are cut. They're not just cut off, but the actual line, the box around it follows that cut"
const cut = /\.bz-cut, \.bz-cut-box \{\s*clip-path: polygon\(([^;]*)\);/.exec(shapes);
check("a panel loses its top left and bottom right corners, and only those", !!cut &&
  cut[1].replace(/\s+/g, " ").replace(/var\(--bz-cut, 18px\)/g, "C") === "C 0, 100% 0, 100% calc(100% - C), calc(100% - C) 100%, 0 100%, 0 C");
check("the line round it follows the cut", /\.bz-cut-box::after \{[\s\S]*?polygon\(evenodd,/.test(shapes));
const panels = (/:where\(([^{}]*)\) \{\s*--c: var\(--bz-cut, 14px\);/.exec(shapes) || ["", ""])[1].split(",").map((s) => s.trim());
check("one list says which boxes are panels", panels.length > 90, String(panels.length));
for (const [what, sel] of Object.entries({ "Inspiration's cards": ".insp-card", "Orchestrate's nodes": ".pal-item", "the Library's cards": ".fw-card", "the board's floating bars": ".wb-toolbar", "the bar over chosen cards": ".wb-selbar",
  "what is said in Talk": ".bubble", "a finished file in Talk": ".file-card", "Code Monkey's steps": ".bzcm-slice", "the search window": ".bz-results", "the window you buy a recipe in": ".bz-modal", "the window of your companies": "#bzCoWindow" }))
  check(`${what} are panels`, panels.includes(sel) || new RegExp(`${sel.slice(1)} bz-cut-box`).test(files.filter((f) => /\.(js|html)$/.test(f)).map(read).join("\n")), sel);

console.log(failed ? `\n${failed} of ${failed + passed} checks failed` : `buttons: ${passed} checks passed`);
process.exit(failed ? 1 : 0);
