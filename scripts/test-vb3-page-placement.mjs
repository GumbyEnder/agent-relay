import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const page = readFileSync('public/buzzy/video-book.html', 'utf8');
const board = readFileSync('public/buzzy/whiteboard.js', 'utf8');
const between = (src, first, last) => src.slice(src.indexOf(first), src.indexOf(last, src.indexOf(first)));

test('Video Book uses shared Places navigation', () => {
  assert.match(page, /<link rel="stylesheet" href="\/buzzy\/nav\.css"/);
  assert.equal([...page.matchAll(/<header\b/g)].length, 1);
  assert.match(page, /<nav id="bzNav" aria-label="Places">[\s\S]*?data-nav="talk"[\s\S]*?data-nav="library"/);
});

test('finished timeline replaces the planning estimate', () => {
  const fields = new Map();
  const summary = new Function('$', 'document', between(page, '    function money(', '    if (!/^vb_') +
    between(page, '    function showSummary(', '    function poll(') + '\nreturn showSummary;')(
    id => fields.get(id) || fields.set(id, {}).get(id), {});
  const draft = { minutes: 3.5, scenes: 6, scenesDone: 6, status: 'running' };
  summary(draft, { complete: false, duration: 100 });
  assert.equal(fields.get('sub').textContent, 'Video book · about 3.5 min · 6 of 6 scenes made');
  summary({ ...draft, status: 'done' }, null);
  assert.doesNotMatch(fields.get('sub').textContent, /3\.5/);
  summary({ ...draft, status: 'done' }, { complete: true, duration: 159.2 });
  assert.equal(fields.get('sub').textContent, 'Video book · 2:39 · 6 of 6 scenes made');
  assert.match(page, /timeline = t;\s*showSummary\(j.book, t\)/);
});

test('video and picture skill cards both clear Conversation, even while it is folded', () => {
  const chat = { id: 'chat', x: 222, y: 497, w: 360, h: 480 };
  const video = { id: 'v', flow: true, x: 457, y: 548, w: 210, h: 130 };
  const picture = { ...video, id: 'p', y: 570 };
  const manual = { ...video, id: 'm', flow: false };
  const state = { cards: [chat, video, picture, manual] };
  const placed = [];
  const fit = new Function('state', 'nodes', 'CHAT_ID', 'COL_GAP', 'place',
    between(board, '    function freeSpot(', '    function viewCentre(') + '\nreturn clearFlowCardsFromConversation;')(
    state, { chat: { offsetWidth: 0, offsetHeight: 0 } }, 'chat', 52, c => placed.push(c.id));
  assert.equal(fit(chat), true);
  assert.deepEqual(placed, ['v', 'p']);
  for (const skill of [video, picture]) assert.ok(skill.x >= chat.x + chat.w + 16);
  assert.ok(Math.abs(video.y - picture.y) >= video.h + 16);
  assert.equal(fit(chat), false);
  assert.deepEqual([manual.x, manual.y], [457, 548]);
  assert.match(board, /function keepChatInView[\s\S]*?clearFlowCardsFromConversation\(c\)/);
});
