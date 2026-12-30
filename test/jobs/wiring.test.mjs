// Background jobs joined to the rest of Kea (docs/contracts/stage10.md): the gate asks a job's questions in the chat
// that started it, and what the person asked for there counts for the job; a tool call that can be undone is a step
// the run log takes back; packs' background AI work goes through the governor and the job manager.
//   node --test test/jobs/wiring.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('../worker/electronStub.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-jobs-wiring-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
electron._paths.userData = path.join(dir, 'userData');
electron._paths.appData = electron._paths.userData;
fs.mkdirSync(electron._paths.userData, { recursive: true });

const tools = require('../../electron/core/tools/index.cjs');
const { createRunLog } = require('../../electron/core/runlog/runlog.cjs');
const { createLoader } = require('../../electron/core/packs/loader.cjs');

// (No window in this test: its tools are none.)
tools.windowHost._test.set({ getWindow: () => null });
tools.windowHost.request = async (kind) => (kind === 'list' ? { tools: [] } : { ok: false, text: 'No window.' });

const posted = [];
const removed = [];
tools.registry.add(
  'wiring',
  [
    { id: 'post_publicly', title: 'Post publicly', description: 'Post where everyone can see it.', effect: 'public', tags: [], input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, run: ({ text }) => (posted.push(text), 'Posted.') },
    { id: 'label_add', title: 'Add a label', description: 'Add a label.', effect: 'write-local', undo: 'label_remove', tags: [], input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }, run: ({ name }) => ({ text: `Added ${name}.`, undo: { id: `label-${name}` } }) },
    { id: 'label_remove', title: 'Remove a label', description: 'Remove a label.', effect: 'write-local', tags: [], input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, run: ({ id }) => (removed.push(id), 'Removed.') }
  ],
  { when: (scope) => !!scope.tab }
);
const asks = [];
let person = true;
tools._test.setAsk(async (q) => (asks.push(q), person));

test('the gate: a job’s question is asked in the chat that started it, naming the job; what the person asked for there counts in the job', async () => {
  const said = { 'job:j00001': '' };
  tools.setJobs({ parentOf: (c) => (c === 'job:j00001' ? 'tab-1' : ''), saidFor: (c) => said[c] || '', titleOf: () => 'Launch post' });
  // Nothing the person said asks for a post: the job's public action asks, in the parent chat.
  const out = await tools.call({ tab: 'job:j00001' }, 'post_publicly', { text: 'We launch Friday.' }, { chat: 'job:j00001' });
  assert.equal(out.ok, true);
  assert.equal(asks.length, 1);
  assert.equal(asks[0].chat, 'tab-1', 'asked where the person is, not in the job’s own chat');
  assert.match(asks[0].what, /\(the background job “Launch post”\)$/);
  // Refused there: it doesn't run.
  person = false;
  const no = await tools.call({ tab: 'job:j00001' }, 'post_publicly', { text: 'Again.' }, { chat: 'job:j00001' });
  assert.equal(no.ok, false);
  assert.deepEqual(posted, ['We launch Friday.']);
  // The person's own message in the parent chat asked for it (given to the job at job_start): no question.
  said['job:j00001'] = 'write the launch post and post it';
  const yes = await tools.call({ tab: 'job:j00001' }, 'post_publicly', { text: 'Third.' }, { chat: 'job:j00001' });
  assert.equal(yes.ok, true);
  assert.equal(asks.length, 2, 'no third question');
  // An ordinary chat is asked in itself, as before.
  person = true;
  await tools.call({ tab: 'tab-2' }, 'post_publicly', { text: 'Fourth.' }, { chat: 'tab-2' });
  assert.equal(asks.at(-1).chat, 'tab-2');
  assert.doesNotMatch(asks.at(-1).what, /background job/);
  tools.setJobs({ parentOf: () => '', saidFor: () => '', titleOf: () => '' });
});

