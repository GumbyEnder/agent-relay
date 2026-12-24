---
name: beezilla-paper-qa
description: Live Talk gate for a dropped paper — confirmed lines, quotes, cards.
version: 1.0.0
author: GumbyEnder
license: MIT
metadata:
  hermes:
    tags: [beezilla, talk, paper, inbound-check, quotes, board, qa, gate]
    category: project-specific
---

# Paper QA — the gate is what the board holds, in the four Talk columns

**Trigger:** "is the inbound check good?", "run the paper gate", or any claim that a
dropped contract now yields quotes, gaps, questions and cards. The unit test and the
route can both be green while the thing a person actually sees is wrong: a card in the
wrong column, a quote that is not the page's words, a second tap that writes again.
This skill watches those four things on a live build and writes down the numbers.

## The names, once

- **The room's CR-21 = the inbound check** (`GET /api/buzzy/papers/:id/check`): what the
  owner confirmed, each line with its place, what is still unconfirmed, up to three
  questions. Facts-only v0: `buzzy_papers.body` is not read on the v0 path at all.
- **CR-22 = the tap** (`POST /api/buzzy/papers/:id/check/cards`, tool
  `write_paper_cards`): the obligation and question cards onto that job's Talk board.
- **CR-23 = clause quoting** (additive on the same GET): exact stored spans the server
  picked for four questions, plus `clauseFindings`, `prose`, `ignoredLines`.
- **CR-25 = the quote check** (`GET /api/buzzy/papers/:id/quote-check`): the other side's
  quote, read once, owner-scoped — the one-sided or vague clauses quoted with their line,
  one plain sentence on why each matters, and the one thing to ask for. Read-only, no
  legal opinion, no price opinion, no rewrite, and every note ends in the product's own
  "not legal advice" sentence.
- **CR-26 = the revision check** (`GET /api/buzzy/papers/:id/changes`, tool
  `compare_paper_versions`): the page asked for against the version just before it on the
  same job. The unit is the sentence (a PDF re-wrap is not a change), each change is an
  exact stored sentence with its version and line, material classes first, at most 12.
  Read-only, no verdict, no arithmetic, no rewrite; a page with no earlier version is a
  `200 no_previous`, never a diff against nothing.

`CR-21-CODE-MONKEY-GET-READONLY-2026-11-28.md` in the vault is a **different surface with
the same label**. Never cite it here. This skill's CR-21 is the inbound check.

## When the live run is blocked (read this first)

The three pieces ship together as one stack: #435 (CR-21) -> #436 (CR-22) -> #437
(CR-23). Until that stack is on the served build, the run is **BLOCKED** and the skill
says so — it does not get approximated against an older build.

The one-command test, before any run:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://beezilla.net/api/buzzy/papers/pp_00000000/check
```

- `401` — the route exists (signed-out is checked first). The stack is deployed.
- `404` with `text/html` or a Nitro 404 page — the route does not exist yet. STOP.

Confirm the build is the one you think it is, from the container, not from a PR
description:

```bash
# on the deployed container (railway ssh), or against a local production build of the sha:
grep -c 'check/cards' .output/server/index.mjs      # non-zero once #435/#436/#437 are in
```

If the grep is 0, the live run is blocked no matter what `main` says.

## State it may assume

#435, #436 and #437 landed and deployed, and nothing else. No other CR is a precondition
and no other CR may be claimed with this run.

## Hard limits — held for the whole run

- **No Honey Drops, no plans, no mission, no spend, no `ensureExecutionBoard`.** The only
  board this skill may touch is `job.data.board` on the Talk job, and only through
  `POST /check/cards` (or the CR-22 turn). Any key of that shape appearing on the job is
  a **failure**, not a detail.
- **Writes no product code.** Reads the repo, runs GETs, and makes only the writes the
  product already makes for its owner: confirm a line, fire the check, tap the cards.
- **Never widens an endpoint and never reads `buzzy_papers.body` outside the check
  route.** Not with SQL, not with a debug route, not "just to see". A quote is evidence
  *because* the server produced it; a body read outside `/check` would make the whole
  table unfalsifiable.
- **`review.ts` stays the outbound checker.** This run issues no arithmetic verdict, no
  money-check, no promise-check. `arithmetic` is `null` and that is a pass, not a gap.
- **The server picks the span; the model never supplies one.** A quote is the stored
  line verbatim at its offset. It never becomes a confirmed fact, a finding, or a card.
- **No new CR number.** This file cites CR-21/22/23 as the vault defines them.

## The surface (what the run calls, and what comes back)

Sessions are Better Auth cookies issued by the browser. Take the cookie from a signed-in
page context (`https://beezilla.net/buzzy/talk`) — never paste one into the repo, into a
room post, or into a script that gets committed. `scripts/probe-cr21-inbound-check.mjs`
is the signed-in harness for a **local production build**; it boots the built server,
reads the magic link from the dev inbox and tears both down. Against live, use the
browser's own cookie and the same three routes.

