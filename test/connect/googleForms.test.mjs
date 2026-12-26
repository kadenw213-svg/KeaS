// Google Forms and Sheet ranges through Google's own APIs (electron/core/connect/googleForms.cjs,
// tools/builtin/biz.cjs, tools/builtin/google.cjs), with a stand-in HTTP server for Google (no real Google calls):
//   - a form read as Kea hands it to the AI; questions changed, added and removed in one batchUpdate, only if the
//     form is still as it was read; Google's errors in plain words;
//   - a range of cells read and written as it is;
//   - a file the person hasn't chosen for Kea yet: asked in the chat, then Google's file window, then the call again;
//     no one there, or a no: a plain refusal and no window;
//   - Apps Script: opened in the person's browser, never changed.
//   node --test test/connect/googleForms.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const F = require('../../electron/core/connect/googleForms.cjs');
const B = require('../../electron/core/tools/builtin/biz.cjs');
const G = require('../../electron/core/tools/builtin/google.cjs');
const { askSentence } = await import('../../src/core/tools/askWords.ts');

// ---------- Google, stood in ----------
const FORM_ID = 'form_1234567890abcdef';
const SHEET_ID = 'sheet_1234567890abcdef';
let server;
let base;
let state;
const fresh = () => ({
  calls: [],
  chosen: new Set([FORM_ID, SHEET_ID]), // (drive.file: Google answers only for files the person chose)
  formsOff: false,
  form: {
    formId: FORM_ID,
    revisionId: 'rev1',
    responderUri: 'https://docs.google.com/forms/d/e/abc/viewform',
    linkedSheetId: SHEET_ID,
    info: { title: 'Shift sign-up', documentTitle: 'Shift sign-up (2027)', description: 'Pick your shift.' },
    settings: { quizSettings: { isQuiz: false }, emailCollectionType: 'VERIFIED' },
    items: [
      { itemId: 'i1', title: 'Your name', questionItem: { question: { questionId: 'q1', required: true, textQuestion: { paragraph: false } } } },
      { itemId: 'i2', title: 'Location', description: 'Where you work', questionItem: { question: { questionId: 'q2', required: false, choiceQuestion: { type: 'DROP_DOWN', options: [{ value: 'Downtown' }, { value: 'Eastside', goToAction: 'SUBMIT_FORM' }] } } } },
      { itemId: 'i3', title: 'Days', questionItem: { question: { questionId: 'q3', choiceQuestion: { type: 'CHECKBOX', options: [{ value: 'Mon' }, { value: 'Tue' }, { isOther: true }] } } } },
      { itemId: 'i4', title: 'Notes', pageBreakItem: {} }
    ]
  },
  cells: { Sheet1: [['Name', 'Email'], ['Dana', 'dana@example.com']], Lists: [['Downtown'], ['Eastside']] }
});
/** A1 → [row, col], zero-based. */
const cellAt = (a1) => {
  const m = /^([A-Z]+)(\d+)$/.exec(a1);
  return [Number(m[2]) - 1, [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1];
};
function answer(req, body) {
  const u = new URL(req.url, 'http://x');
  const fail = (status, message) => ({ status, json: { error: { code: status, message } } });
  const ok = (json) => ({ status: 200, json });
  let m;
  if ((m = /^\/v1\/forms\/([\w-]+)(:batchUpdate)?$/.exec(u.pathname))) {
    if (state.formsOff) return fail(403, 'Google Forms API has not been used in project 123 before or it is disabled.');
    if (!state.chosen.has(m[1])) return fail(404, 'Requested entity was not found.');
    if (!m[2]) return ok(state.form);
    if (body.writeControl?.requiredRevisionId !== state.form.revisionId) return fail(400, 'The revision of the form to write to does not match the required revision.');
    const items = state.form.items;
    for (const r of body.requests) {
      if (r.updateFormInfo) for (const k of r.updateFormInfo.updateMask.split(',')) state.form.info[k] = r.updateFormInfo.info[k];
      else if (r.updateItem) items[r.updateItem.location.index] = r.updateItem.item;
      else if (r.deleteItem) items.splice(r.deleteItem.location.index, 1);
      else if (r.createItem) items.splice(r.createItem.location.index, 0, { itemId: `new${items.length}`, ...r.createItem.item });
      else return fail(400, 'Unknown request.');
    }
    state.form.revisionId = `rev${Number(state.form.revisionId.slice(3)) + 1}`;
    return ok({ form: state.form, replies: body.requests.map(() => ({})) });
  }
  if ((m = /^\/v4\/spreadsheets\/([\w-]+)(?:\/values\/(.+))?$/.exec(u.pathname))) {
    if (!state.chosen.has(m[1])) return fail(404, 'Requested entity was not found.');
    if (!m[2]) return ok({ properties: { title: 'Roster' }, sheets: Object.keys(state.cells).map((title) => ({ properties: { title } })) });
    const [, tab, range] = /^'(.+)'!(.+)$/.exec(decodeURIComponent(m[2]));
    const grid = state.cells[tab];
    if (req.method === 'GET') {
      const [from, to] = range.split(':');
      const [r0, c0] = cellAt(from);
      const [r1, c1] = to && /\d/.test(to) ? cellAt(to) : [grid.length - 1, 25];
      return ok({ range: `${tab}!${range}`, values: grid.slice(r0, r1 + 1).map((row) => row.slice(c0, c1 + 1)) });
    }
    const [r0, c0] = cellAt(range.split(':')[0]);
    let n = 0;
    body.values.forEach((row, i) =>
      row.forEach((v, j) => {
        if (v === null) return; // (Google leaves a null cell as it is)
        (grid[r0 + i] ||= [])[c0 + j] = v;
        n++;
      })
    );
    return ok({ updatedRange: `${tab}!${range}`, updatedCells: n, mode: u.searchParams.get('valueInputOption') });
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
  const res = await fetch(url.replace(/^https:\/\/(forms|sheets)\.googleapis\.com/, base), init);
  const j = await res.json();
  if (!res.ok) throw Object.assign(new Error(j.error?.message || `Google error ${res.status}`), { status: res.status });
  return j;
}
const start = () => (state = fresh());

// ---------- Forms ----------
test('a form is read with its settings and every item: kind, required, options, item id', async () => {
  start();
  const f = await F.formRead(fetchJson, { form: `https://docs.google.com/forms/d/${FORM_ID}/edit` });
  assert.equal(f.title, 'Shift sign-up');
  assert.deepEqual(f.items.map((i) => [i.n, i.id, i.kind, i.required]), [[1, 'i1', 'short', true], [2, 'i2', 'dropdown', false], [3, 'i3', 'checkbox', false], [4, 'i4', 'section', false]]);
  assert.deepEqual(f.items[1].options, ['Downtown', 'Eastside']);
  const text = F.formText(f);
  assert.match(text, /Form “Shift sign-up” \(id form_1234567890abcdef\)/);
  assert.match(text, /collects email addresses: verified; answers go to the sheet with id sheet_1234567890abcdef/);
  assert.match(text, /2\. \[dropdown\] Location \(item id i2\)\n {3}Where you work\n {3}Options: Downtown \| Eastside/);
  assert.match(text, /3\. \[checkbox\] Days \(item id i3\)\n {3}Options: Mon \| Tue \| \(Other…\)/);
});

test('the link people answer at is refused in plain words: it names no file', () => {
  assert.throws(() => F.formIdOf('https://docs.google.com/forms/d/e/1FAIpQLSabc/viewform'), /editing link/);
  assert.equal(F.formIdOf(FORM_ID), FORM_ID);
});

test('a dropdown’s options are replaced in one call; an option that stays keeps what Google holds for it', async () => {
  start();
  const r = await F.formUpdate(fetchJson, { form: FORM_ID, changes: [{ question: 'Location', options: ['Eastside', 'Northgate', 'northgate', ' '], required: true }] });
  const sent = state.calls.at(-1);
  assert.equal(sent.path, `/v1/forms/${FORM_ID}:batchUpdate`);
  assert.equal(sent.body.writeControl.requiredRevisionId, 'rev1', 'only if the form is still as it was read');
  assert.equal(sent.body.requests.length, 1);
  const u = sent.body.requests[0].updateItem;
  assert.equal(u.location.index, 1);
  assert.equal(u.updateMask, 'questionItem.question.required,questionItem.question.choiceQuestion.options');
  assert.deepEqual(u.item.questionItem.question.choiceQuestion.options, [{ value: 'Eastside', goToAction: 'SUBMIT_FORM' }, { value: 'Northgate' }]);
  assert.deepEqual(r.form.items[1].options, ['Eastside', 'Northgate']);
  assert.equal(r.form.items[1].required, true);
  assert.deepEqual(r.done, ['“Location”']);
});

test('options are added and removed; a checkbox question becomes a dropdown (which has no Other)', async () => {
  start();
  await F.formUpdate(fetchJson, { form: FORM_ID, changes: [{ question: 'i3', kind: 'dropdown', addOptions: ['Wed', 'mon'], removeOptions: ['Tue'] }] });
  const u = state.calls.at(-1).body.requests[0].updateItem;
  assert.equal(u.item.questionItem.question.choiceQuestion.type, 'DROP_DOWN');
  assert.deepEqual(u.item.questionItem.question.choiceQuestion.options, [{ value: 'Mon' }, { value: 'Wed' }]);
  assert.deepEqual(u.updateMask.split(',').sort(), ['questionItem.question.choiceQuestion.options', 'questionItem.question.choiceQuestion.type']);
});

test('the form’s title, a removed question and added questions go in one call, in an order Google can apply', async () => {
  start();
  const r = await F.formUpdate(fetchJson, {
    form: FORM_ID,
    title: 'Shift sign-up, spring',
    changes: [{ question: 'Your name', title: 'Full name' }],
    remove: ['Days', 'i4'],
    add: [{ title: 'Phone', kind: 'short', after: 'Full name' }, { title: 'Shift', kind: 'dropdown', options: ['Morning', 'Evening'], required: true }]
  });
  const kinds = state.calls.at(-1).body.requests.map((q) => Object.keys(q)[0]);
  assert.deepEqual(kinds, ['updateFormInfo', 'updateItem', 'deleteItem', 'deleteItem', 'createItem', 'createItem']);
  const reqs = state.calls.at(-1).body.requests;
  assert.deepEqual([reqs[2].deleteItem.location.index, reqs[3].deleteItem.location.index], [3, 2], 'from the bottom up');
  assert.deepEqual([reqs[4].createItem.location.index, reqs[5].createItem.location.index], [1, 3]);
  assert.deepEqual(r.form.items.map((i) => i.title), ['Full name', 'Phone', 'Location', 'Shift']);
  assert.equal(r.form.title, 'Shift sign-up, spring');
  assert.deepEqual(r.form.items[3].options, ['Morning', 'Evening']);
});

test('what can’t be done is said plainly and nothing is sent', async () => {
  start();
  const sentBefore = () => state.calls.filter((c) => c.method === 'POST').length;
  await assert.rejects(F.formUpdate(fetchJson, { form: FORM_ID, changes: [{ question: 'Your name', options: ['a'] }] }), /is a short question, which has no options/);
  await assert.rejects(F.formUpdate(fetchJson, { form: FORM_ID, changes: [{ question: 'Shoe size', required: true }] }), /has no question “Shoe size”\. Its questions: “Your name” \(i1\)/);
  await assert.rejects(F.formUpdate(fetchJson, { form: FORM_ID, changes: [{ question: 'Location', removeOptions: ['Downtown', 'Eastside'] }] }), /no options left/);
  await assert.rejects(F.formUpdate(fetchJson, { form: FORM_ID, add: [{ title: 'Shift', kind: 'dropdown' }] }), /needs its options/);
  await assert.rejects(F.formUpdate(fetchJson, { form: FORM_ID }), /Nothing to change/);
  assert.equal(sentBefore(), 0);
});

test('a form someone else changed meanwhile is not written over; Google Forms switched off says so', async () => {
  start();
  const stale = async (url, init) => {
    const j = await fetchJson(url, init);
    if (!init?.method) state.form.revisionId = 'rev9'; // (someone edits it right after Kea read it)
    return j;
  };
  await assert.rejects(F.formUpdate(stale, { form: FORM_ID, title: 'New' }), /changed by someone else while Kea was changing it, so nothing was changed/);
  assert.equal(state.form.info.title, 'Shift sign-up');
  state.formsOff = true;
  await assert.rejects(F.formRead(fetchJson, { form: FORM_ID }), /Google Forms isn’t switched on for Kea yet/);
});

// ---------- Sheet ranges ----------
test('a range of cells is read as it is, and written from its first cell; text never becomes a formula', async () => {
  start();
  const r = await B.handle('gsheet.range.read', { sheetId: SHEET_ID, tab: 'lists', range: 'a1:a5' }, fetchJson);
  assert.deepEqual([r.title, r.tab, r.range, r.values], ['Roster', 'Lists', 'A1:A5', [['Downtown'], ['Eastside']]]);
  const w = await B.handle('gsheet.range.write', { sheetId: SHEET_ID, tab: 'Lists', range: 'A2', values: [['Northgate', null], ['=IMPORTXML("x")', 3]], interpret: true }, fetchJson);
  assert.equal(w.cells, 3);
  assert.deepEqual(state.cells.Lists, [['Downtown'], ['Northgate'], ['\'=IMPORTXML("x")', 3]]);
  assert.match(state.calls.at(-1).path, /values\/'Lists'!A2$/);
  await assert.rejects(B.handle('gsheet.range.write', { sheetId: SHEET_ID, range: 'Lists!A2); DROP', values: [[1]] }, fetchJson), /Give the range the way a sheet names cells/);
  await assert.rejects(B.handle('gsheet.range.write', { sheetId: SHEET_ID, range: 'A1', values: [] }, fetchJson), /Nothing came in to write/);
});

// ---------- The tools: the gate's effect, and a file the person hasn't chosen yet ----------
/** The Google tools over the stand-in. `google`: what Kea's Google connection would answer. */
function tools({ picker = true, pick = async () => [] } = {}) {
  const picks = [];
  const opened = [];
  G._test.setDeps({
    google: () => ({ status: () => ({ signedIn: true, picker }), pickFiles: async (o) => (picks.push(o), pick(o)) }),
    biz: () => ({ ...B, handle: (op, a) => B.handle(op, a, fetchJson), googleJson: fetchJson }),
    contacts: () => ({ connected: () => false }),
    openExternal: async (url) => void opened.push(url)
  });
  const byId = Object.fromEntries(G.records().map((t) => [t.id, t]));
  return { byId, picks, opened };
}
/** A chat with the person there: what they were asked, and their answer. */
const chat = (yes = true) => {
  const asked = [];
  return { asked, ctx: { chat: 'c1', approve: async (q) => (asked.push(askSentence({ effect: 'public', ...q })), yes) } };
};

test('the tools are there with Google connected: reading runs, changes are a connected service’s changes', () => {
  start();
  const { byId } = tools();
  const effect = (id) => byId[id].effect;
  assert.deepEqual(['google_form_read', 'google_sheet_range_read', 'google_file_choose'].map(effect), ['read', 'read', 'read']);
  assert.deepEqual(['google_form_update', 'google_sheet_range_write', 'google_sheet_update'].map(effect), ['write-external', 'write-external', 'write-external']);
});

test('a form the person hasn’t chosen: asked plainly in the chat, then Google’s window with that form, then it is read', async () => {
  start();
  state.chosen.delete(FORM_ID);
  const { byId, picks } = tools({ pick: async (o) => (state.chosen.add(o.fileIds[0]), [{ id: o.fileIds[0], name: 'Shift sign-up', mimeType: 'application/vnd.google-apps.form' }]) });
  const c = chat(true);
  const out = await byId.google_form_read.run({ form: FORM_ID }, c.ctx);
  assert.deepEqual(c.asked, ['Kea wants to open Google’s file window so you can choose the form it needs. Allow it?']);
  assert.deepEqual(picks, [{ mimeTypes: ['application/vnd.google-apps.form'], fileIds: [FORM_ID], multi: false, title: 'Choose the form Kea should open' }]);
  assert.match(out, /^<page-content source="Google Form: Shift sign-up">/);
  assert.match(out, /1\. \[short, required\] Your name/);
});

test('a change to a sheet they haven’t chosen waits for the same choice, then is made once', async () => {
  start();
  state.chosen.delete(SHEET_ID);
  const { byId } = tools({ pick: async (o) => (state.chosen.add(o.fileIds[0]), [{ id: o.fileIds[0], name: 'Roster', mimeType: 'application/vnd.google-apps.spreadsheet' }]) });
  const c = chat(true);
  const out = await byId.google_sheet_range_write.run({ sheet: SHEET_ID, tab: 'Lists', range: 'A3', values: [['Northgate']] }, c.ctx);
  assert.equal(out, 'Wrote 1 cell in “Roster” (Lists), A3.');
  assert.equal(c.asked.length, 1);
  assert.equal(state.calls.filter((x) => x.method === 'PUT').length, 1);
});

test('they say no, close the window, or no one is there: a plain refusal, and nothing is opened behind their back', async () => {
  start();
  state.chosen.delete(FORM_ID);
  let t = tools();
  const no = chat(false);
  await assert.rejects(t.byId.google_form_read.run({ form: FORM_ID }, no.ctx), /The person didn’t choose the form it needs/);
  assert.equal(t.picks.length, 0, 'no window after a no');
  t = tools({ pick: async () => [] });
  await assert.rejects(t.byId.google_form_update.run({ form: FORM_ID, title: 'X' }, chat(true).ctx), /closed Google’s file window without choosing the form/);
  t = tools();
  await assert.rejects(t.byId.google_form_read.run({ form: FORM_ID }, { chat: '' }), /no one is here to do that now/);
  assert.equal(t.picks.length, 0);
});

test('Google Forms switched off, or a whole-Drive connection, never opens the file window', async () => {
  start();
  state.formsOff = true;
  let t = tools();
  let c = chat(true);
  await assert.rejects(t.byId.google_form_read.run({ form: FORM_ID }, c.ctx), /isn’t switched on for Kea yet/);
  assert.equal(c.asked.length + t.picks.length, 0);
  start();
  state.chosen.delete(FORM_ID);
  t = tools({ picker: false });
  c = chat(true);
  await assert.rejects(t.byId.google_form_read.run({ form: FORM_ID }, c.ctx), /Kea can’t open this form/);
  assert.equal(c.asked.length + t.picks.length, 0);
});

test('choosing a file when the AI has no id: the names and ids of what was chosen', async () => {
  start();
  const { byId, picks } = tools({ pick: async () => [{ id: FORM_ID, name: 'Shift sign-up', mimeType: 'application/vnd.google-apps.form' }] });
  const c = chat(true);
  const out = await byId.google_file_choose.run({ kind: 'form' }, c.ctx);
  assert.deepEqual(c.asked, ['Kea wants to open Google’s file window so you can choose the form to work on. Allow it?']);
  assert.equal(picks[0].title, 'Choose the form for Kea');
  assert.equal(out, `The person chose:\n- Shift sign-up (form) id ${FORM_ID}`);
});

test('Apps Script is opened in the person’s browser and never changed; only Google’s own addresses', async () => {
  start();
  const { byId, opened } = tools();
  const t = byId.google_apps_script_open;
  assert.equal(t.effect, 'write-local');
  assert.match(await t.run({ link: 'https://script.google.com/home/projects/abc/edit' }), /Kea can’t change Apps Script itself.*what to change in it/);
  assert.match(await t.run({ link: `https://docs.google.com/forms/d/${FORM_ID}/edit` }), /Extensions → Apps Script/);
  assert.deepEqual(opened, ['https://script.google.com/home/projects/abc/edit', `https://docs.google.com/forms/d/${FORM_ID}/edit`]);
  await assert.rejects(t.run({ link: 'https://script.google.com.evil.example/x' }), /Give the script’s own link/);
  await assert.rejects(t.run({ link: 'file:///C:/x' }), /Give the script’s own link/);
  assert.equal(opened.length, 2);
  assert.equal(state.calls.length, 0, 'no call to Google at all');
});
