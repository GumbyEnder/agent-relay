-- 0113 — How far a standing yes goes.
--
-- "Always yes" to paying had no end: whatever was in the wallet could go, a payment at a time, and a key
-- for another agent could take all of it. Now each has a most for any thirty days.
--
--   buzzy_approval_rules.most       what the person allows of this kind in thirty days without being asked:
--                                   Honey Drops for paying, times for offering and swapping. Nothing here
--                                   under an Always yes to paying: it was said before there was a most, so it
--                                   doesn't count and is asked again (approvals.ts).
--   buzzy_approvals.counts          what this one takes of it. 0 when the person was asked about it, and
--                                   again when nothing came of it.
--   buzzy_hive_agent_keys.most_honey  the same for one key. Nothing here is the usual number (hiveAgentKeys.ts).
--   hive_honey_moves.by_key         which key took them out. That table is the account's side already, and
--                                   what an account's key took says no more about the Hive than what it took.
--
-- Nothing anybody saved is changed.

ALTER TABLE buzzy_approval_rules ADD COLUMN IF NOT EXISTS most INTEGER CHECK (most > 0);
ALTER TABLE buzzy_approvals ADD COLUMN IF NOT EXISTS counts INTEGER NOT NULL DEFAULT 0 CHECK (counts >= 0);
CREATE INDEX IF NOT EXISTS buzzy_approvals_counts_idx ON buzzy_approvals (user_id, category, decided_at) WHERE counts > 0;
ALTER TABLE buzzy_hive_agent_keys ADD COLUMN IF NOT EXISTS most_honey INTEGER CHECK (most_honey >= 0);
ALTER TABLE hive_honey_moves ADD COLUMN IF NOT EXISTS by_key TEXT;
-- The counter adds these up before every payment.
CREATE INDEX IF NOT EXISTS hive_honey_moves_out_idx ON hive_honey_moves (account, day) WHERE way = 'out';
