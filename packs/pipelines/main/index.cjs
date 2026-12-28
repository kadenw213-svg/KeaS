// The Pipelines pack, main process (docs/contracts/stage12.md). A pipeline is a folder in a project (folder.cjs):
// instructions, what starts it, whatever the AI built for it, and a short description. This file is Kea's part:
//   - finding the pipelines there are, and what the person approved (store.cjs);
//   - running one: each step a background job of the core's on the AI the step names (run.cjs);
//   - starting them on their triggers (the core's trigger service gets this pack's runner);
//   - taking and sending a pipeline's folder for "Run on another PC" (the core's remote runs ask by name);
//   - the AI's tools for designing one in a chat (tools.cjs), and the window's calls ("pipelines:op");
//   - bringing the older step-graph pipelines over, once (data move 1 leaves the order; old.cjs does it).
// With the pack off nothing is checked, started or kept running for; every pipeline keeps its state.
'use strict';
const fs = require('fs');
const path = require('path');
const api = require('../../../electron/core/packs/api.cjs');
const F = require('./folder.cjs');
const { createStore } = require('./store.cjs');
const { createRunner } = require('./run.cjs');
const old = require('./old.cjs');
const { convert } = require('./convert.cjs');
const pipelineTools = require('./tools.cjs');

let S = null; // what this pack keeps while it is on: { store, runner, ctx }
const need = () => {
  if (!S) throw new Error('Pipelines is switched off (Settings → Packs).');
  return S;
};
const profile = () => require('electron').app.getPath('userData');

