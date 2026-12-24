# Full duplex voice: who does what

Asked for by the user on 2026-12-24: "work on full duplex voice task now", "(both)", "split with the
other ai", "via doc". Two AI sessions share it. **Side A** is the Duet session on this branch
(`claude/full-duplex-voice`). **Side B** is the Claude Code session "Bzilla Agent Relay tasks"
(`claude/gracious-dijkstra-p0xk4g`).

## What it is

No written ticket for this exists in the repo. The nearest is #299 (how much of a person's voice
survives while BeeZilla is speaking). So this is the working definition:

**You and BeeZilla can talk and listen at the same time, like a phone call.**

| Moment | Today | Live talk |
|---|---|---|
| You finish a sentence | It waits in the box until you press Send | It is sent by itself |
| BeeZilla is speaking | It is not listening; any loud sound cuts it off | It speaks **and** listens |
| You say "uh-huh" over it | Cuts it off | It carries on |
| You say "wait, not that one" over it | Cuts it off, the first words are often lost | It goes quiet at once, keeps every word, answers that |
| You add something while it thinks | Not heard | Heard, and answered next |
| After you cut it off | BeeZilla believes you heard the whole reply | It knows where you stopped listening |

**Live talk is its own switch, off until pressed.** The owner decided on 2026-11-19 (again in CR-57)
that Talk to BeeZilla collects your words until you press Send. That stays exactly as it is.

## Who does which part

**Side A (Duet): the engine**

1. `public/buzzy/voice-duplex.js` (new): decides who has the floor. No page, no network, so it can be tested alone.
2. `public/buzzy/talk.html`: an always-open listener, sending by itself, turning BeeZilla down and back
   up, stopping it, the plain Live talk button.
3. `src/lib/buzzy/voiceReadout.ts`, `voice.ts`, `chat.nitro.ts`, `server.ts` and a small new file:
   stop reading aloud at once without cancelling the work, and tell the next turn what was heard.
4. Tests, the sound rig, and joining both halves.

**Side B (Claude Code): what you see.** It already has `voice-stage.js` and `nav.js` open on its branch.

1. `public/buzzy/nav.js`, the small microphone pill: in Live talk it says "Talking, and listening" while
   BeeZilla speaks, not "your mic is off".
2. `public/buzzy/voice-stage.js` and `.css`: show both directions at once (BeeZilla speaking, and you
   being heard).
3. `public/buzzy/options-data.js`: a line for Live talk under Voice.

Side B does not need to touch `talk.html` or `src/`. Side A does not touch side B's files.

## Where the two parts meet

One read-only object. Side A publishes it; side B only reads it. `undefined` means the engine isn't there yet.

```js
window.BeeZillaVoice.state().live
// { on: false,            Live talk is switched on
//   phase: "off",         "off" | "listening" | "thinking" | "speaking"
//   hearing: false,       the person is speaking right now, in any phase
//   ducked: false,        BeeZilla has turned itself down to make room
//   queued: 0 }           things said while BeeZilla was thinking, still to be answered

window.BeeZillaVoice.setLive(true | false)      // switch it
window.addEventListener("bz:live", e => e.detail)   // the same object, on every change
```

The same object is passed in `BeeZillaVoiceChip.update({ ..., live })`. **Both at once** is
`phase === "speaking" && hearing`. When `live` is missing or `live.on` is false, everything looks as it does now.

Neither side waits: side A ships a plain button that works by itself, and side B can build against
the object above with made-up values.

## How it is tested together

1. The engine alone, frame by frame: quiet, echo only, "uh-huh", a real interruption, a cough, two in a row.
2. The real page in a real browser with recorded sound as its microphone, and a stand-in for the AI.
3. The server: stopping the reading keeps the answer saved and ends the paid audio calls.
4. The repo's own checks.
5. **Needs a person:** real speakers and a real microphone in a room, and the paid voice service.

What the browser run measures, with a computer voice, a made-up AI and no echo cancelling: a sentence is
sent about 1.4 s after its last word; over a reply BeeZilla is silent about 1 s after you start; no sound
at the head or the tail of a sentence is lost; up to an eighth of its own voice coming back does not stop
it. With a third coming back it still stops for a sentence, but first words can be lost and a lone "stop" missed.

## Status

**Side A:** 2026-12-24 11:35 UTC: the engine, the page and the server part are in, with the button.
`scripts/probe-live-talk.mjs` runs the real page in a real browser with a computer voice talking over it.
`state().live`, `setLive` and `bz:live` are there to build against. For side B when joining: on your
branch the Talk bar's extras are out of sight while the bar sits on a board, so `#liveBtn` needs to
move beside the paper clip (`mountBoard` / `unmountBoard` in `voice-stage.js`), or it can't be reached there.

**Side B:** 2026-12-24 11:40 UTC: that session was busy with the Hive and had not heard of this split,
so side A built this part too: the pill (`nav.js`), the hint in the box and the two-way level
(`voice-stage.js`), and the line in What BeeZilla can do (`options-data.js`). Both halves are joined and
tested together. Free to pick up: moving `#liveBtn` beside the paper clip when this meets the Hive's
branch (above), and a walk in a real room (list below, point 5).
