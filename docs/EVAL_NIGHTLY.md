# EVAL_NIGHTLY — the CR-60 nightly real-model eval set (#738)

This is the operational guide for the nightly half of the CR-60 harness. The
concept, the case schema and the full flag table live in
[`docs/evals.md`](evals.md); this document covers the three pieces added for
the nightly gate: the **eval set** (`evals/nightly.json`), the **dry-run mode**
(`--dry-run`, free in CI), and the **verdict helper** (`scripts/eval-gate.mjs`)
that deploy scripts call.

## What runs nightly

`evals/nightly.json` is a committed manifest — the cases the nightly runs, with
their run defaults and the regression each case exists to catch. It is derived
from the issue's own evidence, and every prompt lives in exactly one place
(`evals/cases/*.json`); the set references those files, it never copies them:

| Case | Regression it catches |
| ---- | --------------------- |
| `h10-buy-vs-lease` | #732: probe passed against the stand-in, then the live routed model died on `tool_limit` **4 of 4** runs (fixed by #737) |
| `live-pasted-notes-no-web` | #728: probe passed, then `read_web_page` still ran on **2 of 4** live runs on pasted material |
| `h06-weekday-date` | #731: probe passed, then the model invented a contradictory date (**"January 5th, 2027"** in 1 of 3 live runs) |

Run the set directly (real model, real spend — see the cost model below):

```bash
npm run eval:nightly-set            # = node scripts/eval-live.mjs --set evals/nightly.json
```

Or through the nightly job wrapper, which adds the HOLD marker, the bus line
and the secrets audit (contract in `docs/evals.md`):

```bash
BZ_EVAL_BASE_URL=https://… BZ_EVAL_TOKEN=*** \
  node scripts/eval-nightly.mjs --set evals/nightly.json [--bus-url https://bus.example.internal]
```

## Credentials: BZ_EVAL_TOKEN (preferred) or the sign-in pair

The runner authenticates as the QA user one of two ways, environment only:

1. **`BZ_EVAL_TOKEN`** — a dedicated QA session token (the value of the
   `agent-relay.session_token` cookie for the QA account). The runner presents
   it directly; there is no password in the nightly's environment at all. This
   is the preferred credential for the scheduled job: one secret to rotate, and
   nothing to type.
2. **`BZ_TEST_EMAIL` + `BZ_TEST_PASSWORD`** (or `BZ_EVAL_EMAIL` +
   `BZ_EVAL_PASSWORD`) — the original sign-in flow, for interactive runs.

Either way the secret is redacted from every string the runner emits, and the
run refuses to write a document containing it. `BZ_EVAL_TOKEN` joins
`eval-nightly.mjs`'s secrets-audit list: a hit exits `3` without posting.

## Dry-run: the whole pipeline, free

```bash
node scripts/eval-live.mjs --dry-run --set evals/nightly.json --times 2
node scripts/eval-live.mjs --dry-run --dry-run-fail h10-buy-vs-lease   # gate-hold path
```

`--dry-run` exercises the **full** pipeline — set loading, case validation,
selection, sessions, turns, judging, gate, history write, summary line — but
`call()` is answered by an in-process mock transport instead of the network.
No credentials, no `--base`, no model, no spend, no network. The mock reply is
built from each case's own assertions (the strings it must contain, the tools
it must see, the figures it must state), so a clean dry-run passes by
construction; `--dry-run-fail <id>` makes exactly that case fail so the
hold-deploy path is provable in CI.

Two guarantees keep dry-runs from polluting anything real:

- the run document is marked `"dryRun": true` and lands in
  `.data/eval-dry-run/` by default — **never** in `evals/history/`;
- the baseline loader and the previous-run loader both skip `dryRun` documents,
  and `eval-gate.mjs` refuses to issue a verdict from dry-run documents alone
  (exit `2` — unknown is never pass).

A dry-run proves the plumbing. It is **never** evidence about a real-model pass
rate, and its summary line says so.

CI runs it for free: `npm run test:eval-live-dryrun`
(`scripts/test-eval-live-dryrun.mjs`, wired into `test:ci`) drives the nightly
set and the whole 13-case directory through the mock, proves the gate holds on
`--dry-run-fail`, and proves `eval-gate.mjs` returns `{ok:true}` + exit `0` on
a healthy canned run pair and exit `1` with the regressed case named on a
regressed pair.

## History and the regression diff

Every real run appends one `bz-eval-run` JSON to `evals/history/<ISO>.json`
(gitignored — artifacts, not source). Since this change each document also
carries:

- `dryRun` / `evalSet` — provenance of the run;
- per-case `regression` — the issue evidence the case exists for (from the set);
- `previousRun` — the diff against the newest earlier history document:
  per-case `rate` / `previousRate` / `delta` / `status` (`up|down|same|new`),
  the `regressions` subset, and the overall delta. A case that fell `--drop`
  (default 20 points) **vs the previous run** now withholds sign-off in the
  runner's own gate, on top of the 7-day-baseline rule.

The one-line summary picks the delta up: `… · vs previous run -8pp · hold deploy`.

## The gate: scripts/eval-gate.mjs

The verdict helper for deploy scripts. It reads run documents and emits exactly
one JSON object on stdout:

