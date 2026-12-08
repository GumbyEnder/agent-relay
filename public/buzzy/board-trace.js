/**
 * The "How it works" box: what one command really did, drawn small on the Idea Board.
 *
 * Owner, 2026-12-08 (docs/decisions/see-how-it-works.md): "whenever you use Bzilla … it shows the
 * orchestration behind that command in real time in a small box. Make it so that you have to zoom
 * in quite a bit to understand and cover it … You would also see the inference flowing in and which
 * model it is … a blue striped line that flows in an animated way … when you hover over it, it
 * would say Grok 4.7 or something … The idea is to teach people how what happens in the background
 * works."
 *
 * whiteboard.js owns the card (where it sits, saving it, its line to the Chat card, ‹ › between
 * commands). This file keeps the box's data and draws inside it:
 *   - the steps in the order the turn took them (the server reports each one as it happens:
 *     src/lib/buzzy/turnTrace.ts), left to right and on down, Chat first and "Sent to chat" last;
 *   - under each step, the tools it used and what it gave them;
 *   - along the top, every model the turn called, cloud or this computer, with a blue striped line
 *     flowing from the model into the step it answered for (fast while it answers, slow after);
 *   - pointing at anything says what it is: the model, who made it, who served it, where, how long,
 *     how many tokens.
 * The drawing is an SVG in its own units, so it stays sharp at any zoom: at 100% it reads as a
 * picture of the work, and zoomed in (the board goes to 800%) every line can be read.
 *
 * window.BeeZillaTrace = { parse, text, add, draw, turnAt, summary, words }
 */
