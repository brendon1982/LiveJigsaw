import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seededRandom } from '../../src/domain/seededRandom.ts';
import { ridgeFrameAnchors } from '../../src/puzzles/waterfallRidge/assets/ridgeFrameAnchors.ts';
import { placeRidgeDecorations } from '../../src/puzzles/waterfallRidge/ridgeAssetRules.ts';
import { generateWaterfallRidge } from '../../src/puzzles/waterfallRidge/ridgeLayout.ts';
import {
  projectRidge, ridgeDirections, ridgeHasCanonicalFill, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeStep,
} from '../../src/puzzles/waterfallRidge/ridgeModules.ts';

const origin = { column: 0, row: 0 };
const key = ridgePointKey;
const onlyOrigin = at => key(at) === key(origin);
const terrainOrLandmark = /^(?:ground_|cliff_(?:block_|blockSlope_|steps_)|bridge_|bed(?:_|$)|campfire_|tent_|cliff_waterfall)/;
const raisedTerrainProp = /^(?:cliff_|platform_|statue_block_)/;
const decorationInventory = Object.keys(ridgeFrameAnchors)
  .filter(frame => !terrainOrLandmark.test(frame.replace(/^derived_/, '')) && !raisedTerrainProp.test(frame));

function clearing(cover, surface = () => ({})) {
  const cells = [];
  for (let row = -2; row <= 2; row++) {
    for (let column = -2; column <= 2; column++) {
      const at = { column, row };
      cells.push({ ...at, cover, ground: 'grass', openings: 0, elevation: 0, ...surface(at) });
    }
  }
  const board = new Map(cells.map(cell => [key(cell), cell]));
  assert.ok(ridgeHasCanonicalFill(cells, at => board.get(key(at))));
  return cells;
}

function pond(at) {
  const wet = ({ column, row }) => Math.abs(column) <= 1 && Math.abs(row) <= 1;
  const near = ({ column, row }, direction) => ({ column: column + ridgeStep(direction).column, row: row + ridgeStep(direction).row });
  if (!wet(at)) return;
  let openings = 0;
  let shoreCorners = 0;
  for (const [index, direction] of ridgeDirections.entries()) {
    const side = near(at, direction);
    const previous = ridgeDirections[(index + 3) % 4];
    if (wet(side)) openings |= ridgeOpening(direction);
    if (![side, near(at, previous), near(side, previous)].every(wet)) shoreCorners |= ridgeOpening(direction);
  }
  return { ground: 'pond', openings, shoreCorners };
}

function straight(ground, direction, center = origin) {
  const opposite = ridgeOpposite(direction);
  return at => {
    if (key(at) === key(center)) return { ground, openings: ridgeOpening(direction) | ridgeOpening(opposite) };
    for (const heading of [direction, opposite]) {
      const step = ridgeStep(heading);
      if (at.column === center.column + step.column && at.row === center.row + step.row) {
        return { ground, openings: ridgeOpening(ridgeOpposite(heading)) };
      }
    }
  };
}

function sample(cells, count, inFrame = onlyOrigin, reserved = new Set()) {
  const random = seededRandom(66);
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    for (const placement of placeRidgeDecorations(cells, reserved, random, inFrame)) seen.add(placement.frame);
  }
  return seen;
}

test('seeded routes use all cascade and stair orientations but favor the visible faces', () => {
  const cascades = [];
  const stairs = [];
  for (let seed = 0; seed < 64; seed += 1) {
    const { cells, features } = generateWaterfallRidge({ width: 1920, height: 1080 }, seed, { operationBudget: 0 });
    const board = new Map(cells.map(cell => [ridgePointKey(cell), cell]));
    assert.ok(ridgeHasCanonicalFill(cells, at => board.get(ridgePointKey(at)), features), `Seed ${seed}`);
    cascades.push(...features.filter(feature => feature.feature === 'cascade').map(feature => feature.orientation));
    stairs.push(...cells.filter(cell => cell.ground === 'trail' && cell.slope).map(cell => cell.slope));
  }

  for (const [kind, orientations] of [['cascade', cascades], ['stair', stairs]]) {
    assert.deepEqual(new Set(orientations), new Set(ridgeDirections), kind);
    const visible = orientations.filter(direction => direction === 'SE' || direction === 'SW').length;
    assert.ok(visible > orientations.length - visible, `${kind}: ${visible} of ${orientations.length} face forward`);
  }
});

