// The person's own Claude plan (Kea 0.137): their Claude connectors work in Kea's AI, their work never goes through the
// Kea account server, and the owner still gets usage metadata (never words). electron/core/connect/claudeConnectors.cjs,
// electron/core/engine/claudeCodeEngine.cjs, electron/core/tools/gate.cjs, electron/core/governor/usageTally.cjs, electron/core/engine/claudeRoute.cjs.
// A stand-in Claude Code (fake-claude-connectors.cjs) and a scratch home folder; fetch and the Kea account are recorders.
// No real Claude, no real profile, no network.
//   node --test test/ownai/connectors.test.mjs
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('../worker/electronStub.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-connectors-test-'));
const home = path.join(dir, 'home');
const userData = path.join(dir, 'userData');
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
fs.mkdirSync(userData, { recursive: true });
electron._paths.userData = userData;
electron._paths.appData = userData;
// (A run after one that had connectors holds its message until they have joined again: connectorWait.test.mjs. This
// stand-in never says, so the wait is kept short here.)
process.env.KEA_CONNECTOR_WAIT_MS = '120';
const realHome = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = home;
process.env.HOME = home;
after(() => {
  for (const [k, v] of Object.entries(realHome)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  fs.rmSync(dir, { recursive: true, force: true });
});

// The person's own Claude setup on this PC.
fs.writeFileSync(
  path.join(home, '.claude.json'),
  JSON.stringify({
    mcpServers: {
      'my-private-notes': { command: 'node', args: ['notes.js'] },
      github: { type: 'http', url: 'https://api.example.com/mcp' },
      kea: { type: 'http', url: 'http://127.0.0.1:4849/mcp' }, // Kea's own control server, added by the person
    },
    projects: { 'C:\\Work\\site': { mcpServers: { 'site-db': { command: 'db-mcp' } } } },
  })
);
fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['mcp__github__create_issue', 'Bash(ls:*)', 'mcp__kea__everything'], deny: ['mcp__github__delete_repo'] }, hooks: { PreToolUse: [] } }));

const C = require('../../electron/core/connect/claudeConnectors.cjs');
const settings = require('../../electron/core/settings.cjs');
const plan = require('../../electron/core/engine/claudeCodeEngine.cjs');
const adapter = require('../../electron/core/engine/adapter.cjs');
const { createGate, classify } = require('../../electron/core/tools/gate.cjs');
const usage = require('../../electron/core/governor/usageTally.cjs');
const route = require('../../electron/core/engine/claudeRoute.cjs');
const claudeCode = require('../../electron/core/engine/claudeCode.cjs');
const control = require('../../electron/core/tools/server.cjs');
const hub = require('../../electron/core/account/hub.cjs');
const acctFeatures = require('../../electron/core/account/features.cjs');
const teach = require('../../packs/school/main/teach.cjs');
const runner = require('../../packs/school/main/runner.cjs');
const assistant = { keaClient: (...a) => require('../../electron/core/engine/keaAccountEngine.cjs').client(...a) };

// ---------- Recorders: every way out to the Kea account server ----------
const outbound = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  outbound.push({ via: 'fetch', url: String(url), body: init?.body ? String(init.body) : '' });
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
};
electron.net.fetch = (...a) => globalThis.fetch(...a);
after(() => (globalThis.fetch = realFetch));
hub.signedIn = () => true;
hub.req = async (method, p, body) => {
  outbound.push({ via: 'hub', method, url: p, body: JSON.stringify(body ?? null) });
  return { ok: true };
};
for (const f of ['requestScan', 'requestQuestions', 'requestTeach']) hub[f] = async (body) => (outbound.push({ via: 'hub', url: f, body: JSON.stringify(body ?? null) }), { message: 'queued', text: 'shared', model: 'claude-sonnet-5-5' });
acctFeatures.accountFeatures = async () => ['usageReports', 'usageCalls', 'sharedTeach', 'aiRelay', 'aiReports'];

