import { puzzleRewardsV18, type PuzzleRewardId } from '../domain/puzzleRewards.ts';
import type { PuzzleTier } from '../domain/puzzleSizes.ts';

type DocumentFields = Record<string, unknown>;
type Migration = (document: DocumentFields) => DocumentFields;

const version7PieceCounts = new Map([[32, 40], [64, 72], [128, 144], [288, 300]]);

const migrations: readonly Migration[] = [
  // Version 0 represents the original standalone browser settings.
  ({ theme, filter }) => ({ settings: { theme, filter }, progress: {}, history: {} }),
  (document) => ({
    ...document,
    settings: {
      ...(isRecord(document.settings) ? document.settings : {}),
      trayFractions: { vertical: 0, horizontal: 0 },
    },
  }),
  (document) => ({
    ...document,
    ...(isRecord(document.recentOptions) && { recentOptions: withStandardMode(document.recentOptions) }),
    progress: mapSaveEntries(document.progress, withStandardSetup),
    history: mapSaveEntries(document.history, (value) => Array.isArray(value) ? value.map(withStandardSetup) : value),
  }),
  (document) => ({
    ...document,
    ...(isRecord(document.recentOptions) && { recentOptions: renameStandardMode(document.recentOptions) }),
    progress: mapSaveEntries(document.progress, renameStandardSetup),
    history: mapSaveEntries(document.history, (value) => Array.isArray(value) ? value.map(renameStandardSetup) : value),
  }),
  (document) => ({
    ...document,
    ...(isRecord(document.recentOptions) && { recentOptions: replaceSizeLabel(document.recentOptions) }),
    progress: mapSaveEntries(document.progress, removeSetupSizeLabel),
    history: mapSaveEntries(document.history, (value) => Array.isArray(value) ? value.map(removeSetupSizeLabel) : value),
  }),
  (document) => ({
    ...document,
    recentOptions: withRotationOff(document.recentOptions),
    progress: mapSaveEntries(document.progress, (value) => isRecord(value)
      ? { ...withRotationSetup(value), trayOrientations: {} } : value),
    history: mapSaveEntries(document.history, (value) => Array.isArray(value)
      ? value.map((entry) => isRecord(entry) ? withRotationSetup(entry) : entry) : value),
  }),
  (document) => {
    if (!isRecord(document.recentOptions)) return document;
    const { pieceCount, ...options } = document.recentOptions;
    return { ...document, recentOptions: { ...options, pieceCount: pieceCount === 392 ? 420 : pieceCount, pieceShape: 'square' } };
  },
  (document) => {
    const { recentOptions } = document;
    if (!isRecord(recentOptions) || typeof recentOptions.pieceCount !== 'number') return document;
    const pieceCount = version7PieceCounts.get(recentOptions.pieceCount);
    return pieceCount === undefined ? document : { ...document, recentOptions: { ...recentOptions, pieceCount } };
  },
  (document) => ({
    ...document,
    settings: {
      ...(isRecord(document.settings) ? document.settings : {}),
      missedDropMode: 'return-to-tray',
    },
    progress: mapSaveEntries(document.progress, (value) => isRecord(value) ? { ...value, parkedGroups: [] } : value),
  }),
  (document) => {
    if (!isRecord(document.settings)) return document;
    const { missedDropMode, ...settings } = document.settings;
    if (missedDropMode === 'return-to-tray' || missedDropMode === 'park-on-board') {
      settings.allowLoosePiecesOnBoard = missedDropMode === 'park-on-board';
    }
    return { ...document, settings };
  },
  (document) => ({
    ...document,
    settings: {
      ...(isRecord(document.settings) ? document.settings : {}),
      pickerPreviewSize: 'Large',
    },
  }),
  (document) => {
    if (!isRecord(document.settings)) return document;
    const { pickerPreviewSize } = document.settings;
    if (pickerPreviewSize !== 'Medium' && pickerPreviewSize !== 'Large') return document;
    return {
      ...document,
      settings: { ...document.settings, pickerPreviewSize: pickerPreviewSize === 'Medium' ? 'Compact' : 'Full' },
    };
  },
  (document) => ({
    ...document,
    settings: { ...(isRecord(document.settings) ? document.settings : {}), piecePlacementEffect: 'Classic' },
  }),
  (document) => ({
    ...document,
    settings: { ...(isRecord(document.settings) ? document.settings : {}), gameSounds: { enabled: true, volume: 1 } },
  }),
  (document) => ({
    ...document,
    settings: { ...(isRecord(document.settings) ? document.settings : {}), music: { autoplay: false, volume: 0.35 } },
  }),
  (document) => ({
    ...document,
    settings: { ...(isRecord(document.settings) ? document.settings : {}), frameRateLimit: 0 },
  }),
  (document) => ({
    ...document,
    settings: { ...(isRecord(document.settings) ? document.settings : {}), settingsWizardCompleted: false },
  }),
  backfillVersion18Rewards,
  (document) => ({
    ...document,
    settings: { ...(isRecord(document.settings) ? document.settings : {}), showEarnedBadgesOnPuzzleCard: true },
  }),
  (document) => {
    const renamed = { ...document };
    for (const section of ['progress', 'history', 'rewards']) {
      const entries = document[section];
      if (!isRecord(entries) || !Object.hasOwn(entries, 'WaterfallRidge')) continue;
      const { WaterfallRidge: legacyEntry, ...remaining } = entries;
      if (!Object.hasOwn(remaining, 'NatureTrails')) remaining.NatureTrails = legacyEntry;
      renamed[section] = remaining;
    }
    return renamed;
  },
];

