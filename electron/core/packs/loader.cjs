// The pack loader (docs/contracts/stage4.md, section 3). A pack is a folder packs/<id>/ with a pack.json; it is on or
// off by one switch (setting packs.<id>.on, else the manifest's defaultOn). Loading a pack runs its main entry's
// activate(ctx); everything it registers through ctx (IPC handlers, timers, tools, jobs, dated items, connectors,
// context kinds, ways to start) is remembered and taken away again when it is unloaded. Nothing here names a pack.
//
// createLoader(deps) is the loader over handed-in parts (tests: no Electron). The app's one loader is at the bottom:
// start() in main.cjs, and what core modules ask it.
'use strict';
const fs = require('fs');
const path = require('path');
const manifest = require('./manifest.cjs');

const errText = (e) => String(e?.message || e).replace(/^Error: /, '');
const onKey = (id) => `packs.${id}.on`;

/**
 * deps:
 *   dir()         the packs folder
 *   resources()   where packs' resources/ folders are as real files (the same folder, except in an installed Kea)
 *   profile()     the profile folder
 *   version()     this Kea's version
 *   settings      { get(key, fallback), set(patch), all() }
 *   ipcMain()     Electron's ipcMain (or a stand-in)
 *   tools()       the tool registry: { add(owner, records, defaults) → remove }
 *   jobs()        background jobs (core/jobs): { start, list, stop }; governor(): the governor (core/governor).
 *                 Both optional: left out, they are the app's own.
 *   getWindow()   Kea's window or null
 *   log(...parts)
 *   load(file)    require (tests)
 */
