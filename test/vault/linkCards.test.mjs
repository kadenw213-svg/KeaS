// Link cards, the main process's side (electron/core/vault/linkCards.cjs): what a link is from its address, a card's
// states (loading, ready, connect, problem), the connect prompt when the document's service isn't connected, what
// the AI is given on send (capped), file cards, and each service's reader against a stand-in for its API. And a
// workspace's listed documents: listed without being moved, on several workspaces at once, read live by the AI.
// No Electron, no AI, no network.
//   node --test test/vault/linkCards.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../../electron/core/vault/linkCards.cjs');
const V = require('../../electron/core/vault/index.cjs');

const DOC = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit';
const SHEET = 'https://docs.google.com/spreadsheets/d/1ZyXwVuTsRqPoNmLkJiHgFeDcBa543210/edit#gid=0';
const WORD = 'https://1drv.ms/w/s!AkExampleShare';
const DBX = 'https://www.dropbox.com/scl/fi/abc123/Budget.xlsx?rlkey=k&dl=0';
const PAGE = 'https://example.com/guides/trail-care';

test('what a link is, from its address alone', () => {
  const c = (u) => L.classify(u);
  assert.deepEqual([c(DOC).kind, c(DOC).provider, c(DOC).type, c(DOC).id], ['cloud', 'google', 'Google Doc', '1AbCdEfGhIjKlMnOpQrStUvWxYz012345']);
  assert.equal(c(SHEET).type, 'Google Sheet');
  assert.equal(c('https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit').type, 'Google Slides');
  assert.equal(c('https://docs.google.com/document/u/1/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit').id, '1AbCdEfGhIjKlMnOpQrStUvWxYz012345', 'a second signed-in account’s link');
  assert.equal(c('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view?usp=sharing').type, 'Google Drive file');
  assert.equal(c('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz012345').provider, 'google');
  assert.equal(c('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp').folder, true);
  assert.equal(c('https://docs.google.com/document/d/e/2PACX-1vSabcdefghijklmnopqrstu/pub').kind, 'web', 'a published copy is an ordinary page');
  assert.deepEqual([c(WORD).provider, c(WORD).type], ['microsoft', 'Word document']);
  assert.equal(c('https://contoso.sharepoint.com/:x:/r/sites/team/Shared%20Documents/Q3.xlsx').type, 'Excel workbook');
  assert.equal(c('https://contoso-my.sharepoint.com/:p:/g/personal/a_b/Ed1').type, 'PowerPoint presentation');
  assert.deepEqual([c(DBX).provider, c(DBX).type], ['dropbox', 'Excel workbook']);
  assert.equal(c('https://www.dropbox.com/sh/abc/def').folder, true);
  assert.deepEqual([c(PAGE).kind, c(PAGE).site], ['web', 'example.com']);
  for (const not of ['', 'hello', 'ftp://example.com/a', 'file:///C:/a.txt', 'javascript:alert(1)', 'https://localhost/x']) assert.equal(c(not), null, not);
});

