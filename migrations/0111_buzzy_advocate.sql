-- 0111 — BeeZilla working for you: what it may do, what it is after, and what came of it.
--
-- Owner, 2026-12-23 (issue #874): "BeeZilla is an autonomous agent. That does things on your behalf.
-- In the background… that should be obvious to them. That has to be clear." And: "everything goes
-- through approval. By the human."
--
-- This is the person's own side of the Hive (the Hive's side is 0110 and knows no one). Everything
-- here belongs to one account, is deleted with it (portability.ts) and stays on the computer in the
-- app. The secrets (one-time keys, passes, notes of Honey Drops) are sealed (userKeys.ts sealSecret).

-- How much of the month's AI use BeeZilla may spend on its own, and when it works next.
-- `share` 0 until the person chooses: nothing runs in the background before that. `chosen_at` says
-- they chose (0 can be a choice). `renews_on`: the day of the month their AI plan starts over, if
-- they said; with an AI key of their own, BeeZilla keeps most of its share for the days before it.
-- `plan_size`: about how much they pay for that AI a month, if they said (ownPlan.ts); a small plan is
-- left alone. `limited_at`: when their own provider last answered "limit reached" (llm.ts), and
-- `limited_whole` whether that was the whole plan or only a limit for the moment. `cares`: what matters
-- more to them when offers are compared, if they said.
CREATE TABLE IF NOT EXISTS buzzy_advocate (
  user_id     TEXT PRIMARY KEY,
  share       INTEGER NOT NULL DEFAULT 0 CHECK (share IN (0, 3, 7, 10, 15, 20)),
  chosen_at   TIMESTAMPTZ,
  renews_on   INTEGER CHECK (renews_on BETWEEN 1 AND 31),
  plan_size   TEXT CHECK (plan_size IN ('small', 'medium', 'large', 'huge')),
  cares       TEXT CHECK (cares IN ('price', 'speed')),
  limited_at  TIMESTAMPTZ,
  limited_whole BOOLEAN NOT NULL DEFAULT false,
  paused      BOOLEAN NOT NULL DEFAULT false,
  next_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease       TEXT,
  lease_until TIMESTAMPTZ,
  thought_on  DATE,
  checked_on  DATE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The worker asks who is due, paused people too (what is agreed is finished), and whose server stopped half way.
CREATE INDEX IF NOT EXISTS buzzy_advocate_due_idx ON buzzy_advocate (next_at);
CREATE INDEX IF NOT EXISTS buzzy_advocate_lease_idx ON buzzy_advocate (lease_until) WHERE lease IS NOT NULL;

-- What it spent, per month, counted before each call so the share is a ceiling and not a report.
-- `month` also holds a few counters of a day or in all ('asked:', 'answering:', 'gave:',
-- 'head-start' and 'efficiency:', see advocateShare.ts, generousPool.ts and efficiency.ts).
CREATE TABLE IF NOT EXISTS buzzy_advocate_use (
  user_id  TEXT NOT NULL,
  month    TEXT NOT NULL,
  calls    INTEGER NOT NULL DEFAULT 0,
  tokens   BIGINT NOT NULL DEFAULT 0,
  cost_usd NUMERIC,
  PRIMARY KEY (user_id, month)
);

-- What it did, one plain sentence at a time, for the person to read.
CREATE TABLE IF NOT EXISTS buzzy_advocate_log (
  id      BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  what    TEXT NOT NULL,
  says    TEXT NOT NULL,
  goal_id TEXT,
  talk_id TEXT
);
CREATE INDEX IF NOT EXISTS buzzy_advocate_log_idx ON buzzy_advocate_log (user_id, id DESC);

-- What it is after for the person: something they need, or something they are good at.
--   title, body, tags  the words others would see: already without anything private;
--   why                what made BeeZilla think of it. For the person only; it never leaves;
--   limits             { honey, free, swap }: the most to pay (a need) or the price (a have);
--   mask               the sealed one-time key of its card on the Hive, once one is up.
CREATE TABLE IF NOT EXISTS buzzy_advocate_goals (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  side       TEXT NOT NULL CHECK (side IN ('need', 'have')),
  kind       TEXT NOT NULL DEFAULT 'skill',
  topic      TEXT NOT NULL DEFAULT 'other',
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  tags       JSONB NOT NULL DEFAULT '[]',
  why        TEXT NOT NULL DEFAULT '',
  from_you   BOOLEAN NOT NULL DEFAULT false,
  skill_id   TEXT,
  limits     JSONB NOT NULL DEFAULT '{}',
  state      TEXT NOT NULL DEFAULT 'idea' CHECK (state IN ('idea', 'asking', 'on', 'done', 'stopped')),
  card       TEXT,
  mask       TEXT,
  approval_id TEXT,
  looked_at  TIMESTAMPTZ,
  outcome    TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS buzzy_advocate_goals_idx ON buzzy_advocate_goals (user_id, state, updated_at DESC);

-- A talk its BeeZilla is having with another one, kept here for the person to read after the Hive
-- has forgotten it. `mask` is the sealed key BeeZilla speaks with there; `number` is how it looks to
-- them and `with_number` how they look to it. `asked`: the exact terms the person was asked about (a yes
-- counts for those and no others). `gives`: the skill of theirs that would change hands; `skill_id`: what
-- they got.
CREATE TABLE IF NOT EXISTS buzzy_advocate_talks (
  user_id     TEXT NOT NULL,
  id          TEXT NOT NULL,
  goal_id     TEXT NOT NULL,
  mask        TEXT NOT NULL,
  number      TEXT NOT NULL,
  with_number TEXT NOT NULL,
  you         TEXT NOT NULL CHECK (you IN ('host', 'caller')),
  card        JSONB NOT NULL,
  seq         INTEGER NOT NULL DEFAULT 0,
  answered    INTEGER NOT NULL DEFAULT 0,
  turns       INTEGER NOT NULL DEFAULT 0,
  messages    JSONB NOT NULL DEFAULT '[]',
  talk        JSONB,
  state       TEXT NOT NULL DEFAULT 'talking' CHECK (state IN ('talking', 'asking', 'dealt', 'done', 'closed')),
  approval_id TEXT,
  asked       TEXT NOT NULL DEFAULT '',
  gives       TEXT,
  skill_id    TEXT,
  outcome     TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS buzzy_advocate_talks_idx ON buzzy_advocate_talks (user_id, state, updated_at DESC);

-- Passes and notes of Honey Drops not used yet, and money requests not finished yet ('pending':
-- written before the request is sent, so a reply lost on the way is asked for again). Sealed.
-- `not_before`: earned notes go to the wallet at some later, random moment, not right after a sale.
CREATE TABLE IF NOT EXISTS buzzy_advocate_purse (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('pass', 'note', 'pending')),
  worth      INTEGER NOT NULL DEFAULT 0,
  why        TEXT NOT NULL DEFAULT '',
  sealed     TEXT NOT NULL,
  not_before TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS buzzy_advocate_purse_idx ON buzzy_advocate_purse (user_id, kind, worth);

-- The ways of doing things a person has: their own, written down, or taken from the Hive. BeeZilla
-- uses the ones that are on when the work fits.
CREATE TABLE IF NOT EXISTS buzzy_skills (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  title        TEXT NOT NULL,
  about        TEXT NOT NULL DEFAULT '',
  topic        TEXT NOT NULL DEFAULT 'other',
  words        TEXT NOT NULL DEFAULT '',
  kind         TEXT NOT NULL DEFAULT 'skill' CHECK (kind IN ('skill', 'recipe', 'work')),
  body         TEXT NOT NULL,
  source       TEXT NOT NULL CHECK (source IN ('yours', 'hive', 'web')),
  fingerprint  TEXT NOT NULL DEFAULT '',
  cautions     JSONB NOT NULL DEFAULT '[]',
  paid         INTEGER NOT NULL DEFAULT 0,
  earned       INTEGER NOT NULL DEFAULT 0,
  active       BOOLEAN NOT NULL DEFAULT true,
  used         INTEGER NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS buzzy_skills_idx ON buzzy_skills (user_id, active, updated_at DESC);

-- What BeeZilla asked, exactly what would leave, and what the person said.
CREATE TABLE IF NOT EXISTS buzzy_approvals (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  category    TEXT NOT NULL,
  risk        INTEGER NOT NULL CHECK (risk BETWEEN 1 AND 10),
  title       TEXT NOT NULL,
  why         TEXT NOT NULL DEFAULT '',
  leaves      JSONB NOT NULL DEFAULT '[]',
  honey       INTEGER NOT NULL DEFAULT 0 CHECK (honey >= 0),
  yes         TEXT NOT NULL DEFAULT 'Yes',
  no          TEXT NOT NULL DEFAULT 'No thanks',
  does        TEXT NOT NULL,
  data        JSONB NOT NULL DEFAULT '{}',
  dedupe      TEXT,
  status      TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'declined', 'expired', 'done', 'failed')),
  decided_by  TEXT CHECK (decided_by IN ('you', 'rule')),
  outcome     TEXT NOT NULL DEFAULT '',
  later_until TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at  TIMESTAMPTZ,
  expires_at  TIMESTAMPTZ NOT NULL DEFAULT now() + interval '14 days'
);
CREATE INDEX IF NOT EXISTS buzzy_approvals_idx ON buzzy_approvals (user_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS buzzy_approvals_once_idx ON buzzy_approvals (user_id, dedupe) WHERE dedupe IS NOT NULL AND status = 'waiting';

-- The standing answers: "approve for me now, and approve for me generally" and "don't even ask".
-- One row per kind of thing; the row '*' holds `up_to`: anything at that risk or lower needs no asking.
CREATE TABLE IF NOT EXISTS buzzy_approval_rules (
  user_id    TEXT NOT NULL,
  category   TEXT NOT NULL,
  rule       TEXT NOT NULL DEFAULT 'ask' CHECK (rule IN ('ask', 'auto', 'never')),
  up_to      INTEGER NOT NULL DEFAULT 0 CHECK (up_to BETWEEN 0 AND 9),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, category)
);

-- Keys that let another AI agent of the person's (Claude Code, Codex, their own) onto the Hive. Only
-- the hash is kept. Such a key opens the counter and nothing else of the account.
CREATE TABLE IF NOT EXISTS buzzy_hive_agent_keys (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  hint         TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_on DATE,
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS buzzy_hive_agent_keys_idx ON buzzy_hive_agent_keys (user_id);

-- Getting started: how far a person got, and when they were done with it.
CREATE TABLE IF NOT EXISTS buzzy_getting_started (
  user_id    TEXT PRIMARY KEY,
  step       TEXT NOT NULL DEFAULT 'welcome',
  done_at    TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One board shared on its own (issue #874: "share with my business, share with the world, share via
-- link, those should all be open"). The mode is one main setting now; this is per board. A link is
-- buzzy_page_shares (0064). `handle` is this board's own public name, so two shared boards of one
-- person can't be tied together.
CREATE TABLE IF NOT EXISTS buzzy_board_sharing (
  user_id     TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  world_at    TIMESTAMPTZ,
  business_at TIMESTAMPTZ,
  handle      TEXT UNIQUE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, session_id)
);
CREATE INDEX IF NOT EXISTS buzzy_board_sharing_world_idx ON buzzy_board_sharing (world_at DESC) WHERE world_at IS NOT NULL;

-- Privacy notes shown at the side of the Idea Board: each said once, never in the way.
CREATE TABLE IF NOT EXISTS buzzy_privacy_notes (
  user_id    TEXT NOT NULL,
  note       TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  shown_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  gone_at    TIMESTAMPTZ,
  PRIMARY KEY (user_id, note, session_id)
);

-- Generous (20%): what people gave of their BeeZilla plan's own AI use to help new people get
-- started, and what new people used of it, as totals per month. Nobody is named (generousPool.ts).
CREATE TABLE IF NOT EXISTS bz_generous_pool (
  month TEXT PRIMARY KEY,
  given INTEGER NOT NULL DEFAULT 0,
  used  INTEGER NOT NULL DEFAULT 0
);
