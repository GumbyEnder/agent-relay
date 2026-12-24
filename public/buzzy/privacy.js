/**
 * The mode of this account: Lockdown, Advocate or Open. The words, the saving and
 * window.BeeZillaMode for every page, and the control on the Talk bar: one switch of three parts
 * that fold into each other (roadmap, phase 5; reference A6b7ky7 shows the globe +
 * open-lock control at the bar's top right, zMWSgG0 the green pill). Advocate, the recommended one,
 * stands between the other two (decided 2026-12-23), and the shape is bz-chain in shapes.css.
 * nav.js loads this on every page with the gear, whose small sign
 * says the mode. Talk loads it itself, early, because each chat turn carries the mode.
 * Privacy and approvals (privacy-page.js) and getting started have the same three: they save for
 * themselves and say so with "bz:privacy", and this file follows.
 *
 * What each mode does TODAY (the sentences below are word for word the server's
 * MODE_WORDS in src/lib/buzzy/openBoards.ts; scripts/test-privacy-words.mjs holds them equal).
 * The owner, 2026-11-28: "The tooltip for advocacy mode. Should be, BZilla looks for
 * opportunities. for collaboration between your account and others to your benefit. Lockdown:
 * Beezilla goes the extra mile to protect your data. no web lookups, and no music, picture or
 * 3D makers. The Inspiration wall is hidden. But your messages still reach the AI provider that
 * answers you; that is how the website works. Open: Your boards and work are shared with
 * everyone so they can build on your work and send you back positive changes."
 *   Advocate  — the default for every account (website and desktop app). Your own work stays
 *               private; BeeZilla looks through boards people share openly for work that
 *               could help you.
 *   Lockdown  — no web lookups, no music, picture or 3D makers, the Inspiration wall hidden,
 *               nothing to the Hive, nothing pushed up from the app. Messages still reach the AI
 *               that answers, and speech the AI that writes it down and reads out; with an own
 *               AI key that is their own provider's, or voice is off
 *               (docs/decisions/lockdown-reaches-only-the-ai-that-answers.md).
 *   Open      — your boards are shared with everyone signed in to BeeZilla. Choosing it ASKS
 *               FIRST (a confirm panel in this pop-up); the server also refuses Open without
 *               an explicit yes (HTTP 409 confirm_needed). Nothing changes until you say yes.
 *
 * Saved to the account (GET/PUT /api/buzzy/privacy — the server also applies the
 * account's Lockdown on every chat turn), mirrored in this browser
 * (localStorage "bz.privacy") so the page knows it before the network answers, and
 * sent with every chat turn as `privacy`. window.bzPrivacy() reads it; a
 * "bz:privacy" event announces changes. window.bzPrivacySure() says whether the account
 * itself has answered: until then the mode is this browser's memory, and another device may
 * have chosen Lockdown since. window.bzVoiceOff() is the sentence that says why there is no voice in
 * Lockdown with an own AI key, or "" (event "bz:voice-off" when it is learned).
 *
 * Lockdown that could not be saved is on in this browser only. The pop-up says so
 * (BeeZillaMode.unsaved(), event "bz:mode-unsaved"), and this file goes on trying, on the next pages
 * too ("bz.privacy.owed"), until the account has it or the person chooses something else.
 *
 * A browser can be shared, so both are kept with the account's id ("bz.privacy.for" and the value of
 * "bz.privacy.owed"): the next person's account never gets the last one's mode, and a Lockdown that
 * still waits is saved when its own account is back. (The id is `owner` in the server's answer.) Made while no account had answered, they go with
 * the next one that does; signing out forgets them (nav.js, signOut).
 */
