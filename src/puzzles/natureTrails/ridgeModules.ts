import { ridgeFrameAnchors } from './assets/ridgeFrameAnchors.ts';

export type RidgeFrame = string;
export type RidgePoint = { column: number; row: number };
export type RidgeGround = 'grass' | 'trail' | 'river' | 'pond';
export type RidgeCliff = 'rock' | 'stone';
export type RidgeCell = {
  ground: RidgeGround;
  elevation: number;
  openings: number;
  cliff?: RidgeCliff;
  tint?: number;
  crossing?: 'NE' | 'SE';
  slope?: RidgeDirection;
  // A recessed ramp belongs to the upper terrace and opens one level below it.
  recessedRamp?: boolean;
  // Trail links that carry foot traffic but stop the dirt artwork at a grassy ramp.
  trailEnds?: number;
  // Land corners of a pond tile, clockwise from the back vertex. Defaults to the corners along closed edges.
  shoreCorners?: number;
  pathCorners?: number;
};
export type RidgeLayer = 'underlay' | 'cliff' | 'clearingBed' | 'ledge' | 'cliffMoss' | 'cascade' | 'terrain' | 'slope' | 'bridge' | 'cropBed' | 'prop';
export type RidgePlacement = RidgePoint & {
  frame: RidgeFrame;
  elevation: number;
  layer: RidgeLayer;
  tint?: number;
  trimCliffRim?: 'left' | 'right';
  scatter?: { x: number; y: number; scale: number };
};

export const ridgeProjection = { halfWidth: 64, halfHeight: 32, terraceHeight: 80 };
const layers: Record<RidgeLayer, number> = {
  underlay: 0, cliff: 1, clearingBed: 2, cascade: 3, terrain: 4, ledge: 5, cliffMoss: 5, slope: 6, bridge: 7, cropBed: 8, prop: 9,
};

export function projectRidge({ column, row }: RidgePoint, elevation = 0) {
  const x = (column - row) * ridgeProjection.halfWidth;
  const groundY = (column + row) * ridgeProjection.halfHeight;
  return { x, y: groundY - elevation * ridgeProjection.terraceHeight, groundY };
}

export function orderRidgeArtwork(placements: readonly RidgePlacement[]) {
  const mossSite = (art: RidgePlacement, frame: string) => `${ridgePointKey(art)}:${art.elevation}:${frame}`;
  const moss = new Map<string, RidgePlacement>();
  const ordered = placements.filter(art => {
    if (art.layer !== 'cliffMoss') return true;
    moss.set(mossSite(art, art.frame), art);
    return false;
  }).sort((a, b) => Number(b.layer === 'underlay') - Number(a.layer === 'underlay') ||
    artworkDiagonal(a) - artworkDiagonal(b) || layers[a.layer] - layers[b.layer] ||
    a.elevation - b.elevation || propGroundDepth(a) - propGroundDepth(b) ||
    Number(isDoubleLedge(b)) - Number(isDoubleLedge(a)) || a.column - b.column || ledgeSide(a) - ledgeSide(b));
  const ground = drawClearingBackingsBeforeDirt(ordered);
  const scenery = drawSceneryInFrontOfCliffs(drawGrassBeforeScenery(ground));
  if (!moss.size) return scenery;
  return scenery.flatMap(art => {
    const rim = ridgeFrontRim(art);
    const hangingMoss = rim && moss.get(mossSite(art, rim.mossFrame));
    return hangingMoss ? [art, hangingMoss] : [art];
  });
}

