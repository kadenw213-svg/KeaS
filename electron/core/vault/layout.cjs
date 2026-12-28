// Where the vault's files are: every path, in one place (docs/contracts/stage6.md, section 2).
//
// The vault root is where workspaces are kept (spaces.cjs homeHere). A workspace is a project in place; Kea's own
// notes for it are in one folder inside it, VAULT, so they never collide with the person's files and are left out of
// a folder shared with other people (teamFoldersCore.cjs skips every path with a ".kea-" part).
// No Electron in here.
'use strict';
const fs = require('fs');
const path = require('path');

const VAULT = '.kea-vault';
const HOME = '_home'; // the project for what is in no workspace (its id is '')
const ME = '_me';
const SITES = '_sites';
const APPS = '_apps';
const PROJECT_FILE = '.kea-project.json';
const SPACE_FILE = '.kea-space.json';

/** A project's vault folder and the files in it. */
function of(dir) {
  const v = VAULT ? path.join(dir, VAULT) : dir;
  return {
    dir: v,
    brief: path.join(v, 'brief.md'),
    // (Beside the brief: where the work stands, and how the project's work is checked before it is called done.)
    progress: path.join(v, 'progress.md'),
    check: path.join(v, 'check.md'),
    index: path.join(v, 'index.md'),
    notes: path.join(v, 'notes'),
    sources: path.join(v, 'sources'),
    attachedText: path.join(v, 'sources', 'attached'),
    attached: path.join(v, 'attached.json'),
    folded: path.join(v, 'folded.json')
  };
}
const global = (root) => ({ me: path.join(root, ME, 'about-me.md'), sites: path.join(root, SITES), apps: path.join(root, APPS) });

/** A path as the window shows it, inside a project's vault: "notes/january-plan.md". */
const shown = (dir, file) => path.relative(of(dir).dir, file).split(path.sep).join('/');

// ---------- Reading and writing ----------
const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
};
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
/**
 * Write a file only when its text changed (sync then moves nothing for a save that changed nothing), beside the file
 * and swapped in. Returns whether it wrote.
 */
function write(file, text) {
  if (read(file) === String(text).replace(/\r\n/g, '\n')) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.kea-tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, text, 'utf8');
    fs.rmSync(tmp, { force: true });
  }
  return true;
}
const writeJson = (file, value) => write(file, `${JSON.stringify(value, null, 2)}\n`);
const stat = (file) => {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
};
/** A file's cheap fingerprint: when it changed and how big it is. '' when it isn't there. */
const stamp = (file) => {
  const s = stat(file);
  return s ? `${Math.round(s.mtimeMs)}:${s.isDirectory() ? 'd' : s.size}` : '';
};
const day = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** "Week 3/Lab notes.md" → "week-3-lab-notes-md": lower case, a-z 0-9 and dashes, at most `max`. */
function slug(s, max = 60) {
  const t = String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return t.slice(0, max).replace(/-+$/, '');
}

module.exports = { VAULT, HOME, ME, SITES, APPS, PROJECT_FILE, SPACE_FILE, of, global, shown, read, readJson, write, writeJson, stat, stamp, day, slug };
