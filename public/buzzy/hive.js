/* hive.js — the Hive page: a person's BeeZilla at work with other people's (issue #874).
 *
 * Decided 2026-12-23: the page lets a person see what people on the Hive need and offer, and how their
 * BeeZillas deal with each other over it. Nothing is traded without a person's approval.
 *
 * Top to bottom, one thing at a time:
 *   1. One sentence that says what is going on, with the one button that fits it.
 *   2. What waits for a yes, with the exact words others would see.
 *   3. The honeycomb: each need or have is a big cell, each talk about it a smaller one touching it.
 *      Pressing one opens it: the whole conversation, or the words others see.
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
  var ALWAYS = "Always yes to this kind";
  function button(words, cls, does) {
    var b = el("button", "btn" + (cls ? " " + cls : ""), words);
    b.type = "button";
    if (does) b.addEventListener("click", function () { does(b); });
    return b;
  }

  /** Something bigger than a button that can be pressed: a cell, a row. A real <button> would get a button's shape (shapes.css). */
  function pressable(n, does) {
    n.setAttribute("role", "button");
    n.tabIndex = 0;
    n.addEventListener("click", function () { does(n); });
    n.addEventListener("keydown", function (e) { if (e.target === n && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); does(n); } });
    return n;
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
    var had = {}, n;
    Array.prototype.slice.call(box.children).forEach(function (c) { var k = c.getAttribute("data-key"); if (had[k]) c.remove(); else had[k] = c; });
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
      if (r[1].ok) { S.asks = list(r[1].data.waiting); S.scale = str((r[1].data.scale || {}).says); }
      if (r[2].ok) S.adv = r[2].data;
      paint();
      if (BOX && BOX.refresh) BOX.refresh();
      if (!S.signedOut && S.hive && (S.skills === null || num(S.hive.skills) !== S.skillsN)) loadSkills();
    });
  }
  function loadSkills() {
    S.skillsN = S.hive ? num(S.hive.skills) : -1;
    return call("GET", "skills").then(function (r) {
      if (!alive()) return;
      S.skillsBad = !r.ok;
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
    paintSkills();
    paintLately();
  }

  // ── 1. What is going on ─────────────────────────────────────────────────────────────────
  // Each way of being off has the one button that fixes it.
  var OFF = {
    signed_out: { says: "Sign in to see your BeeZilla on the Hive.", more: "", act: "Sign in", href: "/buzzy/landing" },
    trouble: { says: "This page can't reach BeeZilla right now.", more: "Nothing is lost. It tries again by itself.", act: "Try again now", does: again },
    unreachable: { says: "The Hive can't be reached right now.", more: "BeeZilla tries again by itself.", act: "Try again now", does: again },
    lockdown: { says: "The Hive is off in Lockdown.", more: "Nothing of yours goes there, and BeeZilla talks to nobody.", act: "Change the mode", href: "/buzzy/privacy#mode" },
    not_chosen: { says: "Your BeeZilla isn't on the Hive yet.", more: "One choice first: how much of your AI use may it spend?", act: "Choose how much", href: "/buzzy/privacy#share" },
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
    // One button: what fixes it when it is off, or "Look now" while it has AI use left to look with.
    var idle = !!S.adv && S.adv.status === "off";   // on the Hive for what the person asked, but nothing by itself
    var fix = $("hvFix"), want = off ? at : at !== "on" ? "" : idle ? "share" : !S.adv || S.adv.status === "working" ? "now" : "";
    if (fix.getAttribute("data-for") !== want) {
      fix.setAttribute("data-for", want);
      clear(fix);
      if (want === "share") { var c = el("a", "btn alt", "Let it look by itself"); c.href = "/buzzy/privacy#share"; fix.appendChild(c); }
      else if (off && off.href) { var a = el("a", "btn", off.act); a.href = off.href; fix.appendChild(a); }
      else if (off) fix.appendChild(button(off.act, "", off.does));
      else if (want === "now") { var b = button("", "alt", lookNow), word = document.createElement("span"); word.textContent = "Look now"; b.appendChild(icon("look")); b.appendChild(word); fix.appendChild(b); }
    }
    var honey = $("hvHoney"), has = S.hive && S.hive.honey ? num(S.hive.honey.wallet) : null;
    honey.hidden = !(has || num(S.hive && S.hive.honey && S.hive.honey.held)) || S.signedOut;   // no zero for someone who has none yet
    // Switched off (hive/honeySwitch.ts): one sentence in place of the wallet, and what is still on its way home.
    var gone = str(S.hive && S.hive.honey && S.hive.honey.off), coming = num(S.hive && S.hive.honey && S.hive.honey.held);
    $("hvHoneyOff").hidden = !gone || S.signedOut;
    if (gone) { honey.hidden = true; put($("hvHoneyOff"), gone + (coming ? " " + drops(coming) + " of yours " + (coming === 1 ? "is" : "are") + " still on the way to your wallet." : "")); }
    if (has !== null) {
      if (!honey.firstChild) add(honey, icon("drop"), el("span"));
      // All that is theirs. What was earned or came back as change reaches the wallet a little later (hiveSide.ts says why).
      // What they said yes to paying is still in the wallet, and no longer free to give.
      var held = num(S.hive.honey.held), promised = Math.min(num(S.hive.honey.promised), has + held);
      put(honey.lastChild, drops(has + held - promised));
      honey.title = "Your Honey Drops." + (held ? " " + held + " of them " + (held === 1 ? "is" : "are") + " still on the way to your wallet." : "") + (promised ? " Another " + promised + " are set aside for what you said yes to." : "");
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
    s.setAttribute("aria-label", "Risk " + n + " of 10, " + str(a.riskWord) + (a.riskSays ? ": " + str(a.riskSays) : ""));
    s.setAttribute("role", "img");
    return s;
  }
  function askCard(a) {
    var c = el("article", "hv-ask");
    c.setAttribute("data-ask", a.id);
    c.setAttribute("aria-label", str(a.title));
    var left = el("div", "hv-ask-what"), right = el("div", "hv-ask-do");
    add(left, add(el("p", "hv-ask-kind"), el("span", "", str(a.kind)), riskMark(a)), a.riskSays ? el("p", "hv-danger", "The risk: " + str(a.riskSays) + ".") : null, el("h3", "", str(a.title)));
    if (a.why) left.appendChild(el("p", "hv-ask-why", str(a.why)));
    var words = list(a.leaves).filter(function (l) { return l && str(l.text); });
    var box = el("div", "hv-leaves");
    if (words.length) {
      add(box, el("h4", "", "What others will see"));
      words.forEach(function (l) { box.appendChild(leaf(l)); });
    } else add(box, el("h4", "", "Nothing of yours leaves."));
    if (a.honeySays && !num(a.honey)) left.appendChild(el("p", "hv-ask-why", str(a.honeySays)));
    left.appendChild(box);
    add(c, left, right);
    drag(c, a.title, [str(a.why)].concat(words.map(function (l) { return (l.label ? l.label + ": " : "") + l.text; })).join("\n\n"));
    if (S.said[a.id]) settled(c, a); else askable(c, a, right);
    return c;
  }
  /**
   * The first lines of something long, whole: they end with a line or a sentence, never in the middle of a word.
   * "" when it is short enough to show as it is. (ask-bar.js has the same.)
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
  /** The same words, with a heading in bold instead of with its # signs. (ask-bar.js has the same.) */
  function written(p, text) {
    clear(p);
    text.split("\n").forEach(function (line, i) {
      var h = /^#{1,6} +(.+)$/.exec(line);
      if (i) p.appendChild(document.createTextNode("\n"));
      p.appendChild(h ? el("b", "", h[1]) : document.createTextNode(line));
    });
  }
  /** `text` in p. When it is long: its first lines, and a button in `box` for the rest. */
  function folded(p, text, long, box) {
    var first = firstLines(text, long), b;
    written(p, first || text);
    if (!first) return;
    b = button("Read all of it", "alt link", function () {
      var all = b.getAttribute("aria-expanded") !== "true";
      written(p, all ? text : first);
      put(b, all ? "Show less" : "Read all of it");
      b.setAttribute("aria-expanded", String(all));
    });
    b.setAttribute("aria-expanded", "false");
    box.appendChild(b);
  }
  function leaf(l) {
    var d = el("div", "hv-leaf"), p = el("p");
    if (l.label) d.appendChild(el("b", "", str(l.label)));
    d.appendChild(p);
    folded(p, str(l.text), 700, d);
    return d;
  }
  function askable(c, a, right) {
    clear(right);
    if (num(a.honey)) {
      var has = S.hive && S.hive.honey ? num(S.hive.honey.wallet) : null;
      add(right, add(el("div", "hv-price"), icon("drop"), add(el("div"), el("b", "", drops(a.honey)), a.honeySays ? el("span", "", str(a.honeySays)) : has === null ? null : el("span", "", "You have " + has.toLocaleString() + "."))));
    }
    var yes = button(str(a.yes) || "Yes", "yes"), no = button(str(a.no) || "No thanks", "alt no"), more = null, msg = el("p", "hv-msg");
    msg.setAttribute("role", "alert");
    if (a.remembers) more = button("Just this once", "alt");
    else if (a.category !== "personal") more = button(ALWAYS, "alt link");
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
          tellAsks();
          load().then(plan);
        });
      };
    }
    yes.addEventListener("click", send("yes", yes, "One moment…"));
    no.addEventListener("click", send("no", no, "One moment…"));
    if (more) more.addEventListener("click", send(a.remembers ? "once" : "always", more, "One moment…"));
    // What a plain Yes settles besides this one is said in words beside it: nobody should find out afterwards.
    if (a.remembers) add(right, yes, el("p", "hv-also", "Yes also covers the next ones like this. You can change that in Privacy and approvals."), more, no, msg);
    else add(right, yes, no, more, msg);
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
      var p = el("p", "", "It won't ask about this kind again" + (str(said.rule.covers) ? ", " + str(said.rule.covers) : "") + ". "), l = el("a", "", "Change this");
      l.href = "/buzzy/privacy#rules";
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
    put($("hvAsksH"), left ? "Waiting for you" : "Your answer");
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
  var hit = [0, 0];   // the last two that were in each other's way: a small step further they mostly still are
  function meets(a, b, x, y) { return !!a && !!b && apart(a.x + x - b.x, a.y + y - b.y) < (a.w + b.w) / 2 + WALL; }
  function clearOf(cells, x, y, taken) {
    if (meets(cells[hit[0]], taken[hit[1]], x, y)) return false;
    for (var i = 0; i < cells.length; i++) for (var j = 0; j < taken.length; j++) {
      if (meets(cells[i], taken[j], x, y)) { hit = [i, j]; return false; }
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
        // No use looking lower than where it would cost more than the best so far.
        for (y = 0; !at && !(best && Math.max(tall, y + s.h) * 3 + y * 2 + turn * 0.35 > best.cost + 1); y += STEP) for (x = 0; x <= wide - s.w + 0.001; x += STEP) if (clearOf(s.cells, x, y, taken)) { at = { x: x, y: y }; break; }
        if (!at) return;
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
      out.push({ goal: g, talks: talksOf(t.goalId), rank: rank(g, [t]), lost: true });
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
    put($("hvCombH"), !live.length ? "Finished" : S.hive.off ? "Where it left off" : "Going on now");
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
    // Which cells there are, in order: a new one needs its place even when the shape stays the same.
    S.keys = shown.map(function (c) { return c.goal.id + ":" + c.shown.map(function (t) { return t.id; }).join(",") + (c.more ? "+" : ""); }).join(";");
    arrange();
    var more = done.length - Math.min(done.length, doneShown(live.length)), b = sec.querySelector(".hv-more-done");
    if (more > 0 && !b) { b = button("", "alt hv-more-done", function () { S.allDone = true; paintComb(); }); sec.appendChild(b); }
    if (b) { b.hidden = more <= 0; put(b, "Show " + more + " more that " + (more === 1 ? "is" : "are") + " done"); }
  }
  /** Put the cells in their places for the room there is now. On a phone the stylesheet stacks them instead. */
  function arrange() {
    var box = $("hvCells"), room = box.clientWidth;
    if (!room || !S.sizes) return;
    var A = Math.max(264, Math.min(304, room / 4.12)), wide = room / A, key = S.keys + "|" + room;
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
    n.setAttribute("aria-label", "Talk with BeeZilla " + str(t.withNumber) + " about " + str(g.title) + ". " + w[0] + ". " + (!t.last || !str(t.last.say) ? "" : (t.last.from === "you" ? "You said: " : t.last.from === "them" ? "They said: " : "") + str(t.last.say)));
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
    if (n.hasAttribute("data-talk")) openTalk(n.getAttribute("data-talk"), n); else openGoal(n.getAttribute("data-goal"), n);
  }
  $("hvCells").addEventListener("click", press);
  $("hvCells").addEventListener("keydown", function (e) {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("hv-cell")) { e.preventDefault(); press(e); }
  });

  // ── A window over the page: a talk, a need or have, a skill ─────────────────────────────
  // It closes with its X or Esc and with nothing else, any side of it can be pulled (resize.js), and
  // the keyboard goes back to where it came from.
  var BOX = null;
  function openBox(cls, title, from) {
    closeBox(true);
    var back = el("div", "hv-back"), box = el("div", "hv-box " + cls), head = el("div", "hv-box-head"), h = el("h2", "", title);
    var x = el("button", "hv-x"), body = el("div", "hv-box-body"), foot = el("div", "hv-box-foot");
    h.id = "hvBoxH";
    x.type = "button";
    x.setAttribute("aria-label", "Close");
    x.appendChild(icon("end"));
    x.addEventListener("click", function () { closeBox(); });
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "hvBoxH");
    box.setAttribute("data-bz-resize", "all");
    box.setAttribute("data-bz-resize-anchor", "center");
    // A talk fills a window, so the size somebody gives it is kept. The others are as tall as what is in them:
    // with the talk's size they were a long page cut off after three lines, or a short one in an empty box.
    if (/\bis-talk\b/.test(cls)) box.setAttribute("data-bz-resize-key", "hive-talk");
    box.setAttribute("data-bz-resize-min", "300 320");
    box.setAttribute("data-bz-resize-name", "this window");
    box.tabIndex = -1;
    body.tabIndex = 0;                       // so the arrow keys scroll it
    body.setAttribute("aria-labelledby", "hvBoxH");
    body.setAttribute("role", "region");
    foot.hidden = true;
    root.appendChild(add(back, add(box, add(head, h, x), body, foot)));
    BOX = { back: back, box: box, title: h, body: body, foot: foot, from: from || document.activeElement, refresh: null };
    box.focus({ preventScroll: true });
    return BOX;
  }
  function closeBox(stay) {
    if (!BOX) return;
    var b = BOX;
    BOX = null;
    if (window.BeeZillaResize && window.BeeZillaResize.detach) window.BeeZillaResize.detach(b.box);
    b.back.remove();
    if (!stay && b.from && b.from.isConnected && b.from.focus) b.from.focus({ preventScroll: true });
  }
  function keys(e) {
    if (!alive()) { stop(); return; }
    if (!BOX || e.defaultPrevented) return;
    if (e.key === "Escape") { e.preventDefault(); closeBox(); return; }
    if (e.key !== "Tab") return;
    // Tab goes round inside the window.
    var all = Array.prototype.filter.call(BOX.box.querySelectorAll('button, a[href], [tabindex="0"]'), function (n) { return !n.disabled && n.offsetParent !== null; });
    if (!all.length) return;
    var at = document.activeElement, first = all[0], last = all[all.length - 1];
    if (e.shiftKey && (at === first || at === BOX.box)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    else if (!BOX.box.contains(at)) { e.preventDefault(); first.focus(); }
  }
  /** What went wrong, and one button to try it again. */
  function trouble(words, does) {
    var d = el("div", "hv-trouble");
    d.setAttribute("role", "alert");
    return add(d, el("p", "", words), button("Try again", "alt", does));
  }
  /** Two steps for anything that can't be taken back: the button asks, and only the second press does it. */
  function askTwice(foot, words, yes, no, does) {
    var was = Array.prototype.slice.call(foot.childNodes), msg = el("p", "hv-msg"), y = button(yes, "alt"), n = button(no, "");
    function back() { clear(foot); was.forEach(function (c) { foot.appendChild(c); }); var b = foot.querySelector("button"); if (b) b.focus(); }
    msg.setAttribute("role", "alert");
    n.addEventListener("click", back);
    y.addEventListener("click", function () {
      y.disabled = n.disabled = true;
      does().then(function (r) {
        if (r.ok || !foot.isConnected) return;
        y.disabled = n.disabled = false;
        put(msg, why(r));
      });
    });
    add(clear(foot), el("p", "hv-sure", words), n, y, msg);
    n.focus();
  }

  // ── 3b. One talk, as it was said ────────────────────────────────────────────────────────
  function openTalk(id, from) {
    var t = talks().filter(function (x) { return x.id === id; })[0] || {};
    var b = openBox("is-talk", str(t.title) || "A talk on the Hive", from);
    b.talk = id;
    b.print = talkPrint(t);
    b.body.appendChild(el("p", "hv-wait", "Getting the talk…"));
    b.refresh = function () {
      // Only when something was said since: the page asks again by itself (load).
      var now = talkPrint(talks().filter(function (x) { return x.id === id; })[0] || {});
      if (now !== b.print) { b.print = now; readTalk(b, id); }
    };
    readTalk(b, id);
  }
  function talkPrint(t) { return [t.state, t.turns, t.outcome, t.updatedAt].join("|"); }
  function readTalk(b, id) {
    call("GET", "hive/talks/" + enc(id)).then(function (r) {
      if (!alive() || BOX !== b) return;
      if (r.ok && r.data.talk) { showTalk(b, r.data.talk); return; }
      if (b.shown) return;                   // what is there stays; it is asked again with the page
      var words = r.status === 404 ? "This talk isn't here any more." : why(r, "The talk couldn't be loaded.");
      clear(b.body).appendChild(r.status === 404 ? el("p", "hv-wait", words) : trouble(words, function () { readTalk(b, id); }));
    });
  }
  function side(cls, mood, name, number) {
    return add(el("div", "hv-side " + cls), face(mood), add(el("div"), el("b", "", name), el("span", "", number)));
  }
  function showTalk(b, t) {
    var body = b.body, end = !b.shown || body.scrollHeight - body.scrollTop - body.clientHeight < 60;
    put(b.title, str(t.title) || "A talk on the Hive");
    if (!b.shown) {
      b.shown = true;
      add(clear(body),
        el("p", "hv-new-number", "Each time, both sides get a new number. The other side can't see who you are."),
        add(el("div", "hv-sides"), side("is-them", "them", "The other BeeZilla", str(t.withNumber)), side("is-me", "idle", "Your BeeZilla", str(t.number))),
        add(el("div", "hv-chat")), el("div", "hv-came"));
      body.children[2].setAttribute("role", "log");
      body.children[2].setAttribute("aria-label", "What was said");
    }
    var chat = body.children[2], came = body.children[3], said = list(t.messages).filter(function (m) { return m && (str(m.say) || str(m.offer)); });
    match(chat, said.length ? said : [{ seq: "none" }], function (m) { return "m" + m.seq; }, function (m) {
      if (m.seq === "none") return el("p", "hv-note", "Nothing has been said yet.");
      return message(m, t);
    });
    paintCame(came, t);
    if (end) body.scrollTop = body.scrollHeight;
  }
  var ANSWERS = { accept: ["Said yes", "check"], decline: ["Said no", "end"], close: ["Ended the talk", "end"] };
  function message(m, t) {
    if (m.from === "hive") return el("p", "hv-note", str(m.say));
    var mine = m.from === "you", n = el("div", "hv-line " + (mine ? "is-me" : "is-them")), who = mine ? "Your BeeZilla" : "BeeZilla " + str(t.withNumber);
    var bubble = add(el("div", "hv-bubble"), el("span", "hv-sr", who + ": "));
    if (str(m.say)) bubble.appendChild(el("p", "", str(m.say)));
    if (str(m.offer)) add(bubble, add(el("div", "hv-offer"), el("b", "", mine ? "You offer" : "Their offer"), el("p", "", str(m.offer))));
    var a = ANSWERS[m.kind];
    if (a) bubble.appendChild(add(el("p", "hv-answer"), icon(a[1]), el("span", "", a[0])));
    add(n, face(mine ? "idle" : "them"), bubble);
    return drag(n, who, [str(m.say), str(m.offer)].filter(Boolean).join("\n\n"));
  }
  /** What came of it, at the end of the talk. */
  function paintCame(box, t) {
    var words = str(t.deal && t.deal.says) || str(t.outcome), w = TALK_WORDS[t.state] || TALK_WORDS.talking, print = [t.state, words, waiting().length].join("|");
    if (box.getAttribute("data-is") === print) return;
    box.setAttribute("data-is", print);
    clear(box);
    box.className = "hv-came is-" + (TALK_WORDS[t.state] ? t.state : "talking");
    add(box, add(el("b"), icon(w[1]), el("span", "", w[0])));
    if (words) box.appendChild(el("p", "", words));
    else if (t.state === "talking") box.appendChild(el("p", "", "They are still talking. Nothing is agreed beyond what you said yes to."));
    if (t.state === "asking" && waiting().length) box.appendChild(button("Go to the question", "", function () {
      closeBox(true);
      var q = $("hvAsks");
      q.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });
      var yes = q.querySelector(".btn");
      if (yes) yes.focus({ preventScroll: true });
    }));
  }

  // ── 3c. One need or have ────────────────────────────────────────────────────────────────
  function limitWords(g) {
    var l = g.limits || {}, have = g.side === "have", out = [];
    if (have) {
      if (l.free) out.push("Free.");
      else if (num(l.honey)) out.push("It asks " + drops(l.honey) + ".");
      if (l.swap) out.push((out.length ? "Or a swap" : "A swap") + " for: " + l.swap);
    } else if (num(l.honey)) out.push("It may offer up to " + drops(l.honey) + ".");
    return out.join(" ");
  }
  function openGoal(id, from) {
    var c = clusters().filter(function (x) { return x.goal.id === id; })[0];
    if (!c) return;
    var b = openBox("is-goal " + (c.goal.side === "have" ? "is-have" : "is-need"), str(c.goal.title), from);
    b.refresh = function () { var now = clusters().filter(function (x) { return x.goal.id === id; })[0]; if (now) showGoal(b, now); };
    showGoal(b, c);
  }
  /** Where something they got can be read: a skill opens right here, a recipe in Talk. */
  function opener(link) {
    var href = link ? str(link.href) : "", skill = /^\/buzzy\/hive#skill-([\w-]+)$/.exec(href);
    if (!skill && !/^\/buzzy\/talk\?recipe=[\w-]+$/.test(href)) return null;
    if (skill) return button(str(link.label), "alt hv-open", function (b) { openSkill(skill[1], b); });
    var a = el("a", "btn alt hv-open", str(link.label));
    a.href = href;
    return a;
  }
  /** /buzzy/hive#skill-<id>, once: a link in Talk to something BeeZilla got. */
  function fromAddress() {
    var at = window.location, id = at ? /^#skill-([\w-]+)$/.exec(at.hash) : null;
    if (!id || !alive() || !/^\/buzzy\/hive\/?$/.test(at.pathname)) return;
    try { history.replaceState(history.state, "", "/buzzy/hive"); } catch (_) { /* best effort */ }
    openSkill(id[1], root);
  }
  function part(name, words) { return words ? add(el("div", "hv-part"), el("h3", "", name), el("p", "", words)) : null; }
  function showGoal(b, c) {
    var g = c.goal, w = goalWords(g, c.talks.filter(going).length), print = JSON.stringify([g, c.talks.map(talkPrint)]);
    if (b.print === print) return;
    b.print = print;
    var held = b.body.contains(document.activeElement) && document.activeElement !== b.body;
    put(b.title, str(g.title));
    add(clear(b.body), add(el("p", "hv-kind"), el("b", "", sideWord(g)), add(el("span", "hv-state"), icon(w[1]), el("span", "", w[0]))),
      part("What came of it", str(g.outcome)), opener(g.got),
      part(g.up ? "What others see" : "What it says", str(g.body)),
      part("Why", str(g.why)),
      part("The price", limitWords(g)));
    if (c.talks.length) {
      var ul = el("ul", "hv-talk-list");
      c.talks.forEach(function (t) {
        var tw = TALK_WORDS[t.state] || TALK_WORDS.talking, row = el("div", "hv-talk-row");
        add(row, face("them"), add(el("span", "hv-talk-row-w"), el("b", "", "BeeZilla " + str(t.withNumber)), el("span", "", saidLast(t))), el("span", "hv-talk-row-s", tw[0]));
        pressable(row, function () { openTalk(t.id, cellOf(t.id) || b.from); });
        ul.appendChild(add(el("li"), row));
      });
      add(b.body, add(el("div", "hv-part"), el("h3", "", c.talks.length === 1 ? "The talk" : "The talks"), ul));
    }
    var can = !c.lost && (g.state === "on" || g.state === "asking");
    if (can !== !b.foot.hidden) {
      clear(b.foot);
      b.foot.hidden = !can;
      if (can) b.foot.appendChild(button("Stop this", "alt", function () {
        askTwice(b.foot, "BeeZilla ends its talks about this and takes it off the Hive.", "Stop it", "Keep going", function () {
          return call("POST", "hive/goals/" + enc(g.id) + "/stop", {}, 60000).then(function (r) {
            if (r.ok && alive()) { if (BOX === b) closeBox(); note("Stopped: “" + str(g.title) + "”."); load().then(plan); }
            return r;
          });
        });
      }));
    }
    if (held) b.box.focus({ preventScroll: true });
  }
  function cellOf(talkId) {
    return Array.prototype.filter.call(root.querySelectorAll("[data-talk]"), function (n) { return n.getAttribute("data-talk") === talkId; })[0] || null;
  }

  // ── 4. Ask for something yourself ───────────────────────────────────────────────────────
  var ACTS = [
    { side: "need", cls: "need", says: "Find me a better way to…", hint: "make infographics from a table", small: "BeeZilla asks right away, in general words, without your name.", act: "Find it" },
    { side: "have", cls: "have", says: "Offer something I'm good at…", hint: "logos from one sentence", small: "BeeZilla writes it down, without your name. You read it before anybody else does.", act: "Offer it" },
  ];
  function paintActs() {
    var sec = $("hvActs"), at = where();
    sec.hidden = !S.hive || S.signedOut || at === "lockdown";
    if (sec.hidden || sec.firstChild) return;    // made once: what is being typed is never touched
    ACTS.forEach(function (a) { sec.appendChild(actBox(a)); });
  }
  function actBox(a) {
    var f = el("form", "hv-act is-" + a.side), h = el("h2", "", a.says), box = el("textarea"), go = el("button", "btn " + a.cls, a.act), out = el("div", "hv-act-out"), asked = "";
    h.id = "hvAct-" + a.side;
    box.id = "hvWords-" + a.side;
    box.rows = 2;
    box.maxLength = 600;
    box.placeholder = "For example: " + a.hint;
    box.setAttribute("aria-labelledby", h.id);
    go.type = "submit";
    out.setAttribute("aria-live", "polite");
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var words = box.value.trim();
      if (go.disabled) return;
      if (words.length < 4) { clear(out).appendChild(el("p", "hv-msg", a.side === "need" ? "Say what you'd like a better way for." : "Say what you're good at.")); box.focus(); return; }
      // The last question here goes up to the others if nobody has answered it yet.
      if (asked && !S.said[asked]) { delete S.inline[asked]; paintAsks(); }
      asked = "";
      go.disabled = true;
      put(go, "One moment…");
      clear(out).appendChild(el("p", "hv-wait", "BeeZilla is finding the words. This can take a minute."));
      // It may think for a while first: longer than any other request here.
      call("POST", "hive/goals", { side: a.side, words: words }, 180000).then(function (r) {
        if (!alive()) return null;
        go.disabled = false;
        put(go, a.act);
        if (!r.ok) { clear(out).appendChild(el("p", "hv-msg", why(r))); return null; }
        box.value = "";
        var ask = r.data.ask && typeof r.data.ask === "object" ? r.data.ask : null, id = ask ? ask.id : str(r.data.ask);
        clear(out).appendChild(el("p", "hv-did-it", str(r.data.says) || "BeeZilla is on it."));
        asked = id;
        if (id) S.inline[id] = true;         // the question is asked right here, not a second time at the top
        return load().then(function () {
          if (id && out.isConnected) {
            ask = list(S.asks).filter(function (x) { return x.id === id; })[0] || ask;
            if (ask) out.appendChild(askCard(ask)); else { delete S.inline[id]; paintAsks(); }
          }
          plan();
        });
      });
    });
    return add(f, h, box, el("p", "hv-small", a.small), go, out);
  }

  // ── 5. Look around ──────────────────────────────────────────────────────────────────────
  // Looking costs one of the day's visits, so nothing is asked for until the person opens it.
  var TOPICS = [["pictures", "Pictures"], ["documents", "Documents"], ["spreadsheets", "Spreadsheets"], ["websites", "Websites"], ["writing", "Writing"], ["music", "Music"], ["video", "Video"], ["3d", "3D"], ["research", "Research"], ["planning", "Planning"], ["coding", "Coding"], ["business", "Business"], ["other", "Other things"]];
  var A = { open: false, side: "have", topic: "", q: "", page: 0, cards: [], more: false, state: "", error: "", n: 0, topics: { have: {}, need: {} }, asked: {} };
  function paintAround() {
    var sec = $("hvAround"), at = where();
    sec.hidden = !S.hive || S.signedOut || at === "lockdown" || (at === "unreachable" && !A.open);
    if (sec.hidden) return;
    if (!sec.firstChild) buildAround(sec);
    var h = S.hive.hive || {}, needs = num(h.needs), haves = num(h.haves);
    put(A.bar.firstChild, A.open ? "Close the look around" : "Look around the Hive");
    put(A.counts, !A.open && needs && haves ? count(haves, "thing", "things") + " on offer, " + count(needs, "thing", "things") + " wanted" : "");
    A.bar.setAttribute("aria-expanded", String(A.open));
    A.panel.hidden = !A.open;
  }
  function buildAround(sec) {
    A.bar = el("button", "btn alt hv-bar");
    A.bar.type = "button";
    A.counts = el("span", "hv-counts");
    A.panel = el("div", "hv-look");
    A.panel.id = "hvLook";
    A.bar.setAttribute("aria-controls", "hvLook");
    add(A.bar, el("span"), A.counts);
    A.bar.addEventListener("click", function () { A.open = !A.open; paintAround(); if (A.open && !A.state) look(0); });
    var form = el("form", "hv-find"), box = el("input"), go = el("button", "btn alt", "Search");
    form.setAttribute("role", "search");
    box.type = "search"; box.maxLength = 200; box.placeholder = "What are you looking for?";
    box.setAttribute("aria-label", "Search the Hive");
    go.type = "submit";
    form.addEventListener("submit", function (e) { e.preventDefault(); A.q = box.value.trim(); look(0); });
    A.sides = el("div", "hv-switch bz-chain");
    A.sides.setAttribute("role", "group");
    A.sides.setAttribute("aria-label", "What to look at");
    [["have", "What people have"], ["need", "What people need"]].forEach(function (s) {
      var b = button(s[1], "", function () { if (A.side !== s[0]) { A.side = s[0]; A.topic = ""; look(0); } });
      b.setAttribute("data-side", s[0]);
      A.sides.appendChild(b);
    });
    A.chips = el("div", "hv-chips");
    A.chips.setAttribute("role", "group");
    A.chips.setAttribute("aria-label", "What it is about");
    A.out = el("div", "hv-cards");
    A.tail = el("div", "hv-tail");
    A.tail.setAttribute("aria-live", "polite");
    add(sec, A.bar, add(A.panel, A.sides, add(form, box, go), A.chips, A.out, A.tail));
  }
  function look(page) {
    var mine = ++A.n, q = "side=" + A.side + (A.topic ? "&topic=" + enc(A.topic) : "") + (A.q ? "&q=" + enc(A.q) : "") + (page ? "&page=" + page : "");
    A.state = "loading"; A.page = page; A.error = "";
    if (!page) A.cards = [];
    paintLook();
    call("GET", "hive/around?" + q, null, 45000).then(function (r) {
      if (!alive() || mine !== A.n) return;    // another search has overtaken this one
      if (!r.ok) { A.state = "error"; A.error = why(r, "The Hive couldn't be reached."); paintLook(); return; }
      var had = {};
      A.cards.forEach(function (c) { had[c.id] = true; });
      A.cards = A.cards.concat(list(r.data.cards).filter(function (c) { return c && c.id && !had[c.id]; }));
      A.more = !!r.data.more;
      A.state = "ready";
      if (!A.q && !A.topic) A.cards.forEach(function (c) { A.topics[A.side][c.topic] = true; });
      paintLook();
    });
  }
  function paintLook() {
    Array.prototype.forEach.call(A.sides.children, function (b) {
      var on = b.getAttribute("data-side") === A.side;
      b.className = "btn " + (on ? A.side : "alt");
      b.setAttribute("aria-pressed", String(on));
    });
    // Only what somebody has put up is offered as a choice: a button that finds nothing is no help.
    var chips = TOPICS.filter(function (t) { return A.topics[A.side][t[0]]; });
    A.chips.hidden = chips.length < 2;
    match(A.chips, chips.length < 2 ? [] : [["", "Everything"]].concat(chips), function (t) { return "t" + t[0]; }, function (t) {
      return button(t[1], "alt", function () { if (A.topic !== t[0]) { A.topic = t[0]; look(0); } });
    }, function (b, t) { var on = A.topic === t[0]; b.classList.toggle("alt", !on); b.setAttribute("aria-pressed", String(on)); });
    match(A.out, A.cards, function (c) { return c.id; }, aroundCard);
    clear(A.tail);
    if (A.state === "loading") A.tail.appendChild(el("p", "hv-wait", "Looking around…"));
    else if (A.state === "error") A.tail.appendChild(trouble(A.error, function () { look(A.page); }));
    else if (!A.cards.length) A.tail.appendChild(el("p", "hv-wait", A.q || A.topic ? "Nothing fits that right now. Try other words, or ask for it yourself above." : A.side === "have" ? "Nobody has put anything up right now." : "Nobody is asking for anything right now."));
    else if (A.more) A.tail.appendChild(button("Show more", "alt", function () { look(A.page + 1); }));
  }
  function priceWords(c) {
    var t = c.terms || {}, have = c.side === "have", out = [];
    if (t.free) out.push(have ? "Free" : "Hopes to get it free");
    if (num(t.honey)) out.push(have ? drops(t.honey) : "Pays up to " + drops(t.honey));
    if (t.swap) out.push("Swap for: " + t.swap);
    if (!out.length) out.push("Any offer is welcome");
    return out;
  }
  /** How it went for the others who took it. Nothing at all when nobody has. */
  function recordWords(r) {
    r = r || {};
    var taken = num(r.taken) || 0, worked = num(r.worked) || 0, back = num(r.returned) || 0;
    if (!taken) return "";
    return (worked ? worked + " of " + taken + " said it worked" : count(taken, "person", "people") + " took it") + (back ? ", " + back + " gave it back" : "") + ".";
  }
  function aroundCard(c) {
    var have = c.side === "have", n = el("article", "hv-card " + (have ? "is-have" : "is-need")), price = el("ul", "hv-terms"), body = el("p", "hv-card-body", str(c.body)), out = el("div", "hv-card-do");
    out.setAttribute("aria-live", "polite");
    n.setAttribute("aria-label", str(c.title));
    priceWords(c).forEach(function (w) { price.appendChild(el("li", "", w)); });
    add(n, add(el("p", "hv-card-by"), face("them"), el("span", "", str(c.by) + (have ? " has" : " needs"))), el("h3", "", str(c.title)), body);
    folded(body, str(c.body), 320, n);
    n.appendChild(price);
    var went = have ? recordWords(c.record) : "";
    if (went) n.appendChild(el("p", "hv-went", went));
    n.appendChild(out);
    if (c.yours) out.appendChild(el("p", "hv-small", "This one is yours."));
    else if (A.asked[c.id]) out.appendChild(el("p", "hv-did-it", A.asked[c.id]));
    else if (have) out.appendChild(button("Ask about this one", "have", function (b) {
      b.disabled = true;
      put(b, "One moment…");
      call("POST", "hive/cards/" + enc(c.id) + "/ask", {}, 180000).then(function (r) {
        if (!alive()) return;
        if (r.ok) {
          A.asked[c.id] = str(r.data.says) || "BeeZilla is on it.";
          clear(out).appendChild(el("p", "hv-did-it", A.asked[c.id]));
          load().then(plan);
          return;
        }
        b.disabled = false;
        put(b, "Ask about this one");
        var msg = out.querySelector(".hv-msg") || out.appendChild(el("p", "hv-msg"));
        put(msg, why(r));
      });
    }));
    // A need can't be asked about: it is answered by offering something.
    else out.appendChild(button("I can help with this", "need", function () {
      var box = $("hvWords-have");
      if (!box) return;
      box.placeholder = "Say how you'd do it: " + str(c.title);
      box.scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" });
      box.focus({ preventScroll: true });
    }));
    return drag(n, c.title, [str(c.by), str(c.body), priceWords(c).join(". ") + ".", went].filter(Boolean).join("\n\n"));
  }

  // ── 6. The person's skills ──────────────────────────────────────────────────────────────
  function skillFacts(s) {
    var out = [s.source === "hive" ? "From the Hive" : s.source === "web" ? "From the web" : "Yours"];
    if (num(s.used)) out.push("used " + count(s.used, "time", "times"));
    if (num(s.paid)) out.push("cost " + drops(s.paid));
    if (num(s.earned)) out.push("earned " + drops(s.earned));
    return out.join(", ") + ".";
  }
  function paintSkills() {
    var sec = $("hvSkills"), box = $("hvSkillList"), lost = !S.skills && S.skillsBad && S.hive && num(S.hive.skills) > 0;
    sec.hidden = S.signedOut || !(list(S.skills).length || lost);
    if (sec.hidden) return;
    if (lost) {
      match(box, [{ id: "?" }], function (x) { return x.id; }, function () { return trouble("Your skills couldn't be loaded.", function () { loadSkills(); }); });
      return;
    }
    match(box, S.skills, function (s) { return s.id; }, function (s) {
      // A finished piece is there to be read. On or off means nothing for it: BeeZilla never works by it.
      var n = el("div", "hv-skill"), open = el("div", "hv-skill-open"), sw = s.kind === "work" ? button("Read it", "alt hv-onoff", function (b) { openSkill(s.id, b); })
        : button("", "alt hv-onoff", function (b) { turn(S.skills.filter(function (x) { return x.id === s.id; })[0] || s, b); });
      add(open, el("b"), el("span", "hv-skill-about"), el("span", "hv-skill-facts"));
      open.setAttribute("aria-haspopup", "dialog");
      pressable(open, function () { openSkill(s.id, open); });
      return add(n, open, sw, el("p", "hv-msg"));
    }, function (n, s) {
      var o = n.children[0], sw = n.children[1];
      put(o.children[0], str(s.title));
      put(o.children[1], str(s.about));
      put(o.children[2], skillFacts(s));
      n.classList.toggle("is-off", !s.active && s.kind !== "work");
      if (s.kind === "work") sw.setAttribute("aria-label", "Read “" + str(s.title) + "”");
      else if (!sw.disabled) paintSwitch(sw, s);
      drag(n, s.title, str(s.about) + "\n\n" + skillFacts(s));
    });
  }
  function paintSwitch(b, s) {
    put(b, s.active ? "On" : "Off");
    b.classList.toggle("alt", !s.active);
    b.setAttribute("aria-pressed", String(!!s.active));
    b.setAttribute("aria-label", str(s.title) + ": " + (s.active ? "on. Press to turn it off." : "off. Press to turn it on."));
    b.title = s.active ? "BeeZilla uses this when it fits. Press to turn it off." : "BeeZilla leaves this alone. Press to turn it on.";
  }
  function turn(s, b) {
    var want = !s.active, msg = b.parentNode.querySelector(".hv-msg");
    b.disabled = true;
    put(msg, "");
    call("PUT", "skills/" + enc(s.id), { active: want }).then(function (r) {
      if (!alive()) return;
      b.disabled = false;
      if (r.ok) S.skills = S.skills.map(function (x) { return x.id === s.id ? Object.assign({}, x, { active: want }) : x; });
      else put(msg, why(r));
      paintSkills();
    });
  }
  function openSkill(id, from) {
    var s = list(S.skills).filter(function (x) { return x.id === id; })[0] || {}, b = openBox("is-skill", str(s.title), from);
    b.body.appendChild(el("p", "hv-wait", "Opening it…"));
    function read() {
      call("GET", "skills/" + enc(id)).then(function (r) {
        if (!alive() || BOX !== b) return;
        if (!r.ok || !r.data.skill) { clear(b.body).appendChild(trouble(r.status === 404 ? "This skill isn't here any more." : why(r, "The skill couldn't be opened."), read)); return; }
        var k = r.data.skill, care = list(k.cautions).map(str).filter(Boolean);
        put(b.title, str(k.title));
        clear(b.body);
        if (str(k.about)) b.body.appendChild(el("p", "hv-lead", str(k.about)));
        b.body.appendChild(el("p", "hv-small", skillFacts(k)));
        if (care.length) add(b.body, add(el("div", "hv-care"), el("b", "", "Good to know"), el("p", "", care.join(" "))));
        var piece = k.kind === "work", drawing = piece && DRAWING.test(str(k.body)) ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(wholeDrawing(str(k.body))) : "";
        b.body.appendChild(drawing ? picture(drawing, k) : reading(str(k.body), str(k.title)));
        b.foot.hidden = false;
        clear(b.foot);
        // A finished piece was got to be used: its words go to the clipboard, a drawing to a file.
        if (drawing) b.foot.appendChild(saving(drawing, str(k.title)));
        else if (piece) b.foot.appendChild(button("Copy it", "", function (x) { copyWords(str(k.body), x, b.body.querySelector(".hv-read")); }));
        b.foot.appendChild(button(piece ? "Remove it" : "Remove this skill", "alt", function () {
          askTwice(b.foot, "Remove “" + str(k.title) + "” for good?" + (k.kind === "work" ? "" : " Turning it off keeps it."), "Remove it", "Keep it", function () {
            return call("DELETE", "skills/" + enc(id)).then(function (x) {
              if (x.ok && alive()) { S.skills = list(S.skills).filter(function (y) { return y.id !== id; }); if (BOX === b) closeBox(); paintSkills(); load().then(plan); }
              return x;
            });
          });
        }));
      });
    }
    read();
  }
  var DRAWING = /^\s*(?:<\?xml[^>]{0,200}>\s*)?(?:<!--[^>]{0,400}>\s*)?<svg[\s>]/i;
  /** Without the line that says it is one, a drawing opens neither as a picture nor as a file, and models often leave it out. */
  function wholeDrawing(s) { return /<svg(?=[\s>])(?![^<>]*\sxmlns\s*=)/i.test(s) ? s.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"') : s; }
  /** A drawing somebody made, as a picture. In an img nothing in it can run or load anything. When it can't be shown, its words are. */
  function picture(src, k) {
    var box = el("div", "hv-read is-picture"), img = el("img");
    img.alt = str(k.title);
    img.addEventListener("error", function () { if (box.parentNode) box.parentNode.replaceChild(reading(str(k.body), str(k.title)), box); });
    img.src = src;
    return add(box, img);
  }
  function saving(src, title) {
    var a = el("a", "btn", "Save it");
    a.href = src;
    a.setAttribute("download", (title.replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Drawing") + ".svg");
    return a;
  }
  /**
   * The words as they are read here: headings, a table with its cells, no stars or bars, for a letter, a mail or a spreadsheet alike. Where the
   * browser has no clipboard, or doesn't let the page use it, they are marked, so that copying them is one step.
   */
  function copyWords(words, b, box) {
    var whole = reading(words, ""), plain = plainOf(whole);
    function said(t, ms) { put(b, t); setTimeout(function () { if (b.isConnected) put(b, "Copy it"); }, ms); }
    function byHand() {
      var all = box && document.createRange && window.getSelection ? document.createRange() : null;
      if (all) { all.selectNodeContents(box); window.getSelection().removeAllRanges(); window.getSelection().addRange(all); }
      said(all ? "Marked: copy it now" : "Mark the words and copy them", 6000);
    }
    function done() { said("Copied", 2500); }
    if (!navigator.clipboard || !navigator.clipboard.writeText) return byHand();
    function asText() { navigator.clipboard.writeText(plain).then(done, byHand); }
    if (!navigator.clipboard.write || !window.ClipboardItem) return asText();
    try {
      navigator.clipboard.write([new window.ClipboardItem({ "text/plain": new Blob([plain], { type: "text/plain" }), "text/html": new Blob([whole.innerHTML], { type: "text/html" }) })]).then(done, asText);
    } catch (_) { asText(); }
  }
  /** What reading() shows, in lines: a table with a tab between its cells, which a spreadsheet takes apart again. */
  function plainOf(box) {
    return Array.prototype.map.call(box.children, function (n) {
      var rows = n.querySelectorAll("tr"), items = n.querySelectorAll("li");
      if (rows.length) return Array.prototype.map.call(rows, function (r) { return Array.prototype.map.call(r.children, function (c) { return c.textContent; }).join("\t"); }).join("\n");
      return items.length ? Array.prototype.map.call(items, function (x) { return x.textContent; }).join("\n") : n.textContent;
    }).join("\n\n");
  }
  /** Words with **these** and *these* as they are meant. */
  function inline(n, words) {
    var at = 0, r = /\*\*([^*\n]+)\*\*|(?<![*\w])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![*\w])|`([^`\n]+)`/g, m;
    while ((m = r.exec(words))) {
      if (m.index > at) n.appendChild(document.createTextNode(words.slice(at, m.index)));
      n.appendChild(m[1] ? el("strong", "", m[1]) : m[2] ? el("em", "", m[2]) : document.createTextNode(m[3]));
      at = m.index + m[0].length;
    }
    n.appendChild(document.createTextNode(words.slice(at)));
    return n;
  }
  function cells(line) { return line.trim().replace(/^\||\|$/g, "").split("|").map(function (c) { return c.trim(); }); }
  /** The table that begins on this line, or null: its names, a line of dashes, and its rows. */
  function tableAt(lines, i) {
    if (lines[i].indexOf("|") < 0 || !/^[\s|:-]*-[\s|:-]*$/.test(lines[i + 1] || "") || lines[i + 1].indexOf("|") < 0) return null;
    var to = i + 2;
    while (to < lines.length && lines[to].indexOf("|") >= 0) to += 1;
    var t = el("table"), many = cells(lines[i]).length;
    [i].concat(Array.apply(null, Array(to - i - 2)).map(function (_, k) { return i + 2 + k; })).forEach(function (at, k) {
      var row = el("tr"), c = cells(lines[at]);
      for (var j = 0; j < many; j += 1) row.appendChild(inline(el(k ? "td" : "th"), c[j] || ""));
      t.appendChild(row);
    });
    return { node: add(el("div", "hv-table"), t), to: to };
  }
  /** A skill's own words, with its headings, lists and tables as such. Text goes in as text: links stay words, nothing in it can run. */
  function reading(words, title) {
    var box = el("div", "hv-read"), ul = null, p = null, lines = words.split(/\r?\n/);
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i], h = /^\s*#{1,6}\s+(.*)$/.exec(line), li = /^\s*(?:[-*]|\d{1,3}[.)])\s+(.*)$/.exec(line), table = h || li ? null : tableAt(lines, i);
      if (h) { ul = p = null; if (i || h[1].trim() !== title) box.appendChild(inline(el("h3"), h[1])); }
      else if (li) { p = null; if (!ul) { ul = el("ul"); box.appendChild(ul); } ul.appendChild(inline(el("li"), line.trim().replace(/^[-*]\s+/, "• "))); }
      else if (table) { ul = p = null; box.appendChild(table.node); i = table.to - 1; }
      else if (!line.trim()) ul = p = null;
      else {
        ul = null;
        if (p) p.appendChild(document.createTextNode("\n")); else { p = el("p"); box.appendChild(p); }
        inline(p, line);
      }
    }
    return box;
  }

  // ── 7. What it did lately, and its share of AI use ──────────────────────────────────────
  var LATELY = 4;
  function whenWords(at) {
    var ms = Date.now() - Date.parse(at), m = Math.round(ms / 60000);
    if (!isFinite(ms)) return "";
    if (m < 2) return "just now";
    if (m < 60) return m + " minutes ago";
    if (m < 60 * 24) return count(Math.round(m / 60), "hour", "hours") + " ago";
    return Math.round(m / 1440) === 1 ? "yesterday" : Math.round(m / 1440) + " days ago";
  }
  function paintLately() {
    var sec = $("hvLately"), a = S.adv, did = a ? list(a.lately) : [], line = $("hvShare"), more = sec.querySelector(".hv-more-did");
    var chosen = a && a.chosen && where() !== "lockdown";
    sec.hidden = S.signedOut || !a || !(did.length || chosen);
    if (sec.hidden) return;
    $("hvLatelyH").hidden = $("hvDid").hidden = !did.length;
    match($("hvDid"), S.allDid ? did : did.slice(0, LATELY), function (d) { return str(d.at) + str(d.says); }, function (d) {
      return drag(add(el("li"), el("p", "", str(d.says)), el("span"), opener(d.link)), "What BeeZilla did", str(d.says));
    }, function (n, d) { put(n.children[1], whenWords(d.at)); });
    var rest = did.length > LATELY && !S.allDid;
    if (rest && !more) { more = button("Show more", "alt link hv-more-did", function () { S.allDid = true; paintLately(); }); sec.insertBefore(more, line); }
    if (more) more.hidden = !rest;
    line.hidden = !chosen;
    if (!chosen) return;
    var share = num(a.share) || 0, name = (list(a.choices).filter(function (c) { return c.share === share; })[0] || {}).name;
    var words = share ? "BeeZilla may spend " + share + "% of your AI use" + (name ? " (" + name + ")" : "") + ". " + str(a.use && a.use.says) : "BeeZilla does nothing by itself: you chose 0.";
    if (!line.firstChild) { var l = el("a", "btn alt", "Change it"); l.href = "/buzzy/privacy#share"; add(line, el("span"), l); }
    put(line.firstChild, words.trim());
  }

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
  /** The bar at the top and the dot on BeeZilla's face (ask-bar.js) count the same questions. */
  var telling = false;
  function tellAsks() { telling = true; try { window.dispatchEvent(new CustomEvent("bz:asks")); } catch { /* old browsers */ } telling = false; }
  function asksChanged() { if (!alive()) stop(); else if (!telling) load().then(plan); }
  function modeChanged() { if (!alive()) stop(); else load().then(plan); }
  function left() { if (!alive()) stop(); else fromAddress(); }
  function stop() {
    clearTimeout(timer);
    clearTimeout(noteTimer);
    if (roomy) roomy.disconnect();
    document.removeEventListener("visibilitychange", seen);
    document.removeEventListener("keydown", keys);
    window.removeEventListener("bz:privacy", modeChanged);
    window.removeEventListener("bz:asks", asksChanged);
    window.removeEventListener("bz:page", left);
    window.removeEventListener("hashchange", left);
  }
  // The room changes with the window and with the agents' panel beside the page.
  var roomy = window.ResizeObserver ? new ResizeObserver(function () { if (alive()) arrange(); else stop(); }) : null;
  if (roomy) roomy.observe($("hvCells"));
  document.addEventListener("visibilitychange", seen);
  document.addEventListener("keydown", keys);
  window.addEventListener("bz:privacy", modeChanged);
  window.addEventListener("bz:asks", asksChanged);
  window.addEventListener("bz:page", left);
  // "Read it" in BeeZilla's answer, pressed on this very page.
  window.addEventListener("hashchange", left);
  load().then(plan).then(fromAddress);
})();
