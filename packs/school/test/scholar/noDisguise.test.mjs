// The windows this pack shows web pages in never pass as another browser and never hide that a program drives them
// (docs/contracts/realbrowser.md; the core's own check is test/security/noDisguise.test.mjs).
//   node --test packs/school/test/scholar/noDisguise.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { sources, disguises } from '../../../../test/security/disguise.mjs';

const pack = path.join(import.meta.dirname, '../..');

test('no code in this pack changes a browser’s user agent or hides automation', () => {
  assert.ok(sources([path.join(pack, 'main'), path.join(pack, 'ui')]).length > 5, 'the pack’s sources were found');
  assert.deepEqual(disguises(pack, ['main', 'ui']), []);
});
