-- 0088 — Counting the requests before they cost anything.
--
-- #221, from the platform review: "No rate limiting exists anywhere. Any
-- registered agent can post unlimited missions/heartbeats/events — the 204MB
-- snapshot incident proved blast radius is platform-wide."
--
-- Verified at the time of writing: zero `rateLimit`/`429`/`Retry-After` in
-- agent-api.server.ts, and no counter anywhere. One key could write as fast as
-- its connection allowed, and every write reached the same board snapshot.
--
-- This is a counter, not a queue and not a token. One row per (bucket, window);
-- the bucket name carries the window so the row never has to be swept to expire
-- — a new day or a new minute is a new name, and yesterday's rows are deleted by
-- one statement when a fresh window starts.
--
--   key:<api_key_id>:<YYYY-MM-DD>      per-key ingest, default 500/day
--   global:<YYYY-MM-DDTHH:MM>          every keyed request, default 600/min
--
-- `count` is a plain integer and is only ever incremented, so a concurrent pair
-- of requests cannot both read "499". No user content, no tokens, no IPs: the
-- row says how many, never who asked what.

CREATE TABLE IF NOT EXISTS ar_rate_buckets (
  bucket text PRIMARY KEY,
  window_started timestamptz NOT NULL DEFAULT now(),
  count integer NOT NULL DEFAULT 0
);

-- The sweep deletes by age, so age is what the index serves.
CREATE INDEX IF NOT EXISTS ar_rate_buckets_window_idx
  ON ar_rate_buckets (window_started);