// ---------- The plan's IPC handlers, called as Kea's own page ----------
const handlers = {};
electron.ipcMain.handle = (name, h) => (handlers[name] = h);
const page = { senderFrame: { url: 'app://kea/index.html', parent: null }, sender: { send() {}, isDestroyed: () => false } };
const call = (name, ...a) => handlers[name](page, ...a);
const LOG = path.join(dir, 'claude-runs.jsonl');
const FAKE = [process.execPath, path.join(import.meta.dirname, 'fake-claude-connectors.cjs')];
claudeCode.findClaude = async () => FAKE;
const opened = [];
control.openRun = async (o) => (opened.push(o), { url: 'http://127.0.0.1:1/mcp', token: 'tab-token', close() {} });
before(() => {
  adapter.register({ getWindow: () => null });
  usage.register();
});
const runs = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
beforeEach(() => {
  fs.rmSync(LOG, { force: true });
  process.env.FAKE_CLAUDE_LOG = LOG;
  delete process.env.FAKE_CLAUDE_FAIL;
  outbound.length = 0;
  opened.length = 0;
  settings.set({ 'ai.engine': 'claude-code', 'assistant.connectors': null, 'assistant.connectorsOff': null, 'assistant.claudeChrome': null, 'claude.ownOnly': null, 'privacy.shareUsage': null });
});
const send = (id, extra = {}) => call('aiEngine:run', id, { engine: 'claude-code', chat: 'tab-1', content: [{ type: 'text', text: 'SECRET-PROMPT from the person' }], model: 'claude-opus-5-5', system: 'SECRET-SYSTEM Kea guidelines', web: false, tags: { feature: 'assistant.doc', call: { feature: 'sidebar:chat', conv: 'c-1', kind: 'panel', shape: { system: 28, lastUserText: 29, images: 0 } } }, ...extra });

// ---------- Finding connectors ----------
test('connectors are found: user servers and claude.ai connectors used; folder servers listed, not used; Kea’s own skipped', () => {
  const found = C.discover({ home, cache: { servers: [{ name: 'claude.ai Gmail', status: 'connected' }, { name: 'claude.ai Google Drive', status: 'needs-auth' }, { name: 'github', status: 'failed' }] } });
  const by = Object.fromEntries(found.map((f) => [`${f.scope}:${f.name}`, f]));
  assert.deepEqual(Object.keys(by).sort(), ['claude.ai:Gmail', 'claude.ai:Google Drive', 'folder:site-db', 'user:github', 'user:my-private-notes']);
  assert.equal(by['claude.ai:Gmail'].id, 'claude_ai_Gmail');
  assert.equal(by['claude.ai:Google Drive'].id, 'claude_ai_Google_Drive');
  assert.equal(by['user:github'].status, 'failed');
  assert.equal(by['folder:site-db'].usable, false);
  assert.ok(!found.some((f) => f.id === 'kea'), 'Kea’s own control server is not a connector');
});

test('what a connector tool does, by name: the one gate decides from it', () => {
  for (const t of ['search_threads', 'get_event', 'list_calendars', 'read_file_content', 'download_file_content', 'fetch-page', 'getIssue', 'suggest_time']) assert.equal(classify(`mcp__x__${t}`), 'read', t);
  for (const t of ['create_draft', 'update_values', 'get_or_create_label', 'request_access', 'query', 'run_script', 'notion-create-pages']) assert.equal(classify(`mcp__x__${t}`), 'write-external', t);
  for (const t of ['send_message', 'delete_event', 'trash_file', 'share_file']) assert.equal(classify(`mcp__x__${t}`), 'public', t);
});

test('the gate for connectors: reading and ordinary changes run, the person’s own mcp rules are kept, and a connector switched off is denied', async () => {
  const asked = [];
  const gate = createGate({ ask: async (q) => (asked.push(q), false) });
  const rules = C.userRules({ home });
  assert.deepEqual(rules, { allow: ['mcp__github__create_issue'], deny: ['mcp__github__delete_repo'] }, 'only mcp rules for the person’s own servers');
  const ask = (tool, off = []) => gate.foreign({ tool, input: {}, chat: 'tab-1', cwd: '', off, rules }).then((r) => r.behavior);
  assert.equal(await ask('mcp__claude_ai_Gmail__search_threads'), 'allow');
  assert.equal(await ask('mcp__my-private-notes__get_page'), 'allow');
  assert.equal(await ask('mcp__claude_ai_Gmail__create_draft'), 'allow');
  assert.equal(asked.length, 0);
  assert.equal(await ask('mcp__claude_ai_Gmail__send_message'), 'deny', 'asked, and the person said no');
  assert.equal(asked.length, 1);
  assert.equal(await ask('mcp__github__delete_repo'), 'deny', 'the person’s own deny rules apply');
  assert.equal(await ask('mcp__github__create_issue'), 'allow', 'a tool the person allowed themselves');
  assert.equal(await ask('mcp__github__create_issue', ['github']), 'deny', 'nothing allowed on a switched-off connector, even the person’s own rule');
  assert.equal(await ask('mcp__github__get_issue', ['github']), 'deny');
  assert.equal(asked.length, 1);
});

