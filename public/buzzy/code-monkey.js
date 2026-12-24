/*
 * Code Monkey's workshop — the coding environment's screen.
 *
 * Opens from a card under a Talk reply, from a `#code` / `#code=<job>` link on any
 * page, or from window.BeeZillaCodeMonkey.open(jobId) (the agents strip). Shows
 * one coding project at a time: the result card, its slices moving through
 * Waiting · Working · Needs you · Checking · Done, and the proof each slice
 * brought back. Talk stays the one place to talk: changing a decision puts a
 * sentence in the Talk box instead of opening a second chat.
 *
 * Screen rules (docs/BEEZILLA-SCREEN-RULES.md): closes only with its X or Esc,
 * never on an outside click; resizable by its edge where resize.js is loaded;
 * every card drags to the Idea Board (data-bz-card).
 * Server: src/lib/buzzy/codeMonkey.nitro.ts. Design: docs/beezilla/CODE-MONKEY.md.
 */
(function () {
  "use strict";
  if (window.BeeZillaCodeMonkey) return;

  var API = "/api/buzzy/code";
  var POLL_MS = 8000;
  // Shapes carry meaning as well as colour (screen rules: SVG icons, never colour alone).
  var ICON = {
    ring: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="2"/>',
    half: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor"/>',
    diamond: '<path d="M8 1.8 14.2 8 8 14.2 1.8 8z" fill="currentColor"/>',
    target: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="8" cy="8" r="2.2" fill="currentColor"/>',
    check: '<path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
    // Stakes are "care bars" (1-3), so they never borrow the brain's shapes
    // (circle, square, triangle, hexagon mean knowledge/systems/assets/brain).
    bars1: '<rect x="2" y="9" width="3" height="5" fill="currentColor"/><rect x="6.5" y="6" width="3" height="8" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="11" y="2.5" width="3" height="11.5" fill="none" stroke="currentColor" stroke-width="1.2"/>',
    bars2: '<rect x="2" y="9" width="3" height="5" fill="currentColor"/><rect x="6.5" y="6" width="3" height="8" fill="currentColor"/><rect x="11" y="2.5" width="3" height="11.5" fill="none" stroke="currentColor" stroke-width="1.2"/>',
    bars3: '<rect x="2" y="9" width="3" height="5" fill="currentColor"/><rect x="6.5" y="6" width="3" height="8" fill="currentColor"/><rect x="11" y="2.5" width="3" height="11.5" fill="currentColor"/>',
    undo: '<path d="M5 5H10a3.5 3.5 0 0 1 0 7H6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M6.5 2.5 3.5 5l3 2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    stop: '<path d="M5.3 1.5h5.4l3.8 3.8v5.4l-3.8 3.8H5.3l-3.8-3.8V5.3z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 4.8v3.6M8 10.9v.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  };
  function icon(name) {
    return '<svg class="bzcm-i" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">' + (ICON[name] || "") + "</svg>";
  }
  var STATES = {
    waiting: { label: "Waiting", shape: "ring" },
    working: { label: "Working", shape: "half" },
    "needs-you": { label: "Needs you", shape: "diamond" },
    checking: { label: "Checking", shape: "target" },
    done: { label: "Done", shape: "check" },
  };
  var STAKES = {
    play: { label: "Play", shape: "bars1", hint: "for you and people close to you" },
    product: { label: "Product", shape: "bars2", hint: "other people will use it" },
    critical: { label: "Critical", shape: "bars3", hint: "a mistake would really hurt" },
  };

  var panel = null;
  var body = null;
  var current = null;
  var timer = null;
  var busy = false;

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function cardAttr(title, text) {
    return esc(JSON.stringify({ kind: "note", title: String(title || "").slice(0, 120), body: String(text || "").slice(0, 600) }));
  }

  function reservePanelWidth() {
    // The first open may precede the stylesheet's load. Never measure the
    // unstyled block, and never let a hidden panel reserve a zero-width column.
    if (!panel || !panel.classList.contains("is-open") || getComputedStyle(panel).position !== "fixed") return;
    var width = panel.getBoundingClientRect().width;
    if (width > 0) document.documentElement.style.setProperty("--bz-workshop-width", width + "px");
  }

  function ensureCss() {
    if (document.querySelector('link[href="/buzzy/code-monkey.css"]')) return;
    var l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = "/buzzy/code-monkey.css";
    l.addEventListener("load", reservePanelWidth);
    document.head.appendChild(l);
  }

  function build() {
    if (panel) return;
    ensureCss();
    panel = document.createElement("aside");
    panel.className = "bzcm";
    panel.id = "bzCodeMonkey";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Code Monkey's workshop");
    panel.setAttribute("data-bz-resize", "w");
    panel.setAttribute("data-bz-resize-anchor", "end");
    panel.setAttribute("data-bz-resize-key", "code-monkey");
    panel.innerHTML =
      '<div class="bzcm-head">' +
        '<span class="bzcm-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="M8.5 7 4 12l4.5 5M15.5 7 20 12l-4.5 5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
        '<div class="bzcm-titles"><p class="bzcm-kicker">Code Monkey</p><h2 class="bzcm-title">Workshop</h2></div>' +

        '<button type="button" class="bzcm-x" data-cm-close aria-label="Close the workshop">' +
          '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>' +
        "</button>" +
      "</div>" +
      '<div class="bzcm-head-actions"><button type="button" class="bzcm-all" data-cm-list title="Everything Code Monkey is building for you">Projects</button></div>' +
      '<div class="bzcm-body" aria-live="polite"></div>';
    body = panel.querySelector(".bzcm-body");
    document.body.appendChild(panel);
    if (window.ResizeObserver) new ResizeObserver(reservePanelWidth).observe(panel);
    panel.addEventListener("click", onClick);
    panel.addEventListener("toggle", function (e) {
      if (!e.target.classList || !e.target.classList.contains("bzcm-about")) return;
      try { localStorage.setItem(ABOUT_KEY, e.target.open ? "0" : "1"); } catch (_) { /* private mode */ }
    }, true);
  }

  if (window.BeeZillaPanels) window.BeeZillaPanels.register("workshop", close);
  function open(jobId) {
    build();
    if (window.BeeZillaPanels) window.BeeZillaPanels.open("workshop");
    panel.classList.add("is-open");
    // Reserve the measured column in this same turn; the observer handles later resizes.
    reservePanelWidth();
    document.documentElement.classList.add("bz-workshop-open");
    current = jobId || null;
    if (current) loadProject(); else loadList();
    startPolling();
  }

  function close() {
    if (!panel) return;
    panel.classList.remove("is-open");
    document.documentElement.classList.remove("bz-workshop-open");
    stopPolling();
    if (/^#code/.test(location.hash)) {
      try { history.replaceState(null, "", location.pathname + location.search); } catch (_) { /* ignore */ }
    }
  }

  function startPolling() {
    stopPolling();
    timer = setInterval(function () {
      if (!panel || !panel.classList.contains("is-open") || document.visibilityState !== "visible" || busy) return;
      if (current) loadProject(true);
    }, POLL_MS);
  }
  function stopPolling() { if (timer) clearInterval(timer); timer = null; }

  function get(url) {
    return fetch(url, { credentials: "same-origin", cache: "no-store" }).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j }; }, function () { return { status: r.status, j: {} }; });
    });
  }
  function post(payload) {
    busy = true;
    return fetch(API, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j }; }, function () { return { status: r.status, j: {} }; });
    }).finally(function () { busy = false; });
  }

  // What the workshop is, in a few words, above the list (owner, 2026-12-01: "Why don't you
  // put something that makes sense to you in Code Monkey of what a session workshop is? I don't
  // really understand the Code Monkey workshop area, or how that's different than the Zilla
  // one"). Open until it is closed once; that choice is remembered on this device.
  var ABOUT_KEY = "bz_cm_about_shut";
  function aboutShut() { try { return localStorage.getItem(ABOUT_KEY) === "1"; } catch (_) { return false; } }
  function aboutHtml() {
    return '<details class="bzcm-about"' + (aboutShut() ? "" : " open") + "><summary>What is the workshop?</summary><dl>" +
      "<dt>Projects</dt><dd>Each project is an app, site or tool Code Monkey is building for you.</dd>" +
      "<dt>BeeZilla and Code Monkey</dt><dd>BeeZilla helps with ideas and plans; Code Monkey builds software here.</dd></dl></details>";
  }

  function signedOut() {
    body.innerHTML = '<p class="bzcm-empty">Sign in to see what Code Monkey is making for you.</p>';
  }

  function projectAgo(at) {
    var time = Date.parse(at); if (!time) return "";
    var seconds = Math.max(0, (Date.now() - time) / 1000);
    if (seconds < 60) return "just now";
    var n = Math.floor(seconds / (seconds < 3600 ? 60 : seconds < 86400 ? 3600 : 86400));
    var unit = seconds < 3600 ? "minute" : seconds < 86400 ? "hour" : "day";
    return n + " " + unit + (n === 1 ? "" : "s") + " ago";
  }

  function loadList() {
    body.innerHTML = '<p class="bzcm-empty">Loading…</p>';
    get(API).then(function (r) {
      if (r.status === 401) return signedOut();
      var list = (r.j && r.j.projects) || [];
      if (!list.length) {
        body.innerHTML = aboutHtml() + '<div class="bzcm-empty"><p><b>Nothing being made yet.</b></p>' +
          "<p>Tell Code Monkey what you'd like to make.</p></div>";
        return;
      }
      body.innerHTML = aboutHtml() + '<ul class="bzcm-list">' + list.map(function (p) {
        return '<li><button type="button" class="bzcm-proj" data-cm-open="' + esc(p.jobId) + '" draggable="true" data-bz-card="' +
          cardAttr(p.making, "Code Monkey project · " + p.status) + '">' +
          '<span class="bzcm-proj-name">' + esc(p.making || "Untitled project") + "</span>" +
          '<span class="bzcm-proj-sub">' + esc((p.status === "done" ? "Done" : "In the workshop") + (projectAgo(p.updatedAt) ? " · " + projectAgo(p.updatedAt) : "")) + "</span></button></li>";
      }).join("") + "</ul>";
    }).catch(function () { body.innerHTML = '<p class="bzcm-empty">Could not load your projects — check your connection.</p>'; });
  }

  function loadProject(quiet) {
    var id = current;
    if (!quiet) body.innerHTML = '<p class="bzcm-empty">Loading…</p>';
    // The poll is a tick, not a read: moving a project along (opening a review, releasing the
    // next step) is work, so it goes through POST and never rides on a GET.
    return post({ action: "tick", jobId: id }).then(function (r) {
      if (id !== current) return;
      if (r.status === 401) return signedOut();
      if (r.status === 404) { body.innerHTML = '<p class="bzcm-empty">That project isn\'t yours or no longer exists.</p>'; return; }
      if (!r.j || !r.j.project) return;
      paint(r.j.project, quiet, r.j.paused);
    }).catch(function () { if (!quiet) body.innerHTML = '<p class="bzcm-empty">Could not load the project — check your connection.</p>'; });
  }

  /** `paused`: why nothing new goes to the agents that build (Lockdown), or nothing. */
  function paint(p, quiet, paused) {
    // Don't repaint over a half-typed answer; the next poll after it is sent will.
    if (quiet && (panel.querySelector("textarea:focus") || panel.querySelector("[data-cm-notyet-box]:not([hidden]) textarea"))) return;
    var c = p.card || {};
    var st = STAKES[c.stakes] || STAKES.product;
    var counts = p.counts || {};
    var summary = ["needs-you", "working", "checking", "waiting", "done"].filter(function (k) { return counts[k]; })
      .map(function (k) { return '<span class="bzcm-count s-' + k + '">' + icon(STATES[k].shape) + " " + counts[k] + " " + STATES[k].label.toLowerCase() + "</span>"; }).join("");

    var html = paused ? '<p class="bzcm-line" data-cm-paused>' + esc(paused) + "</p>" : "";
    html += '<section class="bzcm-card" draggable="true" data-bz-card="' + cardAttr(c.making, "For " + c.forWhom + ". " + c.outcome) + '">' +
      '<div class="bzcm-card-top"><span class="bzcm-stakes" title="' + esc(st.hint) + '">' + icon(st.shape) + " " + esc(st.label) + "</span>" +
      (p.stakesRaisedFrom ? '<span class="bzcm-raised">raised from ' + esc(p.stakesRaisedFrom) + " — " + esc(c.stakesWhy) + "</span>" : "") + "</div>" +
      '<h3 class="bzcm-making">' + esc(c.making) + "</h3>" +
      (c.why ? '<p class="bzcm-line bzcm-why"><b>Why</b> ' + esc(c.why) + "</p>" : "") +
      '<p class="bzcm-line"><b>For</b> ' + esc(c.forWhom) + "</p>" +
      '<p class="bzcm-line"><b>So that</b> ' + esc(c.outcome) + "</p>" +
      list("Done when", (c.doneWhen || []).map(function (d) { return d.text; }), "bzcm-checks") +
      ((c.walls || []).length ? list("Limits", c.walls, "bzcm-walls") : "") +
      ((c.notDoing || []).length ? list("Not doing", c.notDoing, "bzcm-not") : "") +
      ((c.assumptions || []).length
        ? '<div class="bzcm-sub"><p class="bzcm-sub-h">Decisions I made for you</p><ul class="bzcm-assume">' +
          c.assumptions.map(function (a) {
            return "<li><span>" + esc(a) + '</span><button type="button" class="bzcm-link" data-cm-change="' + esc(a) + '">Change</button></li>';
          }).join("") + "</ul></div>"
        : "") +
      "</section>";
    html += budgetHtml(p);
    html += foundHtml(p.found || []);
    // The owner's own words, kept exactly as typed; the card above is only a summary of them.
    if (p.source && p.source.words) {
      html += '<details class="bzcm-words"><summary>Your words' + (p.source.at ? " · " + esc(new Date(p.source.at).toLocaleString()) : "") + "</summary>" +
        '<p class="bzcm-words-text">' + esc(p.source.words) + "</p></details>";
    }
    var notes = [];
    notes.push(p.reviewIndependent
      ? "Every step is checked by a second AI from another company" + (p.reviewerProvider ? " (" + esc(p.reviewerProvider) + ")" : "") + " before it counts."
      : '<b>No second AI from another company is set up</b>, so steps finish marked "not independently reviewed".');
    if (p.launch && p.launch.authorized) {
      notes.push("Going live is allowed for this project — " + (p.launch.source === "your words" ? 'you asked: "' + esc(p.launch.evidence) + '"' : "you said go on “" + esc(p.launch.evidence) + "”") + ".");
    } else if ((p.slices || []).some(function (s) { return s.door === "one-way"; })) {
      notes.push("Anything that can't be undone waits for your OK. Other steps keep going meanwhile.");
    }
    html += '<ul class="bzcm-notes">' + notes.map(function (n) { return "<li>" + n + "</li>"; }).join("") + "</ul>";
    html += '<div class="bzcm-counts">' + summary + "</div>";
    html += '<p class="bzcm-sub-h">Steps</p><ol class="bzcm-slices">' + (p.slices || []).map(sliceHtml).join("") + "</ol>";
    body.innerHTML = html;
    showShots();
  }

  function dollars(cents) {
    var c = Math.max(0, Math.round(Number(cents) || 0));
    return "$" + (c % 100 === 0
      ? (c / 100).toLocaleString("en-US")
      : (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  }

  // The owner's budget: how much is used, where it came from, and — at the limit — the
  // one tap that lets work go on. Nothing new starts past it (owner, 2026-11-23).
  function budgetHtml(p) {
    var b = p.budget;
    if (!b) return "";
    var pct = b.capCents > 0 ? Math.min(100, Math.round((b.usedCents / b.capCents) * 100)) : 0;
    var base = Math.max(100, b.capCents - (b.addedCents || 0));
    var held = b.verdict !== "allow";
    var e = p.effort;
    var out = '<section class="bzcm-budget' + (held ? " is-held" : "") + '" aria-label="Budget">' +
      '<div class="bzcm-budget-top"><b>Budget</b><span>' + esc(b.line) + "</span></div>" +
      '<div class="bzcm-meter" role="meter" aria-label="Budget used" aria-valuemin="0" aria-valuemax="' + b.capCents +
        '" aria-valuenow="' + Math.min(b.usedCents, b.capCents) + '" aria-valuetext="' + esc(b.line) + '"><span style="width:' + pct + '%"></span></div>' +
      '<p class="bzcm-budget-note">' + (b.source === "your answer" ? "You chose it: “" : "Your words: “") + esc(b.words) + "”." +
      (e && e.searches > 0
        ? " It looks at what already exists first: up to " + Number(e.searches).toLocaleString("en-US") + " searches in " + e.areas +
          " area" + (e.areas === 1 ? "" : "s") + (e.versions > 1 ? ", then tries " + e.versions + " versions of the first step" : "") + "."
        : "") + "</p>";
    if (b.unreported) {
      out += '<p class="bzcm-budget-note">' + b.unreported + " step" + (b.unreported === 1 ? "" : "s") +
        " didn't say what they cost, so each counted as a small fixed amount.</p>";
    }
    if (held) {
      out += '<div class="bzcm-held">' + icon("stop") + "<p>" +
        (b.verdict === "refuse"
          ? "<b>Paused at your limit.</b> Nothing new starts until you add more. Finished work stays yours."
          : "<b>Almost at your limit.</b> New work waits until you say it can spend more.") +
        '</p><button type="button" class="bzcm-btn" data-cm-addbudget="' + base + '">Add ' + dollars(base) + " more</button></div>";
    }
    return out + "</section>";
  }

  // Look on BeeZilla first: what the project starts from instead of from scratch.
  function foundHtml(found) {
    if (!found.length) return "";
    return '<div class="bzcm-sub bzcm-found"><p class="bzcm-sub-h">Built on what you already have</p><ul>' +
      found.map(function (f) {
        var links = (f.links || []).filter(function (u) { return /^https?:\/\//i.test(u); }).slice(0, 3);
        return "<li><b>" + esc(f.title) + "</b> <span class=\"bzcm-found-src\">" + esc(f.source) + "</span>" +
          (f.about ? "<br><span class=\"bzcm-found-about\">" + esc(f.about) + "</span>" : "") +
          (links.length ? "<br>" + links.map(function (u) {
            return '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u.replace(/^https?:\/\//, "").slice(0, 60)) + "</a>";
          }).join(" · ") : "") + "</li>";
      }).join("") + "</ul></div>";
  }

  function list(title, items, cls) {
    return '<div class="bzcm-sub"><p class="bzcm-sub-h">' + esc(title) + '</p><ul class="' + cls + '">' +
      items.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + "</ul></div>";
  }

  function short(url) { return url.replace(/^https?:\/\//, "").slice(0, 70); }
  // The screenshots are on other websites: outside-media.js puts each one in its place, or says why it
  // isn't loaded (Lockdown). Without it the address stays there as words, and nothing loads.
  var shotsHeard = false;
  function showShots() {
    if (!body || !window.BeeZillaMedia) return;
    if (!shotsHeard) { shotsHeard = true; window.BeeZillaMedia.onChange(showShots); }
    window.BeeZillaMedia.release(body);
    window.BeeZillaMedia.fill(body);
  }

  function proofHtml(s) {
    var links = (s.proof && s.proof.links) || [];
    var out = "";
    if (s.proof && s.proof.summary) out += '<p class="bzcm-proof-sum">' + esc(s.proof.summary) + "</p>";
    if (links.length) {
      out += '<ul class="bzcm-proof">' + links.map(function (u) {
        var safe = /^https?:\/\//i.test(u) ? u : "";
        if (!safe) return "";
        var img = /\.(png|jpe?g|gif|webp)(\?|$)/i.test(safe);
        return "<li>" + (img
          ? '<a href="' + esc(safe) + '" target="_blank" rel="noopener"><span class="bzcm-shot" data-bz-src="' + esc(safe) + '" data-bz-alt="Screenshot from the work">' + esc(short(safe)) + "</span></a>"
          : '<a href="' + esc(safe) + '" target="_blank" rel="noopener">' + esc(short(safe)) + "</a>") + "</li>";
      }).join("") + "</ul>";
    }
    if (s.reviewed === "pass") out += '<p class="bzcm-review ok">' + icon("check") + " Checked by a second AI from another company.</p>";
    if (s.reviewed === "not-available") out += '<p class="bzcm-review warn">Not independently reviewed — no reviewer from another company is set up.</p>';
    if (s.review && s.review.summary) out += '<p class="bzcm-review"><b>Second opinion:</b> ' + esc(s.review.summary) + "</p>";
    return out ? '<div class="bzcm-proof-wrap"><p class="bzcm-sub-h">Proof</p>' + out + "</div>" : "";
  }

  function sliceHtml(s) {
    var st = STATES[s.state] || STATES.waiting;
    var door = s.door === "one-way"
      ? '<span class="bzcm-door one-way" title="' + esc(s.doorWhy) + '">' + icon("stop") + " asks you first — " + esc(s.doorWhy) + "</span>"
      : '<span class="bzcm-door">' + icon("undo") + " can be undone</span>";
    var act = "";
    if (s.question) {
      act += '<div class="bzcm-ask"><p><b>Code Monkey asks:</b> ' + esc(s.question.text) + "</p>" +
        '<textarea rows="2" data-cm-answer-for="' + esc(s.question.callId) + '" placeholder="Your answer"></textarea>' +
        '<button type="button" class="bzcm-btn" data-cm-answer="' + esc(s.question.callId) + '">Send answer</button></div>';
    } else if (s.ownerLooks) {
      act += '<div class="bzcm-ask"><p>' + (s.door === "one-way"
        ? "It's built and checked. The last part can't be undone — say go when you're ready. Other steps keep going meanwhile."
        : "It's built and checked. Because this one matters a lot, have a look at the proof before it counts.") + "</p>" +
        '<div class="bzcm-row"><button type="button" class="bzcm-btn" data-cm-ok="' + esc(s.key) + '">' + (s.door === "one-way" ? "Go ahead" : "Looks right") + "</button>" +
        '<button type="button" class="bzcm-btn ghost" data-cm-notyet="' + esc(s.key) + '">Not yet…</button></div>' +
        '<div class="bzcm-notyet" data-cm-notyet-box="' + esc(s.key) + '" hidden><textarea rows="2" placeholder="What should change?"></textarea>' +
        '<button type="button" class="bzcm-btn" data-cm-sendback="' + esc(s.key) + '">Send it back</button><p data-cm-sendback-error role="alert"></p></div></div>';
    }
    return '<li class="bzcm-slice s-' + esc(s.state) + '" draggable="true" data-bz-card="' + cardAttr(s.title, "Try it: " + s.shows + ". Done when: " + (s.doneWhen || []).join("; ")) + '">' +
      '<div class="bzcm-slice-top"><span class="bzcm-state s-' + esc(s.state) + '">' + icon(st.shape) + " " + st.label + "</span>" + door + "</div>" +
      '<h4 class="bzcm-slice-title">' + esc(s.title) + "</h4>" +
      '<p class="bzcm-try"><b>Try it:</b> ' + esc(s.shows) + "</p>" +
      (s.authorizedBy ? '<p class="bzcm-authorized">You already asked for this: “' + esc(s.authorizedBy) + "”</p>" : "") +
      '<ul class="bzcm-checks small">' + (s.doneWhen || []).map(function (d) { return "<li>" + esc(d) + "</li>"; }).join("") + "</ul>" +
      (s.progress && s.state === "working" ? '<p class="bzcm-progress">' + esc(s.progress) + "</p>" : "") +
      proofHtml(s) + act + "</li>";
  }

  function talkSay(text) {
    var box = document.getElementById("chatInput");
    if (!box) { location.href = "/buzzy/talk"; return; }
    box.value = text;
    try { box.dispatchEvent(new Event("input", { bubbles: true })); } catch (_) { /* ignore */ }
    box.focus();
  }

  /** Words with a key in them aren't sent to the agents: the box keeps them, and a line under it asks (key-check.js). */
  function heldKey(t) {
    if (!t.hasAttribute("data-cm-answer") && !t.hasAttribute("data-cm-sendback")) return false;
    var K = window.BeeZillaKeyCheck, box = t.parentNode.querySelector("textarea");
    if (!K || !box) return false;
    var text = box.value, sure = t.bzSure === text;
    t.bzSure = null;
    var row = t.parentNode.querySelector("[data-cm-keyhold]");
    if (!row) {
      row = document.createElement("div");
      row.className = "small";
      row.setAttribute("data-cm-keyhold", "");
      row.hidden = true;
      t.parentNode.appendChild(row);
    }
    if (sure) { row.hidden = true; return false; }
    return K.hold(text, row, function () { t.bzSure = text; t.click(); });
  }

  function onClick(e) {
    var t = e.target.closest ? e.target.closest("button") : null;
    if (!t || heldKey(t)) return;
    if (t.hasAttribute("data-cm-close")) return close();
    if (t.hasAttribute("data-cm-list")) { current = null; return loadList(); }
    if (t.hasAttribute("data-cm-open")) { current = t.getAttribute("data-cm-open"); return loadProject(); }
    if (t.hasAttribute("data-cm-change")) {
      var making = (panel.querySelector(".bzcm-making") || {}).textContent || "the project";
      return talkSay('About "' + making + '": instead of "' + t.getAttribute("data-cm-change") + '", ');
    }
    if (t.hasAttribute("data-cm-answer")) {
      var callId = t.getAttribute("data-cm-answer");
      var ta = panel.querySelector('textarea[data-cm-answer-for="' + callId.replace(/"/g, "") + '"]');
      var text = ta ? ta.value.trim() : "";
      if (!text) { if (ta) ta.focus(); return; }
      t.disabled = true;
      return post({ action: "answer", jobId: current, callId: callId, text: text }).then(function (r) {
        // Not taken (Lockdown): the words stay in the box, and the line at the top says why.
        if (r && r.status === 403) { t.disabled = false; return; }
        loadProject(true);
      });
    }
    if (t.hasAttribute("data-cm-addbudget")) {
      t.disabled = true;
      var cents = Number(t.getAttribute("data-cm-addbudget")) || 0;
      return post({ action: "add-budget", jobId: current, dollars: cents / 100 }).then(function () { loadProject(true); });
    }
    if (t.hasAttribute("data-cm-ok")) {
      t.disabled = true;
      return post({ action: "looks-right", jobId: current, slice: t.getAttribute("data-cm-ok") }).then(function (r) {
        if (r && r.j && r.j.error === "budget_used_up") t.disabled = false;
        loadProject(true);
      });
    }
    if (t.hasAttribute("data-cm-notyet")) {
      var box = panel.querySelector('[data-cm-notyet-box="' + t.getAttribute("data-cm-notyet").replace(/"/g, "") + '"]');
      if (box) { box.hidden = false; var tx = box.querySelector("textarea"); if (tx) tx.focus(); }
      return;
    }
    if (t.hasAttribute("data-cm-sendback")) {
      var key = t.getAttribute("data-cm-sendback");
      var wrap = panel.querySelector('[data-cm-notyet-box="' + key.replace(/"/g, "") + '"]');
      var why = wrap ? (wrap.querySelector("textarea").value || "").trim() : "";
      if (!why) return;
      t.disabled = true;
      return post({ action: "not-yet", jobId: current, slice: key, text: why }).then(function (r) {
        if (r.status >= 200 && r.status < 300 && r.j && r.j.ok) { wrap.hidden = true; loadProject(true); return; }
        t.disabled = false;
        wrap.querySelector("[data-cm-sendback-error]").textContent = r.j && r.j.error === "budget_used_up" ? "The budget has been used up. Add to the budget before sending this back." : "It could not be sent back. Please try again.";
      }).catch(function () { t.disabled = false; wrap.querySelector("[data-cm-sendback-error]").textContent = "Could not reach BeeZilla. Your feedback is still here; please try again."; });
    }
  }

  // Esc closes wherever focus is (the listener is on the document), never an outside click.
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && panel && panel.classList.contains("is-open")) close();
  });

  // The Talk card's button, wherever the card is rendered.
  document.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-code-job]") : null;
    if (!b) return;
    e.preventDefault();
    open(b.getAttribute("data-code-job"));
  });

  function fromHash() {
    var m = /^#code(?:=([A-Za-z0-9_-]+))?$/.exec(location.hash || "");
    if (m) open(m[1] || null);
  }
  window.addEventListener("hashchange", fromHash);

  window.BeeZillaCodeMonkey = {
    open: open,
    close: close,
    refresh: function () { if (current) loadProject(true); else loadList(); },
    /** The card Talk shows under a reply that started a project. */
    cardHtml: function (cp) {
      var st = STAKES[cp.stakes] || STAKES.product;
      return '<div class="bzcm-talk-card" draggable="true" data-bz-card="' + cardAttr(cp.making, "Code Monkey is making this · " + cp.slices + " steps") + '">' +
        '<span class="bzcm-talk-shape">' + icon(st.shape) + "</span>" +
        '<span class="bzcm-talk-text"><b>Code Monkey is making:</b> ' + esc(cp.making) + ' <span class="bzcm-talk-sub">· ' +
        esc(String(cp.slices)) + " step" + (cp.slices === 1 ? "" : "s") + " · " + esc(st.label) +
        (cp.budget ? " · up to " + esc(cp.budget) : "") + "</span></span>" +
        '<button type="button" class="bzcm-btn" data-code-job="' + esc(cp.jobId) + '">Open the workshop</button></div>';
    },
  };
  ensureCss();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fromHash);
  else fromHash();
})();
