import { ridgeCanonicalTile, ridgeDirections, ridgeFrontRim, ridgeOpposite, ridgePointKey, ridgeProjection, ridgeStep } from './ridgeModules.ts';
import type { RidgeCell, RidgeDirection, RidgePlacement, RidgePoint } from './ridgeModules.ts';

type CliffSite = RidgePoint & RidgeCell;
type FaceShape = keyof typeof faceDesigns;
type Face = { wall: CliffSite; facing: RidgeDirection; shape: FaceShape; elevation: number; meetsTallerCliff?: boolean };
type CliffFaces = { ledge: CliffSite; faces: Face[] };
const faceDesigns = {
  edge: { rim: 'top_', wall: '' },
  outer: { rim: 'cornerTop_', wall: 'corner_' },
  inner: { rim: 'cornerInnerTop_', wall: 'cornerInner_' },
};
const stairDesigns = { edge: 'steps', outer: 'stepsCorner', inner: 'stepsCornerInner' };

function neighbor(at: RidgePoint, direction: RidgeDirection): RidgePoint {
  const step = ridgeStep(direction);
  return { column: at.column + step.column, row: at.row + step.row };
}

function hasCliffRim(wall: CliffSite, elevation: number) {
  // A ramp starts on its foundation's grassy top.
  return wall.elevation === elevation + 1;
}

function fitStairOutcrop(sites: readonly CliffFaces[], reserved: ReadonlySet<string>, random: () => number,
  inFrame: (at: RidgePoint, elevation: number, marginX: number, marginY: number) => boolean) {
  const bySite = new Map(sites.map(site => [ridgePointKey(site.ledge), site]));
  const fits = (cell: CliffSite) => cell.ground === 'grass' && !cell.slope && !reserved.has(ridgePointKey(cell)) &&
    inFrame(cell, cell.elevation, 70, 115);
  for (const { ledge, faces } of sites) {
    if (!fits(ledge)) continue;
    const corner = faces.find(face => face.facing === 'SE' && face.shape === 'outer' &&
      face.elevation === ledge.elevation && hasCliffRim(face.wall, face.elevation) && fits(face.wall));
    if (!corner) continue;
    const wings = (['SE', 'SW'] as const).map(facing => {
      const site = bySite.get(ridgePointKey(neighbor(corner.wall, facing)));
      if (!site || site.ledge.elevation !== corner.elevation || !fits(site.ledge)) return;
      return site.faces.find(face => face.wall === corner.wall && face.facing === facing &&
        face.shape === 'edge' && face.elevation === corner.elevation);
    });
    const [right, left] = wings;
    if (right && left && random() < 0.45) return new Set([corner, right, left]);
  }
  return new Set<Face>();
}

function fitInsideStair(sites: readonly CliffFaces[], find: (at: RidgePoint) => CliffSite | undefined,
  reserved: ReadonlySet<string>, inFrame: (at: RidgePoint, elevation: number, marginX: number, marginY: number) => boolean,
  random: () => number) {
  const grassAt = (at: RidgePoint, elevation: number) => {
    const cell = find(at);
    return cell?.ground === 'grass' && !cell.slope && cell.elevation === elevation && !reserved.has(ridgePointKey(at));
  };
  for (const { ledge, faces } of sites) {
    const low = ledge.elevation;
    if (!grassAt(ledge, low) || !inFrame(ledge, low, 65, 112)) continue;
    const corner = faces.find(face => face.facing === 'SE' && face.shape === 'inner' && face.elevation === low &&
      hasCliffRim(face.wall, low));
    if (!corner) continue;
    const upper = [neighbor(ledge, 'NE'), neighbor(ledge, 'NW'), neighbor(neighbor(ledge, 'NE'), 'NW')];
    const lower = [neighbor(ledge, 'SE'), neighbor(ledge, 'SW')];
    const material = corner.wall.cliff ?? 'rock';
    if (upper.every(at => grassAt(at, low + 1) && (find(at)?.cliff ?? 'rock') === material) &&
        lower.every(at => grassAt(at, low)) && random() < 0.32) return corner;
  }
}

