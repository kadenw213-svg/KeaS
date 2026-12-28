// Background jobs on this PC (jobs.cjs; docs/contracts/stage10.md): the job manager joined to the engine adapter, the
// governor, the vault (which project a chat is in, the brief that holds the plan) and the window (IPC "jobs:*").
// The job tools are two registry families (tools.cjs); a chat's AI is told what its jobs did with the person's next
// message there.
'use strict';
const path = require('path');
const { createJobs, jobOfChat } = require('./jobs.cjs');
const jobTools = require('./tools.cjs');

let deps = { getWindow: () => null, log: () => {} };
let jobs = null;
let ready = [];

const adapter = () => require('../engine/adapter.cjs');

/** Which engines are installed and signed in, looked up in the background (only used when easy jobs may move). */
function refreshReady() {
  const A = adapter();
  Promise.all(A.engines().map(async (id) => ((await A.status(id).catch(() => null)) || { installed: true, loggedIn: true }).loggedIn !== false && id))
    .then((list) => (ready = list.filter(Boolean)))
    .catch(() => {});
}

function open(o) {
  const vault = o.vault || (() => require('../vault/index.cjs').get());
  jobs = createJobs({
    file: o.file,
    now: o.now,
    log: deps.log,
    adapter: o.adapter || adapter(),
    governor: o.governor,
    choice: o.choice || (() => require('../engine/engineChoice.cjs').chosen()),
    project(chat, name) {
      const v = vault();
      const p = v.vault.project(v.projectFor({}, name ? { project: name } : {}, chat));
      return { id: p.id, name: p.name, dir: p.dir };
    },
    brief(project) {
      const v = vault();
      return v.vault.brief.read(v.vault.project(project)).text;
    },
    standing(project) {
      const v = vault();
      return require('../vault/tools.cjs').standingOf(v.vault, v.vault.project(project));
    },
    bind: (jobChat, project) => void vault().op('chat:project', { chat: jobChat, project }),
    ready: () => ready,
    // (A job named for an AI that isn't the one chosen now: is that one still installed and signed in? jobs.cjs.)
    // (`status: null` leaves it out: a test on stand-in programs, which have no sign-in to read.)
    status: 'status' in o ? o.status : (id) => (o.adapter || adapter()).status?.(id),
    engineName: (id) => require('../engine/install.cjs').LABELS[id] || { api: 'your own AI', 'kea-account': 'Kea’s AI' }[id] || id,
    said: o.said || ((chat) => require('../tools/index.cjs').said(chat)),
    emit:
      o.emit ||
      ((ev) => {
        const w = deps.getWindow();
        if (w && !w.isDestroyed()) w.webContents.send('jobs:event', ev);
      }),
    connectors: o.connectors,
    askMs: o.askMs,
    graceMs: o.graceMs,
    system: o.system
  });
  return jobs;
}
const get = () => jobs;

/** The hooks: a job's questions go to its parent chat; a chat's AI hears of its jobs with the person's next message. */
function follow() {
  const tools = require('../tools/index.cjs');
  tools.setJobs({ parentOf: (chat) => jobs.parentOf(chat), saidFor: (chat) => jobs.saidFor(chat), kindOf: (chat) => jobs.kindOf(chat), titleOf: (chat) => jobs.get(jobOfChat(chat))?.title || '' });
  const T = jobTools.records(jobs, { said: (chat) => tools.said(chat) });
  tools.registry.add('jobs', T.chat, { when: jobTools.forChats });
  tools.registry.add('job-self', T.self, { when: jobTools.forJobs });
  return adapter().hook({
    before(spec) {
      const chat = String(spec.chat || '');
      if (!chat || spec.tools === 'none' || spec.tools === 'own' || /^(job|pipeline|grade):/.test(chat) || !Array.isArray(spec.content)) return;
      const told = jobs.takeNews(chat);
      if (told) return { ...spec, content: [{ type: 'text', text: told }, ...spec.content] };
    }
  });
}

function register(ipcMain, o = {}) {
  deps = { ...deps, ...o };
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  const { app } = require('electron');
  const settings = require('../settings.cjs');
  const governor = require('../governor/index.cjs');
  open({ file: path.join(app.getPath('userData'), 'core', 'jobs.json'), governor: governor.get() });
  governor.onWake(() => jobs.tick());
  follow();
  if (settings.get('governor.spill', false) === true) refreshReady();
  settings.onChange?.(() => settings.get('governor.spill', false) === true && refreshReady());

  const answer = (fn) => {
    try {
      return { ok: true, value: fn() };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  };
  // (From the window: a chat's running list, its stop button, an answer typed under a job's question. The AI's way
  // in is the tools.)
  handleApp(ipcMain, 'jobs:list', (_e, a) => answer(() => jobs.list(a && typeof a === 'object' ? { ...(typeof a.chat === 'string' ? { chat: a.chat } : {}), all: !!a.all } : {})));
  handleApp(ipcMain, 'jobs:status', (_e, id) => answer(() => jobs.status(String(id || ''))));
  handleApp(ipcMain, 'jobs:start', (_e, input, chat) => answer(() => jobs.start(input && typeof input === 'object' ? input : {}, { chat: String(chat || '') })));
  handleApp(ipcMain, 'jobs:send', (_e, id, message, a) => answer(() => jobs.send(String(id || ''), String(message || ''), { restart: !!(a && a.restart) })));
  handleApp(ipcMain, 'jobs:stop', (_e, id) => answer(() => jobs.stop(String(id || ''))));
  handleApp(ipcMain, 'jobs:answer', (_e, id, text) => answer(() => jobs.answer(String(id || ''), String(text || ''))));
  handleApp(ipcMain, 'jobs:adopt', (_e, id, chat) => answer(() => jobs.adopt(String(id || ''), String(chat || ''))));

  app.on('before-quit', () => jobs.flush());
  // Jobs a closed (or killed) Kea left running carry on, once Kea is up. Never in a hidden worker copy.
  if (!process.env.KEA_WORKER_JOB)
    setTimeout(() => {
      try {
        const n = jobs.resumeAll();
        if (n) deps.log('jobs', `carrying on ${n} background job${n === 1 ? '' : 's'} from before Kea closed`);
      } catch (e) {
        deps.log('jobs', 'carrying on the background jobs failed:', String(e?.message || e));
      }
    }, 3000).unref?.();
}

module.exports = { register, open, get, follow };
