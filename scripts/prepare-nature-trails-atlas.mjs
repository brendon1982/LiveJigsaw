import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants as compression } from 'node:zlib';
import { PNG } from 'pngjs';

const source = process.argv[2] ?? join('tmp', 'Puzzle', 'Isometric');
const output = join('src', 'puzzles', 'natureTrails', 'assets');
const pageLimit = 2048;
const padding = 2;
const groundCenter = { x: 256, y: 315 };
const halfWidth = 64;
const halfHeight = 32;
const terraceHeight = 80;
const grassOverlap = 3;
const grassSideTip = halfWidth + 2 * grassOverlap;
const grassVerticalTip = halfHeight + grassOverlap - 1;
const directions = ['NE', 'SE', 'SW', 'NW'];
const oriented = (name, orientations = directions) => orientations.map(direction => `${name}_${direction}`);
const routes = ['path', 'river'].flatMap(route => [
  ...['EndClosed', 'Bend', 'BendBank', 'Split'].flatMap(shape => oriented(`ground_${route}${shape}`)),
  ...oriented(`ground_${route}Straight`, ['NE', 'SE']),
  ...oriented(`ground_${route}Rocks`, ['NE', 'SE']),
  `ground_${route}Cross_NE`,
]);
const seamTreatedNames = [
  'ground_grass_NE', 'ground_routeBed_NE', 'ground_riverTile_NE', ...routes,
  'ground_riverOpen_NE', ...['Side', 'SideOpen', 'Corner', 'CornerSmall', 'End']
    .flatMap(shape => oriented(`ground_river${shape}`)),
  ...['rock', 'stone'].flatMap(material => oriented(`cliff_block_${material}`, ['NE', 'SE'])),
];
const cliffRimNames = ['top', 'cornerTop', 'cornerInnerTop'].flatMap(shape =>
  ['rock', 'stone'].flatMap(material => oriented(`cliff_${shape}_${material}`)));
const cliffRims = new Set(cliffRimNames);
const wideCliffRims = new Map([
  ['top', 'large', ['SE', 'SW']],
  ['cornerInnerTop', 'cornerInnerLarge', ['SE']],
].flatMap(([rim, face, facings]) => ['rock', 'stone'].flatMap(material => facings.map(facing => [
  `derived_cliff_${rim}Large_${material}_${facing}`,
  { rim: `cliff_${rim}_${material}_${facing}`, face: `cliff_${face}_${material}_${facing}` },
]))));
const grassSource = PNG.sync.read(readFileSync(join(source, 'ground_grass_NE.png')));
const grassSample = ((groundCenter.y + 8) * grassSource.width + groundCenter.x) * 4;
const grass = grassSource.data.subarray(grassSample, grassSample + 3);

function frameInventory() {
  const sources = new Map();
  for (const file of readdirSync(source, { withFileTypes: true })) {
    if (!file.isFile() || !file.name.endsWith('.png')) continue;
    const name = file.name.slice(0, -4);
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(name) || name.startsWith('derived_')) {
      throw new Error(`Invalid source frame name: ${name}`);
    }
    sources.set(name, name);
  }
  for (const name of seamTreatedNames) {
    const sourceName = name === 'ground_routeBed_NE' ? 'ground_grass_NE' : name;
    if (!sources.has(sourceName)) throw new Error(`Missing source frame: ${sourceName}`);
    sources.set(`derived_${name}`, sourceName);
  }
  for (const name of cliffRimNames) {
    if (!sources.has(name)) throw new Error(`Missing source frame: ${name}`);
    sources.set(`derived_double_${name}`, name);
  }
  for (const [name, { rim, face }] of wideCliffRims) {
    if (!sources.has(rim) || !sources.has(face)) throw new Error(`Missing wide cliff artwork: ${name}`);
    sources.set(name, rim);
  }
  return [...sources.keys()].sort().map(name => [name, sources.get(name)]);
}

function prepareCliffFace(image) {
  for (let x = 0; x < image.width; x += 1) {
    let faceTop = -1;
    for (let y = 0; y < image.height; y += 1) {
      const offset = (y * image.width + x) * 4;
      const [red, green, blue, alpha] = image.data.subarray(offset, offset + 4);
      // The raised terrain supplies its own cap. Keep the recessed trails and rivers clear.
      if (green > red && green > blue) image.data[offset + 3] = 0;
      else if (faceTop === -1 && alpha >= 96) faceTop = y;
    }
    // Extend the face just under the replacement cap so its antialiased rim cannot reveal the board.
    if (faceTop < 2) continue;
    const rim = (faceTop * image.width + x) * 4;
    for (let y = faceTop - 2; y < faceTop; y += 1) {
      image.data.copy(image.data, (y * image.width + x) * 4, rim, rim + 4);
    }
  }
}

