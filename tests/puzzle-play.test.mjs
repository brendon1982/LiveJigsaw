import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { build, preview } from 'vite';
import { createPuzzle, puzzleSizePresets } from '../src/domain/puzzleSizes.ts';
import { seededRandom } from '../src/domain/seededRandom.ts';
import { saveVersion } from '../src/persistence/saveMigrations.ts';
import { generateNatureTrails } from '../src/puzzles/natureTrails/ridgeLayout.ts';
import { ridgeFrameAnchors } from '../src/puzzles/natureTrails/assets/ridgeFrameAnchors.ts';
import { visibleRidgeFrames } from './fixtures/nature-trails-kit.mjs';

const scenarios = [];
const scenario = (name, run, minimumTimeout = 0) => scenarios.push({ name, run, minimumTimeout });

const resumeActionY = 114;
const compactPuzzlePath = '/compact-fixture/tests/fixtures/compact-puzzle.html';
const currentSizesPuzzlePath = `${compactPuzzlePath}?currentSizes`;
const compactSize = { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 28 };
let compactPuzzleBuild;
let catalogueCaptureBuild;

async function seedNextAttempt(page, seed) {
  await page.evaluate((seed) => {
    const getRandomValues = crypto.getRandomValues;
    crypto.getRandomValues = (values) => {
      crypto.getRandomValues = getRandomValues;
      values[0] = seed;
      return values;
    };
  }, seed);
}

function readSave(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('live-jigsaw.save')));
}

async function saveFullHDPuzzle(page, title, seed) {
  await page.evaluate(({ title, seed }) => localStorage.setItem('live-jigsaw.save', JSON.stringify({
    version: 6,
    progress: { [title]: {
      setup: {
        size: { width: 1920, height: 1080, columns: 8, rows: 4, snapTolerance: 28 },
        seed, connectorStyle: 'classic', animationSpeed: 'Fast', challengeMode: 'none', pieceRotation: false,
      },
      placedPieceIds: ['piece-0-0'], trayOrientations: {},
    } },
  })), { title, seed });
  await page.reload();
}

function paceRepeatClicks(click) {
  // RexUI ignores another click on the same button within 100 ms.
  let nextClick = 0;
  return async (...args) => {
    const remaining = Math.ceil(nextClick - performance.now());
    if (remaining > 0) await delay(remaining);
    await click(...args);
    nextClick = performance.now() + 101;
  };
}

async function pixelAt(page, png, x, y) {
  return page.evaluate(async ({ png, x, y }) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    const pixel = document.createElement('canvas');
    pixel.width = pixel.height = 1;
    const context = pixel.getContext('2d');
    context.drawImage(image, x, y, 1, 1, 0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  }, { png: png.toString('base64'), x, y });
}

async function touchController(page) {
  const touch = await page.context().newCDPSession(page);
  const dispatch = (type, ...points) => touch.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
  });
  const moveFinger = async (x, y, endX, endY, end = 'touchEnd', holdBeforeRelease = 0) => {
    await dispatch('touchStart', [x, y]);
    for (let step = 1; step <= 8; step += 1) {
      await dispatch('touchMove', [x + (endX - x) * step / 8, y + (endY - y) * step / 8]);
    }
    if (holdBeforeRelease) await delay(holdBeforeRelease);
    await dispatch(end);
  };
  return { dispatch, moveFinger };
}

async function scrollPickerTo(page, wheelDelta) {
  await page.mouse.move(340, 300);
  await page.mouse.wheel(0, -100_000);
  await page.mouse.wheel(0, wheelDelta);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

function waitForPicker(page) {
  return page.waitForFunction(() => window.puzzlePickerScene?.sys.isActive()
    && window.puzzlePickerScene.children.getByName('Settings')?.input?.enabled, undefined, { timeout: 4000 });
}

async function openPickerCardByTitle(page, title) {
  await waitForPicker(page);
  const point = await page.evaluate(async (title) => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const cards = panel.getElement('panel.cards');
    for (let offset = 0; ; offset -= Math.max(1, panel.height / 2)) {
      panel.setChildOY(offset, true);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const card = cards.getChildren().find(card => card.getChildren().some(({ text }) => text === title));
      const label = card?.getChildren().find(({ text }) => text === title);
      if (label) {
        const { centerX: x, centerY: y } = label.getBounds();
        if (y >= panel.y + 16 && y <= panel.y + panel.height - 16) return { x, y };
      }
      if (panel.childOY === panel.bottomChildOY) return;
    }
  }, title);
  assert.ok(point, `Could not find the picker card for ${title}`);
  await page.mouse.click(point.x, point.y);
}

function pickerResultTitles(page) {
  return page.evaluate(() => window.puzzlePickerScene.children.list
    .find(({ type }) => type === 'rexScrollablePanel').getElement('panel.cards').getChildren()
    .toSorted((a, b) => a.y - b.y || a.x - b.x)
    .map((card) => card.getChildren().find(({ type }) => type === 'Text').text));
}

function allPickerResultTitles(page) {
  return page.evaluate(async () => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const grid = panel.getElement('panel.cards');
    const titles = new Set();
    const originalOffset = panel.childOY;
    const renderAt = async (offset) => {
      panel.setChildOY(offset, true);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    };
    for (let offset = 0; ; offset -= Math.max(1, panel.height / 2)) {
      await renderAt(offset);
      for (const card of grid.getChildren()) {
        titles.add(card.getChildren().find(({ type }) => type === 'Text').text);
      }
      if (panel.childOY === panel.bottomChildOY) break;
    }
    await renderAt(originalOffset);
    return [...titles];
  });
}

scenario('picker mounts only nearby cards and releases them when scrolling to the end', async (t) => {
  const { page, errors } = await openPuzzle(t, { viewport: { width: 375, height: 640 } });
  const before = await page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const cards = panel.getElement('panel.cards').getChildren();
    window.firstMountedPickerCard = cards[0];
    return { count: cards.length, scrollRange: panel.bottomChildOY };
  });
  assert.ok(before.count > 0 && before.count < 10, `Expected a viewport-sized window, got ${before.count} cards`);
  assert.ok(before.scrollRange < -10_000, 'Unmounted rows should still contribute to the full scroll range');

  await page.mouse.move(180, 320);
  await page.mouse.wheel(0, 100_000);
  await page.waitForFunction(() => !window.firstMountedPickerCard.scene);
  const after = await page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    return { count: panel.getElement('panel.cards').getChildren().length, atEnd: panel.childOY === panel.bottomChildOY };
  });
  assert.ok(after.count > 0 && after.count < 10);
  assert.equal(after.atEnd, true);

  await page.mouse.wheel(0, -100_000);
  await page.waitForFunction(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [card] = panel.getElement('panel.cards').getChildren();
    return panel.childOY === 0 && card?.getChildren().some(({ text }) => text === 'Windmill');
  });
  assert.deepEqual(errors, []);
});

scenario('the picker paints placeholders first and budgets drawn previews across frames', async (t) => {
  const { page, errors } = await openPuzzle(t, { viewport: { width: 1320, height: 1024 } },
    `${currentSizesPuzzlePath}&previewFrames`);
  await page.waitForFunction(() => window.pickerPreviewFrames?.length === 3);
  assert.deepEqual(await page.evaluate(() => window.pickerPreviewFrames), [0, 1, 2]);
  assert.deepEqual(errors, []);
});

scenario('browsing the catalog bounds thumbnail memory and evicted previews reload after reopening the picker', async (t) => {
  await buildCompactFixture();
  const { page, errors, origin } = await openGamePage(t, { viewport: { width: 1320, height: 900 } });
  const allPuzzles = { sceneKey: 'Landing', name: 'browse-All' };
  const cachedPreviews = (scene = 'puzzlePickerScene') => page.evaluate((scene) => {
    const { textures } = window[scene];
    const candidates = new Set(window.puzzlePreviewKeys);
    return textures.getTextureKeys().filter((key) => candidates.has(key) || key.startsWith('landing-artwork-'))
      .map((key) => {
        const { width, height } = textures.get(key).source[0];
        return [key, width * height * 4];
      });
  }, scene).then((entries) => new Map(entries));
  const thumbnailBudget = 16 * 1024 * 1024;
  const assertWithinBudget = (cache) => {
    const bytes = [...cache.values()].reduce((sum, size) => sum + size, 0);
    assert.ok(bytes <= thumbnailBudget, `Expected at most ${thumbnailBudget} cached thumbnail bytes, got ${bytes}`);
  };
  const waitForVisiblePreviews = () => page.waitForFunction(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const visible = panel.getElement('panel.cards').getChildren()
      .filter((card) => card.y >= panel.y && card.y < panel.y + panel.height);
    return visible.length && visible.every((card) => card.getChildren().some(({ type }) => type === 'RenderTexture'));
  }, undefined, { timeout: 5000 });

  await page.goto(`${origin}${currentSizesPuzzlePath}&landing&previewCache`);
  await clickControl(page, allPuzzles);
  await waitForPicker(page);
  await waitForVisiblePreviews();
  const visited = new Map(await cachedPreviews());
  const firstPuzzlePreview = [...visited.keys()].find((key) => !key.startsWith('landing-artwork-'));
  assert.ok(firstPuzzlePreview);

  for (let atEnd = false; !atEnd;) {
    atEnd = await page.evaluate(() => {
      const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
      panel.setChildOY(panel.childOY - panel.height * 0.8, true);
      return panel.childOY === panel.bottomChildOY;
    });
    await waitForVisiblePreviews();
    const cache = await cachedPreviews();
    assertWithinBudget(cache);
    for (const [key, size] of cache) visited.set(key, size);
  }

  assert.ok([...visited.values()].reduce((sum, size) => sum + size, 0) > thumbnailBudget);
  assert.ok(!(await cachedPreviews()).has(firstPuzzlePreview));
  await pressHeader(page, 'Home');
  await uiControl(page, allPuzzles);
  assertWithinBudget(await cachedPreviews('puzzleLandingScene'));
  await clickControl(page, allPuzzles);
  await waitForPicker(page);
  await waitForVisiblePreviews();
  await page.waitForFunction((key) => window.puzzlePickerScene.textures.exists(key), firstPuzzlePreview, { timeout: 5000 });
  assertWithinBudget(await cachedPreviews());
  assert.deepEqual(errors, []);
}, 60_000);

function uiControl(page, { sceneKey, name, text, action, filterCount, primary }, timeout = 4000) {
  return page.waitForFunction(({ sceneKey, name, text, action, filterCount, primary }) => {
    const game = (window.puzzlePickerScene ?? window.puzzleLandingScene)?.sys.game ?? window.fixtureGame;
    if (!game) return;
    const play = game.scene.getScene('PlayPuzzle');
    const scene = sceneKey ? game.scene.getScene(sceneKey) : play.sys.isActive() ? play : window.puzzlePickerScene;
    if (!scene?.sys.isActive()) return;
    const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
    const body = dialog?.getElement('content');
    const panel = sceneKey === 'Landing' && scene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const sceneControls = panel ? [...scene.children.list, ...panel.getAllChildren()] : scene.children.list;
    const candidates = action ? dialog?.getElement('actions') : dialog?.getAllChildren() ?? sceneControls;
    const clip = !action && body?.type === 'rexScrollablePanel' ? body.getBounds() : undefined;
    const control = candidates?.find((object) => (object.visible || clip) && object.input?.enabled
      && (name === undefined || object.name === name)
      && (text === undefined || object.text === text)
      && (filterCount === undefined || object.getData('filterCount') === filterCount)
      && (primary === undefined || object.getData('primary') === primary));
    if (!control) return;
    const bounds = control.getBounds();
    const camera = scene.cameras.main;
    const { left, top, width, height } = game.canvas.getBoundingClientRect();
    const scaleX = width / game.scale.gameSize.width;
    const scaleY = height / game.scale.gameSize.height;
    return {
      x: left + bounds.centerX * camera.zoom * scaleX,
      y: top + bounds.centerY * camera.zoom * scaleY,
      width: bounds.width * camera.zoom * scaleX,
      height: bounds.height * camera.zoom * scaleY,
      clip: clip && {
        x: left + clip.centerX * camera.zoom * scaleX,
        top: top + clip.top * camera.zoom * scaleY,
        bottom: top + clip.bottom * camera.zoom * scaleY,
      },
    };
  }, { sceneKey, name, text, action, filterCount, primary }, { timeout }).then((handle) => handle.jsonValue());
}

async function clickControl(page, selector, touch = false) {
  let point = await uiControl(page, selector);
  if (point.clip && (point.y < point.clip.top || point.y > point.clip.bottom)) {
    const { x, top, bottom } = point.clip;
    const center = (top + bottom) / 2;
    await page.mouse.move(x, center);
    await page.mouse.wheel(0, (point.y - center) * 2);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    point = await uiControl(page, selector);
    assert.ok(point.y >= point.clip.top && point.y <= point.clip.bottom, 'The dialog control should be in view');
  }
  const { x, y } = point;
  // Phaser uses the camera's render list for hit testing.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function assertCreditOpensNewTab(page, sceneKey, url, { text = url, touch = false } = {}) {
  const gameUrl = page.url();
  const context = page.context();
  const serveCredit = (route) => route.fulfill({ body: 'External credit' });
  await context.route(url, serveCredit);
  try {
    const [tab] = await Promise.all([
      page.waitForEvent('popup', { timeout: 5000 }),
      clickControl(page, { sceneKey, text }, touch),
    ]);
    await tab.waitForURL(url);
    assert.equal(await tab.evaluate(() => window.opener), null);
    await tab.close();
    assert.equal(page.url(), gameUrl);
  } finally {
    await context.unroute(url, serveCredit);
  }
}

const pressHeader = (page, name, touch = false) => clickControl(page, { name }, touch);
const pressSetting = (page, text, touch = false) => clickControl(page, { sceneKey: 'Settings', text, action: text === 'Done' }, touch);
async function openSettingsDialog(page, dialog, touch = false) {
  await pressHeader(page, 'Settings', touch);
  await pressSetting(page, dialog, touch);
}
const openGameSettings = (page, touch) => openSettingsDialog(page, 'Game settings', touch);
const openGraphicsSettings = (page, touch) => openSettingsDialog(page, 'Graphics settings', touch);
const openSoundSettings = (page, touch) => openSettingsDialog(page, 'Sound settings', touch);
const pressAction = (page, text, touch = false) => clickControl(page, { text, action: true }, touch);

function waitForDialogClosed(page, sceneKey) {
  return page.waitForFunction((key) => {
    const scene = (window.puzzlePickerScene ?? window.puzzleLandingScene).sys.game.scene.getScene(key);
    return !scene.sys.isActive() || !scene.children.list.some(({ type }) => type === 'rexDialog');
  }, sceneKey, { timeout: 4000 });
}

function waitForLandingArtwork(page, ...cardNames) {
  return page.waitForFunction((names) => {
    const panel = window.puzzleLandingScene?.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const cards = panel?.getAllChildren();
    return names.every((name) => cards?.find((card) => card.name === name)?.getElement('artwork')?.visible);
  }, cardNames, { timeout: 4000 });
}

async function waitForFilterCount(page, filterCount) {
  await uiControl(page, { sceneKey: 'SelectPuzzle', name: 'Filters', filterCount });
  assert.ok(await page.evaluate((count) => {
    const { children } = window.puzzlePickerScene;
    const button = children.getByName('Filters').getBounds();
    return children.list.some((object) => object.type === 'Text' && object.visible && object.text === String(count)
      && button.contains(object.getBounds().centerX, object.getBounds().centerY));
  }, filterCount),
    `The Filters badge should render ${filterCount}`);
}

async function openGamePage(t, options, browserArgs = [], dev = false) {
  const origin = dev ? await openDevServer(t) : await openPreview(t);
  const browser = await chromium.launch({
    channel: process.env.JIGSAWS_4_MY_WIFE_BROWSER ?? 'chrome',
    args: ['--enable-gpu', '--enable-unsafe-swiftshader', ...browserArgs],
  });
  t.after(() => browser.close());

  const page = await browser.newPage(options);
  await page.addInitScript(() => {
    // Fix the game seed and the first attempt seed for known placement coordinates.
    const getRandomValues = crypto.getRandomValues.bind(crypto);
    const seeds = [1_011_889, 233];
    crypto.getRandomValues = (values) => {
      values[0] = seeds.shift();
      if (seeds.length === 0) crypto.getRandomValues = getRandomValues;
      return values;
    };
    window.paintedText = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.paintedText.push(text);
      return fillText.call(this, text, ...args);
    };
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const canvas = page.locator('#game canvas');
  const waitForText = async (text) => {
    try {
      await page.waitForFunction((value) => window.paintedText.includes(value), text, { timeout: 4000 });
    } catch (error) {
      assert.deepEqual(errors, []);
      throw error;
    }
  };
  return { page, canvas, waitForText, errors, origin };
}

async function openPreview(t) {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  return `http://127.0.0.1:${server.httpServer.address().port}`;
}

function assertNoRidgeBackground(image, outline, name) {
  const { data, width, height } = image;
  const background = data.subarray(data.length - 4, data.length - 1);
  let holeCount = 0;
  let firstHole;
  for (let y = 0; y < height; y += 1) {
    const scanY = y + 0.5;
    const crossings = outline.flatMap(([x, startY], index) => {
      const [endX, endY] = outline[(index + 1) % outline.length];
      if ((startY > scanY) === (endY > scanY)) return [];
      return [x + (endX - x) * (scanY - startY) / (endY - startY)];
    }).sort((a, b) => a - b);
    for (let i = 0; i < crossings.length; i += 2) {
      for (let x = Math.ceil(crossings[i] - 0.5); x + 0.5 < crossings[i + 1]; x += 1) {
        const offset = (y * width + x) * 4;
        if (background.every((channel, i) => Math.abs(data[offset + i] - channel) <= 6)) {
          holeCount += 1;
          firstHole ??= [x, y];
        }
      }
    }
  }
  assert.equal(holeCount, 0, `${name}: ${holeCount} background pixels inside the board, first at (${firstHole})`);
}

async function readRidgeRender(page, errors) {
  try {
    await page.waitForFunction(() => window.ridgeFixture, undefined, { timeout: 5000 });
  } catch (error) {
    assert.deepEqual(errors, []);
    throw error;
  }
  const render = await page.evaluate(() => {
    const { frames, expected, expectedFrames, textures, bounds, atlasPageCount } = window.ridgeFixture;
    return { frames, expected, expectedFrames, textures, bounds, atlasPageCount };
  });
  assert.deepEqual(render.frames, render.expectedFrames, 'Draw every visible frame in layout order from its manifest page');
  const requiredTextures = [...new Set(render.expectedFrames.map(({ texture }) => texture))];
  assert.deepEqual(render.textures.sort(), requiredTextures.sort(), 'Load only the atlas pages needed by visible artwork');
  return render;
}

scenario('Nature Trails kit renders dry and wet joins without clipping', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  const grass = (r, g, b) => r < 65 && g > 195 && b > 160 && b < g;
  const water = (r, g, b) => r > 145 && g > 225 && g > r + 40 && b >= g;
  const dirt = (r, g, b) => r > 190 && g > 100 && r > g && g > b;
  const deck = (r, g, b) => r > 100 && g > r + 20 && b > g && b < 220;
  const foliage = (r, g, b) => r < 45 && g > 100 && g < 215 && b < g;
  const fixtures = [
    {
      name: 'dry', query: '', width: 760, height: 560,
      // Inset from the exterior silhouette so the scan tests joins, not antialiased outer edges.
      outline: [[17, 329], [207, 238], [207, 157], [325, 105], [515, 200], [570, 304], [698, 361], [389, 515]],
      features: ['tent_detailedOpen_NW', 'campfire_stones_NE', 'cliff_blockSlope_rock_SE', 'derived_ground_pathEndClosed_SE',
        'derived_ground_pathEndClosed_NE', 'crop_carrot_NE', 'crop_turnip_SW'],
      probes: [
        ['shared grass seam', 102, 345, grass], ['slope', 520, 220, grass], ['raised trail seam', 357, 207, dirt],
        ['trail ramp surface', 456, 288, grass], ['low trail approach', 480, 373, dirt], ['gap at ramp foot', 486, 345, grass],
        ['carrot foliage', 69, 322, foliage], ['turnip foliage', 454, 447, foliage],
        ['grass beyond carrot foliage', 70, 334, grass], ['grass beyond turnip foliage', 454, 462, grass],
        ['unobstructed tent', 321, 460, (r, g, b) => r > 180 && g < 100 && b < 100],
      ],
    },
    {
      name: 'wet', query: '?wet&compact', width: 500, height: 320,
      outline: [[11, 125], [187, 37], [257, 72], [257, 118], [472, 226], [299, 314], [11, 171]],
      features: ['bridge_wood_SE', 'cliff_waterfallTop_rock_SE', 'derived_ground_riverSideOpen_NW', 'derived_ground_riverOpen_NE'],
      probes: [
        ['cascade face', 170, 139, water], ['downstream join', 194, 178, water],
        ['SW trail approaching the bridge', 232, 219, dirt], ['deck open to the SW trail', 241, 210, deck],
        ['river flowing into the basin', 281, 223, water], ['connected basin surface', 335, 248, water],
      ],
    },
  ];
  for (const { name, query, width, height, outline, features, probes } of fixtures) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html${query}`);
    const { frames, expected, bounds } = await readRidgeRender(page, errors);
    assert.equal(frames.length, expected);
    for (const feature of features) assert.ok(frames.some(({ frame }) => frame === feature), `${name}: missing ${feature}`);
    for (const { x, y, right, bottom, scale } of bounds) {
      assert.ok(x >= -0.01 && y >= -0.01 && right <= width + 0.01 && bottom <= height + 0.01);
      assert.ok(name === 'wet' ? scale < 1 : scale === 1);
    }
    const path = process.env.NATURE_TRAILS_FIXTURE_CAPTURES ? `tmp/nature-trails-${name}.png` : undefined;
    const image = PNG.sync.read(await canvas.screenshot({ path }));
    assert.equal(image.width, width);
    assert.equal(image.height, height);
    assertNoRidgeBackground(image, outline, name);
    for (const [label, x, y, matches] of probes) {
      const offset = (y * width + x) * 4;
      const rgb = image.data.subarray(offset, offset + 3);
      assert.ok(matches(...rgb), `${name}: ${label} at (${x}, ${y}) was ${rgb.join(',')}`);
    }
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails keeps a pine trunk visible across a flat grass seam', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?treeSeam`);
  const { frames, bounds } = await readRidgeRender(page, errors);
  const pine = bounds[frames.findIndex(({ frame }) => frame === 'tree_pineDefaultA_NE')];
  const image = PNG.sync.read(await canvas.screenshot());
  const x = pine.x + 25;
  const y = pine.y + 125;
  const offset = (y * image.width + x) * 4;
  assert.deepEqual([...image.data.subarray(offset, offset + 3)], [219, 127, 101], 'trunk pixel over neighboring grass');
  assert.deepEqual(errors, []);
});

scenario('Nature Trails keeps a tree visible in front of a cliff corner', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?treeCorner`);
  const { frames, bounds } = await readRidgeRender(page, errors);
  assert.ok(frames.some(({ frame }) => frame === 'cliff_cornerTop_stone_SE'));
  const tree = bounds[frames.findIndex(({ frame }) => frame === 'tree_fat_darkh_NE')];
  const image = PNG.sync.read(await canvas.screenshot());
  const offset = ((tree.y + 34) * image.width + tree.x + 50) * 4;
  assert.deepEqual([...image.data.subarray(offset, offset + 3)], [45, 173, 178], 'tree foliage over the cliff corner');
  assert.deepEqual(errors, []);
});

scenario('Nature Trails keeps tree foliage visible in front of tall cliff faces', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  for (const [side, dx] of [['SE', 9], ['SW', 59]]) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?treeCliff${side === 'SW' ? '&mirror' : ''}`);
    const { frames, bounds } = await readRidgeRender(page, errors);
    assert.ok(frames.some(({ frame }) => frame === `derived_double_cliff_top_stone_${side}`));
    const tree = bounds[frames.findIndex(({ frame }) => frame === 'tree_fat_darkh_NE')];
    const image = PNG.sync.read(await canvas.screenshot());
    const offset = ((tree.y + 43) * image.width + tree.x + dx) * 4;
    const [r, g, b] = image.data.subarray(offset, offset + 3);
    assert.ok(r < 65 && g > 100 && b > 100, `${side}: foliage over cliff face, got ${[r, g, b]}`);
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails joins single- and double-height cliff feet', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  const joins = [
    { side: 'SE', x: 198, towardShortRidge: 1, tall: [156, 192, 197], short: [91, 112, 115] },
    { side: 'SW', x: 326, towardShortRidge: -1, tall: [91, 112, 115], short: [156, 192, 197] },
  ];
  for (const { side, x, towardShortRidge, tall, short } of joins) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?heightJoin${side === 'SW' ? '&mirror' : ''}`);
    const { frames, bounds } = await readRidgeRender(page, errors);
    const path = process.env.NATURE_TRAILS_FIXTURE_CAPTURES ? `tmp/ridge-height-join-${side}.png` : undefined;
    const image = PNG.sync.read(await canvas.screenshot({ path }));
    function pixel(x, y) {
      const offset = (y * image.width + x) * 4;
      return [...image.data.subarray(offset, offset + 3)];
    }
    const cliffFrame = `derived_double_cliff_top_stone_${side}`;
    const cliff = bounds[frames.findIndex(({ frame }) => frame === cliffFrame)];
    assert.ok(cliff, `${side}: continuous tall face`);
    const anchor = ridgeFrameAnchors[cliffFrame];
    const cliffX = cliff.x + anchor.x * cliff.scale;
    const cliffY = cliff.y + anchor.y * cliff.scale;
    for (const run of [16, 24, 32, 40, 48]) {
      const rimX = cliffX - run * towardShortRidge * cliff.scale;
      const rimY = cliffY + (-192 + run / 2) * cliff.scale;
      assert.deepEqual(pixel(Math.floor(rimX), Math.floor(rimY)), [47, 231, 197], `${side}: flat grass at the rim (${run})`);
    }
    assert.deepEqual(pixel(x - 3 * towardShortRidge, 261), tall, `${side}: tall face reaches the join`);
    assert.deepEqual(pixel(x + 3 * towardShortRidge, 261), short, `${side}: short face reaches the join`);
    assert.deepEqual(pixel(x, 270), [47, 231, 197], `${side}: grass below the joined feet`);
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails renders recessed ramps in both downhill directions', async (t) => {
  const { page, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  for (const [seed, direction] of [[0, 'SW'], [4, 'SE']]) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?seed=${seed}`);
    const { frames } = await readRidgeRender(page, errors);
    assert.ok(frames.some(({ frame }) => new RegExp(`^cliff_blockSlopeWalls_(rock|stone)_${direction}$`).test(frame)));
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails renders clean cliff rims and continuous tilled beds inside a gated plot', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 1920, height: 1080 } }, [], true);
  await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?seed=301&full`);
  const { frames, bounds } = await readRidgeRender(page, errors);
  const names = frames.map(({ frame }) => frame);
  assert.ok(names.includes('cliff_top_rock_SW'));
  assert.ok(names.includes('cliff_cornerInnerTop_stone_SE'));
  assert.ok(names.includes('fence_gate_SW'));
  assert.ok(names.every(name => !/^derived_cliff_(?:top|cornerInnerTop)Large_/.test(name)));
  assert.equal(names.filter(name => name.startsWith('crops_dirtRowCorner')).length, 4);
  const cropBases = frames.flatMap(({ frame }, index) => {
    if (!frame.startsWith('crops_bambooStageA')) return [];
    const { x, y, scale } = bounds[index];
    const anchor = ridgeFrameAnchors[frame];
    return [[Math.round(x + anchor.x * scale), Math.round(y + anchor.y * scale)]];
  });
  assert.deepEqual(cropBases.sort((a, b) => a[1] - b[1]), [[1280, 275], [1321, 296], [1239, 297], [1280, 317]]);
  const path = process.env.NATURE_TRAILS_FIXTURE_CAPTURES ? 'tmp/nature-trails-ridge-variety.png' : undefined;
  const image = PNG.sync.read(await canvas.screenshot({ path }));
  for (const [x, y] of [[1248, 284], [1312, 284], [1248, 316], [1312, 316]]) {
    const offset = (y * image.width + x) * 4;
    const [red, green, blue] = image.data.subarray(offset, offset + 3);
    assert.ok(red > green + 10 && green > blue, `Tilled soil at the shared edge ${x},${y}`);
  }
  for (const [x, y] of cropBases) {
    let stalkPixels = 0;
    for (let row = y - 4; row <= y; row++) {
      for (let column = x - 9; column <= x + 9; column++) {
        const offset = (row * image.width + column) * 4;
        const [red, green] = image.data.subarray(offset, offset + 2);
        if (green > red + 30 && green < 190) stalkPixels++;
      }
    }
    assert.ok(stalkPixels >= 8, `Visible crop stalks at the soil surface ${x},${y}`);
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails renders capped stone stair runs and keeps recessed ramps clear of open treads', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  for (const withRamp of [false, true]) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?stair${withRamp ? '&ramp' : ''}`);
    const { frames } = await readRidgeRender(page, errors);
    const names = frames.map(({ frame }) => frame);
    const stairs = names.filter(name => name.startsWith('cliff_steps'));
    assert.deepEqual(stairs.sort(), withRamp ? [] : [
      'cliff_stepsCornerInner_stone_SE',
      ...Array(2).fill('cliff_stepsCorner_stone_SE'),
      ...Array(2).fill('cliff_steps_stone_SE'),
      ...Array(2).fill('cliff_steps_stone_SW'),
    ].sort());
    assert.equal(names.includes('cliff_blockSlopeWalls_stone_SE'), withRamp);
    const path = process.env.NATURE_TRAILS_FIXTURE_CAPTURES
      ? `tmp/nature-trails-stairs${withRamp ? '-ramp' : ''}.png` : undefined;
    await canvas.screenshot({ path });
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails renders a continuous stepped ridge across the viewport', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 1170, height: 624 } }, [], true);
  await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?seed=5&panorama`);
  const { frames, bounds } = await readRidgeRender(page, errors);
  const stairs = frames.flatMap(({ frame }, index) => frame.startsWith('cliff_steps') ? [bounds[index]] : []);
  assert.ok(stairs.length >= 18);
  assert.ok(stairs.some(({ x }) => x < 0));
  assert.ok(stairs.some(({ right }) => right > 1170));
  const screenshot = await canvas.screenshot({
    path: process.env.NATURE_TRAILS_FIXTURE_CAPTURES ? 'tmp/nature-trails-stepped-ridge.png' : undefined,
  });
  await page.evaluate(() => window.ridgeFixture.setBackground(0xff00ff));
  const image = PNG.sync.read(screenshot);
  const contrast = PNG.sync.read(await canvas.screenshot());
  assert.ok(image.data.every((channel, index) => Math.abs(channel - contrast.data[index]) <= 192));
  assert.deepEqual(errors, []);
});

scenario('Nature Trails uses a single grassy inside corner beside a raised ramp', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  for (const mirror of [false, true]) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?rampCorner${mirror ? '&mirror' : ''}`);
    const { frames, bounds } = await readRidgeRender(page, errors);
    const frame = 'cliff_cornerInnerTop_rock_SE';
    const corners = frames.flatMap((sprite, index) => sprite.frame === frame ? [bounds[index]] : []);
    assert.equal(corners.length, 1);
    const [corner] = corners;
    const anchor = ridgeFrameAnchors[frame];
    const image = PNG.sync.read(await canvas.screenshot());
    const x = Math.floor(corner.x + anchor.x * corner.scale);
    const y = Math.floor(corner.y + (anchor.y - 26) * corner.scale);
    const offset = (y * image.width + x) * 4;
    assert.deepEqual([...image.data.subarray(offset, offset + 3)], [105, 61, 40], 'The inside corner foot is visible above the pool');
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails keeps trail and river bank joins clean on both upper terraces', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 1200, height: 650 } }, [], true);
  const cases = [
    { elevation: 1, frame: 'ground_pathTile_NE', viewport: 'compact' },
    { elevation: 2, frame: 'ground_pathTile_NE', viewport: 'compact' },
    { elevation: 1, frame: 'derived_ground_riverTile_NE', viewport: 'river=pool' },
    { elevation: 2, frame: 'derived_ground_riverTile_NE', viewport: 'river=pool' },
    { elevation: 1, frame: 'derived_ground_riverStraight_NE', viewport: 'river=stream', crossesTile: true },
    { elevation: 2, frame: 'derived_ground_riverStraight_NE', viewport: 'river=stream', crossesTile: true },
  ];
  for (const { elevation, frame, viewport, crossesTile } of cases) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?terrace=${elevation}&${viewport}`);
    const { frames, bounds } = await readRidgeRender(page, errors);
    const clearing = bounds[frames.findIndex(sprite => sprite.frame === frame)];
    const anchor = ridgeFrameAnchors[frame];
    const centerX = clearing.x + anchor.x * clearing.scale;
    const centerY = clearing.y + anchor.y * clearing.scale;
    const image = PNG.sync.read(await canvas.screenshot());
    const pixel = (x, y) => {
      const offset = (y * image.width + x) * 4;
      return [...image.data.subarray(offset, offset + 3)];
    };
    const seams = [];
    for (const x of [-48, -32, -16, 16, 32, 48]) {
      const y = 32 - Math.abs(x) / 2;
      if (crossesTile) seams.push([x, Math.sign(x) * y]);
      else seams.push([x, -y], [x, y]);
    }
    seams.push([0, -32], [0, 32], [-64, 0], [64, 0],
      [-128, -32], [-128, 32], [128, -32], [128, 32], [-192, 0], [192, 0]);
    const mismatches = [];
    for (const [x, y] of seams) {
      const sx = Math.floor(centerX + x * clearing.scale);
      const sy = Math.floor(centerY + y * clearing.scale);
      for (let row = sy - 1; row <= sy + 1; row++) {
        for (let column = sx - 1; column <= sx + 1; column++) {
          const color = pixel(column, row);
          if (color.some((channel, index) => Math.abs(channel - [47, 231, 197][index]) > 1)) {
            mismatches.push({ x, y, column, row, color });
          }
        }
      }
    }
    assert.deepEqual(mismatches, [], `${frame}: cliff colors or dark edges on terrace ${elevation}`);
    if (viewport.startsWith('river=')) {
      const [red, green, blue] = pixel(Math.round(centerX), Math.round(centerY));
      assert.ok(green > red && blue >= green, 'Water remains visible inside the bank');
    }
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails keeps cliff colors out of raised dirt seams', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 1920, height: 1080 } }, [], true);
  for (const [seed, x, y] of [[10, 1662, 301], [54, 1150, 189]]) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?seed=${seed}&full`);
    await readRidgeRender(page, errors);
    const image = PNG.sync.read(await canvas.screenshot());
    const offset = (y * image.width + x) * 4;
    const [r, g, b] = image.data.subarray(offset, offset + 3);
    assert.ok(r > 155 && r - g > 60 && g - b > 25, `Seed ${seed}: expected dirt, got ${[r, g, b]}`);
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails draws continuous dirt across clearing edges', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 1920, height: 1080 } }, [], true);
  for (const [seed, centerX, seamY] of [[10, 1664, 301], [8, 832, 893]]) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?seed=${seed}&full`);
    await readRidgeRender(page, errors);
    const image = PNG.sync.read(await canvas.screenshot());
    for (const side of [-1, 1]) {
      for (const run of [14, 20, 26]) {
        const x = centerX + side * run, y = seamY - run / 2;
        const offset = (y * image.width + x) * 4;
        const [r, g, b] = image.data.subarray(offset, offset + 3);
        assert.ok(r > 210 && r - g > 80 && g - b > 30, `Seed ${seed}: dark seam at (${x}, ${y}): ${[r, g, b]}`);
      }
    }
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails renders trail ramps, stair outcrops, ponds and multi-feature creeks', async (t) => {
  const { page, canvas, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  const scenes = [
    { seed: 13, width: 768, height: 432, frames: ['cliff_blockSlope_rock_SE', 'derived_double_cliff_top_stone_SE',
      'derived_ground_pathEndClosed_SW'], wet: false },
    { seed: 2, width: 768, height: 432, frames: ['derived_ground_riverOpen_NE', 'derived_ground_riverSideOpen_NE'], wet: true },
    { seed: 4, width: 768, height: 432, frames: ['cliff_waterfallTop_stone_SE', 'bridge_center_woodRound_SW',
      'bridge_side_woodRound_SE', 'bridge_side_woodRound_NW', 'cliff_blockSlope_stone_SE'], wet: true },
    { seed: 15, width: 768, height: 432, frames: ['derived_double_cliff_cornerInnerTop_rock_SE',
      'derived_double_cliff_cornerTop_rock_SE', 'cliff_blockSlope_stone_SE'], wet: true },
    { seed: 3, width: 500, height: 320, frames: ['cliff_blockSlope_rock_SW'], wet: true },
    { seed: 91, width: 768, height: 432, frames: ['cliff_steps_rock_SW', 'cliff_steps_rock_SE', 'cliff_stepsCorner_rock_SE'], wet: true },
  ];
  for (const { seed, width, height, frames, wet } of scenes) {
    await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?seed=${seed}${width === 500 ? '&compact' : ''}`);
    const render = await readRidgeRender(page, errors);
    const artwork = render.frames.map(({ frame }) => frame);
    for (const frame of frames) assert.ok(artwork.includes(frame), `Seed ${seed}: missing ${frame}`);
    assert.ok(!artwork.some(frame => frame.startsWith('cliff_waterfall_')), `Seed ${seed}: middle waterfall at a lip`);
    assert.ok(artwork.some(frame => /^(?:derived_double_)?cliff_(?:top|cornerTop|cornerInnerTop)_(rock|stone)_(SE|SW)$/.test(frame)),
      `Seed ${seed}: missing terrace rim`);
    assert.ok(!artwork.some(frame => /^cliff_(?:top|steps|waterfallTop)_(rock|stone)_(NE|NW)$/.test(frame)),
      `Seed ${seed}: north-facing drop`);
    assert.equal(artwork.some(frame => /^(derived_)?ground_river/.test(frame)), wet);
    const path = process.env.NATURE_TRAILS_FIXTURE_CAPTURES ? `tmp/nature-trails-seed-${seed}.png` : undefined;
    const image = PNG.sync.read(await canvas.screenshot({ path }));
    assert.equal(image.width, width);
    assert.equal(image.height, height);
    // Detect exposed background without mistaking stair shadows for holes or counting blended edges.
    await page.evaluate(() => window.ridgeFixture.setBackground(0xff00ff));
    const contrast = PNG.sync.read(await canvas.screenshot());
    const firstSeam = image.data.findIndex((channel, index) => Math.abs(channel - contrast.data[index]) > 192);
    const pixel = Math.floor(firstSeam / 4);
    assert.equal(firstSeam, -1, `Seed ${seed}: background visible at (${pixel % width}, ${Math.floor(pixel / width)})`);
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails releases its atlas pages and renders again on scene restart', async (t) => {
  const { page, origin, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } }, [], true);
  const atlasRequests = [];
  page.on('request', request => {
    const file = new URL(request.url()).pathname.split('/').at(-1);
    if (['xhr', 'image'].includes(request.resourceType()) && /^ridge-\d+\.(png|xml)$/.test(file)) atlasRequests.push(file);
  });
  await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?pageProbe`);
  const probe = await readRidgeRender(page, errors);
  assert.equal(probe.frames.length, 1);
  assert.equal(probe.textures.length, 1);
  assert.ok(probe.textures.length < probe.atlasPageCount);
  const pageNumber = probe.textures[0].split('-').at(-1);
  assert.deepEqual(atlasRequests.sort(), [`ridge-${pageNumber}.png`, `ridge-${pageNumber}.xml`]);

  await page.goto(`${origin}/tests/fixtures/nature-trails-kit.html?seed=4&compact`);
  const first = await readRidgeRender(page, errors);
  assert.ok(first.textures.length > 1, 'Exercise a generated layout spanning multiple atlas pages');
  for (const seed of [1, 4]) {
    assert.deepEqual(await page.evaluate(() => window.ridgeFixture.stop()), {
      textures: [], objectsDestroyed: true, sourcesReleased: true,
    });
    await page.evaluate(seed => window.ridgeFixture.start(seed), seed);
    const { frames, textures } = await readRidgeRender(page, errors);
    if (seed === 4) assert.deepEqual({ frames, textures }, { frames: first.frames, textures: first.textures });
  }
  assert.deepEqual(errors, []);
});

scenario('Nature Trails loads only its thumbnail in the picker and animates after each return to play', async (t) => {
  const atlasRequests = [];
  const { page, errors, playSelection } = await openPuzzle(t, { viewport: { width: 1320, height: 900 } },
    compactPuzzlePath, (page) => {
      page.on('request', (request) => {
        const filename = new URL(request.url()).pathname.split('/').at(-1);
        const match = /^ridge-(\d+)(?:-[\w-]+)?\.(png|xml)$/.exec(filename);
        if (match) atlasRequests.push(`${match[1]}.${match[2]}`);
      });
    });
  await pressHeader(page, 'Filters');
  await clickControl(page, { text: 'Mountains' });
  await clickControl(page, { text: 'Procedural' });
  await pressAction(page, 'Apply');
  await waitForFilterCount(page, 2);

  const pickerCard = () => page.waitForFunction(() => {
    const { children } = window.puzzlePickerScene;
    const panel = children.list.find(({ type }) => type === 'rexScrollablePanel');
    const card = panel.getElement('panel.cards').getChildren()
      .find((card) => card.getChildren().some(({ text }) => text === 'Nature Trails'));
    const preview = card?.getChildren().find(({ type, visible }) => type === 'RenderTexture' && visible);
    if (!preview) return;
    const { centerX: x, centerY: y } = preview.getBounds();
    return { x, y };
  }, undefined, { timeout: 5000 }).then((handle) => handle.jsonValue());
  await pickerCard();
  assert.deepEqual(await page.evaluate(() => {
    const { textures, scene } = window.fixtureGame;
    const { width, height } = textures.get('nature-trails-preview').source[0];
    return { width, height, sourceActive: scene.isActive('NatureTrails'),
      gameplayTextures: textures.getTextureKeys().filter(key =>
        key.startsWith('nature-trails-atlas-') || key === 'live-puzzle-output') };
  }), { width: 640, height: 360, sourceActive: false, gameplayTextures: [] });
  assert.deepEqual(atlasRequests, [], 'The picker must not fetch any Nature Trails gameplay artwork');

  for (const { seed, animationSpeed, rate, wet } of [
    { seed: 8, animationSpeed: 'Slow', rate: 0.5, wet: false },
    { seed: 3, animationSpeed: 'Normal', rate: 1, wet: true },
    { seed: 3, animationSpeed: 'Fast', rate: 2, wet: true },
  ]) {
    const { x, y } = await pickerCard();
    const requestStart = atlasRequests.length;
    await page.mouse.click(x, y);
    if ((await readSave(page))?.progress?.NatureTrails) await pressAction(page, 'Reset');
    await seedNextAttempt(page, seed);
    await playSelection({ size: 8, animationSpeed });
    await waitForPuzzleArtwork(page);

    const state = await page.evaluate(() => {
      const { scene, textures } = window.fixtureGame;
      const source = scene.getScene('NatureTrails');
      return {
        data: source.sys.settings.data,
        capturing: source.sys.isActive() && !source.sys.isVisible() && textures.exists('live-puzzle-output'),
        frames: source.children.list.filter(({ texture }) => texture?.key.startsWith('nature-trails-atlas-'))
          .map(({ frame, texture }) => ({ frame: frame.name, page: Number(texture.key.split('-').at(-1)) })),
        pages: textures.getTextureKeys().filter(key => key.startsWith('nature-trails-atlas-'))
          .map(key => Number(key.split('-').at(-1))),
      };
    });
    const { width, height } = compactSize;
    assert.deepEqual(state.data, { width, height, seed, animationSpeed });
    assert.equal(state.capturing, true);
    const layout = generateNatureTrails({ width, height }, seed);
    assert.equal(Boolean(layout.waterway), wet);
    const expected = visibleRidgeFrames(layout, { width, height });
    assert.deepEqual(state.frames, expected, 'Draw only visible placements, from their manifest pages, in layout order');
    const requiredPages = [...new Set(expected.map(({ page }) => page))];
    assert.ok(requiredPages.length > 1);
    assert.deepEqual(state.pages.sort(), requiredPages.sort());
    assert.deepEqual(atlasRequests.slice(requestStart).sort(),
      requiredPages.flatMap(page => [`${page}.png`, `${page}.xml`]).sort());

    const animation = await page.evaluate(() => {
      const source = window.fixtureGame.scene.getScene('NatureTrails');
      const effects = [...new Set(source.children.list.map(({ name }) => name).filter(name => name.startsWith('ridge-effect-')))];
      const before = source.elapsed;
      source.update(0, 100);
      return { effects: effects.sort(), advanced: source.elapsed - before };
    });
    assert.deepEqual(animation.effects, wet ? ['ridge-effect-cascade', 'ridge-effect-water'] : ['ridge-effect-leaves']);
    assert.ok(Math.abs(animation.advanced - 100 * rate) < 0.001, `${animationSpeed} should run at ${rate}×`);

    const resources = await page.evaluateHandle(() => {
      const { scene, textures } = window.fixtureGame;
      const source = scene.getScene('NatureTrails');
      const sources = textures.getTextureKeys().filter(key => key.startsWith('nature-trails-atlas-')
        || key === 'live-puzzle-output').map(key => textures.get(key).source[0]);
      return { objects: [...source.children.list], sources, glTextures: sources.map(source => source.glTexture.webGLTexture) };
    });

    const { board } = await playLayout(page);
    const clip = { x: board.x, y: board.y, width: board.width, height: board.height };
    const before = PNG.sync.read(await page.screenshot({ clip })).data;
    await page.evaluate(async () => {
      for (let frame = 0; frame < 12; frame += 1) await new Promise(requestAnimationFrame);
    });
    const after = PNG.sync.read(await page.screenshot({ clip })).data;
    assert.ok(!before.equals(after), `The captured ${wet ? 'wet' : 'dry'} artwork should animate at ${animationSpeed} speed`);

    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
    await pickerCard();
    assert.deepEqual(await resources.evaluate(({ objects, sources, glTextures }) => {
      const { scene, textures, renderer: { gl } } = window.fixtureGame;
      return {
        sourceActive: scene.isActive('NatureTrails'),
        gameplayTextures: textures.getTextureKeys().filter(key =>
          key.startsWith('nature-trails-atlas-') || key === 'live-puzzle-output'),
        previewRetained: textures.exists('nature-trails-preview'),
        objectsDestroyed: objects.every(object => !object.scene),
        texturesReleased: sources.every(source => !source.glTexture) && glTextures.every(texture => !gl.isTexture(texture)),
      };
    }), { sourceActive: false, gameplayTextures: [], previewRetained: true, objectsDestroyed: true, texturesReleased: true });
    await resources.dispose();
  }
  assert.deepEqual(errors, []);
}, 60_000);

scenario('settings wizard offers defaults on first launch and does not repeat after accepting them', async (t) => {
  await buildCompactFixture();
  const { page, origin, waitForText, errors } = await openGamePage(t, { viewport: { width: 800, height: 600 } });
  await page.goto(`${origin}${compactPuzzlePath}?landing&wizard`);
  await waitForText('Welcome');
  await page.keyboard.press('Escape');
  await clickControl(page, { sceneKey: 'SettingsWizard', text: 'Use defaults', action: true });
  await uiControl(page, { sceneKey: 'Landing', name: 'browse-All' });
  const { settings } = await readSave(page);
  assert.equal(settings.settingsWizardCompleted, true);
  assert.equal(settings.gameSounds.enabled, true);
  assert.equal(settings.music.autoplay, false);
  assert.equal(settings.allowLoosePiecesOnBoard, true);
  assert.equal(settings.piecePlacementEffect, 'Classic');
  await page.reload();
  await uiControl(page, { sceneKey: 'Landing', name: 'browse-All' });
  assert.equal(await page.evaluate(() => window.paintedText.includes('Welcome')), false);
  assert.deepEqual(errors, []);
});

scenario('settings wizard customizes a returning player save and previews every effect with touch', async (t) => {
  await buildCompactFixture();
  const { page, origin, waitForText, errors } = await openGamePage(t, {
    viewport: { width: 640, height: 800 }, hasTouch: true, isMobile: true,
  });
  const setup = { size: compactSize, seed: 233, connectorStyle: 'classic', animationSpeed: 'Normal',
    challengeMode: 'none', pieceRotation: false };
  const { size: _size, ...completionSetup } = setup;
  const prior = {
    version: 16,
    settings: { theme: 'Slate', filter: 'sepia', gameSounds: { enabled: true, volume: 0.6 },
      music: { autoplay: false, volume: 0.25 } },
    progress: { Windmill: { setup, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [] } },
    history: { Lighthouse: [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }] },
  };
  await page.addInitScript((save) => {
    if (!localStorage.getItem('live-jigsaw.save')) localStorage.setItem('live-jigsaw.save', JSON.stringify(save));
  }, prior);
  await page.goto(`${origin}${compactPuzzlePath}?landing&wizard`);
  const sceneKey = 'SettingsWizard';
  const action = (text) => clickControl(page, { sceneKey, text, action: true }, true);
  const choose = (name) => clickControl(page, { sceneKey, name }, true);
  await uiControl(page, { sceneKey, text: 'Keep settings', action: true });
  const migrated = {
    ...prior, version: saveVersion, settings: { ...prior.settings, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard: true },
    progress: { Windmill: { ...prior.progress.Windmill, setup: { ...setup, targetTier: null } } },
    history: { Lighthouse: [{ ...prior.history.Lighthouse[0], setup: { ...completionSetup, targetTier: null } }] },
    rewards: { Lighthouse: ['wood'] },
  };
  assert.deepEqual(await readSave(page), migrated);
  await action('Customize');
  await choose('Game sounds: Off');
  await page.reload();
  await waitForText('Welcome');
  assert.equal((await readSave(page)).settings.gameSounds.enabled, true);
  await action('Customize');
  await choose('Game sounds: Off');
  await choose('Background music: On');
  await action('Next');
  await choose('Working with pieces: From tray only');
  await action('Next');
  await choose('Color theme: Rose');
  assert.equal((await readSave(page)).settings.theme, 'Slate', 'Theme previews should not save drafts');

  const waitForPreview = (name) => page.waitForFunction((name) => {
    const scene = window.fixtureGame.scene.getScene('SettingsWizard');
    const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
    const preview = dialog?.getAllChildren().find(({ name }) => name === 'Placement effect preview');
    if (!preview?.list[1].getByName(name)?.active) return;
    window.lastEffectPreview = preview;
    return true;
  }, name, { timeout: 2000 });
  for (const [effect, objectName] of [['Spark Burst', 'Placement spark burst'], ['Neon Ripple', 'Placement neon ripple'],
    ['Stars', 'Placement star burst'], ['Classic', 'Placement settle highlight']]) {
    await choose(`Piece placement effect: ${effect}`);
    await waitForPreview(objectName);
  }
  await action('Back');
  await page.waitForFunction(() => !window.lastEffectPreview.scene &&
    !window.fixtureGame.textures.getTextureKeys().some((key) => key.startsWith('placement-effect-')));
  await page.setViewportSize({ width: 800, height: 640 });
  await page.waitForFunction(() => {
    const { width, height } = window.fixtureGame.scale.gameSize;
    return width === 800 && height === 640;
  });
  await action('Next');
  await choose('Piece placement effect: Stars');
  await action('Finish');
  await uiControl(page, { sceneKey: 'Landing', name: 'browse-All' });
  const { settings, progress, history } = await readSave(page);
  assert.equal(settings.settingsWizardCompleted, true);
  assert.equal(settings.theme, 'Rose');
  assert.equal(settings.filter, 'sepia');
  assert.equal(settings.allowLoosePiecesOnBoard, false);
  assert.equal(settings.piecePlacementEffect, 'Stars');
  assert.deepEqual(settings.gameSounds, { enabled: false, volume: 0.6 });
  assert.deepEqual(settings.music, { autoplay: true, volume: 0.25 });
  assert.deepEqual(progress, migrated.progress);
  assert.deepEqual(history, migrated.history);
  assert.equal(await page.evaluate(() => window.fixtureGame.scene.isActive('MusicPlayer')), true);
  await page.reload();
  await uiControl(page, { sceneKey: 'Landing', name: 'browse-All' });
  assert.deepEqual(errors, []);
});

function openDevServer(t) {
  // Isolate Vite's NODE_ENV from the production fixture builds in parallel scenarios.
  const server = fork(new URL('./browser-fixture-server.mjs', import.meta.url), {
    env: { ...process.env, NODE_ENV: 'development' },
  });
  t.after(() => { server.kill(); });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', (code, signal) => reject(new Error(`Vite dev server exited before startup (${signal ?? code})`)));
    server.once('message', resolve);
  });
}

function buildCompactFixture() {
  return compactPuzzleBuild ??= build({
    base: '/compact-fixture/',
    logLevel: 'warn',
    build: {
      outDir: 'dist/compact-fixture',
      rollupOptions: { input: 'tests/fixtures/compact-puzzle.html' },
    },
  });
}

async function openPuzzle(t, options, path = currentSizesPuzzlePath, initPage, dev = false) {
  if (path.startsWith(compactPuzzlePath)) await buildCompactFixture();
  const { page, canvas, waitForText, errors, origin } = await openGamePage(t, options, [], dev);
  await initPage?.(page);
  await page.goto(`${origin}${path}`);
  await waitForPicker(page);
  const press = (selector) => clickControl(page, selector, options.hasTouch);
  const clickDialog = async (dx, dy) => {
    // Phaser uses the camera's render list for hit testing.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const { x, y, width, height } = await canvas.boundingBox();
    const tap = options.hasTouch ? page.touchscreen.tap.bind(page.touchscreen) : page.mouse.click.bind(page.mouse);
    await tap(x + width / 2 + dx, y + height / 2 + dy);
  };
  const clickSetting = (text) => pressSetting(page, text, options.hasTouch);
  const setAllowLoosePiecesOnBoard = async (allow) => {
    await openGameSettings(page, options.hasTouch);
    await pressSetting(page, allow ? 'Yes' : 'No', options.hasTouch);
    assert.equal((await readSave(page)).settings.allowLoosePiecesOnBoard, allow);
    await pressSetting(page, 'Done', options.hasTouch);
    await waitForDialogClosed(page, 'Settings');
    await page.waitForFunction(() => {
      const { game } = window.puzzlePickerScene.sys;
      return game.scene.getScenes(true).some((scene) => ['PlayPuzzle', 'SelectPuzzle'].includes(scene.sys.settings.key) && scene.input.enabled);
    });
  };
  const playSelection = async ({ size, pieceShape, connectorStyle, animationSpeed, challengeMode, pieceRotation } = {}) => {
    if (size) await press({ text: String(size) });
    if (pieceShape) await press({ name: pieceShape });
    if (connectorStyle) await press({ name: connectorStyle.toLowerCase(), text: '' });
    if (animationSpeed) await press({ text: animationSpeed });
    if (pieceRotation !== undefined) await press({ text: pieceRotation ? 'On' : 'Off' });
    if (challengeMode) await press(challengeMode === 'none' ? { name: 'none', text: 'None' } : { name: challengeMode });
    await press({ text: 'Play', action: true });
  };
  return { page, canvas, waitForText, errors, clickDialog, clickSetting, playSelection, setAllowLoosePiecesOnBoard };
}

async function openCompactPuzzle(t, options, path = compactPuzzlePath) {
  return openPuzzle(t, options, path);
}

async function playLayout(page) {
  await page.waitForFunction(() => window.puzzleArtworkScene?.sys.isActive());
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const layout = await page.evaluate(() => {
    const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
    const board = scene.cameras.getCamera('Puzzle board');
    const tray = scene.cameras.getCamera('Piece tray');
    const objects = scene.children.list;
    const divider = objects.find(({ input }) => ['ew-resize', 'ns-resize'].includes(input?.cursor));
    const trayLayer = objects.find((object) => object.type === 'Layer' && !(object.cameraFilter & tray.id));
    const boardLayer = objects.find((object) => object.type === 'Layer' && !(object.cameraFilter & board.id));
    const overlay = scene.cameras.getCamera('Board overlay');
    const overlayLayer = objects.find((object) => object.type === 'Layer' && !(object.cameraFilter & overlay.id));
    const iconButton = (name) => {
      const button = overlayLayer.list.find((object) => object.name === name);
      if (!button) return;
      const { x, y, width, height, visible } = button;
      return { x, y, width, height, visible, armed: button.getData('primary') };
    };
    return {
      divider: { x: divider.x, y: divider.y },
      board: { x: board.x, y: board.y, width: board.width, height: board.height, zoom: board.zoom },
      breakButton: iconButton('Break piece off'),
      moveTrayButton: iconButton('Move Tray to Board'),
      returnAllButton: iconButton('Return Pieces on Board to Tray'),
      sortButton: iconButton('Sort Edge Pieces'),
      shuffleButton: iconButton('Shuffle Pieces on Board'),
      fitButton: iconButton('Fit board'),
      nativeSizeButton: iconButton('Native size (1×)'),
      artwork: { x: board.x - board.scrollX * board.zoom, y: board.y - board.scrollY * board.zoom },
      traySize: { width: tray.width, height: tray.height },
      parked: boardLayer.list.filter(({ frame, visible }) => visible && frame?.name.startsWith('piece-'))
        .map(({ frame, x, y, angle }) => ({ id: frame.name, x, y, angle })),
      parkedBorders: boardLayer.list.filter(({ name }) => name === 'Parked piece border')
        .map(({ x, y, angle, tint }) => ({ x, y, angle, tint })),
      liftedBorders: overlayLayer.list.filter(({ name }) => name === 'Parked piece border').length,
      liftShadows: overlayLayer.list.filter(({ name }) => name === 'Lift shadow')
        .map(({ x, y, angle }) => ({ x, y, angle })),
      tray: trayLayer.list.map(({ frame, x, y, displayWidth, displayHeight }) => ({
        id: frame.name, x, y, width: displayWidth, height: displayHeight,
      })),
    };
  });
  const { artwork, board } = layout;
  return {
    ...layout,
    boardPoint: (x, y) => ({ x: artwork.x + x * board.zoom, y: artwork.y + y * board.zoom }),
  };
}

function cellCenter(layout, column, row, size = compactSize) {
  return layout.boardPoint((column + 0.5) * size.width / size.columns,
    (row + 0.5) * size.height / size.rows);
}

function pieceTarget(layout, id, size) {
  const [, row, column] = id.split('-').map(Number);
  return cellCenter(layout, column, row, size);
}

async function assertStaticCapture(page, { width, height }) {
  await page.waitForFunction(() => window.puzzleArtworkScene?.sys.isActive());
  const { textureSize, artwork } = await page.evaluate(() => {
    const scene = window.puzzleArtworkScene;
    const [image] = scene.children.list;
    const texture = scene.textures.get('live-puzzle-output');
    return {
      textureSize: { width: texture.width, height: texture.height },
      artwork: {
        x: image.x, y: image.y, width: image.displayWidth, height: image.displayHeight,
        scaleX: image.scaleX, scaleY: image.scaleY,
      },
    };
  });
  assert.deepEqual(textureSize, { width, height });
  assert.deepEqual([artwork.x, artwork.y], [0, 0]);
  assert.equal(artwork.scaleX, artwork.scaleY);
  assert.ok(artwork.scaleX <= 1);
  assert.ok(Math.abs(width - artwork.width) < 1 && Math.abs(height - artwork.height) < 1);
}

async function dragDivider(page, drag, destination) {
  const { divider } = await playLayout(page);
  await drag(divider.x, divider.y, destination.x ?? divider.x, destination.y ?? divider.y);
}

function iconCenter(button) {
  assert.ok(button.visible, 'The icon should be visible');
  return [button.x + button.width / 2, button.y + button.height / 2];
}

async function pressIcon(page, button, touch = false) {
  const [x, y] = iconCenter(button);
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function countWorkspaceSaves(page) {
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    window.workspaceSaves = 0;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'live-jigsaw.save') window.workspaceSaves++;
      return setItem.call(this, key, value);
    };
  });
  return () => page.evaluate(() => window.workspaceSaves);
}

function assertCompactBoardControls(layout) {
  const { board } = layout;
  const buttons = [layout.breakButton, layout.moveTrayButton, layout.returnAllButton, layout.sortButton,
    layout.shuffleButton, layout.fitButton, layout.nativeSizeButton];
  for (const [index, button] of buttons.entries()) {
    assert.ok(button.visible);
    assert.equal(button.width, 42);
    assert.equal(button.height, 42);
    assert.ok(button.x >= board.x && button.x + button.width <= board.x + board.width,
      'Control must fit the board width');
    assert.ok(button.y >= board.y && button.y + button.height <= board.y + board.height, 'Control must fit the board height');
    for (const other of buttons.slice(0, index)) {
      assert.ok(button.x + button.width <= other.x || other.x + other.width <= button.x
        || button.y + button.height <= other.y || other.y + other.height <= button.y, 'Controls must not overlap');
    }
  }
}

scenario('board tools park, sort and shuffle with the mouse, and restore the shuffled positions', async (t) => {
  const { page, waitForText, errors, clickDialog, playSelection, setAllowLoosePiecesOnBoard } =
    await openCompactPuzzle(t, { viewport: { width: 1320, height: 780 } });
  await page.mouse.click(340, 180);
  await playSelection({ connectorStyle: 'None', pieceRotation: false });
  await waitForText('0 of 8 placed');
  let layout = await playLayout(page);
  assert.equal(layout.sortButton.visible, false);
  assert.equal(layout.moveTrayButton.visible, true);
  await setAllowLoosePiecesOnBoard(false);
  assert.equal((await playLayout(page)).moveTrayButton.visible, false);
  await setAllowLoosePiecesOnBoard(true);

  const watchToolSounds = async () => {
    await page.evaluate(() => {
      const { sound } = window.puzzleArtworkScene.sys.game;
      const play = sound.play;
      window.toolSoundCalls = [];
      sound.play = function (key, config) {
        const started = play.call(this, key, config);
        window.toolSoundCalls.push({ key, started });
        return started;
      };
    });
    return () => page.evaluate(() => window.toolSoundCalls);
  };
  const toolSounds = await watchToolSounds();
  const coin = { key: 'coin-pickup', started: true };
  const saves = await countWorkspaceSaves(page);
  await pressIcon(page, (await playLayout(page)).moveTrayButton);
  layout = await playLayout(page);
  assert.equal(layout.moveTrayButton.visible, false);
  assert.equal(layout.tray.length, 0);
  assert.equal(layout.parked.length, 8);
  const parked = (await readSave(page)).progress.Windmill;
  assert.equal(parked.parkedGroups.length, 8);
  assert.deepEqual(parked.placedPieceIds, []);
  assert.deepEqual(await toolSounds(), [coin]);

  await pressIcon(page, layout.sortButton);
  assert.equal((await playLayout(page)).sortButton.armed, true);
  const center = layout.boardPoint(256, 144);
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -300);
  await page.mouse.down();
  await page.mouse.move(center.x + 100, center.y + 95, { steps: 5 });
  await page.mouse.up();
  layout = await playLayout(page);
  assert.ok(layout.board.zoom > 1);
  assert.deepEqual((await readSave(page)).progress.Windmill, parked, 'Panning must not sort');
  assert.deepEqual(await toolSounds(), [coin], 'Arming Sort and panning must not play the sound');
  const target = layout.boardPoint(256, 144);
  await page.mouse.click(target.x, target.y);
  const sorted = await playLayout(page);
  assert.deepEqual(sorted.artwork, layout.artwork, 'Sorting must not move the camera');
  assert.equal(sorted.sortButton.armed, false);
  const midrange = (axis) => {
    const values = sorted.parked.map((piece) => piece[axis]);
    return (Math.min(...values) + Math.max(...values)) / 2;
  };
  assert.ok(Math.abs(midrange('x') - 256) < 2 && Math.abs(midrange('y') - 144) < 2,
    'The bundle must center on the logical target after pan and zoom');
  assert.equal(await saves(), 2, 'Each tool should save once');
  assert.deepEqual(await toolSounds(), [coin, coin]);

  await pressIcon(page, sorted.sortButton);
  layout = await playLayout(page);
  assert.equal(layout.sortButton.armed, true);
  await pressIcon(page, layout.shuffleButton);
  const shuffled = await playLayout(page);
  assert.equal(shuffled.sortButton.armed, false);
  assert.deepEqual(shuffled.artwork, layout.artwork, 'Shuffling must preserve pan');
  assert.equal(shuffled.board.zoom, layout.board.zoom, 'Shuffling must preserve zoom');
  assert.notDeepEqual(shuffled.parked, sorted.parked);
  assert.equal(await saves(), 3, 'Shuffling should save once');
  assert.deepEqual(await toolSounds(), [coin, coin, coin]);

  await page.reload();
  await waitForText('Windmill');
  await page.mouse.click(340, 180);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  layout = await playLayout(page);
  assert.deepEqual(layout.parked, shuffled.parked);
  const resumedSaves = await countWorkspaceSaves(page);
  const resumedToolSounds = await watchToolSounds();
  await pressIcon(page, layout.returnAllButton);
  layout = await playLayout(page);
  assert.deepEqual(layout.parked, []);
  assert.equal(layout.tray.length, 8);
  assert.equal(await resumedSaves(), 1, 'A Return All click should save once');
  assert.deepEqual(await resumedToolSounds(), [coin]);
  assert.deepEqual(errors, []);
});

scenario('touch board tools fit on compact screens and distinguish taps from pinch and cancellation', async (t) => {
  const { page, waitForText, errors, clickDialog } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  });
  const parkedGroups = [
    { memberIds: ['piece-0-0', 'piece-0-1'], anchorPieceId: 'piece-0-0', position: { x: -150, y: 80 }, quarterTurns: 0 },
    { memberIds: ['piece-1-0'], anchorPieceId: 'piece-1-0', position: { x: 300, y: 300 }, quarterTurns: 0 },
  ];
  const placedPieceIds = ['piece-1-3'];
  await page.evaluate((save) => localStorage.setItem('live-jigsaw.save', JSON.stringify(save)), {
    version: saveVersion,
    progress: { Windmill: {
      setup: { size: compactSize, targetTier: null, seed: 42, connectorStyle: 'none', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false },
      placedPieceIds, trayOrientations: {}, parkedGroups,
    } },
  });
  await page.reload();
  await waitForText('Windmill');
  await page.touchscreen.tap(340, 180);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  await waitForText('1 of 8 placed');
  await page.setViewportSize({ width: 200, height: 680 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 200);
  const { dispatch } = await touchController(page);
  let layout = await playLayout(page);
  await pressIcon(page, layout.breakButton, true);
  layout = await playLayout(page);
  assert.equal(layout.breakButton.armed, true);
  await pressIcon(page, layout.sortButton, true);
  layout = await playLayout(page);
  assert.equal(layout.breakButton.armed, false);
  assert.equal(layout.sortButton.armed, true);

  const saves = await countWorkspaceSaves(page);
  const before = (await readSave(page)).progress.Windmill;
  const fittedZoom = layout.board.zoom;
  const y = layout.board.y + 245;
  await dispatch('touchStart', [95, y]);
  await dispatch('touchStart', [95, y], [175, y]);
  await dispatch('touchMove', [75, y], [195, y]);
  await dispatch('touchEnd');
  layout = await playLayout(page);
  assert.ok(layout.board.zoom > fittedZoom, 'The two contacts should zoom, not sort');
  assert.deepEqual((await readSave(page)).progress.Windmill, before);
  assert.equal(layout.board.width, 200);
  assertCompactBoardControls(layout);
  assert.ok(layout.shuffleButton.y > layout.breakButton.y, 'Parked tools should wrap');
  assert.ok(layout.fitButton.y >= layout.shuffleButton.y + layout.shuffleButton.height,
    'Zoom should wrap below both occupied tool rows when it cannot fit beside them');

  await page.setViewportSize({ width: 230, height: 680 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 230);
  layout = await playLayout(page);
  assert.equal(layout.board.width, 230);
  assertCompactBoardControls(layout);
  assert.equal(layout.fitButton.y, layout.shuffleButton.y, 'Zoom should share the last row when it fits');
  await pressIcon(page, layout.fitButton, true);
  const wideFit = await playLayout(page);
  assert.equal(wideFit.fitButton.visible, false);

  await page.setViewportSize({ width: 200, height: 680 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 200);
  layout = await playLayout(page);
  assert.equal(layout.board.width, 200, 'The board viewport should shrink without a tray-side change');
  assert.equal(layout.fitButton.visible, false, 'The board should stay fitted after shrinking');
  assert.ok(layout.board.zoom < wideFit.board.zoom, 'Fit should use the narrower width');
  const artworkCenter = layout.boardPoint(compactSize.width / 2, compactSize.height / 2);
  assert.ok(Math.abs(artworkCenter.x - 100) < 1, 'Fitted artwork should stay centered in the canvas');
  const shuffle = iconCenter(layout.shuffleButton);
  const pinchStart = [shuffle[0], y + 50];
  const zoomBeforePinch = layout.board.zoom;
  await dispatch('touchStart', pinchStart);
  await dispatch('touchStart', pinchStart, shuffle);
  await dispatch('touchMove', [pinchStart[0], pinchStart[1] + 30], shuffle);
  await dispatch('touchEnd');
  layout = await playLayout(page);
  assert.ok(layout.board.zoom > zoomBeforePinch, 'A second contact on Shuffle must still allow pinch');
  assertCompactBoardControls(layout);

  await dispatch('touchStart', iconCenter(layout.returnAllButton));
  await dispatch('touchCancel');
  layout = await playLayout(page);
  assert.deepEqual((await readSave(page)).progress.Windmill, before, 'Pinch and cancellation must not run a bulk tool');
  assert.equal(await saves(), 0);

  await pressIcon(page, layout.nativeSizeButton, true);
  layout = await playLayout(page);
  assert.equal(layout.board.zoom, 1);
  await pressIcon(page, layout.fitButton, true);
  layout = await playLayout(page);
  assert.equal(layout.fitButton.visible, false);

  await pressIcon(page, layout.sortButton, true);
  await dispatch('touchStart', [130, y]);
  await dispatch('touchCancel');
  layout = await playLayout(page);
  assert.equal(layout.sortButton.armed, false);
  assert.deepEqual((await readSave(page)).progress.Windmill, before);
  await pressIcon(page, layout.sortButton, true);
  await page.touchscreen.tap(130, y);
  layout = await playLayout(page);
  assert.equal(layout.sortButton.armed, false);
  const sorted = (await readSave(page)).progress.Windmill;
  assert.notDeepEqual(sorted.parkedGroups[1].position, before.parkedGroups[1].position);
  assert.deepEqual(sorted.parkedGroups[0].memberIds, parkedGroups[0].memberIds);
  await pressIcon(page, layout.moveTrayButton, true);
  layout = await playLayout(page);
  assert.equal(layout.moveTrayButton.visible, false);
  assert.equal((await readSave(page)).progress.Windmill.parkedGroups.length, 6);
  assert.equal(await saves(), 2);

  await pressIcon(page, layout.breakButton, true);
  layout = await playLayout(page);
  assert.equal(layout.breakButton.armed, true);
  await pressIcon(page, layout.shuffleButton, true);
  layout = await playLayout(page);
  assert.equal(layout.breakButton.armed, false);
  assert.equal(await saves(), 3, 'A Shuffle tap should save once');

  await pressIcon(page, layout.sortButton, true);
  layout = await playLayout(page);
  assert.equal(layout.sortButton.armed, true);
  await pressIcon(page, layout.returnAllButton, true);
  const returned = await playLayout(page);
  assert.equal(returned.sortButton.armed, false);
  assert.equal(returned.returnAllButton.visible, false);
  assert.equal(returned.shuffleButton.visible, false);
  assert.equal(returned.parked.length, 0);
  assert.equal(returned.tray.length, 7);
  assert.equal(await saves(), 4, 'A Return All tap should save once');
  assert.deepEqual((await readSave(page)).progress.Windmill.placedPieceIds, placedPieceIds);

  await page.setViewportSize({ width: 1320, height: 780 });
  await page.reload();
  await waitForText('Windmill');
  await page.touchscreen.tap(340, 180);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  await waitForText('1 of 8 placed');
  layout = await playLayout(page);
  assert.deepEqual(layout.parked, []);
  assert.deepEqual(layout.tray.map(({ id }) => id), returned.tray.map(({ id }) => id));
  assert.deepEqual(errors, []);
});

scenario('Sequential bulk-parked pieces stay gated even when they overlap the active piece', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog, playSelection } =
    await openCompactPuzzle(t, { viewport: { width: 1320, height: 780 } });
  await page.mouse.click(340, 180);
  await playSelection({ connectorStyle: 'None', challengeMode: 'sequential', pieceRotation: false });
  await waitForText('0 of 8 placed');
  let layout = await playLayout(page);
  const [active, gated] = layout.tray;
  await pressIcon(page, layout.moveTrayButton);
  assert.equal((await playLayout(page)).parked.length, 8);

  // Recreate the overlap fallback with the gated piece drawn above the active one.
  const overlap = { x: 256, y: 0 };
  await page.evaluate(({ active, gated, overlap }) => {
    const key = 'live-jigsaw.save';
    const save = JSON.parse(localStorage.getItem(key));
    const progress = save.progress.Windmill;
    const groups = progress.parkedGroups.filter(({ anchorPieceId }) => ![active, gated].includes(anchorPieceId));
    progress.parkedGroups = [...groups, ...[active, gated].map((id) => ({
      anchorPieceId: id, memberIds: [id], quarterTurns: 0, position: overlap,
    }))];
    localStorage.setItem(key, JSON.stringify(save));
  }, { active: active.id, gated: gated.id, overlap });
  await page.reload();
  await waitForText('Windmill');
  await page.mouse.click(340, 180);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  layout = await playLayout(page);
  const start = layout.boardPoint(overlap.x, overlap.y);
  const target = pieceTarget(layout, active.id);
  const sample = async () => pixelAt(page, await canvas.screenshot(), start.x, start.y);
  const [red, green, blue] = await sample();
  assert.equal(red, green);
  assert.equal(green, blue, 'The gated parked piece on top should be grayscale');

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await page.mouse.up();
  await waitForText('1 of 8 placed');
  assert.deepEqual((await readSave(page)).progress.Windmill.placedPieceIds, [active.id]);
  const [nextRed, nextGreen] = await sample();
  assert.notEqual(nextRed, nextGreen, 'The newly eligible parked piece should regain its color');
  assert.deepEqual(errors, []);
});

scenario('the play workspace fills the viewport beneath the padded header', async (t) => {
  const { page, waitForText, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  });
  await page.touchscreen.tap(340, 180);
  await playSelection();
  await waitForText('0 of 8 placed');
  const measure = () => page.evaluate(() => {
    const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
    const objects = scene.children.list;
    const heading = objects.find(({ text }) => text === 'Windmill');
    const progress = objects.find(({ text }) => text === '0 of 8 placed');
    const controls = ['All puzzles', 'Settings', 'Artwork details'].map((name) => scene.children.getByName(name));
    const headerBounds = [heading, progress, ...controls].map((object) => object.getBounds());
    const top = Math.min(...headerBounds.map(({ top }) => top));
    const bottom = Math.max(...headerBounds.map(({ bottom }) => bottom));
    const [tray, board] = objects.filter(({ type, depth }) => type === 'Rectangle' && depth === -1)
      .map((panel) => panel.getBounds());
    return {
      top, below: Math.min(board.y, tray.y) - bottom, titleAboveProgress: heading.y < progress.y,
      left: Math.min(board.x, tray.x), right: Math.max(board.x + board.width, tray.x + tray.width),
      bottom: Math.max(board.y + board.height, tray.y + tray.height),
    };
  });
  assert.deepEqual(await measure(), { top: 16, below: 16, titleAboveProgress: true, left: 0, right: 1320, bottom: 780 });
  await page.setViewportSize({ width: 460, height: 820 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 460);
  assert.deepEqual(await measure(), { top: 16, below: 16, titleAboveProgress: true, left: 0, right: 460, bottom: 820 });
  assert.deepEqual(errors, []);
});

scenario('tray and board backgrounds stay painted through repeated viewport resizes', async (t) => {
  const { page, canvas, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  });
  await page.mouse.click(340, 180);
  await playSelection();
  await playLayout(page);

  const assertBackgrounds = async (width, height) => {
    await page.waitForFunction(({ width, height }) => {
      const canvas = document.querySelector('canvas');
      return canvas.width === width && canvas.height === height;
    }, { width, height });
    const image = await canvas.screenshot();
    const landscape = width >= height;
    const tray = await pixelAt(page, image, 2, height - 3);
    const board = await pixelAt(page, image, width - 3, landscape ? height - 3 : 180);
    assert.deepEqual(tray, [52, 66, 62, 255], `Tray background at ${width} × ${height}`);
    assert.deepEqual(board, [32, 46, 42, 255], `Board background at ${width} × ${height}`);
  };

  await assertBackgrounds(1320, 780);
  for (const [width, height] of [[1320, 780], [460, 820]]) {
    for (let step = 0; step < 16; step += 1) {
      const delta = step % 2 === 0 ? step : -step;
      await page.setViewportSize({ width: width + delta, height });
      await assertBackgrounds(width + delta, height);
    }
  }
  assert.deepEqual(errors, []);
});

scenario('play opens artwork details and the active challenge rules without changing progress', async (t) => {
  const { page, errors, waitForText, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 460, height: 780 }, hasTouch: true, isMobile: true,
  });
  await page.touchscreen.tap(230, 180);
  await playSelection({ challengeMode: 'sequential' });
  await waitForText('0 of 8 placed');
  const originalSave = await readSave(page);
  assert.equal(originalSave.recentOptions.challengeMode, 'sequential');
  const playInfo = () => page.evaluate(() => {
    const { scene } = window.puzzlePickerScene.sys.game;
    const play = scene.getScene('PlayPuzzle');
    const info = scene.getScene('PlayInfo');
    const dialog = info.children.list.find(({ type }) => type === 'rexDialog');
    const body = dialog.getElement('content');
    return {
      boardInputEnabled: play.input.enabled,
      artwork: dialog.getElement('title')?.getElement?.('artwork')?.type,
      description: body.getAllChildren().find(({ type }) => type === 'Text')?.text,
      bodyWidth: body.width,
      scrollRange: body.topChildOY - body.bottomChildOY,
      scale: dialog.scaleX,
      actionHeight: dialog.getElement('actions')[0].displayHeight,
      hasProgress: body.getAllChildren().some(({ text }) => text === '0 of 8 placed'),
    };
  });
  const dismiss = async () => {
    await clickControl(page, { sceneKey: 'PlayInfo', text: 'Close', action: true }, true);
    await waitForDialogClosed(page, 'PlayInfo');
    await page.waitForFunction(() => window.puzzlePickerScene.sys.game.scene.getScene('PlayPuzzle').input.enabled);
  };

  await uiControl(page, { name: 'Artwork details', text: 'Me' });
  await assertUnderlined(page, 'PlayPuzzle', 'Artwork details');
  await pressHeader(page, 'Artwork details', true);
  await waitForText('Artwork credits');
  const details = await playInfo();
  assert.equal(details.artwork, 'Image');
  assert.equal(details.hasProgress, true);
  assert.equal(details.boardInputEnabled, false);
  await dismiss();

  await assertUnderlined(page, 'PlayPuzzle', 'Challenge rules');
  await pressHeader(page, 'Challenge rules', true);
  await waitForText('Sequential challenge');
  const rules = await playInfo();
  assert.equal(rules.boardInputEnabled, false);
  assert.match(rules.description, /only one piece is unlocked at a time/i);
  await page.setViewportSize({ width: 320, height: 210 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 320);
  const compactRules = await playInfo();
  assert.ok(compactRules.bodyWidth < rules.bodyWidth);
  assert.ok(compactRules.scrollRange > 0);
  assert.equal(compactRules.scale, 1);
  assert.equal(compactRules.actionHeight, 52);
  await page.mouse.move(160, 100);
  await page.mouse.wheel(0, 200);
  await page.waitForFunction(() => window.puzzlePickerScene.sys.game.scene.getScene('PlayInfo').children.list
    .find(({ type }) => type === 'rexDialog').getElement('content').childOY < 0);
  await dismiss();
  assert.deepEqual(await readSave(page), originalSave);
  assert.deepEqual(errors, []);
});

scenario('Resume Puzzle wraps its actions and preserves the save when cancelled', async (t) => {
  const { page, errors } = await openPuzzle(t, { viewport: { width: 375, height: 640 }, hasTouch: true },
    currentSizesPuzzlePath, async (page) => {
      await page.addInitScript(({ version, size }) => localStorage.setItem('live-jigsaw.save', JSON.stringify({
        version,
        progress: { Windmill: {
          setup: { size, targetTier: null, seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false },
          placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [],
        } },
      })), { version: saveVersion, size: compactSize });
    });
  const saved = await readSave(page);
  await page.touchscreen.tap(187, 180);
  await uiControl(page, { text: 'Resume', action: true });
  await page.setViewportSize({ width: 320, height: 260 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 320);
  const { bounds, scrollRange, actions } = await page.evaluate(() => {
    const dialog = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexDialog');
    const body = dialog.getElement('content');
    return {
      bounds: dialog.getBounds(), scrollRange: body.topChildOY - body.bottomChildOY,
      actions: dialog.getElement('actions').map((button) => button.getBounds()),
    };
  });
  assert.ok(bounds.width <= 296 && bounds.height <= 236);
  assert.ok(scrollRange > 0);
  assert.ok(actions.every(({ height }) => height === 52));
  assert.ok(actions[2].y > actions[0].y);
  await pressAction(page, 'Cancel', true);
  await waitForDialogClosed(page, 'SelectPuzzle');
  assert.deepEqual(await readSave(page), saved);
  assert.deepEqual(errors, []);
});

scenario('the board keeps fixed pan bounds through zoom with a parked piece', async (t) => {
  const { page, waitForText, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  });
  await page.touchscreen.tap(340, 180);
  await playSelection({ pieceRotation: false, challengeMode: 'none' });
  await waitForText('0 of 8 placed');

  const { moveFinger } = await touchController(page);
  const fitted = await playLayout(page);
  const { x, y, width, height } = fitted.board;
  const center = { x: x + width / 2, y: y + height / 2 };
  const piece = fitted.tray[0];
  await moveFinger(piece.x, piece.y, x + 75, piece.y);
  const parked = (await playLayout(page)).parked;
  assert.equal(parked.length, 1);
  assert.ok(parked[0].x < 0, 'The piece should be parked outside the guide');

  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, 2000);
  const zoomedOut = await playLayout(page);
  assert.equal(zoomedOut.board.zoom, 0.5);
  const { width: guideWidth, height: guideHeight } = compactSize;
  const assertNear = (actual, expected, label) => {
    assert.ok(Math.abs(actual - expected) < 1, `${label}: expected ${expected}, got ${actual}`);
  };
  const verticalTravel = height / 2 - 75; // Start below the board toolbar.
  const pan = (horizontal, vertical) => moveFinger(
    center.x - horizontal * (width / 2 - 30), center.y - vertical * verticalTravel,
    center.x + horizontal * (width / 2 - 30), center.y + vertical * verticalTravel,
  );
  for (const [dx, dy, cornerX, cornerY] of [
    [1, 1, 0, 0], [-1, 0, guideWidth, 0], [1, -1, 0, guideHeight], [-1, 0, guideWidth, guideHeight],
  ]) {
    await pan(dx, dy);
    const corner = (await playLayout(page)).boardPoint(cornerX, cornerY);
    assertNear(corner.x, center.x, 'Corner x at minimum zoom');
    assertNear(corner.y, center.y, 'Corner y at minimum zoom');
  }

  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -2000);
  for (let i = 0; i < 3; i++) await pan(-1, -1);
  const panned = await playLayout(page);
  assert.equal(panned.board.zoom, 2.5);
  const corner = panned.boardPoint(guideWidth, guideHeight);
  assertNear(x + width - corner.x, width * panned.board.zoom / (2 * zoomedOut.board.zoom), 'Fixed right boundary');
  assertNear(y + height - corner.y, height * panned.board.zoom / (2 * zoomedOut.board.zoom), 'Fixed bottom boundary');
  assert.ok(corner.x < x && corner.y < y, 'The guide should be fully outside the viewport');

  const fit = panned.fitButton;
  assert.equal(fit.visible, true);
  await page.touchscreen.tap(fit.x + fit.width / 2, fit.y + fit.height / 2);
  const restored = await playLayout(page);
  assert.deepEqual(restored.board, fitted.board);
  assert.deepEqual(restored.artwork, fitted.artwork);
  assert.deepEqual(restored.parked, parked);
  assert.deepEqual(errors, []);
});

scenario('landing filter categories scroll, open Settings and filter the picker with touch', async (t) => {
  await buildCompactFixture();
  const { page, waitForText, errors, origin } = await openGamePage(t, {
    viewport: { width: 375, height: 900 }, hasTouch: true, isMobile: true,
  });
  await page.goto(`${origin}${compactPuzzlePath}?landing`);
  await waitForText('Jigsaws');
  const landingControl = (name) => ({ sceneKey: 'Landing', name });
  await clickControl(page, landingControl('Settings'), true);
  await waitForText('Menu');
  await pressSetting(page, 'Graphics settings', true);
  await waitForText('Color theme');
  await pressSetting(page, 'Done', true);
  await waitForDialogClosed(page, 'Settings');

  const { x, y } = await uiControl(page, landingControl('browse-All'));
  const { moveFinger } = await touchController(page);
  await moveFinger(x, y, x, y - 92);
  await page.waitForFunction(() => window.puzzleLandingScene.children.list
    .find(({ type }) => type === 'rexScrollablePanel')?.childOY < 0, undefined, { timeout: 4000 });
  assert.ok(await page.evaluate(() => window.puzzleLandingScene.sys.isActive()), 'A swipe starting on All must not open the picker');

  await page.reload();
  await clickControl(page, landingControl('browse-Theme'), true);
  await waitForText('Theme');
  const categoryBack = await uiControl(page, landingControl('Back to filter categories'));
  const categoryHome = await uiControl(page, landingControl('Home'));
  const categorySettings = await uiControl(page, landingControl('Settings'));
  assert.equal(categoryBack.y, categorySettings.y);
  assert.equal(categoryHome.y, categoryBack.y);
  assert.ok(categoryBack.x < categoryHome.x && categoryHome.x < categorySettings.x);
  assert.ok(categoryBack.x < 375 / 2 && categorySettings.x > 375 / 2);
  const christmas = await uiControl(page, landingControl('value-Christmas'));
  await moveFinger(christmas.x, christmas.y, christmas.x, christmas.y - 380, 'touchEnd', 120);
  await clickControl(page, landingControl('value-Coast'), true);
  await waitForPicker(page);
  await waitForFilterCount(page, 1);
  assert.ok((await pickerResultTitles(page)).includes('Lighthouse'));
  assert.ok(!(await pickerResultTitles(page)).includes('Windmill'));

  const back = await uiControl(page, { name: 'Back to browse' });
  const home = await uiControl(page, { name: 'Home' });
  const compact = await uiControl(page, { name: 'preview-size-Compact' });
  const full = await uiControl(page, { name: 'preview-size-Full' });
  const filters = await uiControl(page, { name: 'Filters' });
  const settings = await uiControl(page, { name: 'Settings' });
  assert.equal(back.y, compact.y);
  assert.equal(home.y, back.y);
  assert.ok(home.x >= full.x + (full.width + home.width) / 2);
  assert.equal(compact.y, full.y);
  assert.ok(Math.abs((compact.x + full.x) / 2 - 375 / 2) <= 1);
  assert.equal(filters.y, settings.y);
  assert.ok(filters.y > back.y);

  await pressHeader(page, 'Back to browse', true);
  await clickControl(page, landingControl('Back to filter categories'), true);
  await clickControl(page, landingControl('browse-All'), true);
  await uiControl(page, { sceneKey: 'SelectPuzzle', name: 'Filters', filterCount: 0 });
  assert.ok((await pickerResultTitles(page)).includes('Windmill'));
  await pressHeader(page, 'Home', true);
  await waitForText('Jigsaws');
  assert.deepEqual(errors, []);
});

scenario('landing restores the scroll position when going back a level', async (t) => {
  await buildCompactFixture();
  const { page, errors, origin } = await openGamePage(t, { viewport: { width: 375, height: 900 } });
  await page.goto(`${origin}${compactPuzzlePath}?landing`);
  const landingControl = (name) => ({ sceneKey: 'Landing', name });
  const scrollOffset = () => page.evaluate(() => window.puzzleLandingScene.children.list
    .find(({ type }) => type === 'rexScrollablePanel').childOY);
  const scrollDown = async (delta) => {
    await page.mouse.move(180, 350);
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(() => window.puzzleLandingScene.children.list
      .find(({ type }) => type === 'rexScrollablePanel')?.childOY < 0, undefined, { timeout: 4000 });
    return scrollOffset();
  };

  await uiControl(page, landingControl('browse-Theme'));
  const categoriesOffset = await scrollDown(100);
  await clickControl(page, landingControl('browse-Theme'));
  await uiControl(page, landingControl('value-Christmas'));
  assert.equal(await scrollOffset(), 0, 'A new level starts at the top');
  const themeOffset = await scrollDown(500);
  await clickControl(page, landingControl('value-Coast'));
  await waitForPicker(page);

  await pressHeader(page, 'Back to browse');
  await uiControl(page, landingControl('value-Coast'));
  assert.equal(await scrollOffset(), themeOffset, 'Returning from the picker restores the Theme list');
  await clickControl(page, landingControl('Back to filter categories'));
  await uiControl(page, landingControl('browse-Theme'));
  assert.equal(await scrollOffset(), categoriesOffset, 'Returning from Theme restores the main list');
  assert.deepEqual(errors, []);
});

scenario('Home resets landing navigation and scroll from both the picker and a filter category', async (t) => {
  await buildCompactFixture();
  const { page, waitForText, errors, origin } = await openGamePage(t, { viewport: { width: 375, height: 900 } });
  await page.goto(`${origin}${compactPuzzlePath}?landing`);
  const landingControl = (name) => ({ sceneKey: 'Landing', name });
  const scrollDown = async (delta) => {
    await page.mouse.move(180, 350);
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(() => window.puzzleLandingScene.children.list
      .find(({ type }) => type === 'rexScrollablePanel')?.childOY < 0, undefined, { timeout: 4000 });
  };
  const assertAtHome = async () => {
    await waitForText('Jigsaws');
    await uiControl(page, landingControl('browse-All'));
    const state = await page.evaluate(() => {
      const { children } = window.puzzleLandingScene;
      return {
        offset: children.list.find(({ type }) => type === 'rexScrollablePanel').childOY,
        hasHome: Boolean(children.getByName('Home')),
        hasBack: Boolean(children.getByName('Back to filter categories')),
      };
    });
    assert.deepEqual(state, { offset: 0, hasHome: false, hasBack: false });
  };
  const openScrolledTheme = async () => {
    await scrollDown(100);
    await clickControl(page, landingControl('browse-Theme'));
    await uiControl(page, landingControl('value-Christmas'));
    await scrollDown(500);
  };

  await assertAtHome();
  await openScrolledTheme();
  await clickControl(page, landingControl('value-Coast'));
  await waitForPicker(page);
  await pressHeader(page, 'Home');
  await assertAtHome();

  await openScrolledTheme();
  await clickControl(page, landingControl('Home'));
  await assertAtHome();
  await clickControl(page, landingControl('browse-Theme'));
  await clickControl(page, landingControl('Back to filter categories'));
  await assertAtHome();
  assert.deepEqual(errors, []);
});

scenario('landing cards are usable while artwork loads and request more artwork as you scroll', async (t) => {
  await buildCompactFixture();
  const { page, waitForText, errors, origin } = await openGamePage(t, { viewport: { width: 375, height: 480 } });
  const themeAsset = /\/theme-card-[\w-]+\.webp$/;
  const motionAsset = /\/motion-card-[\w-]+\.webp$/;
  const themeGate = Promise.withResolvers();
  const motionGate = Promise.withResolvers();
  let motionRequested = false;
  await page.route(themeAsset, async (route) => {
    await themeGate.promise;
    await route.continue();
  });
  await page.route(motionAsset, async (route) => {
    motionRequested = true;
    await motionGate.promise;
    await route.continue();
  });

  try {
    const themeRequested = page.waitForRequest(themeAsset, { timeout: 4000 });
    await page.goto(`${origin}${compactPuzzlePath}?landing`, { waitUntil: 'commit' });
    await themeRequested;
    await waitForText('Jigsaws');
    const landingControl = (name) => ({ sceneKey: 'Landing', name });
    const theme = await uiControl(page, landingControl('browse-Theme'));
    assert.equal(motionRequested, false, 'Artwork far below the fold should not load yet');

    const x = Math.floor(theme.x - theme.width / 4);
    const y = Math.floor(theme.y - theme.height / 4);
    const cardPixel = async () => pixelAt(page, await page.screenshot(), x, y);
    const placeholder = await cardPixel();
    themeGate.resolve();
    await uiControl(page, landingControl('Artwork credits for Theme'));
    assert.notDeepEqual(await cardPixel(), placeholder, 'Artwork should replace the placeholder');
    assert.deepEqual(await uiControl(page, landingControl('browse-Theme')), theme, 'Loading should not move cards');

    const motionRequest = page.waitForRequest(motionAsset, { timeout: 4000 });
    await page.mouse.move(180, 350);
    await page.mouse.wheel(0, 100_000);
    await motionRequest;
    await clickControl(page, landingControl('browse-Artwork motion'));
    await uiControl(page, landingControl('value-Animated'));
    assert.deepEqual(errors, []);
  } finally {
    themeGate.resolve();
    motionGate.resolve();
  }
});

scenario('landing offers specific filter values for Type, Completion and Artwork motion', async (t) => {
  await buildCompactFixture();
  const { page, errors, origin } = await openGamePage(t, { viewport: { width: 1320, height: 900 } });
  await page.goto(`${origin}${compactPuzzlePath}?landing`);
  const landingControl = (name) => ({ sceneKey: 'Landing', name });
  await uiControl(page, landingControl('browse-All'));
  const categories = await page.evaluate(() => window.puzzleLandingScene.children.list
    .find(({ type }) => type === 'rexScrollablePanel').getAllChildren()
    .filter(({ name }) => name.startsWith('browse-'))
    .map((card) => ({ label: card.name.slice(7), artwork: Boolean(card.getElement('artwork')) })));
  assert.deepEqual(categories.map(({ label }) => label), ['All', 'Theme', 'Artist', 'Type', 'Completion', 'Artwork motion']);
  assert.deepEqual(categories.filter(({ artwork }) => !artwork).map(({ label }) => label), ['All']);
  const typeCard = await uiControl(page, landingControl('browse-Type'));
  await waitForLandingArtwork(page, 'browse-Type');
  const screenshot = PNG.sync.read(await page.screenshot({ clip: {
    x: Math.ceil(typeCard.x - typeCard.width / 2), y: Math.ceil(typeCard.y - typeCard.height / 2),
    width: Math.floor(typeCard.width), height: Math.floor(typeCard.height),
  } }));
  assert.ok(screenshot.data.includes(Buffer.from([248, 246, 240, 255])), 'Transparent art should have an off-white backing');
  const cases = [
    ['Type', ['Flat Illustration', 'Parallax', 'Procedural'], 'Parallax', { types: ['Parallax'] }],
    ['Completion', ['Completed', 'In progress', 'Never completed'], 'In progress', { completion: 'In progress' }],
    ['Artwork motion', ['Static', 'Animated'], 'Animated', { motion: 'Animated' }],
  ];
  for (const [category, values, choice, filter] of cases) {
    await clickControl(page, landingControl(`browse-${category}`));
    await uiControl(page, landingControl(`value-${choice}`));
    const available = await page.evaluate(() => {
      const scene = window.puzzleLandingScene;
      const panel = scene.children.list.find(({ type }) => type === 'rexScrollablePanel');
      return {
        heading: scene.children.getByName('browse-heading').text,
        values: panel.getAllChildren().filter(({ name }) => name.startsWith('value-'))
          .map((card) => ({ label: card.name.slice(6), artwork: Boolean(card.getElement('artwork')) })),
      };
    });
    assert.equal(available.heading, category);
    assert.deepEqual(available.values.map(({ label }) => label), values);
    assert.deepEqual(available.values.filter(({ artwork }) => !artwork), [], `All ${category} values should have artwork`);
    await clickControl(page, landingControl(`value-${choice}`));
    await waitForPicker(page);
    assert.deepEqual(await page.evaluate(() => window.puzzlePickerScene.filters), {
      themes: [], artists: [], types: [], completion: 'All', motion: 'All', ...filter,
    });
    await pressHeader(page, 'Back to browse');
    await clickControl(page, landingControl('Back to filter categories'));
  }
  assert.deepEqual(errors, []);
});

scenario('landing card artwork credits open separately from touch navigation', async (t) => {
  await buildCompactFixture();
  const { page, errors, origin } = await openGamePage(t, {
    viewport: { width: 640, height: 600 }, hasTouch: true, isMobile: true,
  });
  const artworkRequests = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('.webp')) artworkRequests.push(path);
  });
  await page.goto(`${origin}${compactPuzzlePath}?landing`);
  const landingControl = (name) => ({ sceneKey: 'Landing', name });
  const credits = landingControl('Artwork credits for Theme');
  const { x, y } = await uiControl(page, credits);
  const card = await uiControl(page, landingControl('browse-Theme'));
  assert.ok(x > card.x && y > card.y, 'Credits should be in the lower right');
  const labels = await page.evaluate(() => {
    const { children } = window.puzzleLandingScene;
    const controls = children.list.find(({ type }) => type === 'rexScrollablePanel').getAllChildren();
    const caption = (name) => controls.find((control) => control.name === name).getElement('text');
    const theme = caption('browse-Theme');
    const all = caption('browse-All');
    const dots = controls.find(({ name }) => name === 'Artwork credits for Theme');
    return {
      textBounds: [theme, all, dots].map((label) => {
        const { x, y, width, height } = label.getElement('text').getBounds();
        return { x, y, width, height };
      }),
      sameHeight: theme.height === dots.height,
    };
  });
  assert.equal(labels.sameHeight, true);
  const image = await page.screenshot();
  const screenshot = PNG.sync.read(image);
  const renderedWhiteText = labels.textBounds.map(({ x, y, width, height }) => {
    for (let row = Math.floor(y); row < Math.ceil(y + height); row += 1) {
      for (let column = Math.floor(x); column < Math.ceil(x + width); column += 1) {
        const index = (row * screenshot.width + column) * 4;
        const [red, green, blue] = screenshot.data.subarray(index, index + 3);
        if (red === 255 && green === 255 && blue === 255) return true;
      }
    }
    return false;
  });
  assert.deepEqual(renderedWhiteText, [true, true, true], 'Theme, All, and the credits dots should render white');
  const left = Math.ceil(card.x - card.width / 2);
  const top = Math.ceil(card.y - card.height / 2);
  assert.deepEqual(await pixelAt(page, image, left, top), await pixelAt(page, image, left - 3, top),
    'Artwork should not show outside the rounded corner');
  const interior = await Promise.all([0.15, 0.35, 0.65].map((fraction) =>
    pixelAt(page, image, Math.floor(left + card.width * fraction), top + 20)));
  assert.ok(new Set(interior.map(String)).size > 1, 'The artwork should be visible across the card');

  // The Theme artwork is a flat color here, right up to the bottom edge.
  const bottom = Math.floor(card.y + card.height / 2) - 1;
  const artworkX = Math.floor(left + card.width * 0.15);
  const lastRow = await pixelAt(page, image, artworkX, bottom);
  const artworkColor = await pixelAt(page, image, artworkX, bottom - 2);
  assert.ok(lastRow.every((channel, index) => Math.abs(channel - artworkColor[index]) <= 8),
    `Artwork should reach the last row without a pale stripe: ${lastRow} vs ${artworkColor}`);

  const { dispatch, moveFinger } = await touchController(page);
  await moveFinger(x, y, x, y - 50, 'touchEnd', 120);
  const state = await page.evaluate(() => {
    const { list } = window.puzzleLandingScene.children;
    return {
      offset: list.find(({ type }) => type === 'rexScrollablePanel').childOY,
      hasDialog: list.some(({ type }) => type === 'rexDialog'),
    };
  });
  assert.ok(state.offset < 0, 'Swiping from the credits button should scroll the cards');
  assert.equal(state.hasDialog, false);

  assert.ok(!artworkRequests.some((path) => path.includes('theme-banner')), 'The larger file should not load with the card');
  const [bannerResponse] = await Promise.all([
    page.waitForResponse((response) => response.url().includes('theme-banner') && response.ok(), { timeout: 4000 }),
    clickControl(page, credits, true),
  ]);
  await uiControl(page, { sceneKey: 'Landing', text: 'Close', action: true });
  const banner = await page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  }, bannerResponse.url());
  assert.ok(Math.min(banner.width, banner.height) > 396 && Math.min(banner.width, banner.height) <= 2000);
  const details = await page.evaluate(() => {
    const scene = window.puzzleLandingScene;
    const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
    const header = dialog.getElement('title');
    const body = dialog.getElement('content');
    const artwork = header?.getElement('artwork');
    const labels = body.getAllChildren().filter(({ type }) => type === 'Text');
    const headingStyles = labels.filter(({ text }) => text === 'Artwork credits' || text === 'License')
      .map(({ style }) => [style.fontFamily, style.fontSize, style.fontStyle, style.color]);
    return {
      heading: scene.children.getByName('browse-heading').text,
      bannerType: artwork?.type,
      bannerBounds: artwork?.getBounds(),
      dialogBounds: dialog.getBounds(),
      texts: labels.map(({ text }) => text),
      headingStyles,
      hasAllCredits: Boolean(scene.children.getByName('Artwork credits for All')),
    };
  });
  assert.equal(details.heading, 'Jigsaws', 'The ellipsis must not open the filter category');
  assert.equal(details.bannerType, 'Image');
  assert.equal(details.bannerBounds.x, details.dialogBounds.x);
  assert.equal(details.bannerBounds.y, details.dialogBounds.y);
  assert.equal(details.bannerBounds.width, details.dialogBounds.width);
  const artist = 'Wildan Kurniawan';
  const artistUrl = 'https://unsplash.com/@dankudraw/illustrations';
  const sourceUrl = 'https://unsplash.com/illustrations/a-multicolored-abstract-background-with-circles-fKdoeUJBh_o';
  const licenseUrl = 'https://unsplash.com/plus/license';
  assert.deepEqual(details.texts.slice(1), ['Artwork credits', artist, 'Source', 'License', 'Unsplash+']);
  assert.deepEqual(details.headingStyles[0].slice(0, 3), ['system-ui', '17px', 'bold']);
  assert.deepEqual(details.headingStyles[0], details.headingStyles[1]);
  assert.equal(details.hasAllCredits, false);
  const link = await uiControl(page, { sceneKey: 'Landing', text: artist });
  await page.evaluate(() => {
    window.creditOpenAttempts = 0;
    const open = window.open;
    window.open = () => { window.creditOpenAttempts++; return null; };
    window.restoreCreditOpening = () => { window.open = open; };
  });
  await dispatch('touchStart', [link.x, link.y]);
  await dispatch('touchCancel');
  await moveFinger(link.x, link.y, link.x + 35, link.y);
  assert.equal(await page.evaluate(() => {
    window.restoreCreditOpening();
    return window.creditOpenAttempts;
  }), 0, 'Cancelling or swiping from a credit should not open it');
  await assertCreditOpensNewTab(page, 'Landing', artistUrl, { text: artist, touch: true });
  await assertCreditOpensNewTab(page, 'Landing', sourceUrl, { text: 'Source', touch: true });
  await assertCreditOpensNewTab(page, 'Landing', licenseUrl, { text: 'Unsplash+', touch: true });

  await clickControl(page, { sceneKey: 'Landing', text: 'Close', action: true }, true);
  await waitForDialogClosed(page, 'Landing');
  await clickControl(page, landingControl('browse-Theme'), true);
  await page.waitForFunction(() => window.puzzleLandingScene.children.getByName('browse-heading')?.text === 'Theme');
  assert.deepEqual(errors, []);
});

scenario('The landing title uses the puzzle-piece four inline on phone and desktop', async (t) => {
  await buildCompactFixture();
  const { page, errors, origin } = await openGamePage(t, { viewport: { width: 320, height: 600 } });
  await page.goto(`${origin}${compactPuzzlePath}?landing`);
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 600 });
    await page.waitForFunction((width) => window.puzzleLandingScene?.scale.gameSize.width === width
      && window.puzzleLandingScene.children.getByName('browse-heading-four')?.x > 0, width);
    const heading = await page.evaluate(() => {
      const { children } = window.puzzleLandingScene;
      const title = children.getByName('browse-heading');
      const four = children.getByName('browse-heading-four');
      const suffix = children.getByName('browse-heading-suffix');
      return {
        labels: [title.text, suffix.text], texture: four.texture.key, alpha: four.alpha,
        title: title.getBounds(), four: four.getBounds(), suffix: suffix.getBounds(),
      };
    });
    assert.deepEqual(heading.labels, ['Jigsaws', 'My Wife']);
    assert.equal(heading.texture, 'jigsaws-4-my-wife-logo');
    assert.equal(heading.alpha, 1);
    assert.ok(heading.title.x + heading.title.width < heading.four.x);
    assert.ok(heading.four.x + heading.four.width < heading.suffix.x);
    const right = heading.suffix.x + heading.suffix.width;
    assert.ok(heading.title.x > 0 && right < width);
    assert.ok(Math.abs(heading.title.x + right - width) < 1, 'The whole title should be centered');
    assert.ok(heading.four.y >= heading.title.y && heading.four.y + heading.four.height <= heading.title.y + heading.title.height);
  }
  await clickControl(page, { sceneKey: 'Landing', name: 'browse-Theme' });
  await page.waitForFunction(() => window.puzzleLandingScene.children.getByName('browse-heading')?.text === 'Theme');
  assert.equal(await page.evaluate(() => Boolean(window.puzzleLandingScene.children.getByName('browse-heading-four'))), false);
  assert.deepEqual(errors, []);
});

scenario('Artist cards fill with previews from their own puzzles, without loading gameplay artwork', async (t) => {
  await buildCompactFixture();
  const { page, errors, origin } = await openGamePage(t, { viewport: { width: 1320, height: 1400 } });
  await page.goto(`${origin}${compactPuzzlePath}?landing`);
  const landingControl = (name) => ({ sceneKey: 'Landing', name });
  const artwork = () => page.evaluate(() => {
    const scene = window.puzzleLandingScene;
    const panel = scene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const cards = panel.getAllChildren();
    const previewFor = (artist) => {
      const card = cards.find(({ name }) => name === `value-${artist}`);
      const preview = card.getElement('artwork');
      const caption = card.getElement('text');
      const backing = caption.getElement('background');
      return {
        texture: preview?.texture.key,
        label: caption.getElement('text').text,
        hasRoundedCaption: backing.radius > 0 && backing.fillAlpha > 0 && backing.fillAlpha < 1,
        fillsCard: Boolean(preview) && preview.x === card.x && preview.y === card.y
          && Math.abs(preview.displayWidth - card.width) < 1 && Math.abs(preview.displayHeight - card.height) < 1,
      };
    };
    return {
      image: previewFor('Kyunghee Yim'), drawn: previewFor('Me'),
      loaded: scene.textures.getTextureKeys().filter((key) => /^(adrift-in-dreams|snowman-and-baubles)/.test(key)),
      sourceStarted: Boolean(window.puzzleArtworkScene),
    };
  });
  await clickControl(page, landingControl('browse-Artist'));
  await waitForLandingArtwork(page, 'value-Kyunghee Yim', 'value-Me');
  const artistBounds = (artist) => page.evaluate((name) => window.puzzleLandingScene.children.list
    .find(({ type }) => type === 'rexScrollablePanel').getAllChildren()
    .find((card) => card.name === `value-${name}`).getBounds(), artist);
  const screenshot = await page.screenshot();
  for (const artist of ['Kyunghee Yim', 'Me']) {
    const bounds = await artistBounds(artist);
    const left = Math.ceil(bounds.x);
    const right = Math.floor(bounds.x + bounds.width) - 1;
    const top = Math.ceil(bounds.y);
    const bottom = Math.floor(bounds.y + bounds.height) - 1;
    for (const y of [top, bottom]) {
      const outside = await pixelAt(page, screenshot, left - 3, y);
      for (const x of [left, right]) {
        assert.deepEqual(await pixelAt(page, screenshot, x, y), outside, 'Artwork stays inside the rounded card');
      }
    }
    const interiorColors = new Set();
    for (const xFraction of [0.2, 0.5, 0.8]) {
      for (const yFraction of [0.2, 0.8]) {
        const x = Math.floor(bounds.x + bounds.width * xFraction);
        const y = Math.floor(bounds.y + bounds.height * yFraction);
        interiorColors.add((await pixelAt(page, screenshot, x, y)).join(','));
      }
    }
    assert.ok(interiorColors.size > 1, `${artist}'s artwork is visible behind the caption`);
  }
  const desktop = await artwork();
  assert.equal(desktop.loaded.length, 1);
  assert.ok(['adrift-in-dreams-preview', 'snowman-and-baubles-preview'].includes(desktop.loaded[0]));
  assert.equal(desktop.image.label, 'Kyunghee Yim');
  assert.ok(desktop.image.fillsCard && desktop.drawn.fillsCard);
  assert.ok(desktop.image.hasRoundedCaption && desktop.drawn.hasRoundedCaption);
  assert.equal(desktop.sourceStarted, false);

  await page.setViewportSize({ width: 300, height: 1400 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 300);
  assert.deepEqual(await artwork(), desktop);
  assert.deepEqual(errors, []);
});

scenario('Theme cards fill with puzzle previews from their own themes', async (t) => {
  await buildCompactFixture();
  const { page, errors, origin } = await openGamePage(t, { viewport: { width: 1320, height: 900 } });
  await page.goto(`${origin}${compactPuzzlePath}?landing&themePreviews`);
  await clickControl(page, { sceneKey: 'Landing', name: 'browse-Theme' });
  await waitForLandingArtwork(page, 'value-Christmas');

  const result = await page.evaluate(() => {
    const scene = window.puzzleLandingScene;
    const panel = scene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const cards = panel.getAllChildren().filter(({ name }) => name.startsWith('value-'));
    const christmas = cards.find(({ name }) => name === 'value-Christmas');
    const caption = christmas.getElement('text');
    const previewKeys = new Set(window.christmasPreviewKeys);
    const artworkKeys = new Set([...previewKeys].map((key) => key.replace(/-preview$/, '')));
    const loadedKeys = scene.textures.getTextureKeys();
    return {
      cardsWithoutArtwork: cards.filter((card) => !card.getElement('artwork')).map(({ name }) => name),
      allArtworkFillsCards: cards.every((card) => {
        const artwork = card.getElement('artwork');
        return artwork && Math.abs(artwork.displayWidth - card.width) < 1
          && Math.abs(artwork.displayHeight - card.height) < 1;
      }),
      roundedCaption: caption.getElement?.('background')?.radius > 0,
      loadedPreviews: loadedKeys.filter((key) => previewKeys.has(key)),
      loadedArtwork: loadedKeys.filter((key) => artworkKeys.has(key)),
      sourceStarted: Boolean(window.puzzleArtworkScene),
    };
  });
  assert.deepEqual(result.cardsWithoutArtwork, []);
  assert.ok(result.allArtworkFillsCards && result.roundedCaption);
  assert.equal(result.loadedPreviews.length, 1);
  assert.deepEqual(result.loadedArtwork, []);
  assert.equal(result.sourceStarted, false);
  assert.deepEqual(errors, []);
});

scenario('Artist opens a filtered picker and the Filters dialog can add another artist', async (t) => {
  await buildCompactFixture();
  const { page, waitForText, errors, origin } = await openGamePage(t, { viewport: { width: 1320, height: 900 }, hasTouch: true });
  await page.goto(`${origin}${compactPuzzlePath}?landing`);
  const landingControl = (name) => ({ sceneKey: 'Landing', name });
  await clickControl(page, landingControl('browse-Artist'), true);
  await waitForText('Artist');
  await clickControl(page, landingControl('value-Craftpix'), true);
  await waitForFilterCount(page, 1);

  const craftpixTitles = await allPickerResultTitles(page);
  assert.ok(craftpixTitles.includes('Afterglow'));
  assert.ok(!craftpixTitles.includes('Adrift in Dreams'));

  await pressHeader(page, 'Filters', true);
  await waitForText('Theme');
  const artistSection = await page.evaluate(() => window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexDialog')
    .getAllChildren().filter(({ type, text }) => type === 'Text' && ['Theme', 'Artist', 'Type'].includes(text)).map(({ text }) => text));
  assert.deepEqual(artistSection, ['Theme', 'Artist', 'Type']);
  await clickControl(page, { text: 'Kyunghee Yim' }, true);
  await pressAction(page, 'Apply', true);
  await waitForFilterCount(page, 2);
  assert.deepEqual(new Set(await allPickerResultTitles(page)), new Set([...craftpixTitles, 'Adrift in Dreams', 'Snowman and Baubles']));

  await pressHeader(page, 'Back to browse', true);
  await uiControl(page, landingControl('value-Craftpix'));
  assert.deepEqual(errors, []);
});

scenario('picker preview sizes reflow the cards, persist and stay centered on touch screens', async (t) => {
  const { page, waitForText, errors } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  });
  assert.ok(!await page.evaluate(() => window.paintedText.includes('Select a Puzzle')));

  const pickerLayout = () => page.evaluate(() => {
    const { children } = window.puzzlePickerScene;
    const panel = children.list.find(({ type }) => type === 'rexScrollablePanel');
    const grid = panel.getElement('panel.cards');
    const cards = grid.getChildren();
    const [card] = cards;
    const options = children.list.filter(({ name }) => name.startsWith('preview-size-')).map((tile) => {
      return {
        size: tile.name.slice('preview-size-'.length), x: tile.x, y: tile.y,
        selected: tile.getElement('background').lineWidth === 2,
        icon: Boolean(tile.getElement('icon')), text: Boolean(tile.getElement('text')),
      };
    });
    const [title] = card.getChildren().filter(({ type }) => type === 'Text');
    const rowMiddle = card.y + card.height / 2;
    const columns = cards.filter(({ y, height }) => y <= rowMiddle && y + height > rowMiddle).length;
    return {
      options, columns, width: card.width, height: card.height, panelTop: panel.y,
      titleStyle: title.style.fontStyle,
    };
  });
  const assertSelection = (layout, size) => {
    assert.deepEqual(layout.options.filter(({ selected }) => selected).map((option) => option.size), [size]);
  };
  const full = await pickerLayout();
  assert.deepEqual(full.options.map(({ size }) => size), ['Compact', 'Full']);
  assertSelection(full, 'Full');
  assert.ok(full.options.every(({ icon, text }) => icon && !text));
  assert.ok(Math.abs((full.options[0].x + full.options[1].x) / 2 - 660) <= 1);
  assert.equal(full.columns, 2);
  assert.equal(full.width, 560);
  assert.equal(full.titleStyle, 'bold');

  await page.mouse.click(full.options[0].x, full.options[0].y);
  const compact = await pickerLayout();
  assertSelection(compact, 'Compact');
  assert.equal(compact.columns, 5);
  assert.equal(compact.width, 200);
  assert.equal(compact.titleStyle, 'bold');
  assert.ok(compact.height < full.height);

  await page.reload();
  await waitForPicker(page);
  assert.deepEqual(await pickerLayout(), compact);

  const save = await readSave(page);
  const previous = { ...save, version: 11, settings: { ...save.settings, pickerPreviewSize: 'Medium' } };
  await page.evaluate((value) => localStorage.setItem('live-jigsaw.save', JSON.stringify(value)), previous);
  await page.reload();
  await waitForPicker(page);
  assert.deepEqual(await pickerLayout(), compact);
  assert.deepEqual(await readSave(page), save);

  await page.setViewportSize({ width: 375, height: 640 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 375);
  const portrait = await pickerLayout();
  assertSelection(portrait, 'Compact');
  assert.equal(portrait.width, 148);
  assert.equal(portrait.columns, 2);
  assert.ok(Math.abs((portrait.options[0].x + portrait.options[1].x) / 2 - 375 / 2) <= 1);
  assert.ok(portrait.options.every(({ x, y }) => x > 0 && x < 375 && y < portrait.panelTop));
  await page.touchscreen.tap(portrait.options[1].x, portrait.options[1].y);
  const portraitFull = await pickerLayout();
  assertSelection(portraitFull, 'Full');
  assert.ok(portraitFull.width > portrait.width);
  await page.reload();
  await waitForPicker(page);
  assert.deepEqual(await pickerLayout(), portraitFull);
  await page.touchscreen.tap(175, portraitFull.panelTop + 70);
  await waitForText('Piece count');
  assert.deepEqual(errors, []);
});

scenario('picker header controls receive mouse and touch input over clipped cards', async (t) => {
  const { page, waitForText, errors } = await openPuzzle(t, { viewport: { width: 375, height: 640 }, hasTouch: true });
  const filters = await uiControl(page, { sceneKey: 'SelectPuzzle', name: 'Filters' });
  const settings = await uiControl(page, { sceneKey: 'SelectPuzzle', name: 'Settings' });
  await page.mouse.move(filters.x, 300);
  await page.mouse.wheel(0, 160);
  await page.waitForFunction((controls) => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const cards = panel.getElement('panel.cards').getChildren();
    return controls.every(({ x, y }) => y < panel.y && cards.some((card) => card.getChildren()
      .some((child) => child.input && child.getBounds().contains(x, y))));
  }, [filters, settings], { timeout: 4000 });

  await pressHeader(page, 'Filters');
  await uiControl(page, { text: 'Apply', action: true });
  await page.keyboard.press('Escape');
  await waitForDialogClosed(page, 'SelectPuzzle');

  await openGameSettings(page, true);
  await pressSetting(page, 'Done', true);
  await waitForDialogClosed(page, 'Settings');

  await page.touchscreen.tap(filters.x, 180);
  await waitForText('Piece count');
  assert.deepEqual(errors, []);
});

scenario('the touch picker stays usable while the viewport width changes', async (t) => {
  const { page, waitForText, errors } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const { moveFinger } = await touchController(page);
  await moveFinger(350, 550, 350, 240);

  const resize = async (width) => {
    await page.setViewportSize({ width, height: 780 });
    await page.waitForFunction((width) => document.querySelector('canvas').width === width, width);
    assert.deepEqual(errors, [], `Resizing the touch viewport to ${width}px should not throw`);
  };
  const widths = [1319, 1299, 1255, 1240, 1201, 1024, 801, 680, 559, 480, 390, 320, 280, 560, 760, 1241, 1320];
  for (const width of widths) await resize(width);

  await pressHeader(page, 'Filters', true);
  await waitForText('Type');
  for (const width of widths) await resize(width);
  await page.keyboard.press('Escape');
  await waitForDialogClosed(page, 'SelectPuzzle');

  await openGameSettings(page, true);
  await waitForText('Allow loose pieces on board');
  assert.deepEqual(errors, []);
});

scenario('a touch scrollbar survives a resize that leaves no thumb travel', async (t) => {
  const { page, waitForText, errors } = await openPuzzle(t, {
    viewport: { width: 680, height: 200 }, hasTouch: true, isMobile: true,
  });
  const { dispatch } = await touchController(page);
  await dispatch('touchStart', [675, 155]);
  await dispatch('touchMove', [675, 177]);
  for (const height of [160, 142, 130, 122, 120, 116, 114, 112, 110, 106, 100]) {
    await page.setViewportSize({ width: 680, height });
    await page.waitForFunction((height) => document.querySelector('canvas').height === height, height);
    await dispatch('touchMove', [675, 101]);
    await dispatch('touchMove', [675, 106]);
    assert.deepEqual(errors, [], `Resizing during a scrollbar drag to ${height}px should not throw`);
  }
  await dispatch('touchEnd');
  await page.setViewportSize({ width: 680, height: 780 });
  await page.waitForFunction(() => document.querySelector('canvas').height === 780);
  await openGameSettings(page, true);
  await waitForText('Allow loose pieces on board');
  assert.deepEqual(errors, []);
});

scenario('picker scrollbar sync does not feed changes back into the panel', async (t) => {
  const { page, errors } = await openCompactPuzzle(t, {
    viewport: { width: 680, height: 780 }, hasTouch: true, isMobile: true,
  });
  await page.setViewportSize({ width: 559, height: 780 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 559);

  const result = await page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const { slider, scroller } = panel.childrenMap;
    let scrollEvents = 0;
    panel.on('scroll', () => scrollEvents++);

    panel.setChildOY(panel.bottomChildOY / 2);
    const eventsAfterSync = scrollEvents;
    slider.setValue(NaN);
    scroller.setValue(NaN);
    const valueAfterInvalidInput = {
      panel: panel.t, slider: slider.value, scroller: scroller.value / panel.bottomChildOY,
    };

    slider.setValue(0.75);
    const valueAfterSliderInput = panel.t;
    scroller.setValue(panel.bottomChildOY / 4);
    return { eventsAfterSync, valueAfterInvalidInput, valueAfterSliderInput, finalValue: panel.t, scrollEvents };
  });
  assert.deepEqual(result, {
    eventsAfterSync: 0, valueAfterInvalidInput: { panel: 0.5, slider: 0.5, scroller: 0.5 },
    valueAfterSliderInput: 0.75, finalValue: 0.25, scrollEvents: 2,
  });
  assert.deepEqual(errors, []);
});

scenario('the picker shows newest puzzles first and only loads nearby previews', async (t) => {
  const { page, canvas, waitForText, errors, origin } = await openGamePage(t, {
    viewport: { width: 768, height: 1024 },
    reducedMotion: 'reduce',
  });
  const gameScript = /\/assets\/index-[\w-]+\.js$/;
  const rasterAsset = /\/assets\/[^/]+-[\w-]+\.(?:png|jpe?g|webp)$/;
  const previewAsset = /\/assets\/(?:[^/]+-)?preview-[\w-]+\.(?:png|jpe?g|webp)$/;
  const landingAsset = /\/assets\/(?:theme|artist|type|completion|motion)-card-[\w-]+\.webp$/;
  const requestedArtwork = [];
  const requestedPreviews = [];
  const scriptGate = Promise.withResolvers();
  const previewGate = Promise.withResolvers();
  page.on('request', (request) => {
    if (rasterAsset.test(request.url()) && !previewAsset.test(request.url()) && !landingAsset.test(request.url())) {
      requestedArtwork.push(request.url());
    }
  });
  await page.route(gameScript, async (route) => {
    await scriptGate.promise;
    await route.continue();
  }, { times: 1 });
  await page.route(previewAsset, async (route) => {
    requestedPreviews.push(route.request().url());
    await previewGate.promise;
    await route.continue();
  });

  const status = page.getByRole('status');
  await page.addInitScript((version) => {
    localStorage.setItem('live-jigsaw.save', JSON.stringify({ version, settings: { settingsWizardCompleted: true } }));
  }, saveVersion);
  try {
    await page.goto(origin, { waitUntil: 'commit' });
    await status.waitFor({ state: 'visible' });
    assert.equal(await page.title(), 'Jigsaws 4 My Wife');
    assert.equal(await page.getByRole('main', { name: 'Jigsaws 4 My Wife' }).count(), 1);
    assert.equal(await status.textContent().then((text) => text.trim()), 'Loading Jigsaws 4 My Wife…');
    assert.equal(await status.evaluate((element) => getComputedStyle(element).backgroundColor), 'rgb(0, 0, 0)');
    assert.equal(await canvas.count(), 0);

    const spinner = status.locator('svg[aria-hidden="true"]');
    const outline = spinner.locator('use[href="#logo-spinner-outline"]:not(.logo-spinner-pulse)');
    const pulse = spinner.locator('.logo-spinner-pulse[href="#logo-spinner-outline"]');
    assert.equal(await outline.evaluate((element) => getComputedStyle(element).fill), 'none');
    assert.equal(await outline.isVisible(), true);
    assert.equal(await pulse.isVisible(), false);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.equal(await pulse.isVisible(), true);
    const offsets = await pulse.evaluate((element) => {
      const [animation] = element.getAnimations();
      animation.pause();
      return [0, 700].map((time) => {
        animation.currentTime = time;
        return parseFloat(getComputedStyle(element).strokeDashoffset);
      });
    });
    assert.deepEqual(offsets, [0, -50]);

    const firstCardRequested = page.waitForRequest(previewAsset, { timeout: 4000 });
    scriptGate.resolve();
    await status.waitFor({ state: 'detached', timeout: 4000 });
    await waitForText('Jigsaws');
    assert.deepEqual(requestedPreviews, [], 'The landing page should not load picker previews');
    await page.mouse.click(210, 220); // All themes
    await firstCardRequested;
    assert.deepEqual(requestedArtwork, [], 'The picker must not request gameplay artwork');
    const placeholder = [48, 69, 63, 255];
    const topPreview = async () => pixelAt(page, await canvas.screenshot(), 380, 220);
    assert.deepEqual(await topPreview(), placeholder, 'A pending preview should leave the card in place');
    assert.ok(requestedPreviews.length >= 3 && requestedPreviews.length <= 4,
      `Expected only previews near the top, got ${requestedPreviews.length}`);
    previewGate.resolve();
    let artwork = await topPreview();
    for (let frame = 0; frame < 30 && artwork.every((channel, i) => channel === placeholder[i]); frame++) {
      artwork = await topPreview();
    }
    assert.notDeepEqual(artwork, placeholder, 'The preview should appear in the same card when it loads');
    const expectPuzzleAt = async (y, title, countLabel = 'Piece count') => {
      await page.evaluate(() => { window.paintedText = []; });
      await page.mouse.click(380, y);
      await waitForText(countLabel);
      await waitForText(title);
      await page.keyboard.press('Escape');
    };
    await expectPuzzleAt(220, 'Vintage Christmas Baubles', 'Target piece count');
    await page.mouse.move(380, 400);
    await page.mouse.wheel(0, 100_000);
    await canvas.screenshot();
    await expectPuzzleAt(780, 'Windmill');
    await page.mouse.wheel(0, -100_000);
    assert.deepEqual(await topPreview(), artwork);
    assert.equal(new Set(requestedPreviews).size, requestedPreviews.length, 'Revisited cards should reuse their preview');
    assert.deepEqual(requestedArtwork, [], 'Opening options and scrolling must not load gameplay artwork');
    assert.deepEqual(errors, []);
  } finally {
    scriptGate.resolve();
    previewGate.resolve();
  }
});

scenario('the desktop saving overlay reuses the startup logo pulse', async (t) => {
  const { page, origin, errors, waitForText } = await openGamePage(t, { reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    window.desktopGame = { onClosing(callback) { window.triggerDesktopClosing = callback; } };
  });
  await page.goto(origin);
  await page.locator('#startup-loading').waitFor({ state: 'detached' });
  await waitForText('Welcome');
  await page.evaluate(() => window.triggerDesktopClosing());
  const status = page.locator('#desktop-closing').getByRole('status');
  await status.filter({ hasText: 'Saving progress…' }).waitFor();
  const spinner = status.locator('svg.desktop-closing-spinner[aria-hidden="true"]');
  const outline = spinner.locator('use[href="#logo-spinner-outline"]:not(.logo-spinner-pulse)');
  const pulse = spinner.locator('.logo-spinner-pulse[href="#logo-spinner-outline"]');
  assert.equal(await outline.isVisible(), true);
  assert.equal(await pulse.isVisible(), false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.equal(await pulse.isVisible(), true);
  assert.equal(await pulse.evaluate((element) => getComputedStyle(element).animationName), 'logo-trace');
  assert.deepEqual(errors, []);
});

async function openCatalogueCapture(t) {
  catalogueCaptureBuild ??= build({
    base: '/parallax-fixture/',
    logLevel: 'warn',
    build: {
      outDir: 'dist/parallax-fixture',
      rollupOptions: { input: 'tests/fixtures/parallax-catalog.html' },
    },
  });
  await catalogueCaptureBuild;
  const { page, errors, origin } = await openGamePage(t, { viewport: { width: 320, height: 240 } });
  await page.goto(`${origin}/parallax-fixture/tests/fixtures/parallax-catalog.html`);
  await page.waitForFunction(() => window.catalogueSmoke, undefined, { timeout: 8000 });
  const catalogue = await page.evaluate(() => window.catalogueSmoke.catalogue);
  return { page, errors, catalogue };
}

async function assertArtworkCapture(page, { key, title }, checkMotion = false) {
  const { firstFrame, laterFrame, stopped, released } = await page.evaluate(async ({ key, title, checkMotion }) => {
    try {
      return await window.catalogueSmoke.capture(key, checkMotion);
    } catch (error) {
      throw new Error(`${title} (${key}): ${error.message}`);
    }
  }, { key, title, checkMotion });

  const colors = new Set();
  let opaquePixels = 0;
  for (let pixel = 0; pixel < firstFrame.length; pixel += 4) {
    const [red, green, blue, alpha] = firstFrame.slice(pixel, pixel + 4);
    if (alpha < 250) continue;
    opaquePixels++;
    colors.add((red << 16) | (green << 8) | blue);
  }
  assert.ok(opaquePixels >= 0.95 * firstFrame.length / 4 && colors.size >= 8,
    `${title} should fill the first capture with artwork (got ${opaquePixels} opaque pixels and ${colors.size} colors)`);
  if (checkMotion) {
    assert.ok(laterFrame.some((channel, i) => i % 4 !== 3 && Math.abs(channel - firstFrame[i]) > 4),
      `${title} artwork should move between captures`);
  }
  assert.ok(stopped && released, `${title} should stop and release the capture before the next source loads`);
}

scenario('all 40 new Parallax puzzles capture a first frame and representative artwork moves', async (t) => {
  const { page, errors, catalogue } = await openCatalogueCapture(t);
  const first = catalogue.findIndex(({ key }) => key === 'Palmshore');
  const last = catalogue.findIndex(({ key }) => key === 'NeonCircuit');
  assert.ok(first >= 0 && last >= first, 'The catalogue should include the Palmshore–Neon Circuit batch');
  const batch = catalogue.slice(first, last + 1);
  assert.equal(batch.length, 40);
  assert.equal(new Set(batch.map(({ key }) => key)).size, batch.length, 'The batch should have unique scene keys');
  const motionSamples = new Set([0, Math.floor(batch.length / 2), batch.length - 1]);

  for (const [index, source] of batch.entries()) {
    const { title, type, motion } = source;
    assert.equal(type, 'Parallax', title);
    assert.equal(motion, 'Animated', title);
    await assertArtworkCapture(page, source, motionSamples.has(index));
  }
  assert.deepEqual(errors, []);
}, 90_000);

scenario('all 27 new Unsplash puzzles capture a first frame and have artwork credits', async (t) => {
  const { page, errors, catalogue } = await openCatalogueCapture(t);
  const first = catalogue.findIndex(({ key }) => key === 'PastriesAndCoffee');
  const last = catalogue.findIndex(({ key }) => key === 'AmongTheEvergreens');
  assert.ok(first >= 0 && last >= first, 'The catalogue should include the Pastries and Coffee–Among the Evergreens batch');
  const batch = catalogue.slice(first, last + 1);
  assert.equal(batch.length, 27);
  assert.equal(new Set(catalogue.map(({ key }) => key)).size, catalogue.length, 'Scene keys must be unique');

  for (const source of batch) {
    const { title, type, motion, attribution } = source;
    assert.equal(type, 'Flat Illustration', title);
    assert.equal(motion, 'Static', title);
    assert.ok(attribution?.name?.trim(), `${title} should name the artist`);
    assert.match(attribution?.sourceUrl ?? '', /^https:\/\/unsplash\.com\/illustrations\/.+/, title);
    assert.match(attribution?.artistUrl ?? '', /^https:\/\/unsplash\.com\/@.+/, title);
    await assertArtworkCapture(page, source);
  }
  assert.deepEqual(errors, []);
}, 90_000);

scenario('the six new static illustrations capture opaque artwork and have clean credits', async (t) => {
  const { page, errors, catalogue } = await openCatalogueCapture(t);
  const artists = {
    ColorInMotion: 'Bessy Caleze',
    PaintedGeometry: 'Martin Sanchez',
    BlossomAtSunset: 'SERAFINA SEELY',
    StarlitHeart: 'Migrastar',
    AlpenglowReflections: 'the iop',
    BirdOfTheFalls: 'Getty Images',
  };

  for (const [key, artist] of Object.entries(artists)) {
    const source = catalogue.find((entry) => entry.key === key);
    assert.ok(source, `${key} should be in the catalogue`);
    assert.equal(source.type, 'Flat Illustration', key);
    assert.equal(source.motion, 'Static', key);
    assert.equal(source.attribution?.name, artist);
    assert.match(source.attribution.artistUrl, /^https:\/\/unsplash\.com\/@[^?#]+$/);
    assert.match(source.attribution.sourceUrl, /^https:\/\/unsplash\.com\/illustrations\/[^?#]+$/);
    await assertArtworkCapture(page, source);
  }
  assert.deepEqual(errors, []);
});

scenario('barsrsind static illustrations capture artwork and link to their own credits', async (t) => {
  const { page, errors, catalogue } = await openCatalogueCapture(t);
  const artworkIds = {
    SantaFaces: 'axoMxommjZA',
    AdventCalendar: 'nQ9KZuLm4-w',
    TealOrnament: 'Qy-fdulED48',
    MoonOverPines: 'vle7_GzWP-E',
  };

  for (const [key, artworkId] of Object.entries(artworkIds)) {
    const source = catalogue.find((entry) => entry.key === key);
    assert.ok(source, `${key} should be in the catalogue`);
    assert.equal(source.type, 'Flat Illustration', key);
    assert.equal(source.motion, 'Static', key);
    assert.equal(source.attribution?.name, 'barsrsind');
    assert.equal(source.attribution.artistUrl, 'https://unsplash.com/@barsrsind/illustrations');
    assert.ok(source.attribution.sourceUrl.endsWith(`-${artworkId}`), `${key} should link to its own artwork`);
    await assertArtworkCapture(page, source);
  }
  assert.deepEqual(errors, []);
});

scenario('Vintage Christmas Baubles captures artwork and credits permission by email', async (t) => {
  const { page, errors, catalogue } = await openCatalogueCapture(t);
  const source = catalogue.find(({ key }) => key === 'VintageChristmasBaubles');
  assert.ok(source, 'Vintage Christmas Baubles should be in the catalogue');
  assert.equal(source.type, 'Flat Illustration');
  assert.equal(source.motion, 'Static');
  assert.equal(source.attribution?.name, 'barsrsind');
  assert.equal(source.attribution.artistUrl, 'https://unsplash.com/@barsrsind/illustrations');
  assert.equal(source.attribution.description, 'Kindly supplied via email with permission to use in the game.');
  assert.equal(source.attribution.sourceUrl, undefined);
  assert.equal(source.attribution.license, undefined);
  await assertArtworkCapture(page, source);
  assert.deepEqual(errors, []);
});

scenario('Folk Art Christmas Tree links to Sara Oliveira and the artwork source from short labels', async (t) => {
  const { page, waitForText, errors } = await openPuzzle(t, { viewport: { width: 1320, height: 780 } },
    undefined, async (page) => {
      await page.addInitScript((version) => {
        localStorage.setItem('live-jigsaw.save', JSON.stringify({ version, rewards: { FolkArtChristmasTree: ['wood'] } }));
      }, saveVersion);
    });
  await pressHeader(page, 'Filters');
  await clickControl(page, { text: 'Christmas' });
  await pressAction(page, 'Apply');
  await waitForFilterCount(page, 1);

  const artist = await page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const card = panel.getElement('panel.cards').getChildren().find((card) => card.getChildren()
      .some(({ type, text }) => type === 'Text' && text === 'Folk Art Christmas Tree'));
    const button = card?.getChildren().find(({ name }) => name === 'picker-credits');
    if (!button) return;
    panel.setChildOY(panel.childOY + panel.getBounds().centerY - button.y, true);
    const { centerX: x, centerY: y } = button.getBounds();
    window.paintedText = [];
    return { x, y, text: button.text };
  });
  assert.ok(artist, 'Folk Art Christmas Tree should have a credits button in the Christmas results');
  assert.equal(artist.text, 'Sara Oliveira');
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.mouse.click(artist.x, artist.y);
  await waitForText('Artwork credits');
  await waitForText('Sara Oliveira');
  const sourceUrl = 'https://unsplash.com/illustrations/folk-art-christmas-tree-illustration-2Q4GUNelC5w';
  const credits = await page.evaluate(() => window.puzzlePickerScene.children.list
    .find(({ type }) => type === 'rexDialog').getElement('content').getAllChildren()
    .filter(({ type }) => type === 'Text').map(({ text }) => text));
  const licenseUrl = 'https://unsplash.com/plus/license';
  assert.deepEqual(credits.slice(credits.indexOf('Artwork credits')), [
    'Artwork credits', 'Sara Oliveira', 'Source', 'License', 'Unsplash+', 'Earned',
    'Wood', 'Clear this artwork for the first time.',
  ]);
  await assertCreditOpensNewTab(page, 'SelectPuzzle', sourceUrl, { text: 'Source' });
  await assertCreditOpensNewTab(page, 'SelectPuzzle', 'https://unsplash.com/@shireillustrations/illustrations', { text: 'Sara Oliveira' });
  await assertCreditOpensNewTab(page, 'SelectPuzzle', licenseUrl, { text: 'Unsplash+' });
  assert.deepEqual(errors, []);
});

scenario('the Flowers, Static, and Artist filters open Cherry Blossoms with an adaptive cut that survives reload', async (t) => {
  const { page, waitForText, errors, clickDialog } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  }, currentSizesPuzzlePath, trackPieceDraws);
  const { moveFinger } = await touchController(page);
  const filterCherryBlossoms = async () => {
    await pressHeader(page, 'Filters', true);
    await clickControl(page, { text: 'Flowers' }, true);
    await clickControl(page, { text: 'Static' }, true);
    await clickControl(page, { text: 'Umme Hani Ali' }, true);
    await pressAction(page, 'Apply', true);
    await waitForFilterCount(page, 3);
  };
  await filterCherryBlossoms();
  await page.touchscreen.tap(900, 430);
  await waitForText('Artwork credits');
  await waitForText('Umme Hani Ali');
  await waitForText('License');
  await waitForText('Source');
  await assertCreditOpensNewTab(page, 'SelectPuzzle', 'https://help.unsplash.com/en/collections/1463188-unsplash-license', { text: 'Unsplash', touch: true });
  await page.keyboard.press('Escape');

  await page.touchscreen.tap(660, 220);
  await waitForText('Target piece count');
  await waitForText('48 pieces · 6 × 8');
  assert.ok(!await page.evaluate(() => window.paintedText.includes('Animation speed')));
  await clickControl(page, { text: '420' }, true);
  await waitForText('456 pieces · 19 × 24');
  await clickControl(page, { name: 'square' }, true);
  await waitForText('459 pieces · 17 × 27');
  await clickControl(page, { name: 'none', text: '' }, true);
  await pressAction(page, 'Play', true);
  await waitForText('0 of 459 placed');

  const size = { width: 1043, height: 1649, columns: 17, rows: 27, snapTolerance: 16 };
  const layout = await playLayout(page);
  await assertStaticCapture(page, size);
  const { maskDraws, batchDraws, quads } = await page.evaluate(() => window.inspectPieceDraws());
  assert.equal(maskDraws, 0, 'Static pieces should also avoid offscreen mask passes');
  assert.equal(batchDraws, 1);
  assert.ok(quads > 1 && quads < size.columns * size.rows);
  const piece = layout.tray[0];
  const target = pieceTarget(layout, piece.id, size);
  await moveFinger(piece.x, piece.y, target.x, target.y);
  await waitForText('1 of 459 placed');
  const save = await readSave(page);
  assert.equal(save.recentOptions.pieceCount, 420);
  assert.deepEqual(save.progress.CherryBlossoms.setup.size, size);

  const resume = async (savedSize) => {
    await page.reload();
    await waitForPicker(page);
    await filterCherryBlossoms();
    await page.touchscreen.tap(660, 220);
    await waitForText('Resume');
    await page.evaluate(() => { window.paintedText = []; });
    await clickDialog(100, resumeActionY);
    await waitForText('1 of 459 placed');
    await assertStaticCapture(page, savedSize);
  };
  await resume(size);

  const originalSize = { ...size, width: 1200, height: 1897 };
  save.progress.CherryBlossoms.setup.size = originalSize;
  await page.evaluate((data) => localStorage.setItem('live-jigsaw.save', JSON.stringify(data)), save);
  await resume(originalSize);
  assert.deepEqual(errors, []);
});

for (const { title, key, cardX, width, height, columns, rows } of [
  { title: 'Gray Panther', key: 'GrayPanther', cardX: 360, width: 723, height: 1024, columns: 6, rows: 7 },
  { title: 'Jungle Rhinos', key: 'JungleRhinos', cardX: 940, width: 860, height: 860, columns: 8, rows: 6 },
]) {
  scenario(`${title} opens from the Wildlife filter and plays at the target area`, async (t) => {
    const { page, waitForText, errors } = await openPuzzle(t, {
      viewport: { width: 1320, height: 780 },
    });
    await pressHeader(page, 'Filters');
    await clickControl(page, { text: 'Wildlife' });
    await clickControl(page, { text: 'Static' });
    await pressAction(page, 'Apply');
    await waitForFilterCount(page, 2);

    if (key === 'GrayPanther') {
      await page.mouse.click(600, 430);
      await waitForText('Swipe 👋😍');
      await waitForText('Source');
      await page.keyboard.press('Escape');
    }

    await page.evaluate(() => { window.paintedText = []; });
    await page.mouse.click(cardX, 220);
    await waitForText(title);
    await waitForText(`${columns * rows} pieces · ${columns} × ${rows}`);
    const artwork = new RegExp(`/${key === 'GrayPanther' ? 'gray-panther' : 'jungle-rhinos'}-[^/]+\\.png$`);
    const releaseArtwork = Promise.withResolvers();
    t.after(() => releaseArtwork.resolve());
    await page.route(artwork, async (route) => {
      await releaseArtwork.promise;
      await route.continue();
    }, { times: 1 });
    await pressAction(page, 'Play');
    await waitForText(`0 of ${columns * rows} placed`);
    await waitForPuzzleLoading(page);
    releaseArtwork.resolve();
    await waitForPuzzleArtwork(page);
    const layout = await playLayout(page);
    const size = { width, height, columns, rows, snapTolerance: 28 };
    await assertStaticCapture(page, size);
    const piece = layout.tray[0];
    const target = pieceTarget(layout, piece.id, size);
    await page.mouse.move(piece.x, piece.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 8 });
    await page.mouse.up();
    await waitForText(`1 of ${columns * rows} placed`);
    assert.deepEqual((await readSave(page)).progress[key].setup.size, size);
    assert.deepEqual(errors, []);
  });
}

function trackPieceDraws(page) {
  return page.addInitScript(() => {
    const programs = new WeakMap();
    const activePrograms = new WeakMap();
    let maskDraws = 0;
    let batchDraws = 0;
    let quads = 0;
    for (const { prototype } of [WebGLRenderingContext, WebGL2RenderingContext]) {
      const { getUniformLocation, useProgram } = prototype;
      prototype.getUniformLocation = function (program, name) {
        if (name === 'uMaskSampler') programs.set(program, 'filter');
        if (name === 'uPieceArtwork') programs.set(program, 'batch');
        return getUniformLocation.call(this, program, name);
      };
      prototype.useProgram = function (program) {
        activePrograms.set(this, programs.get(program));
        return useProgram.call(this, program);
      };
      for (const method of ['drawArrays', 'drawElements']) {
        const draw = prototype[method];
        prototype[method] = function (...args) {
          const kind = activePrograms.get(this);
          if (kind === 'filter') maskDraws++;
          if (kind === 'batch' && method === 'drawElements') {
            batchDraws++;
            quads += args[1] / 6;
          }
          return draw.apply(this, args);
        };
      }
    }
    window.inspectPieceDraws = () => new Promise((resolve) => requestAnimationFrame(() => {
      maskDraws = batchDraws = quads = 0;
      requestAnimationFrame(() => resolve({ maskDraws, batchDraws, quads }));
    }));
  });
}

scenario('the board starts fitted to the space left by the saved tray width', async (t) => {
  const { page, canvas, waitForText, errors, playSelection } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  }, currentSizesPuzzlePath, (page) => page.addInitScript(() => {
    localStorage.setItem('live-jigsaw.save', JSON.stringify({
      version: 6,
      settings: { trayPosition: 'Left', trayFractions: { vertical: 0.4, horizontal: 0 } },
    }));
  }));
  await page.mouse.click(340, 180);
  await playSelection({ size: 420 });
  await waitForText('0 of 420 placed');
  assert.equal((await readSave(page)).recentOptions.pieceShape, 'vertical-short');

  const screenshot = await canvas.screenshot();
  const panelBackground = [32, 46, 42, 255];
  assert.deepEqual(await pixelAt(page, screenshot, 490, 700), [52, 66, 62, 255], 'The saved tray width should be restored');
  assert.deepEqual(await pixelAt(page, screenshot, 900, 180), panelBackground, 'The artwork should fit vertically after restoring the tray');
  assert.notDeepEqual(await pixelAt(page, screenshot, 900, 250), panelBackground, 'The fitted artwork should be visible');
  assert.deepEqual(await pixelAt(page, screenshot, 900, 700), panelBackground, 'The artwork should be centered vertically');
  assert.notDeepEqual(await pixelAt(page, screenshot, 1291, 103), panelBackground, 'The 1× button should occupy the top-right slot');
  assert.deepEqual(await pixelAt(page, screenshot, 1241, 103), panelBackground, 'Only one zoom button should be visible');
  assert.deepEqual(errors, []);
});

scenario('the 1× board button restores native size and Fit board returns to the fitted view', async (t) => {
  const { page, canvas, waitForText, errors, playSelection } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  }, currentSizesPuzzlePath, (page) => page.addInitScript(() => {
    localStorage.setItem('live-jigsaw.save', JSON.stringify({
      version: 8,
      settings: { trayPosition: 'Left', trayFractions: { vertical: 0.4, horizontal: 0 } },
    }));
  }));
  await page.touchscreen.tap(340, 180);
  await playSelection({ size: 40, pieceShape: 'vertical-short' });
  await waitForText('0 of 40 placed');

  const panelBackground = [32, 46, 42, 255];
  const initialLayout = await playLayout(page);
  const [rightSlot, buttonY] = iconCenter(initialLayout.nativeSizeButton);
  const leftSlot = rightSlot - initialLayout.nativeSizeButton.width - 8;
  const fitted = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, fitted, 900, 112), panelBackground);
  assert.deepEqual(await pixelAt(page, fitted, leftSlot, buttonY), panelBackground, 'A lone button should not occupy the left slot');
  await pressIcon(page, initialLayout.nativeSizeButton, true);
  assert.equal((await playLayout(page)).board.zoom, 1);

  const native = await canvas.screenshot();
  const { y: boardTop, height: boardHeight } = initialLayout.board;
  const nativeTop = Math.round(boardTop + (boardHeight - 624) / 2);
  const nativeBottom = nativeTop + 624;
  for (const y of [nativeTop - 4, nativeBottom + 4]) assert.deepEqual(await pixelAt(page, native, 900, y), panelBackground);
  for (const y of [nativeTop + 4, nativeBottom - 4]) assert.notDeepEqual(await pixelAt(page, native, 900, y), panelBackground);

  const { moveFinger } = await touchController(page);
  await moveFinger(900, 420, 900, 460);
  const panned = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, panned, 900, 112), panelBackground, 'The artwork should move down');
  assert.deepEqual(await pixelAt(page, panned, leftSlot, buttonY), panelBackground, 'Panning at 1× should not show the native size button');
  assert.notDeepEqual(await pixelAt(page, panned, rightSlot, buttonY), panelBackground, 'Fit should remain available after panning');

  // Wheel zoom and native size must use the same anchor to restore the pan.
  const { x: boardLeft, width: boardWidth } = initialLayout.board;
  await page.mouse.move(boardLeft + boardWidth / 2, boardTop + boardHeight / 2);
  await page.mouse.wheel(0, 200);
  const zoomedOut = await canvas.screenshot();
  assert.notDeepEqual(await pixelAt(page, zoomedOut, leftSlot, buttonY), panelBackground, '1× should move to the left slot');
  assert.notDeepEqual(await pixelAt(page, zoomedOut, rightSlot, buttonY), panelBackground, 'Fit should stay in the right slot');
  await page.touchscreen.tap(leftSlot, buttonY);
  const nativeAgain = await canvas.screenshot();
  for (const y of [nativeTop + 36, nativeTop + 44]) {
    assert.deepEqual(await pixelAt(page, nativeAgain, 900, y), await pixelAt(page, panned, 900, y),
      'Zooming out and back to 1× should restore the panned artwork edge');
  }

  await page.touchscreen.tap(rightSlot, buttonY);
  const refitted = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, refitted, 900, 112), panelBackground);
  assert.deepEqual(await pixelAt(page, refitted, leftSlot, buttonY), panelBackground);
  assert.deepEqual(errors, []);
});

scenario('setup challenge tooltips explain the rules without interfering with scrolling or selection', async (t) => {
  const { page, errors, waitForText } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 500 }, hasTouch: true,
  });
  const openSetup = () => page.mouse.click(340, 180);
  const tooltip = () => page.evaluate(() => {
    const scene = window.puzzlePickerScene;
    const label = scene.children.getByName('Hover tooltip');
    if (!label) return null;
    const text = label.getElement('text');
    const background = label.getElement('background');
    const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
    const drawOrder = scene.children.list;
    const panelIndex = drawOrder.indexOf(dialog.getElement('background'));
    const bounds = label.getBounds();
    const { width, height } = scene.scale.gameSize;
    return {
      visible: label.visible,
      text: text.text,
      rendered: scene.cameras.main.renderList.includes(text),
      abovePanel: panelIndex >= 0 && drawOrder.indexOf(background) > panelIndex
        && drawOrder.indexOf(text) > drawOrder.indexOf(background),
      inViewport: bounds.left >= 0 && bounds.top >= 0 && bounds.right <= width && bounds.bottom <= height,
    };
  });
  const pointFor = (name) => uiControl(page, name === 'none' ? { name, text: 'None' } : { name });
  const scrollToChallenges = async () => {
    const { y, clip } = await pointFor('seed');
    assert.ok(y > clip.bottom, 'The challenge row should start below the visible section');
    await page.mouse.move(clip.x, (clip.top + clip.bottom) / 2);
    await page.mouse.wheel(0, 1000);
    await page.waitForFunction(() => {
      const scene = window.puzzlePickerScene;
      const body = scene.children.list.find(({ type }) => type === 'rexDialog').getElement('content');
      return body.childOY === body.bottomChildOY;
    }, undefined, { timeout: 2500 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  await openSetup();
  await scrollToChallenges();
  for (const [name, description] of [
    ['none', /^Play without extra rules/],
    ['sequential', /^Only one piece is unlocked/],
    ['sequential-window', /^Up to 4 pieces are unlocked/],
    ['no-guide', /^The board has no artwork guide/],
    ['seed', /^Start by placing any piece/],
  ]) {
    const { x, y } = await pointFor(name);
    await page.mouse.move(x, y);
    assert.equal((await tooltip())?.visible, false, 'Hover feedback should not appear immediately');
    await page.waitForFunction(() => window.puzzlePickerScene.children.getByName('Hover tooltip')?.visible,
      undefined, { timeout: 2500 });
    await page.waitForFunction(() => new Promise(requestAnimationFrame));
    const hint = await tooltip();
    assert.match(hint.text, description);
    assert.ok(hint.rendered && hint.inViewport);
    assert.ok(hint.abovePanel, 'Draw the tooltip background and text above the dialog panel');
  }
  await page.mouse.wheel(0, -1000);
  await page.waitForFunction(() => {
    const { children } = window.puzzlePickerScene;
    const body = children.list.find(({ type }) => type === 'rexDialog').getElement('content');
    return body.childOY === body.topChildOY && children.getByName('Hover tooltip')?.visible === false;
  }, undefined, { timeout: 2500 });
  await page.keyboard.press('Escape');
  await waitForDialogClosed(page, 'SelectPuzzle');
  assert.equal(await tooltip(), null, 'Closing setup should destroy its tooltip');

  await openSetup();
  const wideRow = await Promise.all(['none', 'seed'].map(pointFor));
  assert.equal(wideRow[0].y, wideRow[1].y);
  await page.setViewportSize({ width: 320, height: 500 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 320);
  const narrowRows = await Promise.all(['none', 'seed'].map(pointFor));
  assert.ok(narrowRows[1].y > narrowRows[0].y);
  await scrollToChallenges();
  const { x, y } = await pointFor('seed');
  await page.touchscreen.tap(x, y);
  await page.waitForTimeout(500);
  assert.equal((await tooltip())?.visible, false, 'A touch tap should select without showing a tooltip');
  await pressAction(page, 'Play', true);
  await waitForText('0 of 8 placed');
  assert.equal((await readSave(page)).recentOptions.challengeMode, 'seed');
  assert.deepEqual(errors, []);
});

scenario('work surface tooltips follow mouse hover without affecting touch or clicks', async (t) => {
  const { page, waitForText, errors, playSelection } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  }, currentSizesPuzzlePath, (page) => page.addInitScript(() => {
    localStorage.setItem('live-jigsaw.save', JSON.stringify({
      version: 8,
      settings: { trayPosition: 'Left', trayFractions: { vertical: 0.4, horizontal: 0 } },
    }));
  }));
  await page.touchscreen.tap(340, 180);
  await playSelection({ size: 40, pieceShape: 'vertical-short' });
  await waitForText('0 of 40 placed');

  const tooltip = () => page.evaluate(() => {
    const game = window.puzzlePickerScene.sys.game;
    const play = game.scene.getScene('PlayPuzzle');
    const label = play.children.list.flatMap((object) => object.type === 'Layer' ? object.list : [])
      .find((object) => object.name === 'Hover tooltip');
    if (!label?.visible) return null;
    const text = label.getElement('text');
    const { left, right, top, bottom } = label.getBounds();
    const { width, height } = game.scale.gameSize;
    return {
      text: text.text,
      rendered: play.cameras.getCamera('Board overlay').renderList.includes(text),
      inViewport: left >= 0 && top >= 0 && right <= width && bottom <= height,
    };
  });
  const [x, y] = [1285, 121];
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.mouse.move(x, y);
  assert.equal(await tooltip(), null, 'A tooltip should not appear immediately');
  await waitForText('Native size (1×)');
  await page.waitForFunction(() => new Promise(requestAnimationFrame));
  assert.deepEqual(await tooltip(), { text: 'Native size (1×)', rendered: true, inViewport: true });

  await page.mouse.move(900, 220);
  assert.equal(await tooltip(), null, 'Leaving the button should dismiss its tooltip');
  await page.mouse.move(x, y);
  await page.mouse.move(900, 220);
  await page.waitForTimeout(500);
  assert.equal(await tooltip(), null, 'Leaving before the delay should cancel the tooltip');

  await page.touchscreen.tap(x, y);
  await page.waitForTimeout(500);
  assert.equal(await tooltip(), null, 'A touch tap should not show a tooltip');
  await page.mouse.move(x, y);
  await waitForText('Fit board');
  assert.equal((await tooltip())?.text, 'Fit board', 'The touch tap should still switch to native size');
  await page.mouse.down();
  assert.equal(await tooltip(), null, 'Pressing the button should dismiss its tooltip');
  await page.mouse.up();
  assert.deepEqual(errors, []);
});

scenario('420 loose pieces batch on the board and the tray only submits nearby pieces', async (t) => {
  const { page, waitForText, errors, playSelection } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  }, currentSizesPuzzlePath, trackPieceDraws);
  await page.mouse.click(340, 180);
  for (const count of ['40', '72', '144', '300', '420']) await waitForText(count);
  assert.ok(!(await page.evaluate(() => window.paintedText)).includes('8'));
  await playSelection({ size: 420, pieceShape: 'square', connectorStyle: 'Classic' });
  await waitForText('0 of 420 placed');

  const measureDraws = () => page.evaluate(() => window.inspectPieceDraws());
  const assertTrayBatch = async () => {
    const { maskDraws, batchDraws, quads } = await measureDraws();
    assert.equal(maskDraws, 0, 'Loose pieces should not run offscreen mask passes');
    assert.equal(batchDraws, 1);
    assert.ok(quads > 1 && quads < 16, `Expected only nearby tray pieces, got ${quads}`);
  };
  await assertTrayBatch();
  await page.mouse.move(85, 140);
  await page.mouse.wheel(0, 30000);
  await assertTrayBatch();

  const { moveTrayButton } = await playLayout(page);
  await page.mouse.click(moveTrayButton.x, moveTrayButton.y);
  assert.equal((await playLayout(page)).parked.length, 420);
  const { maskDraws, batchDraws, quads } = await measureDraws();
  assert.equal(maskDraws, 0);
  assert.equal(quads, 840, 'Every parked piece and border should be submitted');
  assert.ok(batchDraws >= 1 && batchDraws <= 4, `Expected a few board batches, got ${batchDraws}`);
  assert.deepEqual(errors, []);
});

scenario('a parking-only 420-piece save resumes across tablet orientations and rejects overlapping homes', async (t) => {
  const portrait = { width: 680, height: 860 };
  const landscape = { width: 1024, height: 768 };
  const { page, waitForText, errors, clickDialog, playSelection, setAllowLoosePiecesOnBoard } = await openCompactPuzzle(t, {
    viewport: portrait, hasTouch: true, isMobile: true,
  }, `${compactPuzzlePath}?currentSizes`);
  const { dispatch, moveFinger } = await touchController(page);
  const getAttempt = async () => (await readSave(page)).progress.Windmill;
  await page.touchscreen.tap(350, 180);
  await playSelection({ size: 420, pieceShape: 'square' });
  await waitForText('0 of 420 placed');

  const initial = await playLayout(page);
  const first = initial.tray[0];
  const size = puzzleSizePresets.at(-1).square;
  const target = pieceTarget(initial, first.id, size);
  const midpoint = initial.boardPoint(size.width / 2, size.height / 2);
  const miss = initial.boardPoint(size.width * (target.x < midpoint.x ? 0.75 : 0.25), size.height / 2);
  await dispatch('touchStart', [first.x, first.y]);
  await dispatch('touchMove', [first.x, first.y - 30]);
  await dispatch('touchMove', [miss.x, miss.y]);
  assert.equal(await getAttempt(), undefined, 'Parking does not save until release');
  await dispatch('touchEnd');
  const parked = (await playLayout(page)).parked;
  assert.deepEqual(parked.map(({ id }) => id), [first.id]);
  const saved = await getAttempt();
  assert.deepEqual(saved.placedPieceIds, []);
  assert.deepEqual(saved.trayOrientations, {});

  await page.setViewportSize(landscape);
  await page.reload();
  await waitForText('0 of 420 placed');
  await page.touchscreen.tap(522, 180);
  await waitForText('Resume');
  await page.evaluate(() => { window.paintedText = []; });
  await clickDialog(100, resumeActionY);
  await waitForText('0 of 420 placed');
  const header = await page.evaluate(() => window.paintedText);
  assert.ok(!header.includes('· None'), 'The resumed play header should hide the None challenge label');
  const resumed = await playLayout(page);
  assert.deepEqual(resumed.parked, parked);
  assert.deepEqual(resumed.tray.map(({ id }) => id), initial.tray.slice(1).map(({ id }) => id));
  assert.equal((await readSave(page)).settings.allowLoosePiecesOnBoard, true);

  await setAllowLoosePiecesOnBoard(false);
  const center = resumed.boardPoint(parked[0].x, parked[0].y);
  const slot = resumed.tray[0];
  await moveFinger(center.x, center.y, slot.x, slot.y);
  assert.deepEqual((await playLayout(page)).parked, []);
  assert.equal((await playLayout(page)).tray[0].id, first.id, 'Returning the piece restores its seeded slot');
  assert.equal(await getAttempt(), undefined, 'Returning the last piece clears an otherwise untouched attempt');

  await page.evaluate((attempt) => {
    const key = 'live-jigsaw.save';
    const save = JSON.parse(localStorage.getItem(key));
    save.progress.Windmill = { ...attempt, placedPieceIds: [attempt.parkedGroups[0].anchorPieceId] };
    const { size: _size, ...setup } = attempt.setup;
    save.history.Lighthouse = [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }];
    localStorage.setItem(key, JSON.stringify(save));
  }, saved);
  await page.reload();
  await waitForText('Completed');
  await page.touchscreen.tap(522, 180);
  await waitForText('Piece count');
  assert.ok(!(await page.evaluate(() => window.paintedText)).includes('Resume'), 'An invalid workspace must not restore even its placements');
  assert.deepEqual(errors, []);
});

scenario('the 420-piece Square tray renders cutouts without opposite-edge bleed', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  }, `${compactPuzzlePath}?currentSizes`);
  const setup = {
    size: puzzleSizePresets.at(-1).square,
    targetTier: 420, seed: 233, connectorStyle: 'classic', animationSpeed: 'Fast', challengeMode: 'none', pieceRotation: false,
  };
  // This piece has an inward top connector and a flat bottom edge.
  const pieceId = 'piece-14-1';
  const placedPieceIds = createPuzzle(setup.size, setup.connectorStyle, setup.seed).pieces
    .map(({ id }) => id).filter((id) => id !== pieceId);
  await page.evaluate((save) => localStorage.setItem('live-jigsaw.save', JSON.stringify(save)), {
    version: saveVersion, progress: { Windmill: { setup, placedPieceIds, trayOrientations: {}, parkedGroups: [] } },
  });
  await page.reload();
  await waitForText('Windmill');
  await page.mouse.click(340, 180);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  await waitForText('419 of 420 placed');

  const { tray } = await playLayout(page);
  const piece = tray.find(({ id }) => id === pieceId);
  const y = Math.round(piece.y - piece.height / 2);
  const screenshot = await canvas.screenshot();
  const background = await pixelAt(page, screenshot, piece.x, y + 4);
  for (const offset of [-24, 24]) {
    assert.notDeepEqual(await pixelAt(page, screenshot, piece.x + offset, y), background, 'The first row should show both shoulders');
  }
  assert.deepEqual(await pixelAt(page, screenshot, piece.x, y), background, 'The top cutout must stay transparent on its outermost row');
  assert.deepEqual(errors, []);
});

const testCompletionParticleSizing = (effect, particleName) => async (t) => {
  const { page, waitForText, errors, clickDialog } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  }, currentSizesPuzzlePath);
  const size = puzzleSizePresets.at(-1)['horizontal-long'];
  const setup = { size, targetTier: 420, seed: 233, connectorStyle: 'none', animationSpeed: 'Fast', challengeMode: 'none', pieceRotation: false };
  const pieceId = 'piece-0-0';
  const placedPieceIds = createPuzzle(size, setup.connectorStyle, setup.seed).pieces
    .map(({ id }) => id).filter((id) => id !== pieceId);
  await page.evaluate((save) => localStorage.setItem('live-jigsaw.save', JSON.stringify(save)), {
    version: saveVersion, settings: { piecePlacementEffect: effect },
    progress: { Windmill: { setup, placedPieceIds, trayOrientations: {}, parkedGroups: [] } },
  });
  await page.reload();
  await waitForText('Windmill');
  await page.mouse.click(340, 180);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  await waitForText('419 of 420 placed');
  const layout = await playLayout(page);
  await page.evaluate((name) => {
    const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
    const camera = scene.cameras.getCamera('Puzzle board');
    const graphics = scene.add.graphics;
    window.screenParticleRadii = [];
    scene.add.graphics = function (...args) {
      const art = graphics.apply(this, args);
      const moveTo = art.moveTo;
      art.moveTo = function (x, y) {
        if (this.name === name) {
          window.screenParticleRadii.push(Math.hypot(x, y) * camera.zoom);
          this.moveTo = moveTo;
        }
        return moveTo.call(this, x, y);
      };
      return art;
    };
  }, particleName);

  const piece = layout.tray.find(({ id }) => id === pieceId);
  const target = pieceTarget(layout, pieceId, size);
  await page.mouse.move(piece.x, piece.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 8 });
  await page.mouse.up();
  await waitForText('420 of 420 placed');
  await uiControl(page, { name: 'All puzzles', primary: true }, 15_000);

  const radii = await page.evaluate(() => window.screenParticleRadii);
  const { board } = await playLayout(page);
  const reference = puzzleSizePresets[0]['horizontal-long'];
  const referenceZoom = Math.min(1, board.width / reference.width, board.height / reference.height);
  const radiusAtZoom = ({ width, height, columns, rows }, zoom) =>
    Math.max(3, Math.min(width / columns, height / rows) * 0.065) * zoom;
  const referenceRadius = radiusAtZoom(reference, referenceZoom);
  const placementRadius = radiusAtZoom(size, layout.board.zoom);
  const matchesSize = (samples, radius) => samples.every((sample) => sample >= 0.65 * radius && sample <= 1.15 * radius);
  assert.equal(radii.length, 24 + 420 * 2 + 72, 'Placement, waves, and border emit the expected number of particles');
  assert.ok(matchesSize(radii.slice(0, 24), placementRadius), 'The final placement keeps its normal particle size');
  assert.ok(matchesSize(radii.slice(24, -72), referenceRadius), 'The waves use the fitted 40-piece particle size');
  assert.ok(matchesSize(radii.slice(-72), referenceRadius), 'The border uses the same particle size as the waves');
  assert.deepEqual(errors, []);
};

scenario('completion sparkles use the fitted 40-piece size on a 420-piece board',
  testCompletionParticleSizing('Spark Burst', 'Placement spark burst'));
scenario('completion stars use the fitted 40-piece size on a 420-piece board',
  testCompletionParticleSizing('Stars', 'Placement star burst'));

scenario('a rectangular 300-piece puzzle opens by touch in portrait and remembers its shape', async (t) => {
  const { page, waitForText, errors, playSelection } = await openPuzzle(t, {
    viewport: { width: 680, height: 800 }, hasTouch: true,
  });
  await page.touchscreen.tap(350, 180);
  await playSelection({ size: 300, pieceShape: 'horizontal-long' });
  await waitForText('0 of 300 placed');
  const recentOptions = (await readSave(page)).recentOptions;
  assert.equal(recentOptions.pieceCount, 300);
  assert.equal(recentOptions.pieceShape, 'horizontal-long');
  await page.reload();
  await waitForText('Windmill');
  await page.touchscreen.tap(350, 180);
  await playSelection();
  await waitForText('0 of 300 placed');
  assert.deepEqual((await readSave(page)).recentOptions, recentOptions);
  assert.deepEqual(errors, []);
});

scenario('right-click picks up pieces that either mouse button can drop without opening the browser menu', async (t) => {
  const { page, canvas, waitForText, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  });
  await page.mouse.click(340, 180);
  await playSelection();
  await waitForText('0 of 8 placed');
  await page.evaluate(() => {
    window.canvasContextMenus = [];
    document.addEventListener('contextmenu', (event) => {
      if (event.target instanceof HTMLCanvasElement) window.canvasContextMenus.push(event.defaultPrevented);
    });
  });

  await dragDivider(page, async (x, y, endX, endY) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 8 });
    await page.mouse.up();
  }, { x: 552 });
  const layout = await playLayout(page);
  const { x, y } = layout.tray.find(({ id }) => id === 'piece-0-0');
  const target = cellCenter(layout, 0, 0);

  const rightClick = (x, y) => page.mouse.click(x, y, { button: 'right' });
  const sample = async (x, y) => pixelAt(page, await canvas.screenshot(), x, y);
  const sky = [192, 221, 219, 255];
  assert.deepEqual(await sample(x, y), sky);
  await rightClick(x, y);
  assert.deepEqual(await page.evaluate(() => window.canvasContextMenus), [true]);
  await page.mouse.move(target.x, target.y);
  assert.deepEqual(await sample(target.x, target.y), sky, 'The piece should follow the mouse after right-button release');
  assert.notDeepEqual(await sample(x, y), sky, 'The piece should leave its tray slot');
  assert.equal((await readSave(page)).progress.Windmill, undefined, 'Hovering over the target should not place the piece');

  await rightClick(600, 70);
  assert.deepEqual(await sample(x, y), sky, 'An off-board right-click drop should return the piece');
  assert.equal((await readSave(page)).progress.Windmill, undefined);

  await rightClick(x, y);
  await page.mouse.move(target.x, target.y);
  await page.mouse.wheel(0, -200);
  await page.mouse.click(target.x, target.y);
  await waitForText('1 of 8 placed');
  assert.deepEqual(await sample(target.x, target.y), sky, 'A left-click drop should snap the piece on the zoomed board');
  assert.deepEqual((await readSave(page)).progress.Windmill.placedPieceIds, ['piece-0-0']);
  assert.deepEqual(errors, []);
});

scenario('live pieces scroll, reflow, and snap to the pannable board', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog, playSelection } = await openCompactPuzzle(t, { viewport: { width: 1320, height: 780 } });
  const bounds = await canvas.boundingBox();
  assert.equal(bounds.width, 1320);
  assert.equal(bounds.height, 780);
  const move = (x, y, steps) => page.mouse.move(bounds.x + x, bounds.y + y, { steps });
  const click = (x, y) => page.mouse.click(bounds.x + x, bounds.y + y);
  const clickSettings = paceRepeatClicks((openDialog = openGameSettings) => openDialog(page));
  const drag = async (x, y, endX, endY) => {
    await move(x, y);
    await page.mouse.down();
    await move(endX, endY, 8);
    await page.mouse.up();
  };

  await page.evaluate(() => { window.paintedText = []; });
  await click(340, 180);
  await playSelection();
  await waitForText('0 of 8 placed');
  const header = await page.evaluate(() => window.paintedText);
  await uiControl(page, { sceneKey: 'PlayPuzzle', name: 'All puzzles' });
  assert.ok(header.includes('Windmill'));
  assert.ok(!header.includes('· None'), 'No challenge label is shown for None');
  assert.ok(!header.includes('Pieces') && !header.includes('Drag to pan · Scroll to zoom'));
  const initial = await canvas.screenshot();
  const sky = [192, 221, 219, 255];
  const panelBackground = [32, 46, 42, 255];
  assert.deepEqual(await pixelAt(page, initial, 1267, 113), panelBackground, 'Fit board should start hidden');
  assert.deepEqual(await pixelAt(page, initial, 1290, 100), panelBackground, 'The board should extend into the reclaimed space');
  const initialLayout = await playLayout(page);
  const guidePoint = cellCenter(initialLayout, 0, 0);
  const guide = await pixelAt(page, initial, guidePoint.x, guidePoint.y);
  assert.ok(guide[0] > 25 && guide[0] < sky[0], 'The board should show the artwork at low opacity');
  assert.notDeepEqual(await pixelAt(page, initial, 199, 140), sky, 'The tray should start with one column');
  await move(85, 140);
  await page.mouse.wheel(0, 150);
  const scrolled = await canvas.screenshot();
  assert.notDeepEqual(await pixelAt(page, scrolled, 85, 140), await pixelAt(page, initial, 85, 140));
  await page.mouse.wheel(0, -1000);
  const dividerBackground = [38, 58, 54, 255];
  const dividerX = Math.floor(initialLayout.divider.x);
  assert.deepEqual(await pixelAt(page, initial, dividerX - 3, 320), dividerBackground);
  assert.deepEqual(await pixelAt(page, initial, dividerX + 3, 320), dividerBackground);
  const centerPixels = await Promise.all([dividerX - 1, dividerX, dividerX + 1].map((x) => pixelAt(page, initial, x, 320)));
  assert.equal(centerPixels.filter(([red]) => red > dividerBackground[0]).length, 1, 'The divider should draw a single centered line');
  const gripColor = await pixelAt(page, initial, dividerX, 420);
  assert.notDeepEqual(gripColor, await pixelAt(page, initial, dividerX, 320), 'The divider should have a visible center grip');
  await dragDivider(page, drag, { x: 552 });
  const wideLayout = await playLayout(page);
  const first = wideLayout.tray.find(({ id }) => id === 'piece-0-0');
  const widened = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, widened, 552, 420), gripColor, 'The grip should move with the divider');
  assert.ok(first.x > wideLayout.tray[0].x, 'Widening the tray should reveal another column');
  assert.deepEqual(await pixelAt(page, widened, first.x, first.y), sky);
  const { x: dropX, y: dropY } = cellCenter(wideLayout, 0, 0);
  const { x: secondX, y: secondY } = cellCenter(wideLayout, 1, 0);
  const boardSeam = await pixelAt(page, widened, secondX - 65, secondY - 46);
  assert.deepEqual(boardSeam, guide, 'The faint guide should be continuous across piece boundaries');
  await drag(first.x, first.y, 600, 70);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), first.x, first.y), sky, 'An invalid drop should return to the tray');
  await move(first.x, first.y);
  await page.mouse.down();
  await move(dropX, dropY, 8);
  const beforeZoom = await canvas.screenshot();
  await page.mouse.wheel(0, -200);
  const zoomed = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, beforeZoom, dropX - 85, dropY + 124), panelBackground);
  assert.notDeepEqual(await pixelAt(page, zoomed, dropX - 85, dropY + 124), panelBackground, 'The wheel should enlarge the board');
  assert.notDeepEqual(await pixelAt(page, beforeZoom, dropX + 88, dropY - 10), sky);
  assert.deepEqual(await pixelAt(page, zoomed, dropX + 88, dropY - 10), sky, 'A piece in hand should scale with the board');
  await page.mouse.up();
  await waitForText('1 of 8 placed');
  const placed = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, placed, dropX, dropY), sky, 'Zooming at the drop target should keep it under the pointer');
  const guidePixel = (screenshot) => pixelAt(page, screenshot, dropX + 255, dropY);
  const assertGuideColor = (actual, expected, message) => {
    assert.ok(actual.every((channel, i) => Math.abs(channel - expected[i]) <= 1),
      `${message}. Expected ${expected}, got ${actual}`);
  };
  await clickSettings(openGraphicsSettings);
  await waitForText('Color theme');
  await pressSetting(page, 'Slate');
  await pressSetting(page, 'Done');
  const slate = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, slate, 1317, 100), [33, 44, 59, 255], 'Settings should restyle the active board');
  assert.deepEqual(await pixelAt(page, slate, dropX, dropY), sky, 'The placed piece should stay at its zoomed position');
  await page.evaluate(() => { window.paintedText = []; });
  await clickSettings(openGraphicsSettings);
  await waitForText('Color theme');
  await pressSetting(page, 'Dark');
  await pressSetting(page, 'Done');
  const dark = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, dark, 1317, 100), [27, 28, 30, 255], 'Dark should use its own board colour');
  assertGuideColor(await guidePixel(dark), [67, 74, 74, 255], 'The guide backing should darken when switching themes');
  await page.evaluate(() => { window.paintedText = []; });
  await clickSettings(openGraphicsSettings);
  await waitForText('Color theme');
  await pressSetting(page, 'Forest');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('live-jigsaw.save')).settings.theme === 'Forest');
  await page.keyboard.press('Escape');
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const unfiltered = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, unfiltered, 1317, 100), panelBackground);
  const trayPieceColor = await pixelAt(page, unfiltered, 85, 140);
  assert.notDeepEqual(trayPieceColor, [52, 66, 62, 255], 'The sample should be on a tray piece');
  const originalGuide = await guidePixel(unfiltered);
  assertGuideColor(originalGuide, [76, 83, 82, 255], 'The original guide should blend with neutral gray at 22% opacity');

  const selectFilter = async (label, name) => {
    await page.evaluate(() => { window.paintedText = []; });
    await clickSettings();
    await waitForText('Black and White');
    const before = await guidePixel(await canvas.screenshot());
    await pressSetting(page, label);
    await page.waitForFunction((expected) => {
      return (JSON.parse(localStorage.getItem('live-jigsaw.save')).settings.filter ?? null) === expected;
    }, name);
    assert.notDeepEqual(await guidePixel(await canvas.screenshot()), before, 'The guide should change while Settings is still open');
    await pressSetting(page, 'Done');
    const screenshot = await canvas.screenshot();
    assert.deepEqual(await pixelAt(page, screenshot, 1317, 100), panelBackground, 'The area outside the guide should keep the theme color');
    assert.deepEqual(await pixelAt(page, screenshot, dropX, dropY), sky, 'The placed piece should keep its original color');
    assert.deepEqual(await pixelAt(page, screenshot, 85, 140), trayPieceColor, 'The tray piece should keep its original color');
    return guidePixel(screenshot);
  };
  assertGuideColor(await selectFilter('Black and White', 'grayscale'), [114, 114, 114, 255], 'Black and White should stay neutral at 42% opacity');
  assertGuideColor(await selectFilter('Sepia', 'sepia'), [97, 90, 77, 255], 'Sepia should blend with neutral gray at 22% opacity');

  await clickSettings(openGraphicsSettings);
  await pressSetting(page, 'Rose');
  await pressSetting(page, 'Done');
  const [sepiaRed, , sepiaBlue] = await guidePixel(await canvas.screenshot());
  assert.ok(sepiaRed - sepiaBlue >= 30, 'Sepia should retain its warm tones against the light backing');
  await clickSettings(openGraphicsSettings);
  await pressSetting(page, 'Forest');
  await pressSetting(page, 'Done');
  assertGuideColor(await guidePixel(await canvas.screenshot()), [97, 90, 77, 255], 'Switching back should restore Forest’s Sepia strength');

  assertGuideColor(await selectFilter('Faded', 'faded'), [100, 106, 106, 255], 'Faded should blend with neutral gray at 42% opacity');

  await move(dropX, dropY);
  await page.mouse.wheel(0, 200);
  const second = (await playLayout(page)).tray.find(({ id }) => id === 'piece-0-1');
  const { size, connectorStyle, seed } = (await readSave(page)).progress.Windmill.setup;
  const [firstPiece] = createPuzzle(size, connectorStyle, seed).pieces;
  const zoom = (secondX - dropX) / (size.width / size.columns);
  const seamPoints = firstPiece.outline.edges.right
    .filter(({ y }) => Math.abs(y - firstPiece.target.y) < 16)
    .map(({ x, y }) => [
      Math.round(dropX + (x - firstPiece.target.x) * zoom),
      Math.round(dropY + (y - firstPiece.target.y) * zoom),
    ]);
  assert.ok(seamPoints.length > 0, 'The fixture should have a connector to sample');
  await move(second.x, second.y);
  await page.mouse.down();
  await move(secondX, secondY, 8);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), secondX, secondY), sky, 'The dragged piece should keep its original color');
  await page.evaluate(() => {
    const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
    const camera = scene.cameras.getCamera('Puzzle board');
    const layer = scene.children.list.find((object) => object.type === 'Layer' && !(object.cameraFilter & camera.id));
    scene.input.once('pointerup', () => {
      const highlights = layer.list.filter(({ texture }) => texture?.key.startsWith('placement-effect-'));
      window.joinedPlacementOutlines = highlights.map((highlight) => {
        const points = [[128, 15], [192, 0], [256, 15], [150, 144]];
        return points.map(([x, y]) => {
          const column = Math.floor((x - highlight.x) / highlight.scaleX + highlight.displayOriginX);
          const row = Math.floor((y - highlight.y) / highlight.scaleY + highlight.displayOriginY);
          return highlight.texture.context.getImageData(column, row, 1, 1).data[3];
        });
      });
    });
  });
  await page.mouse.up();
  const highlighted = await canvas.screenshot();
  await waitForText('2 of 8 placed');
  const outlines = await page.evaluate(() => window.joinedPlacementOutlines);
  assert.equal(outlines.length, 1, 'The shared edge should not be drawn separately from the piece outline');
  assert.ok(outlines[0].every((alpha) => alpha > 128), `All four edges should light up together: ${outlines[0]}`);
  const seamColors = (screenshot) => {
    const { width, data } = PNG.sync.read(screenshot);
    return seamPoints.map(([x, y]) => {
      const offset = (y * width + x) * 4;
      return [...data.subarray(offset, offset + 4)];
    });
  };
  assert.ok(seamColors(highlighted).some(([red, , blue]) => red - blue > 25),
    'The newly joined seam should briefly flash warm gold against the cool artwork');
  let joined = highlighted;
  const fadeDeadline = Date.now() + 2000;
  const isSky = (color) => color.every((channel, index) => channel === sky[index]);
  while (!seamColors(joined).every(isSky) && Date.now() < fadeDeadline) {
    joined = await canvas.screenshot();
  }
  assert.deepEqual(await pixelAt(page, joined, secondX, secondY), sky, 'A newly placed piece should keep its original color');
  for (const color of seamColors(joined)) {
    assert.deepEqual(color, sky, 'The live guide should not show through joined pieces');
  }
  assert.deepEqual(await selectFilter('Clear filter', null), originalGuide, 'Clearing the filter should restore the original guide');

  await page.setViewportSize({ width: 1500, height: 850 });
  await page.waitForFunction(() => document.querySelector('canvas').height === 850);
  const resized = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, resized, 1450, 800), panelBackground, 'The board panel should fill the resized window');
  await page.setViewportSize({ width: 1320, height: 780 });
  await page.waitForFunction(() => document.querySelector('canvas').height === 780);
  await page.evaluate(() => { window.paintedText = []; });
  await pressHeader(page, 'All puzzles');
  await waitForPicker(page);
  await click(1160, 180);
  await seedNextAttempt(page, 49);
  await playSelection({ size: 32 });
  await waitForText('0 of 32 placed');
  await dragDivider(page, drag, { x: 552 });
  const beforePan = await canvas.screenshot();
  await drag(900, 350, 800, 270);
  const afterPan = await canvas.screenshot();
  const tower = await pixelAt(page, beforePan, 1124, 492);
  assert.notDeepEqual(await pixelAt(page, afterPan, 1124, 492), tower);
  assert.deepEqual(await pixelAt(page, afterPan, 1024, 412), tower, 'The 32-piece artwork should move with both pan axes');
  const pannedLayout = await playLayout(page);
  const piece = pannedLayout.tray[0];
  const drop = pieceTarget(pannedLayout, piece.id, { width: 1024, height: 576, columns: 8, rows: 4 });
  await drag(piece.x, piece.y, drop.x, drop.y);
  await waitForText('1 of 32 placed');
  assert.deepEqual((await readSave(page)).progress.Lighthouse.placedPieceIds, [piece.id]);
  const fit = (await playLayout(page)).fitButton;
  assert.equal(fit.visible, true, 'Panning should show Fit board');
  await click(fit.x + fit.width / 2, fit.y + fit.height / 2);
  const fitted = await canvas.screenshot();
  const fittedLayout = await playLayout(page);
  assert.equal(fittedLayout.fitButton.visible, false);
  assert.equal(fittedLayout.nativeSizeButton.visible, true, 'Only the 1× button should remain after fitting');
  assert.deepEqual(await pixelAt(page, fitted, 900, 205), panelBackground, 'The large board should fit vertically when scaled to the narrowed panel');
  assert.notDeepEqual(await pixelAt(page, fitted, 900, 240), panelBackground, 'The fitted board should be centered');

  await page.setViewportSize({ width: 900, height: 620 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 900);
  await page.evaluate(() => { window.paintedText = []; });
  await pressHeader(page, 'All puzzles');
  await waitForPicker(page);
  await click(460, 180);
  await waitForText('Resume');
  await clickDialog(-6, resumeActionY);
  await seedNextAttempt(page, 1);
  await playSelection({ size: 8 });
  await waitForText('0 of 8 placed');
  const replay = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, replay, 85, 140), sky);
  assert.notDeepEqual(await pixelAt(page, initial, 85, 140), sky, 'Resetting with a fresh seed should change the tray order');
  await page.evaluate(() => { window.paintedText = []; });
  await pressHeader(page, 'All puzzles');
  await waitForPicker(page);
  await click(340, 180);
  await playSelection({ size: 64 });
  await waitForText('0 of 64 placed');
  assert.notDeepEqual(await pixelAt(page, await canvas.screenshot(), 85, 140), [52, 66, 62, 255], 'The 64-piece tray should render its thumbnails');
  assert.deepEqual(errors, []);
});

scenario('the landscape scenes animate on the board', async (t) => {
  const { page, waitForText, errors, playSelection } = await openPuzzle(t, { viewport: { width: 1320, height: 780 } });
  const selections = [
    ['Mountains', 'Meadow'],
    ['Desert', 'Forest'],
    ['Canyon Drift', 'Twilight Ridge'],
    ['Pine Highlands', 'Ember Mesa'],
    ['Afterglow', 'Silver Cloudbank'],
    ['Moonlit Skies', 'Sea of Clouds'],
    ['Birch Glade', 'Fallen Timber'],
    ['Fernwood Grove', 'Amber Woods'],
  ];
  const board = { x: 207, y: 135, width: 1060, height: 570 };
  const emptyGuide = [32, 46, 42, 255];

  for (const title of selections.flat()) {
    await page.evaluate(() => { window.paintedText = []; });
    await openPickerCardByTitle(page, title);
    await playSelection({ connectorStyle: 'Angular', animationSpeed: 'Fast' });
    await waitForText(title);
    await waitForText('0 of 40 placed');
    let firstArtwork;
    let animated = false;
    for (const deadline = Date.now() + 4000; Date.now() < deadline;) {
      const frame = await page.screenshot({ clip: board });
      if (!firstArtwork) {
        const sample = await pixelAt(page, frame, board.width / 2, board.height / 2);
        if (sample.some((channel, index) => channel !== emptyGuide[index])) firstArtwork = frame;
      } else if (!firstArtwork.equals(frame)) {
        animated = true;
        break;
      }
    }
    assert.ok(firstArtwork, `${title} should fill the board guide`);
    assert.ok(animated, `${title} should animate the captured artwork`);
    await page.evaluate(() => { window.paintedText = []; });
    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
  }
  assert.deepEqual(errors, []);
});

scenario('source artwork fills the capture without stretching or enlarging raster layers', async (t) => {
  const { page, waitForText, errors, clickDialog } = await openCompactPuzzle(t, { viewport: { width: 1320, height: 780 } });
  const setups = {
    Windmill: { width: 1456, height: 416, columns: 8, rows: 4 },
    Lighthouse: { width: 832, height: 728, columns: 8, rows: 4 },
    CanyonDrift: { width: 1080, height: 624, columns: 12, rows: 6 },
  };
  await page.evaluate((setups) => {
    const progress = Object.fromEntries(Object.entries(setups).map(([key, size]) => [key, {
      setup: {
        size: { ...size, snapTolerance: 16 }, seed: 233, connectorStyle: 'classic',
        animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false,
      },
      placedPieceIds: ['piece-0-0'], trayOrientations: {},
    }]));
    localStorage.setItem('live-jigsaw.save', JSON.stringify({ version: 6, progress }));
  }, setups);
  await page.reload();
  await waitForText('Windmill');

  const resume = async (key, title) => {
    await page.evaluate(() => { window.paintedText = []; });
    await openPickerCardByTitle(page, title);
    await waitForText('Resume');
    await clickDialog(100, resumeActionY);
    await page.waitForFunction((key) => window.puzzleArtworkScene?.sys.settings.key === key, key);
  };
  const backToPicker = async () => {
    await page.evaluate(() => { window.paintedText = []; });
    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
  };

  for (const key of ['Windmill', 'Lighthouse']) {
    await resume(key, key);
    const transform = await page.evaluate(() => {
      const [artwork] = window.puzzleArtworkScene.children.list;
      return [artwork.x, artwork.y, artwork.scaleX, artwork.scaleY];
    });
    const { width, height } = setups[key];
    const scale = Math.max(width / 512, height / 288);
    assert.deepEqual(transform, [(width - 512 * scale) / 2, (height - 288 * scale) / 2, scale, scale], key);
    await backToPicker();
  }

  const groundTravel = 0.036;
  const scaleForGroundSweep = (width) => width * (1 + 2 * groundTravel) / 1920;
  const canyonSizes = [
    { ...setups.CanyonDrift, scale: scaleForGroundSweep(1080) },
    { width: 1248, height: 540, scale: scaleForGroundSweep(1248) },
    { width: 1920, height: 1080, scale: 1 },
  ];
  for (const [index, { width, height, scale }] of canyonSizes.entries()) {
    if (index > 0) {
      const save = await readSave(page);
      Object.assign(save.progress.CanyonDrift.setup.size, { width, height });
      await page.evaluate((save) => localStorage.setItem('live-jigsaw.save', JSON.stringify(save)), save);
      await page.reload();
      await waitForText('Windmill');
    }
    await resume('CanyonDrift', 'Canyon Drift');
    const { scales, skySize, groundEdges, travel } = await page.evaluate(() => {
      const scene = window.puzzleArtworkScene;
      const layers = scene.children.list;
      const layer = (name) => layers.find((image) => image.texture.key.endsWith(`-${name}`));
      const sky = layer('sky');
      const ground = layer('ground');
      const mesas = layer('distant-mesas');
      const cactus = layer('cactus');
      const [pan] = scene.tweens.getTweens();
      pan.seek(100, 16.6, true);
      const startPan = Math.sin(pan.targets[0].angle);
      const movingLayers = [ground, mesas, cactus];
      const startX = movingLayers.map((image) => image.x);
      pan.seek(3499, 16.6, true);
      const panChange = Math.sin(pan.targets[0].angle) - startPan;
      return {
        scales: layers.map(({ scaleX, scaleY }) => [scaleX, scaleY]),
        skySize: [sky.displayWidth, sky.displayHeight],
        groundEdges: [ground.x - ground.displayWidth / 2, ground.x + ground.displayWidth / 2],
        travel: movingLayers.map((image, index) => (startX[index] - image.x) / panChange),
      };
    });
    const epsilon = 1e-6;
    for (const [x, y] of scales) {
      assert.equal(x, y, 'Parallax layers should not stretch');
      assert.ok(Math.abs(x - scale) < epsilon, 'Scale should retain room for the full sweep without upscaling');
    }
    assert.ok(skySize[0] >= width - epsilon && skySize[1] >= height - epsilon, 'Sky should fill the board');
    const [left, right] = groundEdges;
    assert.ok(left <= epsilon && right >= width - epsilon, 'Ground should not expose a hard edge at full drift');
    const expectedTravel = width === 1920 ? [0, 0, 0.05] : [groundTravel, 0.012, 0.05];
    for (const [index, fraction] of expectedTravel.entries()) {
      assert.ok(Math.abs(travel[index] - width * fraction) < epsilon,
        `Layer ${index} should travel ${fraction} of the board width, traveled ${travel[index] / width}`);
    }
    await backToPicker();
  }
  assert.deepEqual(errors, []);
});

scenario('parallax seeds place both foreground and background artwork', async (t) => {
  const { page, waitForText, errors, playSelection } = await openCompactPuzzle(t, { viewport: { width: 1320, height: 780 } });

  const artworkPosition = async ({ name, title, rowY, matches }, seed) => {
    await openPickerCardByTitle(page, title);
    await waitForText('Animation speed');
    await page.evaluate((seed) => {
      const getRandomValues = crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues = (values) => {
        if (!(values instanceof Uint32Array) || values.length !== 1) return getRandomValues(values);
        crypto.getRandomValues = getRandomValues;
        values[0] = seed;
        return values;
      };
    }, seed);
    await playSelection({ animationSpeed: 'Slow' });
    await waitForText('0 of 8 placed');
    await page.evaluate(async () => {
      for (let frame = 0; frame < 12; frame += 1) await new Promise(requestAnimationFrame);
    });

    const { x, y } = (await playLayout(page)).boardPoint(0, rowY);
    const row = await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 512, height: 1 } });
    const { width, data } = PNG.sync.read(row);
    const artworkPixels = [];
    for (let x = 0; x < width; x += 1) {
      const [red, green, blue] = data.subarray(x * 4, x * 4 + 3);
      if (matches(red, green, blue)) artworkPixels.push(x);
    }
    assert.ok(artworkPixels.length > 0, `The ${name} should be visible for seed ${seed}`);
    const position = (artworkPixels[0] + artworkPixels.at(-1)) / 2 / width;

    await page.evaluate(() => { window.paintedText = []; });
    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
    return position;
  };

  const seededArtwork = [
    {
      name: 'cactus', title: 'Canyon Drift', rowY: 276,
      matches: (red, green, blue) => green > red + 10 && green > blue + 5,
    },
    {
      name: 'sun', title: 'Ember Mesa', rowY: 76,
      matches: (red, green) => red >= 75 && green >= 75,
    },
  ];
  for (const artwork of seededArtwork) {
    const left = await artworkPosition(artwork, 0);
    const right = await artworkPosition(artwork, 2);
    const repeated = await artworkPosition(artwork, 0);
    assert.ok(left < 0.35 && right > 0.65, `Different seeds should move the ${artwork.name} to opposite sides`);
    assert.ok(Math.abs(left - repeated) < 0.05, `The same seed should restore the ${artwork.name}'s position within its pan range`);
  }
  assert.deepEqual(errors, []);
});

function waitForPuzzleLoading(page, message = 'Loading puzzle…') {
  return page.waitForFunction((message) => {
    const play = window.puzzlePickerScene?.sys.game.scene.getScene('PlayPuzzle');
    const spinner = play?.children.getByName('Puzzle loading spinner');
    return play?.children.getByName('Puzzle load status')?.text === message
      && spinner?.visible === (message === 'Loading puzzle…');
  }, message, { timeout: 5000 });
}

function waitForPuzzleArtwork(page) {
  return page.waitForFunction(() => {
    const play = window.puzzlePickerScene?.sys.game.scene.getScene('PlayPuzzle');
    return play?.sys.isActive() && !play.children.getByName('Puzzle load status')
      && !play.children.getByName('Puzzle loading spinner');
  });
}

scenario('switching between puzzles and the picker releases scene resources', async (t) => {
  const { page, errors, playSelection } = await openPuzzle(t, { viewport: { width: 1320, height: 1024 } },
    `${currentSizesPuzzlePath}&artworkLifecycle`);
  const staticArtwork = 'Adrift in Dreams';
  const pickerCard = (title) => page.waitForFunction((title) => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const card = panel.getElement('panel.cards').getChildren()
      .find((card) => card.getChildren().some(({ text }) => text === title));
    const preview = card?.getChildren().find(({ type, visible }) => type === 'RenderTexture' && visible);
    if (!preview) return;
    const { centerX: x, centerY: y } = preview.getBounds();
    return { x, y };
  }, title, { timeout: 5000 }).then((handle) => handle.jsonValue());
  const textureKeys = () => page.evaluate(() => window.puzzlePickerScene.textures.getTextureKeys());
  const isGameplayTexture = (key) => key === 'adrift-in-dreams' || key === 'live-puzzle-output'
    || key.startsWith('hex-coast-') && key !== 'hex-coast-preview'
    || key.startsWith('medieval-village-artwork');
  const retainedTextures = [];
  const retainedPickerObjects = [];
  let retainedDialogData;

  for (const [title, artworkKey] of [
    [staticArtwork, 'adrift-in-dreams'], ['Hex Coast', 'hex-coast-terrain'],
    ['Medieval Village', 'medieval-village-artwork'], [staticArtwork, 'adrift-in-dreams'],
  ]) {
    const { x, y } = await pickerCard(title);
    const pickerObjects = await page.evaluateHandle(() => {
      const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
      return panel.getElement('panel.cards').getAllChildren();
    });
    await page.mouse.click(x, y);
    await seedNextAttempt(page, 233);
    await playSelection();
    await waitForPuzzleArtwork(page);
    retainedPickerObjects.push(...await pickerObjects.evaluate((objects) =>
      objects.filter(({ scene }) => scene).map(({ type }) => type)));
    await pickerObjects.dispose();
    const keys = await textureKeys();
    assert.ok(keys.includes(artworkKey));
    assert.ok(keys.includes('live-puzzle-output'));
    if (title === 'Medieval Village') {
      assert.ok(keys.some((key) => key.startsWith(`${artworkKey}-building-`)));
      assert.ok(keys.some((key) => key.startsWith(`${artworkKey}-blades-`)));
    }

    if (title === staticArtwork && !retainedDialogData) {
      await pressHeader(page, 'Settings');
      await pressSetting(page, 'Return to game');
      await waitForDialogClosed(page, 'Settings');
      await pressHeader(page, 'Artwork details');
      await clickControl(page, { sceneKey: 'PlayInfo', text: 'Close', action: true });
      await page.waitForFunction(() => !window.puzzlePickerScene.sys.game.scene.isActive('PlayInfo'));
      retainedDialogData = await page.evaluate(() => ['Settings', 'PlayInfo'].map((key) => {
        const dialog = window.puzzlePickerScene.sys.game.scene.getScene(key);
        return Object.keys(dialog.sys.settings.data);
      }));
    }

    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
    await pickerCard(title);
    const pickerTextures = await textureKeys();
    assert.ok(pickerTextures.includes('adrift-in-dreams-preview'));
    retainedTextures.push(...pickerTextures.filter(isGameplayTexture));
  }

  assert.deepEqual(errors, []);
  assert.deepEqual(retainedPickerObjects, [], 'Mounted picker cards and their descendants must be destroyed on shutdown');
  assert.deepEqual({ retainedTextures, retainedDialogData }, { retainedTextures: [], retainedDialogData: [[], []] });
}, 40_000);

scenario('destroying a dynamic texture releases all its WebGL texture wrappers', async (t) => {
  const { page } = await openPuzzle(t);
  await waitForPicker(page);
  const { before, after } = await page.evaluate(() => {
    const { textures, renderer } = window.puzzlePickerScene.sys.game;
    const before = renderer.glTextureWrappers.length;
    const texture = textures.addDynamicTexture('texture-lifecycle-test', 64, 64);
    texture.fill(0xffffff).render();
    textures.remove(texture);
    return { before, after: renderer.glTextureWrappers.length };
  });
  assert.equal(after, before);
});

scenario('the full-HD medieval village shows shared loading and animates after reopening', async (t) => {
  const { page, waitForText, errors, clickDialog } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, reducedMotion: 'reduce',
  });
  await saveFullHDPuzzle(page, 'MedievalVillage', 233);
  await waitForText('Windmill');
  const atlas = /medievalRTS_spritesheet[^/]*\.png(?:\?|$)/;
  const loading = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());

  const openVillage = async () => {
    await page.evaluate(() => { window.paintedText = []; });
    await scrollPickerTo(page, 1210);
    await page.mouse.click(340, 600);
    await waitForText('Resume');
    await clickDialog(100, resumeActionY);
    await waitForText('Medieval Village');
    await waitForText('1 of 32 placed');
  };

  const failAtlas = (route) => route.fulfill({ status: 503 });
  await page.route(atlas, failAtlas);
  await openVillage();
  await waitForPuzzleLoading(page, 'Could not load the puzzle.');
  const spinner = () => page.evaluateHandle(() => window.puzzlePickerScene.sys.game.scene.getScene('PlayPuzzle')
    .children.getByName('Puzzle loading spinner'));
  const staticSpinner = await spinner();
  const drawCommands = (graphic) => graphic.evaluate(({ commandBuffer }) => commandBuffer);
  const staticCommands = await drawCommands(staticSpinner);
  assert.ok(staticCommands.includes(0x71897e), 'Draws the Forest outline');
  assert.ok(!staticCommands.includes(0xc7e1d1), 'Reduced motion disables the pulse');
  await pressHeader(page, 'All puzzles');
  await waitForPicker(page);
  await page.unroute(atlas, failAtlas);
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  await page.route(atlas, async (route) => {
    loading.resolve();
    await release.promise;
    await route.abort();
  });
  await openVillage();
  await loading.promise;
  await waitForPuzzleLoading(page);
  const animatedSpinner = await spinner();
  const firstFrame = await drawCommands(animatedSpinner);
  assert.ok(firstFrame.includes(0xc7e1d1), 'Draws the Forest pulse');
  await page.waitForFunction(({ graphic, firstFrame }) => graphic.commandBuffer.some((value, index) => value !== firstFrame[index]),
    { graphic: animatedSpinner, firstFrame });
  assert.equal(await animatedSpinner.evaluate(({ rotation }) => rotation), 0, 'Only the pulse moves');
  await openGraphicsSettings(page);
  await pressSetting(page, 'Slate');
  const slateFrame = await drawCommands(animatedSpinner);
  assert.ok(slateFrame.includes(0x829ab6) && slateFrame.includes(0xc8def8), 'The spinner updates to the Slate theme');
  await pressSetting(page, 'Done');
  await waitForDialogClosed(page, 'Settings');

  await pressHeader(page, 'All puzzles');
  await waitForPicker(page);
  assert.equal(await animatedSpinner.evaluate(({ scene }) => scene), undefined, 'Leaving destroys the spinner');
  // Returning to the picker can cancel the browser request before the held route resumes.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  release.resolve();

  await openVillage();
  await waitForPuzzleArtwork(page);
  const landscape = await page.evaluate(() => {
    const scene = window.puzzlePickerScene.sys.game.scene.getScene('MedievalVillage');
    const village = scene.children.list.find(({ type }) => type === 'Container');
    const plazaTiles = village.list.filter(({ frame }) => /^medievalTile_1[56]\.png$/.test(frame?.name)).length;
    const cropTiles = village.list.filter(({ frame }) => /^medievalTile_5[56]\.png$/.test(frame?.name)).length;
    const woodlandTiles = village.list.filter(({ frame }) => /^medievalTile_4[1-8]\.png$/.test(frame?.name)).length;
    const trees = village.list.find(({ type }) => type === 'Container').list
      .filter(({ frame }) => /^medievalEnvironment_(0[1-3]|21)\.png$/.test(frame?.name)).length;
    const trails = village.getByName('Village footpaths');
    return { plazaTiles, cropTiles, woodlandTiles, trees, hasTrails: Boolean(trails) };
  });
  const { trees, ...ground } = landscape;
  assert.deepEqual(ground, { plazaTiles: 1, cropTiles: 8, woodlandTiles: 0, hasTrails: false });
  assert.ok(trees > 50, 'The scene draws the forest as individual tree images');
  const board = { x: 197, y: 90, width: 1060, height: 660 };
  const before = await page.screenshot({ clip: board });
  await page.evaluate(async () => {
    for (let frame = 0; frame < 12; frame += 1) await new Promise(requestAnimationFrame);
  });
  const after = await page.screenshot({ clip: board });
  assert.ok(!before.equals(after), 'The captured village should animate');
  const workplaces = await page.evaluate(() => {
    const scene = window.puzzlePickerScene.sys.game.scene.getScene('MedievalVillage');
    const village = scene.children.list.find(({ type }) => type === 'Container');
    const scenery = village.list.find(({ type }) => type === 'Container');
    const farmer = scenery.getByName('farm worker');
    const merchant = scenery.getByName('market worker');
    if (!farmer || !merchant) return null;

    const groundAt = ({ x, y }) => village.list.find((tile) =>
      tile.frame?.name.startsWith('medievalTile_') && tile.x <= x && tile.y <= y
      && x < tile.x + 32 && y < tile.y + 32)?.frame.name;
    let visitedField = false;
    let visitedMarket = false;
    for (let time = 0; time < 120_000 && !(visitedField && visitedMarket); time += 500) {
      scene.update(time, 500);
      visitedField ||= /^medievalTile_5[56]\.png$/.test(groundAt(farmer));
      visitedMarket ||= /^medievalTile_1[56]\.png$/.test(groundAt(merchant));
    }
    return { visitedField, visitedMarket };
  });
  assert.deepEqual(workplaces, { visitedField: true, visitedMarket: true });
  assert.deepEqual(errors, []);
});

scenario('Hex Coast labels its primary and additional license links', async (t) => {
  const { page, waitForText, errors, playSelection } = await openPuzzle(t, { viewport: { width: 1320, height: 1024 } },
    `${currentSizesPuzzlePath}&artworkLifecycle`);
  const preview = await page.waitForFunction(() => {
    const panel = window.puzzlePickerScene?.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const card = panel?.getElement('panel.cards').getChildren()
      .find((card) => card.getChildren().some(({ text }) => text === 'Hex Coast'));
    const artwork = card?.getChildren().find(({ type, visible }) => type === 'RenderTexture' && visible);
    if (!artwork) return;
    const { centerX: x, centerY: y } = artwork.getBounds();
    return { x, y };
  });
  const { x, y } = await preview.jsonValue();
  await page.mouse.click(x, y);
  await playSelection();
  await waitForPuzzleArtwork(page);
  await pressHeader(page, 'Artwork details');
  await waitForText('License');
  await assertCreditOpensNewTab(page, 'PlayInfo', 'https://kenney.nl/support', { text: 'Kenney.nl CC0' });
  await assertCreditOpensNewTab(page, 'PlayInfo', 'https://creativecommons.org/publicdomain/zero/1.0/', { text: 'Additional' });
  assert.deepEqual(errors, []);
});

scenario('Hex Coast captures continuous roads and animated water', async (t) => {
  const { page, waitForText, errors, clickDialog } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  });
  await saveFullHDPuzzle(page, 'HexCoast', 42);
  await waitForText('Windmill');
  const atlasLoaded = (name) => page.waitForResponse((response) =>
    new RegExp(`/${name}-[^/]+\\.png$`).test(response.url()) && response.ok());
  const atlases = Promise.all([atlasLoaded('fullTiles'), atlasLoaded('buildings')]);
  await scrollPickerTo(page, 1210);
  await page.mouse.click(935, 600);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  const [[terrain]] = await Promise.all([atlases, waitForText('1 of 32 placed')]);
  const atlas = readFileSync(new URL('../src/puzzles/hexCoast/assets/fullTiles.xml', import.meta.url), 'utf8');
  const unpadded = await page.evaluate(async ({ url, atlas }) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgba = new Uint32Array(pixels.buffer);
    const at = (x, y) => x >= 0 && x < canvas.width && y >= 0 && y < canvas.height
      ? rgba[y * canvas.width + x] : undefined;
    const frames = new DOMParser().parseFromString(atlas, 'text/xml').querySelectorAll('SubTexture');
    return Array.from(frames).filter((frame) => {
      const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((key) => Number(frame.getAttribute(key)));
      const right = x + width - 1;
      const bottom = y + height - 1;
      for (let row = y; row <= bottom; row += 1) {
        if (at(x - 1, row) !== at(x, row) || at(right + 1, row) !== at(right, row)) return true;
      }
      for (let column = x; column <= right; column += 1) {
        if (at(column, y - 1) !== at(column, y) || at(column, bottom + 1) !== at(column, bottom)) return true;
      }
      return false;
    }).map((frame) => frame.getAttribute('name'));
  }, { url: terrain.url(), atlas });
  assert.deepEqual(unpadded, [], 'Terrain frames should repeat their edge pixels for linear filtering');

  const board = { x: 197, y: 90, width: 1060, height: 660 };
  await page.waitForFunction(() => window.paintedText.filter((text) => text === 'Hex Coast').length >= 2);
  await page.waitForTimeout(200);
  const before = await page.screenshot({ clip: board });
  const { width, data } = PNG.sync.read(before);
  let longestRoad = 0;
  for (let y = 0; y < board.height; y += 1) {
    let run = 0;
    for (let x = 0; x < width; x += 1) {
      const pixel = (y * width + x) * 4;
      const red = data[pixel], green = data[pixel + 1], blue = data[pixel + 2];
      // Sample the road color as displayed at 22% opacity over Forest's neutral backing.
      const road = Math.abs(red - 83) <= 2 && Math.abs(green - 75) <= 2 && Math.abs(blue - 60) <= 2;
      run = road ? run + 1 : 0;
      longestRoad = Math.max(longestRoad, run);
    }
  }
  assert.ok(longestRoad >= 64, `A horizontal road should cover a full native hex, got ${longestRoad}px`);
  await page.evaluate(async () => {
    for (let frame = 0; frame < 12; frame += 1) await new Promise(requestAnimationFrame);
  });
  const after = await page.screenshot({ clip: board });
  assert.ok(!before.equals(after), 'Water movement should change the captured puzzle');
  assert.deepEqual(errors, []);
});

scenario('Graphics settings applies and remembers the frame rate limit', async (t) => {
  const { page, errors } = await openPuzzle(t, { viewport: { width: 375, height: 640 }, hasTouch: true, isMobile: true });
  const expectLimit = async (limit) => {
    const actual = await page.evaluate(() => {
      const { fpsLimit, hasFpsLimit } = window.puzzlePickerScene.sys.game.loop;
      return { fpsLimit, hasFpsLimit };
    });
    assert.deepEqual(actual, { fpsLimit: limit, hasFpsLimit: limit > 0 });
  };
  const expectSelected = async (label) => {
    const selected = await page.evaluate(() => {
      const scene = window.puzzlePickerScene.sys.game.scene.getScene('Settings');
      const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
      return dialog.getAllChildren().filter((control) => ['20', '30', '60', 'Max'].includes(control.text)
        && control.getElement?.('background')?.lineWidth === 2).map(({ text }) => text);
    });
    assert.deepEqual(selected, [label]);
  };

  await waitForPicker(page);
  await expectLimit(0);
  await openGraphicsSettings(page, true);
  await uiControl(page, { sceneKey: 'Settings', text: 'Max' });
  await expectSelected('Max');
  for (const [label, limit] of [['30', 30], ['60', 60], ['20', 20]]) {
    await pressSetting(page, label, true);
    await expectLimit(limit);
    await expectSelected(label);
    assert.equal((await readSave(page)).settings.frameRateLimit, limit);
  }

  await page.reload();
  await waitForPicker(page);
  await expectLimit(20);
  await openGraphicsSettings(page, true);
  await uiControl(page, { sceneKey: 'Settings', text: 'Max' });
  await expectSelected('20');
  await pressSetting(page, 'Max', true);
  await expectLimit(0);
  await expectSelected('Max');
  assert.equal((await readSave(page)).settings.frameRateLimit, 0);
  await pressSetting(page, 'Done', true);
  await waitForDialogClosed(page, 'Settings');
  assert.deepEqual(errors, []);
});

scenario('picker Settings remembers the theme and filter on a narrow touch screen', async (t) => {
  const { page, canvas, waitForText, errors, clickSetting } = await openPuzzle(t, {
    viewport: { width: 375, height: 640 }, hasTouch: true, isMobile: true,
  });
  await waitForPicker(page);
  const previewY = await page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [firstCard] = panel.getElement('panel.cards').getChildren();
    return Math.round(firstCard.y + 65);
  });
  const forest = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, forest, 5, 105), [38, 58, 54, 255]);
  await openGraphicsSettings(page, true);
  await waitForText('Color theme');
  await clickSetting('Slate');
  await clickSetting('Done');
  await waitForDialogClosed(page, 'Settings');
  await openGameSettings(page, true);
  await clickSetting('Faded');
  await clickSetting('Done');
  const slate = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, slate, 5, 105), [39, 51, 68, 255]);
  assert.deepEqual(await pixelAt(page, slate, 5, 130), [39, 51, 68, 255], 'The Phaser canvas background should change too');
  assert.deepEqual(await pixelAt(page, slate, 75, previewY), await pixelAt(page, forest, 75, previewY), 'Preview artwork should keep its colors');
  await page.reload();
  await waitForPicker(page);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 5, 105), [39, 51, 68, 255]);
  await openGameSettings(page, true);
  await waitForText('Faded');
  const faded = await uiControl(page, { sceneKey: 'Settings', text: 'Faded' });
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), faded.x - faded.width / 4, faded.y + faded.height / 4),
    [76, 102, 135, 255], 'The saved filter should use the Slate selected tile fill after reload');
  await clickSetting('Done');
  await waitForDialogClosed(page, 'Settings');
  await openGraphicsSettings(page, true);
  await clickSetting('Dark');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('live-jigsaw.save')).settings.theme === 'Dark');
  await clickSetting('Done');
  const dark = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, dark, 5, 105), [33, 33, 33, 255]);
  assert.deepEqual(await pixelAt(page, dark, 75, previewY), await pixelAt(page, forest, 75, previewY), 'Dark should preserve preview artwork');
  await page.reload();
  await waitForPicker(page);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 5, 105), [33, 33, 33, 255]);
  await openGraphicsSettings(page, true);
  await waitForText('Rose');
  await clickSetting('Rose');
  assert.equal((await readSave(page)).settings.theme, 'Rose');
  await clickSetting('Done');
  const rose = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, rose, 5, 105), [250, 233, 238, 255]);
  assert.deepEqual(await pixelAt(page, rose, 75, previewY), await pixelAt(page, forest, 75, previewY), 'Rose should preserve preview artwork');
  await page.reload();
  await waitForPicker(page);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 5, 105), [250, 233, 238, 255]);
  await openGraphicsSettings(page, true);
  await clickSetting('Light');
  assert.equal((await readSave(page)).settings.theme, 'Light');
  await clickSetting('Done');
  const light = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, light, 5, 105), [245, 246, 248, 255]);
  assert.deepEqual(await pixelAt(page, light, 75, previewY), await pixelAt(page, forest, 75, previewY), 'Light should preserve preview artwork');
  await page.reload();
  await waitForPicker(page);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 5, 105), [245, 246, 248, 255]);
  await page.evaluate(() => {
    localStorage.removeItem('live-jigsaw.save');
    localStorage.setItem('live-jigsaw.theme', 'Slate');
    localStorage.setItem('live-jigsaw.puzzle-filter', 'sepia');
  });
  await page.reload();
  await waitForPicker(page);
  assert.deepEqual((await readSave(page)).settings, {
    theme: 'Slate', filter: 'sepia', trayFractions: { vertical: 0, horizontal: 0 }, allowLoosePiecesOnBoard: false,
    pickerPreviewSize: 'Full', piecePlacementEffect: 'Classic', gameSounds: { enabled: true, volume: 1 },
    music: { autoplay: false, volume: 0.35 }, frameRateLimit: 0, settingsWizardCompleted: false,
    showEarnedBadgesOnPuzzleCard: true,
  });
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 5, 105), [39, 51, 68, 255]);
  assert.deepEqual(errors, []);
});

scenario('older saves migrate with settings, options, progress, and history intact', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog } = await openPuzzle(t, { viewport: { width: 1320, height: 780 } });
  const size = { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 28 };
  const setup = {
    size: { label: 'Classic', ...size },
    seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal',
  };
  const original = {
    version: 1,
    settings: { theme: 'Slate', filter: 'sepia', trayPosition: 'Right' },
    recentOptions: { sizeLabel: 'Classic', connectorStyle: 'classic', animationSpeed: 'Normal' },
    progress: { Windmill: { setup, placedPieceIds: ['piece-0-0'] } },
    history: { Lighthouse: [{ setup, completedAt: '2025-01-01T12:00:00.000Z' }] },
  };
  const storeSave = (data) => page.evaluate((value) => localStorage.setItem('live-jigsaw.save', JSON.stringify(value)), data);
  const trayFractions = { vertical: 0, horizontal: 0 };
  const settings = { ...original.settings, trayFractions };
  const gameSounds = { enabled: true, volume: 1 };
  const music = { autoplay: false, volume: 0.35 };
  const frameRateLimit = 0;
  const migratedSettings = {
    ...settings, allowLoosePiecesOnBoard: false, pickerPreviewSize: 'Full', piecePlacementEffect: 'Classic',
    gameSounds, music, frameRateLimit, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard: true,
  };
  const sequentialCompletion = {
    setup: { ...setup, challengeMode: 'sequential' }, completedAt: '2025-01-02T12:00:00.000Z',
  };
  const version3 = {
    ...original,
    version: 3,
    settings,
    recentOptions: { ...original.recentOptions, challengeMode: 'standard' },
    progress: { Windmill: { ...original.progress.Windmill, setup: { ...setup, challengeMode: 'standard' } } },
    history: { Lighthouse: [
      { ...original.history.Lighthouse[0], setup: { ...setup, challengeMode: 'standard' } },
      sequentialCompletion,
    ] },
  };
  const version4 = {
    ...version3,
    version: 4,
    recentOptions: { ...version3.recentOptions, sizeLabel: 'Large', challengeMode: 'none' },
    progress: { Windmill: { ...original.progress.Windmill, setup: { ...setup, challengeMode: 'none' } } },
    history: { Lighthouse: [
      { ...original.history.Lighthouse[0], setup: { ...setup, challengeMode: 'none' } },
      sequentialCompletion,
    ] },
  };
  const noneSetupV5 = { ...setup, size, challengeMode: 'none' };
  const sequentialSetupV5 = { ...sequentialCompletion.setup, size };
  const version5 = {
    ...version4,
    version: 5,
    recentOptions: { pieceCount: 32, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none' },
    progress: { Windmill: { ...original.progress.Windmill, setup: noneSetupV5 } },
    history: { Lighthouse: [
      { ...original.history.Lighthouse[0], setup: noneSetupV5 },
      { ...sequentialCompletion, setup: sequentialSetupV5 },
    ] },
  };
  const noneSetup = { ...noneSetupV5, pieceRotation: false };
  const { size: _size, ...completionSetup } = noneSetup;
  const legacyHistory = { Lighthouse: [{ ...original.history.Lighthouse[0], setup: { ...completionSetup, targetTier: 420 } }] };
  const legacyRewards = { Lighthouse: ['wood', 'gold'] };
  for (const previous of [original, { ...original, version: 2, settings }, version3, version4, version5]) {
    await storeSave(previous);
    await page.reload();
    await waitForText('Completed');
    await waitForText('1 of 8 placed');
    assert.deepEqual(await readSave(page), {
      version: saveVersion,
      settings: migratedSettings,
      recentOptions: {
        pieceCount: previous.version >= 4 ? 40 : 8, connectorStyle: 'classic', animationSpeed: 'Normal',
        challengeMode: 'none', pieceRotation: false, pieceShape: 'square',
      },
      progress: { Windmill: { ...original.progress.Windmill, setup: { ...noneSetup, targetTier: null }, trayOrientations: {}, parkedGroups: [] } },
      history: { Lighthouse: [
        { ...original.history.Lighthouse[0], setup: { ...completionSetup, targetTier: null } },
        ...(previous.version >= 3 ? [{ ...sequentialCompletion, setup: { ...completionSetup, targetTier: null, challengeMode: 'sequential' } }] : []),
      ] },
      rewards: { Lighthouse: previous.version >= 3 ? ['wood', 'glass'] : ['wood'] },
    });
  }
  const hasStatusInk = (screenshot, left, top, right, bottom) => {
    const { width, data } = PNG.sync.read(screenshot);
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        const offset = (y * width + x) * 4;
        if (data[offset] >= 235 && data[offset + 1] >= 240 && data[offset + 2] >= 247) return true;
      }
    }
    return false;
  };
  const firstArtworkBottom = () => page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [card] = panel.getElement('panel.cards').getChildren();
    return Math.round(card.getChildren().find(({ type }) => type === 'RenderTexture').getBounds().bottom);
  });
  const wideArtworkBottom = await firstArtworkBottom();
  assert.ok(hasStatusInk(await canvas.screenshot(), 478, wideArtworkBottom + 42, 633, wideArtworkBottom + 59),
    'Status should align to the right on a wide card');
  await page.setViewportSize({ width: 320, height: 780 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 320);
  const artworkBottom = await firstArtworkBottom();
  assert.ok(hasStatusInk(await canvas.screenshot(), 30, artworkBottom + 62, 185, artworkBottom + 84),
    'Status should have its own line on a narrow card');
  await page.setViewportSize({ width: 1320, height: 780 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 1320);
  await canvas.screenshot();
  await page.mouse.click(340, 180);
  await waitForText('Resume');
  await waitForText('Challenge mode: None');

  const legacySize = { width: 1792, height: 1008, columns: 28, rows: 14, snapTolerance: 16 };
  const legacySetup = { ...noneSetup, size: legacySize };
  const version6 = {
    version: 6, settings,
    recentOptions: { ...version5.recentOptions, pieceCount: 392, pieceRotation: false },
    progress: { Windmill: { setup: legacySetup, placedPieceIds: ['piece-0-0'], trayOrientations: {} } },
    history: { Lighthouse: [{ ...original.history.Lighthouse[0], setup: legacySetup }] },
  };
  await storeSave(version6);
  await page.reload();
  await waitForText('Completed');
  await waitForText('1 of 392 placed');
  assert.deepEqual(await readSave(page), {
    ...version6, version: saveVersion, settings: migratedSettings,
    progress: { Windmill: { ...version6.progress.Windmill, setup: { ...legacySetup, targetTier: 420 }, parkedGroups: [] } },
    history: legacyHistory, rewards: legacyRewards,
    recentOptions: { ...version6.recentOptions, pieceCount: 420, pieceShape: 'square' },
  });
  await clickDialog(-320, -210);
  await waitForText('Resume');
  await page.evaluate(() => { window.paintedText = []; });
  await clickDialog(96, resumeActionY);
  await waitForText('1 of 392 placed');

  const version7 = {
    ...version6, version: 7,
    recentOptions: { ...version6.recentOptions, pieceCount: 288, pieceShape: 'horizontal-long' },
  };
  await storeSave(version7);
  await page.reload();
  await waitForText('Completed');
  await waitForText('1 of 392 placed');
  assert.deepEqual(await readSave(page), {
    ...version7, version: saveVersion, settings: migratedSettings,
    progress: { Windmill: { ...version7.progress.Windmill, setup: { ...legacySetup, targetTier: 420 }, parkedGroups: [] } },
    history: legacyHistory, rewards: legacyRewards,
    recentOptions: { ...version7.recentOptions, pieceCount: 300 },
  });

  const rotating = createPuzzle(size, 'classic', 42, 'none', true);
  const first = rotating.trayPieces[0];
  while (rotating.orientationOf(first.id) !== 0) rotating.turnPiece(first.id);
  rotating.drop(first.id, first.target);
  rotating.turnPiece(rotating.trayPieces[0].id);
  const version8 = {
    ...version7, version: 8,
    settings: { ...settings, trayFractions: { vertical: 0.36, horizontal: 0.18 } },
    progress: { Windmill: { setup: { ...noneSetup, pieceRotation: true }, ...rotating.snapshot() } },
  };
  await storeSave(version8);
  await page.reload();
  await waitForText('Completed');
  await waitForText('1 of 8 placed');
  const rotatedProgress = { Windmill: { ...version8.progress.Windmill, setup: { ...version8.progress.Windmill.setup, targetTier: null }, parkedGroups: [] } };
  assert.deepEqual(await readSave(page), {
    ...version8, version: saveVersion, settings: { ...migratedSettings, trayFractions: version8.settings.trayFractions },
    progress: rotatedProgress, history: legacyHistory, rewards: legacyRewards,
  });

  const version9 = {
    ...version8, version: 9, settings: { ...version8.settings, missedDropMode: 'park-on-board' },
    progress: { Windmill: { ...version8.progress.Windmill, parkedGroups: [] } },
  };
  const version10 = {
    ...version9, version: 10, settings: { ...version8.settings, allowLoosePiecesOnBoard: true },
  };
  const version12 = { ...version10, version: 12, settings: { ...version10.settings, pickerPreviewSize: 'Full' } };
  const version13 = { ...version12, version: 13, settings: { ...version12.settings, piecePlacementEffect: 'Classic' } };
  const version14 = { ...version13, version: 14, settings: { ...version13.settings, gameSounds: { enabled: false, volume: 0.6 } } };
  const version15 = { ...version14, version: 15, settings: { ...version14.settings, music: { autoplay: false, volume: 0.7 } } };
  for (const previous of [version9, version10, version12, version13, version14, version15]) {
    await storeSave(previous);
    await page.reload();
    await waitForText('Completed');
    await waitForText('1 of 8 placed');
    assert.deepEqual(await readSave(page), {
      ...version13, version: saveVersion,
      settings: {
        ...version13.settings, gameSounds: previous.settings.gameSounds ?? gameSounds,
        music: previous.settings.music ?? music, frameRateLimit, settingsWizardCompleted: false, showEarnedBadgesOnPuzzleCard: true,
      },
      progress: rotatedProgress, history: legacyHistory, rewards: legacyRewards,
    });
  }

  const version17 = { ...version15, version: 17, settings: { ...version15.settings, frameRateLimit: 30, settingsWizardCompleted: true } };
  await storeSave(version17);
  await page.reload();
  await waitForText('1 of 8 placed');
  const migrated = { ...version17, version: saveVersion, settings: { ...version17.settings, showEarnedBadgesOnPuzzleCard: true },
    progress: rotatedProgress, history: legacyHistory, rewards: legacyRewards };
  assert.deepEqual(await readSave(page), migrated);
  await page.reload();
  await waitForText('1 of 8 placed');
  assert.deepEqual(await readSave(page), migrated);

  const future = { ...original, version: 99, futureField: { keep: true } };
  await storeSave(future);
  await page.reload();
  await waitForText('Windmill');
  await openGraphicsSettings(page);
  await waitForText('Color theme');
  await pressSetting(page, 'Dark');
  await pressSetting(page, 'Done');
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 5, 105), [33, 33, 33, 255], 'The new setting should apply in memory');
  assert.deepEqual(await readSave(page), future, 'A settings change should leave a newer save intact');
  assert.deepEqual(errors, []);
});

const firstMusicTrack = 'scepter-of-the-celestial-guardian';
const secondMusicTrack = 'winds-of-destiny';
const lastMusicTrack = 'bards-ballad';
const musicAsset = /\/\d+(?:%20| )-.*\.(?:ogg|mp3)$/;

async function openMusicTestPage(t, setup, options = {}) {
  await buildCompactFixture();
  const game = await openGamePage(t, { viewport: { width: 1320, height: 780 }, ...options },
    ['--autoplay-policy=document-user-activation-required']);
  const { page, origin } = game;
  const requests = [];
  page.on('request', (request) => {
    if (musicAsset.test(request.url())) requests.push(decodeURIComponent(request.url()));
  });
  await page.addInitScript(({ version, autoplay }) => {
    if (autoplay && !localStorage.getItem('live-jigsaw.save')) localStorage.setItem('live-jigsaw.save', JSON.stringify({
      version, settings: { music: { autoplay: true } },
    }));
  }, { version: saveVersion, autoplay: options.autoplay ?? true });
  await setup?.(page);
  await page.goto(`${origin}${compactPuzzlePath}?landing&musicTest`);
  const cdp = await page.context().newCDPSession(page);
  const waitForMusic = async (status, id) => {
    // Playwright's page evaluations grant user activation, which can unlock audio on startup.
    const expression = `(() => {
      const scene = window.puzzleLandingScene?.sys.game.scene.getScene('MusicPlayer');
      return scene?.sys.isActive() && scene.playbackStatus === ${JSON.stringify(status)}
        && scene.currentTrack.track.id === ${JSON.stringify(id)};
    })()`;
    for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
      const { result } = await cdp.send('Runtime.evaluate', { expression, userGesture: false, returnByValue: true });
      if (result.value) return;
      await delay(25);
    }
    const actual = await state().catch((error) => error.message);
    assert.fail(`Expected music ${status} (${id}); got ${JSON.stringify({ actual, requests, errors: game.errors })}`);
  };
  const state = () => page.evaluate(() => {
    const scene = window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer');
    const sounds = scene.sound.getAll().filter(({ key }) => key.startsWith('music:'));
    return {
      status: scene.playbackStatus, visible: scene.sys.isVisible(), input: scene.input.enabled,
      id: scene.currentTrack.track.id, ...scene.progress,
      master: scene.sound.volume, volume: sounds[0]?.volume,
      soundKeys: sounds.map(({ key }) => key.split(':').at(-1)),
      cacheKeys: scene.cache.audio.getKeys().filter((key) => key.startsWith('music:')).map((key) => key.split(':').at(-1)),
    };
  });
  const transport = (method, value) => page.evaluate(({ method, value }) => {
    window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer')[method](value);
  }, { method, value });
  return { ...game, requests, waitForMusic, state, transport };
}

async function openMusicPanel(page, ownerKey, touch = false) {
  await clickControl(page, { sceneKey: ownerKey, name: 'Settings' }, touch);
  await pressSetting(page, 'Music player', touch);
  await page.waitForFunction((key) => {
    const { scene } = window.puzzleLandingScene.sys.game;
    return !scene.isActive('Settings') && scene.isVisible('MusicPlayer') && !scene.getScene(key).input.enabled;
  }, ownerKey, { timeout: 4000 });
}

async function closeMusicPanel(page, ownerKey) {
  await clickControl(page, { sceneKey: 'MusicPlayer', text: 'Done', action: true });
  await page.waitForFunction((key) => window.puzzleLandingScene.sys.game.scene.getScene(key).input.enabled,
    ownerKey, { timeout: 4000 });
}

function waitForMusicVolume(page, volume) {
  return page.waitForFunction((value) => {
    const track = window.puzzleLandingScene.sys.game.sound.getAllPlaying().find(({ key }) => key.startsWith('music:'));
    return track && Math.abs(track.volume - value) < 1e-6;
  }, volume, { timeout: 4000 });
}

function waitForMusicCache(page, tracks) {
  return page.waitForFunction((expected) => {
    const { cache, load } = window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer');
    const ids = cache.audio.getKeys().filter((key) => key.startsWith('music:')).map((key) => key.split(':').at(-1));
    return !load.isLoading() && ids.length === expected.length && expected.every((id) => ids.includes(id));
  }, tracks, { polling: 50, timeout: 5000 });
}

async function assertUnderlined(page, sceneKey, name) {
  const underlined = await page.evaluate(({ sceneKey, name }) => {
    const scene = (window.puzzlePickerScene ?? window.puzzleLandingScene).sys.game.scene.getScene(sceneKey);
    const objects = scene.children.list.find(({ type }) => type === 'rexDialog')?.getAllChildren() ?? scene.children.list;
    const { canvas, context, text } = objects.find((object) => object.name === name && object.input?.enabled);
    const textWidth = Math.floor(context.measureText(text).width);
    if (textWidth === 0) return false;
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y++) {
      let painted = 0;
      for (let x = 0; x < textWidth; x++) {
        if (data[(y * canvas.width + x) * 4 + 3] > 0) painted++;
      }
      if (painted >= textWidth * 0.95) return true;
    }
    return false;
  }, { sceneKey, name });
  assert.ok(underlined, `${name} should draw an underline across the text`);
}

scenario('music player exposes transport and preferences without interrupting playback between screens', async (t) => {
  const { page, waitForMusic, state, waitForText, errors } = await openMusicTestPage(t, (page) => page.addInitScript((version) => {
    if (!localStorage.getItem('live-jigsaw.save')) localStorage.setItem('live-jigsaw.save', JSON.stringify({
      version, settings: { music: { autoplay: false, volume: 0.35 }, gameSounds: { enabled: false, volume: 0.6 } },
    }));
  }, saveVersion), { autoplay: false });
  const press = (name) => clickControl(page, { sceneKey: 'MusicPlayer', name });
  const prefer = (name) => clickControl(page, { sceneKey: 'MusicPlayer', name });
  const panelState = () => page.evaluate(() => {
    const landing = window.puzzleLandingScene;
    const music = landing.sys.game.scene.getScene('MusicPlayer');
    return {
      children: music.children.length, escape: music.input.keyboard.listenerCount('keydown-ESC'),
      updates: music.events.listeners('update').filter((listener) => listener !== music.load.update).length,
      resize: music.scale.listenerCount('resize'),
      ownerShutdown: landing.events.listenerCount('shutdown'),
    };
  });

  await waitForMusic('idle', firstMusicTrack);
  const closed = await panelState();
  await openMusicPanel(page, 'Landing');
  await waitForText('Scepter of the Celestial Guardian');
  await assertUnderlined(page, 'MusicPlayer', 'Track credits');
  await waitForText('AlkaKrab · Open World Ambient Music Pack');
  await waitForText('Music volume: 35%');
  const playerText = await page.evaluate(() => window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer')
    .children.list.find(({ type }) => type === 'rexDialog').getAllChildren().map(({ text }) => text));
  assert.ok(!playerText.some((text) => text?.includes('License') || text === 'Alkakrab Custom'),
    'The license should only appear in Music credits');
  const opened = await panelState();
  assert.equal(await page.evaluate(() => {
    const owner = window.puzzleLandingScene;
    return owner.sys.game.scene.getScene('MusicPlayer').openPanel(owner);
  }), false, 'A duplicate open must not replace the existing panel');
  assert.deepEqual(await panelState(), opened);

  await press('Play');
  await waitForMusic('playing', firstMusicTrack);
  await uiControl(page, { sceneKey: 'MusicPlayer', name: 'Pause' });
  const transportLayout = await page.evaluate(() => {
    const player = window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer');
    const objects = player.children.list.find(({ type }) => type === 'rexDialog').getAllChildren();
    const named = (name) => objects.find((object) => object.name === name);
    const status = named('Playback status');
    const buttons = ['Previous', 'Pause', 'Next'].map(named);
    const next = buttons.at(-1).getBounds();
    const progress = named('Track progress').getBounds();
    return {
      leftAligned: Math.abs(buttons[0].getBounds().left - progress.left) < 1,
      belowProgress: next.top >= progress.bottom,
      besideStatus: next.right < status.getBounds().left && Math.abs(next.centerY - status.getBounds().centerY) < 1,
      statusAlignment: status.style.align,
    };
  });
  assert.deepEqual(transportLayout, {
    leftAligned: true, belowProgress: true, besideStatus: true, statusAlignment: 'right',
  });
  const icons = await Promise.all(['Previous', 'Pause', 'Next'].map((name) => uiControl(page, { sceneKey: 'MusicPlayer', name })));
  const transportImage = await page.screenshot();
  for (const [index, { x, y }] of icons.entries()) {
    const inkOffset = index === 1 ? -4 : 0;
    const ink = await pixelAt(page, transportImage, x + inkOffset, y);
    const background = await pixelAt(page, transportImage, x, y + 13);
    assert.notDeepEqual(ink, background, `Transport icon at ${x}, ${y} must be visible`);
  }

  await press('Track credits');
  await waitForText('Music credits');
  const credits = await page.evaluate(() => {
    const owner = window.puzzleLandingScene;
    const player = owner.sys.game.scene.getScene('MusicPlayer');
    const dialogs = player.children.list.filter(({ type }) => type === 'rexDialog');
    const labels = dialogs[0].getAllChildren().filter(({ text }) => text);
    const headings = labels.filter(({ text }) => text === 'Scepter of the Celestial Guardian' || text === 'License');
    return {
      count: dialogs.length, ownerInput: owner.input.enabled,
      text: labels.map(({ text }) => text),
      headingStyles: headings.map(({ style }) => [style.fontFamily, style.fontSize, style.fontStyle]),
    };
  });
  assert.equal(credits.count, 1);
  assert.equal(credits.ownerInput, false);
  const licenseUrl = 'https://alkakrab.itch.io/20-open-world-ambient-game-tracks';
  const artistUrl = 'https://alkakrab.itch.io/';
  const licenseIndex = credits.text.indexOf('License');
  assert.notEqual(licenseIndex, -1);
  assert.equal(credits.text[licenseIndex + 1], 'Alkakrab Custom');
  for (const url of [artistUrl, licenseUrl]) {
    assert.ok(!credits.text.includes(url), `Music credits should not display the raw URL: ${url}`);
  }
  const albumTitle = 'Open World Ambient Music Pack';
  for (const line of ['Scepter of the Celestial Guardian', 'AlkaKrab', albumTitle]) {
    assert.ok(credits.text.includes(line), `Missing music credit: ${line}`);
  }
  assert.ok(!credits.text.includes('Source'), 'The album title should replace the separate Source link');
  assert.deepEqual(credits.headingStyles, Array(2).fill(['system-ui', '17px', 'bold']));
  await assertCreditOpensNewTab(page, 'MusicPlayer', licenseUrl, { text: 'Alkakrab Custom' });
  await assertCreditOpensNewTab(page, 'MusicPlayer', artistUrl, { text: 'AlkaKrab' });
  await assertCreditOpensNewTab(page, 'MusicPlayer', licenseUrl, { text: albumTitle });
  await waitForMusic('playing', firstMusicTrack);
  await clickControl(page, { sceneKey: 'MusicPlayer', text: 'Close', action: true });
  await uiControl(page, { sceneKey: 'MusicPlayer', name: 'Pause' });
  assert.deepEqual(await panelState(), opened);
  await prefer('Autoplay on');
  await prefer('Autoplay off');
  await waitForMusic('playing', firstMusicTrack);
  await press('Pause');
  await waitForMusic('paused', firstMusicTrack);
  const paused = await state();
  await prefer('Autoplay on');
  await waitForMusic('paused', firstMusicTrack);
  assert.equal((await state()).elapsed, paused.elapsed);
  await press('Next');
  await waitForMusic('idle', secondMusicTrack);
  await waitForText('Winds of Destiny');
  await press('Previous');
  await press('Play');
  await waitForMusic('playing', firstMusicTrack);
  await page.waitForFunction(() => window.paintedText.some((text) => /^Playing · 0:0[1-9] \/ \d+:\d{2}$/.test(text)),
    undefined, { timeout: 4000 });
  await press('Pause');
  await press('Resume');
  await waitForMusic('playing', firstMusicTrack);
  await prefer('Autoplay off');
  const slider = await uiControl(page, { sceneKey: 'MusicPlayer', name: 'Music volume' });
  await page.mouse.move(slider.x, slider.y);
  await page.mouse.down();
  await page.mouse.move(slider.x - slider.width / 2 + 2, slider.y);
  await waitForMusicVolume(page, 0);
  assert.equal((await readSave(page)).settings.music.volume, 0.35, 'Moving previews without saving');
  await page.mouse.up();
  assert.equal((await readSave(page)).settings.music.volume, 0);
  await closeMusicPanel(page, 'Landing');
  assert.deepEqual(await panelState(), closed);

  await openMusicPanel(page, 'Landing');
  await waitForText('Music volume: 0%');
  await closeMusicPanel(page, 'Landing');
  assert.deepEqual(await panelState(), closed);
  const beforeNavigation = await state();
  await clickControl(page, { sceneKey: 'Landing', name: 'browse-Theme' });
  await uiControl(page, { sceneKey: 'Landing', name: 'value-Christmas' });
  await openMusicPanel(page, 'Landing');
  await closeMusicPanel(page, 'Landing');
  await clickControl(page, { sceneKey: 'Landing', name: 'Back to filter categories' });
  await clickControl(page, { sceneKey: 'Landing', name: 'browse-All' });
  await waitForPicker(page);
  await openMusicPanel(page, 'SelectPuzzle');
  await closeMusicPanel(page, 'SelectPuzzle');
  await page.mouse.click(340, 180);
  await pressAction(page, 'Play');
  await waitForText('0 of 8 placed');
  const headerTrack = (title) => uiControl(page, { sceneKey: 'PlayPuzzle', name: 'Open music player', text: title });
  const song = await headerTrack('Scepter of the Celestial Guardian');
  await assertUnderlined(page, 'PlayPuzzle', 'Open music player');
  const artist = await uiControl(page, { sceneKey: 'PlayPuzzle', name: 'Artwork details' });
  assert.equal(song.y, artist.y);
  assert.ok(song.x > artist.x);
  const separators = await page.evaluate(() => {
    const { children } = window.puzzleLandingScene.sys.game.scene.getScene('PlayPuzzle');
    const progress = children.list.find(({ text }) => text === '0 of 8 placed');
    return children.list.filter(({ name, visible }) => name === 'Header separator' && visible)
      .map(({ x, y, width, text, input, constructor }) => ({ x: x + width / 2, y, text, interactive: Boolean(input),
        plain: constructor === progress.constructor }));
  });
  assert.equal(separators.length, 2);
  for (const { x, y, text, interactive, plain } of separators) {
    assert.deepEqual({ text: text.trim(), interactive, plain }, { text: '·', interactive: false, plain: true });
    await page.mouse.click(x, y);
  }
  assert.equal((await state()).visible, false);
  assert.equal(await page.evaluate(() => window.puzzleLandingScene.sys.game.scene.isActive('PlayInfo')), false);
  await pressHeader(page, 'Open music player');
  assert.ok((await state()).elapsed > beforeNavigation.elapsed);
  await press('Next');
  await waitForMusic('playing', secondMusicTrack);
  await headerTrack('Winds of Destiny');
  await press('Previous');
  await waitForMusic('playing', firstMusicTrack);
  await headerTrack('Scepter of the Celestial Guardian');
  await closeMusicPanel(page, 'PlayPuzzle');
  await openSoundSettings(page);
  const settingsText = await page.evaluate(() => window.puzzleLandingScene.sys.game.scene.getScene('Settings')
    .children.list.find(({ type }) => type === 'rexDialog').getAllChildren().map(({ text }) => text));
  assert.ok(settingsText.includes('Game sounds'));
  assert.ok(!settingsText.some((text) => text === 'Autoplay' || text?.startsWith('Music volume:')));
  const afterNavigation = await state();
  assert.equal(afterNavigation.volume, 0);
  assert.equal(afterNavigation.master, 1);
  assert.deepEqual(afterNavigation.soundKeys, [firstMusicTrack]);
  assert.deepEqual((await readSave(page)).settings.gameSounds, { enabled: false, volume: 0.6 });

  await page.reload();
  await waitForMusic('idle', firstMusicTrack);
  await openMusicPanel(page, 'Landing');
  await waitForText('Music volume: 0%');
  assert.deepEqual((await readSave(page)).settings.music, { autoplay: false, volume: 0 });
  assert.deepEqual(errors, []);
}, 30_000);

scenario('music player touch scrolling and cancelled or abandoned volume gestures leave the saved mix intact', async (t) => {
  const { page, state, waitForMusic, errors } = await openMusicTestPage(t, undefined,
    { hasTouch: true, viewport: { width: 360, height: 370 } });
  await openMusicPanel(page, 'Landing', true);
  await waitForMusic('playing', firstMusicTrack);
  const trackCredits = { sceneKey: 'MusicPlayer', name: 'Track credits' };
  await clickControl(page, trackCredits, true);
  await uiControl(page, { sceneKey: 'MusicPlayer', text: 'Close', action: true });
  await page.keyboard.press('Escape');
  await uiControl(page, trackCredits);
  const { dispatch, moveFinger } = await touchController(page);
  const volume = () => uiControl(page, { sceneKey: 'MusicPlayer', name: 'Music volume' });
  const waitForScrollToSettle = () => page.waitForFunction(() => {
    const music = window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer');
    const body = music.children.list.find(({ type }) => type === 'rexDialog')?.getElement('content');
    return body?.childrenMap.scroller?.state === 'IDLE';
  }, undefined, { timeout: 4000 });
  const revealVolume = async () => {
    let slider = await volume();
    const { clip } = slider;
    assert.ok(slider.y > clip.bottom, 'On a short screen the volume control starts below the fold');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // Start in the body rather than on an interactive child.
    const swipeX = clip.x + slider.width / 2 - 8;
    for (let swipe = 0; swipe < 4 && slider.y >= clip.bottom; swipe += 1) {
      await moveFinger(swipeX, clip.bottom - 44, swipeX, clip.top + 12);
      await waitForScrollToSettle();
      slider = await volume();
    }
    return slider;
  };
  const { x, y, width, clip } = await revealVolume();
  assert.ok(y < clip.bottom && y > clip.top, `A vertical swipe scrolls to the volume control (${y} in ${clip.top}–${clip.bottom})`);
  const right = x + width / 2 - 13;
  await dispatch('touchStart', [right, y]);
  await dispatch('touchEnd');
  await waitForMusicVolume(page, 1);
  assert.equal((await readSave(page)).settings.music.volume, 1, 'A touch tap sets and saves the volume');
  const tapMidpoint = await volume();
  await dispatch('touchStart', [tapMidpoint.x, tapMidpoint.y]);
  await dispatch('touchEnd');
  await waitForMusicVolume(page, 0.5);
  assert.equal((await readSave(page)).settings.music.volume, 0.5);

  const dragToFullVolume = async () => {
    const { x, y, width } = await volume();
    await dispatch('touchStart', [x, y]);
    await dispatch('touchMove', [x + width / 2 - 13, y]);
    await waitForMusicVolume(page, 1);
  };
  await dragToFullVolume();
  await dispatch('touchCancel');
  await waitForMusicVolume(page, 0.5);
  assert.equal((await readSave(page)).settings.music.volume, 0.5);

  await dragToFullVolume();
  await page.keyboard.press('Escape');
  await waitForDialogClosed(page, 'MusicPlayer');
  await dispatch('touchEnd');
  assert.equal((await state()).volume, 0.5);
  assert.equal((await readSave(page)).settings.music.volume, 0.5);

  await openMusicPanel(page, 'Landing', true);
  const reopened = await revealVolume();
  const swipeX = reopened.x + reopened.width / 2 - 13;
  const liveVolume = () => page.evaluate(() => window.puzzleLandingScene.sys.game.sound
    .getAllPlaying().find(({ key }) => key.startsWith('music:'))?.volume);
  await dispatch('touchStart', [swipeX, reopened.y]);
  assert.equal(await liveVolume(), 0.5, 'Touch-down away from the saved thumb does not preview volume');
  for (let step = 1; step <= 8; step += 1) {
    await dispatch('touchMove', [swipeX, reopened.y + 75 * step / 8]);
    assert.equal(await liveVolume(), 0.5, `Vertical scroll move ${step} keeps the saved volume`);
  }
  await dispatch('touchEnd');
  assert.ok((await volume()).y > reopened.y, 'A vertical swipe from the slider still scrolls the panel');
  const final = await revealVolume();
  await moveFinger(final.x, final.y, final.x - final.width / 2 + 3, final.y);
  await waitForMusicVolume(page, 0);
  assert.equal((await readSave(page)).settings.music.volume, 0);
  await page.evaluate(() => { window.puzzleLandingScene.scene.stop(); });
  await waitForDialogClosed(page, 'MusicPlayer');
  assert.equal((await state()).status, 'playing');
  assert.equal((await state()).input, false);
  assert.equal((await state()).visible, false);
  assert.deepEqual(errors, []);
}, 20_000);

scenario('music player can turn off autoplay while the first track is loading', async (t) => {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const { page, waitForMusic, state, errors } = await openMusicTestPage(t, (page) => page.route(musicAsset, async (route) => {
    await gate.promise;
    await route.continue();
  }));
  try {
    await waitForMusic('locked', firstMusicTrack);
    await openMusicPanel(page, 'Landing');
    await waitForMusic('loading', firstMusicTrack);
    await clickControl(page, { sceneKey: 'MusicPlayer', name: 'Autoplay off' });
    await waitForMusic('idle', firstMusicTrack);
  } finally {
    gate.resolve();
  }
  await page.waitForFunction(() => !window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer').load.isLoading(),
    undefined, { timeout: 5000 });
  assert.equal((await state()).status, 'idle');
  assert.equal((await readSave(page)).settings.music.autoplay, false);
  await clickControl(page, { sceneKey: 'MusicPlayer', name: 'Play' });
  await waitForMusic('playing', firstMusicTrack);
  assert.deepEqual(errors, []);
});

scenario('music unlocks on the first gesture and keeps playing across game screens', async (t) => {
  const { page, errors, requests, waitForMusic, state, transport, waitForText } = await openMusicTestPage(t);
  await waitForMusic('locked', firstMusicTrack);
  assert.deepEqual(requests, []);
  assert.equal((await state()).visible, false);
  assert.equal((await state()).input, false);

  await page.mouse.click(2, 2);
  await waitForMusic('playing', firstMusicTrack);
  assert.ok(requests.length <= 2);
  const started = await state();
  assert.ok(started.duration > 0);
  assert.ok(Math.abs(started.volume - 0.35) < 1e-6);

  await transport('cancelPendingAutoplay');
  await transport('setMusicVolume', 0);
  await page.evaluate(() => {
    const music = window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer');
    [window.originalMusicSound] = music.sound.getAllPlaying();
  });
  await clickControl(page, { sceneKey: 'Landing', name: 'browse-All' });
  await waitForPicker(page);
  await openGameSettings(page);
  await pressSetting(page, 'Done');
  await waitForDialogClosed(page, 'Settings');
  await page.waitForFunction(() => window.puzzlePickerScene.input.enabled, undefined, { timeout: 4000 });
  await page.mouse.click(340, 180);
  await pressAction(page, 'Play');
  await waitForText('0 of 8 placed');
  await pressHeader(page, 'All puzzles');
  await waitForPicker(page);
  await pressHeader(page, 'Back to browse');
  await uiControl(page, { sceneKey: 'Landing', name: 'browse-All' });
  assert.equal(await page.evaluate(() => window.originalMusicSound.isPlaying), true);
  await waitForMusicCache(page, [firstMusicTrack, secondMusicTrack]);
  const afterNavigation = await state();
  assert.ok(afterNavigation.elapsed > started.elapsed);
  assert.equal(afterNavigation.volume, 0);
  assert.equal(afterNavigation.master, 1);
  assert.deepEqual(afterNavigation.soundKeys, [firstMusicTrack]);
  assert.deepEqual(afterNavigation.cacheKeys, [firstMusicTrack, secondMusicTrack]);
  assert.equal(requests.length, 2);
  assert.ok(requests.every((url) => url.endsWith('.ogg')), 'Only OGG variants should load when OGG is supported');
  assert.deepEqual(errors, []);
});

scenario('music plays MP3 when the browser does not support OGG', async (t) => {
  const { page, errors, requests, waitForMusic } = await openMusicTestPage(t, (page) => page.addInitScript(() => {
    const canPlayType = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
      return type.startsWith('audio/ogg') ? '' : canPlayType.call(this, type);
    };
  }));
  await waitForMusic('locked', firstMusicTrack);
  await page.mouse.click(2, 2);
  await waitForMusic('playing', firstMusicTrack);
  await waitForMusicCache(page, [firstMusicTrack, secondMusicTrack]);
  assert.equal(requests.length, 2);
  assert.ok(requests.every((url) => url.endsWith('.mp3')), 'Only MP3 variants should load when OGG is unsupported');
  assert.deepEqual(errors, []);
});

scenario('music reuses a bounded neighboring cache and advances while hidden', async (t) => {
  const { page, errors, requests, waitForMusic, state, transport } = await openMusicTestPage(t);
  const third = 'aegis-of-the-everlasting';
  const fourth = 'the-red-moon';
  const waitForCache = (tracks) => waitForMusicCache(page, tracks);
  await waitForMusic('locked', firstMusicTrack);
  await page.evaluate(() => {
    const { cache } = window.puzzleLandingScene.sys.game;
    window.peakMusicCache = 0;
    cache.audio.events.on('add', () => {
      window.peakMusicCache = Math.max(window.peakMusicCache, cache.audio.getKeys().filter((key) => key.startsWith('music:')).length);
    });
  });
  await page.mouse.click(2, 2);
  await waitForCache([firstMusicTrack, secondMusicTrack]);

  try {
    await page.evaluate(() => {
      const { game } = window.puzzleLandingScene.sys;
      window.dispatchEvent(new Event('blur'));
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      const [current] = game.sound.getAllPlaying();
      current.seek = current.totalDuration - 0.1;
    });
    await waitForMusic('playing', secondMusicTrack);
    await waitForCache([firstMusicTrack, secondMusicTrack, third]);
    assert.equal(requests.length, 3, 'The hidden transition reused the preloaded next track');
  } finally {
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
  }

  await transport('previous');
  await waitForMusic('playing', firstMusicTrack);
  await waitForCache([firstMusicTrack, secondMusicTrack]);
  assert.equal(requests.length, 3, 'Previous reused its cached entry');
  await transport('next');
  await waitForMusic('playing', secondMusicTrack);
  await waitForCache([firstMusicTrack, secondMusicTrack, third]);
  await transport('next');
  await waitForMusic('playing', third);
  await waitForCache([secondMusicTrack, third, fourth]);
  assert.deepEqual((await state()).soundKeys, [third]);
  assert.equal(requests.length, 5, 'Only evicted or new tracks are requested');
  assert.equal(await page.evaluate(() => window.peakMusicCache), 3);
  assert.deepEqual(errors, []);
});

scenario('music shuffles the entire playlist at launch and retraces it with Previous', async (t) => {
  const { page, waitForMusic, requests, errors } = await openMusicTestPage(t, undefined, { autoplay: false });
  const order = () => page.evaluate(() => {
    const player = window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer');
    const selectedId = () => player.currentTrack.track.id;
    const forward = Array.from({ length: 20 }, () => {
      const id = selectedId();
      player.next();
      return id;
    });
    const wrapped = selectedId();
    const backward = Array.from({ length: 20 }, () => {
      player.previous();
      return selectedId();
    });
    return { forward, wrapped, backward };
  });
  await waitForMusic('idle', firstMusicTrack);
  await page.mouse.click(2, 2);
  await page.waitForFunction(() => !window.puzzleLandingScene.sys.game.sound.locked);
  assert.deepEqual(requests, [], 'A fresh save must not load music after the first interaction');
  const { forward: catalogOrder } = await order();
  await page.evaluate(() => sessionStorage.setItem('music-shuffle-sample', 0.001));
  await page.reload();
  await waitForMusic('idle', secondMusicTrack);
  const { forward, wrapped, backward } = await order();
  assert.notDeepEqual(forward, catalogOrder);
  assert.equal(new Set(forward).size, 20);
  assert.deepEqual([...forward].sort(), [...catalogOrder].sort());
  assert.equal(wrapped, forward[0]);
  assert.deepEqual(backward, [...forward].reverse());
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
});

scenario('music cancels pending autoplay, honors saved preferences, and supports paused navigation and track completion', async (t) => {
  const { page, errors, requests, waitForMusic, state, transport } = await openMusicTestPage(t);
  await waitForMusic('locked', firstMusicTrack);
  await transport('cancelPendingAutoplay');
  await page.mouse.click(2, 2);
  await page.waitForFunction(() => !window.puzzleLandingScene.sys.game.sound.locked);
  await waitForMusic('idle', firstMusicTrack);
  assert.deepEqual(requests, []);

  await page.evaluate((version) => localStorage.setItem('live-jigsaw.save', JSON.stringify({
    version, settings: { music: { autoplay: false, volume: 0.2 } },
  })), saveVersion);
  await page.reload();
  await waitForMusic('idle', firstMusicTrack);
  await page.mouse.click(2, 2);
  await page.waitForFunction(() => !window.puzzleLandingScene.sys.game.sound.locked);
  assert.deepEqual(requests, []);

  await transport('play');
  await waitForMusic('playing', firstMusicTrack);
  assert.ok(Math.abs((await state()).volume - 0.2) < 1e-6);
  await page.waitForFunction(() => window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer').progress.elapsed > 0.1);
  await transport('pause');
  const paused = await state();
  assert.equal(paused.status, 'paused');
  await delay(150);
  assert.equal((await state()).elapsed, paused.elapsed);
  await transport('play');
  await waitForMusic('playing', firstMusicTrack);
  assert.ok((await state()).elapsed >= paused.elapsed - 0.01);

  await transport('pause');
  const requestsBeforeSkip = requests.length;
  await transport('previous');
  await waitForMusic('idle', lastMusicTrack);
  assert.deepEqual((await state()).soundKeys, []);
  assert.deepEqual((await state()).cacheKeys, [firstMusicTrack]);
  assert.equal(requests.length, requestsBeforeSkip, 'Skipping while paused must not start a load or resume');
  await transport('play');
  await waitForMusic('playing', lastMusicTrack);
  const finishTrack = () => page.evaluate(() => {
    const sound = window.puzzleLandingScene.sys.game.sound.getAllPlaying().find(({ key }) => key.startsWith('music:'));
    sound.seek = sound.totalDuration - 0.05;
  });
  await finishTrack();
  await waitForMusic('playing', firstMusicTrack);
  await finishTrack();
  await waitForMusic('playing', secondMusicTrack);
  assert.deepEqual((await state()).soundKeys, [secondMusicTrack]);
  assert.ok((await state()).cacheKeys.includes(firstMusicTrack), 'Keep the previous track cached after wrapping');
  assert.deepEqual(errors, []);
});

scenario('music cancels slow downloads on rapid skips, recovers from missing audio, and releases late decode results on shutdown', async (t) => {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const { page, errors, requests, waitForMusic, state, transport } = await openMusicTestPage(t, (page) =>
    page.route(musicAsset, async (route) => {
      const trackNumber = Number(decodeURIComponent(route.request().url()).match(/\/(\d+) - /)[1]);
      if (trackNumber === 1) await gate.promise;
      if (trackNumber === 4) await route.fulfill({ status: 404 });
      else await route.continue();
    }));
  await waitForMusic('locked', firstMusicTrack);
  const firstRequest = page.waitForRequest(musicAsset, { timeout: 5000 });
  await page.mouse.click(2, 2);
  const slowRequest = await firstRequest;
  try {
    await waitForMusic('loading', firstMusicTrack);
    assert.equal(await page.evaluate(() => window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer')
      .loading.file.xhrLoader.timeout), 0, 'A slow track must not have a total download deadline');
    await page.evaluate(() => {
      const music = window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer');
      const add = music.sound.add;
      window.addedMusic = [];
      music.sound.add = function (key, ...args) {
        if (key.startsWith('music:')) window.addedMusic.push(key.split(':').at(-1));
        return add.call(this, key, ...args);
      };
      music.next();
      music.next();
      music.next();
      music.previous();
    });
    await waitForMusic('playing', 'aegis-of-the-everlasting');
    assert.equal(slowRequest.failure()?.errorText, 'net::ERR_ABORTED', 'Skipping must abort the held request');
  } finally {
    gate.resolve();
  }
  assert.ok(requests.length === 2 || requests.length === 3, 'Only the selected track and its next track may load after skipping');
  assert.deepEqual(await page.evaluate(() => window.addedMusic), ['aegis-of-the-everlasting']);
  assert.deepEqual((await state()).cacheKeys, ['aegis-of-the-everlasting']);
  await transport('next');
  await waitForMusic('unavailable', 'the-red-moon');
  assert.equal(requests.length, 3, 'A missing track must not retry automatically');
  assert.deepEqual((await state()).soundKeys, []);
  assert.deepEqual((await state()).cacheKeys, ['aegis-of-the-everlasting']);
  await transport('previous');
  await waitForMusic('playing', 'aegis-of-the-everlasting');
  await transport('next');
  await waitForMusic('unavailable', 'the-red-moon');
  assert.equal(requests.length, 3, 'Returning to the failed preload does not start a retry loop');

  await page.evaluate(() => {
    const music = window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer');
    const context = music.sound.context;
    const decode = context.decodeAudioData;
    context.decodeAudioData = function (data, success, failure) {
      context.decodeAudioData = decode;
      return decode.call(this, data, (buffer) => { window.finishMusicDecode = () => success(buffer); }, failure);
    };
    music.next();
  });
  await page.waitForFunction(() => Boolean(window.finishMusicDecode), undefined, { timeout: 5000 });
  await page.evaluate(() => window.puzzleLandingScene.sys.game.scene.stop('MusicPlayer'));
  await page.waitForFunction(() => !window.puzzleLandingScene.sys.game.scene.isActive('MusicPlayer'));
  await page.evaluate(() => window.finishMusicDecode());
  assert.deepEqual((await state()).cacheKeys, []);
  assert.deepEqual((await state()).soundKeys, []);
  assert.equal(await page.evaluate(() => window.puzzleLandingScene.sys.game.scene.getScene('MusicPlayer')
    .load.listenerCount('complete')), 0);
  assert.deepEqual(errors, []);
});

for (const format of ['ogg', 'mp3']) {
  scenario(`game sounds load ${format.toUpperCase()} ${format === 'ogg' ? 'when supported' : 'when OGG is unsupported'}`, async (t) => {
    const soundKeys = [
      'piece-pickup', 'piece-drop', 'piece-rotated', 'piece-placed', 'piece-detached', 'piece-joined',
      'coin-pickup', 'puzzle-completed',
    ];
    const requests = [];
    const { page, waitForText, errors, playSelection } = await openPuzzle(t, {
      viewport: { width: 1320, height: 780 },
    }, compactPuzzlePath, async (page) => {
      page.on('request', (request) => {
        const filename = new URL(request.url()).pathname.split('/').at(-1);
        if (!/\.(ogg|mp3)$/.test(filename)) return;
        const key = soundKeys.find((key) => filename.startsWith(`${key}-`));
        if (key) requests.push(`${key}.${filename.split('.').at(-1)}`);
      });
      if (format === 'mp3') await page.addInitScript(() => {
        const canPlayType = HTMLMediaElement.prototype.canPlayType;
        HTMLMediaElement.prototype.canPlayType = function (type) {
          return type.startsWith('audio/ogg') ? '' : canPlayType.call(this, type);
        };
      });
    });
    await page.mouse.click(340, 180);
    await playSelection();
    await waitForText('0 of 8 placed');

    assert.deepEqual(requests.toSorted(), soundKeys.map((key) => `${key}.${format}`).sort());
    const loaded = await page.evaluate((keys) => {
      const { audio } = window.puzzleArtworkScene.sys.game.cache;
      return keys.filter((key) => audio.exists(key));
    }, soundKeys);
    assert.deepEqual(loaded, soundKeys);
    assert.deepEqual(errors, []);
  });
}

scenario('game sounds can be muted and their volume persists without changing master audio', async (t) => {
  const { page, waitForText, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  });
  await page.mouse.click(340, 180);
  await playSelection({ connectorStyle: 'Classic', pieceRotation: false });
  await waitForText('0 of 8 placed');
  await page.evaluate(() => window.puzzlePickerScene.sys.game.scene.getScene('MusicPlayer').play());
  await page.waitForFunction(() => window.puzzlePickerScene.sys.game.scene.getScene('MusicPlayer').playbackStatus === 'playing');
  await page.evaluate(() => {
    const { sound, scene } = window.puzzleArtworkScene.sys.game;
    scene.getScene('MusicPlayer').setMusicVolume(0);
    const play = sound.play;
    window.gameSoundCalls = [];
    sound.play = function (key, config) {
      const started = play.call(this, key, config);
      window.gameSoundCalls.push({ key, config, started });
      return started;
    };
  });
  const placeNext = async (count) => {
    const layout = await playLayout(page);
    const [piece] = layout.tray;
    const target = pieceTarget(layout, piece.id);
    await page.mouse.click(piece.x, piece.y, { button: 'right' });
    await page.mouse.click(target.x, target.y);
    await waitForText(`${count} of 8 placed`);
  };
  const closeSettings = async () => {
    await pressSetting(page, 'Done', true);
    await waitForDialogClosed(page, 'Settings');
  };
  const soundSettings = async () => (await readSave(page)).settings.gameSounds;
  const volumeControl = () => uiControl(page, { sceneKey: 'Settings', name: 'Game sounds volume' });
  const { dispatch, moveFinger } = await touchController(page);

  await openSoundSettings(page, true);
  const soundChoice = (text) => uiControl(page, { sceneKey: 'Settings', text });
  const [on, off] = await Promise.all(['On', 'Off'].map(soundChoice));
  assert.equal(on.y, off.y, 'Game sound choices share a row when they fit');
  assert.ok(on.x < off.x, 'On appears to the left of Off');
  const headings = await page.evaluate(() => {
    const settings = window.puzzlePickerScene.sys.game.scene.getScene('Settings');
    const dialog = settings.children.list.find(({ type }) => type === 'rexDialog');
    return dialog.getAllChildren().filter(({ type }) => type === 'Text')
      .filter(({ style }) => style.fontSize === '17px' && style.fontStyle === 'bold')
      .map(({ text }) => text);
  });
  assert.deepEqual(headings, ['Game sounds']);
  await pressSetting(page, 'Off', true);
  const { x, y, width } = await volumeControl();
  await moveFinger(x + width / 2 - 13, y, x, y);
  assert.deepEqual(await soundSettings(), { enabled: false, volume: 0.5 });
  await dispatch('touchStart', [x, y]);
  await dispatch('touchMove', [x + width / 4, y]);
  await dispatch('touchCancel');
  assert.deepEqual(await soundSettings(), { enabled: false, volume: 0.5 });
  await closeSettings();
  await placeNext(1);
  assert.deepEqual(await page.evaluate(() => window.gameSoundCalls), []);

  await openSoundSettings(page);
  await pressSetting(page, 'On');
  await closeSettings();
  assert.deepEqual(await soundSettings(), { enabled: true, volume: 0.5 });
  await placeNext(2);
  assert.deepEqual(await page.evaluate(() => window.gameSoundCalls), [
    { key: 'piece-pickup', config: { volume: 0.5 }, started: true },
    { key: 'piece-placed', config: { volume: 0.5 }, started: true },
  ]);
  assert.deepEqual(await page.evaluate(() => {
    const { sound } = window.puzzleArtworkScene.sys.game;
    const music = sound.getAllPlaying().find(({ key }) => key.startsWith('music:'));
    return { mute: sound.mute, volume: sound.volume, musicVolume: music?.volume };
  }), { mute: false, volume: 1, musicVolume: 0 });

  await page.reload();
  await waitForPicker(page);
  await openSoundSettings(page);
  assert.deepEqual(await soundSettings(), { enabled: true, volume: 0.5 });
  await page.waitForFunction(() => {
    const settings = window.puzzlePickerScene.sys.game.scene.getScene('Settings');
    const dialog = settings.children.list.find(({ type }) => type === 'rexDialog');
    return dialog?.getAllChildren().some(({ text }) => text === 'Volume: 50%');
  }, undefined, { timeout: 4000 });
  await closeSettings();
  assert.deepEqual(errors, []);
});

scenario('piece placement effects change during play and persist after reload', async (t) => {
  const { page, waitForText, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true,
  });
  await seedNextAttempt(page, 233);
  await page.mouse.click(340, 180);
  await playSelection({ connectorStyle: 'Classic', pieceRotation: false });
  await waitForText('0 of 8 placed');
  const puzzle = createPuzzle(compactSize, 'classic', 233);

  const placeNextPiece = async (count, effectName, effectCount) => {
    const layout = await playLayout(page);
    const [piece] = layout.tray;
    await page.mouse.click(piece.x, piece.y, { button: 'right' });
    const isParticleBurst = effectName === 'Placement spark burst' || effectName === 'Placement star burst';
    const randomValues = isParticleBurst ? Array.from({ length: 256 }, seededRandom(42)) : [];
    await page.evaluate(({ name, randomValues }) => {
      const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
      const camera = scene.cameras.getCamera('Puzzle board');
      const layer = scene.children.list.find((object) => object.type === 'Layer' && !(object.cameraFilter & camera.id));
      const random = Math.random;
      if (randomValues.length) Math.random = () => randomValues.shift() ?? random();
      const addGraphics = scene.add.graphics;
      scene.add.graphics = function (...args) {
        const art = addGraphics.apply(this, args);
        const strokePoints = art.strokePoints;
        art.strokePoints = function (points, ...options) {
          this.lastStroke = points.map(({ x, y }) => ({ x, y }));
          return strokePoints.call(this, points, ...options);
        };
        return art;
      };
      scene.input.once('pointerdown', () => {
        Math.random = random;
        scene.add.graphics = addGraphics;
        const objects = layer.list.filter((object) => object.name === name);
        const snapshot = ({ x, y, rotation, scaleX, lastStroke }) => ({ x, y, rotation, scaleX, lastStroke });
        window.placementEffectObjects = objects;
        window.placementStarts = objects.map(snapshot);
        window.placementMidpoints = undefined;
        const tweens = objects.map((object) => scene.tweens.getTweensOf(object)[0]);
        const sampleAnimation = () => {
          if (tweens.some((tween) => tween.elapsed < 100)) return;
          window.placementMidpoints = objects.map(snapshot);
          scene.events.off('postupdate', sampleAnimation);
        };
        scene.events.on('postupdate', sampleAnimation);
      });
    }, { name: effectName, randomValues });
    const target = pieceTarget(layout, piece.id);
    await page.mouse.click(target.x, target.y);
    await waitForText(`${count} of 8 placed`);
    await page.waitForFunction(() => window.placementMidpoints);
    const [starts, midpoints] = await page.evaluate(() => [window.placementStarts, window.placementMidpoints]);
    assert.equal(starts.length, effectCount);
    const outline = puzzle.pieceById(piece.id).outline.points;
    if (effectName === 'Placement settle highlight') {
      assert.equal(starts[0].scaleX, (1 / 3) * 1.12, 'Classic keeps its original settle pulse');
    } else if (isParticleBurst) {
      for (const [particleIndex, { x, y }] of starts.entries()) {
        const segment = outline.findIndex((point, index) => {
          const next = outline[(index + 1) % outline.length];
          return Math.abs(Math.hypot(x - point.x, y - point.y) + Math.hypot(x - next.x, y - next.y)
            - Math.hypot(next.x - point.x, next.y - point.y)) < 1e-8;
        });
        assert.notEqual(segment, -1, 'Each particle starts on the cut');
        const start = outline[segment];
        const end = outline[(segment + 1) % outline.length];
        const moved = midpoints[particleIndex];
        assert.ok((moved.x - x) * (end.y - start.y) - (moved.y - y) * (end.x - start.x) > 0,
          `Particle ${particleIndex} travels outward from ${x},${y} to ${moved.x},${moved.y}`);
      }
      assert.ok(new Set(starts.map(({ rotation }) => rotation)).size > 1, 'Shines start at different angles');
      const distances = midpoints.map((point, index) => Math.hypot(point.x - starts[index].x, point.y - starts[index].y));
      assert.ok(distances.every((distance) => distance > 0) && Math.max(...distances) - Math.min(...distances) > 1,
        'Particles travel independently');
      assert.ok(midpoints.every(({ rotation }, index) => rotation !== starts[index].rotation), 'The shines spin');
    } else {
      for (const [index, { lastStroke }] of starts.entries()) {
        assert.deepEqual(lastStroke, outline, 'Each neon ripple starts on the full cut, including connectors');
        assert.notDeepEqual(midpoints[index].lastStroke, lastStroke, 'The neon cut expands outward');
      }
    }
    await page.waitForFunction(() => window.placementEffectObjects.every((object) => !object.scene));
  };

  await placeNextPiece(1, 'Placement settle highlight', 1);
  const beforeMenu = await readSave(page);
  await pressHeader(page, 'Settings', true);
  const menuActions = await Promise.all(['Game settings', 'Graphics settings', 'Sound settings', 'Music player', 'Return to game']
    .map((text) => uiControl(page, { sceneKey: 'Settings', text })));
  assert.equal(await page.evaluate(() => typeof window.desktopGame), 'undefined');
  assert.equal(await page.evaluate(() => window.puzzlePickerScene.sys.game.scene.getScene('Settings')
    .children.list.some((child) => child.text === 'Exit game')), false);
  assert.ok(menuActions.every(({ x }) => x === menuActions[0].x));
  assert.ok(menuActions.every(({ y }, index) => index === 0 || y > menuActions[index - 1].y));
  assert.equal(await page.evaluate(() => window.puzzlePickerScene.sys.game.scene.getScene('PlayPuzzle').input.enabled), false);
  await pressSetting(page, 'Return to game', true);
  await waitForDialogClosed(page, 'Settings');
  await page.waitForFunction(() => window.puzzlePickerScene.sys.game.scene.getScene('PlayPuzzle').input.enabled);
  assert.deepEqual(await readSave(page), beforeMenu);
  for (const [index, [choice, name, quantity]] of [
    ['Spark Burst', 'Placement spark burst', 24], ['Neon Ripple', 'Placement neon ripple', 2],
    ['Stars', 'Placement star burst', 24],
  ].entries()) {
    await openGameSettings(page, true);
    if (index === 0) {
      await page.setViewportSize({ width: 1320, height: 420 });
      await page.waitForFunction(() => {
        const scene = window.puzzlePickerScene.sys.game.scene.getScene('Settings');
        const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
        return dialog?.getElement('content').height < 300;
      });
    }
    await pressSetting(page, choice, true);
    await page.waitForFunction((name) => {
      const scene = window.puzzlePickerScene.sys.game.scene.getScene('Settings');
      const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
      const preview = dialog?.getAllChildren().find(({ name }) => name === 'Placement effect preview');
      const effects = preview?.list[1].list.filter((object) => object.name === name && object.active);
      if (!effects?.length || !preview.visible) return;
      const clip = dialog.getElement('content').getBounds();
      if (!clip.contains(preview.x, preview.y + preview.displayHeight / 2)) return;
      window.settingsEffectPreview = { preview, effects };
      return true;
    }, name, { timeout: 4000 });
    await pressSetting(page, 'Done', true);
    await waitForDialogClosed(page, 'Settings');
    await page.waitForFunction(() => {
      const { preview, effects } = window.settingsEffectPreview;
      return !preview.scene && effects.every((effect) => !effect.scene);
    });
    if (index === 0) await page.setViewportSize({ width: 1320, height: 780 });
    assert.equal((await readSave(page)).settings.piecePlacementEffect, choice);
    await placeNextPiece(index + 2, name, quantity);
  }
  await page.reload();
  await waitForPicker(page);
  await page.mouse.click(340, 180);
  await pressAction(page, 'Resume');
  await placeNextPiece(5, 'Placement star burst', 24);
  assert.deepEqual(errors, []);
});

scenario('piece rotation distinguishes clicks and taps from drag, scroll, and cancellation', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog, playSelection, setAllowLoosePiecesOnBoard } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const { dispatch, moveFinger } = await touchController(page);
  const getAttempt = async () => (await readSave(page)).progress.Windmill;
  const pickWindmill = () => clickDialog(-320, -210);
  await setAllowLoosePiecesOnBoard(false);
  await pickWindmill();
  await playSelection({ connectorStyle: 'None', pieceRotation: true });
  await waitForText('0 of 8 placed');
  assert.equal((await readSave(page)).recentOptions.pieceRotation, true);
  await page.evaluate(() => {
    const { sound } = window.puzzleArtworkScene.sys.game;
    const play = sound.play;
    window.rotationSoundStarts = [];
    sound.play = function (key, config) {
      const started = play.call(this, key, config);
      if (key === 'piece-rotated') window.rotationSoundStarts.push(started);
      return started;
    };
  });
  const takeRotationSounds = () => page.evaluate(() => window.rotationSoundStarts.splice(0));

  const puzzle = createPuzzle(compactSize, 'none', 233, 'none', true);
  const { id, target } = puzzle.trayPieces[0];
  const layout = await playLayout(page);
  const { x, y, width, height } = layout.tray[0];
  const { x: targetX, y: targetY } = layout.boardPoint(target.x, target.y);
  const rotatedEdge = x + (width + height) / 4;
  const sample = async (x, y) => pixelAt(page, await canvas.screenshot(), x, y);
  const trayColor = await sample(1, y);
  const firstPieceColor = await sample(x, y);
  assert.notDeepEqual(firstPieceColor, trayColor);
  await dispatch('touchStart', [x, y]);
  await dispatch('touchMove', [x, y + 14]);
  await dispatch('touchMove', [x, y]);
  await dispatch('touchEnd');
  await dispatch('touchStart', [x, y]);
  await dispatch('touchCancel');
  assert.equal(await getAttempt(), undefined, 'Neither a cancelled press nor movement below the scroll threshold is a tap');
  await moveFinger(x, y + 103, x, y);
  assert.notDeepEqual(await sample(x, y), firstPieceColor, 'A swipe starting on a piece should move the tray');
  await moveFinger(x, y, x, y + 103);
  assert.equal(await getAttempt(), undefined, 'Scrolling from a piece should not turn it');
  assert.deepEqual(await takeRotationSounds(), [], 'Scrolling and cancelled presses do not play the rotation cue');

  let turns = (puzzle.orientationOf(id) + 1) % 4;
  await page.mouse.click(x, y);
  assert.deepEqual(await takeRotationSounds(), [true], 'A tray rotation plays one cue');
  const firstSave = await getAttempt();
  assert.deepEqual(firstSave.placedPieceIds, []);
  assert.equal(firstSave.trayOrientations[id], turns);
  while (turns % 2 === 0) {
    await page.touchscreen.tap(x, y);
    assert.deepEqual(await takeRotationSounds(), [true], 'A tray tap plays one rotation cue');
    turns = (turns + 1) % 4;
    assert.equal((await getAttempt()).trayOrientations[id], turns);
  }
  assert.notDeepEqual(await sample(rotatedEdge, y), trayColor, 'A sideways rectangular piece should render past its upright edge');
  const sideways = await getAttempt();
  await moveFinger(x, y, targetX, targetY, 'touchCancel');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(targetX, targetY, { steps: 8 });
  assert.deepEqual(await sample(x, y), trayColor, 'Moving the mouse after pressing should lift the piece');
  await page.mouse.up();
  assert.deepEqual(await getAttempt(), sideways, 'Cancellation and a sideways drop leave the saved turn intact');
  assert.notDeepEqual(await sample(x, y), trayColor, 'The rejected piece is back in its slot');
  assert.deepEqual(await takeRotationSounds(), [], 'Dragging does not play the rotation cue');

  await page.reload();
  await waitForText('Windmill');
  await pickWindmill();
  await waitForText('Piece rotation: On');
  await clickDialog(100, resumeActionY);
  await uiControl(page, { sceneKey: 'PlayPuzzle', name: 'All puzzles' });
  assert.notDeepEqual(await sample(rotatedEdge, y), trayColor, 'Reload restores the sideways piece');
  await page.touchscreen.tap(rotatedEdge, y);
  turns = (turns + 1) % 4;
  assert.equal((await getAttempt()).trayOrientations[id], turns, 'A tap on the rotated edge should hit');
  while (turns !== 0) {
    await page.touchscreen.tap(x, y);
    turns = (turns + 1) % 4;
    assert.equal((await getAttempt()).trayOrientations[id], turns);
  }
  await moveFinger(x, y, targetX, targetY);
  await waitForText('1 of 8 placed');
  assert.deepEqual((await getAttempt()).placedPieceIds, [id]);
  assert.equal(Object.hasOwn((await getAttempt()).trayOrientations, id), false);

  await pressHeader(page, 'All puzzles', true);
  await waitForPicker(page);
  await clickDialog(343, -210);
  await playSelection();
  assert.equal((await readSave(page)).recentOptions.pieceRotation, true, 'The next puzzle should default to the persisted choice');
  assert.deepEqual(errors, []);
});

scenario('assembling the entire puzzle away from its targets records completion', async (t) => {
  const { page, waitForText, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  });
  await page.mouse.click(340, 180);
  await playSelection({ connectorStyle: 'None' });
  await waitForText('0 of 8 placed');

  const puzzle = createPuzzle(compactSize, 'none', 233);
  for (const { id, target } of puzzle.pieces) {
    const layout = await playLayout(page);
    const piece = layout.tray.find((entry) => entry.id === id);
    const destination = layout.boardPoint(target.x, target.y + compactSize.snapTolerance + 12);
    await page.mouse.click(piece.x, piece.y, { button: 'right' });
    await page.mouse.click(destination.x, destination.y, { button: 'right' });
  }

  await waitForText('8 of 8 placed');
  const { progress, history } = await readSave(page);
  assert.equal(progress.Windmill, undefined);
  assert.equal(history.Windmill.length, 1);
  assert.deepEqual((await playLayout(page)).parked, []);
  assert.deepEqual(errors, []);
});

scenario('parking joins right-click drops, restores cancelled touch drags and returns a rotated group to the tray', async (t) => {
  const { page, waitForText, errors, clickDialog, playSelection, setAllowLoosePiecesOnBoard } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const { dispatch, moveFinger } = await touchController(page);
  await page.touchscreen.tap(340, 180);
  await playSelection({ connectorStyle: 'None', pieceRotation: true });
  await waitForText('0 of 8 placed');
  await dragDivider(page, moveFinger, { x: 552 });
  const initial = await playLayout(page);
  const seededOrder = initial.tray.map(({ id }) => id);
  const puzzle = createPuzzle(compactSize, 'none', 233, 'none', true);
  const [left, right] = ['piece-0-0', 'piece-0-1'];
  const clickAt = ({ x, y }, button) => page.mouse.click(x, y, { button });
  const tapAt = ({ x, y }) => page.touchscreen.tap(x, y);
  const trayEntry = async (id) => (await playLayout(page)).tray.find((entry) => entry.id === id);
  for (const id of [left, right]) {
    const entry = await trayEntry(id);
    for (let turns = puzzle.orientationOf(id); turns % 4; turns++) await tapAt(entry);
  }

  await clickAt(await trayEntry(left), 'right');
  await clickAt(initial.boardPoint(-96, 72), 'right');
  assert.deepEqual((await playLayout(page)).parked.map(({ id }) => id), [left]);
  await clickAt(await trayEntry(right), 'right');
  await clickAt(initial.boardPoint(32, 72), 'left');
  const joined = await playLayout(page);
  assert.equal(joined.parked.length, 2);
  assert.deepEqual(joined.parkedBorders, joined.parked.map(({ x, y, angle }) => ({
    x, y, angle, tint: 0x71897e,
  })), 'Each member of the parked group has a Forest-themed border');
  const parked = (layout, id) => layout.parked.find((entry) => entry.id === id);
  assert.equal(parked(joined, right).x - parked(joined, left).x, 128, 'The over-guide drop joins at the exact offset');
  assert.ok(joined.parked.every(({ angle }) => angle === 0), 'Neither drop button rotates the group');
  const joinedSave = await readSave(page);
  assert.deepEqual(joinedSave.progress.Windmill.placedPieceIds, []);
  assert.deepEqual(joinedSave.progress.Windmill.parkedGroups.map(({ memberIds }) => memberIds), [[left, right]]);
  assert.ok(!Object.hasOwn(joinedSave.progress.Windmill.trayOrientations, left));
  await page.reload();
  await waitForText('0 of 8 placed');
  await page.touchscreen.tap(340, 180);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  assert.deepEqual((await playLayout(page)).parked, joined.parked);
  assert.deepEqual(await readSave(page), joinedSave, 'Resuming the parked group does not rewrite it');

  const overlapId = 'piece-1-3';
  await clickAt(await trayEntry(overlapId), 'right');
  const overlapAt = joined.boardPoint(parked(joined, right).x, parked(joined, right).y);
  await clickAt(overlapAt, 'right');
  assert.equal((await playLayout(page)).parked.at(-1).id, overlapId);
  await clickAt(overlapAt, 'right');
  await clickAt(joined.tray[0], 'right');
  assert.deepEqual((await playLayout(page)).parked, joined.parked, 'The topmost outline receives input without disturbing the group below');

  const { board } = joined;
  await page.mouse.move(board.x + board.width - 80, board.y + board.height / 2);
  await page.mouse.wheel(0, -900);
  const zoomed = await playLayout(page);
  const pieceOnScreen = (layout, id) => {
    const { x, y } = parked(layout, id);
    return layout.boardPoint(x, y);
  };
  assert.ok(pieceOnScreen(zoomed, left).x < board.x, 'Zoom can take the off-guide piece out of view');
  const panY = board.y + board.height * 0.75;
  let panNeeded = board.x + 220 - pieceOnScreen(zoomed, left).x;
  while (panNeeded > 0) {
    const distance = Math.min(panNeeded, board.width - 100);
    await moveFinger(board.x + 40, panY, board.x + 40 + distance, panY);
    panNeeded -= distance;
  }
  const recovered = await playLayout(page);
  const leftOnScreen = pieceOnScreen(recovered, left);
  assert.ok(leftOnScreen.x > board.x + 200 && leftOnScreen.x < board.x + board.width,
    'Panning can recover the off-guide piece beyond the guide-only pan limit');

  const { x, y } = pieceOnScreen(recovered, right);
  await setAllowLoosePiecesOnBoard(false);
  assert.deepEqual((await readSave(page)).progress.Windmill, joinedSave.progress.Windmill);
  await page.evaluate(() => {
    const { sound } = window.puzzleArtworkScene.sys.game;
    const play = sound.play;
    window.groupSoundCalls = [];
    sound.play = function (key, config) {
      const started = play.call(this, key, config);
      window.groupSoundCalls.push({ key, started });
      return started;
    };
  });
  const takeGroupSounds = () => page.evaluate(() => window.groupSoundCalls.splice(0));
  const pickup = { key: 'piece-pickup', started: true };
  const drop = { key: 'piece-drop', started: true };
  await moveFinger(x, y, x + 40, y + 100);
  assert.deepEqual((await playLayout(page)).parked, recovered.parked, 'An unmatched drop restores the group pose when loose pieces are disabled');
  assert.deepEqual(await takeGroupSounds(), [pickup, drop]);
  await moveFinger(x, y, x + 40, y + 100, 'touchCancel');
  assert.deepEqual((await playLayout(page)).parked, recovered.parked, 'Touch cancellation restores both members');
  assert.deepEqual(await takeGroupSounds(), [pickup], 'A cancelled lift does not play the drop cue');
  await dispatch('touchStart', [x, y]);
  await dispatch('touchMove', [x + 20, y + 24]);
  await dispatch('touchStart', [x + 20, y + 24], [x + 160, y + 24]);
  await dispatch('touchMove', [x + 40, y + 24], [x + 140, y + 24]);
  await dispatch('touchEnd');
  const pinched = await playLayout(page);
  assert.ok(pinched.board.zoom < recovered.board.zoom, 'A second touch takes over the active piece drag to pinch');
  assert.deepEqual(pinched.parked, recovered.parked, 'Pinch does not commit the preview');
  assert.deepEqual(await takeGroupSounds(), [pickup]);

  await setAllowLoosePiecesOnBoard(true);
  const pivot = pieceOnScreen(pinched, right);
  const grabbed = { x: pivot.x + 20, y: pivot.y };
  const destination = { x: grabbed.x - 100, y: grabbed.y + 90 };
  await page.mouse.move(grabbed.x, grabbed.y);
  await page.mouse.down();
  await page.mouse.move(destination.x, destination.y, { steps: 8 });
  const lifted = await playLayout(page);
  assert.equal(lifted.parkedBorders.length, 0);
  assert.equal(lifted.liftedBorders, 2, 'Both borders travel with the group');
  assert.equal(lifted.liftShadows.length, 2, 'Every lifted member casts a shadow');
  assert.ok(Math.abs(lifted.liftShadows[1].x - lifted.liftShadows[0].x - 128 * lifted.board.zoom) < 1,
    'The shadows follow the distance between members at the current zoom');
  assert.deepEqual((await readSave(page)).progress.Windmill, joinedSave.progress.Windmill, 'A drag preview does not save');
  await page.mouse.up();
  const moved = await playLayout(page);
  assert.deepEqual(moved.liftShadows, [], 'Shadows disappear when the group is parked again');
  assert.deepEqual(await takeGroupSounds(), [pickup, drop], 'Parking a group plays one drop cue');
  const movedPivot = pieceOnScreen(moved, right);
  assert.ok(Math.abs(movedPivot.x - (destination.x - 20)) < 2 && Math.abs(movedPivot.y - destination.y) < 2,
    'The zoomed drop preserves the grab point on the group');
  assert.equal(parked(moved, right).x - parked(moved, left).x, 128);
  await tapAt(movedPivot);
  assert.deepEqual(await takeGroupSounds(), [{ key: 'piece-rotated', started: true }],
    'Turning a parked group plays one cue, not one per member');
  const turned = await playLayout(page);
  assert.deepEqual(parked(turned, right), { ...parked(moved, right), angle: 90 });
  assert.deepEqual(parked(turned, left), {
    ...parked(moved, left), x: parked(turned, right).x, y: parked(turned, right).y - 128, angle: 90,
  }, 'Touch rotation pivots around the tapped member');
  const { x: anchorX, y: anchorY } = parked(turned, right);
  assert.deepEqual((await readSave(page)).progress.Windmill.parkedGroups, [{
    memberIds: [left, right], anchorPieceId: right, position: { x: anchorX, y: anchorY }, quarterTurns: 1,
  }]);

  const grab = pieceOnScreen(turned, right);
  const slot = turned.tray.at(-1);
  await moveFinger(grab.x, grab.y, slot.x, slot.y);
  const returned = await playLayout(page);
  assert.deepEqual(returned.parked, []);
  assert.deepEqual(await takeGroupSounds(), [pickup, drop], 'Manually returning a group plays one drop cue');
  assert.deepEqual(returned.parkedBorders, []);
  assert.equal(returned.liftedBorders, 0, 'Returning the group removes its parked borders');
  assert.deepEqual(returned.tray.map(({ id }) => id), seededOrder);
  const progress = (await readSave(page)).progress.Windmill;
  assert.equal(progress.trayOrientations[left], 1);
  assert.equal(progress.trayOrientations[right], 1);
  assert.deepEqual(progress.placedPieceIds, []);
  assert.deepEqual(progress.parkedGroups, []);
  assert.deepEqual(errors, []);
});

scenario('break piece off targets the topmost member and splits a bridge on touch or mouse input', async (t) => {
  const { page, canvas, waitForText, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const { dispatch, moveFinger } = await touchController(page);
  await page.touchscreen.tap(340, 180);
  await playSelection({ connectorStyle: 'None', pieceRotation: true });
  await waitForText('0 of 8 placed');
  await dragDivider(page, moveFinger, { x: 552 });
  const layout = () => playLayout(page);
  const initial = await layout();
  await page.evaluate(() => {
    const { sound } = window.puzzleArtworkScene.sys.game;
    const play = sound.play;
    window.puzzleSoundCalls = [];
    sound.play = function (key, ...args) {
      const started = play.call(this, key, ...args);
      if (key !== 'piece-rotated') window.puzzleSoundCalls.push({ key, started });
      return started;
    };
  });
  const puzzleSoundCalls = () => page.evaluate(() => window.puzzleSoundCalls);
  assert.equal(initial.breakButton.visible, false);
  const puzzle = createPuzzle(compactSize, 'none', 233, 'none', true);
  const chain = ['piece-0-0', 'piece-0-1', 'piece-0-2', 'piece-0-3'];
  const [left, bridge, inner, end] = chain;
  const pickup = { key: 'piece-pickup', started: true };
  const drop = { key: 'piece-drop', started: true };
  const join = { key: 'piece-joined', started: true };
  const expectedSounds = [];
  const cover = 'piece-1-3';
  const clickAt = ({ x, y }, button = 'left') => page.mouse.click(x, y, { button });
  const tapAt = ({ x, y }) => page.touchscreen.tap(x, y);
  const buttonCenter = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });
  const trayEntry = async (id) => (await layout()).tray.find((entry) => entry.id === id);
  const screenPiece = (state, id) => {
    const { x, y } = state.parked.find((entry) => entry.id === id);
    return state.boardPoint(x, y);
  };
  const waitForDetachedPiece = async (id) => {
    const { position } = (await readSave(page)).progress.Windmill.parkedGroups.find(({ anchorPieceId }) => anchorPieceId === id);
    await page.waitForFunction(({ id, x, y }) => {
      const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
      const camera = scene.cameras.getCamera('Puzzle board');
      const layer = scene.children.list.find((object) => object.type === 'Layer' && !(object.cameraFilter & camera.id));
      const piece = layer.list.find(({ frame }) => frame?.name === id);
      return piece?.x === x && piece.y === y;
    }, { id, ...position });
    return layout();
  };
  for (const [column, id] of chain.entries()) {
    const entry = await trayEntry(id);
    for (let turns = puzzle.orientationOf(id); turns % 4; turns++) await tapAt(entry);
    await clickAt(entry, 'right');
    await clickAt(initial.boardPoint(38 + 128 * column, 144));
    expectedSounds.push(pickup, column === 0 ? drop : join);
    assert.deepEqual(await puzzleSoundCalls(), expectedSounds, 'Parking and joining play different drop cues');
  }
  const joined = await layout();
  assert.deepEqual(joined.parked.map(({ id }) => id), chain);
  assert.equal(joined.breakButton.visible, true);
  assert.equal(joined.breakButton.width, joined.nativeSizeButton.width);
  assert.equal(joined.breakButton.height, joined.nativeSizeButton.height);
  assert.ok(joined.breakButton.x >= joined.board.x && joined.breakButton.x < joined.board.x + 20);
  assert.equal(joined.breakButton.y - joined.board.y, joined.breakButton.x - joined.board.x);
  const button = buttonCenter(joined.breakButton);
  const bridgePoint = screenPiece(joined, bridge);
  const cursor = () => canvas.evaluate((element) => getComputedStyle(element).cursor);

  await clickAt(await trayEntry(cover), 'right');
  await clickAt(bridgePoint);
  const overlapped = await layout();
  assert.equal(overlapped.parked.at(-1).id, cover);
  await clickAt(button);
  assert.equal((await layout()).breakButton.armed, true);
  const expectedScissors = /^url\("data:image\/svg\+xml,.*\) 12 12, crosshair$/;
  const blankBoard = { x: joined.board.x + joined.board.width - 10, y: joined.board.y + joined.board.height - 10 };
  await page.mouse.move(blankBoard.x, blankBoard.y);
  assert.match(await cursor(), expectedScissors, 'The armed tool shows scissors even over empty board space');
  await page.mouse.down();
  assert.equal(await cursor(), 'grabbing');
  await page.mouse.up();
  assert.match(await cursor(), expectedScissors, 'Releasing a pan restores scissors');
  await page.mouse.move(joined.divider.x, joined.divider.y);
  assert.equal(await cursor(), 'ew-resize');
  await page.mouse.move(joined.tray[0].x, joined.tray[0].y);
  assert.equal(await cursor(), 'default');
  await clickAt(bridgePoint);
  const masked = await layout();
  assert.deepEqual(masked.parked, overlapped.parked, 'A topmost singleton blocks the joined member beneath');
  assert.equal(masked.breakButton.armed, true);
  await clickAt(button);
  assert.equal((await layout()).breakButton.armed, false);
  await page.mouse.move(blankBoard.x, blankBoard.y);
  assert.equal(await cursor(), 'default');

  const pivot = screenPiece(joined, left);
  await clickAt(pivot);
  const rotated = await layout();
  assert.deepEqual(rotated.parked.map(({ id }) => id), [cover, ...chain], 'Rotating raises the full group above the cover');
  assert.equal(rotated.parked.at(-1).angle, 90);
  await clickAt(bridgePoint, 'right');
  await clickAt(joined.tray[0]);
  for (let turns = 1; turns < 4; turns++) await clickAt(pivot);
  assert.deepEqual((await layout()).parked, joined.parked);

  await tapAt(button);
  await dispatch('touchStart', [bridgePoint.x, bridgePoint.y]);
  await dispatch('touchCancel');
  const cancelled = await layout();
  assert.equal(cancelled.breakButton.armed, false);
  assert.deepEqual(cancelled.parked, joined.parked);
  await tapAt(button);
  await moveFinger(bridgePoint.x, bridgePoint.y, bridgePoint.x, bridgePoint.y + 40);
  const dragged = await layout();
  assert.equal(dragged.breakButton.armed, false);
  assert.deepEqual(dragged.parked, joined.parked, 'Dragging an armed contact has no piece side effects');

  await tapAt(button);
  const { x, y } = bridgePoint;
  await dispatch('touchStart', [x, y]);
  await dispatch('touchStart', [x, y], [x + 80, y]);
  await dispatch('touchMove', [x - 10, y], [x + 90, y]);
  await dispatch('touchEnd');
  const pinched = await layout();
  assert.ok(pinched.board.zoom > joined.board.zoom);
  assert.equal(pinched.breakButton.armed, true, 'Pinching while pressing a member keeps break mode armed');
  assert.deepEqual(pinched.parked, joined.parked, 'Pinch handoff does not detach or move a piece');
  expectedSounds.push(pickup, drop, pickup, drop);
  assert.deepEqual(await puzzleSoundCalls(), expectedSounds, 'Only parking and returning the covering piece play cues');

  const pinchedBridge = screenPiece(pinched, bridge);
  await tapAt(pinchedBridge);
  const split = await waitForDetachedPiece(bridge);
  assert.equal(split.breakButton.armed, false);
  assert.deepEqual(split.parked.slice(0, -1), [0, 2, 3].map((index) => joined.parked[index]));
  const detached = split.parked.at(-1);
  assert.deepEqual(detached, { ...joined.parked[1], y: detached.y }, 'Only the bridge moves, without rotating');
  const detachDistance = (puzzle.snapTolerance + 6) / 2;
  assert.equal(detached.y, joined.parked[1].y - detachDistance, 'The bridge moves away from both neighbors');
  assert.ok(split.parkedBorders.some(({ x, y }) => x === detached.x && y === detached.y));
  assert.deepEqual((await readSave(page)).progress.Windmill.parkedGroups.map(({ memberIds }) => memberIds),
    [[left], [inner, end], [bridge]], 'The saved workspace records each remaining component separately');
  await clickAt(screenPiece(split, bridge), 'right');
  await clickAt(split.tray[0]);
  assert.deepEqual((await layout()).parked.map(({ id }) => id), [left, inner, end], 'Only the detached bridge returns');

  await clickAt(button);
  await page.keyboard.press('Escape');
  assert.equal((await layout()).breakButton.armed, false);
  await clickAt(button);

  const beforeFit = await layout();
  assert.equal(beforeFit.fitButton.visible, true);
  await tapAt(buttonCenter(beforeFit.fitButton));
  const fitted = await layout();
  assert.equal(fitted.fitButton.visible, false);
  assert.equal(fitted.breakButton.armed, true, 'Fit board keeps break mode armed');

  const { board } = fitted;
  await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
  await page.mouse.wheel(0, 200);
  const wheeled = await layout();
  assert.ok(wheeled.board.zoom < board.zoom);
  assert.equal(wheeled.breakButton.armed, true, 'Wheel zoom keeps break mode armed');

  assert.equal(wheeled.nativeSizeButton.visible, true);
  await tapAt(buttonCenter(wheeled.nativeSizeButton));
  const native = await layout();
  assert.equal(native.board.zoom, 1);
  assert.equal(native.breakButton.armed, true, '1× keeps break mode armed');
  const endPoint = screenPiece(native, end);
  await clickAt(endPoint);
  const singles = await waitForDetachedPiece(end);
  assert.equal(singles.breakButton.visible, false);
  assert.equal(await cursor(), 'default', 'Detaching a piece clears the scissors cursor');
  assert.deepEqual(singles.parked.slice(0, -1), split.parked.slice(0, 2));
  const detachedEnd = singles.parked.at(-1);
  assert.deepEqual(detachedEnd, { ...joined.parked[3], x: detachedEnd.x }, 'A mouse click detaches without rotating');
  assert.equal(detachedEnd.x, joined.parked[3].x + detachDistance, 'The end moves directly away from its neighbor');

  await clickAt(screenPiece(singles, end), 'right');
  await clickAt(singles.boardPoint(joined.parked[3].x, joined.parked[3].y));
  assert.equal((await layout()).breakButton.visible, true, 'A later drop can rejoin the pieces');
  await clickAt(screenPiece(await layout(), end), 'right');
  await page.evaluate(() => {
    const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
    const camera = scene.cameras.getCamera('Puzzle board');
    const layer = scene.children.list.find((object) => object.type === 'Layer' && !(object.cameraFilter & camera.id));
    scene.input.once('pointerdown', () => {
      const highlight = layer.list.find(({ name }) => name === 'Placement edge highlight');
      const points = [[256, 72], [384, 72], [512, 72], [320, 0], [448, 0], [320, 144], [448, 144]];
      window.groupPlacementEdgeAlpha = highlight ? points.map(([x, y]) => {
        const column = Math.floor((x - highlight.x) / highlight.scaleX + highlight.displayOriginX);
        const row = Math.floor((y - highlight.y) / highlight.scaleY + highlight.displayOriginY);
        return highlight.texture.context.getImageData(column, row, 1, 1).data[3];
      }) : [];
    });
  });
  await clickAt(pieceTarget(await layout(), end));
  await waitForText('2 of 8 placed');
  const edgeAlpha = await page.evaluate(() => window.groupPlacementEdgeAlpha);
  assert.equal(edgeAlpha.length, 7);
  assert.ok(edgeAlpha.every((alpha) => alpha > 128), `The outer edges and shared seam all light up: ${edgeAlpha}`);
  const placed = await layout();
  assert.deepEqual(placed.parked.map(({ id }) => id), [left]);
  assert.equal(placed.parkedBorders.length, 1, 'Only the remaining parked piece keeps its border');
  assert.equal(placed.liftedBorders, 0);
  assert.equal(placed.breakButton.visible, false);
  assert.deepEqual((await readSave(page)).progress.Windmill.placedPieceIds, [inner, end]);
  assert.deepEqual(await puzzleSoundCalls(), [
    ...expectedSounds,
    { key: 'piece-detached', started: true },
    pickup, drop,
    { key: 'piece-detached', started: true },
    pickup, join,
    pickup, { key: 'piece-placed', started: true },
  ], 'Each successful action plays its cue once');
  assert.deepEqual(errors, []);
});

scenario('Sequential locks tray pieces while keeping touch scrolling and saves the active order', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const { moveFinger } = await touchController(page);
  await page.touchscreen.tap(340, 180);
  await playSelection({ connectorStyle: 'None', challengeMode: 'sequential' });
  await waitForText('0 of 8 placed');
  await uiControl(page, { name: 'Challenge rules' });
  const save = () => readSave(page);
  assert.equal((await save()).recentOptions.challengeMode, 'sequential');
  assert.equal((await save()).progress.Windmill, undefined);

  const firstSlot = async () => pixelAt(page, await canvas.screenshot(), 75, 136);
  const firstColor = await firstSlot();
  const lockedColor = await pixelAt(page, await canvas.screenshot(), 75, 239);
  assert.equal(lockedColor[0], lockedColor[1], 'A disabled piece should be grayscale');
  assert.equal(lockedColor[1], lockedColor[2]);
  assert.notEqual(firstColor[0], firstColor[1], 'An available piece should keep its colors');
  await moveFinger(75, 239, 75, 136);
  assert.notDeepEqual(await firstSlot(), firstColor, 'A swipe on a disabled piece should scroll');
  await moveFinger(75, 136, 75, 239);
  assert.deepEqual(await firstSlot(), firstColor);

  await dragDivider(page, moveFinger, { x: 552 });
  const layout = await playLayout(page);
  const [active, locked] = layout.tray;
  const firstTarget = cellCenter(layout, 2, 1);
  const secondTarget = cellCenter(layout, 3, 0);
  await page.mouse.move(locked.x, locked.y);
  await page.mouse.down();
  await page.mouse.move(secondTarget.x, secondTarget.y, { steps: 6 });
  await page.mouse.up();
  assert.equal((await save()).progress.Windmill, undefined, 'A disabled piece should not lift with the mouse');
  await moveFinger(active.x, active.y, firstTarget.x, firstTarget.y, 'touchCancel');
  assert.equal((await save()).progress.Windmill, undefined);
  assert.deepEqual(await firstSlot(), firstColor, 'Cancellation should return the same active piece');
  await moveFinger(active.x, active.y, firstTarget.x, firstTarget.y);
  await waitForText('1 of 8 placed');
  const attempt = (await save()).progress.Windmill;
  assert.equal(attempt.setup.challengeMode, 'sequential');
  assert.deepEqual(attempt.placedPieceIds, ['piece-1-2']);
  const nextColor = await firstSlot();
  assert.notEqual(nextColor[0], nextColor[1]);

  await page.reload();
  await waitForText('Windmill');
  await page.touchscreen.tap(340, 180);
  await waitForText('Resume');
  await clickDialog(100, resumeActionY);
  await waitForText('1 of 8 placed');
  const resumed = await playLayout(page);
  assert.deepEqual(await firstSlot(), nextColor);
  const next = resumed.tray[0];
  assert.equal(next.id, 'piece-0-3');
  const resumedTarget = cellCenter(resumed, 3, 0);
  await moveFinger(next.x, next.y, resumedTarget.x, resumedTarget.y);
  await waitForText('2 of 8 placed');
  assert.deepEqual((await save()).progress.Windmill.placedPieceIds, ['piece-1-2', 'piece-0-3']);
  assert.deepEqual(errors, []);
});

scenario('Seed returns loose pieces when cut off or when the seed is placed', async (t) => {
  const { page, waitForText, errors, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const { moveFinger } = await touchController(page);
  await page.touchscreen.tap(340, 180);
  await playSelection({ connectorStyle: 'None', challengeMode: 'seed' });
  await waitForText('0 of 8 placed');
  await dragDivider(page, moveFinger, { x: 552 });

  const [left, right, seed] = ['piece-0-0', 'piece-0-1', 'piece-0-2'];
  const dropFromTray = async (id, x, y) => {
    const state = await playLayout(page);
    const entry = state.tray.find((entry) => entry.id === id);
    const target = state.boardPoint(x, y);
    await moveFinger(entry.x, entry.y, target.x, target.y);
  };

  await dropFromTray(left, 38, 144);
  await dropFromTray(right, 38, 144);
  assert.deepEqual((await playLayout(page)).parked.map(({ id }) => id), [left]);
  await dropFromTray(right, 166, 144);
  const joined = await playLayout(page);
  assert.deepEqual(joined.parked.map(({ id }) => id), [left, right]);
  const scissors = joined.breakButton;
  await page.touchscreen.tap(scissors.x + scissors.width / 2, scissors.y + scissors.height / 2);
  const cut = joined.boardPoint(166, 144);
  await page.touchscreen.tap(cut.x, cut.y);
  const split = await playLayout(page);
  assert.deepEqual(split.parked, joined.parked.slice(0, 1));
  assert.ok(split.tray.some(({ id }) => id === right));
  assert.equal(split.breakButton.visible, false);
  assert.equal(split.moveTrayButton.visible, false, 'Seed must hide bulk parking with a nonempty tray');
  assert.equal(split.sortButton.visible, false, 'Seed must hide Sort even with a parked edge');
  assert.deepEqual((await readSave(page)).progress.Windmill.parkedGroups.map(({ memberIds }) => memberIds), [[left]]);

  await dropFromTray(seed, 320, 72);
  await waitForText('1 of 8 placed');
  await dropFromTray(right, 166, 144);
  const afterPlacement = await playLayout(page);
  assert.deepEqual(afterPlacement.parked, []);
  assert.ok(afterPlacement.tray.some(({ id }) => id === left));
  assert.ok(afterPlacement.tray.some(({ id }) => id === right));
  const saved = (await readSave(page)).progress.Windmill;
  assert.deepEqual(saved.placedPieceIds, [seed]);
  assert.deepEqual(saved.parkedGroups, []);
  assert.deepEqual(errors, []);
});

scenario('Seed previews an on-target disconnected drop without saving it', async (t) => {
  const { page, canvas, waitForText, errors, playSelection, setAllowLoosePiecesOnBoard } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const { moveFinger } = await touchController(page);
  const message = 'Piece must be connected to seed group';
  await setAllowLoosePiecesOnBoard(false);
  await page.touchscreen.tap(340, 180);
  await playSelection({ connectorStyle: 'None', challengeMode: 'seed' });
  await waitForText('0 of 8 placed');
  await dragDivider(page, moveFinger, { x: 552 });
  const layout = await playLayout(page);
  const first = layout.tray[0];
  const firstTarget = cellCenter(layout, 2, 1);
  await moveFinger(first.x, first.y, firstTarget.x, firstTarget.y);
  await waitForText('1 of 8 placed');
  const saved = await readSave(page);
  assert.deepEqual(saved.progress.Windmill.placedPieceIds, ['piece-1-2']);

  const next = (await playLayout(page)).tray[0];
  const miss = cellCenter(layout, 2, 0);
  await moveFinger(next.x, next.y, miss.x, miss.y);
  assert.equal(await page.evaluate((text) => window.paintedText.includes(text), message), false,
    'An ordinary miss should not show a rule warning');

  const anchor = cellCenter(layout, 3, 0);
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.wheel(0, -200);
  const zoomed = await playLayout(page);
  const target = cellCenter(zoomed, 3, 0);
  const before = await canvas.screenshot();
  await page.mouse.move(next.x, next.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await page.mouse.up();
  const preview = await canvas.screenshot();
  assert.notDeepEqual(await pixelAt(page, preview, target.x, target.y), await pixelAt(page, before, target.x, target.y),
    'The rejected piece should briefly appear at its target on the zoomed board');
  const { width, data } = PNG.sync.read(preview);
  const edge = Math.floor(zoomed.boardPoint(384, 0).x);
  const hasRedOutline = [-2, -1, 0, 1, 2].some((offset) => {
    const [red, green, blue] = data.subarray((Math.floor(target.y) * width + edge + offset) * 4);
    return red > Math.max(green, blue) + 40;
  });
  assert.ok(hasRedOutline, 'The preview should have a red outline');
  await waitForText(message);
  assert.deepEqual(await readSave(page), saved, 'A rejected drop should not save or change progress');

  const targetBefore = await pixelAt(page, before, target.x, target.y);
  const returnDeadline = Date.now() + 2000;
  let returned;
  let after;
  do {
    after = await canvas.screenshot();
    returned = await pixelAt(page, after, target.x, target.y);
  } while (returned.some((channel, i) => channel !== targetBefore[i]) && Date.now() < returnDeadline);
  assert.deepEqual(returned, targetBefore, 'The preview should disappear after the pulse');
  assert.deepEqual(await pixelAt(page, after, 660, 756), [71, 37, 42, 255],
    'The screen-space toast should still be visible after the preview ends');

  const neighbor = zoomed.tray.find(({ id }) => id === 'piece-1-3');
  const neighborTarget = cellCenter(zoomed, 3, 1);
  await moveFinger(neighbor.x, neighbor.y, neighborTarget.x, neighborTarget.y);
  await waitForText('2 of 8 placed');
  await moveFinger(next.x, next.y, target.x, target.y);
  await waitForText('3 of 8 placed');
  assert.deepEqual((await readSave(page)).progress.Windmill.placedPieceIds, ['piece-1-2', 'piece-1-3', 'piece-0-3']);
  assert.deepEqual(errors, []);
});

scenario('the development shortcut completes a rotated challenge and records it only once', async (t) => {
  const { page, waitForText, errors, clickDialog, playSelection } = await openPuzzle(t,
    { viewport: { width: 1320, height: 780 } }, '/tests/fixtures/compact-puzzle.html', undefined, true);
  await clickDialog(-320, -210);
  await playSelection({ challengeMode: 'sequential', pieceRotation: true });
  await playLayout(page);
  await page.keyboard.press('Control+F');
  assert.equal((await readSave(page)).history.Windmill, undefined);
  await page.keyboard.press('Control+Shift+F');
  await waitForText('8 of 8 placed');
  await page.keyboard.press('Control+Shift+F');
  const { progress, history } = await readSave(page);
  assert.equal(progress.Windmill, undefined);
  assert.equal(history.Windmill.length, 1);
  assert.equal(history.Windmill[0].setup.challengeMode, 'sequential');
  assert.equal(history.Windmill[0].setup.pieceRotation, true);
  assert.deepEqual(errors, []);
}, 40_000);

scenario('new material pieces follow the artwork reveal and do not replay after reload', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog } = await openPuzzle(t,
    { viewport: { width: 1320, height: 780 } }, '/tests/fixtures/compact-puzzle.html', undefined, true);
  const puzzle = createPuzzle(compactSize, 'none', 42, 'no-guide', true);
  const placedPieceIds = ['piece-0-0'];
  const trayOrientations = Object.fromEntries(puzzle.trayPieces.filter(({ id }) => !placedPieceIds.includes(id))
    .map(({ id }) => [id, puzzle.orientationOf(id)]));
  const attempt = {
    setup: { size: compactSize, targetTier: 300, seed: 42, connectorStyle: 'none', animationSpeed: 'Normal',
      challengeMode: 'no-guide', pieceRotation: true },
    placedPieceIds, trayOrientations, parkedGroups: [],
  };
  const expectedPieces = ['wood', 'silver', 'obsidian', 'titanium'];
  const resume = async () => {
    await page.evaluate(({ version, attempt }) => {
      const key = 'live-jigsaw.save';
      const save = JSON.parse(localStorage.getItem(key)) ?? { version };
      const settings = { ...save.settings, theme: 'Forest', piecePlacementEffect: 'Spark Burst' };
      localStorage.setItem(key, JSON.stringify({ ...save, settings, progress: { Windmill: attempt } }));
    }, { version: saveVersion, attempt });
    await page.reload();
    await waitForPicker(page);
    await clickDialog(-320, -210);
    await waitForText('Resume');
    await clickDialog(100, resumeActionY);
    await playLayout(page);
  };
  await resume();
  await page.setViewportSize({ width: 1320, height: 420 });
  await playLayout(page);
  await page.evaluate(() => {
    const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
    const camera = scene.cameras.getCamera('Puzzle board');
    const layer = scene.children.list.find((object) => object.type === 'Layer' && !(object.cameraFilter & camera.id));
    const watch = window.rewardWatch = { camera, layer };
    const addContainer = scene.add.container;
    scene.add.container = function (...args) {
      const container = addContainer.apply(this, args);
      if (!watch.panel && layer.getByName('Finished artwork')) {
        watch.panel = container;
        watch.artworkAlpha = layer.getByName('Finished artwork').alpha;
        watch.alreadySaved = JSON.parse(localStorage.getItem('live-jigsaw.save')).rewards.Windmill;
      }
      return container;
    };
    scene.events.once('shutdown', () => { scene.add.container = addContainer; });
  });
  await page.keyboard.press('Control+Shift+F');
  await waitForText('8 of 8 placed');
  const { progress, history, rewards } = await readSave(page);
  assert.equal(progress.Windmill, undefined);
  assert.equal(history.Windmill[0].setup.targetTier, 300);
  assert.equal(history.Windmill[0].setup.size, undefined);
  assert.deepEqual(rewards.Windmill, expectedPieces);
  await page.waitForFunction(() => window.rewardWatch.panel?.alpha === 1
    && window.rewardWatch.layer.getByName('Placement spark burst'));
  const sample = await page.evaluate(() => {
    const { panel, layer, camera } = window.rewardWatch;
    const x = Math.round(panel.x + 18);
    const y = Math.round(panel.y + 22);
    const point = camera.getWorldPoint(x, y);
    return { x, y, overArtwork: layer.getByName('Finished artwork').getBounds().contains(point.x, point.y) };
  });
  const screenshot = await canvas.screenshot({ scale: 'css' });
  assert.ok(await page.evaluate(() => Boolean(window.rewardWatch.layer.getByName('Placement spark burst'))),
    'The screenshot was taken while celebration particles were active');
  assert.ok(sample.overArtwork, 'The sampled part of the panel overlaps the finished artwork');
  const pixel = await pixelAt(page, screenshot, sample.x, sample.y);
  assert.ok([48, 69, 63, 255].every((channel, index) => Math.abs(channel - pixel[index]) <= 8),
    `Expected the translucent Forest panel surface over the artwork, got rgba(${pixel.join(', ')})`);
  const revealed = await page.evaluate(() => {
    const { panel, artworkAlpha, alreadySaved } = window.rewardWatch;
    const icons = panel.list.filter(({ type }) => type === 'Image');
    const canvas = document.createElement('canvas');
    canvas.width = 624;
    canvas.height = 744;
    const context = canvas.getContext('2d');
    context.drawImage(icons[0].texture.getSourceImage(), 0, 0);
    const woodAlpha = (x, y) => context.getImageData(x, y, 1, 1).data[3];
    return {
      artworkAlpha, alreadySaved,
      labels: panel.list.filter(({ type }) => type === 'Text').map(({ text }) => text),
      frames: icons.map(({ frame }) => frame.name),
      textureCount: new Set(icons.map(({ texture }) => texture)).size,
      woodAlpha: [woodAlpha(14, 14), woodAlpha(136, 142), woodAlpha(134, 232)],
      interactive: Boolean(panel.input),
    };
  });
  assert.deepEqual(revealed, {
    artworkAlpha: 1, alreadySaved: expectedPieces,
    labels: ['You have earned', 'Wood', 'Silver', 'Obsidian', 'Titanium'], frames: expectedPieces,
    textureCount: 1, woodAlpha: [0, 255, 255], interactive: false,
  });
  await page.setViewportSize({ width: 300, height: 640 });
  await page.waitForFunction(() => {
    const { panel } = window.rewardWatch;
    const icons = panel.list.filter(({ type }) => type === 'Image');
    return panel.x >= 0 && panel.x + panel.getBounds().width <= 300 && icons.at(-1).y > icons[0].y;
  });
  await pressHeader(page, 'All puzzles');
  await waitForPicker(page);
  assert.equal(await page.evaluate(() => Boolean(window.rewardWatch.panel.scene)), false);
  const pickerRewards = await page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [card] = panel.getElement('panel.cards').getChildren();
    return card.getChildren().filter(({ texture, frame }) => texture?.key === 'puzzle-reward-pieces' && frame.name !== 'halo')
      .map(({ frame }) => frame.name);
  });
  assert.deepEqual(pickerRewards, expectedPieces, 'The picker shows the just-earned pieces on return');

  await page.setViewportSize({ width: 1320, height: 780 });
  await resume();
  await page.keyboard.press('Control+Shift+F');
  await uiControl(page, { name: 'All puzzles', primary: true }, 15_000);
  assert.equal(await page.evaluate(() => {
    const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
    const name = 'New material pieces';
    return scene.children.list.some((object) => object.name === name
      || (object.type === 'Layer' && object.getByName(name)));
  }), false, 'The repeat clear still celebrates, without replaying awards');
  const repeated = await readSave(page);
  assert.equal(repeated.history.Windmill.length, 2);
  assert.deepEqual(repeated.rewards.Windmill, expectedPieces);
  assert.deepEqual(errors, []);
}, 40_000);

scenario('the puzzle seed selects the celebration ripple origin', async (t) => {
  const { page, waitForText, errors, clickDialog } = await openPuzzle(t,
    { viewport: { width: 1320, height: 780 } }, '/tests/fixtures/compact-puzzle.html', undefined, true);
  const ripples = new Map();
  for (const [seed, first, last] of [
    [7, [192, 72], [448, 216]], // Center
    [0, [64, 72], [448, 216]], // Top left
    [6, [448, 72], [64, 216]], // Top right
    [1, [64, 216], [448, 72]], // Bottom left
    [4, [448, 216], [64, 72]], // Bottom right
    [0, [64, 72], [448, 216]],
  ]) {
    await page.evaluate(({ seed, size, version }) => localStorage.setItem('live-jigsaw.save', JSON.stringify({
      version, progress: { Windmill: {
        setup: { seed, size, targetTier: null, connectorStyle: 'none', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false },
        placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [],
      } },
    })), { seed, size: compactSize, version: saveVersion });
    await page.reload();
    await waitForPicker(page);
    await clickDialog(-320, -210);
    await waitForText('Resume');
    await clickDialog(100, resumeActionY);
    await waitForText('1 of 8 placed');
    await playLayout(page);
    await page.evaluate(() => {
      const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
      const camera = scene.cameras.getCamera('Puzzle board');
      const layer = scene.children.list.find((object) => object.type === 'Layer' && !(object.cameraFilter & camera.id));
      window.ripplePoints = [];
      const add = layer.add;
      layer.add = function (object) {
        if (object.name === 'Placement settle highlight') window.ripplePoints.push([object.x, object.y]);
        return add.call(this, object);
      };
    });
    await page.keyboard.press('Control+Shift+F');
    await uiControl(page, { name: 'All puzzles', primary: true }, 15_000);
    const points = await page.evaluate(() => window.ripplePoints);
    assert.equal(points.length, 9, 'All eight pieces and the artwork border animate');
    assert.deepEqual(points[0], first, `First piece for seed ${seed}`);
    assert.deepEqual(points[7], last, `Last piece for seed ${seed}`);
    assert.deepEqual(points[8], [256, 144], 'The artwork border still animates last');
    if (ripples.has(seed)) assert.deepEqual(points, ripples.get(seed), 'The same seed replays the same ripple');
    ripples.set(seed, points);
  }
  assert.deepEqual(errors, []);
}, 90_000);

scenario('No Guide progress resumes, resets, and records each completion', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog, playSelection } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  }, compactPuzzlePath, (page) => page.addInitScript((version) => {
    if (!localStorage.getItem('live-jigsaw.save')) localStorage.setItem('live-jigsaw.save', JSON.stringify({
      version, settings: { music: { autoplay: true, volume: 0.4 } },
    }));
  }, saveVersion));
  const pickWindmill = () => clickDialog(-320, -210);
  const backToPicker = async () => {
    await page.evaluate(() => { window.paintedText = []; });
    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
  };
  const drag = async (x, y, targetX, targetY) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(targetX, targetY, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(() => new Promise(requestAnimationFrame));
  };
  const widenTray = () => dragDivider(page, drag, { x: 552 });
  const pieceCount = compactSize.columns * compactSize.rows;
  const savedMusicVolume = (await readSave(page)).settings.music.volume;
  const getAttempt = async () => (await readSave(page)).progress.Windmill;
  const getHistory = async () => (await readSave(page)).history.Windmill ?? [];
  const placeNextPiece = async () => {
    const placedCount = (await getAttempt())?.placedPieceIds.length ?? 0;
    const completedCount = (await getHistory()).length;
    const layout = await playLayout(page);
    const { id, x, y } = layout.tray[0];
    const target = pieceTarget(layout, id);
    await drag(x, y, target.x, target.y);
    assert.ok((await getAttempt())?.placedPieceIds.length > placedCount || (await getHistory()).length > completedCount,
      'The first tray piece should snap at its target');
    return { ...target, id };
  };
  const watchCelebration = (effectName = 'Placement settle highlight') => page.evaluate((effectName) => {
    const scene = window.puzzleArtworkScene.sys.game.scene.getScene('PlayPuzzle');
    const camera = scene.cameras.getCamera('Puzzle board');
    const layer = scene.children.list.find((object) => object.type === 'Layer' && !(object.cameraFilter & camera.id));
    const watch = window.completionWatch = { cues: [], effects: [], objects: [], textures: [] };
    const music = scene.scene.get('MusicPlayer');
    const volume = () => music.trackSound?.volume;
    const addSound = scene.sound.add;
    scene.sound.add = function (key, ...args) {
      const sound = addSound.call(this, key, ...args);
      if (key === 'puzzle-completed') {
        sound.once('play', () => {
          watch.cues.push({ alpha: layer.getByName('Finished artwork').alpha, volume: volume() });
        });
        sound.once('complete', () => {
          watch.audioFinishedAt = performance.now();
          watch.volumeAtAudioEnd = volume();
        });
      }
      return sound;
    };
    scene.events.once('shutdown', () => { scene.sound.add = addSound; });
    const add = layer.add;
    layer.add = function (object) {
      if (watch.cues.length && object.name === effectName) {
        watch.effects.push({ x: object.x, y: object.y, width: object.width, height: object.height,
          active: watch.objects.filter((previous) => previous.scene).length });
        watch.objects.push(object);
        if (object.texture) watch.textures.push(object.texture.key);
        object.once('destroy', () => { watch.lastEffectEndedAt = performance.now(); });
      }
      return add.call(this, object);
    };
  }, effectName);
  const assertCelebrationReleased = () => page.evaluate(() => {
    const { objects, textures } = window.completionWatch;
    const game = window.puzzlePickerScene.sys.game;
    return objects.every((object) => !object.scene) && textures.every((key) => !game.textures.exists(key))
      && game.sound.getAll('puzzle-completed').length === 0;
  });

  assert.equal(await page.evaluate(() => window.paintedText.some((text) =>
    text === 'Completed' || /^\d+ of \d+ placed$/.test(text))), false, 'Untouched puzzles should have no status');
  await pickWindmill();
  await playSelection({ connectorStyle: 'None', animationSpeed: 'Fast', challengeMode: 'no-guide' });
  await waitForText('0 of 8 placed');
  assert.equal(await getAttempt(), undefined);
  await backToPicker();
  await pickWindmill();
  await playSelection();
  await waitForText('0 of 8 placed');
  await page.keyboard.press('Control+Shift+F');
  assert.equal((await getHistory()).length, 0, 'The shortcut is unavailable in the production build');
  assert.equal(await page.evaluate(() => window.paintedText.includes('Resume')), false);
  await widenTray();
  const layout = await playLayout(page);
  const emptyCell = cellCenter(layout, 0, 0);
  const guide = await canvas.screenshot();
  const boardBackground = [32, 46, 42, 255];
  assert.deepEqual(await pixelAt(page, guide, emptyCell.x, emptyCell.y), boardBackground);
  assert.deepEqual(await pixelAt(page, guide, Math.floor(layout.artwork.x), 400), [113, 137, 126, 255], 'A border should mark the puzzle bounds');
  await openGraphicsSettings(page);
  await pressSetting(page, 'Slate');
  await pressSetting(page, 'Done');
  await waitForDialogClosed(page, 'Settings');
  await openGameSettings(page);
  await pressSetting(page, 'Black and White');
  await pressSetting(page, 'Done');
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), emptyCell.x, emptyCell.y), [33, 44, 59, 255],
    'Theme and filter changes should keep the guide hidden');
  await openGraphicsSettings(page);
  await waitForText('Color theme');
  await pressSetting(page, 'Forest');
  await pressSetting(page, 'Done');
  const firstTarget = await placeNextPiece();
  const firstSave = await getAttempt();
  assert.deepEqual(firstSave.placedPieceIds, [firstTarget.id]);
  assert.equal(firstSave.setup.connectorStyle, 'none');
  assert.equal(firstSave.setup.animationSpeed, 'Fast');
  assert.equal(firstSave.setup.challengeMode, 'no-guide');
  assert.equal(firstSave.setup.targetTier, 40);
  assert.deepEqual(firstSave.setup.size, { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 28 });
  assert.ok(Number.isInteger(firstSave.setup.seed));
  const placedColor = await pixelAt(page, await canvas.screenshot(), firstTarget.x, firstTarget.y);
  assert.notDeepEqual(placedColor, await pixelAt(page, guide, firstTarget.x, firstTarget.y));

  await page.reload();
  await waitForPicker(page);
  await pickWindmill();
  await waitForText('Resume');
  assert.equal(await page.evaluate(() => typeof window.desktopSave), 'undefined');
  const resumeText = await page.evaluate(() => window.paintedText);
  for (const line of ['1 of 8 placed', 'Puzzle size: 8', 'Connector style: None',
    'Animation speed: Fast', 'Challenge mode: No Guide']) {
    assert.ok(resumeText.includes(line), `The resume dialog should show ${line}`);
  }
  assert.ok(!resumeText.includes('1 of 8 pieces placed'));
  await clickDialog(-6, resumeActionY);
  await waitForText('Piece count');
  await clickControl(page, { text: '32' });
  await page.keyboard.press('Escape');
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await getAttempt(), firstSave);
  assert.deepEqual((await readSave(page)).recentOptions, {
    pieceCount: 8, pieceShape: 'vertical-short', connectorStyle: 'none', animationSpeed: 'Fast', challengeMode: 'no-guide', pieceRotation: false,
  });
  await page.evaluate(() => { window.paintedText = []; });
  await pickWindmill();
  await waitForText('Resume');
  await page.evaluate(() => { window.paintedText = []; });
  await clickDialog(100, resumeActionY);
  await waitForText('1 of 8 placed');
  await uiControl(page, { name: 'Challenge rules' });
  await widenTray();
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), firstTarget.x, firstTarget.y), placedColor);
  assert.equal(savedMusicVolume, 0.4);
  await waitForMusicVolume(page, savedMusicVolume);
  await watchCelebration();
  for (let count = 1; count < pieceCount; count += 1) await placeNextPiece();
  await waitForText('8 of 8 placed');
  const findBoardEdge = (screenshot) => {
    const { width, data } = PNG.sync.read(screenshot);
    for (let x = 24; x < width; x += 1) {
      const offset = (105 * width + x) * 4;
      if (data[offset] === 32 && data[offset + 1] === 46 && data[offset + 2] === 42) return x;
    }
    assert.fail('Expected to find the board background');
  };
  const startingEdge = findBoardEdge(guide);
  let sliding = await canvas.screenshot();
  if (findBoardEdge(sliding) === startingEdge) sliding = await canvas.screenshot();
  const boardEdge = findBoardEdge(sliding);
  assert.ok(boardEdge > 24 && boardEdge < startingEdge, 'The board should grow while the tray is still sliding away');
  await uiControl(page, { name: 'All puzzles', primary: false });
  assert.equal(await getAttempt(), undefined);
  const completionSetup = ({ size: _size, ...setup }) => setup;
  assert.deepEqual((await getHistory()).map(({ setup }) => setup), [completionSetup(firstSave.setup)]);
  assert.deepEqual((await readSave(page)).rewards.Windmill, ['wood', 'obsidian']);
  await uiControl(page, { name: 'All puzzles', primary: true }, 15_000);
  await page.waitForFunction(() => window.completionWatch.audioFinishedAt);
  const { cues, effects, volumeAtAudioEnd, audioFinishedAt, lastEffectEndedAt } = await page.evaluate(() => {
    const { objects, ...watch } = window.completionWatch;
    return watch;
  });
  const duckedVolume = savedMusicVolume / 2;
  assert.deepEqual(cues.map(({ alpha }) => alpha), [1], 'The cue plays once, after the reveal');
  assert.ok(Math.abs(cues[0].volume - duckedVolume) < 1e-6, 'The cue starts after the music fade');
  assert.ok(Math.abs(volumeAtAudioEnd - duckedVolume) < 1e-6, 'Music stays ducked until the sound ends');
  assert.ok(audioFinishedAt - lastEffectEndedAt > 500, 'The ripple and border finish well before the longer cue ends');
  await waitForMusicVolume(page, savedMusicVolume);
  assert.equal((await readSave(page)).settings.music.volume, savedMusicVolume, 'The fade does not change the saved mix');
  assert.equal(effects.length, pieceCount + 1);
  const [ripple, outer] = [effects.slice(0, -1), effects.at(-1)];
  assert.deepEqual(ripple.map(({ x, y }) => [x, y]).sort(), [64, 192, 320, 448].flatMap((x) => [[x, 72], [x, 216]]).sort());
  assert.deepEqual(outer, { x: 256, y: 144, width: 520, height: 296, active: 0 },
    'The artwork border settles only after all piece effects finish');
  const finished = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, finished, 75, 136), [32, 46, 42, 255], 'The board should reclaim the empty tray');
  assert.deepEqual(await pixelAt(page, finished, 470, 305), [192, 221, 219, 255], 'The finished artwork should be centered in the reclaimed space');
  const windmill = () => page.screenshot({ clip: { x: 597, y: 364, width: 126, height: 126 } });
  const sails = await windmill();
  await page.waitForTimeout(150);
  assert.ok(!sails.equals(await windmill()), 'The finished puzzle should continue animating');

  await backToPicker();
  assert.ok(await assertCelebrationReleased(), 'Leaving the completed board stops the cue and releases effect textures');
  await waitForText('Completed');
  await pickWindmill();
  await playSelection();
  await waitForText('0 of 8 placed');
  await widenTray();
  await placeNextPiece();
  await backToPicker();
  await waitForText('1 of 8 placed');
  assert.equal(await page.evaluate(() => window.paintedText.includes('Completed')), false,
    'A saved attempt should take priority over completion history');
  await pickWindmill();
  await waitForText('Resume');
  await clickDialog(-6, resumeActionY);
  await playSelection();
  await waitForText('0 of 8 placed');
  assert.equal(await getAttempt(), undefined);
  assert.equal((await getHistory()).length, 1);
  await widenTray();
  await placeNextPiece();
  const freshSetup = (await getAttempt()).setup;
  await openGameSettings(page);
  await pressSetting(page, 'Neon Ripple');
  await pressSetting(page, 'Done');
  await waitForDialogClosed(page, 'Settings');
  await watchCelebration('Placement neon ripple');
  for (let count = 1; count < pieceCount; count += 1) await placeNextPiece();
  await waitForText('8 of 8 placed');
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.waitForFunction(() => window.completionWatch.effects.length > 0);
  await backToPicker();
  assert.ok(await assertCelebrationReleased(), 'Leaving mid-celebration releases active effects and stops the cue');
  await waitForMusicVolume(page, savedMusicVolume);
  await page.setViewportSize({ width: 1320, height: 780 });
  await page.reload();
  await waitForText('Completed');
  assert.deepEqual((await readSave(page)).rewards.Windmill, ['wood', 'obsidian']);
  assert.deepEqual((await getHistory()).map(({ setup }) => setup), [completionSetup(firstSave.setup), completionSetup(freshSetup)]);
  assert.ok((await getHistory()).every(({ completedAt }) => Number.isFinite(Date.parse(completedAt))));

  await page.evaluate((attempt) => {
    const key = 'live-jigsaw.save';
    const save = JSON.parse(localStorage.getItem(key));
    save.progress.Windmill = { ...attempt, placedPieceIds: ['unknown-piece'] };
    save.history.Windmill.push({ setup: null });
    localStorage.setItem(key, JSON.stringify(save));
  }, firstSave);
  await page.reload();
  await waitForText('Completed');
  await pickWindmill();
  await waitForText('Piece count');
  assert.equal(await page.evaluate(() => window.paintedText.includes('Resume')), false);
  assert.deepEqual(errors, []);
}, 40_000);

scenario('picker tag and completion filters combine and refresh after play', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog } = await openCompactPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  });
  const setup = {
    size: { width: 512, height: 288, columns: 4, rows: 2, snapTolerance: 28 },
    targetTier: null, seed: 42, connectorStyle: 'none', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false,
  };
  const { size: _size, ...completionSetup } = setup;
  const original = {
    version: saveVersion,
    settings: { trayFractions: { vertical: 0, horizontal: 0 }, allowLoosePiecesOnBoard: false },
    progress: {
      Lighthouse: { setup, placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [] },
      Windmill: {
        setup,
        placedPieceIds: ['piece-0-1', 'piece-0-2', 'piece-0-3', 'piece-1-0', 'piece-1-1', 'piece-1-2', 'piece-1-3'],
        trayOrientations: {},
        parkedGroups: [],
      },
    },
    history: { Lighthouse: [{ setup: completionSetup, completedAt: '2025-01-01T12:00:00.000Z' }] },
    rewards: { Lighthouse: ['wood'] },
  };
  await page.evaluate((save) => localStorage.setItem('live-jigsaw.save', JSON.stringify(save)), original);
  await page.reload();
  await waitForPicker(page);

  const clickFilters = paceRepeatClicks(() => pressHeader(page, 'Filters'));
  const openFilters = async () => {
    await clickFilters();
    await waitForText('Completion');
  };
  const pickFirst = async (x = 340) => {
    await page.evaluate(() => { window.paintedText = []; });
    await clickDialog(x - 660, -210);
  };
  const drag = async (fromX, fromY, toX, toY) => {
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move(toX, toY, { steps: 8 });
    await page.mouse.up();
  };

  await openFilters();
  await clickControl(page, { text: 'Coast' });
  await clickControl(page, { text: 'Countryside' });
  const selectedTiles = await canvas.screenshot();
  const selectedFill = [75, 108, 94, 255];
  for (const text of ['Coast', 'Countryside']) {
    const { x, y, height } = await uiControl(page, { text });
    assert.deepEqual(await pixelAt(page, selectedTiles, x, y - height / 4), selectedFill, `${text} should use the selected tile fill`);
  }
  await clickControl(page, { text: 'Flat Illustration' });
  await clickControl(page, { text: 'Completed' });
  await pressAction(page, 'Apply');
  await waitForFilterCount(page, 4);
  assert.deepEqual(await readSave(page), original);
  await pickFirst(660);
  await waitForText('Lighthouse');
  await waitForText('Resume');
  await page.keyboard.press('Escape');

  await openFilters();
  await pressAction(page, 'Clear'); // Clear the draft
  await pressAction(page, 'Cancel');
  await pickFirst(660);
  await waitForText('Lighthouse');
  await page.keyboard.press('Escape');

  await openFilters();
  await pressAction(page, 'Clear');
  await clickControl(page, { text: 'Coast' });
  await clickControl(page, { text: 'Parallax' });
  await clickControl(page, { text: 'Completed' }); // Only Lighthouse has been completed, and it isn't Parallax.
  await pressAction(page, 'Apply');
  await waitForText('No puzzles match your filters');
  const emptyImage = PNG.sync.read(await canvas.screenshot());
  const centerOfVisibleContent = (startY, endY) => {
    let left = emptyImage.width;
    let right = -1;
    let top = emptyImage.height;
    let bottom = -1;
    for (let y = startY; y < endY; y += 1) {
      const background = emptyImage.data.subarray(y * emptyImage.width * 4, y * emptyImage.width * 4 + 4);
      for (let x = 400; x < 920; x += 1) {
        const pixel = (y * emptyImage.width + x) * 4;
        if (emptyImage.data.subarray(pixel, pixel + 4).equals(background)) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    assert.ok(left < right && top < bottom, 'The empty state element should be visible');
    return { x: (left + right) / 2, y: (top + bottom) / 2 };
  };
  const message = centerOfVisibleContent(120, 146);
  const button = centerOfVisibleContent(150, 208);
  assert.ok(Math.abs(message.x - button.x) < 2 && Math.abs(button.x - emptyImage.width / 2) < 2,
    'The stacked message and Clear filters button should share the center line of the picker');
  await page.mouse.click(button.x, button.y);

  await openFilters();
  await clickControl(page, { text: 'Coast' });
  await clickControl(page, { text: 'Countryside' });
  await clickControl(page, { text: 'Flat Illustration' });
  await clickControl(page, { text: 'Procedural' });
  await clickControl(page, { text: 'Never completed' });
  await pressAction(page, 'Apply');
  await waitForFilterCount(page, 5);
  const topOfResults = await canvas.screenshot();
  await scrollPickerTo(page, 200);
  assert.ok(!topOfResults.equals(await canvas.screenshot()), 'Three results should scroll across two rows');
  await pickFirst();
  await waitForText('Resume');
  await page.evaluate(() => { window.paintedText = []; });
  await clickDialog(100, resumeActionY); // Resume the unfinished first attempt.
  await waitForText('7 of 8 placed');
  const layout = await playLayout(page);
  const piece = layout.tray[0];
  const target = cellCenter(layout, 0, 0);
  await drag(piece.x, piece.y, target.x, target.y);
  await waitForText('8 of 8 placed');
  assert.equal((await readSave(page)).history.Windmill.length, 1);
  await uiControl(page, { name: 'All puzzles', primary: true }, 15_000);
  await page.evaluate(() => { window.paintedText = []; });
  await pressHeader(page, 'All puzzles');
  await waitForFilterCount(page, 5);
  const shortenedResults = await canvas.screenshot();
  assert.notDeepEqual(await pixelAt(page, shortenedResults, 120, 405),
    await pixelAt(page, shortenedResults, 20, 405), 'The shorter result list should clamp back to the top');
  await pickFirst();
  await waitForText('Meadow');
  await waitForText('Piece count');
  await page.keyboard.press('Escape');

  await openFilters();
  await pressAction(page, 'Clear');
  await clickControl(page, { text: 'In progress' });
  await pressAction(page, 'Apply');
  await waitForFilterCount(page, 1);
  assert.deepEqual(await pickerResultTitles(page), ['Lighthouse']);
  assert.deepEqual(errors, []);
}, 35_000);

scenario('returning from play keeps the filters applied after entering the picker from Landing', async (t) => {
  await buildCompactFixture();
  const { page, waitForText, errors, origin } = await openGamePage(t, { viewport: { width: 1320, height: 780 } });
  await page.goto(`${origin}${currentSizesPuzzlePath}&landing`);
  await clickControl(page, { sceneKey: 'Landing', name: 'browse-All' });
  await uiControl(page, { sceneKey: 'SelectPuzzle', name: 'Filters', filterCount: 0 });

  await pressHeader(page, 'Filters');
  await clickControl(page, { text: 'Parallax' });
  await pressAction(page, 'Apply');
  await waitForFilterCount(page, 1);
  const filteredTitles = await pickerResultTitles(page);

  await page.mouse.click(340, 180);
  await pressAction(page, 'Play');
  await waitForText('0 of 40 placed');
  await pressHeader(page, 'All puzzles');
  await waitForFilterCount(page, 1);
  assert.deepEqual(await pickerResultTitles(page), filteredTitles);
  assert.deepEqual(errors, []);
});

scenario('the picker preserves an active filter and its scroll offset until reload', async (t) => {
  const { page, canvas, waitForText, errors, playSelection } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 },
  });
  await pressHeader(page, 'Filters');
  await clickControl(page, { text: 'Parallax' });
  await pressAction(page, 'Apply');
  await waitForFilterCount(page, 1);
  await scrollPickerTo(page, 1000);
  const scrolled = await canvas.screenshot();
  await page.mouse.click(340, 340);
  await playSelection();
  await waitForText('0 of 40 placed');
  await page.evaluate(() => { window.paintedText = []; });
  await pressHeader(page, 'All puzzles');
  await waitForFilterCount(page, 1);
  let restored;
  for (const deadline = Date.now() + 4000; Date.now() < deadline;) {
    restored = await canvas.screenshot();
    if (scrolled.equals(restored)) break;
  }
  assert.ok(scrolled.equals(restored), 'The filtered list should return at the same offset');
  await page.reload();
  await waitForText('Windmill');
  await page.mouse.click(340, 180);
  await waitForText('Piece count');
  await waitForText('Windmill');
  assert.deepEqual(errors, []);
});

scenario('dialog subheadings match Graphics settings in the active theme', async (t) => {
  const { page, clickDialog, errors } = await openCompactPuzzle(t, { viewport: { width: 1320, height: 780 } });
  const headingStyle = (sceneKey, heading) => page.waitForFunction(({ sceneKey, heading }) => {
    const scene = window.puzzlePickerScene.sys.game.scene.getScene(sceneKey);
    const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
    const label = dialog?.getAllChildren().find(({ type, text, name }) =>
      type === 'Text' && (text === heading || name === heading));
    if (!label) return;
    const { color, fontSize, fontStyle } = label.style;
    return { color, fontSize, fontStyle };
  }, { sceneKey, heading }, { timeout: 4000 }).then((handle) => handle.jsonValue());

  await openGraphicsSettings(page);
  await pressSetting(page, 'Light');
  const settingsStyle = await headingStyle('Settings', 'Color theme');
  assert.deepEqual(settingsStyle, { color: '#505c6b', fontSize: '17px', fontStyle: 'bold' });
  await pressSetting(page, 'Done');
  await waitForDialogClosed(page, 'Settings');

  await pressHeader(page, 'Filters');
  assert.deepEqual(await headingStyle('SelectPuzzle', 'Theme'), settingsStyle, 'Filters');
  await pressAction(page, 'Cancel');
  await waitForDialogClosed(page, 'SelectPuzzle');

  await clickDialog(0, 0);
  assert.deepEqual(await headingStyle('SelectPuzzle', 'Piece shape'), settingsStyle, 'Puzzle setup');
  await pressAction(page, 'Cancel');
  await waitForDialogClosed(page, 'SelectPuzzle');

  await openMusicPanel(page, 'SelectPuzzle');
  assert.deepEqual(await headingStyle('MusicPlayer', 'Autoplay'), settingsStyle, 'Autoplay');
  assert.deepEqual(await headingStyle('MusicPlayer', 'Track credits'), settingsStyle, 'Track title');
  assert.deepEqual(errors, []);
});

scenario('the filter dialog shows the full outline of an edge option', async (t) => {
  const { page, canvas } = await openPuzzle(t, { viewport: { width: 1320, height: 780 } });
  const choice = { text: 'Alien Worlds' };
  await pressHeader(page, 'Filters');
  await clickControl(page, choice);
  const { x, y, width } = await uiControl(page, choice);
  const left = Math.floor(x - width / 2);
  const image = await canvas.screenshot();
  const stroke = await pixelAt(page, image, left, Math.floor(y + 14));
  assert.deepEqual(stroke, [199, 225, 209, 255], 'The selected option should have an outline');
  assert.deepEqual(await pixelAt(page, image, left - 1, Math.floor(y + 14)), stroke,
    'The outer half of the outline should be visible');
});

scenario('touch can scroll the filter dialog and apply choices on a short screen', async (t) => {
  const { page, canvas, errors } = await openPuzzle(t, {
    viewport: { width: 640, height: 375 }, hasTouch: true, isMobile: true,
  });
  const { moveFinger } = await touchController(page);
  const firstPreview = await pixelAt(page, await canvas.screenshot(), 120, 165);
  await pressHeader(page, 'Filters', true);
  await clickControl(page, { text: 'Coast' }, true);
  await page.setViewportSize({ width: 320, height: 375 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 320);
  const [firstArtist, secondArtist] = await Promise.all(['Me', 'Craftpix'].map((text) => uiControl(page, { text })));
  assert.ok(firstArtist.y !== secondArtist.y, 'Artist tiles should wrap without shrinking');
  assert.equal((await uiControl(page, { text: 'Apply', action: true })).height, 52);
  await swipeToOption(page, moveFinger, { text: 'Craftpix' }, { text: 'Apply', action: true });
  await pressAction(page, 'Apply', true);
  await waitForFilterCount(page, 2);
  assert.deepEqual(await page.evaluate(() => window.puzzlePickerScene.filters.artists), ['Craftpix']);
  assert.notDeepEqual(await pixelAt(page, await canvas.screenshot(), 120, 165), firstPreview);
  assert.deepEqual(errors, []);
});

async function swipeToOption(page, moveFinger, selector, footer) {
  let option = await uiControl(page, selector);
  assert.ok(option.y > option.clip.bottom, 'The lower option should start outside the scrollable body');
  const action = await uiControl(page, footer);
  const { x, top, bottom } = option.clip;
  const center = (top + bottom) / 2;
  for (let swipe = 0; swipe < 16 && (option.y < top || option.y > bottom); swipe += 1) {
    const distance = Math.min(Math.abs(option.y - center), bottom - top - 20);
    const halfSwipe = Math.sign(option.y - center) * distance / 2;
    await moveFinger(x, center + halfSwipe, x, center - halfSwipe, 'touchEnd', 120);
    await page.waitForFunction((sceneKey) => {
      const game = window.puzzlePickerScene.sys.game;
      const scene = game.scene.getScene(sceneKey);
      const body = scene.children.list.find(({ type }) => type === 'rexDialog').getElement('content');
      return body.getElement('scroller').state === 'IDLE';
    }, selector.sceneKey ?? 'SelectPuzzle', { timeout: 4000 });
    option = await uiControl(page, selector);
  }
  assert.ok(option.y >= option.clip.top && option.y <= option.clip.bottom, 'Swiping should bring the option into view');
  assert.equal((await uiControl(page, footer)).y, action.y, 'The footer should stay in place while the body scrolls');
  await page.touchscreen.tap(option.x, option.y);
}

scenario('touch can reach lower Settings and setup options on a short screen', async (t) => {
  const { page, waitForText, errors } = await openCompactPuzzle(t, {
    viewport: { width: 640, height: 375 }, hasTouch: true, isMobile: true,
  });
  const { moveFinger } = await touchController(page);

  await openGameSettings(page, true);
  await page.setViewportSize({ width: 320, height: 375 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 320);
  const [yes, no] = await Promise.all(['Yes', 'No'].map((text) => uiControl(page, { sceneKey: 'Settings', text })));
  assert.ok(no.y > yes.y, 'Loose-piece choices should wrap on a narrow screen');
  assert.equal((await uiControl(page, { sceneKey: 'Settings', text: 'Done', action: true })).height, 54);
  await swipeToOption(page, moveFinger, { sceneKey: 'Settings', text: 'Yes' }, { sceneKey: 'Settings', text: 'Done', action: true });
  assert.equal((await readSave(page)).settings.allowLoosePiecesOnBoard, true);
  await swipeToOption(page, moveFinger, { sceneKey: 'Settings', text: 'Neon Ripple' },
    { sceneKey: 'Settings', text: 'Done', action: true });
  assert.equal((await readSave(page)).settings.piecePlacementEffect, 'Neon Ripple');
  await pressSetting(page, 'Done', true);
  await waitForDialogClosed(page, 'Settings');
  await openSoundSettings(page, true);
  await clickControl(page, { sceneKey: 'Settings', name: 'Game sounds volume' }, true);
  assert.deepEqual((await readSave(page)).settings.gameSounds, { enabled: true, volume: 0.5 });
  await pressSetting(page, 'Done', true);
  await waitForDialogClosed(page, 'Settings');

  await page.setViewportSize({ width: 640, height: 375 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 640);
  await page.touchscreen.tap(320, 180);
  await swipeToOption(page, moveFinger, { name: 'no-guide' }, { text: 'Play', action: true });
  await pressAction(page, 'Play', true);
  await waitForText('0 of 8 placed');
  assert.equal((await readSave(page)).recentOptions.challengeMode, 'no-guide');
  assert.deepEqual(errors, []);
});

scenario('touch artist name taps open credits but swipes and cancellation do not', async (t) => {
  const { page, canvas, waitForText, errors } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const { dispatch, moveFinger } = await touchController(page);
  const credits = await page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [card] = panel.getElement('panel.cards').getChildren();
    const button = card.getChildren().find(({ name }) => name === 'picker-credits');
    return { text: button.text, point: [button.x - button.width / 2, button.y] };
  });
  assert.equal(credits.text, 'Me');
  await page.touchscreen.tap(...credits.point);
  await waitForText('Artwork credits');
  await waitForText('Me');
  const paintedCredits = await page.evaluate(() => window.paintedText.join(' '));
  assert.ok(paintedCredits.includes('Place holder art from the prototype. Left it in for fun.'));
  assert.ok(!paintedCredits.includes('License'), 'Artwork with no recorded license should keep its existing credit');
  assert.ok(!paintedCredits.includes('https://example.com'));
  await pressAction(page, 'Close', true);
  await waitForDialogClosed(page, 'SelectPuzzle');
  await page.evaluate(() => { window.paintedText = []; });

  const initial = await canvas.screenshot();
  await dispatch('touchStart', credits.point);
  await dispatch('touchCancel');
  await moveFinger(...credits.point, credits.point[0], 310);
  assert.ok(!initial.equals(await canvas.screenshot()), 'A swipe starting on Credits should scroll');
  const paintedText = await page.evaluate(() => window.paintedText);
  assert.ok(!paintedText.includes('Artwork credits'));
  assert.ok(!paintedText.includes('Piece count'));
  assert.deepEqual(errors, []);
});

scenario('compact picker ellipsis opens details with the preview and inline credits', async (t) => {
  const { page, canvas, waitForText, errors } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  });
  const firstCard = () => page.evaluate(() => {
    const scene = window.puzzlePickerScene;
    const panel = scene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [card] = panel.getElement('panel.cards').getChildren();
    const children = card.getChildren();
    const more = children.find(({ name }) => name === 'picker-more');
    return {
      title: children.find(({ type, visible }) => type === 'Text' && visible)?.text,
      text: children.filter(({ type, visible }) => visible && (type === 'Text' || type === 'rexLabel'))
        .map((child) => child.text),
      sameRow: more.y === children.find(({ type }) => type === 'Text').y,
      rightInset: card.x + card.width - more.x,
      more: [more.x - more.width / 2, more.y],
    };
  });
  const compact = await page.evaluate(() => {
    const { x, y } = window.puzzlePickerScene.children.getByName('preview-size-Compact');
    return [x, y];
  });
  await page.mouse.click(...compact);
  const card = await firstCard();
  assert.equal(card.title, 'Windmill');
  assert.deepEqual(card.text, ['Windmill', '...']);
  assert.equal(card.sameRow, true);
  assert.equal(card.rightInset, 12);

  await page.mouse.click(...card.more);
  await waitForText('Artwork credits');
  await waitForText('Me');
  await waitForText('Close');
  const details = await page.evaluate(() => {
    const scene = window.puzzlePickerScene;
    const dialog = scene.children.list.find(({ type }) => type === 'rexDialog');
    const [panel] = scene.children.list.filter(({ type }) => type === 'rexScrollablePanel');
    const [card] = panel.getElement('panel.cards').getChildren();
    const preview = card.getChildren().find(({ type }) => type === 'RenderTexture');
    const body = dialog.getElement('content.panel');
    const header = dialog.getElement('title');
    const image = header?.getElement('artwork');
    const [title, metadata, ...credits] = body.getAllChildren().filter(({ type }) => type === 'Text');
    const artworkBounds = image?.getBounds();
    const dialogBounds = dialog.getBounds();
    return {
      sameArtwork: image?.texture === preview.texture,
      artworkAboveTitle: artworkBounds?.bottom <= title.getBounds().top,
      aspectRatio: artworkBounds && artworkBounds.width / artworkBounds.height,
      fullBleed: artworkBounds?.x === dialogBounds.x && artworkBounds?.y === dialogBounds.y
        && artworkBounds?.width === dialogBounds.width,
      artworkInBody: body.getAllChildren().some(({ type }) => type === 'Image'),
      metadata: metadata.text,
      credits: credits.map(({ text }) => text),
      creditHeadingStyle: [credits[0].style.fontFamily, credits[0].style.fontSize, credits[0].style.fontStyle],
      actions: dialog.getElement('actions').map(({ text }) => text),
    };
  });
  assert.equal(details.sameArtwork, true);
  assert.equal(details.artworkAboveTitle, true);
  assert.ok(Math.abs(details.aspectRatio - 16 / 9) < 0.01);
  assert.equal(details.fullBleed, true);
  assert.equal(details.artworkInBody, false);
  assert.match(details.metadata, / · Animated$/);
  assert.deepEqual(details.credits, ['Artwork credits', 'Me', 'Place holder art from the prototype. Left it in for fun.']);
  assert.deepEqual(details.creditHeadingStyle, ['system-ui', '17px', 'bold']);
  assert.deepEqual(details.actions, ['Close']);
  const waitForDetails = (open) => page.waitForFunction((open) => {
    const dialog = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexDialog');
    return open ? Boolean(dialog?.getElement('title')?.getElement('artwork')) : !dialog;
  }, open, { timeout: 4000 });
  await page.setViewportSize({ width: 640, height: 240 });
  await page.waitForFunction(() => document.querySelector('canvas').height === 240);
  const close = await uiControl(page, { text: 'Close', action: true });
  assert.equal(close.height, 52);
  const getLayout = () => page.evaluate(() => {
    const dialog = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexDialog');
    const header = dialog.getElement('title');
    const artwork = header.getElement('artwork');
    const body = dialog.getElement('content');
    return {
      dialog: dialog.getBounds(), banner: header.getBounds(), artwork: artwork.getBounds(), body: body.getBounds(),
      cropped: artwork.isCropped, uniformScale: artwork.scaleX === artwork.scaleY,
    };
  });
  const layout = await getLayout();
  assert.ok(layout.dialog.height <= 216 && layout.body.height >= 72);
  assert.ok(layout.cropped && layout.uniformScale);
  assert.equal(layout.banner.x, layout.dialog.x);
  assert.equal(layout.banner.y, layout.dialog.y);
  assert.equal(layout.banner.width, layout.dialog.width);
  assert.equal(layout.artwork.x, layout.banner.x);
  assert.equal(layout.artwork.y, layout.banner.y);
  assert.equal(layout.artwork.width, layout.banner.width);
  const { moveFinger, dispatch } = await touchController(page);
  const bodyCenter = layout.body.x + layout.body.width / 2;
  await moveFinger(bodyCenter, layout.body.y + layout.body.height - 6, bodyCenter, layout.body.y + 6);
  await page.waitForFunction(() => {
    const dialog = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexDialog');
    const body = dialog.getElement('content');
    return body.childOY < 0;
  });
  assert.deepEqual((await getLayout()).banner, layout.banner);
  assert.equal((await uiControl(page, { text: 'Close', action: true })).y, close.y);
  await page.keyboard.press('Escape');
  await waitForDetails(false);
  await page.setViewportSize({ width: 1320, height: 780 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 1320);

  await page.touchscreen.tap(...card.more);
  await waitForDetails(true);
  await pressAction(page, 'Close', true);
  await waitForDetails(false);

  await page.touchscreen.tap(card.more[0], card.more[1] - 65);
  await waitForText('Piece count');
  await page.keyboard.press('Escape');
  await waitForDetails(false);

  const initial = await canvas.screenshot();
  await dispatch('touchStart', card.more);
  await dispatch('touchCancel');
  await moveFinger(...card.more, card.more[0], card.more[1] - 80);
  assert.ok(!initial.equals(await canvas.screenshot()), 'A swipe starting on More should scroll');
  assert.equal(await page.evaluate(() => window.puzzlePickerScene.children.list.some(({ type }) => type === 'rexDialog')), false);
  assert.deepEqual(errors, []);
});

scenario('mixed picker rows align artwork and title tops in Full and Compact', async (t) => {
  const { page, errors } = await openPuzzle(t, { viewport: { width: 1320, height: 780 } },
    '/tests/fixtures/compact-puzzle.html', async (page) => {
      await page.addInitScript((version) => localStorage.setItem('live-jigsaw.save', JSON.stringify({
        version, settings: { pickerPreviewSize: 'Full' }, rewards: { Windmill: ['wood'] },
      })), saveVersion);
    }, true);

  const measure = async (compact) => {
    const cards = await page.waitForFunction((compact) => {
      const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
      const neighbours = panel.getElement('panel.cards').getChildren().slice(0, 2);
      const bounds = [];
      for (const card of neighbours) {
        const objects = card.getChildren();
        const artwork = objects.find(({ type }) => type === 'RenderTexture');
        const title = objects.find(({ type, style }) => type === 'Text' && style.fontStyle === 'bold');
        if (!artwork || !title || objects.some(({ name, visible }) => name === 'picker-more' && visible) !== compact) return;
        bounds.push({ left: artwork.getBounds().left, artworkTop: artwork.getBounds().top,
          titleTop: title.getBounds().top, hasRewards: objects.some(({ name }) => name === 'picker-rewards') });
      }
      if (bounds.length === 2) return bounds;
    }, compact, { timeout: 4000 });
    const [earned, unearned] = await cards.jsonValue();
    assert.ok(earned.left < unearned.left, 'The cards should be horizontal neighbours');
    assert.deepEqual([earned.hasRewards, unearned.hasRewards], [true, false]);
    return { artwork: unearned.artworkTop - earned.artworkTop, title: unearned.titleTop - earned.titleTop };
  };

  const full = await measure(false);
  await clickControl(page, { name: 'preview-size-Compact' });
  const compact = await measure(true);
  assert.deepEqual({ full, compact }, { full: { artwork: 0, title: 0 }, compact: { artwork: 0, title: 0 } });
  assert.deepEqual(errors, []);
});

scenario('Game settings can hide earned picker badges without removing rewards from Details', async (t) => {
  const rewards = { Windmill: ['wood'] };
  const { page, waitForText, errors } = await openPuzzle(t, { viewport: { width: 1320, height: 780 } },
    '/tests/fixtures/compact-puzzle.html', async (page) => {
      await page.addInitScript(({ version, rewards }) => {
        if (localStorage.getItem('live-jigsaw.save')) return;
        localStorage.setItem('live-jigsaw.save', JSON.stringify({ version, settings: {}, progress: {}, history: {}, rewards }));
      }, { version: 18, rewards });
    }, true);

  const expectBadges = (show) => page.waitForFunction((show) => {
    const panel = window.puzzlePickerScene?.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [first] = panel?.getElement('panel.cards').getChildren() ?? [];
    const children = first?.getChildren();
    if (!children?.some(({ type }) => type === 'RenderTexture')) return;
    return children.some(({ name }) => name === 'picker-rewards') === show
      && children.some(({ texture }) => texture?.key === 'puzzle-reward-pieces') === show;
  }, show);
  const setBadges = async (option) => {
    await openGameSettings(page);
    await waitForText('Show earned badges on puzzle card');
    await clickControl(page, { sceneKey: 'Settings', name: `show-earned-badges-${option}` });
    await pressSetting(page, 'Done');
    await waitForDialogClosed(page, 'Settings');
    assert.equal((await readSave(page)).settings.showEarnedBadgesOnPuzzleCard, option === 'yes');
  };

  await expectBadges(true);
  assert.equal((await readSave(page)).settings.showEarnedBadgesOnPuzzleCard, true);
  await setBadges('no');
  await expectBadges(false);
  await clickControl(page, { name: 'preview-size-Compact' });
  assert.equal((await readSave(page)).settings.pickerPreviewSize, 'Compact');
  await page.reload();
  await waitForPicker(page);
  await expectBadges(false);
  assert.deepEqual((await readSave(page)).rewards, rewards);
  const more = await page.waitForFunction(() => {
    const panel = window.puzzlePickerScene?.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [first] = panel?.getElement('panel.cards').getChildren() ?? [];
    const button = first?.getChildren().find(({ name, visible }) => name === 'picker-more' && visible);
    if (button) return [button.getBounds().centerX, button.getBounds().centerY];
  }, undefined, { timeout: 4000 });
  await page.mouse.click(...await more.jsonValue());
  await waitForText('Earned');
  await waitForText('Wood');
  await pressAction(page, 'Close');
  await waitForDialogClosed(page, 'SelectPuzzle');
  await setBadges('yes');
  await expectBadges(true);
  assert.deepEqual(errors, []);
});

scenario('earned picker badges are visible in both layouts and open scroll-safe details without credits', async (t) => {
  const pieces = ['wood', 'bronze', 'silver', 'gold', 'copper', 'glass', 'jade', 'obsidian', 'titanium', 'amethyst', 'cobalt'];
  const { page, canvas, waitForText, errors } = await openPuzzle(t, {
    viewport: { width: 1320, height: 780 }, hasTouch: true, isMobile: true,
  }, '/tests/fixtures/compact-puzzle.html?uncreditedLighthouse', async (page) => {
    await page.addInitScript(({ version, size, pieces }) => {
      const key = 'live-jigsaw.save';
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, JSON.stringify({ version, settings: { pickerPreviewSize: 'Full' },
        rewards: { Lighthouse: pieces },
        progress: { Lighthouse: {
          setup: { size, targetTier: 40, seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal',
            challengeMode: 'none', pieceRotation: false },
          placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [],
        } },
      }));
    }, { version: saveVersion, size: compactSize, pieces });
  }, true);

  const badgeLayout = async () => {
    const layout = await page.waitForFunction(() => {
      const scene = window.puzzlePickerScene;
      const panel = scene.children.list.find(({ type }) => type === 'rexScrollablePanel');
      const cards = panel.getElement('panel.cards').getChildren();
      const card = cards.find((card) => card.getChildren().some(({ name }) => name === 'picker-rewards'));
      const objects = card?.getChildren();
      const preview = objects?.find(({ type }) => type === 'RenderTexture')?.getBounds();
      if (!preview) return;
      const action = objects.find(({ name }) => name === 'picker-rewards');
      const rewardImages = objects.filter(({ texture }) => texture?.key === 'puzzle-reward-pieces');
      const halos = rewardImages.filter(({ frame }) => frame.name === 'halo');
      const icons = rewardImages.filter(({ frame }) => frame.name !== 'halo');
      const [wood] = icons;
      const atlas = document.createElement('canvas');
      const source = wood.texture.getSourceImage();
      atlas.width = source.width;
      atlas.height = source.height;
      const context = atlas.getContext('2d');
      context.drawImage(source, 0, 0);
      window.pickerBadgeIcons = icons;
      window.pickerBadgeHalos = halos;
      const hit = action.getBounds();
      const badgeBounds = icons.map((piece) => piece.getBounds());
      return {
        frames: icons.map(({ frame }) => frame.name),
        alignedHalos: halos.length === icons.length && halos.every((halo, index) =>
          halo.x === icons[index].x && halo.y === icons[index].y),
        comboColors: icons.slice(-2).map(({ frame }) =>
          [...context.getImageData(frame.cutX + 150, frame.cutY + 145, 1, 1).data]),
        topInset: Math.min(...badgeBounds.map(({ top }) => top)) - preview.top,
        rightInset: preview.right - Math.max(...badgeBounds.map(({ right }) => right)),
        fits: hit.top >= preview.top && hit.right <= preview.right && hit.bottom <= preview.bottom
          && badgeBounds.every(({ left, top, right, bottom }) => hit.contains(left, top) && hit.contains(right, bottom)),
        hasCredits: objects.some(({ name }) => name === 'picker-credits'),
        otherCardHasRewards: cards.some((other) => other !== card
          && other.getChildren().some(({ name }) => name === 'picker-rewards')),
        hitHeight: action.height,
        compact: objects.some(({ name, visible }) => visible && name === 'picker-more'),
        badge: [Math.round(wood.x + wood.displayWidth * 0.15), Math.round(wood.y + wood.displayHeight * 0.07)],
        tabGlow: [Math.round(wood.x + wood.displayWidth * 15 / 104), Math.round(wood.y + wood.displayHeight * 65 / 124)],
        emptyCorner: [Math.round(wood.x - wood.displayWidth * 0.32), Math.round(wood.y - wood.displayHeight * 0.32)],
        artwork: [preview.centerX, preview.bottom - 10],
      };
    }, undefined, { timeout: 4000 });
    return layout.jsonValue();
  };
  const assertVisibleBadges = async () => {
    const layout = await badgeLayout();
    assert.deepEqual(layout.frames, pieces);
    const [[violetRed, violetGreen, violetBlue, violetAlpha], [blueRed, blueGreen, blueBlue, blueAlpha]] = layout.comboColors;
    assert.ok(violetRed > violetGreen && violetBlue > violetRed && violetAlpha === 255, 'Amethyst is solid violet');
    assert.ok(blueBlue > blueGreen && blueGreen > blueRed && blueAlpha === 255, 'Cobalt is solid blue');
    assert.equal(layout.hasCredits, false);
    assert.equal(layout.otherCardHasRewards, false);
    assert.ok(Math.abs(layout.topInset - 4) < 0.01, `Top inset: ${layout.topInset}`);
    assert.ok(Math.abs(layout.rightInset - 4) < 0.01, `Right inset: ${layout.rightInset}`);
    assert.ok(layout.fits && layout.hitHeight >= 44, JSON.stringify(layout));
    assert.ok(layout.alignedHalos, 'Each badge should have its own centered halo');
    const visible = await pixelAt(page, await canvas.screenshot({ scale: 'css' }), ...layout.badge);
    await page.evaluate(() => { window.pickerBadgeIcons[0].setVisible(false); });
    const hidden = await pixelAt(page, await canvas.screenshot({ scale: 'css' }), ...layout.badge);
    await page.evaluate(() => { window.pickerBadgeIcons[0].setVisible(true); });
    assert.notDeepEqual(visible, hidden, 'The earned Wood badge should be painted on the canvas');
    const withHalos = await canvas.screenshot({ scale: 'css' });
    await page.evaluate(() => { window.pickerBadgeHalos.forEach((halo) => halo.setVisible(false)); });
    const withoutHalos = await canvas.screenshot({ scale: 'css' });
    await page.evaluate(() => { window.pickerBadgeHalos.forEach((halo) => halo.setVisible(true)); });
    assert.notDeepEqual(await pixelAt(page, withHalos, ...layout.tabGlow),
      await pixelAt(page, withoutHalos, ...layout.tabGlow), 'The halo should extend just below the connector');
    assert.deepEqual(await pixelAt(page, withHalos, ...layout.emptyCorner),
      await pixelAt(page, withoutHalos, ...layout.emptyCorner), 'The halo should leave artwork outside the silhouette untouched');
    return layout;
  };
  const assertDetails = async (point) => {
    await page.touchscreen.tap(...point);
    await waitForText('Earned');
    const details = await page.evaluate(() => {
      const dialog = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexDialog');
      const objects = dialog.getElement('content.panel').getAllChildren();
      window.detailsBadgeIcons = objects.filter(({ texture }) => texture?.key === 'puzzle-reward-pieces');
      return { labels: objects.flatMap(({ text }) => text ? [text] : []),
        frames: window.detailsBadgeIcons.map(({ frame }) => frame.name) };
    });
    assert.deepEqual(details.frames, pieces);
    assert.ok(details.labels.includes('1 of 8 placed'));
    assert.ok(details.labels.includes('Clear this artwork at the 144 piece target.'));
    assert.ok(details.labels.includes('Titanium'));
    assert.ok(details.labels.some((text) => text.includes('with rotation and either Seed or No Guide in the same run')));
    assert.ok(details.labels.includes('Amethyst'));
    assert.ok(details.labels.includes('Cobalt'));
    assert.ok(details.labels.some((text) => text.includes('with rotation and Sequential in the same run')));
    assert.ok(details.labels.some((text) => text.includes('with rotation and Sequential Window in the same run')));
    assert.ok(!details.labels.includes('Artwork credits'));
    await pressAction(page, 'Close', true);
    await waitForDialogClosed(page, 'SelectPuzzle');
    assert.ok(await page.evaluate(() => window.detailsBadgeIcons.every((icon) => !icon.scene)));
  };

  const full = await assertVisibleBadges();
  assert.equal(full.compact, false);
  await assertDetails(full.badge);
  await clickControl(page, { name: 'preview-size-Compact' }, true);
  await page.setViewportSize({ width: 390, height: 640 });
  await page.waitForFunction(() => window.puzzlePickerScene.scale.width === 390);
  const compact = await assertVisibleBadges();
  assert.equal(compact.compact, true);
  await assertDetails(compact.badge);
  await page.touchscreen.tap(...compact.artwork);
  await waitForText('Resume');
  await page.keyboard.press('Escape');
  await waitForDialogClosed(page, 'SelectPuzzle');

  const clippedBadge = await page.evaluate(([x, y]) => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const clippedY = panel.y - 5;
    panel.setChildOY(clippedY - y, true);
    return [x, clippedY];
  }, compact.badge);
  await page.touchscreen.tap(...clippedBadge);
  assert.equal(await page.evaluate(() => window.puzzlePickerScene.children.list.some(({ type }) => type === 'rexDialog')), false);
  const settleScroll = () => page.evaluate(() => new Promise((resolve) => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    let last = panel.childOY;
    let stableFrames = 0;
    const check = () => {
      if (panel.childOY === last) stableFrames++;
      else stableFrames = 0;
      last = panel.childOY;
      if (stableFrames >= 10) resolve(true);
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }));
  const resetScroll = async () => {
    await settleScroll();
    await page.waitForFunction(() => {
      const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
      if (panel.childOY !== 0) panel.setChildOY(0, true);
      return panel.childOY === 0 && panel.getElement('panel.cards').getChildren().some((card) =>
        card.getChildren().some(({ name }) => name === 'picker-rewards'));
    }, undefined, { timeout: 8000, polling: 'raf' });
  };
  await resetScroll();

  const { dispatch, moveFinger } = await touchController(page);
  await dispatch('touchStart', compact.badge);
  await dispatch('touchCancel');
  await moveFinger(...compact.badge, compact.badge[0], compact.badge[1] - 100);
  await page.waitForFunction(() => window.puzzlePickerScene.children.list
    .find(({ type }) => type === 'rexScrollablePanel').childOY < 0);
  assert.equal(await page.evaluate(() => window.puzzlePickerScene.children.list.some(({ type }) => type === 'rexDialog')), false);
  await settleScroll();
  await page.waitForFunction(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    if (panel.childOY !== panel.bottomChildOY) panel.setChildOY(panel.bottomChildOY, true);
    return panel.childOY === panel.bottomChildOY && window.pickerBadgeIcons.every((icon) => !icon.scene);
  }, undefined, { timeout: 8000, polling: 'raf' });
  await resetScroll();

  for (let visit = 0; visit < 2; visit++) {
    await assertVisibleBadges();
    await clickControl(page, { name: 'Back to browse' }, true);
    await page.waitForFunction(() => window.pickerBadgeIcons.every((icon) => !icon.scene));
    await waitForPicker(page);
  }
  await page.reload();
  await waitForPicker(page);
  assert.equal((await readSave(page)).settings.pickerPreviewSize, 'Compact');
  await assertDetails((await assertVisibleBadges()).badge);
  assert.deepEqual(errors, []);
}, 40_000);

scenario('compact picker details puts saved progress in the scrolling body', async (t) => {
  const { page, errors } = await openPuzzle(t, { viewport: { width: 375, height: 640 }, hasTouch: true },
    currentSizesPuzzlePath, async (page) => {
      await page.addInitScript(({ version, size }) => localStorage.setItem('live-jigsaw.save', JSON.stringify({
        version,
        settings: { pickerPreviewSize: 'Compact' },
        progress: { Windmill: {
          setup: { size, targetTier: null, seed: 42, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false },
          placedPieceIds: ['piece-0-0'], trayOrientations: {}, parkedGroups: [],
        } },
      })), { version: saveVersion, size: compactSize });
    });
  const more = await page.evaluate(() => {
    const panel = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexScrollablePanel');
    const [card] = panel.getElement('panel.cards').getChildren();
    const button = card.getChildren().find(({ name }) => name === 'picker-more');
    return [button.x - button.width / 2, button.y];
  });
  await page.touchscreen.tap(...more);
  await page.waitForFunction(() => window.puzzlePickerScene.children.list.some(({ type }) => type === 'rexDialog'));
  const details = await page.evaluate(() => {
    const dialog = window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexDialog');
    const [close] = dialog.getElement('actions');
    const body = dialog.getElement('content');
    const progress = body.getAllChildren().find(({ text }) => text === '1 of 8 placed');
    return {
      text: progress?.text,
      closeBelowBody: close.getBounds().top > body.getBounds().bottom,
    };
  });
  assert.equal(details.text, '1 of 8 placed');
  assert.equal(details.closeBelowBody, true);
  await pressAction(page, 'Close', true);
  await page.waitForFunction(() => !window.puzzlePickerScene.children.list.some(({ type }) => type === 'rexDialog'));
  assert.deepEqual(errors, []);
});

scenario('the picker scrolls past two cards and clips previews', async (t) => {
  await build({
    base: '/picker-fixture/',
    plugins: [{
      name: 'expose-picker-fixture-scene',
      transform(code, id) {
        if (!id.replaceAll('\\', '/').endsWith('/src/ui/browse/SelectPuzzleScene.ts')) return;
        return `${code}\nconst createPicker = SelectPuzzleScene.prototype.create;\n`
          + `SelectPuzzleScene.prototype.create = function () { createPicker.call(this); window.puzzlePickerScene = this; };`;
      },
    }],
    build: {
      outDir: 'dist/picker-fixture',
      rollupOptions: { input: 'tests/fixtures/puzzle-picker.html' },
    },
  });
  const path = '/picker-fixture/tests/fixtures/puzzle-picker.html';
  const previewColor = [255, 0, 255, 255];
  await t.test('mouse opens partial credits without opening puzzle options', async (t) => {
    const { page, waitForText, errors } = await openPuzzle(t, { viewport: { width: 1320, height: 540 } }, path);
    await page.mouse.click(1166, 412);
    await waitForText('Artwork credits');
    await assertCreditOpensNewTab(page, 'SelectPuzzle', 'https://example.com/lighthouse', { text: 'Source' });
    const paintedText = await page.evaluate(() => window.paintedText);
    assert.ok(!paintedText.includes('Artist credit pending'));
    assert.ok(!paintedText.includes('Placeholder for the artwork credits.'));
    assert.ok(!paintedText.includes('Piece count'));
    await page.keyboard.press('Escape');
    await scrollPickerTo(page, 1000);
    await page.mouse.click(590, 475); // The uncredited card has no separate footer action.
    await waitForText('Piece count');
    assert.deepEqual(errors, []);
  });
  await t.test('mouse wheel scrolls to a selectable third card', async (t) => {
    const { page, canvas, waitForText, errors, playSelection } = await openPuzzle(t, { viewport: { width: 1320, height: 540 } }, path);
    const initial = await canvas.screenshot();
    assert.deepEqual(await pixelAt(page, initial, 120, 175), [192, 221, 219, 255]);
    assert.notDeepEqual(await pixelAt(page, initial, 800, 175), [38, 58, 54, 255], 'The second card should sit beside the first');
    const settings = await uiControl(page, { name: 'Settings' });
    assert.equal(settings.width, settings.height, 'The header control should be square');
    const sampleX = settings.x - settings.width / 3;
    await page.mouse.move(sampleX, settings.y);
    const hoveredButton = await pixelAt(page, await canvas.screenshot(), sampleX, settings.y);
    await page.mouse.down();
    assert.notDeepEqual(await pixelAt(page, await canvas.screenshot(), sampleX, settings.y), hoveredButton, 'A held mouse button should look pressed');
    await page.mouse.move(sampleX, settings.y + settings.height);
    await page.mouse.up();
    await page.mouse.move(sampleX, settings.y);
    assert.deepEqual(await pixelAt(page, await canvas.screenshot(), sampleX, settings.y), hoveredButton, 'Moving off the button should clear the press');
    await page.mouse.move(340, 180);
    await page.mouse.down();
    const previewBeforePress = await pixelAt(page, initial, 86, 116);
    assert.notDeepEqual(await pixelAt(page, await canvas.screenshot(), 86, 116), previewBeforePress, 'The card should respond to a mouse press');
    await page.mouse.move(360, 180);
    assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 86, 116), previewBeforePress, 'Crossing the drag threshold should clear the press');
    await page.mouse.up();
    const assertColumnSpacing = (screenshot) => {
      const { width, data } = PNG.sync.read(screenshot);
      const rowStart = width * 116 * 4;
      const background = data.subarray(rowStart, rowStart + 4);
      const listWidth = width - 24;
      const edges = [];
      let insideCard = false;
      for (let x = 0; x < listWidth; x += 1) {
        const offset = rowStart + x * 4;
        const onCard = !data.subarray(offset, offset + 4).equals(background);
        if (onCard !== insideCard) edges.push(x);
        insideCard = onCard;
      }
      assert.equal(edges.length, 4);
      const [firstLeft, firstRight, secondLeft, secondRight] = edges;
      assert.equal(secondLeft - firstRight, 16, 'The inter-column gap should match the row gap');
      assert.ok(Math.abs(firstLeft - (listWidth - secondRight)) <= 2,
        'Extra space should go to the outside margins');
    };
    assertColumnSpacing(initial);
    await page.setViewportSize({ width: 1470, height: 540 });
    await page.waitForFunction(() => document.querySelector('canvas').width === 1470);
    assertColumnSpacing(await canvas.screenshot());
    await page.setViewportSize({ width: 768, height: 540 });
    await page.waitForFunction(() => document.querySelector('canvas').width === 768);
    const narrow = await canvas.screenshot();
    assert.deepEqual(await pixelAt(page, narrow, 140, 175), [192, 221, 219, 255]);
    assert.deepEqual(await pixelAt(page, narrow, 700, 175), [38, 58, 54, 255], 'The same picker should reflow to one column');
    await page.setViewportSize({ width: 1320, height: 540 });
    await page.waitForFunction(() => document.querySelector('canvas').width === 1320);
    await page.mouse.move(340, 300);
    await page.mouse.wheel(0, 1000);
    const scrolled = await canvas.screenshot();
    assert.deepEqual(await pixelAt(page, scrolled, 120, 175), previewColor);
    for (const [x, y] of [[79, 175], [642, 175], [120, 136], [120, 453], [81, 138]]) {
      assert.notDeepEqual(await pixelAt(page, scrolled, x, y), previewColor, `Artwork should stay inside all four preview edges (${x}, ${y})`);
    }
    for (const x of [81, 638]) {
      assert.deepEqual(await pixelAt(page, scrolled, x, 175), previewColor, 'The preview should fill the card width');
    }
    const { width, data } = PNG.sync.read(scrolled);
    const textBands = [];
    let onText = false;
    for (let y = 450; y < 510; y += 1) {
      const row = y * width * 4;
      const background = data.subarray(row + 360 * 4, row + 361 * 4);
      let hasInk = false;
      for (let x = 96; x < 350 && !hasInk; x += 1) {
        hasInk = !data.subarray(row + x * 4, row + (x + 1) * 4).equals(background);
      }
      if (hasInk !== onText) textBands.push(y);
      onText = hasInk;
    }
    assert.equal(textBands.length, 4, 'The preview title and tags should form two distinct text lines');
    assert.ok(textBands[2] - textBands[1] >= 4, 'The title descenders should clear the tag text');
    await page.mouse.click(340, 175);
    await waitForText('Connector style');
    await waitForText('None'); // The default challenge mode, not a connector caption.
    const paintedText = await page.evaluate(() => window.paintedText);
    assert.ok(paintedText.includes('40'), 'The size tile should show only its piece count');
    assert.ok(!paintedText.includes('Classic · 40'));
    assert.ok(!paintedText.includes('8'), 'The retired size should not be offered');
    for (const label of ['Classic', 'Rounded', 'Angular']) {
      assert.ok(!paintedText.includes(label), `The ${label} connector option should not draw a caption`);
    }
    for (const label of ['Square', 'Vertical Long', 'Horizontal Long', 'Vertical Short', 'Horizontal Short']) {
      assert.ok(!paintedText.includes(label), `The ${label} piece shape should not draw a caption`);
    }
    const tilePixel = (screenshot, tile, dx = 0, dy = 0) => pixelAt(page, screenshot, tile.x + dx, tile.y + dy);
    const selectedFill = [75, 108, 94, 255];
    const iconFill = [101, 135, 122, 255];
    const count = await uiControl(page, { text: '40' });
    const shape = await uiControl(page, { name: 'vertical-short' });
    const topOfSetup = await canvas.screenshot();
    assert.deepEqual(await tilePixel(topOfSetup, count, 0, -16), selectedFill, 'The count tile should have no illustration');
    assert.deepEqual(await tilePixel(topOfSetup, shape), iconFill, 'The first shape illustration should draw above its tile');
    const { x, y, clip } = await uiControl(page, { name: 'classic' });
    await page.mouse.move(x, (clip.top + clip.bottom) / 2);
    await page.mouse.wheel(0, y - clip.top - 65);
    await page.waitForFunction(() => window.puzzlePickerScene.children.list.find(({ type }) => type === 'rexDialog')
      .getElement('content').childOY < 0);
    const classic = await uiControl(page, { name: 'classic' });
    const rounded = await uiControl(page, { name: 'rounded' });
    const connectorless = await uiControl(page, { name: 'none', text: '' });
    const beforeSelection = await canvas.screenshot();
    assert.deepEqual(await tilePixel(beforeSelection, classic, -26, 20), selectedFill);
    assert.deepEqual(await tilePixel(beforeSelection, connectorless, 0, 5), iconFill,
      `The connector illustration should draw above its tile (${JSON.stringify({ classic, connectorless })})`);
    await clickControl(page, { name: 'rounded' });
    const afterSelection = await canvas.screenshot();
    assert.notDeepEqual(await tilePixel(afterSelection, classic, -26, 20), selectedFill);
    assert.deepEqual(await tilePixel(afterSelection, rounded, -26, 20), selectedFill);
    await page.setViewportSize({ width: 375, height: 540 });
    await page.waitForFunction(() => document.querySelector('canvas').width === 375);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const corner = await pixelAt(page, await canvas.screenshot(), 2, 538);
    assert.ok(corner[0] < 38, `The modal backdrop should still reach the corner after resizing: ${corner}`);
    await page.setViewportSize({ width: 1320, height: 540 });
    await page.waitForFunction(() => document.querySelector('canvas').width === 1320);
    await page.mouse.move(340, 175);
    await page.mouse.wheel(0, -1000);
    await pressAction(page, 'Cancel');
    await waitForDialogClosed(page, 'SelectPuzzle');
    assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 120, 175), previewColor, 'Cancel should preserve the picker scroll position');
    await page.mouse.click(340, 175);
    await playSelection();
    await waitForText('0 of 40 placed');
    await page.waitForFunction(() => window.sourceAnimationSpeed === 'Normal');
    await page.evaluate(() => { window.paintedText = []; });
    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
    assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 120, 175), previewColor, 'Returning from play should restore the picker offset');
    await page.mouse.click(340, 175);
    await playSelection({ animationSpeed: 'Slow' });
    await page.waitForFunction(() => window.sourceAnimationSpeed === 'Slow');

    await page.evaluate(() => { window.paintedText = []; });
    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
    await scrollPickerTo(page, 0);
    await page.mouse.click(340, 175);
    await playSelection({ size: 72, connectorStyle: 'None', animationSpeed: 'Fast' });
    await waitForText('0 of 72 placed');
    await page.reload();
    await waitForText('Windmill');
    await page.mouse.click(1003, 175);
    await playSelection();
    await waitForText('0 of 72 placed');
    assert.deepEqual((await readSave(page)).recentOptions, {
      pieceCount: 72, pieceShape: 'vertical-short', connectorStyle: 'none', animationSpeed: 'Fast', challengeMode: 'none', pieceRotation: false,
    });

    await page.evaluate(() => { window.paintedText = []; });
    await pressHeader(page, 'All puzzles');
    await waitForPicker(page);
    await page.mouse.move(340, 300);
    await page.mouse.wheel(0, 1000);
    assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 120, 175), previewColor);
    await page.mouse.click(340, 175);
    await playSelection();
    await waitForText('0 of 72 placed');
    await page.waitForFunction(() => window.sourceAnimationSpeed === 'Fast');
    assert.deepEqual((await readSave(page)).recentOptions, {
      pieceCount: 72, pieceShape: 'vertical-short', connectorStyle: 'none', animationSpeed: 'Fast', challengeMode: 'none', pieceRotation: false,
    });
    assert.deepEqual(errors, []);
  });

  await t.test('touch can swipe from a preview and tap a different puzzle', async (t) => {
    const { page, canvas, waitForText, errors, playSelection } = await openPuzzle(t, {
      viewport: { width: 768, height: 780 },
      hasTouch: true,
      isMobile: true,
    }, path);
    const touch = await page.context().newCDPSession(page);
    const swipeUp = async (x, startY, endY, onMove = async () => {}) => {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: startY }] });
      await onMove(0);
      for (let step = 1; step <= 10; step += 1) {
        const y = startY + (endY - startY) * step / 10;
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
        await onMove(step);
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    const initial = await canvas.screenshot();
    await swipeUp(400, 265, 43, async (step) => {
      if (step === 0) {
        assert.notDeepEqual(await pixelAt(page, await canvas.screenshot(), 108, 160), [192, 221, 219, 255], 'The card should respond to a touch press');
      }
      if (step === 1) {
        assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 108, 160), [192, 221, 219, 255], 'The card should release while the finger is scrolling');
      }
    });
    assert.notDeepEqual(await pixelAt(page, await canvas.screenshot(), 140, 244), await pixelAt(page, initial, 140, 244));
    assert.equal(await page.evaluate(() => window.paintedText.includes('Connector style')), false, 'A swipe should keep the options closed');
    await swipeUp(170, 700, 180);
    assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 140, 410), previewColor, 'A swipe should reveal the third card');
    await page.touchscreen.tap(400, 410);
    await playSelection({ connectorStyle: 'None', animationSpeed: 'Fast' });
    await waitForText('0 of 40 placed');
    await page.waitForFunction(() => window.sourceAnimationSpeed === 'Fast');
    await page.evaluate(() => { window.paintedText = []; });
    await pressHeader(page, 'All puzzles', true);
    await waitForPicker(page);
    assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 140, 410), previewColor,
      'Returning by touch should restore the swiped picker offset');
    assert.deepEqual(errors, []);
  });
});

scenario('tablet touch scrolls, resizes, zooms, cancels, and places pieces', async (t) => {
  const { page, canvas, waitForText, errors, clickDialog, playSelection } = await openCompactPuzzle(t, {
    viewport: { width: 1024, height: 768 },
    hasTouch: true,
    isMobile: true,
  });
  const { dispatch, moveFinger } = await touchController(page);

  await page.touchscreen.tap(522, 180);
  await playSelection();
  await waitForText('0 of 8 placed');
  const startingPiece = await pixelAt(page, await canvas.screenshot(), 85, 140);
  await moveFinger(85, 254, 85, 140);
  assert.notDeepEqual(await pixelAt(page, await canvas.screenshot(), 85, 140), startingPiece, 'A swipe starting on a piece should scroll');
  await moveFinger(85, 140, 85, 254);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), 85, 140), startingPiece);
  await dragDivider(page, moveFinger, { x: 450 });
  const wide = await playLayout(page);
  assert.ok(wide.tray[1].x > wide.tray[0].x && wide.tray[1].y === wide.tray[0].y, 'The touch divider should reflow the tray');

  const panelBackground = [32, 46, 42, 255];
  const { x: sampleX, y: sampleY } = wide.boardPoint(438, -8);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), sampleX, sampleY), panelBackground);
  await dispatch('touchStart', [530, 372]);
  await dispatch('touchStart', [530, 372], [650, 372]);
  await dispatch('touchMove', [500, 372], [680, 372]);
  await dispatch('touchEnd');
  assert.notDeepEqual(await pixelAt(page, await canvas.screenshot(), sampleX, sampleY), panelBackground, 'A pinch should enlarge the board artwork');

  const { x, y } = wide.tray.find(({ id }) => id === 'piece-0-0');
  const target = cellCenter(await playLayout(page), 0, 0);
  await moveFinger(x, y, target.x, target.y, 'touchCancel');
  assert.equal(await page.evaluate(() => window.paintedText.includes('1 of 8 placed')), false, 'A cancelled touch should not place a piece');
  const sky = [192, 221, 219, 255];
  await dispatch('touchStart', [x, y]);
  await dispatch('touchMove', [x - 30, y]);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), x, y), sky,
    'A leftward move should leave the piece in the tray');
  await dispatch('touchEnd');
  await dispatch('touchStart', [x, y]);
  await dispatch('touchMove', [x, y + 12]);
  await dispatch('touchMove', [x + 14, y + 35]);
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), x + 60, y + 32), sky,
    'A rightward drag near 70° should lift the piece after a small vertical start');
  await dispatch('touchMove', [target.x, target.y]);
  await dispatch('touchEnd');
  await waitForText('1 of 8 placed');
  assert.deepEqual(await pixelAt(page, await canvas.screenshot(), target.x, target.y), sky, 'A touch drop should snap at the zoomed target');
  await moveFinger(700, 500, 850, 500);
  const panned = await canvas.screenshot();
  assert.deepEqual(await pixelAt(page, panned, target.x, target.y), panelBackground, 'One finger should pan the zoomed board');
  assert.deepEqual(await pixelAt(page, panned, target.x + 150, target.y), sky, 'Placed pieces should follow the pan');
  const fit = (await playLayout(page)).fitButton;
  await page.touchscreen.tap(fit.x + fit.width - 4, fit.y + fit.height / 2);
  const fitted = await canvas.screenshot();
  const fittedTarget = cellCenter(wide, 0, 0);
  assert.deepEqual(await pixelAt(page, fitted, fittedTarget.x, fittedTarget.y), sky, 'A tap near the edge of Fit board should recenter the placed piece');
  assert.deepEqual(await pixelAt(page, fitted, sampleX, sampleY), panelBackground, 'Fit board should restore the full artwork after a pinch');

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.waitForFunction(() => document.querySelector('canvas').height === 1024);
  await page.evaluate(() => { window.paintedText = []; });
  await pressHeader(page, 'All puzzles', true);
  await waitForPicker(page);
  await page.touchscreen.tap(395, 180);
  await waitForText('Resume');
  await page.evaluate(() => { window.paintedText = []; });
  await clickDialog(100, resumeActionY);
  await waitForText('1 of 8 placed');
  await page.evaluate(() => { window.paintedText = []; });
  await pressHeader(page, 'All puzzles', true);
  await waitForPicker(page);
  await page.touchscreen.tap(395, 180);
  await waitForText('Resume');
  await clickDialog(-6, resumeActionY);
  await playSelection({ size: 128, connectorStyle: 'Rounded' });
  await waitForText('0 of 128 placed');
  const thumbnail = (await playLayout(page)).tray[0];
  const tray128 = await canvas.screenshot();
  assert.notDeepEqual(await pixelAt(page, tray128, thumbnail.x, thumbnail.y), [52, 66, 62, 255], 'The smallest pieces should render in the bottom tray');
  assert.deepEqual(errors, []);
});

scenario('tray settings move the live tray and rotate touch gestures with it', async (t) => {
  const portrait = { width: 640, height: 860 };
  const landscape = { width: 1024, height: 768 };
  const { page, canvas, waitForText, errors, clickDialog, clickSetting, playSelection } = await openCompactPuzzle(t, {
    viewport: portrait, hasTouch: true, isMobile: true,
  });
  const { dispatch, moveFinger } = await touchController(page);
  const trayColor = [52, 66, 62, 255];
  const boardColor = [32, 46, 42, 255];
  const selectedColor = [75, 108, 94, 255];
  const layout = {
    Left: { scroll: [0, -100], lift: [85, 0] },
    Right: { scroll: [0, -100], lift: [-85, 0] },
    Bottom: { scroll: [-46, 0], lift: [0, -90] },
    Top: { scroll: [-46, 0], lift: [0, 95] },
  };
  const sample = async (...point) => pixelAt(page, await canvas.screenshot(), ...point);
  const assertSide = async (side) => {
    const { width, height } = page.viewportSize();
    const { board, tray } = await playLayout(page);
    const top = side === 'Top' ? tray[0].y : board.y + 4;
    const points = {
      Left: [[1, top], [width - 2, top]],
      Right: [[width - 2, top], [1, top]],
      Bottom: [[1, height - 2], [1, top]],
      Top: [[1, top], [1, height - 2]],
    };
    const [trayPoint, boardPoint] = points[side];
    const frame = await canvas.screenshot();
    assert.deepEqual(await pixelAt(page, frame, ...trayPoint), trayColor, `Expected tray on the ${side}`);
    assert.deepEqual(await pixelAt(page, frame, ...boardPoint), boardColor, `Expected board opposite the ${side} tray`);
  };
  const tapSettings = paceRepeatClicks(() => openGameSettings(page, true));
  const openTraySettings = async () => {
    await page.evaluate(() => { window.paintedText = []; });
    await tapSettings();
    await waitForText('Puzzle tray');
  };
  const closeSettings = () => clickSetting('Done');
  const selectSide = async (side) => {
    await openTraySettings();
    await clickSetting(side);
    assert.equal((await readSave(page)).settings.trayPosition, side);
    await closeSettings();
  };
  const resize = async (viewport) => {
    await page.setViewportSize(viewport);
    await page.waitForFunction(({ width, height }) => {
      const canvas = document.querySelector('canvas');
      return canvas.width === width && canvas.height === height;
    }, viewport);
  };

  await page.touchscreen.tap(350, 180);
  await playSelection({ connectorStyle: 'None' });
  await waitForText('0 of 8 placed');
  await assertSide('Bottom');
  await openTraySettings();
  const settingFill = async (text) => {
    const { x, y, width, height } = await uiControl(page, { sceneKey: 'Settings', text });
    return sample(x + width / 4, y + height / 4);
  };
  assert.deepEqual(await settingFill('Auto'), selectedColor, 'Auto should be selected without a saved setting');
  await closeSettings();

  for (const side of ['Left', 'Right', 'Top', 'Bottom']) {
    // Shorten the side trays so the compact set overflows along the scroll axis.
    if (side === 'Left') await resize({ ...portrait, height: 600 });
    await selectSide(side);
    if (side === 'Top') await resize(portrait);
    await assertSide(side);
    const { scroll: [scrollX, scrollY], lift: [liftX, liftY] } = layout[side];
    const first = async () => (await playLayout(page)).tray[0];
    const { x, y } = await first();
    const swipeStart = (await playLayout(page)).tray[2];
    assert.notDeepEqual(await sample(x, y), trayColor, `Expected a piece at the start of the ${side} tray`);
    await moveFinger(swipeStart.x, swipeStart.y, swipeStart.x + scrollX, swipeStart.y + scrollY);
    const scrolled = await first();
    assert.ok(scrollX ? scrolled.x < x : scrolled.y < y,
      `A swipe along the ${side} tray should scroll from a piece (${x}, ${y}) to (${scrolled.x}, ${scrolled.y})`);
    await moveFinger(swipeStart.x + scrollX, swipeStart.y + scrollY, swipeStart.x, swipeStart.y);
    assert.deepEqual(await first(), { ...scrolled, x, y });
    await dispatch('touchStart', [x, y]);
    await dispatch('touchMove', [x + liftX, y + liftY]);
    assert.deepEqual(await sample(x, y), trayColor, `Pulling toward the board should lift from the ${side} tray`);
    await dispatch('touchCancel');
    assert.notDeepEqual(await sample(x, y), trayColor, 'Cancellation should return the piece to its slot');
  }

  const { id, x: trayX, y: trayY } = (await playLayout(page)).tray[0];
  await page.mouse.move(trayX, trayY);
  for (const [dx, dy] of [[62, 0], [0, 62]]) {
    await page.mouse.wheel(dx, dy);
    assert.ok((await playLayout(page)).tray[0].x < trayX, 'Wheel input should scroll a horizontal tray');
    await page.mouse.wheel(-dx, -dy);
    assert.equal((await playLayout(page)).tray[0].x, trayX);
  }

  await dispatch('touchStart', [280, 392]);
  await dispatch('touchStart', [280, 392], [400, 392]);
  await dispatch('touchMove', [265, 392], [415, 392]);
  await dispatch('touchEnd');
  const zoomed = await playLayout(page);
  assert.ok(zoomed.board.zoom > 1, 'Pinch should zoom the board');
  const { x: dropX, y: dropY } = pieceTarget(zoomed, id);
  const placedAt = [dropX, dropY];
  await dispatch('touchStart', [trayX, trayY]);
  await dispatch('touchMove', [trayX, trayY - 24]);
  await dispatch('touchMove', placedAt);
  await dispatch('touchEnd');
  await waitForText('1 of 8 placed');
  const placedColor = await sample(...placedAt);
  const savedProgress = (await readSave(page)).progress.Windmill;
  assert.deepEqual(savedProgress.placedPieceIds, [id], 'A piece from the bottom tray should snap after pinch zoom');

  await selectSide('Auto');
  await dispatch('touchStart', [trayX, trayY]);
  await dispatch('touchMove', [trayX, trayY - 90]);
  assert.ok((await sample(trayX, trayY))[0] < trayColor[0], 'The lifted piece should cast a shadow before rotating');
  await resize(landscape);
  await dispatch('touchEnd');
  await assertSide('Left');
  assert.notDeepEqual(await sample(75, 136), trayColor, 'Rotation should return the lifted piece to the tray');
  await resize(portrait);
  await assertSide('Bottom');
  assert.deepEqual(await sample(...placedAt), placedColor, 'Rotating back should keep the placed piece and zoom');
  assert.deepEqual((await readSave(page)).progress.Windmill, savedProgress);

  await selectSide('Left');
  const narrowTray = (await playLayout(page)).traySize.width;
  await dragDivider(page, moveFinger, { x: 245 });
  const wideTray = (await playLayout(page)).traySize.width;
  assert.ok(wideTray > narrowTray, 'Dragging the side divider should widen the tray');
  const sideSizes = (await readSave(page)).settings.trayFractions;
  assert.ok(sideSizes.vertical > 0);
  assert.equal(sideSizes.horizontal, 0);
  await selectSide('Top');
  const shortTray = (await playLayout(page)).traySize.height;
  await dragDivider(page, moveFinger, { y: 340 });
  const tallTray = (await playLayout(page)).traySize.height;
  assert.ok(tallTray > shortTray, 'Dragging the top divider should make the tray taller');
  const savedSizes = (await readSave(page)).settings.trayFractions;
  assert.equal(savedSizes.vertical, sideSizes.vertical);
  assert.ok(savedSizes.horizontal > 0);
  await selectSide('Bottom');
  assert.ok(Math.abs((await playLayout(page)).traySize.height - tallTray) <= 1, 'Top and Bottom should share the adjusted tray size');
  await selectSide('Right');
  assert.ok(Math.abs((await playLayout(page)).traySize.width - wideTray) <= 1, 'Right should restore the adjusted side tray size');
  await resize(landscape);
  await assertSide('Right');
  const landscapeTrayWidth = (await playLayout(page)).traySize.width;

  await page.reload();
  await waitForText('Windmill');
  await openTraySettings();
  assert.deepEqual(await settingFill('Right'), selectedColor, 'Right should remain selected after reload');
  await closeSettings();
  await page.touchscreen.tap(522, 180);
  await waitForText('Resume');
  await page.evaluate(() => { window.paintedText = []; });
  await clickDialog(100, resumeActionY);
  await waitForText('1 of 8 placed');
  await assertSide('Right');
  assert.equal((await playLayout(page)).traySize.width, landscapeTrayWidth, 'The saved tray width should return after reopening the puzzle');
  await resize(portrait);
  await selectSide('Bottom');
  assert.ok(Math.abs((await playLayout(page)).traySize.height - tallTray) <= 1, 'The saved tray height should return after reopening the puzzle');
  assert.deepEqual((await readSave(page)).settings.trayFractions, savedSizes);
  assert.deepEqual(errors, []);
});

const concurrency = Number(process.env.JIGSAWS_4_MY_WIFE_BROWSER_CONCURRENCY ?? 4);
const timeout = Number(process.env.JIGSAWS_4_MY_WIFE_BROWSER_TIMEOUT ?? 20_000);
describe('puzzle play', { concurrency }, () => {
  for (const { name, run, minimumTimeout } of scenarios) test(name, { timeout: Math.max(timeout, minimumTimeout) }, run);
});
