// Guard the shared control rule and the migrated chrome; mode/branch colours are separate.
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('public/buzzy/shapes.css');
const nav = read('public/buzzy/nav.js');
const talk = read('public/buzzy/talk.html');
// The one button (buttons.css): what it takes in, and its list of what is not a button.
const buttonHead = read('public/buzzy/buttons.css').replace(/\/\*[\s\S]*?\*\//g, '').match(/\n:where\((button, [\s\S]*?)\):not\(:where\(([\s\S]*?)\)\)\s*\{/);
assert.ok(buttonHead, 'buttons.css: one rule says what a button is and what is not one');
const [, isButton, notButton] = buttonHead;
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
assert.match(css, /padding-inline:\s*calc\(var\(--bz-tip\)\s*\+\s*var\(--bz-control-padding\)\)\s*calc\(var\(--bz-tip-end, var\(--bz-tip\)\)\s*\+\s*var\(--bz-control-padding\)\)\s*!important/, 'elongated controls leave clearance past the tip');
assert.match(css, /\.talk-btn\s*\{\s*--bz-tip:\s*14px/);
assert.match(css, /@media\s*\(max-width:\s*640px\)\s*\{\s*\.talk-btn\s*\{\s*--bz-tip:\s*10px/, 'zero-font-size phone Talk control keeps visible tips');
assert.match(nav, /\/buzzy\/shapes\.css/);
// The shape, the buttons and their icons are on every page nav.js is on, and stay when a page is swapped in.
const sharedSheets = nav.match(/var SHARED = (\[[^\]]*\]);\s*function isShared\(el\) \{ return SHARED\.indexOf\(el\.getAttribute\("href"\)\) >= 0; \}/);
assert.ok(sharedSheets, 'the sheets every page shares are named once');
for (const sheet of ['shapes', 'buttons', 'icons']) assert.ok(JSON.parse(sharedSheets[1]).includes(`/buzzy/${sheet}.css`), `${sheet}.css must survive soft navigation`);
assert.match(css, /#micBtn\.talk-btn\s*\{[\s\S]*?width:\s*3rem[\s\S]*?clip-path:\s*var\(--bz-hex, polygon\(50% 0%,93\.3013%/, 'phone Talk is a compact regular hexagon');
assert.match(nav, /#bzChrome \.bz-account\{[^}]*overflow:hidden;\s*text-overflow:ellipsis/, 'long account names cannot overlap Feedback');
assert.match(css, /inset:\s*1\.5px;[\s\S]*?clip-path:\s*inherit/, 'outlined controls need an inset shaped fill');
assert.match(notButton, /\.bz-tabs > \*, \.bz-places > \*/, "the menu's words remain boxless");
const shapeScript = read('public/buzzy/shapes.js');
assert.match(shapeScript, /Math\.min\(h, w \* 2 \/ SQ3\)[\s\S]*?W = H \* SQ3 \/ 2/, 'non-square icon hexagons are sized H = min(h, w*2/sqrt3), W = H*sqrt3/2');
assert.match(shapeScript, /SQ3 = Math\.sqrt\(3\)/);
assert.match(shapeScript, /setProperty\('--bz-hex', hexPolygon/, 'shapes.js sets --bz-hex for non-square boxes');
assert.match(shapeScript, /new ResizeObserver\(function \(entries\) \{ fitHexes/, 'one ResizeObserver refits icon hexagons');
assert.doesNotMatch(isButton, /\[role="button"\]/, 'unboxed role buttons and resize grips are not shaped');
assert.match(shapeScript, /border' \+ side \+ 'Width/, 'outlines follow computed borders');
assert.match(shapeScript, /stroke-width','5'[\s\S]*stroke-width','2'/, 'keyboard focus uses a contrasting two-colour ring');
assert.match(talk, /\[role="button"\]:not\(button, \.bz-rs\)/, 'phone hit-area rules exclude grips, and buttons (buttons.css sizes those)');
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
// The Hive is back above BeeZilla (decided 2026-12-23: docs/decisions/the-hive-window-is-back.md).
assert.match(agentStyles, /min-height:\s*calc\(100% \+ var\(--hive-h/, 'the strip always has room for the Hive above BeeZilla');
assert.match(agentStyles, /#bzAgents \.bzag-peek\s*\{[^}]*--bz-tip:\s*0px/, 'the piece of the Hive that always shows is a plain square-cornered bar');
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
assert.match(agentStyles, /html\.bz-agents-drawer #bzAgents \.bzag-close\s*\{\s*display:\s*flex/, 'the phone drawer shows its X: a plain rule loses to the desktop one that hides it');
assert.match(agentScript, /list\.appendChild\(hiveRow\(\)\);\s*if \(S\.bzilla\)/, 'the Hive is the first row, above BeeZilla');
assert.match(agentScript, /BeeZillaPanels\.register\("hive", closeHive\)/, 'the Hive is one of the side panels: opening another closes it');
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
assert.match(read('public/buzzy/brain.css'), /\.bzb button:where\(\.bzb-row, [^)]*\) \{ all: unset;/, "the explorer's reset is for its rows alone, so Remembered's buttons stay buttons");
assert.doesNotMatch(read('public/buzzy/code-monkey.css'), /max-width:\s*32vw\s*!important/, 'Workshop can grow past its starting width');
assert.match(read('public/buzzy/nav.css'), /--bz-accent:\s*#ffc107/i, 'accent exists before injected styles load');
assert.match(agentScript, /root\.style\.setProperty\("--bzag-text", readable\(c\)\)/, 'agent text uses a contrast-adjusted colour');
assert.doesNotMatch(read('public/buzzy/whiteboard.css'), /rgba\(255,\s*193,\s*7|#ffd54f/i, 'board highlights follow the agent accent');
assert.match(read('public/buzzy/pilot.js'), /bz-pilot-overlay/, 'pilot highlight is outside the clipped target');
assert.equal((read('public/buzzy/waveform.js').match(/getComputedStyle\(/g) || []).length, 1, 'waveform reads the accent once per redraw');
assert.doesNotMatch(shapeScript, /function iconShape/, 'icon geometry is explicit, not inferred from load order');
assert.match(shapeScript, /transition', 'none', 'important'/, 'colours are captured without transitions');
assert.match(shapeScript, /aria-pressed.*aria-selected.*aria-checked.*aria-expanded.*disabled/, 'state changes refresh controls');
assert.match(shapeScript, /fieldSelector = [^;]*, select';/, 'drop-downs get their outline drawn like the text boxes (no second line, no older copy of the code)');
assert.match(shapeScript, /toggleAttribute\('data-bz-arrow', job\.arrow\)/, 'a drop-down with the browser\'s own arrow is marked');
assert.match(css, /select\[data-bz-arrow\] \{ border-inline-end: var\(--bz-tip\) solid transparent !important; --bz-tip-end: 1px; \}/, 'and its arrow sits clear of the point, in the padding it had');
assert.match(shapeScript, /\['position', '0px 0px'\], \['size', 'auto'\]\][\s\S]{0,220}list\[i % list\.length\]/, 'the outline never shifts the page\'s own background layers (it swapped the halves of the company drop-down\'s arrow)');
assert.match(shapeScript, /selector \+ ', select, \[role=/, 'selects receive the focus ring');
assert.match(notButton, /\.bzb-row,/, 'tree rows retain their indent');
assert.match(agentScript, /BeeZillaPanels\.open\("drawer"\)/, 'drawer closes open sheets');
const workshop = read('public/buzzy/code-monkey.js');
assert.match(workshop, /getComputedStyle\(panel\)\.position !== "fixed"/, 'do not reserve width from the unstyled first-open block');
assert.match(workshop, /bzcm-head-actions[\s\S]*data-cm-list/, 'Workshop actions have their own row');
assert.match(workshop, /panel\.classList\.add\("is-open"\);[\s\S]*?reservePanelWidth\(\);[\s\S]*?classList\.add\("bz-workshop-open"\)/, 'reserve measured Workshop width before applying the page column');
// Do not let a later page override the shared geometry with a higher-specificity
// important declaration; ordinary old radius declarations are neutralized by it.
for (const f of readdirSync(new URL('../public/buzzy/', import.meta.url)).filter(f => /\.(?:css|html)$/.test(f) && f !== 'shapes.css' && f !== 'buttons.css')) {
  const source = stripped(read(`public/buzzy/${f}`));
  assert.doesNotMatch(source, /border-radius\s*:[^;{}]*!important/i, `${f}: important radius overrides shared controls`);
  assert.doesNotMatch(source, /clip-path\s*:[^;{}]*!important/i, `${f}: important clip overrides shared controls`);
}
// Square corners everywhere (owner, 2026-12-16: "Make sure nothing has rounded edges in the whole UI
// from end to end"), and the search boxes take the buttons' elongated hexagon ("make it so that the
// search box is the same shape as one of those buttons with the square edges"). Text boxes too
// (2026-12-21: "This should be the same for text boxes").
{
  const flat = stripped(css);
  assert.match(flat, /\*,\s*\*::before,\s*\*::after\s*\{\s*border-radius:\s*0\s*!important;\s*\}/, 'one rule squares every box and pseudo-element');
  for (const pseudo of ['::file-selector-button', '::-webkit-color-swatch', '::-moz-color-swatch', '::-webkit-media-controls-enclosure', '::-webkit-media-controls-panel']) {
    assert.match(flat, new RegExp(`(^|\\n)${pseudo.replace(/[-:]/g, (c) => `\\${c}`)}\\s*\\{\\s*border-radius:\\s*0\\s*!important;\\s*\\}`), `${pseudo} squared in a rule of its own`);
  }
  assert.match(flat, /input:is\(\[type="checkbox"\], \[type="radio"\]\):not\(\[data-bz-native\]\)\s*\{[^}]*appearance:\s*none\s*!important/, 'tick boxes and choice dots are drawn by BeeZilla, not the browser');
  assert.match(flat, /input\[type="radio"\]:not\(\[data-bz-native\]\)\s*\{[^}]*clip-path:\s*polygon\(50% 0%,93\.3013% 25%/, 'a choice dot is a regular hexagon');
  assert.match(flat, /input\[type="range"\]:not\(\[data-bz-native\]\)::-webkit-slider-thumb\s*\{[^}]*appearance:\s*none/, 'slider knobs are square');
  const fieldRule = flat.match(/:where\(([^)]*\.bz-search[^)]*)\)\s*\{([^}]*)\}/);
  assert.ok(fieldRule, 'search boxes and text boxes have their own shape rule');
  assert.match(fieldRule[2], /clip-path:\s*polygon\(var\(--bz-tip\) 0, calc\(100% - var\(--bz-tip\)\) 0, 100% 50%/, 'search boxes and text boxes take the buttons\' elongated hexagon');
  const wraps = shapeScript.match(/var wrapSelector = '([^']+)'/);
  assert.ok(wraps, 'shapes.js names the boxes that go round a bare field');
  assert.deepEqual([...wraps[1].split(/,\s*/), '[data-bz-shaped-field]'].sort(), fieldRule[1].split(/,\s*/).sort(), 'shapes.css and shapes.js name the same boxes');
  assert.match(shapeScript, /function shapeFields\(list\)/, 'the boxes get a whole outline (a clip cuts a CSS border off the slants)');
  assert.match(shapeScript, /\(job\.paint \? line : 2 \* line\)/, 'the outline sits on the clip edge at twice the border width');
  assert.match(shapeScript, /function boxSize\(s\)[\s\S]*?size = el\.offsetWidth \? boxSize\(s\)/, 'the outline is drawn at the true size: rounded up, a full Talk box lost its bottom line in Firefox and Safari');
  // Every kind of text field is looked at, now and when a page adds one, and marked if it draws a box.
  const kinds = shapeScript.match(/var textSelector = 'textarea, input:not\(\[type\]\), ' \+ \[([^\]]+)\]/);
  assert.ok(kinds, 'shapes.js finds text fields by kind, not by a list of names');
  for (const kind of ['text', 'search', 'email', 'password', 'url', 'tel', 'number', 'date']) assert.ok(kinds[1].includes(`'${kind}'`), `${kind} boxes take the shape`);
  assert.match(shapeScript, /root\.querySelectorAll\(fieldSelector \+ ', ' \+ textSelector\)/, 'a text box added later is shaped too');
  assert.match(shapeScript, /toggleAttribute\('data-bz-shaped-field', job\.shaped\)/, 'only a field that draws its own box is marked');
  assert.match(shapeScript, /hasAttribute\('data-bz-native'\)/, 'data-bz-native opts a field out');
  assert.match(flat, /@media not all and \(forced-colors: active\) \{\s*textarea\[data-bz-shaped-field\] \{ border-inline: var\(--bz-tip\) solid transparent !important;/, 'a tall box keeps its words and scroll bar clear of its points');
  assert.match(flat, /\[data-bz-lined\]:autofill \{ border-block-color: var\(--bz-line\) !important; \}/, 'a saved email or password keeps a line: the browser drops the drawn one');
  assert.match(shapeScript, /closest\(fieldSelector\) \|\| event\.target\.closest\(textSelector\)/, 'a title that draws its box only while you type takes the shape too');
  assert.match(shapeScript, /getPropertyValue\(prop\) !== rec\[prop\]\.ours\) return;/, 'a style the page puts on a box later is the page\'s own, and stays (outside review, 2026-12-21)');
  // The Talk bar is painted, never clipped: its privacy window opens out of it.
  assert.match(shapeScript, /var paintSelector = '\.talk-bar'/, 'the Talk bar takes the shape by paint');
  assert.doesNotMatch(flat, /(^|[,}\s])(\.wb-dock )?\.talk-bar(\.is-grown)?\s*(,[^{}]*)?\{[^}]*clip-path/, 'a clip on the Talk bar would cut its privacy window off');
  assert.doesNotMatch(shapeScript, /'stroke-linejoin','round'/, 'the keyboard focus ring has sharp corners');
  assert.match(read('public/buzzy/options.html'), /\.ao-field svg \{\s*position: absolute; z-index: 1;/, 'the options search icon paints above its clipped box');
  // High-contrast (forced colours) mode repaints the backgrounds these are drawn with (outside review, 2026-12-16).
  const forced = [...flat.matchAll(/@media \(forced-colors: active\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
  assert.match(forced, /:where\(\.bz-search, \.talk-field, \[data-bz-shaped-field\], select\) \{ clip-path: none !important; \}/, 'search boxes, text boxes and drop-downs are plain bordered boxes in high-contrast mode');
  assert.match(shapeScript, /highContrast\.matches\) return;/, '…and nothing is drawn over them there');
  assert.match(forced, /outline: 2px solid Highlight !important/, '…with a system-colour focus ring');
  assert.match(forced, /input:is\(\[type="checkbox"\], \[type="radio"\], \[type="range"\]\):not\(\[data-bz-native\]\) \{ appearance: auto !important;/, 'tick boxes, choice dots and sliders are the browser\'s own in high-contrast mode');
  assert.match(flat, /:where\(label\):has\(> input\[type="radio"\]:not\(\[data-bz-native\]\):focus-visible\) \{ outline: 2px solid/, 'a focused choice dot also marks its option, for light panels');
  assert.match(flat, /@supports selector\(::-webkit-scrollbar\) \{\s*@media not all and \(forced-colors: active\)/, 'square scroll bars leave high-contrast mode alone');
}
// Rounded corners drawn by script or in SVG, which the CSS rule cannot reach.
assert.doesNotMatch(read('public/buzzy/voice-stage.js'), /arcTo\(/, 'the voice level bars are square');
assert.doesNotMatch(read('public/buzzy/sketch.html').match(/polyDraft\.points\.forEach[\s\S]{0,400}/)[0], /\.arc\(/, 'polygon corner handles are square');
for (const f of ['public/buzzy/brain.js', 'public/buzzy/agents.js', 'public/buzzy/privacy.js', 'public/buzzy/browse.js', 'public/buzzy/code-monkey.js', 'public/buzzy/orchestrate.html']) {
  assert.doesNotMatch(read(f), /<rect\b[^>]*\brx=/, `${f}: icon rectangles are square`);
}
assert.doesNotMatch(read('public/buzzy/orchestrate.html'), /svgEl\("rect"[^)]*\brx:/, 'Orchestrate\'s step cards are square');
assert.doesNotMatch(read('public/buzzy/orchestrate.html'), /svgEl\("circle"[^)]*o-port/, 'Orchestrate\'s connection points are square, like the board\'s');
assert.doesNotMatch(read('public/buzzy/whiteboard.js'), /setAttribute\("rx"/, 'the board\'s line labels are square');
assert.doesNotMatch(read('public/buzzy/talk.html').match(/id="bzCopy"[\s\S]*?<\/button>/)[0], /\brx=|a2 2/, 'the Copy page link icon is square');
for (const line of read('public/buzzy/icons/bz-icons.svg').split('\n').filter((l) => /<symbol id="/.test(l) && !/id="tool-rrect"/.test(l))) {
  assert.doesNotMatch(line, /<rect\b[^>]*\brx=/, `sprite ${line.match(/id="([^"]+)"/)[1]}: square frame (only the rounded-rectangle tool shows a rounded one)`);
}
// The desktop Settings window and the shared-page view do not load shapes.css; nor does an email.
assert.doesNotMatch(read('public/buzzy/settings.html'), /border-radius:\s*(?!0\s*;)[^;\s][^;]*;/, 'desktop Settings: square corners');
assert.match(read('public/buzzy/settings.html'), /input\[type="radio"\] \{[^}]*clip-path: polygon\(50% 0%,93\.3013% 25%/, 'desktop Settings: hexagon choice dots');
assert.match(read('public/buzzy/settings.html'), /select \{[^}]*appearance: none/, 'desktop Settings: a square drop-down');
assert.doesNotMatch(read('src/lib/buzzy/pageShare.ts'), /border-radius/, 'a shared page has square corners');
assert.doesNotMatch(read('src/lib/mailer.ts'), /border-radius/, 'sign-in and verify emails have square buttons');
for (const f of ['public/buzzy/shared.html', 'public/buzzy/join.html']) {
  assert.match(read(f), /href="\/buzzy\/shapes\.css"/, `${f}: a standalone page still loads the square-corner rule`);
}
console.log('one-style: shared shapes, migrated accents and calm scrollbars passed');
console.log('one-style: square corners everywhere, hexagon search boxes and text boxes passed');

// Keep browser-native media chrome out: it bypasses our square shape and keyboard styling.
for (const f of readdirSync(new URL('../public/buzzy/', import.meta.url), { recursive: true })) {
  if (!/\.(?:html|js|mjs)$/i.test(f)) continue;
  assert.doesNotMatch(read('public/buzzy/' + f), /<(?:audio|video)\b[^>]*\scontrols(?:\s|=|\/?>)|\.controls\s*=\s*true\b|\.setAttribute\(\s*["']controls["']/i, f + ': use the shared media player');
}
