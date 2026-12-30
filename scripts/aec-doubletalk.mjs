#!/usr/bin/env node
/**
 * aec-doubletalk — issue 299, the measurement computed instead of eyeballed.
 *
 * THE QUESTION (GumbyEnder/agent-relay#299): during double-talk, how many dB
 * down is the owner's own voice while the reply is still playing, and does it
 * survive at all? Every walk so far answered it by squinting at `lastTurn.ring`
 * and calling the flat part "the canceller ate it". This script turns that
 * impression into one number and one verdict.
 *
 * WHAT IT READS — the snapshot the page already writes. `BeeZillaVoice.state()`
 * carries `lastTurn`, and the probe stream (`?voiceprobe=1`, commit b123b80)
 * hangs off it. The fields this script touches, exactly as talk.html emits them:
 *
 *   lastTurn.ring       number[]  AEC (processed) RMS per 250 ms bin, oldest →
 *                                 newest, up to 15 bins (preRollTake; rounded to
 *                                 4 dp). This is the ring the product gates on.
 *   lastTurn.ringZero   number[]  exact-zero fraction per bin, 0..1 (same loop).
 *                                 A bin at 1.00 was handed SILENCE — a starved
 *                                 capture, not a ducked voice.
 *   lastTurn.ringPeak   number[]|absent  max |sample| per bin (same loop). The
 *                                 ticket asks for head RMS AND peak; a snapshot
 *                                 from before the field existed lacks it, and
 *                                 the script says so rather than invent one.
 *   lastTurn.ringMs     number    ms the ring actually held.
 *   lastTurn.takeId     number    which take both bin lists came from.
 *   lastTurn.why        string    "edge" | "edge-low" | "gate-tail" | ...
 *   lastTurn.headMs     number
 *   lastTurn.clipMs     number
 *   lastTurn.probe      object|null
 *        .ring .ringZero .ms .frames .peak .agoMs .settings .ecApplied
 *        .deltas .medAbsDb .verdict .err
 *        (probeSnapshot() — a SECOND capture with echoCancellation:false used
 *         only as a level meter; its bins are binned the same 15 x 250 ms.)
 *   lastTurn.aec        object|null  getUserMedia constraint echo for the mic
 *                                   {ec, ns, agc, sr, ch, dev}
 *
 * It uses NO field that talk.html does not write. The per-bin peak the ticket
 * asks for is read from `lastTurn.ringPeak` when the snapshot carries it; a
 * snapshot from before that field existed simply lacks it, and the script says
 * so rather than invent one from the RMS bins. One thing the snapshot still
 * does NOT hold: a TAKE TIMESTAMP, so the moment the reply was cut cannot be
 * derived from the data alone — hence --cut.
 *
 * THE COMPARISON
 * The ring ends at the take, and the take happens after the reply was cut, so
 * the newest bins are the owner talking with nothing playing (the reference)
 * and the bins before the cut are the same utterance under the reply (the head).
 *
 *   headRms    = energy RMS of the last 1 s of bins before the cut
 *                (the ticket's "pre-gate 1 s", 4 x 250 ms)
 *   postCutRms = energy RMS of the bins after the cut that carry audio
 *   ratio      = 20 * log10(headRms / postCutRms)
 *
 * THE CUT is evidence, not a guess: name it with `--cut N` (or `"cutBin": N` in
 * the pasted JSON), where N is the first bin that is after the reply stopped.
 * `--ring` prints the per-bin table alone so you can see where the level jumps
 * and pick N. `--auto-cut` will guess (largest upward step, accepted only at
 * >= 6 dB) and says so in the output — but a head that survives at -6 dB is by
 * definition within 6 dB of the reference, so level alone cannot separate it
 * from the post-cut voice. When no cut is named, this script refuses rather
 * than guess a denominator.
 *
 * THE THRESHOLD printed per bin is the product's own low edge recomputed from
 * this ring: min(PRE_ROLL_EDGE, max(PRE_ROLL_FLOOR, p20(bins) * 3)). talk.html
 * computes it over 30 ms windows inside preRollTake; from a snapshot only the
 * 250 ms bins survive, so this is the same formula on coarser evidence and is
 * reported as such. It is here to describe the ring, NOT to be tuned: issue 299
 * explicitly forbids touching PRE_ROLL_EDGE / PRE_ROLL_FLOOR /
 * PRE_ROLL_HEAD_GAIN_MAX. Nothing in this file is imported by the product.
 *
 * USAGE
 *   node scripts/aec-doubletalk.mjs snapshot.json --ring          # look
 *   node scripts/aec-doubletalk.mjs snapshot.json --cut 6         # measure
 *   pbpaste | node scripts/aec-doubletalk.mjs - --cut 6           # stdin
 *   node scripts/aec-doubletalk.mjs snapshot.json --auto-cut      # guessed cut
 *
 * EXIT CODES
 *   0  a number was computed (the verdict may still be bad news)
 *   1  the input was not a snapshot this script can read, or the cut was not
 *      named: nothing was measured
 *   2  a number was NOT computed: the measurement is invalid (deaf ring, or no
 *      post-cut reference). Issue 299: a deaf-ring number must never be
 *      reported as attenuation.
 */
