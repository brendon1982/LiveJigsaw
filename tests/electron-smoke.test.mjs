import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron } from 'playwright-core';
import { PNG } from 'pngjs';
import { createPuzzle, getPieceCount } from '../src/domain/puzzleSizes.ts';
import { staticPuzzleSizes } from '../src/domain/staticPuzzleSizes.ts';
import { saveVersion } from '../src/persistence/saveMigrations.ts';

const executablePath = fileURLToPath(new URL('../desktop/out/Jigsaws 4 My Wife-win32-x64/Jigsaws 4 My Wife.exe', import.meta.url));
const gameUrl = 'app://bundle/';
const albumTrackAsset = /^app:\/\/bundle\/assets\/\d+(?:%20| )-.*\.(?:ogg|mp3)$/;
const artwork = 'Teal Ornament';
const viewport = { width: 1320, height: 780 };

async function waitForText(page, text) {
  try {
    await page.waitForFunction((text) => [...window.drawnText].some((label) => label.includes(text)), text);
  } catch (error) {
    const labels = await page.evaluate(() => [...window.drawnText]);
    throw new Error(`Did not see '${text}'; drew ${JSON.stringify(labels.slice(-25))}`, { cause: error });
  }
}

async function clickAndWait(page, x, y, text) {
  await page.evaluate(() => window.drawnText.clear());
  await page.mouse.click(x, y);
  await waitForText(page, text);
}

function pieceTarget(size, piece) {
  const { x, y } = piece.cell.bounds.center;
  // At the fixed test viewport the fitted board occupies the area below the header and right of the tray.
  const board = { left: 111, top: 74, right: viewport.width, bottom: viewport.height };
  const zoom = Math.min(1, (board.right - board.left) / size.width, (board.bottom - board.top) / size.height);
  return {
    x: (board.left + board.right) / 2 + (x - size.width / 2) * zoom,
    y: (board.top + board.bottom) / 2 + (y - size.height / 2) * zoom,
  };
}

async function placeTrayPiece(page, target) {
  await page.mouse.move(43, 119);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await page.mouse.up();
}

async function waitForDiskProgress(readSave, artworkKey, placedPieceIds) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const save = await readSave().catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    const actual = save?.progress[artworkKey]?.placedPieceIds;
    if (actual?.length === placedPieceIds.length || Date.now() >= deadline) {
      assert.deepEqual(actual, placedPieceIds);
      return save;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function holdSaveWrite(app, savePath) {
  await app.evaluate(async (_, path) => {
    const { open } = process.getBuiltinModule('node:fs/promises');
    const file = await open(path, 'r');
    const prototype = Object.getPrototypeOf(file);
    await file.close();
    const sync = prototype.sync;
    const gate = new Promise((resolve) => {
      globalThis.releaseSaveWrite = () => {
        prototype.sync = sync;
        resolve();
      };
    });
    prototype.sync = async function () {
      await gate;
      return sync.call(this);
    };
  }, savePath);
}

test('packaged Windows game hands external credit URLs to the OS', { timeout: 30_000 }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'jigsaws-4-my-wife-links-'));
  let app;
  try {
    app = await _electron.launch({ executablePath, cwd, args: [`--user-data-dir=${join(cwd, 'profile')}`] });
    const page = await app.firstWindow();
    await page.waitForURL(gameUrl);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.desktopGame).sort()),
      ['onClosing', 'openExternal', 'requestQuit']);
    await app.evaluate(({ shell }) => {
      globalThis.openedExternal = [];
      shell.openExternal = async (url) => { globalThis.openedExternal.push(url); };
    });
    const creditUrl = 'https://unsplash.com/@the_iop/illustrations';
    await page.evaluate((url) => window.desktopGame.openExternal(url), creditUrl);
    for (const invalidUrl of ['file:///credits', 'app://bundle/', '/credits', null]) {
      await assert.rejects(page.evaluate((url) => window.desktopGame.openExternal(url), invalidUrl), /Invalid external URL/);
    }
    assert.deepEqual(await app.evaluate(() => globalThis.openedExternal), [creditUrl]);
    assert.equal(app.windows().length, 1);
    assert.equal(page.url(), gameUrl);
  } finally {
    if (app) await app.close();
    await rm(cwd, { recursive: true, force: true });
  }
});

