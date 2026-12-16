# #600 — a CSV handed over in Talk: the total, and the sheet

**Verdict:** PASS — 5/5 checks passed, 0 failed.
The checks took 11302 ms; the whole run (boot, sign-in, journeys, browser, cleanup) 13996 ms.

Generated 2026-12-16T03:38:28.295Z against http://127.0.0.1:45853 (bundle .output/server/index.mjs).
Model: scripts/stand-in-model.mjs — no BZ_CHAT_KEY in the environment, so a scripted stand-in wrote the words: it read the rows, handed the expression to calculate and the rows to render_sheet, and quoted only the calculator's value — this proves the READ, CALCULATE and SHEET PLUMBING, not the quality of an answer.
Account: probe-600-***@test.local (magic link, dev mail log).
Journey: data-sheet started through POST /api/buzzy/starters/data-sheet/start.
Table: orders-quibbleflux.csv — 4 order lines, amount column 4130 + 3800 + 2420 + 2100 = 12450.



## Per-check result

| # | Check | Viewport | Result | Elapsed | The assertion that decided it | Reply excerpt |
| - | ----- | -------- | ------ | ------- | ----------------------------- | ------------- |
| 1 | journey | 1280x800 | **PASS** | 2380 ms | the reply in Talk carries 12450, the total of the amount column (4130+3800+2420+2100), and none of the misreads (8320, 12451, 24900); the sheet card is present and its download link answered HTTP 200 with application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, xlsx bytes named quibbleflux-orders.xlsx — the card's name and the bytes agree | The total amount across the order lines in orders-quibbleflux.csv is 12,450 — that is the calculator's own result, from the cells of the file. The clean sheet built from the same rows is ready to download. |
| 2 | journey | 360x780 | **PASS** | 2271 ms | the reply in Talk carries 12450, the total of the amount column (4130+3800+2420+2100), and none of the misreads (8320, 12451, 24900); the sheet card is present and its download link answered HTTP 200 with application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, xlsx bytes named quibbleflux-orders.xlsx — the card's name and the bytes agree | The total amount across the order lines in orders-quibbleflux.csv is 12,450 — that is the calculator's own result, from the cells of the file. The clean sheet built from the same rows is ready to download. |
| 3 | journey | 390x844 | **PASS** | 2269 ms | the reply in Talk carries 12450, the total of the amount column (4130+3800+2420+2100), and none of the misreads (8320, 12451, 24900); the sheet card is present and its download link answered HTTP 200 with application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, xlsx bytes named quibbleflux-orders.xlsx — the card's name and the bytes agree | The total amount across the order lines in orders-quibbleflux.csv is 12,450 — that is the calculator's own result, from the cells of the file. The clean sheet built from the same rows is ready to download. |
| 4 | journey | 430x932 | **PASS** | 2264 ms | the reply in Talk carries 12450, the total of the amount column (4130+3800+2420+2100), and none of the misreads (8320, 12451, 24900); the sheet card is present and its download link answered HTTP 200 with application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, xlsx bytes named quibbleflux-orders.xlsx — the card's name and the bytes agree | The total amount across the order lines in orders-quibbleflux.csv is 12,450 — that is the calculator's own result, from the cells of the file. The clean sheet built from the same rows is ready to download. |
| 5 | negative control | 1280x800 | **PASS** | 2118 ms | the negative control BIT: a question about the "flumbleworth" line (not in the file) produced a reply carrying neither 12450 nor a decoy, so the value assertion rejects what it should | I read orders-quibbleflux.csv, but none of its rows is named in the question (rows: quibbleflux pad, quibbleflux lid, quibbleflux yoke, quibbleflux spool). |

## The sheet

- 1280x800: card `quibbleflux-orders.xlsx` → `/api/buzzy/documents/doc_job_4750e54890b54232a7?format=xlsx` → HTTP 200 (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, 6680 bytes), attachment; filename="quibbleflux-orders.xlsx" — bytes: xlsx
- 360x780: card `quibbleflux-orders.xlsx` → `/api/buzzy/documents/doc_job_3e4933b78a484075ba?format=xlsx` → HTTP 200 (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, 6679 bytes), attachment; filename="quibbleflux-orders.xlsx" — bytes: xlsx
- 390x844: card `quibbleflux-orders.xlsx` → `/api/buzzy/documents/doc_job_2de109d8581a4b00b8?format=xlsx` → HTTP 200 (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, 6679 bytes), attachment; filename="quibbleflux-orders.xlsx" — bytes: xlsx
- 430x932: card `quibbleflux-orders.xlsx` → `/api/buzzy/documents/doc_job_8be626ee397945129b?format=xlsx` → HTTP 200 (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, 6680 bytes), attachment; filename="quibbleflux-orders.xlsx" — bytes: xlsx

