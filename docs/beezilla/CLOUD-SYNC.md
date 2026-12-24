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
   key sealed (`userKeys.sealSecret`), with the secret it made for itself (`key-seal` in
   `BZ_DATA_DIR`). Where nothing can be sealed, linking is refused before the cloud is asked.

The cloud address is `BZ_SYNC_CLOUD_URL`, else the desktop's `BZ_CLOUD_URL`, else
`https://beezilla.net`. Only https, or plain http to the same machine (tests).

## Coming down

For each kind in `SYNC_KINDS`, in order (what a row points at comes first), the app asks
`GET /pull?kind&s&k` with its key and gets the person's rows changed since its cursor
(`(stamp, key)`, exact to the microsecond), at most 200 rows or about 4 MB a page.

A stamp is when the row's transaction *started*, so a page never hands out anything at or after
the start of the oldest transaction still open on the database (`pg_stat_activity`): those rows
come next time, and a cursor can never pass a row that was still being written. Each round also
looks a minute back. The six append-only tables carry `sync_at`, moved by a trigger on every
UPDATE (new search words for a file come down too).

A row that cannot be applied yet (its conversation has not come down, a file failed) holds its own
kind there and is tried again next round (rows that hang off it wait for it by themselves; other
kinds go on); after three rounds, counted with the cursor so a restart does not reset them, it is
left out and the Cloud page says so. Something removed here is left out on purpose and never
comes back. Deleting a conversation in History (`deleteConversation.ts`) keeps its pairs in
`buzzy_sync_map` for that reason, and empties what they held of it: a version of the cloud's waiting
to be picked, and any waiting question about pushing it, go with it. It reaches one side only: the
copy in the cloud, on other computers and in the BeeZilla folder stays, and the question says so
before the yes. Where an agent or colony sits in the list (`pos`) stays this computer's own.
`buzzy_sync_map` pairs each row's key here with its key in the cloud:

- New in the cloud → written here (files fetched by `GET /file/:id`, checked against their sha256).
- Changed in the cloud, not changed here since it last came down (`local_hash`) → written here,
  by a statement that writes only if the row is still exactly what was read (an edit made here
  a moment before is never written over; it becomes "changed in both places" instead). A board is
  saved through `saveWhiteboard(…, "cloud")` (its own History entry, refused if the board moved),
  an orchestration through `saveOrchestrationGraph(…, { expectVersion })`.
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
  a conversation. The question freezes exactly what it shows (`collect` → a manifest of the rows,
  their values and the files they name, kept in `buzzy_sync_offers`), and its Yes sends that frozen
  copy and nothing newer: a message written after the question, or a new name BeeZilla gave the
  conversation meanwhile, stays here and is said to stay. Something deleted here since is left
  out. The offer is claimed once and expires after an hour. BeeZilla's offer is written by the harness
  (`server.ts`), never by the model, and the press arrives as the request's own `choice`
  (`cloud-push:off_…`). The turns about pushing are stored with `model = 'cloud-sync'` and do not,
  on their own, count as something new to push. Asked for one file or document, BeeZilla says
  where that is done (the Cloud page) instead of offering the conversation.

Rows go up in batches of 500, in order; a batch that fails stops the push and says what is left.
On the website one statement checks and writes each row (`INSERT … ON CONFLICT DO UPDATE … WHERE`
the stamp is still the one the computer saw), so a change made on the website a moment before is
never written over.

What a push takes: a conversation (with its messages made here, its board, its pictures, the files
they name, and its agent if that agent was never in the cloud), a file (with its search words and
what BeeZilla saw), a document (with its versions), an agent (with its colony), an orchestration.
The cloud checks every row: only known kinds and columns, the account is the key's, nothing of
another person's can be written, and a row changed in the cloud since the computer last saw it is
refused (`cloud_changed`) unless the person chose to replace it (`force`).

If the person's account is on **Open**, BeeZilla's offer says that a pushed board is shared with
everyone signed in.

**In Lockdown nothing goes up.** `pushUnits` refuses (403 `lockdown`) after the yes, and a push
already running asks again before each file and each batch, so switching Lockdown on stops it at
what went, and its answer says that only part went. `offerPush` says so instead of asking, and the
Cloud page's Push buttons stay in place, switched off, with the reason (`pushOff` in the status).
The website's `receiveFile` and `receiveRows` refuse first of all when *that* account is in
Lockdown, whatever version of the app is asking. Coming down, linking, unlinking and picking a
version go on: they send nothing of the person's work. The app and the website each keep their own
mode, so an app from before this rule, in Lockdown while the website is not, can still push.
A Cloud page that was already open shows its buttons until it asks again; pressing one is refused
all the same. What else Lockdown stops, and what it does not:
`docs/decisions/lockdown-reaches-only-the-ai-that-answers.md`.

The two modes are never copied into each other. Everywhere one is shown it says which one it is, and
where the other is changed (`appMode.ts`, `DESKTOP-APP.md`).

## What the agents are told

`whereThingsLiveNote(isLocalRuntime())` follows the persona at the start of every turn's system prompt (`server.ts`), so
BeeZilla and every Zilla agent know it. Questions about it get the verified answers sk-058…061.

## Testing

- `npx tsx scripts/test-cloud-sync.ts` — two PGlite databases, a cloud and a computer, end to end.
- `node scripts/test-cloud-sync-guard.mjs` — the push rules above, read from the code.
- A real run: two production builds on two ports, one with `BZ_RUNTIME=local BZ_DATA_DIR=<an empty folder>
  BZ_SYNC_CLOUD_URL=http://127.0.0.1:<cloud port>`; sign in on both (`LOCAL-TESTING.md`), link
  from the app's Cloud page, make a conversation on the website and watch it appear in the app.

## Not yet

- The desktop line (`feat/local-runtime`, the Electron shell) gets this with its next merge of
  main; its Connect window can open the website's `/buzzy/cloud?code=…` link.
- Pushing what BeeZilla remembers, the business profile, templates, contacts and the brain (they
  come down, but cannot be pushed yet).
- A live nudge from the cloud (the app asks every minute instead).
- `(user_id, sync_at)` indexes on `buzzy_chat_messages` and `buzzy_assets`: build them
  `CONCURRENTLY`, outside a migration, when those tables grow (a migration's plain `CREATE INDEX`
  would hold their writes for the length of the build, so 0085 does not).
- Changes that do not move `updated_at` (a conversation's one-line summary) come down with the
  next change that does.
- The "oldest open transaction" horizon sees this app's own database role (both services share
  it). A row written by hand under another role inside a long transaction is not guarded; a
  commit-ordered change log would remove that limit.
