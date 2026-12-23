# Music reserves its allowance before generation

**Date:** 2026-12-10 · **Status:** implementation decision for BZ021

**Owner's task:** "Night shift: fix one bug in BeeZilla: BZ021 Concurrent music requests exceed the daily allowance" and "Fix the root cause with the smallest clean change."

**Source:** BZ021 night-shift brief, 10 December 2026; the earlier held-back design is
recorded in [PR #528](https://github.com/GumbyEnder/agent-relay/pull/528).
This records the technical choice for the authorized fix; it does not set new prices
or claim a separate owner decision about billing.

**Decision:** Use the database reservation and settlement pattern already used for
chat (`bz_reserve_inference`). Every signed-in music request, including Studio and
the desktop gateway, reserves its requested seconds in the existing `bz_usage`
ledger before contacting the provider. The existing rolling 24-hour limits, plan
restrictions, per-track caps and whole-second accounting stay the same.

The music function takes a transaction advisory lock per account, then reads usage
and inserts the reservation. Pending work occupies its allowance as an `ok` row,
as chat already does; no new ledger status or counter is introduced. Success settles
that row without charging twice; provider failure settles it to `failed` with zero
seconds. Settlement preserves the reservation's original timestamp. If the process
dies or settlement cannot be written, the reservation continues to count until it
expires from the rolling window. Unknown usage or a missing reservation migration
refuses new generation before any provider call.

The lock and sum use separate statements in a `VOLATILE` function so the sum sees
committed reservations after waiting for the lock. This follows PostgreSQL's
[documented snapshot behavior](https://www.postgresql.org/docs/current/xfunc-volatility.html)
at the driver's default READ COMMITTED isolation level.

**Checks:** `scripts/test-sweep-music-allowance-atomic.ts` reproduces the original race
with a held mock provider and verifies the reservation/settlement behavior.
`scripts/test-sweep-music-allowance-http.ts` exercises the web music, Studio render,
Studio edit and desktop gateway handlers separately and in a mixed burst.

**Supersedes:** the unimplemented reservation redesign held back in PR #528; no
previous owner pricing decision changes.