## Setup

| # | Step | Result | Elapsed | Evidence |
| - | ---- | ------ | ------- | -------- |
| 1 | a fresh account signs in by magic link | **PASS** | 56 ms | a new account was created and its session cookie came from the magic link |
| 2 | the run's mail log is read before the journey | **PASS** | 0 ms | 1 message(s) in the dev mail log after sign-in |
| 3 | the CSV is uploaded to the signed-in account | **PASS** | 25 ms | the file is stored as orders-quibbleflux.csv (asset 1, 118 bytes) and is in the account's files |
| 4 | nothing was sent | **PASS** | 0 ms | 1 message(s) in the dev mail log (***@test.local) — the sign-in link only; no sending tool was offered and no tool outside the journey ran (checked in every journey row) |
| 5 | no Honey was spent | **PASS** | 11 ms | the ledger holds 29 row(s) for the run (model_call, inference), every one with wallet_entry_id null and no paid capability — the journey's tools (read_table, calculate, render_sheet) are all "free" in toolRegistry, so nothing was charged |

## Nothing sent, no Honey

- **Sent:** 1 message(s) in the run's dev mail log (***@test.local) — the only mail is the sign-in link; no sending tool was offered, no tool outside read_table/calculate/render_sheet ran, and no reply claims a send.
- **Honey:** 29 ledger row(s) for this run (model_call, inference), 0 wallet entr(y/ies) — no row carries a wallet entry and no paid capability was recorded; the journey's tools are all classified free in toolRegistry.

## What this run proves, and what it does not

- The words: no BZ_CHAT_KEY was in the environment, so scripts/stand-in-model.mjs wrote the replies. Its table branch called read_table when the turn forced it, handed the expression to calculate and the rows to render_sheet, and quoted only the calculator's value. What is proven is that the cells reached the model, that the arithmetic came from the calculator, and that the conversation and the sheet carried them back — NOT that a real model would choose that expression or phrase the answer as well.
- The sheet card's name and the bytes behind its link are checked against each other (#783): the served Content-Type must be the spreadsheet type, the delivered filename must carry the extension the card names, and the bytes themselves must be an .xlsx (a ZIP carrying xl/workbook.xml). What is proven is that the file the card offers IS the sheet it names — not merely that the link answered 2xx, which is all #600's report could say. The sheet is also in the person's Library.
- This branch widens the follow-up tool list for the data-sheet journey's own read_table turn (src/lib/buzzy/chatToolFollowup.ts + server.ts: calculate and render_sheet stay offered for the round after the read). Without that gate the same probe fails at every width with dataSheet.ts's guard answering instead of the total — 'That figure isn't in the cells of the table I read, and the calculator didn't produce it — I won't quote a number I can't source.' — because every tool but use_browser/read_web_page is withdrawn after a tool result, so the calculator the journey depends on could never run.
- Only this one CSV and these four widths were driven. XLSX, pasted tables, cut-off tables and a real model's arithmetic choices are covered by scripts/test-data-sheet.ts, not here.
- The negative control ran at desktop only (1280x800); it is a check on the assertion, not on layout.
- Nothing was posted to the issue or any tracker.


## Server log tail

```
➜ Listening on: http://127.0.0.1:45853/
2026-12-16T03:38:16.186Z WARN [Better Auth]: Rate limiting could not determine a client IP and is falling back to a single shared per-path bucket. Ensure your runtime forwards a trusted client IP header, then set `advanced.ipAddress.ipAddressHeaders` or `advanced.ipAddress.trustedProxies` so the address can be resolved.
[mail:dev] To: ***@test.local
Subject: Your Dev Boards sign-in link
Link: http://127.0.0.1:45853/api/auth/magic-link/verify?token=***&callbackURL=%2F
Hi there,
Click this link to sign in to Dev Boards:
http://127.0.0.1:45853/api/auth/magic-link/verify?token=***&callbackURL=%2F
This link expires in 15 minutes and can be used once.
If you did not request it, you can ignore this message.
— Dev Boards
---
[buzzy/usage-ledger] a model call ran outside any turn — not counted (no account to count it against)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/verify] report: 0 of 1 items unverified (number 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/verify] report: 0 of 1 items unverified (number 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/verify] report: 0 of 1 items unverified (number 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/verify] report: 0 of 1 items unverified (number 1/1)
[buzzy/one-mode] go (fresh) — go: 0.08 × 0.5 (small) × 1 (play) = 0.04 ≤ 3
Stopping server gracefully (5s)... Press Ctrl+C again to force close.Server closed successfully.

```