function drawClearingBackingsBeforeDirt(ordered: readonly RidgePlacement[]) {
  const backings = new Map<string, RidgePlacement>();
  const supports = new Map<string, RidgePlacement[]>();
  const site = (at: RidgePoint, elevation: number) => `${ridgePointKey(at)}:${elevation}`;
  for (const art of ordered) {
    if (art.layer === 'clearingBed') backings.set(site(art, art.elevation), art);
    if (art.layer === 'cliff') {
      const id = ridgePointKey(art);
      const stack = supports.get(id) ?? [];
      stack.push(art);
      supports.set(id, stack);
    }
  }
  if (!backings.size) return ordered;

  const drawn = new Set<RidgePlacement>();
  const result: RidgePlacement[] = [];
  const draw = (art: RidgePlacement) => {
    if (drawn.has(art)) return;
    drawn.add(art);
    result.push(art);
  };
  for (const art of ordered) {
    if (art.layer === 'terrain' && backings.has(site(art, art.elevation))) {
      // Adjacent diamonds (including their tips) overlap the recessed dirt artwork.
      for (let row = art.row - 1; row <= art.row + 1; row++) {
        for (let column = art.column - 1; column <= art.column + 1; column++) {
          const neighbor = { column, row };
          const backing = backings.get(site(neighbor, art.elevation));
          if (!backing || drawn.has(backing)) continue;
          for (const support of supports.get(ridgePointKey(neighbor)) ?? []) draw(support);
          draw(backing);
        }
      }
    }
    draw(art);
  }
  return result;
}

function drawGrassBeforeScenery(ordered: readonly RidgePlacement[]) {
  const site = (at: RidgePoint, elevation: number) => `${ridgePointKey(at)}:${elevation}`;
  const caps = new Map<string, RidgePlacement>();
  const supports = new Map<string, RidgePlacement[]>();
  for (const art of ordered) {
    if (art.layer === 'terrain' && art.frame === grassArt.frame) caps.set(site(art, art.elevation), art);
    if (art.layer === 'cliff') {
      const id = ridgePointKey(art);
      const stack = supports.get(id) ?? [];
      stack.push(art);
      supports.set(id, stack);
    }
  }

  const drawn = new Set<RidgePlacement>();
  const result: RidgePlacement[] = [];
  const draw = (art: RidgePlacement) => {
    if (drawn.has(art)) return;
    drawn.add(art);
    result.push(art);
  };
  for (const art of ordered) {
    if (art.layer === 'cropBed' || (art.layer === 'prop' && art.scatter)) {
      // A flat neighbor on the same terrace is just ground, not a foreground occluder.
      for (let row = art.row - 1; row <= art.row + 1; row++) {
        for (let column = art.column - 1; column <= art.column + 1; column++) {
          const at = { column, row };
          const cap = caps.get(site(at, art.elevation));
          if (!cap || drawn.has(cap) || !overlapsGrass(art, cap)) continue;
          for (const support of supports.get(ridgePointKey(at)) ?? []) {
            if (support.elevation < cap.elevation) draw(support);
          }
          draw(cap);
        }
      }
    }
    draw(art);
  }
  return result;
}

function overlapsGrass(art: RidgePlacement, grass: RidgePlacement) {
  const bounds = artworkBounds(art);
  if (!bounds) return false;
  const tile = projectRidge(grass, grass.elevation);
  const gapX = Math.max(0, bounds.left - tile.x, tile.x - bounds.right);
  const gapY = Math.max(0, bounds.top - tile.y, tile.y - bounds.bottom);
  const { halfWidth, halfHeight } = ridgeProjection;
  return gapX / halfWidth + gapY / halfHeight <= 1 + 1 / halfHeight;
}

function drawSceneryInFrontOfCliffs(ordered: RidgePlacement[]) {
  const cliffs = ordered.flatMap((art, index) => {
    if (art.layer !== 'ledge') return [];
    const face = /^(?:derived_double_)?cliff_(?:(corner(?:Inner)?)(?:Top)?_|top_)?(?:rock|stone)_(SE|SW)$/.exec(art.frame);
    if (!face || (face[1] && face[2] !== 'SE')) return [];
    const bounds = artworkBounds(art);
    return bounds ? [{ art, index, bounds, shape: face[1], facing: face[2] }] : [];
  });
  if (!cliffs.length) return ordered;

  const delayed = new Map<number, RidgePlacement[]>();
  const lastPropSlot = new Map<number, number>();
  const result: RidgePlacement[] = [];
  for (const [index, art] of ordered.entries()) {
    let slot = index;
    if (art.layer === 'prop') {
      // Keep scenery on each terrace back to front even when a cliff delays one prop.
      slot = Math.max(slot, lastPropSlot.get(art.elevation) ?? index);
      const bounds = artworkBounds(art);
      if (bounds) {
        for (const cliff of cliffs) {
          if (cliff.index <= slot || cliff.art.elevation !== art.elevation) continue;
          if (bounds.left >= cliff.bounds.right || bounds.right <= cliff.bounds.left ||
              bounds.top >= cliff.bounds.bottom || bounds.bottom <= cliff.bounds.top) continue;
          if (isInFrontOfCliff(art, cliff.art, cliff.shape, cliff.facing)) slot = cliff.index;
        }
      }
      lastPropSlot.set(art.elevation, slot);
    }
    if (slot > index) {
      const props = delayed.get(slot) ?? [];
      props.push(art);
      delayed.set(slot, props);
    } else {
      result.push(art, ...(delayed.get(index) ?? []));
    }
  }
  return result;
}