function prepareFlatCap(image, depth = 0) {
  const centerX = groundCenter.x, centerY = groundCenter.y + depth;
  const sample = ((groundCenter.y + 8) * image.width + centerX) * 4;
  const surface = [...image.data.subarray(sample, sample + 3), 255];
  image.data.fill(0);
  const overlap = depth ? 1 : grassOverlap;
  const sideTip = depth ? halfWidth + 1 : grassSideTip;
  const verticalTip = depth ? halfHeight : grassVerticalTip;
  for (let y = -verticalTip; y <= verticalTip; y += 1) {
    for (let x = -sideTip; x < sideTip; x += 1) {
      // Cover the four-way tips over the cliff supports when linear filtering samples between pixels.
      if (diamondRadius(x, y) > halfHeight + overlap) continue;
      image.data.set(surface, ((centerY + y) * image.width + centerX + x) * 4);
    }
  }
}

function diamondRadius(x, y) {
  return Math.abs(x + 0.5) / 2 + Math.abs(y);
}

function prepareGrassBanks(image) {
  const authored = Buffer.from(image.data);
  const pixel = (x, y) => ((groundCenter.y + y) * image.width + groundCenter.x + x) * 4;
  const isGrass = index => authored[index + 3] > 0 && authored[index + 1] > authored[index] && authored[index + 1] > authored[index + 2];
  const closesEdge = (horizontal, vertical) => {
    for (let run = 4; run < halfWidth - 4; run += 2) {
      const edgeY = halfHeight - run / 2;
      if (!isGrass(pixel(horizontal * run, vertical * (edgeY - 1)))) return false;
    }
    return true;
  };
  const closedEdges = [[1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => closesEdge(x, y));
  for (let y = -grassVerticalTip; y <= grassVerticalTip; y += 1) {
    for (let x = -grassSideTip; x < grassSideTip; x += 1) {
      const radius = diamondRadius(x, y);
      if (radius < halfHeight - 3 || radius > halfHeight + grassOverlap) continue;
      const index = pixel(x, y);
      const edge = x >= 0 ? (y < 0 ? 0 : 1) : (y >= 0 ? 2 : 3);
      const closed = closedEdges[edge];
      // Grass may overlap a closed bank. Along a trail or river opening it stays on its own tile.
      if (!closed && radius > halfHeight) {
        if (isGrass(index)) image.data.set(grass, index);
        continue;
      }
      const inside = Math.abs(y) > 2 ? pixel(x, y - 3 * Math.sign(y)) : pixel(x - 6 * Math.sign(x), y);
      if (!isGrass(index) && (!closed || authored[index + 3] || !isGrass(inside))) continue;
      image.data.set(grass, index);
      image.data[index + 3] = 255;
    }
  }
}

function blendCliffRimIntoGrass(name, image, height) {
  const [, shape, , facing] = name.split('_');
  const steps = [[halfWidth, -halfHeight], [halfWidth, halfHeight],
    [-halfWidth, halfHeight], [-halfWidth, -halfHeight]];
  const back = (directions.indexOf(facing) + 2) % directions.length;
  const first = steps[back];
  const second = steps[(back + 1) % directions.length];
  const caps = shape === 'top' ? [first] : shape === 'cornerInnerTop' ? [first, second]
    : [[first[0] + second[0], first[1] + second[1]]];

  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const offset = (y * image.width + x) * 4;
      if (!image.data[offset + 3]) continue;
      // Match the flat cap at the join, then let the authored lip shading take over.
      const distanceFromCap = ([dx, dy]) => Math.abs(x + 0.5 - groundCenter.x - dx) / 2 +
        Math.abs(y - groundCenter.y - dy + height) - halfHeight;
      const distance = Math.min(...caps.map(distanceFromCap));
      const blend = Math.max(0, Math.min(1, (4 - distance) / 2));
      if (!blend) continue;
      for (let channel = 0; channel < grass.length; channel += 1) {
        image.data[offset + channel] = Math.round(image.data[offset + channel] * (1 - blend) + grass[channel] * blend);
      }
    }
  }
}

