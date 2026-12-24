-- Undo 0114: every card shows at once again, and BeeZilla does everything in one go.
ALTER TABLE buzzy_advocate DROP COLUMN IF EXISTS errand_at;
ALTER TABLE buzzy_advocate DROP COLUMN IF EXISTS went_at;
ALTER TABLE buzzy_advocate_talks DROP COLUMN IF EXISTS next_at;
ALTER TABLE buzzy_advocate_goals DROP COLUMN IF EXISTS look_at;
ALTER TABLE buzzy_advocate_goals DROP COLUMN IF EXISTS next_at;
ALTER TABLE hive_cards DROP COLUMN IF EXISTS leaves;
ALTER TABLE hive_cards DROP COLUMN IF EXISTS shows;
