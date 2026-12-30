# CR-40 — May the model write to the Idea Board, and which verbs?

**Status:** open — waiting on the owner's one word. Nothing here is decided, and no code
was written (see §7). **Ticket:** #594. **Written:** 2026-12-14, against `main` @ `42d4687`.

**Answer with a, b or c.** If you want a verb list that is not one of these, say which
verbs instead; the table in §4 covers all five, so a word per verb is enough.

---

## 1. The decision, in one sentence

> **May BeeZilla's model write to the Idea Board from Talk — (a) no, keep today's closed
> word-matched list, (b) yes, but only "add a card", or (c) yes, "add a card" and
> "connect it to that card"?**

---

## 2. What the code does today

`src/lib/buzzy/boardPilot.ts` is one closed list of regex rules. A turn's words are matched
against it, the match becomes a `BoardStep`, and the page carries it out. Its own header
says the rule: *"a step comes only from this closed list, matched against the person's own
words — the model never writes one"* (`boardPilot.ts:10-12`). The list is not six verbs;
`BoardStep` documents about 35 (`boardPilot.ts:21-26`), and it already includes `rename`,
`write`, `edit`, `duplicate`, `move`, `area`, `recipe`, `sell` and `merge`.

How a step reaches the page: `planAppActions` (`pilot.ts:252`) → `response.actions`
(`server.ts:5769`) → `pilot.js` `Run.prototype.board` (`pilot.js:349`) →
`whiteboard.js` `act()` (`whiteboard.js:9052`). The client runs any `{do:"board"}` step and
caps a turn at 4 (`pilot.js:423`).

**The closed list was run on the ticket's own sentences** — the real `planAppActions`
bundled with esbuild outside the tree, no source changes:

| Said | Plan |
|---|---|
| "add a card for the budget risk and connect it to the review step" | **null** — refused, whole sentence |
| "add a card for the budget risk" | **null** — "card" is not a word the note rule takes |
| "add a note saying budget risk" | `note` |
| "add a note about the budget risk and connect it to the review step" | `note` + `connect`("it" → the review step) |
| "add a step called budget review" | `step` |
| "change the poster step to say wait for legal" | `write` |
| "edit the poster step" | `edit` (opens the editor) |
| "rename the poster step to legal review" | `rename` |
| "connect the budget risk to the review step" | **null** — "the budget risk" names no card |
| "connect the budget note to the review step" | `connect` |
| "remove the budget risk note" | `remove` |
| "clear the board" | `remove` everything, with `ask: true` |
| "delete my account" / "show me pictures of my cafe" | null — stays chat |

### Stale premises in the ticket (worth fixing before anyone codes it)

