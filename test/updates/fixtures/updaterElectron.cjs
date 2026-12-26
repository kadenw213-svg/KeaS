// Runs in Electron (not plain Node): Kea's update flow (electron/core/app/updateFlow.cjs) on the real electron-updater
// (its Windows updater class), against a local update feed with small stand-in installers. Nothing is installed: the
// step that would run the installer only writes down which file it was given. Everything is in a throwaway folder.
// One JSON line per scenario ("@@ {...}"). Used by test/updates/flow-electron.test.mjs:
//   node_modules\electron\dist\electron.exe test\updates\fixtures\updaterElectron.cjs <scenario …>
// Scenarios:
//   before   the rule Kea had up to 0.226 ("already downloaded: nothing more to fetch until Kea restarts"): 0.212
//            downloads, 0.225 comes out, and "Restart to update" two days later installs 0.212.
//   newer    the same with the flow: 0.225 replaces the waiting 0.212, and that is what installs. The installed
//            version's own installer copy (installer.exe in the updater's folder) is never the file that runs.
//   damaged  the waiting file changes on disk: nothing runs, on a click or on quit; Kea downloads it again.
//   halfway  a release whose feed doesn't match its file (half published), then a download cut off in the middle:
//            never "ready", nothing left behind, tried again after 5 minutes and then ready.
'use strict';
const { app } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '../../..');
const { createUpdateFlow } = require(path.join(root, 'electron/core/app/updateFlow.cjs'));
const { createUpdateHealth } = require(path.join(root, 'electron/core/account/updateHealth.cjs'));
const { NsisUpdater } = require(path.join(root, 'node_modules/electron-updater/out/NsisUpdater.js'));
const { ElectronHttpExecutor } = require(path.join(root, 'node_modules/electron-updater/out/electronHttpExecutor.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-updater-'));
app.setPath('userData', path.join(tmp, 'electron'));
const sha = (buf) => crypto.createHash('sha512').update(buf).digest('base64');
const MIN = 60e3;

/** A local feed: latest.yml and the installers, as GitHub's release assets are. `cut`: the next installer download stops halfway. */
function feed(dir) {
  const st = { cut: false, hits: [] };
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
    st.hits.push(name);
    const file = path.join(dir, name);
    if (!name || name.includes('..') || !fs.existsSync(file)) return void (res.writeHead(404), res.end('not found'));
    const body = fs.readFileSync(file);
    res.writeHead(200, { 'content-length': body.length });
    if (st.cut && name.endsWith('.exe')) {
      st.cut = false;
      res.write(body.subarray(0, body.length >> 1), () => res.destroy());
      return;
    }
    res.end(body);
  });
  /** Publish a version: its stand-in installer and the feed that names it. `wrongSha`: the feed is for another file. */
  st.publish = (version, { wrongSha = false } = {}) => {
    const body = crypto.randomBytes(300_000);
    const name = `Kea-Setup-${version}.exe`;
    fs.writeFileSync(path.join(dir, name), body);
    const sum = wrongSha ? sha(Buffer.from('another file')) : sha(body);
    fs.writeFileSync(path.join(dir, 'latest.yml'), `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sum}\n    size: ${body.length}\npath: ${name}\nsha512: ${sum}\nreleaseDate: '2026-12-24T17:45:52.441Z'\n`);
    return { version, name, sha512: sha(body), body };
  };
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(Object.assign(st, { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() }))));
}

