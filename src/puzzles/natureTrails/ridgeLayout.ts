import type { Size } from '../../domain/geometry.ts';
import { seededRandom } from '../../domain/seededRandom.ts';
import { placeRidgeDecorations } from './ridgeAssetRules.ts';
import { placeRidgeCliffArtwork, placeRidgeCliffMoss } from './ridgeCliffArtwork.ts';
import {
  fitRidgeModule, orderRidgeArtwork, projectRidge, ridgeCanonicalTile, ridgeDirections, ridgeHasCanonicalFill,
  ridgeModules, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeProjection, ridgeRampBase, ridgeStep, ridgeTerrainPlacements,
  varyRidgeModuleArtwork,
} from './ridgeModules.ts';
import { solveRidgeTransitions } from './ridgeWfc.ts';
import type { RidgeTransitionOptions, RidgeTransitionStatus } from './ridgeWfc.ts';
import type {
  RidgeCell, RidgeDirection, RidgeFeature, RidgeFeatureInstance, RidgeModule, RidgePlacement, RidgePoint,
} from './ridgeModules.ts';

export type RidgeFraming = { x: number; y: number; scale: number };
type TerrainCell = RidgeCell & RidgePoint & { cover: 'grove' | 'meadow' | 'scree'; tint: number };
type Waterway = { kind: 'pond'; basin: RidgePoint[] } |
  { kind: 'creek'; course: RidgePoint[]; outlet: RidgeDirection; tributaries?: RidgePoint[][] };
export type RidgeEffectAnchor = RidgePoint & {
  elevation: number;
  kind: 'water' | 'cascade' | 'leaves';
  layer: 'terrain' | 'cascade';
};
type FocalRegion = RidgePoint & { kind: TerrainCell['cover']; radius: number };

export type RidgeLayout = {
  framing: RidgeFraming;
  transitionStatus: RidgeTransitionStatus;
  cells: TerrainCell[];
  placements: RidgePlacement[];
  features: RidgeFeatureInstance[];
  effects: RidgeEffectAnchor[];
  focalRegions: FocalRegion[];
  waterway?: Waterway;
};

