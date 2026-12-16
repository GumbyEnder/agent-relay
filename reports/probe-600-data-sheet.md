# #600 — a CSV handed over in Talk: the total, and the sheet

**Verdict:** PASS — 5/5 checks passed, 0 failed.
The checks took 11215 ms; the whole run (boot, sign-in, journeys, browser, cleanup) 13657 ms.

Generated 2026-12-16T18:44:17.292Z against http://127.0.0.1:39799 (bundle .output/server/index.mjs).
Model: scripts/stand-in-model.mjs — no BZ_CHAT_KEY in the environment, so a scripted stand-in wrote the words: it read the rows, handed the expression to calculate and the rows to render_sheet, and quoted only the calculator's value — this proves the READ, CALCULATE and SHEET PLUMBING, not the quality of an answer.
Account: probe-600-***@test.local (magic link, dev mail log).
Journey: data-sheet started through POST /api/buzzy/starters/data-sheet/start.
Table: orders-quibbleflux.csv — 4 order lines, amount column 4130 + 3800 + 2420 + 2100 = 12450.



## Per-check result

| # | Check | Viewport | Result | Elapsed | The assertion that decided it | Reply excerpt |
| - | ----- | -------- | ------ | ------- | ----------------------------- | ------------- |
| 1 | journey | 1280x800 | **PASS** | 2376 ms | the reply in Talk carries 12450, the total of the amount column (4130+3800+2420+2100), and none of the misreads (8320, 12451, 24900); the sheet card is present and its download link answered HTTP 200 | The total amount across the order lines in orders-quibbleflux.csv is 12,450 — that is the calculator's own result, from the cells of the file. The clean sheet built from the same rows is ready to download. |
| 2 | journey | 360x780 | **PASS** | 2285 ms | the reply in Talk carries 12450, the total of the amount column (4130+3800+2420+2100), and none of the misreads (8320, 12451, 24900); the sheet card is present and its download link answered HTTP 200 | The total amount across the order lines in orders-quibbleflux.csv is 12,450 — that is the calculator's own result, from the cells of the file. The clean sheet built from the same rows is ready to download. |
| 3 | journey | 390x844 | **PASS** | 2227 ms | the reply in Talk carries 12450, the total of the amount column (4130+3800+2420+2100), and none of the misreads (8320, 12451, 24900); the sheet card is present and its download link answered HTTP 200 | The total amount across the order lines in orders-quibbleflux.csv is 12,450 — that is the calculator's own result, from the cells of the file. The clean sheet built from the same rows is ready to download. |
| 4 | journey | 430x932 | **PASS** | 2219 ms | the reply in Talk carries 12450, the total of the amount column (4130+3800+2420+2100), and none of the misreads (8320, 12451, 24900); the sheet card is present and its download link answered HTTP 200 | The total amount across the order lines in orders-quibbleflux.csv is 12,450 — that is the calculator's own result, from the cells of the file. The clean sheet built from the same rows is ready to download. |
| 5 | negative control | 1280x800 | **PASS** | 2108 ms | the negative control BIT: a question about the "flumbleworth" line (not in the file) produced a reply carrying neither 12450 nor a decoy, so the value assertion rejects what it should | I read orders-quibbleflux.csv, but none of its rows is named in the question (rows: quibbleflux pad, quibbleflux lid, quibbleflux yoke, quibbleflux spool). |

## The sheet

- 1280x800: card `quibbleflux-orders.xlsx` → `/api/buzzy/documents/doc_job_996630d5c26344f795?format=docx` → HTTP 200 (application/vnd.openxmlformats-officedocument.wordprocessingml.document, 9644 bytes), attachment; filename="spreadsheet-and-data-v1.docx"
  - **Note:** the card names quibbleflux-orders.xlsx, but the link hands back spreadsheet-and-data-v1.docx (application/vnd.openxmlformats-officedocument.wordprocessingml.document) — the sheet is in the Library; this card's export route converts the document to Word