```bash
node scripts/eval-gate.mjs --run evals/history/2026-12-29T00-00-00Z.json \
  [--previous <run.json>] [--baseline evals/baseline.json] \
  [--min-overall 0.9] [--drop 0.2]
# with no --run: the newest non-dry-run document in evals/history
```

```json
{
  "ok": false,
  "regressions": [
    { "id": "h10-buy-vs-lease", "kind": "drop",
      "rate": 0.4, "baseline": 1.0, "delta": -0.6,
      "detail": "fell 60 points (40% vs 100%) in evals/history/….json" }
  ],
  "overall": { "runs": 15, "passes": 13, "rate": 0.867 },
  "runs": [ … ]
}
```

Exit codes — the contract deploy scripts key on:

| Exit | Meaning |
| ---- | ------- |
| `0` | ok — sign-off holds |
| `1` | **regression** — sign-off is withheld; `regressions[]` names each cause (`drop`, `floor`, `abort`, `transport`, `no-run`) |
| `2` | the verdict could not be computed: no documents, a `--run` file that is missing/unreadable/malformed/empty, an explicit `--baseline` that is missing/malformed/dry-run, or a `--previous` that is missing/dry-run. Treat as **unknown**, never as pass |

Evidence rules (the HOLD on #975, message #20448): every file passed via
`--run` must exist and be valid — one missing file beside a good one exits
`2`, it is never skipped. A run document with zero evaluated cases (and no
overall result behind cases) is **empty evidence** → `2`. An explicit
`--baseline` must exist and be a valid baseline document; only the implied
default (`evals/baseline.json` *when it exists*, which nobody passed) stays
optional. A dry-run document passed as `--previous` or `--baseline`
is a mock, not evidence → `2`.

Wiring into a deploy script:

```sh
# after the nightly (or an on-demand pre-deploy run) has written its history file:
if ! node scripts/eval-gate.mjs; then
  echo "CR-60 eval gate is holding the deploy — see the verdict JSON above" >&2
  exit 1
fi
```

The gate re-checks the thresholds itself (so a verdict works even from a run
document written by an older runner) **and** honours the runner's own `gate`
verdict: if the runner said hold — on ANY evaluated document, not just the
newest — the gate says hold. The overall floor (`--min-overall`) is checked
against every evaluated run the same way.

## Cost model (estimated tokens per run)

Real runs spend money; the caps in `docs/evals.md` are **nightly ≤ $3,
pre-deploy ≤ $1**, enforced by the runner aborting when the reported spend
exceeds `--cap`. The route prices the turn into the message row, not the
response, so `costUsd` is `null` where nothing was reported (T-16: unknown is
never `$0`) and the cap bites on whatever the route does report.

Token estimate per run, grounded in the repo's own numbers:

- **Per turn:** the system prompt + tool strip rides along on every call.
  `src/lib/buzzy/context.ts` budgets `CONTEXT_PROMPT_OVERHEAD_TOKENS = 2200`
  and `CONTEXT_TOOL_OVERHEAD_TOKENS = 1500` for exactly this, and
  `estimateTokens()` counts ≈ 4 characters per token. A QA eval turn is short
  (the case prompts are one or two sentences), so budget **~4k prompt tokens**
  and **~300–600 completion tokens** per turn, plus one `calculate`-class tool
  round trip (~1.5k tool overhead) on the tool-using cases.
- **Nightly set (3 cases × N=5 = 15 runs, ~16 turns):** roughly
  **65–75k prompt tokens and 6–10k completion tokens per nightly**.
- **Full set (13 cases × N=5 = 65 runs, the 2026-12-25 baseline shape):**
  roughly **280–320k prompt and 25–40k completion tokens per run of the whole
  directory.**

On the routed model (`z-ai/glm-5.3-flash` class, flash-lite pricing — the
gateway publishes per-token prices via `/models`, read by
`src/lib/buzzy/pricing.ts`), that lands the nightly set in the **cents-per-night**
range and the full 13-case set comfortably under the $3 nightly cap; the
baseline run's own report is the ground truth and the cap is 1.5× it per the
CR-60 brief. Re-measure after any model or prompt-size change — these are
estimates from the repo's constants, not measurements, and the run document's
`costUsd`/`metricsUnavailable` fields say which one you have.

**Never run the real set without owner sign-off on spend** (approval lane,
issue #738): the dry-run above is the free equivalent for everything except
the model's actual behaviour.

## Files

| Path | Role |
| ---- | ---- |
| `evals/nightly.json` | the committed nightly set manifest (cases + defaults + regression provenance) |
| `evals/cases/*.json` | the case files — prompts and assertions, single source of truth |
| `evals/baseline.json` | the recorded baseline (95.4%, 62/65, 2026-12-25) |
| `evals/history/<ts>.json` | one run document per real run (gitignored artifact) |
| `scripts/eval-live.mjs` | the runner (`--set`, `--dry-run`, `--dry-run-fail`, previous-run diff) |
| `scripts/eval-nightly.mjs` | the nightly job wrapper (`--set` passthrough, HOLD marker, bus line, secrets audit) |
| `scripts/eval-gate.mjs` | the deploy verdict helper (`{ok, regressions}` + exit codes) |
| `scripts/test-eval-live-dryrun.mjs` | the free CI probe for the dry-run pipeline + gate (`test:ci`) |