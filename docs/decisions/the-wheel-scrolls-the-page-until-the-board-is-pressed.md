# The wheel scrolls the page until the board is pressed

**Date:** 2026-11-28 · **Status:** decided

**Owner's words:** "When I scroll through a board, … when I'm using BeeZilla, and I scroll down,
I want to scroll down past the board, not on the board, unless I click the board itself."

**Decision:** the Idea Board sits in the header of every page with the page under it, so a
scroll (a mouse wheel, a two-finger swipe) over a board nobody has pressed scrolls the page past
it: over the empty board, a card, the conversation card or a long note alike. Pressing the board
(anywhere but the Talk bar, which belongs to every page) gives it the wheel: a scroll then moves
the board and scrolls inside the conversation, as it always did, and the board shows a quiet
yellow edge. Pressing anywhere off the board gives the wheel back to the page; folding the board
away does too, and it always opens without the wheel. A pinch (Ctrl/⌘ + scroll) is not a scroll:
it zooms the board whether it was pressed or not.

**In the code:** `holdWheel` and the capture-phase wheel gate in `public/buzzy/whiteboard.js`, the
`.wb-wheel` edge in `public/buzzy/whiteboard.css`. Guarded by `scripts/test-board-wheel.ts` (in
`test:ci`) and shown in a real browser by `scripts/probe-board-wheel.mjs`
(`npm run test:board-wheel -- <origin>`).

**Supersedes:** the scroll half of "Miro's ways" rule 2 in `docs/BEEZILLA-SCREEN-RULES.md`
(a two-finger scroll pans), which now applies once the board has been pressed.