type Random = () => number;
type Grid = ReturnType<typeof buildGrid>;
type Board = ReturnType<typeof buildTerrain>;
type Edits = Map<string, TerrainCell>;
const maxElevation = 3;
const maxCrossingsPerTier = 2;
const between = (random: Random, min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const distance = (a: RidgePoint, b: RidgePoint) => Math.abs(a.column - b.column) + Math.abs(a.row - b.row);
const key = ridgePointKey;
const plus = (a: RidgePoint, b: RidgePoint): RidgePoint => ({ column: a.column + b.column, row: a.row + b.row });
const near = (at: RidgePoint, direction: RidgeDirection) => plus(at, ridgeStep(direction));
const point = ({ column, row }: RidgePoint): RidgePoint => ({ column, row });
const downhillDirections = ['SE', 'SW'] as const;
const grassTints = [0xe1ffed, 0xf5f4e4, 0xe7f7ff, 0xf1ffe3];

function directionTo(from: RidgePoint, to: RidgePoint) {
  return ridgeDirections.find(direction => distance(near(from, direction), to) === 0)!;
}

function ranked<T>(sites: readonly T[], random: Random, preference: (site: T) => number = () => 0) {
  return sites.map(site => ({ site, score: preference(site) + random() })).sort((a, b) => b.score - a.score)
    .map(({ site }) => site);
}

function buildGrid(viewport: Size) {
  const scale = Math.min(1, Math.max(0.4, Math.min(viewport.width / 1040, viewport.height / 640)));
  const framing = { scale, x: viewport.width / 2, y: viewport.height / 2 };
  const width = viewport.width / scale;
  const height = viewport.height / scale;
  const { halfWidth, halfHeight, terraceHeight } = ridgeProjection;
  const across = Math.ceil(width / (2 * halfWidth)) + 2;
  const back = -Math.ceil(height / (2 * halfHeight)) - 3;
  const front = Math.ceil((height / 2 + maxElevation * terraceHeight) / halfHeight) + 3;
  const points: RidgePoint[] = [];
  // A staggered diamond lattice overscans the crop, even where foreground terraces lift off the base plane.
  for (let depth = back; depth <= front; depth += 1) {
    for (let offset = -across; offset <= across; offset += 1) {
      if ((depth - offset) % 2 !== 0) continue;
      points.push({ column: (depth + offset) / 2, row: (depth - offset) / 2 });
    }
  }
  function inFrame(at: RidgePoint, elevation = 0, marginX = 0, marginY = marginX) {
    const { x, y } = projectRidge(at, elevation);
    return Math.abs(x) <= width / 2 - marginX && Math.abs(y) <= height / 2 - marginY;
  }
  const interior = points.filter(at => inFrame(at, 0, 70, 65));
  return { points, interior, width, height, inFrame, framing };
}

function terraceProfile(grid: Grid, random: Random, shapeRandom: Random) {
  const tilt = between(random, -1, 1) * (0.22 + random() * 0.1);
  const lowestRim = grid.height * (0.06 + random() * 0.12) + ridgeProjection.terraceHeight;
  const spacing = between(random, 125, 155);
  const phase = random() * Math.PI * 2;
  const relief = between(random, 2, maxElevation);
  const pinch = shapeRandom() < 0.45 ? grid.width * (shapeRandom() - 0.5) * 0.7 : undefined;
  // Taper the pinch gradually enough that both rims still descend on every southward grid step.
  const pinchHalfWidth = 72;
  const pinchTaper = 1450;
  return (at: RidgePoint) => {
    const { x, y } = projectRidge(at);
    const depth = y + x * tilt + 32 * Math.sin(x / 480 + phase);
    const distanceFromPinch = pinch === undefined ? pinchTaper : Math.max(0, Math.abs(x - pinch) - pinchHalfWidth);
    const middleWidth = spacing * Math.min(1, distanceFromPinch / pinchTaper);
    const rims = [lowestRim, lowestRim - middleWidth, lowestRim - middleWidth - spacing];
    return rims.slice(0, relief).filter(rim => depth <= rim).length;
  };
}

function fitTerraceEdits(cells: ReadonlyMap<string, TerrainCell>, edits: Edits, reserved: ReadonlySet<string>) {
  if (![...edits.values()].some(cell => cell.elevation !== cells.get(key(cell))?.elevation)) return true;
  const bounds = new Map<string, { min: number; max: number }>();
  const queue: TerrainCell[] = [];
  for (const cell of cells.values()) {
    const fixed = edits.get(key(cell)) ?? (cell.ground !== 'grass' || cell.slope || reserved.has(key(cell)) ? cell : undefined);
    if (!fixed) continue;
    bounds.set(key(cell), { min: fixed.elevation, max: fixed.elevation });
    queue.push(cell);
  }
  // Fit banks around fixed routes without adding back-facing drops or new double-height faces.
  for (const cell of queue) {
    const id = key(cell);
    const { min, max } = bounds.get(id)!;
    const originalElevation = cells.get(id)!.elevation;
    for (const direction of ridgeDirections) {
      const neighborId = key(near(cell, direction));
      const neighbor = cells.get(neighborId);
      if (!neighbor) continue;
      const south = direction === 'SE' || direction === 'SW';
      const drop = Math.max(1, Math.abs(originalElevation - neighbor.elevation));
      const prior = bounds.get(neighborId) ?? { min: 0, max: maxElevation };
      const next = { min: Math.max(prior.min, min - (south ? drop : 0)), max: Math.min(prior.max, max + (south ? 0 : drop)) };
      if (next.min > next.max) return false;
      if (next.min === prior.min && next.max === prior.max) continue;
      bounds.set(neighborId, next);
      queue.push(neighbor);
    }
  }
  for (const [id, { min, max }] of bounds) {
    const cell = cells.get(id)!;
    const elevation = Math.max(min, Math.min(max, cell.elevation));
    if (!edits.has(id) && elevation !== cell.elevation) edits.set(id, { ...cell, elevation });
  }
  return true;
}

function sharesEdgeOrCorner(a: RidgePoint, b: RidgePoint) {
  const columns = Math.abs(a.column - b.column);
  const rows = Math.abs(a.row - b.row);
  return Math.max(columns, rows) === 1;
}

function hasNearbySlope(at: RidgePoint, find: (at: RidgePoint) => TerrainCell | undefined) {
  return rectangleAround(at, 3, 3).some(neighbor => sharesEdgeOrCorner(at, neighbor) && find(neighbor)?.slope);
}

function buildTerrain(grid: Grid, random: Random, shapeRandom: Random) {
  const focalSites = grid.interior.length ? grid.interior : [{ column: 0, row: 0 }];
  const sites = ranked(focalSites, random);
  const kinds = ['grove', 'scree', 'meadow'] as const;
  const focalRegions: FocalRegion[] = [];
  for (const at of sites) {
    if (focalRegions.some(region => distance(region, at) < 5)) continue;
    const kind = kinds[focalRegions.length % kinds.length];
    focalRegions.push({ ...at, kind, radius: between(random, 3, 8) });
    if (focalRegions.length >= Math.min(5, Math.max(3, Math.floor(grid.interior.length / 28)))) break;
  }
  const elevationAt = terraceProfile(grid, random, shapeRandom);
  const tints = ranked(grassTints, random);
  const cells = new Map<string, TerrainCell>();
  for (const at of grid.points) {
    const elevation = elevationAt(at);
    const region = focalRegions.reduce((closest, next) =>
      distance(at, next) / next.radius < distance(at, closest) / closest.radius ? next : closest);
    const cover = region.kind;
    cells.set(key(at), { ...at, ground: 'grass', openings: 0, elevation, cover, tint: tints[elevation],
      cliff: cover === 'scree' ? 'stone' : 'rock' });
  }
  const features: RidgeFeatureInstance[] = [];
  const reserved = new Set<string>();
  const crossings = Array<number>(maxElevation + 1).fill(0);
  const find = (at: RidgePoint) => cells.get(key(at));
  const withTerraceTint = (cell: TerrainCell) => ({ ...cell, tint: tints[cell.elevation] });
  const preview = (edits: Edits) => (at: RidgePoint) => {
    const cell = edits.get(key(at));
    return cell ? withTerraceTint(cell) : find(at);
  };
  function commit(edits: Edits, additions: RidgeFeatureInstance[] = []) {
    if (!fitTerraceEdits(cells, edits, reserved)) return false;
    const next = preview(edits);
    const footprints = [...features, ...additions];
    const nextCrossings = [...crossings];
    for (const [id, cell] of edits) {
      const previous = cells.get(id);
      if (previous?.slope) nextCrossings[ridgeRampBase(previous)]--;
      if (cell.slope && hasNearbySlope(cell, next)) return false;
      if (cell.slope) nextCrossings[ridgeRampBase(cell)]++;
    }
    if (nextCrossings.some(count => count > maxCrossingsPerTier)) return false;
    if (!ridgeHasCanonicalFill(edits.values(), next, footprints)) return false;
    crossings.splice(0, crossings.length, ...nextCrossings);
    for (const [id, cell] of edits) cells.set(id, withTerraceTint(cell));
    for (const feature of additions) {
      features.push(feature);
      for (const at of feature.reserved) reserved.add(key(at));
    }
    return true;
  }
  return { cells, find, preview, features, reserved, commit, focalRegions, crossings };
}


function rectangleAround(at: RidgePoint, columns: number, rows: number) {
  const area: RidgePoint[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      area.push(plus(at, { column: column - Math.floor(columns / 2), row: row - Math.floor(rows / 2) }));
    }
  }
  return area;
}

