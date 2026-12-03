import type Phaser from 'phaser';
import { puzzleRewardIds, type PuzzleRewardId } from '../../domain/puzzleRewards';
import rewardPieceUrl from './assets/rewardPiece.svg?no-inline';

export const puzzleRewardPieces = {
  wood: { name: 'Wood', requirement: 'Clear this artwork for the first time.' },
  bronze: { name: 'Bronze', requirement: 'Clear this artwork at the 144 piece target.' },
  silver: { name: 'Silver', requirement: 'Clear this artwork at the 300 piece target.' },
  gold: { name: 'Gold', requirement: 'Clear this artwork at the 420 piece target.' },
  copper: { name: 'Copper', requirement: 'Clear this artwork with Sequential Window at any size.' },
  glass: { name: 'Glass', requirement: 'Clear this artwork with Sequential at any size.' },
  jade: { name: 'Jade', requirement: 'Clear this artwork with Seed at any size.' },
  obsidian: { name: 'Obsidian', requirement: 'Clear this artwork with No Guide at any size.' },
  titanium: { name: 'Titanium', requirement: 'Clear this artwork at the 300 or 420 piece target with rotation and either Seed or No Guide in the same run.' },
  amethyst: { name: 'Amethyst', requirement: 'Clear this artwork at the 300 or 420 piece target with rotation and Sequential in the same run.' },
  cobalt: { name: 'Cobalt', requirement: 'Clear this artwork at the 300 or 420 piece target with rotation and Sequential Window in the same run.' },
} satisfies Record<PuzzleRewardId, { name: string; requirement: string }>;

const textureKey = 'puzzle-reward-pieces';
const frameWidth = 208;
const frameHeight = 248;
const atlasColumns = 3;
const haloFrame = 'halo';
const haloInsetScale = 0.75;

export function preloadPuzzleRewardPieces(scene: Phaser.Scene) {
  if (!scene.textures.exists(textureKey)) scene.load.image(textureKey, rewardPieceUrl);
}

export function makePuzzleRewardPiece(scene: Phaser.Scene, id: PuzzleRewardId, height: number) {
  const texture = scene.textures.get(textureKey);
  if (!texture.has(id)) {
    const index = puzzleRewardIds.indexOf(id);
    const x = (index % atlasColumns) * frameWidth;
    const y = Math.floor(index / atlasColumns) * frameHeight;
    texture.add(id, 0, x, y, frameWidth, frameHeight);
  }
  return scene.add.image(0, 0, textureKey, id)
    .setDisplaySize(height * frameWidth / frameHeight, height)
    .setName(`Reward piece: ${puzzleRewardPieces[id].name}`);
}

export function makePuzzleRewardHalo(scene: Phaser.Scene, pieceHeight: number) {
  const texture = scene.textures.get(textureKey);
  if (!texture.has(haloFrame)) texture.add(haloFrame, 0, 2 * frameWidth, 3 * frameHeight, frameWidth, frameHeight);
  const height = pieceHeight / haloInsetScale;
  return scene.add.image(0, 0, textureKey, haloFrame).setDisplaySize(height * frameWidth / frameHeight, height);
}