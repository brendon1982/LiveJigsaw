import { orderRidgeArtwork } from '../../src/puzzles/natureTrails/ridgeArtworkOrder.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { seededRandom } from '../../src/domain/seededRandom.ts';
import { ridgeFrameAnchors } from '../../src/puzzles/natureTrails/assets/ridgeFrameAnchors.ts';
import { placeRidgeDecorations } from '../../src/puzzles/natureTrails/ridgeAssetRules.ts';
import { generateNatureTrails } from '../../src/puzzles/natureTrails/ridgeLayout.ts';
import {
  projectRidge, ridgeDirections, ridgeHasCanonicalFill, ridgeOpening, ridgeOpposite, ridgePointKey, ridgeStep,
} from '../../src/puzzles/natureTrails/ridgeModules.ts';

const origin = { column: 0, row: 0 };
const key = ridgePointKey;
const onlyOrigin = at => key(at) === key(origin);
const terrainOrLandmark = /^(?:ground_|cliff_(?:block_|blockSlope_|steps_)|bridge_|bed(?:_|$)|campfire_|tent_|cliff_waterfall)/;
const raisedTerrainProp = /^(?:(?:derived_(?:double_)?)?cliff_|platform_|statue_block_)/;
const soilArt = /^crops_dirt/;
const cropArt = /^(?:crop_|crops_(?:bamboo|corn|leafs|wheat))/;
const decorationInventory = Object.keys(ridgeFrameAnchors)
  .filter(frame => !terrainOrLandmark.test(frame.replace(/^derived_/, '')) && !raisedTerrainProp.test(frame) &&
    !frame.startsWith('hanging_moss_'));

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
    const { cells, features } = generateNatureTrails({ width: 1920, height: 1080 }, seed);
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
  assert.deepEqual(decorationInventory.filter(frame => !soilArt.test(frame) && !cropArt.test(frame) && !seen.has(frame)),
    [], 'Unreachable ambient frames');
  assert.deepEqual([...seen].filter(frame => !decorationInventory.includes(frame)), [], 'Non-decoration frames');
});

test('large logs clear cliff feet without excluding small logs or open ground', () => {
  const logs = cells => [...sample(cells, 2000)].filter(frame => frame.startsWith('log_'));
  const cliff = (...faces) => {
    const upperTiles = new Set(faces.map(face => key(ridgeStep(ridgeOpposite(face)))));
    return clearing('grove', at => upperTiles.has(key(at)) ? { elevation: 2 } : undefined);
  };
  const largeLogs = cells => logs(cells).filter(frame => frame.startsWith('log_large_')).sort();
  assert.deepEqual(largeLogs(clearing('grove')), ['log_large_NE', 'log_large_NW', 'log_large_SE', 'log_large_SW']);
  assert.deepEqual(largeLogs(cliff('SE', 'SW')), []);
  for (const [facing, parallelLogs] of [['SE', ['log_large_NW', 'log_large_SE']], ['SW', ['log_large_NE', 'log_large_SW']]]) {
    const besideCliff = cliff(facing);
    const seen = logs(besideCliff);
    assert.ok(seen.some(frame => /^log_(?:NE|NW|SE|SW)$/.test(frame)), facing);
    assert.deepEqual(seen.filter(frame => frame.startsWith('log_large_')).sort(), parallelLogs, facing);
  }
});

test('hanging moss is only drawn on matching front cliff rims', () => {
  const seen = new Set();
  for (let seed = 0; seed < 16; seed += 1) {
    const { placements } = generateNatureTrails({ width: 1920, height: 1080 }, seed);
    for (const [index, moss] of placements.entries()) {
      if (!moss.frame.startsWith('hanging_moss_')) continue;
      const facing = { hanging_moss_SE: 'SE', hanging_moss_SW: 'SW' }[moss.frame];
      assert.ok(facing, `Unused rear moss: ${moss.frame}`);
      const face = placements[index - 1];
      assert.equal(moss.layer, 'cliffMoss');
      assert.equal(key(face), key(moss));
      assert.equal(face.elevation, moss.elevation);
      assert.match(face.frame, new RegExp(`^(?:derived_double_)?cliff_top_(?:rock|stone)_${facing}$`));
      const sprite = ridgeFrameAnchors[moss.frame];
      const centerX = (moss.scatter?.x ?? 0) - sprite.x + sprite.width / 2;
      assert.equal(centerX, facing === 'SE' ? -32 : 32);
      const top = (moss.scatter?.y ?? 0) - sprite.y;
      assert.equal(top, face.frame.startsWith('derived_double_') ? -153 : -73);
      seen.add(facing);
    }
  }
  assert.deepEqual([...seen].sort(), ['SE', 'SW']);
});

