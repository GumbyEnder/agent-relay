# #595 — a table handed over in Talk, answered from a real cell

**Verdict:** PASS — 8/8 checks passed, 0 failed.
The checks took 8784 ms; the whole run (boot, sign-in, upload, browser, cleanup) 15368 ms.

Generated 2026-12-14T23:11:33.105Z against http://127.0.0.1:33837 (bundle .output/server/index.mjs).
Model: scripts/stand-in-model.mjs — no BZ_CHAT_KEY in the environment, so a scripted stand-in wrote the words: this proves the READ PATH and the REPLY PLUMBING, not the quality of an answer.
Account: probe-595-***@test.local (magic link, dev mail log).
Table: zorblax-units.csv (zorblax 4271, neighbour 4217).
Web page: http://127.0.0.1:46611/line-readings.html — fluxcore 8,150, neighbour 8,151 (page served by this probe on 127.0.0.1 — the reader refuses private addresses).



## Per-check result

| # | Half | Viewport | Result | Elapsed | The assertion that decided it | Reply excerpt |
| - | ---- | -------- | ------ | ------- | ----------------------------- | ------------- |
| 1 | file (cell) | 1280x800 | **PASS** | 1132 ms | the reply in Talk carries 4271, the zorblax units cell of zorblax-units.csv, and not the neighbouring 4217, and the read_table result carrying that row reached the model | zorblax: units is 4271 — read from the cells of zorblax-units.csv. |
| 2 | web (refusal path) | 1280x800 | **PASS** | 1127 ms | refusal path (not the cell): the URL ask was offered read_table and the reader refused the probe's loopback page in its own words about private addresses, and the reply invented no figure (neither 8,150 nor 8,151) — pass --public-url with a public copy of the fixture for the value assertion | I could not read that table. BeeZilla only reads public pages, not private addresses |
| 3 | file (cell) | 360x780 | **PASS** | 1104 ms | the reply in Talk carries 4271, the zorblax units cell of zorblax-units.csv, and not the neighbouring 4217, and the read_table result carrying that row reached the model | zorblax: units is 4271 — read from the cells of zorblax-units.csv. |
| 4 | web (refusal path) | 360x780 | **PASS** | 1088 ms | refusal path (not the cell): the URL ask was offered read_table and the reader refused the probe's loopback page in its own words about private addresses, and the reply invented no figure (neither 8,150 nor 8,151) — pass --public-url with a public copy of the fixture for the value assertion | I could not read that table. BeeZilla only reads public pages, not private addresses |
| 5 | file (cell) | 390x844 | **PASS** | 1108 ms | the reply in Talk carries 4271, the zorblax units cell of zorblax-units.csv, and not the neighbouring 4217, and the read_table result carrying that row reached the model | zorblax: units is 4271 — read from the cells of zorblax-units.csv. |
| 6 | web (refusal path) | 390x844 | **PASS** | 1038 ms | refusal path (not the cell): the URL ask was offered read_table and the reader refused the probe's loopback page in its own words about private addresses, and the reply invented no figure (neither 8,150 nor 8,151) — pass --public-url with a public copy of the fixture for the value assertion | I could not read that table. BeeZilla only reads public pages, not private addresses |
| 7 | file (cell) | 430x932 | **PASS** | 1128 ms | the reply in Talk carries 4271, the zorblax units cell of zorblax-units.csv, and not the neighbouring 4217, and the read_table result carrying that row reached the model | zorblax: units is 4271 — read from the cells of zorblax-units.csv. |
| 8 | web (refusal path) | 430x932 | **PASS** | 1059 ms | refusal path (not the cell): the URL ask was offered read_table and the reader refused the probe's loopback page in its own words about private addresses, and the reply invented no figure (neither 8,150 nor 8,151) — pass --public-url with a public copy of the fixture for the value assertion | I could not read that table. BeeZilla only reads public pages, not private addresses |

## Setup

| # | Step | Result | Elapsed | Evidence |
| - | ---- | ------ | ------- | -------- |
| 1 | a fresh account signs in by magic link | **PASS** | 53 ms | a new account was created and its session cookie came from the magic link |
| 2 | the CSV is uploaded to the signed-in account | **PASS** | 912 ms | the file is stored as zorblax-units.csv (asset 1, 73 bytes) and is in the account's files |

## What this run proves, and what it does not

- The words: no BZ_CHAT_KEY was in the environment, so scripts/stand-in-model.mjs wrote the replies. Its table branch calls read_table when the turn offers it and answers only from the returned cells, so what is proven is that the cell reached the model and the conversation carried the answer back — NOT that a real model would phrase or choose as well.
- The web half's VALUE assertion needs a page the reader is allowed to open. The guard (src/lib/buzzy/website.ts, guardedPublicFetch) refuses private and loopback addresses before any request, so the page this probe serves on 127.0.0.1 is refused by design; the default web row proves the tool was reached and refused honestly, not that a page's cell was read. Pass --public-url (or BZ_PROBE_WEB_TABLE_URL) with a public copy of the same fixture to assert the cell.
- Only these two tables and these four widths were driven. XLSX, Lockdown, truncated tables, and pages that build their table with scripts are covered by scripts/test-table-read.ts and scripts/test-html-table.ts, not here.
- Nothing was posted to the issue or any tracker.


## Server log tail

```
➜ Listening on: http://127.0.0.1:33837/
2026-12-14T23:11:19.479Z WARN [Better Auth]: Rate limiting could not determine a client IP and is falling back to a single shared per-path bucket. Ensure your runtime forwards a trusted client IP header, then set `advanced.ipAddress.ipAddressHeaders` or `advanced.ipAddress.trustedProxies` so the address can be resolved.
[mail:dev] To: ***@test.local
Subject: Your Dev Boards sign-in link
Link: http://127.0.0.1:33837/api/auth/magic-link/verify?token=***&callbackURL=%2F
Hi there,
Click this link to sign in to Dev Boards:
http://127.0.0.1:33837/api/auth/magic-link/verify?token=***&callbackURL=%2F
This link expires in 15 minutes and can be used once.
If you did not request it, you can ignore this message.
— Dev Boards
---
[buzzy/one-mode] go (fresh) — go: 0.08 × 0.5 (small) × 1 (play) = 0.04 ≤ 3
[buzzy/one-mode] go (fresh) — go: 0.041 × 0.5 (small) × 1 (play) = 0.02 ≤ 3
[buzzy/one-mode] go (fresh) — go: 0.08 × 0.5 (small) × 1 (play) = 0.04 ≤ 3
[buzzy/one-mode] go (fresh) — go: 0.041 × 0.5 (small) × 1 (play) = 0.02 ≤ 3
[buzzy/one-mode] go (fresh) — go: 0.08 × 0.5 (small) × 1 (play) = 0.04 ≤ 3
[buzzy/one-mode] go (fresh) — go: 0.041 × 0.5 (small) × 1 (play) = 0.02 ≤ 3
[buzzy/one-mode] go (fresh) — go: 0.08 × 0.5 (small) × 1 (play) = 0.04 ≤ 3
[buzzy/one-mode] go (fresh) — go: 0.041 × 0.5 (small) × 1 (play) = 0.02 ≤ 3
Stopping server gracefully (5s)... Press Ctrl+C again to force close.Server closed successfully.

```