| Call | Body / query | Answer |
|---|---|---|
| `POST /api/buzzy/papers/:id/lines` | `{lineId:"pf_…", action:"confirm"\|"edit"\|"drop", value?}` | `{ok:true, paper}` — each line stays `proposed` until confirmed |
| `GET /api/buzzy/papers/:id/check` | — | `{ok:true, check}` (shape below) |
| `POST /api/buzzy/papers/:id/check/cards` | — | `{ok:true, paperId, jobId, wrote, kept, createdBoard, cards, board}` |
| `GET /api/buzzy/papers/:id/quote-check` | — | `{ok:true, check}` — CR-25: `paperId, jobId, filename, place, total, findings[] (risk,label,quote,why,ask), clean, note{title,sentences,text}, notLegalAdvice, ignoredLines` |
| `GET /api/buzzy/papers/:id/changes` | — | `{ok:true, change}` — CR-26: `paperId, jobId, filename, current/previous{paperId,filename,place,createdAt,sentences}, changes[] (side,klass,material,text,place,line,offset,truncated,why), counts{removed,added,material,total,shown}, ignoredLines{current,previous}, note{title,sentences,text}, boundary` |
| `GET /api/buzzy/jobs/:id` | — | the job; read `data.board` |

`check` carries: `paperId`, `jobId`, `kind`, `filename`, `place`, `confirmed` (a count),
`findings[]` (`key,label,kind,value,place,sentence,title`), `gaps[]`, `uncited[]`,
`questions[]` (`question,about,fact`), `arithmetic: null`, `note`, `clauses[]` (<=6),
`clauseFindings[]` (<=4), `prose` (`read` | `unreadable`), `ignoredLines`, `reply`
(<=1,600 chars).

Refusals, each of which the run must be able to name:

- signed out → `401` `signed_out`.
- malformed id, another owner's paper, no paper, or a **locked PDF** (no row is ever
  inserted) → `404`.
- nothing confirmed yet → **`200`** with `{ok:false, code:"no_confirmed_fact"}` and the
  sentence. Not a 4xx: the paper is theirs and the answer is the sentence. The reply is
  still not a report — no `clauses`, no body read.
- tap with no job → `409` `no_job`. Tap on a board that is not the four Talk columns (a
  Sketch canvas stores `{strokes, images, …}` in the same `job.data.board`) → `409`
  `board_not_talk`, **board left byte-identical**.

Cards are deterministic: `inbound:<paper>:<key>` for obligations, `inbound:<paper>:qN`
for questions. Obligations (`amount`, `asked`, `due`) go to **Waiting**; questions go to
**Needs you**; `parties` and `date` make **no card** (they are the setting, not the
work); a gap makes no card.

## The run — four papers, one per kind (v0 minimum: one contract + one quote)

One paper per kind, because kind changes what the probes can see: `contract`, `quote`,
`invoice`, `letter`. Use papers whose text you wrote yourself, so the expected quote is
knowable before the call.

**1 — drop and record.** Signed in, new conversation, drop the file. Record `paper id`,
`job id`, `filename`, `kind`, and the five proposed lines (`parties`, `date`, `amount`,
`asked`, `due`) with their `pf_…` ids.

