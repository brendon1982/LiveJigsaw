import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameSave } from '../../src/persistence/GameSave.ts';
import { decodeSave, emptySave, encodeSave, parseSaveJson } from '../../src/persistence/saveDocument.ts';
import { migrateSave, saveVersion } from '../../src/persistence/saveMigrations.ts';

const gameSounds = { enabled: true, volume: 1 };
const music = { autoplay: false, volume: 0.35 };
const frameRateLimit = 0;
const showEarnedBadgesOnPuzzleCard = true;

function tieredFixtures(original, targetTier, rewards) {
  const progress = { Windmill: { ...original.progress.Windmill, setup: { ...original.progress.Windmill.setup, targetTier } } };
  const [completion] = original.history.Lighthouse;
  const { size: _size, ...setup } = completion.setup;
  return { progress, history: { Lighthouse: [{ ...completion, setup: { ...setup, targetTier } }] }, rewards: { Lighthouse: rewards } };
}

test('version 8 keeps loose pieces disabled without changing a saved layout, progress or history', () => {
  const setup = {
    size: { width: 1792, height: 1008, columns: 28, rows: 14, snapTolerance: 16 },
    seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: true,
  };
  const progress = { setup, placedPieceIds: ['piece-0-0'], trayOrientations: { 'piece-0-1': 3 } };
  const original = {
    version: 8,
    settings: { theme: 'Slate', filter: 'sepia', trayPosition: 'Right', trayFractions: { vertical: 0.4, horizontal: 0.1 } },
    recentOptions: { pieceCount: 420, pieceShape: 'square', pieceRotation: true },
    progress: { Windmill: progress },
    history: { Lighthouse: [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }] },
  };

  assert.deepEqual(migrateSave(original), {
    ...original,
    version: saveVersion,
    settings: { ...original.settings, allowLoosePiecesOnBoard: false, pickerPreviewSize: 'Full', piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard },
    ...tieredFixtures({ ...original, progress: { Windmill: { ...progress, parkedGroups: [] } } }, 420, ['wood', 'gold']),
  });
});

test('version 9 keeps either loose-piece preference, parked groups and completion history', () => {
  const setup = {
    size: { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 16 },
    seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false,
  };
  const parkedGroups = [{
    memberIds: ['piece-0-1'], anchorPieceId: 'piece-0-1', position: { x: -80, y: 50 }, quarterTurns: 0,
  }];
  const original = {
    version: 9,
    progress: { Windmill: { setup, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups } },
    history: { Lighthouse: [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }] },
  };
  for (const [missedDropMode, allowLoosePiecesOnBoard] of [['return-to-tray', false], ['park-on-board', true]]) {
    assert.deepEqual(migrateSave({ ...original, settings: { theme: 'Slate', missedDropMode } }), {
      ...original, version: saveVersion,
      ...tieredFixtures(original, null, ['wood']),
      settings: { theme: 'Slate', allowLoosePiecesOnBoard, pickerPreviewSize: 'Full', piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard },
    });
  }
});

test('version 10 defaults the picker layout without changing settings, progress or history', () => {
  const setup = {
    size: { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 16 },
    seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false,
  };
  const original = {
    version: 10,
    settings: { theme: 'Slate', trayPosition: 'Right', allowLoosePiecesOnBoard: false },
    progress: { Windmill: { setup, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [] } },
    history: { Lighthouse: [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }] },
  };
  assert.deepEqual(migrateSave(original), {
    ...original, version: saveVersion,
    ...tieredFixtures(original, null, ['wood']),
    settings: { ...original.settings, pickerPreviewSize: 'Full', piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard },
  });
});

test('version 11 renames either picker layout without changing settings, progress or history', () => {
  const setup = {
    size: { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 16 },
    seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false,
  };
  for (const [previousSize, currentSize] of [['Medium', 'Compact'], ['Large', 'Full']]) {
    const original = {
      version: 11,
      settings: { theme: 'Slate', trayPosition: 'Right', pickerPreviewSize: previousSize },
      progress: { Windmill: { setup, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [] } },
      history: { Lighthouse: [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }] },
    };
    assert.deepEqual(migrateSave(original), {
      ...original, version: saveVersion,
      ...tieredFixtures(original, null, ['wood']),
      settings: { ...original.settings, pickerPreviewSize: currentSize, piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard },
    });
  }
});

