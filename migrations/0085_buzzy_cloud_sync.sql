-- 0085 — The cloud comes down; this computer stays here.
--
-- Owner, 2026-11-30: "if you create a session, a box, anything in the cloud version, that it
-- pushes that down to your local version. But the stuff on your local version does not go to
-- the cloud version by default. And that it should know that, like the agents should know that
-- and make that clear to the user. That they have to deliberately want that change to be pushed
-- to the cloud for that to be done for them."
--
-- One migration for both sides, because both run the same code (the website on Postgres, the
-- BeeZilla app on a computer on PGlite). cloudSync.ts says which side a process is.
--
-- The cloud's side:
-- buzzy_sync_devices: the computers a person linked to their account. The computer holds a
--   long random key; only its sha256 is kept here, so a copy of this table opens nothing.
--   `revoked_at` is Unlink on the website: the key stops working at once.
-- buzzy_sync_link_codes: the short code a computer shows while it waits ("ABCD-EFGH"). The
--   person types it (or follows the link) on the website and says yes there, signed in; only
--   then can the computer collect its key. The computer's half (the device code) is kept as a
--   hash too. Ten minutes, one use.
--
-- The computer's side:
-- buzzy_sync_link: this computer's link to a cloud account, per person here: where the cloud
--   is, the key (sealed with userKeys.sealSecret, never in clear), and how far it has brought
--   things down (`cursors`, one per kind of thing).
-- buzzy_sync_map: every row that is in both places, with its key here and its key in the
--   cloud (they differ for files and messages: each side numbers its own). `origin` says where
--   it was made: 'cloud' (brought down) or 'here' (made here and pushed). `local_hash` is what
--   the row looked like here right after the last bring-down or push, so a later change here
--   is seen, and never overwritten: when the cloud changed it too, `state` is 'both_changed'
--   and the cloud's copy waits in `cloud_row` until the person picks one. A row made here that
--   is NOT in this table has never left this computer — that is the default, and the point.
-- buzzy_sync_offers: "Push this to the cloud?" waiting for the person's yes in a conversation
--   (BeeZilla asks; only the person's press of Yes pushes). One use, an hour.
--
-- sync_at on six tables: when a row arrived on THIS side. Those rows keep the time they were
-- made (a message pushed today from a computer still says it was written yesterday), so "made
-- since I last looked" cannot be read from that time: a second computer that already looked
-- past yesterday would never see it. sync_at is what a computer's cursor follows instead. A
-- constant default (now() is stable), so adding it does not rewrite the tables.
--
-- No foreign keys, as in 0065-0084: the account deletion list (portability.ts) removes these
-- with the rest of the person's rows.

-- A board's History says where an entry came from: 'cloud' (it came down from the cloud, in
-- the app) and 'pushed' (a computer pushed it, on the website) join 'save' and 'restore'. Each
-- starts its own entry, so the board as it was before stays in History to go back to.
ALTER TABLE buzzy_whiteboard_versions DROP CONSTRAINT IF EXISTS buzzy_whiteboard_versions_reason_check;
ALTER TABLE buzzy_whiteboard_versions ADD CONSTRAINT buzzy_whiteboard_versions_reason_check
  CHECK (reason IN ('save', 'restore', 'cloud', 'pushed'));

