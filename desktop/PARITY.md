# BeeZilla desktop and hosted parity

This file describes the desktop review based on the Windows 0.3.7 source. Hosted main and the desktop package have different release paths. A shared page or navigation link doesn't establish that its underlying feature works offline.

## What's shared and what differs

| Area | Desktop behavior |
|---|---|
| Site address | The desktop runtime serves its app on loopback. Hosted BeeZilla, Dev Boards and other sites use separate host routing. Connecting an account targets BeeZilla at `beezilla.net/buzzy/login` by default, not Dev Boards. |
| Signing in | The app uses a local profile and can open BeeZilla sign-in. The optional browser approval route is session-only. First-time email-only pairing also requires the separate hosted login change. Successful local fixtures are not proof of real account sign-in. |
| Inference | Managed inference uses a short-lived gateway credential, not the hosted provider's key. An owner can separately configure their own key. Local pages do not make managed inference available offline. |
| Settings | Desktop owns the local settings, logs and microphone bridge. Managed sign-in, an own key and unsaved edits have separate status. No extra Save is required after a confirmed connection. |
| Updates | A hosted deployment doesn't update an installed desktop copy. Desktop checks the configured release feed, downloads only on request and installs a downloaded update through **Restart and install**. A failed check is not confirmation that the app is current. |
| Navigation | The desktop page renderer supplies the canonical row in `src/lib/buzzy/pages.nitro.ts`. Packaged smoke checks the served links and pages. It does not test every account, billing, file or provider feature behind those links. |
| Local drafts and history | Library and Orchestrate work with local drafts. The desktop revision viewer does not restore or run a revision. It is not the complete hosted workflow editor. |
| Voice | Desktop and hosted voice have different playback paths. Use the review notes for the specific behavior and checks on each route; don't copy hosted provider or permission behavior blindly. |

## Code and database boundaries

| Surface | Web (`main`) | Desktop | Why |
|---|---|---|---|
| Host routing — `product-hosts`, `host-router`, `lane-rules` | one deployment serves `app.devboards.ai`, `beezilla.net` and per-host rules | absent | The desktop serves exactly one origin: `127.0.0.1:<ephemeral>`. Host routing exists to disambiguate tenants on one socket; a local single-tenant runtime has nothing to disambiguate. If a desktop build ever needs a second host, revisit this. |
| Sign-in — `login.html`, popup auth server | browser popup, session cookie set by the site | `identity.json` + local owner injected as env (`BZ_LOCAL_OWNER_NAME`/`EMAIL`) | There is no browser window to open and no cookie jar to share. The desktop proves identity by holding the account's inference token; the local runtime trusts its own file. |
| Managed inference | server holds the provider key and calls it directly | short-lived capability token (`bz1.…`), spent at the gateway | The hard rule: a provider key never lands on a user's machine. |
| `/buzzy/settings` | 404 — the page needs the local bridge | present | The desktop *is* the bridge: it owns the key store, the logs and the microphone. |
| Updates | redeploy | `electron-updater` (`autoDownload: false`) against the fixed `desktop-channel` release feed — a generic provider, not GitHub's `releases/latest`, which cannot serve a channel tag; payload lands under `%APPDATA%\BeeZilla`, never the install dir | Different delivery mechanism, same guarantee: the user runs current code. |
| Art gateway flag | `BZ_CHAT_KEY` on the server | `BZ_IMAGE_VIA_GATEWAY` + token | Same capability, no key on the machine. |

- Preserve the shared intent, access and entitlement rules. Test desktop behavior through its local entry point rather than assuming equivalent UI means equivalent permissions.
- Desktop `migrations/0055_local_graph_revisions.sql` is a local extension. Hosted main uses `0055_stale_sweep_backfill.sql` and has separate graph history in `0063_buzzy_graph_revisions.sql`. Both migrators record the full filename, not the numeric prefix. That does not make the SQL interchangeable. Don't renumber an applied migration, run desktop migrations against hosted data, or port approval and run state by guessing.
- The desktop history migration preserves an existing authored head. It cannot reconstruct unsaved or missing versions.
- Keep review-only patches and test fixtures separate from installer, update feed, and website publication.

## Verify without publishing

Use the version-pinned dependency steps from [desktop CI](../.github/workflows/desktop.yml). It runs on eligible pushes to main or `feat/**`, matching pull requests, or manual dispatch; it is not attached to every review branch. The workflow stages the runtime with a **test-only** publisher fixture, packages a directory with `--publish never`, and exercises that staged runtime with `node desktop/smoke.mjs`. `desktop/dist.mjs all` creates a local Windows installer and must not substitute for the directory-only smoke test. Never use the test publisher fixture for a release.

## Known open parity work

Tracked as issues, not as this document:

- #290 art/sketch surface — **now ported** (see below), keep an eye on `art.ts`.
- #291 this document (closes when the parity gate reads it).
- #292 Library card job titles — **fixed** by the assets join in 0.3.0.
- **CR-8, the nav slice (done on this branch):** the chrome is web main's chrome, not a
  lookalike — `public/buzzy/nav.js` is byte-identical to what beezilla.net serves
  (135,298 B, md5 35613e333dc6b6db1ebf3cccab063f5e), `nav.css` is web's, and
  `src/lib/buzzy/pages.nitro.ts` writes NAV_ROW once and substitutes it into every page
  (plus the nav.js/nav.css links). `desktop/smoke.mjs` now fails if the served row is
  not the eleven links in web order. Before: eight or ten hand-written anchors, order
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
npx tsx scripts/test-desktop-update-line.ts     # #289 update-wiring acceptance (runs in `npm run test:ci`)
```

CI (`.github/workflows/desktop.yml`) runs the smoke test on every push or pull
request that touches `desktop/`, `src/lib/buzzy/`, `public/buzzy/`, `scripts/`,
`migrations/` or the workflow itself; `.github/workflows/ci.yml` runs
`npm run test:ci` — which includes `scripts/test-desktop-update-line.ts`, the
#289 update-wiring acceptance — on every pull request.

The [desktop review notes](../docs/beezilla-desktop-parity-release-notes.md) list exact build results and unverified checks. The unpacked Windows tests use disposable profiles, synthetic requests and disabled updates. They do not verify a signed installer, a real-account login, a desktop upgrade, or a physical screen reader.
