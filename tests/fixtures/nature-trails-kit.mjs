import { orderRidgeArtwork } from '../../src/puzzles/natureTrails/ridgeArtworkOrder.ts';
import { ridgeFrameAnchors } from '../../src/puzzles/natureTrails/assets/ridgeFrameAnchors.ts';
import { placeRidgeCliffArtwork } from '../../src/puzzles/natureTrails/ridgeCliffArtwork.ts';
import {
  fitRidgeModule, projectRidge, ridgeDirections, ridgeHasCanonicalFill, ridgeModules,
  ridgeOpening, ridgePointKey, ridgeShoreCorners, ridgeStep, ridgeTerrainPlacements,
} from '../../src/puzzles/natureTrails/ridgeModules.ts';

const point = (column, row) => ({ column, row });
const near = (at, offset) => point(at.column + offset.column, at.row + offset.row);

export function visibleRidgeFrames({ placements, framing }, { width, height }) {
  return placements.flatMap(placement => {
    const { frame, elevation, scatter = { x: 0, y: 0, scale: 1 } } = placement;
    const projected = projectRidge(placement, elevation);
    const anchor = ridgeFrameAnchors[frame];
    const left = framing.x + (projected.x + scatter.x - anchor.x * scatter.scale) * framing.scale;
    const top = framing.y + (projected.y + scatter.y - anchor.y * scatter.scale) * framing.scale;
    const right = left + anchor.width * framing.scale * scatter.scale;
    const bottom = top + anchor.height * framing.scale * scatter.scale;
    return right > 0 && bottom > 0 && left < width && top < height ? [{ frame, page: anchor.page }] : [];
  });
}

export function frameRidgeFixture(artwork, { width, height }) {
  const bounds = artwork.map(placement => {
    const { x, y } = projectRidge(placement, placement.elevation);
    const { x: offsetX, y: offsetY, scale } = placement.scatter ?? { x: 0, y: 0, scale: 1 };
    const anchor = ridgeFrameAnchors[placement.frame];
    const left = x + offsetX - anchor.x * scale;
    const top = y + offsetY - anchor.y * scale;
    return { left, top, right: left + anchor.width * scale, bottom: top + anchor.height * scale };
  });
  const left = Math.min(...bounds.map(box => box.left));
  const top = Math.min(...bounds.map(box => box.top));
  const right = Math.max(...bounds.map(box => box.right));
  const bottom = Math.max(...bounds.map(box => box.bottom));
  const scale = Math.min(1, width / (right - left), height / (bottom - top));
  return { placements: orderRidgeArtwork(artwork), framing: { scale, x: -left * scale, y: -top * scale } };
}

export function ridgePageProbe(viewport) {
  const ground = { ...point(0, 0), frame: 'derived_ground_grass_NE', elevation: 0, layer: 'terrain' };
  const fixture = frameRidgeFixture([ground], viewport);
  const terrainPage = ridgeFrameAnchors[ground.frame].page;
  const offscreen = dryRidgeFixture().filter(({ frame }) => ridgeFrameAnchors[frame].page !== terrainPage);
  fixture.placements.push(...offscreen.map(placement => ({ ...placement, column: placement.column + 100 })));
  return fixture;
}

export function ridgeTreeSeamFixture() {
  const grass = { ground: 'grass', openings: 0, elevation: 1 };
  const tree = { ...point(0, 0), elevation: 1, layer: 'prop', frame: 'tree_pineDefaultA_NE',
    scatter: { x: 29, y: 15, scale: 1 } };
  return [...ridgeTerrainPlacements(point(0, 0), grass), ...ridgeTerrainPlacements(point(1, 0), grass), tree];
}

export function ridgeTreeCornerFixture() {
  const grass = { ground: 'grass', openings: 0, elevation: 0, cliff: 'stone' };
  const lower = [point(0, 1), point(1, 0), point(1, 1)].map(at => ({ ...at, ...grass }));
  const cells = [{ ...point(0, 0), ...grass, elevation: 1 }, ...lower];
  const tree = { ...point(0, 1), elevation: 0, layer: 'prop', frame: 'tree_fat_darkh_NE',
    scatter: { x: 38, y: 12, scale: 1 } };
  const find = at => cells.find(cell => ridgePointKey(at) === ridgePointKey(cell));
  return [...cells.flatMap(cell => ridgeTerrainPlacements(cell, cell)),
    ...placeRidgeCliffArtwork(cells, find, new Set(), () => 1), tree];
}

