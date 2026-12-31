// MK-04/M-17/M-18: mic failures were silent on the calm page — calm.css hides
// #voiceStatus with display:none !important, so every failure note (blocked mic,
// dead transcriber) painted into an invisible element and a broken mic looked
// exactly like voice being off. The fix gives the note an error flag
// (voice.noteErr); paintVoice paints bz-err ONLY while the error note itself is
// the text on the line, and calm.css un-hides just that one state, in red.
// This test slices the real functions out of talk.html and runs them in node:vm
// with a stub DOM, so the class logic cannot drift from the shipped source.
// Room 15528/15529: condition 1 — tool progress never inherits the red;
// condition 2 — the speaking line never shows in red either.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import vm from "node:vm";

const s = readFileSync("public/buzzy/talk.html", "utf8");

// A stub element: tracks the two classes paintVoice toggles.
function el() {
  const cls = new Set(["hidden"]);
  return {
    _cls: cls,
    textContent: "",
    title: "",
    classList: {
      toggle: (n, on) => { if (on) cls.add(n); else cls.delete(n); },
      add: (n) => cls.add(n),
      remove: (n) => cls.delete(n),
      contains: (n) => cls.has(n),
    },
    setAttribute() {},
    querySelector() { return null; },
  };
}
const els = {};
const voice = { replies: false, mic: false, armed: false, paused: false, rec: null,
  speaking: false, sending: false, note: "", noteErr: false, progress: "" };
const c = {
  voice,
  avatars: [],
  window: {},
  setAvatarState() {},
  talkWho() { return "BeeZilla"; },
  document: { getElementById(id) { return (els[id] = els[id] || el()); } },
};
vm.createContext(c);
// paintVoice → stopSpeaking → stageNote → clearVoiceNote, exactly as shipped.
const from = s.indexOf("    function paintVoice() {");
const to = s.indexOf("    // CR-53: a listen session that cannot hear is over");
assert.ok(from > 0 && to > from, "slice markers found in talk.html");
vm.runInContext(s.slice(from, to), c);
const st = () => els.voiceStatus;

// 1. A failure note paints the error: visible, bz-err on, the note's words.
c.stageNote("Microphone blocked — allow the mic for this site, then tap it again.");
assert.equal(voice.noteErr, true, "stageNote flags the note as an error");
assert.equal(st().textContent, "Microphone blocked — allow the mic for this site, then tap it again.");
assert.ok(!st()._cls.has("hidden"), "the error line is not hidden");
assert.ok(st()._cls.has("bz-err"), "the error line carries bz-err");

// 2. Condition 2: speaking outranks the note, and the red never rides along.
voice.speaking = true;
c.paintVoice();
assert.equal(st().textContent, "Speaking — mic off until I finish. (Tap the mic to cut me off.)");
assert.ok(!st()._cls.has("bz-err"), "the speaking line never shows in red");

// 3. Condition 1: a running turn's tool progress outranks the note, no red.
voice.speaking = false;
voice.progress = "Working — read web page…";
c.paintVoice();
assert.equal(st().textContent, "Working — read web page…");
assert.ok(!st()._cls.has("bz-err"), "tool progress never shows in red");

// 4. The turn over, the progress goes and the standing failure is red again —
//    the mic is still broken; the line must not forget that.
voice.progress = "";
c.paintVoice();
assert.equal(st().textContent, "Microphone blocked — allow the mic for this site, then tap it again.");
assert.ok(st()._cls.has("bz-err"), "the error returns with the line it owns");

// 5. Recovery clears both halves: no stale red, nothing left to show.
c.clearVoiceNote();
assert.equal(voice.note, "", "clearVoiceNote empties the note");
assert.equal(voice.noteErr, false, "clearVoiceNote drops the error flag");
c.paintVoice();
assert.ok(st()._cls.has("hidden"), "with no note and no state the line is hidden");
assert.ok(!st()._cls.has("bz-err"), "no bz-err without an error");

// 6. Live states never wear the colour.
voice.mic = true;
c.paintVoice();
assert.equal(st().textContent, "Listening — speak, then tap Send.");
assert.ok(!st()._cls.has("bz-err"), "the listening line is not an error");
voice.mic = false;

// 7. Source-shape guards: paintVoice stays the only writer of the line, and
//    the calm un-hide rule exists — deleting either silently re-hides failures.
const voiceTurn = s.slice(s.indexOf("function streamVoiceTurn"), s.indexOf("function streamTextTurn"));
assert.ok(voiceTurn.includes('voice.progress = payload.state === "running"'),
  "the tool-progress handler routes through voice.progress");
assert.ok(!voiceTurn.includes('getElementById("voiceStatus")'),
  "the voice-turn stream never writes #voiceStatus directly — paintVoice is the only writer");
const calm = readFileSync("public/buzzy/calm.css", "utf8");
assert.ok(calm.includes("#voiceStatus.bz-err { display: block !important;"),
  "calm.css un-hides exactly the bz-err state");
// The hide is a selector GROUP (#voiceStatus shares one rule with #voiceStage
// etc.): #voiceStatus must still be inside the group that ends in the hide.
const gi = calm.indexOf("#voiceStatus,");
assert.ok(gi > -1, "calm.css still lists #voiceStatus");
// From that selector to the rule's closing brace there must be the hide and
// nothing that re-shows it (a "}" before the hide would mean a different rule).
const rule = calm.slice(gi, calm.indexOf("}", gi) + 1);
assert.ok(!rule.slice(0, rule.indexOf("{")).includes("}"), "the hide group is one rule");
assert.ok(rule.includes("{ display: none !important; }"),
  "the group #voiceStatus belongs to is still display:none !important");

console.log("PASS talk status: mic failures paint red, speaking/progress never do");
