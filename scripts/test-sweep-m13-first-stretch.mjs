#!/usr/bin/env node
// M-13: a signed-in ~27s dictation came back missing the FIRST stretch.
//
// buzzygrok #20328 item 5 saw "bakery" and "sourdough" vanish from a long
// dictation. The original PR fixed the wrong thing: it blamed the ASR output
// budget (`max_tokens: 400`) for cutting the END of a long transcript. The
// recorded failure is the opposite shape — it lost the BEGINNING ("I run a
// small bakery on the corner of Maple Street … sourdough, rye bread, and
// cinnamon rolls.") and kept the ending through Monday. That is a 2-browser-
// stretch dictation where the FIRST stretch's words did not survive joining.
//
// The real cause is in the box's stretch joining in public/buzzy/talk.html.
// Each stretch of spoken text is one segment that shows live words while it is
// heard, then is replaced by the transcriber's final words when that clip's
// /api/buzzy/transcribe call returns. `dictFinal(id, text)` set the segment's
// text to whatever arrived — so when a stretch's FINAL transcription came back
// empty (the recogniser / live lane having already shown its words), the
// closing `text = ""` WIPED the words that stretch had already put on the box.
// For a two-stretch dictation the first stretch is the one most often in that
// state, so only the second stretch's words survived: "lost the beginning,
// kept the ending." This test drives that partial→final handoff and pins that
// the first stretch's words always survive.
//
//   node scripts/test-sweep-m13-first-stretch.mjs
//
// Hermetic: it slices the real dictation block out of talk.html and runs it in
// a node `vm` with a stub box (chatInput), exactly how scripts/test-talk-box.mjs
// and scripts/test-talk-opener-first.mjs execute talk.html's inline JS.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.dirname(fileURLToPath(import.meta.url)) + "/..";
const source = readFileSync(path.join(root, "public/buzzy/talk.html"), "utf8");

// The dictation block: `var dict = newChatDraft();` up to the next comment.
const start = source.indexOf("    var dict = newChatDraft();");
const end = source.indexOf("    // Is anything said still on its way into the box?");
if (start < 0 || end < 0 || end < start) {
  console.error("FAIL could not find the dictation block in public/buzzy/talk.html");
  process.exit(1);
}
const block = source.slice(start, end);

let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) {
    passed++;
    console.log("ok   " + name);
  } else {
    failed++;
    console.log("FAIL " + name + (detail ? " — " + detail : ""));
  }
};

// The exact first-stretch opening from the recorded failure, and the ending.
const OPENING =
  "I run a small bakery on the corner of Maple Street. We open at six in the morning and close at three in the afternoon. Every day we bake sourdough, rye bread, and cinnamon rolls.";
const ENDING = "We close later each day and finish the week's orders, through Monday.";