1. **"beyond the closed command list … the closed list is `fit, note, step, connect,
   remove, orchestrate`"** — the list is far wider. `edit` (`boardPilot.ts:281`), `write`
   (`:277`, `:325`) and `rename` (`:269`) already cover the ticket's "edit text" verb, and
   `disconnect` (`:240`) is there too. **Four of the ticket's five verbs are already in the
   closed list.** The real gap is two words: "card" in the add rule, and letting a card be
   named by something that is not a board noun.
2. **The goal sentence does not work today, and the missing word is "card".** "add a card
   for the budget risk" is refused because the note rule only accepts "note"/"sticky note"
   (`boardPilot.ts:173`). "add a note … and connect it …" already works end to end ("it"
   resolves to the note just made — `made()` selects it at `whiteboard.js:8450`, and
   `findCards`'s "it" branch reads the selection at `whiteboard.js:8368`).
3. **"`add_idea_board_card` is a proposal in CR-35 Phase 1"** — it is **built, wired and
   tested**, not proposed: schema at `orchWriteTools.ts:33-51`, runner at
   `orchRun.ts:243-276` (own-board check `:250`, revision clash `:263-271`), registered in
   `toolRegistry.ts:621` with `offered: false`, scope `internal-write` at
   `orchTools.ts:178-182`, tested at `scripts/test-orch-run.ts:235` and `:252`. It appends
   one card through the same revision-checked save the page uses. **The "add a card" verb
   exists in this repo already; it is simply not offered to a chat turn.**

---

## 3. The options

### (a) Keep the closed list — status quo

- **What changes:** nothing. Files: none.
- **User-visible:** "add a card for the budget risk" keeps failing; "add a note about the
  budget risk and connect it to the review step" keeps working. The person has to use the
  board's own words.
- **Undo story:** unchanged (Ctrl/⌘+Z, `whiteboard.js:2165`).
- **Cost:** zero. **Risk:** zero. **What you give up:** the ticket's goal sentence, and the
  person never learns why a sentence with "card" in it does nothing.

### (b) Yes — add a card only (page runs it)

The model may propose **one** board step, `note`, and nothing else. It travels the same
road a spoken command takes, so the page performs it in front of the person.

- **What changes:**
  - `src/lib/buzzy/boardPilot.ts` — a declared, exported verb whitelist
    (`BOARD_WRITE_VERBS = ["note"]`) beside `RULES` (`:131`), and a `modelBoardStep()`
    next to `closedBoardStep` (`:429`) that accepts only those verbs and still requires the
    owner's words to name the board or a card (`cardPhrase`, `:71`).
  - `src/lib/buzzy/toolRegistry.ts` — one new entry beside `draw_board` (`:485`);
    `gate: "always"`, `offered: true`, `sideEffects: "writes-account"`,
    `maxResultBytes` small.
  - `src/lib/buzzy/server.ts` — the call becomes a step appended to `response.actions`
    (the same place the animation step is appended, `:5776`).
  - `scripts/test-app-actions.ts` — a case per verb: offered verb passes, any other verb is
    refused in words.
  - **No change** to `pilot.js:349` or `whiteboard.js:9091` — they already do this.
- **User-visible risk:** a card appears on a turn where nobody asked for one. That is the
  whole risk, and it is bounded: one card, appended, never a replacement, never a delete,
  same 4-actions-per-turn cap.
- **Why it is safe by construction:** there is **no second write path**. The page's own
  `addCard` (`whiteboard.js:3944`) snapshots then appends, then `persist()` pushes under the
  signed-in account with `baseRev` (`whiteboards.ts:487-500`). Cross-account is impossible
  because the write is the page's PUT, not the model's. A concurrent edit from another
  computer still ends in `409` and the page's conflict prompt (`whiteboard.js:1110`).
- **Undo story:** Ctrl/⌘+Z — one `snapshot()` at `whiteboard.js:3946`, exactly as a manual
  add. Nothing to build.
- **The alternative transport, and why not:** flip `add_idea_board_card` to
  `offered: true` (`toolRegistry.ts:621`) and let the server write. It works today, but it
  makes the *server* a second writer of a board the page is also editing: the page's next
  push carries a stale `baseRev` and the person gets a "this board changed elsewhere"
  conflict caused by their own assistant (`whiteboard.js:1110`, `whiteboards.ts:493-494`).
  Same feature, a bug the page-run version cannot have.

### (c) Yes — add a card and connect it

(b), plus `connect` — so the ticket's sentence works.

- **What changes:** as (b), with `BOARD_WRITE_VERBS = ["note", "connect"]`, and `connect`
  needs two named cards, so the tool's schema carries `target` + `to`.
- **User-visible risk:** the model names two cards loosely and joins the wrong pair. The
  page already refuses rather than guesses: it needs exactly one card per side
  (`whiteboard.js:9172-9173`), refuses a card joined to itself (`:9175`), and reports an
  existing line instead of doubling it (`:9187`). The person sees two cards lit up
  (`:9176-9177`) before the line appears.
- **Undo story:** one `snapshot()` before the link (`whiteboard.js:9188`) → Ctrl/⌘+Z removes
  the line. Same as drawing it by hand.
- **Not included:** `edit` and `remove`. Both are already in the spoken list, and both are
  a different risk class — see the table.

---

## 4. The verb table

"Covered by the closed list" means a person saying it gets it today, with no model. "Model
verb" is what (b)/(c) would add. Every row's page implementation already exists.

| Verb | Covered by the closed list today? | Page act | If a model may call it, the confirm/undo rule it needs |
|---|---|---|---|
| **add note** | **Yes** — `boardPilot.ts:173-177` ("add a note saying …"), but **not** "add a card", which is refused (`:173`) | `case "note"`, `whiteboard.js:9091`; `made()` + `addCard` snapshots (`:3946`) | Append one card, `title` ≤ 6 words + `body` ≤ one sentence; never a replacement; the turn must name the board or a card; Ctrl/⌘+Z undoes. **No Allow needed** — same as a manual add. This is (b). |
| **add step** | **Yes** — `boardPilot.ts:179-183`, the word "step"/"skill" only | `case "step"`, `whiteboard.js:9096` (`kind: "skill"`) | Same rule as a note, with `kind: "skill"`; a step joins nothing by itself. No Allow. |
| **edit text** | **Yes, twice** — `write` (`:277`, `:325`) and `edit` (`:281`), plus `rename` (`:269`) | `case "rename"/"write"` `whiteboard.js:9213-9226` (snapshot `:9218`); `case "edit"` `:9227` **opens the editor and saves nothing** | Highest-risk write: it overwrites the person's own words. Rule: the model may **open the editor with a proposed body** (`edit`), never `write` it directly; the person presses Save. Any direct `write` needs Allow first, and Ctrl/⌘+Z as the after-the-fact undo. **Not in (b) or (c).** |
| **connect** | **Yes** — `boardPilot.ts:226-238` (`disconnect`: `:240`) | `case "connect"`, `whiteboard.js:9168-9192`, snapshot `:9188` | Both cards must resolve to exactly one each, never the same card, never a duplicate line — all already enforced (`:9172`, `:9175`, `:9187`). No Allow; Ctrl/⌘+Z removes the line. **This is (c).** |
| **remove** | **Yes** — `boardPilot.ts:261-266`; the whole board clears only after Allow (`:257-258`, `ask: true`) | `case "remove"`, `whiteboard.js:9203-9212`, snapshot `:9208`, tells the person "Ctrl/⌘+Z brings it back" | A delete needs **Allow before it happens** (`pilot.js` `Run.prototype.ask`), and the rule must exclude pictures, files and the core-identity cards unless the owner names them. Ctrl/⌘+Z after. **Not in (b) or (c); do not fold it into a "yes".** |

Note the pattern: the two verbs that only ever *add* something (note, step, connect) are
undoable by definition. The two that *destroy or overwrite* something (edit text, remove)
are the ones that need Allow, because undo is a recovery, not a consent.

---

## 5. Recommendation

**Answer (b).**

Because "add a card" is the only genuinely missing verb — the machinery, the own-board
check, the card cleaner and the revision-checked append are already built and tested
(`orchRun.ts:243-276`, `scripts/test-orch-run.ts:235`), so (b) is a whitelist and a gate
rather than a new capability, and it adds no second writer to the board. Add (c)'s
`connect` as soon as you want the ticket's sentence to work: it is one line of whitelist and
an act that already refuses anything it cannot resolve. Leave `edit` and `remove` out until
each is asked for on its own, with Allow.

---

## 6. What this memo does not do

It does not pick for you, and it does not restate the ticket's acceptance criteria — those
still stand after the decision (the decided verb list declared in the registry and tested, a
verb off the list refused, cross-account refused, a concurrent save reported not
overwritten, signed-in Playwright at desktop and 360/390/430).

## 7. No code was written

**The ticket forbids implementation until the decision is made** ("Do not start coding until
Shane has picked (1) or (2) and named the verbs"), so this branch has three files, all under
`docs/decisions/` (this memo, CR-50's, and one index line in the README), and nothing else: no product code, no tests, no schema, no config. The
probe in §2 ran the repo's own pure functions in a throwaway bundle outside the tree; it
changed nothing.