function trimCorner(area: RidgePoint[], corner: number) {
  const columns = area.filter(at => at.row === area[0].row).length;
  const start = corner < 2 ? 0 : area.length - columns;
  area.splice(start + (corner === 1 || corner === 2 ? columns - 1 : 0), 1);
}

function stageBroadSurface(board: Board, edits: Edits, ground: 'pond' | 'trail', area: RidgePoint[], elevation: number,
  entrance?: { bank: RidgePoint; direction: RidgeDirection }) {
  const included = new Set(area.map(key));
  for (const at of area) {
    const cell = board.find(at);
    if (!cell || cell.ground !== 'grass' || cell.slope || board.reserved.has(key(at))) return false;
    let openings = 0;
    let corners = 0;
    for (const [index, direction] of ridgeDirections.entries()) {
      const before = ridgeDirections[(index + 3) % 4];
      const side = near(at, direction);
      const prior = near(at, before);
      const corner = near(side, before);
      if (included.has(key(side)) || (entrance && key(entrance.bank) === key(at) && entrance.direction === direction)) {
        openings |= ridgeOpening(direction);
      }
      if (![side, prior, corner].every(point => included.has(key(point)))) corners |= ridgeOpening(direction);
    }
    edits.set(key(at), { ...cell, ground, elevation, openings,
      ...(ground === 'pond' ? { shoreCorners: corners } : { pathCorners: corners }) });
  }
  return true;
}

