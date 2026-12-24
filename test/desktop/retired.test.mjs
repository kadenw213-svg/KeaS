// KeaS is now part of Kea (desktop/retired.cjs): the notice shows once per version, says where to go, and opens Kea's
// download only when asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const retired = require('../../desktop/retired.cjs');

function world(config = {}, answer = 1) {
  const w = { config, shown: [], opened: [] };
  w.deps = {
    version: '0.12.0', getConfig: () => w.config, setConfig: (p) => (w.config = { ...w.config, ...p }),
    dialog: { showMessageBox: async (...a) => { w.shown.push(a.at(-1)); return { response: answer }; } },
    shell: { openExternal: async (u) => w.opened.push(u) },
  };
  return w;
}

test('the notice says plainly where to go', () => {
  assert.equal(retired.NOTICE.message, 'KeaS is now part of Kea.');
  assert.match(retired.NOTICE.detail, /open Kea, choose Work, then Set up an organization/);
  assert.match(retired.NOTICE.detail, /last version of KeaS/);
  assert.match(retired.NOTICE.detail, /Nothing moves by itself/);
  assert.equal(retired.NOTICE.url, 'https://github.com/kadenw213-svg/kea/releases/latest');
});

test('shown once for a version; Close opens nothing; the tray can show it again', async () => {
  const w = world();
  assert.equal(await retired.show(w.deps), 'closed');
  assert.deepEqual([w.shown.length, w.opened.length, w.config.retiredNotice], [1, 0, '0.12.0']);
  assert.equal(await retired.show(w.deps), null, 'not again on the next start');
  assert.equal(w.shown.length, 1);
  assert.equal(await retired.show(w.deps, { force: true }), 'closed');
  assert.equal(w.shown.length, 2);
  assert.equal(retired.shouldShow({ retiredNotice: '0.12.0' }, '0.12.1'), true, 'a later version says it once more');
});

test('Get Kea opens Kea’s download', async () => {
  const w = world({}, 0);
  assert.equal(await retired.show(w.deps), 'kea');
  assert.deepEqual(w.opened, [retired.KEA_URL]);
});

test('the desktop app shows it at start and from the tray, and the README leads with it', () => {
  const main = fs.readFileSync(new URL('../../desktop/main.cjs', import.meta.url), 'utf8');
  assert.match(main, /retired\.show\(retiredDeps\(\)\)/);
  assert.match(main, /label: retired\.NOTICE\.title/);
  const readme = fs.readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  assert.match(readme.slice(0, 900), /KeaS is now part of Kea/);
});
