// The engine reads the class site's due times (kept in UTC) in this computer's own time zone, which Kea names for it
// in KEA_TZ on every engine run (packs/school/main/workspace.cjs engineEnv). It once read them in one fixed zone
// (America/Denver) for everyone: a student in New York saw 11:59 PM as 9:59 PM, and a 1:00 AM due date a day early.
// The engine's side is tests/test_local_day.py and tests/test_site_reconcile.py.
// Run: node --test packs/school/test/scholar/engineZone.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// This test's computer is in New York, whatever the one running it is set to. (Node re-reads TZ when it is set.)
process.env.TZ = 'America/New_York';

const require = createRequire(import.meta.url);
const electron = require('../../../../test/worker/electronStub.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-engine-zone-test-'));
electron._paths.userData = dir;
electron._paths.appData = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const workspace = require('../../main/workspace.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const engine = path.resolve(here, '../../resources/scholar/engine');

test('every engine run is told this computer\'s zone', () => {
  assert.equal(workspace.engineEnv('uv').KEA_TZ, 'America/New_York');
});

test('the engine has no zone of its own to fall back on', () => {
  const yaml = fs.readFileSync(path.join(engine, 'config', 'default.yaml'), 'utf8');
  assert.doesNotMatch(yaml, /^\s*timezone\s*:/m, 'config/default.yaml names no zone');
  for (const f of ['config.py', 'cli.py', path.join('preferences', 'store.py')]) {
    assert.doesNotMatch(fs.readFileSync(path.join(engine, 'src', 'academic_sync', f), 'utf8'), /America\/Denver/, `${f} names no zone`);
  }
});