function placePond(grid: Grid, board: Board, random: Random, outlines: Random): Waterway | undefined {
  const columns = between(random, 2, grid.width >= 1280 ? 6 : 4);
  const rows = between(random, 2, grid.height >= 720 ? 5 : 4);
  const shape = outlines();
  const sites = ranked(grid.interior, random, at => 0.25 * (2 - board.find(at)!.elevation));
  for (const at of sites.slice(0, 32)) {
    const extent = shape < 0.12 ? [1, 1] as const : shape < 0.55 ? [Math.max(3, columns), Math.max(3, rows)] as const
      : [columns, rows] as const;
    const basin = rectangleAround(at, ...extent);
    if (shape >= 0.12 && shape < 0.35) trimCorner(basin, between(outlines, 0, 3));
    const direction = ridgeDirections[between(outlines, 0, 3)];
    const basinKeys = new Set(basin.map(key));
    let bank = at;
    while (basinKeys.has(key(near(bank, direction)))) bank = near(bank, direction);
    const inlet = shape >= 0.35 && shape < 0.55 ? near(bank, direction) : undefined;
    const footprint = inlet ? [...basin, inlet] : basin;
    if (footprint.some(cell => !grid.inFrame(cell, 0, 80, 60))) continue;
    const edits: Edits = new Map();
    if (!stageBroadSurface(board, edits, 'pond', basin, 0, inlet ? { bank, direction } : undefined)) continue;
    if (inlet) {
      const cell = board.find(inlet);
      if (!cell || edits.has(key(inlet))) continue;
      edits.set(key(inlet), { ...cell, ground: 'pond', elevation: 0, openings: ridgeOpening(ridgeOpposite(direction)) });
    }
    if (board.commit(edits)) return { kind: 'pond', basin: footprint };
  }
}

function addTributaries(grid: Grid, board: Board, waterway: Extract<Waterway, { kind: 'creek' }>, random: Random) {
  if (random() > 0.48) return;
  for (const at of ranked(waterway.course, random).slice(0, 20)) {
    const cell = board.find(at)!;
    if (cell.elevation !== 0 || !grid.inFrame(at, 0, 95) || board.reserved.has(key(at))) continue;
    const tributaries: RidgePoint[][] = [];
    let openings = cell.openings;
    const edits: Edits = new Map();
    const count = between(random, 1, 2);
    for (const direction of ranked(ridgeDirections, random)) {
      if (openings & ridgeOpening(direction)) continue;
      const arm = [near(at, direction)];
      if (random() < 0.6) {
        const exits = ridgeDirections.filter(exit => exit !== ridgeOpposite(direction));
        arm.push(near(arm[0], exits[between(random, 0, exits.length - 1)]));
      }
      if (arm.some(at => board.find(at)?.ground !== 'grass' || board.reserved.has(key(at)) ||
          edits.has(key(at)) || !grid.inFrame(at, 0, 75))) continue;
      for (const [index, site] of arm.entries()) {
        const back = ridgeOpening(directionTo(site, index ? arm[index - 1] : at));
        const forward = arm[index + 1] ? ridgeOpening(directionTo(site, arm[index + 1])) : 0;
        edits.set(key(site), { ...board.find(site)!, ground: 'river', elevation: 0,
          openings: back | forward });
      }
      openings |= ridgeOpening(direction);
      tributaries.push([...arm.reverse(), at]);
      if (tributaries.length === count) break;
    }
    if (!tributaries.length) continue;
    edits.set(key(at), { ...cell, openings });
    if (board.commit(edits)) { waterway.tributaries = tributaries; return; }
  }
}

function traceCreek(grid: Grid, board: Board, start: RidgePoint, random: Random) {
  let at = start;
  let heading: 'SE' | 'SW' = random() < 0.5 ? 'SE' : 'SW';
  let run = between(random, 4, 8);
  const corridor = grid.width / 2 - 90;
  const course = [start];
  while (true) {
    const x = projectRidge(at).x;
    if (Math.abs(x) >= corridor && corridor > 64) {
      heading = x > 0 ? 'SW' : 'SE';
      run = between(random, 3, 6);
    } else if (run <= 0) {
      heading = heading === 'SE' ? 'SW' : 'SE';
      run = between(random, 4, 8);
    }
    const next = near(at, heading);
    if (!board.find(next)) return { course, outlet: heading };
    course.push(next);
    at = next;
    run -= 1;
  }
}

function creekEdits(board: Board, course: RidgePoint[], outlet: RidgeDirection, drops: ReadonlySet<number>) {
  const edits: Edits = new Map();
  let elevation = drops.size;
  for (const [index, at] of course.entries()) {
    const before = index ? ridgeOpening(directionTo(at, course[index - 1])) : 0;
    const after = ridgeOpening(course[index + 1] ? directionTo(at, course[index + 1]) : outlet);
    edits.set(key(at), { ...board.find(at)!, ground: 'river', openings: before | after, elevation });
    if (drops.has(index)) elevation -= 1;
  }
  return edits;
}

