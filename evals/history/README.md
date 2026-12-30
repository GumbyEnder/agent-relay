# evals/history

Every `scripts/eval-live.mjs` run writes one `bz-eval-run` JSON here, named for
the moment it started (`2026-12-15T02-00-00Z.json`). Nothing here is committed:
the run JSONs are artifacts, they are ignored by `.gitignore`, and the nightly
job writes them next to the checkout that ran it.

The **gate reads this directory**: `--min-overall` compares against the overall
rate, and any case whose rate has fallen `--drop` (20 points) below the mean of
the runs from the last 7 days withholds sign-off. `evals/baseline.json` is the
committed fallback for a machine that has no history yet.

To record a baseline on purpose, run the set on main, then copy each case's
`rate` (and the run's `startedAt`) from the newest file here into
`evals/baseline.json` and commit that file. Do not edit a run file.
