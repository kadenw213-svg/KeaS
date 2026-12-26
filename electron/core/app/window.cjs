// Kea's one window: making it, bringing it forward, the files it is asked to open, and closing it (the page is asked
// about unsaved work first).
const { app, BrowserWindow, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { handleApp } = require('../ipc/ipcGuard.cjs');
const { log } = require('./log.cjs');
const { DEV_URL, DEV_HOOKS } = require('./dev.cjs');

let mainWindow = null;
let allowClose = false;
let rendererReady = false;
let pendingOpen = collectFileArgs(process.argv);

const get = () => mainWindow;
/** The window may close without asking the page first (an update, a quit, the page's own "yes, close"). */
const letClose = () => {
  allowClose = true;
};
const hasPendingOpen = () => pendingOpen.length > 0;

/**
 * Show the window and really bring it forward: back onto a screen if it was left on one that's gone, and past
 * Windows' focus-stealing guard (a hidden or background app's focus() is often ignored, so clicking Kea seemed to do
 * nothing: 10/19, fifteen clicks in a minute).
 */
function bringToFront(win) {
  try {
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    const { screen } = require('electron');
    const b = win.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const onScreen = b.x < area.x + area.width - 80 && b.x + b.width > area.x + 80 && b.y < area.y + area.height - 80 && b.y + 40 > area.y;
    if (!onScreen) win.setBounds({ x: area.x + 40, y: area.y + 40, width: Math.min(b.width, area.width - 80), height: Math.min(b.height, area.height - 80) });
    win.setAlwaysOnTop(true);
    win.focus();
    app.focus({ steal: true });
    setTimeout(() => !win.isDestroyed() && win.setAlwaysOnTop(false), 300);
  } catch (err) {
    log('bringToFront', err);
  }
}

function show() {
  if (!mainWindow || mainWindow.isDestroyed()) return create();
  bringToFront(mainWindow);
}

function sendOpen(files) {
  if (!files.length) return;
  if (mainWindow && !mainWindow.isDestroyed() && rendererReady) mainWindow.webContents.send('app:open-paths', files);
  else pendingOpen.push(...files);
}

function collectFileArgs(argv) {
  return argv
    .slice(1)
    .filter((a) => !a.startsWith('-') && a !== '.' && !a.endsWith('.cjs') && !a.toLowerCase().endsWith('electron.exe'))
    .map((a) => path.resolve(a))
    .filter((p) => {
      try {
        return fs.statSync(p).isFile();
      } catch {
        return false;
      }
    });
}

/**
 * A second copy of Kea was started (a file opened from Explorer while the app runs): its files go to the window that
 * is open, or to a fresh one if the window was lost (crash, never shown), instead of swallowing the request.
 */
function openFromSecondInstance(argv) {
  const files = collectFileArgs(argv);
  log('second-instance', files);
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingOpen.push(...files);
    if (app.isReady()) create();
    return;
  }
  bringToFront(mainWindow);
  sendOpen(files);
}

/**
 * The window's address was app://slate until 0.45, and what a page keeps in its browser storage (saved signatures)
 * belongs to its address: once, it's copied to app://kea before the app opens there.
 */
async function moveStorage(win) {
  const settings = require('../settings.cjs');
  if (settings.get('app.storageMoved', false)) return;
  try {
    // (Kea's address under its earlier name.)
    const before = 'app://slate/__blank';
    await win.loadURL(before);
    const dump = await win.webContents.executeJavaScript('JSON.stringify(Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])))');
    await win.loadURL('app://kea/__blank');
    await win.webContents.executeJavaScript(`(() => { const d = ${dump}; for (const k of Object.keys(d)) if (localStorage.getItem(k) === null) localStorage.setItem(k, d[k]); })()`);
    settings.set({ 'app.storageMoved': true });
  } catch (err) {
    console.error('Moving browser storage', err);
  }
}

/** The theme's colours for the window frame before the page has loaded (Settings → Appearance → Theme). */
function windowTheme() {
  return require('./theme.cjs').themeNow().c;
}