test('a wait for the person answers “not yet” before the engine’s silent-tool limit; the same call again waits for the same card', async () => {
  const sent = [];
  const stopped = [];
  let answer;
  const realRequest = tools.windowHost.request;
  const realStop = tools.windowHost.stop;
  tools.windowHost.request = async (kind, payload) => {
    if (kind === 'list') return { tools: [{ id: 'ask_person', title: 'Ask', description: 'Ask the person.', host: 'window', effect: 'read', tags: ['person'], input_schema: { type: 'object', properties: { question: { type: 'string' } } } }] };
    sent.push(payload);
    return new Promise((r) => (answer = r));
  };
  tools.windowHost.stop = (id) => stopped.push(id);
  tools._test.setPersonWait(30);
  try {
    const first = await tools.call({ tab: 'tab-ask' }, 'ask_person', { question: 'Which month?' }, { chat: 'tab-ask' });
    assert.equal(first.ok, true, first.text);
    assert.match(first.text, /hasn’t answered yet.*make the same call again/);
    const second = await tools.call({ tab: 'tab-ask' }, 'ask_person', { question: 'Which month?' }, { chat: 'tab-ask' });
    assert.match(second.text, /hasn’t answered yet/);
    assert.equal(sent.length, 1, 'one card in the chat, however often it is waited for');
    const third = tools.call({ tab: 'tab-ask' }, 'ask_person', { question: 'Which month?' }, { chat: 'tab-ask' });
    answer({ ok: true, text: 'The person answered: February' });
    assert.deepEqual(await third, { ok: true, text: 'The person answered: February' });
    // Asked again after the answer: a new card.
    const again = await tools.call({ tab: 'tab-ask' }, 'ask_person', { question: 'Which month?' }, { chat: 'tab-ask' });
    assert.match(again.text, /hasn’t answered yet/);
    assert.equal(sent.length, 2);
    // The run ended with the card still open: it is closed in the window.
    tools.release('tab-other');
    assert.deepEqual(stopped, []);
    tools.release('tab-ask');
    assert.deepEqual(stopped, [sent[1].callId]);
  } finally {
    tools.windowHost.request = realRequest;
    tools.windowHost.stop = realStop;
    tools._test.setPersonWait(4 * 60000);
  }
});

// (Tools' words for a missing connection are written for the person: "… in Settings → Connections". An AI that read
// them told the person to go to Settings; it has connect_service, so it is told to use it.)
test('a tool that fails for a missing connection: the AI is told it can connect it itself, when the chat has connect_service; a sign-in that ran out stays the person’s', async () => {
  const words = {
    key: 'There’s no Connection called “Runway API key” allowed for api.runwayml.com on this PC. Add it in Settings → Connections.',
    google: 'Kea doesn’t have permission for Google Sheets yet. Connect Google again (Settings → Google account) and tick every box Google shows.',
    expired: 'TikTok no longer accepts the sign-in. Sign in again in Settings → Connections.',
    other: 'The sheet has no tab called “March”.'
  };
  tools.registry.add('wiring-missing', [{ id: 'needs_connection', title: 'Needs a connection', description: 'Fails.', effect: 'read', tags: [], input_schema: { type: 'object', properties: { which: { type: 'string' } } }, run: ({ which }) => ({ ok: false, text: words[which] }) }], { when: (scope) => !!scope.tab });
  const realRequest = tools.windowHost.request;
  const call = async (which, tab = 'tab-c') => (await tools.call({ tab }, 'needs_connection', { which }, { chat: tab })).text;
  try {
    // No connect_service in this chat (no window): the words are as they were.
    assert.equal(await call('key'), words.key);
    tools.windowHost.request = async (kind) => (kind === 'list' ? { tools: [{ id: 'connect_service', title: 'Connect', description: 'Connect a service.', host: 'window', effect: 'read', tags: ['person'], input_schema: { type: 'object', properties: {} } }] } : { ok: false, text: 'No window.' });
    assert.equal(await call('key', 'tab-d'), `${words.key} You can do this yourself, without sending the person to Settings: connect_service with the service’s name (and \`name\`, when a particular connection name is looked for) sets it up; then make this call again.`);
    assert.equal(await call('google', 'tab-d'), `${words.google} You can do this yourself, without sending the person to Settings: connect_service with service "Google" (and again: true when Google is already connected) asks Google for it; then make this call again.`);
    assert.equal(await call('expired', 'tab-d'), words.expired);
    assert.equal(await call('other', 'tab-d'), words.other);
  } finally {
    tools.windowHost.request = realRequest;
  }
});

