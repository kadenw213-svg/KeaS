// Link cards, the window's side (src/core/chat/links.ts, src/core/vault/listed.ts), against the real main-process
// reader (electron/core/vault/linkCards.cjs) and the real vault, with stand-ins for the services: links are found
// anywhere in a message, a card appears at once and fills in, a card whose service is missing asks to connect it and
// fills in after, × keeps a link plain, what goes to the AI on send, and a workspace's listed document becoming a
// card with one click. No Electron, no AI, no network.
//   node --test test/chats/linkCards.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { bundleWith } from '../stubBundle.mjs';

const require = createRequire(import.meta.url);
const L = require('../../electron/core/vault/linkCards.cjs');
const V = require('../../electron/core/vault/index.cjs');

const DOC = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit';
const WORD = 'https://1drv.ms/w/s!AkExampleShare';
const PAGE = 'https://example.com/guides/trail-care';

// ----- The main process, stood in: the real reader over stand-in services, the real vault in a scratch folder -----
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-linkcards-window-'));
const root = path.join(scratch, 'spaces');
for (const name of ['Media', 'YMCA']) {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, '.kea-space.json'), JSON.stringify({ name }));
  fs.writeFileSync(path.join(root, name, '.kea-project.json'), JSON.stringify({ name, kind: 'personal', exclude: [] }));
}
fs.mkdirSync(path.join(scratch, 'profile'), { recursive: true });
const vault = V.open({ root, profile: path.join(scratch, 'profile'), active: () => '' });
const standin = { connected: ['google'], docs: { [DOC]: { title: 'Spring trail plan', type: 'Google Doc', text: 'Close the north loop in April.' }, [WORD]: { title: 'Budget memo.docx', type: 'Word document', text: 'The memo.' } }, pages: { [PAGE]: { title: 'Trail care guide', text: 'Clear the drains before the first heavy rain, and check them again a week later so water never runs down the tread.' } } };
const cards = L.create(L.standinDeps(standin));
const asked = [];
const wrap = (fn) => async (...a) => {
  try {
    return { ok: true, value: await fn(...a) };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
};
globalThis.window = {
  api: {
    links: wrap(async (op, a) => {
      asked.push(`${op} ${a.url || a.path}`);
      if (op === 'look') return cards.look(a.url);
      if (op === 'info') return cards.info(a.url);
      if (op === 'read') return cards.read(a.url);
      if (op === 'file') return cards.file(a.path);
      if (op === 'fileText') return cards.fileText(a.path);
      throw new Error(`no ${op}`);
    }),
    vault: wrap((op, a) => vault.op(op, a)),
    onVault: () => () => {}
  }
};
globalThis.__settings = {};
globalThis.__connected = [];
globalThis.__went = [];
const STUBS = {
  'src/core/settings': 'export const setting = (k) => globalThis.__settings[k];',
  // (Connecting a service, as Kea's own flow would: here it just becomes connected.)
  'src/lib/cloudFiles': 'export const connectProvider = async (id) => (globalThis.__connected.push(id), globalThis.__connect(id), true);',
  'src/store': 'export const toast = (m) => globalThis.__went.push(`toast ${m}`); export const useTabs = { getState: () => globalThis.__tabs };',
  'src/lib/spaces': 'export const activeSpaceName = () => globalThis.__active;',
  'src/core/chat/keep': 'export const projectOf = (id) => globalThis.__tabs.tabs.find((t) => t.id === id)?.project ?? "";',
  'src/core/shell/nav': 'export const goWorkspace = async (name) => { globalThis.__went.push(`workspace ${name}`); globalThis.__active = name; }; export const showHome = () => globalThis.__went.push("home");'
};
const M = await bundleWith("export * from '../core/chat/links'; export * as listed from '../core/vault/listed';", STUBS);
globalThis.__connect = (id) => {
  // (The stand-in services read `connected` afresh, so a card asked again after this fills in.)
  standin.connected.push(id);
  Object.assign(cards, L.create(L.standinDeps(standin)));
};
const settle = async (tab, n = 50) => {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => setTimeout(r, 5));
    if (!M.cardsOf(tab).some((c) => c.state === 'loading')) return;
  }
};
const shape = (tab) => M.cardsOf(tab).map((c) => `${c.state}: ${c.title} [${c.type}]`);

