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

function hasCliffRim(wall: CliffSite, elevation: number) {
  return !wall.slope && wall.elevation === elevation + 1;
}

function stairFlank(left: CliffSite, right: CliffSite, elevation: number) {
  // At the front corner, cap the bank that meets the high end of the staircase.
  const isStair = (cell: CliffSite, downhill: RidgeDirection) =>
    cell.ground === 'trail' && cell.slope === downhill && cell.elevation === elevation;
  if (isStair(left, 'SW') && hasCliffRim(right, elevation)) return right;
  if (isStair(right, 'SE') && hasCliffRim(left, elevation)) return left;
}

export function placeRidgeCliffArtwork(
  cells: readonly CliffSite[], find: (at: RidgePoint) => CliffSite | undefined,
  reserved: ReadonlySet<string>, random: () => number,
): RidgePlacement[] {
  const placements: RidgePlacement[] = [];
  const buttresses = new Set<string>();
  const profiles = new Map(cells.map(cell => [ridgePointKey(cell), ridgeCanonicalTile(cell)?.edges]));
  const edgesAt = (cell: CliffSite) => profiles.get(ridgePointKey(cell));
  const landHeightAt = (cell: CliffSite, vertex: number) => {
    const edges = edgesAt(cell);
    const start = edges?.[vertex % 4];
    const end = edges?.[(vertex + 3) % 4];
    return start?.shore?.[0] === false || end?.shore?.[1] === false ? undefined : start?.elevation;
  };
  for (const ledge of cells) {
    const sides = ridgeDirections.map((direction, index) => {
      const cell = find(neighbor(ledge, direction));
      const edge = edgesAt(ledge)?.[index];
      const opposite = cell && edgesAt(cell)?.[(index + 2) % 4];
      const wall = cell && edge?.medium === 'bank' && opposite?.medium === 'bank' ? cell : undefined;
      const base = edge && Math.min(edge.elevation, edge.endElevation ?? edge.elevation);
      return { direction, cell, wall, base };
    });
    // Fit the front corner first, then the two side corners, then the back.
    const cornerStarts = ['NW', 'NE', 'SW', 'SE'] as const;
    const corners = cornerStarts.flatMap(start => {
      const index = ridgeDirections.indexOf(start);
      const next = (index + 1) % 4;
      const { direction, cell: first } = sides[index];
      const { direction: otherDirection, cell: second } = sides[next];
      const diagonal = find(neighbor(neighbor(ledge, direction), otherDirection));
      if (!first || !second || !diagonal || diagonal.slope) return [];
      // Four tiles meet at this vertex. The stair can be low here even when its other end is high.
      const base = landHeightAt(ledge, index + 1);
      const firstHeight = landHeightAt(first, index + 2);
      const secondHeight = landHeightAt(second, index);
      const top = landHeightAt(diagonal, index + 3);
      if (base === undefined || firstHeight === undefined || secondHeight === undefined || top === undefined) return [];
      return [{ index, next, firstHeight, secondHeight, diagonal, base, top, facing: ridgeOpposite(direction) }];
    });
    const highest = Math.max(ledge.elevation, ...sides.map(({ wall }) => wall?.elevation ?? 0),
      ...corners.map(({ diagonal }) => diagonal.elevation));
    const faces: Face[] = [];
    for (let elevation = ledge.elevation; elevation < highest; elevation += 1) {
      const covered = new Set<number>();
      for (const { index, next, firstHeight, secondHeight, diagonal, base, top, facing } of corners) {
        if (elevation < base || top <= elevation) continue;
        const first = sides[index].wall;
        const second = sides[next].wall;
        if (firstHeight <= elevation && secondHeight <= elevation) {
          faces.push({ wall: diagonal, facing, shape: 'outer', elevation });
          continue;
        }
        if (!first || !second || firstHeight <= elevation || secondHeight <= elevation) continue;
        const flank = facing === 'SE' ? stairFlank(first, second, elevation) : undefined;
        if (flank) faces.push({ wall: flank, facing, shape: 'outer', elevation });
        if (!first.slope && !second.slope && !covered.has(index) && !covered.has(next) &&
            hasCliffRim(first, elevation) === hasCliffRim(second, elevation)) {
          const wall = facing === 'SE' ? second : first;
          faces.push({ wall, facing, shape: 'inner', elevation });
          covered.add(index);
          covered.add(next);
        }
      }
      for (const [index, { direction, wall, base }] of sides.entries()) {
        if (wall && base !== undefined && elevation >= base && wall.elevation > elevation && !covered.has(index)) {
          faces.push({ wall, facing: ridgeOpposite(direction), shape: 'edge', elevation });
        }
      }
    }

    const joined = new Set<Face>();
    for (const face of faces) {
      if (joined.has(face)) continue;
      const { wall, facing, shape, elevation } = face;
      const rim = hasCliffRim(wall, elevation);
      const upper = !wall.slope && wall.elevation === elevation + 2 && faces.find(next => next.elevation === elevation + 1 &&
        next.wall === wall && next.facing === facing && next.shape === shape);
      if (upper) joined.add(upper);
      const material = wall.cliff ?? 'rock';
      const design = faceDesigns[shape][rim || upper ? 'rim' : 'wall'];
      const frame = `${upper ? 'derived_double_' : ''}cliff_${design}${material}_${facing}`;
      placements.push({ column: ledge.column, row: ledge.row, elevation, frame, layer: 'ledge', tint: wall.tint });
      if (upper && shape === 'edge' && (facing === 'SE' || facing === 'SW') && ledge.ground === 'grass' && !ledge.slope &&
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