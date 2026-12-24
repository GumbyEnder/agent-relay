-- 0104 — the Orchestration Store lists open-source orchestrations (owner, 2026-12-23).
--
-- #604 / CR-50: "sell this orchestration. Trade for honey drop or honey, or open source it…"
-- #767 (060e7ed0) removed the money choices from the share chooser; this table is the
-- listing side that was left: one row per open-source listing a person made, built the
-- same way as a page share (0064) — a copy made at the moment they confirmed, from
-- their own rows, only what the window listed. Nothing is listed without the confirm.
--
-- Open-source only: terms is pinned to 'open' by the CHECK below, and there is no price,
-- charge, payout or Drops column anywhere here. A paid tier is a separate future decision
-- (issue #604); it would need its own migration and its own ledger decision, and this
-- table deliberately has nothing for money to land in. See src/lib/buzzy/storeListings.ts.
--
-- One live listing per person, board and area: listing again updates the copy (same id)
-- instead of piling up rows. Turning a listing off sets revoked_at AND empties the copy,
-- so nothing lingers in the table. The store front reads only live rows.

CREATE TABLE IF NOT EXISTS buzzy_store_listings (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  -- The conversation/board the listing was made from ('talk' for the scratch board).
  board_id   TEXT NOT NULL,
  -- The area that was listed. The store lists areas, the way the chooser does.
  area_id    TEXT NOT NULL,
  -- Only 'open' can exist (CHECK below). The store has no price and takes no payment.
  terms      TEXT NOT NULL DEFAULT 'open' CHECK (terms = 'open'),
  -- 'yes' | 'no' | 'ask' — the author's answer about showing what it made as examples
  -- in Inspiration and Recipes. 'ask' is the answer they have not given yet.
  examples   TEXT NOT NULL DEFAULT 'ask' CHECK (examples IN ('yes', 'no', 'ask')),
  -- { v: 1, title, about, listedAt, nodes: [...], links: [...] } — the area's graph,
  -- built on the server from the person's own rows ("Who it serves" left blank),
  -- capped (600 KB) and text-only, the same discipline as a page share. '{}' once
  -- turned off.
  snapshot   JSONB NOT NULL,
  bytes      INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS buzzy_store_listings_user ON buzzy_store_listings (user_id, created_at DESC);
-- The store front: what anyone can open, newest first.
CREATE INDEX IF NOT EXISTS buzzy_store_listings_live ON buzzy_store_listings (created_at DESC) WHERE revoked_at IS NULL;
-- One live listing per person, board and area.
CREATE UNIQUE INDEX IF NOT EXISTS buzzy_store_listings_live_area
  ON buzzy_store_listings (user_id, board_id, area_id) WHERE revoked_at IS NULL;