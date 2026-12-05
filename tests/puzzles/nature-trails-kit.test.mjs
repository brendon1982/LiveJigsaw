import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { PNG } from 'pngjs';
import { ridgeFrameAnchors } from '../../src/puzzles/natureTrails/assets/ridgeFrameAnchors.ts';
import {
  fitRidgeModule, ridgeCanonicalTile, ridgeDirections, ridgeEdgesJoin, ridgeHasCanonicalFill, ridgeModules,
  ridgeOpening, ridgeOpposite, ridgePointKey, ridgeShoreCorners, ridgeStep, ridgeTerrainPlacements, ridgeTileVariants,
} from '../../src/puzzles/natureTrails/ridgeModules.ts';

const assets = new URL('../../src/puzzles/natureTrails/assets/', import.meta.url);
const asset = name => readFileSync(new URL(name, assets));
const atlasFiles = readdirSync(assets).filter(name => /^ridge-\d+\.(png|xml)$/.test(name));
const pages = atlasFiles.filter(name => name.endsWith('.xml'))
  .map(name => Number(name.slice(6, -4))).sort((a, b) => a - b).map(loadPage);
const frames = new Map(pages.flatMap(({ rectangles }) => rectangles.map(frame => [frame.name, frame])));

function loadPage(page) {
  const atlas = PNG.sync.read(asset(`ridge-${page}.png`));
  const xml = new DOMParser().parseFromString(asset(`ridge-${page}.xml`).toString(), 'application/xml');
  const rectangles = Array.from(xml.getElementsByTagName('SubTexture'), frame => ({
    name: frame.getAttribute('name'), page,
    x: Number(frame.getAttribute('x')), y: Number(frame.getAttribute('y')),
    width: Number(frame.getAttribute('width')), height: Number(frame.getAttribute('height')),
  }));
  return { page, atlas, imagePath: xml.documentElement.getAttribute('imagePath'), rectangles };
}

function pixel(page, x, y) {
  const { atlas } = pages[page];
  assert.ok(x >= 0 && x < atlas.width && y >= 0 && y < atlas.height);
  const offset = (y * atlas.width + x) * 4;
  return atlas.data.subarray(offset, offset + 4);
}

function registeredPixel(name, dx, dy) {
  const frame = frames.get(name);
  const anchor = ridgeFrameAnchors[name];
  const column = anchor.x + dx;
  const row = anchor.y + dy;
  if (column < 0 || column >= frame.width || row < 0 || row >= frame.height) return [0, 0, 0, 0];
  return pixel(anchor.page, frame.x + column, frame.y + row);
}

const edgeSamples = [[32, -16], [32, 16], [-32, 16], [-32, -16]];

test('tilled soil joins have an opaque top across straight rows, ends and corners in both directions', () => {
  const joins = [
    { sign: 1, upper: ['_NE', '_SW', 'End_NE', 'Corner_NW', 'Corner_SW'],
      lower: ['_NE', '_SW', 'End_SW', 'Corner_NE', 'Corner_SE'] },
    { sign: -1, upper: ['_NW', '_SE', 'End_SE', 'Corner_NW', 'Corner_NE'],
      lower: ['_NW', '_SE', 'End_NW', 'Corner_SW', 'Corner_SE'] },
  ];
  for (const { sign, upper, lower } of joins) {
    for (const back of upper) {
      for (const front of lower) {
        for (let along = 28; along <= 36; along += 2) {
          for (let across = -4; across <= 10; across += 2) {
            const x = sign * (along + across);
            const y = (along - across) / 2;
            const [backRed, , , backAlpha] = registeredPixel(`crops_dirtRow${back}`, x, y);
            const [frontRed, , , frontAlpha] = registeredPixel(`crops_dirtRow${front}`, x - sign * 64, y - 32);
            const red = (frontRed * frontAlpha + backRed * backAlpha * (1 - frontAlpha / 255)) / 255;
            assert.ok(red >= 232, `${back} to ${front} has a gap or a cut face at ${x},${y} (red=${red})`);
          }
        }
      }
    }
  }
});

function rimPixel(frame, dx, dy) {
  const rim = registeredPixel(frame, dx, dy);
  // The open back edge starts below the normal grass rim.
  return rim[3] ? rim : registeredPixel(frame, dx, dy + 6);
}