function placeCreek(grid: Grid, board: Board, random: Random, cascadeLimit: number): Waterway | undefined {
  const springBand = grid.interior.filter(at => {
    const { y } = projectRidge(at);
    return y >= -grid.height * 0.3 && y <= grid.height * (cascadeLimit ? 0.02 : 0.35);
  });
  const springs = ranked(springBand, random, at => -0.5 * Math.abs(board.find(at)!.elevation - cascadeLimit));
  for (const start of springs.slice(0, 8)) {
    const { course, outlet } = traceCreek(grid, board, start, random);
    const sites = course.flatMap((at, index) => {
      if (index < 2 || index + 2 >= course.length) return [];
      const direction = directionTo(at, course[index + 1]);
      if (directionTo(course[index - 1], at) !== direction ||
          directionTo(course[index + 1], course[index + 2]) !== direction) return [];
      return [{ index, at, direction }];
    });
    const chosen: typeof sites = [];
    if (cascadeLimit > 0) {
      const framedSites = sites.filter(({ at }) => grid.inFrame(at, 0, 125, 105));
      for (const site of ranked(framedSites, random, ({ at, direction }) =>
        0.4 * (board.find(at)!.elevation - board.find(near(at, direction))!.elevation))) {
        if (chosen.some(other => Math.abs(other.index - site.index) < 4)) continue;
        chosen.push(site);
        if (chosen.length === cascadeLimit) break;
      }
    }
    // A rejected drop does not invalidate the creek: try fewer drops, then the same flat course.
    while (true) {
      const edits = creekEdits(board, course, outlet, new Set(chosen.map(({ index }) => index)));
      const find = board.preview(edits);
      const cascades = chosen.flatMap(({ at, direction }) => {
        const recipe = ridgeModules.cascade.find(module => module.orientation === direction)!;
        const feature = fitRidgeModule(recipe, at, find, board.reserved);
        return feature && feature.placements.every(sprite => grid.inFrame(sprite, sprite.elevation, 95, 85)) &&
          grid.inFrame(at, find(at)!.elevation, 80, 70) ? [feature] : [];
      });
      if (cascades.length === chosen.length && board.commit(edits, cascades)) return { kind: 'creek', course, outlet };
      if (!chosen.length) break;
      chosen.pop();
    }
  }
}

function featureLimit(grid: Grid, feature: RidgeFeature, random: Random) {
  const max = grid.framing.scale < 0.5 || grid.interior.length < 35 ? 1 :
    grid.framing.scale < 0.7 || grid.interior.length < 95 ? 2 : 3;
  return between(random, 0, feature === 'bridge' ? Math.min(2, max) : max);
}

type TrailStep = RidgePoint & { slope?: RidgeDirection };

function stageTrail(board: Board, edits: Edits, route: TrailStep[]) {
  for (const [index, at] of route.entries()) {
    const cell = edits.get(key(at)) ?? board.find(at)!;
    let openings = cell.openings;
    let trailEnds = cell.trailEnds ?? 0;
    for (const neighbor of [route[index - 1], route[index + 1]]) {
      if (!neighbor) continue;
      const edge = ridgeOpening(directionTo(at, neighbor));
      openings |= edge;
      if (neighbor.slope) trailEnds |= edge;
    }
    edits.set(key(at), { ...cell, ground: 'trail', openings, slope: at.slope ?? cell.slope,
      ...(trailEnds ? { trailEnds } : {}),
    });
  }
}

function trailApproach(grid: Grid, board: Board, start: RidgePoint, blocked: ReadonlySet<string>,
  directions: RidgeDirection[], goal: (cell: TerrainCell) => boolean) {
  function walkable(at: RidgePoint) {
    const cell = board.find(at);
    if (cell && !cell.slope && !blocked.has(key(at)) && !board.reserved.has(key(at)) &&
        grid.inFrame(at, cell.elevation, 32, 40) && (cell.ground === 'grass' || cell.ground === 'trail')) return cell;
  }

  const first = walkable(start);
  if (!first) return;
  const maxLength = 16;
  const maxLandings = 256;
  const queue: { landing: TerrainCell; route: TrailStep[] }[] = [{ landing: first, route: [start] }];
  const seen = new Set([key(start)]);
  function enqueue(landing: TerrainCell, route: TrailStep[], ramp?: TrailStep) {
    const id = key(landing);
    if (queue.length >= maxLandings || route.length + (ramp ? 2 : 1) > maxLength || seen.has(id) ||
        route.some(step => key(step) === id)) return;
    seen.add(id);
    queue.push({ landing, route: ramp ? [...route, ramp, point(landing)] : [...route, point(landing)] });
  }

  for (const { landing, route } of queue) {
    if (goal(landing)) return route;
    if (route.length >= maxLength) continue;
    for (const direction of directions) {
      const next = walkable(near(landing, direction));
      if (!next) continue;
      if (next.elevation === landing.elevation) enqueue(next, route);

      // A ramp occupies the lower cell and meets a flat trail landing at each end.
      if (next.ground !== 'grass' || hasNearbySlope(next, board.find) ||
          route.some(step => key(step) === key(next) || (step.slope && sharesEdgeOrCorner(step, next)))) continue;
      if (board.crossings[next.elevation] + route.filter(step => step.slope &&
          board.find(step)?.elevation === next.elevation).length >= maxCrossingsPerTier) continue;
      const far = walkable(near(next, direction));
      if (!far || Math.abs(landing.elevation - far.elevation) !== 1 ||
          next.elevation !== Math.min(landing.elevation, far.elevation)) continue;
      const downhill = landing.elevation > far.elevation ? direction : ridgeOpposite(direction);
      enqueue(far, route, { ...point(next), slope: downhill });
    }
  }
}