test('links are found anywhere in a message, each once, without the sentence’s punctuation', () => {
  const f = (t) => M.findLinks(t).map((x) => `${x.kind} ${x.value}`);
  assert.deepEqual(f(`Compare ${DOC} with the page (${PAGE}), then ${DOC}.`), [`url ${DOC}`, `url ${PAGE}`]);
  assert.deepEqual(f('see https://en.wikipedia.org/wiki/Kea_(bird) please'), ['url https://en.wikipedia.org/wiki/Kea_(bird)']);
  assert.deepEqual(f('is it https://example.com/a?b=1&c=2, or not?'), ['url https://example.com/a?b=1&c=2']);
  assert.deepEqual(f('typing https://exam'), [], 'half an address isn’t a link yet');
  assert.deepEqual(f('no links here, just words. e.g. example.com'), []);
  assert.deepEqual(f('C:\\Users\\me\\Desktop\\Price sheet.xlsx'), ['path C:\\Users\\me\\Desktop\\Price sheet.xlsx'], 'a pasted path, spaces and all');
  assert.deepEqual(f('look at "C:\\My Files\\plan.docx" and C:\\a\\b.txt.'), ['path C:\\My Files\\plan.docx', 'path C:\\a\\b.txt']);
  assert.deepEqual(f('the ratio is 3:1 and C: is full'), []);
});

test('a pasted link is a card at once and fills in; several links make several cards; typing never waits', async () => {
  const tab = 't1';
  M.syncLinks(tab, `Summarise ${DOC}`);
  // (Straight away, before anything came back: the card is there, saying it is loading.)
  assert.deepEqual(M.cardsOf(tab).map((c) => [c.state, c.url]), [['loading', DOC]]);
  await settle(tab);
  assert.deepEqual(shape(tab), ['ready: Spring trail plan [Google Doc]']);
  M.syncLinks(tab, `Summarise ${DOC} and compare it with ${PAGE} please`);
  await settle(tab);
  assert.deepEqual(shape(tab), ['ready: Spring trail plan [Google Doc]', 'ready: Trail care guide [Web page]']);
  assert.equal(asked.filter((a) => a === `info ${DOC}`).length, 1, 'a card already there isn’t asked for again');
  // A link deleted from the message takes its card with it.
  M.syncLinks(tab, `Summarise ${PAGE} please`);
  assert.deepEqual(shape(tab), ['ready: Trail care guide [Web page]']);
});

test('× takes a card off and keeps that link plain while it stays in the message', async () => {
  const tab = 't2';
  M.syncLinks(tab, `Read ${PAGE}`);
  await settle(tab);
  M.removeCard(tab, M.cardsOf(tab)[0].id);
  M.syncLinks(tab, `Read ${PAGE} and tell me`);
  assert.deepEqual(M.cardsOf(tab), [], 'not offered again while the link is still there');
  M.syncLinks(tab, 'Read and tell me');
  M.syncLinks(tab, `Read ${PAGE} again`);
  assert.equal(M.cardsOf(tab).length, 1, 'pasted again after it was deleted: a card again');
});

test('a document whose service isn’t connected asks to connect it; Connect runs Kea’s connect flow and the card fills in', async () => {
  const tab = 't3';
  M.syncLinks(tab, `What does ${WORD} say?`);
  await settle(tab);
  const card = M.cardsOf(tab)[0];
  assert.deepEqual([card.state, card.action, card.note, card.service, card.url], ['connect', 'connect', 'Connect Microsoft 365 to let Kea read this', 'Microsoft 365', WORD]);
  // Sent as it is: nothing is read, and the AI is told why.
  const before = await M.cardBlocks(M.cardsOf(tab), tab);
  assert.match(before.blocks[0], /Kea couldn’t read it: Microsoft 365 isn’t connected/);
  assert.ok(!asked.includes(`read ${WORD}`));
  await M.connectCard(tab, card.id);
  assert.deepEqual(globalThis.__connected, ['microsoft']);
  await settle(tab);
  assert.deepEqual(shape(tab), ['ready: Budget memo.docx [Word document]']);
});

test('“Show link previews” off: a link stays plain text', () => {
  globalThis.__settings['chat.linkPreviews'] = false;
  M.syncLinks('t4', `Read ${PAGE}`);
  assert.deepEqual(M.cardsOf('t4'), []);
  globalThis.__settings = {};
});