test('the manifest includes the complete sorted source inventory alongside derived frames', () => {
  const names = Object.keys(ridgeFrameAnchors);
  assert.deepEqual(names, [...names].sort());
  const rawNames = names.filter(name => !name.startsWith('derived_'));
  assert.equal(rawNames.length, 1316);
  // Fingerprint the source filenames so this test does not need the unpacked art kit.
  assert.equal(createHash('sha256').update(rawNames.join('\n')).digest('hex'),
    'dc6680e512dfbd7979287c23a6c02a0080c8ef1d593e05409bea116dffea58a7');
  const derivedNames = names.filter(name => name.startsWith('derived_'));
  assert.equal(derivedNames.length, 70 + 24 + 6);
  for (const name of derivedNames) {
    const sourceName = name === 'derived_ground_routeBed_NE' ? 'ground_grass_NE'
      : name.replace(/^derived_(?:double_)?/, '').replace(/(top)Large/i, '$1');
    assert.ok(rawNames.includes(sourceName), name);
  }
});

test('wide cliff faces keep the grassy rim and authored foot of their matching orientation', () => {
  for (const name of Object.keys(ridgeFrameAnchors).filter(name => /TopLarge_/i.test(name))) {
    const source = name.replace(/^derived_/, '').replace(/(top)Large/i, '$1');
    const anchor = ridgeFrameAnchors[name];
    assert.deepEqual(anchor, { ...ridgeFrameAnchors[source], page: anchor.page });
    let textureChanged = false;
    for (let y = -anchor.y; y < anchor.height - anchor.y; y++) {
      for (let x = -anchor.x; x < anchor.width - anchor.x; x++) {
        const authored = registeredPixel(source, x, y);
        const wide = registeredPixel(name, x, y);
        assert.equal(wide[3], authored[3], name);
        if (y <= -70 || y >= -8) assert.deepEqual(wide, authored, name);
        else if (!wide.equals(authored)) textureChanged = true;
      }
    }
    assert.ok(textureChanged, name);
  }
});

test('double-height cliff frames preserve the grassy lip and foot with one opaque face between them', () => {
  const derived = Object.keys(ridgeFrameAnchors).filter(name => name.startsWith('derived_double_'));
  assert.equal(derived.length, 24);
  for (const name of derived) {
    const raw = name.slice('derived_double_'.length);
    const { x, y, width, height } = ridgeFrameAnchors[raw];
    const taller = ridgeFrameAnchors[name];
    assert.deepEqual([taller.x, taller.y, taller.width, taller.height], [x, y + 80, width, height + 80], name);
    const column = Math.floor(width / 2) - x;
    const solid = Array.from({ length: height }, (_, row) => row - y)
      .filter(row => registeredPixel(raw, column, row)[3] === 255);
    const top = solid[0], bottom = solid.at(-1);
    assert.deepEqual(registeredPixel(name, column, top - 80), registeredPixel(raw, column, top));
    assert.deepEqual(registeredPixel(name, column, bottom), registeredPixel(raw, column, bottom));
    for (let row = top - 80; row <= bottom; row++) assert.equal(registeredPixel(name, column, row)[3], 255, `${name} row ${row}`);
  }
  // The overhanging grass at the side of the wall must not extend all the way to the foot.
  for (let row = -88; row < 0; row++) {
    assert.equal(registeredPixel('derived_double_cliff_top_rock_SE', 14, row)[3], 0);
  }
});

test('cliff rims match the grass at the diagonal join and its tips', () => {
  const grass = registeredPixel('derived_ground_grass_NE', 0, 0).slice(0, 3);
  for (const material of ['rock', 'stone']) {
    for (const [shape, direction, points] of [
      ['top', 'SE', [[-48, -88], [-32, -96], [-16, -104]]],
      ['top', 'SW', [[16, -103], [32, -95], [64, -79]]],
      ['cornerTop', 'SE', [[0, -111]]],
      ['cornerInnerTop', 'SE', [[-32, -96], [32, -95], [64, -79]]],
    ]) {
      for (const [prefix, rise] of [['', 0], ['derived_double_', 80]]) {
        const frame = `${prefix}cliff_${shape}_${material}_${direction}`;
        for (const [x, y] of points) {
          const pixel = registeredPixel(frame, x, y - rise);
          assert.ok(pixel[3] > 0, `${frame} covers the join at ${x},${y}`);
          assert.deepEqual(pixel.slice(0, 3), grass, `${frame} matches grass at ${x},${y}`);
        }
      }
    }
  }
});