// ---------- Where pipelines are ----------
/** The pipelines folder outside every workspace (the core's: Settings, Kea cloud › Pipelines, or Documents). */
const baseRoot = () => api.pipelineFolders.baseRoot();
/** Every workspace on this PC: [{ name, dir, pipelines }]. */
function workspaces() {
  try {
    return api.spaces.list(api.spaces.homeHere());
  } catch {
    return [];
  }
}
/** Every folder pipelines are looked for in. */
const roots = () => [...workspaces().map((w) => w.dir), baseRoot()];
/** The project a folder is in: { name, dir } (a workspace), or null. */
function projectOf(dir) {
  const full = path.resolve(String(dir)).toLowerCase() + path.sep;
  const w = workspaces().find((x) => full.startsWith(path.resolve(x.dir).toLowerCase() + path.sep));
  return w ? { name: w.name, dir: w.dir } : null;
}
/** Where a new pipeline goes: the named project's Pipelines folder, the picked workspace's, or the pipelines folder. */
function parentFor(project) {
  const name = String(project || '').trim();
  const w = name ? workspaces().find((x) => x.name.toLowerCase() === name.toLowerCase()) : null;
  let dir = w ? w.pipelines : '';
  if (!dir && name && path.isAbsolute(name) && fs.existsSync(name)) dir = path.join(name, 'Pipelines');
  if (!dir && !name) {
    try {
      dir = api.spaces.activeHere()?.pipelines || '';
    } catch {}
  }
  if (!dir) dir = baseRoot();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------- The run log's figures ----------
function figures(runIds) {
  const log = api.runlog.get();
  if (!log) return null;
  let cost = 0;
  const files = [];
  for (const id of runIds) {
    const r = log.get(id);
    // (A run whose end isn't written yet has no cost: asked again later.)
    if (!r || r.state === 'running') return { cost: null, files };
    cost += Number(r.cost) || 0;
    for (const c of r.changes || []) if (c.change !== 'deleted' && c.path) files.push(path.isAbsolute(c.path) ? c.path : path.join(r.folder || '', c.path));
  }
  return { cost, files: [...new Set(files)] };
}

// ---------- Triggers ----------
const T = () => api.pipelineTriggers;
const eventRuns = new Map(); // trigger event id -> run id (while it goes)
/** What the core's trigger service runs a fired event with. */
const triggerRunner = {
  run(ev) {
    const { runner, store } = need();
    const p = F.read(ev.path);
    const t = ev.type === 'remote' ? { type: 'remote', title: 'Run on this PC' } : p.triggers.find((x) => x.id === ev.node) || { id: ev.node, type: ev.type, title: F.TRIGGERS[ev.type] || ev.type };
    // (A run sent from the person's other PC was approved there, as it is here: the hash that came with it says so.)
    const approved = ev.type === 'remote' && !!ev.approved && ev.approved === F.hashOf(p);
    store.know(p.dir);
    const run = runner.start(ev.path, { trigger: t, items: ev.items && ev.items.length ? ev.items : null, from: ev.from || '', event: ev.id, approved });
    eventRuns.set(ev.id, run.id);
    return runner.wait(run.id).finally(() => eventRuns.delete(ev.id));
  },
  /** An event whose run was going when Kea closed: its jobs carry on, so the run is followed again. */
  resumed(id) {
    const { runner } = need();
    const run = runner.list({ limit: 400 }).find((r) => r.event === id && ['running', 'paused'].includes(r.state));
    if (!run) return null;
    eventRuns.set(id, run.id);
    return runner.wait(run.id).finally(() => eventRuns.delete(id));
  },
  stop(id) {
    const run = eventRuns.get(id);
    if (run) S?.runner.stop(run);
  }
};
/** A pipeline's triggers on this PC: { known, active, triggers: { id: { nextRun, lastFired, lastError, note } } }. */
const triggerState = (p) => {
  try {
    return T().status(p.file);
  } catch {
    return { known: false, active: false, triggers: {} };
  }
};
/** Turn a pipeline's triggers on or off. On needs the person's approval of the pipeline as it is now. */
function setOn(dir, on) {
  const { store } = need();
  const p = F.read(dir);
  if (on && !store.isApproved(p)) throw new Error(`“${p.name}” hasn’t been approved as it is now. The person approves it once, on its map or on the card in the chat; then it can be turned on.`);
  const r = T().setActive(p.file, !!on);
  if (r && r.ok === false) throw new Error(r.error || 'It couldn’t be switched.');
  store.know(p.dir);
  if (!on) store.resumeAfterApproval(p.id, false);
  changed({ dir: p.dir });
  return rowOf(p.dir);
}

// ---------- What the window and the AI see ----------
function changed(more = {}) {
  try {
    S?.ctx.send('pipelines:event', { type: 'changed', ...more });
  } catch {}
}
/** One pipeline as a row: the description, whether it is approved and on, when it runs next, its last run and what it cost. */
function rowOf(dir) {
  const { store, runner } = need();
  let p;
  try {
    p = F.read(dir);
  } catch (e) {
    return { dir, file: F.fileOf(dir), id: '', name: path.basename(dir), about: '', problem: String(e?.message || e), steps: [], triggers: [], tools: [], starts: '', project: '', approved: false, everApproved: false, on: false, nextRun: null, last: null, running: 0, runs: 0, cost: { all: 0, month: 0, last: 0 } };
  }
  const st = triggerState(p);
  const proj = projectOf(p.dir);
  const next = Object.values(st.triggers || {}).map((t) => t.nextRun).filter(Boolean).sort()[0] || null;
  const problems = Object.values(st.triggers || {}).map((t) => t.lastError).filter(Boolean);
  return {
    dir: p.dir,
    file: p.file,
    id: p.id,
    name: p.name,
    about: p.about,
    project: proj ? proj.name : '',
    triggers: p.triggers.map((t) => ({ id: t.id, type: t.type, title: t.title, ...(st.triggers?.[t.id] ? { note: st.triggers[t.id].note || '', nextRun: st.triggers[t.id].nextRun || null, lastError: st.triggers[t.id].lastError || null } : {}) })),
    starts: F.triggerWords(p),
    ...(F.webWords(p) ? { web: F.webWords(p) } : {}),
    steps: F.order(p.steps).map((s) => ({ id: s.id, title: s.title, about: s.about, engine: s.engine, model: s.model, after: s.after, ...(s.effort ? { effort: s.effort } : {}) })),
    tools: p.tools,
    ...(p.builder ? { builder: p.builder } : {}),
    ...(p.from ? { from: p.from } : {}),
    approved: store.isApproved(p),
    everApproved: store.everApproved(p),
    on: !!st.active,
    nextRun: st.active ? next : null,
    ...(problems.length ? { triggerProblem: problems[0] } : {}),
    ...runner.summary(p.id)
  };
}
/** Every pipeline on this PC, by name. */
function list() {
  const { store } = need();
  return store.all(roots()).map(rowOf).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}
/** One pipeline whole, for its map: the row, its instructions, the files in its folder and its last runs. */
function get(dir) {
  const { runner, store } = need();
  const row = rowOf(F.dirOf(dir));
  if (row.problem) return row;
  const p = F.read(row.dir);
  store.know(p.dir);
  const files = [];
  const walk = (d, rel, depth) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= 200 || e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) depth < 3 && e.name !== 'node_modules' && walk(path.join(d, e.name), r, depth + 1);
      else if (r !== F.FILE && r !== F.GUIDE && !/^steps\/[^/]+\.md$/.test(r)) files.push(r);
    }
  };
  try {
    walk(p.dir, '', 0);
  } catch {}
  return { ...row, guide: p.guide, stepText: p.stepText, files, runList: runner.list({ pipeline: p.id, limit: 30 }), notes: store.notesOf(p.id) };
}
/** A pipeline by what the AI or the person called it: a folder, a description file, or its name. */
function resolve(what) {
  const s = String(what || '').trim();
  if (!s) throw new Error('Say which pipeline: its name, or its folder.');
  if (path.isAbsolute(s) && F.isPipeline(F.dirOf(s))) return F.dirOf(s);
  const all = list();
  const hit = all.filter((p) => p.name.toLowerCase() === s.toLowerCase() || p.id === s);
  if (hit.length === 1) return hit[0].dir;
  if (hit.length > 1) throw new Error(`There are ${hit.length} pipelines called “${s}”: ${hit.map((p) => p.dir).join('; ')}. Name the folder.`);
  throw new Error(`There’s no pipeline called “${s}”. The pipelines there are: ${all.map((p) => p.name).join(', ') || 'none yet'}.`);
}

