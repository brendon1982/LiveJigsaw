import type { Size } from '../../domain/geometry.ts';
import { seededRandom } from '../../domain/seededRandom.ts';
import { findRoute } from '../procgen/findRoute.ts';
import { planWalk, type VillagePoint, type Villager, type Workplace } from './villageWalks.ts';

export const cellSize = 32;
export const bladePadding = 2;
const districtColumns = 16;
const districtRows = 9;

type Cell = { column: number; row: number };
type Prop = VillagePoint & {
  kind: 'Structure' | 'Environment';
  frames: readonly number[];
  scale: number;
};
type RoadOverlay = { frame: number; x: number; y: number };
type GroundTile = { frame: number; road?: RoadOverlay };

const directions = [
  { column: 0, row: -1 },
  { column: 1, row: 0 },
  { column: 0, row: 1 },
  { column: -1, row: 0 },
];
const distance = (a: Cell, b: Cell) => Math.abs(a.column - b.column) + Math.abs(a.row - b.row);
const point = ({ column, row }: Cell, dx = 0.5, dy = 0.5): VillagePoint => ({
  x: (column + dx) * cellSize,
  y: (row + dy) * cellSize,
});

// Connections are encoded in north, east, south, west bit order.
const roadFrames = [0, 34, 33, 31, 35, 3, 17, 21, 19, 32, 4, 7, 18, 20, 6, 5];
// Transparent versions of the roads reuse the same shape. Offsets are in atlas pixels.
const roadOffsets: Record<number, readonly [number, number]> = {
  3: [34, 0], 4: [0, 34], 5: [0, 0], 6: [0, 34], 7: [0, 0],
  17: [34, 42], 18: [0, 34], 19: [0, 28], 20: [0, 0], 21: [33, 0],
  31: [42, 0], 32: [0, 0], 33: [28, 28], 34: [28, 0], 35: [28, 28],
};

const scrubFrames = [12, 19];
const stoneFrames = [6, 8, 13, 15];
const villagers = [
  [24, 1], [6, 7], [12, 13], [18, 19],
  [2, 2], [3, 3], [4, 4], [5, 5],
  [8, 8], [9, 9], [10, 10], [11, 11],
  [14, 14], [15, 15], [16, 16], [17, 17],
  [20, 20], [21, 21], [22, 22], [23, 23],
] as const;

type Terrain = 'meadow' | 'broadleaf' | 'pine';
type Random = ReturnType<typeof seededRandom>;
type Building = { frames: readonly number[]; scale: number };
type Bounds = { left: number; right: number; top: number; bottom: number };
type Lot = { entrance: number; frontage: Cell; position: VillagePoint; cells: number[] };
type RoadNetwork = Map<number, number>;
type BladeReach = { hub: number; radius: number };
type Footpath = { from: VillagePoint; to: VillagePoint; continuous?: boolean };
type WorkRound = { workplace: Workplace; path: number[]; stops: number[] };
type DistrictRole = 'village' | 'market' | 'farm' | 'hamlet' | 'woodland';
type Mill = VillagePoint & { hub: number; blades: number; bladeScale: number };

const houseFrames = [9, 16, 17, 18, 19, 20, 21];

function villageGrid(columns: number, rows: number) {
  const cellId = ({ column, row }: Cell) => row * columns + column;
  const cellAt = (id: number): Cell => ({ column: id % columns, row: Math.floor(id / columns) });
  const inside = ({ column, row }: Cell) => column >= 0 && column < columns && row >= 0 && row < rows;
  const roadInterior = ({ column, row }: Cell) => column > 0 && column < columns - 1 && row > 0 && row < rows - 1;
  const neighbors = (cell: Cell) => directions.map((direction) => offset(cell, direction)).filter(inside);
  const outwardHeading = (cell: Cell) => directions.findIndex((direction) => !inside(offset(cell, direction)));
  const cells = Array.from({ length: columns * rows }, (_, id) => cellAt(id));
  return { columns, rows, cellId, cellAt, inside, roadInterior, neighbors, outwardHeading, cells };
}

type VillageGrid = ReturnType<typeof villageGrid>;

function offset(cell: Cell, delta: Cell): Cell {
  return { column: cell.column + delta.column, row: cell.row + delta.row };
}

function between(random: Random, min: number, max: number) {
  return min + Math.floor(random() * (max - min + 1));
}

function choose<T>(random: Random, options: readonly T[]) {
  return options[between(random, 0, options.length - 1)];
}

