# BeeZilla's animated icon — made by BeeZilla itself

Owner, 2026-12-01: "we need to have it so that we can build the Zilla icon with all of its
animation in Zilla itself. If we can't do that, it's going."

These seven GIFs are BeeZilla's own work, byte for byte: a ChatGPT helper (OpenAI
gpt-6.1-terra) used BeeZilla the way a person would — the owner's blank head
(`BeeZilla-Blank-Circle-Safe.png`) and seven of the owner's faces on its Idea Board — and asked,
in one message:

> "These seven pictures are my BeeZilla faces and the other picture is my blank BeeZilla head.
> Please animate each face inside the blank head as its own looping GIF for my app icon: 128 by
> 128 pixels, with a see-through background for a dark header. The neutral face is idle, happy
> eyes is listening, thinking is thinking, loading is working, happy smile is talking, lightbulb
> is done, and nervous is trouble. Make the motion fit each mood: blink, turn the loading
> spinner, glow the bulb, and open and close the happy smile mouth as if speaking. Please make
> all seven GIFs."

BeeZilla answered with the seven GIFs below (each `anim-…-in-BeeZilla-Blank-Circle-Safe.gif` in
its Library; the files here have the same SHA-256 as the Library's). Nothing was drawn or edited
by hand.

| File | Mood | Face | What BeeZilla said it does |
|---|---|---|---|
| `idle.gif` | idle | 01 Neutral | The eyes blink once while the face bobs gently. |
| `listening.gif` | listening (and happy) | 02 Happy Eyes | The happy eyes blink softly to show the bot is listening. |
| `thinking.gif` | thinking | 11 Thinking | The three dots pulse in a wave, like a loading indicator. |
| `working.gif` | working | 14 Loading | The dots spin around in a circle to show it's working. |
| `talking.gif` | talking | 15 Happy Smile | The eyes blink while the smile opens and closes as if talking. |
| `done.gif` | done | 21 Lightbulb | The bulb pulses with a soft glow while its rays flicker to show the task is done. |
| `trouble.gif` | trouble | 13 Nervous | The eyes blink while the wavy mouth opens and closes like it's talking. |

The first run (the same day) found what BeeZilla couldn't do yet: its talking face only bobbed,
and asked to remake it "so the smiling mouth visibly opens and closes", it answered "it is a GIF
already". So BeeZilla learnt to make a mouth talk, to remake a GIF it made from its still, and to
make icon-sized GIFs on a see-through background (`docs/beezilla/ANIMATE.md`).

Where they show: the face at the top left of every page (`nav.js` puts idle there;
`voice-stage.js` switches it by what BeeZilla is doing). Someone who asks for less motion sees
each face still (its first frame).

To make them again: put the head and faces on the Idea Board and say the message above.
