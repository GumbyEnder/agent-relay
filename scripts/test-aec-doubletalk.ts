/**
 * Issue 299 — the double-talk attenuation analysis is arithmetic, so it is tested
 * on fixtures whose answer is known by hand, not on a recording nobody has yet.
 *
 * What this proves:
 *   1. the dB ratio is right: 20*log10(headRms/postCutRms) for a -6 dB head, the
 *      -20 dB decision boundary, and a -26 dB head, each hand-computed below and
 *      each within 0.5 dB of the script's number;
 *   2. the boundary is the ticket's: -20.0 dB is "head present", anything under
 *      it is "partial";
 *   3. a head that is all exact zeros is "floor only during double-talk" and the
 *      route is the architectural one — a number, not a shrug;
 *   4. a deaf ring is REFUSED: exit 2, the words "ring deaf during playback,
 *      measurement invalid", and no ratio anywhere in the output (issue 299: a
 *      deaf-ring number must never be read as attenuation);
 *   5. the cut is never guessed silently: without --cut/--auto-cut the script
 *      exits non-zero and prints the ring instead of a number;
 *   6. the ticket's peak half: with lastTurn.ringPeak the script prints
 *      20*log10(headPeak/postCutPeak) beside the RMS ratio without moving the
 *      verdict, a zeroed head is -inf there too, and a snapshot without the
 *      field says so instead of inventing one.
 *
 * The fixtures are shaped exactly like `BeeZillaVoice.state()`: lastTurn.ring /
 * ringZero / ringPeak / ringMs / takeId / why / probe. 15 bins x 250 ms = the
 * 3.5 s ring.
 *
 *   run: npx tsx scripts/test-aec-doubletalk.ts
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = "scripts/aec-doubletalk.mjs";
const BINS = 15;
const CUT = 6; // first bin after the reply stopped: bins 0..5 double-talk, 6..14 reference
const POST_RMS = 0.1; // the owner's own voice, reply stopped — the reference level
const PRE_HEAD_RMS = 0.004; // bins 0..1: the reply's tail / room tone before the head

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

/** 4 dp, exactly like preRollTake rounds a bin. */
const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

/**
 * The dB a head lands at, by hand: the ratio of two amplitudes.
 *   -6 dB  -> a little over half      (20*log10(0.5012) = -6.0)
 *   -20 dB -> one tenth               (20*log10(0.1)    = -20.0)
 *   -26 dB -> one twentieth           (20*log10(0.05)   = -26.0)
 */
const ampAtDb = (d: number) => POST_RMS * Math.pow(10, d / 20);

function fixture(headDb: number | null, opts: { deaf?: boolean; headPeak?: number; postPeak?: number } = {}) {
  const head = headDb === null ? 0 : round4(ampAtDb(headDb));
  const withPeak = opts.headPeak !== undefined && opts.postPeak !== undefined;
  const ring: number[] = [];
  const ringZero: number[] = [];
  const ringPeak: number[] = [];
  for (let i = 0; i < BINS; i++) {
    if (opts.deaf) {
      ring.push(0);
      ringZero.push(1);
      ringPeak.push(0);
    } else if (i < 2) {
      ring.push(PRE_HEAD_RMS);
      ringZero.push(0);
      ringPeak.push(round4(PRE_HEAD_RMS * 4));
    } else if (i < CUT) {
      ring.push(head);
      ringZero.push(head === 0 ? 1 : 0); // a zeroed head is exactly zero: it was handed silence
      ringPeak.push(opts.headPeak !== undefined ? opts.headPeak : round4(head * 4));
    } else {
      ring.push(POST_RMS);
      ringZero.push(0);
      ringPeak.push(opts.postPeak !== undefined ? opts.postPeak : round4(POST_RMS * 4));
    }
  }
  const lastTurn: Record<string, unknown> = {
    takeId: 7,
    headMs: 980,
    why: "edge-low",
    clipMs: 2897,
    leadMs: 60,
    clipPeak: 0.9,
    headPeak: head,
    headPeakSpanMs: 240,
    bodyPeak: 0.9,
    aec: { ec: true, ns: true, agc: true, sr: 48000, ch: 1, dev: "1a2b3c4d" },
    ringMs: BINS * 250,
    ring,
    ringZero,
    rebuiltAt: null,
    probe: {
      ms: BINS * 250,
      ring: ring.map((v) => round4(v * 1.2)),
      ringZero,
      frames: 82,
      peak: 0.31,
      agoMs: 340,
      settings: { ec: false, ns: false, agc: false, sr: 48000, ch: 1, dev: "1a2b3c4d" },
      ecApplied: false,
      err: null,
      verdict: headDb === null ? "aec-floor" : "separate-capture",
      medAbsDb: 3.2,
      deltas: [3.1, 3.2, 3.4],
    },
  };
  // ringPeak rides along only when the caller asks for it: the default fixture
  // is then a snapshot from a build WITHOUT the field, which is the backward-
  // compatibility case the probe must handle.
  if (withPeak) lastTurn.ringPeak = ringPeak;
  return { lastTurn };
}