function tryLandmark(grid: Grid, board: Board, recipe: RidgeModule, at: RidgePoint, directions: RidgeDirection[],
  trailExists: boolean) {
  const elevation = board.find(at)!.elevation;
  const footprint = recipe.footprint.map(requirement => ({ requirement, site: plus(at, requirement) }));
  if (board.features.some(feature => distance(feature.origin, at) < 4)) return false;
  const blocked = new Set<string>();
  const edits: Edits = new Map();
  for (const { requirement, site } of footprint) {
    const cell = board.find(site);
    const ground = requirement.crossing ? 'river' : 'grass';
    if (cell?.ground !== ground || cell.slope || cell.elevation !== elevation || board.reserved.has(key(site)) ||
        !grid.inFrame(site, cell.elevation, 85, 85) || (requirement.crossing && cell.openings !== requirement.openings)) return false;
    blocked.add(key(site));
    edits.set(key(site), { ...cell, ground: requirement.ground, openings: requirement.openings, crossing: requirement.crossing });
  }
  const ports = recipe.connections.filter(port => port.medium === 'trail').map(port => {
    const bank = plus(at, port);
    return { bank, outside: near(bank, port.direction) };
  });
  if (ports.some(({ outside }) => board.find(outside)?.elevation !== elevation)) return false;
  // A bridge may meet the network on either bank. Reserve its footprint during pathfinding.
  const goal = (cell: TerrainCell) => !trailExists || cell.ground === 'trail';
  const paths = ports.map(port => trailApproach(grid, board, port.outside, blocked, directions, goal));
  const joined = paths.findIndex(path => path !== undefined);
  if (joined < 0) return false;
  for (const [index, port] of ports.entries()) {
    const route = index === joined ? paths[index] : trailApproach(grid, board, port.outside, blocked, directions, () => true);
    if (!route) return false;
    stageTrail(board, edits, [port.bank, ...route]);
  }
  const feature = fitRidgeModule(recipe, at, board.preview(edits), board.reserved);
  return !!feature && board.commit(edits, [feature]);
}

function placeLandmarks(grid: Grid, board: Board, random: Random, feature: 'bridge' | 'camp', limit: number) {
  if (!limit) return;
  const ground = feature === 'bridge' ? 'river' : 'grass';
  const candidates = grid.points.flatMap(at => {
    const cell = board.find(at)!;
    if (cell.ground !== ground || !grid.inFrame(at, cell.elevation, 85)) return [];
    return ridgeModules[feature].map(recipe => ({ at, recipe }));
  });
  let trailExists = [...board.cells.values()].some(cell => cell.ground === 'trail');
  const directions = ranked(ridgeDirections, random);
  let placed = 0;
  for (const { at, recipe } of ranked(candidates, random).slice(0, 160)) {
    if (!tryLandmark(grid, board, recipe, at, directions, trailExists)) continue;
    trailExists = true;
    if (++placed === limit) break;
  }
}

function extendTrail(grid: Grid, board: Board, random: Random) {
  const trail = [...board.cells.values()].filter(cell => cell.ground === 'trail');
  const directions = ranked(ridgeDirections, random);
  const sites = grid.points.filter(at => {
    const cell = board.find(at)!;
    return cell.ground === 'grass' && grid.inFrame(at, cell.elevation, 75, 65);
  });
  for (const start of ranked(sites, random).slice(0, 32)) {
    const goal = (cell: TerrainCell) => trail.length ? cell.ground === 'trail' : distance(start, cell) >= 6;
    const route = trailApproach(grid, board, start, board.reserved, directions, goal);
    if (!route || route.length < 4) continue;
    const edits: Edits = new Map();
    stageTrail(board, edits, route);
    if (board.commit(edits)) return;
  }
}

