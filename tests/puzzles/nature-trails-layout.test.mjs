import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ridgeFrameAnchors } from '../../src/puzzles/natureTrails/assets/ridgeFrameAnchors.ts';
import { placeRidgeCliffArtwork } from '../../src/puzzles/natureTrails/ridgeCliffArtwork.ts';
import { findTrailRoute } from '../../src/puzzles/natureTrails/ridgeTrailRoute.ts';
import { generateNatureTrails } from '../../src/puzzles/natureTrails/ridgeLayout.ts';
import {
  fitRidgeModule, orderRidgeArtwork, projectRidge, ridgeCanonicalTile, ridgeDirections, ridgeHasCanonicalFill,
  ridgeEdgesJoin, ridgeModules, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeRampBase, ridgeStep, ridgeTerrainPlacements,
  ridgeTileVariants,
} from '../../src/puzzles/natureTrails/ridgeModules.ts';
import { ridgeRampCornerCells, ridgeStairCells } from '../fixtures/nature-trails-kit.mjs';

const roomy = { width: 1920, height: 1080 };
const compact = { width: 500, height: 320 };
const viewports = [roomy, { width: 1280, height: 720 }, { width: 720, height: 960 }, compact, { width: 320, height: 200 }];
const seeds = Array.from({ length: 64 }, (_, seed) => seed);
const near = ({ column, row }, direction) => {
  const step = ridgeStep(direction);
  return { column: column + step.column, row: row + step.row };
};
const key = ridgePointKey;

function networkFrom(start, find, medium) {
  const visited = new Set([key(start)]);
  const queue = [start];
  for (const at of queue) {
    const tile = ridgeCanonicalTile(find(at));
    for (const [index, direction] of ridgeDirections.entries()) {
      if (tile.edges[index].medium !== medium) continue;
      const next = near(at, direction);
      if (!find(next) || visited.has(key(next))) continue;
      if (medium === 'trail') {
        const opposite = ridgeDirections.indexOf(ridgeOpposite(direction));
        if (!ridgeEdgesJoin(tile.edges[index], ridgeCanonicalTile(find(next)).edges[opposite])) continue;
      }
      visited.add(key(next));
      queue.push(next);
    }
  }
  return visited;
}

function checkWater({ cells, waterway, features, effects }, find) {
  const water = cells.filter(cell => cell.ground === 'river' || cell.ground === 'pond');
  const cascades = features.filter(feature => feature.feature === 'cascade');
  if (!waterway) {
    assert.equal(water.length, 0);
    assert.ok(effects.every(effect => effect.kind === 'leaves'));
    return;
  }
  assert.ok(effects.some(effect => effect.kind === 'water'));
  assert.ok(effects.every(effect => effect.kind !== 'leaves'));
  if (waterway.kind === 'pond') {
    assert.equal(water.length, waterway.basin.length);
    assert.equal(cascades.length, 0);
    assert.ok(water.every(cell => cell.ground === 'pond' && cell.elevation === water[0].elevation));
    assert.equal(networkFrom(waterway.basin[0], find, 'water').size, water.length);
    return;
  }
  const { course, outlet, tributaries = [] } = waterway;
  assert.equal(water.length, course.length + tributaries.reduce((count, arm) => count + arm.length - 1, 0));
  for (const arm of tributaries) {
    assert.ok(course.some(at => key(at) === key(arm.at(-1))));
    for (const [index, at] of arm.slice(0, -1).entries()) {
      const here = find(at);
      const next = arm[index + 1];
      const heading = ridgeDirections.find(direction => key(near(at, direction)) === key(next));
      assert.equal(here.ground, 'river');
      assert.ok(heading && (here.openings & ridgeOpening(heading)));
      assert.equal(here.elevation, find(next).elevation);
    }
  }
  const drops = new Set(cascades.map(feature => key(feature.origin)));
  for (const [index, at] of course.entries()) {
    const here = find(at);
    assert.equal(here.ground, 'river');
    const next = course[index + 1];
    if (!next) {
      assert.equal(find(near(at, outlet)), undefined);
      assert.ok(here.openings & ridgeOpening(outlet));
      continue;
    }
    const heading = ridgeDirections.find(direction => key(near(at, direction)) === key(next));
    assert.ok(['SE', 'SW'].includes(heading), `Creek must flow south from ${key(at)} to ${key(next)}`);
    assert.ok(here.openings & ridgeOpening(heading));
    assert.ok(find(next).openings & ridgeOpening(ridgeOpposite(heading)));
    assert.equal(here.elevation - find(next).elevation, Number(drops.delete(key(at))));
  }
  assert.equal(drops.size, 0);
  assert.equal(networkFrom(course[0], find, 'water').size, water.length);
}

function checkLandmarks({ cells, features, placements }, find) {
  const trail = cells.filter(cell => (cell.ground === 'trail' && cell.openings) || cell.crossing);
  const reached = trail.length ? networkFrom(trail[0], find, 'trail') : new Set();
  assert.equal(reached.size, trail.length, 'All trail cells, including bridge decks, are connected');
  const reserved = new Set();
  const featureArt = new Set(features.flatMap(feature => feature.placements));
  for (const feature of features) {
    const recipe = ridgeModules[feature.feature].find(module => module.orientation === feature.orientation);
    const fitted = fitRidgeModule(recipe, feature.origin, find, reserved);
    assert.ok(fitted);
    assert.deepEqual(fitted.reserved, feature.reserved);
    assert.deepEqual(fitted.connections, feature.connections);
    assert.ok(feature.placements.every(art => feature.reserved.some(at => key(at) === key(art))));
    for (const at of feature.reserved) reserved.add(key(at));
    for (const port of feature.connections.filter(port => port.medium === 'trail')) {
      assert.ok(reached.has(key(near(port, port.direction))));
    }
  }
  const decorated = new Map();
  const farmSites = new Set(placements.filter(art => art.frame.startsWith('crops_dirt')).map(key));
  const farmArt = /^(?:crop_|crops_|fence_)/;
  for (const art of placements) {
    assert.ok(Object.hasOwn(ridgeFrameAnchors, art.frame));
    if (art.layer !== 'prop' || featureArt.has(art)) continue;
    const site = key(art);
    assert.ok(!reserved.has(site));
    const previous = decorated.get(site);
    if (previous) assert.ok(art.scatter && previous.scatter ||
      farmSites.has(site) && farmArt.test(art.frame) && farmArt.test(previous.frame), `Shared prop tile ${site}`);
    const cell = find(art);
    assert.ok((/^(lily_|canoe_(NE|SE|SW|NW)$)/.test(art.frame) ? ['river', 'pond'] : ['grass']).includes(cell.ground));
    assert.equal(cell.slope, undefined);
    assert.equal(cell.elevation, art.elevation);
    decorated.set(site, art);
  }
  assert.ok(decorated.size >= 5);
}

