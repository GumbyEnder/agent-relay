/* board-share.js — the Share button on the Idea Board, and its window.
 *
 *   BeeZillaBoardShare.button(boardId)   the button, for the board's own row (voice-stage.js);
 *                                        boardId() says which board it stands on
 *   BeeZillaBoardShare.open(id)          opens the window;  .close()  closes it;  .isOpen()
 *
 * Decided 2026-12-23: the privacy mode is one setting for the whole account and is not on the board. What
 * a board has is a way to share that one board, in Advocate as well as in Open.
 *
 * By QR code or link, with a company, with everyone (owner, 2026-12-25: "there is a QR code on each board where
 * you can share the individual board. And there is a company in which you can share what you know with a company or
 * a group of people"). Each has how it stands now and one sentence of what it means. The server says both
 * (src/lib/buzzy/boardSharing.ts, GET and PUT /api/buzzy/board-sharing/<board>). Sharing asks first,
 * with the server's own question; stopping works at once. The QR code is the window that was already there
 * (page-share.js), and who is in a company is the company's own window (companies.js).
 *
 * Nothing closes on a press outside it: only its X, Close, or Esc (docs/BEEZILLA-SCREEN-RULES.md).
 * Words from the server go in through textContent only.
 */
(function () {
  "use strict";
  if (window.BeeZillaBoardShare) return;

  var FOCUSABLE = "a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])";
  var MODE = { advocate: "Advocate", lockdown: "Lockdown", open: "Open" };
  // Fixed drawings of our own: the only markup in this file.
  var DRAWN = {
    link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM6.5 6.5v.01M17.5 6.5v.01M6.5 17.5v.01M14 14h3v3h-3zM21 14v3M17 21h-3M21 21v-1"/></svg>',
    company: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 21V5l9-2v18M13 9h7v12M2 21h20M8 8v.01M8 12v.01M8 16v.01M16.5 13v.01M16.5 17v.01"/></svg>',
    business: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 4.5a3.5 3.5 0 0 1 0 6.5M17.5 14a4 4 0 0 1 4.5 4v2"/></svg>',
    world: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>',
  };
  // The ways as they are now: a line for each company, and one that leads to making the first. The team account
  // (people who work inside the account) is a way of its own only for somebody who has one.
  function waysOf(now) {
    var companies = Array.isArray(now.companies) ? now.companies : [];
    var ways = [{ id: "link", kind: "link", name: "By QR code or link", now: now.link }];
    companies.forEach(function (c) {
      ways.push({ id: "company:" + c.id, kind: "company", company: c.id, name: "With " + c.name, ask: "Share with " + c.name + "?", now: c, people: Number(c.people) || 0, waiting: Number(c.waiting) || 0 });
    });
    if (!companies.length) ways.push({ id: "company", kind: "company", name: "With a company or group", now: { on: false, can: false, says: "Give the group a name, then add the people in it." } });
    var team = Number(now.team) || 0;
    if (team || (now.business && now.business.on)) ways.push({ id: "business", kind: "business", name: "With my team", ask: "Share with your team?", now: now.business, people: team });
    ways.push({ id: "world", kind: "world", name: "With the world", ask: "Share with the world?", now: now.world });
    return ways;
  }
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

  // How it stands, in a few words: "Off", "On since 23 December · 4 people, 1 not joined yet".
  function stateOf(way, w) {
    if (w.all) return "On for all your boards";
    var day = dayOf(w.since);
    var words = !w.on ? "Off" : day ? "On since " + day : "On";
    if (way.people || way.waiting) {
      words += " · " + way.people + (way.people === 1 ? " person" : " people") + (way.waiting ? ", " + way.waiting + " not joined yet" : "");
    }
    return words;
  }

  function list(s, focusOn) {
    s.asking = false;
    s.title.textContent = "Share this board";
    clear(s.body);
    var now = s.now;
    var ul = make("ul", "bsh-list");
    waysOf(now).forEach(function (way) {
      var w = way.now || {};
      var li = make("li", "bsh-way" + (w.on ? " is-on" : ""));
      li.setAttribute("data-way", way.id);
      li.appendChild(drawn("bsh-ico", DRAWN[way.kind]));
      var words = make("div", "bsh-words");
      words.appendChild(make("h3", "bsh-name", way.name));
      words.appendChild(make("p", "bsh-state", stateOf(way, w)));
      words.appendChild(make("p", "bsh-says", w.says || ""));
      li.appendChild(words);
      var b = null;
      if (way.kind === "link") {
        if (w.on || w.can) { b = button("QR code", w.on ? "" : "primary bsh-go", function () { link(s); }); b.setAttribute("data-bz-icon", "qr"); }
      } else if (w.on && !w.all) b = button("Stop sharing", "bsh-stop", function () { change(s, way, false); });
      else if (!w.on && w.can) b = button("Share", "primary bsh-go", function () { ask(s, way); });
      else if (way.kind === "company" && !way.people && !way.waiting && now.mode !== "lockdown") {
        b = button(way.company ? "Add people" : "Add company", "", function () { company(s, way.company); });
      }
      if (b) {
        // Read out alone, "Share" says too little.
        b.setAttribute("aria-label", b.textContent + ": " + way.name.charAt(0).toLowerCase() + way.name.slice(1));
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
    s.body.appendChild(make("p", "bsh-ask", (way.now && way.now.ask) || ""));
    var row = make("div", "bsh-row");
    var yes = button("Yes, share it", "primary bsh-go", function () { change(s, way, true); });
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
    if (way.company) { body.company = way.company; body.on = on; } else body[way.id] = on;
    if (on) body.confirm = true;
    api("PUT", s.board, body).then(function (res) {
      if (session !== s) return;
      if (res.ok) {
        s.now = res.data;
        list(s, way.id);
        if (window.BeeZillaPrivacyNotes) window.BeeZillaPrivacyNotes.refresh();   // the note beside the board says the same
        s.say(on ? "Shared " + way.name.charAt(0).toLowerCase() + way.name.slice(1) + "." : "Stopped. Nobody new can see it that way.");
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
    window.BeeZillaPageShare.open("qr");
  }
  // Who is in a company is said and changed in its own window, at the bottom left (companies.js).
  function company(s, id) {
    var co = window.BZCompanies;
    if (!co || !co.openPeople) { s.say("That window didn't load. Refresh the page and try again."); return; }
    s.close();
    if (id) co.openPeople(null, id); else co.openAdd();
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
      var again = button("Try again", "primary bsh-go", function () { s.say("Trying again…"); load(s); });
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
      b.setAttribute("data-bz-icon", "share");
      b.appendChild(make("span", "", "Share"));
      b.title = "Share this board by QR code or link, with a company, or with the world";
      b.setAttribute("aria-haspopup", "dialog");
      b.addEventListener("click", function () { open(typeof boardId === "function" ? boardId() : boardId); });
      return b;
    },
    open: open,
    close: function () { if (session) session.close(); },
    isOpen: function () { return !!session; },
  };
})();
