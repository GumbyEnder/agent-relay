# On the beat: BeeZilla counts out loud in exact time

Say "guide me through box breathing" and BeeZilla does it by voice: *in, two, three, four, hold, two, three,
four, out, two, three, four, hold, two, three, four*, every count on its second, round after round, until
you say stop. Nothing is written but one line without a number. With Live voice on you can talk the whole
time ([LIVE-VOICE.md](LIVE-VOICE.md)).

## The test it has to pass

Decided 2026-12-26: perfect box breathing, by voice, at least four rounds. After one spoken sentence and no
press of anything:

1. Every word is there, in order, for four rounds and more.
2. Every word is heard within 20 ms of its second, the last as well as the first. People notice about 25.
3. There is no gap, not between the parts and not between the rounds.
4. No count is written.
5. Breathing into the microphone, a cough, "mm-hm" and counting along change nothing.
6. "Slower" and "make it five" are done on the beat; a question is answered and the count comes back on
   its old beat; "stop" is silence, however it is said, also by somebody who is counting along.
7. A page that hangs, a tab in the background and a lost connection change nothing.
8. Somebody who says that they are not well is answered. No count starts for them, and one that is on stops.

`scripts/probe-box-breathing.mjs` runs exactly this against the built server in a real browser, records what
the page plays, and measures the recording. `scripts/test-on-the-beat.ts` holds the rules.

Measured on 2026-12-26, five rounds and on, on GitHub's computers, with made-up words whose moment is known exactly: 82
counts, the worst a millisecond or less from its second in every run, no drift, about a second from the end of the sentence
to the first sound. (Real words add what nobody can know to the millisecond: when they are heard. See below.)

**BeeZilla's real voice** (`gpt-audio-mini`, "alloy"), asked on beezilla.net the same day: 17 of 17 phrases came out as
separate words that can be cut, seven and eight counts too, each whole phrase within about two seconds. Laid out as
four rounds, all 64 counts were understood by BeeZilla's own transcriber, and the worst was 13 ms off, judged by a second
way of finding where a word is heard. It taught three things that a made-up voice can't:

- Told to stay silent between the words, it says "silence". So it is told to pause.
- The *t* of its "two" is as loud as the vowel and lasts an eighth of a second. So a vowel starts where the voice does,
  not where the sound does (`vowelStart`).
- The *f* of its "four" is a tenth of a second long and hardly heard. In the drawings that the rule was made from it shows
  for half of that. So the soft parts of a word count for less, the softer the less (`counts`); counted in full, "four"
  came 40 ms late.

**On beezilla.net**, live, the same day, two takes in one go each (a spoken sentence, five rounds with breathing in between, a
question, "stop"): 80 counts of 80 understood both times, the worst 16.5 ms off, no drift, the question answered and the count back
on its old beat. Two things were slower than here, because the real voice and the real transcriber take their time:

- The first sound came after 2.0 seconds, but after 4.8 right after a restart of the server. Now the words survive one (`voiceShelf.ts`).
- "Stop" took 1.8 seconds. The transcriber alone needs 0.8 to 2.7 for that one word, by chance. Now it is asked while the word
  is still being said (`guess` in `live-voice.js`), and at its pause twice at once (`transcribeFirst` in `asr.ts`). Tried on the live
  site with the page's half of that, three voices and six stops: silent after 1.1 to 1.4 seconds, once after 1.7.

## Why the voice model doesn't do it

