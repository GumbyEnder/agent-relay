/**
 * On the beat: BeeZilla counts out loud in exact time (docs/beezilla/ON-THE-BEAT.md).
 *
 * The server sends a set: BeeZilla's own voice saying each word once, and how far into each clip the
 * word is HEARD to happen (src/lib/buzzy/beatCut.ts). This file puts those moments on the beat. The
 * sound card's clock owns the time: every word is handed to it well over a minute ahead, with the
 * exact second it is due, so a busy page, a tab in the background or a lost connection moves nothing.
 *
 * Every due time is counted from one fixed moment (start + n beats), never from the word before, so
 * nothing adds up. A change (slower, five counts, stop) takes back the words not yet begun and lays
 * them out anew from a beat of the old grid: the change itself is on time too.
 *
 * BeeZilla can say something else in the middle (cover): the beat goes on without a sound, and the
 * words come back at the start of the next part, where they would have been anyway.
 */
(function (root) {
  "use strict";

  var AHEAD = 75;       // seconds laid out in advance: a hidden tab's timers may run only once a minute
  var LOOK = 400;       // ms between looks
  var LEAST = 0.12;     // a word needs this long, in seconds, to be handed over in time
  var LONGEST = 600;    // seconds; a session nobody ends is ended (onBeat.ts LONGEST_SECONDS)
  var FASTEST = 0.6, SLOWEST = 2;

  // ── What they say while it counts ───────────────────────────────────────
  function words(text) {
    return String(text || "").toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);
  }
  var SMALL = /^(?:ok|okay|please|now|and|so|hey|beezilla|alright|all right|well|um+|uh+|oh|just|can you|could you|can we|could we|let's|lets|i want you to|i need you to|go|a bit|a little|bit|little|much|way|thanks|thank you|there|that's|it's|you're|counting)\s+|\s+(?:please|now|beezilla|thanks|thank you|okay|ok|then|for me|a bit|a little|bit)$/;
  function core(text) {
    var t = words(text).join(" "), was;
    do { was = t; t = t.replace(SMALL, " ").trim(); } while (t !== was && t);
    return t || was;
  }
  var STOP = /^(?:stop(?: it| that| this| counting| talking| the (?:count|counting|exercise|session|breathing))?|enough|(?:that's )?(?:enough|good enough|all|it)|i'm (?:done|good|finished|ready to stop)|we're done|done|all done|finish(?:ed)?(?: up)?|end(?: it| this| here| the (?:session|exercise))?|quit|cancel(?: it| that| this)?|no more|pause(?: it)?|wait(?: wait| a (?:second|minute|moment))?|hold (?:on|up)|hang on|one (?:second|sec|minute|moment)|quiet|shh+|shush|be quiet|silence)$/;
  var SLOWER = /^(?:slower|more slowly|slow(?: it)? down|slow|too fast|not so fast|(?:make it|do it|a bit|count) slower|more time)$/;
  var FASTER = /^(?:faster|quicker|speed(?: it)? up|too slow|not so slow|(?:make it|do it|a bit|count) (?:faster|quicker))$/;
  var LAST = /^(?:(?:this is )?(?:the |my |one |our )?last (?:one|round|time)|finish (?:this|the) (?:round|one)|(?:stop )?after this(?: one| round)?|stop at the end(?: of (?:this|the) round)?)$/;
  var MORE = /^(?:do |give me |keep going for )?(one|another|two|three|four|five|six|seven|eight|nine|ten|\d+)(?: more)?(?: (?:round|rounds|time|times))?(?: more)?$/;
  var ON = /^(?:keep (?:going|it going|on)|don't stop|go on|continue|carry on|keep counting)$/;
  var NUMBER = { one: 1, another: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  var COUNTED = /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|\d+|in|out|hold|breathe|breath|inhale|exhale|and|to|too|for|rest)$/;
  var SHORT = /^(?:m+h*m+|m+|hm+|uh|huh|u+h+|a+h+|oh|ooh|yeah|yep|yes|yup|ok|okay|right|sure|cool|nice|great|good|wow|perfect|lovely|thanks|thank|you|i|see|got|it|this|that|that's|is|feels|feel|better|much|relaxing|so)$/;

  // Somebody who isn't well: nothing goes on over that.
  var UNWELL = /\b(?:dizzy|faint(?:ing)?|light ?headed|pass(?:ing)? out|(?:can't|cannot|can not|hard to|trouble) (?:breathe|breathing)|chest|hurts?|hurting|pain|panic(?:king)?|sick|nause\w+|numb|tingl\w+|scared|help|emergency|not (?:ok|okay|well|feeling (?:good|well))|don't feel (?:good|well|right)|heart (?:is )?(?:racing|pounding))\b/;

  /**
   * What to do about words heard while it counts:
   *   { do: "stop" | "slower" | "faster" | "last" | "on" }, { do: "more", n }   done here, on the beat
   *   { do: "nothing" }   counting along, its own words coming back, "mm-hm", "that feels nice"
   *   { do: "care" }      they are not well: the count stops, and BeeZilla answers
   *   { do: "ask" }       anything else: BeeZilla answers it, and the count comes back after
   */
  function command(text) {
    var all = words(text), t = core(text);
    if (!all.length) return { do: "nothing" };
    if (UNWELL.test(all.join(" "))) return { do: "care" };
    if (all.length <= 9) {
      if (STOP.test(t) || STOP.test(all.join(" "))) return { do: "stop" };
      if (SLOWER.test(t)) return { do: "slower" };
      if (FASTER.test(t)) return { do: "faster" };
      if (LAST.test(t)) return { do: "last" };
      if (ON.test(t)) return { do: "on" };
      var m = /more|round|another|times?\b/.test(t) && MORE.exec(t);
      if (m) return { do: "more", n: NUMBER[m[1]] || Number(m[1]) || 1 };
    }
    if (all.every(function (w) { return COUNTED.test(w); })) return { do: "nothing" };
    if (all.length <= 5 && all.every(function (w) { return SHORT.test(w); })) return { do: "nothing" };
    return { do: "ask" };
  }

  // ── The clock ───────────────────────────────────────────────────────────
  function unpack(ctx, clip) {
    var bin = root.atob(clip.b64), n = bin.length >> 1, buf = ctx.createBuffer(1, Math.max(1, n), clip.rate || 24000), ch = buf.getChannelData(0);
    for (var i = 0; i < n; i++) {
      var v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
      ch[i] = (v >= 32768 ? v - 65536 : v) / 32768;
    }
    return { say: clip.say, buffer: buf, at: Math.max(0, (Number(clip.at) || 0) / 1000) };
  }

  /**
   * set:  { name, plan, beat, parts: [[clip number, …], …], clips: [{ say, b64, at, rate }], rounds, end, gain }
   * opts: { ctx, to: the node the sound goes into, at: when the first word is due (context time),
   *         ended(why, state): "done" | "stopped" }
   */
  function create(set, opts) {
    var ctx = opts.ctx, level = ctx.createGain(), hush = ctx.createGain(), on = true, covered = false;
    var loud = Math.pow(10, Math.max(-9, Math.min(9, Number(set.gain) || 0)) / 20);
    level.gain.value = loud;
    hush.connect(level);
    level.connect(opts.to);

    var plan, clips, parts, flat, beat, endClip;
    function take(s) {
      plan = s.plan;
      clips = s.clips.map(function (c) { return unpack(ctx, c); });
      parts = s.parts;
      flat = [];
      parts.forEach(function (p, i) { p.forEach(function (c, k) { flat.push({ clip: c, part: i, count: k }); }); });
      beat = Math.max(FASTEST, Math.min(SLOWEST, Number(s.beat) || 1));
      endClip = s.end == null ? null : s.end;
    }
    take(set);

    var began = opts.at;                  // when the first word is due
    var anchor = { at: opts.at, n: 0 };   // the next word is due at anchor.at + n beats
    var pos = 0, round = 0;               // that word: its place in the round, and which round
    var rounds = set.rounds == null ? null : set.rounds;   // how many in all; null: no end
    var laid = [];                        // words handed over, until 3 s after their beat
    var closed = false;                   // the last word is handed over
    var timer = 0, seenAt = 0, seenClock = 0;

    function due() { return anchor.at + anchor.n * beat; }
    function lay(c, at, start, what) {
      var src = ctx.createBufferSource(), now = ctx.currentTime, till = at + beat - 0.05;
      src.buffer = c.buffer;
      // At a quick pace a long word fades before the next one starts, so two are never heard at once.
      if (!what.end && start + c.buffer.duration > till) {
        var g = ctx.createGain();
        g.gain.setValueAtTime(1, till - 0.06);
        g.gain.linearRampToValueAtTime(0, till);
        src.connect(g);
        g.connect(hush);
      } else src.connect(hush);
      // Too late to begin at its beginning (only the very first word can be): begin inside it, so its beat still holds.
      if (start >= now) src.start(start); else src.start(now, Math.min(c.buffer.duration, now - start));
      what.src = src; what.at = at; what.from = start; what.say = c.say;
      src.onended = function () { if (what.last && on) finish("done"); };
      laid.push(what);
    }
    function fill() {
      var now = ctx.currentTime;
      while (laid.length && laid[0].at < now - 3) laid.shift();
      while (!closed && due() < now + AHEAD) {
        if (pos === 0 && (rounds !== null ? round >= rounds : due() - began >= LONGEST)) {
          closed = true;
          // The closing words begin on the beat; without any, the last count is the end.
          if (endClip !== null) lay(clips[endClip], due(), due(), { round: round, pos: 0, part: 0, count: 0, end: true, last: true });
          else if (laid.length) laid[laid.length - 1].last = true;
          break;
        }
        var w = flat[pos], c = clips[w.clip];
        lay(c, due(), due() - c.at, { round: round, pos: pos, part: w.part, count: w.count, end: false, last: false });
        anchor.n++;
        if (++pos === flat.length) { pos = 0; round++; }
      }
    }
    /** Take back `w` and every word after it: what is laid out next is due when `w` was, and is what `w` was. */
    function back(w) {
      laid.splice(laid.indexOf(w)).forEach(function (x) { x.src.onended = null; try { x.src.stop(); } catch (_) { /* never began */ } x.src.disconnect(); });
      anchor = { at: w.at, n: 0 };
      pos = w.pos; round = w.round;
      closed = false;
    }
    /** The first word not begun that opens a part (or a round), or the closing words. */
    function next(ofRound) {
      var soon = ctx.currentTime + LEAST;
      for (var i = 0; i < laid.length; i++) if (laid[i].from > soon && (ofRound ? laid[i].pos : laid[i].count) === 0) return laid[i];
      return null;
    }
    /** The word being heard now, or null before the first. */
    function current() {
      var now = ctx.currentTime, w = null;
      for (var i = 0; i < laid.length && laid[i].at <= now; i++) w = laid[i];
      return w;
    }

    function look() {
      if (!on) return;
      var clock = ctx.currentTime, real = root.performance ? root.performance.now() / 1000 : clock;
      if (ctx.state === "running") {
        // The sound stood still while time went on (a phone was locked, a call came in): the breath they were on
        // is long over, so that round starts again from its top.
        if (seenAt && real - seenAt - (clock - seenClock) > 1.2 && current()) {
          var w = null;
          for (var i = 0; i < laid.length && !w; i++) if (laid[i].from > clock) w = laid[i];
          if (w && !w.end) { back(w); pos = 0; anchor = { at: clock + 0.8, n: 0 }; }
        }
        seenAt = real; seenClock = clock;
      }
      fill();
    }

    function state() {
      var w = current(), now = ctx.currentTime;
      // A round is done once its last word has had its beat.
      var done = !w ? 0 : w.round + (!w.end && w.pos === flat.length - 1 && now >= w.at + beat ? 1 : 0);
      return { on: on, plan: plan, beat: beat, rounds: done, of: rounds, part: w ? w.part : -1, count: w ? w.count : -1,
               say: w ? w.say : "", covered: covered, seconds: Math.max(0, Math.round((now - began) * 10) / 10) };
    }
    function finish(why) {
      if (!on) return;
      var was = state(), t = ctx.currentTime;
      on = false;
      was.on = false;
      root.clearInterval(timer);
      laid.forEach(function (x) { x.src.onended = null; });
      if (why === "stopped") {
        level.gain.cancelScheduledValues(t);
        level.gain.setValueAtTime(level.gain.value, t);
        level.gain.linearRampToValueAtTime(0, t + 0.06);
        laid.forEach(function (x) { try { x.src.stop(t + 0.08); } catch (_) { /* over already */ } });
        root.setTimeout(function () { level.disconnect(); }, 200);
      } else level.disconnect();
      laid = [];
      if (opts.ended) opts.ended(why, was);
    }

    fill();
    timer = root.setInterval(look, LOOK);
    return {
      state: state,
      look: look,
      /** What it says, for telling its own words from theirs. */
      said: function () { return flat.map(function (w) { return clips[w.clip].say; }).join(" "); },
      /** Another speed from the next part on. No beat is lost: that part begins exactly when it would have. */
      pace: function (seconds) {
        var b = Math.max(FASTEST, Math.min(SLOWEST, seconds)), w = next(false);
        if (!on || b === beat || !w || w.end) return false;
        back(w);
        beat = b;
        fill();
        return true;
      },
      /** How many more rounds after this one; null for no end. */
      more: function (n) {
        if (!on) return;
        var w = current(), soon = ctx.currentTime + LEAST;
        rounds = n === null ? null : (w ? Math.min(w.round, rounds === null ? w.round : rounds - 1) : 0) + 1 + n;
        for (var i = 0; i < laid.length; i++) {
          laid[i].last = laid[i].end;
          if (laid[i].from > soon && (laid[i].end || (rounds !== null && laid[i].round >= rounds))) { back(laid[i]); break; }
        }
        // Without closing words nothing had to be taken back: it simply goes on after the last count.
        if (closed && !(laid.length && laid[laid.length - 1].end)) closed = false;
        fill();
      },
      /**
       * Another pattern, without a gap. The same breaths with other counts change at the next part;
       * a different way of breathing waits for the round to end.
       */
      change: function (s) {
        if (!on) return false;
        var same = s.parts.length === parts.length && s.parts.every(function (p, i) { return s.clips[p[0]].say === clips[parts[i][0]].say; });
        var w = next(!same) || next(false);
        if (!w) return false;
        back(w);
        var part = same && !w.end ? w.part : 0;
        take(s);
        pos = parts.slice(0, part).reduce(function (n, p) { return n + p.length; }, 0);
        rounds = s.rounds == null ? null : round + s.rounds;
        fill();
        return true;
      },
      /** BeeZilla says something else now (true), or has said it (false): the words come back with the next part. */
      cover: function (yes) {
        if (!on || yes === covered) return;
        covered = yes;
        var t = ctx.currentTime, g = hush.gain, w = yes ? null : next(false);
        g.cancelScheduledValues(t);
        if (yes) g.setTargetAtTime(0, t, 0.02);
        else { g.setValueAtTime(0, t); g.setValueAtTime(1, w ? Math.max(t, w.from - 0.005) : t); }
      },
      /** Make room for their voice, or take it back. Never a pause. */
      duck: function (v) { if (on) level.gain.setTargetAtTime(v * loud, ctx.currentTime, 0.04); },
      stop: function () { finish("stopped"); },
      /** For the checks: every word handed over, until 3 s after its beat. */
      laid: function () { return laid.map(function (w) { return { say: w.say, at: w.at, from: w.from, part: w.part, count: w.count, round: w.round, end: w.end }; }); },
    };
  }

  root.BeeZillaBeat = { create: create, command: command, AHEAD: AHEAD, LONGEST: LONGEST };
})(typeof window !== "undefined" ? window : globalThis);