function best<T>(candidates: T[], score: (candidate: T) => number): T | undefined {
  let winner: T | undefined;
  let highest = -Infinity;
  for (const candidate of candidates) {
    const value = score(candidate);
    if (value > highest) {
      winner = candidate;
      highest = value;
    }
  }
  return winner;
}

function generateTerrain({ cells }: VillageGrid, random: Random): Terrain[] {
  const main = choose(random, cells);
  const grove = choose(random, cells.filter((cell) => distance(main, cell) >= 7));
  const mainType = random() < 0.5 ? 'broadleaf' : 'pine';
  const woods = [
    { center: main, width: 4.8 + random() * 3, height: 3 + random() * 2, type: mainType },
    { center: grove, width: 2.3 + random() * 2, height: 1.8 + random() * 1.6,
      type: mainType === 'pine' ? 'broadleaf' : 'pine' },
  ] as const;
  return cells.map((cell) => {
    const edge = 0.8 + random() * 0.4;
    for (const { center, width, height, type } of woods) {
      const x = (cell.column - center.column) / width;
      const y = (cell.row - center.row) / height;
      if (x * x + y * y < edge) return type;
    }
    return 'meadow';
  });
}

function generateCountryside({ cells }: VillageGrid, districts: District[], random: Random): Terrain[] {
  const woods: { center: Cell; width: number; height: number; type: Terrain }[] = [];
  const count = Math.ceil(cells.length / 155);
  const seams = districts.slice(1).map((district, index) => {
    const previous = districts[index];
    const center = districtCenter(district);
    return previous.row === district.row
      ? { column: Math.max(previous.column, district.column), row: center.row + between(random, -2, 2) }
      : { column: center.column + between(random, -3, 3), row: district.row };
  });
  for (let index = 0; index < count; index += 1) {
    const center = index === 0 ? choose(random, seams) : best(Array.from({ length: 10 }, () => choose(random, cells)), (candidate) =>
      Math.min(14, ...woods.map((wood) => distance(candidate, wood.center))) + random() * 2)!;
    woods.push({ center, width: 3.5 + random() * 4.5, height: 2.6 + random() * 3.5,
      type: random() < 0.5 ? 'pine' : 'broadleaf' });
  }
  return cells.map(({ column, row }) => {
    const x = column + Math.sin(row * 0.54) * 0.8;
    const y = row + Math.sin(column * 0.36) * 0.7;
    const edge = 0.83 + random() * 0.34;
    const wood = woods.find(({ center, width, height }) => ((x - center.column) / width) ** 2 + ((y - center.row) / height) ** 2 < edge);
    return wood?.type ?? 'meadow';
  });
}

function buildRoads(grid: VillageGrid, start: Cell, end: Cell, terrain: Terrain[], roadCosts: number[], random: Random,
  role: DistrictRole, center: Cell): RoadNetwork {
  const { cells, cellId, columns, roadInterior, outwardHeading } = grid;
  const roads: RoadNetwork = new Map();
  const connect = (path: Cell[]) => {
    for (let index = 1; index < path.length; index += 1) {
      const from = cellId(path[index - 1]);
      const to = cellId(path[index]);
      const heading = directions.findIndex(({ column, row }) => to - from === column + row * columns);
      const reverseHeading = (heading + 2) % directions.length;
      roads.set(from, (roads.get(from) ?? 0) | (1 << heading));
      roads.set(to, (roads.get(to) ?? 0) | (1 << reverseHeading));
    }
  };
  const main = routeRoad(grid, start, end, roadCosts)!;
  connect(main);
  for (const cell of [start, end]) {
    const id = cellId(cell);
    roads.set(id, roads.get(id)! | (1 << outwardHeading(cell)));
  }

  if (role === 'village' && random() < 0.72) {
    const roots = main.slice(3, -3);
    const root = choose(random, roots);
    const spurSites = cells.filter((cell, id) => {
      const length = distance(root, cell);
      return length >= 2 && length <= 4 && roadInterior(cell) && !roads.has(id) && terrain[id] === 'meadow';
    });
    if (spurSites.length) {
      const spur = routeRoad(grid, root, choose(random, spurSites), roadCosts, roads);
      if (spur && spur.length <= 6) connect(spur);
    }
  } else if (role !== 'woodland' && role !== 'village' && !roads.has(cellId(center))) {
    const roots = main.slice(1, -1);
    const root = best(roots, (cell) => -distance(cell, center))!;
    const spur = routeRoad(grid, root, center, roadCosts, roads);
    if (spur && spur.length <= 9) connect(spur);
  }
  return roads;
}