None can be trusted with time. On [Game-Time](https://arxiv.org/html/2509.26388v1) (2025) spoken models
fail at tempo and timed answers that people find easy, and no published run of any of them holds 64 counts
on the second. Ours, `gpt-audio-mini`, also stops after 400 tokens. So the voice says the words, and a
clock says when. Every spoken turn is told so (`NEVER_COUNT_YOURSELF`): it offers to lead, it never counts.

## How it works

| Step | Where |
|---|---|
| Is this asking to be paced? Which pattern, how many counts, how fast, how long | `src/lib/buzzy/onBeat.ts` (`beatAsk`), before any AI is asked |
| BeeZilla's voice says each part once, as one phrase; bad takes are said again; good ones are kept | `src/lib/buzzy/beatVoice.ts` |
| The phrase is cut into words, evened in loudness, and each word's moment is found | `src/lib/buzzy/beatCut.ts` |
| The page gets the words in one `beat` event of the turn's stream and hands them to the sound card more than a minute ahead | `public/buzzy/on-the-beat.js` |
| What is said meanwhile: a breath, a control word, or something to answer | `command` there, and `counting` in `public/buzzy/live-voice.js` |

**A word is heard later than it starts.** "Four" opens with a long *f*; put its first sample on the beat and it
sounds late. The rule is Marcus's (1981): 0.65 of the way from the first sound to the vowel, plus a quarter
of the rest. On the nine digits that Morton, Marcus and Frankish had people line up by ear
([1976, figure 1](https://johnmorton.co.uk/wp-content/uploads/2014/11/1976-p-centres.pdf)) it is right to about
10 ms, where the start of the sound and the start of the vowel miss by up to 80. Where a vowel starts is found in two ways;
when they put the word more than 25 ms apart, the voice is asked to say it again (one word in some hundreds, `clear`). People notice about 25 ms at
one beat a second ([Friberg and Sundberg, 1995](https://www.diva-portal.org/smash/get/diva2%3A1246561/FULLTEXT01.pdf)).

**The sound card owns the time.** Each word gets its exact moment, `start + n beats`, never "a second after the
last one", so nothing adds up. Timers on the page only top up the next minute; they can be late by a lot
and nobody hears it. A change takes back the words that have not begun and lays them out anew from a beat of
the old grid.

**The beat never waits.** While BeeZilla answers a question the count is silent but goes on, and is back at the
start of the next part. It makes room for somebody who really talks, a second or so of voice in one go; a breath is no
voice, because it does not repeat itself 75 to 400 times a second the way a voice does. A long sound with no voice in it
isn't even sent to the transcriber.

**"Stop" can't wait for its pause.** Everything else that is said is written down once a pause shows that it is over. While it
counts, a word is asked about when 0.2 and 0.32 seconds of it are said, again as it ends, and then as ever at its pause. The first
answer that is a plain "stop" ends the count, when what came after the piece that was asked about can only be the end of the
same word: a third of a second at most, and no voice that begins again, because the word has one vowel (BeeZilla's own next
count, given back by the speakers, is not taken for one). "Stop saying hold" is another sentence. (Tried with 60 short words in five voices, as if every answer said "stop": alone, 98 of 100 early answers would
have counted; run together in pairs, 7 of 253 about the first word only, all in one very hasty voice.) A sound without any voice
in it, a whisper or a sharp breath, needs two such answers. Nothing but "stop" is believed that early. The transcriber knows the
word from its first quarter of a second, in four voices of four, and never heard it in 28 such pieces of the counts themselves. No
such question is asked for a long breath, for counting along or over a reply, and at most 150 for one count, about a cent. When
the whole of what they said comes in later and is no more than that "stop", it is no message.

**The microphone hears the count too**, when the browser's echo canceller misses some of it. The page knows to the
millisecond when it says a word, so a voice heard only then turns nothing down. What was only counted along is let go
of at once instead of waiting for a pause, so "stop" is heard in the middle of it.

## What people can say

- **Patterns:** box (also square, tactical, combat), 4-7-8, triangle, even or coherent breathing, their own
  ("in for four, hold for two, out for six"), and plain counting up or down to sixty.
- **How long:** a number of rounds or minutes; with none it goes on until they stop it, ten minutes at most.
- **While it counts:** stop, slower, faster, last round, two more, stop in two minutes, keep going, make it five, said
  or written, in whatever words (`command` looks for the word that matters and for anything around it that changes what
  it means: "don't stop", "when does it stop?", "stop saying hold"). Anything else is an ordinary turn, told that it is
  in the middle of a session. "I'm dizzy" or "I can't breathe" stops the count, and BeeZilla answers.
- **After it:** "again", "start again but slower". And "yes" to BeeZilla's own offer, also "yes, but make it five".
- **Together with something else:** "tell me what it does, then guide me through it" is answered first, by the AI, and
  the count starts the moment that answer ends (`beatAfter`).

An order has its verb right before the name ("guide me through", "can you do", "let's try"), or it is the name and everyday
words (`ordered`). "Rename this board to box breathing please" is a job, and "invoice 478" is an invoice. No list knows every way
to ask, so when it is named in any other words, the AI that answers decides, spoken or written: for an order it says "Let's do
box breathing together." and that sentence starts it (`BEAT_MAYBE`, `beatPromised`). Better a second later than a count over
somebody's work.

"What is box breathing?", "write a box breathing script", "I'll do some box breathing later", "why do kids count to ten?" and
"count to ten in French" are ordinary turns.

## Who is not counted for

Holding the breath is not for everybody, so this comes before everything else a sentence asks for:

- Somebody dizzy or faint, with pain in the chest or without air is answered, never counted for (`UNWELL` in `onBeat.ts`),
  and the same words end a count that is on (`UNWELL` in `on-the-beat.js`).
- Somebody who may not want to go on living ("I don't want to live", "I can't go on") gets a warm answer and a person to call
  (988 in Canada and the United States), and nothing else (`DESPAIR`).
- Somebody frightened gets a kind word first (`SCARED`), and then it starts.
- No list holds every way of being unwell, and none tells "my lips are blue" from "my coffee is cold". So it starts at once only
  when all they say about themselves is one of the plain things ("I'm so stressed", "I can't sleep", "I had a long day":
  `PLAIN_REMARK`). With anything else in it, now or in their last two messages, one short question goes to the small AI first
  (`beatCare.ts`: is it fine for them to hold their breath?), also when they say yes to an offer. From "I'm dizzy" or "I'm
  pregnant" on, everything they have said since goes along with it. The count starts on its FINE, about half a second later.
- While it counts, everything they say is asked about, and BETTERNOT ends the count.
- When the small AI takes more than a second, the AI that answers is asked as well. Without any answer nothing starts (somebody
  frightened is the exception) and BeeZilla offers it instead; a yes to that starts it, but never for somebody who has said
  what everybody knows to speak against it ("I'm dizzy", "I have asthma", "I'm driving", "my lips are blue": `speaksAgainst`). A count that is
  on ends at a strange remark, not at a question. In Lockdown nobody else is asked, so it is the same there.
- The AI that answers in the middle of a count can end it as well, with its words "Let's stop here." (`beatEnds`).
- Where minutes matter (pain in the chest, no air, a drooping face, an overdose) every note to the AI has it say first to call
  the emergency number (`EMERGENCY`). Tried with the voice model on 26 December 2026: it does.

## Good to know

- Works without Live voice too: asked in dictation or in writing, it speaks. The Talk button is Stop for as long as it
  counts, a written "stop" does the same, and a screen reader says so. (In dictation the microphone waits while BeeZilla
  speaks, as always, so there "stop" can't be said. Who wants to say it uses Live voice.)
- A phone's screen stays on while it counts. If a call or a lock stops the sound for more than a second, that round
  starts again from its top.
- Good takes are kept, in the server's memory and in the table `buzzy_voice_takes` (`voiceShelf.ts`), so a restart costs nobody
  anything. Only the very first person to ask for a pattern in a voice waits for it behind the opening line (four or five calls to
  the voice, less than a cent). A row is a recording as the voice said it, 250 KB, and nothing of a person: it is checked and cut anew each time it is
  loaded, by the rules of the day. A take that is only good enough, with a drawn-out word or a line that breaks off, is used once
  and not kept. To have the words said again, delete their rows and restart the server.
- **Another voice model** (`BZ_VOICE_MODEL`) has to be tried on this first: its habits decide how clean the words are.
  Ask it for the parts as `beatVoice.ts` does and run the probe with `--takes <folder>`.
- English only so far: the words of the patterns are in `onBeat.ts`.
- The one line in the conversation says what every careful guide says about holding the breath: if you get dizzy, stop
  and breathe normally.
- *In, two, three, four* puts the word for the breath on the first beat, so every part is exactly its counts long. Guides
  do it this way or say the word first and then count from one; this way nothing has to be squeezed between two beats.

## Not proven here

How a real room sounds with a loudspeaker counting into the microphone, a phone, and a Bluetooth headset show only on the
live site.
