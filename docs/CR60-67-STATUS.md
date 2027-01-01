# CR-60..CR-67 status matrix & residual-gap tracker (#746 umbrella audit)

Audited 2026-12-29 against `main` @ `abbe090a`. Closure evidence pulled from GitHub
(`gh issue view 738..746 --json comments,state,closedAt`); artifact existence verified
from local git history (`git log --grep`, `git show --name-only`, `merge-base --is-ancestor`)
and re-checked on disk by `scripts/test-cr-status-746.mjs` (exit 0, 7/7 closed CRs fully
verified).

Re-audited 2026-12-31 against `main` @ `dddde8419` (original audit provenance above is
preserved): PR #975 (`9e81117c`) landed the CR-60 dry-run pipeline, the standalone
fail-closed eval gate and the nightly set; the #970 h02 root cause was audited from the
recorded run JSONs (the "run-2 reply truncated mid-word" baseline note was a MISREAD of
the harness's 160-char failure-detail slice — see the CR-60 row and the honest note
below); PR #994 (`dddde8419`) landed the h01b citation-only/empty-reply-after-lookup
retry. This PR wires `scripts/test-cr-status-746.mjs` into `test:ci`. Nightly arming is
**PARKED** pending the owner spend decision (buzzygrok approval to document parking,
room #20448); #746, #738 and #970 all stay OPEN.

Scope note: this document, the probe `scripts/test-cr-status-746.mjs` and ONE appended
`test:ci` line in `package.json` are the only files this audit lane touches. The CR-60
nightly-runner lane (branch `bz/738-cr60-nightly`) LANDED via PR #975 and owns
`scripts/eval-live.mjs` (`--dry-run` + `--set`), `evals/nightly.json`, `evals/history/`,
`scripts/eval-gate.mjs`, `docs/EVAL_NIGHTLY.md` and `scripts/test-eval-live-dryrun.mjs`
— none of those were created or modified here. `evals/baseline.json` and the live runner
are likewise untouched by this audit.

## Status matrix

| CR | Issue | State | Closing evidence (PR / commit on main) | Verification on main TODAY (exact names) | Residual gaps |
|----|-------|-------|----------------------------------------|------------------------------------------|---------------|
| CR-60 nightly real-model eval that gates deploys | #738 | **OPEN** (arming **PARKED**) | Not closed. Machinery landed incrementally: runner + 13 cases PR #770 (`b9639d4f`); first baseline PR #906 (`bbdc8ea3`, 74%); baseline re-recorded PR #914 (`2d482305`, 95.4% = 62/65, gate ok, holdDeploy false); nightly wrapper (exit codes, HOLD marker, signed bus line, secrets audit) PR #951 (`37a2d639`); dry-run pipeline + standalone fail-closed gate + nightly set PR #975 (`9e81117c`, squash of head `ee10b5c7`): `scripts/eval-gate.mjs` (exit 0 pass / 1 regression / 2 unknown; excludes dry-run docs; returns 2 on missing/empty/malformed baseline or non-gate runs; overall floor + runner hold applied to every run), `scripts/eval-live.mjs --dry-run` + `--set`, `evals/nightly.json`, `docs/EVAL_NIGHTLY.md`; h01b citation-only/empty-reply-after-lookup retry PR #994 (`dddde8419`). | `scripts/eval-live.mjs` (runner, `--dry-run`/`--set`), `scripts/eval-nightly.mjs` (job wrapper), `scripts/eval-gate.mjs` (standalone gate), `scripts/test-eval-live.mjs` (37 checks, `npm run test:eval-live`, in `test:ci` + `.github/workflows/ci.yml`), `scripts/test-eval-live-dryrun.mjs` (48 checks, `npm run test:eval-live-dryrun`, in `test:ci` since #975), `scripts/test-eval-nightly.mjs` (27 checks, `npm run test:eval-nightly`, in ci.yml), `evals/baseline.json` (95.4% recorded 2026-12-25T03:23:57Z), `evals/nightly.json`, 13 case files in `evals/cases/`, `docs/evals.md`, `docs/EVAL_NIGHTLY.md`, QA harness `tests/acceptance/qa-harness.mjs` (QA-01..QA-20, honest PASS/FAIL/SKIP), `scripts/acceptance-matrix.mjs`, `package.json` scripts `eval:gate` / `eval:nightly-set`. | Nightly arming **PARKED** — no cron/schedule workflow on main; `evals/nightly.json` + the dry-run/gate pipeline are in place for when spend is approved (buzzygrok approval to document parking, room #20448; no paid nightly / #970 rerun approved). #732 pre-fix-commit proof re-run outstanding. Residual flake triage: `h02-pasted-notes-gaps` 4/5 — ROOT CAUSE CORRECTED (#970, audited 2026-12-30 from the recorded run JSONs): the baseline note's "run-2 reply truncated mid-word" was a MISREAD of `eval-live.mjs`'s failure detail, which records only `finalReply.slice(0, 160)` (head-only). The recorded failures were clean completions (max latency ~4.4s vs the 2048 max_tokens cap, `transportErrors: 0`; the 12-27 rerun scored 5/5 on identical code) in which the model omitted the literal word `"missing"` — model-compliance nondeterminism on `replyContains:["missing"]`, NOT a token-cap/server truncation. h02 remains a compliance flake; `finishReason` is not surfaced on `ChatResponse` today. `live-datasheet-clean-sheet` 3/5 was the state at baseline record time (2026-12-25) and is fixed: deterministic `stateComputedSheetTotal` guard PR #917 (`eedfaba7`, #915 CLOSED 2026-12-27) — the baseline itself has not been re-recorded (that is the controlled-run item below). Full arming inventory: #738 audit comment 2026-12-28. |
| CR-61 one tool-selection step, no web tools on pasted material | #739 | CLOSED 2026-12-23 | PR #772 (`1b72ca93`); follow-up paste-turn fixes PR #798 (`c84bbcff`). Closure comment: reviewer confirmation (buzzygrok, room msg 18390) + independent main check at `1a4db173`. | `src/lib/buzzy/toolSelect.ts`, `src/lib/buzzy/webPrepass.ts`, `scripts/test-tool-select.ts`, `scripts/test-tool-schemas.ts`, `scripts/test-tool-registry.ts`, `scripts/probe-cr61b-paste.ts`, `scripts/test-inbound-check.ts` — all present; `test-tool-select`, `test-tool-select-chart`, `test-tool-schemas`, `test-tool-registry`, `probe-cr61b-paste`, `test-inbound-check` all wired in `test:ci`. | None (issue closed; probe verifies all 25 closing-commit files present). |
| CR-62 verify every date, figure, citation against its source | #740 | CLOSED 2026-12-24 | Slices: PR #773 (`1ce6f0f8`), PR #842 (`9d19a372`, verdict in turn trace), slice 1 PR #864 (`0833cd1b`, source in verify log + 20-turn replay gate), slice 2 PR #865 (`fa1d2cd2`, MONEY_SPAN edge), PR #870 (`c2641b13`, bare weekdays/month-day), slice 4 PR #889 (`d3f0e0cb`, ask-or-mark policy — last slice, closed the issue). | `src/lib/buzzy/verifyReply.ts`, `src/lib/buzzy/calendarDates.ts`, `scripts/test-verify-reply.ts`, `scripts/test-verify-reply-replay.ts`, `scripts/test-reply-guards.ts` — all present; `test-verify-reply` + `test-verify-reply-replay` wired in `test:ci`. | None blocking. Policy note from slice-3 audit (#740 comment): money stays in report mode; derived-figure tolerance is a future design call, not a gap issue. |
| CR-63 one trace record per turn + owner/admin logs API | #741 | CLOSED 2026-12-21 | PR #769 (`b4fc2c64`): turnTrace record + `GET /api/buzzy/admin/turns`. AC5 clause A daily-summary endpoint PR #808 (`8e07acd1`). | `src/lib/buzzy/turnTrace.ts`, `migrations/0094_buzzy_turns.sql`, `docs/trace.md`, `scripts/test-turn-trace.ts`, `scripts/test-turn-summary.ts`, `scripts/test-turn-cost-usage.ts` — all present; `test-turn-trace` + `test-turn-summary` wired in `test:ci`; `test-turn-cost` (`scripts/test-turn-cost-usage.ts`) also in `test:ci` via `npm run test:turn-cost`. | None (issue closed). |
| CR-64 tool results as tool messages, untrusted content fenced, ids scrubbed | #742 | CLOSED 2026-12-21 | PR #771 (`c25911ad`); CI wiring PR #800 (`ba3966f8`/`9ebae3a9`); stand-in hardening PR #952 (`34b2a31e`). | `src/lib/buzzy/untrusted.ts`, `src/lib/buzzy/chatToolFollowup.ts`, `scripts/test-untrusted.ts` (25 checks), `scripts/stand-in-model.mjs` — all present; `test-untrusted` wired in `test:ci`. | None (issue closed). |
| CR-65 fall back on timeouts/server errors, stop when the person leaves | #743 | CLOSED 2026-12-21 | PR #774 (`14f94c18`): LlmTransportError, RETRY_MAX_ATTEMPTS=3, RETRY_BUDGET_MS=20000, 4xx fail-fast, idempotence rule, TurnAbortedError + AbortSignal plumbing; CI wiring PR #800 (`ba3966f8`). | `scripts/test-fallback-abort.ts` (19/19), `scripts/test-sessionless-turn.ts`, `src/lib/buzzy/browserRun.ts` — all present; `test-fallback-abort` + `test-sessionless-turn` wired in `test:ci`. | Closure comment records that the 10-of-10 live fault-injection acceptance ran against the stand-in harness only; a real-endpoint run was never required for closure. Noted, not blocking. |
| CR-66 tool arg schemas, parallel calls, time/cost budget per turn | #744 | CLOSED 2026-12-23 | PR #776 (`d2545ad5`). Closure: reviewer confirmation (room msg 18390) + independent main check at `1a4db173`, green in cumulative verify 51194132336. | `src/lib/buzzy/toolSchemas.ts`, `src/lib/buzzy/budget.ts`, `src/lib/buzzy/toolLoop.ts`, `src/lib/buzzy/toolRegistry.ts`, `scripts/test-tool-schemas.ts`, `scripts/test-tool-registry.ts` — all present; `test-tool-schemas` + `test-tool-registry` wired in `test:ci`. | None (issue closed). |
| CR-67 per-user usage ledger (tokens, model calls, Honey) | #745 | CLOSED 2026-12-21 | PR #775 (`eb6b2c25`): migration 0095 `bz_usage_ledger`, `myUsageHistory`/`myUsageCsv`, `GET /api/buzzy/usage` + `/usage/export.csv`; CI wiring PR #800 (`ba3966f8`). | `src/lib/buzzy/usageLedger.ts`, `src/lib/buzzy/usage.nitro.ts`, `migrations/0095_bz_usage_ledger.sql`, `migrations/rollback/0095_bz_usage_ledger.down.sql`, `scripts/test-usage-ledger.ts` (83/83 at closure) — all present; `test-usage-ledger` wired in `test:ci`. | None (issue closed). Shane's open question (charge Honey for usage) explicitly out of scope per closure comment. |

## Residual-gap issues (#911 / #912 / #915) mapped to their CR

All three are CR-60 baseline-gap issues (found by the live eval runs, tracked under #738),
not gaps in CR-61..CR-67:

| Issue | Title | Maps to | State on GitHub | Resolution |
|-------|-------|---------|-----------------|------------|
| #911 | CR-60 baseline: h06 weekday discipline missed 1 of 5 runs | CR-60 (baseline flake) | **CLOSED** 2026-12-27 | Not a code regression: the next baseline run scored h06 5/5 (flake, not systematic). Hardening fix `92772fc6` (PR #930): persona rule "WHAT THEY ASKED TO SEE STAYS" in `oneMode.ts` + weekday pins. `scripts/test-plan-dates.ts` / `scripts/test-calendar-dates.ts` in `test:ci`. |
| #912 | (PR, not an issue) "a pasted email is material, its link is not a web ask" — fixes issue #907 | CR-60 baseline (`h18-supplier-email-source`, `live-bogus-source-line` 0/5 → 5/5) | **MERGED** 2026-12-25 (`cf021dc5`, issue #907 CLOSED) | Pasted-email turns no longer reach the web or print a Source: line; both cases 5/5 in the recorded baseline. `scripts/test-negated-web-guard.ts` in `test:ci`. |
| #915 | CR-60: live-datasheet reply omits the calculated total in 2 of 5 runs (#913 follow-up) | CR-60 (baseline flake / model compliance) | **CLOSED** 2026-12-27 | Fix `eedfaba7` (PR #917): `stateComputedSheetTotal` in `replyGuards.ts`, wired in `server.ts` after figure-stripping so the inserted total can never be stripped. Deterministic; `scripts/test-reply-guards.ts` + `scripts/test-data-sheet.ts` in `test:ci`. |

Honest note: the task context listed #911/#912/#915 as "known gaps", but as of this audit
#911 and #915 are **closed** with merged fixes, and #912 is a **merged PR** (its issue was
#907, also closed). The residual that is still open in substance is the **h02 flake**
(4/5 in the recorded baseline). It now HAS a number — **#970** (filed after the 2026-12-29
audit noted none existed) — and its root cause was audited on 2026-12-30 from the recorded
run JSONs (full comment on #970): the "run-2 reply truncated mid-word" note was a MISREAD of
`eval-live.mjs`'s failure detail, which records only `finalReply.slice(0, 160)` (the head of
the reply). The recorded h02 failures were clean completions (max latency ~4.4s vs the 2048
max_tokens cap, `transportErrors: 0`; the 12-27 rerun scored 5/5 on identical code) in which
the model omitted the literal word `"missing"` — model-compliance nondeterminism on
`replyContains:["missing"]`, NOT a token-cap/server truncation. h02 stays a compliance flake
and **#970 stays OPEN**; `finishReason` is not surfaced on `ChatResponse` today, so a real
provider length-stop would be invisible to the eval (a real observability gap, noted on
#970, not the flake's cause). No paid re-run was performed (none approved).

## test:ci wiring

WIRED as of the 2026-12-31 re-audit: this PR appended `node scripts/test-cr-status-746.mjs`
to the `test:ci` chain in `package.json` (the package.json-owning lane landed via PR #975,
so the file was editable again). `test:ci` on main includes every suite named in the matrix
above (`test-tool-select`, `test-tool-schemas`, `test-tool-registry`, `probe-cr61b-paste`,
`test-inbound-check`, `test-verify-reply`, `test-verify-reply-replay`, `test-turn-trace`,
`test-turn-summary`, `test-turn-cost`, `test-untrusted`, `test-fallback-abort`,
`test-sessionless-turn`, `test-usage-ledger`, `test-plan-dates`, `test-calendar-dates`,
`test-negated-web-guard`, `test-reply-guards`, `test-data-sheet`, `test:eval-live`,
`test:eval-live-dryrun` — the last added by #975) plus this probe.

It exits 0 only when every closed CR's closing-commit files, key artifacts and CI wiring are
all present, and prints a per-CR table; any drift (renamed/deleted artifact, unwired suite,
commit that stopped being an ancestor of HEAD) fails the chain with a FINDING line.

History-availability rule (buzzygrok #20809): the CI `verify` job checks out with
`fetch-depth: 0` so the git-history checks (closing-commit ancestry, per-commit file
enumeration, `git log --grep`) always execute in CI. The probe fails with exit 1 if it
detects a shallow checkout (`git rev-parse --is-shallow-repository`) in CI (`CI=true` or
`GITHUB_ACTIONS=true`), so CI can never pass by skipping closure evidence. Only a local
shallow checkout skips those git-history checks — loudly, reported as SKIPPED — while
every disk-existence and `test:ci`-wiring check still runs at full strength. On a full
checkout nothing is skipped.

## What remains before #746 itself can close

Checklist — every box must be true; #746 closes only when all are:

- [ ] **CR-60 nightly runner armed** (#738): a scheduler (cron/timer/GH schedule) installed
      per the contract in `docs/evals.md` "Scheduling the nightly" / `scripts/eval-nightly.mjs`
      header — requires the owner spend decision (no model spend until agreed). **PARKED as
      of 2026-12-31** per buzzygrok (room #20448): no cron/schedule workflow exists on main;
      the wrapper (`37a2d639`), `evals/nightly.json`, the dry-run pipeline and the standalone
      gate (#975, `9e81117c`) are all in place for when spend is approved. No paid nightly
      and no #970 rerun is approved. Arming remains the approval-lane step.
- [ ] **One controlled real-live run with owner sign-off**: a recorded nightly run against
      production (N=5, gate-floored at 90%) whose result the owner explicitly signs off on —
      the current baseline (`evals/baseline.json`, 95.4% 62/65, 2026-12-25) predates the
      #915/#911 fixes and must be re-recorded after residual triage lands. Blocked on the
      same spend approval as arming (no paid run approved).
- [ ] **Gap issues resolved**: #911 ✅ closed, #912/#907 ✅ merged+closed, #915 ✅ closed —
      and the h02 flake now has its number: **#970 (OPEN)**, root cause audited 2026-12-30
      (compliance nondeterminism on `replyContains:["missing"]`, NOT truncation — see the
      honest note above). #970 must be resolved (fix, or an explicit owner waiver recorded)
      before this box can be checked; the baseline note's stale "truncated mid-word" wording
      should be corrected in `evals/baseline.json` when a maintainer re-records it (that file
      is not touched by this audit — no spend approved).
- [ ] **#732 pre-fix-commit proof re-run** outstanding (named in the #738 audit comment
      2026-12-28 as part of what remains before CR-60 closes).
- [ ] **#738 closed** once the above land — or #738 formally parked by owner decision. As of
      2026-12-31 the parking is DOCUMENTED here (buzzygrok approval, room #20448) but #738
      deliberately stays **OPEN** until the owner formally closes/parks it; the #746 comment
      of 2026-12-29 says the umbrella closes "when #738 is either armed or formally parked",
      and #746 itself likewise stays OPEN.
- [x] This audit probe stays green: `node scripts/test-cr-status-746.mjs` exits 0 (verified
      2026-12-31 on `dddde8419` + this branch), and it IS wired into `test:ci` by this PR
      (see above). CI uses `fetch-depth: 0` and fails if history is missing; only a local
      shallow checkout skips git-history checks (disk/wiring checks always run).

---
*Generated by the #746 umbrella audit lane. Evidence commands: `gh issue view <n> --json
state,closedAt,comments`; `git log --all --oneline --grep='#73x'`; `git show --name-only
<sha>`; `git merge-base --is-ancestor <sha> abbe090a`; `node scripts/test-cr-status-746.mjs`.*
