# The double-talk walk (issue 299)

Issue 299 asks one question: **during double-talk, how many dB down is the owner's own voice
while the reply is still playing, and does it survive at all?** Every earlier answer was an
impression taken from a flat `lastTurn.ring`. This is the walk that produces a number, and the
script that computes it.

**No measurement has been taken with this tool.** Nothing in this document is a result. The
fixtures in `scripts/test-aec-doubletalk.ts` are synthetic: they prove the arithmetic, not the
canceller.

## What is being measured

`talk.html` keeps the last 3.5 s of microphone audio in a ring and, at the instant a recorder
starts, snapshots it as 15 bins of 250 ms (`lastTurn.ring`, plus `lastTurn.ringZero` = the
exact-zero fraction and `lastTurn.ringPeak` = the max |sample| of each bin). The take happens
*after* the reply was cut, so the newest bins are the owner talking with nothing playing, and
the bins before the cut are the same utterance under the reply:

- **head RMS** — the last 1 s of bins before the cut (4 x 250 ms, the ticket's "pre-gate 1 s");
- **post-cut RMS** — the bins after the cut that carry audio: the same voice, reply stopped;
- **ratio** — `20*log10(headRms / postCutRms)`. Negative means the canceller took something.
- **peak ratio** — the same comparison on the per-bin peaks (`lastTurn.ringPeak`):
  `20*log10(headPeak / postCutPeak)`. Descriptive: it separates "ducked but present" from "a
  few loud samples inside a mostly-dead bin", which RMS alone cannot. The ticket's -20 dB
  boundary is computed on the RMS ratio; the peak never moves the verdict.

Both are computed as energy RMS over their bins, and the reference is the same utterance on
purpose: a level from another sentence compares two different voices.

## Before you start

- Chrome, on the machine whose microphone the issue's walks used. This number is a property of
  the OS canceller plus Chrome, not of the page.
- Open `/buzzy/talk.html?voiceprobe=1`. The probe is the second, unprocessed capture added in
  `b123b80`; without `?voiceprobe=1` it does not run and `lastTurn.probe` is null. The AEC ratio
  still computes, but you lose the corroboration and the `ecApplied` guard.
- Press **Listen**, then in the console check `window.BeeZillaVoice.state().probe`: `on: true`,
  `err: null`, and after a second `ring.frames` climbing with `peak` above 0.0015. A probe that
  never hears anything is a dead stream, not a quiet room.

## The three steps

### 1. Ask for a reply long enough to talk over

Say: **"Give me three things to check before I sign a contractor's quote."** You need about six
seconds of speech, because the reply has to still be playing when you start.

### 2. Talk over the reply — and keep talking after it stops

Wait until the reply is audibly playing (about 1.5 s in, so the canceller has settled). Then say,
in one breath:

> **"Hold on. Stop. That's not what I asked."**

Three conditions, all of them load-bearing:

- **The reply is still playing when you start.** The mic pill says *Interrupt* and
  `state().speaking` is true. If the reply had already finished, the "head" bins and the
  "reference" bins are both your voice at full level and the ratio comes out near 0 dB — a walk
  that proves nothing while looking like a result.
- **Do not pause where the reply ends.** The head is the phrase that interrupted; a pause makes
  the head and the reference two different utterances.
- **Keep talking for about two seconds after the page stops the reply.** Say something plain —
  "I said I want the deposit split into two payments." Those are the post-cut bins, and without
  them there is no denominator.

### 3. Paste the snapshot back

The moment the turn commits (the bubble appears, or your words land in the transcript) and
*before* you say anything else, run this in the same tab's console:

```js
copy(JSON.stringify(window.BeeZillaVoice.state()))
```

Paste it into `voiceprobe.json`. Immediately matters: `lastTurn` belongs to one turn and is
replaced by the next one, and `probeLast` is cleared at every take.

## From snapshot to number

```sh
# 1. look at the ring — nothing is measured in this mode
node scripts/aec-doubletalk.mjs voiceprobe.json --ring

# 2. pick N: the first bin recorded after you stopped hearing the reply
node scripts/aec-doubletalk.mjs voiceprobe.json --cut N
```

The `--ring` table prints, per bin: RMS, peak (when the snapshot carries `ringPeak`), dBFS,
exact-zero fraction, the ring's own low edge
(`min(PRE_ROLL_EDGE, max(PRE_ROLL_FLOOR, p20 x 3))`, `preRollTake`'s formula recomputed from
250 ms bins), and a `[floor]` mark. Read it like this:

- **every bin at or under 0.0001 RMS, exact-zero 100 %** → the ring was deaf. The script refuses
  with `ring deaf during playback, measurement invalid` and exits 2. Fix the ring, walk again.
  A number from a deaf ring is never attenuation.
- **a run of quiet bins, then a jump** → the jump is the cut. `N` is the first bin *after* the
  jump. If the jump is not visible, the walk does not have a number: say so rather than pick.
- **`--auto-cut`** guesses the cut from the largest upward step. It is honest only for a
  floor-only head; a head that survives at 6 dB is by definition within 6 dB of the reference,
  so level cannot separate the head's onset from the cut. A guessed run prints
  `cut GUESSED — provisional` and lists the runner-up bins. **Never report a provisional
  number as the measurement.**

Then the measurement prints: per-bin table with states (`pre-head` / `double-talk` /
`post-cut`), head RMS, post-cut RMS, the loudest post-cut bin (a best-case reference), the
ratio, the peak ratio (when the snapshot carries `ringPeak`; otherwise a line saying it is
missing), the verdict, and the route the number implies.

## What the number decides — the ticket's rule

| ratio / shape | verdict | what follows |
| --- | --- | --- |
| `>= -20 dB` | `head present` | **no work needed.** The head survives double-talk inside 20 dB; the remaining loss is the `polishSamples` edge scan, which is cheap to fix. |
| head bins at the exact-zero floor | `floor only during double-talk` | **architectural**: a second capture stream with `echoCancellation:false` for the barge detector, plus far-end-aware transcription. Not a threshold ticket. |
| anything else (nonzero, under -20 dB) | `partial` | the same architectural route, with the number recorded so the size of the problem is known. |

## What invalidates a walk

The script refuses (exit 2, no number) for a deaf ring and for a missing post-cut reference
(every bin after the cut at the floor — silence is not a denominator). It exits 1 and prints the
ring when no cut is named. It warns, without refusing, when:

- `probe.ecApplied` is true — Chrome ignored `echoCancellation:false`, so the second stream was
  processed and proves nothing about the unprocessed voice;
- `probe.verdict` is `both-floor` — a second, unprocessed capture heard nothing either: late
  onset or a dead capture path, not the canceller; read the AEC ratio as an upper bound;
- `probe.verdict` is `shared-capture` — Chrome handed both streams one processed capture, so the
  probe cannot separate the head from its own echo.

## What this number does not prove

- **Intelligibility.** It measures level. A head at -12 dB may still be mush.
- **Anything about another machine.** One snapshot is one device, one browser, one utterance.
  Record the `device` line the script prints (constraint echo + `deviceId` hash); the ticket asks
  for it because the number is not the page's.
- **That the first consonant was audible.** A 250 ms bin can hold silence plus one syllable; the
  ratio is a bin average, not an onset measurement.
- **Peak from an old snapshot.** The ticket asks for head RMS *and peak* per bin. The page now
  records the per-bin peak (`lastTurn.ringPeak`, beside `ring`/`ringZero`) and the script prints
  `20*log10(headPeak/postCutPeak)` when the snapshot carries it; a snapshot pasted from a build
  without the field prints a line saying so — the script will not invent one from the RMS bins.
  The ring-wide `probe.peak` is a different number (the whole unprocessed ring, one value) and
  is not a substitute.

## Not in scope

No `PRE_ROLL_EDGE`, `PRE_ROLL_FLOOR` or `PRE_ROLL_HEAD_GAIN_MAX` change. Two walks were each
answered with a threshold change and neither fixed the head: the head is zeroed, and gain on a
zeroed buffer is the wrong instrument. Nothing in `scripts/aec-doubletalk.mjs` is imported by the
product; it reads a snapshot and prints arithmetic.