function checkSurfaces({ cells, placements }, find) {
  const surfaces = placements.filter(art => art.layer === 'terrain' || art.layer === 'slope');
  assert.equal(surfaces.length, cells.length);
  assert.equal(new Set(surfaces.map(key)).size, cells.length);
  for (const surface of surfaces) {
    const cell = find(surface);
    assert.ok(cell, `Missing terrain cell at ${key(surface)}`);
    assert.equal(surface.elevation, ridgeRampBase(cell));
    assert.ok(ridgeTileVariants(cell).some(tile => tile.frame === surface.frame),
      `Illegal surface ${surface.frame} at ${key(surface)}`);
    assert.equal(surface.tint, cell.tint, surface.frame);
  }
  for (const art of placements.filter(art => art.layer === 'cliff' || art.frame === 'derived_ground_grass_NE')) {
    assert.equal(art.tint, find(art).tint, art.frame);
  }
  return surfaces;
}

function canonicalPlacements({ cells, features, placements }) {
  const terrain = cells.flatMap(cell => ridgeTerrainPlacements({ column: cell.column, row: cell.row }, cell));
  const landmarks = features.flatMap(feature => feature.placements);
  const landmarkProps = new Set(landmarks.filter(art => art.layer === 'prop').map(key));
  const decorations = placements.filter(art => art.layer === 'cropBed' ||
    (art.layer === 'prop' && !landmarkProps.has(key(art))));
  const ledges = placements.filter(art => art.layer === 'ledge' || art.layer === 'cliffMoss');
  return orderRidgeArtwork([...terrain, ...ledges, ...landmarks, ...decorations]);
}

test('seeded ridges retain legal terrain, continuous water and reachable landmarks across viewport shapes', () => {
  for (const viewport of viewports) {
    for (const seed of seeds.slice(0, 24)) {
      const layout = generateNatureTrails(viewport, seed);
      const cells = new Map(layout.cells.map(cell => [key(cell), cell]));
      const find = at => cells.get(key(at));
      assert.equal(cells.size, layout.cells.length);
      assert.ok(ridgeHasCanonicalFill(layout.cells, find, layout.features), `Illegal fill for ${viewport.width}x${viewport.height}, seed ${seed}`);
      for (const cell of layout.cells) {
        for (const south of ['SE', 'SW']) {
          const downhill = find(near(cell, south));
          if (downhill) assert.ok(cell.elevation >= downhill.elevation, `North-facing drop at ${key(cell)}, seed ${seed}`);
        }
        if (cell.slope) assert.ok(['SE', 'SW'].includes(cell.slope));
      }
      checkSurfaces(layout, find);
      checkWater(layout, find);
      checkLandmarks(layout, find);
    }
  }
});

test('same seed and viewport repeat the ordered artwork, topology and effect anchors', () => {
  for (const seed of [0, 2, 5, 0xffffffff]) {
    const first = generateNatureTrails(roomy, seed);
    assert.deepEqual(first, generateNatureTrails({ ...roomy }, seed));
    assert.deepEqual(first.placements, orderRidgeArtwork(first.placements));
  }
});

test('fitted cliff faces cover the receiving terrain without covering foreground props or terraces', () => {
  const lower = { column: 0, row: 0, elevation: 0 };
  const terrain = { ...lower, layer: 'terrain', frame: 'derived_ground_grass_NE' };
  const ledge = { ...lower, layer: 'ledge', frame: 'cliff_top_rock_SE' };
  const adjacent = { ...terrain, column: 1, row: -1 };
  const foreground = { ...terrain, row: 1, elevation: 1 };
  const prop = { ...lower, layer: 'prop', frame: 'rock_small_NE' };
  const plant = { ...prop, frame: 'flower_yellowA_NE', scatter: { x: 12, y: -10, scale: 0.8 } };
  assert.deepEqual(orderRidgeArtwork([foreground, ledge, prop, terrain, adjacent, plant]),
    [terrain, adjacent, ledge, plant, prop, foreground]);
});

test('a short foreground rim covers the join with a double-height face', () => {
  const short = { column: 0, row: 0, elevation: 0, layer: 'ledge', frame: 'cliff_top_stone_SE' };
  const tall = { ...short, frame: 'derived_double_cliff_top_rock_SW' };
  assert.deepEqual(orderRidgeArtwork([short, tall]), [tall, short]);
  const adjacentTall = { ...tall, column: 1, row: -1 };
  assert.deepEqual(orderRidgeArtwork([short, adjacentTall]), [adjacentTall, short]);
});

test('overlapping plants on neighboring tiles draw by their actual ground contact', () => {
  const southPlant = { column: 0, row: 0, elevation: 0, layer: 'prop', frame: 'tree_oak_NE',
    scatter: { x: 0, y: 24, scale: 1 } };
  const northPlant = { ...southPlant, row: 1, scatter: { x: 0, y: -24, scale: 1 } };
  assert.deepEqual(orderRidgeArtwork([southPlant, northPlant]), [northPlant, southPlant]);
});