function createLoader(deps) {
  const log = (...parts) => deps.log?.('packs', ...parts);
  const coreJobs = () => (deps.jobs ? deps.jobs() : require('../jobs/index.cjs').get());
  /** Why a pack's AI job doesn't run this time ('' when it does): its engine is at a limit, by the governor. */
  function heldBack(job) {
    try {
      const g = deps.governor ? deps.governor() : require('../governor/index.cjs').get();
      if (!g) return '';
      const engine = typeof job.ai === 'string' ? job.ai : require('../engine/engineChoice.cjs').chosen().engine;
      const a = g.admit({ engine, priority: job.priority || 'low', running: 0 });
      return a.ok ? '' : a.why || 'The AI is at a limit.';
    } catch {
      return '';
    }
  }
  /** id -> { manifest, dir, error } for every folder with a pack.json, in name order. */
  let found = null;
  /** id -> what a loaded pack registered: { entry, undo: [fn], jobs, dates, connectors, contextKinds, offers, modes } */
  const live = new Map();
  const handles = new Map();
  const watchers = new Set();

  function discover(force = false) {
    if (found && !force) return found;
    found = new Map();
    const dir = deps.dir();
    let names = [];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'pack.json'))).map((e) => e.name).sort();
    } catch {}
    const good = [];
    for (const name of names) {
      try {
        const m = manifest.read(path.join(dir, name));
        const hit = manifest.clash([...good, m]);
        if (hit) throw new Error(hit.error);
        good.push(m);
        found.set(m.id, { manifest: m, dir: path.join(dir, name), error: '' });
      } catch (e) {
        log(name, 'left out:', errText(e));
        found.set(name, { manifest: null, dir: path.join(dir, name), error: errText(e) });
      }
    }
    return found;
  }

  const manifestOf = (id) => discover().get(id)?.manifest || null;
  /** Why a pack can't run in this Kea ('' when it can). */
  function why(id) {
    const f = discover().get(id);
    if (!f) return 'That pack isn’t in this copy of Kea.';
    if (!f.manifest) return f.error;
    if (!manifest.coreOk(f.manifest.needsCore, deps.version())) return `${f.manifest.name} needs Kea ${f.manifest.needsCore.replace(/^>=\s*/, '')} or newer.`;
    return '';
  }
  /** The switch: what the person chose, else the manifest's default. (A pack that can't run is off.) */
  function isOn(id) {
    const m = manifestOf(id);
    if (!m || why(id)) return false;
    const v = deps.settings.get(onKey(id), undefined);
    return typeof v === 'boolean' ? v : m.defaultOn;
  }
  const loaded = (id) => live.has(id);

  // ---------- What a pack is handed ----------
  /** The pack's handle. Made once and kept, so a pack's files can hold it from their first line. */
  function handle(id) {
    if (handles.has(id)) return handles.get(id);
    const mine = () => live.get(id) || null;
    /** Remember how to take something back; run at once when the pack isn't loaded (nothing may outlive it). */
    const track = (undo) => {
      const l = mine();
      if (l) l.undo.push(undo);
      return undo;
    };
    const ipc = () => deps.ipcMain();
    const wrapTimer = (set, clear) => (fn, ms, ...args) => {
      // (After unload nothing is started again: a job that re-arms itself stops here.)
      if (!mine()) return null;
      const t = set(fn, ms, ...args);
      track(() => clear(t));
      return t;
    };
    const lists = (key) => ({
      add(record) {
        const l = mine();
        if (!l) return () => {};
        if (!record || !record.id) throw new Error(`${id}: a ${key} record needs an id.`);
        const r = { ...record, pack: id };
        l[key].push(r);
        const undo = () => {
          const i = l[key].indexOf(r);
          if (i >= 0) l[key].splice(i, 1);
        };
        l.undo.push(undo);
        return undo;
      }
    });
    const h = {
      id,
      get manifest() {
        return manifestOf(id);
      },
      /** <profile>/packs/<id>/…, the pack's own machine data. The folder is made. */
      dataDir(...parts) {
        const dir = path.join(deps.profile(), 'packs', id);
        fs.mkdirSync(dir, { recursive: true });
        return path.join(dir, ...parts);
      },
      /** A file the pack ships in its resources/ folder, as a real file on disk. */
      resources: (...parts) => path.join(deps.resources(), id, 'resources', ...parts),
      ipc: {
        handle(channel, fn) {
          ipc().handle(channel, fn);
          track(() => ipc().removeHandler(channel));
        },
        on(channel, fn) {
          ipc().on(channel, fn);
          track(() => ipc().removeListener(channel, fn));
        },
        once: (channel, fn) => ipc().once(channel, fn),
        removeHandler: (channel) => ipc().removeHandler(channel),
        removeListener: (channel, fn) => ipc().removeListener(channel, fn)
      },
      timers: {
        setInterval: wrapTimer(setInterval, clearInterval),
        setTimeout: wrapTimer(setTimeout, clearTimeout),
        clearInterval,
        clearTimeout
      },
      onUnload: (fn) => void track(fn),
      tools: {
        /** A family of tool records (docs/contracts/stage2.md). */
        add(owner, records, defaults = {}) {
          if (!mine()) return () => {};
          return track(deps.tools().add(owner, records, { source: `pack:${id}`, ...defaults }));
        }
      },
      jobs: {
        /**
         * { id, every (ms), run, about?, ai?, priority? }: run() every so often while the pack is loaded.
         * `ai`: true (or an engine's id) for a job that uses AI. It then runs through the governor
         * (docs/contracts/stage10.md): held back while that engine is at a limit, and run at the next tick after.
         */
        add(job) {
          const l = mine();
          if (!l) return () => {};
          if (!job?.id || typeof job.run !== 'function' || !(job.every > 0)) throw new Error(`${id}: a job needs an id, "every" in milliseconds and run().`);
          const rec = { id: job.id, pack: id, every: job.every, about: job.about || '', last: null, error: '', held: '' };
          const tick = async () => {
            rec.held = job.ai ? heldBack(job) : '';
            if (rec.held) return;
            rec.last = new Date().toISOString();
            try {
              await job.run();
              rec.error = '';
            } catch (e) {
              rec.error = errText(e);
              log(id, 'job', job.id, 'failed:', rec.error);
            }
          };
          const t = setInterval(tick, job.every);
          t.unref?.();
          l.jobs.push(rec);
          const undo = () => {
            clearInterval(t);
            const i = l.jobs.indexOf(rec);
            if (i >= 0) l.jobs.splice(i, 1);
          };
          l.undo.push(undo);
          return undo;
        },
        /**
         * Start a background AI job of this pack's (core/jobs): { goal, title?, project?, size?, priority?, chat? … }
         * as job_start takes it. → the job. It is counted under "<pack>:job" unless `feature` says otherwise.
         */
        start(input = {}, more = {}) {
          if (!mine()) throw new Error(`${id} is switched off.`);
          // (`more`, from the pack's own code: ref, dir, said, more, kind, as core/jobs start takes them.)
          return coreJobs().start({ priority: 'low', ...input, pack: id, feature: input.feature || `${id}:job` }, { ...more, chat: String(input.chat || '') });
        },
        /** One of this pack's jobs as it stands (null when it isn't this pack's). */
        get(jobId) {
          const j = coreJobs()?.get(String(jobId || ''));
          return j && j.pack === id ? j : null;
        },
        /** Something for one of this pack's jobs: a change of mind, or the go-ahead after its budget (core/jobs send). */
        send(jobId, message) {
          const j = coreJobs().get(String(jobId || ''));
          return j && j.pack === id ? coreJobs().send(j.id, String(message || '')) : '';
        },
        /** fn({ type, job, text? }) for every event of this pack's jobs, while the pack is loaded. → stop. */
        on(fn) {
          const l = mine();
          if (!l) return () => {};
          // (Packs start before the core's jobs do, at Kea's start: the pack then hears its jobs once they are up.)
          let off = null;
          let stopped = false;
          const listen = () => {
            const J = coreJobs();
            if (!J) return false;
            if (!stopped) off = J.on((ev) => ev?.job?.pack === id && fn(ev));
            return true;
          };
          let wait = null;
          if (!listen()) {
            wait = setInterval(() => listen() && (clearInterval(wait), (wait = null)), 200);
            wait.unref?.();
          }
          const stop = () => {
            stopped = true;
            if (wait) clearInterval(wait);
            off?.();
          };
          l.undo.push(stop);
          return stop;
        },
        /** This pack's background AI jobs, the ended ones too. */
        list: () => coreJobs()?.list({ pack: id, all: true }) || [],
        stop: (jobId) => (coreJobs().list({ pack: id, all: true }).some((j) => j.id === jobId) ? coreJobs().stop(jobId) : '')
      },
      dates: {
        /** fn({ from, to }) → dated items (or a promise of them): contract section 6. */
        provide(fn) {
          const l = mine();
          if (!l) return () => {};
          const rec = { pack: id, fn };
          l.dates.push(rec);
          const undo = () => {
            const i = l.dates.indexOf(rec);
            if (i >= 0) l.dates.splice(i, 1);
          };
          l.undo.push(undo);
          return undo;
        }
      },
      /**
       * Offer the core something it asks for by name ("calendar.items", "busy"…): the core's own features that a
       * pack can fill in. The core asks with loader.ask(name, …) or askAll; with the pack off, no one answers.
       */
      provide(name, fn) {
        const l = mine();
        if (!l) return () => {};
        const rec = { name: String(name), fn };
        l.offers.push(rec);
        const undo = () => {
          const i = l.offers.indexOf(rec);
          if (i >= 0) l.offers.splice(i, 1);
        };
        l.undo.push(undo);
        return undo;
      },
      connectors: lists('connectors'),
      contextKinds: lists('contextKinds'),
      modes: {
        /** A way Kea starts without its window (KEA_WORKER_JOB runs "worker"). */
        add(name, run) {
          const l = mine();
          if (!l) return;
          l.modes.set(String(name), run);
          l.undo.push(() => l.modes.delete(String(name)));
        }
      },
      getWindow: () => deps.getWindow?.() || null,
      send(channel, ...args) {
        const w = deps.getWindow?.();
        if (w && !w.isDestroyed()) w.webContents.send(channel, ...args);
      },
      log: (...parts) => deps.log?.(id, ...parts),
      isOn: (other) => loaded(other),
      get loaded() {
        return loaded(id);
      }
    };
    handles.set(id, h);
    return h;
  }

  // ---------- Loading and unloading ----------
  function load(id) {
    if (live.has(id)) return true;
    const reason = why(id);
    if (reason) throw new Error(reason);
    const f = discover().get(id);
    const state = { entry: null, undo: [], jobs: [], dates: [], connectors: [], contextKinds: [], offers: [], modes: new Map() };
    live.set(id, state);
    try {
      if (f.manifest.main) {
        state.entry = (deps.load || require)(path.join(f.dir, f.manifest.main));
        state.entry?.activate?.(handle(id));
      }
    } catch (e) {
      // (A pack that fails part way is taken out whole, and the rest of Kea starts without it.)
      takeBack(id, state);
      live.delete(id);
      log(id, 'could not be loaded:', errText(e));
      throw e;
    }
    log(id, 'loaded');
    return true;
  }

  function takeBack(id, state) {
    for (const undo of state.undo.splice(0).reverse()) {
      try {
        undo();
      } catch (e) {
        log(id, 'unloading:', errText(e));
      }
    }
  }

  function unload(id) {
    const state = live.get(id);
    if (!state) return false;
    try {
      state.entry?.deactivate?.(handle(id));
    } catch (e) {
      log(id, 'deactivate failed:', errText(e));
    }
    takeBack(id, state);
    live.delete(id);
    log(id, 'unloaded');
    return true;
  }

  /** Every pack, for Settings and the window. */
  function list() {
    return [...discover().entries()].map(([id, f]) => {
      const reason = why(id);
      return {
        id,
        name: f.manifest?.name || id,
        version: f.manifest?.version || '',
        about: f.manifest?.about || '',
        on: isOn(id),
        loaded: loaded(id),
        canRun: !reason,
        why: reason,
        hasData: fs.existsSync(path.join(deps.profile(), 'packs', id)),
        jobs: (live.get(id)?.jobs || []).map((j) => ({ id: j.id, every: j.every, about: j.about, last: j.last, error: j.error, ...(j.held ? { held: j.held } : {}) })),
        manifest: f.manifest
      };
    });
  }

  function changed() {
    const l = list();
    for (const w of watchers) {
      try {
        w(l);
      } catch (e) {
        log('a listener failed:', errText(e));
      }
    }
    const w = deps.getWindow?.();
    if (w && !w.isDestroyed()) w.webContents.send('packs:changed', l);
  }

  /** Load every pack that is on. A pack that fails is left out and said in the log; the rest load. */
  function startAll() {
    for (const [id] of discover()) {
      if (!isOn(id)) continue;
      try {
        load(id);
      } catch {}
    }
    changed();
  }

  /** The switch. */
  function setOn(id, on) {
    const m = manifestOf(id);
    if (!m) throw new Error('That pack isn’t in this copy of Kea.');
    if (on) {
      const reason = why(id);
      if (reason) throw new Error(reason);
    }
    deps.settings.set({ [onKey(id)]: !!on });
    try {
      if (on) load(id);
      else unload(id);
    } finally {
      changed();
    }
    return list().find((p) => p.id === id);
  }

  /** Delete an off pack's own data: its folder in the profile and its settings. What it filed elsewhere stays. */
  function clearData(id) {
    const m = manifestOf(id);
    if (!m) throw new Error('That pack isn’t in this copy of Kea.');
    if (loaded(id) || isOn(id)) throw new Error(`Turn ${m.name} off first.`);
    fs.rmSync(path.join(deps.profile(), 'packs', id), { recursive: true, force: true });
    const gone = {};
    for (const k of Object.keys(deps.settings.all?.() || {})) if (m.settings.keys.some((p) => k.startsWith(p))) gone[k] = undefined;
    if (Object.keys(gone).length) deps.settings.set(gone);
    changed();
    return true;
  }

  const each = (key) => [...live.values()].flatMap((l) => l[key]);
  return {
    discover,
    list,
    isOn,
    loaded,
    why,
    manifestOf,
    handle,
    load,
    unload,
    startAll,
    setOn,
    clearData,
    /** Run a way to start that a loaded pack registered; false when none has it. */
    runMode(name) {
      for (const l of live.values()) {
        const run = l.modes.get(String(name));
        if (run) return run(), true;
      }
      return false;
    },
    /** { <pack id>: its manifest's workspace } for the packs that are on. */
    workspaces() {
      const out = {};
      for (const [id, f] of discover()) if (f.manifest?.workspace && isOn(id)) out[id] = f.manifest.workspace;
      return out;
    },
    /** What the first loaded pack that offers `name` answers; undefined when none does. */
    ask(name, ...args) {
      const o = each('offers').find((x) => x.name === name);
      return o ? o.fn(...args) : undefined;
    },
    /** Every loaded pack's answer to `name`. */
    askAll: (name, ...args) => each('offers').filter((x) => x.name === name).map((x) => x.fn(...args)),
    datedProviders: () => each('dates'),
    connectors: () => each('connectors'),
    contextKinds: () => each('contextKinds'),
    jobs: () => each('jobs'),
    /** Tell the listeners and the window what is loaded now. */
    announce: changed,
    onChange(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    }
  };
}

