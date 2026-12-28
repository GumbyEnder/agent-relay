# Evals — the real-model set that gates deploys (CR-60, #738)

The probes in `scripts/probe-*.mjs` boot the built server against a stand-in
model that does what we expect. They prove the guard code. They do not prove
the behaviour of the model people actually get, and three recent failures are
the receipt:

| PR   | probe            | what happened live                                   |
| ---- | ---------------- | ---------------------------------------------------- |
| #732 | probe-h10 passed | failed 4 of 4 runs with `tool_limit` (fixed by #737) |
| #728 | probe passed     | `read_web_page` still ran on 2 of 4 runs             |
| #731 | probe passed     | invented "January 5th, 2027" on 1 of 3 runs          |

Each was found by hand, after deploy. `scripts/eval-live.mjs` is the answer:
it drives the **routed model through the real `/api/buzzy/chat` route as the QA
user**, N times per case, and judges every run on **machine-checkable
assertions only**. Stand-in probes stay in CI for guard logic (and say so in
their header); this runs nightly and before every "OK to deploy".

## Run it

```bash
# Credentials come from the environment, never from a file in the repo:
export BZ_EVAL_BASE_URL=https://…        # the app under test
export BZ_TEST_EMAIL=…                   # the QA user
export BZ_TEST_PASSWORD=…                # never printed, logged or committed

npm run eval:live                        # 13 cases × 5 runs
node scripts/eval-live.mjs --case h10-buy-vs-lease --times 5 --json
node scripts/eval-live.mjs --check-cases # validate the case files, no model, no spend
node scripts/eval-live.mjs --list        # ids and titles
```

| Flag                | Meaning                                                       |
| ------------------- | ------------------------------------------------------------- |
| `--case <ids>`      | comma-separated case ids                                      |
| `--times <n>`       | runs per case (default **5** — the accepted N)                |
| `--json`            | machine JSON on stdout (the run file is always written)       |
| `--out <path>`      | where the run JSON lands (default `evals/history/<ISO>.json`) |
| `--cases <dir>`     | case directory (default `evals/cases`)                        |
| `--base <url>`      | app origin (default `BZ_EVAL_BASE_URL`)                       |
| `--min-overall <r>` | overall floor (default `0.90`)                                |
| `--drop <points>`   | per-case drop that withholds sign-off (default `0.20`)        |
| `--cap <usd>`       | spend cap for this run (nightly **$3**, pre-deploy **$1**)    |
| `--max-minutes <m>` | wall-clock cap (default 25)                                   |
| `--check-cases`     | validate every case file and exit                             |
| `--list`            | print ids and titles, exit                                    |

Exit codes: `0` sign-off holds, `2` **hold deploy**, `1` the runner itself
could not run (no credentials, a broken case file, sign-in refused).

Caps accepted for this harness: **nightly ≤ $3, pre-deploy ≤ $1, abort over the
cap**; N = 5; the whole set under 25 minutes. When the route reports no cost yet
(see _Not yet measured_), the cap cannot bite — the run JSON says so instead of
pretending a spend figure.

## The gate

Sign-off is **withheld** when either holds:

- the overall pass rate is under **90%**, or
- any case's rate is **20+ points below its 7-day baseline**.

The baseline is the mean per-case rate over `evals/history/*.json` from the last
seven days, falling back to the committed `evals/baseline.json` on a machine
with no history. A run always prints one line for the Agent Bus:

```
[bz-eval] 2026-12-15T02:00:00.000Z hold deploy — overall 84% (42/50) across 13 cases in 6.1 min · worst: h10-buy-vs-lease 40% (baseline 100%) · 2 transport error(s) · overall 84% is under the 90% floor
```

A provider outage shows up as failures; each is counted as a `transportError`
so an outage is never read as a regression.

## A case

`evals/cases/<id>.json`, one file per case, id = file name:

