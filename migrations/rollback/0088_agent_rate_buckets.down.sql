-- Rollback of 0088: the counters go away with the table. Nothing else refers to
-- it, and losing the counts only means the next boot starts counting again.
DROP INDEX IF EXISTS ar_rate_buckets_window_idx;
DROP TABLE IF EXISTS ar_rate_buckets;
