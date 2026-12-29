/**
 * Live voice: the full duplex way to talk to BeeZilla (docs/beezilla/LIVE-VOICE.md).
 *
 * Decided 2026-12-23: BeeZilla has this beside dictation, and each keeps its own button.
 *
 * Dictation (talk.html) fills the box and waits for Send. Live voice never closes the
 * microphone: it hears you while BeeZilla is talking, so you can talk over it, say
 * "mm-hm" without stopping it, or carry on a sentence it answered too early. A pause
 * sends what you said; there is no Send.
 *
 * While BeeZilla counts on the beat (on-the-beat.js) nothing that is heard may hold it: a breath
 * is not a voice, "two, three" is somebody counting along, and "slower" is done on the beat.
 *
 * This file only decides. It is handed microphone frames and a `host` that can
 * transcribe, send a turn and turn the reply down, hold it, or stop it (talk.html
 * liveHost). All times are counted in audio, not on a clock, so a test can run a whole
 * conversation in milliseconds (scripts/test-live-voice.mjs).
 */
(function (root) {
  "use strict";

  var T = {
    preRoll: 500,          // kept from before the voice was noticed, so no first word is lost
    onset: 80,             // this much sound in a row opens an utterance
    speech: 200,           // less sound than this is a click or a knock, never words
    duck: 160,             // over BeeZilla's voice: turn it down…
    hold: 500,             // …then hold it
    ask: 300,              // quiet before the words so far are transcribed
    done: 600,             // quiet that ends a finished sentence
    normal: 900,           // quiet that ends anything else
    unfinished: 1700,      // quiet allowed after "and", "um" or a comma
    after: 4000,           // "stop, stop!" goes on for this long after the count has stopped
    lasting: 700,          // sound with no words has to last this long to be the room's own
    noWords: 5000,         // sound this long with no pause and no words yet: ask whether it is words at all
    longClip: 25000,       // a turn longer than this is transcribed in pieces
    nudge: 120000,         // nobody has spoken: say the microphone is still on
    end: 300000,           // nobody has spoken for five minutes: end by itself
    voice: 320,            // while it counts: this much of a VOICE is somebody talking. A breath has none, and one
                           // count coming back through the speakers has less
    room: 900,             // …and after this much, in one go, the count makes room for it
    breath: 900,           // while it counts: a longer sound without any voice in it is a breath, and nobody is asked
    tone: 60,              // while it counts: a sound with this much voice in it is a word
    soon: [200, 320],      // while it counts, a word is asked about when this much of it is said…
    over: 80,              // …and again after this much quiet, without waiting to see whether more comes
    retry: 1000,           // …and, if no "stop" has come back this long after the word ended, the whole clip once more
    hush: 160,             // a "stop" heard that early is believed after this much quiet…
    rest: 320,             // …when no more than this was said after the piece that was asked about, the end of the same word
    few: 1500,             // nobody needs longer than this to say it…
    guesses: 7,            // …or more guesses than this
    spare: 150,            // guesses for one count, so a room full of voices costs a cent at most
  };
  var VOICED = 0.5;        // how much a frame repeats itself, 0 to 1, for it to be a voice (Praat's own line is 0.45)
  var FLOOR_MIN = 0.012, FLOOR_MAX = 0.05, OVER_REPLY_MIN = 0.02, OVER_REPLY_MAX = 0.08;

  function words(text) {
    return String(text || "").toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);
  }

  // Listening noises: said while someone else talks, they mean "go on". Only the whole
  // utterance counts ("okay, stop" is not one), and only over BeeZilla's voice: with
  // nothing playing, "yes" is an answer.
  var GO_ON = "(?:m+h*m+|m+|hm+|uh huh|u+h+|a+h+|oh|yeah|yep|yes|yup|ok|okay|right|sure|cool|nice|great|good|wow|got it|i see|makes sense|go on|true|exactly)";
  var ONLY_GO_ON = new RegExp("^" + GO_ON + "(?: " + GO_ON + "){0,2}$");
  function isGoOn(text) {
    var t = words(text).join(" ");
    return ONLY_GO_ON.test(t) && !/^(?:uh uh|m+ m+)$/.test(t);   // "uh-uh" is a no
  }

  // "Stop" over BeeZilla's voice is done by stopping. It is not a message to answer.
  var HUSH = /^(?:(?:okay |ok |please )?(?:stop(?: talking| it)?|wait(?: wait)?|hold on|hang on|quiet|shh+|shush|pause|enough|that's enough|one (?:sec|second|moment|minute))(?: please| beezilla)?)$/;
  function isHush(text) { return HUSH.test(words(text).join(" ")); }
  // The one word that can't wait for its pause: nothing but "stop".
  var STOP = /^(?:(?:ok|okay|alright|no|now|and|please|wait|hey|oh|um|uh|beezilla) )*stop(?: (?:it|now|please|stop|thanks|thank you|beezilla))*$/;

  // How long a pause has to last before it ends the turn. A transcriber puts a full stop
  // after nearly anything, so the last word decides first.
  var TRAILING = /(?:^|\s)(?:and|or|but|so|because|cause|if|when|then|that|which|with|for|to|of|the|a|an|my|your|our|in|on|at|from|like|um+|uh+|er+|hmm+|well|i|is|are|was)$/;
  function pauseFor(text) {
    var t = String(text || "").trim();
    if (TRAILING.test(words(t).join(" ")) || /(?:,|…|\.\.\.|-|:)$/.test(t)) return T.unfinished;
    return /[.!?。！？]["'”’)]*$/.test(t) ? T.done : T.normal;
  }

  // BeeZilla's own voice coming back through the speakers (a room or browser that does not
  // cancel it): three words or more, and nearly all of them in what it has just said.
  function isEcho(text, said) {
    var w = words(text);
    if (w.length < 3) return false;
    var pool = " " + words(said).join(" ") + " ", hits = 0;
    for (var i = 0; i + 1 < w.length; i++) if (pool.indexOf(" " + w[i] + " " + w[i + 1] + " ") >= 0) hits++;
    return hits / (w.length - 1) >= 0.7;
  }

  // Turned down as soon as it is heard, that voice comes back as a word or two. Only words of the
  // reply, in its order, and never one a person cuts in with.
  var CUTS_IN = /^(?:no|nope|nah|yes|yeah|yep|why|what|when|where|who|how|really|stop|wait|hey|beezilla)$/;
  function isEchoBit(text, said) {
    var w = words(text), bit = w.join(" ");
    if (!w.length || w.length > 2 || CUTS_IN.test(bit)) return false;
    return (" " + words(said).join(" ") + " ").indexOf(" " + bit + " ") >= 0;
  }

  // Is there a voice in this frame? A voice repeats itself 75 to 400 times a second; breath, a cough's rush and
  // a fan do not, however loud they are. (Normalised autocorrelation, on the sound thinned to about 8 kHz.)
  function voiced(samples, rate) {
    var by = Math.max(1, Math.round(rate / 8000)), n = Math.floor(samples.length / by), x = new Float32Array(n), i, k, mean = 0;
    for (i = 0; i < n; i++) { var s = 0; for (k = 0; k < by; k++) s += samples[i * by + k]; x[i] = s / by; mean += x[i]; }
    mean /= n || 1;
    for (i = 0; i < n; i++) x[i] -= mean;
    var hz = rate / by, from = Math.floor(hz / 400), to = Math.min(Math.ceil(hz / 75), n >> 1), best = 0;
    for (k = from; k <= to; k++) {
      var xy = 0, xx = 1e-9, yy = 1e-9;
      for (i = 0; i + k < n; i++) { xy += x[i] * x[i + k]; xx += x[i] * x[i]; yy += x[i + k] * x[i + k]; }
      best = Math.max(best, xy / Math.sqrt(xx * yy));
    }
    return best;
  }

  /**
   * host:
   *   transcribe(samples, rate, soon) → Promise<string>   "" when nothing was said; rejects on failure. `soon`: a guess in
   *                             the middle of a word, asked for besides the real one
   *   send(text, heard)         → a turn starts; `heard` is where the last reply was cut off, or ""
   *   began(), dropped()        they started to speak; it came to nothing (a cough, a mm-hm)
   *   volume(0..1, count), hold(), resume()         the reply's sound; `count`: the loudness of the counting under it
   *   cut() → string            stop the reply and its turn; answers what was heard of it
   *   said(counts) → string     the words of the reply now playing; true: and the counts under it
   *   asking() → bool           the reply is on its last words, and they are a question
   *   counted(text, early) → string   while it counts, and for a moment after: "" when nothing is left to do about these
   *                             words (counting along, or "slower", done already), "ask" when BeeZilla has to answer
   *                             them, "care" when they are not well. `early`: they may go on, so only what no further
   *                             word can change is done; "wait" is for the end
   *   sounding() → bool         while it counts: a count can be heard right now, so this may be its own voice
   *   paint(state, caption)     listening | hearing | thinking | speaking | counting | held | muted | off
   *   say(message)              one line for the person
   *   ended(why)
   */
  function create(host) {
    var on = true, muted = false;
    var playing = false, busy = false, held = false, ducked = false, hushed = false;
    var counting = false;    // BeeZilla counts on the beat; `playing` is still only a reply
    var since = Infinity;    // ms since it stopped
    var along = false;       // the last words were counts: somebody counts along, or the room gives them back
    var spare = 0, era = 0;  // guesses left for this count, and which count it is
    var floor = 0.004, overMin = OVER_REPLY_MIN, playedMs = 0;
    var ring = [], ringMs = 0, run = 0;
    var u = null;            // the utterance being said now
    var waiting = "";        // said while a turn was running; sent when it ends
    var heard = "";          // where BeeZilla was cut off, for the next turn
    var idle = 0, nudged = false, failures = 0, seq = 0;
    var noWords = T.noWords;   // doubled each time a noise turns out to be one, so a loud room costs little
    var painted = "";

    function threshold() {
      var base = Math.max(FLOOR_MIN, Math.min(FLOOR_MAX, floor * 3));
      if ((!playing && !counting) || held) return base;
      // The canceller needs a moment to learn a new reply: ask for a little more at first.
      return Math.max(base, overMin * (playing && playedMs < 1000 ? 1.5 : 1));
    }
    function paint(caption) {
      var state = !on ? "off" : muted ? "muted" : u && u.speech >= T.speech && (!counting || u.most >= T.voice) ? (held ? "held" : "hearing")
        : playing ? "speaking" : busy && !counting ? "thinking" : counting ? "counting" : "listening";
      var key = state + "|" + (caption || (u && u.text) || waiting);
      if (key === painted) return;
      painted = key;
      host.paint(state, caption || (u && u.text) || waiting);
    }
    function letGo() {
      if (held) { held = false; host.resume(); }
      if (ducked) { ducked = hushed = false; host.volume(1); }
    }
    function drop() { u = null; run = 0; if (!waiting) host.dropped(); letGo(); paint(); }

    // The words of an utterance come in pieces only when it is very long: `parts` are the
    // pieces already cut off, `now` is the clip still growing.
    function open() {
      u = { id: ++seq, chunks: ring, ms: ringMs, rate: 0, speech: run, quiet: 0, loudest: 0, over: playing,
            // while it counts: how much of it is a voice, and how much of that, in one go, can't be BeeZilla's own
            voiced: 0, theirs: 0, most: 0, cut: 0,
            parts: [], now: "", text: "", version: 0, asked: -1, answered: -1, nowAt: -1, probed: false,
            // while it counts: all that was said (nothing is ever taken off), and since the last gap; how loud it was a moment
            // ago and at its loudest since that gap, and whether it is a word at all; whether a vowel is heard now, and how many
            // have begun; how often it was guessed, how many answers heard "stop", and in how much of it, with how many vowels
            // begun; whether that has been settled, and how much was said when the count ended with it
            all: run, part: run, last: 0, peak: 0, word: false, vowel: false, vowels: 0, guesses: 0, mid: 0, retried: false,
            stops: 0, stopAt: -1, stopVowels: 0, known: false, done: -1 };
      host.began();
      ring = []; ringMs = 0;
    }
    // Sound with no words in it. A fan is learned, so it stops opening turns. A cough, a door or a
    // quick "stop" the transcriber missed is over already: learning it would ask the person to be
    // louder for the rest of the reply.
    function noise() {
      // (Breathing out is long and has no words. It is what they are here for, not the room's noise.)
      if (u.speech >= T.lasting && !counting) floor = Math.min(FLOOR_MAX / 3, Math.max(floor, u.loudest / 3));
      drop();
    }

    /** All of it so far, in one piece. */
    function clipped() {
      var n = 0, i, at = 0;
      for (i = 0; i < u.chunks.length; i++) n += u.chunks[i].length;
      var clip = new Float32Array(n);
      for (i = 0; i < u.chunks.length; i++) { clip.set(u.chunks[i], at); at += u.chunks[i].length; }
      return clip;
    }
    // "Stop" while it counts. Waiting for the pause after it, and only then for the transcriber, lets two more counts be
    // said (1.8 s on beezilla.net, 26 December 2026; the transcriber takes 0.8 to 2.7 s for one word). So a word is asked
    // about while it is being said and again as it ends, and the first answer that is a plain "stop" counts. All the rest,
    // "slower" too, waits for its pause as ever. Never while a reply is spoken over the count: that may be its own words.
    function guess() {
      if (!spare || u.over || u.all > T.few || u.guesses >= T.guesses || (along && u.most < 100)) return;
      var mine = u, had = u.all, vowels = Math.max(1, u.vowels), now = era;   // ("st" has none yet: its vowel still comes)
      u.guesses++; spare--;
      host.transcribe(clipped(), u.rate, true).then(function (t) {
        if (now !== era || !STOP.test(words(t).join(" "))) return;
        mine.stops++;
        if (had > mine.stopAt) { mine.stopAt = had; mine.stopVowels = vowels; }
        guessed(mine);
      }, function () { /* the same words are asked for at their pause */ });
    }
    /**
     * The latency tail (#956): a guess answer can take seconds — median 1.5 s, and up to 6.8 s on beezilla.net,
     * 28 December 2026 — and the count must not wait for the tail. About a second after the word has ended, with
     * no "stop" back yet, the whole clip is asked for once more: one extra transcription per utterance, inside the
     * same guesses and spare caps, and never while a reply is spoken over the count. An answer that is not a plain
     * "stop" is ignored, so a later "stop" still counts, and what guessed() asks of an answer stands as ever.
     */
    function retry() {
      if (!spare || u.over || u.all > T.few || u.guesses >= T.guesses || (along && u.most < 100) || u.retried) return;
      var mine = u, had = u.all, vowels = Math.max(1, u.vowels), now = era;
      u.guesses++; spare--; u.retried = true;
      host.transcribe(clipped(), u.rate).then(function (t) {
        if (now !== era || !STOP.test(words(t).join(" "))) return;
        mine.stops++;
        if (had > mine.stopAt) { mine.stopAt = had; mine.stopVowels = vowels; }
        guessed(mine);
      }, function () { /* the count goes on; what the pause asked for stands */ });
    }
    /**
     * Is that "stop" all they said? The word has one vowel. When another one begins after it, that is another word, however short,
     * and "stop saying hold" is somebody's wish for the count. Its "p", or a breath after it, has none. And is it a word at all?
     * Transcribers make some out of breath now and then: without any voice in it, as in a whisper, two answers have to say so.
     */
    function guessed(it) {
      if (!on || !counting || it.known || it.over || it.stopAt < 0 || it.quiet < T.hush) return;
      if (it.all - it.stopAt > T.rest || it.vowels > it.stopVowels) return;
      if (it.voiced < T.tone && it.stops < 2) return;
      it.known = true;
      host.counted("Stop.", true);
      if (counting) return;
      it.done = it.speech;
      if (playing || held) stopReply();
    }
    /** One more frame of what they say while it counts, how long it was quiet before, and how much of a voice is in it: is it time for a guess? */
    function listen(ms, rms, loud, gap, voice) {
      // A breath is one long rush. A word has a voice in it, or a sound four times as loud as the moment before: the "t" of
      // "stop", whose vowel can be too short to tell that it is one.
      if (u.voiced >= T.tone || (loud && u.last && rms > 4 * u.last)) u.word = true;
      u.last = Math.max(rms, 1e-4);
      if (loud && gap >= T.hush) u.part = u.mid = u.peak = 0;
      u.peak = Math.max(u.peak, rms);
      // A vowel begins with a clear voice, a third as loud as the loudest moment or more, and lasts until the voice is gone. (In the
      // middle of one "stop", as BeeZilla's voice says it, the measure falls to 0.37; the creak at its end is a sixth as loud. The next
      // count, given back loudly by the speakers, can pass for one: then "stop" waits for its pause, as everything else does.)
      if (u.vowel ? voice < 0.3 || rms < u.peak / 4 : voice >= VOICED && rms > u.peak / 3) { u.vowel = !u.vowel; if (u.vowel) u.vowels++; }
      if (loud) {
        u.all += ms; u.part += ms;
        if (u.word && u.part >= T.soon[u.mid]) { u.mid++; guess(); }
      } else if (u.word && gap < T.over && u.quiet >= T.over && u.all >= T.speech) guess();
      // The tail: a second after the word, with no "stop" back, the whole clip is asked for once more.
      else if (u.word && u.quiet >= T.retry && u.stopAt < 0 && u.all >= T.speech) retry();
    }

    function ask() {
      var mine = u, version = u.version, part = null;
      var had = { cut: u.cut, chunks: u.chunks.length, ms: u.ms, speech: u.speech, voiced: u.voiced };
      var clip = clipped();
      var long = u.speech >= noWords;
      u.asked = version;
      if (u.ms > T.longClip) {
        part = { text: null };
        u.parts.push(part);
        u.chunks = []; u.ms = 0; u.now = ""; u.nowAt = version;
        u.asked = u.answered = ++u.version;
      }
      host.transcribe(clip, u.rate).then(function (t) {
        failures = 0;
        if (!on || u !== mine || u.cut !== had.cut) return;
        var text = String(t || "").trim();
        if (text) { idle = 0; nudged = false; noWords = T.noWords; }
        else if (long && !u.text) { noWords = Math.min(noWords * 2, T.longClip); noise(); return; }
        if (part) part.text = text;
        else if (version > u.nowAt) { u.now = text; u.nowAt = version; if (u.version === version) u.answered = version; }
        if (counting && u.version !== version && !u.parts.length) { sofar(text, had); return; }
        answered();
      }, function () {
        if (!on || u !== mine || u.cut !== had.cut) return;
        failures++;
        // A lost connection doesn't end a count: it needs none.
        var meant = !counting || u.most >= T.voice, done = u.done >= 0 && u.speech - u.done <= T.rest;
        drop();
        if (done) return;
        if (counting) { if (meant) host.say("I didn't catch that. Say it again?"); return; }
        if (failures >= 3) end("BeeZilla can't hear you right now. Live voice is off; typing still works.");
        else host.say("I didn't catch that. Say it again?");
      });
    }
    // While it counts they may never pause: they count along out loud, or the room keeps giving the counts back.
    // So what they have said up to here is looked at now. "Stop" is done at once; what was only counted along is let go.
    function sofar(text, had) {
      var own = u.over && isEcho(text, host.said());
      if (!own && host.counted(text, true)) { u.text = text; paint(); return; }   // something to answer: once they have finished
      if (!counting && (playing || held)) stopReply();
      u.chunks.splice(0, had.chunks);
      ["ms", "speech", "voiced"].forEach(function (k) { u[k] = Math.max(0, u[k] - had[k]); });
      along = isCount(text);
      u.cut++;   // an answer still on its way has these words in it too
      u.now = u.text = ""; u.probed = false; u.asked = u.answered = -1;
      paint();
    }
    function isCount(text) { return isEchoBit(text, host.said(true)) || isEcho(text, host.said(true)); }
    // Every word said so far is in.
    function allIn() { return u.answered === u.version && u.parts.every(function (p) { return p.text !== null; }); }

    function answered() {
      u.text = u.parts.map(function (p) { return p.text; }).concat(u.now).filter(Boolean).join(" ");
      if (!allIn()) { paint(); return; }   // still talking: a caption, not the turn yet
      if (!u.text) { noise(); return; }
      u.known = true;
      if (u.done >= 0 && STOP.test(words(u.text).join(" "))) { drop(); return; }   // done long ago, by a guess: no message, however late this comes
      if (u.over && (isEcho(u.text, host.said()) || (u.speech < T.hold && isEchoBit(u.text, host.said())))) { overMin = Math.min(OVER_REPLY_MAX, overMin * 1.6); drop(); return; }
      if ((playing || busy) && isGoOn(u.text) && !(playing && host.asking())) { drop(); return; }
      if (counting || since < T.after) {
        // Counting along, "slower", "stop": done. Anything else is a turn like any other, and the count goes on under it.
        // Transcribers make words out of breath now and then ("thank you", "thanks for watching"). Without a voice
        // in it, only what stops or steers the count is believed; that much can be whispered.
        var todo = host.counted(u.text, true);
        along = counting && !todo && isCount(u.text);
        u.order = todo === "wait";
        if (!todo || (todo === "ask" && counting && u.voiced < 120)) {
          // Its own counts coming back: ask for a little more before listening again. Only a little, and not when it was
          // somebody counting along: a quiet "stop" has to be heard.
          if (along && u.most < 160) overMin = Math.min(0.03, overMin * 1.25);
          // "Stop" ended the count: what BeeZilla was saying over it ends as well.
          if (!counting && (playing || held)) stopReply();
          drop();
          return;
        }
      }
      if (u.over && (playing || held)) {
        // Words, and not listening noises: the person has the floor.
        u.over = false;
        stopReply();
        if (!counting && isHush(u.text)) { drop(); return; }
      }
      paint();
      settle();
    }

    function stopReply() {
      var h = host.cut();
      if (h) heard = h;
      held = playing = false;
      if (!counting) ducked = hushed = false;   // the count stays turned down until they have finished
      playedMs = 0;
    }

    // The words are in and the pause has lasted: this is a turn.
    function settle() {
      // (An order is short, and "hold on" doesn't end in the middle of a sentence.)
      if (!u || !u.text || !allIn() || u.quiet < (counting && u.order ? T.normal : pauseFor(u.text))) return;
      // Now that they have finished: "wait", "two more rounds", and the "slower" of "slower, and how many is that?"
      if (counting && !host.counted(u.text)) { if (!counting && (playing || held)) stopReply(); drop(); return; }
      var text = u.text;
      u = null; run = 0;
      letGo();
      waiting = waiting ? waiting + " " + text : text;
      if (!busy) flush();
      else {
        // They carried on before the answer came: the answer to half a sentence is not
        // wanted. The host stops what can be stopped; work already under way (a document,
        // a picture) goes on, and these words are the next message.
        stopReply();
        paint();
      }
    }
    function flush() {
      if (!on || busy || !waiting) return;
      var text = waiting, h = heard;
      waiting = heard = "";
      busy = true;
      paint();
      host.send(text, h);
    }

    function feed(samples, rate) {
      if (!on || muted || !samples.length) return;
      var ms = (samples.length / rate) * 1000, sum = 0;
      for (var i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      var rms = Math.sqrt(sum / samples.length);
      var bar = threshold();
      var loud = rms > (u ? bar * 0.7 : bar);
      if (playing && !held) playedMs += ms;
      if (!counting) since += ms;

      if (!u) {
        ring.push(samples); ringMs += ms;
        while (ring.length > 1 && ringMs > T.preRoll) ringMs -= (ring.shift().length / rate) * 1000;
        run = loud ? run + ms : 0;
        if (!loud && (!playing || rms < floor)) floor += (rms - floor) * 0.05;
        if (run < T.onset) {
          if (!playing && !busy && !counting) quiet(ms);
          return;
        }
        open();
        u.rate = rate;
        return;
      }

      u.chunks.push(samples); u.ms += ms;
      var gap = u.quiet, voice = counting && loud ? voiced(samples, rate) : 0;
      if (loud) {
        u.speech += ms;
        if (u.quiet >= 250) u.theirs = 0;   // crumbs of an echo, one after each count, are not a sentence
        if (voice >= VOICED) { u.voiced += ms; if (!(host.sounding && host.sounding())) u.most = Math.max(u.most, u.theirs += ms); }
        u.loudest = Math.max(u.loudest, rms);
        if (u.asked === u.version) { u.version++; u.known = false; }   // carried on: the words asked for are not all of them
        u.quiet = 0;
      } else u.quiet += ms;
      if (counting) { listen(ms, rms, loud, gap, voice); guessed(u); }

      if (counting) {
        // The beat is never held. A reply spoken over it is turned down, then silent; whether that ends it is for their
        // words to say, since it may be the reply itself, come back through the room. The count makes room for somebody
        // who really talks. Counting along is not that.
        if (u.over && playing) {
          if (u.theirs >= T.voice && !ducked) { ducked = true; host.volume(0.4, 1); }
          if (u.theirs >= T.hold && !hushed) { hushed = true; host.volume(0, 1); }
        } else if (u.theirs >= T.room * (along ? 3 : 1) && !ducked) { ducked = true; host.volume(1, 0.5); }
      } else if (u.over && playing) {
        if (u.speech >= T.duck && !ducked) { ducked = true; host.volume(0.25); }
        if (u.speech >= T.hold && !held) { held = true; host.hold(); }
      }
      if (u.speech < T.speech) { if (u.quiet >= T.ask) drop(); return; }
      // A breath: long, and no voice anywhere in it. (A short one is asked about: "stop" can be whispered.)
      if (counting && !u.voiced && !u.text && u.asked !== u.version && u.speech >= T.breath) { if (u.quiet >= T.ask) drop(); else if (u.ms > T.longClip) { u.chunks = []; u.ms = 0; } return; }
      paint();
      // A long talker is written down a piece at a time, at a pause if there is one.
      var unsure = !u.probed && !u.text && u.speech >= noWords;
      if (u.asked !== u.version && (u.quiet >= T.ask || u.ms > T.longClip + 5000 || unsure)) { if (unsure) u.probed = true; ask(); }
      else settle();
      // A noise is not somebody using the microphone; words are, once they are in.
      if (u && !u.text && !playing && !busy && !counting) quiet(ms);
    }

    function quiet(ms) {
      idle += ms;
      if (idle >= T.end) end("Live voice ended after five quiet minutes.");
      else if (idle >= T.nudge && !nudged) { nudged = true; host.say("Still listening. Press End when you're done."); }
    }

    function end(why) {
      if (!on) return;
      on = false; u = null; waiting = "";
      letGo();
      paint();
      host.ended(why || "");
    }

    paint();
    return {
      feed: feed,
      /** The reply's sound started or stopped (its last sample played). */
      playing: function (yes) {
        if (!on || playing === yes) return;
        playing = yes;
        if (yes) {
          playedMs = 0; idle = 0;
          // The answer arrived while they are still talking: it waits for them to finish.
          if (u) { u.over = true; if (u.speech >= T.speech && !counting) { held = true; host.hold(); } }
        } else { held = false; if (ducked) { ducked = hushed = false; host.volume(1); } }
        paint();
      },
      /** BeeZilla began, or has stopped, counting on the beat. */
      counting: function (yes) {
        if (!on || counting === yes) return;
        counting = yes; idle = 0;
        since = yes ? Infinity : 0; along = false;
        if (yes) { spare = T.spare; era++; }
        // Whatever held the opening line lets go: from here on nothing stands still.
        if (yes && held) { held = false; host.resume(); }
        if (!yes) letGo();
        paint();
      },
      /** A turn started somewhere (a typed message counts) or ended. */
      busy: function (yes) {
        if (!on) return;
        busy = yes; idle = 0;
        if (!yes) flush();
        paint();
      },
      mute: function (yes) {
        if (!on || muted === yes) return;
        muted = yes;
        // What was already said stands: the words so far go when they are in.
        if (muted && u) {
          if (u.speech < T.speech) drop();
          else { u.quiet = T.unfinished; if (u.asked !== u.version) ask(); settle(); }
        }
        ring = []; ringMs = 0; run = 0; idle = 0;
        paint();
      },
      muted: function () { return muted; },
      /** Another conversation is on screen now: nothing said for the old one goes into it. */
      reset: function () { waiting = heard = ""; u = null; run = 0; era++; host.dropped(); playing = false; held = false; ducked = hushed = false; paint(); },
      end: end,
      state: function () {
        return { on: on, muted: muted, playing: playing, busy: busy, counting: counting, held: held, ducked: ducked, waiting: waiting,
                 hearing: !!u, words: u ? u.text : "", floor: floor, threshold: threshold() };
      },
    };
  }

  /**
   * The open microphone. Echo cancelling is what lets it stay open while BeeZilla talks.
   * Frames come from an audio worklet, off the page's own thread, so a busy Idea Board
   * cannot drop words; a browser without one uses the older script node.
   *
   * A locked phone, a call or another app can take the microphone without ending it: the sound just
   * stops coming, and Live would look on and hear nothing. So the sound is watched. On screen it gets
   * STILL to come back; away for AWAY or longer, it stays off, like an open microphone nobody uses.
   */
  var STILL = 8, AWAY = 300000;   // looks, a second apart; ms
  function openMic(onFrame, onLost) {
    var md = navigator.mediaDevices;
    if (!md || !md.getUserMedia) return Promise.reject(new Error("no microphone support"));
    return md.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (stream) {
      var AC = root.AudioContext || root.webkitAudioContext;
      var ctx = new AC(), closed = false, node = null;
      var track = stream.getAudioTracks()[0], came = Date.now(), still = 0;
      function wake() {
        if (closed || root.document.hidden || ctx.state === "running") return;
        Promise.resolve(ctx.resume()).catch(function () { /* the watch below decides */ });
      }
      function lost() { if (!closed) { close(); onLost(); } }
      function look() {
        // Counted in looks, not on the clock: a computer that slept gets its seconds too.
        var gone = Date.now() - came;
        if (root.document.hidden || gone < 2000) { still = 0; return; }
        if (gone >= AWAY || ++still >= STILL) { lost(); return; }
        wake();
      }
      var watch = setInterval(look, 1000);
      root.document.addEventListener("visibilitychange", wake);
      var src = ctx.createMediaStreamSource(stream);
      function frame(samples) {
        if (closed) return;
        if (!track || !track.muted) came = Date.now();   // a muted track is silence made up by the browser
        onFrame(samples, ctx.sampleRate);
      }
      function script() {
        node = ctx.createScriptProcessor(2048, 1, 1);
        node.onaudioprocess = function (ev) { frame(new Float32Array(ev.inputBuffer.getChannelData(0))); };
        src.connect(node); node.connect(ctx.destination);   // it plays nothing; it only runs when connected
      }
      function close() {
        if (closed) return;
        closed = true;
        clearInterval(watch);
        root.document.removeEventListener("visibilitychange", wake);
        try { src.disconnect(); if (node) node.disconnect(); } catch (_) { /* already gone */ }
        stream.getTracks().forEach(function (t) { t.onended = null; t.stop(); });
        try { ctx.close(); } catch (_) { /* already closed */ }
      }
      stream.getTracks().forEach(function (t) { t.onended = lost; });
      if (ctx.state === "suspended") ctx.resume();
      var ready = ctx.audioWorklet && root.AudioWorkletNode
        ? ctx.audioWorklet.addModule("/buzzy/live-voice-worklet.js").then(function () {
            if (closed) return;
            node = new root.AudioWorkletNode(ctx, "bz-live-mic", { numberOfInputs: 1, numberOfOutputs: 0 });
            node.port.onmessage = function (ev) { frame(ev.data); };
            src.connect(node);
          }).catch(script)
        : Promise.resolve(script());
      return ready.then(function () {
        return { stream: stream, close: close, enable: function (yes) { stream.getTracks().forEach(function (t) { t.enabled = yes; }); } };
      });
    });
  }

  root.BeeZillaLive = { create: create, openMic: openMic, isGoOn: isGoOn, isHush: isHush, isEcho: isEcho, pauseFor: pauseFor, voiced: voiced, T: T };
})(typeof window !== "undefined" ? window : globalThis);