function services({ connected = ['google'], pick = false } = {}) {
  const calls = [];
  const on = new Set(connected);
  const docs = { [DOC]: { title: 'Spring trail plan', type: 'Google Doc', text: 'Close the north loop in April.' }, [WORD]: { title: 'Budget memo.docx', type: 'Word document', text: 'Memo text.' } };
  const adapter = (id) => ({
    connected: () => on.has(id),
    async info(link) {
      calls.push(`info ${id}`);
      if (pick) throw Object.assign(new Error('choose it'), { pick: true });
      if (!docs[link.url]) throw new Error('The account Kea is connected to can’t open this file.');
      return { title: docs[link.url].title, type: docs[link.url].type };
    },
    async read(link) {
      calls.push(`read ${id}`);
      if (!docs[link.url]) throw new Error('The account Kea is connected to can’t open this file.');
      return docs[link.url];
    },
    async grant() {
      calls.push(`grant ${id}`);
      pick = false;
      return true;
    }
  });
  const pages = {
    [PAGE]: '<html><head><title>Trail care guide</title><link rel="icon" href="/fav.png"></head><body><nav><a href="/">Home</a><a href="/a">About</a></nav><main><h1>Trail care</h1><p>Clear the drains before the first heavy rain, and check them again a week later so that water never runs down the tread.</p><p>Cut back brush to a full arm’s reach on both sides of the path every spring.</p></main></body></html>'
  };
  const fetch = async (url) => {
    calls.push(`fetch ${url}`);
    if (url === 'https://example.com/fav.png') return new Response(Buffer.from([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png' } });
    if (url === 'https://example.com/private') return new Response('', { status: 403 });
    if (url === 'https://example.com/report.pdf') return new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } });
    if (pages[url]) return new Response(pages[url], { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    return new Response('', { status: 404 });
  };
  return { calls, connect: (id) => on.add(id), deps: { fetch, providers: { google: adapter('google'), microsoft: adapter('microsoft'), dropbox: adapter('dropbox') } } };
}

test('a card’s states: at once from the address, then filled in; a page gets its title and icon', async () => {
  const s = services();
  const cards = L.create(s.deps);
  const first = await cards.look(DOC);
  assert.deepEqual([first.state, first.kind, first.type, first.service], ['loading', 'cloud', 'Google Doc', 'Google Drive']);
  assert.deepEqual(s.calls, [], 'the first look asks no service and fetches nothing');
  const full = await cards.info(DOC);
  assert.deepEqual([full.state, full.title, full.type], ['ready', 'Spring trail plan', 'Google Doc']);

  const page = await cards.info(PAGE);
  assert.deepEqual([page.state, page.title, page.type, page.site], ['ready', 'Trail care guide', 'Web page', 'example.com']);
  assert.match(page.icon, /^data:image\/png;base64,/);

  assert.deepEqual([(await cards.info('https://example.com/private')).state, (await cards.info('https://example.com/private')).note], ['problem', 'This page needs a sign-in, so Kea couldn’t read it.']);
  assert.equal((await cards.info('https://example.com/nothing')).note, 'There is no page at this address.');
  const pdf = await cards.info('https://example.com/report.pdf');
  assert.deepEqual([pdf.state, pdf.type], ['problem', 'PDF']);
  assert.equal((await cards.info('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp')).state, 'problem', 'a folder link says so');
  assert.equal((await cards.info(SHEET)).state, 'problem', 'a document the connected account can’t open');
});

test('a document whose service isn’t connected: one line and Connect; nothing is read; it fills in once connected', async () => {
  const s = services({ connected: [] });
  const cards = L.create(s.deps);
  for (const [url, service] of [
    [DOC, 'Google Drive'],
    [WORD, 'Microsoft 365'],
    [DBX, 'Dropbox']
  ]) {
    const card = await cards.info(url);
    assert.deepEqual([card.state, card.action, card.note], ['connect', 'connect', `Connect ${service} to let Kea read this`], url);
    assert.equal(card.url, url, 'the card still shows the link');
  }
  const r = await cards.read(DOC);
  assert.deepEqual([r.ok, r.why], [false, 'Google Drive isn’t connected, so Kea couldn’t read it.']);
  assert.deepEqual(s.calls, [], 'no service was asked and nothing fetched while it isn’t connected');
  s.connect('google');
  assert.deepEqual([(await cards.info(DOC)).state, (await cards.info(DOC)).title], ['ready', 'Spring trail plan']);
  assert.equal((await cards.info(WORD)).state, 'connect', 'another service still isn’t');

  // (This copy of Kea can't connect the service at all: said plainly, with no button.)
  const none = L.create({ providers: { google: { connected: () => false, canConnect: () => false } } });
  assert.deepEqual([(await none.info(DOC)).state, (await none.info(DOC)).action], ['problem', undefined]);
});

test('Google lets Kea open only files the person chose: the card asks them to choose it, then fills in', async () => {
  const s = services({ pick: true });
  const cards = L.create(s.deps);
  const card = await cards.info(DOC);
  assert.deepEqual([card.state, card.action], ['connect', 'pick']);
  assert.equal(await cards.grant(DOC), true);
  assert.equal((await cards.info(DOC)).state, 'ready');
});

test('what the AI is given on send: the text, capped, with where it came from; a page is fetched once', async () => {
  const s = services();
  const cards = L.create({ ...s.deps, max: () => 2000 });
  await cards.info(PAGE);
  const r = await cards.read(PAGE);
  assert.equal(r.ok, true);
  assert.deepEqual([r.title, r.type, r.site, r.cut], ['Trail care guide', 'Web page', 'example.com', false]);
  assert.match(r.text, /Clear the drains/);
  assert.doesNotMatch(r.text, /About/, 'the page’s menu isn’t its content');
  assert.equal(s.calls.filter((c) => c === `fetch ${PAGE}`).length, 1, 'the card’s fetch serves the send too');

  const doc = await cards.read(DOC);
  assert.deepEqual([doc.ok, doc.title, doc.site, doc.text], [true, 'Spring trail plan', 'Google Drive', 'Close the north loop in April.']);

  const long = L.create({ providers: { google: { connected: () => true, info: async () => ({ title: 'Long' }), read: async () => ({ title: 'Long', text: 'word '.repeat(5000) }) } }, max: () => 2000 });
  const cut = await long.read(DOC);
  assert.equal(cut.cut, true);
  assert.ok(cut.text.length < 2100 && /The rest is left out: it is 24,999 characters long/.test(cut.text));
  assert.deepEqual(await cards.read('nope'), { ok: false, why: 'That isn’t a link.' });
});

test('file cards: a file on this PC by name and type, its words when Kea can read the type; a Drive shortcut is its document', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-linkcards-'));
  try {
    const cards = L.create({});
    const notes = path.join(dir, 'Meeting notes.md');
    fs.writeFileSync(notes, '# Notes\nMove the launch to May.');
    assert.deepEqual(cards.file(notes), { path: notes, title: 'Meeting notes.md', type: 'Markdown file', state: 'ready' });
    assert.deepEqual([cards.fileText(notes).ok, cards.fileText(notes).text], [true, '# Notes\nMove the launch to May.']);
    const pic = path.join(dir, 'photo.png');
    fs.writeFileSync(pic, Buffer.from([1, 2, 3]));
    assert.deepEqual([cards.file(pic).type, cards.fileText(pic).text], ['Picture', ''], 'a type Kea can’t read as text goes by its path');
    assert.equal(cards.file(dir).type, 'Folder');
    assert.deepEqual([cards.file(path.join(dir, 'gone.docx')).state, cards.file(path.join(dir, 'gone.docx')).note], ['problem', 'Kea can’t find this file.']);
    const gdoc = path.join(dir, 'Plan.gdoc');
    fs.writeFileSync(gdoc, JSON.stringify({ doc_id: '1AbCdEfGhIjKlMnOpQrStUvWxYz012345' }));
    assert.deepEqual([cards.file(gdoc).title, cards.file(gdoc).type, cards.file(gdoc).link], ['Plan', 'Google Doc', DOC]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Google Drive’s reader: a Doc as text, a Sheet as CSV, an uploaded Word file by its words; no access → choose it', async () => {
  const asked = [];
  let picker = false;
  const docx = require('../../electron/core/tools/builtin/docText.cjs');
  const G = {
    status: () => ({ configured: true, signedIn: true, picker }),
    _drive: { noAccess: (e) => e && (e.status === 404 || e.status === 403) },
    async api(p, _init, raw) {
      asked.push(p.split('?')[0] + (/alt=media/.test(p) ? '?alt=media' : /mimeType=([^&]+)/.test(p) ? `?${decodeURIComponent(/mimeType=([^&]+)/.exec(p)[1])}` : ''));
      if (p.startsWith('/files/doc1/export')) return new Response('The plan, in words.');
      if (p.startsWith('/files/sheet1/export')) return new Response('a,b\n1,2');
      if (p.startsWith('/files/txt1?alt=media')) return new Response('plain words');
      if (p.startsWith('/files/doc1')) return { id: 'doc1', name: 'Plan', mimeType: 'application/vnd.google-apps.document' };
      if (p.startsWith('/files/sheet1')) return { id: 'sheet1', name: 'Numbers', mimeType: 'application/vnd.google-apps.spreadsheet' };
      if (p.startsWith('/files/txt1')) return { id: 'txt1', name: 'readme.txt', mimeType: 'text/plain', size: '11' };
      if (p.startsWith('/files/pdf1')) return { id: 'pdf1', name: 'scan.pdf', mimeType: 'application/pdf', size: '900' };
      throw Object.assign(new Error('File not found'), { status: 404 });
    },
    pickFiles: async ({ fileIds }) => fileIds.map((id) => ({ id }))
  };
  const g = L.googleAdapter(G);
  assert.equal(g.connected(), true);
  assert.deepEqual(await g.info({ id: 'doc1' }), { title: 'Plan', type: 'Google Doc' });
  assert.deepEqual(await g.read({ id: 'doc1' }), { title: 'Plan', type: 'Google Doc', text: 'The plan, in words.' });
  assert.deepEqual(await g.read({ id: 'sheet1' }), { title: 'Numbers', type: 'Google Sheet', text: 'a,b\n1,2' });
  assert.ok(asked.includes('/files/sheet1/export?text/csv'));
  assert.equal((await g.read({ id: 'txt1' })).text, 'plain words');
  await assert.rejects(g.read({ id: 'pdf1' }), /can’t read a PDF from a link yet/);
  await assert.rejects(g.info({ id: 'nope' }), (e) => !e.pick && /can’t open this file/.test(e.message));
  picker = true;
  await assert.rejects(g.info({ id: 'nope' }), (e) => e.pick === true);
  assert.equal(await g.grant({ id: 'nope' }), true);
  assert.ok(docx.readable('docx') && !docx.readable('pdf'));
});

test('Microsoft 365 and Dropbox readers go through the person’s connection, to the service’s own hosts only', async () => {
  const sent = [];
  const C = {
    readAccount: (id) => (id === 'microsoft' ? 'Microsoft 365' : 'Dropbox'),
    failure: async (_id, res, what) => new Error(`${what} (${res.status}).`),
    _test: { hooks: { fetch: async (url) => (sent.push(`plain ${url}`), new Response('Memo words')) }, headerJson: (o) => JSON.stringify(o) },
    async send(id, account, url, init = {}) {
      sent.push(`${id} ${account} ${url}`);
      if (url.includes('/shares/')) return url.includes(Buffer.from(WORD).toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-')) ? Response.json({ name: 'Memo.txt', '@microsoft.graph.downloadUrl': 'https://public.dm.files.1drv.com/x' }) : new Response('', { status: 404 });
      if (url.endsWith('get_shared_link_metadata')) return JSON.parse(init.body).url === DBX ? Response.json({ '.tag': 'file', name: 'Budget.csv' }) : new Response('', { status: 409 });
      if (url.endsWith('get_shared_link_file')) return new Response('a,b\n3,4');
      return new Response('', { status: 500 });
    }
  };
  const m = L.microsoftAdapter(C);
  assert.equal(m.connected(), true);
  assert.deepEqual(await m.info({ url: WORD }), { title: 'Memo.txt', type: 'Text file' });
  assert.deepEqual(await m.read({ url: WORD }), { title: 'Memo.txt', type: 'Text file', text: 'Memo words' });
  await assert.rejects(m.info({ url: 'https://1drv.ms/w/s!Other' }), /can’t open this file/);
  const d = L.dropboxAdapter(C);
  assert.deepEqual(await d.read({ url: DBX }), { title: 'Budget.csv', type: 'Spreadsheet', text: 'a,b\n3,4' });
  await assert.rejects(d.info({ url: 'https://www.dropbox.com/s/zzz/x.docx' }), /can’t open this link/);
  assert.ok(sent.filter((s) => /^(microsoft|dropbox) /.test(s)).every((s) => /https:\/\/(graph\.microsoft\.com|api\.dropboxapi\.com|content\.dropboxapi\.com)\//.test(s)), 'the token goes only to the service');
  assert.equal(L.microsoftAdapter({ ...C, readAccount: () => '' }).connected(), false);
});

test('the stand-ins a development copy’s walk uses read nothing from the network', async () => {
  const cards = L.create(L.standinDeps({ connected: ['google'], docs: { [DOC]: { title: 'Plan', type: 'Google Doc', text: 'words' } }, pages: { [PAGE]: { title: 'Guide', text: 'A long enough paragraph of page text to count as the content of this page for the reader.' } } }));
  assert.equal((await cards.info(DOC)).title, 'Plan');
  assert.equal((await cards.info(WORD)).state, 'connect');
  assert.equal((await cards.info(PAGE)).title, 'Guide');
  assert.match((await cards.read(PAGE)).text, /long enough paragraph/);
});

// ---------- A workspace's listed documents ----------
function vaultIn(readListed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-listed-'));
  const root = path.join(dir, 'spaces');
  for (const name of ['Media', 'YMCA']) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, name, '.kea-space.json'), JSON.stringify({ name }));
    fs.writeFileSync(path.join(root, name, '.kea-project.json'), JSON.stringify({ name, kind: 'personal', exclude: [] }));
  }
  fs.mkdirSync(path.join(dir, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Desktop'), { recursive: true });
  const v = V.open({ root, profile: path.join(dir, 'profile'), active: () => '', readListed });
  return { dir, root, v, close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('listing a document under a workspace doesn’t move it; one document can be on several lists; unlisting leaves it alone', async () => {
  const s = vaultIn();
  try {
    const file = path.join(s.dir, 'Desktop', 'Price sheet.xlsx');
    fs.writeFileSync(file, 'the sheet');
    const before = fs.statSync(file);
    const a = await s.v.op('attach', { project: 'Media', kind: 'file', ref: { path: file } });
    const b = await s.v.op('attach', { project: 'YMCA', kind: 'file', ref: { path: file } });
    const doc = await s.v.op('attach', { project: 'Media', kind: 'cloud', ref: { provider: 'google', url: DOC }, title: 'Spring trail plan', where: 'Google Drive' });
    assert.equal(a.path, file, 'the list holds where the file is');
    assert.deepEqual((await s.v.op('attached', { project: 'Media' })).map((i) => i.title), ['Price sheet.xlsx', 'Spring trail plan']);
    assert.deepEqual((await s.v.op('attached', { project: 'YMCA' })).map((i) => i.title), ['Price sheet.xlsx']);
    // The file is where it was, as it was; nothing was copied into either workspace.
    const after = fs.statSync(file);
    assert.deepEqual([fs.readFileSync(file, 'utf8'), after.mtimeMs, after.size], ['the sheet', before.mtimeMs, before.size]);
    for (const ws of ['Media', 'YMCA']) assert.deepEqual(fs.readdirSync(path.join(s.root, ws)).filter((n) => !n.startsWith('.')), [], `${ws} holds no copy`);
    // The list is kept with the workspace's own data, so it syncs with it.
    assert.ok(fs.existsSync(path.join(s.root, 'Media', '.kea-vault', 'attached.json')));
    assert.equal((await s.v.op('attach', { project: 'Media', kind: 'file', ref: { path: file } })).id, a.id, 'listed twice is one entry');
    // Off one list: the other list and the file are untouched.
    assert.equal(await s.v.op('detach', { project: 'Media', id: a.id }), true);
    assert.deepEqual((await s.v.op('attached', { project: 'Media' })).map((i) => i.id), [doc.id]);
    assert.deepEqual((await s.v.op('attached', { project: 'YMCA' })).map((i) => i.id), [b.id]);
    assert.equal(fs.readFileSync(file, 'utf8'), 'the sheet');
  } finally {
    s.close();
  }
});

test('the AI sees a workspace’s listed titles, and gets a listed link’s text only when it asks for that one', async () => {
  const reads = [];
  const cards = L.create(services().deps);
  const s = vaultIn(async (item, chat) => {
    reads.push(`${item.title} for ${chat}`);
    const r = await cards.read(item.ref.url);
    return r.ok ? { title: r.title, text: r.text } : { title: item.title, text: '', why: r.why };
  });
  try {
    const doc = await s.v.op('attach', { project: 'Media', kind: 'cloud', ref: { provider: 'google', url: DOC }, title: 'Spring trail plan', where: 'Google Drive' });
    const other = await s.v.op('attach', { project: 'Media', kind: 'cloud', ref: { provider: 'google', url: SHEET }, title: 'Numbers', where: 'Google Drive' });
    const prompt = (await s.v.op('prompt', { project: 'Media' })).text;
    assert.match(prompt, new RegExp(`Spring trail plan \\(attached:${doc.id}\\)`));
    assert.doesNotMatch(prompt, /Close the north loop/, 'titles only: no content until it is asked for');
    assert.deepEqual(reads, []);
    const read = s.v.tools.find((t) => t.id === 'vault_read');
    const out = await read.run({ note: `attached:${doc.id}`, project: 'Media' }, { scope: {}, chat: 'tab-1' });
    assert.match(out, /Spring trail plan \(Google Drive\)\n\nClose the north loop in April\./);
    assert.deepEqual(reads, ['Spring trail plan for tab-1']);
    assert.match(await read.run({ note: `attached:${other.id}`, project: 'Media' }, { scope: {}, chat: 'tab-1' }), /Kea couldn’t read Numbers: .*can’t open this file/);
  } finally {
    s.close();
  }
});
