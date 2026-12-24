# BeeZilla animates pictures

BeeZilla turns a picture on the Idea Board into a looping GIF, and keeps its frames as an image
sequence. It looks at the picture, works out what its parts are, decides how they should move,
and makes every frame and the GIF itself.

## Why

Owner, 2026-11-30, handing over 25 face expressions and the blank BeeZilla head:

> "Use a subagent that uses your ChatGPT subscription to use Beezilla itself to animate each one
> of these into a GIF. If you can't do it, you have to build the features into Beezilla to get it
> done … This way, we keep testing Beezilla to see if it can understand the different images when
> they're placed on the whiteboard, and can create an image sequence that we can turn into a GIF.
> Because Beezilla should be able to do all of it except for the rendering of the GIF, probably.
> But we should still try to make it so it can do the whole pipeline."

> "They fit in the middle of the face for Beezilla, Bunnyzilla, Code Monkey, and others. They're
> the same thing across all of them, for all of the different bots that can be created."

Before this, BeeZilla could not do it: asked to "Animate each of these expressions into a GIF"
with the pictures on its board, it had no animation step at all, and "make an image sequence"
went to the still-picture maker, which can only draw one new picture.

Owner, 2026-12-01: "we need to have it so that we can build the Zilla icon with all of its
animation in Zilla itself. If we can't do that, it's going." A ChatGPT helper used BeeZilla like a
person to make the icon's seven moods inside the blank head. Six came out right the first time;
the talking face only bobbed, and asked to remake it "so the smiling mouth visibly opens and
closes", BeeZilla had no motion for a mouth and answered "it is a GIF already". So BeeZilla
learnt to make a mouth talk, to remake a GIF it made from the still it came from, and to make
GIFs icon-sized on a see-through background. The second run made all seven in one turn; they
are BeeZilla's face at the top left of every page now (`public/buzzy/brand/zilla-icon/`, whose
README has the words that made them).

## What a person does

1. Put the pictures on the Idea Board (Upload, drop or drag).
2. Say what they want: "Animate each of these into a GIF", "make this one blink" (pointing at
   it), "animate the wink one", "show them inside the blank BeeZilla head", "make it talk",
   "at 128 pixels on a see-through background" (an icon).
3. Each GIF lands on the board beside the picture it came from and in the reply; its frames are
   in the Library as one PNG sheet. "Keep going" does the pictures a turn didn't reach.