import { readFileSync } from "node:fs";

// ── mirrored constants (read-only; nothing here feeds back into the page) ──
const PRE_ROLL_EDGE = 0.015; // talk.html: the absolute loud edge
const PRE_ROLL_FLOOR = 0.0004; // talk.html: the ring's own floor, never below this
const LSB = 0.0001; // 0.0001 RMS is ~3 LSB at 16-bit: the exact-zero neighbourhood
const ZERO_DEAF = 0.98; // a bin this empty was handed silence, not a quiet room
const BIN_MS = 250;
const HEAD_BINS = 4; // the ticket's "pre-gate 1 s"
const MIN_CUT_STEP_DB = 6; // weakest evidence that playback stopped
const INTELLIGIBLE_DB = -20; // the ticket's decision boundary

const EXIT_OK = 0;
const EXIT_INPUT = 1;
const EXIT_INVALID = 2;

function die(msg, code) {
  process.stderr.write(`aec-doubletalk: ${msg}\n`);
  process.exit(code);
}

const db = (x) => 20 * Math.log10(x); // amplitude ratio -> dB
const pct = (x) => `${(x * 100).toFixed(0).padStart(3)}%`;
const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : " n/a ");
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : "n/a");
const dbfs = (x) => (x > 0 ? f1(db(x)) : "-inf"); // a zero bin is -inf dBFS, not -240

/** Energy RMS over bin RMS values: one window's energy, not an average of dBs. */
function energyRms(bins) {
  if (!bins.length) return 0;
  let sq = 0;
  for (const v of bins) sq += v * v;
  return Math.sqrt(sq / bins.length);
}

function percentile20(values) {
  const s = values.slice().sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length * 0.2)] : 0;
}

/** The snapshot may be the whole state() object, a bare lastTurn, or {voice:{lastTurn}}. */
function pickTurn(doc) {
  if (!doc || typeof doc !== "object") return null;
  if (doc.lastTurn && typeof doc.lastTurn === "object") return doc.lastTurn;
  if (Array.isArray(doc.ring)) return doc;
  if (doc.voice && doc.voice.lastTurn && typeof doc.voice.lastTurn === "object") return doc.voice.lastTurn;
  if (doc.turn && Array.isArray(doc.turn.ring)) return doc.turn;
  return null;
}

function numericList(v, name) {
  if (!Array.isArray(v)) die(`${name} is not a list — this is not a voiceprobe snapshot (see docs/voice/AEC-DOUBLETALK-WALK.md)`, EXIT_INPUT);
  if (!v.length) die(`${name} is empty — there is no ring in this snapshot`, EXIT_INPUT);
  for (const x of v) {
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0) die(`${name} holds a value that is not a non-negative number: ${JSON.stringify(x)}`, EXIT_INPUT);
  }
  return v.slice();
}

function parseArgs(argv) {
  const opts = { file: null, cut: null, autoCut: false, ringOnly: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--ring" || a === "--table") opts.ringOnly = true;
    else if (a === "--auto-cut") opts.autoCut = true;
    else if (a === "--cut") {
      const v = argv[++i];
      if (v === undefined) die("--cut needs a bin number (0-based index of the first bin after the reply stopped)", EXIT_INPUT);
      opts.cut = v;
    } else if (a.startsWith("--cut=")) opts.cut = a.slice("--cut=".length);
    else if (a === "-h" || a === "--help") {
      process.stdout.write(
        "aec-doubletalk — issue 299: how many dB down is the head during double-talk?\n" +
          "  node scripts/aec-doubletalk.mjs <snapshot.json> --ring         print the per-bin ring, measure nothing\n" +
          "  node scripts/aec-doubletalk.mjs <snapshot.json> --cut <bin>    measure against bins <bin>..end\n" +
          "  node scripts/aec-doubletalk.mjs <snapshot.json> --auto-cut     guess the cut (>= 6 dB step), says so\n" +
          "  node scripts/aec-doubletalk.mjs -                              read the snapshot from stdin\n" +
          "  <bin> is the 0-based index of the first bin recorded after the reply was cut.\n",
      );
      process.exit(EXIT_OK);
    } else if (a === "-") opts.file = "-";
    else if (a.startsWith("-")) die(`unknown option ${a} (try --help)`, EXIT_INPUT);
    else if (opts.file === null) opts.file = a;
    else die(`more than one snapshot given (${opts.file}, ${a})`, EXIT_INPUT);
  }
  if (!opts.file) {
    process.stderr.write("aec-doubletalk — issue 299 measurement; try --help\n");
    process.exit(EXIT_INPUT);
  }
  return opts;
}

