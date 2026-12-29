// Packs (the rebuild's Stage 4; docs/contracts/stage4.md): the manifest, the loader that turns a pack on and off while
// Kea runs, the prompt conditions, and the data move that put School's data in its pack's own folder. Everything here
// uses packs made in a temp folder: no pack's own files are read.
//   node --test test/core/packs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = require('../../electron/core/packs/manifest.cjs');
const { createLoader } = require('../../electron/core/packs/loader.cjs');
const moves = require('../../electron/core/dataMoves.cjs');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `kea-packs-${name}-`));
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));

/** A packs folder with one pack, "garden", whose main entry registers one of everything. */
function gardenPacks(extra = {}) {
  const dir = tmp('dir');
  write(
    path.join(dir, 'garden', 'pack.json'),
    JSON.stringify({
      id: 'garden',
      name: 'Garden',
      version: '1.0.0',
      needsCore: '>=0.200.0',
      about: 'Beds and what is planted in them.',
      defaultOn: true,
      main: 'main/pack.cjs',
      workspace: { name: 'Garden', icon: 'Folder', tabs: ['home', 'beds', 'files'] },
      screens: [{ id: 'garden' }],
      places: [{ id: 'beds', label: 'Beds', in: 'workspace', key: '7' }],
      prompts: [{ id: 'beds', file: 'prompts/beds.md', when: "beds && editor == 'document'" }],
      settings: { sections: ['garden'], keys: ['garden.'] },
      modes: ['dig'],
      dates: true,
      ...extra
    })
  );
  write(
    path.join(dir, 'garden', 'main', 'pack.cjs'),
    `let n = 0;
module.exports = {
  ticks: () => n,
  activate(ctx) {
    ctx.ipc.handle('garden:beds', () => ['roses']);
    ctx.timers.setInterval(() => n++, 5);
    ctx.provide('calendar.items', (q) => [{ id: 'water', day: q.day }]);
    ctx.dates.provide(() => [{ id: 'water', kind: 'chore', title: 'Water the roses', start: '2027-01-02' }]);
    ctx.modes.add('dig', () => 'dug');
    ctx.onUnload(() => require('fs').writeFileSync(require('path').join(ctx.dataDir(), 'left.txt'), 'bye'));
  },
  deactivate() {}
};`
  );
  return dir;
}

function loaderOn(dir, values = {}) {
  const profile = tmp('profile');
  const handlers = new Map();
  const said = [];
  const settings = { get: (k, d) => (k in values ? values[k] : d), set: (p) => Object.assign(values, p), all: () => values };
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch), on: () => {}, removeListener: () => {} };
  const loader = createLoader({ dir: () => dir, resources: () => dir, profile: () => profile, version: () => '0.201.0', settings, ipcMain: () => ipcMain, tools: () => ({ add: () => () => {} }), getWindow: () => null, log: (...p) => said.push(p.join(' ')) });
  return { loader, handlers, values, profile, said };
}

test('the manifest: read whole, and what is wrong with one is said in plain words', () => {
  const dir = gardenPacks();
  const m = manifest.read(path.join(dir, 'garden'));
  assert.equal(m.id, 'garden');
  assert.deepEqual(m.workspace.tabs, ['home', 'beds', 'files']);
  assert.equal(m.places[0].in, 'workspace');
  assert.equal(m.prompts[0].when, "beds && editor == 'document'");
  assert.throws(() => manifest.check({ id: 'Garden', name: 'x' }, 'Garden'), /id/i);
  assert.throws(() => manifest.check({ id: 'garden', name: 'Garden' }, 'shed'), /folder/i);
  // (Two packs can't claim the same place or screen.)
  assert.ok(manifest.clash([m, { ...m, id: 'plot' }]));
  assert.equal(manifest.clash([m]), null);
  assert.equal(manifest.coreOk('>=0.200.0', '0.200.0'), true);
  assert.equal(manifest.coreOk('>=0.300.0', '0.200.0'), false);
});

