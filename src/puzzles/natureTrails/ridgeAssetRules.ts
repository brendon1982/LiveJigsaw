import { ridgeFrameAnchors } from './assets/ridgeFrameAnchors.ts';
import { projectRidge, ridgeCanonicalTile, ridgeDirections, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeProjection, ridgeStep } from './ridgeModules.ts';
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
type PlantMix = { dominant: readonly Frame[]; related: readonly Frame[][]; companions: readonly Frame[][] };
type PlantPatch = { mix: PlantMix; chance: number };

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
const forestPalettes = [
  byVariety(canopy.filter(frame => /^tree_pine/.test(frame))),
  byVariety(canopy.filter(frame => /_fall_/.test(frame))),
  byVariety(canopy.filter(frame => !/^tree_pine|_fall_/.test(frame))),
];
const palms = frames(/^tree_palm/);
const looseStone = frames(/^(?:rock|stone)_/);
const cacti = frames(/^cactus_/);
const landVegetation = /^(?:tree|flower|grass|plant|mushroom|cactus)_/;
const grasses = byVariety(frames(/^grass_/));
const brush = byVariety(frames(/^plant_/));
const wildflowers = byVariety(frames(/^flower_/));
const floweringPatches = ['purple', 'red', 'yellow'].map(color => ({
  related: byVariety(frames(new RegExp(`^flower_${color}`))), companions: grasses,
}));
const greenPatches = [...floweringPatches, { related: wildflowers, companions: grasses },
  { related: grasses, companions: brush }, { related: brush, companions: grasses }];