function readSnapshot(file) {
  let raw;
  try {
    raw = file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8");
  } catch (e) {
    die(`cannot read ${file === "-" ? "stdin" : file}: ${e && e.message}`, EXIT_INPUT);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    die(`that is not JSON (${e && e.message}) — paste the object from state(), not a screenshot of it`, EXIT_INPUT);
  }
}

/** The per-bin table. cut === null means "no cut named yet": states are left unnamed. */
function ringTable(ring, zero, lowEdge, cut, peak) {
  const lines = [];
  const pk = Array.isArray(peak) && peak.length === ring.length ? peak : null;
  lines.push(
    pk
      ? "bin  span ms       rms    peak   dBFS  vs post-cut  exact-zero   thr      state"
      : "bin  span ms       rms    dBFS  vs post-cut  exact-zero   thr      state",
  );
  const ref = cut === null ? 0 : energyRms(ring.slice(cut).filter((v) => v > LSB));
  const headFrom = cut === null ? 0 : Math.max(0, cut - HEAD_BINS);
  for (let i = 0; i < ring.length; i++) {
    const vs = cut === null || ref <= 0 ? "       n/a" : f1(db(Math.max(ring[i], 1e-12) / ref)).padStart(10);
    const state = cut === null ? "" : i < headFrom ? "pre-head" : i < cut ? "double-talk" : "post-cut";
    const floor = zero[i] >= ZERO_DEAF || ring[i] <= LSB ? "  [floor]" : "";
    lines.push(
      `${String(i).padStart(3)}  ${`${i * BIN_MS}-${(i + 1) * BIN_MS}`.padStart(9)}  ${f4(ring[i])}${pk ? `  ${f4(pk[i])}` : ""}  ${dbfs(ring[i]).padStart(6)}  ${vs}  ${pct(zero[i])}       ${f4(lowEdge)}  ${state}${floor}`,
    );
  }
  return lines;
}

