// Updates (GitHub Releases): looking for a new version, downloading it, and installing it when it disturbs no one.
const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { handleApp } = require('../ipc/ipcGuard.cjs');
const settings = require('../settings.cjs');
const { log } = require('./log.cjs');
const win = require('./window.cjs');
const { friendlyUpdateError } = require('./updateFlow.cjs');

// What Kea does with the updater: core/app/updateFlow.cjs (made on first use; an installed Kea only).
let flow = null;
/**
 * Look for a new version soon after Kea starts (also when it started in the background at sign-in, before any window),
 * then every few hours, in every mode, and download it unless the person turned that off. Kea keeps looking after a
 * download, so the update that waits is the newest one. A downloaded update installs by itself once Kea's window is
 * closed (Kea in the notification area) and no scan is running, so every computer stays on the same version without
 * anyone being restarted mid-work; otherwise the title bar says "Restart to update".
 */
function updateLoop() {
  if (!canSelfUpdate()) return;
  // (A hidden copy running one account job never updates or installs anything itself.)
  if (process.env.KEA_WORKER_JOB) return;
  // (An install that was started before this start and left Kea on the old version: said in the title bar and in
  // Settings > About, with the installer's link, until Kea runs that version.)
  const failed = require('../account/updateHealth.cjs').health().started();
  if (failed) log(`update ${failed.version} was not installed: the installer was started, and this is still Kea ${app.getVersion()}`);
  const tick = () => getFlow().tick().catch((err) => log('update', err));
  setTimeout(tick, 20e3);
  setInterval(tick, 5 * 60e3);
}
function getFlow() {
  if (flow) return flow;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  // (Every check and its answer also go to update-health.json, so a feed that keeps failing or an update that keeps
  // waiting is said in the title bar and Settings > About instead of Kea going quietly stale: updateHealth.cjs.)
  flow = require('./updateFlow.cjs').createUpdateFlow({
    updater: autoUpdater,
    health: require('../account/updateHealth.cjs').health(),
    log,
    send: (state) => {
      const mainWindow = win.get();
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:state', state);
    },
    settings: {
      autoCheck: () => settings.get('updates.autoCheck', true) !== false,
      autoDownload: () => settings.get('updates.autoDownload', true) !== false,
      prerelease: () => settings.get('updates.prerelease', false) === true,
      autoInstall: () => settings.get('updates.autoInstall', true) !== false,
    },
    canInstallQuietly: () => {
      const mainWindow = win.get();
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) return false;
      try {
        return !require('../packs/loader.cjs').askAll('busy').some(Boolean);
      } catch {
        return true;
      }
    },
    letClose: () => win.letClose(),
  });
  // (Before the updater's own quit handler, which it adds when a download arrives.)
  app.on('quit', (_e, exitCode) => flow.quitting(exitCode));
  return flow;
}

/**
 * Only an installed Kea can update itself: the installer leaves app-update.yml beside the app. A portable or unzipped
 * copy (or a test build) has none, so it says so in a sentence instead of failing with a file error.
 */
function canSelfUpdate() {
  if (!app.isPackaged) return false;
  try {
    return fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
  } catch {
    return false;
  }
}

handleApp(ipcMain, 'app:version', () => app.getVersion());
// Whether Kea is staying up to date (updateHealth.cjs): the last checks, failures, a waiting update, and what the
// servers say (the newest Kea, or that this one is too old). Sent again whenever it changes.
handleApp(ipcMain, 'update:health', () => ({ ...require('../account/updateHealth.cjs').health().get(), canSelfUpdate: canSelfUpdate(), packaged: app.isPackaged }));
require('../account/updateHealth.cjs').health.onChange((h) => {
  const mainWindow = win.get();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:health', { ...h, canSelfUpdate: canSelfUpdate(), packaged: app.isPackaged });
});
// (An update Kea holds is always reported as ready, whatever was said after it.)
handleApp(ipcMain, 'update:status', () => (flow ? flow.status() : { status: 'idle' }));
handleApp(ipcMain, 'update:check', async () => {
  if (!app.isPackaged) return { status: 'dev' };
  if (!canSelfUpdate()) return { status: 'manual' };
  try {
    await getFlow().check();
    return { status: 'started' };
  } catch (err) {
    return { status: 'error', message: friendlyUpdateError(err) };
  }
});
handleApp(ipcMain, 'update:download', async () => {
  try {
    await getFlow().download();
    return true;
  } catch (err) {
    return false;
  }
});
ipcMain.on('update:install', () => {
  // The renderer has already asked about unsaved work.
  if (!canSelfUpdate()) return;
  getFlow()
    .install()
    .catch((err) => log('update install', err));
});

module.exports = { register: updateLoop };