function create(opts = {}) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: windowTheme().bg,
    show: false,
    // (Windows: the .ico, which holds the mark drawn at each size, so the taskbar and title bar get a crisp one.)
    icon: path.join(__dirname, '..', '..', '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'win32' ? { color: '#00000000', symbolColor: windowTheme()['text-2'], height: 48 } : undefined,
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: path.join(__dirname, '..', '..', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  });

  Menu.setApplicationMenu(null);

  // Show as soon as there is something to paint, and never leave the window hidden.
  rendererReady = false;
  const win = mainWindow;
  // (Hidden: opened only to run a pipeline while Kea sits in the notification area; pipelineTriggers.cjs.)
  const reveal = () => {
    if (!opts.hidden && !win.isDestroyed() && !win.isVisible()) win.show();
  };
  win.once('ready-to-show', reveal);
  win.webContents.once('did-finish-load', reveal);
  setTimeout(reveal, 3000);
  win.webContents.on('did-fail-load', (_e, code, desc) => log('did-fail-load', code, desc));
  win.webContents.on('render-process-gone', (_e, details) => {
    log('render-process-gone', details);
    rendererReady = false;
    if (!win.isDestroyed() && details.reason !== 'clean-exit') win.reload();
  });

  if (DEV_URL) mainWindow.loadURL(DEV_URL);
  else moveStorage(mainWindow).then(() => mainWindow.loadURL('app://kea/index.html'));

  // Links open in the system browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (DEV_URL && url.startsWith(DEV_URL)) return;
    if (url.startsWith('app://')) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });

  mainWindow.webContents.on('context-menu', (_e, params) => {
    const items = [];
    if (params.misspelledWord) {
      for (const s of params.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: s, click: () => mainWindow.webContents.replaceMisspelling(s) });
      }
      if (items.length) items.push({ type: 'separator' });
    }
    if (params.isEditable || params.selectionText) {
      items.push(
        { role: 'cut', enabled: params.isEditable },
        { role: 'copy' },
        { role: 'paste', enabled: params.isEditable },
        { role: 'selectAll' }
      );
      Menu.buildFromTemplate(items).popup();
    }
  });

  // Ask the renderer about unsaved work before closing.
  mainWindow.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault();
    mainWindow.webContents.send('app:before-close');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    rendererReady = false;
    // Kea's hidden class-site window keeps the app alive, so closing the last window decides here: stay in the
    // notification area for class checks, or quit for real.
    const background = require('./background.cjs');
    if (background.wanted()) background.ensureTray();
    else app.quit();
  });

  // Developer aid: KEA_CAPTURE=path.png captures a screenshot after load, then exits.
  if (DEV_HOOKS.capture) {
    // (After the app's own page: not the empty one moveStorage passes through first.)
    const loaded = () => {
      if (mainWindow.webContents.getURL().includes('/__blank')) return;
      mainWindow.webContents.off('did-finish-load', loaded);
      captureNow();
    };
    mainWindow.webContents.on('did-finish-load', loaded);
    const captureNow = () => {
      if (DEV_HOOKS.walk) require('./devWalk.cjs').attach(mainWindow, DEV_HOOKS.walk);
      // Background windows don't run CSS animations, so turn them off for captures.
      mainWindow.webContents.insertCSS('*,*::before,*::after{transition:none!important;animation:none!important}');
      // KEA_CAPTURE_SIZE=1000x800: the window's size for the capture (to check how a screen fits narrow windows).
      const size = /^(\d{3,4})x(\d{3,4})$/.exec(String(process.env.KEA_CAPTURE_SIZE || ''));
      if (size) {
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        mainWindow.setMinimumSize(320, 320);
        mainWindow.setSize(Number(size[1]), Number(size[2]));
      }
      setTimeout(async () => {
        if (DEV_HOOKS.eval) {
          try {
            const out = await mainWindow.webContents.executeJavaScript(fs.readFileSync(DEV_HOOKS.eval, 'utf8'));
            if (out !== undefined) console.log('[eval]', typeof out === 'string' ? out : JSON.stringify(out));
          } catch (err) {
            console.log('[eval error]', err.message);
          }
        }
        const img = await mainWindow.webContents.capturePage();
        fs.writeFileSync(DEV_HOOKS.capture, img.toPNG());
        allowClose = true;
        app.quit();
      }, Number(process.env.KEA_CAPTURE_DELAY || 4000));
    };
    // (Newer Electron passes one details object; older ones passed the parts as arguments.)
    mainWindow.webContents.on('console-message', (e, level, message, line, source) => {
      const d = e && typeof e.message === 'string' ? { level: { warning: 2, error: 3 }[e.level] ?? 0, message: e.message, line: e.lineNumber, source: e.sourceId } : { level, message, line, source };
      if (d.level >= 2) console.log(`[renderer] ${d.message} (${d.source}:${d.line})`);
    });
  }
}

// ---------- IPC ----------
handleApp(ipcMain, 'app:get-pending-open', () => {
  rendererReady = true;
  const files = pendingOpen;
  pendingOpen = [];
  return files;
});

handleApp(ipcMain, 'app:platform', () => process.platform);

ipcMain.on('app:confirm-close', () => {
  allowClose = true;
  if (mainWindow) mainWindow.close();
});

ipcMain.on('app:set-title-overlay', (_e, color, symbolColor) => {
  if (!mainWindow) return;
  try {
    mainWindow.setBackgroundColor(color);
    if (process.platform === 'win32') mainWindow.setTitleBarOverlay({ color: '#00000000', symbolColor, height: 48 }); // over Kea's own header, not a solid block
  } catch {}
});

module.exports = { get, create, show, bringToFront, sendOpen, openFromSecondInstance, hasPendingOpen, letClose };