(function () {
  "use strict";

  var SVGNS = "http://www.w3.org/2000/svg";
  // The drawing's own units. The card shows it about 0.47x, so an 8-unit label is under 4px at
  // 100% and 30px at 800%: a picture until you zoom in, words when you do.
  var COLS = 4, BW = 118, BH = 40, GX = 22, GY = 26, PAD = 12, TOOL_H = 14, PILL_H = 26;
  var WIDTH = PAD * 2 + COLS * BW + (COLS - 1) * GX;
  var TURNS_KEPT = 12, EVENTS_KEPT = 140;
  // What one card may hold (whiteboards.ts TRACE_TEXT_MAX is a little more).
  var TEXT_MAX = 46000;

  function clip(s, n) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n); }
  function num(v) { return typeof v === "number" && isFinite(v); }

  // ── The box's data: the last commands, each with its events ───────────────────
  // Kept on the card as JSON text in `trace` (short keys: a board holds 1 MB in all).
  //   { v: 1, i: <the command shown, -1 = the newest>, t: [ { id, q, at, e: [event…] } ] }
  var KIND_IN = { chat: "c", step: "s", tool: "t", model: "m", output: "o" };

  function compact(ev) {
    var o = {
      id: clip(ev.id, 12),
      k: KIND_IN[ev.kind] || "s",
      l: clip(ev.label, 60),
      s: ev.state === "running" ? "r" : ev.state === "failed" ? "f" : "d",
      t: Math.max(0, Math.round(Number(ev.at) || 0)),
    };
    if (ev.detail) o.d = clip(ev.detail, 300);
    if (ev.after) o.a = clip(ev.after, 12);
    if (ev.under) o.u = clip(ev.under, 12);
    if (ev.into) o.n = clip(ev.into, 12);
    if (ev.ms != null && num(Number(ev.ms))) o.ms = Math.max(0, Math.round(Number(ev.ms)));
    if (ev.model) o.m = clip(ev.model, 120);
    if (ev.served) o.sv = clip(ev.served, 120);
    if (ev.provider) o.p = clip(ev.provider, 80);
    if (ev.where === "local") o.w = "l"; else if (ev.where === "cloud") o.w = "c";
    if (ev.purpose) o.pu = clip(ev.purpose, 60);
    if (ev.stream) o.st = 1;
    if (ev.tokensIn != null && num(Number(ev.tokensIn))) o.ti = Math.round(Number(ev.tokensIn));
    if (ev.tokensOut != null && num(Number(ev.tokensOut))) o.to = Math.round(Number(ev.tokensOut));
    return o;
  }

  function parse(text) {
    var d = null;
    try { d = JSON.parse(text || "null"); } catch { d = null; }
    if (!d || typeof d !== "object" || !Array.isArray(d.t)) return { v: 1, i: -1, t: [] };
    var t = d.t.filter(function (x) { return x && typeof x === "object" && x.id && Array.isArray(x.e); }).slice(-TURNS_KEPT);
    return { v: 1, i: num(d.i) ? Math.round(d.i) : -1, t: t };
  }

  /** The data as the card keeps it, inside what a card may hold: the oldest commands go first. */
  function text(data) {
    var cut = Math.max(0, data.t.length - TURNS_KEPT);
    var keep = { v: 1, i: data.i < 0 ? -1 : data.i - cut, t: data.t.slice(-TURNS_KEPT) };
    if (data.i >= 0 && keep.i < 0) keep.i = 0;
    var s = JSON.stringify(keep);
    while (s.length > TEXT_MAX && keep.t.length > 1) {
      // The oldest command goes; the one being looked at stays the one being looked at.
      keep.t.shift();
      if (keep.i > 0) keep.i -= 1;
      else if (keep.i === 0) keep.i = -1;
      s = JSON.stringify(keep);
    }
    // One command alone too big (a browser job of a hundred actions): its details go, its shape stays.
    if (s.length > TEXT_MAX && keep.t.length) {
      keep.t[0].e.forEach(function (e) { if (e.d) e.d = e.d.slice(0, 60); });
      s = JSON.stringify(keep);
    }
    data.t = keep.t;
    data.i = keep.i;
    return s;
  }

  /** The words of the command, from the Chat event ("Typed · 23 chars · “what's the weather”"). */
  function words(ev) {
    var m = /“([\s\S]*)”/.exec(String((ev && ev.detail) || ""));
    return clip(m ? m[1] : "", 120);
  }

  /**
   * One event from the turn goes into the box. A new turn starts a new command (the box shows it);
   * the same event id again replaces what was there (running → done).
   */
  function add(data, ev) {
    if (!ev || !ev.turn || !ev.id) return null;
    var turnId = clip(ev.turn, 24);
    var turn = null;
    for (var i = 0; i < data.t.length; i++) if (data.t[i].id === turnId) turn = data.t[i];
    if (!turn) {
      turn = { id: turnId, q: "", at: new Date().toISOString(), e: [] };
      data.t.push(turn);
      while (data.t.length > TURNS_KEPT) data.t.shift();
      data.i = -1;            // a new command: the box shows it as it happens
    }
    if (ev.kind === "chat" && !turn.q) turn.q = words(ev);
    var ce = compact(ev);
    for (var j = 0; j < turn.e.length; j++) {
      if (turn.e[j].id === ce.id) { turn.e[j] = ce; return turn; }
    }
    // Full: the oldest finished tool gives way, so the last steps (and "Sent to chat") always show.
    if (turn.e.length >= EVENTS_KEPT) {
      var drop = -1;
      for (var k = 0; k < turn.e.length && drop < 0; k++) if (turn.e[k].k === "t" && turn.e[k].s !== "r") drop = k;
      if (drop < 0 || ce.k === "t") return turn;
      turn.e.splice(drop, 1);
    }
    turn.e.push(ce);
    return turn;
  }

  function turnAt(data) {
    if (!data.t.length) return null;
    var i = data.i < 0 || data.i >= data.t.length ? data.t.length - 1 : data.i;
    return data.t[i];
  }

  // ── Models, in words ─────────────────────────────────────────────────────────
  var MAKERS = {
    "x-ai": "xAI", xai: "xAI", google: "Google", openai: "OpenAI", anthropic: "Anthropic", "meta-llama": "Meta",
    meta: "Meta", qwen: "Alibaba (Qwen)", deepseek: "DeepSeek", "deepseek-ai": "DeepSeek", mistralai: "Mistral",
    "z-ai": "Z.ai", "zai-org": "Z.ai", moonshotai: "Moonshot (Kimi)", nousresearch: "Nous Research",
    microsoft: "Microsoft", amazon: "Amazon", cohere: "Cohere", minimax: "MiniMax", "browser-use": "Browser Use",
  };
  var MAKER_WORDS = [
    [/grok/i, "xAI"], [/\bgpt|^o\d|\/o\d/i, "OpenAI"], [/claude/i, "Anthropic"], [/gemini|gemma/i, "Google"],
    [/llama/i, "Meta"], [/qwen/i, "Alibaba (Qwen)"], [/glm/i, "Z.ai"], [/kimi/i, "Moonshot (Kimi)"],
    [/hermes/i, "Nous Research"], [/mistral|mixtral/i, "Mistral"], [/deepseek/i, "DeepSeek"],
  ];
  function makerOf(model) {
    var id = String(model || "");
    var pre = id.indexOf("/") > 0 ? id.slice(0, id.indexOf("/")).toLowerCase() : "";
    if (pre && MAKERS[pre]) return MAKERS[pre];
    for (var i = 0; i < MAKER_WORDS.length; i++) if (MAKER_WORDS[i][0].test(id)) return MAKER_WORDS[i][1];
    return "";
  }
  /** "z-ai/glm-5.3-flash" → "glm-5.3-flash": the model's own name, without its maker's folder. */
  function shortModel(model) {
    var id = String(model || "model");
    var name = id.slice(id.lastIndexOf("/") + 1) || id;
    return name.replace(/:latest$/, "");
  }
  function whereWords(w) { return w === "l" ? "on this computer" : "in the cloud"; }
  function secs(ms) {
    if (!num(ms)) return "";
    return ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " s";
  }
  function n(v) { return Math.round(v).toLocaleString("en-US"); }

  // ── Shape of one command ─────────────────────────────────────────────────────
  function shape(turn) {
    var steps = [], tools = {}, calls = [], byId = {};
    (turn ? turn.e : []).forEach(function (e) {
      byId[e.id] = e;
      if (e.k === "t") (tools[e.u || ""] = tools[e.u || ""] || []).push(e);
      else if (e.k === "m") calls.push(e);
      else steps.push(e);
    });
    // Models: one pill per model and who serves it, in the order they were first called.
    var models = [], seen = {};
    calls.forEach(function (e) {
      var key = (e.m || e.l) + "|" + (e.p || "") + "|" + (e.w || "");
      if (!seen[key]) { seen[key] = { key: key, model: e.m || e.l, p: e.p || "", w: e.w || "c", calls: [] }; models.push(seen[key]); }
      seen[key].calls.push(e);
    });
    return { steps: steps, tools: tools, calls: calls, models: models, byId: byId };
  }

  function layout(sh) {
    var pos = {};
    var pillRows = sh.models.length ? Math.ceil(sh.models.length / COLS) : 0;
    sh.models.forEach(function (m, i) {
      m.x = PAD + (i % COLS) * (BW + GX);
      m.y = PAD + Math.floor(i / COLS) * (PILL_H + 8);
    });
    var y = PAD + (pillRows ? pillRows * (PILL_H + 8) + 26 : 0);
    for (var r = 0; r * COLS < sh.steps.length; r++) {
      var row = sh.steps.slice(r * COLS, r * COLS + COLS);
      var most = 0;
      row.forEach(function (s) { most = Math.max(most, (sh.tools[s.id] || []).length); });
      row.forEach(function (s, c) { pos[s.id] = { x: PAD + c * (BW + GX), y: y, row: r, col: c }; });
      y += BH + (most ? most * (TOOL_H + 3) + 3 : 0) + GY;
    }
    return { pos: pos, width: WIDTH, height: Math.max(y - GY + PAD, 90) };
  }

  // ── Drawing ──────────────────────────────────────────────────────────────────
  function svgEl(tag, attrs, parent) {
    var e = document.createElementNS(SVGNS, tag);
    if (attrs) for (var k in attrs) if (attrs[k] != null) e.setAttribute(k, String(attrs[k]));
    if (parent) parent.appendChild(e);
    return e;
  }
  function textEl(parent, x, y, cls, words, anchor) {
    var t = svgEl("text", { x: x, y: y, "class": cls, "text-anchor": anchor || null }, parent);
    t.textContent = words;
    return t;
  }
  /** Words cut into lines of about `per` characters, at most `max` lines (the last one ends in …). */
  function lines(s, per, max) {
    var out = [], w = String(s || "").split(" "), cur = "";
    for (var i = 0; i < w.length; i++) {
      var next = cur ? cur + " " + w[i] : w[i];
      if (next.length > per && cur) {
        out.push(cur);
        cur = w[i];
        if (out.length === max) break;
      } else cur = next;
    }
    if (out.length < max && cur) out.push(cur);
    var used = out.join(" ").length;
    if (used < String(s || "").length && out.length) out[out.length - 1] = out[out.length - 1].slice(0, per - 1).replace(/\s*$/, "") + "…";
    return out.map(function (l) { return l.length > per ? l.slice(0, per - 1) + "…" : l; });
  }
  var drawn = 0;            // each drawing's arrowhead has its own id
  var CLOUD = "M5.5 12.5a3 3 0 01.4-6 4 4 0 017.6 1.1 2.5 2.5 0 01.5 4.9z";
  var COMPUTER = "M3 4h12v8H3zM7 14h4M6 15.5h6";

  /**
   * Draw one command into `host` (an element inside the card). `tips` collects what pointing at
   * each part says; the card's own listener shows it (see attachTips).
   */
  function draw(host, turn, tips) {
    host.textContent = "";
    var sh = shape(turn);
    var lay = layout(sh);
    var svg = svgEl("svg", {
      viewBox: "0 0 " + lay.width + " " + lay.height,
      "class": "wb-tr-svg",
      role: "img",
      "aria-label": summary(turn),
      preserveAspectRatio: "xMidYMin meet",
    }, null);
    var defs = svgEl("defs", null, svg);
    var arrowId = "wbTrArrow" + (++drawn);
    var mk = svgEl("marker", { id: arrowId, viewBox: "0 0 6 6", refX: 5.4, refY: 3, markerWidth: 5, markerHeight: 5, orient: "auto-start-reverse" }, defs);
    svgEl("path", { d: "M0 0L6 3L0 6z", "class": "wb-tr-arrowhead" }, mk);
    var lineLayer = svgEl("g", { "class": "wb-tr-lines" }, svg);
    var infLayer = svgEl("g", { "class": "wb-tr-infs" }, svg);
    var boxLayer = svgEl("g", { "class": "wb-tr-boxes" }, svg);
    var tipN = 0;
    function tipFor(el, words) { var k = "t" + (++tipN); tips[k] = words; el.setAttribute("data-tip", k); }

    if (!sh.steps.length) {
      textEl(boxLayer, lay.width / 2, 46, "wb-tr-empty", "Waiting for the first step…", "middle");
      host.appendChild(svg);
      return svg;
    }

    // Lines between steps, in the order they were taken.
    sh.steps.forEach(function (s) {
      var to = lay.pos[s.id], from = s.a ? lay.pos[s.a] : null;
      if (!to || !from) return;
      var d;
      if (from.row === to.row) {
        d = "M" + (from.x + BW) + " " + (from.y + BH / 2) + "H" + (to.x - 1.5);
      } else {
        // Down to the next row: out of the right side, down between the rows, then into the top.
        var midY = to.y - GY / 2;
        var outX = from.x + BW + Math.min(GX / 2, 8);
        d = "M" + (from.x + BW) + " " + (from.y + BH / 2) + "H" + outX + "V" + midY + "H" + (to.x + BW / 2) + "V" + (to.y - 1.5);
      }
      svgEl("path", { d: d, "class": "wb-tr-edge" + (s.s === "r" ? " wb-tr-edge-run" : ""), "marker-end": "url(#" + arrowId + ")" }, lineLayer);
    });

    // Every model call: from its model, down into the step it answered for. One line per model and
    // step; several calls on one line say so (×3), and pointing at it lists each.
    var groups = [], gkey = {};
    sh.models.forEach(function (m) {
      m.calls.forEach(function (c) {
        var into = c.n && lay.pos[c.n] ? c.n : sh.steps[sh.steps.length - 1].id;
        var key = m.key + ">" + into;
        if (!gkey[key]) { gkey[key] = { m: m, into: into, calls: [] }; groups.push(gkey[key]); }
        gkey[key].calls.push(c);
      });
    });
    var perStep = {};
    groups.forEach(function (g) {
      var to = lay.pos[g.into];
      var k = (perStep[g.into] = (perStep[g.into] || 0) + 1);
      var x1 = g.m.x + BW / 2, y1 = g.m.y + PILL_H;
      var x2 = to.x + Math.min(BW - 10, 14 + (k - 1) * 12), y2 = to.y;
      var bend = Math.max(18, (y2 - y1) * 0.5);
      var d = "M" + x1 + " " + y1 + "C" + x1 + " " + (y1 + bend) + " " + x2 + " " + (y2 - bend) + " " + x2 + " " + (y2 - 1);
      var running = g.calls.some(function (c) { return c.s === "r"; });
      var failed = !running && g.calls.every(function (c) { return c.s === "f"; });
      var gEl = svgEl("g", { "class": "wb-tr-infg" + (running ? " wb-tr-run" : "") + (failed ? " wb-tr-fail" : "") }, infLayer);
      svgEl("path", { d: d, "class": "wb-tr-inf-base" }, gEl);
      svgEl("path", { d: d, "class": "wb-tr-inf" }, gEl);
      if (g.calls.length > 1) {
        var bx = (x1 + x2) / 2, by = (y1 + y2) / 2;
        svgEl("rect", { x: bx - 7, y: by - 5, width: 14, height: 10, rx: 5, "class": "wb-tr-count" }, gEl);
        textEl(gEl, bx, by + 2.6, "wb-tr-count-t", "×" + g.calls.length, "middle");
      }
      var hit = svgEl("path", { d: d, "class": "wb-tr-hit" }, gEl);
      var step = sh.byId[g.into];
      var who = makerOf(g.m.model);
      var head = "Inference → " + (step ? step.l : "the turn") + "\n" + shortModel(g.m.model) + (who ? " (made by " + who + ")" : "") +
        "\nServed by " + (g.m.p || "the provider") + ", " + whereWords(g.m.w) + "\n";
      var each = g.calls.map(function (c) {
        var bits = [];
        if (c.pu) bits.push(c.pu);
        if (c.s === "r") bits.push("answering now…");
        else if (num(c.ms)) bits.push(secs(c.ms));
        if (num(c.ti) || num(c.to)) bits.push((num(c.ti) ? n(c.ti) : "?") + " tokens in → " + (num(c.to) ? n(c.to) : "?") + " out");
        if (c.sv && c.sv !== c.m) bits.push("answered as " + c.sv);
        if (c.st) bits.push("streamed");
        if (c.d && c.s !== "r") bits.push(c.d);
        if (c.s === "f") bits.unshift("did not work");
        return "• " + bits.join(" · ");
      });
      tipFor(hit, head + each.join("\n"));
    });

    // The models, along the top.
    sh.models.forEach(function (m) {
      var g = svgEl("g", { "class": "wb-tr-pill" + (m.w === "l" ? " wb-tr-local" : "") + (m.calls.some(function (c) { return c.s === "r"; }) ? " wb-tr-run" : "") }, boxLayer);
      svgEl("rect", { x: m.x, y: m.y, width: BW, height: PILL_H, rx: PILL_H / 2 }, g);
      svgEl("path", { d: m.w === "l" ? COMPUTER : CLOUD, "class": "wb-tr-pill-ico", transform: "translate(" + (m.x + 6) + " " + (m.y + 4) + ") scale(0.95)" }, g);
      textEl(g, m.x + 26, m.y + 11, "wb-tr-pill-name", clip(shortModel(m.model), 26));
      // Where it ran is always said in full; a long provider name gives way to it.
      var where = m.w === "l" ? "this computer" : "cloud";
      textEl(g, m.x + 26, m.y + 19.5, "wb-tr-pill-sub", clip(m.p || "provider", 33 - where.length - 3) + " · " + where);
      var who = makerOf(m.model);
      var total = 0, tin = 0, tout = 0;
      m.calls.forEach(function (c) { if (num(c.ms)) total += c.ms; if (num(c.ti)) tin += c.ti; if (num(c.to)) tout += c.to; });
      tipFor(g, "Model: " + m.model + (who ? "\nMade by " + who : "") + "\nServed by " + (m.p || "the provider") + ", " + whereWords(m.w) +
        "\n" + m.calls.length + " call" + (m.calls.length === 1 ? "" : "s") + " this command" + (total ? " · " + secs(total) + " in all" : "") +
        (tin || tout ? " · " + n(tin) + " tokens in → " + n(tout) + " out" : ""));
    });

    // The steps, and the tools under each.
    sh.steps.forEach(function (s) {
      var p = lay.pos[s.id];
      var cls = "wb-tr-step" + (s.k === "c" ? " wb-tr-chat" : s.k === "o" ? " wb-tr-out" : "") +
        (s.s === "r" ? " wb-tr-run" : s.s === "f" ? " wb-tr-fail" : "");
      var g = svgEl("g", { "class": cls }, boxLayer);
      svgEl("rect", { x: p.x, y: p.y, width: BW, height: BH, rx: 6, "class": "wb-tr-box" }, g);
      textEl(g, p.x + 6, p.y + 10.5, "wb-tr-lbl", clip(s.l, 24));
      var when = s.s === "r" ? "…" : s.s === "f" ? "✕" : num(s.ms) && s.ms > 0 ? secs(s.ms) : "✓";
      textEl(g, p.x + BW - 5, p.y + 10, "wb-tr-time", when, "end");
      lines(s.d || "", 40, 3).forEach(function (l, i) { textEl(g, p.x + 6, p.y + 18.5 + i * 6.4, "wb-tr-det", l); });
      if (s.k === "o") textEl(g, p.x + BW - 5, p.y + BH - 4, "wb-tr-tochat", "→ Chat", "end");
      tipFor(g, s.l + (s.s === "r" ? " (now)" : s.s === "f" ? " (did not work)" : num(s.ms) && s.ms > 0 ? " · " + secs(s.ms) : "") +
        (s.d ? "\n" + s.d : "") + "\nStarted " + secs(s.t || 0) + " into the command");
      (sh.tools[s.id] || []).forEach(function (t, i) {
        var ty = p.y + BH + 3 + i * (TOOL_H + 3);
        var tg = svgEl("g", { "class": "wb-tr-tool" + (t.s === "r" ? " wb-tr-run" : t.s === "f" ? " wb-tr-fail" : "") }, boxLayer);
        svgEl("path", { d: "M" + (p.x + 8) + " " + (p.y + BH) + "V" + (ty + TOOL_H / 2) + "H" + (p.x + 14), "class": "wb-tr-tool-line" }, tg);
        svgEl("rect", { x: p.x + 14, y: ty, width: BW - 14, height: TOOL_H, rx: 4, "class": "wb-tr-tool-box" }, tg);
        textEl(tg, p.x + 18, ty + 6.2, "wb-tr-tool-lbl", clip(t.l, 30));
        textEl(tg, p.x + BW - 4, ty + 6.2, "wb-tr-time", t.s === "r" ? "…" : t.s === "f" ? "✕" : num(t.ms) && t.ms > 0 ? secs(t.ms) : "✓", "end");
        if (t.d) textEl(tg, p.x + 18, ty + 11.6, "wb-tr-tool-det", clip(t.d, 46));
        tipFor(tg, t.l + (num(t.ms) && t.ms > 0 ? " · " + secs(t.ms) : t.s === "r" ? " (now)" : "") + (t.d ? "\n" + t.d : ""));
      });
    });
    host.appendChild(svg);
    return svg;
  }

  /** One line for a screen reader (and the card's label): the command's steps in order. */
  function summary(turn) {
    var sh = shape(turn);
    if (!sh.steps.length) return "How it works: waiting for the first step";
    var names = sh.steps.map(function (s) { return s.l; });
    var models = sh.models.map(function (m) { return shortModel(m.model) + " (" + (m.w === "l" ? "this computer" : "cloud") + ")"; });
    return "How it works: " + names.join(", then ") + (models.length ? ". Models: " + models.join(", ") : "") + ".";
  }

  /**
   * The command in words, step by step, for a chat on the board that asks about the box: the command,
   * each step with its detail and time, the tools under it, and each model call with who served it.
   */
  function explain(turn) {
    var sh = shape(turn);
    var out = ["The command: “" + (turn.q || "") + "”"];
    sh.steps.forEach(function (st, i) {
      var line = (i + 1) + ". " + st.l + (st.s === "f" ? " (did not work)" : st.s === "r" ? " (still running)" : "") +
        (num(st.ms) && st.ms > 0 ? " [" + secs(st.ms) + "]" : "") + (st.d ? ": " + st.d : "");
      (sh.tools[st.id] || []).forEach(function (t) { line += " · tool " + t.l + (t.d ? " (" + t.d + ")" : "") + (num(t.ms) && t.ms > 0 ? " [" + secs(t.ms) + "]" : ""); });
      sh.calls.forEach(function (m) {
        if (m.n !== st.id) return;
        line += " · model " + (m.m || m.l) + " served by " + (m.p || "the provider") + " " + whereWords(m.w) +
          (m.pu ? " for " + m.pu : "") + (num(m.ms) ? " [" + secs(m.ms) + "]" : "") +
          (num(m.ti) || num(m.to) ? " " + (num(m.ti) ? n(m.ti) : "?") + " tokens in, " + (num(m.to) ? n(m.to) : "?") + " out" : "");
      });
      out.push(line);
    });
    return out.join("\n");
  }

  // ── Pointing at the drawing ──────────────────────────────────────────────────
  var tipEl = null;
  function showTip(words, x, y) {
    if (!tipEl) {
      tipEl = document.createElement("div");
      tipEl.className = "wb-trace-tip";
      tipEl.setAttribute("role", "tooltip");
      document.body.appendChild(tipEl);
    }
    tipEl.textContent = words;
    tipEl.hidden = false;
    var w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    var left = Math.min(window.innerWidth - w - 8, x + 14), top = y + 16;
    if (top + h > window.innerHeight - 8) top = Math.max(8, y - h - 12);
    tipEl.style.left = Math.max(8, left) + "px";
    tipEl.style.top = top + "px";
  }
  function hideTip() { if (tipEl) tipEl.hidden = true; }
  /** The card's listener: whatever carries data-tip under the pointer says its words. */
  function attachTips(host, getTips) {
    host.addEventListener("pointermove", function (e) {
      var t = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
      var tips = getTips();
      if (!t || !host.contains(t) || !tips[t.getAttribute("data-tip")]) { hideTip(); return; }
      showTip(tips[t.getAttribute("data-tip")], e.clientX, e.clientY);
    });
    host.addEventListener("pointerleave", hideTip);
    host.addEventListener("pointerdown", hideTip);
  }

  window.BeeZillaTrace = {
    parse: parse,
    text: text,
    add: add,
    turnAt: turnAt,
    draw: draw,
    summary: summary,
    explain: explain,
    words: words,
    makerOf: makerOf,
    shortModel: shortModel,
    attachTips: attachTips,
    hideTip: hideTip,
    _lines: lines,
    _shape: shape,
  };
})();
