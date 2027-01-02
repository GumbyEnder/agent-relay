/**
 * C-02 narrow follow-up (#21352 item 1, narrowing PR #1028): the TWO
 * original live unsourced descriptive benchmark sentences must be removed
 * WHOLE — the line plus one adjacent newline — when they stand alone on
 * their line, including the `• ` bullet form and the followed-by-another-
 * line form, while every other shape keeps main's exact per-piece rewrite.
 *
 * Live case 1 (#738):   "A typical prime cost target ... is generally
 *                        between 55% and 65% of total sales."
 *                        (main: undetected — the range is not a candidate)
 * Live case 2 (#21027): "... cites that approximately 30% of small
 *                        restaurants close within their first year of
 *                        operation."
 *                        (main: mangled to "approximately a share of ...")
 *
 * Pure function calls against settleUnsourcedPercentages. Zero model
 * calls, zero network, zero spend. Auto-discovered by
 * scripts/run-sweep-tests.mjs.
 *
 * Run: npx tsx scripts/test-sweep-c02-percent-ranges.ts
 */
import { settleUnsourcedPercentages } from "../src/lib/buzzy/replyGuards";

let checks = 0;
const failures: string[] = [];
function check(cond: unknown, label: string): void {
  if (!cond) {
    failures.push(label);
    return;
  }
  checks += 1;
}

const S1 =
  "A typical prime cost target (the sum of cost of goods sold and labor) " +
  "for restaurants is generally between 55% and 65% of total sales.";
const S2 =
  "While specific failure rates vary by market, industry data frequently " +
  "cites that approximately 30% of small restaurants close within their " +
  "first year of operation.";

// 1. Live case 1 standalone: the descriptive range sentence is removed
//    cleanly (a lone unsourced claim empties the reply; no substitution).
{
  const out = settleUnsourcedPercentages(S1);
  check(out === "", `#21352-1: lone descriptive range sentence empties (got ${JSON.stringify(out)})`);
}

// 2. Bullet form: the `• ` bullet line goes whole, neighbours stay; a
//    following bullet and a `- ` bullet behave the same.
{
  const out = settleUnsourcedPercentages(`Key benchmarks:\n\u2022 ${S1}\nTrack weekly receipts.`);
  check(
    out === "Key benchmarks:\nTrack weekly receipts.",
    `#21352-2: bullet range line removed, header + follower intact (got ${JSON.stringify(out)})`,
  );
  const out2 = settleUnsourcedPercentages(`Top line.\n\u2022 ${S1}\n\u2022 Next bullet.\nBottom.`);
  check(
    out2 === "Top line.\n\u2022 Next bullet.\nBottom.",
    `#21352-2: bullet followed by another bullet — untouched neighbours (got ${JSON.stringify(out2)})`,
  );
  const out3 = settleUnsourcedPercentages(`Top.\n- ${S1}\nBottom.`);
  check(out3 === "Top.\nBottom.", `#21352-2: dash bullet range line removed (got ${JSON.stringify(out3)})`);
}

// 3. Standalone sentence on its own line, followed by / preceded by
//    another line: the claim line goes, the neighbour survives byte-for-byte.
{
  const out = settleUnsourcedPercentages(`${S1}\nKeep good records.`);
  check(out === "Keep good records.", `#21352-3: range line followed by another line (got ${JSON.stringify(out)})`);
  const out2 = settleUnsourcedPercentages(`Keep good records.\n${S1}`);
  check(out2 === "Keep good records.", `#21352-3: range line preceded by another line (got ${JSON.stringify(out2)})`);
}

// 4. Live case 2: the "approximately 30% of small restaurants" sentence is
//    removed WHOLE — never mangled into "approximately a share of ..." —
//    standalone, between neighbour lines, and in bullet form.
{
  const out = settleUnsourcedPercentages(S2);
  check(out === "", `#21352-4: lone approximately-group sentence empties (got ${JSON.stringify(out)})`);
  check(!out.includes("a share"), `#21352-4: no "a share" substitution for live case 2 (got ${JSON.stringify(out)})`);
  const nb = settleUnsourcedPercentages(`Intro.\n${S2}\nKeep good records.`);
  check(
    nb === "Intro.\nKeep good records.",
    `#21352-4: approximately-group line removed between neighbours (got ${JSON.stringify(nb)})`,
  );
  const bl = settleUnsourcedPercentages(`Key benchmarks:\n\u2022 ${S2}\nTrack weekly receipts.`);
  check(
    bl === "Key benchmarks:\nTrack weekly receipts.",
    `#21352-4: bullet approximately-group line removed (got ${JSON.stringify(bl)})`,
  );
}

