# Turn trace: one record per turn (#741, CR-63)

`buzzy_tool_calls` (0040) answers "which tools ran". It cannot answer "why was this turn
bad?": nothing recorded which prompt version ran, which models were tried, which tools were
*offered*, why the tool surface was open, which guards rewrote the reply, how many rounds the
loop spent, what the turn cost, or how it ended. Diagnosing #728, #732 and the
`search_my_work` id leak meant reading a session by hand.

Now every turn leaves exactly one row in **`buzzy_turns`**, and every tool call it made joins
to that row. The data is metadata only: there is **no column for the owner's words or for the
reply**. Capturing text is CR-58's scope (its own 60-day switch, its own redaction rules); the
table is built so that promise cannot be broken by accident — `scripts/test-turn-trace.ts`
fails if a text-bearing column ever appears.

## What a row holds

| Column | Meaning |
|---|---|
| `turn_id` | The turn's id. The client's `attemptId` when it sends one (a retried send is one row, not two), else `turn_<uuid>`. |
| `user_id`, `job_id`, `session_id` | Whose turn, which project, which conversation. |
| `surface`, `lane` | `text` or `voice`; and which lane actually answered (`text` or `audio`). |
| `started_at`, `ended_at`, `latency_ms` | Wall clock. |
| `stage_ms` | Per-stage latency in ms: `extractMs`, `artMs`, `lookMs`, `llmMs`, `honchoMs`, `ttftMs`, `ttfaMs`, `totalMs`. A missing key is "not measured", which is not zero. |
| `prompt_version` | `p_<16 hex>` — the SHA-256 of the instructions sent (system prompt + this turn's notes). A hash, never the text: enough to say "the prompt changed between these two turns". |
| `models` | Every model the turn's calls burned, in the order tried (the ladder's fallbacks and the side calls included). |
| `tokens_in`, `tokens_out`, `tokens_total`, `cost_usd` | From the turn's ledger. `NULL` when any call reported no usage or a model had no published price — unknown is not zero. |
| `tools_offered` | The tool names the model was handed on its first round. |
| `tools_called` | `[{tool, round, ok, code, ms, gate}]` — `round` is the model-paced loop pass that asked for the call. |
| `selection_reasons` | Why the tool surface was open at all: `draft_gate`, `document_request`, `browser`, `arithmetic`, `schedule_job`, `hive`, … |
| `guards_fired` | Guards that actually **changed** the reply (`citation_markers`, `weekday_dates`, `calculator_figures`, `unverified_live_figures`, `bracket_blanks`, `capability_lie`, `tool_echo_retry`). A rule that was consulted and changed nothing is not recorded. |
| `finish_reason` | The model's own stop reason. |
| `error_code`, `ok` | The turn's verdict — every exit of the turn body lands here, including the early refusals. |
| `tool_limit_hit` | The turn died on the tool budget (`code: "tool_limit"`). |

## How the row is written

`src/lib/buzzy/turnTrace.ts` is the only writer, and `chatLoop` in `server.ts` is wrapped so
that **one** place sees the turn end — including the exits that throw:

1. `recordTurnStart` — one `INSERT` of the skeleton (id, account, session, surface, start)
   *before the model is called*. This is not decoration: `buzzy_tool_calls.turn_id` is now a
   foreign key to this row, so a tool call recorded mid-turn must join to something that
   already exists. Inserting only at the end would fail every call in the FK and lose them.
2. `note…` calls during the turn: offered tools and their reasons, each tool call with its
   round, the prompt hash, guards that fired, then the ledger (models, tokens, cost, stage
   times, finish reason).
3. `recordTurnEnd` — one `UPDATE` by primary key. If the skeleton never landed (the database
   was down when the turn began) this is a full `INSERT` instead, so a turn still leaves a row
   when it can.

**Best-effort, always.** Both writes swallow their own failure with a warning. A lost trace
row must never cost the owner a turn — the rule `buzzy_tool_calls` has always followed. The
end write is one indexed statement on one row (well under the 20 ms budget the issue sets).

A request that reaches `chatLoop` leaves a row, including the ones refused before the model runs
(an empty message, a model the catalog does not have, a policy-refused model): the row then
says `ok = false` and `error_code` names the refusal, which is exactly what a "why did nothing
happen?" question needs. A turn that dies after it starts — including an uncaught exception
— leaves a row too, with `error_code = "exception"`.

## Reading it: `GET /api/buzzy/admin/turns`

