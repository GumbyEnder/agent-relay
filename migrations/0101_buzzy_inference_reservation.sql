-- BZ012: reserve a chat allowance slot before any provider call. The lock, sum
-- and ledger insert run in one transaction on the database, across web/desktop
-- requests and server processes. Keep the rolling ledger, not a drifting counter.
CREATE OR REPLACE FUNCTION bz_reserve_inference(
  p_user_id TEXT,
  p_limit INTEGER,
  p_model TEXT,
  p_jti TEXT
)
RETURNS TABLE (reservation_id BIGINT, used NUMERIC)
LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  -- A separate query AFTER the lock gets a fresh READ COMMITTED snapshot.
  -- Combining the lock and SUM in one SQL CTE would retain a stale snapshot.
  PERFORM pg_advisory_xact_lock(hashtext('bz_usage:inference'), hashtext(p_user_id));

  SELECT COALESCE(SUM(u.units), 0) INTO used
  FROM bz_usage u
  WHERE u.user_id = p_user_id AND u.scope = 'inference' AND u.status = 'ok'
    AND u.created_at > now() - interval '24 hours';

  IF used + 1 <= p_limit THEN
    -- Charged on start, as web chat already was. If a gateway provider refuses
    -- the request, it updates this same row to failed/0 and releases the slot.
    INSERT INTO bz_usage (user_id, scope, units, ms, status, model, jti)
    VALUES (p_user_id, 'inference', 1, 0, 'ok', p_model, p_jti)
    RETURNING id INTO reservation_id;
  END IF;
  RETURN NEXT;
END;
$$;
