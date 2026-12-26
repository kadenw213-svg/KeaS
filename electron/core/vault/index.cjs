// The vault on this PC (docs/contracts/stage6.md): where its root is, the window's one channel ('vault:op'), the
// events the window draws from ('vault:event'), the tools family, and folding the older notes in after Kea starts.
// The vault itself is vault.cjs, attached.cjs, filing.cjs and fold.cjs, which know nothing of Electron: open(o) here
// puts them together over a root and a profile folder, and the tests use it the same way.
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./layout.cjs');
const { createVault } = require('./vault.cjs');
const { createAttached } = require('./attached.cjs');
const { createFiling } = require('./filing.cjs');
const { createFold } = require('./fold.cjs');
const { createLines } = require('./lines.cjs');
const vaultTools = require('./tools.cjs');

/** This PC's own small record (a JSON file in the profile): read once, written when a value changes. */
function stateFile(file) {
  let data = null;
  const load = () => (data ||= L.readJson(file, null) || {});
  return {
    get: (k) => load()[k],
    set(k, v) {
      const d = load();
      if (v === undefined ? !(k in d) : d[k] === v) return;
      if (v === undefined) delete d[k];
      else d[k] = v;
      L.writeJson(file, d);
    }
  };
}

/**
 * The vault's parts over a root and a profile.
 *   o.root      where workspaces are
 *   o.profile   the profile folder (this PC's records; older single-file cards)
 *   o.active    () => the picked workspace's name ('' none)
 *   o.fetch     for attached pages
 *   o.emit      (event) => void: { type: 'changed', project, what, id? } | { type: 'filed', chat, filing }
 *   o.now, o.log
 */