const understoryPalettes = {
  meadow: greenPatches,
  grove: [...greenPatches, ...['red', 'tan'].map(color => ({
    related: byVariety(frames(new RegExp(`^mushroom_${color}`))), companions: brush,
  }))],
  scree: [...greenPatches, { related: byVariety(cacti), companions: grasses }],
};
const cropVarieties = byVariety(frames(/^(?:crop_|crops_(?:bamboo|corn|leafs|wheat))/));
const fences = inventory.filter((frame): frame is FenceFrame => frame.startsWith('fence_'));
const steppingStones = frames(/^path_/);
const waymarkers = frames(/^(?:pot|sign)_/);
const statues = frames(/^statue_(?!block_)/);
const lilies = frames(/^lily_/);
const canoes = frames(/^canoe_(?:NE|SE|SW|NW)$/);
const paddles = frames(/^canoe_paddle_/);
const openPond = ridgeDirections.reduce((mask, direction) => mask | ridgeOpening(direction), 0);
const strayPlantChance = 0.07;
const key = ridgePointKey;
const { halfWidth, halfHeight } = ridgeProjection;
const groundAspect = halfWidth / halfHeight;
const tileSize = halfWidth * Math.SQRT2;
// The atlas cliff feet extend past their grid edges, including at diagonal corner joins.
const cliffFootClearance = 18;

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

  switch (cell.cover) {
    case 'grove':
      choices.push({ frames: mushrooms, weight: 2, chance: strayPlantChance }, { frames: deadwood, weight: 2, chance: 0.24 });
      break;
    case 'scree':
      choices.push({ frames: looseStone, weight: 10 }, { frames: cacti, weight: 2, chance: strayPlantChance });
      if (clearing) choices.push({ frames: statues, weight: 4, spaced: true });
      break;
    case 'meadow':
      if (clearing) choices.push({ frames: steppingStones, weight: 3 });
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

function plantMix(related: readonly Frame[][], random: Random, companions: readonly Frame[][] = []): PlantMix {
  const dominant = pick(related, random);
  return { dominant, related: related.filter(variety => variety !== dominant), companions };
}

function pickPlant(mix: PlantMix, random: Random) {
  const roll = random();
  if (roll < 0.18 && mix.companions.length) return pick(pick(mix.companions, random), random);
  if (roll < 0.48 && mix.related.length) return pick(pick(mix.related, random), random);
  return pick(mix.dominant, random);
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

// Atlas-relative centers with room for the lily sprite and a pixel of shoreline clearance.
const lilyWaterCenters: Readonly<Partial<Record<string, readonly [number, number]>>> = {
  Corner_NE: [0, 16], Corner_NW: [19, 4], Corner_SE: [-20, 4], Corner_SW: [0, -7],
  Side_NE: [-1, 5], Side_NW: [2, 4], Side_SE: [-1, 3], Side_SW: [0, 3],
};

function lilyScatter(surface: string | undefined, frame: Frame): RidgePlacement['scatter'] {
  const shore = surface?.replace(/^(?:derived_)?ground_river/, '');
  if (!shore || (shore === 'Corner_SW' && frame.startsWith('lily_large_'))) return;
  const center = lilyWaterCenters[shore] ?? (/^(?:Open|SideOpen|CornerSmall)_/.test(shore) ? [0, 4] : undefined);
  if (!center) return;
  const [x, y] = center;
  return { x, y, scale: 1 };
}

function distanceToTile(tile: RidgePoint, column: number, row: number, halfColumnSpan = 0, halfRowSpan = 0) {
  // The projected diamond is a square in ground coordinates.
  const columnGap = Math.max(0, (Math.abs(tile.column - column) - 0.5) * tileSize - halfColumnSpan);
  const rowGap = Math.max(0, (Math.abs(tile.row - row) - 0.5) * tileSize - halfRowSpan);
  return Math.hypot(columnGap, rowGap);
}

function logFootprint(frame: Frame) {
  const log = /^log_(?:(large|stackLarge|stack)_)?(NE|NW|SE|SW)$/.exec(frame);
  if (!log) return;
  // Ground half-spans measured along the grid axes for the NE/SW artwork.
  const spans = log[1] === 'large' ? [50, 18] : log[1] === 'stackLarge' ? [36, 42] :
    log[1] === 'stack' ? [28, 43] : [18, 41];
  return log[2] === 'NE' || log[2] === 'SW' ? spans : spans.reverse();
}

function clearsCliffFeet(cell: DecorationCell, frame: Frame, board: ReadonlyMap<string, DecorationCell>) {
  const { x, y, width, height } = ridgeFrameAnchors[frame];
  const log = logFootprint(frame);
  // For other props, bound the base without counting sprite height above the anchor.
  const radius = log ? 0 : Math.hypot(Math.max(x, width - x), (height - y) * groundAspect);
  const [halfColumnSpan, halfRowSpan] = log ?? [0, 0];
  return surroundings(cell).every(at => (board.get(key(at))?.elevation ?? cell.elevation) <= cell.elevation ||
    distanceToTile(at, cell.column, cell.row, halfColumnSpan, halfRowSpan) >= radius + cliffFootClearance);
}

function vegetationScatter(board: ReadonlyMap<string, DecorationCell>, reserved: ReadonlySet<string>,
  blocked: ReadonlySet<string>, random: Random, inFrame: InFrame) {
  type Footprint = { x: number; y: number; radius: number; tree: boolean };
  const footprints = new Map<string, Footprint[]>();

  return (cell: DecorationCell, frame: Frame): RidgePlacement | undefined => {
    const { column, row, elevation } = cell;
    const neighbors = surroundings(cell);
    if (frame.startsWith('cactus_') && [cell, ...neighbors].some(at => {
      const bank = board.get(key(at));
      return isFlatGrass(bank, elevation) && ridgeDirections.some(direction => {
        const water = board.get(key(neighbor(at, direction)));
        return isWater(water) && water?.elevation === elevation;
      });
    })) return;
    const tree = frame.startsWith('tree_');
    const minimumScale = tree ? 0.76 : 0.64;
    const scale = minimumScale + random() * (1 - minimumScale);
    const radius = Math.max(5, ridgeFrameAnchors[frame].width * scale * 0.25);
    const center = projectRidge(cell);
    const nearby = [cell, ...neighbors].flatMap(at => board.get(key(at))?.elevation === elevation ? footprints.get(key(at)) ?? [] : []);
    const barriers = neighbors.flatMap(at => {
      const next = board.get(key(at));
      if (next && isFlatGrass(next, elevation) && !blocked.has(key(at)) && !nearLandmark(next, reserved)) return [];
      return [{ ...at, clearance: next && next.elevation > elevation ? cliffFootClearance : 0 }];
    });
    for (let attempt = 0; attempt < 16; attempt++) {
      const columnOffset = random() - 0.5;
      const rowOffset = random() - 0.5;
      const x = (columnOffset - rowOffset) * halfWidth;
      const y = (columnOffset + rowOffset) * halfHeight;
      if (barriers.some(at => distanceToTile(at, column + columnOffset, row + rowOffset) < radius + at.clearance)) continue;
      const footprint = { x: center.x + x, y: (center.y + y) * groundAspect, radius, tree };
      const crowded = nearby.some(other => {
        const spacing = Math.max((radius + other.radius) * 0.6, tree && other.tree ? 34 : 0);
        return Math.hypot(footprint.x - other.x, footprint.y - other.y) < spacing;
      });
      if (crowded) continue;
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

const cropPlotPatterns = [
  { path: [[0, 0], [1, 0], [2, 0]], loop: false },
  { path: [[0, 0], [0, 1], [0, 2]], loop: false },
  { path: [[0, 0], [1, 0], [1, 1], [0, 1]], loop: true },
  { path: [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]], loop: true },
] as const;

// Crop bases sit in the center of each frame's soil surface, relative to the tile anchor.
const cropBeds: Record<string, { soil: Frame; center: readonly [number, number] }> = {
  NE: { soil: 'crops_dirtRowEnd_NW', center: [18, -11] },
  SE: { soil: 'crops_dirtRowEnd_NE', center: [16, 6] },
  SW: { soil: 'crops_dirtRowEnd_SE', center: [-18, 3] },
  NW: { soil: 'crops_dirtRowEnd_SW', center: [-15, -13] },
  NESW: { soil: 'crops_dirtRow_SE', center: [-2, -5] },
  SENW: { soil: 'crops_dirtRow_NE', center: [0, -2] },
  NESE: { soil: 'crops_dirtRowCorner_SW', center: [23, -3] },
  NENW: { soil: 'crops_dirtRowCorner_SE', center: [0, -15] },
  SESW: { soil: 'crops_dirtRowCorner_NW', center: [0, 7] },
  SWNW: { soil: 'crops_dirtRowCorner_NE', center: [-23, -4] },
};

function cropBed(cell: RidgePoint, connections: readonly (RidgePoint | undefined)[]) {
  const directions = ridgeDirections.filter(direction => {
    const next = key(neighbor(cell, direction));
    return connections.some(at => at && key(at) === next);
  });
  const { soil, center: [x, y] } = cropBeds[directions.join('')];
  return { soil, scatter: { x, y, scale: 0.8 } };
}

function cropPlotFences(cells: readonly DecorationCell[], random: Random) {
  const enclosure = random();
  if (enclosure < 0.34) return [];
  const members = new Set(cells.map(key));
  const perimeter = cells.flatMap(cell => ridgeDirections.flatMap(direction =>
    members.has(key(neighbor(cell, direction))) ? [] : [{ cell, direction }]));
  const front = perimeter.filter(({ direction }) => direction === 'SE' || direction === 'SW');
  const gate = pick(front, random);
  const enclosed = enclosure >= 0.67;
  const edges = enclosed ? perimeter : perimeter.filter(({ direction }) => direction === gate.direction);
  return edges.map(({ cell, direction }) => {
    const frame: FenceFrame = `fence_${enclosed && cell === gate.cell && direction === gate.direction ? 'gate' : 'simple'}_${direction}`;
    return { cell, frame, front: direction === 'SE' || direction === 'SW' };
  });
}

function placeCropPlot(sites: readonly DecorationCell[], board: ReadonlyMap<string, DecorationCell>,
  reserved: ReadonlySet<string>, occupied: Set<string>, random: Random, inFrame: InFrame): RidgePlacement[] {
  for (const center of sites) {
    if (center.cover !== 'meadow' || !isFlatGrass(center, center.elevation) || !inFrame(center, center.elevation) ||
        random() >= 0.12) continue;
    for (const { path, loop } of shuffled(cropPlotPatterns, random)) {
      const cells = path.map(([column, row]) => board.get(key({ column: center.column + column, row: center.row + row })));
      if (!cells.every((cell): cell is DecorationCell => cell !== undefined &&
        [cell, ...surroundings(cell)].every(at => !occupied.has(key(at)) && !reserved.has(key(at)) &&
          isFlatGrass(board.get(key(at)), center.elevation)))) continue;

      const crops = pick(cropVarieties, random);
      const fences = cropPlotFences(cells, random);
      const beds = cells.map((cell, index) => ({
        cell,
        ...cropBed(cell, [cells[index - 1] ?? (loop ? cells.at(-1) : undefined),
          cells[index + 1] ?? (loop ? cells[0] : undefined)]),
        crop: pick(crops, random),
      }));
      if (!beds.every(({ cell, soil, crop, scatter }) => fitsFrame(cell, soil, inFrame) && fitsFrame(cell, crop, inFrame, scatter)) ||
          !fences.every(({ cell, frame }) => fitsFrame(cell, frame, inFrame))) continue;

      const prop = ({ column, row, elevation }: DecorationCell, frame: Frame): RidgePlacement =>
        ({ column, row, elevation, layer: 'prop', frame });
      return beds.flatMap(({ cell, soil, crop, scatter }) => {
        occupied.add(key(cell));
        const border = fences.filter(edge => edge.cell === cell);
        return [{ ...prop(cell, soil), layer: 'cropBed' }, ...border.filter(edge => !edge.front).map(({ frame }) => prop(cell, frame)),
          { ...prop(cell, crop), scatter }, ...border.filter(edge => edge.front).map(({ frame }) => prop(cell, frame))];
      });
    }
  }
  return [];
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

  const patches = new Map<string, PlantPatch>();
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
      const { related, companions } = pick(understoryPalettes[center.cover], random);
      const mix = plantMix(related, random, companions);
      for (const [site, cell] of footprint) {
        const distance = Math.max(Math.abs(cell.row - center.row), Math.abs(cell.column - center.column));
        patches.set(site, { mix, chance: 0.98 - distance * 0.055 });
        available.delete(site);
      }
      if (centers.length >= patchCount) break;
    }
  }
  return patches;
}

const edgeDistance = (a: RidgePoint, b: RidgePoint) => Math.abs(a.column - b.column) + Math.abs(a.row - b.row);

function forestPatches(sites: readonly DecorationCell[], random: Random) {
  const terraces = new Map<number, Map<string, DecorationCell>>();
  for (const cell of sites) {
    const terrace = terraces.get(cell.elevation) ?? new Map<string, DecorationCell>();
    terrace.set(key(cell), cell);
    terraces.set(cell.elevation, terrace);
  }

  const forest = new Map<string, PlantPatch & { secondTreeChance: number }>();
  for (const available of terraces.values()) {
    const centers: { cell: DecorationCell; radius: number }[] = [];
    const limit = Math.ceil(available.size / 95);
    for (const center of available.values()) {
      const radius = 3 + Math.floor(random() * 3);
      if (centers.some(other => edgeDistance(center, other.cell) < radius + other.radius + 2)) continue;
      const footprint = patchFootprint(center, radius, available);
      if (footprint.size < 5) continue;
      const mix = plantMix(pick(forestPalettes, random), random);
      for (const [site, cell] of footprint) {
        const falloff = edgeDistance(cell, center) / (radius + 1);
        forest.set(site, { mix, chance: 0.96 - falloff * 0.60, secondTreeChance: 0.65 * (1 - falloff) });
        available.delete(site);
      }
      centers.push({ cell: center, radius });
      if (centers.length >= limit) break;
    }
  }
  return forest;
}

function placeCanopy(sites: readonly DecorationCell[], board: ReadonlyMap<string, DecorationCell>,
  reserved: ReadonlySet<string>, blocked: ReadonlySet<string>, random: Random, inFrame: InFrame,
  scatter: ReturnType<typeof vegetationScatter>): RidgePlacement[] {
  const groveSites = sites.filter(cell => cell.cover === 'grove' && isFlatGrass(cell, cell.elevation) &&
    !blocked.has(key(cell)) && !nearLandmark(cell, reserved) && inFrame(cell, cell.elevation) && ridgeDirections.every(direction => {
      const next = board.get(key(neighbor(cell, direction)));
      return !next?.slope && (!next || next.elevation !== cell.elevation || next.ground === 'grass');
    }));

  const forest = forestPatches(groveSites, random);
  const trees: RidgePlacement[] = [];
  for (const cell of groveSites) {
    const patch = forest.get(key(cell));
    if (!patch || random() >= patch.chance) continue;
    const tree = scatter(cell, pickPlant(patch.mix, random));
    if (tree) trees.push(tree);
    if (random() < patch.secondTreeChance) {
      const secondTree = scatter(cell, pickPlant(patch.mix, random));
      if (secondTree) trees.push(secondTree);
    }
  }
  for (const cell of groveSites) {
    if (forest.has(key(cell)) || random() >= 0.12 ||
        trees.some(tree => tree.elevation === cell.elevation && edgeDistance(tree, cell) <= 4)) continue;
    const tree = scatter(cell, pick(pick(canopyVarieties, random), random));
    if (tree) trees.push(tree);
  }
  return trees;
}

export function placeRidgeDecorations(cells: readonly DecorationCell[], reserved: ReadonlySet<string>,
  random: Random, inFrame: InFrame, pondFrames?: ReadonlyMap<string, string>): RidgePlacement[] {
  const board = new Map(cells.map(cell => [key(cell), cell]));
  const sites = shuffled(cells, random);
  const blocked = new Set<string>();
  const placements = placeFenceRuns(sites, board, reserved, blocked, random, inFrame);
  placements.push(...placeCropPlot(sites, board, reserved, blocked, random, inFrame));
  const scatter = vegetationScatter(board, reserved, blocked, random, inFrame);
  const trees = placeCanopy(sites, board, reserved, blocked, random, inFrame, scatter);
  placements.push(...trees);
  const wooded = new Set(trees.map(key));
  const occupied = new Set([...blocked, ...wooded]);
  const understory = understoryPatches(sites, board, blocked, reserved, random, inFrame);
  const clearance = new Set(blocked);
  const density = 0.31 + random() * 0.19;

  for (const cell of sites) {
    const { column, row, elevation } = cell;
    const water = isWater(cell);
    if ((!water && cell.ground !== 'grass') || cell.slope || cell.crossing || clearance.has(key(cell)) ||
        nearLandmark(cell, reserved) || !inFrame(cell, elevation)) continue;
    const patch = understory.get(key(cell));
    if (patch) {
      if (random() >= patch.chance) continue;
      const plantCount = 1 + Math.floor(random() * 3);
      for (let index = 0; index < plantCount; index++) {
        const plant = scatter(cell, pickPlant(patch.mix, random));
        if (!plant) continue;
        placements.push(plant);
        occupied.add(key(cell));
      }
      continue;
    }
    if (wooded.has(key(cell))) continue;
    const choice = pickAmbientDecoration(cell, board, reserved, occupied, random, density);
    if (!choice || random() >= choice.chance) continue;

    const frame = pick(choice.frames, random);
    if (landVegetation.test(frame)) {
      const plant = scatter(cell, frame);
      if (!plant) continue;
      placements.push(plant);
    } else if (frame.startsWith('lily_')) {
      const surface = pondFrames?.get(key(cell)) ?? ridgeCanonicalTile(cell)?.frame;
      const position = lilyScatter(surface, frame);
      if (!position || !fitsFrame(cell, frame, inFrame, position)) continue;
      placements.push({ column, row, elevation, layer: 'prop', frame, scatter: position });
    } else {
      if (!fitsFrame(cell, frame, inFrame) || (!water && !clearsCliffFeet(cell, frame, board))) continue;
      placements.push({ column, row, elevation, layer: 'prop', frame });
    }
    occupied.add(key(cell));
    if (choice.spaced) surroundings(cell).forEach(at => clearance.add(key(at)));
  }
  return placements;
}
