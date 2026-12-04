import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ridgeFrameAnchors } from '../../src/puzzles/waterfallRidge/assets/ridgeFrameAnchors.ts';
import { generateWaterfallRidge } from '../../src/puzzles/waterfallRidge/ridgeLayout.ts';
import {
  fitRidgeModule, orderRidgeArtwork, projectRidge, ridgeCanonicalTile, ridgeDirections, ridgeHasCanonicalFill,
  ridgeEdgesJoin, ridgeModules, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeStep, ridgeTerrainPlacements,
  ridgeTileVariants,
} from '../../src/puzzles/waterfallRidge/ridgeModules.ts';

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
    assert.ok(heading, `Non-adjacent water cells ${key(at)} and ${key(next)}`);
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
  const decorated = new Set();
  for (const art of placements) {
    assert.ok(Object.hasOwn(ridgeFrameAnchors, art.frame));
    if (art.layer !== 'prop' || featureArt.has(art)) continue;
    assert.ok(!reserved.has(key(art)) && !decorated.has(key(art)));
    const cell = find(art);
    assert.ok((/^(lily_|canoe_(NE|SE|SW|NW)$)/.test(art.frame) ? ['river', 'pond'] : ['grass']).includes(cell.ground));
    assert.equal(cell.slope, undefined);
    assert.equal(cell.elevation, art.elevation);
    decorated.add(key(art));
  }
  assert.ok(decorated.size >= 5);
}

