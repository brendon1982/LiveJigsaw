import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameSave } from '../../src/persistence/GameSave.ts';
import { decodeSave, emptySave, encodeSave, parseSaveJson } from '../../src/persistence/saveDocument.ts';
import { migrateSave, saveVersion } from '../../src/persistence/saveMigrations.ts';

const gameSounds = { enabled: true, volume: 1 };
const music = { autoplay: false, volume: 0.35 };
const frameRateLimit = 0;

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
    settings: { ...original.settings, allowLoosePiecesOnBoard: false, pickerPreviewSize: 'Full', piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false },
    progress: { Windmill: { ...progress, parkedGroups: [] } },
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
      settings: { theme: 'Slate', allowLoosePiecesOnBoard, pickerPreviewSize: 'Full', piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false },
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
    settings: { ...original.settings, pickerPreviewSize: 'Full', piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false },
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
      settings: { ...original.settings, pickerPreviewSize: currentSize, piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false },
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
    ...original, version: saveVersion, settings: { ...original.settings, piecePlacementEffect: 'Classic', gameSounds, music, frameRateLimit, settingsWizardCompleted: false },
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
    ...original, version: saveVersion, settings: { ...original.settings, music, frameRateLimit, settingsWizardCompleted: false },
  };
  assert.deepEqual(decodeSave(original, { requireSections: true }), { data: expected, migrated: { version, ...expected } });
  assert.equal(original.version, 14);
  assert.equal(Object.hasOwn(original.settings, 'music'), false);

  const version15 = { ...original, version: 15, settings: { ...original.settings, music: { autoplay: true, volume: 0.7 } } };
  const version16 = { ...version15, version: 16, settings: { ...version15.settings, frameRateLimit } };
  const migrated = { ...expected, settings: { ...version16.settings, settingsWizardCompleted: false } };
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