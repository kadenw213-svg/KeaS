// What Kea does with the updater (electron-updater): when it checks, which download it holds, and when it installs.
// Kept free of Electron, so the tests drive it with the real updater against a local feed (test/updates/flow.test.mjs).
//
// The rules:
//   - Kea keeps checking after an update has downloaded. A newer version replaces the one that was waiting, so
//     "Restart to update" installs the newest Kea and not the one that was newest days ago.
//   - An update is "ready" only while Kea holds its file and the file matches that version's sha512 from the feed.
//     The file is hashed when it arrives and again just before the installer runs.
//   - A download that failed is tried again after 5, 15 and 60 minutes, then with the usual check.
//   - An install that Kea starts is written down (updateHealth.cjs), so the next start can tell when it didn't happen.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIN = 60e3;
/** How often Kea looks for a new version, and how soon after a failure it tries again (then the usual check). */
const CHECK_EVERY = 240 * MIN;
const RETRY_AFTER = [5 * MIN, 15 * MIN, 60 * MIN];
/** Before installing in the background, Kea checks again unless it checked this recently. */
const FRESH = 10 * MIN;

/** The file's sha512 as the feed writes it (base64). */
function sha512(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512');
    fs.createReadStream(file, { highWaterMark: 1 << 20 })
      .on('error', reject)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('base64')));
  });
}
/** The same without waiting, for the moment Kea quits. null: the file can't be read. */
function sha512Sync(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const h = crypto.createHash('sha512');
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0; ) h.update(buf.subarray(0, n));
    return h.digest('base64');
  } catch {
    return null;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
  }
}