export function ridgeHeightJoinFixture(mirror) {
  const cells = [];
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      const [across, along] = mirror ? [row, column] : [column, row];
      const elevation = across === 0 ? 2 : along < 2 ? 1 : 0;
      cells.push({ column, row, ground: 'grass', openings: 0, elevation, cliff: 'stone' });
    }
  }
  const find = at => cells.find(cell => ridgePointKey(at) === ridgePointKey(cell));
  return [...cells.flatMap(cell => ridgeTerrainPlacements(cell, cell)),
    ...placeRidgeCliffArtwork(cells, find, new Set(), () => 1)];
}

export function ridgeRampCornerCells(mirror) {
  const grass = { ground: 'grass', openings: 0, cliff: 'rock' };
  return [
    { ...point(0, 0), ground: 'pond', openings: 0, shoreCorners: 15, elevation: 0 },
    { ...grass, ...point(-1, 0), elevation: 1, ...(mirror ? {} : { slope: 'SW' }) },
    { ...grass, ...point(0, -1), elevation: 1, ...(mirror ? { slope: 'SE' } : {}) },
    { ...grass, ...point(-1, -1), elevation: 1 },
    { ...grass, ...point(0, 1), elevation: 0 },
    { ...grass, ...point(1, 0), elevation: 0 },
  ];
}

export function ridgeRampCornerFixture(mirror) {
  const cells = ridgeRampCornerCells(mirror);
  const find = at => cells.find(cell => ridgePointKey(at) === ridgePointKey(cell));
  return [...cells.flatMap(cell => ridgeTerrainPlacements(cell, cell)),
    ...placeRidgeCliffArtwork(cells, find, new Set(), () => 1)];
}

export function ridgeStairCells(cliff, withRamp = false) {
  const high = new Set(['-1,-1', '-1,0', '0,-1', '-1,1', '1,-1']);
  const cells = [];
  for (let row = -2; row <= 3; row++) {
    for (let column = -2; column <= 3; column++) {
      const at = point(column, row);
      const ramp = withRamp && column === 0 && row === 2;
      cells.push({ ...at, ground: 'grass', openings: 0, cliff,
        elevation: Number(ramp || high.has(ridgePointKey(at))),
        ...(ramp ? { recessedRamp: true, slope: 'SE' } : {}) });
    }
  }
  return cells;
}

export function ridgeStairFixture(withRamp) {
  const cells = ridgeStairCells('stone', withRamp);
  const find = at => cells.find(cell => ridgePointKey(cell) === ridgePointKey(at));
  return [...cells.flatMap(cell => ridgeTerrainPlacements(cell, cell)),
    ...placeRidgeCliffArtwork(cells, find, new Set(), () => 1, () => true, () => 0)];
}

export function ridgeTerraceSurfaceFixture(elevation, water) {
  const artwork = [];
  const size = water ? 10 : 5;
  const center = Math.floor(size / 2);
  const grass = { ground: 'grass', openings: 0, elevation };
  const feature = water ? { ground: 'pond', openings: 0, shoreCorners: 15, elevation }
    : { ground: 'trail', openings: 0, pathCorners: 15, elevation };
  const channel = [
    { ground: 'river', openings: ridgeOpening('SW'), elevation },
    { ground: 'river', openings: ridgeOpening('NE') | ridgeOpening('SW'), elevation },
    { ground: 'river', openings: ridgeOpening('NE'), elevation },
  ];
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      let cell = column === center && row === center ? feature : grass;
      if (water === 'stream' && column === center) cell = channel[row - center + 1] ?? grass;
      artwork.push(...ridgeTerrainPlacements(point(column, row), cell));
    }
  }
  return artwork;
}

export function ridgeTreeCliffFixture(mirror) {
  const grass = { ground: 'grass', openings: 0, elevation: 1, cliff: 'stone' };
  const receiving = { ...point(0, 0), ...grass };
  const root = { ...(mirror ? point(-1, 0) : point(0, -1)), ...grass };
  const wall = { ...(mirror ? point(0, -1) : point(-1, 0)), ...grass, elevation: 3 };
  const cells = [receiving, root, wall];
  const find = at => cells.find(cell => ridgePointKey(at) === ridgePointKey(cell));
  const tree = { ...root, layer: 'prop', frame: 'tree_fat_darkh_NE', scatter: { x: mirror ? 29 : -29, y: 9, scale: 1 } };
  return [...cells.flatMap(cell => ridgeTerrainPlacements(point(cell.column, cell.row), cell)),
    ...placeRidgeCliffArtwork(cells, find, new Set(), () => 1), tree];
}