test('cliff feet retain their authored coverage where neighboring faces meet', () => {
  for (const height of ['', 'derived_double_']) {
    for (const material of ['rock', 'stone']) {
      for (const [shape, facing, points] of [
        ['top', 'SE', [[-56, 1], [8, -30]]],
        ['top', 'SW', [[56, 1], [-8, -30]]],
        ['cornerInnerTop', 'SE', [[-56, 1], [56, 1], [0, -26]]],
      ]) {
        const frame = `${height}cliff_${shape}_${material}_${facing}`;
        for (const [x, y] of points) {
          assert.equal(registeredPixel(frame, x, y)[3], 255, `${frame} reaches the join at ${x},${y}`);
        }
      }
    }
  }
});

test('atlas pages are bounded and match the manifest without duplicate frames or overlapping gutters', () => {
  assert.ok(pages.length > 1);
  assert.deepEqual(atlasFiles.sort(), pages.flatMap((_, index) => [`ridge-${index}.png`, `ridge-${index}.xml`]).sort());
  const rectangles = pages.flatMap(page => page.rectangles);
  assert.deepEqual(rectangles.map(({ name }) => name), Object.keys(ridgeFrameAnchors));
  assert.equal(rectangles.length, frames.size);
  for (const { page, atlas, imagePath, rectangles } of pages) {
    assert.equal(imagePath, `ridge-${page}.png`);
    assert.ok(atlas.width <= 2048 && atlas.height <= 2048);
    assert.ok(rectangles.length > 0);
    for (const [index, { name, x, y, width, height }] of rectangles.entries()) {
      const anchor = ridgeFrameAnchors[name];
      assert.deepEqual([anchor.page, anchor.width, anchor.height], [page, width, height], name);
      const left = 256 - anchor.x;
      const top = 315 - anchor.y;
      assert.ok(left >= 0 && top >= 0 && left + width <= 512 && top + height <= 512, name);
      assert.ok(width > 0 && height > 0 && x >= 2 && y >= 2 &&
        x + width + 2 <= atlas.width && y + height + 2 <= atlas.height, name);
      for (let previous = 0; previous < index; previous += 1) {
        const other = rectangles[previous];
        assert.ok(x + width + 4 <= other.x || other.x + other.width + 4 <= x ||
          y + height + 4 <= other.y || other.y + other.height + 4 <= y, `${name} overlaps ${other.name}`);
      }
    }
  }
});

test('every trimmed frame has two extruded edge pixels including the corners', () => {
  assert.ok(frames.size > 0);
  for (const [name, { page, x, y, width, height }] of frames) {
    for (let row = -2; row < height + 2; row += 1) {
      for (let column = -2; column < width + 2; column += 1) {
        if (column >= 0 && column < width && row >= 0 && row < height) continue;
        const edgeX = Math.min(Math.max(column, 0), width - 1);
        const edgeY = Math.min(Math.max(row, 0), height - 1);
        assert.deepEqual(pixel(page, x + column, y + row), pixel(page, x + edgeX, y + edgeY), name);
      }
    }
  }
});

test('the route bed keeps raw grass registration without overwriting its pixels', () => {
  const raw = frames.get('ground_grass_NE');
  const bed = frames.get('derived_ground_routeBed_NE');
  const { page: rawPage, ...rawAnchor } = ridgeFrameAnchors[raw.name];
  const { page: bedPage, ...bedAnchor } = ridgeFrameAnchors[bed.name];
  assert.deepEqual(bedAnchor, rawAnchor);
  const at = (frame, x, y) => pixel(frame.page, frame.x + x, frame.y + y);
  let softenedPixels = 0;
  for (let row = 0; row < raw.height; row += 1) {
    for (let column = 0; column < raw.width; column += 1) {
      const alpha = at(raw, column, row)[3];
      const treatedAlpha = alpha >= 96 ? 255 : alpha;
      if (alpha !== treatedAlpha) softenedPixels += 1;
      if (alpha) assert.deepEqual([...at(bed, column, row)], [181, 102, 65, treatedAlpha]);
    }
  }
  assert.ok(softenedPixels > 0);
});

