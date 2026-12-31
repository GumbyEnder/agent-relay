-- Rollback of 0099: the cost column goes away. The money it held was a record of
-- pieces already made at the price table's prices; the pieces themselves (units,
-- scope, status) stay in bz_usage, and the meter can re-derive the spend from the
-- book's own spend line at any time.
ALTER TABLE bz_usage DROP COLUMN IF EXISTS cost_usd;