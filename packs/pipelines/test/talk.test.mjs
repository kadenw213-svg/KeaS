// A pipeline built by talking, then run by itself (docs/contracts/stage12.md): Kea's side is the real thing, as in the
// engine conformance suite (test/engines/conformance.test.mjs): the adapter and each engine file, the one tool server,
// the registry and the gate, background jobs, the governor and the run log, the trigger service, and the Pipelines
// pack through the real pack loader. Only the AI is a stand-in: each engine's stand-in program
// (test/engines/standins), all asking one script what to do (brain.cjs, SCENARIO:pipeline).
//   - the chat's AI (stand-in Claude Code, then stand-in Codex) saves the design with pipeline_save: a step on Gemini
//     and a step on the AI chosen in Kea;
//   - the AI can't run it, and nothing but the person's click approves it;
//   - approved and run: each step is a background job on the AI it names (the Gemini step on stand-in Gemini);
//   - changed by the AI while it is on: its schedule waits for the person's approval, then comes back on;
//   - its schedule starts a run with nobody there.
// No account, no real AI, never the person's own settings or profile.
//   node --test packs/pipelines/test/talk.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const electron = require('../../../test/worker/electronStub.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-pipe-talk-'));
const userData = path.join(dir, 'profile');
const documents = path.join(dir, 'Documents');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(documents, { recursive: true });
Object.assign(electron._paths, { userData, appData: userData, documents });
electron.app.getVersion = () => '0.209.0';
electron.powerMonitor = { on() {} };
electron.Notification.isSupported = () => false;
process.env.KEA_SPACES_HOME = path.join(dir, 'spaces');
process.env.FAKE_ENGINE_STATE = path.join(dir, 'state');
process.env.FAKE_ENGINE_LOG = path.join(dir, 'started.jsonl');
// (As every throwaway profile: nothing syncs. Pipelines are kept in Documents here.)
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ 'scholar.cloud': 'off', 'scholar.pcSync': false, 'keaCloud.enabled': false, 'ai.engine': 'claude-code' }));
const standIn = (name) => [process.execPath, path.join(here, '..', '..', '..', 'test', 'engines', 'standins', name)];

const handlers = {};
electron.ipcMain.handle = (name, h) => (handlers[name] = h);
electron.ipcMain.removeHandler = (name) => delete handlers[name];
const page = { senderFrame: { url: 'app://kea/index.html', parent: null }, sender: { send() {}, isDestroyed: () => false } };

const settings = require('../../../electron/core/settings.cjs');
const adapter = require('../../../electron/core/engine/adapter.cjs');
const tools = require('../../../electron/core/tools/index.cjs');
const control = require('../../../electron/core/tools/server.cjs');
const claudeCode = require('../../../electron/core/engine/claudeCode.cjs');
const governor = require('../../../electron/core/governor/index.cjs');
const runlog = require('../../../electron/core/runlog/index.cjs');
const jobsIndex = require('../../../electron/core/jobs/index.cjs');
const triggers = require('../../../electron/core/jobs/pipelineTriggers.cjs');
const loader = require('../../../electron/core/packs/loader.cjs');
const { tracker } = require('../../../electron/core/tools/outbox/approvals/userAction.cjs');
const F = require('../main/folder.cjs');

// The window has nothing open: the chat is an ordinary one.
tools.windowHost._test.set({ getWindow: () => null });
tools.windowHost.request = async (kind) => (kind === 'list' ? { tools: [] } : kind === 'resources' ? { resources: [], templates: [] } : { ok: true, text: '' });
tools._test.addBuiltins();
tools._test.setAsk(async () => null);

const gov = governor.open({ file: path.join(dir, 'governor.json'), setting: (_k, d) => d, reading: () => null });
runlog.open({ dir: path.join(dir, 'runs') });
runlog.follow();
const home = { id: '', name: 'Home', dir: '' };
const jobs = jobsIndex.open({
  file: path.join(dir, 'jobs.json'),
  governor: gov,
  vault: () => ({ vault: { project: () => home, brief: { read: () => ({ text: '' }) } }, projectFor: () => '', op: async () => true }),
  said: () => '',
  emit: () => {},
  connectors: false
});
jobsIndex.follow();
triggers.register({ getWindow: () => null, wakeWindow: () => {} });
loader.load('pipelines');
const entry = require('../main/index.cjs');