function placeTrailClearing(grid: Grid, board: Board, random: Random) {
  const shape = random();
  if (shape > 0.52) return;
  const sites = [...board.cells.values()].filter(cell => !cell.slope && !cell.trailEnds && !board.reserved.has(key(cell)) &&
    (shape < 0.1 ? cell.ground === 'grass' : cell.ground === 'trail'));
  for (const trail of ranked(sites, random).slice(0, 48)) {
    for (const direction of ranked(ridgeDirections, random)) {
      const bank = near(trail, direction);
      const area = shape < 0.1 ? [trail] : rectangleAround(near(bank, direction), 3, 3);
      if (shape > 0.28) trimCorner(area, between(random, 0, 3));
      if (area.some(at => !grid.inFrame(at, trail.elevation, 80) ||
          Math.abs((board.find(at)?.elevation ?? Infinity) - trail.elevation) > 1)) continue;
      const edits: Edits = new Map();
      const entrance = shape < 0.1 ? undefined : { bank, direction: ridgeOpposite(direction) };
      if (!stageBroadSurface(board, edits, 'trail', area, trail.elevation, entrance)) continue;
      if (entrance) edits.set(key(trail), { ...trail, openings: trail.openings | ridgeOpening(direction) });
      if (board.commit(edits)) return;
    }
  }
}

function addTerrainRamps(grid: Grid, board: Board, random: Random) {
  for (const at of ranked(grid.interior, random)) {
    const cell = board.find(at)!;
    if (board.crossings[cell.elevation] || cell.ground !== 'grass' || cell.slope || board.reserved.has(key(at)) ||
        !grid.inFrame(at, cell.elevation, 90, 105) || hasNearbySlope(at, board.find)) continue;
    for (const downhill of ranked(downhillDirections, random)) {
      const low = board.find(near(at, downhill));
      const high = board.find(near(at, ridgeOpposite(downhill)));
      if (low?.ground !== 'grass' || low.elevation !== cell.elevation || high?.ground !== 'grass' ||
          high.elevation !== cell.elevation + 1) continue;
      if (board.commit(new Map([[key(at), { ...cell, slope: downhill }]]))) break;
    }
  }
}

function addRecessedRamp(grid: Grid, board: Board, random: Random) {
  for (const at of ranked(grid.interior, random)) {
    const cell = board.find(at)!;
    const base = cell.elevation - 1;
    if (base < 0 || board.crossings[base] >= maxCrossingsPerTier || cell.ground !== 'grass' || cell.slope ||
        board.reserved.has(key(at)) || !grid.inFrame(at, base, 70, 115) || hasNearbySlope(at, board.find)) continue;
    for (const downhill of ranked(downhillDirections, random)) {
      const fits = ridgeDirections.every(direction => {
        const landing = board.find(near(at, direction));
        const elevation = direction === downhill ? base : cell.elevation;
        return landing?.ground === 'grass' && !landing.slope && landing.elevation === elevation && !board.reserved.has(key(landing));
      });
      if (fits && board.commit(new Map([[key(at), { ...cell, slope: downhill, recessedRamp: true }]]))) return;
    }
  }
}

function prepareInsideStair(grid: Grid, board: Board, random: Random) {
  if (random() >= 0.32) return false;
  for (const at of ranked(grid.interior, random)) {
    const landing = board.find(at)!;
    const low = landing.elevation;
    const upper = [board.find(near(at, 'NW')), board.find(near(at, 'NE'))];
    if (landing.ground !== 'grass' || landing.slope || !grid.inFrame(at, low, 70, 115) ||
        !upper.every(cell => cell?.ground === 'grass' && !cell.slope && cell.elevation === low + 1)) continue;

    // Extend each arm of an existing inside corner by at most one grass tile.
    const shoulders = [near(near(at, 'NW'), 'SW'), near(near(at, 'NE'), 'SE')];
    const edits: Edits = new Map();
    for (const shoulder of shoulders) {
      const cell = board.find(shoulder);
      if (cell?.ground !== 'grass' || cell.elevation !== low || cell.slope || board.reserved.has(key(cell)) ||
          hasNearbySlope(cell, board.find)) continue;
      const risesIntoTerrace = (['NE', 'NW'] as const).every(direction =>
        board.find(near(cell, direction))?.elevation === low + 1);
      const meetsLowerLanding = downhillDirections.every(direction => board.find(near(cell, direction))?.elevation === low);
      if (risesIntoTerrace && meetsLowerLanding) edits.set(key(cell), { ...cell, elevation: low + 1 });
    }
    if (!edits.size) continue;
    const find = (point: RidgePoint) => edits.get(key(point)) ?? board.find(point);
    const patch = rectangleAround(at, 7, 7).flatMap(point => find(point) ?? []);
    const fitted = placeRidgeCliffArtwork(patch, find, board.reserved, () => 1, grid.inFrame, () => 0);
    if (fitted.some(art => key(art) === key(at) && art.frame.startsWith('cliff_stepsCornerInner_')) &&
        board.commit(edits)) return true;
  }
  return false;
}

