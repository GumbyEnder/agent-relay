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
  var STARTABLE = ["quote-comparison", "overdue-reminder", "customer-proposal", "team-handover", "meeting-capture", "research-brief"];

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
      var chosen = all[all.length - 1];
      for (var i = 0; i < all.length; i++) {
        if (ctx.measureText(all[i]).width <= room) { chosen = all[i]; break; }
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

  // ── Icons: one glyph per kind, in the reference's colours ─────────────
  var ICON = {
    word: '<span class="bz-ico bz-ico-word" aria-hidden="true">W</span>',
    sheet: '<span class="bz-ico bz-ico-sheet" aria-hidden="true">E</span>',
    slides: '<span class="bz-ico bz-ico-slides" aria-hidden="true">P</span>',
    pdf: '<span class="bz-ico bz-ico-pdf" aria-hidden="true">PDF</span>',
    image: '<span class="bz-ico bz-ico-image" aria-hidden="true">&#9638;</span>',
    track: '<span class="bz-ico bz-ico-track" aria-hidden="true">&#9835;</span>',
    model: '<span class="bz-ico bz-ico-model" aria-hidden="true">&#9671;</span>',
    file: '<span class="bz-ico bz-ico-file" aria-hidden="true">&#128206;</span>',
    work: '<span class="bz-ico bz-ico-work" aria-hidden="true">&#9673;</span>',
    chat: '<span class="bz-ico bz-ico-chat" aria-hidden="true">&#8230;</span>',
    skill: '<svg class="bz-ico bz-ico-skill" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 2l1.8 5.2L16 9l-5.2 1.8L9 16l-1.8-5.2L2 9l5.2-1.8zM18 12l1 3 3 1-3 1-1 3-1-3-3-1 3-1z"/></svg>',
    recipe: '<span class="bz-ico bz-ico-recipe" aria-hidden="true"><i></i><i></i><i></i></span>',
    web: '<span class="bz-ico bz-ico-web" aria-hidden="true">&#8599;</span>',
  };

  function fileKind(name, type) {
    var n = String(name || "").toLowerCase(), t = String(type || "").toLowerCase();
    if (/^image\//.test(t) || /\.(png|jpe?g|gif|webp|svg)$/.test(n)) return { icon: "image", label: "Image" };
    if (/^audio\//.test(t) || /\.(mp3|wav|m4a|ogg)$/.test(n)) return { icon: "track", label: "Track" };
    if (/\.(glb|gltf|obj|usdz)$/.test(n) || /model\//.test(t)) return { icon: "model", label: "3D model" };
    if (/\.(xlsx?|csv)$/.test(n) || /sheet|csv/.test(t)) return { icon: "sheet", label: "Spreadsheet" };
    if (/\.(pptx?|key)$/.test(n) || /presentation/.test(t)) return { icon: "slides", label: "Presentation" };
    if (/\.pdf$/.test(n) || /pdf/.test(t)) return { icon: "pdf", label: "PDF" };
    if (/\.(docx?|md|txt|rtf)$/.test(n) || /word|text\//.test(t)) return { icon: "word", label: "Document" };
    return { icon: "file", label: "File" };
  }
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
  var filter = store("bz.search.filter") || "all";
  var seq = 0;

  function contains(hay, q) { return String(hay || "").toLowerCase().indexOf(q) >= 0; }

  function run(q) {
    var my = ++seq;
    var url = asUrl(q);
    var ql = q.toLowerCase();
    var webItem = url ? [{ group: "all", icon: "web", title: "Open " + url.replace(/^https?:\/\//, "").replace(/\/$/, ""), type: "Web page · read it here", reader: url }] : [];
    if (q.length < 2) { show(webItem, q); return; }
    Promise.all([
      getJSON("/api/buzzy/search?q=" + encodeURIComponent(q)),
      files(),
      recipes(),
      boardRecipes(),
    ]).then(function (r) {
      if (my !== seq) return; // a newer keystroke won
      var s = r[0] || {};
      var list = webItem.slice();
      (s.documents || []).forEach(function (d) {
        var k = docKind(d.type);
        list.push({ group: "documents", icon: k.icon, title: d.title || "Untitled document", type: k.label,
          sub: d.snippet || "", href: "/buzzy/library?job=" + encodeURIComponent(d.job_id || d.jobId || d.id) });
      });
      // Saved pictures, music, 3D and files, found by their search words (45+ per file,
      // written when the file was saved), so "house" finds the house picture.
      var seenAsset = {};
      (s.assets || []).forEach(function (a) {
        seenAsset[a.id] = 1;
        var media = a.kind === "picture" ? "pictures" : a.kind === "music" ? "music" : a.kind === "3d" ? "models" : "documents";
        var k = fileKind(a.filename, a.contentType);
        list.push({ group: media, media: a.kind, icon: k.icon, title: a.description || a.filename || "File", type: k.label,
          sub: a.description ? a.filename : "", href: a.url, url: a.url, contentType: a.contentType, name: a.filename, external: true });
      });
      (r[1] || []).filter(function (f) { return !seenAsset[f.id] && contains(f.filename || f.rel_path, ql); }).slice(0, 12).forEach(function (f) {
        var k = fileKind(f.filename || f.rel_path, f.content_type);
        var media = /^image\//.test(f.content_type || "") ? "pictures" : /^audio\//.test(f.content_type || "") ? "music" : /gltf|glb/.test(f.content_type || "") ? "models" : "documents";
        list.push({ group: media, media: media === "pictures" ? "picture" : media === "music" ? "music" : media === "models" ? "3d" : "", icon: k.icon,
          title: f.filename || f.rel_path || "File", type: k.label, sub: f.job_title ? "In " + f.job_title : "",
          href: "/api/buzzy/assets/" + encodeURIComponent(f.id), url: "/api/buzzy/assets/" + encodeURIComponent(f.id),
          contentType: f.content_type, name: f.filename, external: true });
      });
      (s.jobs || []).forEach(function (j) {
        list.push({ group: "documents", icon: "work", title: j.title || "Untitled work", type: "Work",
          sub: [j.companyName, j.status].filter(Boolean).join(" · "), href: "/buzzy/project?job=" + encodeURIComponent(j.id) });
      });
      (s.sessions || []).forEach(function (c) {
        list.push({ group: "documents", icon: "chat", title: c.title || "Untitled chat", type: "Chat",
          sub: c.companyName || "", session: c });
      });
      skills().filter(function (x) { return contains(x.skill, ql) || contains(x.expert.name, ql); }).slice(0, 12).forEach(function (x) {
        list.push({ group: "skills", icon: "skill", title: x.skill, type: "Skill · " + x.expert.name,
          prompt: "I need help with " + x.skill.charAt(0).toLowerCase() + x.skill.slice(1) });
      });
      (r[3] || []).filter(function (rc) { return contains(rc.name, ql) || contains(rc.instructions, ql); }).slice(0, 12).forEach(function (rc) {
        list.push({ group: "recipes", icon: "recipe", title: rc.name, type: "Your recipe", sub: "From your Idea Board", boardRecipe: rc });
      });
      (r[2] || []).filter(function (rc) { return contains(rc.name, ql) || contains(rc.outcome, ql); }).slice(0, 12).forEach(function (rc) {
        list.push({ group: "recipes", icon: "recipe", title: rc.name || rc.id, type: "Recipe",
          sub: rc.outcome || "", href: "/buzzy/recipes#" + encodeURIComponent(rc.id) });
      });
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
        : "Nothing of yours matches “" + esc(q) + "”" + (filter === "all" ? "." : " in " + ({ pictures: "pictures", music: "music", models: "3D", documents: "documents", skills: "skills", recipes: "recipes" }[filter] || filter) + ".")) + "</p>";
      return;
    }
    var pics = visible.filter(function (it) { return it.media === "picture"; });
    var tracks = visible.filter(function (it) { return it.media === "music"; });
    var rest = visible.filter(function (it) { return it.media !== "picture" && it.media !== "music"; });
    var html = "";
    if (pics.length) {
      html += '<div class="bz-media-row">' + pics.map(function (it) {
        var i = list.indexOf(it);
        return '<a class="bz-hit-img" draggable="true" data-i="' + i + '" href="' + esc(it.href) + '" target="_blank" rel="noopener noreferrer" title="' + esc(it.title) + '">' +
          '<img src="' + esc(it.url) + '" alt="' + esc(it.title) + '" loading="lazy" draggable="false" />' +
          '<span class="bz-hit-cap">' + esc(it.title) + "</span>" +
          '<span class="bz-hit-tools"><button type="button" data-board="' + i + '">Add to board</button></span></a>';
      }).join("") + "</div>";
    }
    tracks.forEach(function (it) {
      var i = list.indexOf(it);
      html += '<div class="bz-hit-track" draggable="true" data-i="' + i + '"><span class="bz-hit-title">' + esc(it.title) + "</span>" +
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
      return "<" + tag + ' class="bz-result" draggable="true" data-i="' + i + '"' + attrs + ">" +
        (ICON[it.icon] || ICON.file) +
        '<span class="bz-result-text"><span class="bz-result-title">' + esc(it.title) + "</span>" +
        '<span class="bz-result-type">' + esc(it.type) + (it.sub ? " · " + esc(it.sub) : "") + "</span></span></" + tag + ">";
    }).join("");
    grid.innerHTML = html;
    // Music always shows its sound.
    grid.querySelectorAll("[data-wave]").forEach(function (slot) {
      var it = list[Number(slot.getAttribute("data-wave"))];
      if (it && window.BeeZillaWave) slot.appendChild(window.BeeZillaWave.player(it.url, { title: it.title }));
    });
  }

  // A result as a whiteboard card (drag it onto the board, or press Add to board).
  function asCard(it) {
    var kind = it.media === "picture" ? "image" : it.media === "music" ? "track" : it.media === "3d" ? "model" :
      it.group === "skills" ? "skill" : it.icon === "word" ? "document" : it.icon === "sheet" ? "sheet" : it.icon === "pdf" ? "pdf" : "file";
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
    var counts = { all: items.length, pictures: 0, music: 0, models: 0, documents: 0, skills: 0, recipes: 0 };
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
    seq++;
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
  results.querySelectorAll(".bz-chips [data-f]").forEach(function (b) {
    b.addEventListener("click", function () {
      filter = b.getAttribute("data-f");
      store("bz.search.filter", filter);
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
  // History shows everything again once, after "Show everything" (the next look filters again).
  var historyAll = false;

  function parkRecent() {
    // Recent work belongs to Library; elsewhere it waits, hidden, in Talk's own page
    // (not the header, which every page shows), so talk.html's own code (which
    // repaints it) keeps working.
    var home = (pane && pane.parentNode) || root;
    if (recent && recent.parentNode !== home) { home.appendChild(recent); }
    if (recent) recent.classList.add("bz-parked");
  }

  function link(href, label) {
    return '<a class="bz-pane-link" href="' + esc(href) + '">' + esc(label) + " &rarr;</a>";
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

  var mountedBoards = null; // Open boards above the wall (open-boards.js)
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
        // Tailored by an explicit choice (roadmap phase 5): which kinds of finished
        // work the owner wants to see. Remembered in this browser; never inferred.
        var KINDS = [["all", "All"], ["photo", "Pictures"], ["video", "Videos"], ["audio", "Music"], ["3d", "3D"], ["document", "Documents"]];
        var want = store("bz.insp.kind") || "all";
        if (!KINDS.some(function (k) { return k[0] === want; })) want = "all";
        // Open boards first (changes sent to you, opportunities, shared boards), then the
        // wall's own kind buttons right above the wall they filter.
        pane.innerHTML = '<div class="bz-open-boards"></div><div class="bz-insp-kinds" role="radiogroup" aria-label="Show in Inspiration">' +
          KINDS.map(function (k) {
            return '<button type="button" role="radio" data-kind="' + k[0] + '" aria-checked="' + (k[0] === want) + '">' + k[1] + "</button>";
          }).join("") + '</div><div class="bz-insp-wall"></div>';
        if (window.BeeZillaOpenBoards && window.BeeZillaOpenBoards.mount) {
          mountedBoards = window.BeeZillaOpenBoards.mount(pane.querySelector(".bz-open-boards"));
        }
        mounted = window.BeeZillaInspiration.mount(pane.querySelector(".bz-insp-wall"), {
          onPrompt: function (t) { if (window.bzPrompt) window.bzPrompt(t); },
        });
        var applyKind = function (k) {
          want = k;
          store("bz.insp.kind", k);
          pane.querySelectorAll(".bz-insp-kinds [data-kind]").forEach(function (b) {
            b.setAttribute("aria-checked", b.getAttribute("data-kind") === k ? "true" : "false");
          });
          if (mounted && mounted.filter) mounted.filter(k === "all" ? null : k);
        };
        pane.querySelector(".bz-insp-kinds").addEventListener("click", function (e) {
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
      // Past conversations, newest first (owner: "History can move down to where
      // library, memory, and experts is"). Open one to carry on where it stopped.
      pane.innerHTML = '<div class="bz-pane-head"><h2>History</h2>' +
        '<button type="button" class="ob-new" data-new="1">New conversation</button></div><div class="bz-chat-drafts"></div><div class="ob-list" aria-live="polite"><p class="ob-empty">Loading…</p></div>';
      if (window.bzAppendChatDrafts) window.bzAppendChatDrafts(pane.querySelector(".bz-chat-drafts"));
      var listEl = pane.querySelector(".ob-list");
      pane.querySelector("[data-new]").addEventListener("click", function () {
        var b = document.getElementById("newSessionBtn");
        if (b) b.click();
        try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (_) { /* best effort */ }
      });
      getJSON("/api/buzzy/sessions").then(function (j) {
        var sessions = (j && Array.isArray(j.sessions)) ? j.sessions : [];
        // Talking to one of your agents: its conversations first, the rest one press away (owner,
        // 2026-11-23: "If you click a bot, it'll give you a list of recent sessions related to
        // that bot under history").
        var focus = window.BeeZillaAgents && window.BeeZillaAgents.focus ? window.BeeZillaAgents.focus() : null;
        var who = focus && focus.agent;
        if (who && !historyAll) {
          // Its own conversations, and the ones it spoke in when another bot asked it or it asked
          // another (agentTalk.ts: `faces` names everyone who spoke).
          var theirs = sessions.filter(function (c) {
            return c.agentId === who.id || (Array.isArray(c.faces) && c.faces.some(function (f) { return f && f.id === who.id; }));
          });
          var chip = document.createElement("div");
          chip.className = "ob-filter";
          chip.innerHTML = '<span>Conversations with <b></b></span><button type="button" data-all="1">Show everything</button>';
          chip.querySelector("b").textContent = who.name;
          listEl.parentNode.insertBefore(chip, listEl);
          chip.querySelector("[data-all]").addEventListener("click", function () { historyAll = true; select("history"); });
          sessions = theirs;
          if (!sessions.length) { listEl.innerHTML = '<p class="ob-empty"></p>'; listEl.querySelector(".ob-empty").textContent = "No conversations with " + who.name + " yet. Press Talk to " + who.name + " at the top to start one."; return; }
        }
        historyAll = false;
        if (!sessions.length) { listEl.innerHTML = '<p class="ob-empty">Nothing yet. Talk to BeeZilla and your conversations collect here.</p>'; return; }
        listEl.innerHTML = sessions.slice(0, 60).map(function (c, i) {
          var n = c.messageCount != null ? c.messageCount + " message" + (c.messageCount === 1 ? "" : "s") : "";
          // Drag a conversation onto the Idea Board: it lands as a note with its gist.
          var card = { kind: "note", title: String(c.title || "Conversation").slice(0, 120), body: String(c.summary || n || "").slice(0, 600) };
          // A conversation where bots talked to each other shows their faces (agents.js draws them).
          var faces = Array.isArray(c.faces) && c.faces.length > 1
            ? '<span class="ob-faces" data-bz-px="22" data-bz-faces="' + esc(JSON.stringify(c.faces)) + '"></span>'
            : "";
          return '<div class="ob-item ob-drag" draggable="true" data-bz-card="' + esc(JSON.stringify(card)) + '"><div class="ob-item-main"><p class="ob-item-title">' + faces + esc(c.title || "Untitled conversation") + "</p>" +
            '<p class="ob-item-sub">' + esc(c.summary || n) + "</p></div>" +
            '<div class="ob-item-tools"><button type="button" class="ob-go" data-open="' + i + '">Open</button></div></div>';
        }).join("");
        if (window.BeeZillaAgents && window.BeeZillaAgents.fillFaces) window.BeeZillaAgents.fillFaces(listEl);
        listEl.addEventListener("click", function (e) {
          var b = e.target.closest ? e.target.closest("[data-open]") : null;
          if (!b) return;
          var c = sessions[Number(b.getAttribute("data-open"))];
          if (c && window.bzOpenSession) {
            // Talk moves the board along once the conversation has loaded (openSession):
            // switching it here first drew a reply still on its way in the one being left
            // onto the board of the one being opened.
            window.bzOpenSession(c);
            try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (_) { /* best effort */ }
          }
        });
      });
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
            '<p class="ob-item-sub">' + steps + " step" + (steps === 1 ? "" : "s") + " · made on your Idea Board</p></div>" +
            '<div class="ob-item-tools"><button type="button" class="ob-go" data-run="' + i + '">Run</button>' +
            '<button type="button" data-put="' + i + '">Put on board</button><button type="button" data-del="' + i + '">Delete</button></div></div>';
        }).join("");
        mine.addEventListener("click", function (e) {
          var b = e.target.closest ? e.target.closest("button") : null;
          if (!b) return;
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
    parkRecent();
    pane.innerHTML = "";
    current = name;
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
    var all = Array.prototype.slice.call(tabs.querySelectorAll("[data-tab]"));
    var at = all.findIndex(function (b) { return b === document.activeElement; });
    if (at < 0) at = all.findIndex(function (b) { return b.getAttribute("data-tab") === current; });
    var next = all[(at + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length];
    if (!next) return;
    if (onTalk()) select(next.getAttribute("data-tab"));
    next.focus();
  });

  window.bzBrowseSelect = function (name) { choose(name); };
  window.addEventListener("bz:chat-drafts", function () {
    var drafts = current === "history" && pane.querySelector(".bz-chat-drafts");
    if (drafts && window.bzAppendChatDrafts) window.bzAppendChatDrafts(drafts);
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
  top.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7.6l-7.1 7.1 1.4 1.4L12 10.4l5.7 5.7 1.4-1.4z"/></svg>';
  top.addEventListener("click", function () {
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  });
  document.body.appendChild(top);
  function toggleTop() { top.classList.toggle("on", window.scrollY > 600); }
  window.addEventListener("scroll", toggleTop, { passive: true });
  toggleTop();
})();
