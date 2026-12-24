/**
 * Privacy and approvals (privacy.html, issue #874).
 *
 *   #mode    the main setting               GET/PUT /api/buzzy/privacy        (openBoards.ts)
 *   #share   how much AI use it may spend   GET/PUT /api/buzzy/advocate       (advocateShare.ts)
 *   #asks    what waits for an answer       GET     /api/buzzy/approvals      (approvals.ts; card() is ask-bar.js's)
 *   #rules   what needs no asking           PUT     /api/buzzy/approvals/rules
 *   #safety  the safety check               GET/POST /api/buzzy/advocate/safety (safetyCheck.ts)
 *   #did     what it did, the last answers  (the two above)
 *   #agents  keys for other agents          GET/POST/PUT/DELETE /api/buzzy/hive/keys
 *
 * Every change is shown at once, saved at once, and says "Saved" beside it. When the server says no, it goes
 * back to what it was and the server's own sentence says why. Each part stands alone: one that can't be read
 * says so and leaves the others working.
 *
 * The shell runs this again each time the page is opened, so everything hangs on this page's own root and
 * the window's listeners go once that root has left the document.
 * Checked by scripts/probe-ask-bar.mjs (a browser) and scripts/test-sweep-privacy-page.mjs.
 */
(function () {
  "use strict";
  var page = document.getElementById("pvPage");
  if (!page || page.hasAttribute("data-running")) return;
  page.setAttribute("data-running", "");

  var MODES = ["lockdown", "advocate", "open"];
  var NAMES = { lockdown: "Lockdown", advocate: "Advocate", open: "Open" };
  var RULES = [["auto", "Always yes"], ["ask", "Ask me"], ["never", "Never"]];
  var FEW = 5;               // lines of a list before "Show more"
  var FAILED = "That didn't save. Try again in a moment.";

  // ── small tools ──────────────────────────────────────────────────────────
  function $(id) { return page.querySelector("#" + id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function button(cls, text, run) {
    var b = el("button", "btn " + cls, text);
    b.type = "button";
    b.addEventListener("click", run);
    return b;
  }
  function api(method, path, body) {
    var opts = { method: method, credentials: "same-origin", headers: {} };
    if (body) { opts.headers["content-type"] = "application/json"; opts.body = JSON.stringify(body); }
    return fetch("/api/buzzy/" + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok && !!j && j.ok !== false, status: r.status, body: j || {} }; });
    }).catch(function () { return { ok: false, status: 0, body: { error: "BeeZilla couldn't be reached. Try again in a moment." } }; });
  }
  /** A line beside what was changed: "Saved" goes by itself, a refusal stays until the next change. */
  function note(at, text, bad) {
    clearTimeout(at.bzTimer);
    at.textContent = text || "";
    at.classList.toggle("bad", !!bad);
    if (text && !bad) at.bzTimer = setTimeout(function () { at.textContent = ""; }, 5000);
  }
  function why(r) { return r.body.error || FAILED; }
  /** Signed out: only the way in. True when it was that. */
  function out(r) {
    if (r.status !== 401) return false;
    $("paOut").hidden = false;
    $("paIn").hidden = true;
    return true;
  }
  /** A day as people say it. `at` may be a moment or a plain day ("2026-12-24"), which no time zone may move. */
  function day(at) {
    var plain = /^\d{4}-\d\d-\d\d$/.test(at);
    var d = new Date(plain ? at + "T12:00:00Z" : at);
    if (isNaN(d)) return "";
    return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: plain ? "UTC" : undefined });
  }
  function moment(at) {
    var d = new Date(at);
    return isNaN(d) ? "" : day(at) + ", " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  /**
   * One choice out of several. The arrow keys only move between them: every choice here is saved the moment
   * it is made, so passing over one must not make it. Enter, Space or a press does.
   */
  function choices(row, pick) {
    row.addEventListener("click", function (e) {
      var b = e.target.closest("button");
      if (b && row.contains(b) && b.getAttribute("aria-disabled") !== "true") pick(b);
    });
    row.addEventListener("keydown", function (e) {
      var step = /^Arrow(Right|Down)$/.test(e.key) ? 1 : /^Arrow(Left|Up)$/.test(e.key) ? -1 : 0;
      var all = Array.prototype.slice.call(row.children);
      var at = all.indexOf(document.activeElement);
      if (!step || at < 0) return;
      e.preventDefault();
      all[(at + step + all.length) % all.length].focus();
    });
  }
  /** Show which one is on. None yet: the first one can be reached with the keyboard. */
  function mark(row, on) {
    var all = Array.prototype.slice.call(row.children);
    all.forEach(function (b) {
      var is = b === on;
      b.setAttribute("aria-checked", is ? "true" : "false");
      b.tabIndex = is || (!on && b === all[0]) ? 0 : -1;
    });
  }
  /**
   * "Without asking, at most [100] Honey Drops in 30 days. 40 so far." Saved like everything here: when the box
   * is left or Enter is pressed. `of()` says how it stands now: { most, used, top, what }. `save(n)` sends it.
   */
  var boxes = 0;
  function mostBox(name, least, words, of, at, save) {
    var box = el("div", "pa-most"), id = "paMost" + (boxes += 1), field = el("input"), used = el("span", "pa-quiet");
    var before = el("label", "", words), after = el("span", "", of().what + " in 30 days.");
    before.setAttribute("for", id);
    field.type = "text";
    field.id = id;
    after.id = id + "w";
    field.setAttribute("inputmode", "numeric");
    field.setAttribute("autocomplete", "off");
    field.setAttribute("maxlength", "5");
    field.setAttribute("aria-label", name + ": " + words);
    field.setAttribute("aria-describedby", after.id);
    box.appendChild(before);
    box.appendChild(field);
    box.appendChild(after);
    box.appendChild(used);
    function wrong(on) { if (on) field.setAttribute("aria-invalid", "true"); else field.removeAttribute("aria-invalid"); }
    /** `back`: also over what stands in it, after a refusal. */
    box.bzPaint = function (back) {
      var now = of();
      if (back || (document.activeElement !== field && !field.hasAttribute("aria-invalid"))) { field.value = String(now.most); wrong(false); }
      used.textContent = Number(now.used).toLocaleString() + " so far.";
    };
    field.addEventListener("change", function () {
      var n = /^\s*\d+\s*$/.test(field.value) ? Number(field.value) : NaN, now = of();
      var ok = n >= least && n <= now.top;
      wrong(!ok);
      if (!ok) { note(at, "Choose a whole number from " + least + " to " + now.top + ".", true); return; }
      note(at, "");
      if (n !== now.most) save(n, box);
    });
    box.bzPaint(true);
    return box;
  }
  /** Things a person sees can be put on the Idea Board (docs/BEEZILLA-SCREEN-RULES.md). */
  function draggable(li, title, body) {
    li.draggable = true;
    li.setAttribute("data-bz-card", JSON.stringify({ kind: "note", title: title, body: body }));
    li.addEventListener("dragstart", function (e) {
      try {
        e.dataTransfer.setData("application/x-beezilla-card", li.getAttribute("data-bz-card"));
        e.dataTransfer.effectAllowed = "copy";
      } catch (_) { /* best effort */ }
    });
  }
  /** A list, newest first, a few lines at a time. */
  function fill(ul, empty, items, line) {
    var all = ul.hasAttribute("data-all");
    ul.textContent = "";
    empty.hidden = items.length > 0;
    items.slice(0, all ? items.length : FEW).forEach(function (it) { ul.appendChild(line(it)); });
    if (all || items.length <= FEW) return;
    var li = el("li");
    li.appendChild(button("alt", "Show all " + items.length, function () {
      ul.setAttribute("data-all", "");
      fill(ul, empty, items, line);
      var next = ul.children[FEW];
      if (next) { next.tabIndex = -1; next.focus({ preventScroll: true }); }
    }));
    ul.appendChild(li);
  }

  // ── 1. the main setting ──────────────────────────────────────────────────
  var mode = "", openHere = true, saving = false;
  var modes = $("paModes"), openAsk = $("paOpenAsk");
  function modeButton(name) { return modes.querySelector('[data-mode="' + name + '"]'); }
  function paintMode(name) {
    mode = name;
    mark(modes, modeButton(name));
  }
  /** The rest of the site hears it: the control in the Talk bar, the boards, the Inspiration wall. */
  function tellMode(name) {
    try { localStorage.setItem("bz.privacy", name); } catch (_) { /* private mode */ }
    try { window.dispatchEvent(new CustomEvent("bz:privacy", { detail: { mode: name, from: "page" } })); } catch (_) { /* old browsers */ }
  }
  function loadMode() {
    return api("GET", "privacy").then(function (r) {
      if (out(r)) return;
      if (!r.ok) { note($("paModeNote"), why(r), true); return; }
      MODES.forEach(function (m) { page.querySelector('[data-says="' + m + '"]').textContent = (r.body.words && r.body.words[m]) || ""; });
      $("paOpenText").textContent = r.body.confirm || "";
      openHere = r.body.openAvailable !== false;
      if (!openHere) {
        modeButton("open").setAttribute("aria-disabled", "true");
        $("paOpenTip").textContent = r.body.openSays || "Open isn't available here.";
      }
      paintMode(NAMES[r.body.mode] ? r.body.mode : "advocate");
    });
  }
  function setMode(name) {
    if (saving || !mode || name === mode) return;
    // Open asks first; the server refuses it without that yes.
    if (name === "open") { askOpen(true); return; }
    askOpen(false);
    putMode({ mode: name });
  }
  function askOpen(on) {
    openAsk.hidden = !on;
    if (on) { note($("paModeNote"), ""); $("paOpenYes").focus(); }
  }
  function putMode(body) {
    var was = mode;
    saving = true;
    paintMode(body.mode);
    note($("paModeNote"), "");
    return api("PUT", "privacy", body).then(function (r) {
      saving = false;
      if (r.ok) {
        note($("paModeNote"), "Saved. You are on " + NAMES[mode] + ".");
        tellMode(mode);
        loadShare();       // in Lockdown BeeZilla does nothing by itself, and says so there
        return;
      }
      paintMode(was);
      if (out(r)) return;
      if (r.body.code === "confirm_needed") { askOpen(true); return; }
      note($("paModeNote"), (r.status ? why(r) : "That did not save.") + " You are still on " + NAMES[was] + "." +
        (was === "open" ? " Your boards are still shared." : ""), true);
    });
  }
  choices(modes, function (b) { setMode(b.getAttribute("data-mode")); });
  function answerOpen(yes) {
    askOpen(false);
    if (yes) putMode({ mode: "open", confirm: true });
    (modes.querySelector('[aria-checked="true"]') || modes.firstElementChild).focus();
  }
  $("paOpenYes").addEventListener("click", function () { answerOpen(true); });
  $("paOpenNo").addEventListener("click", function () { answerOpen(false); });

  // ── 2. the share ─────────────────────────────────────────────────────────
  var A = null;
  var shares = $("paShares");
  function loadShare() {
    return api("GET", "advocate").then(function (r) {
      if (out(r)) return;
      if (!r.ok) { note($("paShareNote"), why(r), true); return; }
      A = r.body;
      paintShare();
    });
  }
  function paintShare() {
    if (shares.children.length !== A.choices.length) {
      shares.textContent = "";
      A.choices.forEach(function (c) {
        var b = el("button", "", c.share + "%");
        b.type = "button";
        b.setAttribute("role", "radio");
        b.setAttribute("aria-label", c.share + " percent, " + c.name + ": " + c.says);
        b.setAttribute("data-share", c.share);
        b.appendChild(el("small", "", c.name));
        shares.appendChild(b);
      });
    }
    // Nothing is marked before they chose: 0 is where everybody starts, not something they said.
    var on = A.chosen ? A.choices.filter(function (c) { return c.share === A.share; })[0] : null;
    mark(shares, on ? shares.querySelector('[data-share="' + on.share + '"]') : null);
    $("paShareSays").textContent = A.says || "";
    $("paChosen").hidden = !on;
    if (on) {
      $("paChosen").textContent = "";
      $("paChosen").appendChild(el("b", "", on.name + "."));
      $("paChosen").appendChild(document.createTextNode(" " + on.says));
    }
    $("paWarn").hidden = !(on && on.warning);
    $("paWarn").textContent = (on && on.warning) || "";

    var use = A.use || {};
    $("paUse").hidden = !A.share;                 // Pause belongs there too, also when there is nothing to count
    $("paUseSays").textContent = use.says || "";
    $("paMeter").hidden = !(use.calls > 0 && use.allowed > 0);
    if (use.allowed > 0) $("paMeter").firstElementChild.style.width = Math.min(100, (100 * use.calls) / use.allowed) + "%";
    $("paPause").textContent = A.paused ? "Start again" : "Pause";

    var pillars = $("paPillars");
    pillars.textContent = "";
    (A.pillars || []).forEach(function (p) {
      var d = el("div");
      d.appendChild(el("b", "", p.name));
      d.appendChild(el("p", "", p.says));
      pillars.appendChild(d);
    });
    $("paDay").value = A.renewsOn ? String(A.renewsOn) : "";
    options($("paSize"), "Not said", A.sizes);
    $("paSize").value = A.planSize || "";
    $("paSizeRow").hidden = !A.own;               // BeeZilla's own plan it knows; only theirs it has to be told
    options($("paCares"), "No preference", A.caresAbout);
    $("paCares").value = A.cares || "";
    fill($("paDid"), $("paNoDid"), A.lately || [], function (l) {
      var li = el("li", "", l.says);
      li.appendChild(el("time", "", moment(l.at)));
      draggable(li, "BeeZilla did this", l.says);
      return li;
    });
  }
  /** The server's own list, once. The first one is no answer. */
  function options(s, none, list) {
    if (s.children.length || !list) return;
    s.appendChild(new Option(none, ""));
    list.forEach(function (o) { s.appendChild(new Option(o.name, o.id)); });
  }
  /** `change` is what to send; it shows at once, and goes back if the server says no. */
  function putShare(change, at, saved) {
    if (!A || shares.hasAttribute("aria-busy")) { paintIfReady(); return; }
    var was = A;
    shares.setAttribute("aria-busy", "true");
    A = Object.assign({}, A, change, change.share === undefined ? {} : { chosen: true, paused: false });
    paintShare();
    note(at, "");
    api("PUT", "advocate", change).then(function (r) {
      shares.removeAttribute("aria-busy");
      A = r.ok ? r.body : was;
      paintShare();
      if (!out(r)) note(at, r.ok ? saved : why(r), !r.ok);
      if (r.ok) loadSafety();   // how often it checks by itself hangs on this
    });
  }
  function paintIfReady() { if (A) paintShare(); }
  choices(shares, function (b) {
    var n = Number(b.getAttribute("data-share"));
    if (A && (!A.chosen || n !== A.share)) putShare({ share: n }, $("paShareNote"), "Saved. BeeZilla may use " + n + "%.");
  });
  $("paPause").addEventListener("click", function () {
    if (A) putShare({ paused: !A.paused }, $("paShareNote"), A.paused ? "BeeZilla goes on." : "Paused.");
  });
  (function () {
    var s = $("paDay");
    s.appendChild(new Option("Not set", ""));
    for (var d = 1; d <= 31; d++) s.appendChild(new Option(String(d), String(d)));
    s.addEventListener("change", function () { putShare({ renewsOn: s.value ? Number(s.value) : null }, $("paDayNote"), "Saved"); });
  })();

  $("paSize").addEventListener("change", function () { putShare({ planSize: this.value || null }, $("paSizeNote"), "Saved"); });
  $("paCares").addEventListener("change", function () { putShare({ cares: this.value || null }, $("paCaresNote"), "Saved"); });

  // ── 3 and 4. the questions, and what needs no asking ─────────────────────
  var P = null;
  var cards = {};                     // question id → its card, so one being read is never drawn again
  function whenAsk(run) {
    if (window.BeeZillaAsk) run(window.BeeZillaAsk);
    else window.addEventListener("bz:ask-ready", function () { if (page.isConnected) run(window.BeeZillaAsk); }, { once: true });
  }
  function loadAsks() {
    return api("GET", "approvals").then(function (r) {
      if (out(r)) return;
      if (!r.ok) {
        note($("paAsksNote"), why(r), true);
        return;
      }
      if ($("paAsksNote").classList.contains("bad")) note($("paAsksNote"), "");
      P = r.body;
      whenAsk(paintAsks);
      whenAsk(paintRules);
      paintDone();
    });
  }
  function paintAsks(ask) {
    var box = $("paAsks"), left = {};
    (P.waiting || []).forEach(function (a) {
      left[a.id] = true;
      if (cards[a.id]) return;
      cards[a.id] = ask.card(a, function (came) {
        var c = cards[a.id], next = c.nextElementSibling || c.previousElementSibling;
        var had = c.contains(document.activeElement) || document.activeElement === document.body;
        c.remove();
        delete cards[a.id];
        $("paNoAsks").hidden = box.children.length > 0;
        if (a.category === "security_check") loadSafety();   // a yes did it at once
        note($("paAsksNote"), came.text + (came.rule ? " " + came.rule : ""), came.mood === "trouble");
        if (had && next) next.querySelector(".bzq-title").focus();
      });
      box.appendChild(cards[a.id]);
    });
    Object.keys(cards).forEach(function (id) {   // answered somewhere else
      if (!left[id] && !cards[id].hasAttribute("aria-busy")) { cards[id].remove(); delete cards[id]; }
    });
    $("paNoAsks").hidden = box.children.length > 0;
  }

  /** The lowest risk a kind can have: "4–7" is 4. */
  function lowest(rule) { return parseInt(rule.risk, 10) || 10; }
  function highest(rule) { return Number(String(rule.risk).split(/\D+/).pop()) || 10; }
  function list(names) { return names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names[names.length - 1]; }
  /** In a sentence: what "fine up to" this number lets through. */
  function upToSays(n) {
    if (!n) return "BeeZilla asks before anything, except the kinds you set to Always yes.";
    var pays = P.rules.some(function (k) { return k.category === "spend_honey"; });
    var never = " This never covers " + (pays ? "paying Honey Drops, " : "") + "sharing a board, handing over a file or anything about your private life.";
    var covers = P.rules.filter(function (k) { return !k.locked && !k.own && k.rule !== "never" && lowest(k) <= n; });
    if (!covers.length) return "None of these kinds is risk " + n + " or lower, so BeeZilla still asks." + never;
    return "BeeZilla goes ahead without asking with: " + list(covers.map(function (k) {
      return k.label + (highest(k) > n ? " (only when its risk is " + n + " or lower)" : "");
    })) + "." + never;
  }
  /** Does the slider's number let this kind through, at least at its lowest risk? */
  function slides(k) { return k.rule === "ask" && !k.locked && !k.own && !!P.upTo && lowest(k) <= P.upTo; }
  /** What a kind's own answer leaves unsaid, in a few words. */
  function ruleSays(k) {
    if (k.locked) return "This can't be set to Always yes.";
    if (k.rule === "ask" && !slides(k) && k.limit) return "Always yes would mean at most " + k.limit.most.toLocaleString() + " " + k.limit.what + " in " + k.limit.days + " days.";
    if (!slides(k)) return "";
    return highest(k) <= P.upTo ? "Goes ahead without asking now: you said risk " + P.upTo + " or lower is fine."
      : "Goes ahead without asking when its risk is " + P.upTo + " or lower.";
  }
  function paintUpTo(n) {
    $("paUpToL").textContent = n ? "Fine up to risk " + n : "Fine up to risk 0: ask about everything";
    $("paUpToSays").textContent = upToSays(n);
    $("paUpTo").setAttribute("aria-valuetext", n ? "Risk " + n : "0, ask about everything");
  }
  function paintRules(ask) {
    var ul = $("paRules");
    $("paHoneySays").textContent = P.honeySays || "";
    $("paScale").textContent = "Every kind of thing has a risk from 1 to 10. " + ((P.scale && P.scale.says) || "");
    $("paRulesIn").hidden = false;
    if (document.activeElement !== $("paUpTo")) $("paUpTo").value = String(P.upTo || 0);
    paintUpTo(P.upTo || 0);
    if (ul.children.length !== P.rules.length) {
      ul.textContent = "";
      P.rules.forEach(function (k) { ul.appendChild(ruleLine(k, ask)); });
    }
    P.rules.forEach(function (k, i) {
      var li = ul.children[i];
      mark(li.querySelector(".pa-row"), li.querySelector('[data-rule="' + k.rule + '"]'));
      li.querySelector(".pa-covered").textContent = ruleSays(k);
      var most = li.querySelector(".pa-most");
      if (most) { most.hidden = k.rule !== "auto" && !slides(k); most.bzPaint(); }
    });
  }
  function ruleLine(k, ask) {
    var li = el("li"), what = el("div"), name = el("h3", "", k.label);
    name.id = "paRule-" + k.category;
    what.appendChild(name);
    what.appendChild(ask.risk(k.risk));
    what.appendChild(el("p", "", k.says));
    what.appendChild(el("p", "pa-quiet pa-covered"));
    li.appendChild(what);
    var row = el("div", "pa-row bz-chain bz-chain-even");
    row.setAttribute("role", "radiogroup");
    row.setAttribute("aria-labelledby", name.id);
    RULES.forEach(function (o) {
      var b = el("button", "", o[1]);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("data-rule", o[0]);
      if (k.locked && o[0] === "auto") b.setAttribute("aria-disabled", "true");
      row.appendChild(b);
    });
    li.appendChild(row);
    var said = el("p", "pa-note");
    said.setAttribute("role", "status");
    function put(more) { P.rules = P.rules.map(function (x) { return x.category === k.category ? Object.assign({}, x, more) : x; }); }
    function mine() { return P.rules.filter(function (x) { return x.category === k.category; })[0] || k; }
    if (k.limit) what.appendChild(mostBox(k.label, 1, "Without asking, at most", function () { return mine().limit; }, said, function (n, box) {
      putRules({ category: k.category, most: n }, said, function () { put({ limit: Object.assign({}, mine().limit, { most: n }) }); }, function () { box.bzPaint(true); });
    }));
    li.appendChild(said);
    choices(row, function (b) {
      var rule = b.getAttribute("data-rule");
      if (mine().rule === rule) return;
      putRules({ category: k.category, rule: rule }, said, function () { put({ rule: rule }); });
    });
    return li;
  }
  /** Changes wait for each other, so that two quick ones can't be shown in the wrong order. */
  var line = Promise.resolve();
  function putRules(change, at, show, refused) {
    line = line.then(function () {
      var was = { rules: P.rules, upTo: P.upTo };
      show();
      whenAsk(paintRules);
      note(at, "");
      return api("PUT", "approvals/rules", change).then(function (r) {
        var now = r.ok ? r.body : was;
        if (now.rules) P.rules = now.rules;
        if (now.upTo !== undefined) P.upTo = now.upTo;
        if (r.ok && r.body.honeySays !== undefined) P.honeySays = r.body.honeySays;
        if (!r.ok && refused) refused();
        if (!r.ok) $("paUpTo").value = String(P.upTo || 0);
        whenAsk(paintRules);
        if (out(r)) return;
        note(at, r.ok ? "Saved" : why(r), !r.ok);
        // "Never" also answers what was waiting of that kind.
        if (r.ok && (change.category === "security_check" || change.upTo !== undefined)) loadSafety();
        if (r.ok && change.rule === "never") try { window.dispatchEvent(new CustomEvent("bz:asks")); } catch (_) { loadAsks(); }
      });
    });
  }
  $("paUpTo").addEventListener("input", function () { if (P) paintUpTo(Number(this.value)); });
  $("paUpTo").addEventListener("change", function () {
    var n = Number(this.value);
    if (P && n !== P.upTo) putRules({ upTo: n }, $("paUpToNote"), function () { P.upTo = n; });
  });

  // ── 5. the last answers ──────────────────────────────────────────────────
  function answered(a) {
    if (a.status === "expired") return "Nobody answered in time.";
    if (a.status === "declined") return a.by === "rule" ? "Not done: you said never to this kind." : "You said no.";
    return a.by === "rule" ? "Went ahead: you said this needs no asking." : "You said yes.";
  }
  function paintDone() {
    fill($("paDone"), $("paNoDone"), P.done || [], function (a) {
      var li = el("li");
      li.appendChild(el("b", "", a.title));
      li.appendChild(el("p", "", answered(a)));
      // For an answer of a rule or of time itself, the outcome only says the same again.
      if (a.outcome && /^(done|failed|approved)$/.test(a.status)) li.appendChild(el("p", a.status === "failed" ? "pa-bad" : "", a.outcome));
      li.appendChild(el("time", "", moment(a.decidedAt || a.createdAt)));
      draggable(li, a.title, answered(a) + (a.outcome ? " " + a.outcome : ""));
      return li;
    });
  }

  // ── 6. the safety check ──────────────────────────────────────────────────
  var LEVELS = { fix: "Fix this", look: "Have a look", fine: "Fine" };
  function loadSafety() {
    return api("GET", "advocate/safety").then(function (r) {
      if (out(r)) return;
      if (!r.ok) { note($("paSafeNote"), why(r), true); return; }
      paintSafety(r.body);
    });
  }
  function paintSafety(s) {
    $("paSafeSays").hidden = !s.checkedAt;
    $("paSafeSays").querySelector("b").textContent = s.says || "";
    $("paSafeSays").querySelector("span").textContent = s.checkedAt ? "Last checked " + moment(s.checkedAt) + "." : "";
    $("paRhythm").textContent = s.rhythm || "";
    var ul = $("paSafe"), all = s.findings || [];
    ul.textContent = "";
    // The worst comes first (the server's order). What is fine waits behind one press: nobody has to read it.
    var fine = all.filter(function (f) { return f.level === "fine"; });
    all.forEach(function (f) { if (f.level !== "fine") ul.appendChild(safeLine(f)); });
    function showFine() { fine.forEach(function (f) { ul.appendChild(safeLine(f)); }); }
    if (!fine.length) return;
    if (ul.hasAttribute("data-all")) { showFine(); return; }
    var li = el("li");
    li.appendChild(button("alt", "Show what is fine (" + fine.length + ")", function () {
      li.remove();
      ul.setAttribute("data-all", "");
      showFine();
      var first = ul.children[all.length - fine.length];
      first.tabIndex = -1;
      first.focus({ preventScroll: true });
    }));
    ul.appendChild(li);
  }
  function safeLine(f) {
    var li = el("li");
    li.setAttribute("data-level", LEVELS[f.level] ? f.level : "look");
    li.appendChild(el("b", "", LEVELS[f.level] || LEVELS.look));
    li.appendChild(el("h3", "", f.title));
    li.appendChild(el("p", "", f.says));
    var to = f.link && /^\/buzzy\/[a-z-]+(#[a-z]+)?$/.test(f.link.href) ? f.link : null;
    if (to) {
      var a = el("a", "pa-link", to.label);
      a.href = to.href;
      // A part of this very page: go there without opening the page again.
      var part = /^\/buzzy\/privacy#(mode|share|asks|rules|safety|did|agents)$/.exec(to.href);
      if (part) a.addEventListener("click", function (e) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        var head = $(part[1]).querySelector("h2");
        $(part[1]).scrollIntoView();
        head.tabIndex = -1;
        head.focus({ preventScroll: true });
      });
      li.appendChild(a);
    }
    draggable(li, f.title, f.says);
    return li;
  }
  var checkNow = $("paCheck");
  checkNow.addEventListener("click", function () {
    var b = checkNow;
    if (b.disabled) return;
    b.disabled = true;
    b.textContent = "Checking…";
    note($("paSafeNote"), "");
    api("POST", "advocate/safety").then(function (r) {
      b.disabled = false;
      b.textContent = "Check now";
      if (document.activeElement === document.body) b.focus({ preventScroll: true });   // a disabled button lets go of the keyboard
      if (out(r)) return;
      if (!r.ok) { note($("paSafeNote"), why(r), true); return; }
      paintSafety(r.body);
      loadShare();         // it is in what BeeZilla did now
      loadAsks();          // and a question about it is over
    });
  });

  // ── 7. keys for other agents ─────────────────────────────────────────────
  var keyTop = 0;            // the most a key can be given; 0 while Honey Drops are switched off
  function loadKeys() {
    return api("GET", "hive/keys").then(function (r) {
      if (out(r)) return;
      $("paMake").hidden = !r.ok;
      if (!r.ok) { note($("paKeysNote"), why(r), true); return; }
      if (r.body.honey === false) $("paKeyHoney").textContent = "Give it only to an agent you trust.";
      keyTop = r.body.honey === false ? 0 : r.body.honeyTop || 0;
      paintKeys(r.body.keys || []);
    });
  }
  function paintKeys(keys) {
    var ul = $("paKeys");
    ul.textContent = "";
    keys.forEach(function (k) {
      var li = el("li"), what = el("div");
      what.appendChild(el("b", "", k.name));
      what.appendChild(el("small", "", "Ends in " + k.hint + ". " + (k.lastUsedOn ? "Last used " + day(k.lastUsedOn) + "." : "Not used yet.")));
      li.appendChild(what);
      li.appendChild(remover(k, li));
      if (keyTop && k.most !== undefined) {
        var said = el("p", "pa-note");
        said.setAttribute("role", "status");
        li.appendChild(mostBox(k.name, 0, "It can use at most", function () { return { most: k.most, used: k.used || 0, top: keyTop, what: "Honey Drops" }; }, said, function (n, box) {
          api("PUT", "hive/keys/" + encodeURIComponent(k.id), { most: n }).then(function (r) {
            if (out(r)) return;
            if (r.ok) { k.most = r.body.most; k.used = r.body.used; }
            box.bzPaint(!r.ok);
            note(said, r.ok ? "Saved" : why(r), !r.ok);
          });
        }));
        li.appendChild(said);
      }
      ul.appendChild(li);
    });
  }
  /** Removing stops that agent at once, so it is asked once more, in the same place. */
  function remover(k, li) {
    var acts = el("div", "pa-acts");
    acts.style.marginTop = "0";
    function first() {
      acts.textContent = "";
      var b = button("alt", "Remove", function () {
        acts.textContent = "";
        var yes = button("", "Yes, remove it", function () {
          yes.disabled = true;
          api("DELETE", "hive/keys/" + encodeURIComponent(k.id)).then(function (r) {
            if (out(r)) return;
            if (!r.ok && r.status !== 404) { first(); note($("paKeysNote"), why(r), true); return; }
            li.remove();
            note($("paKeysNote"), "Removed. “" + k.name + "” can't use the Hive for you any more.");
            $("paName").focus();
          });
        });
        acts.appendChild(yes);
        acts.appendChild(button("alt", "Keep it", function () { first().focus(); }));
        yes.focus();
      });
      b.setAttribute("aria-label", "Remove the key of " + k.name);
      acts.appendChild(b);
      return b;
    }
    first();
    return acts;
  }
  $("paMake").addEventListener("submit", function (e) {
    e.preventDefault();
    var name = $("paName").value.trim(), b = $("paMakeBtn");
    if (!name) { note($("paKeysNote"), "Give it a name first, so you can tell later which agent has it.", true); $("paName").focus(); return; }
    if (b.disabled) return;
    b.disabled = true;
    note($("paKeysNote"), "");
    api("POST", "hive/keys", { name: name }).then(function (r) {
      b.disabled = false;
      if (out(r)) return;
      if (!r.ok || !r.body.key) { note($("paKeysNote"), why(r), true); return; }
      $("paName").value = "";
      $("paKey").textContent = r.body.key;
      $("paLine").textContent = "HIVE_URL=" + location.origin + " HIVE_KEY=" + r.body.key + " node hive.mjs person key";
      $("paNew").hidden = false;
      $("paNewH").focus();
      loadKeys();
    });
  });
  Array.prototype.forEach.call(page.querySelectorAll("[data-copy]"), function (b) {
    var words = b.textContent;
    b.addEventListener("click", function () {
      var from = $(b.getAttribute("data-copy"));
      function said(text) { b.textContent = text; setTimeout(function () { b.textContent = words; }, 3000); }
      function byHand() {
        var range = document.createRange();
        range.selectNodeContents(from);
        var s = window.getSelection();
        s.removeAllRanges();
        s.addRange(range);
        said("Press Ctrl+C to copy");
      }
      if (!navigator.clipboard) { byHand(); return; }
      navigator.clipboard.writeText(from.textContent).then(function () { said("Copied"); }, byHand);
    });
  });
  $("paNewDone").addEventListener("click", function () {
    $("paNew").hidden = true;
    $("paKey").textContent = $("paLine").textContent = "";   // shown once means once
    $("paName").focus();
  });

  // ── the page ─────────────────────────────────────────────────────────────
  function here(type, run) {
    window.addEventListener(type, function listen(e) {
      if (!page.isConnected) { window.removeEventListener(type, listen); return; }
      run(e);
    });
  }
  // Changed in the Talk bar: privacy.js shows it before the server has answered, so ask the server a moment later.
  here("bz:privacy", function (e) {
    if (e.detail && e.detail.from === "page") return;
    var said = e.detail && e.detail.mode;
    if (saving || !NAMES[said] || said === mode) return;
    askOpen(false);
    paintMode(said);
    setTimeout(function () { if (page.isConnected && !saving) { loadMode(); loadShare(); } }, 1500);
  });
  here("bz:asks", loadAsks);
  // Esc is "Not now" on the question before Open, also after a press beside it took the keyboard out of the page.
  here("keydown", function (e) {
    if (e.key !== "Escape" || e.defaultPrevented || openAsk.hidden) return;
    e.preventDefault();
    answerOpen(false);
  });

  mark(modes, null);
  mark(shares, null);
  // Whoever has started reading is left where they are.
  var reading = false;
  ["wheel", "touchmove", "pointerdown", "keydown"].forEach(function (type) {
    window.addEventListener(type, function () { reading = true; }, { once: true, passive: true });
  });
  Promise.all([loadMode(), loadShare(), loadAsks(), loadSafety(), loadKeys()]).then(function () {
    // The parts above it have their height now, so an address with a #part can go there.
    var to = /^#(mode|share|asks|rules|safety|did|agents)$/.test(location.hash) ? $(location.hash.slice(1)) : null;
    if (to && page.isConnected && !reading) to.scrollIntoView();
  });
})();