4. Not right? Say what should change about that GIF ("remake the talking GIF so the mouth opens
   and closes"): BeeZilla animates the picture it came from again, with the new words, and
   one that was inside the head is shown inside the head again.

## How it works

| Step | Where | What |
|---|---|---|
| Which pictures | `animateTurn.ts` `pickSources` | The rest after "keep going" (only after a request for every picture, and only that request's pictures); pictures named by their own words ("the wink one", "fire eyes" — a word every picture shares names none, and "inside the blank head" names where, not what); every picture on the board ("each of these": the page sends the board's full picture list, `boardPictures`, since the view description has room for 38 cards); ones added in Talk; the one pointed at; the only one; the newest in the conversation. GIFs and frame sheets already on the board are never picked by "each of these". At most 12 a turn (`BZ_ANIMATE_MAX`). |
| Parts | `animate.ts` `analyze` | The picture at 480 px. Its background: see-through, one plain colour, or busy (a photo). Separate solid pieces become numbered parts (reading order); tiny pieces close together (a dotted tear column) are one part; a glow travels with the nearest part. A ring of parts (a spinner) and a matching pair (eyes) are noticed. |
| The holder | `animate.ts` `findScreen` | A picture with a big dark empty screen in it (the blank head) is the holder: kept as it is, not animated with the faces (and remembered, so "keep going" doesn't come back to it). Only pointed at or named on its own is it animated. Asked for ("inside the blank head"), each face is also shown on its screen, placed where the owner's "Start Here" note says (1024 px at 512, 704 on the 2048 px head), glare left on top. |
| The plan | the model that can see (`BZ_ANIMATE_MODEL`, else `BZ_VISION_MODEL`) | It gets the picture with a yellow number beside each part, the parts in words and the person's words, and answers in plain lines: `see …`, `say …`, `role animate|stage`, `skip …`, `frames`, `fps`, `background`, and motions such as `blink 1 2 at 58%-72%`, `bob all 3%`, `spin 1-8 together`, `fall 3 4 times 2 stagger`. The reader is forgiving about form and strict about meaning: unknown verbs and missing parts are dropped, numbers kept in range. |
| Motions | `animate.ts` `poseAt` | blink, pulse, beat, bob, sway, shake, tremble, spin, tilt, wiggle, fall, rise, flicker, glow, fade, pop, bounce, look, zoom, twinkle, talk (plus everyday words for them: wink, heartbeat, drip, sparkle, speak, lip-sync…). Each loops without a jump. `talk` opens a mouth downwards from its top edge a few syllables a loop, not all the same size; with no model, talking words ("make it talk", "the mouth opens and closes") find the mouth themselves (`mouthPart`: the widest part under the eyes). `times <n>` counts after part numbers ("talk 3 times 4": part 3, four times). |
| Remaking one | `animateTurn.ts` `resolveMadeHere` | A GIF or frames sheet BeeZilla made, named or pointed at, stands for the still it came from (`buzzy_animations`), animated again with the new words; one made inside the holder is shown there again (`run.inHolder`). A still and its own GIF named together are one picture. |
| Size and background | `animate.ts` `askedSide`, `wantsClearBackground`, `shrink` | "at 128 pixels", "96px", "64 x 64", "icon size" or "for the app icon" (128) make the GIFs that size (longest side, 32–1024), each pixel the average of what it covers; "see-through background" makes them see-through, in the holder too. The frames sheet stays full size, to work from. |
| Frames | `animate.ts` `renderFrame` | Every frame is the owner's own pixels, moved, turned, squashed, faded or brightened (premultiplied, bilinear). Same plan, same GIF. The server gets a turn between frames. |
| Files | `animate.ts` `encodeGif`, `framesSheet` | A looping GIF with one palette for all frames (gifenc), on black for light glowing art and white for dark art (or see-through when the plan asks); the image sequence as one PNG sheet with see-through kept. Both go to the Library (`anim-<name>.gif`, `frames-<name>.png`), and a row in `buzzy_animations` (0086) remembers which picture each came from. |
| The turn | `server.ts` animation pre-pass | Runs before the picture maker, which never runs on an animating turn; the video maker never takes "animate" either. An animating turn sends nothing to the general picture look (the animator looks at each picture itself), and no turn sends BeeZilla's own GIFs or frame sheets out to be described. The reply is written from what was made (`animationReply`): each line is the looking model's own words for that picture, but which GIFs exist, which picture was kept as the holder and how many wait for "keep going" never come from the chat model (on the real page it once claimed two GIFs when one was made). "Show them inside the head" right after animations shows the same animations in the holder, with the plans kept from before. On the board, one card says how it's going and each GIF appears as it is made, beside its picture and joined to it; the board step `animations` (`whiteboard.js`) puts any that aren't there yet beside their pictures in one undo step. The page gives an animating turn the same long clock as BeeZilla's browser (`talk.html`, flow ids `animate:*`). |

**Why the model doesn't draw the frames.** A picture model redraws a face a little differently
every time, so frames drawn that way flicker and drift away from the owner's art. Here the model
does the understanding — what each part is and how it should move — and code moves the real
pixels. With no model at all (Lockdown, an account that keeps pictures from being sent, a look
that failed or came too late) the motions the person named still happen ("look up and to the
right", spin, bounce — `wordsPlan`), and otherwise the parts give a plan (eyes blink, a ring
spins, anything else breathes), so asking for a GIF always gives a GIF.

## Privacy and cost

- Lockdown, local-only, another provider chosen, or a spent budget: nothing is sent anywhere;
  the shapes alone plan the motion (the reply says so).
- One look per picture, by the fast model that reads pictures. The pictures it animates are not
  also sent to the general picture look that turn.
- Rendering is local: about half a second per picture at 480 px.

## Settings

| Variable | Default | What |
|---|---|---|
| `BZ_ANIMATE_MODEL` | `BZ_VISION_MODEL` (`google/gemini-3.1-flash-lite`) | The model that plans |
| `BZ_ANIMATE_MAX` | 12 | Pictures per turn; the rest wait for "keep going" |
| `BZ_ANIMATE_BUDGET_MS` | 240000 | No new picture starts after this |
| `BZ_ANIMATE_LOOK_MS` | 120000 | One picture's plan may take this long |
| `BZ_ANIMATE_CONCURRENCY` | 3 | Pictures planned at once |

## Limits (not built)

- PNG and JPEG only; a WebP, or a GIF that BeeZilla didn't make, says so (one it made is remade from its still). Over 40 megapixels, or a PNG whose header doesn't add up, is refused before it is decoded.
- Motions move what is drawn; nothing new is drawn (a closed eye can't open into an eye that
  isn't in the picture).
- Changing an animation by talking ("make it spin faster") makes a new one from the words, not
  an edit of the last plan.
- A GIF's see-through is one bit (on or off per pixel), so a see-through GIF suits the dark
  background it was made for.
- See-through removes a plain background only for a bounded, low-texture drawing. If the drawing
  reaches an edge (such as a white shirt outlined down to the bottom), or a plain border surrounds
  textured content, BeeZilla keeps the background and says it couldn't safely make it see-through
  (BZ071). This is a conservative colour check, not semantic segmentation: an unmarked foreground
  that merges seamlessly into the backdrop cannot be identified from colour alone. A detail of
  the background's colour inside the drawing (white eyes) stays, but stays still if the part around
  it moves.
- Two GIFs made from the same still in two different heads, remade together, come back as one
  (in the first one's head).

## Tests

- `npx tsx scripts/test-animate.ts` (in `test:ci`): reading pictures, parts (eyes, a spinner, a
  dotted tear column, a plain background, a photo), the plan reader, seamless loops, blink
  timing, deterministic GIFs, the GIF's loop and frame times, the frames sheet, the holder and
  the owner's placement, the words, picking pictures, a whole run on PGlite (holder kept, files
  and rows kept, "keep going"), Lockdown. `BZ_TEST_HEAD=<blank head PNG>` also measures the real
  head; `BZ_TEST_EXPRESSIONS=<folder>` animates every picture in it.
- `node scripts/test-bee-face.mjs` (in `test:ci`): BeeZilla's icon GIFs move, loop, and keep black on both
  sides of the eyes (2026-12-02: the eyes were moved closer with `scripts/zilla-face-eyes.py`, then
  BeeZilla remade the four faces with eyes; `public/buzzy/brand/zilla-icon/README.md`).
- Driving the real page like a person: `scripts/drive-beezilla.mjs` (start, upload, point, say,
  board, shot) against a local build (`docs/beezilla/LOCAL-TESTING.md`). A local model is slow:
  run the server with `BZ_ANIMATE_BUDGET_MS=600000 BZ_ANIMATE_LOOK_MS=300000`.
