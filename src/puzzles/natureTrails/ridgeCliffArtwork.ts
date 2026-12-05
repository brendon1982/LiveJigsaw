import { projectRidge, ridgeCanonicalTile, ridgeDirections, ridgeFrontRim, ridgeOpposite, ridgePointKey, ridgeProjection, ridgeStep } from './ridgeModules.ts';
import type { RidgeCell, RidgeCliff, RidgeDirection, RidgePlacement, RidgePoint } from './ridgeModules.ts';

type CliffSite = RidgePoint & RidgeCell;
type FaceShape = keyof typeof faceDesigns;
type Face = { wall: CliffSite; facing: RidgeDirection; shape: FaceShape; elevation: number; meetsTallerCliff?: boolean };
type CliffFaces = { ledge: CliffSite; faces: Face[] };
type InFrame = (at: RidgePoint, elevation: number, marginX: number, marginY: number) => boolean;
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

function fitSteppedRidgeLine(sites: readonly CliffFaces[], find: (at: RidgePoint) => CliffSite | undefined,
  reserved: ReadonlySet<string>, inFrame: InFrame) {
  const { halfWidth, halfHeight, terraceHeight } = ridgeProjection;
  const grassAt = (cell: CliffSite | undefined, elevation: number) =>
    cell?.ground === 'grass' && !cell.slope && cell.elevation === elevation && !reserved.has(ridgePointKey(cell));
  const corners = new Map<string, Face>();
  const segments = sites.flatMap(({ ledge, faces }) => {
    if (faces.length !== 1 || !grassAt(ledge, ledge.elevation)) return [];
    const [face] = faces;
    const low = ledge.elevation;
    if (face.elevation !== low || face.meetsTallerCliff || !grassAt(face.wall, low + 1) ||
        (face.facing !== 'SE' && (face.shape !== 'edge' || face.facing !== 'SW'))) return [];
    const { x, y } = projectRidge(ledge, low);
    const rim = y - terraceHeight;
    const vertex = (x: number, y: number) => `${low}:${x},${y}`;
    if (face.shape === 'outer') {
      corners.set(vertex(x, rim - halfHeight), face);
      return [];
    }
    if (face.shape === 'inner' && !(['NE', 'NW'] as const).every(direction =>
      grassAt(find(neighbor(ledge, direction)), low + 1))) return [];

    // The lip of an inside corner spans both sides of its receiving tile.
    const fallsOnLeft = face.shape === 'edge' && face.facing === 'SW';
    const risesOnRight = face.shape === 'edge' && face.facing === 'SE';
    const start = fallsOnLeft ? vertex(x, rim - halfHeight) : vertex(x - halfWidth, rim);
    const end = risesOnRight ? vertex(x, rim - halfHeight) : vertex(x + halfWidth, rim);
    const clipped = !inFrame(ledge, low, -70, -145);
    return [{ face, start, end, fallsOnLeft, risesOnRight, clipped }];
  });
  const starts = new Map(segments.map(segment => [segment.start, segment]));
  const ends = new Map(segments.map(segment => [segment.end, segment]));
  const needsCorner = (left: typeof segments[number], right: typeof segments[number]) =>
    !left.risesOnRight && !right.fallsOnLeft;
  const joins = (left: typeof segments[number], right: typeof segments[number]) =>
    !needsCorner(left, right) || corners.has(left.end);

  let longest: Face[] = [];
  for (const head of segments) {
    const previous = ends.get(head.start);
    if (previous && joins(previous, head)) continue;
    const run: Face[] = [];
    let visible = 0;
    let segment: typeof head | undefined = head;
    while (segment) {
      if (run.length || segment.fallsOnLeft || segment.clipped) {
        run.push(segment.face);
        if (!segment.clipped) visible++;
        if (visible >= 6 && run.length > longest.length && (segment.risesOnRight || segment.clipped)) {
          longest = [...run];
        }
      }
      const next: typeof head | undefined = starts.get(segment.end);
      if (!next || !joins(segment, next)) break;
      const corner = needsCorner(segment, next) && corners.get(segment.end);
      if (run.length && corner) run.push(corner);
      segment = next;
    }
  }
  return longest;
}

