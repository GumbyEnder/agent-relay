import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Run the page's actual colour selection and flood without a DOM. The sweep
// runner picks this up in test:ci; the browser probe covers the button and PNGs.
const source = readFileSync(process.env.SKETCH_HTML || 'public/buzzy/sketch.html', 'utf8');
const start = source.indexOf('    function edgeColor(');
const end = source.indexOf('    function removedMessage()', start);
assert.ok(start >= 0 && end > start, 'found background selection and flood');
const context = vm.createContext({});
vm.runInContext(source.slice(start, end), context);

const subject = [220, 30, 30, 255], background = [127, 127, 127, 255];
const matching = [128, 128, 128, 255], outlier = [143, 143, 143, 255];
function fixture(near = 140) {
  const w = 200, h = 100, d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    d.set(x < 74 ? subject : background, (y * w + x) * 4);
  }
  // 596 edge pixels: subject 246, background 200, neighbour 150.
  // Neither background bucket alone beats the subject. A few outliers in the
  // neighbour pull its mean out of reach even though 140 pixels match at tol 1.
  const edge = [];
  for (let x = 74; x < w; x++) edge.push(x * 4, ((h - 1) * w + x) * 4);
  for (let y = 1; y < h - 1; y++) edge.push((y * w + w - 1) * 4);
  edge.slice(200).forEach((i, n) => d.set(n < near ? matching : outlier, i));
  return { d, w, h, edge };
}

{
  const { d, w, h, edge } = fixture();
  const key = context.edgeColor(d, w, h, 1);
  assert.deepEqual([key.r, key.g, key.b, key.a], background,
    'matching neighbour pixels must count even when outliers move its mean outside tolerance');
  const before = d.slice();
  const cleared = context.clearEdgeColor(d, w, h, 1);
  assert.equal(cleared, 126 * 100 - 10, 'clear both background shades, leave the ten outliers');
  for (let i = 0; i < d.length; i += 4) {
    const red = before[i] === subject[0], stray = before[i] === outlier[0];
    assert.equal(d[i + 3], red || stray ? 255 : 0, 'only matching background becomes transparent');
  }
  assert.ok(edge.slice(200, 340).every((i) => d[i + 3] === 0));
}
{
  const { d, w, h } = fixture(30);
  const key = context.edgeColor(d, w, h, 12);
  assert.deepEqual([key.r, key.g, key.b, key.a], subject,
    'a neighbour mean inside tolerance must not credit its 120 out-of-reach pixels');
}
{
  const { d, w, h } = fixture();
  const key = context.edgeColor(d, w, h, 0);
  assert.deepEqual([key.r, key.g, key.b, key.a], subject, 'zero tolerance keeps separate buckets separate');
}
assert.equal(context.edgeColor(new Uint8ClampedArray(16), 2, 2, 24), null,
  'a transparent image has no background key');
assert.equal(context.clearEdgeColor(new Uint8ClampedArray(16), 2, 2, 24), 0);
console.log('Sketch background buckets: outlier-hidden matches, exact neighbour counts, zero tolerance and transparent image passed');
