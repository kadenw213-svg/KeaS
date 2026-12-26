// Google's own file picker for Drive (Kea 0.115). Kea asks Google only for drive.file: it can open the files the person
// chooses here (and the ones it made), not their whole Drive, so Google doesn't treat Kea's Drive access as
// "restricted". The picker is Google's (docs.google.com), shown in a Kea window from Kea's website
// (https://kadenw213-svg.github.io/Kea/picker/, site/picker/index.html), because Google only runs it on a web
// address registered with Kea's Picker API key. The page gets what it needs (a Drive access token, the key, Kea's
// Google Cloud project number and what to show) only from this window's preload (pickerPreload.cjs), only while it's
// on that address, and hands back the files chosen. Nothing about the person goes in the address.
const { BrowserWindow } = require('electron');
const path = require('path');

const PAGE = 'https://kadenw213-svg.github.io/Kea/picker/';
const ORIGIN = new URL(PAGE).origin;
const PARTITION = 'persist:kea-google-picker';

/** Kea's Google Cloud project number (the picker's app id): the first part of its OAuth client id. */
const appIdOf = (clientId) => (/^(\d{6,})-/.exec(String(clientId || '')) || [])[1] || '';

/** What the page shows: { multi, fileIds, query, mimeTypes, title } cleaned (pure; tested). */
function cleanOptions(o = {}) {
  const ids = (Array.isArray(o.fileIds) ? o.fileIds : []).map((x) => String(x).replace(/[^\w-]/g, '')).filter(Boolean).slice(0, 50);
  const mimes = (Array.isArray(o.mimeTypes) ? o.mimeTypes : []).map(String).filter((m) => /^[\w.+-]+\/[\w.+-]+$/.test(m)).slice(0, 20);
  return { multi: o.multi === true, fileIds: ids, query: String(o.query || '').slice(0, 200), mimeTypes: mimes, title: String(o.title || 'Choose from Google Drive').slice(0, 120) };
}

/** The files Google's picker returned, cleaned: [{ id, name, mimeType, size }] (pure; tested). */
function cleanPicked(docs) {
  return (Array.isArray(docs) ? docs : [])
    .map((d) => ({ id: String(d?.id || '').replace(/[^\w-]/g, ''), name: String(d?.name || 'Google file').slice(0, 300), mimeType: String(d?.mimeType || ''), size: Number(d?.sizeBytes) > 0 ? Number(d.sizeBytes) : null }))
    .filter((d) => d.id)
    .slice(0, 100);
}

let open = null;
/**
 * Show the picker and wait: the files chosen ([] when the person closes it). `token` is a fresh Drive access token,
 * `apiKey` Kea's Picker key, `clientId` Kea's Google client (for the project number).
 */
function pick({ token, apiKey, clientId, parent, ...opts }) {
  if (open) {
    open.win.focus();
    return Promise.reject(Object.assign(new Error('Google’s file picker is already open.'), { code: 'BUSY' }));
  }
  const options = cleanOptions(opts);
  return new Promise((resolve, reject) => {
    // (The user agent is left as it is, naming Kea and Electron: Kea never passes as another browser. The picker
    // works on the Drive access Kea hands it. If Google asks for a sign-in in this window as well, it may refuse an
    // app's own browser: docs/contracts/realbrowser.md, "What is still unproven".)
    const win = new BrowserWindow({
      width: 1050,
      height: 720,
      title: options.title,
      parent: parent || undefined,
      modal: false,
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: { partition: PARTITION, preload: path.join(__dirname, 'pickerPreload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
    });
    let settled = false;
    const finish = (err, files) => {
      if (settled) return;
      settled = true;
      open = null;
      if (!win.isDestroyed()) win.close();
      err ? reject(err) : resolve(files);
    };
    const fromPage = (e) => {
      try {
        // (Kea 0.116.3: Kea's picker page itself, not just its site: every page of that GitHub account shares the origin.)
        const u = new URL(e.senderFrame?.url || e.sender.getURL());
        return e.sender === win.webContents && u.origin === ORIGIN && u.pathname.startsWith(new URL(PAGE).pathname);
      } catch {
        return false;
      }
    };
    open = {
      win,
      config: (e) => (fromPage(e) ? { token, apiKey, appId: appIdOf(clientId), origin: ORIGIN, ...options } : null),
      done: (e, result) => {
        if (!fromPage(e)) return;
        if (result?.error) return finish(Object.assign(new Error(String(result.error).slice(0, 300)), { code: 'PICKER' }));
        finish(null, cleanPicked(result?.docs));
      }
    };
    // Links inside the picker (help, "open in Drive") go to the person's browser; the window itself stays on the page
    // and Google's sign-in pages.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) require('electron').shell.openExternal(url);
      return { action: 'deny' };
    });
    const allowedNav = (url) => /^https:\/\/(kadenw213-svg\.github\.io\/Kea\/picker\/|accounts\.google\.com\/|docs\.google\.com\/|drive\.google\.com\/)/.test(url);
    win.webContents.on('will-navigate', (e, url) => {
      if (!allowedNav(url)) e.preventDefault();
    });
    // (Redirects too: a page may not bounce the window somewhere else.)
    win.webContents.on('will-redirect', (e, url) => {
      if (!allowedNav(url)) e.preventDefault();
    });
    win.webContents.on('did-fail-load', (_e, code, desc, url, mainFrame) => {
      if (mainFrame && code !== -3) finish(Object.assign(new Error(`Google’s file picker didn’t load (${desc || code}). Check your internet connection and try again.`), { code: 'OFFLINE' }));
    });
    win.on('closed', () => finish(null, []));
    win.loadURL(PAGE);
  });
}

function register(ipcMain) {
  ipcMain.handle('picker:config', (e) => open?.config(e) || null);
  ipcMain.on('picker:done', (e, result) => open?.done(e, result));
}

module.exports = { pick, register, PAGE, _test: { appIdOf, cleanOptions, cleanPicked } };
