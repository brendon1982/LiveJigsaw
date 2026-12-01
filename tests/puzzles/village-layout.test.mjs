import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bladePadding, cellSize, generateVillage } from '../../src/puzzles/medievalVillage/villageLayout.ts';
import { walkPose } from '../../src/puzzles/medievalVillage/villageWalks.ts';

const atlas = readFileSync(new URL(
  '../../src/puzzles/medievalVillage/assets/medievalRTS_spritesheet@2.xml', import.meta.url,
), 'utf8');
const structures = new Map([...atlas.matchAll(/medievalStructure_(\d+)\.png"[^>]*width="(\d+)" height="(\d+)"/g)]
  .map(([, frame, width, height]) => [Number(frame), { width: Number(width), height: Number(height) }]));
const villageSize = { width: 512, height: 288 };
const columns = villageSize.width / cellSize;
const rows = villageSize.height / cellSize;
const roadFrames = [0, 34, 33, 31, 35, 3, 17, 21, 19, 32, 4, 7, 18, 20, 6, 5];
const directions = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const environment = new Map([...atlas.matchAll(/medievalEnvironment_(\d+)\.png"[^>]*width="(\d+)" height="(\d+)"/g)]
  .map(([, frame, width, height]) => [Number(frame), { width: Number(width), height: Number(height) }]));
const layout = (seed, viewport = villageSize) => generateVillage(viewport, seed,
  (frame) => structures.get(frame), (frame) => environment.get(frame));

test('a village seed reproduces the developed terrain and walks', () => {
  const fullHD = { width: 1920, height: 1080 };
  assert.deepEqual(layout(1_011_889, fullHD), layout(1_011_889, fullHD));
});

test('farm and market workers pause at their workplaces and make continuous local rounds', () => {
  for (const viewport of [villageSize, { width: 1920, height: 1080 }]) {
    for (const seed of [0, 17, 233, 1_011_889, 0xffffffff]) {
      const { columns, origin, ground, footpaths, walks, mills: [mill] } = layout(seed, viewport);
      const cellId = ({ x, y }) => Math.floor((y - origin.y) / cellSize) * columns + Math.floor((x - origin.x) / cellSize);
      const farmer = walks.find(({ workplace }) => workplace === 'farm');
      const merchant = walks.find(({ workplace }) => workplace === 'market');
      assert.ok(farmer && merchant);
      assert.ok(walks.some(({ workplace }) => !workplace), 'General road traffic remains');
      const farmStops = farmer.steps.filter(({ moving }) => !moving).map(({ to }) => cellId(to));
      const millApproach = footpaths.find(({ to }) => cellId(to) === farmStops.at(-1));
      assert.ok(millApproach, 'Stops on a footpath');
      const blade = structures.get(mill.blades);
      const reach = mill.hub + Math.hypot(blade.width + 2 * bladePadding, blade.height + 2 * bladePadding) * mill.bladeScale / 2;
      assert.ok(Math.hypot(millApproach.to.x - mill.x, millApproach.to.y - mill.y) <= reach, 'Stops at the windmill approach');
      assert.equal(new Set(farmStops.filter((id) => [55, 56].includes(ground[id].frame))).size, 2);
      assert.ok(merchant.steps.some(({ moving, to }) => !moving && [15, 16].includes(ground[cellId(to)].frame)));
      for (const walk of [farmer, merchant]) {
        assert.ok(walk.steps.every(({ duration }) => Number.isFinite(duration) && duration > 0));
        for (const [index, step] of walk.steps.entries()) {
          assert.deepEqual(step.to, walk.steps[(index + 1) % walk.steps.length].from);
        }
        const rest = walk.steps.find(({ moving }) => !moving);
        const pose = walkPose({ ...walk, phase: 0 }, rest.start + rest.duration / 2);
        assert.deepEqual({ x: pose.x, y: pose.y, bob: pose.bob }, { ...rest.to, bob: 0 });
      }
      const farmAccess = new Set(footpaths.flatMap(({ from, to }) => [cellId(from), cellId(to)]));
      assert.ok(farmer.steps.every(({ from, to }) => [from, to].every((p) => {
        const id = cellId(p);
        return roadMask(ground[id]) > 0 || farmAccess.has(id);
      })));
    }
  }
});

function roadMask({ frame, road }) {
  return roadFrames.indexOf(road ? road.frame - 5 : frame);
}

const treeFrames = [1, 2, 3, 21];

test('individual trees form overlapping canopies with separate trunks and leave reserved ground clear', () => {
  for (const viewport of [villageSize, { width: 1920, height: 1080 }]) {
    const { columns, ground, props, mills } = layout(233, viewport);
    const scenery = props.filter(({ kind, x, y }) => kind === 'Environment'
      && ![15, 16].includes(ground[Math.floor(y / cellSize) * columns + Math.floor(x / cellSize)].frame));
    assert.ok(ground.every(({ frame }) => frame < 41 || frame > 48), 'No tiles with baked-in trees');
    const trees = scenery.filter(({ frames: [frame] }) => treeFrames.includes(frame));
    assert.ok(new Set(trees.map(({ frames: [frame] }) => frame)).size >= 2);
    assert.ok(scenery.some(({ frames: [frame] }) => [12, 19].includes(frame)));
    assert.ok(new Set(scenery.map(({ x }) => x % cellSize)).size > 10);
    const boundsOf = ({ x, y, frames, scale, kind }) => {
      const sizes = frames.map((frame) => (kind === 'Structure' ? structures : environment).get(frame));
      const halfWidth = Math.max(...sizes.map(({ width }) => width)) * scale / 2;
      return [x - halfWidth, y - sizes.reduce((sum, { height }) => sum + height, 0) * scale, x + halfWidth, y];
    };
    const obstacles = props.filter(({ kind }) => kind === 'Structure').map(boundsOf);
    for (const { x, y, hub, blades, bladeScale } of mills) {
      const { width, height } = structures.get(blades);
      const radius = Math.hypot(width + 2 * bladePadding, height + 2 * bladePadding) * bladeScale / 2;
      obstacles.push([x - radius, y - hub - radius, x + radius, y - hub + radius]);
    }
    let overlappingCanopies = 0;
    for (const [index, prop] of trees.entries()) {
      for (const other of trees.slice(0, index)) {
        assert.ok(Math.hypot(prop.x - other.x, prop.y - other.y) >= 5, 'Tree trunks stay apart');
        const [l, t, r, b] = boundsOf(other);
        const [left, top, right, bottom] = boundsOf(prop);
        if (right > l && left < r && bottom > t && top < b) overlappingCanopies++;
      }
    }
    assert.ok(overlappingCanopies > trees.length / 2, 'Trees cluster instead of standing in isolated tiles');
    for (const prop of scenery) {
      const [left, top, right, bottom] = boundsOf(prop);
      assert.ok(left >= 0 && top >= 0 && right <= columns * cellSize && bottom <= ground.length / columns * cellSize);
      for (let row = Math.floor(top / cellSize); row < Math.ceil(bottom / cellSize); row += 1) {
        for (let col = Math.floor(left / cellSize); col < Math.ceil(right / cellSize); col += 1) {
          const tile = ground[row * columns + col];
          assert.ok(roadMask(tile) < 1 && (tile.frame < 41 || tile.frame > 56));
        }
      }
      assert.ok(obstacles.every(([l, t, r, b]) => right <= l || left >= r || bottom <= t || top >= b));
    }
  }
});

test('the furnished market anchors foot traffic and leaves the farm on the outskirts', () => {
  const cellId = ({ x, y }) => Math.floor(y / cellSize) * columns + Math.floor(x / cellSize);
  const distance = (a, b) => Math.abs(a % columns - b % columns) + Math.abs(Math.floor(a / columns) - Math.floor(b / columns));
  for (const seed of [0, 17, 233, 1_011_889, 0xffffffff]) {
    const { ground, props, footpaths, mills: [mill] } = layout(seed);
    const plaza = ground.findIndex(({ frame }) => frame === 15 || frame === 16);
    assert.ok(plaza >= 0);
    assert.equal(props.filter((prop) => prop.kind === 'Environment' && cellId(prop) === plaza).length, 2);
    assert.ok(footpaths.some(({ to }) => cellId(to) === plaza));
    for (const { from, to, continuous } of footpaths) {
      if (!continuous) assert.ok(roadMask(ground[cellId(from)]) > 0);
      assert.equal(distance(cellId(from), cellId(to)), 1);
    }
    const homes = props.filter(({ kind, frames, x, y }) => kind === 'Structure'
      && (x !== mill.x || y !== mill.y) && [9, 16, 17, 18, 19, 20, 21].includes(frames[0]));
    const averageHomeDistance = homes.reduce((sum, home) => sum + distance(cellId(home), plaza), 0) / homes.length;
    assert.ok(averageHomeDistance < distance(cellId(mill), plaza), `Seed ${seed} should cluster homes inside the farm's distance`);
  }
});

function checkRoadNetwork(roads, columns, rows) {
  const pending = [roads.keys().next().value];
  const visited = new Set(pending);
  const approaches = [];
  for (const id of pending) {
    const mask = roads.get(id);
    directions.forEach(([dx, dy], direction) => {
      if (!(mask & (1 << direction))) return;
      const x = id % columns + dx;
      const y = Math.floor(id / columns) + dy;
      if (x < 0 || x >= columns || y < 0 || y >= rows) {
        approaches.push(direction);
        return;
      }
      const neighbor = y * columns + x;
      assert.ok(roads.get(neighbor) & (1 << ((direction + 2) % 4)), `Road ends at cell ${id}`);
      if (visited.has(neighbor)) return;
      visited.add(neighbor);
      pending.push(neighbor);
    });
  }
  assert.equal(visited.size, roads.size);
  assert.equal(approaches.length, 2);
  return approaches;
}

test('terrain-first villages vary while keeping their farms, roads and walks usable', () => {
  const approachSides = new Set();
  const farmLocations = new Set();
  let branched = 0;
  for (let index = 0; index < 64; index += 1) {
    const seed = Math.imul(index, 0x9e3779b9) >>> 0;
    const { ground, props, mills: [mill], walks } = layout(seed);
    const roads = new Map();
    const fields = [];
    ground.forEach((tile, id) => {
      const mask = roadMask(tile);
      if (mask > 0) roads.set(id, mask);
      if (tile.frame >= 53 && tile.frame <= 56) fields.push(id);
    });
    assert.equal(ground.length, columns * rows);
    assert.equal(fields.length, 4, `Seed ${seed} should have four field tiles`);
    assert.deepEqual(fields, [fields[0], fields[0] + 1, fields[0] + columns, fields[0] + columns + 1]);
    assert.ok(fields.every((id) => !roads.has(id)));
    assert.ok(props.some(({ kind, frames: [frame] }) => kind === 'Environment' && treeFrames.includes(frame)),
      `Seed ${seed} should keep woodland`);
    farmLocations.add(fields[0]);

    for (const direction of checkRoadNetwork(roads, columns, rows)) approachSides.add(direction);
    if ([...roads.values()].some((mask) => [7, 11, 13, 14].includes(mask))) branched += 1;

    const buildings = props.filter(({ kind }) => kind === 'Structure');
    assert.ok(buildings.length >= 6);
    assert.ok(buildings.some(({ x, y }) => x === mill.x && y === mill.y));
    const occupied = new Set([...roads.keys(), ...fields]);
    const blade = structures.get(mill.blades);
    const radius = Math.hypot(blade.width + 2 * bladePadding, blade.height + 2 * bladePadding) * mill.bladeScale / 2;
    const hubY = mill.y - mill.hub;
    assert.ok(mill.x - radius >= 0 && mill.x + radius <= villageSize.width);
    assert.ok(hubY - radius >= 0 && hubY + radius <= villageSize.height);
    for (let row = Math.floor((hubY - radius) / cellSize); row < Math.ceil((hubY + radius) / cellSize); row += 1) {
      for (let column = Math.floor((mill.x - radius) / cellSize); column < Math.ceil((mill.x + radius) / cellSize); column += 1) {
        assert.ok(!occupied.has(row * columns + column), `Seed ${seed} has roads or fields under the blades`);
      }
    }
    for (const { x, y, frames, scale } of buildings) {
      const sizes = frames.map((frame) => structures.get(frame));
      const halfWidth = Math.max(...sizes.map(({ width }) => width)) * scale / 2;
      const height = sizes.reduce((sum, size) => sum + size.height, 0) * scale;
      assert.ok(x - halfWidth >= 0 && x + halfWidth <= villageSize.width);
      assert.ok(y - height >= 0 && y <= villageSize.height);
      for (let row = Math.floor((y - height) / cellSize); row < Math.ceil(y / cellSize); row += 1) {
        for (let column = Math.floor((x - halfWidth) / cellSize); column < Math.ceil((x + halfWidth) / cellSize); column += 1) {
          const id = row * columns + column;
          assert.ok(!occupied.has(id), `Seed ${seed} has an overlapping building at cell ${id}`);
          occupied.add(id);
        }
      }
    }
    assert.ok(walks.length >= 5);
    for (const walk of walks.filter(({ workplace }) => !workplace)) {
      assert.equal(new Set(walk.stops).size, 3);
      assert.ok(walk.stops.every((id) => roads.has(id)));
      assert.ok(Number.isFinite(walk.duration) && walk.duration > 0);
    }
  }
  assert.equal(approachSides.size, 4);
  assert.ok(branched > 10 && branched < 54);
  assert.ok(farmLocations.size > 20);
});

test('larger villages share a countryside with a market, an expanded farm, hamlets and undeveloped woods', () => {
  const sizes = [{ width: 1024, height: 576 }, { width: 1920, height: 1080 }, { width: 2561, height: 1441 }];
  let woodedSeams = 0;
  for (const seed of [0, 17, 233, 1_011_889, 0xffffffff]) {
    for (const viewport of sizes) {
      const { columns, origin, ground, props, mills, walks } = layout(seed, viewport);
      const rows = Math.ceil(viewport.height / cellSize);
      assert.equal(columns, Math.ceil(viewport.width / cellSize));
      assert.deepEqual(origin, { x: 0, y: 0 });
      assert.equal(ground.filter(Boolean).length, columns * rows);
      const roads = new Map(ground.map((tile, id) => [id, roadMask(tile)]).filter(([, mask]) => mask > 0));
      checkRoadNetwork(roads, columns, rows);
      const fields = ground.flatMap(({ frame }, id) => frame === 55 || frame === 56 ? [id] : []);
      assert.equal(mills.length, 1);
      assert.deepEqual(fields, [0, 1, 2, 3, columns, columns + 1, columns + 2, columns + 3].map((offset) => fields[0] + offset));
      const plazas = ground.flatMap(({ frame }, id) => frame === 15 || frame === 16 ? [id] : []);
      assert.equal(plazas.length, 1);
      const buildings = props.filter(({ kind }) => kind === 'Structure');
      assert.ok(buildings.every(({ scale }) => scale <= 0.45));
      assert.ok(walks.length >= 5);
      for (const walk of walks.filter(({ workplace }) => !workplace)) {
        assert.ok(walk.stops.every((id) => roads.has(id)));
        for (const { from, to } of walk.steps) {
          for (const { x, y } of [from, to]) assert.ok(roads.has(Math.floor(y / cellSize) * columns + Math.floor(x / cellSize)));
        }
      }
      const columnBands = Math.floor(columns / 16);
      const rowBands = Math.floor(rows / 9);
      const edges = (length, bands) => Array.from({ length: bands }, (_, index) => Math.round((index + 1) * length / bands));
      const columnEdges = edges(columns, columnBands);
      const rowEdges = edges(rows, rowBands);
      const districtOf = (column, row) => `${columnEdges.findIndex((edge) => column < edge)},${rowEdges.findIndex((edge) => row < edge)}`;
      const districtOfCell = (id) => districtOf(id % columns, Math.floor(id / columns));
      assert.notEqual(districtOfCell(fields[0]), districtOfCell(plazas[0]));
      const developedDistricts = new Set(buildings.map(({ x, y }) => districtOf(Math.floor(x / cellSize), Math.floor(y / cellSize))));
      assert.ok(developedDistricts.size >= 3, 'Includes a separate hamlet');
      assert.ok(developedDistricts.size < columnBands * rowBands, 'Leaves districts undeveloped');
      const trees = props.filter(({ kind, frames: [frame] }) => kind === 'Environment' && treeFrames.includes(frame));
      const districtOfTree = ({ x, y }) => districtOf(Math.floor(x / cellSize), Math.floor(y / cellSize));
      if (trees.some((tree) => trees.some((other) => tree.frames[0] === other.frames[0]
        && Math.hypot(tree.x - other.x, tree.y - other.y) < cellSize && districtOfTree(tree) !== districtOfTree(other)))) woodedSeams++;
    }
  }
  assert.ok(woodedSeams >= sizes.length * 4, 'Woods regularly grow across district boundaries');
});