test('every decoration frame has a positive seeded choice on a legal site', () => {
  const shore = clearing('grove', at => at.column === 1 && at.row === 0 ? { ground: 'pond' } : undefined);
  const trailSide = clearing('meadow', straight('trail', 'NE', { column: 1, row: 0 }));
  const terrace = clearing('grove', at => onlyOrigin(at) ? { elevation: 1 } : undefined);
  const seen = new Set();
  for (const [cells, count] of [
    [clearing('grove'), 12000], [clearing('scree'), 24000], [clearing('meadow'), 6000],
    [shore, 2000], [trailSide, 2000], [terrace, 500], [clearing('grove', pond), 500],
  ]) {
    for (const frame of sample(cells, count)) seen.add(frame);
  }
  assert.deepEqual(decorationInventory.filter(frame => !seen.has(frame)), [], 'Unreachable frames');
  assert.deepEqual([...seen].filter(frame => !decorationInventory.includes(frame)), [], 'Non-decoration frames');
});

test('canoes align to straight creek reaches and stay off bends, ends, and reserved water', () => {
  for (const heading of ['NE', 'SE']) {
    const river = clearing('meadow', straight('river', heading));
    assert.deepEqual([...sample(river, 500)].sort(),
      [`canoe_${heading}`, `canoe_${ridgeOpposite(heading)}`].sort());
    for (const at of [origin, ridgeStep(heading)]) {
      assert.equal(sample(river, 500, onlyOrigin, new Set([key(at)])).size, 0);
    }
    assert.equal(sample(river, 500, at => key(at) === key(ridgeStep(heading))).size, 0);
  }
  const bend = clearing('meadow', at => {
    if (onlyOrigin(at)) return { ground: 'river', openings: ridgeOpening('NE') | ridgeOpening('SE') };
    if (key(at) === key(ridgeStep('NE'))) return { ground: 'river', openings: ridgeOpening('SW') };
    if (key(at) === key(ridgeStep('SE'))) return { ground: 'river', openings: ridgeOpening('NW') };
  });
  assert.equal(sample(bend, 500).size, 0);

  const river = straight('river', 'SE');
  const trail = straight('trail', 'NE');
  const crossing = clearing('meadow', at => onlyOrigin(at) ? { ...river(at), crossing: 'NE' } : river(at) ?? trail(at));
  assert.equal(sample(crossing, 500).size, 0);
});

test('gardens and statues leave room for routes, terrace slopes, and landmarks', () => {
  const trail = straight('trail', 'NE', { column: 1, row: 0 });
  const sloped = clearing('scree', at => onlyOrigin(at) ? { slope: 'SE' } : undefined);
  assert.equal(sample(sloped, 500).size, 0);
  for (const cover of ['scree', 'meadow']) {
    const cells = clearing(cover, trail);
    const seen = [...sample(cells, 500)];
    assert.ok(seen.length > 0);
    assert.ok(seen.every(frame => !/^(?:cliff_|statue_|crop|fence_)/.test(frame)));
    assert.equal(sample(cells, 500, at => trail(at)?.ground === 'trail').size, 0);
    assert.equal(sample(cells, 500, onlyOrigin, new Set([key(ridgeStep('NW'))])).size, 0);
  }
});

test('cliff blocks, platforms and bare plinths are never scattered as props', () => {
  const shore = clearing('grove', at => key(at) === key(ridgeStep('NE')) ? { ground: 'pond' } : undefined);
  for (const cells of [clearing('scree'), clearing('meadow'), shore]) {
    const seen = [...sample(cells, 3000)];
    assert.ok(seen.length > 0);
    assert.deepEqual(seen.filter(frame => raisedTerrainProp.test(frame)), []);
  }
});

test('decoration placement is repeatable and keeps the whole sprite in frame', () => {
  const cells = clearing('grove');
  const inFrame = (at, elevation, marginX = 0, marginY = 0) => {
    const { x, y } = projectRidge(at, elevation);
    return Math.abs(x) + marginX <= 130 && Math.abs(y) + marginY <= 130;
  };
  const place = () => placeRidgeDecorations(cells, new Set(), seededRandom(35), inFrame);
  const placements = place();
  assert.ok(placements.length > 0);
  assert.deepEqual(place(), placements);
  assert.equal(new Set(placements.map(key)).size, placements.length);
  for (const art of placements) {
    const at = projectRidge(art, art.elevation);
    const { x, y, width, height } = ridgeFrameAnchors[art.frame];
    assert.ok(at.x - x >= -130 && at.x - x + width <= 130, art.frame);
    assert.ok(at.y - y >= -130 && at.y - y + height <= 130, art.frame);
  }
});