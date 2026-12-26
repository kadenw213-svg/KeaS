// Google Apps Script through Google's Apps Script API (electron/core/connect/googleScript.cjs and the two script
// tools in tools/builtin/google.cjs), and which Google file a link or a Drive-for-desktop shortcut is
// (connect/googleRef.cjs), with a stand-in HTTP server for Google (no real Google calls):
//   - a script project read whole (code and manifest); exact edits, whole files and removals sent in one call, the
//     old code kept as a version first; what can't be done said plainly with nothing sent;
//   - the Apps Script permission asked once, the first time a script tool runs, and never with no one there;
//   - "User has not enabled the Apps Script API": the person's settings page opened, one plain line;
//   - a sheet's own script: not found from the sheet the first time (Google has no such lookup), known afterwards;
//   - a link, an id or a .gsheet/.gform shortcut on this PC all reach the same file.
//   node --test test/connect/googleScript.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../../electron/core/connect/googleScript.cjs');
const R = require('../../electron/core/connect/googleRef.cjs');
const B = require('../../electron/core/tools/builtin/biz.cjs');
const G = require('../../electron/core/tools/builtin/google.cjs');

// ---------- Google, stood in ----------
const SCRIPT_ID = 'script_1234567890abcdefghij';
const SHEET_ID = 'sheet_1234567890abcdefghij';
const FORM_ID = 'form_1234567890abcdefghijk';
const CODE = 'function onFormSubmit(e) {\n  var name = e.namedValues["Name"][0];\n  update(name);\n}\n\nfunction update(name) {\n  // TODO\n}\n';
let server;
let base;
let state;
const fresh = () => ({
  calls: [],
  userOff: false,
  apiOff: false,
  versions: 0,
  made: 0,
  projects: {
    [SCRIPT_ID]: {
      title: 'Coverage',
      parentId: SHEET_ID,
      files: [
        { name: 'appsscript', type: 'JSON', source: '{"timeZone":"America/Denver","runtimeVersion":"V8"}' },
        { name: 'Code', type: 'SERVER_JS', source: CODE }
      ]
    }
  }
});
const ok = (json) => ({ status: 200, json });
const fail = (status, message) => ({ status, json: { error: { code: status, message } } });
function answer(req, body) {
  const u = new URL(req.url, 'http://x');
  if (state.apiOff) return fail(403, 'Apps Script API has not been used in project 123 before or it is disabled.');
  if (state.userOff) return fail(403, 'User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings then retry.');
  let m;
  if (u.pathname === '/v1/projects' && req.method === 'POST') {
    const id = `made_${++state.made}_1234567890abcdefgh`;
    state.projects[id] = { title: body.title, parentId: body.parentId || '', files: [{ name: 'appsscript', type: 'JSON', source: '{}' }, { name: 'Code', type: 'SERVER_JS', source: 'function myFunction() {\n}\n' }] };
    return ok({ scriptId: id, title: body.title, parentId: body.parentId });
  }
  if ((m = /^\/v1\/projects\/([\w-]+)(\/content|\/versions)?$/.exec(u.pathname))) {
    const p = state.projects[m[1]];
    if (!p) return fail(404, 'Requested entity was not found.');
    if (!m[2]) return ok({ scriptId: m[1], title: p.title, ...(p.parentId ? { parentId: p.parentId } : {}) });
    if (m[2] === '/versions') return ok({ scriptId: m[1], versionNumber: ++state.versions, description: body.description });
    if (req.method === 'GET') return ok({ scriptId: m[1], files: p.files });
    if (!body.files.some((f) => f.name === 'appsscript' && f.type === 'JSON')) return fail(400, 'Project is missing required manifest file.');
    p.files = body.files;
    return ok({ scriptId: m[1], files: p.files });
  }
  return fail(404, `unexpected ${u.pathname}`);
}
before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      state.calls.push({ method: req.method, path: decodeURIComponent(new URL(req.url, 'http://x').pathname), body });
      const a = answer(req, body);
      res.writeHead(a.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(a.json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
/** Kea's Google connection (connect/google.cjs api) against the stand-in: the same errors, Google's message and status. */
async function fetchJson(url, init = {}) {
  const res = await fetch(url.replace(/^https:\/\/script\.googleapis\.com/, base), init);
  const j = await res.json();
  if (!res.ok) throw Object.assign(new Error(j.error?.message || `Google error ${res.status}`), { status: res.status });
  return j;
}
const start = () => (state = fresh());
const now = () => new Date('2026-12-26T15:04:00Z');

// ---------- The service ----------
test('a script’s id from its id or its editor’s link, and from nothing else', () => {
  assert.equal(S.scriptIdOf(SCRIPT_ID), SCRIPT_ID);
  assert.equal(S.scriptIdOf(`https://script.google.com/u/0/home/projects/${SCRIPT_ID}/edit`), SCRIPT_ID);
  assert.equal(S.scriptIdOf(`https://script.google.com/d/${SCRIPT_ID}/edit?usp=sharing`), SCRIPT_ID);
  assert.equal(S.scriptIdOf(`https://script.google.com.evil.example/projects/${SCRIPT_ID}/edit`), '');
  assert.equal(S.scriptIdOf(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`), '', 'a sheet’s link is not its script');
  assert.equal(S.scriptIdOf('Coverage'), '');
});

test('a script is read whole: its title, the file it is bound to, every file’s code and the manifest', async () => {
  start();
  const p = await S.scriptRead(fetchJson, { script: SCRIPT_ID });
  assert.deepEqual({ id: p.id, title: p.title, parentId: p.parentId, files: p.files.map((f) => `${f.name}:${f.type}`) }, { id: SCRIPT_ID, title: 'Coverage', parentId: SHEET_ID, files: ['appsscript:JSON', 'Code:SERVER_JS'] });
  const text = S.scriptText(p);
  assert.match(text, new RegExp(`^Apps Script project “Coverage” \\(script id ${SCRIPT_ID}\\), bound to the Google file with id ${SHEET_ID}`));
  assert.match(text, /Files: appsscript\.json, Code\.gs/);
  assert.match(text, /===== Code\.gs =====\nfunction onFormSubmit/);
  assert.deepEqual(state.calls.map((c) => `${c.method} ${c.path}`), [`GET /v1/projects/${SCRIPT_ID}`, `GET /v1/projects/${SCRIPT_ID}/content`]);
});

test('an exact edit, a new file and a rewrite go in one call; the old code is kept as a version first; the rest stays', async () => {
  start();
  const r = await S.scriptUpdate(fetchJson, { script: SCRIPT_ID, edits: [{ file: 'Code.gs', find: '  // TODO\n', replace: '  SpreadsheetApp.getActive().toast(name);\n' }], files: [{ name: 'Names.gs', source: 'function clean(n) { return n.trim(); }\n' }] }, now);
  assert.deepEqual(r.done, ['added Names.gs', 'edited Code.gs']);
  assert.deepEqual(r.files, ['appsscript.json', 'Code.gs', 'Names.gs']);
  assert.equal(r.version, 1);
  const calls = state.calls.map((c) => `${c.method} ${c.path}`);
  assert.deepEqual(calls.slice(2), [`POST /v1/projects/${SCRIPT_ID}/versions`, `PUT /v1/projects/${SCRIPT_ID}/content`], 'the version before the change, then one PUT');
  assert.equal(state.calls[2].body.description, 'Before Kea’s change, 2026-12-26 15:04');
  const put = state.calls[3].body.files;
  assert.equal(put.find((f) => f.name === 'appsscript').source, '{"timeZone":"America/Denver","runtimeVersion":"V8"}', 'the manifest goes back untouched');
  assert.match(put.find((f) => f.name === 'Code').source, /toast\(name\)/);
  assert.equal(put.find((f) => f.name === 'Names').type, 'SERVER_JS');
});

test('what can’t be done is said plainly, and nothing is sent', async () => {
  const files = fresh().projects[SCRIPT_ID].files;
  const { plan } = S._test;
  assert.throws(() => plan(files, { edits: [{ file: 'Code.gs', find: 'not there', replace: 'x' }] }), /isn’t in Code\.gs.*read the script again.*Nothing was changed/s);
  assert.throws(() => plan(files, { edits: [{ file: 'Code.gs', find: 'name', replace: 'x' }] }), /is in Code\.gs \d+ times.*take more of the lines around it/s);
  assert.throws(() => plan(files, { edits: [{ file: 'Other.gs', find: 'a', replace: 'b' }] }), /has no file “Other\.gs”\. Its files: appsscript\.json, Code\.gs/);
  assert.throws(() => plan(files, { remove: ['appsscript.json'] }), /manifest \(appsscript\.json\) can’t be removed/);
  assert.throws(() => plan(files, { files: [{ name: 'appsscript.json', source: '{broken' }] }), /must be valid JSON/);
  assert.throws(() => plan(files, { files: [{ name: 'Code.gs' }] }), /needs its `source`/);
  assert.deepEqual(plan(files, { files: [{ name: 'Sidebar.html', source: '<b>hi</b>' }], remove: ['Code'] }).files.map((f) => `${f.name}:${f.type}`), ['appsscript:JSON', 'Sidebar:HTML']);
  // (A dollar sign in the new code is code, not a replacement pattern.)
  assert.match(plan(files, { edits: [{ file: 'Code', find: '  // TODO\n', replace: '  var cost = "$&$1";\n' }] }).files[1].source, /var cost = "\$&\$1";/);
  start();
  await assert.rejects(S.scriptUpdate(fetchJson, { script: SCRIPT_ID, edits: [{ file: 'Code.gs', find: 'not there', replace: 'x' }] }), /Nothing was changed/);
  await assert.rejects(S.scriptUpdate(fetchJson, { script: SCRIPT_ID, files: [{ name: 'Code.gs', source: CODE }] }), /Nothing to change/);
  assert.equal(state.calls.filter((c) => c.method !== 'GET').length, 0, 'no version, no write');
});

test('Google’s refusals in words the person can act on', async () => {
  start();
  state.userOff = true;
  await assert.rejects(S.scriptRead(fetchJson, { script: SCRIPT_ID }), (e) => e.code === 'USER_OFF' && /isn’t switched on for the person’s Google account yet.*script\.google\.com\/home\/usersettings.*make this call again/s.test(e.message));
  start();
  state.apiOff = true;
  await assert.rejects(S.scriptRead(fetchJson, { script: SCRIPT_ID }), (e) => e.code === 'API_OFF' && /For Kea’s owner: turn on the Apps Script API/.test(e.message));
  start();
  await assert.rejects(S.scriptRead(fetchJson, { script: 'nothere_1234567890abcdefgh' }), /no script with that id/);
  await assert.rejects(S.scriptRead(fetchJson, { script: 'Coverage' }), /Give the script’s id or the link of its editor tab/);
});

// ---------- The tools ----------
/** The Google tools over the stand-in. What Kea's Google connection would answer is counted here. */
function tools({ scope = false, files = [], pick = async () => [], readFile = async () => Promise.reject(Object.assign(new Error('EINVAL: invalid argument, read'), { code: 'EINVAL' })) } = {}) {
  const seen = { consents: [], opened: [], picks: [], searches: [], exports: [], known: {} };
  let has = scope;
  G._test.setDeps({
    google: () => ({
      status: () => ({ signedIn: true, picker: true }),
      hasScope: (...s) => has && s.includes(S.SCOPE),
      addScopes: async (s) => (seen.consents.push(s), (has = true)),
      pickFiles: async (o) => (seen.picks.push(o), pick(o)),
      api: async (url) => (seen.searches.push(decodeURIComponent(url).replace(/\+/g, ' ')), { files }),
      exportText: async (id) => (seen.exports.push(id), { name: 'January 2027 Schedule', text: 'Day,Name\nMon,Lee S.' })
    }),
    biz: () => ({ ...B, googleJson: fetchJson }),
    contacts: () => ({ connected: () => false }),
    openExternal: async (url) => void seen.opened.push(url),
    readFile,
    scripts: () => ({ of: (c) => seen.known[c] || [], note: (c, id, title) => (seen.known[c] = [{ id, title }, ...(seen.known[c] || []).filter((x) => x.id !== id)]) })
  });
  return { byId: Object.fromEntries(G.records().map((t) => [t.id, t])), seen };
}
const here = { chat: 'c1', person: () => true, approve: async () => assert.fail('no question is asked') };
const away = { chat: 'job:j1', person: () => false, approve: async () => assert.fail('no question is asked') };

test('the script tools are Google’s own service: reading is a read, a change a connected service’s change; the browser hand-off is gone', () => {
  start();
  const { byId } = tools();
  assert.equal(byId.google_apps_script_read.effect, 'read');
  assert.equal(byId.google_apps_script_update.effect, 'write-external');
  assert.equal(byId.google_apps_script_open, undefined);
  assert.match(byId.google_apps_script_update.description, /never a browser, and never by handing the person code to paste/);
});

test('the Apps Script permission is asked once, the first time a script tool runs, and never with no one there', async () => {
  start();
  let t = tools();
  const out = await t.byId.google_apps_script_read.run({ script: SCRIPT_ID }, here);
  assert.match(out, /^<page-content source="Google Apps Script: Coverage">/);
  assert.match(out, /===== Code\.gs =====/);
  assert.deepEqual(t.seen.consents, [[S.SCOPE]]);
  await t.byId.google_apps_script_update.run({ script: SCRIPT_ID, edits: [{ file: 'Code.gs', find: '// TODO', replace: 'clean(name);' }] }, here);
  assert.equal(t.seen.consents.length, 1, 'not asked again for the change');
  // (Someone who never uses a script tool is never asked: the other Google tools don't touch it.)
  t = tools();
  await t.byId.drive_read.run({ file: SHEET_ID }, here);
  assert.equal(t.seen.consents.length, 0);
  // No one there: no consent page, a plain line.
  start();
  t = tools();
  await assert.rejects(t.byId.google_apps_script_read.run({ script: SCRIPT_ID }, away), /needs the person’s permission for Apps Script.*no one is here/s);
  await assert.rejects(t.byId.google_apps_script_read.run({ script: SCRIPT_ID }, { chat: '' }), /no one is here/);
  assert.equal(t.seen.consents.length + t.seen.opened.length + state.calls.length, 0);
});

test('“User has not enabled the Apps Script API”: their settings page is opened and the AI is given one plain line; done, the same call works', async () => {
  start();
  state.userOff = true;
  const t = tools({ scope: true });
  await assert.rejects(t.byId.google_apps_script_read.run({ script: SCRIPT_ID }, here), /isn’t switched on for the person’s Google account yet\. Kea opened https:\/\/script\.google\.com\/home\/usersettings for them: tell them, in one line/);
  assert.deepEqual(t.seen.opened, ['https://script.google.com/home/usersettings']);
  state.userOff = false;
  assert.match(await t.byId.google_apps_script_read.run({ script: SCRIPT_ID }, here), /function onFormSubmit/);
  // (With no one there the page isn't opened.)
  state.userOff = true;
  t.seen.opened.length = 0;
  await assert.rejects(t.byId.google_apps_script_read.run({ script: SCRIPT_ID }, away), /they switch on “Google Apps Script API” at https:\/\/script\.google\.com\/home\/usersettings\. No one is here/);
  assert.equal(t.seen.opened.length, 0);
});

test('a sheet’s own script: Google has no lookup from the file, so the first time its link is asked for; afterwards the sheet is enough', async () => {
  start();
  const t = tools({ scope: true });
  const sheet = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`;
  await assert.rejects(t.byId.google_apps_script_read.run({ container: sheet }, here), /doesn’t know this file’s script yet, and Google gives no way to look a script up from its file\. Kea opened the file in the person’s browser.*Extensions → Apps Script.*paste the address of the tab/s);
  assert.deepEqual(t.seen.opened, [`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`]);
  assert.equal(state.calls.length, 0, 'nothing is guessed at Google');
  // The person pastes the editor's link: read, and the pair is remembered (projects.get answers its parentId).
  await t.byId.google_apps_script_read.run({ script: `https://script.google.com/u/0/home/projects/${SCRIPT_ID}/edit` }, here);
  assert.deepEqual(t.seen.known[SHEET_ID], [{ id: SCRIPT_ID, title: 'Coverage' }]);
  // From now on the sheet names its script, for reading and for changing.
  assert.match(await t.byId.google_apps_script_read.run({ container: sheet }, here), /script id script_1234567890abcdefghij/);
  const out = await t.byId.google_apps_script_update.run({ container: SHEET_ID, edits: [{ file: 'Code.gs', find: '  // TODO\n', replace: '  clean(name);\n' }] }, here);
  assert.match(out, /^Changed the script “Coverage” \(script id script_1234567890abcdefghij\): edited Code\.gs\. Its files now: appsscript\.json, Code\.gs\. What it held before is version 1 in the script editor’s Project history\./);
  assert.match(state.projects[SCRIPT_ID].files[1].source, /clean\(name\);/);
  assert.equal(t.seen.opened.length, 1, 'no browser after the first time');
});

test('a file with no script yet gets a new one, with its code, in one call', async () => {
  start();
  const t = tools({ scope: true });
  const out = await t.byId.google_apps_script_update.run({ container: `https://docs.google.com/forms/d/${FORM_ID}/edit`, create: true, title: 'Coverage requests', files: [{ name: 'Code.gs', source: 'function onFormSubmit(e) {}\n' }] }, here);
  assert.match(out, /^Made the script “Coverage requests” \(script id made_1_1234567890abcdefgh\) on that file\. Changed the script/);
  assert.equal(state.calls[0].body.parentId, FORM_ID);
  assert.equal(state.projects.made_1_1234567890abcdefgh.files.find((f) => f.name === 'Code').source, 'function onFormSubmit(e) {}\n');
  assert.deepEqual(t.seen.known[FORM_ID], [{ id: 'made_1_1234567890abcdefgh', title: 'Coverage requests' }]);
});

// ---------- Which file a link or a shortcut is ----------
test('a pasted Google link names its file and its kind; a folder, an answer link and another site name none', () => {
  const is = (url, want) => assert.deepEqual(R.fromUrl(url), want, url);
  is(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=0#gid=0`, { id: SHEET_ID, kind: 'sheet' });
  is(`https://docs.google.com/spreadsheets/u/1/d/${SHEET_ID}/edit`, { id: SHEET_ID, kind: 'sheet' });
  is(`https://docs.google.com/document/d/${SHEET_ID}/edit`, { id: SHEET_ID, kind: 'doc' });
  is(`https://docs.google.com/presentation/d/${SHEET_ID}/edit`, { id: SHEET_ID, kind: 'slides' });
  is(`https://docs.google.com/forms/d/${FORM_ID}/edit`, { id: FORM_ID, kind: 'form' });
  is(`https://drive.google.com/file/d/${SHEET_ID}/view?usp=sharing`, { id: SHEET_ID, kind: 'file' });
  is(`https://drive.google.com/open?id=${SHEET_ID}`, { id: SHEET_ID, kind: 'file' });
  is(`https://script.google.com/home/projects/${SCRIPT_ID}/edit`, { id: SCRIPT_ID, kind: 'script' });
  is('https://docs.google.com/forms/d/e/1FAIpQLSabcdefghijklmnop/viewform', null);
  is('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp', null);
  is(`https://docs.google.com.evil.example/spreadsheets/d/${SHEET_ID}/edit`, null);
  is('G:\\My Drive\\January 2027 Schedule.gsheet', null);
});

test('a Drive-for-desktop shortcut: its id when the file can be read, in either format Drive has written', () => {
  assert.equal(R.idInShortcut(`{"": "WARNING! DO NOT EDIT THIS FILE! ANY CHANGES MADE WILL BE LOST!", "doc_id": "${SHEET_ID}", "resource_key": "", "email": "me@example.com"}`), SHEET_ID);
  assert.equal(R.idInShortcut(`{"url": "https://docs.google.com/open?id=${SHEET_ID}", "email": "me@example.com", "resource_id": "spreadsheet:${SHEET_ID}"}`), SHEET_ID);
  assert.equal(R.idInShortcut(`{"url": "https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit"}`), SHEET_ID);
  assert.equal(R.idInShortcut('not json'), '');
  assert.equal(R.idInShortcut('{"doc_id": "../etc"}'), '');
  assert.equal(R.isShortcut('G:\\My Drive\\January 2027 Schedule.gsheet'), true);
  assert.equal(R.isShortcut('G:/My Drive/Availability.gform'), true);
  assert.equal(R.isShortcut('January 2027 Schedule.gsheet'), false, 'a bare name is not a place on this PC');
  assert.equal(R.isShortcut('C:\\notes\\plan.docx'), false);
  assert.equal(R.kindOfExt('x\\a.gform'), 'form');
});

const SHORTCUT = 'G:\\My Drive\\January 2027 Schedule.gsheet';
test('the owner’s attachment: a .gsheet Drive won’t hand over is found by its name, and read from Google', async () => {
  start();
  const t = tools({ files: [{ id: SHEET_ID, name: 'January 2027 Schedule', mimeType: 'application/vnd.google-apps.spreadsheet' }] });
  const out = await t.byId.drive_read.run({ file: SHORTCUT }, here);
  assert.match(out, /^<page-content source="Google Drive: January 2027 Schedule">\nFile id sheet_1234567890abcdefghij \(a sheet: this is its first tab as CSV; google_sheet_range_read reads any tab or range of it\)\nDay,Name/);
  assert.match(t.seen.searches[0], /name = 'January 2027 Schedule' and mimeType = 'application\/vnd\.google-apps\.spreadsheet' and trashed = false/);
  assert.deepEqual(t.seen.exports, [SHEET_ID]);
  assert.equal(t.seen.picks.length, 0, 'found among the files Kea can open: no window');
});

test('a shortcut Kea can’t find by name: Google’s window opens searching for it, with no question; unattended, a plain line', async () => {
  start();
  let t = tools({ pick: async () => [{ id: SHEET_ID, name: 'January 2027 Schedule', mimeType: 'application/vnd.google-apps.spreadsheet' }] });
  await t.byId.drive_read.run({ file: SHORTCUT }, here);
  assert.deepEqual(t.seen.picks, [{ mimeTypes: ['application/vnd.google-apps.spreadsheet'], fileIds: [], multi: false, query: 'January 2027 Schedule', title: 'Choose “January 2027 Schedule” for Kea' }]);
  assert.deepEqual(t.seen.exports, [SHEET_ID]);
  t = tools();
  await assert.rejects(t.byId.drive_read.run({ file: SHORTCUT }, away), /can’t open the Google sheet “January 2027 Schedule” yet.*no one is here to do that now/s);
  assert.equal(t.seen.picks.length, 0);
  // Two files of that name: the person says which, in the window.
  t = tools({ files: [{ id: 'a_1234567890', name: 'January 2027 Schedule' }, { id: 'b_1234567890', name: 'January 2027 Schedule' }], pick: async () => [{ id: 'b_1234567890', name: 'January 2027 Schedule' }] });
  await t.byId.drive_read.run({ file: SHORTCUT }, here);
  assert.deepEqual(t.seen.exports, ['b_1234567890']);
  // A shortcut that can be read needs neither.
  t = tools({ readFile: async () => `{"doc_id": "${SHEET_ID}", "email": "me@example.com"}` });
  await t.byId.google_sheet_range_read.run({ sheet: SHORTCUT, range: 'A1:B2' }, here).catch(() => {});
  assert.equal(t.seen.searches.length + t.seen.picks.length, 0);
});

test('a pasted link reads through the Google tools; a form’s link reads the form; an answer link is refused plainly', async () => {
  start();
  const t = tools();
  await t.byId.drive_read.run({ file: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=0#gid=0` }, here);
  assert.deepEqual(t.seen.exports, [SHEET_ID]);
  await assert.rejects(t.byId.drive_read.run({ file: 'https://docs.google.com/forms/d/e/1FAIpQLSabcdefghijklmnop/viewform' }, here), /the link people answer the form at/);
  await assert.rejects(t.byId.drive_read.run({ file: 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp' }, here), /names no Google file Kea can open/);
});
