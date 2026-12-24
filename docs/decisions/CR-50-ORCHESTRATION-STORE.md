# CR-50 — Which terms open the Orchestration Store?

**Status:** open — waiting on the owner's one word. Nothing here is decided, and no code was
written (see §8). **Ticket:** #604. **Written:** 2026-12-14, against `main` @ `42d4687`.

**Answer with a, b or c.** If you want a paid tier, that is a second, separate yes — see §6.

---

## 1. The decision, in one sentence

> **Which of the three choices already saved on the board — Trade for Honey Drops, Trade for
> Honey, Open source — does the store open on: (a) none yet, keep it coming-soon, (b) open
> source only, which moves no money, or (c) open source plus paid Honey Drops on the
> existing sealed-recipe rail?**

---

## 2. What exists today, and must not break

The control is real and the choice is really saved. Nothing is listed and nothing is charged,
exactly as CR-11 promised.

- **The button:** "Sell this orchestration" with a "Coming soon" pill, on the board's top bar
  (`whiteboard.js:2210-2216`), in the selection bar (`:3039-3041`) and on an area's label
  (`:6469`). It opens a panel and lists nothing.
- **The three choices, in the person's words** (`SHARE_OPTIONS`, `whiteboard.js:6569-6573`):
  `drops` "Trade for Honey Drops — People pay a few Honey Drops each time they use it.";
  `honey` "Trade for Honey — People pay once in Honey for their own copy to keep.";
  `open` "Open source it — Free for everyone to use, learn from and build on."
- **The examples question:** "Can we show what it made?" — Yes/No (`:6630-6659`), with "Who it
  serves stays yours: it's left blank for whoever uses this" (`:6633-6634`).
- **Where it is saved:** on the **area card**, as `share` (`drops|honey|open`), `examples`
  (`yes|no`) and `shareAt` (`saveShare`, `whiteboard.js:6689-6691`), then saved with the
  whole board (`persist()` → `PUT /api/buzzy/whiteboards/:id`, `chat.nitro.ts:4116`).
- **The schema keeps those three fields**, so the choice survives the server's cleaner:
  `whiteboards.ts:86-88`. That is why "your choice is saved" is true.
- **The saved-state copy:** "Saved for when the store opens … When it opens, this one is ready
  to list" (`whiteboard.js:6664-6668`), and the same promise on the All options page
  (`options-data.js:132`).
- **Nothing server-side reads them.** `share` / `examples` / `shareAt` appear in
  `whiteboards.ts` and nowhere else in `src/` — no route, no listing, no charge. The claim
  "nothing is listed or charged yet" holds today, and any option below has to keep that true
  until the decision is taken.