export function placeRidgeCliffArtwork(
  cells: readonly CliffSite[], find: (at: RidgePoint) => CliffSite | undefined,
  reserved: ReadonlySet<string>, random: () => number,
  inFrame: (at: RidgePoint, elevation: number, marginX: number, marginY: number) => boolean = () => true,
  appearanceRandom?: () => number,
): RidgePlacement[] {
  const placements: RidgePlacement[] = [];
  const buttresses = new Set<string>();
  const sites: CliffFaces[] = [];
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
      const rampExit = cell?.recessedRamp && cell.slope === ridgeOpposite(direction);
      const wall = cell && !rampExit && edge?.medium === 'bank' && opposite?.medium === 'bank' ? cell : undefined;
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
      if (!first || !second || !diagonal) return [];
      // Four tiles meet at this vertex. A ramp can be low here even when its other end is high.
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
      const shortRims = new Set<number>();
      for (const { index, next, firstHeight, secondHeight, diagonal, base, top, facing } of corners) {
        if (elevation < base || top <= elevation) continue;
        const first = sides[index].wall;
        const second = sides[next].wall;
        if (firstHeight <= elevation && secondHeight <= elevation) {
          if (!diagonal.slope) faces.push({ wall: diagonal, facing, shape: 'outer', elevation });
          continue;
        }
        if (!first || !second || firstHeight <= elevation || secondHeight <= elevation ||
            covered.has(index) || covered.has(next)) continue;
        const firstRim = hasCliffRim(first, elevation);
        const secondRim = hasCliffRim(second, elevation);
        const flatCorner = !first.slope && !second.slope && !diagonal.slope;
        // The front inside corner fits beneath a ramp when both sides have a full foundation at the same height.
        const matchingRim = facing === 'SE' && firstRim && secondRim && diagonal.elevation > elevation &&
          (sides[index].base ?? Infinity) <= elevation && (sides[next].base ?? Infinity) <= elevation;
        if (!flatCorner && !matchingRim) continue;
        if (firstRim !== secondRim) {
          // At a front join the short rim ends against the tall face, not in front of it.
          if (facing === 'SE') shortRims.add(firstRim ? index : next);
          continue;
        }
        const wall = facing === 'SE' ? second : first;
        faces.push({ wall, facing, shape: 'inner', elevation });
        covered.add(index);
        covered.add(next);
      }
      for (const [index, { direction, wall, base }] of sides.entries()) {
        if (wall && base !== undefined && elevation >= base && wall.elevation > elevation && !covered.has(index)) {
          faces.push({ wall, facing: ridgeOpposite(direction), shape: 'edge', elevation, meetsTallerCliff: shortRims.has(index) });
        }
      }
    }
    if (faces.length) sites.push({ ledge, faces });
  }

  const outcrop = fitStairOutcrop(sites, reserved, random, inFrame);
  const insideStair = appearanceRandom && fitInsideStair(sites, find, reserved, inFrame, appearanceRandom);
  const ledgesBySite = new Map(sites.map(site => [ridgePointKey(site.ledge), site]));
  // A change in wall height beside a buttress can leave its bare top projecting from the terrace.
  const continuesDoubleCliff = (ledge: CliffSite, face: Face, material: string) => {
    const side = ridgeDirections[(ridgeDirections.indexOf(face.facing) + 1) % ridgeDirections.length];
    return [side, ridgeOpposite(side)].every(direction => {
      const next = ledgesBySite.get(ridgePointKey(neighbor(ledge, direction)));
      return next?.ledge.elevation === ledge.elevation && !next.ledge.slope &&
        next.faces.some(adjacent => adjacent.facing === face.facing && adjacent.shape === 'edge' &&
          adjacent.elevation === face.elevation && !adjacent.wall.slope &&
          adjacent.wall.elevation === face.wall.elevation && (adjacent.wall.cliff ?? 'rock') === material);
    });
  };
  for (const { ledge, faces } of sites) {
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
      const stair = outcrop.has(face) || face === insideStair;
      const wideDirection = shape === 'edge' ? facing === 'SE' || facing === 'SW' : shape === 'inner' && facing === 'SE';
      const wide = !stair && rim && !face.meetsTallerCliff && !wall.slope && !ledge.slope && wideDirection &&
        !reserved.has(ridgePointKey(wall)) && (appearanceRandom?.() ?? 1) < 0.22;
      let frame = `${upper ? 'derived_double_' : ''}cliff_${design}${material}_${facing}`;
      if (stair) frame = `cliff_${stairDesigns[shape]}_${material}_${facing}`;
      else if (wide) frame = `derived_cliff_${faceDesigns[shape].rim.slice(0, -1)}Large_${material}_${facing}`;
      const art: RidgePlacement = { column: ledge.column, row: ledge.row, elevation, frame, layer: 'ledge', tint: wall.tint };
      if (face.meetsTallerCliff && !stair) art.trimCliffRim = facing === 'SW' ? 'left' : 'right';
      placements.push(art);
      if (upper && shape === 'edge' && (facing === 'SE' || facing === 'SW') && ledge.ground === 'grass' && !ledge.slope &&
          wall.ground === 'grass' && !reserved.has(ridgePointKey(ledge)) && !reserved.has(ridgePointKey(wall)) &&
          continuesDoubleCliff(ledge, face, material) && !buttresses.has(ridgePointKey(ledge)) &&
          ridgeDirections.every(direction => !buttresses.has(ridgePointKey(neighbor(ledge, direction)))) && random() < 0.32) {
        buttresses.add(ridgePointKey(ledge));
        placements.push({ column: ledge.column, row: ledge.row, elevation, layer: 'ledge',
          frame: `cliff_cornerLarge_${material}_${facing}`, tint: wall.tint });
      }
    }
  }
  return placements;
}

export function placeRidgeCliffMoss(ledges: readonly RidgePlacement[], excluded: ReadonlySet<string>, random: () => number) {
  const moss: RidgePlacement[] = [];
  for (const ledge of ledges) {
    const rim = ridgeFrontRim(ledge);
    if (!rim || excluded.has(ridgePointKey(ledge))) continue;
    const { facing, mossFrame, doubleHeight } = rim;
    if (excluded.has(ridgePointKey(neighbor(ledge, ridgeOpposite(facing)))) || random() >= 0.08) continue;

    // The atlas already aligns each variant horizontally; tuck its top under the grass rim.
    const y = -16 - (doubleHeight ? ridgeProjection.terraceHeight : 0);
    const { column, row, elevation } = ledge;
    moss.push({ column, row, elevation, frame: mossFrame, layer: 'cliffMoss', scatter: { x: 0, y, scale: 1 } });
  }
  return moss;
}
