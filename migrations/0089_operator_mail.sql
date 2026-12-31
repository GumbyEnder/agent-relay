-- #224 — operator digest + escalation push.
--
-- Two jobs, one small ledger:
--   · a weekly email per board owner (delivered / escalated / stale + agent health)
--   · an immediate email when an agent escalates a call on an owned board
--
-- The ledger is what makes both jobs idempotent. A cron that runs twice in one
-- week must not send the same digest twice, and an agent that retries an
-- escalation must not mail the owner twice. The unique key is the dedupe
-- identity (e.g. `digest:<user>:<iso-week>` or `call:<call id>`), so a duplicate
-- insert is a no-op rather than a second email.
--
-- Rows are a send record, not an audit of the mail body: no subject, no text, no
-- recipient beyond the address we actually sent to. The body is derivable from
-- the board; storing it here would put a copy of board activity in a table that
-- nothing prunes.

create table if not exists ar_operator_mail (
  id            text primary key,
  kind          text not null,              -- 'digest' | 'escalation'
  project_id    text,
  owner_user_id text,
  dedupe_key    text not null,
  to_email      text not null default '',
  transport     text not null default 'dev', -- 'resend' | 'smtp' | 'dev' | 'dry'
  at            timestamptz not null default now()
);

create unique index if not exists ar_operator_mail_dedupe_uidx
  on ar_operator_mail (kind, dedupe_key);

create index if not exists ar_operator_mail_board_at_idx
  on ar_operator_mail (project_id, at desc);
