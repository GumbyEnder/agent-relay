-- BZ021: reserve seconds before the provider starts, across all server processes.
-- Reuse chat's ledger semantics: an in-flight row counts as ok; failures settle
-- that same row to failed/0. A lost settlement conservatively holds its allowance
-- until the rolling 24 h window expires. No new status or counter is needed.
CREATE OR REPLACE FUNCTION bz_reserve_music(
  p_user_id TEXT,
  p_seconds INTEGER,
  p_limit INTEGER,
  p_model TEXT
)
RETURNS TABLE (reservation_id BIGINT, used NUMERIC)
LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('bz_usage:music'), hashtext(p_user_id));

  -- A separate statement after the lock sees the previous reservation's commit
  -- at READ COMMITTED. A lock + SUM in one CTE could use a stale snapshot.
  SELECT COALESCE(SUM(u.units), 0) INTO used
  FROM bz_usage u
  WHERE u.user_id = p_user_id AND u.scope = 'music' AND u.status = 'ok'
    AND u.created_at > now() - interval '24 hours';

  IF p_seconds > 0 AND used + p_seconds <= p_limit THEN
    INSERT INTO bz_usage (user_id, scope, units, ms, status, model)
    VALUES (p_user_id, 'music', p_seconds, 0, 'ok', p_model)
    RETURNING id INTO reservation_id;
  END IF;
  RETURN NEXT;
END;
$$;
