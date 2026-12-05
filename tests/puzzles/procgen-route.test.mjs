import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchRoute } from '../../src/puzzles/procgen/searchRoute.ts';

test('route search prefers a cheaper approach even when it has more moves', () => {
  const movesBySite = {
    start: [{ state: 'ramp', cost: 2 }, { state: 'flat', cost: 1 }],
    ramp: [{ state: 'goal', cost: 2 }],
    flat: [{ state: 'bend', cost: 1 }],
    bend: [{ state: 'goal', cost: 1 }],
  };
  const rules = { key: site => site, isGoal: site => site === 'goal', moves: (site, cost) => (movesBySite[site] ?? []).map(move => ({ state: move.state, totalCost: cost + move.cost })) };
  assert.deepEqual(searchRoute('start', rules), ['start', 'flat', 'bend', 'goal']);
  assert.equal(searchRoute('start', { ...rules, maxCost: 2 }), undefined);
});
