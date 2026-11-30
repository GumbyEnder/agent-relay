# The cloud comes down; this computer stays here

**Date:** 2026-11-30 · **Status:** decided

**Owner's words:** "I need you to make it so that in Beezilla, if you create a session, a box,
anything in the cloud version, that it pushes that down to your local version. But the stuff on
your local version does not go to the cloud version by default. And that it should know that,
like the agents should know that and make that clear to the user. That they have to deliberately
want that change to be pushed to the cloud for that to be done for them. Set up the
infrastructure for that."

**Decision:** two directions, two rules.

- **Down, by itself.** A computer linked to a BeeZilla account (the BeeZilla app,
  `BZ_RUNTIME=local`) brings down everything in the account about once a minute while it runs:
  conversations and their messages, the Idea Board with its boxes and lines, files (with their
  search words and what BeeZilla saw in a picture), documents and their versions, Zilla agents and
  colonies, orchestrations, what BeeZilla remembers, the business profile, the brain's folders and
  the places the person filed things. Nothing on the computer is ever deleted or written over by
  it: a thing changed on the computer *and* in the cloud keeps the computer's version, and the
  cloud's waits beside it until the person picks (Keep this computer's · Take the cloud's). A board
  keeps the version not chosen in its History ("From the cloud"). Deleting something in the cloud
  does not delete it on the computer; deleting it on the computer is not undone by the cloud.
- **Up, only when the person chooses.** Nothing made on the computer leaves it by default. It goes
  to the cloud only when the person pushes it: Push to the cloud on the Cloud page (after the
  question "Push this to the cloud?"), or by asking BeeZilla in a conversation, which only asks
  the same question with Yes / Not now — the person's press of Yes pushes exactly what the
  question named. A push never overwrites a change in the cloud the computer has not seen
  (`cloud_changed`).
- **The agents know it and say it.** Every turn, the system prompt carries where things live right
  after BeeZilla's persona (which every Zilla agent speaks with): on a computer, that what is made there stays there until
  the person pushes it, and never to claim something is in the cloud unless it was pushed; on the
  website, that the account comes down to linked computers and that work made in the app may
  still be only on that computer. Four verified answers about BeeZilla (sk-058…061) say the same.
- **Linking needs a yes on the website.** The computer shows a short code; the person enters it
  on the website, signed in, and says yes. The computer's key is random, stored only as a hash in
  the cloud and sealed on the computer; Unlink on either side stops it at once.

**In the code:** `src/lib/buzzy/cloudSync.ts` (the words, `SYNC_KINDS`, `whereThingsLiveNote`),
`cloudSyncCloud.ts` (link codes, the pull feed, receiving pushes), `cloudSyncLocal.ts` (the
puller, conflicts, `pushUnits` — the one function that sends anything up, refused without
`confirm: true`), `cloudSync.nitro.ts` (the routes), `public/buzzy/cloud.html` (the Cloud page,
from the settings gear), `migrations/0085_buzzy_cloud_sync.sql`. Guarded by
`scripts/test-cloud-sync.ts` (a cloud and a computer, two real databases, end to end) and
`scripts/test-cloud-sync-guard.mjs` (only the Push route and the press of Yes can call
`pushUnits`; the puller only reads; the page sends the yes only after the question; every agent
is told). The manual: `docs/beezilla/CLOUD-SYNC.md`.

**Supersedes:** nothing. Before this, the desktop app and the website kept separate data with
nothing moving between them (`docs/parity/PARITY.md` described only code parity).