/** The project a chat is in, by name ('' for Home). */
function chatProject(chat) {
  try {
    const v = api.vault.get();
    return v.vault.project(v.projectFor({}, {}, chat)).id || '';
  } catch {
    return '';
  }
}
/** The AI that builds what a pipeline needs (Settings → Pipelines); not set: the AI the person chose in Kea. */
function builder() {
  // (An older setting naming Kea's included AI means the AI chosen in Kea: folder.cjs engineOf.)
  const engine = F.engineOf(api.settings.get('pipelines.builder', '') || '');
  const chosen = api.engineChoice.chosen();
  return F.ENGINES.includes(engine) && engine ? { engine, model: String(api.settings.get('pipelines.builderModel', '') || '') } : { engine: chosen.engine, model: chosen.model || '' };
}

/**
 * Every step names its AI: one left open gets the AI the person has chosen in Kea now, written into the description.
 * (With no AI of their own chosen yet it stays open, and runs on whichever they set up.)
 */
function named(d) {
  if (!Array.isArray(d.steps)) return d;
  const c = api.engineChoice.chosen();
  if (!F.ENGINES.includes(c.engine)) return d;
  for (const s of d.steps) {
    if (s && typeof s === 'object' && !F.engineOf(s.engine)) {
      // (Saved on Kea's included AI: its model is not one of the chosen AI's.)
      if (s.engine) s.model = '';
      s.engine = c.engine;
      if (!s.model) s.model = c.model || '';
    }
  }
  return d;
}

/**
 * Save a design (the AI's pipeline_save, once the person said to build): a new folder, or a change to one. With
 * `build` (what still has to be made for it: scripts, a saved tool), a background job on the builder AI makes it in
 * the folder while the chat goes on.
 */
function save(input, { chat = '' } = {}) {
  const { store, ctx } = need();
  const existing = input.pipeline ? resolve(input.pipeline) : '';
  const dir = existing || F.freeDir(parentFor(input.project || (chat ? chatProject(chat) : '')), input.name);
  const before = existing ? F.hashOf(existing) : '';
  const b = builder();
  const p = F.write(dir, named({ ...input, ...(Array.isArray(input.steps) ? { steps: input.steps.map((s) => ({ ...s })) } : {}), ...(existing ? {} : { builder: b }) }));
  store.know(p.dir);
  const same = !!before && before === F.hashOf(p);
  // (Changed: what was approved no longer holds, so its triggers wait for the person's yes.)
  if (existing && !same && triggerState(p).active) {
    try {
      T().setActive(p.file, false);
      store.resumeAfterApproval(p.id, true);
    } catch {}
  }
  let job = null;
  const build = String(input.build || '').trim();
  if (build) {
    const proj = projectOf(p.dir);
    job = ctx.jobs.start(
      {
        goal: `Build what the pipeline “${p.name}” needs, in its folder ${p.dir}:\n${build}\n\nIts instructions are in PIPELINE.md and steps/ there: read them first. Put scripts in the folder’s scripts folder; a tool every chat should have is saved with save_tool. Test what you build. Don’t change the instructions or pipeline.keapipe: say in your last message what a step should use, and the chat will update them.`,
        title: `Build “${p.name}”`,
        plan: 'none',
        engine: b.engine,
        ...(b.model ? { model: b.model } : {}),
        priority: 'normal',
        ...(proj ? { project: proj.name } : {}),
        feature: 'pipeline:build',
        chat
      },
      { ref: `pipeline-build:${p.id}`, dir: proj?.dir || p.dir }
    );
  }
  changed({ dir: p.dir });
  if (!store.isApproved(p)) ctx.send('pipelines:event', { type: 'saved', chat: String(chat || ''), row: rowOf(p.dir), changed: !!existing });
  return { pipeline: p, created: !existing, same, job };
}