function isInFrontOfCliff(prop: RidgePlacement, cliff: RidgePlacement, shape: string | undefined, facing: string) {
  const { halfWidth, halfHeight } = ridgeProjection;
  const root = projectRidge(prop, prop.elevation);
  const receivingTile = projectRidge(cliff, cliff.elevation);
  const sideways = root.x + (prop.scatter?.x ?? 0) - receivingTile.x;
  // Front cliff feet meet at the back vertex of the receiving tile.
  const run = shape === 'corner' ? -Math.abs(sideways) : shape === 'cornerInner' ? Math.abs(sideways)
    : Math.max(0, facing === 'SE' ? -sideways : sideways);
  const cliffFoot = receivingTile.y - halfHeight + Math.max(-1, Math.min(run / halfWidth, 1)) * halfHeight;
  return root.y + (prop.scatter?.y ?? 0) > cliffFoot;
}

function artworkBounds(art: RidgePlacement) {
  const anchor = ridgeFrameAnchors[art.frame as keyof typeof ridgeFrameAnchors];
  if (!anchor) return;
  const { x, y, scale } = art.scatter ?? { x: 0, y: 0, scale: 1 };
  const center = projectRidge(art, art.elevation);
  const left = center.x + x - anchor.x * scale;
  const top = center.y + y - anchor.y * scale;
  return { left, top, right: left + anchor.width * scale, bottom: top + anchor.height * scale };
}

function artworkDiagonal(art: RidgePlacement) {
  const diagonal = art.column + art.row;
  return art.layer === 'prop' ? Math.round(diagonal + (art.scatter?.y ?? 0) / ridgeProjection.halfHeight) : diagonal;
}

function propGroundDepth(art: RidgePlacement) {
  if (art.layer !== 'prop') return 0;
  const diagonal = art.column + art.row;
  const fence = /^fence_(?:simple|gate)_(NE|NW|SE|SW)$/.exec(art.frame);
  if (fence) {
    // A fence sits halfway between the tile center and its back or front vertex.
    return diagonal + (fence[1] === 'NE' || fence[1] === 'NW' ? -0.5 : 0.5);
  }
  return diagonal + (art.scatter?.y ?? 0) / ridgeProjection.halfHeight;
}

function isDoubleLedge(art: RidgePlacement) {
  return art.layer === 'ledge' && art.frame.startsWith('derived_double_');
}

export function ridgeFrontRim(art: RidgePlacement) {
  if (art.layer !== 'ledge' || art.trimCliffRim) return;
  const rim = /^(derived_double_)?cliff_top_(?:rock|stone)_(SE|SW)$/.exec(art.frame);
  if (!rim) return;
  const facing = rim[2] === 'SE' ? 'SE' : 'SW';
  const mossFrame = `hanging_moss_${facing}`;
  return { facing, mossFrame, doubleHeight: Boolean(rim[1]) } as const;
}

function ledgeSide(art: RidgePlacement) {
  if (art.layer !== 'ledge') return 0;
  if (art.frame.startsWith('cliff_steps')) return 3;
  // Put the front corner cap over the ends of both straight faces.
  if (/^cliff_cornerTop_\w+_SE$/.test(art.frame)) return 2;
  // When two banks share a receiving tile, paint its right-hand face over the left-hand face.
  return art.frame.endsWith('_SW') || art.frame.endsWith('_NW') ? 1 : 0;
}

