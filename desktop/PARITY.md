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

- Preserve the shared intent, access and entitlement rules. Test desktop behavior through its local entry point rather than assuming equivalent UI means equivalent permissions.
- Desktop `migrations/0055_local_graph_revisions.sql` is a local extension. Hosted main uses `0055_stale_sweep_backfill.sql` and has separate graph history in `0063_buzzy_graph_revisions.sql`. Both migrators record the full filename, not the numeric prefix. That does not make the SQL interchangeable. Don't renumber an applied migration, run desktop migrations against hosted data, or port approval and run state by guessing.
- The desktop history migration preserves an existing authored head. It cannot reconstruct unsaved or missing versions.
- Keep review-only patches and test fixtures separate from installer, update feed, and website publication.

## Verify without publishing

Use the version-pinned dependency steps from [desktop CI](../.github/workflows/desktop.yml). It runs on eligible pushes to main or `feat/**`, matching pull requests, or manual dispatch; it is not attached to every review branch. The workflow stages the runtime with a **test-only** publisher fixture, packages a directory with `--publish never`, and exercises that staged runtime with `node desktop/smoke.mjs`. `desktop/dist.mjs all` creates a local Windows installer and must not substitute for the directory-only smoke test. Never use the test publisher fixture for a release.

The [desktop review notes](../docs/beezilla-desktop-parity-release-notes.md) list exact build results and unverified checks. The unpacked Windows tests use disposable profiles, synthetic requests and disabled updates. They do not verify a signed installer, a real-account login, a desktop upgrade, or a physical screen reader.
