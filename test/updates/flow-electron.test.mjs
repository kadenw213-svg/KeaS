// Kea's update flow on the real electron-updater, in Electron, against a local feed with stand-in installers
// (fixtures/updaterElectron.cjs; nothing is installed, the installer step only writes down the file it was given):
// the update that waits is replaced by a newer one, only a file that matches its version's sha512 is ever run, and a
// half-published release or a download cut off in the middle is tried again and never called ready.
//   node --test test/updates/flow-electron.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const exe = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const skip = !fs.existsSync(exe) ? 'Electron isn’t installed here' : process.env.KEA_SKIP_ELECTRON ? 'KEA_SKIP_ELECTRON is set' : false;

let R = {};
before(async () => {
  if (skip) return;
  R = await new Promise((resolve, reject) => {
    const e = { ...process.env };
    delete e.ELECTRON_RUN_AS_NODE;
    const p = spawn(exe, [path.join(here, 'fixtures', 'updaterElectron.cjs'), 'before', 'newer', 'damaged', 'halfway'], { cwd: root, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => (p.kill(), reject(new Error(`Electron didn’t finish in time.\n${out}\n${err.slice(-2000)}`))), 120_000);
    p.on('exit', () => {
      clearTimeout(t);
      const by = {};
      for (const l of out.split(/\r?\n/)) if (l.startsWith('@@ ')) by[JSON.parse(l.slice(3)).scenario] = JSON.parse(l.slice(3));
      resolve(by);
    });
  });
  for (const [name, r] of Object.entries(R)) if (r.failed) throw new Error(`${name}: ${r.failed}`);
});

test('the old rule (no check once something is downloaded) installs the version from two days ago', { skip }, () => {
  const r = R.before;
  assert.equal(r.said, '0.212.0');
  assert.equal(r.feedHasNow, '0.225.0');
  assert.equal(r.checksAfterDownload, 0, 'it never asked the feed again');
  assert.deepEqual(r.ran, ['pending/Kea-Setup-0.212.0.exe'], '"Restart to update" ran the old installer');
  assert.equal(r.ranIsNewest, false);
});

test('a newer version replaces the one that was waiting, and that is what installs', { skip }, () => {
  const r = R.newer;
  assert.equal(r.first, '0.212.0');
  assert.equal(r.second, '0.225.0');
  assert.deepEqual(r.status, { status: 'ready', version: '0.225.0' });
  assert.equal(r.installed, true);
  assert.deepEqual(r.ran, ['pending/Kea-Setup-0.225.0.exe']);
  assert.equal(r.ranIsNewest, true, 'the file that ran has 0.225.0’s sha512');
  assert.equal(r.ranIsOwnInstaller, false, 'never the installed version’s own installer.exe');
  assert.equal(r.health, '0.225.0');
  assert.equal(r.installing, '0.225.0', 'the install is written down for the next start');
  assert.ok(r.log.includes('installing update 0.225.0'));
});

test('a waiting file that changed is never run, on quit or on a click; Kea downloads it again', { skip }, () => {
  const r = R.damaged;
  assert.equal(r.ranOnQuit, 0);
  assert.equal(r.clicked, false);
  assert.equal(r.afterClick.ran, 0);
  assert.notEqual(r.afterClick.status.status, 'ready');
  assert.equal(r.afterClick.health, null, 'nothing is "downloaded and waiting"');
  assert.ok(r.states.includes('error gone'), 'the window is told "ready" is over');
  assert.equal(r.againVersion, '0.225.0');
  assert.equal(r.againSha, true);
  assert.equal(r.installed, true);
  assert.equal(r.ranIsRight, true, 'only the whole file ran, once');
});

test('a half-published release and a download cut off halfway are never ready, and are tried again', { skip }, () => {
  const r = R.halfway;
  for (const step of [r.wrong, r.cut]) {
    assert.equal(step.held, null);
    assert.equal(step.status, 'error');
    assert.deepEqual(step.pending, [], 'no installer is left in the updater’s folder');
    assert.equal(step.downloaded, null);
  }
  assert.ok(!r.states.slice(0, r.states.lastIndexOf('downloading')).some((s) => s.startsWith('ready')), 'never "ready" before the whole file arrived');
  assert.equal(r.tooSoon, true, 'the second retry waits its 15 minutes');
  assert.equal(r.held, '0.225.0');
  assert.equal(r.installed, true);
  assert.equal(r.ranIsRight, true);
  assert.equal(r.failures, 0);
});
