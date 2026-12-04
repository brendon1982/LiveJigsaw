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
const variety = ({ frame }) => frame.replace(/_(?:NE|NW|SE|SW)$/, '');
const edgeDistance = (a, b) => Math.abs(a.column - b.column) + Math.abs(a.row - b.row);
function plantDistance(a, b) {
  const first = projectRidge(a);
  const second = projectRidge(b);
  return Math.hypot(first.x + a.scatter.x - second.x - b.scatter.x,
    2 * (first.y + a.scatter.y - second.y - b.scatter.y));
}
const terrainOrLandmark = /^(?:ground_|cliff_(?:block_|blockSlope_|steps_)|bridge_|bed(?:_|$)|campfire_|tent_|cliff_waterfall)/;
const raisedTerrainProp = /^(?:(?:derived_(?:double_)?)?cliff_|platform_|statue_block_)/;
const decorationInventory = Object.keys(ridgeFrameAnchors)
  .filter(frame => !terrainOrLandmark.test(frame.replace(/^derived_/, '')) && !raisedTerrainProp.test(frame));

function clearing(cover, surface = () => ({}), radius = 2) {
  const cells = [];
  for (let row = -radius; row <= radius; row++) {
    for (let column = -radius; column <= radius; column++) {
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

function fenceEnds(piece) {
  const vertex = { N: [0, -32], E: [64, 0], S: [0, 32], W: [-64, 0] };
  const [, style, direction] = piece.frame.split('_');
  const ends = /^(?:bend|corner|simpleDiagonal)/.test(style) ?
    { NE: 'NS', SE: 'EW', SW: 'NS', NW: 'EW' }[direction] : direction;
  const { x, y } = projectRidge(piece, piece.elevation);
  return [...ends].map(end => `${x + vertex[end][0]},${y + vertex[end][1]}`);
}

test('seeded routes use both south-facing cascade and stair orientations', () => {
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
    assert.deepEqual(new Set(orientations), new Set(['SE', 'SW']), kind);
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
  for (const cover of ['grove', 'scree', 'meadow']) {
    for (const frame of sample(clearing(cover, undefined, 5), 500, () => true)) seen.add(frame);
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

test('fences cannot occupy a meadow with only one visible fence site', () => {
  assert.ok([...sample(clearing('meadow'), 500)].every(frame => !frame.startsWith('fence_')));
});

test('fence pieces join at their posts and reject a run with clipped or blocked ends', () => {
  const cells = clearing('meadow');
  const terrace = clearing('meadow', ({ row }) => Math.abs(row) === 2 ? { elevation: 1 } : undefined);
  const interior = ({ column, row }) => Math.abs(column) <= 1 && Math.abs(row) <= 1;
  const fit = (at, _elevation, marginX = 0) => interior(at) && (onlyOrigin(at) || marginX < 5);
  const reserved = new Set(cells.filter(at => Math.abs(at.column) === 2 || Math.abs(at.row) === 2).map(key));
  let runs = 0;
  for (let seed = 0; seed < 500; seed++) {
    const fences = (inFrame, exclusions, landscape = cells) => placeRidgeDecorations(landscape, exclusions, seededRandom(seed), inFrame)
      .filter(({ frame }) => frame.startsWith('fence_'));
    const run = fences(interior, new Set());
    if (run.length) {
      runs++;
      assert.equal(run.length, 3);
      const joinedPosts = run.map(fenceEnds).flat().filter((post, _, posts) => posts.indexOf(post) !== posts.lastIndexOf(post));
      assert.equal(new Set(joinedPosts).size, 2, run.map(({ frame }) => frame).join(', '));
      assert.ok(run.every(piece => fenceEnds(piece).some(post => joinedPosts.includes(post))));
    }
    assert.equal(fences(fit, new Set()).length, 0);
    assert.equal(fences(interior, reserved).length, 0);
    assert.equal(fences(interior, new Set(), terrace).length, 0);
  }
  assert.ok(runs > 10);
});

test('understory forms dense patches separated by bare grass on the same terrace', () => {
  const cells = clearing('grove', undefined, 12);
  const groupedVarieties = new Set();
  let occupiedWindows = 0;
  let bareWindows = 0;
  for (let seed = 0; seed < 12; seed++) {
    const placements = placeRidgeDecorations(cells, new Set(), seededRandom(seed), () => true);
    const understory = new Map(placements.filter(({ frame }) => /^(?:flower|grass|plant|mushroom)_/.test(frame))
      .map(piece => [key(piece), variety(piece)]));
    for (let row = -10; row <= 10; row += 5) {
      for (let column = -10; column <= 10; column += 5) {
        const neighbors = [];
        for (let y = -1; y <= 1; y++) {
          for (let x = -1; x <= 1; x++) {
            const plant = understory.get(key({ column: column + x, row: row + y }));
            if (plant) neighbors.push(plant);
          }
        }
        const kinds = new Set(neighbors);
        if (neighbors.length >= 6 && kinds.size === 1) {
          occupiedWindows++;
          groupedVarieties.add(neighbors[0]);
        }
        if (neighbors.length === 0) bareWindows++;
      }
    }
  }
  assert.ok(occupiedWindows >= 30, `Only ${occupiedWindows} dense single-variety windows`);
  assert.ok(bareWindows >= 45, `Only ${bareWindows} bare windows`);
  assert.ok([...groupedVarieties].some(kind => kind.startsWith('flower_')));
  assert.ok([...groupedVarieties].some(kind => /^grass(?:_|$)/.test(kind)));
});

test('vegetation scatters off-center with more than one plant on some tiles', () => {
  const cells = clearing('grove', undefined, 10);
  const placements = placeRidgeDecorations(cells, new Set(), seededRandom(35), () => true);
  const vegetation = placements.filter(({ frame }) => /^(?:tree|flower|grass|plant|mushroom)_/.test(frame));
  assert.ok(vegetation.length > 20);
  assert.ok(new Set(vegetation.map(art => JSON.stringify(art.scatter))).size > 20);
  assert.ok(new Set(vegetation.map(key)).size < vegetation.length);
  const rootRadius = ({ frame, scatter }) => Math.max(5, ridgeFrameAnchors[frame].width * scatter.scale / 4);
  for (const [index, plant] of vegetation.entries()) {
    const { x, y, scale } = plant.scatter;
    assert.ok(Math.abs(x) + 2 * Math.abs(y) + rootRadius(plant) * Math.SQRT2 < 64, 'plant stays inside its grass tile');
    assert.ok(scale > 0 && scale <= 1, 'plants are not upsampled');
    assert.ok(vegetation.slice(0, index).every(other => plantDistance(plant, other) >= rootRadius(plant) + rootRadius(other)));
  }
});

test('vegetation groups leave crossings, slopes, routes and landmark buffers open', () => {
  const river = straight('river', 'SE');
  const trail = straight('trail', 'NE');
  const cells = clearing('grove', at => {
    if (at.column === -3) return { slope: 'SE' };
    if (at.column === 3) return { elevation: 1 };
    if (onlyOrigin(at)) return { ...river(at), crossing: 'NE' };
    return river(at) ?? trail(at);
  }, 5);
  const board = new Map(cells.map(cell => [key(cell), cell]));
  const landmark = { column: 2, row: 2 };
  const visible = at => at.row > -5;
  let plants = 0;
  for (let seed = 0; seed < 24; seed++) {
    const placements = placeRidgeDecorations(cells, new Set([key(landmark)]), seededRandom(seed), visible);
    for (const piece of placements.filter(({ frame }) => /^(?:tree|flower|grass|plant|mushroom)_/.test(frame))) {
      plants++;
      const cell = board.get(key(piece));
      assert.ok(cell.ground === 'grass' && !cell.slope && !cell.crossing, `${piece.frame} on ${key(piece)}`);
      assert.equal(piece.elevation, cell.elevation);
      assert.ok(edgeDistance(piece, landmark) > 1);
      assert.ok(visible(piece));
    }
  }
  assert.ok(plants > 100);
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
  for (const art of placements) {
    const at = projectRidge(art, art.elevation);
    const { x, y, width, height } = ridgeFrameAnchors[art.frame];
    const { x: offsetX, y: offsetY, scale } = art.scatter ?? { x: 0, y: 0, scale: 1 };
    const left = at.x + offsetX - x * scale;
    const top = at.y + offsetY - y * scale;
    assert.ok(left >= -130 && left + width * scale <= 130, art.frame);
    assert.ok(top >= -130 && top + height * scale <= 130, art.frame);
  }
});

test('seeded woodland has same-terrace clutches, open grass and room between trunks', () => {
  let denseGroves = 0;
  let solitaryTrees = 0;
  const groupedVarieties = new Set();
  for (let seed = 0; seed < 32; seed++) {
    const { cells, placements, features } = generateWaterfallRidge({ width: 1920, height: 1080 }, seed, { operationBudget: 0 });
    const board = new Map(cells.map(cell => [key(cell), cell]));
    const trees = placements.filter(({ frame }) => /^tree_(?!palm)/.test(frame));
    const reserved = new Set(features.flatMap(feature => feature.reserved.map(key)));
    for (const tree of trees) {
      const cell = board.get(key(tree));
      assert.ok(cell.ground === 'grass' && !cell.slope && cell.cover === 'grove' && !reserved.has(key(tree)));
      const sameTerrace = trees.filter(other => tree !== other && other.elevation === tree.elevation);
      assert.ok(sameTerrace.every(other => plantDistance(tree, other) >= 54), `Crowded trunks in seed ${seed}`);
      if (sameTerrace.filter(other => edgeDistance(tree, other) <= 3 && variety(tree) === variety(other)).length >= 2) {
        denseGroves++;
        groupedVarieties.add(variety(tree));
      }
      if (sameTerrace.every(other => edgeDistance(tree, other) > 4)) solitaryTrees++;
    }
    const openGrass = cells.filter(cell => cell.cover === 'meadow' && cell.ground === 'grass' && !cell.slope &&
      trees.every(tree => tree.elevation !== cell.elevation || edgeDistance(tree, cell) > 2));
    if (cells.some(cell => cell.cover === 'meadow')) assert.ok(openGrass.length > 0);
  }
  assert.ok(denseGroves > 5);
  assert.ok(groupedVarieties.size > 1);
  assert.ok(solitaryTrees > 0);
});