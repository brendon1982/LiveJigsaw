import assert from 'node:assert/strict';
import { test } from 'node:test';
import { puzzleRewardsV18 } from '../../src/domain/puzzleRewards.ts';
import { GameSave } from '../../src/persistence/GameSave.ts';
import { decodeSave, emptySave, encodeSave } from '../../src/persistence/saveDocument.ts';

test('Wood is available on any clear; size materials credit only the exact target tier', () => {
  for (const [targetTier, expected] of [
    [null, ['wood']], [40, ['wood']], [72, ['wood']], [144, ['wood', 'bronze']],
    [300, ['wood', 'silver']], [420, ['wood', 'gold']],
  ]) {
    assert.deepEqual(puzzleRewardsV18({ targetTier, challengeMode: 'none', pieceRotation: false }), expected);
  }
});

test('standalone challenges earn their material even for an unmatched grid', () => {
  for (const [challengeMode, reward] of [
    ['sequential-window', 'copper'], ['sequential', 'glass'], ['seed', 'jade'], ['no-guide', 'obsidian'],
  ]) {
    assert.deepEqual(puzzleRewardsV18({ targetTier: null, challengeMode, pieceRotation: true }), ['wood', reward]);
  }
});

test('Titanium stacks only when a qualifying tier, challenge and rotation occur in the same clear', () => {
  for (const [targetTier, tierReward] of [[300, 'silver'], [420, 'gold']]) {
    for (const [challengeMode, challengeReward] of [['seed', 'jade'], ['no-guide', 'obsidian']]) {
      assert.deepEqual(puzzleRewardsV18({ targetTier, challengeMode, pieceRotation: true }),
        ['wood', tierReward, challengeReward, 'titanium']);
      assert.deepEqual(puzzleRewardsV18({ targetTier, challengeMode, pieceRotation: false }),
        ['wood', tierReward, challengeReward]);
    }
  }
  assert.deepEqual(puzzleRewardsV18({ targetTier: 144, challengeMode: 'seed', pieceRotation: true }), ['wood', 'bronze', 'jade']);
  assert.deepEqual(puzzleRewardsV18({ targetTier: 420, challengeMode: 'sequential-window', pieceRotation: true }), ['wood', 'gold', 'copper']);
});

function savedGame(initial = emptySave) {
  let json = encodeSave(initial);
  const writes = [];
  const storage = {
    load: () => decodeSave(JSON.parse(json), { requireSections: true }).data,
    save: (data) => { writes.push(data); json = encodeSave(data); },
  };
  return { reload: () => new GameSave(storage), writes };
}

const clear = (targetTier, challengeMode, pieceRotation) => ({
  setup: { targetTier, challengeMode, pieceRotation, seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal' },
  completedAt: '2025-01-01T12:00:00.000Z',
});

test('a clear updates history, progress and new pieces in a single write; pieces survive reload', () => {
  const completion = clear(420, 'seed', true);
  const progress = {
    setup: { ...clear(420, 'no-guide', false).setup, size: { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 28 } },
    placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [],
  };
  const { reload, writes } = savedGame({ ...emptySave, progress: { Windmill: progress, Lighthouse: progress } });
  const earned = ['wood', 'gold', 'jade', 'titanium'];
  assert.deepEqual(reload().completeAttempt('Windmill', completion), earned);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].progress, { Lighthouse: progress });
  assert.deepEqual(writes[0].history, { Windmill: [completion] });
  assert.deepEqual(writes[0].rewards, { Windmill: earned });

  const reloaded = reload();
  assert.deepEqual(reloaded.earnedRewards('Windmill'), earned);
  assert.deepEqual(reloaded.completeAttempt('Windmill', completion), []);
  assert.equal(reloaded.completionCount('Windmill'), 2);
  assert.deepEqual(reloaded.completeAttempt('Windmill', clear(144, 'sequential-window', false)), ['bronze', 'copper']);
  assert.deepEqual(reloaded.completeAttempt('Lighthouse', completion), earned);
});

test('saved pieces are never replayed and split clears cannot combine for Titanium', () => {
  const { reload } = savedGame({ ...emptySave, rewards: { Windmill: ['wood', 'bronze'] } });
  const save = reload();
  assert.deepEqual(save.completeAttempt('Windmill', clear(420, 'no-guide', false)), ['gold', 'obsidian']);
  assert.deepEqual(save.completeAttempt('Windmill', clear(144, 'seed', true)), ['jade']);
  assert.deepEqual(save.completeAttempt('Windmill', clear(300, 'sequential', false)), ['silver', 'glass']);
  assert.deepEqual(reload().earnedRewards('Windmill'), ['wood', 'bronze', 'gold', 'obsidian', 'jade', 'silver', 'glass']);
  assert.deepEqual(reload().completeAttempt('Windmill', clear(300, 'no-guide', true)), ['titanium']);
});

test('Amethyst and Cobalt stack with their size and challenge pieces at either large tier', () => {
  for (const [tier, sizeReward] of [[300, 'silver'], [420, 'gold']]) {
    for (const [mode, challengeReward, combo] of [
      ['sequential', 'glass', 'amethyst'], ['sequential-window', 'copper', 'cobalt'],
    ]) {
      const { reload } = savedGame();
      const attempt = clear(tier, mode, true);
      const expected = ['wood', sizeReward, challengeReward, combo];
      assert.deepEqual(reload().completeAttempt('Windmill', attempt), expected);
      const save = reload();
      assert.deepEqual(save.earnedRewards('Windmill'), expected);
      assert.deepEqual(save.completeAttempt('Windmill', attempt), []);
      assert.deepEqual(save.earnedRewards('Lighthouse'), []);
    }
  }
});

test('Amethyst and Cobalt require rotation, a large tier, and the matching mode in one clear', () => {
  for (const [mode, challengeReward, combo] of [
    ['sequential', 'glass', 'amethyst'], ['sequential-window', 'copper', 'cobalt'],
  ]) {
    const { reload } = savedGame();
    const save = reload();
    assert.deepEqual(save.completeAttempt('Windmill', clear(300, mode, false)), ['wood', 'silver', challengeReward]);
    assert.deepEqual(save.completeAttempt('Windmill', clear(144, mode, true)), ['bronze']);
    assert.deepEqual(save.completeAttempt('Windmill', clear(420, 'none', true)), ['gold']);
    assert.deepEqual(save.completeAttempt('Windmill', clear(null, mode, true)), []);
    assert.deepEqual(save.completeAttempt('Windmill', clear(420, mode, true)), [combo]);
  }
});