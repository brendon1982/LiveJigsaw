import { ridgeCanonicalTile, ridgeDirections, ridgeOpposite, ridgePointKey, ridgeStep } from './ridgeModules.ts';
import type { RidgeCell, RidgeDirection, RidgePlacement, RidgePoint } from './ridgeModules.ts';

type CliffSite = RidgePoint & RidgeCell;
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
  const isClearLand = (cell: CliffSite | undefined): cell is CliffSite =>
    !!cell && (cell.ground === 'grass' || cell.ground === 'trail') && !cell.slope && !reserved.has(ridgePointKey(cell));
  const placements: RidgePlacement[] = [];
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
      if (!isClearLand(ledge) || !isClearLand(first) || !isClearLand(second) || !isClearLand(diagonal) ||
          !hasBankBetween(ledge, first, direction) || !hasBankBetween(ledge, second, otherDirection) ||
          !hasBankBetween(first, diagonal, otherDirection) || !hasBankBetween(second, diagonal, direction)) return [];
      return [{ index, next, first, second, diagonal, facing: ridgeOpposite(direction) }];
    });
    const highest = Math.max(ledge.elevation, ...sides.map(({ wall }) => wall?.elevation ?? 0),
      ...corners.map(({ diagonal }) => diagonal.elevation));
    for (let elevation = ledge.elevation; elevation < highest; elevation += 1) {
      const isRim = (wall: CliffSite) => wall.elevation === elevation + 1;
      const addFace = (wall: CliffSite, facing: RidgeDirection, shape: keyof typeof faceDesigns) => {
        const rim = isRim(wall);
        if (!rim && random() >= 0.4) return false;
        const front = facing === 'SE' || facing === 'SW';
        const sculptedFace = rim && shape === 'edge' && random() < 0.12 && front && wall.ground === 'grass';
        const design = sculptedFace ? 'large_' : faceDesigns[shape][rim ? 'rim' : 'wall'];
        const frame = `cliff_${design}${wall.cliff ?? 'rock'}_${facing}`;
        placements.push({ column: ledge.column, row: ledge.row, elevation, frame, layer: 'ledge', tint: wall.tint });
        return true;
      };

      const covered = new Set<number>();
      for (const { index, next, first, second, diagonal, facing } of corners) {
        if (diagonal.elevation <= elevation) continue;
        if (first.elevation <= elevation && second.elevation <= elevation) {
          addFace(diagonal, facing, 'outer');
        } else if (!covered.has(index) && !covered.has(next) && first.elevation > elevation && second.elevation > elevation &&
          first.cliff === second.cliff && first.tint === second.tint && isRim(first) === isRim(second) &&
          addFace(first, facing, 'inner')) {
          covered.add(index);
          covered.add(next);
        }
      }
      for (const [index, { direction, wall }] of sides.entries()) {
        if (wall && wall.elevation > elevation && !covered.has(index)) addFace(wall, ridgeOpposite(direction), 'edge');
      }
    }
  }
  return placements;
}