function extendCliffFace(image) {
  const extended = new PNG({ width: image.width, height: image.height });
  for (let x = 0; x < image.width; x += 1) {
    const pixel = y => (y * image.width + x) * 4;
    let top = 0, bottom = image.height - 1;
    while (top < bottom && !image.data[pixel(top) + 3]) top += 1;
    while (bottom > top && !image.data[pixel(bottom) + 3]) bottom -= 1;
    if (!image.data[pixel(top) + 3]) continue;
    // The lip protrudes sideways beyond the wall. Those columns move with the lip, not the rock.
    let rockPixels = 0;
    for (let y = top; y <= bottom; y += 1) {
      const i = pixel(y);
      const [red, green, blue, alpha] = image.data.subarray(i, i + 4);
      if (alpha >= 96 && !(green > red + 65 && green > blue + 12)) rockPixels += 1;
    }
    if (rockPixels < 12) {
      for (let y = top; y <= bottom; y += 1) {
        image.data.copy(extended.data, pixel(y - terraceHeight), pixel(y), pixel(y) + 4);
      }
      continue;
    }
    // Lift the grass intact and keep the original foot; extend only the rock between them.
    const rockStart = top + Math.floor((bottom - top) * 0.45);
    const rockEnd = top + Math.floor((bottom - top) * 0.78);
    for (let y = top - terraceHeight; y <= bottom; y += 1) {
      const relative = y - (rockStart - terraceHeight);
      const run = rockEnd - rockStart;
      const sourceY = relative < 0 ? y + terraceHeight : y >= rockEnd ? y
        : rockStart + Math.floor(relative * run / (run + terraceHeight));
      image.data.copy(extended.data, pixel(y), pixel(sourceY), pixel(sourceY) + 4);
    }
  }
  return extended;
}

function textureWideCliff(rim, face) {
  const top = groundCenter.y - terraceHeight + 10;
  const bottom = groundCenter.y - 8;
  for (let y = top + 1; y < bottom; y += 1) {
    const blend = Math.min(1, (y - top) / 8, (bottom - y) / 8);
    for (let x = 0; x < rim.width; x += 1) {
      const offset = (y * rim.width + x) * 4;
      if (rim.data[offset + 3] !== 255 || face.data[offset + 3] !== 255) continue;
      const [red, green, blue] = rim.data.subarray(offset, offset + 3);
      if (green > red && green > blue) continue;
      // Borrow the wide wall's facets within the original face, leaving the grass and foot intact.
      for (let channel = 0; channel < 3; channel += 1) {
        const index = offset + channel;
        rim.data[index] = Math.round(rim.data[index] * (1 - blend) + face.data[index] * blend);
      }
    }
  }
}

function treatSeams(name, image) {
  const openWater = name === 'derived_ground_riverOpen_NE';
  if (name === 'derived_ground_grass_NE' || openWater) {
    // Water sits four pixels below the bank surface in the source artwork.
    prepareFlatCap(image, openWater ? 4 : 0);
    return;
  }
  if (name.startsWith('derived_cliff_block_')) prepareCliffFace(image);
  const routeBed = name === 'derived_ground_routeBed_NE';
  for (let alpha = 3; alpha < image.data.length; alpha += 4) {
    if (!image.data[alpha]) continue;
    // Blending two antialiased edges can reveal the background between solid tiles.
    if (image.data[alpha] >= 96) image.data[alpha] = 255;
    if (routeBed) image.data.set([181, 102, 65], alpha - 3);
  }
}

function trimFrame(name, image) {
  let left = image.width, top = image.height, right = 0, bottom = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const alpha = (y * image.width + x) * 4 + 3;
      if (!image.data[alpha]) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right <= left || bottom <= top) throw new Error(`Empty source frame: ${name}`);
  const width = right - left, height = bottom - top;
  const trimmed = new PNG({ width, height });
  PNG.bitblt(image, trimmed, left, top, width, height, 0, 0);
  return { name, image: trimmed, left, top, width, height };
}

function joinTilledSoil({ name, image, left, top, width, height }) {
  const opensSE = /^crops_dirtRow(?:_(?:NE|SW)|Corner_(?:NW|SW)|End_NE)$/.test(name);
  const opensSW = /^crops_dirtRow(?:_(?:NW|SE)|Corner_(?:NW|NE)|End_SE)$/.test(name);
  if (!opensSE && !opensSW) return;
  const original = Buffer.from(image.data);
  // Continue the soil profile over its cut face so the adjoining back edge draws over solid soil.
  for (const sign of [opensSE ? 1 : 0, opensSW ? -1 : 0]) {
    if (!sign) continue;
    for (let row = 0; row < height; row++) {
      const y = row + top - groundCenter.y;
      for (let column = 0; column < width; column++) {
        const x = column + left - groundCenter.x;
        const along = sign * x / 2 + y;
        const across = sign * x / 2 - y;
        if (along < 26 || along > 34 || Math.abs(across) > 23) continue;
        const inset = Math.floor((along - 23) / 2);
        const sourceColumn = column - sign * inset * 2;
        const sourceRow = row - inset;
        if (sourceColumn < 0 || sourceColumn >= width || sourceRow < 0) continue;
        const source = (sourceRow * width + sourceColumn) * 4;
        const target = (row * width + column) * 4;
        original.copy(image.data, target, source, source + 4);
      }
    }
  }
}