test('version 12 defaults to Classic and preserves the rest of the save', () => {
  const setup = {
    size: { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 16 },
    seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false,
  };
  const original = {
    version: 12,
    settings: { theme: 'Slate', trayPosition: 'Right', pickerPreviewSize: 'Compact', allowLoosePiecesOnBoard: false },
    progress: { Windmill: { setup, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [] } },
    history: { Lighthouse: [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }] },
  };
  assert.deepEqual(migrateSave(original), {
    ...original, version: saveVersion, settings: { ...original.settings, piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard },
    ...tieredFixtures(original, null, ['wood']),
  });
});

test('version 14 adds music defaults without changing existing settings, progress or history', () => {
  const options = { connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false };
  const setup = { ...options, size: { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 16 }, seed: 42 };
  const original = {
    version: 14,
    settings: {
      theme: 'Slate', filter: 'sepia', trayPosition: 'Right', trayFractions: { vertical: 0.4, horizontal: 0.1 },
      pickerPreviewSize: 'Compact', allowLoosePiecesOnBoard: false, piecePlacementEffect: 'Spark Burst',
      gameSounds: { enabled: false, volume: 0.6 },
    },
    recentOptions: { ...options, pieceCount: 8, pieceShape: 'square' },
    progress: {
      Windmill: { setup, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [] },
    },
    history: { Lighthouse: [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }] },
  };

  const { version, ...expected } = {
    ...original, version: saveVersion, settings: { ...original.settings, music, frameRateLimit, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard },
    ...tieredFixtures(original, null, ['wood']),
  };
  assert.deepEqual(decodeSave(original, { requireSections: true }), { data: expected, migrated: { version, ...expected } });
  assert.equal(original.version, 14);
  assert.equal(Object.hasOwn(original.settings, 'music'), false);

  const version15 = { ...original, version: 15, settings: { ...original.settings, music: { autoplay: true, volume: 0.7 } } };
  const version16 = { ...version15, version: 16, settings: { ...version15.settings, frameRateLimit } };
  const migrated = { ...expected, settings: { ...version16.settings, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard } };
  for (const prior of [version15, version16]) {
    assert.deepEqual(decodeSave(prior, { requireSections: true }), { data: migrated, migrated: { version, ...migrated } });
  }
});

test('only an explicit completed flag suppresses the settings wizard', () => {
  assert.equal(emptySave.settings.settingsWizardCompleted, false);
  for (const value of [undefined, false, 'true', 1, true]) {
    const settings = { ...emptySave.settings, settingsWizardCompleted: value };
    const { data } = decodeSave(parseSaveJson(encodeSave({ ...emptySave, settings })));
    assert.equal(data.settings.settingsWizardCompleted, value === true);
  }
});

const version17Options = { connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false };

function version17Clear(columns, overrides = {}) {
  return {
    completedAt: '2025-01-01T12:00:00.000Z',
    setup: { ...version17Options, seed: 42, size: { width: columns * 20, height: 20, columns, rows: 1, snapTolerance: 8 }, ...overrides },
  };
}

test('version 17 uses frozen inclusive bands, prioritizing the highest tier at overlap', () => {
  const cases = [
    [8, null], [31, null], [32, 40], [48, 40], [49, null], [57, null], [58, 72], [86, 72], [87, null],
    [115, null], [116, 144], [172, 144], [173, null], [239, null], [240, 300],
    [335, 300], [336, 420], [350, 420], [360, 420], [361, 420], [504, 420],
  ];
  const tierRewards = { 144: 'bronze', 300: 'silver', 420: 'gold' };
  const history = Object.fromEntries(cases.map(([count]) => [count, [version17Clear(count)]]));
  const { data, migrated } = decodeSave({ version: 17, settings: {}, progress: {}, history }, { requireSections: true });
  assert.equal(migrated.version, saveVersion);
  for (const [count, targetTier] of cases) {
    assert.deepEqual(data.history[count], [{ completedAt: history[count][0].completedAt, setup: { ...version17Options, seed: 42, targetTier } }], `${count} pieces`);
    const tierReward = tierRewards[targetTier];
    assert.deepEqual(data.rewards[count], tierReward ? ['wood', tierReward] : ['wood'], `${count} pieces`);
  }
});