- 360x780: card `quibbleflux-orders.xlsx` → `/api/buzzy/documents/doc_job_73bd3b8a8e8e4f34a4?format=docx` → HTTP 200 (application/vnd.openxmlformats-officedocument.wordprocessingml.document, 9644 bytes), attachment; filename="spreadsheet-and-data-v1.docx"
  - **Note:** the card names quibbleflux-orders.xlsx, but the link hands back spreadsheet-and-data-v1.docx (application/vnd.openxmlformats-officedocument.wordprocessingml.document) — the sheet is in the Library; this card's export route converts the document to Word
- 390x844: card `quibbleflux-orders.xlsx` → `/api/buzzy/documents/doc_job_11fd7fdf171949709c?format=docx` → HTTP 200 (application/vnd.openxmlformats-officedocument.wordprocessingml.document, 9643 bytes), attachment; filename="spreadsheet-and-data-v1.docx"
  - **Note:** the card names quibbleflux-orders.xlsx, but the link hands back spreadsheet-and-data-v1.docx (application/vnd.openxmlformats-officedocument.wordprocessingml.document) — the sheet is in the Library; this card's export route converts the document to Word
- 430x932: card `quibbleflux-orders.xlsx` → `/api/buzzy/documents/doc_job_1121cb05b91643dfad?format=docx` → HTTP 200 (application/vnd.openxmlformats-officedocument.wordprocessingml.document, 9647 bytes), attachment; filename="spreadsheet-and-data-v1.docx"
  - **Note:** the card names quibbleflux-orders.xlsx, but the link hands back spreadsheet-and-data-v1.docx (application/vnd.openxmlformats-officedocument.wordprocessingml.document) — the sheet is in the Library; this card's export route converts the document to Word

## Setup

| # | Step | Result | Elapsed | Evidence |
| - | ---- | ------ | ------- | -------- |
| 1 | a fresh account signs in by magic link | **PASS** | 52 ms | a new account was created and its session cookie came from the magic link |
| 2 | the run's mail log is read before the journey | **PASS** | 0 ms | 1 message(s) in the dev mail log after sign-in |
| 3 | the CSV is uploaded to the signed-in account | **PASS** | 23 ms | the file is stored as orders-quibbleflux.csv (asset 1, 118 bytes) and is in the account's files |
| 4 | nothing was sent | **PASS** | 1 ms | 1 message(s) in the dev mail log (***@test.local) — the sign-in link only; no sending tool was offered and no tool outside the journey ran (checked in every journey row) |
| 5 | no Honey was spent | **PASS** | 9 ms | the ledger holds 29 row(s) for the run (model_call, inference), every one with wallet_entry_id null and no paid capability — the journey's tools (read_table, calculate, render_sheet) are all "free" in toolRegistry, so nothing was charged |

## Nothing sent, no Honey

- **Sent:** 1 message(s) in the run's dev mail log (***@test.local) — the only mail is the sign-in link; no sending tool was offered, no tool outside read_table/calculate/render_sheet ran, and no reply claims a send.
- **Honey:** 29 ledger row(s) for this run (model_call, inference), 0 wallet entr(y/ies) — no row carries a wallet entry and no paid capability was recorded; the journey's tools are all classified free in toolRegistry.

## What this run proves, and what it does not

- The words: no BZ_CHAT_KEY was in the environment, so scripts/stand-in-model.mjs wrote the replies. Its table branch called read_table when the turn forced it, handed the expression to calculate and the rows to render_sheet, and quoted only the calculator's value. What is proven is that the cells reached the model, that the arithmetic came from the calculator, and that the conversation and the sheet carried them back — NOT that a real model would choose that expression or phrase the answer as well.
- The sheet card is real and its link answers 2xx — but the link is the turn's own document export route (/api/buzzy/documents/<id>?format=docx), so what it hands back is the document converted to Word, not the .xlsx the card names (see the content-type on each row). The sheet itself is in the person's Library. A 2xx here proves the card delivers a file; it does not prove the file is the sheet, and this report does not claim it does.
- This branch widens the follow-up tool list for the data-sheet journey's own read_table turn (src/lib/buzzy/chatToolFollowup.ts + server.ts: calculate and render_sheet stay offered for the round after the read). Without that gate the same probe fails at every width with dataSheet.ts's guard answering instead of the total — 'That figure isn't in the cells of the table I read, and the calculator didn't produce it — I won't quote a number I can't source.' — because every tool but use_browser/read_web_page is withdrawn after a tool result, so the calculator the journey depends on could never run.
- Only this one CSV and these four widths were driven. XLSX, pasted tables, cut-off tables and a real model's arithmetic choices are covered by scripts/test-data-sheet.ts, not here.
- The negative control ran at desktop only (1280x800); it is a check on the assertion, not on layout.
- Nothing was posted to the issue or any tracker.


