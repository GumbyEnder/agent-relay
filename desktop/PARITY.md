# BeeZilla desktop and hosted parity

Updated 2026-12-30 on `feat/desktop-web-catchup` (merge of `github/main` into the `feat/local-runtime` line, desktop version stays `0.3.8`).

Desktop runs the **same** Nitro server orchestration, page templates, `talk.html` + `voice-stage.js` / `live-voice.js` client, `nav.js` / `nav.css` and 35-tool chat registry as `github/main`, on an embedded local PGlite runtime instead of Railway Postgres. The live, evidence-checked register is `docs/parity/functions.json`, verified by `node scripts/parity-check.mjs --web <main-tree> --desktop <tree>`.

## Verified parity numbers (this tree vs `github/main` 9e81117c)

- Pages: `web-only` **0**, `desktop-only` **0** (`PAGES` includes main's pages plus `settings`; `settings` is `STANDALONE` so it renders chrome-free, matching main's standalone Settings).
- API route families: `web-only` **0**, `desktop-only` **0**.
- Migrations: `web-only` **0** (all 99 of main's present, through `0106_buzzy_voice_takes.sql`); `desktop-only` **1** (`0055_local_graph_revisions.sql`, declared in the register, same table shape as `0063_buzzy_graph_revisions.sql` and idempotent backfill).
- Chat tool registry: **35 tools** (`toolRegistry.ts` policies match main — previously 10 on the unmerged `feat/local-runtime` line).
- Behaviour markers (`parity-check.mjs`): canonical `#bzNav` row, persisted Listen mode, recorder/ASR client + server transcription and asset shelf all match main; `speechSynthesis` count in `talk.html` is **0** (one-voice rule).
- `/buzzy/library` serves main's real `public/buzzy/library.html` (verified 200 on packaged build), not the old app-shell `index.html` shim. Legacy `/buzzy/graph` 301s to `/buzzy/orchestrate` (same as main).

## What is intentionally different on local runtime

| Area | Local runtime (`BZ_RUNTIME=local`) | Hosted `main` |
|---|---|---|
| Bind address | `127.0.0.1` only, ephemeral loopback port, per-launch `BZ_LOCAL_TOKEN` bearer required (`local-owner.ts`). With no/wrong bearer, session is `null` — never another user's session. `host-router.nitro.ts` still runs in the middleware chain (harmless on a single origin). | Public HTTPS on Railway (`agent-relay` / `beezilla-web`), Better Auth sessions + magic link. |
| Identity | Single local owner `local_owner` (`src/lib/local-owner.ts`), name/email from `identity.json` via shell env (`BZ_LOCAL_OWNER_NAME` / `BZ_LOCAL_OWNER_EMAIL`), upserted into PGlite `"user"`. Connecting a BeeZilla cloud account mints managed inference tokens; local requests authenticate with the launch bearer. | Email/magic-link accounts, multi-user isolation per `user_id`. |
| Database | PGlite in `BZ_DATA_DIR` on disk (`pgliteDataDir` in `src/lib/db.ts`), with `Sql.transaction` support. `_migrations` tracks full filename (survives install-dir moves and rejects duplicate filenames before applying). | Postgres on Railway via `scripts/migrate.mjs` and Neon SQL. |
| Inference keys | Managed path uses short-lived capability tokens minted against the cloud session (renewed by the shell in a hidden window); BYOK keys stay in the local settings store. | Server holds provider/gateway keys (`BZ_CHAT_KEY`, etc.). |
| `/buzzy/settings` | Chrome-free Settings dialog opened by Electron (`openSettings` → `/buzzy/settings`) with the local bridge IPC (BYOK keys, managed account refresh/logout, logs, update status + Download / Restart-and-install buttons). Main also lists `settings` in `PAGES` and `STANDALONE`. | `settings` page served chrome-free, without Electron IPC bridges. |
| Updates | `electron-updater` against the fixed `desktop-channel` `latest.yml` generic feed: `autoDownload = false`, `autoInstallOnAppQuit = false` (button-only install, #785/#840), payload cache redirected under `%APPDATA%\BeeZilla` (#785), 25s check timeout and epoch-guarded late-event ignore (#962), failed manual check shows "Could not check for updates." via `update-guard.mjs` (#969). Local runtime disables auto-updates unless `BZ_ENABLE_UPDATES=1`. | Redeploys. |

## Verification on this branch

- `npx tsc -p tsconfig.json --noEmit` — clean.
- `npm run build` (with `BZ_PRIVATE_LOCAL_PATH` pinned to `private.lock.json`) — clean; postbuild copies `pglite.data`/`pglite.wasm`/`initdb.wasm` into `.output/server/_libs` (sha256 verified) and moves 28 page templates into `.output/server/pages`.
- Offline PGlite upgrade test (`scripts/test-desktop-db-upgrade.mjs`): real `desktop-v0.3.7` store seeded at 59 migrations → upgraded to all 100 migrations → restart; original ledger timestamps and authored snapshots preserved, duplicate filename collision rejected before running any new migration. Graph store regression (`scripts/test-desktop-graph-history.mjs`): rollback, concurrent versions, 50-cap, cross-owner refusal all pass.
- Packaged smoke (`electron-builder --dir --publish never` then `node desktop/smoke.mjs`): **9/9** HTTP/chrome checks plus 5/5 embedded graph-store tests.

## Verify without publishing

Follow the steps in [desktop CI](../.github/workflows/desktop.yml): stage with a **test-only** publisher fixture (`BZ_RECIPE_PUBLISHER_FILE=/tmp/ci-publishers.json node desktop/dist.mjs stage`), `npm install --prefix desktop --no-audit --no-fund`, `./node_modules/.bin/electron-builder --dir --publish never`, then `node desktop/smoke.mjs` (under `xvfb-run -a` on headless Linux). `desktop/dist.mjs all` builds a Windows installer and must never be pointed at `desktop-channel` from a review branch.
