import { orderRidgeArtwork } from './ridgeArtworkOrder.ts';
import type { Size } from '../../domain/geometry.ts';
import { seededRandom } from '../../domain/seededRandom.ts';
import { placeRidgeDecorations } from './ridgeAssetRules.ts';
import { placeRidgeCliffArtwork, placeRidgeCliffMoss } from './ridgeCliffArtwork.ts';
import { ridgePointKey, ridgeTerrainPlacements, varyRidgeModuleArtwork } from './ridgeModules.ts';
import type { RidgeFeatureInstance, RidgePlacement, RidgePoint } from './ridgeModules.ts';
import { selectRidgeTiles } from './ridgeSurfaceArtwork.ts';
import { generateRidgeTerrain } from './ridgeTerrain.ts';
import type { FocalRegion, RidgeFraming, TerrainCell, Waterway } from './ridgeTerrain.ts';

export type { RidgeFraming } from './ridgeTerrain.ts';

export type RidgeEffectAnchor = RidgePoint & {
  elevation: number;
  kind: 'water' | 'cascade' | 'leaves';
  layer: 'terrain' | 'cascade';
};
export type RidgeLayout = {
  framing: RidgeFraming;
  cells: TerrainCell[];
  placements: RidgePlacement[];
  features: RidgeFeatureInstance[];
  effects: RidgeEffectAnchor[];
  focalRegions: FocalRegion[];
  waterway?: Waterway;
};

type RidgeTerrain = ReturnType<typeof generateRidgeTerrain>;

export function generateNatureTrails(viewport: Size, seed: number): RidgeLayout {
  const terrain = generateRidgeTerrain(viewport, seed);
  const artwork = assembleRidgeArtwork(terrain, seed);
  return {
    framing: terrain.grid.framing,
    ...artwork,
    effects: collectEffects(terrain),
    focalRegions: terrain.board.focalRegions,
    waterway: terrain.waterway,
  };
}

function assembleRidgeArtwork({ grid, board, insideStairRandom }: RidgeTerrain, seed: number) {
  const cells = [...board.cells.values()];
  const tiles = selectRidgeTiles(cells, board.reserved, (seed ^ 0x85ebca6b) >>> 0);
  const terrain = cells.flatMap((cell, index) => ridgeTerrainPlacements({ column: cell.column, row: cell.row }, cell, tiles[index]));
  const pondFrames = new Map(cells.flatMap((cell, index) => cell.ground === 'pond'
    ? [[ridgePointKey(cell), tiles[index].frame] as const] : []));
  const steppedRidge = seededRandom((seed ^ 0x54a3f73b) >>> 0)() < 0.5;
  const ledges = placeRidgeCliffArtwork(cells, board.find, board.reserved, seededRandom((seed ^ 0x3c6ef372) >>> 0),
    grid.inFrame, insideStairRandom, steppedRidge);
  const landmarkRandom = seededRandom((seed ^ 0xc2b2ae35) >>> 0);
  const features = board.features.map(feature => varyRidgeModuleArtwork(feature, landmarkRandom));
  const structures = features.flatMap(feature => feature.placements);
  const decorationExclusions = new Set(board.reserved);
  for (const ledge of ledges) {
    if (/^cliff_(?:cornerLarge|steps)/.test(ledge.frame)) decorationExclusions.add(ridgePointKey(ledge));
  }
  const moss = placeRidgeCliffMoss(ledges, decorationExclusions, seededRandom((seed ^ 0xbb67ae85) >>> 0));
  const props = placeRidgeDecorations(cells, decorationExclusions, seededRandom((seed ^ 0x9e3779b9) >>> 0), grid.inFrame, pondFrames);
  const placements = orderRidgeArtwork([...terrain, ...ledges, ...moss, ...structures, ...props]);
  return { cells, placements, features };
}

function collectEffects({ grid, board, waterway }: RidgeTerrain): RidgeEffectAnchor[] {
  const effects: RidgeEffectAnchor[] = [];
  for (const cell of board.cells.values()) {
    if ((cell.ground === 'river' || cell.ground === 'pond') && !board.reserved.has(ridgePointKey(cell)) &&
        grid.inFrame(cell, cell.elevation, 30)) {
      effects.push({ column: cell.column, row: cell.row, elevation: cell.elevation, kind: 'water', layer: 'terrain' });
    }
  }
  for (const feature of board.features) {
    if (feature.feature !== 'cascade') continue;
    const [face] = feature.placements;
    effects.push({ column: face.column, row: face.row, elevation: face.elevation, kind: 'cascade', layer: 'cascade' });
  }
  if (!waterway) {
    for (const region of board.focalRegions) {
      const elevation = board.find(region)!.elevation;
      if (grid.inFrame(region, elevation, 32)) {
        effects.push({ column: region.column, row: region.row, elevation, kind: 'leaves', layer: 'terrain' });
      }
    }
  }
  return effects;
}
