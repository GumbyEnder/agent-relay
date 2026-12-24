# One Hive, from two builds

**Date:** 2026-12-24 · **Status:** decided for the branch `beezilla/one-hive`, which starts from #881

Two builds of #874 were made side by side: #881 (branch `claude/hive-outside-agents`), and a set of branches on a fork
(`beezilla/all-together`, then `beezilla/test-everything`). Two Hives would confuse everybody, so there is one. It is
#881's: it works between real installs and with outside agents, and the fork's was practice with made-up people.

**What was kept, and why**

| Part | From | Why |
|---|---|---|
| The Hive, trades, the advocate | #881 | Real, tested by trying to break it |
| Getting started, by pressing or by talking | #881 | Shorter, and its steps do what they say |
| The question bar, approvals, risk numbers | #881 | One list for everything that asks |
| Sharing with your business, or with Open | #881 | Fits how boards are kept |
| Notes about privacy, the safety check | #881, with the fork's checks added | One place each |
| The orchestration store | #881 (from #876) | Now ends with Open, like shared boards |
| Lockdown at every way out | the fork | #881 kept the Hive and the clouds out; helpers, makers, jobs, pictures from the web and voice still went through |
| Both voice modes, and what happens when a voice model is switched off | the fork | #881 has no live conversation |
| Sorting private from work, a second time | the fork, after #881's | Two nets with different holes catch more. A conversation with something private in it is left out whole |
| Deleting one conversation, wholly | the fork | #881 had none |
| Keys held back before they are sent, and locked when saved | the fork | A key typed into a chat went to the AI |
| The mode follows on every open page | the fork, under #881's button | Another open tab went on showing the old mode |
| The bounding box, pointed ends on both sides of a row | the fork | A board has one known place to open on, and a row of parts reads as one shape |

**What is different from #881**

1. **Honey Drops are off on the Hive** unless a server sets `BZ_HIVE_HONEY=on` (`src/lib/hive/honeySwitch.ts`). Free
   trades and swaps work. Honey Drops that already left a wallet can still go home. Switched on, at most 100 a day and
   500 in thirty days leave one wallet, and at most 100 in thirty days go through one outside agent's key.
2. **"Fine up to" never covers paying, sharing a board or sending a file**, whatever number is set. Payments under a
   standing yes are checked one after another, so many at the same moment can't pass the limit together.
3. **Timing no longer ties somebody's requests together** (`src/lib/buzzy/hivePace.ts`, `src/lib/hive/server.ts`): the
   list of cards changes once a day, and each card and talk has a clock of its own. The price is speed: a trade with a
   match waiting takes an hour or two. What can still be guessed is measured in [HIVE.md](../beezilla/HIVE.md).
4. **Getting started opens by itself** for new accounts only with `BZ_SETUP_FIRST_VISIT=1`.
5. **A server without a secret of its own** (`BZ_KEY_SEAL_SECRET` or `BETTER_AUTH_SECRET`) saves no keys, and its Hive says so.

**Before Honey Drops are switched on:** a new account gets 100 for joining, so somebody who makes many accounts collects
them (`BZ_HIVE_FIRST_HONEY=0` ends that); people can see the most a standing yes may spend, and can't lower it yet;
prices make things easier to tie together.

**No migration was added.** 0110, 0111 and 0112 are #881's. The fork's own migrations of those numbers are not here and
must never run on the same database: they make tables with the same names and other columns.
