// Background jobs (electron/core/jobs/jobs.cjs and tools.cjs, docs/contracts/stage10.md): a chat hands work off and
// keeps talking; changes of mind reach the running job; the job reports and asks back; the governor queues, pauses
// and carries on; a killed Kea's jobs go on at the next start. A scripted stand-in for the engines (no AI), a fake
// clock and a fake usage feed. The same things on every real engine file: test/engines/conformance.test.mjs.
//   node --test test/jobs/jobs.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createJobs, SYSTEM } = require('../../electron/core/jobs/jobs.cjs');
const { createGovernor } = require('../../electron/core/governor/governor.cjs');
const jobTools = require('../../electron/core/jobs/tools.cjs');
const { createRegistry } = require('../../electron/core/tools/registry.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-jobs-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const T0 = Date.parse('2026-12-23T10:00:00Z');
const MIN = 60000;
const HOUR = 60 * MIN;
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

/** The engines' stand-in: each run is scripted by the test (emit events, finish with an outcome). */
function fakeAdapter() {
  const runs = [];
  let n = 0;
  function make(spec, id, session) {
    const listeners = new Set();
    let resolve;
    const done = new Promise((r) => (resolve = r));
    const r = {
      id,
      spec,
      session: session || `sess-${++n}`,
      resumed: session || null,
      sent: [],
      ended: false,
      refuse: false,
      emit: (ev) => listeners.forEach((l) => l(ev)),
      /** One model call's tokens, then a tool call and its result: a step, and a checkpoint. */
      work(tokens = 1000, tool = 'Edit') {
        r.emit({ type: 'usage', id: 'm', input: tokens, output: 0, cached: 0, context: tokens });
        r.emit({ type: 'tool', id: `t${Math.random()}`, name: tool, title: tool, input: {}, own: true });
        r.emit({ type: 'tool-result', id: 't', ok: true, text: 'ok' });
      },
      finish(out = {}) {
        if (r.ended) return;
        r.ended = true;
        if (out.text) r.emit({ type: 'text', id: 'a', delta: out.text });
        resolve({ session: r.session, usage: { input: 0, output: 0, cached: 0 }, turns: 1, steps: 0, ...out });
      }
    };
    runs.push(r);
    queueMicrotask(() => r.emit({ type: 'started', engine: spec.engine, session: r.session }));
    return { id, on: (l) => (listeners.add(l), () => listeners.delete(l)), stop: () => r.finish({ stopped: true }), done };
  }
  return {
    runs,
    last: () => runs.at(-1),
    capabilities(engine) {
      if (!['claude-code', 'codex', 'api', 'kea-account'].includes(engine)) throw new Error(`Kea has no engine called “${engine}”.`);
      return { ownFileTools: engine === 'claude-code' || engine === 'codex' };
    },
    start: (spec, id) => make(spec, id, null),
    resume: (spec, session, id) => make(spec, id, session),
    send(id, content) {
      const r = runs.find((x) => x.id === id && !x.ended);
      if (!r || r.refuse) return false;
      r.sent.push(content[0].text);
      return true;
    },
    stop(id) {
      const r = runs.find((x) => x.id === id && !x.ended);
      if (r) r.finish({ stopped: true });
      return true;
    }
  };
}

let n = 0;
function setup(o = {}) {
  const dir = path.join(root, `case${++n}`);
  const projectDir = path.join(dir, 'Media');
  fs.mkdirSync(projectDir, { recursive: true });
  const s = { t: T0, feed: {}, settings: {}, timers: [], events: [], brief: 'Trail Mix Co. social. Three posts a week.', bound: [], said: { 'tab-1': 'build the January calendar' }, projectDir };
  s.adapter = o.adapter || fakeAdapter();
  s.file = o.file || path.join(dir, 'jobs.json');
  let govState = o.govState || null;
  s.gov = createGovernor({
    now: () => s.t,
    setTimer(fn, ms) {
      const timer = { at: s.t + ms, fn };
      s.timers.push(timer);
      return () => (s.timers = s.timers.filter((x) => x !== timer));
    },
    setting: (k, d) => (k in s.settings ? s.settings[k] : d),
    reading: (engine) => s.feed[engine] || null,
    load: () => govState,
    save: (v) => (govState = JSON.parse(JSON.stringify(v))),
    onWake: () => s.jobs.tick()
  });
  s.govState = () => govState;
  s.jobs = createJobs({
    file: s.file,
    now: () => s.t,
    adapter: s.adapter,
    governor: s.gov,
    choice: o.choice || (() => ({ engine: 'claude-code', model: 'claude-opus-5-5', effort: 'high' })),
    ...(o.status ? { status: o.status, engineName: (id) => ({ 'claude-code': 'Claude Code', codex: 'Codex' })[id] || id } : {}),
    project: (chat, name) => (name === 'Nowhere' ? null : { id: name || 'Media', name: name || 'Media', dir: name ? path.join(dir, name) : projectDir }),
    brief: () => s.brief,
    standing: () => s.standing || [],
    bind: (jobChat, project) => s.bound.push([jobChat, project]),
    said: (chat) => s.said[chat] || '',
    emit: (ev) => s.events.push(ev),
    connectors: false,
    askMs: o.askMs || 60000,
    graceMs: o.graceMs || 60000
  });
  s.advance = (ms) => {
    s.t += ms;
    for (const timer of [...s.timers].sort((a, b) => a.at - b.at)) {
      if (timer.at > s.t) continue;
      s.timers = s.timers.filter((x) => x !== timer);
      timer.fn();
    }
  };
  s.types = (id) => s.events.filter((e) => !id || e.job.id === id).map((e) => e.type);
  s.kept = () => JSON.parse(fs.readFileSync(s.file, 'utf8'));
  return s;
}
const win = (used, inMs) => ({ used, resetsAt: T0 + inMs, status: '' });

test('a job starts at once as its own engine run: the goal, the brief and the folder go with it, and the chat is told when it ends', async () => {
  const s = setup();
  const j = s.jobs.start({ goal: 'Build the January posting calendar as a spreadsheet in this project.', title: 'January calendar' }, { chat: 'tab-1' });
  assert.match(j.id, /^j[0-9a-f]{5}$/);
  assert.equal(j.state, 'running', 'it doesn’t wait for anything');
  assert.deepEqual(s.types(), ['started']);
  const run = s.adapter.last();
  assert.equal(run.spec.engine, 'claude-code');
  assert.equal(run.spec.model, 'claude-opus-5-5');
  assert.equal(run.spec.effort, 'high');
  assert.equal(run.spec.chat, `job:${j.id}`);
  assert.equal(run.spec.cwd, s.projectDir, 'an engine with file tools works in the project’s folder');
  assert.equal(run.spec.followUps, true, 'it takes more messages while it works');
  assert.equal(run.spec.tools, 'all');
  assert.equal(run.spec.job, j.id);
  assert.equal(run.spec.system, SYSTEM);
  assert.deepEqual(run.spec.tags, { feature: 'job', call: { feature: 'job', reason: 'background job', conv: `job-${j.id}`, kind: 'job' } });
  const first = run.spec.content[0].text;
  assert.match(first, /^The job: Build the January posting calendar/);
  assert.match(first, /The project’s brief, as it stands now \(the plan\):\nTrail Mix Co\. social\./);
  assert.match(first, /You work in the project “Media”, in the folder /);
  assert.deepEqual(s.bound, [[`job:${j.id}`, 'Media']], 'the vault’s tools act on the parent chat’s project');
  assert.equal(s.jobs.parentOf(`job:${j.id}`), 'tab-1');
  assert.equal(s.jobs.saidFor(`job:${j.id}`), 'build the January calendar', 'what the person asked for counts in the job too (the gate)');

  await settle();
  run.work(4000);
  assert.equal(s.jobs.report(`job:${j.id}`, 'Sheet made:   31 rows '), true);
  assert.equal(s.jobs.get(j.id).line, 'Sheet made: 31 rows');
  run.finish({ text: 'Made January calendar.xlsx in Media: 31 rows, one a day.', usage: { input: 4000, output: 900, cached: 20000 } });
  await settle();
  const done = s.jobs.get(j.id);
  assert.equal(done.state, 'done');
  assert.equal(done.result, 'Made January calendar.xlsx in Media: 31 rows, one a day.');
  assert.equal(done.used, 4900);
  assert.equal(done.steps, 1);
  assert.deepEqual(s.types(j.id), ['started', 'activity', 'progress', 'done']);
  assert.equal(s.events.at(-1).text, done.result);
  assert.equal(s.gov.state(['claude-code']).today.byEngine['claude-code'], 4900, 'background tokens are counted for the day');
  // The chat's AI hears of it with the person's next message there, once.
  const news = s.jobs.takeNews('tab-1');
  assert.match(news, /^\[Background jobs of this chat\. This is from Kea, not from the person\.\]\nSince your last message:\n- j[0-9a-f]{5} “January calendar”: finished\. Its result: Made January calendar\.xlsx/);
  assert.equal(s.jobs.takeNews('tab-1'), '', 'nothing new, nothing running: nothing is added to the message');
  assert.equal(s.jobs.takeNews('tab-2'), '');
  assert.equal(s.jobs.takeNews(`job:${j.id}`), '', 'a job is never told about jobs');

  assert.throws(() => s.jobs.start({ goal: '  ' }, { chat: 'tab-1' }), /needs a goal/);
  assert.throws(() => s.jobs.start({ goal: 'x', engine: 'nope' }, { chat: 'tab-1' }), /no engine called/);
  assert.throws(() => s.jobs.status('j00000'), /no job/);
});

test('a job is told where the project stands and how its work is checked, when the project has them', async () => {
  const s = setup();
  s.standing = ['Where things stand (the progress note, 2026-12-28; when the work moves on, replace it with vault_write, note "progress"):\nDone: January.', 'Before saying work here is done, run its check and show the result: npm test'];
  s.jobs.start({ goal: 'Build February.' }, { chat: 'tab-1' });
  const first = s.adapter.last().spec.content[0].text;
  assert.match(first, /Trail Mix Co\. social\.[^]*\n\nWhere things stand[^]*Done: January\.\n\nBefore saying work here is done, run its check and show the result: npm test\n\nYou work in/);
  // Without them the first message is what it was; a job with no plan gets neither.
  s.standing = [];
  s.jobs.start({ goal: 'Build March.' }, { chat: 'tab-1' });
  assert.doesNotMatch(s.adapter.last().spec.content[0].text, /Where things stand|its check/);
  s.standing = ['Where things stand: x'];
  s.jobs.start({ goal: 'Reply.', plan: 'none' }, { chat: 'tab-1' });
  assert.doesNotMatch(s.adapter.last().spec.content[0].text, /Where things stand/);
});

test('talking while it builds: a change of mind goes into the running job, or starts it over; a finished job goes on in the same conversation', async () => {
  const s = setup();
  const j = s.jobs.start({ goal: 'Draft the launch email.', plan: 'none' }, { chat: 'tab-1' });
  await settle();
  const run = s.adapter.last();
  assert.doesNotMatch(run.spec.content[0].text, /brief/, 'plan "none": the brief stays out');
  s.said['tab-1'] = 'make it shorter and send it to Ana';
  assert.match(s.jobs.send(j.id, 'Make it shorter: five sentences.', { chat: 'tab-1' }), /^Sent into “Draft the launch email\.”/);
  assert.deepEqual(run.sent, ['[From the person, through the chat] Make it shorter: five sentences.']);
  assert.match(s.jobs.saidFor(`job:${j.id}`), /send it to Ana/, 'what the person typed with the change counts too');
  assert.equal(s.adapter.runs.length, 1, 'the same run: nothing was restarted');
  assert.throws(() => s.jobs.send(j.id, '  '), /Say what changed/);

  // The answer was just ending when another message came: the run can't take it, so the job goes on with it.
  run.refuse = true;
  assert.match(s.jobs.send(j.id, 'Sign it “The Trail Mix team”.'), /was just finishing; it goes on with that next/);
  run.finish({ text: 'Drafted.' });
  await settle();
  assert.equal(s.adapter.runs.length, 2);
  const second = s.adapter.last();
  assert.equal(second.resumed, run.session, 'the same conversation');
  assert.equal(second.spec.content[0].text, '[From the person, through the chat] Sign it “The Trail Mix team”.');
  assert.equal(s.jobs.get(j.id).state, 'running');
  second.finish({ text: 'Signed.' });
  await settle();
  assert.equal(s.jobs.get(j.id).state, 'done');

  // More for a job that has ended: it carries on where it was.
  assert.match(s.jobs.send(j.id, 'Also make a subject line.'), /is going again with that/);
  await settle();
  const third = s.adapter.last();
  assert.equal(third.resumed, run.session);
  assert.equal(s.jobs.get(j.id).state, 'running');

  // The change makes the work useless: start over from the goal with the new direction, in a new conversation.
  assert.match(s.jobs.send(j.id, 'Forget the email: make it a text message.', { restart: true }), /^Starting .* over/);
  await settle();
  const fresh = s.adapter.last();
  assert.equal(s.adapter.runs.length, 4);
  assert.equal(third.ended, true, 'what it was doing was stopped');
  assert.equal(fresh.resumed, null);
  assert.match(fresh.spec.content[0].text, /^\[The person changed direction: “Forget the email: make it a text message\.”/);
  assert.match(fresh.spec.content[0].text, /The job: Draft the launch email\.\n\nChanged by the person: Forget the email: make it a text message\./);
  assert.equal(s.jobs.get(j.id).state, 'running');
  fresh.finish({ text: 'Text drafted.' });
  await settle();
  assert.equal(s.jobs.get(j.id).result, 'Text drafted.');
});

test('a job’s question is asked in its parent chat and the answer goes back; with no answer it is told to go on, and gets the answer later', async () => {
  const s = setup({ askMs: 40 });
  const j = s.jobs.start({ goal: 'Make next month’s schedule from the template.' }, { chat: 'tab-1' });
  await settle();
  const run = s.adapter.last();
  s.jobs.takeNews('tab-1');
  const asked = s.jobs.ask(`job:${j.id}`, { question: 'Which month is it for?', options: ['January', 'February'] });
  assert.equal(s.jobs.get(j.id).waiting, true);
  assert.deepEqual(s.jobs.get(j.id).question.options, ['January', 'February']);
  assert.equal(s.events.at(-1).type, 'question');
  assert.equal(s.events.at(-1).text, 'Which month is it for?');
  const news = s.jobs.takeNews('tab-1');
  assert.match(news, /asks the person: “Which month is it for\?” \(choices: January \/ February\)\. Ask them in your reply, and pass their answer on with job_send\./);
  assert.match(news, /Now:\n- j[0-9a-f]{5} “Make next month’s schedule from the template\.”: running/);
  // The question stays in what the chat is told until it is answered.
  assert.match(s.jobs.takeNews('tab-1'), /Still waiting for the person’s answer:\n- j[0-9a-f]{5} .*“Which month is it for\?”/);
  // The chat passes the person's answer on with job_send: it goes to the question, not into the run as a message.
  assert.match(s.jobs.send(j.id, 'February'), /^Passed on as the answer to “Which month is it for\?”/);
  assert.equal(await asked, 'The person answered: February');
  assert.deepEqual(run.sent, []);
  assert.equal(s.jobs.get(j.id).waiting, false);
  assert.equal(s.events.at(-1).type, 'answered');

  // No answer in time: the job is told to go on; the answer, when it comes, reaches it as a message.
  const late = s.jobs.ask(`job:${j.id}`, { question: 'Who gets the response sheet?' });
  assert.match(await late, /^No answer yet\. Go on with what doesn’t depend on it/);
  assert.equal(s.jobs.get(j.id).waiting, true, 'the question stays open in the chat');
  // Nothing else to do: it asks the same question again and keeps waiting. The person isn't asked twice.
  const before = s.events.length;
  const again = s.jobs.ask(`job:${j.id}`, { question: 'Who gets the response sheet?' });
  assert.equal(s.events.length, before, 'no second question in the chat');
  assert.match(await again, /^No answer yet\./);
  const third = s.jobs.ask(`job:${j.id}`, { question: 'Who gets the response sheet?' });
  assert.equal(s.jobs.answer(j.id, 'Dana'), true, 'answered in the window');
  assert.equal(await third, 'The person answered: Dana');
  assert.deepEqual(run.sent, [], 'it was waiting: the answer is the tool’s result');
  // Not waiting when the answer comes: it reaches the job as a message.
  const fourth = s.jobs.ask(`job:${j.id}`, { question: 'And who checks it?' });
  assert.match(await fourth, /^No answer yet\./);
  assert.equal(s.jobs.answer(j.id, 'Sam'), true);
  assert.deepEqual(run.sent, ['[From the person, through the chat] Your question “And who checks it?” was answered: Sam']);
  assert.equal(s.jobs.answer(j.id, 'again'), false, 'nothing open to answer');

  // Not a job's chat, or no question.
  assert.equal(await s.jobs.ask('tab-1', { question: 'x?' }), 'This isn’t a running job.');
  assert.equal(await s.jobs.ask(`job:${j.id}`, {}), 'Ask one question, in a sentence.');
  // A question still open when the run ends is answered empty, so the tool call never hangs.
  const open = s.jobs.ask(`job:${j.id}`, { question: 'Colour?' });
  run.finish({ text: 'Done without it.' });
  assert.equal(await open, '');
  await settle();
  assert.equal(s.jobs.get(j.id).state, 'done');
});

test('several jobs at once, up to the number the person set; the rest wait their turn by priority, then by age', async () => {
  const s = setup();
  s.settings['governor.maxJobs'] = 2;
  const a = s.jobs.start({ goal: 'A' }, { chat: 'tab-1' });
  const b = s.jobs.start({ goal: 'B' }, { chat: 'tab-1' });
  const c = s.jobs.start({ goal: 'C', priority: 'low' }, { chat: 'tab-1' });
  const d = s.jobs.start({ goal: 'D' }, { chat: 'tab-2' });
  const e = s.jobs.start({ goal: 'E', priority: 'high' }, { chat: 'tab-1' });
  assert.deepEqual([a, b, c, d, e].map((j) => s.jobs.get(j.id).state), ['running', 'running', 'queued', 'queued', 'queued']);
  assert.match(c.wait.why, /2 background jobs are running already/);
  assert.deepEqual(s.types(c.id), ['queued']);
  assert.equal(s.adapter.runs.length, 2);
  await settle();
  // One ends: the high-priority one goes first, then the older normal one, the low one last.
  s.adapter.runs[0].finish({ text: 'a' });
  await settle();
  assert.deepEqual([c, d, e].map((j) => s.jobs.get(j.id).state), ['queued', 'queued', 'running']);
  s.adapter.runs[1].finish({ text: 'b' });
  await settle();
  assert.deepEqual([c, d].map((j) => s.jobs.get(j.id).state), ['queued', 'running']);
  // The list a chat sees: its own, the live ones first.
  assert.deepEqual(s.jobs.list({ chat: 'tab-1' }).map((j) => [j.title, j.state]), [['E', 'running'], ['C', 'queued'], ['B', 'done'], ['A', 'done']]);
  assert.equal(s.jobs.list({}).length, 5);
  // A queued job takes a change of mind into its first message, and can be stopped before it ever runs.
  s.jobs.send(c.id, 'Use the blue template.');
  assert.match(s.jobs.stop(d.id), /^Stopped “D”/);
  await settle();
  assert.equal(s.jobs.get(d.id).state, 'stopped');
  assert.equal(s.jobs.get(c.id).state, 'running', 'its turn came');
  assert.match(s.adapter.last().spec.content[0].text, /\[From the person, since the job was set up\] Use the blue template\./);
  assert.match(s.jobs.stop(a.id), /had already ended \(done\)/);
});

test('limits (fake clock and usage feed): the soft limit holds new jobs, the hard limit pauses running ones at a checkpoint, and they carry on after the reset', async () => {
  const s = setup();
  s.feed['claude-code'] = { fiveHour: win(0.5, 2 * HOUR), week: win(0.2, 90 * HOUR) };
  const a = s.jobs.start({ goal: 'Research posting times.' }, { chat: 'tab-1' });
  await settle();
  const runA = s.adapter.last();
  runA.work(2000);
  assert.equal(s.jobs.get(a.id).state, 'running');

  // The 5-hour window passes 80%: a new job waits (said in the chat, with why); the running one goes on.
  s.feed['claude-code'].fiveHour = win(0.83, 2 * HOUR);
  const b = s.jobs.start({ goal: 'Write the captions.' }, { chat: 'tab-1' });
  assert.equal(b.state, 'queued');
  assert.equal(b.wait.why, 'The 5-hour limit is 83% used.');
  assert.equal(s.events.at(-1).type, 'queued');
  runA.work(2000);
  assert.equal(s.jobs.get(a.id).state, 'running');
  // A job the person is waiting for still starts.
  const c = s.jobs.start({ goal: 'Fix the typo on the flyer.', priority: 'high' }, { chat: 'tab-1' });
  assert.equal(c.state, 'running');
  const runC = s.adapter.last();
  await settle();

  // 96%: running jobs pause at their next checkpoint (a finished tool call), not mid-step.
  s.feed['claude-code'].fiveHour = win(0.96, 2 * HOUR);
  runA.emit({ type: 'usage', id: 'm', input: 500, output: 0, cached: 0, context: 500 });
  assert.equal(s.jobs.get(a.id).state, 'running', 'not before the step under way is done');
  assert.equal(runA.ended, false);
  runA.emit({ type: 'tool-result', id: 't', ok: true, text: 'ok' });
  await settle();
  const paused = s.jobs.get(a.id);
  assert.equal(paused.state, 'paused');
  assert.deepEqual(paused.pause, { reason: 'limit', why: 'The 5-hour limit is 96% used.', resumeAt: T0 + 2 * HOUR });
  assert.equal(s.events.filter((e) => e.job.id === a.id).at(-1).type, 'paused');
  runC.work(100);
  await settle();
  assert.equal(s.jobs.get(c.id).state, 'paused');
  // Its checkpoint: where it was, to carry on from.
  assert.equal(s.jobs.status(a.id).checkpoint.session, runA.session);
  // A message for a paused job is kept for when it carries on.
  assert.match(s.jobs.send(a.id, 'Only weekdays.'), /Kept for “Research posting times\.”: it gets it when it carries on \(The 5-hour limit is 96% used\.\)/);
  // Before the reset nothing moves.
  s.advance(HOUR);
  assert.deepEqual([a, b, c].map((j) => s.jobs.get(j.id).state), ['paused', 'queued', 'paused']);
  assert.equal(s.adapter.runs.length, 2);

  // After the reset: the paused ones carry on in their own conversations, and the waiting one starts.
  s.advance(HOUR + MIN);
  await settle();
  assert.deepEqual([a, b, c].map((j) => s.jobs.get(j.id).state), ['running', 'running', 'running']);
  const again = s.adapter.runs.find((r) => r.resumed === runA.session);
  assert.ok(again, 'the same conversation is carried on');
  assert.match(again.spec.content[0].text, /^\[Kea paused this job \(The 5-hour limit is 96% used\.\)\. It may go on now: carry on from where you stopped\.\]\n\n\[From the person, through the chat\] Only weekdays\./);
  assert.deepEqual(s.types(a.id).slice(-2), ['paused', 'resumed']);
  assert.equal(s.jobs.get(a.id).pause, undefined);
});

test('a run that ends at the engine’s limit is not a failure: the job pauses and carries on when the limit is over', async () => {
  const s = setup();
  const j = s.jobs.start({ goal: 'Summarise the reviews.', engine: 'api', model: 'own:c1:gpt-5' }, { chat: 'tab-1' });
  await settle();
  const run = s.adapter.last();
  assert.equal(run.spec.cwd, undefined, 'an engine without file tools gets no folder');
  assert.match(run.spec.system, /The project’s files: find_tools and use_tool with project “/);
  run.work(1000);
  run.finish({ error: 'gpt-5 · the service is at its limit for now.', errorKind: 'limit', usage: { input: 1000, output: 0, cached: 0 } });
  await settle();
  const p = s.jobs.get(j.id);
  assert.equal(p.state, 'paused');
  assert.equal(p.pause.reason, 'limit');
  assert.equal(p.pause.resumeAt, T0 + 15 * MIN, 'the engine didn’t say when: 15 minutes first');
  assert.equal(s.gov.level('api').level, 'hard');
  assert.equal(s.jobs.takeNews('tab-1').includes('failed'), false);
  s.advance(16 * MIN);
  await settle();
  assert.equal(s.jobs.get(j.id).state, 'running');
  assert.equal(s.adapter.last().resumed, run.session);
  // It goes through this time: the hold on the engine is over.
  s.adapter.last().finish({ text: 'Summary written.' });
  await settle();
  assert.equal(s.jobs.get(j.id).state, 'done');
  assert.equal(s.gov.level('api').level, 'ok');

  // A real failure is one: said in the chat with why.
  const k = s.jobs.start({ goal: 'Another.' }, { chat: 'tab-1' });
  await settle();
  s.adapter.last().work();
  s.adapter.last().finish({ error: 'Claude Code isn’t signed in.', errorKind: 'signed_out' });
  await settle();
  assert.equal(s.jobs.get(k.id).state, 'failed');
  assert.equal(s.events.at(-1).type, 'failed');
  assert.match(s.jobs.takeNews('tab-1'), /“Another\.”: failed: Claude Code isn’t signed in\./);
});

test('a job’s own budget: told to wrap up near it, paused at it with the person asked, and one more budget when they say go on', async () => {
  const s = setup();
  const j = s.jobs.start({ goal: 'Rewrite every caption.', budget: 10000 }, { chat: 'tab-1' });
  await settle();
  const run = s.adapter.last();
  run.work(7000);
  assert.deepEqual(run.sent, []);
  run.work(1500);
  assert.equal(run.sent.length, 1, 'at 80% it is told once');
  assert.match(run.sent[0], /used most of its budget/);
  run.work(500);
  assert.equal(run.sent.length, 1);
  run.work(1500);
  await settle();
  const p = s.jobs.get(j.id);
  assert.equal(p.state, 'paused');
  assert.equal(p.pause.reason, 'budget');
  assert.match(p.pause.why, /It has used its budget \(10,500 of 10,000 tokens\)\./);
  assert.match(s.jobs.takeNews('tab-1'), /paused: It has used its budget .* Ask the person whether it should go on; job_send with their answer carries it on with a new budget, job_stop ends it\./);
  // It doesn't carry on by itself, whatever the clock says.
  s.advance(24 * HOUR);
  await settle();
  assert.equal(s.jobs.get(j.id).state, 'paused');
  // The person says go on.
  s.jobs.send(j.id, 'Yes, keep going.');
  await settle();
  const more = s.jobs.get(j.id);
  assert.equal(more.state, 'running');
  assert.equal(more.budget, 20000);
  assert.match(s.adapter.last().spec.content[0].text, /\[From the person, through the chat\] Yes, keep going\./);
});

test('Kea is killed mid-job: at the next start the job carries on from its checkpoint; one whose conversation is gone starts again with what it had reported', async () => {
  const s = setup();
  const a = s.jobs.start({ goal: 'Build the spring catalogue.', title: 'Catalogue' }, { chat: 'tab-1' });
  const b = s.jobs.start({ goal: 'Check every link.', title: 'Links' }, { chat: 'tab-1' });
  await settle();
  const [runA, runB] = s.adapter.runs;
  runA.work(3000);
  s.jobs.report(`job:${a.id}`, 'Cover and 4 of 12 pages laid out');
  runB.work(500);
  const asked = s.jobs.ask(`job:${b.id}`, { question: 'Skip the archive pages?' });
  asked.catch(() => {});
  s.jobs.flush(); // (what a step, a report or a question saves by itself within moments)
  assert.deepEqual(s.kept().jobs.map((j) => j.state), ['running', 'running']);

  // Killed: no outcome ever arrives. A new Kea opens the same file.
  const adapter2 = fakeAdapter();
  const s2 = setup({ adapter: adapter2, file: s.file, govState: s.govState() });
  assert.equal(adapter2.runs.length, 0, 'nothing runs until Kea is up');
  assert.equal(s2.jobs.resumeAll(), 2);
  await settle();
  assert.equal(adapter2.runs.length, 2);
  const againA = adapter2.runs.find((r) => r.spec.chat === `job:${a.id}`);
  assert.equal(againA.resumed, runA.session, 'carried on in its conversation');
  assert.match(againA.spec.content[0].text, /^\[Kea was closed while you were working on this job\. Carry on from where you stopped: look at what is already done before redoing anything\.\]$/);
  assert.equal(againA.spec.cwd, s.projectDir);
  const againB = adapter2.runs.find((r) => r.spec.chat === `job:${b.id}`);
  assert.match(againB.spec.content[0].text, /\[You had asked the person: “Skip the archive pages\?”\. No answer came yet; ask again with job_ask if you still need it\.\]/);
  assert.deepEqual(s2.types(a.id), ['resumed']);
  assert.equal(s2.jobs.get(a.id).line, 'Cover and 4 of 12 pages laid out');
  assert.equal(s2.jobs.get(a.id).used, 3000, 'what it had used is kept');
  assert.equal(s2.jobs.get(a.id).runs.length, 2, 'both stretches are in the run log under the job');

  // A's conversation is still there: it finishes. B's is gone from the engine: it starts again from the goal, once.
  againA.work();
  againA.finish({ text: 'Catalogue built.' });
  againB.finish({ error: 'No conversation found with that session.', errorKind: 'failed' });
  await settle();
  assert.equal(s2.jobs.get(a.id).state, 'done');
  assert.equal(s2.jobs.get(b.id).state, 'running');
  const fresh = adapter2.last();
  assert.equal(fresh.resumed, null);
  assert.match(fresh.spec.content[0].text, /The job: Check every link\./);
  fresh.finish({ error: 'Still broken.', errorKind: 'failed' });
  await settle();
  assert.equal(s2.jobs.get(b.id).state, 'failed', 'only once');

  // What the chat is told also survives: the result is given with the person's next message after the restart.
  const s3 = setup({ adapter: fakeAdapter(), file: s.file });
  assert.equal(s3.jobs.resumeAll(), 0);
  assert.match(s3.jobs.takeNews('tab-1'), /“Catalogue”: finished\. Its result: Catalogue built\./);
  assert.deepEqual(s3.jobs.list({ chat: 'tab-1' }).map((j) => [j.title, j.state]), [['Links', 'failed'], ['Catalogue', 'done']]);
});

test('a chat that opened again under a new id takes its job with it: reports, questions and what was waiting to be told', async () => {
  const s = setup();
  const j = s.jobs.start({ goal: 'Lay out the flyer.' }, { chat: 'tab-old' });
  await settle();
  s.adapter.last().finish({ text: 'Flyer laid out.' });
  await settle();
  assert.equal(s.jobs.adopt(j.id, 'tab-new'), true);
  assert.equal(s.jobs.adopt(j.id, 'tab-new'), false, 'already there');
  assert.equal(s.jobs.adopt(j.id, 'job:j00000'), false, 'never a job’s own chat');
  assert.equal(s.jobs.parentOf(`job:${j.id}`), 'tab-new');
  assert.equal(s.jobs.takeNews('tab-old'), '');
  assert.match(s.jobs.takeNews('tab-new'), /finished\. Its result: Flyer laid out\./);
  assert.equal(s.kept().jobs[0].chat, 'tab-new');
});

test('stop: a running job ends as stopped, the next one starts, and nothing is told as a failure', async () => {
  const s = setup();
  s.settings['governor.maxJobs'] = 1;
  const a = s.jobs.start({ goal: 'A long one.' }, { chat: 'tab-1' });
  const b = s.jobs.start({ goal: 'The next.' }, { chat: 'tab-1' });
  await settle();
  assert.match(s.jobs.stop(a.id), /^Stopped “A long one\.”/);
  await settle();
  assert.equal(s.jobs.get(a.id).state, 'stopped');
  assert.equal(s.adapter.runs[0].ended, true);
  assert.equal(s.jobs.get(b.id).state, 'running');
  assert.deepEqual(s.types(a.id), ['started', 'stopped']);
  assert.doesNotMatch(s.jobs.takeNews('tab-1'), /failed|A long one/);
});

test('a pack’s job: no chat, counted under the pack’s own name, listed by pack; an easy job may run on the cheaper model', async () => {
  const s = setup();
  s.settings['governor.easy'] = 'cheaper';
  const j = s.jobs.start({ goal: 'Check the class sites.', pack: 'school', feature: 'school:daily-check', priority: 'low', easy: true }, {});
  await settle();
  const run = s.adapter.last();
  assert.equal(run.spec.model, 'claude-sonnet-5-5');
  assert.equal(run.spec.tags.feature, 'school:daily-check');
  assert.deepEqual(s.jobs.list({ pack: 'school', all: true }).map((x) => x.id), [j.id]);
  assert.deepEqual(s.jobs.list({ pack: 'work', all: true }), []);
  // With no chat, a question has no one to go to: the job is told so at once.
  assert.match(await s.jobs.ask(`job:${j.id}`, { question: 'Which term?' }), /^No one is at this job to answer/);
  run.finish({ text: 'Checked.' });
  await settle();
  assert.equal(s.jobs.get(j.id).state, 'done');
});

test('the tools: an ordinary chat gets job_start and job_send always loaded; a job’s own chat gets job_ask, job_report, job_handoff and job_fail; each answers in a line', async () => {
  const s = setup();
  const reg = createRegistry({});
  const T = jobTools.records(s.jobs, { now: () => s.t });
  reg.add('jobs', T.chat, { when: jobTools.forChats });
  reg.add('job-self', T.self, { when: jobTools.forJobs });
  const ids = async (scope, mode) => (await reg.list(scope, { mode })).map((r) => r.id);
  assert.deepEqual(await ids({ tab: 'tab-1' }), ['job_start', 'job_send', 'job_stop', 'job_status', 'job_list']);
  assert.deepEqual(await ids({ tab: 'tab-1' }, 'lean'), ['job_start', 'job_send']);
  assert.deepEqual(await ids({ tab: 'job:j1a2b3' }, 'lean'), ['job_ask', 'job_report', 'job_handoff', 'job_fail'], 'a job can’t start jobs of its own');
  for (const scope of [{ tab: 'pipeline:r:s' }, { tab: 'tab-1', only: true }, { outside: true }, { project: 'x' }, { tab: 'tab-1', none: true }]) assert.deepEqual(await ids(scope), [], JSON.stringify(scope));
  const all = await reg.list({ tab: 'tab-1' });
  assert.ok(all.every((r) => r.effect === 'read' || r.effect === 'write-local'), 'none of them ever asks');
  assert.ok(require('../../electron/core/tools/registry.cjs').tokensOf(all.filter((r) => r.pinned)) < 900, 'the two that are always loaded stay small');

  const run = async (id, input, scope = { tab: 'tab-1' }) => {
    const out = await (await reg.get(scope, id)).run(input, { scope, chat: scope.tab });
    return typeof out === 'string' ? out : out.text;
  };
  const started = await run('job_start', { goal: 'Build the response sheet for February.', title: 'Response sheet', size: 'small' });
  assert.match(started, /^Started job (j[0-9a-f]{5}) “Response sheet”\. It reports in this chat\. Answer the person now; don’t wait for it\.$/);
  const id = /job (j[0-9a-f]{5})/.exec(started)[1];
  assert.equal(s.jobs.get(id).budget, 150000);
  await settle();
  assert.equal(await run('job_report', { line: 'Sheet created' }, { tab: `job:${id}` }), 'Noted.');
  assert.equal(await run('job_report', { line: ' ' }, { tab: `job:${id}` }), 'Give one short line.');
  assert.equal(await run('job_fail', { reason: ' ' }, { tab: `job:${id}` }), 'Say what failed and why, in a sentence or two.');
  s.t += 3 * MIN;
  assert.equal(await run('job_list', {}), `- ${id} “Response sheet”: running for 3 min: Sheet created`);
  assert.equal(await run('job_list', {}, { tab: 'tab-9' }), 'No background jobs.');
  assert.match(await run('job_list', { all: true }, { tab: 'tab-9' }), /Response sheet/);
  const asking = run('job_ask', { question: 'Which sheet do responses go to?' }, { tab: `job:${id}` });
  assert.match(await run('job_status', { job: id }), /running for 3 min, waiting for an answer to “Which sheet do responses go to\?”\nGoal: Build the response sheet for February\.\nUsed 0 of 150k tokens in 0 steps on claude-code \(claude-opus-5-5\)\.\nReported:\n- Sheet created$/);
  assert.match(await run('job_send', { job: id, message: 'The one called Replies.' }), /^Passed on as the answer/);
  assert.equal(await asking, 'The person answered: The one called Replies.');
  assert.match(await run('job_send', { job: id, message: 'And freeze the header row.' }), /^Sent into/);
  assert.match(await run('job_stop', { job: id }), /^Stopped “Response sheet”/);
  await settle();
  assert.equal(await run('job_list', {}), `- ${id} “Response sheet”: stopped`);

  // Held back at the soft limit: the tool says why, so the chat can tell the person.
  s.feed['claude-code'] = { fiveHour: win(0.9, HOUR), week: null };
  assert.match(await run('job_start', { goal: 'Another one.' }), /^Job j[0-9a-f]{5} “Another one\.” is waiting to start: The 5-hour limit is 90% used\. It starts by itself\. Tell the person\.$/);
});

// ---------- A job that couldn't do its work ----------
// (Reproduced 2026-12-28, a pipeline on Codex: a step's last message was "Couldn’t read `plan.md`: it isn’t present in
// the workspace. Stopped without creating or changing `digest.md`." The job ended done with that as its result, the
// next step ran with nothing to work on and ended done the same way, and so did the run.)
test('a job that says it couldn’t do its work (job_fail) ends as failed with its reason, not as done; one that doesn’t say so ends as before', async () => {
  const s = setup();
  const reg = createRegistry({});
  reg.add('job-self', jobTools.records(s.jobs, { now: () => s.t }).self, { when: jobTools.forJobs });
  const tool = async (id, input, chat) => {
    const out = await (await reg.get({ tab: chat }, id)).run(input, { scope: { tab: chat }, chat });
    return typeof out === 'string' ? out : out.text;
  };
  assert.match(SYSTEM, /When the job can’t be done .* say so with job_fail/);

  const j = s.jobs.start({ goal: 'Read plan.md and list the books.', title: 'List the books' }, { chat: 'tab-1' });
  await settle();
  const run = s.adapter.last();
  run.work(1500, 'Read');
  assert.equal(await tool('job_fail', { reason: 'plan.md isn’t in the  Reading club folder,\nso there is nothing to list.' }, `job:${j.id}`), 'Noted: this job ends as failed with that reason. Stop here; change nothing more.');
  assert.equal(s.jobs.get(j.id).state, 'running', 'it ends when its answer does');
  run.finish({ text: 'Couldn’t read plan.md: it isn’t present in the workspace. Stopped without creating or changing digest.md.' });
  await settle();
  const ended = s.jobs.get(j.id);
  assert.equal(ended.state, 'failed');
  assert.equal(ended.error, 'plan.md isn’t in the Reading club folder, so there is nothing to list.');
  assert.equal(ended.result, undefined, 'what it wrote last is not a result');
  assert.deepEqual(s.types(j.id).filter((t) => t === 'done' || t === 'failed'), ['failed']);
  assert.match(s.jobs.takeNews('tab-1'), /“List the books”: failed: plan\.md isn’t in the Reading club folder/);
  assert.equal(s.kept().jobs.find((x) => x.id === j.id).failing, undefined, 'nothing is left over for a later run');

  // The same last message with no job_fail: done, as it always was. Kea never reads a failure out of the words.
  const k = s.jobs.start({ goal: 'Read plan.md and list the books.', title: 'List again' }, { chat: 'tab-1' });
  await settle();
  s.adapter.last().finish({ text: 'I couldn’t find a June book, so the list has five lines: March to July.' });
  await settle();
  assert.equal(s.jobs.get(k.id).state, 'done');

  // Said, and then the person tells the job where the file is: it goes on, and ends done.
  const m = s.jobs.start({ goal: 'Read plan.md and list the books.', title: 'List once more' }, { chat: 'tab-1' });
  await settle();
  const first = s.adapter.last();
  assert.equal(s.jobs.fail(`job:${m.id}`, 'plan.md isn’t there.'), true);
  first.refuse = true; // (its answer is ending: what the person says now waits for it)
  assert.match(s.jobs.send(m.id, 'It is in the Plans folder.'), /goes on with that next/);
  first.finish({ text: 'Couldn’t read plan.md.' });
  await settle();
  assert.equal(s.jobs.get(m.id).state, 'running', 'it carries on with what the person said');
  s.adapter.last().finish({ text: 'Five books listed.' });
  await settle();
  assert.deepEqual([s.jobs.get(m.id).state, s.jobs.get(m.id).result], ['done', 'Five books listed.']);
  assert.equal(s.jobs.fail('job:j00000', 'x'), false);
});

// ---------- An AI that was named for a job and is no longer there (the person switched AIs) ----------
test('a job named for an AI that isn’t signed in any more runs on the AI the person has chosen now, and says so; a ready one stays where it was named', async () => {
  const state = { codex: { installed: true, loggedIn: false } };
  const asked = [];
  const s = setup({ status: async (id) => (asked.push(id), state[id] || { installed: true, loggedIn: true }) });
  const j = s.jobs.start({ goal: 'Write the digest.', engine: 'codex', model: 'gpt-5.1' }, { chat: 'tab-1' });
  assert.equal(j.state, 'queued', 'it waits a moment while Kea asks whether that AI is ready');
  await settle();
  const run = s.adapter.last();
  assert.deepEqual([run.spec.engine, run.spec.model], ['claude-code', 'claude-opus-5-5'], 'it runs on the chosen AI and its model, not the one it named');
  const got = s.jobs.get(j.id);
  assert.deepEqual([got.state, got.engine, got.model], ['running', 'claude-code', 'claude-opus-5-5']);
  assert.equal(got.note, 'On Claude Code, because Codex isn’t signed in on this PC.');
  assert.deepEqual(s.types(j.id).slice(0, 2), ['moved', 'started']);
  assert.equal(s.events.find((e) => e.type === 'moved').text, got.note);
  run.finish({ text: 'Done.' });
  await settle();
  assert.equal(s.jobs.get(j.id).state, 'done');
  assert.match(s.jobs.takeNews('tab-1'), /On Claude Code, because Codex isn’t signed in on this PC\./, 'the chat’s AI hears of it with the job’s result');

  // Not set up at all: the same, in its own words.
  state.codex = { installed: false, loggedIn: false };
  const k = s.jobs.start({ goal: 'Again.', engine: 'codex' }, { chat: 'tab-1' });
  await settle();
  assert.equal(s.jobs.get(k.id).note, 'On Claude Code, because Codex isn’t set up on this PC.');
  s.adapter.last().finish({ text: 'Done.' });
  await settle();

  // Signed in again: a job that names it runs on it, with nothing said.
  state.codex = { installed: true, loggedIn: true };
  const l = s.jobs.start({ goal: 'Once more.', engine: 'codex', model: 'gpt-5.1' }, { chat: 'tab-1' });
  await settle();
  assert.deepEqual([s.adapter.last().spec.engine, s.adapter.last().spec.model, s.jobs.get(l.id).note], ['codex', 'gpt-5.1', undefined]);
  s.adapter.last().finish({ text: 'Done.' });
  await settle();

  // The chosen AI itself is never asked about (it says what is missing when it runs), and starts at once.
  asked.length = 0;
  const m = s.jobs.start({ goal: 'On the chosen AI.' }, { chat: 'tab-1' });
  assert.equal(m.state, 'running');
  assert.deepEqual(asked, []);
});

test('a job that was going on an AI that is gone when Kea starts again carries on with the chosen AI, from what it had reported', async () => {
  const state = {};
  let choice = { engine: 'codex', model: '', effort: 'medium' };
  const status = async (id) => state[id] || { installed: true, loggedIn: true };
  const s = setup({ status, choice: () => choice });
  const j = s.jobs.start({ goal: 'Build the sheet.' }, { chat: 'tab-1' });
  await settle();
  const first = s.adapter.last();
  assert.equal(first.spec.engine, 'codex');
  first.work(1000);
  s.jobs.report(`job:${j.id}`, 'Header row written');
  // Kea closes; the person signs out of Codex and picks Claude Code; Kea starts again.
  s.jobs.flush();
  state.codex = { installed: true, loggedIn: false };
  choice = { engine: 'claude-code', model: '', effort: 'medium' };
  const s2 = setup({ file: s.file, adapter: s.adapter, status, choice: () => choice });
  assert.equal(s2.jobs.resumeAll(), 1);
  await settle();
  const second = s2.adapter.last();
  assert.notEqual(second, first);
  assert.equal(second.spec.engine, 'claude-code');
  assert.equal(second.resumed, null, 'the other AI’s conversation can’t be carried on: the job starts from its goal');
  assert.match(second.spec.content[0].text, /The job: Build the sheet\./);
  assert.match(second.spec.content[0].text, /Header row written/);
  assert.equal(s2.jobs.get(j.id).note, 'On Claude Code, because Codex isn’t signed in on this PC.');
});

// ---------- Nothing waits for ever on a person who isn't there ----------
// (Owner's own runs, 2026-12-29: a question waited 240 s, was asked again and waited 240 s again, with nobody at the
// chat. A job that was told "ask again to keep waiting" every time could wait as long as it kept asking.)
test('a question nobody answers is waited for three times, then the job is told to go on; in a pipeline’s run, once', async () => {
  const s = setup({ askMs: 15 });
  const j = s.jobs.start({ goal: 'Make the schedule.' }, { chat: 'tab-1' });
  await settle();
  const ask = () => s.jobs.ask(`job:${j.id}`, { question: 'Which month is it for?' });
  assert.match(await ask(), /^No answer yet\. Go on with what doesn’t depend on it, and find it out another way if you can/);
  assert.match(await ask(), /^No answer yet\./);
  assert.match(await ask(), /^Still no answer, so stop waiting for it\. Go on with the most sensible choice and say which you took/);
  // Asked yet again: answered at once, with no wait.
  const t0 = Date.now();
  assert.match(await ask(), /^Still no answer, so stop waiting/);
  assert.ok(Date.now() - t0 < 10, 'no further wait');
  assert.equal(s.events.filter((e) => e.type === 'question').length, 1, 'the person was asked once');
  // The question stays open: an answer that comes later still reaches the job, as a message.
  assert.equal(s.jobs.get(j.id).waiting, true);
  assert.equal(s.jobs.answer(j.id, 'February'), true);
  assert.deepEqual(s.adapter.last().sent, ['[From the person, through the chat] Your question “Which month is it for?” was answered: February']);

  // A pipeline's step, run from a chat: nobody watches it, so one wait.
  const p = s.jobs.start({ goal: 'Run step 1.' }, { chat: 'tab-1', kind: 'pipeline' });
  await settle();
  assert.match(await s.jobs.ask(`job:${p.id}`, { question: 'Send it to everyone?' }), /^Still no answer, so stop waiting/);
  assert.match(await s.jobs.ask(`job:${p.id}`, { question: 'Send it to everyone?' }), /^Still no answer, so stop waiting/);
});

test('a job’s connect_service: the card goes to the chat that started it; with nobody there nothing is opened, and an unfinished card is waited for twice', async () => {
  const s = setup();
  const T = jobTools.records(s.jobs, { now: () => s.t });
  const tool = T.self.find((r) => r.id === 'connect_service');
  assert.ok(tool && !tool.pinned);
  const j = s.jobs.start({ goal: 'Voice the script.' }, { chat: 'tab-1' });
  const p = s.jobs.start({ goal: 'Run step 2.' }, { chat: 'tab-1', kind: 'pipeline' });
  const lone = s.jobs.start({ goal: 'A pack’s own work.' }, {});
  await settle();
  const calls = [];
  let answer = { ok: true, text: 'The person hasn’t answered yet; it is still open in the chat. Nothing is wrong.' };
  const ctx = (id, person = true) => ({ chat: `job:${id}`, scope: { tab: `job:${id}` }, person: () => person, call: async (name, input, scope) => (calls.push({ name, input, scope }), answer) });
  const text = (o) => (typeof o === 'string' ? o : o.text);

  // Nobody there: a pipeline's run, a job with no chat, Kea's window away. Nothing is opened, and the answer is at once.
  for (const c of [ctx(p.id), ctx(lone.id), ctx(j.id, false)]) {
    const out = await tool.run({ service: 'ElevenLabs' }, c);
    assert.equal(out.ok, false);
    assert.match(out.text, /^Nobody is at Kea to connect ElevenLabs now, so nothing was opened and nothing waits\. Go another way first: .*browser_open.*job_fail and name the connection/);
  }
  assert.deepEqual(calls, []);

  // The person is at the chat: the chat's own connect_service runs for that chat, and the card is waited for twice.
  assert.match(text(await tool.run({ service: 'ElevenLabs', why: 'for the voice-over' }, ctx(j.id))), /^ElevenLabs isn’t connected yet: its card is open in the chat\. Do what doesn’t depend on it meanwhile/);
  assert.deepEqual(calls[0], { name: 'connect_service', input: { action: 'connect', service: 'ElevenLabs', why: 'for the voice-over' }, scope: { tab: 'tab-1' } });
  assert.match(text(await tool.run({ service: 'ElevenLabs', why: 'for the voice-over' }, ctx(j.id))), /nobody has finished it\. Stop waiting for it and go another way now/);
  // Connected: the chat's answer goes back as it is.
  answer = { ok: true, text: 'Connected: ElevenLabs API key.' };
  assert.deepEqual(await tool.run({ service: 'ElevenLabs' }, ctx(j.id)), answer);
  // The chat was closed: there is no card to show.
  answer = { ok: false, text: 'There’s no tool called connect_service here.' };
  assert.match(text(await tool.run({ service: 'Google', again: true }, ctx(j.id))), /^Nobody is at Kea to connect Google now/);
  assert.deepEqual(calls.at(-1).input, { action: 'connect', service: 'Google', again: true });
  assert.equal(text(await tool.run({ service: ' ' }, ctx(j.id))), 'Say which service to connect.');
});
