import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { createPuzzle } from '../src/domain/puzzleSizes.ts';
import { staticPuzzleSizes } from '../src/domain/staticPuzzleSizes.ts';

const executablePath = fileURLToPath(new URL('../desktop/out/Live Jigsaw-win32-x64/Live Jigsaw.exe', import.meta.url));
const gameUrl = 'app://bundle/';
const artwork = 'Alpenglow Reflections';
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

async function readProgress(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('live-jigsaw.save'))?.progress);
}

async function placeFirstPiece(page, size, seed) {
  const [piece] = createPuzzle(size, 'classic', seed).trayPieces;
  const { x, y } = piece.cell.bounds.center;
  // At the fixed test viewport the fitted board occupies the area below the header and right of the tray.
  const board = { left: 111, top: 74, right: viewport.width, bottom: viewport.height };
  const zoom = Math.min(1, (board.right - board.left) / size.width, (board.bottom - board.top) / size.height);
  const target = {
    x: (board.left + board.right) / 2 + (x - size.width / 2) * zoom,
    y: (board.top + board.bottom) / 2 + (y - size.height / 2) * zoom,
  };
  await page.mouse.move(43, 119);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await page.mouse.up();
  return piece.id;
}

test('packaged Windows game plays offline in a sandbox and resumes progress', { timeout: 90_000 }, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'live-jigsaw-desktop-'));
  const profile = join(cwd, 'profile');
  const errors = [];
  let app;
  async function launch() {
    app = await _electron.launch({ executablePath, cwd, args: [
      `--user-data-dir=${profile}`, '--disable-background-networking',
      '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>',
    ] });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('requestfailed', (request) => errors.push(`${request.url()}: ${request.failure().errorText}`));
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
    });
    await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url), gameUrl);
    await page.locator('#startup-loading').waitFor({ state: 'detached' });
    await waitForText(page, 'All');
    assert.equal(page.url(), gameUrl);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    return page;
  }

  try {
    let page = await launch();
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
    assert.equal(await page.evaluate(() => window.open('/index.html')), null);
    const navigation = await page.evaluate(() => {
      location.assign('/index.html');
      return new Promise((resolve) => setTimeout(() => resolve(location.href), 300));
    });
    assert.equal(navigation, gameUrl);
    assert.equal(app.windows().length, 1);

    await clickAndWait(page, 310, 255, artwork);
    await clickAndWait(page, 930, 180, 'Target piece count');
    await page.mouse.click(821, 172); // 420-piece option
    await page.evaluate((seed) => {
      const getRandomValues = crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues = (values) => {
        crypto.getRandomValues = getRandomValues;
        values[0] = seed;
        return values;
      };
    }, 233);
    await clickAndWait(page, 826, 682, '0 of 480 placed');
    const size = staticPuzzleSizes({ width: 2000, height: 2981 })
      .find(({ targetCount }) => targetCount === 420).preset['vertical-short'];
    const pieceId = await placeFirstPiece(page, size, 233);
    await waitForText(page, '1 of 480 placed');
    const artworkKey = 'AlpenglowReflections';
    assert.deepEqual((await readProgress(page))[artworkKey].placedPieceIds, [pieceId]);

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
    t.diagnostic(`480-piece board WebGL renderer: ${renderer ?? 'not reported'}`);
    await app.close();

    page = await launch();
    await clickAndWait(page, 310, 255, artwork);
    await clickAndWait(page, 930, 180, 'Resume');
    await clickAndWait(page, 760, 489, '1 of 480 placed');
    assert.deepEqual((await readProgress(page))[artworkKey].placedPieceIds, [pieceId]);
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
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    await rm(cwd, { recursive: true, force: true, maxRetries: 8 });
  }
});