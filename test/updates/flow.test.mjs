// Kea's update flow (electron/core/app/updateFlow.cjs) with a stand-in updater: what Kea holds, says and installs.
// (The same flow on the real electron-updater: flow-electron.test.mjs.) And the sign that an install didn't happen:
// Kea started the installer, restarted, and is still the old version (updateHealth.cjs, src/lib/updateState.ts).
//   node --test test/updates/flow.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { createUpdateFlow, feedSha512 } = require('../../electron/core/app/updateFlow.cjs');
const { createUpdateHealth } = require('../../electron/core/account/updateHealth.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-update-flow-'));
const MIN = 60e3;
let U;
before(async () => {
  const out = path.join(os.tmpdir(), `kea-update-state-f-${process.pid}.cjs`);
  await require('esbuild').build({ entryPoints: [path.resolve(here, '../../src/lib/updateState.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' });
  U = require(out);
  fs.rmSync(out, { force: true });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const sha = (buf) => crypto.createHash('sha512').update(buf).digest('base64');
let n = 0;
/**
 * A Kea of `version` with a stand-in updater. `feed.version` is what a check finds (null: nothing new; 'offline': the
 * check fails); found with downloads on, its file arrives in the updater's folder as the real one does.
 */
function kea(version = '0.212.0') {
  const cache = path.join(dir, `k${++n}`, 'kea-updater');
  fs.mkdirSync(path.join(cache, 'pending'), { recursive: true });
  fs.writeFileSync(path.join(cache, 'installer.exe'), `the installer of ${version}`);
  const feed = { version: null, checks: 0, badFile: false };
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    installerPath: null,
    installs: [],
    async checkForUpdates() {
      feed.checks++;
      updater.emit('checking-for-update');
      if (feed.version === 'offline') {
        const err = new Error('net::ERR_INTERNET_DISCONNECTED');
        updater.emit('error', err);
        throw err;
      }
      if (!feed.version) return void updater.emit('update-not-available', {});
      const name = `Kea-Setup-${feed.version}.exe`;
      const body = Buffer.from(`the installer of ${feed.version}`);
      const info = { version: feed.version, path: name, sha512: sha(body), files: [{ url: name, sha512: sha(body) }] };
      updater.emit('update-available', info);
      if (!updater.autoDownload) return { updateInfo: info, downloadPromise: null };
      const downloadPromise = (async () => {
        await new Promise((r) => setTimeout(r, 5));
        const file = path.join(cache, 'pending', name);
        fs.writeFileSync(file, feed.badFile ? 'half of the inst' : body);
        updater.installerPath = file;
        updater.emit('update-downloaded', { ...info, downloadedFile: file });
      })();
      return { updateInfo: info, downloadPromise };
    },
    quitAndInstall() {
      updater.installs.push(updater.installerPath);
    },
  });
  const clock = { t: Date.parse('2026-12-24T17:50:00Z') };
  const healthFile = path.join(dir, `k${n}`, 'update-health.json');
  const health = createUpdateHealth({ file: healthFile, version: () => version, now: () => clock.t });
  const states = [];
  const log = [];
  const quiet = { yes: false };
  const flow = createUpdateFlow({
    updater,
    health,
    log: (...a) => log.push(a.map(String).join(' ')),
    send: (s) => states.push(s),
    settings: { autoCheck: () => true, autoDownload: () => true, prerelease: () => false, autoInstall: () => true },
    canInstallQuietly: () => quiet.yes,
    now: () => clock.t,
  });
  const tick = async () => (await flow.tick(), await flow.settled());
  return { cache, feed, updater, clock, health, healthFile, states, log, quiet, flow, tick };
}

test('the feed’s sha512 for a downloaded file is the one for that file name, or none', () => {
  const info = { version: '0.225.0', path: 'Kea-Setup-0.225.0.exe', sha512: 'B', files: [{ url: 'Kea-Setup-0.225.0.exe', sha512: 'A' }, { url: 'https://x/y/Kea-0.225.0.zip?z=1', sha512: 'Z' }] };
  assert.equal(feedSha512(info, 'C:\\cache\\pending\\Kea-Setup-0.225.0.exe'), 'A');
  assert.equal(feedSha512(info, '/cache/pending/Kea-0.225.0.zip'), 'Z');
  assert.equal(feedSha512(info, '/cache/installer.exe'), null);
  assert.equal(feedSha512({ version: '1.0.0', path: 'a.exe', sha512: 'S' }, '/p/a.exe'), 'S');
  assert.equal(feedSha512(null, '/p/a.exe'), null);
});

test('a file that arrives without that version’s sha512 is never ready: removed, and downloaded again', async () => {
  const k = kea();
  k.feed.version = '0.225.0';
  k.feed.badFile = true;
  await k.tick();
  assert.equal(k.flow.held(), null);
  assert.notEqual(k.flow.status().status, 'ready');
  assert.ok(!k.states.some((s) => s.status === 'ready'));
  assert.equal(k.health.get().downloaded, null);
  assert.equal(fs.existsSync(path.join(k.cache, 'pending', 'Kea-Setup-0.225.0.exe')), false);
  // Five minutes later Kea tries again (not four hours).
  k.feed.badFile = false;
  k.clock.t += 4 * MIN;
  await k.tick();
  assert.equal(k.flow.held(), null, 'not yet');
  k.clock.t += 1 * MIN;
  await k.tick();
  assert.equal(k.flow.held().version, '0.225.0');
  assert.deepEqual(k.flow.status(), { status: 'ready', version: '0.225.0' });
});

test('the installed version’s own installer.exe is never run for a newer version', async () => {
  const k = kea();
  k.feed.version = '0.225.0';
  await k.tick();
  // The updater names another file than the one Kea checked.
  k.updater.installerPath = path.join(k.cache, 'installer.exe');
  assert.equal(await k.flow.install(), false);
  assert.deepEqual(k.updater.installs, []);
  assert.ok(k.states.some((s) => s.gone), 'the window is told "ready" is over');
  // On quit too: the updater's own install-on-quit is turned off.
  const q = kea();
  q.feed.version = '0.225.0';
  await q.tick();
  q.updater.installerPath = path.join(q.cache, 'installer.exe');
  q.flow.quitting(0);
  assert.equal(q.updater.autoInstallOnAppQuit, false);
  assert.equal(JSON.parse(fs.readFileSync(q.healthFile, 'utf8')).installing, null);
});

test('with nothing held, "Restart to update" installs nothing and the window stops saying ready', async () => {
  const k = kea();
  assert.equal(await k.flow.install(), false);
  assert.deepEqual(k.updater.installs, []);
  assert.ok(k.states.some((s) => s.gone));
  assert.equal(U.nextUpdateState({ status: 'ready', version: '0.225.0' }, { status: 'idle', gone: true }, false).state.status, 'idle');
  assert.equal(U.nextUpdateState({ status: 'ready', version: '0.225.0' }, { status: 'error', message: 'x', gone: true }, false).state.status, 'idle');
  // (Without `gone`, an error doesn't take "Restart to update" away.)
  assert.equal(U.nextUpdateState({ status: 'ready', version: '0.225.0' }, { status: 'error', message: 'x' }, false).state.status, 'ready');
});

test('Kea keeps checking after a download, every four hours, and the newer version takes the place of the old', async () => {
  const k = kea('0.208.0');
  k.feed.version = '0.212.0';
  await k.tick();
  assert.equal(k.flow.held().version, '0.212.0');
  fs.writeFileSync(path.join(k.cache, 'current.blockmap'), 'the blockmap of 0.212.0, beside the installer of 0.208.0');
  k.feed.version = '0.225.0';
  k.clock.t += 239 * MIN;
  await k.tick();
  assert.equal(k.feed.checks, 1, 'not before four hours');
  k.clock.t += 1 * MIN;
  await k.tick();
  assert.equal(k.feed.checks, 2);
  assert.equal(k.flow.held().version, '0.225.0');
  assert.equal(k.health.get().downloaded.version, '0.225.0');
  assert.equal(fs.existsSync(path.join(k.cache, 'current.blockmap')), false, 'the blockmap that didn’t belong to installer.exe is gone');
  assert.equal(await k.flow.install(), true);
  assert.deepEqual(k.updater.installs.map((f) => path.basename(f)), ['Kea-Setup-0.225.0.exe']);
});

test('in the background Kea checks once more before installing, and installs the newest', async () => {
  const k = kea('0.208.0');
  k.feed.version = '0.212.0';
  await k.tick();
  // An hour later the window is closed; 0.225.0 came out meanwhile.
  k.feed.version = '0.225.0';
  k.clock.t += 60 * MIN;
  k.quiet.yes = true;
  await k.tick();
  assert.deepEqual(k.updater.installs, [], 'not the 0.212.0 it held');
  assert.equal(k.flow.held().version, '0.225.0');
  k.clock.t += 5 * MIN;
  await k.tick();
  assert.deepEqual(k.updater.installs.map((f) => path.basename(f)), ['Kea-Setup-0.225.0.exe']);
  assert.ok(k.log.includes('installing update 0.225.0 (Kea was in the background)'));
  // Offline: what Kea holds (verified) still installs.
  const o = kea('0.208.0');
  o.feed.version = '0.212.0';
  await o.tick();
  o.feed.version = 'offline';
  o.clock.t += 60 * MIN;
  o.quiet.yes = true;
  await o.tick();
  assert.deepEqual(o.updater.installs.map((f) => path.basename(f)), ['Kea-Setup-0.212.0.exe']);
  assert.deepEqual(o.flow.status(), { status: 'ready', version: '0.212.0' });
});

test('an install that left Kea on the old version is said plainly, with the installer’s link, until Kea is that version', async () => {
  const k = kea('0.212.0');
  k.feed.version = '0.225.0';
  await k.tick();
  k.flow.quitting(0);
  assert.equal(JSON.parse(fs.readFileSync(k.healthFile, 'utf8')).installing.version, '0.225.0');
  // The next start, still 0.212.0.
  const again = createUpdateHealth({ file: k.healthFile, version: () => '0.212.0', now: () => k.clock.t });
  assert.equal(again.started().version, '0.225.0');
  const h = again.get();
  assert.equal(h.installFailed.version, '0.225.0');
  assert.equal(h.downloaded, null, 'not "downloaded and waiting": this run hasn’t checked the file');
  const st = U.staleness(h, k.clock.t);
  assert.equal(`${st.detail} ${st.link}`, 'Kea couldn’t install the update. Download it from https://github.com/kadenw213-svg/kea/releases/download/v0.225.0/Kea-Setup-0.225.0.exe');
  assert.equal(U.updateIndicator({ status: 'ready', version: '0.225.0' }, h, k.clock.t).label, 'Update didn’t install', 'in the title bar, before "Restart to update"');
  // A newer version found since: the link is to that one.
  again.found('0.226.0');
  assert.match(U.staleness(again.get(), k.clock.t).link, /v0\.226\.0\/Kea-Setup-0\.226\.0\.exe$/);
  // A start with no install before it changes nothing; it stays until Kea runs that version.
  assert.equal(createUpdateHealth({ file: k.healthFile, version: () => '0.212.0' }).started(), null);
  assert.equal(createUpdateHealth({ file: k.healthFile, version: () => '0.212.0' }).get().installFailed.version, '0.225.0');
  const updated = createUpdateHealth({ file: k.healthFile, version: () => '0.226.0' });
  assert.equal(updated.get().installFailed, null);
  assert.equal(U.staleness(updated.get()), null);
});

test('an install that worked, and a download Kea never started installing, say nothing', async () => {
  const k = kea('0.212.0');
  k.feed.version = '0.225.0';
  await k.tick();
  assert.equal(await k.flow.install(), true);
  const next = createUpdateHealth({ file: k.healthFile, version: () => '0.225.0' });
  assert.equal(next.started(), null);
  assert.equal(next.get().installFailed, null);
  // Downloaded, then the PC lost power: no install was started, so nothing failed (Kea finds the file again).
  const p = kea('0.212.0');
  p.feed.version = '0.225.0';
  await p.tick();
  const cold = createUpdateHealth({ file: p.healthFile, version: () => '0.212.0' });
  assert.equal(cold.started(), null);
  assert.equal(cold.get().installFailed, null);
  assert.equal(cold.get().downloaded, null);
});
