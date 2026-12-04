import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seededRandom } from '../../src/domain/seededRandom.ts';
import { ridgeFrameAnchors } from '../../src/puzzles/waterfallRidge/assets/ridgeFrameAnchors.ts';
import { placeRidgeDecorations } from '../../src/puzzles/waterfallRidge/ridgeAssetRules.ts';
import { generateWaterfallRidge } from '../../src/puzzles/waterfallRidge/ridgeLayout.ts';
import { projectRidge, ridgePointKey as key, ridgeProjection } from '../../src/puzzles/waterfallRidge/ridgeModules.ts';

const variety = ({ frame }) => frame.replace(/_(?:NE|NW|SE|SW)$/, '');
const understory = ({ frame }) => /^(?:flower|grass|plant|mushroom|cactus)_/.test(frame);
const canopy = ({ frame }) => /^tree_(?!palm)/.test(frame);
const family = ({ frame }) => /^tree_pine/.test(frame) ? 'pine' : frame.includes('_fall_') ? 'fall' : 'green';
const edgeDistance = (a, b) => Math.abs(a.column - b.column) + Math.abs(a.row - b.row);

function grassland(cover, radius, surface = () => ({})) {
  const cells = [];
  for (let row = -radius; row <= radius; row++) {
    for (let column = -radius; column <= radius; column++) {
      const at = { column, row };
      cells.push({ ...at, cover, ground: 'grass', openings: 0, elevation: 0, ...surface(at) });
    }
  }
  return cells;
}

function place(cells, seed, reserved = new Set(), inFrame = () => true) {
  return placeRidgeDecorations(cells, reserved, seededRandom(seed), inFrame);
}

function root(art) {
  const { halfWidth, halfHeight } = ridgeProjection;
  const { x, y } = projectRidge(art);
  return {
    x: x + art.scatter.x, y: (y + art.scatter.y) * halfWidth / halfHeight,
    radius: Math.max(5, ridgeFrameAnchors[art.frame].width * art.scatter.scale / 4),
  };
}

test('dense understory mixes compatible varieties and leaves openings', () => {
  const cells = grassland('grove', 12);
  const mixedFlowers = new Set();
  let mixedColors = 0;
  let bareWindows = 0;
  for (let seed = 0; seed < 12; seed++) {
    const plants = new Map();
    for (const plant of place(cells, seed).filter(understory)) {
      const at = key(plant);
      const cluster = plants.get(at) ?? [];
      cluster.push(plant);
      plants.set(at, cluster);
    }
    for (const cluster of plants.values()) {
      const flowers = cluster.filter(({ frame }) => frame.startsWith('flower_'));
      const colors = new Set(flowers.map(({ frame }) => frame.match(/^flower_(\w+?)[ABC]_/)[1]));
      if (colors.size > 1) mixedColors++;
      if (colors.size === 1 && new Set(flowers.map(variety)).size > 1) mixedFlowers.add([...colors][0]);
    }
    for (let row = -10; row <= 10; row += 5) {
      for (let column = -10; column <= 10; column += 5) {
        const center = { row, column };
        if (cells.filter(cell => edgeDistance(cell, center) <= 2).every(cell => !plants.has(key(cell)))) bareWindows++;
      }
    }
  }
  assert.ok(mixedFlowers.size > 1, 'multiple flower colors each mix their own shapes');
  assert.ok(mixedColors > 0, 'some patches mix flower colors');
  assert.ok(bareWindows >= 20, 'patches leave bare grass');
});

test('dry cacti grow away from banks where palms can grow', () => {
  const cells = grassland('scree', 12, ({ column }) => column < 0 ? { ground: 'pond', openings: 15 } : {});
  let cacti = 0;
  let palms = 0;
  for (let seed = 0; seed < 12; seed++) {
    for (const plant of place(cells, seed)) {
      if (plant.frame.startsWith('cactus_')) {
        cacti++;
        assert.ok(plant.column >= 2, 'leave a dry buffer next to the palm bank');
      } else if (plant.frame.startsWith('tree_palm')) {
        palms++;
        assert.equal(plant.column, 0);
      }
    }
  }
  assert.ok(cacti > 0 && palms > 0);
});

test('woodland grows mixed, connected forests as well as solitary trees and understory', () => {
  const cells = grassland('grove', 12);
  const forestFamilies = new Set();
  let isolated = 0;
  let layered = 0;
  for (let seed = 0; seed < 12; seed++) {
    const placements = place(cells, seed);
    const trees = placements.filter(canopy);
    const planted = new Set(placements.filter(understory).map(key));
    for (const tree of trees) {
      if (planted.has(key(tree))) layered++;
      const local = trees.filter(other => edgeDistance(tree, other) <= 2);
      if (local.length >= 7 && local.every(other => family(other) === family(tree)) && new Set(local.map(variety)).size >= 3) {
        forestFamilies.add(family(tree));
      }
      if (trees.every(other => tree === other || edgeDistance(tree, other) > 4)) isolated++;
    }
  }
  assert.deepEqual(forestFamilies, new Set(['pine', 'fall', 'green']));
  assert.ok(isolated > 0, 'some trees stand outside the forests');
  assert.ok(layered > 0, 'understory can grow on tree tiles');
});

