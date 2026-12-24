/**
 * The brain: the Memory tab's folder tree (and the full Memory page's).
 *
 * Owner, 2026-11-23: "whenever somebody clicks a folder, they should also see a /brain at the
 * very core, which they can breadcrumb back to. When they breadcrumb back to it, it shows them
 * their memories. Their memories are stored in a structured folder tree that goes from A to Z…
 * At the core, it'll be like, instead of /C, it'll be like brain." And: "using colors and
 * shapes to help ground people's thinking and where they are in the greater tree of
 * knowledge… The abstractions are useful for quick mental shortcuts, but you need to be able to
 * just understand it logically, step by step as well, everything."
 *
 * So the Memory tab is a plain explorer, the way a computer shows its drive:
 *  - a breadcrumb that always starts at "brain" (press any part to go back up to it), and the
 *    folder's full address under its name (brain/knowledge/programming), to read or copy;
 *  - the whole tree down the left, A to Z at every level, each branch in its own colour and
 *    shape (brain a pink hexagon, knowledge a blue circle, systems a teal square, assets a
 *    violet triangle) wherever it appears;
 *  - on the right, the folder's contents as a tree you open in place, the way a computer's
 *    folder window does: its folders first (the arrow opens one right there, its name goes into
 *    it), then what is filed in it — memories, conversations, files — each opening in place to
 *    show what it holds and what you can do with it. At brain itself: the three branches, open,
 *    with their folders (owner, 2026-12-02: "the memory tree needs to be kind of like a file
 *    folder for Windows, not showing, okay, your memory's newest first… the goal with memory is
 *    to be your organizational tree"). Conversations show where they are filed, nowhere else
 *    ("if sessions are saved in the system somewhere, they should show in the memory knowledge
 *    base. But beyond that, not really");
 *  - in a folder: who works there (the bots that work in it most).
 * The person is in charge of it (owner: "Mac abstracts everything. Windows gives you full
 * control"): they can move a memory, conversation, file or recipe to another folder (the tidy
 * then leaves it there), hand it back to the tidy, make folders and remove empty ones, and tidy
 * now. Everything can be dragged to the Idea Board. Dialogs close only with Esc or their X.
 *
 * The server side is src/lib/buzzy/brain.ts (/api/buzzy/brain); the colours and shapes come
 * from src/lib/buzzy/brainMap.ts (scripts/test-brain.ts checks the copy below matches).
 *
 * window.BeeZillaBrain:
 *   mount(el, { path }) → { open(path), reload(), destroy() }   an explorer in `el`
 *   show(path)        open the Memory tab at a folder (Talk's places row), or the open explorer
 *   want(path)        the folder the next explorer opens at
 */