function fitRidgeStairs(sites: ReadonlyMap<string, CliffFaces>, find: (at: RidgePoint) => CliffSite | undefined,
  reserved: ReadonlySet<string>, inFrame: InFrame,
  random: () => number, insideStairRandom?: () => number) {
  const sides = ['SE', 'SW'] as const;
  const hasRoom = (cell: CliffSite, elevation: number) =>
    !reserved.has(ridgePointKey(cell)) && inFrame(cell, elevation, 70, 115);
  const fits = (cell: CliffSite, elevation: number) =>
    cell.ground === 'grass' && !cell.slope && cell.elevation === elevation && hasRoom(cell, elevation);
  const materialOf = (cell: CliffSite) => cell.cliff ?? 'rock';
  const acceptsStairs = (face: Face, low: number) => face.elevation === low && !face.meetsTallerCliff && fits(face.wall, low + 1);
  const stairFace = (at: RidgePoint, low: number, shape: FaceShape, facing: RidgeDirection, covered?: Face) => {
    const site = sites.get(ridgePointKey(at));
    if (!site || !fits(site.ledge, low)) return;
    const faces = site.faces.filter(face => face !== covered);
    if (faces.length !== 1) return;
    const [face] = faces;
    if (face.shape === shape && face.facing === facing && acceptsStairs(face, low)) return face;
  };
  const outcropAt = (at: RidgePoint, low: number) => {
    const corner = stairFace(at, low, 'outer', 'SE');
    if (!corner) return;
    const [right, left] = sides.map(facing => stairFace(neighbor(corner.wall, facing), low, 'edge', facing));
    if (right?.wall === corner.wall && left?.wall === corner.wall) return [corner, right, left];
  };
  const stairs = new Set<Face>();
  const rampSeams = new Set<Face>();
  for (const { ledge } of sites.values()) {
    const outcrop = outcropAt(ledge, ledge.elevation);
    if (!outcrop || random() >= 0.45) continue;
    for (const face of outcrop) stairs.add(face);
    break;
  }
  if (!insideStairRandom) return { stairs, rampSeams };

  // Follow the straight treads away from the inside corner until their cut side
  // meets a convex stair or the full-height sidewall of a recessed ramp.
  const fitWing = (at: RidgePoint, low: number, facing: 'SE' | 'SW', material: RidgeCliff) => {
    const along = facing === 'SE' ? 'SW' : 'SE';
    const run: Face[] = [];
    let next = neighbor(at, along);
    for (;;) {
      const cap = outcropAt(next, low);
      if (cap?.includes(run[run.length - 1])) return { faces: [...run, ...cap] };
      const following = neighbor(next, along);
      const ramp = find(following);
      const rampSeam = ramp?.recessedRamp && ramp.slope === facing && ramp.elevation === low + 1 &&
        materialOf(ramp) === material && hasRoom(ramp, low)
        ? sites.get(ridgePointKey(next))?.faces.find(face => face.wall === ramp &&
          face.shape === 'edge' && face.facing === ridgeOpposite(along) && face.elevation === low)
        : undefined;
      const face = stairFace(next, low, 'edge', facing, rampSeam);
      if (!face || materialOf(face.wall) !== material) return;
      run.push(face);
      if (rampSeam) return { faces: run, rampSeam };
      next = following;
    }
  };
  for (const { ledge } of sites.values()) {
    const low = ledge.elevation;
    const corner = stairFace(ledge, low, 'inner', 'SE');
    if (!corner) continue;
    const upper = [neighbor(ledge, 'NE'), neighbor(ledge, 'NW'), neighbor(neighbor(ledge, 'NE'), 'NW')];
    const material = materialOf(corner.wall);
    if (!upper.every(at => {
      const cell = find(at);
      return cell && fits(cell, low + 1) && materialOf(cell) === material;
    })) continue;
    const [right, left] = sides.map(facing => fitWing(ledge, low, facing, material));
    if (!right || !left || insideStairRandom() >= 0.32) continue;
    stairs.add(corner);
    for (const wing of [right, left]) {
      for (const face of wing.faces) stairs.add(face);
      if (wing.rampSeam) rampSeams.add(wing.rampSeam);
    }
    break;
  }
  return { stairs, rampSeams };
}

export function placeRidgeCliffArtwork(
  cells: readonly CliffSite[], find: (at: RidgePoint) => CliffSite | undefined,
  reserved: ReadonlySet<string>, random: () => number,
  inFrame: InFrame = () => true,
  insideStairRandom?: () => number,
  steppedRidge = false,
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

  const ledgesBySite = new Map(sites.map(site => [ridgePointKey(site.ledge), site]));
  const { stairs, rampSeams } = fitRidgeStairs(ledgesBySite, find, reserved, inFrame, random, insideStairRandom);
  if (steppedRidge) {
    for (const face of fitSteppedRidgeLine(sites, find, reserved, inFrame)) stairs.add(face);
  }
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
      if (joined.has(face) || rampSeams.has(face)) continue;
      const { wall, facing, shape, elevation } = face;
      const rim = hasCliffRim(wall, elevation);
      const upper = !wall.slope && wall.elevation === elevation + 2 && faces.find(next => next.elevation === elevation + 1 &&
        next.wall === wall && next.facing === facing && next.shape === shape);
      if (upper) joined.add(upper);
      const material = wall.cliff ?? 'rock';
      const design = faceDesigns[shape][rim || upper ? 'rim' : 'wall'];
      const stair = stairs.has(face);
      const frame = stair ? `cliff_${stairDesigns[shape]}_${material}_${facing}`
        : `${upper ? 'derived_double_' : ''}cliff_${design}${material}_${facing}`;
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
