import { ridgeFrameAnchors } from './assets/ridgeFrameAnchors.ts';
import { projectRidge, ridgeDirections, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeProjection, ridgeStep } from './ridgeModules.ts';
import type { RidgeCell, RidgeDirection, RidgePlacement, RidgePoint } from './ridgeModules.ts';

type DecorationCell = RidgePoint & RidgeCell & { cover: 'grove' | 'scree' | 'meadow' };
type Random = () => number;
type InFrame = (at: RidgePoint, elevation?: number, marginX?: number, marginY?: number) => boolean;
type Frame = keyof typeof ridgeFrameAnchors;
type FenceFrame = Extract<Frame, `fence_${string}`>;
type FenceStyle = FenceFrame extends `fence_${infer Style}_${RidgeDirection}` ? Style : never;
type FencePiece = RidgePlacement & { frame: FenceFrame };
type Decoration = { frames: readonly Frame[]; spaced?: boolean; chance: number };
type Choice = Omit<Decoration, 'chance'> & { weight: number; chance?: number };

const inventory = Object.keys(ridgeFrameAnchors) as Frame[];
const frames = (pattern: RegExp) => inventory.filter(frame => pattern.test(frame));

function byVariety(frames: readonly Frame[]) {
  const varieties = new Map<string, Frame[]>();
  for (const frame of frames) {
    const variety = frame.replace(/_(?:NE|NW|SE|SW)$/, '');
    const orientations = varieties.get(variety);
    if (orientations) orientations.push(frame);
    else varieties.set(variety, [frame]);
  }
  return [...varieties.values()];
}

const flowersAndBrush = frames(/^(?:flower|grass|plant)_/);
const mushrooms = frames(/^mushroom_/);
const deadwood = frames(/^(?:log|stump)(?:_|$)/);
const canopy = frames(/^tree_(?!palm)/);
const canopyVarieties = byVariety(canopy);
const palms = frames(/^tree_palm/);
const looseStone = frames(/^(?:rock|stone)_/);
const cacti = frames(/^cactus_/);
const landVegetation = /^(?:tree|flower|grass|plant|mushroom|cactus)_/;
const understoryVarieties = {
  meadow: byVariety(flowersAndBrush),
  grove: byVariety([...flowersAndBrush, ...mushrooms]),
  scree: byVariety([...flowersAndBrush, ...cacti]),
};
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
const strayPlantChance = 0.07;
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

function isShore(cell: DecorationCell, neighbors: Iterable<DecorationCell | undefined>) {
  return [...neighbors].some(next => isWater(next) && next?.elevation === cell.elevation);
}

function isFlatGrass(cell: RidgeCell | undefined, elevation: number) {
  return cell?.ground === 'grass' && !cell.slope && !cell.crossing && cell.elevation === elevation;
}