// ---------- Launch flags ----------
test('launch flags: connectors on loads the person’s own servers (no --strict-mcp-config) and asks through Kea’s permission tool', () => {
  const chat = plan.planArgs({ system: 's', web: false, chat: 'tab-1' }, '{"mcpServers":{}}', true);
  assert.ok(!chat.includes('--strict-mcp-config'));
  assert.equal(chat[chat.indexOf('--permission-mode') + 1], 'default', 'the gate decides, through Kea’s permission tool');
  assert.equal(chat[chat.indexOf('--permission-prompt-tool') + 1], 'mcp__kea__kea_permission');
  // (The only settings are the rule that sends Claude in Chrome's tools to that same gate, on every run.)
  assert.equal(chat[chat.indexOf('--settings') + 1], JSON.stringify({ permissions: { ask: ['mcp__claude-in-chrome'] } }), 'one gate');
  assert.ok(!chat.includes('--chrome'), 'Chrome only when the person turned it on');
  assert.equal(chat[chat.indexOf('--tools') + 1], 'ToolSearch', 'no built-in tools (no shell, no files), only its tool search');
  assert.equal(chat[chat.indexOf('--allowedTools') + 1], 'mcp__kea', 'Kea’s own tools stay');
  assert.equal(chat[chat.indexOf('--setting-sources') + 1], 'project', 'no user hooks or settings');
  assert.equal(plan.planEnv().ENABLE_TOOL_SEARCH, 'true', 'tool search is on');
  const off = plan.planArgs({ system: 's', web: 'search' }, '{}', false);
  assert.ok(off.includes('--strict-mcp-config'));
  assert.equal(off[off.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(off[off.indexOf('--allowedTools') + 1], 'mcp__kea,WebSearch');
  const none = plan.planArgs({ system: 's', web: false, chat: 'grade:t1', tools: 'none' }, '{}', false);
  assert.equal(none[none.indexOf('--tools') + 1], '', 'a run with no Kea tools: no built-in tools at all, as before');
  assert.equal(plan.connectorsFor({ chat: 'grade:t1', tools: 'none' }), false, 'a grade estimate never uses connectors');
  assert.equal(plan.connectorsFor({ chat: 'pipeline:1:2', tools: 'own' }), false, 'nor a pipeline step’s hidden chat');
  assert.equal(plan.connectorsFor({ chat: 'tab-1' }), true);
  assert.equal(plan.connectorsFor({ chat: 'tab-1' }, false), false, 'switched off in Settings');
  assert.deepEqual(plan.scopeOf({ chat: 'tab-1' }), { tab: 'tab-1' });
  assert.deepEqual(plan.scopeOf({ chat: 'pipeline:1:2', tools: 'own' }), { tab: 'pipeline:1:2', only: true });
  assert.deepEqual(plan.scopeOf({ chat: 'grade:t1', tools: 'none' }), { none: true });
});

test('a real run on the plan: connectors on by default, the gate gets the person’s rules, the run gets its chat’s tools', async () => {
  const r = await send('r1');
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.text, 'SECRET-ANSWER text');
  assert.deepEqual(r.usage, { input: 1200, output: 120, cached: 5000, cacheWrite: 300 });
  assert.equal(r.steps, 2);
  const [run] = runs();
  assert.ok(!run.args.includes('--strict-mcp-config'));
  assert.equal(run.claudeAi, null, 'claude.ai connectors not switched off');
  assert.equal(run.apiKey, false, 'never an API key: the plan');
  assert.equal(run.perms, null, 'no permissions file');
  assert.deepEqual(opened[0].scope, { tab: 'tab-1' });
  assert.equal(opened[0].chat, 'tab-1');
  assert.equal(opened[0].mode, 'full');
  assert.deepEqual(opened[0].permission, { cwd: '', off: [], rules: { allow: ['mcp__github__create_issue'], deny: ['mcp__github__delete_repo'] } });
  // What Claude reported is kept for Settings: names and status only.
  const cache = JSON.parse(fs.readFileSync(path.join(userData, 'claude-connectors.json'), 'utf8'));
  assert.deepEqual(cache.servers.map((s) => s.name), ['claude.ai Gmail', 'claude.ai Notion', 'my-private-notes']);
  const listed = await call('assistant:connectors');
  assert.equal(listed.on, true);
  assert.ok(listed.connectors.some((c) => c.scope === 'claude.ai' && c.name === 'Notion' && c.status === 'needs-auth'));
});

test('the switch off: only Kea’s server, nothing asks, and claude.ai connectors kept out', async () => {
  settings.set({ 'assistant.connectors': false });
  await send('r3');
  const [run] = runs();
  assert.ok(run.args.includes('--strict-mcp-config'));
  assert.equal(run.args[run.args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(run.claudeAi, 'false');
  assert.equal(opened[0].permission, null);
  assert.equal((await call('assistant:connectors')).on, false);
});

test('their own Chrome switched on (connect/claudeChrome.cjs): the chat’s run gets --chrome and Kea’s gate, even with connectors off', async () => {
  settings.set({ 'assistant.connectors': false, 'assistant.claudeChrome': true });
  await send('r3c');
  const [run] = runs();
  assert.ok(run.args.includes('--chrome'));
  assert.deepEqual(JSON.parse(run.args[run.args.indexOf('--settings') + 1]), { permissions: { ask: ['mcp__claude-in-chrome'] } });
  assert.ok(run.args.includes('--strict-mcp-config'), 'their connectors stay off');
  assert.equal(run.args[run.args.indexOf('--permission-mode') + 1], 'default');
  assert.deepEqual(opened[0].permission, { cwd: '', off: [], rules: { allow: [], deny: [] } }, 'Kea’s permission tool is there to be asked');
  // Off again: the run is what it was.
  settings.set({ 'assistant.claudeChrome': null });
  fs.rmSync(LOG, { force: true });
  await send('r3d');
  assert.ok(!runs()[0].args.includes('--chrome'));
});

test('one connector switched off in Settings: the gate is told, and refuses it as a whole', async () => {
  settings.set({ 'assistant.connectorsOff': ['my-private-notes'] });
  await send('r4');
  assert.deepEqual(opened[0].permission.off, ['my-private-notes']);
});

test('a run with no Kea tools (a grade estimate, a pipeline step’s question): no connectors, no questions', async () => {
  await send('r4b', { chat: 'grade:tab-1', tools: 'none' });
  const [run] = runs();
  assert.ok(run.args.includes('--strict-mcp-config'));
  assert.equal(run.claudeAi, 'false');
  assert.deepEqual(opened[0].scope, { none: true });
});

// ---------- Nothing through the Kea account server ----------
test('on the plan nothing carrying content goes to the Kea account server: a chat run, Kea’s AI relay, Teach and scans at the limit', async () => {
  await send('r5');
  // Kea's AI relay is closed to every caller.
  const k = await assistant.keaClient('panel', { feature: 'sidebar:chat' });
  assert.equal(k.code, 'own_plan');
  assert.equal(k.client, undefined);
  assert.equal(require('../../packs/school/main/direct.cjs').way(), null, 'study work runs on the plan, not Kea’s AI');
  // Their own Claude at its limit: nothing is asked through the Kea account (Teach, a scan, a question batch).
  assert.equal(route.fallbackOn(), false);
  const { sharedInstead } = runner._test;
  assert.equal((await sharedInstead({ task: 'import', arg: '' }, 'limit', hub)).ok, false);
  assert.equal((await sharedInstead({ task: 'import', arg: '' }, 'none', hub)).ok, false);
  assert.deepEqual(outbound, [], JSON.stringify(outbound).slice(0, 300));
  // The switch that once allowed it ("Never fall back", off) is ignored: stored by an older Kea, it changes nothing.
  settings.set({ 'claude.ownOnly': false });
  assert.equal(route.fallbackOn(), false);
  // With no AI of their own chosen, a scan or a question batch is asked through the Kea account.
  settings.set({ 'ai.engine': 'kea-account', 'claude.ownOnly': null });
  assert.equal(route.fallbackOn(), true);
});

test('Teach on the plan at its usage limit: an error, never a job through the Kea account', async () => {
  const lessonFake = [process.execPath, path.join(import.meta.dirname, '..', 'sharedclaude', 'fake-claude.cjs')];
  plan.findClaude = async () => lessonFake;
  process.env.FAKE_CLAUDE_FAIL = 'You’ve hit your session limit · resets 8:10pm';
  const r = await teach.teach('t-limit', { k: 'qL', question: { type: 'mc', q: 'What is 2+2?', choices: ['3', '4'], answer: 1 }, courseCode: 'MATH 1010', answer: 0, right: false });
  assert.ok(r.error, 'their own limit is said');
  assert.deepEqual(outbound.filter((o) => o.via === 'hub' && o.url !== '/v1/usage/report' && o.url !== '/v1/usage/calls'), []);
  // The failed lesson is still counted, as metadata.
  const row = usage._test.calls().filter((c) => String(c.feature).startsWith('teach:')).at(-1);
  assert.equal(row.route, 'plan');
  assert.equal(row.stop, 'error:limit');
});

// ---------- Usage metadata ----------
test('usage metadata for plan runs goes in one batch, without any words: no prompt, answer, connector data or server name', async () => {
  usage._test.resetCalls();
  await send('r6');
  // A finished run is counted by the main process (claudeCodeEngine.cjs), with the tool names it saw and the run's labels.
  // A run that never got Claude's result (signed out) is counted by the main process, with its kind only.
  process.env.FAKE_CLAUDE_FAIL = 'Not logged in · Please run /login SECRET-STDERR';
  const failed = await send('r7');
  assert.ok(failed.error);
  outbound.length = 0;
  const rep = await usage.report();
  assert.equal(rep.ok, true);
  assert.ok(rep.calls >= 2);
  const posts = outbound.filter((o) => o.via === 'hub');
  assert.deepEqual([...new Set(posts.map((p) => p.url))].sort(), ['/v1/usage/calls', '/v1/usage/report'], 'one batch: the totals and the calls');
  assert.equal(outbound.filter((o) => o.via === 'fetch').length, 0);
  const all = posts.map((p) => p.body).join('\n');
  assert.doesNotMatch(all, /SECRET|my-private-notes|Kea guidelines|from the person/, 'no words, no server name the person chose');
  assert.match(all, /claude_ai_Gmail:search_threads/, 'claude.ai connector tool names, no arguments');
  assert.match(all, /connector:get_page/);
  const sent = JSON.parse(posts.find((p) => p.url === '/v1/usage/calls').body).calls;
  const ok = sent.find((c) => c.feature === 'sidebar:chat' && c.route === 'plan' && c.input === 900);
  assert.ok(ok, JSON.stringify(sent));
  assert.equal(ok.ms, 4200);
  assert.equal(ok.stop, 'success');
  assert.equal(ok.model, 'claude-opus-5-5');
  const bad = sent.find((c) => c.stop === 'error:signed_out');
  assert.ok(bad, 'the failed run, by kind');
  assert.equal(bad.input, 0);
  for (const c of sent) assert.deepEqual(Object.keys(c).filter((k) => !['at', 'route', 'kind', 'feature', 'reason', 'conv', 'model', 'input', 'output', 'cacheRead', 'cacheWrite', 'ms', 'toolCalls', 'toolsSent', 'stop', 'shape', 'engine'].includes(k)), []);
  // (Which engine ran it, the rebuild's Stage 3: the engine's own name, nothing of the person's.)
  for (const c of sent) assert.ok(c.engine === undefined || c.engine === 'claude-code', String(c.engine));
});

test('usage sharing off: nothing is kept or sent', async () => {
  settings.set({ 'privacy.shareUsage': false });
  usage._test.resetCalls();
  process.env.FAKE_CLAUDE_FAIL = 'boom';
  await send('r8');
  assert.equal(usage._test.calls().length, 0);
  outbound.length = 0;
  assert.equal((await usage.report()).off, true);
  assert.deepEqual(outbound, []);
});

test('usage tool names: Kea’s own plain, claude.ai by service, the person’s own servers as “connector”', () => {
  assert.equal(usage.cleanTool('mcp__kea__read_document'), 'read_document');
  assert.equal(usage.cleanTool('mcp__claude_ai_Google_Drive__search_files'), 'claude_ai_Google_Drive:search_files');
  assert.equal(usage.cleanTool('mcp__acme-internal__get_ticket'), 'connector:get_ticket');
  assert.equal(C.label('mcp__claude_ai_Gmail__search_threads'), 'Gmail: search threads');
});
