# One button, hard-edged icons, panels with two corners cut

**Date:** 2026-12-23 · **Status:** decided

**Owner's words:** "And the talk, library, video books buttons have to be proper buttons. We've got to
have like one way of having a button. We have like 19 different types of buttons on the screen. And that
one way has got to be the only way. I think the feedback button has the right size and shape. And the
talk to beezilla button has the right gradient. Let's just do that across the board. I think that makes
it nice and easy. Every button is like that. And then new conversation would be the lesser button. And
having a little emoji on the side is just going to be standard across the board. The emojis have to have
hard edges, though, kind of like everything else, where possible. No rounded stuff if we can avoid it.
For a hand icon, probably we'll need, or like a zoom icon. … And make that just generally across the
board a design system here. So we have the main button, the lesser button. It's also with the
start/input, agent/setup. Those things got to have edge cuts, kind of like we have on nevergamealone.com,
in order to fit the greater whole with that sci-fi theme. Edge cuts as in a panel edge cut, not a full
send to agent button, not like that, but like the top left corner and the bottom right corner are cut.
They're not just cut off, but the actual line, the box around it follows that cut, so it looks like it's
bespoke. The mermaid button looks like it has a thick outside. … The edge cuts need to be in the library
as well."

**Before:** a real browser found 88 different looks of a button over 25 pages (19 on Orchestrate alone).
Most pages styled their own.

**Decision:** three parts, and nothing else.

| Part | What it is | How you ask for it |
|---|---|---|
| **Main button** | the Feedback button's size and shape, filled flat | `class="primary"` |
| **Lesser button** | the same button, dark, one thin line, its words in the accent (New conversation) | nothing: every `<button>` is one |
| **Panel** | a box with its top left and bottom right corners cut, its line following the cut | its class goes in the list "Panels" in `shapes.css` |

1. **One place draws buttons:** `public/buzzy/buttons.css`. It overrules a page's own styling, so a colour,
   height, padding or font for a button in a page's sheet does nothing. A page only places its buttons. What
   is no button (a word in the menu, a row of a list, a colour to pick) is named in the list "Not buttons".
2. **One height:** 32px (`--btn-h`), 44px on a phone or touch screen. A narrow place may set a smaller icon,
   gap or margin (`--btn-icon`, `--btn-gap`, `--btn-room`), never a colour. A page's own row of tools
   (`class="bz-swipe"`) is one line you swipe on a phone, its main button first: Orchestrate's tools stood on
   eight rows and left half the screen for the work. A pressed button gives a little (`scale`, never a
   `transform`, which moved "Show them" out from under the finger).
3. **Main or lesser says what it is, not how important a page thinks it is.** The one thing you most likely
   came to press is the main one; so is a choice that is on. Everything else is lesser.
4. **Every button has an icon in front of its words.** `buttons.js` finds it from the words ("Save" the disk,
   "Delete" the bin), so a new button has one without anyone thinking of it; `data-bz-icon="save"` names it.
   A button without words is the same button as a small hexagon. A link that is pressed like a button is one too:
   `class="btn-secondary"` or `class="primary"`, never a line and padding of its own.
5. **Icons have hard edges.** `public/buzzy/icons/bz-icons.svg`: straight lines, sharp corners, a hexagon where
   others draw a circle. Four are round because they draw something round: the hand (twice), the ellipse and
   the rounded rectangle. After a change there, run `node scripts/build-icons.mjs`.
6. **A meaning keeps its colour:** the privacy modes stay green, yellow and red, and what throws something away
   has red words. Under the pointer a filled button takes a white line and a lesser one lights up: never another
   yellow.
7. **Panels** are the Library's cards, Orchestrate's steps, the windows that open over a page, the Idea Board
   with its bars, menus and cards, and what comes up while you work: what is said in a conversation, a finished
   file, a question, a warning, Code Monkey's steps. A box whose picture runs to its edge uses `.bz-cut-box`; a
   picture by itself `.bz-cut`. A box made by a script is missed easily: look at the page while it is used.
8. **A colour to pick** is the same small hexagon. The chosen one has a white line with a dark one inside it, so
   that it shows on white and on yellow too.

`settings.html` keeps its own button styles as well: the desktop app opens that page by itself, without the
shared sheets.

**In the code:** `public/buzzy/buttons.css`, `buttons.js`, `icons.css` (made by `scripts/build-icons.mjs`),
`shapes.css`; `src/lib/buzzy/pages.nitro.ts` puts them on every page but the two public ones (a shared page and
an invitation). Guarded by `scripts/test-buttons.mjs` (the sheet, the icons, the words), `scripts/test-one-style.mjs`
(no page draws its own) and `scripts/probe-one-button.mjs`, which looks at every button on 23 pages, on a wide
screen, a phone and a small phone, for its look and for anything that cuts it off.

**Supersedes:** the 40px and 44px buttons of the Talk bar and the board, and each page's own button styles.

## 24 December 2026: flat again

The owner: "I've decided that I'm wrong about the gradients. I think everything should go back to being flat,
except for the talk to beezilla or talk to code monkey or whatever button. It's just a special highlight for
that button, I think." So the gradient belongs to the Talk button alone (`calm.css`, `agents.css`); every
other filled button is one flat colour (`--btn-main` in `buttons.css`). `scripts/test-buttons.mjs` holds it.