**The one thing to protect:** a person who chose "Trade for Honey" on 2026-11-21 gave a
preference for a store that did not exist. Opening a store must not read that stored choice
as consent to publish. Whatever is decided, the first real listing needs a fresh confirm from
the person — the pattern already exists at `pageShare.ts:269-270` ("Nothing is shared until
you confirm", `code: "confirm_needed"`).

---

## 3. Stale premises in the ticket (found while checking the code)

1. **Only one of the three choices has a rail.** "Trade for Honey Drops" maps onto the sealed
   recipe marketplace: `listing.price_honey_drops` on the shelf (`docs/RECIPE-MARKETPLACE-PROTOCOL.md:83`,
   `:170`, "0 means free" `:176`), the metering order at `:215-249`, and the payout split
   `pricing.split_bp {author: 7000, platform: 3000}` (`:95`). **"Trade for Honey" maps onto
   nothing**: outside the saved choice (`whiteboards.ts:82`), the `sell` verb's choice
   (`boardPilot.ts:38`) and the voice vocabulary (`voiceTools.ts:86`), the word "Honey" is not
   a currency in this tree. There is no price field, no ledger, no protocol object. Answering
   "honey" today means **inventing a second currency**, which the ticket itself forbids
   ("do not create a parallel currency").
2. **"Open source" has no rail either, and it collides with the seal.** The marketplace is
   explicit: *"A recipe is bought, not inspected"* (`docs/RECIPE-SEAL.md:84`) — a shopper sees
   title, description, author, dates, price and the refusals, never the method. "Open source
   it — free for everyone to use, learn from and build on" promises the opposite. Publishing
   through the recipe rail (`POST /api/recipes/upload`, protocol `:288-317`) seals and signs a
   `method`, so it cannot be the open-source path. There is no unsealed listing type in the
   protocol at all.
3. **The paid half is not in this repository.** Listing, metering, quota and the 70/30 cost
   split live in `registry.ts` / `pipeline.ts` / `routes.ts` in the private repo
   (`docs/PRIVATE-MODULES.md`); this checkout stubs them and `/api/recipes*` answers
   `503 marketplace_disabled` (the build says so: "STUB BUILD — 2 module(s) stubbed"). So
   option (c) is a private-repo change plus a public hook — it cannot be a single PR here.
4. **A flow you saved is not a flow you listed.** Saving a selection as a recipe already works:
   `saveRecipeAs` (`whiteboard.js:8455`) → `POST /api/buzzy/board-recipes`
   (`chat.nitro.ts:4085`) → `buzzy_board_recipes` with `name` + `graph`
   (`boardRecipes.ts:147-169`), removable with `DELETE` (`:170`). It has **no price and no
   publish** — it is a private row. The gap between "saved" and "listed" is exactly the listing
   record that does not exist.
5. **Two small things in the saved path, worth fixing whichever option you pick.** `saveShare`
   defaults an unpicked choice to `"open"` (`sellPick || "open"`, `whiteboard.js:6689`), so an
   open-source store would list anything a person clicked through without choosing. And when
   the whole board is sold, `saveShare` wraps it in a new area **without** `snapshot()`
   (`:6682-6688` snapshots only when the area already exists) — that one path is not undoable.
6. **The catch-all is already written.** `search_inspiration` says in its own header:
   *"When the Orchestration Store opens, the orchestrations people open-source join it"*
   (`inspirationSearch.ts:17`), and `searchInspiration` is the function that would read them
   (`:58`). The open-source answer has a stated home; the other two do not.

---

## 4. The options

### (a) Keep it coming-soon

- **What changes:** nothing. Files: none. The panel, the three choices and the saved state stay
  exactly as they are.
- **User-visible:** "Saved for when the store opens" stays true. Nobody can list, buy or be
  charged.
- **Undo story:** not applicable; nothing moves. **Risk:** zero. **What you give up:** the
  people who already chose a term keep waiting, and the promise on the All options page keeps
  being a promise.

### (b) Open source only — no money (recommended)

A flow a person marked `open` becomes a listing anyone can find, free, and build on. No price,
no wallet, no ledger, no charge.

- **What changes:**
  - a listing record for a board area (public row: source board, area id, title, description,
    the graph, `shareAt`) — the new piece; nothing like it exists today;
  - a read path into `searchInspiration` (`inspirationSearch.ts:58`), as its header already
    says (`:17`);
  - the panel's saved state stops saying "coming soon" for `open` only, and the other two keep
    saying it (`whiteboard.js:6664-6668`);
  - a fresh confirm before the first publish (`pageShare.ts:269-270` pattern), so a stored
    `share` is not consent;
  - withdraw = delete the listing row, and clear `share` / `examples` / `shareAt` on the area.
- **User-visible risk:** someone's flow becomes readable by other people. That is the point of
  the choice, but it is irreversible in the sense that a copy may already have been taken — so
  it needs the confirm, and the "Who it serves stays yours" rule (`whiteboard.js:6633-6634`)
  must be enforced server-side, not just printed. Second risk: an open-source listing is *not*
  sealed, so it must never be presented as one (no seal badge, no `verify` tier promise).
- **Undo story:** withdraw a listing → row deleted, choice fields cleared, one `snapshot()`,
  Ctrl/⌘+Z on the board. Copies already opened by others cannot be recalled — say so in the
  confirm, in those words.
- **Why it is the cheapest real opening:** it needs no money decision, no private-repo change,
  and no second currency. It also does not touch the seal: it defines an orchestration listing
  as *the graph*, which the board already produces and `/api/buzzy/board-recipes` already
  stores (`boardRecipes.ts:147-169`).

### (c) Open source plus paid Honey Drops, on the existing sealed rail

Paid listings are sealed recipes: a buyer pays Drops, gets a licence, runs it, the method never
leaves the server.

- **What changes:** everything in (b), plus price, charge and payout on the existing rail —
  `POST /api/recipes/upload` with `priceHoneyDrops` (whole Drops, 0–100000,
  `invalid_price`; protocol `:315`), the metering order (`:215-249`), and the 70/30 split
  (`:95`) in the private `registry.ts`. A board flow has no `method` — the upload requires
  `basis`, `discovery` (≥2), `boundary`, `checklist`, `outputContract` (`:288-305`) — so the
  person has to answer the recipe questions the Publish page already asks
  (`options-data.js:402-405`), or the store cannot seal it.
- **User-visible risk:** money. A wrong price, a charge that stands after a failure, a payout
  that never arrives. The rail already handles the hard cases — idempotency replay before any
  charge, one atomic reservation, release when the bundle or ledger row cannot be written
  (protocol `:215-249`) — but that code is private and stubbed here, so it cannot be tested
  from this repository.
- **Undo story:** a charge is reversed on the ledger, not by an Undo button. A listing is
  withdrawn by revoking the bundle (`410 bundle_revoked`, protocol `:180`), which also stops
  the free oracle (`:206`). The author's earned Drops are a separate accounting question —
  decide it before the first sale, not after.
- **Blocked without a second yes:** see §6.

**"Trade for Honey" is not an option in any of the above.** It is the one saved choice with no
rail, and building one is a new currency — a bigger decision than this ticket. If you want it,
say so and it gets its own memo.

---

## 5. What opening would require

| Piece | Exists today? | Where | Touches money? |
|---|---|---|---|
| **Listing** (a row that says "this flow is offered") | **No.** The choice sits on the area card; nothing server-side reads it | `whiteboards.ts:86-88`, `whiteboard.js:6689-6691` | No |
| **Price** | **Yes, for sealed recipes only.** `price_honey_drops`, 0–100000 whole Drops | protocol `:83`, `:176`, `:315`; Publish page `options-data.js:404` | **Yes** |
| **Charge** | **Yes, for sealed recipes only.** Idempotency → one atomic reservation → release on failure | protocol `:215-249` | **Yes** |
| **Payout** | **Yes, for sealed recipes only.** `split_bp` 70/30 in the signed manifest; the ledger arithmetic is private | protocol `:95`, `:413`; wallet "Your recipes, and how they are doing" / "Sales ledger" `options-data.js:397-398` | **Yes** |
| **Public publish** | **Yes, two patterns.** Page sharing waits for `confirm: true`; a recipe is a signed bundle on the public shelf | `pageShare.ts:269-270`; protocol `:157-176` | No — it is a **privacy** confirm |
| **Examples** | **The choice is saved** (`area.examples`); the shelf shows no per-flow examples, and a description that reproduces the method is refused (`422 shelf_copy_collides`, protocol `:310`) | `whiteboard.js:6630-6659`, `:6690` | No — **privacy** |
| **Withdraw** | **Yes for recipes** (`410 bundle_revoked`); for a board flow it is deleting the listing row + clearing three fields | protocol `:180`; `whiteboards.ts:86-88` | No |

---

## 6. The second, separate approval

**Price, charge and payout touch money. They need their own yes, separate from this one** —
answering (c) is not that yes.

- If you answer **(a)** or **(b)**: no money decision is needed, and nothing in this ticket may
  debit, credit or price anything.
- If you answer **(c)**: the price rule, the charge rule and the split need a second approval,
  in writing, before a single listing goes live. Until then a paid listing can be *saved* but
  not *offered*, and the panel keeps saying "coming soon" for `drops` and `honey`.

Note what kind of money this is today: the All options page states Honey Drops are play money —
*"Nothing can be bought with real money and nothing can leave the site"* (`options-data.js:396`).
If that is still true, the second approval is about a closed ledger, not about taking payments.
If it is no longer true, that is a third decision, and it is not in this ticket.

---

## 7. Recommendation

**Answer (b), open source only.**

Because it is the one saved choice that needs no money approval and no private-repo change, it
is already promised a home in `search_inspiration` (`inspirationSearch.ts:17`), and it can be
built as "publish the graph" — which is what the board already produces and
`buzzy_board_recipes` already stores — without inventing a listing type that lies about being
sealed. Then take (c) as a second, separately-approved phase, priced on the rail that already
exists, and leave "Trade for Honey" alone until someone decides a second currency is worth it.

---

## 8. No code was written

**The ticket forbids implementation until the decision is made** ("Do not implement listing,
charging, payout, or public publish until Shane decides"), so this branch contains two memos
under `docs/decisions/` plus the `README.md` index beside them — three files, no product code,
no route, no schema, no migration,
no price. The coming-soon flow is untouched: the three choices, the examples question and the
saved `share` / `examples` / `shareAt` fields behave exactly as they did on `42d4687`.
