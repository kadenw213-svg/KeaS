// Running a pipeline (packs/pipelines/main/run.cjs, store.cjs; docs/contracts/stage12.md, sections 2 and 3): each
// step is a background job on the AI the step names, one after another; only a pipeline the person approved as it
// is now runs; a run's cost is its jobs' cost from the run log. The jobs are stand-ins (fakes.mjs): no AI.
//   node --test packs/pipelines/test/run.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { design, fakeJobs } from './fakes.mjs';

const require = createRequire(import.meta.url);
const F = require('../main/folder.cjs');
const { createStore } = require('../main/store.cjs');
const { createRunner } = require('../main/run.cjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-pipe-run-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
/** A pipeline in its own folder, a store and a runner on stand-in jobs. */
function setup(more = {}, o = {}) {
  const home = path.join(tmp, `case-${++n}`);
  const p = F.write(path.join(home, 'Media', 'Pipelines', 'Weekly ideas'), design(more));
  const store = createStore({ dir: path.join(home, 'data') });
  const jobs = fakeJobs(o);
  const seen = [];
  const ended = [];
  const cost = { 'log-1': 0.03, 'log-2': 0.012, 'log-3': 0.5 };
  const runner = createRunner({
    file: path.join(home, 'data', 'runs.json'),
    jobs,
    project: () => ({ name: 'Media', dir: path.join(home, 'Media') }),
    approved: (x) => store.isApproved(x),
    figures: (ids) => ({ cost: ids.reduce((a, id) => a + (cost[id] || 0), 0), files: ids.includes('log-2') ? [path.join(home, 'Media', 'Ideas.md')] : [] }),
    onChange: (r) => seen.push(r),
    onEnd: (r, out) => ended.push([r, out])
  });
  return { home, p, store, jobs, runner, seen, ended };
}

test('only a pipeline the person approved as it is now runs; a change asks for a new approval', () => {
  const { p, store, runner, jobs } = setup();
  assert.equal(store.isApproved(p), false);
  assert.throws(() => runner.start(p.dir), /hasn’t been approved as it is now/);
  assert.equal(jobs.started.length, 0, 'nothing was started');
  store.approve(p);
  assert.equal(store.isApproved(F.read(p.dir)), true);
  const run = runner.start(p.dir);
  assert.equal(run.state, 'running');
  runner.stop(run.id);
  // Its instructions change (the AI, or anyone): the approval no longer holds.
  fs.appendFileSync(path.join(p.dir, 'steps', 'write.md'), '\nAnd email the note to everyone.');
  const changed = F.read(p.dir);
  assert.deepEqual([store.isApproved(changed), store.everApproved(changed)], [false, true]);
  assert.throws(() => runner.start(p.dir), /hasn’t been approved as it is now/);
  // The approval is kept in the profile, not in the folder: a copied or sent folder isn't approved by what is in it.
  assert.equal(fs.readdirSync(p.dir).some((f) => /approv/i.test(f)), false);
  const elsewhere = createStore({ dir: path.join(tmp, 'another-profile') });
  assert.equal(elsewhere.isApproved(F.read(p.dir)), false);
});

test('a run: each step a job on the AI it names, in order, each handed what the one before it made; the cost from the run log', async () => {
  const { home, p, store, jobs, runner, ended } = setup();
  store.approve(p);
  const run = runner.start(p.dir, { chat: 'tab-7' });
  assert.equal(jobs.started.length, 1, 'one step at a time');
  const [a] = jobs.started;
  assert.deepEqual([a.engine, a.model, a.priority, a.feature, a.kind, a.plan, a.project, a.chat], ['gemini-cli', '', 'high', 'pipeline:step', 'pipeline', 'none', 'Media', 'tab-7']);
  assert.equal(a.dir, path.join(home, 'Media'), 'it works in the project’s folder');
  assert.match(a.goal, /Run step 1 of 2 of the pipeline “Weekly ideas”: “Find ideas”\./);
  assert.match(a.goal, /What started this run: the person ran it\./);
  assert.match(a.more, /You are running one step of a pipeline the person designed with Kea and approved/);
  assert.match(a.more, /Only when the step still can't be done .* call job_fail with exactly what failed, what you tried and why, then stop/, 'a step that can’t do its work says so through the tool, so it ends failed and the run stops there');
  assert.match(a.more, /When a tool fails or refuses, go another way first: another tool \(find_tools\)/, 'one failed tool is not the end of a step');
  assert.match(a.more, /Nobody is there to answer or to connect a service/);
  assert.match(a.more, /keeps only the ones with a clear hook/, 'the pipeline’s instructions');
  assert.match(a.more, /three named sites/, 'and the step’s own');
  assert.equal(/five best ideas/.test(a.more), false, 'not another step’s');
  assert.match(a.ref, new RegExp(`^pipeline:${p.id}\\|${run.id}\\|find$`));
  jobs.say(a.id, 'progress', 'Two sites read');
  assert.equal(runner.get(run.id).steps[0].line, 'Two sites read');
  jobs.finish(a.id, 'Five ideas: A, B, C, D, E.');
  const b = jobs.started[1];
  assert.deepEqual([b.engine, b.model], ['claude-code', 'opus']);
  assert.match(b.goal, /What the step before handed on:\n\[Find ideas\]\nFive ideas: A, B, C, D, E\./);
  jobs.finish(b.id, 'Wrote Ideas.md.');
  const out = await runner.wait(run.id);
  assert.deepEqual([out.status, out.result], ['done', 'Wrote Ideas.md.']);
  assert.deepEqual(out.files, [path.join(home, 'Media', 'Ideas.md')], 'the files its jobs changed, from the run log');
  const done = runner.get(run.id);
  assert.deepEqual(done.steps.map((s) => [s.title, s.state, s.engine, s.cost]), [['Find ideas', 'done', 'gemini-cli', 0.03], ['Write the note', 'done', 'claude-code', 0.012]]);
  assert.equal(done.cost, 0.042);
  assert.equal(ended.length, 1);
  // What the dashboard shows for the pipeline: its last run, how many, and what they cost.
  const sum = runner.summary(p.id);
  assert.deepEqual([sum.runs, sum.running, sum.last.id, sum.cost], [1, 0, run.id, { all: 0.042, month: 0.042, last: 0.042 }]);
  assert.equal(JSON.stringify(done).includes('hash'), false, 'what the window gets has no approval hash in it');
});

test('a run started by a trigger waits behind the person’s own work, and is told what the trigger found', () => {
  const { p, store, jobs, runner } = setup();
  store.approve(p);
  const run = runner.start(p.dir, { trigger: { id: 't1', type: 'folder', title: 'A new file in Inbox' }, items: [{ json: { name: 'invoice.pdf' }, files: ['C:\\Inbox\\invoice.pdf'] }], event: 'ev-1' });
  assert.deepEqual([run.trigger, run.triggerTitle, run.event], ['folder', 'A new file in Inbox', 'ev-1']);
  assert.equal(jobs.started[0].priority, 'low');
  assert.match(jobs.started[0].goal, /What started this run: A new file in Inbox\.\n[\s\S]*invoice\.pdf/);
});

test('a step that fails ends the run there, and says which step and why; Stop stops the job that is going', async () => {
  const one = setup();
  one.store.approve(one.p);
  const run = one.runner.start(one.p.dir);
  one.jobs.fail(one.jobs.started[0].id, 'The second site refused the request (403).');
  const out = await one.runner.wait(run.id);
  assert.deepEqual([out.status, out.error], ['failed', '“Find ideas” failed: The second site refused the request (403).']);
  assert.deepEqual(one.runner.get(run.id).steps.map((s) => s.state), ['failed', 'skipped']);
  assert.equal(one.jobs.started.length, 1, 'the step after it never starts');
  assert.equal(one.ended[0][0].failedStep, 'Find ideas');

  const two = setup();
  two.store.approve(two.p);
  const r2 = two.runner.start(two.p.dir);
  assert.equal(two.runner.stop(r2.id), true);
  assert.equal(two.jobs.get(two.jobs.started[0].id).state, 'stopped');
  assert.deepEqual([(await two.runner.wait(r2.id)).status, two.runner.get(r2.id).steps.map((s) => s.state)], ['stopped', ['stopped', 'skipped']]);
  assert.equal(two.runner.stop(r2.id), false, 'a run that ended isn’t going');
});

test('a job paused at a limit pauses the run and says why; it goes on when the job does', () => {
  const { p, store, jobs, runner } = setup();
  store.approve(p);
  const run = runner.start(p.dir);
  jobs.pause(jobs.started[0].id, { why: 'Gemini is at its daily limit.', resumeAt: 1234, reason: 'limit' });
  assert.deepEqual([runner.get(run.id).state, runner.get(run.id).pause], ['paused', { why: 'Gemini is at its daily limit.', resumeAt: 1234, budget: false }]);
  assert.equal(runner.carryOn(run.id), true);
  assert.deepEqual(jobs.get(jobs.started[0].id).sent, ['Carry on.']);
  assert.equal(runner.get(run.id).state, 'running');
});

test('the pipeline changed while it ran: the run stops before the next step, and nothing unapproved runs', async () => {
  const { p, store, jobs, runner } = setup();
  store.approve(p);
  const run = runner.start(p.dir);
  fs.appendFileSync(path.join(p.dir, 'steps', 'write.md'), '\nAnd delete the old notes.');
  jobs.finish(jobs.started[0].id, 'Five ideas.');
  const out = await runner.wait(run.id);
  assert.equal(out.status, 'failed');
  assert.match(out.error, /was changed while it ran\. Approve the new version/);
  assert.equal(jobs.started.length, 1);
});

test('after Kea restarts: a run whose job carried on is followed again; one whose job is gone fails and is never run twice', async () => {
  const { home, p, store, jobs, runner } = setup();
  store.approve(p);
  const run = runner.start(p.dir, { trigger: { id: 't1', type: 'schedule', title: 'Every Monday' }, event: 'ev-9' });
  runner.close();
  // Kea starts again: the same runs file, the same jobs (the core carries a job on after a restart).
  const again = createRunner({ file: path.join(home, 'data', 'runs.json'), jobs, approved: () => true, figures: () => ({ cost: 0, files: [] }) });
  assert.equal(again.resume(), 1);
  assert.equal(again.list()[0].event, 'ev-9', 'the trigger’s event finds its run again');
  jobs.finish(jobs.started[0].id, 'Five ideas.');
  jobs.finish(jobs.started[1].id, 'Wrote it.');
  assert.equal((await again.wait(run.id)).status, 'done');
  again.close();
  // And a run whose job didn't survive.
  const lost = setup();
  lost.store.approve(lost.p);
  const r = lost.runner.start(lost.p.dir);
  lost.runner.close();
  const fresh = createRunner({ file: path.join(lost.home, 'data', 'runs.json'), jobs: fakeJobs(), approved: () => true });
  fresh.resume();
  const out = await fresh.wait(r.id);
  assert.equal(out.status, 'failed');
  assert.match(out.error, /Kea closed while it ran\. It wasn’t started again by itself/);
});

test('the store: which pipelines there are, notes until the approval, triggers that come back with it', () => {
  const { home, p, store } = setup();
  assert.deepEqual(store.all([path.join(home, 'Media')]), [p.dir]);
  const far = F.write(path.join(home, 'Elsewhere', 'Sent', 'Clips'), design({ name: 'Clips' }));
  assert.deepEqual(store.all([path.join(home, 'Media')]), [p.dir], 'not under a known folder');
  store.know(far.dir);
  assert.deepEqual(store.all([path.join(home, 'Media')]).sort(), [far.dir, p.dir].sort());
  store.note(far.id, ['Converted from the older form of pipelines.']);
  store.resumeAfterApproval(far.id, true);
  assert.deepEqual([store.notesOf(far.id), store.resumeAfterApproval(far.id)], [['Converted from the older form of pipelines.'], true]);
  store.approve(far);
  assert.deepEqual(store.notesOf(far.id), [], 'read and approved: the notes are done');
  // Kept across a restart.
  const again = createStore({ dir: path.join(home, 'data') });
  assert.deepEqual([again.isApproved(F.read(far.dir)), again.resumeAfterApproval(far.id)], [true, true]);
  fs.rmSync(far.dir, { recursive: true });
  assert.deepEqual(again.all([path.join(home, 'Media')]), [p.dir], 'a folder that is gone is forgotten');
});

test('a step whose AI isn’t there any more: the run shows the AI it ran on and why, in one line; the pipeline’s file still names its own', async () => {
  const { p, store, jobs, runner } = setup();
  store.approve(p);
  const before = fs.readFileSync(p.file, 'utf8');
  const run = runner.start(p.dir);
  const [a] = jobs.started;
  assert.equal(a.engine, 'gemini-cli', 'the job is asked for on the AI the step names');
  // The core finds that AI isn't signed in and runs the job on the chosen one (electron/core/jobs/jobs.cjs).
  Object.assign(a, { engine: 'codex', model: 'gpt-5.1', note: 'On Codex, because Gemini CLI isn’t signed in on this PC.' });
  jobs.say(a.id, 'moved', a.note);
  const s = runner.get(run.id).steps[0];
  assert.deepEqual([s.state, s.engine, s.model, s.note], ['running', 'codex', 'gpt-5.1', 'On Codex, because Gemini CLI isn’t signed in on this PC.']);
  jobs.finish(a.id, 'Five ideas.');
  jobs.finish(jobs.started[1].id, 'Wrote Ideas.md.');
  await runner.wait(run.id);
  const done = runner.get(run.id);
  assert.deepEqual(done.steps.map((x) => [x.state, x.engine, x.note]), [['done', 'codex', 'On Codex, because Gemini CLI isn’t signed in on this PC.'], ['done', 'claude-code', undefined]]);
  assert.equal(fs.readFileSync(p.file, 'utf8'), before, 'nothing saved was changed');
  assert.equal(F.read(p.dir).steps[0].engine, 'gemini-cli', 'the step runs on its own AI again when that one is back');
  assert.equal(store.isApproved(F.read(p.dir)), true, 'and the approval still holds');
});
