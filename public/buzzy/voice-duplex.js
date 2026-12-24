/**
 * Live talk: who has the floor while two people talk at once.
 *
 * Talk to BeeZilla takes turns: it listens, then it speaks, and a loud sound over the reply cuts
 * it off. Live talk listens all the time, also while BeeZilla speaks, and decides what a sound
 * over the reply means:
 *
 *   a click, a cough, BeeZilla's own voice coming back  → nothing happens
 *   "uh-huh", "right", "okay"                           → BeeZilla turns itself down, then carries on
 *   anything else, or more than a moment of talking     → BeeZilla pauses; if the words are real it
 *                                                         stops for good and answers them
 *
 * Pausing before stopping is the point: a wrong guess costs half a second, never the reply.
 *
 * This file knows nothing about the page or the network. talk.html feeds it every microphone frame
 * and hands it the few things it may do (`io`), so scripts/test-sweep-live-duplex.mjs can run it on
 * made-up sound. All its clocks count audio, not wall time: the same sound always gives the same
 * decisions. Split and meeting point: docs/full-duplex-voice-split.md.
 */
(function (root) {
  "use strict";

  var PRE_MS = 650;          // kept from before the first loud frame: the head of the first word
  var START_FRAMES = 3;      // loud frames (about 43 ms each) before it counts as someone speaking
  var MIN_VOICED_MS = 110;   // less than this in all is a click, not a word
  var YIELD_MS = 700;        // this much talking over the reply pauses it without waiting for words
  var END_OVER_MS = 450;     // quiet that ends a short sound over the reply
  var END_MS = 800;          // quiet that ends what someone is saying
  var MORE_MS = 1300;        // extra wait after "and…", "because…", "the…"
  var MAX_MS = 25000;        // one piece of speech; longer talk goes on in the next piece
  var GRACE_MS = 350;        // the start of a reply teaches how loud it comes back, it is no speech
  var FLOOR_MIN = 0.012, FLOOR_MAX = 0.06, ECHO_CAP = 0.5;

  // ── Words ────────────────────────────────────────────────────────────────
  function plain(text) {
    return String(text || "").toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
  }
  // What people say to show they are listening. Longest first, so "got it" is not "got" + "it".
  var NODS = ["that makes sense", "makes sense", "keep going", "go ahead", "uh huh", "mm hmm", "mm hm", "got it", "i see",
    "go on", "of course", "thank you", "all right", "oh wow", "uhhuh", "mhmm", "mhm", "mmhm", "mmm", "mm", "hmm", "hm",
    "yeah", "yep", "yup", "yes", "okay", "ok", "right", "sure", "alright", "cool", "nice", "great", "good", "perfect",
    "wow", "oh", "ah", "aha", "gotcha", "exactly", "totally", "true", "thanks", "interesting", "really", "you", "uh", "um", "er", "erm"];
  var NOD = new RegExp("^(?:(?:" + NODS.join("|") + ")(?: |$))+$");
  var FILLER = /^(?:(?:uh|um|er|erm|hm|hmm|mm|mmm|ah|oh)(?: |$))+$/;
  function isNod(text) { var p = plain(text); return !!p && p.split(" ").length <= 6 && NOD.test(p); }
  // A lone "you" is what a transcriber writes for a room with nobody speaking in it.
  function isFiller(text) { var p = plain(text); return !p || p === "you" || FILLER.test(p); }
  // A sentence that is plainly not over. Only words that cannot end one: "turn it on" can.
  function unfinished(text) {
    var t = String(text || "").trim();
    if (/[?!]$/.test(t)) return false;
    return /(?:,|\.\.\.|…|-)$/.test(t) || /(?:^| )(?:and|but|or|because|the|a|an|of|with|my|your|if|um|uh)$/.test(plain(t));
  }
  // The reply itself, back through the speakers and written down as if the person had said it.
  // Four words at least: "the first one" said back to BeeZilla is an answer, not an echo.
  function isEcho(text, spoken) {
    var w = plain(text).split(" "), s = " " + plain(spoken) + " ";
    if (w.length < 4 || s.length < 6) return false;
    var hit = 0;
    for (var i = 0; i + 1 < w.length; i++) if (s.indexOf(" " + w[i] + " " + w[i + 1] + " ") >= 0) hit++;
    return hit / (w.length - 1) >= 0.8;
  }

  // ── The floor ────────────────────────────────────────────────────────────
  /**
   * io.rate          samples a second of the frames fed in
   * io.phase()       "listening" | "thinking" | "speaking", BeeZilla's side of the conversation
   * io.far()         how loud BeeZilla is right now, 0 to 1, as it leaves this page
   * io.words(f32)    a promise of the words in this sound; "" when there are none, null when it failed
   * io.saying()      the text being spoken, to know its echo by
   * io.duck(on)      turn the reply down, or back up
   * io.hold()        pause the reply where it is
   * io.release()     go on from there, at full level
   * io.cut(keep)     stop this reply for good (keep: its words may still finish, only the sound stops)
   * io.send(text)    the person's turn
   * io.missed()      something was said and could not be understood
   * io.changed()     hearing, ducked or queued changed
   */
  function create(io) {
    var pre = [], preMs = 0, floor = 0.004, echo = 0, farPk = 0, inE = 0, outE = 0, hits = 0;
    var clock = 0, lastPhase = "listening", spokeAt = 0, quietSince = 0;
    var cur = null, chain = Promise.resolve(), reading = 0, over = false;
    var said = [], sendAt = 0;
    var st = { hearing: false, ducked: false, held: false, queued: 0 };
    var stats = { starts: 0, clicks: 0, nods: 0, echoes: 0, empty: 0, pauses: 0, cuts: 0, sent: 0, missed: 0 };

    function set(k, v) { if (st[k] !== v) { st[k] = v; if (!over) io.changed(); } }
    function duck(on) { if (st.ducked !== on) { io.duck(on); set("ducked", on); } }
    function carryOn() {
      // Someone talking again already has the reply turned down; leave it so for them.
      if (cur && cur.over) return;
      if (st.held) { set("held", false); io.release(); }
      duck(false);
    }
    function cut(keep) {
      stats.cuts++;
      io.cut(keep);
      set("held", false);
      set("ducked", false);
    }

    // The share of the reply that comes back in, with the room's own noise taken off first.
    function back(rms, far) { return Math.min(ECHO_CAP, Math.max(0, rms - floor * 1.5) / far); }
    // Learned from a stretch of sound, never from one frame: what comes in is a little later than
    // what went out, so single frames give ratios four times too high, and a short "stop" is then
    // taken for the reply.
    function listenBack(rms, out, quick) {
      if (out <= 0.005 && outE < 1e-4) return;
      var a = quick ? 0.3 : 0.06;
      inE += (rms * rms - inE) * a;
      outE += (out * out - outE) * a;
      if (outE > 4e-4) echo = Math.min(ECHO_CAP, Math.sqrt(Math.max(0, inE - floor * floor * 2) / outE));
    }
    function threshold(far, inside) {
      var t = Math.min(FLOOR_MAX, Math.max(FLOOR_MIN, floor * 3));
      if (far > 0.005) t = Math.max(t, floor * 1.5 + far * echo * 2);
      return inside ? t * 0.6 : t;
    }

    function feed(chunk) {
      if (over || !chunk || !chunk.length) return;
      var ms = (chunk.length / io.rate) * 1000, sq = 0;
      for (var i = 0; i < chunk.length; i++) sq += chunk[i] * chunk[i];
      var rms = Math.sqrt(sq / chunk.length), phase = io.phase();
      // Sound takes a moment from the speaker to the microphone and rings on in the room, so the
      // reply is judged by its loudest in the last few frames, not by this instant.
      var out = io.far() || 0, far = farPk = Math.max(out, farPk * 0.85);
      clock += ms;
      if (phase === "speaking" && lastPhase !== "speaking") spokeAt = clock;
      lastPhase = phase;
      var grace = phase === "speaking" && clock - spokeAt < GRACE_MS && !cur;

      if (grace) {
        listenBack(rms, out, true);
        hits = 0;
      }
      var loud = !grace && rms > threshold(far, !!cur);
      if (!cur) {
        pre.push(chunk); preMs += ms;
        while (preMs - (pre[0].length / io.rate) * 1000 > PRE_MS) { preMs -= (pre[0].length / io.rate) * 1000; pre.shift(); }
        if (!loud && far <= 0.005) floor += (rms - floor) * (rms < floor ? 0.3 : 0.02);
        if (!loud) listenBack(rms, out, false);
        // A frame far over the line counts double: "stop" has one short vowel, and it has to be heard.
        hits = loud ? hits + (rms > threshold(far, false) * 2.5 ? 2 : 1) : Math.max(0, hits - 1);
        if (hits >= START_FRAMES) begin(phase);
      } else {
        cur.chunks.push(chunk); cur.ms += ms;
        if (loud) {
          cur.voiced += ms; cur.quiet = 0;
          if (far > 0.05) { cur.ratio += back(rms, far); cur.ratioN++; }
        } else cur.quiet += ms;
        // The reply began while they were already talking: they have the floor.
        if (phase === "speaking" && !cur.over) { cur.over = true; duck(true); }
        if (cur.over && phase === "speaking" && !st.held && cur.voiced >= YIELD_MS) {
          stats.pauses++;
          set("held", true);
          io.hold();
        }
        var enough = cur.over && !st.held ? END_OVER_MS : END_MS;
        if (cur.quiet >= enough) finish(false);
        else if (cur.ms >= MAX_MS) finish(true);
      }
      settle(phase);
    }

    function begin(phase) {
      stats.starts++;
      cur = { chunks: pre.slice(), ms: preMs, voiced: START_FRAMES * (pre[pre.length - 1].length / io.rate) * 1000, quiet: 0,
        over: phase === "speaking", from: phase, ratio: 0, ratioN: 0 };
      pre = []; preMs = 0; hits = 0;
      set("hearing", true);
      if (cur.over) duck(true);
    }

    function finish(goesOn) {
      var u = cur;
      cur = null;
      set("hearing", false);
      if (u.voiced < MIN_VOICED_MS) { stats.clicks++; carryOn(); return; }
      var total = 0, at = 0, i;
      for (i = 0; i < u.chunks.length; i++) total += u.chunks[i].length;
      var flat = new Float32Array(total);
      for (i = 0; i < u.chunks.length; i++) { flat.set(u.chunks[i], at); at += u.chunks[i].length; }
      reading++;
      // One after another, so two sentences can never swap places.
      var words = Promise.resolve().then(function () { return io.words(flat); }).catch(function () { return null; });
      chain = chain.then(function () { return words; }).then(function (text) {
        reading--;
        if (!over) heard(u, text, goesOn);
      });
    }

    function heard(u, text, goesOn) {
      var phase = io.phase(), t = String(text == null ? "" : text).trim();
      if (text === null) { stats.missed++; carryOn(); io.missed(); return; }
      if (u.over && isEcho(t, io.saying())) { stats.echoes++; learn(u); carryOn(); return; }
      if (isFiller(t)) { if (!t) { stats.empty++; if (u.over) learn(u); } else stats.nods++; carryOn(); return; }
      // A nod only counts as one while BeeZilla has the floor. When it has just finished with a
      // question, "yes" is the answer.
      var nod = isNod(t);
      if (nod && (phase !== "listening" || (u.over && !/\?["'”’)\]]*\s*$/.test(io.saying())))) { stats.nods++; carryOn(); return; }
      if (phase === "speaking") cut(false);
      said.push(t);
      set("queued", said.length);
      sendAt = clock + (goesOn || unfinished(t) ? MORE_MS : 0);
      settle(phase === "speaking" ? io.phase() : phase);
    }
    // It was the reply after all: next time that much of it is not taken for a person.
    function learn(u) {
      if (!u.ratioN || u.ratio / u.ratioN <= echo) return;
      echo = u.ratio / u.ratioN;
      inE = echo * echo * outE;
    }

    // Sends what was said once nobody is talking and BeeZilla is free to take it.
    function settle(phase) {
      if (over || !said.length) return;
      if (phase === "speaking" && !cur && !reading) { cut(true); return; }   // said while it was thinking
      if (phase !== "listening" || cur || reading || clock < sendAt) return;
      var text = said.join(" ");
      said = [];
      stats.sent++;
      set("queued", 0);
      io.send(text);
    }

    return {
      feed: feed,
      state: function () { return { hearing: st.hearing, ducked: st.ducked || st.held, queued: st.queued }; },
      stats: function () { return Object.assign({ echo: Math.round(echo * 1000) / 1000, floor: Math.round(floor * 1e4) / 1e4 }, stats); },
      idleMs: function () { return st.hearing || reading || lastPhase !== "listening" || said.length ? (quietSince = clock, 0) : clock - quietSince; },
      stop: function () { over = true; cur = null; said = []; },
      settled: function () { return chain; },
    };
  }

  // ── How much of a reply was heard ────────────────────────────────────────
  /**
   * The server says which stretch of the reply it is about to read (`say {at,len}`), then sends its
   * sound. So a moment in the sound can be turned back into a place in the words. A reply that is
   * spoken as it is written (no `say`) counts as one stretch that grows.
   */
  var CHARS_A_SECOND = 15;
  function heardOf() {
    var parts = [], total = 0, all = false;
    return {
      end: function () { all = true; },
      part: function (at, len) { parts.push({ at: at, len: len, from: total, dur: 0 }); },
      sound: function (seconds) { if (parts.length) parts[parts.length - 1].dur += seconds; total += seconds; },
      /** The words of `text` heard after `seconds` of sound, ending on a whole word. */
      upTo: function (text, seconds) {
        text = String(text || "");
        if (!(seconds > 0) || !text) return "";
        var end = 0;
        if (!parts.length) end = text.length * Math.min(1, seconds / Math.max(total, 0.001));
        for (var i = 0; i < parts.length; i++) {
          var p = parts[i];
          if (seconds <= p.from) break;
          // The last stretch may still be arriving: go by an ordinary speaking pace until it is in.
          var dur = i === parts.length - 1 && !all ? Math.max(p.dur, Math.min(p.len / CHARS_A_SECOND, p.dur + 4)) : p.dur;
          end = p.at + p.len * Math.min(1, (seconds - p.from) / Math.max(dur, 0.001));
        }
        end = Math.min(text.length, Math.floor(end));
        if (end < text.length) while (end > 0 && !/\s/.test(text.charAt(end))) end--;
        return text.slice(0, end).trim();
      },
    };
  }

  root.BeeZillaDuplex = { create: create, heardOf: heardOf, isNod: isNod, isFiller: isFiller, isEcho: isEcho, unfinished: unfinished };
})(typeof window !== "undefined" ? window : globalThis);
