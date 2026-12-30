// BZ032: replay the real refused-archive recovery and mounted board history functions.
// Only rendering and timers are stubbed; no browser or account is needed in CI.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(process.env.BOARD_SOURCE || 'public/buzzy/whiteboard.js', 'utf8');
const shell = '    // ── Shell ─';
assert.ok(source.includes(shell));
const code = source.replace(shell, `
    rebuild = function () {};
    closeNodes = paintSelection = stopBuild = maybeDraftIdentity = function () {};
    nodes = {};
    eng.live = {
      state: state, flush: function () {}, write: function () { save(key, state); },
      apply: applyRemote, status: function () {}
    };
    return {
      state: state, snapshot: snapshot, undo: doUndo, redo: doRedo,
      recover: function () { return startFresh(eng); },
      apply: applyRemote,
      history: function () { return { undo: undo.length, redo: redo.length }; }
    };
` + shell);

const note = (id) => ({ id, kind: 'note', title: id, body: '', x: 0, y: 0 });
const drawing = {
  ...note('drawing'), kind: 'sketch',
  drawing: JSON.stringify(Array.from({ length: 4500 }, () => ({ t: 'pen', c: '#000', s: 2, p: [0, 0, 10, 10] }))),
};
assert.ok(drawing.drawing.length > 150000, 'fixture exceeds the actual drawing limit');
const kept = { v: 2, cards: [drawing, note('reference')], links: [{ id: 'old-line', from: 'drawing', to: 'reference', label: 'reference' }], sync: { rev: null, dirty: true, base: null } };

function mounted() {
  const disk = new Map([['bz.board.talk~left', JSON.stringify([kept])]]);
  const calls = [];
  const sandbox = {
    console, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame() {},
    localStorage: {
      getItem: (k) => disk.get(k) ?? null,
      setItem: (k, v) => disk.set(k, String(v)), removeItem: (k) => disk.delete(k),
    },
    fetch: async (url, init) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ url, method: init.method, body });
      return { status: init.method === 'PUT' ? 413 : 200, json: async () =>
        init.method === 'PUT' ? { ok: false, code: 'card_content_too_large', who: 'owner' } : { ok: true, board: null, who: 'owner' } };
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'whiteboard.js' });
  return { board: sandbox.BeeZillaWhiteboard.mount(null, { boardId: 'talk' }), disk, calls };
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const ids = (b) => plain(b.state.cards.map((c) => c.id).sort());
function recovered(b) {
  assert.equal(b.state.cards.find((c) => c.id === 'drawing')?.drawing, drawing.drawing, 'drawing is intact');
  const line = b.state.links.find((l) => l.label === 'reference');
  assert.ok(line && line.from === 'drawing' && line.to === 'reference', 'recovered line remains connected');
}

// Both stacks exist when recovery arrives. Undo/redo must affect only local edits.
{
  const { board: b, disk, calls } = mounted();
  b.snapshot(); b.state.cards.push(note('local'));
  b.snapshot(); b.state.cards[0].title = 'Edited locally';
  b.snapshot(); b.state.cards.push(note('redo-note'));
  b.undo();
  assert.deepEqual(plain(b.history()), { undo: 2, redo: 1 });
  assert.equal(await b.recover(), true);
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 1, 'archive save was actually refused');
  assert.deepEqual(plain(b.history()), { undo: 2, redo: 1 }, 'recovery preserves undo and redo');
  recovered(b);
  const restoredLineId = b.state.links[0].id;
  b.redo(); assert.ok(ids(b).includes('redo-note')); recovered(b);
  b.undo(); assert.ok(!ids(b).includes('redo-note')); recovered(b);
  b.undo(); assert.equal(b.state.cards.find((c) => c.id === 'local').title, 'local'); recovered(b);
  b.undo(); assert.deepEqual(ids(b), ['drawing', 'reference']); recovered(b);
  assert.equal(b.state.links[0].id, restoredLineId, 'history keeps the one recovered line ID');
  b.redo(); b.redo(); recovered(b);
  assert.equal(b.state.cards.find((c) => c.id === 'local').title, 'Edited locally');
  assert.equal(disk.has('bz.board.talk~left'), false, 'restored copy leaves the pending archive');
  assert.equal(JSON.parse(disk.get('bz.board.talk')).cards.find((c) => c.id === 'drawing').drawing, drawing.drawing);
  // Explicit replacement/reset still discards history.
  b.apply({ cards: [], links: [] });
  assert.deepEqual(plain(b.history()), { undo: 0, redo: 0 });
}

// An empty edited board can still have redo: recovery must not discard it.
{
  const { board: b } = mounted();
  b.snapshot(); b.state.cards.push(note('local')); b.undo();
  assert.equal(await b.recover(), true);
  assert.deepEqual(plain(b.history()), { undo: 0, redo: 1 });
  const position = plain(b.state.cards.find((c) => c.id === 'drawing'));
  b.redo(); assert.deepEqual(ids(b), ['drawing', 'local', 'reference']); recovered(b);
  assert.deepEqual(plain(b.state.cards.find((c) => c.id === 'drawing')), position, 'redo keeps recovered drawing in place');
  b.undo(); assert.deepEqual(ids(b), ['drawing', 'reference']); recovered(b);
}

// Graft may rename a recovered card whose ID is already used by a new local card.
// Rebase the completed graft once, rather than grafting each snapshot independently.
{
  const { board: b } = mounted();
  b.snapshot(); b.state.cards.push(note('drawing'));
  assert.equal(await b.recover(), true);
  const returned = b.state.cards.find((c) => c.kind === 'sketch');
  assert.ok(returned && returned.id !== 'drawing');
  const returnedId = returned.id;
  const lineId = b.state.links[0].id;
  b.undo();
  assert.equal(b.state.cards.find((c) => c.kind === 'sketch').id, returnedId);
  assert.equal(b.state.cards.some((c) => c.id === 'drawing'), false);
  assert.equal(b.state.links[0].from, returnedId);
  b.redo();
  assert.equal(b.state.cards.filter((c) => c.kind === 'sketch').length, 1);
  assert.equal(b.state.cards.find((c) => c.kind === 'sketch').drawing, drawing.drawing);
  assert.equal(b.state.links[0].id, lineId);
}
console.log('PASS BZ032: refused drawing recovery preserves Undo, Redo, drawing and links; reset clears history');
