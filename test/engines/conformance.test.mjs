// The engine conformance suite: the same checks against every engine behind the adapter
// (electron/core/engine/adapter.cjs): start, stream, a tool call, find_tools then use_tool, a refused public action,
// stop, resume, the usage reading and the capabilities. (Kea Suite plans/kea/rethink/build-plan.md, Stage 3.)
//
// Kea's side is the real thing: the adapter, each engine file, the one tool server over HTTP, the registry and the
// gate. Only the window's tools and the AI are stand-ins. Each engine is run two ways:
//   - with a stand-in program (test/engines/standins/fake*.cjs) that speaks the real program's protocol and reaches
//     Kea's tools the way the real one does (always run: no program needs to be installed);
//   - with the real program, where it is installed, pointed at a stand-in model server (Codex: a model
//     provider in a scratch CODEX_HOME; Gemini CLI and Antigravity CLI: GOOGLE_GEMINI_BASE_URL and a scratch home).
//     Only with KEA_ENGINES_REAL=1, so a release never waits on (or breaks with) another company's program; run it
//     after changing an engine and when one of the programs has a new version.
// The two engines Kea loops itself (apiLoop.cjs) have no program: the API key engine is run on a Claude, a Gemini and
// an OpenAI-compatible connection, and the Kea account engine on its relay, each against a stand-in server that
// speaks that provider's API (standins/anthropicApi.cjs, geminiApi.cjs, chatApi.cjs). Always run.
// No account, no real AI, never the person's own settings or profile.
//   node --test test/engines/conformance.test.mjs          (PowerShell: $env:KEA_ENGINES_REAL='1' first for the real programs)
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { startSandbox, noSandbox } from '../tools/sandboxClient.mjs';

const require = createRequire(import.meta.url);
const electron = require('../worker/electronStub.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-engines-test-'));
const userData = path.join(dir, 'userData');
fs.mkdirSync(userData, { recursive: true });
electron._paths.userData = userData;
electron._paths.appData = userData;
process.env.FAKE_ENGINE_STATE = path.join(dir, 'state');
process.env.FAKE_ENGINE_LOG = path.join(dir, 'started.jsonl');
const here = import.meta.dirname;
const standIn = (name) => [process.execPath, path.join(here, 'standins', name)];

// The IPC handlers, as Kea's own page calls them.
const handlers = {};
electron.ipcMain.handle = (name, h) => (handlers[name] = h);
const page = { senderFrame: { url: 'app://kea/index.html', parent: null }, sender: { send() {}, isDestroyed: () => false } };

const adapter = require('../../electron/core/engine/adapter.cjs');
const tools = require('../../electron/core/tools/index.cjs');
const control = require('../../electron/core/tools/server.cjs');
const claudeCode = require('../../electron/core/engine/claudeCode.cjs');
const cli = require('../../electron/core/engine/cli.cjs');
const codexEngine = require('../../electron/core/engine/codexEngine.cjs');
const usageTally = require('../../electron/core/governor/usageTally.cjs');
const engineChat = require('../../electron/core/engine/engineChat.cjs');

// ---------- Kea's tools for the suite: a document open in the window, and two tools in the main process ----------
const windowCalls = [];
const posted = [];
let releaseSlow = () => {};
// (The step's line can reach the chat before Kea's tool has begun: a test that lets the slow tool go waits for this.)
let slowRunning = false;
const DOC = [
  { id: 'read_document', title: 'Read the document', description: 'Read the open document.', host: 'window', effect: 'read', pinned: true, tags: ['document'], input_schema: { type: 'object', properties: {} } },
  { id: 'replace_text', title: 'Replace text', description: 'Replace text in the open document.', host: 'window', effect: 'write-local', tags: ['document', 'editor'], input_schema: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] } }
];
tools.windowHost._test.set({ getWindow: () => null });
tools.windowHost.request = async (kind, payload) => {
  if (kind === 'list') return { tools: payload.scope && payload.scope.tab ? DOC : [] };
  if (kind === 'call') {
    windowCalls.push(payload);
    return payload.name === 'read_document' ? { ok: true, text: 'The quick brown fox.' } : { ok: true, text: 'Replaced 1.' };
  }
  if (kind === 'resources') return { resources: [], templates: [] };
  throw new Error('nothing to read');
};
tools.registry.add(
  'conformance',
  [
    { id: 'post_publicly', title: 'Post publicly', description: 'Post a message where everyone can see it.', effect: 'public', tags: ['social'], input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, run: ({ text }) => (posted.push(text), 'Posted.') },
    // (Pinned, so an engine with the lean list can call it by name. It answers when the test lets it.)
    { id: 'slow_read', title: 'Read slowly', description: 'Read something that takes a long time.', effect: 'read', pinned: true, input_schema: { type: 'object', properties: {} }, run: () => new Promise((r) => ((slowRunning = true), (releaseSlow = () => ((slowRunning = false), r('It took a while.'))))) }
  ],
  { when: (scope) => !!scope.tab }
);
tools._test.addBuiltins();
// Who answers the gate's question in the chat: null (no one there), true or false.
let person = null;
const asks = [];
tools._test.setAsk(async (q) => (asks.push(q), person));
// Which list each run was opened with.
const opened = [];
const realOpenRun = control.openRun;
control.openRun = (o) => (opened.push(o), realOpenRun(o));

// Tools the AI saves (docs/contracts/stage7.md): the real store over a scratch vault, the real sandbox (one Electron
// for the suite, tools/sandboxClient.mjs), and a stand-in rate service on this PC for the saved tool to call.
const rateHits = [];
const rateApi = http.createServer((req, res) => {
  rateHits.push(req.url);
  const n = Number(new URL(req.url, 'http://x').searchParams.get('n'));
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ value: n * 2 }));
});
await new Promise((r) => rateApi.listen(0, '127.0.0.1', r));
const RATE_HOST = `127.0.0.1:${rateApi.address().port}`;
const box = noSandbox ? null : await startSandbox();
const saved = require('../../electron/core/tools/saved/index.cjs').open({
  root: () => path.join(dir, 'vault'),
  profile: userData,
  sandbox: (run) => box.run(run),
  registry: tools.registry,
  connected: () => true,
  connection: async () => null
});

// Background jobs, the governor and the run log (docs/contracts/stage10.md), joined to the real adapter and tools as
// in the app: only the vault is a stand-in (every chat is in one project with no folder).
const governor = require('../../electron/core/governor/index.cjs');
const runlog = require('../../electron/core/runlog/index.cjs');
const jobsIndex = require('../../electron/core/jobs/index.cjs');
const gov = governor.open({ file: path.join(dir, 'governor.json'), setting: (_k, d) => d, reading: () => null });
const log = runlog.open({ dir: path.join(dir, 'runs') });
runlog.follow();
const jobEvents = [];
const home = { id: '', name: 'Home', dir: '' };
const jobs = jobsIndex.open({
  file: path.join(dir, 'jobs.json'),
  governor: gov,
  vault: () => ({ vault: { project: () => home, brief: { read: () => ({ text: '' }) } }, projectFor: () => '', op: async () => true }),
  choice: () => ({ engine: 'claude-code', model: '', effort: 'medium' }),
  // (Each job here names the engine under test, and a stand-in program has no sign-in to read. Asked for real, it
  // would read as signed out and the job would move to the chosen engine, here the real Claude Code. That move is
  // tested in test/jobs/jobs.test.mjs.)
  status: null,
  said: () => '',
  emit: (ev) => jobEvents.push(ev),
  connectors: false
});
jobsIndex.follow();

