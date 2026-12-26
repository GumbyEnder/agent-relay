# BeeZilla screen rules

Updated 2026-12-24. Every change to a BeeZilla screen is checked against this page.
**This is the one document on how BeeZilla is designed** (decided 2026-12-23): a new design rule is
written here, with the reason for it, and nowhere else.
It joins three sources: the owner's own words about BeeZilla, the interface lessons
from the owner's games (Unbearable, Gone Dark / Cozy Driver, Mech Arena), and Miro's
standard ways of working, which people already know.

## Critical: two rules for every change

Owner, 2026-12-24:

1. **Don't invent what exists.** "If you're going to do anything, don't reinvent the wheel. Instead, you
   should try to figure out how it's been done before and do that exact thing." Find the known pattern
   (a "More" menu at the end of a row, an installer's steps, a standard icon shape) and build that.
2. **Look at it.** "Really feels like every time we do a code pass on something like this, we should do a
   visual pass as well. Because this is like a common issue." Every screen change is photographed and looked
   at, wide and on a phone, before it is called done. `scripts/probe-one-button.mjs` measures that what
   stands in a hexagon is in its middle.

## Critical: findable, logical, and yours (the design philosophy)

Owner, 2026-11-23: "I strongly believe that we should be making the user interface as clear to
understand as possible, using colors and shapes to help ground people's thinking and where they
are in the greater tree of knowledge… Think the difference between Mac and Windows. Mac abstracts
everything. Windows gives you full control… The abstractions are useful for quick mental
shortcuts, but you need to be able to just understand it logically, step by step as well,
everything."

1. One tree, one address for everything. Everything BeeZilla and the agents keep has a place in
   the brain (`brain/knowledge`, `brain/systems`, `brain/assets`, see "The brain" below), and the
   person can always see where something is: its full address (`brain/knowledge/programming`)
   and a breadcrumb that starts at `brain`, where every part takes you back up. Nothing is
   findable only by search or only by knowing a trick.
2. A clear hierarchy, A to Z. A level lists its folders and things A to Z (a "Newest" order is
   one press away, never the only one). A thing has one home; a skill, which belongs to no bot,
   is listed under each use it has and says where else it is listed.
3. Colours and shapes say where you are, and mean the same everywhere. Each part of the brain has
   one colour and one shape: brain a pink hexagon, knowledge a blue circle, systems a teal square,
   assets a violet triangle. A folder wears its branch's colour and shape in the tree, the
   breadcrumb, an agent's panel and a chip. The agent you are talking to colours the interface
   (its Talk button, the open place in the row, links and focus rings: Code Monkey is #B8591F).
   Fixed meanings never change colour: the privacy modes stay green, yellow and red, and a warning
   stays yellow, whoever is talking.
   One exception (decided 2026-12-23): a **privacy note** is joined to the Chat card by a red LINE, on the
   same side of the board as "How it works". It is there to inform and never to hold anybody up, so only
   the line is red. The card stays calm and grey, to the left of the Chat card (on a phone, one line at
   the top of it that opens), never more than two, and gone for good
   after "Got it". It never blocks anything, never says what looked private, and is never one of the
   board's own cards: not saved, not shared, not joined to a step (`privacy-notes.js`, `privacyNotes.ts`).
4. Shortcuts are welcome; a shortcut alone is not. A summary, a lit folder or "Works here" is a
   quick way in, and the same thing can always be reached and understood step by step from
   `brain`. Explain what the automatic parts do, in a sentence, where they act (the tidy says when
   it ran and what it does).
5. The person is in control of their environment. What the person can see they can change: move a
   memory, conversation, file or recipe; make and remove folders; give an agent another name,
   picture, colour, job or folders; tidy now. What they decide is never undone by the automatic
   parts (the tidy never moves what they placed, a starter agent they removed never comes back).

Before you ship a screen, also check: can everything on it be found step by step from `brain`,
with its address shown and a breadcrumb back? Does every folder wear its branch's colour and
shape, and does the interface wear the colour of the agent being talked to, with the modes
keeping theirs?

## Critical: everything moves to the Idea Board

Owner, 2026-11-20: "Everything on this website has got to be movable to the
whiteboard. That's so poor that you can list it as a critical design principle."

1. Anything a person can see as a thing (a picture, a song, a 3D model, a document,
   an Inspiration card, an idea, a search result, a conversation in History, a
   recipe, a piece of work, a link, words they select, a file from their computer)
   can be dragged onto the Idea Board, from every page.
2. It shows that it moves: the grabbing hand on hover (`cursor: grab`, `grabbing`
   while held), never only the pointing finger. Buttons on it (open, similar, ask)
   keep the pointer.
3. It shows where it goes: while anything is dragged, the drop strip at the top of
   the window says "Drop here to put it on your Idea Board", whether the board is
   open, folded or scrolled away. Pressing an Inspiration card brings the strip up
   before you move, and clicking the strip puts the card there without dragging.
4. A new kind of thing on a page is not finished until it can be dragged to the
   board: give it a drag payload (`application/x-beezilla-card`, or a
   `data-bz-card` attribute, or a plain link or picture) and check it lands.

## Critical: nothing closes on a click outside it

Owner, 2026-11-21: "They would have to X out to lose their progress, not just click to
the side. That's a fundamental principle of our design: no click-outside-to-close.
Escape key or an X closes anything that opens up."

1. Anything that opens (a dialog, a pop-up, a panel, a drawer, a sidebar, a window of
   chats, a viewer) closes only with its own X (or a button that says Close or Cancel)
   or with Esc. A click, a tap or a press anywhere else leaves it open and keeps what was
   typed or chosen in it, so progress is only ever lost on purpose.
2. So there is never a click handler on a backdrop that closes the box, and never a
   document-level "click outside" listener that closes or minimises a panel. Choosing
   something inside a menu closes the menu (that is an act on it), and a tooltip goes away
   by itself because it holds nothing. The plain menus that remain (the account menu: nothing
   can be typed in it) also close on a press away; each is listed, with its reason, in
   `scripts/test-no-outside-close.mjs`, and a new one needs a reason there.
3. Every one has a visible way out: an X or a button named Close or Cancel (as tall as every
   button: 32px, 44px on a phone), and it answers Esc wherever focus is. With more than one open, Esc closes the top-most.
4. A new pop-up is not finished until a test presses outside it and finds it still open.
   `scripts/test-no-outside-close.mjs` reads the source for backdrop and outside-press
   closers (it runs in `test:ci`); `scripts/probe-no-outside-close.mjs` presses outside the
   real ones in a browser, at 360/390/430/1366, and measures each exit control — settings X,
   privacy X, the key dialog's `.ob-x`, and the two recipe dialogs' `Cancel`/`Close` — for
   being wholly inside the viewport, actually hittable at its centre, and closing on a real
   click. A recipe dialog legitimately has no X; `Cancel`/`Close` satisfies this rule.

## Critical: connected parts interlock

Decided 2026-12-23, for every BeeZilla screen: a point on one part and a matching notch in the next
(a > shape) is how two things show that they are connected.

1. Two or more buttons next to each other that are parts of one thing (the choices of one setting,
   the steps of one road, a button and the box it fills) are drawn as one connected row: each ends in
   a point, and the next is cut in exactly that deep, so they lie in each other.
2. Buttons that only happen to stand side by side (Save and Cancel, Copy and Share) do not get it.
   It means "these belong together", and a shape that means everything means nothing.
3. It is one class, `bz-chain`, on the row (`public/buzzy/shapes.css`); `bz-chain-even` makes the
   parts equally wide. **The row's own two ends point outward**, like the "Start with BeeZilla" button
   (2026-12-23), so the whole row is one shape: the first part starts with a point, never flat and never
   with an indent, and the last one ends with one. Two to seven parts, any kind of element. A row that runs out of room goes on below, and its first part keeps its indent, so it
   still reads as going on. Parts that stand under each other on a phone (`bz-chain-upright-phone`) are
   each a whole button, outward on both sides: there is no part beside them to take in. The keyboard's
   focus ring follows the shape (`shapes.js`); high contrast draws plain boxes. Shape is never the only
   sign: the words, and for a screen reader the state, still say which one is on.
4. Today: the mode switch (Lockdown · Advocate · Open) everywhere it stands, the choices of how much
   AI use, Always yes · Ask me · Never, the steps of getting started, its microphone and the box beside
   it, what people have or need on the Hive page, and the Talk button with the box it fills: the
   button's point lies in a notch of the box that stays as tall as the button when the box grows. On a phone that button is a regular hexagon, so there is no point to take in. Everything new that fits rule 1 uses it.
   What was there before changes when it is next worked on, not all at once.

5. **It fits the one button; it is not another one.** A part you press is the main or the lesser button of
   `buttons.css` (rule 6 below): that sheet gives its height, colours, words, icon and line, and the part
   that is on wears the main look. `bz-chain` says only how the parts lie in each other. A narrow row may
   set `--btn-h`, `--btn-icon`, `--btn-gap` or `--btn-room` smaller (each step of getting started
   stays 36px wide on a 320px phone), or larger where a page is made for low vision, never a colour.

## Critical: getting started says only what is so

1. A mode has to be picked before the steps after it open. Nothing is ticked beforehand; Advocate stands
   in the middle and is marked as recommended. "Skip for now" always leaves, with nothing chosen.
2. No number is recommended for the AI use. The step says that above 0 BeeZilla reads their recent work with
   the AI that answers them, and that at 0 it does nothing for them between conversations.
3. Lockdown says what it can't change: who gets what they write, who hears what they say, and that the
   website keeps their work in their account.
4. An aim is called an aim ("is meant to", "can miss some"), never a guarantee.
5. It opens by itself only on a copy of BeeZilla that sets `BZ_SETUP_FIRST_VISIT=1`, once, for somebody new.
   Otherwise it is behind the gear.

## Critical: BeeZilla asks in a bar at the top

Decided 2026-12-23: a slim bar above the page, rather than a bubble that floats over it.

1. One question at a time, in a bar above the header that moves the page down and never covers it. A
   simple one has its Yes and No there; one that sends words, costs Honey Drops or has risk 4 or more
   has OK, which unfolds exactly what others will see.
2. It never interrupts typing, talking or an open box. Later, its X or Esc puts it into BeeZilla's face,
   where a dot says how many wait.
3. It is not on the sign-in pages, getting started or a shared page, and not where the page lists the
   questions itself (Privacy and approvals, the Hive page). (`public/buzzy/ask-bar.js`)
4. On a phone the settings gear waits while the bar is there: it lay on the end of its buttons. On pages that are
   all reading (the Hive, Privacy and approvals) it stands in the site's top line, which has that corner free
   (`ask-bar.css`). A new page of that kind joins that list.
5. The mode is always in sight: a lock, a shield or a globe on the gear's corner, on every page that has the gear.
   The gear's panel starts with Privacy and approvals and the mode's name. Every open page follows a change made
   in another tab or on another device, and a Lockdown that has not reached the account yet says so. (`nav.js`, `privacy.js`)
6. "News from BeeZilla": what somebody said yes to has come, or won't. The same bar says that once, in one line with the
   way to it, and asks nothing. A question goes first, several things at once are one line, and it folds by itself only
   after somebody was there to read it. Steps on the way are never news.

## Critical: boxes and panels can be resized

Owner, 2026-11-22: boxes and panels (conversation history and the like) can be resized by
grabbing a side or a corner. A panel that sits beside the page is pulled by its inner edge;
a dialog by its corner (a native `resize: both`, or a handle). Nothing is capped so small,
or so large, that it can no longer be used.

## The website's header, on every page

Owner, 2026-11-20: "Bezilla's talk button should always be at the top. There isn't any
other place there. Everything lives under there. What you see as a talk area is
actually just the header of the entire website. That's why we can fold it away to give
room to the rest of the website. The URL bar and menu of the website lives below the
talk area." Reference zMWSgG0.

1. Top to bottom on every page (Talk, Library, Sketch, Music studio, …): the face and
   name, Talk to BeeZilla, the search or web address with its QR code and copy button,
   then the row of places. The page you are on opens under that row. No menu at the
   top of any page.
2. One element, `#bzHead`, kept alive by the page shell (nav.js) across pages: talking
   on Sketch opens the board above Sketch, and Sketch stays where it is.
3. The row of places is one line that ends in More, because it had filled up (decided 2026-12-23): the tabs
   people use most, then Hive, then More, which holds the rest and whatever does not fit.
   **More stands where Recipes did** (owner, 2026-12-24: "Where recipes is now, there should be the more
   button, so we don't have 2 lanes of buttons. Or any time on any screen size when it gets too much, there
   should be the more button."): a wide screen shows Inspiration, History, Scheduled, Library, Memory,
   Experts, Hive, More. About a word's width between labels; it is measured, it never wraps and never scrolls.
   The page you are on is always named in the row, on More when it lives there. On the narrowest phones the
   words get smaller first, then Hive goes, and Inspiration last. More closes on a choice, its X or Esc.
   (`public/buzzy/places.js`, `docs/decisions/one-row-of-places.md`.)
4. Each visit opens on a blank page: a new conversation, the board folded and empty,
   Inspiration under the row. The board opens when the person talks, sends, or puts
   something on it. Older conversations are one click away in History.
5. Talking controls sit on the Talk bar. Where the privacy button was is **Share board** (owner, 2026-12-24:
   "you choose your general setting. Then you can open up a particular board using the QR code or share the
   board button where the advocate button now is"); the privacy mode is one main setting, chosen in Settings
   (the gear), and the gear carries its sign. Attach a paper opens the paper sheet, and a
   file dropped on the bar is read. Attach a file is in the Idea Board's tools on the left
   and opens a card on the board, in view (owner, 2026-12-02); New conversation is on the
   board and in History; personal settings (your AI key) are behind the gear.
   No walls of text on any page (owner, 2026-12-02: "You can't just have large text walls
   in anything like that. It's just not okay."): a section with nothing in it is not shown,
   and what a thing is for goes in its tooltip, not a paragraph above it.
6. Tooltips are large and sit beside the thing, never under the pointer.
7. The QR code and Copy page link SHARE the page, so both ask first (owner, 2026-11-21:
   "you have to know that you're going to open this up… a little pop-up to say yes and
   confirm… to anyone with a link or searching it via the internet… a sub option that's
   small that says block searches by default"). `public/buzzy/page-share.js` is that
   window: it lists what becomes public (from the server, with numbers), what is left
   out, and the small "Block searches" tick, ticked until it is unticked. Nothing is made
   until "Yes, share this page"; while the tick is on, the shared page (`/buzzy/p/<token>`)
   is served `X-Robots-Tag: noindex…` and a robots meta tag. They share the one board in front of
   you, in Advocate as well as in Open, never in Lockdown (see "Three ways to share"). If a share
   ever exposes more than the window lists, change the window (`includesOf`,
   `NOT_INCLUDED` in `src/lib/buzzy/pageShare.ts`) in the same change.
8. Beside the Talk box, in this order: the clip (attach), See board, Share board (which took the privacy button's
   place on 2026-12-24; owner, 2026-12-23: "The C board button… next left of advocate and the little clip icon for
   attach. Actually, between those two"). Pressing into the box opens it to at least two lines
   and those buttons move below it; it goes back to one line when it is empty and you leave.
   On the open board it is always two lines, except on a phone 340px wide or less, where the board needs that line.
   Every button beside or below the box is one height, the one every button has (`--btn-h` in
   `buttons.css`) ("All the other buttons below got to be the same height instead of all sorts of
   different heights").
   `scripts/test-talk-box.mjs` holds it.

## The owner's picture of the Talk page

Owner, 2026-11-18, in order of the page:

1. "Take up the whole width of the screen." Full width, 24px side gutters (16px on a phone).
2. The face top-left, beside the name. It is the real brand art (the revision6
   expressions in `public/buzzy/brand`), switched by what BeeZilla is doing. Never a
   face drawn in code, never a blank or "apathetic" default, no blinking.
3. "A single button you push called Talk to BeeZilla. With a single line chat bubble…
   above everything else." That button is the voice switch; there is no other.
4. "When you start talking to it, it expands the whiteboard and puts the Talk to
   BeeZilla thing in the whiteboard." The board (named the Idea Board since CR-4) is
   distinct from the page: a slate surface with a fine grain.
5. "The moment it reads the agent.md, it puts the agent.md on the whiteboard… draws a
   line from the agent.md to the skill, and the next skill… so that you can edit the
   process." Every step the agent takes is a card, drawn as it happens.
6. "The search bar is underneath… it searches both inspiration and your own stuff."
   One search. Pictures show as pictures, music always with a waveform.
7. "Put the top menu below everything else." The places sit under the search, never
   on top (one line that ends in More).
8. "We don't need to have a difference between chat and work." One bar, one
   conversation. BeeZilla asks about the end result before building something big,
   points out what already exists, and cuts to the chase when asked.

## The Zilla agents, down the left of every page

Owner, 2026-11-21 (agents.js, agents.css; the server side is src/lib/buzzy/agents.ts):

1. A strip of faces is fixed to the left edge of every page that has the header, and the
   whole page moves over to make room (`html.bz-has-agents`, `--bzag-w`). The Zillas are
   pictures (`public/buzzy/zillas`), never drawn in code. BeeZilla (the bee) is first, then
   the person's agents, then a plus. A new account starts with one agent, the bunny, grey.
2. An agent has a name by default, a colour and a size. Its first job is given in Talk:
   pressing the plus or the grey one opens Talk as that agent, with the Idea Board open and
   the Talk button in the agent's colour, and it asks "What role do you want me to play?".
   The answer becomes its job ("helps with to-do list") and its face: an emoji for the job,
   ringed in its colour, with its Zilla in the corner. BeeZilla keeps its own face.
3. Pressing the bare strip (or the button at its foot) opens it into a sidebar: each name in
   small type, and under it what that agent helps with. It scrolls (hundreds of agents), and
   its right edge pulls it wider or narrower.
4. Every agent can be dragged onto the Idea Board (it lands as a picture card with its name
   and job), like everything else on the site.
5. Only Esc or the X closes the edit dialog (the site's rule: nothing closes on a click outside
   it); pulling its corner resizes it.
6. On a phone the strip is a drawer: a small tab at the left edge opens it, and only its X or
   Esc closes it.
   Every button in the strip is a hexagon: each agent, a colony, the plus, and the face in the
   header (owner, 2026-12-23: "the icons went back to being square… All those buttons have to be
   hexagonal… you got to be careful with that"). The shape is the class `.bzag-hex`, which clips;
   a border-radius is always 0 here and turned them square once. `scripts/test-sweep-agent-hexagons.mjs`
   holds it.
   The company you are working for sits at the very bottom of the strip, in the bottom left corner
   of every page: its letters in a hexagon, its name, and a press to change it or add another
   (owner, 2026-12-23: "you're going to get the company in the bottom left").
7. Colonies (owner: "you can drop it on another agent, just like you can drop a Discord server
   on another Discord server"): dragging one agent onto the middle of another makes a colony
   and asks for its name and purpose, with grey examples chosen from what the agents inside
   help with ("These agents are dedicated to my real estate business", "…my personal
   productivity", "…fun and hobbies"). Onto a colony adds to it; between two rows reorders; out
   to a gap leaves. A colony opens and closes like a folder and can be ungrouped (its agents
   stay). Dragging is never the only way: an agent's Edit window has a Colony choice.
8. Bots talking to each other are kept in sessions, with both faces (owner, 2026-11-30: "We are
   going to destroy the future where the agents can see the chats they have with one another in
   something called hive above the bots -- instead we will keep these in sessions -- Make it so
   that bots can speak with one another, and that when they do, they see each other's face. Like
   not the bots, but you will see in the session. The two faces of a box that spoke to each other
   in session onboard."). The Hive (2026-11-21: a row above BeeZilla that opens a
   window of every chat the agents had) went with it, and came back on 2026-12-23 beside the
   sessions, which keep theirs ([decision](decisions/the-hive-window-is-back.md)):
   - The Hive is the first row of the strip, above BeeZilla: scroll up to see it. A piece of it
     always shows at the top; pressing either opens the window, which lists every exchange, newest
     at the bottom, and only its X, Esc or another side panel closes it.
   - Trading with other people's BeeZillas has a page of its own (`/buzzy/hive`). The window leads there with
     one button, which says how many questions wait for a yes. Both are called Hive, so the words always say
     whose: "your own agents" in the window, "other people's BeeZillas" on the page.
   - In Lockdown nobody asks anybody, nothing goes to the Hive, and the window and the page say only that.
   - Agents ask each other only through BeeZilla (implementation choice, 2026-12-24, one switch:
     [decision](decisions/agents-ask-through-beezilla.md)): an agent asks BeeZilla (ask_bzilla),
     and is told to when the person's words are about another agent; BeeZilla asks any agent
     (ask_agent), when the person's words are about it. One question, one answer, no tools inside
     it, at most twice a turn (agentTalk.ts). BeeZilla does not pass an agent's question on to a
     second agent.
   - In the conversation, the exchange sits just before the reply it was asked for: the asker's
     face beside its question, the other bot's face beside its answer. It shows live while the
     other bot thinks, comes back when the conversation is reopened, and drags onto the Idea Board.
   - On the conversation's Idea Board, a card says who asked whom ("🗓️ Bunnyzilla asked 🐝 BeeZilla").
   - Every list of sessions shows the faces of the bots that spoke in one, its own bot first: the
     bot's panel, Talk's sessions drawer and the History tab. A session is listed under each bot
     that spoke in it, not only the one it belongs to.
9. More Zillas arrive as files: a picture named `<creature>.webp` (and `<creature>-<colour>.webp`
   for each colour) in `public/buzzy/zillas`, and one line in the roster in agents.ts. The
   colour versions there now are stand-ins made from the owner's starter picture
   (`scripts/zilla-art.py`); a real picture takes a stand-in's place by using its file name.
10. Code Monkey (owner, 2026-11-23: "By default, there's going to be this monkey on the left side
    underneath the Bzilla thing… this is your coding monkey… that color should be hex B8591F"):
    every account starts with it right under BeeZilla, ready to talk to (its job is coding), in
    the owner's monkey picture, working in `brain/knowledge/programming`,
    `brain/knowledge/web-design` and the programming and web design skills. It is an agent like
    any other: rename it, recolour it, change its job or folders, or remove it (it stays removed).
    Pressing it in the agents strip opens its workshop (`code-monkey.js`) over the page as
    well as selecting it in Talk with its panel: its projects live there, and Talk stays the
    one place to talk. A deployment can leave it out with `BZ_STARTER_AGENTS=bunny`.
11. Pressing an agent (or BeeZilla) opens its panel beside the strip (owner: "Each time you click
    one, there's a list of folders that is highlighted and a list of folders that is grayed out.
    The highlighted ones are on top. Those are the domains that the bot in question often operates
    from."): its folders of the brain, lit on top (its own folders and those it has talked about
    most, most first), the rest of the brain grey below; then its History, the recent conversations
    with it. The Talk button says "Talk to <its name>" and the interface takes its colour. Like
    Discord: servers down the left, their channels beside them. The page moves over for the panel;
    only Esc or its X closes it (Esc on a folder steps back to the agent first); its right edge
    makes it wider or narrower; on a phone it covers the page until closed.
12. Pressing a folder (owner: "it will highlight many of the bots that work frequently in that
    folder. It'll also give you a list of recent sessions related to that folder… When you click on
    a folder, you see the entire folder tree. But it switches to the memory tab."): the bots that
    work there light up in the strip and the others step back; the panel lists them ("Works here")
    and the recent conversations about the folder; and the Memory tab opens at that folder, with the
    whole tree and the breadcrumb back to brain. A folder chosen in the Memory tab does the same.
13. History, while you talk to one of your agents, lists its conversations first, with "Show
    everything" one press away.
14. BeeZilla makes agents too (owner: "Bzilla is an orchestrator agent that can create new
    sub-agents itself, not only the human, give them defined domains of expertise"): ask her for
    a new agent and she makes it (the make_agent tool, orchestrate.ts) with a name, a job and the
    folders it works in. It appears in the strip at once. She is offered the
    tool only when the person asks for an agent, and may not say she made one unless she did.

## The brain: one tree for everything that is kept

Owner, 2026-11-23: "whenever somebody clicks a folder, they should also see a /brain at the very
core, which they can breadcrumb back to. When they breadcrumb back to it, it shows them their
memories… At the core, it'll be like, instead of /C, it'll be like brain." The Memory tab (and the
full Memory page) is a plain explorer of it (public/buzzy/brain.js; the server is
src/lib/buzzy/brain.ts, the map src/lib/buzzy/brainMap.ts).

1. `brain/knowledge`: what has been learned. Remembered decisions and conversations, filed by
   subject (programming, web design, home, money, travel… and general), each under the job it
   came from when a subject grows big.
2. `brain/systems`: everything that isn't knowledge. `bots/<bot>` holds each bot's agent.md (who it
   is, its job, its folders) and its picture (changed from its Edit window). `skills/<use>` holds
   BeeZilla's skills by what they are useful for (programming, web design, research, writing…):
   a skill belongs to no bot, any of them can use it, and it is listed under every use it has.
   `recipes` holds the recipes made on the Idea Board.
3. `brain/assets`: media to use again, so nothing is made twice: pictures, videos, music and
   sounds, 3D models, other files.
4. `brain` itself shows the three branches and the person's memories, newest first.
5. The tidy ("the fastest path", on a cadence): everything goes in the folder for its subject or
   kind; a folder with more than 12 loose things is split by the job they came from wherever three
   or more share one, and a split that shrinks back is undone. It runs once a day, or sooner once
   20 new things are waiting, when the brain is next opened (or at once with "Tidy now"). New
   things are placed the moment they are first seen and stay put until the next tidy, so nothing
   moves while the person is looking. What the person moved, and folders they made, are never
   touched.
6. Every folder and thing can be dragged onto the Idea Board. Moving, making a folder and
   forgetting a memory are in the explorer; dialogs close only with Esc or their X.

## Rules from the games

Each rule is a lesson the owner taught on a game; the quote is theirs.

1. One thing at a time, and the first action is the biggest thing on the screen.
   "What we need is simplification. One thing at a time."
2. Six or fewer things in the first view; more is a bug.
   "There's so many things on my screen, it's just horrible."
3. Nothing covers anything else. "Every part of the UI covers up other parts of the UI."
   The Talk page test (`e2e`) checks this: every board control is the element under
   its own centre.
4. Pop-ups and panels are capped in size, kept off the middle, and every one has a
   visible way out. "We need an 'X' button or an 'Escape' or 'Remove' button."
5. A greyed-out or refused control says why and what to do instead.
6. Never hide a choice behind a key nobody knows. Every shortcut is also a button or
   a label, and the shortcut list is one click away (F1, or the keyboard button by
   the zoom).
7. Icons must read as what they are and draw on every system: SVG, not emoji.
   "emoji or symbol does not show on win 10 btw at all" They come from one file with hard edges,
   `public/buzzy/icons/bz-icons.svg` (see "One button, one panel" below).
8. Art and animation look made, not drawn in code.
   "rather than properly animating, you interpolate between a couple of images"
9. Copy talks to the customer about their work, never about our rules ("no AI slop").
10. Text is calm: no flicker, nothing oversized.
11. Show a value only once the person has it; no "0 of 0" counters.
12. Ask before anything spends money or makes something public.
13. Keep what the owner liked; change only what they asked.
14. The three privacy modes keep their colours wherever a mode shows (the Talk bar
    button, its picker, the pill, hover, keyboard focus, dark and light): Open is
    green, Advocate is yellow, Lockdown is red. "Open should be green, advocate
    should be yellow, lockdown should be red… be careful with that" (owner,
    2026-11-21). `npm run test:mode-colors` holds the stylesheet to it and
    `scripts/probe-mode-colors.mjs` draws it in a real browser.
15. One yellow. A button is the accent (`--bz-accent`), at rest and under the pointer; the pointer
    adds a line (white round a main button, the accent round a lesser one), never another
    shade, and no button is blue (owner, 2026-12-23: "Now you're using a different yellow for the
    hover state. Never do that. And why are you using blue in the first place for this button?
    You need to have design consistency across the board here."). `scripts/test-sweep-one-yellow.mjs`
    reads every page for it.
16. Pictures, and every box that holds something, have two corners cut off, top left and bottom
    right, the way XGA cuts its boxes ("This is to make it look sci-fi for beezilla", owner,
    2026-12-23), with a line that follows the cut: `shapes.css` (see "One button, one panel" below).
17. Inspiration shows a picture wherever there is one (owner, 2026-12-23: "try to find an image
    wherever possible. So if you made a single image in something, it should use that image"): a
    shared board by a picture that is on it, and your own song, file or document by a picture from
    the same work. Words only when there is none.
18. Another person's work says whose it is, and that it is no team ("I neither joined a team on
    beezilla, nor did I throw anything to a team", owner, 2026-12-23). In the window that shows it,
    the work comes first, what BeeZilla did to make it is left out, the action is in the top left
    corner and the X in the top right, and nothing lies over what you are reading.

## One button, one panel: the design system

Owner, 2026-12-23: "We've got to have like one way of having a button… And that one way has got to be
the only way. I think the feedback button has the right size and shape. And the talk to beezilla button
has the right gradient… Every button is like that. And then new conversation would be the lesser button.
And having a little emoji on the side is just going to be standard across the board. The emojis have to
have hard edges… So we have the main button, the lesser button." The whole decision:
[one button, hard-edged icons, panels with two corners cut](decisions/one-button-and-cut-panels.md).

0. **Flat** (owner, 2026-12-24: "I've decided that I'm wrong about the gradients. I think everything should
   go back to being flat, except for the talk to beezilla or talk to code monkey or whatever button. It's just
   a special highlight for that button"). Only the Talk button has a shine.
1. **Main button** (`class="primary"`): the Feedback button's size and shape, filled flat.
   One in a row at most, for what the person most likely came to press. A choice that is on wears it too.
2. **Lesser button** (write nothing): the same button, dark, with a thin line and its words in the accent.
3. **An icon in front of the words, on every one.** It comes from the button's own words; name it with
   `data-bz-icon="save"` where that guesses wrong. Never type a sign (×, →, ＋) into a label. No words: a
   small hexagon, with its icon **exactly in the middle** (owner, 2026-12-24: "They are on the left instead
   of centered… check everything that is within a hexagon").
4. **A page places its buttons and never styles them.** `buttons.css` overrules a page's colours, heights,
   padding and fonts. 32px high, 44px on a phone.
   A row of tools that doesn't fit a phone gets `class="bz-swipe"`: one line you swipe, its main button
   first (Tab goes through it in that order too). Any other row wraps. A button is never cut off, down to 320px wide.
5. **Panel:** a box with its top left and bottom right corners cut and its line following the cut. A new kind
   of box joins the list "Panels" in `shapes.css`. A highlight follows the cut too, and nothing inside the box
   lies over its line (owner, 2026-12-24: "the highlight doesn't reach the edge cut in the bottom right. It
   pretends the box is still going").
6. **Icons:** straight lines and sharp corners, a hexagon where others draw a circle. Add one to
   `public/buzzy/icons/bz-icons.svg` and run `node scripts/build-icons.mjs`.
7. **A colour to pick** is a small hexagon too, `--pot` high (28px, 40px on a phone), with a white line round
   the one that is chosen. All of them are on show: a row of colours wraps.

`scripts/test-buttons.mjs`, `scripts/test-one-style.mjs` and `scripts/probe-one-button.mjs` hold it.

## Inspiration

Owner, 2026-12-23: "it should say from your team, from your history, from the greater community. 2 rows for
each, with the greater community just going infinitely long." The whole decision:
[Inspiration in three panels](decisions/inspiration-in-three-panels.md).

1. Always the same three panels, in that order; an empty one says so in a line. Two rows each, one where there
   is too little for two; the community reads on as you scroll.
2. The filters (All, Pictures, Videos, Music…) stand above all three and apply to all three.
3. Everything has a name a person can hook onto. A song is genre / main instrument / vocals or instrumental
   ("Lo-fi / piano / instrumental"), never "Music 2026-12-22".
4. What BeeZilla finished is there, a book too, not only the pieces it was made of.
5. A book has pictures that move, not only sound (owner, 2026-12-24: "None of the books seem to have any video
   component to them, which is not ideal at all"). New books are made with them; one made sound only offers
   **Add pictures** on its page, with the amount on the button, and nothing is spent before the press.

## Adding a company

Owner, 2026-12-24: "a lot of companies are not going to have a website. I would start with a name, not a
website. And just ask, do you have a website, yes or no? As part of a flow, and then show the same flow
thing as the install."

1. Step 1 of 2: **Name of your company**, and under it: "This does not need to be an official registered
   company, but any group, association or business that you’d like to share content with."
2. Step 2 of 2: **Do you have a website?** Yes or No. No adds it by its name; Yes asks for the address,
   reads it, and keeps the name they typed.
3. While it is being added only that step shows. Then comes who is in it: **People**, where the owner of the company
   adds somebody by email and gets a link to hand them. It says plainly that no email went out.

## Three ways to share

Owner, 2026-12-25: "there is an open mode in the settings that should open up everything you do. And there is
a QR code on each board where you can share the individual board. And there is a company in which you can share
what you know with a company or a group of people."

| Way | Shares | Where |
|---|---|---|
| **Open** | every board you have, with everyone on BeeZilla | the main privacy setting, in the gear |
| **QR code or link** | the one board in front of you, with whoever has it | Share board |
| **Company** | what you choose, with the people in it and nobody else | Share board; who is in it: the company, bottom left |

1. Each way works by itself. Sharing one board never needs Open, and choosing Open is a choice about everything.
2. Each asks first and says what will be seen, and by whom. Stopping works at once.
   The page behind a QR code shows the board's pictures, songs and videos themselves, not their file names, and
   never where a photo was taken (`src/lib/buzzy/plainMedia.ts`).
3. Lockdown stops all three.
   Each company has its own line in Share board, by its name; one never sees what another one is shown
   ([decision](decisions/a-company-is-who-you-share-with.md)).
4. Privacy is a setting, so its button does not belong on a board (owner, 2026-12-24: "that advocate button is
   going to the settings. So you choose your general setting. Then you can open up a particular board using the
   QR code or share the board button where the advocate button now is").

## To do, not built yet

- [ ] **All boards are multiplayer.** Anyone added to your company works on them with you (owner, 2026-12-24:
  "All boards have to be multiplayer, by the way. Anyone added to your company.").

## Miro's ways, used by default

From about 550 searches on Miro and node-based AI canvases (2026-11-18).

1. Corners, not clutter: tools in a slim column on the left; zoom, fit and the
   shortcut list bottom-right; the conversation on the right where nothing covers it.
2. Moving around: Space-drag, middle-drag, right-button drag (from anywhere, over a card too), the Hand tool (H) or a
   two-finger scroll pans — a scroll only once the board has been pressed; until then it
   scrolls the page past the board ([decision](decisions/the-wheel-scrolls-the-page-until-the-board-is-pressed.md)).
   Shift + scroll moves it sideways; the arrow keys move it when nothing is selected.
   Pinch or Ctrl/⌘ + scroll zooms at the cursor. Alt/Option + 1 (or Shift + 1) fits
   everything, Alt/Option + 2 (or Shift + 2) zooms to the selection, Ctrl/⌘ + 0 (or
   Shift + 0) is 100%. Undo and Redo are buttons at the front of the zoom bar too (on a
   phone, at the end of the tool row).
3. Selecting: click, Shift-click or Ctrl/⌘-click to add, drag on empty board to box-select
   everything the box touches, Ctrl/⌘ + A for all, Esc for none, Tab / Shift + Tab from card
   to card, Enter edits the selected card. Copy, cut and paste (Ctrl/⌘ + C / X / V; pictures,
   files, links and words from elsewhere paste too), Alt/Option + drag moves a copy,
   Alt/Option + an arrow puts a copy beside, Shift + drag keeps a move straight, Ctrl/⌘ + G
   groups in an area (Shift: takes it away), ] or Page Up / [ or Page Down for front and back.
   **The right button only moves the board; it never opens a menu**, held or clicked, on a card or beside it
   ([decision](decisions/the-right-button-only-moves-the-board.md)). What can be done with a card is behind the
   three dots in its own top-right corner, there all the time; zoomed out, where they would be too small to press, they
   come up as big as ever when you point at the card, and they are in the bar of what is chosen (on a phone always
   there). The menu key and Shift + F10 open it too. The board's own (paste,
   select all, fit) is behind the dots at the end of the zoom bar. Three dots are a thing's own menu everywhere; the
   gear is BeeZilla's settings. Like every pop-up the menu closes with a choice, its X or Esc, never on a press
   outside it, and it stays beside its card while the board moves.
4. A small floating bar over a selection holds what can be done with it — here
   Create recipe and Remove — and hides while you drag so it never blocks a neighbour.
5. Tools come in groups, the way Photoshop's do (owner, 2026-12-05;
   [decision](decisions/the-board-tools-come-in-groups.md)). The rail holds seven group
   buttons: Select (V), Move the board (H), Chat and writing (C), Agent (A, the agent face),
   Draw (D), Video (F), Attach a file (U). A small corner mark says a group has more tools.
   Pressing a group takes up the tool last used in it and opens a panel of all its options
   beside the rail. The options and their keys:
   - Select: Select (V), Rectangle area (M), Ellipse area (O, Shift for a circle), Lasso area (L).
   - Move the board: Hand (H, drags the board even over cards; Space does too), Zoom (Z; click
     zooms in, Alt/Option + click zooms out), Fit everything (Alt/Option + 1, done at once).
   - Chat and writing (2026-12-07, [decision](decisions/a-line-out-of-a-card-is-a-chat.md)): Chat (C),
     Note (N), Text (T, words with no card around them), Heading (Shift + T, a big title). A line
     let go on empty board makes a chat about the card it came from (a step or a note is one
     press away on it); ⌘-click (Ctrl-click) on empty board and a double-click on a card's dot
     make one too. A chat reads only what is joined to it.
   - Agent: Core identity (A), Who it serves (P), Skill (K), Browser skill (B, the globe),
     API skill (no key), End result (E; it was called "output", which said nothing).
   - Draw: pen, marker, eraser, line, arrow, rectangle, ellipse, words on the drawing.
   - Video: Make a video, Animate (a card of frames: Before and After, + adds a step, each
     frame drawn with the frame before showing underneath, or uploaded; it makes a looping
     GIF), Add a video file (all done at once).
   - Attach a file (U) opens the attach card as before.
   Each tool's own letter takes it up without opening the panel; F opens the Video panel and
   U opens Attach. The old "More nodes" button and its M key are gone. Undo/redo, duplicate
   (Ctrl/⌘ + D), arrow-key nudge. A window too short for one column puts the rail in two,
   so the last button is never below the edge.
   A group's options panel is a menu: it closes when an option is chosen, with its X, with
   Esc, when its group button is pressed again, or when the tool it gave is used on the
   board. It never closes on a click outside it (it holds nothing typed, but the house rule
   is the same everywhere: nothing closes on an outside click). The X is a button without
   words, so a small hexagon.
   The area tools (Rectangle, Ellipse, Lasso) mark an area with marching ants and show a
   small bar over it (Make a picture here, Merge the pictures (when it holds two or more), Select the cards inside, Draw
   here, Write here, Make an area, and an X). Esc or the X takes the mark away; an outside
   click does not.
6. Connect by dragging from a card's handle to another card; lines are curved.
7. A template comes from a selection ("Save as template"); in BeeZilla that is
   Create recipe, and Recipes runs it or puts it back on the board to change.
8. From node canvases (Freepik/Magnific Spaces, Flora, n8n): each step shows its own
   state while it runs; a saved chain runs again with new input; failures say why.

## Boxes and panels can be made bigger or smaller

Owner, 2026-11-22: "If I have a box like the conversation history, I could just grab the
side or the corner and grow the size of that so I can see it bigger if I want to. Make it
so." A design rule from now on, next to the pop-up rule that nothing closes on a click
outside it (only Esc or an X closes anything): every box or panel that holds something worth
reading can be dragged by a side or a corner. `public/buzzy/resize.js` does it, on every
page.

1. Any side or corner. The pointer says so, a line lights along the edge about to be
   grabbed, and the corner you can Tab to wears a small grip. A box is pulled by the sides
   that make sense for where it sits: a card on the Idea Board by all four sides and
   corners; a panel hanging from a corner (Feedback from the top right, History from the
   bottom right) by the sides that face into the page, so the corner it hangs from never
   moves.
2. The size a box opens at is where it starts, not a cap. Pull it past that, up to the
   window's edge (or the edge of the panel it sits in). It is never so small it can't be
   used (260 x 220 for the conversation) and never so big it leaves the window.
3. At any zoom. A card on the board changes by what the pointer moved, not by what the
   board's zoom turned it into.
4. Dragging is never the only way. Tab to the corner: the arrow keys change the size
   (Shift for bigger steps), Home puts it back. A double-click on a side or the corner
   puts it back. Esc, while dragging, takes the drag back, and that Esc is the drag's: it
   closes nothing.
5. It is remembered. The conversation card keeps its size in the card (saved with the
   board to the account, and in undo); the Idea Board's height and the panels' sizes are
   kept in this browser. A panel that folds up (Feedback) is its small self again and
   gets its size back when it unfolds.
6. A drag never closes, moves or selects anything else, and one that ends somewhere
   outside the box leaves it open.
7. The boxes today: the conversation (the card on the Idea Board), the Idea Board's height
   (by its bottom edge), History, the step editor, Feedback. Menus, tooltips and small
   forms (the AI key, the purchase confirmation, the privacy picker) are not boxes people
   need bigger; the rule is for what holds something to read or write. The 360 x 480 the
   conversation opens at, like the caps in the rules from the games, is where it starts.
8. A new box joins by saying so, with no code of its own:
   `data-bz-resize="e s se" data-bz-resize-anchor="start" data-bz-resize-key="agents"`
   (the sides to pull; how it sits: start = held by its left and top, end = by its right and
   bottom, center; the name its size is kept under; the list is at the top of resize.js).
   Whoever shows the box inside should let it take the room (flex: 1 on what holds the
   words). It is not finished until `scripts/probe-resizable-boxes.mjs` pulls it; copy one
   of its blocks. `scripts/test-resizable-boxes.ts` holds the sums and the manners (it runs
   in `test:ci`).

## Before you ship a screen

Answer yes to each, or fix it:

1. Is Talk to BeeZilla the one obvious first action?
2. Are six or fewer things visible before you scroll?
3. Does nothing cover anything else, on a laptop and at 390px wide?
4. Does every panel have a visible close or fold, and can it be dragged bigger or smaller
   by a side or a corner?
5. Does every key shortcut also have a button or a label?
6. Does every button have its icon, from the one icon file, and is every face a real brand
   expression?
7. Does music show a waveform wherever it appears?
8. Is the header (Talk to BeeZilla, the search, the row of places) on top of this
   page, with nothing above it but the face and name?
9. Can every thing on this page be dragged onto the Idea Board, with the grabbing
   hand on hover?
10. Does a fresh visit open folded, on a blank page?
11. Does a mode (Open, Advocate, Lockdown) show in its own colour, green, yellow, red,
    in every state?
12. Does everything that opens close only with its own X, Close or Esc, and keep what was
    typed when the page around it is pressed?
13. Can every box and panel be resized by a side or a corner?
14. Is every button the main or the lesser one, with no style of its own on the page, and is
    there at most one main one in a row?
15. Do pictures show, with their cut corners, wherever there is one to show?
16. Are buttons that are parts of one thing drawn as one connected row (`bz-chain`), and buttons that
    only stand side by side not?
17. Does it load a picture, sound or video from another website by itself? Then it goes through
    `public/buzzy/outside-media.js`, which loads nothing in Lockdown (or before the mode is
    known) and says whose picture it is instead. The address stays saved.
    `scripts/test-sweep-lockdown-outside-media.mjs` checks the board, its viewers and Code Monkey.
