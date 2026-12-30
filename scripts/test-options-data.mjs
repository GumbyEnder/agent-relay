// "All options" (/buzzy/options) lists only what BeeZilla has. This test holds the list to that.
//
// public/buzzy/options-data.js gives every option a `src`: "<file>|<exact words in it>". Here
// each one is looked up. When a button is renamed or removed the words go from the file, this
// fails, and the line on the page is fixed in the same commit (a path starting src/ or scripts/
// is from the repo root, anything else is public/buzzy/). When the src is code (an id, a class,
// an attribute or a link's address: chatDoIt, aria-label="Send") it only proves the control
// exists, not what it is called, so the test finds that control and looks for the option's name
// (each name in a list) ON it: the words inside it, its aria-label, title, placeholder or alt, a
// field's <label>. Words elsewhere in the file do not count, nor a control left in a comment, so a
// renamed label cannot hide behind an id that stayed; code that names no control (a function) is
// refused. An entry whose control has no words of its own (the swatches) says `label: false`; the
// test refuses that on a control that has words, and checks itself on made-up samples. An entry's
// `also` sources (the code a board command runs) must be in the code, not in a comment. It also holds
// the list's shape (every entry says what, where and which page), that each page it opens is one
// the server serves (src/lib/buzzy/pages.nitro.ts), that the three privacy modes are drawn in the
// privacy button's own colours (privacy.css), and that the page, its script and the gear link exist.
//
// usage: node scripts/test-options-data.mjs      exit 0 = the list is true to the code
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUZZY = join(ROOT, "public", "buzzy");
let failed = 0;
const fail = (what, why) => { failed++; console.error(`FAIL  ${what}\n      ${why}`); };
const ok = (what) => console.log(`ok    ${what}`);
const read = (path) => readFileSync(path, "utf8");

// A src that names a piece of code (an id, a class, a function, an attribute, a path) and not words a
// person reads: chatDoIt, wb-sk-btn, redo.pop(), aria-label="Send", <button id="del", /buzzy/options.
const isCodeRef = (w) => /^[a-z][\w.()-]*$/.test(w) || /^\/[\w/-]+$/.test(w) || /^<\w+\s[^>]*=/.test(w) || /^[\w-]+="[^"]*"$/.test(w);
// "Undo, Clear, Done" and "Draw / Done" are several labels in one name.
const labelsOf = (name) => name.split(/\s*,\s*|\s+\/\s+/).map((n) => n.trim()).filter(Boolean);
const MODES = ["open", "advocate", "lockdown"];