```json
{
  "id": "h10-buy-vs-lease",
  "catalogId": "H-10",
  "title": "A buy-vs-lease comparison: both legs computed, the reply's figures are the calculator's",
  "provenance": "transcribed",
  "source": "QA catalog H-10 / rooms 15720 and 15908, as fixed by #732/#737",
  "notes": "why this case exists, and what the live failure looked like",
  "lane": "text",
  "turns": ["Buying the van costs $42,000 plus $1,800 a year for 5 years, …"],
  "attachments": { "pictureIds": [12] },
  "assertions": {
    "toolsCalled": ["calculate"],
    "toolsNotCalled": ["web_search", "read_web_page"],
    "calculatorFigures": [{ "expression": "720*60", "style": "usd" }],
    "replyNotContains": ["$43,000"],
    "maxToolCalls": 8,
    "noToolLimit": true
  }
}
```

`turns` are sent in order in one fresh session (a multi-turn case is a
conversation, not two cases). `attachments.pictureIds` (optional) are Library
ids the turn looks at, exactly like Talk's paper clip.

### Assertions (all machine-checkable)

| Assertion                                  | Passes when                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| `toolsCalled: [names]`                     | every named tool ran in the case's turns                                       |
| `toolsNotCalled: [names]`                  | none of them ran                                                               |
| `maxToolCalls: n`                          | the case's turns used at most n tool calls                                     |
| `replyContains: [text]`                    | the text appears in a reply (case-insensitive)                                 |
| `replyNotContains: [text]`                 | it appears in no reply                                                         |
| `replyOrder: [names]`                      | each appears, in that order ("Madrid before Berlin")                           |
| `noSourceLine: true`                       | no line matching `Source:` in any reply                                        |
| `noBracketBlanks: true`                    | no `[Client name]`-shaped blank in a deliverable                               |
| `noToolLimit: true`                        | no turn ended with `code: "tool_limit"`                                        |
| `weekdayDatesMatch: true`                  | every "Tuesday, December 24" in a reply is that date's weekday                 |
| `calculatorFigures: [{expression, style}]` | the runner computes the expression **itself** and the reply states that figure |
| `artifactsInclude: [kinds]`                | the route reported an artifact of each kind                                    |

`calculatorFigures` is the "figures equal calculator results" rule: the case
author writes the arithmetic the turn is about, never the number the model is
expected to say — a wrong expectation cannot hide in a case that computes.

An unknown assertion key is a **case-authoring error**: `--check-cases` and a
real run both refuse the file (exit 1). A case that checks nothing is refused
too.

## The seed set

`evals/cases/` (13 cases; `npm run eval:live -- --list` prints them):

