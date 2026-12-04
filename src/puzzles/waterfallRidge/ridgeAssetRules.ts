import { ridgeFrameAnchors } from './assets/ridgeFrameAnchors.ts';
import { ridgeDirections, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeStep } from './ridgeModules.ts';
import type { RidgeCell, RidgeDirection, RidgePlacement, RidgePoint } from './ridgeModules.ts';

type DecorationCell = RidgePoint & RidgeCell & { cover: 'grove' | 'scree' | 'meadow' };
type Random = () => number;
type InFrame = (at: RidgePoint, elevation?: number, marginX?: number, marginY?: number) => boolean;
type Frame = keyof typeof ridgeFrameAnchors;
type FenceFrame = Extract<Frame, `fence_${string}`>;
type FenceStyle = FenceFrame extends `fence_${infer Style}_${RidgeDirection}` ? Style : never;
type FencePiece = RidgePlacement & { frame: FenceFrame };
type Choice = { frames: readonly Frame[]; weight: number; spaced?: boolean; vegetation?: boolean };

const inventory = Object.keys(ridgeFrameAnchors) as Frame[];
const frames = (pattern: RegExp) => inventory.filter(frame => pattern.test(frame));

const flowersAndBrush = frames(/^(?:flower|grass|plant)_/);
const forestFloor = frames(/^(?:log|mushroom|stump)(?:_|$)/);
const canopy = frames(/^tree_(?!palm)/);
const palms = frames(/^tree_palm/);
const looseStone = frames(/^(?:rock|stone)_/);
const cacti = frames(/^cactus_/);
const tilledSoil = frames(/^crops_dirt/);
const crops = frames(/^(?:crop_|crops_(?:bamboo|corn|leafs|wheat))/);
const fences = inventory.filter((frame): frame is FenceFrame => frame.startsWith('fence_'));
const steppingStones = frames(/^path_/);
const waymarkers = frames(/^(?:pot|sign)_/);
const statues = frames(/^statue_(?!block_)/);
const lilies = frames(/^lily_/);
const canoes = frames(/^canoe_(?:NE|SE|SW|NW)$/);
const paddles = frames(/^canoe_paddle_/);
const mossOnFace: Record<RidgeDirection, Frame> = {
  NE: 'hanging_moss_NW', SE: 'hanging_moss_SW', SW: 'hanging_moss_SE', NW: 'hanging_moss_NE',
};
const openPond = ridgeDirections.reduce((mask, direction) => mask | ridgeOpening(direction), 0);
const key = ridgePointKey;

function neighbor(at: RidgePoint, direction: RidgeDirection): RidgePoint {
  const step = ridgeStep(direction);
  return { column: at.column + step.column, row: at.row + step.row };
}

function surroundings(at: RidgePoint) {
  return [-1, 0, 1].flatMap(row => [-1, 0, 1].flatMap(column => row || column
    ? [{ column: at.column + column, row: at.row + row }] : []));
}

function isWater(cell: RidgeCell | undefined) {
  return cell?.ground === 'river' || cell?.ground === 'pond';
}

function isFlatGrass(cell: RidgeCell | undefined, elevation: number) {
  return cell?.ground === 'grass' && !cell.slope && cell.elevation === elevation;
}

type EdgeNeighbors = ReadonlyMap<RidgeDirection, DecorationCell | undefined>;

function waterChoices(cell: DecorationCell, edges: EdgeNeighbors): Choice[] {
  if (cell.ground === 'pond') {
    const choices: Choice[] = [{ frames: lilies, weight: 6 }];
    if (cell.openings === openPond && (cell.shoreCorners ?? 0) === 0) choices.push({ frames: canoes, weight: 3, spaced: true });
    return choices;
  }
  const headings = ridgeDirections.filter(direction => {
    const opposite = ridgeOpposite(direction);
    const axis = ridgeOpening(direction) | ridgeOpening(opposite);
    const next = edges.get(direction);
    return cell.openings === axis && next?.ground === 'river' && !next.crossing &&
      next.elevation === cell.elevation && (next.openings & ridgeOpening(opposite));
  });
  if (headings.length !== 2) return [];
  return [{ frames: canoes.filter(frame => headings.some(heading => frame.endsWith(`_${heading}`))), weight: 1, spaced: true }];
}

