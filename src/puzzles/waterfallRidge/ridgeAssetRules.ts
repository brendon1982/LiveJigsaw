import { ridgeFrameAnchors } from './assets/ridgeFrameAnchors.ts';
import { ridgeDirections, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeStep } from './ridgeModules.ts';
import type { RidgeCell, RidgeDirection, RidgePlacement, RidgePoint } from './ridgeModules.ts';

type DecorationCell = RidgePoint & RidgeCell & { cover: 'grove' | 'scree' | 'meadow' };
type Random = () => number;
type InFrame = (at: RidgePoint, elevation?: number, marginX?: number, marginY?: number) => boolean;
type Frame = keyof typeof ridgeFrameAnchors;
type Choice = { frames: readonly Frame[]; weight: number; spaced?: boolean };

const inventory = Object.keys(ridgeFrameAnchors) as Frame[];
const frames = (pattern: RegExp) => inventory.filter(frame => pattern.test(frame));

const flowersAndBrush = frames(/^(?:flower|grass|plant)_/);
const forestFloor = frames(/^(?:log|mushroom|stump)(?:_|$)/);
const canopy = frames(/^tree_(?!palm)/);
const palms = frames(/^tree_palm/);
const looseStone = frames(/^(?:rock|stone)_/);
const cacti = frames(/^cactus_/);
// Grass rims belong to real terrace edges, not freestanding outcrops.
const outcrops = frames(/^cliff_(?!corner(?:Inner)?Top_)(?:block(?:Cave|Diagonal|Half|Quarter|Slope(?:Half)?Walls)|(?:corner|half|stepsCorner)\w*|cave|diagonal|large|rock|stone)_/);
const tilledSoil = frames(/^crops_dirt/);
const crops = frames(/^(?:crop_|crops_(?:bamboo|corn|leafs|wheat))/);
const fences = frames(/^fence_/);
const steppingStones = frames(/^path_/);
const waymarkers = frames(/^(?:pot|sign)_/);
const stoneShrine = frames(/^(?:platform_stone|statue)_/);
const meadowPlatform = frames(/^platform_grass_/);
const beachPlatform = frames(/^platform_beach_/);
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
  const choices: Choice[] = [{ frames: flowersAndBrush, weight: cell.cover === 'meadow' ? 10 : 5 }];
  if (shore) choices.push({ frames: beachPlatform, weight: 2 }, { frames: paddles, weight: 1 },
    { frames: palms, weight: 4, spaced: true });
  if (trailSide) choices.push({ frames: waymarkers, weight: 3 });
  const moss = ridgeDirections.filter(direction => {
    const next = edges.get(direction);
    return next?.ground === 'grass' && !next.slope && next.elevation === cell.elevation - 1;
  }).map(direction => mossOnFace[direction]);
  if (moss.length) choices.push({ frames: moss, weight: 3 });

  switch (cell.cover) {
    case 'grove':
      choices.push({ frames: forestFloor, weight: 4 });
      if (!shore && !trailSide) choices.push({ frames: canopy, weight: 13, spaced: true });
      break;
    case 'scree':
      choices.push({ frames: looseStone, weight: 10 }, { frames: cacti, weight: 2 });
      if (clearing) choices.push({ frames: outcrops, weight: 7, spaced: true }, { frames: stoneShrine, weight: 4, spaced: true });
      break;
    case 'meadow':
      if (clearing) choices.push({ frames: tilledSoil, weight: 2 }, { frames: crops, weight: 5 },
        { frames: fences, weight: 3 }, { frames: meadowPlatform, weight: 2 }, { frames: steppingStones, weight: 3 });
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

export function placeRidgeDecorations(cells: readonly DecorationCell[], reserved: ReadonlySet<string>,
  random: Random, inFrame: InFrame): RidgePlacement[] {
  const board = new Map(cells.map(cell => [key(cell), cell]));
  const occupied = new Set<string>();
  const clearance = new Set(reserved);
  const placements: RidgePlacement[] = [];
  const density = 0.31 + random() * 0.19;

  for (const cell of shuffled(cells, random)) {
    const { column, row, elevation } = cell;
    const water = isWater(cell);
    if ((!water && cell.ground !== 'grass') || cell.slope || cell.crossing || clearance.has(key(cell)) ||
        !inFrame(cell, elevation)) continue;
    if (ridgeDirections.some(direction => reserved.has(key(neighbor(cell, direction))))) continue;
    const chance = water ? cell.ground === 'pond' ? 0.45 : 0.09 : density * (cell.cover === 'grove' ? 1.3 : 1);
    if (random() >= chance) continue;

    const around = surroundings(cell);
    const edges: EdgeNeighbors = new Map(ridgeDirections.map(direction => [direction, board.get(key(neighbor(cell, direction)))]));
    const clearing = around.every(at => !reserved.has(key(at)) && isFlatGrass(board.get(key(at)), elevation));
    const space = around.every(at => !occupied.has(key(at)) && !reserved.has(key(at)));
    const choices = water ? waterChoices(cell, edges) : landChoices(cell, edges, clearing);
    const choice = pickChoice(choices.filter(option => !option.spaced || space), random);
    if (!choice) continue;

    const frame = choice.frames[Math.floor(random() * choice.frames.length)];
    const { x, y, width, height } = ridgeFrameAnchors[frame];
    if (!inFrame(cell, elevation, Math.max(x, width - x), Math.max(y, height - y))) continue;
    placements.push({ column, row, elevation, layer: 'prop', frame });
    occupied.add(key(cell));
    if (choice.spaced) around.forEach(at => clearance.add(key(at)));
  }
  return placements;
}