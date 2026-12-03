const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } = require('electron');
const { readFile, realpath } = require('node:fs/promises');
const path = require('node:path');
const { createSaveFile } = require('./saveFile.cjs');

const gameUrl = 'app://bundle/';
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.mp3', 'audio/mpeg'],
  ['.ogg', 'audio/ogg'],
  ['.txt', 'text/plain; charset=utf-8'],
]);
const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

function isInside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function assetPath(url, root) {
  if (url.pathname === '/') return path.join(root, 'index.html');
  const segments = url.pathname.slice(1).split('/').map(decodeURIComponent);
  if (segments.some((segment) => !segment || /[\\/:\x00-\x1f]|[. ]$/.test(segment))) return null;
  return path.join(root, ...segments);
}

async function serveAsset(request, root) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  let file;
  try {
    const url = new URL(request.url);
    if (url.protocol !== 'app:' || url.host !== 'bundle' || url.username || url.password) {
      return new Response(null, { status: 404 });
    }
    file = assetPath(url, root);
  } catch {
    return new Response(null, { status: 400 });
  }

  const contentType = file && contentTypes.get(path.extname(file));
  if (!contentType || !isInside(root, file)) return new Response(null, { status: 404 });

  try {
    const resolvedFile = await realpath(file);
    if (!isInside(root, resolvedFile)) return new Response(null, { status: 404 });
    const body = await readFile(resolvedFile);
    return new Response(body, { headers: {
      'Content-Type': contentType,
      'Content-Security-Policy': contentSecurityPolicy,
      'X-Content-Type-Options': 'nosniff',
    } });
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return new Response(null, { status: 404 });
    console.error('Unable to load a bundled asset:', error);
    return new Response(null, { status: 500 });
  }
}

function connectGameBridge(window) {
  const saveFile = createSaveFile(app.getPath('userData'));
  const contents = window.webContents;
  const isGameFrame = (event) => event.sender === contents &&
    event.senderFrame === contents.mainFrame && event.senderFrame?.url === gameUrl;

  ipcMain.handle('save:read', (event, ...args) => {
    if (!isGameFrame(event) || args.length !== 0) throw new Error('Invalid save request');
    return saveFile.read();
  });
  ipcMain.handle('save:write', (event, ...args) => {
    if (!isGameFrame(event) || args.length !== 1) throw new Error('Invalid save request');
    return saveFile.write(args[0]);
  });
  ipcMain.on('game:quit', (event, ...args) => {
    if (isGameFrame(event) && args.length === 0) app.quit();
  });
  ipcMain.handle('game:open-external', (event, ...args) => {
    if (!isGameFrame(event) || args.length !== 1) throw new Error('Invalid external link request');
    const [value] = args;
    const url = typeof value === 'string' && URL.parse(value);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Invalid external URL');
    }
    return shell.openExternal(url.href);
  });

  let closing = false;
  let flushed = false;
  async function flushAndQuit() {
    window.setEnabled(false);
    const acknowledged = await new Promise((resolve) => {
      function finish(success) {
        clearTimeout(timeout);
        ipcMain.removeListener('save:flushed', onFlushed);
        resolve(success);
      }
      function onFlushed(event, success) {
        if (isGameFrame(event) && typeof success === 'boolean') finish(success);
      }
      const timeout = setTimeout(() => finish(false), 10_000);
      ipcMain.on('save:flushed', onFlushed);
      contents.send('save:flush');
    });
    await saveFile.drain();
    if (!acknowledged) {
      window.setEnabled(true);
      await dialog.showMessageBox(window, {
        type: 'warning', title: app.getName(), message: 'Your latest progress could not be confirmed saved.',
        detail: `The game will close. Check that the ${app.getName()} Saves folder is writable and has free space.`,
      });
    }
    flushed = true;
    app.quit();
  }

  function waitForSave(event) {
    if (flushed) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void flushAndQuit();
  }
  window.on('close', waitForSave);
  app.on('before-quit', waitForSave);
}

async function launchGame() {
  const root = await realpath(path.join(__dirname, 'dist'));
  protocol.handle('app', (request) => serveAsset(request, root));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  if (app.isPackaged) {
    const viewMenu = Menu.getApplicationMenu()?.items.find(({ role }) => role === 'viewmenu');
    const devToolsItem = viewMenu?.submenu?.items.find(({ role }) => role === 'toggledevtools');
    if (devToolsItem) {
      devToolsItem.visible = false;
      devToolsItem.enabled = false;
    }
  }

  const window = new BrowserWindow({
    width: 1320,
    height: 840,
    icon: path.join(__dirname, 'jigsaws-4-my-wife.ico'),
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      devTools: !app.isPackaged,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
    window.webContents.on(event, (navigation) => navigation.preventDefault());
  }
  connectGameBridge(window);
  await window.loadURL(gameUrl);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(launchGame).catch((error) => {
    console.error(`Unable to start ${app.getName()}:`, error);
    app.exit(1);
  });
}