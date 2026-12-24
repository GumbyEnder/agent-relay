/**
 * Privacy notes on the page: at the side of the Idea Board.
 *
 * Owner, 2026-12-23 (issue #874): "we inform them when we think something they're doing is probably bad
 * for their privacy. But we don't hinder them. Just like on the board, we have that how it works on the
 * left side. We would have a red line that goes to, here's a warning… It's just a passive background
 * notification."
 *
 * The server says what the notes are (src/lib/buzzy/privacyNotes.ts). This file shows them:
 *   - on the board: a small card to the left of the Chat card, with a red line to it. It is NOT one of the
 *     board's cards. So it can't be saved or shared with the board, selected, joined to a step or put in a
 *     recipe, BeeZilla is never told about it, and undo never brings it back. It steps aside for every
 *     card and goes where the Chat card goes;
 *   - where there is no room beside the Chat card (a phone): one line at the top of the Chat card, which
 *     opens.
 * The card starts under the "How it works" word at the Chat card's top corner and never reaches lower than
 * the Chat card: its words scroll, its buttons stay under them, so the last one is in sight wherever the
 * Chat card is. Where two don't fit so, the second comes after the first one's Got it.
 * Once is once: the server is told when a note has been on the screen (shown), and doesn't send it again the
 * next time a board opens. The one on the screen stays there until Got it or until the board closes.
 * Nowhere else: the note about an AI company "we would have once… after the first conversation" (owner), so
 * the AI key window only says that it will be here.
 * It asks when the board opens, after a reply and when the mode changes; nothing runs in between.
 *
 * window.BeeZillaPrivacyNotes = {
 *   mount(board)       the board on screen (whiteboard.js) → { place, reach, refresh, destroy }
 *   refresh()          something may have changed: ask again
 * }
 */
