# BeeZilla desktop and hosted parity

What each BeeZilla feature does inside the app: [docs/beezilla/DESKTOP-APP.md](../docs/beezilla/DESKTOP-APP.md).

This file describes the desktop review based on the Windows 0.3.7 source. Hosted main and the desktop package have different release paths. A shared page or navigation link doesn't establish that its underlying feature works offline.

## What's shared and what differs

| Area | Desktop behavior |
|---|---|
| Site address | The desktop runtime serves its app on loopback. Hosted BeeZilla, Dev Boards and other sites use separate host routing. Connecting an account targets BeeZilla at `beezilla.net/buzzy/login` by default, not Dev Boards. |
| Signing in | The app uses a local profile and can open BeeZilla sign-in. The optional browser approval route is session-only. First-time email-only pairing also requires the separate hosted login change. Successful local fixtures are not proof of real account sign-in. |
| Inference | Managed inference uses a short-lived gateway credential, not the hosted provider's key. An owner can separately configure their own key. Local pages do not make managed inference available offline. |
| Settings | Desktop owns the local settings, logs and microphone bridge. Managed sign-in, an own key and unsaved edits have separate status. No extra Save is required after a confirmed connection. |
| Pages | The app serves the website's pages. What only the app has hangs on its bridge (`window.beezilla`): the account menu and the gear connect or disconnect the BeeZilla account and lead to the app's Settings window, an expired sign-in is renewed once and the turn sent again, dictation always records, and the Library previews a CSV. The installer's page and the website's sign-in pages are left out (`BZ_RUNTIME=local`, `src/lib/buzzy/pages.nitro.ts`). |
| Links | `desktop/links.mjs`: BeeZilla's own pages and files open in a window of the app, the web and mail in the person's own programs, anything else nowhere. |
| Updates | A hosted deployment doesn't update an installed desktop copy. Desktop checks the configured release feed, downloads only on request and installs a downloaded update through **Restart and install**. A failed check is not confirmation that the app is current. |
| Navigation | The desktop page renderer supplies the canonical row in `src/lib/buzzy/pages.nitro.ts`. Packaged smoke checks the served links and pages. It does not test every account, billing, file or provider feature behind those links. |
| Local drafts and history | Library and Orchestrate work with local drafts. Orchestrate is the website's editor with its list of versions; the older workflow page and its read-only viewer are gone. |
| Voice | Talk is the website's page. The app's window has the browser's speech recogniser but no service behind it, so the app records and `/api/buzzy/transcribe` writes the words out. |

## The Hive

The Hive, the advocate, approvals, skills, the safety check, getting started and their pages are the website's code
(issue #874). How they work: [docs/beezilla/HIVE.md](../docs/beezilla/HIVE.md). Guarded by `scripts/test-sweep-this-computer.ts`.

**The same on both:** what is asked before anything leaves and the standing answers, how a trade goes, what may be
in a card, the screens, the safety check only with the person's permission, the migrations (`0110`–`0112`), and
Honey Drops switched off unless `BZ_HIVE_HONEY=on`.

**Different on a computer, on purpose:**

| What | On a computer | Why |
|---|---|---|
| The Hive itself, `/api/hive/v1`, and its counter | 404 `not_here`, and keys for other agents are made on the website | A computer is a guest at the network's one Hive (`BZ_HIVE_URL`, else `BZ_CLOUD_URL`, else the website). It never serves one. |
| Who it is | the key it got when it was linked (`/buzzy/cloud`), which only the counter ever sees | Being connected for AI use is not enough: that is a pass for the gateway. A computer that isn't linked is told so on the Hive's page. |
| Which AI thinks | `thisComputer.ts`: a key of their own, or the account's pass | It reaches the runtime as `BZ_CHAT_KEY`, not as a row in the database. |
| The share | with a key of their own: a part of what *their* plan holds (`ownPlan.ts`). With the account: counted on the free plan, the least it can be | The account's plan isn't known here. |
| Generous | all 20 points are theirs | The pool is on the website, and nobody's own AI use may be passed on. |
| Sharing a board with others | says that it isn't there, and where it is | There is nobody else in this database. |
| The one-time keys and passes in the database | sealed with this computer's own secret, `key-seal` beside the data; on a Linux server with a secret made from the server's key | The website's secret is not on anybody's computer. Without that file they can't be opened: link again. So it belongs in every backup of the data. |

**What it can't do as well as the website:** BeeZilla works by itself only while the app runs. In the desktop app the
account's pass lasts 15 minutes and a new one comes only when the person writes to BeeZilla or starts the app, so in
between it can't think. Each new pass restarts the runtime, and a start counts as a turn, so something happens each time.
With a key of their own, and on a Linux server (its gateway renews the pass), it works the whole time.

## Code and database boundaries

- Preserve the shared intent, access and entitlement rules. Test desktop behavior through its local entry point rather than assuming equivalent UI means equivalent permissions.
- One `migrations/` folder serves both. Two files belong to one side: `scripts/migrate.mjs` never runs `0055_local_graph_revisions.sql` on the website's database, and in the app `src/lib/db.ts` records `0055_stale_sweep_backfill.sql`, a repair of the website's own board, without running it. Graph history has one table shape on both (`0063_buzzy_graph_revisions.sql`). Never rename or edit a file an installed app has run: `scripts/test-sweep-desktop-upgrade.ts` lists them, and opens the databases of older apps to prove they come up to date in place.
- PGlite stays on 0.5.x (Postgres 18) until there is a way to carry an installed app's data folder over: 0.6.0 is Postgres 19 and cannot open it.
- The desktop history migration preserves an existing authored head. It cannot reconstruct unsaved or missing versions.
- Keep review-only patches and test fixtures separate from installer, update feed, and website publication.

## Verify without publishing

Use the version-pinned dependency steps from [desktop CI](../.github/workflows/desktop.yml). It runs on eligible pushes to main or `feat/**`, matching pull requests, or manual dispatch; it is not attached to every review branch. The workflow stages the runtime with a **test-only** publisher fixture, packages a directory with `--publish never`, and exercises that staged runtime with `node desktop/smoke.mjs`. `desktop/dist.mjs all` creates a local Windows installer and must not substitute for the directory-only smoke test. Never use the test publisher fixture for a release.

`desktop/smoke.mjs` ends with two scripts that use the packaged app as a person would, without calling any AI: `smoke-features.mjs` (first start to last, Lockdown, what the Hive says on a computer, keys, a crash, a folder with 0.3.7's schema) and `smoke-window.mjs` (the window itself, with small pictures in the log between `BEGIN PICTURE` and `END PICTURE`). What still takes a person at a real PC or Mac, and how to run a branch there without publishing: [the test sheet](../docs/beezilla/DESKTOP-TEST-SHEET.md).

The [desktop review notes](../docs/beezilla-desktop-parity-release-notes.md) list exact build results and unverified checks. The unpacked Windows tests use disposable profiles, synthetic requests and disabled updates. They do not verify a signed installer, a real-account login, a desktop upgrade, or a physical screen reader.
