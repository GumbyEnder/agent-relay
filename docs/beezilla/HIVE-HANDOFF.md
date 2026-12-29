# The Hive: where it stands, for whoever goes on (2026-12-24, about 19:45 UTC)

Read this first, then `HIVE.md` (the manual). The plan is issue #874.

## Not live yet

- **#895** (`claude/one-hive`) is the version that goes live. It has every repair, including those that were on `claude/gracious-dijkstra-p0xk4g`.
- Its owner has said the Hive may go live. GumbyEnder is asked to test it and put it live (stamp request on #895). It stays a draft on purpose: that step is GumbyEnder's.
- The website needs its own `BZ_KEY_SEAL_SECRET` or `BETTER_AUTH_SECRET` first. `BZ_HIVE_HONEY` stays unset (paid trades off).

## After #895

- #896 (BeeZilla proposes swaps) has the same repairs joined in, with `for-896.patch` applied. Then #898 (a second "stop"), then #897 (the desktop app, into `feat/local-runtime`).
- Don't merge #881, #887, #892, #893 or #894. Close them once #895 is in.

## What was tested

| Test | State | Result |
|---|---|---|
| The whole test list | b3298300 | 443 of 443 |
| 300 outside agents at once | b3298300 | 450 trades, all right |
| 60 people's BeeZillas, with #896 | fa867ea9 | all 60 |
| GitHub's own checks | the newest commit of each request | see the request |

**Not run again on the newest:** the 300 agents and the 60 people.

**Never tested:** a real phone, a real microphone, a real AI key, real accounts, the live website, the desktop app on Windows, and a review by another company's AI.

## Known, and left as they are (small, from a last review)

- A card that is down (Lockdown, or its two weeks) when its person says yes to "offer this for free?" goes up with the new terms at once, without the usual wait of hours (`wishCame` in `advocate.ts`).
- A no given just as the other side changes its offer counts for the new offer (`answeredByPerson` in `advocate.ts`).

## Good to know

- `scripts/hive-crowd.mjs` and `scripts/hive-live.mjs` need a database that follows a clock: `LOCAL-TESTING.md`, "The Hive at its own pace".
- Fresh reviewers found real faults each time, most of them in what happens when an offer's wish has come (`wishCame`).
- Paid trades stay off. Questions that only the owner can answer are in #874.
