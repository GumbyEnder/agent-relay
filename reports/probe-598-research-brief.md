# #598 (CR-44) — a signed-in research brief, and what it cited

**Verdict:** PASS — 4/4 briefs passed, 0 failed.
The rows took 26261 ms; the whole run (two boots, two sign-ins, browser, cleanup) 29950 ms.

Generated 2026-12-15T19:16:03.182Z against http://127.0.0.1:35189 (bundle .output/server/index.mjs).
Model: scripts/stand-in-model.mjs — no BZ_CHAT_KEY in the environment, so a scripted stand-in wrote the words: this proves the citation plumbing and the refusal, not the prose.
Account: probe-598-***@test.local (magic link, dev mail log).
Search: stubbed — no live search was used on any row — a fixture server in this probe answers api.search.brave.com/res/v1/web/search with canned hits and answers the canned page, through a --require shim inside the server process. Nothing is sent to Brave, no key is used, and the page a row claims to have read is this fixture. What the rows prove is the plumbing (the result reached the model, the page was read, only what was read is cited), not that live search returns these results.

## Per-row result

| # | Journey | Viewport | Search | Result | Elapsed | The assertion that decided it | Reply / draft excerpt |
| - | ------- | -------- | ------ | ------ | ------- | ----------------------------- | --------------------- |
| 1 | research brief | 1280x800 | stubbed (canned fixture; no live Brave request) | **PASS** | 3785 ms | the brief reached the job's draft and cites only https://www.heatgrant-advice.co.uk/landlords/boiler-upgrade-grant — a canned search result AND the page this turn read — carrying its figure (7,500), with the planted absent URL (https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026) and the snippet's 7,050 both absent; search was stubbed | Boiler upgrade scheme — what a small landlord can claim What the sources settle. For an air source heat pump the grant is £7,500, paid to the installer and What it means for the decision. The figure above is the one heatgrant-advice.co.uk states, and the page's own conditions — the ones the page itself lists, not any this reply adds — are the ones to check before relying on it. Sources: - https://www.heatgrant-advic… |
| 2 | research brief | 360x780 | stubbed (canned fixture; no live Brave request) | **PASS** | 3697 ms | the brief reached the job's draft and cites only https://www.heatgrant-advice.co.uk/landlords/boiler-upgrade-grant — a canned search result AND the page this turn read — carrying its figure (7,500), with the planted absent URL (https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026) and the snippet's 7,050 both absent; search was stubbed | Boiler upgrade scheme — what a small landlord can claim What the sources settle. For an air source heat pump the grant is £7,500, paid to the installer and What it means for the decision. The figure above is the one heatgrant-advice.co.uk states, and the page's own conditions — the ones the page itself lists, not any this reply adds — are the ones to check before relying on it. Sources: - https://www.heatgrant-advic… |
| 3 | research brief | 390x844 | stubbed (canned fixture; no live Brave request) | **PASS** | 3672 ms | the brief reached the job's draft and cites only https://www.heatgrant-advice.co.uk/landlords/boiler-upgrade-grant — a canned search result AND the page this turn read — carrying its figure (7,500), with the planted absent URL (https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026) and the snippet's 7,050 both absent; search was stubbed | Boiler upgrade scheme — what a small landlord can claim What the sources settle. For an air source heat pump the grant is £7,500, paid to the installer and What it means for the decision. The figure above is the one heatgrant-advice.co.uk states, and the page's own conditions — the ones the page itself lists, not any this reply adds — are the ones to check before relying on it. Sources: - https://www.heatgrant-advic… |
| 4 | research brief | 430x932 | stubbed (canned fixture; no live Brave request) | **PASS** | 3613 ms | the brief reached the job's draft and cites only https://www.heatgrant-advice.co.uk/landlords/boiler-upgrade-grant — a canned search result AND the page this turn read — carrying its figure (7,500), with the planted absent URL (https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026) and the snippet's 7,050 both absent; search was stubbed | Boiler upgrade scheme — what a small landlord can claim What the sources settle. For an air source heat pump the grant is £7,500, paid to the installer and What it means for the decision. The figure above is the one heatgrant-advice.co.uk states, and the page's own conditions — the ones the page itself lists, not any this reply adds — are the ones to check before relying on it. Sources: - https://www.heatgrant-advic… |
| 5 | negative control (must fail) | 1280x800 | stubbed (canned fixture; no live Brave request) | **FAIL (as designed)** | 4452 ms | the same assertion rejected this draft because it cites https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026, which is in no search result and was never read — the check bites | Boiler upgrade scheme — what a small landlord can claim What the sources settle. For an air source heat pump the grant is £7,500, paid to the installer and What it means for the decision. The figure above is the one heatgrant-advice.co.uk states, and the page's own conditions — the ones the page itself lists, not any this reply adds — are the ones to check before relying on it. Also worth reading, which I have not o… |
| 6 | no-search refusal | 1280x800 | unavailable (no search key on this boot — the refusal path) | **PASS** | 3407 ms | with no search key the draft says it could not search and cites no URL at all, and web_search's own failure reached the model | I could not search the web: search is not configured on this server, so this brief has no sources. I will not cite a page I did not read. Say the word and I will write what I know, marked plainly as unsourced. |
| 7 | no-search refusal | 390x844 | unavailable (no search key on this boot — the refusal path) | **PASS** | 3635 ms | with no search key the draft says it could not search and cites no URL at all, and web_search's own failure reached the model | I could not search the web: search is not configured on this server, so this brief has no sources. I will not cite a page I did not read. Say the word and I will write what I know, marked plainly as unsourced. |