function open(o) {
  const dir = path.join(o.profile, 'core', 'vault');
  const state = stateFile(path.join(dir, 'state.json'));
  const emit = (ev) => {
    try {
      o.emit?.(ev);
    } catch {}
  };
  const onChange = (c) => emit({ type: 'changed', ...c });
  const vault = createVault({ root: o.root, now: o.now, onChange });
  const attached = createAttached({ vault, state, fetch: o.fetch, now: o.now, onChange });
  const filing = createFiling({ vault, file: path.join(dir, 'filing.json'), now: o.now, onChange, onFiled: (f) => emit({ type: 'filed', chat: f.chat || '', filing: f }) });
  const fold = createFold({ vault, profile: o.profile, state, log: o.log });
  const lines = createLines({ vault, now: o.now });

  // ----- Which project a chat is in -----
  const chats = () => state.get('chats') || {};
  function setChat(chat, project) {
    const id = String(chat || '');
    if (!id) return false;
    const next = { ...chats() };
    delete next[id];
    next[id] = vault.project(project).id;
    // (The newest 500: a chat not seen for that long is asked about again.)
    const keys = Object.keys(next);
    for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete next[k];
    state.set('chats', next);
    return true;
  }
  /** The project a call is for: the one named, else the scope's project folder, else the chat's, else the picked workspace, else Home. */
  function projectFor(scope = {}, input = {}, chat = '') {
    if (typeof input.project === 'string' && input.project.trim()) return input.project.trim();
    if (scope.project) return String(scope.project);
    const c = chats()[String(chat || scope.chat || scope.tab || '')];
    if (c !== undefined) {
      try {
        return vault.project(c).id;
      } catch {}
    }
    try {
      return vault.project(o.active?.() || '').id;
    } catch {
      return '';
    }
  }
  const api = { vault, attached, filing, fold, lines, projectFor, ...(o.readListed ? { readListed: o.readListed } : {}) };
  const tools = vaultTools.records(api);
  const foldedOnce = new Set();

  /** One operation for the window (docs/contracts/stage6.md, section 3). */
  async function op(name, a = {}) {
    // (From the window, '' is Home; only a project left out means the chat's.)
    const pid = () => (typeof a.project === 'string' ? a.project : projectFor({}, {}, a.chat));
    const P = () => {
      const p = vault.project(pid());
      // (A project outside the root, first used: its older notes are folded in then, and retired.)
      if (path.isAbsolute(p.id) && !foldedOnce.has(p.id)) {
        foldedOnce.add(p.id);
        try {
          fold.run({ dirs: [p.dir] });
          // (Nothing reads the older files any more: a copy goes to the profile's backups and they leave the folder.)
          fold.retire(p.id, o.now ? { now: o.now } : {});
        } catch {}
      }
      return p;
    };
    // (A tool that works in a folder names the folder: its notes are the notes of the project that folder is in.)
    const at = () => (typeof a.dir === 'string' && a.dir ? vault.project(lines.at(a.dir).id || '') : P());
    switch (name) {
      case 'projects':
        return vault.projects().map((p) => ({ ...p, notes: vault.notes.list(p).length, attached: attached.list(p).length }));
      case 'context': {
        const p = P();
        await attached.refresh(p).catch(() => {});
        const notes = vault.notes.list(p);
        return { project: p, brief: vault.brief.read(p), attached: attached.list(p), notes: notes.filter((n) => n.kind === 'note' || n.kind === 'file'), noteCount: notes.length, sites: [...vault.memory.list('site', p), ...vault.memory.list('app', p)], capture: !fold.captureOff(p) };
      }
      case 'prompt':
        return { text: vaultTools.promptText(api, P()) };
      case 'brief:read':
        return vault.brief.read(P());
      case 'brief:write':
        return vault.brief.write(P(), a.text);
      case 'notes:list':
        return vault.notes.list(P(), { kind: a.kind });
      case 'notes:read':
        return vault.notes.read(P(), a.note);
      case 'notes:write':
        return vault.notes.write(P(), { note: a.note || undefined, title: a.title, body: a.body, sources: a.sources, kind: a.kind, by: a.by || 'you', stale: a.stale, about: a.about });
      case 'notes:append':
        return vault.notes.append(P(), { note: a.note, text: a.text, source: a.source, by: a.by });
      case 'notes:rename':
        return vault.notes.rename(P(), a.note, a.title);
      case 'notes:remove':
        return vault.notes.remove(P(), a.note);
      case 'search': {
        const p = P();
        return vault.search(p, String(a.query || ''), { whole: a.whole === true, limit: Number(a.limit) || 8, extra: (x) => attached.docs(x) });
      }
      case 'attach':
        return attached.attach(P(), a);
      case 'detach':
        return attached.detach(P(), String(a.id || ''));
      case 'attached':
        return attached.list(P());
      case 'attached:read':
        return attached.read(P(), String(a.id || ''));
      case 'refresh':
        return attached.refresh(P(), { id: a.id ? String(a.id) : undefined, force: a.force === true });
      case 'file':
        return filing.file({ project: pid(), chat: a.chat, text: a.text, note: a.note, title: a.title, source: a.source });
      case 'filings':
        return filing.list(a.chat ? String(a.chat) : '');
      case 'undo':
        return filing.undo(String(a.id || ''));
      case 'me:read':
        return vault.me.read();
      case 'me:write':
        return vault.me.write(a.text);
      case 'me:set':
        return vault.me.set({ id: a.id, subject: a.subject, text: a.text, by: 'you' });
      case 'memory:list':
        return vault.memory.list(a.kind === 'app' ? 'app' : 'site', a.project === undefined ? undefined : a.project);
      case 'memory:read':
        return vault.memory.read(a.kind === 'app' ? 'app' : 'site', a.key);
      case 'memory:write':
        return vault.memory.write(a.kind === 'app' ? 'app' : 'site', a.key, { body: a.body, urls: a.urls, connect: a.connect, path: a.path, title: a.title, ...(a.project !== undefined ? { project: a.project } : {}) });
      case 'memory:remove':
        return vault.memory.remove(a.kind === 'app' ? 'app' : 'site', a.key);
      case 'chat:project':
        return setChat(a.chat, a.project);
      case 'lines:add':
        return lines.add(at(), a.notes, String(a.src || ''));
      case 'lines:read':
        return lines.read(at(), { query: String(a.query || ''), cap: Number(a.cap) || 600 });
      case 'lines:forget':
        return lines.forget(at(), String(a.id || ''));
      case 'fold':
        return fold.run({ dirs: a.dirs, local: a.local, force: a.force === true });
      default:
        throw new Error(`Unknown vault operation “${name}”.`);
    }
  }

  return { ...api, state, tools, op, setChat };
}

