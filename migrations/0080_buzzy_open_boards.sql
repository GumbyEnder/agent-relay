-- 0065 — the three privacy modes do what their words say (owner, 2026-11-28).
--
-- Owner's words, exactly:
--   "The tooltip for advocacy mode. Should be, BZilla looks for opportunities. for
--    collaboration between your account and others to your benefit.
--    Lockdown: Beezilla goes the extra mile to protect your data. no web lookups, and no
--    music, picture or 3D makers. The Inspiration wall is hidden. But your messages still
--    reach the AI provider that answers you; that is how the website works.
--    Open: Your boards and work are shared with everyone so they can build on your work and
--    send you back positive changes.
--    You should also update them to work like that"
--
-- So Open now SHARES: while a person is in Open, their boards are readable by everyone
-- signed in to BeeZilla, who can build on them (a copy in their own account) and send back
-- changes (additions and improvements only) for the owner to accept or decline.
-- Advocate keeps the person's own work private and looks through what people share openly
-- for work that could help them. Lockdown is unchanged. See src/lib/buzzy/openBoards.ts.
--
-- open_since: when the person said yes to sharing (the window's "Yes, share my boards").
-- Boards are shared only while mode = 'open' AND open_since IS NOT NULL; leaving Open
-- clears it, so sharing stops at once.
-- open_handle: a public name for the person's shared boards in addresses (oh_ + 20 hex),
-- so no account id is ever shown to anyone else.
ALTER TABLE buzzy_privacy_mode ADD COLUMN IF NOT EXISTS open_since TIMESTAMPTZ;
ALTER TABLE buzzy_privacy_mode ADD COLUMN IF NOT EXISTS open_handle TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS buzzy_privacy_mode_handle
  ON buzzy_privacy_mode (open_handle) WHERE open_handle IS NOT NULL;

-- Nobody is moved into sharing without saying yes. Open used to mean "nothing is
-- published automatically"; anyone who chose it then chose THAT, which is what Advocate
-- now gives them. They can pick Open again, and it asks first.
UPDATE buzzy_privacy_mode SET mode = 'advocate', updated_at = now()
  WHERE mode = 'open' AND open_since IS NULL;
ALTER TABLE buzzy_privacy_mode ALTER COLUMN mode SET DEFAULT 'advocate';

-- "Build on your work": a copy of someone's open board (and the files on it), made into a
-- new conversation in the builder's account. source_state is the copy as it started (and,
-- after each answered offer, with that offer folded in), so what the builder added or
-- improved since can be told apart from what was already offered.
CREATE TABLE IF NOT EXISTS buzzy_board_builds (
  id              TEXT PRIMARY KEY,               -- bb_ + 16 hex
  user_id         TEXT NOT NULL,                  -- the builder
  board_id        TEXT NOT NULL,                  -- the builder's new conversation id
  source_user_id  TEXT NOT NULL,                  -- whose open board it was
  source_board_id TEXT NOT NULL,
  source_title    TEXT NOT NULL DEFAULT '',
  source_rev      INTEGER NOT NULL DEFAULT 0,
  source_state    JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS buzzy_board_builds_board ON buzzy_board_builds (user_id, board_id);
-- One copy per person and board: asking again opens the copy they have.
CREATE UNIQUE INDEX IF NOT EXISTS buzzy_board_builds_once ON buzzy_board_builds (user_id, source_user_id, source_board_id);
CREATE INDEX IF NOT EXISTS buzzy_board_builds_source ON buzzy_board_builds (source_user_id, source_board_id);

-- "Send you back positive changes": what a builder added or improved, offered to the
-- board's owner. Nothing reaches the owner's board until they choose Accept, and nothing of
-- theirs is ever removed by one (removals are not sent). Each send is its own row: one still
-- waiting becomes 'replaced', so an Accept always names exactly the offer the owner saw.
CREATE TABLE IF NOT EXISTS buzzy_board_changes (
  id            TEXT PRIMARY KEY,                 -- bc_ + 16 hex
  build_id      TEXT NOT NULL,
  from_user_id  TEXT NOT NULL,
  from_board_id TEXT NOT NULL,
  to_user_id    TEXT NOT NULL,
  to_board_id   TEXT NOT NULL,
  -- { added: [cards], improved: [{ id, before, after }], links: [links] }
  changes       JSONB NOT NULL,
  summary       TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'declined', 'replaced')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS buzzy_board_changes_to ON buzzy_board_changes (to_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS buzzy_board_changes_from ON buzzy_board_changes (from_user_id, created_at DESC);
-- One waiting offer per build.
CREATE UNIQUE INDEX IF NOT EXISTS buzzy_board_changes_waiting
  ON buzzy_board_changes (build_id) WHERE status = 'waiting';
