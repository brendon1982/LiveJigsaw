import type { ChallengeMode } from '../domain/challengeModes';
import type { ConnectorStyleId } from '../domain/connectorStyles';
import type { PuzzlePlaySnapshot } from '../domain/PuzzlePlay';
import { puzzleRewardsForClear, type PuzzleRewardId } from '../domain/puzzleRewards.ts';
import type { PieceShape, PuzzleSize, PuzzleTier } from '../domain/puzzleSizes';
import type { PuzzleAnimationSpeed } from '../puzzles/PuzzleSource';

export const trayPositions = ['Left', 'Right', 'Bottom', 'Top', 'Auto'] as const;
export type TrayPosition = typeof trayPositions[number];

export const pickerPreviewSizes = ['Compact', 'Full'] as const;
export type PickerPreviewSize = typeof pickerPreviewSizes[number];
export const defaultPickerPreviewSize: PickerPreviewSize = 'Full';
export const defaultShowEarnedBadgesOnPuzzleCard = true;

export const frameRateLimits = [20, 30, 60, 0] as const;
export type FrameRateLimit = typeof frameRateLimits[number];
export const defaultFrameRateLimit: FrameRateLimit = 0;

export const defaultAllowLoosePiecesOnBoard = true;

export const piecePlacementEffects = ['Classic', 'Spark Burst', 'Neon Ripple', 'Stars'] as const;
export type PiecePlacementEffect = typeof piecePlacementEffects[number];
export const defaultPiecePlacementEffect: PiecePlacementEffect = 'Classic';

export type GameSoundSettings = Readonly<{ enabled: boolean; volume: number }>;
export const defaultGameSounds: GameSoundSettings = { enabled: true, volume: 1 };

export type MusicSettings = Readonly<{ autoplay: boolean; volume: number }>;
export const defaultMusic: MusicSettings = { autoplay: false, volume: 0.35 };

export type TrayFractions = Readonly<{ vertical: number; horizontal: number }>;
export const defaultTrayFractions: TrayFractions = { vertical: 0, horizontal: 0 };

export type SavedSettings = Readonly<{
  settingsWizardCompleted: boolean;
  theme?: string;
  frameRateLimit: FrameRateLimit;
  filter?: string;
  pickerPreviewSize: PickerPreviewSize;
  showEarnedBadgesOnPuzzleCard: boolean;
  trayPosition?: TrayPosition;
  trayFractions: TrayFractions;
  allowLoosePiecesOnBoard: boolean;
  piecePlacementEffect: PiecePlacementEffect;
  gameSounds: GameSoundSettings;
  music: MusicSettings;
}>;

export type PuzzleOptions = Readonly<{
  pieceCount?: number;
  pieceShape: PieceShape;
  connectorStyle: ConnectorStyleId;
  animationSpeed: PuzzleAnimationSpeed;
  challengeMode: ChallengeMode;
  pieceRotation: boolean;
}>;

export type PuzzleSetup = Omit<PuzzleOptions, 'pieceCount' | 'pieceShape'> & Readonly<{
  size: PuzzleSize;
  seed: number;
  targetTier: PuzzleTier | null;
}>;
export type PuzzleProgress = Readonly<{ setup: PuzzleSetup }> & PuzzlePlaySnapshot;
export type PuzzleCompletion = Readonly<{ setup: Omit<PuzzleSetup, 'size'>; completedAt: string }>;

export type SaveData = Readonly<{
  settings: SavedSettings;
  recentOptions?: PuzzleOptions;
  progress: Readonly<Record<string, PuzzleProgress>>;
  history: Readonly<Record<string, readonly PuzzleCompletion[]>>;
  rewards: Readonly<Record<string, readonly PuzzleRewardId[]>>;
}>;

export interface SaveStorage {
  load(): SaveData;
  save(data: SaveData): void;
}

export function hasProgress({ placedPieceIds, parkedGroups, trayOrientations }: PuzzlePlaySnapshot): boolean {
  return placedPieceIds.length > 0 || parkedGroups.length > 0 || Object.keys(trayOrientations).length > 0;
}

export class GameSave {
  private readonly storage: SaveStorage;
  private data: SaveData;

  constructor(storage: SaveStorage) {
    this.storage = storage;
    this.data = storage.load();
  }

  get settings(): SavedSettings {
    return this.data.settings;
  }

  updateSettings(changes: Partial<SavedSettings>) {
    this.update({ ...this.data, settings: { ...this.data.settings, ...changes } });
  }

  get recentOptions(): PuzzleOptions | undefined {
    return this.data.recentOptions;
  }

  getProgress(sourceKey: string): PuzzleProgress | undefined {
    return Object.hasOwn(this.data.progress, sourceKey) ? this.data.progress[sourceKey] : undefined;
  }

  completionCount(sourceKey: string): number {
    return Object.hasOwn(this.data.history, sourceKey) ? this.data.history[sourceKey].length : 0;
  }

  earnedRewards(sourceKey: string): readonly PuzzleRewardId[] {
    return Object.hasOwn(this.data.rewards, sourceKey) ? this.data.rewards[sourceKey] : [];
  }

  startAttempt(sourceKey: string, recentOptions: PuzzleOptions) {
    this.update({ ...this.data, recentOptions, progress: this.withoutProgress(sourceKey) });
  }

  saveProgress(sourceKey: string, progress: PuzzleProgress) {
    const attempts = hasProgress(progress)
      ? { ...this.data.progress, [sourceKey]: progress }
      : this.withoutProgress(sourceKey);
    this.update({ ...this.data, progress: attempts });
  }

  completeAttempt(sourceKey: string, completion: PuzzleCompletion): readonly PuzzleRewardId[] {
    const prior = Object.hasOwn(this.data.history, sourceKey) ? this.data.history[sourceKey] : [];
    const history = { ...this.data.history, [sourceKey]: [...prior, completion] };
    const earned = this.earnedRewards(sourceKey);
    const newRewards = puzzleRewardsForClear(completion.setup).filter((id) => !earned.includes(id));
    const rewards = newRewards.length
      ? { ...this.data.rewards, [sourceKey]: [...earned, ...newRewards] }
      : this.data.rewards;
    this.update({ ...this.data, progress: this.withoutProgress(sourceKey), history, rewards });
    return newRewards;
  }

  private withoutProgress(sourceKey: string) {
    const progress = { ...this.data.progress };
    delete progress[sourceKey];
    return progress;
  }

  private update(data: SaveData) {
    this.data = data;
    this.storage.save(data);
  }
}
