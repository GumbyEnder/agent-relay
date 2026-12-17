// Pins the two /buzzy/video-book page fixes from the #810 signed-in QA (buzzygrok, 17080,
// 2026-12-17):
//   A. the save row keeps clear of the floating gear (#bzGear is 44px, nav.js:355; the dock
//      sits 16px inside the bottom-right corner at <=640px, nav.js:410): .acts reserves that
//      60px column, the convention browse.css (#714) and library.html (CR-73) use.
//   C. an id the API answers 404 for ("No such video book", videoBook.nitro.ts:58/60) is
//      terminal: the page stops polling and the three saves are disabled or hidden. A hiccup
//      (5xx, network) still retries after 20s — that line must survive.
// Run: node scripts/test-video-book-page.mjs
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/buzzy/video-book.html', import.meta.url), 'utf8');
let failed = 0;
function check(name, ok, why) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' - ' + (why || ''))); if (!ok) failed++; }

// A — the gear column is reserved on the save row, at phone widths only (the dock moves to
// right:22/bottom:22 above 640px, where the buttons sit from the left anyway).
const media = /@media \(max-width: 640px\) \{\s*\.acts \{ padding-right: 60px; \}\s*\}/.exec(html);
check('the save row reserves the gear column (60px = gear 44px + 16px inset) at <=640px', !!media, 'no "@media (max-width: 640px) { .acts { padding-right: 60px; } }"');

// The inline script parses. Vite never parses inline <script> blocks, so a syntax error here
// ships silent — this is the only gate that catches it.
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
check('one inline script block', blocks.length === 1, `${blocks.length} found`);
const js = blocks.join('\n');
try { new Function(js); check('the inline script parses', true); }
catch (e) { check('the inline script parses', false, e.message); }

// C — get() carries the HTTP status so the catch can tell terminal from hiccup.
check('get() carries the HTTP status on the error', /e\.status\s*=\s*r\.status/.test(js), 'no "e.status = r.status"');

// C — the 404 branch: stop the loop, take the saves away, and return BEFORE the retry line.
const branch = /if \(e\.status === 404\) \{([\s\S]*?)\n        \}/.exec(js);
check('poll() catch has a 404 branch', !!branch, 'no "if (e.status === 404) {"');
if (branch) {
  const body = branch[1];
  check('the 404 branch stops the loop (dead = true)', /dead = true;/.test(body), 'no "dead = true;"');
  check('the 404 branch disables Save as MP4', /\$\("saveMp4"\)\.disabled = true;/.test(body), 'saveMp4 stays enabled');
  check('the 404 branch disables Save the audiobook', /\$\("saveAudio"\)\.disabled = true;/.test(body), 'saveAudio stays enabled');
  check('the 404 branch hides Save captions', /\$\("saveVtt"\)\.classList\.add\("hidden"\);/.test(body), 'saveVtt stays clickable');
  check('the 404 branch says what happened', /setStatus\(e\.message/.test(body), 'no not-found message');
  check('the 404 branch returns before the 20s retry', /return;/.test(body), 'the retry would still run on a 404');
}
check('poll() returns early once dead', /function poll\(\) \{\s*\n\s*if \(dead\) return;/.test(js), 'no "if (dead) return;" at the top of poll()');

// The hiccup path is untouched: any other error still retries after 20s, per the original intent.
check('a hiccup still retries after 20s', /setTimeout\(poll, 20000\);/.test(js), 'the retry line is gone');
check('the retry still says "Trying again shortly"', /Trying again shortly…/.test(js), 'the hiccup message changed');

if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
console.log('video-book-page: all checks passed');