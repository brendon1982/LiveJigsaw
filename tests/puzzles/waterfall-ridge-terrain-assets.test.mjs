import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ridgeFrameAnchors } from '../../src/puzzles/waterfallRidge/assets/ridgeFrameAnchors.ts';
import { seededRandom } from '../../src/domain/seededRandom.ts';
import { generateWaterfallRidge } from '../../src/puzzles/waterfallRidge/ridgeLayout.ts';
import {
  fitRidgeModule, ridgeCanonicalTile, ridgeDirections, ridgeEdgesJoin, ridgeHasCanonicalFill, ridgeModules,
  ridgePointKey, ridgeStep, ridgeTerrainPlacements, ridgeTileVariants, varyRidgeModuleArtwork,
} from '../../src/puzzles/waterfallRidge/ridgeModules.ts';
import { solveRidgeTransitions } from '../../src/puzzles/waterfallRidge/ridgeWfc.ts';

const origin = { column: 0, row: 0 };
const key = ridgePointKey;
const inventory = pattern => Object.keys(ridgeFrameAnchors).filter(frame => pattern.test(frame));
const terrainInventory = /^(?:ground_|cliff_(?:block_|blockSlope_|steps_))/;
const featureInventory = /^(?:bridge_|bed(?:_|$)|campfire_|tent_|cliff_waterfall)/;

function seamSafeTerrainFrame(frame) {
  if (/^ground_(?:grass|riverOpen)_/.test(frame)) return `derived_${frame.slice(0, -2)}NE`;
  const block = /^(cliff_block_(?:rock|stone))_(NE|SE|SW|NW)$/.exec(frame);
  if (block) return `derived_${block[1]}_${['NE', 'SW'].includes(block[2]) ? 'NE' : 'SE'}`;
  return frame;
}

function terrainSites() {
  const legal = [];
  for (const ground of ['grass', 'trail', 'river', 'pond']) {
    for (let openings = 0; openings < 16; openings++) {
      for (const shape of [undefined, ...ridgeDirections, ...Array.from({ length: 16 }, (_, i) => i)]) {
        if (typeof shape === 'number' && ground !== 'pond' && ground !== 'trail') continue;
        const cell = { ...origin, ground, openings, elevation: 1 };
        if (typeof shape === 'string') cell.slope = shape;
        if (typeof shape === 'number') cell[ground === 'pond' ? 'shoreCorners' : 'pathCorners'] = shape;
        if (!ridgeCanonicalTile(cell)) continue;
        legal.push(cell);
        if (ground === 'grass' && !cell.slope) legal.push({ ...cell, cliff: 'stone' });
      }
    }
  }
  return legal;
}

test('every terrain design or its seam-safe replacement can be placed by the local transition fill', () => {
  const sites = terrainSites();
  const expected = new Set(inventory(terrainInventory).map(seamSafeTerrainFrame));
  const seen = new Set();
  const draws = (site, tile, target) => ridgeTerrainPlacements(site, site, tile).some(({ frame }) => frame === target);
  for (const site of sites) {
    for (const tile of ridgeTileVariants(site)) {
      const targets = ridgeTerrainPlacements(site, site, tile).map(art => art.frame)
        .filter(frame => expected.has(frame) && !seen.has(frame));
      if (!targets.length) continue;
      const cells = [site];
      for (const [index, direction] of ridgeDirections.entries()) {
        const opposite = (index + 2) % 4;
        const edge = tile.edges[index];
        const options = edge.medium === 'bank'
          ? [{ ground: 'grass', openings: 0, elevation: 0 }]
          : sites.map(candidate => ({ ...candidate, elevation: edge.elevation }));
        const neighbor = options.find(candidate => ridgeEdgesJoin(edge, ridgeCanonicalTile(candidate).edges[opposite]));
        assert.ok(neighbor, `${tile.frame} edge ${direction}`);
        cells.push({ ...neighbor, ...ridgeStep(direction) });
      }
      assert.ok(ridgeHasCanonicalFill(cells, at => cells.find(cell => key(cell) === key(at))));
      for (const target of targets) {
        const result = solveRidgeTransitions(cells, new Set(cells.slice(1).map(key)), 31, {
          domainFilter: variant => draws(site, variant, target),
        });
        assert.equal(result.status, 'solved', target);
        assert.ok(draws(site, result.tiles[0], target), target);
        seen.add(target);
      }
    }
  }
  assert.deepEqual([...seen].sort(), [...expected].sort());
});

test('all landmark parts have positive seeded choices on fitted module footprints', () => {
  const seen = new Set();
  for (const recipe of Object.values(ridgeModules).flat()) {
    const cells = new Map(recipe.footprint.map(cell => [key(cell), { ...cell, elevation: cell.rise }]));
    for (const port of recipe.connections) {
      const step = ridgeStep(port.direction);
      const neighbor = { column: port.column + step.column, row: port.row + step.row };
      const source = cells.get(key(port));
      const opposite = (ridgeDirections.indexOf(port.direction) + 2) % 4;
      cells.set(key(neighbor), { ground: port.medium === 'water' ? 'river' : 'trail', elevation: source.elevation,
        openings: 1 << opposite });
    }
    const fitted = fitRidgeModule(recipe, origin, at => cells.get(key(at)), new Set());
    assert.ok(fitted, `${recipe.feature} ${recipe.orientation}`);
    const reserved = new Set(fitted.reserved.map(key));
    const random = seededRandom(66);
    for (let sample = 0; sample < 512; sample++) {
      for (const placement of varyRidgeModuleArtwork(fitted, random).placements) {
        assert.ok(reserved.has(key(placement)));
        if (recipe.feature === 'cascade') assert.match(placement.frame, /^cliff_waterfallTop_/);
        seen.add(placement.frame);
      }
    }
  }
  assert.deepEqual([...seen].sort(), inventory(featureInventory).filter(frame => !frame.startsWith('cliff_waterfall_')).sort());
});

test('ordinary seeds generate legal sites for every ground transition', () => {
  const expected = new Set(inventory(/^ground_/).map(seamSafeTerrainFrame));
  const reached = new Set();
  for (let seed = 0; seed < 768 && reached.size < expected.size; seed++) {
    const { cells } = generateWaterfallRidge({ width: 1920, height: 1080 }, seed);
    for (const cell of cells) for (const { frame } of ridgeTileVariants(cell)) if (expected.has(frame)) reached.add(frame);
  }
  assert.deepEqual(reached, expected);
});