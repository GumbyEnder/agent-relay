# A video you ask for is a video of the thing

**Date:** 2026-12-08 · **Status:** decided

**Owner's words** (2026-12-08, the whole message, as said):

> When it comes to Beezilla, I have a problem, which is that whenever I ask for a video, it makes
> like a full infographic, and I didn't give it that skill, like to make an infographic. Like I
> didn't specify that I wanted an infographic. I said make a video of a squirrel running up a
> tree, and it just made an infographic explaining squirrels running up trees. It also had speak
> clearly, something like that, instead of the way it should. If you want to look at the videos
> in the storage, if you can, that would be ideal, and you can kind of take a look. If not, you
> can log into my Beezilla account and just do it that way. And just take a look at the videos
> that are recent. I'll leave one open for you and get an idea. You can get an idea of all the
> things terribly wrong with it, which there are tons, so it's pretty easy. Thing is, it seems to
> only show you an image. Oh, we don't even have under inspiration a way to view videos. We
> should have that for sure. Should be able to double click or just click on play to play a
> video. You can expand it and play it. We should be able to filter for it as well. So all that
> video stuff isn't proper yet. We also need to be able to like specify an image card and attach
> it to a video card. Like when I say make a video, it should make a new card, right? And then
> it should have a separate card with instructions. Rather than making me talk to Beezilla right
> there, it should have a chat. The chat should have a line be plugged into the video creation.
> So you can just type in the chat and then it will create the video. You can also talk to the
> chat. You should be able to voice dictate to the chat. But you should be able to create a
> second image, like put down an image and draw a line, and then boom, it can create a video
> based on that image. That would also be very helpful, you know, both of those.

**Why it happened:** BeeZilla's only video maker was the Breadcrumbs kit, whose five recipes are
all explainers (chalkboard, paper-cut tips, chart race, picture reel, narrated explainer), and
`videoAsk` (intent.ts) sent every plain "make a video …" to the narrated explainer: a written
script, read aloud, with captions. A squirrel running up a tree became a lesson about squirrels.

**Decision:**

1. **A plain video request is real footage of what was described.** "Make a video of a squirrel
   running up a tree" asks a text-to-video model for a few seconds of a squirrel running up a
   tree, with natural sound and no on-screen text, captions or voice-over (`clip.ts`).
2. **An explainer only when one is asked for**: "explain", "how to", "about how …", "tutorial",
   "narrated", "infographic", "chalkboard", "paper-cut", "chart race", "picture reel". The kit
   is unchanged and still makes those.
3. **A picture can start a video**: one attached, pointed at or held on the board ("turn this
   picture into a video"), or sent from the Idea Board, is the video's first frame.
4. **When real video isn't switched on, BeeZilla says so in one sentence.** It never makes an
   explainer instead.
5. **Videos play where they are found.** Inspiration shows a video as a video: its first frame as
   the cover, a play button that plays it in the card, a double-click (or the corner button)
   that opens it big and playing, and a Videos filter. A kit video's picture and post text are
   part of that one video, not cards of their own. Stored videos are sent in byte ranges, so
   Safari plays them and every browser can jump ahead.

**On the Idea Board** (the second half of the owner's message):

6. **Video → Make a video puts a video card on the board with a chat joined to it.** What is typed —
   or said, with the chat's Speak button — in that chat is what the video shows; Make video (or
   Enter) makes it, and it plays in the video card. Each new message makes it again: "make it at
   night" builds on what it showed, anything else is a new video.
7. **A picture joined to a video card is its first frame.** Drawing the line from the picture to the
   video card starts the video at once ("then boom"); a picture joined to its chat counts too.
8. **Any chat joined to a video card, either way, is that video's chat.** A line pulled out of a
   video card makes one; its box asks "What should the video show?" and its button says Make video.
9. **A video asked for in Talk lands the same way:** a video card named after what it shows, with
   the words that asked for it on a chat joined to it (no "Video maker" step card). Typing in that
   chat changes it.
10. **The card keeps the job**, so a video still being made when the page reloads is finished on its
    card all the same; the server keeps it in the Library either way.
11. **Speak works in Brave.** Brave has the browser's speech recognition but not the service behind
    it (it answers "network" and hears nothing); there the words are recorded and written out by
    BeeZilla instead (`/api/buzzy/transcribe`).

**The provider (a technical choice, not the owner's):** any OpenRouter-style video API; by default
OpenRouter's `google/veo-3.1-lite`, 8 seconds at 720p with sound, about $0.40 a video (Dec 2026
prices). One flat daily cap covers every video, footage or explainer (`videoDailyLimit`, room
6615). The chat provider BeeZilla uses (Nous) has no video models, so real video needs its own
key: `BZ_CLIP_KEY` (or an OpenRouter chat key, which is borrowed automatically).

**Outside review:** DeepSeek V4.1 Flash (another company's model) reviewed the first version and
found 13 real problems, all fixed: a picture the pointer merely rested on could become the first
frame of an unrelated video; "A video of the crash went viral." started a paid video; requests with
no scene ("a video for my mom's birthday") were sent as one; ordinary nouns ("my photo booth") read
as "start from a picture"; one busy answer from the provider stopped the wait; a made-but-unfetched
video was called uncharged and didn't count; redirects could read back an internal address; a
multi-part host name could receive the key; the file was only kept while a page was open; the daily
cap could be raced; songs saved as .mp4 showed as videos; and two wordings were wrong.

**Outside review of the board half:** DeepSeek V4.1 Flash found 16 more problems, all fixed: a late
"done" from Talk's own check for an earlier take could overwrite a newer take; a start's answer
arriving after Undo could land on the wrong take; a take cut off before it got its job stayed
"making" for ever; a Talk video made from a picture lost the picture on the board and showed made-up
words as the person's; every video card (an uploaded file too) became a video maker; "At night, a
fox …" read as a change and "slow it down" didn't; a late-seen step left its chat saying "making";
a card taken away came back; a failed take showed the take before as if it were the new one; Stop
while the microphone was being asked for could leave it recording, as could a redraw or taking the
chat away; the follower gave up after 40 seconds offline; a finished take rewrote another take's
answer; a refused video left no card; a recorder that failed kept the microphone open.

**In the code:** `src/lib/buzzy/clip.ts` (the client, prompt and request body),
`src/lib/buzzy/intent.ts` (`videoAsk`, `clipSceneFrom`), the video pre-pass and `generate_video`
in `src/lib/buzzy/server.ts`, `POST`/`GET /api/buzzy/video` and the byte ranges in
`src/lib/buzzy/chat.nitro.ts` (`mediaRange` in `assetPolicy.ts`), `public/buzzy/inspiration.js`
and the Videos filter in `public/buzzy/browse.js`. Guarded by `scripts/test-real-video.ts` (in
`npm run test:video`) and the browser check `scripts/probe-real-video.mjs` with the stand-in
video maker `scripts/standin-clip-provider.mjs`. The board: `public/buzzy/whiteboard.js` ("A video
made on the board", `flow` for Talk's videos, `dictateInto`), `whiteboard.css` (`.wb-vscreen`);
browser check `scripts/probe-video-on-the-board.mjs` (49 checks; run the server with
`BZ_VIDEO_DAILY_LIMIT=30`, it makes about a dozen videos).

**Supersedes:** the default in `videoAsk` ("make a video about X" with no recipe named → the
narrated explainer), written when the kit was the only video maker.
