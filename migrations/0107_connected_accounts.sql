-- 0107: connected delivery channels + the delivery-attempt audit (CR-42 / #596).
--
-- Issue #596 asks for "real delivery channels and connected accounts (email, Slack,
-- publish, webhook)". This is the part that can be built without sending anything:
-- the record of what a person has connected, and the record of every delivery
-- attempt that happened (or was refused) behind the approval gate.
--
-- Rules this schema enforces, matching the repo's conventions:
--   · secrets are sealed at rest with the same AES-256-GCM convention as
--     buzzy_user_ai_keys (BZ_KEY_SEAL_SECRET, see src/lib/buzzy/userKeys.ts).
--     The column is named secret_sealed; plaintext never touches this table and
--     the API never returns it — only the last four characters (secret_hint).
--   · an account starts 'pending' and only becomes 'active' when the owner
--     approves it; 'revoked' keeps the row (and its history) with revoked_at.
--   · every delivery attempt is one audit row: channel, target, the draft and
--     approval it was gated on, the outcome status, the provider's answer
--     (truncated, never the secret), and an idempotency key so a retry of the
--     same send returns the SAME row instead of sending twice.

CREATE TABLE IF NOT EXISTS buzzy_connected_accounts (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  -- The channel this account feeds. Same words as the delivery attempts' channel.
  provider      TEXT NOT NULL CHECK (provider IN ('email', 'slack', 'webhook', 'publish')),
  label         TEXT NOT NULL DEFAULT '',
  -- v1.<iv>.<tag>.<ciphertext> (base64url), sealed per userKeys.ts. Empty string
  -- only for providers that need no secret (email rides the deployment's transport).
  secret_sealed TEXT NOT NULL DEFAULT '',
  -- Last four characters of the secret, for the page to show. Never the secret.
  secret_hint   TEXT NOT NULL DEFAULT '',
  -- Non-secret configuration (e.g. { url } for a webhook account). JSON, capped.
  config        JSONB NOT NULL DEFAULT '{}'::jsonb,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'active', 'revoked')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS buzzy_connected_accounts_user
  ON buzzy_connected_accounts (user_id, provider);

-- Every delivery attempt, approved or refused, gets exactly one row. The
-- idempotency key is unique per person: a repeated send returns the existing
-- record and touches the network zero further times.
CREATE TABLE IF NOT EXISTS buzzy_delivery_attempts (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  channel           TEXT NOT NULL CHECK (channel IN ('email', 'slack', 'webhook', 'publish')),
  -- Where it was going: an address, a URL, a channel label. Never a secret.
  target            TEXT NOT NULL,
  -- The artifact the send was gated on, e.g. "doc_xxxxxxxx:3".
  draft_ref         TEXT,
  -- The buzzy_outbound_actions row the approval came from, when there was one.
  approval_ref      TEXT,
  status            TEXT NOT NULL
                    CHECK (status IN ('not_approved', 'reserved', 'sending', 'sent', 'failed', 'skipped', 'not_supported')),
  -- { code, reason, ... } — the provider's answer, truncated; never a secret.
  provider_response JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- How many times the channel was actually tried (bounded by the executor).
  attempts          INTEGER NOT NULL DEFAULT 0,
  idempotency_key   TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- One atomically-reserved row per (user, idempotency key): a second concurrent
  -- or sequential call with the same key loses the INSERT and never sends (see
  -- deliveryChannels.reserveAttempt).
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS buzzy_delivery_attempts_user
  ON buzzy_delivery_attempts (user_id, created_at DESC);

-- Approvals name their channel: an outbound action for a Slack or webhook send
-- is not an email and not a share link. Additive — 'email' and 'share_link'
-- stay valid for every existing row and code path.
ALTER TABLE buzzy_outbound_actions DROP CONSTRAINT IF EXISTS buzzy_outbound_actions_kind_check;
ALTER TABLE buzzy_outbound_actions
  ADD CONSTRAINT buzzy_outbound_actions_kind_check
  CHECK (kind IN ('email', 'share_link', 'slack', 'webhook', 'publish'));

-- The delivery gate needs a status that means "the owner approved this exact
-- send but it has not happened yet": previously the only decided statuses were
-- 'blocked' (approved but not delivered) and 'sent' (already delivered), and
-- either would let a delivery executor race or double-send. 'approved' is that
-- one-shot state — deliveryChannels consumes it atomically to 'sent' before any
-- network work, so one yes can never be spent twice. Additive: every existing
-- value stays valid.
ALTER TABLE buzzy_outbound_actions DROP CONSTRAINT IF EXISTS buzzy_outbound_actions_status_check;
ALTER TABLE buzzy_outbound_actions
  ADD CONSTRAINT buzzy_outbound_actions_status_check
  CHECK (status IN ('pending', 'blocked', 'sent', 'cancelled', 'approved'));