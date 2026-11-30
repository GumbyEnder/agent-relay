# BeeZilla works out when — `plan_dates` (CR-24)

The owner describes a plan in words. BeeZilla is good at reading it and bad at
calendar arithmetic, so the work is split and the split is enforced in code.

    model  → order, duration in working days, dependencies
    code   → every date (src/lib/buzzy/planDates.ts, pure, no clock of its own)

## What the owner gets

One answer: each step with the day it starts and the day it finishes, counted in
working days, and an explicit "needs your date" wherever BeeZilla will not guess.

    plan_dates result — the dates below were computed HERE, not by you:
    basis: counted from today, Mon 30 Nov 2026 (the server's date). Working days
           are Mon-Fri (weekends skipped); no public holidays are assumed.
    - s1 "Measure the yard": 2 working days, Mon 30 Nov -> Tue 1 Dec
    - s2 "Pay the deposit": 1 working day after s1 — NEEDS YOUR DATE: this step
      moves money — BeeZilla will not date a payment by guess
    - s3 "Fit the panels": 2 working days after s2 — NEEDS YOUR DATE: waits on s2,
      which needs your date — a date built on an unknown date would be a guess

## The bounds (and where each one lives)

| Bound | Where it is enforced |
|---|---|
| The model returns order/durations/dependencies only | schema `PLAN_DATES_TOOL` says "Do NOT supply or state any date unless the owner gave one" |
| A deterministic shaper does the dates | `planDates()` — one pure function, no network, no database |
| No invented date | with no start it counts from the server's real date and the basis line says so; with a start it says that instead. The result states the dates it computed and nothing else; a test asserts no other ISO date appears in the tool text |
| Never overwrite a date the owner typed | `step.fixed` is echoed verbatim; a knock-on clash is reported in `notes` and the owner's date is never moved |
| Nothing with money or a health appointment is dated by guess | `kind` mark **and** a title screen (`MONEY_RE`, `HEALTH_RE`) — a forgotten mark cannot turn a payment into a guessed date. Anything downstream of an undated step is undated too |
| No calendar OAuth/read in this slice | there is no calendar code; the tool has no egress and stays offered in Lockdown |
| Existing `data.due_date` only, no schema change | no migration, no new column, no plan table |
| Tests wired into `test:ci` | `scripts/test-plan-dates.ts` (50 checks) |

## Proof

- `scripts/test-plan-dates.ts` — 50 unit checks on the shaper and its contract, in `test:ci`.
- `scripts/probe-plan-dates.mjs` — signed in, against the BUILT server, with a stand-in
  provider (no provider call spent). It proves the harness, not the prose: that a
  schedule ask is sent a tool list carrying `plan_dates`; that the dates the model is
  handed match the probe's OWN calendar arithmetic (weekday walk written separately
  from the shaper); that a payment step comes back `NEEDS YOUR DATE` with no date on it
  and the step after it undated too; and that a plain question and a past-date question
  are sent no tool list at all. 26/26 PASS.

## Refusals, not guesses

A loop, an unknown dependency, a zero duration, more than 20 steps or a loose date
("next Friday") returns a named error and **no dates at all**, with the instruction
not to work them out in prose. A refusal is the honest answer; a plausible date is not.

## Surfacing

`plan_dates` is offered wherever a tool surface exists today. A plain chat turn is
still offered no tool list (a non-empty list is what turns streaming off), with one
narrow addition: `asksForSchedule()` opens the surface when the message actually
asks BeeZilla to work out when — "work out when…", "what's the timeline", "how long
will this take", "when will this be finished", "break this into weeks". A question
about a date in the past ("when did I pay the deposit") does not open it. Same
precedent and same cost as `asksForPaperCards` (CR-22): one buffered turn, paid only
when the owner asked for the dates.

## Not in this slice (named, not hidden)

- **Writing.** `plan_dates` writes nothing. Putting the dates onto the job's steps
  (`data.due_date`) is the next slice and needs its own explicit ask ("put those
  dates on my plan"), the same shape as `write_paper_cards`. That slice is where
  "never overwrite a date the owner typed" has to be enforced again, in SQL, against
  rows that already carry a `due_date`.
- **Calendar reads.** No Google/Outlook OAuth, no busy-time lookups.
- **Holidays.** Weekends are skipped; public holidays are not assumed, and the basis
  line says so rather than pretending to a precision the shaper does not have.
- **Durations.** The model supplies them. This slice does not estimate how long work
  takes; it only refuses to invent when it lands.
