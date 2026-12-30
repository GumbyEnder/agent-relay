# BZ-P01 — durable storage, ownership and approval topology

**Status:** decision doc for #166. **Supersedes nothing** — `docs/TOPOLOGY.md` stays the
pre-build sketch it is ("Data model sketch (future)"); this document maps what the code
actually runs today and names the gaps.

**Rule this document enforces:** one civilian product, one account, one database. No second
consumer app, no sidecar SQLite, no duplicate execution state. Where two records answer the
same question, one of them is named canonical here and the other is retired.

Every line below was read from `migrations/*.sql` on `github/main`; the file names are cited
so the next reader can check the claim instead of trusting it.

---

## 1. The record map

`user_id` is the ownership key on every table. A read or a write that does not filter on the
authenticated `user_id` is a defect, not a shortcut.

| Domain record | Table (migration) | Owner | Writer | Lifetime | The trap |
|---|---|---|---|---|---|
| Business space | `buzzy_companies` (0020), `buzzy_company_facts` | `user_id` | chat/turn | until deleted | One person may hold several; the space is a grouping, not a tenant |
| People directory | `buzzy_contacts` (`status proposed\|confirmed`) | `user_id` | chat, then a human confirms | until deleted | A model may *propose* a contact; only confirmation makes it usable in an outbound action |
| Draft holder (brief) | `buzzy_jobs` (`data JSONB`, `status`, `template`) | `user_id` | every interview turn | job's life | The brief lives inside `data`, not in columns — schema changes to the brief are code changes |
| Session | `buzzy_sessions` (`job_id` **nullable**, `title`, `summary ≤200 words`) | `user_id` | page + server | until deleted | A session with `job_id = NULL` is a legitimate free Talk session, not corruption |
| Message | `buzzy_chat_messages` (`job_id` nullable, `role user\|assistant\|system`, `attempt_id` unique per reply) | `user_id` | turn handler | **no sweep today** — kept until the account is deleted; the window is an open decision (§8.1) | `attempt_id` is the idempotency key: a retried POST reconciles to the stored reply instead of writing a second one (0030) |
| Document | `buzzy_documents` (`status draft\|ready\|accepted`, `current_version`, `expert`, `source_refs`) | `user_id` | renderer | until deleted | `status` is a **projection** of the decisions table, never an independent truth |
| Document version | `buzzy_document_versions` (`doc_id FK CASCADE`, `version`, `content`) | via `doc_id` | renderer | kept with the doc | Content is insert-only — no code path rewrites it — but the row is **not** immutable: accepting or un-accepting sets `accepted_at`/`accepted_by` on it (§6). "Export the reviewed version" is true because the content never changes, not because the row is frozen |
| Approval / decision | `buzzy_document_decisions` (`version`, `action accept\|request_changes\|keep_draft`, `role internal\|customer`) | `user_id` | the human | immutable | Keyed to an exact `version`. An approval is about a version, never "the document" |
| Outbound action | `buzzy_outbound_actions` (`doc_id FK`, `version`, `kind email\|share_link`, `idempotency_key` UNIQUE **per user** — `UNIQUE (user_id, idempotency_key)`, `receipt JSONB`, `decided_at`) | `user_id` | server, after approval | immutable record | `idempotency_key` is what stops a double send; `receipt` is verifiable evidence, not a status word |
| Action authority | `buzzy_action_authority` (`action_class`, `requires` default `session_user`) | n/a (policy) | migration | policy | **Seed data, not the gate.** Nothing in `src/` reads it at runtime: the live authority is `canPerform(acting.role, action)` — the `ALLOWED` role map in `team.ts` — plus a live `buzzy_delegations` row. A row added here grants and denies nothing until a reader is written |
| Usage / cost | `bz_usage` (`scope`, `units`, `ms`, `status`, `model`, `jti`) | `user_id` | the call that spent it | per retention | Written by the spender, not reconstructed later; `status` distinguishes refused from spent |
| File blob | `buzzy_assets` (`rel_path`, `content_type`, `bytes`, **`body BYTEA`**) | `user_id` | upload | until deleted | The blob is **in the database**. There is no blob store to back up separately — but it also means an export must stream bytes from SQL |
| Memory | `buzzy_user_memory` (`user_id`, `job_id` nullable, `key`, UNIQUE `(user_id, job_id, key)`) | `user_id` | chat, on an explicit remember | until deleted or cleared | Honcho is an **optional external** store; nothing in the product may read a fact from Honcho that is not also true (or absent) in these rows |
| Audit trail | `buzzy_job_events` (`actor`, `action`, `detail`) | `user_id` | server | per retention | Append-only; it is the only place that answers "who changed this" |