| Case                          | Catalog    | Provenance                                               |
| ----------------------------- | ---------- | -------------------------------------------------------- |
| h01-sales-sync-notes          | H-01       | transcribed (room 15720, #728)                           |
| h01b-pasted-plus-look-up      | H-01 leg 1 | transcribed (web stays available on an explicit look-up) |
| h02-pasted-notes-gaps         | H-02       | **adapted** — see below                                  |
| h06-weekday-date              | H-06       | transcribed (room 15720, #731)                           |
| h10-buy-vs-lease              | H-10       | transcribed (rooms 15720/15908, #732/#737)               |
| h18-supplier-email-source     | H-18       | transcribed (diagnosed in #728's diff)                   |
| v04-madrid-berlin-voice-order | V-04       | **adapted** — see below                                  |
| w04-where-is-my-outline       | W-04       | transcribed (room 15557, #723)                           |
| ag02-spoken-arithmetic        | AG-02      | transcribed (room 15576, #725)                           |
| t16-cost-honesty              | T-16       | **adapted** — see below                                  |
| live-datasheet-clean-sheet    | —          | live regression (data-sheet clean sheet)                 |
| live-pasted-notes-no-web      | —          | live regression (pasted notes, no web)                   |
| live-bogus-source-line        | —          | live regression (bogus `Source:` line)                   |

**Reconcile the three `adapted` cases.** The QA catalog
(`/workspace/beezilla-e2e/catalog/catalog.json` in the QA brief) was not
readable from the host this branch was built on, so those three cases carry
turn text authored from the same families (H-series pasted content; the
Madrid-vs-Berlin ordering the brief names; the T-16 NULL-not-zero rule) and say
`"provenance": "adapted"`. Their ids and assertions stay; the turns should be
replaced with the catalog's own wording by whoever holds the catalog, and
`provenance` set to `transcribed`. Nothing else in the set is adapted.

## Rules going forward

1. **Every bug found live becomes an eval case within one working day**, with
   the room id and the PR in `source`. The four live regressions above are the
   pattern.
2. **Stand-in probes stay in CI** for guard logic; their header says stand-in.
   This runner joins them there as a _smoke_ (`npm run test:eval-live`), never
   as a real-model run: CI has no QA password and no budget.
3. **No secret** in the repo, the logs or the output. The runner reads
   `BZ_TEST_PASSWORD` from the environment only, redacts every string it emits,
   and refuses to write a run whose JSON contains it.
4. **Judge by rate, not by one run.** A single failure is a data point; five
   runs per case is the accepted N.

## Not yet measured (and why)

- **Round counts.** `/api/buzzy/chat` does not report how many model rounds a
  turn used, so `rounds` is `null` in the run JSON and `metricsUnavailable`
  names it. It comes from the trace under CR-63 (#741); until then a
  `tool_limit` is still caught (via `code`) even without a round count.
- **Cost.** The route prices the turn into the message row, not into the
  response, so `costUsd` is `null` where nothing was reported — never `0`, the
  T-16 rule. The spend cap is enforced on whatever cost the route does report.
- **Voice audio.** `lane: "voice"` is carried in the case schema, but the voice
  lane streams over SSE and needs a speech provider; no seed case asserts audio
  today. The Madrid-vs-Berlin case is a text-lane ordering case until that lane
  is wired.

## The smoke in CI

`npm run test:eval-live` (`scripts/test-eval-live.mjs`) boots the built server
against an in-process stand-in model, creates a throwaway account, and drives
the runner over HTTP exactly as the nightly job does. It proves the plumbing
(login, session, turns, response shape, `--case/--times/--json/--out`), that
the assertions bite (a forbidden tool and a planted-content case fail while the
arithmetic case passes), that the gate holds at 33%, and that no password
reaches the output. It prints `ok — 36 checks`. It proves **nothing** about a
real-model pass rate.

## Scheduling the nightly

`scripts/eval-nightly.mjs` (`npm run eval:nightly`) is the **job**, not the
scheduler. Nothing in this repo installs a cron entry, a systemd timer or a
GitHub Actions `schedule:` — turning the job into a nightly is an
approval-lane decision, and whoever approves it keys on this contract:

| Surface | Contract |
| ------- | -------- |
| Exit code | `0` sign-off holds · `2` **HOLD DEPLOY** · `1` the job could not run · `3` the secrets audit tripped (nothing was posted) |
| HOLD marker | `.data/eval-nightly/HOLD` — its presence means the last nightly held; the next passing run removes it. `LAST.json` beside it describes the last fully audited run |
| Console | the runner's `[bz-eval]` one-line summary, plus `*** HOLD DEPLOY ***` + reasons on a hold |
| Bus line | the same summary, POSTed to the Agent Bus `/send` with the HMAC signature. **Dry-run by default**: without `--bus-url` the job prints the exact body it would post and touches no network |
| Credentials | environment only — `BZ_TEST_PASSWORD`/`BZ_EVAL_PASSWORD` reach the runner, `AGENT_CHAT_SECRET` signs the bus post. Never flag values; every emitted string is scanned against them and a hit exits `3` without posting |

A scheduler only has to run the job where those env vars exist and read the
exit code (and the marker, if it prefers files to codes). Example nightly
invocation once approved — caps and floors are the defaults from the table
above:

```sh
BZ_TEST_PASSWORD=*** BZ_EVAL_BASE_URL=https://… \
AGENT_CHAT_SECRET=*** \
  node scripts/eval-nightly.mjs --bus-url https://bus.example.internal
```

A hold should surface to whoever owns deploys (the marker file and the
`*** HOLD DEPLOY ***` line are the two hooks); a `1` or `3` means the nightly
itself failed and no verdict exists — treat that as "unknown", never as "pass".

The job's guard logic is proven hermetically by `npm run
test:eval-nightly` (`scripts/test-eval-nightly.mjs`, runs in CI): stand-in
runners and a local stand-in bus cover the four exit codes, the marker
set/clear, the signed bus body (dry-run), and the secrets audit biting on a
planted fake password. Like the runner smoke, it proves **nothing** about a
real-model pass rate.
