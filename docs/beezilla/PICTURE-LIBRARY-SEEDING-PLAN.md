# Picture-reel: seeding the kit's picture library (#603 / CR-49)

Status: **plan only — no code, no behaviour change.** Base `main` `acc6856a`.
`picture-reel` stays in `HELD_BACK_RECIPES` (`src/lib/buzzy/video.ts:282`) until
the kit host answers that its picture library is seeded (§2). This document says
what "seeded" means, how to prove it, and the one guard this repo needs so the
recipe is hidden rather than failed when it is not.

The kit host is not this repo, and its secrets are not in scope. Everything the
kit knows that this repo does not is marked **read from the host** below, with
the exact file or response it must be read from — no number here is invented.

Both the seeding and the proof run happen **on the kit host**, by whoever holds
the kit token — not through prod app secrets, not through any prod service, and
not from the app deployment. Nothing in this plan asks the production app (or
its stored configuration) to run anything.

## 1. What a seeded library must contain

The reel job this repo sends is exactly four fields:

```
{ "kind": "reel", "topic": <8–200 chars>, "pictures": "library" | "ai", "user": <app user id> }
```

`kitJobBody()` builds it (`src/lib/buzzy/video.ts:498-503`) against serve.py's
own field names (`src/lib/buzzy/video.ts:410-417`), and it defaults
`pictures` to `"library"` (`src/lib/buzzy/video.ts:499`) — so **every reel this
repo starts asks for the library**, not the AI pictures. The library is not an
option; it is the default path.

| Requirement | Value | Where it comes from |
|---|---|---|
| One picture per caption line | 1 image : 1 caption line | The recipe's own blurb: "A reel of pictures with a caption line each, cut to the beat." (`src/lib/buzzy/video.ts:256`). |
| Minimum image count | `≥ L`, where `L` = the recipe's cap on caption lines | **Read from the host**: `recipes/picture-reel.recipe.json` (the `ask_the_person` / script length section) or the renderer's line cap in `serve.py`. Not in this repo — `rg -n 'picture-reel.recipe\|JOB-CONTRACT' .` matches only `docs/BUZZY-VIDEO-LANE.md` and `src/lib/buzzy/video.ts`, and neither states a number. Record the value in §2 when read. |
| Recommended headroom | `2–3 × L` distinct images | Recommendation, not a kit rule: `L` pictures means the second reel on the same topic reuses the same set. |
| Formats the loader counts | The set the library scan accepts — **not JPEG-only** | A 13 MB **JPEG-only** library was refused with `pictures_unavailable` (`src/lib/buzzy/video.ts:273-277`, `docs/BUZZY-VIDEO-LANE.md:64-66`). The kit filtered those files out *before* counting, so "seeded" is a count of loader-accepted files, not bytes on disk. The accepted extension list is **read from the host** (`recipes/picture-reel.recipe.json` / the library scan in `serve.py`); this repo never names one, and `guessType()` (`src/lib/buzzy/video.ts:721-726`) only guesses *output* types, not library inputs. |
| Per-image decoding | Every file must decode as an image of an accepted type | The kit's refusal is the proof: it refuses rather than half-rendering (`src/lib/buzzy/video.ts:275-276`), so a placeholder, a `.png` that is not a PNG, or a truncated file counts as absent. |
| Per-image size | No limit is stated anywhere in this repo | Do not invent one. 13 MB **total** was not the blocker — type was. If the host has a per-file cap it is in the same recipe file; record it. |
| Frame / aspect | The reel's own frame, unset by us | The reel has **no** `format` field on the wire (`src/lib/buzzy/video.ts:415`) although the chart race does (`src/lib/buzzy/video.ts:413`), so the reel frame is the kit's fixed default. Images must fill that frame without letterboxing. The kit's two proven renders were 1080x1350 (`docs/BUZZY-VIDEO-LANE.md:169-170`) — that is chalkboard and chart, **not** a proven reel; read the reel's frame off the first `done` reel in §2. |
| Caption text | Nothing — the library carries no words | The body sends no captions (`src/lib/buzzy/video.ts:503`); the kit writes the script from `topic` with `TEXT_MODEL` (`src/lib/buzzy/video.ts:42-43`). So no manifest, sidecar, CSV or filename convention is required *from us* — a caption line needs one picture and nothing else. |
| Music / beat | Kit-side | "Cut to the beat" (`src/lib/buzzy/video.ts:256`) is the renderer's audio; nothing about it is in the job body or the library. |

