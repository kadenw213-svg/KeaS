// Running in the background (class checks and pipelines while the window is closed): whether Kea should stay
// running, its icon in the notification area, and starting quietly when the person signs in to Windows.
const { app, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const settings = require('../settings.cjs');
const { log } = require('./log.cjs');
const { DEV_HOOKS } = require('./dev.cjs');
const win = require('./window.cjs');

let tray = null;
const startHidden = process.argv.includes('--background');
/** Scholar's class checks want Kea running: they're on and a class site is set up. */
function packsWanted() {
  if (DEV_HOOKS.capture) return false;
  try {
    return require('../packs/loader.cjs').askAll('background.wanted').filter(Boolean)[0] || false;
  } catch {
    return false;
  }
}
/** A pipeline's trigger is switched on, and Settings → Pipelines keeps Kea running for them (the default). */
function pipelinesWanted() {
  if (DEV_HOOKS.capture || settings.get('pipelines.background', true) === false) return false;
  try {
    return require('../jobs/pipelineTriggers.cjs').anyActive();
  } catch {
    return false;
  }
}
/** Stay running after the window closes: for Scholar's class checks, or for pipelines with a trigger switched on. */
function wanted() {
  return packsWanted() || pipelinesWanted();
}
/** What the notification-area icon says Kea is doing. */
function trayText() {
  const n = pipelinesWanted() ? require('../jobs/pipelineTriggers.cjs').activeCount() : 0;
  const parts = [packsWanted() || '', n ? `running ${n} pipeline${n === 1 ? '' : 's'}` : ''].filter(Boolean);
  return `Kea: ${parts.join(' and ') || 'running in the background'}`;
}
function ensureTray() {
  if (tray && !tray.isDestroyed()) return;
  const { Tray, nativeImage } = require('electron');
  // (Windows picks the right size out of the .ico by itself; elsewhere the big picture is made small.)
  const icon = process.platform === 'win32' ? path.join(__dirname, '..', '..', '..', 'build', 'icon.ico') : nativeImage.createFromPath(path.join(__dirname, '..', '..', '..', 'build', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip(trayText());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Kea', click: win.show },
      { type: 'separator' },
      { label: 'Quit Kea', click: () => app.quit() }
    ])
  );
  tray.on('click', win.show);
}
/**
 * Start quietly when the user signs in to Windows, so the morning check runs even if Kea wasn't opened. For pipelines
 * only when the person said so (Settings → Pipelines → Start Kea when I sign in to Windows).
 */
function applyLoginItem() {
  if (tray && !tray.isDestroyed()) tray.setToolTip(trayText());
  if (!app.isPackaged) return;
  const on = packsWanted() || (pipelinesWanted() && settings.get('pipelines.startAtSignIn', false) === true);
  try {
    app.setLoginItemSettings({ openAtLogin: on, args: ['--background'] });
  } catch {}
}

/**
 * A Start-menu shortcut left by a development copy that carries Kea's id ("Electron.lnk", pointing at a developer's
 * electron.exe) makes Windows show Electron's icon on Kea's taskbar button: removed.
 */
function removeStrayShortcuts() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const dir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  for (const name of ['Electron.lnk']) {
    const f = path.join(dir, name);
    try {
      if (!fs.existsSync(f)) continue;
      const link = shell.readShortcutLink(f);
      if (link.appUserModelId === 'com.kea.app' && path.resolve(link.target || '') !== path.resolve(process.execPath)) {
        fs.rmSync(f, { force: true });
        log('removed stray shortcut', f, link.target);
      }
    } catch {}
  }
}

module.exports = { wanted, ensureTray, applyLoginItem, removeStrayShortcuts, startHidden };
