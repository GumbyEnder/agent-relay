/**
 * Getting started, step by step (issue #874). Draws /buzzy/getting-started, and lends its first three
 * pages to the download page (window.bzPhilosophy). getting-started.css dresses it; the server side is
 * src/lib/buzzy/gettingStarted.ts.
 *
 * Owner, 2026-12-23: "hey, this is a step by step flow. We're moving you through it, maybe with arrows at
 * the top." And: "We'll show them the buttons, but they'll be talking to them live".
 *
 * How it holds together:
 *   - one step at a time. The big yellow button goes on; where something is still to choose it is grey and
 *     says "Skip this", because nobody is held here;
 *   - "Talk about this" beside it. What somebody types or says goes to the server first (…/say), which
 *     answers with a button to press when the words clearly name one. press() then presses that very
 *     button, so talking can do nothing the page can't, and Open still asks its question;
 *   - every other question goes to BeeZilla (/api/buzzy/chat) in a conversation of its own, with the step's
 *     name. Where no AI is connected it says so, and the buttons go on working.
 * Every word that comes from a server or a person is put in as text, never as markup.
 */
(function () {
  "use strict";

  var FACES = "/buzzy/brand/revision6_expressions_";
  // On its own page a step's title is the page's title; on the download page it stands under that page's.
  var TITLE = document.getElementById("bzStart") ? "h1.gs-title" : "h2.gs-title";
  var ICON = {
    tick: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5.5 5.5L20 6.5"/></svg>',
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 2h7v12h-7zM4 10h2v6h12v-6h2v8h-7v2h4v2H7v-2h4v-2H4z"/></svg>',
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l19 9-19 9 3-7.6L14 12 6 10.6z"/></svg>',
    health: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/></svg>',
    religion: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l4 5v4l4 3v7H4v-7l4-3V7zM10 21v-5h4v5"/></svg>',
    family: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h5v5H5zM14 5h5v5h-5zM3 21V11h9v10M12 21v-8h9v8"/></svg>',
    politics: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h18v9H3zM8 12V3h8v9M7 16h10"/></svg>',
    home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11l9-8 9 8M5 9.500V21h14V9.500M10 21v-7h4v7"/></svg>',
    honey: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#FFC107" d="M12 2l7 10-2 7-5 3-5-3-2-7z"/><path fill="#FFE082" d="M11 7l-3 5.500 1 3z"/></svg>'
  };

  // ── small helpers ────────────────────────────────────────────────────────
  // el("p.gs-small", "words") or el("button.gs-go", { type: "button" }, child, "words")
  function el(what) {
    var bits = what.split("."), n = document.createElement(bits[0]), i = 1;
    if (bits.length > 1) n.className = bits.slice(1).join(" ");
    var a = arguments[1];
    if (a && typeof a === "object" && !a.nodeType && !Array.isArray(a)) {
      i = 2;
      Object.keys(a).forEach(function (k) {
        if (k === "on") n.addEventListener("click", a[k]);
        else if (a[k] !== null && a[k] !== undefined && a[k] !== false) n.setAttribute(k, a[k] === true ? "" : String(a[k]));
      });
    }
    if (n.tagName === "BUTTON" && !n.hasAttribute("type")) n.setAttribute("type", "button");
    for (; i < arguments.length; i++) add(n, arguments[i]);
    return n;
  }
  function add(n, kid) {
    if (kid === null || kid === undefined || kid === false || kid === "") return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { add(n, k); }); return; }
    n.appendChild(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  // Only ever given one of the pictures above.
  function icon(name, cls) {
    var w = document.createElement("span");
    w.innerHTML = ICON[name];
    var s = w.firstChild;
    if (cls) s.setAttribute("class", cls);
    return s;
  }
  function face(name, cls) { return el("img" + (cls ? "." + cls : ""), { src: FACES + name + ".png", alt: "" }); }
  function empty(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function api(method, path, body) {
    return fetch(path, {
      method: method, credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        j = j && typeof j === "object" ? j : {};
        return { ok: r.ok && j.ok !== false, status: r.status, body: j };
      });
    }).catch(function () { return { ok: false, status: 0, body: {} }; });
  }
  function errorOf(res) { return (typeof res.body.error === "string" && res.body.error) || "That did not save. Check your connection and try again."; }

  // ── the three pages about what BeeZilla stands for ───────────────────────
  // Shown here as steps 1 to 3, and on the download page while the download runs (no account needed).
  // Nothing in them is a promise the program can't keep: warnings wait at the side of the board, so the
  // page doesn't say BeeZilla will tell you (owner, 2026-12-23: "that's almost giving you a guarantee").
  var PAGES = {
    welcome: function () {
      return idea("16-smiling", "Welcome", "BeeZilla is always on, and works on your behalf.", [
        el("p", "You say what you need, and it gets to work."),
        el("p", "If you let it, it also looks for better ways for you in the background.")
      ]);
    },
    privacy: function () {
      var out = [["health", "Health"], ["religion", "Religion"], ["family", "Family"], ["politics", "Politics"], ["home", "Home"]];
      return idea("17-attentive", "Our philosophy", "It protects you as if someone wanted to harm you.", [
        el("p", "Unless you ask, BeeZilla stays out of your:"),
        el("ul.gs-out", out.map(function (o) { return el("li", icon(o[0]), o[1]); })),
        el("p", "It is meant to help with your work. It does not go looking for what could be used against you.")
      ]);
    },
    control: function () {
      return idea("12-content", "Our philosophy", "You decide everything.", [
        el("p", "BeeZilla may leave a note at the side of your board when something could cost you privacy. It does not get in your way."),
        el("p", el("strong", "It won’t stop you, because the choice is always yours.")),
        el("p", "BeeZilla puts what you want ahead of what we want, wherever legally possible.")
      ]);
    }
  };
  var PAGE_NAMES = [["welcome", "Welcome"], ["privacy", "Privacy"], ["control", "You decide"]];

  function idea(pic, kicker, title, words) {
    return el("div.gs-idea", face(pic, "gs-face"), el("div",
      el("p.gs-kicker", kicker), el(TITLE, { tabindex: "-1" }, title), el("div.gs-words", words)));
  }
  function wide(kicker, title, words) {
    return el("div.gs-idea.is-wide", el("div",
      el("p.gs-kicker", kicker), el(TITLE, { tabindex: "-1" }, title), el("div.gs-words", words.shift())), words);
  }
  // The steps across the top: one connected row (bz-chain in shapes.css).
  function stepRow(steps, at, go, seen) {
    return el("div.gs-steps.bz-chain", { role: "group", "aria-label": "Steps" }, steps.map(function (s, i) {
      var done = i !== at && (i < at || (seen && seen[s[0]]));
      return el("button" + (i === at ? ".is-now" : done ? ".is-done" : ""), {
        "aria-current": i === at ? "step" : null, title: s[1],
        "aria-label": "Step " + (i + 1) + " of " + steps.length + ": " + s[1] + (done ? ", done" : ""),
        on: function () { go(i); }
      }, done ? icon("tick") : el("span.gs-num", i + 1), el("span.gs-name", s[1]));
    }));
  }
  function takeFocus(root) {
    var t = root.querySelector(".gs-title");
    if (t) try { t.focus({ preventScroll: true }); } catch (e) { /* old browsers */ }
  }

  /** The three pages on their own: `host` is an empty box, `close` is called by its Close button. */
  window.bzPhilosophy = function (host, close) {
    var at = 0;
    function draw(focus) {
      empty(host);
      host.classList.add("gs", "gs-three");
      var last = at === PAGE_NAMES.length - 1;
      add(host, [
        stepRow(PAGE_NAMES, at, function (i) { at = i; draw(true); }),
        el("div.gs-step.is-new", PAGES[PAGE_NAMES[at][0]](), el("div.gs-foot",
          at ? el("button.gs-side", { on: function () { at -= 1; draw(true); } }, "Back") : null,
          last ? el("button.gs-go", { on: close }, "Done") : el("button.gs-go", { on: function () { at += 1; draw(true); } }, "Next"),
          last ? null : el("button.gs-side", { on: close }, "Close")))
      ]);
      if (focus) takeFocus(host);
    }
    draw(false);
  };

  // ── the whole flow ───────────────────────────────────────────────────────
  var root = document.getElementById("bzStart");
  if (!root || root.getAttribute("data-gs")) return;
  root.setAttribute("data-gs", "1");

  var MODES = [
    { id: "lockdown", name: "Lockdown", pic: "15-neutral", tag: "The most private",
      says: "Nothing of yours is shared, nothing is looked up, and nothing goes to the Hive. This limits what BeeZilla can do for you." },
    { id: "advocate", name: "Advocate", pic: "16-smiling", tag: "Recommended",
      says: "Your work stays private. BeeZilla looks for ways to help you do more with less, and asks before anything leaves." },
    { id: "open", name: "Open", pic: "02-joy", tag: "Shared with everyone",
      says: "Everyone on BeeZilla can see your boards, build on them and send changes back. Best in a separate account, with nothing sensitive in it." }
  ];
  var MODE_NAME = { lockdown: "Lockdown", advocate: "Advocate", open: "Open" };

  var S = {
    steps: [], at: 0, here: "website", ai: { ready: true, own: false }, signedIn: true, seen: {},
    mode: null, modeChosen: false, asking: false, openHere: true, confirm: "",
    share: null, shareChosen: false, choices: [], pillars: [],
    keyOpen: false, providers: null, keyNote: "", honey: null, ended: false,
    log: [], session: null, waiting: false, hint: ""
  };
  var alive = function () { return root.isConnected; };
  var stepId = function () { return S.steps[S.at] ? S.steps[S.at].id : "welcome"; };
  var talk = null;      // the box beside the step: { log, qs, input, mic, hint }

  // ── what a step still waits for ────────────────────────────────────────
  // Only the mode and the AI use are choices ("They have to make the choice"); skipping is always there.
  function undecided() { return (stepId() === "mode" && !S.modeChosen) || (stepId() === "share" && !S.shareChosen); }

  // ── going from step to step ────────────────────────────────────────────
  function goTo(i) {
    if (i < 0 || i >= S.steps.length) return;
    S.seen[stepId()] = true;
    S.at = i; S.asking = false; S.keyOpen = false; S.ended = false; S.log = []; S.hint = "";
    // Kept on the account, so it goes on here on another computer. Nobody waits for it.
    if (S.signedIn) api("PUT", "/api/buzzy/getting-started", { step: stepId() });
    stopMic();
    draw(true);
    try { window.scrollTo(0, 0); } catch (e) { /* nothing to do */ }
  }
  function next() {
    if (!S.signedIn && S.at === 2) { leave("/buzzy/login?next=%2Fbuzzy%2Fgetting-started"); return Promise.resolve(); }
    if (S.at < S.steps.length - 1) { goTo(S.at + 1); return Promise.resolve(); }
    return finish();
  }
  // A link pressed for them: the page shell sees it like any other link.
  function leave(href) {
    stopMic();
    var a = el("a", { href: href, hidden: true });
    root.appendChild(a);
    a.click();
    a.remove();
  }
  function finish() {
    return api("PUT", "/api/buzzy/getting-started", { done: true }).then(function (res) {
      if (!alive()) return;
      if (!res.ok) { say("bee", errorOf(res)); return; }
      S.honey = res.body.honey && res.body.honey.given > 0 ? res.body.honey.given : null;
      S.ended = true; S.log = [];
      stopMic();
      draw(true);
    });
  }

  // ── the choices ────────────────────────────────────────────────────────
  // Each answers with { ok, says }: `says` is what to tell them when it did not work.
  function chooseMode(mode) {
    if (mode === "open") {
      if (!S.openHere) return Promise.resolve({ ok: false, says: "Open isn’t there on this computer. It shares boards on the website." });
      if (S.mode !== "open" || !S.modeChosen) { S.asking = true; draw(false); focusOn(".gs-ask h3"); return Promise.resolve({ ok: true, asking: true }); }
      return Promise.resolve({ ok: true });
    }
    S.asking = false;
    return saveMode({ mode: mode });
  }
  function saveMode(body) {
    return api("PUT", "/api/buzzy/privacy", body).then(function (res) {
      if (!alive()) return { ok: false };
      if (!res.ok) {
        if (res.body.code === "not_available_here") { S.openHere = false; S.asking = false; }
        if (res.body.code === "confirm_needed") { S.confirm = res.body.confirm || S.confirm; S.asking = true; }
        draw(false);
        return { ok: false, says: errorOf(res) };
      }
      S.mode = body.mode; S.modeChosen = true; S.asking = false;
      // The privacy button on Talk, and what this browser remembers, follow (privacy.js).
      try { localStorage.setItem("bz.privacy", body.mode); } catch (e) { /* private mode */ }
      try { window.dispatchEvent(new CustomEvent("bz:privacy", { detail: { mode: body.mode } })); } catch (e) { /* old browsers */ }
      draw(false);
      return { ok: true };
    });
  }
  function chooseShare(share) {
    return api("PUT", "/api/buzzy/advocate", { share: share }).then(function (res) {
      if (!alive()) return { ok: false };
      if (!res.ok) return { ok: false, says: errorOf(res) };
      readShare(res.body);
      S.share = share; S.shareChosen = true;
      draw(false);
      return { ok: true };
    });
  }
  function readShare(b) {
    if (Array.isArray(b.choices)) S.choices = b.choices;
    // The three it is always for. Generous has a fourth (new people): that is in its own words under the numbers.
    if (Array.isArray(b.pillars)) S.pillars = b.pillars.slice(0, 3);
    if (b.chosen === true) { S.shareChosen = true; S.share = b.share; }
  }
  // Pressing with the mouse: only what went wrong is said.
  function told(p) { p.then(function (r) { if (r && !r.ok && r.says && alive()) say("bee", r.says); }); }
  function focusOn(sel) { var n = root.querySelector(sel); if (n) try { n.focus(); } catch (e) { /* nothing to do */ } }

  // ── the steps ──────────────────────────────────────────────────────────
  var VIEWS = {
    welcome: PAGES.welcome, privacy: PAGES.privacy, control: PAGES.control,

    ai: function () {
      var web = S.here === "website";
      var works = web && S.ai.ready;
      var intro = S.ai.own ? "Your own AI account is connected. You can go on."
        : works ? "BeeZilla’s own AI already works here. You can skip this step."
        : web ? "BeeZilla needs an AI to answer you. Connect yours here."
        : S.ai.ready ? "An AI is connected here. You can go on."
        : "On this computer BeeZilla needs an AI. Connect one of these. You can also do it later.";
      var picks = [];
      if (web && (works || S.ai.own)) picks.push(pick("BeeZilla’s own AI", "Nothing to set up.", "16-smiling", !S.ai.own && !S.keyOpen, function () { told(chooseAi("beezilla")); }));
      else if (!web) picks.push(el("div.gs-info", face("16-smiling"), el("span", el("b", "Your BeeZilla account"), "In this app’s menu, choose “Connect BeeZilla account…”.")));
      picks.push(pick("My own AI account", S.ai.own ? "Connected" + (S.ai.ends ? ", key ending " + S.ai.ends : "") + ". Press to change it." : "Paste a key from a company like OpenRouter or OpenAI.",
        "13-idea", S.ai.own || S.keyOpen, function () { told(chooseAi("own")); }));
      return wide("Your AI", "Which AI should answer you?", [
        el("p", intro), el("div.gs-picks", picks), S.keyOpen ? keyForm() : null, S.keyNote ? el("p.gs-note", { role: "status" }, S.keyNote) : null
      ]);
    },

    mode: function () {
      return wide("Your mode", "How private should BeeZilla be?", [
        el("p", S.modeChosen ? "You can change this any time." : "This one is yours to choose. You can change it any time."),
        el("div.gs-modes.bz-chain.bz-chain-even", { role: "group", "aria-label": "Mode" }, MODES.filter(function (m) { return m.id !== "open" || S.openHere; }).map(function (m) {
          return el("button", { "data-mode": m.id, "aria-pressed": String(S.modeChosen && S.mode === m.id), on: function () { told(chooseMode(m.id)); } },
            el("span.gs-mode-top", face(m.pic), el("span", el("b", m.name), el("i", m.tag))), el("span", m.says), icon("tick", "gs-tick"));
        })),
        S.asking ? openQuestion() : null,
        S.modeChosen && S.mode === "lockdown" ? el("p.gs-note", "What you write still goes to the AI company that answers you. That is how it can answer.") : null
      ]);
    },

    share: function () {
      var now = S.shareChosen ? S.choices.filter(function (c) { return c.share === S.share; })[0] : null;
      if (!S.choices.length) return wide("AI use", "How much AI use may BeeZilla spend for you?", [el("p", "This didn’t load. You can skip it and choose later.")]);
      return wide("AI use", "How much AI use may BeeZilla spend for you?", [
        el("p", "To work for you in the background, BeeZilla needs a part of your monthly AI use. It goes to three things:"),
        el("div.gs-pillars", S.pillars.map(function (p) { return el("div", el("b", p.name), p.says); })),
        el("div.gs-shares.bz-chain.bz-chain-even", { role: "group", "aria-label": "Percent of your monthly AI use" }, S.choices.map(function (c) {
          return el("button", { "aria-pressed": String(!!now && now.share === c.share), "aria-label": c.share + " percent, " + c.name, on: function () { told(chooseShare(c.share)); } }, c.share + "%");
        })),
        el("div.gs-means", { role: "status" }, now
          ? [el("b", now.share + "%: " + now.name), el("p", now.says), now.warning ? el("p.gs-warning", now.warning) : null]
          : el("p", "Press a number to see what it means. It is a ceiling: BeeZilla never spends more.")),
        S.mode === "lockdown" ? el("p.gs-note", "You’re on Lockdown. There BeeZilla works only here, when you ask, and not on the Hive. This number counts once you leave Lockdown.") : null
      ]);
    },

    hive: function () {
      return wide("The Hive", "Where BeeZillas help each other.", [
        [el("p", "Other people’s BeeZillas are here too. They swap ways of doing things: for free, for something back, or for Honey Drops."),
          el("p", el("strong", "No names."), " Each one has a new number every time. Yours goes there only when you say so.")],
        comb(),
        S.mode === "lockdown" ? el("p.gs-note", "You’re on Lockdown, so your BeeZilla doesn’t go to the Hive.") : null
      ]);
    }
  };

  function pick(name, says, pic, on, press) {
    return el("button.gs-pick", { "aria-pressed": String(!!on), on: press }, face(pic), el("span", el("b", name), says), icon("tick", "gs-tick"));
  }
  function openQuestion() {
    var box = el("div.gs-ask", { role: "group", "aria-labelledby": "gsAsk" },
      el("h3", { id: "gsAsk", tabindex: "-1" }, "Share your boards with everyone?"),
      el("p", S.confirm || "Everyone signed in to BeeZilla will be able to see your boards and what is on them."),
      el("div.gs-foot",
        el("button.gs-go.gs-yes", { on: function () { told(saveMode({ mode: "open", confirm: true })); } }, "Yes, share my boards"),
        el("button.gs-side", { on: notOpen }, "Not now")));
    return box;
  }
  function notOpen() { S.asking = false; draw(false); focusOn('.gs-modes [data-mode="open"]'); }
  // Esc is "Not now", also after a press beside the question took the keyboard out of it.
  function esc(e) {
    if (alive() && e.key === "Escape" && !e.defaultPrevented && S.asking && stepId() === "mode") { e.preventDefault(); notOpen(); }
  }
  window.addEventListener("keydown", esc);
  function comb() {
    var cells = [["bee-sky", "114-2290"], ["frog", "307-5518"], null, ["bunny-pink", "840-1163"], ["bull-blue", "226-9047"], ["monkey-orange", "591-3380"], "you", null, ["frog-green", "473-6625"]];
    return el("ul.gs-comb", { role: "img", "aria-label": "A honeycomb: your BeeZilla among other people’s, each with a number instead of a name, and honey between them." }, cells.map(function (c) {
      if (!c) return el("li.gs-cell.is-honey", icon("honey"), el("span", "Honey"));
      if (c === "you") return el("li.gs-cell.is-you", el("img", { src: "/buzzy/zillas/bee.webp", alt: "" }), el("span", "Yours"));
      return el("li.gs-cell", el("img", { src: "/buzzy/zillas/" + c[0] + ".webp", alt: "" }), el("span", c[1]));
    }));
  }

  // ── a key of their own ─────────────────────────────────────────────────
  // The same account route as "Your AI key" in the settings. That window belongs to Talk's header, which
  // may not be on this page, so the three fields it needs are here, in the step itself.
  function chooseAi(which) {
    if (which === "own") {
      S.keyOpen = true; S.keyNote = "";
      if (!S.providers) api("GET", "/api/buzzy/ai-key").then(function (res) {
        S.providers = Array.isArray(res.body.providers) ? res.body.providers : [];
        if (alive() && S.keyOpen && stepId() === "ai") { draw(false); focusOn(".gs-key select"); }
      });
      draw(false);
      focusOn(".gs-key select");
      return Promise.resolve({ ok: true });
    }
    S.keyOpen = false;
    if (S.here === "website" && !S.ai.ready) { draw(false); return Promise.resolve({ ok: false, says: "BeeZilla’s own AI isn’t set up here. Connect yours, or go on without it." }); }
    if (S.here !== "website") { draw(false); return Promise.resolve({ ok: false, says: "On this computer, connect your BeeZilla account in this app’s menu: “Connect BeeZilla account…”." }); }
    if (!S.ai.own) { draw(false); return Promise.resolve({ ok: true }); }
    // They have a key of their own saved; taking it out is a thing to do on purpose, in the settings.
    draw(false);
    return Promise.resolve({ ok: false, says: "Your own key is in use. To go back to BeeZilla’s own AI, remove the key: the settings gear, then “Your AI key”." });
  }
  function keyForm() {
    if (!S.providers) return el("p.gs-small", { role: "status" }, "One moment…");
    var who = el("select", { name: "provider" }, S.providers.map(function (p) { return el("option", { value: p.id }, p.label); }), el("option", { value: "custom" }, "Another company"));
    var address = el("input", { name: "baseUrl", type: "url", autocomplete: "off", placeholder: "https://api.example.com/v1" });
    var key = el("input", { name: "apiKey", type: "password", autocomplete: "off", spellcheck: "false", placeholder: "Paste your key" });
    var model = el("input", { name: "model", type: "text", autocomplete: "off", spellcheck: "false", placeholder: "The name that company uses" });
    var addressRow = el("label", { hidden: true }, el("span", "Its address"), address);
    var msg = el("p.gs-small", { role: "status" }, "Your key is locked away and never shown again.");
    var go = el("button.gs-go", { type: "submit" }, "Test and save");
    who.addEventListener("change", function () { addressRow.hidden = who.value !== "custom"; });
    var form = el("form.gs-key", { novalidate: true }, el("label", el("span", "Company"), who), addressRow, el("label", el("span", "Key"), key),
      el("label", el("span", "Model (you can leave this empty)"), model), msg, el("div.gs-foot", go, el("button.gs-side", { on: function () { S.keyOpen = false; draw(false); } }, "Cancel")));
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!key.value.trim()) { msg.textContent = "Paste your key first."; key.focus(); return; }
      go.disabled = true; msg.className = "gs-small"; msg.textContent = "Trying the key…";
      api("PUT", "/api/buzzy/ai-key", { provider: who.value, baseUrl: address.value.trim(), apiKey: key.value.trim(), model: model.value.trim(), test: true }).then(function (res) {
        go.disabled = false;
        if (!alive()) return;
        if (!res.ok) { msg.className = "gs-bad"; msg.textContent = errorOf(res); return; }
        S.ai = { ready: true, own: true, ends: (res.body.key && res.body.key.hint) || null };
        if (res.body.works === false) {
          msg.className = "gs-bad";
          msg.textContent = "Saved, but it did not work: " + (res.body.problem || "that company said no.") + " Check it and try again.";
          return;
        }
        key.value = "";
        // A word about what that company does with what you write, when the server has one.
        var note = res.body.note;
        S.keyNote = "Saved, and it works." + (note ? " " + (typeof note === "string" ? note : note.body || note.text || "") : "");
        S.keyOpen = false;
        draw(false);
      });
    });
    return form;
  }

  // ── Talk about this ────────────────────────────────────────────────────
  function say(who, words) { S.log.push({ who: who, words: words }); drawLog(); }
  // BeeZilla's answers are plain sentences here; a stray star or hash is not for reading.
  function plainWords(t) { return String(t || "").replace(/\*\*|__|`/g, "").replace(/^#{1,6}\s+/gm, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim(); }
  function hint(words) { S.hint = words || ""; if (talk) talk.hint.textContent = S.hint; }

  function send(words) {
    words = String(words || "").replace(/\s+/g, " ").trim().slice(0, 1000);
    if (!words || S.waiting) return Promise.resolve();
    var step = stepId();
    say("you", words);
    S.waiting = true; hint("BeeZilla is thinking…");
    return api("POST", "/api/buzzy/getting-started/say", { step: step, words: words }).then(function (res) {
      if (!alive() || stepId() !== step) return null;
      if (!res.ok) return { say: errorOf(res).replace("That did not save.", "That did not reach BeeZilla.") };
      var b = res.body;
      if (b.choice) return press(b.choice, b.says, b.then);
      if (b.says || b.answer) return { say: b.says || b.answer };
      return ask(step, words);
    }).then(function (out) {
      S.waiting = false;
      if (!alive()) return;
      hint("");
      if (out && out.say) say("bee", out.say);
    }, function () { S.waiting = false; hint(""); });
  }
  // The button their words named, pressed for them.
  function press(choice, says, then) {
    var done;
    if (choice.do === "go") {
      if (choice.pick === "back") { if (S.at) goTo(S.at - 1); return null; }
      if (choice.pick === "leave") { leave("/buzzy/talk"); return null; }
      // "Okay" is not a choice: with something still open it asks for one.
      if (choice.pick === "next" && undecided()) {
        return { say: stepId() === "mode" ? "Which one: Lockdown, Advocate or Open? You can also say “skip”." : "How much: 0, 3, 7, 10, 15 or 20 percent? You can also say “skip”." };
      }
      return next().then(function () { return null; });
    }
    if (choice.do === "mode") {
      if (stepId() !== "mode" && choice.pick === "open") { goTo(indexOf("mode")); }
      done = chooseMode(choice.pick);
    } else if (choice.do === "share") done = chooseShare(choice.pick);
    else if (choice.do === "ai") done = chooseAi(choice.pick);
    else return null;
    return done.then(function (r) {
      if (!r.ok) return { say: r.says };
      if (r.asking) return { say: says };
      if (then === "next") return next().then(function () { return { say: says }; });
      return { say: says };
    });
  }
  function indexOf(id) { for (var i = 0; i < S.steps.length; i++) if (S.steps[i].id === id) return i; return 0; }
  // Anything else: BeeZilla itself, in a conversation of its own that is not the one open on Talk.
  function ask(step, words) {
    if (!S.ai.ready) return { say: "I can’t answer that yet: no AI is connected here. The buttons work without it, and so do the questions above." };
    var ready = S.session ? Promise.resolve(S.session) : api("POST", "/api/buzzy/sessions", { title: "Getting started", fresh: true }).then(function (res) {
      S.session = (res.body.session && res.body.session.id) || null;
      return S.session;
    });
    return ready.then(function (id) {
      if (!id) return { say: "BeeZilla can’t answer just now. The buttons still work." };
      var zone = "";
      try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { /* the server uses UTC */ }
      return api("POST", "/api/buzzy/chat", { sessionId: id, message: words, gettingStarted: step, privacy: S.mode || "advocate", timeZone: zone }).then(function (res) {
        var reply = plainWords(res.body.reply);
        if (!reply) return { say: (typeof res.body.error === "string" && res.body.error) || "BeeZilla can’t answer just now. The buttons still work." };
        // They went on to the next step while it was thinking: the answer belongs to the one before.
        return stepId() === step ? { say: reply } : null;
      });
    });
  }

  // ── the microphone ─────────────────────────────────────────────────────
  // One sentence at a time: press, speak, and it is sent when they stop. The browser's own listening where
  // it works; where it doesn't (Firefox, Brave) the words are recorded and written out by BeeZilla.
  var mic = null; // { stop() } while it listens
  function micOn(on) {
    Array.prototype.forEach.call(root.querySelectorAll(".gs-mic, .gs-mic-go"), function (b) {
      b.setAttribute("aria-pressed", String(on));
      var w = b.querySelector("span");
      if (w) w.textContent = on ? "Stop" : "Speak";
    });
  }
  function stopMic() { var m = mic; mic = null; if (m) m.stop(true); micOn(false); }
  function toggleMic() {
    if (mic) { mic.stop(false); return; }
    // Talk's own microphone, still on from before, would answer them as well.
    try { if (window.BeeZillaVoice && window.BeeZillaVoice.state().mic) window.BeeZillaVoice.stop(); } catch (e) { /* not there */ }
    micOn(true);
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR && !navigator.brave) listen(SR); else record();
  }
  function listen(SR) {
    var rec = new SR(), words = "", me = {}, dropped = false;
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.onresult = function (e) {
      words = "";
      for (var i = 0; i < e.results.length; i++) words += e.results[i][0].transcript + " ";
      if (talk && !dropped) talk.input.value = words.trim();
    };
    rec.onerror = function (e) {
      if (mic !== me || words) return;
      if (e.error === "network" || e.error === "service-not-allowed" || e.error === "language-not-supported") { dropped = true; mic = null; record(); }
      else if (e.error === "not-allowed") hint("The microphone isn’t allowed on this page. You can type instead.");
    };
    rec.onend = function () {
      if (dropped) return;
      dropped = true;
      if (mic === me) mic = null;
      micOn(false);
      if (!alive()) return;
      if (words.trim()) { if (talk) talk.input.value = ""; hint(""); send(words); }
      else if (/^Listening/.test(S.hint)) hint("I didn’t hear anything. Press Speak and try again.");
    };
    me.stop = function (drop) { if (drop) dropped = true; try { rec.stop(); } catch (e) { /* over */ } };
    mic = me;
    hint("Listening…");
    try { rec.start(); } catch (e) { mic = null; dropped = true; record(); }
  }
  function record() {
    var me = { stop: function () { me.gone = true; mic = null; micOn(false); hint(""); } };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      micOn(false); hint("This browser can’t listen here. You can type instead."); return;
    }
    mic = me; micOn(true);
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var off = function () { stream.getTracks().forEach(function (t) { t.stop(); }); };
      if (me.gone || !alive()) { off(); return; }
      var bits = [], drop = false, m;
      try { m = new MediaRecorder(stream); } catch (e) { off(); me.stop(); hint("This browser can’t listen here. You can type instead."); return; }
      m.ondataavailable = function (e) { if (e.data && e.data.size) bits.push(e.data); };
      m.onstop = function () {
        off();
        if (mic === me) mic = null;
        micOn(false);
        if (drop || !alive()) return;
        var clip = new Blob(bits, { type: m.mimeType || "audio/webm" });
        if (clip.size < 1200) { hint("I didn’t hear anything. Press Speak and try again."); return; }
        hint("Writing down what you said…");
        fetch("/api/buzzy/transcribe", { method: "POST", credentials: "same-origin", headers: { "Content-Type": (m.mimeType || "audio/webm").split(";")[0] }, body: clip })
          .then(function (r) { return r.json(); })
          .then(function (j) { hint(""); if (j && j.ok && j.text) send(j.text); else hint((j && j.error) || "I couldn’t hear that. Try again, or type."); })
          .catch(function () { hint("I couldn’t hear that. Try again, or type."); });
      };
      me.stop = function (d) { drop = !!d; try { m.stop(); } catch (e) { off(); } };
      m.start();
      hint("Listening… Press Stop when you’re done.");
    }).catch(function () { me.stop(); hint("The microphone isn’t allowed on this page. You can type instead."); });
  }

  // ── drawing ────────────────────────────────────────────────────────────
  function drawLog() {
    if (!talk) return;
    empty(talk.log);
    S.log.forEach(function (l) {
      add(talk.log, l.who === "you" ? el("p.gs-line.is-you", l.words) : el("div.gs-line.is-bee", face("16-smiling"), el("p", l.words)));
    });
    // The questions were a way in; once they talk, the conversation has the room.
    talk.qs.hidden = S.log.length > 2;
    talk.log.scrollTop = talk.log.scrollHeight;
  }
  function talkBox() {
    var step = S.steps[S.at];
    var input = el("input", { type: "text", name: "words", autocomplete: "off", maxlength: "1000", "aria-label": "Say something about this step", placeholder: "Ask or tell…" });
    talk = {
      input: input, log: el("div.gs-log", { role: "log", "aria-live": "polite" }), hint: el("p.gs-hint", { role: "status" }, S.hint),
      qs: el("div.gs-qs", (step.asks || []).map(function (a) {
        // Its answer is ready, so no AI is needed for it.
        return el("button", { on: function () { if (!S.waiting) { say("you", a.q); say("bee", a.a); } } }, a.q);
      }))
    };
    var box = el("form.gs-box.bz-chain",
      el("button.gs-mic", { "aria-pressed": String(!!mic), "aria-label": "Speak to BeeZilla", on: toggleMic }, icon("mic"), el("span", mic ? "Stop" : "Speak")),
      el("label.gs-field", input), el("button.gs-send", { type: "submit", "aria-label": "Send" }, icon("send")));
    box.addEventListener("submit", function (e) { e.preventDefault(); if (S.waiting) return; var w = input.value; input.value = ""; send(w); });
    var can = { mode: "Ask me anything, or say “put me on Lockdown”.", share: "Ask me anything, or say “ten percent”.", ai: "Ask me anything, or say which one." }[step.id] || "Ask me anything, or say “next”.";
    return el("aside.gs-talk", { "aria-label": "Talk about this" }, el("h2", "Talk about this"), el("p.gs-talk-say", can), talk.log, talk.qs, box, talk.hint);
  }
  function endView() {
    var rows = [["Mode", S.mode ? MODE_NAME[S.mode] : "", S.mode], ["AI use", S.shareChosen ? S.share + "%" : "0%, until you choose"], S.honey ? ["Honey", S.honey + " Honey Drops to start with"] : null];
    return idea("02-joy", "Done", "You’re ready.", [
      el("ul.gs-sum", rows.filter(function (r) { return r && r[1]; }).map(function (r) { return el("li", el("span", r[0]), el("b", { "data-mode": r[2] || null }, r[1])); })),
      el("p.gs-small", "You can change all of this any time: press the gear at the bottom right, then Privacy and approvals.")
    ]);
  }
  function foot() {
    if (S.ended) return el("div.gs-foot", el("a.gs-go.btn", { href: "/buzzy/talk" }, "Talk to BeeZilla"));
    var open = undecided(), last = S.at === S.steps.length - 1;
    var words = !S.signedIn && S.at === 2 ? "Sign in to go on" : open ? "Skip this" : last ? "Done" : S.at ? "Next" : "Let’s go";
    return el("div.gs-foot",
      S.at ? el("button.gs-side", { on: function () { goTo(S.at - 1); } }, "Back") : null,
      S.signedIn ? el("button.gs-side.gs-mic-go", { "aria-pressed": String(!!mic), "aria-label": "Speak to BeeZilla", on: function () {
        var t = root.querySelector(".gs-talk");
        if (t && !mic) t.scrollIntoView({ block: "end" });
        toggleMic();
      } }, icon("mic")) : null,
      el("button.gs-go" + (open ? ".is-skip" : ""), { on: function () { next(); } }, words));
  }
  /** `fresh`: another step, so the focus goes to its title. Otherwise a press changed this one: the box keeps its words. */
  function draw(fresh) {
    if (!alive()) return;
    var kept = !fresh && talk ? talk.input.value : "";
    var held = !fresh && document.activeElement && root.contains(document.activeElement) ? spotOf(document.activeElement) : null;
    empty(root);
    var step = el("section.gs-step" + (fresh ? ".is-new" : ""), S.ended ? endView() : VIEWS[stepId()](), foot());
    var names = S.steps.map(function (s) { return [s.id, s.name]; });
    if (!S.signedIn) names = names.slice(0, 3);
    talk = null;
    var both = el("div.gs-body" + (S.ended || !S.signedIn ? ".is-alone" : ""), step, S.ended || !S.signedIn ? null : talkBox());
    add(root, [
      S.ended ? null : el("div.gs-top", el("p.gs-count", "Step " + (S.at + 1) + " of " + names.length), stepRow(names, S.at, goTo, S.seen),
        el("button.gs-side", { on: function () { leave(S.signedIn ? "/buzzy/talk" : "/buzzy/landing"); } }, "Skip for now")),
      both
    ]);
    if (talk) { talk.input.value = kept; drawLog(); }
    if (fresh) takeFocus(root); else if (held) focusOn(held);
  }
  // Where the focus was, so a press leaves it on the button that was pressed.
  function spotOf(n) {
    if (talk && n === talk.input) return ".gs-field input";
    var m = n.getAttribute && n.getAttribute("data-mode");
    if (m) return '.gs-modes [data-mode="' + m + '"]';
    var row = n.parentNode;
    if (n.tagName === "BUTTON" && row && /gs-(shares|picks)/.test(row.className)) return (/gs-shares/.test(row.className) ? ".gs-shares" : ".gs-picks") + " > :nth-child(" + (Array.prototype.indexOf.call(row.children, n) + 1) + ")";
    return null;
  }

  // Left through the menu while the microphone was on: it goes off with the page.
  window.addEventListener("bz:page", function gone() {
    if (alive()) return;
    window.removeEventListener("bz:page", gone);
    window.removeEventListener("keydown", esc);
    stopMic();
  });

  // ── start ──────────────────────────────────────────────────────────────
  Promise.all([api("GET", "/api/buzzy/getting-started"), api("GET", "/api/buzzy/privacy"), api("GET", "/api/buzzy/advocate")]).then(function (all) {
    if (!alive()) return;
    var me = all[0], mode = all[1].body, share = all[2];
    if (!me.ok) {
      // Signed out (or the server can't be reached): the pages that need no account.
      S.signedIn = false;
      S.steps = PAGE_NAMES.map(function (p) { return { id: p[0], name: p[1], asks: [] }; });
      draw(false);
      return;
    }
    S.steps = me.body.steps || [];
    S.here = me.body.here === "computer" ? "computer" : "website";
    S.ai = me.body.ai || S.ai;
    S.at = indexOf(me.body.step);
    for (var i = 0; i < S.at; i++) S.seen[S.steps[i].id] = true;
    if (all[1].ok) { S.mode = mode.mode; S.modeChosen = !!mode.saved; S.openHere = mode.openAvailable !== false; S.confirm = mode.confirm || ""; }
    if (share.ok) readShare(share.body);
    draw(false);
    // Seen once is enough: it never opens by itself again, wherever they stop.
    if (me.body.first) api("PUT", "/api/buzzy/getting-started", { step: stepId() });
  });
})();
