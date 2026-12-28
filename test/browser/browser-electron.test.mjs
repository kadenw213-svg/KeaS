// The Kea browser reading real pages in real hidden windows (electron/core/logins/keaBrowser.cjs), against a small
// site on this PC (fixtures/browserElectron.cjs): a page is read once it has finished drawing, a site's refusal is
// said, a check nobody sees is not a check, a hidden tab plays nothing, a feed that loads as it is scrolled is
// scrolled, links come with their addresses, and an RSS feed reads as its items. (Owner, 2026-12-28: "I want the
// pages to be opened and scraped." Each of these was first seen failing on real sites: a video page read as its
// advert, a shop's block page read as blank, a forum page called a human check.)
//   node --test test/browser/browser-electron.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const exe = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const skip = !fs.existsSync(exe) ? 'Electron isn’t installed here' : process.env.KEA_SKIP_ELECTRON ? 'KEA_SKIP_ELECTRON is set' : false;

function scenarios(names) {
  return new Promise((resolve, reject) => {
    const e = { ...process.env };
    delete e.ELECTRON_RUN_AS_NODE;
    const p = spawn(exe, [path.join(here, 'fixtures', 'browserElectron.cjs'), ...names], { cwd: root, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => (p.kill(), reject(new Error(`Electron didn’t finish in time.\n${out}\n${err.slice(-2000)}`))), 150_000);
    p.on('exit', () => {
      clearTimeout(t);
      const by = {};
      for (const l of out.split(/\r?\n/)) if (l.startsWith('@@ ')) by[JSON.parse(l.slice(3)).scenario] = JSON.parse(l.slice(3));
      for (const n of names) if (!by[n]) return reject(new Error(`No result for “${n}”.\n${out}\n${err.slice(-2000)}`));
      resolve(by);
    });
  });
}
let ran = null;
// (Three Electron copies at once, each with its own site and data folder.)
const all = () => (ran ||= Promise.all([scenarios(['slow', 'feed']), scenarios(['refused', 'checks']), scenarios(['media', 'scroll'])]).then((parts) => Object.assign({}, ...parts)));
const get = async (name) => {
  const r = (await all())[name];
  assert.equal(r.error, undefined, r.error);
  return r;
};

test('a page that draws what it is for four seconds after its shell is read once that is there; a small page is not waited on', { skip, timeout: 200_000 }, async () => {
  const r = await get('slow');
  assert.match(r.text, /The real page/, 'the read has the page, not only its shell');
  assert.ok(r.length > 2000, `the whole article (${r.length} characters)`);
  assert.ok(r.slowMs < 14_000, `within the cap (${r.slowMs} ms)`);
  assert.match(r.small, /Only this line\./);
  assert.ok(r.smallMs < 4000, `a page with nothing more to come is read at once (${r.smallMs} ms)`);
});

test('a site that refuses Kea is said in the read, with its status: never a blank page, and nothing about getting around it', { skip, timeout: 200_000 }, async () => {
  const r = await get('refused');
  assert.equal(r.refused.status, 403);
  assert.match(r.refused.said, /^Tab \d+: .*\nThe site refused Kea \(HTTP 403\) and sent no page\. Kea doesn’t get around a block\. Tell the person plainly/);
  assert.equal(r.busy.status, 429);
  assert.match(r.busy.said, /The site refused Kea \(HTTP 429: too many requests for now\)/);
  assert.equal(r.gone.status, 404);
  assert.match(r.gone.said, /The site has no page at this address \(HTTP 404\)/);
  // The next page in the same tab loads as usual: nothing of the last answer is left.
  assert.equal(r.fine.status, 200);
  assert.doesNotMatch(r.fine.said, /refused|HTTP/);
});

test('a check nobody sees is not a check; a check in place of the page is one; a check box in a form says the page reads normally', { skip, timeout: 200_000 }, async () => {
  const r = await get('checks');
  assert.deepEqual({ captcha: r.badge.captcha, wall: r.badge.wall }, { captcha: false, wall: false }, 'a hidden frame, the corner badge and a button that runs a check when pressed');
  assert.ok(r.badge.length > 1000);
  assert.doesNotMatch(r.badge.said, /prove you’re human/);
  assert.deepEqual({ captcha: r.wall.captcha, wall: r.wall.wall }, { captcha: true, wall: true });
  assert.match(r.wall.said, /This page shows a “prove you’re human” check in place of what was asked for\. Kea doesn’t solve these: call browser_show/);
  assert.deepEqual({ captcha: r.form.captcha, wall: r.form.wall }, { captcha: true, wall: false });
  assert.match(r.form.said, /has a “prove you’re human” box on it \(for a form\); the page itself reads normally/);
});

test('a hidden tab plays nothing, on the page, in a frame of another site and inside a shadow root; a window the person sees plays what is started', { skip, timeout: 200_000 }, async () => {
  const r = await get('media');
  assert.match(r.text, /Media/);
  assert.deepEqual(r.hidden, { a: false, b: false, c: false }, 'hidden: paused');
  assert.deepEqual(r.shown, { a: true, b: true, c: true }, 'showing: left alone');
  assert.deepEqual(r.hiddenAgain, { a: false, b: false, c: false }, 'hidden again: paused again');
});

test('scrolling loads what a feed loads as it is scrolled, the read starts at what is new, and it stops at the end; links come with their addresses', { skip, timeout: 200_000 }, async () => {
  const r = await get('scroll');
  assert.deepEqual(r.first, { has20: true, has21: false });
  assert.equal(r.scrolled.scrolled, 2);
  assert.ok(r.scrolled.grew > 500);
  assert.match(r.scrolled.starts, /^Item 21 of the feed/, 'the read starts at the first new item');
  assert.equal(r.scrolled.has41, true);
  // Every item's link, with its address, and only the ones asked for.
  assert.equal(r.links.n, 60);
  assert.match(r.links.first.href, /^http:\/\/127\.0\.0\.1:\d+\/item\/1$/);
  assert.equal(r.links.first.name, 'Item 1 of the feed');
  assert.match(r.links.said, /Links with “\/item\/” \(60\):\n1\. Item 1 of the feed: http:\/\/127\.0\.0\.1:\d+\/item\/1\n2\. Item 2 of the feed/);
  // The end of the feed: nothing more comes, and the scrolling stops early instead of going on.
  assert.equal(r.after.grew, 0);
  assert.ok(r.after.scrolled <= 2, `stopped after ${r.after.scrolled}`);
  assert.equal(r.after.text, '');
});

test('an RSS feed reads as its items, not as the browser’s drawing of the XML', { skip, timeout: 200_000 }, async () => {
  const r = await get('feed');
  assert.equal(r.feed, true);
  assert.match(r.text, /Feed: Site news \(https:\/\/news\.example\/\), 2 items\n\n1\. First story\n   https:\/\/news\.example\/first\n   2026-12-21\n   What happened first\.\n2\. Second story\n   https:\/\/news\.example\/second/);
  assert.doesNotMatch(r.said, /<rss|<item>|does not appear to have any style/);
  assert.doesNotMatch(r.said, /Controls \(click or type by number\)/);
});