export const ridgeDirections = ['NE', 'SE', 'SW', 'NW'] as const;
export type RidgeDirection = typeof ridgeDirections[number];
const offsets: Record<RidgeDirection, RidgePoint> = {
  NE: { column: 0, row: -1 }, SE: { column: 1, row: 0 },
  SW: { column: 0, row: 1 }, NW: { column: -1, row: 0 },
};

export const ridgeStep = (direction: RidgeDirection) => offsets[direction];
export const ridgeNeighbor = (at: RidgePoint, direction: RidgeDirection) => add(at, ridgeStep(direction));
export const ridgePointKey = ({ column, row }: RidgePoint) => `${column},${row}`;
export const ridgeOpposite = (direction: RidgeDirection) => ridgeDirections[(ridgeDirections.indexOf(direction) + 2) % 4];
export const ridgeOpening = (direction: RidgeDirection) => 1 << ridgeDirections.indexOf(direction);
const axis = (direction: RidgeDirection) => ridgeOpening(direction) | ridgeOpening(ridgeOpposite(direction));
const add = (a: RidgePoint, b: RidgePoint): RidgePoint => ({ column: a.column + b.column, row: a.row + b.row });
const allEdges = 15;
const rotateMask = (mask: number, turns: number) => ((mask << turns) | (mask >> (4 - turns))) & allEdges;
export const ridgeShoreCorners = (bankEdges: number) => bankEdges | rotateMask(bankEdges, 1);

type RidgeMedium = 'bank' | 'trail' | 'water';
export type RidgeEdge = {
  medium: RidgeMedium;
  elevation: number;
  endElevation?: number;
  // Clockwise land at either end of a water edge. A regular channel has land at both ends.
  shore?: readonly [boolean, boolean];
};
type Edges = [RidgeEdge, RidgeEdge, RidgeEdge, RidgeEdge];
type TileArt = { frame: RidgeFrame; weight: number; wallFrame?: RidgeFrame };
export type RidgeTile = TileArt & { edges: Edges };

function orientedRoutes(route: 'path' | 'river') {
  const routes = new Map<number, TileArt[]>();
  function register(shape: 'EndClosed' | 'Straight' | 'Bend' | 'Split' | 'Cross', mask: number, period: number) {
    for (let turn = 0; turn < 4; turn += 1) {
      const orientation = ridgeDirections[turn];
      const openings = rotateMask(mask, turn);
      const arts = routes.get(openings) ?? [];
      const addArt = (design: string, weight: number) => {
        const frame = `ground_${route}${design}_${orientation}`;
        if (turn < period) arts.push({ frame: `derived_${frame}`, weight });
        arts.push({ frame, weight: 0.15 });
      };
      addArt(shape, 3);
      if (shape === 'EndClosed') arts.push({ frame: `ground_${route}End_${orientation}`, weight: 0.45 });
      if (shape === 'Bend') addArt('BendBank', 2);
      if (shape === 'Straight') addArt('Rocks', 1);
      routes.set(openings, arts);
    }
  }
  register('EndClosed', ridgeOpening('SW'), 4);
  register('Straight', ridgeOpening('NE') | ridgeOpening('SW'), 2);
  register('Bend', ridgeOpening('SE') | ridgeOpening('SW'), 4);
  register('Split', 15 ^ ridgeOpening('NE'), 4);
  register('Cross', 15, 1);
  return routes;
}

const trailArt = orientedRoutes('path');
const riverArt = orientedRoutes('river');