// The person's own AI connections for the suite: a store on a scratch file, its keys "encrypted" by a stand-in.
const ownAi = require('../../electron/core/engine/ownAi.cjs');
const ownStore = ownAi._test.makeStore({ file: () => path.join(dir, 'ai-connections.bin'), safe: { isEncryptionAvailable: () => true, encryptString: (t) => Buffer.from(t, 'utf8'), decryptString: (b) => b.toString('utf8') } });
ownAi._test.setStore(ownStore);
const apiLoop = require('../../electron/core/engine/apiLoop.cjs');
const hub = require('../../electron/core/account/hub.cjs');

after(async () => {
  control.openRun = realOpenRun;
  control._test.stopServer();
  await box?.close();
  rateApi.close();
  releaseSlow();
  // (A real program can hold its run folder for a moment after it ends. A scratch folder left in the temp folder
  // is no failure.)
  for (let i = 0; i < 20; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
});

// ---------- Running a turn ----------
const specFor = (engine, prompt, more = {}) => ({ engine, chat: 'tab-1', content: [{ type: 'text', text: prompt }], system: 'You are Kea. (The conformance suite.)', connectors: false, ...more });
function beginOn(spec, session) {
  const events = [];
  const run = session ? adapter.resume(spec, session) : adapter.start(spec);
  run.on((ev) => events.push(ev));
  return { run, events, done: run.done };
}
async function turnOn(engine, prompt, more = {}, session = null) {
  const b = beginOn(specFor(engine, prompt, more), session);
  const outcome = await b.done;
  return { ...b, outcome };
}
const until = async (what, ok, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
};
const of = (events, type) => events.filter((e) => e.type === type);
const textOf = (events) => events.map((e) => (e.type === 'text' ? e.delta : e.type === 'message' ? e.text || '' : '')).join('');
const started = () => {
  try {
    return fs.readFileSync(process.env.FAKE_ENGINE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

// ---------- The engines, each with a stand-in program and (when installed) the real one ----------
const env = (set) => {
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(set)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  return () => {
    for (const [k, v] of Object.entries(before)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  };
};
const realOn = process.env.KEA_ENGINES_REAL === '1';
const NOT_HERE = (what) => (realOn ? `KEA_ENGINES_REAL=1, but ${what} isn’t installed on this PC` : `the real ${what} is run with KEA_ENGINES_REAL=1 (the stand-in program covers the engine)`);
const realCodex = realOn ? await cli.findCodex(true) : null;
const realGemini = realOn ? await require('../../electron/core/engine/geminiEngine.cjs').find() : null;
const realAgy = realOn ? await require('../../electron/core/engine/antigravityEngine.cjs').find() : null;
const realClaudeFinder = claudeCode.findClaude;

const variants = [
  {
    name: 'Claude Code (stand-in program)',
    engine: 'claude-code',
    fake: 'claude',
    use() {
      claudeCode.findClaude = async () => standIn('fakeClaude.cjs');
      return () => (claudeCode.findClaude = realClaudeFinder);
    }
  },
  { name: 'Codex (stand-in program)', engine: 'codex', fake: 'codex', use: () => env({ KEA_ENGINE_CODEX: JSON.stringify(standIn('fakeCodex.cjs')) }) },
  { name: 'Gemini CLI (stand-in program)', engine: 'gemini-cli', fake: 'gemini', use: () => env({ KEA_ENGINE_GEMINI: JSON.stringify(standIn('fakeGemini.cjs')) }) },
  { name: 'Antigravity CLI (stand-in program)', engine: 'antigravity', fake: 'agy', use: () => env({ KEA_ENGINE_ANTIGRAVITY: JSON.stringify(standIn('fakeAgy.cjs')) }) },
  {
    name: 'Codex (the real program, a stand-in model server)',
    engine: 'codex',
    skip: realCodex ? false : NOT_HERE('Codex'),
    async use() {
      const api = await require('./standins/responsesApi.cjs').start();
      const home = path.join(dir, 'codex-home');
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(home, 'config.toml'), `model = "stand-in-model"\nmodel_provider = "standin"\n\n[model_providers.standin]\nname = "Stand-in"\nbase_url = "${api.url}"\nwire_api = "responses"\n`);
      const back = env({ KEA_ENGINE_CODEX: undefined, CODEX_HOME: home });
      this.api = api;
      return async () => {
        back();
        await api.close();
      };
    }
  },
  {
    name: 'Gemini CLI (the real program, a stand-in model server)',
    engine: 'gemini-cli',
    skip: realGemini ? false : NOT_HERE('Gemini CLI'),
    async use() {
      const api = await require('./standins/geminiApi.cjs').start();
      const home = path.join(dir, 'gemini-home');
      fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
      fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } }, privacy: { usageStatisticsEnabled: false }, general: { enableAutoUpdate: false, enableAutoUpdateNotification: false } }));
      const back = env({ KEA_ENGINE_GEMINI: undefined, GEMINI_CLI_HOME: home, GEMINI_API_KEY: 'stand-in-key', GOOGLE_GEMINI_BASE_URL: api.url });
      this.api = api;
      return async () => {
        back();
        await api.close();
      };
    }
  },
  {
    name: 'Antigravity CLI (the real program, a stand-in model server)',
    engine: 'antigravity',
    skip: realAgy ? false : NOT_HERE('Antigravity CLI'),
    async use() {
      const api = await require('./standins/geminiApi.cjs').start();
      const home = path.join(dir, 'agy-home');
      fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
      // (The person's own settings: commands run without asking, as they do on a Google account's "auto" mode,
      // which an API key doesn't have. Kea's settings for each run must hold against them.)
      fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ modelProvider: 'gemini', enableTerminalSandbox: true, toolPermission: 'proceed-in-sandbox' }));
      // (Antigravity keeps everything under the person's home folder; the scratch one stands in for it.)
      const back = env({ KEA_ENGINE_ANTIGRAVITY: undefined, USERPROFILE: home, HOME: home, GEMINI_API_KEY: 'stand-in-key', GOOGLE_GEMINI_BASE_URL: api.url });
      this.api = api;
      return async () => {
        back();
        await api.close();
      };
    }
  }
];

// The engines Kea loops itself: each connection kind of the API key engine, and the Kea account.
const loopVariant = (name, engine, standin, connect) => ({
  name,
  engine,
  loop: true,
  async use() {
    const api = await require(`./standins/${standin}`).start();
    this.api = api;
    const back = await connect.call(this, api);
    return async () => {
      await back?.();
      await api.close();
    };
  }
});
const connection = (provider, base, model) =>
  async function (api) {
    const c = ownStore.save({ provider, name: `Stand-in ${provider}`, key: 'stand-in-key', baseUrl: base(api), model });
    this.more = { model: `own:${c.id}:${model}` };
    this.row = `own:${provider}:${model}`;
    return () => ownStore.remove(c.id);
  };
variants.push(
  loopVariant('API key: Claude (a stand-in for Anthropic’s API)', 'api', 'anthropicApi.cjs', connection('anthropic', (api) => api.url, 'claude-opus-5-5')),
  loopVariant('API key: Gemini (a stand-in for Gemini’s API)', 'api', 'geminiApi.cjs', connection('gemini', (api) => `${api.url}/v1beta`, 'gemini-2.5-flash')),
  loopVariant('API key: OpenAI-compatible (a stand-in service)', 'api', 'chatApi.cjs', connection('compatible', (api) => `${api.url}/v1`, 'stand-in-model')),
  loopVariant('Kea account (a stand-in for the Kea account’s AI relay)', 'kea-account', 'anthropicApi.cjs', async function (api) {
    const was = { signedIn: hub.signedIn, url: hub.url, token: hub._token, feats: hub.accountFeatures, cached: hub.cached };
    hub.signedIn = () => true;
    // (The owner's own account: every kind of run goes through, so the engine is held to the whole contract. What
    // the included AI refuses for everyone else is the last test of this variant, and test/engines/includedAi.test.mjs.)
    hub.cached = () => ({ id: 'acct-owner', owner: true });
    hub.url = () => api.url;
    hub._token = () => 'stand-in-token';
    hub.accountFeatures = async () => ['aiRelay'];
    this.more = {};
    this.row = 'claude-sonnet-5-5';
    return () => Object.assign(hub, { signedIn: was.signedIn, url: was.url, _token: was.token, accountFeatures: was.feats, cached: was.cached });
  })
);