function analyze(opts) {
  const doc = readSnapshot(opts.file);
  const turn = pickTurn(doc);
  if (!turn) {
    die(
      "no lastTurn in this snapshot. This reads the object `BeeZillaVoice.state()` returns " +
        "(it holds lastTurn.ring / lastTurn.ringZero / lastTurn.probe) — see docs/voice/AEC-DOUBLETALK-WALK.md step 3.",
      EXIT_INPUT,
    );
  }
  const ring = numericList(turn.ring, "lastTurn.ring");
  const zero = numericList(turn.ringZero, "lastTurn.ringZero");
  if (zero.length !== ring.length) {
    die(
      `lastTurn.ring has ${ring.length} bins and lastTurn.ringZero has ${zero.length}: they must describe the same take (ringZero is what tells a deaf ring from a ducked voice)`,
      EXIT_INPUT,
    );
  }
  for (const z of zero) {
    if (!(z >= 0 && z <= 1)) die(`lastTurn.ringZero holds ${JSON.stringify(z)} — an exact-zero FRACTION must be between 0 and 1`, EXIT_INPUT);
  }

  // Per-bin peak: optional. Present on snapshots from a build that records it;
  // absent on older ones (and then the peak half of the ticket is not measured,
  // which the output says). Present-but-broken is a bad snapshot, not a guess.
  let peak = null;
  if (turn.ringPeak !== undefined && turn.ringPeak !== null) {
    if (!Array.isArray(turn.ringPeak)) {
      die("lastTurn.ringPeak is not a list — expected the per-bin max |sample| beside lastTurn.ring", EXIT_INPUT);
    }
    if (turn.ringPeak.length !== ring.length) {
      die(
        `lastTurn.ring has ${ring.length} bins and lastTurn.ringPeak has ${turn.ringPeak.length}: they must describe the same take`,
        EXIT_INPUT,
      );
    }
    for (const x of turn.ringPeak) {
      if (typeof x !== "number" || !Number.isFinite(x) || x < 0) {
        die(`lastTurn.ringPeak holds a value that is not a non-negative number: ${JSON.stringify(x)}`, EXIT_INPUT);
      }
    }
    peak = turn.ringPeak.slice();
  }

  const probe = turn.probe && typeof turn.probe === "object" ? turn.probe : null;
  const aec = turn.aec && typeof turn.aec === "object" ? turn.aec : null;
  const ringMs = Number(turn.ringMs) || ring.length * BIN_MS;
  const spanMs = ring.length * BIN_MS;
  const floorRms = percentile20(ring);
  const lowEdge = Math.min(PRE_ROLL_EDGE, Math.max(PRE_ROLL_FLOOR, floorRms * 3));
  const atFloor = (i) => zero[i] >= ZERO_DEAF || ring[i] <= LSB;

  const header = [];
  header.push("aec-doubletalk — issue 299 (measurement only: no product change, no threshold tuned)");
  header.push("");
  header.push(
    `snapshot  take ${turn.takeId ?? "?"}  ring ${ringMs} ms  why ${turn.why ?? "?"}  headMs ${turn.headMs ?? "?"}  clipMs ${turn.clipMs ?? "?"}` +
      (turn.ringMs && Math.abs(Number(turn.ringMs) - spanMs) > BIN_MS ? `  (bins cover ${spanMs} ms)` : ""),
  );
  header.push(
    `device    mic  ec:${aec ? aec.ec : "?"} ns:${aec ? aec.ns : "?"} agc:${aec ? aec.agc : "?"} sr:${aec ? aec.sr : "?"} ch:${aec ? aec.ch : "?"} dev:${aec ? aec.dev : "?"}`,
  );
  if (probe && !probe.err) {
    header.push(
      `probe     ecApplied:${probe.ecApplied} ms:${probe.ms ?? "?"} frames:${probe.frames ?? "?"} peak:${probe.peak ?? "?"} verdict:${probe.verdict ?? "?"} medAbsDb:${probe.medAbsDb ?? "?"}` +
        (Array.isArray(probe.deltas) && probe.deltas.length ? ` deltas:[${probe.deltas.join(",")}]` : ""),
    );
  } else {
    header.push(`probe     ${probe ? `unavailable (${probe.err || "no data"})` : "not in this snapshot"} — the AEC ring below is measured on its own`);
  }
  header.push(`threshold ${f4(lowEdge)} low edge = min(${f4(PRE_ROLL_EDGE)}, max(${f4(PRE_ROLL_FLOOR)}, p20 ${f4(floorRms)} x 3))   [floor ${f4(PRE_ROLL_FLOOR)}]`);
  header.push("          preRollTake's own formula, recomputed from 250 ms bins instead of its 30 ms windows: descriptive, never tuned");

  // ── --ring: show the evidence, compute nothing ────────────────────────────
  if (opts.ringOnly) {
    const out = header;
    out.push(`cut       not named — ${ring.length} bins, oldest → newest; bins after the reply stopped are the reference`);
    out.push("");
    out.push(...ringTable(ring, zero, lowEdge, null, peak));
    out.push("");
    out.push("next      pick N = the first bin recorded after you stopped hearing the reply, then:");
    out.push(`          node scripts/aec-doubletalk.mjs ${opts.file} --cut N`);
    process.stdout.write(out.join("\n") + "\n");
    process.exit(EXIT_OK);
  }

  // ── refuse before measuring: a deaf ring must never become an attenuation ──
  const ringMax = Math.max(...ring);
  if (ringMax <= LSB) {
    process.stdout.write(
      "ring deaf during playback, measurement invalid\n" +
        `  every one of ${ring.length} bins sits at or under ${LSB} RMS (loudest bin ${ringMax.toFixed(4)}); mean exact-zero fraction ` +
        `${pct(zero.reduce((a, b) => a + b, 0) / zero.length)}.\n` +
        "  A ring handed digital silence cannot see a canceller ducking a live voice. This is the ring-deaf failure, not a -inf dB head:\n" +
        "  fix the ring first (the page rebuilds a starved ScriptProcessor and reports ringDead), then walk again.\n",
    );
    process.exit(EXIT_INVALID);
  }

  // ── the cut: named, or explicitly guessed ────────────────────────────────
  let cutBin = null;
  let cutHow = null;
  let cutStep = null;
  let cutCandidates = [];
  const named = opts.cut !== null && opts.cut !== undefined ? opts.cut : [doc && doc.cutBin, turn.cutBin].find((v) => v !== undefined && v !== null);
  if (named !== undefined && named !== null) {
    const n = Number(named);
    if (!Number.isInteger(n) || n < 1 || n > ring.length - 1) {
      die(
        `cut bin ${JSON.stringify(named)} is not an index between 1 and ${ring.length - 1}: the head needs a bin before it and the reference a bin after it`,
        EXIT_INPUT,
      );
    }
    cutBin = n;
    cutHow = "named by the walk (--cut / cutBin)";
  } else if (opts.autoCut) {
    const steps = [];
    for (let i = 1; i < ring.length; i++) {
      steps.push({ bin: i, db: db(Math.max(ring[i], 1e-12) / Math.max(ring[i - 1], LSB)) });
    }
    steps.sort((a, b) => b.db - a.db);
    const best = steps[0];
    if (!(best.db >= MIN_CUT_STEP_DB)) {
      die(
        `--auto-cut found no step of ${MIN_CUT_STEP_DB} dB (largest is ${f1(best.db)} dB at bin ${best.bin}). ` +
          `Name the cut with --cut N — a head that survives at <= ${MIN_CUT_STEP_DB} dB cannot be told from the post-cut voice by level alone.`,
        EXIT_INPUT,
      );
    }
    cutBin = best.bin;
    cutStep = best.db;
    cutCandidates = steps.slice(1, 3);
    cutHow = `GUESSED by --auto-cut: largest upward step, ${f1(best.db)} dB at bin ${best.bin}`;
  } else {
    // Refuse, and hand back the evidence needed to name it.
    const out = header;
    out.push(`cut       NOT NAMED — ${ring.length} bins, oldest → newest. Nothing measured: without knowing which bins were`);
    out.push("          recorded after the reply stopped, the denominator of the ratio is arbitrary.");
    out.push("");
    out.push(...ringTable(ring, zero, lowEdge, null, peak));
    out.push("");
    out.push("next      N = the first bin recorded after you stopped hearing the reply. Then:");
    out.push(`          node scripts/aec-doubletalk.mjs ${opts.file} --cut N`);
    process.stdout.write(out.join("\n") + "\n");
    process.exit(EXIT_INPUT);
  }

  const headFrom = Math.max(0, cutBin - HEAD_BINS);
  const headBins = ring.slice(headFrom, cutBin);
  const postIdx = [];
  for (let i = cutBin; i < ring.length; i++) postIdx.push(i);
  const postVoiced = postIdx.filter((i) => ring[i] > LSB);
  if (!postVoiced.length) {
    process.stdout.write(
      "no post-cut reference, measurement invalid\n" +
        `  bins ${cutBin}..${ring.length - 1} sit at or under ${LSB} RMS: the ring holds no owner's voice with the reply stopped.\n` +
        "  Without that reference there is no denominator — 20*log10(head / silence) is not an attenuation number.\n",
    );
    process.exit(EXIT_INVALID);
  }

  const headRms = energyRms(headBins);
  const postCutRms = energyRms(postVoiced.map((i) => ring[i]));
  const postLoudest = Math.max(...postVoiced.map((i) => ring[i]));
  const ratio = headRms > 0 ? db(headRms / postCutRms) : -Infinity;
  const ratioVsLoudest = headRms > 0 ? db(headRms / postLoudest) : -Infinity;
  const headAtFloor = headBins.every((v, k) => atFloor(headFrom + k));

  // ── the ticket's decision rule, in the ticket's words ────────────────────
  let verdict;
  let route;
  if (headAtFloor) {
    verdict = "floor only during double-talk";
    route =
      "architectural: second capture stream with echoCancellation:false for the barge detector + far-end-aware transcription\n" +
      "                (a zeroed bin is not recoverable by gain or by any PRE_ROLL_* threshold — issue 299 forbids trying)";
  } else if (ratio >= INTELLIGIBLE_DB) {
    verdict = "head present";
    route =
      "no work needed: the head survives double-talk inside 20 dB.\n" +
      "                The remaining loss is the polishSamples edge scan, which is cheap to fix.";
  } else {
    verdict = "partial";
    route =
      "architectural: second capture stream with echoCancellation:false for the barge detector + far-end-aware transcription\n" +
      `                (the head is present but at ${f1(ratio)} dB, under the ${INTELLIGIBLE_DB} dB a transcriber reliably hears)`;
  }

  const out = header;
  out.push(`cut       bin ${cutBin} — ${cutHow}`);
  out.push(`          double-talk bins ${headFrom}..${cutBin - 1} (${headBins.length} x ${BIN_MS} ms), post-cut reference bins ${postVoiced.join(",")}`);
  out.push("");
  out.push(...ringTable(ring, zero, lowEdge, cutBin, peak));
  out.push("");
  out.push(`head RMS      ${f4(headRms)}  (${dbfs(headRms)} dBFS)  bins ${headFrom}..${cutBin - 1}, the pre-gate 1 s`);
  out.push(`post-cut RMS  ${f4(postCutRms)}  (${dbfs(postCutRms)} dBFS)  over ${postVoiced.length} bin(s) carrying audio after the cut`);
  out.push(
    `              loudest post-cut bin ${f4(postLoudest)} (${dbfs(postLoudest)} dBFS); against it the same head reads ${f1(ratioVsLoudest)} dB (best case)`,
  );
  out.push(
    `ratio         20*log10(headRms/postCutRms) = ${Number.isFinite(ratio) ? f1(ratio) : "-inf"} dB` +
      (cutStep !== null ? "   (cut GUESSED — provisional)" : ""),
  );
  if (peak) {
    const headPk = Math.max(...peak.slice(headFrom, cutBin));
    const postPk = Math.max(...postVoiced.map((i) => peak[i]));
    const peakRatio = headPk > 0 && postPk > 0 ? db(headPk / postPk) : -Infinity;
    out.push(
      `peak          20*log10(headPeak/postCutPeak) = ${Number.isFinite(peakRatio) ? f1(peakRatio) : "-inf"} dB` +
        `   (head ${f4(headPk)} vs post-cut ${f4(postPk)}, max per bin; descriptive — the ticket's boundary is the RMS ratio)`,
    );
  } else {
    out.push("peak          per-bin peak is not in this snapshot (no lastTurn.ringPeak): the RMS ratio above stands alone. The page");
    out.push("              records the field now; a snapshot pasted from an older build cannot carry it, and this script will not invent one.");
  }
  out.push("");
  out.push(`verdict       ${verdict}`);
  out.push(`route         ${route}`);
  const cautions = [];
  if (cutStep !== null) {
    out.push("status        PROVISIONAL — the cut was guessed from level, so the denominator may be the wrong bins.");
    out.push("              For a number to report, name the bin: node scripts/aec-doubletalk.mjs <snapshot> --cut N");
    cautions.push(`caution       the cut at bin ${cutBin} is a ${f1(cutStep)} dB step. If the reply was cut somewhere else, the denominator`);
    cautions.push("              (and every dB above) moves with it. Re-run with --cut N if you know better.");
    if (cutCandidates.length) {
      cautions.push(`              other candidate steps: ${cutCandidates.map((s) => `bin ${s.bin} at ${f1(s.db)} dB`).join(", ")}`);
    }
  }
  if (probe && probe.ecApplied === true) {
    cautions.push("caution       the probe stream was PROCESSED (ecApplied true): Chrome ignored echoCancellation:false, so its ring proves");
    cautions.push("              nothing about the unprocessed voice. The AEC-ring ratio above does not depend on it.");
  }
  if (probe && probe.verdict === "both-floor") {
    cautions.push("caution       probe verdict both-floor: a second, unprocessed capture heard nothing either — late onset or a dead capture");
    cautions.push("              path, not the canceller. Read the AEC ratio as an upper bound, not as double-talk attenuation.");
  }
  if (probe && probe.verdict === "shared-capture") {
    cautions.push("caution       probe verdict shared-capture (medAbsDb <= 6): Chrome handed both streams one processed capture, so the probe");
    cautions.push("              cannot separate the head from its own echo. Only the AEC ring's own reference bins are used above.");
  }
  if (cautions.length) out.push("", ...cautions);
  out.push("");
  out.push("not proved    one snapshot is one device + one browser + one utterance. Nothing here says the head was INTELLIGIBLE, only");
  out.push("              how far under the post-cut level it sat; and nothing here generalises to another machine.");
  process.stdout.write(out.join("\n") + "\n");
  process.exit(EXIT_OK);
}

analyze(parseArgs(process.argv));