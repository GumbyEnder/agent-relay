-- Rollback of 0095: the ledger and the turn id on the cost row go away. Nothing is
-- reconstructed — the numbers were a record of calls already made, and re-deriving
-- them from buzzy_chat_messages would only re-create the final-reply-only undercount
-- this table exists to end.
DROP INDEX IF EXISTS buzzy_chat_messages_turn_idx;
ALTER TABLE buzzy_chat_messages DROP COLUMN IF EXISTS turn_id;
DROP INDEX IF EXISTS bz_usage_ledger_turn_idx;
DROP INDEX IF EXISTS bz_usage_ledger_user_time_idx;
DROP INDEX IF EXISTS bz_usage_ledger_call_idx;
DROP TABLE IF EXISTS bz_usage_ledger;
