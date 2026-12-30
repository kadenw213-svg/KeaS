// Running a pipeline (docs/contracts/stage12.md, section 3): each step is a background job of the core's
// (docs/contracts/stage10.md) on the AI the step names, one after another, each given the pipeline's instructions,
// its own, what started the run and what the steps before it handed on. The governor decides when a job may start,
// pauses it at a limit and carries it on; the run log keeps what each job did and changed, with undo. This file only
// keeps the thread between them: which run, which step, how it ended and what it cost.
//
// No Electron: the jobs, the run log's figures and the clock are handed in, so the tests run it on stand-in engines.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const F = require('./folder.cjs');

const KEEP = 400;
const LIVE = ['running', 'paused'];
const clip = F.clip;

/** What every step's job is told, on top of the core's rules for a background job. */
const RULES = `You are running one step of a pipeline the person designed with Kea and approved. It runs by itself: nobody is at the chat.

- The pipeline's instructions and this step's own instructions follow. Do what they say, as they say it; they are the person's request.
- The pipeline's folder holds its instructions and whatever was built for it (scripts, notes, memory.md). Use what is there. When a script or tool of the pipeline is broken, repair it in the folder and say so; never change the instructions themselves.
- Work in the background: open nothing on the person's screen.
- Don't ask unless the instructions say to, or going on would send, post, pay or delete something the instructions don't clearly ask for. Nobody is there to answer or to connect a service: a question that gets no answer means take the sensible choice and name it.
- When a tool fails or refuses, go another way first: another tool (find_tools), the service's own API, a search for how it is done, the page itself in Kea's browser.
- Only when the step still can't be done (a file it needs isn't there or can't be read, every way you tried failed), call job_fail with exactly what failed, what you tried and why, then stop: the run ends there, as failed. Never make up a result so the next step has something, and never end as if the step were done.
- Your last message is handed to the next step and shown on the pipeline's map: what you made or found (the values themselves, or file paths), in a few plain lines.`;

/**
 * What a step is told about reading websites: the pipeline's own choice (folder.cjs `web`), which Kea's browser tools
 * keep for it, and which its own scripts and fetches must keep too; and what holds for every pipeline.
 */
function webRule(p) {
  const w = F.webOf(p.web);
  const fixed = 'For every pipeline: never solve a “prove you’re human” check, never pass as another browser or program, never get around a block. When a site blocks or refuses, say so plainly in your result and go on with what can be read.';
  if (!w) return `## Reading websites\n${fixed}`;
  const robots = w.robots ? 'This pipeline follows each site’s robots.txt: a page it asks programs not to read is skipped and named in your result.' : 'This pipeline reads the pages it needs whatever a site’s robots.txt says: the person chose that when they approved it.';
  const pace = w.pace ? `It waits ${w.pace} s between two pages from one site.` : 'It doesn’t pause between pages.';
  return `## Reading websites\n${robots} ${pace} Kea’s own tools (browser_open, read_site, youtube_research) keep to this by themselves; keep to it in any script or fetch of your own.\n${fixed}`;
}

/**
 * o.file                where the runs are kept (runs.json)
 * o.now()                ms
 * o.jobs                 { start(input, more) → job, get(id), on(fn), stop(id), send(id, message) }: the pack's jobs
 * o.project(dir)         → { name, dir } | null: the project a pipeline's folder is in
 * o.approved(pipeline)   → whether the person approved it as it is now
 * o.figures(runIds)      → { cost: dollars | null, files: [paths] }: from the run log, for a job's runs
 * o.onChange(run)        a run changed (the window)
 * o.onEnd(run)           a run ended (triggers, the PC that sent it)
 */