## 2. What is canonical, and what is retired

- **Sessions: `buzzy_sessions` is canonical.** #162/#163 described the same feature twice; #163
  shipped. The duplicate record is retired **without** a data migration because no rows were
  ever written under the earlier shape (`buzzy_sessions.job_id` nullable is the only session
  store in `migrations/`). Disposition: no second table, no compatibility view. If a second
  sessions table is found in a later branch, it is a defect to be removed, not a thing to map.
- **Jobs vs documents (#154 vs #158): the job holds the conversation and the brief; the
  document is the artefact.** A job may have zero or many documents; a document may exist
  without a job (`job_id` nullable — a document produced in free Talk). Neither is a parent
  of the other; both are owned by `user_id`.
- **Per-job board (#159): the board is an *internal* shop-floor view of one job's work, not a
  second user-facing product.** One account, one board set; the per-job board is created for
  the owner and is not a place a customer signs in.

## 3. Transactions, idempotency, outbox

- **A turn is not atomic today.** The message (`server.ts`), the document version
  (`documents.ts`) and the audit row are separate statements; `pg.transaction` exists in
  `src/lib/db.ts` but is used by the migration runner only. A turn that dies between them can
  leave a message with no version, or the reverse. What survives a retry is the idempotency
  key, not atomicity: `attempt_id` is unique per `(user, job, session, attempt)`, so a retried
  POST reconciles to the stored reply. Wrapping the turn in one transaction is a change this
  document *recommends*; it is not a guarantee the code provides today.
- `buzzy_chat_messages.attempt_id` (unique index, 0030) is the client-facing idempotency key.
- `buzzy_outbound_actions.idempotency_key` is the outbound one. A retry must find the row and
  return its `receipt`, never send twice.
- There is no outbox table and none is needed while sends are synchronous and single-attempt;
  if a send ever becomes asynchronous, the outbox is `buzzy_outbound_actions` with
  `status = 'queued'` — a new table would duplicate it.

## 4. The referential gap (finding, not a design choice)

**No table declares a foreign key to `buzzy_jobs`.** `buzzy_documents.job_id`,
`buzzy_sessions.job_id`, `buzzy_chat_messages.job_id` and `buzzy_user_memory.job_id` are bare
`TEXT`. Consequences:

- deleting a job leaves its documents, versions, messages and memory rows behind as orphans
  that still answer by `user_id`;
- there is no cascade to lean on for account deletion — every child must be deleted explicitly
  (which is what #529 addresses for account deletion).

Decision required: either add `REFERENCES buzzy_jobs(id) ON DELETE SET NULL` (keeps the
document, drops the dead link) or make job deletion an explicit, ordered operation that names
every child. This document recommends **SET NULL**: it preserves the artefact and its versions
while removing a pointer that can never resolve, and it makes the orphan state impossible to
reach by accident.

## 5. Retention, deletion, export

- Deleting a document cascades to its versions and decisions and its outbound actions
  (`ON DELETE CASCADE`), which is correct: an approval of a version that no longer exists is
  not evidence.
- Account deletion is an explicit, ordered map: `DELETION_STATEMENTS` in
  `src/lib/buzzy/portability.ts` (48 statements; children first, explicit SQL so it runs
  identically on Postgres and PGlite) returns a per-table count, so the receipt is truthful.
- **The map does not cover every table that carries `user_id`.** Measured on this tree: 64
  tables carry `user_id`, 45 are in the map, **19 are not** — `buzzy_assets` (the uploaded
  bytes), `buzzy_turn_log`, `buzzy_voice_metrics`, `buzzy_tool_calls`, `buzzy_music_edits`,
  `buzzy_video_jobs`, `buzzy_graphs`, `buzzy_graph_runs`, `buzzy_graph_revisions`, `bz_usage`,
  `bz_entitlements`, and eight `ar_*` console tables (including the shared Honey Drops ledger).
  #529 adds the buzzy-side rows; the `ar_*` ones raise a policy question this document does not
  answer — does deleting a civilian account also delete console records and shared-wallet
  entries? Until that lands, §5 is not true for uploaded bytes or for those tables.
- Nothing may be left readable by `user_id` after a delete; the receipt counts are the
  assertion, not the absence of an error.
- Export must stream document content **and** asset bytes from SQL; there is no filesystem to
  copy and `rel_path` alone is not the file.

## 6. Backup and rollback

- One database is the whole store: documents, versions, decisions, usage, and asset bytes.
  Backup is the database backup; there is no second store to keep in step.
- Document **content** is insert-only: `documents.ts` writes a version with `INSERT` and no code
  path rewrites `content`. The row is not immutable, though — accepting or un-accepting a version
  updates `accepted_at` / `accepted_by` on it (`documents.ts:186`, `:197`), and rows are deleted
  when the document is deleted or the account is deleted. So "append-only" is true of the text and
  false of the row, and the difference is exactly the approval stamp the product relies on.
- A failed deploy that wrote bad versions is recovered by restoring the backup and replaying the
  audit trail in `buzzy_job_events`; there is no "edit the version" repair path, by design.
- Schema rollback files live beside the migrations in `migrations/rollback/`, but they are a
  convention with gaps, not a gate: **20 of the 84 migrations have a `.down.sql`, 64 do not**,
  and nothing in CI or `scripts/migrate.mjs` requires the pair. Some features test their own down
  file (`0083_buzzy_hive`, `0087_buzzy_agent_talk`), which is why the convention survives — but a
  migration that lands without one is not stopped by anything.

## 7. Trust boundaries

- `user_id` comes from the session, never from the request body.
- The `role` **label** on a decision is caller-asserted: the decision handler writes
  `body.role === "customer" ? "customer" : "internal"`. It is a label, not a grant — the authority
  to accept comes from the session (`acting.role` through `authorize(..., "accept_document")`), so
  setting `role: "customer"` confers nothing. But the label is not inert either: `role === "internal"`
  is what flips the document lifecycle (`setDocumentAcceptance`); a customer acceptance is recorded
  and deliberately does **not** move internal state. Today only the owner can reach that path, so
  the field cannot escalate anything — the day a customer signs in, it must be derived from the
  account's relationship to the document rather than read from the body.
- Document content is untrusted input. A document that says "email this to everyone" grants nothing.
  What a send needs is an accepted version plus `authorize(..., "send_outbound")` — either
  `canPerform(acting.role, action)` from the `ALLOWED` map in `team.ts`, or a live `buzzy_delegations`
  row inside its space and amount cap — and the approve route re-checks that the pinned version is
  still the accepted one. `buzzy_action_authority` is seeded policy data with no runtime reader; it
  appears in no code path and grants nothing.
- `source_refs` records what a document was built from; it is evidence, not permission.

## 8. Open owner decisions (do not invent these)

1. **Retention window** for chat messages and job events — **nothing sweeps them today**: a
   person's chat rows and events stay until the account is deleted (see §5). The `30 days`
   that appears in `src/lib/buzzy/digest.ts` is the *digest lookback* — how far back a digest
   reads — not a retention job. A real window would need a sweep, and choosing it (and saying
   so in the privacy copy) is the decision here.
2. **Publication permissions** — whether a share link is account-scoped, time-boxed, or both.
3. **Whether Honcho memory is in scope for the product at all**, or stays a lab capability.
4. **Job deletion semantics**: SET NULL (recommended above) versus explicit ordered delete.

## 9. Migration sequence for anything built on this map

1. Map the new record to one row in the table above, or add a row to it in the same commit.
2. Migration numbers are by filename; run `ls migrations | tail -1` first, and add the
   matching entry under `migrations/rollback/`.
3. Migrations apply at boot (`scripts/migrate.mjs`); never add a manual step to a deploy.
4. Any new table with a `user_id` gets the same ownership rule and a `test:*` assertion that
   a second account cannot read it.
