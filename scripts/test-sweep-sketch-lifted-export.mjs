import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the real renderer without allocating the 244 MiB buffers an 8000²
// board needs. The browser probe checks the resulting pixels; this guards memory.
const source = readFileSync(process.env.SKETCH_HTML || 'public/buzzy/sketch.html', 'utf8');
const start = source.indexOf('    function renderBoard(');
const end = source.indexOf('    function flatten()', start);
assert.ok(start >= 0 && end > start, 'found the export renderer');
const renderer = source.slice(start, end);

async function render({ w = 8000, h = 8000, scale = 1, bg = 'none', type = 'image/png', paper, lifted = true, pixels = true } = {}) {
  const canvases = [], calls = [];
  const raster = pixels ? { id: 'pixels', width: w, height: h } : null;
  const floating = lifted ? { x: -5, y: 10, w: 40, h: 30, buf: { id: 'lifted' } } : null;
  const doc = {
    w, h, bg,
    images: [{ id: 'picture', url: 'picture.png', x: 10, y: 20, w: 30, h: 40 }],
    strokes: [{ id: 'mark' }],
    order: [{ kind: 'stroke', id: 'mark' }, { kind: 'image', id: 'picture' }],
  };
  class Image {
    id = 'picture';
    set src(value) { this.url = value; this.onload(); }
  }
  const context = vm.createContext({
    doc, rasterCv: raster, floating, Image,
    paperNone: () => doc.bg === 'none', orderSync() {},
    drawMark: (g, mark) => calls.push(['mark', mark.id]),
    // Keep the old helper available so this test reproduces the old allocation.
    ensureRaster: () => raster,
    document: { createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = { id: 'canvas' + canvases.length, width: 300, height: 150 };
      const g = {
        setTransform: (...args) => calls.push(['transform', ...args]),
        fillRect: (...args) => calls.push(['paper', g.fillStyle, ...args]),
        drawImage: (image, ...args) => calls.push(['draw', image.id, ...args]),
        save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
      };
      canvas.getContext = () => g;
      canvas.toDataURL = (...args) => { calls.push(['encode', ...args]); return 'data:export'; };
      canvases.push(canvas);
      return canvas;
    } },
  });
  // boardJson/deleteFloating still need their composite; export must bypass it.
  vm.runInContext(source.slice(source.indexOf('    function rasterWithFloating()'), source.indexOf('    function clearRaster()')), context);
  vm.runInContext(renderer, context);
  assert.equal(await context.renderBoard(scale, type, paper), 'data:export');
  assert.equal(canvases.length, 1, 'export must allocate only its output canvas, never a full pixel-layer copy');
  assert.equal(canvases[0].width, Math.max(1, Math.round(w * scale)));
  assert.equal(canvases[0].height, Math.max(1, Math.round(h * scale)));
  assert.equal(context.rasterCv, raster, 'the live pixel layer stays in place');
  assert.equal(context.floating, floating, 'export leaves the selection lifted');
  assert.deepEqual(calls[0], ['transform', scale, 0, 0, scale, 0, 0]);
  const under = type === 'image/jpeg' ? '#ffffff' : paper === 'clear' ? null : bg === 'none' ? (paper === 'solid' ? '#ffffff' : null) : bg;
  assert.deepEqual(calls.slice(1), [
    ...(under ? [['paper', under, 0, 0, w, h]] : []),
    ...(pixels ? [['draw', 'pixels', 0, 0, w, h]] : []),
    ...(lifted ? [['draw', 'lifted', -5, 10, 40, 30]] : []),
    ['mark', 'mark'], ['draw', 'picture', 10, 20, 30, 40],
    ['encode', type, 0.92],
  ], 'paper, pixels, lifted area, marks and pictures retain their stacking order');
}

await render();
await render({ scale: 1280 / 8000, paper: 'solid' });
await render({ w: 321, h: 239, scale: 0.37, bg: '#123456' });
await render({ bg: '#123456', paper: 'clear' });
await render({ type: 'image/jpeg' });
await render({ lifted: false });
await render({ lifted: false, pixels: false });
await render({ pixels: false });
console.log('Sketch lifted export: 8 cases passed (one output canvas, layering, scaling, backgrounds, unchanged selection)');