function cellsUnder({ columns, rows, cellId }: VillageGrid, { left, right, top, bottom }: Bounds) {
  if (left < 0 || top < 0 || right > columns * cellSize || bottom > rows * cellSize) return;
  const result: number[] = [];
  for (let row = Math.floor(top / cellSize); row < Math.ceil(bottom / cellSize); row += 1) {
    for (let column = Math.floor(left / cellSize); column < Math.ceil(right / cellSize); column += 1) {
      result.push(cellId({ column, row }));
    }
  }
  return result;
}

function buildingReach(building: Building, structureSize: (frame: number) => Size, blades?: BladeReach) {
  const sizes = building.frames.map(structureSize);
  const halfWidth = Math.max(...sizes.map(({ width }) => width)) * building.scale / 2;
  const height = sizes.reduce((sum, size) => sum + size.height, 0) * building.scale;
  return {
    side: Math.max(halfWidth, blades?.radius ?? 0),
    above: Math.max(height, blades ? blades.hub + blades.radius : 0),
    below: Math.max(0, blades ? blades.radius - blades.hub : 0),
  };
}

function lotBoundary({ neighbors, cellAt, cellId }: VillageGrid, lot: Lot) {
  return new Set(lot.cells.flatMap((id) => neighbors(cellAt(id)).map(cellId)));
}

function fieldPlots({ cells, columns, rows, cellId }: VillageGrid, plotWidth: number) {
  return cells.filter(({ column, row }) => column + plotWidth <= columns && row + 1 < rows)
    .map((cell) => {
      const first = cellId(cell);
      return Array.from({ length: plotWidth * 2 }, (_, index) =>
        first + Math.floor(index / plotWidth) * columns + index % plotWidth);
    });
}

