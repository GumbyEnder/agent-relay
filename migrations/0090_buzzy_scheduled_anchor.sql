-- 0090: A scheduled job keeps the day and time the person asked for.
--
-- Until now the store only had a cadence (daily | weekly | monthly) and set the
-- first run one cadence step out. "Schedule a weekly job every Friday at 9am"
-- therefore ran on the NEXT Friday only by luck — it actually ran seven days
-- after the ask, at the ask's clock time, whatever day that was.
--
-- These columns hold the wall clock the person named, so `next_run_at` can be
-- recomputed on the right day at the right time:
--   day_of_week   0 = Sunday … 6 = Saturday (weekly)
--   day_of_month  1..31 (monthly; a short month uses its last day)
--   at_minute     minute of the local day, 0..1439
--   time_zone     the IANA zone the clock is read in (the owner's browser);
--                 NULL means UTC, which is what the server's clock is.
--
-- All four are nullable: a job created without a day or time keeps the old
-- cadence-step behaviour, so existing rows are untouched and no backfill invents
-- a day the person never named.
ALTER TABLE buzzy_scheduled_jobs
  ADD COLUMN IF NOT EXISTS day_of_week  SMALLINT,
  ADD COLUMN IF NOT EXISTS day_of_month SMALLINT,
  ADD COLUMN IF NOT EXISTS at_minute    SMALLINT,
  ADD COLUMN IF NOT EXISTS time_zone    TEXT;

COMMENT ON COLUMN buzzy_scheduled_jobs.day_of_week IS
  'Weekly: 0=Sunday … 6=Saturday in time_zone. NULL = the weekday the job was created on.';
COMMENT ON COLUMN buzzy_scheduled_jobs.day_of_month IS
  'Monthly: 1..31 in time_zone. NULL = the day of the month the job was created on.';
COMMENT ON COLUMN buzzy_scheduled_jobs.at_minute IS
  'Minute of the local day (0..1439) in time_zone. NULL = one cadence step from the last run.';
COMMENT ON COLUMN buzzy_scheduled_jobs.time_zone IS
  'IANA zone the wall clock is read in; NULL means UTC.';