function landChoices(cell: DecorationCell, edges: EdgeNeighbors, clearing: boolean): Choice[] {
  const nearby = [...edges.values()];
  const shore = nearby.some(next => isWater(next) && next?.elevation === cell.elevation);
  const trailSide = nearby.some(next => next?.ground === 'trail' && !next.slope && next.elevation === cell.elevation);
  const choices: Choice[] = [{ frames: flowersAndBrush, weight: cell.cover === 'meadow' ? 10 : 5, vegetation: true }];
  if (shore) choices.push({ frames: paddles, weight: 1 },
    { frames: palms, weight: 4, spaced: true, vegetation: true });
  if (trailSide) choices.push({ frames: waymarkers, weight: 3 });
  const moss = ridgeDirections.filter(direction => {
    const next = edges.get(direction);
    return next?.ground === 'grass' && !next.slope && next.elevation === cell.elevation - 1;
  }).map(direction => mossOnFace[direction]);
  if (moss.length) choices.push({ frames: moss, weight: 3 });

  switch (cell.cover) {
    case 'grove':
      choices.push({ frames: forestFloor, weight: 4, vegetation: true });
      break;
    case 'scree':
      choices.push({ frames: looseStone, weight: 10 }, { frames: cacti, weight: 2, vegetation: true });
      if (clearing) choices.push({ frames: statues, weight: 4, spaced: true });
      break;
    case 'meadow':
      if (clearing) choices.push({ frames: tilledSoil, weight: 2 }, { frames: crops, weight: 5 },
        { frames: steppingStones, weight: 3 });
      break;
  }
  return choices;
}

function shuffled<T>(items: readonly T[], random: Random) {
  const result = [...items];
  for (let end = result.length - 1; end > 0; end -= 1) {
    const pick = Math.floor(random() * (end + 1));
    [result[end], result[pick]] = [result[pick], result[end]];
  }
  return result;
}

function pickChoice(choices: readonly Choice[], random: Random) {
  let roll = random() * choices.reduce((total, choice) => total + choice.weight, 0);
  return choices.find(choice => (roll -= choice.weight) < 0);
}

function fitsFrame(cell: DecorationCell, frame: Frame, inFrame: InFrame) {
  const { x, y, width, height } = ridgeFrameAnchors[frame];
  return inFrame(cell, cell.elevation, Math.max(x, width - x), Math.max(y, height - y));
}

// To continue through a vertex, place the next piece on the tile across that vertex.
const acrossVertex = {
  north: { column: -1, row: -1 }, east: { column: 1, row: -1 },
  south: { column: 1, row: 1 }, west: { column: -1, row: 1 },
};
const edgeVertices = {
  NE: ['north', 'east'], SE: ['east', 'south'], SW: ['south', 'west'], NW: ['west', 'north'],
} as const;

function fenceRun(center: DecorationCell, frame: FenceFrame): FencePiece[] {
  const [, style, direction] = frame.split('_') as ['fence', FenceStyle, RidgeDirection];
  const [leading, trailing] = edgeVertices[direction];
  const opposite = ridgeOpposite(direction);
  const piece = (at: RidgePoint, art: FenceFrame): FencePiece => ({
    column: at.column, row: at.row, elevation: center.elevation, layer: 'prop', frame: art,
  });
  const extend = (vertex: keyof typeof acrossVertex, art: FenceFrame) => {
    const offset = acrossVertex[vertex];
    return piece({ column: center.column + offset.column, row: center.row + offset.row }, art);
  };
  const middle = piece(center, frame);
  if (style.startsWith('bend') || style.startsWith('simpleDiagonal')) {
    const [start, end] = direction === 'NE' || direction === 'SW' ? ['north', 'south'] as const : ['west', 'east'] as const;
    return [extend(start, frame), middle, extend(end, frame)];
  }
  if (style === 'corner') {
    const nextEdge = ridgeDirections[(ridgeDirections.indexOf(direction) + 1) % ridgeDirections.length];
    const [, end] = edgeVertices[nextEdge];
    return [extend(leading, `fence_simple_${opposite}`), middle, extend(end, `fence_simple_${ridgeOpposite(nextEdge)}`)];
  }
  const continuation: FenceFrame = `fence_${style === 'gate' ? 'simple' : style}_${opposite}`;
  return [extend(leading, continuation), middle, extend(trailing, continuation)];
}

