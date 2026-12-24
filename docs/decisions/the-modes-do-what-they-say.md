# The modes do what they say

**Date:** 2026-11-28 · **Status:** decided (the names of Inspiration's sections are newer:
[Inspiration in three panels](inspiration-in-three-panels.md), 2026-12-23)

**Owner's words:** "The tooltip for advocacy mode. Should be, BZilla looks for opportunities. for
collaboration between your account and others to your benefit.
Lockdown: Beezilla goes the extra mile to protect your data. no web lookups, and no music,
picture or 3D makers. The Inspiration wall is hidden. But your messages still reach the AI
provider that answers you; that is how the website works.
Open: Your boards and work are shared with everyone so they can build on your work and send you
back positive changes.
You should also update them to work like that"

**Decision:** each mode's description is the owner's sentence (spelled "BeeZilla"), shown under
the slider and when hovering each choice, and each mode does what its sentence says:

- **Advocate** — the person's own work stays private. BeeZilla compares it, on the server, with
  the boards people share in Open and shows the ones that could help ("Opportunities for you",
  with the words they have in common and Build on it). Nothing of the person's is sent anywhere
  or shown to anyone to do this. Since 2026-12-24 the conversations that fixed rules find
  private are sorted out first (below).
- **Lockdown** — unchanged: no web lookups, no music, picture or 3D makers, the Inspiration wall
  hidden; messages still reach the AI provider. Changes already sent to the person can still be
  read and answered (that sends nothing). Since 2026-12-23 the person's agents and BeeZilla do not
  ask each other in Lockdown either, and nothing goes to the Hive
  ([decision](the-hive-window-is-back.md)). Since 2026-12-24 the app pushes nothing up, one AI reads
  what is typed, and the sentence says so
  ([decision](lockdown-reaches-only-the-ai-that-answers.md)).
- **Open** — the person's boards, and the work on them (the pictures, music, videos and 3D
  models their cards hold), can be seen by everyone signed in to BeeZilla, live (never the
  "Who it serves" card, which is the person's own whatever the mode, a drawing, node setting, a
  file that is not on a shared board, an id or email, or the conversation). Anyone can **build on** a board (a copy, files included, in their own account,
  as a new conversation; one copy per person and board) and **send back** what they added or
  improved. Removals are never sent, and instruction cards (agent.md, skills, API and browser
  nodes) never change by an offer: a change to one arrives as a note to read. Each send is its
  own offer, so the owner accepts exactly what they looked at. Nothing reaches the owner's board
  until they accept; Accept never writes over a card they changed since (the suggestion goes
  beside it), and keeps the board as it was in its history. An answered offer is not sent again.

Because Open now shares, two things follow:

1. **Everyone starts on Advocate** (website and desktop app), and **choosing Open asks first**
   ("Share your boards with everyone?" · Yes, share my boards · Not now). The server refuses Open
   without that yes (`confirm: true`), so no page, voice command or script can skip it.
   The desktop app has no one to share with, so it does not offer Open at all. This keeps
   the owner's 2026-11-21 rule for page links ("a little pop-up to say yes and confirm before
   they do that").
2. **Nobody was moved into sharing.** A saved Open from before (when it meant "nothing is
   published automatically") became Advocate in migration 0065.

## Sorting before Advocate compares (2026-12-24, implementation choice)

Advocate used to compare open boards with every board, conversation name and question of a person.
Now each conversation is judged whole first: its name, summary, board, both sides' messages and its
papers. One thing that a rule finds private leaves all of it out, and so do the kinds of doubt the
rules know: somebody's life rather than a job, another language, nothing recognisable as work, more
than 120,000 characters.

- **Private** is health, faith, family and private life, who someone is, politics, trouble with the
  law, papers and money, home addresses, and identity and account numbers.
- **By fixed rules, on this server** (`privacySort.ts`): no AI model, no network, and the module
  imports nothing.
- **Nothing is kept of it.** It answers yes or no and never which topic. The answer is used once and
  not stored, logged, counted or shown, and the person is not told that something was left out: that
  would itself be a record.
- **It errs towards leaving out,** so some ordinary work is left out too. That costs a suggestion; the
  other mistake would study somebody's private life.
- **It is not a promise.** These are rules and lists of words, and they miss things. Of 163 made-up
  private lines, written before the rules were tried on them, 93 were caught at the first try (25 of
  63, then 37 of 60 and 31 of 40 as the rules grew); of 160 lines of work, 123 went through. The rules
  were then mended for all of them, so the test passing says nothing about lines nobody has thought of.
  Somebody who wants nothing compared at all chooses Lockdown.
- **Limits:** the newest 60 conversations and 40 boards, 1.5 million characters in all. Messages that belong
  to no conversation are no longer compared.

Guarded by `scripts/test-sweep-privacy-sort.ts` and `scripts/test-open-boards.ts`.

**In the code:** `src/lib/buzzy/openBoards.ts` (`MODE_WORDS`, `CONFIRM_OPEN`, `DEFAULT_MODE`,
`setMode`, `positiveChanges`, the open-boards routes), `openBoards.nitro.ts`,
`migrations/0080_buzzy_open_boards.sql`, `public/buzzy/privacy.js` (the words, the question),
`public/buzzy/open-boards.js` (the Inspiration wall's sections). Guarded by
`scripts/test-open-boards.ts`, `scripts/test-privacy-words.mjs` (the page says exactly the
server's words), `scripts/test-open-boards-ui.mjs`, and the real-browser
`scripts/probe-open-boards.mjs`.

**Supersedes:** the descriptions in `public/buzzy/privacy.js` from the roadmap's phase 5 (Open as
the website's default, "Publishing is not switched on yet"; Advocate as "nothing is published").