test('generated ridge layouts keep forests on grove terraces and leave open meadow', () => {
  for (let seed = 0; seed < 8; seed++) {
    const { cells, placements } = generateWaterfallRidge({ width: 1920, height: 1080 }, seed, { operationBudget: 0 });
    const board = new Map(cells.map(cell => [key(cell), cell]));
    const trees = placements.filter(canopy);
    for (const tree of trees) {
      const cell = board.get(key(tree));
      assert.ok(cell.ground === 'grass' && cell.cover === 'grove' && !cell.crossing && !cell.slope);
      assert.equal(tree.elevation, cell.elevation);
    }
    assert.ok(trees.some(tree => trees.filter(other => tree.elevation === other.elevation && edgeDistance(tree, other) <= 2).length >= 7),
      `no dense forest in seed ${seed}`);
    assert.ok(cells.some(cell => cell.cover === 'meadow' && cell.ground === 'grass' && !cell.slope &&
      trees.every(tree => tree.elevation !== cell.elevation || edgeDistance(tree, cell) > 2)), `no open meadow in seed ${seed}`);
  }
});

test('ground footprints can overlap and cross grass tile edges without crowding trunks', () => {
  const placements = place(grassland('grove', 10), 35).filter(art => canopy(art) || understory(art));
  const { halfWidth, halfHeight } = ridgeProjection;
  let crossed = 0;
  let overlapped = 0;
  for (const [index, plant] of placements.entries()) {
    const { x, y, scale } = plant.scatter;
    const stem = Math.abs(x) + (halfWidth / halfHeight) * Math.abs(y);
    const footprint = root(plant);
    assert.ok(stem < halfWidth, 'stem stays on its tile');
    assert.ok(scale > 0 && scale <= 1, 'artwork is not upsampled');
    if (stem + footprint.radius * Math.SQRT2 > halfWidth) crossed++;
    for (const other of placements.slice(0, index)) {
      const next = root(other);
      const distance = Math.hypot(footprint.x - next.x, footprint.y - next.y);
      assert.ok(distance >= (footprint.radius + next.radius) * 0.55, 'roots are distinct');
      if (canopy(plant) && canopy(other)) assert.ok(distance >= 34, 'trunks have room');
      if (distance < footprint.radius + next.radius) overlapped++;
    }
  }
  assert.ok(crossed > 20);
  assert.ok(overlapped > 10);
});

test('vegetation footprints respect routes, slopes, elevation changes, landmark buffers and map edges', () => {
  const landmark = { column: 2, row: 2 };
  const cells = grassland('grove', 6, at => {
    if (at.column === -4) return { slope: 'SE' };
    if (at.column === -2) return { ground: 'trail' };
    if (at.column === 0) return { ground: 'river', crossing: 'NE' };
    if (at.column === 4) return { elevation: 1 };
  });
  const board = new Map(cells.map(cell => [key(cell), cell]));
  const reserved = new Set([key(landmark)]);
  const visible = at => at.row > -6;
  const { halfWidth, halfHeight } = ridgeProjection;
  let plants = 0;
  for (let seed = 0; seed < 12; seed++) {
    for (const piece of place(cells, seed, reserved, visible).filter(art => canopy(art) || understory(art))) {
      plants++;
      const { x, y } = piece.scatter;
      const column = piece.column + (y / halfHeight + x / halfWidth) / 2;
      const row = piece.row + (y / halfHeight - x / halfWidth) / 2;
      const radius = root(piece).radius / (halfWidth * Math.SQRT2);
      assert.ok(visible(piece));
      for (let r = piece.row - 1; r <= piece.row + 1; r++) {
        for (let c = piece.column - 1; c <= piece.column + 1; c++) {
          const distance = Math.hypot(Math.max(0, Math.abs(column - c) - 0.5), Math.max(0, Math.abs(row - r) - 0.5));
          if (distance >= radius) continue;
          const cell = board.get(key({ row: r, column: c }));
          assert.ok(cell?.ground === 'grass' && !cell.slope && !cell.crossing && cell.elevation === piece.elevation,
            `${piece.frame} from ${key(piece)} to ${c},${r}`);
          assert.ok(edgeDistance(cell, landmark) > 1);
        }
      }
    }
  }
  assert.ok(plants > 100);
});

test('roots leave room for cliff feet along straight faces and projecting corners', () => {
  const cells = grassland('grove', 8, ({ column, row }) => column < 0 && row < 0
    ? { elevation: 2 } : {});
  const { halfWidth, halfHeight } = ridgeProjection;
  const tileSize = halfWidth * Math.SQRT2;
  let edgePlants = 0;
  let cornerPlants = 0;
  for (let seed = 0; seed < 12; seed++) {
    for (const plant of place(cells, seed).filter(art => art.scatter && art.elevation === 0)) {
      if (plant.column !== 0 && plant.row !== 0) continue;
      const { x, y } = plant.scatter;
      const column = plant.column + (y / halfHeight + x / halfWidth) / 2;
      const row = plant.row + (y / halfHeight - x / halfWidth) / 2;
      const distance = Math.hypot(Math.max(0, column + 0.5), Math.max(0, row + 0.5)) * tileSize;
      assert.ok(distance >= root(plant).radius + 18, `${plant.frame} in the cliff foot at ${key(plant)}`);
      if (plant.column === 0 && plant.row === 0) cornerPlants++;
      else if (plant.column < 0 || plant.row < 0) edgePlants++;
    }
  }
  assert.ok(edgePlants > 20 && cornerPlants > 0, 'plants can still grow beside cliffs');
});