function developVillage(grid: VillageGrid, roads: RoadNetwork, terrain: Terrain[], structureSize: (frame: number) => Size,
  random: Random, role: DistrictRole, center: Cell) {
  const { inside, cellAt, cellId, neighbors } = grid;
  const developed = new Set<number>();
  const fields = new Set<number>();
  const props: Prop[] = [];
  const footpaths: Footpath[] = [];
  const destinations = new Set<number>();
  const workRounds: WorkRound[] = [];
  const free = (id: number) => !roads.has(id) && !developed.has(id);
  const clearingCost = (ids: number[]) => ids.filter((id) => terrain[id] !== 'meadow').length;

  function lots(building: Building, blades?: BladeReach): Lot[] {
    const { side, above, below } = buildingReach(building, structureSize, blades);
    const result: Lot[] = [];
    for (const [entrance] of roads) {
      const frontage = cellAt(entrance);
      for (const direction of directions) {
        const cell = offset(frontage, direction);
        if (!inside(cell) || !free(cellId(cell))) continue;
        const position = point(cell, 0.5, 0.9);
        if (direction.row === 1) position.y = Math.max(position.y, cell.row * cellSize + above + 2);
        if (direction.column === 1) position.x = Math.max(position.x, cell.column * cellSize + side + 2);
        if (direction.column === -1) position.x = Math.min(position.x, (cell.column + 1) * cellSize - side - 2);
        const footprint = cellsUnder(grid, {
          left: position.x - side, right: position.x + side,
          top: position.y - above, bottom: position.y + below,
        });
        if (footprint?.every(free)) {
          const cells = [...new Set([...footprint, cellId(cell)])];
          result.push({ entrance, frontage: cell, position, cells });
        }
      }
    }
    return result;
  }

  function build(lot: Lot, { frames, scale }: Building) {
    for (const id of lot.cells) developed.add(id);
    props.push({ ...lot.position, kind: 'Structure', frames, scale });
    footpaths.push({ from: point(cellAt(lot.entrance)), to: point(lot.frontage) });
    destinations.add(lot.entrance);
  }

  function placeMarket() {
    const stall = { frames: choose(random, [[22], [7, 3]]), scale: 0.3 };
    const marketSites = lots(stall).flatMap((lot) => [...lotBoundary(grid, lot)].flatMap((yard) => {
      if (!free(yard) || lot.cells.includes(yard)) return [];
      const access = neighbors(cellAt(yard)).find((cell) => roads.has(cellId(cell)));
      return access ? [{ lot, yard, access }] : [];
    }));
    const square = best(marketSites, ({ lot, yard }) => {
      const branching = directions.filter((_, heading) => roads.get(lot.entrance)! & (1 << heading)).length >= 3;
      return (branching ? 2 : 0) - distance(cellAt(yard), center) * 0.45
        - clearingCost([...lot.cells, yard]) + random() * 1.5;
    });
    if (!square) return;

    build(square.lot, stall);
    developed.add(square.yard);
    const market = cellAt(square.yard);
    footpaths.push({ from: point(square.access), to: point(market) });
    const stallFrontage = cellId(square.lot.frontage);
    workRounds.push({
      workplace: 'market',
      path: [stallFrontage, ...followRoad(grid, square.lot.entrance, cellId(square.access), roads), square.yard],
      stops: [stallFrontage, square.yard],
    });
    const approachColumn = square.access.column - market.column;
    const approachRow = square.access.row - market.row;
    for (const side of [-1, 1]) {
      const x = 0.5 + approachRow * side * 0.28 - approachColumn * 0.2;
      const y = 0.63 + approachColumn * side * 0.25 - approachRow * 0.2;
      props.push({ ...point(market, x, y), kind: 'Environment', frames: [side < 0 ? 5 : 19], scale: 0.16 });
    }
    return square.yard;
  }

  function placeFarm(focus: Cell): Mill | undefined {
    const blades = between(random, 13, 15);
    const bladeScale = blades === 13 ? 0.51 : 0.45;
    const { width, height } = structureSize(blades);
    const radius = Math.hypot(width + 2 * bladePadding, height + 2 * bladePadding) * bladeScale / 2;
    const tallMill = { frames: [11, 10], scale: 0.4, hub: 41 };
    const shortMill = { frames: [17], scale: 0.45, hub: 33 };
    const millOptions = random() < 0.5 ? [tallMill, shortMill] : [shortMill, tallMill];
    const plotWidth = role === 'farm' ? 4 : 2;
    const availableFields = fieldPlots(grid, plotWidth).filter((plot) => plot.every(free));
    const farmSites = millOptions.flatMap((building, preference) =>
      lots(building, { hub: building.hub, radius }).flatMap((lot) => {
        const boundary = lotBoundary(grid, lot);
        return availableFields
          .filter((plot) => plot.some((id) => boundary.has(id)) && plot.every((id) => !lot.cells.includes(id)))
          .map((plot) => ({ building, lot, plot, preference }));
      }));
    const farm = best(farmSites.filter(({ lot }) => !destinations.has(lot.entrance)), ({ lot, plot, preference }) => {
      const separation = distanceFrom(lot, focus) * (role === 'village' ? 1.4 : -0.35);
      return separation + random() * 2 - clearingCost(lot.cells) * 0.65 - clearingCost(plot) * 1.2 - preference * 1.4;
    });
    if (!farm) return;
    const millLot = new Set(farm.lot.cells);
    const access = fieldAccess(grid, farm.plot, roads, (id) => free(id) && !millLot.has(id));
    if (!access) return;

    build(farm.lot, farm.building);
    for (const id of farm.plot) {
      fields.add(id);
      developed.add(id);
    }
    const [fieldEntry, fieldWork] = access.slice(-2);
    for (let index = 1; index < access.length; index += 1) {
      const from = access[index - 1];
      const to = access[index];
      footpaths.push({ from: point(cellAt(from)), to: point(cellAt(to)), continuous: index > 1 });
      developed.add(to);
    }
    const millFrontage = cellId(farm.lot.frontage);
    workRounds.push({
      workplace: 'farm',
      path: [millFrontage, ...followRoad(grid, farm.lot.entrance, access[0], roads), ...access.slice(1)],
      stops: [millFrontage, fieldEntry, fieldWork],
    });
    return { ...farm.lot.position, hub: farm.building.hub, blades, bladeScale };
  }

  function placeHomes(focus: Cell, count: number, landmarks: boolean) {
    const houses = Array.from({ length: count }, () => ({ frames: [choose(random, houseFrames)], scale: 0.35 }));
    const buildings = landmarks ? [...houses, { frames: [4, 23], scale: 0.38 }, { frames: [6, 2], scale: 0.4 }] : houses;
    for (const building of buildings) {
      const lot = best(lots(building), (candidate) => random() * 1.5
        - clearingCost(candidate.cells) * 0.6 - distanceFrom(candidate, focus) * 0.85);
      if (lot) build(lot, building);
    }
  }

  let plaza: number | undefined;
  let mill: Mill | undefined;
  if (role === 'village' || role === 'market') {
    plaza = placeMarket();
    if (plaza === undefined) return;
    const market = cellAt(plaza);
    if (role === 'village') {
      mill = placeFarm(market);
      if (!mill) return;
    }
    placeHomes(market, between(random, 4, 7), true);
    if (destinations.size < 3 || props.length < 8) return;
  } else if (role === 'farm') {
    mill = placeFarm(center);
    if (!mill) return;
    placeHomes(cellAt([...destinations][0]), 2, false);
  } else if (role === 'hamlet') {
    placeHomes(center, between(random, 3, 4), false);
    if (props.length < 3) return;
  }
  return { developed, fields, plaza, props, footpaths, mill, destinations: [...destinations], workRounds };
}