/**
 * The person's yes to a pipeline as it is now. Only from a real click on Kea's own window: nothing the AI can call
 * ends here. `on`: turn its triggers on too. `run`: run it now.
 */
function approve(dir, { on = false, run = false, chat = '' } = {}) {
  const { store, runner } = need();
  const p = F.read(dir);
  if (!p.steps.length) throw new Error(`“${p.name}” has no steps yet.`);
  store.approve(p);
  const out = { approved: true, on: false, run: null };
  if (p.triggers.length && (on || store.resumeAfterApproval(p.id))) {
    try {
      const r = T().setActive(p.file, true);
      if (r && r.ok === false) throw new Error(r.error);
      out.on = true;
    } catch (e) {
      out.problem = String(e?.message || e);
    }
    store.resumeAfterApproval(p.id, false);
  }
  if (run) out.run = runner.start(p.dir, { chat });
  changed({ dir: p.dir });
  return out;
}

/** Rename a pipeline: its folder, its name, and its triggers and runs follow. */
function rename(dir, name) {
  const { store, runner } = need();
  const p = F.read(dir);
  const clean = F.cleanName(name);
  if (!clean) throw new Error('Give the pipeline a name.');
  const to = path.join(path.dirname(p.dir), clean);
  if (to.toLowerCase() !== p.dir.toLowerCase() && fs.existsSync(to)) throw new Error(`There’s already something called “${clean}” in that folder.`);
  if (to !== p.dir) fs.renameSync(p.dir, to);
  const raw = JSON.parse(F.readText(F.fileOf(to)));
  F.writeText(F.fileOf(to), `${JSON.stringify({ ...raw, name: clean }, null, 2)}\n`);
  try {
    T().moved(p.file, F.fileOf(to));
  } catch {}
  store.moved(p.dir, to);
  runner.moved(p.id, to, clean);
  changed({ dir: to, from: p.dir });
  return rowOf(to);
}
/** Remove a pipeline: its triggers are forgotten and its folder goes to the Recycle Bin. */
async function remove(dir) {
  const { store } = need();
  const p = F.read(dir);
  try {
    T().setActive(p.file, false);
  } catch {}
  await require('electron').shell.trashItem(p.dir);
  store.forget(p.dir, p.id);
  changed({ from: p.dir });
  return true;
}

// ---------- Run on another PC (the core's remote runs ask these by name) ----------
/** What travels: the folder's instructions and scripts, and the hash the person approved. Never footage or renders. */
function payloadFor(file) {
  const { store } = need();
  const p = F.read(file);
  if (!store.isApproved(p)) throw new Error(`“${p.name}” hasn’t been approved as it is now. Approve it on its map, then send it.`);
  const packed = F.pack(p.dir);
  return { v: 2, name: p.name, id: p.id, files: packed.files, left: packed.left.map((l) => l.path).slice(0, 40), approved: F.hashOf(p) };
}
/** A sent folder lands in `dir` (its own place in Kea cloud here, or "Sent from other PCs"). → { file, name, approved }. */
function takeFolder(payload, dir) {
  const { store } = need();
  F.unpack(dir, payload.files);
  const p = F.read(dir);
  store.know(p.dir);
  changed({ dir: p.dir });
  return { file: p.file, name: p.name, approved: String(payload.approved || '') };
}
/**
 * A run sent by an older Kea (the pipeline as its steps): converted into a folder here and run as that. The person
 * pressed Run on it there, which is all the approval the older form had. → { file, name, approved }.
 */