test('the loader: on by default, everything a pack registered is taken back when it is turned off, and it comes back on', async () => {
  const dir = gardenPacks();
  const { loader, handlers, values, profile } = loaderOn(dir);
  loader.startAll();
  assert.equal(loader.loaded('garden'), true);
  assert.deepEqual(await handlers.get('garden:beds')(), ['roses']);
  assert.deepEqual(loader.ask('calendar.items', { day: 'mon' }), [{ id: 'water', day: 'mon' }]);
  assert.equal(loader.datedProviders().length, 1);
  assert.equal(loader.workspaces().garden.name, 'Garden');
  assert.equal(loader.runMode('dig'), true);
  assert.equal(loader.list()[0].on, true);

  loader.setOn('garden', false);
  assert.equal(values['packs.garden.on'], false);
  assert.equal(loader.loaded('garden'), false);
  assert.equal(handlers.has('garden:beds'), false, 'its IPC handler is gone');
  assert.equal(loader.ask('calendar.items', {}), undefined, 'no one answers for it');
  assert.equal(loader.datedProviders().length, 0);
  assert.deepEqual(loader.workspaces(), {});
  assert.equal(loader.runMode('dig'), false);
  assert.equal(fs.readFileSync(path.join(profile, 'packs', 'garden', 'left.txt'), 'utf8'), 'bye', 'its own clean-up ran, in its own data folder');
  // (Its timer stopped: nothing counts on after unload.)
  const pack = require(path.join(dir, 'garden', 'main', 'pack.cjs'));
  const at = pack.ticks();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(pack.ticks(), at, 'its timer stopped');

  loader.setOn('garden', true);
  assert.equal(loader.loaded('garden'), true);
  assert.deepEqual(await handlers.get('garden:beds')(), ['roses']);
  loader.unload('garden');
});
test('the loader: a pack that listens to its jobs loads before the core’s jobs are up, and hears them once they are', async () => {
  const dir = gardenPacks();
  write(
    path.join(dir, 'garden', 'main', 'pack.cjs'),
    `const heard = [];
module.exports = {
  heard,
  activate(ctx) {
    ctx.jobs.on((ev) => heard.push(ev.type));
    if (ctx.jobs.get('nope') !== null) throw new Error('get before the jobs are up');
    if (ctx.jobs.list().length !== 0) throw new Error('list before the jobs are up');
  }
};`
  );
  const profile = tmp('profile');
  const said = [];
  const settings = { get: (k, d) => d, set: () => {}, all: () => ({}) };
  const ipcMain = { handle: () => {}, removeHandler: () => {}, on: () => {}, removeListener: () => {} };
  let J = null;
  const fns = [];
  const loader = createLoader({ dir: () => dir, resources: () => dir, profile: () => profile, version: () => '0.201.0', settings, ipcMain: () => ipcMain, tools: () => ({ add: () => () => {} }), jobs: () => J, getWindow: () => null, log: (...p) => said.push(p.join(' ')) });
  loader.startAll();
  assert.equal(loader.loaded('garden'), true, said.join('\n'));
  // (Kea's own order at start: the packs, then the core's jobs.)
  J = { on: (fn) => (fns.push(fn), () => fns.splice(fns.indexOf(fn), 1)), get: () => null, list: () => [] };
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(fns.length, 1, 'it listens once the jobs are up');
  fns[0]({ type: 'done', job: { pack: 'garden' } });
  fns[0]({ type: 'done', job: { pack: 'other' } });
  const pack = require(path.join(dir, 'garden', 'main', 'pack.cjs'));
  assert.deepEqual(pack.heard, ['done'], 'only its own jobs');
  loader.unload('garden');
  assert.equal(fns.length, 0, 'turned off: it stops listening');
});