(function () {
  "use strict";
  // One copy per document: nav.js loads this on every page, and Talk's own tag comes along with
  // its header. A second run would start a second reader and writer of the same setting, so it only
  // draws the control, which that header brings.
  if (window.BeeZillaMode) { window.BeeZillaMode.draw(); return; }

  var KEY = "bz.privacy";
  var MODES = {
    advocate: {
      label: "Advocate",
      desc: "BeeZilla looks for opportunities for collaboration between your account and others, to your benefit.",
    },
    lockdown: {
      label: "Lockdown",
      desc: "BeeZilla goes the extra mile to protect your data: no web lookups, and no music, picture or 3D makers. " +
        "The Inspiration wall is hidden, nothing goes to the Hive, and the app sends none of your work up to your cloud account. " +
        "But your messages still reach the AI provider that answers you, and any voice goes through BeeZilla's " +
        "speech AI; with your own AI key, yours, or it is off. " +
        "On the website, your work is already in your cloud account.",
    },
    open: {
      label: "Open",
      desc: "Your boards and work are shared with everyone, so they can build on your work and send you back positive changes.",
    },
  };
  var ORDER = ["lockdown", "advocate", "open"]; // the recommended one in the middle

  var fallback = "advocate"; // every account starts here; the server confirms it
  function read() {
    var v = null;
    try { v = localStorage.getItem(KEY); } catch (_) { /* private mode */ }
    return MODES[v] ? v : fallback;
  }
  function get(key) {
    try { return localStorage.getItem(key) || ""; } catch (_) { return ""; }
  }
  function put(key, v) {
    try { if (v) localStorage.setItem(key, v); else localStorage.removeItem(key); } catch (_) { /* best effort */ }
  }
  var account = ""; // the id of the account that answered this page, "" until one has
  var FOR = "bz.privacy.for"; // whose mode KEY holds, when known
  function write(v) {
    put(KEY, v);
    put(FOR, account);
  }
  // Lockdown chosen here that the account does not have yet: that account's id, or "1" when it isn't known.
  var OWED = "bz.privacy.owed";
  function owedHere() {
    var by = get(OWED);
    return !!by && (by === "1" || !account || by === account);
  }
  function owed() { return owedHere() && read() === "lockdown"; }
  function owe(yes) {
    if (yes) put(OWED, account || "1");
    else if (owedHere()) put(OWED, "");
  }
  // The account has answered: what waited without a name is this account's.
  function know(j) {
    if (typeof j.owner !== "string" || !j.owner) return;
    account = j.owner;
    if (get(OWED) === "1") put(OWED, account);
    if (chosen && get(KEY)) put(FOR, account);
  }
  window.bzPrivacy = read;
  var sure = false;
  window.bzPrivacySure = function () { return sure; };
  // With an own AI key saved, Lockdown can leave no voice they chose (voiceAccount.ts). The account
  // tells which sentence says so in any mode, so it counts the moment Lockdown is chosen here.
  var lockdownVoice = "";
  window.bzVoiceOff = function () { return read() === "lockdown" ? lockdownVoice : ""; };
  function hearVoice(j) {
    if (!j || !j.ok || j.lockdownVoice === undefined) return;
    lockdownVoice = String(j.lockdownVoice || "");
    if (window.bzVoiceOff()) tell("bz:voice-off", { says: lockdownVoice });
  }

  var confirmSaid = ""; // the server's own sentence once it has told us; else the page's copy
  var CONFIRM_FALLBACK = "Everyone signed in to BeeZilla will be able to see your boards and the pictures, music and 3D models on them, " +
    "build on them, and send you changes. Nothing of yours changes unless you accept it. Leave Open any time and sharing stops at once. " +
    "Open isn't meant for a business, client work or anything private.";
  // The desktop app has no one to share with: the server says so (openAvailable: false) and
  // refuses Open there; the question then says why instead of offering a Yes.
  var openSays = "";
  // The app on a computer and the website each keep a mode of their own (appMode.ts). When there are
  // two, the server says which one this is, and the app gives its own sentence for each mode.
  var where = null;
  function hearWhere(j) {
    if (!j || !j.where || typeof j.where.says !== "string") return;
    where = j.where;
    if (where.here === "app" && j.words) ORDER.forEach(function (m) { if (typeof j.words[m] === "string") MODES[m].desc = j.words[m]; });
    if (j.openAvailable === false && j.openSays) openSays = String(j.openSays);
    tell("bz:mode-where");
  }

  // Resolves { ok, status, confirmNeeded, confirm }. Nothing here throws.
  var saving = 0, sent = 0; // choices on their way to the account, and how many have gone
  function save(body) {
    saving++; sent++;
    return fetch("/api/buzzy/privacy", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (r) {
      if (r.ok) { sure = true; return { ok: true, status: r.status }; }
      return r.json().catch(function () { return {}; }).then(function (j) {
        return { ok: false, status: r.status, confirmNeeded: r.status === 409 && !!j && j.code === "confirm_needed", confirm: j && j.confirm,
          code: j && j.code, error: j && typeof j.error === "string" ? j.error : "" };
      });
    }).catch(function () { return { ok: false, status: 0 }; }).then(function (res) { saving--; return res; });
  }

  var telling = false; // this file is the one that says it
  function tell(name, detail) {
    telling = true;
    try { window.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (_) { /* old browsers */ }
    telling = false;
  }
  function apply(mode) {
    write(mode);
    tell("bz:privacy", { mode: mode });
  }

  // The account's own default, when nothing is chosen yet: shown, never written as a choice.
  function showDefault(mode) {
    fallback = mode;
    tell("bz:privacy", { mode: mode });
  }

  var accountHas = false; // the account holds a choice the person made
  var onAccount = null;   // the mode the account was last known to have
  var asked = 0;          // how many choices this page has sent: only the newest may speak
  var chosen = false;     // the person has chosen on this page, so a late first answer changes nothing

  // Lockdown that is not on the account yet: a try has failed, so the setting says so.
  var NOT_SAVED = "Lockdown is on in this browser only so far: it has not reached your account yet. BeeZilla keeps trying.";
  var notSaved = false;
  function sayUnsaved(yes) {
    if (yes === notSaved) return; // said once, not at every try
    notSaved = yes;
    tell("bz:mode-unsaved");
  }
  // Try again until the account has the Lockdown chosen here, or something else is chosen.
  var trying = false;
  function keepTrying(wait) {
    if (trying) return;
    trying = true;
    setTimeout(function () {
      trying = false;
      if (!owed()) { sayUnsaved(false); return; }
      var by = get(OWED);
      save(by === "1" ? { mode: "lockdown" } : { mode: "lockdown", owner: by }).then(function (res) {
        if (res.code === "other_account") { sayUnsaved(false); return; } // it waits for its own account
        if (res.ok) { accountHas = true; onAccount = "lockdown"; }
        if (!owed()) {
          // Advocate was chosen while this was on its way: the newer choice is the one that stands.
          if (res.ok && read() === "advocate") save({ mode: "advocate" }).then(function (r) { if (r.ok) onAccount = "advocate"; });
          sayUnsaved(false);
          return;
        }
        if (res.ok) { owe(false); sayUnsaved(false); return; }
        sayUnsaved(true);
        if (res.status !== 401) keepTrying(Math.min((wait || 5000) * 2, 60000)); // signed out: the next page tries
      });
    }, wait);
  }

  /**
   * Lockdown or Advocate, at once on this page (the next message already carries it), then on the
   * account. Resolves what save() does, plus one of:
   *   stale      a newer choice was made meanwhile; it reports for itself
   *   stillOpen  leaving Open did not reach the account, so the boards are still shared and this
   *              page says Open again rather than a mode that isn't true
   *   trying     Lockdown is on in this browser only so far, and is tried again until the account has it
   *   hereOnly   it is kept in this browser only
   */
  function pick(mode) {
    if (!MODES[mode] || mode === "open") return Promise.resolve({ ok: false, status: 409, confirmNeeded: mode === "open" });
    if (!onAccount) onAccount = read();
    var was = onAccount, mine = ++asked;
    chosen = true;
    notSaved = false;
    owe(mode === "lockdown");
    apply(mode);
    return save({ mode: mode }).then(function (res) {
      if (res.ok) { accountHas = true; onAccount = mode; }
      if (mine !== asked) res.stale = true;
      else if (res.ok) { owe(false); }
      else if (res.confirmNeeded) { /* nothing more to say */ }
      else if (was === "open") { owe(false); apply("open"); res.stillOpen = true; }
      else if (owed()) { res.trying = true; sayUnsaved(true); keepTrying(5000); }
      else res.hereOnly = true;
      return res;
    });
  }

  /**
   * The mode for any page's script. One setting per account, one writer on the page:
   *   BeeZillaMode.get()              "advocate" | "lockdown" | "open"
   *   BeeZillaMode.saved()            the account holds a choice the person made
   *   BeeZillaMode.info()             { confirm, openSays }: the question Open asks, and why it isn't here
   *   BeeZillaMode.where()            null, or { here: "app"|"website", says, link?: { label, url } }: which of two
   *                                   modes this is, and where the other is changed (event "bz:mode-where")
   *   BeeZillaMode.unsaved()          the sentence that says Lockdown is not on the account yet, or ""
   *                                   (event "bz:mode-unsaved" when that changes)
   *   BeeZillaMode.ready              resolves once the account has answered (or could not be reached)
   *   BeeZillaMode.choose(mode, yes)  saves it; resolves { ok, confirmNeeded, confirm, code, error }.
   *                                   Open is refused with confirmNeeded until `yes` is true, which only
   *                                   a button that says what Open shares may pass. The page's mode
   *                                   changes only once the account has it.
   *   BeeZillaMode.pick(mode)         Lockdown or Advocate from the setting itself: see pick() above.
   *   BeeZillaMode.draw()             the control on the Talk bar, once Talk's header is on the page
   *   BeeZillaMode.lookAgain()        asks the account again, for a choice made on another device
   *   BeeZillaMode.order, words(mode) the order they stand in, and { label, desc } for each.
   */
  var api = window.BeeZillaMode = {
    get: read,
    saved: function () { return accountHas; },
    info: function () { return { confirm: confirmSaid || CONFIRM_FALLBACK, openSays: openSays }; },
    where: function () { return where; },
    unsaved: function () { return notSaved && owed() ? NOT_SAVED : ""; },
    ready: null,
    order: ORDER,
    words: function (mode) { return MODES[mode] || null; },
    pick: pick,
    draw: draw,
    choose: function (mode, yes) {
      if (!MODES[mode]) return Promise.resolve({ ok: false, status: 400, error: "There is no such mode." });
      if (mode === "open" && yes !== true) {
        return Promise.resolve({ ok: false, status: 409, confirmNeeded: true, confirm: confirmSaid || CONFIRM_FALLBACK });
      }
      var mine = ++asked;
      return save(yes === true ? { mode: mode, confirm: yes } : { mode: mode }).then(function (res) {
        if (res.ok) { accountHas = true; onAccount = mode; chosen = true; if (mine === asked) { owe(false); notSaved = false; apply(mode); } }
        if (res.code === "not_available_here" && res.error) openSays = res.error;
        return res;
      });
    },
  };

  // The account is the source of truth. A choice made in this browser before it
  // was saved to the account is carried up once.
  function ask() {
    return fetch("/api/buzzy/privacy", { credentials: "same-origin" })
      .then(function (r) {
        if (r.status === 401) sure = true; // signed out: there is no account to be in Lockdown
        return r.ok ? r.json() : null;
      })
      .then(function (j) { hearVoice(j); hearWhere(j); return j && j.ok && MODES[j.mode] ? j : null; });
  }
  // The first ask failed. Ask a few times more, but only to be sure, and only ever towards
  // Lockdown: a late answer must not undo what the person chose here meanwhile.
  function askAgain(left) {
    if (sure || left <= 0) return;
    setTimeout(function () {
      ask().then(function (j) {
        if (!j) { askAgain(left - 1); return; }
        know(j);
        if (j.mode === "lockdown" && read() !== "lockdown") apply("lockdown");
        sure = true;
      }).catch(function () { askAgain(left - 1); });
    }, 5000);
  }
  api.ready = ask().then(function (j) {
      if (!j) { askAgain(5); if (owed()) keepTrying(5000); return; }
      know(j);
      accountHas = j.saved === true;
      if (j.confirm) confirmSaid = j.confirm;
      if (j.openAvailable === false && j.openSays) openSays = String(j.openSays);
      // Open without sharing cannot happen any more; if it does, this page treats it as Advocate.
      if (j.mode === "open" && j.sharing === false) j.mode = "advocate";
      if (chosen) { sure = true; return; } // the person chose while this was on its way: their choice stands
      onAccount = j.mode;
      var shown = read();
      if (account && get(FOR) && get(FOR) !== account) put(KEY, ""); // another account's
      if (account && get(OWED) === account) write("lockdown"); // someone else was here in between
      var local = get(KEY);
      if (j.mode === "lockdown") owe(false);
      if (owed()) { if (shown !== "lockdown") apply("lockdown"); keepTrying(0); } // chosen here and not saved yet: it stays, and goes up now
      else if (j.saved) { if (j.mode !== read() || j.mode !== shown) apply(j.mode); }
      else if (local === "open") { apply(j.mode); } // an Open kept only in this browser is not a yes
      else if (MODES[local]) { if (local !== j.mode) save({ mode: local }); }
      // A browser-only "open" is never carried up: Open needs a yes on its question.
      // Nothing chosen yet: show the default (Advocate), without saving it as a choice.
      else if (j.mode !== shown) showDefault(j.mode);
      put(FOR, get(KEY) ? account : "");
      sure = true;
    })
    .catch(function () { askAgain(5); if (owed()) keepTrying(5000); });

  // Chosen in another tab of this browser: this page says so at once, and sends nothing, because that
  // tab does. The sign must never say Advocate while the account is in Lockdown.
  window.addEventListener("storage", function (e) {
    if (e.key !== KEY || !MODES[e.newValue]) return;
    onAccount = e.newValue;
    tell("bz:privacy", { mode: e.newValue });
  });
  // Saved by a page that has the same three choices of its own (getting started, Privacy and approvals).
  window.addEventListener("bz:privacy", function (e) {
    var m = e.detail && e.detail.mode;
    if (telling || !MODES[m]) return;
    asked++; sent++;
    chosen = true; accountHas = true; onAccount = m;
    owe(false);
    write(m);
    sayUnsaved(false);
    paint();
  });
  // Chosen on another device: asked again when somebody comes back to this page, and when the open Hive
  // window hears another mode from the server (agents.js). What was chosen here stands: an answer that
  // was asked for while a choice was on its way may be older than that choice.
  var lookedAt = Date.now();
  function lookAgain() {
    if (!sure || saving || owed() || Date.now() - lookedAt < 3000) return;
    lookedAt = Date.now();
    var mine = sent;
    ask().then(function (j) {
      if (!j || !j.saved || mine !== sent || owed()) return;
      if (account && j.owner !== account) return; // somebody else signed in: the next page sorts that out
      onAccount = j.mode;
      if (j.mode !== read()) apply(j.mode);
    }).catch(function () { /* it stays as it was */ });
  }
  api.lookAgain = lookAgain;
  window.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") lookAgain(); });

  // A key saved or removed on this page (voice-stage.js) can change that sentence.
  window.addEventListener("bz:ai-key", function () { ask().catch(function () { /* the server still refuses */ }); });

  // ── The control on the Talk bar ──────────────────────────────────────────
  // Hard edges, the same drawings as icons/bz-icons.svg (owner, 2026-12-23: "if you have a shield, why not make
  // that shield a little bit hard edged").
  var ICONS = {
    globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5L20.2 7.25V16.75L12 21.5L3.8 16.75V7.25ZM4 12H20M12 2.5L8 8V16L12 21.5L16 16V8Z"/></svg>',
    unlock: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11H19V21H5ZM8 11V6L10.5 3H13.5L16 6V7.5"/></svg>',
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11H19V21H5ZM8 11V6L10.5 3H13.5L16 6V11"/></svg>',
    shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5L20 5.5V12.5L12 21.5L4 12.5V5.5ZM8.3 11L11 13.8L15.8 8.5"/></svg>',
  };
  function iconsFor(mode) {
    if (mode === "open") return ICONS.globe + ICONS.unlock;
    if (mode === "lockdown") return ICONS.lock;
    return ICONS.shield;
  }
  api.icon = function (mode) { return mode === "open" ? ICONS.globe : iconsFor(mode); };

  var paint = function () { /* no control on this page yet */ };
  function draw() {
    var btn = document.getElementById("privacyBtn");
    var pop = document.getElementById("privacyPop");
    if (!btn || !pop || btn.getAttribute("data-drawn")) return;
    btn.setAttribute("data-drawn", "1");
    var chip = document.getElementById("privacyChip");
    var desc = document.getElementById("privacyDesc");
    var radios = Array.prototype.slice.call(pop.querySelectorAll("[data-mode]"));
    var slider = pop.querySelector(".pp-slider");
    var confirmBox = document.getElementById("privacyConfirm");
    var confirmText = document.getElementById("privacyConfirmText");
    var confirmErr = document.getElementById("privacyConfirmErr");
    var yesBtn = document.getElementById("privacyYes");
    var noBtn = document.getElementById("privacyNo");
    var said = ""; // what went wrong with the last choice, until the next one

    paint = function () {
      var mode = read(), m = MODES[mode], unsaved = api.unsaved();
      btn.innerHTML = '<span class="pv-icons">' + iconsFor(mode) + "</span>" +
        '<span class="pv-label">' + m.label + "</span>";
      btn.setAttribute("aria-label", "Privacy: " + m.label + ". Press to change it");
      btn.title = "Privacy: " + m.label + ". Press to change it";
      btn.setAttribute("data-mode", mode);
      if (desc) desc.textContent = said || (unsaved ? unsaved + " " : "") + m.desc;
      if (slider) slider.setAttribute("data-mode", mode);
      radios.forEach(function (r) {
        var rm = r.getAttribute("data-mode"), on = rm === mode;
        r.setAttribute("aria-checked", on ? "true" : "false");
        r.tabIndex = on ? 0 : -1;
        // The tooltip: each choice says what it does.
        if (MODES[rm]) {
          r.title = MODES[rm].desc;
          r.setAttribute("aria-label", MODES[rm].label + ": " + MODES[rm].desc);
        }
      });
      if (chip) {
        chip.setAttribute("data-mode", mode);
        chip.innerHTML = '<span class="pv-icons">' + iconsFor(mode) + "</span>" + m.label + " &#9662;";
        chip.setAttribute("aria-label", "Privacy: " + m.label + ". Open the privacy control");
      }
    };
    function focusOn() { var on = pop.querySelector('[aria-checked="true"]'); if (on) on.focus(); }

    function showConfirm(told) {
      if (told) confirmSaid = told;
      if (!confirmBox) return;
      if (confirmText) confirmText.textContent = openSays || confirmSaid || CONFIRM_FALLBACK;
      if (confirmErr) { confirmErr.textContent = ""; confirmErr.classList.add("hidden"); }
      confirmBox.classList.remove("hidden");
      if (yesBtn) { yesBtn.classList.toggle("hidden", !!openSays); yesBtn.disabled = false; }
      if (noBtn) noBtn.textContent = openSays ? "OK" : "Not now";
      var first = openSays ? noBtn : yesBtn;
      if (first) first.focus();
    }
    function hideConfirm() { if (confirmBox) confirmBox.classList.add("hidden"); }
    function confirmShowing() { return !!confirmBox && !confirmBox.classList.contains("hidden"); }

    function set(mode) {
      said = "";
      // The mode shown may be only where everybody starts. Pressing it then makes it their choice.
      if (!MODES[mode] || (mode === read() && (accountHas || mode === "open"))) { hideConfirm(); paint(); return; }
      if (mode === "open") { showConfirm(); return; } // Open always asks first
      hideConfirm();
      pick(mode).then(function (res) {
        if (res.stale || res.ok || res.trying) { paint(); return; } // still trying: the sentence says so
        if (res.confirmNeeded) { showConfirm(res.confirm); return; }
        said = res.stillOpen
          ? "That did not save, so your boards are still shared. Please try again."
          : MODES[mode].desc + " (Saved in this browser only: your account couldn't be reached.)";
        paint();
      });
    }

    function yes() {
      if (yesBtn) yesBtn.disabled = true;
      api.choose("open", true).then(function (res) {
        if (yesBtn) yesBtn.disabled = false;
        if (res.ok) {
          hideConfirm();
          paint();
          focusOn();
          return;
        }
        if (res.code === "not_available_here" && res.error) { showConfirm(); return; }
        if (confirmErr) {
          confirmErr.textContent = "Sorry, that did not save, so nothing is shared and you are still on " + MODES[read()].label + ". Please try again.";
          confirmErr.classList.remove("hidden");
        }
      });
    }
    function notNow() {
      hideConfirm();
      paint();
      focusOn();
    }
    if (yesBtn) yesBtn.addEventListener("click", yes);
    if (noBtn) noBtn.addEventListener("click", notNow);

    function open() {
      pop.classList.remove("hidden");
      if (chip) chip.classList.add("hidden");
      btn.setAttribute("aria-expanded", "true");
      focusOn();
    }
    function close(toChip) {
      pop.classList.add("hidden");
      btn.setAttribute("aria-expanded", "false");
      hideConfirm();
      // Minimise keeps the mode in view as a small pill; close puts it away.
      if (chip) chip.classList.toggle("hidden", !toChip);
    }

    btn.addEventListener("click", function () {
      if (pop.classList.contains("hidden")) open(); else close(false);
    });
    if (chip) chip.addEventListener("click", open);
    var min = document.getElementById("privacyMin");
    var x = document.getElementById("privacyClose");
    if (min) min.addEventListener("click", function () { close(true); });
    if (x) x.addEventListener("click", function () { close(false); btn.focus(); });

    radios.forEach(function (r) {
      r.addEventListener("click", function () { set(r.getAttribute("data-mode")); });
      r.addEventListener("keydown", function (e) {
        var step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? 2 : 0;
        if (!step) return;
        e.preventDefault();
        set(ORDER[(ORDER.indexOf(read()) + step) % 3]);
        if (!confirmShowing()) focusOn(); // otherwise the question has it
      });
    });
    // Esc closes it wherever focus is: with no click-outside close, a press on the page
    // moves focus out of the pop-up, and Esc must still work from there.
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || pop.classList.contains("hidden")) return;
      e.preventDefault();
      if (confirmShowing()) { notNow(); return; } // Esc answers "Not now" first; a second Esc closes
      close(false);
      btn.focus();
    });
    // No click handler on the page around it: the privacy pop-up closes with its X, its
    // minimise button, Esc, or the button that opened it (decided 2026-11-21:
    // docs/decisions/nothing-closes-on-outside-click.md).

    window.addEventListener("bz:privacy", function () { said = ""; paint(); });
    window.addEventListener("bz:mode-unsaved", function () { paint(); });
    paint();
  }

  draw();
  tell("bz:mode-ready"); // for what waits for it (the sign by the gear, nav.js)
})();