function nearLandmark(cell: DecorationCell, reserved: ReadonlySet<string>) {
  return reserved.has(key(cell)) || ridgeDirections.some(direction => reserved.has(key(neighbor(cell, direction))));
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
  const trailSide = nearby.some(next => next?.ground === 'trail' && !next.slope && next.elevation === cell.elevation);
  const choices: Choice[] = [{ frames: flowersAndBrush, weight: cell.cover === 'meadow' ? 10 : 5, chance: strayPlantChance }];
  if (isShore(cell, nearby)) choices.push({ frames: paddles, weight: 1 },
    { frames: palms, weight: 4, spaced: true });
  if (trailSide) choices.push({ frames: waymarkers, weight: 3 });
  const moss = ridgeDirections.filter(direction => {
    const next = edges.get(direction);
    return next?.ground === 'grass' && !next.slope && next.elevation === cell.elevation - 1;
  }).map(direction => mossOnFace[direction]);
  if (moss.length) choices.push({ frames: moss, weight: 3 });

  switch (cell.cover) {
    case 'grove':
      choices.push({ frames: mushrooms, weight: 2, chance: strayPlantChance }, { frames: deadwood, weight: 2, chance: 0.24 });
      break;
    case 'scree':
      choices.push({ frames: looseStone, weight: 10 }, { frames: cacti, weight: 2, chance: strayPlantChance });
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

function pick<T>(items: readonly T[], random: Random) {
  return items[Math.floor(random() * items.length)];
}

function pickAmbientDecoration(cell: DecorationCell, board: ReadonlyMap<string, DecorationCell>,
  reserved: ReadonlySet<string>, occupied: ReadonlySet<string>, random: Random, density: number): Decoration | undefined {
  const around = surroundings(cell);
  const edges: EdgeNeighbors = new Map(ridgeDirections.map(direction => [direction, board.get(key(neighbor(cell, direction)))]));
  const clearing = around.every(at => !reserved.has(key(at)) && isFlatGrass(board.get(key(at)), cell.elevation));
  const space = around.every(at => !occupied.has(key(at)) && !reserved.has(key(at)));
  const choices = isWater(cell) ? waterChoices(cell, edges) : landChoices(cell, edges, clearing);
  const choice = pickChoice(choices.filter(option => !option.spaced || space), random);
  if (!choice) return;
  const fallbackChance = cell.ground === 'pond' ? 0.45 : cell.ground === 'river' ? 0.09 : density;
  return { ...choice, chance: choice.chance ?? fallbackChance };
}

function fitsFrame(cell: DecorationCell, frame: Frame, inFrame: InFrame, scatter = { x: 0, y: 0, scale: 1 }) {
  const { x, y, width, height } = ridgeFrameAnchors[frame];
  const { scale } = scatter;
  const marginX = Math.max(x * scale - scatter.x, (width - x) * scale + scatter.x);
  const marginY = Math.max(y * scale - scatter.y, (height - y) * scale + scatter.y);
  return inFrame(cell, cell.elevation, marginX, marginY);
}

function vegetationScatter(random: Random, inFrame: InFrame) {
  type Footprint = { x: number; y: number; radius: number; elevation: number; tree: boolean };
  const footprints = new Map<string, Footprint[]>();
  const { halfWidth, halfHeight } = ridgeProjection;
  const groundAspect = halfWidth / halfHeight;

  return (cell: DecorationCell, frame: Frame): RidgePlacement | undefined => {
    const { column, row, elevation } = cell;
    const tree = frame.startsWith('tree_');
    const minimumScale = tree ? 0.76 : 0.64;
    const scale = minimumScale + random() * (1 - minimumScale);
    const radius = Math.max(5, ridgeFrameAnchors[frame].width * scale * 0.25);
    const center = projectRidge(cell);
    const nearby = [cell, ...surroundings(cell)].flatMap(at => footprints.get(key(at)) ?? []);
    for (let attempt = 0; attempt < 16; attempt++) {
      const x = (random() - 0.5) * halfWidth * 2;
      const y = (random() - 0.5) * halfHeight;
      // Inset the full footprint from the diamond's edges, not just the stem or trunk.
      if (Math.abs(x) + Math.abs(y) * groundAspect + radius * Math.SQRT2 > halfWidth - 4) continue;
      const footprint = { x: center.x + x, y: (center.y + y) * groundAspect, radius, elevation, tree };
      const overlaps = nearby.some(other => {
        if (other.elevation !== elevation) return false;
        const spacing = Math.max(radius + other.radius, tree && other.tree ? 54 : 0);
        return Math.hypot(footprint.x - other.x, footprint.y - other.y) < spacing;
      });
      if (overlaps) continue;
      const scatter = { x, y, scale };
      if (!fitsFrame(cell, frame, inFrame, scatter)) continue;
      const site = key(cell);
      const planted = footprints.get(site);
      if (planted) planted.push(footprint);
      else footprints.set(site, [footprint]);
      return { column, row, elevation, layer: 'prop', frame, scatter };
    }
  };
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

function patchFootprint(center: DecorationCell, radius: number, available: ReadonlyMap<string, DecorationCell>) {
  const members = new Map([[key(center), center]]);
  for (const cell of members.values()) {
    for (const direction of ridgeDirections) {
      const at = neighbor(cell, direction);
      const row = Math.abs(at.row - center.row);
      const column = Math.abs(at.column - center.column);
      if (Math.max(row, column) > radius || row + column > radius + 1) continue;
      const site = key(at);
      const next = available.get(site);
      if (next && !members.has(site)) members.set(site, next);
    }
  }
  return members;
}

function understoryPatches(sites: readonly DecorationCell[], board: ReadonlyMap<string, DecorationCell>, occupied: ReadonlySet<string>,
  reserved: ReadonlySet<string>, random: Random, inFrame: InFrame) {
  const habitats = new Map<string, DecorationCell[]>();
  for (const cell of sites) {
    if (!isFlatGrass(cell, cell.elevation) || occupied.has(key(cell)) || nearLandmark(cell, reserved) ||
        !inFrame(cell, cell.elevation)) continue;
    const edgeNeighbors = ridgeDirections.map(direction => board.get(key(neighbor(cell, direction))));
    if (isShore(cell, edgeNeighbors)) continue;
    const habitat = `${cell.cover}:${cell.elevation}`;
    const members = habitats.get(habitat);
    if (members) members.push(cell);
    else habitats.set(habitat, [cell]);
  }

  const patches = new Map<string, Decoration>();
  for (const members of habitats.values()) {
    const available = new Map(members.map(cell => [key(cell), cell]));
    const centers: DecorationCell[] = [];
    const patchCount = Math.ceil(members.length / 60);
    for (const center of members) {
      if (!available.has(key(center))) continue;
      if (centers.some(other => Math.max(Math.abs(center.column - other.column), Math.abs(center.row - other.row)) < 5)) continue;
      const radius = random() < 0.75 ? 3 : 4;
      const footprint = patchFootprint(center, radius, available);
      if (footprint.size < 2) continue;
      centers.push(center);
      const frames = pick(understoryVarieties[center.cover], random);
      for (const [site, cell] of footprint) {
        const distance = Math.max(Math.abs(cell.row - center.row), Math.abs(cell.column - center.column));
        patches.set(site, { frames, chance: 0.98 - distance * 0.055 });
        available.delete(site);
      }
      if (centers.length >= patchCount) break;
    }
  }
  return patches;
}

function placeCanopy(sites: readonly DecorationCell[], board: ReadonlyMap<string, DecorationCell>,
  reserved: ReadonlySet<string>, random: Random, inFrame: InFrame, scatter: ReturnType<typeof vegetationScatter>): RidgePlacement[] {
  const groveSites = sites.filter(cell => cell.cover === 'grove' && isFlatGrass(cell, cell.elevation) &&
    !reserved.has(key(cell)) && inFrame(cell, cell.elevation) && ridgeDirections.every(direction => {
      const at = neighbor(cell, direction);
      const next = board.get(key(at));
      return !reserved.has(key(at)) && !next?.slope && (!next || next.elevation !== cell.elevation || next.ground === 'grass');
    }));
  const distance = (a: RidgePoint, b: RidgePoint) => Math.abs(a.column - b.column) + Math.abs(a.row - b.row);
  const density = 0.35 + random() * 0.6;
  const clutches: { center: DecorationCell; radius: number; frames: readonly Frame[] }[] = [];
  for (const center of groveSites) {
    if (clutches.some(grove => center.elevation === grove.center.elevation && distance(center, grove.center) < grove.radius + 3)) continue;
    clutches.push({ center, radius: 2 + Math.floor(random() * 2), frames: pick(canopyVarieties, random) });
    if (clutches.length >= Math.max(1, Math.ceil(groveSites.length / 22))) break;
  }

  const trees: RidgePlacement[] = [];
  for (const cell of groveSites) {
    const grove = clutches.find(({ center, radius }) => center.elevation === cell.elevation && distance(cell, center) <= radius);
    const chance = grove ? density * (1 - distance(cell, grove.center) / (grove.radius + 1)) : 0.055;
    if (random() >= chance) continue;
    const tree = scatter(cell, pick(grove?.frames ?? canopy, random));
    if (tree) trees.push(tree);
  }
  return trees;
}

export function placeRidgeDecorations(cells: readonly DecorationCell[], reserved: ReadonlySet<string>,
  random: Random, inFrame: InFrame): RidgePlacement[] {
  const board = new Map(cells.map(cell => [key(cell), cell]));
  const sites = shuffled(cells, random);
  const scatter = vegetationScatter(random, inFrame);
  const placements = placeCanopy(sites, board, reserved, random, inFrame, scatter);
  const occupied = new Set(placements.map(key));
  placements.push(...placeFenceRuns(sites, board, reserved, occupied, random, inFrame));
  const understory = understoryPatches(sites, board, occupied, reserved, random, inFrame);
  const clearance = new Set(occupied);
  const density = 0.31 + random() * 0.19;

  for (const cell of sites) {
    const { column, row, elevation } = cell;
    const water = isWater(cell);
    if ((!water && cell.ground !== 'grass') || cell.slope || cell.crossing || clearance.has(key(cell)) ||
        nearLandmark(cell, reserved) || !inFrame(cell, elevation)) continue;
    const patch = understory.get(key(cell));
    const choice = patch ?? pickAmbientDecoration(cell, board, reserved, occupied, random, density);
    if (!choice || random() >= choice.chance) continue;

    const frame = pick(choice.frames, random);
    if (landVegetation.test(frame)) {
      const plant = scatter(cell, frame);
      if (!plant) continue;
      placements.push(plant);
    } else {
      if (!fitsFrame(cell, frame, inFrame)) continue;
      placements.push({ column, row, elevation, layer: 'prop', frame });
    }
    if (patch) {
      const extraPlants = Math.floor(random() * 3);
      for (let index = 0; index < extraPlants; index++) {
        const plant = scatter(cell, pick(patch.frames, random));
        if (plant) placements.push(plant);
      }
    }
    occupied.add(key(cell));
    if (choice.spaced) surroundings(cell).forEach(at => clearance.add(key(at)));
  }
  return placements;
}