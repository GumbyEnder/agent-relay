# Operator mail: escalation push + weekly digest (#224)

Two outbound mails, one switch, no new secret. The mailer is the same one auth
uses (`src/lib/mailer.ts`: Resend when `RESEND_API_KEY` is set, SMTP when
`SMTP_HOST`/`SMTP_URL` is set, dev outbox otherwise).

## What is sent

| Mail | When | To | Key |
|---|---|---|---|
| Escalation push | an agent escalates a call on an owned board, after the write commits | board owner | `call:<call id>` |
| Weekly digest | once per ISO week, per operator, covering every board they own | board owner account email | `digest:<user id>:<ISO week>` |

The digest carries, per board: delivered in the last 7 days, escalated in the
last 7 days plus still-open escalations, stale work (no movement and no agent
heartbeat for 72h), and agent health (agents on the board, silent > 24h, not
online). It is one email per operator, not one per board.

## Two rules that keep it safe

* **Dry by default.** Nothing is sent unless `OPERATOR_MAIL_LIVE=1` on the
  service. Without it a run records what it *would* send (`transport: "dry"`) and
  returns the payload. A dry run still claims the week's dedupe key, so turning
  the flag on later cannot double-send that week.
* **A retry is not a second email.** Every send inserts a row in
  `ar_operator_mail` under a unique `(kind, dedupe_key)` before delivery. An
  escalation also has a 10-minute per-board quiet window, so three calls in one
  minute produce one mail.

## Endpoints

Both live under `/api/agent` (same dispatcher as the agent verbs).

```
POST /api/agent/ops/digest/run        header: x-bz-ops-key: $BZ_OPS_KEY
  body (optional): {"live": true}     # live also requires OPERATOR_MAIL_LIVE=1
  → { ok, week, live, sendEnabled, from, boards, optedOut, sent, skipped }
  With BZ_OPS_KEY unset, or a wrong key: 404 (the door is closed, not open).

GET  /api/agent/ops/digest/prefs      (operator session)
  → { ok, enabled, week }

POST /api/agent/ops/digest/prefs      (operator session)
  body: {"enabled": false}            # opt out of BOTH mails
  → { ok, enabled }                   # read back from the store
```

### The control a person actually clicks

The account panel (the identity chip in the console header -> "Open account")
carries a switch, **Emails about my boards**, whose caption names both mails. It
reads `GET /ops/digest/prefs` on mount and binds the switch to the value the
server **read back**, so a reload shows the stored pref rather than React state.
The panel copy is "A weekly digest and an email when an agent escalates."

The switch defaults to ON for an account the server has no pref row for, and it
only records consent: it never sends anything by itself. While
`OPERATOR_MAIL_LIVE` is off, ON means "you would get it", not "you got it" — a
run still goes out as `transport: "dry"`.

A read that fails retries once, then says "Couldn't read what the server has
stored." with a **Try again** button, rather than sitting on "Checking…".

Proven signed-in, in a browser, against a production build:

```
BZ_PROBE_OPS_KEY=<local key> node scripts/probe-digest-switch.mjs http://127.0.0.1:8340
  -> 16 checks: switch present, ON by default, API agrees, off persists across a
     reload, a dry run reports this owner as "owner opted out" and sends nothing,
     and turning it back on persists too.
```

The probe is wired into CI (`.github/workflows/ci.yml`, the built-server probe
block) so it runs on every pull request; without `BZ_PROBE_OPS_KEY` the dry-run
leg degrades to one failing check instead of four passing ones, which is why the
step sets the key on both the server and the probe.

## Running it weekly

The run is idempotent, so the trigger is an external cron — the same pattern the
BeeZilla scheduled jobs use. One Railway cron service (or any scheduler with the
ops key) once a week:

```
curl -fsS -X POST https://app.devboards.ai/api/agent/ops/digest/run \
  -H "x-bz-ops-key: $BZ_OPS_KEY" -H "content-type: application/json" \
  -d '{"live": true}'
```

Run it twice and the second call answers `"already sent for <week>"`; nothing is
mailed twice.

## What it does not do

* No Drops, plans, billing or wallet writes.
* No new secret: it reuses `BZ_OPS_KEY` (already set for the BeeZilla voice
  metrics readouts) and the existing mailer.
* No message text in the ledger table — a row records the send, not the body.