test('the loader: a pack that needs a newer Kea, or whose entry throws, is left out and Kea starts without it', () => {
  const dir = gardenPacks({ needsCore: '>=9.0.0' });
  const a = loaderOn(dir);
  a.loader.startAll();
  assert.equal(a.loader.loaded('garden'), false);
  assert.match(a.loader.list()[0].why, /needs Kea 9\.0\.0 or newer/);
  assert.throws(() => a.loader.setOn('garden', true), /needs Kea/);

  const bad = gardenPacks();
  write(path.join(bad, 'garden', 'main', 'pack.cjs'), `module.exports = { activate(ctx) { ctx.ipc.handle('garden:x', () => 1); throw new Error('no soil'); } };`);
  const b = loaderOn(bad);
  b.loader.startAll();
  assert.equal(b.loader.loaded('garden'), false);
  assert.equal(b.handlers.has('garden:x'), false, 'what it registered before failing is taken back');
  assert.ok(b.said.some((l) => /no soil/.test(l)));
});

test('the loader: clearing a pack’s data removes its folder and its settings, only while it is off', () => {
  const { loader, values, profile } = loaderOn(gardenPacks(), { 'garden.rows': 4, 'general.x': 1 });
  loader.startAll();
  write(path.join(profile, 'packs', 'garden', 'beds.json'), '[]');
  assert.throws(() => loader.clearData('garden'), /off/i);
  loader.setOn('garden', false);
  loader.clearData('garden');
  assert.equal(fs.existsSync(path.join(profile, 'packs', 'garden')), false);
  assert.equal(values['garden.rows'], undefined);
  assert.equal(values['general.x'], 1);
});

test('prompt conditions: names, text, ==, !=, !, && and ||; an unknown name is false; nothing is run', async () => {
  const out = await build({ entryPoints: [path.join(root, 'src/core/packs/when.ts')], bundle: true, write: false, format: 'cjs', platform: 'node' });
  const m = { exports: {} };
  new Function('module', 'exports', out.outputFiles[0].text)(m, m.exports);
  const { when } = m.exports;
  assert.equal(when("classes && editor == 'document' && !lean", { classes: true, editor: 'document', lean: false }), true);
  assert.equal(when("classes && editor == 'document' && !lean", { classes: true, editor: 'sheet' }), false);
  assert.equal(when('classes && !lean', { classes: true, lean: true }), false);
  assert.equal(when("a || (b && c != 'x')", { b: true, c: 'y' }), true);
  assert.equal(when('nobody', {}), false);
  assert.equal(when('', {}), true, 'no condition: always');
  // (Text that isn't a condition is never run: it just doesn't hold.)
  assert.equal(when('process.exit(1)', {}), false);
  assert.equal(when("a == 'x", { a: 'x' }), false);
});

