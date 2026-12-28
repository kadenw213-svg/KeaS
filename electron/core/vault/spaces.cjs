// Spaces (Kea 0.184): the person's areas, such as "Media" or "Club". Each space is one real folder that holds
// everything about that area: its documents, its pipelines (in its Pipelines folder), their research and memory, and
// what the AI remembers about the folder (.kea-memory.md).
// - Where: Kea cloud › Spaces when Kea cloud is on (so every PC the person signs in on has them), else
//   Documents\Kea spaces. A space is a folder there with a `.kea-space.json` in it.
// - A space is also an AI folder (`.kea-project.json`, src/lib/projects.ts): a file opened from it is in the space,
//   and the AI gets the space's files and memory, never another space's.
// - Which space is picked is this PC's setting `spaces.active` (its name; '' is Everything). Files, Pipelines and
//   Sessions show only the picked space; new files are saved into it.
// - Nothing moves by itself: the person moves a file, folder or pipeline in with "Move to space".
// - Workspaces (Kea 0.192): the rail lists every space as a workspace; Everything ('') shows only what is in no space.
//   A pack can have a premade workspace (its manifest's `workspace`): a space whose `.kea-space.json` says
//   `builtin: '<pack id>'`, made the first time it is opened (`ensureBuiltin`). It can be renamed like any other (the
//   mark stays with the folder) and can't be deleted: the pack is turned off instead.
// The window asks over 'spaces:op'. The core is pure over `home` and tested in test/spaces/spaces.test.mjs.
'use strict';
const fs = require('fs');
const path = require('path');

const SPACE_FILE = '.kea-space.json';
const PROJECT_FILE = '.kea-project.json';
const PIPES = 'Pipelines';
/** Kea's own files in a space: a space with nothing else in it can be deleted. */
const OWN = new Set([SPACE_FILE, PROJECT_FILE, '.kea-memory.md', '.kea', 'desktop.ini']);

const lib = () => require('./pipelineFolders.cjs');
const cleanName = (name) => lib().cleanName(name, 'space');
const inside = (root, p) => {
  const r = path.resolve(root).toLowerCase();
  const x = path.resolve(p).toLowerCase();
  return x === r || x.startsWith(`${r}${path.sep}`);
};
const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

