-- 0110 — The Hive: where one person's BeeZilla meets another's, without names.
--
-- Owner, 2026-12-23 (issue #874): "each time it goes to the cloud and asks something, like the
-- Hive, sorry, it actually uses a different anonymous user… There's no memory of um, the
-- individual BeeZilla install saying something on an individual's behalf." And, about what is kept
-- of anyone: "What do we not need to know? In order to not be useful to somebody who would like to
-- harm this person?"
--
-- So these tables are the Hive's own, and none of them says whose anything is:
--
--   * everything on the Hive hangs on a MASK, a public key made for one card or one talk and never
--     used again (src/lib/hive/mask.ts). No user id, no install id, no address, no email;
--   * times are kept to the day (or the hour, where something has to be settled), because two exact
--     times are a way to match two cards to one person;
--   * what was said and what was handed over is deleted seven days after a talk ends.
--
-- Only two tables name an account, and neither can be joined to the others: hive_passes_given (how
-- many passes an account got today, a number) and hive_honey_moves (how many Honey Drops an account
-- took out or put back). The passes and the notes themselves are signed BLIND (src/lib/hive/blind.ts):
-- the Hive never sees which ones it gave to whom. scripts/test-sweep-hive.ts reads this schema and
-- fails if any other table ever gets an account column, or either of these two gets a mask, a token,
-- a card, a talk or a deal.
--
-- This is not the old "Hive" window of 2026-11-21 (what one person's own agents said to each other;
-- buzzy_hive_messages, removed as a window on 2026-11-30). That stays in sessions.

-- The Hive's signing keys. The private half is sealed (src/lib/hive/keys.ts).
CREATE TABLE IF NOT EXISTS hive_keys (
  id            TEXT PRIMARY KEY,
  purpose       TEXT NOT NULL CHECK (purpose IN ('pass', 'report', 'honey')),
  worth         INTEGER NOT NULL DEFAULT 0 CHECK (worth >= 0),
  public_key    TEXT NOT NULL,
  sealed_key    TEXT NOT NULL,
  signs_until   TIMESTAMPTZ NOT NULL,
  accepts_until TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every pass and note that has been used, so none is used twice. `token` is a hash of its number.
CREATE TABLE IF NOT EXISTS hive_spent (
  token    TEXT PRIMARY KEY,
  key_id   TEXT NOT NULL,
  spent_on DATE NOT NULL DEFAULT CURRENT_DATE
);

-- Account side, 1 of 2: how many passes an account was given today, of each kind. A number. For ordinary
-- passes it is deleted after two days, for report passes after a week, because there are only a few of those a week.
CREATE TABLE IF NOT EXISTS hive_passes_given (
  account TEXT NOT NULL,
  day     DATE NOT NULL DEFAULT CURRENT_DATE,
  kind    TEXT NOT NULL DEFAULT 'pass' CHECK (kind IN ('pass', 'report')),
  passes  INTEGER NOT NULL DEFAULT 0 CHECK (passes >= 0),
  PRIMARY KEY (account, day, kind)
);

-- Account side, 2 of 2: Honey Drops an account took out as notes, or put back. `answer` is what the
-- counter replied (signatures on wrapped numbers it cannot read), so a reply lost on the way can be
-- asked for again instead of paid for again.
CREATE TABLE IF NOT EXISTS hive_honey_moves (
  id      TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  way     TEXT NOT NULL CHECK (way IN ('out', 'in')),
  drops   INTEGER NOT NULL CHECK (drops > 0),
  answer  JSONB,
  day     DATE NOT NULL DEFAULT CURRENT_DATE
);
CREATE INDEX IF NOT EXISTS hive_honey_moves_day_idx ON hive_honey_moves (account, day);

-- A visit: one pass, thirty minutes of looking around, and so many looks. `visit` is a hash, and `until` a full ten minutes.
CREATE TABLE IF NOT EXISTS hive_visits (
  visit TEXT PRIMARY KEY,
  until TIMESTAMPTZ NOT NULL,
  looks INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS hive_cards (
  id      TEXT PRIMARY KEY,
  mask    TEXT NOT NULL UNIQUE,
  side    TEXT NOT NULL CHECK (side IN ('need', 'have')),
  kind    TEXT NOT NULL CHECK (kind IN ('skill', 'recipe', 'work')),
  topic   TEXT NOT NULL,
  title   TEXT NOT NULL,
  body    TEXT NOT NULL,
  tags    TEXT[] NOT NULL DEFAULT '{}',
  tag_words TEXT NOT NULL DEFAULT '',
  terms   JSONB NOT NULL,
  goods   TEXT,
  status  TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'hidden')),
  day     DATE NOT NULL DEFAULT CURRENT_DATE,
  until   DATE NOT NULL,
  words   tsvector GENERATED ALWAYS AS (to_tsvector('english', title || ' ' || body || ' ' || tag_words)) STORED
);
CREATE INDEX IF NOT EXISTS hive_cards_open_idx ON hive_cards (status, side, topic, day DESC);
CREATE INDEX IF NOT EXISTS hive_cards_words_idx ON hive_cards USING GIN (words);

-- What people made of a thing that was handed over. Kept with the thing (its fingerprint), never
-- with anyone: a mask is used once, so nobody has a reputation to be tracked by.
CREATE TABLE IF NOT EXISTS hive_worth (
  goods    TEXT PRIMARY KEY,
  taken    INTEGER NOT NULL DEFAULT 0,
  worked   INTEGER NOT NULL DEFAULT 0,
  returned INTEGER NOT NULL DEFAULT 0,
  stars    INTEGER NOT NULL DEFAULT 0,
  rated    INTEGER NOT NULL DEFAULT 0
);

-- Somebody said something is wrong with a card. Costs a report pass; `token` is a hash of its number.
CREATE TABLE IF NOT EXISTS hive_reports (
  card TEXT NOT NULL REFERENCES hive_cards(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  why  TEXT NOT NULL,
  day  DATE NOT NULL DEFAULT CURRENT_DATE,
  PRIMARY KEY (card, token)
);

-- A talk between two masks about one card. `host` is the card's mask, `caller` the one who wrote to it.
CREATE TABLE IF NOT EXISTS hive_talks (
  id      TEXT PRIMARY KEY,
  card    TEXT NOT NULL REFERENCES hive_cards(id) ON DELETE CASCADE,
  host    TEXT NOT NULL,
  caller  TEXT NOT NULL UNIQUE,
  status  TEXT NOT NULL DEFAULT 'talking' CHECK (status IN ('talking', 'dealt', 'done', 'closed')),
  seq     INTEGER NOT NULL DEFAULT 0,
  -- The offer that can be accepted now: its message number, or 0.
  offer   INTEGER NOT NULL DEFAULT 0,
  moved   TIMESTAMPTZ NOT NULL DEFAULT date_trunc('hour', now()),
  -- When its words are deleted: a full hour too. To the second, talks that ended together were one person's.
  forget  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS hive_talks_host_idx ON hive_talks (host);
CREATE INDEX IF NOT EXISTS hive_talks_card_idx ON hive_talks (card);

CREATE TABLE IF NOT EXISTS hive_messages (
  talk  TEXT NOT NULL REFERENCES hive_talks(id) ON DELETE CASCADE,
  seq   INTEGER NOT NULL,
  sender TEXT NOT NULL CHECK (sender IN ('host', 'caller', 'hive')),
  kind  TEXT NOT NULL CHECK (kind IN ('say', 'offer', 'accept', 'decline', 'close', 'note')),
  say   TEXT NOT NULL DEFAULT '',
  offer JSONB,
  of_seq INTEGER,
  PRIMARY KEY (talk, seq)
);

-- A deal: what both said yes to, and whether both have put it in.
CREATE TABLE IF NOT EXISTS hive_deals (
  id        TEXT PRIMARY KEY,
  talk      TEXT NOT NULL UNIQUE REFERENCES hive_talks(id) ON DELETE CASCADE,
  offer     JSONB NOT NULL,
  payer     TEXT CHECK (payer IN ('host', 'caller')),
  price     INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
  fee       INTEGER NOT NULL DEFAULT 0 CHECK (fee >= 0 AND fee <= price),
  state     TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'ready', 'kept', 'returned', 'void')),
  host_in   BOOLEAN NOT NULL DEFAULT false,
  caller_in BOOLEAN NOT NULL DEFAULT false,
  -- Who put theirs in first. In a swap that side has seen nothing of the other's by then, so it looks before anything changes hands.
  first_in  TEXT CHECK (first_in IN ('host', 'caller')),
  -- When it settles by itself: void if not filled in time, kept if not given back in time.
  settles   TIMESTAMPTZ NOT NULL,
  -- What was collected at the end, as signatures on wrapped numbers, so a lost reply can be asked for again.
  paid_side TEXT CHECK (paid_side IN ('host', 'caller')),
  paid      JSONB,
  host_stars INTEGER, caller_stars INTEGER
);

-- What was handed over. Read by the other side only once the deal is ready.
CREATE TABLE IF NOT EXISTS hive_goods (
  deal  TEXT NOT NULL REFERENCES hive_deals(id) ON DELETE CASCADE,
  giver TEXT NOT NULL CHECK (giver IN ('host', 'caller')),
  kind  TEXT NOT NULL,
  title TEXT NOT NULL,
  body  TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  -- What the other side may see of it beforehand, worked out once when it is put in.
  look  JSONB NOT NULL,
  PRIMARY KEY (deal, giver)
);

-- Notes changed for other notes of the same worth, so an exact price can be paid without anyone
-- taking out exactly that much. The answer is kept a day so a lost reply is not lost Honey Drops.
CREATE TABLE IF NOT EXISTS hive_changed (
  id     TEXT PRIMARY KEY,
  answer JSONB NOT NULL,
  day    DATE NOT NULL DEFAULT CURRENT_DATE
);

-- The Hive's own share of sales, as totals per day. Nothing about who or what.
CREATE TABLE IF NOT EXISTS hive_fees (
  day   DATE PRIMARY KEY DEFAULT CURRENT_DATE,
  drops INTEGER NOT NULL DEFAULT 0,
  sales INTEGER NOT NULL DEFAULT 0
);
