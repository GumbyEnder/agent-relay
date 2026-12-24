/**
 * The site chrome: one nav, one company switcher, one settings gear.
 *
 * Three problems this file exists to end:
 *
 *  1. **The company switcher was a full-width row of tabs under the header.**
 *     It cost a whole line of vertical space on every page and grew horizontally
 *     with every company. It is a `<select>` in the nav now — one control, same
 *     height as the links, and it cannot overflow.
 *  2. **The header was crowded with personal things.** A Honey Drops chip, a plan
 *     chip, Listen and Ask sat beside the company switcher. The owner asked for
 *     them to go: the header keeps the company and your name, and everything
 *     personal (account, plan, usage, Honey Drops) lives behind one gear in the
 *     bottom-right corner of every page (settingsDock).
 *  3. **Every page hand-wrote its own nav and they drifted.** This builds the nav
 *     from one list, computes the active link from the path, and adds anything a
 *     page is missing — by id, never by index.
 *
 * Loaded by pages.nitro.ts on every HTML page, so a new page inherits it for free.
 */
(function () {
  "use strict";
  // The shared look: shapes (corners, boxes, fields), the one button and the icons. The server puts these
  // in every page's <head> (pages.nitro.ts), so nothing is painted without them; this covers a page that
  // came another way.
  var SHARED_SHEETS = ["/buzzy/shapes.css", "/buzzy/icons.css", "/buzzy/buttons.css"];
  SHARED_SHEETS.forEach(function (href) {
    if (document.querySelector('link[href="' + href + '"]')) return;
    var sheet = document.createElement("link");
    sheet.rel = "stylesheet"; sheet.href = href;
    document.head.appendChild(sheet);
  });
  ["/buzzy/shapes.js", "/buzzy/buttons.js"].forEach(function (src) {
    if (document.querySelector('script[src="' + src + '"]')) return;
    var script = document.createElement("script");
    script.src = src;
    document.head.appendChild(script);
  });

  if (!document.querySelector('link[href="/buzzy/player.css"]')) {
    var playerStyle = document.createElement("link");
    playerStyle.rel = "stylesheet"; playerStyle.href = "/buzzy/player.css";
    document.head.appendChild(playerStyle);
  }
  ["/buzzy/waveform.js", "/buzzy/player.js"].forEach(function (src) {
    if (document.querySelector('script[src^="' + src + '"]')) return;
    var script = document.createElement("script");
    script.async = false;
    script.src = src;
    document.head.appendChild(script);
  });

  // A single owner for the side-panel family. Each panel supplies its own close action.
  var panels = {};
  window.BeeZillaPanels = {
    register: function (name, close) { panels[name] = close; },
    open: function (name) { Object.keys(panels).forEach(function (key) { if (key !== name) panels[key](); }); }
  };
  (window.BeeZillaPanelQueue || []).forEach(function (entry) { window.BeeZillaPanels.register(entry[0], entry[1]); });
  window.BeeZillaPanelQueue = [];


  /**
   * CR-6 diagnostic ring buffer. Ships with the nav so every page that has the
   * header has it, and lives only in memory: nothing is written to storage and
   * nothing is transmitted unless the user ticks the box.
   *
   * The failure worth reporting usually happened BEFORE the panel was clicked,
   * which is why this is always-on rather than panel-only. Only three sources:
   * console.error, window.onerror and unhandledrejection. Never console.log,
   * never request bodies, never response bodies.
   */
  var bzDiagLog = { errors: [], requests: [] };
  function bzPush(list, item, cap) {
    list.push(item);
    if (list.length > cap) list.splice(0, list.length - cap);
  }
  (function () {
    var MAX = 50;
    var origError = console.error;
    console.error = function () {
      try {
        var parts = [];
        for (var i = 0; i < arguments.length; i++) {
          var a = arguments[i];
          parts.push(typeof a === "string" ? a : a && a.message ? String(a.message) : String(a));
        }
        bzPush(bzDiagLog.errors, {
          at: new Date().toISOString(),
          kind: "error",
          message: parts.join(" ").slice(0, 500),
          source: (document.currentScript && document.currentScript.src) || location.pathname,
        }, MAX);
      } catch (e) { /* never break logging */ }
      return origError.apply(console, arguments);
    };
    window.addEventListener("error", function (ev) {
      bzPush(bzDiagLog.errors, {
        at: new Date().toISOString(),
        kind: "onerror",
        message: String((ev && ev.message) || "script error").slice(0, 500),
        source: ev && ev.filename ? ev.filename + ":" + (ev.lineno || 0) : location.pathname,
      }, MAX);
    });
    window.addEventListener("unhandledrejection", function (ev) {
      var r = ev && ev.reason;
      bzPush(bzDiagLog.errors, {
        at: new Date().toISOString(),
        kind: "unhandledrejection",
        message: String((r && (r.message || r)) || "unhandled rejection").slice(0, 500),
        source: location.pathname,
      }, MAX);
    });
    if (window.fetch) {
      var origFetch = window.fetch;
      window.fetch = function (input, init) {
        var started = Date.now();
        var method = (init && init.method) || (input && input.method) || "GET";
        var url = typeof input === "string" ? input : (input && input.url) || "";
        return origFetch.apply(this, arguments).then(function (res) {
          if (!res.ok && res.status !== 401) {
            bzPush(bzDiagLog.requests, {
              at: new Date().toISOString(),
              method: String(method).toUpperCase(),
              url: url,
              status: res.status,
              ms: Date.now() - started,
            }, MAX);
          }
          return res;
        }, function (err) {
          bzPush(bzDiagLog.requests, {
            at: new Date().toISOString(),
            method: String(method).toUpperCase(),
            url: url,
            status: 0,
            ms: Date.now() - started,
          }, MAX);
          throw err;
        });
      };
    }
  })();

  /**
   * Client-side twin of src/lib/buzzy/feedback.ts's redaction list. It runs over
   * the diagnostic object before the expander renders it, so the preview IS the
   * payload. The server runs the same rules again before insert — belt and
   * braces, because "we redacted in the browser" is a claim about a client we
   * do not control.
   */
  function bzRedact(value) {
    var count = 0;
    var kinds = {};
    var rules = [
      ["bearer_token", /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, null],
      ["api_key", /\b(?:sk|rk|ark|pk|ghp|gho|ghu|ghs|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}/g, null],
      ["aws_key", /\bAKIA[0-9A-Z]{16}\b/g, null],
      ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, null],
      ["key_query_param", /([?&](?:token|key|api_?key|secret|password|passwd|code|sig|signature|access_token)=)[^&#\s"']+/gi, "$1[redacted]"],
      ["high_entropy", /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/=_-]{40,}(?![A-Za-z0-9+/=_-])/g, null]
    ];
    function clean(s) {
      var text = String(s);
      for (var i = 0; i < rules.length; i++) {
        var kind = rules[i][0], re = rules[i][1], repl = rules[i][2];
        text = text.replace(re, function () {
          count += 1;
          kinds[kind] = true;
          if (repl) return repl.replace("$1", arguments[1] || arguments[0]);
          return "[redacted]";
        });
      }
      return text;
    }
    function walk(v, key) {
      if (typeof v === "string") return clean(v);
      if (Array.isArray(v)) return v.map(function (x) { return walk(x); });
      if (v && typeof v === "object") {
        var out = {};
        for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) out[k] = walk(v[k], k);
        return out;
      }
      return v;
    }
    var result = walk(value);
    return { value: result, count: count, kinds: Object.keys(kinds).sort() };
  }

  /** The object the expander renders and the POST carries — one builder. */
  function bzDiagPayload(signedIn) {
    var d = {
      captured_at: new Date().toISOString(),
      page: {
        // Path only. The server strips the query and fragment again; doing it
        // here is what makes the preview honest.
        url: location.pathname,
        route: section(),
      },
      browser: {
        user_agent: navigator.userAgent,
        platform: navigator.platform || "",
        language: navigator.language || "",
      },
      display: {
        screen: (screen.width || 0) + "x" + (screen.height || 0),
        viewport: (window.innerWidth || 0) + "x" + (window.innerHeight || 0),
        device_pixel_ratio: window.devicePixelRatio || 1,
      },
      account: { signed_in: Boolean(signedIn), user_id: null },
      console_errors: bzDiagLog.errors.slice(-50),
      failed_requests: bzDiagLog.requests.slice(-50).map(function (r) {
        return { at: r.at, method: r.method, url: r.url.split(/[?#]/)[0], status: r.status, ms: r.ms };
      }),
    };
    return bzRedact(d);
  }

  var LINKS = [
    // The owner's roadmap names five main places: Talk, Library, Memory, Experts,
    // Recipes. Everything else stays one click away under "More" (`more: true`).
    { id: "talk", href: "/buzzy/talk", label: "Talk" },
    // No longer opens a new tab: the page shell below keeps Talk (and the mic)
    // alive while you move around, so the reason for the `_blank` is gone.
    { id: "library", href: "/buzzy/library", label: "Library" },
    { id: "memory", href: "/buzzy/memory", label: "Memory" },
    { id: "experts", href: "/buzzy/experts", label: "Experts" },
    { id: "recipes", href: "/buzzy/recipes", label: "Recipes" },
    // CR-48: the Planner — the scheduled jobs a person can see, pause and
    // remove. An extra place, not one of the five main ones. `more` puts a
    // link under "More"; `places` also puts it in Talk's row, which is one line with
    // a More of its own (places.js; decided 2026-12-23).
    { id: "planner", href: "/buzzy/planner", label: "Planner", more: true },
    // Issue #874. Privacy and Getting started are in the gear and the account menu.
    { id: "privacy", href: "/buzzy/privacy", label: "Privacy and approvals", more: true },
    { id: "getting-started", href: "/buzzy/getting-started", label: "Getting started", more: true },
    { id: "hive", href: "/buzzy/hive", label: "Hive", more: true, places: true },
    { id: "sketch", href: "/buzzy/sketch", label: "Sketch", more: true, places: true },
    { id: "orchestrate", href: "/buzzy/orchestrate", label: "Orchestrate", more: true, places: true },
    { id: "studio", href: "/buzzy/studio", label: "Music studio", more: true, places: true },
    { id: "capabilities", href: "/buzzy/capabilities", label: "What BeeZilla can do", more: true, places: true },
    // The installer is a place in the product, not a README footnote: a person
    // who arrives wanting the desktop app should not have to open "More" to
    // find it. It sits in the row with the other places (and in #bzPlaces).
    { id: "download", href: "/buzzy/download", label: "Download" },
    // "Honey", not "Honey Drops": #bzPlaces says Honey, and this label is what an
    // anchor looks like on a page that did not hand-write one.
    { id: "wallet", href: "/buzzy/wallet", label: "Honey", more: true, places: true },
    { id: "publish", href: "/buzzy/upload", label: "Publish", more: true, places: true },
  ];

  // The BeeZilla app: its window (or its own server) puts a bridge on the page (desktop/preload.cjs,
  // linux/gateway/bridge.js). It has one owner, always signed in, so what "Log out" and "Sign in"
  // mean there is the BeeZilla account it is connected to. The website has no bridge.
  var inApp = window.beezilla && window.beezilla.account ? window.beezilla : null;
  // Nobody needs the installer inside the app (pages.nitro.ts leaves it out of the served row too).
  if (inApp) LINKS = LINKS.filter(function (l) { return l.id !== "download"; });
  // The app's own owner until an account is connected (LOCAL_OWNER_EMAIL, src/lib/local-owner.ts).
  function appConnected(email) { return !/@beezilla\.local$/i.test(String(email || "")); }
  function appSignIn() {
    // The app says itself what went wrong; only a finished sign-in has anything to show here.
    Promise.resolve(inApp.account.signin()).then(function (r) {
      if (r && r.ok && r.data && r.data.ok) window.location.href = "/buzzy/talk";
    }).catch(function () { /* the window was closed */ });
  }

  function section(pathname) {
    var p = (pathname || location.pathname).replace(/\.html$/, "").replace(/\/+$/, "");
    if (/^\/buzzy(\/talk)?$/.test(p)) return "talk";
    var m = /^\/buzzy\/([a-z-]+)$/.exec(p);
    if (!m) return "";
    var seg = m[1];
    if (seg === "library") return "library";
    if (seg === "memory" || seg === "remember") return "memory";
    if (seg === "upload") return "publish";
    if (seg === "profile" || seg === "landing" || seg === "login") return "";
    return seg;
  }

  // The header cancels whatever horizontal padding its containing page puts on
  // <body> so the bar can span the viewport. That number is a SNAPSHOT of the
  // current page's CSS, so it must be re-derived whenever the active page (and
  // therefore its body rule) changes: a soft navigation from Capabilities (body
  // padding 17.6px) to Talk (none) used to leave margin-left at -17.6px with no
  // padding left to cancel, pushing the header 18px off the viewport (BZ-11
  // residual, "after stopping voice"). boot() returns early when the chrome
  // already exists, so the re-derive lives in applyBleed() and boot() calls it.
  var chromeBleedHeader = null;
  function applyBleed() {
    var h = chromeBleedHeader;
    if (!h || !h.isConnected) h = chromeBleedHeader = document.querySelector("#bzChrome") ? document.querySelector("#bzChrome").closest("header") : null;
    if (!h) return;
    var bcs = window.getComputedStyle(document.body);
    var padL = parseFloat(bcs.paddingLeft) || 0;
    var padR = parseFloat(bcs.paddingRight) || 0;
    h.style.marginLeft = (-padL) + "px";
    h.style.marginRight = (-padR) + "px";
  }
  window.addEventListener("resize", applyBleed);

  // ── The pinned bar's own arithmetic (CR-14) ──────────────────────────────
  // Two sticky siblings: the chrome head at top:0 and #bzHead directly under it.
  // #bzHead's `top` is the chrome head's MEASURED height, published as
  // --bz-chrome-h. Measured, never guessed: the company select, the plan line and a
  // long account name all change it, and a guess leaves a strip of page showing
  // through between the two bars (or hides the top of the Talk row under the name).
  // Math.ceil, so a fractional height overlaps by a hair instead of gapping.
  function chromeHeadEl() {
    var beat = document.querySelector("header.bz-chrome-head");
    if (beat) return beat;
    var c = document.getElementById("bzChrome");
    return c && c.closest ? c.closest("header") : null;
  }
  function measureChromeHead() {
    var h = chromeHeadEl();
    if (!h) return;
    h.classList.add("bz-chrome-head");
    var px = Math.ceil(h.getBoundingClientRect().height);
    document.documentElement.style.setProperty("--bz-chrome-h", Math.max(0, px) + "px");
  }
  window.bzMeasureChromeHead = measureChromeHead;
  var headRO = null;
  function watchChromeHead() {
    measureChromeHead();
    var h = chromeHeadEl();
    if (!h) return;
    if (typeof ResizeObserver !== "function") { window.addEventListener("resize", measureChromeHead); return; }
    if (headRO) headRO.disconnect();
    headRO = new ResizeObserver(measureChromeHead);
    headRO.observe(h);
    // The keyboard class changes this header's height to 0 and back; a ResizeObserver
    // catches that too, but one explicit pass keeps the offset right in the same frame.
    window.addEventListener("resize", measureChromeHead);
  }

  // ── A phone with the keyboard open ──────────────────────────────────────
  // The pinned bar is the whole website's chrome; with the keyboard up it would eat
  // most of the screen, and the composer — the point of the page — would be squeezed.
  // So on a phone the bar collapses to the Talk row (html.bz-kb): the name row, the
  // search and the places give way until the keyboard goes. Detected two ways, because
  // phones disagree: the visual viewport shrinking under the layout viewport
  // (iOS/Android), and a window that is simply too short to be a phone without a
  // keyboard. Both only on a phone width — a desktop window dragged short is not a
  // keyboard.
  function watchKeyboard() {
    var root = document.documentElement;
    var apply = function () {
      if (window.innerWidth > 760) { root.classList.remove("bz-kb"); measureChromeHead(); return; }
      var vv = window.visualViewport;
      var covered = vv ? Math.max(0, window.innerHeight - (vv.height + vv.offsetTop)) : 0;
      var open = covered > 120 || window.innerHeight <= 520;
      if (root.classList.contains("bz-kb") !== open) {
        root.classList.toggle("bz-kb", open);
        measureChromeHead();
      }
    };
    apply();
    window.addEventListener("resize", apply);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", apply);
      window.visualViewport.addEventListener("scroll", apply);
    }
  }
  watchKeyboard();
  window.addEventListener("bz:page", function () { watchChromeHead(); });


  function style() {
    if (document.getElementById("bz-chrome-css")) return;
    var s = document.createElement("style");
    s.id = "bz-chrome-css";
    s.textContent = [
      // BZ-23: the dead `#companyTabs` divs are gone from talk/library/memory and
      // companies.js no longer mounts into a cached copy, so there is nothing left
      // to hide here. The visible switcher is the #bzSelect row below.
      "#bzChrome{display:flex;align-items:center;gap:.55rem;flex-wrap:nowrap;min-width:0}",
      // The company lives at the bottom left, in the strip (agents.css). These are for a page with no
      // strip, where it stays up here as a word and a drop-down.
      "#bzChrome .bz-co-wrap{display:flex;align-items:center;gap:.3rem;min-width:0}",
      "#bzChrome .bz-co-mark,#bzChrome .bz-co-name{display:none}",
      "#bzChrome .bz-co-label{color:#8d8d8d;font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;white-space:nowrap}",
      "#bzChrome select.bz-co-select{appearance:none;background:#101010;color:#f2f2f2;border:1px solid #2c2c2c;border-radius:8px;padding:.28rem 1.5rem .28rem .5rem;font:inherit;font-size:.82rem;max-width:15rem;text-overflow:ellipsis;cursor:pointer;background-image:linear-gradient(45deg,transparent 50%,#8d8d8d 50%),linear-gradient(135deg,#8d8d8d 50%,transparent 50%);background-position:calc(100% - 14px) 52%,calc(100% - 9px) 52%;background-size:5px 5px,5px 5px;background-repeat:no-repeat}",
      // ── Settings dock (settingsDock): the gear, its panel and the live-mic pill ──
      // Pinned to the bottom-right corner. z-index 45 sits above page content and the
      // back-to-top button (40) but UNDER every pop-up a page opens — account menus and
      // the recipe purchase modal (50), the History drawer (60/61), share and the
      // Inspiration viewer (10000) — so a dialog always covers the gear, never the reverse.
      // Every rule is id-scoped and names its own box: pages style bare `button` and `a`
      // (filled yellow buttons, page link colours), and the dock must look the same on all.
      "#bzDock{position:fixed;right:22px;bottom:22px;z-index:45;display:flex;align-items:center;gap:10px;font-family:system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif;font-size:16px;line-height:1.4}",
      "#bzDock [hidden]{display:none!important}",
      "#bzGear{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:44px;height:44px;min-width:0;min-height:0;margin:0;padding:0;border-radius:50%;border:1px solid #3a3a3a;background:#161616;color:#d6d6d6;box-shadow:0 6px 18px rgba(0,0,0,.45);cursor:pointer;transition:color .15s,border-color .15s}",
      "#bzGear svg{width:22px;height:22px;display:block;transition:transform .25s}",
      "#bzGear:hover,#bzGear[aria-expanded='true']{color:var(--bzag-text, var(--bz-accent));border-color:var(--bz-accent);background:#161616}",
      "#bzGear[aria-expanded='true'] svg{transform:rotate(45deg)}",
      "#bzGear:focus-visible{outline:2px solid var(--bz-accent);outline-offset:3px}",
      "@media (prefers-reduced-motion:reduce){#bzGear svg,#bzSettings .bzs-bar span{transition:none}}",
      // The mode's sign lies on the gear's own corner and takes no room of its own. Its shape says it as well as
      // its colour: a lock, a shield, a globe.
      "#bzModeSign{position:absolute;right:-7px;top:-9px;display:flex;align-items:center;justify-content:center;width:26px;height:26px;background:#0a0a0a;clip-path:polygon(50% 0%,93.3013% 25%,93.3013% 75%,50% 100%,6.6987% 75%,6.6987% 25%);pointer-events:none}",
      "#bzModeSign svg{width:16px;height:16px}",
      "#bzModeSign svg,#bzSettings .bzs-mode svg{display:block;fill:none;stroke:currentColor;stroke-width:2.4}",
      "#bzModeSign[data-mode='lockdown'],#bzSettings .bzs-mode[data-mode='lockdown']{color:#ff8a80}",
      "#bzModeSign[data-mode='advocate'],#bzSettings .bzs-mode[data-mode='advocate']{color:#ffc107}",
      "#bzModeSign[data-mode='open'],#bzSettings .bzs-mode[data-mode='open']{color:#5fd38d}",
      "#bzSettings .bzs-mode{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 4px;font-size:17px;font-weight:700}",
      "#bzSettings .bzs-mode svg{width:22px;height:22px}",
      "#bzSettings .bzs-mode .bzs-muted{flex:1 1 100%;font-weight:400}",
      "@media (max-width:640px){html:has(#bzAskBar.on) #bzModeSign{display:none}}",   // with the gear (ask-bar.css)
      "@media (forced-colors:active){#bzModeSign{clip-path:none;border:1px solid CanvasText}}",
      "#bzMicLive{display:inline-flex;align-items:center;gap:8px;box-sizing:border-box;height:36px;padding:0 6px 0 12px;border-radius:999px;border:1px solid color-mix(in srgb, var(--bz-accent) 30%, #141414);background:color-mix(in srgb, var(--bz-accent) 5%, #141414);color:var(--bzag-text, var(--bz-accent));font-size:13px;font-weight:700;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.45)}",
      "#bzMicLive .bz-mic-dot{width:8px;height:8px;border-radius:50%;background:#ff5a5a;box-shadow:0 0 0 3px rgba(255,90,90,.2)}",
      "#bzMicLive.paused .bz-mic-dot{background:#9a9a9a;box-shadow:none}",
      "#bzMicLive.paused{padding-right:12px}",
      "#bzMicLive button{display:inline-flex;align-items:center;box-sizing:border-box;height:26px;min-height:0;min-width:0;margin:0;box-shadow:none;padding:0 10px;border-radius:999px;font:inherit;font-size:12px;font-weight:700;letter-spacing:normal;text-transform:none;cursor:pointer}",
      "#bzMicLive button:focus-visible{outline:2px solid var(--bz-accent);outline-offset:2px}",
      "#bzMicCut{border:1px solid color-mix(in srgb, var(--bz-accent) 35%, #141414);background:color-mix(in srgb, var(--bz-accent) 10%, #141414);color:var(--bzag-text, var(--bz-accent))}",
      "#bzMicCut:hover{background:color-mix(in srgb, var(--bz-accent) 18%, #141414)}",
      "#bzMicStop{border:1px solid #5b1f24;background:#2a1214;color:#ffb4b4}",
      "#bzMicStop:hover{background:#3a171a}",
      "#bzSettings{position:fixed;right:22px;bottom:78px;box-sizing:border-box;width:min(360px,calc(100vw - 32px));max-height:calc(100vh - 110px);overflow-y:auto;padding:14px 16px 16px;border-radius:14px;border:1px solid #2c2c2c;background:#121212;color:#e8e8e8;box-shadow:0 24px 60px rgba(0,0,0,.6);text-align:left}",
      "#bzSettings .bzs-head{display:flex;align-items:center;justify-content:space-between;margin:0 0 4px}",
      "#bzSettings .bzs-title{font-size:15px;font-weight:700;color:#f2f2f2;margin:0}",
      "#bzSettings .bzs-close{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;min-height:0;min-width:0;margin:0;box-shadow:none;padding:0;border:0;border-radius:8px;background:none;color:#8d8d8d;font:inherit;font-size:20px;line-height:1;cursor:pointer}",
      "#bzSettings .bzs-close:hover{color:var(--bzag-text, var(--bz-accent));background:#1c1c1c}",
      "#bzSettings .bzs-sec{padding:12px 0;border-top:1px solid #232323}",
      "#bzSettings .bzs-sec:last-child{padding-bottom:0}",
      "#bzSettings .bzs-h{margin:0 0 6px;font-size:14px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#b5b5b5}",
      "#bzSettings .bzs-name{font-size:15px;font-weight:600;color:#f2f2f2;word-break:break-word}",
      "#bzSettings .bzs-email{font-size:13px;color:#9a9a9a;margin-top:2px;word-break:break-all}",
      "#bzSettings .bzs-row{display:flex;align-items:center;justify-content:space-between;gap:10px}",
      // Rows one under another keep the same 12px apart as the first row from the email
      // (owner, 2026-12-02: "Your AI key touches Log out"), and a button or link keeps its
      // words on one line while the words beside it wrap ("Your AI / key" stood two lines tall).
      "#bzSettings .bzs-name + .bzs-row,#bzSettings .bzs-email + .bzs-row,#bzSettings .bzs-row + .bzs-row{margin-top:12px}",
      "#bzSettings .bzs-row > .bzs-btn{flex:0 0 auto;white-space:nowrap}",
      "#bzSettings .bzs-row:has(> .bzs-btn + .bzs-btn){flex-wrap:wrap}",   // two buttons: one under the other when the panel is narrow
      "#bzSettings .bzs-row > .bzs-muted{flex:1 1 auto;min-width:0}",
      "@media (max-width:360px){#bzSettings .bzs-row{flex-wrap:wrap}#bzSettings .bzs-row > .bzs-muted{flex:1 1 9em}}",   // a wide font pushed Log out over the edge
      "#bzSettings .bzs-plan{display:inline-flex;align-items:center;border-radius:999px;padding:2px 10px;font-size:12px;font-weight:800;letter-spacing:.04em;border:1px solid #3a3a3a;color:#cfcfcf}",
      "#bzSettings .bzs-plan.pro{background:var(--bz-accent);color:var(--bz-accent-ink);border-color:var(--bz-accent)}",
      "#bzSettings .bzs-plan.starter{background:#1d2b22;color:#a9f0c4;border-color:#2c5138}",
      "#bzSettings .bzs-renew{font-size:12px;color:#9a9a9a}",
      "#bzSettings .bzs-meter{margin-top:12px}",
      "#bzSettings .bzs-meter-top{display:flex;justify-content:space-between;gap:10px;font-size:13px;color:#cfcfcf}",
      "#bzSettings .bzs-meter-top b{font-weight:600;color:#f2f2f2}",
      "#bzSettings .bzs-bar{height:6px;margin-top:6px;border-radius:999px;background:#262626;overflow:hidden}",
      "#bzSettings .bzs-bar span{display:block;height:100%;width:0;border-radius:999px;background:var(--bz-accent);transition:width .3s}",
      "#bzSettings .bzs-bar.low span{background:#ff7a59}",
      "#bzSettings .bzs-note{margin:10px 0 0;font-size:12px;color:#7d7d7d}",
      "#bzSettings .bzs-honey{font-size:15px;font-weight:700;color:var(--bzag-text, var(--bz-accent))}",
      "#bzSettings .bzs-muted{font-size:16px;line-height:1.4;color:#bdbdbd;margin:0}",
      // The narrowest phones: the kinds above the Inspiration wall stop short of the gear, which lay on one of them.
      "@media (max-width:360px){.bz-insp-kinds{padding-inline-end:52px!important}}",
      // Phone width: the corner insets match the 16px page gutter.
      "@media (max-width:640px){#bzDock{right:16px;bottom:16px}#bzSettings{right:16px;bottom:72px;max-height:calc(100vh - 100px)}#bzMicLive button{height:32px}}",
      // The Feedback pill (CR-6) wears the class the Ask pill had, and its panel opens
      // under the header. Minimised it docks bottom-LEFT, the app's corner for folded
      // panels (share, Inspiration): bottom-right is the settings gear's.
      "#bzChrome button.bz-ask{display:inline-flex;align-items:center;gap:.35rem;background:var(--bz-accent);color:var(--bz-accent-ink);border:1px solid var(--bz-accent);border-radius:999px;padding:.3rem .7rem;font:inherit;font-size:.82rem;font-weight:700;cursor:pointer;white-space:nowrap}",
      "#bzChrome button.bz-ask:hover,#bzChrome button.bz-ask[aria-expanded='true']{border-color:var(--bz-hover-line, #fff)}",
      "#bzChrome button.bz-ask:focus-visible{outline:2px solid var(--bz-accent);outline-offset:2px}",
      "#bzFeedback{position:fixed;right:1rem;top:64px;width:min(440px,calc(100vw - 2rem));max-height:min(640px,calc(100vh - 88px));background:#101010;border:1px solid #2c2c2c;border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.55);display:none;flex-direction:column;z-index:900;padding:.7rem}",
      "#bzFeedback.open{display:flex}",
      "#bzFeedback .bz-panel-head{display:flex;align-items:center;justify-content:space-between;padding:0 .2rem .5rem;font-size:.85rem;color:#c9c9c9}",
      "#bzFeedback .bz-panel-close{background:none;border:0;color:#8d8d8d;font-size:1rem;cursor:pointer;padding:0 .2rem}",
      "#bzFeedback .bz-panel-close:hover{color:var(--bzag-text, var(--bz-accent))}",
      "#bzFeedback .bz-panel-tools{display:flex;align-items:center;gap:.35rem}",
      "#bzFeedback.min{max-height:60px;top:auto;bottom:1rem;width:auto;min-width:220px}",
      "#bzFeedback.min .bz-panel-body{display:none}",
      // Short desktop Sketch windows need the document to scroll past the shared
      // header and page controls, while keeping a drawable canvas in the page flow.
      // The shell rewrites the page body height to body > #bzPage, so override it here.
      "@media (min-width:641px) and (max-height:700px){html:has(body > #bzPage #board) .bz-head{position:static}html:has(body > #bzPage #board) body > #bzPage{height:auto;min-height:100vh;overflow:visible}}",
      "#bzFeedback .bz-fb-body{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:.55rem;padding:0 .1rem .2rem}",
      "#bzFeedback .bz-fb-label{font-size:.8rem;color:#c9c9c9}",
      "#bzFeedback .bz-fb-text{width:100%;box-sizing:border-box;background:#0b0b0b;color:#f2f2f2;border:1px solid #333;border-radius:10px;padding:.6rem .7rem;font:inherit;font-size:.9rem;resize:vertical;min-height:96px;flex:1 1 auto}",
      "#bzFeedback .bz-fb-text:focus{outline:2px solid var(--bz-accent);outline-offset:1px}",
      "#bzFeedback .bz-fb-row{position:relative;display:flex;align-items:center;gap:.55rem;flex-wrap:wrap}",
      // The label is the button; the file box itself is out of sight, and still there for the keyboard.
      "#bzFbShot{position:absolute;width:1px;height:1px;margin:0;padding:0;opacity:0;pointer-events:none}",
      "#bzFbShot:focus-visible + label{outline:2px solid var(--bz-accent)}",
      // `hidden` must win over the rows' display:flex: without this the empty picture
      // row (a broken-image icon and Remove) showed before any picture was attached.
      "#bzFeedback [hidden]{display:none!important}",
      "#bzFeedback .bz-fb-shot{max-width:100%;max-height:160px;border:1px solid #333;border-radius:8px;display:block}",
      // The level bar moves with your voice while it listens: proof it hears you.
      "#bzFeedback .bz-fb-level{display:inline-block;width:56px;height:6px;border-radius:999px;background:#2a2a2a;overflow:hidden;flex:none}",
      "#bzFeedback .bz-fb-level i{display:block;height:100%;width:0;background:var(--bz-accent);transition:width .08s linear}",
      "#bzFeedback .bz-fb-hint{font-size:.75rem;color:#8d8d8d}",
      "#bzFeedback .bz-fb-check{display:flex;align-items:center;gap:.45rem;font-size:.82rem;color:#c9c9c9}",
      // Pages style every input full-width (Talk: `textarea, input {width:100%}`), which
      // pushed the checkbox to the middle of its row and squeezed its label to the edge.
      "#bzFeedback .bz-fb-check input{width:auto;height:auto;margin:0;padding:0;flex:none}",
      "#bzFeedback .bz-fb-body > button{align-self:flex-start}",
      "#bzFeedback .bz-fb-diag{margin:0;max-height:220px;overflow:auto;background:#070707;border:1px solid #262626;border-radius:8px;padding:.5rem;font-size:.7rem;line-height:1.35;color:#bdbdbd;white-space:pre-wrap;word-break:break-word}",
      "#bzFeedback .bz-fb-never{font-size:.72rem;line-height:1.4;color:#7d7d7d;margin:0}",
      "#bzFeedback .bz-fb-actions{display:flex;justify-content:flex-end}",
      "#bzFeedback .bz-fb-status{font-size:.78rem;color:#c9c9c9;margin:0;min-height:1em}",
      "#bzFeedback .bz-fb-done p{margin:.25rem 0;font-size:.88rem;color:#e6e6e6}",
      "#bzFeedback .bz-fb-done code{background:#1b1b1b;border-radius:6px;padding:.1rem .35rem;color:var(--bzag-text, var(--bz-accent))}",
      "@media (max-width:560px){#bzFeedback{left:.5rem;right:.5rem;top:56px;width:auto;max-height:calc(100vh - 68px)}}",
      "#bzFeedback.min{left:1rem;right:auto}",
      // The chrome renders inside eleven different page stylesheets, and three of
      // them set their own body font-size/line-height (sketch+studio 14px/1.5,
      // capabilities 15px/1.55, memory inherits the browser default). An inherited
      // unitless line-height therefore changed the identity cluster's height and
      // dropped the chips 2px on memory alone (BZ-11 residual, Nov 2026). The
      // chrome pins its OWN metrics so no host page can move it again.
      // ...and the font. Three hosts ship three different body stacks, and only
      // memory actually LOADS Inter (Google Fonts) — the other ten just name it and
      // fall through to the system face. So the company <select> and the chips
      // measured 1-6px wider on memory and the identity cluster's left edge wandered.
      // The chrome is one identity in one place: it names a stack every host can
      // resolve the same way instead of inheriting whatever the page happened to load.
      ".bz-brandrow,.bz-brandrow *{line-height:1.55;font-family:system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif}",
      ".bz-brandrow{display:flex;align-items:center;gap:.9rem;height:56px;min-height:56px;padding:0 .1rem;font-size:16px}",
      ".bz-brandrow .bz-brand{display:flex;align-items:center;gap:.5rem;text-decoration:none;color:#f2f2f2}",
      ".bz-brandrow .bz-brand img{width:26px;height:26px;border-radius:6px;display:block}",
      ".bz-brandrow .bz-brand strong{font-size:.98rem;letter-spacing:.01em}",
      ".bz-brandrow .bz-cluster{margin-left:auto;display:flex;align-items:center;gap:.7rem;min-width:0}",
      // The link row lives IN the brand row now (owner's markup, Nov 2026): the
      // nav was a second full-width bar that cost a whole row of vertical space on
      // every page. It sits between the brand and the identity cluster, centred,
      // and shrinks (scrolls sideways) before the cluster does. `safe center` falls
      // back to `start` the moment the row is wider than the bar, so centring can
      // never clip the first link.
      ".bz-brandrow #bzNav{flex:1 1 auto;min-width:0;display:flex;align-items:center;justify-content:safe center;gap:.9rem;overflow-x:auto;scrollbar-width:none;padding:0 4px}",
      ".bz-brandrow #bzNav::-webkit-scrollbar{display:none}",
      "#bzChrome{flex:0 1 auto;min-width:0;max-width:100%}",
      // The chrome must style itself: /buzzy/landing has no nav CSS of its own, so
      // links fell back to the browser default (blue, underlined) on the one page
      // every visitor sees first. Page styles that are more specific still win.
      "#bzNav a{color:#9a9a9a;text-decoration:none;font-size:.86rem;font-weight:500;white-space:nowrap;padding:.15rem 0;border:0}",
      "#bzNav a:hover{color:#f2f2f2}",
      "#bzNav a:focus-visible{outline:2px solid var(--bz-accent);outline-offset:3px;border-radius:4px}",
      "#bzNav a.active{color:var(--bzag-text, var(--bz-accent));font-weight:700}",
      // Bug B (video-book, room 17689/17710): the header rebuild moves a page's own
      // <nav> out of <header> into the .bz-toolbar strip below it, so the page's
      // `header nav a` rules stop matching. There its links are buttons (owner, 2026-12-23:
      // "the talk, library, video books buttons have to be proper buttons"): they are marked
      // as they move, and buttons.css draws them.
      ".bz-toolbar nav{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}",
      // Close together on a phone, so that a page's three places fit side by side at 390px; where they don't, they wrap whole.
      "@media (max-width:640px){.bz-toolbar nav{gap:.35rem .25rem;padding-inline:.5rem .3rem;--btn-room:.1em;--btn-gap:.3rem}}",
      ".bz-chrome-scroll{overflow-x:auto;scrollbar-width:none}",
      "#bzChrome .bz-account{display:block;flex:0 1 auto;min-width:0!important;max-width:100%;overflow:hidden;text-overflow:ellipsis;color:#8d8d8d;font-size:.82rem;text-decoration:none;white-space:nowrap}",
      "#bzChrome button.bz-ask{flex:0 0 auto}",
      "#bzChrome .bz-account:hover{color:var(--bzag-text, var(--bz-accent))}",
      // The dropdown is chrome, so the chrome styles it: pages without a local
      // .account-menu rule (landing, wallet) would otherwise get an unstyled block.
      "#bzChrome .account-menu{position:absolute;top:100%;right:0;margin-top:.4rem;background:#141414;border:1px solid #2A2A2A;border-radius:6px;padding:.7rem .9rem;min-width:200px;z-index:60;box-shadow:0 6px 20px rgba(0,0,0,.5);text-align:left}",
      "#bzChrome .account-menu .am-name{font-weight:600;color:#fff;font-size:.9rem}",
      "#bzChrome .account-menu .am-email{font-size:.75rem;color:#888;margin:.15rem 0 .6rem;word-break:break-all}",
      "#bzChrome .account-menu .am-plan{font-size:.74rem;color:#b9b9b9;line-height:1.35;margin:0 0 .6rem;padding-top:.5rem;border-top:1px solid #2a2a2a}",
      // CR-48: the Planner's way in, in the header's own menu. It used to live only
      // under "More", and the link row is hidden on every page that carries the
      // website's header (html.bz-has-head #bzNav) — so "More" was a menu nobody
      // could open and the Planner had no visible door at all (room 14074).
      "#bzChrome .account-menu .am-link{display:flex;align-items:center;min-height:44px;margin:0;color:var(--bzag-text,var(--bz-accent));font-size:1rem;font-weight:600;text-decoration:none;white-space:nowrap}",
      "#bzChrome .account-menu .am-link:hover{text-decoration:underline}",
      "#bzChrome .account-menu .am-signout{width:100%;font-size:.8rem;padding:.4rem .6rem;background:#1b1b1b;color:#e8e8e8;border:1px solid #333;border-radius:6px;cursor:pointer}",
      ".bz-chrome-scroll::-webkit-scrollbar{display:none}",
      // ── Phone width (≤640px) ─────────────────────────────────────────────
      // At 390px the identity cluster (then honey · plan · Listen · mic · company ·
      // account · Ask) was wider than the screen, so it pushed the document to
      // 571px and clipped every label on the right: "Recip", "Mor", and a company
      // select hanging off the edge. Wrapping the cluster and the link row keeps
      // each label whole; the bars grow taller instead of the page growing wider.
      // `#bzNav` needs !important because ensureNav() pins flex-wrap:nowrap inline
      // (the desktop bar is one unbroken strip) — the inline value cannot be
      // outranked by a stylesheet any other way.
      "@media (max-width:640px){",
      ".bz-brandrow{height:auto;min-height:0;flex-wrap:wrap;row-gap:.1rem;padding:0 0 .1rem}",
      ".bz-brandrow .bz-brand img{width:32px;height:32px}",
      // CR-13: the identity cluster was one non-wrapping line inside a 390px bar, so
      // the company select was squeezed to 87px (\"No co…\") beside a fixed 5.5rem
      // account link and an 84px Feedback pill. Two rows instead: the company owns a
      // row of its own and the select takes the full width; account and Feedback
      // share the row under it, each whole.
      ".bz-brandrow .bz-cluster{margin-left:0;width:100%;gap:.4rem}",
      "#bzChrome{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.4rem .5rem;width:100%;flex-wrap:nowrap}",
      "#bzChrome .bz-co-wrap{grid-column:1 / -1;display:flex;align-items:center;gap:.45rem;min-width:0;width:100%}",
      "#bzChrome .bz-co-label{flex:0 0 auto}",
      "#bzChrome select.bz-co-select{flex:1 1 auto;min-width:0;max-width:100%;width:100%}",
      "#bzChrome .bz-account{min-width:0!important;max-width:100%;justify-self:stretch;font-size:.9rem;padding:.2rem 0}",
      "#bzChrome button.bz-ask{justify-self:end;font-size:.78rem;padding:.28rem .6rem}",
      ".bz-brandrow #bzNav{order:3;flex:1 1 100%;width:100%;flex-wrap:wrap!important;justify-content:flex-start;gap:.3rem .7rem;overflow-x:visible}",
      ".bz-brandrow #bzNav a{font-size:.8rem}",
      ".bz-navbar{display:none}",
      ".bz-navbar::-webkit-scrollbar{display:none}",
      "}",
      // CR-13: where the places row exists it is the menu; the top link row does not
      // repeat it on a phone, so there can never be a second nav (or a More) below it.
      "@media (max-width:760px){html.bz-has-places #bzNav{display:none!important}}",
      // Honey Drops, plan and company: inside the menu under your name, never in the bar.
      ".bz-account[href='/buzzy/profile']::after{content:' \\25BE';font-size:1em;opacity:.85}",
      // ── Pages with the website's header (#bzHead) ─────────────────────────────
      // The places live in the header's row under the search, on every page (owner,
      // 2026-11-20), so the old link row up here hides. The bar is the same quiet bar
      // with the real face on every page.
      //
      // PINNED (CR-14, owner via buzzygrok 2026-11-25): "a slim pinned bar: face/name +
      // Talk to BeeZilla + search + places row, position:sticky; top:0". The chrome head
      // and #bzHead are two sticky siblings, so the bar that holds still is exactly the
      // stack you see: face and name at y=0, everything else under it. #bzHead's own
      // `top` is the measured height of this header (--bz-chrome-h in nav.js), never a
      // guess: the company select and a long account name both change that height.
      // It has to be OPAQUE — a transparent pinned bar shows the page scrolling through
      // the face row.
      "html.bz-has-head #bzNav,html.bz-has-head .bz-navbar{display:none!important}",
      // (cited by the self-knowledge answer sk-036 — keep this sentence: Talk to BeeZilla is the voice switch on every page, so the Listening pill by the gear stays out of the way.)
      "html.bz-has-head header:has(#bzChrome){position:sticky!important;top:0!important;z-index:41;background:var(--bz-panel,#0A0A0A)!important}",
      // A phone with the keyboard up: the pinned bar must not eat the screen. Only the
      // Talk row stays; the name row goes so the composer sits at the top.
      "html.bz-kb .bz-chrome-head{display:none!important}",
      "html.bz-has-head .bz-brandrow .bz-brand img{width:44px;height:44px;border-radius:10px;object-fit:contain}",
      "html.bz-has-head .bz-brandrow .bz-brand strong{font-size:1.1rem;font-weight:800;letter-spacing:.01em}",
      "html.bz-has-head #bzMicLive{display:none!important}",
      // A phone on Orchestrate: the website's bar is ~515px tall at 360px wide (the
      // composer 183 + search 68 + the places row 224) and CR-14 pins it. Pinned, it
      // left 142px of an 800px screen for the editor — the toolbar began at y=658 and
      // could never be scrolled clear of it, and the fixed gear (44px at 16/16) sat on
      // its second button row, so "Import" read "Imp" (buzzygrok, 2026-11-26). On this
      // page, on a phone, the bar scrolls away and Orchestrate pins its own toolbar
      // under the face row instead. Desktop keeps the pinned bar: there the editor
      // starts at y=406. The class is boot()'s (section() === "orchestrate"); a page
      // cannot reach this element with its own CSS — HEAD_AREA rewrites page rules.
      //
      // Library is the same 515 / 477 / 440px bar (measured at 360 / 390 / 430), and
      // pinned it held a document list to the 146px strip under it for the whole visit
      // (buzzygrok, 2026-11-26). There is no workspace under this one to keep clear, so
      // the list scrolls and the bar goes with it — it comes back on a scroll up.
      //
      // Sketch is the third: the canvas is the page, and 515px of bar above it left a
      // 34px strip of canvas at 360 (measured on a local production build, CR-15). The
      // bar scrolls away there too; the canvas page then starts right under the face row.
      //
      // Memory is the fourth, and it was the one left out. The bar is 441px at 390 and
      // the tree began at y=970 on a 664px screen behind a bar that never moved: a pinned
      // 441 leaves an 84px band for the whole visit, so the brain tree could never be
      // seen at all, only scrolled past 84px at a time (buzzygrok, signed-in QA of
      // 7121752: "Memory only shows the REMEMBERED heading in view"). Unpinned, the bar
      // scrolls away and the tree (now first on the page, see memory.html) starts at 527.
      "@media (max-width:640px){html.bz-on-orchestrate .bz-head,html.bz-on-library .bz-head,html.bz-on-sketch .bz-head,html.bz-on-memory .bz-head{position:static}}",
      // Recipes leaves the 640px band: static at every width. The phone fix (#707, rooms
      // 15188/15216) unpinned it there, but the same arithmetic bites on desktop: measured
      // at 1280x800 on a local production build (scripts/probe-recipes-head-1280.mjs), the
      // pinned stack is 406px (chrome head 67 + #bzHead 339) and at max scroll it covers
      // the top band of the viewport, so whichever grid row lands in it loses its title —
      // on buzzygrok's signed-in shelf (room 15239) the LAST card's title sat under it
      // ("Chase A Late Invoice" showed description and footer only). scroll-padding-top
      // cannot fix a manual scroll: it moves only programmatic and anchor scrolling, and
      // the document is the scroller here (the probe lists zero inner scrollers). So the
      // shelf gets the same call as the phone: the bar scrolls away and the shelf scrolls
      // clear of it. The 67px chrome head (company, account, feedback) stays pinned.
      "html.bz-on-recipes .bz-head{position:static}",
      // Video book, on a phone: the Talk composer, See board, Inspiration search and
      // the tab strip all rendered ABOVE the book list at 360/390/430 (QA bug F,
      // buzzygrok, room 17135). The book list IS the page, and the head stack sitting
      // on it is a defect, not a layout choice. The list is short and static, so the
      // head has nothing to stay pinned over: it scrolls away with the page. Same call
      // as the recipes shelf (15239) — static at every width; the recipes shelf is
      // long, the book list is not, but neither needs the head pinned over it.
      "html.bz-on-video-book .bz-head{position:static}",
      // Getting started (issue #874) shows one thing at a time and has its own box to talk in, so the
      // rest of the site waits while it is on: Talk's header, the row of places, the helpers down the
      // side, the gear and the bar with a question from BeeZilla. The name row stays, and so does the live-mic pill when a microphone is on.
      // (#bzAgentsTab is the helpers' thin strip on a phone: it lay over the Back button. The room for either is agents.css's,
      // which comes later, hence the name three times.)
      "html.bz-on-getting-started :is(#bzHead,#bzNav,#bzAgents,#bzAgentsTab,#bzGear,#bzModeSign,#bzSettings,#bzAskBar){display:none!important}",
      "html.bz-on-getting-started.bz-on-getting-started.bz-on-getting-started{padding-left:0!important;scroll-padding-left:0!important}",
      // Memory, on a phone: the head is 441px of a 664px screen (the composer's wrapped
      // second row, See board, the search's status line, the twelve-link places row), and
      // the tree — the whole point of the page — started at y=657 with its first row at
      // 666, two pixels under the fold. The call (buzzygrok, 2026-11-29): drop the paper
      // clip and See board; keep the mic, the field, Send, the search and the places row.
      // (The paper clip has since left the Talk bar for the Idea Board's tools, #571, so
      // See board is the one left to drop.)
      // See board goes because tapping the field already opens the board (voice-stage.js
      // opens it on pointerdown), so the button is a second door on the one page where
      // the pixels are the point. Privacy STAYS: the settings gear has no Privacy section
      // (nav.js buildSettings: Account, Plan & usage, Honey Drops), so the button moves up
      // onto the bar's own line instead of riding the wrapped second row — same control,
      // same pop, no 37px row. The search's status line only collapses while it is empty,
      // so "nothing found" can still be read.
      "@media (max-width:640px){" +
        "html.bz-on-memory .bz-head .ob-see-board{display:none}" +
        "html.bz-on-memory .bz-head .talk-bar{flex-wrap:nowrap}" +
        "html.bz-on-memory .bz-head .talk-bar .talk-field{flex:1 1 auto;min-width:0}" +
        "html.bz-on-memory .bz-head .talk-bar .talk-extras{flex:0 0 auto;min-height:0;align-self:center;padding-right:0}" +
        "html.bz-on-memory .bz-head #bzSearchNote:empty{display:none}" +
      "}",
      // ── Sketch on a phone: the page is exactly the screen under the face row ─────
      // nav.js moves a page's `body` layout onto its #bzPage, and Sketch's `body` says
      // height:100vh — so #bzPage is a full 100vh block that starts BELOW the pinned
      // face row: the page's own 100% viewport ran off the bottom of the screen and its
      // canvas (flex:1) was measured against a box taller than what the person sees.
      // The rewrite lands as `body > #bzPage` (0,1,1), which outranks a page's own
      // `#bzPage` rule (0,1,0) — so the correction has to live here, after both.
      // The page is at least the visible strip (100svh minus the face row), so its own
      // 100% viewport is the one the person is looking at, and #work's 46svh floor on a
      // phone keeps the canvas from collapsing.
      //
      // It is min-height, not height, and deliberately NOT a second scroller. Measured
      // at 360x800 on this build: with height + overflow-y:auto, a flick on the 147px
      // strip of page that is on screen moved the page (scrollTop 0 → 360) and never the
      // document (scrollY stayed 0) — `overscroll-behavior:contain` then stopped it, and
      // the 515px site bar could only be moved by flicking the bar itself. A phone's
      // thumb lives at the bottom of the screen, so that is a trap, not a scroll. With
      // min-height the document is the only scroller, one flick puts the canvas where the
      // person is, and the final view is identical: work at y=261..629 under the 138px
      // face row, both variants.
      "@media (max-width:640px){html.bz-on-sketch #bzPage{height:auto;min-height:calc(100svh - var(--bz-chrome-h,0px))}}",
      // Tooltips you can read, beside the thing, never under the pointer (bzTips below).
      "#bzTip{position:fixed;left:0;top:0;z-index:2147483600;box-sizing:border-box;max-width:min(340px,calc(100vw - 24px));padding:9px 13px;border-radius:10px;border:1px solid #3a3a3a;background:#1b1b1b;color:#f4f4f4;font:500 15px/1.4 system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif;letter-spacing:normal;text-transform:none;text-align:left;white-space:normal;box-shadow:0 12px 32px rgba(0,0,0,.55);pointer-events:none}",
      "#bzTip[hidden]{display:none}",
      // ── Full screen for the workspace pages (CR-51) ────────────────────────────
      // fullscreen.js (on Orchestrate and Sketch) toggles `html.bz-focus`. Everything
      // the SITE draws around a canvas goes: this chrome header (brand, nav row,
      // company, account, Feedback), Talk's website header #bzHead, the settings dock,
      // the agents strip, the tooltip, the back-to-top button, the drop strip, and a
      // footer that is a footer — one with buttons or fields in it is a page toolbar
      // (Sketch's Create bar) and stays. The page's own controls are page content
      // (#bzPage), so none of them is hidden here.
      //
      // Why HERE and not nav.css: nav.js rewrites every stylesheet a page links so its
      // rules cannot reach #bzHead, and the rewrite puts `:not(:where(#bzHead, …))` on
      // the element a rule styles — so `html.bz-focus #bzHead` in a linked sheet
      // becomes a selector that can never match. Screenshot-proved on the first attempt
      // at this card: class on, chrome still there. This sheet is excluded from that
      // rewrite by id (#bz-chrome-css), so it is the one place these rules work.
      "html.bz-focus{--bz-chrome-h:0px !important}",
      // A DESKTOP can be one screen: the page gets the whole window instead of the band
      // under the chrome, and body is the frame. body > #bzPage outranks a page's own
      // `#bzPage` rule, so the correction has to be this specific.
      //
      // A PHONE cannot, and must not be locked. Both workspace pages stack their own
      // tools above the canvas at phone widths (Orchestrate's palette strip, inspector
      // and problems; Sketch's tool rows, canvas and Create bar), so the page is taller
      // than the screen by design and the document is the scroller. `height:100vh` +
      // `overflow:hidden` there did not just hide the overflow: the grid crushed the
      // palette to a 38–52px strip (one middle card, the first nodes above it) and
      // clipped Sketch's canvas at y≈713 with Create at y≈1153, 350px below an 800px
      // viewport and unreachable because nothing could scroll (buzzygrok, PR #683 hold,
      // 9 Dec 2026, three widths). So the lock is scoped to desktop, and at phone widths
      // the page is min-height 100svh with the document scrolling — exactly the layout
      // the pages already have outside full screen.
      // A phone also cannot pan sideways. `overflow:visible` on #bzPage is what lets
      // the page grow vertically, but it also un-clips the page's horizontal overflow:
      // Sketch's Create bar is wider than a 360px phone (its status span reached 426px
      // and the Create button 369px), so inside full screen that extra width became
      // DOCUMENT width and one swipe moved the whole page left (buzzygrok, PR #683
      // hold, 9 Dec 2026: scrollX 66 at 360, 36 at 390). Outside full screen #bzPage's
      // own `overflow:hidden` clipped it, so full screen must clip the same axis.
      //
      // `clip`, not `hidden`: CSS coerces the other axis of a `visible` + `hidden` pair
      // to `auto`, which turns the element into a scroll container — the exact trap
      // documented above. `visible` + `clip` is the one pair that keeps the vertical
      // overflow visible while clipping the horizontal one, so the document stays the
      // only scroller. `hidden` is kept first as a fallback for engines without clip;
      // on those, body's overflow-y computes to auto but body's height is auto, so the
      // document still scrolls. #bzPage gets clip only — a hidden fallback there would
      // make the page itself the scroller.
      "@media (min-width:901px){html.bz-focus body{height:100vh;min-height:100vh;overflow:hidden}" +
        "html.bz-focus body > #bzPage{height:100vh;min-height:0;max-height:100vh}}",
      "@media (max-width:900px){html.bz-focus{overflow-x:hidden;overflow-x:clip}" +
        "html.bz-focus body{height:auto;min-height:100svh;overflow:visible;overflow-x:hidden;overflow-x:clip}" +
        "html.bz-focus body > #bzPage{height:auto;min-height:100svh;max-height:none;overflow:visible;overflow-x:clip}}",
      "html.bz-focus #bzChromeHead,html.bz-focus header.bz-chrome-head,html.bz-focus #bzHead," +
        "html.bz-focus #bzDock,html.bz-focus #bzFeedback,html.bz-focus #bzTip,html.bz-focus #bzHeadSoon," +
        "html.bz-focus #bzAgents,html.bz-focus #bzAgentsTab,html.bz-focus #bzAgentsModal,html.bz-focus #bzAgentPanel,html.bz-focus #bzHive," +
        "html.bz-focus .bz-dropstrip,html.bz-focus .bz-totop{display:none !important}",
      "html.bz-focus #bzPage > footer:not(:has(button,input,select,textarea))," +
        "html.bz-focus body > footer{display:none !important}",
    ].join("");
    document.head.appendChild(s);
  }

  function ensureNav() {
    var nav = document.getElementById("bzNav");
    if (!nav) {
      var header = document.querySelector("header") || document.createElement("header");
      if (!header.parentNode) document.body.insertBefore(header, document.body.firstChild);
      header.style.cssText += ";padding:.6rem 1rem;border-bottom:1px solid #242424;background:#0d0d0d;position:sticky;top:0;z-index:800";
      var row = document.createElement("div");
      row.className = "bz-chrome-scroll";
      row.style.cssText = "display:flex;align-items:center;gap:.9rem";
      nav = document.createElement("nav");
      nav.id = "bzNav";
      nav.style.cssText = "display:flex;gap:.9rem;flex-wrap:nowrap;align-items:center;margin:0;padding:0";
      row.appendChild(nav);
      header.appendChild(row);
    }
    nav.style.flexWrap = "nowrap";
    // Page CSS owns `#bzNav { padding: 0 0 1rem }` on sketch/capabilities (id selector,
    // so the shared stylesheet cannot outrank it): the link row measured 26px on Talk,
    // 34 on Sketch and 42 on Capabilities inside a 48px bar. The bar is chrome; the row
    // inside it is chrome. Pin both.
    nav.style.padding = "0";
    nav.style.margin = "0";
    // The bar is one bar; the TYPE inside it has to be one type. Sketch, Studio and
    // Capabilities style body (14px/1.5, 15px/1.55) and the row inherited it, so the
    // links measured 21.3px tall on six pages and 26.1px on those three: the row sat
    // 2.5px lower, and the company select rendered in a second typeface. Same rule as
    // `.bz-brandrow` — the chrome names its own font, size and leading. Inline, because
    // the page's `#bzNav`/`#bzNav a` id rules outrank any stylesheet we ship.
    var CHROME_FONT = "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif";
    nav.style.fontFamily = CHROME_FONT;
    nav.style.fontSize = "16px";
    nav.style.lineHeight = "1.55";
    // ONE row: the links sit in the brand row (boot()). Older builds wrapped them
    // in a `.bz-navbar` strip of their own; unwrap on sight so a soft navigation
    // cannot resurrect the second row.
    if (nav.closest(".bz-navbar")) {
      var old = nav.closest(".bz-navbar");
      if (old.parentNode) old.parentNode.insertBefore(nav, old);
    }

    // REBUILD, don't append. Pages still hand-write their own <nav>, and they had
    // drifted into different orders (Library and Wallet shipped Talk, Library,
    // Capabilities… while Talk shipped Talk, Sketch, Studio…). Appending only what
    // was missing preserved whatever order the page happened to ship. One list
    // means one order, identical on every page and on every future page.
    var wanted = {};
    LINKS.forEach(function (l) { wanted[l.id] = true; });
    Array.prototype.forEach.call(nav.querySelectorAll("a[data-nav]"), function (a) {
      if (!wanted[a.getAttribute("data-nav")]) a.parentNode.removeChild(a);
    });
    var ordered = [];
    LINKS.forEach(function (l) {
      var a = nav.querySelector('a[data-nav="' + l.id + '"]');
      if (!a) {
        a = document.createElement("a");
        a.textContent = l.label;
        a.setAttribute("data-nav", l.id);
      }
      a.href = l.href;
      // Pages still hand-write `<a data-nav="library" target="_blank">`: the anchor
      // is reused here, so a link that should no longer open a tab kept its target
      // and the shell's click handler skipped it (it bails on any non-_self target).
      // That is how a lap of the site ended in three tabs and a dead mic (BZ-14).
      // The LIST decides, not the markup it inherited.
      if (l.blank) { a.target = "_blank"; a.rel = "noopener"; }
      else { a.removeAttribute("target"); a.removeAttribute("rel"); }
      ordered.push(a);
    });
    // Main places in the row; the rest in one "More" menu (idempotent: this runs
    // again after every soft navigation, so reuse the menu if it exists).
    var more = nav.querySelector(".bz-more");
    if (!more) {
      more = document.createElement("div");
      more.className = "bz-more";
      more.innerHTML =
        '<button type="button" class="bz-more-btn" aria-haspopup="true" aria-expanded="false">More <span aria-hidden="true">&#9662;</span></button>' +
        '<div class="bz-more-menu" hidden></div>';
      var moreBtn = more.querySelector(".bz-more-btn");
      var moreMenu = more.querySelector(".bz-more-menu");
      var setOpen = function (open) {
        moreMenu.hidden = !open;
        moreBtn.setAttribute("aria-expanded", open ? "true" : "false");
        if (!open) return;
        // The link row scrolls sideways, which clips anything absolutely placed in
        // it: pin the menu to the viewport under the button instead.
        var r = moreBtn.getBoundingClientRect();
        var w = moreMenu.offsetWidth || 180;
        var h = moreMenu.offsetHeight || 240;
        var top = r.bottom + 6;
        // A menu opened near the bottom of a phone must open upwards, or its last
        // entries land off-screen (CR-13: every menu stays fully on-screen).
        if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
        moreMenu.style.top = Math.round(top) + "px";
        moreMenu.style.left = Math.round(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))) + "px";
      };
      window.addEventListener("resize", function () { setOpen(false); });
      window.addEventListener("scroll", function () { if (!moreMenu.hidden) setOpen(false); }, { passive: true });
      moreBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        setOpen(moreMenu.hidden);
        if (!moreMenu.hidden) { var first = moreMenu.querySelector("a"); if (first) first.focus(); }
      });
      moreMenu.addEventListener("click", function () { setOpen(false); });
      more.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && !moreMenu.hidden) { setOpen(false); moreBtn.focus(); }
      });
      document.addEventListener("click", function (e) {
        if (!more.contains(e.target)) setOpen(false);
      });
    }
    var menu = more.querySelector(".bz-more-menu");
    ordered.forEach(function (a, i) {
      if (LINKS[i].more) menu.appendChild(a);
      else nav.appendChild(a);
    });
    nav.appendChild(more);
    // Anchors too: `#bzNav a` is a page-owned id rule on sketch/studio/capabilities,
    // so an inherited value cannot reach them. 0.86rem is the shared nav.css size;
    // writing it inline keeps the label box identical wherever the row is rendered.
    Array.prototype.forEach.call(nav.querySelectorAll("a[data-nav]"), function (a) {
      a.style.fontFamily = CHROME_FONT;
      a.style.fontSize = "0.86rem";
      a.style.lineHeight = "1.55";
    });

    // Active state from the path — the single implementation.
    var active = section();
    Array.prototype.forEach.call(nav.querySelectorAll("a[data-nav]"), function (a) {
      var on = a.getAttribute("data-nav") === active;
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    // A page that lives under More lights up More.
    var moreButton = nav.querySelector(".bz-more-btn");
    if (moreButton) {
      moreButton.classList.toggle("active", LINKS.some(function (l) { return l.more && l.id === active; }));
      moreButton.style.fontFamily = CHROME_FONT;
      moreButton.style.fontSize = "0.86rem";
    }
    return nav;
  }

  /**
   * Companies: one select, driven by the shared BZCompanies store.
   *
   * It sits at the bottom left, at the foot of the agents strip (owner, 2026-12-23: "What happened to
   * that whole thing where I said you're going to get the company in the bottom left?"): a hexagon with
   * the company's letters, its name under it, and the real drop-down laid see-through over both, so the
   * keyboard and a phone's own picker work as they always did. agents.js says when the strip is there
   * (bz:strip); a page without one keeps the company in the header.
   */
  var ICON_COMPANY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 21V5l9-2v18M13 9h7v12M2 21h20M8 8v.01M8 12v.01M8 16v.01M16.5 13v.01M16.5 17v.01"/></svg>';
  function companyLetters(name) {
    var words = String(name || "").trim().split(/\s+/).filter(Boolean);
    return words.slice(0, 2).map(function (w) { return Array.from(w)[0]; }).join("").toUpperCase();
  }
  function companyControl(nav) {
    if (document.querySelector("#bzagCompany .bz-co-wrap")) return;   // the strip stayed through a hop: so did it
    var wrap = document.createElement("span");
    wrap.className = "bz-co-wrap";
    var mark = document.createElement("span");
    mark.className = "bz-co-mark bzag-hex";
    mark.setAttribute("aria-hidden", "true");
    var words = document.createElement("span");
    words.className = "bz-co-words";
    var label = document.createElement("span");
    label.className = "bz-co-label";
    label.textContent = "Company";
    var nameEl = document.createElement("span");
    nameEl.className = "bz-co-name";
    nameEl.setAttribute("aria-hidden", "true");   // the drop-down reads the name out itself
    words.appendChild(label);
    words.appendChild(nameEl);
    var sel = document.createElement("select");
    sel.className = "bz-co-select";
    sel.title = "Which company you are working for";
    sel.setAttribute("aria-label", "Active company");
    sel.innerHTML = '<option value="">Loading…</option>';
    sel.disabled = true;
    wrap.appendChild(mark);
    wrap.appendChild(words);
    wrap.appendChild(sel);

    var gaveUp = false;
    function place() {
      var slot = document.getElementById("bzagCompany");
      var A = window.BeeZillaAgents;
      if (slot) { if (wrap.parentNode !== slot) slot.appendChild(wrap); }
      else if (gaveUp || (A && A.strip && A.strip() === "none")) { if (wrap.parentNode !== nav) nav.insertBefore(wrap, nav.firstChild); }
      paintMarks();
    }
    window.addEventListener("bz:strip", place);
    // The strip never came (its script did not load): the company must not go missing with it.
    setTimeout(function () { gaveUp = true; place(); }, 6000);

    // The hexagon at the bottom left, and the small one at the foot of a phone's strip handle.
    function paintMarks() {
      var api = window.BZCompanies;
      var known = !!api && api.ready();
      var name = (known && api.active() && api.active().name) || "";
      nameEl.textContent = name || (known ? "No company" : "Company");
      sel.title = name ? "You are working for " + name + ". Press to change it or add another." : "Which company you are working for";
      Array.prototype.forEach.call(document.querySelectorAll("#bzAgentsTab .bz-co-mark"), function (m) { letter(m, name); });
      letter(mark, name);
    }
    function letter(m, name) {
      var text = companyLetters(name);
      if (m.getAttribute("data-letters") === text) return;
      m.setAttribute("data-letters", text);
      if (text) m.textContent = text; else m.innerHTML = ICON_COMPANY;
    }
    place();

    function fill() {
      var api = window.BZCompanies;
      if (!api || !api.ready()) return;
      var list = api.list() || [];
      var activeId = api.activeId();
      sel.innerHTML = "";
      if (!list.length) {
        var o = document.createElement("option");
        o.value = "";
        o.textContent = "No company yet";
        sel.appendChild(o);
      }
      list.forEach(function (c) {
        var o = document.createElement("option");
        o.value = c.id;
        o.textContent = c.name || "Untitled company";
        if (c.id === activeId) o.selected = true;
        sel.appendChild(o);
      });
      var add = document.createElement("option");
      add.value = "__add";
      add.textContent = "＋ Add a company…";
      sel.appendChild(add);
      sel.disabled = false;
      paintMarks();
      if (window.BZCompanies.onChange && !sel._wired) {
        sel._wired = true;
        window.BZCompanies.onChange(function () { fill(); });
      }
    }

    sel.addEventListener("change", function () {
      var id = sel.value;
      if (id === "__add") {
        var co = window.BZCompanies;
        sel.value = (co && co.activeId()) || "";   // still the company you were in, until there is a new one
        if (co && co.openAdd) co.openAdd(sel);
        return;
      }
      var api = window.BZCompanies;
      if (api && typeof api.select === "function") api.select(id);
      else {
        try { localStorage.setItem("bz_active_company", id); } catch (e) { /* nothing to do */ }
        location.reload();
      }
    });

    // companies.js loads async; poll briefly rather than assume it is ready.
    var tries = 0;
    var t = setInterval(function () {
      tries++;
      fill();
      if ((window.BZCompanies && window.BZCompanies.ready()) || tries > 40) clearInterval(t);
    }, 150);
    fill();
  }

  /**
   * Last known identity, so the header never lies for a round trip.
   *
   * The page ships `Sign in` in its markup and the chrome only painted after
   * /api/auth/get-session answered, so a signed-in reader watched "Sign in"
   * flash on every page (loudest on Sketch, whose header is otherwise empty).
   * `undefined` = never cached, `null` = known signed out, object = identity.
   * The response always wins; this only covers the gap before it lands.
   */
  function readIdentityCache() {
    try {
      var raw = window.localStorage.getItem("bz_identity");
      if (raw === null) return undefined;
      if (raw === "null") return null;
      var v = JSON.parse(raw);
      return v && (v.name || v.email) ? v : null;
    } catch (e) {
      return undefined;
    }
  }
  function writeIdentityCache(u) {
    try {
      window.localStorage.setItem(
        "bz_identity",
        u ? JSON.stringify({ name: u.name || "", email: u.email || "" }) : "null",
      );
    } catch (e) { /* private mode: fall back to the round trip */ }
  }

  /** Log out. The header's account menu and the settings panel both end here. */
  function signOut(e) {
    if (e) e.preventDefault();
    // The app has no session of its own to end: the account it is connected to is what it lets go.
    var app = window.beezilla && window.beezilla.account;
    (app ? Promise.resolve(app.signout()).then(function (r) {
      if (!r || !r.ok) throw new Error("Sign out failed");
    }) : fetch("/api/auth/sign-out", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" }, body: "{}",
    }).then(function (response) {
      // 401: the session had already ended, which is what signing out asks for.
      if (!response.ok && response.status !== 401) throw new Error("Sign out failed");
    })).then(function () {
      writeIdentityCache(null);
      try {
        window.localStorage.removeItem("bz_plan");
        window.localStorage.removeItem("bz_honey");
        // The mode (privacy.js) is kept with its account's id. Without one, nobody could tell later
        // whose it was, so it isn't left for the next person who signs in here.
        if (window.localStorage.getItem("bz.privacy.owed") === "1") window.localStorage.removeItem("bz.privacy.owed");
        if (!window.localStorage.getItem("bz.privacy.for")) window.localStorage.removeItem("bz.privacy");
      } catch (err) { /* private mode: nothing was stored */ }
      window.location.href = "/buzzy/";
    }).catch(function () {
      window.alert("Could not log out. Please try again.");
    });
  }

  /** Who is signed in? One place, right beside the logo. */
  function accountControl(chrome) {
    // The identity is ALWAYS a visible name link owned by the chrome. Talk and Library
    // build their own `.account-menu` (name, email, Log out) and hide it behind a click;
    // adopting that menu and deleting our link left the row with no identity at all
    // (BZ-15: name on landing/login/wallet/sketch, blank on talk/library). The page's
    // menu becomes the DROPDOWN of the chrome's link, never a replacement for it.
    var a = document.getElementById("accountLink");
    if (!a) {
      a = document.createElement("a");
      a.id = "accountLink";
    }
    a.className = "bz-account account-link";
    a.href = "/buzzy/landing";
    // No "…" placeholder: an empty label with a reserved width cannot be mistaken
    // for a name, and it does not flash "Sign in" at a signed-in user.
    a.style.minWidth = "5.5rem";
    chrome.appendChild(a); // moves it out of the nav when the page shipped one there
    chrome.style.position = "relative";

    function paint(name, email) {
      user = name ? { name: name, email: email || "" } : null;
      a.textContent = name || "Sign in";
      a.href = name ? "/buzzy/profile" : "/buzzy/landing";
      a.title = email || name || "Sign in";
      if (user) ensureMenu();
    }
    var user = null;

    var cached = readIdentityCache();
    if (cached !== undefined) paint(cached ? cached.name : null, cached ? cached.email : null);

    function fillMenu(m) {
      if (!user) return;
      m.innerHTML = "";
      var n = document.createElement("div"); n.className = "am-name"; n.textContent = user.name;
      m.appendChild(n);
      if (user.email) {
        var em = document.createElement("div"); em.className = "am-email";
        em.textContent = inApp && !appConnected(user.email) ? "Not connected to a BeeZilla account" : user.email;
        m.appendChild(em);
      }
      // Plan + remaining quota lives HERE, not under the composer (owner, Nov 2026).
      var planText = planLineText(planInfo);
      if (planText) {
        var pl = document.createElement("div"); pl.className = "am-plan"; pl.textContent = planText;
        m.appendChild(pl);
      }
      // CR-48: the Planner, one click from the header on every page. The link row
      // (and its "More") is hidden wherever this chrome has the website's header,
      // so this menu is the door the person can actually see (room 14074).
      var planner = document.createElement("a");
      planner.className = "am-link";
      planner.href = "/buzzy/planner";
      planner.textContent = "Planner — what BeeZilla repeats";
      m.appendChild(planner);
      // The same two doors as the gear's list (issue #874).
      [["/buzzy/privacy", "Privacy and approvals"], ["/buzzy/getting-started", "Getting started"]].forEach(function (p) {
        var l = document.createElement("a");
        l.className = "am-link";
        l.href = p[0];
        l.textContent = p[1];
        m.appendChild(l);
      });
      if (!window.beezilla) {
        var team = document.createElement("button");
        team.type = "button"; team.className = "am-link";
        team.style.cssText = "white-space:normal;text-align:left;max-width:260px;background:none;border:0;padding:0;cursor:pointer";
        team.textContent = "Team account…";
        team.addEventListener("click", function () {
          function openTeam() {
            window.BeeZillaShare.open({ title: "Team account", mode: "team", returnFocus: a });
          }
          if (window.BeeZillaShare) { openTeam(); return; }
          // Talk includes Share already; other pages load the same component on
          // demand so changing accounts never needs a detour through a document.
          team.disabled = true;
          var script = document.createElement("script"); script.src = "/buzzy/share.js";
          script.onload = function () { team.disabled = false; openTeam(); };
          script.onerror = function () { team.disabled = false; script.remove(); team.textContent = "Couldn't open Team account — try again"; };
          document.head.appendChild(script);
        });
        m.appendChild(team);
        function showTeamAccount() {
          fetch("/api/buzzy/team/account", { credentials: "same-origin" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
            if (!d || !Array.isArray(d.accounts)) return;
            var chosen = d.accounts.find(function (item) { return item.accountId === d.selectedAccount; });
            team.textContent = "Team account: " + (chosen ? chosen.role === "owner" ? "My account" : chosen.email || chosen.name : "Unavailable — choose another");
          }).catch(function () { team.textContent = "Team account — couldn't load"; });
        }
        showTeamAccount();
      }
      if (inApp) {
        // A window of its own (desktop/main.mjs), so whatever is on this page stays.
        var own = document.createElement("a");
        own.className = "am-link"; own.href = "/buzzy/settings.html"; own.target = "_blank"; own.rel = "noopener";
        own.textContent = "App settings \u2014 keys, microphone, updates";
        m.appendChild(own);
      }
      var out = document.createElement("button");
      out.type = "button"; out.className = "am-signout";
      if (inApp && !appConnected(user.email)) {
        out.textContent = "Connect your BeeZilla account";
        out.addEventListener("click", appSignIn);
      } else {
        out.textContent = "Log out";
        out.addEventListener("click", signOut);
      }
      m.appendChild(out);
    }

    // One menu, owned by the chrome. Pages that build their own get adopted; pages
    // that never build one still get a Log out instead of a name that leads nowhere.
    function ensureMenu() {
      if (!user) return;
      var m = chrome.querySelector(".account-menu");
      if (m) { fillMenu(m); return; }
      m = document.createElement("div");
      m.className = "account-menu bz-account-menu";
      m.setAttribute("data-bz-adopted", "1");
      m.style.display = "none";
      m.style.top = "100%";
      m.style.right = "0";
      chrome.appendChild(m);
      fillMenu(m);
    }
    if (!a.textContent) a.textContent = "";
    fetch("/api/auth/get-session", { credentials: "same-origin" })
      // A non-2xx or a non-JSON body is an outage, not a logout: 200 with
      // `{user: null}` is the only shape that proves nobody is signed in. Treating
      // every failed round trip as signed-out repainted "Sign in" over a real name,
      // which is the same lie this cache exists to prevent.
      .then(function (r) { return r.ok ? r.json() : undefined; })
      .then(function (res) {
        if (res === undefined) return; // inconclusive: keep whatever we painted
        var u = res && res.user;
        if (u && (u.name || u.email)) {
          writeIdentityCache({ name: u.name || u.email, email: u.email || "" });
          paint(u.name || u.email, u.email);
        } else {
          writeIdentityCache(null);
          paint(null, null);
        }
      })
      // A failed round trip proves nothing about who is signed in, so it must not
      // overwrite the cached identity or repaint "Sign in" over a real name.
      .catch(function () { /* keep whatever we painted */ });

    // Adopt a page-built menu as the dropdown. clone the link once so a page's own
    // click handler (Talk binds a toggle to `.account-link`) cannot double-toggle ours.
    function adopt(menu) {
      if (!menu) return;
      if (menu.getAttribute("data-bz-adopted") === "1") return;
      menu.setAttribute("data-bz-adopted", "1");
      menu.classList.add("bz-account-menu");
      menu.style.display = "none";
      menu.style.top = "100%";
      menu.style.right = "0";
      chrome.appendChild(menu);
      var fresh = a.cloneNode(true);
      if (a.parentNode) a.parentNode.replaceChild(fresh, a);
      else chrome.appendChild(fresh);
      a = fresh;
    }
    adopt(document.querySelector("header .account-menu"));
    window.addEventListener("bz:team-account-changed", function () { ensureMenu(); });

    // One click handler for chrome + menu, installed once per chrome.
    if (!chrome.getAttribute("data-bz-acct")) {
      chrome.setAttribute("data-bz-acct", "1");
      chrome.addEventListener("click", function (e) {
        var menu = chrome.querySelector(".account-menu");
        if (!menu) return;
        if (a === e.target || a.contains(e.target)) {
          e.preventDefault();
          var opening = menu.style.display === "none";
          menu.style.display = opening ? "block" : "none";
        }
      });
      document.addEventListener("click", function (e) {
        var menu = chrome.querySelector(".account-menu");
        if (!menu) return;
        if (a.contains(e.target) || menu.contains(e.target)) return;
        menu.style.display = "none";
      });
    }

    // The page may build its menu after us (Talk does, on every re-execution of its
    // script during a soft navigation). Watch briefly, adopt it, and drop strays.
    var tries = 0;
    var watch = setInterval(function () {
      tries++;
      Array.prototype.forEach.call(document.querySelectorAll("header .account-menu"), function (m) {
        if (m.getAttribute("data-bz-adopted") === "1") return;
        var twin = chrome.querySelector(".account-menu");
        if (twin) { m.remove(); return; }
        adopt(m);
      });
      if (tries > 24) clearInterval(watch);
    }, 250);
  }

  /**
   * Feedback — the yellow pill (CR-6). One panel, `#bzFeedback`, anchored the
   * same way as the chat panel: full-width sheet at 390px, top-right at 1280px.
   *
   * The reference number is the anonymous user's only handle, so it is shown on
   * the confirmation and nowhere else. Nothing is sent until Send is pressed;
   * the mic only fills the textarea.
   */
  function feedbackControl(nav) {
    var btn = document.createElement("button");
    btn.className = "bz-ask";
    btn.type = "button";
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "bzFeedback");
    btn.innerHTML = "Feedback";
    nav.appendChild(btn);

    var panel = document.createElement("div");
    panel.id = "bzFeedback";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Send feedback");
    var head = document.createElement("div");
    head.className = "bz-panel-head";
    var title = document.createElement("span");
    title.textContent = "Send feedback";
    var close = document.createElement("button");
    close.className = "bz-panel-close";
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = "&times;";
    var min = document.createElement("button");
    min.className = "bz-panel-close bz-panel-min";
    min.type = "button";
    var tools = document.createElement("span");
    tools.className = "bz-panel-tools";
    tools.appendChild(min);
    tools.appendChild(close);
    head.appendChild(title);
    head.appendChild(tools);
    var body = document.createElement("div");
    body.className = "bz-panel-body bz-fb-body";
    panel.appendChild(head);
    panel.appendChild(body);
    document.body.appendChild(panel);

    var mounted = false;
    var sending = false;
    var recorder = null;

    function signedIn() {
      try {
        return Boolean(window.BZIdentity && window.BZIdentity.email);
      } catch (e) {
        return false;
      }
    }

    function mount() {
      if (mounted) return;
      mounted = true;
      body.innerHTML = [
        '<label class="bz-fb-label" for="bzFbText">What happened, or what would help?</label>',
        '<textarea id="bzFbText" class="bz-fb-text" maxlength="5000" rows="4" placeholder="The more concrete the better — what you did, what you expected, what happened."></textarea>',
        '<div class="bz-fb-row">',
        '  <button type="button" id="bzFbMic" class="bz-fb-mic" aria-pressed="false">Speak</button>',
        '  <span class="bz-fb-level" id="bzFbLevel" aria-hidden="true" hidden><i></i></span>',
        '  <span class="bz-fb-hint" id="bzFbHint" aria-live="polite">Up to 60 seconds.</span>',
        '</div>',
        '<label class="bz-fb-check"><input type="checkbox" id="bzFbDiag" /> Include a diagnostic file</label>',
        '<div class="bz-fb-row">',
        '  <input type="file" id="bzFbShot" accept="image/png,image/jpeg,image/webp" />',
        '  <label data-bz-shaped-button for="bzFbShot">Attach a screenshot (optional)</label>',
        '  <span class="bz-fb-hint" id="bzFbShotHint">The picture you were looking at.</span>',
        '</div>',
        '<div class="bz-fb-row" id="bzFbShotRow" hidden>',
        '  <img id="bzFbShotImg" class="bz-fb-shot" alt="" />',
        '  <button type="button" id="bzFbShotDrop">Remove</button>',
        '</div>',
        '<button type="button" id="bzFbSee" aria-expanded="false">See what\u2019s included</button>',
        '<pre id="bzFbDiagBox" class="bz-fb-diag" hidden></pre>',
        '<p class="bz-fb-never" id="bzFbStamped" hidden>The server stamps this record with its build sha, shown in the report as \u201cstamped by the server\u201d. Nothing else is added to the preview above.</p>',
        '<p class="bz-fb-never">Never included: cookies, session or auth tokens, passwords, API keys, request or response bodies, chat text or history, audio, localStorage, other tabs, or your IP address.</p>',
        '<div class="bz-fb-actions"><button type="button" id="bzFbSend" class="bz-fb-send">Send feedback</button></div>',
        '<p class="bz-fb-status" id="bzFbStatus" role="status"></p>'
      ].join("");
    }

    var text, diagBox, diagSee, mic, level, hint, send, status;
    var shot = null;
    // Looked up again whenever the form was rebuilt. "Send another" re-renders the
    // body, and refs held from the first form pointed at detached nodes: Speak then
    // typed into a box nobody could see, and Send sent the previous report's words.
    function refs() {
      if (text && body.contains(text)) return;
      text = body.querySelector("#bzFbText");
      diagBox = body.querySelector("#bzFbDiagBox");
      diagSee = body.querySelector("#bzFbSee");
      mic = body.querySelector("#bzFbMic");
      level = body.querySelector("#bzFbLevel");
      hint = body.querySelector("#bzFbHint");
      send = body.querySelector("#bzFbSend");
      status = body.querySelector("#bzFbStatus");
    }

    // ── WAV recording: the feedback transcriber measures the header, so the
    // page must record WAV rather than let MediaRecorder pick webm. ─────────
    function encodeWav(samples, rate) {
      var buf = new ArrayBuffer(44 + samples.length * 2);
      var view = new DataView(buf);
      var writeStr = function (off, s) {
        for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
      };
      writeStr(0, "RIFF");
      view.setUint32(4, 36 + samples.length * 2, true);
      writeStr(8, "WAVE");
      writeStr(12, "fmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, rate, true);
      view.setUint32(28, rate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, "data");
      view.setUint32(40, samples.length * 2, true);
      var off = 44;
      for (var i = 0; i < samples.length; i++, off += 2) {
        var s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      }
      return new Blob([buf], { type: "audio/wav" });
    }

    function downsample(input, from, to) {
      if (from === to) return input;
      var ratio = from / to;
      var out = new Float32Array(Math.round(input.length / ratio));
      var pos = 0;
      for (var i = 0; i < out.length; i++) {
        var start = Math.round(i * ratio);
        var end = Math.min(Math.round((i + 1) * ratio), input.length);
        var sum = 0, n = 0;
        for (var j = start; j < end; j++) { sum += input[j]; n++; }
        out[i] = n ? sum / n : 0;
      }
      return out;
    }

    // How loud is loud. One block is 4096 samples (about 85 ms).
    //   MIC_SILENT  the server's SILENCE_LEVEL (feedback.ts): below it nothing was heard;
    //   MIC_VOICE   the least a spoken syllable reaches with the browser's auto-gain on;
    //               a block counts as voice only above that, above 10 dB over the room's
    //               own level (so a steady fan or hum never does) and above a tenth of
    //               the loudest block so far;
    //   QUIET_STOP  this long without a syllable after they have spoken ends the clip,
    //               the way Talk stops when you do (waiting for a Stop press nobody
    //               knew about looked like Speak doing nothing), long enough for a pause
    //               to think;
    //   NOT_HEARD   this long with no voice at all: say so while it keeps listening.
    var MIC_SILENT = 0.003;
    var MIC_VOICE = 0.012;
    var QUIET_STOP_MS = 3500;
    var NOT_HEARD_MS = 5000;
    var MAX_MS = 60000;
    var TRANSCRIBE_MS = 30000;
    var micStarting = false;
    var transcribing = false;
    // Every stop (X, Escape, folding, the clip ending) moves this on, so a microphone the
    // browser grants after the person has already closed or folded the panel never starts,
    // even if they reopened it while the browser was still asking.
    var micGen = 0;

    function showLevel(rms) {
      if (!level) return;
      // -60 dBFS reads empty, -10 dBFS full: a voice fills about half of it.
      var db = rms > 0 ? 20 * Math.log(rms) / Math.LN10 : -100;
      var pct = Math.max(0, Math.min(1, (db + 60) / 50));
      var bar = level.firstChild;
      if (bar) bar.style.width = Math.round(pct * 100) + "%";
    }

    function micIdle(words) {
      refs();
      if (!mic) return;
      mic.disabled = false;
      mic.setAttribute("aria-pressed", "false");
      mic.textContent = "Speak";
      if (level) level.hidden = true;
      showLevel(0);
      if (words !== undefined) hint.textContent = words;
    }

    // discard: the panel was closed with X or Escape — the microphone goes off and
    // what was said is dropped, never sent.
    function stopRecording(discard) {
      micGen++;
      if (!recorder) return;
      var r = recorder;
      recorder = null;
      try { r.proc.onaudioprocess = null; } catch (e) { /* nothing to do */ }
      try { r.proc.disconnect(); } catch (e) { /* nothing to do */ }
      try { r.src.disconnect(); } catch (e) { /* nothing to do */ }
      if (r.stream) { r.stream.getTracks().forEach(function (t) { t.stop(); }); }
      if (r.ctx && r.ctx.state !== "closed") { try { r.ctx.close(); } catch (e) { /* nothing to do */ } }
      if (discard) { micIdle("Up to 60 seconds."); return; }
      var chunks = r.chunks;
      var rate = r.rate;
      var total = 0;
      chunks.forEach(function (c) { total += c.length; });
      if (total < rate * 0.4) { micIdle("Too short to hear \u2014 try again."); return; }
      // A silent clip is never sent: the speech model invents a sentence for one.
      if (r.loudest < MIC_SILENT) {
        micIdle("I couldn\u2019t hear anything. Check your microphone, or type it.");
        return;
      }
      micIdle("Turning your words into text\u2026");
      mic.disabled = true;
      transcribing = true;
      var merged = new Float32Array(total);
      var at = 0;
      chunks.forEach(function (c) { merged.set(c, at); at += c.length; });
      var wav = encodeWav(downsample(merged, rate, 16000), 16000);
      var asked = { method: "POST", headers: { "content-type": "audio/wav" }, body: wav };
      // A request that never answers must not leave Speak and Send waiting for ever.
      try { if (window.AbortSignal && AbortSignal.timeout) asked.signal = AbortSignal.timeout(TRANSCRIBE_MS); } catch (e) { /* no time limit in this browser */ }
      fetch("/api/buzzy/feedback/transcribe", asked).then(function (res) {
        return res.json().catch(function () { return null; }).then(function (j) { return { res: res, j: j }; });
      }).then(function (out) {
        transcribing = false;
        refs();
        var said = out.res.ok && out.j && typeof out.j.text === "string" ? out.j.text.trim() : "";
        if (said && text) {
          // Into the box on screen now (refs above), after anything already typed.
          text.value = (text.value ? text.value.replace(/\s*$/, " ") : "") + said;
          micIdle("Got it \u2014 edit it if you like.");
        } else if (out.res.ok && out.j && out.j.ok) {
          micIdle("I couldn\u2019t make out any words. Try again closer to the microphone, or type it.");
        } else {
          micIdle((out.j && out.j.error) || "Couldn\u2019t turn that into text \u2014 type it instead.");
        }
      }).catch(function (err) {
        transcribing = false;
        var slow = err && (err.name === "TimeoutError" || err.name === "AbortError");
        micIdle(slow
          ? "That took too long \u2014 try again, or type it."
          : "Couldn\u2019t reach BeeZilla \u2014 check your connection, or type it.");
      });
    }

    function startRecording() {
      if (recorder || micStarting) return;
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !AC) {
        hint.textContent = "This browser can\u2019t record \u2014 type your feedback.";
        return;
      }
      // Made here, inside the click. Safari keeps an AudioContext made later (after the
      // permission answer) suspended, and a suspended one records nothing at all.
      var ctx;
      try { ctx = new AC(); } catch (e) {
        hint.textContent = "This browser can\u2019t record \u2014 type your feedback.";
        return;
      }
      if (ctx.state === "suspended" && ctx.resume) { try { ctx.resume(); } catch (e) { /* tried again below */ } }
      micStarting = true;
      var gen = ++micGen;
      mic.disabled = true;
      hint.textContent = "Starting the microphone\u2026";
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        micStarting = false;
        refs();
        // Closed (X or Escape) or folded away while the browser asked — even if reopened
        // since: nothing starts.
        if (gen !== micGen || !panel.classList.contains("open") || panel.classList.contains("min")) {
          stream.getTracks().forEach(function (t) { t.stop(); });
          try { ctx.close(); } catch (e) { /* nothing to do */ }
          micIdle("Up to 60 seconds.");
          return;
        }
        if (ctx.state === "suspended" && ctx.resume) { try { ctx.resume(); } catch (e) { /* nothing to do */ } }
        var src = ctx.createMediaStreamSource(stream);
        var proc = ctx.createScriptProcessor(4096, 1, 1);
        var r = {
          ctx: ctx, stream: stream, src: src, proc: proc, chunks: [], rate: ctx.sampleRate,
          started: Date.now(), loudest: 0, floor: 0, lastVoice: 0, warned: false,
        };
        proc.onaudioprocess = function (ev) {
          if (recorder !== r) return;
          var data = ev.inputBuffer.getChannelData(0);
          r.chunks.push(new Float32Array(data));
          var sum = 0;
          for (var i = 0; i < data.length; i++) sum += data[i] * data[i];
          var rms = Math.sqrt(sum / (data.length || 1));
          if (rms > r.loudest) r.loudest = rms;
          showLevel(rms);
          var now = Date.now();
          // The room's own level: the quietest block lately, allowed to creep up slowly
          // (about 12% a second) so it follows a fan switched on, not a voice.
          // Seeded no higher than a quiet voice, so an opening pop or a first word never
          // sets the room's level at speech height.
          r.floor = r.floor ? Math.min(rms, r.floor * 1.01) : Math.min(rms, MIC_VOICE);
          if (rms >= Math.max(MIC_VOICE, r.floor * 3.2, r.loudest * 0.1)) r.lastVoice = now;
          if (!r.lastVoice && !r.warned && now - r.started > NOT_HEARD_MS) {
            r.warned = true;
            hint.textContent = "I can\u2019t hear you yet. Is the right microphone on?";
          }
          if ((r.lastVoice && now - r.lastVoice > QUIET_STOP_MS) || now - r.started > MAX_MS) stopRecording();
        };
        src.connect(proc);
        // The output buffer is never written, so this is a silent sink (Chrome only
        // runs a ScriptProcessor that is connected); it does not play the mic back.
        proc.connect(ctx.destination);
        recorder = r;
        mic.disabled = false;
        mic.setAttribute("aria-pressed", "true");
        mic.innerHTML = "&#9632; Stop";
        if (level) level.hidden = false;
        hint.textContent = "Listening\u2026 it stops when you do.";
      }).catch(function (err) {
        micStarting = false;
        try { ctx.close(); } catch (e) { /* nothing to do */ }
        var name = err && err.name;
        micIdle(
          name === "NotAllowedError" || name === "SecurityError"
            ? "Microphone blocked. Allow it in the address bar, then press Speak again."
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "No microphone found \u2014 type your feedback instead."
              : name === "NotReadableError"
                ? "Another app is using the microphone \u2014 close it, or type instead."
                : "The microphone didn\u2019t start \u2014 type your feedback instead."
        );
      });
    }

    function paintDiag() {
      var d = bzDiagPayload(signedIn());
      diagBox.textContent = JSON.stringify(d.value, null, 2);
      if (d.count) diagSee.textContent = "See what\u2019s included (" + d.count + " redaction" + (d.count === 1 ? "" : "s") + ")";
      return d;
    }

    function open() {
      window.BeeZillaPanels.open("feedback");
      // The panel belongs on <body>. Anything that detached it, or carried it into a
      // page wrapper (a stashed page is display:none), would leave this button opening
      // a panel nobody can see, so put it back first.
      if (panel.parentNode !== document.body) document.body.appendChild(panel);
      mount();
      refs();
      panel.classList.add("open");
      panel.classList.remove("min");
      min.textContent = "\u2013";
      btn.setAttribute("aria-expanded", "true");
      text.focus();
    }
    function shut() {
      // X or Escape: the microphone goes off and an unfinished recording is dropped.
      stopRecording(true);
      panel.classList.remove("open");
      panel.classList.remove("min");
      btn.setAttribute("aria-expanded", "false");
    }
    // Another side panel opening folds an open Feedback panel to its pill; it never shuts
    // it, and a pill already folded is left alone (the drawer hides it with CSS while it is
    // open, scripts/probe-drawer-tab.mjs, and it must come back afterwards).
    function fold() {
      if (!panel.classList.contains("open") || panel.classList.contains("min")) return;
      // Folded out of the way by another panel: what was said so far still becomes
      // text, and the microphone goes off rather than listening behind the pill.
      stopRecording();
      panel.classList.add("min");
      min.textContent = "\u25A1";
      btn.setAttribute("aria-expanded", "false");
    }
    window.BeeZillaPanels.register("feedback", fold);

    btn.addEventListener("click", function () {
      if (panel.classList.contains("open") && !panel.classList.contains("min")) shut();
      else open();
    });
    close.addEventListener("click", function (e) { e.stopPropagation(); shut(); });
    min.addEventListener("click", function (e) {
      e.stopPropagation();
      var folding = !panel.classList.contains("min");
      if (!folding) window.BeeZillaPanels.open("feedback");
      // Folding finishes a recording (its words still land in the box) and turns the mic off.
      if (folding) stopRecording();
      panel.classList.toggle("min", folding);
      min.textContent = folding ? "\u25A1" : "\u2013";
      btn.setAttribute("aria-expanded", folding ? "false" : "true");
    });
    head.addEventListener("click", function () {
      if (panel.classList.contains("min")) { window.BeeZillaPanels.open("feedback"); panel.classList.remove("min"); min.textContent = "\u2013"; if (text) text.focus(); }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !e.defaultPrevented && panel.classList.contains("open") && !panel.classList.contains("min")) { e.preventDefault(); shut(); }
    });

    // Event delegation: the body is re-rendered on success, so per-element
    // listeners added at mount would die with the old nodes.
    body.addEventListener("click", function (e) {
      refs();
      var el = e.target;
      if (!el || !el.id) return;
      if (el.id === "bzFbMic") {
        if (recorder) stopRecording();
        else startRecording();
      } else if (el.id === "bzFbSee") {
        var openNow = diagBox.hidden;
        if (openNow) paintDiag();
        diagBox.hidden = !openNow;
        var stamped = body.querySelector("#bzFbStamped");
        if (stamped) stamped.hidden = !openNow;
        el.setAttribute("aria-expanded", openNow ? "true" : "false");
      } else if (el.id === "bzFbSend") {
        submit();
      } else if (el.id === "bzFbShotDrop") {
        shot = null;
        var row = body.querySelector("#bzFbShotRow");
        var input = body.querySelector("#bzFbShot");
        var pic = body.querySelector("#bzFbShotImg");
        if (row) row.hidden = true;
        if (input) input.value = "";
        if (pic) { pic.removeAttribute("src"); pic.alt = ""; }
        var h = body.querySelector("#bzFbShotHint");
        if (h) h.textContent = "The picture you were looking at.";
      }
    });

    // A screenshot comes in as a data URL because the server stores the row, not
    // a file: one admin read has to reproduce the report. Anything over the cap
    // is refused here as well as at the door, so the person is told before they
    // wait for a round trip that will fail.
    var SHOT_MAX = 1500000;
    document.addEventListener("change", function (e) {
      var input = e.target;
      if (!input || input.id !== "bzFbShot") return;
      var h = body.querySelector("#bzFbShotHint");
      var row = body.querySelector("#bzFbShotRow");
      var img = body.querySelector("#bzFbShotImg");
      var file = input.files && input.files[0];
      if (!file) return;
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
        if (h) h.textContent = "Pick a PNG, JPEG or WebP picture.";
        input.value = "";
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        var data = String(reader.result || "");
        if (data.length > SHOT_MAX) {
          shot = null;
          if (row) row.hidden = true;
          if (h) h.textContent = "That picture is too big \u2014 pick one under about 1 MB.";
          input.value = "";
          return;
        }
        // The preview row shows only once the picture has actually drawn, so it can
        // never be an empty frame; a file that will not draw is not attached.
        shot = data;
        if (!img) return;
        // Looked up when the picture has drawn, not before: the form may have been rebuilt.
        img.onload = function () {
          if (shot !== data) return;
          img.alt = "Your screenshot";
          var r = body.querySelector("#bzFbShotRow"), hh = body.querySelector("#bzFbShotHint");
          if (r) r.hidden = false;
          if (hh) hh.textContent = "Attached. It is stored with your report.";
        };
        img.onerror = function () {
          if (shot !== data) return;
          shot = null;
          img.removeAttribute("src");
          var r = body.querySelector("#bzFbShotRow"), hh = body.querySelector("#bzFbShotHint");
          if (r) r.hidden = true;
          if (hh) hh.textContent = "That picture couldn\u2019t be opened \u2014 pick another.";
          input.value = "";
        };
        img.src = data;
      };
      reader.readAsDataURL(file);
    });

    function submit() {
      if (sending) return;
      refs();
      // Still listening, or the words are on their way into the box: send once they are in.
      if (recorder) stopRecording();
      if (micStarting || transcribing) {
        status.textContent = "One moment \u2014 adding what you said. Then press Send.";
        return;
      }
      status.textContent = "";
      var words = (text.value || "").trim();
      if (!words) {
        status.textContent = "Tell us what happened first.";
        text.focus();
        return;
      }
      var withDiag = Boolean(body.querySelector("#bzFbDiag") && body.querySelector("#bzFbDiag").checked);
      var payload = {
        body: words,
        page_url: location.pathname,
        route: section(),
      };
      if (shot) payload.screenshot = shot;
      if (withDiag) {
        var d = paintDiag();
        payload.diag = d.value;
        payload.diag.redactions = { count: d.count, kinds: d.kinds };
      }
      sending = true;
      send.disabled = true;
      status.textContent = "Sending\u2026";
      fetch("/api/buzzy/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }).then(function (res) {
        return res.json().then(function (j) { return { res: res, j: j }; });
      }).then(function (out) {
        sending = false;
        if (out.res.ok && out.j && out.j.ok) {
          // The picture went with this report; it must not ride along on the next one.
          shot = null;
          body.innerHTML =
            '<div class="bz-fb-done"><p><strong>Thank you \u2014 that reached us.</strong></p>' +
            '<p>Your reference is <code>' + out.j.ref + "</code>.</p>" +
            '<p class="bz-fb-hint">Keep it if you follow up; it is how we find your report.</p>' +
            '<button type="button" id="bzFbAgain">Send another</button></div>';
          body.querySelector("#bzFbAgain").addEventListener("click", function () {
            mounted = false;
            body.innerHTML = "";
            mount();
            refs();
            text.focus();
          });
        } else {
          send.disabled = false;
          status.textContent = (out.j && out.j.error) || "Could not send \u2014 try again in a moment.";
        }
      }).catch(function () {
        sending = false;
        send.disabled = false;
        status.textContent = "Could not send \u2014 check your connection and try again.";
      });
    }
  }

  // Code Monkey's workshop opens from any page (a Talk card, the agents strip, or
  // a #code link), so its script rides along with the chrome like companies.js.
  function loadCodeMonkey() {
    if (window.BeeZillaCodeMonkey) return;
    if (document.querySelector('script[src="/buzzy/code-monkey.js"]')) return;
    // outside-media.js first: it says whether a picture on another website may load (Lockdown).
    ["/buzzy/outside-media.js", "/buzzy/code-monkey.js"].forEach(function (src) {
      var s = document.createElement("script");
      s.async = false;
      s.src = src;
      document.head.appendChild(s);
    });
  }

  // Full screen for the workspace pages (CR-51). The two canvas pages load this in
  // their own <head> so a remembered choice is on <html> before the first paint; this
  // loader covers the other road in — a document that hard-loaded another page and
  // then soft-hopped to a workspace, where a fetched page's <head> script never runs.
  // fullscreen.js is idempotent (it returns early if it is already on the window).
  function loadFullscreen() {
    if (window.BeeZillaFullscreen) return;
    if (document.querySelector('script[src="/buzzy/fullscreen.js"]')) return;
    var s = document.createElement("script");
    s.src = "/buzzy/fullscreen.js";
    s.defer = true;
    document.head.appendChild(s);
  }

  function loadCompanies() {
    if (window.BZCompanies) return;
    if (document.querySelector('script[src="/buzzy/companies.js"]')) return;
    var s = document.createElement("script");
    s.src = "/buzzy/companies.js";
    document.head.appendChild(s);
  }

  // Boxes and panels you can drag bigger or smaller (owner, 2026-11-22): resize.js finds
  // them on every page and puts the grab strips on, so no page has to ask for it.
  function loadResize() {
    if (window.BeeZillaResize) return;
    if (document.querySelector('script[src="/buzzy/resize.js"]')) return;
    var s = document.createElement("script");
    s.src = "/buzzy/resize.js";
    s.defer = true;
    document.head.appendChild(s);
  }

  /**
   * The brand for row one — ALWAYS the canonical one.
   *
   * BZ-11 residual: this used to return whatever the page shipped
   * (`.brand-link, .brand, .bz-brand`), so talk/library/memory rendered their
   * own large BEEZILLA mark while sketch/studio/capabilities fell through to
   * this file's 26px mark. Same nav row, two brands, and each page's header CSS
   * decided where the chips sat. The chrome owns the brand now; page markup is
   * discarded by the `header.innerHTML = ""` below, so the shipped header is
   * identical by construction on every page.
   */
  // The face's picture. Someone who asks for less motion sees each face still: its first
  // frame, drawn once (a GIF can't be paused), never the animation.
  var FACE_DIR = "/buzzy/brand/zilla-icon/";
  var lessMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var stillFaces = Object.create(null);
  // A face that always stands still (data-bz-face-still: a list of conversations shows many faces
  // at once, and only the face at the top left and its twin in the agents strip move).
  function wantsStill(img) {
    return img.hasAttribute("data-bz-face-still") || !!(lessMotion && lessMotion.matches);
  }
  function faceSrc(img, url) {
    if (!img) return;
    img.setAttribute("data-bz-face", url);
    if (!wantsStill(img)) { img.src = url; return; }
    if (stillFaces[url]) { img.src = stillFaces[url]; return; }
    var pic = new Image();
    pic.onload = function () {
      var still = url;
      try {
        var c = document.createElement("canvas");
        c.width = pic.naturalWidth || 128;
        c.height = pic.naturalHeight || 128;
        c.getContext("2d").drawImage(pic, 0, 0);
        still = c.toDataURL("image/png");
      } catch (_) { /* can't draw it: the picture as it is */ }
      stillFaces[url] = still;
      // Still asked to stand still, and still this face (the setting can change while it loads).
      if (img.getAttribute("data-bz-face") === url && wantsStill(img)) img.src = still;
    };
    pic.src = url;
  }
  // Turned on or off while a page is open: every face on the page follows at once.
  if (lessMotion) {
    var refaceAll = function () {
      Array.prototype.forEach.call(document.querySelectorAll("img[data-bz-face]"), function (img) {
        faceSrc(img, img.getAttribute("data-bz-face"));
      });
    };
    if (lessMotion.addEventListener) lessMotion.addEventListener("change", refaceAll);
    else if (lessMotion.addListener) lessMotion.addListener(refaceAll);
  }
  window.BeeZillaFace = { dir: FACE_DIR, set: faceSrc };

  function findBrand(_header) {
    var a = document.createElement("a");
    a.className = "bz-brand";
    a.href = "/buzzy/talk";
    // The bee is home (the page shell below handles the click): the top page, with the
    // board folded away, from any page, even when Talk is the one showing. Middle-click
    // and the like still open Talk in a new tab, as for any link.
    a.setAttribute("data-bz-home", "");
    a.setAttribute("aria-label", "BeeZilla home");
    a.title = "Home: back to the top, with the board folded away";
    // BeeZilla's own animated icon, idle by default (owner, 2026-12-01: "we need to have it so
    // that we can build the Zilla icon with all of its animation in Zilla itself": BeeZilla
    // made these GIFs itself, brand/zilla-icon/README.md). On Talk, voice-stage.js switches it
    // to the face for what BeeZilla is doing.
    a.innerHTML = '<img class="bz-face" alt="" /><strong>BeeZilla</strong>';
    faceSrc(a.querySelector("img"), FACE_DIR + "idle.gif");
    return a;
  }

  function boot() {
    style();
    // Before the early return below: the dock outlives soft navigations, and each
    // page it lands on decides whether the gear shows (not on the sign-in pages).
    settingsDock();
    var nav = ensureNav();
    // Talk keeps its places along the bottom (owner: "put the top menu below everything
    // else"), so the link row hides there; every other page keeps it.
    document.documentElement.classList.toggle("bz-on-talk", section() === "talk");
    // A canvas workspace on a phone: the website's bar above it is ~515px tall at
    // 360px wide (composer + search + the places row), and CR-14 pins it. On
    // Orchestrate that pinned bar left 142px of an 800px screen for the editor and
    // the fixed settings gear landed on its toolbar (buzzygrok, 2026-11-26), so this
    // class lets the bar scroll away at phone widths. The page's own CSS may not do
    // it: page rules are rewritten to exclude the head (HEAD_AREA). Desktop keeps
    // the pinned bar — there the editor starts at y=406 and needs nothing.
    document.documentElement.classList.toggle("bz-on-orchestrate", section() === "orchestrate");
    // Library is a document list, not a workspace: on a phone the same pinned bar left
    // 146px of an 800px screen for rows, forever, and rows that had already been read
    // still filled it. There is nothing under it that needs the bar clear of it, so it
    // unpins too and scrolls away with the list. Measured on a local production build
    // at 360x800 with a real session: pinned, the list could never rise above y=654;
    // unpinned, a 600px scroll puts the head at y=-462 and hands the list 662px.
    document.documentElement.classList.toggle("bz-on-library", section() === "library");
    // Recipes is a shelf of cards, not a workspace: on a phone the pinned bar above it
    // is ~552px at 360x780 (composer + search + the places row), so at max scroll the
    // last cards' titles sat under the head — the Start button stayed hittable with no
    // readable label (buzzygrok, signed-in QA of e0b51544, room 15188; reproduced by
    // scripts/probe-recipes-head-360.mjs on 1e67a244: last title centre hit #obStart).
    // Same call as Library: unpin it and let the shelf scroll clear of it. Desktop keeps
    // the pinned bar.
    document.documentElement.classList.toggle("bz-on-recipes", section() === "recipes");
    // Video book (QA bug F, room 17135): the Talk head stack rendered above the book
    // list at 360/390/430. The book list is the page — unpin the head so it scrolls
    // away, same call as the recipes shelf. section() returns "video-book" for
    // /buzzy/video-book via the [a-z-]+ branch.
    document.documentElement.classList.toggle("bz-on-video-book", section() === "video-book");
    // Sketch on a phone is a drawing surface, not a page with a canvas somewhere down
    // it: the bar above it scrolls away and #bzPage becomes exactly the screen under the
    // face row (see the bz-on-sketch rules in style() above). Desktop keeps the pinned
    // bar and the 406px offset it has always had — CR-15 is phone-only.
    document.documentElement.classList.toggle("bz-on-sketch", section() === "sketch");
    // Memory is a tree, not a workspace, and on a phone it had the same pinned bar every
    // other page had: 441px at 390x664, leaving an 84px band — the tree could not be
    // reached, only scrolled 84px at a time (see the bz-on-memory rule in style()).
    document.documentElement.classList.toggle("bz-on-memory", section() === "memory");
    // Getting started: nothing but the step you are on (the rule is in style() above).
    document.documentElement.classList.toggle("bz-on-getting-started", section() === "getting-started");
    // The website's header (#bzHead: Talk to BeeZilla, the search, the row of places)
    // is on every page that has it, so the old link row up here hides there too.
    document.documentElement.classList.toggle("bz-has-head", !!document.getElementById("bzHead"));
    // The places row is the one menu on a phone (CR-13): where it exists, the top
    // link row must not repeat it, and no "More" may hang off either of them.
    document.documentElement.classList.toggle("bz-has-places", !!document.getElementById("bzPlaces"));
    if (document.getElementById("bzChrome")) {
      // Re-derive the body-padding bleed for the page that is active NOW.
      applyBleed();
      // The bar that stayed is the bar the next page pins under (CR-14).
      watchChromeHead();
      // The chrome survived this hop, so its Feedback button survives, and so must the
      // panel that button opens. The stale-panel sweep used to run above this return:
      // it deleted the live panel on every hop that kept the chrome, and the yellow pill
      // stayed wired to the deleted node. After Talk → Sketch → Talk, Feedback did
      // nothing on any page until a reload (owner report, 19 Nov 2026).
      return;
    }
    // The chrome is rebuilt below and feedbackControl() makes a new panel for the new
    // button, so any older panel (on <body>, or carried into a stashed page by
    // ensurePageWrapper) belongs to a button that no longer exists. One panel at a time.
    Array.prototype.forEach.call(document.querySelectorAll("#bzFeedback"), function (n) {
      n.remove();
    });
    // Which element is the site header? Only a header that already carries the site's
    // nav or brand. A page with its own <header> that is really a page toolbar
    // (Orchestrate's editor bar) used to be adopted, rebuilt into the chrome and
    // dragged out of its app: the BeeZilla/company/Feedback bar then painted
    // mid-page, under the places row (CR-13). Otherwise the chrome gets its own
    // header at the top of <body> and the page keeps its toolbar untouched.
    var header = nav.closest("header");
    if (!header) {
      var candidate = document.querySelector("header");
      if (candidate && (candidate.contains(nav) || candidate.querySelector(".brand-link, .brand, .bz-brand, .header-inner"))) header = candidate;
    }
    if (!header) {
      header = document.createElement("header");
      if (document.body.firstChild) document.body.insertBefore(header, document.body.firstChild);
      else document.body.appendChild(header);
    }
    chromeBleedHeader = header;
    // A name for the pinned header's own box (CR-14). #bzHead pins itself exactly
    // under it, and the keyboard rule hides this row. A class, so an id a page
    // already put on its header survives.
    header.classList.add("bz-chrome-head");
    if (!header.id) header.id = "bzChromeHead";

    var brand = findBrand(header);
    var account = document.getElementById("accountLink");

    // Flatten one level of wrapper (.header-inner) so extras and the nav are seen.
    var flat = [];
    Array.prototype.forEach.call(header.children, function (child) {
      if (child.classList && child.classList.contains("header-inner")) {
        Array.prototype.forEach.call(child.children, function (c) { flat.push(c); });
      } else flat.push(child);
    });

    var extras = flat.filter(function (el) {
      if (el.tagName === "SCRIPT") return false;
      if (el === nav || el.contains(nav)) return false;
      if (el === brand || el.contains(brand)) return false;
      // The page's own brand mark is superseded by the canonical one above; keeping
      // it in extras is how a page shipped two logos — its large BEEZILLA beside the
      // chrome's 26px mark (BZ-11 residual).
      if (el.matches && el.matches(".brand-link, .brand, .bz-brand")) return false;
      if (el.querySelector && el.querySelector(".brand-link, .brand, .bz-brand")) return false;
      if (el === account) return false;
      return true;
    });

    // Row one: brand, then the identity cluster. Row two: the links. The rows must
    // STACK — a header that is itself a flex row put them side by side.
    // Page CSS may constrain the header (`header.top{max-width:…}`, `header{padding:…}`),
    // which pulled the identity cluster in from the right edge on Capabilities while
    // every other page had it flush (BZ-11 residual). Inline wins; the chrome owns its
    // own box, so the shipped header lands in the same place on every page.
    // The body's own horizontal padding counts too: Capabilities ships
    // `body{padding:0 17.6px}`, which inset the header by 18px even after the header
    // itself was pinned. Negative margins cancel it, so the bar spans the viewport.
    header.style.display = "block";
    header.style.width = "auto";
    header.style.maxWidth = "none";
    header.style.boxSizing = "border-box";
    header.style.margin = "0";
    applyBleed();
    header.style.padding = "6px 24px 4px";
    header.innerHTML = "";

    var brandRow = document.createElement("div");
    brandRow.className = "bz-brandrow";
    brandRow.appendChild(brand);
    // The links live between the brand and the identity cluster. One row, one bar:
    // a nav on its own row spent 48px of every page's height on nothing (owner's
    // marked-up screenshot, Nov 2026).
    brandRow.appendChild(nav);
    var chrome = document.createElement("span");
    chrome.id = "bzChrome";
    chrome.className = "bz-cluster";
    brandRow.appendChild(chrome);

    header.appendChild(brandRow);
    // The header owns the two chrome rows and NOTHING else. Page toolbars used to be
    // appended into it, so the header measured 132px on Talk, 155 on Sketch and 219 on
    // Capabilities and the chrome read as a different component per page (BZ-11, frodo's
    // "move the page content out of <header>"). They go into a sibling strip instead; the
    // page's own class selectors still apply because they are class-based, not
    // `header > …`. One header height everywhere, without touching eleven markup files.
    if (extras.length) {
      var tools = document.createElement("div");
      tools.className = "bz-toolbar";
      extras.forEach(function (el) {
        tools.appendChild(el);
        if (el.localName === "nav") el.querySelectorAll("a").forEach(function (a) { a.setAttribute("data-bz-shaped-button", ""); });
      });
      if (header.parentNode) header.parentNode.insertBefore(tools, header.nextSibling);
      else header.appendChild(tools);
    }

    loadCompanies();
    loadResize();
    loadCodeMonkey();
    loadFullscreen();
    companyControl(chrome);
    accountControl(chrome);
    menuPlanLine();
    feedbackControl(chrome);
    // The built header is the one #bzHead pins under (CR-14).
    watchChromeHead();
  }

  /**
   * Which plan am I on? One line in the account menu, beside your name.
   *
   * The PRO chip that sat in the header left with the owner's 2026-11-18 cleanup
   * (the settings gear reads the plan fresh for its own panel). What stays is the
   * account-menu line and the refresh Talk asks for after a turn that may have
   * spent quota. The last answer is cached and painted first, so an opened menu
   * never waits on the round trip; the response still wins, a failed round trip
   * changes nothing, and an authoritative "no plan" clears the cache so a
   * signed-out page cannot show a plan.
   */
  var planInfo = null;
  // One line, in the account menu: "Pro plan · 1,234 chats left · 12 min music left".
  // It used to sit under the Talk composer; a running total there was noise, and a
  // plan belongs beside the name it applies to (owner, Nov 2026).
  function planLineText(d) {
    if (!d || !d.plan) return "";
    var name = String(d.plan);
    var bits = [name.charAt(0).toUpperCase() + name.slice(1) + " plan"];
    var left = d.remaining || {};
    bits.push(Number(left.inference || 0).toLocaleString() + " chats left");
    var musicLeft = Number(left.musicSeconds || 0);
    bits.push(musicLeft > 0 ? Math.floor(musicLeft / 60) + " min music left" : "no music on this plan");
    if (name === "free") bits.push("upgrade for music");
    return bits.join(" \u00b7 ");
  }
  function paintMenuPlan() {
    var menus = document.querySelectorAll("#bzChrome .account-menu");
    var text = planLineText(planInfo);
    for (var i = 0; i < menus.length; i++) {
      var m = menus[i];
      var line = m.querySelector(".am-plan");
      if (!line && text) {
        line = document.createElement("div");
        line.className = "am-plan";
        var out = m.querySelector(".am-signout");
        if (out) m.insertBefore(line, out); else m.appendChild(line);
      }
      if (line) {
        line.textContent = text;
        line.style.display = text ? "" : "none";
      }
    }
  }

  function menuPlanLine() {
    var CACHE = "bz_plan";
    function readCache() {
      try {
        var raw = window.localStorage.getItem(CACHE);
        if (!raw || raw === "null") return null;
        var v = JSON.parse(raw);
        return v && v.plan ? v : null;
      } catch (e) {
        return null;
      }
    }
    function writeCache(d) {
      try {
        window.localStorage.setItem(
          CACHE,
          d && d.plan ? JSON.stringify({ plan: d.plan, remaining: d.remaining || null, planUntil: d.planUntil || null }) : "null",
        );
      } catch (e) { /* private mode: the round trip is still the truth */ }
    }
    function paint(d) {
      planInfo = d && d.plan ? d : null;
      paintMenuPlan();
    }

    var cached = readCache();
    if (cached) paint(cached);

    function refresh() {
      return fetch("/api/buzzy/entitlement", { credentials: "same-origin" })
        // 401 is an answer (nobody is signed in), not an outage: clear the line.
        .then(function (r) { return r.status === 401 ? { ok: false } : r.ok ? r.json() : undefined; })
        .then(function (d) {
          if (!d || typeof d.ok === "undefined") return; // transport oddity: keep the cache
          if (d.ok && d.plan) {
            writeCache(d);
            paint(d);
          } else {
            writeCache(null); // signed out, or no plan: the line must not outlive it
            paint(null);
          }
        })
        .catch(function () { /* a plan line is not worth an error toast */ });
    }
    refresh();
    // Talk asks for a refresh after a turn may have spent quota.
    window.bzRefreshPlan = refresh;
  }

  // The tab title has TWO inputs: the page's own name and the live-mic marker.
  // One authority, in the CHROME's scope, because the mic pill repaints the marker
  // and the shell sets the page name from another IIFE. Before this, a soft hop
  // to Library renamed the tab "BeeZilla \u2014 Library" while the mic was still
  // running — QA caught it, and the marker only came back on the hop to Talk.
  var bzTitle = {
    page: document.title,
    listening: function () {
      var eng = window.BeeZillaVoice && window.BeeZillaVoice.state ? window.BeeZillaVoice.state() : null;
      return !!(eng && (eng.mic || eng.armed));
    },
    apply: function () {
      var t = this.listening() ? "\ud83c\udf99 BeeZilla \u2014 Listening" : this.page;
      if (t && document.title !== t) document.title = t;
    },
    setPage: function (t) {
      if (!t) return;
      this.page = t;
      this.apply();
    },
  };
  window.BeeZillaTitle = bzTitle;

  /**
   * Settings: one gear in the bottom-right corner of every page.
   *
   * The header used to carry a Honey Drops chip, a plan chip, Listen and Ask. The
   * owner asked for all four to go and for one gear, bottom right, to hold "all
   * your personal settings, including usage": who is signed in, the plan and what
   * is left of it today, the Honey Drops balance, and the way to the business
   * profile, the wallet and Log out.
   *
   * Every number is read fresh each time the panel opens (session, entitlement,
   * wallet) and nothing is cached, so the panel cannot show a plan or a balance
   * that is no longer true, and a closed panel costs no requests at all.
   *
   * The dock is a child of <body>, outside the page shell's #bzPage
   * (ensurePageWrapper skips it), so a soft navigation never stashes or deletes
   * it: one gear for the life of the document.
   */
  // Eight square teeth and a hexagon hole: hard edges, like every icon (icons/bz-icons.svg).
  var GEAR_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="' +
    "M10.07 4.55L10.22 1.35L13.78 1.35L13.93 4.55L15.91 5.37L18.27 3.21L20.79 5.73L18.63 8.09L19.45 10.07L22.65 10.22L22.65 13.78L19.45 13.93L18.63 15.91L20.79 18.27L18.27 20.79L15.91 18.63L13.93 19.45L13.78 22.65L10.22 22.65L10.07 19.45L8.09 18.63L5.73 20.79L3.21 18.27L5.37 15.91L4.55 13.93L1.35 13.78L1.35 10.22L4.55 10.07L5.37 8.09L3.21 5.73L5.73 3.21L8.09 5.37Z" +
    "M12 8.4L15.12 10.2L15.12 13.8L12 15.6L8.88 13.8L8.88 10.2Z" +
    '"/></svg>';

  // The pages whose whole job is signing in. There is nothing personal to set
  // there yet, so the gear stays out of the way (the mic pill still shows if the
  // microphone is somehow live).
  function onSignInPage() {
    return /^\/buzzy\/(landing|login)(\.html)?\/?$/.test(location.pathname);
  }

  function settingsDock() {
    var dock = document.getElementById("bzDock");
    if (dock) {
      dock.syncPage();
      return;
    }
    dock = document.createElement("div");
    dock.id = "bzDock";

    var live = document.createElement("div");
    live.id = "bzMicLive";
    live.setAttribute("role", "status");
    live.hidden = true;
    live.innerHTML =
      '<span class="bz-mic-dot" aria-hidden="true"></span>' +
      '<span class="bz-mic-label">Listening</span>' +
      '<button type="button" id="bzMicCut" hidden>Interrupt</button>' +
      '<button type="button" id="bzMicStop">Stop</button>';
    dock.appendChild(live);

    var gear = document.createElement("button");
    gear.type = "button";
    gear.id = "bzGear";
    gear.title = "Settings";
    gear.setAttribute("aria-label", "Settings");
    gear.setAttribute("aria-haspopup", "dialog");
    gear.setAttribute("aria-expanded", "false");
    gear.setAttribute("aria-controls", "bzSettings");
    gear.innerHTML = GEAR_SVG;
    dock.appendChild(gear);

    // Divs and spans, never h2/p/section: pages style those for their own content
    // and none of it may leak in. The few buttons and links name every property
    // they show (the #bzSettings rules), for the same reason.
    var panel = document.createElement("div");
    panel.id = "bzSettings";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", "bzSettingsTitle");
    panel.hidden = true;
    panel.innerHTML = [
      '<div class="bzs-head">',
      '<div class="bzs-title" id="bzSettingsTitle" role="heading" aria-level="2">Settings</div>',
      '<button type="button" class="bzs-close" aria-label="Close settings">&times;</button>',
      "</div>",
      '<div class="bzs-sec" data-bzs="out" hidden>',
      '<div class="bzs-muted">You\u2019re not signed in.</div>',
      '<div class="bzs-row" style="margin-top:12px"><a class="bzs-btn primary" href="/buzzy/landing">Sign in</a></div>',
      "</div>",
      // First: the main privacy setting, with the mode they are on, and what BeeZilla may do without
      // asking (issue #874).
      '<div class="bzs-sec" data-bzs="privacy">',
      '<div class="bzs-h" role="heading" aria-level="3">Privacy and approvals</div>',
      '<div class="bzs-mode" id="bzsMode" hidden></div>',
      '<div class="bzs-row"><span class="bzs-muted">What stays private, and what BeeZilla asks first</span><a class="bzs-btn" data-bz-icon="shield" href="/buzzy/privacy">Open</a></div>',
      "</div>",
      '<div class="bzs-sec" data-bzs="account">',
      '<div class="bzs-h" role="heading" aria-level="3">Account</div>',
      '<div class="bzs-name"></div>',
      '<div class="bzs-email"></div>',
      '<div class="bzs-row">',
      '<a class="bzs-btn" data-bz-icon="company" href="/buzzy/profile">About your business</a>',
      '<button type="button" class="bzs-btn" data-bzs="signout">Log out</button>',
      "</div>",
      // Your own AI key, in the cloud too (it used to sit in Talk's More menu).
      '<div class="bzs-row"><span class="bzs-muted">Your own AI account for BeeZilla\u2019s answers</span>',
      '<button type="button" class="bzs-btn" data-bzs="aikey">Your AI key</button></div>',
      "</div>",
      // What only the app has: its own Settings window (public/buzzy/settings.html).
      inApp ? '<div class="bzs-sec" data-bzs="app">' +
        '<div class="bzs-h" role="heading" aria-level="3">This app</div>' +
        '<div class="bzs-row"><span class="bzs-muted">Its AI and keys, the microphone, and updates</span><a class="bzs-link" href="/buzzy/settings.html" target="_blank" rel="noopener">Open</a></div>' +
        "</div>" : "",
      '<div class="bzs-sec" data-bzs="plan">',
      '<div class="bzs-h" role="heading" aria-level="3">Plan &amp; usage</div>',
      '<div class="bzs-row"><span class="bzs-plan"></span><span class="bzs-renew"></span></div>',
      '<div class="bzs-meter" data-bzs="chats"><div class="bzs-meter-top"><span>Chats</span><b></b></div><div class="bzs-bar"><span></span></div></div>',
      '<div class="bzs-meter" data-bzs="music"><div class="bzs-meter-top"><span>Music</span><b></b></div><div class="bzs-bar"><span></span></div></div>',
      '<div class="bzs-note">Counted over the last 24 hours.</div>',
      "</div>",
      // The cloud comes down to a linked computer by itself; what is made on the computer
      // goes up only when the person pushes it (cloudSync.ts). Linking and pushing live here.
      '<div class="bzs-sec" data-bzs="cloud">',
      '<div class="bzs-h" role="heading" aria-level="3">Cloud</div>',
      '<div class="bzs-row"><span class="bzs-muted">Your computers, and what goes up or comes down</span><a class="bzs-btn" href="/buzzy/cloud">Open</a></div>',
      "</div>",
      '<div class="bzs-sec" data-bzs="honey">',
      '<div class="bzs-h" role="heading" aria-level="3">Honey Drops</div>',
      '<div class="bzs-row"><span class="bzs-honey"></span><a class="bzs-btn" data-bz-icon="drop" href="/buzzy/wallet">Open wallet</a></div>',
      "</div>",
      // CR-48: the Planner from the gear, where a thumb can reach it on a phone.
      // "More" is inside the link row, and that row is hidden on every page with the
      // website's header, so the Planner needs a door in the visible chrome
      // (room 14074). Same place the owner's other personal things live.
      '<div class="bzs-sec" data-bzs="planner">',
      '<div class="bzs-h" role="heading" aria-level="3">Planner</div>',
      '<div class="bzs-row"><span class="bzs-muted">What BeeZilla repeats, and when</span><a class="bzs-btn" data-bz-icon="calendar" href="/buzzy/planner">Open</a></div>',
      "</div>",
      // Getting started, for whoever skipped it or wants to look again (gettingStarted.ts opens it by
      // itself only once, and only for somebody new).
      '<div class="bzs-sec" data-bzs="start">',
      '<div class="bzs-row"><span class="bzs-muted">How BeeZilla works, step by step</span><a class="bzs-btn" data-bz-icon="next" href="/buzzy/getting-started">Getting started</a></div>',
      "</div>",
      // Every option and setting on one page, with a search, for when one isn't where you looked.
      '<div class="bzs-sec" data-bzs="all">',
      '<div class="bzs-row"><span class="bzs-muted">Can’t find a setting?</span><a class="bzs-btn" data-bz-icon="sliders" href="/buzzy/options">All options</a></div>',
      "</div>",
    ].join("");
    dock.appendChild(panel);
    document.body.appendChild(dock);

    function q(sel) { return panel.querySelector(sel); }
    function sec(name) { return q('[data-bzs="' + name + '"]'); }
    function isOpen() { return !panel.hidden; }

    // After a soft navigation the header is sticky above everything (z-index 800,
    // and several rows tall on a phone). Sized by the window alone, the panel slid
    // its title and close button under it on a short window, so it stops 8px below
    // whatever the header covers.
    function fitPanel() {
      var chromeEl = document.getElementById("bzChrome");
      var header = chromeEl ? chromeEl.closest("header") : null;
      var top = 16;
      if (header) top = Math.max(top, header.getBoundingClientRect().bottom + 8);
      var bottom = parseFloat(window.getComputedStyle(panel).bottom) || 0;
      panel.style.maxHeight = Math.max(160, Math.floor(window.innerHeight - bottom - top)) + "px";
    }
    window.addEventListener("resize", function () { if (isOpen()) fitPanel(); });

    function open() {
      if (isOpen()) return;
      window.BeeZillaPanels.open("settings");
      panel.hidden = false;
      fitPanel();
      gear.setAttribute("aria-expanded", "true");
      load();
      q(".bzs-close").focus();
    }
    function close(giveFocusBack) {
      if (!isOpen()) return;
      panel.hidden = true;
      gear.setAttribute("aria-expanded", "false");
      if (giveFocusBack) gear.focus();
    }
    window.BeeZillaPanels.register("settings", function () { close(false); });

    gear.addEventListener("click", function () {
      if (isOpen()) close(false);
      else open();
    });
    q(".bzs-close").addEventListener("click", function () { close(true); });
    var connected = true; // the website's account; in the app, whether one is connected
    sec("signout").addEventListener("click", function (e) { if (connected) signOut(e); else appSignIn(); });
    // The key dialog belongs to the website's header (voice-stage.js). A page without
    // the header yet goes to Talk, where it is, and opens it there.
    sec("aikey").addEventListener("click", function (e) {
      e.stopPropagation();
      close(false);
      if (window.bzOpenKeyDialog) { window.bzOpenKeyDialog(); return; }
      // nav.js is what defines the shell (the BeeZillaShell export at the bottom of
      // this file), so the old `else location.href = "/buzzy/talk"` could only fire
      // if this very file had not run — and then there would be no panel to click.
      // A hard load was never the reachable branch; it was just a way to lose the
      // mic in the one place that is all about keeping it. No fallback.
      var shell = window.BeeZillaShell;
      if (!shell || !shell.go) return;
      // Talk can be on screen a moment before the script that holds the dialog has run (a press right
      // after a page came in), so wait for it instead of landing on Talk with nothing open.
      Promise.resolve(shell.go("/buzzy/talk")).then(function wait(left) {
        if (window.bzOpenKeyDialog) { window.bzOpenKeyDialog(); return; }
        left = typeof left === "number" ? left : 50;
        if (left > 0) setTimeout(function () { wait(left - 1); }, 200);
      });
    });
    // Its links go somewhere (the shell soft-navigates /buzzy/ links), so the panel
    // has done its job and closes instead of hanging over the next page.
    panel.addEventListener("click", function (e) {
      if (e.target && e.target.closest && e.target.closest("a[href]")) close(false);
    });
    document.addEventListener("keydown", function (e) {
      // Focus goes back to the gear only from inside the panel (or from nowhere): a box on the
      // page you were typing in keeps it, so its own Esc still works there.
      var at = document.activeElement;
      if (e.key === "Escape" && isOpen() && !e.defaultPrevented) { e.preventDefault(); close(!at || at === document.body || panel.contains(at)); }
    });
    // The panel closes with its X, Esc, or the gear: a click on the page around it does
    // nothing (owner, 2026-11-21: "no click-outside-to-close").
    window.addEventListener("popstate", function () { close(false); });

    // ── What the panel shows ───────────────────────────────────────────
    function showSignedIn(on) {
      sec("out").hidden = on;
      sec("cloud").hidden = !on;
      sec("account").hidden = !on;
      sec("plan").hidden = !on;
      sec("honey").hidden = !on;
      // A signed-out visitor has no jobs, so an "Open" into an empty Planner is a
      // broken promise (QA of 8a81b5ec, room 14107 §1 nit a — the other personal
      // sections were hidden here and this one was missed).
      sec("planner").hidden = !on;
      sec("privacy").hidden = !on;
      sec("start").hidden = !on;
      sec("all").hidden = !on;
    }
    function paintAccount(name, email) {
      q(".bzs-name").textContent = name || "";
      q(".bzs-email").textContent = email && email !== name ? email : "";
      connected = !inApp || appConnected(email);
      sec("signout").textContent = connected ? "Log out" : "Connect account";
      if (!connected) q(".bzs-email").textContent = "Not connected to a BeeZilla account";
    }
    function num(n) { return Number(n || 0).toLocaleString(); }
    function meter(name, text, fraction) {
      var m = sec(name);
      m.querySelector("b").textContent = text;
      var bar = m.querySelector(".bzs-bar");
      bar.hidden = fraction === null;
      if (fraction !== null) {
        var f = Math.max(0, Math.min(1, fraction));
        bar.querySelector("span").style.width = (f * 100).toFixed(1) + "%";
        bar.classList.toggle("low", f <= 0.1);
      }
    }
    function paintPlan(d) {
      var name = String(d.plan || "free");
      var badge = q(".bzs-plan");
      badge.hidden = false;
      badge.textContent = name.charAt(0).toUpperCase() + name.slice(1) + " plan";
      badge.className = "bzs-plan " + name;
      var until = d.planUntil ? new Date(d.planUntil) : null;
      q(".bzs-renew").textContent = until && !isNaN(until.getTime())
        ? "Paid through " + until.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
        : "";
      var lim = d.limits || {};
      var left = d.remaining || {};
      var chats = Number(lim.inferencePerDay || 0);
      meter("chats", chats > 0 ? num(left.inference) + " of " + num(chats) + " left" : "Not in your plan",
        chats > 0 ? Number(left.inference || 0) / chats : null);
      var music = Number(lim.musicSecondsPerDay || 0);
      meter("music", music > 0
        ? Math.floor(Number(left.musicSeconds || 0) / 60) + " of " + Math.floor(music / 60) + " min left"
        : "Not in your plan",
        music > 0 ? Number(left.musicSeconds || 0) / music : null);
      sec("chats").hidden = false;
      sec("music").hidden = false;
      q(".bzs-note").textContent = "Counted over the last 24 hours.";
    }
    function planUnavailable() {
      q(".bzs-plan").hidden = true;
      q(".bzs-renew").textContent = "";
      sec("chats").hidden = true;
      sec("music").hidden = true;
      q(".bzs-note").textContent = "Your usage couldn\u2019t be loaded just now. Open this again in a moment.";
    }
    // The app on a computer has no plan of its own (appMode.ts): it says where plans are.
    function planElsewhere(says) {
      planUnavailable();
      q(".bzs-note").textContent = says;
    }
    function planLoading() {
      var badge = q(".bzs-plan");
      badge.hidden = false;
      badge.className = "bzs-plan";
      badge.textContent = "\u2026";
      q(".bzs-renew").textContent = "";
      meter("chats", "\u2026", null);
      meter("music", "\u2026", null);
    }

    // One answer per opening: a slow response from an earlier opening must not
    // repaint over a newer one.
    var seq = 0;
    function getJSON(url) {
      return fetch(url, { credentials: "same-origin" })
        .then(function (r) {
          if (r.status === 401) return { signedOut: true };
          return r.ok ? r.json() : undefined;
        })
        .catch(function () { return undefined; });
    }
    function load() {
      var mine = ++seq;
      var cached = readIdentityCache();
      if (cached) {
        showSignedIn(true);
        paintAccount(cached.name, cached.email);
      } else if (cached === null) {
        showSignedIn(false);
      }
      planLoading();
      q(".bzs-honey").textContent = "\u2026";

      // Plan and balance belong to an account: asked for at once when this browser
      // last saw one signed in, otherwise only after the session says there is one.
      var asked = false;
      function loadNumbers() {
        if (asked) return;
        asked = true;
        getJSON("/api/buzzy/entitlement").then(function (d) {
          if (mine !== seq) return;
          if (d && d.signedOut) { showSignedIn(false); return; }
          if (d && d.ok && d.plan) paintPlan(d);
          else if (d && d.ok && d.local) planElsewhere(String(d.says || ""));
          else planUnavailable();
        });
        getJSON("/api/wallet").then(function (d) {
          if (mine !== seq) return;
          if (d && d.signedOut) { showSignedIn(false); return; }
          q(".bzs-honey").textContent = d && typeof d.balance === "number"
            ? "\u25c8 " + num(d.balance)
            : "Couldn\u2019t load your balance";
        });
      }
      if (cached) loadNumbers();

      getJSON("/api/auth/get-session").then(function (res) {
        if (mine !== seq) return;
        if (res === undefined) { loadNumbers(); return; } // outage: keep the name, try the rest
        var u = res && res.user;
        if (u && (u.name || u.email)) {
          showSignedIn(true);
          paintAccount(u.name || u.email, u.email || "");
          loadNumbers();
        } else {
          showSignedIn(false);
        }
      });
    }

    // ── The mode, on every page: a small sign on the gear's corner, and by name in its panel ──
    // privacy.js holds it and says when it changes. The sign is a picture on the gear, not a button of
    // its own: the gear says it in words and leads to where it is changed.
    var sign = document.createElement("span");
    sign.id = "bzModeSign";
    sign.setAttribute("aria-hidden", "true");
    sign.hidden = true;
    dock.insertBefore(sign, gear.nextSibling);
    function paintMode() {
      var M = window.BeeZillaMode;
      if (!M) return;
      var mode = M.get(), name = M.words(mode).label, line = document.getElementById("bzsMode");
      sign.setAttribute("data-mode", mode);
      sign.innerHTML = M.icon(mode);
      sign.hidden = gear.hidden;
      gear.title = "Settings. Your mode is " + name;
      gear.setAttribute("aria-label", "Settings. Your mode is " + name);
      line.hidden = false;
      line.setAttribute("data-mode", mode);
      line.innerHTML = M.icon(mode);   // privacy.js's own drawing
      line.appendChild(document.createTextNode("You\u2019re on " + name));
      var unsaved = M.unsaved();
      if (unsaved) {
        var more = document.createElement("div");
        more.className = "bzs-muted";
        more.textContent = unsaved;
        line.appendChild(more);
      }
    }
    ["bz:mode-ready", "bz:privacy", "bz:mode-unsaved"].forEach(function (type) { window.addEventListener(type, paintMode); });
    var modeAsked = false;
    function loadMode() {
      if (modeAsked || window.BeeZillaMode) return;
      modeAsked = true;
      var s = document.createElement("script");
      s.src = "/buzzy/privacy.js";   // Talk has a tag of its own, early; it counts once either way
      document.head.appendChild(s);
    }

    dock.syncPage = function () {
      var hide = onSignInPage();
      gear.hidden = hide;
      if (hide) { sign.hidden = true; close(false); }
      else { loadMode(); paintMode(); }
    };
    dock.syncPage();
    micPill(live);
  }

  /**
   * The microphone, while it is on.
   *
   * Listen used to sit in the header and doubled as the "BeeZilla can hear you"
   * light. The page shell keeps Talk's recogniser running while you move between
   * pages, so with Listen gone something still has to say the mic is live: this
   * pill, beside the gear, on every page. It exists only while a voice session
   * does (idle, the corner holds nothing but the gear):
   *   - Listening              · Stop ends the session in one click
   *   - BeeZilla is talking    · Interrupt cuts the reply short and listens again
   *                              (the one-click barge-in the header chip used to
   *                              offer; Talk's own mic button ends the session)
   *   - Mic paused             · after a reload the session waits, ARMED, for the
   *                              next touch anywhere (talk.html) — said, not hidden
   */
  function micPill(live) {
    var label = live.querySelector(".bz-mic-label");
    var cut = live.querySelector("#bzMicCut");
    var stop = live.querySelector("#bzMicStop");
    cut.setAttribute("aria-label", "Interrupt BeeZilla and speak");
    stop.setAttribute("aria-label", "Stop listening");
    function engine() { return window.BeeZillaVoice || null; }
    function paint(st) {
      st = st || (engine() && engine().state ? engine().state() : null);
      var on = !!(st && st.mic);
      var armed = !on && !!(st && st.armed);
      var speaking = on && !!(st && st.speaking);
      live.hidden = !(on || armed);
      live.classList.toggle("paused", armed);
      // Live voice hears you while BeeZilla talks; muted, it hears nobody.
      var muted = on && st.live === "muted";
      label.textContent = muted ? "Muted" : speaking ? "BeeZilla is talking" : on ? (st.live ? "Live" : "Listening") : "Mic paused";
      live.title = muted
        ? "Live voice is on and your microphone is muted. Stop ends it"
        : speaking && st.live
        ? "Talk over BeeZilla any time, or Interrupt. Stop ends live voice"
        : speaking
        ? "Your mic is off while BeeZilla talks. Interrupt to speak now, or Stop to end"
        : on
          ? "BeeZilla can hear you on every page until you press Stop"
          : "Touch the page and BeeZilla listens again";
      cut.hidden = !speaking;
      stop.hidden = !on;
      // The mic marker is a property of the TAB, not of the page: this is the
      // one writer for it, so a soft hop and a start/stop both land here.
      bzTitle.apply();
    }
    // Talk publishes its state here (paintVoice); a page with no engine stays idle.
    window.BeeZillaVoiceChip = { update: paint };
    cut.addEventListener("click", function () {
      if (engine() && engine().interrupt) engine().interrupt();
      paint();
    });
    stop.addEventListener("click", function () {
      if (engine() && engine().stop) engine().stop();
      else { var b = document.getElementById("micBtn"); if (b) b.click(); }
      paint();
    });
    // A session started on Talk before this chrome existed still shows up.
    paint();
    setInterval(function () { paint(); }, 1500);
  }

  // `links` is the one place list, published so the places row can be built from
  // the same array the nav row is built from. Two lists is how rows drift.
  window.BeeZillaChrome = { boot: boot, section: section, syncBleed: applyBleed, links: LINKS };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();

