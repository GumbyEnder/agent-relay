// Checks the picture-fit table in agents.js (BeeZillaAgents.pic) and that brain.js's hexagon is regular.
// Run: node scripts/test-zilla-fit.mjs
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../public/buzzy/', import.meta.url);
const agents = readFileSync(new URL('agents.js', dir), 'utf8');
const brain = readFileSync(new URL('brain.js', dir), 'utf8');
let failed = 0;
function check(name, ok, why) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' - ' + why)); if (!ok) failed++; }

const EXPECT = { bee: [23, 45, 232, 246], bull: [22, 73, 233, 246], bunny: [23, 8, 232, 247], frog: [15, 94, 241, 247], monkey: [14, 79, 240, 246] };
const table = {};
const block = /var FIT = \{([\s\S]*?)\};/.exec(agents);
check('fit table found in agents.js', !!block, 'no "var FIT = {...}"');
if (block) for (const m of block[1].matchAll(/(\w+):\s*\[\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)\s*\]/g)) table[m[1]] = m.slice(2).map(Number);

const families = [...new Set(readdirSync(new URL('zillas/', dir)).filter(f => f.endsWith('.webp')).map(f => f.replace(/\.webp$/, '').split('-')[0]))];
check('picture families found', families.length > 0, 'public/buzzy/zillas has no webp files');
for (const fam of families) check(`family "${fam}" has a content box`, Array.isArray(table[fam]), 'missing from FIT');
for (const [fam, box] of Object.entries(EXPECT)) check(`box for ${fam}`, JSON.stringify(table[fam]) === JSON.stringify(box), `got ${JSON.stringify(table[fam])}, want ${JSON.stringify(box)}`);
const face = /var FIT_BEE_FACE = \[\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)\s*\]/.exec(agents);
check('BeeZilla face box', !!face && face.slice(1).map(Number).join() === '19,18,108,108', 'FIT_BEE_FACE is not 19,18,108,108');

const exp = /window\.BeeZillaAgents\s*=\s*\{[\s\S]*?\n {2}\};/.exec(agents);
check('pic exported on window.BeeZillaAgents', !!exp && /\bpic:\s*pic\b/.test(exp[0]), 'no "pic: pic" in the export');

const hex = /<path d="(M12 2\.6[^"]*)" stroke-linejoin/.exec(brain);
check('hexagon path found in brain.js shape()', !!hex, 'not found');
if (hex) {
  // the path mixes absolute points and V/H shorthand; read them by letter instead
  const pts = []; let x = 0, y = 0;
  for (const m of hex[1].matchAll(/([MLHVZ])([^MLHVZ]*)/g)) {
    const v = (m[2].match(/-?\d+(\.\d+)?/g) || []).map(Number);
    if (m[1] === 'M' || m[1] === 'L') { x = v[0]; y = v[1]; pts.push([x, y]); }
    else if (m[1] === 'H') { x = v[0]; pts.push([x, y]); }
    else if (m[1] === 'V') { y = v[0]; pts.push([x, y]); }
  }
  const px = pts.map(p => p[0]), py = pts.map(p => p[1]);
  const w = Math.max(...px) - Math.min(...px), h = Math.max(...py) - Math.min(...py);
  check('hexagon has six corners', pts.length === 6, `${pts.length} points`);
  check('hexagon is regular (width/height = sqrt(3)/2 within 0.5%)', Math.abs(w / h / (Math.sqrt(3) / 2) - 1) < 0.005, `width ${w}, height ${h}, ratio ${(w / h).toFixed(4)}`);
}
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
console.log('zilla-fit: all checks passed');