function readFrame(name, sourceName) {
  let image = PNG.sync.read(readFileSync(join(source, `${sourceName}.png`)));
  if (image.width !== 512 || image.height !== 512) throw new Error(`Unexpected source registration: ${name}`);
  const doubleHeight = name.startsWith('derived_double_');
  if (doubleHeight) image = extendCliffFace(image);
  const wide = wideCliffRims.get(name);
  if (wide) textureWideCliff(image, PNG.sync.read(readFileSync(join(source, `${wide.face}.png`))));
  if (cliffRims.has(sourceName)) blendCliffRimIntoGrass(sourceName, image, terraceHeight * (doubleHeight ? 2 : 1));
  else if (name !== sourceName) treatSeams(name, image);
  if (/^ground_(path|river)/.test(sourceName)) prepareGrassBanks(image);
  const frame = trimFrame(name, image);
  joinTilledSoil(frame);
  return frame;
}

function* packPages(inventory) {
  let page = { frames: [], width: 0, height: 0 };
  let x = 0, y = 0;
  for (const [name, sourceName] of inventory) {
    const frame = readFrame(name, sourceName);
    const paddedWidth = frame.width + 2 * padding;
    const paddedHeight = frame.height + 2 * padding;
    if (x + paddedWidth > pageLimit) {
      x = 0;
      y = page.height;
    }
    if (y + paddedHeight > pageLimit) {
      yield page;
      page = { frames: [], width: 0, height: 0 };
      x = 0;
      y = 0;
    }
    page.frames.push({ ...frame, x: x + padding, y: y + padding });
    x += paddedWidth;
    page.width = Math.max(page.width, x);
    page.height = Math.max(page.height, y + paddedHeight);
  }
  if (page.frames.length) yield page;
}

function copyWithExtrusion(atlas, { image, x, y, width, height }) {
  for (let row = -padding; row < height + padding; row += 1) {
    const sourceRow = Math.min(Math.max(row, 0), height - 1);
    const from = sourceRow * width * 4;
    const to = ((y + row) * atlas.width + x) * 4;
    const rowBytes = width * 4;
    image.data.copy(atlas.data, to, from, from + rowBytes);
    for (let distance = 1; distance <= padding; distance += 1) {
      image.data.copy(atlas.data, to - distance * 4, from, from + 4);
      image.data.copy(atlas.data, to + rowBytes + (distance - 1) * 4, from + rowBytes - 4, from + rowBytes);
    }
  }
}

function writePage(page, { frames, width, height }) {
  const atlas = new PNG({ width, height });
  for (const frame of frames) copyWithExtrusion(atlas, frame);
  const rectangles = frames.map(({ name, x, y, width, height }) =>
    `  <SubTexture name="${name}" x="${x}" y="${y}" width="${width}" height="${height}"/>`);
  const imagePath = `ridge-${page}.png`;
  writeFileSync(join(output, imagePath), PNG.sync.write(atlas, { deflateStrategy: compression.Z_DEFAULT_STRATEGY }));
  writeFileSync(join(output, `ridge-${page}.xml`), `<TextureAtlas imagePath="${imagePath}">\n${rectangles.join('\n')}\n</TextureAtlas>\n`);
}

function removeStalePages(pageCount) {
  for (const file of readdirSync(output)) {
    const page = /^ridge-(\d+)\.(?:png|xml)$/.exec(file);
    if (page && Number(page[1]) >= pageCount) unlinkSync(join(output, file));
  }
}

const inventory = frameInventory();
mkdirSync(output, { recursive: true });
const anchors = [];
let pageIndex = 0;
for (const page of packPages(inventory)) {
  writePage(pageIndex, page);
  // Registration is the center of the ground diamond in the original PNG, not the sprite bounds.
  for (const { name, left, top, width, height } of page.frames) {
    anchors.push(`  ${name}: { x: ${groundCenter.x - left}, y: ${groundCenter.y - top}, width: ${width}, height: ${height}, page: ${pageIndex} },`);
  }
  pageIndex += 1;
}
writeFileSync(join(output, 'ridgeFrameAnchors.ts'), `// Generated by scripts/prepare-nature-trails-atlas.mjs.\nexport const ridgeFrameAnchors = {\n${anchors.join('\n')}\n} as const;\n`);
removeStalePages(pageIndex);