test('flat grass and recessed open water cover shared edges with an opaque, uniform color', () => {
  for (const [source, depth] of [['ground_grass_NE', 0], ['ground_riverOpen_NE', 4]]) {
    const derived = `derived_${source}`;
    const surface = [...registeredPixel(source, 0, 8)];
    assert.equal(surface[3], 255);
    assert.deepEqual([...registeredPixel(derived, 0, 0)], surface);
    for (let x = -64; x <= 64; x += 2) {
      const edge = 32 - Math.abs(x) / 2;
      for (const y of [-edge, edge]) {
        assert.deepEqual([...registeredPixel(derived, x, depth + y)], surface, `${derived} (${x}, ${depth + y})`);
      }
    }
    assert.equal(registeredPixel(derived, 20, depth + 32)[3], 0);
    if (!depth) {
      for (const [x, y] of [[-69, 0], [68, 0], [0, -34], [0, 34]]) {
        assert.deepEqual([...registeredPixel(derived, x, y)], surface, `${derived} overlap at ${x},${y}`);
      }
    }
    assert.equal(registeredPixel(derived, 0, depth - (depth ? 33 : 35))[3], 0);
  }
});

test('derived cliff faces remove the cap and extend the two-pixel rim without altering the raw cliff', () => {
  for (const [material, faceTop] of [['rock', -47], ['stone', -46]]) {
    const cliff = `cliff_block_${material}_NE`;
    const derived = `derived_${cliff}`;
    const cap = registeredPixel(cliff, 0, -70);
    assert.ok(cap[3] > 0 && cap[1] > cap[0] && cap[1] > cap[2]);
    assert.equal(registeredPixel(derived, 0, -70)[3], 0);
    const face = registeredPixel(cliff, 0, faceTop);
    assert.equal(face[3], 255);
    for (const row of [faceTop - 2, faceTop - 1, faceTop]) {
      assert.deepEqual(registeredPixel(derived, 0, row), face);
    }
    assert.equal(registeredPixel(derived, 0, faceTop - 3)[3], 0);
  }
});

test('canonical fill uses derived frames for seam-treated terrain and capless cliff faces', () => {
  const raisedTrail = { ground: 'trail', openings: ridgeOpening('SW'), elevation: 1 };
  const placements = ridgeTerrainPlacements({ column: 0, row: 0 }, raisedTrail);
  assert.deepEqual(placements.map(({ frame }) => frame), [
    'derived_cliff_block_rock_NE', 'derived_ground_routeBed_NE', 'derived_ground_pathEndClosed_NE',
  ]);
  for (const { frame } of placements) assert.ok(frames.has(frame), frame);
  assert.ok(frames.has('cliff_waterfallTop_rock_SE'), 'Untreated artwork keeps its source name');
});

test('trail banks leave the neighboring dirt visible beyond a shared opening', () => {
  for (const [foreground, background, x, y, neighborX] of [
    ['SW', 'NE', 56, -6, 64],
    ['SE', 'NW', -58, -6, -64],
  ]) {
    const above = registeredPixel(`derived_ground_pathEndClosed_${foreground}`, x, y);
    const below = registeredPixel(`derived_ground_pathEndClosed_${background}`, x - neighborX, y + 32);
    assert.equal(above[3], 0, `${foreground}: no grass overlap at the opening`);
    assert.equal(below[3], 255, `${background}: solid dirt under the opening`);
    assert.ok(below[0] > below[1] && below[1] > below[2], `${background}: dirt color under the opening`);
  }
});

test('oriented trail and river variants retain the openings advertised by their edge signatures', () => {
  for (const ground of ['trail', 'river']) {
    assert.equal(ridgeCanonicalTile({ ground, openings: 0, elevation: 0 }), undefined);
    for (let openings = 1; openings <= 15; openings += 1) {
      const variants = ridgeTileVariants({ ground, openings, elevation: 2 });
      assert.ok(variants.length > 0);
      for (const tile of variants) {
        assert.ok(tile.weight > 0);
        for (const [index, [dx, dy]] of edgeSamples.entries()) {
          const [red, green, blue, alpha] = rimPixel(tile.frame, dx, dy);
          const medium = red > green ? 'trail' : blue >= green ? 'water' : 'bank';
          const expected = openings & ridgeOpening(ridgeDirections[index]) ? (ground === 'trail' ? 'trail' : 'water') : 'bank';
          assert.ok(alpha > 0, `${tile.frame} ${ridgeDirections[index]} is transparent`);
          assert.deepEqual(tile.edges[index], { medium: expected, elevation: 2 });
          assert.equal(medium, expected, `${tile.frame} ${ridgeDirections[index]} pixel does not match its edge`);
        }
      }
    }
  }
});

