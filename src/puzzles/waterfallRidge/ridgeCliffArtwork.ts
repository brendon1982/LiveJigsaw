import { ridgeCanonicalTile, ridgeDirections, ridgeOpposite, ridgePointKey, ridgeStep } from './ridgeModules.ts';
import type { RidgeCell, RidgeDirection, RidgePlacement, RidgePoint } from './ridgeModules.ts';

type CliffSite = RidgePoint & RidgeCell;
type FaceShape = keyof typeof faceDesigns;
type Face = { wall: CliffSite; facing: RidgeDirection; shape: FaceShape; elevation: number };
const faceDesigns = {
  edge: { rim: 'top_', wall: '' },
  outer: { rim: 'cornerTop_', wall: 'corner_' },
  inner: { rim: 'cornerInnerTop_', wall: 'cornerInner_' },
};

function neighbor(at: RidgePoint, direction: RidgeDirection): RidgePoint {
  const step = ridgeStep(direction);
  return { column: at.column + step.column, row: at.row + step.row };
}

function hasBankBetween(cell: CliffSite, other: CliffSite, direction: RidgeDirection) {
  const index = ridgeDirections.indexOf(direction);
  return !cell.slope && !other.slope && ridgeCanonicalTile(cell)?.edges[index].medium === 'bank' &&
    ridgeCanonicalTile(other)?.edges[(index + 2) % 4].medium === 'bank';
}

export function placeRidgeCliffArtwork(
  cells: readonly CliffSite[], find: (at: RidgePoint) => CliffSite | undefined,
  reserved: ReadonlySet<string>, random: () => number,
): RidgePlacement[] {
  const placements: RidgePlacement[] = [];
  const buttresses = new Set<string>();
  for (const ledge of cells) {
    if (ledge.slope) continue;
    const sides = ridgeDirections.map(direction => {
      const cell = find(neighbor(ledge, direction));
      const wall = cell && hasBankBetween(ledge, cell, direction) ? cell : undefined;
      return { direction, cell, wall };
    });
    // Fit the front corner first, then the two side corners, then the back.
    const cornerStarts = ['NW', 'NE', 'SW', 'SE'] as const;
    const corners = cornerStarts.flatMap(start => {
      const index = ridgeDirections.indexOf(start);
      const next = (index + 1) % 4;
      const { direction, cell: first } = sides[index];
      const { direction: otherDirection, cell: second } = sides[next];
      const diagonal = find(neighbor(neighbor(ledge, direction), otherDirection));
      if (!first || !second || !diagonal ||
          !hasBankBetween(ledge, first, direction) || !hasBankBetween(ledge, second, otherDirection) ||
          !hasBankBetween(first, diagonal, otherDirection) || !hasBankBetween(second, diagonal, direction)) return [];
      return [{ index, next, first, second, diagonal, facing: ridgeOpposite(direction) }];
    });
    const highest = Math.max(ledge.elevation, ...sides.map(({ wall }) => wall?.elevation ?? 0),
      ...corners.map(({ diagonal }) => diagonal.elevation));
    const faces: Face[] = [];
    for (let elevation = ledge.elevation; elevation < highest; elevation += 1) {
      const isRim = (wall: CliffSite) => wall.elevation === elevation + 1;
      const covered = new Set<number>();
      for (const { index, next, first, second, diagonal, facing } of corners) {
        if (diagonal.elevation <= elevation) continue;
        if (first.elevation <= elevation && second.elevation <= elevation) {
          faces.push({ wall: diagonal, facing, shape: 'outer', elevation });
        } else if (!covered.has(index) && !covered.has(next) && first.elevation > elevation && second.elevation > elevation &&
          isRim(first) === isRim(second)) {
          const wall = facing === 'SE' ? second : first;
          faces.push({ wall, facing, shape: 'inner', elevation });
          covered.add(index);
          covered.add(next);
        }
      }
      for (const [index, { direction, wall }] of sides.entries()) {
        if (wall && wall.elevation > elevation && !covered.has(index)) {
          faces.push({ wall, facing: ridgeOpposite(direction), shape: 'edge', elevation });
        }
      }
    }

    const joined = new Set<Face>();
    for (const face of faces) {
      if (joined.has(face)) continue;
      const { wall, facing, shape, elevation } = face;
      const rim = wall.elevation === elevation + 1;
      const upper = wall.elevation === elevation + 2 && faces.find(next => next.elevation === elevation + 1 &&
        next.wall === wall && next.facing === facing && next.shape === shape);
      if (upper) joined.add(upper);
      const material = wall.cliff ?? 'rock';
      const design = faceDesigns[shape][rim || upper ? 'rim' : 'wall'];
      const frame = `${upper ? 'derived_double_' : ''}cliff_${design}${material}_${facing}`;
      placements.push({ column: ledge.column, row: ledge.row, elevation, frame, layer: 'ledge', tint: wall.tint });
      if (upper && shape === 'edge' && (facing === 'SE' || facing === 'SW') && ledge.ground === 'grass' &&
          wall.ground === 'grass' && !reserved.has(ridgePointKey(ledge)) && !reserved.has(ridgePointKey(wall)) &&
          !buttresses.has(ridgePointKey(ledge)) &&
          ridgeDirections.every(direction => !buttresses.has(ridgePointKey(neighbor(ledge, direction)))) && random() < 0.32) {
        buttresses.add(ridgePointKey(ledge));
        placements.push({ column: ledge.column, row: ledge.row, elevation, layer: 'ledge',
          frame: `cliff_cornerLarge_${material}_${facing}`, tint: wall.tint });
      }
    }
  }
  return placements;
}