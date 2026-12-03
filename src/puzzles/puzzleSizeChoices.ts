import { availablePuzzleSizes, getPieceCount, pieceShapeIds, pieceShapes, puzzleTierForPreset, type PieceShape, type PuzzleSize } from '../domain/puzzleSizes.ts';
import { hasStaticPuzzleSize, staticPuzzleSizes } from '../domain/staticPuzzleSizes.ts';
import type { PuzzleSource } from './PuzzleSource.ts';

export function hasPuzzleSizeChoice({ motion, maxViewport }: Pick<PuzzleSource, 'motion' | 'maxViewport'>) {
  return motion === 'Static' ? hasStaticPuzzleSize(maxViewport) : availablePuzzleSizes(maxViewport).length > 0;
}

export function puzzleSizeChoices({ motion, maxViewport }: Pick<PuzzleSource, 'motion' | 'maxViewport'>) {
  if (motion === 'Static') return staticPuzzleSizes(maxViewport);
  return availablePuzzleSizes(maxViewport).map((preset) => ({
    targetTier: puzzleTierForPreset(preset), targetCount: getPieceCount(preset.square), preset,
  }));
}

export function puzzleSizeForSameShape(source: Pick<PuzzleSource, 'motion' | 'maxViewport'>, current: PuzzleSize, targetCount: number) {
  const choices = puzzleSizeChoices(source);
  const reference = choices.find((choice) => choice.targetCount === targetCount);
  if (!reference) return;

  const shape = pieceShapeIds.find((id) => choices.some(({ preset }) => {
    const { width, height, columns, rows } = preset[id];
    return width === current.width && height === current.height && columns === current.columns && rows === current.rows;
  })) ?? closestPieceShape(current);
  return reference.preset[shape];
}

function closestPieceShape({ width, height, columns, rows }: PuzzleSize) {
  const aspect = (width / columns) / (height / rows);
  const distance = (id: PieceShape) => {
    const shape = pieceShapes[id];
    return Math.abs(Math.log(aspect / (shape.width / shape.height)));
  };
  return pieceShapeIds.reduce((closest, id) => distance(id) < distance(closest) ? id : closest);
}