/* Video books share their camera and sound mix between playback and exports. */
(function () {
  "use strict";
  if (window.BeeZillaVideoBook) return;
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function duration(t) { return Math.max(0, Number(t.complete ? t.duration : t.madeUntil) || 0); }
  function abort(signal) { if (signal && signal.aborted) throw new DOMException("Export stopped.", "AbortError"); }
  function stamp(t) {
    var ms = Math.max(0, Math.round(t * 1000)), h = Math.floor(ms / 3600000);
    ms %= 3600000; var m = Math.floor(ms / 60000); ms %= 60000;
    var s = Math.floor(ms / 1000); ms %= 1000;
    return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0") + "." + String(ms).padStart(3, "0");
  }
  function vtt(t) {
    return "WEBVTT\n\n" + (t.captions || []).filter(function (c) { return c.end > c.start; }).map(function (c) {
      return stamp(c.start) + " --> " + stamp(c.end) + "\n" + String(c.text || "").replace(/\r/g, "").replace(/\n\s*\n/g, "\n") + "\n\n";
    }).join("");
  }
  async function load(url) {
    var r = await fetch(url, { credentials: "same-origin" });
    if (!r.ok) { var e = new Error("Could not load this video book (" + r.status + ")."); e.status = r.status; throw e; }
    var body = await r.json();
    if (!body || !body.timeline || body.ok === false) throw new Error("The video book timeline could not be read.");
    return body.timeline;
  }
  function drawFrame(ctx, timeline, images, time, w, h, options) {
    options = options || {};
    ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = (timeline.palette || {}).bg || "#0A0A0A"; ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    var shots = timeline.shots || [], painted = false;
    shots.forEach(function (s, i) {
      var fade = Math.max(0, Number(s.fade) || 0), end = s.end + (i === shots.length - 1 ? 0 : fade);
      if (time < s.start || time >= end) return;
      var alpha = i && fade ? clamp((time - s.start) / fade, 0, 1) : 1;
      ctx.save(); ctx.globalAlpha = alpha;
      var img = images[s.id];
      if (img) {
        var iw = img.naturalWidth || img.videoWidth || img.width, ih = img.naturalHeight || img.videoHeight || img.height;
        if (iw && ih) {
          // The camera moves for as long as the picture is up, the fade into the next one too: it never waits.
          // A piece of real video makes its own move: it is shown as it is.
          var c = isFilm(img) ? window.BeeZillaMotion.coverRect(iw, ih, w, h) : window.BeeZillaMotion.cropAt(s.move, clamp((time - s.start) / Math.max(0.001, end - s.start), 0, 1), iw, ih, w, h);
          if (!painted) ctx.globalAlpha = 1;
          ctx.drawImage(img, c.x, c.y, c.w, c.h, 0, 0, w, h);
          painted = true;
        }
      }
      ctx.restore();
    });
    if (!painted) {
      var chapter = (timeline.chapters || []).filter(function (c) { return c.start <= time; }).slice(-1)[0];
      ctx.fillStyle = (timeline.palette || {}).text || "#fff";
      ctx.font = Math.max(16, h * 0.046) + "px system-ui";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText((chapter && chapter.title) || timeline.title || "Video book", w / 2, h / 2, w * 0.8);
    }
    if (options.captions) {
      var cap = (timeline.captions || []).find(function (c) { return time >= c.start && time < c.end; });
      if (cap && cap.text) {
        var size = Math.max  (12, h * 0.034), words = String(cap.text).split(/\s+/), lines = [""];
        ctx.font = size + "px " + (timeline.font ? '"' + String(timeline.font).replace(/["\\]/g, "") + '",' : "") + "system-ui, sans-serif";
        words.forEach(function (word) { var n = lines.length - 1, candidate = lines[n] ? lines[n] + " " + word : word; if (ctx.measureText(candidate).width > w * 0.84 && lines[n] && n === 0) lines.push(word); else lines[n] = candidate; });
        var lh = size * 1.25, y = h - h * 0.07 - lines.length * lh, widest = Math.min(w * 0.9, Math.max.apply(null, lines.map(function (line) { return ctx.measureText(line).width; })) + size);
        ctx.fillStyle = "rgba(0,0,0,0.75)"; ctx.fillRect((w - widest) / 2, y - size * 0.2, widest, lines.length * lh + size * 0.4);
        ctx.fillStyle = "white"; ctx.textAlign = "center"; ctx.textBaseline = "top";
        lines.forEach(function (line, i) { ctx.fillText(line, w / 2, y + i * lh, w * 0.84); });
      }
    }
    ctx.restore();
  }
  // A full video: a shot has a short piece of real video that starts from its picture (shot.clip).
  function isFilm(img) { return !!img && img.tagName === "VIDEO"; }
  function until(el, name, signal, ms) {
    return new Promise(function (done, fail) {
      var timer = setTimeout(function () { end(new Error("The video took too long to load.")); }, ms);
      function end(e) { clearTimeout(timer); el.removeEventListener(name, good); el.removeEventListener("error", bad); if (signal) signal.removeEventListener("abort", stop); if (e) fail(e); else done(); }
      function good() { end(); } function bad() { end(new Error("The video could not be read.")); } function stop() { end(new DOMException("Export stopped.", "AbortError")); }
      el.addEventListener(name, good); el.addEventListener("error", bad); if (signal) signal.addEventListener("abort", stop);
    });
  }
  async function film(s, signal) {
    var r = await fetch(s.clip.url, { credentials: "same-origin", signal: signal });
    if (!r.ok) throw new Error("Video could not be loaded.");
    var url = URL.createObjectURL(await r.blob()), v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    v.close = function () { v.pause(); v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); };
    var ready = until(v, "loadeddata", signal, 20000);
    v.src = url;
    try { await ready; } catch (e) { v.close(); throw e; }
    return v;
  }
  // Where in its video a shot is at this moment. A video shorter than the shot runs a little slower, so it lasts to the end of the fade.
  function filmAt(v, s, time, last) {
    var up = Math.max(0.1, s.end - s.start + (last ? 0 : Number(s.fade) || 0)), long = v.duration || s.clip.seconds || up, rate = Math.min(1, long / up);
    return { rate: rate, at: clamp((time - s.start) * rate, 0, Math.max(0, long - 0.04)), shown: time >= s.start && time < s.start + up };
  }
  async function seekFilm(v, at, signal) {
    if (Math.abs(v.currentTime - at) < 0.002 && !v.seeking) return;
    var there = until(v, "seeked", signal, 8000); v.currentTime = at; await there;
  }
  async function picture(s, signal) {
    // Without its video, after a second try, a shot still has its picture.
    for (var go = 0; go < 2 && s.clip && s.clip.url; go++) try { return await film(s, signal); } catch (_) { abort(signal); }
    var r = await fetch(s.url, { credentials: "same-origin", signal: signal });
    if (!r.ok) throw new Error("Picture could not be loaded.");
    return createImageBitmap(await r.blob());
  }
  function rms(buffer) {
    var sum = 0, n = 0;
    channels(buffer).forEach(function (a) {
      for (var i = 0; i < a.length; i++) if (Math.abs(a[i]) > 0.001) { sum += a[i] * a[i]; n++; }
    });
    return n ? clamp(0.126 / Math.sqrt(sum / n), 0.25, 4) : 1;
  }
  // Brave changes a sound a little every time a page reads it (getChannelData; its fingerprint
  // protection), and the changes add up in the buffer itself: read once per block of the export, a
  // 48-second book faded by 15 dB from its first line to its last. So a buffer is read ONCE, here.
  function channels(buffer) {
    var out = [];
    for (var c = 0; c < buffer.numberOfChannels; c++) out.push(buffer.getChannelData(c));
    return out;
  }
  var PEAK = 0.8;   // -1.9 dB: the loudest a voice may get; with the music under it the whole stays below -1.5 dB
  // `data` made louder (or quieter) by `level`, with its peaks held under PEAK: the gain dips over the
  // 4 ms before a peak and comes back over 80 ms, so a loud word stays clean and the line stays loud.
  function levelled(data, level, rate) {
    var n = data.length, gain = new Float32Array(n), out = new Float32Array(n), i, need;
    for (i = 0; i < n; i++) { need = Math.abs(data[i]) * level; gain[i] = need > PEAK ? PEAK / need : 1; }
    var down = 1 / Math.max(1, rate * 0.004), up = 1 / Math.max(1, rate * 0.08);
    for (i = n - 2; i >= 0; i--) gain[i] = Math.min(gain[i], gain[i + 1] + down);
    for (i = 1; i < n; i++) gain[i] = Math.min(gain[i], gain[i - 1] + up);
    for (i = 0; i < n; i++) out[i] = data[i] * level * gain[i];
    return out;
  }
  // One spoken line, ready to play: every line equally loud, no peaks.
  function voiceReady(ctx, buffer) {
    var level = rms(buffer), read = channels(buffer), out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
    read.forEach(function (data, c) { out.copyToChannel(levelled(data, level, buffer.sampleRate), c); });
    return { buffer: out, level: 1 };
  }
  async function sounds(t, ctx, signal, progress, cache) {
    cache = cache || {}; var items = (t.voice || []).concat(t.music || []), done = 0;
    for (var i = 0; i < items.length; i++) {
      abort(signal); var item = items[i];
      if (!Object.prototype.hasOwnProperty.call(cache, item.url)) {
        try {
          var r = await fetch(item.url, { credentials: "same-origin", signal: signal });
          if (!r.ok) throw new Error("Audio " + r.status);
          var b = await r.arrayBuffer(); abort(signal);
          var decoded = await ctx.decodeAudioData(b); cache[item.url] = i < (t.voice || []).length ? voiceReady(ctx, decoded) : { buffer: decoded, level: rms(decoded) };
        } catch (e) { abort(signal); cache[item.url] = null; }
      }
      done++; if (progress) progress(items.length ? done / items.length : 1);
    }
    if (!items.length && progress) progress(1);
    return cache;
  }
  // Merge overlapping voices so music rises only in real pauses.
  function duckPoints(t, end) {
    var voices = (t.voice || []).map(function (v) { return { start: Math.max(0, v.start), end: Math.min(end, v.start + v.dur) }; }).filter(function (v) { return v.end > v.start; }).sort(function (a, b) { return a.start - b.start; });
    var merged = [];
    voices.forEach(function (v) { var last = merged[merged.length - 1]; if (last && v.start <= last.end) last.end = Math.max(last.end, v.end); else merged.push(v); });
    var points = [{ t: 0, value: 1 }], prev = 0;
    merged.concat([{ start: end, end: end }]).forEach(function (v) {
      if (v.start - prev >= 1.2) {
        points.push({ t: prev, value: 1 }, { t: Math.min(prev + 0.8, v.start - 0.25), value: 2 }, { t: v.start - 0.25, value: 2 }, { t: v.start, value: 1 });
      }
      prev = Math.max(prev, v.end);
    });
    return points.sort(function (a, b) { return a.t - b.t; });
  }
  function valueAt(points, t) {
    var prev = points[0];
    for (var i = 1; i < points.length; i++) { var p = points[i]; if (p.t > t) return p.t === prev.t ? p.value : prev.value + (p.value - prev.value) * (t - prev.t) / (p.t - prev.t); prev = p; }
    return prev.value;
  }
  function automate(param, points, from, base) {
    param.setValueAtTime(valueAt(points, from), base);
    points.forEach(function (p) { if (p.t > from) param.linearRampToValueAtTime(p.value, base + p.t - from); });
  }
  function schedule(ctx, t, cache, from, output) {
    var end = duration(t), base = ctx.currentTime, nodes = [], voiceBus = ctx.createGain(); voiceBus.gain.value = 1; voiceBus.connect(output);
    (t.voice || []).forEach(function (v) {
      var a = cache[v.url], stop = Math.min(end, v.start + v.dur); if (!a || stop <= from || v.start >= end) return;
      var offset = Math.max(0, from - v.start); if (offset >= a.buffer.duration) return;
      var src = ctx.createBufferSource(), gain = ctx.createGain(); src.buffer = a.buffer; gain.gain.value = a.level; src.connect(gain); gain.connect(voiceBus);
      var when = base + Math.max(0, v.start - from); src.start(when, offset, Math.min(stop - Math.max(from, v.start), a.buffer.duration - offset)); nodes.push(src);
    });
    var duck = duckPoints(t, end);
    (t.music || []).forEach(function (m) {
      var a = cache[m.url], stop = Math.min(end, m.end), start = Math.max(from, m.start); if (!a || stop <= start || !a.buffer.duration) return;
      var src = ctx.createBufferSource(), level = ctx.createGain(), envelope = ctx.createGain(), duckGain = ctx.createGain();
      src.buffer = a.buffer; src.loop = a.buffer.duration < m.end - m.start; level.gain.value = a.level * (m.gain == null ? 0.1 : m.gain);
      src.connect(level); level.connect(envelope); envelope.connect(duckGain); duckGain.connect(output);
      var fi = Math.max(0, m.fadeIn || 0), fo = Math.max(0, m.fadeOut || 0);
      // Fade-in and fade-out are multiplied, so overlapping fades remain well defined.
      var env = function (x) { return Math.min(fi ? clamp((x - m.start) / fi, 0, 1) : 1, fo ? clamp((m.end - x) / fo, 0, 1) : 1); };
      var times = [start, m.start + fi, m.end - fo, m.end, stop].filter(function (x) { return x >= start && x <= stop; }).sort(function (x, y) { return x - y; });
      envelope.gain.setValueAtTime(env(start), base + start - from);
      times.forEach(function (x) { if (x > start) envelope.gain.linearRampToValueAtTime(env(x), base + x - from); });
      automate(duckGain.gain, duck, from, base);
      var offset = start - m.start; if (src.loop) offset %= a.buffer.duration; else if (offset >= a.buffer.duration) return;
      src.start(base + start - from, offset); src.stop(base + stop - from); nodes.push(src);
    });
    return nodes;
  }
  // The sound is mixed a minute at a time (one OfflineAudioContext per minute, the same levels and
  // ducking as the player), so a long book never needs its whole mix in memory at once.
  async function mixChunks(t, signal, progress, onChunk) {
    // A minute a time; a test may ask for shorter pieces (window.BZ_VB_MIX_SECONDS) to prove the joins.
    var MIX_CHUNK = 48000 * (Number(window.BZ_VB_MIX_SECONDS) > 0 ? Number(window.BZ_VB_MIX_SECONDS) : 60);
    var O = window.OfflineAudioContext || window.webkitOfflineAudioContext, end = duration(t);
    if (!O) throw new Error("This browser cannot prepare the sound.");
    var total = Math.max(1, Math.ceil(end * 48000));
    var first = new O(2, Math.min(total, MIX_CHUNK), 48000);
    var cache = await sounds(t, first, signal, function (p) { progress(p * 0.5); }); abort(signal);
    for (var at = 0, k = 0; at < total; at += MIX_CHUNK, k++) {
      var len = Math.min(MIX_CHUNK, total - at);
      var ctx = k === 0 ? first : new O(2, len, 48000);
      schedule(ctx, t, cache, at / 48000, ctx.destination);
      var buf = await ctx.startRendering(); abort(signal);
      await onChunk(buf, at, total);
      progress(0.5 + 0.5 * Math.min(1, (at + len) / total));
    }
    return total;
  }
  function reporter(cb) {
    var start = Date.now(), last = {};
    return function (phase, done) { done = clamp(done, 0, 1); var pct = Math.floor(done * 100); if (!cb || (last[phase] === pct && done !== 1)) return; last[phase] = pct; cb({ phase: phase, done: done, etaSeconds: done > 0 ? Math.max(0, (Date.now() - start) / 1000 * (1 - done) / done) : null }); };
  }
  async function audioConfig() {
    if (!window.AudioEncoder || !window.AudioData) return null;
    var configs = [{ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 }, { codec: "opus", sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 }];
    for (var i = 0; i < configs.length; i++) try { if ((await AudioEncoder.isConfigSupported(configs[i])).supported) return configs[i]; } catch (_) { /* not available here */ }
    return null;
  }
  // The encoder says when it has room; a timer alone would crawl in a tab that isn't in front.
  function waitQueue(enc, signal) {
    return new Promise(function (resolve, reject) {
      var timer = 0;
      function over(how, value) { clearTimeout(timer); if (enc.removeEventListener) enc.removeEventListener("dequeue", check); how(value); }
      function check() {
        clearTimeout(timer);
        try { abort(signal); } catch (e) { over(reject, e); return; }
        if (enc.encodeQueueSize <= 6 || enc.state === "closed") over(resolve); else timer = setTimeout(check, 5);
      }
      if (enc.addEventListener) enc.addEventListener("dequeue", check);
      check();
    });
  }
  // One AAC or Opus encoder fed the mix chunk by chunk, with timestamps that run on across chunks.
  function audioEncoderFor(config, muxer) {
    var failure = null;
    var enc = new AudioEncoder({ output: function (chunk, meta) { try { muxer.addAudioChunk(chunk, meta); } catch (e) { failure = e; } }, error: function (e) { failure = e; } });
    enc.configure(config);
    var size = config.codec === "opus" ? 960 : 1024;
    return {
      push: async function (buffer, startFrame, signal) {
        var read = channels(buffer);   // once, never inside the loop (see channels)
        for (var pos = 0; pos < buffer.length; pos += size) {
          abort(signal); if (failure) throw failure;
          var count = Math.min(size, buffer.length - pos), data = new Float32Array(count * 2);
          data.set(read[0].subarray(pos, pos + count), 0); data.set(read[1].subarray(pos, pos + count), count);
          var frame = new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: count, numberOfChannels: 2, timestamp: Math.round((startFrame + pos) * 1000000 / 48000), data: data });
          try { enc.encode(frame); } finally { frame.close(); }
          if (enc.encodeQueueSize > 6) await waitQueue(enc, signal);
        }
      },
      finish: async function () { await enc.flush(); if (failure) throw failure; },
      close: function () { if (enc.state !== "closed") enc.close(); },
    };
  }
  // 16-bit PCM WAV, written a chunk at a time (the header knows the whole length up front).
  function wavHeader(frames) {
    var bytes = new ArrayBuffer(44), d = new DataView(bytes);
    function str(p, v) { for (var i = 0; i < v.length; i++) d.setUint8(p + i, v.charCodeAt(i)); }
    str(0, "RIFF"); d.setUint32(4, 36 + frames * 4, true); str(8, "WAVEfmt "); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 2, true); d.setUint32(24, 48000, true); d.setUint32(28, 192000, true); d.setUint16(32, 4, true); d.setUint16(34, 16, true); str(36, "data"); d.setUint32(40, frames * 4, true);
    return bytes;
  }
  function wavPart(buffer) {
    var n = buffer.length, bytes = new ArrayBuffer(n * 4), d = new DataView(bytes);
    var read = channels(buffer), l = read[0], r = read[1];
    for (var i = 0; i < n; i++) { var x = clamp(l[i], -1, 1), y = clamp(r[i], -1, 1); d.setInt16(i * 4, x < 0 ? x * 32768 : x * 32767, true); d.setInt16(i * 4 + 2, y < 0 ? y * 32768 : y * 32767, true); }
    return bytes;
  }
  // A file name can't hold a colon: "Ruth 1:14–18" is saved as "Ruth 1.14-18", never "Ruth 11418".
  function filename(t) {
    // (\uE000 stands for the point between two digits while every other sign goes; no lookbehind, for older iPhones.)
    return String(t.title || "").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/(\d)[:.](?=\d)/g, "$1\uE000")
      .replace(/[^\p{L}\p{N}\uE000 -]/gu, "").replace(/\uE000/g, ".").replace(/\s+/g, " ").slice(0, 80).trim() || "Video book";
  }
  async function exportAudio(t, options) {
    options = options || {}; var report = reporter(options.onProgress), signal = options.signal;
    var config = await audioConfig(); abort(signal);
    if (config && config.codec === "mp4a.40.2") {
      var lib = await import("/buzzy/vendor/mp4-muxer/mp4-muxer.mjs"), target = new lib.ArrayBufferTarget();
      var muxer = new lib.Muxer({ target: target, audio: { codec: "aac", numberOfChannels: 2, sampleRate: 48000 }, fastStart: "in-memory" });
      var a = audioEncoderFor(config, muxer);
      try {
        await mixChunks(t, signal, function (p) { report("sound", p); }, function (buf, at) { return a.push(buf, at, signal); });
        await a.finish(); abort(signal);
      } finally { a.close(); }
      muxer.finalize(); report("finishing", 1);
      return { blob: new Blob([target.buffer], { type: "audio/mp4" }), type: "audio/mp4", name: filename(t) + ".m4a" };
    }
    var parts = [], frames = 0;
    frames = await mixChunks(t, signal, function (p) { report("sound", p); }, function (buf) { parts.push(wavPart(buf)); });
    abort(signal); report("finishing", 1);
    return { blob: new Blob([wavHeader(frames)].concat(parts), { type: "audio/wav" }), type: "audio/wav", name: filename(t) + ".wav" };
  }
  /** 5 Mbit/s, or as much as keeps the whole file under `maxBytes` (slow zooms over pictures stay clear at far less). */
  function bitrateFor(t, maxBytes) {
    return maxBytes ? Math.round(clamp(maxBytes * 8 * 0.9 / Math.max(1, duration(t)) - 200000, 500000, 5000000)) : 5000000;
  }
  async function exportMp4(t, options) {
    options = options || {}; var signal = options.signal, report = reporter(options.onProgress);
    if (!window.VideoEncoder || !window.VideoFrame) throw new Error("This browser can't save videos. Try Chrome, Edge or Brave on a computer.");
    var rate = bitrateFor(t, options.maxBytes);
    // A small file looks better in fewer, cleaner dots.
    var fps = Number(t.fps) || 30, vc = null, sizes = rate < 1500000 ? [[1280, 720]] : [[1920, 1080], [1280, 720]], codecs = ["avc1.640028", "avc1.4d0028", "avc1.42e028"];
    for (var si = 0; si < sizes.length && !vc; si++) for (var ci = 0; ci < codecs.length && !vc; ci++) {
      var candidate = { codec: codecs[ci], width: sizes[si][0], height: sizes[si][1], bitrate: rate, framerate: fps, latencyMode: "quality", avc: { format: "avc" } };
      try { if ((await VideoEncoder.isConfigSupported(candidate)).supported) vc = candidate; } catch (_) { /* not available here */ }
    }
    if (!vc) throw new Error("This browser cannot encode this video. Try Chrome, Edge or Brave on a computer.");
    var ac = await audioConfig(); if (!ac) throw new Error("This browser cannot encode the video's sound.");
    var lib = await import("/buzzy/vendor/mp4-muxer/mp4-muxer.mjs"), writable = null, target, enc, images = {}, failure, finalized = false;
    try {
      if (options.fileHandle) { writable = await options.fileHandle.createWritable(); target = new lib.FileSystemWritableFileStreamTarget(writable); }
      else target = new lib.ArrayBufferTarget();
      var muxer = new lib.Muxer({ target: target, video: { codec: "avc", width: vc.width, height: vc.height }, audio: { codec: ac.codec === "opus" ? "opus" : "aac", numberOfChannels: 2, sampleRate: 48000 }, fastStart: writable ? false : "in-memory" });
      var a = audioEncoderFor(ac, muxer);
      try {
        await mixChunks(t, signal, function (p) { report("sound", p); }, function (buf, at) { return a.push(buf, at, signal); });
        await a.finish(); abort(signal);
      } finally { a.close(); }
      var canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(vc.width, vc.height) : document.createElement("canvas"); canvas.width = vc.width; canvas.height = vc.height;
      var ctx = canvas.getContext("2d"), shots = t.shots || [], total = Math.ceil(duration(t) * fps), attempted = {};
      enc = new VideoEncoder({ output: function (chunk, meta) { try { muxer.addVideoChunk(chunk, meta); } catch (e) { failure = e; } }, error: function (e) { failure = e; } }); enc.configure(vc);
      for (var k = 0; k < total; k++) {
        abort(signal); if (failure) throw failure; var time = k / fps;
        for (var j = 0; j < shots.length; j++) {
          var shot = shots[j], end = shot.end + (j === shots.length - 1 ? 0 : (shot.fade || 0));
          if (shot.start <= time + 1 / fps && end > time && !attempted[shot.id]) { attempted[shot.id] = true;
            for (var go = 0; go < 2 && !images[shot.id]; go++) try { images[shot.id] = await picture(shot, signal); } catch (e) { abort(signal); }
            if (!images[shot.id] && options.whole) throw new Error("A picture of this book can't be loaded.");
          }
          if (end <= time && images[shot.id]) { images[shot.id].close(); delete images[shot.id]; }
          if (isFilm(images[shot.id])) { var spot = filmAt(images[shot.id], shot, time, j === shots.length - 1); if (spot.shown) try { await seekFilm(images[shot.id], spot.at, signal); } catch (_) {
            // A piece of video that stops answering: its picture from here on.
            abort(signal); images[shot.id].close(); images[shot.id] = await picture({ id: shot.id, url: shot.url }, signal);
          } }
        }
        drawFrame(ctx, t, images, time, vc.width, vc.height, { captions: false });
        var frame = new VideoFrame(canvas, { timestamp: Math.round(time * 1000000), duration: Math.round(1000000 / fps) });
        try { enc.encode(frame, { keyFrame: k % Math.max(1, Math.round(fps * 2)) === 0 }); } finally { frame.close(); }
        if (enc.encodeQueueSize > 6) await waitQueue(enc, signal); report("pictures", (k + 1) / total);
      }
      report("finishing", 0); await enc.flush(); abort(signal); if (failure) throw failure; muxer.finalize();
      if (writable) await writable.close(); finalized = true; report("finishing", 1);
      return { blob: writable ? undefined : new Blob([target.buffer], { type: "video/mp4" }), savedToFile: !!writable, width: vc.width, height: vc.height, codec: vc.codec, audioCodec: ac.codec };
    } finally {
      if (enc && enc.state !== "closed") enc.close(); Object.keys(images).forEach(function (id) { images[id].close(); });
      if (writable && !finalized) { try { await writable.abort(); } catch (_) { /* not available here */ } }
    }
  }
  // Owner, 26 December 2026: "why 0 videos in my beezilla history then?" The pieces of a book were in the Library and
  // the finished film was not: it only existed while somebody watched it. So the page that is open when a book is
  // finished makes the film (or the audiobook's one sound file) and puts it in the Library, once for each version.
  var LIBRARY_BYTES = 24 * 1024 * 1024, KEEP_SECONDS = 180, keeping = {}, line = Promise.resolve();
  function versionOf(t) {
    var text = JSON.stringify([t.shots, t.voice, t.music, t.duration, window.BeeZillaMotion && window.BeeZillaMotion.FACE_SPEED]), h = 5381;
    for (var i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
    return "v1-" + h.toString(36) + "-" + text.length.toString(36);
  }
  /** Is this book's film put in the Library by itself? Not a long one: the Library takes 25 MB a file. */
  function keeps(t) { return !!t && !!t.complete && duration(t) > 0 && duration(t) <= KEEP_SECONDS; }
  /** One film at a time. Resolves to "kept" (put there now), "there" (it already was), "failed" (tried now, and left alone for
   *  some hours) or "" (nothing to do: not finished, too long, or left alone for now). */
  function keep(book, t, say) {
    if (!book || !keeps(t) || book.status !== "done") return Promise.resolve("");
    var version = versionOf(t), mark = "bz_film_" + book.id + "_" + version;
    if (book.film && book.film.version === version) return Promise.resolve("there");
    if (keeping[book.id]) return keeping[book.id];
    // One that couldn't be made is left alone for a while: every try is a minute of work for this computer.
    try { if (Number(localStorage.getItem(mark)) > Date.now()) return Promise.resolve(""); } catch (_) { /* storage blocked */ }
    var alone = function () {
      return navigator.locks && navigator.locks.request ? navigator.locks.request("bz-film", {}, function () { return make(book, t, version, say); }) : make(book, t, version, say);
    };
    var out = keeping[book.id] = line.then(alone).catch(function () {
      try { localStorage.setItem(mark, String(Date.now() + 6 * 3600000)); } catch (_) { /* storage blocked */ }
      return "failed";
    });
    line = out;
    return out.then(function (how) {
      delete keeping[book.id];
      if (how === "kept" || how === "there") book.film = { version: version };
      return how;
    });
  }
  async function make(book, t, version, say) {
    var sound = book.format === "audiobook", api = "/api/buzzy/video-books/" + encodeURIComponent(book.id);
    // As the book is now: another tab may have made the film while this one waited, or the book was changed.
    var look = async function () {
      var r = await fetch(api, { credentials: "same-origin" }), now = (r.ok ? await r.json() : {}).book;
      return !now || now.status !== "done" ? "changed" : now.film && now.film.version === version ? "there" : "";
    };
    var before = await look();
    if (before) return before === "there" ? "there" : "";
    var made = null, tell = function (p) { if (say) say("Putting the finished " + (sound ? "audiobook" : "video") + " in your Library… " + (p.phase === (sound ? "sound" : "pictures") ? Math.round(p.done * 100) + "%" : "")); };
    for (var room = LIBRARY_BYTES; room > LIBRARY_BYTES / 2 && (!made || made.blob.size > LIBRARY_BYTES); room *= 0.7) made = sound ? await exportAudio(t, { onProgress: tell }) : await exportMp4(t, { maxBytes: room, onProgress: tell, whole: true });
    if (!made.blob || made.blob.size > LIBRARY_BYTES) throw new Error("This film is too large for the Library.");
    if (await look()) return "";
    var name = filename(t) + (sound ? made.type === "audio/mp4" ? ".m4a" : ".wav" : ".mp4");
    var r = await fetch("/api/buzzy/assets", { method: "POST", credentials: "same-origin", body: made.blob,
      headers: { "content-type": sound ? made.type : "video/mp4", "x-bz-path": encodeName("Finished books/" + name), "x-bz-note": sound ? "The finished audiobook" : "The finished video of the book" } });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok || !j.id) throw new Error("The Library didn't take the film.");
    var noted = await fetch(api, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "film", asset: j.id, version: version }) });
    if (!noted.ok) throw new Error("The book didn't take note of its film.");
    return "kept";
  }
  // A header takes plain letters only.
  function encodeName(name) { return name.normalize("NFKD").replace(/[\u2010-\u2015]/g, "-").replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim(); }
  // The player's own look: dark, square corners (the owner's design rules), its buttons styled here
  // so the page's own button style (and shapes.js, which reads a button's border once) never reaches them.
  var styled = false;
  function styleOnce() {
    if (styled || typeof document === "undefined") return;
    styled = true;
    var css = document.createElement("style");
    css.textContent =
      ".bz-videobook{background:#000;color:#E8E8E8;font:13px/1.4 Inter,system-ui,sans-serif;border-radius:0}" +
      ".bz-videobook canvas{border-radius:0}" +
      ".bz-videobook>div{padding:6px 8px}" +
      ".bz-videobook button{font:inherit;font-weight:600;color:#E8E8E8;background:#1c1c1c;border:1px solid #3a3a3a;border-radius:0;padding:4px 10px;cursor:pointer}" +
      ".bz-videobook button:hover{border-color:#FFC107;color:#fff}" +
      ".bz-videobook button[aria-pressed=true]{border-color:#FFC107}" +
      ".bz-videobook input[type=range]{accent-color:#FFC107}" +
      ".bz-videobook [role=status]{color:#9A9A9A;min-height:1.2em}" +
      ".bz-videobook>div:last-child button{margin:0 6px 6px 0;background:#141414}" +
      ".bz-videobook:fullscreen{display:flex;flex-direction:column;justify-content:center}" +
      ".bz-videobook:fullscreen canvas{max-height:calc(100vh - 60px);object-fit:contain}";
    document.head.appendChild(css);
  }
  function mount(container, options) {
    options = options || {}; var timeline = options.timeline || null, audio = null, cache = {}, images = {}, pending = {}, failed = {}, sources = [];
    var playing = false, position = 0, started = 0, loading = false, error = null, destroyed = false, generation = 0, raf = 0;
    var audioOnly = options.audioOnly === true;
    var cc = true; try { cc = localStorage.getItem("bz.vb.cc") !== "0"; } catch (_) { /* not available here */ }
    var wrapper = document.createElement("div"), canvas = document.createElement("canvas"), controls = document.createElement("div"), status = document.createElement("div"), chapters = document.createElement("div");
    styleOnce();
    wrapper.className = "bz-videobook" + (options.compact ? " bz-videobook-compact" : ""); canvas.width = options.compact ? 480 : 1280; canvas.height = options.compact ? 270 : 720;
    canvas.style.cssText = "display:block;width:100%;height:auto;aspect-ratio:16/9;background:#0a0a0a"; canvas.setAttribute("aria-label", audioOnly ? "Audiobook title" : "Video book picture");
    controls.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap"; status.setAttribute("role", "status");
    function button(label) { var b = document.createElement("button"); b.type = "button"; b.textContent = label; controls.appendChild(b); return b; }
    var playButton = button(audioOnly ? "Listen" : "Play"), scrub = null, clock = document.createElement("span"), ccButton = null;
    if (!options.compact) { scrub = document.createElement("input"); scrub.type = "range"; scrub.min = "0"; scrub.step = "0.01"; scrub.value = "0"; scrub.setAttribute("aria-label", "Position"); scrub.style.flex = "1"; controls.appendChild(scrub); }
    controls.appendChild(clock); if (!options.compact) ccButton = button("CC"); var fullButton = button("Full screen");
    wrapper.appendChild(canvas); wrapper.appendChild(controls); wrapper.appendChild(status); if (!options.compact) wrapper.appendChild(chapters); container.appendChild(wrapper);
    function now() { return playing && audio ? Math.min(duration(timeline), position + audio.currentTime - started) : position; }
    function notify() { if (options.onState) options.onState({ playing: playing, time: now(), loading: loading, error: error }); }
    function fmt(n) { n = Math.floor(Math.max(0, n)); return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0"); }
    function stopSources() { sources.forEach(function (s) { try { s.stop(); } catch (_) { /* not available here */ } }); sources = []; }
    // Real video runs along with the sound while it plays, and stands at the right moment when it doesn't.
    function films(time) {
      (timeline.shots || []).forEach(function (s, i) {
        var v = images[s.id]; if (!isFilm(v)) return;
        var spot = filmAt(v, s, time, i === timeline.shots.length - 1);
        if (!spot.shown || !playing) { if (!v.paused) v.pause(); if (spot.shown && !v.seeking && Math.abs(v.currentTime - spot.at) > 0.05) v.currentTime = spot.at; return; }
        if (v.paused) { v.playbackRate = spot.rate; v.currentTime = spot.at; var p = v.play(); if (p && p.catch) p.catch(function () { /* the next frame tries again */ }); }
        else if (!v.seeking && Math.abs(v.currentTime - spot.at) > 0.3) v.currentTime = spot.at;
      });
    }
    function render() {
      if (!timeline || destroyed) return; var time = now(), end = duration(timeline);
      films(time);
      drawFrame(canvas.getContext("2d"), timeline, images, time === end && end ? Math.max(0, end - 0.00001) : time, canvas.width, canvas.height, { captions: cc });
      clock.textContent = fmt(time) + " / " + fmt(end); if (scrub) { scrub.max = String(end); scrub.value = String(time); }
      playButton.textContent = playing ? "Pause" : audioOnly ? "Listen" : "Play"; if (ccButton) { ccButton.setAttribute("aria-pressed", String(cc)); ccButton.textContent = cc ? "CC on" : "CC off"; }
      if (loading) status.textContent = status.dataset.loadingText || "Loading…";
      else if (error) status.textContent = error;
      else if (!timeline.complete && time >= end) status.textContent = "Still making the rest…";
      else status.textContent = "";
    }
    function windowPictures(time) {
      if (!timeline) return Promise.resolve(); var shots = timeline.shots || [], wanted = {};
      shots.forEach(function (s) { if (s.end + (s.fade || 0) >= time - 10 && s.start <= time + 40) wanted[s.id] = s; });
      Object.keys(images).forEach(function (id) { if (!wanted[id]) { images[id].close(); delete images[id]; } });
      Object.keys(wanted).forEach(function (id) {
        if (images[id] || pending[id] || failed[id]) return;
        var shot = wanted[id]; pending[id] = picture(shot).then(function (img) {
          delete pending[id]; if (destroyed || !timeline || (timeline.shots || []).indexOf(shot) < 0 || shot.end + (shot.fade || 0) < now() - 10 || shot.start > now() + 40) img.close(); else { images[id] = img; if (isFilm(img)) img.addEventListener("seeked", function () { if (!playing) render(); }); }
          render();
        }).catch(function () { delete pending[id]; failed[id] = true; render(); });
      });
      var current = shots.findIndex(function (s, i) { return s.start <= time && time < s.end + (i === shots.length - 1 ? 0 : (s.fade || 0)); });
      if (current < 0) current = shots.findIndex(function (s) { return s.start > time; });
      var required = []; if (current >= 0) { if (pending[shots[current].id]) required.push(pending[shots[current].id]); if (shots[current + 1] && pending[shots[current + 1].id]) required.push(pending[shots[current + 1].id]); }
      return Promise.all(required);
    }
    function loop() {
      if (destroyed || !playing) return;
      if (now() >= duration(timeline)) { position = duration(timeline); playing = false; stopSources(); render(); notify(); return; }
      windowPictures(now()); render(); notify(); raf = requestAnimationFrame(loop);
    }
    async function play() {
      if (destroyed || !timeline || playing) return;
      var token = ++generation; error = null;
      try {
        var A = window.AudioContext || window.webkitAudioContext; if (!A) throw new Error("This browser cannot play the sound.");
        if (!audio) audio = new A(); await audio.resume();
        // At the end (of the book, or of what is made so far): play again from the start.
        if (position >= duration(timeline) - 0.05) position = 0;
        loading = true; status.dataset.loadingText = "Loading…"; render(); notify();
        await Promise.all([windowPictures(position), sounds(timeline, audio, null, function (p) { if (token === generation) { status.dataset.loadingText = "Loading sound… " + Math.round(p * 100) + "%"; render(); } }, cache)]);
        if (destroyed || token !== generation) return;
        loading = false; started = audio.currentTime; sources = schedule(audio, timeline, cache, position, audio.destination); playing = true; render(); notify(); loop();
      } catch (e) { if (token !== generation || destroyed) return; loading = false; error = e.message || "Could not play this video book."; render(); notify(); }
    }
    function pause() { generation++; if (playing) position = now(); playing = false; loading = false; stopSources(); if (raf) cancelAnimationFrame(raf); render(); notify(); }
    function seek(sec) { var resume = playing; pause(); position = clamp(Number(sec) || 0, 0, timeline ? duration(timeline) : 0); windowPictures(position); render(); notify(); if (resume) play(); }
    function chapterList() {
      while (chapters.firstChild) chapters.removeChild(chapters.firstChild);
      (timeline.chapters || []).forEach(function (c) { var b = document.createElement("button"); b.type = "button"; b.textContent = c.title || fmt(c.start); b.addEventListener("click", function () { seek(c.start); }); chapters.appendChild(b); });
    }
    function refresh(next) {
      var resume = playing; pause(); timeline = next; position = clamp(position, 0, duration(next));
      Object.keys(images).forEach(function (id) { images[id].close(); }); images = {}; failed = {}; chapterList(); windowPictures(position); render(); notify(); if (resume) play();
    }
    playButton.addEventListener("click", function () { if (playing || loading) pause(); else play(); });
    if (scrub) scrub.addEventListener("input", function () { seek(Number(scrub.value)); });
    if (ccButton) ccButton.addEventListener("click", function () { cc = !cc; try { localStorage.setItem("bz.vb.cc", cc ? "1" : "0"); } catch (_) { /* not available here */ } render(); });
    fullButton.addEventListener("click", function () { if (wrapper.requestFullscreen) { var p = wrapper.requestFullscreen(); if (p && p.catch) p.catch(function () {}); } });
    if (timeline) { chapterList(); windowPictures(position); render(); notify(); }
    else {
      loading = true; status.textContent = "Loading…"; notify();
      load(options.timelineUrl || "/api/buzzy/video-books/" + encodeURIComponent(options.id) + "/timeline").then(function (t) { if (destroyed) return; loading = false; refresh(t); }).catch(function (e) { if (destroyed) return; loading = false; error = e.message; status.textContent = error; notify(); });
    }
    function setAudioOnly(on) {
      audioOnly = on === true;
      canvas.setAttribute("aria-label", audioOnly ? "Audiobook title" : "Video book picture");
      playButton.textContent = playing ? "Pause" : audioOnly ? "Listen" : "Play";
    }
    return { play: play, pause: pause, seek: seek, refresh: refresh, setAudioOnly: setAudioOnly, destroy: function () { pause(); destroyed = true; Object.keys(images).forEach(function (id) { images[id].close(); }); if (audio) audio.close(); wrapper.remove(); }, get time() { return now(); }, get playing() { return playing; } };
  }
  window.BeeZillaVideoBook = { mount: mount, load: load, vtt: vtt, drawFrame: drawFrame, exportAudio: exportAudio, exportMp4: exportMp4, keep: keep, keeps: keeps, versionOf: versionOf, bitrateFor: bitrateFor, filename: filename, levelled: levelled, audioEncoderFor: audioEncoderFor };
})();
