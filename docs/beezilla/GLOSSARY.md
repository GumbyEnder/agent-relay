# BeeZilla glossary

One meaning per word, in code, docs, UI and agent prompts. When a word below has an "avoid"
list, don't use those words for it. Add a term here in the same pull request that introduces it.

## The two products

| Term | Means | Avoid |
|---|---|---|
| **Dev Boards** | The agent-first kanban console (app.devboards.ai). The code and API still say "project" for a board | "Agent Relay" in UI copy (it is the repo's name) |
| **BeeZilla** | The consumer app under `/buzzy` (beezilla.net) | "Buzzy" in UI copy (it is the code's name) |
| **surface** | Which product a process serves: `all`, `buzzy` or `console` (`BZ_SURFACE`) | |

## Dev Boards

| Term | Means | Avoid |
|---|---|---|
| **board** | A Dev Boards kanban (`board_…`, `ar_projects`) | "project" in UI copy |
| **mission** | A card on a board that an agent claims and delivers (`msn_…`): objective, context, constraints, acceptance, artifacts | "task", "ticket" for this |
| **column** | Where a mission is: inbox, ready, running, needs_human, review, done, blocked | "status", "lane" |
| **lane** | A board's enforced workflow rules for moves between columns | "column" |
| **call** | One sharp question an agent escalates to a person; a mission waits in needs_human until it is answered | "chat", "thread" |
| **harness** | The tool an agent runs in (`claude_code`, `codex`, `hermes`, `cursor`…) | "model" (a harness runs a model) |
| **verbs** | The five things an agent does: poll, claim, heartbeat, escalate, deliver | |
| **`ark_` key** | An agent's API key, bound to a board | "token" |

## BeeZilla

| Term | Means | Avoid |
|---|---|---|
| **Talk** | The header of every `/buzzy` page: the face, Talk to BeeZilla, the search bar, the places row | "chat bar", "chat page" |
| **dictation** | Talk to BeeZilla: your words collect in the box and you send them (`docs/beezilla/LIVE-VOICE.md`) | "voice mode" |
| **Live voice** | The spoken conversation the wave button starts: the microphone stays open while BeeZilla talks, a pause sends, and you can talk over it. **Live** on the button | "full duplex" in UI copy, "voice mode" |
| **on the beat** | BeeZilla counting out loud in exact time, box breathing above all (`docs/beezilla/ON-THE-BEAT.md`) | "metronome", "timer mode" |
| **Idea Board** | Where BeeZilla's work is drawn as it happens; anything can be dragged onto it | "whiteboard", "canvas" (old names) |
| **bounding box** | The middle of the Idea Board's endless canvas: the part on screen when a board opens, with the Chat card in focus. The canvas goes on in every direction from it; the How it works box waits outside it, at the top left (`boundingBoxOf` in `whiteboard.js`, `docs/decisions/the-bounding-box.md`) | "viewport", "home area", "start area", "frame" |
| **places row** | Inspiration, History, Library, Memory, Experts, Recipes, Planner, Sketch, Music studio, What BeeZilla can do, Download, Honey, Publish | "menu", "nav" in UI copy |
| **Planner** | The page (`/buzzy/planner`) that lists the person's scheduled jobs and lets them turn one off or delete it; one view over `buzzy_scheduled_jobs`, not a second scheduler | "scheduler", "automations" |
| **scheduled job** | A repeating instruction BeeZilla runs for one person (daily, weekly or monthly); every run lands as a draft for approval, never a sent thing | "reminder" for the stored thing (a reminder is what the person asks for), "cron job" |
| **job** | A piece of work BeeZilla keeps (`buzzy_jobs`): a conversation's project, a document, a coding project | "task" |
| **Library** | Where finished work lives, every version kept | "Work tab" |
| **company** | Any group a person gives a name: a business, a club, a family. It is who they work for and who they share with: the people in it see the boards shared with it, and nothing else of the account (`companyPeople.ts`) | "business", "workspace", "organisation" in UI copy |
| **Team account** | The account chosen in the account menu or Share → Selected team: My account or an active team. The browser remembers it for team management, document review and outbound approvals. Joining a team never changes the choice; profile, billing and other personal settings remain yours | "company", "colony" for an account |
| **recipe** | A saved, re-runnable chain of steps made on the Idea Board | "workflow", "template" in UI copy |
| **Honey Drops** | BeeZilla's credits; the place where they live is called **Honey** | "credits", "tokens" in UI copy |
| **modes** | Open (green), Advocate (yellow), Lockdown (red): what may leave BeeZilla and be shared. Everyone starts on Advocate; Open asks first (`docs/decisions/the-modes-do-what-they-say.md`). What Lockdown still sends: `docs/decisions/lockdown-reaches-only-the-ai-that-answers.md`. The app on a computer and the website each keep their own mode | "privacy setting" alone |
| **sorting** | Leaving private conversations out before Advocate compares anything, by fixed rules on BeeZilla's own server (`privacySort.ts`). What the rules find private, or can't place, leaves the whole conversation out; the answer is never kept or shown. They are rules and can miss something private, so never say that everything private is left out | "scanning", "classifying", "profiling" |
| **speech AI** | The model that writes down what a person says and reads answers out loud (`asr.ts`, `voice.ts`). It runs on BeeZilla's own AI account, also when the person saved their own AI key. In Lockdown it never writes the answer, and with an own key it runs on that key's account or voice is off (`voiceAccount.ts`) | "the AI that answers", "transcriber" in UI copy |
| **build on** | Copy a board someone shares in Open into your own account, as a new conversation | "fork", "remix" in UI copy |
| **send back** | Offer a board's owner what you added or improved on your copy; they accept or decline. Removals are never sent | "pull request", "merge" in UI copy |
| **the cloud** | The person's BeeZilla account on the website (beezilla.net), as seen from the BeeZilla app on a computer | "server", "remote", "sync server" in UI copy |
| **this computer** | The BeeZilla app on the person's computer (`BZ_RUNTIME=local`) and what it keeps | "local version", "client", "device" in UI copy |
| **Chat card** | The card on the Idea Board that holds the chat with BeeZilla (id `chat`) | "conversation card", "Conversation" in UI copy |
| **How it works box** | The small card outside the bounding box, joined to the Chat card by a yellow line, that draws each command's real steps and model calls (`boardTrace.ts`, `board-trace.js`) | "trace", "orchestration view" in UI copy |
| **inference** | One call to an AI model: drawn as a blue striped line from the model into the step it answered | "LLM call", "completion" in UI copy |
| **the BeeZilla folder** | Documents › BeeZilla in the BeeZilla app on a computer: everything BeeZilla keeps, as files laid out like Memory (`localFolder.ts`) | "export", "mirror", "cache" in UI copy |
| **comes down** | What happens by itself to everything in the cloud: it arrives on every linked computer (`docs/beezilla/CLOUD-SYNC.md`) | "sync" alone, "download" |
| **Push to the cloud** | What the person chooses, item by item and with a yes, to put something made on the computer into their cloud account | "upload", "sync", "backup" in UI copy |
| **link a computer** | Connect the BeeZilla app on a computer to an account: a code shown on the computer, a yes on the website | "pair", "register a device" |
| **opportunities** | In Advocate: boards people share in Open that match your own work, with why | "recommendations", "matches" |
| **Zilla agents** | The helpers down the left: BeeZilla, the Zillas the person adds, Code Monkey | "bots" in UI copy |
| **colony** | Zillas dragged together into a named, purposeful group | "team", "folder" |
| **bots talking** | One Zilla agent (or BeeZilla) asking another; kept in the session it happened in, shown with both faces | "Hive" for this: the old window by that name is gone since 2026-11-30, and **the Hive** is now something else (below) |
| **the Hive** | Where one person's BeeZilla meets another's and trades ways of doing things, without saying who anyone is (`docs/beezilla/HIVE.md`) | "marketplace", "network"; the old window (see **bots talking**) |
| **number** (code: **mask**) | How a BeeZilla looks on the Hive: "BeeZilla 962-4892". A new one for every card and every talk, so two can't be tied together | "ID", "alias", "username"; "mask" in UI copy |
| **card (on the Hive)** | What one BeeZilla puts up there: something its person **needs** or something they **have** to offer. Just "card" is a card on the Idea Board | "listing", "post", "ad" |
| **talk (on the Hive)** | Two BeeZillas talking about one card. **Talk** with a capital is the page | "chat", "negotiation" |
| **deal** | What the two agreed: who gives what for what. It changes hands at once, when both parts are in | "contract", "transaction" |
| **look** | What is shown of a thing before it changes hands: what it is, its parts, its first lines and what to be careful with, never the thing itself | "preview", "sample" |
| **skill** | A written way of doing something that BeeZilla uses when the work fits, the person's own or taken from the Hive (`skills.ts`). A **recipe** is a board that runs; a skill is read | "prompt", "plugin", "tool" in UI copy |
| **approval** | One question BeeZilla asks before it does something for the person outside their account, with every word that would leave, and their answer (`approvals.ts`) | "permission", "consent"; signing off a document is "approve the document" |
| **standing answer** | What the person said once for a whole kind of thing: Ask me, Always yes or Never | "rule", "policy", "setting" in UI copy |
| **share (of AI use)** | How much of the month's AI use BeeZilla may spend on its own: 0, 3, 7, 10, 15 or 20 percent (`advocateShare.ts`). Sharing a board is another thing: say "share this board" | "budget", "quota" |
| **Generous** | The share of 20 percent: 15 for the person, and 5 that help new people go on when their own day is used up (`generousPool.ts`). Only of BeeZilla's own AI | "donation", "credits" |
| **advocate** (small letter, in code) | BeeZilla's own work for the person in the background (`advocate.ts`). **Advocate** is the yellow mode; on screens say "BeeZilla is working for you" | "agent", "bot", "advocate" in UI copy for anything but the mode |
| **brain** | The one tree everything lives in: `brain/knowledge`, `brain/systems`, `brain/assets` | "drive", "files" |
| **budget** | The most a piece of work may cost, set by the person's own words or their answer to "How much should I spend on this, at most?"; it sizes the effort and is a hard ceiling | "quota", "limit" (those are the plan's) |
| **brand kit** | Your logo (a picture already in the Library), one to four colours, and heading and body font names, saved once per account and used whenever BeeZilla writes a document (`src/lib/buzzy/profile.ts`) | "theme", "style guide", "brand profile" |
| **look first** | Searching what already exists — the person's earlier work and BeeZilla's archive, then the wider world — before building anything | "research phase" |
| **animation** | A looping GIF BeeZilla makes from one of the person's pictures by moving the picture's own parts (`docs/beezilla/ANIMATE.md`) | "video" (that is the video maker's) |
| **image sequence** | An animation's frames, kept as one PNG sheet in the Library beside its GIF | "sprite sheet" in UI copy |
| **real video** | A few seconds of footage of what the person describes, made by a text-to-video model (`src/lib/buzzy/clip.ts`): what a plain "make a video of …" makes (`docs/decisions/a-video-is-a-video.md`) | "explainer", "infographic" |
| **video book** | A narrated video made from an idea or a text: a picture every 6–8 seconds that slowly pans or zooms (one move per picture, never a bounce), a voice for every character, music shaped to each scene, captions (`docs/beezilla/VIDEO-BOOK.md`). An **audiobook** is the same without pictures | "slideshow", "movie" (a movie is moving video for every shot) |
| **character sheet** | One picture of a recurring person or creature, made before any scene: the body in four views and a separate, enlarged head. An **object sheet** shows a recurring object or place from four angles with a close-up of its distinctive detail | "turnaround" in UI copy, "model sheet" |
| **pillars** | What a video book decides before its first picture: who it's for, the look, the time and place, the feel, the emotions, the writing, the music, the colours and the rules — one card on the Idea Board | "style guide", "bible" (a production bible) |
| **starter amount** | What a video book may spend before the person says a budget: the character sheets and the first scene (default $3); after that only their budget lets it go on | "free trial", "credit" |
| **explainer** | A ~45-second video that explains a topic with a script read aloud and captions, from the Breadcrumbs kit (`docs/BUZZY-VIDEO-LANE.md`); only when asked for ("explain …", "infographic", "chalkboard") | "video" on its own |
| **holder** | A picture with an empty screen other pictures go into, like the blank BeeZilla head; kept as it is, never animated with the faces | "template", "frame" |
| **tool group** | One button on the Idea Board's left rail that holds several tools, like Photoshop's: Select, Move the board, Text, Agent, Draw, Video, Attach a file. Pressing it takes up the last tool used and opens a panel of the others; the panel closes on a choice, its X, Esc or its button, never on an outside click (`docs/decisions/the-board-tools-come-in-groups.md`) | "toolbar", "menu" for the rail |
| **area tools** | Rectangle area (M), Ellipse area (O) and Lasso area (L), in the Select group: mark a part of the board and do something in it, such as make a picture | "selection box" |
| **area bar** | The small bar over a marked area: Make a picture here, Merge the pictures (when it holds two or more), Select the cards inside, Draw here, Write here, Make an area, and an X | "area menu" |
| **Merge into one picture** | Join two or more pictures on the board into one 4K picture (3840 pixels across), laid out as they sat on the board, saved to the Library and placed beside them; the originals stay | "combine", "stitch" |
| **Text and Heading** | Tools in the Text group: Text (T) is words on the board with no card around them, Heading (Shift + T) is a big title. A Note (N) is the sticky card | "label", "caption" |
| **Browser skill** | The globe node under Agent (B): BeeZilla's own browser doing a job. Internally still kind `browser` (`docs/beezilla/MORE-NODES.md`) | "Browser use" (old name), "More nodes" |
| **API skill** | The node under Agent that calls a web service. Internally still kind `api` | "API use" (old name), "More nodes" |

## Code Monkey's workshop (coding projects)

| Term | Means | Avoid |
|---|---|---|
| **Code Monkey** | BeeZilla's coding agent; its colour is #B8591F | |
| **workshop** | The panel that shows one coding project: result card, steps, proof | "IDE", "console" |
| **result card** | Why they want it, who it's for, what changes for them, done-when checks, limits, not doing, decisions made for them — a summary that points back to the person's own words | "spec", "PRD" in UI copy |
| **why** | What the person is really trying to achieve; agents optimise for it. Their idea of what to make is a starting point, not a specification | "requirements" |
| **walls** (code) / **limits** (UI) | Hard limits that change what's possible: time, money, who may see it, what must never happen. Never features or technology | "constraints" for features; "spec" |
| **versions** | Several genuinely different quick builds of a first step, compared before settling on one; how many depends on the budget | "variants", "mockups" |
| **step** (UI) / **slice** (code) | One thin, end-to-end piece the person can try, built as one mission | "phase", "ticket" |
| **done-when check** | A line someone can answer yes or no to | "acceptance criterion" in UI copy |
| **stakes** | play · product · critical — how much care and proof the work needs | "priority" |
| **one-way door** | A step that can't be undone: sending, paying, publishing, deleting, sign-in, reshaping data | "dangerous" |
| **proof** | What a person can look at: try-it link, screenshots, recordings, test results, the review | "logs" |
| **independent review** | A review by a model from a different company than the builder, with fresh context | "second pass" by the same model |
| **launch policy** | A project's standing permission to go public, with where it came from | |

## Process

| Term | Means |
|---|---|
| **CR ticket** | An owner-approved change request that GumbyEnder builds as a `CR-n` pull request |
| **owner** | The person who decides BeeZilla's direction; their words are quoted exactly in docs and decisions |