test('a pine overhanging the next grass tile draws over its cap and supports', () => {
  const pine = { column: 0, row: 0, elevation: 2, layer: 'prop', frame: 'tree_pineDefaultA_NE',
    scatter: { x: 29, y: 15, scale: 1 } };
  const grass = { ground: 'grass', openings: 0, elevation: 2 };
  const neighbor = ridgeTerrainPlacements(near(pine, 'SE'), grass);
  assert.deepEqual(orderRidgeArtwork([pine, ...neighbor]), [...neighbor, pine]);
  const raised = ridgeTerrainPlacements(near(pine, 'SE'), { ...grass, elevation: 3 });
  assert.deepEqual(orderRidgeArtwork([pine, ...raised]), [pine, ...raised]);
});

test('tilled row joins draw their overhanging sidewalls over neighboring grass', () => {
  const grass = { ground: 'grass', openings: 0, elevation: 0 };
  for (const [direction, end, straight] of [['SE', 'End_NE', '_NE'], ['SW', 'End_SE', '_SE']]) {
    const backBed = { column: 0, row: 0, elevation: 0, layer: 'cropBed', frame: `crops_dirtRow${end}` };
    const frontBed = { ...backBed, ...near(backBed, direction), frame: `crops_dirtRow${straight}` };
    const frontGrass = ridgeTerrainPlacements(frontBed, grass);
    assert.deepEqual(orderRidgeArtwork([backBed, ...frontGrass, frontBed]), [...frontGrass, backBed, frontBed]);
  }
});

test('a projecting cliff corner draws behind scenery rooted in front of its foot', () => {
  const corner = { column: 0, row: 0, elevation: 0, layer: 'ledge', frame: 'cliff_cornerTop_stone_SE' };
  const tree = { column: -1, row: 0, elevation: 0, layer: 'prop', frame: 'tree_fat_darkh_NE',
    scatter: { x: 38, y: 12, scale: 1 } };
  const foregroundTree = { ...tree, scatter: { ...tree.scatter, y: 14 } };
  const behind = { ...tree, scatter: { ...tree.scatter, y: -14 } };
  const higher = { ...tree, elevation: 1 };
  const foregroundCliff = { ...corner, column: 1, elevation: 1 };
  for (const rim of [corner, { ...corner, frame: 'derived_double_cliff_cornerTop_stone_SE' }]) {
    assert.deepEqual(orderRidgeArtwork([foregroundTree, rim, tree, behind]), [behind, rim, tree, foregroundTree]);
    assert.deepEqual(orderRidgeArtwork([foregroundCliff, tree, rim]), [rim, tree, foregroundCliff]);
    assert.deepEqual(orderRidgeArtwork([rim, higher]), [higher, rim]);
  }
});

test('a tall straight cliff does not clip a tree rooted beside its front foot', () => {
  for (const [facing, side] of [['SE', 1], ['SW', -1]]) {
    const cliff = { column: 0, row: 0, elevation: 1, layer: 'ledge', frame: `derived_double_cliff_top_stone_${facing}` };
    const tree = { column: side === 1 ? 0 : -1, row: side === 1 ? -1 : 0, elevation: 1, layer: 'prop',
      frame: 'tree_fat_darkh_NE', scatter: { x: -56 * side, y: 4, scale: 1 } };
    const behind = { ...tree, scatter: { ...tree.scatter, y: -4 } };
    assert.deepEqual(orderRidgeArtwork([tree, cliff, behind]), [behind, cliff, tree]);
  }
});

test('trail art ends at the ramp while the trail edges remain connected', () => {
  const before = ridgeOpening('NW'), after = ridgeOpening('SE');
  const route = { ground: 'trail', openings: before | after, elevation: 0 };
  const ramp = ridgeCanonicalTile({ ...route, slope: 'SE' });
  const high = ridgeTileVariants({ ...route, elevation: 1, trailEnds: after });
  const low = ridgeTileVariants({ ...route, trailEnds: before });
  assert.match(ramp.frame, /^cliff_blockSlope_/);
  assert.ok(high.length && low.length);
  for (const tile of [...high, ...low]) assert.match(tile.frame, /ground_pathEndClosed_/);
  assert.ok(ridgeEdgesJoin(high[0].edges[1], ramp.edges[3]));
  assert.ok(ridgeEdgesJoin(low[0].edges[3], ramp.edges[1]));
});

test('each grass elevation has one tint, with variation across terraces and seeds', () => {
  const palette = new Set();
  for (const seed of seeds.slice(0, 12)) {
    const { cells, features } = generateNatureTrails(roomy, seed);
    const tints = new Map();
    for (const { elevation, tint } of cells) {
      if (tints.has(elevation)) assert.equal(tint, tints.get(elevation));
      else tints.set(elevation, tint);
    }
    assert.ok(tints.size > 1 && new Set(tints.values()).size === tints.size);
    palette.add(tints.get(0));
    const board = new Map(cells.map(cell => [key(cell), cell]));
    for (const cascade of features.filter(feature => feature.feature === 'cascade')) {
      for (const art of cascade.placements) assert.equal(art.tint, board.get(key(cascade.origin)).tint);
    }
  }
  assert.ok(palette.size > 1);
});

test('seeded dry ridgelines descend from the north, northwest or northeast', () => {
  const headings = new Set();
  for (const seed of seeds) {
    const { cells, waterway } = generateNatureTrails(roomy, seed, { operationBudget: 0 });
    if (waterway) continue;
    const board = new Map(cells.map(cell => [key(cell), cell]));
    const rim = cells.filter(cell => cell.elevation > 0 && ['SE', 'SW'].some(direction =>
      board.get(key(near(cell, direction)))?.elevation === 0)).map(cell => projectRidge(cell));
    const average = side => {
      const heights = rim.filter(({ x }) => x * side > 400 && x * side < 900);
      assert.ok(heights.length);
      return heights.reduce((sum, { y }) => sum + y, 0) / heights.length;
    };
    const tilt = average(1) - average(-1);
    headings.add(tilt < -140 ? 'NW' : tilt > 140 ? 'NE' : 'N');
  }
  assert.deepEqual(headings, new Set(['N', 'NW', 'NE']));
});

