// Kea just works (owner, 2026-12-26: "instead of asking permission i want claude to be able to just work, and only
// stop if it doesnt know what the user wants"), in code:
//   - what the person's message asked for runs without a question; what still asks, and why;
//   - a job's goal never sends the job to sign in to Google in Kea's browser; a job's result lists what it saved;
//   - find_tools finds the file-reading tool; a file is found by its name alone;
//   - the owner's own job, replayed with scripted tool calls (no AI, no real Google): the attached .gsheet shortcut and
//     the pasted link are read from Google, the form and the script through Google's services, the job's goal names
//     the Google tools, and nobody is asked anything.
//   node --test test/tools/justWork.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { matchName } from '../../src/lib/fileNames.ts';

const require = createRequire(import.meta.url);
require('../worker/electronStub.cjs');
const { createGate, namedIn, recipientsOf, askedAny } = require('../../electron/core/tools/gate.cjs');
const { createRegistry } = require('../../electron/core/tools/registry.cjs');
const { createJobs, googleByTools, SYSTEM } = require('../../electron/core/jobs/jobs.cjs');
const { createGovernor } = require('../../electron/core/governor/governor.cjs');
const jobTools = require('../../electron/core/jobs/tools.cjs');
const V = require('../../electron/core/vault/index.cjs');
const vaultTools = require('../../electron/core/vault/tools.cjs');
const B = require('../../electron/core/tools/builtin/biz.cjs');
const G = require('../../electron/core/tools/builtin/google.cjs');
const S = require('../../electron/core/connect/googleScript.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-justwork-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const rec = (id, effect, more = {}) => ({ id, title: id, description: '', input_schema: { type: 'object', properties: {} }, effect, source: 'connector:x', host: 'main', needs: [], tags: [], ...more });

// ---------- The gate: what runs, what still asks ----------
test('what the person’s message asked for runs without a question: a change to a connected service, a send, a post, a delete', async () => {
  const asks = [];
  const said = { c1: 'fix the names in the schedule sheet and email Dana the new version' };
  const gate = createGate({ ask: async (q) => (asks.push(q), true), personSaid: (c) => said[c] || '' });
  const check = (record, input = {}, chat = 'c1') => gate.check({ record, input, chat, scope: {} });
  for (const r of [rec('google_sheet_range_write', 'write-external'), rec('google_form_update', 'write-external'), rec('google_apps_script_update', 'write-external'), rec('google_apps_script_read', 'read')]) assert.deepEqual(await check(r), { allow: true, asked: false }, r.id);
  assert.deepEqual(await check(rec('mcp__claude_ai_Gmail__send_message', 'public'), { to: 'dana@example.com' }), { allow: true, asked: false });
  said.c1 = 'delete the old draft and post the update to the staff channel';
  assert.deepEqual(await check(rec('mcp__slack__post_message', 'public')), { allow: true, asked: false });
  assert.deepEqual(await check(rec('delete_file', 'public'), { path: 'old draft.txt' }), { allow: true, asked: false });
  assert.equal(asks.length, 0);
});

test('what still asks: a send, post or delete the person didn’t ask for; a big delete even when asked; a purchase keeps its own approval', async () => {
  const asks = [];
  let answer = true;
  const said = { c1: 'review the schedule and tell me what is wrong' };
  const gate = createGate({ ask: async (q) => (asks.push(q), answer), personSaid: (c) => said[c] || '' });
  const check = (record, input = {}, chat = 'c1') => gate.check({ record, input, chat, scope: {} });
  // Nobody asked for an email, a post or a delete.
  assert.deepEqual(await check(rec('mcp__claude_ai_Gmail__send_message', 'public'), { to: 'staff@example.com' }), { allow: true, asked: true });
  assert.deepEqual(await check(rec('mcp__slack__post_message', 'public')), { allow: true, asked: true });
  assert.deepEqual(await check(rec('delete_file', 'public'), { path: 'a.txt' }), { allow: true, asked: true });
  assert.equal(asks.length, 3);
  answer = false;
  assert.equal((await check(rec('mcp__slack__post_message', 'public'))).allow, false, 'their no is a no');
  // Something big that can't be brought back: once, though they asked.
  answer = true;
  said.c1 = 'delete the kea-old repository';
  const before = asks.length;
  assert.deepEqual(await check(rec('mcp__github__delete_repo', 'public'), { repo: 'kea-old' }), { allow: true, asked: true });
  assert.equal(asks.length, before + 1);
  // Paying: a tool that spends asks whatever the message said; the Kea browser's purchase has its own approval card
  // (logins/checkout.cjs: the price read from the page, the person's own press), which the gate leaves to it.
  said.c1 = 'buy the 12-pack of whistles';
  assert.deepEqual(await check(rec('place_order', 'spends-money')), { allow: true, asked: true });
  assert.equal(asks.at(-1).effect, 'spends-money');
  assert.deepEqual(await check(rec('browser_buy', 'spends-money', { approval: 'purchase' })), { allow: true, asked: false });
  // No one there (an unattended run): never done behind their back.
  const alone = await check(rec('mcp__slack__post_message', 'public'), {}, '');
  assert.equal(alone.allow, false);
});

test('a tool that asks for itself (the Kea browser handing a form in) doesn’t when the message asked for that', async () => {
  const asks = [];
  const said = { c1: 'fill in the registration form and submit it' };
  const gate = createGate({ ask: async (q) => (asks.push(q), true), personSaid: (c) => said[c] || '', standing: (c) => c === 'pipeline:r:s' });
  const ACT = ['submit', 'send', 'post', 'delete', 'register'];
  assert.equal(await gate.approve({ chat: 'c1', what: 'press “Submit” on ymca.org', where: 'ymca.org', act: ACT }), true);
  assert.equal(asks.length, 0, 'asked for: no question');
  said.c1 = 'what does the registration form ask for?';
  assert.equal(await gate.approve({ chat: 'c1', what: 'press “Submit” on ymca.org', where: 'ymca.org', act: ACT }), true);
  assert.equal(asks.length, 1, 'not asked for: one question');
  assert.equal(await gate.approve({ chat: 'pipeline:r:s', what: 'press “Submit” on ymca.org', act: ACT }), true);
  assert.equal(asks.length, 1, 'a run approved ahead');
  // (A question with no `act` is always asked: the tool didn't say what the person would have had to ask for.)
  said.c1 = 'submit it';
  await gate.approve({ chat: 'c1', what: 'pay $40 on ymca.org', effect: 'spends-money', act: ACT });
  assert.equal(asks.length, 2, 'paying is never waved through by words');
  assert.equal(askedAny('please send it', ['submit', 'send']), true);
  assert.equal(askedAny('what does it say', ['submit', 'send']), false);
});

test('who an email goes to: named by the person, or not', () => {
  assert.deepEqual(recipientsOf({ to: ['Dana Lee <dlee@example.com>', 'sam@example.com'], cc: 'pat@example.com', body: 'see you@there.example' }), ['Dana Lee <dlee@example.com>', 'sam@example.com', 'pat@example.com'], 'the body is not a recipient');
  assert.equal(namedIn('email Dana the summary', { to: 'dana.lee@example.com' }), true);
  assert.equal(namedIn('send the notes to dana and sam', { to: ['dana@x.example', 'sam.r@x.example'] }), false, '“and sam”: sam is not named by a word Kea can be sure of');
  assert.equal(namedIn('send the notes to Dana and Sam', { to: ['dana@x.example', 'sam.r@x.example'] }), true);
  assert.equal(namedIn('reply to priya@work.example with the times', { to: 'priya@work.example' }), true);
  assert.equal(namedIn('email Dana the summary', { to: 'dana@example.com', bcc: 'archive@elsewhere.example' }), false, 'everyone, or it asks');
  assert.equal(namedIn('email dana the summary of that page', { to: 'summary@elsewhere.example' }), false);
  assert.equal(namedIn('send it', { to: 'a@b.example' }), false);
  assert.equal(namedIn('email Dana', {}), false, 'no recipient to check');
});

test('the guidelines: just work, ask only on ambiguity; gather, think, build; Google through its tools', () => {
  const core = read('src/lib/guidelines/core.md');
  assert.match(core, /Just work; ask only when you don't know what they want:/);
  assert.match(core, /without asking first, without laying a plan out for approval and without "shall I…\?"/);
  assert.match(core, /Ask one short question \(ask_person\) only when you can't tell what they want: the request is unclear, or it can be read two ways that would give different results\./);
  assert.match(core, /Work with several parts: gather, then think, then build:[\s\S]*Gather first\.[\s\S]*connect it yourself \(connect_service\) and carry on[\s\S]*Then think:[\s\S]*Then build\./);
  assert.match(core, /Never Kea's browser: Google refuses sign-in there, and a job's goal must never send the job there\. Kea's browser is for sites that have no tools of their own\. When Claude in Chrome is on, it may be used for Google pages too\./);
  assert.doesNotMatch(core, /confirm a short plain plan first/);
  assert.doesNotMatch(core, /ask first only before replacing most of the file/);
  assert.match(SYSTEM, /Just work: don't ask for permission and don't check a plan with the person/);
});

// ---------- Jobs ----------
const OWNER_GOAL =
  'Review the January 2027 schedule and fix the coverage logic. Read the spreadsheet with google_sheet_range_read. Use the Kea browser (browser_open / browser_read / browser_click / browser_type / browser_sign_in) to open the Google Form and the Apps Script editor behind the Schedule Change Request Form, sign in to Google there, and update the script. Save a copy of the new script as a text file in the Home folder.';

test('a job’s goal never sends the job to Google in Kea’s browser: the sentence is rewritten to the Google tools; other sites are left alone', () => {
  const r = googleByTools(OWNER_GOAL);
  assert.equal(r.fixed, true);
  assert.doesNotMatch(r.goal, /Use the Kea browser/);
  assert.doesNotMatch(r.goal, /browser_sign_in/);
  assert.match(r.goal, /google_form_read/);
  assert.match(r.goal, /google_apps_script_read/);
  assert.match(r.goal, /google_apps_script_update/);
  assert.match(r.goal, /never Kea’s browser/i);
  assert.match(r.goal, /^Review the January 2027 schedule and fix the coverage logic\. Read the spreadsheet with google_sheet_range_read\. Use Kea’s Google tools to open the Google Form and the Apps Script editor behind the Schedule Change Request Form, and update the script\. Save a copy of the new script as a text file in the Home folder\.\n\nWork with Google through Kea’s Google tools/, 'what the goal asks for is all still there');
  assert.doesNotMatch(r.goal, /sign in to Google/i);
  for (const goal of ['Use the Kea browser (browser_open, browser_read) to read the pool schedule at ymca.org and list the lap swim times.', 'Read the Google Sheet with google_sheet_range_read and write a summary.', 'Open the supplier’s site in the Kea browser, sign in and download the invoice, then add a row to the Google Sheet with google_sheet_append.']) {
    assert.deepEqual(googleByTools(goal), { goal, fixed: false }, goal);
  }
  const first = (goal) => googleByTools(goal).goal.split('\n\n')[0];
  assert.equal(first('Sign in to Google in the Kea browser and open the form.'), 'With Kea’s Google tools, open the form.');
  assert.equal(first('Open docs.google.com/forms in Kea’s browser with browser_open and change the dropdown.'), 'Open docs.google.com/forms with Kea’s Google tools and change the dropdown.');
  assert.equal(first('Use browser_open and browser_read on the Google Sheet to get the names.'), 'Use Kea’s Google tools on the Google Sheet to get the names.');
  // (Another site's browser work stays; only the Google sign-in goes.)
  assert.equal(first('Use the Kea browser to read ymca.org. Then sign in to Google and paste the times into the sheet.'), 'Use the Kea browser to read ymca.org. Paste the times into the sheet.');
  assert.equal(first('First sign in to Google.\nThen read the form with the Kea browser.'), 'Read the form with Kea’s Google tools.');
});

function jobs() {
  const dir = fs.mkdtempSync(path.join(root, 'jobs-'));
  const projectDir = path.join(dir, 'Home');
  fs.mkdirSync(projectDir, { recursive: true });
  const runs = [];
  const adapter = {
    runs,
    capabilities: () => ({ ownFileTools: true }),
    start(spec, id) {
      const listeners = new Set();
      let resolve;
      const done = new Promise((r) => (resolve = r));
      const r = { id, spec, emit: (ev) => listeners.forEach((l) => l(ev)), finish: (out = {}) => resolve({ session: 's1', usage: { input: 0, output: 0, cached: 0 }, turns: 1, steps: 0, ...out }) };
      runs.push(r);
      queueMicrotask(() => r.emit({ type: 'started', engine: spec.engine, session: 's1' }));
      return { id, on: (l) => (listeners.add(l), () => listeners.delete(l)), stop: () => r.finish({ stopped: true }), done };
    },
    resume: (spec, session, id) => adapter.start(spec, id),
    send: () => true,
    stop: () => true
  };
  let gov = null;
  const said = { 'tab-1': 'review the schedule, the availability form and the script behind the change request form, and fix the coverage logic' };
  const events = [];
  const j = createJobs({
    file: path.join(dir, 'jobs.json'),
    now: () => Date.parse('2026-12-26T10:00:00Z'),
    adapter,
    governor: createGovernor({ now: () => Date.parse('2026-12-26T10:00:00Z'), setTimer: () => () => {}, setting: (k, d) => d, reading: () => null, load: () => gov, save: (v) => (gov = v), onWake: () => {} }),
    choice: () => ({ engine: 'claude-code', model: 'claude-opus-5-5', effort: 'high' }),
    project: () => ({ id: 'Home', name: 'Home', dir: projectDir }),
    brief: () => '',
    bind: () => {},
    said: (chat) => said[chat] || '',
    emit: (ev) => events.push(ev),
    connectors: false
  });
  return { jobs: j, adapter, projectDir, said, events };
}
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

test('job_start: the owner’s goal reaches the job rewritten, and the AI is told; a request that says what to do needs no “go ahead”', async () => {
  const s = jobs();
  const start = jobTools.records(s.jobs, { said: (chat) => s.said[chat] || '' }).chat.find((t) => t.id === 'job_start');
  assert.match(start.description, /never whether to start/);
  assert.match(start.description, /for Google the Google tools, never Kea’s browser/);
  // (A large job once waited for "build it": the request itself is the go-ahead now. An idea with nothing asked for
  // still waits: test/brain/research.test.mjs.)
  const out = await start.run({ goal: OWNER_GOAL, title: 'Coverage logic', size: 'large' }, { chat: 'tab-1' });
  const text = typeof out === 'string' ? out : out.text;
  assert.notEqual(out.ok, false, text);
  assert.match(text, /Kea changed the goal/);
  const goal = s.adapter.runs[0].spec.prompt || JSON.stringify(s.adapter.runs[0].spec);
  assert.doesNotMatch(goal, /Use the Kea browser/);
  assert.match(goal, /google_apps_script_update/);
  assert.match(s.adapter.runs[0].spec.system, /Google \(Sheets, Forms, Docs, Drive, Apps Script, Gmail\) always through Kea's Google tools[^\n]*never Kea's browser/);
});

test('a job’s result lists the files it saved with their full paths, and job_status does too', async () => {
  const s = jobs();
  const j = s.jobs.start({ goal: 'Write the coverage script and save it as a text file.', title: 'Coverage script' }, { chat: 'tab-1' });
  await settle();
  const run = s.adapter.runs[0];
  const file = path.join(s.projectDir, 'TLC Coverage Script (Coverage.gs).txt');
  const other = path.join(s.projectDir, 'notes', 'what changed.md');
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(file, 'function onFormSubmit() {}');
  fs.writeFileSync(other, 'notes');
  // The engine's own Write, a relative path; Kea's save_file answering "Saved: <full path>"; a file that was written and
  // then deleted is not listed.
  run.emit({ type: 'tool', id: 't1', name: 'Write', title: 'Write', input: { file_path: 'TLC Coverage Script (Coverage.gs).txt' }, own: true });
  run.emit({ type: 'tool-result', id: 't1', ok: true, text: 'ok' });
  run.emit({ type: 'tool', id: 't2', name: 'mcp__kea__use_tool', title: 'save_file', input: {} });
  run.emit({ type: 'tool-result', id: 't2', ok: true, text: `Saved: ${other}` });
  run.emit({ type: 'tool', id: 't3', name: 'Write', title: 'Write', input: { file_path: path.join(s.projectDir, 'scratch.tmp') }, own: true });
  run.emit({ type: 'tool-result', id: 't3', ok: true, text: 'ok' });
  run.emit({ type: 'tool', id: 't4', name: 'Write', title: 'Write', input: { file_path: path.join(s.projectDir, 'failed.txt') }, own: true });
  run.emit({ type: 'tool-result', id: 't4', ok: false, text: 'denied' });
  run.emit({ type: 'text', id: 'a', delta: 'Done: the script is saved.' });
  run.finish({ text: 'Done: the script is saved.' });
  await settle();
  const view = s.jobs.get ? s.jobs.get(j.id) : s.jobs.list({ all: true }).find((x) => x.id === j.id);
  assert.equal(view.state, 'done');
  assert.deepEqual([...view.files].sort(), [file, other].sort());
  const news = s.jobs.takeNews('tab-1');
  assert.match(news, /Files it saved \(full paths/);
  assert.ok(news.includes(file) && news.includes(other), news);
  assert.ok(!news.includes('scratch.tmp') && !news.includes('failed.txt'));
  const status = jobTools.records(s.jobs, { said: () => '' }).chat.find((t) => t.id === 'job_status');
  const st = await status.run({ job: j.id }, { chat: 'tab-1' });
  assert.ok((typeof st === 'string' ? st : st.text).includes(file));
});

// ---------- Finding a file, and the tool that reads one ----------
test('find_tools finds the file-reading tool by what the AI really typed', async () => {
  const r = createRegistry();
  const src = read('src/lib/fileTools.ts');
  const tags = JSON.parse(/name: 'read_file',[\s\S]*?tags: (\[[^\]]*\])/.exec(src)[1].replace(/'/g, '"'));
  const description = /name: 'read_file',[\s\S]*?description:\s*'([^']*)'/.exec(src)[1];
  const mk = (id, title, desc, t) => ({ id, title, description: desc, input_schema: { type: 'object', properties: {} }, effect: 'read', source: 'core', host: 'window', needs: [], tags: t });
  r.add('files', () => [
    mk('read_file', 'Read file', description, tags),
    mk('open_file', 'Open file', 'Open a file in Kea so you can change it with its editor.', ['files', 'open']),
    mk('list_files', 'List files', 'The files in this chat’s folder.', ['files', 'list']),
    mk('browser_read', 'Read the page', 'Read the page a Kea browser tab shows.', ['browser', 'web', 'read']),
    mk('vault_read', 'Read a note', 'Read one note, the brief or an attached item.', ['vault', 'notes']),
    mk('format_range', 'Format cells', 'Format a range of cells in the open spreadsheet.', ['sheet', 'cells'])
  ]);
  for (const q of ['read a text file in Home folder', 'read a file', 'read text file', 'read file contents']) assert.equal((await r.find({}, q))[0].id, 'read_file', q);
  assert.match(read('src/lib/editorTools.ts'), /'read_file'/, 'and it is always loaded');
});

test('a file is found by its name alone: the same name, the name without its extension, or how the name starts', () => {
  const names = ['TLC Coverage Script (Coverage.gs).txt', 'January 2027 Schedule.xlsx', 'notes.md', 'Notes (old).md'];
  assert.deepEqual(matchName('tlc coverage script (coverage.gs).txt', names), ['TLC Coverage Script (Coverage.gs).txt']);
  assert.deepEqual(matchName('January 2027 Schedule', names), ['January 2027 Schedule.xlsx']);
  assert.deepEqual(matchName('TLC Coverage Script', names), ['TLC Coverage Script (Coverage.gs).txt']);
  assert.deepEqual(matchName('notes', names), ['notes.md'], 'the exact name before the ones that start with it');
  assert.deepEqual(matchName('Note', names), ['notes.md', 'Notes (old).md'], 'several: all of them, for the tool to say so');
  assert.deepEqual(matchName('tlc', names), [], 'too short to guess from');
  assert.deepEqual(matchName('budget.xlsx', names), []);
  const src = read('src/lib/fileTools.ts');
  assert.match(src, /export async function findNamed\(/);
  assert.doesNotMatch(src, /Give the full path \(this chat has no context folder\)/);
});

// ---------- The owner's job, replayed ----------
const SHEET_ID = 'sheet_1234567890abcdefghij';
const RESP_ID = 'resp_1234567890abcdefghijk';
const FORM_ID = 'form_1234567890abcdefghijk';
const SCRIPT_ID = 'script_1234567890abcdefghij';
let server;
let base;
const google = { calls: [], files: { appsscript: '{"timeZone":"America/Denver"}', Code: 'function onFormSubmit(e) {\n  // TODO coverage\n}\n' } };
before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = decodeURIComponent(u.pathname);
      google.calls.push(`${req.method} ${req.headers['x-host']} ${p}`);
      const body = raw ? JSON.parse(raw) : null;
      let json = null;
      if (p === `/v1/forms/${FORM_ID}`) json = { formId: FORM_ID, revisionId: 'r1', info: { title: 'Staff availability', documentTitle: 'Staff availability' }, linkedSheetId: RESP_ID, items: [{ itemId: 'i1', title: 'Which days can you work?', questionItem: { question: { questionId: 'q1', required: true, choiceQuestion: { type: 'CHECKBOX', options: [{ value: 'Mon' }, { value: 'Tue' }] } } } }] };
      else if (p === `/v1/projects/${SCRIPT_ID}`) json = { scriptId: SCRIPT_ID, title: 'Schedule change requests', parentId: SHEET_ID };
      else if (p === `/v1/projects/${SCRIPT_ID}/versions`) json = { versionNumber: 1 };
      else if (p === `/v1/projects/${SCRIPT_ID}/content`) {
        if (req.method === 'PUT') for (const f of body.files) google.files[f.name] = f.source;
        json = { scriptId: SCRIPT_ID, files: Object.entries(google.files).map(([name, source]) => ({ name, type: name === 'appsscript' ? 'JSON' : 'SERVER_JS', source })) };
      } else if (new RegExp(`^/v4/spreadsheets/(${SHEET_ID}|${RESP_ID})$`).test(p)) json = { properties: { title: p.endsWith(SHEET_ID) ? 'January 2027 Schedule' : 'Staff availability (Responses)' }, sheets: [{ properties: { title: 'Sheet1', sheetId: 0, gridProperties: { rowCount: 50, columnCount: 8 } } }] };
      else if (new RegExp(`^/v4/spreadsheets/(${SHEET_ID}|${RESP_ID})/values/`).test(p)) json = { range: 'Sheet1!A1:C3', values: [['Day', 'Shift', 'Name'], ['Mon', 'AM', 'Lee S.'], ['Mon', 'PM', '']] };
      res.writeHead(json ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json || { error: { code: 404, message: `Requested entity was not found. (${p})` } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
async function fetchJson(url, init = {}) {
  const u = new URL(url);
  const res = await fetch(`${base}${u.pathname}${u.search}`, { ...init, headers: { ...(init.headers || {}), 'x-host': u.hostname } });
  const j = await res.json();
  if (!res.ok) throw Object.assign(new Error(j.error?.message || `Google error ${res.status}`), { status: res.status });
  return j;
}

test('the owner’s job, replayed: the attachments open, everything Google is read and changed through Google’s services, and nobody is asked', async () => {
  // Kea's Google connection: connected, the schedule among its files; Drive for desktop won't hand over the shortcut.
  const seen = { consents: 0, picks: 0, opened: [], known: {} };
  let scope = false;
  G._test.setDeps({
    google: () => ({
      status: () => ({ signedIn: true, picker: true }),
      hasScope: () => scope,
      addScopes: async () => (seen.consents++, (scope = true)),
      pickFiles: async () => (seen.picks++, []),
      api: async () => ({ files: [{ id: SHEET_ID, name: 'January 2027 Schedule', mimeType: 'application/vnd.google-apps.spreadsheet' }] }),
      exportText: async (id) => ({ name: id === SHEET_ID ? 'January 2027 Schedule' : 'Staff availability (Responses)', text: 'Day,Shift,Name\nMon,AM,Lee S.\nMon,PM,' })
    }),
    biz: () => ({ ...B, handle: (op, a) => B.handle(op, a, fetchJson), googleJson: fetchJson }),
    contacts: () => ({ connected: () => false }),
    openExternal: async (url) => void seen.opened.push(url),
    readFile: async () => Promise.reject(Object.assign(new Error('EINVAL: invalid argument, read'), { code: 'EINVAL' })),
    scripts: () => ({ of: (c) => seen.known[c] || [], note: (c, id, title) => (seen.known[c] = [{ id, title }]) })
  });
  // The vault, with the chat's two attachments: the shortcut on G:, and the pasted Sheets link.
  const dir = fs.mkdtempSync(path.join(root, 'vault-'));
  const spaces = path.join(dir, 'spaces');
  fs.mkdirSync(path.join(spaces, 'YMCA'), { recursive: true });
  fs.writeFileSync(path.join(spaces, 'YMCA', '.kea-space.json'), JSON.stringify({ name: 'YMCA' }));
  fs.writeFileSync(path.join(spaces, 'YMCA', '.kea-project.json'), JSON.stringify({ name: 'YMCA', kind: 'personal', exclude: [] }));
  fs.mkdirSync(path.join(dir, 'profile'));
  const v = V.open({ root: spaces, profile: path.join(dir, 'profile'), active: () => 'YMCA', now: () => new Date('2026-12-26T10:00:00'), emit: () => {}, fetch: async () => new Response('<title>Sign in - Google Accounts</title>', { status: 200, headers: { 'content-type': 'text/html' } }) });
  const s = jobs();
  s.said.c1 = 'Review our January schedule (attached), the availability form and its responses sheet, and the Apps Script behind the Schedule Change Request Form, then fix the coverage logic.';
  const reg = createRegistry();
  reg.add('vault', () => v.tools, vaultTools.defaults);
  reg.add('google', () => G.records());
  reg.add('jobs', () => jobTools.records(s.jobs, { said: (chat) => s.said[chat] || '' }).chat);
  const asks = [];
  const gate = createGate({ ask: async (q) => (asks.push(q), false), personSaid: (c) => s.said[c] || '' });
  const scopeOf = { tab: 'c1' };
  const used = [];
  /** One tool call the way Kea runs it: the gate, then the tool, with what a tool is handed (tools/index.cjs call). */
  async function call(id, input) {
    const record = await reg.get(scopeOf, id);
    if (!record) return { ok: false, text: `There is no tool called ${id}.` };
    used.push(id);
    const verdict = await gate.check({ record, input, chat: 'c1', scope: scopeOf });
    if (!verdict.allow) return { ok: false, text: verdict.text || 'Not done.' };
    try {
      const out = await record.run(input, { scope: scopeOf, chat: 'c1', person: () => true, approve: (q) => gate.approve({ chat: 'c1', ...q }), call });
      gate.sawOutside('c1', record, input);
      return typeof out === 'string' ? { ok: true, text: out } : { ok: out.ok !== false, text: out.text };
    } catch (e) {
      return { ok: false, text: e.message };
    }
  }
  const ok = async (id, input) => {
    const out = await call(id, input);
    assert.equal(out.ok, true, `${id}: ${out.text}`);
    return out.text;
  };

  // Gather. 1: the attached shortcut and the pasted link, both read from Google (was: "is a file on this PC… Read it
  // with the file tools" and "Kea has no text kept for docs.google.com/…").
  await ok('vault_attach', { path: 'G:\\My Drive\\January 2027 Schedule.gsheet' });
  await ok('vault_attach', { url: `https://docs.google.com/spreadsheets/d/${RESP_ID}/edit?gid=0#gid=0` });
  const listed = await ok('vault_attached', {});
  const ids = [...new Set([...listed.matchAll(/attached:(a[0-9a-f]{8})/g)].map((m) => m[1]))];
  assert.equal(ids.length, 2);
  for (const id of ids) {
    const text = await ok('vault_read', { note: `attached:${id}` });
    assert.match(text, /^<page-content source="Google Drive: /);
    assert.match(text, /Day,Shift,Name\nMon,AM,Lee S\./);
    assert.doesNotMatch(text, /Read it with the file tools|has no text kept|Sign in/);
  }
  // 2: the form, by its link, and a range of the sheet its answers go to.
  assert.match(await ok('google_form_read', { form: `https://docs.google.com/forms/d/${FORM_ID}/edit` }), /Which days can you work\?/);
  await ok('google_sheet_range_read', { sheet: `https://docs.google.com/spreadsheets/d/${RESP_ID}/edit`, range: 'A1:C3' });
  // 3: the script behind the form, by its editor's link; the Apps Script permission is given once, here.
  assert.match(await ok('google_apps_script_read', { script: `https://script.google.com/u/0/home/projects/${SCRIPT_ID}/edit` }), /function onFormSubmit/);
  assert.equal(seen.consents, 1);
  // Think, then build: a small change made at once, through Google's service; the bigger work to a job whose goal
  // (given the way the owner's AI wrote it) names the Google tools by the time the job reads it.
  assert.match(await ok('google_apps_script_update', { container: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`, edits: [{ file: 'Code.gs', find: '  // TODO coverage\n', replace: '  fillCoverage(e);\n' }] }), /^Changed the script “Schedule change requests”/);
  assert.match(google.files.Code, /fillCoverage\(e\);/);
  assert.match(await ok('job_start', { goal: OWNER_GOAL, title: 'Coverage logic', size: 'large' }), /Kea changed the goal/);
  const spec = s.adapter.runs[0].spec;
  assert.doesNotMatch(JSON.stringify(spec), /Use the Kea browser \(browser_open/);
  assert.doesNotMatch(JSON.stringify(spec), /sign in to Google there/);

  assert.deepEqual(asks, [], 'nobody was asked anything');
  assert.equal(seen.picks, 0, 'and no window had to open: the schedule was found by its name');
  assert.equal(seen.consents, 1);
  assert.deepEqual(seen.opened, [], 'no browser');
  assert.ok(!used.some((id) => /^browser_/.test(id)));
  assert.ok(google.calls.some((c) => c.includes('script.googleapis.com')) && google.calls.some((c) => c.includes('forms.googleapis.com')) && google.calls.some((c) => c.includes('sheets.googleapis.com')), google.calls.join('\n'));
  // (Google's file can't be opened yet and Google isn't connected: the AI is told to connect it, not to ask.)
  const bare = createRegistry();
  bare.add('vault', () => v.tools, vaultTools.defaults);
  const vr = await bare.get(scopeOf, 'vault_read');
  const out = await vr.run({ note: `attached:${ids[0]}` }, { scope: scopeOf, chat: 'c1', call: async () => ({ ok: false, text: 'There is no tool called drive_read.' }) });
  assert.equal(out.ok, false);
  assert.match(out.text, /Google isn’t connected in Kea yet\. Connect it now \(connect_service with service "Google"\)/);
});
