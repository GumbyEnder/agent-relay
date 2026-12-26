# The right button only moves the board; a card's menu is behind its three dots

**Date:** 2026-12-25 · **Status:** decided

**Owner's words:** "Every time I use the trackpad and I use the right mouse button to scroll through, when I let go, it
opens a menu. You should only open a menu maybe there should be a gear icon or something on the actual cards, but not
when right-clicking. You can't right-click, because you need the right-click to move. Figure out how other people do this."

**Why it happened:** the board opened its menu on a right-click that hadn't moved, and on the browser's own "a menu,
please" (`contextmenu`) unless a right press was under way. Windows sends that word only after the button is let go, so
there the menu came up after every move. Over the conversation the right button didn't move the board at all, and the
browser's own menu opened.

**What others do** (about 2,000 searches by two researchers, 37 products; the main sources opened again by hand):
- Miro, FigJam, tldraw, Mural, Lucidspark, Heptabase and draw.io move with the right button too, and most keep a menu on
  a right-click that doesn't move. Their users complain about the same thing. For people who aren't technical, one button
  with two meanings is one too many: here it has one.
- A card's own actions are behind three dots, mostly in its top-right corner (Slashspace's header, ClickUp, Miro's bar,
  Mural). Three dots are what people know as "more about this" (Nielsen Norman Group, 2025); a gear means settings, and in
  BeeZilla it already is the settings. So: dots, not a gear.
- A button that only shows under the pointer is missed by people on touch screens, with a keyboard or a screen reader.

**Decided:**
1. The right button moves the board from anywhere on it: cards, the conversation, players, links. Held or clicked, it opens
   no menu and chooses no card. On a Mac, Control + click is the same. Only the box someone is writing in keeps the
   browser's own menu (spelling, paste).
2. Every card has three dots in its top-right corner, always there. Zoomed out, where they would be too small to press, they
   come up beside the ×, as big as ever, when the card is pointed at, and they are in the bar of whatever is chosen: one card
   or several. On a phone they are always in that bar.
3. The menu key, Shift + F10 and a finger held on a card open the same menu; the keys go back to where they were.
4. The empty board's actions: the tools on the left put things down; paste, select all and fit are behind the dots at the
   end of the zoom bar.

**In the code:** `public/buzzy/whiteboard.js` (`isRight`, `rightPan`, `noRightMenu`, `cardButton`, `openMenu`), `.wb-cardmenu`
in `whiteboard.css`; checked by `scripts/test-board-chat.ts` and in a browser by `scripts/probe-board-right-button.mjs`.

**Sources:** [Chromium shows the menu on mouse up on Windows](https://chromium.googlesource.com/chromium/src/+/01ecd4a596741c759837a313e945cbf78150db3f/third_party/blink/renderer/core/frame/web_frame_widget_impl.cc#776) ·
[the same in Firefox's tracker](https://bugzilla.mozilla.org/show_bug.cgi?id=1770671) ·
[tldraw 5.0: right-drag moves the board](https://tldraw.dev/releases/v5.0.0) ·
[Excalidraw, September 2026](https://github.com/excalidraw/excalidraw/pull/12110) ·
[Slashspace: More in a card's header](https://www.slashspace.ai/docs/nodes/text-node) ·
[Nielsen Norman Group on menus behind dots](https://www.nngroup.com/articles/contextual-menus-guidelines/) ·
[WCAG 2.2, target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum)