test('ramps are spaced apart and raised dry tiles are supported by a terrace', () => {
  let slopes = 0;
  for (const viewport of [roomy, compact]) {
    for (const seed of seeds) {
      const { cells } = generateNatureTrails(viewport, seed, { operationBudget: 0 });
      const grid = new Map(cells.map(cell => [key(cell), cell]));
      for (const cell of cells) {
        const sides = ridgeDirections.map(direction => grid.get(key(near(cell, direction))));
        if (cell.slope) {
          slopes++;
          for (let row = -1; row <= 1; row++) {
            for (let column = -1; column <= 1; column++) {
              if (!row && !column) continue;
              const neighbor = grid.get(key({ row: cell.row + row, column: cell.column + column }));
              assert.ok(!neighbor?.slope, `Touching slopes at ${key(cell)}, seed ${seed}`);
            }
          }
        }
        if (cell.elevation && (cell.ground === 'grass' || cell.ground === 'trail') && sides.every(Boolean)) {
          assert.ok(sides.some(next => next.elevation >= cell.elevation), `Isolated raised tile at ${key(cell)}, seed ${seed}`);
        }
      }
    }
  }
  assert.ok(slopes > 0);
});

test('terraces limit crossings and can narrow locally into a double-height cliff', () => {
  let doubleHeight = 0;
  let singleHeight = 0;
  let broadLandings = 0;
  for (const seed of seeds.slice(0, 32)) {
    const layout = generateNatureTrails(roomy, seed, { operationBudget: 0 });
    const board = new Map(layout.cells.map(cell => [key(cell), cell]));
    const crossings = new Map();
    for (const cell of layout.cells) {
      if (cell.slope) {
        const base = ridgeRampBase(cell);
        crossings.set(base, (crossings.get(base) ?? 0) + 1);
      }
      const { x, y } = projectRidge(cell, cell.elevation);
      if (Math.abs(x) > 840 || Math.abs(y) > 420) continue;
      for (const direction of ['SE', 'SW']) {
        const lower = board.get(key(near(cell, direction)));
        if (!lower) continue;
        const drop = cell.elevation - lower.elevation;
        assert.ok(drop <= 2, `Seed ${seed}: unsupported ${drop}-tier cliff`);
        if (drop === 2) doubleHeight++;
        if (drop === 1) singleHeight++;
        if (drop === 1 && lower.elevation > 0 &&
            board.get(key(near(lower, direction)))?.elevation === lower.elevation) broadLandings++;
      }
    }
    for (const [tier, count] of crossings) assert.ok(count <= 2, `Seed ${seed}: ${count} crossings at tier ${tier}`);
  }
  assert.ok(doubleHeight > 0 && doubleHeight < singleHeight);
  assert.ok(broadLandings > doubleHeight);
});

test('recessed ramps keep high shoulders and open onto the next terrace down', () => {
  const directions = new Set();
  for (const seed of seeds.slice(0, 20)) {
    const { cells, placements } = generateNatureTrails({ width: 1170, height: 624 }, seed);
    const grid = new Map(cells.map(cell => [key(cell), cell]));
    for (const ramp of cells.filter(cell => cell.recessedRamp)) {
      directions.add(ramp.slope);
      const base = ridgeRampBase(ramp);
      const tile = ridgeCanonicalTile(ramp);
      for (const [index, direction] of ridgeDirections.entries()) {
        const neighbor = grid.get(key(near(ramp, direction)));
        const height = direction === ramp.slope ? base : base + 1;
        assert.equal(neighbor.elevation, height);
        assert.equal(neighbor.ground, 'grass');
        assert.equal(neighbor.slope, undefined);
        assert.equal(tile.edges[index].elevation, height);
      }
      const surface = placements.find(art => key(art) === key(ramp) && art.layer === 'slope');
      assert.match(surface.frame, new RegExp(`^cliff_blockSlopeWalls_(?:rock|stone)_${ramp.slope}$`));
      assert.equal(surface.elevation, base);
      const exit = near(ramp, ramp.slope);
      assert.ok(!placements.some(art => key(art) === key(exit) && art.layer === 'ledge' &&
        new RegExp(`^cliff_top_(?:rock|stone)_${ramp.slope}$`).test(art.frame)));
    }
  }
  assert.deepEqual(directions, new Set(['SE', 'SW']));
});

test('side-facing convex and concave corners fit their matching rotations', () => {
  for (const facing of ridgeDirections) {
    const side = ridgeOpposite(facing);
    const next = ridgeDirections[(ridgeDirections.indexOf(side) + 1) % 4];
    const lower = { column: 0, row: 0, elevation: 0, ground: 'grass', openings: 0, cliff: 'stone' };
    const diagonal = { ...lower, ...near(near(lower, side), next), elevation: 1 };
    for (const concave of [false, true]) {
      const cells = [lower, diagonal, ...[side, next].map(direction => ({
        ...lower, ...near(lower, direction), elevation: Number(concave),
      }))];
      const find = at => cells.find(cell => key(at) === key(cell));
      const rims = placeRidgeCliffArtwork(cells, find, new Set(), () => 0.5).filter(art => key(art) === key(lower));
      assert.deepEqual(rims.map(art => art.frame), [`cliff_corner${concave ? 'Inner' : ''}Top_stone_${facing}`]);
    }
  }
});

