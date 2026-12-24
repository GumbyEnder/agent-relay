/**
 * Getting started, step by step (issue #874). Draws /buzzy/getting-started, and lends its first three
 * pages, and one to read about the modes, to the download page (window.bzPhilosophy). getting-started.css dresses it; the server side is
 * src/lib/buzzy/gettingStarted.ts.
 *
 * Decided 2026-12-23: a road of steps, with connected arrows at the top that show where you are. The
 * buttons are on the page, and a person can also just talk their way through.
 *
 * How it holds together:
 *   - one step at a time. The big yellow button goes on. Where something is still to choose it is grey and
 *     says so. How private it is, nobody decides for them: the mode has to be picked before going on, with
 *     nothing ticked and Advocate marked as recommended. The amount may stay at 0, and the button says that;
 *   - "Talk about this" beside it. What somebody types or says goes to the server first (…/say), which
 *     answers with a button to press when the words clearly name one. press() then presses that very
 *     button, so talking can do nothing the page can't, and Open still asks its question;
 *   - every other question goes to BeeZilla (/api/buzzy/chat) in a conversation of its own, with the step's
 *     name. Where no AI is connected it says so, and the buttons go on working;
 *   - who speaks is spoken to: the answer to something said is read out in BeeZilla's one voice, the same as
 *     in Talk (never the browser's). Who types reads. The Speak button is Stop while it talks.
 * Every word that comes from a server or a person is put in as text, never as markup.
 */