(function () {
  "use strict";
  if (window.BeeZillaBrain) return;

  var API = "/api/buzzy/brain";
  // brainMap.ts: ROOT and BRANCHES. A folder keeps its branch's colour and shape everywhere.
  var BRANCH = {
    brain: { color: "#F472B6", shape: "hexagon", label: "brain" },
    knowledge: { color: "#4DA3FF", shape: "circle", label: "knowledge" },
    systems: { color: "#2DD4BF", shape: "square", label: "systems" },
    assets: { color: "#A78BFA", shape: "triangle", label: "assets" },
  };
  var NOTES = {
    "": "Everything BeeZilla and your agents keep, in one tree: what they learned, how they work, and the files they made.",
    knowledge: "What you and your agents have learned: decisions, facts and conversations, filed by subject.",
    systems: "How the work gets done: your bots (each with its agent.md and picture), the skills they use, and your recipes.",
    assets: "Pictures, videos, music and files to use again, so nothing is made twice.",
    "systems/bots": "One folder per bot: its agent.md (who it is, its job, where it works) and its picture.",
    "systems/skills": "Skills belong to no bot. They are filed by what they are useful for, and any of your agents can use them.",
    "systems/recipes": "Recipes you made on the Idea Board: chains of skills you can run again.",
  };
  var wanted = null;
  var wantedItem = null;
  var wantedAt = 0; // when wantedItem was asked for: after 15 s it is stale and a later visit ignores it
  var live = [];

  // The page's pinned bars (nav.js: the name row, and the Talk/search/places bar under it) cover
  // whatever scrolls beneath them, so a row only counts as in view below them.
  function pinnedHeight() {
    var px = 0;
    Array.prototype.forEach.call(document.querySelectorAll("header.bz-chrome-head, #bzHead"), function (n) {
      var cs = window.getComputedStyle(n);
      if (cs.position === "sticky" || cs.position === "fixed") px = Math.max(px, (parseFloat(cs.top) || 0) + n.getBoundingClientRect().height);
    });
    return px;
  }
  // A row from search, brought to where it can be seen: left where it is when it already shows in
  // full below the pinned bars, else centred in the space under them.
  function bringIntoView(row) {
    if (!row || !row.getBoundingClientRect) return;
    var top = pinnedHeight();
    var r = row.getBoundingClientRect();
    if (!r.width && !r.height) return; // not on screen yet (its tab is still hidden): nothing to scroll to
    if (r.top >= top + 8 && r.bottom <= window.innerHeight - 8) return;
    var root = document.scrollingElement || document.documentElement;
    var was = root.style.scrollPaddingTop;
    root.style.scrollPaddingTop = top + "px";
    try { row.scrollIntoView({ block: "center" }); } catch { /* old browsers */ }
    root.style.scrollPaddingTop = was;
    // A browser that ignores the padding leaves the row under the bars: move it down into the clear.
    r = row.getBoundingClientRect();
    if (r.top < top + 8) try { window.scrollBy(0, r.top - top - Math.max(8, (window.innerHeight - top - r.height) / 2)); } catch { /* old browsers */ }
  }

  // Keep the newest copy of each entry, preferring useful work over bot metadata.
  function selectRecents(entries) {
    var sorted = entries.slice().sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    var seen = Object.create(null);
    sorted = sorted.filter(function (r) {
      // A skill is listed under every use; its @use suffix is not its identity.
      var key = r.kind === "skill" && r.id ? "skill|" + String(r.id).split("@")[0] :
        [r.path, String(r.label || "").trim().toLowerCase()].join("|");
      if (seen[key]) return false;
      seen[key] = true; return true;
    });
    var useful = sorted.filter(function (r) { return r.kind !== "agent-md" && r.kind !== "avatar"; });
    var metadata = sorted.filter(function (r) { return r.kind === "agent-md" || r.kind === "avatar"; });
    var chosen = useful.slice(0, 8);
    if (chosen.length < 8) chosen = chosen.concat(metadata.slice(0, 8 - chosen.length));
    return chosen.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
  }

  function el(tag, cls, attrs) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k]); });
    return n;
  }
  function text(tag, cls, words) { var n = el(tag, cls); n.textContent = words == null ? "" : String(words); return n; }
  function branchOf(path) { return BRANCH[String(path || "").split("/")[0]] || BRANCH.brain; }
  function shape(kind, color, px) {
    var s = px || 14;
    var w = el("span", "bzb-shape", { "aria-hidden": "true" });
    var d = kind === "circle" ? '<circle cx="12" cy="12" r="8.5"/>'
      : kind === "square" ? '<rect x="4" y="4" width="16" height="16"/>'
      : kind === "triangle" ? '<path d="M12 3.6l9 16H3z" stroke-linejoin="miter"/>'
      : '<path d="M12 2.6L20.141 7.3V16.7L12 21.4L3.859 16.7V7.3Z" stroke-linejoin="miter"/>'; // regular: 18.8 tall, so 2 x 9.4 x sqrt(3)/2 = 16.281 wide
    w.innerHTML = '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '">' + d + "</svg>";
    w.style.setProperty("--bc", color);
    return w;
  }
  // The folder outline (FOLDER_PATH, body x 2-22, y 6.5-19.5) and the same four shapes at the middle of
  // its body (centre 12, 13), big enough to tell apart at a glance and all regular: circle r 3.9;
  // square 7; triangle with 8.31 sides, point up, centroid on the centre; pointy-top hexagon with
  // circumradius 4.2. Each stays inside the body's inner edge with its stroke.
  var FOLDER_PATH = "M2 4.5h7.5l2 2H22v13H2z";
  function folderShape(kind) {
    return kind === "circle" ? '<circle class="bzb-fi-shape" cx="12" cy="13" r="3.9"/>'
      : kind === "square" ? '<rect class="bzb-fi-shape" x="8.5" y="9.5" width="7" height="7"/>'
      : kind === "triangle" ? '<path class="bzb-fi-shape" d="M12 8.2L16.157 15.4H7.843Z" stroke-linejoin="miter"/>'
      : '<path class="bzb-fi-shape" d="M12 8.8L15.637 10.9V15.1L12 17.2L8.363 15.1V10.9Z" stroke-linejoin="miter"/>';
  }
  function shapeFor(path, px) { var b = branchOf(path); return shape(b.shape, b.color, px); }
  // In the BeeZilla app on a computer everything here is also a file in one folder, laid out like
  // this tree (localFolder.ts, owner 2026-12-08: "you should be able to click anything, including chat
  // history, and see the actual thing in your folder"). The website has no such folder: nothing shows.
  var folderHere = null;
  var folderAsked = null;
  function askFolder() {
    if (!folderAsked) {
      folderAsked = fetch("/api/buzzy/folder", { credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { folderHere = !!(j && j.local); return folderHere; }, function () { folderHere = false; return false; });
    }
    return folderAsked;
  }
  function api(method, path, body) {
    var opts = { method: method, credentials: "same-origin", headers: {} };
    if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (j) { return { status: r.status, ok: r.ok && !(j && j.ok === false), body: j || {} }; });
    });
  }
  function ago(at) {
    var t = Date.parse(at);
    if (!t) return "";
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) { var m = Math.round(s / 60); return m + (m === 1 ? " minute ago" : " minutes ago"); }
    if (s < 86400) { var h = Math.round(s / 3600); return h + (h === 1 ? " hour ago" : " hours ago"); }
    var d = Math.round(s / 86400);
    if (d === 1) return "yesterday";
    if (d < 30) return d + " days ago";
    try { return new Date(t).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }); } catch { return ""; }
  }
  function until(at) {
    var t = Date.parse(at);
    if (!t) return "";
    var h = Math.max(0, Math.round((t - Date.now()) / 3600000));
    return h <= 1 ? "within the hour" : "in " + h + " hours";
  }
  function inside(path, top) { return path === top || path.indexOf(top + "/") === 0; }
  function things(n) { return n === 1 ? "1 thing" : (n || 0) + " things"; }
  function parentOf(path) { var i = path.lastIndexOf("/"); return i < 0 ? "" : path.slice(0, i); }

  // ── One explorer ─────────────────────────────────────────────────────────
  function mount(host, opts) {
    var M = { host: host, data: null, path: "", sort: "az", open: { "": true, knowledge: true, systems: true, assets: true }, seq: 0, dead: false, dialog: null,
      // The folder page's tree: the folders opened in place (the branches are, at brain), and the one thing opened.
      exOpen: { knowledge: true, systems: true, assets: true }, exItem: null };
    var full = !!(opts && opts.fullPage);
    var remembered = full && opts.remembered;
    var recentKey = "bz.brain.recent.paths";
    var start = (opts && opts.path) || wanted || "";
    wanted = null;
    // A memory opened from search: scrolled to and lit once the folder's items are painted (revealItem).
    // It waits through paints that do not hold it yet (the brain still loading) for up to 15 s, and is
    // let go as soon as the person opens another folder themselves.
    // One asked for by search more than 15 s ago (the Memory tab never came up) is not acted on now.
    var fromSearch = !(opts && opts.itemId) && wantedItem && Date.now() - wantedAt < 15000 ? wantedItem : null;
    var wantItem = (opts && opts.itemId) || fromSearch || null;
    var wantUntil = wantItem ? (fromSearch ? wantedAt : Date.now()) + 15000 : 0;
    wantedItem = null;
    M.exItem = wantItem;
    var root = el("div", "bzb", { "data-bzb": "1" });
    host.textContent = "";
    host.appendChild(root);
    if (full) root.classList.add("bzb-full");
    var top = el("div", "bzb-top");
    var crumbs = el("nav", "bzb-crumbs", { "aria-label": "Where you are in your brain" });
    var tools = el("div", "bzb-tools");
    var tidyNote = text("span", "bzb-tidy-note", "");
    var tidyBtn = text("button", "bzb-btn", "Tidy now");
    tidyBtn.type = "button";
    tidyBtn.setAttribute("data-act", "tidy");
    var newBtn = text("button", "bzb-btn", "New folder");
    newBtn.type = "button";
    newBtn.setAttribute("data-act", "new-folder");
    var folderBtn = text("button", "bzb-btn", "Show the BeeZilla folder");
    folderBtn.type = "button";
    folderBtn.setAttribute("data-act", "show-folder");
    folderBtn.setAttribute("data-item", "root");
    folderBtn.hidden = true;
    tools.appendChild(tidyNote); tools.appendChild(folderBtn); tools.appendChild(newBtn); tools.appendChild(tidyBtn);
    askFolder().then(function (here) {
      if (!here || !root.isConnected) return;
      folderBtn.hidden = false;
      if (M.data) paintMain();
    });
    top.appendChild(crumbs); top.appendChild(tools);
    var cols = el("div", "bzb-cols");
    var tree = el("nav", "bzb-tree", { "aria-label": "Your brain, A to Z" });
    var treeList = el("ul", "bzb-tree-list", { role: "tree", "aria-label": "Folders" });
    tree.appendChild(treeList);
    var main = el("section", "bzb-main", { "aria-live": "polite" });
    if (full) {
      tree.classList.add("bzb-shortcuts");
      tree.setAttribute("data-bz-resize", "e");
      tree.setAttribute("data-bz-resize-key", "memory-shortcuts");
      tree.setAttribute("data-bz-resize-min", "180 0");
      tree.setAttribute("data-bz-resize-max", "400 0");
      tree.setAttribute("data-bz-resize-bound", "none");
      var right = el("div", "bzb-right");
      var back = text("button", "bzb-phone-back", "Shortcuts");
      back.type = "button";
      back.setAttribute("data-act", "shortcuts-back");
      back.setAttribute("data-bz-icon", "back");
      right.appendChild(back); right.appendChild(top); right.appendChild(main);
      if (remembered) right.appendChild(remembered);
      cols.appendChild(tree); cols.appendChild(right);
      root.appendChild(cols);
    } else {
      cols.appendChild(tree); cols.appendChild(main);
      root.appendChild(top); root.appendChild(cols);
    }
    var msg = el("p", "bzb-msg", { role: "status", "aria-live": "polite" });
    msg.hidden = true;
    root.appendChild(msg);

    function say(words) { msg.textContent = words || ""; msg.hidden = !words; if (words) setTimeout(function () { if (msg.textContent === words) msg.hidden = true; }, 6000); }
    function folder(path) { return (M.data && M.data.folders || []).filter(function (f) { return f.path === path; })[0] || null; }
    function labelOf(path) { if (!path) return "brain"; var f = folder(path); return f ? f.label : path.split("/").pop(); }
    function childrenOf(path) {
      var depth = path ? path.split("/").length + 1 : 1;
      return (M.data && M.data.folders || []).filter(function (f) { return f.depth === depth && (path ? f.path.indexOf(path + "/") === 0 : true); });
    }
    function itemsIn(path) { return (M.data && M.data.items || []).filter(function (it) { return it.path === path; }); }

    // ── the breadcrumb: always from brain ─────────────────────────────────
    function paintCrumbs() {
      crumbs.textContent = "";
      var parts = M.path ? M.path.split("/") : [];
      var trail = [""].concat(parts.map(function (_, i) { return parts.slice(0, i + 1).join("/"); }));
      trail.forEach(function (p, i) {
        if (i) crumbs.appendChild(text("span", "bzb-sep", "›"));
        var b = el("button", "bzb-crumb" + (p === M.path ? " is-here" : ""), { type: "button", "data-path": p });
        if (p === M.path) b.setAttribute("aria-current", "location");
        b.appendChild(shapeFor(p, 13));
        b.appendChild(text("span", "", labelOf(p)));
        b.style.setProperty("--bc", branchOf(p).color);
        crumbs.appendChild(b);
      });
    }

    // ── the tree ─────────────────────────────────────────────────────────
    function treeRow(path, level) {
      var li = el("li", "bzb-node", { role: "treeitem", "aria-level": String(level), "aria-selected": path === M.path ? "true" : "false" });
      var kids = childrenOf(path);
      var f = folder(path);
      if (kids.length) li.setAttribute("aria-expanded", M.open[path] ? "true" : "false");
      var row = el("button", "bzb-row" + (path === M.path ? " is-here" : ""), { type: "button", "data-path": path, tabindex: path === M.path ? "0" : "-1", draggable: "true" });
      row.style.setProperty("--lvl", String(level - 1));
      row.style.setProperty("--bc", branchOf(path).color);
      var chev = el("span", "bzb-chev" + (kids.length ? "" : " is-leaf"), { "aria-hidden": "true", "data-toggle": kids.length ? path : null });
      chev.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M9 6l6 6-6 6"/></svg>';
      row.appendChild(chev);
      row.appendChild(shapeFor(path, level === 1 ? 15 : 12));
      row.appendChild(text("span", "bzb-name", labelOf(path)));
      var n = path ? (f ? f.total : 0) : (M.data ? M.data.items.length : 0);
      if (n) row.appendChild(text("span", "bzb-count", n));
      row.setAttribute("data-bz-card", JSON.stringify({ kind: "note", title: "Folder brain" + (path ? "/" + path : ""), body: things(n) + " in it. " + (NOTES[path] || "") }));
      li.appendChild(row);
      if (kids.length && M.open[path]) {
        var ul = el("ul", "bzb-tree-sub", { role: "group" });
        kids.forEach(function (k) { ul.appendChild(treeRow(k.path, level + 1)); });
        li.appendChild(ul);
      }
      return li;
    }
    function paintTree() {
      treeList.textContent = "";
      if (full) { paintShortcuts(); return; }
      treeList.appendChild(treeRow("", 1));
      var here = treeList.querySelector(".bzb-row.is-here");
      if (here && here.scrollIntoView && M.revealed !== M.path) {
        M.revealed = M.path;
        try { here.scrollIntoView({ block: "nearest" }); } catch { /* old browsers */ }
      }
    }


    // A quiet folder outline with the branch shape inside it, drawn in the one SVG so it is always
    // in the middle of the folder's body (owner, 2026-12-08), wherever the icon is shown.
    function folderIcon(path) {
      var b = branchOf(path), w = el("span", "bzb-folder-icon", {"aria-hidden": "true"});
      w.style.setProperty("--bc", b.color);
      w.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20"><path d="' + FOLDER_PATH + '" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>' + folderShape(b.shape) + "</svg>";
      return w;
    }
    function recentPaths() {
      try { var v = JSON.parse(localStorage.getItem(recentKey) || "[]"); return Array.isArray(v) ? v : []; } catch (_) { return []; }
    }
    function rememberPath(path) {
      if (!path) return;
      var r = recentPaths().filter(function (x) { return x.path !== path; });
      r.unshift({ path: path, at: new Date().toISOString() });
      try { localStorage.setItem(recentKey, JSON.stringify(r.slice(0, 8))); } catch (_) { /* private mode: recents just aren't remembered */ }
    }
    function shortcut(path, label, count, itemId) {
      var row = el("button", "bzb-shortcut", {type: "button", "data-path": path});
      if (itemId) row.setAttribute("data-recent-item", itemId);
      row.appendChild(folderIcon(path));
      row.appendChild(text("span", "bzb-shortcut-name", label));
      if (count != null) row.appendChild(text("span", "bzb-shortcut-count", count));
      return row;
    }
    function paintShortcuts() {
      treeList.removeAttribute("role"); treeList.removeAttribute("aria-label");
      var rememberedRow = text("button", "bzb-shortcut bzb-remembered-link", "Remembered");
      rememberedRow.type = "button"; rememberedRow.setAttribute("data-act", "remembered");
      rememberedRow.appendChild(text("span", "bzb-shortcut-count", remembered ? remembered.getAttribute("data-count") || "0" : "0"));
      var li = el("li"); li.appendChild(rememberedRow); treeList.appendChild(li);
      var heading = el("li", "bzb-shortcut-heading"); heading.textContent = "Recents"; treeList.appendChild(heading);
      var recentGroup = el("li");
      var recentList = el("ul", "bzb-recents-list", {"aria-label": "Recents"});
      recentGroup.appendChild(recentList); treeList.appendChild(recentGroup);
      var recent = recentPaths().filter(function (r) { return r && folder(r.path); }).map(function (r) { return {path:r.path, label:labelOf(r.path), at:r.at || "", kind:"folder"}; });
      (M.data && M.data.items || []).forEach(function (it) {
        if (it.at && it.path && folder(it.path)) recent.push({path:it.path, label:it.title, at:it.at, id:it.id, kind:it.kind});
      });
      var chosen = selectRecents(recent);
      chosen.forEach(function (r) {
        var n = el("li");
        var row = shortcut(r.path, r.label, null, r.id);
        var parent = labelOf(r.kind === "folder" ? parentOf(r.path) : r.path);
        var name = row.querySelector(".bzb-shortcut-name");
        name.textContent = parent + " · " + r.label;
        row.title = "brain/" + r.path + (r.kind === "folder" ? "" : " · " + r.label);
        n.appendChild(row); recentList.appendChild(n);
      });
      if (!chosen.length) recentList.appendChild(text("li", "bzb-shortcut-empty", "Nothing recent yet"));
      var h = text("li", "bzb-shortcut-heading", "Shortcuts"); treeList.appendChild(h);
      var shortcutGroup = el("li");
      var shortcutList = el("ul", "bzb-main-shortcuts-list", {"aria-label": "Shortcuts"});
      shortcutGroup.appendChild(shortcutList); treeList.appendChild(shortcutGroup);
      childrenOf("").forEach(function (f) { var n = el("li"); n.appendChild(shortcut(f.path, f.label, f.total || 0)); shortcutList.appendChild(n); });
    }

    // ── one thing ────────────────────────────────────────────────────────
    // What a thing becomes on the Idea Board.
    function cardBodyOf(it) {
      return it.kind === "avatar" || (it.kind === "file" && /^image\//.test(it.contentType || ""))
        ? { kind: "image", title: it.title, url: it.url, contentType: it.contentType || "image/webp" }
        : { kind: "note", title: it.title, body: String(it.body || it.sub || "").slice(0, 1200) };
    }
    function card(it) {
      var li = el("li", "bzb-item bzb-k-" + it.kind, { draggable: "true", "data-item": it.id });
      li.setAttribute("data-bz-card", JSON.stringify(cardBodyOf(it)));
      var lead = el("span", "bzb-lead", { "aria-hidden": "true" });
      if ((it.kind === "avatar" || it.kind === "file") && it.url && (it.kind === "avatar" || /^image\//.test(it.contentType || ""))) {
        lead.appendChild(el("img", "", { src: it.url, alt: "", loading: "lazy", draggable: "false" }));
      } else {
        lead.textContent = { memory: "✦", conversation: "💬", file: "📄", "agent-md": "📝", skill: "⚡", recipe: "🧩" }[it.kind] || "•";
      }
      li.appendChild(lead);
      var mid = el("div", "bzb-mid");
      mid.appendChild(text("p", "bzb-title", it.title));
      if (it.kind === "agent-md" && it.body) mid.appendChild(text("pre", "bzb-md", it.body));
      else if (it.kind === "memory" && it.body) mid.appendChild(text("p", "bzb-body", it.body));
      var subLine = [it.sub, it.kind === "memory" || it.kind === "conversation" || it.kind === "file" ? ago(it.at) : ""].filter(Boolean).join(" · ");
      if (subLine) mid.appendChild(text("p", "bzb-sub", subLine));
      if (it.placedBy === "person") mid.appendChild(text("p", "bzb-pin", "You put this here. The tidy leaves it alone."));
      li.appendChild(mid);
      var acts = el("div", "bzb-acts");
      function act(label, name, extra) {
        var b = text("button", "bzb-act", label);
        b.type = "button";
        b.setAttribute("data-act", name);
        b.setAttribute("data-item", it.id);
        if (extra) Object.keys(extra).forEach(function (k) { b.setAttribute(k, extra[k]); });
        acts.appendChild(b);
      }
      if (it.kind === "conversation" && it.sessionId) act("Open", "open-chat", { "data-session": it.sessionId });
      if (it.kind === "file" && it.url) act("Open", "open-file", { "data-url": it.url });
      if ((it.kind === "agent-md" || it.kind === "avatar") && it.agentId) {
        if (it.agentId !== "bzilla") act(it.kind === "avatar" ? "Change picture" : "Edit", "edit-agent", { "data-agent": it.agentId });
        act("Talk to it", "talk-agent", { "data-agent": it.agentId });
      }
      if (it.kind === "skill" && it.ask) act("Try it", "try-skill", { "data-ask": it.ask });
      if (it.kind === "recipe") act("Open Recipes", "recipes");
      // The thing itself, in the computer's own file window (only in the BeeZilla app on a computer).
      if (folderHere && it.kind !== "avatar") act("Show in folder", "show-folder");
      if (it.movable) act("Move…", "move");
      // A remembered decision of a job can be forgotten (the job's work stays: forget is not delete).
      if (it.kind === "memory" && /^fact:[^:]+:/.test(it.id)) act("Forget", "forget");
      li.appendChild(acts);
      return li;
    }

    // ── the page for one folder (or brain itself): a folder window ──────────
    // What a folder is for is its name's tooltip, never a paragraph above it (owner, 2026-12-02:
    // "You can't just have large text walls in anything like that").
    function noteFor(path) {
      return NOTES[path] || (path.indexOf("systems/skills/") === 0 ? "Skills useful for " + labelOf(path).toLowerCase() + ". Any of your agents can use them."
        : path.indexOf("systems/bots/") === 0 ? "Who " + labelOf(path) + " is, and its picture." : "");
    }
    function hero(path) {
      var b = branchOf(path);
      var h = el("div", "bzb-hero");
      h.style.setProperty("--bc", b.color);
      h.appendChild(shapeFor(path, 22));
      var words = el("div", "bzb-hero-words");
      var name = text("h2", "bzb-h2", labelOf(path));
      var note = noteFor(path);
      if (note) name.title = note;
      words.appendChild(name);
      var addr = el("p", "bzb-addr");
      addr.appendChild(text("code", "", "brain" + (path ? "/" + path : "")));
      words.appendChild(addr);
      h.appendChild(words);
      return h;
    }
    var KIND_WORD = { memory: "Memory", conversation: "Conversation", file: "File", "agent-md": "agent.md", avatar: "Picture", skill: "Skill", recipe: "Recipe" };
    var CHEV = '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M9 6l6 6-6 6"/></svg>';
    function sorted(items) {
      return items.slice().sort(M.sort === "new"
        ? function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; }
        : function (a, b) { return String(a.title).localeCompare(String(b.title), undefined, { sensitivity: "base", numeric: true }); });
    }
    // A folder in the window: ▸ opens it here, its name goes into it (the breadcrumb follows).
    function exFolder(f, level) {
      var open = !!M.exOpen[f.path];
      var li = el("li", "bzb-ex-node", { role: "treeitem", "aria-level": String(level), "aria-expanded": open ? "true" : "false" });
      var row = el("div", "bzb-ex-row bzb-ex-folder", { draggable: "true" });
      row.style.setProperty("--lvl", String(level - 1));
      row.style.setProperty("--bc", branchOf(f.path).color);
      row.setAttribute("data-bz-card", JSON.stringify({ kind: "note", title: "Folder brain/" + f.path, body: things(f.total) + " in it." }));
      var tog = el("button", "bzb-ex-chev", { type: "button", "data-ex-toggle": f.path, tabindex: "-1", "aria-label": (open ? "Close " : "Open ") + f.label + " here" });
      tog.innerHTML = CHEV;
      row.appendChild(tog);
      var note = noteFor(f.path);
      var go = el("button", "bzb-ex-name", { type: "button", "data-path": f.path, "data-ex-folder": f.path, title: note ? f.label + ": " + note : "Go into " + f.label });
      go.appendChild(folderIcon(f.path));
      go.appendChild(text("span", "bzb-ex-label", f.label));
      row.appendChild(go);
      row.appendChild(text("span", "bzb-ex-meta", f.total ? things(f.total) : "empty"));
      li.appendChild(row);
      if (open) {
        var ul = el("ul", "bzb-ex-sub", { role: "group" });
        fillEx(ul, f.path, level + 1);
        li.appendChild(ul);
      }
      return li;
    }
    // One thing in the window: its name opens it in place (what it holds and what you can do).
    function exThing(it, level) {
      var open = M.exItem === it.id;
      var li = el("li", "bzb-ex-node", { role: "treeitem", "aria-level": String(level), "aria-expanded": open ? "true" : "false" });
      var row = el("div", "bzb-ex-row bzb-ex-thing bzb-k-" + it.kind, { draggable: "true", "data-item": it.id });
      row.style.setProperty("--lvl", String(level - 1));
      row.setAttribute("data-bz-card", JSON.stringify(cardBodyOf(it)));
      row.appendChild(el("span", "bzb-ex-chev is-leaf", { "aria-hidden": "true" }));
      var b = el("button", "bzb-ex-name", { type: "button", "data-ex-item": it.id });
      var lead = el("span", "bzb-ex-ico", { "aria-hidden": "true" });
      if ((it.kind === "avatar" || it.kind === "file") && it.url && (it.kind === "avatar" || /^image\//.test(it.contentType || ""))) {
        lead.appendChild(el("img", "", { src: it.url, alt: "", loading: "lazy", draggable: "false" }));
      } else {
        lead.textContent = { memory: "✦", conversation: "💬", file: "📄", "agent-md": "📝", skill: "⚡", recipe: "🧩" }[it.kind] || "•";
      }
      b.appendChild(lead);
      b.appendChild(text("span", "bzb-ex-label", it.title));
      row.appendChild(b);
      var when = it.kind === "memory" || it.kind === "conversation" || it.kind === "file" ? ago(it.at) : "";
      row.appendChild(text("span", "bzb-ex-meta", [KIND_WORD[it.kind] || "", when].filter(Boolean).join(" · ")));
      li.appendChild(row);
      if (open) {
        var detail = el("ul", "bzb-items bzb-ex-detail", { role: "group" });
        detail.style.setProperty("--lvl", String(level - 1));
        detail.appendChild(card(it));
        li.appendChild(detail);
      }
      return li;
    }
    function fillEx(ul, path, level) {
      childrenOf(path).forEach(function (f) { ul.appendChild(exFolder(f, level)); });
      sorted(itemsIn(path)).forEach(function (it) { ul.appendChild(exThing(it, level)); });
      if (!ul.children.length) {
        var none = text("li", "bzb-ex-empty", level > 1 ? "Nothing here yet" : emptyWords(path));
        none.style.setProperty("--lvl", String(level - 1));
        ul.appendChild(none);
      }
    }
    function paintMain() {
      main.textContent = "";
      if (!M.data) { main.appendChild(text("p", "bzb-empty", "Loading your brain…")); return; }
      main.appendChild(hero(M.path));
      var workers = el("div", "bzb-workers", { hidden: "" });
      main.appendChild(workers);
      var bar = el("div", "bzb-sortbar", { role: "radiogroup", "aria-label": "Order" });
      [["az", "A to Z"], ["new", "Newest"]].forEach(function (o) {
        var b = text("button", "bzb-sort", o[1]);
        b.type = "button";
        b.setAttribute("role", "radio");
        b.setAttribute("data-sort", o[0]);
        b.setAttribute("aria-checked", M.sort === o[0] ? "true" : "false");
        bar.appendChild(b);
      });
      var list = el("ul", "bzb-ex", { role: "tree", "aria-label": "In " + labelOf(M.path) });
      fillEx(list, M.path, 1);
      // The order buttons only when there is something in view to put in order.
      if (list.querySelector(".bzb-ex-thing")) main.appendChild(bar);
      main.appendChild(list);
      main.appendChild(el("div", "bzb-recent", { hidden: "" }));
      if (M.lastInfo) paintFolderInfo(M.lastInfo);
      revealItem();
    }
    // The row of an item from search: scrolled to the middle and tinted in its branch's colour for
    // 2.5 s (no animation for someone who asks for less motion; the CSS decides). Runs at the end of
    // every paint of the folder window, which is the moment the items exist. A paint that does not
    // hold the item yet keeps it waiting (see wantUntil); a paint inside the 2.5 s (the brain
    // reloading, a sort, a row opened) carries the tint on from where it was, so it is never lost
    // half way and never starts again.
    function itemRow(id) {
      return Array.prototype.filter.call(main.querySelectorAll("[data-item]"), function (n) { return n.getAttribute("data-item") === id; })[0] || null;
    }
    function revealItem() {
      var now = Date.now();
      if (wantItem && M.data) {
        var row = itemRow(wantItem);
        if (row) {
          M.lit = { id: wantItem, at: now };
          wantItem = null;
          bringIntoView(row);
          lightRow(row, 0);
          clearTimeout(M.litTimer);
          M.litTimer = setTimeout(unlightRows, 2500);
          return;
        }
        if (now > wantUntil) wantItem = null;
      }
      var age = M.lit ? now - M.lit.at : 2500;
      var again = age < 2500 ? itemRow(M.lit.id) : null;
      if (!again) return;
      lightRow(again, age);
      bringIntoView(again);
    }
    function lightRow(row, age) {
      row.style.setProperty("--bc", branchOf(M.path).color);
      row.style.animationDelay = age ? -age + "ms" : "";
      row.classList.add("bzb-found");
    }
    function unlightRows() {
      M.lit = null;
      Array.prototype.forEach.call(main.querySelectorAll(".bzb-found"), function (n) { n.classList.remove("bzb-found"); n.style.animationDelay = ""; });
    }
    function emptyWords(path) {
      if (inside(path, "assets")) return "Nothing here yet. Pictures, videos, music and files BeeZilla makes or you upload are filed here, so you can use them again.";
      if (inside(path, "systems/recipes")) return "No recipes yet. On the Idea Board, drag a box around your agent.md, skills and end result, then choose Create recipe.";
      if (inside(path, "knowledge")) return "Nothing filed here yet. When you talk about this with BeeZilla or your agents, what they learn lands here.";
      return "Nothing here yet.";
    }
    // Who works here and the recent conversations about it (GET /folder).
    function paintFolderInfo(info) {
      M.lastInfo = info;
      var workers = main.querySelector(".bzb-workers");
      var recent = main.querySelector(".bzb-recent");
      if (!workers || !recent) return;
      workers.textContent = "";
      if (info.workers && info.workers.length) {
        workers.appendChild(text("span", "bzb-w-label", "Works here:"));
        info.workers.forEach(function (w, i) {
          var b = el("button", "bzb-worker" + (i < 3 ? " is-top" : ""), { type: "button", "data-agent": w.id, title: w.name + (w.role ? ", " + w.role : "") });
          b.style.setProperty("--c", /^#[0-9a-fA-F]{6}$/.test(w.color) ? w.color : "#ffd40d");
          // The picture is fitted to its box so the creature's visible shape is centred (agents.js
          // pic; BeeZilla is its top-left face there, standing still). Without agents.js, the plain picture.
          if (window.BeeZillaAgents && window.BeeZillaAgents.pic) b.appendChild(window.BeeZillaAgents.pic(w, 24));
          else b.appendChild(el("img", "", { src: /^\/buzzy\/zillas\/[a-z0-9-]+\.webp$/.test(w.image) ? w.image : "/buzzy/zillas/bee.webp", alt: "", draggable: "false" }));
          b.appendChild(text("span", "", w.name));
          workers.appendChild(b);
        });
        workers.hidden = false;
      } else workers.hidden = true;
      // Conversations show where the memory loop filed them (in the folder window above), nowhere
      // else: no second list of "other recent conversations" (owner, 2026-12-02).
      recent.textContent = "";
      recent.hidden = true;
    }
    function paintTools() {
      var t = M.data && M.data.tidy;
      tidyNote.textContent = !t || !t.at ? "" : "Tidied " + ago(t.at);
      tidyNote.title = !t || !t.at
        ? "BeeZilla tidies your brain once a day, or sooner when 20 new things come in."
        : "Tidied " + ago(t.at) + (t.moved ? ", " + t.moved + " moved" : "") + ". Next " + until(t.next) + ", or sooner when 20 new things come in.";
      tidyBtn.title = tidyNote.title;
      var can = !!M.path && (inside(M.path, "knowledge") || inside(M.path, "assets") || inside(M.path, "systems/recipes"));
      newBtn.disabled = !can;
      newBtn.setAttribute("aria-disabled", can ? "false" : "true");
      newBtn.title = can ? "Make a folder inside " + labelOf(M.path) : "Open a folder in knowledge, assets or your recipes to make one inside it. Bots and skills are kept by BeeZilla.";
    }
    function paint() {
      if (M.dead) return;
      root.setAttribute("data-here", M.path);
      root.style.setProperty("--here", branchOf(M.path).color);
      paintCrumbs();
      paintTree();
      paintMain();
      paintTools();
    }

    // ── going somewhere ──────────────────────────────────────────────────
    function open(path, quiet) {
      var p = String(path || "").replace(/^brain\/?/, "").replace(/^\/+|\/+$/g, "");
      if (M.data && p && !folder(p)) {
        // A folder that is not in the tree (yet): its nearest parent that is.
        while (p && !folder(p)) p = parentOf(p);
      }
      M.path = p;
      if (full && p) root.classList.add("bzb-show-right");
      if (full) {
        M.remembered = false;
        main.hidden = false;
        if (remembered) { remembered.hidden = true; remembered.dataset.active = "false"; }
        if (!quiet && M.data) rememberPath(p);
      }
      M.lastInfo = null;
      var up = p.split("/");
      for (var i = 1; i <= up.length; i++) M.open[up.slice(0, i).join("/")] = true;
      paint();
      if (opts && opts.onPath) opts.onPath(p);
      var seq = ++M.seq;
      if (!p) { if (!quiet) tell(p, null); return; }
      api("GET", API + "/folder?path=" + encodeURIComponent(p)).then(function (res) {
        if (M.dead || seq !== M.seq || !res.ok) return;
        paintFolderInfo(res.body);
        if (!quiet) tell(p, res.body);
      }).catch(function () { /* the folder still shows; who works here waits for the next look */ });
    }
    // The sidebar follows: the bots that work in this folder light up, and its panel shows it.
    function tell(path, info) {
      try { window.dispatchEvent(new CustomEvent("bz:brain-folder", { detail: { path: path, info: info, from: "brain" } })); } catch { /* old browsers */ }
    }
    function load(then) {
      return api("GET", API).then(function (res) {
        if (M.dead) return;
        if (res.status === 401) { main.textContent = ""; main.appendChild(text("p", "bzb-empty", "Sign in to see your brain: it is kept with your account.")); return; }
        if (!res.ok) { main.textContent = ""; main.appendChild(text("p", "bzb-empty", "Your brain couldn't be loaded just now. Try again in a moment.")); return; }
        M.data = res.body;
        if (then) then();
        else open(M.path, true);
      }).catch(function () {
        if (M.dead) return;
        main.textContent = "";
        main.appendChild(text("p", "bzb-empty", "Couldn't reach BeeZilla to load your brain. Check the connection and try again."));
      });
    }

    // ── dialogs: only Esc or the X closes them ─────────────────────────────
    function closeDialog() {
      if (!M.dialog) return;
      var back = M.dialog.opener;
      M.dialog.node.remove();
      document.removeEventListener("keydown", M.dialog.key, true);
      M.dialog = null;
      if (back && back.isConnected) back.focus();
    }
    function dialog(title, build, opener) {
      closeDialog();
      var wrap = el("div", "bzb-modal");
      var box = el("div", "bzb-box", { role: "dialog", "aria-modal": "true", "aria-label": title });
      var head = el("div", "bzb-box-head");
      head.appendChild(text("h2", "bzb-box-title", title));
      var x = el("button", "bzb-x", { type: "button", "aria-label": "Close" });
      x.innerHTML = "&#10005;";
      head.appendChild(x);
      box.appendChild(head);
      var note = el("p", "bzb-box-msg", { role: "status", "aria-live": "polite" });
      build(box, note);
      box.appendChild(note);
      wrap.appendChild(box);
      root.appendChild(wrap);
      var key = function (e) {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeDialog(); return; }
        if (e.key === "Tab") {
          var f = Array.prototype.filter.call(box.querySelectorAll("button, input, select"), function (n) { return !n.disabled; });
          if (!f.length) return;
          if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
        }
      };
      document.addEventListener("keydown", key, true);
      x.addEventListener("click", closeDialog);
      M.dialog = { node: wrap, key: key, opener: opener || null };
      var first = box.querySelector("input, select, .bzb-btn.primary");
      if (first) first.focus();
    }
    function fits(kind, path) {
      if (kind === "memory" || kind === "conversation") return inside(path, "knowledge");
      if (kind === "file") return inside(path, "assets");
      if (kind === "recipe") return inside(path, "systems/recipes");
      return false;
    }
    function moveDialog(it, opener) {
      dialog("Move “" + it.title + "”", function (box, note) {
        box.appendChild(text("p", "bzb-box-text", "It is in brain/" + it.path + ". Pick the folder it goes in. BeeZilla's tidy leaves things you placed where you put them."));
        var sel = el("select", "bzb-select", { "aria-label": "Folder" });
        (M.data.folders || []).filter(function (f) { return fits(it.kind, f.path); }).forEach(function (f) {
          var o = el("option", "", { value: f.path });
          o.textContent = "brain/" + f.path + (f.path === it.path ? "  (where it is now)" : "");
          if (f.path === it.path) o.selected = true;
          sel.appendChild(o);
        });
        box.appendChild(sel);
        var row = el("div", "bzb-box-row");
        if (it.placedBy === "person") {
          var back = text("button", "bzb-btn", "Let BeeZilla file it");
          back.type = "button";
          back.addEventListener("click", function () { place(it, null, note); });
          row.appendChild(back);
        }
        row.appendChild(el("span", "bzb-gap"));
        var go = text("button", "bzb-btn primary", "Move here");
        go.type = "button";
        go.addEventListener("click", function () { place(it, sel.value, note); });
        row.appendChild(go);
        box.appendChild(row);
      }, opener);
    }
    function place(it, path, note) {
      note.textContent = "";
      api("PUT", API + "/place", { item: it.id, path: path }).then(function (res) {
        if (!res.ok) { note.textContent = (res.body && res.body.error) || "That couldn't be moved."; return; }
        closeDialog();
        say(path ? "Moved to brain/" + res.body.path + "." : "BeeZilla will file it from now on: it is in brain/" + res.body.path + ".");
        load(function () { open(res.body.path || M.path, true); });
      }).catch(function () { note.textContent = "Couldn't reach BeeZilla. Try again."; });
    }
    function newFolderDialog(opener) {
      dialog("New folder in brain/" + M.path, function (box, note) {
        var input = el("input", "bzb-input", { type: "text", maxlength: "48", autocomplete: "off", placeholder: "for example: kitchen remodel", "aria-label": "Folder name" });
        box.appendChild(input);
        box.appendChild(text("p", "bzb-box-text", "Letters, numbers and spaces. It is yours: the tidy never removes it."));
        var row = el("div", "bzb-box-row");
        row.appendChild(el("span", "bzb-gap"));
        var go = text("button", "bzb-btn primary", "Make folder");
        go.type = "button";
        row.appendChild(go);
        box.appendChild(row);
        function make() {
          note.textContent = "";
          api("POST", API + "/folders", { parent: M.path, name: input.value }).then(function (res) {
            if (!res.ok) { note.textContent = (res.body && res.body.error) || "That folder couldn't be made."; return; }
            closeDialog();
            load(function () { open(res.body.path); });
          }).catch(function () { note.textContent = "Couldn't reach BeeZilla. Try again."; });
        }
        go.addEventListener("click", make);
        input.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); make(); } });
      }, opener);
    }

    // ── presses ──────────────────────────────────────────────────────────
    function itemById(id) { return (M.data && M.data.items || []).filter(function (it) { return it.id === id; })[0] || null; }
    function openChat(sessionId) {
      var go = window.BeeZillaShell && window.BeeZillaShell.go ? Promise.resolve(window.BeeZillaShell.go("/buzzy/talk")) : Promise.resolve();
      go.then(function () {
        if (window.bzOpenSession) {
          window.bzOpenSession({ id: sessionId });
          try { localStorage.setItem("bz_session_id", sessionId); } catch { /* private mode */ }
          try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch { window.scrollTo(0, 0); }
        }
      });
    }
    // The folder window: open a folder in place, or open one thing to see it.
    function exToggle(path, focusIt) {
      M.exOpen[path] = !M.exOpen[path];
      paintMain();
      if (focusIt) { var again = main.querySelector('.bzb-ex-name[data-ex-folder="' + cssPath(path) + '"]'); if (again) again.focus({ preventScroll: true }); }
    }
    function exShow(id, focusIt) {
      M.exItem = M.exItem === id ? null : id;
      paintMain();
      var again = main.querySelector('.bzb-ex-name[data-ex-item="' + cssPath(id) + '"]');
      if (again && focusIt) again.focus({ preventScroll: true });
      if (again && M.exItem && again.scrollIntoView) try { again.scrollIntoView({ block: "nearest" }); } catch { /* old browsers */ }
    }
    function cssPath(v) { return String(v).replace(/["\\]/g, "\\$&"); }
    root.addEventListener("click", function (e) {
      var t = e.target;
      var exTog = t.closest && t.closest("[data-ex-toggle]");
      // The window is drawn again: the press's place keeps the focus (a keyboard stays where it was).
      if (exTog) { exToggle(exTog.getAttribute("data-ex-toggle"), true); return; }
      var exIt = t.closest && t.closest("[data-ex-item]");
      if (exIt) { exShow(exIt.getAttribute("data-ex-item"), true); return; }
      var tog = t.closest && t.closest("[data-toggle]");
      if (tog) {
        var tp = tog.getAttribute("data-toggle");
        M.open[tp] = !M.open[tp];
        paintTree();
        return;
      }
      var actBtn = t.closest && t.closest("[data-act]");
      if (actBtn) {
        var act = actBtn.getAttribute("data-act");
        if (actBtn.disabled) return;
        if (act === "shortcuts-back") { root.classList.remove("bzb-show-right"); return; }
        if (act === "remembered" && full && remembered) {
          M.remembered = true; main.hidden = true; remembered.hidden = false; remembered.dataset.active = "true";
          root.classList.add("bzb-show-right");
          crumbs.textContent = "";
          var home = text("button", "bzb-crumb", "brain"); home.type = "button"; home.setAttribute("data-path", "");
          crumbs.appendChild(home); crumbs.appendChild(text("span", "bzb-sep", "›")); crumbs.appendChild(text("span", "bzb-crumb is-here", "Remembered"));
          return;
        }
        if (act === "tidy") {
          actBtn.disabled = true;
          api("POST", API + "/tidy").then(function (res) {
            actBtn.disabled = false;
            if (!res.ok) { say((res.body && res.body.error) || "The tidy couldn't run just now."); return; }
            var moved = res.body.tidy && res.body.tidy.moved || 0;
            say(moved ? "Tidied: " + moved + (moved === 1 ? " thing" : " things") + " moved to a faster place." : "Tidied: everything was already where it belongs.");
            load();
          }).catch(function () { actBtn.disabled = false; say("Couldn't reach BeeZilla. Try again."); });
          return;
        }
        if (act === "new-folder") { newFolderDialog(actBtn); return; }
        if (act === "show-folder") {
          // Kept on the button: a second click while "Shown in your folder" is up must not keep that.
          var was = actBtn.getAttribute("data-was") || actBtn.textContent;
          actBtn.setAttribute("data-was", was);
          actBtn.disabled = true;
          actBtn.textContent = "Opening…";
          api("POST", "/api/buzzy/folder", { thing: actBtn.getAttribute("data-item") }).then(function (r) {
            actBtn.disabled = false;
            actBtn.textContent = r.ok ? "Shown in your folder" : was;
            if (!r.ok) actBtn.title = (r.body && r.body.error) || "It couldn't be shown.";
            setTimeout(function () { if (actBtn.isConnected) actBtn.textContent = was; }, 4000);
          }, function () { actBtn.disabled = false; actBtn.textContent = was; });
          return;
        }
        if (act === "open-chat") { openChat(actBtn.getAttribute("data-session")); return; }
        if (act === "open-file") { window.open(actBtn.getAttribute("data-url"), "_blank", "noopener"); return; }
        if (act === "edit-agent") { if (window.BeeZillaAgents && window.BeeZillaAgents.edit) window.BeeZillaAgents.edit(actBtn.getAttribute("data-agent"), actBtn); return; }
        if (act === "talk-agent") { if (window.BeeZillaAgents && window.BeeZillaAgents.open) window.BeeZillaAgents.open(actBtn.getAttribute("data-agent")); return; }
        if (act === "try-skill") { if (window.bzPrompt) window.bzPrompt(actBtn.getAttribute("data-ask")); try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch { window.scrollTo(0, 0); } return; }
        if (act === "recipes") { if (window.bzBrowseSelect) window.bzBrowseSelect("recipes"); return; }
        if (act === "move") { var it = itemById(actBtn.getAttribute("data-item")); if (it) moveDialog(it, actBtn); return; }
        if (act === "forget") {
          // Twice, on purpose: the first press asks, the second forgets.
          if (actBtn.getAttribute("data-sure") !== "1") { actBtn.setAttribute("data-sure", "1"); actBtn.textContent = "Forget for good?"; return; }
          var id = String(actBtn.getAttribute("data-item") || "").slice(5);
          var cut = id.indexOf(":");
          actBtn.disabled = true;
          api("DELETE", "/api/buzzy/memory", { jobId: id.slice(0, cut), key: id.slice(cut + 1) }).then(function (res) {
            if (!res.ok) { actBtn.disabled = false; say((res.body && res.body.error) || "That couldn't be forgotten."); return; }
            say("Forgotten. BeeZilla won't use it again; the job's work is untouched.");
            load();
          }).catch(function () { actBtn.disabled = false; say("Couldn't reach BeeZilla. Try again."); });
          return;
        }
      }
      var w = t.closest && t.closest(".bzb-worker");
      if (w) { if (window.BeeZillaAgents && window.BeeZillaAgents.open) window.BeeZillaAgents.open(w.getAttribute("data-agent")); return; }
      var s = t.closest && t.closest("[data-sort]");
      if (s) { M.sort = s.getAttribute("data-sort"); paintMain(); var info = M.lastInfo; if (info) paintFolderInfo(info); return; }
      var go = t.closest && t.closest("[data-path]");
      if (go && root.contains(go)) { if (full) root.classList.add("bzb-show-right");
        var itemId = go.getAttribute("data-recent-item");
        if (itemId) M.exItem = itemId;
        wantItem = null; // a folder the person chose: a search hit still waiting is let go
        open(go.getAttribute("data-path"));
        if (itemId) { var item = Array.prototype.find.call(main.querySelectorAll("[data-item]"), function (n) { return n.getAttribute("data-item") === itemId; }); if (item && item.scrollIntoView) item.scrollIntoView({block:"nearest"}); }
        var f = root.querySelector('.bzb-row[data-path="' + go.getAttribute("data-path") + '"]'); if (f && go.classList.contains("bzb-row")) f.focus({ preventScroll: true }); }
    });
    // The tree answers the arrow keys the way a computer's folder tree does.
    tree.addEventListener("keydown", function (e) {
      var row = e.target.closest && e.target.closest(".bzb-row");
      if (!row) return;
      var rows = Array.prototype.slice.call(tree.querySelectorAll(".bzb-row"));
      var i = rows.indexOf(row);
      var path = row.getAttribute("data-path");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        var next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
        if (next) { next.tabIndex = 0; row.tabIndex = -1; next.focus(); }
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (childrenOf(path).length && !M.open[path]) { M.open[path] = true; paintTree(); var again = tree.querySelector('.bzb-row[data-path="' + path + '"]'); if (again) again.focus(); }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (M.open[path] && childrenOf(path).length) { M.open[path] = false; paintTree(); }
        else if (path) { wantItem = null; open(parentOf(path)); }
        var back = tree.querySelector('.bzb-row[data-path="' + (M.open[path] ? path : parentOf(path)) + '"]') || tree.querySelector('.bzb-row[data-path="' + path + '"]');
        if (back) back.focus();
      }
    });
    main.addEventListener("keydown", function (e) {
      var b = e.target.closest && e.target.closest(".bzb-ex-name");
      if (!b) return;
      var all = Array.prototype.slice.call(main.querySelectorAll(".bzb-ex-name"));
      var i = all.indexOf(b);
      var folderPath = b.getAttribute("data-ex-folder");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        var next = all[Math.max(0, Math.min(all.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
        if (next) next.focus();
      } else if (e.key === "ArrowRight" && folderPath !== null && !M.exOpen[folderPath]) {
        e.preventDefault(); exToggle(folderPath, true);
      } else if (e.key === "ArrowLeft" && folderPath !== null && M.exOpen[folderPath]) {
        e.preventDefault(); exToggle(folderPath, true);
      }
    });
    root.addEventListener("dragstart", function (e) {
      var n = e.target.closest && e.target.closest("[data-bz-card]");
      if (!n) return;
      try {
        e.dataTransfer.setData("application/x-beezilla-card", n.getAttribute("data-bz-card"));
        e.dataTransfer.effectAllowed = "copy";
      } catch { /* best effort */ }
    });
    var handle = {
      open: function (p, itemId) {
        wantItem = itemId ? String(itemId) : null;
        if (wantItem) { wantUntil = Date.now() + 15000; M.exItem = wantItem; }
        if (!M.data) { M.path = String(p || ""); return; }
        open(p);
      },
      // The Memory tab may only have become visible a moment ago: the row is scrolled to the middle
      // again, and lit now if no paint had it yet.
      scrollToItem: function (itemId) {
        var id = String(itemId);
        if (wantItem === id) { revealItem(); return; }
        bringIntoView(itemRow(id));
      },
      reload: function () { return load(); },
      updateRemembered: function () { if (full) paintTree(); },
      destroy: function () {
        M.dead = true;
        closeDialog();
        live = live.filter(function (h) { return h !== handle; });
        // Leaving the Memory tab: the strip stops lighting up this folder's bots (the panel keeps a folder it shows).
        try { window.dispatchEvent(new CustomEvent("bz:brain-folder", { detail: { path: "", info: null, from: "brain", closed: true } })); } catch { /* old browsers */ }
      },
      get path() { return M.path; },
      get node() { return root; },
    };
    live.push(handle);
    M.path = String(start || "").replace(/^brain\/?/, "");
    paint();
    load(function () { open(M.path); });
    return handle;
  }

  // The Memory tab at a folder: the explorer on screen if there is one, else Talk's places row.
  // itemId (a hit from search) is scrolled to and lit once that folder's items are painted.
  function show(path, itemId) {
    var p = String(path || "");
    var it = itemId ? String(itemId) : "";
    var on = live.filter(function (h) { return h.node && h.node.isConnected && h.node.offsetParent !== null; })[0];
    if (on) {
      on.open(p, it);
      // With an item, the row itself is scrolled to; scrolling the explorer's top into view would undo that.
      if (!it) try { on.node.scrollIntoView({ block: "start", behavior: "smooth" }); } catch { /* old browsers */ }
      return;
    }
    wanted = p;
    wantedItem = it || null;
    wantedAt = Date.now();
    if (window.bzBrowseSelect) {
      window.bzBrowseSelect("memory");
      setTimeout(function () {
        var now = live.filter(function (h) { return h.node && h.node.isConnected && h.node.offsetParent !== null; })[0];
        if (!now) return;
        if (it) now.scrollToItem(it);
        else try { now.node.scrollIntoView({ block: "start", behavior: "smooth" }); } catch { /* old browsers */ }
      }, 450);
      return;
    }
    window.location.href = "/buzzy/memory#" + encodeURIComponent("brain" + (p ? "/" + p : ""));
  }

  window.BeeZillaBrain = {
    mount: mount,
    show: show,
    want: function (p, itemId) { wanted = p == null ? null : String(p); wantedItem = p == null || !itemId ? null : String(itemId); wantedAt = Date.now(); },
    wanted: function () { return wanted; },
    BRANCH: BRANCH,
  };
  try { window.dispatchEvent(new CustomEvent("bz:brain-ready")); } catch { /* old browsers */ }
})();