/**
 * The page shell: navigation that does not reload the document.
 *
 * Why: the voice session lives in Talk's JavaScript. Every `/buzzy/*` page was a
 * full document load, so clicking one nav link destroyed the recogniser, the
 * audio context and the half-finished sentence. The fix is not "resume the mic
 * on load" (you still lose what you were saying) but keeping one document alive
 * across navigation:
 *
 *  - Talk's DOM is CACHED, hidden, still attached. Its closures, recogniser and
 *    audio stay valid, so the conversation genuinely continues while you move.
 *  - Other pages are fetched, their scripts executed in order, and rebuilt.
 *
 * It is deliberately small and additive: a hard reload still works, every page
 * still renders on its own, and a browser without `fetch`/`pushState` falls back
 * to ordinary links.
 */
(function () {
  "use strict";
  if (window.BeeZillaShell) return;
  if (!window.fetch || !history.pushState) return;

  // Pages whose DOM must survive navigation, because something live lives in it.
  var KEEP_ALIVE = ["/buzzy/talk"];
  var TALK = "/buzzy/talk";

  // ── The website's header (#bzHead) on every page ─────────────────────────
  // Owner, 2026-11-20: "Bezilla's talk button should always be at the top. There
  // isn't any other place there. Everything lives under there. What you see as a
  // talk area is actually just the header of the entire website… The URL bar and
  // menu of the website lives below the talk area."
  // Talk's header (Talk to BeeZilla, the Idea Board, the search with its QR code and
  // copy button, the row of places) is one element, #bzHead, that this shell keeps for
  // the life of the document above whichever page is showing. A page opened on its own
  // (a link, a reload) fetches Talk once, quietly, for its header; Talk's own page then
  // waits in the cache, as if you had been there and left. The sign-in pages have none.
  function wantsHead(path) {
    var p = String(path || "").replace(/[?#].*$/, "").replace(/\.html$/, "").replace(/\/+$/, "");
    return /^\/buzzy(\/|$)/.test(p) && !/^\/buzzy\/(landing|login|shared|join)$/.test(p);
  }
  function isTalk(key) {
    return /^\/buzzy(\/talk)?$/.test(String(key || "").replace(/[?#].*$/, "").replace(/\.html$/, "").replace(/\/+$/, ""));
  }

  // ── The row of places is LINKS, not a second hand-written list ───────────
  // #bzPlaces used to carry its own seven anchors while nav.js carried the same
  // places in LINKS. Two lists, one order to keep — so they drift. The row is
  // built here from LINKS, but only the entries that belong in this row: the
  // extras (`more: true`) plus Download.
  //
  // NOT talk, library, memory, experts or recipes. Those five are the main places
  // and they already have a home in #bzTabs — Talk is the talk bar, the other four
  // are its tabs. Adding them here would put eleven links beside the six tabs and
  // crowd the phone row. The row is the same eight Talk ships: Hive, Sketch,
  // Orchestrate, Music studio, What BeeZilla can do, Download, Honey, Publish.
  // Which of them are in sight and which wait under More is places.js's to say.
  //
  // Download is included by id, not by a `more` flag: #350 put it in the row on
  // purpose (a person who wants the installer should not open "More" to find it),
  // so LINKS does not mark it `more: true`. The flag alone is not the rule.
  function buildPlacesRow() {
    var row = document.getElementById("bzPlaces");
    if (!row) return;
    var list = row.querySelector("nav.bz-places");
    if (!list) {
      list = document.createElement("nav");
      list.className = "bz-places";
      list.setAttribute("aria-label", "Places");
      row.appendChild(list);
    }
    // LINKS lives in the chrome IIFE above; read it through the one export rather
    // than re-declaring a second list here.
    var links = (window.BeeZillaChrome && window.BeeZillaChrome.links) || [];
    // `places`, not `more`: the Planner and the two settings pages have their own doors
    // (Scheduled, the gear, the account menu). Download is in by id.
    var wanted = links.filter(function (l) { return l.places === true || l.id === "download"; });
    Array.prototype.forEach.call(list.querySelectorAll("a[data-place]"), function (a) {
      var id = a.getAttribute("data-place");
      var keep = wanted.some(function (l) { return l.id === id; });
      if (!keep) list.removeChild(a);
    });
    wanted.forEach(function (l) {
      var a = list.querySelector('a[data-place="' + l.id + '"]');
      if (!a) {
        a = document.createElement("a");
        a.setAttribute("data-place", l.id);
      }
      a.textContent = l.label;
      a.href = l.href;
      // Append in LINKS order: reusing an anchor that is already in the row keeps
      // its old position, so the row would still be whatever the markup shipped.
      list.appendChild(a);
    });
  }
  window.bzBuildPlacesRow = buildPlacesRow;

  // ── Who lights the places row, and when ──────────────────────────────────
  // #bzPlaces belongs to Talk's header, which this shell paints onto every other
  // page — so its "you are here" state must be painted by the thing that paints
  // it, not left to a page script that may not have run yet (or at all). It was
  // left to the markup: the row shipped with Inspiration pre-lit, so on Sketch
  // the yellow underline sat under Inspiration with the sketch tools on screen.
  // Same path→place rule as the nav row (BeeZillaChrome.section), so there is one
  // mapping and one answer. On Talk the open TAB is Talk's own state (the pane you
  // have open), which browse.js owns; this only clears the row off Talk.
  function paintPlacesRow() {
    buildPlacesRow();
    var row = document.getElementById("bzPlaces");
    if (!row) return;
    var chrome = window.BeeZillaChrome;
    // The shell's key, not location.pathname: Music studio rewrites its own address
    // to /buzzy/talk after it opens, so the path would say "Talk" while the studio
    // is what is on screen. browse.js reads the same key (pathNow), so both agree.
    var shell = window.BeeZillaShell;
    var key = shell && shell.currentKey ? shell.currentKey : location.pathname;
    var here = chrome && chrome.section ? chrome.section(key) : "";
    Array.prototype.forEach.call(row.querySelectorAll("a[data-place]"), function (a) {
      var on = a.getAttribute("data-place") === here;
      a.classList.toggle("on", on);
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    if (here === "talk") return;
    Array.prototype.forEach.call(row.querySelectorAll("[data-tab]"), function (b) {
      var mine = b.getAttribute("data-tab") === here;
      b.classList.remove("on");
      b.classList.toggle("here", mine);
      b.setAttribute("aria-selected", "false");
      if (mine) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
      b.tabIndex = mine ? 0 : -1;
    });
  }
  window.bzPaintPlacesRow = paintPlacesRow;

  // ── Two kinds of stylesheet in one document ──────────────────────────────
  // The header is Talk's, and every page under it brings its own styles. A page's
  // stylesheet must never reach into the header (pages style bare `button`, `h2`,
  // `body`), and Talk's must reach nothing but the header while another page shows.
  // Both are done by rewriting each rule once, at zero added specificity, so every
  // sheet cascades exactly as it did on its own page:
  //  - a page's rules gain :not(:where(<the header>)) on the element they style, and
  //    its `body` layout (Sketch's 100vh flex column, Capabilities' side padding) moves
  //    to its own #bzPage, so the header is never squeezed, clipped or inset;
  //  - Talk's rules are copied once with :where(<the header>) on the element they style,
  //    and its html/body/:root rules give the header Talk's fonts, colours and
  //    variables. The copy (#bz-head-css) stays on for every page, Talk included: the
  //    same rules at the same specificity, later in the document, change nothing there.
  // "The header" is #bzHead and what Talk's scripts open over the page for it
  // (.bz-talk-own: the AI key dialog and the like).
  var HEAD_AREA = "#bzHead, #bzHead *, .bz-talk-own, .bz-talk-own *";
  var HEAD_ROOTS = "#bzHead, .bz-talk-own";
  var INHERITED = /^(--|color$|font|line-height$|letter-spacing$|word-spacing$|text-(align|indent|transform|shadow|rendering|underline|decoration-skip)|white-space$|cursor$|visibility$|direction$|quotes$|list-style|caption-side$|border-collapse$|border-spacing$|empty-cells$|tab-size$|hyphens$|word-break$|overflow-wrap$|word-wrap$|-webkit-font-smoothing$|-moz-osx-font-smoothing$|writing-mode$|accent-color$|caret-color$|color-scheme$|-webkit-text-size-adjust$|text-size-adjust$|font-)/i;
  // On a page's <body>, these lay the page itself out: they move to its #bzPage.
  var BODY_LAYOUT = /^(display$|flex|grid|gap$|row-gap$|column-gap$|align-|justify-|place-|height$|min-height$|max-height$|width$|min-width$|max-width$|overflow|overscroll-behavior|padding|position$|inset|top$|left$|right$|bottom$|z-index$|box-sizing$|contain$|isolation$)/i;

  // A selector list split at its own commas (not those inside :is(), [..] or quotes).
  function splitList(text, sep) {
    var out = [], depth = 0, cur = "", q = null;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (q) {
        cur += ch;
        if (ch === "\\") { cur += text.charAt(i + 1); i++; }
        else if (ch === q) q = null;
        continue;
      }
      if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      if (ch === sep && depth === 0) { out.push(cur); cur = ""; continue; }
      cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out.map(function (x) { return x.trim(); }).filter(Boolean);
  }
  // Where the last compound of a complex selector starts ("a > b .c:hover" → at ".c").
  function subjectAt(sel) {
    var depth = 0, q = null, start = 0;
    for (var i = 0; i < sel.length; i++) {
      var ch = sel.charAt(i);
      if (q) { if (ch === "\\") i++; else if (ch === q) q = null; continue; }
      if (ch === '"' || ch === "'") { q = ch; continue; }
      if (ch === "(" || ch === "[") { depth++; continue; }
      if (ch === ")" || ch === "]") { depth--; continue; }
      if (depth === 0 && (ch === " " || ch === ">" || ch === "+" || ch === "~")) start = i + 1;
    }
    return start;
  }
  // Where a trailing pseudo-element starts in that compound (::before, ::placeholder…).
  function pseudoAt(sel, from) {
    var depth = 0, q = null;
    for (var i = from; i < sel.length; i++) {
      var ch = sel.charAt(i);
      if (q) { if (ch === "\\") i++; else if (ch === q) q = null; continue; }
      if (ch === '"' || ch === "'") { q = ch; continue; }
      if (ch === "(" || ch === "[") { depth++; continue; }
      if (ch === ")" || ch === "]") { depth--; continue; }
      if (depth === 0 && ch === ":") {
        if (sel.charAt(i + 1) === ":") return i;
        if (/^:(before|after|first-line|first-letter)(?![\w-])/i.test(sel.slice(i))) return i;
      }
    }
    return -1;
  }
  function onSubject(sel, extra) {
    var at = subjectAt(sel), pe = pseudoAt(sel, at);
    return pe < 0 ? sel + extra : sel.slice(0, pe) + extra + sel.slice(pe);
  }
  function subjectIs(sel, re) { return re.test(sel.slice(subjectAt(sel))); }
  var ROOTISH = /^(html|body|:root)(?![\w-])/i;
  var BODYISH = /^body(?![\w-])/i;
  function decls(style) {
    return splitList(style.cssText || "", ";").map(function (d) {
      var c = d.indexOf(":");
      return c < 0 ? null : { prop: d.slice(0, c).trim().toLowerCase(), text: d };
    }).filter(Boolean);
  }
  function joinDecls(list) { return list.map(function (d) { return d.text; }).join("; "); }
  // One style rule, rewritten. mode "page": kept out of the header; "head": only the header.
  function styleRule(r, mode) {
    var sels = splitList(r.selectorText || "", ",");
    if (!sels.length) return "";
    var all = decls(r.style);
    var out = "";
    if (mode === "page") {
      var plain = [], bodies = [];
      sels.forEach(function (x) { (subjectIs(x, BODYISH) ? bodies : plain).push(x); });
      var guarded = plain.map(function (x) {
        return subjectIs(x, ROOTISH) ? x : onSubject(x, ":not(:where(" + HEAD_AREA + "))");
      });
      if (guarded.length) out += guarded.join(", ") + " { " + r.style.cssText + " }\n";
      if (bodies.length) {
        var keep = all.filter(function (d) { return !BODY_LAYOUT.test(d.prop); });
        var move = all.filter(function (d) { return BODY_LAYOUT.test(d.prop); });
        if (keep.length) out += bodies.join(", ") + " { " + joinDecls(keep) + " }\n";
        if (move.length) out += bodies.map(function (x) { return x + " > #bzPage"; }).join(", ") + " { " + joinDecls(move) + " }\n";
      }
      return out;
    }
    var mine = [], roots = [];
    sels.forEach(function (x) { (subjectIs(x, ROOTISH) ? roots : mine).push(x); });
    if (mine.length) out += mine.map(function (x) { return onSubject(x, ":where(" + HEAD_AREA + ")"); }).join(", ") + " { " + r.style.cssText + " }\n";
    if (roots.length) {
      var inh = all.filter(function (d) { return INHERITED.test(d.prop); });
      if (inh.length) out += roots.map(function (x) { return x + " :where(" + HEAD_ROOTS + ")"; }).join(", ") + " { " + joinDecls(inh) + " }\n";
    }
    return out;
  }
  function rewriteRules(rules, mode) {
    var out = "";
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      var text = r.cssText || "";
      if (r.selectorText !== undefined && r.style) {
        // A nested rule (CSS nesting) is left as written: no page here uses one.
        out += r.cssRules && r.cssRules.length ? text + "\n" : styleRule(r, mode);
      } else if (r.cssRules && /^@(media|supports|container|layer|document)/i.test(text)) {
        var inner = rewriteRules(r.cssRules, mode);
        if (inner) out += text.slice(0, text.indexOf("{")).trim() + " {\n" + inner + "}\n";
      } else {
        out += text + "\n";   // @keyframes, @font-face, @import, @page …
      }
    }
    return out;
  }
  // Parse CSS text without applying it, then rewrite it.
  function rewriteCss(text, mode) {
    var tmp = document.createElement("style");
    tmp.media = "not all";
    tmp.setAttribute("data-bz-parse", "1");
    tmp.textContent = text || "";
    document.head.appendChild(tmp);
    var out = "";
    try { out = tmp.sheet ? rewriteRules(tmp.sheet.cssRules, mode) : ""; } catch (e) { out = ""; }
    tmp.remove();
    return out;
  }
  function sameOrigin(href) {
    try { return new URL(href, location.href).origin === location.origin; } catch (e) { return false; }
  }
  // The text of a <style>, or of a same-origin <link> (fetched; the browser has it).
  function cssTextOf(el) {
    if (el.tagName === "STYLE") return Promise.resolve(el.textContent || "");
    var href = el.getAttribute("href") || "";
    if (!sameOrigin(href)) return Promise.resolve(null);
    return fetch(new URL(href, location.href).href, { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.text() : null; })
      .catch(function () { return null; });
  }

  // A page under the header: each of its stylesheets becomes a <style> that keeps out
  // of the header (a font sheet from another site, nothing to rewrite, stays as is).
  function guardPageStyles(els, key) {
    return Promise.all(els.map(function (el) {
      return cssTextOf(el).then(function (text) {
        if (text === null) return el;
        var st = document.createElement("style");
        st.setAttribute("data-bz-style", key);
        st.setAttribute("data-bz-guarded", "1");
        st.textContent = rewriteCss(text, "page");
        if (el.parentNode) el.parentNode.insertBefore(st, el.nextSibling);
        else document.head.appendChild(st);
        // The original stays in place, switched off for good (and matched to no
        // screen), so the order of the page's sheets is the order it shipped.
        el.setAttribute("data-bz-replaced", "1");
        el.setAttribute("media", "not all");
        try { el.disabled = true; } catch (e) { /* best effort */ }
        return st;
      });
    }));
  }

  // Talk's sheets, copied for the header (#bz-head-css), in the order Talk ships them.
  // Resolves with each sheet's text (null for one from another site).
  var headCssReady = null;
  function buildHeadCss(els) {
    if (headCssReady) return headCssReady;
    headCssReady = Promise.all(els.map(cssTextOf)).then(function (texts) {
      var css = texts.map(function (t) { return t ? rewriteCss(t, "head") : ""; }).join("\n");
      var st = document.getElementById("bz-head-css");
      if (!st) {
        st = document.createElement("style");
        st.id = "bz-head-css";
        document.head.appendChild(st);
      }
      st.textContent = css;
      return texts;
    });
    return headCssReady;
  }
  var cache = Object.create(null); // key -> { el, title, styles }
  var busy = false;
  var pendingNavigation = null;
  // popstate fires AFTER location has changed, so "which page am I stashing?" must
  // come from our own record, never from location.href.
  var currentKey = keyOf(location.href);

  // A hard load ships the page's own <style> tags with NO data-bz-style, so the
  // "only the active page's CSS is enabled" switch never saw them: after soft
  // navigating off Capabilities its `body{padding:0 1.1rem}` stayed live on every
  // following page, and the chrome's negative margin then cancelled padding that
  // page did not have (header x = -18px on Talk — BZ-11 residual). Claim the
  // initial page's stylesheets for its own key so the switch owns them from the
  // first hop. The chrome's stylesheet is never claimed: it must survive every page.
  // The shared look (shapes, icons, the one button, the player) is every page's: it is never taken for
  // one page's own sheet, so it is never copied, rewritten or switched off with that page.
  var SHARED = ["/buzzy/shapes.css", "/buzzy/icons.css", "/buzzy/buttons.css", "/buzzy/player.css"];
  function isShared(el) { return SHARED.indexOf(el.getAttribute("href")) >= 0; }
  function pageSheets(doc) {
    return Array.prototype.filter.call(doc.querySelectorAll('style, link[rel="stylesheet"]'), function (el) { return !isShared(el); });
  }
  var firstSheets = [];
  Array.prototype.forEach.call(
    document.querySelectorAll('head style, head link[rel="stylesheet"]'),
    function (el) {
      if (el.id === "bz-chrome-css" || el.id === "bz-head-css" || isShared(el) || el.hasAttribute("data-bz-style")) return;
      el.setAttribute("data-bz-style", currentKey);
      firstSheets.push(el);
    }
  );

  function keyOf(url) {
    var u = url instanceof URL ? url : new URL(url, location.href);
    return u.pathname.replace(/\/+$/, "") + u.search;
  }
  // The sign-in pages are not part of the shell: they are loaded for real, so the
  // server can send a reader who is already signed in on to Talk. Fetched by the
  // shell, that redirect would be followed and Talk painted under /buzzy/login.
  function isShellPath(u) {
    return (
      u.origin === location.origin &&
      /^\/buzzy(\/|$)/.test(u.pathname) &&
      !/^\/buzzy\/(landing|login)(\.html)?\/?$/.test(u.pathname)
    );
  }
  function keepAlive(key) {
    return KEEP_ALIVE.indexOf(key.replace(/\?.*$/, "")) >= 0;
  }

  function ensurePageWrapper() {
    var page = document.getElementById("bzPage");
    if (!page) {
      page = document.createElement("div");
      page.id = "bzPage";
      var kids = Array.prototype.slice.call(document.body.children);
      kids.forEach(function (k) {
        // The shell's own nodes (DOCUMENT_OWNED, further down: the same list adoptStrays
        // leaves on <body>). Wrapped in here they would be stashed with Talk or deleted
        // with any other page.
        if (DOCUMENT_OWNED.indexOf(k.id) >= 0) return;
        // Talk's own nodes that live on <body> (.bz-talk-own: the drop strip, page-share's
        // back button) sit above the page and must stay there. adoptStrays() already skips
        // them; this one did not, so a full Talk load pulled the strip into #bzPage and it
        // was stashed with the page. Same class, same exemption.
        if (k.classList && k.classList.contains("bz-talk-own")) return;
        if (k.tagName === "HEADER" && k.querySelector("#bzChrome, #bzNav")) return;
        // Scripts stay where they ran; moving them changes nothing but the markup.
        if (k.tagName === "SCRIPT") return;
        page.appendChild(k);
      });
      page.setAttribute("data-bz-path", currentKey);
      var anchor = document.getElementById("bzPageCache");
      document.body.insertBefore(page, anchor && anchor.parentNode === document.body ? anchor : null);
    }
    if (!document.getElementById("bzPageCache")) {
      var c = document.createElement("div");
      c.id = "bzPageCache";
      c.style.display = "none";
      document.body.appendChild(c);
    }
    return page;
  }

  // The page name is one of the title's two inputs; the live-mic marker is the
  // other, and the chrome owns it (window.BeeZillaTitle). This delegates so the
  // two IIFEs cannot each rename the tab.
  function setTitle(t) {
    if (!t) return;
    if (window.BeeZillaTitle) window.BeeZillaTitle.setPage(t);
    else document.title = t;
  }

  function adoptStyles(doc, key) {
    var cachedEntry = cache[key];
    var holder;
    if (doc) {
      holder = Array.prototype.slice.call(document.querySelectorAll('[data-bz-style="' + key + '"]'));
      var fresh = holder.length === 0;
      if (!fresh) {
        if (cachedEntry) cachedEntry.styles = holder;
        holder = null;
        Array.prototype.forEach.call(document.querySelectorAll("[data-bz-style]"), function (el) {
          try { el.disabled = el.getAttribute("data-bz-style") !== key || el.hasAttribute("data-bz-replaced"); } catch (e) { /* nothing to do */ }
        });
        return;
      }
      holder = [];
      pageSheets(doc).forEach(function (el) {
        var mine = el.cloneNode(true);
        mine.setAttribute("data-bz-style", key);
        document.head.appendChild(mine);
        holder.push(mine);
      });
      if (wantsHead(key) && !isTalk(key)) {
        // Under the header: rewritten so nothing here reaches into it. Until the
        // rewrite lands (a moment: the sheets are cached) the originals stand in.
        var originals = holder.slice();
        guardPageStyles(originals, key).then(function (made) {
          made.forEach(function (st) {
            if (originals.indexOf(st) < 0) {
              try { st.disabled = currentKey !== key; } catch (e) { /* best effort */ }
            }
          });
          if (currentKey === key && window.BeeZillaChrome && window.BeeZillaChrome.syncBleed) window.BeeZillaChrome.syncBleed();
        });
      } else if (isTalk(key)) {
        buildHeadCss(holder);
      }
      if (cachedEntry) cachedEntry.styles = holder;
    } else if (cachedEntry && cachedEntry.styles) {
      holder = cachedEntry.styles;
    }
    // Only the active page's stylesheets are enabled. Pages style `body`, `#app`
    // and bare element selectors, so leaving two pages' CSS on at once repaints
    // the current page with the previous one's rules. A sheet that was rewritten
    // for the header (data-bz-replaced) stays off for good.
    Array.prototype.forEach.call(document.querySelectorAll("[data-bz-style]"), function (el) {
      var on = el.getAttribute("data-bz-style") === key && !el.hasAttribute("data-bz-replaced");
      try { el.disabled = !on; } catch (e) { /* link elements on some browsers */ }
    });
    if (holder) {
      holder.forEach(function (el) { if (!el.hasAttribute("data-bz-replaced")) { try { el.disabled = false; } catch (e) { /* nothing to do */ } } });
    }
  }

  // The analytics snippet is served at the end of EVERY page, and analytics belongs to
  // the DOCUMENT, not the page. A soft navigation re-ran it, which appended a second
  // op1.js to a document whose op1.js had already initialised; the second load
  // re-inits onto the first and throws "Cannot read properties of undefined (reading
  // '1')" at op1.js:1:9293 (console, room 14119a: gear > Planner Open, then gear >
  // Cloud Open — a direct load of either page is clean). Dropping it loses nothing:
  // the first load owns the queue, the page-view and window.op. A page's own
  // op('track', …) call is not this tag and is left alone.
  function isAnalyticsTag(s) {
    var src = s.getAttribute("src") || "";
    if (/openpanel\.dev/.test(src)) return true;
    return !src && /typeof window\.op\s*!==\s*['"]function['"]/.test(s.textContent || "");
  }
  function analyticsInstalled() {
    if (document.querySelector('script[src*="openpanel.dev"]')) return true;
    return typeof window.op === "function";
  }

  function runScripts(root, quiet) {
    var scripts = Array.prototype.slice.call(root.querySelectorAll("script"));
    // Talk fetched only for its header on another page is not a visit to Talk: its
    // analytics snippet (a page view) stays out. And a page loaded into a document
    // that already runs analytics adds no second loader.
    if (quiet || analyticsInstalled()) {
      scripts = scripts.filter(function (s) {
        var drop = isAnalyticsTag(s);
        if (drop) s.remove();
        return !drop;
      });
    }
    // One document runs every page's scripts, so a top-level `const` on page B collides
    // with page A's — "Identifier 'QUESTIONS' has already been declared" killed the
    // whole Library script on a soft navigation out of Talk (BZ-16). Each run of
    // CONSECUTIVE inline blocks now executes inside one function scope: the names stay
    // private to that page, cross-block references inside the page still work, and the
    // page's globals can no longer overwrite the cached page's state. <script src>
    // tags keep their own file scope and their position in the order.
    var batch = [];
    function flush() {
      if (!batch.length) return Promise.resolve();
      var src = batch.join("\n;\n");
      batch = [];
      var n = document.createElement("script");
      n.textContent = "(function(){\n" + src + "\n})();";
      document.head.appendChild(n);
      return Promise.resolve();
    }
    return scripts.reduce(function (chain, s) {
      return chain.then(function () {
        if (s.src && /\/buzzy\/nav\.js(\?|$)/.test(s.src)) { s.remove(); return; }
        if (s.src) {
          return flush().then(function () {
            return new Promise(function (resolve) {
              var n = document.createElement("script");
              Array.prototype.forEach.call(s.attributes, function (a) { n.setAttribute(a.name, a.value); });
              n.onload = resolve;
              n.onerror = resolve;
              document.head.appendChild(n);
              s.remove();
            });
          });
        }
        batch.push(s.textContent);
        s.remove();
      });
    }, Promise.resolve()).then(flush);
  }

  // Chrome-owned nodes must not ride in with the page.
  // A hard load calls boot(), which empties the page's <header> and rebuilds it from
  // the chrome; a SOFT load does not (boot() returns early once #bzChrome exists), so
  // the fetched header used to land inside #bzPage as a SECOND header — a duplicate
  // nav row and a second identity link, which is where the visible `Sign in` inside
  // the page came from (BZ-18, and the stray "Sign in" BZ-15 kept reporting). Strip
  // the chrome's parts and keep whatever the page genuinely owns in that header
  // (toolbars, search boxes), so the page does not lose its controls.
  var CHROME_OWNED = [
    "#bzNav", ".bz-navbar", ".bz-brandrow", ".bz-brand", ".brand", ".brand-link",
    "#accountLink", ".account-link", ".account-menu", "#bzDock",
  ].join(",");
  function stripChrome(root) {
    Array.prototype.forEach.call(root.querySelectorAll(CHROME_OWNED), function (n) {
      if (n.closest("#bzChrome")) return; // the live chrome, not the imported copy
      if (n.parentNode) n.parentNode.removeChild(n);
    });
    // Whatever the page kept in its own <header> (a toolbar, a search box) is page
    // content, not chrome: unwrap it into the page so there is exactly one header
    // on the document and the page's controls still render.
    Array.prototype.forEach.call(root.querySelectorAll("header"), function (h) {
      if (h.closest("#bzChrome")) return;
      var p = h.parentNode;
      if (!p) return;
      while (h.firstChild) p.insertBefore(h.firstChild, h);
      p.removeChild(h);
    });
  }

  function buildFromDoc(doc, key) {
    var page = document.createElement("div");
    page.id = "bzPage";
    page.setAttribute("data-bz-path", key);
    Array.prototype.forEach.call(doc.body.children, function (child) {
      if (child.tagName === "SCRIPT" && /\/buzzy\/nav\.js/.test(child.getAttribute("src") || "")) return;
      page.appendChild(document.importNode(child, true));
    });
    stripChrome(page);
    return page;
  }

  function finish(key, title, scrollY) {
    currentKey = key;
    adoptStyles(null, key);
    setTitle(title);
    if (window.BeeZillaChrome) window.BeeZillaChrome.boot();
    paintPlacesRow();
    try { window.dispatchEvent(new CustomEvent("bz:page", { detail: { key: key } })); } catch (e) { /* old browsers */ }
    // Pages that wait for DOMContentLoaded (memory.html) never see it again in a
    // soft navigation; a synthetic event keeps their boot code honest.
    try { document.dispatchEvent(new Event("DOMContentLoaded")); } catch (e) { /* nothing to do */ }
    try { window.scrollTo(0, scrollY || 0); } catch (e) { /* nothing to do */ }
    busy = false;
    if (pendingNavigation) {
      var next = pendingNavigation;
      pendingNavigation = null;
      go(next.href, next.opts);
    }
  }

  function stashCurrent() {
    var page = document.getElementById("bzPage");
    if (!page) return;
    var key = page.getAttribute("data-bz-path") || currentKey;
    if (keepAlive(key)) {
      // The chrome is rebuilt on restore, so the cached copy must not keep a
      // second #bzNav / #accountLink alive: duplicate ids make
      // getElementById return the hidden copy and the visible control "vanish".
      var staleHeader = page.querySelector("header");
      if (staleHeader) staleHeader.remove();
      cache[key] = {
        el: page,
        title: window.BeeZillaTitle ? window.BeeZillaTitle.page : document.title,
        scrollY: window.scrollY,
        styles: Array.prototype.slice.call(document.querySelectorAll('[data-bz-style="' + key + '"]')),
      };
      document.getElementById("bzPageCache").appendChild(page);
      // A stashed page keeps its content (that is what keep-alive is for) but must not
      // keep the id: two elements answering `bzPage` makes getElementById pick whichever
      // is first in document order, which is how a probe sees "a second <main>" and how
      // a page's own code can end up measuring the hidden copy. restore() puts it back.
      page.removeAttribute("id");
    } else {
      if (page.parentNode) page.parentNode.removeChild(page);
    }
  }

  // What a page's own scripts hang directly on <body> belongs to that page, not to the
  // document: Talk's back-to-top button (browse.js), the Inspiration viewer and its
  // minimised pill, the share sheet, a Recipes backdrop. Left on <body>, those nodes
  // outlived their page AND its stylesheet (a page's CSS is switched off with it), so
  // every later page drew them unstyled. Talk's back-to-top chevron became a black
  // "half a diamond" the width of the window, and as a flex item of Sketch's 100vh
  // body it squeezed the drawing area to 0px: no board, nothing to draw on, only the
  // colour swatch showing above it (owner report, 19 Nov 2026: open Sketch, go to
  // Talk, come back). Leaving a page now takes them along, so a kept-alive page
  // (Talk) gets them back on restore and every other page drops them with its DOM.
  // Left on <body>: the shell's own nodes, the chrome (its header, the settings dock,
  // the Feedback panel), BeeZilla's step-by-step card (pilot.js styles itself and
  // follows its own "go" steps across pages), and tags that draw nothing. Talk's header
  // PLACEHOLDER (#bzHeadSoon) is shell-owned chrome too: a page that navigates again
  // while the header fetch is in flight (Music studio's direct load soft-hops to its
  // own ?job= address) would otherwise have adoptStrays sweep it into the stashed page,
  // the arriving header would replace the DETACHED node, and Talk's flushed scripts
  // would die on the #chatSend that never reached the live document.
  var DOCUMENT_OWNED = ["bzPage", "bzPageCache", "bzDock", "bzFeedback", "bzHead", "bzHeadSoon", "bzTip", "bzAgents", "bzAgentsTab", "bzAgentsModal", "bzAgentPanel", "bzCoWindow", "bzHive"];
  function adoptStrays(page) {
    if (!page) return;
    Array.prototype.slice.call(document.body.children).forEach(function (n) {
      if (n === page || DOCUMENT_OWNED.indexOf(n.id) >= 0) return;
      if (/^(HEADER|SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT|META)$/.test(n.tagName)) return;
      if (n.classList && (n.classList.contains("bz-pilot") || n.classList.contains("bz-talk-own"))) return;
      page.appendChild(n);
    });
  }

  function restore(key) {
    var entry = cache[key];
    var page = entry.el;
    document.getElementById("bzPageCache").removeChild(page);
    page.id = "bzPage";
    document.body.insertBefore(page, document.getElementById("bzPageCache"));
    finish(key, entry.title, entry.scrollY);
  }

  function handTalk(params) {
    var job = params && params.get ? params.get("job") : null;
    if (job && window.BeeZillaTalk && window.BeeZillaTalk.openJob) window.BeeZillaTalk.openJob(job);
    // /buzzy/talk?agent=<id>: Talk as one of the person's Zilla agents (agents.js).
    var agent = params && params.get ? params.get("agent") : null;
    if (agent && window.BeeZillaAgents && window.BeeZillaAgents.open) window.BeeZillaAgents.open(agent);
    // /buzzy/talk?ask=<id>: "Talk about it", from a question BeeZilla asked (ask-bar.js).
    var ask = params && params.get ? params.get("ask") : null;
    if (ask && window.BeeZillaAsk) window.BeeZillaAsk.talk(ask);
    // /buzzy/talk?recipe=<id>: that recipe of theirs under Recipes, unfolded to read (browse.js).
    var recipe = params && params.get ? params.get("recipe") : null;
    if (recipe && window.bzShowRecipe) window.bzShowRecipe(recipe);
  }

  function go(href, opts) {
    opts = opts || {};
    var url;
    try { url = new URL(href, location.href); } catch (e) { return Promise.resolve(); }
    if (!isShellPath(url)) { location.href = url.href; return Promise.resolve(); }
    var key = keyOf(url);
    // Talk is one page, kept for good once it is here (its header is on every page): an
    // address of Talk's with a ?job= goes to the kept Talk and hands it the job, never to
    // a second copy of Talk running its scripts over the same header.
    var talkAsk = null;
    if (isTalk(url.pathname) && key !== TALK && (cache[TALK] || headLoading || isTalk(currentKey))) {
      talkAsk = url.searchParams;
      url = new URL(TALK, location.href);
      key = TALK;
    }
    // The page already showing. Not location.href: Back and Forward call this after the
    // address has already changed, and comparing with it swapped the address but never
    // the page.
    if (busy) { pendingNavigation = { href: href, opts: opts }; return Promise.resolve(); }
    if (key === currentKey) {
      // Its #part may be another one: "Read it" in Talk's bar on the Hive page itself did nothing at all.
      if (url.hash && opts.push !== false) {
        // The browser goes there, and says so ("hashchange") to a page that fills the part in itself.
        if (url.hash !== location.hash) location.hash = url.hash;
        else try { window.dispatchEvent(new Event("hashchange")); } catch (_) { /* it is there already */ }
      }
      handTalk(talkAsk);
      return Promise.resolve();
    }
    busy = true;

    ensurePageWrapper();
    var target = document.getElementById("bzPage");
    if (target) target.setAttribute("data-bz-path", currentKey);
    adoptStrays(target);
    stashCurrent();
    currentKey = key;
    // Default is to push; only popstate passes push:false (history already moved).
    // With its #part, so a page that is filled in later can go to the part that was asked for (privacy-page.js).
    if (opts.push !== false) history.pushState({ bzShell: key }, "", url.pathname + url.search + url.hash);

    function show() {
      if (cache[key]) { restore(key); handTalk(talkAsk); return Promise.resolve(); }
      return fetch(url.href, { credentials: "same-origin", headers: { "x-bz-shell": "1" } })
        .then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.text();
        })
        .then(function (html) {
          var doc = new DOMParser().parseFromString(html, "text/html");
          var page = buildFromDoc(doc, key);
          var head = page.querySelector("#bzHead");
          if (head) {
            var have = document.getElementById("bzHead");
            if (have) head.remove();
            else document.body.insertBefore(head, document.getElementById("bzPage") || document.getElementById("bzPageCache"));
          }
          document.body.insertBefore(page, document.getElementById("bzPageCache"));
          adoptStyles(doc, key);
          return runScripts(page).then(function () {
            finish(key, doc.title, 0);
            // Set here only if the header never came and Talk had to be loaded after all.
            handTalk(talkAsk);
          });
        })
        .catch(function () {
          // A shell that cannot fetch must not trap the user: fall back to a real
          // navigation, which is the old behaviour and always works.
          busy = false;
          if (pendingNavigation) {
            var next = pendingNavigation;
            pendingNavigation = null;
            return go(next.href, next.opts);
          }
          location.href = url.href;
        });
    }
    // Talk is on its way with the header (ensureHead): wait for that copy. Fetching another
    // would run Talk's scripts a second time over the same header. With something to hand
    // it (?job=), wait for those scripts too: until they have run, nothing can take it.
    return key === TALK && headLoading && (!cache[TALK] || talkAsk) ? headLoading.then(show) : show();
  }

  // The bee (the logo, top left) is home: the top page, which is Talk, scrolled to the
  // top with the Idea Board folded away and Inspiration under the row. Owner, 2026-11-21:
  // "when you click the bee itself, like the Beezilla logo, it should bring you back to
  // the top page with the thing folded away." Going to Talk is not enough: from Talk
  // itself the link went nowhere, and from another page it brought Talk back exactly as
  // it was left (the board still open). Talk lends the two hooks, so the sign-in pages
  // (no header, no board) just follow the link.
  function goHome() {
    return Promise.resolve(go(TALK)).then(function () {
      try { if (window.bzFoldBoard) window.bzFoldBoard(); } catch (e) { /* best effort */ }
      try { if (window.bzBrowseHome) window.bzBrowseHome(); } catch (e) { /* best effort */ }
      try { window.scrollTo(0, 0); } catch (e) { /* best effort */ }
    });
  }

  document.addEventListener(
    "click",
    function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
      if (!a) return;
      // The identity chip is a dropdown trigger, not a page link. The shell used to
      // soft-navigate on it before the chrome's own click handler could toggle the
      // menu, so clicking your name took you to /buzzy/profile and no menu ever showed.
      if (a.id === "accountLink") return;
      if (a.hasAttribute("data-bz-home") && document.getElementById("bzHead")) {
        e.preventDefault();
        goHome();
        return;
      }
      if (a.target && a.target !== "_self") return;
      if (a.hasAttribute("download")) return;
      var href = a.getAttribute("href");
      if (!href || href.charAt(0) === "#") return;
      var url;
      try { url = new URL(href, location.href); } catch (err) { return; }
      if (!isShellPath(url)) return;
      e.preventDefault();
      go(url.href);
    },
    true
  );

  window.addEventListener("popstate", function () {
    go(location.href, { push: false });
  });

  // A page opened on its own gets the header: Talk is fetched once, quietly. Its
  // header goes above the page, its own page into the cache (as if you had been to
  // Talk and left), and its scripts run, so talking works from here. Until it is in,
  // a placeholder holds its place so the page doesn't jump far when it arrives.
  var headLoading = null;
  function placeholder() {
    var ph = document.createElement("div");
    ph.id = "bzHeadSoon";
    ph.setAttribute("aria-hidden", "true");
    ph.style.cssText = "box-sizing:border-box;padding:4px 24px 10px;display:flex;flex-direction:column;gap:18px";
    var bar = "border-radius:999px;background:#141414;border:1px solid #232323";
    ph.innerHTML =
      '<div style="height:66px;' + bar + '"></div>' +
      '<div style="height:56px;margin-right:80px;' + bar + '"></div>' +
      '<div style="height:44px;margin:0 80px 0 10px;border-bottom:1px solid #1e1e1e"></div>';
    return ph;
  }
  function ensureHead() {
    if (document.getElementById("bzHead") || !wantsHead(location.pathname) || isTalk(currentKey)) return Promise.resolve();
    if (headLoading) return headLoading;
    // Above whichever page is showing. Never a new wrapper here: a page may be on its
    // way in (Music studio hops to its own ?job= address as it opens), and a second
    // #bzPage would be mistaken for the page from then on.
    var ph = placeholder();
    var anchor = document.getElementById("bzPage") || document.getElementById("bzPageCache");
    document.body.insertBefore(ph, anchor && anchor.parentNode === document.body ? anchor : null);
    headLoading = fetch(TALK, { credentials: "same-origin", headers: { "x-bz-shell": "1" } })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, "text/html");
        var talk = buildFromDoc(doc, TALK);
        var head = talk.querySelector("#bzHead");
        if (!head) throw new Error("no header in Talk");
        // Talk's sheets: in the document but off (its page isn't showing), plus the
        // copy that styles only the header, which is ready before the header shows.
        var found = pageSheets(doc);
        return buildHeadCss(found).then(function (texts) {
          // Talk's own sheets wait, switched off, for the day you open Talk: as <style>
          // text where it was read here, so that day nothing flashes while it loads.
          var sheets = found.map(function (el, i) {
            var mine;
            if (texts && typeof texts[i] === "string") {
              mine = document.createElement("style");
              mine.textContent = texts[i];
            } else {
              mine = el.cloneNode(true);
            }
            mine.setAttribute("data-bz-style", TALK);
            document.head.appendChild(mine);
            try { mine.disabled = true; } catch (e) { /* best effort */ }
            return mine;
          });
          if (document.getElementById("bzHead")) { ph.remove(); return; }
          ph.parentNode.replaceChild(head, ph);
          // The row is in the document now: light the place this address is before
          // a single page script runs, so there is never a frame where Inspiration
          // claims to be the open place on Sketch.
          paintPlacesRow();
          talk.removeAttribute("id");
          document.getElementById("bzPageCache").appendChild(talk);
          cache[TALK] = { el: talk, title: doc.title, scrollY: 0, styles: sheets };
          document.documentElement.classList.add("bz-has-head");
          return runScripts(talk, true).then(function () {
            try { window.dispatchEvent(new CustomEvent("bz:page", { detail: { key: currentKey } })); } catch (e) { /* old browsers */ }
          });
        });
      })
      .catch(function () {
        // No header this time (offline, signed out of a private page): the page itself
        // still works, as it always did.
        if (ph.parentNode) ph.remove();
      })
      .then(function () { headLoading = null; }); // in or not: nothing is on its way now
    return headLoading;
  }

  if (wantsHead(location.pathname)) {
    if (isTalk(currentKey)) {
      // Talk opened directly: its header is in its own markup; copy its sheets for it.
      ensurePageWrapper();
      buildHeadCss(firstSheets);
      // Build the row now: on a soft navigation finish() paints it, but a direct
      // load of Talk never goes through finish().
      paintPlacesRow();
    } else {
      // Another page opened directly: its sheets keep out of the header, then the
      // header is fetched.
      ensurePageWrapper();
      var settle = function () {
        // The page's own side padding now sits on its #bzPage: the bar re-measures.
        if (window.BeeZillaChrome && window.BeeZillaChrome.syncBleed) window.BeeZillaChrome.syncBleed();
        ensureHead();
      };
      guardPageStyles(firstSheets, currentKey).then(settle, settle);
    }
  }

  window.BeeZillaShell = { go: go, cache: cache, get busy() { return busy; }, get currentKey() { return currentKey; } };
})();

/**
 * Tooltips you can read (owner, 2026-11-20): "my mouse blocks the tooltip. Make the
 * tooltip larger when I hover over it, and move it away from the item itself so that
 * I can see it, rather than my own mouse blocking."
 *
 * Every `title` on the site shows as this tooltip instead of the browser's small one,
 * which sits right under the pointer: 15px type on a dark card, placed beside the thing
 * you point at with a clear gap. Tools down the left edge get theirs on the right;
 * everything else gets it above, or to the right, or (with room for the pointer) below.
 * It shows after a short pause, for keyboard focus too, and goes on leave, a press, a
 * scroll or Escape. While the pointer is on a thing its title waits in data-bz-tip (so
 * the browser's own tooltip can't show), then goes back.
 */
(function () {
  "use strict";
  if (window.BeeZillaTips) return;
  var GAP = 14;
  var tip = null, owner = null, timer = 0;

  function box() {
    if (tip && tip.isConnected) return tip;
    tip = document.createElement("div");
    tip.id = "bzTip";
    tip.setAttribute("role", "tooltip");
    tip.hidden = true;
    document.body.appendChild(tip);
    return tip;
  }
  function text(el) { return (el.getAttribute("data-bz-tip") || el.getAttribute("title") || "").trim(); }
  function holder(t) {
    var el = t && t.nodeType === 1 ? t : t && t.parentElement;
    if (!el || !el.closest) return null;
    var h = el.closest("[title], [data-bz-tip]");
    if (!h || h === document.documentElement || h === document.body || h.tagName === "IFRAME") return null;
    return text(h) ? h : null;
  }
  function take(el) {
    var t = el.getAttribute("title");
    if (!t) return;
    el.setAttribute("data-bz-tip", t);
    el.removeAttribute("title");
    if (!el.hasAttribute("aria-label") && !el.hasAttribute("aria-description")) {
      el.setAttribute("aria-description", t);
      el.setAttribute("data-bz-tip-desc", "1");
    }
  }
  function giveBack(el) {
    if (!el) return;
    var t = el.getAttribute("data-bz-tip");
    // A script that set a new title meanwhile wins; otherwise the title comes back.
    if (t && !el.hasAttribute("title")) el.setAttribute("title", t);
    el.removeAttribute("data-bz-tip");
    if (el.getAttribute("data-bz-tip-desc")) { el.removeAttribute("aria-description"); el.removeAttribute("data-bz-tip-desc"); }
  }
  function hide() {
    clearTimeout(timer);
    if (tip) tip.hidden = true;
    giveBack(owner);
    owner = null;
  }
  function place(el) {
    var t = box();
    var words = text(el);
    if (!words || !el.isConnected) { hide(); return; }
    t.textContent = words;
    t.style.visibility = "hidden";
    t.hidden = false;
    var r = el.getBoundingClientRect();
    var vw = document.documentElement.clientWidth || window.innerWidth;
    var vh = window.innerHeight;
    var w = t.offsetWidth, h = t.offsetHeight;
    var x, y;
    var roomRight = r.right + GAP + w <= vw - 8;
    var roomAbove = r.top - GAP - h >= 8;
    if (r.left < 140 && r.width <= 72 && roomRight) {
      // A tool in a column on the left: the tooltip sits to its right.
      x = r.right + GAP; y = r.top + r.height / 2 - h / 2;
    } else if (roomAbove) {
      x = r.left + r.width / 2 - w / 2; y = r.top - GAP - h;
    } else if (roomRight) {
      x = r.right + GAP; y = r.top + r.height / 2 - h / 2;
    } else {
      // Below, far enough down that the pointer's own arrow can't cover it.
      x = r.left + r.width / 2 - w / 2; y = r.bottom + GAP + 18;
    }
    x = Math.max(8, Math.min(x, vw - w - 8));
    y = Math.max(8, Math.min(y, vh - h - 8));
    t.style.left = Math.round(x) + "px";
    t.style.top = Math.round(y) + "px";
    t.style.visibility = "";
  }
  // Has a real user action happened this page load? Phantom focus on load (focus restoration,
  // or a script focus call) must not open a tooltip; a keypress or tap always precedes real focus.
  var userActed = false;
  function markActed() { userActed = true; }
  var narrow = window.matchMedia("(max-width: 700px)"); // the phone breakpoint agents.js uses
  // A tooltip is a hovering-pointer affordance. A touch screen has no hover state to enter,
  // and a narrow viewport is a phone: on either, the pointerover around a load or a tap is
  // never a real hover (QA, msg 18811).
  var hoverCapable = window.matchMedia("(hover: hover)");
  // Real pointer displacement this load. Chrome also fires a phantom pointerover at load —
  // the page rendering under a stationary cursor — with movement 0 and no pointermove behind
  // it (probe-bztip-phantom.mjs). A real hover gesture always moves the pointer, so the
  // show-time gate in start() tells the two apart; it runs after the delay, so a boundary
  // pointerover that lands ahead of its own pointermove still gets its tooltip.
  var pointerMoved = false;
  var lastMoveX = null, lastMoveY = null;
  document.addEventListener("pointermove", function (e) {
    if (pointerMoved) return;
    if (e.movementX || e.movementY) { pointerMoved = true; return; }
    // movementX/Y is not populated everywhere; displacement between moves is.
    if (lastMoveX !== null && (e.clientX !== lastMoveX || e.clientY !== lastMoveY)) pointerMoved = true;
    lastMoveX = e.clientX; lastMoveY = e.clientY;
  }, { capture: true, passive: true });
  document.addEventListener("keydown", markActed, true);
  document.addEventListener("pointerdown", markActed, true);
  document.addEventListener("touchstart", markActed, { capture: true, passive: true });

  function start(el, wait) {
    if (owner === el) return;
    hide();
    owner = el;
    take(el);
    timer = setTimeout(function () {
      if (owner !== el) return;
      // Phantom-pointer gate (QA, msg 18811): by show time a real hover has moved the
      // pointer and a keyboard arrival has set userActed. A load-time phantom has
      // neither — give the title back and show nothing.
      if (!userActed && !pointerMoved) { hide(); return; }
      place(el);
    }, wait);
  }

  document.addEventListener("pointerover", function (e) {
    if (e.pointerType && e.pointerType !== "mouse") return;
    // Phones and touch screens get no pointer tooltip (QA, msg 18811): the pointerover
    // there is a tap's pre-event or a load-time phantom, never a hover.
    if (narrow.matches || !hoverCapable.matches) return;
    var el = holder(e.target);
    if (!el) { if (owner && !owner.contains(e.target)) hide(); return; }
    start(el, 380);
  }, true);
  document.addEventListener("pointerout", function (e) {
    if (!owner) return;
    var to = e.relatedTarget;
    if (to && owner.contains(to)) return;
    hide();
  }, true);
  document.addEventListener("focusin", function (e) {
    var el = holder(e.target);
    if (!el || el !== e.target) return;
    // A fresh load can receive focus with no human behind it (focus restoration, or a script
    // focus call), and Chrome counts that as :focus-visible — the agents tooltip used to pop
    // over the nav on phones with no hover, tap or keypress (QA, msg 18726). A real keyboard
    // user always arrives via keydown first, and a narrow viewport is a phone: no tooltip there.
    if (!userActed || narrow.matches) return;
    var visible = false;
    try { visible = el.matches(":focus-visible"); } catch (_) { visible = false; }
    if (visible) start(el, 120);
  }, true);
  document.addEventListener("focusout", function (e) { if (owner && e.target === owner) hide(); }, true);
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") hide(); }, true);
  window.addEventListener("scroll", function () { if (owner) hide(); }, true);
  window.addEventListener("blur", hide);

  window.BeeZillaTips = { hide: hide };
})();

/**
 * The Zilla agents (agents.js + agents.css): a strip of helpers down the left of every
 * page that has the website's header, opened into a sidebar with names and jobs. It is
 * loaded here, once, so the pages that already carry this file get it without a change.
 * It checks for itself that the page wants it and that someone is signed in.
 */
(function () {
  "use strict";
  if (window.BeeZillaAgents || document.getElementById("bzAgentsJs")) return;
  var css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/buzzy/agents.css";
  css.id = "bzAgentsCss";
  (document.head || document.documentElement).appendChild(css);
  var js = document.createElement("script");
  js.id = "bzAgentsJs";
  js.src = "/buzzy/agents.js";
  js.defer = true;
  (document.head || document.documentElement).appendChild(js);
})();

/**
 * BeeZilla asks (ask-bar.js + ask-bar.css, issue #874): one question at a time, in a bar at the very top of
 * every page with the website's header. It waits for that header and decides itself when a page is no place
 * for a question.
 */
(function () {
  "use strict";
  if (window.BeeZillaAsk || document.getElementById("bzAskJs")) return;
  var css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/buzzy/ask-bar.css";
  css.id = "bzAskCss";
  (document.head || document.documentElement).appendChild(css);
  var js = document.createElement("script");
  js.id = "bzAskJs";
  js.src = "/buzzy/ask-bar.js";
  js.defer = true;
  (document.head || document.documentElement).appendChild(js);
})();
