-- 0114 — "It's here": what came of something the person said yes to is said once, in the bar at the top (ask-bar.js).
--
-- BeeZilla says "I'm on it" when they say yes. In a run with a real AI it promised to tell them when the thing arrives,
-- and nothing did. `told` is the last line of buzzy_advocate_log (0111) they have seen that way, or on the Hive page.
ALTER TABLE buzzy_advocate ADD COLUMN IF NOT EXISTS told BIGINT NOT NULL DEFAULT 0;