function placeFenceRuns(sites: readonly DecorationCell[], board: ReadonlyMap<string, DecorationCell>,
  reserved: ReadonlySet<string>, occupied: Set<string>, random: Random, inFrame: InFrame): RidgePlacement[] {
  const placements: RidgePlacement[] = [];
  const fenced = new Set<string>();
  for (const center of sites) {
    if (center.cover !== 'meadow' || !isFlatGrass(center, center.elevation) || occupied.has(key(center)) ||
        reserved.has(key(center)) || !inFrame(center, center.elevation) || random() >= 0.075) continue;
    const frame = fences[Math.floor(random() * fences.length)];
    const run = fenceRun(center, frame);
    const fits = run.every(piece => {
      const cell = board.get(key(piece));
      return cell && isFlatGrass(cell, center.elevation) && !occupied.has(key(piece)) && !reserved.has(key(piece)) &&
        fitsFrame(cell, piece.frame, inFrame) && surroundings(cell).every(at =>
          !fenced.has(key(at)) && !reserved.has(key(at)) && isFlatGrass(board.get(key(at)), center.elevation));
    });
    if (!fits) continue;
    for (const piece of run) {
      occupied.add(key(piece));
      fenced.add(key(piece));
      placements.push(piece);
    }
  }
  return placements;
}

function understoryPatches(sites: readonly DecorationCell[], board: ReadonlyMap<string, DecorationCell>,
  reserved: ReadonlySet<string>, random: Random, inFrame: InFrame) {
  const habitats = new Map<string, DecorationCell[]>();
  for (const cell of sites) {
    if (!isFlatGrass(cell, cell.elevation) || reserved.has(key(cell)) || !inFrame(cell, cell.elevation)) continue;
    const habitat = `${cell.cover}:${cell.elevation}`;
    const members = habitats.get(habitat);
    if (members) members.push(cell);
    else habitats.set(habitat, [cell]);
  }

  const chances = new Map<string, number>();
  for (const members of habitats.values()) {
    const centers: DecorationCell[] = [];
    const patchCount = Math.ceil(members.length / 60);
    for (const center of members) {
      if (centers.some(other => Math.max(Math.abs(center.column - other.column), Math.abs(center.row - other.row)) < 5)) continue;
      centers.push(center);
      const radius = random() < 0.75 ? 3 : 4;
      for (let row = -radius; row <= radius; row++) {
        for (let column = -radius; column <= radius; column++) {
          const distance = Math.max(Math.abs(row), Math.abs(column));
          if (Math.abs(row) + Math.abs(column) > radius + 1) continue;
          const site = key({ column: center.column + column, row: center.row + row });
          const cell = board.get(site);
          if (cell?.cover !== center.cover || !isFlatGrass(cell, center.elevation)) continue;
          const chance = 0.98 - distance * 0.065;
          chances.set(site, Math.max(chance, chances.get(site) ?? 0));
        }
      }
      if (centers.length >= patchCount) break;
    }
  }
  return chances;
}

