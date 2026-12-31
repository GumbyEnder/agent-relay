/* places.js — the row of places is one row, and what doesn't fit waits under More.
 *
 * Decided 2026-12-23: the row had become too full, so it ends in a menu that holds what there is no room for.
 *
 *   - The row (#bzPlaces, talk.html) shows the tabs people use most, then Hive, then More with a down
 *     arrow. Recipes, Sketch, Music studio and the rest are always under More.
 *   - It is one line at every width. The row is measured, never guessed: tabs that don't fit go under
 *     More one by one, from the right, and come back when there is room. Inspiration, where everybody
 *     starts, goes last: before it the words get a little smaller, and then Hive goes.
 *   - The page you are on is always there to see: when it lives under More, the button carries its
 *     name and is lit.
 *   - The menu closes on a choice, its X, or Esc. A press beside it does nothing (decided 2026-11-21).
 *
 * nav.js builds the links (LINKS) and browse.js and nav.js light the open place; this file only
 * decides what is in sight. It runs once and lives as long as the header does, on every page. The menu is
 * a child of <body> (.bz-talk-own), because the header is a layer of its own that would cut it off.
 */
(function () {
  "use strict";
  var row = document.getElementById("bzPlaces");
  var tabs = row && row.querySelector(".bz-tabs");
  var nav = row && row.querySelector(".bz-places");
  if (!row || !tabs || !nav || row.getAttribute("data-one-row")) return;
  row.setAttribute("data-one-row", "1");

  var IN_ROW = "hive";   // the one page that sits beside the tabs; the others are under More
  var ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg>';
  var FOCUSABLE = "a, button";
  var menu = null;

  var more = document.createElement("button");
  more.type = "button";
  more.className = "bz-places-more";
  more.setAttribute("aria-haspopup", "true");
  more.setAttribute("aria-expanded", "false");
  var word = document.createElement("span");
  word.textContent = "More";
  more.appendChild(word);
  var arrow = document.createElement("span");
  arrow.className = "bz-places-arrow";
  arrow.innerHTML = ARROW;
  more.appendChild(arrow);
  nav.appendChild(more);

  function list(node, what) { return Array.prototype.slice.call(node.querySelectorAll(what)); }
  function placesIn() { return list(tabs, "[data-tab]").concat(list(nav, "a[data-place]")); }
  function isHere(n) { return n.classList.contains("on") || n.classList.contains("here"); }
  function put(n, away) { if (n.hidden !== away) n.hidden = away; }
  function labelMore() {
    var here = placesIn().filter(function (n) { return n.hidden && isHere(n); })[0];
    var name = here ? here.textContent.trim() : "More";
    if (word.textContent !== name) word.textContent = name;
    more.classList.toggle("on", !!here);
    more.setAttribute("aria-label", here ? name + ", you are here. More places" : "More places");
  }
  function over() {
    var box = row.getBoundingClientRect();
    var room = box.right - (parseFloat(getComputedStyle(row).paddingRight) || 0);
    return more.getBoundingClientRect().right - room;
  }
  function fits() { return over() <= 0.5; }

  function layout() {
    if (!row.isConnected || !row.getClientRects().length) return;   // put away while you search or type
    if (nav.lastElementChild !== more) nav.appendChild(more);       // nav.js puts its links after it
    var all = list(tabs, "[data-tab]");
    var hive = null;
    list(nav, "a[data-place]").forEach(function (a) {
      var here = a.getAttribute("data-place") === IN_ROW;
      if (here) hive = a;
      put(a, !here);
    });
    // Recipes waits under More too, so More stands where Recipes did (owner, 24 December 2026: "Where recipes
    // is now, there should be the more button, so we don't have 2 lanes of buttons").
    all.forEach(function (b) { put(b, b.getAttribute("data-tab") === "recipes"); });
    row.removeAttribute("data-tight");
    word.style.maxWidth = "";
    labelMore();
    for (var i = all.length - 1; i > 0 && !fits(); i--) { put(all[i], true); labelMore(); }
    if (!fits()) row.setAttribute("data-tight", "1");
    (hive && isHere(hive) ? [all[0], hive] : [hive, all[0]]).forEach(function (n) {
      if (n && !fits()) { put(n, true); labelMore(); }
    });
    // A long name alone on a very narrow phone: its end is cut, and the button's label says it whole.
    if (!fits()) word.style.maxWidth = Math.max(40, Math.floor(word.getBoundingClientRect().width - over())) + "px";
    row.setAttribute("data-fit", "1");
    // The row takes the Tab key once: on the open tab, or on the first one in sight.
    var seen = all.filter(function (b) { return !b.hidden; });
    if (seen.length && !seen.some(function (b) { return b.tabIndex === 0; })) seen[0].tabIndex = 0;
    if (menu) fill();
  }
  var waiting = false;
  function soon() {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(function () { waiting = false; layout(); });
  }

  // ── The menu ────────────────────────────────────────────────────────
  function fill() {
    var holder = menu.querySelector(".bz-more-list");
    var at = Array.prototype.indexOf.call(holder.children, document.activeElement);
    while (holder.firstChild) holder.removeChild(holder.firstChild);
    placesIn().filter(function (n) { return n.hidden; }).forEach(function (n) {
      var item;
      if (n.tagName === "A") {
        item = document.createElement("a");
        item.href = n.getAttribute("href");
      } else {
        item = document.createElement("button");
        item.type = "button";
      }
      item.textContent = n.textContent.trim();
      if (isHere(n)) { item.className = "on"; item.setAttribute("aria-current", "page"); }
      item.addEventListener("click", function () {
        close(true);
        if (n.tagName !== "A") n.click();   // a tab: Talk opens it, from whichever page this is
      });
      holder.appendChild(item);
    });
    if (at >= 0 && holder.children[at]) holder.children[at].focus();
  }
  function stand() {
    if (!menu) return;
    var b = more.getBoundingClientRect();
    var gap = 8;
    var wide = menu.offsetWidth;
    menu.style.left = Math.round(Math.max(gap, Math.min(b.right - wide, window.innerWidth - wide - gap))) + "px";
    // Under the button, unless there is clearly more room above it.
    var below = window.innerHeight - b.bottom - gap * 2;
    var above = b.top - gap * 2;
    var up = below < 260 && above > below;
    menu.style.maxHeight = Math.max(180, Math.round(up ? above : below)) + "px";
    menu.style.top = Math.round(Math.max(gap, up ? b.top - gap - menu.offsetHeight : b.bottom + gap)) + "px";
  }
  function open() {
    if (menu) return;
    menu = document.createElement("div");
    menu.className = "bz-more-menu-own bz-talk-own";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "More places");
    var head = document.createElement("div");
    head.className = "bz-more-head";
    var name = document.createElement("strong");
    name.textContent = "More";
    var x = document.createElement("button");
    x.type = "button";
    x.className = "bz-more-x";
    x.setAttribute("aria-label", "Close");
    x.textContent = "✕";
    x.addEventListener("click", function () { close(true); });
    head.appendChild(name);
    head.appendChild(x);
    var holder = document.createElement("div");
    holder.className = "bz-more-list";
    menu.appendChild(head);
    menu.appendChild(holder);
    document.body.appendChild(menu);
    more.setAttribute("aria-expanded", "true");
    fill();
    stand();
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", stand);
    window.addEventListener("scroll", stand, { passive: true });
    var first = holder.querySelector('[aria-current="page"]') || holder.firstChild;
    if (first) first.focus();
  }
  function close(back) {
    if (!menu) return;
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", stand);
    window.removeEventListener("scroll", stand);
    if (menu.parentNode) menu.parentNode.removeChild(menu);
    menu = null;
    more.setAttribute("aria-expanded", "false");
    if (back) more.focus();
  }
  function onKey(e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (!menu.contains(document.activeElement)) return;
    var step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    var items = list(menu.querySelector(".bz-more-list"), FOCUSABLE);
    if (!items.length) return;
    e.preventDefault();
    var at = items.indexOf(document.activeElement);
    items[(at + step + items.length) % items.length].focus();
  }
  more.addEventListener("click", function () { if (menu) close(true); else open(); });
  window.addEventListener("bz:page", function () { close(false); soon(); });

  // ── When to look again ──────────────────────────────────────────────
  // Its width, its words (nav.js builds the links again), and which place is lit.
  if (window.ResizeObserver) new ResizeObserver(soon).observe(row);
  else window.addEventListener("resize", soon);
  if (window.MutationObserver) {
    var watch = new MutationObserver(function (changes) {
      if (changes.some(function (c) { return !more.contains(c.target); })) soon();
    });
    [tabs, nav].forEach(function (n) { watch.observe(n, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] }); });
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(soon);
  window.addEventListener("load", soon);
  layout();
})();
