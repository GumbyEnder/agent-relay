-- Rolls back 0065: boards stop being shared, builds and offered changes go with their
-- tables. The people 0065 moved from Open to Advocate stay in Advocate (more private,
-- never less); the old default comes back.
DROP INDEX IF EXISTS buzzy_board_changes_waiting;
DROP INDEX IF EXISTS buzzy_board_changes_from;
DROP INDEX IF EXISTS buzzy_board_changes_to;
DROP TABLE IF EXISTS buzzy_board_changes;
DROP INDEX IF EXISTS buzzy_board_builds_once;
DROP INDEX IF EXISTS buzzy_board_builds_source;
DROP INDEX IF EXISTS buzzy_board_builds_board;
DROP TABLE IF EXISTS buzzy_board_builds;
DROP INDEX IF EXISTS buzzy_privacy_mode_handle;
ALTER TABLE buzzy_privacy_mode ALTER COLUMN mode SET DEFAULT 'open';
ALTER TABLE buzzy_privacy_mode DROP COLUMN IF EXISTS open_handle;
ALTER TABLE buzzy_privacy_mode DROP COLUMN IF EXISTS open_since;