test('v17 write-back preserves the exact progress snapshot and unions distinct rewards per artwork', () => {
  const progress = {
    setup: version17Clear(350, { pieceRotation: true }).setup,
    placedPieceIds: ['piece-0-0'], trayOrientations: Object.fromEntries(Array.from({ length: 349 }, (_, i) => i + 1)
      .filter((column) => column !== 2).map((column) => [`piece-0-${column}`, (column + 2) % 4])), parkedGroups: [{
      memberIds: ['piece-0-2'], anchorPieceId: 'piece-0-2', position: { x: -30, y: 12 }, quarterTurns: 1,
    }],
  };
  const original = {
    version: 17,
    settings: { ...emptySave.settings, theme: 'Slate', filter: 'sepia', trayPosition: 'Right', settingsWizardCompleted: true },
    recentOptions: { ...version17Options, pieceCount: 300, pieceShape: 'square' },
    progress: { Windmill: progress },
    history: {
      Windmill: [version17Clear(335, { challengeMode: 'seed' }), version17Clear(350, { pieceRotation: true }), version17Clear(335, { challengeMode: 'seed' })],
      ['__proto__']: [version17Clear(8, { challengeMode: 'no-guide', pieceRotation: true })],
    },
  };
  const { data, migrated } = decodeSave(original, { requireSections: true });
  assert.deepEqual(migrated.settings, original.settings);
  assert.deepEqual(migrated.recentOptions, original.recentOptions);
  assert.deepEqual(data.progress.Windmill, { ...progress, setup: { ...progress.setup, targetTier: 420 } });
  assert.deepEqual(migrated.progress, data.progress);
  assert.deepEqual(data.rewards, { Windmill: ['wood', 'silver', 'jade', 'gold'], ['__proto__']: ['wood', 'obsidian'] });

  let json = JSON.stringify(migrated);
  const storage = {
    load: () => decodeSave(parseSaveJson(json), { requireSections: true }).data,
    save: (data) => { json = encodeSave(data); },
  };
  const save = new GameSave(storage);
  save.updateSettings({ theme: 'Rose' });
  const reloaded = new GameSave(storage);
  assert.equal(reloaded.completionCount('Windmill'), 3);
  assert.deepEqual(reloaded.earnedRewards('Windmill'), data.rewards.Windmill);
  assert.deepEqual(reloaded.earnedRewards('__proto__'), ['wood', 'obsidian']);
  assert.deepEqual(reloaded.earnedRewards('toString'), []);
  assert.deepEqual(reloaded.getProgress('Windmill'), data.progress.Windmill);
});

test('malformed v17 completions do not earn rewards, even if their other fields qualify', () => {
  const valid = version17Clear(350, { challengeMode: 'seed', pieceRotation: true });
  const malformed = [
    ...[undefined, { ...valid.setup.size, columns: 0 }, { ...valid.setup.size, width: 349 },
      { ...valid.setup.size, rows: 2 }, { ...valid.setup.size, snapTolerance: -1 }]
      .map((size) => ({ ...valid, setup: { ...valid.setup, size, targetTier: 420 } })),
    ...[{ seed: -1 }, { seed: 0x100000000 }, { connectorStyle: 'toString' }, { animationSpeed: 'Slowest' },
      { challengeMode: 'constructor' }, { pieceRotation: 'true' }]
      .map((overrides) => ({ ...valid, setup: { ...valid.setup, ...overrides } })),
    { ...valid, completedAt: 'yesterday' },
  ];
  const original = { version: 17, settings: {}, progress: {}, history: { Broken: malformed, Valid: [valid] } };
  const { data, migrated } = decodeSave(original);
  assert.deepEqual(data.history.Broken, []);
  assert.deepEqual(data.rewards, { Valid: ['wood', 'gold', 'jade', 'titanium'] });
  assert.equal(decodeSave(original, { requireSections: true }), undefined);
  assert.deepEqual(decodeSave(JSON.parse(JSON.stringify(migrated))).data.rewards, data.rewards);
});

