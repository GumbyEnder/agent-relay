# BeeZilla's animated icon — made by BeeZilla itself

Owner, 2026-12-01: "we need to have it so that we can build the Zilla icon with all of its
animation in Zilla itself. If we can't do that, it's going."

These seven GIFs are BeeZilla's own work, byte for byte: someone used BeeZilla the way a person
would (the owner's blank head, `BeeZilla-Blank-Circle-Safe.png`, and the owner's faces on its
Idea Board) and asked for them in words. Nothing was drawn or edited by hand; each file here has
the same SHA-256 as the `anim-…-in-BeeZilla-Blank-Circle-Safe.gif` BeeZilla put in its Library.

| File | Mood | Face | Made | What BeeZilla said it does |
|---|---|---|---|---|
| `idle.gif` | idle | 01 Neutral | 2 Dec | The eyes blink once while the face bobs gently. |
| `listening.gif` | listening (and happy) | 02 Happy Eyes | 2 Dec | Its words were lost (the Mac stopped the test server before the page showed the reply). The frames: the happy eyes blink softly once a loop (24 frames, 1.9 s). |
| `thinking.gif` | thinking | 11 Thinking | 1 Dec | The three dots pulse in a wave, like a loading indicator. |
| `working.gif` | working | 14 Loading | 1 Dec | The dots spin around in a circle to show it's working. |
| `talking.gif` | talking | 15 Happy Smile | 2 Dec | The happy face bobs gently while the smile opens and closes as if talking. |
| `done.gif` | done | 21 Lightbulb | 1 Dec | The bulb pulses with a soft glow while its rays flicker to show the task is done. |
| `trouble.gif` | trouble | 13 Nervous | 2 Dec | The wide eyes blink while the wavy mouth trembles to show trouble. |

## 1 December: all seven

A ChatGPT helper (OpenAI gpt-6.1-terra) put the head and seven faces on the board and asked, in
one message:

> "These seven pictures are my BeeZilla faces and the other picture is my blank BeeZilla head.
> Please animate each face inside the blank head as its own looping GIF for my app icon: 128 by
> 128 pixels, with a see-through background for a dark header. The neutral face is idle, happy
> eyes is listening, thinking is thinking, loading is working, happy smile is talking, lightbulb
> is done, and nervous is trouble. Make the motion fit each mood: blink, turn the loading
> spinner, glow the bulb, and open and close the happy smile mouth as if speaking. Please make
> all seven GIFs."

The first run (the same day) found what BeeZilla couldn't do yet: its talking face only bobbed,
and asked to remake it "so the smiling mouth visibly opens and closes", it answered "it is a GIF
already". So BeeZilla learnt to make a mouth talk, to remake a GIF it made from its still, and to
make icon-sized GIFs on a see-through background (`docs/beezilla/ANIMATE.md`).

## 2 December: the eyes a little closer together

Owner, 2026-12-02: "the eyes that go up and down, they are too far apart. They should be slightly
closer together. It should be a little bit of black gap on each side."

The four faces with two eyes (Neutral, Happy Eyes, Happy Smile, Nervous) were moved first: each
eye, with its glow, 42 px closer to the middle on the 2048 px head, 4 % of the screen's width on
each side (`scripts/zilla-face-eyes.py`; mouths stay where they are). Black beside the eyes went
from about 17 % of the screen's width to about 21 %, the space between them from 32 % to 24 %.
The other three faces have no eyes and their GIFs are unchanged. Then BeeZilla, on a local build
with a local model that can see (Qwen 27B), was given the head and the four moved faces and asked:

> "These four pictures are my BeeZilla faces and the other picture is my blank BeeZilla head.
> Please animate each face inside the blank head as its own looping GIF for my app icon: 128 by
> 128 pixels, with a see-through background for a dark header. The neutral face is idle, happy
> eyes is listening, happy smile is talking, and nervous is trouble. Make the motion fit each
> mood: blink, and open and close the happy smile mouth as if speaking. Please make all four
> GIFs."

Its happy-eyes GIF came back blinking every 1.2 seconds (12 frames), quicker than the
2-second loop the others have, so it was asked once more:

> "Please remake the happy eyes GIF inside the blank head so its soft blink comes about every two
> seconds, like the neutral one: 24 frames at 12 frames a second, still 128 by 128 pixels with a
> see-through background."

`idle.gif`, `talking.gif` and `trouble.gif` are from the first message, `listening.gif` from the
second. `scripts/test-bee-face.mjs` checks that the eyes keep their black on both sides.

## Where they show

The face at the top left of every page (`nav.js` puts idle there; `voice-stage.js` switches it by
what BeeZilla is doing), and BeeZilla itself everywhere else it appears (`agents.js`): in the
agents strip and BeeZilla's panel the same face in the same mood while you talk to BeeZilla (idle
while you talk to another agent), on the phone's tab, and standing still (its first frame) in
lists of conversations and Memory's "Works here". Someone who asks for less motion sees every
face still.

## One set of faces for every Zilla

The faces are the owner's 25 see-through expressions (2048 px each), shown 1024 px wide at x 512,
y 704 on the 2048 px blank head. Every Zilla head is meant to share BeeZilla's black screen, so
the same faces fit all of them: a rounded rectangle 1040 × 778 px, x 503–1542, y 818–1595
(centre 1023, 1207), corners about 300 px round, on a 2048 px canvas.

To make them again: put the head and faces on the Idea Board and say the messages above.
