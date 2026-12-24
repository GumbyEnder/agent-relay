/**
 * The privacy control on the Talk bar: one switch of three parts that fold into each
 * other, Lockdown · Advocate · Open (owner's roadmap, phase 5; reference A6b7ky7 shows
 * the globe + open-lock control at the bar's top right, zMWSgG0 the green pill; the order
 * is the owner's of 2026-12-23: "we would put advocate as the recommended choice in the
 * middle", and so is the shape: bz-chain in shapes.css).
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
 * Lockdown that could not be saved is on in this browser only. The pop-up says so, and this file
 * goes on trying, on the next pages too ("bz.privacy.owed"), until the account has it or the
 * person chooses something else.
 */
(function () {
  "use strict";

  var KEY = "bz.privacy";
  var MODES = {
    advocate: {
      label: "Advocate",
      long: "Advocate",
      desc: "BeeZilla looks for opportunities for collaboration between your account and others, to your benefit.",
    },
    lockdown: {
      label: "Lockdown",
      long: "Lockdown",
      desc: "BeeZilla goes the extra mile to protect your data: no web lookups, and no music, picture or 3D makers. " +
        "The Inspiration wall is hidden, nothing goes to the Hive, and the app sends none of your work up to your cloud account. " +
        "But your messages still reach the AI provider that answers you, and any voice goes through BeeZilla's " +
        "speech AI; with your own AI key, yours, or it is off. " +
        "On the website, your work is already in your cloud account.",
    },
    open: {
      label: "Open",
      long: "Open",
      desc: "Your boards and work are shared with everyone, so they can build on your work and send you back positive changes.",
    },
  };
  var ORDER = ["lockdown", "advocate", "open"]; // as they stand on the switch, for the arrow keys

  var fallback = "advocate"; // every account starts here; the server confirms it
  function read() {
    var v = null;
    try { v = localStorage.getItem(KEY); } catch (_) { /* private mode */ }
    return MODES[v] ? v : fallback;
  }
  function write(v) {
    try { localStorage.setItem(KEY, v); } catch (_) { /* best effort */ }
  }
  // Lockdown chosen here that the account does not have yet.
  var OWED = "bz.privacy.owed";
  function owed() {
    try { return localStorage.getItem(OWED) === "1" && read() === "lockdown"; } catch (_) { return false; }
  }
  function owe(yes) {
    try { if (yes) localStorage.setItem(OWED, "1"); else localStorage.removeItem(OWED); } catch (_) { /* best effort */ }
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
    if (!window.bzVoiceOff()) return;
    try { window.dispatchEvent(new CustomEvent("bz:voice-off", { detail: { says: lockdownVoice } })); } catch (_) { /* old browsers */ }
  }

  var ICONS = {
    globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>',
    unlock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 7.6-1.7"/></svg>',
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/></svg>',
  };
  function iconsFor(mode) {
    if (mode === "open") return ICONS.globe + ICONS.unlock;
    if (mode === "lockdown") return ICONS.lock;
    return ICONS.shield;
  }

  var btn = document.getElementById("privacyBtn");
  var pop = document.getElementById("privacyPop");
  var chip = document.getElementById("privacyChip");
  if (!btn || !pop) return;
  var desc = document.getElementById("privacyDesc");
  var radios = Array.prototype.slice.call(pop.querySelectorAll("[data-mode]"));
  var slider = pop.querySelector(".pp-slider");
  var confirmBox = document.getElementById("privacyConfirm");
  var confirmText = document.getElementById("privacyConfirmText");
  var confirmErr = document.getElementById("privacyConfirmErr");
  var yesBtn = document.getElementById("privacyYes");
  var noBtn = document.getElementById("privacyNo");
  var confirmSaid = ""; // the server's own sentence once it has told us; else the page's copy
  var CONFIRM_FALLBACK = "Everyone signed in to BeeZilla will be able to see your boards and the pictures, music and 3D models on them, " +
    "build on them, and send you changes. Nothing of yours changes unless you accept it. Leave Open any time and sharing stops at once.";
  // The desktop app has no one to share with: the server says so (openAvailable: false) and
  // refuses Open there; the question then says why instead of offering a Yes.
  var openSays = "";

  var NOT_SAVED = "Lockdown is on in this browser only so far: it has not reached your account yet. BeeZilla keeps trying. ";
  var notSaved = false; // a try has failed, so the pop-up says so
  function paint() {
    var mode = read();
    var m = MODES[mode];
    btn.innerHTML = '<span class="pv-icons">' + iconsFor(mode) + "</span>" +
      '<span class="pv-label">' + m.label + "</span>";
    btn.setAttribute("aria-label", "Privacy: " + m.long + " — change");
    btn.title = "Privacy: " + m.long + " — tap to change";
    btn.setAttribute("data-mode", mode);
    if (desc) desc.textContent = (notSaved && owed() ? NOT_SAVED : "") + m.desc;
    if (slider) slider.setAttribute("data-mode", mode);
    radios.forEach(function (r) {
      var on = r.getAttribute("data-mode") === mode;
      var rm = r.getAttribute("data-mode");
      r.setAttribute("aria-checked", on ? "true" : "false");
      r.tabIndex = on ? 0 : -1;
      // The hover tooltip the owner asked for: each choice says what it does.
      if (MODES[rm]) {
        r.title = MODES[rm].desc;
        r.setAttribute("aria-label", MODES[rm].label + ": " + MODES[rm].desc);
      }
    });
    if (chip) {
      chip.setAttribute("data-mode", mode);
      chip.innerHTML = '<span class="pv-icons">' + iconsFor(mode) + "</span>" + m.long + " &#9662;";
      chip.setAttribute("aria-label", "Privacy: " + m.long + " — open the privacy control");
    }
  }

  // Resolves { ok, status, confirmNeeded, confirm }. Nothing here throws.
  function save(body) {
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
    }).catch(function () { return { ok: false, status: 0 }; });
  }

  // Try again until the account has the Lockdown chosen here, or something else is chosen.
  var trying = false;
  function keepTrying(wait) {
    if (trying) return;
    trying = true;
    setTimeout(function () {
      trying = false;
      if (!owed()) { paint(); return; }
      save({ mode: "lockdown" }).then(function (res) {
        if (!owed()) {
          // Advocate was chosen while this was on its way: the newer choice is the one that stands.
          if (res.ok && read() === "advocate") save({ mode: "advocate" });
          paint();
          return;
        }
        if (res.ok) owe(false);
        else {
          notSaved = true;
          if (res.status !== 401) keepTrying(Math.min((wait || 5000) * 2, 60000)); // signed out: the next page tries
        }
        paint();
      });
    }, wait);
  }

  function apply(mode) {
    write(mode);
    paint();
    try { window.dispatchEvent(new CustomEvent("bz:privacy", { detail: { mode: mode } })); } catch (_) { /* best effort */ }
  }

  function paintDefault(mode) {
    if (!MODES[mode]) return;
    fallback = mode;
    paint();
    try { window.dispatchEvent(new CustomEvent("bz:privacy", { detail: { mode: mode } })); } catch (_) { /* old browsers */ }
  }

  function showConfirm(said) {
    if (said) confirmSaid = said;
    if (!confirmBox) return;
    if (confirmText) confirmText.textContent = openSays || confirmSaid || CONFIRM_FALLBACK;
    if (confirmErr) { confirmErr.textContent = ""; confirmErr.classList.add("hidden"); }
    confirmBox.classList.remove("hidden");
    if (yesBtn) { yesBtn.classList.toggle("hidden", !!openSays); yesBtn.disabled = false; }
    if (noBtn) noBtn.textContent = openSays ? "OK" : "Not now";
    var first = openSays ? noBtn : yesBtn;
    if (first) first.focus();
  }
  function hideConfirm() {
    if (confirmBox) confirmBox.classList.add("hidden");
  }
  function confirmShowing() { return !!confirmBox && !confirmBox.classList.contains("hidden"); }

  function set(mode) {
    if (!MODES[mode] || mode === read()) { paint(); return; }
    if (mode === "open") { showConfirm(); return; } // Open always asks first
    hideConfirm();
    var was = read();
    notSaved = false;
    owe(mode === "lockdown");
    apply(mode);
    save({ mode: mode }).then(function (res) {
      if (res.confirmNeeded) { showConfirm(res.confirm); return; }
      if (res.ok) { if (mode === "lockdown") owe(false); return; }
      if (was === "open") {
        // Leaving Open did not reach the account, so the boards are still shared: say so
        // plainly and show Open again rather than a mode that isn't true.
        owe(false);
        apply("open");
        if (desc) desc.textContent = "That did not save, so your boards are still shared. Please try again.";
        return;
      }
      if (owed()) { notSaved = true; paint(); keepTrying(5000); return; }
      if (desc) desc.textContent = MODES[mode].desc + " (Saved in this browser only — couldn't reach your account.)";
    });
  }

  function yes() {
    if (yesBtn) yesBtn.disabled = true;
    save({ mode: "open", confirm: true }).then(function (res) {
      if (yesBtn) yesBtn.disabled = false;
      if (res.ok) {
        hideConfirm();
        owe(false);
        apply("open");
        var on = pop.querySelector('[aria-checked="true"]');
        if (on) on.focus();
        return;
      }
      if (res.code === "not_available_here" && res.error) { openSays = res.error; showConfirm(); return; }
      if (confirmErr) {
        confirmErr.textContent = "Sorry, that did not save, so nothing is shared and you are still on " + MODES[read()].label + ". Please try again.";
        confirmErr.classList.remove("hidden");
      }
    });
  }
  function notNow() {
    hideConfirm();
    paint();
    var on = pop.querySelector('[aria-checked="true"]');
    if (on) on.focus();
  }
  if (yesBtn) yesBtn.addEventListener("click", yes);
  if (noBtn) noBtn.addEventListener("click", notNow);

  // The account is the source of truth. A choice made in this browser before it
  // was saved to the account is carried up once.
  function ask() {
    return fetch("/api/buzzy/privacy", { credentials: "same-origin" })
      .then(function (r) {
        if (r.status === 401) sure = true; // signed out: there is no account to be in Lockdown
        return r.ok ? r.json() : null;
      })
      .then(function (j) { hearVoice(j); return j && j.ok && MODES[j.mode] ? j : null; });
  }
  // The first ask failed. Ask a few times more, but only to be sure, and only ever towards
  // Lockdown: a late answer must not undo what the person chose here meanwhile.
  function askAgain(left) {
    if (sure || left <= 0) return;
    setTimeout(function () {
      ask().then(function (j) {
        if (!j) { askAgain(left - 1); return; }
        if (j.mode === "lockdown" && read() !== "lockdown") apply("lockdown");
        sure = true;
      }).catch(function () { askAgain(left - 1); });
    }, 5000);
  }
  ask().then(function (j) {
      if (!j) { askAgain(5); if (owed()) keepTrying(5000); return; }
      if (j.confirm) confirmSaid = j.confirm;
      if (j.openAvailable === false && j.openSays) openSays = String(j.openSays);
      // Open without sharing cannot happen any more; if it does, this page treats it as Advocate.
      if (j.mode === "open" && j.sharing === false) j.mode = "advocate";
      var local = null;
      try { local = localStorage.getItem(KEY); } catch (_) { /* best effort */ }
      if (j.mode === "lockdown") owe(false);
      if (owed()) keepTrying(0); // chosen here and not saved yet: it stays, and goes up now
      else if (j.saved) { if (j.mode !== read()) apply(j.mode); }
      else if (local === "open") { apply(j.mode); } // an Open kept only in this browser is not a yes
      else if (MODES[local]) { if (local !== j.mode) save({ mode: local }); }
      // A browser-only "open" is never carried up: Open needs a yes on the confirm panel.
      // Nothing chosen yet: show the default (Advocate), without saving it as a choice.
      else if (j.mode !== read()) paintDefault(j.mode);
      sure = true;
    })
    .catch(function () { askAgain(5); if (owed()) keepTrying(5000); });

  // A key saved or removed on this page (voice-stage.js) can change that sentence.
  window.addEventListener("bz:ai-key", function () { ask().catch(function () { /* the server still refuses */ }); });

  function open() {
    pop.classList.remove("hidden");
    if (chip) chip.classList.add("hidden");
    btn.setAttribute("aria-expanded", "true");
    var on = pop.querySelector('[aria-checked="true"]');
    if (on) on.focus();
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
      var at = ORDER.indexOf(read());
      if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); set(ORDER[(at + 1) % 3]); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); set(ORDER[(at + 2) % 3]); }
      else return;
      if (confirmShowing()) return; // the question has focus now
      var on = pop.querySelector('[aria-checked="true"]');
      if (on) on.focus();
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
  // Changed somewhere else on the site (getting started and Privacy and approvals have the same
  // three): this button and its switch show it too. apply() announces the same event, after it has painted.
  window.addEventListener("bz:privacy", function (e) {
    var m = e.detail && e.detail.mode;
    if (MODES[m] && btn.getAttribute("data-mode") !== m) { write(m); paint(); }
  });
  // No click handler on the page around it: the privacy pop-up closes with its X, its
  // minimise button, Esc, or the button that opened it (owner, 2026-11-21: "no
  // click-outside-to-close. Escape key or an X closes anything that opens up").

  paint();
})();