/** The sha512 the feed gives for the downloaded file of this version (matched by file name). null: it gives none. */
function feedSha512(info, file) {
  if (!info || !file) return null;
  const name = path.basename(file);
  const base = (u) => {
    const p = String(u || '').split(/[?#]/)[0];
    try {
      return path.posix.basename(decodeURIComponent(p));
    } catch {
      return path.posix.basename(p);
    }
  };
  const hit = (Array.isArray(info.files) ? info.files : []).find((f) => f && base(f.url) === name);
  if (hit && typeof hit.sha512 === 'string' && hit.sha512) return hit.sha512;
  return info.path && base(info.path) === name && typeof info.sha512 === 'string' && info.sha512 ? info.sha512 : null;
}

const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function friendlyUpdateError(err) {
  const msg = String((err && err.message) || err);
  if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|net::ERR/i.test(msg)) return "You're offline, or GitHub can't be reached. Kea tries again later.";
  if (/ENOENT|app-update\.yml/i.test(msg)) return "This copy of Kea can't update itself.";
  if (/404|latest\.yml/i.test(msg)) return 'No published releases were found yet.';
  return msg.split('\n')[0].slice(0, 200);
}

/**
 * updater: electron-updater's autoUpdater. health: updateHealth.cjs. send(state): to the window.
 * settings: { autoCheck(), autoDownload(), prerelease(), autoInstall() }. canInstallQuietly(): Kea's window is closed
 * and nothing is running. letClose(): the window may close without asking.
 */
function createUpdateFlow({ updater, health: H, log = () => {}, send = () => {}, settings, canInstallQuietly = () => false, letClose = () => {}, now = () => Date.now() }) {
  // The update Kea holds: { version, file, sha512 }. Only this is ever "ready" or installed.
  let held = null;
  // The updater's last word, for a window opened later.
  let last = { status: 'idle' };
  let downloading = false;
  let installing = false;
  // Failures in a row, when Kea last tried a check and when one last answered.
  let fails = 0;
  let lastTry = 0;
  let lastOk = 0;
  // The download on its way (over, either way, when this resolves) and the check of a file that arrived.
  let job = Promise.resolve();
  let verifying = Promise.resolve();
  const settled = () => job.then(() => verifying);

  const say = (state) => {
    last = state;
    send(state);
  };
  const ready = () => ({ status: 'ready', version: held.version });
  function drop(why) {
    if (!held) return;
    log(`update ${held.version} is not ready any more: ${why}`);
    held = null;
    H.notHeld();
  }

  /**
   * The updater keeps the blockmap of its newest download beside the installed version's installer. While that
   * download waits, the two don't belong together, and the next download would copy the wrong blocks, fail its
   * checksum and fetch the whole file. Without the blockmap the updater asks the feed for the right one.
   */
  function forgetBlockmap() {
    try {
      const pending = path.dirname(held.file);
      if (path.basename(pending) === 'pending') fs.rmSync(path.join(path.dirname(pending), 'current.blockmap'), { force: true });
    } catch {}
  }

  async function arrived(info) {
    downloading = false;
    const file = info && info.downloadedFile;
    const want = feedSha512(info, file);
    if (held && held.version === info.version && same(held.file, file) && held.sha512 === want) return say(ready());
    const got = want ? await sha512(file).catch(() => null) : null;
    if (!want || got !== want) {
      log(`update ${info && info.version}: the downloaded file ${want ? "doesn't match that version's sha512" : 'has no sha512 in the feed'}; Kea downloads it again`);
      try {
        if (file) fs.rmSync(file, { force: true });
      } catch {}
      if (held && (same(held.file, file) || !fs.existsSync(held.file))) drop('its file is gone');
      fails++;
      H.failed('The downloaded update was damaged. Kea downloads it again.');
      return say(held ? ready() : { status: 'error', message: 'The downloaded update was damaged. Kea downloads it again.', gone: true });
    }
    held = { version: String(info.version), file, sha512: want };
    fails = 0;
    H.downloaded(held.version);
    say(ready());
  }

  updater.on('checking-for-update', () => (H.checking(), say({ status: 'checking' })));
  updater.on('update-available', (info) => {
    lastOk = now();
    H.found(info.version);
    if (held && held.version !== info.version) {
      log(`Kea ${info.version} is out; it replaces the downloaded ${held.version}`);
      forgetBlockmap();
    }
    if (updater.autoDownload) downloading = true;
    say({ status: 'available', version: info.version, notes: info.releaseNotes || '' });
  });
  updater.on('update-not-available', () => {
    lastOk = now();
    fails = 0;
    H.ok();
    say({ status: 'latest' });
  });
  updater.on('download-progress', (p) => say({ status: 'downloading', percent: Math.round(p.percent) }));
  updater.on('update-downloaded', (info) => {
    verifying = verifying.then(() => arrived(info)).catch((err) => log('update check of the downloaded file', err));
  });
  updater.on('error', (err) => {
    log('updater error', err);
    const message = friendlyUpdateError(err);
    downloading = false;
    fails++;
    if (installing) {
      installing = false;
      H.installing(null);
    }
    H.failed(message);
    // (A failed download empties the updater's folder, the earlier download with it.)
    if (held && !fs.existsSync(held.file)) drop('its file is gone');
    say({ status: 'error', message, gone: !held });
    if (held) say(ready());
  });

  /** Ask the feed. With downloads on, what it finds downloads (a newer version replaces the one waiting). */
  function check() {
    lastTry = now();
    updater.autoDownload = settings.autoDownload();
    updater.allowPrerelease = settings.prerelease();
    return Promise.resolve(updater.checkForUpdates()).then((r) => {
      if (r && r.downloadPromise) job = Promise.resolve(r.downloadPromise).then(() => {}, () => {});
      return r;
    });
  }
  // (The updater's "error" has already logged and counted a failed check.)
  const quietCheck = () => check().then(() => verifying, () => {});

  /** Download the version the last check found. */
  function download() {
    downloading = true;
    const p = Promise.resolve(updater.downloadUpdate());
    job = p.then(() => {}, () => {});
    return p.then(() => verifying);
  }

  /**
   * Run the installer for the update Kea holds, after hashing its file once more. Never anything else: not a file the
   * updater names that Kea didn't verify, and not a file that changed since. false: nothing was installed.
   */
  async function install(why = '') {
    if (installing) return false;
    await verifying;
    if (!held) {
      log('no update is ready to install; checking again');
      say({ status: 'idle', gone: true });
      quietCheck();
      return false;
    }
    const got = same(updater.installerPath, held.file) ? await sha512(held.file).catch(() => null) : null;
    if (got !== held.sha512) {
      try {
        fs.rmSync(held.file, { force: true });
      } catch {}
      drop("its file is missing, changed since it was checked, or not the one the updater would run");
      say({ status: 'error', message: 'The downloaded update was damaged. Kea downloads it again.', gone: true });
      quietCheck();
      return false;
    }
    installing = true;
    H.installing(held.version);
    log(`installing update ${held.version}${why ? ` (${why})` : ''}`);
    letClose();
    // Silent install, then relaunch: no installer wizard to get stuck behind.
    updater.quitAndInstall(true, true);
    return true;
  }

  /**
   * Every few minutes: the check when it's due (sooner after a failure), and the install when Kea's window is closed
   * and nothing is running. Before that install Kea checks once more, so it doesn't restart into a version that has
   * already been replaced.
   */
  async function tick() {
    if (installing) return false;
    if (settings.autoCheck() && !downloading) {
      const wait = fails ? RETRY_AFTER[fails - 1] || CHECK_EVERY : CHECK_EVERY;
      if (now() - lastTry >= wait) await quietCheck();
    }
    if (!held || downloading || !settings.autoInstall() || !canInstallQuietly()) return false;
    if (settings.autoCheck() && now() - Math.max(lastOk, lastTry) > FRESH) {
      await quietCheck();
      if (!held || downloading) return false;
    }
    return install('Kea was in the background');
  }

  /**
   * Kea is quitting (the updater installs a downloaded update then). Called before the updater's own handler: the
   * install is let through only for the held file, hashed once more, and is written down.
   */
  function quitting(exitCode) {
    if (installing) return;
    if (!held || !same(updater.installerPath, held.file) || sha512Sync(held.file) !== held.sha512) {
      if (updater.installerPath) log('not installing on quit: Kea holds no verified update');
      updater.autoInstallOnAppQuit = false;
      return;
    }
    if (exitCode === 0 && updater.autoInstallOnAppQuit !== false) {
      H.installing(held.version);
      log(`installing update ${held.version} (Kea is closing)`);
    }
  }

  return {
    check,
    download,
    install,
    tick,
    quitting,
    /** For a window opened later: a held update is "ready", whatever was said after it. */
    status: () => (held ? ready() : last),
    held: () => (held ? { ...held } : null),
    /** Resolves once the download on its way is over and a file that arrived has been checked. */
    settled,
  };
}

module.exports = { createUpdateFlow, friendlyUpdateError, feedSha512, sha512, CHECK_EVERY, RETRY_AFTER, FRESH };