test('data moves: a folder moved with rename is put back when the move fails after it', () => {
  const profile = tmp('rename');
  write(path.join(profile, 'old', 'a.txt'), 'A');
  write(path.join(profile, 'settings.json'), '{"x":1}');
  const failing = [{ id: 1, name: 'shift', about: 'x', touches: () => ['settings.json'], run: (ctx) => (ctx.writeJson('settings.json', { x: 2 }), ctx.rename('old', 'new/place'), ctx.rename('nothing', 'else')) }];
  const r = moves.run({ profile, moves: failing });
  assert.equal(r.failed.id, 1);
  assert.equal(fs.readFileSync(path.join(profile, 'old', 'a.txt'), 'utf8'), 'A', 'back where it was');
  assert.equal(fs.existsSync(path.join(profile, 'new', 'place')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')), { x: 1 });
  // (Never over something that is already there.)
  write(path.join(profile, 'taken', 'b.txt'), 'B');
  const over = moves.run({ profile, moves: [{ id: 1, name: 'shift', about: 'x', touches: () => [], run: (ctx) => ctx.rename('old', 'taken') }] });
  assert.match(over.failed.error, /already there/);
});

test('data move 0004: School’s class sites move into the pack’s folder, saved paths follow, the switch is carried over', () => {
  const move = require('../../electron/core/dataMoves/0004-packs.cjs');
  const { switches, repath } = move._test;
  // The switch: on is how a pack starts, so only "off" is written.
  assert.deepEqual(switches({}), {});
  assert.deepEqual(switches({ 'scholar.enabled': false }), { 'packs.school.on': false });
  assert.deepEqual(switches({ 'modes.asked': true, 'modes.school': false, 'scholar.enabled': true }), { 'packs.school.on': false });
  assert.deepEqual(switches({ 'modes.asked': true, 'modes.personal': true }), {}, 'an old Personal answer counted as School');
  assert.deepEqual(switches({ 'modes.asked': true, 'modes.school': true, 'modes.work': true }), { 'packs.work.on': true });
  assert.deepEqual(switches({ 'scholar.enabled': false, 'packs.school.on': true }), {}, 'a choice already made on the new switch stays');
  assert.deepEqual(repath({ a: 'C:\\P\\profiles\\school\\x.pdf', b: ['c:\\p\\PROFILES\\y', 'C:\\P\\profilesX'], c: 3 }, 'C:\\P\\profiles', 'C:\\P\\packs\\school\\profiles'), { a: 'C:\\P\\packs\\school\\profiles\\school\\x.pdf', b: ['C:\\P\\packs\\school\\profiles\\y', 'C:\\P\\profilesX'], c: 3 });

  const profile = tmp('move4');
  const old = path.join(profile, 'profiles');
  write(path.join(old, 'profiles.json'), JSON.stringify({ active: 'school', list: [{ id: 'school', name: 'School' }] }));
  write(path.join(old, 'school', 'study', 'index.json'), '{"sets":[]}');
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.join(old, 'school', 'scholar', 'data'), { recursive: true });
  const dbFile = path.join(old, 'school', 'scholar', 'data', 'academic_sync.db');
  let db = new DatabaseSync(dbFile);
  db.exec('CREATE TABLE sources (id INTEGER PRIMARY KEY, local_path TEXT)');
  db.prepare('INSERT INTO sources (local_path) VALUES (?), (?), (?)').run(path.join(old, 'school', 'scholar', 'data', 'downloads', 'BIO', 'syllabus.pdf'), 'D:\\elsewhere\\profiles\\x.pdf', null);
  db.close();
  const book = path.join(old, 'school', 'textbooks', 'BIO', 'book.pdf');
  write(path.join(profile, 'settings.json'), JSON.stringify({ 'scholar.enabled': false, 'files.last': book }));
  const all = moves.builtIn();
  const r = moves.run({ profile, moves: all, app: 'test' });
  assert.equal(r.failed, null);
  const now = path.join(profile, 'packs', 'school', 'profiles');
  assert.equal(fs.existsSync(old), false, 'the old folder is gone');
  assert.equal(fs.readFileSync(path.join(now, 'school', 'study', 'index.json'), 'utf8'), '{"sets":[]}');
  db = new DatabaseSync(path.join(now, 'school', 'scholar', 'data', 'academic_sync.db'));
  assert.deepEqual(db.prepare('SELECT local_path FROM sources ORDER BY id').all().map((x) => x.local_path), [path.join(now, 'school', 'scholar', 'data', 'downloads', 'BIO', 'syllabus.pdf'), 'D:\\elsewhere\\profiles\\x.pdf', null]);
  db.close();
  const s = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
  assert.equal(s['packs.school.on'], false);
  assert.equal(s['scholar.enabled'], false, 'the old setting is left as it was');
  assert.equal(s['files.last'], path.join(now, 'school', 'textbooks', 'BIO', 'book.pdf'));
  const rec = moves.record(profile).moves.find((m) => m.id === 4);
  assert.equal(rec.result.moved, true);
  assert.equal(rec.result.paths, 1);
  // The copy taken first: the settings and the class database as they were.
  assert.ok(fs.existsSync(path.join(profile, rec.backup, 'files', 'profiles', 'school', 'scholar', 'data', 'academic_sync.db')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile, rec.backup, 'files', 'settings.json'), 'utf8'))['files.last'], book);
  // Run again (a profile already in the new shape): nothing moves.
  assert.deepEqual(moves.run({ profile, moves: all }).ran, []);

  // A profile with no classes: nothing is made.
  const empty = tmp('move4-empty');
  write(path.join(empty, 'settings.json'), '{}');
  assert.equal(moves.run({ profile: empty, moves: all }).failed, null);
  assert.equal(fs.existsSync(path.join(empty, 'packs')), false);
});
