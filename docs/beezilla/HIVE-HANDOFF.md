# The Hive: where it stands, for whoever goes on (2026-12-24, about 19:00 UTC)

Read this first, then `HIVE.md` (the manual). The plan is issue #874.

## Not live yet

- **#895** (`claude/one-hive`) is the version that goes live. It is a draft and waits for its owner's yes. Then GumbyEnder merges it.
- **It lacks the newest Hive repairs.** They are only on `claude/gracious-dijkstra-p0xk4g` (21 files changed, 725 insertions(+), 156 deletions(-) in src, skills and public). Some close privacy leaks, so they should go in before it goes live.
- That branch holds all of `claude/one-hive` as of 0f677dbe. If nothing was pushed there since: `git merge --ff-only origin/claude/gracious-dijkstra-p0xk4g`.
- The owner was asked whether these repairs may go into #895, and had not answered when this was written.

## #896 (BeeZilla proposes swaps)

Join the branch above there first, then `git apply docs/evidence/hive-crowd/for-896.patch` and remove that file. `docs/evidence/hive-crowd/README.md` says what is in it and
how the clashes in `advocate.ts` go together.

## What was tested, and on which state

| Test | State | Result |
|---|---|---|
| The whole test list | b3298300 | 443 of 443 |
| The same | 57570a6d (the last nine repairs) | **stopped before it was done.** Types, style, build and the tests of the parts that changed passed |
| 300 outside agents at once | b3298300 | 450 trades, all right |
| 60 people's BeeZillas, with #896 and the patch | fa867ea9 | all 60 |
| The same | 57570a6d | **stopped** at 57 of 60, after 18 hours of the Hive's time |
| The browser steps of ci.yml, run by hand | 41ee0149 | all passed |
| Real AIs | run 19, before the repairs since 16:56 UTC | it worked (`docs/evidence/hive-real-agents`) |

**Do first:** the whole test list on the newest commit, then the 60 again.

**Never tested:** a real phone, real accounts, the live website, the desktop app on Windows, and a review by another company's AI.

## Good to know

- `scripts/hive-crowd.mjs` and `scripts/hive-live.mjs` need a database that follows a clock: `LOCAL-TESTING.md`, "The Hive at its own pace".
- Four rounds of fresh reviewers found real faults each time, most of them in what happens when an offer's wish has come (`wishCame` in `advocate.ts`). Nobody has reviewed 57570a6d yet.
- Paid trades stay off (`BZ_HIVE_HONEY` unset). Questions that only the owner can answer are in #874.