test('a slope defines matching high and low edges and rejects crossing slope profiles', () => {
  const slope = ridgeCanonicalTile({ ground: 'grass', openings: 0, elevation: 2, slope: 'SE' });
  assert.deepEqual(slope.edges.map(({ elevation, endElevation }) => [elevation, endElevation]),
    [[3, 2], [2, 2], [2, 3], [3, 3]]);
  assert.ok(ridgeEdgesJoin(slope.edges[0], { medium: 'bank', elevation: 2, endElevation: 3 }));
  assert.ok(!ridgeEdgesJoin(slope.edges[0], { medium: 'bank', elevation: 3, endElevation: 2 }));
  assert.equal(ridgeCanonicalTile({ ground: 'trail', openings: 1, elevation: 2, slope: 'SE' }), undefined);
  assert.ok(!ridgeEdgesJoin({ medium: 'water', elevation: 2 }, { medium: 'water', elevation: 1 }));
  assert.ok(ridgeEdgesJoin({ medium: 'water', elevation: 2 }, { medium: 'water', elevation: 1 }, true));
});

test('shoreline art preserves narrow inlets, broad water, and banks in all orientations', () => {
  const available = new Set();
  for (let openings = 0; openings < 16; openings += 1) {
    for (let shoreCorners = 0; shoreCorners < 16; shoreCorners += 1) {
      const tile = ridgeCanonicalTile({ ground: 'pond', openings, shoreCorners, elevation: 0 });
      if (!tile) continue;
      available.add(tile.frame);
      for (const [index, [dx, dy]] of edgeSamples.entries()) {
        const [red, green, blue, alpha] = rimPixel(tile.frame, dx, dy);
        const expected = openings & ridgeOpening(ridgeDirections[index]) ? 'water' : 'bank';
        assert.ok(alpha > 0, tile.frame);
        assert.equal(blue >= green && green > red ? 'water' : 'bank', expected, `${tile.frame} ${ridgeDirections[index]}`);
        assert.equal(tile.edges[index].medium, expected);
      }
    }
  }
  assert.equal(available.size, 22);

  const inlet = ridgeCanonicalTile({ ground: 'pond', openings: 15, shoreCorners: ridgeShoreCorners(ridgeOpening('NW')), elevation: 0 });
  const openWater = ridgeCanonicalTile({ ground: 'pond', openings: 15, elevation: 0 });
  const channel = ridgeCanonicalTile({ ground: 'river', openings: ridgeOpening('SE'), elevation: 0 });
  assert.equal(inlet.frame, 'derived_ground_riverSideOpen_NW');
  assert.ok(ridgeEdgesJoin(inlet.edges[3], channel.edges[1]));
  assert.ok(ridgeEdgesJoin(inlet.edges[1], openWater.edges[3]));
  assert.ok(!ridgeEdgesJoin(openWater.edges[3], channel.edges[1]));
});

test('trail ramps join both approaches only at their authored heights and orientation', () => {
  const site = { column: 0, row: 0 };
  for (const downhill of ['SE', 'SW']) {
    const uphill = ridgeOpposite(downhill);
    const low = ridgeStep(downhill), high = ridgeStep(uphill);
    const tint = 0xe1ffed;
    const ramp = { ground: 'trail', openings: ridgeOpening(downhill) | ridgeOpening(uphill), elevation: 0, slope: downhill, tint };
    const cells = new Map([
      [ridgePointKey(site), ramp],
      [ridgePointKey(low), { ground: 'trail', openings: ridgeOpening(uphill), elevation: 0, tint }],
      [ridgePointKey(high), { ground: 'trail', openings: ridgeOpening(downhill), elevation: 1 }],
    ]);
    const find = at => cells.get(ridgePointKey(at));
    assert.equal(ridgeCanonicalTile(ramp).frame, `cliff_blockSlope_rock_${downhill}`);
    for (const at of [site, low]) {
      const [bed, surface] = ridgeTerrainPlacements(at, find(at));
      const underlay = at === site ? 'derived_ground_grass_NE' : 'derived_ground_routeBed_NE';
      assert.deepEqual(bed, { ...at, elevation: surface.elevation, frame: underlay, layer: 'underlay', tint });
      assert.equal(surface.layer, at === site ? 'slope' : 'terrain');
      assert.equal(surface.tint, tint);
    }
    assert.ok(ridgeHasCanonicalFill([site], find));
    cells.set(ridgePointKey(high), { ...find(high), elevation: 0 });
    assert.ok(!ridgeHasCanonicalFill([high], find));
    cells.set(ridgePointKey(high), { ...find(high), elevation: -1 });
    assert.ok(!ridgeHasCanonicalFill([site], find));
  }
});