test('a raised grass tile fits a matching rim to every exposed side', () => {
  const upper = { column: 0, row: 0, elevation: 1, ground: 'grass', openings: 0, cliff: 'stone', tint: 0xbee5c8 };
  const lower = ridgeDirections.map(direction => ({ ...upper, ...near(upper, direction), elevation: 0 }));
  const cells = [upper, ...lower];
  const find = at => cells.find(cell => key(cell) === key(at));
  const ledges = placeRidgeCliffArtwork(cells, find, new Set(), () => 0.5);
  assert.equal(ledges.length, 4);
  for (const [index, direction] of ridgeDirections.entries()) {
    const rim = ledges.find(art => key(art) === key(lower[index]));
    assert.equal(rim?.frame, `cliff_top_stone_${direction}`);
    assert.equal(rim.elevation, 0);
    assert.equal(rim.tint, upper.tint);
  }
});

test('a cliff corner stays capped where the rock changes or a landmark reserves flat bank ground', () => {
  const lower = { column: 0, row: 0, elevation: 0, ground: 'grass', openings: 0, cliff: 'rock' };
  const left = { ...lower, ...near(lower, 'NW'), elevation: 1 };
  const right = { ...lower, ...near(lower, 'NE'), elevation: 1, cliff: 'stone' };
  const diagonal = { ...right, ...near(left, 'NE') };
  const cells = [lower, left, right, diagonal];
  const find = at => cells.find(cell => key(at) === key(cell));
  const artwork = placeRidgeCliffArtwork(cells, find, new Set([key(right)]), () => 0.5);
  assert.deepEqual(artwork.filter(art => key(art) === key(lower)).map(art => art.frame), ['cliff_cornerInnerTop_stone_SE']);
});

test('overlapping cliff faces on the same receiving tile draw right over left', () => {
  const left = { column: 0, row: 0, elevation: 0, layer: 'ledge', frame: 'cliff_top_rock_SE' };
  const right = { ...left, frame: 'cliff_top_stone_SW' };
  assert.deepEqual(orderRidgeArtwork([right, left]), [left, right]);
});

test('ramps cover their supporting cliff face without interrupting the adjoining cliff corner', () => {
  for (const downhill of ['SE', 'SW']) {
    const uphill = ridgeOpposite(downhill);
    const side = downhill === 'SE' ? 'NE' : 'NW';
    const ramp = { column: 0, row: 0, ground: 'trail', elevation: 0, slope: downhill,
      openings: ridgeOpening(uphill) | ridgeOpening(downhill) };
    const upperTrail = { ...near(ramp, uphill), ground: 'trail', elevation: 1, openings: ridgeOpening(downhill) };
    const upperBank = { ...near(ramp, side), ground: 'grass', elevation: 1, openings: 0, cliff: 'stone' };
    const lower = { ...near(ramp, downhill), ground: 'trail', elevation: 0, openings: ridgeOpening(uphill) };
    const corner = { ...near(lower, side), ground: 'grass', elevation: 0, openings: 0 };
    const cells = [ramp, upperTrail, upperBank, lower, corner];
    const find = at => cells.find(cell => key(cell) === key(at));
    const ledges = placeRidgeCliffArtwork(cells, find, new Set(), () => 0.5);
    const backing = ledges.filter(art => key(art) === key(ramp));
    assert.deepEqual(backing.map(art => art.frame), [`cliff_top_stone_${ridgeOpposite(side)}`]);
    const ordered = orderRidgeArtwork([...ridgeTerrainPlacements(ramp, ramp), ...backing]);
    assert.equal(ordered.at(-2), backing[0]);
    assert.match(ordered.at(-1).frame, /^cliff_blockSlope_/);
    const farCorner = ledges.find(art => key(art) === key(lower) && art.frame.startsWith('cliff_cornerTop_stone_'));
    assert.ok(farCorner);
    const rampArt = ordered.at(-1);
    assert.deepEqual(orderRidgeArtwork([farCorner, rampArt]), [rampArt, farCorner]);
  }
});

test('a grassy convex cliff can use matching stair wings and corner without changing the terrain', () => {
  const upper = { column: 0, row: 0, elevation: 1, ground: 'grass', openings: 0, cliff: 'stone', tint: 0xbee5c8 };
  const left = { ...upper, ...near(upper, 'SW'), elevation: 0 };
  const right = { ...upper, ...near(upper, 'SE'), elevation: 0 };
  const front = { ...left, ...near(left, 'SE') };
  const cells = [upper, left, right, front];
  const find = at => cells.find(cell => key(cell) === key(at));
  const steps = reserved => placeRidgeCliffArtwork(cells, find, reserved, () => 0)
    .filter(art => art.frame.startsWith('cliff_steps'));
  assert.deepEqual(steps(new Set()).map(art => [key(art), art.frame, art.tint]), [
    [key(left), 'cliff_steps_stone_SW', upper.tint],
    [key(right), 'cliff_steps_stone_SE', upper.tint],
    [key(front), 'cliff_stepsCorner_stone_SE', upper.tint],
  ]);
  assert.deepEqual(steps(new Set([key(left)])), [], 'Do not draw a partial outcrop on reserved ground');
});

