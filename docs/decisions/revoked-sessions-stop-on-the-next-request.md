# Revoked sessions stop on the next request

**Date:** 2026-12-10 · **Status:** implementation decision for BZ027

**Owner's task:** "Night shift: fix one bug in BeeZilla: BZ027 Changing a password leaves other devices signed in briefly" and "Make design decisions yourself from the game's docs and the owner's evident intent; never stop to ask."

**Source:** BZ027 night-shift brief, 10 December 2026. The earlier sweep at
`/Users/saveon/Desktop/Claude Pages/BeeZilla bug sweep.html`, under "Held back:
need a design decision" / "Sign-in details", says: "A changed password keeps other
devices signed in for up to 5 minutes; the email-first sign-in shows whether an
email has an account. Both are deliberate trade-offs today."

**Decision:** Disable Better Auth's signed session-data cookie cache. A session
must still exist in the shared database to authenticate a new request. This
applies to BeeZilla, Dev Boards and the shared desktop runtime. The existing
password-change and email-first password-reset flows already delete other
sessions; their deletion must take effect on the next request, including when a
device presents cache cookies issued before this change.

This chooses immediate revocation over skipping database reads for five minutes.
It adds a database session lookup per authentication check and therefore may add
latency and load. Keeping the cache while checking revocation would require a
shared lookup anyway; a process-local invalidation list would miss other server
instances. No new revocation store or polling mechanism is needed.

The 400-day rolling session lifetime, daily renewal, sign-in methods and
email-first account lookup policy are unchanged. An already completed or in-flight
request is not recalled, and an idle browser need not visibly navigate away until
it makes another authenticated request.

**Checks:** `scripts/test-sweep-password-session-revocation.ts` uses the real app
auth handler, PGlite and complete cookie jars. It verifies both password paths,
pre-upgrade cache cookies, server API and HTTP session checks, a protected route,
the retained current device, account isolation, and old/new password sign-in.
The existing sweep runner includes this test automatically in `test:ci`.

**Supersedes:** The five-minute session-cache trade-off held back in the sweep.
This records the technical choice for the authorized bug fix, not a separate
owner policy statement. The email-first lookup trade-off remains unchanged.
