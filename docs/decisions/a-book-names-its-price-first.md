# A book names its price first, and its camera never stops

**Date:** 2026-12-26 · **Status:** decided

**Owner's words** (after watching the first audiobook with pictures): "when it pans out, sometimes it hits the
edge of the screen and then goes sideways instead of continuing to pan out, getting a really weird feel. And
often it stops before that scene is over, and then it just waits there for the next scene, rather than naturally
transitioning from scene to scene, so that it feels like it's always moving. Sometimes it first pans out and then
it continues in a different direction. It should always be a one direction pan out. It shouldn't go super fast and
then slow down and stop and then wait 3 seconds before the next scene. The timing of the length of the pan out
should be the same as the length of the scene in order to prevent that issue. It should feel natural. Remember,
it's got to be properly priced before it's committed to." And a moment later: "priced on user end so they get the
this costs $2 or we can do it with full video for $7".

**Decision:**

1. **The price comes first.** An order without an amount is answered with every way to make the book and the most
   each can cost, a button for each. Nothing paid for starts before one is picked. The price is the estimate with
   a fifth on top (a picture that has to be made again), rounded up to half a dollar; it is the hard ceiling of the
   book. An order that names an amount ("… for $5") is priced already and starts. A question or a wish while the
   price is open spends nothing; a new length gives new prices; "no" ends it.
2. **One steady zoom per picture.** In or out, never sideways. It starts with the picture and ends when the next one
   has faded in, at the same pace all the way, with no easing and no rest. The face keeps its place on the screen
   while the picture opens around it.

3. **The full video is real.** Each picture becomes the first frame of a short piece of real video, so faces and
   clothes stay those of the character sheets. It is offered only where it can be made.

**In the code:** `bookOffers`, `quotedPrice`, `pickOffer` (`src/lib/buzzy/videoBook.ts`), `noteOnOffer`
(`videoBookJob.ts`), `offerReply` (`videoBookTurn.ts`); the camera in `public/buzzy/videobook-motion.js`.
Guarded by `scripts/test-video-book-price.ts`, `scripts/test-video-book-faces.ts`, `scripts/test-video-book.ts`.

**Supersedes:** point 4 of [a video book from an idea](a-video-book-from-an-idea.md) (a $3 start before a budget is
said) and "the book starts at once" of its point 3; a deployment can still set `BZ_VB_STARTER_BUDGET`. Also the
rest at the end of a move and the easing, which came from the owner's older production guide.
