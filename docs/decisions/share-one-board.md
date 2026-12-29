# The mode is one setting; each board has a Share button

**Date:** 2026-12-23 · **Status:** decided (point 2 is newer:
[a company is who you share with](a-company-is-who-you-share-with.md), 2026-12-25)

**Why:** the mode is about the whole account, so a switch for it on every board was in the wrong place.
What a board needs is a way to share that one board: with the business, with everyone, or by link, and
in Advocate as well as in Open.

**Decisions:**

1. **The mode leaves the board.** It stays on the Talk bar and on Privacy and approvals. While the
   board is open the button is out of sight; the board's Share window says the mode and links to it.
2. **Share, on the board, has three ways:** With my business, With the world, By link. Each says how it
   stands now. Each asks first; stopping works at once.
3. **The world sees one board, not whose it is.** Such a board has an address of its own and no name on
   it, also on copies people make. The people in the business see it under its owner's name, on the
   Inspiration page under [From your team](inspiration-in-three-panels.md).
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
