// The vault: one memory for everything Kea does, as plain markdown (docs/contracts/stage6.md).
//
// - A project is a workspace's folder (or any folder with a .kea-project.json). Its vault holds a short brief that is
//   always loaded, notes linked to each other and back to their sources, and a generated index.
// - Above the projects: what Kea knows about the person (_me/about-me.md), and what it learned about each site and
//   app it works in (_sites, _apps): their pages, where things are, what worked, how it connected.
// - Search covers the project by default, and the whole vault when asked.
// Everything is written only when it changed (layout.write), so sync moves only what changed.
// No Electron in here: createVault is handed the root, so the tests use it as it is.
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./layout.cjs');
const F = require('./facts.cjs');

const NOTE_ID = /^[a-z0-9][a-z0-9-]{0,79}(\/[a-z0-9][a-z0-9-]{0,79})?$/;
const KINDS = ['note', 'session', 'pipeline', 'card', 'file', 'playbook'];
const BODY_MAX = 400_000;
const BRIEF_MAX = 6000;
const PROGRESS_MAX = 2000;
const LIST_KEYS = new Set(['sources', 'urls', 'projects']);
const ME_HEAD = '# What Kea knows about you\n\nOne page, in plain words. Edit or delete any line and Kea forgets it.';

// ---------- Front matter ----------
/** A note file's text as { meta, body }. meta values are strings; sources, urls and projects are lists. */
function parseNote(text) {
  const t = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const meta = {};
  if (!t.startsWith('---\n')) return { meta, body: t };
  const end = t.indexOf('\n---', 3);
  if (end < 0) return { meta, body: t };
  let key = '';
  for (const line of t.slice(4, end).split('\n')) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && key && Array.isArray(meta[key])) {
      const v = item[1].trim();
      let parsed = v;
      if (v.startsWith('{') || v.startsWith('"')) {
        try {
          parsed = JSON.parse(v);
        } catch {}
      }
      meta[key].push(parsed);
      continue;
    }
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1];
    const v = kv[2].trim();
    if (LIST_KEYS.has(key)) {
      meta[key] = [];
      if (v.startsWith('[')) {
        try {
          meta[key] = JSON.parse(v);
        } catch {}
      }
    } else {
      let s = v;
      if (/^".*"$/.test(v)) {
        try {
          s = JSON.parse(v);
        } catch {}
      }
      meta[key] = s;
    }
  }
  const rest = t.slice(end + 4);
  return { meta, body: rest.replace(/^[^\n]*\n?/, '').replace(/^\n+/, '') };
}
/** A plain value on one line (quoted when it could be read as something else). */
const scalar = (v) => {
  const s = String(v).replace(/\s+/g, ' ').trim();
  return /^[\[{"'#&*!|>%@`-]|: |^$/.test(s) ? JSON.stringify(s) : s;
};
function writeNote(meta, body) {
  const out = ['---'];
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (Array.isArray(v)) out.push(`${k}:`, ...v.map((x) => `  - ${typeof x === 'string' ? scalar(x) : JSON.stringify(x)}`));
    else out.push(`${k}: ${scalar(v)}`);
  }
  out.push('---', '');
  return `${out.join('\n')}\n${String(body || '').replace(/\r\n/g, '\n').replace(/\s+$/, '')}\n`;
}

const cleanSource = (s) => {
  if (typeof s === 'string') s = { title: s };
  if (!s || typeof s !== 'object') return null;
  const o = {};
  for (const k of ['title', 'url', 'path', 'date', 'note']) if (typeof s[k] === 'string' && s[k].trim()) o[k] = s[k].replace(/\s+/g, ' ').trim().slice(0, k === 'url' || k === 'path' ? 2000 : 300);
  if (!o.title) o.title = o.url || o.path || '';
  return o.title ? o : null;
};
const sourceKey = (s) => `${s.url || s.path || ''}|${s.url || s.path ? '' : s.title}`.toLowerCase();
const mergeSources = (a, b) => {
  const seen = new Set();
  return [...(a || []), ...(b || [])].map(cleanSource).filter((s) => s && !seen.has(sourceKey(s)) && seen.add(sourceKey(s)));
};

// ---------- Words (search, and finding the note a text belongs in) ----------
const STOP = new Set(
  'a an the and or but of to in on at for from by with about as is are was were be been being it its this that these those he she they them his her their our we you your i me my mine us will would can could should may might must do does did has have had not no yes so if then than too very just also only now still there here who whom which what when where why how all any some each every per via into onto out up down over under again'.split(' ')
);
function words(s) {
  return F.normText(s)
    .split(' ')
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 5 && w.endsWith('ing') ? w.slice(0, -3) : w.length > 4 && w.endsWith('ed') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** The few lines of a text that say most about the query. */
function snippet(body, q, max = 320) {
  const lines = String(body || '').split('\n').map((l) => l.replace(/<!--.*?-->/g, '').trim()).filter((l) => l && !/^#{1,6}\s*$/.test(l));
  const scored = lines.map((l, i) => ({ l, i, n: new Set(words(l).filter((w) => q.has(w))).size }));
  const best = scored.filter((x) => x.n).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, 3).sort((a, b) => a.i - b.i);
  const pick = best.length ? best : scored.slice(0, 2);
  return clip(pick.map((x) => clip(x.l, 200)).join(' … '), max);
}
/** Score documents ({ title, body, …}) against a query: every hit carries its score and snippet, best first. */
function rank(docs, query, limit = 8) {
  const q = [...new Set(words(query))];
  if (!q.length) return [];
  const qs = new Set(q);
  const bags = docs.map((d) => {
    const tf = new Map();
    for (const w of words(d.body || '')) tf.set(w, (tf.get(w) || 0) + 1);
    return { d, tf, title: new Set(words(d.title || '')), len: Math.max(1, [...tf.values()].reduce((a, b) => a + b, 0)) };
  });
  const avg = bags.reduce((a, b) => a + b.len, 0) / Math.max(1, bags.length);
  const out = [];
  for (const b of bags) {
    let score = 0;
    let hit = 0;
    for (const w of q) {
      const n = bags.filter((x) => x.tf.has(w) || x.title.has(w)).length;
      if (!n) continue;
      const idf = Math.log(1 + (bags.length - n + 0.5) / (n + 0.5));
      const tf = b.tf.get(w) || 0;
      const part = idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (b.len / avg))) + (b.title.has(w) ? 2 : 0));
      if (part > 0) hit++;
      score += part;
    }
    // (Most of the query has to be there: one common word shared with a long note is no match.)
    if (hit && hit >= Math.ceil(q.length / 2)) out.push({ ...b.d, score: Math.round(score * (hit / q.length) * 100) / 100, snippet: snippet(b.d.body, qs) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit).map(({ body, ...r }) => r);
}

/**
 * o.root        the vault root (where workspaces are)
 * o.now         () => Date
 * o.onChange    ({ project, what, id? }) => void, after anything was written
 */
function createVault(o) {
  const root = path.resolve(o.root);
  const now = o.now || (() => new Date());
  const today = () => L.day(now());
  const changed = (project, what, id) => {
    try {
      o.onChange?.({ project, what, ...(id ? { id } : {}) });
    } catch {}
  };

  // ---------- Projects ----------
  const under = (dir) => {
    const rel = path.relative(root, path.resolve(dir));
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep) ? rel : '';
  };
  const builtinOf = (dir) => {
    const j = L.readJson(path.join(dir, L.SPACE_FILE), null);
    return j && typeof j.builtin === 'string' ? j.builtin : '';
  };
  const made = (id, name, dir) => {
    const b = id ? builtinOf(dir) : '';
    return { id, name, dir, ...(b ? { builtin: b } : {}) };
  };
  /** A project by its id: '' Home, a workspace's name, or the full path of a folder with a .kea-project.json. */
  function project(id) {
    if (id && typeof id === 'object' && id.dir) return id;
    const s = String(id ?? '').trim();
    if (!s || s === L.HOME || s.toLowerCase() === 'home') return made('', 'Home', path.join(root, L.HOME));
    if (path.isAbsolute(s)) {
      const dir = path.resolve(s);
      const name = under(dir);
      if (name) return project(name);
      if (!fs.existsSync(path.join(dir, L.PROJECT_FILE))) throw new Error('That folder isn’t a project (it has no .kea-project.json).');
      return made(dir, path.basename(dir), dir);
    }
    if (/[\\/]/.test(s) || s.startsWith('_') || s.startsWith('.')) throw new Error(`“${s}” isn’t a project.`);
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {}
    const name = names.find((n) => n.toLowerCase() === s.toLowerCase());
    const dir = name ? path.join(root, name) : '';
    if (!dir || !L.stat(dir)?.isDirectory() || !(fs.existsSync(path.join(dir, L.SPACE_FILE)) || fs.existsSync(path.join(dir, L.PROJECT_FILE)) || fs.existsSync(L.of(dir).dir))) throw new Error(`There’s no project named “${s}”.`);
    return made(name, name, dir);
  }
  /** Home, then every workspace. */
  function projects() {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {}
    const list = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.') && (fs.existsSync(path.join(root, e.name, L.SPACE_FILE)) || fs.existsSync(L.of(path.join(root, e.name)).dir)))
      .map((e) => made(e.name, e.name, path.join(root, e.name)))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    return [project(''), ...list];
  }

  // ---------- Notes ----------
  const cache = new Map(); // file -> { stamp, note }
  function load(file, id) {
    const stamp = L.stamp(file);
    if (!stamp) return null;
    const c = cache.get(file);
    if (c && c.stamp === stamp) return c.note;
    const { meta, body } = parseNote(L.read(file) || '');
    const heading = /^#\s+(.+?)\s*$/m.exec(body);
    const s = L.stat(file);
    const note = {
      id,
      file,
      title: String(meta.title || (heading && heading[1]) || path.basename(file, '.md')).slice(0, 200),
      kind: KINDS.includes(meta.kind) ? meta.kind : 'note',
      by: meta.by === 'you' ? 'you' : 'kea',
      created: /^\d{4}-\d{2}-\d{2}/.test(meta.created || '') ? meta.created.slice(0, 10) : '',
      updated: /^\d{4}-\d{2}-\d{2}/.test(meta.updated || '') ? meta.updated.slice(0, 10) : L.day(s.mtime),
      stale: meta.stale || '',
      about: meta.about || '',
      sourceList: (meta.sources || []).map(cleanSource).filter(Boolean),
      meta,
      body
    };
    cache.set(file, { stamp, note });
    return note;
  }
  /** Every note file of a project: [{ id, file }]. A file's id is its path under notes\ without .md, as a slug. */
  function files(p) {
    const base = L.of(p.dir).notes;
    const out = [];
    const walk = (dir, prefix, depth) => {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        if (e.isDirectory()) {
          if (depth === 0 && L.slug(e.name)) walk(path.join(dir, e.name), `${L.slug(e.name)}/`, 1);
        } else if (/\.md$/i.test(e.name) && L.slug(e.name.slice(0, -3))) out.push({ id: `${prefix}${L.slug(e.name.slice(0, -3), 80)}`, file: path.join(dir, e.name) });
      }
    };
    walk(base, '', 0);
    return out;
  }
  const meta = (p, n) => ({ id: n.id, title: n.title, kind: n.kind, by: n.by, updated: n.updated, sources: n.sourceList.length, ...(n.stale ? { stale: n.stale } : {}), ...(n.about ? { about: n.about } : {}), path: L.shown(p.dir, n.file) });
  const all = (p) => files(p).map((f) => load(f.file, f.id)).filter(Boolean);
  const byNewest = (a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.title.localeCompare(b.title));
  function list(pid, { kind } = {}) {
    const p = project(pid);
    return all(p).filter((n) => !kind || n.kind === kind).sort(byNewest).map((n) => meta(p, n));
  }
  const checkId = (id) => {
    const s = String(id || '').trim().replace(/\.md$/i, '').replace(/^notes\//, '');
    if (!NOTE_ID.test(s)) throw new Error(`“${clip(String(id || ''), 60)}” isn’t a note’s name (small letters, digits and dashes).`);
    return s;
  };
  /** The note a name means: its id, else its title, in any case. null when there is none. */
  function find(p, name) {
    const want = String(name || '').trim().replace(/\.md$/i, '').replace(/^notes\//, '');
    if (!want) return null;
    const notes = all(p);
    const low = want.toLowerCase();
    return notes.find((n) => n.id === low) || notes.find((n) => n.title.toLowerCase() === low) || notes.find((n) => n.id === L.slug(want, 80) || n.id.split('/').pop() === L.slug(want, 80)) || null;
  }
  const linksIn = (body) => [...new Set([...String(body || '').matchAll(/\[\[([^\]\n|]{1,120})(?:\|[^\]\n]*)?\]\]/g)].map((m) => m[1].trim()))];
  function read(pid, name) {
    const p = project(pid);
    const n = find(p, name);
    if (!n) throw new Error(`There’s no note “${clip(String(name || ''), 60)}” in ${p.name}.`);
    const links = linksIn(n.body).map((l) => {
      const t = find(p, l);
      return t ? { id: t.id, title: t.title } : { id: L.slug(l, 80), title: l, missing: true };
    });
    const backlinks = all(p).filter((x) => x.id !== n.id && linksIn(x.body).some((l) => find(p, l)?.id === n.id)).map((x) => ({ id: x.id, title: x.title }));
    return { ...meta(p, n), body: n.body, created: n.created, sourceList: n.sourceList, links, backlinks };
  }
  /** A new note's id from its title, free in the project ("january-plan", then "january-plan-2"). */
  function freeId(p, title, folder = '') {
    const base = L.slug(title, 60) || 'note';
    const taken = new Set(files(p).map((f) => f.id));
    for (let i = 1; i < 500; i++) {
      const id = `${folder ? `${folder}/` : ''}${i === 1 ? base : `${base}-${i}`}`;
      if (!taken.has(id)) return id;
    }
    throw new Error('Too many notes with that name.');
  }
  /**
   * Make or replace a note. a: { note?, title?, body, sources?, kind?, by?, stale?, about?, created?, updated?, extra? }.
   * `note` left out: a new note named from `title`. Returns its meta.
   */
  function write(pid, a = {}) {
    const p = project(pid);
    const body = String(a.body ?? '');
    if (body.length > BODY_MAX) throw new Error('That note is too long. Split it into a few notes.');
    const have = a.note ? find(p, a.note) : null;
    const id = have ? have.id : a.note ? checkId(a.note) : freeId(p, a.title || firstWords(body));
    const file = have ? have.file : path.join(L.of(p.dir).notes, `${id.split('/').join(path.sep)}.md`);
    const title = String(a.title || have?.title || titleFromId(id)).replace(/\s+/g, ' ').trim().slice(0, 200);
    const m = {
      ...(have ? have.meta : {}),
      title,
      kind: KINDS.includes(a.kind) ? a.kind : have?.kind || 'note',
      by: a.by === 'you' ? 'you' : a.by === 'kea' ? 'kea' : have?.by || 'kea',
      created: a.created || have?.created || today(),
      updated: a.updated || today(),
      stale: a.stale !== undefined ? a.stale : have?.stale || '',
      about: a.about !== undefined ? a.about : have?.about || '',
      ...(a.extra || {}),
      sources: a.sources !== undefined ? mergeSources(a.sources, []) : have?.sourceList || []
    };
    // (Nothing but the day would change: the file is left as it is, and sync moves nothing.)
    if (have && have.body.replace(/\s+$/, '') === body.replace(/\r\n/g, '\n').replace(/\s+$/, '') && writeNote({ ...m, updated: have.meta.updated }, body) === writeNote(have.meta, have.body)) return meta(p, have);
    L.write(file, writeNote(m, body));
    cache.delete(file);
    reindex(p);
    changed(p.id, 'notes', id);
    return meta(p, load(file, id));
  }
  const firstWords = (s) => clip(String(s || '').replace(/[#*_`>\[\]]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' '), 60);
  const titleFromId = (id) => {
    const t = id.split('/').pop().replace(/-+/g, ' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  /** Add text at the end of a note (made when it isn't there), with a source if one is given. */
  function append(pid, a = {}) {
    const p = project(pid);
    const text = String(a.text || '').replace(/\r\n/g, '\n').trim();
    if (!text) throw new Error('Nothing to add.');
    const have = a.note ? find(p, a.note) : null;
    const body = have ? `${have.body.replace(/\s+$/, '')}\n\n${text}` : text;
    return write(p, { note: have ? have.id : a.note, title: a.title, body, sources: a.source ? mergeSources(have?.sourceList, [a.source]) : undefined, kind: a.kind, by: a.by });
  }
  function rename(pid, name, title) {
    const p = project(pid);
    const n = find(p, name);
    if (!n) throw new Error('That note isn’t there any more.');
    const t = String(title || '').replace(/\s+/g, ' ').trim();
    if (!t) throw new Error('A note needs a name.');
    const folder = n.id.includes('/') ? n.id.split('/')[0] : '';
    const want = `${folder ? `${folder}/` : ''}${L.slug(t, 60) || 'note'}`;
    const id = want === n.id ? n.id : freeId(p, t, folder);
    const file = path.join(L.of(p.dir).notes, `${id.split('/').join(path.sep)}.md`);
    L.write(file, writeNote({ ...n.meta, title: t, updated: today() }, n.body));
    if (file.toLowerCase() !== n.file.toLowerCase()) fs.rmSync(n.file, { force: true });
    cache.delete(n.file);
    cache.delete(file);
    // Links to it in the project's other notes follow.
    if (id !== n.id || t !== n.title)
      for (const x of all(p)) {
        if (x.id === id) continue;
        const next = x.body.replace(/\[\[([^\]\n|]{1,120})(\|[^\]\n]*)?\]\]/g, (whole, l, alias) => {
          const k = l.trim().toLowerCase();
          return k === n.id || k === n.title.toLowerCase() || L.slug(k, 80) === n.id.split('/').pop() ? `[[${k === n.id ? id : t}${alias || ''}]]` : whole;
        });
        if (next !== x.body) {
          L.write(x.file, writeNote(x.meta, next));
          cache.delete(x.file);
        }
      }
    reindex(p);
    changed(p.id, 'notes', id);
    return meta(p, load(file, id));
  }
  function remove(pid, name) {
    const p = project(pid);
    const n = find(p, name);
    if (!n) return false;
    fs.rmSync(n.file, { force: true });
    cache.delete(n.file);
    reindex(p);
    changed(p.id, 'notes', n.id);
    return true;
  }

  // ---------- The index ----------
  const INDEX_MARK = '<!-- Kea writes this list of the notes here. Change the notes, not this file. -->';
  const summary = (n) => clip((n.body.split('\n').map((l) => l.replace(/<!--.*?-->/g, '').replace(/^[#>\-*\s]+/, '').trim()).find((l) => l && l !== n.title) || '').replace(/\s+/g, ' '), 140);
  /** Rewrite index.md when the notes' names or first lines changed. */
  function reindex(pid) {
    const p = project(pid);
    const notes = all(p).sort((a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
    const v = L.of(p.dir);
    if (!notes.length && !fs.existsSync(v.index)) return false;
    const groups = { note: 'Notes', file: 'About files', playbook: 'Playbooks', card: 'Cards', pipeline: 'Pipelines', session: 'Sessions' };
    const parts = [INDEX_MARK, `# ${p.name}: notes`];
    for (const [k, head] of Object.entries(groups)) {
      const list = notes.filter((n) => n.kind === k);
      if (list.length) parts.push('', `## ${head}`, ...list.map((n) => `- [[${n.id}]] ${n.title}${summary(n) ? `: ${summary(n)}` : ''}${n.sourceList.length ? ` (${n.sourceList.length} source${n.sourceList.length === 1 ? '' : 's'})` : ''}`));
    }
    return L.write(v.index, `${parts.join('\n')}\n`);
  }

  // ---------- The brief ----------
  const brief = {
    read(pid) {
      const p = project(pid);
      const f = L.of(p.dir).brief;
      const s = L.stat(f);
      return { text: L.read(f) || '', updated: s ? L.day(s.mtime) : '' };
    },
    write(pid, text) {
      const p = project(pid);
      const t = String(text || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
      if (t.length > BRIEF_MAX) throw new Error(`The brief is always loaded, so it stays short (at most ${BRIEF_MAX.toLocaleString('en-US')} characters). Put the detail in a note.`);
      if (L.write(L.of(p.dir).brief, t ? `${t}\n` : '')) changed(p.id, 'brief');
      return brief.read(p);
    }
  };

  // ---------- Where things stand, and how the work is checked (beside the brief) ----------
  /**
   * The progress note: what is done, what is next, open questions. One short note, replaced whole every time (never
   * added to), so it can't go stale in layers. Sessions get it when they start and again after their context is
   * compacted (engine/sessionRules.cjs); a chat gets it with the brief (tools.cjs promptText).
   */
  const progress = {
    read(pid) {
      const p = project(pid);
      const f = L.of(p.dir).progress;
      const s = L.stat(f);
      // (A session may have written the file itself: what is read is never more than the cap.)
      return { text: (L.read(f) || '').trim().slice(0, PROGRESS_MAX), updated: s ? L.day(s.mtime) : '' };
    },
    write(pid, text) {
      const p = project(pid);
      const t = String(text || '').replace(/\r\n/g, '\n').trim();
      if (t.length > PROGRESS_MAX) throw new Error(`The progress note stays short (at most ${PROGRESS_MAX.toLocaleString('en-US')} characters): what is done, what is next, open questions. Rewrite it shorter; detail goes in a note.`);
      if (L.write(L.of(p.dir).progress, t ? `${t}\n` : '')) changed(p.id, 'progress');
      return progress.read(p);
    }
  };
  /** How the project's work is checked before it is called done (projectCheck.cjs): a few lines, or '' for none. */
  const check = {
    read(pid) {
      const p = project(pid);
      return { text: (L.read(L.of(p.dir).check) || '').trim() };
    },
    write(pid, text) {
      const p = project(pid);
      const t = require('./projectCheck.cjs').clean(text);
      if (L.write(L.of(p.dir).check, t ? `${t}\n` : '')) changed(p.id, 'check');
      return check.read(p);
    }
  };

  // ---------- About the person ----------
  const g = L.global(root);
  const me = {
    read() {
      const text = L.read(g.me) || '';
      const { lines } = F.parse(text);
      return { text, path: `${L.ME}/about-me.md`, lines: lines.filter((l) => !l.old).map((l) => ({ id: l.id, subject: l.subject, text: l.text, ...(l.at ? { at: l.at } : {}) })) };
    },
    write(text) {
      if (L.write(g.me, `${String(text || '').replace(/\r\n/g, '\n').replace(/\s+$/, '')}\n`)) changed('', 'me');
      return me.read();
    },
    /** One line: a new one under `subject` (no id), a changed one, or (empty text) a deleted one. More: { at, src, by, id } for a new line. */
    set({ id, subject, text, ...more } = {}) {
      const cur = L.read(g.me) || '';
      const parsed = F.parse(cur);
      const t = F.cleanText(text, 600);
      if (t) {
        const why = F.privateReason(t);
        if (why) throw new Error(`Kea never keeps ${why} in its notes.`);
      }
      const have = id ? parsed.lines.find((l) => l.id === id) : null;
      if (have) {
        if (!t) return me.write(F.setLine(cur, id, null));
        const moved = subject && String(subject).trim() && String(subject).trim().toLowerCase() !== have.subject.toLowerCase();
        const next = { ...have, text: t, ...(moved ? { subject: String(subject).trim() } : {}) };
        return me.write(moved ? F.addUnder(F.setLine(cur, id, null), next.subject, F.lineOf(next)) : F.setLine(cur, id, F.lineOf(next)));
      }
      if (!t) return me.read();
      // (The same words already there: nothing to add.)
      if (parsed.lines.some((l) => !l.old && F.normText(l.text) === F.normText(t))) return me.read();
      const used = new Set(parsed.lines.map((l) => l.id));
      const line = { id: id && /^[\w-]{1,24}$/.test(id) && !used.has(id) ? id : F.newId(t, used), subject: String(subject || 'You').replace(/\s+/g, ' ').trim().slice(0, 80), text: t, at: more.at || today(), ...(more.until ? { until: more.until } : {}), ...(more.src ? { src: more.src } : {}), ...(more.by === 'you' ? { by: 'you' } : {}) };
      return me.write(F.addUnder(cur.trim() ? cur : `${ME_HEAD}\n`, line.subject, F.lineOf(line)));
    }
  };

  // ---------- Site and app memory ----------
  const SECTIONS = ['Where things are', 'What worked', 'Watch for'];
  /** A site's key from a host or an address ("https://www.Instagram.com/x" → "instagram.com"); an app's from its name. */
  function memKey(kind, key) {
    const s = String(key || '').trim();
    if (kind === 'app') {
      const k = L.slug(s, 60);
      if (!k) throw new Error('Which app?');
      return k;
    }
    let host = s;
    try {
      host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`).hostname;
    } catch {}
    host = host.toLowerCase().replace(/^www\./, '').replace(/[^a-z0-9.-]/g, '');
    if (!host || !/[a-z0-9]/.test(host)) throw new Error('Which site?');
    return host.slice(0, 120);
  }
  const memFile = (kind, key) => path.join(kind === 'app' ? g.apps : g.sites, `${key}.md`);
  const cleanUrls = (list) => {
    const seen = new Set();
    return (Array.isArray(list) ? list : [])
      .map((u) => (typeof u === 'string' ? { title: u, url: u } : u))
      .filter((u) => u && typeof u.url === 'string' && /^https?:\/\//i.test(u.url.trim()))
      .map((u) => ({ title: String(u.title || u.url).replace(/\s+/g, ' ').trim().slice(0, 120), url: u.url.trim().slice(0, 2000) }))
      .filter((u) => !seen.has(u.url.toLowerCase()) && seen.add(u.url.toLowerCase()))
      .slice(0, 200);
  };
  function memLoad(kind, key) {
    const file = memFile(kind, key);
    const text = L.read(file);
    const { meta: m, body } = parseNote(text || '');
    const s = L.stat(file);
    return {
      kind,
      key,
      title: String(m.title || (kind === 'app' ? m.app : '') || key),
      body: text === null ? '' : body,
      urls: cleanUrls(m.urls),
      ...(m.connect ? { connect: String(m.connect) } : {}),
      ...(m.path ? { path: String(m.path) } : {}),
      projects: (m.projects || []).map(String),
      updated: /^\d{4}-\d{2}-\d{2}/.test(m.updated || '') ? m.updated.slice(0, 10) : s ? L.day(s.mtime) : '',
      file: `${kind === 'app' ? L.APPS : L.SITES}/${key}.md`,
      exists: text !== null
    };
  }
  const memory = {
    key: memKey,
    list(kind, pid) {
      const dir = kind === 'app' ? g.apps : g.sites;
      let names = [];
      try {
        names = fs.readdirSync(dir).filter((n) => /\.md$/i.test(n));
      } catch {}
      const want = pid === undefined || pid === null ? null : project(pid).id || 'Home';
      return names
        .map((n) => memLoad(kind, n.slice(0, -3)))
        .filter((m) => want === null || m.projects.some((x) => x.toLowerCase() === want.toLowerCase()))
        .sort((a, b) => a.title.localeCompare(b.title))
        .map((m) => ({ kind, key: m.key, title: m.title, updated: m.updated, urls: m.urls.length, projects: m.projects }));
    },
    read(kind, key) {
      const { exists, ...m } = memLoad(kind, memKey(kind, key));
      return m;
    },
    /** What is given replaces; the rest stays. a: { body?, urls?, connect?, path?, title?, project? (adds it to the projects that use it) }. */
    write(kind, key, a = {}) {
      const k = memKey(kind, key);
      const cur = memLoad(kind, k);
      const body = a.body !== undefined ? String(a.body).replace(/\r\n/g, '\n') : cur.body;
      for (const t of [body, a.connect || '']) {
        const why = F.privateReason(t);
        if (why) throw new Error(`Kea never keeps ${why} in its notes. (Logins are in the password vault.)`);
      }
      const projectsNow = [...new Set([...cur.projects, ...(a.project !== undefined ? [project(a.project).id || 'Home'] : [])])];
      const m = {
        title: a.title || (cur.exists ? cur.title : kind === 'app' ? String(key).trim() : k),
        [kind]: kind === 'app' ? a.title || (cur.exists ? cur.title : String(key).trim()) : k,
        connect: a.connect !== undefined ? String(a.connect).replace(/\s+/g, ' ').trim().slice(0, 500) : cur.connect,
        path: a.path !== undefined ? String(a.path).trim().slice(0, 1000) : cur.path,
        updated: today(),
        projects: projectsNow,
        urls: a.urls !== undefined ? cleanUrls(a.urls) : cur.urls
      };
      const text = writeNote(m, body);
      // (Only the day would change: left as it is.)
      if (!(cur.exists && writeNote({ ...m, updated: cur.updated }, body) === (L.read(memFile(kind, k)) || '')) && L.write(memFile(kind, k), text)) changed('', 'memory', `${kind}:${k}`);
      return memory.read(kind, k);
    },
    /** Add one line under a section (made when it isn't there), a page, or both. The same line twice is kept once. */
    add(kind, key, { note, section, url, title, project: pid } = {}) {
      const k = memKey(kind, key);
      const cur = memLoad(kind, k);
      let body = cur.body;
      const line = F.cleanText(note, 600);
      if (line) {
        const head = SECTIONS.find((s) => s.toLowerCase() === String(section || '').trim().toLowerCase()) || String(section || '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'What worked';
        if (!body.split('\n').some((l) => F.normText(l.replace(/^\s*[-*]\s+/, '')) === F.normText(line))) body = F.addUnder(body, head, `- ${line}`);
      }
      const urls = url ? cleanUrls([...cur.urls, { title: title || url, url }]) : undefined;
      return memory.write(kind, k, { body, ...(urls ? { urls } : {}), ...(pid !== undefined ? { project: pid } : {}), ...(kind === 'app' && title && !url ? { title } : {}) });
    },
    remove(kind, key) {
      const k = memKey(kind, key);
      if (!fs.existsSync(memFile(kind, k))) return false;
      fs.rmSync(memFile(kind, k), { force: true });
      changed('', 'memory', `${kind}:${k}`);
      return true;
    }
  };

  // ---------- Search ----------
  /**
   * The best matches for a query. Default: the project's brief, notes and attached items, plus the notes its best
   * matches link to. `whole`: every project, the site and app notes, and what Kea knows about the person.
   * `extra(project)`: more documents for a project ([{ kind, id, title, body }]: its attached items).
   */
  function search(pid, query, { whole = false, limit = 8, extra } = {}) {
    const docsOf = (p) => {
      const b = brief.read(p).text;
      return [...(b.trim() ? [{ project: p.id, kind: 'brief', id: 'brief', title: `${p.name}: brief`, body: b }] : []), ...all(p).map((n) => ({ project: p.id, kind: 'note', id: n.id, title: n.title, body: n.body })), ...((extra && extra(p)) || []).map((d) => ({ project: p.id, ...d }))];
    };
    const here = pid === null || pid === undefined ? null : project(pid);
    let docs = [];
    if (whole || !here) {
      for (const p of projects()) docs.push(...docsOf(p));
      if (here && !docs.some((d) => d.project === here.id)) docs.push(...docsOf(here));
      for (const kind of ['site', 'app']) for (const m of memory.list(kind)) docs.push({ project: '', kind, id: m.key, title: m.title, body: `${memLoad(kind, m.key).body}\n${memLoad(kind, m.key).urls.map((u) => `${u.title} ${u.url}`).join('\n')}` });
      const mine = me.read();
      if (mine.lines.length) docs.push({ project: '', kind: 'me', id: 'about-me', title: 'What Kea knows about you', body: mine.lines.map((l) => `${l.subject}: ${l.text}`).join('\n') });
    } else docs = docsOf(here);
    const hits = rank(docs, query, Math.max(1, Math.min(30, limit)));
    // What the best notes link to comes along, below them: the links are how the notes hang together.
    if (here && !whole) {
      const seen = new Set(hits.map((h) => `${h.kind}:${h.id}`));
      for (const h of hits.filter((x) => x.kind === 'note').slice(0, 3)) {
        const n = find(here, h.id);
        for (const l of n ? linksIn(n.body) : []) {
          const t = find(here, l);
          if (t && !seen.has(`note:${t.id}`) && hits.length < limit + 3) {
            seen.add(`note:${t.id}`);
            hits.push({ project: here.id, kind: 'note', id: t.id, title: t.title, score: Math.round(h.score * 30) / 100, snippet: clip(summary(t), 200), linkedFrom: h.id });
          }
        }
      }
    }
    return hits;
  }

  /** Whether a project's vault holds nothing the person would miss (so an empty workspace can still be deleted). */
  const isEmpty = (pid) => {
    const p = project(pid);
    return !files(p).length && !brief.read(p).text.trim() && !(L.readJson(L.of(p.dir).attached, null)?.items || []).length;
  };

  return { root, project, projects, notes: { list, read, write, append, rename, remove, find: (pid, name) => find(project(pid), name), all: (pid) => all(project(pid)), meta: (pid, n) => meta(project(pid), n) }, reindex, brief, progress, check, me, memory, search, isEmpty, today };
}

module.exports = { createVault, parseNote, writeNote, words, rank, cleanSource, mergeSources, NOTE_ID, KINDS, BRIEF_MAX };