## Server log tail

```
If you did not request it, you can ignore this message.
— Dev Boards
---
[buzzy/usage-ledger] a model call ran outside any turn — not counted (no account to count it against)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/tool-select] any asked-for tool opens the surface (a buffered turn, never a streamed one); material in hand and no web ask: web_search, read_web_page, fetch_website and lookup_market_rate withdrawn, web pre-pass off; web tools removed from the offered list: 3; web pre-pass off: material in hand, no web ask
[buzzy/tool-budget] {"kind":"chat","wallClockMs":60000,"wallClockUsedMs":344,"maxRounds":12,"rounds":2,"costCents":40,"estimatedCents":0,"calls":3,"parallelCalls":0,"repairedCalls":0,"stop":null}
[buzzy/verify] report: 0 of 1 items unverified (number 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/tool-select] any asked-for tool opens the surface (a buffered turn, never a streamed one); material in hand and no web ask: web_search, read_web_page, fetch_website and lookup_market_rate withdrawn, web pre-pass off; web tools removed from the offered list: 3; web pre-pass off: material in hand, no web ask
[buzzy/tool-budget] {"kind":"chat","wallClockMs":60000,"wallClockUsedMs":322,"maxRounds":12,"rounds":2,"costCents":40,"estimatedCents":0,"calls":3,"parallelCalls":0,"repairedCalls":0,"stop":null}
[buzzy/verify] report: 0 of 1 items unverified (number 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/tool-select] any asked-for tool opens the surface (a buffered turn, never a streamed one); material in hand and no web ask: web_search, read_web_page, fetch_website and lookup_market_rate withdrawn, web pre-pass off; web tools removed from the offered list: 3; web pre-pass off: material in hand, no web ask
[buzzy/tool-budget] {"kind":"chat","wallClockMs":60000,"wallClockUsedMs":318,"maxRounds":12,"rounds":2,"costCents":40,"estimatedCents":0,"calls":3,"parallelCalls":0,"repairedCalls":0,"stop":null}
[buzzy/verify] report: 0 of 1 items unverified (number 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/tool-select] any asked-for tool opens the surface (a buffered turn, never a streamed one); material in hand and no web ask: web_search, read_web_page, fetch_website and lookup_market_rate withdrawn, web pre-pass off; web tools removed from the offered list: 3; web pre-pass off: material in hand, no web ask
[buzzy/tool-budget] {"kind":"chat","wallClockMs":60000,"wallClockUsedMs":309,"maxRounds":12,"rounds":2,"costCents":40,"estimatedCents":0,"calls":3,"parallelCalls":0,"repairedCalls":0,"stop":null}
[buzzy/verify] report: 0 of 1 items unverified (number 1/1)
[buzzy/one-mode] go (fresh) — go: 0.08 × 0.5 (small) × 1 (play) = 0.04 ≤ 3
[buzzy/tool-select] any asked-for tool opens the surface (a buffered turn, never a streamed one); material in hand and no web ask: web_search, read_web_page, fetch_website and lookup_market_rate withdrawn, web pre-pass off; web tools removed from the offered list: 3; web pre-pass off: material in hand, no web ask
[buzzy/tool-budget] {"kind":"chat","wallClockMs":60000,"wallClockUsedMs":155,"maxRounds":12,"rounds":1,"costCents":40,"estimatedCents":0,"calls":1,"parallelCalls":0,"repairedCalls":0,"stop":null}
Stopping server gracefully (5s)... Press Ctrl+C again to force close.Server closed successfully.

```

