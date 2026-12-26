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
  // Said between two breaths, so in every way there is: "no, stop", "I'd like to stop for now", "three, four, stop".
  // No list of whole sentences, then: the word that matters, with nothing around it that changes what it means.
  function words(text) {
    // (Typed without its apostrophe, "dont stop" is not a stop either.)
    return String(text || "").toLowerCase().replace(/[’‘`´]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\b(ca|do|wo|is|does|did|was|could|should|would|have|has|are)nt\b/g, "$1n't")
      .replace(/\bi(m|ve)\b/g, "i'$1").replace(/\b(what|that)s\b/g, "$1's").split(/\s+/).filter(Boolean);
  }
  function among(list) { var has = new Set(list.split(" ")); return function (w) { return has.has(w); }; }
  /** Words that change nothing about an order. */
  var PLAIN = among("no nope nah ok okay yes yeah yep please now and so but hey hi beezilla bee zilla alright all right well um umm uh uhh oh ah just maybe can could would will you we we're i i'm i'd i'll i've want wanna need like to let's lets let us me " +
    "it this that that's it's there here for the a an my of with very much really actually already then thanks thank have had be is was bit little while moment minute second sec today think time gonna going go do doing get give make good great enough " +
    "count counting voice box breathing breath breathe exercise session training practice talking speaking thing everything whole both again more round rounds instead only total altogether timer sound noise audio numbers fine okay's");
  /** The count itself: they count along, or its own words come back through the room. */
  var COUNTED = /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|\d+|in|out|hold(?:ing)?|breath(?:e|es|ing)?|inhal(?:e|ing)|exhal(?:e|ing)|and|to|too|for|rest|box|slowly|through|nose|mouth|deep|deeply|normally)$/;
  /** What people say to themselves while they breathe. */
  var ALONG = among("mm mmm hm hmm mhm uh huh uhh ah ahh aah oh ooh yeah yep yes yup ok okay right alright all sure cool nice great good wow perfect lovely thanks thank you i i'm it it's this that that's is was got see feel feels feeling felt better much more relaxing relaxed " +
    "calm calmer calming calmed soothing so really very helps helping working fine well now can could we a the to do just and there here my let's go come on ready beautiful amazing way");
  var HUM = /^(?:m+h*m+|m+|h+m+|u+h+|a+h+|o+h+|z+|s+h+)$/;

  // Somebody who isn't well: nothing goes on over that. In a question about breathing the softer words mean nothing.
  // (These end the count at once. No list holds them all: for the rest BeeZilla's answer can end it, onBeat.ts beatEnds.)
  var UNWELL = new RegExp("\\b(?:dizz(?:y|iness)|woozy|light ?headed|faint(?:ing|ed)?|(?:pass|black)(?:ing|ed)? out|(?:can't|cannot|can not|couldn't|hard(?:er)? to|hard time|trouble|struggling to|hurts to) (?:(?:seem|to|really|even|properly|quite|fully|hardly|barely|just) ){0,3}(?:breathe|breathing)|" +
    "(?:can't|cannot|can not|not) (?:(?:seem|to|really|even|quite|just) ){0,2}(?:catch|get(?:ting)?|take) (?:\\w+ )?(?:breath|air)|not enough air|(?:short|out) of breath|wheez\\w+|suffocat\\w+|chok(?:e|ing)|hyperventilat\\w+|inhaler|(?:asthma|heart|panic|anxiety) attack|panick(?:ing|y)|having a stroke|seizure|numb\\w*|tingl\\w+|" +
    "(?:i'm|i am) dying(?! to\\b| for\\b)|gonna die|going to die|shaking|trembling|collaps\\w+|falling over|(?:vision|eyes|everything)(?: is| are|'s)? (?:going |getting )?(?:blurry|dark|black)|seeing (?:spots|stars|double)|bleeding|happening to me|something(?:'s| is) wrong|wrong with me|too much for me|" +
    "(?:room|everything|everything's|head|head's) (?:is )?spinning|heart (?:is |was |keeps )?(?:racing|pounding|hurts?|beating (?:so |too |really |very )?(?:fast\\w*|hard\\w*))|palpitations|nause\\w+|throw(?:ing)? up|vomit\\w*|emergency|ambulance|call (?:911|for help|a doctor)|" +
    "my (?:body|heart|head) (?:\\w+ ){0,2}not right|(?:i'm|i am|to be|gonna be|been|got|getting) (?:\\w+ )?(?:sick(?! of\\b| and tired\\b)|ill|unwell|scared|afraid|frightened|terrified|in pain|shaky|weak|not (?:ok|okay|well|alright|good))|feel(?:s|ing)? (?:\\w+ ){0,2}(?:sick|ill|unwell|weird|strange|funny|off|bad|awful|terrible|horrible|worse|wrong|weak|shaky|scared)|" +
    "(?:feel|feeling) (?:\\w+ )?rough|(?:can't|cannot) feel my|face (?:\\w+ ){0,2}droop\\w*|arm (?:\\w+ ){0,3}(?:aches?|numb|heavy|weak)|jaw (?:\\w+ ){0,2}(?:hurts?|aches?|numb|tight)|" +
    "(?:don't|doesn't|not|isn't|never) (?:\\w+ )?(?:feel|feeling) (?:\\w+ ){0,2}(?:(?:well|right|normal|myself)(?! (?:rested|prepared|enough)\\b)|(?:ok|okay|good|great)(?! (?:about|enough|with|to|on)\\b))|i (?:can't|cannot) (?:do (?:this|it)|go on|continue|take (?:this|it)|keep going)|" +
    "want to die|(?:don't|do not) want to (?:live|be here|be alive|wake up)|(?:kill|hurt|harm|cut)(?:ing)? myself|suicid\\w*|end (?:my life|it all))\\b");
  var HURTS = /\b(?:hurts?|hurting|pains?|ow+|ouch|chest(?! of\b)|sick(?! of\b| and tired\b)|scared|asthma)\b/;
  var HELP = /^(?:(?:please|somebody|someone|oh|god|beezilla) )*help(?: me)?(?: please| me)*$|\bi need help\b|\bget (?:me )?help\b/;

  /** "I'm shaking with laughter." */
  var LAUGHING = /\b(?:laugh\w*|giggl\w*|kidding|joking)\b/;

  /** A question, or an "if" or a "don't": then the word that matters is not an order. */
  var ASKS = /^(?:(?:and|so|but|hey|okay|ok|wait|um|uh|well|beezilla|sorry) )*(?:what|what's|whats|when|when's|where|who|why|how (?!about)|how's|which|is|isn't|are|aren't|was|were|does|did|do (?:i|you|we|they)|should|will (?:it|this|that|i)|am i|if)\b/;
  var TURNED = /\b(?:don't|do not|never|not|without|can't|cannot|doesn't|didn't|won't|until|till|unless|if|when|before|how|why)\b/;

  var STOP = new RegExp("\\b(?:st(?:o+|ah?)p+|stopp?ing|quit|halt|cancel|abort|exit|(?:turn|switch|shut) (?:it |this |that )?off|shut (?:it |this )?down|shut up|shut it|hush|no more|enough|cut it out|knock it off|leave me alone|" +
    "(?:take|need|have|want) (?:a|another) (?:\\w+ )?(?:break|rest|pause)|(?:don't|do not) want (?:this|it|that|to (?:do|hear) (?:this|it|that)|to (?:go on|continue))(?: any ?more)?|(?:tired|sick) of (?:this|it|that))\\b|^(?:top|off)$");
  /** The same word about something else. */
  var OTHER_STOP = /\b(?:bus|pit|full|truck|tram|train|next|last) stops?\b|\bstop(?:ping)? by\b/g;
  // These stop it too, but only when nothing else is said: "wait, what do you mean?" is a question.
  var SOFT = /\b(?:end|done|finish(?:ed)?|pause|wait|hold (?:on|up)|hang on|be quiet|shh+|shush|(?:one|a|just a) (?:second|sec|minute|moment)|bye|goodbye|good night|that(?:'ll| will) do|never ?mind|forget it)\b|^(?:please )?(?:quiet|silence|mute)(?: please)?$|^(?:(?:ok|okay|no|alright) )*i'm (?:good|fine|okay|ok|alright) (?:now|thanks|thank you)(?: (?:now|thanks|thank you|beezilla))*$/;
  var THATS_IT = /^(?:(?:ok|okay|alright|well|so|and|thanks|thank you) )*that's (?:it|all)(?: (?:for (?:now|today|me)|now|thanks|thank you|please|then|beezilla))*$/;
  var STOPS = new RegExp(STOP.source + "|" + SOFT.source + "|\\bthat's (?:it|all)\\b", "g");
  // "How do I make it stop?" wants the same thing.
  var HOW_TO_STOP = /^(?:\w+ )?(?:how (?:do|can) (?:i|we|you)|why (?:won't|doesn't|isn't)|(?:i )?can't) (?:it |this |you )?(?:make |get )?(?:it |this |you )?(?:to )?(?:stop|stopping|end|turn (?:it |this |you )?off)(?: (?:it|this|that|you|the count\w*|the breathing|the voice|counting|now))*$/;
  var NOT_YET = /\b(?:don't|do not|never|no need to) (?:you |want (?:it |you )?to |ever )?(?:stop|quit|end|pause)\b/;
  var ON = /\bkeep (?:going|it going|it up|on|counting|breathing|at it)\b|^(?:(?:just|please|yes|ok|okay|and|no|let's) )*(?:go on|continue|carry on)\b|\b(?:go on|continue|carry on)(?: please)?$|^(?:some )?more(?: rounds)?(?: please)?$/;
  var N = "one|once|two|three|four|five|six|seven|eight|nine|ten|\\d+|a few|a couple(?: of)?", UNIT = "rounds?|times?|cycles?|sets?|minutes?|mins?";
  var MORE = new RegExp("\\b(" + N + ")(?: more| extra| additional)(?! thing| question)(?: (" + UNIT + "))?\\b|\\banother (?:(" + N + ") )?(" + UNIT + "|one|go)\\b|\\b(another)$");
  /** "Stop in two minutes", "stop after two rounds". */
  var STOP_IN = new RegExp("\\b(?:stop|end|finish|quit)\\b.*\\b(?:in|after) (" + N + "|a|another)(?: more)? (" + UNIT + ")\\b|\\b(?:in|after) (" + N + "|a|another)(?: more)? (" + UNIT + ") (?:you can |please |then )?(?:stop|end|finish|quit)\\b");
  var NEXT = /\b(?:after|at the end of) (?:the )?next (?:one|round|time)\b/;
  var AFTER_THIS = /\b(?:stop|end|finish|done|quit|pause) (?:\w+ )?(?:(?:at|by) the end|after (?:this|that|the current)(?: (?:round|one|set|cycle|box))?)|\bfinish (?:up )?(?:this|the|that) (?:round|one|set|cycle|box)\b|\bafter this (?:round|one|set|cycle)\b/;
  var LAST = /\b(?:one |the |my |our )?last (?:one|round|time|set|cycle)\b|\bone last\b/;
  var TOTAL = new RegExp("\\b(" + N + ") (rounds?|cycles?|sets?)\\b|\\b(?:for|do|make it|just) (" + N + "|a) (minutes?|mins?)\\b");
  var SLOWER = /\b(?:slower|more slowly|slow(?: (?:it|this|that|the \w+))? down|slow (?:it )?a (?:bit|little)|too (?:fast|quick)|(?:not|less) (?:so |too |that )?fast|(?:can't|cannot|hard to|trouble) keep(?:ing)? up|(?:more|not enough) time)\b|^slow$/;
  var FASTER = /\b(?:faster|quicker|more quickly|speed(?: (?:it|this|that|the \w+))? up|too slow|(?:not|less) (?:so |too |that )?slow)\b/;
  var OWN_PACE = /\b(?:heart(?:beat)?|pulse|(?:i feel|i'm|i am|i got|feeling|getting|gets|got|don't(?: go)?|not) (?:\w+ )?(?:slower|faster|quicker))\b/;
  var NUMBER = { one: 1, once: 1, a: 1, another: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  function amount(w) { return NUMBER[w] || Number(w) || (/couple/.test(w) ? 2 : 3); }
  function some(what, n, unit) { return { do: what, n: amount(n), minutes: /^min/.test(unit || "") }; }

  /** One piece of what they said: { do, … }, "ask" when it is none of these. `soft`: a stop that is one only by itself. */
  function piece(list) {
    // ("Well done" is what BeeZilla itself says at the end.)
    var t = list.join(" ").replace(/\bwell done\b/g, "well").replace(OTHER_STOP, "somewhere"), asks = ASKS.test(t), short = list.length <= 12, m;
    list = t.split(" ");
    /** With the words of the order taken out, is there nothing left that matters? */
    function only(re) { return t.replace(re, " ").replace(STOPS, " ").split(" ").every(function (w) { return !w || PLAIN(w) || COUNTED.test(w); }); }
    if (HOW_TO_STOP.test(t)) return { do: "stop" };
    if (NOT_YET.test(t) && !asks) return { do: "on" };
    if (!asks && short) {
      if (NEXT.test(t)) return some("more", "one");
      if ((m = STOP_IN.exec(t))) return some("more", m[1] || m[3], m[2] || m[4]);
      m = MORE.exec(t);
      var unit = m && (m[2] || m[4]), counts = unit && unit !== "one" && unit !== "go";
      // "Two more" is about rounds only when nothing else is said: "I have two more meetings today".
      if (m && !/\b(?:not|don't)\b/.test(t) && (counts || only(MORE))) return some("more", m[1] || m[3] || "one", unit);
      if (AFTER_THIS.test(t) || (LAST.test(t) && only(LAST))) return { do: "last" };
      m = TOTAL.exec(t);
      if (m && only(TOTAL)) return some("rounds", m[1] || m[3], m[4]);
    }
    if (ON.test(t) && !asks) return { do: "on" };
    if (STOP.test(t) && !asks) {
      if (only(STOPS)) return { do: "stop" };
      // "I think it's best to stop", "I said stop": it ends in the word, and nothing before it turns it round.
      var before = t.replace(/\bst(?:o+|ah?)p+(?: (?:it|this|that|now|please|here|beezilla|thanks|thank you|ok|okay|for (?:now|today)))*$/, "");
      if (before !== t && !TURNED.test(before) && list.length <= 14) return { do: "stop" };
      // "Stop, I have to go": it stops, and the rest is BeeZilla's to answer. ("Stop saying hold" is about how it counts.)
      m = /^(?:(?:no|ok|okay|please|hey|beezilla|oh|wait|now|just|alright|and) )*stop(?: (?:it|this|that|now|please|the count\w*))* (\w+)/.exec(t);
      if (m && !/ing$|^(?:at|after|when|if|before|in|on|with|until|making|the)$/.test(m[1])) return { do: "stop", ask: true };
    }
    if (!asks && !OWN_PACE.test(t) && list.length <= 14) {
      if (SLOWER.test(t)) return { do: "slower" };
      if (FASTER.test(t)) return { do: "faster" };
    }
    if (!asks && !/\bnot\b/.test(t) && (THATS_IT.test(t) || (SOFT.test(t) && only(SOFT)))) return { do: "stop", soft: true };
    if (list.every(function (w) { return COUNTED.test(w); })) return { do: "nothing" };
    if (list.length <= 7 && list.every(function (w) { return ALONG(w) || HUM.test(w) || COUNTED.test(w); })) return { do: "nothing" };
    return { do: "ask" };
  }
  /** Said along with an order, these need no answer: "stop, my phone is ringing". */
  var REMARK = /^(?:(?:because|cause|sorry|but|and|so|oh|well) )*(?:it|it's|this|that|that's|you're|my|i'm|i am|i have to|i've got|i gotta|i can't|i think|i told|i said|i feel)\b/;
  var RANK = ["stop", "last", "rounds", "more", "slower", "faster", "on"];
  function rank(c) { return c.soft ? RANK.length : RANK.indexOf(c.do); }

  /**
   * What to do about words heard while it counts:
   *   { do: "stop" | "slower" | "faster" | "last" | "on" }, { do: "more" | "rounds", n, minutes }   done here, on the beat
   *   …with ask: true     done here, and something else was said that BeeZilla has to answer
   *   { do: "nothing" }   counting along, its own words coming back, "mm-hm", "that feels nice"
   *   { do: "care" }      they are not well: the count stops, and BeeZilla answers
   *   { do: "ask" }       anything else: BeeZilla answers it, and the count comes back after
   * `soft`: a stop only if nothing more is said ("wait", "hold on").
   */
  function command(text) {
    var all = words(text), t = all.join(" ");
    if (!all.length) return { do: "nothing" };
    if (all.length > 60) {
      // A long story: only its last words can be about the count ("… and then stop").
      var last = command(words(String(text).split(/[.!?,;:]+/).filter(function (p) { return words(p).length; }).pop()).slice(-8).join(" "));
      return last.do === "care" ? last : { do: last.do === "stop" && !last.soft ? "stop" : "ask", ask: last.do === "stop" && !last.soft };
    }
    if (!LAUGHING.test(t) && (UNWELL.test(t) || HELP.test(t) || (HURTS.test(t) && !(ASKS.test(t) && !/\b(?:i|i'm|my|me)\b/.test(t))))) return { do: "care" };
    // "That was lovely. Stop. What's the time?": each piece of it by itself, too.
    var whole = piece(all), rest = false, found = null;
    var parts = String(text).split(/[.!?,;:\u2026\u2013\u2014]+|\s-\s/).map(words).filter(function (w) { return w.length; });
    if (parts.length < 2) return whole;
    parts.forEach(function (w) {
      var c = piece(w);
      // (One strange word beside an order is a name, or "BeeZilla" heard wrong.)
      if (c.do === "ask" ? w.length > 1 && !REMARK.test(w.join(" ")) && !w.every(function (x) { return PLAIN(x) || ALONG(x) || COUNTED.test(x); }) : c.ask) rest = true;
      if (c.do !== "ask" && c.do !== "nothing" && (!found || rank(c) < rank(found))) found = c;
    });
    if (whole.do !== "ask") found = whole;
    if (!found || (rest && found.soft)) return { do: "ask" };
    if (rest && found.do !== "nothing") found.ask = true;
    return found;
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
      what.src = src; what.at = at; what.from = start; what.till = start + c.buffer.duration; what.say = c.say;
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
    /** The first word not begun that opens a "round" or a "part" (the closing words do both), or just the first "word". `least`: seconds from now. */
    function next(what, least) {
      var soon = ctx.currentTime + (least === undefined ? LEAST : least);
      for (var i = 0; i < laid.length; i++) if (laid[i].from > soon && (what === "round" ? laid[i].pos : what === "part" ? laid[i].count : 0) === 0) return laid[i];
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
      return { on: on, plan: plan, beat: beat, rounds: done, of: rounds, long: flat.length * beat, part: w ? w.part : -1, count: w ? w.count : -1,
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
      /** What it says, for telling its own words from theirs: the counts of a round, and the lines before and after. */
      said: function () { return flat.map(function (w) { return clips[w.clip].say; }).join(" "); },
      lines: function () { return [plan && plan.lead, endClip === null ? "" : clips[endClip].say].filter(Boolean).join(" "); },
      /** Is it saying a word now, or could the room still be giving it back? What the microphone hears then may be itself. */
      sounding: function () {
        var now = ctx.currentTime, late = Math.min(0.4, (ctx.outputLatency || 0) + (ctx.baseLatency || 0));
        return on && !covered && laid.some(function (w) { return w.from <= now && now <= w.till + late + 0.15; });
      },
      /** Another speed from the next part on (in the last part: the next count). No beat is lost: that word comes exactly when it would have. */
      pace: function (seconds) {
        var b = Math.max(FASTEST, Math.min(SLOWEST, seconds)), w = next("part");
        if (w && w.end) w = next("word");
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
        var w = next(same ? "part" : "round") || next("part");
        if (!w) return false;
        back(w);
        var part = same && !w.end ? w.part : 0;
        take(s);
        pos = parts.slice(0, part).reduce(function (n, p) { return n + p.length; }, 0);
        // Said nothing about how long: as many rounds in all as before.
        if (!s.plan || !s.plan.keep) rounds = s.rounds == null ? null : round + s.rounds;
        fill();
        return true;
      },
      /** BeeZilla says something else now (true), or has said it (false): the words come back with the next part. */
      cover: function (yes) {
        if (!on || yes === covered) return;
        covered = yes;
        // (They are all handed over already and only have to be let through: even one that began this instant, in the bit of air before the word.)
        var t = ctx.currentTime, g = hush.gain, w = yes ? null : next("part", -0.02);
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