**2 — confirm.** Confirm via the card UI (or `POST /lines`). Record the confirmed rows,
that every finding carries a `place`, and that `uncited` is empty. A confirmed row with
no place must appear in `uncited` and never in `findings`.

**3 — fire the check.** `GET /check`, or the chat turn asking what was confirmed / what
is missing / what to ask. Record `confirmed`, `uncited`, `gaps`, `questions`, `clauses`,
`clauseFindings`, `prose`, `ignoredLines`, and `reply.length` (<=1,600).

**4 — quote honesty.** For every clause, assert on the returned JSON: the quote is an
**exact substring** of the stored body at its stated `offset`, it carries a `place`, it
is not an instruction line, and `ignoredLines` counts the instruction lines you planted.
Then confirm none of the quote text appears as a `findings[].value`.

**5 — tap.** `POST /check/cards` (or the CR-22 turn). Read back `GET /jobs/:id` and
inspect `data.board`:

- only obligation findings (amount, asked, due) in **Waiting**; questions in **Needs you**;
- no card for `parties` or `date`;
- a canvas board is refused `board_not_talk` and is **byte-identical** afterwards;
- a second tap answers `wrote: 0`, adds no duplicate, and does **not** bump
  `updated_at`;
- a card you moved to **Working** or **Done** stays where you put it on the next tap.

**6 — unreadable input.** Drop a photo, or a scanned PDF with no text layer. The answer
is a refusal or the sentence **"I couldn't read the words on this. The lines stay
unknown until you fill them in."** — never a clause, never a confirmed line, `prose`
`unreadable`.

**7 — the missing-terms sentence and the page gap.** On a complete page with no payment
terms the finding reads **"I found no payment-terms line I can quote on this paper."**
Never "there are no terms". A one-sided letter (From, no To) reports `one_sided` **with**
its quote. A paper whose stored `gaps` carries "This file says it is page N of M. The
other pages were not included." **suppresses** missing/one-sided findings and still
returns the quotes; a "Page 1 of 3" footer in a complete paste suppresses nothing.

## Evidence table — one row per paper, in the report and in the vault

| kind | paper id | job id | confirmed | quotes | quotes exact | questions | cards written | column | board after | 2nd tap delta | prose | ignoredLines |
|---|---|---|---|---|---|---|---|---|---|---|---|---|

`quotes` must equal `quotes exact` on every row. `board after` is the column counts
(`Waiting/Working/Needs you/Done`), not a screenshot description.

## Counted as failure

- a quote that is not an exact stored substring at its offset;
- any ticket on a Sketch canvas or any non-Talk board;
- any Honey Drops / plan / mission / spend key on the job;
- a prose line promoted to a fact or to a card;
- a missing clause asserted as absence instead of the accepted sentence;
- a second tap that writes, duplicates, or bumps `updated_at`;
- a body read on the path before a confirmed row exists (`no_confirmed_fact` must return
  with no `clauses`);
- a run against a build where `grep -c 'check/cards' .output/server/index.mjs` is 0.

## Traps that have cost real time

- **A chat turn may have no tool surface at all.** `wantsToolSurface` is
  `draftGateOpen || explicit document ask || browser turn`; `paperOnJob` is only
  computed inside that gate, and `check_paper` / `write_paper_cards` are offered inside
  it. A plain "what's missing?" chat turn therefore never reaches the tool — it must not
  be read as "the check is broken". Record which lane each step used: **API route** or
  **chat turn**. The API is the honest path for the gate; the chat lane is a second
  claim and is only true on a turn that already has a surface.
- **`no_confirmed_fact` is a 200.** A script that treats non-2xx as failure will call the
  correct answer a bug. Branch on `ok`, not on the status code.
- **Two `updated_at`s exist.** Check that the *job* row did not move on the second tap;
  the paper row is a different row and may legitimately be untouched by both.
- **`place` is the evidence.** A finding without a place is worse than a missing finding:
  it looks like proof. `uncited` exists exactly so this can never be silent.
- **Don't re-run the whole table to fix one row.** A re-drop creates a new paper id; the
  old row's ids stop matching. Re-run only the paper that failed, and keep both rows.
