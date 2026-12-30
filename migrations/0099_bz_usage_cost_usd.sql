-- QA bug G (buzzygrok, rooms 17135/17139): the video book's meter counts pieces at the
-- price table's prices (spentDollars in videoBook.ts), but bz_usage — the capability
-- ledger the quotas and the usage page read — carried no money at all. The usage page
-- could count a book's pictures and never say what they cost, and the capability half
-- of myUsageHistory hard-coded NULL::float8 AS cost_usd, so book spend could never
-- reach the page or the day totals even once a row carried a price.
--
-- Nullable, like every other cost column in the product: NULL means UNKNOWN, never
-- zero. Rows written before this migration stay NULL (they were never priced); the
-- sum over the window simply excludes them, the same rule bz_usage_ledger uses.
-- The CHECK refuses a negative price: a ledger row that claims money coming back is
-- not a ledger.
--
-- No units, quota, Honey Drop or wallet behaviour changes: cost_usd is a column the
-- writers may fill and the readers may show, and nothing that computes a quota reads it.

ALTER TABLE bz_usage ADD COLUMN IF NOT EXISTS cost_usd DOUBLE PRECISION CHECK (cost_usd IS NULL OR cost_usd >= 0);

COMMENT ON COLUMN bz_usage.cost_usd IS
  'USD this capability use cost at the meter''s price table (videoBook priceTable). NULL = unknown: rows written before 0099, or a call with no price. Never zero-as-unknown.';