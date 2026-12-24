/* hive.js — the Hive page: a person's BeeZilla at work with other people's (issue #874).
 *
 * Owner, 2026-12-23: "the hive. The hive is going to start asking and revealing what people need and
 * how those people interact with each other." And: "it's figuring out what other people have that's
 * valuable, giving and exchanging and negotiating, and everything goes through approval. By the human."
 *
 * Top to bottom, one thing at a time:
 *   1. One sentence that says what is going on, with the one button that fits it.
 *   2. What waits for a yes, with the exact words others would see.
 *   3. The honeycomb: each need or have is a big cell, each talk about it a smaller one touching it.
 *      Pressing a talk opens the whole conversation.
 *   4. Two boxes to ask for something, or offer something, yourself.
 *   5. Look around: what others need and have (loaded only when it is opened).
 *   6. The person's skills.   7. What BeeZilla did lately, and its share of AI use.
 *
 * The APIs are docs/beezilla/HIVE.md: /api/buzzy/hive, approvals, advocate, skills. Words that came
 * from the Hive were written by strangers' agents: they go in through textContent and nowhere else.
 *
 * The page asks again every 20 seconds while something is going on and it is being looked at, every
 * 60 otherwise, and stops when it has been left (nav.js runs this file again on the next visit).
 * What is on the page is changed in place, never drawn again: no flicker, and the keyboard's place
 * is kept. Things move only when something really happened.
 */
