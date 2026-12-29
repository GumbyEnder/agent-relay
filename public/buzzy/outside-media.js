/**
 * Pictures and other media that live on other websites, and Lockdown.
 *
 * An <img src> on another website is a visit to that website: it learns the address of this
 * computer, when the board was opened, and which picture. In Lockdown BeeZilla makes no such
 * visit. Everything on a screen that would load media by itself asks here first:
 *
 *   load(node, url)   sets node.src and answers true, or leaves the node alone and answers false
 *   held(url, what)   what to show instead: the website's name, and why
 *   fill(root)        the same for markup: every [data-bz-src] gets its picture, or the words
 *   release(root)     stops what is loading or playing from other websites under root
 *   onChange(fn)      calls fn when the answer changes (Lockdown on or off, or the account
 *                     answered); gives back a function that ends it
 *
 * What is this site's own (an address here, data:, blob:) always loads. Anything else loads only
 * once the account has answered that it is not in Lockdown (privacy.js bzPrivacySure): until then it
 * waits. The address itself is never touched: it stays saved, and leaving Lockdown shows it again.
 * scripts/test-sweep-lockdown-outside-media.mjs holds the board and Code Monkey to this.
 */
(function () {
  "use strict";
  if (window.BeeZillaMedia) return;

  function parse(url) {
    try { return new URL(String(url || "").trim(), location.href); } catch (_) { return null; }
  }
  function own(url) {
    var u = parse(url);
    return !!u && (u.protocol === "data:" || u.protocol === "blob:" || u.origin === location.origin);
  }
  /** "lockdown", "known" (the account answered, and it is another mode) or "unknown". */
  function state() {
    if (!window.bzPrivacy) return "unknown";
    if (window.bzPrivacy() === "lockdown") return "lockdown";
    return window.bzPrivacySure && window.bzPrivacySure() ? "known" : "unknown";
  }
  function mayLoad(url) { return own(url) || state() === "known"; }
  function load(node, url) {
    if (!mayLoad(url)) return false;
    node.src = url;
    return true;
  }

  function site(url) {
    var u = parse(url);
    return (u && u.hostname) || "another website";
  }
  function words(url, what) {
    what = what || "picture";
    return state() === "lockdown"
      ? "Lockdown is on, so this " + what + " isn't loaded from " + site(url)
      : "This " + what + " is on " + site(url) + ". It waits until your privacy mode is known";
  }
  /** `small`, where only the name fits (a thumbnail): the sentence is its label and tooltip. */
  function held(url, what, small) {
    if (state() === "unknown") watch();
    var n = document.createElement("span");
    n.className = "bz-held" + (small ? " bz-held-s" : "");
    var name = document.createElement("b");
    name.textContent = site(url);
    n.appendChild(name);
    if (small) {
      n.setAttribute("role", "img");
      n.setAttribute("aria-label", words(url, what));
      n.title = words(url, what);
    } else {
      var why = document.createElement("span");
      why.textContent = words(url, what) + ".";
      n.appendChild(why);
    }
    return n;
  }
  function each(root, sel, fn) { Array.prototype.forEach.call(root.querySelectorAll(sel), fn); }
  function fill(root) {
    each(root, "[data-bz-src]", function (n) {
      var url = n.getAttribute("data-bz-src"), img = document.createElement("img");
      img.alt = n.getAttribute("data-bz-alt") || "";
      img.loading = "lazy";
      var shown = load(img, url) ? img : held(url);
      n.textContent = "";
      n.appendChild(shown);
    });
  }
  function release(root) {
    each(root, "img, video, audio", function (n) {
      if (!n.getAttribute("src") || own(n.getAttribute("src"))) return;
      if (n.pause) n.pause();
      n.removeAttribute("src");
      if (n.load) n.load();              // a player drops what it had fetched, and stops asking for more
    });
  }

  // ── When the answer changes ────────────────────────────────────────────────
  var fns = [], last = state(), timer = 0;
  function check() {
    var now = state();
    if (now === last) return;
    last = now;
    fns.slice().forEach(function (fn) { try { fn(); } catch (_) { /* one screen's trouble is not another's */ } });
  }
  // The account's first answer has no event of its own when it changes nothing (privacy.js), so while
  // something waits for it, look once a second.
  function watch() {
    if (timer) return;
    timer = setTimeout(function () { timer = 0; check(); if (state() === "unknown") watch(); }, 1000);
  }
  function onChange(fn) {
    fns.push(fn);
    return function () { fns = fns.filter(function (x) { return x !== fn; }); };
  }
  window.addEventListener("bz:privacy", check);
  window.addEventListener("storage", check);     // chosen in another tab of this browser

  window.BeeZillaMedia = { own: own, site: site, mayLoad: mayLoad, load: load, words: words, held: held, fill: fill, release: release, onChange: onChange };
})();
