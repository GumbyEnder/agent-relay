-- 0098 — video books (0096 and 0097 are taken by the open deal-memo pull request #347) (src/lib/buzzy/videoBookJob.ts, docs/beezilla/VIDEO-BOOK.md).
--
-- Owner, 2026-12-16: "create a skill or recipe within beezilla, which allows anyone to put in an
-- idea and get out a fully functioning audiobook. Audio, visual, complete."
--
-- buzzy_video_books  one row per video book: whose it is, the conversation (and so the Idea Board)
--                    it is drawn on, where the job stands, the person's own budget (NULL until they
--                    say one: the starter amount applies), and the book's whole record as JSON
--                    (brief, pillars, cast and their sheets and voices, scenes, beats, shots, music,
--                    what was spent, what BeeZilla last wrote on each board card). The made files
--                    themselves live in buzzy_assets like every other file; the record points at them.
--                    lease_until lets one worker own a running book at a time and lets a restarted
--                    server pick up a book whose worker died.
--
-- buzzy_video_book_notes  what BeeZilla last learned about making video books (character sheets,
--                    voices, music — "the cutting edge way in the last 3 months"), shared by every
--                    book and refreshed at most weekly. Generic notes from public web pages only:
--                    nothing from any person's book is ever written here.

CREATE TABLE IF NOT EXISTS buzzy_video_books (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  session_id   TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'running',   -- running | held | stopped | done | failed
  stage        TEXT NOT NULL DEFAULT 'plan',
  held_for     TEXT,                              -- budget | quota | answer | provider (when held)
  resume_at    TIMESTAMPTZ,                       -- held for a quota: when to try again
  budget_cents INTEGER,
  data         JSONB NOT NULL DEFAULT '{}'::jsonb,
  error        TEXT,
  lease_until  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS buzzy_video_books_user_idx ON buzzy_video_books (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS buzzy_video_books_session_idx ON buzzy_video_books (user_id, session_id);
CREATE INDEX IF NOT EXISTS buzzy_video_books_status_idx ON buzzy_video_books (status, updated_at);

CREATE TABLE IF NOT EXISTS buzzy_video_book_notes (
  topic      TEXT PRIMARY KEY,
  notes      TEXT NOT NULL DEFAULT '',
  sources    JSONB NOT NULL DEFAULT '[]'::jsonb,
  searches   INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