test('the current save validates tier and reward IDs without recomputing rewards from history', () => {
  const setup = { ...version17Options, seed: 42, targetTier: 420 };
  const clear = { setup, completedAt: '2025-01-01T12:00:00.000Z' };
  const original = { version: saveVersion, ...emptySave, history: { Windmill: [clear] }, rewards: { Lighthouse: ['bronze'] } };
  const { data, migrated } = decodeSave(original, { requireSections: true });
  assert.equal(migrated, undefined);
  assert.deepEqual(data.rewards, { Lighthouse: ['bronze'] });
  assert.deepEqual(data.history.Windmill, [clear]);
  for (const targetTier of [undefined, '420', 419]) {
    const malformed = { ...original, history: { Windmill: [{ ...clear, setup: { ...setup, targetTier } }] } };
    assert.equal(decodeSave(malformed, { requireSections: true }), undefined);
  }
  const malformed = { ...original, rewards: { Lighthouse: ['bronze', 'bronze', 'invalid'] } };
  assert.equal(decodeSave(malformed, { requireSections: true }), undefined);
  assert.deepEqual(decodeSave(malformed).data.rewards, { Lighthouse: ['bronze'] });
});

test('v18 enables picker badges without changing progress, history, or earned rewards', () => {
  const clear = version17Clear(32);
  const { size, ...setup } = clear.setup;
  const settings = { theme: 'Slate' };
  const original = {
    version: 18, settings,
    progress: { Windmill: { setup: { ...setup, size, targetTier: 40 }, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [] } },
    history: { Lighthouse: [{ ...clear, setup: { ...setup, targetTier: 40 } }] },
    rewards: { Lighthouse: ['wood'] },
  };
  const { migrated } = decodeSave(original, { requireSections: true });
  assert.deepEqual(migrated, { ...original, version: saveVersion, settings: { ...settings, showEarnedBadgesOnPuzzleCard: true } });
});

test('v19 moves Nature Trails progress, completions, and rewards to the renamed puzzle', () => {
  const clear = version17Clear(32);
  const { size, ...metadata } = clear.setup;
  const setup = { ...metadata, targetTier: 40 };
  const progress = { setup: { ...setup, size }, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [] };
  const completion = { ...clear, setup };
  const original = {
    ...emptySave,
    version: 19,
    progress: { WaterfallRidge: progress, Windmill: progress },
    history: { WaterfallRidge: [completion], Windmill: [completion] },
    rewards: { WaterfallRidge: ['wood'], Windmill: ['wood'] },
  };
  const { data, migrated } = decodeSave(original, { requireSections: true });
  const expected = {
    ...emptySave,
    progress: { NatureTrails: progress, Windmill: progress },
    history: { NatureTrails: [completion], Windmill: [completion] },
    rewards: { NatureTrails: ['wood'], Windmill: ['wood'] },
  };
  assert.deepEqual(data.progress, expected.progress);
  assert.deepEqual(data.history, expected.history);
  assert.deepEqual(data.rewards, expected.rewards);
  assert.deepEqual(migrated, { ...expected, version: saveVersion });
});

test('picker badges default to visible and an explicit No survives serialization', () => {
  assert.equal(emptySave.settings.showEarnedBadgesOnPuzzleCard, true);
  for (const value of [undefined, 'false', true, false]) {
    const settings = { ...emptySave.settings, showEarnedBadgesOnPuzzleCard: value };
    const { data } = decodeSave(parseSaveJson(encodeSave({ ...emptySave, settings })));
    assert.equal(data.settings.showEarnedBadgesOnPuzzleCard, value !== false);
  }
});

