// Guard the shared control rule and the migrated chrome; mode/branch colours are separate.
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('public/buzzy/shapes.css');
const nav = read('public/buzzy/nav.js');
const talk = read('public/buzzy/talk.html');
const stripped = s => s.replace(/\/\*[\s\S]*?\*\//g, '');
assert.match(css, /color-scheme:\s*dark/);
assert.match(css, /scrollbar-color:\s*#6e6e76\s+transparent/i);
assert.match(css, /forced-colors:\s*active/);
assert.match(css, /clip-path:\s*polygon\(var\(--bz-tip\)/);
// Icon hexagons are REGULAR (owner, 2026-12-08: some were wider than tall). The fallback polygon is regular
// in a square box; shapes.js overrides it with --bz-hex pixels in any other box.
const HEX_FALLBACK = 'polygon(50% 0%,93.3013% 25%,93.3013% 75%,50% 100%,6.6987% 75%,6.6987% 25%)';
assert.equal(css.split(`clip-path: var(--bz-hex, ${HEX_FALLBACK}) !important;`).length - 1, 2, 'the icon rule and the phone Talk rule both use the --bz-hex form');
assert.doesNotMatch(css, /polygon\(50% 0%,100% 25%/, 'the squat 100%/25% hexagon is gone');
{
  const pts = HEX_FALLBACK.slice(8, -1).split(',').map(p => p.trim().split(/\s+/).map(parseFloat));
  assert.equal(pts.length, 6);
  // Square box: pointy-top regular hexagon has side x = 50 +/- 43.3013 (= 50 * sqrt(3)/2), vertices at 25% and 75%.
  const half = 50 * Math.sqrt(3) / 2;
  assert.ok(Math.abs(pts[1][0] - (50 + half)) < 0.01 && Math.abs(pts[2][0] - (50 + half)) < 0.01, 'right side at 50 + 43.3013');
  assert.ok(Math.abs(pts[4][0] - (50 - half)) < 0.01 && Math.abs(pts[5][0] - (50 - half)) < 0.01, 'left side at 50 - 43.3013');
  // All six vertices are one radius (50) from the centre, i.e. equal sides.
  for (const [x, y] of pts) assert.ok(Math.abs(Math.hypot(x - 50, y - 50) - 50) < 0.01, `vertex ${x},${y} on the circumscribed circle`);
}
assert.match(css, /border-radius:\s*0\s*!important/);
assert.match(css, /padding-inline:\s*calc\(var\(--bz-tip\)\s*\+\s*var\(--bz-control-padding\)\)\s*!important/, 'elongated controls leave clearance past the tip');
assert.match(css, /\.talk-btn\s*\{\s*--bz-tip:\s*14px/);
assert.match(css, /@media\s*\(max-width:\s*640px\)\s*\{\s*\.talk-btn\s*\{\s*--bz-tip:\s*10px/, 'zero-font-size phone Talk control keeps visible tips');
assert.match(nav, /\/buzzy\/shapes\.css/);
assert.match(nav, /el\.getAttribute\("href"\) === "\/buzzy\/shapes\.css"/, 'shared geometry must survive soft navigation');
assert.match(css, /#micBtn\.talk-btn\s*\{[\s\S]*?width:\s*2\.9rem[\s\S]*?clip-path:\s*var\(--bz-hex, polygon\(50% 0%,93\.3013%/, 'phone Talk is a compact regular hexagon');
assert.match(nav, /#bzChrome \.bz-account\{[^}]*overflow:hidden;\s*text-overflow:ellipsis/, 'long account names cannot overlap Feedback');
assert.match(css, /inset:\s*1\.5px;[\s\S]*?clip-path:\s*inherit/, 'outlined controls need an inset shaped fill');
assert.match(css, /\[role="tab"\][\s\S]*?clip-path:\s*none\s*!important/, 'text tabs remain boxless');
const shapeScript = read('public/buzzy/shapes.js');
assert.match(shapeScript, /Math\.min\(h, w \* 2 \/ SQ3\)[\s\S]*?W = H \* SQ3 \/ 2/, 'non-square icon hexagons are sized H = min(h, w*2/sqrt3), W = H*sqrt3/2');
assert.match(shapeScript, /SQ3 = Math\.sqrt\(3\)/);
assert.match(shapeScript, /setProperty\('--bz-hex', hexPolygon/, 'shapes.js sets --bz-hex for non-square boxes');
assert.match(shapeScript, /new ResizeObserver\(function \(entries\) \{ fitHexes/, 'one ResizeObserver refits icon hexagons');
assert.doesNotMatch(css, /\[role="button"\]/, 'unboxed role buttons and resize grips are not shaped');
assert.match(shapeScript, /border' \+ side \+ 'Width/, 'outlines follow computed borders');
assert.match(shapeScript, /stroke-width','5'[\s\S]*stroke-width','2'/, 'keyboard focus uses a contrasting two-colour ring');
assert.match(talk, /\[role="button"\]:not\(\.bz-rs\)/, 'phone hit-area rules exclude grips');
for (const f of ['public/buzzy/oneboard.css', 'public/buzzy/browse.css', 'public/buzzy/brain.css']) {
  assert.doesNotMatch(stripped(read(f)), /#(?:ffc107|ffd54f|ffb300|ffd40d|b8591f)\b/i, `${f}: fixed interface accent`);
}
const talkStyles = [...talk.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n');
assert.doesNotMatch(stripped(talkStyles), /#(?:ffc107|ffd54f|ffb300|ffd40d|b8591f)\b/i, 'Talk style: fixed interface accent');
assert.doesNotMatch(read('public/buzzy/brain.css'), /scrollbar-width:\s*(none|thin)/);
const agentStyles = read('public/buzzy/agents.css');
const agentScript = read('public/buzzy/agents.js');
const baseAgentLabelRule = agentStyles.match(/html\[data-bz-agent\] #micBtn \.tb-label\s*\{([^}]*)\}/);
assert.ok(baseAgentLabelRule, 'agent label rule exists');
assert.doesNotMatch(baseAgentLabelRule[1], /display\s*:/, 'agent label cannot override the phone hide rule');
assert.match(agentStyles, /@media\s*\(min-width:\s*641px\)\s*\{\s*html\[data-bz-agent\] #micBtn \.tb-label\s*\{\s*display:\s*inline-block/, 'agent label returns above phone width');
// The Hive is gone (owner, 2026-11-30: bots talking to each other are kept in sessions, with both faces).
assert.doesNotMatch(agentStyles, /--hive-h|#bzHive|\.bzag-hive|\.bzag-peek/, 'no Hive: nothing waits above BeeZilla in the strip');
assert.match(agentStyles, /scrollbar-width:\s*none/, 'the strip scrolls without a visible bar');
assert.match(agentStyles, /ctx-meter[^}]*warn[\s\S]*?#ffc107/i, 'context warning retains its meaning colour');
assert.match(read('public/buzzy/calm.css'), /\.ws-busy\s*\{[^}]*#ffc107/i, 'busy warning retains its meaning colour');
assert.match(read('public/buzzy/orchestrate.html'), /--t-approval:\s*#ffc107/i);
assert.match(agentScript, /function fitPhonePanel\(\)/, 'phone agent sheet fits the viewport');
assert.match(agentStyles, /width:\s*var\(--bz-phone-rail\)/, 'drawer handle sets the shared rail width');
assert.match(agentStyles, /inset:\s*0 0 0 var\(--bz-phone-rail\)\s*!important/, 'all phone sheets start after the rail');
assert.match(agentStyles, /width:\s*calc\(100vw - var\(--bz-phone-rail\)\)\s*!important/, 'sheets end at the viewport edge');
assert.match(agentScript, /left:"0px"[\s\S]*?width:window\.innerWidth/, 'the agent sheet covers the page');
assert.match(agentStyles, /#bzAgentPanel\s*\{\s*left:\s*0\s*!important;\s*width:\s*100vw\s*!important/, 'agent sheet covers the rail');
assert.doesNotMatch(agentScript, /hiveWin|openHive|\/api\/buzzy\/hive/, 'no Hive window: pressing BeeZilla opens her panel like any bot');
assert.match(shapeScript, /attributeFilter:\['data-bz-agent'\]/, 'outline colours refresh when the active agent or the accent variables change');
assert.match(shapeScript, /queueMicrotask\(refresh\)/, 'the refresh runs right after the change, even in a tab that draws no frames');
assert.match(shapeScript, /matches\('link\[rel="stylesheet"\]'\)\) scheduleRefresh\(\)/, 'a late stylesheet re-reads every marked control, not only new ones');
assert.match(agentStyles, /html\.bz-agents-drawer #bzFeedback\.min\s*\{\s*display:\s*none/, 'folded feedback hides with the drawer');
assert.match(agentStyles, /#bzAgentPanel\s*\{\s*transition:\s*none\s*!important;\s*transform:\s*none\s*!important/, 'phone sheet has no residual desktop position animation');
assert.match(agentScript, /micLabel\.textContent = "Talk to " \+ micName/, 'idle header follows the agent');
assert.match(agentScript, /fillFaces: fillFaces/, 'the strip lends the faces of bots that talked to Talk and the session lists');
assert.match(nav, /BeeZillaPanelQueue[\s\S]*register/, 'queued panel registrations are drained');
assert.match(talk, /BeeZillaPanelQueue[\s\S]*closeSessionsDrawer/, 'direct Talk load queues sessions');
assert.match(read('public/buzzy/brain.js'), /if \(full && p\) root\.classList\.add\("bzb-show-right"\)/, 'all folder opens reveal the phone tree');
assert.match(read('public/buzzy/brain.css'), /\.bzb \.mem-remembered \.rf-btn\s*\{/, 'Remembered controls restore their style inside the explorer');
assert.doesNotMatch(read('public/buzzy/code-monkey.css'), /max-width:\s*32vw\s*!important/, 'Workshop can grow past its starting width');
assert.match(read('public/buzzy/nav.css'), /--bz-accent:\s*#ffc107/i, 'accent exists before injected styles load');
assert.match(agentScript, /root\.style\.setProperty\("--bzag-text", readable\(c\)\)/, 'agent text uses a contrast-adjusted colour');
assert.doesNotMatch(read('public/buzzy/whiteboard.css'), /rgba\(255,\s*193,\s*7|#ffd54f/i, 'board highlights follow the agent accent');
assert.match(read('public/buzzy/pilot.js'), /bz-pilot-overlay/, 'pilot highlight is outside the clipped target');
assert.equal((read('public/buzzy/waveform.js').match(/getComputedStyle\(/g) || []).length, 1, 'waveform reads the accent once per redraw');
assert.doesNotMatch(shapeScript, /function iconShape/, 'icon geometry is explicit, not inferred from load order');
assert.match(shapeScript, /transition', 'none', 'important'/, 'colours are captured without transitions');
assert.match(shapeScript, /aria-pressed.*aria-selected.*aria-checked.*aria-expanded.*disabled/, 'state changes refresh controls');
assert.match(shapeScript, /function outlineSelect/, 'native selects receive an inset outline');
assert.match(shapeScript, /selector \+ ', select, \[role=/, 'selects receive the focus ring');
assert.match(css, /\.bzb-row,/, 'tree rows retain their indent');
assert.match(agentScript, /BeeZillaPanels\.open\("drawer"\)/, 'drawer closes open sheets');
const workshop = read('public/buzzy/code-monkey.js');
assert.match(workshop, /getComputedStyle\(panel\)\.position !== "fixed"/, 'do not reserve width from the unstyled first-open block');
assert.match(workshop, /bzcm-head-actions[\s\S]*data-cm-list/, 'Workshop actions have their own row');
assert.match(workshop, /panel\.classList\.add\("is-open"\);[\s\S]*?reservePanelWidth\(\);[\s\S]*?classList\.add\("bz-workshop-open"\)/, 'reserve measured Workshop width before applying the page column');
// Do not let a later page override the shared geometry with a higher-specificity
// important declaration; ordinary old radius declarations are neutralized by it.
for (const f of readdirSync(new URL('../public/buzzy/', import.meta.url)).filter(f => /\.(?:css|html)$/.test(f) && f !== 'shapes.css')) {
  const source = stripped(read(`public/buzzy/${f}`));
  assert.doesNotMatch(source, /border-radius\s*:[^;{}]*!important/i, `${f}: important radius overrides shared controls`);
  assert.doesNotMatch(source, /clip-path\s*:[^;{}]*!important/i, `${f}: important clip overrides shared controls`);
}
console.log('one-style: shared shapes, migrated accents and calm scrollbars passed');