function fieldAccess({ cellAt, cellId, neighbors }: VillageGrid, plot: number[], roads: RoadNetwork, free: (id: number) => boolean) {
  const queue = [...plot];
  const previous = new Map(plot.map((id) => [id, id]));
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    if (roads.has(id)) {
      const path = [id];
      let fieldEntry = id;
      while (previous.get(fieldEntry) !== fieldEntry) {
        fieldEntry = previous.get(fieldEntry)!;
        path.push(fieldEntry);
      }
      const fieldWork = neighbors(cellAt(fieldEntry)).map(cellId).find((neighbor) => plot.includes(neighbor))!;
      return [...path, fieldWork];
    }
    for (const neighbor of neighbors(cellAt(id)).map(cellId)) {
      if (previous.has(neighbor) || (!roads.has(neighbor) && !free(neighbor))) continue;
      previous.set(neighbor, id);
      queue.push(neighbor);
    }
  }
}

function distanceFrom({ position }: Lot, cell: Cell) {
  const center = point(cell);
  return (Math.abs(position.x - center.x) + Math.abs(position.y - center.y)) / cellSize;
}

function paintVillage({ cells }: VillageGrid, roads: RoadNetwork, fields: Set<number>, plazas: Set<number>, random: Random) {
  const cropOffset = between(random, 0, 1);
  return cells.map((cell, id): GroundTile => {
    const grass = between(random, 57, 58);
    const connections = roads.get(id);
    if (connections) {
      const frame = roadFrames[connections];
      const [x, y] = roadOffsets[frame];
      return random() < 0.5 ? { frame } : { frame: grass, road: { frame: frame + 5, x, y } };
    }
    if (fields.has(id)) return { frame: 55 + (cell.column + cropOffset) % 2 };
    if (plazas.has(id)) return { frame: between(random, 15, 16) };
    return { frame: grass };
  });
}

function scatterScenery(grid: VillageGrid, woodland: Terrain[], reserved: Set<number>,
  environmentSize: (frame: number) => Size, random: Random) {
  const { cells, neighbors, cellId } = grid;
  const props: Prop[] = [];
  const footprints = new Map<number, Bounds[]>();
  const scatter = (cell: Cell, frames: readonly number[], scale: number, tree = false) => {
    const frame = choose(random, frames);
    const { width, height } = environmentSize(frame);
    const position = point(cell, 0.08 + random() * 0.84, 0.18 + random() * 0.78);
    const { x, y } = position;
    const bounds = {
      left: x - width * scale / 2 - 1, right: x + width * scale / 2 + 1,
      top: y - height * scale - 1, bottom: y + 1,
    };
    const visibleCells = cellsUnder(grid, bounds);
    if (!visibleCells || visibleCells.some((id) => reserved.has(id))) return;

    // Space trees by their base so their canopies can overlap without crowding the trunks.
    const trunkRadius = Math.max(2.5, width * scale * 0.2);
    const footprint = tree ? { left: x - trunkRadius, right: x + trunkRadius, top: y - trunkRadius, bottom: y + trunkRadius } : bounds;
    const covered = cellsUnder(grid, footprint);
    if (!covered || covered.some((id) => reserved.has(id) || footprints.get(id)?.some((other) =>
      footprint.left < other.right && footprint.right > other.left && footprint.top < other.bottom && footprint.bottom > other.top))) return;
    for (const id of covered) {
      if (!footprints.has(id)) footprints.set(id, []);
      footprints.get(id)!.push(footprint);
    }
    props.push({ ...position, kind: 'Environment', frames: [frame], scale });
  };

  // Place the taller trees first, then fill gaps with clumps of low cover.
  for (const cell of cells) {
    const id = cellId(cell);
    const type = woodland[id];
    if (reserved.has(id) || type === 'meadow') continue;
    const woodedNeighbors = neighbors(cell).filter((neighbor) => woodland[cellId(neighbor)] === type).length;
    if (random() < 0.12) continue;
    const frames = type === 'pine' ? [2, 3] : [1, 21];
    for (let attempt = 0; attempt < 2 + woodedNeighbors; attempt += 1) {
      scatter(cell, frames, 0.20 + woodedNeighbors * 0.018 + random() * 0.15, true);
    }
  }
  for (const cell of cells) {
    const id = cellId(cell);
    if (reserved.has(id)) continue;
    const woodlandEdge = woodland[id] !== 'meadow' || neighbors(cell).some((neighbor) => woodland[cellId(neighbor)] !== 'meadow');
    if (random() >= (woodlandEdge ? 0.68 : 0.24)) continue;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      scatter(cell, woodlandEdge || random() < 0.76 ? scrubFrames : stoneFrames, 0.12 + random() * 0.15);
    }
  }
  return props;
}