function areaArt(route: 'river' | 'path') {
  const tiles = new Map<string, TileArt[]>();
  function register(shape: string, openings: number, corners: number) {
    if (route === 'river' && shape === 'Open') {
      tiles.set(`${openings}:${corners}`, [{ frame: 'derived_ground_riverOpen_NE', weight: 1 }]);
      return;
    }
    for (const [turn, orientation] of ridgeDirections.entries()) {
      const key = `${rotateMask(openings, turn)}:${rotateMask(corners, turn)}`;
      const frame = `ground_${route}${shape}_${orientation}`;
      const art = tiles.get(key) ?? [];
      if (route === 'river' && !art.length) art.push({ frame: `derived_${frame}`, weight: 4 });
      art.push({ frame, weight: 1 });
      tiles.set(key, art);
    }
  }
  const ne = ridgeOpening('NE'), se = ridgeOpening('SE'), sw = ridgeOpening('SW');
  const shoreShapes = [
    { shape: 'Side', openings: allEdges ^ ne, corners: ne | se },
    { shape: 'SideOpen', openings: allEdges, corners: ne | se },
    { shape: 'Corner', openings: se | sw, corners: allEdges ^ sw },
    { shape: 'CornerSmall', openings: allEdges, corners: se },
    { shape: 'End', openings: sw, corners: allEdges },
  ] as const;
  register('Tile', 0, 15);
  register('Open', 15, 0);
  for (const { shape, openings, corners } of shoreShapes) register(shape, openings, corners);
  return tiles;
}

const pondArt = areaArt('river');
const plazaArt = areaArt('path');
const grassArt: TileArt = { frame: 'derived_ground_grass_NE', weight: 12 };

function terraces(cell: RidgeCell): TileArt[] {
  if (cell.elevation === 0) return [grassArt];
  return [grassArt, { ...grassArt, wallFrame: `derived_cliff_block_${cell.cliff ?? 'rock'}_SE`, weight: 1.4 }];
}

export function ridgeRampBase(cell: RidgeCell) {
  return cell.elevation - Number(cell.recessedRamp === true);
}

function slopeTile(downhill: RidgeDirection, base: number, frame: RidgeFrame, carriesTrail: boolean, recessed: boolean): RidgeTile {
  const low = ridgeDirections.indexOf(downhill);
  // Clockwise from the back vertex; the two vertices on the downhill edge stay at the base.
  const corners = ridgeDirections.map((_, index) => base + Number(index !== low && index !== (low + 1) % 4));
  const edges = ridgeDirections.map((direction, index): RidgeEdge => {
    const landing = direction === downhill || direction === ridgeOpposite(downhill);
    if (recessed && !landing) return { medium: 'bank', elevation: base + 1 };
    if (carriesTrail && landing) return { medium: 'trail', elevation: corners[index] };
    return { medium: 'bank', elevation: corners[index], endElevation: corners[(index + 1) % 4] };
  }) as Edges;
  return { frame, weight: 1, edges };
}

export function ridgeTileVariants(cell: RidgeCell): RidgeTile[] {
  const { ground, elevation, openings, crossing, slope, shoreCorners, pathCorners, trailEnds = 0 } = cell;
  if (!Number.isInteger(elevation) || elevation < 0 || !Number.isInteger(openings) || openings < 0 || openings > allEdges) return [];
  if (shoreCorners !== undefined && ground !== 'pond') return [];
  if (pathCorners !== undefined && (ground !== 'trail' || slope)) return [];
  if (trailEnds && (ground !== 'trail' || slope || pathCorners !== undefined || (openings & trailEnds) !== trailEnds)) return [];
  if (crossing && (ground !== 'river' || openings !== (allEdges ^ axis(crossing)))) return [];
  if (cell.recessedRamp && (ground !== 'grass' || !slope || elevation === 0)) return [];
  if (slope) {
    const carriesTrail = ground === 'trail' && openings === axis(slope);
    if (carriesTrail || (ground === 'grass' && openings === 0)) {
      const shape = cell.recessedRamp ? 'blockSlopeWalls' : 'blockSlope';
      const materials: RidgeCliff[] = cell.recessedRamp ? [cell.cliff ?? 'rock'] : ['rock', 'stone'];
      return materials.map(material =>
        slopeTile(slope, ridgeRampBase(cell), `cliff_${shape}_${material}_${slope}`, carriesTrail, cell.recessedRamp === true));
    }
    return [];
  }
  const corners = shoreCorners ?? pathCorners ?? ridgeShoreCorners(allEdges ^ openings);
  const pond = ground === 'pond' ? pondArt.get(`${openings}:${corners}`) : undefined;
  const visibleOpenings = openings & ~trailEnds;
  const art = ground === 'trail' ? pathCorners === undefined ? trailArt.get(visibleOpenings) : plazaArt.get(`${openings}:${corners}`)
    : ground === 'river' ? riverArt.get(openings)
    : ground === 'pond' ? pond
    : openings === 0 ? terraces(cell) : undefined;
  if (!art) return [];
  const edges = ridgeDirections.map((direction, index): RidgeEdge => {
    const bit = ridgeOpening(direction);
    if (crossing && (axis(crossing) & bit)) return { medium: 'trail', elevation };
    if (!(openings & bit)) return { medium: 'bank', elevation };
    if (ground === 'pond' || pathCorners !== undefined) return {
      medium: ground === 'pond' ? 'water' : 'trail', elevation,
      shore: [!!(corners & bit), !!(corners & (1 << ((index + 1) % 4)))],
    };
    return { medium: ground === 'trail' ? 'trail' : 'water', elevation };
  }) as Edges;
  return art.filter(variant => !trailEnds || !variant.frame.includes('ground_pathEnd_'))
    .map(variant => ({ ...variant, edges }));
}

