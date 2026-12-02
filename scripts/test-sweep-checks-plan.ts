import assert from 'node:assert/strict';
import { planDates } from '../src/lib/buzzy/planDates';
for (const [fixed, clash] of [['2026-12-04', true], ['2026-12-07', false]] as const) {
  const result = planDates({ start: '2026-12-04', steps: [{ id: 'a', title: 'First', days: 1 }, { id: 'b', title: 'Second', days: 1, dependsOn: ['a'], fixed }] }, '2026-12-04');
  assert.ok(result.ok);
  assert.equal(result.steps[1].start, fixed);
  assert.equal(result.notes.some(n => /clash/.test(n)), clash);
}
