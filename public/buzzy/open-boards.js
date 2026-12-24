/* open-boards.js — boards people share openly, and what you can do with them.
 *
 *   BeeZillaOpenBoards.mount(el)  ->  { refresh(), destroy() }
 *
 * Owner, 2026-11-28: "Advocacy mode … BZilla looks for opportunities. for collaboration between
 * your account and others to your benefit. … Open: Your boards and work are shared with everyone
 * so they can build on your work and send you back positive changes."
 *
 * The server does it (src/lib/buzzy/openBoards.ts: its header is the contract). This is where the
 * person sees and uses it, above the Inspiration wall. In order, each only when it has cards:
 *   1. Changes sent to you  (See what changes · Accept · Decline)        every mode
 *   2. Opportunities for you                                             Advocate only
 *   3. Boards you built on  (Open · Send back my changes)
 *   4. From your business  (Look · Build on it), what the people whose team you are on share with it
 *   5. More boards people share  (Look · Build on it)
 * Lockdown: only section 1.  The desktop app has nobody to share with: it says so, nothing else.
 * No paragraphs of explanation (owner, 2026-12-02: "You can't just have large text walls in
 * anything like that. It's just not okay."): an empty section is not shown at all, and what a
 * section is for lives in its heading's tooltip. One line is said out loud, because without it these
 * were taken for a team's (owner, 2026-12-23: "I neither joined a team on beezilla, nor did I throw
 * anything to a team, but it started to send me stuff from a team, it looks like"): whose they are,
 * that it is not a team, and that yours stay private. A board is shown once, never in two sections.
 *
 * A board is its picture first (owner, the same day: "the inspiration page should try to find an
 * image wherever possible… that image is what you see under inspiration"), and so is the window
 * that Look opens: the picture, then the words; the steps BeeZilla took are left out ("Skill looked
 * at a picture, blah, blah, blah"). Build on it is at the window's top left, X at its top right, and
 * neither ever lies over the work.
 *
 * Rules kept here (docs/BEEZILLA-SCREEN-RULES.md): nothing closes on a click outside it, only Esc
 * or an X (or Cancel); every board card can be dragged to the Idea Board (data-bz-card);
 * every word from a person or the server goes in through textContent, never as markup.
 * Plain ES5, no libraries, no timers: it refreshes after an action and on `bz:privacy`.
 */
