import { challengeModes, type ChallengeMode } from '../domain/challengeModes.ts';
import { connectorStyles, type ConnectorStyleId } from '../domain/connectorStyles.ts';
import { PuzzlePlay } from '../domain/PuzzlePlay.ts';
import { puzzleRewardIds, type PuzzleRewardId } from '../domain/puzzleRewards.ts';
import { createPuzzle, defaultPieceShape, getPieceCount, pieceShapeIds, puzzleTierIds, type PuzzleSize } from '../domain/puzzleSizes.ts';
import { maximumPuzzlePieceCount } from '../domain/staticPuzzleSizes.ts';
import { puzzleAnimationSpeeds, type PuzzleAnimationSpeed } from '../puzzles/PuzzleSource.ts';
import {
  defaultAllowLoosePiecesOnBoard, defaultFrameRateLimit, defaultGameSounds, defaultMusic, defaultPickerPreviewSize,
  defaultPiecePlacementEffect, defaultShowEarnedBadgesOnPuzzleCard, defaultTrayFractions,
  frameRateLimits, hasProgress, pickerPreviewSizes, piecePlacementEffects, trayPositions,
  type PuzzleCompletion, type PuzzleOptions, type PuzzleProgress, type SaveData,
} from './GameSave.ts';
import { isRecord, migrateSave, saveVersion } from './saveMigrations.ts';

export const emptySave: SaveData = {
  settings: {
    settingsWizardCompleted: false,
    frameRateLimit: defaultFrameRateLimit,
    pickerPreviewSize: defaultPickerPreviewSize,
    showEarnedBadgesOnPuzzleCard: defaultShowEarnedBadgesOnPuzzleCard,
    trayFractions: defaultTrayFractions,
    allowLoosePiecesOnBoard: defaultAllowLoosePiecesOnBoard,
    piecePlacementEffect: defaultPiecePlacementEffect,
    gameSounds: defaultGameSounds,
    music: defaultMusic,
  },
  progress: {}, history: {}, rewards: {},
};

export function encodeSave(data: SaveData): string {
  return JSON.stringify({ version: saveVersion, ...data });
}

export function decodeSave(original: unknown, { requireSections = false } = {}) {
  if (requireSections && !hasSaveSections(original)) return;
  const document = migrateSave(original);
  if (!document) return;
  const data = readSave(document);
  if (requireSections && !keptSavedEntries(document, data)) return;
  return { data, migrated: document === original ? undefined : document };
}

function hasSaveSections(document: unknown): boolean {
  return isRecord(document) && document.version !== 0 && isRecord(document.settings)
    && isRecord(document.progress) && isRecord(document.history)
    && (document.recentOptions === undefined || isRecord(document.recentOptions));
}

function keptSavedEntries(document: Record<string, unknown>, data: SaveData): boolean {
  return isRecord(document.progress) && Object.keys(document.progress).length === Object.keys(data.progress).length
    && isRecord(document.history) && Object.entries(document.history).every(([key, entries]) =>
      Array.isArray(entries) && Object.hasOwn(data.history, key) && entries.length === data.history[key].length)
    && isRecord(document.rewards) && Object.entries(document.rewards).every(([key, ids]) =>
      Array.isArray(ids) && Object.hasOwn(data.rewards, key) && ids.length === data.rewards[key].length)
    && (document.recentOptions === undefined || data.recentOptions !== undefined);
}

export function parseSaveJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function readSave(data: Record<string, unknown>): SaveData {
  const settings = isRecord(data.settings) ? data.settings : {};
  const { allowLoosePiecesOnBoard, showEarnedBadgesOnPuzzleCard } = settings;
  const trayFractions = isRecord(settings.trayFractions) ? settings.trayFractions : {};
  const gameSounds = isRecord(settings.gameSounds) ? settings.gameSounds : {};
  const music = isRecord(settings.music) ? settings.music : {};
  return {
    settings: {
      settingsWizardCompleted: settings.settingsWizardCompleted === true,
      theme: typeof settings.theme === 'string' ? settings.theme : undefined,
      frameRateLimit: frameRateLimits.find((limit) => limit === settings.frameRateLimit) ?? defaultFrameRateLimit,
      filter: typeof settings.filter === 'string' ? settings.filter : undefined,
      pickerPreviewSize: pickerPreviewSizes.find((size) => size === settings.pickerPreviewSize) ?? defaultPickerPreviewSize,
      showEarnedBadgesOnPuzzleCard: typeof showEarnedBadgesOnPuzzleCard === 'boolean'
        ? showEarnedBadgesOnPuzzleCard : defaultShowEarnedBadgesOnPuzzleCard,
      trayPosition: trayPositions.find((position) => position === settings.trayPosition),
      allowLoosePiecesOnBoard: typeof allowLoosePiecesOnBoard === 'boolean'
        ? allowLoosePiecesOnBoard : defaultAllowLoosePiecesOnBoard,
      piecePlacementEffect: piecePlacementEffects.find((effect) => effect === settings.piecePlacementEffect)
        ?? defaultPiecePlacementEffect,
      gameSounds: {
        enabled: typeof gameSounds.enabled === 'boolean' ? gameSounds.enabled : defaultGameSounds.enabled,
        volume: readFraction(gameSounds.volume) ?? defaultGameSounds.volume,
      },
      music: {
        autoplay: typeof music.autoplay === 'boolean' ? music.autoplay : defaultMusic.autoplay,
        volume: readFraction(music.volume) ?? defaultMusic.volume,
      },
      trayFractions: {
        vertical: readFraction(trayFractions.vertical) ?? defaultTrayFractions.vertical,
        horizontal: readFraction(trayFractions.horizontal) ?? defaultTrayFractions.horizontal,
      },
    },
    recentOptions: readOptions(data.recentOptions),
    progress: readEntries(data.progress, readProgress),
    history: readEntries(data.history, (value) => Array.isArray(value)
      ? value.map(readCompletion).filter((entry): entry is PuzzleCompletion => entry !== undefined)
      : undefined),
    rewards: readEntries(data.rewards, readRewards),
  };
}

