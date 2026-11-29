const { app, BrowserWindow, Menu, protocol, session } = require('electron');
const { readFile, realpath } = require('node:fs/promises');
const path = require('node:path');

const gameUrl = 'app://bundle/';
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.txt', 'text/plain; charset=utf-8'],
]);
const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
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
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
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
  await window.loadURL(gameUrl);
}

app.on('window-all-closed', () => app.quit());
app.whenReady().then(launchGame).catch((error) => {
  console.error('Unable to start Live Jigsaw:', error);
  app.exit(1);
});