(function () {
  "use strict";

  var API = "/api/buzzy/privacy-notes";
  var SVGNS = "http://www.w3.org/2000/svg";
  var WIDE = 280;       // the card (privacy-notes.css has the same width)
  var GAP = 64;         // between it and the Chat card: the red line's room
  var HEAD = 44;        // under the word on How it works' line, which stands at the Chat card's top corner
  var PAIR = 350;       // two notes at their smallest (privacy-notes.css: 168 each)
  var ICONS = {
    shield: "M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z",
    down: "M6 9l6 6 6-6",
  };
  var live = null;      // the notes of the board on screen
  var count = 0;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svgEl(tag, attrs, into) {
    var n = document.createElementNS(SVGNS, tag);
    Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (into) into.appendChild(n);
    return n;
  }
  function icon(name) {
    var s = svgEl("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", "class": "bz-pn-ico bz-pn-ico-" + name });
    svgEl("path", { d: ICONS[name] }, s);
    return s;
  }
  function button(cls, text) {
    var b = el("button", cls);
    b.type = "button";
    b.appendChild(el("span", null, text));
    return b;
  }

  // One note: what it is, the sentence, and how to make it private, which opens in place.
  // `on`: { open, toggled(open), gotIt() }; without gotIt there is no Got it.
  function noteCard(note, on) {
    var box = el("section", "bz-pn");
    var fixId = "bzPnFix" + (++count);
    box.setAttribute("role", "note");
    box.setAttribute("aria-label", "Privacy note: " + note.title);
    var kind = el("p", "bz-pn-kind");
    kind.appendChild(icon("shield"));
    kind.appendChild(el("span", null, "Privacy note"));
    box.appendChild(kind);
    box.appendChild(el("p", "bz-pn-title", note.title));
    // What can be long scrolls by itself, and the buttons stay under it.
    var text = el("div", "bz-pn-text");
    text.appendChild(el("p", "bz-pn-body", note.body));
    text.addEventListener("wheel", function (e) {
      if (!e.ctrlKey && !e.metaKey && text.scrollHeight > text.clientHeight + 1) e.stopPropagation();
    }, { passive: true });
    box.appendChild(text);
    var foot = el("div", "bz-pn-foot");
    box.appendChild(foot);
    if (note.fix) {
      var how = button("bz-pn-how", "How to make it private");
      how.appendChild(icon("down"));
      how.setAttribute("aria-controls", fixId);
      var fix = el("div", "bz-pn-fix");
      fix.id = fixId;
      String(note.fix).split("\n").forEach(function (line) { if (line.trim()) fix.appendChild(el("p", null, line)); });
      // Only a page of ours or a secure web page: nothing else is ever a link here.
      if (note.more && /^(?:\/buzzy\/|https:\/\/)/.test(String(note.more.href))) {
        var a = el("a", "bz-pn-more", note.more.label);
        a.href = note.more.href;
        if (/^https:/.test(a.getAttribute("href"))) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
        fix.appendChild(a);
      }
      var show = function (open) {
        fix.hidden = !open;
        how.setAttribute("aria-expanded", open ? "true" : "false");
      };
      show(!!on.open);
      how.addEventListener("click", function () {
        show(fix.hidden);
        if (on.toggled) on.toggled(!fix.hidden);
        text.scrollTop = fix.hidden ? 0 : fix.offsetTop - text.offsetTop;
      });
      text.appendChild(fix);
      foot.appendChild(how);
    }
    if (on.gotIt) {
      var ok = button("bz-pn-ok", "Got it");
      ok.addEventListener("click", on.gotIt);
      foot.appendChild(ok);
    }
    return box;
  }

  function mount(board) {
    var notes = [];
    var opened = {};        // id → its "how" is open: kept when the note is drawn again
    var lineOpen = false;   // the one line on a phone has been opened
    var met = {};           // id → brought into sight once already
    var told = {};          // the server knows it was on the screen
    var gone = {};          // Got it was pressed here, whatever comes back meanwhile
    var over = false;
    var asking = false, askAgain = false, timer = 0;
    var thin = false;       // no room beside the Chat card
    var low = false;        // room beside it for one note at a time
    var at = { x: 0, y: 0 };

    var stack = el("div", "bz-pn-stack");
    stack.setAttribute("aria-live", "polite");
    var arrow = "bzPnArrow" + (++count);
    var lines = svgEl("svg", { "class": "wb-links bz-pn-lines", width: "1", height: "1", "aria-hidden": "true" });
    var tip = svgEl("marker", { id: arrow, viewBox: "0 0 10 10", refX: "8.5", refY: "5", markerWidth: "9", markerHeight: "9", markerUnits: "userSpaceOnUse", orient: "auto" }, svgEl("defs", {}, lines));
    svgEl("path", { d: "M0,0 L10,5 L0,10 z", "class": "bz-pn-tip" }, tip);
    var strip = el("div", "bz-pn-strip");
    // Over the board's own lines, so none is drawn through a note's words, and under its cards: if something
    // ever lands on a note, the card is what is seen.
    var wires = Array.prototype.filter.call(board.world.children, function (n) { return n.getAttribute("class") === "wb-links"; })[0];
    board.world.insertBefore(stack, (wires && wires.nextSibling) || board.world.firstChild);
    board.world.insertBefore(lines, stack);

    // Its presses and keys are its own: the board under it starts no box selection, picks no tool and
    // removes no card. The hand, the zoom and the area tools work from anywhere on the board, so from the
    // note too, except on its buttons.
    [stack, strip].forEach(function (n) {
      n.addEventListener("pointerdown", function (e) {
        var pressed = e.target && e.target.closest && e.target.closest("button, a");
        if (!pressed && (e.button === 1 || /\bwb-(?:hand|zoomtool|areatool)\b/.test(board.canvas.className))) return;
        e.stopPropagation();
      });
      ["dblclick", "contextmenu"].forEach(function (kind) { n.addEventListener(kind, function (e) { e.stopPropagation(); }); });
      n.addEventListener("keydown", function (e) {
        if (e.key === " " || e.key === "Enter" || e.key === "Delete" || e.key === "Backspace") e.stopPropagation();
      });
    });
    // The opened line scrolls by itself, like the conversation under it (a pinch still zooms the board).
    strip.addEventListener("wheel", function (e) { if (!e.ctrlKey && !e.metaKey) e.stopPropagation(); }, { passive: true });

    /** The ones there is room for now. */
    function drawn() { return low && !thin ? notes.slice(0, 1) : notes; }
    function tell(note, what) {
      return fetch(API + "/" + encodeURIComponent(note.id) + "/" + what, {
        method: "POST", credentials: "same-origin", keepalive: true,
        headers: { "content-type": "application/json" }, body: JSON.stringify({ session: board.id }),
      });
    }
    // It has been said when it was on the screen: its middle (on a phone, its line) in what is seen of the board.
    function said() {
      if (document.visibilityState === "hidden") return;
      var fresh = drawn().filter(function (n) { return !told[n.id + " " + n.at]; });
      if (!fresh.length) return;
      if (!thin) {
        var see = board.room(), middle = (at.x + WIDE / 2) * board.view.z + board.view.x;
        if (middle < see.x || middle > see.x + see.w) return;
      }
      fresh.forEach(function (n) {
        var one = n.id + " " + n.at;
        told[one] = true;
        tell(n, "shown").catch(function () { told[one] = false; });
      });
    }

    function gotIt(note) {
      gone[note.id + " " + note.at] = true;
      notes = notes.filter(function (n) { return n !== note; });
      draw();
      place();
      board.canvas.focus({ preventScroll: true });
      tell(note, "gone").catch(function () { /* the server has it as shown, so it is said no more either way */ });
    }

    function draw() {
      stack.textContent = "";
      strip.textContent = "";
      Array.prototype.slice.call(lines.querySelectorAll(".bz-pn-line")).forEach(function (p) { p.remove(); });
      if (!notes.length) { strip.remove(); lineOpen = false; return; }
      var cards = drawn().map(function (n) {
        return noteCard(n, {
          open: opened[n.id],
          toggled: function (open) { opened[n.id] = open; place(); },
          gotIt: function () { gotIt(n); },
        });
      });
      if (!thin) { cards.forEach(function (c) { stack.appendChild(c); }); return; }
      var one = notes.length === 1;
      var bar = button("bz-pn-bar", one ? "Privacy note: " + notes[0].title : notes.length + " privacy notes");
      bar.insertBefore(icon("shield"), bar.firstChild);
      bar.appendChild(icon("down"));
      var panel = el("div", "bz-pn-panel" + (one ? " bz-pn-one" : ""));
      panel.id = "bzPnPanel" + (++count);
      bar.setAttribute("aria-controls", panel.id);
      cards.forEach(function (c) { panel.appendChild(c); });
      var show = function () { panel.hidden = !lineOpen; bar.setAttribute("aria-expanded", lineOpen ? "true" : "false"); };
      show();
      bar.addEventListener("click", function () { lineOpen = !lineOpen; show(); });
      strip.appendChild(bar);
      strip.appendChild(panel);
    }

    // Beside the Chat card, wherever that is now. Called whenever the board draws its lines.
    function place() {
      if (over) return;
      var chat = notes.length ? board.chat() : null;
      var here = !!(chat && chat.node.offsetWidth);
      stack.hidden = !here;
      lines.style.display = here ? "" : "none";
      if (!here) { strip.remove(); return; }
      var w = chat.node.offsetWidth, h = chat.node.offsetHeight;
      var narrow = board.phone() || board.canvas.clientWidth < WIDE + GAP + w + 110;
      var short = h - HEAD < PAIR;
      if (narrow !== thin || short !== low) { thin = narrow; low = short; draw(); }
      if (thin) {
        // Under the bar that moves the card, over the conversation.
        if (strip.parentNode !== chat.node) chat.node.insertBefore(strip, chat.node.children[1] || null);
        said();
        return;
      }
      strip.remove();
      stack.style.maxHeight = h - HEAD + "px";
      at = board.spot(chat.card.x - GAP - WIDE, chat.card.y + HEAD, WIDE, stack.offsetHeight);
      stack.style.left = at.x + "px";
      stack.style.top = at.y + "px";
      var paths = lines.querySelectorAll(".bz-pn-line");
      Array.prototype.forEach.call(stack.children, function (card, i) {
        var p = paths[i] || svgEl("path", { "class": "bz-pn-line", "marker-end": "url(#" + arrow + ")" }, lines);
        var to = { x: at.x + WIDE + 1, y: at.y + card.offsetTop + Math.min(card.offsetHeight / 2, 60) };
        var from = { x: chat.card.x, y: Math.max(chat.card.y + 20, Math.min(chat.card.y + h - 20, to.y)) };
        var bend = (from.x - to.x) / 2;
        p.setAttribute("d", "M" + from.x + "," + from.y + " C" + (from.x - bend) + "," + from.y + " " + (to.x + bend) + "," + to.y + " " + to.x + "," + to.y);
      });
      said();
    }

    // What BeeZilla puts on the board is brought into sight by moving the board just enough, unless the
    // person is moving it (whiteboard.js reveal). The same for a note, once, and only while the Chat card is
    // what they are looking at; the Chat card is never pushed out of sight for it.
    function bring() {
      var fresh = notes.filter(function (n) { return !met[n.id]; });
      var chat = fresh.length && !thin && !stack.hidden && !board.busy() ? board.chat() : null;
      if (!chat) return;
      var see = board.room(), z = board.view.z;
      var left = chat.card.x * z + board.view.x, right = left + chat.node.offsetWidth * z;
      if (right < see.x || left > see.x + see.w) return;
      fresh.forEach(function (n) { met[n.id] = true; });
      var need = see.x - (at.x * z + board.view.x), most = see.x + see.w - right;
      if (need > 0 && most > 0) board.pan(Math.min(need, most));
    }

    function take(list) {
      var next = list.filter(function (n) { return n && n.id && n.title && !gone[n.id + " " + n.at]; });
      if (JSON.stringify(next) !== JSON.stringify(notes)) { notes = next; draw(); }
      place();
      bring();
    }
    function ask() {
      if (over) return;
      if (asking) { askAgain = true; return; }
      asking = true;
      var showing = notes.map(function (n) { return n.id; }).join(",");
      fetch(API + "?session=" + encodeURIComponent(board.id) + (showing ? "&showing=" + encodeURIComponent(showing) : ""), { credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { if (!over && j && Array.isArray(j.notes)) take(j.notes); })
        .catch(function () { /* passive: nothing is said, and it is asked again at the next reply */ })
        .then(function () {
          asking = false;
          if (askAgain) { askAgain = false; ask(); }
        });
    }
    function refresh(wait) {
      clearTimeout(timer);
      timer = setTimeout(ask, wait || 0);
    }
    // The page says the mode changed before the account has saved it (privacy.js): what can't be true any
    // more goes at once, and the rest is asked once the change has had time to arrive.
    function onMode(e) {
      var mode = (e && e.detail && e.detail.mode) || "";
      take(notes.filter(function (n) { return !(n.id === "open" && mode !== "open") && !(n.id === "outside-ai" && mode !== "lockdown"); }));
      refresh(1200);
    }
    window.addEventListener("bz:privacy", onMode);
    // The note grows when it opens, and a narrower window has no room beside the Chat card.
    var sizes = window.ResizeObserver ? new ResizeObserver(function () { place(); }) : null;
    if (sizes) { sizes.observe(stack); sizes.observe(board.canvas); }

    var me = {
      place: place,
      /** Fit everything keeps the note in sight: it widens `b` ({ x1, y1, x2, y2 }, in board units). */
      reach: function (b) {
        if (thin || stack.hidden || !notes.length) return;
        b.x1 = Math.min(b.x1, at.x);
        b.y1 = Math.min(b.y1, at.y);
        b.x2 = Math.max(b.x2, at.x + WIDE);
        b.y2 = Math.max(b.y2, at.y + stack.offsetHeight);
      },
      refresh: refresh,
      destroy: function () {
        over = true;
        clearTimeout(timer);
        window.removeEventListener("bz:privacy", onMode);
        if (sizes) sizes.disconnect();
        [stack, lines, strip].forEach(function (n) { n.remove(); });
        if (live === me) live = null;
      },
    };
    live = me;
    refresh();
    return me;
  }

  window.BeeZillaPrivacyNotes = {
    mount: mount,
    // A moment after the reply, so the answer is what they see first.
    refresh: function () { if (live) live.refresh(600); },
  };
})();