/** One installed Kea of `version`: the real updater on the local feed, its folder, the health file, a clock. */
async function setup(name, version) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'feed'), { recursive: true });
  const f = await feed(path.join(dir, 'feed'));
  fs.writeFileSync(path.join(dir, 'app-update.yml'), `provider: generic\nurl: ${f.url}\nupdaterCacheDirName: kea-updater\n`);
  // The installed version's own installer, as the installer leaves it for differential downloads.
  const cache = path.join(dir, 'cache', 'kea-updater');
  fs.mkdirSync(cache, { recursive: true });
  const own = crypto.randomBytes(300_000);
  fs.writeFileSync(path.join(cache, 'installer.exe'), own);
  const quitHandlers = [];
  const adapter = {
    version,
    name: 'Kea',
    isPackaged: true,
    appUpdateConfigPath: path.join(dir, 'app-update.yml'),
    userDataPath: path.join(dir, 'profile'),
    baseCachePath: path.join(dir, 'cache'),
    whenReady: () => app.whenReady(),
    quit() {},
    relaunch() {},
    onQuit: (h) => quitHandlers.push(h),
  };
  const updater = new NsisUpdater({ provider: 'generic', url: f.url }, adapter);
  // (Given an app of its own, the updater leaves its downloader out; this is the one it makes in Kea.)
  updater.httpExecutor = new ElectronHttpExecutor((authInfo, callback) => updater.emit('login', authInfo, callback));
  updater.setFeedURL({ provider: 'generic', url: f.url });
  const lines = [];
  updater.logger = { info: (m) => lines.push(String(m)), warn: (m) => lines.push(String(m)), error: (m) => lines.push(String(m)) };
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  // What the installer step was given (nothing runs).
  const ran = [];
  updater.doInstall = () => {
    const file = updater.installerPath;
    ran.push({ file: path.relative(cache, file).replace(/\\/g, '/'), sha512: sha(fs.readFileSync(file)) });
    return true;
  };
  const clock = { t: Date.parse('2026-12-24T17:50:00Z') };
  const health = createUpdateHealth({ file: path.join(dir, 'profile', 'update-health.json'), version: () => version, now: () => clock.t });
  const states = [];
  const log = [];
  const opts = { autoCheck: true, autoDownload: true, prerelease: false, autoInstall: true };
  const make = () =>
    createUpdateFlow({
      updater,
      health,
      log: (...a) => log.push(a.map(String).join(' ')),
      send: (s) => states.push(s.status + (s.version ? ` ${s.version}` : '') + (s.gone ? ' gone' : '')),
      settings: { autoCheck: () => opts.autoCheck, autoDownload: () => opts.autoDownload, prerelease: () => opts.prerelease, autoInstall: () => opts.autoInstall },
      canInstallQuietly: () => false,
      now: () => clock.t,
    });
  const quit = (code = 0) => quitHandlers.splice(0).forEach((h) => h(code));
  return { f, cache, updater, ran, clock, health, states, log, lines, make, quit, ownSha: sha(own), pending: () => (fs.existsSync(path.join(cache, 'pending')) ? fs.readdirSync(path.join(cache, 'pending')).sort() : []) };
}

/** One turn of Kea's five-minute timer, and the download it started (if any) to its end. */
const tick = async (flow) => (await flow.tick(), await flow.settled());

