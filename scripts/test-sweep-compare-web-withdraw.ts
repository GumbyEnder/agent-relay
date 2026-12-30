// H-10 follow-up (room 16051 §2, ruled in 16054 §5): a self-contained
// comparison — every figure in the person's message, no live-world ask, no URL —
// offers no web tools on round 1 or later; a live-world comparison keeps them;
// a plain arithmetic turn is unchanged.
import assert from 'node:assert/strict';
import { asksForComparison, numericAmountsIn } from '../src/lib/buzzy/calc.ts';
import { asksTheLiveWorldThisTurn } from '../src/lib/buzzy/webPrepass.ts';
import { selfContainedComparison, withdrawWebTools, followUpTools } from '../src/lib/buzzy/chatToolFollowup.ts';
import { offeredToolNames } from '../src/lib/buzzy/toolRegistry.ts';

const names = (tools: Array<{ function?: { name?: string } }>) => tools.map((t) => t.function?.name ?? '');

// ── Arm 1: a self-contained comparison offers no web tools, round 1 or later ──
// The QA shape from 16051 §2: both legs' figures are in the message.
const selfContained =
  "Buying costs $42,000 plus $1,800 a year for 5 years, minus an $18,000 resale. Leasing is $720 x 60. Which is cheaper — what's the total for each?";
assert.equal(asksForComparison(selfContained), true);
assert.ok(numericAmountsIn(selfContained) >= 2, 'at least two numeric amounts');
assert.equal(asksTheLiveWorldThisTurn(selfContained), false);
assert.equal(selfContainedComparison(asksForComparison(selfContained), selfContained), true);

// The tool surface server.ts builds for a compareLegs arithmetic turn (no draft
// gate, no browser, no lockdown), then the withdrawal it applies on exactly
// those turns. Round 1 is this list.
const surface = offeredToolNames({ draftGateOpen: false }).map((name) => ({ function: { name } }));
assert.ok(surface.some((t) => t.function.name === 'web_search'), 'the untouched surface does offer the web');
assert.ok(surface.some((t) => t.function.name === 'read_web_page'));
assert.ok(surface.some((t) => t.function.name === 'lookup_market_rate'));
const round1 = withdrawWebTools(surface);
assert.ok(!names(round1).includes('web_search'), 'no web_search on round 1');
assert.ok(!names(round1).includes('read_web_page'), 'no read_web_page on round 1');
assert.ok(!names(round1).includes('lookup_market_rate'), 'no live market rate on round 1');
assert.ok(names(round1).includes('calculate'), 'the calculator stays');
assert.ok(names(round1).includes('search_knowledge'), "BeeZilla's own archive is not the web");

// Later rounds: followUpTools derives from the same withdrawn list, so no web
// tool can appear at ANY round — and the calculator stays for the legs (H-10).
assert.deepEqual(names(followUpTools(round1, false, ['calculate'], true)), ['calculate']);
assert.deepEqual(names(followUpTools(round1, false, ['calculate'], false)), []);
assert.deepEqual(names(followUpTools(round1, false, ['web_search'], true)), ['calculate'], 'even a stray web_search call finds no read_web_page behind it — only calculate');

// ── Arm 2: a live-world comparison keeps its web tools (16054 §1's example) ──
const liveWorld = 'compare BTC now against gold';
assert.equal(asksForComparison(liveWorld), true);
assert.equal(asksTheLiveWorldThisTurn(liveWorld), true);
assert.equal(selfContainedComparison(asksForComparison(liveWorld), liveWorld), false);
// Figures AND a live-world ask: the live ask keeps the web.
const figuresLiveWorld = "Option A is $1200 a month and option B is $800 — which is cheaper at today's gold price?";
assert.ok(numericAmountsIn(figuresLiveWorld) >= 2);
assert.equal(asksTheLiveWorldThisTurn(figuresLiveWorld), true);
assert.equal(selfContainedComparison(asksForComparison(figuresLiveWorld), figuresLiveWorld), false);
// A URL in the message keeps them too.
const withUrl = 'Compare $720 vs $800 — the sheet is at https://example.com/plans';
assert.ok(numericAmountsIn(withUrl) >= 2);
assert.equal(selfContainedComparison(asksForComparison(withUrl), withUrl), false);
// A comparison with no figures at all is not self-contained either.
const noFigures = 'which is cheaper, buying or leasing?';
assert.equal(selfContainedComparison(asksForComparison(noFigures), noFigures), false);

// ── Arm 3: a plain arithmetic turn is unchanged ─────────────────────────────
assert.equal(asksForComparison('What’s 15/3?'), false);
assert.equal(selfContainedComparison(asksForComparison('What’s 15/3?'), 'What’s 15/3?'), false);
assert.equal(selfContainedComparison(asksForComparison('Add up 400 and 90 for me.'), 'Add up 400 and 90 for me.'), false);
// withdrawWebTools is a no-op on a list that has no web tools.
assert.deepEqual(
  withdrawWebTools([{ function: { name: 'calculate' } }, { function: { name: 'search_knowledge' } }]),
  [{ function: { name: 'calculate' } }, { function: { name: 'search_knowledge' } }],
);

// ── Wiring: server.ts hands the loop the withdrawn list on exactly those turns ──
// Round 1 is the first completion's tools; the follow-up rounds are
// followUpTools of the same list — both must be turnTools, the
// withdrawn-or-unchanged list, never the raw surface.
import { readFileSync } from 'node:fs';
const serverSrc = readFileSync('src/lib/buzzy/server.ts', 'utf8');
assert.ok(serverSrc.includes('const turnTools = selfContained'), 'the withdrawn list is named and condition-gated');
assert.ok(serverSrc.includes('tools: turnTools, toolChoice'), 'round 1 hands the model the withdrawn list');
assert.ok(serverSrc.includes('followUpTools(turnTools as'), 'the follow-up rounds derive from the same withdrawn list');

console.log('PASS compare-web-withdraw');