(function () {
  "use strict";
  if (window.BeeZillaOpenBoards) return;

  var BASE = "/api/buzzy/open-boards";
  var FOCUSABLE = "a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])";
  var LINK_REL = "noopener noreferrer nofollow ugc";
  var UNREACHABLE = "BeeZilla couldn't reach your account. Try again.";

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function str(v) { return typeof v === "string" ? v : (v === undefined || v === null ? "" : String(v)); }
  function enc(v) { return encodeURIComponent(str(v)); }
  function mode() {
    try { return typeof window.bzPrivacy === "function" ? window.bzPrivacy() : "advocate"; } catch (_) { return "advocate"; }
  }

  // One request. Always resolves to { ok, status, data }; never throws, so a 4xx is just a value.
  function api(method, path, body) {
    var init = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    return fetch(path, init)
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          if (text) { try { data = JSON.parse(text); } catch (_) { data = null; } }
          return { ok: res.ok && !!data && data.ok !== false, status: res.status, data: data };
        });
      })
      .catch(function () { return { ok: false, status: 0, data: null }; });
  }
  function sentence(res) {
    var d = res && res.data;
    if (d && typeof d.error === "string" && d.error) return d.error;
    return UNREACHABLE;
  }

  // What a card becomes when dragged to the Idea Board.
  function dragPayload(title, notes, url) {
    var body = str(notes);
    if (url) body = body ? body + "\n" + url : url;
    return JSON.stringify({ kind: "note", title: str(title).slice(0, 120), body: body.slice(0, 600) });
  }
  function draggable(node, title, notes, url) {
    node.setAttribute("draggable", "true");
    node.setAttribute("data-bz-card", dragPayload(title, notes, url));
    node.classList.add("obd-drag");
  }

  function openConversation(boardId, title) {
    if (typeof window.bzOpenSession === "function") {
      window.bzOpenSession({ id: boardId, title: title });
      try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (_) { /* best effort */ }
    } else {
      window.location.href = "/buzzy/talk";
    }
  }

  // ── Dialogs ──────────────────────────────────────────────────────────
  // Nothing closes on a click outside: the only ways out are the X, a Cancel button, Esc.
  var stack = [];
  var escBound = false;
  var titleSeq = 0;

  function onKey(e) {
    if (!stack.length) return;
    var top = stack[stack.length - 1];
    if (e.key === "Escape" || e.key === "Esc") {
      e.preventDefault();
      e.stopPropagation();
      top.close();
      return;
    }
    if (e.key === "Tab") {
      var items = Array.prototype.slice.call(top.box.querySelectorAll(FOCUSABLE));
      if (!items.length) { e.preventDefault(); top.box.focus(); return; }
      var first = items[0], last = items[items.length - 1];
      var active = document.activeElement;
      if (!top.box.contains(active)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && (active === first || active === top.box)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    }
  }

  // Returns { box, body, foot, status, close, setTitle }. opts.lead is a button for the top left corner
  // (Look's Build on it): it, the title and the X stay put while the work scrolls under them, so
  // nothing covers it (owner, 2026-12-23: "That build on it thing is covered. Maybe you can keep that
  // at the top. Build on it. Top left corner. And then the close can be replaced by the X on the right").
  function openDialog(title, opts) {
    opts = opts || {};
    var opener = document.activeElement;
    var wrap = make("div", "obd-dlg-wrap obd-theme");
    var box = make("div", "obd-dlg");
    var id = "obdDlgTitle" + (++titleSeq);
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", id);
    box.tabIndex = -1;
    var head = make("div", "obd-dlg-head" + (opts.lead ? " obd-dlg-head--lead" : ""));
    var h = make("h2", "obd-dlg-title", title);
    h.id = id;
    var x = make("button", "obd-x", "X");
    x.type = "button";
    x.setAttribute("aria-label", "Close");
    if (opts.lead) head.appendChild(opts.lead);
    head.appendChild(h);
    head.appendChild(x);
    var body = make("div", "obd-dlg-body");
    var status = make("p", "obd-msg");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    var foot = make("div", "obd-dlg-foot");
    box.appendChild(head);
    if (opts.lead) box.appendChild(status);   // what the button up there has to say belongs beside it
    box.appendChild(body);
    if (!opts.lead) box.appendChild(status);
    box.appendChild(foot);
    wrap.appendChild(box);
    document.body.appendChild(wrap);

    var closed = false;
    var d = {
      box: box, body: body, foot: foot, status: status,
      setTitle: function (t) { h.textContent = t; },
      close: function () {
        if (closed) return;
        closed = true;
        var at = stack.indexOf(d);
        if (at >= 0) stack.splice(at, 1);
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
        if (!stack.length && escBound) { document.removeEventListener("keydown", onKey, true); escBound = false; }
        if (typeof opts.onClose === "function") opts.onClose();
        if (opener && typeof opener.focus === "function" && document.body.contains(opener)) { try { opener.focus(); } catch (_) { /* best effort */ } }
      },
    };
    x.addEventListener("click", d.close);
    // A press on the dimmed page around the box does nothing: it only keeps focus in the box.
    wrap.addEventListener("mousedown", function (e) { if (e.target === wrap) { e.preventDefault(); box.focus(); } });
    stack.push(d);
    if (!escBound) { document.addEventListener("keydown", onKey, true); escBound = true; }
    box.focus();
    return d;
  }
  function closeAllDialogs(owned) {
    owned.slice().forEach(function (d) { d.close(); });
  }

  // ── Small pieces ─────────────────────────────────────────────────────
  function button(label, kind, onClick) {
    var b = make("button", "obd-btn" + (kind ? " obd-btn--" + kind : ""), label);
    b.type = "button";
    if (onClick) b.addEventListener("click", onClick);
    return b;
  }
  function webLink(url) {
    var u = str(url);
    if (!/^https?:\/\//i.test(u)) return null;
    var a = make("a", "obd-link", u);
    a.href = u;
    a.target = "_blank";
    a.rel = LINK_REL;
    return a;
  }
  function kindWord(kind) {
    var map = { note: "Note", idea: "Idea", link: "Link", photo: "Picture", image: "Picture", audio: "Music", music: "Music", "3d": "3D model", document: "Document", doc: "Document", skill: "Skill", agent: "agent.md", output: "End result", end: "End result", upload: "File" };
    var k = str(kind).toLowerCase();
    if (map[k]) return map[k];
    return k ? k.charAt(0).toUpperCase() + k.slice(1) : "Card";
  }

  // The work on a card (a picture, a song, a video, a 3D model), from an address the server
  // checks every time: only open-boards addresses are ever used here.
  var SHARED_FILE = /^\/api\/buzzy\/open-boards\/[A-Za-z0-9_/-]+$/;
  function isPicture(type, kind) { return /^image\//.test(str(type).toLowerCase()) || /^(photo|image|picture)$/.test(str(kind).toLowerCase()); }
  function mediaView(url, type, kind, title) {
    var u = str(url);
    if (!SHARED_FILE.test(u)) return null;
    var t = str(type).toLowerCase();
    var k = str(kind).toLowerCase();
    var name = str(title) || "this file";
    if (isPicture(t, k)) {
      var img = make("img", "obd-media bz-cut");
      img.src = u;
      img.alt = name;
      img.loading = "lazy";
      // Its owner can stop sharing while you look: words, not a broken picture.
      img.addEventListener("error", function () {
        if (img.parentNode) img.parentNode.replaceChild(make("p", "obd-note", "This picture can't be shown any more."), img);
      });
      return img;
    }
    if (/^audio\//.test(t) || k === "audio" || k === "music") {
      var au = make("audio", "obd-media");
      au.setAttribute("data-bz-player", ""); au.setAttribute("data-bz-wave", "");
      au.preload = "none";
      au.src = u;
      au.setAttribute("aria-label", "Play " + name);
      return au;
    }
    if (/^video\//.test(t) || k === "video") {
      var v = make("video", "obd-media");
      v.setAttribute("data-bz-player", "");
      v.preload = "none";
      v.src = u;
      v.setAttribute("aria-label", "Play " + name);
      return v;
    }
    var p = make("p", "obd-urlline");
    var a = make("a", "obd-link", "Open " + name);
    a.href = u;
    a.target = "_blank";
    a.rel = LINK_REL;
    p.appendChild(a);
    return p;
  }

  // A read-only card in the window that shows what a change would do: kind, title, the work, notes, link.
  function cardView(c) {
    var box = make("div", "obd-cardview");
    box.appendChild(make("p", "obd-kind", kindWord(c.kind)));
    box.appendChild(make("p", "obd-cardtitle", str(c.title) || "Untitled"));
    var media = c.fileUrl ? mediaView(c.fileUrl, c.type, c.kind, c.title) : null;
    if (media) box.appendChild(media);
    if (c.body) box.appendChild(make("p", "obd-notes", str(c.body)));
    var a = webLink(c.url);
    if (a) { var p = make("p", "obd-urlline"); p.appendChild(a); box.appendChild(p); }
    draggable(box, c.title, c.body, c.url);
    return box;
  }

  function mount(el) {
    var root = make("div", "obd-root obd-theme");
    root.setAttribute("data-open-boards", "1");
    el.appendChild(root);
    var owned = [];          // dialogs opened by this mount
    var seq = 0;             // the load that is current; older answers are dropped
    var notice = "";
    var dead = false;

    function dialog(title, lead) {
      var d = openDialog(title, { lead: lead, onClose: function () { var i = owned.indexOf(d); if (i >= 0) owned.splice(i, 1); } });
      owned.push(d);
      return d;
    }

    // Run a button's request: it is disabled meanwhile; a refusal shows the server's sentence.
    function act(btn, request, onOk, into) {
      var label = btn.textContent;
      btn.disabled = true;
      into.textContent = "";
      request().then(function (res) {
        if (dead) return;
        btn.disabled = false;
        btn.textContent = label;
        if (res.ok) onOk(res.data);
        else into.textContent = sentence(res);
      });
    }

    // ── Section 1: changes sent to you ─────────────────────────────────
    function reviewDialog(change) {
      var d = dialog("What " + str(change.from) + " would change");
      var accept = button("Accept", "primary");
      var decline = button("Decline", "");
      accept.disabled = decline.disabled = true;
      d.foot.appendChild(accept);
      d.foot.appendChild(decline);
      d.body.appendChild(make("p", "obd-note", "Loading what changes..."));
      api("GET", BASE + "/changes/" + enc(change.id)).then(function (res) {
        if (dead) return;
        clear(d.body);
        if (!res.ok || !res.data.change) { d.body.appendChild(make("p", "obd-msg obd-msg--on", sentence(res))); return; }
        var ch = res.data.change;
        d.body.appendChild(make("p", "obd-lead", str(ch.summary) || "Changes to your board."));
        if (ch.note) {
          d.body.appendChild(make("h3", "obd-sub", "Their note"));
          d.body.appendChild(make("p", "obd-notes", str(ch.note)));
        }
        var added = Array.isArray(ch.added) ? ch.added : [];
        var improved = Array.isArray(ch.improved) ? ch.improved : [];
        if (added.length) {
          d.body.appendChild(make("h3", "obd-sub", "Added (" + added.length + ")"));
          added.forEach(function (c) { d.body.appendChild(cardView(c)); });
        }
        if (improved.length) {
          d.body.appendChild(make("h3", "obd-sub", "Improved (" + improved.length + ")"));
          improved.forEach(function (it) {
            var pair = make("div", "obd-pair");
            [["Before", it.before], ["After", it.after]].forEach(function (side) {
              var col = make("div", "obd-cardview");
              col.appendChild(make("p", "obd-kind", side[0]));
              var v = side[1] || {};
              col.appendChild(make("p", "obd-cardtitle", str(v.title) || "Untitled"));
              var m = side[0] === "After" && it.fileUrl ? mediaView(it.fileUrl, v.type, "", v.title) : null;
              if (m) col.appendChild(m);
              if (v.body) col.appendChild(make("p", "obd-notes", str(v.body)));
              var a = webLink(v.url);
              if (a) { var p = make("p", "obd-urlline"); p.appendChild(a); col.appendChild(p); }
              pair.appendChild(col);
            });
            d.body.appendChild(pair);
          });
        }
        if (typeof ch.lines === "number" && ch.lines > 0) {
          d.body.appendChild(make("p", "obd-note", plural(ch.lines, "line", "lines") + " joining cards would be added too."));
        }
        if (!added.length && !improved.length && !(ch.lines > 0)) d.body.appendChild(make("p", "obd-note", "Nothing on the list. It may already be on your board."));
        if (ch.status === "waiting" || !ch.status) {
          accept.disabled = decline.disabled = false;
          accept.addEventListener("click", function () { decide(change, "accept", accept, d.status, d); });
          decline.addEventListener("click", function () { decide(change, "decline", decline, d.status, d); });
        } else {
          d.status.textContent = ch.status === "accepted" ? "You already accepted this."
            : ch.status === "replaced" ? "They sent a newer version of this. Close this and look at the newer one."
            : "You already declined this.";
          d.status.className = "obd-msg obd-msg--on";
        }
      });
    }
    function decide(change, verb, btn, into, d) {
      into.className = "obd-msg obd-msg--on";
      act(btn, function () { return api("POST", BASE + "/changes/" + enc(change.id) + "/" + verb, {}); }, function (data) {
        var got = data ? (Number(data.added) || 0) + (Number(data.improved) || 0) : 1;
        notice = verb !== "accept" ? "Declined. Nothing changed on your board."
          : got > 0 ? "Added to your board."
          : "Nothing was added: those cards are no longer on your board.";
        if (d) d.close();
        load();
      }, into);
    }

    function changesSection(list) {
      var sec = make("section", "obd-sec");
      sec.setAttribute("aria-labelledby", "obdH1");
      var h = make("h2", "obd-h", "Changes sent to you");
      h.id = "obdH1";
      sec.appendChild(h);
      list.forEach(function (c) {
        var card = make("div", "obd-card");
        card.appendChild(make("p", "obd-cardtitle", str(c.from) + " sent changes to " + (str(c.boardTitle) || "your board")));
        card.appendChild(make("p", "obd-lead", str(c.summary)));
        if (c.note) card.appendChild(make("p", "obd-notes", "Their note: " + str(c.note)));
        var row = make("div", "obd-row");
        var see = button("See what changes", "", function () { reviewDialog(c); });
        var yes = button("Accept", "primary");
        var no = button("Decline", "");
        var msg = make("p", "obd-msg obd-msg--on");
        msg.setAttribute("role", "status");
        yes.addEventListener("click", function () { decide(c, "accept", yes, msg); });
        no.addEventListener("click", function () { decide(c, "decline", no, msg); });
        row.appendChild(see); row.appendChild(yes); row.appendChild(no);
        card.appendChild(row);
        card.appendChild(msg);
        sec.appendChild(card);
      });
      return sec;
    }

    // ── Looking at, and building on, a shared board ────────────────────
    function buildOn(handle, boardId, btn, into, d) {
      into.className = "obd-msg obd-msg--on";
      act(btn, function () { return api("POST", BASE + "/" + enc(handle) + "/" + enc(boardId) + "/build", {}); }, function (data) {
        var b = (data && data.build) || {};
        notice = data && data.already
          ? "You built on " + (str(b.sourceTitle) || "this board") + " before. Opening your copy."
          : "Built on " + (str(b.sourceTitle) || str(b.title) || "that board") + ". It is now in your own conversations, with its pictures and music.";
        if (d) d.close();
        load();
        openConversation(b.board, b.title);
      }, into);
    }

    // The steps BeeZilla took on the way (a skill it used, a page it opened) are not the work, and a
    // chat card holds nothing to see: the conversation stays private.
    var STEP = /^(skill|agent|api|browser|memory|tool|start|decision|parallel|loop|approval|trigger|subflow)$/;
    var CHAT = /^(chat|ask|trace)$/;
    var FILE_NAME = /^[^/\s][^/]*\.[a-z0-9]{2,5}$/i;
    // One thing on the board: the picture (or song, video, model) at full width, or the words.
    function workView(c) {
      var media = c.fileUrl ? mediaView(c.fileUrl, c.type, c.kind, c.title) : null;
      var box = make("div", media ? "obd-work" : "obd-work obd-work--words bz-cut-box");
      if (media) box.appendChild(media);
      var title = str(c.title);
      if (title && !(media && FILE_NAME.test(title))) box.appendChild(make("p", "obd-cardtitle", title));
      if (c.body) box.appendChild(make("p", "obd-notes", str(c.body)));
      var a = webLink(c.url);
      if (a) { var p = make("p", "obd-urlline"); p.appendChild(a); box.appendChild(p); }
      draggable(box, c.title, c.body, c.url);
      return box;
    }
    function lookDialog(b) {
      var build = button("Build on it", "primary");
      build.disabled = true;
      var d = dialog(str(b.title) || "Shared board", build);
      d.body.appendChild(make("p", "obd-note", "Loading the board..."));
      api("GET", BASE + "/" + enc(b.handle) + "/" + enc(b.board)).then(function (res) {
        if (dead) return;
        clear(d.body);
        if (!res.ok || !res.data.board) { d.body.appendChild(make("p", "obd-msg obd-msg--on", sentence(res))); return; }
        var bd = res.data.board;
        var cards = Array.isArray(bd.cards) ? bd.cards : [];
        d.body.appendChild(make("p", "obd-by", "Shared by " + str(bd.owner || b.owner)));
        // The pictures first, then everything else in the board's own order. A board that is all
        // steps (an orchestration) shows them: they are the work there.
        var seen = cards.filter(function (c) { return !CHAT.test(str(c.kind).toLowerCase()); });
        var work = seen.filter(function (c) { return c.fileUrl || !STEP.test(str(c.kind).toLowerCase()); });
        if (!work.length) work = seen;
        function leads(c) { return !!c.fileUrl && isPicture(c.type, c.kind); }
        work.filter(leads).concat(work.filter(function (c) { return !leads(c); }))
          .forEach(function (c) { d.body.appendChild(workView(c)); });
        if (!work.length) d.body.appendChild(make("p", "obd-note", "There is nothing on this board yet."));
        build.disabled = false;
        build.addEventListener("click", function () { buildOn(b.handle, b.board, build, d.status, d); });
      });
    }

    // What a board is seen by: its picture, a still of its video, or (with neither) what its cards
    // say, in a box of the same shape so the rows stay even. Pressing it is pressing Look.
    function cover(b, titles) {
      var box = make("div", "obd-pic bz-cut");
      function words() {
        clear(box);
        box.classList.add("obd-pic--words");
        titles.slice(0, 3).forEach(function (t) { box.appendChild(make("p", "", str(t))); });
      }
      var picture = str(b.picture), video = str(b.video), node = null;
      if (SHARED_FILE.test(picture)) {
        node = make("img");
        node.alt = "Picture from " + (str(b.title) || "this board");
        node.loading = "lazy";
        node.src = picture;
      } else if (SHARED_FILE.test(video)) {
        node = make("video");
        node.muted = true;
        node.preload = "metadata";
        node.setAttribute("playsinline", "");
        node.setAttribute("aria-hidden", "true");
        node.src = video + "#t=0.1";
      }
      if (!node) { words(); return box; }
      node.addEventListener("error", words);
      box.appendChild(node);
      return box;
    }

    function boardCard(b, opts) {
      var card = make("div", "obd-card obd-card--pic bz-cut-box");
      var titles = Array.isArray(b.titles) ? b.titles.slice(0, 4) : [];
      var said = titles.filter(function (t) { return !FILE_NAME.test(str(t)); });   // "valley.png" says nothing
      var pic = cover(b, said.length ? said : [str(b.title) || "Untitled board"]);
      pic.addEventListener("click", function () { lookDialog(b); });
      card.appendChild(pic);
      card.appendChild(make("p", "obd-cardtitle", str(b.title) || "Untitled board"));
      card.appendChild(make("p", "obd-by", "Shared by " + str(b.owner)));
      if (opts && opts.why) card.appendChild(make("p", "obd-lead", opts.why));
      draggable(card, b.title, titles.join(", "), "");
      var row = make("div", "obd-row");
      var msg = make("p", "obd-msg obd-msg--on");
      msg.setAttribute("role", "status");
      var look = button("Look", "", function () { lookDialog(b); });
      var build = button("Build on it", "primary");
      build.addEventListener("click", function () { buildOn(b.handle, b.board, build, msg, null); });
      row.appendChild(look); row.appendChild(build);
      card.appendChild(row);
      card.appendChild(msg);
      return card;
    }

    // Whose these are, said once, above the first of them.
    function whose(open) {
      return make("p", "obd-note", "Other people share these with everyone. " + (open ? "Yours are shared too." : "This is not a team, and yours stay private."));
    }
    function keyOf(b) { return str(b.handle) + "/" + str(b.board); }

    // ── Section 2: opportunities (Advocate) ────────────────────────────
    function opportunitiesSection(data) {
      var list = Array.isArray(data.opportunities) ? data.opportunities : [];
      if (!list.length) return null;
      var sec = make("section", "obd-sec");
      sec.setAttribute("aria-labelledby", "obdH2");
      var h = make("h2", "obd-h", "Opportunities for you");
      h.id = "obdH2";
      h.title = "BeeZilla looked through boards people share openly for work that could help you. Yours stay private.";
      sec.appendChild(h);
      sec.appendChild(whose(false));
      var grid = make("div", "obd-grid");
      list.forEach(function (o) { grid.appendChild(boardCard(o, { why: str(o.why) })); });
      sec.appendChild(grid);
      return sec;
    }

    // ── Section 3: boards you built on ─────────────────────────────────
    var STATUS_WORDS = { waiting: "Waiting for them", accepted: "They accepted it", declined: "They declined it" };

    function sendDialog(b) {
      var d = dialog("Send back my changes");
      d.body.appendChild(make("p", "obd-lead", "Only what you added or improved is sent. " + str(b.owner) + " sees it and chooses Accept or Decline."));
      var label = make("label", "obd-label", "A note for " + str(b.owner) + " (optional)");
      var ta = make("textarea", "obd-input");
      ta.maxLength = 500;
      ta.rows = 4;
      ta.id = "obdNote" + (++titleSeq);
      label.setAttribute("for", ta.id);
      d.body.appendChild(label);
      d.body.appendChild(ta);
      var send = button("Send", "primary");
      var cancel = button("Cancel", "", d.close);
      d.foot.appendChild(send);
      d.foot.appendChild(cancel);
      d.status.className = "obd-msg obd-msg--on";
      send.addEventListener("click", function () {
        var note = ta.value.replace(/^\s+|\s+$/g, "");
        var body = note ? { note: note } : {};
        act(send, function () { return api("POST", BASE + "/builds/" + enc(b.id) + "/send", body); }, function (data) {
          var ch = (data && data.change) || {};
          clear(d.body);
          clear(d.foot);
          d.setTitle("Sent");
          d.body.appendChild(make("p", "obd-lead", str(ch.summary) || "Your changes were sent."));
          d.body.appendChild(make("p", "obd-note", "Waiting for " + str(b.owner) + " to accept or decline."));
          var done = button("Close", "primary", d.close);
          d.foot.appendChild(done);
          done.focus();
          notice = "Sent to " + str(b.owner) + ".";
          load();
        }, d.status);
      });
      ta.focus();
    }

    function buildsSection(list) {
      var sec = make("section", "obd-sec");
      sec.setAttribute("aria-labelledby", "obdH3");
      var h = make("h2", "obd-h", "Boards you built on");
      h.id = "obdH3";
      sec.appendChild(h);
      var grid = make("div", "obd-grid");
      list.forEach(function (b) {
        var card = make("div", "obd-card");
        card.appendChild(make("p", "obd-cardtitle", str(b.title) || "Untitled board"));
        card.appendChild(make("p", "obd-by", "From " + str(b.owner) + "'s " + (str(b.sourceTitle) || "board")));
        var last = b.lastSent && b.lastSent.status;
        card.appendChild(make("p", "obd-lead", last ? (STATUS_WORDS[last] || "Sent") : "Not sent back yet"));
        var row = make("div", "obd-row");
        row.appendChild(button("Open", "", function () { openConversation(b.board, b.title); }));
        var send = button("Send back my changes", "primary", function () { sendDialog(b); });
        row.appendChild(send);
        card.appendChild(row);
        if (b.canSend === false) {
          send.disabled = true;
          card.appendChild(make("p", "obd-note", str(b.why) || "There is nothing new to send yet."));
        }
        grid.appendChild(card);
      });
      sec.appendChild(grid);
      return sec;
    }

    // ── Section 4: from your business ───────────────────────────────────
    // Boards shared with the business (decided 2026-12-23): each board under its owner's own name.
    function businessSection(list) {
      var sec = make("section", "obd-sec");
      sec.setAttribute("aria-labelledby", "obdHBiz");
      var h = make("h2", "obd-h", "From your business");
      h.id = "obdHBiz";
      h.title = "Boards people share with the business you are in. Only the people in it can see them.";
      sec.appendChild(h);
      var grid = make("div", "obd-grid");
      list.forEach(function (b) { grid.appendChild(boardCard(b)); });
      sec.appendChild(grid);
      return sec;
    }

    // ── Section 5: the other boards people in Open share ───────────────
    var FIRST = 8;   // so other people's boards never push your own pictures out of sight
    function sharedSection(data, m, above) {
      var others = (Array.isArray(data.boards) ? data.boards : []).filter(function (b) { return !b.mine && !above[keyOf(b)]; });
      if (!others.length) return null;
      var after = Object.keys(above).length > 0;
      var sec = make("section", "obd-sec");
      sec.setAttribute("aria-labelledby", "obdH4");
      var h = make("h2", "obd-h", after ? "More boards people share" : "Boards people share");
      h.id = "obdH4";
      // Whether yours are shared is the privacy button's job (green Open, on the Talk bar): here it is
      // only a tooltip, not a line of text above the boards.
      h.title = m === "open"
        ? "Boards people in Open share with everyone. Yours are shared too (" + plural(Number(data.myShared) || 0, "board", "boards") + ")."
        : "Boards people in Open share with everyone. Yours are private.";
      sec.appendChild(h);
      if (!after) sec.appendChild(whose(m === "open"));
      var grid = make("div", "obd-grid");
      others.slice(0, FIRST).forEach(function (b) { grid.appendChild(boardCard(b)); });
      sec.appendChild(grid);
      if (others.length > FIRST) {
        var row = make("div", "obd-row");
        var all = button("Show all " + others.length, "", function () {
          var from = grid.children.length;
          others.slice(FIRST).forEach(function (b) { grid.appendChild(boardCard(b)); });
          sec.removeChild(row);
          var next = grid.children[from] && grid.children[from].querySelector("button");
          if (next) next.focus({ preventScroll: true });
        });
        row.appendChild(all);
        sec.appendChild(row);
      }
      return sec;
    }

    // ── Load and paint ─────────────────────────────────────────────────
    function paintNotice() {
      if (!notice) return;
      var n = make("p", "obd-banner", notice);
      n.setAttribute("role", "status");
      root.appendChild(n);
    }
    function problem(text) {
      var p = make("p", "obd-note obd-note--problem", text);
      p.setAttribute("role", "status");
      return p;
    }

    function load() {
      var my = ++seq;
      var m = mode();
      var lock = m === "lockdown";
      var jobs = [api("GET", BASE + "/changes")];
      if (!lock) {
        jobs.push(api("GET", BASE));
        jobs.push(api("GET", BASE + "/builds"));
        if (m === "advocate") jobs.push(api("GET", BASE + "/opportunities"));
        jobs.push(api("GET", BASE + "/business"));   // always the last one
      }
      return Promise.all(jobs).then(function (r) {
        if (dead || my !== seq) return;
        clear(root);
        var changes = r[0], boards = r[1], builds = r[2], opps = m === "advocate" ? r[3] : undefined;
        var business = lock ? null : r[r.length - 1];
        // The desktop app has no one to share with: say that, and nothing else.
        if (boards && boards.status === 409) {
          root.appendChild(make("p", "obd-note", sentence(boards)));
          return;
        }
        // Mode moved to Lockdown between asking and answering: only changes are shown.
        if (boards && boards.status === 403) { lock = true; boards = builds = opps = null; }
        paintNotice();
        if (changes.ok) {
          var waiting = (Array.isArray(changes.data.incoming) ? changes.data.incoming : []).filter(function (c) { return c.status === "waiting"; });
          if (waiting.length) root.appendChild(changesSection(waiting));
        } else if (changes.status !== 403) {
          root.appendChild(problem(sentence(changes)));
        }
        if (lock) return;
        var above = {};   // the boards already shown as opportunities
        if (opps) {
          if (opps.ok) {
            var oppSec = opps.data.active !== false ? opportunitiesSection(opps.data) : null;
            if (oppSec) {
              root.appendChild(oppSec);
              opps.data.opportunities.forEach(function (o) { above[keyOf(o)] = true; });
            }
          } else if (opps.status !== 403) {
            root.appendChild(problem(sentence(opps)));
          }
        }
        if (builds) {
          if (builds.ok) {
            var bl = Array.isArray(builds.data.builds) ? builds.data.builds : [];
            if (bl.length) root.appendChild(buildsSection(bl));
          } else if (builds.status !== 403) {
            root.appendChild(problem(sentence(builds)));
          }
        }
        if (business && business.ok && Array.isArray(business.data.boards) && business.data.boards.length) {
          root.appendChild(businessSection(business.data.boards));
        }
        if (boards) {
          if (boards.ok) {
            var shared = sharedSection(boards.data, boards.data.mode || m, above);
            if (shared) root.appendChild(shared);
          } else root.appendChild(problem(sentence(boards)));
        }
        notice = "";
      });
    }

    function onPrivacy() { closeAllDialogs(owned); notice = ""; load(); }
    window.addEventListener("bz:privacy", onPrivacy);
    load();

    return {
      refresh: function () { return load(); },
      destroy: function () {
        dead = true;
        window.removeEventListener("bz:privacy", onPrivacy);
        closeAllDialogs(owned);
        if (root.parentNode) root.parentNode.removeChild(root);
      },
    };
  }

  window.BeeZillaOpenBoards = { mount: mount };
})();
