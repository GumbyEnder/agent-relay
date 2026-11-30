-- Rollback of 0087: the lines are read per conversation without their index (a slower read of the
-- same rows). Nothing is deleted: the exchanges and the old notes stay in buzzy_hive_messages.
DROP INDEX IF EXISTS buzzy_hive_messages_session_idx;