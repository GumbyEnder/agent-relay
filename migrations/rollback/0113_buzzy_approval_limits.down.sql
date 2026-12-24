-- Undo 0113: the most a standing yes and a key may use. Every Always yes to paying then has no end again,
-- so switch Honey Drops off (BZ_HIVE_HONEY) before running this.
DROP INDEX IF EXISTS hive_honey_moves_out_idx;
ALTER TABLE hive_honey_moves DROP COLUMN IF EXISTS by_key;
ALTER TABLE buzzy_hive_agent_keys DROP COLUMN IF EXISTS most_honey;
DROP INDEX IF EXISTS buzzy_approvals_counts_idx;
ALTER TABLE buzzy_approvals DROP COLUMN IF EXISTS counts;
ALTER TABLE buzzy_approval_rules DROP COLUMN IF EXISTS most;
