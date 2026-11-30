# This computer and the cloud

The manual for how BeeZilla moves things between the website (the cloud) and the BeeZilla app on
a person's computer. The decision and the owner's words: `docs/decisions/the-cloud-comes-down-this-computer-stays.md`.

## The rule in one breath

The cloud comes down to a linked computer by itself; what is made on the computer stays there
until the person pushes it, and only their yes pushes it. Nothing on the computer is deleted or
written over by what comes down.

## Where it lives

| File | What it does |
|---|---|
| `src/lib/buzzy/cloudSync.ts` | Shared by both sides: `isLocalRuntime()`, `cloudUrl()`, the sentences (`STAYS_HERE`, `COMES_DOWN`, `CLOUD_COMES_DOWN`, `NEVER_OVERWRITTEN`, `PUSH_QUESTION`…), `whereThingsLiveNote()` for the agents, the list of what comes down (`SYNC_KINDS`), file-address rewriting, and `asksToPush()` for the conversation |
| `src/lib/buzzy/cloudSyncCloud.ts` | The website's half: link codes, device keys (hash only), `pullPage`, `fileForDevice`, `receiveFile`, `receiveRows` |
| `src/lib/buzzy/cloudSyncLocal.ts` | The computer's half: `startLink`/`checkLink`/`unlink`, `pullNow` and `ensureCloudPuller`, `onlyHere`, `bothChanged`/`resolveConflict`, `pushUnits`, `offerPush`/`acceptOffer`, `cloudFileHere` |
| `src/lib/buzzy/cloudSync.nitro.ts` | `/api/buzzy/sync/**`, one handler; the runtime decides which half answers |
| `public/buzzy/cloud.html` | The Cloud page (settings gear → Cloud): link, status, only on this computer, changed in both places; on the website, approve a code and unlink computers |
| `migrations/0085_buzzy_cloud_sync.sql` | The tables (both sides run the same migrations) and `sync_at` on six tables |

The puller starts with the first page the app serves (`pages.nitro.ts`), runs every
`BZ_SYNC_EVERY_SECONDS` (default 60, at least 15) and only ever reads.

## Linking (an OAuth device-code flow)

1. The app: `POST /api/buzzy/sync/link` → it asks the cloud `POST /device/start` for a code.
2. The person, on the website, signed in: `/buzzy/cloud?code=ABCD-EFGH` → `GET /link-code`
   shows which computer → **Yes, link it** → `POST /approve` with `confirm: true`.
3. The app polls `POST /device/key` (every 5 s while the page is open, every round of the
   puller otherwise) and gets its key once. The cloud keeps `sha256(key)` only; the app keeps the
   key sealed (`userKeys.sealSecret`).

The cloud address is `BZ_SYNC_CLOUD_URL`, else the desktop's `BZ_CLOUD_URL`, else
`https://beezilla.net`. Only https, or plain http to the same machine (tests).

## Coming down

For each kind in `SYNC_KINDS`, in order (what a row points at comes first), the app asks
`GET /pull?kind&s&k` with its key and gets the person's rows changed since its cursor
(`(stamp, key)`, exact to the microsecond), at most 200 rows or about 4 MB a page. Each round
looks a minute back, so a row the cloud was still writing when the last round read is seen.
`buzzy_sync_map` pairs each row's key here with its key in the cloud:

- New in the cloud → written here (files fetched by `GET /file/:id`, checked against their sha256).
- Changed in the cloud, not changed here since it last came down (`local_hash`) → written here.
  A board is saved through `saveWhiteboard(…, "cloud")`, so it gets its own History entry.
- Changed in both places → this computer's stays; the cloud's waits in `cloud_row`
  (`state = 'both_changed'`) until the person picks on the Cloud page.
- Deleted here (in the map, gone from the table) → never brought back.
- Deleted in the cloud → nothing happens here.

Files and messages are numbered by each side separately. A file address inside anything that
comes down (`/api/buzzy/assets/<n>` in a message, a board box, a document) is rewritten to this
computer's number; a file not here yet is shown through `/api/buzzy/sync/cloud-file/<cloud n>`,
which fetches it once. Going up, the reverse.

## Going up

`pushUnits()` is the only code that sends anything of the person's to the cloud. It refuses
without `confirm: true`, and only two callers exist (the guard test enforces both facts):

- the Cloud page's Push button, after its question (`POST /api/buzzy/sync/push`);
- `acceptOffer()`, when the person presses **Yes, push it to the cloud** under BeeZilla's offer in
  a conversation. The offer (`buzzy_sync_offers`) names exactly what goes, is claimed once, and
  expires after an hour. BeeZilla's offer is written by the harness (`server.ts`), never by the
  model, and the press arrives as the request's own `choice` (`cloud-push:off_…`).

What a push takes: a conversation (with its messages made here, its board, its pictures, the files
they name, and its agent if that agent was never in the cloud), a file (with its search words and
what BeeZilla saw), a document (with its versions), an agent (with its colony), an orchestration.
The cloud checks every row: only known kinds and columns, the account is the key's, nothing of
another person's can be written, and a row changed in the cloud since the computer last saw it is
refused (`cloud_changed`) unless the person chose to replace it (`force`).

If the person's account is on **Open**, BeeZilla's offer says that a pushed board is shared with
everyone signed in.

## What the agents are told

`whereThingsLiveNote(isLocalRuntime())` is part of the persona on every turn (`server.ts`), so
BeeZilla and every Zilla agent know it. Questions about it get the verified answers sk-058…061.

## Testing

- `npx tsx scripts/test-cloud-sync.ts` — two PGlite databases, a cloud and a computer, end to end.
- `node scripts/test-cloud-sync-guard.mjs` — the push rules above, read from the code.
- A real run: two production builds on two ports, one with `BZ_RUNTIME=local
  BZ_SYNC_CLOUD_URL=http://127.0.0.1:<cloud port>`; sign in on both (`LOCAL-TESTING.md`), link
  from the app's Cloud page, make a conversation on the website and watch it appear in the app.

## Not yet

- The desktop line (`feat/local-runtime`, the Electron shell) gets this with its next merge of
  main; its Connect window can open the website's `/buzzy/cloud?code=…` link.
- Pushing what BeeZilla remembers, the business profile, templates, contacts and the brain (they
  come down, but cannot be pushed yet).
- A live nudge from the cloud (the app asks every minute instead).