(function () {
  "use strict";
  var root = document.getElementById("hive");
  if (!root || root.hvOn) return;
  root.hvOn = true;

  var API = "/api/buzzy/";
  var BUSY_MS = 20000, QUIET_MS = 60000;
  /** Questions shown at once; the rest are one press away. */
  var ASKS_SHOWN = 3;
  /** Talks around one cell; the rest are in its window. */
  var TALKS_SHOWN = 5;
  var DONE_SHOWN = 1;

  var S = {
    hive: null, asks: null, adv: null, skills: null,
    trouble: false, asksBad: false, signedOut: false,
    said: {}, inline: {}, order: [], allAsks: false, allDone: false,
    seen: null, loads: 0, at: 0, now: "", around: null, skillsN: -1,
  };

  // ── Small things ────────────────────────────────────────────────────────────────────────
  function $(id) { return root.querySelector("#" + id); }
  function el(tag, cls, words) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (words !== undefined && words !== null) n.textContent = words;
    return n;
  }
  function add(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  /** Only when it changed: a live region says a sentence once, and a selection survives. */
  function put(n, words) { if (n.textContent !== words) n.textContent = words; return n; }
  function str(v) { return typeof v === "string" ? v : v === undefined || v === null ? "" : String(v); }
  function list(v) { return Array.isArray(v) ? v : []; }
  function num(v) { return typeof v === "number" && isFinite(v) ? v : null; }
  function enc(v) { return encodeURIComponent(str(v)); }
  function count(n, one, many) { return n.toLocaleString() + " " + (n === 1 ? one : many); }
  function drops(n) { return count(n, "Honey Drop", "Honey Drops"); }
  function calm() { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); }

  // Lucide's lines (ISC), square ends like everything here.
  var ICONS = {
    talk: '<path d="M21 4v13H9l-6 5V4Z"/>',
    you: '<path d="M12 4v10"/><path d="M12 19v.5"/>',
    check: '<path d="M4 12.5 9.5 18 20 6.5"/>',
    end: '<path d="M6 6l12 12M18 6 6 18"/>',
    look: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>',
    drop: '<path d="M12 2.5 19 13a8 8 0 1 1-14 0Z"/>',
    lock: '<rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    down: '<path d="m5 9 7 7 7-7"/>',
    plus: '<path d="M12 4v16M4 12h16"/>',
  };
  function icon(name) {
    var s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[name];
    return s;
  }
  function button(words, cls, does) {
    var b = el("button", "btn" + (cls ? " " + cls : ""), words);
    b.type = "button";
    if (does) b.addEventListener("click", function () { does(b); });
    return b;
  }

  /** One request. Always answers { ok, status, data }: a refusal is a value, never a throw. */
  function call(method, path, body, ms) {
    var stop = window.AbortController ? new AbortController() : null;
    var late = setTimeout(function () { if (stop) stop.abort(); }, ms || 30000);
    return fetch(API + path, {
      method: method, credentials: "same-origin", signal: stop ? stop.signal : undefined,
      headers: body ? { accept: "application/json", "content-type": "application/json" } : { accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (j) { return { ok: r.ok && !!j && j.ok !== false, status: r.status, data: j || {} }; });
    }).catch(function () { return { ok: false, status: 0, data: {} }; }).then(function (x) { clearTimeout(late); return x; });
  }
  function why(r, otherwise) { return str(r.data.error) || otherwise || "BeeZilla couldn't be reached. Nothing changed. Try again."; }

  /** Children of `box` made to match `items`, keeping every node whose key is still there. */
  function match(box, items, keyOf, make, update) {
    var had = {}, i, n;
    for (i = 0; i < box.children.length; i++) had[box.children[i].getAttribute("data-key")] = box.children[i];
    var held = box.contains(document.activeElement) ? document.activeElement : null;
    var before = null;
    items.forEach(function (it, at) {
      var k = keyOf(it);
      n = had[k];
      if (n) delete had[k]; else { n = make(it); n.setAttribute("data-key", k); }
      if (update) update(n, it, at);
      var place = before ? before.nextSibling : box.firstChild;
      if (n !== place) box.insertBefore(n, place);
      before = n;
    });
    Object.keys(had).forEach(function (k) { had[k].remove(); });
    // Moving a node drops the keyboard's place: give it back.
    if (held && held.isConnected && document.activeElement !== held) held.focus({ preventScroll: true });
  }

  /** A thing that can be put on the Idea Board (docs/BEEZILLA-SCREEN-RULES.md). */
  function drag(n, title, body) {
    n.draggable = true;
    n.classList.add("hv-drag");
    n.setAttribute("data-bz-card", JSON.stringify({ kind: "note", title: str(title).slice(0, 120), body: str(body).slice(0, 4000) }));
    return n;
  }
  root.addEventListener("dragstart", function (e) {
    var n = e.target.closest && e.target.closest("[data-bz-card]");
    if (!n) return;
    try {
      e.dataTransfer.setData("application/x-beezilla-card", n.getAttribute("data-bz-card"));
      e.dataTransfer.effectAllowed = "copy";
    } catch { /* best effort */ }
  });

  // ── Faces: the real art, never drawn here ───────────────────────────────────────────────
  // The person's BeeZilla wears the face that fits what happened. The other side is always the same
  // grey bee with its number: there is nothing to know about it, and nothing is made up.
  var FACES = "/buzzy/brand/zilla-icon/";
  function face(mood) {
    var f = el("span", "hv-face " + (mood === "them" ? "is-them" : "is-me")), img = document.createElement("img");
    img.alt = ""; img.draggable = false;
    f.appendChild(img);
    if (mood === "them") img.src = "/buzzy/zillas/bee.webp";
    else { img.setAttribute("data-bz-face-still", ""); wear(f, mood); }
    return f;
  }
  function wear(f, mood) {
    var img = f.querySelector("img"), url = FACES + mood + ".gif";
    if (img.getAttribute("data-hv-mood") === mood) return;
    img.setAttribute("data-hv-mood", mood);
    if (window.BeeZillaFace) window.BeeZillaFace.set(img, url); else { img.setAttribute("data-bz-face", url); img.src = url; }
  }

  // ── What came in ────────────────────────────────────────────────────────────────────────
  function talks() { return S.hive ? list(S.hive.talks) : []; }
  function goals() { return S.hive ? list(S.hive.goals) : []; }
  function going(t) { return t.state === "talking" || t.state === "asking" || t.state === "dealt"; }
  function waiting() { return list(S.asks).filter(function (a) { return !S.said[a.id]; }); }
  function where() {
    if (S.signedOut) return "signed_out";
    if (S.trouble) return "trouble";
    if (!S.hive) return "loading";
    return S.hive.off ? str(S.hive.off) : "on";
  }
  function empty() {
    return !talks().length && !goals().some(function (g) { return g.state !== "stopped"; }) && !list(S.asks).length;
  }

  /** Ask for all of it again. An answer that was overtaken by a newer question is dropped. */
  function load() {
    var mine = ++S.loads;
    return Promise.all([call("GET", "hive"), call("GET", "approvals"), call("GET", "advocate")]).then(function (r) {
      if (!alive() || mine !== S.loads) return;
      S.at = Date.now();
      S.signedOut = r.some(function (x) { return x.status === 401; });
      S.trouble = !S.signedOut && !r[0].ok;
      if (r[0].ok) S.hive = r[0].data;
      S.asksBad = !r[1].ok;
      if (r[1].ok) { S.asks = list(r[1].data.waiting); S.scale = str(r[1].data.scale); }
      if (r[2].ok) S.adv = r[2].data;
      paint();
      if (!S.signedOut && S.hive && (S.skills === null || num(S.hive.skills) !== S.skillsN)) loadSkills();
    });
  }
  function loadSkills() {
    S.skillsN = S.hive ? num(S.hive.skills) : -1;
    return call("GET", "skills").then(function (r) {
      if (!alive()) return;
      if (r.ok) S.skills = list(r.data.skills);
      paintSkills();
    });
  }

  function paint() {
    root.setAttribute("data-state", where());
    paintTop();
    paintAsks();
    paintComb();
    paintActs();
    paintAround();
    paintLately();
  }

  // ── 1. What is going on ─────────────────────────────────────────────────────────────────
  // Each way of being off has the one button that fixes it.
  var OFF = {
    signed_out: { says: "Sign in to see your BeeZilla on the Hive.", more: "", act: "Sign in", href: "/buzzy/landing" },
    trouble: { says: "This page can't reach BeeZilla right now.", more: "Nothing is lost. It tries again by itself.", act: "Try again now", does: again },
    unreachable: { says: "The Hive can't be reached right now.", more: "BeeZilla tries again by itself.", act: "Try again now", does: again },
    lockdown: { says: "The Hive is off in Lockdown.", more: "Nothing of yours leaves, so BeeZilla talks to nobody there.", act: "Change the mode", href: "/buzzy/privacy#mode" },
    not_chosen: { says: "Your BeeZilla isn't on the Hive yet.", more: "One choice first: how much of your AI use may it spend?", act: "Choose how much AI use BeeZilla may spend", href: "/buzzy/privacy#share" },
    paused: { says: "Your BeeZilla is paused.", more: "It does nothing by itself until you start it again.", act: "Start again", does: startAgain },
  };
  function headline() {
    var off = OFF[where()];
    if (off) return { says: off.says, more: off.more };
    if (!S.hive) return { says: "Looking at the Hive…", more: "" };
    var n = talks().filter(going).length, q = waiting().length, more;
    if (S.asksBad) more = "Your questions couldn't be loaded. It tries again by itself.";
    else if (q) more = q === 1 ? "One question waits for your yes." : q + " questions wait for your yes.";
    else if (empty()) more = "Tell it what takes you too long, or what you're good at.";
    else more = "Nothing needs you right now.";
    if (S.adv && S.adv.status === "resting" && !q && S.adv.says) more = str(S.adv.says);
    if (n) return { says: "Your BeeZilla is talking to " + (n === 1 ? "1 other." : n + " others."), more: more };
    if (empty()) return { says: "Nothing is going on yet.", more: more };
    if (goals().some(function (g) { return g.state === "on"; })) return { says: "Your BeeZilla is looking around for you.", more: more };
    if (q) return { says: q === 1 ? "BeeZilla has a question for you." : "BeeZilla has " + q + " questions for you.", more: more };
    return { says: "Your BeeZilla has nothing to do right now.", more: "Tell it what takes you too long, or what you're good at." };
  }
  function paintTop() {
    var at = where(), off = OFF[at], h = headline(), n = talks().filter(going).length;
    put($("hvSays"), h.says);
    put($("hvMore"), S.now || h.more);
    root.querySelector(".hv-top").classList.toggle("is-off", !!off);
    // The picture says the same: your bee, touching the ones it talks to.
    var cells = [{ k: "me", mood: { trouble: "trouble", unreachable: "trouble", loading: "working", on: n ? "talking" : "idle" }[at] || "idle" }];
    if (at === "lockdown") cells.push({ k: "lock" });
    else if (at === "on" && n) {
      for (var i = 0; i < Math.min(n, n > 3 ? 2 : 3); i++) cells.push({ k: "them" + i });
      if (n > 3) cells.push({ k: "more", words: "+" + (n - 2) });
    } else cells.push({ k: "none0" }, { k: "none1" });
    match($("hvScene"), cells, function (c) { return c.k; }, function (c) {
      if (c.k === "me") return add(el("span", "hv-hex is-me"), face(c.mood));
      if (c.k === "lock") return add(el("span", "hv-hex is-lock"), icon("lock"));
      if (c.k === "more") return el("span", "hv-hex is-more");
      return c.k.indexOf("them") === 0 ? add(el("span", "hv-hex"), face("them")) : el("span", "hv-hex is-none");
    }, function (node, c) {
      if (c.k === "me") wear(node.firstChild, c.mood);
      if (c.k === "more") { if (!node.firstChild) node.appendChild(el("span")); put(node.firstChild, c.words); }
    });
    // One button: what fixes it when it is off, or "Look now".
    var fix = $("hvFix"), want = off ? at : at === "on" ? "now" : "";
    if (fix.getAttribute("data-for") !== want) {
      fix.setAttribute("data-for", want);
      clear(fix);
      if (off && off.href) { var a = el("a", "btn", off.act); a.href = off.href; fix.appendChild(a); }
      else if (off) fix.appendChild(button(off.act, "", off.does));
      else if (want === "now") { var b = button("Look now", "alt", lookNow); b.insertBefore(icon("look"), b.firstChild); fix.appendChild(b); }
    }
    var honey = $("hvHoney"), has = S.hive && S.hive.honey ? num(S.hive.honey.wallet) : null;
    honey.hidden = has === null || S.signedOut;
    if (has !== null) {
      if (!honey.firstChild) add(honey, icon("drop"), el("span"));
      put(honey.lastChild, drops(has));
      var held = num(S.hive.honey.held);
      honey.title = "Your Honey Drops." + (held ? " " + held + " more " + (held === 1 ? "is" : "are") + " held for a trade." : "");
    }
  }
  function busy(b, words) { b.disabled = true; b.setAttribute("data-was", b.textContent); if (words) (b.lastChild || b).textContent = words; }
  function again(b) { busy(b, "Trying…"); load().then(function () { if (b.isConnected) { b.disabled = false; put(b, "Try again now"); } plan(); }); }
  function startAgain(b) {
    busy(b, "Starting…");
    call("PUT", "advocate", { paused: false }).then(function (r) {
      if (!r.ok) { b.disabled = false; put(b, "Start again"); return note(why(r)); }
      load().then(plan);
    });
  }
  /** A short word under the sentence, for a little while. */
  var noteTimer = 0;
  function note(words, ms) {
    clearTimeout(noteTimer);
    S.now = words;
    paintTop();
    noteTimer = setTimeout(function () { S.now = ""; if (alive()) paintTop(); }, ms || 12000);
  }
  function lookNow(b) {
    b.disabled = true;
    call("POST", "advocate/now", {}).then(function (r) {
      note(r.ok ? str(r.data.says) || "BeeZilla is looking around for you now." : why(r));
      setTimeout(function () { if (alive()) load(); }, 3000);
      setTimeout(function () { if (b.isConnected) b.disabled = false; }, 6000);
    });
  }

  // ── 2. What waits for a yes ─────────────────────────────────────────────────────────────
  /** How private it is, as a cell that fills up: the number and the word say the same. */
  function riskMark(a) {
    var n = Math.max(1, Math.min(10, Math.round(num(a.risk) || 1))), id = "hvR" + str(a.id).replace(/\W/g, "") + Math.random().toString(36).slice(2, 6);
    var s = el("span", "hv-risk");
    var g = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    g.setAttribute("viewBox", "0 0 30 34"); g.setAttribute("aria-hidden", "true");
    var hex = "M15 1.5 28.4 9.25V24.75L15 32.5 1.6 24.75V9.25Z", top = 32.5 - 31 * n / 10;
    g.innerHTML = '<clipPath id="' + id + '"><rect x="0" y="' + top.toFixed(1) + '" width="30" height="34"/></clipPath><path d="' + hex + '" fill="#111" stroke="none"/><path d="' + hex + '" fill="#5E5E5E" stroke="none" clip-path="url(#' + id + ')"/><path d="' + hex + '" fill="none" stroke="#B5B5B5" stroke-width="2"/><text x="15" y="22.2" text-anchor="middle">' + n + "</text>";
    add(s, g, el("span", "", str(a.riskWord) || "risk " + n + " of 10"));
    s.title = S.scale || "1 means nobody could learn anything about you from it. 10 means private.";
    s.setAttribute("aria-label", "Risk " + n + " of 10, " + str(a.riskWord));
    s.setAttribute("role", "img");
    return s;
  }
  function askCard(a) {
    var c = el("article", "hv-ask");
    c.setAttribute("data-ask", a.id);
    c.setAttribute("aria-label", str(a.title));
    var left = el("div", "hv-ask-what"), right = el("div", "hv-ask-do");
    add(left, add(el("p", "hv-ask-kind"), el("span", "", str(a.kind)), riskMark(a)), el("h3", "", str(a.title)));
    if (a.why) left.appendChild(el("p", "hv-ask-why", str(a.why)));
    var words = list(a.leaves).filter(function (l) { return l && str(l.text); });
    var box = el("div", "hv-leaves");
    if (words.length) {
      add(box, el("h4", "", "What others will see"));
      words.forEach(function (l) { box.appendChild(leaf(l)); });
    } else add(box, el("h4", "", "Nothing of yours leaves."));
    left.appendChild(box);
    add(c, left, right);
    drag(c, a.title, [str(a.why)].concat(words.map(function (l) { return (l.label ? l.label + ": " : "") + l.text; })).join("\n\n"));
    if (S.said[a.id]) settled(c, a); else askable(c, a, right);
    return c;
  }
  var LONG = 420;
  function leaf(l) {
    var d = el("div", "hv-leaf"), p = el("p", "", str(l.text));
    if (l.label) d.appendChild(el("b", "", str(l.label)));
    d.appendChild(p);
    if (l.text.length > LONG || l.text.split("\n").length > 8) {
      p.classList.add("is-cut");
      d.appendChild(button("Show every word", "link", function (b) { var cut = p.classList.toggle("is-cut"); put(b, cut ? "Show every word" : "Show less"); }));
    }
    return d;
  }
  function askable(c, a, right) {
    clear(right);
    if (num(a.honey)) {
      var has = S.hive && S.hive.honey ? num(S.hive.honey.wallet) : null;
      add(right, add(el("div", "hv-price"), icon("drop"), add(el("div"), el("b", "", drops(a.honey)), has === null ? null : el("span", "", "You have " + has.toLocaleString() + "."))));
    }
    var yes = button(str(a.yes) || "Yes", "yes"), no = button(str(a.no) || "No thanks", "alt no"), more = null, msg = el("p", "hv-msg");
    msg.setAttribute("role", "alert");
    if (a.remembers) more = button("Just this once", "link");
    else if (a.category !== "personal") more = button("Always yes to this kind", "link");
    var all = [yes, no].concat(more ? [more] : []);
    function send(what, b, busyWords) {
      return function () {
        all.forEach(function (x) { x.disabled = true; });
        put(b, busyWords); put(msg, "");
        call("POST", "approvals/" + enc(a.id), { answer: what }, 90000).then(function (r) {
          if (!alive()) return;
          if (!r.ok) {
            all.forEach(function (x) { x.disabled = false; });
            put(yes, str(a.yes) || "Yes"); put(no, str(a.no) || "No thanks");
            if (more) put(more, a.remembers ? "Just this once" : "Always yes to this kind");
            put(msg, why(r));
            if (r.status === 404 || r.status === 409) load();
            return;
          }
          S.said[a.id] = { at: Date.now(), yes: what !== "no" && what !== "never", ask: r.data.ask || {}, rule: r.data.rule || null };
          Array.prototype.forEach.call(root.querySelectorAll('[data-ask="' + String(a.id).replace(/["\\]/g, "") + '"]'), function (n) { settled(n, a, n === c); });
          paintTop(); paintAsks();
          load().then(plan);
        });
      };
    }
    yes.addEventListener("click", send("yes", yes, "One moment…"));
    no.addEventListener("click", send("no", no, "One moment…"));
    if (more) more.addEventListener("click", send(a.remembers ? "once" : "always", more, "One moment…"));
    add(right, yes, no, more, msg);
    if (a.remembers) yes.title = "Yes also covers the next ones like it. You can change that under Privacy and approvals.";
  }
  /** The answer and what came of it, where the buttons were. The card keeps its size, so nothing jumps under the pointer. */
  function settled(c, a, focus) {
    var said = S.said[a.id], right = c.querySelector(".hv-ask-do");
    if (c.isConnected) right.style.minHeight = right.offsetHeight + "px";
    clear(right);
    c.classList.add("is-said", said.yes ? "is-yes" : "is-no");
    var out = el("div", "hv-said"), head = el("b");
    out.tabIndex = -1;
    out.setAttribute("role", "status");
    add(head, icon(said.yes ? "check" : "end"), el("span", "", said.yes ? "You said yes" : "You said no"));
    add(out, head, el("p", "", str(said.ask.outcome) || (said.yes ? "BeeZilla goes on with it." : "BeeZilla leaves it.")));
    if (said.rule && said.rule.rule === "auto") {
      var p = el("p", "", "It won't ask about this kind again. "), l = el("a", "", "Change that");
      l.href = "/buzzy/privacy";
      p.appendChild(l);
      out.appendChild(p);
    }
    right.appendChild(out);
    if (focus) out.focus({ preventScroll: true });
  }
  function paintAsks() {
    var sec = $("hvAsks"), box = $("hvAskList"), open = {}, byId = {};
    if (S.signedOut || !S.asks) { sec.hidden = true; return; }
    list(S.asks).forEach(function (a) { open[a.id] = true; byId[a.id] = a; });
    // An answered question stays with what came of it for a while, and leaves only when nobody is there.
    var here = sec.matches(":hover") || sec.contains(document.activeElement);
    Object.keys(S.said).forEach(function (id) { if (!here && Date.now() - S.said[id].at > 45000) delete S.said[id]; });
    var ids = S.order.filter(function (id) { return open[id] || S.said[id]; });
    list(S.asks).forEach(function (a) { if (ids.indexOf(a.id) < 0) ids.push(a.id); });
    S.order = ids;
    ids = ids.filter(function (id) { return !S.inline[id]; });
    S.known = S.known || {};
    Object.keys(byId).forEach(function (id) { S.known[id] = byId[id]; });
    var left = ids.filter(function (id) { return !S.said[id]; }).length;
    sec.hidden = !ids.length;
    put($("hvAsksH"), left ? "Waiting for your yes" : "Your answer");
    var shown = S.allAsks ? ids : ids.slice(0, ASKS_SHOWN), rest = ids.length - shown.length;
    var items = shown.map(function (id) { return { id: id, ask: S.known[id] }; });
    if (rest > 0) items.push({ id: "+", rest: rest });
    match(box, items, function (x) { return x.id; }, function (x) {
      if (x.ask) return askCard(x.ask);
      var b = button("", "alt", function () { S.allAsks = true; paintAsks(); });
      return b;
    }, function (n, x) { if (!x.ask) put(n, "Show " + count(x.rest, "more question", "more questions")); });
  }

  // ── 3. The honeycomb ────────────────────────────────────────────────────────────────────
  // A need or have is a cell A wide; its talks are cells 0.8 A wide that touch its sides. Everything is
  // in units of A. A cell is a regular hexagon standing on its point, so two of them keep clear of each
  // other exactly when their centres are apart along one of the three ways a hexagon faces (apart()).
  // Each cluster goes as high and as far left as it fits, with its talks on whichever sides leave the
  // least empty: a honeycomb, with a wall around everything that belongs together.
  var SMALL = 0.8, HALF_H = 0.57735, TOUCH = 0.012, WALL = 0.13, STEP = 0.1;
  var SIDES = [[1, 0], [0.5, 0.866], [-0.5, 0.866], [-1, 0], [-0.5, -0.866], [0.5, -0.866]];   // right, then clockwise
  /** Which sides the talks may take, the way that reads best first (to the right, then below). */
  var ARCS = [
    [[]],
    [[0], [1], [2], [3], [5], [4]],
    [[0, 1], [1, 2], [5, 0], [2, 3], [4, 5], [3, 4]],
    [[0, 1, 2], [5, 0, 1], [1, 2, 3], [4, 5, 0], [3, 4, 5]],
    [[0, 1, 2, 3], [5, 0, 1, 2], [4, 5, 0, 1]],
    [[5, 0, 1, 2, 3], [0, 1, 2, 4, 5]],
  ];
  function apart(dx, dy) { return Math.max(Math.abs(dx), Math.abs(0.5 * dx + 0.866 * dy), Math.abs(0.5 * dx - 0.866 * dy)); }
  function shapeOf(arc) {
    var cells = [{ x: 0, y: 0, w: 1 }], reach = (1 + SMALL) / 2 + TOUCH;
    arc.forEach(function (i) { cells.push({ x: SIDES[i][0] * reach, y: SIDES[i][1] * reach, w: SMALL }); });
    var l = 0, t = 0, r = 0, b = 0;
    cells.forEach(function (c) { l = Math.min(l, c.x - c.w / 2); r = Math.max(r, c.x + c.w / 2); t = Math.min(t, c.y - c.w * HALF_H); b = Math.max(b, c.y + c.w * HALF_H); });
    return { cells: cells.map(function (c) { return { x: c.x - l, y: c.y - t, w: c.w }; }), w: r - l, h: b - t };
  }
  function clearOf(cells, x, y, taken) {
    for (var i = 0; i < cells.length; i++) for (var j = 0; j < taken.length; j++) {
      if (apart(cells[i].x + x - taken[j].x, cells[i].y + y - taken[j].y) < (cells[i].w + taken[j].w) / 2 + WALL) return false;
    }
    return true;
  }
  /** `sizes`: how many talks each cluster shows. `wide`: the room, in A. Answers the cells' centres per cluster, and the height. */
  function honeycomb(sizes, wide) {
    var taken = [], tall = 0, out = [];
    sizes.forEach(function (k) {
      var best = null;
      ARCS[k].forEach(function (arc, turn) {
        var s = shapeOf(arc), x, y, at = null;
        if (s.w > wide + 0.001) return;
        for (y = 0; !at; y += STEP) for (x = 0; x <= wide - s.w + 0.001; x += STEP) if (clearOf(s.cells, x, y, taken)) { at = { x: x, y: y }; break; }
        // It fits here: push it up and to the left until it leans against something.
        for (var i = 0; i < 2; i++) {
          while (at.y >= 0.01 && clearOf(s.cells, at.x, at.y - 0.01, taken)) at.y -= 0.01;
          while (at.x >= 0.01 && clearOf(s.cells, at.x - 0.01, at.y, taken)) at.x -= 0.01;
        }
        var cost = Math.max(tall, at.y + s.h) * 3 + at.y * 2 + turn * 0.35 + at.x * 0.15;
        if (!best || cost < best.cost) best = { cost: cost, cells: s.cells.map(function (c) { return { x: c.x + at.x, y: c.y + at.y, w: c.w }; }), low: at.y + s.h };
      });
      taken = taken.concat(best.cells);
      tall = Math.max(tall, best.low);
      out.push(best.cells);
    });
    return { clusters: out, tall: tall, taken: taken };
  }
  /** The empty cells of the hive behind it all: small, faint, and never under anything. */
  function emptyCells(taken, wide, tall) {
    var g = 0.24, h = g * 2 * HALF_H, d = "", row = 0;
    function p(n) { return n.toFixed(3); }
    for (var y = h * 0.5; y < tall + h * 0.5; y += h * 0.75, row++) for (var x = row % 2 ? g : g / 2; x < wide + g; x += g) {
      var free = true;
      for (var i = 0; i < taken.length && free; i++) if (apart(x - taken[i].x, y - taken[i].y) < (g + taken[i].w) / 2 + 0.02) free = false;
      if (free) d += "M" + p(x) + " " + p(y - h / 2) + "l" + p(g / 2) + " " + p(h / 4) + "v" + p(h / 2) + "l" + p(-g / 2) + " " + p(h / 4) + "l" + p(-g / 2) + " " + p(-h / 4) + "v" + p(-h / 2) + "z";
    }
    return d;
  }

  var TALK_WORDS = { talking: ["Talking", "talk"], asking: ["Waiting for you", "you"], dealt: ["Agreed", "check"], done: ["Done", "check"], closed: ["Ended", "end"] };
  var TALK_MOOD = { talking: "talking", asking: "listening", dealt: "done", done: "listening", closed: "idle" };
  function sideWord(g) { return g.side === "have" ? "You have" : "You need"; }
  function goalWords(g, n) {
    if (g.state === "asking") return ["Waiting for you", "you"];
    if (g.state === "done") return ["Done", "check"];
    if (g.state === "stopped") return ["Stopped", "end"];
    return n ? ["Talking to " + (n === 1 ? "1 other" : n + " others"), "talk"] : [g.up ? "On the Hive" : "Looking around", "look"];
  }
  function rank(g, mine) {
    if (g.state === "asking" || mine.some(function (t) { return t.state === "asking"; })) return 0;
    if (mine.some(going)) return 1;
    return g.state === "on" ? 2 : 3;
  }
  var ORDER = { asking: 0, talking: 1, dealt: 2, done: 3, closed: 4 };
  function newest(a, b) { return str(b).localeCompare(str(a)); }
  function talksOf(goalId) {
    return talks().filter(function (t) { return t.goalId === goalId; }).sort(function (a, b) { return (ORDER[a.state] - ORDER[b.state]) || newest(a.updatedAt, b.updatedAt); });
  }
  function clusters() {
    var known = {}, out;
    out = goals().map(function (g) {
      var mine = talksOf(g.id);
      known[g.id] = true;
      return { goal: g, talks: mine, rank: rank(g, mine) };
    }).filter(function (c) { return c.goal.state !== "stopped" || c.talks.some(going); });
    // A talk whose need or have is gone still shows, under its own title.
    talks().forEach(function (t) {
      if (known[t.goalId]) return;
      known[t.goalId] = true;
      var g = { id: str(t.goalId) || t.id, side: "need", title: t.title, body: "", state: going(t) ? "on" : "done", outcome: t.outcome, createdAt: t.updatedAt };
      out.push({ goal: g, talks: talksOf(t.goalId), rank: rank(g, [t]) });
    });
    out.sort(function (a, b) { return (a.rank - b.rank) || newest(a.goal.createdAt, b.goal.createdAt); });
    return out;
  }
  function doneShown(live) { return S.allDone ? Infinity : live ? DONE_SHOWN : 3; }
  function paintComb() {
    var sec = $("hvComb"), all = S.hive && !S.signedOut ? clusters() : [];
    var live = all.filter(function (c) { return c.rank < 3; }), done = all.filter(function (c) { return c.rank === 3; });
    var shown = live.concat(done.slice(0, doneShown(live.length)));
    sec.hidden = !shown.length;
    if (!shown.length) return;
    put($("hvCombH"), live.length ? "Going on now" : "Finished");
    shown.forEach(function (c) {
      c.more = c.talks.length > TALKS_SHOWN ? c.talks.length - TALKS_SHOWN + 1 : 0;
      c.shown = c.talks.slice(0, c.more ? TALKS_SHOWN - 1 : TALKS_SHOWN);
    });
    var first = !S.seen, seen = S.seen || {}, now = {};
    match($("hvGroups"), shown, function (c) { return c.goal.id; }, function (c) {
      var n = el("div", "hv-cluster");
      n.setAttribute("role", "group");
      n.setAttribute("aria-label", sideWord(c.goal) + ": " + str(c.goal.title));
      return n;
    }, function (n, c) { cluster(n, c, first, seen, now); });
    S.seen = now;
    S.sizes = shown.map(function (c) { return c.shown.length + (c.more ? 1 : 0); });
    arrange();
    var more = done.length - Math.min(done.length, doneShown(live.length)), b = sec.querySelector(".hv-more-done");
    if (more > 0 && !b) { b = button("", "alt hv-more-done", function () { S.allDone = true; paintComb(); }); sec.appendChild(b); }
    if (b) { b.hidden = more <= 0; put(b, "Show " + more + " more that " + (more === 1 ? "is" : "are") + " done"); }
  }
  /** Put the cells in their places for the room there is now. On a phone the stylesheet stacks them instead. */
  function arrange() {
    var box = $("hvCells"), room = box.clientWidth;
    if (!room || !S.sizes) return;
    var A = Math.max(264, Math.min(304, room / 4.12)), wide = room / A, key = S.sizes.join() + "|" + room;
    if (key === S.laid) return;
    S.laid = key;
    box.style.setProperty("--A", A.toFixed(2) + "px");
    if (wide < 2.18) return;                 // narrower than one need with its talks: the column (hive.css)
    var plan = honeycomb(S.sizes, wide), groups = $("hvGroups").children;
    plan.clusters.forEach(function (cells, i) {
      cells.forEach(function (c, j) {
        var n = groups[i] && groups[i].children[j];
        if (!n) return;
        n.style.setProperty("--x", (c.x - c.w / 2).toFixed(4));
        n.style.setProperty("--y", (c.y - c.w * HALF_H).toFixed(4));
      });
    });
    box.style.setProperty("--tall", plan.tall.toFixed(4));
    var back = box.querySelector(".hv-empties");
    back.setAttribute("viewBox", "0 0 " + wide.toFixed(3) + " " + plan.tall.toFixed(3));
    back.firstElementChild.setAttribute("d", emptyCells(plan.taken, wide, plan.tall));
  }
  function cluster(n, c, first, seen, now) {
    var have = c.goal.side === "have", cells = [{ id: c.goal.id, goal: c.goal }];
    c.shown.forEach(function (t) { cells.push({ id: t.id, talk: t }); });
    if (c.more) cells.push({ id: c.goal.id + "+", more: c.more });
    match(n, cells, function (k) { return k.id; }, function (k) { return k.goal ? goalCell(k.goal) : k.talk ? talkCell(k.talk) : moreCell(c.goal); }, function (node, k) {
      node.classList.toggle("is-have", have);
      node.classList.toggle("is-need", !have);
      var print = k.goal ? c.goal.state + "|" + c.goal.outcome : k.talk ? [k.talk.state, k.talk.turns, k.talk.last && k.talk.last.say].join("|") : "";
      now[k.id] = print;
      if (k.goal) fillGoal(node, c); else if (k.talk) fillTalk(node, k.talk, c.goal); else put(node.querySelector("b"), "+" + k.more);
      // Things move only when something really happened: a cell that is new, or one where it went on.
      if (!first && !(k.id in seen)) stir(node, "is-new"); else if (!first && print !== seen[k.id]) stir(node, "is-moved");
    });
  }
  function stir(n, cls) {
    n.classList.remove("is-new", "is-moved");
    void n.offsetWidth;
    n.classList.add(cls);
    setTimeout(function () { n.classList.remove(cls); }, 4000);
  }
  function cell(cls) {
    var n = el("div", "hv-cell " + cls);
    n.setAttribute("role", "button");
    n.setAttribute("aria-haspopup", "dialog");
    n.tabIndex = 0;
    n.style.setProperty("--bz-hex", "1");   // shapes.js: draw the keyboard's ring as a regular hexagon
    return n;
  }
  function goalCell(g) {
    var n = cell("hv-goal");
    n.setAttribute("data-goal", g.id);
    return add(n, add(el("span", "hv-mid"), el("span", "hv-goal-kind"), el("span", "hv-goal-name")), el("span", "hv-state"));
  }
  function stateLine(n, words) {
    if (n.getAttribute("data-is") === words.join()) return;
    n.setAttribute("data-is", words.join());
    add(clear(n), icon(words[1]), el("span", "", words[0]));
  }
  function fillGoal(n, c) {
    var g = c.goal, w = goalWords(g, c.talks.filter(going).length), title = str(g.title), name = n.querySelector(".hv-goal-name");
    put(n.querySelector(".hv-goal-kind"), sideWord(g));
    put(name, title);
    name.setAttribute("data-long", title.length > 66 ? "2" : title.length > 34 ? "1" : "0");
    stateLine(n.querySelector(".hv-state"), w);
    n.classList.toggle("is-you", g.state === "asking");
    n.classList.toggle("is-over", g.state === "done" || g.state === "stopped");
    n.setAttribute("aria-label", sideWord(g) + ": " + title + ". " + w[0] + ".");
    drag(n, sideWord(g) + ": " + title, str(g.body) + (g.outcome ? "\n\n" + g.outcome : ""));
  }
  function talkCell(t) {
    var n = cell("hv-talk");
    n.setAttribute("data-talk", t.id);
    return add(n, add(el("span", "hv-two"), face(TALK_MOOD[t.state] || "idle"), face("them")),
      add(el("span", "hv-mid"), el("span", "hv-talk-who"), el("span", "hv-talk-last")), el("span", "hv-state"));
  }
  function saidLast(t) {
    var last = t.last || {}, words = str(last.say);
    if (!words) return "";
    return last.from === "them" ? "“" + words + "”" : last.from === "you" ? "You: " + words : words;
  }
  function fillTalk(n, t, g) {
    var w = TALK_WORDS[t.state] || TALK_WORDS.talking;
    wear(n.querySelector(".hv-face.is-me"), TALK_MOOD[t.state] || "idle");
    put(n.querySelector(".hv-talk-who"), str(t.withNumber));
    put(n.querySelector(".hv-talk-last"), saidLast(t));
    stateLine(n.querySelector(".hv-state"), w);
    n.classList.toggle("is-you", t.state === "asking");
    n.classList.toggle("is-over", t.state === "done" || t.state === "closed");
    n.setAttribute("aria-label", "Talk with BeeZilla " + str(t.withNumber) + " about " + str(g.title) + ". " + w[0] + ". " + (t.last && t.last.from === "you" ? "You said: " : "They said: ") + str(t.last && t.last.say));
    drag(n, "Talk with BeeZilla " + str(t.withNumber), str(t.title) + "\n\n" + saidLast(t) + "\n\n" + (str(t.outcome) || w[0] + "."));
  }
  function moreCell(g) {
    var n = cell("hv-talk hv-more");
    n.setAttribute("data-goal", g.id);
    return add(n, add(el("span", "hv-mid"), el("b"), el("span", "", "more talks")));
  }
  function press(e) {
    var n = e.target.closest && e.target.closest(".hv-cell");
    if (!n) return;
    if (n.hasAttribute("data-talk")) openTalk(n.getAttribute("data-talk")); else openGoal(n.getAttribute("data-goal"));
  }
  $("hvCells").addEventListener("click", press);
  $("hvCells").addEventListener("keydown", function (e) {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("hv-cell")) { e.preventDefault(); press(e); }
  });

  // ── The rest is being written ───────────────────────────────────────────────────────────
  function paintActs() {}
  function paintAround() {}
  function paintSkills() {}
  function paintLately() {}

  // ── Asking again, and stopping ──────────────────────────────────────────────────────────
  var timer = 0;
  function alive() { return root.isConnected; }
  function lively() {
    var at = where();
    return at === "trouble" || at === "unreachable" || talks().some(going) || waiting().length > 0 || goals().some(function (g) { return g.state === "on" || g.state === "asking"; });
  }
  function every() { return lively() ? BUSY_MS : QUIET_MS; }
  function plan() {
    clearTimeout(timer);
    if (!alive()) { stop(); return; }
    timer = setTimeout(function () {
      if (!alive()) { stop(); return; }
      if (document.hidden) return;             // asked again when it is looked at (seen)
      load().then(plan);
    }, every());
  }
  function seen() { if (!alive()) stop(); else if (!document.hidden && Date.now() - S.at > every() - 1000) load().then(plan); }
  function modeChanged() { if (!alive()) stop(); else load().then(plan); }
  function left() { if (!alive()) stop(); }
  function stop() {
    clearTimeout(timer);
    clearTimeout(noteTimer);
    document.removeEventListener("visibilitychange", seen);
    window.removeEventListener("bz:privacy", modeChanged);
    window.removeEventListener("bz:page", left);
  }
  document.addEventListener("visibilitychange", seen);
  window.addEventListener("bz:privacy", modeChanged);
  window.addEventListener("bz:page", left);
  load().then(plan);
})();