export function ridgeEdgesJoin(a: RidgeEdge, b: RidgeEdge, cascade = false) {
  if (a.medium !== b.medium) return false;
  const drop = Math.abs(a.elevation - b.elevation);
  if (a.medium !== 'bank') {
    const [fromStart, fromEnd] = a.shore ?? [true, true];
    const [toStart, toEnd] = b.shore ?? [true, true];
    if (fromStart !== toEnd || fromEnd !== toStart) return false;
  }
  if (cascade) return a.medium === 'water' && drop === 1;
  if (a.medium !== 'bank') return drop === 0;
  const start = a.elevation - (b.endElevation ?? b.elevation);
  const end = (a.endElevation ?? a.elevation) - b.elevation;
  return start * end >= 0;
}

export function ridgeCanonicalTile(cell: RidgeCell): RidgeTile | undefined {
  return ridgeTileVariants(cell)[0];
}

export function ridgeTerrainPlacements(point: RidgePoint, cell: RidgeCell, tile = ridgeCanonicalTile(cell)): RidgePlacement[] {
  if (!tile) throw new Error(`Unsupported Nature Trails terrain at ${ridgePointKey(point)}`);
  const placements: RidgePlacement[] = [];
  const surfaceElevation = ridgeRampBase(cell);
  for (let elevation = 0; elevation < surfaceElevation; elevation += 1) {
    const frame = tile.wallFrame ?? `derived_cliff_block_${cell.cliff ?? 'rock'}_NE`;
    placements.push({ ...point, elevation, frame, layer: 'cliff', tint: cell.tint });
  }
  if (cell.slope) {
    placements.push({ ...point, elevation: surfaceElevation, frame: 'derived_ground_grass_NE', layer: 'underlay', tint: cell.tint });
  // A solid bed supports recessed trail grooves, including where they meet bridges.
  } else if (cell.ground === 'trail' || cell.crossing || (cell.ground !== 'grass' && !tile.frame.startsWith('derived_'))) {
    // Raised clearing seams need their dirt backing above the cliff supports on that diagonal.
    const layer = cell.elevation > 0 && cell.pathCorners !== undefined ? 'clearingBed' : 'underlay';
    placements.push({ ...point, elevation: cell.elevation, frame: 'derived_ground_routeBed_NE', layer, tint: cell.tint });
  }
  placements.push({ ...point, elevation: surfaceElevation, frame: tile.frame, layer: cell.slope ? 'slope' : 'terrain', tint: cell.tint });
  return placements;
}

type FootprintCell = RidgePoint & { ground: RidgeGround; rise: number; openings: number; crossing?: RidgeCell['crossing'] };
type Connection = RidgePoint & { direction: RidgeDirection; medium: 'trail' | 'water' };
export type RidgeFeature = 'bridge' | 'cascade' | 'camp';
export type RidgeModule = {
  feature: RidgeFeature;
  orientation: RidgeDirection;
  footprint: readonly FootprintCell[];
  connections: readonly Connection[];
  sprites: readonly RidgePlacement[];
};
export type RidgeFeatureInstance = {
  feature: RidgeFeature;
  orientation: RidgeDirection;
  origin: RidgePoint;
  reserved: RidgePoint[];
  connections: Connection[];
  placements: RidgePlacement[];
};

