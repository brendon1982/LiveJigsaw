import { ridgePointKey, ridgeStep } from './ridgeModules.ts';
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

export function placeRidgeCliffArtwork(
  cells: readonly CliffSite[], find: (at: RidgePoint) => CliffSite | undefined,
  reserved: ReadonlySet<string>, random: () => number,
): RidgePlacement[] {
  const isClearGrass = (cell: CliffSite | undefined): cell is CliffSite =>
    cell?.ground === 'grass' && !cell.slope && !reserved.has(ridgePointKey(cell));
  const placements: RidgePlacement[] = [];
  for (const ledge of cells) {
    if (!isClearGrass(ledge)) continue;
    // The kit registers these pieces on the low side, against the rear edges of its diamond.
    const left = find(neighbor(ledge, 'NW'));
    const right = find(neighbor(ledge, 'NE'));
    const back = find(neighbor(neighbor(ledge, 'NW'), 'NE'));
    const highest = Math.max(left?.elevation ?? 0, right?.elevation ?? 0, back?.elevation ?? 0);
    for (let elevation = ledge.elevation; elevation < highest; elevation += 1) {
      const isWall = (cell: CliffSite | undefined): cell is CliffSite =>
        isClearGrass(cell) && cell.elevation > elevation;
      const isRim = (wall: CliffSite) => wall.elevation === elevation + 1;
      const addFace = (wall: CliffSite, facing: 'SE' | 'SW', shape: keyof typeof faceDesigns) => {
        const rim = isRim(wall);
        if (!rim && random() >= 0.4) return;
        const sculptedFace = rim && shape === 'edge' && random() < 0.12;
        const design = sculptedFace ? 'large_' : faceDesigns[shape][rim ? 'rim' : 'wall'];
        const frame = `cliff_${design}${wall.cliff ?? 'rock'}_${facing}`;
        placements.push({ column: ledge.column, row: ledge.row, elevation, frame, layer: 'ledge', tint: wall.tint });
      };

      if (isWall(left) && isWall(right) && isWall(back) &&
          left.cliff === right.cliff && left.tint === right.tint && isRim(left) === isRim(right)) {
        addFace(left, 'SE', 'inner');
        continue;
      }
      if (isWall(left)) addFace(left, 'SE', 'edge');
      if (isWall(right)) addFace(right, 'SW', 'edge');
      if (isWall(back) && isClearGrass(left) && isClearGrass(right) &&
          left.elevation <= elevation && right.elevation <= elevation) {
        addFace(back, 'SE', 'outer');
      }
    }
  }
  return placements;
}