const scenarios = {
  async before() {
    const k = await setup('before', '0.208.0');
    // Kea's rule up to 0.226, as it was in electron/core/app/updates.cjs.
    let downloaded = null;
    k.updater.on('update-downloaded', (info) => (downloaded = info.version));
    const check = async () => {
      if (downloaded) return;
      k.updater.autoDownload = true;
      const r = await k.updater.checkForUpdates();
      await (r && r.downloadPromise);
    };
    k.f.publish('0.212.0');
    await check();
    const newest = k.f.publish('0.225.0');
    for (let i = 0; i < 11; i++) await check(); // every four hours for two days
    const said = downloaded;
    k.updater.quitAndInstall(true, true); // "Restart to update"
    k.f.close();
    return { said, feedHasNow: newest.version, ran: k.ran.map((r) => r.file), ranIsNewest: k.ran[0]?.sha512 === newest.sha512, checksAfterDownload: k.f.hits.filter((h) => h === 'latest.yml').length - 1 };
  },

  async newer() {
    const k = await setup('newer', '0.208.0');
    const flow = k.make();
    k.f.publish('0.212.0');
    await tick(flow);
    const first = flow.held()?.version;
    const newest = k.f.publish('0.225.0');
    k.clock.t += 240 * MIN;
    await tick(flow);
    const second = flow.held()?.version;
    const status = flow.status();
    const ok = await flow.install();
    k.f.close();
    return {
      first,
      second,
      status,
      installed: ok,
      ran: k.ran.map((r) => r.file),
      ranIsNewest: k.ran[0]?.sha512 === newest.sha512,
      ranIsOwnInstaller: k.ran.some((r) => r.sha512 === k.ownSha || r.file === 'installer.exe'),
      health: k.health.get().downloaded?.version,
      installing: JSON.parse(fs.readFileSync(path.join(k.cache, '../../profile/update-health.json'), 'utf8')).installing?.version,
      log: k.log,
      states: k.states,
    };
  },

  async damaged() {
    const k = await setup('damaged', '0.212.0');
    const flow = k.make();
    const v = k.f.publish('0.225.0');
    await tick(flow);
    const file = flow.held().file;
    // On quit: the file changed, so the updater's own "install on quit" is turned off and runs nothing.
    fs.writeFileSync(file, Buffer.concat([fs.readFileSync(file).subarray(0, 1000), Buffer.from('changed')]));
    flow.quitting(0);
    k.quit(0);
    const ranOnQuit = k.ran.length;
    k.updater.autoInstallOnAppQuit = true;
    // On a click: nothing runs either, "ready" goes away, and Kea downloads the version again.
    const clicked = await flow.install();
    const afterClick = { ran: k.ran.length, status: flow.status(), health: k.health.get().downloaded };
    for (let i = 0; i < 100 && !flow.held(); i++) await new Promise((r) => setTimeout(r, 50));
    const again = flow.held();
    const ok = await flow.install();
    k.f.close();
    return { ranOnQuit, clicked, afterClick, againVersion: again?.version, againSha: again?.sha512 === v.sha512, installed: ok, ranIsRight: k.ran.length === 1 && k.ran[0].sha512 === v.sha512, states: k.states, log: k.log };
  },

  async halfway() {
    const k = await setup('halfway', '0.212.0');
    const flow = k.make();
    // A release whose feed names another file's sha512.
    k.f.publish('0.225.0', { wrongSha: true });
    await tick(flow);
    const wrong = { held: flow.held(), status: flow.status().status, pending: k.pending().filter((n) => n.endsWith('.exe')), downloaded: k.health.get().downloaded };
    // The release is put right, but the next download is cut off halfway.
    const v = k.f.publish('0.225.0');
    k.f.cut = true;
    k.clock.t += 5 * MIN;
    await tick(flow);
    const cut = { held: flow.held(), status: flow.status().status, pending: k.pending().filter((n) => n.endsWith('.exe')), downloaded: k.health.get().downloaded };
    // Too soon: no new try. After the wait: tried again, whole, ready.
    k.clock.t += 5 * MIN;
    const hits = k.f.hits.length;
    await tick(flow);
    const tooSoon = k.f.hits.length === hits;
    k.clock.t += 10 * MIN;
    await tick(flow);
    const ok = await flow.install();
    k.f.close();
    return { wrong, cut, tooSoon, held: flow.held()?.version, installed: ok, ranIsRight: k.ran.length === 1 && k.ran[0].sha512 === v.sha512, failures: k.health.get().failures, states: k.states, log: k.log, lines: k.lines.slice(-12) };
  },
};

app.whenReady().then(async () => {
  for (const name of process.argv.slice(2).filter((a) => scenarios[a])) {
    try {
      console.log('@@ ' + JSON.stringify({ scenario: name, ...(await scenarios[name]()) }));
    } catch (err) {
      console.log('@@ ' + JSON.stringify({ scenario: name, failed: String((err && err.stack) || err) }));
    }
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
  app.exit(0);
});
