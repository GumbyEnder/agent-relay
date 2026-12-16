-- 0087 — What the Zilla agents say to each other is kept in the conversation it was said in.
--
-- Owner, 2026-11-30: "We are going to destroy the future where the agents can see the chats they
-- have with one another in something called hive above the bots -- instead we will keep these in
-- sessions -- Make it so that bots can speak with one another, and that when they do, they see
-- each other's face. Like not the bots, but you will see in the session."
--
-- The Hive window is gone, and with it the route that listed every line a person's agents ever
-- said. The lines stay in buzzy_hive_messages (0083; the table keeps its name, so nothing already
-- said is lost), and from now on they are read per conversation (agentTalk.ts): a conversation
-- shows its exchanges with both bots' faces, and the session lists show which bots spoke in each.
-- That is a read by (user_id, session_id), which this index serves; 0083's (user_id, id) index
-- served the window's "everything after the last line I saw".
--
-- Nothing else changes: no column is added or dropped, and no row is touched. The old "note" lines
-- ("Bunnyzilla took on a job: calendars") stay where they are and are no longer shown or written.
-- Lines are no longer cut to a person's newest 2000: an exchange now belongs to its conversation
-- and lives as long as it does, like the conversation's own messages.

CREATE INDEX IF NOT EXISTS buzzy_hive_messages_session_idx
  ON buzzy_hive_messages (user_id, session_id, id);