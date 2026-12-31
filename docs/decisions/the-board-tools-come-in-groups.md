# The board tools come in groups

**Date:** 2026-12-05 · **Status:** decided

**Owner's words:** "when you click on a tool like that, it should do similar as Photoshop and
give you multiple options of that tool. And one of them should be the area select tool. And the
area select tool should allow you to set an area and do something in that area. For example,
create an image." Also: "they should also be able to select an ellipse area. Lots of different
options for them." And: "the hand tool should allow people to move around the board. Note tool
should be everything to do with text writing. The A button should be for everything related to
agents, so we should probably have an agent icon for that." And: "We should also have a video
icon for all things video. Skill and persona gotta be under the agent as kind of subcategory."
And: "The browser skills again and end result should all be under the agent side of things."

**Decision:** the rail on the left of the Idea Board holds seven group buttons, not twelve
single ones. Pressing a group takes up the tool last used in it and opens a panel of all its
options beside the rail, as Photoshop's tool flyout does.

**Why groups:** twelve buttons in one column was too tall for the owner's main zoom. The pencil
was below the edge of the window. Seven buttons fit, and each group says what it is for. On a
window still too short for one column, the rail goes into two columns, so the last button is
never below the edge.

**The groups, and their keys:**

1. **Select (V):** Select (V), Rectangle area (M), Ellipse area (O; Shift makes a circle), Lasso
   area (L).
2. **Move the board (H):** Hand (H; drags the board even over cards, and Space does too), Zoom
   (Z; click zooms in, Alt/Option + click zooms out), Fit everything (Alt/Option + 1, done at once).
3. **Text (N):** Note (N, the sticky note), Text (T, words with no card around them), Heading
   (Shift + T, a big title).
4. **Agent (A, the agent face):** Core identity (A), Who it serves (P), Skill (K), Browser skill
   (B, the globe), API skill (no key), End result (E). The old "More nodes" button and its M key
   are gone; "API use" and "Browser use" are now "API skill" and "Browser skill" here.
5. **Draw (D):** pen, marker, eraser, line, arrow, rectangle, ellipse, words on the drawing. The one
   picked is in hand when drawing starts.
6. **Video (F):** Make a video, Animate a picture, Add a video file (all done at once).
7. **Attach a file (U):** opens the attach card as before.

**The rules:**

- The panel is a menu (`role="menu"`). It closes when an option is chosen, when its group
  button is pressed again, with Esc, with its X (an icon-only hexagon, 40px), or when the tool it
  gave is used on the board. A click elsewhere does **not** close it: nothing closes on an
  outside click ([decision](nothing-closes-on-outside-click.md)). It holds nothing typed, so
  nothing is lost either way.
- Each tool's own letter takes it up without opening the panel, the way Photoshop does. F opens
  the Video panel and U opens Attach.
- A small corner mark on a group button says it has more tools.
- An area (rectangle, ellipse or lasso) shows marching ants and a bar: Make a picture here,
  Merge the pictures (when it holds two or more), Select the cards inside, Draw here, Write here, Make an area, and an X. Esc or
  the X takes the mark away; an outside click does not.

**Same change:** merging pictures into one 4K picture ("make that into one bigger image"); the
wheel pans 60% as far per notch and zooms about 15% per notch, not 28% ("the board is too
sensitive"); the notification pop-up is asked only after a person's first action; "Show them"
centres the cards in the visible part of the board.

**In the code:** the rail, its panels and the area tools in `public/buzzy/whiteboard.js` and
`public/buzzy/whiteboard.css` (`.wb-fly`, `.wb-areabar`); the merge rule in
`src/lib/buzzy/boardPilot.ts`. Keys and wording in `docs/BEEZILLA-SCREEN-RULES.md`
("Miro's ways", rule 5); the node names in `docs/beezilla/MORE-NODES.md`.

**Supersedes:** the single-letter tool list in "Miro's ways" rule 5 and the "More nodes" menu.
