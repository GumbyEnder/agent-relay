-- Undo 0113: the Hive check-up.
ALTER TABLE buzzy_advocate DROP COLUMN IF EXISTS checkup;
DROP TABLE IF EXISTS hive_checkup_counts;
DELETE FROM hive_passes_given WHERE kind = 'checkup';
DELETE FROM hive_keys WHERE purpose = 'checkup';
ALTER TABLE hive_passes_given DROP CONSTRAINT IF EXISTS hive_passes_given_kind_check;
ALTER TABLE hive_passes_given ADD CONSTRAINT hive_passes_given_kind_check CHECK (kind IN ('pass', 'report'));
ALTER TABLE hive_keys DROP CONSTRAINT IF EXISTS hive_keys_purpose_check;
ALTER TABLE hive_keys ADD CONSTRAINT hive_keys_purpose_check CHECK (purpose IN ('pass', 'report', 'honey'));