// Every engine's program is its stand-in.
const realClaudeFinder = claudeCode.findClaude;
claudeCode.findClaude = async () => standIn('fakeClaude.cjs');
process.env.KEA_ENGINE_CODEX = JSON.stringify(standIn('fakeCodex.cjs'));
process.env.KEA_ENGINE_GEMINI = JSON.stringify(standIn('fakeGemini.cjs'));
// (The stand-in Gemini reads as signed in, as Kea tells it: a sign-in was chosen and one is there. A step that names
// an AI that isn't signed in runs on the chosen AI instead: test/jobs/jobs.test.mjs.)
process.env.GEMINI_CLI_HOME = path.join(dir, 'gemini-home');
fs.mkdirSync(path.join(dir, 'gemini-home', '.gemini'), { recursive: true });
fs.writeFileSync(path.join(dir, 'gemini-home', '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
fs.writeFileSync(path.join(dir, 'gemini-home', '.gemini', 'oauth_creds.json'), '{}');

after(async () => {
  claudeCode.findClaude = realClaudeFinder;
  triggers.shutdown();
  loader.unload('pipelines');
  control._test.stopServer();
  for (let i = 0; i < 20; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
});

const op = (name, args) => handlers['pipelines:op'](page, name, args);
const ok = async (name, args) => {
  const r = await op(name, args);
  assert.equal(r.ok, true, r.error);
  return r.value;
};
const until = async (what, f, ms = 90000) => {
  for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 100))) {
    const v = await f();
    if (v) return v;
  }
  assert.fail(`timed out waiting for ${what}`);
};
const startedPrograms = () => {
  try {
    return fs.readFileSync(process.env.FAKE_ENGINE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
/** One turn of a chat on an engine: what it said, and its tool calls. */
async function say(engine, chat, text) {
  const events = [];
  const run = adapter.start({ engine, chat, content: [{ type: 'text', text }], system: 'You are Kea. (The pipelines test.)', connectors: false });
  run.on((ev) => events.push(ev));
  const outcome = await run.done;
  assert.equal(outcome.error, undefined, outcome.error);
  return { text: outcome.text, calls: events.filter((e) => e.type === 'tool').map((e) => e.name), results: events.filter((e) => e.type === 'tool-result') };
}

for (const v of [
  { name: 'stand-in Claude Code', engine: 'claude-code', fake: 'claude', pipeline: 'Morning brief' },
  { name: 'stand-in Codex', engine: 'codex', fake: 'codex', pipeline: 'Evening brief' }
]) {
  describe(`a pipeline built by talking on ${v.name}, with a Gemini step`, { timeout: 600000 }, () => {
    const dirOf = () => path.join(documents, 'Kea pipelines', v.pipeline);
    let chat;
    before(() => {
      settings.set({ 'ai.engine': v.engine });
      chat = `tab-${v.fake}`;
    });

    test('the chat’s AI saves the design: a folder with a step on Gemini and a step on the AI chosen in Kea; it can’t run it', async () => {
      const r = await say(v.engine, chat, `SCENARIO:pipeline PIPELINE:${v.pipeline.replace(/ /g, '-')} Build it.`);
      assert.match(r.text, /Found: pipeline_save\./, 'find_tools finds the pipeline tools on this engine');
      assert.match(r.text, new RegExp(`Saved: Saved “${v.pipeline}” in `));
      assert.match(r.text, /It can’t run yet: the person approves it once/);
      assert.match(r.text, /Run: [\s\S]*hasn’t been approved as it is now/, 'the AI’s own pipeline_run is refused');
      const p = F.read(dirOf());
      assert.deepEqual(p.steps.map((s) => [s.id, s.engine]), [['read', 'gemini-cli'], ['brief', v.engine]], 'every step names its AI: the one left open got the AI chosen in Kea');
      assert.deepEqual(p.triggers.map((t) => [t.type, t.title]), [['schedule', 'Weekdays at 7']]);
      assert.match(p.guide, /writes the morning brief/);
      assert.deepEqual(p.builder, { engine: v.engine, model: '' }, 'what it needs is built on the builder AI (here: the chosen one)');
      const row = (await ok('list')).find((x) => x.name === v.pipeline);
      assert.deepEqual([row.approved, row.on, row.runs, row.starts], [false, false, 0, 'Weekdays at 7']);
      assert.equal(jobs.list({ all: true }).filter((j) => j.feature === 'pipeline:step').some((j) => j.title.startsWith(v.pipeline)), false, 'no step was started');
    });

    test('only the person’s click approves it; then it runs: each step a background job on the AI it names', async () => {
      // Code in the window (or anything else) asking without a click of the person's:
      const no = await op('approve', { dir: dirOf(), run: true });
      assert.deepEqual([no.ok, no.notUser], [false, true]);
      const turnOn = await op('setOn', { dir: dirOf(), on: true });
      assert.equal(turnOn.ok, false);
      assert.match(turnOn.error, /hasn’t been approved as it is now/);
      const before = startedPrograms().length;
      tracker._press();
      const yes = await ok('approve', { dir: dirOf(), on: true, run: true, chat });
      assert.deepEqual([yes.approved, yes.on], [true, true]);
      const done = await until('the run to end', async () => {
        const g = await ok('get', { dir: dirOf() });
        return g.last && g.last.state !== 'running' && g.last.state !== 'paused' ? g : null;
      });
      assert.equal(done.last.state, 'done', done.last.error);
      assert.deepEqual(done.last.steps.map((s) => [s.title, s.state, s.engine]), [['Read the news', 'done', 'gemini-cli'], ['Write the brief', 'done', v.engine]]);
      for (const s of done.last.steps) assert.equal(String(s.result).trim(), 'Hello from the stand-in.', 'what the step’s AI said last is its result');
      // The programs that were started for it: Gemini's for the first step, this engine's for the second.
      const ran = startedPrograms().slice(before).map((s) => s.engine);
      assert.deepEqual(ran, ['gemini', v.fake]);
      // Each step is one of Kea's background jobs: under the pipeline's feature name, for the person's own run ahead
      // of what runs by itself, told the pipeline's instructions and its own.
      const mine = jobs.list({ all: true }).filter((j) => j.feature === 'pipeline:step' && j.title.startsWith(v.pipeline));
      assert.deepEqual(mine.map((j) => [j.engine, j.state, j.priority, j.pack]).sort(), [['gemini-cli', 'done', 'high', 'pipelines'], [v.engine, 'done', 'high', 'pipelines']].sort());
      // The run log has both, so the dashboard has what the run used (a stand-in reports its usage like the real one).
      assert.ok(done.last.steps.every((s) => s.tokens > 0), 'each step’s tokens');
      assert.equal(typeof done.last.cost, 'number');
      assert.deepEqual([done.runs, done.approved, done.on], [1, true, true]);
      assert.ok(done.nextRun, 'on: its next run is known');
    });

    test('the AI changes it while it is on: its schedule waits for the person’s approval, then comes back on', async () => {
      // (pipeline_save again, as the chat's AI would after "run it every minute instead".)
      const row = (await ok('list')).find((x) => x.name === v.pipeline);
      const trig = F.read(dirOf()).triggers[0];
      entry._test.save({ pipeline: v.pipeline, triggers: [{ id: trig.id, type: 'schedule', title: 'Every minute', config: { every: 'minutes', n: 1 } }] }, { chat });
      const changed = (await ok('list')).find((x) => x.name === v.pipeline);
      assert.deepEqual([row.on, changed.on, changed.approved, changed.everApproved], [true, false, false, true], 'off until the person has seen the change');
      const refused = await op('run', { dir: dirOf() });
      assert.match(refused.error, /hasn’t been approved as it is now/);
      tracker._press();
      const yes = await ok('approve', { dir: dirOf() });
      assert.equal(yes.on, true, 'approved: it is on again without being switched');
    });

    test('its schedule starts a run with nobody there: behind the person’s own work, and told what started it', async () => {
      const p = F.read(dirOf());
      const pk = triggers.keyOf(p.file);
      // (Two minutes have gone by since the service last looked.)
      triggers._test.state(pk, p.triggers[0].id).lastSlot = new Date(Date.now() - 2 * 60_000).toISOString();
      await triggers.tick();
      const run = await until('the scheduled run to end', async () => {
        const g = await ok('get', { dir: dirOf() });
        const r = g.runList.find((x) => x.trigger === 'schedule');
        return r && r.state !== 'running' && r.state !== 'paused' ? r : null;
      });
      assert.deepEqual([run.state, run.triggerTitle, run.chat], ['done', 'Every minute', '']);
      assert.match(run.items, /scheduledFor/);
      const byItself = jobs.list({ all: true }).filter((j) => j.feature === 'pipeline:step' && j.priority === 'low' && String(j.ref || '').includes(`|${run.id}|`));
      // (This run's own steps: on a slow PC the every-minute schedule may already have started the next run.)
      assert.equal(byItself.length, 2);
      await until('the trigger service to hear of it', () => triggers.status(p.file).triggers[p.triggers[0].id].lastFired);
      assert.equal(triggers._test.inflight().size, 0);
      assert.ok(handlers['pipelines:triggers:log'](page, 20).some((l) => l.what === 'done' && l.name === v.pipeline));
      const runs = (await ok('get', { dir: dirOf() })).runs;
      assert.ok(runs >= 2, 'the scheduled run is counted');
      // Turned off, nothing more starts.
      await ok('setOn', { dir: dirOf(), on: false });
      triggers._test.state(pk, p.triggers[0].id).lastSlot = new Date(Date.now() - 2 * 60_000).toISOString();
      await triggers.tick();
      await new Promise((r) => setTimeout(r, 300));
      assert.equal((await ok('get', { dir: dirOf() })).runs, runs);
    });
  });
}