test('inside stairs need complete runs with matching caps in both cliff materials', () => {
  const place = (sites, reserved, fits = () => true) =>
    placeRidgeCliffArtwork(sites, at => sites.find(cell => key(cell) === key(at)),
      reserved, () => 1, fits, () => 0);
  const stairs = art => art.filter(({ frame }) => frame.startsWith('cliff_steps'));
  for (const material of ['rock', 'stone']) {
    const cells = ridgeStairCells(material);
    const fitted = stairs(place(cells, new Set()));
    assert.deepEqual(fitted.map(art => [key(art), art.frame]), [
      ['2,-1', `cliff_steps_${material}_SE`],
      ['0,0', `cliff_stepsCornerInner_${material}_SE`],
      ['1,0', `cliff_steps_${material}_SW`],
      ['2,0', `cliff_stepsCorner_${material}_SE`],
      ['0,1', `cliff_steps_${material}_SE`],
      ['-1,2', `cliff_steps_${material}_SW`],
      ['0,2', `cliff_stepsCorner_${material}_SE`],
    ]);
    assert.deepEqual(stairs(place(cells, new Set(['0,2']))), [], 'A missing cap breaks the run');
    assert.deepEqual(stairs(place(cells, new Set(['1,0']))), [], 'A reserved wing breaks the run');
    assert.deepEqual(stairs(place(cells, new Set(), () => false)), []);
    const ramp = ridgeStairCells(material, true);
    const mirroredRamp = ramp.map(cell => ({ ...cell, column: cell.row, row: cell.column,
      ...(cell.recessedRamp ? { slope: 'SW' } : {}) }));
    for (const [sites, end, facings] of [[ramp, '0,1', ['NE', 'SE']], [mirroredRamp, '1,0', ['SW', 'NW']]]) {
      const rampJoin = place(sites, new Set());
      assert.deepEqual(stairs(rampJoin), [], 'A recessed ramp leaves the stair treads exposed');
      assert.deepEqual(rampJoin.filter(art => key(art) === end).map(art => art.frame).sort(),
        facings.map(facing => `cliff_top_${material}_${facing}`).sort());
    }
  }
  const mixedWalls = ridgeStairCells('rock').map(cell => key(cell) === '-1,1' ? { ...cell, cliff: 'stone' } : cell);
  assert.deepEqual(stairs(place(mixedWalls, new Set())), []);
});

test('generated rock and stone stair runs use each receiving tile once', () => {
  for (const [seed, material] of [[82, 'rock'], [65, 'stone']]) {
    const { placements } = generateNatureTrails({ width: 1920, height: 1080 }, seed);
    const stairs = placements.filter(art => art.frame.startsWith('cliff_steps'));
    const inside = stairs.find(art => art.frame === `cliff_stepsCornerInner_${material}_SE`);
    assert.ok(inside, `Seed ${seed} is missing its inside stairs`);
    for (const [along, facing] of [['SE', 'SW'], ['SW', 'SE']]) {
      assert.ok(stairs.some(art => key(art) === key(near(inside, along)) &&
        art.frame === `cliff_steps_${material}_${facing}` && art.elevation === inside.elevation));
    }
    for (const step of stairs) {
      assert.deepEqual(placements.filter(art => art.layer === 'ledge' && key(art) === key(step) &&
        art.elevation === step.elevation), [step]);
    }
  }
});

test('a seeded stepped ridge can cross the viewport at one elevation', () => {
  const width = 1170;
  const { placements, framing } = generateNatureTrails({ width, height: 624 }, 5);
  const steps = placements.filter(art => art.elevation === 2 && art.frame.startsWith('cliff_steps'));
  const centers = [...new Set(steps.map(art => projectRidge(art).x))].sort((a, b) => a - b);
  assert.ok(framing.x + framing.scale * centers[0] < 0);
  assert.ok(framing.x + framing.scale * centers.at(-1) > width);
  assert.ok(centers.slice(1).every((x, index) => x - centers[index] === 64));
});

test('a raised ramp has a grassy foundation below its side and an open trail exit', () => {
  for (const [downhill, front] of [['SE', 'SW'], ['SW', 'SE']]) {
    const ramp = { column: 0, row: 0, ground: 'trail', elevation: 1, slope: downhill, cliff: 'stone', tint: 0xbee5c8,
      openings: ridgeOpening(ridgeOpposite(downhill)) | ridgeOpening(downhill) };
    const side = { ...near(ramp, front), ground: 'grass', elevation: 0, openings: 0 };
    const landing = { ...near(ramp, downhill), ground: 'trail', elevation: 1, openings: ridgeOpening(ridgeOpposite(downhill)) };
    const cells = [ramp, side, landing];
    const find = at => cells.find(cell => key(at) === key(cell));
    assert.deepEqual(placeRidgeCliffArtwork(cells, find, new Set(), () => 1), [
      { column: side.column, row: side.row, elevation: 0, frame: `cliff_top_stone_${front}`, layer: 'ledge', tint: ramp.tint },
    ]);
  }
});

test('a grassy inside corner fits two ramp-side foundations of the same height', () => {
  for (const mirror of [false, true]) {
    const cells = ridgeRampCornerCells(mirror);
    const cornerFrames = sites => placeRidgeCliffArtwork(sites,
      at => sites.find(cell => key(cell) === key(at)), new Set(), () => 1)
      .filter(art => key(art) === key(sites[0])).map(art => art.frame);
    assert.deepEqual(cornerFrames(cells), ['cliff_cornerInnerTop_rock_SE']);

    const flatWall = cells[mirror ? 1 : 2];
    const upperCorner = cells[3];
    const higherBank = cells.map(cell => cell === flatWall || cell === upperCorner ? { ...cell, elevation: 2 } : cell);
    const separateFaces = cornerFrames(higherBank);
    assert.equal(separateFaces.length, 2);
    assert.ok(separateFaces.every(frame => /^(?:derived_double_)?cliff_top_rock_(?:SE|SW)$/.test(frame)));
  }
});

test('a raised creek fits rims beside the channel but not across the cascade opening', () => {
  for (const module of ridgeModules.cascade) {
    const { orientation } = module;
    const upper = { column: 0, row: 0, elevation: 1, ground: 'river', cliff: 'rock', tint: 0xbee5c8,
      openings: ridgeOpening(orientation) | ridgeOpening(ridgeOpposite(orientation)) };
    const cells = [upper, ...ridgeDirections.map(direction => ({ ...near(upper, direction),
      ...(direction === orientation ? { ground: 'river', openings: upper.openings, elevation: 0 }
        : direction === ridgeOpposite(orientation) ? { ground: 'river', openings: upper.openings, elevation: 1 }
        : { ground: 'grass', openings: 0, elevation: 0 }),
    }))];
    cells.push({ ...near(near(upper, orientation), orientation), ground: 'river', openings: upper.openings, elevation: 0 });
    const find = at => cells.find(cell => key(cell) === key(at));
    const feature = fitRidgeModule(module, upper, find, new Set());
    assert.ok(feature);
    const ledges = placeRidgeCliffArtwork(cells, find, new Set(feature.reserved.map(key)), () => 0);
    const sides = ridgeDirections.filter(direction => !(upper.openings & ridgeOpening(direction)));
    assert.equal(ledges.length, sides.length);
    for (const direction of sides) {
      const rim = ledges.find(art => key(art) === key(near(upper, direction)));
      assert.equal(rim?.frame, `cliff_top_rock_${direction}`);
      assert.equal(rim.tint, upper.tint);
    }
  }
});

