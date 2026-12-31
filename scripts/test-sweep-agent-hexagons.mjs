// Every agent button in the strip is a hexagon: BeeZilla's team (Code Monkey, Bunnyzilla…), a colony's
// box, the plus that adds an agent, the face in the header and the company at the bottom left.
//
// Owner, 2026-12-23: "the icons went back to being square for adding new zillas like Code Monkey and
// Bunnyzilla. Add an agent. All those buttons have to be hexagonal. I don't know how that happened, but
// you got to be careful with that."
//
// How it happened: their shape was a border-radius, and the "no rounded corners" rule of 2026-12-16
// (shapes.css: * { border-radius: 0 !important }) turns every border-radius into a square. So the shape
// comes from one class, .bzag-hex, which clips; this test keeps every one of them on it.
//
// Run: node scripts/test-sweep-agent-hexagons.mjs   (test:ci runs it: run-sweep-tests.mjs)
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL("../public/buzzy/" + p, import.meta.url), "utf8");
const css = read("agents.css").replace(/\/\*[\s\S]*?\*\//g, " ");
const agents = read("agents.js");
const nav = read("nav.js");

let checks = 0;
let fails = 0;
const ok = (cond, msg) => { checks++; if (!cond) { fails++; console.log("FAIL " + msg); } };

// 1. The class itself is a regular hexagon, drawn by a clip and never by round corners.
const block = (sel) => {
  const at = css.search(new RegExp("(^|[}\\s])" + sel.replace(/[.:]/g, "\\$&") + "\\s*\\{"));
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};
const hex = block(".bzag-hex"), fill = block(".bzag-hex::before");
ok(/clip-path:\s*var\(--hex\)/.test(hex) && /clip-path:\s*var\(--hex\)/.test(fill), ".bzag-hex and its fill are clipped to --hex");
const points = (hex.match(/--hex:\s*polygon\(([^)]*)\)/)?.[1] ?? "").split(",").map((p) => p.trim().split(/\s+/).map(parseFloat));
ok(points.length === 6, "--hex has six points");
const side = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sides = points.map((p, i) => side(p, points[(i + 1) % points.length]));
ok(sides.length === 6 && sides.every((s) => Math.abs(s - 50) < 0.2), "all six sides are the same length in a square box: " + sides.map((s) => s.toFixed(1)).join(", "));

// 2. Everything that shows an agent (or a colony, the plus, the company) wears the class.
const worn = {
  "bzag-ring": agents, "bzag-folder": agents, "bzag-plus": agents, "bz-agent-face": agents, "bz-co-mark": agents + nav,
};
for (const [cls, src] of Object.entries(worn)) {
  const uses = [...src.matchAll(new RegExp("[\"'`]([^\"'`\\n]*\\b" + cls + "\\b(?!-)[^\"'`\\n]*)[\"'`]", "g"))]
    .map((m) => m[1])
    .filter((s) => /^[\w -]+$/.test(s));   // a class name being given, not a selector being looked up
  ok(uses.length > 0, `${cls} is made somewhere`);
  uses.forEach((u) => ok(/\bbzag-hex\b/.test(u), `"${u}" must also be a bzag-hex`));
}

// 3. No rule takes the shape away again, or draws a line the clip would cut.
const owned = /\.(bzag-hex|bzag-ring|bzag-folder|bzag-plus|bz-agent-face|bz-co-mark)(?![\w-])/;
for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  for (const sel of m[1].split(",").map((s) => s.trim())) {
    const last = sel.split(/[\s>+~]+/).pop() || "";
    if (!owned.test(last) || /::(before|after)/.test(last)) continue;
    ok(!/border-radius/.test(m[2]), `${sel}: a border-radius is no shape here (it is always 0)`);
    ok(!/clip-path:\s*none/.test(m[2]), `${sel}: takes the hexagon away`);
    ok(!/(^|;|\s)border(-width|-style|-color)?:(?!\s*(0|none)\b)/.test(m[2]), `${sel}: a border is cut off by the hexagon; set --hex-line instead`);
  }
}

// 4. A phone's rail (#bzAgentsTab) is a solid strip, so it stays under the page's two bars: a window that
//    opens from them reaches over it (the rail hid the left of the Privacy window, 2026-12-23).
const rail = Number((css.match(/#bzAgentsTab\s*\{[^}]*?z-index:\s*(\d+)/) || [])[1]);
const bars = [(read("oneboard.css").match(/\.bz-head\s*\{[^}]*?z-index:\s*(\d+)/) || [])[1], (nav.match(/header:has\(#bzChrome\)\{[^}]*?z-index:(\d+)/) || [])[1]].map(Number);
ok(rail > 0 && bars.every((z) => z > rail), `the rail (${rail}) lies under both bars (${bars.join(", ")})`);

console.log(fails ? `${fails} of ${checks} checks failed` : `agent hexagons: ${checks} checks passed`);
process.exit(fails ? 1 : 0);