const origin = { column: 0, row: 0 };
const cell = (point: RidgePoint, ground: RidgeGround, openings = 0, rise = 0): FootprintCell =>
  ({ ...point, ground, openings, rise });
const sprite = (point: RidgePoint, frame: RidgeFrame, layer: RidgeLayer, elevation = 0): RidgePlacement =>
  ({ ...point, frame, layer, elevation });

function bridge(orientation: 'NE' | 'SE', channel: RidgeDirection): RidgeModule {
  const back = ridgeOpposite(orientation);
  const banks = [orientation, back].map(direction => cell(ridgeStep(direction), 'trail', axis(direction)));
  return {
    feature: 'bridge', orientation,
    footprint: [{ ...cell(origin, 'river', axis(channel)), crossing: orientation }, ...banks],
    connections: [
      ...[orientation, back].map((direction): Connection => ({ ...ridgeStep(direction), direction, medium: 'trail' })),
      { ...origin, direction: channel, medium: 'water' },
      { ...origin, direction: ridgeOpposite(channel), medium: 'water' },
    ],
    sprites: [sprite(origin, orientation === 'NE' ? 'bridge_wood_SE' : 'bridge_wood_NE', 'bridge')],
  };
}

function cascade(orientation: RidgeDirection): RidgeModule {
  const back = ridgeOpposite(orientation);
  const lower = ridgeStep(orientation);
  return {
    feature: 'cascade', orientation,
    footprint: [cell(origin, 'river', axis(orientation), 1), cell(lower, 'river', axis(orientation))],
    connections: [
      { ...origin, direction: back, medium: 'water' },
      { ...lower, direction: orientation, medium: 'water' },
    ],
    // The waterfall art is registered against the receiving tile's back edge.
    sprites: [sprite(lower, `cliff_waterfallTop_rock_${orientation}`, 'cascade')],
  };
}

function camp(orientation: RidgeDirection): RidgeModule {
  const tent = ridgeStep(ridgeOpposite(orientation));
  const side = ridgeDirections[(ridgeDirections.indexOf(orientation) + 1) % 4];
  const fire = add(tent, ridgeStep(side));
  return {
    feature: 'camp', orientation,
    footprint: [cell(origin, 'trail', ridgeOpening(orientation)), cell(tent, 'grass'), cell(fire, 'grass')],
    connections: [{ ...origin, direction: orientation, medium: 'trail' }],
    sprites: [sprite(tent, `tent_detailedOpen_${orientation}`, 'prop'), sprite(fire, 'campfire_stones_NE', 'prop')],
  };
}

export const ridgeModules = {
  bridge: [bridge('NE', 'SE'), bridge('SE', 'NE')],
  cascade: (['SE', 'SW', 'NE', 'NW'] as const).map(cascade),
  camp: ridgeDirections.map(camp),
} satisfies Record<RidgeFeature, RidgeModule[]>;

function choose<T>(items: readonly T[], random: () => number) {
  return items[Math.floor(random() * items.length)];
}

export function varyRidgeModuleArtwork(feature: RidgeFeatureInstance, random: () => number): RidgeFeatureInstance {
  const [first, second] = feature.placements;
  const { orientation } = feature;
  if (feature.feature === 'camp') {
    const shelter = choose(['tent_detailedOpen', 'tent_detailedClosed', 'tent_smallOpen', 'tent_smallClosed', 'bed', 'bed_floor'], random);
    const fire = choose(['bricks', 'logs', 'planks', 'stones'], random);
    return { ...feature, placements: [
      { ...first, frame: `${shelter}_${orientation}` },
      { ...second, frame: `campfire_${fire}_${orientation}` },
    ] };
  }
  if (feature.feature === 'cascade') {
    const stone = random() < 0.68 ? 'rock' : 'stone';
    return { ...feature, placements: [{ ...first, frame: `cliff_waterfallTop_${stone}_${orientation}` }] };
  }
  const across = orientation === 'NE' ? 'SE' : 'NE';
  const facing = random() < 0.5 ? across : ridgeOpposite(across);
  const material = choose(['wood', 'stone', 'woodRound', 'stoneRound'], random);
  if (random() < 0.7) {
    const narrow = random() < 0.2 ? 'Narrow' : '';
    return { ...feature, placements: [{ ...first, frame: `bridge_${material}${narrow}_${facing}` }] };
  }
  const nearEnd = orientation === 'NE' ? 'SE' : 'SW';
  const ends = [orientation, ridgeOpposite(orientation)].map((bank, index) => ({
    ...first, ...add(feature.origin, ridgeStep(bank)),
    frame: `bridge_side_${material}_${index === 0 ? nearEnd : ridgeOpposite(nearEnd)}`,
  }));
  return { ...feature, placements: [{ ...first, frame: `bridge_center_${material}_${facing}` }, ...ends] };
}