// ---------- The app's loader ----------
let started = { getWindow: () => null, log: () => {} };
/** The packs folder: beside electron/ (in the installed app too); KEA_PACKS_DIR points tests at another. */
const packsDir = () => process.env.KEA_PACKS_DIR || path.join(__dirname, '..', '..', '..', 'packs');
/** Packs' resources/ are real files: outside the app's archive in an installed Kea. */
function resourcesDir() {
  if (process.env.KEA_PACKS_DIR) return process.env.KEA_PACKS_DIR;
  try {
    const { app } = require('electron');
    if (app?.isPackaged) return path.join(process.resourcesPath, 'packs');
  } catch {}
  return packsDir();
}
const app = createLoader({
  dir: packsDir,
  resources: resourcesDir,
  profile: () => require('electron').app.getPath('userData'),
  version: () => require('electron').app.getVersion(),
  settings: {
    get: (k, d) => require('../settings.cjs').get(k, d),
    set: (patch) => require('../settings.cjs').set(patch),
    all: () => require('../settings.cjs').all()
  },
  ipcMain: () => require('electron').ipcMain,
  tools: () => require('../tools/index.cjs').registry,
  getWindow: () => started.getWindow(),
  log: (...parts) => started.log(...parts)
});

/** main.cjs, once: answer the window, then load every pack that is on. */
function start(o = {}) {
  started = { ...started, ...o };
  const { ipcMain } = require('electron');
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  handleApp(ipcMain, 'packs:op', (_e, op, args) => {
    const a = args || {};
    try {
      switch (op) {
        case 'list':
          return { ok: true, value: app.list() };
        case 'set':
          return { ok: true, value: app.setOn(String(a.id || ''), a.on === true) };
        case 'clearData':
          return { ok: true, value: app.clearData(String(a.id || '')) };
        default:
          throw new Error(`Unknown packs operation “${op}”.`);
      }
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  });
  app.startAll();
  // The switch is a setting: whoever changes it (Settings, another window), the pack follows.
  // (A pack that couldn't be loaded isn't tried again at every other setting's change: only when its switch moves.)
  const tried = new Map();
  require('../settings.cjs').onChange(() => {
    let any = false;
    for (const p of app.list()) {
      if (p.on === p.loaded || tried.get(p.id) === p.on) continue;
      tried.set(p.id, p.on);
      any = true;
      try {
        if (p.on) app.load(p.id);
        else app.unload(p.id);
      } catch {}
    }
    if (any) app.announce();
  });
}

module.exports = { ...app, start, createLoader, onKey, packsDir };