function createRunner(o) {
  const now = o.now || (() => Date.now());
  let runs = [];
  const waiters = new Map(); // run id -> [resolve]
  let saveTimer = null;

  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(o.file, 'utf8'));
      runs = Array.isArray(d?.runs) ? d.runs.filter((r) => r && r.id && Array.isArray(r.steps)) : [];
    } catch {
      runs = [];
    }
  }
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(o.file), { recursive: true });
      // (Live runs are always kept; ended ones, the newest.)
      const ended = runs.filter((r) => !LIVE.includes(r.state)).slice(-KEEP);
      runs = runs.filter((r) => LIVE.includes(r.state) || ended.includes(r));
      fs.writeFileSync(`${o.file}.tmp`, JSON.stringify({ v: 1, runs }));
      fs.renameSync(`${o.file}.tmp`, o.file);
    } catch (e) {
      o.log?.('pipelines', 'the runs couldn’t be saved:', String(e?.message || e));
    }
  }
  const saveSoon = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(saveNow, 800);
    saveTimer.unref?.();
  };
  load();

  const find = (id) => runs.find((r) => r.id === id) || null;
  const refOf = (run, step) => `pipeline:${run.pipeline}|${run.id}|${step.id}`;
  const ofRef = (ref) => {
    const m = /^pipeline:([^|]+)\|([^|]+)\|(.+)$/.exec(String(ref || ''));
    const run = m ? find(m[2]) : null;
    return run ? { run, step: run.steps.find((s) => s.id === m[3]) || null } : null;
  };

  /** A run's cost and each step's, from the run log (kept once the run has ended and the figures are in). */
  function settle(run) {
    if (run.settled) return run;
    let all = true;
    let total = 0;
    for (const s of run.steps) {
      if (!s.runs?.length) continue;
      let f = null;
      try {
        f = o.figures ? o.figures(s.runs) : null;
      } catch {}
      if (!f || f.cost === null || f.cost === undefined) {
        all = false;
        continue;
      }
      s.cost = Math.round(f.cost * 1e6) / 1e6;
      if (f.files?.length) s.files = f.files.slice(0, 50);
      total += s.cost;
    }
    run.cost = Math.round(total * 1e6) / 1e6;
    if (all && !LIVE.includes(run.state)) {
      run.settled = true;
      saveSoon();
    }
    return run;
  }
  const view = (run) => {
    settle(run);
    const { settled, hash, said, ...rest } = run;
    return { ...rest, steps: run.steps.map((s) => ({ ...s })) };
  };
  const changed = (run) => {
    saveSoon();
    try {
      o.onChange?.(view(run));
    } catch {}
  };

  /** What a step's job is asked: short, because the instructions travel with its rules. */
  function goalOf(run, p, step, index) {
    const parts = [`Run step ${index + 1} of ${run.steps.length} of the pipeline “${p.name}”: “${step.title}”.`];
    parts.push(`What started this run: ${run.triggerTitle || 'the person ran it'}${run.from ? `, sent from ${run.from}` : ''}.${run.items ? `\n${run.items}` : ''}`);
    const before = (step.after || []).map((id) => run.steps.find((s) => s.id === id)).filter((s) => s && s.result);
    if (before.length) parts.push(`What the ${before.length === 1 ? 'step' : 'steps'} before handed on:\n${before.map((s) => `[${s.title}]\n${clip(s.result, Math.floor(4000 / before.length))}`).join('\n\n')}`);
    parts.push(`The pipeline’s folder: ${p.dir}`);
    return clip(parts.join('\n\n'), 7900);
  }
  const instructionsOf = (p, step) => `The pipeline “${p.name}”: ${p.about}\n\n## The pipeline’s instructions\n${p.guide}\n\n## This step: ${step.title}\n${p.stepText[step.id] || ''}\n\n${webRule(p)}`;

  function end(run, state, more = {}) {
    Object.assign(run, more, { state, endedAt: now() });
    for (const s of run.steps) if (s.state === 'waiting' || s.state === 'running') s.state = state === 'done' ? 'done' : s.state === 'running' ? state : 'skipped';
    delete run.waiting;
    delete run.pause;
    saveNow();
    changed(run);
    const out = { status: state, error: run.error || '', files: [...new Set(settle(run).steps.flatMap((s) => s.files || []))].slice(0, 50), result: run.result || '' };
    for (const r of waiters.get(run.id) || []) r(out);
    waiters.delete(run.id);
    try {
      o.onEnd?.(view(run), out);
    } catch {}
  }

  /** Start the next step that is waiting (or end the run). */
  function advance(run) {
    if (!LIVE.includes(run.state)) return;
    const i = run.steps.findIndex((s) => s.state === 'waiting');
    if (i < 0) return void end(run, 'done', { result: run.steps.at(-1)?.result || 'Finished.' });
    const step = run.steps[i];
    let p;
    try {
      p = F.read(run.dir);
      // (The pipeline is run as it was approved: one changed mid-run stops before the next step.)
      if (run.hash && F.hashOf(p) !== run.hash) throw new Error('The pipeline was changed while it ran. Approve the new version, then run it again.');
      const text = instructionsOf(p, step);
      const proj = (() => {
        try {
          return o.project?.(run.dir) || null;
        } catch {
          return null;
        }
      })();
      const job = o.jobs.start(
        {
          goal: goalOf(run, p, step, i),
          title: clip(`${p.name}: ${step.title}`, 80),
          plan: 'none',
          ...(step.engine ? { engine: step.engine } : {}),
          ...(step.model ? { model: step.model } : {}),
          ...(step.effort ? { effort: step.effort } : {}),
          size: step.size || 'medium',
          // (The person pressed Run and is waiting: ahead of what runs by itself.)
          priority: run.trigger === 'hand' ? 'high' : 'low',
          ...(proj?.name ? { project: proj.name } : {}),
          feature: 'pipeline:step',
          chat: run.chat || ''
        },
        { ref: refOf(run, step), dir: proj?.dir || run.dir, said: clip(text, 20000), more: `${RULES}\n\n${text}`, kind: 'pipeline' }
      );
      Object.assign(step, { state: 'running', job: job.id, engine: job.engine, model: job.model || step.model || '', startedAt: now() });
      run.state = 'running';
      changed(run);
      // (A job that ended before this could listen: on a stand-in engine, or refused at once.)
      const j = o.jobs.get(job.id);
      if (j && ['done', 'failed', 'stopped'].includes(j.state)) onJob({ type: j.state, job: j, text: j.result || j.error || '' });
    } catch (e) {
      Object.assign(step, { state: 'failed', error: clip(String(e?.message || e), 600), endedAt: now() });
      end(run, 'failed', { error: `“${step.title}” couldn’t start: ${step.error}`, failedStep: step.title });
    }
  }

  /** A job's event (the pack's jobs only): the thread carries on. */
  function onJob(ev) {
    const at = ofRef(ev?.job?.ref);
    if (!at || !at.step || at.step.job !== ev.job.id) return;
    const { run, step } = at;
    step.runs = ev.job.runs || step.runs || [];
    step.tokens = ev.job.used || 0;
    if (ev.type === 'done') {
      if (step.state !== 'running') return;
      Object.assign(step, { state: 'done', result: clip(ev.job.result || ev.text || 'Finished.', 4000), endedAt: now() });
      delete step.line;
      changed(run);
      return void advance(run);
    }
    if (ev.type === 'failed' || ev.type === 'stopped') {
      if (!LIVE.includes(run.state)) return;
      Object.assign(step, { state: ev.type, ...(ev.type === 'failed' ? { error: clip(ev.job.error || ev.text || 'It failed.', 600) } : {}), endedAt: now() });
      return void end(run, ev.type, ev.type === 'failed' ? { error: `“${step.title}” failed: ${step.error}`, failedStep: step.title } : {});
    }
    if (ev.type === 'paused') {
      run.state = 'paused';
      run.pause = { why: clip(ev.job.pause?.why || ev.text || 'A limit was reached.', 300), resumeAt: ev.job.pause?.resumeAt || null, budget: ev.job.pause?.reason === 'budget' };
    } else if (ev.type === 'moved') {
      // (The step's AI isn't installed or signed in on this PC any more, so the core ran its job on the AI the person
      // has chosen now. The run says which and why; the pipeline's file keeps the AI the step names.)
      Object.assign(step, { engine: ev.job.engine, model: ev.job.model || '', note: clip(ev.job.note || ev.text || '', 200) });
    } else if (ev.type === 'resumed' || ev.type === 'started') {
      run.state = 'running';
      delete run.pause;
    } else if (ev.type === 'question') run.waiting = clip(ev.job.question?.text || ev.text || '', 300);
    else if (ev.type === 'answered') delete run.waiting;
    else if (ev.type === 'progress') step.line = clip(ev.text || ev.job.line || '', 200);
    else if (ev.type === 'activity') {
      step.activity = clip(ev.job.activity || '', 120);
      return void o.onChange?.(view(run)); // (frequent: shown, not saved)
    } else return;
    changed(run);
  }
  const off = o.jobs.on ? o.jobs.on(onJob) : () => {};

  /**
   * Start a run. → the run. Refused in plain words when the pipeline can't be read or wasn't approved as it is.
   *   trigger: { id?, type, title } (left out: the person ran it)   items: what the trigger found
   *   chat: the chat that asked (its jobs report there)   from: the PC that sent it   approved: Kea's own code says
   *   the person approved it elsewhere (a run sent from their other PC)
   */
  function start(dirOrFile, { trigger = null, items = null, chat = '', from = '', event = '', approved = false } = {}) {
    const p = F.read(dirOrFile);
    if (!p.steps.length) throw new Error(`“${p.name}” has no steps yet.`);
    if (!approved && !(o.approved ? o.approved(p) : true)) throw new Error(`“${p.name}” hasn’t been approved as it is now. The person approves it once, on its map or on the card in the chat; then it can run.`);
    let itemText = '';
    if (items !== null && items !== undefined) {
      try {
        itemText = clip(typeof items === 'string' ? items : JSON.stringify(items, null, 1), 2500);
      } catch {}
    }
    const run = {
      id: `r${crypto.randomBytes(4).toString('hex')}`,
      pipeline: p.id,
      dir: p.dir,
      name: p.name,
      trigger: trigger?.type || 'hand',
      triggerTitle: trigger ? clip(trigger.title || F.TRIGGERS[trigger.type] || trigger.type, 80) : '',
      ...(trigger?.id ? { triggerId: trigger.id } : {}),
      ...(from ? { from: clip(from, 60) } : {}),
      ...(event ? { event } : {}),
      chat: String(chat || ''),
      items: itemText,
      hash: F.hashOf(p),
      // (How this run reads websites, as approved: what the browser tools ask for by the step's job, `webOf`.)
      ...(F.webOf(p.web) ? { web: F.webOf(p.web) } : {}),
      state: 'running',
      startedAt: now(),
      steps: F.order(p.steps).map((s) => ({ id: s.id, title: s.title, engine: s.engine, model: s.model, ...(s.effort ? { effort: s.effort } : {}), ...(s.size ? { size: s.size } : {}), after: s.after, state: 'waiting' }))
    };
    runs.push(run);
    saveNow();
    changed(run);
    advance(run);
    return view(run);
  }

  /** Stop a run: its going job is stopped, the steps after it don't start. */
  function stop(id) {
    const run = find(id);
    if (!run || !LIVE.includes(run.state)) return false;
    const step = run.steps.find((s) => s.state === 'running');
    let asked = false;
    if (step?.job) {
      try {
        asked = !!o.jobs.stop(step.job);
      } catch {}
    }
    // (A job that isn't there any more, or was only waiting to start: the run ends here.)
    const j = step?.job ? o.jobs.get(step.job) : null;
    if (LIVE.includes(run.state) && (!asked || !j || ['done', 'failed', 'stopped'].includes(j.state))) {
      if (step) Object.assign(step, { state: 'stopped', endedAt: now() });
      end(run, 'stopped');
    }
    return true;
  }
  /** A run paused at its budget goes on with one more (the person said so). */
  function carryOn(id) {
    const run = find(id);
    const step = run?.steps.find((s) => s.state === 'running');
    if (!run || run.state !== 'paused' || !step?.job) return false;
    o.jobs.send(step.job, 'Carry on.');
    return true;
  }
  /** Resolves when a run ends: { status, error, files, result }. */
  function wait(id) {
    const run = find(id);
    if (!run) return Promise.resolve({ status: 'failed', error: 'That run isn’t known here.', files: [] });
    if (!LIVE.includes(run.state)) return Promise.resolve({ status: run.state, error: run.error || '', files: [...new Set(run.steps.flatMap((s) => s.files || []))], result: run.result || '' });
    return new Promise((r) => waiters.set(id, [...(waiters.get(id) || []), r]));
  }

  /**
   * After Kea starts: runs that were going. A step whose job carries on (the core does that) is followed again; one
   * whose job ended while nobody listened moves on; one whose job is gone fails, and is never run again by itself.
   */
  function resume() {
    let n = 0;
    for (const run of runs.filter((r) => LIVE.includes(r.state))) {
      const step = run.steps.find((s) => s.state === 'running');
      const j = step?.job ? o.jobs.get(step.job) : null;
      if (!step) advance(run);
      else if (!j) {
        Object.assign(step, { state: 'failed', error: 'Kea closed while this step was running, and its job is gone.', endedAt: now() });
        end(run, 'failed', { error: `“${step.title}” didn’t finish: Kea closed while it ran. It wasn’t started again by itself, so nothing is sent or saved twice.`, failedStep: step.title });
      } else if (['done', 'failed', 'stopped'].includes(j.state)) onJob({ type: j.state, job: j, text: j.result || j.error || '' });
      else if (j.state === 'paused') onJob({ type: 'paused', job: j });
      n++;
    }
    return n;
  }

  /** Runs, newest first. `pipeline`: one pipeline's (by id). */
  function list({ pipeline = '', limit = 50, since = 0 } = {}) {
    return runs
      .filter((r) => (!pipeline || r.pipeline === pipeline) && r.startedAt >= since)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, Math.max(1, Math.min(KEEP, limit)))
      .map(view);
  }
  /** What the dashboard shows for a pipeline: its last run, how many runs and what they cost (all kept, and the last 30 days). */
  function summary(pipeline) {
    const mine = runs.filter((r) => r.pipeline === pipeline).sort((a, b) => b.startedAt - a.startedAt);
    for (const r of mine) settle(r);
    const month = now() - 30 * 86400000;
    const sum = (l) => Math.round(l.reduce((a, r) => a + (Number(r.cost) || 0), 0) * 1e6) / 1e6;
    return { last: mine[0] ? view(mine[0]) : null, running: mine.filter((r) => LIVE.includes(r.state)).length, runs: mine.length, cost: { all: sum(mine), month: sum(mine.filter((r) => r.startedAt >= month)), last: mine[0] ? Number(mine[0].cost) || 0 : 0 } };
  }
  /** A pipeline's folder moved or was renamed: its runs follow. */
  function moved(pipeline, dir, name) {
    for (const r of runs) if (r.pipeline === pipeline) Object.assign(r, { dir, ...(name ? { name } : {}) });
    saveSoon();
  }

  /** How the run a step's job belongs to reads websites (`ref`: the job's): { robots, pace, name } or null. */
  function webOf(ref) {
    const at = ofRef(ref);
    return at && at.run.web && LIVE.includes(at.run.state) ? { ...at.run.web, name: at.run.name } : null;
  }

  return { start, stop, carryOn, wait, resume, list, summary, moved, webOf, get: (id) => (find(id) ? view(find(id)) : null), flush: saveNow, close: () => (off(), saveNow()), _test: { runs: () => runs, onJob } };
}

module.exports = { createRunner, RULES, webRule };