function run(dir: string, name: string, doc: unknown, args: string[] = []) {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify(doc, null, 2));
  const r = spawnSync(process.execPath, [SCRIPT, file, ...args], { encoding: "utf8" });
  return { code: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
}

function measuredDb(out: string): number | null {
  const m = out.match(/ratio\s+20\*log10\(headRms\/postCutRms\)\s*=\s*(-?\d+(?:\.\d+)?) dB/);
  return m ? Number(m[1]) : null;
}

function measuredPeakDb(out: string): number | null {
  const m = out.match(/peak\s+20\*log10\(headPeak\/postCutPeak\)\s*=\s*(-?\d+(?:\.\d+)?) dB/);
  return m ? Number(m[1]) : null;
}

function measuredVerdict(out: string): string | null {
  const m = out.match(/^verdict\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

function main() {
  const dir = mkdtempSync(join(tmpdir(), "aec-doubletalk-"));
  try {
    // ── 1. -6 dB: the head is present and survives ─────────────────────────
    {
      const r = run(dir, "minus6", fixture(-6), ["--cut", String(CUT)]);
      const want = -6; // by hand: 20*log10(0.0501 / 0.1) = -6.0
      check("-6 dB fixture exits 0", r.code === 0, `exit ${r.code}: ${r.out}`);
      const got = measuredDb(r.out);
      check("-6 dB fixture computes a ratio", got !== null, "no ratio line");
      check(`-6 dB fixture is ${want} dB within 0.5 dB`, got !== null && Math.abs(got - want) <= 0.5, `got ${got}`);
      check('-6 dB fixture verdict is "head present"', measuredVerdict(r.out) === "head present", `got ${measuredVerdict(r.out)}`);
      check("-6 dB fixture routes to no work needed", /no work needed/.test(r.out), "route line missing");
      check("-6 dB fixture prints the post-cut reference", /post-cut RMS\s+0\.1000/.test(r.out), "reference not 0.1000");
      check("-6 dB fixture prints all 15 bins", (r.out.match(/^\s*\d+\s+\d+-\d+\s/gm) || []).length === BINS, "wrong bin count");
    }

    // ── 2. -20 dB: the ticket's boundary, still "head present" ─────────────
    {
      const r = run(dir, "minus20", fixture(-20), ["--cut", String(CUT)]);
      const want = -20; // by hand: 20*log10(0.01 / 0.1) = -20.0
      check("-20 dB fixture exits 0", r.code === 0, `exit ${r.code}: ${r.out}`);
      const got = measuredDb(r.out);
      check(`-20 dB fixture is ${want} dB within 0.5 dB`, got !== null && Math.abs(got - want) <= 0.5, `got ${got}`);
      check('-20 dB boundary is "head present" (>= -20)', measuredVerdict(r.out) === "head present", `got ${measuredVerdict(r.out)}`);
    }

    // ── 2b. a hair under the boundary is not "present" ─────────────────────
    {
      const r = run(dir, "minus205", fixture(-20.5), ["--cut", String(CUT)]);
      const got = measuredDb(r.out);
      check("-20.5 dB fixture measures about -20.5 dB", got !== null && Math.abs(got - -20.5) <= 0.5, `got ${got}`);
      check('-20.5 dB is "partial", not "head present"', measuredVerdict(r.out) === "partial", `got ${measuredVerdict(r.out)}`);
      check("-20.5 dB routes to the architectural fix", /second capture stream with echoCancellation:false/.test(r.out), "route line missing");
    }

    // ── 3. -26 dB: present but under what a transcriber hears ──────────────
    {
      const r = run(dir, "minus26", fixture(-26), ["--cut", String(CUT)]);
      const want = -26; // by hand: 20*log10(0.0050 / 0.1) = -26.0
      check("-26 dB fixture exits 0", r.code === 0, `exit ${r.code}: ${r.out}`);
      const got = measuredDb(r.out);
      check(`-26 dB fixture is ${want} dB within 0.5 dB`, got !== null && Math.abs(got - want) <= 0.5, `got ${got}`);
      check('-26 dB fixture verdict is "partial"', measuredVerdict(r.out) === "partial", `got ${measuredVerdict(r.out)}`);
    }

    // ── 4. all-zero head: the floor-only case, and the guessed cut ─────────
    {
      const r = run(dir, "zerohead", fixture(null), ["--cut", String(CUT)]);
      check("all-zero head fixture exits 0", r.code === 0, `exit ${r.code}: ${r.out}`);
      check(
        'all-zero head verdict is "floor only during double-talk"',
        measuredVerdict(r.out) === "floor only during double-talk",
        `got ${measuredVerdict(r.out)}`,
      );
      check(
        "all-zero head routes to the architectural fix",
        /second capture stream with echoCancellation:false for the barge detector \+ far-end-aware transcription/.test(r.out),
        "route line missing",
      );
      check("all-zero head reports -inf, not a fake number", /ratio\s+20\*log10\(headRms\/postCutRms\) = -inf dB/.test(r.out), "ratio not -inf");
      check("all-zero head still prints a real reference", /post-cut RMS\s+0\.1000/.test(r.out), "reference not 0.1000");

      const auto = run(dir, "zerohead-auto", fixture(null), ["--auto-cut"]);
      check("--auto-cut finds the cut when the step is unmistakable", auto.code === 0, `exit ${auto.code}: ${auto.out}`);
      check(
        "--auto-cut says the cut was guessed",
        /GUESSED by --auto-cut/.test(auto.out) && /re-run with --cut N/i.test(auto.out),
        "guess not announced",
      );
      check(
        "--auto-cut marks the number provisional",
        /cut GUESSED — provisional/.test(auto.out) && /status\s+PROVISIONAL/.test(auto.out),
        "provisional marker missing",
      );
      check(
        "--auto-cut lands on the same verdict",
        measuredVerdict(auto.out) === "floor only during double-talk",
        `got ${measuredVerdict(auto.out)}`,
      );

      // The limitation, asserted so it cannot become a silent lie: a head that
      // survives at -6 dB is only 6 dB under the reference, so level alone cannot
      // tell the head's onset from the cut — --auto-cut picks the LOUDER step (the
      // onset) and reports a number that is not -6 dB, flagged provisional.
      const trap = run(dir, "minus6-auto", fixture(-6), ["--auto-cut"]);
      const trapped = measuredDb(trap.out);
      check(
        "--auto-cut on a -6 dB head picks the wrong bin and says so",
        trap.code === 0 && trapped !== null && Math.abs(trapped - -6) > 0.5 && /cut GUESSED — provisional/.test(trap.out),
        `got ${trapped}`,
      );
      check(
        "--auto-cut offers the other candidate bins",
        /other candidate steps: bin \d+ at/.test(trap.out),
        "no alternate candidates listed",
      );
    }

    // ── 5. deaf ring: refused, non-zero, never a number ────────────────────
    {
      const r = run(dir, "deaf", fixture(-6, { deaf: true }), ["--cut", String(CUT)]);
      check("deaf ring exits non-zero", r.code !== 0 && r.code !== null, `exit ${r.code}`);
      check("deaf ring says the measurement is invalid", /ring deaf during playback, measurement invalid/.test(r.out), "refusal text missing");
      check("deaf ring prints no ratio", measuredDb(r.out) === null, "a ratio was printed for a deaf ring");
      check("deaf ring prints no verdict", measuredVerdict(r.out) === null, `verdict printed: ${measuredVerdict(r.out)}`);
    }

    // ── 6. a cut is never guessed silently ─────────────────────────────────
    {
      const r = run(dir, "nocut", fixture(-6));
      check("no cut named exits non-zero", r.code !== 0 && r.code !== null, `exit ${r.code}`);
      check("no cut named prints no ratio", measuredDb(r.out) === null, "a ratio was printed without a cut");
      check("no cut named prints the ring so a human can name the bin", /next\s+N = the first bin recorded after you stopped hearing the reply/.test(r.out), "guidance missing");
    }

    // ── 7. --ring looks without measuring ──────────────────────────────────
    {
      const r = run(dir, "look", fixture(-6), ["--ring"]);
      check("--ring exits 0", r.code === 0, `exit ${r.code}: ${r.out}`);
      check("--ring prints the table", (r.out.match(/^\s*\d+\s+\d+-\d+\s/gm) || []).length === BINS, "wrong bin count");
      check("--ring prints no ratio", measuredDb(r.out) === null, "a ratio was printed by --ring");
      check("--ring prints the exact-zero column", /exact-zero/.test(r.out), "no exact-zero column");
    }

    // ── 8. both snapshot shapes the page actually emits ────────────────────
    {
      const bare = fixture(-6).lastTurn; // a bare lastTurn, and also a cutBin in the JSON
      (bare as Record<string, unknown>).cutBin = CUT;
      const r = run(dir, "bare", bare, []);
      check("bare lastTurn with cutBin in the JSON measures", r.code === 0, `exit ${r.code}: ${r.out}`);
      const got = measuredDb(r.out);
      check("bare lastTurn gives the same -6 dB", got !== null && Math.abs(got - -6) <= 0.5, `got ${got}`);
      check("cutBin in the JSON is reported as named, not guessed", /named by the walk/.test(r.out), "cut provenance missing");
    }

    // ── 9. a snapshot without ringZero is refused (deaf cannot be ruled out) ─
    {
      const broken = fixture(-6);
      delete (broken.lastTurn as Record<string, unknown>).ringZero;
      const r = run(dir, "nozero", broken, ["--cut", String(CUT)]);
      check("missing ringZero exits non-zero", r.code !== 0 && r.code !== null, `exit ${r.code}`);
      check("missing ringZero explains itself", /ringZero/.test(r.out), "no explanation");
    }

    // ── 10. the ticket's peak half: lastTurn.ringPeak ──────────────────────
    {
      // head peak 0.02 vs post-cut peak 0.4: 20*log10(0.05) = -26.0 dB by hand,
      // while the RMS ratio stays at the -20 dB boundary — peak is descriptive,
      // the verdict is the ticket's RMS rule and must not move.
      const r = run(dir, "peak", fixture(-20, { headPeak: 0.02, postPeak: 0.4 }), ["--cut", String(CUT)]);
      check("peak fixture exits 0", r.code === 0, `exit ${r.code}: ${r.out}`);
      const pk = measuredPeakDb(r.out);
      check("peak fixture computes the peak ratio", pk !== null, "no peak line");
      check("peak ratio is -26.0 dB by hand (20*log10(0.02/0.4))", pk !== null && Math.abs(pk - -26) <= 0.5, `got ${pk}`);
      check("peak does not move the RMS verdict", measuredVerdict(r.out) === "head present", `got ${measuredVerdict(r.out)}`);
      const rms = measuredDb(r.out);
      check("peak does not move the RMS ratio", rms !== null && Math.abs(rms - -20) <= 0.5, `got ${rms}`);
      check("peak column is in the table", /rms\s+peak\s+dBFS/.test(r.out), "no peak column");
    }
    {
      // A zeroed head has a zero peak too: -inf, like the RMS ratio.
      const r = run(dir, "peak-zero", fixture(null, { headPeak: 0, postPeak: 0.4 }), ["--cut", String(CUT)]);
      check("zero-peak head reports -inf", /peak\s+20\*log10\(headPeak\/postCutPeak\) = -inf dB/.test(r.out), "peak not -inf");
      check("zero-peak head still gets the floor verdict", measuredVerdict(r.out) === "floor only during double-talk", `got ${measuredVerdict(r.out)}`);
    }
    {
      // An older snapshot without the field: say so, measure nothing extra.
      const r = run(dir, "nopeak", fixture(-6), ["--cut", String(CUT)]);
      check("snapshot without ringPeak still measures the RMS ratio", r.code === 0 && measuredDb(r.out) !== null, `exit ${r.code}`);
      check("snapshot without ringPeak says peak is missing", /ringPeak/.test(r.out) && /will not invent/.test(r.out), "no explanation");
    }
    {
      // ringPeak beside a different-length ring: refuse, like ringZero's.
      const bad = fixture(-6, { headPeak: 0.05, postPeak: 0.4 });
      (bad.lastTurn.ringPeak as number[]).pop();
      const r = run(dir, "peak-mismatch", bad, ["--cut", String(CUT)]);
      check("mismatched ringPeak exits non-zero", r.code !== 0 && r.code !== null, `exit ${r.code}`);
      check("mismatched ringPeak explains itself", /ringPeak/.test(r.out), "no explanation");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(failures === 0 ? "\naec-doubletalk: all checks passed" : `\naec-doubletalk: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();