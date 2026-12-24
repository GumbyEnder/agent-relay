/**
 * BeeZilla asks: one question at a time, in a bar at the very top of every page.
 *
 * Owner, 2026-12-23 (issue #874): "maybe what we do is we move everything down, like the top bar down a
 * little bit. Say, I have a question for you about this. And we can click OK to answer. Maybe that's better
 * than this whole hovering over thing. We just move the whole website down, we have a little bar at the top
 * that says, BeeZilla would like to ask you about the following, and then you push OK, to engage with
 * BeeZilla. And then it'll give you the detailed question, you just get the summary at the top. That way
 * it's nice and simple." And: "it'll just give you a quick yes or no. You don't even have to answer that
 * further… rather than talk about it, you can have the yes or no button. Depending on what BeeZilla wants."
 *
 *  - A simple question has its Yes and No in the bar. One that hands over words, costs Honey Drops or has
 *    risk 4 or more has OK, which unfolds it right there: why, exactly what others would see, the price, the
 *    risk, and every answer.
 *  - "when you go back to BeeZilla, the cloud goes into BeeZilla. You click on it, and it'll talk to you about
 *    it right away": put off (Later) or closed (its X, Esc), the question goes into BeeZilla. A dot with how
 *    many wait sits on BeeZilla's face, top left and in the agents strip; pressing the face brings it back.
 *  - It never interrupts: not while the person types, talks, waits for an answer or holds something, not in
 *    full screen and not over an open box (busy()). The dot says meanwhile that something waits.
 *  - "Batch updates into a few predictable moments instead of a drip" (PRINCIPLES.md): it looks when a page
 *    opens and every 90 seconds while the page is in view, keeps at least a minute between two questions, and
 *    after a "not now" brings nothing by itself for half an hour, and that question not before tomorrow.
 *  - "It's here": when something they said yes to has come, or won't, the bar says so, once, and asks nothing
 *    (hivePerson.ts cameSince). A question goes first. It folds by itself, but not before somebody was there to read it.
 *
 * nav.js loads this on every page with the site's header, once. The bar lives in that header, so it stays
 * while you move between pages and everything pinned under the header follows it (--bz-chrome-h).
 * The server side is src/lib/buzzy/approvals.ts (docs/beezilla/HIVE.md). The same question as a card, and
 * every standing answer, are on Privacy and approvals (privacy.html), which borrows card() and risk().
 * Checked by scripts/probe-ask-bar.mjs (a browser) and scripts/test-sweep-ask-bar.mjs.
 */
