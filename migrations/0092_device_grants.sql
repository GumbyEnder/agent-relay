-- 0092: headless BeeZilla sign-in. The device code and credential are stored as hashes.
CREATE TABLE IF NOT EXISTS device_grants (
  id text PRIMARY KEY,
  user_code text NOT NULL UNIQUE,
  device_code_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'denied', 'redeemed', 'revoked', 'expired')),
  client_name text,
  client_host text,
  client_ip text,
  client_version text,
  user_id text REFERENCES "user"(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  approved_at timestamptz,
  redeemed_at timestamptz,
  revoked_at timestamptz,
  last_poll_at timestamptz,
  poll_interval_seconds integer NOT NULL DEFAULT 5,
  credential_hash text UNIQUE,
  credential_last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_device_grants_user_status ON device_grants (user_id, status);
CREATE INDEX IF NOT EXISTS idx_device_grants_ip_created ON device_grants (client_ip, created_at);

-- Keep the count and insertion under one per-IP lock, even across app instances.
-- Separate statements inside this volatile function see commits made while waiting for the lock.
CREATE OR REPLACE FUNCTION issue_device_grant(
  grant_id text, code text, code_hash text, server_name text,
  server_host text, server_ip text, server_version text
) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  issued_at timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('device_grants'), hashtext(server_ip));
  issued_at := clock_timestamp();

  IF EXISTS (
    SELECT 1 FROM device_grants
    WHERE client_ip = server_ip AND created_at > issued_at - interval '1 hour'
    HAVING count(*) >= 10 OR count(*) FILTER (WHERE status = 'pending' AND expires_at > issued_at) >= 3
  ) THEN
    RETURN 'slow_down';
  END IF;

  INSERT INTO device_grants (id, user_code, device_code_hash, client_name, client_host,
                             client_ip, client_version, created_at, expires_at)
  VALUES (grant_id, code, code_hash, server_name, server_host,
          server_ip, server_version, issued_at, issued_at + interval '10 minutes')
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'collision';
  END IF;
  RETURN 'issued';
END;
$$;
