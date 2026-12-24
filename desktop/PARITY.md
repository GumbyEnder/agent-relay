# Desktop ↔ web parity — what is shared, what is deliberately different

The desktop branch (`feat/local-runtime`) and `main` are the same product with two
runtimes underneath. Most divergence so far has not been a decision, it was drift —
so this file is the decision, and the parity gate should read it rather than
guessing.

## Rule

A surface is **in parity** when the desktop either runs the same code as `main`, or
has a written, deliberate difference in this file. Anything else is drift and
should fail the gate.

## Deliberately different (and why)

| Surface | Web (`main`) | Desktop | Why |
|---|---|---|---|
| Host routing — `product-hosts`, `host-router`, `lane-rules` | one deployment serves `app.devboards.ai`, `beezilla.net` and per-host rules | the same files since 2026-12-24, and they let everything on loopback through | The desktop serves exactly one origin: `127.0.0.1:<ephemeral>`. Host routing exists to disambiguate tenants on one socket; a local single-tenant runtime has nothing to disambiguate. If a desktop build ever needs a second host, revisit this. |
| Sign-in — `login.html`, popup auth server | browser popup, session cookie set by the site | `identity.json` + local owner injected as env (`BZ_LOCAL_OWNER_NAME`/`EMAIL`) | There is no browser window to open and no cookie jar to share. The desktop proves identity by holding the account's inference token; the local runtime trusts its own file. |
| Managed inference | server holds the provider key and calls it directly | short-lived capability token (`bz1.…`), spent at the gateway | The hard rule: a provider key never lands on a user's machine. |
| `/buzzy/settings` | 404 — the page needs the local bridge | present: `pages.nitro.ts` adds it when `BZ_RUNTIME=local` | The desktop *is* the bridge: it owns the key store, the logs and the microphone. |
| Updates | redeploy | `electron-updater` against GitHub releases | Different delivery mechanism, same guarantee: the user runs current code. |
| Plan limits on chat, music and pictures — `entitlements.ts` `checkQuota` | counted against the account's plan | chat and music are not counted here, pictures only on the BeeZilla account | This database knows one person, who would be "free" for ever. The account's plan is kept at the gateway, which every call with its pass goes through, so this is no way around billing. A key of their own has limits of its own. A picture goes through the gateway as an ordinary call, so its limit stays here. The menu shows no plan rather than a wrong one. |
| Analytics (`openpanel`) in the pages | in every page | never | What somebody does on their own computer is theirs. |
| Speech in Talk | the browser's own recogniser where it works | always records and sends the clip to our transcriber | Electron has the recogniser's name but not its service: the microphone would die silently. |
| Log out, Sign in to BeeZilla in the account menu | ends the session | lets go of, or gets, the account's pass (`window.beezilla.account`) | There is no session to end; the name would come straight back. |
| Recipe cache — `/api/recipes/local` | 404 | `recipe-seal/local.nitro.ts` | A local install keeps recipes it checked against the build's own publishers. The marketplace's handler is a private module. |
| Art gateway flag | `BZ_CHAT_KEY` on the server | `BZ_IMAGE_VIA_GATEWAY` + token | Same capability, no key on the machine. |

## Must be identical (drift here is a bug)

- `src/lib/buzzy/toolRegistry.ts` — the tool surface the model is offered.
- `src/lib/buzzy/server.ts` — the chat loop, music/art pre-passes, and the rule that
  a reply may not claim an artifact that does not exist.
- `src/lib/buzzy/intent.ts` — what counts as a draft, a music request, an execute
  command.
- `src/lib/buzzy/entitlements.ts` + the gateway gates — plan, model allowlist,
  rolling-24h quota, revocation. A cheap desktop would be a way around billing.
- `public/buzzy/*.html` pages and the canonical nav.
- `migrations/*` up to the highest applied number; the desktop must never invent a
  number `main` has not used.

## The Hive (issue #874)

Since the merge of 2026-12-24 the Hive, the advocate, approvals, skills, the safety check, getting started
and their pages are here with the same code as on the website. How they work: `docs/beezilla/HIVE.md`.
Guarded by `scripts/test-sweep-this-computer.ts`.

**The same on both:** what is asked before anything leaves and the standing answers, how a trade goes, what may be
in a card, the screens, the safety check only with the person's permission, the migrations (`0110`–`0112`).