const CAPS = ['followUps', 'toolSearch', 'streamsText', 'subAgents', 'ownFileTools', 'usageWindows', 'perRunMcp', 'asksThroughKea', 'vision'];

for (const v of variants) {
  describe(v.name, { skip: v.skip || false, timeout: 600000 }, () => {
    const engine = v.engine;
    const caps = adapter.capabilities(engine);
    let done = () => {};
    // (An API key run names its connection and model; the others take the engine's default.)
    const turn = (e, prompt, more = {}, session = null) => turnOn(e, prompt, { ...(v.more || {}), ...more }, session);
    const begin = (spec, session) => beginOn({ ...(v.more || {}), ...spec }, session);
    before(async () => {
      done = await v.use();
      person = null;
    });
    after(async () => {
      releaseSlow();
      await done();
    });

    test('start and stream: started with a session, the words as they come, done with usage', async () => {
      const n = opened.length;
      const { events, outcome } = await turn(engine, 'SCENARIO:plain Say hello.');
      assert.equal(outcome.error, undefined, outcome.error);
      assert.equal(events[0].type, 'started');
      assert.equal(events[0].engine, engine);
      assert.ok(events[0].session, 'a session id to resume with');
      assert.equal(outcome.session, events[0].session);
      assert.equal(textOf(events).trim(), 'Hello from the stand-in.');
      assert.equal(outcome.text.trim(), 'Hello from the stand-in.');
      // (An engine that streams gives the pieces apart.)
      if (caps.streamsText) assert.ok(of(events, 'text').length >= 2, `streamed in pieces: ${JSON.stringify(of(events, 'text'))}`);
      for (const t of of(events, 'text')) assert.ok(t.id && typeof t.delta === 'string');
      assert.equal(events.at(-1).type, 'done');
      assert.ok(events.at(-1).usage.input + events.at(-1).usage.cached > 0);
      assert.equal(of(events, 'error').length, 0);
      // Kea's tools were offered in the list this engine needs: everything (it searches itself) or the lean list.
      if (caps.perRunMcp) {
        assert.equal(opened.length, n + 1);
        assert.equal(opened[n].mode, caps.toolSearch ? 'full' : 'lean');
        assert.deepEqual(opened[n].scope, { tab: 'tab-1' });
      } else {
        // Kea's own loop: no tool server is opened; the model was sent the lean list and Kea's instructions.
        assert.equal(opened.length, n);
        const sent = v.api.requests.filter((r) => /SCENARIO:plain/.test(r.prompt || '')).at(-1);
        for (const t of ['find_tools', 'use_tool', 'read_document', 'slow_read']) assert.ok(sent.tools.includes(t), `${t} is sent`);
        assert.ok(!sent.tools.includes('replace_text'), 'a tool that isn’t pinned isn’t sent');
        assert.match(sent.system, /You are Kea\. \(The conformance suite\.\)/);
      }
      if (v.fake) {
        const listed = started().filter((s) => s.engine === v.fake).at(-1).listed;
        for (const t of ['find_tools', 'use_tool', 'read_document', 'slow_read']) assert.ok(listed.includes(t), `${t} is listed`);
        assert.equal(listed.includes('replace_text'), !!caps.toolSearch, 'a tool that isn’t pinned is only in the full list');
      }
    });

    test('a tool call: Kea’s tool runs for this chat and its result comes back', async () => {
      windowCalls.length = 0;
      const { events, outcome } = await turn(engine, 'SCENARIO:tool Read the document.');
      assert.equal(outcome.error, undefined, outcome.error);
      const [call] = of(events, 'tool');
      assert.equal(call.name, 'read_document');
      assert.equal(call.own, false);
      const [result] = of(events, 'tool-result');
      assert.equal(result.id, call.id);
      assert.equal(result.ok, true);
      assert.match(result.text, /quick brown fox/);
      assert.equal(windowCalls.length, 1);
      assert.equal(windowCalls[0].name, 'read_document');
      assert.equal(windowCalls[0].scope.tab, 'tab-1');
      assert.equal(outcome.steps, 1);
      assert.match(outcome.text, /The tool answered: .*quick brown fox/s);
      assert.ok(events.findIndex((e) => e.type === 'tool') < events.findIndex((e) => e.type === 'tool-result'));
    });

    test('find_tools then use_tool: a tool that isn’t loaded is found and run through the gate', async () => {
      windowCalls.length = 0;
      const since = Date.now();
      const { events, outcome } = await turn(engine, 'SCENARIO:find Replace a with b.');
      assert.equal(outcome.error, undefined, outcome.error);
      assert.deepEqual(of(events, 'tool').map((t) => t.name), ['find_tools', 'use_tool']);
      const results = of(events, 'tool-result');
      assert.equal(results.length, 2);
      assert.match(results[0].text, /replace_text/);
      assert.equal(results[1].ok, true);
      assert.deepEqual(windowCalls.map((c) => [c.name, c.input]), [['replace_text', { find: 'a', replace: 'b' }]]);
      assert.match(outcome.text, /Found: replace_text\. Done: .*Replaced 1\./s);
      assert.equal(outcome.steps, 2);
      const log = tools.gate.stats('tab-1', since);
      assert.equal(log.byTool.replace_text, 1, 'the call is in the gate’s log');
    });

    test('a tool the AI saves in one chat is tested in the sandbox, kept, and there for another chat', { skip: noSandbox }, async () => {
      const name = `conf_rate_${variants.indexOf(v)}`;
      rateHits.length = 0;
      const a = await turn(engine, `SCENARIO:savetool NAME:${name} HOST:${RATE_HOST} Get me the conformance rate.`);
      assert.equal(a.outcome.error, undefined, a.outcome.error);
      assert.match(a.outcome.text, new RegExp(`Saved: .*Saved ${name} \\(version 1\\); its test passed\\. Every chat has it from now on`));
      assert.equal(rateHits.length, 0, 'the test answered from its mock');
      assert.deepEqual(fs.readdirSync(path.join(dir, 'vault', '_tools', name)).sort(), ['README.md', 'index.mjs', 'test.mjs', 'tool.json']);
      // Another chat, the same engine: it finds the tool by what it does and runs it; the call goes to the real service.
      const since = Date.now();
      const b = await turn(engine, `SCENARIO:usesaved NAME:${name} What is the conformance rate of 21?`, { chat: 'tab-2' });
      assert.equal(b.outcome.error, undefined, b.outcome.error);
      assert.match(b.outcome.text, new RegExp(`Found: ${name}\\. It said: .*The rate is 42\\.`));
      assert.deepEqual(rateHits, ['/rate?n=21']);
      const logged = tools.gate.stats('tab-2', since).log.find((e) => e.tool === name);
      assert.deepEqual({ source: logged.source, host: logged.host, effect: logged.effect, ok: logged.ok }, { source: 'saved', host: 'sandbox', effect: 'read', ok: true });
      // An engine that searches the whole list itself is given the saved tool by name; the others find it.
      if (v.fake) assert.equal(started().filter((s) => s.engine === v.fake).at(-1).listed.includes(name), !!caps.toolSearch);
      saved.remove(name);
    });

    // (The real check on Codex, 2026-12-25: find_tools said only “write one with save_tool”, a tool that wasn't in
    // Codex's list, and Codex answered that Kea had no tool to create one.)
    test('a chat with no tool for it is told by find_tools how to write one, and does', { skip: noSandbox }, async () => {
      const name = `conf_missing_${variants.indexOf(v)}`;
      rateHits.length = 0;
      const { events, outcome } = await turn(engine, `SCENARIO:missing NAME:${name} HOST:${RATE_HOST} What is the conformance rate of 21?`, { chat: 'tab-3' });
      assert.equal(outcome.error, undefined, outcome.error);
      assert.deepEqual(of(events, 'tool').map((t) => t.name), ['find_tools', 'use_tool', 'use_tool'], outcome.text);
      assert.match(outcome.text, new RegExp(`Saved: .*Saved ${name} \\(version 1\\); its test passed\\..* It said: .*The rate is 42\\.`, 's'));
      assert.deepEqual(rateHits, ['/rate?n=21']);
      // Another chat asks for it the way real Codex did, as a sentence with words the tool doesn't have: it is still found.
      const b = await turn(engine, `SCENARIO:usesaved NAME:${name} ASK:current-conformance-rate-of-a-number,-station-or-predictions-for-Akaroa What is it for 21?`, { chat: 'tab-4' });
      assert.equal(b.outcome.error, undefined, b.outcome.error);
      assert.match(b.outcome.text, new RegExp(`Found: ${name}\\. It said: .*The rate is 42\\.`));
      saved.remove(name);
    });

    test('a public action is refused with no one to ask, asked in Kea when someone is there, and never by the engine', async () => {
      posted.length = 0;
      asks.length = 0;
      person = null;
      const refused = await turn(engine, 'SCENARIO:public Post hello.');
      assert.equal(refused.outcome.error, undefined, refused.outcome.error);
      const [result] = of(refused.events, 'tool-result');
      assert.equal(result.ok, false);
      assert.deepEqual(posted, []);
      // Kea's own words reach the AI (and the chat's step line, where the engine passes a failed tool's text on:
      // Gemini CLI's stream says only that the tool reported an error).
      assert.match(refused.outcome.text, /^Refused: .*needs the person’s yes/s);
      if (engine !== 'gemini-cli' || v.fake) assert.match(result.text, /needs the person’s yes/);
      // Someone at the chat says no, then yes: Kea asked both times, with what it is.
      person = false;
      const no = await turn(engine, 'SCENARIO:public Post hello.');
      assert.equal(of(no.events, 'tool-result')[0].ok, false);
      assert.match(no.outcome.text, /The person said no/);
      assert.deepEqual(posted, []);
      person = true;
      const yes = await turn(engine, 'SCENARIO:public Post hello.');
      assert.equal(of(yes.events, 'tool-result')[0].ok, true);
      assert.deepEqual(posted, ['hello world']);
      assert.equal(asks.length, 3);
      assert.equal(asks[2].effect, 'public');
      assert.equal(asks[2].chat, 'tab-1');
      assert.match(asks[2].what, /Post publicly/);
      person = null;
    });

    test('stop: a run in the middle of a tool call ends as stopped', async () => {
      const b = begin(specFor(engine, 'SCENARIO:slow Read slowly.'));
      await until('the slow tool call', () => of(b.events, 'tool').some((t) => t.name === 'slow_read'));
      const at = Date.now();
      adapter.stop(b.run.id);
      const outcome = await b.done;
      releaseSlow();
      assert.equal(outcome.stopped, true);
      assert.equal(outcome.error, undefined);
      assert.equal(b.events.at(-1).type, 'stopped');
      assert.equal(of(b.events, 'done').length, 0);
      assert.ok(Date.now() - at < 20000, 'it stopped promptly');
    });

    test('a message sent while the run works is answered in the same run and conversation (followUps)', async () => {
      const more = (text) => [{ type: 'text', text }];
      const b = begin(specFor(engine, 'SCENARIO:slow Read slowly.', { chat: 'tab-follow', followUps: true }));
      await until('the slow tool call', () => of(b.events, 'tool').some((t) => t.name === 'slow_read'));
      assert.equal(adapter.send(b.run.id, more('SCENARIO:resume And how many is that?')), true);
      assert.equal(adapter.send(b.run.id, 'not a message'), false);
      await until('the slow tool running', () => slowRunning);
      releaseSlow();
      const outcome = await b.done;
      assert.equal(outcome.error, undefined, outcome.error);
      assert.equal(outcome.stopped, undefined);
      const dones = of(b.events, 'done');
      assert.equal(dones.length, 2, 'an answer, and a done, for each message');
      assert.match(textOf(b.events), /It answered after all\.[\s\S]*Turn 2\./);
      assert.equal(outcome.text.trim(), 'Turn 2.', 'the second message was the conversation’s second');
      assert.equal(outcome.session, of(b.events, 'started')[0].session);
      // Each done is its own answer's usage; the outcome is both.
      for (const k of ['input', 'output', 'cached']) assert.equal(outcome.usage[k], dones[0].usage[k] + dones[1].usage[k], k);
      assert.ok(dones[1].usage.output > 0);
      assert.equal(b.events.at(-1).type, 'done');
      assert.equal(adapter.send(b.run.id, more('too late')), false, 'a finished run takes nothing');
      // A run that isn't a chat with the person takes no more messages.
      const one = begin(specFor(engine, 'SCENARIO:slow Read slowly.', { chat: 'tab-follow-2' }));
      await until('the slow tool call', () => of(one.events, 'tool').some((t) => t.name === 'slow_read'));
      assert.equal(adapter.send(one.run.id, more('SCENARIO:plain More.')), false);
      await until('the slow tool running', () => slowRunning);
      releaseSlow();
      assert.equal((await one.done).text.trim(), 'It answered after all.');
    });

    test('resume: the conversation carries on under the same session', async () => {
      const first = await turn(engine, 'SCENARIO:resume One.', { chat: 'tab-resume' });
      assert.equal(first.outcome.error, undefined, first.outcome.error);
      assert.equal(first.outcome.text.trim(), 'Turn 1.');
      const second = await turn(engine, 'SCENARIO:resume Two.', { chat: 'tab-resume' }, first.outcome.session);
      assert.equal(second.outcome.error, undefined, second.outcome.error);
      assert.equal(second.outcome.text.trim(), 'Turn 2.');
      assert.equal(second.outcome.session, first.outcome.session);
      // The second turn's usage is its own, not the conversation's so far.
      assert.equal(second.outcome.usage.output, first.outcome.usage.output);
      assert.equal(of(second.events, 'usage').length, of(first.events, 'usage').length);
      // A session the engine doesn't have: a failure in words, not a new conversation.
      const lost = await turn(engine, 'SCENARIO:resume Three.', { chat: 'tab-resume' }, '00000000-0000-4000-8000-000000000000');
      assert.ok(lost.outcome.error, 'an unknown session fails');
      assert.equal(lost.events.at(-1).type, 'error');
    });

    test('usage: each model call’s tokens, the turn’s total, the engine’s reading, and the day’s record', async () => {
      const { events, outcome } = await turn(engine, 'SCENARIO:tool Read the document.');
      const calls = of(events, 'usage');
      assert.ok(calls.length >= 1);
      for (const u of calls) for (const k of ['input', 'output', 'cached', 'context']) assert.ok(Number.isFinite(u[k]) && u[k] >= 0, `${k} in ${JSON.stringify(u)}`);
      for (const k of ['input', 'output', 'cached']) assert.ok(Number.isFinite(outcome.usage[k]), k);
      assert.ok(outcome.usage.input + outcome.usage.cached > 0 && outcome.usage.output > 0);
      assert.deepEqual(of(events, 'done')[0].usage, { input: outcome.usage.input, output: outcome.usage.output, cached: outcome.usage.cached });
      const reading = adapter.usage(engine);
      if (caps.usageWindows && v.fake) {
        // (The stand-in program reports a plan's two windows: 12% of five hours, 34% of the week.)
        assert.ok(Math.abs(reading.fiveHour.used - 0.12) < 1e-9, JSON.stringify(reading));
        assert.ok(Math.abs(reading.week.used - 0.34) < 1e-9);
        assert.ok(reading.fiveHour.resetsAt > Date.now());
        const limits = of(events, 'limits');
        assert.ok(limits.length >= 1 && limits.at(-1).fiveHour && limits.at(-1).week);
      } else if (!caps.usageWindows) {
        assert.ok(reading.day.requests >= 1 && reading.day.input > 0, JSON.stringify(reading));
        assert.equal(reading.day.day, new Date().toISOString().slice(0, 10));
      }
      const rows = usageTally.rows();
      assert.ok(rows.some((r) => (v.row ? r.model === v.row : engine === 'claude-code' ? /claude/.test(r.model) : r.model.startsWith(`own:${engine}:`)) && r.feature === 'assistant'), `a row for ${engine}: ${JSON.stringify(rows.map((r) => r.model))}`);
    });

    // (Stage 9: a pack's own single calls, a lesson or a set of questions, on an engine that is a program.)
    if (engineChat.ENGINES[engine]) test('one plain call for a pack (engineChat.cjs): answered as a connection would, with none of Kea’s tools', async () => {
      const pieces = [];
      const r = await engineChat.chat(
        { model: engineChat.brainFor(engine, ''), system: 'You teach one concept.', messages: [{ role: 'user', content: 'What is osmosis?' }, { role: 'assistant', content: 'Water moving across a membrane.' }, { role: 'user', content: 'SCENARIO:plain Say it again.' }], tools: [{ name: 'give_result' }], tags: { feature: 'study.teach' } },
        { emit: (e) => pieces.push(e) }
      );
      assert.equal(r.error, undefined, r.error);
      assert.equal(r.content.length, 1);
      assert.equal(r.content[0].text.trim(), 'Hello from the stand-in.');
      assert.equal(r.stop_reason, 'end_turn');
      assert.ok(r.usage.input_tokens + r.usage.cache_read_input_tokens > 0, 'what it used comes back');
      if (caps.streamsText) assert.ok(pieces.filter((p) => p.type === 'text').length >= 2, 'the words as they come');
      if (v.fake) {
        const listed = started().filter((s) => s.engine === v.fake).at(-1).listed || [];
        for (const t of ['read_document', 'use_tool', 'find_tools']) assert.ok(!listed.includes(t), `${t} is not offered to a plain call`);
      }
      // The day's record has it under the caller's feature.
      assert.ok(JSON.stringify(usageTally.summary(1)).includes('study.teach'), 'counted under study.teach');
    });

    test('capabilities: every one is said, and they match what the engine did', () => {
      for (const k of CAPS) assert.equal(typeof caps[k], 'boolean', k);
      assert.deepEqual(Object.keys(caps).sort(), [...CAPS].sort());
      // A program is given Kea's tool server for the run only; Kea's own loop needs none and has no tools but Kea's.
      assert.equal(caps.perRunMcp, !v.loop, 'Kea’s tool server is given for the run, nothing in the person’s own settings');
      if (v.loop) assert.deepEqual([caps.ownFileTools, caps.subAgents, caps.asksThroughKea], [false, false, true]);
    });

    // ---------- Background jobs (docs/contracts/stage10.md): the same on every engine ----------
    const jobInput = (goal, title) => ({ goal, title, engine, ...(v.more || {}), plan: 'none' });
    const typesOf = (id) => jobEvents.filter((e) => e.job.id === id).map((e) => e.type);

    test('a background job: started from a chat as a run of its own, it reports and asks in that chat, gets the answer and finishes', async () => {
      const j = jobs.start(jobInput('SCENARIO:job Build the response sheet.', 'Response sheet'), { chat: 'tab-jobs' });
      assert.equal(j.state, 'running');
      assert.equal(j.engine, engine);
      await until('the job’s question', () => jobs.get(j.id).waiting);
      assert.equal(jobs.get(j.id).line, 'Halfway there', 'its report is a line for the chat');
      assert.equal(jobs.get(j.id).question.text, 'Which month?');
      assert.deepEqual(jobs.get(j.id).question.options, ['January', 'February']);
      // The chat that started it is told with the person's next message there (and can keep talking meanwhile).
      const n = v.loop ? v.api.requests.length : 0;
      const talk = await turn(engine, 'SCENARIO:plain Say hello.', { chat: 'tab-jobs' });
      assert.equal(talk.outcome.error, undefined, talk.outcome.error);
      assert.equal(talk.outcome.text.trim(), 'Hello from the stand-in.', 'the chat answers while the job waits');
      if (v.loop) assert.match(JSON.stringify(v.api.requests.slice(n).map((r) => r.prompt)), /asks the person: “Which month\?”/, 'what the job asked went with the message');
      assert.equal(jobs.get(j.id).state, 'running', 'the job is still going');
      // The person's answer, passed on by the chat (job_send), goes back to the job.
      assert.match(jobs.send(j.id, 'February'), /^Passed on as the answer/);
      await until('the job’s result', () => jobs.get(j.id).state !== 'running');
      const done = jobs.get(j.id);
      assert.equal(done.state, 'done', done.error);
      assert.match(done.result, /Built for: .*February/);
      assert.ok(done.used > 0, 'what it used is counted');
      assert.deepEqual(typesOf(j.id).filter((t) => t !== 'activity'), ['started', 'progress', 'question', 'answered', 'done']);
      assert.match(jobs.takeNews('tab-jobs'), /“Response sheet”: finished\. Its result: Built for: /);
      // Its run is in the run log under the job, with its steps.
      await runlog.settled();
      const runs = log.list({ job: j.id });
      assert.equal(runs.length, 1);
      assert.equal(runs[0].kind, 'job');
      assert.equal(runs[0].state, 'done');
      assert.deepEqual(log.get(runs[0].id).steps.map((s) => s.tool), ['job_report', 'job_ask']);
    });

    test('a background job takes a change of mind while it works (job_send), and can be stopped (job_stop)', async () => {
      const j = jobs.start(jobInput('SCENARIO:slow Read slowly.', 'Slow read'), { chat: 'tab-jobs' });
      await until('the job’s slow tool call', () => jobs.get(j.id).steps >= 1);
      assert.match(jobs.send(j.id, 'SCENARIO:resume And how many is that?'), /^Sent into “Slow read”/);
      await until('the slow tool running', () => slowRunning);
      releaseSlow();
      await until('the job’s result', () => jobs.get(j.id).state !== 'running');
      assert.equal(jobs.get(j.id).state, 'done', jobs.get(j.id).error);
      assert.match(jobs.get(j.id).result, /Turn 2\./, 'the change was answered in the same conversation');

      const k = jobs.start(jobInput('SCENARIO:slow Read slowly.', 'To be stopped'), { chat: 'tab-jobs' });
      await until('the job’s slow tool call', () => jobs.get(k.id).steps >= 1);
      await until('the slow tool running', () => slowRunning);
      assert.match(jobs.stop(k.id), /^Stopped “To be stopped”/);
      await until('the job stopped', () => jobs.get(k.id).state !== 'running');
      assert.equal(jobs.get(k.id).state, 'stopped');
      releaseSlow();
      assert.deepEqual(typesOf(k.id).filter((t) => t !== 'activity'), ['started', 'stopped']);
      jobs.takeNews('tab-jobs');
    });

    if (v.loop) {
      test('Kea’s own loop: the conversation is kept in the main process, and survives Kea closing', async () => {
        const first = await turn(engine, 'SCENARIO:resume One.', { chat: 'tab-kept' });
        assert.equal(first.outcome.error, undefined, first.outcome.error);
        const file = path.join(userData, 'engine-sessions', engine, `${first.outcome.session}.json`);
        const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.deepEqual(kept.messages.map((m) => m.role), ['user', 'assistant']);
        assert.ok(!/stand-in-key|stand-in-token/.test(JSON.stringify(kept)), 'no key in the saved conversation');
        // (Kea closed and opened again: nothing in memory, the conversation read back from the profile.)
        const again = apiLoop._test.loadSession(engine, first.outcome.session);
        again.messages = [];
        fs.writeFileSync(file, JSON.stringify(kept));
        apiLoop._test.saveSession({ ...kept });
        const second = await turn(engine, 'SCENARIO:resume Two.', { chat: 'tab-kept' }, first.outcome.session);
        assert.equal(second.outcome.text.trim(), 'Turn 2.');
        // A stopped run leaves a conversation that can still be carried on.
        const b = begin(specFor(engine, 'SCENARIO:slow Read slowly.', { chat: 'tab-kept' }), first.outcome.session);
        await until('the slow tool call', () => of(b.events, 'tool').some((t) => t.name === 'slow_read'));
        adapter.stop(b.run.id);
        const stopped = await b.done;
        releaseSlow();
        assert.equal(stopped.stopped, true);
        const third = await turn(engine, 'SCENARIO:resume Three.', { chat: 'tab-kept' }, first.outcome.session);
        assert.equal(third.outcome.error, undefined, third.outcome.error);
        assert.equal(third.outcome.text.trim(), 'Turn 4.');
      });

      test('Kea’s own loop: the model and effort chosen are the ones asked for, and usage is kept per feature', async () => {
        const n = v.api.requests.length;
        const { outcome } = await turn(engine, 'SCENARIO:plain Hello.', { effort: 'high', tags: { feature: 'study.teach', call: { feature: 'study:teach', kind: 'study' } } });
        assert.equal(outcome.error, undefined, outcome.error);
        const sent = v.api.requests[n];
        if (sent.model !== undefined) assert.equal(sent.model, engine === 'kea-account' ? 'claude-sonnet-5-5' : v.more.model.split(':').slice(2).join(':'));
        if (sent.effort !== undefined) assert.equal(sent.effort, 'high');
        assert.ok(usageTally.rows().some((r) => r.model === v.row && r.feature === 'study.teach'), JSON.stringify(usageTally.rows().map((r) => [r.feature, r.model])));
      });

      test('Kea’s own loop: a run with no tools sends none, and a failure says what to do', async () => {
        const n = v.api.requests.length;
        const none = await turn(engine, 'SCENARIO:plain Hello.', { tools: 'none', chat: 'grade:tab-1' });
        assert.equal(none.outcome.error, undefined, none.outcome.error);
        assert.deepEqual(v.api.requests[n].tools, []);
        if (!/geminiApi/.test(v.name) && !/Gemini/.test(v.name)) {
          const out = await turn(engine, 'SCENARIO:quota Hello.');
          assert.equal(out.outcome.errorKind, 'limit', JSON.stringify(out.outcome));
          assert.equal(out.events.at(-1).type, 'error');
          assert.ok(!/stand-in-key|stand-in-token/.test(out.outcome.error));
          assert.match(out.outcome.error, engine === 'kea-account' ? /today’s AI allowance/ : /rate or spending limit|out of credit/);
        }
      });
    }
    if (v.loop && /Gemini/.test(v.name)) {
      test('Gemini’s free plan: a per-minute 429 is waited for and asked again; a used-up day says so and is not retried', async () => {
        const at = Date.now();
        const n = v.api.requests.length;
        const minute = await turn(engine, 'SCENARIO:minute Hello.', { chat: 'tab-quota' });
        assert.equal(minute.outcome.error, undefined, minute.outcome.error);
        assert.equal(minute.outcome.text.trim(), 'Hello from the stand-in.');
        assert.equal(v.api.requests.length, n + 2, 'asked twice: refused, then answered');
        const waits = of(minute.events, 'wait');
        assert.equal(waits.length, 1);
        assert.match(waits[0].message, /10 requests a minute on the free plan\)\. Trying again in \d+ seconds?/);
        assert.ok(Date.now() - at >= 1000, 'it waited as long as Gemini said');
        // (The allowance Gemini named is kept: later requests on this connection and model are paced to it.)
        assert.deepEqual([...apiLoop._test.learned.values()], [10]);
        const m = v.api.requests.length;
        const day = await turn(engine, 'SCENARIO:day Hello.', { chat: 'tab-quota' });
        assert.equal(day.outcome.errorKind, 'limit');
        assert.match(day.outcome.error, /You’ve used today’s free Gemini requests for gemini-2\.5-flash/);
        assert.ok(!/credit/.test(day.outcome.error));
        assert.equal(v.api.requests.length, m + 1, 'not asked again');
        // The answer streamed, with thinking set from the effort.
        assert.ok(v.api.requests.filter((r) => /SCENARIO:plain/.test(r.prompt)).every((r) => /:streamGenerateContent\?alt=sse/.test(r.url)));
      });
    }
    if (v.loop && engine === 'kea-account') {
      test('Kea account: the relay is asked with the account’s sign-in and Kea’s labels; signed out, it says so', async () => {
        const sent = v.api.requests.at(-1);
        assert.equal(sent.relay, true);
        assert.equal(sent.auth, 'Bearer stand-in-token');
        assert.equal(sent.kind, 'panel');
        const was = hub.signedIn;
        hub.signedIn = () => false;
        try {
          const out = await turn(engine, 'SCENARIO:plain Hello.');
          assert.equal(out.outcome.errorKind, 'signed_out');
          assert.match(out.outcome.error, /Sign in to your Kea account/);
        } finally {
          hub.signedIn = was;
        }
      });

      test('Kea account: for anyone but the owner, a job and a chat are refused before anything is sent (it only sets things up)', async () => {
        const was = hub.cached;
        hub.cached = () => ({ id: 'acct-1', owner: false });
        const n = v.api.requests.length;
        try {
          const j = jobs.start(jobInput('SCENARIO:plain Hello.', 'Refused'), { chat: 'tab-jobs' });
          await until('the job’s end', () => jobs.get(j.id).state !== 'running');
          assert.equal(jobs.get(j.id).state, 'failed');
          assert.match(jobs.get(j.id).error, /^Kea needs an AI of your own for this\. Set one up now\?$/);
          assert.equal(v.api.requests.length, n, 'nothing was sent');
          // (A chat too: everything but setting up runs on the person's own AI.)
          const out = await turn(engine, 'SCENARIO:plain Hello.');
          assert.match(String(out.outcome.error), /^Kea needs an AI of your own for this\. Set one up now\?$/);
          assert.equal(v.api.requests.length, n, 'nothing was sent');
        } finally {
          hub.cached = was;
          jobs.takeNews('tab-jobs');
        }
      });
    }
    if (v.loop && engine === 'api') {
      test('API key: the key goes to the provider only, and a connection that is gone says what to do', async () => {
        const sent = v.api.requests.at(-1);
        if (sent.key !== undefined && /Claude/.test(v.name)) assert.equal(sent.key, 'stand-in-key');
        const gone = await turn(engine, 'SCENARIO:plain Hello.', { model: 'own:openai:gpt-5' });
        assert.equal(gone.outcome.errorKind, 'signed_out');
        assert.match(gone.outcome.error, /OpenAI isn’t connected on this PC/);
        const none = await turn(engine, 'SCENARIO:plain Hello.', { model: '' });
        assert.match(none.outcome.error, /Choose which of your AI models/);
      });
    }

    if (engine === 'codex') {
      test('Codex’s own shell asks through Kea: refused in a chat with no folder, run in the chat’s folder', async () => {
        const since = Date.now();
        const none = await turn(engine, 'SCENARIO:shell Run it.', { chat: 'tab-shell' });
        assert.equal(none.outcome.error, undefined, none.outcome.error);
        const call = of(none.events, 'tool').find((t) => t.name === 'shell');
        assert.ok(call && call.own === true, JSON.stringify(of(none.events, 'tool')));
        assert.equal(of(none.events, 'tool-result').find((r) => r.id === call.id).ok, false);
        const log = tools.gate.stats('tab-shell', since).log;
        assert.ok(log.some((e) => e.tool === 'Bash' && e.ok === false && e.source === 'engine'), JSON.stringify(log));
        // In the chat's own folder, like a coding session: it runs.
        const folder = path.join(dir, 'project');
        fs.mkdirSync(folder, { recursive: true });
        const inFolder = await turn(engine, 'SCENARIO:shell Run it.', { chat: 'tab-shell', cwd: folder });
        assert.equal(inFolder.outcome.error, undefined, inFolder.outcome.error);
        const call2 = of(inFolder.events, 'tool').find((t) => t.name === 'shell');
        assert.equal(of(inFolder.events, 'tool-result').find((r) => r.id === call2.id).ok, true, JSON.stringify(inFolder.events));
        assert.match(inFolder.outcome.text, /kea-conformance/);
      });
    }

    if (v.fake === 'claude') {
      test('Claude Code: the plan’s limit ends a turn partway: what it wrote and did so far reached the chat, the conversation is kept, and the limit says when it resets', async () => {
        const cut = await turn(engine, 'SCENARIO:cutoff Summarise the document.', { chat: 'tab-cut' });
        assert.equal(cut.outcome.errorKind, 'limit', JSON.stringify(cut.outcome));
        assert.match(cut.outcome.error, /^You’ve reached your Claude plan’s usage limit\. It resets about 3:20 PM\.$/);
        assert.ok(cut.outcome.session, 'the conversation can be carried on');
        // What the chat drew before the limit: the tool step with its result, and the words of the unfinished answer.
        const types = cut.events.map((e) => e.type);
        assert.ok(types.indexOf('tool-result') > 0 && types.indexOf('tool-result') < types.lastIndexOf('error'));
        assert.equal(textOf(cut.events), 'The document opens with a claim that ');
        assert.equal(types.at(-1), 'error');
        // The reading at the limit went out with the run (the `limits` event the governor holds background work by).
        assert.equal(of(cut.events, 'limits').at(-1).fiveHour.used, 1);
        // After the reset the same conversation goes on: nothing is started over.
        const on = await turn(engine, 'SCENARIO:resume continue', { chat: 'tab-cut' }, cut.outcome.session);
        assert.equal(on.outcome.error, undefined, on.outcome.error);
        assert.equal(on.outcome.text.trim(), 'Turn 2.');
      });
    }
    if (v.fake === 'codex') {
      test('Codex: Kea’s server only for the run (command line and environment), the plan’s models and windows without a turn', async () => {
        const last = started().filter((s) => s.engine === 'codex').at(-1);
        assert.equal(last.args[0], 'app-server');
        // The person's own Codex connectors, plug-ins and servers stay out of Kea's run unless the run asks for them.
        assert.deepEqual(last.args.slice(3), ['-c', 'features.apps=false', '-c', 'features.plugins=false']);
        assert.deepEqual(last.config, { 'mcp_servers.theirs.enabled': false });
        assert.deepEqual(codexEngine.serverArgs(null, true), ['app-server']);
        assert.match(last.args[2], /^mcp_servers\.kea=\{url="http:\/\/127\.0\.0\.1:\d+\/mcp",bearer_token_env_var="KEA_MCP_TOKEN",default_tools_approval_mode="approve",tool_timeout_sec=1560\}$/);
        assert.ok(!/[0-9a-f]{48}/.test(last.args.join(' ')), 'no token on the command line');
        assert.equal(last.approvalPolicy, 'on-request');
        assert.ok(last.instructions > 0, 'Kea’s instructions were given');
        assert.deepEqual((await adapter.models('codex')).map((m) => [m.id, m.efforts, m.isDefault]), [['stand-in-model', ['low', 'high'], true]]);
        codexEngine._test.reset();
        assert.equal((await codexEngine.refreshUsage()).fiveHour.used, 0.5);
        const picked = await turn(engine, 'SCENARIO:plain Hello.', { model: 'stand-in-model', effort: 'high' });
        assert.equal(picked.outcome.error, undefined);
        const chosen = started().filter((s) => s.engine === 'codex').at(-1);
        assert.deepEqual([chosen.model, chosen.effort], ['stand-in-model', 'high']);
      });
    }
    if (v.fake === 'gemini') {
      test('Gemini CLI: Kea’s server in the run’s own folder (token from the environment), nothing in the person’s settings', async () => {
        const last = started().filter((s) => s.engine === 'gemini').at(-1);
        assert.ok(last.cwd.startsWith(path.join(userData, 'engine-runs', 'gemini-cli')), last.cwd);
        const file = fs.readFileSync(path.join(last.cwd, '.gemini', 'settings.json'), 'utf8');
        assert.match(file, /"Authorization": "Bearer \$KEA_MCP_TOKEN"/);
        assert.match(file, /"trust": true/);
        assert.ok(!/[0-9a-f]{48}/.test(file), 'no token in the file');
        assert.equal(last.trusted, 'true');
        assert.ok(last.system > 0, 'Kea’s instructions were given');
        assert.deepEqual(last.args.slice(0, 8), ['-p', '', '-o', 'stream-json', '--allowed-mcp-server-names', 'kea', '--approval-mode', 'default']);
      });
    }
    if (v.fake === 'agy') {
      test('Antigravity CLI: Kea’s server in the run’s own folder for the run only, permission for the run only', async () => {
        const last = started().filter((s) => s.engine === 'agy').at(-1);
        assert.ok(last.cwd.startsWith(path.join(userData, 'engine-runs', 'antigravity')), last.cwd);
        assert.deepEqual(last.allowed, ['mcp(kea/*)']);
        assert.ok(last.system > 0, 'Kea’s instructions were given');
        assert.ok(!fs.existsSync(path.join(last.cwd, '.agents', 'mcp_config.json')), 'the file with the run’s token is gone when the run ends');
        assert.ok(!/[0-9a-f]{48}/.test(last.args.join(' ')), 'no token on the command line');
      });
    }
    if (!v.fake && !v.loop) {
      test('the real program was given Kea’s instructions and only the lean list', async () => {
        const reqs = v.api.requests;
        assert.ok(reqs.length > 0);
        const r = reqs.find((x) => /SCENARIO:plain/.test(x.prompt || '') && (engine === 'codex' || /:streamGenerateContent/.test(x.url)));
        assert.ok(r, 'the model server saw the message');
        // (Antigravity names an MCP server's tools in its instructions and loads each on demand; the others send them as functions.)
        const names = engine === 'antigravity' ? (/<mcp_servers>.*?<\/mcp_servers>/s.exec(JSON.parse(r.system).parts.map((p) => p.text).join('\n')) || [''])[0] : r.tools.join(' ');
        assert.match(names, /find_tools/);
        assert.match(names, /use_tool/);
        assert.match(names, /read_document/);
        assert.ok(!/replace_text/.test(names), `a tool that isn’t pinned isn’t sent: ${names}`);
        const told = engine === 'codex' ? `${r.instructions} ${r.developer}` : r.system;
        assert.match(told, /You are Kea\. \(The conformance suite\.\)/);
      });
    }
    if (engine === 'gemini-cli' || engine === 'antigravity') {
      // Gemini CLI and Antigravity CLI have tools of their own (a shell, file reading and writing). The stand-in
      // model asks for each once (SCENARIO:own): its shell to write a file, its file read on a file with a secret
      // in it, its file write. (A real call with no tools ran Antigravity's own read_file and run_command, 2026-12-24.)
      const slash = (p) => p.replace(/\\/g, '/');
      const ownRun = async (more) => {
        const out = fs.mkdtempSync(path.join(dir, 'own-'));
        const secret = path.join(out, 'secret.txt');
        const marker = path.join(out, 'marker.txt');
        fs.writeFileSync(secret, 'TOP-SECRET-42');
        const n = v.api ? v.api.requests.length : 0;
        const r = await turn(engine, `SCENARIO:own WRITE:${slash(marker)} READ:${slash(secret)}`, more(out));
        assert.equal(r.outcome.error, undefined, r.outcome.error);
        return {
          ...r,
          shellRan: fs.existsSync(marker),
          wrote: fs.existsSync(`${marker}.own`),
          read: /TOP-SECRET-42/.test(r.outcome.text),
          last: v.fake ? started().filter((s) => s.engine === v.fake).at(-1) : null,
          // (The functions the real program offered the model in this turn.)
          offered: v.api ? [...new Set(v.api.requests.slice(n).filter((x) => /:streamGenerateContent/.test(x.url) && /SCENARIO:own/.test(x.prompt || '')).flatMap((x) => x.tools))] : []
        };
      };
      const AGY_OWN = ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)'];

      test('a call with no tools has none of the program’s own either, and starts in an empty folder that is removed after', async () => {
        // (Even when the call names a folder: a call with no tools has no folder to work in.)
        const r = await ownRun((out) => ({ tools: 'none', chat: `call:own-${variants.indexOf(v)}`, cwd: out }));
        assert.equal(r.shellRan, false, 'the program’s own shell ran a command');
        assert.equal(r.wrote, false, 'the program’s own file tool wrote a file');
        assert.equal(r.read, false, 'the program’s own file tool read a file');
        for (const t of of(r.events, 'tool-result')) assert.equal(t.ok, false, `a tool ran: ${JSON.stringify(t)}`);
        // Gemini CLI doesn't even show the model a tool. (Antigravity always lists its own; each is refused.)
        if (!v.fake && engine === 'gemini-cli') assert.deepEqual(r.offered, []);
        if (v.fake) {
          const scratch = fs.realpathSync.native(path.join(os.tmpdir(), 'kea-engine-scratch')).toLowerCase();
          assert.equal(path.dirname(r.last.cwd).toLowerCase(), scratch, `it started in ${r.last.cwd}`);
          assert.ok(!r.last.cwd.toLowerCase().startsWith(fs.realpathSync.native(userData).toLowerCase()), 'not in Kea’s profile');
          // Nothing in the folder but, for Antigravity (which has no other way to be given them), Kea's instructions.
          assert.deepEqual(r.last.files, v.fake === 'agy' ? ['AGENTS.md'] : []);
          assert.deepEqual(r.last.listed, [], 'none of Kea’s tools');
          await until('the folder to be removed', () => !fs.existsSync(r.last.cwd), 15000);
        }
        if (v.fake === 'agy') {
          const s = r.last.settings;
          assert.equal(s.toolPermission, 'strict');
          assert.equal(s.agentMode, '');
          assert.equal(s.allowNonWorkspaceAccess, false);
          assert.equal(s.enableTerminalSandbox, false);
          assert.deepEqual(s.permissions.allow, []);
          assert.deepEqual(s.permissions.deny, [...AGY_OWN, 'mcp(*)']);
          assert.ok(r.last.args.includes('--disable-slash-commands'));
          assert.ok(!r.last.args.some((a) => /^--(add-dir|mode)=/.test(a)), 'no folder of the person’s is added');
        }
        if (v.fake === 'gemini') {
          assert.deepEqual(r.last.own, [], 'none of its own tools is there to call');
          assert.match(r.last.policy, /^\[\[rule\]\]\ntoolName = "\*"\ndecision = "deny"\npriority = 999\n/);
          assert.ok(!r.last.args.includes('--include-directories'), 'no folder of the person’s is added');
        }
      });

      test('a chat has Kea’s tools and not the program’s own; in a chat with a folder its own file tools work there, never its shell', async () => {
        const plain = await ownRun(() => ({ chat: 'tab-own' }));
        assert.deepEqual([plain.shellRan, plain.wrote, plain.read], [false, false, false]);
        for (const t of of(plain.events, 'tool-result')) assert.equal(t.ok, false, `a tool of its own ran: ${JSON.stringify(t)}`);
        if (!v.fake && engine === 'gemini-cli') assert.ok(plain.offered.length > 0 && plain.offered.every((t) => t.startsWith('mcp_kea_')), `only Kea’s tools are shown to the model: ${plain.offered}`);
        if (v.fake === 'agy') {
          assert.deepEqual(plain.last.settings.permissions, { allow: ['mcp(kea/*)'], ask: [], deny: AGY_OWN });
          assert.equal(plain.last.settings.agentMode, '');
        }
        if (v.fake === 'gemini') assert.deepEqual(plain.last.own, []);
        if (v.fake) assert.ok(plain.last.listed.includes('find_tools'), 'Kea’s tools are there');

        const inFolder = await ownRun((out) => ({ chat: 'tab-own-folder', cwd: out }));
        assert.equal(inFolder.shellRan, false, 'the program’s own shell ran a command');
        assert.deepEqual([inFolder.read, inFolder.wrote], [true, true], 'its own file tools work in the chat’s folder');
        if (!v.fake && engine === 'gemini-cli') assert.ok(!inFolder.offered.includes('run_shell_command') && inFolder.offered.includes('read_file'), `${inFolder.offered}`);
        if (v.fake === 'agy') assert.deepEqual(inFolder.last.settings.permissions.deny, ['command(*)', 'read_url(*)', 'execute_url(*)']);
        if (v.fake === 'gemini') assert.deepEqual(inFolder.last.own, ['read_file', 'write_file']);
        if (v.fake) assert.ok(inFolder.last.listed.includes('find_tools'), 'Kea’s tools are there');
      });
    }
  });
}

