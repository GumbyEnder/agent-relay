/* open-boards.js — boards people share openly, and what you can do with them.
 *
 *   BeeZillaOpenBoards.mount(el, panels)  ->  { refresh(), destroy() }
 *
 * Owner, 2026-11-28: "Advocacy mode … BZilla looks for opportunities. for collaboration between
 * your account and others to your benefit. … Open: Your boards and work are shared with everyone
 * so they can build on your work and send you back positive changes."
 *
 * The server does it (src/lib/buzzy/openBoards.ts: its header is the contract). This is where the
 * person sees and uses it, on the Inspiration page. `el` gets what waits for an answer:
 *   Changes sent to you  (See what changes · Accept · Decline)     every mode; without panels, nothing else
 * and the boards go into the page's three panels (inspiration.js), beside the person's own work:
 *   From your team                boards the people in your team share, and those shared with your business
 *   From your history             boards you built on  (Open · Send back)
 *   From the greater community    everyone else's  (Look · Build on it), without end; in Advocate the
 *                                 ones that match your own work come first and say why
 * Owner, 2026-12-23: "rather than opportunities for you, it should say from your team, from your history, from
 * the greater community." Before, the community's boards were taken for a team's ("I neither joined a team on
 * beezilla … but it started to send me stuff from a team"): now each has its own name, and a person in no team is
 * told so. The desktop app has nobody to share with: it says so, nothing else.
 * No paragraphs of explanation (owner, 2026-12-02: "You can't just have large text walls in anything like that.
 * It's just not okay."): one line under the community's name says that yours stay private.
 *
 * A board is its picture first (owner, 2026-12-23: "the inspiration page should try to find an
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
    var x = make("button", "obd-x");
    x.type = "button";
    x.setAttribute("data-bz-icon", "close");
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

  function mount(el, panels) {
    var parts = window.BeeZillaInspiration && window.BeeZillaInspiration.parts;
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
        loadMine();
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
        loadMine();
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
        d.body.appendChild(make("p", "obd-by", "Shared by " + str(bd.owner || b.owner) + (b.company ? " · " + str(b.company) : "")));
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

    // What a board is seen by: its picture, a still of its video, or (with neither) what its cards say.
    // Pressing it is pressing Look (or Open, on your own copy).
    var OWN_FILE = /^\/api\/buzzy\/assets\/\d+$/;
    function cover(face, b, title) {
      function ours(u) { return SHARED_FILE.test(u) || OWN_FILE.test(u); }
      function words() {
        if (b.song) { parts.sign(face, "kind-audio"); return; }
        var said = (Array.isArray(b.titles) ? b.titles : []).filter(function (t) { return !FILE_NAME.test(str(t)) && str(t) !== title; });   // "valley.png" says nothing
        if (said.length) parts.notes(face, said);
        else parts.sign(face, "board");
      }
      var picture = str(b.picture), video = str(b.video);
      if (ours(picture)) { parts.picture(face, picture, "Picture from " + title, words); return; }
      if (!ours(video)) { words(); return; }
      var v = make("video", "insp-img");
      v.muted = true;
      v.preload = "metadata";
      v.setAttribute("playsinline", "");
      v.setAttribute("aria-hidden", "true");
      v.addEventListener("error", words);
      v.src = video + "#t=0.1";
      face.appendChild(v);
    }
    // One card, made like every other on the page: what it looks like, its name, whose it is, what you can do.
    function cardOf(b, o) {
      var title = o.title || str(b.title) || "Untitled board";
      var c = parts.card({ key: o.key, kind: "board", title: title, by: o.by, sub: o.sub });
      cover(c.face, b, title);
      if (b.song && SHARED_FILE.test(str(b.song.url))) parts.song(c.face, b.song.url, str(b.song.title));
      c.face.classList.add("insp-face--press");
      c.face.addEventListener("click", function (e) {
        if (!(e.target && e.target.closest && e.target.closest(".insp-audio"))) o.press();
      });
      // On a phone the first button is a hexagon in the picture's corner, as on every other card.
      var first = o.buttons[0];
      var corner = parts.corner("insp-expand insp-expand--phone", first.textContent, o.icon);
      corner.addEventListener("click", function (e) { e.stopPropagation(); o.press(); });
      c.face.appendChild(corner);
      if (o.why) c.el.appendChild(make("p", "insp-why", o.why));
      c.el.appendChild(parts.actions(o.buttons));
      if (o.msg) c.el.appendChild(o.msg);
      draggable(c.el, title, (Array.isArray(b.titles) ? b.titles : []).join(", "), "");
      return c.el;
    }
    function keyOf(b) { return str(b.handle) + "/" + str(b.board); }
    function itemOf(key, b, lead, makeCard) {
      return {
        key: key,
        sig: JSON.stringify([b.title, b.owner, b.company, b.why, b.picture, b.video, b.song, b.canSend, b.lastSent]),
        kinds: Array.isArray(b.kinds) ? b.kinds : [],
        ts: Date.parse(b.updatedAt || b.createdAt) || 0,
        lead: lead,
        make: makeCard,
      };
    }

    // ── A board someone shares ─────────────────────────────────────────
    function sharedItem(b, lead) {
      var key = "board:" + keyOf(b);
      return itemOf(key, b, lead, function () {
        var msg = make("p", "obd-msg obd-msg--on");
        msg.setAttribute("role", "status");
        var look = button("Look", "", function () { lookDialog(b); });
        var build = button("Build on it", "primary");
        build.addEventListener("click", function () { buildOn(b.handle, b.board, build, msg, null); });
        return cardOf(b, { key: key, icon: "eye", by: "Shared by", sub: str(b.owner) + (b.company ? " · " + str(b.company) : ""), why: lead ? str(b.why) : "", press: function () { lookDialog(b); }, buttons: [look, build], msg: msg });
      });
    }

    // ── A board you built on ───────────────────────────────────────────
    var STATUS_WORDS = { waiting: "Sent back. Waiting for an answer.", accepted: "Sent back, and accepted.", declined: "Sent back, and declined." };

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
          loadMine();
        }, d.status);
      });
      ta.focus();
    }

    function builtItem(b) {
      var key = "built:" + str(b.id);
      return itemOf(key, b, false, function () {
        var last = b.lastSent && b.lastSent.status;
        var open = function () { openConversation(b.board, b.title); };
        var buttons = [button("Open", "", open)];
        if (b.canSend !== false) {
          // Sent and not answered yet: it can be sent again, but that is no longer the thing to do.
          var send = button("Send back", last === "waiting" ? "" : "primary", function () { sendDialog(b); });
          send.title = "Send back my changes";
          buttons.push(send);
        }
        return cardOf(b, {
          key: key, icon: "open", title: str(b.title).replace(/^Built on: /, ""),
          sub: "Built on " + str(b.owner) + "'s board",
          why: last ? STATUS_WORDS[last] || "Sent." : b.canSend === false ? str(b.why) || "There is nothing new to send yet." : "",
          press: open, buttons: buttons,
        });
      });
    }

    // ── Everyone else's, page after page ───────────────────────────────
    var boards = [], first = {}, next = null;   // read so far; the ones that match your work; where the next page starts
    function putCommunity() {
      var rest = boards.filter(function (b) { return !first[keyOf(b)]; }).map(function (b) { return sharedItem(b, false); });
      var leads = Object.keys(first).map(function (k) { return sharedItem(first[k], true); });
      panels.community.put("boards", leads.concat(rest), function () { return !!next; }, function () {
        return api("GET", BASE + "?before=" + enc(next)).then(function (res) {
          if (dead) return;
          if (!res.ok) throw new Error(sentence(res));
          addBoards(res.data);
          putCommunity();
        });
      });
    }
    function addBoards(data) {
      var have = {};
      boards.forEach(function (b) { have[keyOf(b)] = true; });
      boards = boards.concat((Array.isArray(data.boards) ? data.boards : []).filter(function (b) { return !b.mine && !have[keyOf(b)]; }));
      next = str(data.next) || null;
    }
    function notInTeam() {
      var box = make("div", "insp-invite");
      box.appendChild(make("p", "", "You're not in a company with anyone yet."));
      // Who you share with is who is in your company (companies.js; owner, 2026-12-25).
      var ask = button("Add people", "", function () { if (window.BZCompanies && window.BZCompanies.openPeople) window.BZCompanies.openPeople(ask); });
      box.appendChild(ask);
      return box;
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

    // What waits for an answer, and the boards you built on: read again after everything you do here.
    function loadMine() {
      var my = ++seq;
      var ask = [api("GET", BASE + "/changes")];
      if (panels && mode() !== "lockdown") ask.push(api("GET", BASE + "/builds"));
      return Promise.all(ask).then(function (r) {
        if (dead || my !== seq) return;
        clear(root);
        paintNotice();
        var changes = r[0], builds = r[1];
        if (changes.ok) {
          var waiting = (Array.isArray(changes.data.incoming) ? changes.data.incoming : []).filter(function (c) { return c.status === "waiting"; });
          if (waiting.length) root.appendChild(changesSection(waiting));
        } else if (changes.status !== 403 && changes.status !== 409) {
          root.appendChild(problem(sentence(changes)));
        }
        if (panels) panels.history.put("boards", builds && builds.ok && Array.isArray(builds.data.builds) ? builds.data.builds.map(builtItem) : []);
        if (builds && !builds.ok && builds.status !== 403 && builds.status !== 409) root.appendChild(problem(sentence(builds)));
        notice = "";
      });
    }

    var asked = 0;
    function loadShared() {
      if (!panels || mode() === "lockdown") return Promise.resolve();
      var my = ++asked;
      return Promise.all([api("GET", BASE), mode() === "advocate" ? api("GET", BASE + "/opportunities") : null]).then(function (r) {
        if (dead || my !== asked) return;
        var got = r[0], match = r[1];
        boards = []; first = {}; next = null;
        if (!got.ok) {
          // The desktop app has no one to share with, and says so.
          var why = got.status === 403 ? "" : sentence(got);
          panels.team.show(got.status !== 409);
          panels.team.put("boards", []);
          panels.community.none(function () { return why; });
          panels.community.put("boards", []);
          return;
        }
        addBoards(got.data);
        if (match && match.ok && match.data.active !== false) {
          (Array.isArray(match.data.opportunities) ? match.data.opportunities : []).forEach(function (o) { first[keyOf(o)] = o; });
        }
        // Whose these are, said once (owner, 2026-12-23, who took them for a team's).
        if (boards.length || Object.keys(first).length) {
          panels.community.note("People share these with everyone. " + ((got.data.mode || mode()) === "open" ? "Yours are shared too." : "Yours stay private."));
        }
        putCommunity();
        if (!got.data.inTeam) panels.team.none(notInTeam);
        panels.team.put("boards", (Array.isArray(got.data.team) ? got.data.team : []).map(function (b) { return sharedItem(b, false); }));
      });
    }

    function load() { return Promise.all([loadMine(), loadShared()]); }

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
