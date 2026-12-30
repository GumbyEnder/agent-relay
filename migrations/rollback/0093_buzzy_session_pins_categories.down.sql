-- Rollback of 0093: the pin, category and hand-named flag go away. Titles stay as they are;
-- the only loss is that the summariser may rename a title a person typed.
DROP INDEX IF EXISTS idx_buzzy_sessions_pinned;
ALTER TABLE buzzy_sessions
  DROP COLUMN IF EXISTS title_custom,
  DROP COLUMN IF EXISTS pinned_at,
  DROP COLUMN IF EXISTS meta_changed_at,
  DROP COLUMN IF EXISTS category;