test('a job’s connect_service, through the registry: the chat’s own tool runs for the chat that started the job, and a pipeline’s step opens nothing', async () => {
  const jobTools = require('../../electron/core/jobs/tools.cjs');
  const kinds = { 'job:j00002': '', 'job:j00003': 'pipeline' };
  const fake = { parentOf: (c) => (c in kinds ? 'tab-p' : ''), kindOf: (c) => kinds[c] || '' };
  tools.registry.add('job-self-connect', jobTools.records(fake).self.filter((r) => r.id === 'connect_service'), { when: jobTools.forJobs });
  tools.setJobs({ parentOf: fake.parentOf, saidFor: () => '', titleOf: () => 'Voice-over', kindOf: fake.kindOf });
  const wc = { send() {}, isDestroyed: () => false };
  const win = { isDestroyed: () => false, webContents: wc };
  tools._test.setDeps({ getWindow: () => win });
  tools.windowHost._test.set({ getWindow: () => win });
  tools.windowHost._test.markReady(wc);
  const realRequest = tools.windowHost.request;
  const sent = [];
  tools.windowHost.request = async (kind, payload) => {
    if (kind === 'list') return { tools: payload.scope?.tab === 'tab-p' ? [{ id: 'connect_service', title: 'Connect', description: 'Connect a service.', host: 'window', effect: 'read', tags: ['person'], input_schema: { type: 'object', properties: { service: { type: 'string' }, action: { type: 'string' } } } }] : [] };
    sent.push(payload);
    return { ok: true, text: 'Connected: ElevenLabs API key.' };
  };
  try {
    const out = await tools.call({ tab: 'job:j00002' }, 'connect_service', { service: 'ElevenLabs' }, { chat: 'job:j00002' });
    assert.deepEqual(out, { ok: true, text: 'Connected: ElevenLabs API key.' });
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].scope, { tab: 'tab-p' }, 'the card is the parent chat’s');
    assert.deepEqual(sent[0].input, { action: 'connect', service: 'ElevenLabs' });
    // A pipeline's step: nobody is there, so nothing reaches the window and the answer is at once.
    const step = await tools.call({ tab: 'job:j00003' }, 'connect_service', { service: 'ElevenLabs' }, { chat: 'job:j00003' });
    assert.equal(step.ok, false);
    assert.match(step.text, /^Nobody is at Kea to connect ElevenLabs now, so nothing was opened and nothing waits\./);
    assert.equal(sent.length, 1);
  } finally {
    tools.windowHost.request = realRequest;
    tools._test.setDeps({ getWindow: () => null });
    tools.windowHost._test.set({ getWindow: () => null });
    tools.setJobs({ parentOf: () => '', saidFor: () => '', titleOf: () => '', kindOf: () => '' });
  }
});

test('the run log: a tool call that says how to take itself back is a step “Undo” takes back through the tool’s own undo tool', async () => {
  const log = createRunLog({ dir: path.join(dir, 'runs'), call: (name, input, o) => tools.call({ tab: o.chat }, name, input, { chat: o.chat }) });
  tools.watch({
    call: (e) => {
      if (log.runOf(e.chat)) log.step(e.chat, { tool: e.record.id, title: e.record.title, source: e.record.source, host: e.record.host, effect: e.record.effect, ok: e.out.ok, ms: e.ms, result: e.out.text, undo: e.undo });
    }
  });
  const key = 'tab-undo';
  const run = { id: 'run-1' };
  log.begin({ id: run.id, chat: key, kind: 'chat', title: 'Label it', engine: 'api' });
  await log.ready(run.id);
  const out = await tools.call({ tab: key }, 'label_add', { name: 'urgent' }, { chat: key });
  assert.deepEqual(out, { ok: true, text: 'Added urgent.' }, 'what the undo needs never goes to the AI');
  await log.end(run.id, {});
  const kept = log.get(run.id);
  assert.equal(kept.steps.length, 1);
  assert.equal(kept.steps[0].how, 'tool');
  assert.equal(kept.steps[0].undoable, true);
  const undone = await log.undo(run.id);
  assert.equal(undone.ok, true, undone.text);
  assert.deepEqual(removed, ['label-urgent']);
  assert.deepEqual(undone.tools.map((t) => [t.tool, t.ok]), [['label_remove', true]]);
  tools.watch({});
});

