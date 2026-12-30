-- 0091: which Zilla agent a scheduled job belongs to.
--
-- Owner, 2026-12-08: "scheduled tasks … should be one of those tabs. And you should be able
-- to see all of the things that are recurring that happen for the current bot that you have
-- selected … switch bots right then and there … from Code Monkey … instead of from Bizilla."
--
-- agent_id is the agent the job was set up with (the Talk turn's agent, or the agent the
-- page named when it made the job). NULL means BeeZilla: every job made before this, and
-- every job BeeZilla itself sets up. Nothing is backfilled — no agent is invented for an
-- existing row.
ALTER TABLE buzzy_scheduled_jobs
  ADD COLUMN IF NOT EXISTS agent_id TEXT;

CREATE INDEX IF NOT EXISTS idx_buzzy_scheduled_user_agent
  ON buzzy_scheduled_jobs (user_id, agent_id);

COMMENT ON COLUMN buzzy_scheduled_jobs.agent_id IS
  'The Zilla agent the job belongs to (buzzy_agents.id). NULL = BeeZilla.';