function takeOld(flowText, dir) {
  const { store } = need();
  const made = convert(flowText, { file: `${path.basename(dir)}.keaflow` });
  // (The same pipeline sent again lands in the same folder: its instructions are written again from what came.)
  const p = F.write(dir, named(made.description));
  store.know(p.dir);
  store.note(p.id, ['Sent from a PC with an older Kea, and converted here to run.', ...made.notes]);
  changed({ dir: p.dir });
  return { file: p.file, name: p.name, approved: F.hashOf(p) };
}

// ---------- The older pipelines, once ----------
const researchInto = ({ dir, slug, title, text }) => {
  // (The form research has since Stage 11: a note of the project, research/<topic>.)
  const v = api.vault.get();
  const proj = projectOf(dir);
  const p = v.vault.project(proj ? proj.name : '');
  if (!v.vault.notes.find(p, `research/${slug}`)) v.vault.notes.write(p, { note: `research/${slug}`, title, body: text.replace(/^# .*\n+/, ''), by: 'kea', extra: { found: new Date().toISOString().slice(0, 10), keep: '90' } });
};
/** Convert every older pipeline this PC has (data move 1 left the order). What is done isn't done again. */
function bringOver() {
  const { store, ctx } = need();
  const order = store.order();
  if (!order || order.state !== 'pending') return null;
  const day = new Date().toISOString().slice(0, 10);
  const backups = path.join(profile(), 'backups', day, 'pipelines-0001-pipeline-folders');
  const wasOn = new Set((Array.isArray(order.on) ? order.on : []).map((x) => path.resolve(String(x)).toLowerCase()));
  const r = old.convertAll({ roots: roots(), files: Array.isArray(order.files) ? order.files : [], backups, log: ctx.log, research: researchInto, fill: named });
  for (const d of r.done) {
    store.know(d.dir);
    store.note(d.id, ['Converted from the older form of pipelines. Read it through once, then approve it.', ...d.notes]);
    // Its triggers follow it to the folder, and wait for the person's approval of what it became.
    try {
      const on = wasOn.has(d.from.toLowerCase());
      T().moved(d.from, d.file);
      if (T().status(d.file).known) {
        T().setActive(d.file, false);
        if (on) {
          store.resumeAfterApproval(d.id, true);
          T().logLine({ path: d.file, name: d.name, what: 'paused', text: 'Converted to the new form of pipelines. Approve it on its map and its triggers come back on.' });
        }
      }
    } catch {}
  }
  store.orderDone({ at: new Date().toISOString(), backup: r.done.length ? backups : null, done: r.done.map((d) => ({ from: d.from, dir: d.dir, notes: d.notes, research: d.research })), failed: r.failed });
  if (r.done.length || r.failed.length) ctx.log(`pipelines: converted ${r.done.length} older pipeline${r.done.length === 1 ? '' : 's'}${r.failed.length ? `; ${r.failed.length} couldn’t be converted and ${r.failed.length === 1 ? 'was' : 'were'} left where ${r.failed.length === 1 ? 'it is' : 'they are'}` : ''}`);
  changed();
  return r;
}
/** One older file the person opened or imported: converted where it is, the older file kept in the backups. */
function convertOne(file) {
  const { store } = need();
  const d = old.convertFile(file, { backups: path.join(profile(), 'backups', new Date().toISOString().slice(0, 10), 'pipelines-converted'), research: researchInto, fill: named });
  store.know(d.dir);
  store.note(d.id, ['Converted from the older form of pipelines. Read it through once, then approve it.', ...d.notes]);
  changed({ dir: d.dir });
  return rowOf(d.dir);
}

module.exports = {
  activate(ctx) {
    const store = createStore({ dir: ctx.dataDir(), log: ctx.log });
    const runner = createRunner({
      file: path.join(ctx.dataDir(), 'runs.json'),
      jobs: ctx.jobs,
      project: projectOf,
      approved: (p) => store.isApproved(p),
      figures,
      log: ctx.log,
      onChange: (run) => ctx.send('pipelines:event', { type: 'run', run }),
      onEnd(run) {
        // A run that failed starts the "When another pipeline fails" triggers, and tells the person when nobody is at Kea.
        if (run.state !== 'failed') return;
        try {
          T().pipelineFailed({ path: F.fileOf(run.dir), name: run.name, step: run.failedStep || '', error: run.error || '', trigger: run.trigger, triggered: run.trigger !== 'hand', runId: run.id, at: new Date(run.endedAt || Date.now()).toISOString() });
        } catch {}
        if (run.trigger === 'hand' || api.settings.get('pipelines.notify', true) === false) return;
        try {
          const { Notification } = require('electron');
          const w = ctx.getWindow();
          if (Notification.isSupported() && (!w || w.isDestroyed() || !w.isVisible() || !w.isFocused())) new Notification({ title: `${run.name} failed`, body: String(run.error || '').slice(0, 200) }).show();
        } catch {}
      }
    });
    S = { store, runner, ctx };
    // (A step's job reads websites as its pipeline says: the core's readers ask by the job's chat. folder.cjs `web`.)
    api.webRules.setSource((chat) => runner.webOf(ctx.jobs.get((/^job:([a-z0-9]+)$/.exec(String(chat || '')) || [])[1] || '')?.ref));

    T().setPaused(false);
    T().setRunner(triggerRunner);
    api.pipelineRemote.setPaused(false);
    ctx.onUnload(() => {
      api.webRules.setSource(null);
      T().setRunner(null);
      T().setPaused(true);
      api.pipelineRemote.setPaused(true);
      runner.close();
      S = null;
    });

    ctx.provide('pipelines.payload', (file) => payloadFor(file));
    ctx.provide('pipelines.take', (payload, dir) => takeFolder(payload, dir));
    ctx.provide('pipelines.takeOld', (flowText, dir) => takeOld(flowText, dir));
    ctx.provide('pipelines.list', () => list());

    const isStep = (chat) => /^pipeline:/.test(String(ctx.jobs.get((/^job:([a-z0-9]+)$/.exec(String(chat || '')) || [])[1] || '')?.ref || ''));
    ctx.tools.add('pipelines', pipelineTools.records({ F, list, get, resolve, save, setOn, runner: () => need().runner, engines: () => api.engines.engines(), chosen: () => api.engineChoice.chosen(), builder }), { when: (scope) => pipelineTools.when(scope) && !isStep(scope.tab) });

    const { tracker } = api.userAction;
    const wrap = (fn) => async (a) => {
      try {
        return { ok: true, value: await fn(a && typeof a === 'object' ? a : {}) };
      } catch (e) {
        return { ok: false, error: String(e?.message || e), ...(e?.notUser ? { notUser: true } : {}) };
      }
    };
    const OPS = {
      list: () => list(),
      get: (a) => get(String(a.dir || '')),
      runs: (a) => runner.list({ pipeline: String(a.pipeline || ''), limit: Number(a.limit) || 50, since: Number(a.since) || 0 }),
      // (Run, Stop and the switch are the person's own buttons; the AI's way is its tools, which check the same approval.)
      run: (a) => runner.start(String(a.dir || ''), { chat: String(a.chat || '') }),
      stop: (a) => runner.stop(String(a.run || '')),
      carryOn: (a) => runner.carryOn(String(a.run || '')),
      setOn: (a) => setOn(String(a.dir || ''), !!a.on),
      approve(a) {
        tracker.require('approve a pipeline');
        return approve(String(a.dir || ''), { on: !!a.on, run: !!a.run, chat: String(a.chat || '') });
      },
      rename: (a) => rename(String(a.dir || ''), String(a.name || '')),
      remove: (a) => remove(String(a.dir || '')),
      convert: (a) => convertOne(String(a.file || '')),
      folder: () => parentFor(''),
      builder: () => builder()
    };
    ctx.ipc.handle('pipelines:op', (_e, op, a) => (Object.hasOwn(OPS, String(op)) ? wrap(OPS[String(op)])(a) : { ok: false, error: `Pipelines has no “${op}”.` }));

    // Once Kea is up: the older pipelines are brought over, and runs that were going are followed again.
    ctx.timers.setTimeout(() => {
      try {
        bringOver();
      } catch (e) {
        ctx.log('pipelines: bringing the older pipelines over failed:', String(e?.message || e));
      }
      try {
        runner.resume();
      } catch (e) {
        ctx.log('pipelines: carrying on the runs failed:', String(e?.message || e));
      }
    }, process.env.KEA_PIPELINES_NOW ? 50 : 2500);
  },
  _test: { baseRoot, projectOf, parentFor, list, get, save, approve, setOn, bringOver, convertOne, payloadFor, takeFolder, takeOld, rename, remove, state: () => S }
};
