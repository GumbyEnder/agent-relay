/**
 * Music you can see. Owner, 2026-11-18: "Music should always have a visual waveform
 * to it so you can see the music."
 *
 *   BeeZillaWave.player(url, { title })  → an element: play/pause, the track's real
 *                                          waveform (click or drag to seek), the time
 *   BeeZillaWave.placeholder(label)      → a moving waveform for a track still being made
 *   BeeZillaWave.peaks(url, n)           → Promise<number[]> of n peaks, 0..1
 *
 * Peaks are decoded once per URL with an OfflineAudioContext (no user gesture needed)
 * and cached for the page. Only one player plays at a time. Plain DOM + canvas.
 */
(function () {
  "use strict";
  if (window.BeeZillaWave) return;

  var CSS =
    ".bzw{display:flex;align-items:center;gap:10px;min-width:0;width:100%}" +
    ".bzw-making{display:flex;align-items:center;gap:10px;width:100%}" +
    ".bzw-making canvas{flex:1 1 auto;height:40px;min-width:60px}" +
    ".bzw-making span{font:600 12px/1.3 system-ui,-apple-system,'Segoe UI',sans-serif;color:#d8c36a}";
  function style() {
    if (document.getElementById("bzw-css")) return;
    var s = document.createElement("style");
    s.id = "bzw-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  var cache = {};
  function peaks(url, n) {
    n = n || 160;
    var key = url + "#" + n;
    if (cache[key]) return cache[key];
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    cache[key] = fetch(url, { credentials: "same-origin" })
      .then(function (r) { if (!r.ok) throw new Error("audio " + r.status); return r.arrayBuffer(); })
      .then(function (buf) {
        if (!OAC) throw new Error("no audio decoding here");
        var ctx = new OAC(1, 2, 44100);
        return new Promise(function (resolve, reject) {
          var p = ctx.decodeAudioData(buf, resolve, reject);
          if (p && p.then) p.then(resolve, reject);
        });
      })
      .then(function (audio) {
        var data = audio.getChannelData(0);
        var step = Math.max(1, Math.floor(data.length / n));
        var out = [];
        var top = 0;
        for (var i = 0; i < n; i++) {
          var max = 0;
          for (var j = i * step, end = Math.min(data.length, j + step); j < end; j += 4) {
            var v = data[j] < 0 ? -data[j] : data[j];
            if (v > max) max = v;
          }
          out.push(max);
          if (max > top) top = max;
        }
        return out.map(function (v) { return top ? Math.max(0.04, v / top) : 0.04; });
      })
      .catch(function () {
        delete cache[key];
        return null;
      });
    return cache[key];
  }

  function draw(canvas, pk, progress) {
    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth || 200, h = canvas.clientHeight || 40;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    var g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    var bars = Math.max(16, Math.floor(w / 3));
    var src = pk && pk.length ? pk : null;
    var palette = getComputedStyle(document.documentElement);
    var accent = palette.getPropertyValue("--bz-accent").trim() || palette.color;
    for (var i = 0; i < bars; i++) {
      var v = src ? src[Math.floor((i / bars) * src.length)] : 0.12;
      var bh = Math.max(2, v * (h - 4));
      g.fillStyle = (i / bars) < progress ? accent : "rgba(230,230,230,0.42)";
      g.fillRect(i * (w / bars), (h - bh) / 2, Math.max(1, w / bars - 1), bh);
    }
  }

  var playing = null;
  function decorate(audio) {
    var canvas = document.createElement("canvas");
    canvas.className = "bz-player-wave";
    canvas.setAttribute("aria-hidden", "true");
    var pk = null, loaded = "", visible = !window.IntersectionObserver;
    function paint() {
      var d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      draw(canvas, pk, d ? audio.currentTime / d : 0);
    }
    function load() {
      var url = audio.currentSrc || audio.src;
      if (!visible || !url || loaded === url) return;
      loaded = url; pk = null; paint();
      peaks(url, 200).then(function (p) { if (loaded === url) { pk = p; paint(); } });
    }
    if (!visible) {
      var io = new IntersectionObserver(function (entries) {
        if (!entries.some(function (e) { return e.isIntersecting; })) return;
        io.disconnect(); visible = true; load();
      }, { rootMargin: "200px" });
      io.observe(canvas);
    }
    ["loadedmetadata", "emptied"].forEach(function (type) { audio.addEventListener(type, load); });
    ["timeupdate", "seeked", "play", "pause", "durationchange"].forEach(function (type) { audio.addEventListener(type, paint); });
    // Fills smoothly while it plays, and is redrawn sharp when its box changes size.
    var raf = 0;
    function loop() { paint(); raf = audio.paused ? 0 : requestAnimationFrame(loop); }
    audio.addEventListener("play", function () { if (!raf) raf = requestAnimationFrame(loop); });
    if (window.ResizeObserver) new ResizeObserver(paint).observe(canvas);
    audio.addEventListener("play", function () {
      if (playing && playing !== audio) playing.pause();
      playing = audio;
    });
    requestAnimationFrame(function () { load(); paint(); });
    return canvas;
  }
  function player(url, opts) {
    style();
    var root = document.createElement("div");
    root.className = "bzw";
    var audio = document.createElement("audio");
    audio.preload = "metadata";
    audio.src = url;
    audio.setAttribute("data-bz-player", "");
    audio.setAttribute("data-bz-wave", "");
    audio.setAttribute("aria-label", (opts && opts.title) || "the track");
    root.appendChild(audio);
    root.audio = audio;
    if (window.BeeZillaPlayer) window.BeeZillaPlayer.mount(audio);
    return root;
  }

  function placeholder(label) {
    style();
    var root = document.createElement("div");
    root.className = "bzw-making";
    var canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    var text = document.createElement("span");
    text.textContent = label || "Composing…";
    root.appendChild(canvas);
    root.appendChild(text);
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var t0 = performance.now();
    function frame() {
      if (!root.isConnected && performance.now() - t0 > 2000) return;
      var t = (performance.now() - t0) / 1000;
      var n = 64, pk = [];
      for (var i = 0; i < n; i++) pk.push(reduce ? 0.3 : 0.15 + 0.55 * Math.abs(Math.sin(t * 2.2 + i * 0.45) * Math.cos(t * 0.9 + i * 0.13)));
      draw(canvas, pk, 0);
      if (!reduce) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    root.setLabel = function (s) { text.textContent = s; };
    return root;
  }

  window.BeeZillaWave = { player: player, placeholder: placeholder, peaks: peaks, decorate: decorate };
  window.dispatchEvent(new Event("bz-wave-ready"));
})();