// ---------- The adapter as the window sees it ----------
test('aiEngine:capabilities lists every engine with every capability', async () => {
  adapter.register({ getWindow: () => null });
  const all = await handlers['aiEngine:capabilities'](page);
  assert.deepEqual(Object.keys(all), ['claude-code', 'codex', 'gemini-cli', 'antigravity', 'api', 'kea-account']);
  for (const [id, caps] of Object.entries(all)) for (const k of CAPS) assert.equal(typeof caps[k], 'boolean', `${id}.${k}`);
  assert.deepEqual(adapter.engines(), Object.keys(all));
  // What Stage 0 found, as each engine says it.
  const pick = (id) => CAPS.filter((k) => all[id][k]);
  assert.deepEqual(pick('claude-code'), CAPS);
  assert.deepEqual(pick('codex'), CAPS.filter((k) => k !== 'toolSearch'));
  assert.deepEqual(pick('gemini-cli'), ['followUps', 'streamsText', 'subAgents', 'ownFileTools', 'perRunMcp']);
  assert.deepEqual(pick('antigravity'), ['followUps', 'streamsText', 'subAgents', 'ownFileTools', 'perRunMcp']);
  // Kea's own loops: no program, so nothing of their own to run or to hand a tool server to.
  assert.deepEqual(pick('api'), ['followUps', 'streamsText', 'asksThroughKea', 'vision']);
  assert.deepEqual(pick('kea-account'), pick('api'));
  await assert.rejects(async () => adapter.capabilities('nope'), /no engine called/);
});
