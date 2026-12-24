---
name: beezilla-voice-qc
description: Gate the spoken lane — one voice, Listen survives a reload.
version: 1.0.0
author: GumbyEnder
license: MIT
metadata:
  hermes:
    tags: [beezilla, voice, audio, listen, regression, qc]
    category: project-specific
---

# beezilla-voice-qc

**Trigger:** any change to `public/buzzy/talk.html`, `public/buzzy/nav.js`'s mic
pill, `src/lib/buzzy/voice.ts`, or anything that touches microphone state, before
it is called done. Two questions, two commands: does the page still speak with
one voice, and does Listen still come back armed after a reload?

## Why this exists

The spoken lane has exactly one rule, and it is a product rule rather than a bug
class: **the audio model speaks; the browser's speech engine is never a
substitute.** `speechSynthesis` was the original fallback. It sounds like a
different product, it fires on machines with no audio key, and it is invisible
in a screenshot — the page looks identical either way. Silence is honest; a
different voice is not. A voice regression therefore has no visual symptom, so
it needs a grep and a probe instead of an eye.

The second rule is that **Listen is a mode, not a page state**. The intent is
persisted (`localStorage.bz_listen_mode`), so a hard reload must come back
*armed* — the mic pill beside the settings gear reads "Mic paused" with no Stop
button (nothing is listening yet), Talk's own mic is `aria-pressed="false"`, and
the first gesture anywhere starts it without a second press. Dropping the
persistence, or auto-starting the microphone on load (browsers refuse, and the
failure is a silent no-mic), both look like "it works" on the machine where the
permission was already granted.

## The gate — two commands, paste both outputs

```bash
# 1. the listen-state machine, signed in, against a shipped page
node scripts/probe-listen-resume.mjs https://beezilla.net
# → {"afterReload":{...},"afterGesture":{...},"pageErrors":[]}
# → VERDICT: PASS

# 2. one voice — the audio model's, never the browser's
grep -rln speechSynthesis public/ src/ scripts/
# → no output (exit 1). Any file listed is a voice regression.
```

`probe-listen-resume.mjs` exits 0 on PASS, 1 on FAIL, and prints the JSON it
judged plus every page error. Signed out, Talk redirects to `/buzzy/landing`, so
the probe stubs `/api/auth/get-session` on the **context** before the first
navigation and answers `{}` for read-only `GET /api/buzzy/**`. It signs a fake
session in because the assertion is about the mic state machine in the shipped
`talk.html`/`nav.js`, not about account data. Nothing is written. `origin`
defaults to `https://beezilla.net`; pass `http://127.0.0.1:3000` against a local
`npm run build && node .output/server/index.mjs`.

## What PASS actually asserts

Before the gesture, after the reload:

| field | expected |
|---|---|
| `pillShown` | `true` |
| `pillLabel` | `"Mic paused"` |
| `stopVisible` | `false` |
| `pageMicPressed` | `"false"` |
| `state.mic` (`window.BeeZillaVoice.state()`) | `false` |

After one click at (5,5) — one gesture, no second press:

| field | expected |
|---|---|
| `state.mic` | `true` |
| `pillLabel` | `"Listening"` |
| `stopVisible` | `true` |
| `pageMicPressed` | `"true"` |

`pageErrors` must be empty. A page error during boot means the state machine
never ran and every other field is meaningless.

Related preference: `bz_voice_replies` decides whether replies are spoken at
all; `document.title` reads "🎙 BeeZilla — Listening" while listening. Neither is
asserted by the probe — read them if the turn is about them, do not pin them.

## The other voice gate — the wire

`scripts/voice-lane-smoke.cjs` exercises `voiceCompletion()` directly and prints
`firstTextMs`, `firstAudioMs`, `audioChunks`, `audioBytes`, `resultTtfa`. It
needs `BZ_CHAT_KEY` in the env and is not part of any page. Use it when a change
touches `src/lib/buzzy/voice.ts`; it proves the SSE parse and the audio bytes,
where the page probe proves only the state machine.

Wire shape, for reading the output: `POST /chat/completions` with
`modalities:["text","audio"]`, `audio:{voice,format}`, `stream:true` →
`choices[0].delta.content` (text), `delta.audio.data` (base64 PCM16 24 kHz mono),
`delta.audio.transcript`. Defaults: `BZ_VOICE_MODEL` from
`src/lib/buzzy/voiceModel.ts`,
`BZ_VOICE_NAME=alloy`, `BZ_VOICE_FORMAT=pcm16`. Audio output **requires**
`stream:true` on this provider — a non-streaming call returns 400 "Audio output
requires stream: true", which reads like an auth failure and is not.

## Baselines

Read them, do not pin them. Last measured on the production voice lane
(`GET /api/buzzy/voice-metrics?days=N`, `x-bz-ops-key`): first audio 0.8–2.0 s,
a full turn 1.9–4.0 s, p50/p95 in the summary block. That endpoint returns
timings and paired client/server rows only — never message text, and never
widen it to message text to "debug" a latency question.

## Traps

- **`createRequire` with an absolute path bakes one machine into the probe.**
  The probe shipped as
  `createRequire("/home/gumbyender/agents/agent-relay/node_modules/")`, which
  throws `MODULE_NOT_FOUND` everywhere except the owner's own checkout, and pulls
  Playwright from a *different* tree when it resolves at all. It must be
  `createRequire(import.meta.url)`, so `playwright` resolves from this repo's own
  (dev) dependency. Any probe with a `/home/` path in it is a bug: `grep -rn
  'createRequire("/' scripts/` must be empty.
- **A resolved path is not a resolved dependency.** If Playwright is not
  installed in the worktree, `createRequire(import.meta.url)` fails the same way.
  `npm ci` (or a worktree that shares the parent's `node_modules`) first.
- **Never fall back to `speechSynthesis` to "fix" silence.** Silence means the
  audio key or the audio model failed; fall back to text on screen, not to a
  different voice. The grep above exists to stop exactly this repair.
- **Do not assert the mic auto-starts on load.** Browsers refuse a microphone
  without a gesture, so an "it starts by itself" expectation produces a green
  probe on a permission-granted profile and a dead mic for a real visitor.
- **The probe drives the page, not the API.** A green probe means the shipped
  `talk.html` booted; it does not prove a turn round-trips. For that, speak once
  in the real UI and read the turn in `/api/buzzy/voice-metrics`.
