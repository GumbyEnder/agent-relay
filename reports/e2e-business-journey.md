# Non-technical business journey — machine result

**Verdict:** PASS — 5/5 steps passed, 0 failed.
Steps took 5869 ms; the whole run (boot, sign-in, browser, cleanup) took 8325 ms.

Generated 2026-12-14T21:53:33.111Z against http://127.0.0.1:39633 (server bundle .output/server/index.mjs).
Model: scripts/stand-in-model.mjs — no BZ_CHAT_KEY in the environment, so a scripted stand-in answered: the journey's plumbing is under test, not the words.
Database: PGlite (embedded, in-memory; DATABASE_URL unset); data bz-e2e-journey-SKsdWt (throwaway, removed after the run).


## Per-step result

| # | Step | Result | Elapsed | The assertion that decided it |
| - | ---- | ------ | ------- | ----------------------------- |
| 1 | The person describes the business goal in their own words in Talk | **PASS** | 2087 ms | their goal is in the transcript and BeeZilla replied to it |
| 2 | BeeZilla interviews the person | **PASS** | 2149 ms | the transcript grew by an assistant turn that asks a question, twice |
| 3 | A draft is produced and shown for approval | **PASS** | 1311 ms | a draft appears, not yet approved, with Approve available |
| 4 | The person approves the draft | **PASS** | 77 ms | Approve is recorded: page says approved, API says approved:true |
| 5 | A concrete output appears with a link or id that resolves | **PASS** | 245 ms | the approved work has an id, its link answers 200, and the person can find it again |

## Detail

### 1. The person describes the business goal in their own words in Talk — PASS (2087 ms)

**Asserts:** their goal is in the transcript and BeeZilla replied to it

```json
{
  "url": "http://127.0.0.1:39633/buzzy/talk",
  "typed": "I need to send a proposal to a client for a garden fence job, and I want it to look professional.",
  "reply": "I can ask a few questions before I start, or just go for it — which do you prefer?",
  "turns": 2
}
```

### 2. BeeZilla interviews the person — PASS (2149 ms)

**Asserts:** the transcript grew by an assistant turn that asks a question, twice

```json
{
  "questions": [
    "What problem are you trying to solve?",
    "What would make you (or your team) incredibly satisfied with how this turns out?"
  ],
  "answer": "It's for the Hendersons at 14 Mill Lane. They're deciding between a 12-metre and an 18-metre fence."
}
```

### 3. A draft is produced and shown for approval — PASS (1311 ms)

**Asserts:** a draft appears, not yet approved, with Approve available

```json
{
  "answersGiven": 2,
  "jobId": "job_mxnt7kpn",
  "meta": "Version 1 · not approved",
  "draftChars": 231,
  "draftExcerpt": "In your words: “I need to send a proposal to a client for a garden fence job, and I want it to look professional.”\n\nStand-in reply: It has to be finished in the first week of March 2027. They said the budget is around 2,400 pounds.",
  "leadInNote": null
}
```

### 4. The person approves the draft — PASS (77 ms)

**Asserts:** Approve is recorded: page says approved, API says approved:true

```json
{
  "jobId": "job_mxnt7kpn",
  "pageMeta": "Version 1 · approved",
  "apiStatus": 200,
  "jobStatus": "Approved",
  "approved": true
}
```

### 5. A concrete output appears with a link or id that resolves — PASS (245 ms)

**Asserts:** the approved work has an id, its link answers 200, and the person can find it again

```json
{
  "jobId": "job_mxnt7kpn",
  "link": "http://127.0.0.1:39633/buzzy/talk?job=job_mxnt7kpn",
  "linkStatus": 200,
  "jobStatus": "Approved",
  "title": "It has to be finished in the first week of March 2027. They said the budget is a",
  "execution": {
    "agentName": "bz-job-mxnt7kpn",
    "createdAt": "2026-12-14T21:53:32.220Z",
    "missionId": "msn_tfotqf077l8c",
    "projectId": "board_xrtry9pk7l88",
    "acceptedVersion": 1
  },
  "libraryCards": [
    {
      "title": "It has to be finished in the first week of March 2027. They said the budget is around 2,400 pounds.",
      "sub": "Document · Finished · Dec 14, 2026",
      "controls": [
        "Keep working on it",
        "Open"
      ]
    }
  ],
  "documents": [
    {
      "id": "doc_job_mxnt7kpn",
      "title": "It has to be finished in the first week of March 2027. They said the budget is around 2,400 pounds.",
      "status": "accepted",
      "job_id": "job_mxnt7kpn"
    }
  ],
  "boardCards": [
    "It has to be finished in the first week of March 2027. They .md"
  ],
  "artifacts": []
}
```

## What this run does not prove

- The words: with the stand-in model the interview questions come from the product's own question bank and the draft is the stand-in's echo. This run proves the journey's plumbing, not the draft's quality. Set BZ_CHAT_BASE_URL/BZ_CHAT_KEY to run the same five assertions against the real model.
- Independent acceptance: the run is not reviewed by a person who did not build the feature (BZ-P04's independence requirement).
- The QA-01…QA-20 scenario suite in #210 is untouched; this file is the five-step journey gate only.
- Only one journey (a customer proposal). The other starter journeys were not driven.
- Interrupted calls, budget concurrency, cross-account negatives and mobile/keyboard reach were not exercised here.


## Server log tail

```
➜ Listening on: http://127.0.0.1:39633/
2026-12-14T21:53:26.529Z WARN [Better Auth]: Rate limiting could not determine a client IP and is falling back to a single shared per-path bucket. Ensure your runtime forwards a trusted client IP header, then set `advanced.ipAddress.ipAddressHeaders` or `advanced.ipAddress.trustedProxies` so the address can be resolved.
[mail:dev] To: ***@test.local
Subject: Your Dev Boards sign-in link
Link: http://127.0.0.1:39633/api/auth/magic-link/verify?token=***&callbackURL=%2F
Hi there,
Click this link to sign in to Dev Boards:
http://127.0.0.1:39633/api/auth/magic-link/verify?token=***&callbackURL=%2F
This link expires in 15 minutes and can be used once.
If you did not request it, you can ignore this message.
— Dev Boards
---
[buzzy/one-mode] offer — ask: 0.25 × 4 (medium) × 3 (product) × 10 (can't undo) = 30 > 3
[buzzy/one-mode] ask — go: 0.1 × 0.5 (small) × 1 (play) = 0.05 ≤ 3
[buzzy/one-mode] ask — go: 0.03 × 0.5 (small) × 1 (play) = 0.02 ≤ 3
[buzzy/one-mode] go (ticket) — go: 0.066 × 4 (medium) × 1 (play) = 0.26 ≤ 3
Stopping server gracefully (5s)... Press Ctrl+C again to force close.Server closed successfully.

```