(function () {
  "use strict";

  var FACES = "/buzzy/brand/revision6_expressions_";
  // On its own page a step's title is the page's title; on the download page it stands under that page's.
  var TITLE = document.getElementById("bzStart") ? "h1.gs-title" : "h2.gs-title";
  var ICON = {
    tick: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5.5 5.5L20 6.5"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v14H5z"/></svg>',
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
  // el("p.gs-small", "words") or el("button.primary.gs-go", { type: "button" }, child, "words")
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
  // page doesn't say BeeZilla will tell you (decided 2026-12-23: that would sound like a guarantee).
  var PAGES = {
    welcome: function () {
      return idea("16-smiling", "Welcome", "BeeZilla is an agent that works for you.", [
        el("p", "You say what you need, and it gets to work."),
        el("p", "If you let it, it also looks for better ways for you in the background. That stays off until you choose how much.")
      ]);
    },
    privacy: function () {
      var out = [["health", "Health"], ["religion", "Religion"], ["family", "Family"], ["politics", "Politics"], ["home", "Home"]];
      return idea("17-attentive", "Our philosophy", "We build it as if someone wanted to harm you.", [
        el("p", "Unless you bring them up, BeeZilla is meant to stay out of your:"),
        el("ul.gs-out", out.map(function (o) { return el("li", icon(o[0]), o[1]); })),
        el("p", "When it works by itself it leaves out what looks private. It can miss some.")
      ]);
    },
    control: function () {
      return idea("12-content", "Our philosophy", "You decide everything.", [
        el("p", "BeeZilla may leave a note at the side of your board when something could cost you privacy. It does not get in your way."),
        el("p", el("strong", "It won’t stop you, because the choice is always yours.")),
        el("p", "What you want is meant to come before what we want. That is what we aim for, not a guarantee.")
      ]);
    },
    // Only on the download page, to read: whoever knows the three modes before the app is installed
    // chooses more easily. The choice itself is step 5.
    modes: function () {
      return wide("Three modes", "You choose how private it is.", [
        el("p", "You pick one when you start. You can change it any time."),
        el("ul.gs-read", MODES.map(function (m) {
          return el("li", { "data-mode": m.id }, el("span.gs-mode-top", face(m.pic), el("span", el("b", m.name), el("i", m.tag))), el("p", m.says),
            m.id === "lockdown" ? el("p", "What you write still goes to the AI company that answers you, unless that AI runs on your own computer. What you say out loud goes to an AI too. On the website, your work stays in your BeeZilla account.") : null,
            m.id === "open" ? el("p", "Open is on the website, not in the app.") : null);
        }))
      ]);
    }
  };
  var MODES = [
    { id: "lockdown", name: "Lockdown", pic: "15-neutral", tag: "The most private",
      says: "Nothing of yours is shared, nothing is looked up, and nothing goes to the Hive. What you write still goes to the AI that answers you. BeeZilla can do less for you this way." },
    { id: "advocate", name: "Advocate", pic: "16-smiling", tag: "Recommended",
      says: "Your work stays yours. BeeZilla can look things up on the web, and look for ways to help you do more with less. What it thinks of by itself, it asks you about before anything leaves." },
    { id: "open", name: "Open", pic: "02-joy", tag: "Shared with everyone",
      says: "Everyone on BeeZilla can see your boards, build on them and send changes back. Best in a separate account, with nothing sensitive in it." }
  ];
  var PAGE_NAMES = [["welcome", "Welcome"], ["privacy", "Privacy"], ["control", "You decide"]];
  var READ_NAMES = PAGE_NAMES.concat([["modes", "Modes"]]);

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
      return el("button" + (i === at ? ".is-now.on" : done ? ".is-done" : ""), {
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

  /** Those pages on their own: `host` is an empty box, `close` is called by its Close button. */
  window.bzPhilosophy = function (host, close) {
    var at = 0;
    function draw(focus) {
      empty(host);
      host.classList.add("gs", "gs-three");
      var last = at === READ_NAMES.length - 1;
      add(host, [
        stepRow(READ_NAMES, at, function (i) { at = i; draw(true); }),
        el("div.gs-step.is-new", PAGES[READ_NAMES[at][0]](), el("div.gs-foot",
          at ? el("button.gs-side", { on: function () { at -= 1; draw(true); } }, "Back") : null,
          last ? el("button.primary.gs-go", { on: close }, "Done") : el("button.primary.gs-go", { on: function () { at += 1; draw(true); } }, "Next"),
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

  var MODE_NAME = { lockdown: "Lockdown", advocate: "Advocate", open: "Open" };

  var S = {
    steps: [], at: 0, here: "website", ai: { ready: true, own: false }, signedIn: true, seen: {},
    mode: null, modeChosen: false, asking: false, openHere: true, confirm: "",
    openSays: "", where: null,        // in the app: why Open isn't there, and which of two modes this is (appMode.ts)
    share: null, shareChosen: false, choices: [], pillars: [],
    keyOpen: false, providers: null, keyNote: "", honey: null, ended: false,
    log: [], session: null, waiting: false, hint: "",
    nudged: false, modeStuck: false   // asked to pick a mode; saving one failed, so nobody is held at it
  };
  var alive = function () { return root.isConnected; };
  var stepId = function () { return S.steps[S.at] ? S.steps[S.at].id : "welcome"; };
  var talk = null;      // the box beside the step: { log, qs, input, mic, hint }

  // ── what a step still waits for ────────────────────────────────────────
  // Only the mode and the AI use are choices. The mode comes first: nothing
  // after it opens before one is picked. The amount may stay at 0, where everybody starts. "Skip for now"
  // is always there.
  function needsMode() { return S.signedIn && !S.modeChosen && !!S.mode && !S.modeStuck; }
  function mustPick() { return stepId() === "mode" && needsMode(); }
  function undecided() { return (stepId() === "mode" && !S.modeChosen) || (stepId() === "share" && !S.shareChosen); }

  // ── going from step to step ────────────────────────────────────────────
  function goTo(i) {
    if (i < 0 || i >= S.steps.length) return;
    if (i > indexOf("mode") && needsMode()) {
      if (mustPick()) { nudge(); return; }
      i = indexOf("mode");
    }
    S.seen[stepId()] = true;
    S.nudged = false;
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
  /** The big button, or the arrows, with no mode picked: it says what is missing, and where. */
  function nudge() {
    S.nudged = true; draw(false); focusOn(".gs-modes button");
    // Under three cards it was out of sight on a phone: it stands above them, and comes into view.
    var says = root.querySelector(".gs-bad");
    if (says && says.scrollIntoView) says.scrollIntoView({ block: "start" });
  }
  function goWords() {
    var open = undecided();
    if (!S.signedIn && S.at === 2) return "Sign in to go on";
    if (mustPick()) return "Pick one";
    if (open && stepId() === "share" && S.choices.length) return "Leave it at 0";
    return open ? "Skip this" : S.at === S.steps.length - 1 ? "Done" : S.at ? "Next" : "Let’s go";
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
      if (!S.openHere) return Promise.resolve({ ok: false, says: S.openSays || "Open isn’t there on this computer. It shares boards on the website." });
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
        else if (res.body.code === "confirm_needed") { S.confirm = res.body.confirm || S.confirm; S.asking = true; }
        else S.modeStuck = true;
        draw(false);
        return { ok: false, says: errorOf(res) };
      }
      S.mode = body.mode; S.modeChosen = true; S.asking = false; S.nudged = false;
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
      if (inApp()) return appAi();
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
        S.nudged && needsMode() ? el("p.gs-bad", { role: "alert" }, "Pick one of these first. Advocate is the one we recommend.") : null,
        el("div.gs-modes.bz-chain.bz-chain-even.bz-chain-upright-phone", { role: "group", "aria-label": "Mode" }, MODES.filter(function (m) { return m.id !== "open" || S.openHere; }).map(function (m) {
          return el("button", { "data-mode": m.id, "aria-pressed": String(S.modeChosen && S.mode === m.id), on: function () { told(chooseMode(m.id)); } },
            el("span.gs-mode-top", face(m.pic), el("span", el("b", m.name), el("i", m.tag))), el("span", m.says), icon("tick", "gs-tick"));
        })),
        S.asking ? openQuestion() : null,
        whereLine(),
        S.modeChosen && S.mode === "lockdown" ? el("p.gs-note", lockdownKeeps()) : null
      ]);
    },

    share: function () {
      var now = S.shareChosen ? S.choices.filter(function (c) { return c.share === S.share; })[0] : null;
      if (!S.choices.length) return wide("AI use", "How much AI use may BeeZilla spend for you?", [el("p", "This didn’t load. You can skip it and choose later.")]);
      return wide("AI use", "How much AI use may BeeZilla spend for you?", [
        [el("p", "To work for you in the background, BeeZilla needs a part of your monthly AI use. It goes to three things."),
          el("p", el("strong", "Above 0, it reads your recent work"), " with the AI that answers you, to find ways to help. It leaves out what looks private, but it can miss some.")],
        el("div.gs-pillars", S.pillars.map(function (p) { return el("div", el("b", p.name), p.says); })),
        el("div.gs-shares.bz-chain.bz-chain-even", { role: "group", "aria-label": "Percent of your monthly AI use" }, S.choices.map(function (c) {
          return el("button", { "aria-pressed": String(!!now && now.share === c.share), "aria-label": c.share + " percent, " + c.name, on: function () { told(chooseShare(c.share)); } }, c.share + "%");
        })),
        el("div.gs-means", { role: "status" }, now
          ? [el("b", now.share + "%: " + now.name), el("p", now.says), now.warning ? el("p.gs-warning", now.warning) : null]
          : el("p", "Press a number to see what it means. It is the most BeeZilla may spend. Until you pick one it is 0: BeeZilla answers you in the moment, and does nothing for you between conversations.")),
        S.mode === "lockdown" ? el("p.gs-note", "You’re on Lockdown. There BeeZilla works only here, when you ask, and not on the Hive. This number counts once you leave Lockdown.") : null
      ]);
    },

    hive: function () {
      return wide("The Hive", "Where BeeZillas help each other.", [
        [el("p", "Other people’s BeeZillas are here too. They swap ways of doing things: " + (S.noHoney ? "for free or for something back." : "for free, for something back, or for Honey Drops.")),
          el("p", el("strong", "No names."), " Each one has a new number every time. Yours goes there only when you say so.")],
        comb(),
        S.mode === "lockdown" ? el("p.gs-note", "You’re on Lockdown, so your BeeZilla doesn’t go to the Hive.") : null
      ]);
    }
  };

  // ── in the app's own window ────────────────────────────────────────────
  // Its Settings window holds the account and the key (desktop/preload.cjs), locked by the computer itself. So no
  // key is typed on this page there. When the person comes back from it, the step looks again at what is connected.
  function inApp() { return S.here !== "website" && !!(window.beezilla && window.beezilla.app && window.beezilla.app.openSettings); }
  var APP_AI = {
    beezilla: "Connected: your BeeZilla account. You can go on.", own: "Connected: your own AI. You can go on.",
    expired: "Your account’s sign-in has run out. Connect it again in the app’s Settings.", none: "Nothing is connected yet, so BeeZilla can’t answer. Connect one here, or do it later."
  };
  function appAi() {
    var picks = [pick("Open the app’s Settings", "Connect your BeeZilla account there, or put in a key of your own. It is kept locked on this computer.", "16-smiling", S.ai.app === "beezilla" || S.ai.app === "own", function () { told(openSettings()); })];
    // A key saved on this page before the app had its own window can still be changed.
    if (S.ai.own) picks.push(pick("My own AI account", "Connected" + (S.ai.ends ? ", key ending " + S.ai.ends : "") + ". Press to change it.", "13-idea", true, function () { told(chooseAi("own")); }));
    return wide("Your AI", "Which AI should answer you?", [
      el("p", { id: "gsAppAi", role: "status" }, S.ai.own ? "Your own AI account is connected. You can go on." : APP_AI[S.ai.app] || APP_AI.none),
      el("div.gs-picks", picks), S.keyOpen ? keyForm() : null, S.keyNote ? el("p.gs-note", { role: "status" }, S.keyNote) : null
    ]);
  }
  function openSettings() {
    return Promise.resolve(window.beezilla.app.openSettings()).then(function (r) { return !!(r && r.ok); }, function () { return false; }).then(function (ok) {
      if (!alive()) return { ok: false };
      S.keyNote = ok ? "Come back here when you’re done." : "";
      if (stepId() === "ai") draw(false);
      return ok ? { ok: true } : { ok: false, says: "Settings didn’t open. It’s also in the BeeZilla menu." };
    });
  }
  // Saving there starts BeeZilla's engine again, so the first answers may fail: a few tries.
  function lookAgain(left) {
    if (!alive() || !inApp() || S.ended || stepId() !== "ai") return;
    api("GET", "/api/buzzy/getting-started").then(function (r) {
      if (!alive() || stepId() !== "ai") return;
      if (!r.ok) { if (left > 0) setTimeout(function () { lookAgain(left - 1); }, 2000); return; }
      if (!r.body.ai || JSON.stringify(r.body.ai) === JSON.stringify(S.ai)) return;
      S.ai = r.body.ai; S.keyNote = "";
      draw(false);
    });
  }
  window.addEventListener("focus", function look() {
    if (!alive()) { window.removeEventListener("focus", look); return; }
    if (!S.keyOpen) lookAgain(10);
  });
  // The app and the website each keep a mode: which one this is, where the other is changed, and why Open isn't here.
  function whereLine() {
    if (!S.where && (S.openHere || !S.openSays)) return null;
    var w = S.where, p = el("p.gs-small.gs-where", w ? w.says : null);
    if (w && w.link && /^https?:\/\//.test(w.link.url)) add(p, [" ", el("a", { href: w.link.url, target: "_blank", rel: "noopener noreferrer" }, w.link.label)]);
    if (!S.openHere && S.openSays) add(p, [w ? " " : null, S.openSays]);
    return p;
  }

  // What Lockdown can't change, for this person: who gets their words, who hears them, and where their work is.
  function lockdownKeeps() {
    return "What you write still goes to the AI company that answers you. That is how it can answer. " +
      (S.ai.own ? "What you say out loud goes to that company too when BeeZilla can use it for voice. If not, voice is off."
        : "What you say out loud goes to BeeZilla’s speech AI, to be written down.") +
      (S.here === "website" ? " This is the website, so your work is still kept in your BeeZilla account." : " Nothing you make here goes up to your BeeZilla account on the website.");
  }
  function pick(name, says, pic, on, press) {
    return el("button.gs-pick", { "aria-pressed": String(!!on), on: press }, face(pic), el("span", el("b", name), says), icon("tick", "gs-tick"));
  }
  function openQuestion() {
    var box = el("div.gs-ask", { role: "group", "aria-labelledby": "gsAsk" },
      el("h3", { id: "gsAsk", tabindex: "-1" }, "Share your boards with everyone?"),
      el("p", S.confirm || "Everyone signed in to BeeZilla will be able to see your boards and what is on them."),
      el("div.gs-foot",
        el("button.primary.pp-yes.gs-go.gs-yes", { on: function () { told(saveMode({ mode: "open", confirm: true })); } }, "Yes, share my boards"),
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
    return el("ul.gs-comb", { role: "img", "aria-label": "A honeycomb: your BeeZilla among other people’s, each with a number instead of a name" + (S.noHoney ? "." : ", and honey between them.") }, cells.map(function (c) {
      if (!c && S.noHoney) return el("li.gs-cell.is-none");
      if (!c) return el("li.gs-cell.is-honey", icon("honey"), el("span", "Honey"));
      if (c === "you") return el("li.gs-cell.is-you", el("img", { src: "/buzzy/zillas/bee.webp", alt: "" }), el("span", "Yours"));
      return el("li.gs-cell", el("img", { src: "/buzzy/zillas/" + c[0] + ".webp", alt: "" }), el("span", c[1]));
    }));
  }

  // ── a key of their own ─────────────────────────────────────────────────
  // The same account route as "Your AI key" in the settings. That window belongs to Talk's header, which
  // may not be on this page, so the three fields it needs are here, in the step itself.
  function chooseAi(which) {
    if (inApp() && !(which === "own" && S.ai.own)) return openSettings();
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
    var go = el("button.primary.gs-go", { type: "submit" }, "Test and save");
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
        // What that company does with what you write is said once, on the board, after the first conversation.
        S.keyNote = "Saved, and it works." + (res.body.noteWaits ? " Once you’ve talked with BeeZilla, a note about this company’s terms waits beside your board." : "");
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

  /** `spoken`: they said it, so the answer is read out too. */
  function send(words, spoken) {
    words = String(words || "").replace(/\s+/g, " ").trim().slice(0, 1000);
    if (!words) return Promise.resolve();
    if (S.waiting) { hint("One moment. BeeZilla is still answering."); return Promise.resolve(); }
    // Said out loud, a key would stand in the log and go to the AI. Typed, the box asks first (talkBox).
    if (spoken && window.BeeZillaKeyCheck && window.BeeZillaKeyCheck.looksLikeKey(words)) { hint("That sounded like a key, so it wasn’t sent. Never say one out loud here."); return Promise.resolve(); }
    var step = stepId();
    hush();
    say("you", words);
    S.waiting = true; hint("BeeZilla is thinking…");
    return api("POST", "/api/buzzy/getting-started/say", { step: step, words: words }).then(function (res) {
      if (!alive() || stepId() !== step) return null;
      if (!res.ok) return { say: errorOf(res).replace("That did not save.", "That did not reach BeeZilla.") };
      var b = res.body;
      if (b.choice) return press(b);
      if (b.says || b.answer) return { say: b.says || b.answer, ours: true };
      return ask(step, words, spoken);
    }).then(function (out) {
      S.waiting = false;
      if (!alive()) return;
      if (S.hint !== TALKS) hint("");
      if (out && out.say) say("bee", out.say);
      if (out && out.say && out.ours && spoken) readOut(step, words);
    }, function () { S.waiting = false; hint(""); });
  }
  // The button their words named, pressed for them. `ours`: the server's own sentence, which it can also read out.
  function press(heard) {
    var choice = heard.choice, says = heard.says, done;
    if (choice.do === "go") {
      if (choice.pick === "back") { if (S.at) goTo(S.at - 1); return null; }
      if (choice.pick === "leave") { leave("/buzzy/talk"); return null; }
      // "Okay" is not a choice: with something still open it asks for one. Nor is "skip", for the mode.
      if ((choice.pick === "next" && undecided()) || mustPick()) {
        return { say: heard.asks, ours: true };
      }
      var open = undecided();
      return next().then(function () { return open && says ? { say: says, ours: true } : null; });
    }
    if (choice.do === "mode") {
      if (stepId() !== "mode" && choice.pick === "open") { goTo(indexOf("mode")); }
      done = chooseMode(choice.pick);
    } else if (choice.do === "share") done = chooseShare(choice.pick);
    else if (choice.do === "ai") done = chooseAi(choice.pick);
    else return null;
    return done.then(function (r) {
      if (!r.ok) return { say: r.says };
      if (!r.asking && heard.then === "next") return next().then(function () { return { say: says, ours: true }; });
      return { say: says, ours: true };
    });
  }
  function indexOf(id) { for (var i = 0; i < S.steps.length; i++) if (S.steps[i].id === id) return i; return 0; }
  // Anything else: BeeZilla itself, in a conversation of its own that is not the one open on Talk.
  function ask(step, words, spoken) {
    if (!S.ai.ready) return { say: "I can’t answer that yet: no AI is connected here. The buttons work without it, and so do the questions above." };
    var ready = S.session ? Promise.resolve(S.session) : api("POST", "/api/buzzy/sessions", { title: "Getting started", fresh: true }).then(function (res) {
      S.session = (res.body.session && res.body.session.id) || null;
      return S.session;
    });
    return ready.then(function (id) {
      if (!id) return { say: "BeeZilla can’t answer just now. The buttons still work." };
      var zone = "";
      try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { /* the server uses UTC */ }
      var turn = { sessionId: id, message: words, gettingStarted: step, privacy: S.mode || "advocate", timeZone: zone };
      if (spoken && ctx) return askAloud(step, turn);
      return api("POST", "/api/buzzy/chat", turn).then(function (res) {
        var reply = plainWords(res.body.reply);
        if (!reply) return { say: (typeof res.body.error === "string" && res.body.error) || "BeeZilla can’t answer just now. The buttons still work." };
        // They went on to the next step while it was thinking: the answer belongs to the one before.
        return stepId() === step ? { say: reply } : null;
      });
    });
  }

  /** The same turn in BeeZilla's voice: its words show as they come, and its sound plays (chat.nitro.ts, "Voice lane"). */
  function askAloud(step, turn) {
    var v = speaker(), line = null, raw = "", failed = "";
    function show(words) {
      if (!alive() || stepId() !== step || !words) return;
      if (!line) { line = { who: "bee", words: "" }; S.log.push(line); hint(""); }
      line.words = plainWords(words);
      drawLog();
    }
    turn.voice = true;
    return stream("/api/buzzy/chat", turn, v, function (name, data) {
      if (name === "text") { raw += data.t || ""; show(raw); }
      else if (name === "done") { if (data.reply) show(data.reply); else failed = data.error || ""; }
      else if (name === "error") failed = data.error || "";
    }).then(function (problem) {
      if (line || !alive() || stepId() !== step) return null;
      return { say: failed || problem || "BeeZilla can’t answer just now. The buttons still work." };
    });
  }

  // ── out loud ───────────────────────────────────────────────────────────
  // Sound arrives in pieces (24 kHz, 16 bit) and each is played right after the one before, as in Talk.
  // A browser only plays after a press, so the player is made in the press on Speak.
  var ctx = null, aloud = null;   // aloud: { heard, over, playing, at, nodes, abort } while there is something to hear
  function tune() {
    var Player = window.AudioContext || window.webkitAudioContext;
    try { if (!ctx && Player) ctx = new Player(); if (ctx && ctx.state === "suspended") ctx.resume(); } catch (e) { ctx = null; }
  }
  function speaker() { hush(); aloud = { heard: false, over: false, playing: 0, at: 0, nodes: [], abort: null }; return aloud; }
  function sound(v, b64) {
    if (v !== aloud || !ctx) return;
    var bin;
    try { bin = atob(b64); } catch (e) { return; }
    var n = Math.floor(bin.length / 2);
    if (!n) return;
    var buf = ctx.createBuffer(1, n, 24000), to = buf.getChannelData(0);
    for (var i = 0; i < n; i++) {
      var x = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      to[i] = (x > 32767 ? x - 65536 : x) / 32768;
    }
    var src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    v.at = Math.max(ctx.currentTime + 0.05, v.at);
    src.start(v.at);
    v.at += buf.duration;
    v.playing += 1;
    v.nodes.push(src);
    src.onended = function () { v.playing -= 1; quietNow(v); };
    if (!v.heard) { v.heard = true; micPaint(); }
  }
  function quietNow(v) { if (v === aloud && v.over && !v.playing) { aloud = null; micPaint(); } }
  /** Stop talking, at once. */
  function hush() {
    var v = aloud;
    aloud = null;
    if (!v) return;
    if (v.abort) v.abort.abort();
    v.nodes.forEach(function (n) { try { n.onended = null; n.stop(); } catch (e) { /* played already */ } });
    micPaint();
  }
  /** What the page just answered, read out. No sound comes back, or none can be played: the words are there. */
  function readOut(step, words) {
    if (!ctx) return;
    var v = speaker();
    if (window.AbortController) v.abort = new AbortController();
    stream("/api/buzzy/getting-started/read", { step: step, words: words }, v, function () { /* only its sound */ });
  }
  /** Send `body`; play the sound that comes back and hand every other event to `on`. Answers with what went wrong, or "". */
  function stream(path, body, v, on) {
    function over(problem) { v.over = true; quietNow(v); return problem || ""; }
    return fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: v.abort ? v.abort.signal : undefined }).then(function (r) {
      if (!r.ok || !r.body || !/event-stream/.test(r.headers.get("content-type") || "")) {
        return r.json().catch(function () { return {}; }).then(function (j) { return over((j && typeof j.error === "string" && j.error) || "no sound"); });
      }
      var reader = r.body.getReader(), dec = new TextDecoder(), buf = "";
      function frame(text) {
        var name = "message", data = [];
        text.split("\n").forEach(function (l) {
          if (l.indexOf("event:") === 0) name = l.slice(6).trim();
          else if (l.indexOf("data:") === 0) data.push(l.slice(5).trim());
        });
        var j = null;
        try { j = JSON.parse(data.join("\n")); } catch (e) { return; }
        if (name !== "audio") on(name, j || {});
        else if (j && typeof j.b64 === "string" && (!j.format || j.format === "pcm16")) sound(v, j.b64);
      }
      return (function pump() {
        return reader.read().then(function (x) {
          if (x.done) return over("");
          buf += dec.decode(x.value, { stream: true });
          for (var i = buf.indexOf("\n\n"); i !== -1; i = buf.indexOf("\n\n")) { frame(buf.slice(0, i)); buf = buf.slice(i + 2); }
          return pump();
        });
      })();
    }).catch(function () { return over("BeeZilla can’t answer just now. The buttons still work."); });
  }

  // ── the microphone ─────────────────────────────────────────────────────
  // One sentence at a time: press, speak, and it is sent when they stop. The browser's own listening where
  // it works; where it doesn't (Firefox, Brave) the words are recorded and written out by BeeZilla.
  var mic = null; // { stop() } while it listens
  var hearing = false;
  function micOn(on) { hearing = on; micPaint(); }
  // One button for both: Stop while it listens, and Stop while BeeZilla talks.
  function micPaint() {
    var talks = !!(aloud && aloud.heard), on = hearing || talks;
    Array.prototype.forEach.call(root.querySelectorAll(".gs-mic, .gs-mic-go"), function (b) {
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", micName());
      var w = b.querySelector("span");
      if (w) w.textContent = on ? "Stop" : "Speak";
    });
    if (talks && !hearing) hint(TALKS); else if (S.hint === TALKS) hint("");
  }
  var TALKS = "BeeZilla is talking. Press Stop for quiet.";
  function micName() { return hearing ? "Stop listening" : aloud && aloud.heard ? "Stop talking" : "Speak to BeeZilla"; }
  function stopMic() { var m = mic; mic = null; if (m) m.stop(true); hush(); micOn(false); }
  function toggleMic() {
    if (mic) { mic.stop(false); return; }
    if (aloud && aloud.heard) { hush(); return; }
    hush();
    tune();
    // Talk's own microphone, still on from before, would answer them as well.
    try { if (window.BeeZillaVoice && window.BeeZillaVoice.state().mic) window.BeeZillaVoice.stop(); } catch (e) { /* not there */ }
    micOn(true);
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    // The browser's own listening sends the sound to the browser's maker: never in Lockdown, nor while the
    // mode isn't known (as on Talk).
    var may = S.mode && S.mode !== "lockdown";
    if (SR && !navigator.brave && may) listen(SR); else record();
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
      if (words.trim()) { if (talk) talk.input.value = ""; hint(""); send(words, true); }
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
          .then(function (j) { hint(""); if (j && j.ok && j.text) send(j.text, true); else hint((j && j.error) || "I couldn’t hear that. Try again, or type."); })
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
    var held = el("p.gs-held", { role: "status", hidden: true });   // what was typed looks like a key (key-check.js)
    talk = {
      input: input, log: el("div.gs-log", { role: "log", "aria-live": "polite" }), hint: el("p.gs-hint", { role: "status" }, S.hint),
      qs: el("div.gs-qs", (step.asks || []).map(function (a) {
        // Its answer is ready, so no AI is needed for it.
        return el("button", { on: function () { if (!S.waiting) { say("you", a.q); say("bee", a.a); } } }, a.q);
      }))
    };
    var box = el("form.gs-box.bz-chain",
      el("button.gs-mic", { "aria-pressed": "false", on: toggleMic }, icon("mic", "gs-i-mic"), icon("stop", "gs-i-stop"), el("span", "Speak")),
      el("label.gs-field", input), el("button.gs-send", { type: "submit", "aria-label": "Send" }, icon("send")));
    input.addEventListener("input", function () { held.hidden = true; });
    box.addEventListener("submit", function (e) {
      e.preventDefault();
      if (S.waiting) return;
      var w = input.value, K = window.BeeZillaKeyCheck;
      function go() { input.value = ""; send(w); }
      if (!K || !K.hold(w, held, go)) go();
    });
    var can = { mode: "Ask me anything, or say “put me on Lockdown”.", share: "Ask me anything, or say “ten percent”.", ai: "Ask me anything, or say which one." }[step.id] || "Ask me anything, or say “next”.";
    return el("aside.gs-talk", { "aria-label": "Talk about this" }, el("h2", "Talk about this"), el("p.gs-talk-say", can), talk.log, talk.qs, box, held, talk.hint);
  }
  function endView() {
    var rows = [["Mode", S.mode ? MODE_NAME[S.mode] : "", S.mode], ["AI use", S.shareChosen ? S.share + "%" : "0%, until you choose"], S.honey ? ["Honey", S.honey + " Honey Drops to start with"] : null];
    return idea("02-joy", "Done", "You’re ready.", [
      el("ul.gs-sum", rows.filter(function (r) { return r && r[1]; }).map(function (r) { return el("li", el("span", r[0]), el("b", { "data-mode": r[2] || null }, r[1])); })),
      el("p.gs-small", "You can change all of this any time: press the gear, then Privacy and approvals.")
    ]);
  }
  function foot() {
    if (S.ended) return el("div.gs-foot", el("a.primary.gs-go", { href: "/buzzy/talk" }, "Talk to BeeZilla"));
    return el("div.gs-foot",
      S.at ? el("button.gs-side", { on: function () { goTo(S.at - 1); } }, "Back") : null,
      S.signedIn ? el("button.gs-side.gs-mic-go", { "aria-pressed": "false", on: function () {
        var t = root.querySelector(".gs-talk");
        if (t && !mic && !(aloud && aloud.heard)) t.scrollIntoView({ block: "end" });
        toggleMic();
      } }, icon("mic", "gs-i-mic"), icon("stop", "gs-i-stop")) : null,
      el((undecided() ? "button.gs-go.is-skip" : "button.primary.gs-go"), { on: function () { if (mustPick()) nudge(); else next(); } }, goWords()));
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
    if (talk) { talk.input.value = kept; drawLog(); micPaint(); }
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

  // The mode changed somewhere else (another tab, another device: privacy.js says so): this step shows it.
  window.addEventListener("bz:privacy", function follow(e) {
    if (!alive()) { window.removeEventListener("bz:privacy", follow); return; }
    var m = e.detail && e.detail.mode;
    if (!MODE_NAME[m] || m === S.mode || S.mode === null) return;
    S.mode = m; S.modeChosen = true; S.asking = false; S.nudged = false;
    if (S.signedIn && !S.ended) draw(false);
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
    S.noHoney = me.body.honeyOn !== true;   // named only where the server says they are on
    S.ai = me.body.ai || S.ai;
    S.at = indexOf(me.body.step);
    for (var i = 0; i < S.at; i++) S.seen[S.steps[i].id] = true;
    if (all[1].ok) { S.mode = mode.mode; S.modeChosen = !!mode.saved; S.openHere = mode.openAvailable !== false; S.openSays = mode.openSays || ""; S.where = mode.where && mode.where.says ? mode.where : null; S.confirm = mode.confirm || ""; }
    if (share.ok) readShare(share.body);
    if (needsMode()) S.at = Math.min(S.at, indexOf("mode"));
    draw(false);
    // Seen once is enough: it never opens by itself again, wherever they stop.
    if (me.body.first) api("PUT", "/api/buzzy/getting-started", { step: stepId() });
  });
})();
