// The bounding box (owner, 2026-12-23, docs/decisions/the-bounding-box.md):
//   "the canvas is infinite in all directions, and you start right in the middle. And that middle
//    is called the bounding box … By default, the how it works should be outside of the bounding
//    box. So you start with chat in focus, but you see enough of the yellow line to know that you
//    should be going top left to see how it works."
//
// The arithmetic, at every width BeeZilla supports, and the pins that keep the rule in the code.
// No browser needed; the real board is measured in scripts/probe-bounding-box.mjs.
//
//   node scripts/test-bounding-box.mjs
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const source = read("public/buzzy/whiteboard.js");
const sandbox = { console, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, setTimeout: () => 0, clearTimeout: () => {} };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: "whiteboard.js" });
const bb = sandbox.BeeZillaWhiteboard.boundingBox;

let pass = 0, fail = 0;
const ok = (name, fn) => {
  try { fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
};

// What can be seen of the canvas at each size, as chatRoom() reads it: the tools' rail on a desk,
// their row across the top on a phone, and the strip kept for the yellow line (LINE_ROOM).
const LINE = Number(/var LINE_ROOM = (\d+);/.exec(source)[1]);
const screens = [[2560, 1200], [1920, 900], [1440, 760], [1280, 620], [768, 700], [390, 560], [360, 560], [320, 480]].map(([w, h]) => {
  const small = w <= 760;
  const base = { l: small ? 8 : 72, t: small ? 68 : 8, r: w - 8, b: h - 8 };
  return { w, h, room: (side) => (side === "right" ? { ...base, r: base.r - LINE } : { ...base, l: base.l + LINE }) };
});
const HOW = { w: 252, h: 180 };

ok("How it works waits on the left, where the owner said to look", () => assert.equal(bb.side, "left"));

for (const side of ["left", "right"]) {
  for (const s of screens) {
    const room = s.room(side);
    const size = { w: Math.min(360, room.r - room.l), h: Math.min(480, room.b - room.t) };
    const chat = { x: 5000, y: -3000 };              // anywhere: the canvas has no edges
    const at = bb.start(room, size, side);
    const box = bb.of(chat, at, s);
    const how = bb.howSpot(box, HOW, [{ ...chat, ...size }], side);
    ok(`${s.w}px, ${side}: the chat is wholly in the bounding box, with room for the line beside it`, () => {
      const x = chat.x - box.x, y = chat.y - box.y;
      assert.ok(x >= room.l && x + size.w <= room.r && y >= room.t && y + size.h <= room.b, JSON.stringify({ x, y, size, room }));
      assert.ok((side === "left" ? x : s.w - x - size.w) >= LINE + 8, "the line's strip");
    });
    ok(`${s.w}px, ${side}: How it works is wholly outside it, at the top ${side}`, () => {
      assert.ok(bb.outside(box, how, HOW));
      assert.ok(side === "left" ? how.x + HOW.w < box.x : how.x > box.x + box.w, "to the " + side);
      assert.ok(how.y < box.y, "its top is above the bounding box's");
    });
  }
}

ok("How it works goes past a card that is already there, never on top of it", () => {
  const box = { x: 0, y: 0, w: 1440, h: 760 };
  const first = bb.howSpot(box, HOW, []);
  const inTheWay = [{ x: first.x - 40, y: first.y + 20, w: 300, h: 200 }, { x: first.x - 420, y: first.y, w: 300, h: 200 }];
  const at = bb.howSpot(box, HOW, inTheWay);
  assert.ok(bb.outside(box, at, HOW));
  for (const c of inTheWay) assert.ok(bb.outside(c, at, HOW), JSON.stringify({ at, c }));
});

ok("the side is one word in one place", () => {
  assert.equal((source.match(/var HOW_SIDE = /g) || []).length, 1);
});
ok("a board with a Chat card opens on the bounding box, and one left away from the chat comes back to it", () => {
  assert.match(source, /if \(opening && goToBoundingBox\(\)\) return;/);
  assert.match(source, /else if \(cardById\(CHAT_ID\) && !cardInSight\(cardById\(CHAT_ID\)\)\) goToBoundingBox\(\);/);
});
ok("the account keeps where BeeZilla put the box, so one the person moved is never moved back", () => {
  const server = read("src/lib/buzzy/whiteboards.ts");
  assert.match(server, /autoX: \{ kind: "number" \}/);
  assert.match(server, /autoY: \{ kind: "number" \}/);
});
ok("bounding box is the term in the glossary and the decisions", () => {
  assert.match(read("docs/beezilla/GLOSSARY.md"), /\| \*\*bounding box\*\* \|/);
  assert.match(read("docs/decisions/README.md"), /\(the-bounding-box\.md\)/);
});

console.log(`\nbounding box: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