test('pond lilies fit on the painted water, clear of the bank', () => {
  const atlasPath = new URL('../../src/puzzles/natureTrails/assets/', import.meta.url);
  const pages = new Map();
  const shores = new Set();
  for (const seed of [9, 14, 18, 19, 43, 49, 65, 87, 89, 106]) {
    const { placements } = generateNatureTrails({ width: 1920, height: 1080 }, seed);
    const terrain = new Map(placements.filter(art => art.layer === 'terrain').map(art => [key(art), art.frame]));
    for (const lily of placements.filter(art => art.frame.startsWith('lily_'))) {
      const frame = terrain.get(key(lily));
      shores.add(frame.replace(/^derived_/, ''));
      const anchor = ridgeFrameAnchors[frame];
      if (!pages.has(anchor.page)) {
        const image = PNG.sync.read(readFileSync(new URL(`ridge-${anchor.page}.png`, atlasPath)));
        const xml = readFileSync(new URL(`ridge-${anchor.page}.xml`, atlasPath), 'utf8');
        pages.set(anchor.page, { image, xml });
      }
      const { image, xml } = pages.get(anchor.page);
      const [, left, top] = xml.match(new RegExp(`name="${frame}" x="(\\d+)" y="(\\d+)"`)).map(Number);
      const { x, y } = lily.scatter ?? { x: 0, y: 0 };
      const sprite = ridgeFrameAnchors[lily.frame];
      for (let dy = -sprite.y - 1; dy <= sprite.height - sprite.y + 1; dy++) {
        for (let dx = -sprite.x - 1; dx <= sprite.width - sprite.x + 1; dx++) {
          const offset = ((top + anchor.y + y + dy) * image.width + left + anchor.x + x + dx) * 4;
          const [r, g, b, alpha] = image.data.subarray(offset, offset + 4);
          assert.ok(alpha >= 250 && r > 120 && g > 200 && b > 185 && g - r > 35 && g - b < 35,
            `${frame}: ${lily.frame} at (${x}, ${y}) overlaps the bank`);
        }
      }
    }
  }
  for (const direction of ridgeDirections) {
    assert.ok(shores.has(`ground_riverCorner_${direction}`), `sample includes a ${direction} pond corner lily`);
    assert.ok(shores.has(`ground_riverSide_${direction}`), `sample includes a ${direction} pond side lily`);
  }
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
    const fences = (inFrame, exclusions, landscape = cells) => {
      const placements = placeRidgeDecorations(landscape, exclusions, seededRandom(seed), inFrame);
      const beds = new Set(placements.filter(({ frame }) => soilArt.test(frame)).map(key));
      return placements.filter(art => art.frame.startsWith('fence_') && !beds.has(key(art)));
    };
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

test('crop plots use connected soil beds and reserve their perimeter for fences and a gate', () => {
  const cells = clearing('meadow', undefined, 4);
  const enclosures = new Set();
  const shapes = new Set();
  const links = {
    End_NE: 'SE', End_NW: 'NE', End_SE: 'SW', End_SW: 'NW',
    _NE: 'SENW', _SE: 'NESW', Corner_NE: 'SWNW', Corner_SW: 'NESE',
    Corner_NW: 'SESW', Corner_SE: 'NENW',
  };
  for (let seed = 0; seed < 120; seed++) {
    const art = placeRidgeDecorations(cells, new Set(), seededRandom(seed), () => true);
    const soil = art.filter(({ frame }) => soilArt.test(frame));
    const plants = art.filter(({ frame }) => cropArt.test(frame));
    assert.deepEqual(plants.map(key).sort(), soil.map(key).sort());
    if (!soil.length) continue;
    shapes.add(soil.length);
    const beds = new Map(soil.map(bed => [key(bed), bed]));
    const directions = bed => ridgeDirections.filter(dir => links[bed.frame.slice('crops_dirtRow'.length)].includes(dir));
    const connected = new Set([soil[0]]);
    for (const bed of connected) {
      for (const dir of directions(bed)) {
        const step = ridgeStep(dir);
        const next = beds.get(key({ column: bed.column + step.column, row: bed.row + step.row }));
        assert.ok(next && directions(next).includes(ridgeOpposite(dir)), bed.frame);
        connected.add(next);
      }
    }
    assert.equal(connected.size, soil.length);
    const edgeKey = (bed, direction) => `${key(bed)}:${direction}`;
    const perimeter = new Set(soil.flatMap(bed => ridgeDirections.flatMap(direction => {
      const step = ridgeStep(direction);
      return beds.has(key({ column: bed.column + step.column, row: bed.row + step.row })) ? [] : [edgeKey(bed, direction)];
    })));
    const fences = art.filter(piece => piece.frame.startsWith('fence_') && beds.has(key(piece)));
    assert.ok(fences.every(piece => perimeter.has(edgeKey(piece, piece.frame.slice(-2)))));
    const ordered = orderRidgeArtwork(art);
    const plantsByCell = new Map(plants.map(plant => [key(plant), plant]));
    for (const fence of fences) {
      const plant = plantsByCell.get(key(fence));
      const behindPlant = fence.frame.endsWith('_NE') || fence.frame.endsWith('_NW');
      assert.equal(ordered.indexOf(fence) < ordered.indexOf(plant), behindPlant, `${fence.frame} and ${plant.frame} on ${beds.get(key(fence)).frame}`);
    }
    const gates = fences.filter(({ frame }) => frame.startsWith('fence_gate_')).length;
    assert.equal(gates, Number(fences.length === perimeter.size));
    enclosures.add(fences.length === 0 ? 'open' : gates ? 'enclosed' : 'partial');
  }
  assert.deepEqual(shapes, new Set([3, 4, 6]));
  assert.deepEqual(enclosures, new Set(['open', 'partial', 'enclosed']));
  assert.ok([...sample(clearing('meadow'), 500)].every(frame => !cropArt.test(frame) && !soilArt.test(frame)));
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