function patch(columns, rows, elevationAt) {
  const cells = new Map();
  const put = (at, cell) => cells.set(ridgePointKey(at), { ...at, ...cell });
  const find = at => cells.get(ridgePointKey(at));
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      put(point(column, row), { ground: 'grass', elevation: elevationAt(column, row), openings: 0 });
    }
  }

  function carve(ground, coordinates) {
    const route = coordinates.map(([column, row]) => point(column, row));
    for (const [index, at] of route.entries()) {
      const edges = ridgeDirections.filter(direction => [route[index - 1], route[index + 1]].some(neighbor =>
        neighbor && ridgePointKey(neighbor) === ridgePointKey(near(at, ridgeStep(direction)))));
      put(at, { ...find(at), ground, openings: edges.reduce((mask, direction) => mask | ridgeOpening(direction), 0) });
    }
  }

  const modules = [];
  const reserved = new Set();
  function install(recipe, column, row) {
    const module = fitRidgeModule(recipe, point(column, row), find, reserved);
    if (!module) throw new Error(`Invalid ${recipe.feature} fixture site`);
    for (const at of module.reserved) reserved.add(ridgePointKey(at));
    modules.push(module);
  }

  function finish(decorations) {
    if (!ridgeHasCanonicalFill(cells.values(), find, modules)) throw new Error('Illegal fixture terrain join');
    return [
      ...[...cells.values()].flatMap(cell => ridgeTerrainPlacements(point(cell.column, cell.row), cell)),
      ...modules.flatMap(module => module.placements),
      ...decorations.map(([column, row, frame]) => {
        const at = point(column, row);
        if (reserved.has(ridgePointKey(at)) || find(at)?.ground !== 'grass') throw new Error('Blocked fixture decoration');
        return { ...at, frame, elevation: find(at).elevation, layer: 'prop' };
      }),
    ];
  }
  return { put, find, carve, install, finish };
}

export function dryRidgeFixture() {
  const dry = patch(6, 5, (column, row) => Number(column <= 2 && row <= 1));
  dry.put(point(3, 0), { ground: 'grass', elevation: 0, openings: 0, slope: 'SE' });
  dry.carve('trail', [[1, 1], [2, 1], [3, 1], [4, 1], [4, 2], [3, 2], [2, 2], [2, 3], [2, 4], [3, 4]]);
  dry.put(point(3, 1), { ...dry.find(point(3, 1)), slope: 'SE' });
  dry.put(point(2, 1), { ...dry.find(point(2, 1)), trailEnds: ridgeOpening('SE') });
  dry.put(point(4, 1), { ...dry.find(point(4, 1)), trailEnds: ridgeOpening('NW') });
  dry.install(ridgeModules.camp[3], 3, 4);
  return dry.finish([
    [0, 0, 'tree_pineTallA_NE'], [1, 0, 'tree_thin_dark_NE'], [0, 1, 'tree_pineSmallB_NE'],
    [5, 4, 'grass_leafs_NE'], [0, 3, 'rock_largeA_NE'],
    [1, 4, 'flower_yellowA_NE'], [3, 3, 'plant_bushDetailed_NE'], [5, 1, 'tree_pineTallA_NE'],
    [0, 4, 'crop_carrot_NE'], [5, 3, 'crop_turnip_SW'],
  ]);
}

export function wetRidgeFixture() {
  const wet = patch(8, 5, column => Number(column <= 1));
  wet.carve('river', [[0, 2], [1, 2], [2, 2], [3, 2], [4, 2], [5, 2]]);
  wet.carve('trail', [[4, 0], [4, 1], [4, 2], [4, 3], [4, 4]]);
  wet.put(point(4, 2), { ground: 'river', elevation: 0, openings: ridgeOpening('NW') | ridgeOpening('SE'), crossing: 'NE' });
  wet.put(point(1, 0), { ...wet.find(point(1, 0)), cliff: 'stone' });
  for (let row = 1; row <= 3; row += 1) {
    for (let column = 5; column <= 7; column += 1) {
      const at = point(column, row);
      const banks = ridgeDirections.reduce((mask, direction) => {
        const next = near(at, ridgeStep(direction));
        return next.row < 1 || next.row > 3 || next.column < 5 || next.column > 7
          ? mask | ridgeOpening(direction) : mask;
      }, 0);
      const inlet = row === 2 && column === 5;
      wet.put(at, { ground: 'pond', elevation: 0, openings: inlet ? 15 : 15 ^ banks, shoreCorners: ridgeShoreCorners(banks) });
    }
  }
  wet.install(ridgeModules.cascade[0], 1, 2);
  wet.install(ridgeModules.bridge[0], 4, 2);
  return wet.finish([
    [0, 1, 'tree_pineTallA_NE'], [1, 1, 'tree_pineSmallB_NE'], [0, 3, 'rock_largeA_NE'],
    [1, 4, 'tree_oak_fall_NE'], [2, 3, 'grass_leafs_NE'], [3, 3, 'plant_bushDetailed_NE'],
    [5, 0, 'tree_oak_NE'], [5, 4, 'mushroom_redGroup_NE'],
  ]);
}