test('a cliff buttress needs a continuous double-height face on both sides', () => {
  const upper = { column: 0, row: 0, elevation: 2, ground: 'grass', openings: 0, cliff: 'stone', tint: 0xbee5c8 };
  const lower = { ...upper, ...near(upper, 'SE'), elevation: 0 };
  const banks = ['NE', 'SW'].flatMap(direction => [{ ...upper, ...near(upper, direction) }, { ...lower, ...near(lower, direction) }]);
  const artwork = (cells, reserved = new Set()) => placeRidgeCliffArtwork(cells,
    at => cells.find(cell => key(cell) === key(at)), reserved, () => 0).filter(art => key(art) === key(lower));
  const frames = ledges => ledges.map(({ frame }) => frame);
  const face = 'derived_double_cliff_top_stone_SE';
  assert.deepEqual(frames(artwork([upper, lower])), [face]);
  assert.deepEqual(frames(artwork([upper, lower, ...banks])), [face, 'cliff_cornerLarge_stone_SE']);
  assert.deepEqual(frames(artwork([upper, lower, ...banks], new Set([key(lower)]))), [face]);
  const shelves = banks.map(cell => cell === banks[1] ? { ...cell, elevation: 1 } : cell);
  assert.deepEqual(frames(artwork([upper, lower, ...shelves])), ['cliff_top_stone_SW', face]);
});

test('seeded ridges fit grassy ledges, corners and textured faces to exposed drops', () => {
  const shapes = new Set();
  for (const seed of seeds.slice(0, 32)) {
    const { cells, features, placements } = generateNatureTrails(roomy, seed);
    const grid = new Map(cells.map(cell => [key(cell), cell]));
    for (const art of placements.filter(art => /^cliff_(?:top(?:Diagonal)?|corner(?:Inner)?Top)_/.test(art.frame))) {
      assert.equal(art.layer, 'ledge', art.frame);
    }
    for (const art of placements.filter(art => art.layer === 'ledge')) {
      const [, double, shape = '', material, facing] = /^(?:(derived_double_)|derived_)?cliff_(?:(\w+)_)?(rock|stone)_(NE|SE|SW|NW)$/.exec(art.frame);
      shapes.add(shape);
      const side = ridgeOpposite(facing);
      const next = ridgeDirections[(ridgeDirections.indexOf(side) + 1) % 4];
      const diagonal = near(near(art, side), next);
      const inner = shape.startsWith('cornerInner') || shape === 'stepsCornerInner';
      const outer = /^(?:corner(?:Top)?|stepsCorner)$/.test(shape);
      const sideA = near(art, side), sideB = near(art, next);
      const supports = inner ? [sideA, sideB, diagonal] : outer ? [diagonal] : [sideA];
      if (!inner && !outer) {
        const edge = (at, direction) => ridgeCanonicalTile(grid.get(key(at))).edges[ridgeDirections.indexOf(direction)];
        assert.equal(edge(art, ridgeOpposite(facing)).medium, 'bank');
        assert.equal(edge(supports[0], facing).medium, 'bank');
      }
      assert.ok(grid.get(key(art)).elevation <= art.elevation);
      for (const at of supports) {
        const wall = grid.get(key(at));
        assert.ok(wall.elevation > art.elevation);
        if (inner && at === diagonal) continue;
        if (!inner || at === supports[facing === 'SE' ? 1 : 0]) {
          assert.equal(wall.cliff, material);
          assert.equal(art.tint, wall.tint, art.frame);
        }
        assert.equal(wall.elevation === art.elevation + (double ? 2 : 1), /top|steps/i.test(shape), art.frame);
      }
    }
  }
  for (const shape of ['top', 'cornerTop', 'cornerInnerTop', 'cornerLarge']) assert.ok(shapes.has(shape), shape);
});

test('WFC solves seeded ridges with distinct noncanonical surface fills', () => {
  const fills = new Set();
  for (const seed of [5, 12, 17]) {
    const layout = generateNatureTrails(roomy, seed);
    assert.equal(layout.transitionStatus, 'solved', `Seed ${seed}`);
    const cells = new Map(layout.cells.map(cell => [key(cell), cell]));
    const find = at => cells.get(key(at));
    const alternates = checkSurfaces(layout, find)
      .filter(surface => surface.frame !== ridgeCanonicalTile(find(surface)).frame);
    assert.ok(alternates.length > 0, `Seed ${seed} used only canonical surfaces`);
    fills.add([...new Set(alternates.map(surface => surface.frame))].sort().join(','));
  }
  assert.ok(fills.size > 1, 'Different seeds should use different sets of alternate frames');
});