test('canonical edit validation permits only the declared downhill cascade edge', () => {
  const high = { column: 0, row: 0 };
  const low = { column: 1, row: 0 };
  const upstream = { column: -1, row: 0 };
  const downstream = { column: 2, row: 0 };
  const channel = { ground: 'river', openings: ridgeOpening('NW') | ridgeOpening('SE') };
  const cells = new Map([
    [ridgePointKey(high), { ...channel, elevation: 1 }], [ridgePointKey(low), { ...channel, elevation: 0 }],
    [ridgePointKey(upstream), { ...channel, elevation: 1 }], [ridgePointKey(downstream), { ...channel, elevation: 0 }],
  ]);
  const find = at => cells.get(ridgePointKey(at));
  const cascade = fitRidgeModule(ridgeModules.cascade[0], high, find, new Set());
  assert.ok(cascade);
  assert.ok(!ridgeHasCanonicalFill([high, low], find));
  assert.ok(ridgeHasCanonicalFill([high, low], find, [cascade]));
  cells.set(ridgePointKey(upstream), { ...channel, elevation: 2 });
  assert.ok(!ridgeHasCanonicalFill([upstream], find, [cascade]));
  cells.set(ridgePointKey(low), { ...channel, elevation: 1 });
  assert.ok(!ridgeHasCanonicalFill([high], find, [cascade]));
});

test('bridge rails run parallel to the trail, not across the approaches', () => {
  assert.deepEqual(ridgeModules.bridge.map(({ orientation, sprites }) => [orientation, sprites[0].frame]), [
    ['NE', 'bridge_wood_SE'], ['SE', 'bridge_wood_NE'],
  ]);
});

test('all module orientations require their full footprint, elevation and reciprocal approach joins', () => {
  const origin = { column: 7, row: 11 };
  const translate = ({ column, row }) => ({ column: origin.column + column, row: origin.row + row });
  for (const recipe of Object.values(ridgeModules).flat()) {
    const cells = new Map(recipe.footprint.map(({ ground, openings, crossing, rise, ...at }) =>
      [ridgePointKey(translate(at)), { ground, openings, crossing, elevation: 2 + rise }]));
    const ports = recipe.connections.map(connection => {
      const from = translate(connection);
      const offset = ridgeStep(connection.direction);
      const key = ridgePointKey({ column: from.column + offset.column, row: from.row + offset.row });
      cells.set(key, {
        ground: connection.medium === 'water' ? 'river' : 'trail',
        openings: ridgeOpening(ridgeOpposite(connection.direction)),
        elevation: cells.get(ridgePointKey(from)).elevation,
      });
      return key;
    });

    const lookUp = point => cells.get(ridgePointKey(point));
    const fit = occupied => fitRidgeModule(recipe, origin, lookUp, new Set(occupied));
    const instance = fit([]);
    const name = `${recipe.feature} ${recipe.orientation}`;
    assert.ok(instance, name);
    assert.equal(new Set(instance.reserved.map(ridgePointKey)).size, recipe.footprint.length, name);
    assert.ok(instance.placements.every(({ frame }) => frames.has(frame)), name);
    for (const at of instance.reserved) {
      const key = ridgePointKey(at);
      assert.equal(fit([key]), undefined, `${name}: occupied ${key}`);
      const original = cells.get(key);
      cells.set(key, { ...original, elevation: original.elevation + 1 });
      assert.equal(fit([]), undefined, `${name}: mismatched elevation at ${key}`);
      cells.set(key, original);
    }
    for (const key of ports) {
      const original = cells.get(key);
      cells.delete(key);
      assert.equal(fit([]), undefined, `${name}: missing connection at ${key}`);
      cells.set(key, original);
    }
  }
});
