# A line out of a card is a chat; Animate is before and after

**Date:** 2026-12-07 · **Status:** decided

**Owner's words:** "The default interaction with Bzilla is that I must draw these different lines.
And it turns it into a next step in a skill. But I think that the default should be chat. Select,
rectangle, ellipse, and lasso are the default now. And I think just under that, let's have it just
under that as chat. Well, I guess move, zoom, fit, everything should also be above that. Yeah, and
then chat as one of the things that you can put down. And chat is like something where, you can
just ask about a particular thing. That's the whole point, is you draw a line from something and it
pops out, and rather than skill being the default, it should be chat as the default. So you can ask
about this particular thing. Maybe that should be the N thing. Rather than starting with N, just
have it with C. And then we'll have chat, or the note, or text, or heading. Anybody can write this
way. I think that's the best way to go. Think of /space and similar products and how they do it.
And think of Miro and similar products and how they do it. We want to stay to the main line of how
things are done where possible, while still adding our unique flair. I forgot if it's holding Shift
or Alt that's supposed to scroll sideways. Put that in. I don't know what the default around the
world is. But there's a lot of defaults like that still missing. Whatever defaults are missing from
products like Miro, bring those in here. So anybody can understand it, use it easily. When it comes
to animating a picture, in Beezilla, it should not just bring up the draw tablet, it should say
before and after. So you have 2, and then you can add a step midway through. It should look like
this. And it should allow you to also upload one rather than just draw it out. And when it comes to
the input, if you just draw it out, the first one should become the input for the second one as far
as the image is concerned. So you get consistent animation throughout. So you can draw a series of
animated frames."

**Decisions:**

1. **The rail:** Select (V), Move the board (H), then **Chat and writing (C)**: Chat (C), Note (N),
   Text (T), Heading (Shift+T); then Agent, Draw, Video, Attach as before. C is also Slashspace's
   key for a chat node and Miro's for a comment, so it is the main line either way.
2. **A line let go on empty board makes a chat**, joined to the card it came from, its box ready
   (it made a "New step" before). While nothing is asked in it, it offers "a step" or "a note"
   instead; Esc with nothing typed takes it away. A chat is also made with C and a click, ⌘-click
   (Ctrl-click) on empty board, a double-click on a card's dot, or "Ask about this" in the
   card's menu. This is how Slashspace (the "/space" the owner named) works: "Drag from the
   handle on a node's right edge and release on empty canvas. You get a new chat node wired to the
   node you started from" (slashspace.ai/docs/canvas/creating-nodes).
3. **A chat reads only what is joined to it** (and what feeds that, an area's contents, another
   chat's exchanges), never the rest of the board or the conversation card — Slashspace's and
   Poppy's rule. It is a conversation of its own (in History), answered in the card; what it makes
   lands beside it, joined to it.
4. **Shift + scroll moves the board sideways** (FigJam's help: "Scroll + Shift to pan left and
   right"; Figma, tldraw and every browser page agree). The rest of Miro's defaults that were
   missing came in too: copy, cut and paste (pictures and words from elsewhere as well), Alt/Option
   + drag and Alt/Option + arrow copy, Ctrl/⌘ + click adds to the selection, Ctrl/⌘ + G groups in an
   area (Shift: takes it away), ] / [ and Page Up / Page Down for front and back, Enter edits, Tab
   goes card to card, the arrow keys move the board when nothing is selected, Shift + 1 / 2 / 0,
   a right-click menu (gone since 2026-12-25: [the right button only moves the board](the-right-button-only-moves-the-board.md)), a right-button drag that moves the board, Undo and Redo buttons, Shift +
   drag keeps a move straight, and a tool's letter pressed again puts the tool down.
5. **Animate is a card of frames: Before and After**, and a + between two frames adds a step. Each
   frame is drawn (a pad that shows the frame before faintly underneath, an animator's onion skin,
   with "Start from the frame before"), uploaded, or a picture from the board dropped on it. A drawn
   frame is made into a finished picture from its drawing, the frame before it and the first frame
   ("the first one should become the input for the second one"); "Finished pictures" off keeps the
   drawings as they are. Make the animation puts the frames together into a looping GIF in the
   browser (Slow / Normal / Fast, Smooth, Back and forth) beside the card and in the Library.
   BeeZilla moving a single picture itself (the earlier Animate) stays one press away on the card.

**In the code:** `public/buzzy/whiteboard.js` (`GROUPS`, `popAsk`, `askContext`, `askSend`,
`fillAsk`; `addFrames`, `fillFrames`, `openFramePad`, `makeFrame`, `buildGif`; the defaults block
before `onKeyDown`), `public/buzzy/whiteboard.css`, `src/lib/buzzy/whiteboards.ts`
(`checkBoardJson`: the `chat` and `frames` fields), `public/buzzy/vendor/gifenc` (MIT). Guarded by
`scripts/test-board-chat.ts` (in `test:ci`), and shown in a real browser by
`scripts/probe-board-chat-frames.mjs`.

**Supersedes:** "Let go of a line on empty board and a new step appears there, already connected"
(Connect and share, 2026-11-20); the step is now one press away on the chat that appears.
