# A company is who you share with

**Date:** 2026-12-25 · **Status:** decided

**Owner's words:** "To be clear, there is an open mode in the settings that should open up everything you do. And
there is a QR code on each board where you can share the individual board. And there is a company in which you can
share what you know with a company or a group of people."

And the day before: "this does not need to be an official registered company, but any group, association, business
that you'd like to share content with."

**Why:** a company was a name with a few facts, and nobody could be in it. Sharing "with my business" meant everybody
on the team account, so somebody with a bakery and a choir could only share with both.

**Decision:**

1. **Three ways to share, each by itself:** Open (a setting) opens everything; the QR code or link shares one board;
   a company shares what you choose with the people in it.
2. **A company has people.** Its owner adds them by email and hands each one a link; whoever opens it signed in with
   that address and says yes is in. BeeZilla sends no email and says so. Removing somebody works at once, and
   anybody can leave.
   Everybody in it can share boards of their own with it, not only its owner. Who leaves or is taken out takes theirs along.
3. **One company never sees what another one is shown.** Who is in a company only its owner sees; the others learn of
   each other when one of them shares something with it.
4. **Being in a company is not being in the account.** They see the boards shared with that company and nothing else:
   no documents, no Memory, no settings. The team account stays what it was, for people who work inside the account.
5. **The Share window** has the QR code first, then a line for each company by its name, then the world. A company with
   nobody in it leads to adding them; with no company yet, to making one. The team account has a line of its own only
   for somebody who has a team.
6. For the people in it, what is shared is on Inspiration, under **From your team**, with its owner's and the
   company's name.
7. A name goes when the sharing goes: whoever built a copy is no longer told whose board it was.
8. Lockdown stops it at once and refuses it; it doesn't come back by itself. Going to Open and back leaves it alone.

**Not built yet:** everybody in a company working on the same board at the same time (the owner's list, "All boards have
to be multiplayer"). Until then they look at it live, build on a copy, and send changes back.

**In the code:** `src/lib/buzzy/companyPeople.ts` (who is in it), `boardSharing.ts` (the switches), `openBoards.ts`
(`inCompany`, under "who sees which board"), `migrations/0117_buzzy_company_people.sql`, `public/buzzy/companies.js`
(People), `board-share.js` (the window), `join.html` (the invitation). Guards:
`scripts/test-sweep-company-people.ts`, `scripts/test-sweep-board-sharing.ts`, `scripts/test-sweep-board-share-ui.mjs`,
`scripts/probe-board-share.mjs` and `scripts/probe-company-people.mjs` (browser; the second with two signed-in people).

**Changes** [The mode is one setting; each board has a Share button](share-one-board.md), point 2: "With my business"
became a line for each company.
