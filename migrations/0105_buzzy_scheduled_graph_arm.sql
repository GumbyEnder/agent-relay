-- 0105: CR-43 (#597) — a scheduled job can be the cron arm of a saved orchestration.
--
-- graph_id NULL (every existing row) = an ordinary prompt job, unchanged: when it is
-- due the runner feeds its prompt to the chat loop and lands a draft in the approve
-- queue. graph_id set = when it is due the runner starts that graph through startRun
-- instead, so the run stops at every approval gate exactly like the Run button does.
--
-- The arm is written by saveOrchestrationGraph in the same transaction as the graph
-- itself, and re-derived on every save (the old arm rows for that graph are removed
-- first), so a flow that loses its schedule trigger loses its arm too. Deleting the
-- graph removes the arm with it.
--
-- FK + CASCADE rather than a manual delete in deleteGraph: buzzy_graphs rows are
-- removed by more than one path (the graphs route, the portable export), and an arm
-- must never outlive the flow it fires.
ALTER TABLE buzzy_scheduled_jobs
  ADD COLUMN IF NOT EXISTS graph_id TEXT REFERENCES buzzy_graphs(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS buzzy_scheduled_jobs_graph_idx
  ON buzzy_scheduled_jobs (graph_id) WHERE graph_id IS NOT NULL;