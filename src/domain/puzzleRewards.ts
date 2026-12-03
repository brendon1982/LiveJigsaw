import type { ChallengeMode } from './challengeModes.ts';
import type { PuzzleTier } from './puzzleSizes.ts';

export const puzzleRewardIds = [
  'wood', 'bronze', 'silver', 'gold', 'copper', 'glass', 'jade', 'obsidian', 'titanium',
] as const;
export type PuzzleRewardId = typeof puzzleRewardIds[number];

type RewardClear = Readonly<{
  targetTier: PuzzleTier | null;
  challengeMode: ChallengeMode;
  pieceRotation: boolean;
}>;

// Keep these rules fixed for v17 → v18 backfill; add a separate rule set if live awards change.
export function puzzleRewardsV18({ targetTier, challengeMode, pieceRotation }: RewardClear): readonly PuzzleRewardId[] {
  const rewards: PuzzleRewardId[] = ['wood'];
  if (targetTier === 144) rewards.push('bronze');
  if (targetTier === 300) rewards.push('silver');
  if (targetTier === 420) rewards.push('gold');
  if (challengeMode === 'sequential-window') rewards.push('copper');
  if (challengeMode === 'sequential') rewards.push('glass');
  if (challengeMode === 'seed') rewards.push('jade');
  if (challengeMode === 'no-guide') rewards.push('obsidian');
  if ((targetTier === 300 || targetTier === 420) && pieceRotation
    && (challengeMode === 'seed' || challengeMode === 'no-guide')) rewards.push('titanium');
  return rewards;
}