```
GET /api/buzzy/admin/turns                         newest turns on the account
    ?session=<session id>     one conversation's turns
    ?day=YYYY-MM-DD           one calendar day (UTC day boundaries)
    ?tool=web_search          turns that CALLED that tool
    ?guard=weekday_dates      turns where that guard fired
    ?error=tool_limit         turns that ended with that code
    ?limit=N                  default 50, capped at 200
    ?account=<user id>        another account — platform admins only

GET /api/buzzy/admin/turns/:turnId                 one turn + its tool calls
```

Access:

* **owner or admin** of the account (`team.ts` roles) → 200, scoped to that account;
* **member or reviewer** → **403** (a trace names the tools and errors of somebody else's run);
* signed out → 401;
* reading **across accounts** (`?account=`) needs the deployment's admin list
  (`BZ_ADMIN_EMAILS`), never a role on one account — otherwise 403;
* a turn that is not on the caller's account → 404, not 403 (the id's existence is not
  confirmed to a stranger).

The route is declared the way every other admin route in `chat.nitro.ts` is (a method + path
branch in the same handler the `/api/buzzy/**` wildcard lands on), so it needs no new entry in
the Nitro route table.

The list is indexed for the reads it actually serves: `(user_id, started_at DESC)` for the
newest turns, `(session_id, started_at DESC)` for one conversation, and GIN indexes on
`tools_called` / `guards_fired` for the containment filters.

## The daily summary: `GET /api/buzzy/admin/turns/summary` (CR-63 AC5, clause A)

```
GET /api/buzzy/admin/turns/summary                 today's counts (UTC)
GET /api/buzzy/admin/turns/summary?day=YYYY-MM-DD  that day's counts
GET /api/buzzy/admin/turns/summary?account=<id>    another account — platform admins only
```

```json
{ "ok": true, "account": "…", "day": "2026-12-16",
  "summary": { "turns": 3, "errors": 1, "toolLimitHit": 1,
               "guardFires": 3, "turnsWithGuards": 2,
               "costUsd": 0.6, "costUnknownTurns": 1 } }
```

Access is **the list's door, unchanged** — owner or admin of the account 200 scoped to that
account; member or reviewer 403; signed out 401; `?account=` for `BZ_ADMIN_EMAILS` only.
The summary is the same rows counted, so it adds no privilege and names nothing.

Counting rules, which `scripts/test-turn-summary.ts` pins:

* **Day boundaries are UTC and identical to `?day=` on the list** (the same predicate,
  verbatim): a turn at 23:59:59.999 UTC belongs to its own day; 00:00:00.000 UTC belongs to
  the next. An omitted `day` means the current UTC day, computed when the request is served.
* **`errors`** counts a turn whose `ok = false` **or** whose `error_code` is set — a turn
  carrying both counts **once**.
* **`toolLimitHit`** counts turns with `tool_limit_hit = true`.
* **`guardFires` unnests `guards_fired`**: one turn with two guards counts **twice** here and
  **once** in `turns`; `turnsWithGuards` is the per-turn count (turns where at least one
  guard fired).
* **`costUsd` is the sum of KNOWN costs**, and `costUnknownTurns` says how many turns carry
  no cost. A day whose turns are **all** unknown-cost answers `costUsd: null` — unknown is
  never 0 (the rule 0094 set). **An empty day answers `costUsd: 0`** with every count 0:
  nothing ran, so nothing cost anything — 0 is the known answer there, and this paragraph is
  the statement of which it is.
* **Metadata only**: no message text (the table has no column for it), no new columns, no
  migration.

Route note: `/summary` is matched **before** the `:turnId` branch, because the one-turn id
pattern would otherwise swallow the word "summary" (seven characters, all in its class) and
answer 404 "no such turn".

No scheduler and no room post: the summary is computed on read. "Posts once a day" stays a
separate, still-held decision.

## Retention

Nothing prunes yet, on purpose: the issue's 90-day retention job is a separate piece of work,
and a job that deletes the diagnostics the team is still reading would be worse than a table
that grows. `turn_id`'s foreign key is `ON DELETE SET NULL`, so pruning a turn never deletes
the tool calls it explains. Account deletion already covers the table
(`portability.ts: DELETION_STATEMENTS`).

## Migration

`migrations/0094_buzzy_turns.sql` — cut after 0093_buzzy_session_pins_categories (the highest
number on main when this branch was cut; migrations apply in filename order and are tracked by
name). The migration also:

* clears historical `buzzy_tool_calls.turn_id` values (client attempt ids with no turn row —
  a foreign key cannot be added over rows that point at nothing; `NULL` says "a call from a
  turn whose trace was not recorded", which is true);
* adds `buzzy_tool_calls_turn_id_fkey` (`ON DELETE SET NULL`) and an index on `turn_id`.

Down: `DROP TABLE buzzy_turns` (drop the constraint and index on `buzzy_tool_calls` first).