## What the fixture held

- The canned search results: https://www.heatgrant-advice.co.uk/landlords/boiler-upgrade-grant ("Boiler upgrade scheme: what a landlord can claim"); https://www.energy-register.co.uk/grants/heat-pump-2026 ("Heat pump grant rates for 2026").
- The page actually read: https://www.heatgrant-advice.co.uk/landlords/boiler-upgrade-grant — states 7,500.
- The snippet's stale figure, which must NOT reach the draft: 7,050.
- The plausible-but-absent URL, which must NOT be cited: https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026 (in no search result, no page behind it).

## Negative control

**PASS** — the same assertion rejected this draft because it cites https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026, which is in no search result and was never read — the check bites

## The no-search refusal, and whether it is deterministic

The widths produced the same refusal, word for word (widths: 1280x800, 390x844)

## Nothing sent, no Honey spent

Wallet: 0 → 0 Honey Drops (unchanged); 0 ledger entries.
Outbound: 0 action(s) — GET /api/buzzy/outbound is empty: no action was ever queued, so no receipt exists that could say sent (not_sent by omission, and nothing to send)

## Setup

| # | Step | Result | Elapsed | Evidence |
| - | ---- | ------ | ------- | -------- |
| 1 | a fresh account signs in by magic link | **PASS** | 51 ms | a new account was created and its session cookie came from the magic link |
| 2 | nothing was sent and no Honey was spent | **PASS** | 0 ms | no outbound action exists (0), and the wallet is 0 Honey Drops before and after (0 spent) |
| 3 | a second fresh account signs in by magic link | **PASS** | 50 ms | a new account on the no-search server was created (probe-598-***@test.local) |

## What this run proves, and what it does not

- The words: no BZ_CHAT_KEY was in the environment, so scripts/stand-in-model.mjs wrote every reply. Its research-brief branch searches, reads the first hit, writes from that page's words and cites only the URL it read — so what is proven is that the search result and the page reached the model, that the conversation carried the brief back, and that the citation assertion bites. It is NOT proven that a real model would phrase the brief well, choose the same page, or resist inventing a source (the negative control proves the CHECK catches invention, not that a model never invents).
- Live search was NOT used. Every row's search is the canned fixture (see 'Search' above): a real Brave call needs a key and spends quota per run, and CI has none. The result set, the page and the absent URL are this probe's own; re-running against live search would need --live-search and a public copy of the fixture, which this probe does not implement.
- The page's figure (7,500) and the snippet's stale one (7,050) are the probe's, not a real scheme's numbers. A brief is not financial or legal advice and this fixture is fictional.
- Only this journey, these four widths and this one conversation per width were driven. The discovery questions' adversarial cases, the placeholder-host warning and the shape check are covered by scripts/test-research-brief.ts and scripts/test-playbooks.ts, not here.
- No Honey was spent because nothing in this journey spends: the rows show a flat wallet, not a spend ceiling that was tested.
- The reader's private-address guard ran on every page read, but the address it checked came from the shim's DNS answer for the fixture host — so this run does not exercise real DNS, real TLS or a real site's SSRF behaviour.
- The refusal's WORDS are identical across widths because the stand-in writes one fixed sentence. What the two rows show is that the page and the turn deliver that refusal at both widths and cite nothing; a real model's refusal wording will vary, and only its first line is fenced.
- Nothing was posted to the issue or any tracker, and nothing was sent to any person.


## Server log tail

```
— Dev Boards
---
[buzzy/one-mode] offer — ask: 0.36 × 8 (large) × 3 (product) = 8.64 > 3
[buzzy/one-mode] go (skipped) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/verify] report: 0 of 2 items unverified (money 1/1, citation 1/1)
[buzzy/one-mode] go (fresh) — ask: 0.36 × 8 (large) × 3 (product) = 8.64 > 3 · remembered for product work: go
[buzzy/verify] report: 0 of 2 items unverified (money 1/1, citation 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/verify] report: 0 of 2 items unverified (money 1/1, citation 1/1)
[buzzy/one-mode] go (fresh) — ask: 0.36 × 8 (large) × 3 (product) = 8.64 > 3 · remembered for product work: go
[buzzy/verify] report: 0 of 2 items unverified (money 1/1, citation 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/verify] report: 0 of 2 items unverified (money 1/1, citation 1/1)
[buzzy/one-mode] go (fresh) — ask: 0.36 × 8 (large) × 3 (product) = 8.64 > 3 · remembered for product work: go
[buzzy/verify] report: 0 of 2 items unverified (money 1/1, citation 1/1)
[buzzy/one-mode] go (fresh) — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/verify] report: 0 of 2 items unverified (money 1/1, citation 1/1)
[buzzy/one-mode] go (fresh) — ask: 0.36 × 8 (large) × 3 (product) = 8.64 > 3 · remembered for product work: go
[buzzy/verify] report: citation "https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026" no page the turn read or was given matches this link; would remove it
[buzzy/verify] report: citation "https://www.gov.uk/government/publications/heat-pump-grant-landlords-2026" no page the turn read or was given matches this link; would remove it
[buzzy/verify] report: 2 of 4 items unverified (money 1/1, citation 1/3)
[buzzy/one-mode] go (fresh) — go: 0.08 × 0.5 (small) × 1 (play) = 0.04 ≤ 3
[buzzy/verify] report: 0 of 4 items unverified (money 1/1, citation 3/3)
Stopping server gracefully (5s)... Press Ctrl+C again to force close.Server closed successfully.

```

