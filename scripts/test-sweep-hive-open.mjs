// What somebody got on the Hive can really be opened: the address BeeZilla gives (boardRecipes.ts opensAt) is one that Talk
// and the Hive page act on, a reply shows it as a link, and a recipe unfolds with every step in its order. In a real run a
// person paid for a recipe, was told that it is "with your recipes", asked for it again and again and never saw it.
// No browser: the page's own functions on a small stand-in. How it looks is for a browser to say.
//
// Run: node scripts/test-sweep-hive-open.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let failed = 0;
const ok = (yes, what, more = "") => { if (yes) console.log("ok   " + what); else { failed += 1; console.log("FAIL " + what + (more ? " — " + JSON.stringify(more) : "")); } };
const [browse, nav, hive, did, reply, recipes] = ["public/buzzy/browse.js", "public/buzzy/nav.js", "public/buzzy/hive.js", "public/buzzy/privacy-page.js", "public/buzzy/reply-markdown.js", "src/lib/buzzy/boardRecipes.ts"].map(read);

// ── the two addresses, and who acts on them ──────────────────────────────
const [recipe, skill] = ["/buzzy/talk?recipe=brc_hive_a-B_9", "/buzzy/hive#skill-sk_09af"];
ok(recipes.includes('"/buzzy/talk?recipe=" + hiveRecipeId(') && recipes.includes('"/buzzy/hive#skill-" + s.id'), "the server gives these two and no others");
ok(/params\.get\("recipe"\)[\s\S]{0,120}bzShowRecipe\(recipe\)/.test(nav) && /URLSearchParams\(location\.search\)\.get\("recipe"\)[\s\S]{0,300}bzShowRecipe\(recipeAsked\)/.test(browse), "Talk opens the recipe, come to from another page or loaded at that address");
{
  const from = hive.indexOf("  function opener(link) {"), to = hive.indexOf("  /** /buzzy/hive#skill-<id>, once");
  const opened = [];
  const opener = vm.runInNewContext(hive.slice(from, to) + "; opener", {
    str: (v) => (typeof v === "string" ? v : ""), el: (tag, cls, words) => ({ tag, words }), openSkill: (id) => opened.push(id), button: (words, _c, does) => ({ tag: "button", words, press: () => does({}) }),
  });
  const [r, s] = [opener({ label: "Read the recipe", href: recipe }), opener({ label: "Read how it goes", href: skill })];
  s.press();
  ok(r.tag === "a" && r.href === recipe && s.tag === "button" && opened.join() === "sk_09af", "the Hive page links to the recipe, and opens a skill right there", [r, opened]);
  ok([undefined, {}, { href: "https://evil.example" }, { href: "/buzzy/talk?recipe=x&y=1" }, { href: "javascript:alert(1)" }].every((l) => opener(l) === null), "and makes a link of nothing else");
  ok(/opener\(d\.link\)/.test(hive) && /opener\(g\.got\)/.test(hive) && /talk\\\?recipe=\|hive#skill-/.test(did), "it stands at what came of it, and in both lists of what BeeZilla did");
}

// ── in a reply ───────────────────────────────────────────────────────────
{
  const node = (tag, text = "") => ({ tag, text, kids: [], appendChild(k) { this.kids.push(k); }, set textContent(t) { this.text = t; }, get textContent() { return this.text; }, setAttribute() { /* nothing here looks at one */ } });
  const window = {}, document = { createElement: (t) => node(t), createTextNode: (t) => node("#", t) };
  vm.runInNewContext(reply, { window, document });
  const api = Object.values(window).find((v) => v && typeof v.renderInto === "function") ?? { renderInto: window.renderInto };
  const links = (text) => { const box = node("div"); api.renderInto(box, text); const all = []; (function walk(n) { if (n.tag === "a") all.push([n.text, n.href]); n.kids.forEach(walk); })(box); return all; };
  ok(links(`It's here.\n[Read the recipe](${recipe})`).join() === `Read the recipe,${recipe}` && links(`[Read how it goes](${skill})`).length === 1, "in a reply it is a link", links(`[Read the recipe](${recipe})`));
  ok(!links("[x](/buzzy/settings) [y](https://evil.example) [z](/buzzy/talk?agent=1) [w](//evil.example/buzzy/talk?recipe=1)").length, "and no other address becomes one because of it");
}

// ── and there it unfolds ─────────────────────────────────────────────────
{
  const from = browse.indexOf("  function readRecipe(btn, rc) {"), to = browse.indexOf("  // /buzzy/talk?recipe=<id>");
  const box = { hidden: true, innerHTML: "" }, btn = { attrs: { "aria-controls": "obRead0" }, textContent: "Read", getAttribute(n) { return this.attrs[n]; }, setAttribute(n, v) { this.attrs[n] = v; } };
  const readRecipe = vm.runInNewContext(browse.slice(from, to) + "; readRecipe", { document: { getElementById: (id) => (id === "obRead0" ? box : null) }, esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;") });
  readRecipe(btn, { order: ["a", "b", "c"], graph: { nodes: [{ id: "c", kind: "output", title: "One page", body: "The three lists." }, { id: "b", kind: "skill", title: "Pack", body: "Three boxes. <img src=x>" }, { id: "a", kind: "agent", title: "agent.md", body: "Keep it short." }] } });
  ok(!box.hidden && btn.textContent === "Close" && btn.attrs["aria-expanded"] === "true" && /How to work.*Keep it short\..*Step 1: Pack.*Three boxes\..*What comes out: One page.*three lists/s.test(box.innerHTML), "every step is there to read, in the order it runs", box.innerHTML);
  ok(!box.innerHTML.includes("<img"), "a stranger's words stay words");
  readRecipe(btn, {});
  ok(box.hidden && btn.textContent === "Read", "and it folds again");
}
console.log(failed ? `\n${failed} failed` : "\nopening what came from the Hive: all passed");
process.exit(failed ? 1 : 0);