// 5. Grounded preservation: when the owner/evidence supplies the figure,
//    neither live sentence is removed. Prescriptive targets and discount
//    figures keep main's exact behaviour (never removed by the new rule).
{
  const g1 = settleUnsourcedPercentages(S1, {
    ownerText: "Prime cost is generally between 55% and 65% of total sales.",
  });
  check(g1 === S1, `#21352-5: owner-grounded range sentence preserved (got ${JSON.stringify(g1)})`);
  const g1e = settleUnsourcedPercentages(S1, {
    evidenceText: "Industry report: prime cost is generally between 55% and 65% of total sales.",
  });
  check(g1e === S1, `#21352-5: evidence-grounded range sentence preserved (got ${JSON.stringify(g1e)})`);
  const g2 = settleUnsourcedPercentages(S2, {
    ownerText: "Industry data shows approximately 30% of small restaurants close within their first year.",
  });
  check(g2 === S2, `#21352-5: owner-grounded approximately-group sentence preserved (got ${JSON.stringify(g2)})`);
  const prescriptive = "Keep food cost between 28% and 35% of sales.";
  check(
    settleUnsourcedPercentages(prescriptive) === prescriptive,
    `#21352-5: prescriptive "keep ... between" target NOT removed (got ${JSON.stringify(settleUnsourcedPercentages(prescriptive))})`,
  );
  const atTo = "Keep food cost at 28% to 35% of sales.";
  check(
    settleUnsourcedPercentages(atTo) === atTo,
    `#21352-5: prescriptive "keep ... at X to Y" target NOT removed (got ${JSON.stringify(settleUnsourcedPercentages(atTo))})`,
  );
  const d1 = "This week: 10% off all items.";
  check(settleUnsourcedPercentages(d1) === d1, `#21352-5: discount "10% off" unchanged (got ${JSON.stringify(settleUnsourcedPercentages(d1))})`);
  const d2 = "The discount is 15% this weekend.";
  check(settleUnsourcedPercentages(d2) === d2, `#21352-5: discount "15%" unchanged (got ${JSON.stringify(settleUnsourcedPercentages(d2))})`);
}

// 6. Inline multi-sentence lines keep main's EXACT output — the new whole-
//    line removal never fires inside a multi-sentence line, so the
//    #21337 neighbours ("Keep good records.", "U.S.") can never be lost.
{
  const inc = "Failures are 2% to 3% at Acme Inc. Keep good records.";
  const outInc = settleUnsourcedPercentages(inc);
  check(outInc === inc, `#21352-6: inline abbreviation line byte-identical to main (got ${JSON.stringify(outInc)})`);
  check(outInc.includes("Keep good records."), `#21352-6: "Keep good records." survives inline line`);
  const us = "Keep good records in the U.S. Failures are 2% to 3% of sales.";
  const outUs = settleUnsourcedPercentages(us);
  check(outUs === us, `#21352-6: inline U.S. line byte-identical to main (got ${JSON.stringify(outUs)})`);
  check(outUs.includes("Keep good records in the U.S."), `#21352-6: "Keep good records in the U.S." survives inline line`);
}

// 7. Narrowness pins: main's other group-statistic rewrites are untouched
//    (no "approximately" prefix -> main's "a share" rewrite still applies),
//    and a line mixing a prescriptive figure with an approximately-group
//    claim keeps main's per-piece rewrite instead of whole-line removal.
{
  const about = "About 60% of small bakeries close within five years.";
  check(
    settleUnsourcedPercentages(about) === "A share of small bakeries close within five years.",
    `#21352-7: "About N% of" standalone still gets main's a-share rewrite`,
  );
  const nearly = "Nearly 40% of businesses close.";
  check(
    settleUnsourcedPercentages(nearly) === "A share of businesses close.",
    `#21352-7: "Nearly N% of" standalone still gets main's a-share rewrite`,
  );
  const mid = "The report says about 60% of shops fail within a year.";
  check(
    settleUnsourcedPercentages(mid) === "The report says a share of shops fail within a year.",
    `#21352-7: mid-sentence "about N% of" still gets main's a-share rewrite`,
  );
  const mixed =
    "Industry data cites approximately 50% of small restaurants fail and keep food cost below 30%.";
  check(
    settleUnsourcedPercentages(mixed) ===
      "Industry data cites approximately a share of small restaurants fail and keep food cost in check.",
    `#21352-7: prescriptive + approximately mixed line keeps main's per-piece rewrite`,
  );
}

// 8. Idempotency: the removal is a fixpoint (f(f(x)) == f(x)).
{
  const once = settleUnsourcedPercentages(`Key benchmarks:\n\u2022 ${S1}\nTrack weekly receipts.`);
  const twice = settleUnsourcedPercentages(once);
  check(twice === once, `#21352-8: removal is idempotent (once=${JSON.stringify(once)}, twice=${JSON.stringify(twice)})`);
  const once2 = settleUnsourcedPercentages(`Intro.\n${S2}\nKeep good records.`);
  check(settleUnsourcedPercentages(once2) === once2, `#21352-8: removal is idempotent for live case 2`);
}

if (failures.length > 0) {
  const msg = `test-sweep-c02-percent-ranges: ${failures.length} FAILED, ${checks} passed\n` + failures.map((f) => `  FAIL: ${f}`).join("\n");
  console.error(msg);
  throw new Error(msg);
}
console.log(`test-sweep-c02-percent-ranges: ${checks} checks passed`);