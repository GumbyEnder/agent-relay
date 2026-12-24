/* board-share.js — the Share button on the Idea Board, and its window.
 *
 *   BeeZillaBoardShare.button(boardId)   the button, for the board's own row (voice-stage.js);
 *                                        boardId() says which board it stands on
 *   BeeZillaBoardShare.open(id)          opens the window;  .close()  closes it;  .isOpen()
 *
 * Owner, 2026-12-23: "we should probably change the board, because right now we have that button on
 * the board itself. That should probably be a fundamental setting, not on each board. We should allow
 * people to share individual boards instead of having advocate locked down and open on the board. Um,
 * that should be share with my share with my business, share with the world, share via link, those
 * should all be open."
 *
 * Three ways, each with how it stands now and one sentence of what it means. The server says both
 * (src/lib/buzzy/boardSharing.ts, GET and PUT /api/buzzy/board-sharing/<board>). Sharing asks first,
 * with the server's own question; stopping works at once. By link is the window that was already there
 * (page-share.js), not a second one.
 *
 * Nothing closes on a press outside it: only its X, Close, or Esc (owner's design rule). Words from
 * the server go in through textContent only.
 */
(function () {
  "use strict";
  if (window.BeeZillaBoardShare) return;

  var FOCUSABLE = "a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])";
  var MODE = { advocate: "Advocate", lockdown: "Lockdown", open: "Open" };
  var SHARE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5M5 13v8h14v-8"/></svg>';
  // Fixed drawings of our own: the only markup in this file.
  var WAYS = [
    { id: "business", name: "With my business", yes: "Yes, share it", ask: "Share with your business?",
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 4.5a3.5 3.5 0 0 1 0 6.5M17.5 14a4 4 0 0 1 4.5 4v2"/></svg>' },
    { id: "world", name: "With the world", yes: "Yes, share it", ask: "Share with the world?",
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>' },
    { id: "link", name: "By link",
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3.3-3.3a4.5 4.5 0 0 0-6.4-6.4L12 5.6M14 10a4.5 4.5 0 0 0-6.4 0l-3.3 3.3a4.5 4.5 0 0 0 6.4 6.4l1.3-1.3"/></svg>' },
  ];
  var session = null;

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function drawn(className, svg) { var s = make("span", className); s.innerHTML = svg; return s; }
  function button(label, className, onClick) {
    var b = make("button", "bsh-btn" + (className ? " " + className : ""), label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }
  function dayOf(v) {
    var d = v ? new Date(v) : null;
    if (!d || isNaN(d.getTime())) return "";
    try { return d.toLocaleDateString(undefined, { day: "numeric", month: "long" }); } catch (_) { return ""; }
  }

  // One request. Always resolves to { ok, status, data }.
  function api(method, board, body) {
    var init = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (body) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
    return fetch("/api/buzzy/board-sharing/" + encodeURIComponent(board), init).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (d) {
        return { ok: res.ok && !!d && d.ok === true, status: res.status, data: d || {} };
      });
    }).catch(function () { return { ok: false, status: 0, data: {} }; });
  }
  function trouble(res) {
    if (res.status === 401) return "Sign in first.";
    if (res.data && typeof res.data.error === "string" && res.data.error && res.status !== 404) return res.data.error;
    if (res.status === 404) return "This board isn't saved to your account yet. Try again in a moment.";
    return "BeeZilla could not be reached. Try again.";
  }

  function build(board) {
    var opener = document.activeElement;
    var back = make("div", "bsh-back bz-talk-own");
    var box = make("div", "bsh-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "bshTitle");
    box.tabIndex = -1;
    var head = make("div", "bsh-head");
    var title = make("h2", "bsh-title", "Share this board");
    title.id = "bshTitle";
    var x = make("button", "bsh-x", "✕");
    x.type = "button";
    x.setAttribute("aria-label", "Close");
    head.appendChild(title);
    head.appendChild(x);
    var body = make("div", "bsh-body");
    var status = make("p", "bsh-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    box.appendChild(head);
    box.appendChild(body);
    box.appendChild(status);
    back.appendChild(box);
    // A press on the dimmed page keeps the focus in the window. It never closes it.
    back.addEventListener("mousedown", function (e) { if (e.target === back) { e.preventDefault(); box.focus(); } });
    document.body.appendChild(back);

    var s = {
      board: board, box: box, body: body, title: title, now: null, asking: false,
      say: function (t) { status.textContent = t || ""; },
      close: function () {
        if (session !== s) return;
        session = null;
        document.removeEventListener("keydown", onKey, true);
        window.removeEventListener("bz:page", s.close);
        window.removeEventListener("popstate", s.close);
        if (back.parentNode) back.parentNode.removeChild(back);
        if (opener && opener.focus && document.contains(opener)) { try { opener.focus(); } catch (_) { /* best effort */ } }
      },
    };
    function onKey(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (s.asking) list(s); else s.close();   // Esc answers "Not now" first
        return;
      }
      if (e.key !== "Tab") return;
      var items = Array.prototype.slice.call(box.querySelectorAll(FOCUSABLE));
      if (!items.length) { e.preventDefault(); box.focus(); return; }
      var first = items[0], last = items[items.length - 1], at = document.activeElement;
      if (!box.contains(at)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && (at === first || at === box)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    }
    x.addEventListener("click", s.close);
    // On the document, so Esc still works after a press on the dimmed page.
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("bz:page", s.close);
    window.addEventListener("popstate", s.close);
    return s;
  }

  // How it stands, in a few words: "Off", "On since 23 December · 4 people".
  function stateOf(way, w, n) {
    if (!w.on) return "Off";
    if (w.all) return "On for all your boards";
    var day = dayOf(w.since);
    var words = day ? "On since " + day : "On";
    if (way.id === "business") words += " · " + n + (n === 1 ? " person" : " people");
    return words;
  }

  function list(s, focusOn) {
    s.asking = false;
    s.title.textContent = "Share this board";
    clear(s.body);
    var now = s.now;
    var ul = make("ul", "bsh-list");
    WAYS.forEach(function (way) {
      var w = now[way.id] || {};
      var li = make("li", "bsh-way" + (w.on ? " is-on" : ""));
      li.setAttribute("data-way", way.id);
      li.appendChild(drawn("bsh-ico", way.icon));
      var words = make("div", "bsh-words");
      words.appendChild(make("h3", "bsh-name", way.name));
      words.appendChild(make("p", "bsh-state", stateOf(way, w, Number(now.team) || 0)));
      words.appendChild(make("p", "bsh-says", w.says || ""));
      li.appendChild(words);
      var b = null;
      if (way.id === "link") {
        if (w.on || w.can) b = button(w.on ? "See the link" : "Make a link", w.on ? "" : "bsh-go", function () { link(s); });
      } else if (w.on && !w.all) b = button("Stop sharing", "bsh-stop", function () { change(s, way, false); });
      else if (!w.on && w.can) b = button("Share", "bsh-go", function () { ask(s, way); });
      if (b) {
        // Read out alone, "Share" says too little.
        b.setAttribute("aria-label", b.textContent + ": " + way.name.toLowerCase());
        li.appendChild(b);
        if (focusOn === way.id) focusOn = b;
      }
      ul.appendChild(li);
    });
    s.body.appendChild(ul);
    var foot = make("p", "bsh-main");
    foot.appendChild(make("span", "", "Your main setting is " + (MODE[now.mode] || "Advocate") + ". "));
    var a = make("a", "bsh-link", "Privacy and approvals");
    a.href = "/buzzy/privacy";
    foot.appendChild(a);
    s.body.appendChild(foot);
    if (focusOn && focusOn.focus) focusOn.focus(); else s.box.focus();
  }

  function ask(s, way) {
    s.asking = true;
    s.say("");
    s.title.textContent = way.ask;
    clear(s.body);
    s.body.appendChild(make("p", "bsh-ask", s.now[way.id].ask || ""));
    var row = make("div", "bsh-row");
    var yes = button(way.yes, "bsh-go", function () { change(s, way, true); });
    var no = button("Not now", "", function () { list(s, way.id); });
    row.appendChild(yes);
    row.appendChild(no);
    s.body.appendChild(row);
    no.focus();
  }

  function change(s, way, on) {
    Array.prototype.forEach.call(s.body.querySelectorAll("button"), function (b) { b.disabled = true; });
    s.say(on ? "Sharing…" : "Stopping…");
    var body = {};
    body[way.id] = on;
    if (on) body.confirm = true;
    api("PUT", s.board, body).then(function (res) {
      if (session !== s) return;
      if (res.ok) {
        s.now = res.data;
        list(s, way.id);
        if (window.BeeZillaPrivacyNotes) window.BeeZillaPrivacyNotes.refresh();   // the note beside the board says the same
        s.say(on ? "Shared " + way.name.toLowerCase() + "." : "Stopped. Nobody new can see it that way.");
        return;
      }
      // Never show it as off when it may still be on.
      var why = trouble(res);
      api("GET", s.board).then(function (again) {
        if (session !== s) return;
        if (again.ok) s.now = again.data;
        list(s, way.id);
        s.say(on ? "Not shared. " + why : "That didn't work, so it may still be shared. " + why);
      });
    });
  }

  function link(s) {
    if (!window.BeeZillaPageShare) { s.say("That window didn't load. Refresh the page and try again."); return; }
    s.close();
    window.BeeZillaPageShare.open("copy");
  }

  function open(board) {
    if (session) return;
    var s = build(board || "talk");
    session = s;
    s.body.appendChild(make("p", "bsh-ask", "Looking at how this board is shared…"));
    s.box.focus();
    load(s);
  }
  function load(s) {
    api("GET", s.board).then(function (res) {
      if (session !== s) return;
      if (res.ok) { s.now = res.data; s.say(""); list(s); return; }
      clear(s.body);
      s.body.appendChild(make("p", "bsh-ask", trouble(res)));
      var row = make("div", "bsh-row");
      var again = button("Try again", "bsh-go", function () { s.say("Trying again…"); load(s); });
      row.appendChild(again);
      row.appendChild(button("Close", "", s.close));
      s.body.appendChild(row);
      s.say("");
      again.focus();
    });
  }

  window.BeeZillaBoardShare = {
    button: function (boardId) {
      var b = make("button", "wb-btn wb-share");
      b.type = "button";
      b.innerHTML = SHARE;
      b.appendChild(make("span", "", "Share"));
      b.title = "Share this board with your business, with the world, or by link";
      b.setAttribute("aria-haspopup", "dialog");
      b.addEventListener("click", function () { open(typeof boardId === "function" ? boardId() : boardId); });
      return b;
    },
    open: open,
    close: function () { if (session) session.close(); },
    isOpen: function () { return !!session; },
  };
})();