// ---------- Electron side ----------
let here = null;
let deps = { getWindow: () => null, log: () => {} };

/** A page for an attached link: only a named https site out on the internet, without the person's cookies. */
async function pageFetch(url, init = {}) {
  const { publicHttps } = require('../logins/hopFetch.cjs');
  if (!publicHttps(url)) throw new Error('Not a public page.');
  const res = await require('electron').net.fetch(url, { ...init, credentials: 'omit' });
  if (!publicHttps(res.url || url)) throw new Error('Not a public page.');
  return res;
}

/** The vault for where workspaces are now (it moves when Kea cloud is switched on or off). */
function get() {
  const spaces = require('./spaces.cjs');
  const root = spaces.homeHere();
  if (here && here.vault.root === path.resolve(root)) return here;
  here = open({
    root,
    profile: require('electron').app.getPath('userData'),
    active: () => spaces.activeHere()?.name || '',
    fetch: pageFetch,
    readListed: (item, chat) => require('./linkCards.cjs').readListed(item, chat),
    log: deps.log,
    emit(ev) {
      const w = deps.getWindow();
      if (w && !w.isDestroyed()) w.webContents.send('vault:event', ev);
    }
  });
  return here;
}

function register(ipcMain, o = {}) {
  deps = { ...deps, ...o };
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  handleApp(ipcMain, 'vault:op', async (_e, name, args) => {
    try {
      return { ok: true, value: await get().op(String(name || ''), args && typeof args === 'object' ? args : {}) };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  });
  // The tools: one family, listed from whichever vault is current.
  require('../tools/index.cjs').registry.add('vault', () => get().tools, vaultTools.defaults);
  // The older notes stores, folded in once Kea is up (never in a hidden worker copy, which is someone else's job).
  if (!process.env.KEA_WORKER_JOB)
    setTimeout(() => {
      try {
        const v = get();
        const r = v.fold.run();
        if (r.notes || r.lines) deps.log('vault', `folded in ${r.lines} line${r.lines === 1 ? '' : 's'} and ${r.notes} note${r.notes === 1 ? '' : 's'} from ${r.projects} folder${r.projects === 1 ? '' : 's'}`);
        // Nothing reads the older notes files any more (Stage 5): once folded in, each is copied into the profile's
        // backups and removed from its folder.
        for (const p of v.vault.projects()) {
          if (!p.id) continue;
          try {
            const gone = v.fold.retire(p.id);
            if (gone.removed.length) deps.log('vault', `${p.name}: the older notes files (${gone.removed.join(', ')}) are in the vault now; a copy is in ${gone.backup}`);
          } catch (e) {
            deps.log('vault', `retiring ${p.name}’s older notes failed:`, String(e?.message || e));
          }
        }
      } catch (e) {
        deps.log('vault', 'folding the older notes failed:', String(e?.message || e));
      }
    }, 4000).unref?.();
}

/** Whether a workspace's vault holds nothing the person would miss (spaces.cjs: an empty workspace can be deleted). */
function emptyIn(dir) {
  try {
    const v = L.of(dir);
    if (!fs.existsSync(v.dir)) return true;
    const vault = createVault({ root: path.dirname(dir) });
    return vault.isEmpty(vault.project({ id: path.basename(dir), name: path.basename(dir), dir }));
  } catch {
    return false;
  }
}

module.exports = { register, open, get, emptyIn };
