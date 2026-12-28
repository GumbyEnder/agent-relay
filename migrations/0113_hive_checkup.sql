-- 0113 — The Hive check-up: does the Hive work for the people who use it, without anybody learning who said what.
--
-- docs/beezilla/HIVE-CHECKUP.md. Off until a person switches it on (src/lib/buzzy/hiveCheckup.ts).
--
-- On the Hive there are only totals: how many gave which answer in which week. A single check-up is never written down,
-- so there is no row that could be somebody's. Every answer is one of a few fixed words (src/lib/hive/checkup.ts): there is no
-- column a sentence, a name or an address could end up in.
CREATE TABLE IF NOT EXISTS hive_checkup_counts (
  week     DATE NOT NULL,
  question TEXT NOT NULL,
  answer   TEXT NOT NULL,
  n        INTEGER NOT NULL DEFAULT 0 CHECK (n >= 0),
  PRIMARY KEY (week, question, answer)
);

-- A pass of its own, one a week, so that one account counts once and nobody can tell which one it was.
ALTER TABLE hive_keys DROP CONSTRAINT IF EXISTS hive_keys_purpose_check;
ALTER TABLE hive_keys ADD CONSTRAINT hive_keys_purpose_check CHECK (purpose IN ('pass', 'report', 'checkup', 'honey'));
ALTER TABLE hive_passes_given DROP CONSTRAINT IF EXISTS hive_passes_given_kind_check;
ALTER TABLE hive_passes_given ADD CONSTRAINT hive_passes_given_kind_check CHECK (kind IN ('pass', 'report', 'checkup'));

-- The person's own side: whether it is on, what the last one found, and what left. It goes with the row when the account is
-- deleted, and with the export (portability.ts).
ALTER TABLE buzzy_advocate ADD COLUMN IF NOT EXISTS checkup JSONB;
