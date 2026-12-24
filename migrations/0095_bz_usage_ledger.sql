-- CR-67 (#745): the per-user usage ledger — one append-only row per model call.
--
-- Three records of what a person spent existed and none of them met:
--   · buzzy_chat_messages holds tokens and cost_usd on the FINAL assistant row of a
--     turn only, so a turn's retries, fallbacks, extraction and follow-up rounds were
--     invisible until the row's own totals were reverse-engineered;
--   · bz_usage (0051) counts capability uses (requests, seconds) for quotas, not tokens;
--   · ar_wallet_entry is the Honey money ledger, a different question again.
-- This table is the one place a model call is counted, and every other number (the
-- turn's cost row, the Settings screen, the CSV export) reads from it.
--
-- Rules that shape the schema:
--
--   1. Append-only. The app never UPDATEs a row and never DELETEs one, except on
--      account deletion (portability.ts, same path as bz_usage) and the 13-month
--      roll-up. A ledger that can be rewritten is not a ledger.
--   2. Numbers only. There is no column that can hold a message, a prompt, a file or
--      a password, and none is ever added: the diagnostic detail lives in the turn
--      trace (CR-63), which joins to this table by turn_id. That is a property of the
--      shape, not of the writer's good intentions.
--   3. One row per provider attempt, keyed by (turn_id, call_index, attempt). A retry
--      of the same call cannot double count: the unique index refuses the second row
--      and the writer inserts ON CONFLICT DO NOTHING.
--   4. turn_id is minted by the caller of the turn and travels with the request. When
--      buzzy_turns (#769) lands, its id is the same identifier — the ledger composes
--      with it instead of growing a second key.
--
-- NULL means UNKNOWN, never zero: a call whose provider reported no usage writes
-- NULL tokens and NULL cost (pricing.ts `costOf` refuses to price a missing usage),
-- so "not measured" can never be displayed or budgeted as "free".

CREATE TABLE IF NOT EXISTS bz_usage_ledger (
  id                BIGSERIAL PRIMARY KEY,
  -- The account that spent it. No FK, exactly like bz_usage: a ledger write must
  -- never be able to fail a turn, and account deletion is explicit (portability.ts).
  user_id           TEXT NOT NULL,
  -- The turn this call belonged to. One turn makes several calls; they share this.
  turn_id           TEXT NOT NULL,
  session_id        TEXT,
  job_id            TEXT,
  occurred_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A model call, or a capability use joined in from bz_usage for the same person.
  kind              TEXT NOT NULL DEFAULT 'model_call'
                      CHECK (kind IN ('model_call', 'capability_use')),
  -- The model that burned the tokens (the served id, not the requested one).
  model             TEXT,
  prompt_tokens     INTEGER CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
  completion_tokens INTEGER CHECK (completion_tokens IS NULL OR completion_tokens >= 0),
  -- USD, from the gateway's published prices. NULL = unpriced or unreported.
  cost_usd          DOUBLE PRECISION CHECK (cost_usd IS NULL OR cost_usd >= 0),
  -- For a capability use: the bz_usage scope (inference, music, image, browser, api, mail).
  scope             TEXT,
  -- ok       — the call answered
  -- fallback — the call answered, but only after a retry or on a later ladder model
  -- error    — the attempt failed (empty completion, transport, provider error)
  -- aborted  — the person or the turn cancelled it
  status            TEXT NOT NULL CHECK (status IN ('ok', 'error', 'aborted', 'fallback')),
  -- 0-based index of this attempt inside its call. The ladder's first try is 0.
  attempt           INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  -- Which call of the turn this was (0-based). With turn_id and attempt it is the
  -- idempotency key: a resent request cannot count one call twice.
  call_index        INTEGER NOT NULL DEFAULT 0 CHECK (call_index >= 0),
  -- The Honey movement this usage is about, when there is one. Nullable: charging
  -- Honey for usage is not decided (issue #745, open question), and the ledger only
  -- records and displays.
  wallet_entry_id   BIGINT REFERENCES ar_wallet_entry (id) ON DELETE SET NULL
);

-- One row per attempt: a retry cannot double count.
CREATE UNIQUE INDEX IF NOT EXISTS bz_usage_ledger_call_idx
  ON bz_usage_ledger (turn_id, call_index, attempt);

-- "My usage", newest first: the only read pattern the person's own screen uses.
CREATE INDEX IF NOT EXISTS bz_usage_ledger_user_time_idx
  ON bz_usage_ledger (user_id, occurred_at DESC);

-- A turn's rows (the drill-down), and the join back from the turn cost row.
CREATE INDEX IF NOT EXISTS bz_usage_ledger_turn_idx
  ON bz_usage_ledger (turn_id);

-- The turn's own cost row carries the same id, so the two can be joined. Nullable:
-- every row written before this migration has no turn id, and inventing one would
-- be a false claim about which calls were one turn.
ALTER TABLE buzzy_chat_messages ADD COLUMN IF NOT EXISTS turn_id TEXT;

CREATE INDEX IF NOT EXISTS buzzy_chat_messages_turn_idx
  ON buzzy_chat_messages (turn_id) WHERE turn_id IS NOT NULL;

COMMENT ON TABLE bz_usage_ledger IS
  'CR-67: append-only, numbers-only record of every model call (and joined capability use) per account.';
