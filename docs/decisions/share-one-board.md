# The mode is one setting; each board has a Share button

**Date:** 2026-12-23 · **Status:** decided

**Owner's words:** "we should probably change the board, because right now we have that button on the
board itself. That should probably be a fundamental setting, not on each board. We should allow people
to share individual boards instead of having advocate locked down and open on the board. Um, that
should be share with my share with my business, share with the world, share via link, those should all
be open."

**Decisions:**

1. **The mode leaves the board.** It stays on the Talk bar and on Privacy and approvals. While the
   board is open the button is out of sight; the board's Share window says the mode and links to it.
2. **Share, on the board, has three ways:** With my business, With the world, By link. Each says how it
   stands now. Each asks first; stopping works at once.
3. **The world sees one board, not whose it is.** Such a board has an address of its own and no name on
   it, also on copies people make. The people in the business see it under its owner's name.
4. **What shows is what a board in Open shows** (`openBoards.ts` `openStateOf`): never the conversation,
   never "Who it serves".
5. **By link works in Advocate too.** Until now only Open could share a page. It still asks every time.
6. **Lockdown stops all three at once** and refuses the world and links. **Leaving Open** stops the
   world and links made before: "Leave Open any time and sharing stops at once" is what Open promises.

**In the code:** `src/lib/buzzy/boardSharing.ts` keeps the switches, `openBoards.ts` ("who sees which
board") decides who sees what, `public/buzzy/board-share.js` is the window. Guards:
`scripts/test-sweep-board-sharing.ts`, `scripts/test-sweep-board-share-ui.mjs`,
`scripts/test-page-share.ts`, `scripts/probe-board-share.mjs` (browser).

**Supersedes:** "only Open shares a page" (2026-11-28, `pageShare.ts`).