test('packaged Windows game plays offline in a sandbox and resumes progress', { timeout: 120_000 }, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'jigsaws-4-my-wife-desktop-'));
  const profile = join(cwd, 'profile');
  const savePath = join(profile, 'Saves', 'save.json');
  const artworkKey = 'TealOrnament';
  const seed = 233;
  const size = staticPuzzleSizes({ width: 2000, height: 2500 })
    .find(({ targetCount }) => targetCount === 420).preset['vertical-short'];
  const pieceCount = getPieceCount(size);
  const [first, second] = createPuzzle(size, 'classic', seed).trayPieces;
  const readSave = async () => JSON.parse(await readFile(savePath, 'utf8'));
  const legacySave = JSON.stringify({
    version: 17, settings: { theme: 'Rose', filter: 'sepia', settingsWizardCompleted: true }, history: {},
    progress: { [artworkKey]: {
      setup: { size, seed, connectorStyle: 'classic', animationSpeed: 'Normal', challengeMode: 'none', pieceRotation: false },
      placedPieceIds: [first.id], trayOrientations: {}, parkedGroups: [],
    } },
  });
  const errors = [];
  const pendingMusic = new Set();
  const interruptedMusic = new WeakSet();
  const expectMusicInterruption = () => {
    for (const request of pendingMusic) interruptedMusic.add(request);
  };
  let app;
  async function launch(observeAudio, { expectWizard = false } = {}) {
    app = await _electron.launch({ executablePath, cwd, args: [
      `--user-data-dir=${profile}`, '--disable-background-networking', '--autoplay-policy=document-user-activation-required',
      '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>',
    ] });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`${message.location().url}: ${message.text()}`);
    });
    page.on('request', (request) => {
      if (albumTrackAsset.test(request.url())) pendingMusic.add(request);
    });
    page.on('requestfinished', (request) => pendingMusic.delete(request));
    page.on('requestfailed', (request) => {
      pendingMusic.delete(request);
      const { errorText } = request.failure();
      if (!(interruptedMusic.has(request) && errorText === 'net::ERR_ABORTED')) errors.push(`${request.url()}: ${errorText}`);
    });
    if (observeAudio) page.on('response', (response) => {
      if (albumTrackAsset.test(response.url())) observeAudio(response);
    });
    await page.waitForURL(gameUrl);
    await page.locator('#startup-loading').waitFor({ state: 'detached' });
    await app.evaluate(({ BrowserWindow }, { width, height }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(width, height);
    }, viewport);
    await page.context().setOffline(true);
    await page.addInitScript(() => {
      window.drawnText = new Set();
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        window.drawnText.add(text);
        return fillText.call(this, text, ...args);
      };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        start.apply(this, args);
        if (this.buffer?.duration > 30) window.albumPlaybackStarted = true;
      };
    });
    expectMusicInterruption();
    await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url), gameUrl);
    await page.locator('#startup-loading').waitFor({ state: 'detached' });
    await waitForText(page, expectWizard ? 'Use defaults' : 'All');
    assert.equal(page.url(), gameUrl);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    return page;
  }

  async function close() {
    expectMusicInterruption();
    await app.close();
    app = undefined;
  }

  async function openArtwork(page) {
    await clickAndWait(page, 310, 255, artwork);
  }

  async function dismissWizard(page) {
    await clickAndWait(page, 666, 463, 'All');
  }

  try {
    await mkdir(join(profile, 'Saves'), { recursive: true });
    await writeFile(savePath, JSON.stringify({ version: saveVersion, settings: { settingsWizardCompleted: true, music: { autoplay: true } },
      progress: {}, history: {}, rewards: {} }));
    const albumAudio = Promise.withResolvers();
    let page = await launch(albumAudio.resolve);
    assert.equal(await app.evaluate(({ app }) => app.getName()), 'Jigsaws 4 My Wife');
    assert.equal(await page.title(), 'Jigsaws 4 My Wife');
    const faviconType = await page.locator('link[rel="icon"]').evaluate(async (link) => {
      const image = new Image();
      image.src = link.href;
      await image.decode();
      return (await fetch(link.href)).headers.get('content-type');
    });
    assert.equal(faviconType, 'image/svg+xml');
    await page.mouse.click(2, 2);
    const song = await Promise.race([albumAudio.promise, page.waitForResponse(albumTrackAsset, { timeout: 5000 })])
      .catch((error) => { throw new Error(`No album audio response; renderer errors: ${JSON.stringify(errors)}`, { cause: error }); });
    assert.equal(song.status(), 200);
    assert.ok(song.url().endsWith('.ogg'), 'The packaged game should prefer OGG');
    assert.equal(await song.headerValue('content-type'), 'audio/ogg');
    await page.waitForFunction(() => window.albumPlaybackStarted === true);
    t.diagnostic(`Album OGG served by the packaged protocol: ${song.url()}`);
    assert.equal(await app.evaluate(({ app, nativeImage }) => {
      const path = process.getBuiltinModule('node:path');
      return nativeImage.createFromPath(path.join(app.getAppPath(), 'jigsaws-4-my-wife.ico')).isEmpty();
    }), false);
    await page.evaluate((json) => localStorage.setItem('live-jigsaw.save', json), legacySave);
    await close();
    await rm(savePath);

    page = await launch(undefined, { expectWizard: true });
    await promisify(execFile)(executablePath, [`--user-data-dir=${profile}`], { cwd, timeout: 5_000 });
    const devTools = await app.evaluate(({ BrowserWindow, Menu }) => {
      const { webContents } = BrowserWindow.getAllWindows()[0];
      const toggle = Menu.getApplicationMenu()?.items.flatMap(({ submenu }) => submenu?.items ?? [])
        .find(({ role }) => role === 'toggledevtools');
      webContents.openDevTools({ mode: 'detach', activate: false });
      return {
        opened: webContents.devToolsWebContents != null,
        menuVisible: toggle?.visible ?? false,
        menuEnabled: toggle?.enabled ?? false,
      };
    });
    assert.deepEqual(devTools, { opened: false, menuVisible: false, menuEnabled: false });
    assert.deepEqual(await page.evaluate(() => [typeof require, typeof process, typeof Buffer]),
      ['undefined', 'undefined', 'undefined']);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.desktopSave).sort()), ['read', 'write']);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.desktopGame).sort()),
      ['onClosing', 'openExternal', 'requestQuit']);
    assert.equal(await page.evaluate(() => window.open('/index.html')), null);
    const navigation = await page.evaluate(() => {
      location.assign('/index.html');
      return new Promise((resolve) => setTimeout(() => resolve(location.href), 300));
    });
    assert.equal(navigation, gameUrl);
    assert.equal(app.windows().length, 1);

    await assert.rejects(page.evaluate((version) => window.desktopSave.write(JSON.stringify({ version })), saveVersion),
      /Invalid save document/);
    await assert.rejects(readFile(savePath), { code: 'ENOENT' });
    await dismissWizard(page);
    await openArtwork(page);
    await clickAndWait(page, 930, 180, 'Target piece count');
    assert.equal(await page.evaluate(() => window.drawnText.has('Resume')), false);
    await page.mouse.click(821, 172); // 420-piece option
    await page.evaluate((seed) => {
      const getRandomValues = crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues = (values) => {
        crypto.getRandomValues = getRandomValues;
        values[0] = seed;
        return values;
      };
    }, seed);
    await clickAndWait(page, 826, 682, `0 of ${pieceCount} placed`);
    const firstTarget = pieceTarget(size, first);
    const secondTarget = pieceTarget(size, second);
    await placeTrayPiece(page, firstTarget);
    await waitForText(page, `1 of ${pieceCount} placed`);
    const firstSave = await waitForDiskProgress(readSave, artworkKey, [first.id]);
    assert.equal(firstSave.progress[artworkKey].setup.targetTier, 420);
    assert.equal(await page.evaluate(() => localStorage.getItem('live-jigsaw.save')), legacySave);

    const { powerPreference, renderer } = await page.evaluate(() => {
      const canvas = document.querySelector('#game canvas');
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        powerPreference: gl?.getContextAttributes()?.powerPreference,
        renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
      };
    });
    assert.equal(powerPreference, 'high-performance');
    t.diagnostic(`${pieceCount}-piece board WebGL renderer: ${renderer ?? 'not reported'}`);
    await close();

    // Simulate Steam delivering a previous-version file between sessions.
    const { targetTier: _tier, size: _size, ...setup } = firstSave.progress[artworkKey].setup;
    const completion = { setup: { ...setup, size, challengeMode: 'seed', pieceRotation: true }, completedAt: '2025-01-01T12:00:00.000Z' };
    const settings = { ...firstSave.settings, theme: 'Slate', filter: 'grayscale', gameSounds: { enabled: false, volume: 0.6 } };
    await writeFile(savePath, JSON.stringify({ version: 17, settings, recentOptions: firstSave.recentOptions,
      progress: { [artworkKey]: { ...firstSave.progress[artworkKey], setup: { ...setup, size } } }, history: { [artworkKey]: [completion] },
    }));

    page = await launch();
    const migrated = await readSave();
    assert.equal(migrated.version, saveVersion);
    assert.deepEqual(migrated.settings, settings);
    assert.deepEqual(migrated.recentOptions, firstSave.recentOptions);
    assert.deepEqual(migrated.progress, firstSave.progress);
    assert.deepEqual(migrated.history[artworkKey], [{ ...completion, setup: { ...setup, challengeMode: 'seed', pieceRotation: true, targetTier: 420 } }]);
    assert.deepEqual(migrated.rewards, { [artworkKey]: ['wood', 'gold', 'jade', 'titanium'] });
    await openArtwork(page);
    await clickAndWait(page, 930, 180, 'Resume');
    await clickAndWait(page, 760, 489, `1 of ${pieceCount} placed`);
    const { width, data } = PNG.sync.read(await page.locator('#game canvas').screenshot({ scale: 'css' }));
    const pixel = (x, y) => [...data.subarray((Math.floor(y) * width + Math.floor(x)) * 4,
      (Math.floor(y) * width + Math.floor(x)) * 4 + 3)];
    assert.deepEqual(pixel(1250, 400), [33, 44, 59], 'The puzzle should start in the Slate theme');
    const guideColor = pixel(secondTarget.x, secondTarget.y);
    assert.ok(Math.max(...guideColor) - Math.min(...guideColor) <= 1,
      `The puzzle guide should start in grayscale, got ${guideColor}`);

    await holdSaveWrite(app, savePath);
    const exited = once(app.process(), 'exit');
    try {
      await placeTrayPiece(page, secondTarget);
      await clickAndWait(page, 1275, 37, 'Exit game');
      await page.mouse.click(660, 530); // Exit game, the bottom menu action.
      const status = page.getByRole('status');
      await status.filter({ hasText: 'Saving progress…' }).waitFor();
      const spinner = status.locator('svg.desktop-closing-spinner');
      assert.equal(await spinner.isVisible(), true);
      assert.equal(await spinner.locator('.logo-spinner-pulse').getAttribute('href'), '#logo-spinner-outline');
      const colors = await status.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          backdrop: getComputedStyle(element.parentElement).backgroundColor,
          surface: style.backgroundColor, border: style.borderTopColor, text: style.color,
        };
      });
      assert.deepEqual(colors, {
        backdrop: 'rgba(20, 28, 41, 0.65)', surface: 'rgb(52, 69, 91)', border: 'rgb(130, 154, 182)',
        text: 'rgb(239, 244, 251)',
      }, 'The saving overlay should use the active Slate theme');
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isEnabled()), false);
      assert.equal(await page.locator('#game').evaluate((element) => element.inert), true);
      await status.filter({ hasText: 'Still saving. The game will close automatically.' }).waitFor();
      assert.deepEqual((await readSave()).progress[artworkKey].placedPieceIds, [first.id]);
    } finally {
      await app.evaluate(() => globalThis.releaseSaveWrite());
    }
    assert.deepEqual(await exited, [0, null]);
    app = undefined;
    const secondSave = await readSave();
    assert.deepEqual(secondSave.progress[artworkKey].placedPieceIds, [first.id, second.id]);
    assert.deepEqual(secondSave.history, migrated.history);
    assert.deepEqual(secondSave.rewards, migrated.rewards);

    page = await launch();
    await openArtwork(page);
    await clickAndWait(page, 930, 180, 'Resume');
    await clickAndWait(page, 760, 489, `2 of ${pieceCount} placed`);
    await page.mouse.click(44, 37);
    await page.mouse.move(330, 300);
    await page.mouse.wheel(0, 100_000);
    await waitForText(page, 'Windmill');
    await page.mouse.wheel(0, -1209);
    await waitForText(page, 'Medieval Village');
    await clickAndWait(page, 310, 180, 'Animation speed');
    const atlasFiles = ['xml', 'png'].map((extension) => page.waitForResponse((response) =>
      response.url().startsWith(`${gameUrl}assets/medievalRTS_spritesheet`) && response.url().endsWith(`.${extension}`)));
    await Promise.all([
      clickAndWait(page, 827, 716, '0 of '),
      ...atlasFiles.map(async (file) => assert.equal((await file).status(), 200)),
    ]);
    const windowClosed = once(app.process(), 'exit');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.deepEqual(await windowClosed, [0, null]);
    app = undefined;

    for (const json of ['{broken', JSON.stringify({ ...secondSave, version: saveVersion + 1 }),
      JSON.stringify({ ...secondSave, progress: { [artworkKey]: {} } })]) {
      await writeFile(savePath, json);
      page = await launch(undefined, { expectWizard: true });
      await page.getByRole('alert').filter({ hasText: 'Progress will not be saved' }).waitFor();
      await dismissWizard(page);
      await openArtwork(page);
      await clickAndWait(page, 930, 180, 'Target piece count');
      await clickAndWait(page, 826, 682, '0 of ');
      await close();
      assert.equal(await readFile(savePath, 'utf8'), json);
    }
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    await rm(cwd, { recursive: true, force: true, maxRetries: 8 });
  }
});