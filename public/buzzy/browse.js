/**
 * The bottom half of Talk: find and browse (owner's references zMWSgG0 + qVxl1TJ).
 *
 *   [ 🔍 Search or enter a URL                         ⧉ ]
 *   Inspiration · Library · Memory · Experts
 *   <the chosen tab, or the search results while a search is open>
 *
 * Building happens above (the Talk bar and the conversation); browsing happens here.
 * A search replaces the tab content and ✕ / Escape returns to it. Search reads only
 * the owner's own data: /api/buzzy/search (work, chats, documents), their files
 * (/api/buzzy/assets), recipes (/api/buzzy/recipes) and the experts' skills
 * (experts-data.js). A web address opens in a new tab — this page does not pretend
 * to be a browser.
 *
 * Mounted by talk.html into #bzBrowse; needs nothing from the page except two
 * optional hooks: window.bzPrompt(text) and window.bzOpenSession(session).
 */
(function () {
  "use strict";

  var root = document.getElementById("bzBrowse");
  if (!root) return;

  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getJSON(url) {
    return fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }
  function store(key, val) {
    try { if (val === undefined) return localStorage.getItem(key); localStorage.setItem(key, val); } catch (_) { /* nothing to do */ }
    return null;
  }

  // Which ready-made recipes get a Start control in the ready-made pane. The
  // rest keep a link to the marketplace page. One list, so the pane and the
  // routes cannot drift. (#202 adds the quote comparison through this same list,
  // not a second code path.)
  var STARTABLE = ["quote-comparison", "overdue-reminder", "customer-proposal", "team-handover", "meeting-capture", "research-brief", "data-sheet", "complaint-resolution"];

  // #199 / #200 / #201: start a ready-made journey. ONE control, one POST to the
  // recipe start route; the job opens in Talk with its first question. This never
  // touches the Drops marketplace and never spends Honey.
  //
  // The startable list is data: every configured journey goes through the same
  // route, so adding the handover did not add a second code path (or a second
  // place for the starts to drift apart).
  function startRecipe(btn, recipe) {
    var was = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Starting…";
    fetch("/api/buzzy/recipes/" + encodeURIComponent(recipe.id) + "/start", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
    })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error((j && j.error) || "Could not start that journey."); return j; }); })
      .then(function (j) {
        var id = j && j.job && j.job.id;
        if (!id) throw new Error("The server did not return a work item.");
        if (window.bzStartJob) {
          window.bzStartJob(id, j.firstQuestion || "");
          return;
        }
        // No Talk hook on this page: open the job itself, same tab.
        window.location.href = "/buzzy/talk?job=" + encodeURIComponent(id);
      })
      .catch(function (e) {
        btn.disabled = false;
        btn.textContent = was;
        var p = document.createElement("p");
        p.className = "ob-empty";
        p.setAttribute("role", "alert");
        p.textContent = String((e && e.message) || e);
        if (btn.parentNode) btn.parentNode.appendChild(p);
      });
  }

  var input = $("bzSearch");
  // ── The placeholder has to FIT ──────────────────────────────────────────
  // The markup carries a SHORT wording and the full sentence in
  // data-placeholder-full. It used to carry the sentence itself: at 390px that
  // needs 551px in a 120px content box, so every moment before this script runs
  // (a slow phone, a blocked/errored bundle) painted "Search eve…" — a cut-off
  // sentence that reads as a broken field. A JS-only fix cannot cover that
  // first paint; the markup must be honest on its own. JS then lengthens the
  // wording to the longest that fits and re-picks on resize.
  var PLACEHOLDER_SHRINKS = ["Search your work or a web address", "Search your work or a link", "Search your work", "Search"];
  // With a place chosen the box names it ("Search memory"): searching still covers everything,
  // and the wording only says where the results come from first (owner, 2026-12-08: "it should
  // say search history, search library, search inspiration"). Each list is longest-first and
  // ends in one word, so the same measured chooser can always fit it.
  var TAB_PLACEHOLDERS = {
    history: ["Search history", "History"],
    library: ["Search library", "Library"],
    inspiration: ["Search inspiration", "Inspiration", "Search"],   // the longest word of them all: not whole on the smallest phones
    memory: ["Search memory", "Memory"],
    experts: ["Search experts", "Experts"],
    recipes: ["Search recipes", "Recipes"],
  };
  var repickPlaceholder = function () {};
  (function () {
    if (!input) return;
    var long = input.getAttribute("data-placeholder-full") || input.getAttribute("placeholder") || PLACEHOLDER_SHRINKS[0];
    var all = [long].concat(PLACEHOLDER_SHRINKS.filter(function (s) { return s !== long; }));
    var canvas = null;
    var tries = 0;
    function pick() {
      var room = input.clientWidth - (parseFloat(window.getComputedStyle(input).paddingLeft) || 0) - (parseFloat(window.getComputedStyle(input).paddingRight) || 0);
      // Not laid out yet. The old code returned here and NEVER re-picked on its own,
      // so Safari's first paint (before the input had width) kept the 551px sentence
      // in a phone-sized field — "Search everything — your wor…" (CR-13). Wait for
      // the box to exist, then measure; the ResizeObserver below covers later moves.
      if (!(room > 0)) {
        if (tries++ < 60) requestAnimationFrame(pick);
        return;
      }
      var cs = window.getComputedStyle(input);
      canvas = canvas || document.createElement("canvas");
      var ctx = canvas.getContext && canvas.getContext("2d");
      if (!ctx) return;
      ctx.font = cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
      // The tab chosen (current is set once the tabs below exist) names its own wording; with
      // none chosen the long sentence and its shrinks apply, as before.
      var words = (current && TAB_PLACEHOLDERS[current]) || all;
      // Lockdown hides Inspiration, so its box must not promise to search it.
      if (current === "inspiration" && window.bzPrivacy && window.bzPrivacy() === "lockdown") words = all;
      var chosen = words[words.length - 1];
      for (var i = 0; i < words.length; i++) {
        if (ctx.measureText(words[i]).width <= room) { chosen = words[i]; break; }
      }
      if (input.placeholder !== chosen) input.placeholder = chosen;
      input.style.textOverflow = "ellipsis";
    }
    var t = null;
    function soon() { clearTimeout(t); t = setTimeout(pick, 60); }
    window.addEventListener("resize", soon);
    if (window.ResizeObserver) new window.ResizeObserver(soon).observe(input);
    // A webfont that lands after first paint measures wider than it renders, so
    // re-pick once the fonts are ready rather than keeping the too-short word.
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) document.fonts.ready.then(soon);
    // select() calls this when the tab changes: no wait, the room is already known.
    repickPlaceholder = pick;
    pick();
  })();
  var results = $("bzResults");
  var grid = $("bzResultsGrid");
  var note = $("bzSearchNote");
  var tabs = $("bzTabs");
  // The places and More share one row; a search or the reader hides the whole row.
  var tabRow = (tabs && tabs.closest && tabs.closest(".bz-tabrow")) || tabs;
  var pane = $("bzPane");
  var recent = $("recentBelow");

  // ── Icons: one small hexagon per kind of result ───────────────────────
  // Every icon is the same regular pointy-top hexagon (the theme's shape) holding one simple
  // line glyph, tinted by the place the result belongs to (colours match the Memory explorer's
  // branches). No letters or text inside: the interface gets translated, and the row's type
  // word is the label. All drawn by iconSvg() so they cannot drift apart.
  var HEX_POINTS = "12,1 21.526,6.5 21.526,17.5 12,23 2.474,17.5 2.474,6.5";
  var PAGE = '<path d="M8.8 7.4H13.2L15.6 9.8V16.6H8.8Z"/><path d="M13.2 7.4V9.8H15.6"/>';
  var GLYPH = {
    chat: '<path d="M7 8H17V14.4H12.4L9.6 17V14.4H7Z"/><path d="M9.4 11.2H14.6"/>',
    word: PAGE + '<path d="M10.6 12.4H13.8M10.6 14.5H13.8"/>',
    sheet: PAGE + '<path d="M8.8 12.3H15.6M8.8 14.5H15.6M12.2 12.3V16.6"/>',
    slides: '<path d="M8 8.2H16V13.4H8Z"/><path d="M12 13.4V16M10 16H14"/>',
    pdf: PAGE,
    file: PAGE,
    work: '<path d="M7.8 10H16.2V16H7.8Z"/><path d="M10.6 10V8.4H13.4V10"/><path d="M7.8 12.8H16.2"/>',
    image: '<rect x="7.4" y="8.2" width="9.2" height="7.6"/><path d="M7.8 15L10.8 11.8L12.8 13.8L14.1 12.5L16.2 14.8"/><path class="bz-ico-fill" d="M13.4 9.6h1.7v1.7h-1.7z"/>',
    track: '<path d="M10 15.2V8.6L15.6 7.6V14.2"/><path class="bz-ico-fill" d="M7.4 14.2H10V16.6H7.4ZM13 13.2H15.6V15.6H13Z"/>',
    model: '<path d="M7.8 11.2H13.6V16.6H7.8Z"/><path d="M7.8 11.2L10 8.6H15.8L13.6 11.2"/><path d="M15.8 8.6V14L13.6 16.6"/>',
    // The brain: the outline of Lucide's "brain" icon (ISC licence; the app already ships
    // lucide-react), scaled to 64% about the centre so it sits inside the hexagon.
    memory: '<path d="M12 7.52A1.92 1.92 0 1 0 8.162 7.6A2.56 2.56 0 0 0 6.545 11.293A2.56 2.56 0 0 0 6.901 15.509A2.56 2.56 0 1 0 12 15.84Z"/><path d="M12 7.52A1.92 1.92 0 1 1 15.838 7.6A2.56 2.56 0 0 1 17.455 11.293A2.56 2.56 0 0 1 17.099 15.509A2.56 2.56 0 1 1 12 15.84Z"/><path d="M13.92 12.64A2.88 2.88 0 0 1 12 10.08A2.88 2.88 0 0 1 10.08 12.64"/>',
    skill: '<path d="M12 7.2L14.3 8.5V11L12 12.3L9.7 11V8.5Z"/><path d="M7.8 16.8V15.4L10 13.8H14L16.2 15.4V16.8"/>',
    recipe: '<path class="bz-ico-fill" d="M7.9 8.3h1.4v1.4h-1.4zM7.9 11.3h1.4v1.4h-1.4zM7.9 14.3h1.4v1.4h-1.4z"/><path d="M11 9H16M11 12H16M11 15H16"/>',
    web: '<path d="M12 7L16.3 9.5V14.5L12 17L7.7 14.5V9.5Z"/><path d="M12 7L10 10V14L12 17L14 14V10Z"/><path d="M7.7 12H16.3"/>',
  };
  // Which place each kind belongs to: its colour (bz-t-<place> in browse.css) and, for the
  // places that are tabs, which results lead when that tab is open.
  var ICON_TAB = {
    chat: "history",
    word: "library", sheet: "library", slides: "library", pdf: "library", file: "library", work: "library",
    image: "inspiration", track: "inspiration", model: "inspiration",
    memory: "memory", skill: "experts", recipe: "recipes", web: "web",
  };
  function iconSvg(kind) {
    var k = GLYPH[kind] ? kind : "file";
    return '<svg class="bz-ico bz-t-' + ICON_TAB[k] + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<polygon class="bz-ico-frame" points="' + HEX_POINTS + '"/><g class="bz-ico-glyph">' + GLYPH[k] + "</g></svg>";
  }

  // ── Memory results: the brain's own notes and folders ──────────────────
  // GET /api/buzzy/brain is the one brain.js reads. Fetched once and kept ~60 s; a search typed
  // while it is still on its way waits on the same request instead of starting another.
  var brainCache = { at: 0, p: null };
  function brain() {
    if (brainCache.p && Date.now() - brainCache.at < 60000) return brainCache.p;
    brainCache.at = Date.now();
    brainCache.p = getJSON("/api/buzzy/brain").then(function (j) {
      if (!j) brainCache.p = null; // a failure is not worth remembering
      return j;
    });
    return brainCache.p;
  }
  // Every word must appear (any order, any case); notes by title, sub line or body, folders by label.
  function brainFor(ql) {
    var words = ql.split(/\s+/).filter(Boolean);
    function hit(text) {
      var t = String(text || "").toLowerCase();
      return words.length > 0 && words.every(function (w) { return t.indexOf(w) >= 0; });
    }
    if (ql.length < 2) return Promise.resolve([]);
    return brain().then(function (b) {
      if (!b) return [];
      var folders = Array.isArray(b.folders) ? b.folders : [];
      var label = {};
      folders.forEach(function (f) { label[f.path] = f.label; });
      var notes = (Array.isArray(b.items) ? b.items : []).filter(function (it) {
        return it && it.kind === "memory" && (hit(it.title) || hit(it.sub) || hit(it.body));
      }).map(function (it) {
        return { group: "memory", icon: "memory", title: it.title || "Memory", type: "Memory", sub: label[it.path] || "", noDrag: true,
          memory: { path: it.path, id: it.id } };
      });
      var places = folders.filter(function (f) { return hit(f.label); }).map(function (f) {
        return { group: "memory", icon: "memory", title: f.label, type: "Memory", sub: "Folder", noDrag: true, memory: { path: f.path, id: null } };
      });
      // Up to 6 in all; notes first, folders keep a couple of places so a folder name still finds its folder.
      var out = notes.slice(0, 4).concat(places.slice(0, 2));
      var more = notes.slice(4).concat(places.slice(2));
      return out.concat(more.slice(0, 6 - out.length));
    });
  }
  // Open it in the Memory tab, at that folder, with the note lit.
  function showMemory(m) {
    var A = window.BeeZillaAgents, B = window.BeeZillaBrain;
    if (A && A.showFolder) { if (m.id) A.showFolder(m.path, m.id); else A.showFolder(m.path); return; }
    if (B && B.show) { if (m.id) B.show(m.path, m.id); else B.show(m.path); }
  }

  function fileKind(name, type) {
    var n = String(name || "").toLowerCase(), t = String(type || "").toLowerCase();
    if (/^image\//.test(t) || /\.(png|jpe?g|gif|webp|svg)$/.test(n)) return { icon: "image", label: "Picture" };
    if (/^audio\//.test(t) || /\.(mp3|wav|m4a|ogg)$/.test(n)) return { icon: "track", label: "Music" };
    if (/\.(glb|gltf|obj|usdz)$/.test(n) || /model\//.test(t)) return { icon: "model", label: "3D model" };
    if (/\.(xlsx?|csv)$/.test(n) || /sheet|csv/.test(t)) return { icon: "sheet", label: "Spreadsheet" };
    if (/\.(pptx?|key)$/.test(n) || /presentation/.test(t)) return { icon: "slides", label: "Presentation" };
    if (/\.pdf$/.test(n) || /pdf/.test(t)) return { icon: "pdf", label: "PDF" };
    if (/\.(docx?|md|txt|rtf)$/.test(n) || /word|text\//.test(t)) return { icon: "word", label: "Document" };
    return { icon: "file", label: "File" };
  }
  // The type word shown under every title, so colour and shape are never the only cue. Things
  // that live in the Library say so.
  function kindWord(k) { return ICON_TAB[k.icon] === "library" ? k.label + " · Library" : k.label; }
  function docKind(type) {
    var t = String(type || "").toLowerCase();
    if (/sheet|csv|budget|spreadsheet/.test(t)) return { icon: "sheet", label: "Spreadsheet" };
    if (/presentation|slides|deck/.test(t)) return { icon: "slides", label: "Presentation" };
    return { icon: "word", label: "Document" };
  }

  // ── A web address is opened, not searched ──────────────────────────────
  function asUrl(q) {
    var s = String(q || "").trim();
    if (!s || /\s/.test(s)) return null;
    if (/^https?:\/\//i.test(s)) { try { return new URL(s).href; } catch (_) { return null; } }
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i.test(s) && /\.[a-z]{2,}(:\d+)?(\/|$)/i.test(s)) {
      try { return new URL("https://" + s).href; } catch (_) { return null; }
    }
    return null;
  }

  function say(msg) {
    if (!note) return;
    note.textContent = msg || "";
    clearTimeout(say.t);
    if (msg) say.t = setTimeout(function () { note.textContent = ""; }, 6000);
  }

  // ── The QR code and Copy page link share the page, so both ask first ───
  // Owner, 2026-11-21: "When you use a QR code or copy a page link, you have to be given a
  // prompt… everything on this page… becomes available… a little pop-up to say yes and
  // confirm before they do that." They used to hand out the page's own address, which opens
  // nothing for anyone else. Now nothing is copied, drawn or made until the window
  // (page-share.js) gets its "Yes, share this page"; it lists what becomes public, to whom,
  // and carries the small "Block searches" tick.
  function askToShare(kind) {
    if (window.BeeZillaPageShare) { window.BeeZillaPageShare.open(kind); return; }
    say("Sharing isn't ready on this page. Reload it and try again.");
  }

  // ── Sources (cached per page view; search queries the server each time) ─
  var cache = { recipes: null, files: null };
  function recipes() {
    if (cache.recipes) return Promise.resolve(cache.recipes);
    return getJSON("/api/buzzy/recipes").then(function (j) {
      cache.recipes = (j && Array.isArray(j.recipes)) ? j.recipes : [];
      return cache.recipes;
    });
  }
  function files() {
    if (cache.files) return Promise.resolve(cache.files);
    return getJSON("/api/buzzy/assets?limit=300").then(function (j) {
      // The rows are under `items`; `files` is a count. Take the first array found.
      var list = j && [j.items, j.assets, j.rows, j.files].filter(Array.isArray)[0];
      cache.files = list || [];
      return cache.files;
    });
  }
  /** The recipe an address asked for, until the list is there. */
  var showRecipe = "";
  function boardRecipes(force) {
    if (cache.boardRecipes && !force) return Promise.resolve(cache.boardRecipes);
    return getJSON("/api/buzzy/board-recipes").then(function (j) {
      cache.boardRecipes = (j && Array.isArray(j.recipes)) ? j.recipes : [];
      return cache.boardRecipes;
    });
  }
  window.addEventListener("bz:recipes", function () {
    cache.boardRecipes = null;
    if (current === "recipes") select("recipes");
  });
  function skills() {
    var out = [];
    (window.BZ_EXPERTS || []).forEach(function (e) {
      (e.skills || []).forEach(function (s) { out.push({ skill: s, expert: e }); });
    });
    return out;
  }

  // ── Search ─────────────────────────────────────────────────────────────
  var items = [];
  // Every search starts on All: by default it covers everything (owner, 2026-12-08). A chip
  // narrows only the search in front of you; closing or clearing the search puts it back on All,
  // and it is not remembered for the next visit.
  var filter = "all";
  var seq = 0;

  function contains(hay, q) { return String(hay || "").toLowerCase().indexOf(q) >= 0; }

  function run(q) {
    var my = ++seq;
    var url = asUrl(q);
    var ql = q.toLowerCase();
    var webItem = url ? [{ group: "all", icon: "web", title: "Open " + url.replace(/^https?:\/\//, "").replace(/\/$/, ""), type: "Web · read it here", reader: url }] : [];
    if (q.length < 2) { show(webItem, q); return; }
    Promise.all([
      getJSON("/api/buzzy/search?q=" + encodeURIComponent(q)),
      files(),
      recipes(),
      boardRecipes(),
      brainFor(ql),
    ]).then(function (r) {
      if (my !== seq) return; // a newer keystroke won
      var s = r[0] || {};
      var list = webItem.slice();
      (s.documents || []).forEach(function (d) {
        var k = docKind(d.type);
        list.push({ group: "documents", icon: k.icon, title: d.title || "Untitled document", type: kindWord(k),
          sub: d.snippet || "", href: "/buzzy/library?job=" + encodeURIComponent(d.job_id || d.jobId || d.id) });
      });
      // Saved pictures, music, 3D and files, found by their search words (45+ per file,
      // written when the file was saved), so "house" finds the house picture.
      var seenAsset = {};
      (s.assets || []).forEach(function (a) {
        seenAsset[a.id] = 1;
        var media = a.kind === "picture" ? "pictures" : a.kind === "music" ? "music" : a.kind === "3d" ? "models" : "documents";
        var k = fileKind(a.filename, a.contentType);
        list.push({ group: media, media: a.kind, icon: k.icon, title: a.title || a.description || a.filename || "File", type: kindWord(k),
          sub: a.title ? a.description : a.description ? a.filename : "", href: a.url, url: a.url, contentType: a.contentType, name: a.filename, external: true });
      });
      (r[1] || []).filter(function (f) { return !seenAsset[f.id] && contains(f.filename || f.rel_path, ql); }).slice(0, 12).forEach(function (f) {
        var k = fileKind(f.filename || f.rel_path, f.content_type);
        var media = /^image\//.test(f.content_type || "") ? "pictures" : /^audio\//.test(f.content_type || "") ? "music" : /gltf|glb/.test(f.content_type || "") ? "models" : "documents";
        list.push({ group: media, media: media === "pictures" ? "picture" : media === "music" ? "music" : media === "models" ? "3d" : "", icon: k.icon,
          title: f.title || f.filename || f.rel_path || "File", type: kindWord(k), sub: f.job_title ? "In " + f.job_title : "",
          href: "/api/buzzy/assets/" + encodeURIComponent(f.id), url: "/api/buzzy/assets/" + encodeURIComponent(f.id),
          contentType: f.content_type, name: f.filename, external: true });
      });
      (s.jobs || []).forEach(function (j) {
        list.push({ group: "documents", icon: "work", title: j.title || "Untitled work", type: "Work · Library",
          sub: [j.companyName, j.status].filter(Boolean).join(" · "), href: "/buzzy/project?job=" + encodeURIComponent(j.id) });
      });
      (s.sessions || []).forEach(function (c) {
        list.push({ group: "history", icon: "chat", title: c.title || "Untitled chat", type: "History",
          sub: c.companyName || "", session: c });
      });
      skills().filter(function (x) { return contains(x.skill, ql) || contains(x.expert.name, ql); }).slice(0, 12).forEach(function (x) {
        list.push({ group: "skills", icon: "skill", title: x.skill, type: "Expert · " + x.expert.name,
          prompt: "I need help with " + x.skill.charAt(0).toLowerCase() + x.skill.slice(1) });
      });
      (r[3] || []).filter(function (rc) { return contains(rc.name, ql) || contains(rc.instructions, ql); }).slice(0, 12).forEach(function (rc) {
        list.push({ group: "recipes", icon: "recipe", title: rc.name, type: "Recipe", sub: "From your Idea Board", boardRecipe: rc });
      });
      (r[2] || []).filter(function (rc) { return contains(rc.name, ql) || contains(rc.outcome, ql); }).slice(0, 12).forEach(function (rc) {
        list.push({ group: "recipes", icon: "recipe", title: rc.name || rc.id, type: "Recipe",
          sub: rc.outcome || "", href: "/buzzy/recipes#" + encodeURIComponent(rc.id) });
      });
      (r[4] || []).forEach(function (m) { list.push(m); });
      show(list, q);
    });
  }

  function show(list, q) {
    items = list;
    results.classList.remove("hidden");
    tabRow.classList.add("hidden");
    pane.classList.add("hidden");
    paintChips();
    var visible = list.filter(function (it) { return filter === "all" || it.group === filter || it.group === "all"; });
    if (!visible.length) {
      grid.innerHTML = '<p class="bz-results-empty">' + (q.length < 2
        ? "Keep typing — two letters or more."
        : "Nothing of yours matches “" + esc(q) + "”" + (filter === "all" ? "." : " in " + ({ history: "history", memory: "memory", pictures: "pictures", music: "music", models: "3D", documents: "documents", skills: "experts", recipes: "recipes" }[filter] || filter) + ".")) + "</p>";
      return;
    }
    // The place you are on speaks first: its results lead, everything else follows in the
    // order it had. With no place chosen the order is as it always was.
    var first = current && TAB_PLACEHOLDERS[current] ? visible.filter(function (it) { return ICON_TAB[it.icon] === current; }) : [];
    var parts = first.length ? [first, visible.filter(function (it) { return first.indexOf(it) < 0; })] : [visible];
    var html = parts.map(function (part) { return resultsHtml(part, list); }).join("");
    grid.innerHTML = html;
    // Music always shows its sound.
    grid.querySelectorAll("[data-wave]").forEach(function (slot) {
      var it = list[Number(slot.getAttribute("data-wave"))];
      if (it && window.BeeZillaWave) slot.appendChild(window.BeeZillaWave.player(it.url, { title: it.title }));
    });
  }

  function resultsHtml(visible, list) {
    var pics = visible.filter(function (it) { return it.media === "picture"; });
    var tracks = visible.filter(function (it) { return it.media === "music"; });
    var rest = visible.filter(function (it) { return it.media !== "picture" && it.media !== "music"; });
    var html = "";
    if (pics.length) {
      html += '<div class="bz-media-row">' + pics.map(function (it) {
        var i = list.indexOf(it);
        // A picture carries its type icon too, in the tile's top-left corner.
        return '<a class="bz-hit-img bz-cut-box" draggable="true" data-i="' + i + '" href="' + esc(it.href) + '" target="_blank" rel="noopener noreferrer" title="' + esc(it.title) + '">' +
          '<img src="' + esc(it.url) + '" alt="' + esc(it.title) + '" loading="lazy" draggable="false" />' + iconSvg("image") +
          '<span class="bz-hit-cap">' + esc(it.title) + "</span>" +
          '<span class="bz-hit-tools"><button type="button" data-board="' + i + '">Add to board</button></span></a>';
      }).join("") + "</div>";
    }
    tracks.forEach(function (it) {
      var i = list.indexOf(it);
      // A track carries its type icon too, like every other result.
      html += '<div class="bz-hit-track" draggable="true" data-i="' + i + '"><span class="bz-hit-head">' + iconSvg("track") +
        '<span class="bz-hit-title">' + esc(it.title) + "</span></span>" +
        '<span class="bz-hit-wave" data-wave="' + i + '"></span>' +
        '<span class="bz-hit-tools"><button type="button" data-board="' + i + '">Add to board</button>' +
        '<a href="' + esc(it.url) + '" download>Download</a></span></div>';
    });
    html += rest.map(function (it) {
      var i = list.indexOf(it);
      var tag = it.href ? "a" : "button";
      var attrs = it.href
        ? ' href="' + esc(it.href) + '"' + (it.external ? ' target="_blank" rel="noopener noreferrer"' : "")
        : ' type="button"';
      return "<" + tag + ' class="bz-result"' + (it.noDrag ? "" : ' draggable="true"') + ' data-i="' + i + '"' + attrs + ">" +
        iconSvg(it.icon) +
        // A title such as "Remembered:favourite flower" may wrap after its colon, not be cut mid-word.
        '<span class="bz-result-text"><span class="bz-result-title">' + esc(it.title).replace(/:(?=\S)/g, ":<wbr>") + "</span>" +
        '<span class="bz-result-type">' + esc(it.type) + (it.sub ? " · " + esc(it.sub) : "") + "</span></span></" + tag + ">";
    }).join("");
    return html;
  }

  // A result as a whiteboard card (drag it onto the board, or press Add to board).
  function asCard(it) {
    var kind = it.media === "picture" ? "image" : it.media === "music" ? "track" : it.media === "3d" ? "model" :
      it.group === "memory" ? "note" : it.group === "skills" ? "skill" : it.icon === "word" ? "document" : it.icon === "sheet" ? "sheet" : it.icon === "pdf" ? "pdf" : "file";
    return { kind: kind, title: it.name || it.title, url: it.url || (it.href && !/^\/buzzy\//.test(it.href) ? it.href : "") || it.href || "",
      contentType: it.contentType || "", body: it.group === "skills" ? (it.prompt || "") : "" };
  }
  grid.addEventListener("dragstart", function (e) {
    var el = e.target.closest ? e.target.closest("[data-i]") : null;
    if (!el || !e.dataTransfer) return;
    var it = items[Number(el.getAttribute("data-i"))];
    if (!it) return;
    e.dataTransfer.setData("application/x-beezilla-card", JSON.stringify(asCard(it)));
    e.dataTransfer.effectAllowed = "copy";
  });

  function paintChips() {
    var counts = { all: items.length, history: 0, memory: 0, pictures: 0, music: 0, models: 0, documents: 0, skills: 0, recipes: 0 };
    items.forEach(function (it) { if (counts[it.group] != null && it.group !== "all") counts[it.group]++; });
    results.querySelectorAll(".bz-chips [data-f]").forEach(function (b) {
      var f = b.getAttribute("data-f");
      var on = f === filter;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
      var c = b.querySelector(".bz-chip-n");
      if (c) c.textContent = counts[f] ? String(counts[f]) : "";
    });
  }

  function closeSearch() {
    // A search still waiting on the typing pause must not reopen the results after this.
    clearTimeout(timer);
    seq++;
    filter = "all";
    input.value = "";
    results.classList.add("hidden");
    var rd = document.getElementById("bzReader");
    if (rd) { rd.classList.add("hidden"); }
    tabRow.classList.remove("hidden");
    pane.classList.remove("hidden");
    say("");
  }

  var timer = 0;
  input.addEventListener("input", function () {
    clearTimeout(timer);
    var q = input.value.trim();
    if (!q) { closeSearch(); return; }
    timer = setTimeout(function () { run(q); }, 220);
  });
  input.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { e.preventDefault(); closeSearch(); input.blur(); return; }
    if (e.key === "Enter") {
      var url = asUrl(input.value);
      if (url) { e.preventDefault(); openReader(url); }
    }
  });
  $("bzResultsClose").addEventListener("click", function () { closeSearch(); input.focus(); });
  // Conversations and memory have their own groups now; the page ships chips for the older ones, so
  // the two new ones are added here (History after All, Memory after Documents).
  (function () {
    var row = results.querySelector(".bz-chips");
    if (!row) return;
    function chip(f, label, after) {
      if (row.querySelector('[data-f="' + f + '"]')) return;
      var b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "tab"); b.setAttribute("data-f", f); b.setAttribute("aria-selected", "false");
      b.innerHTML = label + ' <span class="bz-chip-n"></span>';
      var at = row.querySelector('[data-f="' + after + '"]');
      row.insertBefore(b, at ? at.nextSibling : null);
    }
    chip("history", "History", "all");
    chip("memory", "Memory", "documents");
  })();
  results.querySelectorAll(".bz-chips [data-f]").forEach(function (b) {
    b.addEventListener("click", function () {
      filter = b.getAttribute("data-f");
      show(items, input.value.trim());
    });
  });
  grid.addEventListener("click", function (e) {
    var add = e.target.closest ? e.target.closest("[data-board]") : null;
    if (add) {
      e.preventDefault();
      e.stopPropagation();
      var hit = items[Number(add.getAttribute("data-board"))];
      if (hit && window.bzAddToBoard) { window.bzAddToBoard(asCard(hit)); add.textContent = "On the board"; }
      return;
    }
    var el = e.target.closest ? e.target.closest(".bz-result") : null;
    if (!el) return;
    var it = items[Number(el.getAttribute("data-i"))];
    if (!it) return;
    if (it.reader) { e.preventDefault(); openReader(it.reader); return; }
    if (it.memory) { e.preventDefault(); closeSearch(); showMemory(it.memory); return; }
    if (it.session && window.bzOpenSession) { e.preventDefault(); closeSearch(); window.bzOpenSession(it.session); return; }
    if (it.prompt && window.bzPrompt) { e.preventDefault(); closeSearch(); window.bzPrompt(it.prompt); return; }
    if (it.boardRecipe && window.bzPutRecipeOnBoard) { e.preventDefault(); closeSearch(); window.bzPutRecipeOnBoard(it.boardRecipe); return; }
    if (it.href && window.BeeZillaShell && !it.external && /^\/buzzy\//.test(it.href)) {
      e.preventDefault(); window.BeeZillaShell.go(it.href);
    }
  });
  var copyBtn = $("bzCopy");
  if (copyBtn) copyBtn.addEventListener("click", function () { askToShare("copy"); });

  // ── Reader: the built-in browser for a typed web address ──────────────
  // Home · Back · breadcrumbs · the page as text with its links. Fetched by the
  // server's public-page reader (/api/buzzy/read); the real page is one click
  // away in a new tab. Home (or Escape) returns to the tabs.
  var reader = document.createElement("div");
  reader.className = "bz-reader hidden";
  reader.id = "bzReader";
  reader.setAttribute("role", "region");
  reader.setAttribute("aria-label", "Web page");
  reader.innerHTML =
    '<div class="bz-reader-bar">' +
      '<button type="button" class="bz-icon-btn" data-r="home" aria-label="Home — back to Inspiration" title="Home">&#8962;</button>' +
      '<button type="button" class="bz-icon-btn" data-r="back" aria-label="Back" title="Back">&#8592;</button>' +
      '<nav class="bz-crumbs" aria-label="Pages you opened"></nav>' +
      '<a class="bz-reader-out" target="_blank" rel="noopener noreferrer">Open the real page &#8599;</a>' +
    "</div>" +
    '<div class="bz-reader-body" aria-live="polite"></div>';
  root.insertBefore(reader, tabRow);
  var trail = [];   // pages opened, oldest first
  var at = -1;      // index in trail being shown
  var readSeq = 0;

  function showReader(on) {
    reader.classList.toggle("hidden", !on);
    results.classList.add("hidden");
    tabRow.classList.toggle("hidden", on);
    pane.classList.toggle("hidden", on);
  }
  function crumbs() {
    var nav = reader.querySelector(".bz-crumbs");
    nav.innerHTML = trail.map(function (p, i) {
      var label = p.title || p.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
      return '<button type="button" class="bz-crumb' + (i === at ? " on" : "") + '" data-i="' + i + '"' +
        (i === at ? ' aria-current="page"' : "") + ">" + esc(label.slice(0, 40)) + "</button>";
    }).join('<span class="bz-crumb-sep" aria-hidden="true">›</span>');
  }
  function paint(p) {
    var body = reader.querySelector(".bz-reader-body");
    var out = reader.querySelector(".bz-reader-out");
    out.href = p.url;
    if (p.error) {
      body.innerHTML = '<p class="bz-reader-msg">' + esc(p.error) + "</p>";
      return;
    }
    var paras = String(p.text || "").split(/\n+/).slice(0, 400);
    body.innerHTML =
      "<h2>" + esc(p.title || p.url) + "</h2>" +
      '<p class="bz-reader-url">' + esc(p.url) + "</p>" +
      '<div class="bz-reader-text">' + paras.map(function (t) { return "<p>" + esc(t) + "</p>"; }).join("") + "</div>" +
      (p.truncated ? '<p class="bz-reader-msg">This page is long — the rest is on the real page.</p>' : "") +
      ((p.links && p.links.length)
        ? '<h3>Links on this page</h3><ul class="bz-reader-links">' + p.links.map(function (l, i) {
            return '<li><button type="button" data-link="' + i + '">' + esc(l.text) + '</button> <span>' +
              esc(l.href.replace(/^https?:\/\//, "").slice(0, 70)) + "</span></li>";
          }).join("") + "</ul>"
        : "");
    body.scrollTop = 0;
  }
  function openReader(url, opts) {
    opts = opts || {};
    var my = ++readSeq;
    showReader(true);
    if (!opts.fromTrail) {
      trail = trail.slice(0, at + 1);
      trail.push({ url: url, title: "" });
      if (trail.length > 12) trail.shift();
      at = trail.length - 1;
    }
    crumbs();
    var body = reader.querySelector(".bz-reader-body");
    body.innerHTML = '<p class="bz-reader-msg">Reading ' + esc(url) + "…</p>";
    reader.querySelector(".bz-reader-out").href = url;
    fetch("/api/buzzy/read?url=" + encodeURIComponent(url), { credentials: "same-origin" })
      .then(function (r) { return r.json().catch(function () { return { ok: false, error: "That page could not be read." }; }); })
      .then(function (j) {
        if (my !== readSeq) return;
        var page = j && j.ok
          ? { url: j.url || url, title: j.title || "", text: j.text || "", truncated: !!j.truncated, links: j.links || [] }
          : { url: url, error: (j && j.error) || "That page could not be read." };
        if (trail[at]) { trail[at].title = page.title || trail[at].title; trail[at].page = page; trail[at].url = page.url; }
        crumbs();
        paint(page);
      })
      .catch(function () { if (my === readSeq) paint({ url: url, error: "Couldn't reach BeeZilla to read that page — check the connection." }); });
  }
  function goTrail(i) {
    if (!trail[i]) return;
    at = i;
    crumbs();
    if (trail[i].page) { showReader(true); paint(trail[i].page); }
    else openReader(trail[i].url, { fromTrail: true });
  }
  function home() {
    readSeq++;
    showReader(false);
    input.value = "";
  }
  reader.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("button") : null;
    if (!b) return;
    var r = b.getAttribute("data-r");
    if (r === "home") { home(); return; }
    if (r === "back") { if (at > 0) goTrail(at - 1); else home(); return; }
    if (b.hasAttribute("data-i")) { goTrail(Number(b.getAttribute("data-i"))); return; }
    if (b.hasAttribute("data-link")) {
      var cur = trail[at] && trail[at].page;
      var l = cur && cur.links && cur.links[Number(b.getAttribute("data-link"))];
      if (l) openReader(l.href);
    }
  });
  reader.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { e.preventDefault(); home(); input.focus(); }
  });

  // ── Tabs: Inspiration · Library · Memory · Experts ─────────────────────
  var current = null;
  var mounted = null;

  function parkRecent() {
    // Recent work belongs to Library; elsewhere it waits, hidden, in Talk's own page
    // (not the header, which every page shows), so talk.html's own code (which
    // repaints it) keeps working.
    var home = (pane && pane.parentNode) || root;
    if (recent && recent.parentNode !== home) { home.appendChild(recent); }
    if (recent) recent.classList.add("bz-parked");
  }

  function link(href, label) {
    return '<a class="bz-pane-btn" href="' + esc(href) + '">' + esc(label) + "</a>";
  }

  // ── The Scheduled tab's words: the Planner's own (planner.html), so both say the same ──
  var schedBot = null;      // the bot whose scheduled tasks are shown (null: the one picked on the left)
  var SCHED_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  function schedClock(minute) {
    var h = Math.floor(minute / 60), m = minute % 60;
    return (h % 12 || 12) + ":" + (m < 10 ? "0" : "") + m + " " + (h < 12 ? "am" : "pm");
  }
  function schedCadence(j) {
    var base = j.cadence === "daily" ? "Every day" : j.cadence === "monthly" ? "Every month" : "Every week";
    var day = "";
    if (j.cadence === "weekly" && j.day_of_week != null && j.day_of_week >= 0 && j.day_of_week <= 6) day = " on " + SCHED_DAYS[j.day_of_week];
    if (j.cadence === "monthly" && j.day_of_month != null) day = " on day " + j.day_of_month;
    var time = j.at_minute != null && j.at_minute >= 0 && j.at_minute < 1440 ? " at " + schedClock(j.at_minute) : "";
    return base + day + time;
  }
  // The next run in the job's own zone, named (a job with no zone was anchored in UTC).
  function schedWhen(value, zone) {
    var t = Date.parse(String(value || ""));
    if (isNaN(t)) return "";
    try {
      return new Date(t).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: zone || "UTC", timeZoneName: "short" });
    } catch (_) {
      try { return new Date(t).toLocaleString(); } catch (_2) { return ""; }
    }
  }
  function schedLast(raw) {
    var s = String(raw || "").trim();
    if (!s) return "Hasn’t run yet";
    if (/^draft created/i.test(s)) return "Last run made a draft for you";
    if (/^(run failed|run threw)/i.test(s)) return "Last run didn’t finish";
    return "Last run finished";
  }
  // The bot picked on the left changed: an open Scheduled tab follows it (agents.js "bz:agent").
  window.addEventListener("bz:agent", function (e) {
    var id = e && e.detail && e.detail.id ? String(e.detail.id) : "bzilla";
    schedBot = id;
    if (current === "scheduled" && onTalk()) select("scheduled");
  });

  // ── History: one bot's conversations ───────────────────────────────────
  var hist = null; // the History tab's state while it is on screen

  // Run cb(BeeZillaAgents) once agents.js is loaded (nav.js adds it asynchronously).
  function waitForAgents(cb) {
    var tries = 0;
    (function poll() {
      if (window.BeeZillaAgents && window.BeeZillaAgents.ready) { cb(window.BeeZillaAgents); return; }
      if (tries++ < 80) setTimeout(poll, 250);
    })();
  }
  // The bot Talk is using now: an agent id, or "bzilla" for BeeZilla itself.
  function histFocusId() {
    var A = window.BeeZillaAgents;
    var f = A && A.focus ? A.focus() : null;
    return f && f.agent && f.agent.id ? f.agent.id : "bzilla";
  }
  function histBots(h) {
    var A = window.BeeZillaAgents;
    return [h.bz].concat(A && A.list ? A.list() : []);
  }
  function histBot(h, id) {
    return histBots(h).filter(function (b) { return b.id === id; })[0] || h.bz;
  }
  function safeColour(c) { return /^#[0-9a-f]{3,8}$/i.test(String(c || "")) ? c : "#FFC107"; }
  var BOT_PIC = 44;
  function botPic(bot) {
    var A = window.BeeZillaAgents;
    if (A && A.pic) { try { var p = A.pic(bot, BOT_PIC); if (p) return p; } catch { /* fall through to the plain picture */ } }
    var holder = document.createElement("span");
    holder.className = "bz-hist-fallback";
    if (bot.image) {
      var img = document.createElement("img");
      img.src = bot.image;
      img.alt = "";
      img.width = BOT_PIC; img.height = BOT_PIC;
      img.style.objectFit = "contain";
      holder.appendChild(img);
    } else {
      // No picture yet: the first letter of the name, so the button is never empty.
      holder.textContent = String(bot.name || "?").charAt(0).toUpperCase();
    }
    return holder;
  }

  // The row of bots: their faces alone, no box round them (owner, 23 December 2026: "have them without their
  // outside bounding box. And without the name"). The chosen one is in colour with a line under it, like the
  // word you are on in the menu; the rest are greyed.
  function paintHistBots(h) {
    var row = h.botsEl;
    var hadFocus = row.contains(document.activeElement) ? document.activeElement.getAttribute("data-bot") : null;
    row.textContent = "";
    histBots(h).forEach(function (bot) {
      var on = bot.id === h.sel;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "bz-hist-bot" + (on ? " on" : "");
      b.setAttribute("data-bot", bot.id);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.setAttribute("aria-label", (bot.name || "Bot") + "’s conversations");
      b.title = bot.name || "";
      b.style.setProperty("--c", safeColour(bot.color));
      b.appendChild(botPic(bot));
      row.appendChild(b);
      if (hadFocus === bot.id) b.focus({ preventScroll: true });
    });
    // Whose list this is, in words, in the heading on the left: it used to stand after the faces, where it was
    // not clear which one it named (owner, 23 December 2026).
    var who = pane.querySelector(".bz-hist-who");
    if (who) who.textContent = " with " + (histBot(h, h.sel).name || "this bot");
  }

  // Words not sent yet, kept by Talk for this tab (BZ024): the chosen bot's only, like the list.
  function paintHistDrafts(h) {
    var box = pane.querySelector(".bz-chat-drafts");
    if (box && window.bzAppendChatDrafts) window.bzAppendChatDrafts(box, h.sel);
  }

  function setHistBot(h, id) {
    // The same bot again does nothing once its list is in, but after a failed load it tries again
    // (the failure text says "press the bot again").
    if (hist !== h || !id || (id === h.sel && h.loaded && !h.failed)) return;
    h.sel = id;
    h.asking = null;
    h.cat = "all"; // switching bot starts from everything
    paintHistBots(h);
    paintHistDrafts(h);
    loadHist(h);
  }

  function loadHist(h) {
    var my = ++h.seq;
    h.loaded = false;
    // The last bot's list goes at once: nothing may act on it while this one loads.
    h.sessions = [];
    h.categories = [];
    h.listEl.innerHTML = '<p class="ob-empty">Loading…</p>';
    h.catsEl.hidden = true;
    getJSON("/api/buzzy/sessions?agent=" + encodeURIComponent(h.sel)).then(function (j) {
      if (my !== h.seq || hist !== h) return; // a newer choice won, or the tab was left
      h.loaded = true;
      h.failed = !j;
      h.sessions = (j && Array.isArray(j.sessions)) ? j.sessions : [];
      h.categories = (j && Array.isArray(j.categories)) ? j.categories : [];
      paintHistCats(h);
      paintHistList(h);
    });
  }

  // Only the kinds that occur in THIS bot's conversations, in the server's order.
  function histPresent(h) {
    return h.categories.filter(function (c) { return h.sessions.some(function (s) { return s.category === c.key; }); });
  }
  function histCatLabel(h, key) {
    var c = h.categories.filter(function (x) { return x.key === key; })[0];
    return c ? c.label : "";
  }
  // Each kind of conversation (sessionCategories.ts) and its icon. The server also sends an emoji; ours have
  // hard edges and are the same on every computer.
  var HIST_ICON = {
    chat: "kind-chat", plans: "calendar", email: "mail", writing: "kind-doc", research: "search", code: "code", pictures: "brush",
    video: "kind-video", music: "kind-audio", money: "card", learning: "books", shopping: "cart", travel: "expert-travel", health: "heart", home: "home"
  };
  function paintHistCats(h) {
    var present = histPresent(h);
    if (h.cat !== "all" && !present.some(function (c) { return c.key === h.cat; })) h.cat = "all";
    // The row stays under the bots whenever this bot's conversations have a kind, even just one,
    // so it is always where you look and the list does not jump as you switch bots.
    if (!present.length) { h.catsEl.hidden = true; h.catsEl.textContent = ""; h.catsSig = ""; return; }
    h.catsEl.hidden = false;
    var sig = JSON.stringify(present.map(function (c) { return [c.key, c.label]; }));
    if (sig === h.catsSig && h.catsEl.querySelector("button.bz-hist-cat")) {
      // Same kinds as before (a press, a pin): only the highlight moves. The keys stay put, so
      // the pressed one keeps the keyboard focus, and the tooltip a press closed stays closed
      // instead of popping back up over the bots.
      Array.prototype.forEach.call(h.catsEl.querySelectorAll("button.bz-hist-cat"), function (b) {
        var on = b.getAttribute("data-cat") === h.cat;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      return;
    }
    h.catsSig = sig;
    // Other kinds (another bot): redrawn, and a key that had the keyboard focus keeps it.
    var hadFocus = h.catsEl.contains(document.activeElement) ? document.activeElement.getAttribute("data-cat") : null;
    h.catsEl.textContent = "";
    // The same buttons as every other filter: an icon, the word, and the main look on the chosen one.
    [{ key: "all", label: "All" }].concat(present).forEach(function (c) {
      var on = c.key === h.cat;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "bz-hist-cat" + (on ? " on" : "");
      b.setAttribute("data-cat", c.key);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.setAttribute("data-bz-icon", c.key === "all" ? "all" : HIST_ICON[c.key] || "kind-chat");
      b.textContent = c.label;
      h.catsEl.appendChild(b);
      if (hadFocus === c.key) b.focus({ preventScroll: true });
    });
  }


  // ── Deleting a conversation ─────────────────────────────────────────────
  // The row turns into the question, with the server's own words for what goes and what stays
  // (deleteConversation.ts). Delete shows only once those words are there; Keep and Esc put the row
  // back. h.asking: { id, says, error, busy }, one question at a time.
  function delQuestion(a, title) {
    var list = function (head, items) {
      return '<p class="bz-del-head">' + head + "</p><ul>" + (items || []).map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + "</ul>";
    };
    return '<div class="ob-item bz-del-ask" role="group" tabindex="-1" aria-labelledby="bzDelAsk">' +
      '<div class="ob-item-main"><p class="ob-item-title" id="bzDelAsk">' + esc("Delete “" + title + "” for good?") + "</p>" +
      (a.says ? list("Goes, and can't be brought back", a.says.goes) + list("Stays", a.says.stays)
        : a.error ? "" : '<p class="ob-item-sub">Checking what goes with it…</p>') +
      (a.error ? '<p class="bz-del-error" role="alert">' + esc(a.error) + "</p>" : "") + "</div>" +
      '<div class="ob-item-tools">' +
      (a.says ? '<button type="button" class="danger bz-del-yes" data-bz-icon="bin" data-del-yes="1"' + (a.busy ? " disabled" : "") + ">" + (a.busy ? "Deleting…" : "Delete") + "</button>"
        : a.error ? '<button type="button" data-del-again="1">Try again</button>' : "") +
      '<button type="button" class="ob-go" data-bz-icon="check" data-del-keep="1"' + (a.busy ? " disabled" : "") + ">Keep</button></div></div>";
  }
  function delSel(id) { return '[data-del="' + String(id).replace(/["\\]/g, "\\$&") + '"]'; }
  // Redrawn in place: same scroll, and the focus where the keyboard goes on from (or on the note).
  function repaintHist(h, sel, note) {
    var y = window.scrollY;
    paintHistList(h, note);
    try { window.scrollTo(0, y); } catch { /* best effort */ }
    var at = (sel && h.listEl.querySelector(sel)) || (note ? h.listEl.querySelector(".bz-hist-note") : null);
    if (at && at.focus) at.focus();
  }
  function histTitle(h, id) {
    var s = h.sessions.filter(function (x) { return x.id === id; })[0];
    return (s && s.title) || "Untitled conversation";
  }
  function askDelete(h, id) {
    if (!h.loaded || (h.asking && h.asking.busy)) return;
    var a = h.asking = { id: id, says: null, error: "", busy: false };
    repaintHist(h, "[data-del-keep]");
    var mine = function () { return hist === h && h.asking === a; };
    fetch("/api/buzzy/conversations/" + encodeURIComponent(id) + "/deleting", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (j) { return { status: r.status, j: j }; }); })
      .then(function (res) {
        if (!mine()) return;
        if (res.status === 404) { conversationGone(h, id, "That conversation is no longer there."); return; }
        if (res.status === 200 && res.j && Array.isArray(res.j.goes) && Array.isArray(res.j.stays)) a.says = res.j;
        else a.error = res.status === 401 ? "You are signed out. Sign in again to delete conversations." : "Could not check what goes with it. Try again.";
        repaintHist(h, "[data-del-keep]");
      }, function () {
        if (!mine()) return;
        a.error = "Could not check what goes with it. Check the connection and try again.";
        repaintHist(h, "[data-del-keep]");
      });
  }
  function keepAsked(h) {
    var a = h.asking;
    if (!a || a.busy) return;
    h.asking = null;
    repaintHist(h, delSel(a.id));
  }
  function deleteAsked(h) {
    var a = h.asking;
    if (!a || !a.says || a.busy) return;
    var title = histTitle(h, a.id);
    a.busy = true;
    a.error = "";
    repaintHist(h, ".bz-del-ask");
    var failed = function (status) {
      a.busy = false;
      a.error = status === 401 ? "You are signed out. Sign in again to delete conversations."
        : "That didn't work. Check the connection and try again.";
      if (hist === h && h.asking === a) repaintHist(h, "[data-del-yes]");
    };
    fetch("/api/buzzy/conversations/" + encodeURIComponent(a.id), {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ confirm: true }),
    }).then(function (r) {
      if (r.status === 200) conversationGone(h, a.id, "Deleted: " + title);
      else if (r.status === 404) conversationGone(h, a.id, "That conversation is no longer there.");
      else failed(r.status);
    }, function () { failed(0); });
  }
  // It is gone from the account: its row goes, this browser's copies go, and a page that shows it
  // starts a new conversation.
  function conversationGone(h, id, note) {
    var shown = window.bzTabSession ? window.bzTabSession() === id : false;
    if (shown) { var fresh = document.getElementById("newSessionBtn"); if (fresh) fresh.click(); }
    clearCopies(id);
    // The board on screen is put away a moment later (voice-stage.js) and writes itself down once more.
    if (shown) [2500, 8000].forEach(function (ms) {
      setTimeout(function () { if (!window.bzTabSession || window.bzTabSession() !== id) clearCopies(id); }, ms);
    });
    h.sessions = h.sessions.filter(function (x) { return x.id !== id; });
    if (h.asking && h.asking.id === id) h.asking = null;
    if (hist !== h || current !== "history" || !h.loaded) return;
    paintHistCats(h);
    repaintHist(h, null, note);
  }
  // What this browser kept of it (whiteboard.js): its board, with the copies set aside beside it
  // ("~"), the note that its core identity was drafted, and which conversation was open last.
  function clearCopies(id) {
    var key = "bz.board." + id;
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (k && (k === key || k.indexOf(key + "~") === 0 || k === "bz.board.identity." + id)) localStorage.removeItem(k);
      }
      if (localStorage.getItem("bz_session_id") === id) localStorage.removeItem("bz_session_id");
    } catch (_) { /* private mode: nothing was kept */ }
  }
  // Esc keeps it, from anywhere in History (a window open on top of it has the focus, and its own Esc).
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || e.defaultPrevented || !hist || !hist.asking || current !== "history") return;
    var at = document.activeElement;
    if (at && at !== document.body && !pane.contains(at)) return;
    e.preventDefault();
    keepAsked(hist);
  });

  function paintHistList(h, note) {
    var listEl = h.listEl;
    var name = histBot(h, h.sel).name || "this bot";
    var shown = h.cat === "all" ? h.sessions : h.sessions.filter(function (s) { return s.category === h.cat; });
    var html = note ? '<p class="bz-hist-note" role="status" tabindex="-1">' + esc(note) + "</p>" : "";
    if (h.failed) {
      listEl.innerHTML = html + '<p class="ob-empty">Your conversations could not be loaded. Check the connection and press the bot again.</p>';
      return;
    }
    if (!shown.length) {
      var msg = h.cat === "all"
        ? "No conversations with " + name + " yet. " + (h.sel === "bzilla" ? "Talk to BeeZilla and your conversations collect here." : "Press Talk to " + name + " at the top to start one.")
        : "No " + histCatLabel(h, h.cat) + " conversations with " + name + " yet.";
      listEl.innerHTML = html + '<p class="ob-empty">' + esc(msg) + "</p>";
      return;
    }
    listEl.innerHTML = html + shown.slice(0, 60).map(function (c) {
      if (h.asking && h.asking.id === c.id) return delQuestion(h.asking, c.title || "Untitled conversation");
      var n = c.messageCount != null ? c.messageCount + " message" + (c.messageCount === 1 ? "" : "s") : "";
      // Drag a conversation onto the Idea Board: it lands as a note with its gist.
      var card = { kind: "note", title: String(c.title || "Conversation").slice(0, 120), body: String(c.summary || n || "").slice(0, 600) };
      // A conversation where bots talked to each other shows their faces (agents.js draws them).
      var faces = Array.isArray(c.faces) && c.faces.length > 1
        ? '<span class="ob-faces" data-bz-px="22" data-bz-faces="' + esc(JSON.stringify(c.faces)) + '"></span>'
        : "";
      var pinned = !!c.pinned;
      // The name carries the title, so a screen reader can tell the rows apart; aria-pressed
      // says whether it is pinned. The tooltip says what a press does.
      var pinTip = pinned ? "Unpin" : "Pin to the top";
      var rowTitle = c.title || "Untitled conversation";
      return '<div class="ob-item ob-drag' + (pinned ? " bz-pinned" : "") + '" draggable="true" data-bz-card="' + esc(JSON.stringify(card)) + '">' +
        '<span class="bz-hist-kind bz-i" data-bz-ico="' + (HIST_ICON[c.category] || "kind-chat") + '" role="img" aria-label="' + esc(histCatLabel(h, c.category) || "Conversation") + '"></span>' +
        '<div class="ob-item-main"><p class="ob-item-title">' + faces + esc(c.title || "Untitled conversation") + "</p>" +
        '<p class="ob-item-sub">' + esc(c.summary || n) + "</p></div>" +
        '<div class="ob-item-tools"><button type="button" class="bz-pin" data-bz-icon="pin" data-pin="' + esc(c.id) + '" aria-pressed="' + pinned +
        '" aria-label="' + esc("Pin to the top: " + rowTitle) + '" title="' + pinTip + '"></button>' +
        '<button type="button" class="bz-del" data-bz-icon="bin" data-del="' + esc(c.id) + '" aria-label="' + esc("Delete " + rowTitle) + '" title="Delete"></button>' +
        '<button type="button" class="ob-go" data-open="' + esc(c.id) + '" aria-label="' + esc("Open " + rowTitle) + '">Open</button>' +
        // In the BeeZilla app on a computer, the chat is also a file (localFolder.ts): show it there.
        '<button type="button" class="ob-go ob-folder" data-folder="' + esc(c.id) + '" aria-label="' + esc("Show in folder: " + rowTitle) + '"' +
        (h.folderHere ? "" : " hidden") + ">Show in folder</button>" +
        // #963: the named bin above IS the delete control — the old text button
        // that #957 added lived here too, and with the Hive stack's bin restored
        // on top of main every row carried a second Delete beside it, which
        // broke the probe's bin-count checks. One named, accessible control.
        '</div></div>';
    }).join("") +
      // The list stops at 60 (pinned first, then the most recent); say so, so the rest are not simply gone.
      (shown.length > 60 ? '<p class="ob-empty">' + (shown.some(function (s) { return s.pinned; })
        ? "Showing 60: pinned first, then the most recent. Search finds the rest."
        : "Showing the 60 most recent. Search finds the older ones.") + "</p>" : "");
    if (window.BeeZillaAgents && window.BeeZillaAgents.fillFaces) window.BeeZillaAgents.fillFaces(listEl);
  }

  // Show in folder (the BeeZilla app on a computer, localFolder.ts): that computer's own file
  // window opens with the chat's file picked.
  function showChatInFolder(btn) {
    // Kept on the button: a second click while "Shown in your folder" is up must not keep that.
    var was = btn.getAttribute("data-was") || btn.textContent;
    btn.setAttribute("data-was", was);
    btn.disabled = true;
    btn.textContent = "Opening…";
    fetch("/api/buzzy/folder", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ thing: "chat:" + btn.getAttribute("data-folder") }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok && j && j.ok, j: j }; }); })
      .then(function (res) {
        btn.disabled = false;
        btn.textContent = res.ok ? "Shown in your folder" : was;
        if (!res.ok) btn.title = (res.j && res.j.error) || "It couldn't be shown.";
        setTimeout(function () { if (btn.isConnected) btn.textContent = was; }, 4000);
      }, function () { btn.disabled = false; btn.textContent = was; });
  }

  function histTime(v) { return typeof v === "number" ? v : (Date.parse(v) || 0); }
  // Pinned first (newest pin first), then the most recently used: the order the server also uses.
  function histSort(list) {
    return list.map(function (s, i) { return { s: s, i: i }; }).sort(function (a, b) {
      if (!!a.s.pinned !== !!b.s.pinned) return a.s.pinned ? -1 : 1;
      if (a.s.pinned) return histTime(b.s.pinnedAt) - histTime(a.s.pinnedAt) || a.i - b.i;
      return histTime(b.s.updatedAt) - histTime(a.s.updatedAt) || a.i - b.i;
    }).map(function (x) { return x.s; });
  }
  function pinSel(id) { return '[data-pin="' + String(id).replace(/["\\]/g, "\\$&") + '"]'; }

  function pinSession(h, id) {
    if (!h.loaded) return;
    var s = h.sessions.filter(function (x) { return x.id === id; })[0];
    if (!s) return;
    // The list this pin was pressed in: another bot's list, loaded meanwhile, is left alone.
    var my = h.seq;
    var want = !s.pinned;
    var btn = h.listEl.querySelector(pinSel(id));
    if (btn) btn.disabled = true;
    var stillHere = function () { return hist === h && my === h.seq && h.loaded; };
    // Redrawn in place: same filter, same scroll, and the focus back on this pin (the redraw
    // replaced the button), or on the note when the pin is gone, so a keyboard user keeps their place.
    var repaint = function (note) {
      var y = window.scrollY;
      paintHistList(h, note);
      try { window.scrollTo(0, y); } catch { /* best effort */ }
      var again = h.listEl.querySelector(pinSel(id)) || (note ? h.listEl.querySelector(".bz-hist-note") : null);
      if (again && again.focus) again.focus({ preventScroll: true });
    };
    fetch("/api/buzzy/sessions/" + encodeURIComponent(id), {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ pinned: want }),
    })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          if (!r.ok) { var e = new Error("pin"); e.status = r.status; throw e; }
          return j;
        });
      })
      .then(function (j) {
        if (!stillHere()) return;
        var got = j && j.session;
        s.pinned = got && got.pinned != null ? !!got.pinned : want;
        s.pinnedAt = got && got.pinnedAt != null ? got.pinnedAt : (s.pinned ? new Date().toISOString() : null);
        h.sessions = histSort(h.sessions);
        repaint();
      }, function (e) {
        if (!stillHere()) return;
        var status = e && e.status;
        if (status === 404) {
          // Deleted meanwhile (in another tab, or on another computer): it leaves the list.
          h.sessions = h.sessions.filter(function (x) { return x.id !== id; });
          paintHistCats(h);
          repaint("That conversation is no longer there.");
          return;
        }
        repaint(status === 401 ? "You are signed out. Sign in again to pin conversations."
          : "Could not " + (want ? "pin" : "unpin") + " that conversation. Try again.");
      });
  }

  // Delete a conversation for good: two presses, the first arms the button (the shape the
  // recipes' Delete uses). The job, its documents and anything the conversation made
  // survive; only the conversation and what exists only inside it go. Talk is told when
  // the one in front of you goes, so the chat never stays open on a dead session.
  function deleteConversation(h, id, btn) {
    if (!h.loaded) return;
    if (btn.getAttribute("data-sure") !== "1") {
      btn.setAttribute("data-sure", "1");
      btn.textContent = "Delete for good?";
      return;
    }
    var s = h.sessions.filter(function (x) { return x.id === id; })[0];
    if (!s) return;
    var my = h.seq;
    btn.disabled = true;
    var stillHere = function () { return hist === h && my === h.seq && h.loaded; };
    var repaint = function (note) {
      var y = window.scrollY;
      paintHistList(h, note);
      try { window.scrollTo(0, y); } catch { /* best effort */ }
    };
    fetch("/api/buzzy/sessions/" + encodeURIComponent(id), {
      method: "DELETE",
      credentials: "same-origin",
    })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          if (!r.ok) { var e = new Error("delete"); e.status = r.status; throw e; }
          return j;
        });
      })
      .then(function () {
        if (!stillHere()) return;
        h.sessions = h.sessions.filter(function (x) { return x.id !== id; });
        paintHistCats(h);
        repaint("Conversation deleted.");
        if (window.bzSessionDeleted) window.bzSessionDeleted(id);
      }, function (e) {
        if (!stillHere()) return;
        var status = e && e.status;
        if (status === 404) {
          // Gone already (another tab, another computer): it leaves the list.
          h.sessions = h.sessions.filter(function (x) { return x.id !== id; });
          paintHistCats(h);
          repaint("That conversation is no longer there.");
          if (window.bzSessionDeleted) window.bzSessionDeleted(id);
          return;
        }
        btn.disabled = false;
        btn.removeAttribute("data-sure");
        btn.textContent = "Delete";
        repaint(status === 401 ? "You are signed out. Sign in again to delete conversations."
          : "Could not delete that conversation. Try again.");
      });
  }

  // The person switched bots in the left strip: agents.js dresses the page for the bot in use
  // by setting data-bz-agent on <html> (and removing it for BeeZilla). There is no event for
  // that, so watch the attribute and let the row follow.
  if (window.MutationObserver) {
    new window.MutationObserver(function () {
      var h = hist;
      if (!h || current !== "history" || !h.botsEl.isConnected) return;
      var now = histFocusId();
      if (now === h.seen) return;
      h.seen = now;
      setHistBot(h, now);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-bz-agent"] });
  }

  var mountedBoards = null; // what other people share, in Inspiration's panels (open-boards.js)

  // Inspiration's filters stay in sight under the pinned header while you scroll, wherever that leaves
  // enough of the window to see the cards in (owner, 2026-12-23: "those have got to be at the top no
  // matter what"). The header's height changes with the Talk box, the board and the window, so it is
  // measured, as nav.js measures its own. Returns what stops it.
  var FILTER_ROOM = 240;
  function pinFilters(row) {
    var head = document.getElementById("bzHead");
    var root = document.documentElement;
    function measure() {
      var pinned = !!head && getComputedStyle(head).position === "sticky";
      var over = pinned ? Math.round(head.getBoundingClientRect().height) : 0;
      var chrome = parseFloat(getComputedStyle(root).getPropertyValue("--bz-chrome-h")) || 0;
      root.style.setProperty("--bz-head-h", over + "px");
      row.classList.toggle("bz-pinned", window.innerHeight - chrome - over - row.offsetHeight >= FILTER_ROOM);
    }
    var sizes = window.ResizeObserver ? new ResizeObserver(measure) : null;
    if (sizes) { sizes.observe(row); if (head) sizes.observe(head); }
    window.addEventListener("resize", measure);
    measure();
    return function () {
      if (sizes) sizes.disconnect();
      window.removeEventListener("resize", measure);
      root.style.removeProperty("--bz-head-h");
    };
  }

  var TABS = {
    inspiration: function () {
      // Lockdown hides inspiration (roadmap: Private/Lockdown disables it).
      if (window.bzPrivacy && window.bzPrivacy() === "lockdown") {
        pane.innerHTML = '<p class="bz-pane-text">Inspiration is off in Lockdown. Your work is in Library.</p>' +
          '<div class="bz-open-boards"></div>';
        // Changes already sent to you can still be answered in Lockdown.
        if (window.BeeZillaOpenBoards && window.BeeZillaOpenBoards.mount) {
          mountedBoards = window.BeeZillaOpenBoards.mount(pane.querySelector(".bz-open-boards"));
        }
        return;
      }
      if (window.BeeZillaInspiration && window.BeeZillaInspiration.mount) {
        // Tailored by an explicit choice (roadmap phase 5): which kinds of work to see, in all three
        // panels at once. Remembered in this browser; never inferred. Books shows once there is one.
        var KINDS = [["all", "All", "all"], ["photo", "Pictures", "kind-image"], ["video", "Videos", "kind-video"], ["audio", "Music", "kind-audio"],
          ["3d", "3D", "kind-model"], ["document", "Documents", "kind-doc"], ["book", "Books", "kind-book"]];
        var want = store("bz.insp.kind") || "all";
        if (!KINDS.some(function (k) { return k[0] === want; })) want = "all";
        // The filters are first, whatever is under them. Then what waits for an answer (changes sent to
        // you), then From your team, From your history and From the greater community (inspiration.js).
        pane.innerHTML = '<div class="bz-insp-kinds" role="radiogroup" aria-label="Show in Inspiration">' +
          KINDS.map(function (k) {
            return '<button type="button" role="radio" data-kind="' + k[0] + '" data-bz-icon="' + k[2] + '" aria-checked="' + (k[0] === want) + '"' +
              (k[0] === "book" && want !== "book" ? " hidden" : "") + ">" + k[1] + "</button>";
          }).join("") + '</div><div class="bz-open-boards"></div><div class="bz-insp-wall"></div>';
        var row = pane.querySelector(".bz-insp-kinds");
        var page = mounted = window.BeeZillaInspiration.mount(pane.querySelector(".bz-insp-wall"), {
          onPrompt: function (t) { if (window.bzPrompt) window.bzPrompt(t); },
          onBooks: function (any) {
            row.querySelector('[data-kind="book"]').hidden = !any;
            if (!any && want === "book") applyKind("all");
          },
        });
        if (window.BeeZillaOpenBoards && window.BeeZillaOpenBoards.mount) {
          mountedBoards = window.BeeZillaOpenBoards.mount(pane.querySelector(".bz-open-boards"), page.panels);
        }
        var unpin = pinFilters(row);
        var accountChanged = function () { page.refresh(); };   // another team account: other papers
        window.addEventListener("bz:team-account-changed", accountChanged);
        var leave = page.destroy;
        page.destroy = function () {
          unpin();
          window.removeEventListener("bz:team-account-changed", accountChanged);
          leave();
        };
        var applyKind = function (k) {
          want = k;
          store("bz.insp.kind", k);
          row.querySelectorAll("[data-kind]").forEach(function (b) {
            b.setAttribute("aria-checked", b.getAttribute("data-kind") === k ? "true" : "false");
          });
          page.filter(k === "all" ? null : k);
        };
        row.addEventListener("click", function (e) {
          var b = e.target.closest ? e.target.closest("[data-kind]") : null;
          if (b) applyKind(b.getAttribute("data-kind"));
        });
        if (want !== "all") applyKind(want);
        return;
      }
      // Without the wall, finished work still has a home: show recent work.
      if (recent) { recent.classList.remove("bz-parked"); pane.appendChild(recent); }
    },
    history: function () {
      // Past conversations of ONE bot (owner, 2026-12-08: "limited to the bot that you have
      // selected"). The bots sit in a row like the left strip; the server does the filtering
      // (?agent=), already sorted pinned first. Open one to carry on where it stopped.
      pane.innerHTML = '<div class="bz-pane-head"><h2>History<span class="bz-hist-who"></span></h2>' +
        '<button type="button" class="ob-new" data-new="1">New conversation</button></div>' +
        '<div class="bz-hist-bots" role="group" aria-label="Whose conversations to show"></div>' +
        '<div class="bz-hist-cats" role="group" aria-label="Kinds of conversation" hidden></div>' +
        '<div class="bz-chat-drafts"></div>' +
        '<div class="ob-list" aria-live="polite"><p class="ob-empty">Loading…</p></div>';
      pane.querySelector("[data-new]").addEventListener("click", function () {
        var b = document.getElementById("newSessionBtn");
        if (b) b.click();
        try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (_) { /* best effort */ }
      });
      if (hist && hist.off) hist.off();
      var h = {
        botsEl: pane.querySelector(".bz-hist-bots"),
        catsEl: pane.querySelector(".bz-hist-cats"),
        listEl: pane.querySelector(".ob-list"),
        bz: { id: "bzilla", name: "BeeZilla", color: "#FFC107" },
        sel: histFocusId(),   // starts on the bot in use
        seen: histFocusId(),  // the bot Talk last had, so a switch in the left strip is noticed
        cat: "all",
        asking: null,         // the conversation the person is asked about deleting
        sessions: [],
        categories: [],
        failed: false,
        loaded: false,
        seq: 0,
        off: null,
        folderHere: false, // the BeeZilla app on a computer keeps each chat as a file too
      };
      hist = h;
      paintHistBots(h);
      paintHistDrafts(h);
      fetch("/api/buzzy/folder", { credentials: "same-origin" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (fj) {
        if (hist !== h || !fj || !fj.local) return;
        h.folderHere = true;
        Array.prototype.forEach.call(h.listEl.querySelectorAll("[data-folder]"), function (b) { b.hidden = false; });
      }, function () { /* the website: no folder to show */ });
      h.listEl.addEventListener("click", function (e) {
        var pin = e.target.closest ? e.target.closest("[data-pin]") : null;
        if (pin) { pinSession(h, pin.getAttribute("data-pin")); return; }
        var del = e.target.closest ? e.target.closest("[data-del], [data-del-yes], [data-del-again], [data-del-keep]") : null;
        if (del) {
          if (del.hasAttribute("data-del-yes")) deleteAsked(h);
          else if (del.hasAttribute("data-del-keep")) keepAsked(h);
          else askDelete(h, del.getAttribute("data-del") || (h.asking && h.asking.id));
          return;
        }
        var fb = e.target.closest ? e.target.closest("[data-folder]") : null;
        if (fb) { showChatInFolder(fb); return; }
        var b = e.target.closest ? e.target.closest("[data-open]") : null;
        if (!b) return;
        var c = h.sessions.filter(function (s) { return s.id === b.getAttribute("data-open"); })[0];
        if (c && window.bzOpenSession) {
          // Talk moves the board along once the conversation has loaded (openSession):
          // switching it here first drew a reply still on its way in the one being left
          // onto the board of the one being opened.
          window.bzOpenSession(c);
          try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch { /* best effort */ }
        }
      });
      h.botsEl.addEventListener("click", function (e) {
        var b = e.target.closest ? e.target.closest("[data-bot]") : null;
        if (b) { h.picked = true; setHistBot(h, b.getAttribute("data-bot")); }
      });
      h.catsEl.addEventListener("click", function (e) {
        var b = e.target.closest ? e.target.closest("[data-cat]") : null;
        if (!b) return;
        h.cat = b.getAttribute("data-cat");
        if (h.asking && !h.asking.busy) h.asking = null;
        paintHistCats(h);
        paintHistList(h);
      });
      // The agents strip loads after this page: take its bots when it is there, and again
      // whenever the list changes.
      waitForAgents(function (A) {
        if (hist !== h) return;
        var again = function () {
          if (hist !== h) return;
          paintHistBots(h);
          // A bot that was deleted while selected: fall back to the one in use.
          if (h.sel !== "bzilla" && !A.list().some(function (a) { return a.id === h.sel; })) setHistBot(h, histFocusId());
        };
        A.ready.then(function () {
          if (hist !== h) return;
          if (A.get) A.get("bzilla").then(function (b) { if (b && hist === h) { h.bz = b; paintHistBots(h); } });
          // The strip may know who is in use only now.
          h.seen = histFocusId();
          if (h.seen !== h.sel && !h.picked) setHistBot(h, h.seen);
          again();
        });
        window.addEventListener("bz:agents", again);
        h.off = function () { window.removeEventListener("bz:agents", again); };
      });
      loadHist(h);
    },
    recipes: function () {
      // Recipes you made from the whiteboard (select an area → Create recipe), then
      // the ready-made ones. Run one, or put it back on the board to change it.
      pane.innerHTML = '<div class="bz-pane-head"><h2>Recipes</h2>' + link("/buzzy/recipes", "Ready-made recipes") + "</div>" +
        '<p class="ob-section">Yours</p><div class="ob-list ob-mine"><p class="ob-empty">Loading…</p></div>' +
        '<p class="ob-section">Ready-made</p><div class="ob-list ob-ready"></div>';
      var mine = pane.querySelector(".ob-mine"), ready = pane.querySelector(".ob-ready");
      boardRecipes(true).then(function (list) {
        if (!list.length) {
          mine.innerHTML = '<p class="ob-empty">None yet. On the Idea Board, drag a box around your agent.md, skills and output, then choose Create recipe.</p>';
          return;
        }
        mine.innerHTML = list.map(function (rc, i) {
          var steps = (rc.graph && rc.graph.nodes || []).filter(function (n) { return n.kind === "skill"; }).length;
          var card = { kind: "note", title: String(rc.name || "Recipe").slice(0, 120), body: "Recipe: " + steps + " step" + (steps === 1 ? "" : "s") + ". Recipes → Put on board brings back every step." };
          return '<div class="ob-item ob-drag" draggable="true" data-bz-card="' + esc(JSON.stringify(card)) + '"><div class="ob-item-main"><p class="ob-item-title">' + esc(rc.name) + "</p>" +
            '<p class="ob-item-sub">' + steps + " step" + (steps === 1 ? "" : "s") + (/^brc_hive_/.test(rc.id) ? " · from the Hive" : " · made on your Idea Board") + "</p>" +
            '<div class="ob-read" id="obRead' + i + '" hidden></div></div>' +
            '<div class="ob-item-tools"><button type="button" class="ob-go" data-run="' + i + '">Run</button>' +
            '<button type="button" data-read="' + i + '" aria-expanded="false" aria-controls="obRead' + i + '">Read</button>' +
            '<button type="button" data-put="' + i + '">Put on board</button><button type="button" data-del="' + i + '">Delete</button></div></div>';
        }).join("");
        mine.addEventListener("click", function (e) {
          var b = e.target.closest ? e.target.closest("button") : null;
          if (!b) return;
          if (b.hasAttribute("data-read")) { readRecipe(b, list[Number(b.getAttribute("data-read"))]); return; }
          var idx = Number(b.getAttribute("data-run") || b.getAttribute("data-put") || b.getAttribute("data-del"));
          var rc = list[idx];
          if (!rc) return;
          if (b.hasAttribute("data-run") && window.bzRunRecipe) window.bzRunRecipe(rc);
          else if (b.hasAttribute("data-put") && window.bzPutRecipeOnBoard) window.bzPutRecipeOnBoard(rc);
          else if (b.hasAttribute("data-del")) {
            if (b.getAttribute("data-sure") !== "1") { b.setAttribute("data-sure", "1"); b.textContent = "Delete for good?"; return; }
            fetch("/api/buzzy/board-recipes/" + encodeURIComponent(rc.id), { method: "DELETE", credentials: "same-origin" })
              .then(function () { cache.boardRecipes = null; select("recipes"); });
          }
        });
        // Asked for by its address (bzShowRecipe): unfolded, and in sight.
        var at = showRecipe ? list.findIndex(function (rc) { return rc.id === showRecipe; }) : -1;
        showRecipe = "";
        var read = at < 0 ? null : mine.querySelector('[data-read="' + at + '"]');
        if (!read) return;
        readRecipe(read, list[at]);
        var item = read.closest(".ob-item");
        read.focus({ preventScroll: true });
        item.scrollIntoView({ block: "start", behavior: window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      });
      recipes().then(function (list) {
        // #199 / #200 / #201: the configured journeys are startable, not Drops
        // purchases. Each gets ONE Start control here (never a link to the
        // marketplace at /buzzy/recipes), and starting it opens Talk on the job.
        // Every other recipe keeps the ready-made link.
        var byId = {};
        var startable = [];
        var others = [];
        list.forEach(function (rc) {
          if (!rc || !rc.id) return;
          byId[rc.id] = rc;
          if (STARTABLE.indexOf(rc.id) >= 0) startable.push(rc);
          else others.push(rc);
        });
        var startCards = startable.map(function (rc) {
          return '<div class="ob-item ob-start" data-journey="' + esc(rc.id) + '"><span class="ob-item-main"><span class="ob-item-title">' + esc(rc.name || rc.id) + "</span>" +
            '<span class="ob-item-sub" style="display:block">' + esc(rc.outcome || "") + "</span></span>" +
            '<span class="ob-item-tools"><button type="button" class="ob-go" data-start-recipe="' + esc(rc.id) + '">Start</button></span></div>';
        }).join("");
        var links = others.slice(0, 12).map(function (rc) {
          return '<a class="ob-item" href="/buzzy/recipes#' + esc(rc.id) + '"><span class="ob-item-main"><span class="ob-item-title">' + esc(rc.name || rc.id) + "</span>" +
            '<span class="ob-item-sub" style="display:block">' + esc(rc.outcome || "") + "</span></span></a>";
        }).join("");
        ready.innerHTML = (startCards + links) || '<p class="ob-empty">No ready-made recipes on this server.</p>';
        ready.addEventListener("click", function (e) {
          var b = e.target.closest ? e.target.closest("[data-start-recipe]") : null;
          if (!b) return;
          var rc = byId[b.getAttribute("data-start-recipe")];
          if (rc) startRecipe(b, rc);
        });
      });
    },
    library: function () {
      pane.innerHTML = '<div class="bz-pane-head"><h2>Library</h2>' + link("/buzzy/library", "Open the full Library") + "</div>";
      if (recent) { recent.classList.remove("bz-parked"); pane.appendChild(recent); }
    },
    memory: function () {
      // The brain (brain.js): the whole tree, from brain at the core down, A to Z (owner,
      // 2026-11-23). A folder chosen in an agent's panel opens here, at that folder.
      pane.innerHTML = '<div class="bz-pane-head"><h2>Memory</h2>' + link("/buzzy/memory", "Open as a full page") + "</div>" +
        '<div class="bz-brain-mount"><p class="bz-pane-text">Loading your brain…</p></div>';
      var host = pane.querySelector(".bz-brain-mount");
      var mountBrain = function () {
        if (!host.isConnected || current !== "memory") return;
        var B = window.BeeZillaBrain;
        mounted = B.mount(host, { path: B.wanted ? B.wanted() : null });
      };
      if (window.BeeZillaBrain && window.BeeZillaBrain.mount) mountBrain();
      else window.addEventListener("bz:brain-ready", function once() { window.removeEventListener("bz:brain-ready", once); mountBrain(); });
    },
    experts: function () {
      var ex = window.BZ_EXPERTS || [];
      var icons = window.BZ_EXPERT_ICONS || {};
      pane.innerHTML = '<div class="bz-pane-head"><h2>Experts</h2>' + link("/buzzy/experts", "All experts") + "</div>" +
        '<div class="bz-experts">' + ex.map(function (e) {
          return '<a class="bz-expert" href="/buzzy/experts#' + esc(e.id) + '">' +
            '<span class="bz-expert-ico" aria-hidden="true">' + (icons[e.id] || icons.other || "") + "</span>" +
            '<span class="bz-expert-name">' + esc(e.name) + "</span>" +
            '<span class="bz-expert-blurb">' + esc(e.blurb || "") + "</span></a>";
        }).join("") + "</div>";
    },
    // ── Scheduled: what repeats, for the bot you have selected ──────────────────
    // Owner, 2026-12-08: "scheduled tasks. Should be one of the things in the Bizilla menu list next
    // to history and inspiration … you should be able to see all of the things that are recurring
    // that happen for the current bot that you have selected. It should allow you, the same way you
    // can switch through your history, to switch bots right then and there … from Code Monkey, it's
    // recurring instead of from Bizilla." The jobs are the Planner's (scheduled.ts); each knows its
    // bot (migration 0091; none = BeeZilla). The bots row switches whose jobs show, right here; the
    // bot picked on the left is the one it starts on. Pause and Turn back on work here; deleting
    // stays in the Planner, which asks first.
    scheduled: function () {
      pane.innerHTML = '<div class="bz-pane-head"><h2>Scheduled</h2>' + link("/buzzy/planner", "Open the Planner") + "</div>" +
        '<div class="bz-sched-bots" role="radiogroup" aria-label="Whose scheduled tasks"></div>' +
        '<div class="ob-list bz-sched-list" aria-live="polite"><p class="ob-empty">Loading…</p></div>';
      var botsEl = pane.querySelector(".bz-sched-bots"), listEl = pane.querySelector(".bz-sched-list");
      var A = window.BeeZillaAgents;
      var ready = A && A.ready ? Promise.resolve(A.ready).catch(function () { return null; }) : Promise.resolve(null);
      Promise.all([ready, getJSON("/api/buzzy/scheduled")]).then(function (got) {
        if (current !== "scheduled" || !listEl.isConnected) return;
        var j = got[1];
        if (!j || !Array.isArray(j.scheduled)) { listEl.innerHTML = '<p class="ob-empty">Your scheduled tasks couldn’t be loaded. Try again in a moment.</p>'; return; }
        var jobs = j.scheduled;
        var bots = [{ id: "bzilla", name: "BeeZilla" }].concat((A && A.list ? A.list() : []).map(function (a) { return { id: a.id, name: a.name }; }));
        // A job whose bot was removed (it still runs) shows under BeeZilla, never under no one.
        var whose = function (job) {
          return job.agent_id && bots.some(function (b) { return b.id === job.agent_id; }) ? job.agent_id : "bzilla";
        };
        var focus = A && A.focus ? A.focus() : null;
        var start = schedBot || (focus && focus.agent ? focus.agent.id : "bzilla");
        if (start !== "all" && !bots.some(function (b) { return b.id === start; })) start = "bzilla";
        function paintBots(pick) {
          botsEl.innerHTML = "";
          bots.concat([{ id: "all", name: "All bots" }]).forEach(function (b) {
            var n = b.id === "all" ? jobs.length : jobs.filter(function (x) { return whose(x) === b.id; }).length;
            var chip = document.createElement("button");
            chip.type = "button";
            chip.className = "bz-sched-bot" + (b.id === pick ? " on" : "");
            chip.setAttribute("role", "radio");
            chip.setAttribute("aria-checked", b.id === pick ? "true" : "false");
            chip.setAttribute("data-bot", b.id);
            chip.setAttribute("aria-label", b.name + ": " + n + (n === 1 ? " scheduled task" : " scheduled tasks"));
            if (b.id !== "all" && A && A.faces) {
              var face = A.faces([{ id: b.id, name: b.name }], 22);
              if (face) chip.appendChild(face);
            }
            var label = document.createElement("span");
            label.textContent = b.name;
            chip.appendChild(label);
            var count = document.createElement("span");
            count.className = "bz-sched-count";
            count.textContent = String(n);
            chip.appendChild(count);
            botsEl.appendChild(chip);
          });
          if (A && A.fillFaces) A.fillFaces(botsEl);
        }
        function paintList(pick) {
          var mine = pick === "all" ? jobs : jobs.filter(function (x) { return whose(x) === pick; });
          var who = pick === "all" ? null : bots.filter(function (b) { return b.id === pick; })[0];
          if (!mine.length) {
            listEl.innerHTML = '<p class="ob-empty"></p>';
            listEl.querySelector(".ob-empty").textContent = who
              ? "Nothing repeats for " + who.name + " yet. Ask " + who.name + " something like “every Monday at 9, sum up my week”."
              : "Nothing repeats yet. Ask a bot something like “every Monday at 9, sum up my week”.";
            return;
          }
          listEl.innerHTML = mine.map(function (x, i) {
            var when = schedCadence(x);
            var next = x.enabled ? schedWhen(x.next_run_at, x.time_zone) : "";
            var bot = bots.filter(function (b) { return b.id === whose(x); })[0];
            var card = { kind: "note", title: String(x.name || "Scheduled task").slice(0, 120), body: (when + " — " + String(x.prompt || "")).slice(0, 600) };
            return '<div class="ob-item ob-drag bz-sched-item' + (x.enabled ? "" : " bz-sched-off") + '" draggable="true" data-bz-card="' + esc(JSON.stringify(card)) + '">' +
              '<div class="ob-item-main"><p class="ob-item-title">' + esc(x.name || "Scheduled task") + "</p>" +
              '<p class="ob-item-sub">' + esc(when) + (x.enabled ? (next ? " · next " + esc(next) : "") : " · Paused") + "</p>" +
              '<p class="ob-item-sub bz-sched-what">' + esc(String(x.prompt || "").slice(0, 220)) + "</p>" +
              '<p class="ob-item-sub">' + esc(schedLast(x.last_result)) + (pick === "all" && bot ? " · " + esc(bot.name) : "") + "</p></div>" +
              '<div class="ob-item-tools"><button type="button" class="ob-go" data-toggle="' + i + '">' + (x.enabled ? "Pause" : "Turn back on") + "</button></div></div>";
          }).join("");
          listEl.querySelectorAll("[data-toggle]").forEach(function (btn) {
            btn.addEventListener("click", function () {
              var x = mine[Number(btn.getAttribute("data-toggle"))];
              if (!x || btn.disabled) return;
              btn.disabled = true;
              fetch("/api/buzzy/scheduled/" + encodeURIComponent(x.id), {
                method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ enabled: !x.enabled }),
              }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok && b && b.ok !== false, b: b }; }); })
                .then(function (res) {
                  btn.disabled = false;
                  if (!res.ok) { btn.title = (res.b && res.b.error) || "That didn’t change. Try again."; return; }
                  x.enabled = !x.enabled;
                  if (res.b && res.b.job && res.b.job.nextRunAt !== undefined) x.next_run_at = res.b.job.nextRunAt;
                  paintBots(schedBot || pick);
                  paintList(schedBot || pick);
                }, function () { btn.disabled = false; });
            });
          });
        }
        function show(pick) {
          schedBot = pick;
          paintBots(pick);
          paintList(pick);
        }
        botsEl.addEventListener("click", function (e) {
          var b = e.target.closest ? e.target.closest("[data-bot]") : null;
          if (b) show(b.getAttribute("data-bot"));
        });
        // Arrow keys move between the bots, like the tabs above.
        botsEl.addEventListener("keydown", function (e) {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          var all = Array.prototype.slice.call(botsEl.querySelectorAll("[data-bot]"));
          var at = all.findIndex(function (b) { return b === document.activeElement; });
          var next = all[(Math.max(0, at) + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length];
          if (!next) return;
          e.preventDefault();
          show(next.getAttribute("data-bot"));
          var again = botsEl.querySelector('[data-bot="' + next.getAttribute("data-bot") + '"]');
          if (again) again.focus();
        });
        show(start);
      }).catch(function () {
        if (current === "scheduled" && listEl.isConnected) listEl.innerHTML = '<p class="ob-empty">Your scheduled tasks couldn\u2019t be loaded. Try again in a moment.</p>';
      });
    },
  };

  // ── Which page is under the header ─────────────────────────────────────
  // The header (search, places) is on every page; the first six places open in
  // Talk's own page, under the row. From any other page they go to Talk first.
  function pathNow() {
    var key = window.BeeZillaShell && window.BeeZillaShell.currentKey;
    return String(key || location.pathname).replace(/[?#].*$/, "").replace(/\.html$/, "").replace(/\/+$/, "");
  }
  function onTalk() { return /^\/buzzy(\/talk)?$/.test(pathNow()); }
  // A full page that belongs to one of the places lights that place up.
  var PAGE_PLACE = {
    library: "library", memory: "memory", remember: "memory", experts: "experts", recipes: "recipes",
    sketch: "sketch", studio: "studio", capabilities: "capabilities", wallet: "wallet", upload: "publish",
    // Orchestrate joined the row with CR-3 but not this map, so the row went dark on it.
    orchestrate: "orchestrate",
    // CR-48: the Planner is a full page in the row too.
    planner: "planner",
    // The Hive has its place in the row (issue #874).
    hive: "hive",
  };
  var places = document.querySelector("#bzPlaces .bz-places");
  function paintPlaces() {
    var talk = onTalk();
    var here = talk ? "" : (PAGE_PLACE[pathNow().split("/")[2] || ""] || "");
    var first = null;
    tabs.querySelectorAll("[data-tab]").forEach(function (b) {
      var name = b.getAttribute("data-tab");
      var on = talk && name === current;
      b.classList.toggle("on", on);
      b.classList.toggle("here", !talk && name === here);
      b.setAttribute("aria-selected", on ? "true" : "false");
      if (!talk && name === here) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
      b.tabIndex = on || (!talk && name === here) ? 0 : -1;
      if (!first) first = b;
    });
    // Away from Talk with no place of its own lit, the row still takes Tab once.
    if (!talk && first && !tabs.querySelector('[data-tab][tabindex="0"]')) first.tabIndex = 0;
    if (places) {
      places.querySelectorAll("a[data-place]").forEach(function (a) {
        var on = a.getAttribute("data-place") === here;
        a.classList.toggle("on", on);
        if (on) a.setAttribute("aria-current", "page");
        else a.removeAttribute("aria-current");
      });
    }
  }
  window.addEventListener("bz:page", paintPlaces);
  window.addEventListener("popstate", function () { setTimeout(paintPlaces, 0); });

  function select(name) {
    if (!TABS[name]) name = "inspiration";
    if (mounted && mounted.destroy) { try { mounted.destroy(); } catch (_) { /* nothing to do */ } }
    mounted = null;
    if (mountedBoards && mountedBoards.destroy) { try { mountedBoards.destroy(); } catch (_) { /* nothing to do */ } }
    mountedBoards = null;
    if (hist && hist.off) hist.off();
    hist = null;
    parkRecent();
    pane.innerHTML = "";
    current = name;
    repickPlaceholder();
    store("bz.browse.tab", name);
    paintPlaces();
    TABS[name]();
  }
  // A place chosen from another page: go to Talk (its page is kept), then open it.
  function choose(name) {
    if (!onTalk() && window.BeeZillaShell && window.BeeZillaShell.go) {
      Promise.resolve(window.BeeZillaShell.go("/buzzy/talk")).then(function () {
        select(name);
        paintPlaces();
      });
      return;
    }
    select(name);
  }

  tabs.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-tab]") : null;
    if (b) choose(b.getAttribute("data-tab"));
  });
  tabs.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    // Only the tabs in sight: the others are under More (places.js).
    var all = Array.prototype.slice.call(tabs.querySelectorAll("[data-tab]")).filter(function (b) { return !b.hidden; });
    var at = all.findIndex(function (b) { return b === document.activeElement; });
    if (at < 0) at = all.findIndex(function (b) { return b.getAttribute("data-tab") === current; });
    var next = all[(at + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length];
    if (!next) return;
    if (onTalk()) select(next.getAttribute("data-tab"));
    next.focus();
  });

  window.bzBrowseSelect = function (name) { choose(name); };
  /** Unfold a recipe where it stands, every step in its order, or fold it again. */
  function readRecipe(btn, rc) {
    var box = document.getElementById(btn.getAttribute("aria-controls"));
    if (!box || !rc) return;
    var open = box.hidden;
    if (open && !box.innerHTML) {
      var nodes = (rc.graph && rc.graph.nodes) || [], n = 0;
      (rc.order || []).map(function (id) { return nodes.filter(function (x) { return x.id === id; })[0]; }).concat(rc.order ? [] : nodes).forEach(function (x) {
        if (!x) return;
        var head = x.kind === "skill" ? "Step " + (n += 1) + ": " + (x.title || "") : x.kind === "output" ? "What comes out: " + (x.title || "") : x.kind === "agent" ? "How to work" : x.title || "Note";
        box.innerHTML += "<h4>" + esc(head) + "</h4>" + (x.body ? "<p>" + esc(x.body) + "</p>" : "");
      });
    }
    box.hidden = !open;
    btn.textContent = open ? "Close" : "Read";
    btn.setAttribute("aria-expanded", String(open));
  }
  // /buzzy/talk?recipe=<id>: where the Hive page and BeeZilla's replies send somebody who got a recipe.
  window.bzShowRecipe = function (id) { showRecipe = String(id || ""); closeSearch(); choose("recipes"); };
  window.addEventListener("bz:chat-drafts", function () {
    if (current === "history" && hist) paintHistDrafts(hist);
  });

  // The bee in the corner (nav.js) brings you to the top page: a search or a web page
  // you were reading is put away, the QR code closes, and Inspiration is under the row
  // again, as on a fresh visit. Only called once Talk is the page showing.
  window.bzBrowseHome = function () {
    // The share window stands in for the old QR popover: going home closes it.
    if (window.BeeZillaPageShare) window.BeeZillaPageShare.close();
    readSeq++;            // a page still being fetched must not open itself afterwards
    closeSearch();        // also hides the reader and brings the row and its pane back
    // Already on a mounted Inspiration wall: leave it, rather than rebuild it for nothing.
    if (current === "inspiration" && mounted) paintPlaces();
    else select("inspiration");
  };

  // A privacy change can hide or show the wall.
  window.addEventListener("bz:privacy", function () { if (current === "inspiration") select("inspiration"); });

  // Every visit opens on Inspiration (owner, 2026-11-20: "The tab in question should
  // be Inspiration by default"). The last place you chose is no longer reopened.
  select("inspiration");
  var recipeAsked = null;
  try { recipeAsked = onTalk() ? new URLSearchParams(location.search).get("recipe") : null; } catch (_) { /* old browsers */ }
  if (recipeAsked) {
    try { history.replaceState(history.state, "", "/buzzy/talk"); } catch (_) { /* best effort */ }
    window.bzShowRecipe(recipeAsked);
  }
  window.addEventListener("load", function () {
    if (current === "inspiration" && !mounted && window.BeeZillaInspiration) select("inspiration");
  });

  // ── QR code: asks first, then draws the shared page's code in the window ──
  var qrBtn = $("bzQr");
  if (qrBtn) qrBtn.addEventListener("click", function (e) { e.stopPropagation(); askToShare("qr"); });

  // ── Back to top ────────────────────────────────────────────────────────
  var top = document.createElement("button");
  top.type = "button";
  // Talk's own, styled from the header's copy of Talk's sheets on every page (bz-talk-own).
  top.className = "bz-totop bz-talk-own";
  top.setAttribute("aria-label", "Back to top");
  top.title = "Back to top";
  top.setAttribute("data-bz-icon", "up");
  top.addEventListener("click", function () {
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  });
  document.body.appendChild(top);
  function toggleTop() { top.classList.toggle("on", window.scrollY > 600); }
  window.addEventListener("scroll", toggleTop, { passive: true });
  toggleTop();
})();
