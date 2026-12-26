// Kea's own browsers never pass as another browser and never hide that a program drives them (the owner's rule;
// docs/contracts/realbrowser.md). Until 0.225 the Kea browser and Google's file picker took "Electron" and "Kea" out
// of the user agent. Google's sign-in rules forbid an app's browser borrowing another browser's name, and Kea's own
// rule forbids disguise: the user agent is now Electron's own, which names both. This reads the core's code and
// fails on anything that would bring a disguise back. (A pack that shows web pages has the same test of its own.)
//   node --test test/security/noDisguise.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { sources, code, disguises } from './disguise.mjs';

const root = path.join(import.meta.dirname, '..', '..');

test('no core code changes a browser’s user agent or hides automation', () => {
  assert.ok(sources([path.join(root, 'electron'), path.join(root, 'src')]).length > 300, 'the sources were found');
  assert.deepEqual(disguises(root, ['electron', 'src']), []);
});

test('the Kea browser and Google’s file picker leave the user agent alone', () => {
  for (const f of ['electron/core/logins/keaBrowser.cjs', 'electron/core/connect/drivePicker.cjs']) {
    assert.ok(!/(get|set)UserAgent\b|userAgentFallback/.test(code(path.join(root, f))), `${f} touches the user agent`);
  }
});

test('the check itself finds a disguise when there is one', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-disguise-'));
  try {
    fs.mkdirSync(path.join(dir, 'electron'));
    fs.writeFileSync(path.join(dir, 'electron', 'a.cjs'), "// ses.setUserAgent('x') in a comment is fine\nses.setUserAgent(ses.getUserAgent().replace(/Electron\\/\\S+/, ''));\n");
    fs.writeFileSync(path.join(dir, 'electron', 'b.cjs'), "spawn(chrome, ['--disable-blink-features=AutomationControlled']);\n");
    assert.deepEqual(disguises(dir, ['electron']), ['electron/a.cjs: changes a browser session’s user agent', 'electron/b.cjs: hides automation from pages']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
