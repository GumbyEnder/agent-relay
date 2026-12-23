# The bounding box: where a board opens, and "How it works" outside it

**Date:** 2026-12-23 · **Status:** decided · Supersedes the place of the box in point 1 of
[See how it works](see-how-it-works.md) ("beside the Chat card"); everything else there stands.

**Owner's words:** "Another separate but related task is that how it works thing, which is really
cool, by the way. That should go in the top Right. So basically, let's say that the canvas is infinite
in all directions, and you start right in the middle. And that middle is called the bounding box.
Let's just use that term from now on. And I need you to commit it to the repository as the term we
use. That is the bounding box, okay? And on the left of the bounding box, from outside the bounding
box, you see a little yellow thing come in and plug into your chat. By default, the how it works
should be outside of the bounding box. So you start with chat in focus, but you see enough of the
yellow line to know that you should be going top left to see how it works."

**Decisions:**

1. **The bounding box is the middle of the endless canvas**: the part of the Idea Board on screen
   when a board opens, with the Chat card in focus in it. "Bounding box" is the word for it in code,
   docs and conversation (`docs/beezilla/GLOSSARY.md`). The canvas goes on in every direction from it.
2. **"How it works" waits outside the bounding box, at the top left.** The owner said "top Right" once
   and then "on the left of the bounding box" and "going top left"; left is what is built. The side is
   one word in one place, `HOW_SIDE` in `public/buzzy/whiteboard.js`.
3. **Only its yellow line comes in, and plugs into the Chat card's side.** A strip beside the Chat card
   is always kept free for it (`LINE_ROOM`), on a phone too. Where the line leaves the screen, a small
   button says "How it works" and goes there; from the box, the same button says "Back to chat". That
   is how someone on a keyboard, a screen reader or a phone gets there and back.
4. **A board opens on the bounding box** the first time it is seen on a screen, and whenever it was
   left somewhere the Chat card is out of sight. Left with the chat in sight, it opens as it was left.
5. **What the person places stays placed.** The box remembers where BeeZilla put it (`autoX`,
   `autoY`). Anywhere else, the person moved it, and nothing moves it again. Boxes from before
   2026-12-23 carry no such mark, so they go to the new place once.
6. **Reading "How it works" is left in peace.** While it is on screen and the Chat card is not, new
   steps and replies do not pull the view back or bring the Chat card over.

**Checks:** `scripts/test-bounding-box.mjs` (where everything goes, no browser needed) and
`scripts/probe-bounding-box.mjs` (the real board in a browser: 1440, 1280, 390 and 320 wide).
