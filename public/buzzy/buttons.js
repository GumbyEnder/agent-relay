/* Gives every button its icon. buttons.css draws the button; this only says which icon stands in front of its
 * words, and marks a button that has no words (a small hexagon). Owner, 23 December 2026: "having a little emoji
 * on the side is just going to be standard across the board."
 *
 * A page can name the icon: <button data-bz-icon="save">. Otherwise it comes from the button's own words, so a
 * new button has one without anyone thinking about it. A button that draws its own picture keeps it.
 * The icons are icons/bz-icons.svg; scripts/test-buttons.mjs checks that every word finds one that exists.
 */
(function () {
  "use strict";
  if (window.BeeZillaButtons) return;

  var WHICH = 'button, a[class*="btn"], a[class*="button"], a[class*="chip"], a.primary, a.secondary, a.ob-go, a.wb-open, [data-bz-shaped-button], .bz-places > a';

  // A button whose whole face is one of these signs is an icon drawn with a letter: it gets the real one.
  var SIGNS = {
    "×": "close", "✕": "close", "✖": "close", "✗": "close", "x": "close", "X": "close",
    "+": "plus", "＋": "plus", "−": "minus", "–": "minimise", "-": "minus", "—": "minimise",
    "←": "back", "→": "next", "‹": "left", "›": "right", "↑": "up", "↓": "down", "▲": "up", "▼": "down", "▴": "up", "▾": "down",
    "✎": "pencil", "✏": "pencil", "✏️": "pencil", "🗑": "bin", "🗑️": "bin", "⋯": "dots", "…": "dots", "•••": "dots",
    "↺": "undo", "⟲": "turnl", "↻": "redo", "⟳": "turnr", "?": "help", "i": "info", "⌂": "home", "★": "star", "☆": "star",
    "▶": "play", "⏸": "pause", "■": "stop", "⏹": "stop", "✓": "check", "✔": "check", "🎤": "mic", "⤢": "expand", "⛶": "expand", "↗": "open", "⚙": "gear", "⚙️": "gear"
  };

  // From the words, first match wins. Written as what people press, not as what a page is called.
  var WORDS = [
    [/^(talk to|speak|dictate|interrupt|allow microphone|record\b)/, "mic"],
    [/^(stop saving|not now|not yet|cancel|close|don.t approve|decline|dismiss|no\b(?! website)|never mind|clear search|i need to stay)/, "close"],
    [/^(stop|end voice|turn (link )?off|turn sharing off)/, "stop"],
    [/^(fold|show less|show fewer|hide)/, "shrink"],
    [/^exit full/, "shrink"], [/^full screen/, "expand"],
    [/^skip/, "skip"],
    // BeeZilla asks, and what it may do by itself
    [/^(always yes|just this once|got it|on$)/, "check"], [/^(never|off$)/, "close"], [/^(talk about|i can help)/, "chat"], [/^later/, "clock"],
    [/^(find it|look now|look around|search)/, "search"], [/^offer it/, "horn"], [/^check now/, "shield"], [/^why/, "help"], [/^speak/, "mic"],
    [/^(save to library|library|back to the library)/, "books"],
    [/^(save|keep it|keep this|test and save)/, "save"],
    [/^(download|export|csv|pdf|word|keep a copy|bring down|take the cloud)/, "download"],
    [/^(upload|import|choose (a )?file|attach|push|open image|read it$|put it here)/, "upload"],
    [/^(delete|remove (?!background)|yes, remove|forget (?!g?password)|forget$|drop$|clear|discard|unlink|log ?out of|erase(?!r))/, "bin"],
    [/^(copy|duplicate)/, "copy"], [/^paste/, "copy"], [/^cut\b/, "cut"], [/^crop/, "crop"],
    [/^(share|yes, share|list(ing)?\b(?! view)|publish|seal and publish|create public link|sell)/, "share"],
    [/^(send|resend|submit|tell|ask|post|confirm send)/, "send"],
    [/^(forgot|email|use a different email)/, "mail"],
    [/^(set|change|save) (a |your )?password/, "lock"],
    [/^(new folder|make folder)/, "folder-plus"],
    [/^(show in folder|show the beezilla folder|open (logs )?folder|move to|move here|let beezilla file|files?$)/, "folder"],
    [/^(new|add|another|\+)/, "plus"],
    [/^(undo|go back to this|restore|revert)/, "undo"], [/^redo/, "redo"],
    [/^(back to|back$|all folders|all experts|recent work|shortcuts|previous|prev)/, "back"],
    [/^(retry|try again|run again|refresh|reload|check for updates|restart|update|repeat|use the defaults|reset|turn back on)/, "retry"],
    [/^(build|start from|make the|create colony)/, "build"], [/^create invitation/, "people"],
    [/^(make|create|generate|draw|paint|try it|remove background|tidy|suggest|summar|improve|use this recipe|learn)/, "spark"],
    [/^(run sheet|sheet|table)/, "kind-sheet"],
    [/^(run|start|play|go$|go ahead|keep going|keep working|restart)/, "play"], [/^pause/, "pause"],
    [/^(edit|rename|change|resize|turn$|brief)/, "pencil"],
    [/^(approve|accept|yes|ok$|done|allow|looks right|that.s right|confirm|check code|finish|apply|continue|grant|set the plan|claim)/, "check"],
    [/^(next|forward)/, "next"],
    [/^(open (the )?workshop|projects?$)/, "build"],
    [/^(open|go to|switch to|connect)/, "open"],
    [/^(look|see board)/, "eye"],
    [/^(see|show|view|preview|read|review)/, "eye"],
    [/^(join|invite|team|people|members?|community|teammates?)/, "people"],
    [/^(sign in|log in|register)/, "signin"], [/^(sign out|log out)/, "signout"],
    [/^(your ai key|key$|enter .*key)/, "key"],
    [/^(company|companies|use a website|no website|read the website)/, "company"],
    [/^(buy|get|pay|top up|upgrade)/, "drop"],
    [/^(print)/, "print"], [/^feedback/, "feedback"], [/^settings/, "gear"], [/^qr/, "qr"],
    [/^(link|join these)/, "link"],
    // what a thing is, and the places in the menu
    [/^all\b/, "all"], [/^(pictures?|images?|photos?)/, "kind-image"], [/^(videos?|clips?|films?)$/, "kind-video"],
    [/^video books?/, "kind-book"], [/^(audio ?books?)/, "kind-book"],
    [/^(music studio)/, "sliders"], [/^(music|songs?|audio|sounds?)/, "kind-audio"], [/^3d/, "kind-model"],
    [/^(documents?|docs?|papers?)/, "kind-doc"], [/^(slides?|decks?)/, "kind-slides"], [/^(web ?sites?|pages?)/, "kind-site"],
    [/^(chats?|conversations?)/, "kind-chat"], [/^(ideas?$|idea board|put on|add to board|board)/, "board"], [/^flows?/, "kind-flow"],
    [/^(inspiration)/, "spark"], [/^(history|last result|remembered)/, "clock"], [/^(schedul|planner|calendar|reminders?)/, "calendar"],
    [/^(memory|brain)/, "comb"], [/^hive/, "swap"], [/^(experts?)/, "star"], [/^(recipes?|my recipes)/, "list"], [/^sketch/, "brush"],
    [/^(orchestrate|auto.layout)/, "flow"], [/^what beezilla/, "bulb"], [/^(honey|drops|wallet)/, "drop"], [/^more\b/, "dots"],
    // the privacy modes
    [/^advocate/, "shield"], [/^lockdown/, "lock"],
    [/^recent$/, "clock"], [/^by topic/, "list"],   // an agent's history, two ways to see it
    // drawing and flows
    [/^(mermaid|agent)/, "flow"], [/^(json|yaml|code)/, "code"], [/^fit/, "fit"], [/^(grid)/, "grid"], [/^(rulers?|canvas)/, "panel"],
    [/^(eraser)/, "tool-eraser"], [/^(select all|selected)/, "tool-selrect"], [/^(fill)/, "tool-fill"], [/^(flip)/, "swap"],
    [/^(180|rotate)/, "turnr"], [/^(front|up$)/, "up"], [/^(down$)/, "down"], [/^listen/, "speaker"], [/^(cc\b|captions)/, "captions"], [/^mute/, "mute"],
    [/^(grab a frame|take a picture|screenshot)/, "camera"], [/^thin/, "line-thin"], [/^thick/, "line-thick"], [/^small/, "size-small"], [/^medium/, "size-medium"], [/^large/, "size-large"], [/^(help|how)/, "help"], [/^(my budget)/, "check"]
  ];

  function fromWords(words) {
    var w = words.toLowerCase().replace(/^[^a-z0-9+]+/, "").replace(/[’\u2019]/g, "'");
    for (var i = 0; w && i < WORDS.length; i++) if (WORDS[i][0].test(w)) return WORDS[i][1];
    return "";
  }

  // The words a person reads on it: not a drawing, not what is only read aloud or is decoration.
  function wordsOf(el) {
    var out = "";
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) out += n.data;
      else if (n.nodeType === 1 && !/^(svg|img|canvas|video|picture|style|script)$/i.test(n.nodeName) &&
        n.getAttribute("aria-hidden") !== "true" && !/(^|\s)(sr-only|visually-hidden)(\s|$)/.test(n.getAttribute("class") || "")) out += " " + wordsOf(n);
    }
    return out.replace(/\s+/g, " ").trim();
  }

  function mark(el, name, value) {
    if (value == null) { if (el.hasAttribute(name)) el.removeAttribute(name); }
    else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  // data-bz-short: on a phone its icon says enough, and the words are only read aloud (its aria-label).
  var phone = window.matchMedia ? window.matchMedia("(max-width: 640px)") : { matches: false };

  function dress(el) {
    var words = wordsOf(el), sign = Object.prototype.hasOwnProperty.call(SIGNS, words) ? SIGNS[words] : "";
    var named = el.getAttribute("data-bz-icon"), own = !named && el.querySelector("svg, img, canvas, video, .glyph");
    var said = el.getAttribute("aria-label") || el.getAttribute("title") || "";
    if (sign) words = "";
    if (!named && el.localName === "a" && (el.hasAttribute("download") || el.classList.contains("doc-chip"))) named = "download";   // a file: its words are its name
    mark(el, "data-bz-only", words && !(phone.matches && el.hasAttribute("data-bz-short")) ? null : "");
    if (own) { mark(el, "data-bz-ico", "own"); return; }
    var icon = named || (sign && (/zoom in/i.test(said) ? "zoomin" : /zoom out/i.test(said) ? "zoomout" : sign)) || fromWords(words) || (words ? "" : fromWords(said));
    // Words nobody foresaw (or a page the browser has translated) keep the icon they had, else a plain hexagon.
    var had = el.getAttribute("data-bz-ico");
    mark(el, "data-bz-ico", icon || (had && had !== "own" ? had : "hex"));
  }

  function dressAll(root) {
    if (root.nodeType !== 1) return;
    if (root.matches(WHICH)) dress(root);
    root.querySelectorAll(WHICH).forEach(dress);
  }

  window.BeeZillaButtons = { dress: dressAll, iconFor: function (words) { return SIGNS[words] || fromWords(words); } };

  new MutationObserver(function (records) {
    var seen = new Set();
    records.forEach(function (r) {
      var at = r.target.nodeType === 1 ? r.target : r.target.parentElement, b = at && at.closest(WHICH);
      if (b) seen.add(b);
      r.addedNodes.forEach(function (n) {
        if (n.nodeType !== 1) return;
        if (n.matches(WHICH)) seen.add(n);
        n.querySelectorAll(WHICH).forEach(function (x) { seen.add(x); });
      });
    });
    seen.forEach(function (el) { if (el.isConnected) dress(el); });
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["data-bz-icon", "aria-label", "title"] });
  dressAll(document.documentElement);
  if (phone.addEventListener) phone.addEventListener("change", function () { document.querySelectorAll("[data-bz-short]").forEach(dress); });
}());
