# Two ways to talk: dictation and Live voice

BeeZilla has both, built from the speech models it already used (decided 2026-12-23).

| | Dictation (**Talk to BeeZilla**) | Live voice (**Live**, the wave button) |
|---|---|---|
| Your words | collect in the box | become a message when you pause |
| Sending | you press Send | nothing to press |
| While BeeZilla talks | the microphone waits | the microphone stays open: talk over it |
| Buttons | Pause / Continue | Mute / Unmute on the Talk button; the wave button ends it |
| Since | 2026-11-19 | 2026-12-23 |

Only one runs at a time. Starting Live leaves dictated words in the box; what you type while
Live runs stays there too.

## What Live does

- **You pause:** 0.6 s after a finished sentence, 0.9 s normally, 1.7 s after "and", "um" or a
  comma. The words are transcribed from 0.3 s, so most of the wait overlaps. A clip under eight seconds is
  asked about twice at once and the first answer counts, because now and then one takes a second longer.
- **You talk over it:** after 0.16 s of voice the reply is turned down, after 0.5 s it is held.
  Then your words decide: "mm-hm" or a cough, and it carries on where it was; "stop", and it
  stops without answering; anything else, and the reply ends and yours is the next turn.
- **It knows where you cut it off.** The next turn carries the part of the reply you heard, and
  the conversation keeps only what was said.
- **"Make this bigger":** "this" is what you were pointing at as you began to speak, as in dictation.
- **You carry on before it answers:** that answer is dropped. Work already started (a document,
  a picture) goes on, and your words are the next message.
- **It hears itself** (no echo cancelling): three or more words that match what it is saying are
  not an interruption, and the bar goes up for the rest of the session. So is a word or two of it that
  dies away as soon as it is turned down.
- **A noise that never stops** (a fan, a road): after five seconds without a pause it is transcribed
  once. No words in it, and it is learned; each time that happens again the next look waits twice as long.
  A cough, a door or a quick "stop" the transcriber missed (under 0.7 s) is not learned, so saying it again
  doesn't have to be louder.
- **You press Mute right after a sentence:** the sentence still goes.
- **It counts for you** (box breathing, "count to twenty"): exactly on the second, and nothing you do holds it up.
  Breathing isn't taken for talking, "slower" and "stop" work, and a question is answered over the beat
  ([ON-THE-BEAT.md](ON-THE-BEAT.md)).
- **One tab listens at a time.** Starting either voice in a tab ends it in the others, or two BeeZillas
  would answer each other.
- **A phone is locked, a call comes in:** the sound and the microphone stop with it and go on when the
  screen is back. A microphone that stays silent for eight seconds with the page on screen, or that was
  away for five minutes, ends Live and says so.
- Two minutes without words: it says it is still listening. Five: it ends. Quiet costs nothing; only
  sound is transcribed.

## Is it full duplex?