function districtApproaches({ cells, columns, rows }: VillageGrid) {
  return cells.filter(({ column, row }) =>
    (column === 0 || column === columns - 1) !== (row === 0 || row === rows - 1));
}

function generateDistrict(
  grid: VillageGrid, crossings: Cell[], approaches: Cell[], structureSize: (frame: number) => Size, random: Random,
  role: DistrictRole, regionalTerrain?: Terrain[],
) {
  const middle = { column: (grid.columns - 1) / 2, row: (grid.rows - 1) / 2 };
  const center = regionalTerrain && role !== 'woodland' ? best(grid.cells.filter(grid.roadInterior), (cell) => {
    const openNeighbors = grid.neighbors(cell).filter((neighbor) => regionalTerrain[grid.cellId(neighbor)] === 'meadow').length;
    const clearing = regionalTerrain[grid.cellId(cell)] === 'meadow' ? 4 + openNeighbors : 0;
    return clearing - distance(cell, middle) * 0.55 + random();
  })! : middle;
  // Keep countryside and crossings fixed while retrying local roads and lots.
  for (let attempt = 0; attempt < 48; attempt += 1) {
    const start = crossings[0] ?? choose(random, approaches);
    const end = crossings[1] ?? choose(random, approaches.filter((cell) =>
      distance(start, cell) >= 11 && grid.outwardHeading(start) !== grid.outwardHeading(cell)));
    const terrain = regionalTerrain ?? generateTerrain(grid, random);
    const roadCosts = terrain.map((type) => (type === 'meadow' ? 1 : 2.8) + random() * 0.45);
    const roads = buildRoads(grid, start, end, terrain, roadCosts, random, role, center);
    const development = developVillage(grid, roads, terrain, structureSize, random, role, center);
    if (!development) continue;

    const walks = planVillageWalks(grid, development.destinations, roads, random, role);
    return { terrain, roads, ...development, walks };
  }
  throw new Error('No village road leaves enough room for a settlement');
}

function districtEdges(cells: number, minimum: number) {
  const districts = Math.floor(cells / minimum);
  return Array.from({ length: districts + 1 }, (_, index) => Math.round(index * cells / districts));
}

type District = Cell & { columns: number; rows: number; crossings: Cell[]; role: DistrictRole };

const districtCenter = (district: District) => ({
  column: district.column + (district.columns - 1) / 2,
  row: district.row + (district.rows - 1) / 2,
});

function villageDistricts(columns: number, rows: number) {
  const columnEdges = districtEdges(columns, districtColumns);
  const rowEdges = districtEdges(rows, districtRows);
  const districts: District[] = [];
  for (let row = 0; row < rowEdges.length - 1; row += 1) {
    for (let index = 0; index < columnEdges.length - 1; index += 1) {
      // Reverse every other row so the road can turn into the next row of districts.
      const column = row % 2 === 0 ? index : columnEdges.length - 2 - index;
      districts.push({
        column: columnEdges[column], row: rowEdges[row],
        columns: columnEdges[column + 1] - columnEdges[column],
        rows: rowEdges[row + 1] - rowEdges[row],
        crossings: [], role: 'village',
      });
    }
  }
  return districts;
}

function planDistrictRoles(districts: District[], grid: VillageGrid, terrain: Terrain[], random: Random) {
  const center = { column: (grid.columns - 1) / 2, row: (grid.rows - 1) / 2 };
  const sites = districts.map((district) => {
    let meadow = 0;
    for (let row = district.row; row < district.row + district.rows; row += 1) {
      for (let column = district.column; column < district.column + district.columns; column += 1) {
        if (terrain[grid.cellId({ column, row })] === 'meadow') meadow += 1;
      }
    }
    return { district, clearing: meadow / (district.columns * district.rows), variety: random() * 0.12 };
  });
  const market = best(sites, ({ district, clearing, variety }) =>
    clearing * 0.6 + variety - distance(districtCenter(district), center) / (grid.columns + grid.rows))!;
  market.district.role = 'market';
  const outskirts = sites.filter((site) => site !== market);
  const farm = best(outskirts, ({ district, clearing, variety }) => clearing + variety
    + distance(districtCenter(district), districtCenter(market.district)) / (grid.columns + grid.rows) * 0.2)!;
  farm.district.role = 'farm';
  const remaining = outskirts.filter((site) => site !== farm).sort((a, b) => b.clearing - a.clearing);
  const hamletCount = Math.ceil(remaining.length / 3);
  remaining.forEach(({ district }, index) => { district.role = index < hamletCount ? 'hamlet' : 'woodland'; });
}

