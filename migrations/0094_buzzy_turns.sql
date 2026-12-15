-- 0090 — one trace record per turn (CR-63, #741).
--
-- Why the number repeats: 0090 was already taken by 0090_buzzy_scheduled_anchor.sql when
-- this landed. Migrations are applied in filename order and tracked by name, so this file
-- simply follows that one; nothing depends on the numbers being unique, and renaming an
-- applied file would re-run it on every deployment.
--
-- What this adds, and what it deliberately does not:
--
--   buzzy_turns   one row per turn — the answer to "what happened in that turn?" without
--                 reading a conversation by hand. Column by column: which prompt version ran
--                 (a HASH, not the prompt), which models were tried, tokens and cost, which
--                 tools were offered and which were called (with the round they were called
--                 in), why the tool surface was open at all, which guards fired, how it
--                 finished, whether the tool budget was hit, and the latency spent in each
--                 stage.
--
--   NO MESSAGE TEXT. There is no column here for the owner's words or for the reply, by
--   design: capturing text is CR-58's scope (its own retention switch, its own redaction
--   rules) and nothing in this table may carry it. scripts/test-turn-trace.ts fails if a
--   text-bearing column ever appears.
--
--   buzzy_tool_calls.turn_id  becomes a real key: a tool call joins to the turn that made it.
--   The column existed since 0040 but referenced nothing, and every historical value is the
--   client's attempt id — a real turn row for those does not exist and never will, so the
--   old values are cleared first: a foreign key cannot be added over rows that point at
--   nothing, and turning them into NULL is the honest statement (the call happened during a
--   turn whose trace was not recorded).
--
-- Writes are best-effort (turnTrace.ts swallows its own failures): a lost trace row must
-- never cost the owner a turn, exactly like buzzy_tool_calls.

CREATE TABLE IF NOT EXISTS buzzy_turns (
  turn_id           TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  job_id            TEXT,
  session_id        TEXT,
  surface           TEXT NOT NULL DEFAULT 'text',   -- text | voice
  lane              TEXT,                           -- text | audio (which lane answered)
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at          TIMESTAMPTZ,
  latency_ms        INTEGER,
  -- Per-stage latency this turn spent, in ms: extract, art, look, llm, honcho, ttft, ttfa.
  -- JSONB rather than fixed columns because the stage set grows and an old row must keep
  -- reading as itself (a missing key is "not measured", which is not zero).
  stage_ms          JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- The hash of everything the model was told: system prompt + this turn's notes. A hash, so
  -- "did the prompt change between these two turns?" is one comparison and no words are kept.
  prompt_version    TEXT,
  -- Every model this turn's calls burned, in the order they were tried (the ladder's
  -- fallbacks included). JSONB array of strings.
  models            JSONB NOT NULL DEFAULT '[]'::jsonb,
  tokens_in         INTEGER,
  tokens_out        INTEGER,
  tokens_total      INTEGER,
  -- NULL when any call reported no usage, or when a model had no published price: unknown
  -- is not zero (the same rule buzzy_chat_messages follows, 15620 §3).
  cost_usd          NUMERIC,
  tools_offered     JSONB NOT NULL DEFAULT '[]'::jsonb,   -- ["web_search", …]
  -- [{tool, round, ok, code, ms, gate}] — the round is which model-paced loop pass made the
  -- call, so "six calls over three rounds" is visible instead of inferred.
  tools_called      JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Why the tool surface was open: the asks and gates that put tools in front of the model.
  selection_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,   -- ["draft_gate", "browser", …]
  guards_fired      JSONB NOT NULL DEFAULT '[]'::jsonb,   -- ["citation_markers", …]
  finish_reason     TEXT,                                 -- the model's own stop reason
  error_code        TEXT,                                 -- the turn's code, when it failed
  ok                BOOLEAN,
  tool_limit_hit    BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The list read is always one account's newest turns; the day filter rides the same index.
CREATE INDEX IF NOT EXISTS idx_buzzy_turns_user_time
  ON buzzy_turns (user_id, started_at DESC);
-- One session's turns, in order: the conversation-level view.
CREATE INDEX IF NOT EXISTS idx_buzzy_turns_session_time
  ON buzzy_turns (session_id, started_at DESC)
  WHERE session_id IS NOT NULL;
-- "every turn that called web_search" / "every turn a guard fired on" is a containment query.
CREATE INDEX IF NOT EXISTS idx_buzzy_turns_tools
  ON buzzy_turns USING GIN (tools_called jsonb_path_ops);
CREATE INDEX IF NOT EXISTS idx_buzzy_turns_guards
  ON buzzy_turns USING GIN (guards_fired jsonb_path_ops);

-- The join key, now enforced. Historical values (client attempt ids) point at no turn row.
UPDATE buzzy_tool_calls tc
SET turn_id = NULL
WHERE tc.turn_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM buzzy_turns t WHERE t.turn_id = tc.turn_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'buzzy_tool_calls_turn_id_fkey'
  ) THEN
    ALTER TABLE buzzy_tool_calls
      ADD CONSTRAINT buzzy_tool_calls_turn_id_fkey
      FOREIGN KEY (turn_id) REFERENCES buzzy_turns (turn_id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_buzzy_tool_calls_turn
  ON buzzy_tool_calls (turn_id)
  WHERE turn_id IS NOT NULL;