Both can talk at the same time and it hears you while it speaks. Underneath it is three steps
(our transcriber, BeeZilla's own turn, the spoken reply), not one model that listens and speaks
at once, like OpenAI's GPT-Live or Google's Gemini Live Duplex. Those two are what the research
calls full duplex; an open microphone over steps like ours it calls "pseudo-full-duplex"
([survey, 2025](https://arxiv.org/html/2509.14515v1)). So the button says **Live**.

We chose the steps because they run on the key we have, and because BeeZilla's memory, Idea
Board, checks and approvals stay in every turn.

**To put a native model in,** checked 2026-12-23 from their docs, not with a key:

- OpenRouter offers `openai/gpt-live-1.2` and `google/gemini-live-duplex-1` over
  `wss://openrouter.ai/api/alpha/realtime`. It is an alpha, needs a key with realtime access,
  and takes no browser keys, so our server has to relay the sound. `GET
  /api/alpha/realtime/models` with a key lists what that key can use, free
  ([docs](https://openrouter.ai/docs/guides/overview/multimodal/realtime.md)).
- The Nous address, `BZ_CHAT_BASE_URL`'s default, documents no realtime route.
- ElevenLabs (`BZ_ELEVEN_KEY`, music today) sells a realtime model and a "Speech Engine" that
  would call our server for the words, if that key's plan and scopes allow it.
- A native model does its own turn-taking, so it takes the place of `live-voice.js` `create`; the
  button, the microphone and the `hush` route stay.

## What either voice cannot do yet

A spoken turn (both ways, whenever replies are read aloud) is answered by the audio model, which
has **no tools** (`toolTurnNeeded` in `server.ts`). Pictures, music, videos, 3D and web lookups
work, because the server does those before the reply; documents, diagrams, sums and browser jobs
work, because they move to the text model and are read out. What is left out: asking another
Zilla agent or making one, scheduling a repeating job, and searching earlier work. Typed
with voice off, the tools for all of these are offered.

## In Lockdown

The audio model never writes the answer: the AI that answers typed turns does, and the finished
answer is read aloud, so the first word comes later than outside Lockdown. With an own AI key saved,
hearing and reading aloud run on that key's account when the provider takes the same requests as ours
(`voiceOnOwnKey` in `voiceAccount.ts`; OpenRouter only, on its models named by `BZ_ASR_MODEL` and
`BZ_VOICE_MODEL`). With any other key voice is off: both buttons say why before the microphone opens,
and the server refuses a clip with `lockdown_voice` before it goes anywhere. The account is asked for
its mode before every request, so Lockdown switched on during a conversation counts from the next one.

A BeeZilla without an AI account of its own (the app on a computer before one is connected) follows the
same rule in every mode: voice runs on the key the person saved, or is off and says so.

## Dates to know

`openai/gpt-audio-mini`, the voice of both modes, **stops on 2027-01-20**, and so does
`openai/gpt-audio`. OpenAI names `gpt-audio-1.5` as the replacement
([deprecations](https://developers.openai.com/api/docs/deprecations.md)) and OpenRouter shows "Retiring
January 20, 2027. Requests stop after this date"
([model page](https://openrouter.ai/openai/gpt-audio-mini)). Read 2026-12-24.

`src/lib/buzzy/voiceModel.ts` names the voice model, and nothing else does; `BZ_VOICE_MODEL` picks
another. What happens on the day, without anyone doing anything:

- The provider refuses the old model. The one its maker names is asked in the same turn, on the same
  account (the person's own in Lockdown), and is asked first from then on, until a restart.
- That one isn't there either: the AI that answers typed turns answers, in writing, and the page says
  why. Hearing goes on (it is another model), so both modes can still be talked to. Every ten minutes
  the voice is tried again.
- A busy or broken voice is not a missing one: that answer is written, and read aloud if the voice
  works by then.

**Why the default is still the old one:** the replacement takes the same request by OpenAI's documents
(chat completions, streamed, with `alloy`), but on 2026-12-24 neither OpenRouter's audio
list nor what could be read of the Nous one showed it, and its sound costs about three times as much at
OpenAI's list price ($64 against $20 a million tokens). So first look for it at the address in
`BZ_CHAT_BASE_URL`: `curl -s "$BZ_CHAT_BASE_URL/models" | grep -o '"openai/gpt-audio[^"]*"'`. If it is
there, set `BZ_VOICE_MODEL=openai/gpt-audio-1.5` and restart; `npx tsx scripts/voice-lane-smoke.cjs` says one
sentence with it (a real, paid call). If it is not, the voice needs another provider or another model
before the day.

`scripts/test-sweep-voice-model-day.ts --today=$(date +%F)` fails from 2027-01-06 on while the default is
a model about to stop.

`google/gemini-3.1-flash-lite`, which hears (`BZ_ASR_MODEL`) and does small jobs elsewhere, is listed to
stop on 2027-05-07.

## Where it lives

| | |
|---|---|
| Turn-taking, no page or network in it | `public/buzzy/live-voice.js` `create` |
| Microphone | `openMic` there, `live-voice-worklet.js` |
| The page's side: sound, sending, buttons | `talk.html`, "Live voice: both can talk at once" |
| How to speak, and stopping a reply mid-sentence | `src/lib/buzzy/liveVoice.ts`, `POST /api/buzzy/chat/hush` |
| Whose account hears and speaks | `src/lib/buzzy/voiceAccount.ts` |
| Which model speaks, and what when it is gone | `src/lib/buzzy/voiceModel.ts` |

Tests: `node scripts/test-live-voice.mjs` (the rules, on made-up sound) and `node
scripts/probe-live-voice.mjs` (both modes against the built server, and what goes wrong in a real
conversation; the page half needs Chrome).
`node scripts/probe-live-room.mjs` is the one about sound, run by hand (Chrome and `espeak-ng`): spoken
sentences in a room that hums, with the reply leaking into the microphone and nothing cancelling it,
then the same in Lockdown. On 2026-12-24 it passed with no leak and with 0.12 of the reply leaking: a
sentence went 0.9 s after its last word, the reply was silent within a second of somebody talking over it, no word was
lost at either end, and five short "stop"s of five stopped it. With a leak as loud as the person (0.3)
it still takes sentences, but can stop for its own voice.
All of them use stand-ins, so they do not show how well a real room's echo is cancelled or how long a
real reply takes. Before it goes live: one conversation on laptop speakers, one on a phone, and
one with a Bluetooth headset.
