-- 0114 — The Hive: when things show, and each number's own clock.
--
-- What tied two cards of one person together was never a number or an id, it was WHEN they came and went
-- (scripts/test-sweep-hive-linkability.ts). So a card shows, and leaves the list, at a full hour drawn by lot
-- among the next ones (src/lib/hive/server.ts), and BeeZilla gives everything it does there a moment of its own
-- (src/lib/buzzy/advocate.ts). Those moments are kept, so that a restart doesn't make them all due at once.
--
-- On the Hive's side only whole hours are kept, counted since 1970: nothing finer than an hour is ever written down.
--   shows   from which hour others can find it. 0: at once (the cards from before this).
--   leaves  a card that was taken down: from which hour it isn't in the list any more. Whoever writes to it
--           before that is told that it is gone.
ALTER TABLE hive_cards ADD COLUMN IF NOT EXISTS shows INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hive_cards ADD COLUMN IF NOT EXISTS leaves INTEGER NOT NULL DEFAULT 0;

-- On the person's side.
--   goals.next_at      when its card goes up, is asked after, or comes down; goals.look_at: when to look around for it next.
--   talks.next_at      when that talk is looked at, and answered, next.
--   advocate.went_at   when a new number of theirs last went out; errand_at: when to go to the counter (passes, Honey Drops).
ALTER TABLE buzzy_advocate_goals ADD COLUMN IF NOT EXISTS next_at TIMESTAMPTZ;
ALTER TABLE buzzy_advocate_goals ADD COLUMN IF NOT EXISTS look_at TIMESTAMPTZ;
ALTER TABLE buzzy_advocate_talks ADD COLUMN IF NOT EXISTS next_at TIMESTAMPTZ;
ALTER TABLE buzzy_advocate ADD COLUMN IF NOT EXISTS went_at TIMESTAMPTZ;
ALTER TABLE buzzy_advocate ADD COLUMN IF NOT EXISTS errand_at TIMESTAMPTZ;
