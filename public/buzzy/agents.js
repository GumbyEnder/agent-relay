/**
 * The Zilla agents: a sidebar of helpers down the left of every page.
 *
 * Owner, 2026-11-21:
 *   "On the left side, we need to create an agent system… where you have a series of
 *    agents that can do things on your behalf. Each agent should have a name by default
 *    given to them and a size and color."
 *   "We're going to start people on the left side of the screen with a bunch of these
 *    Zilla-type creatures as the default agents. We'll have the bunny-eared one just
 *    underneath the bee one… just one other, the bunny one, and it's grayed out. And then
 *    there'll be a plus symbol… you can click the plus symbol to add more."
 *   "We're going to move everything on the Zilla website slightly to the right, and we're
 *    going to insert these as images."
 *   "You can click on the plus or bunny Zilla, and it'll say, what role do you want me to
 *    play? It'll open a new talk to Zilla thing with the whiteboard, except the color of
 *    the button will change to the primary color of the creature in question."
 *   "By default, the face of all the ones except Zilla will be the thing it's helping
 *    with… if I say, you're in charge of my to-do list, it'll find a to-do-list emoji and
 *    make that the face."
 *   "When you click on it, it'll open up a sidebar on the left that expands. You'll see,
 *    e.g., Bunnyzilla in small text, and then 'helps with to-do list'… You can scroll up
 *    and down the sidebar to see maybe hundreds of agents."
 *   "They would have to X out to lose their progress, not just click to the side. That's
 *    a fundamental principle of our design: no click-outside-to-close. Escape key or an X
 *    closes anything that opens up."
 *
 * What is here:
 *  - A strip of faces (72 px) fixed to the left edge of every page that has the website's
 *    header, and the page moves over to make room (html.bz-has-agents). BeeZilla (the bee)
 *    first, then the person's agents, then a plus. Pressing the strip, or its foot button,
 *    opens it into a sidebar with each name and what it helps with; its right edge pulls
 *    it wider or narrower. It scrolls, for hundreds of agents. On a phone it is a drawer.
 *  - An agent with no job yet is grey. Pressing it (or the plus) opens Talk as that agent:
 *    "What role do you want me to play?". The answer gives it a job and a face (talk.html
 *    sends it to the server's /identity). An agent with a job wears its emoji, ringed in
 *    its own colour, with its Zilla peeking from the corner.
 *  - Everything in the strip can be dragged to the Idea Board (the site's critical rule):
 *    it carries a picture card with the agent's name and job.
 *  - Colonies (owner: "you can drop it on another agent, just like you can drop a Discord
 *    server on another Discord server… It creates a folder of agents, and prompts: name your
 *    new colony, name and purpose, with a grayed-out example tailored to the agents inside"):
 *    drag one agent onto the middle of another and a window asks for the colony's name and
 *    purpose (the examples in it are chosen from what the agents help with); drag onto a
 *    colony to add to it, between two to reorder, out to a gap to leave. A colony opens and
 *    closes like a folder. Everything here is also a button: the agent's Edit window has a
 *    Colony choice, and a colony has its own Edit window (name, purpose, ungroup).
 *  - Bots talking to each other are kept in sessions, with both faces (owner, 2026-11-30: "We
 *    are going to destroy the future where the agents can see the chats they have with one
 *    another in something called hive above the bots -- instead we will keep these in sessions
 *    -- Make it so that bots can speak with one another, and that when they do, they see each
 *    other's face. Like not the bots, but you will see in the session."). When one bot asks
 *    another, Talk shows the exchange in the conversation with the two faces (talk.html), and
 *    every list of sessions shows the faces of the bots that spoke in it: the panel below,
 *    Talk's sessions drawer, the History tab. This file draws those faces for everyone
 *    (BeeZillaAgents.faces / fillFaces), from the same pictures as the strip.
 *  - The Hive is back too (decided 2026-12-23; docs/decisions/the-hive-window-is-back.md). It is
 *    the first row of the strip, above BeeZilla, and out of sight until you scroll up; a small
 *    piece of it always shows at the top, and pressing that opens it. The window sits where an
 *    agent's panel does and lists every exchange from every session, read-only. The sessions
 *    keep theirs: the Hive reads the same lines (agentTalk.ts listHive), it does not move them.
 *    Trading with other people's BeeZillas has a page of its own (/buzzy/hive, hive.js); the window
 *    leads there, and says how many questions wait for a yes.
 *  - "Edit" (the ⋯ button, or a right-click) changes the name, job, face, colour and size,
 *    or removes the agent. It is a dialog that only Esc or its X closes (no click-outside
 *    close, ever), and its box can be pulled bigger by the corner.
 *
 *  - Code Monkey (owner, 2026-11-23: "By default, there's going to be this monkey on the left
 *    side underneath the Bzilla thing… this is your coding monkey"): every account starts with
 *    it right under BeeZilla, ready to talk to, in its own picture and colour (#B8591F). It is
 *    an agent like the others; the server makes it (agents.ts). Pressing it opens its own
 *    workshop (code-monkey.js) as well as selecting it in Talk: its work lives in its projects.
 *  - The panel (owner, 2026-11-23: "Each time you click one, there's a list of folders that is
 *    highlighted and a list of folders that is grayed out. The highlighted ones are on top.
 *    Those are the domains that the bot in question often operates from. If you click any of the
 *    folders, it will highlight many of the bots that work frequently in that folder. It'll also
 *    give you a list of recent sessions related to that folder. If you click a bot, it'll give
 *    you a list of recent sessions related to that bot under history."): pressing an agent (or
 *    BeeZilla) opens a column beside the strip with its folders of the brain (lit on top, grey
 *    below) and its History. Pressing a folder lights up the bots that work there, lists the
 *    recent conversations about it, and opens the Memory tab at that folder, with the breadcrumb
 *    back to brain (brain.js). Like Discord: servers down the left, their channels beside them.
 *    Only Esc or its X closes it; its right edge makes it wider or narrower.
 *  - The whole interface wears the colour of the agent you are talking to (owner: "change the
 *    standard color based on the one you have loaded of the button and the interface"): the Talk
 *    button, the open place in the row, links and focus rings (agents.css). BeeZilla's own is
 *    the yellow. The privacy modes keep their green, yellow and red whoever is talking.
 *
 * Talk lends one door: window.BeeZillaTalk.talkAs(agent) (talk.html). This file lends
 * window.BeeZillaAgents to it: paint(agent) dresses the header (button colour, face, name,
 * the words in the box), update(agent) and noteSession(id, sessionId) keep the strip honest.
 */
