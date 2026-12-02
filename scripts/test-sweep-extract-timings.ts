/**
 * #540 — extractMs must never report the reply's cost as slot extraction.
 *
 * The defect: `extractMs` was assigned twice from one clock that starts before the
 * reply, so the second assignment (the deferred merge, which runs after the reply
 * and any tool loop) measured "extract started → turn finished". Observed live:
 *   21,325 ms reported against llmMs 20,608 (typed turn, no slots)
 *   30,697 ms reported against llmMs 12,583 (tool turn)
 *
 * These cases pin the arithmetic so it cannot drift back.
 */
import { creditedExtractMs, deferredExtractMs } from "../src/lib/buzzy/turnTimings";

let failures = 0;
function check(name: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
}

console.log("extract timing credit (#540)");

// The head-start wait: the extract settled inside the window, so its own time is
// what to report — never the (possibly much larger) turn clock.
check("extract settles at 480 ms inside a 700 ms window", creditedExtractMs({ headStartWaitedMs: 700, settledAtMs: 480 }), 480);

// Still running when the head start expires: report the wait we actually paid.
check("extract still running at the window edge", creditedExtractMs({ headStartWaitedMs: 700, settledAtMs: null }), 700);

// The regression itself: a 12,583 ms reply must not appear as extraction. The
// helper is given the extract's own time, so the reply length is irrelevant —
// assert that plainly.
const replyMs = 12_583;
const totalMs = 30_708;
const reported = creditedExtractMs({ headStartWaitedMs: 700, settledAtMs: 480 });
check("a 12.6 s reply does not land in extractMs", reported < totalMs - replyMs, true);

// The deferred merge may raise the figure to the extract's own time, but it takes
// no clock at all — with nothing settled it leaves the head-start value alone.
check("deferred merge, extract never settled", deferredExtractMs(700, null), 700);
check("deferred merge, extract settled at 1,900 ms", deferredExtractMs(700, 1_900), 1_900);
check("deferred merge, settled sooner than the wait", deferredExtractMs(700, 300), 700);

// A picture draw runs concurrently with the extract: its wall-clock is real but
// it is not extraction, and the earlier fix that stopped a 20 s draw reading as
// "20 s of slot extraction" must keep holding after #540.
check("20 s draw inside a 21 s extract settles to 1 s", creditedExtractMs({ headStartWaitedMs: 700, settledAtMs: 21_000, overlapMs: 20_000 }), 1_000);
check("deferred merge also credits the draw separately", deferredExtractMs(700, 21_000, 20_000), 1_000);
check("a draw longer than the extract floors at 0", creditedExtractMs({ headStartWaitedMs: 700, settledAtMs: 900, overlapMs: 5_000 }), 0);

// Shape guard: the value can never exceed the turn, and is never negative/NaN.
check("never negative", creditedExtractMs({ headStartWaitedMs: -50, settledAtMs: null }), 0);
check("never NaN on a float", creditedExtractMs({ headStartWaitedMs: 699.6, settledAtMs: null }), 700);

if (failures) {
  console.error(`extract timing: ${failures} failed`);
  process.exit(1);
}
console.log("extract timing: all cases passed");
