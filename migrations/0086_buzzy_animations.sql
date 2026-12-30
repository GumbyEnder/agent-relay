-- 0086 — the animations BeeZilla made from the person's pictures (owner, 2026-11-30: "use
-- Beezilla itself to animate each one of these into a GIF … create an image sequence that
-- we can turn into a GIF").
--
-- One row per picture animated: the picture it came from, the looping GIF, its frames as one
-- PNG sheet (the image sequence), the same animation inside a holder when one was asked for
-- (the blank head), and the motion plan that made them (src/lib/buzzy/animateTurn.ts). The
-- files themselves are ordinary Library files (buzzy_assets). "Keep going" reads this table
-- to know which pictures on the board are done.
--
-- The row goes with its GIF (ON DELETE CASCADE) and with the account (portability.ts).
-- (0085 is taken by the cloud sync's open pull request.)

CREATE TABLE IF NOT EXISTS buzzy_animations (
  id               BIGSERIAL PRIMARY KEY,
  user_id          TEXT NOT NULL,
  session_id       TEXT,
  source_asset_id  BIGINT REFERENCES buzzy_assets(id) ON DELETE SET NULL,
  -- NULL when the picture was kept as it is (the holder, or one the planner said to skip), so
  -- "keep going" doesn't come back to it.
  gif_asset_id     BIGINT REFERENCES buzzy_assets(id) ON DELETE CASCADE,
  frames_asset_id  BIGINT REFERENCES buzzy_assets(id) ON DELETE SET NULL,
  staged_asset_id  BIGINT REFERENCES buzzy_assets(id) ON DELETE SET NULL,
  -- What the picture shows, what the animation does, the frames, speed and motions.
  plan             JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- The model that planned it ('' when the shapes alone did: Lockdown, no model).
  model            TEXT NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS buzzy_animations_user_source ON buzzy_animations (user_id, source_asset_id);
