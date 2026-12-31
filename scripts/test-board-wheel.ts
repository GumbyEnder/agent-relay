/**
 * The wheel scrolls the page past the Idea Board until the board is pressed (owner,
 * 2026-11-28: "when I scroll down, I want to scroll down past the board, not on the
 * board, unless I click the board itself").
 *
 *   - A scroll over a board nobody has pressed never reaches the board's pan or the
 *     conversation's own scrolling: it is caught on the whole board first (capture) and
 *     left to the page; over a part that would scroll itself, the page is scrolled.
 *   - Pressing the board (not the Talk bar, which is every page's) gives it the wheel;
 *     pressing off it gives it back; the listener on the page goes when the board folds.
 *   - A pinch (Ctrl/⌘ + scroll) is never held back: it zooms the board as before.
 *
 * The real thing, in a browser (the empty board, a card, the conversation card, pressed
 * and not, a pinch, fold and open): scripts/probe-board-wheel.mjs.
 *
 *   npx tsx scripts/test-board-wheel.ts
 */
import { readFileSync } from "node:fs";

let pass = 0;
let fail = 0;
const ok = (name: string, fn: () => void) => {
  try { fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
};
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };

const source = readFileSync("public/buzzy/whiteboard.js", "utf8").replace(/\r\n/g, "\n");
const css = readFileSync("public/buzzy/whiteboard.css", "utf8").replace(/\r\n/g, "\n");

console.log("The wheel is the page's until the board is pressed");

ok("a scroll on a board nobody pressed is caught on the whole board first, before its pan", () => {
  const gate = source.indexOf('root.addEventListener("wheel", function (e) {\n      if (wheelHere || e.ctrlKey || e.metaKey) return;');
  truthy(gate > 0, "the gate on the whole board");
  truthy(/e\.stopPropagation\(\);\s*\/\/ Where nothing on the board would scroll/.test(source.slice(gate)), "it stops the board's own handlers");
  truthy(/\}, \{ capture: true, passive: false \}\);/.test(source.slice(gate, gate + 1500)), "registered in the capture phase, able to hold the page's scroll");
});

ok("over the conversation or a long note, the page is scrolled instead of the part", () => {
  truthy(/if \(!scrollsItself\(e\.target\)\) return;\s*e\.preventDefault\(\);/.test(source));
  truthy(/pageScroller\(\)\.scrollBy\(e\.deltaX \* k, e\.deltaY \* k\);/.test(source));
});

ok("pressing the board gives it the wheel; the Talk bar does not; pressing off it gives it back", () => {
  truthy(/root\.addEventListener\("pointerdown", function \(e\) \{\s*if \(dock\.contains\(e\.target\)\) return;\s*holdWheel\(true\);\s*\}, true\);/.test(source));
  truthy(/function pressedOffBoard\(e\) \{\s*if \(!root\.contains\(e\.target\)\) holdWheel\(false\);/.test(source));
  truthy(source.includes('document.addEventListener("pointerdown", pressedOffBoard, true);'));
  truthy(source.includes('document.removeEventListener("pointerdown", pressedOffBoard, true);'), "folded away, the page's listener goes too");
});

ok("a pinch is never held back: it zooms the board either way", () => {
  truthy(/if \(wheelHere \|\| e\.ctrlKey \|\| e\.metaKey\) return;/.test(source));
});

ok("the board shows when it has the wheel, and the shortcut list says how to give it", () => {
  truthy(/\.wb-panel\.wb-wheel \.wb-canvas/.test(css), "a quiet edge while pressed");
  truthy(source.includes('["Press the board, then scroll", "Move the board (before that, scrolling moves the page)"]'));
});

console.log(`\nboard wheel: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