function placeCanopy(sites: readonly DecorationCell[], board: ReadonlyMap<string, DecorationCell>,
  reserved: ReadonlySet<string>, random: Random, inFrame: InFrame): RidgePlacement[] {
  const groveSites = sites.filter(cell => cell.cover === 'grove' && isFlatGrass(cell, cell.elevation) &&
    !reserved.has(key(cell)) && inFrame(cell, cell.elevation) && ridgeDirections.every(direction => {
      const at = neighbor(cell, direction);
      const next = board.get(key(at));
      return !reserved.has(key(at)) && !next?.slope && (!next || next.elevation !== cell.elevation || next.ground === 'grass');
    }));
  const distance = (a: RidgePoint, b: RidgePoint) => Math.abs(a.column - b.column) + Math.abs(a.row - b.row);
  const density = 0.35 + random() * 0.6;
  const clutches: { center: DecorationCell; radius: number }[] = [];
  for (const center of groveSites) {
    if (clutches.some(grove => distance(center, grove.center) < grove.radius + 3)) continue;
    clutches.push({ center, radius: 2 + Math.floor(random() * 2) });
    if (clutches.length >= Math.max(1, Math.ceil(groveSites.length / 22))) break;
  }

  const trees: RidgePlacement[] = [];
  const trunks = new Set<string>();
  for (const cell of groveSites) {
    const grove = clutches.find(({ center, radius }) => center.elevation === cell.elevation && distance(cell, center) <= radius);
    const chance = grove ? density * (1 - distance(cell, grove.center) / (2 * grove.radius + 1)) : 0.055;
    if (random() >= chance) continue;
    const neighbors = grove && density >= 0.62 ? ridgeDirections.map(direction => neighbor(cell, direction)) : surroundings(cell);
    if (neighbors.some(at => trunks.has(key(at)))) continue;
    const frame = canopy[Math.floor(random() * canopy.length)];
    if (!fitsFrame(cell, frame, inFrame)) continue;
    trees.push({ column: cell.column, row: cell.row, elevation: cell.elevation, layer: 'prop', frame });
    trunks.add(key(cell));
  }
  return trees;
}

export function placeRidgeDecorations(cells: readonly DecorationCell[], reserved: ReadonlySet<string>,
  random: Random, inFrame: InFrame): RidgePlacement[] {
  const board = new Map(cells.map(cell => [key(cell), cell]));
  const sites = shuffled(cells, random);
  const placements = placeCanopy(sites, board, reserved, random, inFrame);
  const occupied = new Set(placements.map(key));
  placements.push(...placeFenceRuns(sites, board, reserved, occupied, random, inFrame));
  const understory = understoryPatches(sites, board, reserved, random, inFrame);
  const clearance = new Set([...reserved, ...occupied]);
  const density = 0.31 + random() * 0.19;

  for (const cell of sites) {
    const { column, row, elevation } = cell;
    const water = isWater(cell);
    if ((!water && cell.ground !== 'grass') || cell.slope || cell.crossing || clearance.has(key(cell)) ||
        !inFrame(cell, elevation)) continue;
    if (ridgeDirections.some(direction => reserved.has(key(neighbor(cell, direction))))) continue;
    const around = surroundings(cell);
    const edges: EdgeNeighbors = new Map(ridgeDirections.map(direction => [direction, board.get(key(neighbor(cell, direction)))]));
    const clearing = around.every(at => !reserved.has(key(at)) && isFlatGrass(board.get(key(at)), elevation));
    const space = around.every(at => !occupied.has(key(at)) && !reserved.has(key(at)));
    const choices = water ? waterChoices(cell, edges) : landChoices(cell, edges, clearing);
    const choice = pickChoice(choices.filter(option => !option.spaced || space), random);
    if (!choice) continue;
    const chance = water ? (cell.ground === 'pond' ? 0.45 : 0.09) : choice.vegetation
      ? (understory.get(key(cell)) ?? 0.035) : density;
    if (random() >= chance) continue;

    const frame = choice.frames[Math.floor(random() * choice.frames.length)];
    if (!fitsFrame(cell, frame, inFrame)) continue;
    placements.push({ column, row, elevation, layer: 'prop', frame });
    occupied.add(key(cell));
    if (choice.spaced) around.forEach(at => clearance.add(key(at)));
  }
  return placements;
}