# Video books — an idea in, a finished audiobook or video book out

Owner, 2026-12-16 (the whole message: [docs/decisions/a-video-book-from-an-idea.md](../decisions/a-video-book-from-an-idea.md)):
"Your goal. Is to create a skill or recipe within beezilla, which allows anyone to put in an idea
and get out a fully functioning audiobook. Audio, visual, complete."

A **video book** is a narrated video made of pictures that move slowly — a new picture every 6 to
8 seconds, one pan or zoom per picture, never a bounce — with a voice for every character, original
music shaped to each scene's feeling, and captions. An **audiobook** is the same without pictures.

## What a person does

- In Talk: *"Make me a video book on the end of the Roman Republic"*, *"an audiobook of the book of
  Proverbs"*, *"a documentary about honeybees"*, *"do Ezekiel chapter 1 as a narrated video"*. A
  *"video on <a big subject>"* is judged by the model; *"a video of a squirrel running up a tree"*
  stays real footage.
- **The price comes first** (owner, 2026-12-26: "so they get the this costs $2 or we can do it with full video
  for $7"): BeeZilla answers at once, without interviewing, with how long it is and what each way costs at most:
  with pictures, as a full video, sound only; a button for each. Nothing is made before one is picked
  (`bookOffers`, `pickOffer`, [the decision](../decisions/a-book-names-its-price-first.md)). The price is the
  estimate plus a fifth, rounded up to half a dollar, and it is the ceiling. An order that names an amount
  ("… for $5") is priced already and starts.
- The Idea Board opens the storyboard as it is made, card by card while the page is open: the title,
  the **player card**, the **pillars** (who it's for, look, time and place, feel, emotion, writing,
  music, colours, rules), the **questions**, a **sheet** for every recurring character, creature,
  object and place, **Scene 1, Scene 2 …** with a line from every sheet to every scene it is in, and
  each scene's pictures under its card.
- The first scene plays on the player card a few minutes in. **One take** (owner, 2026-12-26: "let it do
  ALL of it 1 take"): once a way is picked the book is made to its end without another word. A maker that turns an
  order away (no credit, busy) costs nothing, so BeeZilla tries again by itself every 10 minutes for half a day
  and then every hour for a week, with no page open (`resumeOnce` looks every minute). One picture the maker won't draw is left out and the one
  before it stays up; only paid tries that give nothing, several in a row, stop the book. A plan a little over the
  price is made whole with a few pictures less (`leaveOut`), and the words and voices always keep their money.
  The card's **Add $N more** raises the ceiling. A deployment can still start on an
  amount of its own before a budget is said (`BZ_VB_STARTER_BUDGET`, off by default).
- Changing it: say it in Talk ("make Ezekiel older", "it's for children", "make it 15 minutes",
  "stop", "keep going"), or change it on the board — rewrite a scene or the pillars card, or put
  your own picture on a sheet card. Only what changed is made again (a character's change remakes
  that character's sheet and the pictures they're in; nothing else is paid for twice).
- Asking about it: *"Is my audiobook finished?"*, *"How far is it?"* is answered from the book's own record, also
  in another conversation.
- What orders one: a book costs money, so it starts by itself only on one plain order (*"Make me an audiobook
  of Ruth 1"*, `ordersABook` in `videoBookWords.ts`). A question or a complaint never orders one. Words in
  between (*"Now make the audiobook"*, *"… of Ruth, but I'm not sure yet"*) are read by the model
  (`clearlyOrders`); without its yes, on an error and in Lockdown, nothing starts. A question never sets a
  limit either (*"Would $50 cover it?"*) and never starts a waiting or stopped book again; a change to a
  stopped book waits for "keep going". (Live, 25 December 2026: *"Is my audiobook finished?"* ordered a second
  book and began to spend.)
- **The finished book is a video in the Library** (owner, 2026-12-26: "why 0 videos in my beezilla history then?",
  "libary only has audio"): one card under Videos that plays in the book's player, however long it is and also when no
  page was open at the end (`fwBuild` in library.html). A book of up to 3 minutes becomes a file there as well: the page
  that is open when it is finished (Talk with its board, the book's own page, or the Library on the next visit) makes the
  MP4 and keeps it (`keep` in videobook.js, `rememberFilm`), once for each version; a sound-only book as one sound file.
  The Library takes 25 MB a file, so a longer one is saved with **Save as MP4**.
- **Open the player** (`/buzzy/video-book?id=…`): watch it full window with captions and chapters;
  **Save as MP4** (1920×1080 H.264 with Opus sound, or AAC where the browser can encode it, made in the browser), **Save the audiobook**
  (M4A, or WAV where the browser can't encode AAC), **Save captions (.vtt)**. `/buzzy/video-book`
  lists every book.

## How it works

| Part | File |
|---|---|
| Which words start one; prices and the format; shots; moves; voices; money; board layout; timeline; captions | `src/lib/buzzy/videoBook.ts` (pure, no I/O) |
| The job: plan → research → sheets → scene by scene (words, voices, pictures, music) → finish; the board writer; the person's changes | `src/lib/buzzy/videoBookJob.ts` |
| Talk: start a book or pass the words to the one under way; what the reply is told | `src/lib/buzzy/videoBookTurn.ts`, wired in `server.ts` before the clip lane and one mode |
| Is a sentence an order, a change, or only a question? (pure words, shared by the turn and the job) | `src/lib/buzzy/videoBookWords.ts` |
| What BeeZilla knows about making one (injected only on book turns) | `src/lib/buzzy/videoBookSkill.ts` |
| Routes: list, status, timeline, captions, stop / keep going / add | `src/lib/buzzy/videoBook.nitro.ts` (`/api/buzzy/video-books…`) |
| The camera (shared by player and MP4) | `public/buzzy/videobook-motion.js` |
| Player, MP4, audiobook, captions | `public/buzzy/videobook.js`, `public/buzzy/video-book.html`, `public/buzzy/vendor/mp4-muxer` (MIT) |
| The player card and live following on the board | `public/buzzy/whiteboard.js` (`fillVideoBook`, `vbWatch`) |
| The record | `buzzy_video_books` (migration 0098): one row per book, the whole record as JSON; files in `buzzy_assets` under `Video books/<title>/` |

**The job** owns a book through a lease (`lease_until`), does one step at a time and saves after
each, so a restart loses at most the step in hand; `resumeBooks` picks running books up again on the
first video-book request after a start, and on every status read. Two books at once per process
(`BZ_VB_CONCURRENCY`). A provider that doesn't answer holds the book for a few minutes; a plan limit
(pictures or music a day) holds it until the limit resets; both resume by themselves.

**Live drawing.** The job writes the storyboard into the person's board (revision-checked, retried
on a conflict) with stable card ids (`vb<8 chars of the book id>-…`); the open page asks the book's
status every 3.5 s and, when the board's revision moved, takes the board in with the same merge as
two computers. Cards the person moved stay put; cards they rewrote become their instruction; cards
they removed are never drawn again.

**Faces** (owner, 2026-12-25: "The key feature is that the audiobook has a video that pans in and out of
people's faces"). The writer says how close each picture is taken (`shot`: face, medium, wide, detail), and
`shotsFromBeats` keeps it on people: never two pictures in a row without a face, and when the words stay on
one person the next picture is the face of the one who hears them, not an empty place. `shotPrompt` asks for a
face a third of the picture high. When BeeZilla's eyes find the face, the move is marked `face`: a push goes
all the way to it and a pull starts on it (up to half the frame's height, never closer than a 2K picture stays
sharp). **One steady zoom per picture** (owner, 2026-12-26: "It should always be a one direction pan out ... The
timing of the length of the pan out should be the same as the length of the scene"): two frames, one inside the
other, all four edges in a straight line, 6 % closer or further every second from the moment the picture appears
until it has faded out. It never rests, never eases, never slides, and the face keeps its place on the screen.

**The same side** (owner, 2026-12-29: "if you're on the left side of them, you always film both of them from the
left side ... if you film person A from the left and person B from the right, it leads to mental confusion that
they are the same people"): two people who face each other keep opposite places for the whole scene, so they look
opposite ways in every picture. `sceneSides` gives the places (kept in `scene.sides`, carried into the next scene),
`shotPrompt` says them to the picture maker, and `pictureFault` has a picture made once more when a face looks the
wrong way, inside the same limits as any other clear mistake.

**The full video** (`movie`; owner, 2026-12-26: "or we can do it with full video for $7"): offered where a maker of
real video is switched on (`clipConfigured`, clip.ts) and the plan has clips. Every picture is made first, as in
any book, and becomes the first frame of a short silent clip (`moveShots`, `clipWords`: one camera move, small
natural movements, mouths closed), as long as its time on the screen (4, 6 or 8 seconds). What was asked for is
written down first, so a restart never pays twice. A picture the maker refuses stays a picture with its zoom; a
maker that is busy or out of credit makes the book wait. The player and the MP4 draw the clips
(`film`, `filmAt` in videobook.js). The price picked is the limit, not the clips-a-day count of single videos.

**Looked over**: every sheet and every picture is checked once by BeeZilla's eyes ($0.001): is it a photograph
when the book is photographs, is anything clearly wrong (a third arm, letters, the enlarged head missing)? One
that is gets made once more and the maker is told why, only from money the book can spare (`spareForAnother`)
and for at most a quarter of the pictures (three in a short book).

**The look**: real photographs unless the person asks for something else; for Scripture a guess never turns it
into paintings (`settledLook`).

**Pictures**: `generateImage` with up to four references (the sheets of who is in the shot and the
previous picture), asked for 16:9 at 2K (`image_config`, retried without it when a gateway refuses),
kept as JPEG (about a tenth of the PNG). The face for the camera comes from BeeZilla's eyes
(`lookAtPicture`, asked for a JSON box), else the camera aims at the upper middle.

**Voices**: the voice lane (`voiceCompletion`, gpt-audio by default) per line, the character's
voice and fixed direction, a take that drops more than an eighth of its words made again, kept as
24 kHz WAV. Voices are cast by `castVoices` from `voiceList()` — a deployment on another speech model
sets `BZ_VB_VOICES` (JSON list of `{ name, gender, tone }`).

**Loudness**: every line is brought to the same level and its peaks held so that the whole stays under −1.5 dB (`levelled` in
`videobook.js`). Read a sound buffer once and keep the result: Brave changes a sound a little every time a page
reads it (`getChannelData`), and an exporter that read it once per block made a film that faded by 15 dB from
its first line to its last.

**Music**: one original instrumental cue per scene (`gatedMusic`, `force_instrumental`), shaped to
the scene's feelings and the book's musical world, never the same as the scene before; about 20 dB
under the voice, a little higher in pauses (the mix lives in `videobook.js`).

**Brand and look first**: the person's brand kit colours and fonts; a website or domain named in
their words is read through the public-address guard and its theme and most-used colours go into the
pillars (`domainIn`, `coloursFromHtml`); their earlier video books' characters, voices, look and music
are offered to the planner so a series stays one.

**Research in two rounds**: a small first round (at most 8 searches on the starter amount, 24 on their
budget) so the first scene comes quickly, plus the shared technique notes (refreshed weekly); then,
once their own budget is there, a deep round before the rest is written — as many categorically
different searches as a fifth of what is left buys, up to `BZ_VB_MAX_SEARCHES` (1,000), four at a time,
read into notes for the later scenes. Without a search provider (no Brave key) it says so and goes on.

**Existing texts**: Scripture comes word for word from the World English Bible (bible-api.com,
public domain), "Yahweh" said as "the LORD" (`divineName`); a passage the model splits wrongly is
split by sentence instead (`passageBeats`). Any other named text is retold originally, and the
book says so. Copyrighted books are never read out.

## Prices (December 2026; change without a code change)

| Setting | Default | What |
|---|---|---|
| `BZ_VB_PRICE_PICTURE` | 0.14 | one picture (Gemini 3 Pro Image at 2K ≈ $0.134) |
| `BZ_VB_PRICE_VOICE_MINUTE` | 0.03 | one minute of voices |
| `BZ_VB_PRICE_MUSIC_MINUTE` | 0.20 | one minute of music (Eleven Music ≈ $0.15/min) |
| `BZ_VB_PRICE_CLIP_SECOND` | 0.05 | one second of moving video (Veo 3.1 Lite with sound) |
| `BZ_VB_PRICE_SEARCH` | 0.005 | one web search |
| `BZ_VB_PRICE_PLANNING_MINUTE` | 0.02 | writing and planning, per finished minute |
| `BZ_VB_STARTER_BUDGET` | 0 | what may be spent before the person picks a price; 0 makes nothing until they do |
| `BZ_VB_MAX_SEARCHES` | 1000 | the deep research round's ceiling (a fifth of the budget left decides, up to this) |

A 10-minute video book is about 92 pictures and costs about $15; the full movie about $45.

## Research behind it (2026-12-16)

151 searches (119 web through Ollama Cloud search, 16 GitHub, 8 npm, 8 Hacker News), digested by
three helpers, plus the owner's own video-book production repositories (their rules, their
anonymized feedback ledger of 223 items, the Bible preset, the character-sheet prompts) and the
lessons repo. What it changed:

- **Character sheets**: one hero, "the same single character in every panel", plain light-grey
  background, feet visible, hands empty, the side of asymmetric details named, a large head section
  (Twistavo, nabn, Made, PromptsRush, December 2026) — the owner's body-plus-enlarged-head rule.
- **Scenes**: name what each attached picture gives ("Image 1 is the reference sheet for …"),
  separate references per character, period garments named, not "ancient" (Black Forest Labs,
  BudgetPixel, AI Tools Guidebook).
- **Motion**: 5–8 s per picture, push toward a face or pull to reveal, at one pace, no
  reversal in one picture, subpixel drawing against jitter (43frames, Mile High Films, FFmpeg Micro).
- **Voices**: rankings move monthly (TTS Arena, Artificial Analysis, December 2026); cast from
  descriptions and listener studies, keep a cast sheet, a pronunciation list; the owner's ear decides.
- **Music**: instrumental-only beds, prompts by feeling and instruments, check licences (Eleven
  Music, Lyria, Mureka, MusicGen's CC BY-NC weights are not usable commercially).
- **Browser MP4**: WebCodecs on Chrome/Edge/Brave/Safari; mp4-muxer (MIT) chosen over Mediabunny
  (MPL-2.0, larger) for size and licence; probe `isConfigSupported` first.
- **Video prices**: Veo 3.1 Lite $0.0255–0.05/s, Kling $0.042/s, Seedance Fast $0.12/s (Nov–Dec
  2026) — why the movie is priced, offered, and not yet the default.

## Testing

- `npx tsx scripts/test-video-book-faces.ts` (in `test:video`): the camera on faces, which pictures are taken,
  looking them over, the look nobody asked to change, and the sound of a film saved in Brave.
- `npx tsx scripts/test-video-book-price.ts` (in `test:video`): the price before anything is made, what a pick, a
  no, a question and a wish do, and the full video against a stand-in maker of clips, a restart included.
- `npx tsx scripts/test-video-book.ts` (in `test:video`): words, prices and formats, money, shots,
  300 camera moves (none bounces, no face cut), voices, timeline and captions, Scripture, the board
  layout, and the whole job against `scripts/standin-video-book-provider.mjs` with an in-memory
  database — 102 checks.
- `node scripts/probe-video-book.mjs <origin>` drives a real browser against a production build with
  the stand-in: Talk → the board fills by itself → the player card plays → "Add $10" → the book
  finishes → the page plays → Save as MP4 (checked: an H.264 + sound MP4 the browser opens, 1920×1080,
  as long as the book), Save the audiobook, Save captions. Start the server with
  `BZ_CHAT_BASE_URL=http://127.0.0.1:<stand-in>/v1 BZ_CHAT_KEY=standin BZ_MUSIC_VIA_GATEWAY=http://127.0.0.1:<stand-in>
  BZ_DEFAULT_PLAN=pro AGENT_RELAY_DEV_MAIL=1` (plus the usual trusted origin, LOCAL-TESTING.md), then
  `BZ_PROBE_CDP=<DevTools URL> BZ_MAIL_LOG=<worktree>/.data/outbound-mail.jsonl node scripts/probe-video-book.mjs http://127.0.0.1:<port>`.

## Not yet (in order of value)

1. **Moving moments** (the `mixed` format): only the biggest moments as real video. The full video (`movie`) is
   there since 2026-12-26; `mixed` is priced and not offered.
2. **Sound effects**: the owner's own productions mark them experimental and owner-ear-gated; none
   are made yet.
3. **Big files**: pictures and voices live in `buzzy_assets` (Postgres) — about 45 MB of pictures and
   30 MB of voice per 10 minutes. Object storage would be better past the pilot. The MP4 is never
   stored on the server: it is made in the browser and saved by the person.
4. **More public-domain sources** than Scripture (Project Gutenberg texts), and a person's own
   document from the Library as the text to read.
5. **A series** (a whole book of many chapters as one project): today each video book is one sitting
   (up to 20 minutes); a later chapter reuses the characters and voices of the person's earlier books.
