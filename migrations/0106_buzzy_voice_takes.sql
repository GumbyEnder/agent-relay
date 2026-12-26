-- 0106: what BeeZilla's voice said for a count, kept across restarts (docs/beezilla/ON-THE-BEAT.md).
--
-- "In, two, three, four" in BeeZilla's own voice is said once, checked, and put on the beat. Until now only the server's
-- memory had it. After every restart the next person waited for the voice again: 4.8 seconds to the first sound instead
-- of 2.0, measured on beezilla.net on 26 December 2026.
--
-- Nothing of a person is in here, so no row belongs to one: only the words of breathing patterns and BeeZilla's own
-- fixed lines, by the model and the voice that said them. About 250 KB a row, five rows for a pattern in one voice; the
-- code stops at 300 rows (src/lib/buzzy/voiceShelf.ts). Emptying the table is safe: the voice is asked again.

CREATE TABLE IF NOT EXISTS buzzy_voice_takes (
  -- model | voice | the words
  key        TEXT PRIMARY KEY,
  -- What the voice model says it said. Checked against the key each time the row is used.
  words      TEXT NOT NULL,
  -- pcm16, 24 kHz, mono, as it came
  pcm        BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
