// A profile's scan workspace and what class scans need besides Claude Code (core/engine/claudeCode.cjs): uv, which
// brings Python and the engine's packages. Kea installs it for the user and keeps the engine up to date.
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const profiles = require('./profiles.cjs');
const { exists, where, powershell, findClaude, claudeAccount, minimalEnv } = require('../../../electron/core/packs/api.cjs').claudeCode;
const { runHidden } = require('../../../electron/core/packs/api.cjs').procTree;

/** Kea's bundled Scholar files: the engine, its guidelines (CLAUDE.md) and skills. */
const bundled = () => (app.isPackaged ? path.join(process.resourcesPath, 'packs', 'school', 'resources', 'scholar') : path.join(__dirname, '..', 'resources', 'scholar'));

const ENGINE_FILES = ['src', 'docs', 'config', 'pyproject.toml', 'uv.lock', '.python-version', 'README.md'];

/**
 * Copy the engine, Kea's guidelines and the skills into the profile's workspace (code only: its data folder, with the
 * database and downloads, is never touched). Done on setup and whenever Kea's version changes.
 */
function prepare(force = false) {
  const p = profiles.paths();
  const stamp = path.join(p.workspace, '.kea-version');
  const version = app.getVersion();
  if (!force && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === version) return p.workspace;
  const src = bundled();
  fs.mkdirSync(p.workspace, { recursive: true });
  for (const f of ENGINE_FILES) {
    const from = path.join(src, 'engine', f);
    if (!fs.existsSync(from)) continue;
    fs.rmSync(path.join(p.workspace, f), { recursive: true, force: true });
    fs.cpSync(from, path.join(p.workspace, f), { recursive: true, filter: (x) => !/__pycache__|\.pyc$/.test(x) });
  }
  fs.copyFileSync(path.join(src, 'kea', 'CLAUDE.md'), path.join(p.workspace, 'CLAUDE.md'));
  const skills = path.join(p.workspace, '.claude', 'skills');
  fs.rmSync(skills, { recursive: true, force: true });
  fs.cpSync(path.join(src, 'skills'), skills, { recursive: true });
  fs.mkdirSync(path.join(p.workspace, 'data'), { recursive: true });
  fs.writeFileSync(stamp, version);
  return p.workspace;
}

// ---------- Finding uv ----------
async function findUv() {
  const home = os.homedir();
  for (const f of [path.join(home, '.local', 'bin', 'uv.exe'), path.join(home, '.cargo', 'bin', 'uv.exe')]) if (exists(f)) return f;
  return (await where('uv.exe'))[0] || null;
}
/** Everything the setup screen needs to know. */
async function check() {
  const [uv, claude] = await Promise.all([findUv(), findClaude()]);
  const p = profiles.paths();
  return {
    uv,
    claude,
    account: await claudeAccount(claude),
    engineReady: exists(path.join(p.workspace, '.venv', 'Scripts', 'python.exe')),
    hasData: exists(p.db)
  };
}

// ---------- Installing ----------
/** uv, from its makers (Astral), into the user's own folder (no admin rights). */
const installUv = (onLine) => powershell('irm https://astral.sh/uv/install.ps1 | iex', onLine);

/** Python and the engine's packages (uv downloads Python 3.12 itself), then the engine's database. */
async function setupEngine(home, onLine) {
  const uv = await findUv();
  if (!uv) throw new Error('uv isn’t installed yet.');
  const cwd = prepare();
  const env = engineEnv(uv);
  let r = await runHidden(uv, ['sync', '--frozen'], { cwd, env, onLine });
  if (r.code !== 0) r = await runHidden(uv, ['sync'], { cwd, env, onLine });
  if (r.code !== 0) throw new Error(`Installing the engine failed:\n${r.out.slice(-1500)}`);
  r = await runHidden(uv, ['run', 'academic-sync', 'db-init'], { cwd, env, onLine });
  if (r.code !== 0) throw new Error(`Creating the class database failed:\n${r.out.slice(-1500)}`);
  if (home) await runHidden(uv, ['run', 'academic-sync', 'prefs', 'set', 'd2l_base_url', home], { cwd, env, onLine });
  return true;
}

/** "America/Chicago": the zone this computer's clock is set to ('' if it can't be named). */
function pcZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
}

/** The environment class scans and the engine run with: minimalEnv, plus uv on the PATH and the engine's settings. */
function engineEnv(uv) {
  const p = profiles.paths();
  const base = minimalEnv();
  const pathKey = Object.keys(base).find((k) => k.toUpperCase() === 'PATH');
  const sysPath = pathKey ? base[pathKey] : '';
  if (pathKey) delete base[pathKey];
  return {
    ...base,
    PATH: [uv ? path.dirname(uv) : '', sysPath].filter(Boolean).join(path.delimiter),
    // uv's --project: the engine is always this workspace's, never a project found from the current folder (a run's
    // `cd data` would otherwise have uv look for one there, along with its Python version and settings).
    UV_PROJECT: p.workspace,
    // The class site's name in what the engine writes ("From Canvas (…)", the "Canvas" link label).
    KEA_SITE_NAME: require('./browser.cjs').platformOf() === 'canvas' ? 'Canvas' : 'D2L',
    // This computer's time zone by name: the engine reads the class site's due times (kept in UTC) in it, so they
    // land at the hour and on the day the student's own clock shows. Without it the engine once used one fixed zone.
    KEA_TZ: pcZone(),
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1'
  };
}

/**
 * Kea's study tools (uv, Python and the engine), set up quietly the first time something needs them: into the user's
 * own folder, no admin rights. One setup at a time; resolves { ok } or { ok: false, error } in plain words.
 */
let ensuring = null;
function ensureTools(step = () => {}) {
  return (ensuring ||= (async () => {
    try {
      if (!(await findUv())) {
        step('Setting up Kea’s study tools (once, about a minute)…');
        await installUv();
        if (!(await findUv())) return { ok: false, error: 'Kea couldn’t set up its study tools. Check your internet connection and try again.' };
      }
      if (!exists(path.join(profiles.paths().workspace, '.venv', 'Scripts', 'python.exe'))) {
        step('Setting up Kea’s study tools (once, a minute or two)…');
        await setupEngine(null);
      }
      return { ok: true };
    } catch (err) {
      console.error('Setting up the study tools', err);
      return { ok: false, error: 'Kea couldn’t set up its study tools. Check your internet connection and try again.' };
    } finally {
      ensuring = null;
    }
  })());
}
module.exports = { ensureTools, prepare, check, findUv, installUv, setupEngine, engineEnv };