(function () {
  "use strict";
  if (window.BeeZillaAgents) return;

  var API = "/api/buzzy/agents";
  var RAIL_W = 72;
  var OPEN_W = 248;
  var OPEN_MIN = 200;
  var OPEN_MAX = 420;
  var SIZES = { s: 36, m: 46, l: 56 };
  // In the strip every agent, colony and the plus is a hexagon tile (.bzag-hex in agents.css; owner,
  // 2026-12-23: "All those buttons have to be hexagonal"). A hexagon is narrower than it is tall, so
  // its box is a little bigger than the face inside it: 64 px tall is 55 px wide, the faces' column.
  var TILES = { s: 44, m: 54, l: 64 };
  var LS_OPEN = "bz.agents.open";
  var LS_W = "bz.agents.w";
  var TALK = "/buzzy/talk";
  var BRAIN_API = "/api/buzzy/brain";
  // Not /api/buzzy/hive: that answers for the page where BeeZillas of different people meet (hivePerson.ts).
  var HIVE_API = "/api/buzzy/agents/talk";
  var HIVE_PAGE = "/buzzy/hive";
  var HIVE_EVERY = 4000;                       // how often an open Hive asks for new lines
  var HIVE_SHOWN = 200;                        // the most lines the window holds
  var PANEL_W = 300;
  var PANEL_MIN = 240;
  var PANEL_MAX = 480;
  var LS_PW = "bz.agents.panelW";
  // The brain's branches (src/lib/buzzy/brainMap.ts): a colour and a shape each, the same in the
  // Memory tab (brain.js), so a folder always says which part of the brain it is in.
  var BRANCH = {
    brain: { color: "#F472B6", shape: "hexagon", label: "brain" },
    knowledge: { color: "#4DA3FF", shape: "circle", label: "knowledge" },
    systems: { color: "#2DD4BF", shape: "square", label: "systems" },
    assets: { color: "#A78BFA", shape: "triangle", label: "assets" },
  };
  var FACES = ["✅", "🗓️", "✉️", "💰", "🧾", "✈️", "🏠", "📚", "🧸", "🐶", "🌱", "🎵", "📷", "🎬", "✍️", "📱", "📰", "⚖️", "🚗", "💼", "🤝", "📣", "🔎", "💻", "🎮", "🍳", "🛒", "🏋️", "🩺", "🎁", "🎉", "💡", "✨"];

  var root = document.documentElement;
  var phone = window.matchMedia ? window.matchMedia("(max-width: 700px)") : { matches: false, addEventListener: function () {} };
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // The page-level state: what the server said, and how the strip is showing.
  var S = {
    bzilla: null,
    agents: [],
    colonies: [],         // [{ id, name, purpose, open, agentIds: [] }]
    layout: [],           // the top-level order: [{ type: "agent"|"colony", id }]
    colors: [],
    hive: { messages: [], lastId: 0, timer: 0, seq: 0, busy: false, loaded: false, locked: false, error: "", atBottom: true },
    creatures: [],
    open: false,
    width: OPEN_W,
    current: "bzilla",    // the id of the agent whose conversation is open ("bzilla" for none)
    loaded: false,
    failed: false,
    // The panel beside the strip: whose it is, and whether it shows the agent or one folder.
    panel: { open: false, agentId: null, view: "agent", folder: null, data: null, info: null, seq: 0, width: PANEL_W },
    highlight: null,      // the ids of the bots lit up for the folder in view (null: none)
    folderSeq: 0,
  };
  var rail = null, scroll = null, inner = null, peek = null, hiveWin = null, hiveFrom = null, list = null, addRow = null, addBtn = null, toggleBtn = null, edge = null, msgEl = null, tab = null;
  var modal = null, modalOpener = null;
  var panel = null, panelHead = null, panelBody = null, panelEdge = null;
  var retryTimer = 0, msgTimer = 0;
  var readyResolve;
  var ready = new Promise(function (r) { readyResolve = r; });

  // ── tiny helpers ─────────────────────────────────────────────────────────
  function lsGet(k) { try { return window.localStorage.getItem(k); } catch { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } }
  function el(tag, cls, attrs) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k]); });
    return n;
  }
  function svg(html) {
    var w = document.createElement("span");
    w.innerHTML = html;
    return w.firstChild;
  }
  var ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  var ICON_CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  var ICON_MORE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10h4v4H3zM10 10h4v4h-4zM17 10h4v4h-4z"/></svg>';
  // The Hive's logo: three cells of a honeycomb, drawn from their centres so the corners are exact.
  // A stand-in until there is a designed logo, which replaces this one line and nothing else.
  function hexPath(cx, cy, r) {
    var pts = [];
    for (var k = 0; k < 6; k++) {
      var a = (Math.PI / 180) * (60 * k - 30);
      pts.push((cx + r * Math.cos(a)).toFixed(2) + " " + (cy + r * Math.sin(a)).toFixed(2));
    }
    return "M" + pts.join("L") + "Z";
  }
  var ICON_HIVE = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="' + hexPath(8.3, 8.4, 4.6) + '" opacity="0.55"/>' +
    '<path d="' + hexPath(15.7, 8.4, 4.6) + '" opacity="0.8"/>' +
    '<path d="' + hexPath(12, 14.8, 4.6) + '"/></svg>';
  function safeImage(src) { return typeof src === "string" && /^\/buzzy\/zillas\/[a-z0-9-]+\.webp$/.test(src) ? src : "/buzzy/zillas/bee.webp"; }
  function safeColor(c) { return typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c) ? c : "#ffd40d"; }
  function pathNow() { return location.pathname.replace(/\.html$/, "").replace(/\/+$/, ""); }
  function wantsRail() {
    var p = pathNow();
    return /^\/buzzy(\/|$)/.test(p) && !/^\/buzzy\/(landing|login|shared|join)$/.test(p);
  }
  function api(method, path, body) {
    var opts = { method: method, credentials: "same-origin", headers: {} };
    if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (j) { return { status: r.status, ok: r.ok && !(j && j.ok === false), body: j || {} }; });
    });
  }

  // colour maths for the Talk button (a three-tone gradient from the agent's one colour)
  function rgb(hex) { var n = parseInt(safeColor(hex).slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function toHex(c) { return "#" + c.map(function (v) { return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"); }).join(""); }
  function mix(hex, other, t) { var a = rgb(hex), b = rgb(other); return toHex([0, 1, 2].map(function (i) { return a[i] + (b[i] - a[i]) * t; })); }
  function luminance(hex) {
    var c = rgb(hex).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) { var l1 = luminance(a), l2 = luminance(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }
  function inkFor(hex) { return contrast(hex, "#141414") >= contrast(hex, "#ffffff") ? "#141414" : "#ffffff"; }
  // The agent's colour as text on the dark page: the colour itself when it reads well enough
  // (4.5:1 on #0b0b0b), else the same colour lightened step by step until it does. Fills (the
  // Talk button, underlines) keep the exact colour; only words use this.
  function readable(hex) {
    for (var t = 0; t <= 1.0001; t += 0.05) {
      var c = t ? mix(hex, "#ffffff", t) : safeColor(hex);
      if (contrast(c, "#0b0b0b") >= 4.5) return c;
    }
    return "#ffffff";
  }

  // ── what an agent is, in words ───────────────────────────────────────────
  function isBz(a) { return !!a && a.id === "bzilla"; }
  function isSet(a) { return isBz(a) || !!(a && (a.ready || a.role)); }
  function jobWords(a) {
    if (isBz(a)) return a.role || "your executive assistant";
    return a.role ? "helps with " + a.role : "waiting for a job";
  }
  function tipFor(a) {
    if (isBz(a)) return a.name + ": " + jobWords(a);
    return isSet(a) ? a.name + " " + jobWords(a) : a.name + " is waiting for a job. Press it to tell it what to take care of.";
  }
  // What it is when it goes on the Idea Board: a picture card with its name and job.
  function cardFor(a) {
    return {
      kind: "image",
      title: isBz(a) ? a.name : a.name + (a.role ? ", helps with " + a.role : ""),
      url: safeImage(a.image),
      contentType: "image/webp",
      body: isBz(a) ? "Your executive assistant, who looks after all your Zilla agents." : (a.role ? a.name + " is your Zilla agent for " + a.role + "." : a.name + " is a Zilla agent waiting for a job."),
    };
  }

  // ── the faces ────────────────────────────────────────────────────────────
  // BeeZilla's face here is the animated one at the top left (nav.js BeeZillaFace; BeeZilla made
  // it itself, brand/zilla-icon/README.md), never a second picture of it. The owner, 2026-12-02:
  // "the BeeZilla logo on the top left and the BeeZilla … in the logo itself … those should be
  // the same, and both should be animated properly." While you talk to BeeZilla it wears the
  // top-left face's mood (working, talking…); while you talk to another agent, whose face is
  // the top-left one then, BeeZilla rests (idle).
  var FACE_DIR = "/buzzy/brand/zilla-icon/";
  function beeFaceSrc() {
    var dir = (window.BeeZillaFace && window.BeeZillaFace.dir) || FACE_DIR;
    if (!root.hasAttribute("data-bz-agent")) {
      var top = document.querySelector(".bz-brand img.bz-face");
      var now = top && top.getAttribute("data-bz-face");
      if (now && now.indexOf(dir) === 0) return now;
    }
    return dir + "idle.gif";
  }
  function beeFace(img) {
    var src = beeFaceSrc();
    img.setAttribute("data-bz-bee-face", "");
    if (img.getAttribute("data-bz-face") === src) return img;
    // nav.js draws the first frame for someone who asks for less motion.
    if (window.BeeZillaFace) window.BeeZillaFace.set(img, src);
    else { img.setAttribute("data-bz-face", src); img.src = src; }
    return img;
  }
  function syncBeeFaces() {
    Array.prototype.forEach.call(document.querySelectorAll("img[data-bz-bee-face]"), beeFace);
  }
  // In a list of conversations the same face stands still (its first frame, idle): only the top
  // left and the strip move, not every row that BeeZilla spoke in.
  function beeStill(img) {
    var src = ((window.BeeZillaFace && window.BeeZillaFace.dir) || FACE_DIR) + "idle.gif";
    img.setAttribute("data-bz-bee-still", "");
    img.setAttribute("data-bz-face-still", "");
    if (window.BeeZillaFace) window.BeeZillaFace.set(img, src);
    else { img.setAttribute("data-bz-face", src); img.src = src; }
    return img;
  }
  function avatar(a, px, still, tile) {
    var av = el("span", "bzag-av");
    av.style.setProperty("--s", px + "px");
    if (!isBz(a) && a.role && a.face) {
      var ring = el("span", "bzag-ring bzag-hex");
      var face = el("span", "bzag-face");
      face.textContent = a.face;
      ring.appendChild(face);
      av.appendChild(ring);
      var badge = el("img", "bzag-badge", { alt: "", src: safeImage(a.image), draggable: "false" });
      av.appendChild(badge);
    } else if (isBz(a)) {
      var bee = el("img", "bzag-pic", { alt: "", draggable: "false" });
      av.appendChild(still ? beeStill(bee) : beeFace(bee));
    } else if (tile) {
      // Its picture inside the hexagon, clear of the slants, with what you can see of it centred.
      var frame = el("span", "bzag-ring bzag-hex");
      frame.appendChild(pic(a, px * 0.66));
      av.appendChild(frame);
    } else {
      av.appendChild(el("img", "bzag-pic", { alt: "", src: safeImage(a.image), draggable: "false" }));
    }
    return av;
  }
  function sizeOf(a) { return isBz(a) ? SIZES[a.size] || SIZES.l : TILES[a && a.size] || TILES.m; }

  // ── a picture that fills its box ─────────────────────────────────────────
  // The Zilla pictures are 256 px squares with different see-through margins (the monkey's body
  // sits low, the bunny's ears reach the top), so centring the whole file puts some of them "on
  // the floor" of a button (owner, 2026-12-08). pic() centres what you can SEE instead: it scales
  // the file so its opaque box fills the square and shifts that box to the middle. Every colour of
  // a family has the same shape, so the table is per family: [x0, y0, x1, y1] in a 256 px file
  // (measured from the alpha channel; scripts/test-zilla-fit.mjs keeps it honest). BeeZilla's face
  // is the 128 px idle.gif, measured the same way.
  var FIT = {
    bee: [23, 45, 232, 246],
    bull: [22, 73, 233, 246],
    bunny: [23, 8, 232, 247],
    frog: [15, 94, 241, 247],
    monkey: [14, 79, 240, 246],
  };
  var FIT_BEE_FACE = [19, 18, 108, 108];
  function fitBox(img) {
    // BeeZilla's face (beeFace/beeStill mark their <img>) is the 128 px gif, whatever frame or
    // mood the top-left face has swapped in; the table is by what the picture IS, not its src.
    if (img.hasAttribute("data-bz-bee-face") || img.hasAttribute("data-bz-bee-still")) return { box: FIT_BEE_FACE, n: 128 };
    var m = /^\/buzzy\/zillas\/([a-z]+)(?:-[a-z]+)?\.webp$/.exec(img.getAttribute("src") || "");
    if (m && FIT[m[1]]) return { box: FIT[m[1]], n: 256 };
    return null;
  }
  function fitPlace(img, s) {
    var f = fitBox(img);
    if (!f) { // a picture the person uploaded: the whole thing, contained, in the middle
      img.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;object-fit:contain";
      return;
    }
    var b = f.box, k = s / Math.max(b[2] - b[0], b[3] - b[1]), d = f.n * k;
    img.style.cssText = "position:absolute;width:" + d + "px;height:" + d + "px;left:" + (s / 2 - (b[0] + b[2]) / 2 * k) + "px;top:" + (s / 2 - (b[1] + b[3]) / 2 * k) + "px;max-width:none";
  }
  function pic(who, px) {
    var a = typeof who === "string" ? byId(who) : who;
    var s = Math.max(1, Math.round(+px) || 24);
    var box = el("span", "bz-fitpic");
    box.style.width = s + "px"; box.style.height = s + "px";
    var img = el("img", "", { alt: "", draggable: "false" });
    if (isBz(a) || who === "bzilla") beeStill(img); // idle.gif: its box never changes
    else img.src = safeImage(a && a.image);
    fitPlace(img, s);
    // beeFace's set() may swap the picture later (syncBeeFaces); look again when the new one loads.
    img.addEventListener("load", function () { fitPlace(img, s); });
    box.appendChild(img);
    return box;
  }

  function rowFor(a, colony) {
    var li = el("li", "bzag-row" + (colony ? " in-colony" : ""));
    var set = isSet(a);
    var item = el("div", "bzag-item" + (set ? "" : " is-unset"), {
      role: "button",
      tabindex: "0",
      draggable: "true",
      "data-agent": a.id,
      "aria-label": isBz(a) ? a.name + ", " + jobWords(a) : set ? a.name + ", " + jobWords(a) : a.name + ", waiting for a job",
    });
    item.style.setProperty("--c", safeColor(a.color));
    item.setAttribute("data-tip", tipFor(a));
    var slot = el("span", "bzag-slot");
    slot.appendChild(avatar(a, sizeOf(a), false, true));
    item.appendChild(slot);
    var text = el("span", "bzag-text");
    var name = el("span", "bzag-name"); name.textContent = a.name;
    var role = el("span", "bzag-role"); role.textContent = jobWords(a);
    text.appendChild(name); text.appendChild(role);
    item.appendChild(text);
    if (S.current === a.id) item.setAttribute("aria-current", "true");
    li.appendChild(item);
    if (!isBz(a)) {
      var more = el("button", "bzag-more", { type: "button", "aria-label": "Edit " + a.name, "data-more": a.id });
      more.appendChild(svg(ICON_MORE));
      li.appendChild(more);
    }
    return li;
  }

  function render() {
    if (!rail) return;
    var keep = document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute("data-agent") : null;
    var keepColony = document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute("data-colony") : null;
    var keepHive = !!(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains("bzag-hive"));
    var first = !list.firstChild;
    var scrolled = scroll ? scroll.scrollTop : 0;
    list.textContent = "";
    list.appendChild(hiveRow());
    if (S.bzilla) list.appendChild(rowFor(S.bzilla, null));
    // The order is the server's layout: agents and colonies together; an open colony shows
    // its agents under it. Anything the layout forgot (a stale answer) still shows, last.
    var shown = {};
    S.layout.forEach(function (it) {
      if (it.type === "colony") {
        var c = colonyById(it.id);
        if (!c) return;
        list.appendChild(colonyRow(c));
        membersOf(c).forEach(function (a) { shown[a.id] = true; if (c.open) list.appendChild(rowFor(a, c)); });
      } else {
        var a = byId(it.id);
        if (a && !a.colonyId) { shown[a.id] = true; list.appendChild(rowFor(a, null)); }
      }
    });
    S.agents.forEach(function (a) { if (!shown[a.id]) list.appendChild(rowFor(a, null)); });
    syncTitles();
    if (first) hideHiveAbove(); else if (scroll) scroll.scrollTop = scrolled;
    if (keepHive) { var hv = list.querySelector(".bzag-hive"); if (hv) hv.focus({ preventScroll: true }); }
    else if (keep) { var again = list.querySelector('[data-agent="' + keep + '"]'); if (again) again.focus({ preventScroll: true }); }
    else if (keepColony) { var c2 = list.querySelector('[data-colony="' + keepColony + '"]'); if (c2) c2.focus({ preventScroll: true }); }
    paintPeek();
    root.setAttribute("data-bz-agent-count", String(S.agents.length));
    // The dot with how many questions wait, on BeeZilla's face (ask-bar.js).
    if (window.BeeZillaAsk) window.BeeZillaAsk.mark();
  }
  // The strip shows faces only, so each face carries its words as a tooltip; opened, the
  // words are on the page and the tooltip would only repeat them.
  function syncTitles() {
    if (!rail) return;
    var open = root.classList.contains("bz-agents-open") || root.classList.contains("bz-agents-drawer");
    Array.prototype.forEach.call(rail.querySelectorAll(".bzag-item"), function (n) {
      if (open) { n.removeAttribute("title"); n.removeAttribute("data-bz-tip"); }
      else if (!n.hasAttribute("data-bz-tip")) n.setAttribute("title", n.getAttribute("data-tip") || "");
    });
    if (addBtn) {
      if (open) { addBtn.removeAttribute("title"); addBtn.removeAttribute("data-bz-tip"); }
      else if (!addBtn.hasAttribute("data-bz-tip")) addBtn.setAttribute("title", "Add an agent");
    }
  }

  // ── colonies ─────────────────────────────────────────────────────────────
  function colonyById(id) { return S.colonies.filter(function (c) { return c.id === id; })[0] || null; }
  function membersOf(c) { return c.agentIds.map(function (id) { return byId(id); }).filter(Boolean); }
  function colonyName(c) { return c.name || "New colony"; }
  function colonyWords(c) {
    if (c.purpose) return c.purpose;
    var n = membersOf(c).length;
    return n + (n === 1 ? " agent" : " agents");
  }
  // A colony on the Idea Board: a note with its purpose and who is in it.
  function colonyCard(c) {
    var who = membersOf(c).map(function (a) { return a.name + (a.role ? " (helps with " + a.role + ")" : ""); });
    return { kind: "note", title: "Colony: " + colonyName(c), body: (c.purpose ? c.purpose + "\n" : "") + "Agents: " + (who.join(", ") || "none yet") };
  }
  function colonyRow(c) {
    var li = el("li", "bzag-row bzag-colony-row");
    var item = el("div", "bzag-item bzag-colony", {
      role: "button", tabindex: "0", draggable: "true", "data-colony": c.id,
      "aria-expanded": c.open ? "true" : "false",
      "aria-label": "Colony " + colonyName(c) + ", " + colonyWords(c) + (c.open ? ", open" : ", closed"),
    });
    item.style.setProperty("--c", "var(--bz-accent)");
    item.setAttribute("data-tip", "Colony " + colonyName(c) + ": " + colonyWords(c) + ". Press to " + (c.open ? "close" : "open") + " it.");
    var slot = el("span", "bzag-slot");
    var folder = el("span", "bzag-folder bzag-hex");
    folder.style.setProperty("--s", TILES.m + "px");
    membersOf(c).slice(0, 4).forEach(function (a) { folder.appendChild(el("img", "", { alt: "", src: safeImage(a.image), draggable: "false" })); });
    slot.appendChild(folder);
    item.appendChild(slot);
    var text = el("span", "bzag-text");
    var name = el("span", "bzag-name"); name.textContent = colonyName(c);
    var words = el("span", "bzag-role"); words.textContent = colonyWords(c);
    text.appendChild(name); text.appendChild(words);
    item.appendChild(text);
    var fold = el("span", "bzag-fold");
    fold.appendChild(svg(ICON_CHEV));
    item.appendChild(fold);
    li.appendChild(item);
    var more = el("button", "bzag-more", { type: "button", "aria-label": "Edit colony " + colonyName(c), "data-more-colony": c.id });
    more.appendChild(svg(ICON_MORE));
    li.appendChild(more);
    return li;
  }
  function toggleColony(id) {
    var c = colonyById(id);
    if (!c) return;
    c.open = !c.open;
    render();
    api("PATCH", API + "/colonies/" + encodeURIComponent(id), { open: c.open }).catch(function () { /* the order on screen is what you see; the next load settles it */ });
  }

  // The examples in the naming window are chosen from what the agents inside help with:
  // "These agents are dedicated to my real estate business", "…my personal productivity",
  // "…fun and hobbies" (owner, 2026-11-21).
  var THEMES = [
    { re: /real estate|propert|landlord|tenant|rental|mortgage|listing|house|apartment|lease/i, name: "Real estate", purpose: "These agents are dedicated to my real estate business" },
    { re: /to-?do|task|calendar|schedul|e-?mail|inbox|reminder|notes?\b|organi[sz]|productiv|plan(?:ning)?\b|meeting/i, name: "Personal productivity", purpose: "These agents are dedicated to my personal productivity" },
    { re: /music|game|gaming|hobb|movie|film|photo|garden|craft|sport|travel|trip|vacation|fun\b|book|read|cook|recipe|bak|art\b|draw/i, name: "Fun and hobbies", purpose: "These agents are dedicated to my fun and hobbies" },
    { re: /budget|tax|bills?\b|invoice|money|financ|account|invest|expens|payroll/i, name: "Bookkeeping", purpose: "These agents are dedicated to my bookkeeping" },
    { re: /research|\bsources?\b|\bfacts?\b|\bdata\b|analy[sz]|survey/i, name: "Research", purpose: "These agents are dedicated to my research" },
    { re: /school|homework|study|learn|class|course|exam|tutor|language/i, name: "Learning", purpose: "These agents are dedicated to my learning" },
    { re: /sales|customer|client|market|crm|\bads?\b|campaign|social media|brand|shop|store|etsy|business/i, name: "My business", purpose: "These agents are dedicated to my business" },
    { re: /\bwrit|\bblog|\bstor(?:y|ies)\b|novel|poem|newsletter|\bscripts?\b|\bedit/i, name: "Writing", purpose: "These agents are dedicated to my writing" },
  ];
  function colonyExamples(members) {
    var text = members.map(function (a) { return (a.role || "") + " " + (a.name || ""); }).join(" ");
    var best = null, bestN = 0;
    THEMES.forEach(function (t) {
      var m = text.match(new RegExp(t.re.source, "gi"));
      var n = m ? m.length : 0;
      if (n > bestN) { best = t; bestN = n; }
    });
    return best || { name: "My agents", purpose: "These agents are dedicated to…" };
  }

  // The layout: the top-level order as the server takes it, [{ agent: id } | { colony: id, agents: [ids] }].
  function itemsNow() {
    return S.layout.map(function (it) {
      if (it.type === "colony") { var c = colonyById(it.id); return { colony: it.id, agents: c ? c.agentIds.slice() : [] }; }
      return { agent: it.id };
    });
  }
  function withoutAgent(items, id) {
    return items.filter(function (it) { return it.agent !== id; })
      .map(function (it) { return it.colony ? { colony: it.colony, agents: it.agents.filter(function (x) { return x !== id; }) } : it; })
      .filter(function (it) { return !(it.colony && !it.agents.length); });   // a colony with nobody in it is gone
  }
  function topIndex(items, target) {
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (target.agent && (it.agent === target.agent || (it.agents && it.agents.indexOf(target.agent) >= 0))) return i;
      if (target.colony && it.colony === target.colony) return i;
    }
    return -1;
  }
  // Where an agent goes: next to another agent (inside its colony, if it is in one), next to
  // a colony, into a colony, or (no target) to the end.
  function moveAgentTo(id, target, where) {
    var items = withoutAgent(itemsNow(), id);
    if (!target) { items.push({ agent: id }); return items; }
    if (target.colony && where === "into") {
      var into = items.filter(function (it) { return it.colony === target.colony; })[0];
      if (into) { into.agents.push(id); return items; }
      items.push({ agent: id });
      return items;
    }
    if (target.agent) {
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.agents && it.agents.indexOf(target.agent) >= 0) {
          it.agents.splice(it.agents.indexOf(target.agent) + (where === "after" ? 1 : 0), 0, id);
          return items;
        }
      }
    }
    var at = topIndex(items, target);
    if (at < 0) { items.push({ agent: id }); return items; }
    items.splice(at + (where === "after" ? 1 : 0), 0, { agent: id });
    return items;
  }
  function moveColonyTo(id, target, where) {
    var items = itemsNow();
    var me = items.filter(function (it) { return it.colony === id; })[0];
    if (!me) return items;
    items = items.filter(function (it) { return it !== me; });
    var at = target ? topIndex(items, target) : -1;
    if (at < 0) { items.push(me); return items; }
    items.splice(at + (where === "after" ? 1 : 0), 0, me);
    return items;
  }
  function applyLocal(items) {
    var cols = [];
    var inColony = {};
    S.layout = items.map(function (it) {
      if (it.colony) {
        var old = colonyById(it.colony) || { id: it.colony, name: "", purpose: "", open: true };
        cols.push({ id: old.id, name: old.name, purpose: old.purpose, open: old.open, agentIds: it.agents.slice() });
        it.agents.forEach(function (a) { inColony[a] = it.colony; });
        return { type: "colony", id: it.colony };
      }
      return { type: "agent", id: it.agent };
    });
    S.colonies = cols;
    S.agents.forEach(function (a) { a.colonyId = inColony[a.id] || null; });
    render();
  }
  // Take the server's order (and who is in which colony) as the truth.
  function adopt(b) {
    if (!b) return;
    if (Array.isArray(b.colonies)) S.colonies = b.colonies;
    if (Array.isArray(b.layout)) S.layout = b.layout;
    if (Array.isArray(b.agents)) b.agents.forEach(function (m) { var a = byId(m.id); if (a) a.colonyId = m.colonyId || null; });
    render();
  }
  // The move shows at once; the server keeps it. If the server refuses, its order comes back.
  function saveItems(items) {
    applyLocal(items);
    return api("PUT", API + "/layout", { items: items }).then(function (res) {
      if (!res.ok) throw new Error("layout");
      adopt(res.body);
    }).catch(function () {
      say("That move couldn't be saved. Putting things back.");
      load();
    });
  }

  // Dragging inside the strip. `drag` is what is being carried; the row under the pointer
  // shows where it would land: a line above or below, or a dashed ring for "into".
  var drag = null, dropRow = null;
  function clearMark() {
    if (dropRow) dropRow.classList.remove("bzag-drop-before", "bzag-drop-after", "bzag-drop-into");
    dropRow = null;
  }
  function mark(li, zone) {
    if (dropRow !== li) clearMark();
    dropRow = li;
    li.classList.remove("bzag-drop-before", "bzag-drop-after", "bzag-drop-into");
    li.classList.add("bzag-drop-" + zone);
  }
  function endDrag() {
    clearMark();
    drag = null;
    if (rail) Array.prototype.forEach.call(rail.querySelectorAll(".bzag-dragging"), function (n) { n.classList.remove("bzag-dragging"); });
  }
  function zoneFor(e, li, canInto) {
    var r = li.getBoundingClientRect();
    var f = r.height ? (e.clientY - r.top) / r.height : 0.5;
    if (canInto) return f < 0.28 ? "before" : f > 0.72 ? "after" : "into";
    return f < 0.5 ? "before" : "after";
  }
  // What the pointer is over, and what dropping there would do. null: nothing here takes it.
  function dropTarget(e) {
    if (!drag) return null;
    var item = e.target.closest && e.target.closest(".bzag-item");
    if (!item) {
      var bare = e.target === scroll || e.target === inner || e.target === list || (e.target.closest && e.target.closest(".bzag-addrow"));
      return bare ? { end: true } : null;
    }
    var li = item.closest(".bzag-row");
    var aid = item.getAttribute("data-agent");
    var cid = item.getAttribute("data-colony");
    if (item.classList.contains("bzag-hive")) return { li: li.nextElementSibling || li, first: true };   // nothing goes above BeeZilla
    if (aid === "bzilla") return { li: li, first: true };            // BeeZilla stays on top: under her is the first place
    if (cid) return { li: li, target: { colony: cid }, zone: zoneFor(e, li, !!drag.agent) };
    var a = byId(aid);
    if (!a || drag.agent === aid) return { self: true };
    var canMake = !!drag.agent && !a.colonyId;                         // agent onto agent: two loose agents make a colony
    return { li: li, target: { agent: aid }, zone: zoneFor(e, li, canMake) };
  }
  function firstPlace() {
    var f = S.layout[0];
    return f ? (f.type === "colony" ? { colony: f.id } : { agent: f.id }) : null;
  }
  function dropOn(d, t) {
    if (t.self) return;
    var target = t.end ? null : t.first ? firstPlace() : t.target;
    var zone = t.end ? null : t.first ? "before" : t.zone;
    if (d.colony) {
      if (target && target.colony === d.colony) return;
      saveItems(moveColonyTo(d.colony, target, zone === "into" ? "after" : zone));
      return;
    }
    if (target && target.agent === d.agent) return;
    if (target && target.agent && zone === "into") { makeColony(d.agent, target.agent); return; }
    saveItems(moveAgentTo(d.agent, target, zone || "after"));
  }

  // Two agents, one dropped on the other: the window that names the colony they make.
  function makeColony(draggedId, targetId) {
    var a = byId(draggedId), b = byId(targetId);
    if (!a || !b) return;
    colonyDialog({
      members: [b, a],
      onSave: function (name, purpose) {
        return api("POST", API + "/colonies", { name: name, purpose: purpose, agents: [targetId, draggedId] }).then(function (res) {
          if (!res.ok) return (res.body && res.body.error) || "That colony couldn't be made. Try again.";
          adopt(res.body);
          return "";
        });
      },
    });
  }

  // ── two faces: the bots that spoke to each other ─────────────────────────
  // Owner, 2026-11-30: "when they do, they see each other's face. Like not the bots, but you will
  // see in the session. The two faces of a box that spoke to each other in session". The server
  // says who spoke (agentTalk.ts: [{ id, name }], the conversation's own bot first) and this draws
  // them with the strip's own pictures, overlapping, so a list row or a line in Talk shows at a
  // glance which bots talked. A bot that has since been removed still shows, as a plain ring with
  // its initial and its name in words.
  if (window.BeeZillaPanels) {
    window.BeeZillaPanels.register("agent", closePanel);
    window.BeeZillaPanels.register("hive", closeHive);
  }
  function partyBot(p) { return p && p.id ? (p.id === "bzilla" ? S.bzilla : byId(p.id)) : null; }
  function faceOf(p, px) {
    var a = partyBot(p);
    if (a) {
      var av = avatar(a, px, true);
      av.style.setProperty("--c", safeColor(a.color));
      return av;
    }
    var gone = el("span", "bzag-av bzag-gone");
    gone.style.setProperty("--s", px + "px");
    var ring = el("span", "bzag-ring bzag-hex");
    var f = el("span", "bzag-face bzag-initial");
    f.textContent = (String((p && p.name) || "?").trim().charAt(0) || "?").toUpperCase();
    ring.appendChild(f);
    gone.appendChild(ring);
    return gone;
  }
  function namesOf(list) {
    var names = list.map(function (p) { var a = partyBot(p); return (a && a.name) || (p && p.name) || "An agent"; });
    return names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names.join("");
  }
  // Up to three faces, overlapping, and "+2" for the rest. Labelled with their names in words.
  function facesEl(list, px) {
    var who = (Array.isArray(list) ? list : []).filter(function (p) { return p && p.id; });
    // Several faces in one row keep only the faces themselves (no corner Zilla), each on its own disc.
    var box = el("span", "bz-faces" + (who.length > 1 ? " bz-faces-many" : ""), { role: "img" });
    box.style.setProperty("--s", (px || 24) + "px");
    box.setAttribute("aria-label", who.length > 1 ? namesOf(who) + " spoke here" : namesOf(who));
    box.title = box.getAttribute("aria-label");
    who.slice(0, 3).forEach(function (p) { box.appendChild(faceOf(p, px || 24)); });
    if (who.length > 3) box.appendChild(words("span", "bz-faces-more", "+" + (who.length - 3)));
    return box;
  }
  // A page can leave <span data-bz-faces='[{"id":…,"name":…}]' data-bz-px="24"></span> where faces
  // belong (Talk builds its conversation as text); this fills each one, and fills them all again
  // once the strip knows the person's bots, so a face drawn before that is drawn right.
  function fillFaces(scope) {
    var at = scope && scope.querySelectorAll ? scope : document;
    Array.prototype.forEach.call(at.querySelectorAll("[data-bz-faces]"), function (n) {
      var list;
      try { list = JSON.parse(n.getAttribute("data-bz-faces") || "[]"); } catch { list = []; }
      var px = parseInt(n.getAttribute("data-bz-px") || "", 10) || 24;
      n.textContent = "";
      n.appendChild(facesEl(list, px));
    });
  }

  // ── the Hive ─────────────────────────────────────────────────────────────
  // Where the person's agents ask BeeZilla for help and she asks them. The row waits above
  // BeeZilla: the strip starts scrolled past it, however few agents there are, and the piece at
  // the top (peek) says it is there. Both open the same window.
  function hiveRow() {
    var li = el("li", "bzag-row bzag-hive-row");
    var item = el("div", "bzag-item bzag-hive", {
      role: "button", tabindex: "0", "data-hive": "1",
      "aria-label": "Hive, where your agents ask each other for help",
    });
    item.style.setProperty("--c", "var(--bz-accent)");
    item.setAttribute("data-tip", "Hive: your agents ask each other for help, and the way to other people\u2019s BeeZillas.");
    var slot = el("span", "bzag-slot");
    var box = el("span", "bzag-hexbox");
    box.appendChild(svg(ICON_HIVE));
    slot.appendChild(box);
    item.appendChild(slot);
    var text = el("span", "bzag-text");
    text.appendChild(words("span", "bzag-name", "Hive"));
    text.appendChild(words("span", "bzag-role", "your agents asking each other"));
    item.appendChild(text);
    li.appendChild(item);
    return li;
  }
  function hiveHeight() {
    var r = list && list.querySelector(".bzag-hive-row");
    return (r && r.offsetHeight) || 64;
  }
  function hideHiveAbove() {
    if (!scroll) return;
    scroll.style.setProperty("--hive-h", hiveHeight() + "px");
    scroll.scrollTop = hiveHeight();
  }
  // The piece shows whenever the row itself does not show whole.
  function paintPeek() {
    if (!peek || !scroll) return;
    var gone = scroll.scrollTop <= 6;
    if (gone && document.activeElement === peek) { var row = list.querySelector(".bzag-hive"); if (row) row.focus({ preventScroll: true }); }
    peek.hidden = gone;
  }
  function clock(at) {
    var d = new Date(at);
    if (isNaN(d)) return "";
    var time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + time;
  }
  function hiveLine(m) {
    if (m.kind === "note") {
      var n = words("p", "bzh-note", m.body + " ");
      n.appendChild(words("time", "", clock(m.at)));
      return n;
    }
    var asked = m.kind === "ask";
    var said = (m.fromName || "An agent") + (asked ? " asked " : " answered ") + (m.toName || "an agent");
    var card = el("article", "bzh-msg " + (asked ? "is-ask" : "is-answer"), { draggable: "true", "aria-label": said });
    card.setAttribute("data-bz-card", JSON.stringify({ kind: "note", title: said.slice(0, 120), body: String(m.body || "").slice(0, 2000) }));
    var head = el("div", "bzh-head");
    var face = facesEl([{ id: m.fromId, name: m.fromName }], 30);
    face.setAttribute("aria-hidden", "true");                 // the line beside it says who
    head.appendChild(face);
    var line = el("span", "bzh-line");
    line.appendChild(words("b", "", m.fromName || "An agent"));
    line.appendChild(words("span", "", asked ? " asked " : " answered "));
    line.appendChild(words("b", "", m.toName || "an agent"));
    head.appendChild(line);
    head.appendChild(words("time", "", clock(m.at)));
    card.appendChild(head);
    card.appendChild(words("p", "bzh-body", m.body));
    return card;
  }
  // Lockdown: nothing goes to the Hive and nothing comes from it (decided 2026-12-23), so the window
  // says so and shows nothing else. The server says it (it knows every device); the page's own
  // control says it a moment sooner.
  function hiveLocked() {
    try { return S.hive.locked || (!!window.bzPrivacy && window.bzPrivacy() === "lockdown"); } catch { return S.hive.locked; }
  }
  function forgetHive() { S.hive.messages = []; S.hive.lastId = 0; S.hive.loaded = false; S.hive.error = ""; S.hive.atBottom = true; }
  function hiveSays() {
    if (hiveLocked()) return "Lockdown is on, so nothing goes to the Hive.";
    if (S.hive.error) return S.hive.error;
    if (!S.hive.loaded) return "Loading the Hive\u2026";
    return "Nothing here yet. When one of your agents asks BeeZilla for help, or she asks one of them, you can watch it here.";
  }
  // The way to the page where other people's BeeZillas are, with how many questions wait there. The
  // bar at the top has that number already (ask-bar.js), so nothing more is asked of the server.
  function paintTrade() {
    var link = hiveWin && hiveWin.querySelector(".bzh-trade");
    if (!link) return;
    link.hidden = hiveLocked() || pathNow() === HIVE_PAGE;
    var n = window.BeeZillaAsk ? window.BeeZillaAsk.waiting() : 0;
    var says = n ? (n === 1 ? "1 question waits for you" : n + " questions wait for you") : "They meet without names";
    var line = link.querySelector(".bzh-waits");
    line.classList.toggle("on", n > 0);
    if (line.textContent !== says) line.textContent = says;
  }
  // Only what is new is added, so a screen reader hears each line once and a selection survives.
  function paintHive(added) {
    if (!hiveWin) return;
    paintTrade();
    hiveWin.querySelector("#bzHiveWords").hidden = hiveLocked();   // in Lockdown only why
    var feed = hiveWin.querySelector(".bzh-feed");
    var empty = hiveWin.querySelector(".bzh-empty");
    empty.hidden = S.hive.messages.length > 0;
    feed.hidden = !empty.hidden;
    if (!empty.hidden && empty.textContent !== hiveSays()) empty.textContent = hiveSays();
    if (!added) feed.textContent = "";
    (added || S.hive.messages).forEach(function (m) { feed.appendChild(hiveLine(m)); });
    while (feed.children.length > S.hive.messages.length) feed.removeChild(feed.firstChild);
    if (S.hive.atBottom) feed.scrollTop = feed.scrollHeight;
  }
  function loadHive() {
    if (!hiveWin || S.hive.busy) return;
    paintTrade();
    var seq = S.hive.seq, fresh = !S.hive.loaded;
    S.hive.busy = true;
    api("GET", HIVE_API + (fresh ? "" : "?after=" + S.hive.lastId)).then(function (res) {
      if (seq !== S.hive.seq) return;
      S.hive.busy = false;
      if (!res.ok || !res.body || !Array.isArray(res.body.messages)) throw new Error("hive " + res.status);
      var got = res.body.messages, was = S.hive.error;
      S.hive.error = "";
      S.hive.locked = !!res.body.locked;
      // Lockdown was switched on or off somewhere else: the rest of this page should say so too.
      if (window.BeeZillaMode && window.BeeZillaMode.lookAgain && S.hive.locked !== (window.BeeZillaMode.get() === "lockdown")) window.BeeZillaMode.lookAgain();
      if (hiveLocked()) { forgetHive(); paintHive(); return; }
      S.hive.loaded = true;
      S.hive.messages = (fresh ? got : S.hive.messages.concat(got)).slice(-HIVE_SHOWN);
      if (S.hive.messages.length) S.hive.lastId = S.hive.messages[S.hive.messages.length - 1].id;
      if (fresh || was) paintHive(); else if (got.length) paintHive(got);
    }).catch(function () {
      if (seq !== S.hive.seq) return;
      S.hive.busy = false;                                    // the next tick tries again
      S.hive.error = "Couldn't load the Hive just now. Trying again in a moment.";
      if (!S.hive.messages.length) paintHive();
    });
  }
  function onHiveKey(e) {
    if (e.key !== "Escape" || !hiveWin || e.defaultPrevented) return;
    // A dialog, the phone drawer or a menu on top closes first; and Esc while typing in Talk is Talk's.
    if ((modal && modal.classList.contains("open")) || document.querySelector(".bzb-modal") || root.classList.contains("bz-agents-drawer")) return;
    var t = e.target;
    var typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    if (typing && !hiveWin.contains(t)) return;
    e.preventDefault();
    closeHive();
  }
  function closeHive() {
    if (!hiveWin) return;
    var had = hiveWin.contains(document.activeElement);
    clearInterval(S.hive.timer);
    S.hive.timer = 0;
    S.hive.seq++;
    S.hive.busy = false;
    hiveWin.remove();
    hiveWin = null;
    root.classList.remove("bz-hive-panel");
    document.removeEventListener("keydown", onHiveKey, true);
    if (!had) return;                                         // another panel took its place, or they are elsewhere
    var back = phone.matches ? tab : hiveFrom === "peek" && peek && !peek.hidden ? peek : list && list.querySelector(".bzag-hive");
    if (back) back.focus({ preventScroll: back !== tab });
  }
  // Not a modal: the page stays usable, so you can watch while you carry on. Only its X or Esc
  // closes it (or another side panel taking its place), never a press outside it.
  function openHive(from) {
    if (hiveWin) { if (phone.matches) closeDrawer(); hiveWin.focus({ preventScroll: true }); return; }
    if (phone.matches) closeDrawer();
    hiveFrom = from || "row";
    if (window.BeeZillaPanels) window.BeeZillaPanels.open("hive");
    root.classList.add("bz-hive-panel");
    hiveWin = el("section", "", {
      id: "bzHive", role: "dialog", "aria-labelledby": "bzHiveName", "aria-describedby": "bzHiveWords", tabindex: "-1",
      "data-bz-resize": "e", "data-bz-resize-anchor": "start", "data-bz-resize-key": "hive", "data-bz-resize-name": "the Hive",
      "data-bz-resize-min": "260 0", "data-bz-resize-max": "640 0",
    });
    var head = el("div", "bzh-top");
    var ico = el("span", "bzag-hexbox", { "aria-hidden": "true" });
    ico.appendChild(svg(ICON_HIVE));
    head.appendChild(ico);
    var ttl = el("div", "bzh-title");
    var h = words("h2", "", "Hive"); h.id = "bzHiveName";
    var sub = words("p", "", "Your own agents asking each other for help. Newest at the bottom."); sub.id = "bzHiveWords";
    ttl.appendChild(h); ttl.appendChild(sub);
    head.appendChild(ttl);
    var x = el("button", "bzh-x", { type: "button", "aria-label": "Close the Hive" });
    x.innerHTML = "&#10005;";
    head.appendChild(x);
    hiveWin.appendChild(head);
    var trade = el("a", "primary bzh-trade", { href: HIVE_PAGE, "data-bz-icon": "comb" });
    trade.appendChild(words("strong", "", "Trade with other people\u2019s BeeZillas"));
    trade.appendChild(words("span", "bzh-waits", ""));
    trade.addEventListener("click", function (e) {
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) setTimeout(closeHive, 0);   // once nav.js has taken the press
    });
    hiveWin.appendChild(trade);
    var feed = el("div", "bzh-feed", { role: "log", "aria-live": "polite", "aria-label": "What your agents asked each other", tabindex: "0" });
    hiveWin.appendChild(feed);
    hiveWin.appendChild(el("p", "bzh-empty", { role: "status" }));
    document.body.appendChild(hiveWin);
    if (window.ResizeObserver) {
      var watched = hiveWin;
      var ro = new ResizeObserver(function () {
        if (!watched.isConnected) { ro.disconnect(); return; }
        if (!phone.matches) root.style.setProperty("--bz-hive-w", watched.getBoundingClientRect().width + "px");
      });
      ro.observe(hiveWin);
    }
    S.hive.atBottom = true;
    S.hive.error = "";
    feed.addEventListener("scroll", function () { S.hive.atBottom = feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 24; });
    feed.addEventListener("dragstart", function (e) {
      var n = e.target.closest && e.target.closest("[data-bz-card]");
      if (!n) return;
      try { e.dataTransfer.setData("application/x-beezilla-card", n.getAttribute("data-bz-card")); e.dataTransfer.effectAllowed = "copy"; } catch { /* best effort */ }
    });
    x.addEventListener("click", closeHive);
    document.addEventListener("keydown", onHiveKey, true);
    if (hiveLocked()) forgetHive();
    paintHive();
    loadHive();
    S.hive.timer = setInterval(function () { if (!document.hidden) loadHive(); }, HIVE_EVERY);
    hiveWin.focus({ preventScroll: true });
  }

  // ── the panel: an agent's folders and its History ────────────────────────
  // Owner, 2026-11-23 (the whole of it is at the top of this file). A column beside the strip:
  // the agent's folders of the brain (lit on top, the most worked-in first; the rest of the brain
  // grey below, A to Z), then its recent conversations under History. A folder pressed here
  // lights up the bots that work in it, lists the recent conversations about it, and opens the
  // Memory tab at it (brain.js), with the breadcrumb back to brain.
  function shapeEl(kind, color, px) {
    var s = px || 14;
    var w = el("span", "bzap-shape", { "aria-hidden": "true" });
    var d = kind === "circle" ? '<circle cx="12" cy="12" r="8.5"/>'
      : kind === "square" ? '<rect x="4" y="4" width="16" height="16"/>'
      : kind === "triangle" ? '<path d="M12 3.6l9 16H3z" stroke-linejoin="miter"/>'
      : '<path d="M12 2.6L20.141 7.3V16.7L12 21.4L3.859 16.7V7.3Z" stroke-linejoin="miter"/>';
    w.innerHTML = '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '">' + d + "</svg>";
    w.style.setProperty("--bc", color);
    return w;
  }
  function branchFor(path) { return BRANCH[String(path || "").split("/")[0]] || BRANCH.brain; }
  function words(tag, cls, t) { var n = el(tag, cls); n.textContent = t == null ? "" : String(t); return n; }
  function ago(at) {
    var t = Date.parse(at);
    if (!t) return "";
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) { var m = Math.round(s / 60); return m + (m === 1 ? " minute ago" : " minutes ago"); }
    if (s < 86400) { var h = Math.round(s / 3600); return h + (h === 1 ? " hour ago" : " hours ago"); }
    var d = Math.round(s / 86400);
    return d === 1 ? "yesterday" : d + " days ago";
  }

  var phonePanelSaved = null;
  var phonePanelProps = ["position", "top", "right", "bottom", "left", "width", "height", "min-width", "max-width", "min-height", "max-height", "z-index"];
  function fitPhonePanel() {
    if (!panel) return;
    if (window.innerWidth <= 700) {
      if (!phonePanelSaved) {
        phonePanelSaved = {};
        phonePanelProps.forEach(function (p) { phonePanelSaved[p] = [panel.style.getPropertyValue(p), panel.style.getPropertyPriority(p)]; });
      }
      var values = {position:"fixed", top:"0px", left:"0px", right:"auto", bottom:"auto", width:window.innerWidth + "px", height:window.innerHeight + "px", "min-width":"0px", "max-width":"none", "min-height":"0px", "max-height":"none", "z-index":"950"};
      phonePanelProps.forEach(function (p) { panel.style.setProperty(p, values[p], "important"); });
    } else if (phonePanelSaved) {
      phonePanelProps.forEach(function (p) { var saved = phonePanelSaved[p]; if (saved[0]) panel.style.setProperty(p, saved[0], saved[1]); else panel.style.removeProperty(p); });
      phonePanelSaved = null;
    }
  }
  window.addEventListener("resize", fitPhonePanel);
  function ensurePanel() {
    if (panel && panel.isConnected) return panel;
    panel = el("aside", "", { id: "bzAgentPanel", "aria-label": "Conversations", tabindex: "-1" });
    panel.hidden = true;
    panelHead = el("div", "bzap-head");
    panelBody = el("div", "bzap-body");
    panel.setAttribute("data-bz-resize", "e");
    panel.setAttribute("data-bz-resize-anchor", "start");
    panel.setAttribute("data-bz-resize-key", "agent-panel");
    panel.setAttribute("data-bz-resize-min", "220 0");
    panel.setAttribute("data-bz-resize-max", "560 0");
    panel.appendChild(panelHead);
    panel.appendChild(panelBody);
    document.body.appendChild(panel);
    if (window.ResizeObserver) new ResizeObserver(function () {
      if (!panel.hidden && !phone.matches) root.style.setProperty("--bzap-w", panel.getBoundingClientRect().width + "px");
    }).observe(panel);
    wirePanel();
    return panel;
  }
  function panelAgent() {
    var id = S.panel.agentId;
    return id === "bzilla" ? S.bzilla : byId(id);
  }
  function openPanel(id) {
    if (!id) return;
    ensurePanel();
    if (panel.parentNode !== document.body) document.body.appendChild(panel);
    fitPhonePanel();
    if (window.BeeZillaPanels) window.BeeZillaPanels.open("agent");
    var same = S.panel.agentId === id && S.panel.data && !S.panel.data.error;
    S.panel.open = true;
    S.panel.agentId = id;
    S.panel.historyAgent = null;
    S.panel.view = "agent";
    S.panel.folder = null;
    S.panel.info = null;
    if (!same) S.panel.data = null;
    root.classList.add("bz-agent-panel");
    renderPanel();
    loadPanel(id);
  }
  function loadPanel(id) {
    var seq = ++S.panel.seq;
    return api("GET", BRAIN_API + "/agent/" + encodeURIComponent(id)).then(function (res) {
      if (seq !== S.panel.seq || S.panel.agentId !== id) return;
      S.panel.data = res.ok ? res.body : { error: (res.body && res.body.error) || "These conversations couldn't be loaded just now." };
      if (S.panel.view === "agent") renderPanel();
    }).catch(function () {
      if (seq !== S.panel.seq) return;
      S.panel.data = { error: "Couldn't reach BeeZilla to load the conversations. Try again in a moment." };
      if (S.panel.view === "agent") renderPanel();
    });
  }
  function closePanel() {
    if (!S.panel.open) return;
    S.panel.open = false;
    S.panel.seq++;
    root.classList.remove("bz-agent-panel");
    if (panel) panel.hidden = true;
    var item = rail && rail.querySelector('[data-agent="' + S.panel.agentId + '"]');
    if (item) item.focus({ preventScroll: true });
  }
  function panelX() {
    var x = el("button", "bzap-x", { type: "button", "aria-label": "Close this panel" });
    x.innerHTML = "&#10005;";
    x.setAttribute("data-panel-close", "1");
    return x;
  }
  function section(title, hint) {
    var sec = el("section", "bzap-sec");
    sec.appendChild(words("h3", "bzap-h", title));
    if (hint) sec.appendChild(words("p", "bzap-hint", hint));
    panelBody.appendChild(sec);
    return sec;
  }
  function sessionButton(sess) {
    // A session where one bot asked another wears both faces (agentTalk.ts says who spoke).
    var talked = Array.isArray(sess.faces) && sess.faces.length > 1;
    var b = el("button", "bzap-chat" + (talked ? " bzap-talked" : ""), { type: "button", "data-session": sess.id, draggable: "true" });
    var title = words("span", "bzap-chat-title", sess.title || "Conversation");
    var sub = words("span", "bzap-chat-sub", [ago(sess.updatedAt), sess.summary].filter(Boolean).join(" · "));
    if (talked) {
      b.appendChild(facesEl(sess.faces, 26));
      var text = el("span", "bzap-chat-text");
      text.appendChild(title);
      text.appendChild(sub);
      b.appendChild(text);
    } else {
      b.appendChild(title);
      b.appendChild(sub);
    }
    var gist = String(sess.summary || "").slice(0, 600);
    b.setAttribute("data-bz-card", JSON.stringify({
      kind: "note",
      title: String(sess.title || "Conversation").slice(0, 120),
      body: talked ? (namesOf(sess.faces) + " spoke here." + (gist ? " " + gist : "")).slice(0, 600) : gist,
    }));
    return b;
  }
  function renderPanel() {
    if (!panel) return;
    panel.hidden = !S.panel.open;
    if (!S.panel.open) return;
    var a = panelAgent();
    panelHead.textContent = "";
    panelBody.textContent = "";
    panel.style.setProperty("--c", safeColor(a ? a.color : "#ffd40d"));
    var name = a ? a.name : "This agent";
    panel.setAttribute("aria-label", name + ": conversations");
    if (a) panelHead.appendChild(avatar(a, isBz(a) ? 42 : 48, false, true));
    var ttl = el("div", "bzap-title");
    ttl.appendChild(words("h2", "bzap-name", name));
    ttl.appendChild(words("p", "bzap-job", a ? jobWords(a) : ""));
    panelHead.appendChild(ttl);
    panelHead.appendChild(panelX());
    var d = S.panel.data;
    if (!d) { panelBody.appendChild(words("p", "bzap-note", "Loading " + name + "'s conversations…")); return; }
    if (d.error) { panelBody.appendChild(words("p", "bzap-note", d.error)); return; }
    var key = "bz.history.view." + S.panel.agentId;
    // Code Monkey's conversations start sorted by the project they are about (owner, 2026-12-02:
    // "if you're using, for example, CodeMonkey, it would organize the session history by the
    // project it's related to"); every other bot starts on Recent. The choice is kept per bot.
    var grouped = isCodeMonkey(a);
    try { var kept = localStorage.getItem(key); if (kept) grouped = kept === "grouped"; } catch (_) { /* private mode */ }
    var groupName = isCodeMonkey(a) ? "By project" : "By topic";
    // Code Monkey's projects are in its workshop, one press away, before its conversations.
    if (isCodeMonkey(a)) {
      var shopTop = words("button", "bzap-shop", "Open the workshop · projects");
      shopTop.type = "button";
      shopTop.setAttribute("data-panel-workshop", "1");
      panelBody.appendChild(shopTop);
    }
    var hist = section("History");
    var head = el("div", "bzap-history-head");
    head.appendChild(hist.querySelector(".bzap-h"));
    var toggle = el("div", "bzap-history-toggle", { role: "radiogroup", "aria-label": "History view" });
    // The panel is drawn again on every choice: the focus goes back to the same control.
    // Switching views starts the new one fresh (6 lines, groups closed) on purpose: See more is
    // a look at one view, not a setting carried across.
    function refocus(sel) {
      var n = panelBody.querySelector(sel);
      if (n) n.focus({ preventScroll: true });
    }
    function setView(value) {
      try { localStorage.setItem(key, value ? "grouped" : "recent"); } catch (_) { /* private mode */ }
      S.panel.historyView = value; S.panel.historyExpanded = false; S.panel.historyCount = 6;
      renderPanel();
      refocus('.bzap-history-choice[aria-checked="true"]');
    }
    if (S.panel.historyAgent !== S.panel.agentId) { S.panel.historyAgent = S.panel.agentId; S.panel.historyView = grouped; S.panel.historyCount = 6; S.panel.historyExpanded = false; }
    grouped = S.panel.historyView;
    [["Recent", false], [groupName, true]].forEach(function (option) {
      var b = words("button", "bzap-history-choice", option[0]);
      b.type = "button"; b.setAttribute("role", "radio"); b.setAttribute("aria-checked", String(grouped === option[1]));
      // One stop in the Tab order, the arrow keys move between the two (a radio group).
      b.tabIndex = grouped === option[1] ? 0 : -1;
      b.addEventListener("click", function () { if (grouped !== option[1]) setView(option[1]); });
      toggle.appendChild(b);
    });
    // Two choices: any arrow key moves to the other one (a radio group wraps), so ArrowRight twice
    // comes back to where it started. That is the radio pattern, not a bug.
    toggle.addEventListener("keydown", function (e) {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].indexOf(e.key) < 0) return;
      e.preventDefault();
      setView(!grouped);
    });
    head.appendChild(toggle); hist.insertBefore(head, hist.firstChild);
    var hs = Array.isArray(d.history) ? d.history.slice().sort(function (a, b) { return Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0); }) : [];
    var more = false;
    function addSessions(parent, sessions) {
      var list = el("ul", "bzap-list");
      sessions.forEach(function (sess) { var li = el("li"); li.appendChild(sessionButton(sess)); list.appendChild(li); });
      parent.appendChild(list);
    }
    if (!hs.length) hist.appendChild(words("p", "bzap-note", "No conversations yet."));
    else if (!grouped) { more = hs.length > (S.panel.historyCount || 6); addSessions(hist, hs.slice(0, S.panel.historyCount || 6)); }
    else {
      // Groups in order of their newest conversation (the list is newest first, so the first one
      // seen leads): the topic you were last in is on top, like Recent. Not A to Z on purpose.
      var groups = [];
      hs.forEach(function (sess) {
        var data = isCodeMonkey(a) ? (sess.project ? { key: sess.project.jobId, label: sess.project.name, path: "knowledge" } : { key: "other", label: "Other", path: "knowledge" }) : { key: (sess.topic || {}).path || "knowledge/general", label: (sess.topic || {}).label || "General", path: (sess.topic || {}).path || "knowledge/general" };
        var group = groups.filter(function (g) { return g.key === data.key; })[0];
        if (!group) { group = { key: data.key, label: data.label, path: data.path, sessions: [] }; groups.push(group); }
        group.sessions.push(sess);
      });
      groups.forEach(function (group) {
        var heading = el("h4", "bzap-history-group"); var branch = branchFor(group.path);
        heading.appendChild(shapeEl(branch.shape, branch.color, 12));
        heading.appendChild(document.createTextNode(group.label + " · " + group.sessions.length)); hist.appendChild(heading);
        if (!S.panel.historyExpanded && group.sessions.length > 3) more = true;
        addSessions(hist, S.panel.historyExpanded ? group.sessions : group.sessions.slice(0, 3));
      });
    }
    var links = el("div", "bzap-links");
    var all = words("button", "bzap-link", more ? "See more" : "All in History");
    all.type = "button";
    if (more) all.addEventListener("click", function () {
      if (grouped) S.panel.historyExpanded = true; else S.panel.historyCount = (S.panel.historyCount || 6) + 6;
      renderPanel();
      refocus(".bzap-links .bzap-link");
    });
    else all.setAttribute("data-panel-history", "1");
    links.appendChild(all);
    var flip = words("button", "bzap-link", grouped ? "Recent" : groupName); flip.type = "button";
    flip.addEventListener("click", function () { setView(!grouped); }); links.appendChild(flip);
    panelBody.appendChild(links);
  }
  // itemId (a search hit) is passed through to brain.js, which scrolls to it once the folder's items are painted.
  function showFolder(path, itemId) { brainShow(String(path || ""), itemId ? String(itemId) : ""); }
  function brainShow(path, itemId) {
    if (window.BeeZillaBrain && window.BeeZillaBrain.show) { window.BeeZillaBrain.show(path, itemId); return; }
    loadBrainKit().then(function () { if (window.BeeZillaBrain) window.BeeZillaBrain.show(path, itemId); });
  }
  // brain.js and brain.css: the Memory tab's explorer, loaded once for the whole document.
  var brainKit = null;
  function loadBrainKit() {
    if (window.BeeZillaBrain) return Promise.resolve();
    if (brainKit) return brainKit;
    brainKit = new Promise(function (resolve) {
      if (!document.getElementById("bzBrainCss")) {
        var css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = "/buzzy/brain.css";
        css.id = "bzBrainCss";
        (document.head || document.documentElement).appendChild(css);
      }
      var js = document.getElementById("bzBrainJs");
      if (!js) {
        js = document.createElement("script");
        js.id = "bzBrainJs";
        js.src = "/buzzy/brain.js";
        (document.head || document.documentElement).appendChild(js);
      }
      js.addEventListener("load", function () { resolve(); });
      js.addEventListener("error", function () { resolve(); });
      if (window.BeeZillaBrain) resolve();
    });
    return brainKit;
  }
  // Open one of the conversations listed in the panel: Talk, then that conversation.
  function openChat(sessionId) {
    if (!sessionId) return;
    if (phone.matches) closePanel();
    var sh = window.BeeZillaShell;
    var moved = sh && sh.go ? Promise.resolve(sh.go(TALK)) : Promise.resolve();
    moved.then(whenTalk).then(function (talk) {
      if (talk && window.bzOpenSession) {
        window.bzOpenSession({ id: sessionId });
        try { localStorage.setItem("bz_session_id", sessionId); } catch { /* private mode */ }
        try { window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" }); } catch { window.scrollTo(0, 0); }
      }
    });
  }
  function onPanelKey(e) {
    if (e.key !== "Escape" || !S.panel.open || e.defaultPrevented) return;
    if ((modal && modal.classList.contains("open")) || document.querySelector(".bzb-modal")) return;
    // The workshop sits over everything, so Esc while it is open closes it, not the panel.
    if (document.querySelector("#bzCodeMonkey.is-open")) return;
    var t = e.target;
    var typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    var mine = t && ((panel && panel.contains(t)) || (rail && rail.contains(t)));
    // Esc while typing in Talk is Talk's; anywhere else it is the panel's: back one step, then shut.
    if (typing && !mine) return;
    e.preventDefault();
    closePanel();
  }
  function wirePanel() {
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (t.closest("[data-panel-close]")) { closePanel(); return; }
      var chat = t.closest("[data-session]");
      if (chat) { openChat(chat.getAttribute("data-session")); return; }
      if (t.closest("[data-panel-workshop]")) { openWorkshop(); return; }
      if (t.closest("[data-panel-history]")) {
        if (window.bzBrowseSelect) window.bzBrowseSelect("history");
        setTimeout(function () {
          var pane = document.querySelector(".bz-pane") || document.getElementById("bzPane");
          if (pane && pane.scrollIntoView) try { pane.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" }); } catch { /* old browsers */ }
        }, 350);
      }
    });
    panel.addEventListener("dragstart", function (e) {
      var n = e.target.closest && e.target.closest("[data-bz-card]");
      if (!n) return;
      try { e.dataTransfer.setData("application/x-beezilla-card", n.getAttribute("data-bz-card")); e.dataTransfer.effectAllowed = "copy"; } catch { /* best effort */ }
    });
    document.addEventListener("keydown", onPanelKey, true);

  }

  // ── the strip: build, open, size ─────────────────────────────────────────
  function build() {
    if (rail) return;
    rail = el("aside", "", { id: "bzAgents", "aria-label": "Your Zilla agents" });
    scroll = el("div", "bzag-scroll", { id: "bzagScroll" });
    inner = el("div", "bzag-inner");
    list = el("ul", "bzag-list", { role: "list" });
    inner.appendChild(list);
    scroll.appendChild(inner);
    addRow = el("div", "bzag-addrow");
    addRow.style.setProperty("--s", TILES.m + "px");
    addBtn = el("button", "bzag-add", { type: "button", "aria-label": "Add an agent" });
    var plusSlot = el("span", "bzag-slot");
    var plus = el("span", "bzag-plus bzag-hex");
    plus.appendChild(svg(ICON_PLUS));
    plusSlot.appendChild(plus);
    var plusText = el("span", "bzag-add-text");
    plusText.textContent = "Add an agent";
    addBtn.appendChild(plusSlot);
    addBtn.appendChild(plusText);
    addRow.appendChild(addBtn);
    inner.appendChild(addRow);
    // The piece of the Hive that always shows, over the top of the list.
    peek = el("button", "bzag-peek", { type: "button", "aria-label": "Open the Hive, where your agents ask each other for help" });
    peek.appendChild(svg(ICON_HIVE));
    peek.appendChild(words("span", "", "Hive"));
    rail.appendChild(peek);
    rail.appendChild(scroll);
    scroll.addEventListener("scroll", paintPeek, { passive: true });

    msgEl = el("p", "bzag-msg", { role: "status", "aria-live": "polite" });
    msgEl.hidden = true;
    rail.appendChild(msgEl);

    var foot = el("div", "bzag-foot");
    toggleBtn = el("button", "bzag-toggle", { type: "button", "aria-expanded": "false", "aria-controls": "bzAgents" });
    toggleBtn.appendChild(svg(ICON_CHEV));
    var tt = el("span", "bzag-toggle-text");
    tt.textContent = "Hide names";
    toggleBtn.appendChild(tt);
    foot.appendChild(toggleBtn);
    // The very bottom left is the company you work for (owner, 2026-12-23: "you're going to get the
    // company in the bottom left"). nav.js owns that control and moves it in here (tellStrip).
    foot.appendChild(el("div", "bzag-co", { id: "bzagCompany" }));
    rail.appendChild(foot);

    edge = el("div", "bzag-edge", { role: "separator", "aria-orientation": "vertical", "aria-label": "Make the agents sidebar wider or narrower", tabindex: "0" });
    rail.appendChild(edge);

    var close = el("button", "bzag-close", { type: "button", "aria-label": "Close the agents" });
    close.innerHTML = "&#10005;";
    rail.appendChild(close);

    document.body.appendChild(rail);

    // A phone gets a small tab to open the drawer with.
    tab = el("button", "", { id: "bzAgentsTab", type: "button", "aria-label": "Show your Zilla agents", title: "Your Zilla agents" });
    tab.appendChild(beeFace(el("img", "", { alt: "", draggable: "false" })));
    // The company's mark at the bottom of it, like the strip's; the company itself is in the drawer.
    tab.appendChild(el("span", "bz-co-mark bzag-hex", { "aria-hidden": "true" }));
    document.body.appendChild(tab);

    wire(close);
    tellStrip("on");
  }
  // Is there a strip on this page? "on", "none", or "" while nobody knows yet. nav.js puts the company
  // at the bottom of the strip, and in the header where there is none.
  var strip = "";
  function tellStrip(now) {
    strip = now;
    window.dispatchEvent(new CustomEvent("bz:strip", { detail: { strip: now } }));
  }

  function setWidthVar() {
    var open = root.classList.contains("bz-agents-open");
    root.style.setProperty("--bzag-w", (open ? S.width : RAIL_W) + "px");
  }
  function setOpen(open, instant) {
    S.open = !!open;
    if (instant) { root.classList.remove("bz-agents-anim"); if (rail) rail.classList.add("bzag-noanim"); }
    root.classList.toggle("bz-agents-open", S.open);
    setWidthVar();
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", S.open ? "true" : "false");
      toggleBtn.setAttribute("aria-label", S.open ? "Hide the agents' names" : "Show the agents' names");
      toggleBtn.title = S.open ? "" : "Show the agents' names and what each one helps with";
      if (S.open) toggleBtn.removeAttribute("title");
    }
    syncTitles();
    if (instant) requestAnimationFrame(function () { requestAnimationFrame(function () { if (rail) rail.classList.remove("bzag-noanim"); root.classList.add("bz-agents-anim"); }); });
  }
  function toggle() {
    setOpen(!S.open);
    lsSet(LS_OPEN, S.open ? "1" : "0");
  }
  function openDrawer() { if (window.BeeZillaPanels) window.BeeZillaPanels.open("drawer"); root.classList.add("bz-agents-drawer"); syncTitles(); var f = rail && (rail.querySelector('.bzag-item[data-agent="bzilla"]') || rail.querySelector(".bzag-item")); if (f) f.focus({ preventScroll: true }); }
  function closeDrawer() { root.classList.remove("bz-agents-drawer"); syncTitles(); if (tab && phone.matches) tab.focus({ preventScroll: true }); }

  function say(text, ms) {
    if (!msgEl) return;
    clearTimeout(msgTimer);
    msgEl.textContent = text;
    msgEl.hidden = !text;
    if (text) msgTimer = setTimeout(function () { msgEl.hidden = true; }, ms || 6000);
  }

  // ── talking to an agent ──────────────────────────────────────────────────
  function isTalkShowing() {
    var sh = window.BeeZillaShell;
    var key = String((sh && sh.currentKey) || pathNow()).replace(/[?#].*$/, "").replace(/\.html$/, "").replace(/\/+$/, "");
    return /^\/buzzy(\/talk)?$/.test(key);
  }
  function whenTalk() {
    return new Promise(function (resolve) {
      var tries = 0;
      (function look() {
        var t = window.BeeZillaTalk;
        if (t && t.talkAs && isTalkShowing()) return resolve(t);
        if (++tries > 80) return resolve(null);
        setTimeout(look, 100);
      })();
    });
  }
  function openAgent(a, opts) {
    if (!a) return;
    if (phone.matches) closeDrawer();
    // Its sessions, beside the strip (the panel). From a link (?agent=) too.
    if (!(opts && opts.workshop)) openPanel(isBz(a) ? "bzilla" : a.id);
    var sh = window.BeeZillaShell;
    var moved = sh && sh.go ? Promise.resolve(sh.go(TALK)) : Promise.resolve();
    moved.then(whenTalk).then(function (talk) {
      if (talk) { talk.talkAs(isBz(a) ? null : a); return; }
      // Talk is not here (or not ready): load it, and it opens as this agent. (A page
      // that was itself opened with ?agent= does not try again: no loop.)
      if (opts && opts.fromUrl) return;
      window.location.href = TALK + "?agent=" + encodeURIComponent(a.id);
    });
  }
  function byId(id) { return id === "bzilla" ? S.bzilla : S.agents.filter(function (a) { return a.id === id; })[0] || null; }

  // Code Monkey opens its panel like every other bot: its conversations, sorted by project, under
  // History, with its workshop (the projects) one press away at the top. The workshop no longer
  // carries a Sessions button (owner, 2026-12-02: "the right side does not need a session history.
  // We already have the session history somewhere else. I like the idea of projects and project
  // history there"), so the panel is where its sessions are. The monkey is Code Monkey's:
  // agents.ts keeps it out of the "+" rotation, so no other agent arrives looking like it.
  function isCodeMonkey(a) { return !!a && !isBz(a) && a.creature === "monkey"; }
  function openWorkshop() {
    if (window.BeeZillaCodeMonkey) { window.BeeZillaCodeMonkey.open(); return; }
    // nav.js asks for code-monkey.js on every page; a press before it lands waits for it.
    var s = document.querySelector('script[src="/buzzy/code-monkey.js"]');
    if (!s) {
      s = document.createElement("script");
      s.src = "/buzzy/code-monkey.js";
      document.head.appendChild(s);
    }
    s.addEventListener("load", function () {
      if (window.BeeZillaCodeMonkey) window.BeeZillaCodeMonkey.open();
    });
  }

  function add() {
    var waiting = S.agents.filter(function (a) { return !isSet(a); })[0];
    // One waiting seat at a time: the plus brings you to it instead of piling up grey faces.
    if (waiting) { say(waiting.name + " is still waiting for a job. Tell it what to take care of first."); scrollTo(waiting.id); openAgent(waiting); return; }
    if (addBtn.getAttribute("aria-busy") === "true") return;
    addBtn.setAttribute("aria-busy", "true");
    api("POST", API, {}).then(function (res) {
      addBtn.removeAttribute("aria-busy");
      if (!res.ok || !res.body.agent) { say((res.body && res.body.error) || "That agent couldn't be added. Try again in a moment."); return; }
      S.agents.push(res.body.agent);
      S.layout.push({ type: "agent", id: res.body.agent.id });
      render();
      scrollTo(res.body.agent.id);
      openAgent(res.body.agent);
    }).catch(function () {
      addBtn.removeAttribute("aria-busy");
      say("Couldn't reach BeeZilla to add an agent. Check the connection and try again.");
    });
  }
  function scrollTo(id) {
    var n = list && list.querySelector('[data-agent="' + id + '"]');
    if (n && n.scrollIntoView) { try { n.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" }); } catch { n.scrollIntoView(); } }
  }

  // ── dressing the header as an agent ──────────────────────────────────────
  // Talk is the header of every page, so this lasts while you move around: the Talk
  // button wears the agent's colour, the face and name at the top left become the
  // agent's, and the box asks for the agent by name.
  function paint(a) {
    var agent = a && !isBz(a) ? a : null;
    var brand = document.querySelector(".bz-brandrow .bz-brand") || document.querySelector(".bz-brand");
    var input = document.getElementById("chatInput");
    var mic = document.getElementById("micBtn");
    // Leave Pause/Continue to the voice engine; only the idle label names the agent.
    if (mic && !mic.classList.contains("on") && !mic.classList.contains("paused")) {
      var micLabel = mic.querySelector(".tb-label");
      var micName = agent ? agent.name : "BeeZilla";
      if (micLabel) micLabel.textContent = "Talk to " + micName;
      mic.setAttribute("aria-label", "Talk to " + micName);
      mic.title = "Talk to " + micName + ": it listens and your words collect in the box. Pausing only stops the listen — your words stay; tap Send when you're ready.";
    }
    // The Idea Board's empty hint says who its work comes from (whiteboard.js).
    var whoName = agent ? agent.name : "BeeZilla";
    Array.prototype.forEach.call(document.querySelectorAll("[data-bz-who]"), function (n) { n.textContent = whoName; });
    if (!agent) {
      root.removeAttribute("data-bz-agent");
      ["--bz-accent", "--bz-accent-ink", "--bzag", "--bzag-hi", "--bzag-hi-ink", "--bzag-lo", "--bzag-glow", "--bzag-glow-strong", "--bzag-ink", "--bzag-text"].forEach(function (k) { root.style.removeProperty(k); });
      if (brand) {
        var s0 = brand.querySelector("strong");
        if (s0 && brand.getAttribute("data-bzag-name")) s0.textContent = brand.getAttribute("data-bzag-name");
        brand.removeAttribute("data-bzag-name");
        var f0 = brand.querySelector(".bz-agent-face");
        if (f0) f0.remove();
      }
      if (input && input.getAttribute("data-bzag-ph") !== null) {
        input.setAttribute("placeholder", input.getAttribute("data-bzag-ph"));
        input.setAttribute("aria-label", input.getAttribute("data-bzag-aria") || "What would you like to make?");
        input.removeAttribute("data-bzag-ph"); input.removeAttribute("data-bzag-aria");
        // talk.html swaps a shorter placeholder at <=360px; re-fit what we just restored.
        if (window.bzFitNarrowPlaceholder) window.bzFitNarrowPlaceholder();
      }
      if (window.BeeZillaShapesRefresh) window.BeeZillaShapesRefresh();
      S.current = "bzilla";
      markCurrent();
      syncBeeFaces();
      followInPanel();
      tellCurrent();
      return;
    }
    var c = safeColor(agent.color);
    root.setAttribute("data-bz-agent", agent.id);
    root.style.setProperty("--bz-accent", c);
    root.style.setProperty("--bz-accent-ink", inkFor(c));
    root.style.setProperty("--bzag", c);
    root.style.setProperty("--bzag-hi", mix(c, "#ffffff", 0.28));
    root.style.setProperty("--bzag-hi-ink", inkFor(mix(c, "#ffffff", 0.28)));
    root.style.setProperty("--bzag-lo", mix(c, "#000000", 0.14));
    var rg = rgb(c);
    root.style.setProperty("--bzag-glow", "rgba(" + rg.join(",") + ",0.45)");
    root.style.setProperty("--bzag-glow-strong", "rgba(" + rg.join(",") + ",0.75)");
    root.style.setProperty("--bzag-ink", inkFor(c));
    root.style.setProperty("--bzag-text", readable(c));
    if (window.BeeZillaShapesRefresh) window.BeeZillaShapesRefresh();
    if (brand) {
      var strong = brand.querySelector("strong");
      if (strong) {
        if (!brand.getAttribute("data-bzag-name")) brand.setAttribute("data-bzag-name", strong.textContent);
        strong.textContent = agent.name;
      }
      var face = brand.querySelector(".bz-agent-face");
      if (!face) {
        // After the original face and before the name: voice-stage.js repaints the FIRST
        // <img> in the brand with BeeZilla's expressions, and that must stay BeeZilla's own.
        face = el("span", "bz-agent-face bzag-hex", { "aria-hidden": "true" });
        brand.insertBefore(face, brand.querySelector("strong"));
      }
      face.textContent = "";
      face.classList.toggle("is-picture", !(agent.role && agent.face));
      if (agent.role && agent.face) face.textContent = agent.face;
      else face.appendChild(pic(agent, 30));
    }
    if (input) {
      if (input.getAttribute("data-bzag-ph") === null) {
        input.setAttribute("data-bzag-ph", input.getAttribute("placeholder") || "");
        input.setAttribute("data-bzag-aria", input.getAttribute("aria-label") || "");
      }
      // Short, because the box is narrow while the board is open and a second line would
      // stretch the whole bar; the name goes in the label for screen readers instead.
      input.setAttribute("placeholder", agent.role ? "What do you need?" : "What should my job be?");
      input.setAttribute("aria-label", agent.role ? "What do you need from " + agent.name + "?" : "Tell " + agent.name + " what job to take on");
    }
    S.current = agent.id;
    markCurrent();
    syncBeeFaces();
    followInPanel();
    tellCurrent();
  }
  // Pages that show things per bot (the Scheduled tab) follow the bot picked here.
  function tellCurrent() {
    try { window.dispatchEvent(new CustomEvent("bz:agent", { detail: { id: S.current || "bzilla" } })); } catch (_) { /* old browsers */ }
  }
  // A conversation opened from History belongs to someone: an open panel that shows an agent
  // shows that one now. A panel on a folder stays on its folder.
  function followInPanel() {
    if (S.panel.open && S.panel.view === "agent" && S.panel.agentId !== S.current) openPanel(S.current);
  }
  function markCurrent() {
    if (!rail) return;
    Array.prototype.forEach.call(rail.querySelectorAll(".bzag-item"), function (n) {
      if (n.getAttribute("data-agent") === S.current) n.setAttribute("aria-current", "true");
      else n.removeAttribute("aria-current");
    });
  }

  // ── keeping the strip honest ─────────────────────────────────────────────
  function update(a) {
    if (!a || !a.id || isBz(a)) return;
    var found = false;
    S.agents = S.agents.map(function (x) {
      if (x.id !== a.id) return x;
      found = true;
      if (a.colonyId === undefined) a.colonyId = x.colonyId || null;   // an answer that doesn't say keeps where it is
      return a;
    });
    if (!found) S.agents.push(a);
    render();
    if (S.current === a.id) paint(a);
    // Its job or its folders may have changed: the panel reads them again.
    if (S.panel.open && S.panel.agentId === a.id) { if (S.panel.view === "agent") renderPanel(); loadPanel(a.id); }
  }
  function noteSession(id, sessionId) {
    var a = byId(id);
    if (a && sessionId) a.lastSessionId = sessionId;
  }

  // ── loading ──────────────────────────────────────────────────────────────
  function drop() {
    if (rail) { rail.remove(); rail = null; }
    if (tab) { tab.remove(); tab = null; }
    root.classList.remove("bz-has-agents", "bz-agents-open", "bz-agents-anim", "bz-agents-drawer");
    root.style.removeProperty("--bzag-w");
    tellStrip("none");
  }
  function load() {
    return api("GET", API).then(function (res) {
      // Signed out, or a server that doesn't have agents: no strip, and no gap.
      if (res.status === 401 || res.status === 404) { drop(); S.loaded = true; readyResolve(null); return; }
      if (!res.ok) throw new Error("agents " + res.status);
      var b = res.body;
      S.bzilla = b.bzilla || { id: "bzilla", name: "BeeZilla", role: "your executive assistant", color: "#FFC107", size: "l", image: "/buzzy/zillas/bee.webp", ready: true };
      S.agents = Array.isArray(b.agents) ? b.agents : [];
      S.colonies = Array.isArray(b.colonies) ? b.colonies : [];
      S.layout = Array.isArray(b.layout) ? b.layout : S.agents.map(function (a) { return { type: "agent", id: a.id }; });
      S.colors = Array.isArray(b.colors) ? b.colors : [];
      S.creatures = Array.isArray(b.creatures) ? b.creatures : [];
      S.loaded = true; S.failed = false;
      build();
      render();
      readyResolve(S);
    }).catch(function () {
      S.failed = true;
      if (!rail) {
        S.bzilla = S.bzilla || { id: "bzilla", name: "BeeZilla", role: "your executive assistant", color: "#FFC107", size: "l", image: "/buzzy/zillas/bee.webp", ready: true };
        build();
        render();
      }
      say("Couldn't load your agents. Trying again in a moment.");
      clearTimeout(retryTimer);
      retryTimer = setTimeout(load, 8000);
    });
  }

  // ── events ───────────────────────────────────────────────────────────────
  function focusables() { return Array.prototype.slice.call(rail.querySelectorAll(".bzag-item, .bzag-add")); }
  function wire(closeBtn) {
    rail.addEventListener("click", function (e) {
      var more = e.target.closest && e.target.closest(".bzag-more");
      if (more && more.getAttribute("data-more-colony")) { var mc = colonyById(more.getAttribute("data-more-colony")); if (mc) colonyDialog({ colony: mc, opener: more }); return; }
      if (more) { var m = byId(more.getAttribute("data-more")); if (m) editDialog(m, more); return; }
      if (e.target.closest && e.target.closest(".bzag-peek")) { openHive("peek"); return; }
      var item = e.target.closest && e.target.closest(".bzag-item");
      if (item && item.getAttribute("data-hive")) { openHive("row"); return; }
      if (item && item.getAttribute("data-colony")) { toggleColony(item.getAttribute("data-colony")); return; }
      // Pressing BeeZilla's face goes straight to what it wants to ask: a question that waits comes first (ask-bar.js).
      if (item && item.getAttribute("data-agent") === "bzilla" && window.BeeZillaAsk && window.BeeZillaAsk.fromFace()) { if (phone.matches) closeDrawer(); return; }
      if (item) { var a = byId(item.getAttribute("data-agent")); openAgent(a); return; }
      if (e.target.closest(".bzag-add")) { add(); return; }
      if (e.target.closest(".bzag-toggle")) { toggle(); return; }
      // The empty part of the strip opens and closes it too ("when you click on it,
      // it'll open up a sidebar on the left that expands"). Faces and buttons have
      // their own jobs, so only a press on the bare strip counts.
      if (e.target === scroll || e.target === inner || e.target === list || e.target === rail) { if (!phone.matches) toggle(); }
    });
    rail.addEventListener("keydown", function (e) {
      var item = e.target.closest && e.target.closest(".bzag-item");
      if (item && item.getAttribute("data-hive") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openHive("row"); return; }
      if (item && item.getAttribute("data-colony") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleColony(item.getAttribute("data-colony")); return; }
      if (item && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); var a = byId(item.getAttribute("data-agent")); openAgent(a); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        var fs = focusables();
        var i = fs.indexOf(document.activeElement);
        if (i < 0) return;
        e.preventDefault();
        var next = fs[Math.max(0, Math.min(fs.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
        if (next) next.focus();
      }
      if (e.key === "Escape" && root.classList.contains("bz-agents-drawer")) { e.preventDefault(); closeDrawer(); }
    });
    rail.addEventListener("contextmenu", function (e) {
      var item = e.target.closest && e.target.closest(".bzag-item");
      if (!item) return;
      var a = byId(item.getAttribute("data-agent"));
      if (!a || isBz(a)) return;
      e.preventDefault();
      editDialog(a, item);
    });
    // Everything goes on the Idea Board: a face carries a picture card with its name and job.
    rail.addEventListener("dragstart", function (e) {
      var item = e.target.closest && e.target.closest(".bzag-item");
      if (!item) return;
      var col = item.getAttribute("data-colony") ? colonyById(item.getAttribute("data-colony")) : null;
      var a = col ? null : byId(item.getAttribute("data-agent"));
      if (!a && !col) return;
      item.classList.add("bzag-dragging");
      // BeeZilla stays where she is: she can go on the board, but not into a colony.
      drag = col ? { colony: col.id } : isBz(a) ? null : { agent: a.id };
      try {
        e.dataTransfer.setData("application/x-beezilla-card", JSON.stringify(col ? colonyCard(col) : cardFor(a)));
        e.dataTransfer.setData(col ? "application/x-bz-colony" : "application/x-bz-agent", col ? col.id : a.id);
        e.dataTransfer.setData("text/plain", col ? colonyName(col) : a.name);
        e.dataTransfer.effectAllowed = "copyMove";
      } catch { /* best effort */ }
    });
    rail.addEventListener("dragend", endDrag);
    rail.addEventListener("dragover", function (e) {
      if (!drag) return;
      var t = dropTarget(e);
      if (!t) { clearMark(); return; }
      e.preventDefault();
      try { e.dataTransfer.dropEffect = "move"; } catch { /* best effort */ }
      if (t.self || t.end) { clearMark(); return; }
      mark(t.li, t.first ? "after" : t.zone);
    });
    rail.addEventListener("dragleave", function (e) {
      if (!e.relatedTarget || !rail.contains(e.relatedTarget)) clearMark();
    });
    rail.addEventListener("drop", function (e) {
      if (!drag) return;
      var t = dropTarget(e);
      var d = drag;
      endDrag();
      if (!t) return;
      e.preventDefault();
      dropOn(d, t);
    });
    closeBtn.addEventListener("click", closeDrawer);
    tab.addEventListener("click", openDrawer);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && root.classList.contains("bz-agents-drawer") && !(modal && modal.classList.contains("open"))) { closeDrawer(); }
    });

    // The right edge: drag it (or use the arrow keys on it) to change the opened width.
    edge.addEventListener("pointerdown", function (e) {
      if (!root.classList.contains("bz-agents-open")) return;
      e.preventDefault();
      edge.setPointerCapture(e.pointerId);
      rail.classList.add("bzag-sizing", "bzag-noanim");
      root.classList.remove("bz-agents-anim");
    });
    edge.addEventListener("pointermove", function (e) {
      if (!rail.classList.contains("bzag-sizing")) return;
      S.width = Math.max(OPEN_MIN, Math.min(OPEN_MAX, Math.round(e.clientX)));
      setWidthVar();
    });
    function endSize(e) {
      if (!rail.classList.contains("bzag-sizing")) return;
      rail.classList.remove("bzag-sizing", "bzag-noanim");
      root.classList.add("bz-agents-anim");
      try { edge.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      lsSet(LS_W, String(S.width));
    }
    edge.addEventListener("pointerup", endSize);
    edge.addEventListener("pointercancel", endSize);
    edge.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      S.width = Math.max(OPEN_MIN, Math.min(OPEN_MAX, S.width + (e.key === "ArrowRight" ? 16 : -16)));
      setWidthVar();
      lsSet(LS_W, String(S.width));
    });
    if (phone.addEventListener) phone.addEventListener("change", function () { if (!phone.matches) root.classList.remove("bz-agents-drawer"); syncTitles(); });
    else if (phone.addListener) phone.addListener(function () { if (!phone.matches) root.classList.remove("bz-agents-drawer"); syncTitles(); });
  }

  // ── the edit dialog ──────────────────────────────────────────────────────
  // Only Esc or the X closes it. There is deliberately no click handler on the backdrop:
  // what you typed is only lost on purpose.
  function ensureModal() {
    if (modal && modal.isConnected) return modal;
    modal = el("div", "", { id: "bzAgentsModal" });
    document.body.appendChild(modal);
    return modal;
  }
  function onModalKey(e) {
    if (!modal || !modal.classList.contains("open")) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeModal(); return; }
    if (e.key === "Tab") {
      var f = Array.prototype.filter.call(modal.querySelectorAll("button, input, [tabindex]:not([tabindex='-1'])"), function (n) { return !n.disabled && n.offsetParent !== null; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  function openModal(box, opener) {
    var m = ensureModal();
    m.textContent = "";
    m.appendChild(box);
    m.classList.add("open");
    modalOpener = opener || null;
    document.addEventListener("keydown", onModalKey, true);
  }
  function closeModal() {
    if (!modal) return;
    modal.classList.remove("open");
    modal.textContent = "";
    document.removeEventListener("keydown", onModalKey, true);
    var back = modalOpener;
    modalOpener = null;
    if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
  }
  function field(label, control, hint) {
    var w = el("label", "bzag-field");
    var s = el("span"); s.textContent = label;
    w.appendChild(s); w.appendChild(control);
    if (hint) { var p = el("p", "bzag-note"); p.textContent = hint; w.appendChild(p); }
    return w;
  }

  function editDialog(agent, opener) {
    var draft = { name: agent.name, role: agent.role || "", face: agent.face || "", look: agent.look || "", color: safeColor(agent.color), size: agent.size || "m", creature: agent.creature || "bunny", domains: (agent.domains || []).slice() };
    var box = el("div", "bzag-box", { role: "dialog", "aria-modal": "true", "aria-labelledby": "bzagTitle" });
    var head = el("div", "bzag-head");
    var pic = el("img", "", { alt: "", src: safeImage(agent.image) });
    var h2 = el("h2", "", { id: "bzagTitle" }); h2.textContent = "Edit " + agent.name;
    var x = el("button", "bzag-x", { type: "button", "aria-label": "Close" }); x.innerHTML = "&#10005;";
    head.appendChild(pic); head.appendChild(h2); head.appendChild(x);
    box.appendChild(head);

    var name = el("input", "", { type: "text", maxlength: "40", autocomplete: "off", spellcheck: "false" });
    name.value = draft.name;
    box.appendChild(field("Name", name));

    var role = el("input", "", { type: "text", maxlength: "80", autocomplete: "off", placeholder: "for example: my to-do list" });
    role.value = draft.role;
    box.appendChild(field("Helps with", role));

    var face = el("input", "", { type: "text", maxlength: "12", autocomplete: "off", spellcheck: "false", placeholder: "an emoji" });
    face.value = draft.face;
    var faceWrap = field("Face", face);
    var faces = el("div", "bzag-faces");
    FACES.forEach(function (f) {
      var b = el("button", "bzag-emo", { type: "button", "aria-pressed": f === draft.face ? "true" : "false", "aria-label": "Use " + f });
      b.textContent = f;
      b.addEventListener("click", function () { face.value = f; paintFaces(); });
      faces.appendChild(b);
    });
    function paintFaces() {
      Array.prototype.forEach.call(faces.children, function (b) { b.setAttribute("aria-pressed", b.textContent === face.value ? "true" : "false"); });
    }
    face.addEventListener("input", paintFaces);
    faceWrap.appendChild(faces);
    box.appendChild(faceWrap);

    // Picture: which Zilla it looks like (owner, 2026-11-23: "The avatar of the bot, which you
    // can change. We want to give users a sense of being able to control their environment").
    var picWrap = el("div", "bzag-field", { role: "group", "aria-label": "Picture" });
    var pl = el("span"); pl.textContent = "Picture";
    var pics = el("div", "bzag-pics");
    function picSrc(creature) { return "/buzzy/zillas/" + creature + (draft.look ? "-" + draft.look : "") + ".webp"; }
    function paintPics() {
      Array.prototype.forEach.call(pics.children, function (b) {
        var id = b.getAttribute("data-creature");
        b.setAttribute("aria-pressed", String(id === draft.creature));
        var im = b.querySelector("img");
        if (im) im.setAttribute("src", picSrc(id));
      });
    }
    (S.creatures.length ? S.creatures : [{ id: draft.creature, name: agent.name, color: agent.color }]).forEach(function (c) {
      var b = el("button", "bzag-pick", { type: "button", "data-creature": c.id, "aria-pressed": "false", "aria-label": "Look like " + (c.name || c.id), title: c.name || c.id });
      b.appendChild(el("img", "", { src: picSrc(c.id), alt: "", draggable: "false" }));
      b.addEventListener("click", function () {
        draft.creature = c.id;
        // The plain yellow bee is BeeZilla herself: a bee agent always wears a colour.
        if (c.id === "bee" && !draft.look) {
          var first = S.colors[0];
          if (first) { draft.look = first.name; draft.color = first.hex; }
          msg.textContent = "The plain yellow bee is BeeZilla herself, so this one wears a colour.";
        }
        own = c.color || own;
        var origin = swatches.firstChild;
        if (origin) origin.style.setProperty("--c", own || "#ffd40d");
        if (!draft.look) draft.color = own || draft.color;
        pic.setAttribute("src", picSrc(c.id));
        paintPics();
        paintSwatches();
      });
      pics.appendChild(b);
    });
    picWrap.appendChild(pl); picWrap.appendChild(pics);
    box.appendChild(picWrap);
    paintPics();

    // Colony: the same move as dragging, for the keyboard and for a phone.
    var colonySel = el("select", "bzag-select");
    var optNone = el("option", "", { value: "" }); optNone.textContent = "On its own";
    colonySel.appendChild(optNone);
    S.colonies.forEach(function (c) { var o = el("option", "", { value: c.id }); o.textContent = colonyName(c); colonySel.appendChild(o); });
    var optNew = el("option", "", { value: "__new" }); optNew.textContent = "A new colony…";
    colonySel.appendChild(optNew);
    colonySel.value = agent.colonyId && colonyById(agent.colonyId) ? agent.colonyId : "";
    box.appendChild(field("Colony", colonySel));

    var swatchesWrap = el("div", "bzag-field", { role: "group", "aria-label": "Colour" });
    var sl = el("span"); sl.textContent = "Colour";
    var swatches = el("div", "bzag-swatches");
    var picks = [{ name: "", hex: null }].concat(S.colors.map(function (c) { return { name: c.name, hex: c.hex }; }));
    var own = (S.creatures.filter(function (c) { return c.id === agent.creature; })[0] || {}).color || safeColor(agent.color);
    function paintSwatches() {
      Array.prototype.forEach.call(swatches.children, function (b, i) {
        var p = picks[i];
        b.setAttribute("aria-pressed", String(p.name === draft.look));
      });
    }
    picks.forEach(function (p) {
      var b = el("button", "bzag-sw" + (p.name ? "" : " bzag-sw-own"), { type: "button", "aria-pressed": "false", "aria-label": p.name ? "Colour: " + p.name : "Colour: the original", title: p.name || "The original" });
      b.style.setProperty("--c", p.hex || own || "#ffd40d");
      b.addEventListener("click", function () {
        draft.look = p.name;
        draft.color = p.hex || own || draft.color;
        var base = draft.creature || agent.creature || "bunny";
        pic.setAttribute("src", "/buzzy/zillas/" + base + (p.name ? "-" + p.name : "") + ".webp");
        paintSwatches();
        paintPics();
      });
      swatches.appendChild(b);
    });
    swatchesWrap.appendChild(sl); swatchesWrap.appendChild(swatches);
    box.appendChild(swatchesWrap);
    paintSwatches();

    var sizeWrap = el("div", "bzag-field", { role: "group", "aria-label": "Size" });
    var zl = el("span"); zl.textContent = "Size";
    var sizes = el("div", "bzag-size");
    [["s", "Small"], ["m", "Medium"], ["l", "Large"]].forEach(function (p) {
      var b = el("button", "", { type: "button", "aria-pressed": String(draft.size === p[0]) });
      b.textContent = p[1];
      b.addEventListener("click", function () {
        draft.size = p[0];
        Array.prototype.forEach.call(sizes.children, function (c, i) { c.setAttribute("aria-pressed", String(["s", "m", "l"][i] === draft.size)); });
      });
      sizes.appendChild(b);
    });
    sizeWrap.appendChild(zl); sizeWrap.appendChild(sizes);
    box.appendChild(sizeWrap);

    // Folders it works in: its domains of expertise in the brain (owner: "give them defined
    // domains of expertise"). They light up in its panel, and it is listed as working there.
    var domWrap = el("div", "bzag-field", { role: "group", "aria-label": "Folders it works in" });
    var dl = el("span"); dl.textContent = "Folders it works in";
    var chips = el("div", "bzag-domains");
    var addLine = el("div", "bzag-domain-add");
    var folderSel = el("select", "bzag-select", { "aria-label": "Add a folder of the brain" });
    var firstOpt = el("option", "", { value: "" }); firstOpt.textContent = "Add a folder…";
    folderSel.appendChild(firstOpt);
    var subject = el("input", "", { type: "text", maxlength: "40", autocomplete: "off", placeholder: "or a new subject, like taxes", "aria-label": "A new subject for it to work in" });
    var addDomain = el("button", "bzag-btn", { type: "button" }); addDomain.textContent = "Add";
    addLine.appendChild(folderSel); addLine.appendChild(subject); addLine.appendChild(addDomain);
    function slugify(t) {
      return String(t || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "");
    }
    function paintDomains() {
      chips.textContent = "";
      if (!draft.domains.length) { var none = el("p", "bzag-note"); none.textContent = "None yet. Add the folders it should work in."; chips.appendChild(none); }
      draft.domains.forEach(function (d) {
        var chip = el("span", "bzag-domain");
        var br = branchFor(d);
        chip.style.setProperty("--bc", br.color);
        chip.appendChild(shapeEl(br.shape, br.color, 12));
        var t = el("span"); t.textContent = "brain/" + d;
        chip.appendChild(t);
        var x = el("button", "bzag-domain-x", { type: "button", "aria-label": "Take brain/" + d + " off its folders" });
        x.innerHTML = "&#10005;";
        x.addEventListener("click", function () { draft.domains = draft.domains.filter(function (o) { return o !== d; }); paintDomains(); });
        chip.appendChild(x);
        chips.appendChild(chip);
      });
    }
    addDomain.addEventListener("click", function () {
      var want = subject.value.trim() ? "knowledge/" + slugify(subject.value) : folderSel.value;
      if (!want || want === "knowledge/") return;
      if (draft.domains.indexOf(want) < 0 && draft.domains.length < 12) draft.domains.push(want);
      subject.value = "";
      folderSel.value = "";
      paintDomains();
    });
    api("GET", BRAIN_API + "/agent/" + encodeURIComponent(agent.id)).then(function (res) {
      if (!res.ok || !Array.isArray(res.body.folders)) return;
      res.body.folders.slice().sort(function (a, b) { return a.path.localeCompare(b.path); }).forEach(function (f) {
        if (/^systems\/bots\//.test(f.path)) return;
        var o = el("option", "", { value: f.path }); o.textContent = "brain/" + f.path;
        folderSel.appendChild(o);
      });
    }).catch(function () { /* the new-subject box still works */ });
    domWrap.appendChild(dl); domWrap.appendChild(chips); domWrap.appendChild(addLine);
    box.appendChild(domWrap);
    paintDomains();

    var msg = el("p", "bzag-msg", { role: "status", "aria-live": "polite" });
    box.appendChild(msg);
    var row = el("div", "bzag-row");
    var del = el("button", "bzag-btn danger", { type: "button" }); del.textContent = "Remove this agent";
    var gap = el("span", "bzag-gap");
    var save = el("button", "bzag-btn primary", { type: "button" }); save.textContent = "Save";
    row.appendChild(del); row.appendChild(gap); row.appendChild(save);
    box.appendChild(row);

    var armed = false;
    del.addEventListener("click", function () {
      if (!armed) {
        armed = true;
        del.textContent = "Yes, remove " + agent.name;
        msg.textContent = "Its conversations stay in History. Press again to remove it.";
        return;
      }
      del.disabled = true;
      api("DELETE", API + "/" + encodeURIComponent(agent.id)).then(function (res) {
        if (!res.ok) { del.disabled = false; msg.textContent = (res.body && res.body.error) || "That agent couldn't be removed."; return; }
        S.agents = S.agents.filter(function (a) { return a.id !== agent.id; });
        S.layout = S.layout.filter(function (it) { return !(it.type === "agent" && it.id === agent.id); });
        S.colonies.forEach(function (c) { c.agentIds = c.agentIds.filter(function (x) { return x !== agent.id; }); });
        S.colonies = S.colonies.filter(function (c) { return c.agentIds.length; });          // an empty colony is gone
        S.layout = S.layout.filter(function (it) { return it.type !== "colony" || colonyById(it.id); });
        var wasCurrent = S.current === agent.id;
        render();
        closeModal();
        if (S.panel.open && S.panel.agentId === agent.id) closePanel();
        if (wasCurrent && window.BeeZillaTalk && window.BeeZillaTalk.talkAs) window.BeeZillaTalk.talkAs(null);
      }).catch(function () { del.disabled = false; msg.textContent = "Couldn't reach BeeZilla. Try again."; });
    });
    save.addEventListener("click", function () {
      var patch = {};
      var nm = name.value.replace(/\s+/g, " ").trim();
      if (!nm) { msg.textContent = "Give it a name first."; name.focus(); return; }
      if (nm !== agent.name) patch.name = nm;
      if (role.value.trim() !== (agent.role || "")) patch.role = role.value.trim();
      if (face.value.trim() !== (agent.face || "")) patch.face = face.value.trim();
      if (draft.look !== (agent.look || "")) { patch.look = draft.look; patch.color = draft.color; }
      if (draft.creature !== (agent.creature || "")) {
        // A new picture: the server gives it that Zilla's colour, unless a colour was picked too.
        patch.creature = draft.creature;
        patch.look = draft.look;
        if (draft.look === (agent.look || "")) delete patch.color;
      }
      if (draft.domains.join("|") !== (agent.domains || []).join("|")) patch.domains = draft.domains.slice();
      if (draft.size !== (agent.size || "m")) patch.size = draft.size;
      var wantColony = colonySel.value;
      var colonyChanged = wantColony !== (agent.colonyId && colonyById(agent.colonyId) ? agent.colonyId : "");
      if (!Object.keys(patch).length && !colonyChanged) { closeModal(); return; }
      var afterwards = function () {
        // The colony choice is a move: out, into one, or the window that names a new one.
        if (!colonyChanged) return;
        if (wantColony === "__new") {
          colonyDialog({
            members: [byId(agent.id) || agent],
            opener: opener,
            onSave: function (name, purpose) {
              return api("POST", API + "/colonies", { name: name, purpose: purpose, agents: [agent.id] }).then(function (res) {
                if (!res.ok) return (res.body && res.body.error) || "That colony couldn't be made. Try again.";
                adopt(res.body);
                return "";
              });
            },
          });
        } else {
          saveItems(moveAgentTo(agent.id, wantColony ? { colony: wantColony } : null, wantColony ? "into" : undefined));
        }
      };
      if (!Object.keys(patch).length) { closeModal(); afterwards(); return; }
      save.disabled = true;
      msg.textContent = "";
      api("PATCH", API + "/" + encodeURIComponent(agent.id), patch).then(function (res) {
        save.disabled = false;
        if (!res.ok || !res.body.agent) { msg.textContent = (res.body && res.body.error) || "That couldn't be saved."; return; }
        update(res.body.agent);
        closeModal();
        afterwards();
      }).catch(function () { save.disabled = false; msg.textContent = "Couldn't reach BeeZilla. Try again."; });
    });
    x.addEventListener("click", closeModal);
    openModal(box, opener);
    name.focus();
    name.select();
  }

  // The window that names a colony. Made by a drop it says "Name your new colony", with
  // grey examples chosen from the agents inside; opened on a colony it edits it. Like every
  // window here only Esc or its X closes it, so what you typed is only lost on purpose; and
  // it can be filled in later, but the person is encouraged to fill it in now (owner).
  function colonyDialog(o) {
    var editing = !!o.colony;
    var members = o.members || membersOf(o.colony);
    var ex = colonyExamples(members);
    var box = el("div", "bzag-box", { role: "dialog", "aria-modal": "true", "aria-labelledby": "bzagTitle" });
    var head = el("div", "bzag-head");
    var h2 = el("h2", "", { id: "bzagTitle" });
    h2.textContent = editing ? "Edit " + colonyName(o.colony) : "Name your new colony";
    var x = el("button", "bzag-x", { type: "button", "aria-label": "Close" }); x.innerHTML = "&#10005;";
    head.appendChild(h2); head.appendChild(x);
    box.appendChild(head);
    if (!editing) {
      var intro = el("p", "bzag-note");
      intro.textContent = "A colony is a group of agents that work on the same thing. A name and a purpose tell BeeZilla, and the agents inside, what this group is for.";
      box.appendChild(intro);
    }
    var who = el("div", "bzag-members");
    members.forEach(function (a) {
      var chip = el("span", "bzag-chip");
      chip.appendChild(el("img", "", { alt: "", src: safeImage(a.image), draggable: "false" }));
      var t = el("span"); t.textContent = a.name;
      chip.appendChild(t);
      who.appendChild(chip);
    });
    box.appendChild(who);
    var name = el("input", "", { type: "text", maxlength: "40", autocomplete: "off", spellcheck: "false", placeholder: ex.name });
    var purpose = el("input", "", { type: "text", maxlength: "200", autocomplete: "off", placeholder: ex.purpose });
    if (editing) { name.value = o.colony.name || ""; purpose.value = o.colony.purpose || ""; }
    box.appendChild(field("Name", name));
    box.appendChild(field("Purpose", purpose, editing ? "" : "Filling these in helps. You can change them any time, from the colony's ⋯ button."));
    var msg = el("p", "bzag-msg", { role: "status", "aria-live": "polite" });
    box.appendChild(msg);
    var row = el("div", "bzag-row");
    var ungroup = null;
    if (editing) { ungroup = el("button", "bzag-btn danger", { type: "button" }); ungroup.textContent = "Ungroup"; row.appendChild(ungroup); }
    row.appendChild(el("span", "bzag-gap"));
    var save = el("button", "bzag-btn primary", { type: "button" });
    save.textContent = editing ? "Save" : "Create colony";
    row.appendChild(save);
    box.appendChild(row);

    var armed = false;
    if (ungroup) ungroup.addEventListener("click", function () {
      if (!armed) { armed = true; ungroup.textContent = "Yes, ungroup"; msg.textContent = "The agents stay, one after another, in the colony's place. Press again to ungroup."; return; }
      ungroup.disabled = true;
      api("DELETE", API + "/colonies/" + encodeURIComponent(o.colony.id)).then(function (res) {
        if (!res.ok) { ungroup.disabled = false; msg.textContent = (res.body && res.body.error) || "That couldn't be ungrouped."; return; }
        closeModal();
        load();
      }).catch(function () { ungroup.disabled = false; msg.textContent = "Couldn't reach BeeZilla. Try again."; });
    });
    function submit() {
      var nm = name.value.replace(/\s+/g, " ").trim();
      var pu = purpose.value.replace(/\s+/g, " ").trim();
      save.disabled = true;
      msg.textContent = "";
      var done = editing
        ? api("PATCH", API + "/colonies/" + encodeURIComponent(o.colony.id), { name: nm, purpose: pu }).then(function (res) {
            if (!res.ok) return (res.body && res.body.error) || "That couldn't be saved.";
            var c = colonyById(o.colony.id);
            if (c) { c.name = (res.body.colony && res.body.colony.name) || nm; c.purpose = (res.body.colony && res.body.colony.purpose) || pu; }
            render();
            return "";
          })
        : o.onSave(nm, pu);
      Promise.resolve(done).then(function (problem) {
        save.disabled = false;
        if (problem) { msg.textContent = problem; return; }
        closeModal();
      }).catch(function () { save.disabled = false; msg.textContent = "Couldn't reach BeeZilla. Try again."; });
    }
    save.addEventListener("click", submit);
    box.addEventListener("keydown", function (e) { if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); submit(); } });
    x.addEventListener("click", closeModal);
    openModal(box, o.opener || null);
    name.focus();
  }

  // ── start ────────────────────────────────────────────────────────────────
  function start() {
    if (!wantsRail()) { readyResolve(null); tellStrip("none"); return; }
    // A reader who was signed in last time gets the room for the strip at once, so the
    // page does not jump over when the list arrives. (Signed out, it goes again.)
    var known = lsGet("bz_identity");
    var width = parseInt(lsGet(LS_W) || "", 10);
    if (width >= OPEN_MIN && width <= OPEN_MAX) S.width = width;
    var open = lsGet(LS_OPEN) === "1" && !phone.matches;
    if (known && known !== "null") {
      root.classList.add("bz-has-agents");
      root.classList.toggle("bz-agents-open", open);
      S.open = open;
      setWidthVar();
    }
    // /buzzy/talk?agent=<id> (a link, or the fallback above): Talk opens as that agent.
    var wanted = null;
    try { wanted = /^\/buzzy(\/talk)?$/.test(pathNow()) ? new URLSearchParams(location.search).get("agent") : null; } catch { wanted = null; }
    var pw = parseInt(lsGet(LS_PW) || "", 10);
    if (pw >= PANEL_MIN && pw <= PANEL_MAX) S.panel.width = pw;
    loadBrainKit();
    // BeeZilla made an agent in a turn (make_agent): the strip reads the list again.
    window.addEventListener("bz:agents", function () {
      load().then(function () { if (S.panel.open) loadPanel(S.panel.agentId); });
    });
    // Bots talked to each other in a turn (voice-stage.js): the open panel lists that session now.
    window.addEventListener("bz:talked", function () { if (S.panel.open) loadPanel(S.panel.agentId); loadHive(); });
    // The privacy control moved: into Lockdown the Hive empties at once; out of it, it reads again.
    window.addEventListener("bz:privacy", function () {
      S.hive.locked = false;
      if (hiveLocked()) { S.hive.seq++; S.hive.busy = false; forgetHive(); }
      paintHive();
      loadHive();
    });
    load().then(function () {
      if (!rail) return;
      root.classList.add("bz-has-agents");
      setOpen(open, true);
      fillFaces(document);
      if (wanted) {
        try { window.history.replaceState({}, "", TALK); } catch { /* best effort */ }
        openAgent(byId(wanted), { fromUrl: true });
      }
    });
  }

  window.BeeZillaAgents = {
    ready: ready,
    strip: function () { return strip; },
    open: function (id) { var a = byId(id); if (a) openAgent(a); },
    get: function (id) { return ready.then(function () { return byId(id); }); },
    list: function () { return S.agents.slice(); },
    current: function () { return S.current && S.current !== "bzilla" ? byId(S.current) : null; },
    paint: paint,
    update: update,
    noteSession: noteSession,
    refresh: load,
    // Faces of the bots that spoke to each other: an element for [{ id, name }, …], or fill every
    // [data-bz-faces] placeholder under a node (agentTalk.ts says who spoke).
    faces: function (list, px) { return facesEl(list, px); },
    fillFaces: fillFaces,
    // The Hive's window, for a page that wants to open it.
    hive: function () { openHive("row"); },
    // BeeZilla's own face for an <img>: the animated top-left one in its mood (beeFace), or that
    // face standing still for a list (beeStill); and the call voice-stage.js makes when the top-left
    // face changes mood, so the strip's BeeZilla follows it.
    beeFace: beeFace,
    beeStill: beeStill,
    syncBeeFaces: syncBeeFaces,
    // The panel (folders and History) and the Memory tab's way back in.
    panel: function (id) { openPanel(id || S.current || "bzilla"); },
    closePanel: closePanel,
    showFolder: function (path, itemId) { showFolder(path, itemId); },
    // A picture that fills a box of px with the Zilla's visible shape centred (agent, id or "bzilla").
    pic: pic,
    edit: function (id, opener) { var a = byId(id); if (a && !isBz(a)) editDialog(a, opener || null); },
    // Who the person is talking to and the folder in view, for the History tab's filter.
    focus: function () {
      var a = S.current && S.current !== "bzilla" ? byId(S.current) : null;
      return { agent: a ? { id: a.id, name: a.name } : null, folder: null };
    },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