/** Every space in `home`: [{ name, dir, pipelines }], by name. */
function list(home) {
  let entries = [];
  try {
    entries = fs.readdirSync(home, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(home, e.name, SPACE_FILE)))
    .map((e) => {
      const j = readJson(path.join(home, e.name, SPACE_FILE));
      const builtin = j && typeof j.builtin === 'string' && /^[a-z][a-z0-9-]*$/.test(j.builtin) ? j.builtin : '';
      return { name: e.name, dir: path.join(home, e.name), pipelines: path.join(home, e.name, PIPES), ...(builtin ? { builtin } : {}) };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

/** The premade workspaces' first names: each loaded pack's own (core/packs/loader.cjs). */
const premade = () => {
  const out = {};
  try {
    for (const [id, w] of Object.entries(require('../packs/loader.cjs').workspaces())) out[id] = w.name;
  } catch {}
  return out;
};
/**
 * A premade workspace's space, made (or an existing space of that name adopted) the first time.
 * `names`: { <pack id>: the name it starts with }.
 */
function ensureBuiltin(home, kind, names = premade()) {
  const name = names[kind];
  if (!name) throw new Error('Unknown workspace.');
  const have = list(home).find((s) => s.builtin === kind);
  if (have) return have;
  const f = path.join(home, name, SPACE_FILE);
  if (!fs.existsSync(f)) {
    if (fs.existsSync(path.join(home, name))) {
      // (A plain folder of that name where spaces are kept: it becomes the workspace, nothing in it moves.)
      try {
        fs.writeFileSync(path.join(home, name, PROJECT_FILE), JSON.stringify({ name, kind: 'personal', exclude: [] }, null, 2), { flag: 'wx' });
      } catch {}
    } else create(home, name);
  }
  const j = readJson(f) || { name, made: new Date().toISOString() };
  fs.writeFileSync(f, JSON.stringify({ ...j, builtin: kind }, null, 2));
  return list(home).find((s) => s.builtin === kind);
}

/** A space by name (any case), or null. */
function find(home, name) {
  const want = String(name || '').trim().toLowerCase();
  if (!want) return null;
  return list(home).find((s) => s.name.toLowerCase() === want) || null;
}

/** Make a space: its folder, its Pipelines folder, and the files that make it a space and an AI folder. */
function create(home, name) {
  const n = cleanName(name);
  const dir = path.join(home, n);
  if (fs.existsSync(dir)) {
    if (fs.existsSync(path.join(dir, SPACE_FILE))) throw new Error(`There’s already a space named “${n}”.`);
    throw new Error(`There’s already a folder named “${n}” where spaces are kept. Pick another name.`);
  }
  fs.mkdirSync(path.join(dir, PIPES), { recursive: true });
  fs.writeFileSync(path.join(dir, SPACE_FILE), JSON.stringify({ name: n, made: new Date().toISOString() }, null, 2));
  fs.writeFileSync(path.join(dir, PROJECT_FILE), JSON.stringify({ name: n, kind: 'personal', exclude: [] }, null, 2));
  return { name: n, dir, pipelines: path.join(dir, PIPES) };
}

/** Rename a space; its pipelines' triggers follow. Returns the space. */
function rename(home, name, to) {
  const s = find(home, name);
  if (!s) throw new Error('That space isn’t there any more.');
  const n = cleanName(to);
  const dir = path.join(home, n);
  if (dir.toLowerCase() !== s.dir.toLowerCase() && fs.existsSync(dir)) throw new Error(`There’s already a space or folder named “${n}”.`);
  const pipes = lib().listPipelines(s.dir);
  fs.renameSync(s.dir, dir);
  for (const p of pipes) lib().notifyMoved(p, path.join(dir, path.relative(s.dir, p)));
  for (const f of [SPACE_FILE, PROJECT_FILE]) {
    const j = readJson(path.join(dir, f));
    if (j) fs.writeFileSync(path.join(dir, f), JSON.stringify({ ...j, name: n }, null, 2));
  }
  return { name: n, dir, pipelines: path.join(dir, PIPES) };
}

/** What a space holds besides Kea's own files (an empty Pipelines folder doesn't count). */
function contents(dir) {
  const out = [];
  const walk = (d, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (depth === 0 && OWN.has(e.name)) continue;
      // (Kea's notes for the workspace: they count once there is something in them.)
      if (depth === 0 && e.name === '.kea-vault' && require('./index.cjs').emptyIn(d)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (depth === 0 && e.name === PIPES) walk(p, 1);
        else out.push(p);
      } else out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

/** Delete a space: only an empty one, so nothing of the person's is ever deleted with it. */
function remove(home, name) {
  const s = find(home, name);
  if (!s) return false;
  if (s.builtin) throw new Error(`${s.name} is part of Kea and can’t be deleted. To hide it, turn it off in Settings.`);
  const left = contents(s.dir);
  if (left.length) throw new Error(`“${s.name}” still has ${left.length} thing${left.length === 1 ? '' : 's'} in it. Move ${left.length === 1 ? 'it' : 'them'} out first (Move to space › Not in a space), then delete the space.`);
  fs.rmSync(s.dir, { recursive: true, force: true });
  return true;
}

/** A name not taken in `dir`: "Report.docx", else "Report (2).docx"… */
function freeName(dir, file) {
  const ext = path.extname(file);
  const base = file.slice(0, file.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const n = i === 1 ? file : `${base} (${i})${ext}`;
    if (!fs.existsSync(path.join(dir, n))) return n;
  }
  throw new Error('Too many files with that name.');
}
function renameOrCopy(a, b) {
  try {
    fs.renameSync(a, b);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.cpSync(a, b, { recursive: true });
    fs.rmSync(a, { recursive: true, force: true });
  }
}

/**
 * Move a file, folder or pipeline into a space (`name`), or out of every space (`name` '', into `outside`, with a
 * pipeline going to `outsidePipes`). A pipeline goes to the space's Pipelines folder with the files kept beside it.
 * `hooks.moved(from, to)` is told about every file that moved (open tabs, Recent, sidebar chats follow).
 * Returns the new path.
 */
function moveInto(home, file, name, { outside, outsidePipes, hooks = {} } = {}) {
  const from = path.resolve(String(file || ''));
  if (!fs.existsSync(from)) throw new Error('Kea can’t find that any more.');
  const s = name ? find(home, name) : null;
  if (name && !s) throw new Error('That space isn’t there any more.');
  for (const sp of list(home)) if (path.resolve(sp.dir).toLowerCase() === from.toLowerCase()) throw new Error('A space can’t be moved into another space.');
  // (A pipeline, its folder, goes into the workspace's Pipelines folder; everything else beside its files.)
  const pipe = lib().isPipeline(from);
  const dest = pipe ? (s ? s.pipelines : outsidePipes) : s ? s.dir : outside;
  if (!dest) throw new Error('Kea doesn’t know where to put it.');
  if (inside(from, dest)) throw new Error('A folder can’t be moved into itself.');
  if (path.dirname(from).toLowerCase() === path.resolve(dest).toLowerCase()) return from;
  fs.mkdirSync(dest, { recursive: true });
  const to = path.join(dest, freeName(dest, path.basename(from)));
  // (Pipelines inside a moved folder keep their triggers.)
  const pipes = fs.statSync(from).isDirectory() ? lib().listPipelines(from) : [];
  renameOrCopy(from, to);
  for (const p of pipes) lib().notifyMoved(p, path.join(to, path.relative(from, p)));
  hooks.moved?.(from, to);
  return to;
}

/** The space a path is in (its name), or ''. */
function spaceOf(home, p) {
  if (!p) return '';
  for (const s of list(home)) if (inside(s.dir, p)) return s.name;
  return '';
}

// ---------- Electron side ----------
/** Where spaces are kept on this PC (made when missing). */
function homeHere() {
  // (Screenshot runs and tests keep their spaces in a scratch folder: never the person's Documents.)
  let dir = process.env.KEA_SPACES_HOME || '';
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  try {
    const kc = require('../account/keaCloud.cjs');
    if (kc.enabled()) dir = path.join(kc.root(), 'Spaces');
  } catch {}
  if (!dir) dir = path.join(require('electron').app.getPath('documents'), 'Kea spaces');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
/** The picked space on this PC, or null (Everything). */
function activeHere() {
  try {
    const name = String(require('../settings.cjs').get('spaces.active', '') || '');
    return name ? find(homeHere(), name) : null;
  } catch {
    return null;
  }
}
/** Where things go when they leave a space: Kea cloud's own folder, or Documents. */
function outsideHere() {
  try {
    const kc = require('../account/keaCloud.cjs');
    if (kc.enabled()) return kc.root();
  } catch {}
  return require('electron').app.getPath('documents');
}

function register(ipcMain, { onMoved } = {}) {
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  const settings = require('../settings.cjs');
  handleApp(ipcMain, 'spaces:op', (_e, op, a = {}) => {
    try {
      return { ok: true, value: run(String(op || ''), a || {}) };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  });
  function run(op, a) {
    const home = homeHere();
    switch (op) {
      case 'list':
        return { home, spaces: list(home), active: activeHere()?.name || '' };
      case 'create':
        return create(home, a.name);
      case 'rename': {
        const s = rename(home, a.name, a.to);
        if (String(settings.get('spaces.active', '')).toLowerCase() === String(a.name).toLowerCase()) settings.set({ 'spaces.active': s.name });
        return s;
      }
      case 'remove': {
        const ok = remove(home, a.name);
        if (String(settings.get('spaces.active', '')).toLowerCase() === String(a.name).toLowerCase()) settings.set({ 'spaces.active': '' });
        return ok;
      }
      case 'pick': {
        const s = a.name ? find(home, a.name) : null;
        if (a.name && !s) throw new Error('That space isn’t there any more.');
        settings.set({ 'spaces.active': s ? s.name : '' });
        return s;
      }
      case 'move':
        return moveInto(home, a.path, a.name || '', { outside: outsideHere(), outsidePipes: lib().baseRoot(), hooks: { moved: onMoved } });
      case 'builtin':
        return ensureBuiltin(home, String(a.kind || ''));
      case 'of':
        return spaceOf(home, a.path);
      default:
        throw new Error(`Unknown spaces operation “${op}”.`);
    }
  }
}

module.exports = { register, list, find, ensureBuiltin, create, rename, remove, moveInto, spaceOf, contents, homeHere, activeHere, SPACE_FILE, PIPES };