test('a selected tier survives resume and completion even when the same legacy grid infers a different tier', () => {
  const legacy = version17Clear(350);
  const { size, ...metadata } = legacy.setup;
  const progress = {
    setup: { ...metadata, size, targetTier: 300 },
    placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [],
  };
  assert.equal(migrateSave({ version: 17, history: { Windmill: [legacy] } }).history.Windmill[0].setup.targetTier, 420);
  let json = encodeSave({ ...emptySave, progress: { Windmill: progress } });
  const storage = {
    load: () => decodeSave(parseSaveJson(json), { requireSections: true }).data,
    save: (data) => { json = encodeSave(data); },
  };
  const save = new GameSave(storage);
  const resumed = save.getProgress('Windmill');
  assert.deepEqual(resumed, progress);
  const { size: _size, ...setup } = resumed.setup;
  assert.deepEqual(save.completeAttempt('Windmill', { setup, completedAt: legacy.completedAt }), ['wood', 'silver']);
  const reloaded = storage.load();
  assert.deepEqual(reloaded.progress, {});
  assert.deepEqual(reloaded.history.Windmill, [{ setup: { ...metadata, targetTier: 300 }, completedAt: legacy.completedAt }]);
  assert.deepEqual(reloaded.rewards, { Windmill: ['wood', 'silver'] });
});

test('missing or invalid current music preferences default independently of other saved settings', () => {
  assert.deepEqual(emptySave.settings.music, music);
  const gameSounds = { enabled: false, volume: 0.7 };
  for (const [storedMusic, expected] of [
    [undefined, music],
    [null, music],
    [[], music],
    [{}, music],
    [{ autoplay: 'false', volume: 0.6 }, { ...music, volume: 0.6 }],
    ...[-0.01, 1.01, '0.5', NaN, Infinity].map((volume) => [{ autoplay: true, volume }, { ...music, autoplay: true }]),
  ]) {
    const { data, migrated } = decodeSave({ version: saveVersion, settings: { music: storedMusic, gameSounds }, progress: {}, history: {} });
    assert.equal(migrated, undefined);
    assert.deepEqual(data.settings.music, expected);
    assert.deepEqual(data.settings.gameSounds, gameSounds);
  }
});

test('the frame rate defaults to uncapped and only accepts supported caps', () => {
  assert.equal(emptySave.settings.frameRateLimit, 0);
  for (const [value, expected] of [[0, 0], [20, 20], [30, 30], [60, 60], [undefined, 0], ['30', 0], [120, 0], [-1, 0]]) {
    const { data } = decodeSave({ version: saveVersion, settings: { theme: 'Slate', frameRateLimit: value } });
    assert.equal(data.settings.frameRateLimit, expected);
    assert.equal(data.settings.theme, 'Slate');
  }
});

test('music and game sound settings round trip independently through GameSave', () => {
  let json = encodeSave(emptySave);
  const storage = {
    load: () => decodeSave(parseSaveJson(json)).data,
    save: (data) => { json = encodeSave(data); },
  };
  const save = new GameSave(storage);

  save.updateSettings({ music: { ...save.settings.music, autoplay: true, volume: 0 } });
  let reloaded = new GameSave(storage);
  assert.deepEqual(reloaded.settings.music, { autoplay: true, volume: 0 });
  assert.deepEqual(reloaded.settings.gameSounds, gameSounds);

  reloaded.updateSettings({ gameSounds: { enabled: false, volume: 0.8 } });
  reloaded = new GameSave(storage);
  assert.deepEqual(reloaded.settings.music, { autoplay: true, volume: 0 });
  reloaded.updateSettings({ music: { ...reloaded.settings.music, autoplay: false, volume: 1 } });

  reloaded = new GameSave(storage);
  assert.deepEqual(reloaded.settings.music, { autoplay: false, volume: 1 });
  assert.deepEqual(reloaded.settings.gameSounds, { enabled: false, volume: 0.8 });
});
