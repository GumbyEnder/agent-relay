-- Undo 0091: the jobs stay; only whose they are is forgotten (they all read as BeeZilla's).
DROP INDEX IF EXISTS idx_buzzy_scheduled_user_agent;
ALTER TABLE buzzy_scheduled_jobs DROP COLUMN IF EXISTS agent_id;