**Different on a computer, on purpose:**

| What | On a computer | Why |
|---|---|---|
| The Hive itself, `/api/hive/v1`, and its counter | 404 `not_here`, and keys for other agents are made on the website | A computer is a guest at the network's one Hive (`BZ_HIVE_URL`, else `BZ_CLOUD_URL`, else app.beezilla.net). It never serves one. |
| Who it is | the key it got when it was linked (`/buzzy/cloud`), which only the counter ever sees | Being connected for AI use is not enough: that is a pass for the gateway. A computer that isn't linked is told so on the Hive's page. |
| Which AI thinks | `thisComputer.ts`: a key of their own, or the account's pass | It reaches the runtime as `BZ_CHAT_KEY`, not as a row in the database. |
| The share | with a key of their own: a part of what *their* plan holds (`ownPlan.ts`). With the account: counted on the free plan, the least it can be | The account's plan isn't known here. |
| Generous | all 20 points are theirs | The pool is on the website, and nobody's own AI use may be passed on. |
| Sharing a board with others | says that it isn't there | There is nobody else in this database. |
| The one-time keys, passes and Honey Drops in the database | sealed with this computer's own secret, `seal.key` beside the data; on a Linux server one made from its key in `/etc/beezilla`, so a backup without the secrets doesn't open them (`BZ_KEY_SEAL_SECRET` wins over both) | The website's secret is not on anybody's computer. Without it they can't be opened: link again, and what lay in the purse is gone. |

**What it can't do as well as the website:** BeeZilla works by itself only while the app runs. In the Windows app the
account's pass lasts 15 minutes and a new one comes only when the person writes to BeeZilla or starts the app, so in
between it can't think. Each new pass restarts the runtime, and a start counts as a turn, so something happens each time.
With a key of their own, and on a Linux server (its gateway renews the pass), it works the whole time.

## Known open parity work

Tracked as issues, not as this document:

- #290 art/sketch surface — **now ported** (see below), keep an eye on `art.ts`.
- #291 this document (closes when the parity gate reads it).
- #292 Library card job titles — **fixed** by the assets join in 0.3.0.
- **The merge of 2026-12-24** (main plus the Hive, 813 commits) has not been built, packaged or started yet: it was made
  where neither the packages nor a browser were. Before a release: this line's CI, then `desktop/smoke.mjs` on a packaged tree, the
  Windows app over an existing 0.3.7 database (40 migrations run at its first start), and a microphone.
- main moved the shell from Electron 32 to 42 (#573). This line takes that, and hasn't run on it.
- Getting started isn't shown by itself in the app: the window opens on Talk. It is in the account menu and the gear.
- **CR-8, the nav slice (done on this branch):** the chrome is web main's chrome, not a
  lookalike — `public/buzzy/nav.js` was byte-identical to what beezilla.net served
  then, and is main's plus the two buttons above since 2026-12-24, `nav.css` is web's, and
  `src/lib/buzzy/pages.nitro.ts` writes NAV_ROW once and substitutes it into every page
  (plus the nav.js/nav.css links). `desktop/smoke.mjs` now fails if the served row is
  not nav.js's own links in their order. Before: eight or ten hand-written anchors, order
  Talk / Capabilities / Sketch / Memory / Experts / Recipes / Honey Drops / Publish,
  `target="_blank"` on Library, literal "Sign in".
- **CR-8, the two pages the row names (done on this branch):** `public/buzzy/studio.html`
  and `public/buzzy/download.html` are web main's bytes, `chat.js` is web main's, and
  `src/lib/buzzy/studio.ts` + `studio.nitro.ts` are ported with the `/api/buzzy/studio`
  route listed before the `/api/buzzy/**` catch-all in `vite.config.ts`. Migration
  `0054_buzzy_music_edits.sql` keeps web's number (the desktop must never invent one).
  `desktop/smoke.mjs` now follows every `#bzNav` href and fails if any answers
  non-200 or renders without the nav, so a link the row inherits from the website
  cannot 404 here unnoticed.

## Verifying

```bash
npm run build && node desktop/smoke.mjs        # packaged runtime serves
node desktop/dist.mjs all                       # installer + update manifest
```

CI (`.github/workflows/desktop.yml`) runs the smoke test on every push that touches
`desktop/`, `src/lib/buzzy/`, `public/buzzy/` or `migrations/`.