for (const { seed, water, landmarks } of [
  { seed: 5, water: undefined, landmarks: ['camp'] },
  { seed: 6, water: 'creek', landmarks: ['bridge', 'camp', 'cascade'] },
]) {
  test(`WFC exhaustion and contradiction preserve the canonical ${water ?? 'dry'} ridge`, () => {
    const solved = generateNatureTrails(roomy, seed);
    const { placements: solvedPlacements, transitionStatus: solvedStatus, ...topology } = solved;
    assert.equal(solvedStatus, 'solved');
    assert.equal(solved.waterway?.kind, water);
    assert.deepEqual(new Set(solved.features.map(feature => feature.feature)), new Set(landmarks));
    const expectedPlacements = canonicalPlacements(solved);
    const isPinnedArt = art => ['cropBed', 'prop', 'bridge', 'cascade', 'ledge', 'cliffMoss'].includes(art.layer);
    assert.deepEqual(solvedPlacements.filter(isPinnedArt), expectedPlacements.filter(isPinnedArt));
    assert.notDeepEqual(solvedPlacements.filter(art => art.layer === 'terrain'),
      expectedPlacements.filter(art => art.layer === 'terrain'));

    for (const { options, status } of [
      { options: { operationBudget: 0 }, status: 'exhausted' },
      { options: { domainFilter: () => false }, status: 'contradiction' },
    ]) {
      const { placements, transitionStatus, ...fallbackTopology } = generateNatureTrails(roomy, seed, options);
      assert.equal(transitionStatus, status);
      assert.deepEqual(fallbackTopology, topology, status);
      assert.deepEqual(placements, expectedPlacements, status);
    }
  });
}

test('roomy seeds route connected trails with capped ramp landings between camps on different terraces', () => {
  const rampFrames = new Set();
  let linkedCamps = 0;
  for (const seed of seeds) {
    const layout = generateNatureTrails(roomy, seed);
    const cells = new Map(layout.cells.map(cell => [key(cell), cell]));
    const lookup = at => cells.get(key(at));
    const camps = layout.features.filter(feature => feature.feature === 'camp');
    const ramps = layout.cells.filter(cell => cell.ground === 'trail' && cell.slope);
    if (!ramps.length) continue;
    for (const ramp of ramps) {
      rampFrames.add(ridgeCanonicalTile(ramp).frame);
      for (const direction of [ramp.slope, ridgeOpposite(ramp.slope)]) {
        const landing = lookup(near(ramp, direction));
        assert.ok(landing.trailEnds & ridgeOpening(ridgeOpposite(direction)));
      }
    }
    if (new Set(camps.map(camp => lookup(camp.origin).elevation)).size < 2) continue;
    checkLandmarks(layout, lookup);
    assert.deepEqual(layout, generateNatureTrails(roomy, seed));
    linkedCamps += 1;
  }
  for (const direction of ['SE', 'SW']) assert.ok(rampFrames.has(`cliff_blockSlope_rock_${direction}`), direction);
  assert.ok(linkedCamps > 1, 'Multiple seeds should connect camps at different elevations');
});

test('roomy seeds change elevation and focal regions and can omit or repeat each landmark', () => {
  const scenes = seeds.map(seed => generateNatureTrails(roomy, seed));
  assert.ok(new Set(scenes.map(layout => layout.cells.map(cell => cell.elevation).join(''))).size > 40);
  assert.ok(new Set(scenes.map(layout => key(layout.focalRegions[0]))).size > 30);
  assert.ok(scenes.some(layout => !layout.waterway && layout.features.filter(feature => feature.feature === 'camp').length > 1));
  assert.ok(scenes.some(layout => !layout.waterway && layout.effects.some(effect => effect.kind === 'leaves')));
  assert.ok(scenes.some(layout => layout.waterway?.kind === 'pond'));
  assert.ok(scenes.some(layout => layout.waterway?.kind === 'creek' && !layout.features.some(feature => feature.feature === 'cascade')));
  for (const feature of Object.keys(ridgeModules)) {
    const counts = scenes.map(layout => layout.features.filter(instance => instance.feature === feature).length);
    assert.ok(counts.includes(0) && counts.includes(1) && counts.some(count => count > 1), feature);
    const orientations = new Set(scenes.flatMap(layout => layout.features.filter(instance => instance.feature === feature)
      .map(instance => instance.orientation)));
    const expected = feature === 'cascade' ? ['SE', 'SW'] : ridgeModules[feature].map(module => module.orientation);
    assert.deepEqual(orientations, new Set(expected));
  }
});

test('compact framing scales uniformly and budgets fewer landmarks without giving up scenery', () => {
  const scenes = seeds.slice(0, 20).map(seed => generateNatureTrails(compact, seed));
  for (const layout of scenes) {
    const { x, y, scale } = layout.framing;
    assert.ok(scale > 0 && scale < 1);
    assert.ok(layout.features.length <= 3);
    assert.equal(new Set(layout.features.map(feature => feature.feature)).size, layout.features.length);
    for (const feature of layout.features) {
      for (const art of feature.placements) {
        const { x: worldX, y: worldY } = projectRidge(art, art.elevation);
        const anchor = ridgeFrameAnchors[art.frame];
        const left = x + (worldX - anchor.x) * scale;
        const top = y + (worldY - anchor.y) * scale;
        assert.ok(left >= 0 && left + anchor.width * scale <= compact.width);
        assert.ok(top >= 0 && top + anchor.height * scale <= compact.height);
      }
    }
  }
  assert.ok(scenes.some(layout => !layout.waterway && layout.features.length === 0));
  assert.ok(scenes.some(layout => layout.waterway && layout.features.length > 0));
});

test('trail routing can revisit a landing with ramps that leave the final approach open', () => {
  const elevations = [
    [0, 0, 1], [1, 0, 0], [2, 0, 0], [3, 0, 0], [3, 1, 0], [2, 1, 0],
    [1, 1, 1], [0, 1, 0], [0, 2, 0], [1, 2, 0], [2, 2, 0], [3, 2, 0],
  ];
  const cells = elevations.map(([column, row, elevation]) => ({ column, row, elevation, ground: 'grass', openings: 0 }));
  const bySite = new Map(cells.map(cell => [key(cell), cell]));
  const find = at => bySite.get(key(at));
  const route = findTrailRoute({ column: 0, row: 0 }, ['SE', 'SW', 'NE', 'NW'],
    find, at => at.column === 1 && at.row === 1, find, [0, 0], 2);
  assert.equal(key(route.at(-1)), '1,1');
  assert.deepEqual(route.filter(step => step.slope).map(key), ['0,1', '2,1']);
});