**Definition used from here on:** the library is *seeded* when the kit's own
library scan counts a non-zero number of loader-accepted pictures — not when
files exist in a directory.

## 2. How the library is verified as seeded

Two signals. (a) is the one-time proof that the host is really seeded; (b) is the
record the guard reads on every request. They answer different questions and
neither replaces the other.

### 2a. Authoritative proof — one real reel job (works today, no kit change)

This is the only proof that exists against today's kit: the client knows exactly
three routes — `POST /jobs` (`src/lib/buzzy/video.ts:577`), `GET /jobs/<id>`
(`src/lib/buzzy/video.ts:634`), `GET /jobs/<id>/files/<name>`
(`src/lib/buzzy/video.ts:708`) — and the stand-in kit mirrors exactly those three
(`scripts/standin-video-kit.mjs:6,61,69`). There is no health or library route to
ask. Run it once, by whoever holds the kit token, in a shell **on the kit host**
(or pointed straight at the kit host's own base URL), and paste the responses
below. It spends one queue slot.

**This proof is not run from prod.** Not through the app deployment, its
services, or its stored configuration. `BZ_VIDEO_BASE` / `BZ_VIDEO_KIT_TOKEN`
in the snippet name the **kit host's own** base URL and token, as the kit-token
holder sets them in that shell — the same variable names the app uses are
reused only so the command is copy-pasteable for whoever runs it on the host;
the app deployment's values are never used and never read.

```sh
KIT="${BZ_VIDEO_BASE:?set BZ_VIDEO_BASE}"; TOK="${BZ_VIDEO_KIT_TOKEN:?set BZ_VIDEO_KIT_TOKEN}"
# 1. start a real reel, library pictures (the default this repo sends)
curl -sS --max-time 30 -H "content-type: application/json" -H "x-kit-token: $TOK" \
  -d '{"kind":"reel","topic":"a reel about our shop opening","pictures":"library","user":"seed-check"}' \
  "$KIT/jobs"
# 2. poll it (repeat until state is done or failed)
curl -sS --max-time 20 -H "x-kit-token: $TOK" "$KIT/jobs/<job_id>"
```

**Proves SEEDED** — a job that reaches `done` with a video file:

```json
{ "job_id": "…", "state": "done", "charge": true, "seconds": 41,
  "files": { "video": "reel.mp4", "thumbnail": "thumbnail.jpg", "post": "post.txt" } }
```

`files` is an object keyed by role, and a reel's video is `reel.mp4`
(`src/lib/buzzy/video.ts:328-331`, `:679-687`; `docs/BUZZY-VIDEO-LANE.md:142-145`).
Record `seconds`, the frame size the kit reports, and the number of caption
lines actually rendered — that last number is `L` from §1.

**Proves NOT SEEDED** — one of these two, and which one is **recorded, not
assumed**, because the repo does not know whether the kit refuses at create time
or as a failed job:

```json
{ "error": "pictures_unavailable", "message": "…" }                       // HTTP 400 at POST /jobs
{ "job_id": "…", "state": "failed", "cause": "pictures_unavailable", "charge": false, "message": "…" }
```

`charge: false` is the contract for any failure — the kit only answers
`charge?: boolean`, and `true` only on `done` (`src/lib/buzzy/video.ts:323-324`).
Note for the guard: `explain()` (`src/lib/buzzy/video.ts:510-553`) has no branch
for `pictures_unavailable`, so a create-time 400 would reach the person as
`invalid_input` carrying the kit's sentence, while a failed job arrives as
`cause` with no guarantee of a human sentence. Neither is good enough to be the
first thing a person meets — which is the argument for the pre-flight guard in
§3.

**Negative control:** never prove seededness with `pictures: "ai"`. That path
generates pictures instead of reading the library (it is the other allowed value,
`src/lib/buzzy/video.ts:500-502`) and would report success over an empty library.

### 2b. Steady-state signal — the last reel outcome (no new kit route)

An earlier draft of this plan proposed a kit `/health` readiness route. That
route does not exist, has no owner, and would be a new dependency on a host
this repo does not control — so it is dropped. Nothing in this plan depends on
a route nobody has agreed to build. The guard reads the one signal the repo
already receives on every reel: the outcome.

| Signal the guard reads | Where it already exists | Library read as |
|---|---|---|
| A reel job creation refused with `pictures_unavailable` (HTTP 400) | the create call's own response (`src/lib/buzzy/video.ts:577`) | NOT seeded |
| A reel job that fails with `cause: "pictures_unavailable"` | the poll/result path (`src/lib/buzzy/video.ts:634`) | NOT seeded |
| A reel job that reaches `done` with a video file | the same result path | seeded |
| The store holds no reel outcome yet (the library has never been exercised) | — | allowed through once — see "the boot-time answer" below |

The recorded outcome is **persisted, not module-level**: the existing create/poll
paths write it through to the same store the video jobs live in, so a boot or a
deploy inherits the last outcome instead of starting from nothing. A recorded
`pictures_unavailable` is the fail-closed case — the recipe hides immediately.

**The boot-time answer (how the guard ever reads seeded).** A fail-closed
"unknown" would be a deadlock once step 7 removes the static hold: the gate
refuses the very reel whose outcome would write the record, so a fresh boot
could never learn that the library is seeded — the recipe would stay hidden
forever even after §2a proved the host. So "no record yet" is **allowed
through, bounded**: it can happen only before the first reel outcome exists.
While the static `HELD_BACK_RECIPES` hold is in place (until step 7) the hold
refuses first and nothing changes; by the time step 7 lands — the reviewer's
separate go-ahead, after §2a's proof — the library is seeded, so the one
allowed-through reel succeeds, records `done`, and every request after reads
seeded. If the library later empties, the cost is one failed reel per boot, not
per request — and only on a boot whose first reel hits the empty library; a
boot inherits the persisted not-seeded and hides from the start. The kit-host
§2a proof itself never writes this record; the record is the app's own, from
the app's own reel outcomes only.

**The honest limit of this signal:** the guard learns the library emptied only
from the next reel that tries. That one attempt still fails the way §5's
no-guard column describes; the guard then hides the recipe from that moment on.
A `/health` route would close that gap — if the kit host ever grows one with a
named owner, steps 1–2 of §3 can switch to it. Until then, no plan in this repo
depends on it.

**Status of 2b: available today.** The signal is written by the existing
create/poll paths, not by anything new; until the first reel outcome exists,
the recipe passes through the static hold exactly as today, and the first
outcome on a fresh library is the bounded allowed-through case above.

## 3. What changes in this repo to offer the recipe safely

All of steps 1–6 land in one PR **after** §2a passes; step 7 is its own
landing on the reviewer's separate go-ahead (above), so no commit ever offers
a recipe that would fail.

| # | Change | File + function |
|---|---|---|
| 1 | Add `picturesAvailable(): boolean` — reads the **last recorded reel outcome** (a persisted record written through by the existing paths: a create-time 400 `pictures_unavailable`, a failed job with `cause: "pictures_unavailable"`, a `done` reel; module-cached 60 s for reads so the listing cannot flip mid-request), **no HTTP call, no new kit route**; recorded not-seeded ⇒ `false`, no record yet ⇒ allowed-through-once per §2b's boot-time answer. | `src/lib/buzzy/video.ts`, next to `videoConfigured()` (`:302-304`) |
| 2 | Add `videoRecipeUnavailable(id)` = `videoRecipeHeldBack(id) \|\| (id === "picture-reel" && !(await picturesAvailable()))`, and `offeredVideoRecipes()` = `VIDEO_RECIPES` minus the reel when pictures are absent. | `src/lib/buzzy/video.ts`, beside `videoRecipeHeldBack()` (`:292-294`) |
| 3 | Replace the gate at `createVideoJob` with the async predicate; keep the same `code: "recipe_unavailable"` and the same sentence. | `src/lib/buzzy/video.ts:607-620` |
| 4 | Chat pre-pass asks the same predicate before the model turn, so the sentence is unchanged and nothing is started. | `src/lib/buzzy/server.ts:2575-2590` |
| 5 | `GET /api/buzzy/video` returns `recipes: await offeredVideoRecipes()` — the one listing a page reads. | `src/lib/buzzy/chat.nitro.ts:1188` |
| 6 | `generate_video`'s `enum` is built from `VIDEO_RECIPES` at module load (`src/lib/buzzy/video.ts:738-755`), so it **cannot** be filtered per request. It gains `picture-reel` only in the commit that removes the id from `HELD_BACK_RECIPES`; the runtime gate stays the backstop for a model-originated call (`src/lib/buzzy/server.ts:4460-4468` → `createVideoJob`). | `src/lib/buzzy/video.ts:738-755` |
| 7 | Delete `"picture-reel"` from `HELD_BACK_RECIPES` — only after §2a passes **and only on the reviewer's own separate go-ahead, given after the library is proven seeded**. This step flips the recipe on, so it is its own landing: it does not ride in the same PR as steps 1–6 unless that go-ahead is already on the record. Until then the static list refuses first and the guard is the backstop. | `src/lib/buzzy/video.ts:282` |
| 8 | Update the tests that assert the static hold (`scripts/test-video-client.ts:161-166`) and add cases: no recorded outcome ⇒ `recipe_unavailable`; last outcome `done` ⇒ body `kind: "reel"`, `pictures: "library"`. | `scripts/test-video-client.ts` |

Order is load-bearing: steps 1–6 change nothing a person can see while the id is
still held (the static list refuses first), so they can ship with the library
still empty. Step 7 is the only behaviour change, and it is gated twice: on a
live §2a proof, **and on the reviewer's own separate go-ahead given after that
proof is on the record** — the go-ahead is its own gate, never part of this PR.

**Why hiding beats failing.** Once the id leaves the held list, the default
`pictures: "library"` (`:499`) sends every reel at the library. With no library
the kit refuses — after the person was shown a ~7-minute ETA (`minutes: 7`,
`:258`) and a stage line, and after the queue slot was taken. No money moves
(`charge: false`, `:323-324`, and `videoJobsToday()` excludes failed rows,
`:1071-1082`), but the person waits minutes to be told no, and the repo already
has the honest one-sentence answer they should have got instantly
(`src/lib/buzzy/video.ts:616-619`). So the guard is not a new product rule — it
is the existing refusal, decided before the HTTP call instead of after the
render. And it fails **closed on the evidence that matters**: a recorded
`pictures_unavailable` hides the recipe immediately and the record persists
across boots. The one case it cannot pre-empt is the first reel against an
emptied library (§2b's honest limit) — that costs one failed job, and the guard
hides the recipe for everyone after.

## 4. What must NOT change

- **The hold itself**, until §2a passes. `HELD_BACK_RECIPES` keeps `"picture-reel"`
  (`src/lib/buzzy/video.ts:282`), and step 7 above is the only edit to it.
- **The flat cap.** `DAILY_LIMIT_PER_USER = 5` and `videoDailyLimit()` stay exactly
  as they are (`src/lib/buzzy/video.ts:60-65`), including all four call sites in
  `src/lib/buzzy/server.ts:2503`, `:2574`, `:4433`, `:4475`. The reel does not get
  a higher cap, a separate cap, or a plan split — there is no plan argument by
  construction.
- **No spend and no Honey number.** The kit answers `charge?: boolean` and never
  a price (`src/lib/buzzy/video.ts:323-324`). No cost is added to the recipe, the
  card, the ETA or the reply. In particular the `pictures: "ai"` value is **not**
  a shortcut to unblocking: it spends per picture on the kit side and this repo
  has no price to show for it.
- **The wire body.** `kind`, `topic`, `pictures`, `user` only — no `recipe`, no
  `brand`, no `text_model` (`src/lib/buzzy/video.ts:419-424`).
- **Failure accounting.** A failed job is never charged and never counted
  (`src/lib/buzzy/video.ts:1071-1082`); the guard must not turn a hide into a
  counted failure.
- **The refusal wording.** Reuse the existing sentence rather than writing new
  copy — changing it is a product decision, and §6 is about a different one.
- **No enabling env.** `BZ_VIDEO_BASE` / `BZ_VIDEO_KIT_TOKEN` are deployment
  facts (`docs/BUZZY-VIDEO-LANE.md:69-71`), not part of this plan.

## 5. Before / after: what a person sees

| | Today (held, `video.ts:282`) | Library seeded, id removed, **no** guard (the "just delete the id" edit at `:279-280`) | Library seeded, guard in place | Library later empties, guard in place |
|---|---|---|---|---|
| Recipes listing (`GET /api/buzzy/video`) | 4 recipes | 5 recipes | 5 recipes | 5 recipes until the next reel outcome says otherwise, then 4 |
| "make a picture reel of our shop" | "The picture reel is not switched on yet — the other four recipes are ready today." | job starts, 202 + ~7 min ETA | job starts, 202 + ~7 min ETA | first attempt after emptying: job starts, then fails; every request after: today's refusal sentence |
| Time to the answer | instant | ~7 minutes, then a failure | ~7 minutes, then a **video** | one ~7-minute failure, then instant |
| What they get | one sentence, no job | a failed job and a kit sentence (`pictures_unavailable`), possibly reworded by `explain()` | `reel.mp4` + thumbnail + post text in their Library | first: a failed job and a kit sentence; after: one sentence, no job |
| Charged | nothing | nothing (`charge: false`) | the kit marks done with `charge: true` | nothing (`charge: false`) |
| Queue slot / day count | not used | slot used, not counted (`video.ts:1079`) | counted | first: slot used, not counted; after: not used |
| `generate_video` enum | without `picture-reel` | with it | with it, refused at runtime if the recorded outcome says not seeded | with it, refused at runtime |

## 6. The open question — not mine to answer

**Who seeds the kit host, with which pictures, and when?** That includes: who
converts or replaces the 13 MB JPEG-only set that was already tried, which images
they have the rights to put in a reel a person can post publicly, and who signs
off that the seeded count is the one that goes in §1. Engineering's part ends at
"seed it, and let §2a's proof run on the host"; the seeding itself is an
owner/ops decision on a host this repo does not control.

## Evidence index

| Claim | Command | Result |
|---|---|---|
| One kit client, no separate animate client | `rg -n 'x-kit-token' src/` | `src/lib/buzzy/video.ts:556,709` only |
| Three kit routes, no readiness route | `rg -n 'POST /jobs, GET' scripts/standin-video-kit.mjs`; client fetches at `video.ts:577,634,708` | same three |
| Held-back list | `rg -n 'HELD_BACK_RECIPES' src/` | `video.ts:282`, readers at `:288,292,614` |
| Flat cap, four call sites | `rg -n 'videoDailyLimit' src/lib/buzzy/server.ts` | `:2503,:2574,:4433,:4475` |
| No picture-library spec in repo | `rg -ln 'JOB-CONTRACT\|picture-reel.recipe' .` | only `docs/BUZZY-VIDEO-LANE.md`, `src/lib/buzzy/video.ts`, `scripts/test-video-client.ts` |
| Reel wire body | `sed -n '498,503p' src/lib/buzzy/video.ts` | `{kind:"reel", topic, pictures:"library", user}`, library default |
| JPEG-only refusal | `rg -n 'pictures_unavailable' .` | `video.ts:275`, `server.ts:2578`, `docs/BUZZY-VIDEO-LANE.md:65` |
