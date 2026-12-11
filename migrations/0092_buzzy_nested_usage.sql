-- BZ007: bot-to-bot completions spend tokens independently of the final chat
-- reply. Keep their usage in the capability ledger, without adding invisible
-- messages to the transcript or losing spend when the parent turn fails.
ALTER TABLE bz_usage
  ADD COLUMN IF NOT EXISTS prompt_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS completion_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS total_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(10,6);