function checkSurfaces({ cells, placements }, find) {
  const surfaces = placements.filter(art => art.layer === 'terrain');
  assert.equal(surfaces.length, cells.length);
  assert.equal(new Set(surfaces.map(key)).size, cells.length);
  for (const surface of surfaces) {
    const cell = find(surface);
    assert.ok(cell, `Missing terrain cell at ${key(surface)}`);
    assert.equal(surface.elevation, cell.elevation);
    assert.ok(ridgeTileVariants(cell).some(tile => tile.frame === surface.frame),
      `Illegal surface ${surface.frame} at ${key(surface)}`);
    assert.equal(surface.tint, cell.ground === 'grass' ? cell.tint : undefined, surface.frame);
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
  const decorations = placements.filter(art => art.layer === 'prop' && !landmarkProps.has(key(art)));
  const ledges = placements.filter(art => art.layer === 'ledge');
  return orderRidgeArtwork([...terrain, ...ledges, ...landmarks, ...decorations]);
}

test('seeded ridges retain legal terrain, continuous water and reachable landmarks across viewport shapes', () => {
  for (const viewport of viewports) {
    for (const seed of seeds.slice(0, 24)) {
      const layout = generateWaterfallRidge(viewport, seed);
      const cells = new Map(layout.cells.map(cell => [key(cell), cell]));
      const find = at => cells.get(key(at));
      assert.equal(cells.size, layout.cells.length);
      assert.ok(ridgeHasCanonicalFill(layout.cells, find, layout.features), `Illegal fill for ${viewport.width}x${viewport.height}, seed ${seed}`);
      checkSurfaces(layout, find);
      checkWater(layout, find);
      checkLandmarks(layout, find);
    }
  }
});

test('same seed and viewport repeat the ordered artwork, topology and effect anchors', () => {
  for (const seed of [0, 2, 5, 0xffffffff]) {
    const first = generateWaterfallRidge(roomy, seed);
    assert.deepEqual(first, generateWaterfallRidge({ ...roomy }, seed));
    assert.deepEqual(first.placements, orderRidgeArtwork(first.placements));
  }
});

test('seeded ridges fit grassy ledges, corners and textured faces to exposed drops', () => {
  const shapes = new Set();
  for (const seed of seeds.slice(0, 16)) {
    const { cells, features, placements } = generateWaterfallRidge(roomy, seed);
    const grid = new Map(cells.map(cell => [key(cell), cell]));
    const reserved = new Set(features.flatMap(feature => feature.reserved.map(key)));
    for (const art of placements.filter(art => /^cliff_(?:top(?:Diagonal)?|corner(?:Inner)?Top)_/.test(art.frame))) {
      assert.equal(art.layer, 'ledge', art.frame);
    }
    for (const art of placements.filter(art => art.layer === 'ledge')) {
      const [, shape = '', material, facing] = /^cliff_(?:(\w+)_)?(rock|stone)_(SE|SW)$/.exec(art.frame);
      shapes.add(shape);
      const back = near(near(art, 'NE'), 'NW');
      const sides = [near(art, 'NE'), near(art, 'NW')];
      const supports = shape.startsWith('cornerInner') ? [...sides, back]
        : shape.startsWith('corner') ? [back] : [near(art, ridgeOpposite(facing))];
      for (const at of [art, ...supports]) {
        assert.ok(!reserved.has(key(at)));
        const cell = grid.get(key(at));
        assert.equal(cell.ground, 'grass');
        assert.equal(cell.slope, undefined);
      }
      assert.ok(grid.get(key(art)).elevation <= art.elevation);
      for (const at of supports) {
        const wall = grid.get(key(at));
        assert.ok(wall.elevation > art.elevation);
        if (shape.startsWith('cornerInner') && at === back) continue;
        assert.equal(wall.cliff, material);
        assert.equal(art.tint, wall.tint, art.frame);
        assert.equal(wall.elevation === art.elevation + 1, /top/i.test(shape) || shape === 'large');
      }
    }
  }
  for (const shape of ['top', 'cornerTop', 'cornerInnerTop', 'large']) assert.ok(shapes.has(shape), shape);
});

test('WFC solves seeded ridges with distinct noncanonical surface fills', () => {
  const fills = new Set();
  for (const seed of [5, 12, 17]) {
    const layout = generateWaterfallRidge(roomy, seed);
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
  { seed: 17, water: 'creek', landmarks: ['bridge', 'camp', 'cascade'] },
]) {
  test(`WFC exhaustion and contradiction preserve the canonical ${water ?? 'dry'} ridge`, () => {
    const solved = generateWaterfallRidge(roomy, seed);
    const { placements: solvedPlacements, transitionStatus: solvedStatus, ...topology } = solved;
    assert.equal(solvedStatus, 'solved');
    assert.equal(solved.waterway?.kind, water);
    assert.deepEqual(new Set(solved.features.map(feature => feature.feature)), new Set(landmarks));
    const expectedPlacements = canonicalPlacements(solved);
    const isPinnedArt = art => ['prop', 'bridge', 'cascade', 'ledge'].includes(art.layer);
    assert.deepEqual(solvedPlacements.filter(isPinnedArt), expectedPlacements.filter(isPinnedArt));
    assert.notDeepEqual(solvedPlacements.filter(art => art.layer === 'terrain'),
      expectedPlacements.filter(art => art.layer === 'terrain'));

    for (const { options, status } of [
      { options: { operationBudget: 0 }, status: 'exhausted' },
      { options: { domainFilter: () => false }, status: 'contradiction' },
    ]) {
      const { placements, transitionStatus, ...fallbackTopology } = generateWaterfallRidge(roomy, seed, options);
      assert.equal(transitionStatus, status);
      assert.deepEqual(fallbackTopology, topology, status);
      assert.deepEqual(placements, expectedPlacements, status);
    }
  });
}

test('roomy seeds route connected trails between camps on different terraces', () => {
  const stairFrames = new Set();
  let linkedCamps = 0;
  for (const seed of seeds) {
    const layout = generateWaterfallRidge(roomy, seed);
    const cells = new Map(layout.cells.map(cell => [key(cell), cell]));
    const lookup = at => cells.get(key(at));
    const camps = layout.features.filter(feature => feature.feature === 'camp');
    const stairs = layout.cells.filter(cell => cell.ground === 'trail' && cell.slope);
    if (!stairs.length) continue;
    for (const stair of stairs) stairFrames.add(ridgeCanonicalTile(stair).frame);
    if (new Set(camps.map(camp => lookup(camp.origin).elevation)).size < 2) continue;
    checkLandmarks(layout, lookup);
    assert.deepEqual(layout, generateWaterfallRidge(roomy, seed));
    linkedCamps += 1;
  }
  for (const direction of ridgeDirections) assert.ok(stairFrames.has(`cliff_steps_rock_${direction}`), direction);
  assert.ok(linkedCamps > 1, 'Multiple seeds should connect camps at different elevations');
});

test('roomy seeds change elevation and focal regions and can omit or repeat each landmark', () => {
  const scenes = seeds.map(seed => generateWaterfallRidge(roomy, seed));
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
    assert.deepEqual(orientations, new Set(ridgeModules[feature].map(module => module.orientation)));
  }
});

test('compact framing scales uniformly and budgets fewer landmarks without giving up scenery', () => {
  const scenes = seeds.slice(0, 20).map(seed => generateWaterfallRidge(compact, seed));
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