// A stub window in which the dictation block can live: a chatInput whose value
// is the real box value dictRender/dictSeg read and write.
function makeBox() {
  let value = "";
  const input = {
    get value() {
      return value;
    },
    set value(v) {
      value = v;
    },
    readOnly: false,
    scrollTop: 0,
    scrollHeight: 0,
  };
  const ctx = {
    chatState: {},
    bzAgent: null,
    document: { getElementById: (id) => (id === "chatInput" ? input : null) },
    window: { BeeZillaWhiteboard: null, BeeZillaAgents: null, scrollTo() {}, dispatchEvent() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (fn) => fn(),
    location: { search: "" },
    bzFreezeView() {},
    bzJobUrl() {},
    closeSessionsDrawer() {},
    showChatScreen() {},
    renderPaper() {},
    paperLoad: 0,
    advanceChatEpoch() {},
    activeCompanyId: () => null,
    sendNow() {},
  };
  vm.createContext(ctx);
  vm.runInContext(block, ctx);
  return { ctx, box: () => value };
}

// Start a browser dictation stretch, the way startListening() does: bump the
// utterance id, tell the draft it owns that id, close any stale stretch.
function beginStretch(ctx) {
  const id = (ctx.voice_uttSeq = (ctx.voice_uttSeq || 0) + 1);
  ctx.voice_uttId = id;
  ctx.dictOwners.set(id, ctx.dict);
  ctx.dictCloseStale(id);
  return id;
}

// ── 1. Happy path: two stretches, both transcribed, in either order ─────────
for (const order of ["s1thenS2", "s2thenS1"]) {
  const { ctx, box } = makeBox();
  const s1 = beginStretch(ctx); // stretch 1 comes first, as in the browser
  const s2 = beginStretch(ctx);
  ctx.dictLive(s1, OPENING); // live words appear as the person talks
  ctx.dictLive(s2, ENDING);
  ctx.dictHold(s1); // both clips are on their way to /transcribe
  ctx.dictHold(s2);
  const f1 = () => ctx.dictFinal(s1, OPENING);
  const f2 = () => ctx.dictFinal(s2, ENDING);
  if (order === "s1thenS2") {
    f1();
    f2();
  } else {
    f2();
    f1();
  }
  const out = box();
  check(
    `both stretches join in either order (${order})`,
    out.includes("I run a small bakery on the corner of Maple Street") &&
      out.includes("sourdough, rye bread, and cinnamon rolls") &&
      out.includes("through Monday"),
    JSON.stringify(out),
  );
}

// ── 2. REGRESSION (the real M-13 bug): the first stretch's final returns empty
//       and must not wipe the exact words its live lane already showed. ───────
// RED on the pre-fix code: dictFinal(s1, "") overwrote seg.text with "", the
// segment settled empty and only stretch 2's "…Monday" text survived the box —
// the recorded "lost the beginning, kept the ending" shape.
{
  const { ctx, box } = makeBox();
  const s1 = beginStretch(ctx);
  const s2 = beginStretch(ctx);
  // Partial → final handoff: stretch 1 shows its opening live, then its final
  // transcription comes back with nothing (the transcriber heard that clip as
  // silence while the recogniser had already put the words on the box).
  ctx.dictLive(s1, OPENING);
  ctx.dictLive(s2, ENDING);
  ctx.dictHold(s1);
  ctx.dictHold(s2);
  ctx.dictFinal(s2, ENDING); // stretch 2 transcribes fine
  check(
    "the first stretch's live words are on the box before its final returns",
    box().includes("I run a small bakery on the corner of Maple Street"),
    JSON.stringify(box()),
  );
  ctx.dictFinal(s1, ""); // stretch 1's final: an empty transcript
  const out = box();
  check(
    "an empty final for the FIRST stretch does not erase its words",
    out.includes("I run a small bakery on the corner of Maple Street") &&
      out.includes("sourdough, rye bread, and cinnamon rolls"),
    JSON.stringify(out),
  );
  check(
    "…and both stretches still read as one piece of the box's text",
    out.includes("through Monday") &&
      out.indexOf("I run a small bakery") < out.indexOf("through Monday"),
    JSON.stringify(out),
  );
}

// ── 3. The same rule for live re-guesses: an empty partial event must not
//       blank words a stretch already shows. ────────────────────────────────
{
  const { ctx, box } = makeBox();
  const s1 = beginStretch(ctx);
  ctx.dictLive(s1, OPENING);
  ctx.dictLive(s1, ""); // a later guess that the model heard nothing
  ctx.dictHold(s1);
  ctx.dictFinal(s1, OPENING);
  check(
    "an empty live re-guess never blanks the first stretch's words",
    box().includes("I run a small bakery on the corner of Maple Street"),
    JSON.stringify(box()),
  );
}

console.log(
  failed
    ? `FAIL — ${failed} check(s) failed, ${passed} passed`
    : `PASS — the first stretch survives (${passed} checks)`,
);
process.exit(failed ? 1 : 0);