function collectEffects(grid: Grid, board: Board, waterway?: Waterway): RidgeEffectAnchor[] {
  const effects: RidgeEffectAnchor[] = [];
  for (const cell of board.cells.values()) {
    if ((cell.ground === 'river' || cell.ground === 'pond') && !board.reserved.has(key(cell)) &&
        grid.inFrame(cell, cell.elevation, 30)) {
      effects.push({ ...point(cell), elevation: cell.elevation, kind: 'water', layer: 'terrain' });
    }
  }
  for (const feature of board.features) {
    if (feature.feature !== 'cascade') continue;
    const [face] = feature.placements;
    effects.push({ ...point(face), elevation: face.elevation, kind: 'cascade', layer: 'cascade' });
  }
  if (!waterway) {
    for (const region of board.focalRegions) {
      const elevation = board.find(region)!.elevation;
      if (grid.inFrame(region, elevation, 32)) {
        effects.push({ ...point(region), elevation, kind: 'leaves', layer: 'terrain' });
      }
    }
  }
  return effects;
}

export function generateNatureTrails(viewport: Size, seed: number, options?: RidgeTransitionOptions): RidgeLayout {
  const random = seededRandom(seed);
  const outlineRandom = seededRandom((seed ^ 0x6a09e667) >>> 0);
  const grid = buildGrid(viewport);
  const board = buildTerrain(grid, random, seededRandom((seed ^ 0x510e527f) >>> 0));
  const waterBias = random();
  const cascadeLimit = featureLimit(grid, 'cascade', random);
  const waterway = waterBias < 0.25 ? undefined : waterBias < 0.43
    ? placePond(grid, board, random, outlineRandom) : placeCreek(grid, board, random, cascadeLimit);
  placeLandmarks(grid, board, random, 'bridge', featureLimit(grid, 'bridge', random));
  extendTrail(grid, board, random);
  placeLandmarks(grid, board, random, 'camp', featureLimit(grid, 'camp', random));
  if (waterway?.kind === 'creek') addTributaries(grid, board, waterway, outlineRandom);
  placeTrailClearing(grid, board, outlineRandom);
  addTerrainRamps(grid, board, random);
  addRecessedRamp(grid, board, seededRandom((seed ^ 0x1f83d9ab) >>> 0));
  const stairRandom = seededRandom((seed ^ 0xa54ff53a) >>> 0);
  const stairShelf = prepareInsideStair(grid, board, stairRandom);

  const cells = [...board.cells.values()];
  const transitions = solveRidgeTransitions(cells, board.reserved, (seed ^ 0x85ebca6b) >>> 0, options);
  const terrain = cells.flatMap((cell, index) => ridgeTerrainPlacements(point(cell), cell, transitions.tiles[index]));
  const pondFrames = new Map(cells.flatMap((cell, index) => cell.ground === 'pond'
    ? [[key(cell), transitions.tiles[index].frame] as const] : []));
  const steppedRidge = seededRandom((seed ^ 0x54a3f73b) >>> 0)() < 0.5;
  const ledges = placeRidgeCliffArtwork(cells, board.find, board.reserved, seededRandom((seed ^ 0x3c6ef372) >>> 0),
    grid.inFrame, stairShelf ? () => 0 : stairRandom, steppedRidge);
  const landmarkRandom = seededRandom((seed ^ 0xc2b2ae35) >>> 0);
  const features = board.features.map(feature => varyRidgeModuleArtwork(feature, landmarkRandom));
  const structures = features.flatMap(feature => feature.placements);
  const decorationExclusions = new Set(board.reserved);
  for (const ledge of ledges) {
    if (/^cliff_(?:cornerLarge|steps)/.test(ledge.frame)) decorationExclusions.add(key(ledge));
  }
  const moss = placeRidgeCliffMoss(ledges, decorationExclusions, seededRandom((seed ^ 0xbb67ae85) >>> 0));
  const props = placeRidgeDecorations(cells, decorationExclusions, seededRandom((seed ^ 0x9e3779b9) >>> 0), grid.inFrame, pondFrames);
  const placements = orderRidgeArtwork([...terrain, ...ledges, ...moss, ...structures, ...props]);
  return {
    framing: grid.framing, transitionStatus: transitions.status, cells, placements, features,
    effects: collectEffects(grid, board, waterway), focalRegions: board.focalRegions, waterway,
  };
}