(function () {
  "use strict";
  if (window.BeeZillaAsk) return;

  var API = "/api/buzzy/approvals";
  var MIN = 60 * 1000;
  var EVERY = 1.5 * MIN;        // how often it looks, while the page is in view
  var GAP = MIN;                // after an answer
  var QUIET = 30 * MIN;         // after "not now"
  var TOMORROW = 20 * 60 * MIN; // when a question that was put off may come by itself again
  var OPEN_MS = 240;            // ask-bar.css: how long the bar takes to open or fold

  var root = document.documentElement;
  var media = function (q) { return window.matchMedia ? window.matchMedia(q) : { matches: false }; };
  var phone = media("(max-width: 640px)");
  var still = media("(prefers-reduced-motion: reduce)");
  var CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>';

  // view: "" (no bar) · "short" (the summary) · "open" (unfolded) · "said" (what came of the answer).
  // came: what came of something they said yes to, waiting to be said. news: the number of the one on show, since when
  // (shown), and whether anybody was there (read). told: the last one said here.
  var S = { view: "", ask: null, next: null, came: null, news: 0, shown: 0, read: false, told: 0, waiting: 0, at: 0, opened: Date.now(), stop: 0, pressed: false, loose: false, back: null, focus: null };
  var bar = null, inner = null, live = null, timer = 0, foldTimer = 0;
  var typedAt = 0, touchedAt = 0, held = false;

  // ── small tools ──────────────────────────────────────────────────────────
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function button(cls, text, run) {
    var b = el("button", "bzq-btn " + cls, text);
    b.type = "button";
    b.addEventListener("click", run);
    return b;
  }
  function api(method, path, body) {
    var opts = { method: method, credentials: "same-origin", headers: {} };
    if (body) { opts.headers["content-type"] = "application/json"; opts.body = JSON.stringify(body); }
    return fetch(API + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok && !!j && j.ok !== false, status: r.status, body: j || {} }; });
    }).catch(function () { return { ok: false, status: 0, body: { error: "BeeZilla couldn't be reached. Try again in a moment." } }; });
  }
  function pageName() {
    var shell = window.BeeZillaShell;
    var key = String((shell && shell.currentKey) || location.pathname).replace(/[?#].*$/, "").replace(/\.html$/, "").replace(/\/+$/, "");
    return key.split("/").pop();
  }
  /** Pages with one job of their own (signing in, being welcomed, saying yes to a computer) are left alone. */
  function here() { return !/^(landing|login|join|shared|getting-started|device)$/.test(pageName()); }
  /** Privacy and approvals and the Hive page list every question themselves (the Hive's list is hidden while it is empty). */
  function listed() { return document.querySelector("#pvPage #asks, #hive #hvAsks"); }

  // ── one question, drawn the same wherever it is ──────────────────────────
  /** Does a yes need a look first? Words that leave, a price, or risk 4 and up. A plain Yes covers the next
      ones only at risk 3 or lower (`remembers`), and that stays true whichever way the scale is said to run. */
  function needsLook(a) { return !!((a.leaves && a.leaves.length) || a.honey > 0 || !a.remembers); }

  /** The risk mark: the number (or "4–7"), ten ticks and a word. */
  function risk(level, word) {
    var ends = String(level).split(/\D+/).map(Number);
    var low = ends[0] || 1, high = ends[1] || low;
    var mark = el("span", "bzq-risk");
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", "Risk " + (high > low ? low + " to " + high : low) + " of 10" + (word ? ", " + word : ""));
    mark.appendChild(el("b", "", String(level)));
    var ticks = el("span", "bzq-ticks");
    for (var i = 1; i <= 10; i++) ticks.appendChild(el("i", i <= low ? "on" : i <= high ? "may" : ""));
    mark.appendChild(ticks);
    if (word) mark.appendChild(el("em", "", word));
    return mark;
  }

  /**
   * The first lines of something long, whole: they end with a line or a sentence, never in the middle of a word.
   * "" when it is short enough to show as it is. (hive.js has the same.)
   */
  function firstLines(text, long) {
    var lines = text.split("\n"), most = Math.round(long * 0.6), first = "";
    if (text.length <= long && lines.length <= 14) return "";
    for (var i = 0; i < lines.length && i < 9 && (first.length < 80 || first.length + lines[i].length < most); i++) first += (i ? "\n" : "") + lines[i];
    if (first.length > most) {
      var part = first.slice(0, most), whole = /^[\s\S]*[.!?…]["'”’)]*(?=\s)/.exec(part);
      first = whole ? whole[0] : part.replace(/\s+\S*$/, "") + "…";
    }
    return first.replace(/\n\s*\d{1,3}\.$/, "").replace(/(?:\n+#{1,6} [^\n]*)+\s*$/, "").replace(/\s+$/, "");
  }
  /** Words that would leave, in `box`. Long ones show their first lines, and the rest is one press away. */
  function words(box, text) {
    var first = firstLines(text, 700), p = el("p", "", first || text);
    box.appendChild(p);
    if (!first) return box;
    var more = button("soft", "Read all of it", function () {
      var all = more.getAttribute("aria-expanded") !== "true";
      p.textContent = all ? text : first;
      more.textContent = all ? "Show less" : "Read all of it";
      more.setAttribute("aria-expanded", String(all));
    });
    more.setAttribute("aria-expanded", "false");
    box.appendChild(more);
    return box;
  }
  /** What a plain Yes settles besides this one. Always in words beside the button: nobody should find out afterwards. */
  var ALSO = "Yes also covers the next ones like this. You can change that in Privacy and approvals.";
  function sentence(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?…]$/.test(s) ? "" : ".") : ""; }

  /** Why, exactly what others would see, the price, the risk, and every answer. `pick` gets the one pressed. */
  function details(a, pick, later) {
    var d = el("div", "bzq-more");
    if (a.why) d.appendChild(el("p", "bzq-why", a.why));

    var leaves = a.leaves || [];
    var box = el("div");
    box.appendChild(el("p", "bzq-h", "What others will see"));
    if (leaves.length) {
      var sheet = el("dl", "bzq-sheet");
      leaves.forEach(function (l) { sheet.appendChild(el("dt", "", l.label)); sheet.appendChild(words(el("dd"), String(l.text || ""))); });
      box.appendChild(sheet);
      box.appendChild(el("p", "bzq-small", "Only these words leave, exactly as they are here."));
    } else box.appendChild(el("p", "bzq-small", "Nothing. No words of yours leave."));
    d.appendChild(box);

    var facts = el("ul", "bzq-facts");
    function fact(name, value, says) {
      var li = el("li");
      li.appendChild(el("span", "k", name));
      li.appendChild(typeof value === "string" ? el("b", "", value) : value);
      if (says) li.appendChild(el("span", "bzq-says", says));
      facts.appendChild(li);
    }
    if (a.honey > 0) fact("Price", Number(a.honey).toLocaleString() + (a.honey === 1 ? " Honey Drop" : " Honey Drops"), a.honeySays);
    else if (a.honeySays) fact("Honey Drops", a.honeySays.replace(/^Honey Drops are /, ""));
    fact("Risk", risk(a.risk, a.riskWord), sentence(a.riskSays));
    if (a.kind) fact("Kind", a.kind);
    d.appendChild(facts);

    var main = el("div", "bzq-acts main");
    main.appendChild(button("yes", a.yes || "Yes", function () { pick("yes"); }));
    main.appendChild(button("no", a.no || "No", function () { pick("no"); }));
    d.appendChild(main);
    if (a.remembers) d.appendChild(el("p", "bzq-also", ALSO));

    var more = el("div", "bzq-acts");
    if (a.remembers) more.appendChild(button("soft", "Just this once", function () { pick("once"); }));
    // Something about their private life is asked every time (docs/beezilla/HIVE.md).
    else if (a.risk < 10 && a.category !== "personal") more.appendChild(button("soft", "Always yes to this kind", function () { pick("always"); }));
    var talkLink = el("a", "bzq-btn soft", "Talk about it");
    talkLink.href = "/buzzy/talk?ask=" + encodeURIComponent(a.id);
    more.appendChild(talkLink);
    if (later) more.appendChild(button("soft", "Later", function () { pick("later"); }));
    d.appendChild(more);
    return d;
  }

  /** Send one answer from `box`: its buttons wait, a refusal is said in it, `done` gets what came of it. */
  function answer(a, which, box, done) {
    var bad = box.querySelector(".bzq-bad");
    var buttons = box.querySelectorAll("button:not(.bzq-x)");
    function wait(on) {
      Array.prototype.forEach.call(buttons, function (b) { b.disabled = on; });
      if (on) box.setAttribute("aria-busy", "true"); else box.removeAttribute("aria-busy");
    }
    bad.hidden = true;
    wait(true);
    return api("POST", "/" + encodeURIComponent(a.id), { answer: which }).then(function (r) {
      wait(false);
      // Answered in another window, or it waited too long: there is nothing left to answer here.
      if (!r.ok && /^(answered|expired|not_found)$/.test(r.body.code || "")) {
        done({ mood: "idle", over: true, text: r.body.error || "This was answered already.", rule: "" });
        changed();
        return;
      }
      if (!r.ok) {
        bad.textContent = r.body.error || "That didn't get through. Try again in a moment.";
        bad.hidden = false;
        return;
      }
      done(outcome(which, r.body.ask || a, r.body.rule));
      changed();
    });
  }
  /** What came of it: the server's own sentence, else a plain one. */
  function outcome(which, a, rule) {
    var no = which === "no";
    return {
      mood: a.status === "failed" ? "trouble" : no ? "idle" : "listening",
      text: a.outcome || (a.status === "failed" ? "That didn't work this time." : no ? "OK, BeeZilla won't." : "OK, BeeZilla is on it."),
      rule: rule && rule.rule === "auto" ? "From now on BeeZilla does this kind without asking" + (rule.covers ? ", " + rule.covers : "") + "." : "",
    };
  }
  /** Tell every list of questions on the page (this bar, Privacy and approvals) to look again. */
  function changed() {
    try { window.dispatchEvent(new CustomEvent("bz:asks")); } catch (_) { load(); }
  }

  /** The question as a card. `after(outcome)` once it has been answered. */
  function card(a, after) {
    var c = el("div", "bzq bzq-card");
    c.appendChild(heading(a.title));
    var bad = el("p", "bzq-bad");
    bad.setAttribute("role", "alert");
    bad.hidden = true;
    c.appendChild(details(a, function (which) { answer(a, which, c, after); }, false));
    c.appendChild(bad);
    return c;
  }
  function heading(text) {
    var h = el("p", "bzq-title", text);
    h.setAttribute("role", "heading");
    h.setAttribute("aria-level", "3");
    h.tabIndex = -1;
    return h;
  }

  // ── the bar ──────────────────────────────────────────────────────────────
  /** Into the site's header, above its first row. Null before nav.js has built the header. */
  function mount() {
    var head = document.querySelector("header.bz-chrome-head");
    if (!head) return null;
    if (!bar) {
      bar = el("div", "bzq");
      bar.id = "bzAskBar";
      bar.hidden = true;
      bar.setAttribute("role", "region");
      bar.setAttribute("aria-label", "A question from BeeZilla");
      inner = el("div", "bzq-in");
      bar.appendChild(inner);
      live = el("p");
      live.id = "bzAskSay";
      live.setAttribute("role", "status");
      live.setAttribute("aria-live", "polite");
      // Where the keyboard was before it came into the bar: it goes back there.
      bar.addEventListener("focusin", function (e) { if (e.relatedTarget && !bar.contains(e.relatedTarget)) S.focus = e.relatedTarget; });
      if (window.ResizeObserver) new ResizeObserver(measure).observe(bar);
    }
    if (bar.parentNode !== head) { head.insertBefore(bar, head.firstChild); head.appendChild(live); }
    return bar;
  }
  function measure() {
    var tall = bar.getBoundingClientRect().height;
    root.style.setProperty("--bz-ask-h", tall + "px");
    root.style.setProperty("--bz-ask-rest", Math.max(0, Math.ceil(bar.parentNode.getBoundingClientRect().height - tall)) + "px");
  }
  function say(text) { if (live) live.textContent = text; }

  /** BeeZilla's own face, standing still: only the one top left and its twin in the strip move. */
  function face(mood) {
    var img = el("img", "bzq-face");
    img.alt = "";
    img.setAttribute("data-bz-face-still", "");
    var url = "/buzzy/brand/zilla-icon/" + mood + ".gif";
    if (window.BeeZillaFace) window.BeeZillaFace.set(img, url); else img.src = url;
    return img;
  }

  function draw(view, came) {
    var a = S.ask;
    var had = bar.contains(document.activeElement);
    S.view = view;
    S.loose = phone.matches || view === "open" || (view === "said" && S.loose);
    root.classList.toggle("bz-ask-loose", S.loose);
    bar.classList.toggle("open", view === "open");
    bar.setAttribute("aria-label", S.news ? "News from BeeZilla" : "A question from BeeZilla");
    inner.textContent = "";

    var row = el("div", "bzq-row");
    row.appendChild(face(came ? came.mood : "talking"));
    var words = el("div", "bzq-words");
    words.appendChild(el("p", "bzq-lead", came ? came.lead || (came.over ? "About that question:" : "Thank you.") : "BeeZilla would like to ask you:"));
    words.appendChild(heading(came ? came.text : a.title));
    row.appendChild(words);

    if (view === "short") {
      var acts = el("div", "bzq-acts main");
      if (needsLook(a)) acts.appendChild(button("yes", "OK", unfold));
      else {
        acts.appendChild(button("yes", a.yes || "Yes", function () { pick("yes"); }));
        acts.appendChild(button("no", a.no || "No", function () { pick("no"); }));
        if (a.remembers) acts.appendChild(button("soft", "Just this once", function () { pick("once"); }));
        acts.appendChild(button("soft", "Why?", unfold));
      }
      if (!needsLook(a)) {
        var side = el("div", "bzq-side");
        side.appendChild(acts);
        side.appendChild(el("p", "bzq-also", ALSO));
        row.appendChild(side);
      } else row.appendChild(acts);
    } else if (view === "open") row.appendChild(details(a, pick, true));
    else if (came.link) {
      var there = el("div", "bzq-acts main"), read = el("a", "bzq-btn yes", came.link.label);
      read.href = came.link.href;
      // It opens as any link does; the bar has said its piece.
      read.addEventListener("click", function () { setTimeout(putOff, 0); });
      there.appendChild(read);
      row.appendChild(there);
    } else if (came.rule) {
      var note = el("div", "bzq-acts");
      note.appendChild(el("span", "", came.rule));
      var change = el("a", "bzq-btn soft", "Change this");
      change.href = "/buzzy/privacy#rules";
      note.appendChild(change);
      row.appendChild(note);
    }
    var x = el("button", "bzq-x");
    x.type = "button";
    x.innerHTML = CLOSE;
    x.setAttribute("aria-label", came ? "Close" : "Close. The question waits in BeeZilla's face");
    x.addEventListener("click", function () { putOff(); });
    row.appendChild(x);
    var bad = el("p", "bzq-bad");
    bad.setAttribute("role", "alert");
    bad.hidden = true;
    (view === "open" ? row.querySelector(".bzq-more") : words).appendChild(bad);
    inner.appendChild(row);
    if (had && view === "open") row.querySelector(".bzq-title").focus({ preventScroll: true });
    paintDot();
  }

  /** Bring a question. `pressed`: the person asked for it (BeeZilla's face), so it opens at once. */
  function show(a, pressed) {
    if (!mount()) return;
    clearTimeout(foldTimer);
    noted();
    S.ask = a;
    S.pressed = !!pressed;
    S.focus = null;
    S.back = null;
    bar.hidden = false;
    draw(pressed && needsLook(a) ? "open" : "short");
    void bar.offsetHeight;            // from nothing, so that it opens instead of jumping
    bar.classList.add("on");
    say("BeeZilla would like to ask you: " + a.title);
    if (!pressed) return;
    S.focus = document.activeElement;
    toTop();
    (S.view === "open" ? inner.querySelector(".bzq-title") : inner.querySelector(".bzq-btn")).focus({ preventScroll: true });
  }
  /** What came of something they said yes to. It asks nothing, and is said once. */
  function tellCame(c) {
    if (!mount()) return;
    clearTimeout(foldTimer);
    S.news = c.id;
    S.shown = Date.now();
    S.read = S.loose = false;
    S.focus = S.back = null;
    bar.hidden = false;
    draw("said", { mood: c.good ? "done" : "idle", lead: "News from BeeZilla:", text: c.says, link: c.link, rule: "" });
    void bar.offsetHeight;
    bar.classList.add("on");
    say("News from BeeZilla: " + c.says);
    foldIn(MIN);
  }
  /** It was said: never again, here or in another window. */
  function noted() {
    if (!S.news) return;
    api("POST", "/came", { id: S.news });
    S.told = S.news;
    S.news = 0;
    S.came = null;
  }
  function unfold() {
    draw("open");
    toTop();
  }
  /** An unfolded question is read from its top; the person comes back to where they were afterwards. */
  function toTop() {
    if (!S.loose || window.scrollY < 1) return;
    S.back = window.scrollY;
    window.scrollTo(0, 0);
  }

  function pick(which) {
    var a = S.ask;
    if (which === "later") {
      api("POST", "/" + encodeURIComponent(a.id), { answer: "later" });
      putOff();
      return;
    }
    answer(a, which, inner, function (came) {
      S.waiting = Math.max(0, S.waiting - 1);
      S.next = null;
      keepQuiet(GAP);
      if (S.ask !== a || !S.view) return;   // closed meanwhile: the answer still counts
      var had = bar.contains(document.activeElement) || document.activeElement === document.body;
      draw("said", came);
      say(came.text + " " + came.rule);
      if (had) focusBack();
      foldIn(Math.min(12000, 4000 + (came.text.length + came.rule.length) * 50));
    });
  }
  /** What came of it folds away by itself, but never from under a pointer or a keyboard. */
  function foldIn(ms) {
    clearTimeout(foldTimer);
    foldTimer = setTimeout(function () {
      if (S.view !== "said") return;
      if (bar.matches(":hover") || bar.contains(document.activeElement)) { foldIn(1500); return; }
      // News waits until somebody is there, and then as long as it takes to read.
      if (S.news && (document.hidden || touchedAt < S.shown)) { foldIn(1500); return; }
      if (S.news && !S.read) { S.read = true; foldIn(12000); return; }
      fold();
    }, ms);
  }
  /** Not now: the question goes into BeeZilla and nothing comes by itself for a while. */
  function putOff() {
    if (S.view === "said") { fold(); return; }
    keepQuiet(QUIET, S.ask.id);
    S.next = S.next || S.ask;
    S.waiting = Math.max(1, S.waiting);
    fold(true);
  }
  function fold(into) {
    if (!S.view) return;
    clearTimeout(foldTimer);
    var from = bar.getBoundingClientRect();
    var had = bar.contains(document.activeElement);
    S.view = "";
    if (S.news) { noted(); keepQuiet(GAP); }
    bar.classList.remove("on");
    paintDot();
    if (into) flyIn(from);
    if (had) focusBack();
    setTimeout(function () {
      if (S.view) return;                   // another one came meanwhile
      bar.hidden = true;
      inner.textContent = "";
      S.loose = false;
      root.classList.remove("bz-ask-loose");
      if (S.back !== null) window.scrollTo(0, S.back);
      S.back = null;
      come();
    }, still.matches ? 0 : OPEN_MS + 20);
  }
  function focusBack() {
    var to = S.focus && S.focus.isConnected && S.focus !== document.body ? S.focus : null;
    if (to) to.focus({ preventScroll: true });
    else if (document.activeElement && bar.contains(document.activeElement)) document.activeElement.blur();
  }
  /** "The cloud goes into BeeZilla": the bar shrinks into the dot on the face. */
  function flyIn(from) {
    var home = document.querySelector("a[data-bz-home] img.bz-face");
    var twin = document.querySelector('#bzAgents .bzag-item[data-agent="bzilla"] .bzag-av');
    var top = home && home.getClientRects().length;
    var to = top ? home : twin;
    if (still.matches || !to || !to.getClientRects().length || !to.animate || from.bottom <= 0) return;
    var r = to.getBoundingClientRect();
    var x = (top ? r.left + 19 : r.right - 20) - from.left;
    var y = (top ? r.top - from.height - 6 : r.top - 8) - from.top;   // the header comes up as the bar folds
    var g = el("div", "bzq-ghost");
    g.style.cssText = "left:" + from.left + "px;top:" + from.top + "px;width:" + from.width + "px;height:" + from.height + "px";
    document.body.appendChild(g);
    g.animate([
      { opacity: 0.1, transform: "none" },
      { opacity: 1, transform: "translate(" + x + "px," + y + "px) scale(" + 28 / from.width + "," + 28 / from.height + ")" },
    ], { duration: 300, easing: "cubic-bezier(.5,0,.8,.5)" }).onfinish = function () { g.remove(); };
  }

  // ── the dot on BeeZilla's face ───────────────────────────────────────────
  function paintDot() {
    var n = (!S.view || S.news) && here() ? S.waiting : 0;
    root.classList.toggle("bz-asks", n > 0);
    if (n) root.style.setProperty("--bz-asks", '"' + (n > 9 ? "9+" : n) + '"');
    mark();
  }
  /** The dot in words, on both faces. agents.js calls this too, each time it has drawn the strip again. */
  function mark() {
    var on = root.classList.contains("bz-asks");
    var words = S.waiting === 1 ? "BeeZilla has a question for you. Press to see it." : "BeeZilla has " + S.waiting + " questions for you. Press to see one.";
    tell(document.querySelector("a[data-bz-home]"), on && !root.hasAttribute("data-bz-agent"), words);
    tell(document.querySelector('#bzAgents .bzag-item[data-agent="bzilla"]'), on, words);
  }
  function tell(n, on, words) {
    if (!n) return;
    var was = n.getAttribute("data-bzq-was");
    if (on) {
      if (was === null) n.setAttribute("data-bzq-was", n.getAttribute("title") || n.getAttribute("data-bz-tip") || "");
      n.setAttribute("title", words);
      n.setAttribute("aria-description", words);
    } else if (was !== null) {
      if (was) n.setAttribute("title", was); else n.removeAttribute("title");
      n.removeAttribute("aria-description");
      n.removeAttribute("data-bzq-was");
    }
  }
  /** BeeZilla's face was pressed. True when that showed a question; false: the press does what it always does. */
  function fromFace() {
    if ((S.view && !S.news) || !S.waiting || !here()) return false;
    var list = listed();
    if (list && !list.hidden) {
      list.scrollIntoView({ behavior: still.matches ? "auto" : "smooth" });
      var first = list.querySelector(".bzq-title, .hv-ask .btn");
      if (first) first.focus({ preventScroll: true });
      return true;
    }
    // One that was put off is not "next" for the server any more, but it still waits: the list has it.
    (S.next ? Promise.resolve(S.next) : api("GET", "").then(function (r) { return (r.body.waiting || [])[0]; })).then(function (a) {
      if (a && (!S.view || S.news)) show(a, true); else if (!a) load();
    });
    return true;
  }

  // ── when it may speak ────────────────────────────────────────────────────
  var KEEP = "bz.asks";                     // { quiet: until when, off: { question: when it was put off } }
  var mine = null;                          // the same, for a browser that keeps nothing
  function kept() {
    var m = mine;
    try { m = JSON.parse(localStorage.getItem(KEEP)) || m; } catch (_) { /* private mode */ }
    return { quiet: (m && Number(m.quiet)) || 0, off: (m && m.off) || {} };
  }
  function keepQuiet(ms, id) {
    var m = kept(), now = Date.now();
    m.quiet = Math.max(m.quiet, now + ms);
    if (id) m.off[id] = now;
    Object.keys(m.off).forEach(function (k) { if (now - m.off[k] > TOMORROW) delete m.off[k]; });
    mine = m;
    try { localStorage.setItem(KEEP, JSON.stringify(m)); } catch (_) { /* private mode */ }
  }
  function mayCome(a, now) {
    var m = kept();
    return now >= m.quiet && !(now - (m.off[a.id] || 0) < TOMORROW);
  }
  function boxOpen() {
    return Array.prototype.some.call(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], .bz-pilot'), function (d) {
      return !d.classList.contains("min") && d.getClientRects().length > 0 && window.getComputedStyle(d).visibility !== "hidden";
    });
  }
  function writing(now) {
    var at = document.activeElement;
    if (!at || !(at.isContentEditable || /^(textarea|text|search|email|url|password|tel|number)$/.test(at.type || ""))) return false;
    return !!(at.isContentEditable ? at.textContent : at.value) || now - typedAt < 10000;
  }
  /** Not now: they are typing, talking, being answered, holding something, or looking at an open box. */
  function busy() {
    var now = Date.now();
    var v = (window.BeeZillaVoice && window.BeeZillaVoice.state && window.BeeZillaVoice.state()) || {};
    return !!(document.hidden || held || writing(now) || v.mic || v.speaking || v.sending || document.getElementById("thinkingIndicator") ||
      ["bz-focus", "bz-kb", "bz-agents-drawer"].some(function (c) { return root.classList.contains(c); }) ||
      // In the middle of something on the page. A page that has just opened is a good moment.
      (now - touchedAt < 4000 && now - S.opened > 3000) ||
      // On a phone the bar is at the top of the page, not over it: further down, the dot says it.
      (phone.matches && window.scrollY > 120) || boxOpen());
  }

  /** The next question, if there is one and this is a moment for it. Then: when to look again. */
  function come() {
    clearTimeout(timer);
    var now = Date.now(), wait = Math.max(1000, S.at + EVERY - now);
    var asks = S.next && mayCome(S.next, now), tells = !asks && S.came && now >= kept().quiet;
    if ((asks || tells) && !S.view && here() && !listed()) {
      if (busy()) wait = Math.min(wait, 3000); else if (asks) show(S.next); else tellCame(S.came);
    }
    paintDot();
    if (!S.stop && !document.hidden) timer = setTimeout(function () { if (Date.now() - S.at >= EVERY) load(); else come(); }, wait);
  }
  function load() {
    clearTimeout(timer);
    var out = false;
    try { out = localStorage.getItem("bz_identity") === "null"; } catch (_) { /* ask the server */ }
    if (S.stop || out || !here()) { paintDot(); return; }
    S.at = Date.now();
    api("GET", "/next").then(function (r) {
      // Signed out: not before the next page. A server without questions (404, 501): not at all.
      if (r.status === 401 || r.status === 404 || r.status === 501) { S.stop = r.status; S.next = null; S.waiting = 0; }
      if (r.ok) { S.next = r.body.ask || null; S.waiting = Number(r.body.waiting) || (S.next ? 1 : 0); S.came = r.body.came && r.body.came.id > S.told ? r.body.came : null; }
      // Seen in another window, or on the Hive page.
      if (r.ok && S.news && !(S.came && S.came.id >= S.news)) { S.told = S.news; S.news = 0; fold(); return; }
      // Answered somewhere else, and only the summary is on show: it goes quietly.
      if (r.ok && S.view === "short" && !S.pressed && !(S.next && S.next.id === S.ask.id)) { fold(); return; }
      come();
    });
  }

  // ── "Talk about it": /buzzy/talk?ask=<id> ────────────────────────────────
  function opening(a) {
    var lines = ["You'd like to talk about this question of mine:", "**" + a.title + "**"];
    if (a.why) lines.push(a.why);
    if (a.leaves && a.leaves.length) lines.push("What others would see:\n" + a.leaves.map(function (l) { return l.label + ": " + l.text; }).join("\n"));
    if (a.honey > 0) lines.push("It would cost " + a.honey + " Honey Drops." + (a.honeySays ? " " + a.honeySays : ""));
    else if (a.honeySays) lines.push(a.honeySays);
    lines.push("The risk is " + a.risk + " of 10" + (a.riskWord ? " (" + a.riskWord + ")" : "") + (a.riskSays ? ": " + a.riskSays : "") + ". What would you like to know? You can answer it any time by pressing my face at the top.");
    return lines.join("\n\n");
  }
  function talk(id) {
    if (!id) return;
    var known = S.ask && S.ask.id === id ? S.ask : S.next && S.next.id === id ? S.next : null;
    if (S.view) putOff();
    (known ? Promise.resolve(known) : api("GET", "").then(function (r) {
      return [].concat(r.body.waiting || [], r.body.done || []).filter(function (a) { return a.id === id; })[0];
    })).then(function (a) {
      if (!a) return;
      var tries = 0;
      (function when() {
        var t = window.BeeZillaTalk;
        if (t && t.about && window.bzOpenBoard) t.about(opening(a), "About your question “" + a.title + "” ");
        else if (++tries < 80) setTimeout(when, 100);
      })();
    });
  }
  /** Talk opened at that address (a link, a reload): nav.js hands it over when Talk was already here. */
  function fromAddress() {
    var id = null;
    try { id = /^(talk|buzzy)$/.test(pageName()) ? new URLSearchParams(location.search).get("ask") : null; } catch (_) { /* old browsers */ }
    if (!id) return;
    try { history.replaceState(history.state, "", "/buzzy/talk"); } catch (_) { /* best effort */ }
    talk(id);
  }

  // ── start ────────────────────────────────────────────────────────────────
  function onPage() {
    S.opened = Date.now();
    if (S.stop === 401) S.stop = 0;
    if (S.view && (!here() || listed())) fold();
    fromAddress();
    if (Date.now() - S.at > 3000) load(); else come();
  }
  ["pointerdown", "wheel", "touchmove", "keydown"].forEach(function (type) {
    window.addEventListener(type, function () { touchedAt = Date.now(); if (type === "pointerdown") held = true; }, { capture: true, passive: true });
  });
  ["pointerup", "pointercancel", "dragend", "blur"].forEach(function (type) {
    window.addEventListener(type, function () { held = false; }, { capture: true, passive: true });
  });
  window.addEventListener("input", function () { typedAt = Date.now(); }, { capture: true, passive: true });
  // Before nav.js, which takes the same press home (its listener is on the document, this one on the window).
  window.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest("a[data-bz-home]") : null;
    if (a && !root.hasAttribute("data-bz-agent") && fromFace()) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  // Esc closes it like its X: an unfolded question from anywhere, the summary and news only from inside it.
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || e.defaultPrevented || !S.view) return;
    if ((S.view === "short" || S.news) && !bar.contains(document.activeElement)) return;
    if (boxOpen()) return;
    e.preventDefault();
    putOff();
  });
  document.addEventListener("visibilitychange", function () {
    // News may have been seen in another window meanwhile.
    if (document.hidden) clearTimeout(timer); else if (S.came || Date.now() - S.at >= EVERY) load(); else come();
  });
  window.addEventListener("bz:page", onPage);
  window.addEventListener("bz:agent", mark);
  window.addEventListener("bz:asks", load);
  // Answered or put off in another tab of this browser.
  window.addEventListener("storage", function (e) { if (e.key === KEEP) load(); });

  window.BeeZillaAsk = { fromFace: fromFace, mark: mark, talk: talk, card: card, risk: risk, waiting: function () { return S.waiting; } };
  // Privacy and approvals may have been waiting for card() and risk().
  try { window.dispatchEvent(new CustomEvent("bz:ask-ready")); } catch (_) { /* old browsers */ }
  onPage();
})();