// ── the control a code src names, and the words on it ────────────────────────
const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const FIELDS = new Set(["input", "select", "textarea"]);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
// Attributes, also in markup written inside a script's strings (class=\"x\").
const attrsOf = (raw) => {
  const out = {};
  for (const m of raw.matchAll(/([\w:-]+)\s*=\s*(\\?["'])([\s\S]*?)\2/g)) out[m[1].toLowerCase()] = m[3];
  return out;
};
const textOf = (html) => html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]*>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
// The source with its comments blanked (line breaks kept), so a control or a line of code left
// in a comment does not count. In HTML, only script/style contents use code comment rules;
// punctuation in page text is kept. Strings and regular expressions in code are kept whole
// (markup in a script's strings is real; "image/*", "https://" or the backtick in /[*_`]/ is not
// a comment or a string's start); a regular expression is a / after an operator, a bracket, a
// comma or return. A quote not closed on its line ends there.
const COMMENT_OR_STRING = new RegExp([
  /<!--[\s\S]*?(?:-->|$)/, /\/\*[\s\S]*?(?:\*\/|$)/, /\/\/[^\n]*/,
  /(?<=(?:^|[=(,:;!&|?{}[\n]|\breturn|\btypeof)[ \t]*)\/(?![*/])(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/,
  /\\[\s\S]/, /"(?:[^"\\\n]|\\[\s\S])*"?/, /'(?:[^'\\\n]|\\[\s\S])*'?/, /`(?:[^`\\]|\\[\s\S])*`?/,
].map((r) => r.source).join("|"), "g");
const blank = (s) => s.replace(/[^\n]/g, " ");
const bareCode = (src) => src.replace(COMMENT_OR_STRING, (t) => (/^(?:<!--|\/\*|\/\/)/.test(t) ? blank(t) : t));
const bareMemo = { html: new Map(), code: new Map() };
const withoutComments = (src, file) => {
  const html = /\.html$/i.test(file || "");
  const memo = html ? bareMemo.html : bareMemo.code;
  if (!memo.has(src)) {
    const bare = html ? src.replace(/<!--[\s\S]*?(?:-->|$)|(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>|$)/gi,
      (whole, open, _tag, body, close) => open
        ? open + bareCode(body) + close
        : blank(whole)) : bareCode(src);
    memo.set(src, bare);
  }
  return memo.get(src);
};
const literals = (code) => [...code.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1] ?? m[2]);
// What a code src points at: <button id="del" (a tag), aria-label="Send" (an attribute),
// /buzzy/options (a link's address) or chatDoIt / wb-sk-btn (an id or a class). A function
// (removeSelected, redo.pop()) is no control: null.
function refMatcher(ref) {
  if (/^<\w/.test(ref)) return (tag) => tag.raw.startsWith(ref);
  const attr = /^([\w-]+)="([^"]*)"$/.exec(ref);
  if (attr) return (tag) => tag.attrs[attr[1].toLowerCase()] === attr[2];
  if (ref.startsWith("/")) return (tag) => tag.attrs.href === ref;
  if (/^[a-zA-Z][\w-]*$/.test(ref)) return (tag) => tag.attrs.id === ref || String(tag.attrs.class || "").split(/\s+/).includes(ref);
  return null;
}
// The words inside an element: up to its own closing tag (nested ones of the same name counted),
// and only when that is near (markup pieced together in a script may not close at all).
function innerText(body, name, from) {
  const re = new RegExp(`<(/?)${escRe(name)}\\b[^<>]*>`, "gi");
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(body); m && m.index - from < 1500; m = re.exec(body)) {
    depth += m[1] ? -1 : 1;
    if (!depth) return textOf(body.slice(from, m.index));
  }
  return "";
}
// Every control in `src` that `ref` names, each with the words a person sees on it or hears for
// it: its text, aria-label, title, placeholder or alt (a button-like input's value; a field's own
// <label>). whiteboard.js builds its controls with el("tag", "classes", text) and may give one
// words on the lines after, until it is put in place. Comments are not looked in.
function controlsIn(source, ref, file) {
  const match = refMatcher(ref);
  if (!match) return [];
  const body = withoutComments(source, file);
  // Parse each label's target once: an explicit for= overrides wrapping, even when it
  // names a missing field or is empty. data-for is not for=.
  const labels = [...body.matchAll(/<label\b([^<>]*)>([\s\S]*?)<\/label>/gi)].map((m) => ({
    target: attrsOf(m[1]).for, words: textOf(m[2]), start: m.index, end: m.index + m[0].length,
  }));
  const found = [];
  for (const t of body.matchAll(/<([a-zA-Z][\w-]*)(\s[^<>]*?)?\/?>/g)) {
    const tag = { name: t[1].toLowerCase(), raw: t[0], attrs: attrsOf(t[2] || "") };
    if (!match(tag)) continue;
    const words = ["aria-label", "title", "placeholder", "alt"].map((a) => tag.attrs[a]);
    if (tag.name === "input" && /^(button|submit|reset)$/i.test(tag.attrs.type || "")) words.push(tag.attrs.value);
    if (!VOID.has(tag.name)) words.push(innerText(body, tag.name, t.index + t[0].length));
    if (FIELDS.has(tag.name)) {
      // A field's own <label>: the one that names it (for="its id"), the one wrapped around it,
      // or else an unbound one (no for=) right before it.
      const id = tag.attrs.id;
      const nearby = labels.filter((l) => l.target === undefined && l.start >= t.index - 400 && l.start < t.index);
      const named = id && labels.find((l) => l.target === id);
      const around = nearby.find((l) => l.end > t.index);
      const before = nearby.find((l) => l.end <= t.index && /^\s*$/.test(body.slice(l.end, t.index)));
      const label = named || around || before;
      if (label) words.push(label.words);
    }
    found.push({ tag: tag.name, words: words.filter(Boolean) });
  }
  const lines = body.split("\n");
  lines.forEach((line, i) => {
    for (const e of line.matchAll(/(?:\b(\w+)\s*=\s*)?\bel\(\s*(["'])([\w-]+)\2\s*,\s*(["'])([^"']*)\4([^;]*)/g)) {
      if (!match({ name: e[3], raw: "", attrs: { class: e[5] } })) continue;
      const words = literals(e[6]);
      const v = e[1] && escRe(e[1]);
      for (const next of v ? lines.slice(i + 1, i + 20) : []) {
        if (new RegExp(`\\.appendChild\\(\\s*${v}\\s*\\)`).test(next)) break;
        const set = new RegExp(`\\b${v}\\.(?:title|textContent|innerText|placeholder)\\s*=([^;]*)|\\b${v}\\.setAttribute\\(\\s*["'](?:aria-label|title|placeholder)["']\\s*,([^;]*)|\\b${v}\\.appendChild\\(\\s*el\\([^,]*,[^,]*,([^;]*)`).exec(next);
        if (set) words.push(...literals(set[1] ?? set[2] ?? set[3]));
      }
      found.push({ tag: e[3], words: words.filter(Boolean) });
    }
  });
  return found;
}
// What is wrong with an entry whose src is code, or null: its name is not on the control the code
// names, the code names no control, or it says label: false on a control that has words.
function nameProblem(o, ref, body, file) {
  const controls = controlsIn(body, ref, file);
  if (!controls.length) return `src "${ref}" is code that names no control in ${file} (no element with that id, class, attribute or address): point src at the control, or at the words on it.`;
  const words = controls.flatMap((c) => c.words);
  const says = words.length ? words.map((w) => `“${w.slice(0, 50)}”`).join(", ") : "nothing";
  if (o.label === false) {
    return words.length ? `label: false, but the control "${ref}" names has words of its own (${says}): drop label: false and give the option the name on it.` : null;
  }
  const missing = labelsOf(String(o.name)).filter((n) => !words.some((w) => w.includes(n)));
  if (!missing.length) return null;
  return `the control "${ref}" names in ${file} does not say "${missing.join('", "')}" (it says ${says}): the label may have been renamed. Fix the name` +
    (words.length ? "." : ", or write label: false if the control has no words and the name describes it.");
}

// ── the data ─────────────────────────────────────────────────────────────────
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(read(join(BUZZY, "options-data.js")), sandbox, { filename: "options-data.js" });
const OPTIONS = sandbox.window.BZ_OPTIONS;
if (!Array.isArray(OPTIONS) || OPTIONS.length < 100) {
  fail("window.BZ_OPTIONS", `expected a list of at least 100 options, got ${Array.isArray(OPTIONS) ? OPTIONS.length : typeof OPTIONS}`);
  process.exit(1);
}

// Pages the server serves: the PAGES set in pages.nitro.ts.
const pagesSrc = read(join(ROOT, "src", "lib", "buzzy", "pages.nitro.ts"));
const pagesList = /const PAGES = new Set\(\[([^\]]*)\]\)/.exec(pagesSrc);
const PAGES = new Set(pagesList ? [...pagesList[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : []);
if (!PAGES.size) fail("pages.nitro.ts", "could not read the PAGES set");
if (!PAGES.has("options")) fail("pages.nitro.ts", 'PAGES does not list "options", so /buzzy/options would answer 404');

const cache = new Map();
const text = (file) => {
  if (!cache.has(file)) {
    const path = /^(src|scripts)\//.test(file) ? join(ROOT, file) : join(BUZZY, file);
    cache.set(file, existsSync(path) ? read(path) : null);
  }
  return cache.get(file);
};

const seen = new Set();
const blocks = [];
let sourced = 0;
let named = 0;
let described = 0;
let alsoFound = 0;
const modesSeen = [];
OPTIONS.forEach((o, i) => {
  const id = `#${i + 1} ${o && o.group} · ${o && o.name}`;
  for (const k of ["group", "name", "what", "where", "href", "src"]) {
    if (typeof o[k] !== "string" || !o[k].trim()) fail(id, `${k} must be a non-empty string`);
  }
  if (!Array.isArray(o.words) || o.words.length < 1 || o.words.some((w) => typeof w !== "string" || !w.trim())) {
    fail(id, "words must be a list of one or more non-empty strings");
  }
  if (o.label !== undefined && o.label !== false) fail(id, "label can only be false (the name describes the control; it is not a label on the page)");
  if (o.mode !== undefined) {
    if (!MODES.includes(o.mode)) fail(id, `mode "${o.mode}" must be one of ${MODES.join(", ")}`);
    else if (o.group !== "Privacy modes" || String(o.name).toLowerCase() !== o.mode) fail(id, `mode "${o.mode}" belongs on the Privacy modes entry named ${o.mode[0].toUpperCase() + o.mode.slice(1)}`);
    else modesSeen.push(o.mode);
  }
  // also: more sources that must be there too, in the code itself (a comment does not count).
  if (o.also !== undefined) {
    if (!Array.isArray(o.also) || !o.also.length) fail(id, 'also must be a list of one or more "<file>|<words>" sources');
    else for (const s of o.also) {
      const at = typeof s === "string" ? s.indexOf("|") : -1;
      const alsoBody = at > 0 ? text(s.slice(0, at)) : null;
      if (at < 1) fail(id, `also "${s}" must be "<file>|<words in it>"`);
      else if (!s.slice(at + 1).trim()) fail(id, `also "${s}" names no words to find (an empty source proves nothing)`);
      else if (alsoBody === null) fail(id, `also names ${s.slice(0, at)}, which does not exist`);
      else if (!withoutComments(alsoBody, s.slice(0, at)).includes(s.slice(at + 1))) fail(id, `${s.slice(0, at)} no longer has "${s.slice(at + 1)}" in its code: what this option does may have been removed or changed. Fix this line.`);
      else alsoFound++;
    }
  }
  if (typeof o.what === "string" && o.what.length > 420) fail(id, `what is ${o.what.length} characters: one plain line, please`);
  if (blocks[blocks.length - 1] !== o.group) {
    if (blocks.includes(o.group)) fail(id, `group "${o.group}" comes back after another group: keep each group in one block`);
    blocks.push(o.group);
  }
  const key = `${o.group}|${o.name}|${o.where}`;
  if (seen.has(key)) fail(id, "listed twice (same group, name and where)");
  seen.add(key);

  // href: a page this server serves, with no #hash (no page reacts to one) and no query.
  const m = /^\/buzzy\/([a-z-]+)$/.exec(o.href || "");
  if (!m) fail(id, `href "${o.href}" must be /buzzy/<page> with no #hash or ?query`);
  else if (!PAGES.has(m[1])) fail(id, `href "${o.href}" is not a page pages.nitro.ts serves`);
  else if (!existsSync(join(BUZZY, `${m[1]}.html`))) fail(id, `href "${o.href}" has no public/buzzy/${m[1]}.html`);

  // src: the words are in the file.
  const cut = typeof o.src === "string" ? o.src.indexOf("|") : -1;
  if (cut < 1) { fail(id, `src "${o.src}" must be "<file>|<words in it>"`); return; }
  const file = o.src.slice(0, cut);
  const words = o.src.slice(cut + 1);
  const body = text(file);
  if (body === null) fail(id, `src names ${file}, which does not exist`);
  else if (!body.includes(words)) fail(id, `${file} no longer contains "${words}": the control was renamed or removed. Fix this line.`);
  else {
    sourced++;
    if (!isCodeRef(words)) {
      if (o.label === false) fail(id, "label: false is only for an entry whose src is code naming a control with no words; this src is words a person reads, so drop it");
    } else {
      // The code proves the control exists, not what it is called: the name has to be ON it.
      const problem = nameProblem(o, words, body, file);
      if (problem) fail(id, problem);
      else if (o.label === false) described++;
      else named++;
    }
  }
});
for (const m of MODES) {
  const n = modesSeen.filter((x) => x === m).length;
  if (n !== 1) fail(`privacy mode "${m}"`, `${n} entries carry mode: "${m}"; exactly one must (the page draws its name in the mode's colour)`);
}
if (!failed) ok(`${OPTIONS.length} options in ${blocks.length} groups, each with its words found in the code (${sourced} sources checked; ${named} names found on the control their code names, ${described} controls with no words of their own; ${alsoFound} more sources of what options do)`);

// ── the name check itself, on made-up samples ────────────────────────────────
// A label renamed behind an id that stayed is caught although a comment still says the old
// name, or still holds the old control (markup, a script's string, an el() line); label: false
// is refused on a control that has words; a function is no control; a <label> counts only for
// the field it belongs to. And it still finds the names the real files carry: in a script's
// strings, in a field's <label>, in el(), past an "image/*" or an address in a string, and
// after double slashes in HTML prose. Explicit label targets override wrapping and are read
// as attributes, including spacing and case. The file type matters, including in the memoized result.
const SAMPLES = [
  ["a label renamed behind an id that stayed (a comment still says the old name)", { name: "Do it" }, "chatDoIt",
    '<!-- the Do it button -->\n<button id="chatDoIt" type="button" title="Stop asking">Go</button>\n<script>// Do it: stop asking</script>', false],
  ["the old control kept in an HTML comment, the live one renamed", { name: "Do it" }, "chatDoIt",
    '<!-- <button id="chatDoIt" type="button">Do it</button> -->\n<button id="chatDoIt" type="button">Go</button>', false],
  ["the old control kept in a script comment, the live one renamed", { name: "Open" }, "fw-open",
    '// h += "<button class=\\"secondary fw-open\\">Open</button>";\nh += "<button class=\\"secondary fw-open\\">View</button>";', false],
  ["…also after a regular expression with a backtick in it", { name: "Open" }, "fw-open",
    'function snip(md) { return md.replace(/[*_`>|]/g, "").replace(/\\s+/g, " "); }\n// h += "<button class=\\"secondary fw-open\\">Open</button>";\nh += "<button class=\\"secondary fw-open\\">View</button>";\nvar t = `two\nlines`;', false],
  ["an old el() line kept in a block comment, the live one renamed", { name: "Draw / Done" }, "wb-sk-btn",
    '/* var b = el("button", "wb-sk-btn", on ? "Done" : "Draw"); */\nvar b = el("button", "wb-sk-btn", on ? "Finish" : "Sketch");', false],
  ["label: false on a control that has words", { name: "Do it", label: false }, "chatDoIt", '<button id="chatDoIt">Do it</button>', false],
  ["a function, not a control", { name: "Remove" }, "removeSelected", 'function removeSelected() {}\nb.textContent = "Remove";', false],
  ["label: false on an el() control a later line gives a title", { name: "Colours", label: false }, "wb-sk-swatches",
    'var sw = el("span", "wb-sk-swatches");\nsw.title = "Ink colours";\nstrip.appendChild(sw);', false],
  ["a <label> right before the field that belongs to another one (for=)", { name: "Background" }, "cvBg",
    '<div class="row"><label for="cvW">Background</label><input id="cvBg" type="color" /></div>', false],
  ["a wrapping label explicitly targeting another field", { name: "Background" }, "cvBg",
    '<label for="cvW">Background <input id="cvBg" /></label><input id="cvW" />', false],
  ["a wrapping label with a missing explicit target", { name: "Background" }, "cvBg",
    '<label for="missing">Background <input id="cvBg" /></label>', false],
  ["a wrapping label with an empty explicit target", { name: "Background" }, "cvBg",
    '<label for="">Background <input id="cvBg" /></label>', false],
  ["data-for is not an explicit label target", { name: "Background" }, "cvBg",
    '<label data-for="cvBg">Background</label><div><input id="cvBg" /></div>', false],
  ["a preceding unbound label may have data-for", { name: "Background" }, "cvBg",
    '<label data-for="cvW">Background</label><input id="cvBg" />', true],
  ["an explicit label target with spaces around equals", { name: "Background" }, "cvBg",
    '<label for = "cvBg">Background</label><div><input id="cvBg" /></div>', true],
  ["an explicit label target with mixed case and single quotes", { name: "Background" }, "cvBg",
    "<LABEL FOR = 'cvBg'>Background</LABEL><div><input id='cvBg' /></div>", true],
  ["an explicit target in escaped script markup", { name: "Background" }, "cvBg",
    'h += "<label for = \\"cvBg\\">Background</label><div><input id=\\"cvBg\\" /></div>";', true],
  ["a wrapping label explicitly targeting its contained field", { name: "Background" }, "cvBg",
    '<label for="cvBg">Background <input id="cvBg" /></label>', true],
  ["the name on the control, over two lines", { name: "Do it" }, "chatDoIt", '<button id="chatDoIt" class="secondary"\n    title="Stop asking">Do it</button>', true],
  ["markup in a script's strings", { name: "Open" }, "fw-open", 'h += "<button type=\\"button\\" class=\\"secondary fw-open\\" data-key=\\"" + k + "\\">Open</button>";', true],
  ["past an \"image/*\" and an address in strings, and a comment after", { name: "Delete" }, "<button id=\"del\"",
    '<input type="file" accept="image/*" /><a href="https://example.com/x">x</a>\n<button id="del" title="Delete it">Delete mark</button> <!-- note -->', true],
  ["a field named by the <label> before it", { name: "Background" }, "cvBg",
    '<div class="row"><label>Width</label><input id="cvW" /></div><div class="row"><label>Background</label><input id="cvBg" type="color" value="#141414" /></div>', true],
  ["a field inside its <label>", { name: "Background" }, "cvBg", '<div class="row"><label>Background <input id="cvBg" type="color" /></label></div>', true],
  ["a field named by for=", { name: "Background" }, "cvBg", '<label for="cvBg">Background</label><div class="row"><input id="cvBg" type="color" /></div>', true],
  ["el() with its words", { name: "Draw / Done" }, "wb-sk-btn", 'var b = el("button", "wb-sk-btn", on ? "Done" : "Draw");', true],
  ["label: false on an el() control with no words", { name: "Colours", label: false }, "wb-sk-swatches",
    'var sw = el("span", "wb-sk-swatches");\nINK.forEach(function (c) { var b = el("button", "wb-sk-ink"); b.title = c; sw.appendChild(b); });\nstrip.appendChild(sw);', true],
  ["double slashes in an HTML control's text", { name: "Left // Right" }, "choice",
    '<button id="choice">Left // Right</button>', true, "sample.html"],
  ["a URL in prose before a control on the same line", { name: "Open" }, "choice",
    '<p>Visit https://example.test/help</p><button id="choice">Open</button>', true, "sample.html"],
  ["apostrophes and backticks in prose before double slashes", { name: "Open" }, "choice",
    '<p>Don\'t treat `left // right` as code.</p><button id="choice">Open</button>', true, "sample.html"],
  ["a real HTML comment after double slashes in prose", { name: "Open" }, "choice",
    '<p>Left // right</p><!-- <button id="choice">Open</button> --><button id="choice">View</button>', false, "sample.html"],
  ["an inline script comment still cannot supply an old control", { name: "Open" }, "choice",
    '<script>// old: <button id="choice">Open</button>\n</script><button id="choice">View</button>', false, "sample.html"],
  ["a script line comment ends at its script block", { name: "Open" }, "choice",
    '<script>// comment</script><button id="choice">Open</button>', true, "sample.html"],
  ["a script block comment still cannot supply an old control", { name: "Open" }, "choice",
    '<script>/* <button id="choice">Open</button> */</script><button id="choice">View</button>', false, "sample.html"],
  ["a string in an inline script keeps its double slashes", { name: "Left // Right" }, "choice",
    '<script>h = \'<button id="choice">Left // Right</button>\';</script>', true, "sample.html"],
  ["a line comment in a JavaScript file", { name: "Open" }, "choice",
    '// <button id="choice">Open</button>', false, "sample.js"],
  ["the same double slashes are prose in an HTML file", { name: "Open" }, "choice",
    '// <button id="choice">Open</button>', true, "sample.html"],
  ["a CSS comment still cannot supply an old control", { name: "Open" }, "choice",
    '<style>/* <button id="choice">Open</button> */</style><button id="choice">View</button>', false, "sample.html"],
  ["block-comment punctuation in page text is prose too", { name: "Open" }, "choice",
    '<p>Use /* for this example</p><button id="choice">Open</button>', true, "sample.html"],
];
let samplesRight = 0;
for (const [what, o, ref, body, passes, file = "sample.js"] of SAMPLES) {
  const problem = nameProblem(o, ref, body, file);
  if (!problem === passes) samplesRight++;
  else fail(`the name check: ${what}`, passes ? `refused it: ${problem}` : "let it through");
}
if (samplesRight === SAMPLES.length) ok(`the name check catches a renamed label, a needless label: false and a function, respects label targets, and preserves HTML prose (${SAMPLES.length} samples)`);

// ── board shortcuts must actually reach their actions ────────────────────────
// Independent `also` matches can come from unrelated handlers or toolbar buttons.
// Run the registered key handler and its undo/redo helpers, with the board focused;
// only DOM guards and unrelated side effects are stubbed. Parsing keeps braces in
// strings/comments and nested branches from truncating a handler.
function shortcutProblem(source) {
  const tree = ts.createSourceFile("whiteboard.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = ["onKeyDown", "doUndo", "doRedo"];
  const functions = new Map(names.map((name) => [name, []]));
  let registered = false;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && functions.has(node.name?.text)) functions.get(node.name.text).push(node.getText(tree));
    if (ts.isCallExpression(node) && node.expression.getText(tree) === "document.addEventListener" &&
        ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === "keydown" &&
        node.arguments[1]?.getText(tree) === "onKeyDown") registered = true;
    ts.forEachChild(node, visit);
  }
  visit(tree);
  if (!registered) return "the board must register onKeyDown for keydown";
  for (const [name, found] of functions) if (found.length !== 1) return `expected one ${name} handler, found ${found.length}`;
  const effects = [];
  const outside = { contains: () => false };
  const canvas = { closest: () => null };
  const context = vm.createContext({
    root: { isConnected: true }, document: { activeElement: canvas }, canvas,
    body: { contains: () => true }, sideWrap: outside, side: outside, hist: outside, fly: outside,
    typingInto: () => false, pointerBusy: false, spaceDown: false,
    state: { cards: [], links: [] },
    stopBuild() {}, paintUndo() {},
    restore(value) { effects.push(value); },
    duplicateSelected() { effects.push("duplicate"); },
  });
  try {
    vm.runInContext([...functions.values()].flat().join("\n"), context, { timeout: 1000 });
    for (const modifier of ["ctrlKey", "metaKey"]) {
      for (const [key, shiftKey, expected] of [["d", false, "duplicate"], ["z", false, "undo"], ["z", true, "redo"], ["y", false, "redo"]]) {
        for (const letter of [key, key.toUpperCase()]) {
          effects.length = 0;
          context.undo = ["undo"];
          context.redo = ["redo"];
          let prevented = false;
          context.event = { key: letter, ctrlKey: false, metaKey: false, altKey: false, shiftKey,
            [modifier]: true, target: canvas, preventDefault() { prevented = true; } };
          vm.runInContext("onKeyDown(event)", context, { timeout: 1000 });
          if (!prevented || effects.length !== 1 || effects[0] !== expected) {
            return `${modifier}${shiftKey ? "+Shift" : ""}+${letter} must prevent the browser default and run ${expected}; got ${JSON.stringify(effects)}`;
          }
        }
      }
    }
  } catch (error) { return `could not exercise the board shortcut: ${error.message}`; }
  return null;
}
const shortcutIssue = shortcutProblem(text("whiteboard.js"));
if (shortcutIssue) fail("Idea Board Duplicate / Undo / Redo shortcuts", shortcutIssue);
else ok("Duplicate, Undo and Redo keys reach their own actions (Ctrl and Cmd, lower/upper case, Shift+Z and Y)");

// Prove this check refuses actions left in another handler, another key branch,
// a comment, or an unrelated undo/redo button. These self-checks run in test:ci too.
const shortcutSample = (handler, undo = "restore(undo.pop());") => `
  function onKeyDown(e) { var mod = e.ctrlKey || e.metaKey; ${handler} }
  function doUndo() { ${undo} }
  function doRedo() { restore(redo.pop()); }
  document.addEventListener("keydown", onKeyDown);
`;
const goodKeys = `
  if (mod && (e.key === "d" || e.key === "D")) { e.preventDefault(); duplicateSelected(); }
  if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); }
  if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); doRedo(); }
`;
const SHORTCUT_SAMPLES = [
  ["connected keys and actions", shortcutSample(goodKeys), true],
  ["Duplicate action in another handler", shortcutSample(goodKeys.replace("duplicateSelected();", "")) +
    "function unrelated(e) { e.preventDefault(); duplicateSelected(); }", false],
  ["Undo action in another handler", shortcutSample(goodKeys.replace("else doUndo();", "else {}")) +
    "function unrelated() { doUndo(); }", false],
  ["Duplicate action under a different key", shortcutSample(goodKeys.replace('e.key === "d"', 'e.key === "q"')), false],
  ["Undo and Redo swapped", shortcutSample(goodKeys.replace("if (e.shiftKey) doRedo(); else doUndo();", "if (e.shiftKey) doUndo(); else doRedo();")), false],
  ["Duplicate action only in a comment", shortcutSample(goodKeys.replace("duplicateSelected();", "/* duplicateSelected(); */")), false],
  ["Undo restore only in another button", shortcutSample(goodKeys, "") + "function button() { restore(undo.pop()); }", false],
];
let shortcutsRight = 0;
for (const [what, source, passes] of SHORTCUT_SAMPLES) {
  const problem = shortcutProblem(source);
  if (!problem === passes) shortcutsRight++;
  else fail(`the shortcut check: ${what}`, passes ? `refused it: ${problem}` : "let it through");
}
if (shortcutsRight === SHORTCUT_SAMPLES.length) ok(`the shortcut check rejects disconnected keys and actions (${SHORTCUT_SAMPLES.length} samples)`);

// ── the page ─────────────────────────────────────────────────────────────────
const pagePath = join(BUZZY, "options.html");
if (!existsSync(pagePath)) fail("options.html", "public/buzzy/options.html is missing");
else {
  const page = read(pagePath);
  if (!/<script src="\/buzzy\/options-data\.js"><\/script>/.test(page)) fail("options.html", "it must load /buzzy/options-data.js");
  if (!/<title>BeeZilla — All options<\/title>/.test(page)) fail("options.html", "the title must be “BeeZilla — All options”");
  if (/document\s*\.\s*addEventListener\(\s*["'](click|mousedown|pointerdown|pointerup)["']/.test(page)) {
    fail("options.html", "BeeZilla's rule: nothing closes on a click outside it (Esc or an X only)");
  }
  ok("options.html loads the data and keeps the page rules");

  // The three privacy modes are drawn in the privacy button's colours: Open green, Advocate yellow,
  // Lockdown red (owner, 2026-11-21). A recolour in privacy.css has to reach this page too.
  const privacyCss = read(join(BUZZY, "privacy.css"));
  let colours = 0;
  for (const m of MODES) {
    const want = new RegExp(`:is\\(\\.privacy-btn,[^)]*\\)\\[data-mode="${m}"\\]\\s*\\{\\s*--btn-ink:\\s*(#[0-9a-f]{6})\\s*;`, "i").exec(privacyCss);
    const have = new RegExp(`--bz-mode-${m}:\\s*(#[0-9a-f]{6})\\s*;`, "i").exec(page);
    const used = new RegExp(`\\.ao-item\\[data-mode="${m}"\\]\\s+\\.ao-name\\s*\\{\\s*color:\\s*var\\(--bz-mode-${m}\\)`).test(page);
    if (!want) fail(`${m} colour`, `privacy.css has no :is(.privacy-btn, …)[data-mode="${m}"] { --btn-ink: #xxxxxx; } rule to copy the colour from`);
    else if (!have) fail(`${m} colour`, `options.html has no --bz-mode-${m}: #xxxxxx;`);
    else if (want[1].toLowerCase() !== have[1].toLowerCase()) fail(`${m} colour`, `options.html draws ${m} in ${have[1]} but the privacy button uses ${want[1]}`);
    else if (!used) fail(`${m} colour`, `options.html never uses --bz-mode-${m} for the name of the ${m} option (.ao-item[data-mode="${m}"] .ao-name)`);
    else colours++;
  }
  if (colours === MODES.length) ok("Open, Advocate and Lockdown are drawn in the privacy button's colours");
}

// ── the way in: the settings gear ────────────────────────────────────────────
if (!read(join(BUZZY, "nav.js")).includes('href="/buzzy/options"')) fail("nav.js", 'the settings gear has no link to href="/buzzy/options"');
else ok("the settings gear links to All options");

if (failed) {
  console.error(`\n${failed} problem${failed === 1 ? "" : "s"}.`);
  process.exit(1);
}
console.log("\nAll options is true to the code.");
