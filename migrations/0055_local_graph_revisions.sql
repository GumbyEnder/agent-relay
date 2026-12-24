-- Desktop 0.3.x: preserve the authored graph, not run state or approvals.
-- Use the hosted revision table shape, but leave the five runnable node
-- kinds in 0049 untouched. This is not the hosted 0063 editor migration.
CREATE TABLE IF NOT EXISTS buzzy_graph_revisions (
  id             BIGSERIAL PRIMARY KEY,
  graph_id       TEXT NOT NULL REFERENCES buzzy_graphs(id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL,
  revision       INTEGER NOT NULL,
  spec           JSONB NOT NULL,
  thumb_asset_id TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (graph_id, revision)
);

CREATE INDEX IF NOT EXISTS buzzy_graph_revisions_graph_idx
  ON buzzy_graph_revisions (graph_id, revision DESC);

-- An upgrade can preserve the last saved document; it cannot recreate
-- older versions from the counter. Never substitute a frozen run.
INSERT INTO buzzy_graph_revisions (graph_id, user_id, revision, spec, created_at)
SELECT id, user_id, version, spec, updated_at
FROM buzzy_graphs
WHERE version > 0 AND spec <> '{}'::jsonb
ON CONFLICT (graph_id, revision) DO NOTHING;