-- Which agent each starter marker gave (agents.ts ensureSeeded): every account is given Code
-- Monkey and a grey bunny, on the website and again in the app, each with its own id. Knowing
-- which agent is the starter lets the two be paired instead of doubled when the cloud comes
-- down. Existing markers are filled in from the agent written by the same statement (same
-- created_at as the marker's seeded_at), preferring the starter's own creature.
ALTER TABLE buzzy_agent_seed ADD COLUMN IF NOT EXISTS agent_id TEXT;
ALTER TABLE buzzy_agent_starters ADD COLUMN IF NOT EXISTS agent_id TEXT;
UPDATE buzzy_agent_seed s SET agent_id = (
  SELECT a.id FROM buzzy_agents a WHERE a.user_id = s.user_id AND a.created_at = s.seeded_at
  ORDER BY (a.creature = 'bunny') DESC, a.id LIMIT 1)
WHERE s.agent_id IS NULL;
UPDATE buzzy_agent_starters s SET agent_id = (
  SELECT a.id FROM buzzy_agents a WHERE a.user_id = s.user_id AND a.created_at = s.seeded_at
  ORDER BY (a.creature = 'monkey') DESC, a.id LIMIT 1)
WHERE s.agent_id IS NULL AND s.starter = 'code-monkey';

ALTER TABLE buzzy_chat_messages ADD COLUMN IF NOT EXISTS sync_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS sync_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE buzzy_chat_pictures ADD COLUMN IF NOT EXISTS sync_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE buzzy_asset_tags ADD COLUMN IF NOT EXISTS sync_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE buzzy_picture_looks ADD COLUMN IF NOT EXISTS sync_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE buzzy_document_versions ADD COLUMN IF NOT EXISTS sync_at TIMESTAMPTZ NOT NULL DEFAULT now();
-- A change to one of these rows (new search words for a file, a new look at a picture) is a new
-- arrival too, so every UPDATE moves sync_at, whichever code path made it.
-- (No (user_id, sync_at) index here: building one on the live message and file tables would hold
-- their writes for the length of the build. The pull reads one person's rows; add the indexes
-- CONCURRENTLY, outside a migration, when those tables grow — docs/beezilla/CLOUD-SYNC.md.)
CREATE OR REPLACE FUNCTION buzzy_sync_at_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.sync_at := now();
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS buzzy_chat_messages_sync_at ON buzzy_chat_messages;
CREATE TRIGGER buzzy_chat_messages_sync_at BEFORE UPDATE ON buzzy_chat_messages FOR EACH ROW EXECUTE FUNCTION buzzy_sync_at_touch();
DROP TRIGGER IF EXISTS buzzy_assets_sync_at ON buzzy_assets;
CREATE TRIGGER buzzy_assets_sync_at BEFORE UPDATE ON buzzy_assets FOR EACH ROW EXECUTE FUNCTION buzzy_sync_at_touch();
DROP TRIGGER IF EXISTS buzzy_chat_pictures_sync_at ON buzzy_chat_pictures;
CREATE TRIGGER buzzy_chat_pictures_sync_at BEFORE UPDATE ON buzzy_chat_pictures FOR EACH ROW EXECUTE FUNCTION buzzy_sync_at_touch();
DROP TRIGGER IF EXISTS buzzy_asset_tags_sync_at ON buzzy_asset_tags;
CREATE TRIGGER buzzy_asset_tags_sync_at BEFORE UPDATE ON buzzy_asset_tags FOR EACH ROW EXECUTE FUNCTION buzzy_sync_at_touch();
DROP TRIGGER IF EXISTS buzzy_picture_looks_sync_at ON buzzy_picture_looks;
CREATE TRIGGER buzzy_picture_looks_sync_at BEFORE UPDATE ON buzzy_picture_looks FOR EACH ROW EXECUTE FUNCTION buzzy_sync_at_touch();
DROP TRIGGER IF EXISTS buzzy_document_versions_sync_at ON buzzy_document_versions;
CREATE TRIGGER buzzy_document_versions_sync_at BEFORE UPDATE ON buzzy_document_versions FOR EACH ROW EXECUTE FUNCTION buzzy_sync_at_touch();

CREATE TABLE IF NOT EXISTS buzzy_sync_devices (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  email        TEXT,
  name         TEXT NOT NULL DEFAULT '',
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ,
  last_push_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS buzzy_sync_devices_user_idx ON buzzy_sync_devices (user_id);

CREATE TABLE IF NOT EXISTS buzzy_sync_link_codes (
  code_hash    TEXT PRIMARY KEY,
  user_code    TEXT NOT NULL UNIQUE,
  device_name  TEXT NOT NULL DEFAULT '',
  user_id      TEXT,
  user_email   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  approved_at  TIMESTAMPTZ,
  used_at      TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS buzzy_sync_link (
  user_id             TEXT PRIMARY KEY,
  cloud_url           TEXT NOT NULL,
  device_id           TEXT,
  token_sealed        TEXT,
  cloud_email         TEXT,
  cloud_account       TEXT,
  pending_code_sealed TEXT,
  pending_user_code   TEXT,
  pending_verify_url  TEXT,
  pending_expires_at  TIMESTAMPTZ,
  linked_at           TIMESTAMPTZ,
  cursors             JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_pull_at        TIMESTAMPTZ,
  last_pull_ok        BOOLEAN,
  last_pull_note      TEXT NOT NULL DEFAULT '',
  brought_down        INTEGER NOT NULL DEFAULT 0,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS buzzy_sync_map (
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  local_key   TEXT NOT NULL,
  cloud_key   TEXT NOT NULL,
  origin      TEXT NOT NULL CHECK (origin IN ('cloud', 'here')),
  cloud_stamp TEXT,
  local_hash  TEXT,
  state       TEXT NOT NULL DEFAULT 'same' CHECK (state IN ('same', 'both_changed')),
  cloud_row   JSONB,
  synced_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, local_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS buzzy_sync_map_cloud_idx ON buzzy_sync_map (user_id, kind, cloud_key);

CREATE TABLE IF NOT EXISTS buzzy_sync_offers (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  items      JSONB NOT NULL,
  summary    TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS buzzy_sync_offers_user_idx ON buzzy_sync_offers (user_id, created_at);