function connectDistricts(districts: District[], grid: VillageGrid, terrain: Terrain[], random: Random) {
  const cost = (district: District, local: Cell) => {
    const position = offset(district, local);
    return terrain[grid.cellId(position)] === 'meadow' ? 0 : 2;
  };
  for (let index = 1; index < districts.length; index += 1) {
    const before = districts[index - 1];
    const after = districts[index];
    const horizontal = before.row === after.row;
    const east = before.column < after.column;
    const span = horizontal ? before.rows : before.columns;
    const candidates = Array.from({ length: span - 4 }, (_, index) => {
      const along = index + 2;
      return horizontal
        ? { from: { column: east ? before.columns - 1 : 0, row: along }, to: { column: east ? 0 : after.columns - 1, row: along }, along }
        : { from: { column: along, row: before.rows - 1 }, to: { column: along, row: 0 }, along };
    });
    const crossing = best(candidates, ({ from, to, along }) =>
      -cost(before, from) - cost(after, to) - Math.abs(along - (span - 1) / 2) * 0.28 + random())!;
    before.crossings.push(crossing.from);
    after.crossings.push(crossing.to);
  }
}

export function generateVillage(viewport: Size, seed: number, structureSize: (frame: number) => Size,
  environmentSize: (frame: number) => Size) {
  const random = seededRandom(seed);
  const columns = Math.max(districtColumns, Math.ceil(viewport.width / cellSize));
  const rows = Math.max(districtRows, Math.ceil(viewport.height / cellSize));
  const origin = {
    x: Math.min(0, Math.floor((viewport.width - districtColumns * cellSize) / 2)),
    y: Math.min(0, Math.floor((viewport.height - districtRows * cellSize) / 2)),
  };
  const grid = villageGrid(columns, rows);
  const districts = villageDistricts(columns, rows);
  const terrain = districts.length > 1 ? generateCountryside(grid, districts, seededRandom((seed ^ 0x61c88647) >>> 0)) : undefined;
  if (terrain) {
    planDistrictRoles(districts, grid, terrain, random);
    connectDistricts(districts, grid, terrain, random);
  }
  const woodland = new Array<Terrain>(columns * rows);
  const roads: RoadNetwork = new Map();
  const fields = new Set<number>();
  const plazas = new Set<number>();
  const reserved = new Set<number>();
  const props: Prop[] = [];
  const footpaths: Footpath[] = [];
  const mills: Mill[] = [];
  const walks: ReturnType<typeof planWalk>[] = [];
  const workerRandom = seededRandom((seed ^ 0x813da53b) >>> 0);

  for (const district of districts) {
    const grid = villageGrid(district.columns, district.rows);
    const approaches = districtApproaches(grid).filter(({ column, row }) => {
      const x = district.column + column;
      const y = district.row + row;
      return x === 0 || x === columns - 1 || y === 0 || y === rows - 1;
    });
    const villageId = (id: number) => {
      const { column, row } = grid.cellAt(id);
      return (district.row + row) * columns + district.column + column;
    };
    const localTerrain = terrain && grid.cells.map((_, id) => terrain[villageId(id)]);
    const layout = generateDistrict(grid, district.crossings, approaches, structureSize, random, district.role, localTerrain);
    const left = origin.x + district.column * cellSize;
    const top = origin.y + district.row * cellSize;
    const translate = ({ x, y }: VillagePoint) => ({ x: left + x, y: top + y });
    layout.terrain.forEach((type, id) => {
      woodland[villageId(id)] = layout.roads.has(id) || layout.developed.has(id) ? 'meadow' : type;
    });
    for (const [id, mask] of layout.roads) {
      roads.set(villageId(id), mask);
      reserved.add(villageId(id));
    }
    for (const id of layout.developed) reserved.add(villageId(id));
    for (const id of layout.fields) fields.add(villageId(id));
    if (layout.plaza !== undefined) plazas.add(villageId(layout.plaza));
    for (const prop of layout.props) props.push({ ...prop, ...translate(prop) });
    for (const path of layout.footpaths) footpaths.push({ ...path, from: translate(path.from), to: translate(path.to) });
    if (layout.mill) mills.push({ ...layout.mill, ...translate(layout.mill) });
    const workers = layout.workRounds.map((round) => planWorkWalk(grid, round, workerRandom));
    for (const walk of [...layout.walks, ...workers]) walks.push({
      ...walk,
      stops: walk.stops.map(villageId),
      steps: walk.steps.map((step) => ({ ...step, from: translate(step.from), to: translate(step.to) })),
    });
  }
  const ground = paintVillage(grid, roads, fields, plazas, seededRandom((seed ^ 0x7f4a7c15) >>> 0));
  for (const prop of scatterScenery(grid, woodland, reserved, environmentSize, seededRandom((seed ^ 0x2b992ddf) >>> 0))) {
    props.push({ ...prop, x: prop.x + origin.x, y: prop.y + origin.y });
  }
  return { columns, origin, ground, props, footpaths, mills, walks };
}

