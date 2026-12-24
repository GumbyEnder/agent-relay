# See how it works: the box, pictures, card colours, Show in folder

The owner's words and the decisions: `docs/decisions/see-how-it-works.md` (2026-12-08).

1. [The "How it works" box](#1-the-how-it-works-box)
2. [Pictures on the board](#2-pictures-on-the-board)
3. [A card's own colour](#3-a-cards-own-colour)
4. [Show in folder (the app on a computer)](#4-show-in-folder-the-app-on-a-computer)
5. [Testing](#5-testing)

## 1. The "How it works" box

Every command draws what the turn really did, live, in one small box outside the bounding box
(`docs/decisions/the-bounding-box.md`), joined to the Chat card by a yellow line.

- **Server.** `src/lib/buzzy/boardTrace.ts` keeps a tracer in an AsyncLocalStorage for the length of
  one turn (`withBoardTrace`, started in `chat.nitro.ts` `runTurn`). Code inside the turn calls
  `traceStep` / `traceMark` (a step), `traceToolAfter` (a tool that already ran) and `traceOutput`
  (the reply going back). Every model call reports itself where it is made — `llm.ts`
  (streamed and buffered, each retry its own call), `voice.ts`, `art.ts`, `vision.ts` — with
  `traceModel`, so no call is missed and none is invented. The board's own live steps (`onFlow`:
  agent.md, the board, a maker, a browser job and each thing it does, a file made) and every tool
  the model calls (`onTool`) become steps too (`traceFlow`, `traceTool`). Outside a turn nothing is
  traced. Caps: 60 steps and 40 model calls a turn.
- **What a step says.** The steps in `chatLoop` (server.ts) are only real ones: Read the chat so
  far, Pull out what's decided (a model call), Load memory (with the browser's time zone when it
  sent one), Decide: just go / ask first (the ask-or-go numbers), Look it up on the web (each search
  and page read under it), Load agent.md, Read your board, Pick the model (policy reason), Write
  the reply (tools offered, lane), Check the reply, Save the chat, then Sent to chat. Nothing looks
  a person up by internet address.
- **The wire.** The chat stream's `trace` events (both lanes): `{ turn, id, kind: chat|step|tool|
  model|output, label, detail, after, under, into, state, at, ms, model, served, provider, where:
  cloud|local, purpose, tokensIn, tokensOut }`. `providerOf(url)` names the provider from the host
  only (never the key); localhost and private networks are "this computer".
- **Page.** `talk.html` passes `trace` to `voice-stage.js` `window.__bzTrace`, then the board's
  `trace()` (`whiteboard.js` `handleTrace`): one card, id `howitworks`, kind `trace`,
  outside the bounding box at the top left (`howSpot`, side `HOW_SIDE`), with a line that says "This is
  the output" and plugs into the Chat card's side (`.wb-plug`). Where the line leaves the screen,
  `.wb-how-tag` says "How it works" and goes there, and "Back to chat" from there.
  `public/buzzy/board-trace.js` keeps the data (the card's `trace` field: last 12 commands, ≤46 kB,
  short keys) and draws the SVG: models along the top, a blue striped line per model and step
  (`.wb-tr-inf`, fast while running), steps in rows with their tools under them, pointing shows the
  words (`.wb-trace-tip`). `whiteboards.ts` `checkTrace` keeps only those keys.
- **Zoom.** The board goes to 800% (`ZMAX`). `.wb-world` is a layer of its own only while the
  view moves (`wb-viewing`, applyView): a layer kept for good was drawn once and blurred zoomed in.

## 2. Pictures on the board

- **Image (I)** on the rail: a frame follows the pointer (`.wb-imgghost`); a click lays an empty
  picture card down (kind `image`, no url): Upload (`uploadBlob`), Make it from words, Draw it
  (its own pad, `openPicPad`).
- **Edit** sits in a picture's top-right corner (`.wb-imgedit`), lit while the pointer is on the
  picture (the site's hexagon colours are overridden through `--bz-outline-*`). The form: words, the
  model (`GET /api/buzzy/art?models=1`), the shape. While the picture maker works the card shows a
  line running round its edge (`.wb-busyline`, an SVG rect with `pathLength=100`). Undo brings back
  the old picture.
- **Server.** `art.ts`: `imageModels()` (BZ_IMAGE_MODELS JSON `[{model,label,note}]`, else the one
  BZ_IMAGE_MODEL), `pickImageModel` (only a listed model is ever sent), `ASPECTS`; for the Image tool
  (`exactShape`) the shape goes as words and as `image_config.aspect_ratio` (sent again without it on a
  400/422), and `fitAspect` trims a picture that came back in another shape from its centre (PNG/JPEG).
  A video book still asks only with `image_config` (16:9, 2K) and crops its pictures itself. `art.nitro.ts` action
  `change` (`url` or `imageId`, `instruction`, `model`, `aspect`; "keep" keeps the picture's own
  shape). Lockdown refuses it like every other picture-maker call.

## 3. A card's own colour

Right-click → Colour: ten colours and Default, on every kind of card (`c.color`, `#rrggbb`,
checked by `whiteboards.ts`). `.wb-tinted` tints the card and its edge (`board-trace.css`).

## 4. Show in folder (the app on a computer)

- `src/lib/buzzy/localFolder.ts`: the folder is `BZ_FILES_DIR`, else `Documents/BeeZilla`. It is
  the Memory tree (`buildBrain`) as files: memories, agents' agent.md, skills and recipes as short
  text, a chat as its conversation (who said what, when), a file as itself. `mirror` writes what is
  missing or changed (never deletes); `mirrorSoon` runs it after each turn. Names are made safe for
  macOS and Windows; nothing is written or shown outside the folder.
- `POST /api/buzzy/folder { thing }` (`localFolder.nitro.ts`): a Memory item id, a board card's file
  address, a session id, or `root`. Only with `BZ_RUNTIME=local`; the website answers `local: false`
  and refuses, so the page never offers it. Reveal: `open -R` (macOS), `explorer /select,` (Windows),
  the folder (Linux). `BZ_REVEAL_LOG=<file>` writes the request there instead: tests never open a
  window.
- Offered on the board's right-click (pictures, files, the Chat card, a chat card), Memory (each
  thing, and "Show the BeeZilla folder") and History (each chat).

## 5. Testing

- `npx tsx scripts/test-see-how-it-works.ts` (in `test:ci`): the tracer, llm.ts against a stand-in
  on this computer, the box's data, the board's saved fields, shapes and models, the folder.
- `scripts/probe-see-how-it-works.mjs` against a production build with `scripts/stand-in-model.mjs`
  (it now also answers picture calls: always a 200×200 square, so the trimming shows; `GET /images`
  says what was asked). Once as the website and once with `BZ_PROBE_LOCAL=1` and a server started
  with `BZ_RUNTIME=local BZ_FILES_DIR=… BZ_REVEAL_LOG=…`. `BZ_PROBE_FILES=1` serves the page files
  from the checkout. Probe recipe: `docs/beezilla/LOCAL-TESTING.md`.