type FindRidgeCell = (point: RidgePoint) => RidgeCell | undefined;
const samePoint = (a: RidgePoint, b: RidgePoint) => a.column === b.column && a.row === b.row;

// Pass the whole board, or just changed cells to check an edit and its neighboring joins.
export function ridgeHasCanonicalFill(
  points: Iterable<RidgePoint>, findCell: FindRidgeCell, features: readonly RidgeFeatureInstance[] = [],
) {
  for (const point of points) {
    const cell = findCell(point);
    const tile = cell && ridgeCanonicalTile(cell);
    if (!tile) return false;
    for (const [index, direction] of ridgeDirections.entries()) {
      const next = add(point, ridgeStep(direction));
      const neighbor = findCell(next);
      if (!neighbor) continue;
      const edge = tile.edges[index];
      const opposite = ridgeCanonicalTile(neighbor)?.edges[(index + 2) % 4];
      if (!opposite) return false;
      const downhill = features.some(feature => feature.feature === 'cascade' &&
        feature.orientation === direction && samePoint(feature.origin, point));
      const uphill = features.some(feature => feature.feature === 'cascade' &&
        feature.orientation === ridgeOpposite(direction) && samePoint(feature.origin, next));
      if (downhill && edge.elevation !== opposite.elevation + 1) return false;
      if (uphill && opposite.elevation !== edge.elevation + 1) return false;
      if (!ridgeEdgesJoin(edge, opposite, downhill || uphill)) return false;
    }
  }
  return true;
}

export function fitRidgeModule(
  recipe: RidgeModule,
  at: RidgePoint,
  findCell: FindRidgeCell,
  occupied: ReadonlySet<string>,
): RidgeFeatureInstance | undefined {
  const first = findCell(at);
  if (!first) return;
  const base = first.elevation - recipe.footprint[0].rise;
  const reserved = recipe.footprint.map(requirement => add(at, requirement));
  for (const [index, point] of reserved.entries()) {
    const actual = findCell(point);
    const required = recipe.footprint[index];
    if (!actual || actual.slope || occupied.has(ridgePointKey(point)) || actual.ground !== required.ground ||
      actual.elevation !== base + required.rise || actual.openings !== required.openings ||
      actual.crossing !== required.crossing || !ridgeCanonicalTile(actual)) return;
  }
  const connections = recipe.connections.map(connection => ({ ...connection, ...add(at, connection) }));
  for (const { column, row, direction, medium } of connections) {
    const from = findCell({ column, row });
    const to = findCell(add({ column, row }, ridgeStep(direction)));
    const source = from && ridgeCanonicalTile(from)?.edges[ridgeDirections.indexOf(direction)];
    const target = to && ridgeCanonicalTile(to)?.edges[ridgeDirections.indexOf(ridgeOpposite(direction))];
    if (!source || !target || source.medium !== medium || !ridgeEdgesJoin(source, target)) return;
  }
  const placements = recipe.sprites.map(art => ({ ...art, ...add(at, art), elevation: base + art.elevation,
    ...(art.layer === 'cascade' ? { tint: first.tint } : {}),
  }));
  return { feature: recipe.feature, orientation: recipe.orientation, origin: at, reserved, connections, placements };
}
