/* M-11 (Daily E2E #21141): is the transcriber's answer somebody's words?
   A noise bed makes audio models answer with stock sentences they have seen
   a thousand times ("I'm going to be a little bit late.", "Thank you.",
   subtitle credits). The clip's own energy — measured here from the same PCM
   the clip is encoded from — says whether the room could have produced them.

   A rejection needs BOTH a stock phrase AND noise-like clip energy: real
   speech is never flat (frame-RMS bursts against the room's pauses — measured
   crest 2.14-2.57 and envelope CV 0.63-0.95, where white/pink noise sits at
   crest 1.06-1.64 / CV 0.03-0.26 and modulated noise at 1.90). Real words are
   never rejected, even on a noisy clip — a wrong rejection loses somebody's
   sentence, and that is the worse failure.

   This file is plain script, so the page and the tests share one check. The
   server applies the same rule in src/lib/buzzy/asr.ts (wavClipStats +
   shouldAcceptDictationTranscript) so every client is covered — keep the two
   phrase lists in sync. */
(function (root) {
  // Stock sentences the models answer with when a clip holds no speech.
  // Matched on the WHOLE transcript (after normalisation), never on a
  // substring — a real sentence that merely contains "thank you" passes.
  var NOISE_PHRASES = [
    "i'm going to be a little bit late",
    "i'm going to be a star",
    "thank you",
    "thanks for watching",
    "thank you for watching",
  ];
  // Machine artifacts, never dictation: rejected on ANY clip, stats or not.
  // Starts-with shapes only where the prefix is never natural dictation
  // ("subscribe to the vendor list" is a person's words; "like and subscribe"
  // is a video's).
  var ARTIFACT_STARTS = [
    /^(?:subtitles?|captions?)\s+by\b/,
    /^(?:www\.)?amara\.org\b/,
    /^(?:please\s+)?like\s+(?:and|&)\s+subscribe\b/,
  ];
  var ARTIFACT_EXACT = ["[music]", "[applause]", "please subscribe"];

  // Measured separation (16 kHz, 20 ms frames, synthetic fixtures):
  //   white noise     crest 1.06  cv 0.03   p90/p10 1.06
  //   pink noise      crest 1.64  cv 0.24   p90/p10 1.85  (a 1 s clip: crest
  //                   2.38 — short clips inflate crest, which is why the
  //                   flat-envelope vote carries it)
  //   modulated noise crest 1.90
  //   speech (loud)   crest 2.57  cv 0.95   p90/p10 38.5
  //   speech (quiet)  crest 2.14  cv 0.63   p90/p10 4.9
  var SPEECH_CREST = 2.0;
  var SILENCE_RMS = 0.003; // the same digital-silence floor the server gate uses
  var MIN_MS_PER_WORD = 120; // faster than this nobody speaks: the words are invented

  function normalise(text) {
    var s = String(text == null ? "" : text)
      .replace(/[\u2018\u2019\u02bc]/g, "'")
      .trim()
      .toLowerCase();
    s = s.replace(/^["'\u201c\u201d\u2018\u2019\u00ab\u00bb]+/, "");
    s = s.replace(/["'\u201c\u201d\u2018\u2019\u00ab\u00bb]+$/, "");
    s = s.replace(/[.!?]+$/, "").trim();
    return s.replace(/\s+/g, " ");
  }

  /**
   * The clip's own energy, the same way the server's noise gate measures it:
   * 20 ms frames, frame RMS. rms = the mean frame RMS, peakRms = the loudest
   * frame, envelope = the flatness of the energy curve (cv = stdev/mean,
   * p90p10 = loud percentile over quiet percentile). Speech modulates deeply
   * (bursts against pauses); a noise bed does not.
   */
  function dictationClipStats(samples, sampleRate) {
    var rate = Number(sampleRate) > 0 ? Number(sampleRate) : 16000;
    var n = samples ? samples.length : 0;
    var frameLen = Math.max(1, Math.round(rate * 0.02));
    var frameCount = Math.floor(n / frameLen);
    var durationMs = Math.round((n / rate) * 1000);
    if (frameCount < 1) return { rms: 0, peakRms: 0, durationMs: durationMs, envelope: { cv: 0, p90p10: 0 } };
    var rms = [];
    for (var f = 0; f < frameCount; f++) {
      var sumSq = 0;
      for (var i = 0; i < frameLen; i++) {
        var s = samples[f * frameLen + i];
        sumSq += s * s;
      }
      rms.push(Math.sqrt(sumSq / frameLen));
    }
    var mean = 0;
    for (var k = 0; k < rms.length; k++) mean += rms[k];
    mean /= rms.length;
    var peak = 0;
    for (var p = 0; p < rms.length; p++) if (rms[p] > peak) peak = rms[p];
    var sorted = rms.slice().sort(function (a, b) { return a - b; });
    var p10 = sorted[Math.floor(sorted.length * 0.1)];
    var p90 = sorted[Math.floor(sorted.length * 0.9)];
    var sd = 0;
    for (var q = 0; q < rms.length; q++) sd += (rms[q] - mean) * (rms[q] - mean);
    sd = Math.sqrt(sd / rms.length);
    return {
      rms: mean,
      peakRms: peak,
      durationMs: durationMs,
      envelope: { cv: mean > 0 ? sd / mean : 0, p90p10: p90 / Math.max(p10, 1e-4) },
    };
  }

  // Could the room that produced this clip have produced the words?
  function clipLooksLikeNoise(stats) {
    var rms = Number(stats && stats.rms);
    var peak = Number(stats && stats.peakRms);
    if (!(rms >= 0) || !(peak >= 0)) return false; // unmeasurable: never "noise"
    if (rms < SILENCE_RMS) return true; // digital silence: nothing was heard
    var env = stats.envelope;
    if (env && Number(env.cv) <= 0.3 && Number(env.p90p10) <= 2.2) return true; // flat envelope
    return peak / Math.max(rms, 1e-6) < SPEECH_CREST; // no speech dynamics
  }

  /**
   * True when the transcript is allowed into the composer (and on to a send):
   *   - empty transcript: true — there is nothing to gate;
   *   - machine artifacts (subtitle credits, [music]): false on ANY clip;
   *   - anything that is not a stock noise phrase: true — real words are never
   *     rejected, even on a noisy clip;
   *   - a stock phrase: false when the clip's own energy says noise (flat
   *     envelope, crest below the speech floor, digital silence) or the words
   *     could not physically have been spoken in the clip's duration; true
   *     otherwise (a real person really did say it — quiet speech included).
   */
  function shouldAcceptDictationTranscript(check) {
    var text = normalise(check && check.text);
    if (!text) return true;
    if (ARTIFACT_EXACT.indexOf(text) !== -1) return false;
    for (var a = 0; a < ARTIFACT_STARTS.length; a++) if (ARTIFACT_STARTS[a].test(text)) return false;
    if (NOISE_PHRASES.indexOf(text) === -1) return true; // real words pass
    var durationMs = Number(check && check.durationMs);
    var words = text.split(" ").length;
    if (durationMs > 0 && durationMs < words * MIN_MS_PER_WORD) return false; // cannot be spoken that fast
    return !clipLooksLikeNoise(check);
  }

  root.shouldAcceptDictationTranscript = shouldAcceptDictationTranscript;
  root.dictationClipStats = dictationClipStats;
})(typeof globalThis !== "undefined" ? globalThis : this);