function withRotationOff(value: unknown): unknown {
  return isRecord(value) ? { ...value, pieceRotation: false } : value;
}

function withRotationSetup(entry: DocumentFields): DocumentFields {
  return { ...entry, setup: withRotationOff(entry.setup) };
}

function withStandardMode(value: unknown): unknown {
  return isRecord(value) ? { ...value, challengeMode: 'standard' } : value;
}

function withStandardSetup(value: unknown): unknown {
  return isRecord(value) ? { ...value, setup: withStandardMode(value.setup) } : value;
}

function renameStandardMode(value: unknown): unknown {
  return isRecord(value) && value.challengeMode === 'standard' ? { ...value, challengeMode: 'none' } : value;
}

function renameStandardSetup(value: unknown): unknown {
  return isRecord(value) ? { ...value, setup: renameStandardMode(value.setup) } : value;
}

const version4PieceCounts = new Map([['Classic', 8], ['Large', 32], ['Dense', 64], ['Expert', 128]]);

function replaceSizeLabel({ sizeLabel, ...options }: DocumentFields): DocumentFields {
  const pieceCount = typeof sizeLabel === 'string' ? version4PieceCounts.get(sizeLabel) : undefined;
  return pieceCount === undefined ? options : { ...options, pieceCount };
}

function removeSetupSizeLabel(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.setup) || !isRecord(value.setup.size)) return value;
  const { label: _label, ...size } = value.setup.size;
  return { ...value, setup: { ...value.setup, size } };
}

function mapSaveEntries(value: unknown, transform: (entry: unknown) => unknown): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, transform(entry)]));
}

const version17TierBands = [
  [420, 336, 504], [300, 240, 360], [144, 116, 172], [72, 58, 86], [40, 32, 48],
] as const;
const version17ConnectorStyles: readonly unknown[] = ['classic', 'rounded', 'angular', 'none'];
const version17AnimationSpeeds: readonly unknown[] = ['Slow', 'Normal', 'Fast'];
const version17ChallengeModes = ['none', 'sequential', 'sequential-window', 'no-guide', 'seed'] as const;

function backfillVersion18Rewards(document: DocumentFields): DocumentFields {
  const rewards = new Map<string, PuzzleRewardId[]>();
  const history = isRecord(document.history) ? Object.fromEntries(Object.entries(document.history).map(([key, entries]) => {
    if (!Array.isArray(entries)) return [key, entries];
    const earned = new Set<PuzzleRewardId>();
    const completions = entries.map((entry: unknown) => migrateVersion17Completion(entry, earned));
    if (earned.size) rewards.set(key, [...earned]);
    return [key, completions];
  })) : document.history;
  const progress = mapSaveEntries(document.progress, (entry) => {
    if (!isRecord(entry) || !isRecord(entry.setup)) return entry;
    const targetTier = version17Tier(entry.setup.size);
    return { ...entry, setup: { ...entry.setup, targetTier } };
  });
  return { ...document, progress, history, rewards: Object.fromEntries(rewards) };
}

function migrateVersion17Completion(entry: unknown, earned: Set<PuzzleRewardId>): unknown {
  if (!isRecord(entry) || !isRecord(entry.setup)) return null;
  const { size, ...setup } = entry.setup;
  const targetTier = version17Tier(size);
  const { seed, connectorStyle, animationSpeed, pieceRotation } = setup;
  const challengeMode = version17ChallengeModes.find((mode) => mode === setup.challengeMode);
  const { completedAt } = entry;
  if (targetTier === undefined || typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff
    || !version17ConnectorStyles.includes(connectorStyle) || !version17AnimationSpeeds.includes(animationSpeed)
    || !challengeMode || typeof pieceRotation !== 'boolean'
    || typeof completedAt !== 'string' || !Number.isFinite(Date.parse(completedAt))) {
    // Keep a rejected slot so the strict desktop decoder detects the lost entry.
    return null;
  }
  for (const reward of puzzleRewardsV18({ targetTier, challengeMode, pieceRotation })) earned.add(reward);
  return { ...entry, setup: { ...setup, targetTier } };
}

function version17Tier(size: unknown): PuzzleTier | null | undefined {
  if (!isRecord(size)) return;
  const { width, height, columns, rows, snapTolerance } = size;
  if (!isPositiveInteger(width) || !isPositiveInteger(height) || !isPositiveInteger(columns) || !isPositiveInteger(rows)
    || width < columns || height < rows || typeof snapTolerance !== 'number'
    || !Number.isFinite(snapTolerance) || snapTolerance < 0) return;
  const count = columns * rows;
  if (count > 504) return;
  return version17TierBands.find(([, minimum, maximum]) => count >= minimum && count <= maximum)?.[0] ?? null;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export const saveVersion = migrations.length;

export function isRecord(value: unknown): value is DocumentFields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function migrateSave(value: unknown): DocumentFields | undefined {
  if (!isRecord(value)) return;
  const { version } = value;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0 || version > saveVersion) return;

  let document = value;
  for (let from = version; from < saveVersion; from += 1) {
    document = { ...migrations[from](document), version: from + 1 };
  }
  return document;
}