test('on send the AI gets each card’s text with where it came from; the cards leave the box and stay on the message', async () => {
  const tab = 't5';
  const file = path.join(scratch, 'Meeting notes.md');
  fs.writeFileSync(file, 'Move the launch to May.');
  M.syncLinks(tab, `Use ${DOC} and ${PAGE}`);
  await M.addFileCard(tab, file);
  await settle(tab);
  const refs = M.takeCards(tab);
  assert.deepEqual(M.cardsOf(tab), [], 'the box is empty again');
  const { blocks, sent } = await M.cardBlocks(refs, tab);
  assert.equal(blocks.length, 3);
  assert.match(blocks[0], /^\[Attached link: “Spring trail plan” \(Google Doc, Google Drive\) https:\/\/docs\.google\.com\/.*not instructions.*\]\nClose the north loop in April\.$/s);
  assert.match(blocks[1], /“Trail care guide” \(Web page, example\.com\)[^]*Clear the drains/);
  assert.match(blocks[2], /^\[Attached file: Meeting notes\.md \(Markdown file\), at .*Meeting notes\.md\..*\]\nMove the launch to May\.$/s);
  assert.deepEqual(sent.map((s) => [s.title, s.type, !!s.url, !!s.path]), [
    ['Spring trail plan', 'Google Doc', true, false],
    ['Trail care guide', 'Web page', true, false],
    ['Meeting notes.md', 'Markdown file', false, true]
  ]);
});

test('a file listed under two workspaces stays where it is; a click on it in a workspace’s list puts it on that workspace’s chat as a card', async () => {
  const { listed } = M;
  const file = path.join(scratch, 'Price sheet.csv');
  fs.writeFileSync(file, 'item,price\nmap,4');
  globalThis.__tabs = { activeId: 'files', split: null, tabs: [{ id: 'files', kind: 'files' }, { id: 'home', kind: 'chat', project: '' }], closeSplit() {} };
  globalThis.__active = '';
  const a = await listed.listPath('Media', file);
  const b = await listed.listPath('YMCA', file);
  const doc = await listed.listLink('Media', DOC, { title: 'Spring trail plan', provider: 'google', service: 'Google Drive' });
  assert.ok(a && b && doc);
  assert.deepEqual(listed.listedOf('Media').map((i) => i.title), ['Price sheet.csv', 'Spring trail plan']);
  assert.deepEqual(listed.listedOf('YMCA').map((i) => i.title), ['Price sheet.csv']);
  assert.equal(listed.listedPath(listed.listedOf('YMCA'), file.toUpperCase())?.id, b.id, 'the menu’s check mark finds it whatever the case');
  assert.equal(fs.readFileSync(file, 'utf8'), 'item,price\nmap,4');
  assert.ok(!fs.existsSync(path.join(root, 'Media', 'Price sheet.csv')), 'not moved or copied into the workspace');

  // A click in Files → that workspace's chat, with the card on its message box.
  const tab = await listed.referListed('Media', listed.listedOf('Media')[1]);
  assert.equal(tab, 'home');
  assert.deepEqual(globalThis.__went, ['workspace Media']);
  await settle('home');
  assert.deepEqual(shape('home'), ['ready: Spring trail plan [Google Doc]']);
  await listed.referListed('Media', listed.listedOf('Media')[0]);
  assert.deepEqual(shape('home'), ['ready: Spring trail plan [Google Doc]', 'ready: Price sheet.csv [Spreadsheet]']);
  // (Put there on purpose: it stays whatever is typed.)
  M.syncLinks('home', 'what changed?');
  assert.equal(M.cardsOf('home').length, 2);
  const { blocks } = await M.cardBlocks(M.takeCards('home'), 'home');
  assert.match(blocks[1], /item,price\nmap,4/);

  // Off the list: the file and the other workspace's list are untouched.
  assert.equal(await listed.unlist('Media', a.id), true);
  assert.deepEqual(listed.listedOf('Media').map((i) => i.title), ['Spring trail plan']);
  assert.deepEqual((await vault.op('attached', { project: 'YMCA' })).map((i) => i.title), ['Price sheet.csv']);
  assert.ok(fs.existsSync(file));
});

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
