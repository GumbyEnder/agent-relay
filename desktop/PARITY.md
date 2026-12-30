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
- **CR-8, increment 3 (branch `cr8/increment-3-nav-sync`, awaiting stamp):** the raw
  `public/buzzy/talk.html` now says what the served page says. The `<nav>` interior is
  byte-identical to NAV_ROW in `src/lib/buzzy/pages.nitro.ts` (12 links + the blank
  account link, "Honey", no `target="_blank"`), and the inline active-section script —
  which sits OUTSIDE the replaced `<nav>` and is served verbatim — is web main's
  segment-naming block byte for byte: the page's segment names its anchor and a link
  that does not exist lights nothing. The old script defaulted every route it did not
  name to Library. `desktop/smoke.mjs` check 9 evaluates the SERVED bytes (the inline
  script and nav.js's own `section()`+toggle) against the served row with a stub DOM:
  on the pre-fix packaged tree it fails with `lights ["library"] on /buzzy/studio`
  (exit 1); on this tree smoke passes 9/9. Register: `nav.canonical` desktop evidence
  pins `pages.nitro.ts#NAV_ROW` + the synced `talk.html#bzNav` + the smoke;
  `generation.music` desktop evidence adds the `studio.nitro.ts` port;
  `distribution.download` pins `download.html#bzNav`; the web `index.html` page claims
  became `library` (web has `library.html`, no `index.html`) and the stale
  `/api/buzzy/search-status` route claim is gone. Gate: 83 → 79 to resolve, zero
  evidence contradictions; the remainder is the migration/route-family backlog plus
  this machine's stale wine-install bundle line. Remaining raw-vs-web differences,
  kept deliberately: web's row has an `Orchestrate` anchor (this line has no
  `orchestrate.html`) and orders `Planner` after Recipes; this row orders it after
  Download. No dead link was added for either.
- **390px bar height, CLOSED 2026-12-29** (`scripts/measure-390.mjs`, staged
  build vs beezilla.net, 390×844): the 222-vs-199 px gap is gone — **HEADER GAP
  0 px, NAV GAP 0 px, 0 horizontal overflow**, and the same holds at 360, 430,
  768, 1280 and 1920 (67 px both at desktop widths). The Nov 23 diagnosis ("an
  extra header row") and the Dec 29 guess (page-level CSS drift in talk.html's
  header styling) both failed to reproduce: talk.html's header rules are
  near-identical on both lines. The 23 px lived in the chrome nav.js injects —
  the header's inline padding (12/8 px vs web's 6/4), the phone brand row
  (`.4rem` row gaps + `.35rem` block padding vs web's `.1rem`/none), the 26 px
  face (web's phone rule grows it to 32 px), and a flex-wrap identity cluster
  (web's phone grid puts the account link at 29 px, desktop's at 20). Ported
  web main's phone chrome geometry into this line's `nav.js` (the `#bzNav` row
  itself was untouched — it measured identical); `scripts/probe-390-structure.mjs`
  now dumps matching block heights on both surfaces (face 32, account link 29).
- **CR-8 follow-up, studio's active-section script (2026-12-29):** `studio.html`
  was the one nav page the §1 sweep missed — it carried no inline
  active-section script after the `</nav>`, so `desktop/smoke.mjs` check 9's
  per-page matrix failed on `/buzzy/studio` ("lights []"). The reference block
  is now ported byte-for-byte (grep-level equal to the other pages), and the
  matrix's `/buzzy/orchestrate` case is dropped on this line: there is no
  `orchestrate.html` here (deliberate, per the bullet above), the route 404s,
  and there is no served page whose script could light anything. Smoke is 9/9.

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