function planVillageWalks(grid: VillageGrid, destinations: number[], roads: RoadNetwork, random: Random, role: DistrictRole) {
  if (destinations.length < 2) return [];
  const count = role === 'village' || role === 'market' ? between(random, 5, 7) : between(random, 2, 3);
  return Array.from({ length: count }, (_, index) => {
    const firstStop = destinations[index % destinations.length];
    const otherStops = destinations.filter((id) => id !== firstStop);
    const secondIndex = between(random, 0, otherStops.length - 1);
    const [secondStop] = otherStops.splice(secondIndex, 1);
    const stops = [firstStop, secondStop];
    if (otherStops.length) stops.push(choose(random, otherStops));
    const [front, back] = choose(random, villagers);
    const villager: Villager = {
      front,
      back,
      stops,
      phase: random(),
      lane: 1.4 + random() * 1.4,
      speed: between(random, 12, 22) / 1000,
    };
    return planWalk(villager, (from, to) => followRoad(grid, from, to, roads).map((id) => point(grid.cellAt(id))),
      () => between(random, 550, 1650));
  });
}

function planWorkWalk(grid: VillageGrid, { workplace, path, stops }: WorkRound, random: Random) {
  const [front, back] = choose(random, villagers);
  const worker: Villager = {
    workplace, stops, front, back, phase: random(), lane: 1, speed: between(random, 14, 19) / 1000,
  };
  const frontage = grid.cellAt(path[0]);
  const road = grid.cellAt(path[1]);
  // Stop just inside the lot, before the building can hide the worker.
  const approach = point(frontage, 0.5 + (road.column - frontage.column) * 0.45,
    0.5 + (road.row - frontage.row) * 0.45);
  return planWalk(worker, (from, to) => {
    const start = path.indexOf(from);
    const end = path.indexOf(to);
    const leg = start < end ? path.slice(start, end + 1) : path.slice(end, start + 1).reverse();
    return leg.map((id) => id === path[0] ? approach : point(grid.cellAt(id)));
  }, () => between(random, 1300, 2800));
}

function followRoad({ cellAt, cellId, inside }: VillageGrid, from: number, to: number, roads: RoadNetwork): number[] {
  const queue = [from];
  const previous = new Map<number, number>([[from, from]]);
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    if (id === to) {
      const path = [];
      for (let step = to; step !== from; step = previous.get(step)!) path.push(step);
      path.push(from);
      return path.reverse();
    }
    const connections = roads.get(id)!;
    directions.forEach(({ column, row }, heading) => {
      if (!(connections & (1 << heading))) return;
      const neighbor = offset(cellAt(id), { column, row });
      if (!inside(neighbor)) return;
      const next = cellId(neighbor);
      if (previous.has(next)) return;
      previous.set(next, id);
      queue.push(next);
    });
  }
  throw new Error('Village destinations must be on the same road network');
}

function routeRoad({ cellAt, cellId, roadInterior }: VillageGrid, from: Cell, to: Cell, costs: number[], blocked?: RoadNetwork): Cell[] | undefined {
  const path = findRoute(cellId(from), cellId(to), (current) =>
    directions.flatMap((direction, heading) => {
      const cell = offset(cellAt(current), direction);
      if (!roadInterior(cell) && (cell.column !== to.column || cell.row !== to.row)) return [];
      const id = cellId(cell);
      return blocked?.has(id) ? [] : [{ id, heading, cost: costs[id] }];
    }), (id, target) => distance(cellAt(id), cellAt(target)), 0.6);
  return path?.map(cellAt);
}
