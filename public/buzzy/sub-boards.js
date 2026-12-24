/*
 * Sub-boards (docs/beezilla/SUB-BOARDS.md). Owner, 2026-12-24: "one board can orchestrate to
 * another… I pass this information down to this lesser session. And then when you click on that
 * lesser session, it opens that board… not like as a pop-up, but as a separate tab… so you can
 * go back a session again."
 *
 * A sub-board is a conversation of the person's own with its own Idea Board. This file:
 *  - puts its card on the board it was passed down from (whiteboard.js draws it),
 *  - runs its job there as a normal message, so plan limits, Lockdown and their own AI key hold,
 *    while they keep talking on the board in front of them,
 *  - and opens sub-boards as tabs right above Talk to BeeZilla, with the way back.
 */
(function () {
  "use strict";
  if (window.BeeZillaSubBoards) return;

  var SESSION = /^sess_[A-Za-z0-9]{6,40}$/;
  var LOST_AFTER = 20 * 60 * 1000;  // a job with no answer this long after its page went away is over
  var LOST_WORDS = "It stopped when the page closed. Open it and say go.";
  var running = {};                 // conversation id → true while this page runs its job
  var queued = {};                  // conversation id → more jobs for it, run one after another
  var tabs = [];                    // [{ id, title, jobId, companyId }]: the first is where you started
  var opening = null;               // the tab being opened, until its conversation is on screen

  function W() { return window.BeeZillaWhiteboard; }
  function now() { return (typeof window.bzTabSession === "function" && window.bzTabSession()) || null; }
  function cardId(child) { return "sub_" + String(child).slice(-24); }
  function firstLine(text) {
    var t = String(text || "").replace(/[#*_`>]+/g, "").replace(/\s+/g, " ").trim();
    var m = /^.{20,160}?[.!?](?=\s|$)/.exec(t);
    return m ? m[0] : t.length > 160 ? t.slice(0, 157) + "…" : t;
  }
  function settings() {
    try { return (window.bzTurnSettings && window.bzTurnSettings()) || {}; } catch (_) { return {}; }
  }

  function mark(parent, child, fields) {
    if (W() && parent) W().setCard(parent, cardId(child), fields);
  }

  function putCard(parent, sub, state) {
    return W().addTo(parent, [{
      id: cardId(sub.sessionId), kind: "session", session: sub.sessionId,
      title: sub.title, body: String(sub.brief || "").slice(0, 600), state: state, at: Date.now(),
    }]);
  }

  // ── The job, run on the sub-board while they carry on ────────────────────
  function outputsOf(data) {
    var out = [];
    (data.artifacts || []).forEach(function (a) { if (a && a.url) out.push({ title: a.title || a.name || "Result", url: a.url, contentType: a.contentType || "" }); });
    [data.audio, data.image].forEach(function (a) { if (a && a.url) out.push({ title: a.title || a.name || "Result", url: a.url, contentType: a.type || "" }); });
    var d = data.document;
    if (d && (d.libraryUrl || d.downloadUrl)) out.push({ title: d.filename || "Document", url: d.libraryUrl || d.downloadUrl, contentType: d.contentType || "" });
    return out;
  }

  // The reply stream: the board's live steps as they happen, then the finished reply.
  function readTurn(res, onStep) {
    var type = res.headers.get("content-type") || "";
    if (!res.ok || !res.body || type.indexOf("text/event-stream") < 0) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        if (!res.ok) throw new Error((j && j.error) || "The job could not start.");
        return j;
      });
    }
    var reader = res.body.getReader(), dec = new TextDecoder(), buf = "", done = null;
    function frame(text) {
      var event = "message", lines = [];
      text.split("\n").forEach(function (line) {
        if (line.indexOf("event:") === 0) event = line.slice(6).trim();
        else if (line.indexOf("data:") === 0) lines.push(line.slice(5).trim());
      });
      if (!lines.length) return;
      var payload;
      try { payload = JSON.parse(lines.join("\n")); } catch (_) { return; }
      if (event === "flow") onStep(payload);
      else if (event === "done") done = payload;
      else if (event === "error") throw new Error((payload && payload.error) || "The job failed.");
    }
    return (function pump() {
      return reader.read().then(function (r) {
        if (r.done) {
          if (!done) throw new Error("The job ended without an answer.");
          return done;
        }
        buf += dec.decode(r.value, { stream: true });
        var i;
        while ((i = buf.indexOf("\n\n")) !== -1) {
          var one = buf.slice(0, i);
          buf = buf.slice(i + 2);
          frame(one);
        }
        return pump();
      });
    })();
  }

  function refreshIfOnScreen(child, title) {
    if (now() !== child || !window.bzOpenSession) return;
    window.bzOpenSession({ id: child, title: title, companyId: null }, function () { return now() === child; });
  }

  function run(parent, sub) {
    var child = sub.sessionId;
    // Still on an earlier job: this one waits its turn, never dropped.
    if (running[child]) { (queued[child] = queued[child] || []).push({ parent: parent, sub: sub }); return; }
    running[child] = true;
    mark(parent, child, { state: "running", body: String(sub.brief || "").slice(0, 600), at: Date.now() });
    paint();
    var s = settings();
    var ready = W() && !sub.created ? W().sync(child) : Promise.resolve();
    ready.then(function () {
      var body = {
        sessionId: child,
        message: "From the main board, please do this now: " + sub.brief,
        stream: true,
        passedDown: true,   // it goes without asking first, except before sending, posting or buying
        model: s.model || undefined,
        privacy: s.privacy,
        timeZone: s.timeZone,
        attemptId: "att_" + (window.crypto && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "").slice(0, 20) : String(Date.now())),
      };
      // A board that already held things: what was on it rides along, as for any message.
      if (!sub.created && W()) body.boardInstructions = W().instructionsFor(child) || undefined;
      return fetch("/api/buzzy/chat", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }).then(function (res) {
      return readTurn(res, function (step) {
        var board = now() === child && W() && W().current();
        if (board) board.flow(step);
      });
    }).then(function (data) {
      if (!data || data.ok === false) throw new Error((data && data.error) || "The job failed.");
      var made = outputsOf(data);
      return Promise.resolve(made.length ? W().addTo(child, made) : 0).then(function () {
        // Buttons under the reply, or a question at its end: it is waiting for them.
        var asks = !!data.choice || /\?\s*$/.test(String(data.reply || ""));
        var line = firstLine(data.reply) || "Done.";
        mark(parent, child, { state: asks ? "needs" : "done", body: line });
        note(parent, sub.title + (asks ? " needs you: " : " is done: ") + line);
      });
    }).catch(function (e) {
      var why = firstLine(e && e.message) || "It stopped.";
      mark(parent, child, { state: "failed", body: why + " Open it and say go." });
      note(parent, sub.title + " didn't finish: " + why);
    }).then(function () {
      delete running[child];
      var next = queued[child] && queued[child].shift();
      if (next) run(next.parent, next.sub);
      else refreshIfOnScreen(child, sub.title);
      if (window.bzRefreshPlan) window.bzRefreshPlan();
      paint();
    });
  }

  // One short line in the conversation that passed it down, when that one is in front.
  function note(parent, text) {
    if (now() === parent && window.bzNote) window.bzNote(text);
  }

  // ── What BeeZilla passed down this turn ──────────────────────────────────
  function take(list, parent) {
    if (!W() || !parent || !Array.isArray(list)) return;
    list.forEach(function (sub) {
      if (!sub || !SESSION.test(String(sub.sessionId))) return;
      var had = W().subCards(parent).some(function (c) { return c.session === sub.sessionId; });
      var state = sub.start ? "running" : "waiting";
      var ready = had
        ? Promise.resolve(mark(parent, sub.sessionId, { state: state, body: String(sub.brief || "").slice(0, 600) })).then(function () { return 1; })
        : putCard(parent, sub, state);
      ready.then(function (placed) {
        if (!placed) note(parent, "This board is full, so “" + sub.title + "” has no card here. You'll find it in History.");
        if (sub.start) run(parent, sub);
      });
    });
  }

  // "New board with these": the picked cards go down, and it waits for them to say what to do.
  function fromCards(cards) {
    var parent = now();
    if (!W() || !parent || !cards || !cards.length) return;
    var title = String(cards[0].title || cards[0].body || "Passed down").replace(/\s+/g, " ").slice(0, 60) || "Passed down";
    var s = settings();
    fetch("/api/buzzy/sessions", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: title, fresh: true, companyId: s.companyId || undefined }),
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      var child = j && j.session && j.session.id;
      if (!child) return note(parent, "I couldn't make that board just now.");
      var back = { kind: "session", style: "from", session: parent, title: "Main board", id: "from" };
      return W().addTo(child, [back].concat(cards)).then(function () {
        return putCard(parent, { sessionId: child, title: title, brief: cards.map(function (c) { return c.title || c.body; }).join(", ") }, "waiting");
      });
    }).catch(function () { note(parent, "I couldn't make that board just now."); });
  }

  // A card still saying "Working" whose page went away: its job's answer is there, or it stopped.
  function checkLost(board) {
    if (!W() || !board) return;
    W().subCards(board).forEach(function (c) {
      var lost = c.state === "failed" && c.body === LOST_WORDS;
      if (c.style === "from" || (c.state !== "running" && !lost) || running[c.session]) return;
      fetch("/api/buzzy/transcript?sessionId=" + encodeURIComponent(c.session), { credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (!j || running[c.session]) return;
          // The answer to THIS job: the reply after the message that carried it, never an older one.
          var list = j.messages || [], words = lost ? "From the main board" : String(c.body || "").slice(0, 80), answer = null;
          for (var i = list.length - 1; i >= 0; i--) {
            if (list[i].role !== "user" || String(list[i].content || "").indexOf(words) < 0) continue;
            for (var k = i + 1; k < list.length; k++) if (list[k].role === "assistant") { answer = list[k]; break; }
            break;
          }
          if (answer) W().setCard(board, c.id, { state: "done", body: firstLine(answer.content) });
          else if (!lost && Date.now() - (Number(c.at) || 0) > LOST_AFTER) W().setCard(board, c.id, { state: "failed", body: LOST_WORDS });
        }).catch(function () { /* next look */ });
    });
  }

  // ── The tabs ─────────────────────────────────────────────────────────────
  function bar() {
    var el = document.getElementById("obTabs");
    if (el) return el;
    var board = document.getElementById("obBoard");
    if (!board || !board.parentNode) return null;
    el = document.createElement("div");
    el.id = "obTabs";
    el.className = "ob-tabs bz-swipe hidden";   // one line you swipe on a phone
    el.setAttribute("role", "toolbar");
    el.setAttribute("aria-label", "Open boards");
    board.parentNode.insertBefore(el, board);
    return el;
  }
  function tabOf(id) { return tabs.filter(function (t) { return t.id === id; })[0] || null; }
  var painted = "";
  function paint() {
    var el = bar();
    if (!el) return;
    var here = opening || now();
    var show = tabs.length > 1 && !!tabOf(here);
    var sig = show ? JSON.stringify([here, tabs, Object.keys(running)]) : "";
    if (sig === painted && el.childNodes.length) return;
    painted = sig;
    el.classList.toggle("hidden", !show);
    el.textContent = "";
    if (!show) return;
    tabs.forEach(function (t, i) {
      var on = t.id === here;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "ob-tab" + (on ? " primary" : "");
      b.setAttribute("data-bz-icon", "board");
      if (on) b.setAttribute("aria-current", "page");
      b.textContent = t.title + (running[t.id] ? " · working" : "");
      b.addEventListener("click", function () { show_(t.id); });
      el.appendChild(b);
      if (i === 0) return;
      var x = document.createElement("button");
      x.type = "button";
      x.className = "ob-tab-x";
      x.setAttribute("data-bz-icon", "close");
      x.setAttribute("aria-label", "Close the " + t.title + " tab");
      x.title = "Close this tab. The board stays.";
      x.addEventListener("click", function () {
        tabs = tabs.filter(function (k) { return k.id !== t.id; });
        if (on) show_(tabs[0].id);
        paint();
      });
      el.appendChild(x);
    });
    // On a phone the row scrolls: the tab you are on stays in sight.
    var lit = el.querySelector(".ob-tab.primary");
    if (lit && el.scrollWidth > el.clientWidth) el.scrollLeft = Math.max(0, lit.offsetLeft - el.offsetLeft - 12);
  }
  // The job and company a tab's conversation is in, kept while you are on it, so coming back
  // puts them back (as opening it from History would).
  function remember() {
    var t = tabOf(now());
    if (!t) return;
    var s = settings();
    t.jobId = s.jobId || null;
    t.companyId = s.companyId || null;
  }
  function show_(id) {
    var t = tabOf(id);
    if (!t || !window.bzOpenSession) return;
    if (now() !== id) {
      remember();
      opening = id;
      window.bzOpenSession({ id: id, title: t.title, jobId: t.jobId || null, companyId: t.companyId || null });
      setTimeout(function () { if (opening === id) { opening = null; paint(); } }, 8000);
    }
    if (window.bzOpenBoard) window.bzOpenBoard(true);
    paint();
  }
  // Open a sub-board (or, `back`, the board one was passed down from) as a tab.
  function open(id, title, back) {
    var here = now();
    if (!SESSION.test(String(id)) || id === here) return;
    // The board you start from keeps your own view of it; only a newly opened one is framed.
    if (!tabOf(here) && here) tabs = [{ id: here, title: back ? "This board" : "Main board", framed: true }];
    if (!tabOf(id)) {
      var tab = { id: id, title: (back ? title || "Main board" : title) || "Board" };
      if (back) tabs = [tab].concat(tabs);
      else tabs.push(tab);
    }
    show_(id);
  }

  // The first time a tab is opened, its whole board is brought into view.
  function frame(id) {
    var t = tabOf(id);
    if (!t || t.framed) return;
    t.framed = true;
    setTimeout(function () {
      var board = now() === id && W() && W().current();
      if (board) board.fit();
    }, 700);
  }
  var last = null;
  function watch() {
    var here = now();
    if (opening && here === opening) { opening = null; frame(here); }
    if (here !== last) {
      last = here;
      // Another conversation altogether (New conversation, History): its tabs are not these.
      if (!opening && here && tabs.length && !tabOf(here)) tabs = [];
      if (here) setTimeout(function () { checkLost(here); }, 2500);
    }
    paint();
  }
  setInterval(watch, 700);
  window.addEventListener("resize", function () { painted = ""; paint(); });

  window.BeeZillaSubBoards = { take: take, open: open, fromCards: fromCards };
})();