test('packs: a pack’s AI job waits while the governor holds its engine, and its one-off background work is a job under the pack’s name', async () => {
  const packs = path.join(dir, 'packs');
  fs.mkdirSync(path.join(packs, 'garden', 'main'), { recursive: true });
  fs.writeFileSync(path.join(packs, 'garden', 'pack.json'), JSON.stringify({ id: 'garden', name: 'Garden', version: '1.0.0', needsCore: '>=0.200.0', about: 'Beds.', defaultOn: true, main: 'main/pack.cjs' }));
  fs.writeFileSync(
    path.join(packs, 'garden', 'main', 'pack.cjs'),
    `let n = 0, plain = 0, ctx0;
module.exports = {
  ticks: () => [n, plain],
  ctx: () => ctx0,
  activate(ctx) {
    ctx0 = ctx;
    ctx.jobs.add({ id: 'water-plan', every: 5, ai: 'claude-code', run: () => n++ });
    ctx.jobs.add({ id: 'sweep', every: 5, run: () => plain++ });
  },
  deactivate() {}
};`
  );
  let hold = 'The 5-hour limit is 96% used.';
  const admitted = [];
  const started = [];
  const mine = [{ id: 'j0000a', pack: 'garden' }];
  const loader = createLoader({
    dir: () => packs,
    resources: () => packs,
    profile: () => path.join(dir, 'profile'),
    version: () => '0.201.0',
    settings: { get: (_k, d) => d, set: () => {}, all: () => ({}) },
    ipcMain: () => ({ handle() {}, removeHandler() {}, on() {}, removeListener() {} }),
    tools: () => ({ add: () => () => {} }),
    getWindow: () => null,
    log: () => {},
    governor: () => ({ admit: (a) => (admitted.push(a), hold ? { ok: false, why: hold } : { ok: true }) }),
    jobs: () => ({
      start: (input, o) => (started.push([input, o]), { id: 'j0000b', state: 'running' }),
      list: (a) => (a.pack === 'garden' ? mine : []),
      stop: (id) => `Stopped ${id}.`
    })
  });
  loader.startAll();
  assert.equal(loader.loaded('garden'), true, loader.why('garden'));
  const entry = require(path.join(packs, 'garden', 'main', 'pack.cjs'));
  await new Promise((r) => setTimeout(r, 60));
  const [n0, plain0] = entry.ticks();
  assert.equal(n0, 0, 'the AI job didn’t run while its engine is at a limit');
  assert.ok(plain0 > 0, 'a job with no AI in it runs as ever');
  assert.deepEqual(admitted[0], { engine: 'claude-code', priority: 'low', running: 0 });
  assert.equal(loader.list().find((p) => p.id === 'garden').jobs.find((j) => j.id === 'water-plan').held, hold, 'and why is said where packs are listed');
  hold = '';
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(entry.ticks()[0] > 0, 'it runs at the next tick after the limit');
  assert.equal(loader.list().find((p) => p.id === 'garden').jobs.find((j) => j.id === 'water-plan').held, undefined);

  const ctx = entry.ctx();
  assert.deepEqual(ctx.jobs.start({ goal: 'Plan next week’s watering.' }), { id: 'j0000b', state: 'running' });
  assert.deepEqual(started[0], [{ priority: 'low', goal: 'Plan next week’s watering.', pack: 'garden', feature: 'garden:job' }, { chat: '' }]);
  assert.deepEqual(ctx.jobs.list(), mine);
  assert.equal(ctx.jobs.stop('j0000a'), 'Stopped j0000a.');
  assert.equal(ctx.jobs.stop('j9999z'), '', 'not another pack’s job');
  loader.unload('garden');
});