function readRewards(value: unknown): readonly PuzzleRewardId[] | undefined {
  if (!Array.isArray(value)) return;
  const rewards = new Set<PuzzleRewardId>();
  for (const id of value) {
    const reward = puzzleRewardIds.find((candidate) => candidate === id);
    if (reward) rewards.add(reward);
  }
  return [...rewards];
}

function readFraction(value: unknown): number | undefined {
  if (typeof value === 'number' && value >= 0 && value <= 1) return value;
}

function readEntries<T>(data: unknown, readEntry: (value: unknown) => T | undefined): Record<string, T> {
  const entries: [string, T][] = [];
  if (isRecord(data)) {
    for (const [key, value] of Object.entries(data)) {
      const entry = readEntry(value);
      if (entry !== undefined) entries.push([key, entry]);
    }
  }
  return Object.fromEntries(entries);
}

function isConnectorStyle(value: unknown): value is ConnectorStyleId {
  return typeof value === 'string' && Object.hasOwn(connectorStyles, value);
}

function isAnimationSpeed(value: unknown): value is PuzzleAnimationSpeed {
  return puzzleAnimationSpeeds.some((speed) => speed === value);
}

function isChallengeMode(value: unknown): value is ChallengeMode {
  return typeof value === 'string' && Object.hasOwn(challengeModes, value);
}

function readOptions(value: unknown): PuzzleOptions | undefined {
  if (!isRecord(value)) return;
  const { pieceCount, connectorStyle, animationSpeed, challengeMode, pieceRotation } = value;
  const pieceShape = pieceShapeIds.find((shape) => shape === value.pieceShape) ?? defaultPieceShape;
  if (isConnectorStyle(connectorStyle) && isAnimationSpeed(animationSpeed) && isChallengeMode(challengeMode)
    && typeof pieceRotation === 'boolean') {
    return {
      pieceCount: isPositiveInteger(pieceCount) ? pieceCount : undefined, pieceShape,
      connectorStyle, animationSpeed, challengeMode, pieceRotation,
    };
  }
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readSize(value: unknown): PuzzleSize | undefined {
  if (!isRecord(value)) return;
  const { width, height, columns, rows, snapTolerance } = value;
  if (!isPositiveInteger(width) || !isPositiveInteger(height)
    || !isPositiveInteger(columns) || !isPositiveInteger(rows) || getPieceCount({ columns, rows }) > maximumPuzzlePieceCount
    || width < columns || height < rows
    || typeof snapTolerance !== 'number' || !Number.isFinite(snapTolerance) || snapTolerance < 0) return;
  return { width, height, columns, rows, snapTolerance };
}

function readSetupMetadata(value: unknown): PuzzleCompletion['setup'] | undefined {
  if (!isRecord(value)) return;
  const targetTier = value.targetTier === null ? null : puzzleTierIds.find((tier) => tier === value.targetTier);
  const { seed, connectorStyle, animationSpeed, challengeMode, pieceRotation } = value;
  if (targetTier === undefined || typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff
    || !isConnectorStyle(connectorStyle) || !isAnimationSpeed(animationSpeed) || !isChallengeMode(challengeMode)
    || typeof pieceRotation !== 'boolean') return;
  return { targetTier, seed, connectorStyle, animationSpeed, challengeMode, pieceRotation };
}

function readProgress(value: unknown): PuzzleProgress | undefined {
  if (!isRecord(value) || !isRecord(value.setup)) return;
  const metadata = readSetupMetadata(value.setup);
  const size = readSize(value.setup.size);
  const { placedPieceIds, trayOrientations, parkedGroups } = value;
  if (!metadata || !size || !isRecord(trayOrientations) || !Array.isArray(placedPieceIds)
    || !Array.isArray(parkedGroups)
    || placedPieceIds.length >= getPieceCount(size)
    || !placedPieceIds.every((id): id is string => typeof id === 'string')) return;
  const setup = { ...metadata, size };
  const puzzle = createPuzzle(size, setup.connectorStyle, setup.seed, setup.challengeMode, setup.pieceRotation);
  const play = new PuzzlePlay(puzzle);
  if (!play.restore({ placedPieceIds, trayOrientations, parkedGroups })) return;
  const snapshot = play.snapshot();
  if (hasProgress(snapshot)) return { setup, ...snapshot };
}

function readCompletion(value: unknown): PuzzleCompletion | undefined {
  if (!isRecord(value)) return;
  const setup = readSetupMetadata(value.setup);
  const { completedAt } = value;
  if (setup && typeof completedAt === 'string' && Number.isFinite(Date.parse(completedAt))) {
    return { setup, completedAt };
  }
}