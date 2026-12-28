// A pipeline is a folder (docs/contracts/stage12.md, section 1): a skill you can see.
//
//   <project>/Pipelines/<Name>/
//     pipeline.keapipe    the description, JSON: what it is, what starts it, its steps and which AI runs each
//     PIPELINE.md         the instructions every step works by
//     steps/<id>.md       each step's own instructions
//     scripts/…           whatever the AI built for it (any files; Kea never reads them)
//
// Kea's part is small: it reads the description, starts the pipeline on its trigger, runs each step as a background
// job on the AI the step names, and draws the map and the dashboard from the description and the run log. Everything
// else is the AI's: new abilities arrive without this file changing.
//
// Pure over the file system: no Electron, no settings. Tested in packs/pipelines/test/folder.test.mjs.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = 'pipeline.keapipe';
const GUIDE = 'PIPELINE.md';
const STEPS = 'steps';
const V = 2;
/** The engines a step may name ('' is the AI the person chose in Kea). */
// (Kea's included AI is not one of them: it only sets things up. A step saved with it while it was a choice,
// 'kea-account', is read as '': the AI the person has chosen in Kea.)
const ENGINES = ['', 'claude-code', 'codex', 'gemini-cli', 'antigravity', 'api'];
const ENGINE_WORDS = { '': 'The AI chosen in Kea', 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini', antigravity: 'Antigravity', api: 'Your own API key' };
/** A step's or builder's AI as saved, with the older 'kea-account' read as the AI chosen in Kea. */
const engineOf = (e) => (String(e ?? '') === 'kea-account' ? '' : String(e ?? ''));
const SIZES = ['small', 'medium', 'large'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The triggers that start a pipeline by themselves (electron/core/jobs/pipelineTriggers.cjs runs them). */
const TRIGGERS = { schedule: 'Schedule', folder: 'File in folder', gform: 'Google Form', gsheet: 'Google Sheet', school: 'School', calendar: 'Calendar', webhook: 'Webhook', keaform: 'Kea form', 'work-trigger': 'Work', 'pipeline-failed': 'Another pipeline failed', 'org-event': 'Organization event', 'email-new': 'New email' };

const clip = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1).trimEnd()}…` : String(s ?? ''));
const BAD_NAME = /[<>:"/\\|?*\x00-\x1f]/g;
const BAD_CHAR = new RegExp(BAD_NAME.source);
/** A name that can be a folder's. */
const cleanName = (name) => String(name ?? '').replace(BAD_NAME, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 80);
/** A step or trigger id: a-z, digits and dashes. */
const slug = (s, fallback = 'step') => String(s ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || fallback;
const newId = () => `p${crypto.randomBytes(5).toString('hex')}`;

/**
 * How a pipeline reads websites, when its description says (`web`): { robots, pace }.
 *   robots  true: a page a site's robots.txt asks programs not to read is skipped, and said in the run.
 *           false: pages are read whatever robots.txt says.
 *   pace    seconds between two pages from one site (0 to 60; 0: no pause).
 * A pipeline with no `web` reads as Kea's browser does in a chat: no robots.txt check, no pause.
 * Never part of it, for any pipeline: solving a "prove you're human" check, passing as another browser, getting
 * around a block. A block is said plainly in the run (logins/browserTools.cjs `stops`).
 */
const MAX_PACE = 60;
function webOf(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return null;
  const pace = Number(w.pace);
  return { robots: w.robots === true, pace: Number.isFinite(pace) && pace > 0 ? Math.min(MAX_PACE, Math.round(pace * 10) / 10) : 0 };
}
/** That choice in a short line for the person ('' when the pipeline doesn't say). */
function webWords(p) {
  const w = webOf(p && p.web);
  if (!w) return '';
  const pace = w.pace ? `${w.pace} s between pages` : 'no pause between pages';
  return w.robots ? `Follows each site’s robots.txt, ${pace}` : `Reads pages whatever a site’s robots.txt says, ${pace}`;
}

/** The description file of a pipeline folder, and the folder of a description file. */
const fileOf = (dir) => path.join(dir, FILE);
const dirOf = (p) => (path.basename(String(p)).toLowerCase() === FILE ? path.dirname(String(p)) : String(p));
/** Whether a folder is a pipeline. */
const isPipeline = (dir) => {
  try {
    return fs.statSync(fileOf(dir)).isFile();
  } catch {
    return false;
  }
};

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
};
/** Written only when it changed, through a temp file, so a sync never sees half a file. */
function writeText(file, text) {
  if (readText(file) === text && fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return true;
}

/**
 * A description made whole, or an Error in plain words. `d`: what the file (or the AI) gave.
 *   { name, about, triggers: [{ id, type, title, config }], steps: [{ id, title, about, engine, model, effort, size, after }],
 *     tools: [saved tool ids], builder: { engine, model }, web: { robots, pace } }
 */
function check(d, { strict = true } = {}) {
  if (!d || typeof d !== 'object') throw new Error('A pipeline needs a description.');
  if (typeof d.v === 'number' && d.v > V) throw new Error('This pipeline was made by a newer Kea. Update Kea to open it.');
  const name = cleanName(d.name);
  if (!name) throw new Error('A pipeline needs a name.');
  const about = clip(String(d.about || '').replace(/\s+/g, ' ').trim(), 400);
  if (strict && about.length < 20) throw new Error('Say in a sentence or two what the pipeline does and what it makes (about).');
  const seen = new Set();
  const uniq = (id, what) => {
    if (seen.has(id)) throw new Error(`Two ${what}s are called “${id}”. Give each its own id.`);
    seen.add(id);
    return id;
  };
  const steps = (Array.isArray(d.steps) ? d.steps : []).map((s, i) => {
    if (!s || typeof s !== 'object') throw new Error(`Step ${i + 1} isn’t a step.`);
    const title = clip(String(s.title || '').trim(), 80);
    if (!title) throw new Error(`Step ${i + 1} needs a title.`);
    const engine = engineOf(s.engine);
    if (!ENGINES.includes(engine)) throw new Error(`Step “${title}” names an AI Kea doesn’t have (“${engine}”). Use one of: ${ENGINES.filter(Boolean).join(', ')}; or leave it empty for the AI chosen in Kea.`);
    return {
      id: uniq(slug(s.id || title, `step-${i + 1}`), 'step'),
      title,
      about: clip(String(s.about || '').replace(/\s+/g, ' ').trim(), 200),
      engine,
      // (A step saved on Kea's included AI runs on the AI chosen in Kea now: the model named for the old one goes with it.)
      model: engine !== String(s.engine ?? '') ? '' : clip(String(s.model || '').trim(), 80),
      ...(EFFORTS.includes(s.effort) ? { effort: s.effort } : {}),
      ...(SIZES.includes(s.size) ? { size: s.size } : {}),
      ...(Array.isArray(s.after) ? { after: s.after.map((a) => slug(a, '')).filter(Boolean) } : {})
    };
  });
  if (strict && !steps.length) throw new Error('A pipeline needs at least one step.');
  if (steps.length > 40) throw new Error('A pipeline has at most 40 steps. Put the detail into a step’s instructions.');
  const ids = new Set(steps.map((s) => s.id));
  for (const s of steps) for (const a of s.after || []) if (!ids.has(a) || a === s.id) throw new Error(`Step “${s.title}” comes after “${a}”, which isn’t one of the other steps.`);
  order(steps); // (throws on a circle)
  seen.clear();
  const triggers = (Array.isArray(d.triggers) ? d.triggers : d.trigger ? [d.trigger] : []).map((t, i) => {
    if (!t || typeof t !== 'object') throw new Error(`Trigger ${i + 1} isn’t a trigger.`);
    const type = String(t.type || '');
    if (!TRIGGERS[type]) throw new Error(`Kea has no trigger called “${type}”. The triggers: ${Object.keys(TRIGGERS).join(', ')}. A pipeline with none runs when the person runs it.`);
    return { id: uniq(slug(t.id || `${type}-${i + 1}`, `trigger-${i + 1}`), 'trigger'), type, title: clip(String(t.title || TRIGGERS[type]).trim(), 80), config: t.config && typeof t.config === 'object' && !Array.isArray(t.config) ? t.config : {} };
  });
  const b = d.builder && typeof d.builder === 'object' ? d.builder : {};
  return {
    kea: 'pipeline',
    v: V,
    id: /^p[0-9a-f]{10}$/.test(String(d.id || '')) ? String(d.id) : newId(),
    name,
    about,
    triggers,
    steps,
    tools: [...new Set((Array.isArray(d.tools) ? d.tools : []).map((t) => String(t)).filter((t) => /^[a-z0-9_]{3,48}$/.test(t)))].slice(0, 40),
    ...(webOf(d.web) ? { web: webOf(d.web) } : {}),
    ...(ENGINES.includes(engineOf(b.engine)) && engineOf(b.engine) ? { builder: { engine: String(b.engine), model: clip(String(b.model || ''), 80) } } : {}),
    ...(d.from && typeof d.from === 'object' ? { from: { file: clip(d.from.file, 200), ...(d.from.at ? { at: String(d.from.at) } : {}) } } : {}),
    ...(typeof d.madeAt === 'string' ? { madeAt: d.madeAt } : {})
  };
}

/** The steps in the order they run: each after the ones it names (`after`), else after the step before it. */
function order(steps) {
  const by = new Map(steps.map((s) => [s.id, s]));
  const needs = new Map(steps.map((s, i) => [s.id, s.after ? s.after.filter((a) => by.has(a)) : i ? [steps[i - 1].id] : []]));
  const out = [];
  const state = new Map();
  const visit = (id) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) throw new Error(`The steps go in a circle at “${by.get(id).title}”. A step can only come after steps that are done before it.`);
    state.set(id, 1);
    for (const a of needs.get(id)) visit(a);
    state.set(id, 2);
    out.push(by.get(id));
  };
  for (const s of steps) visit(s.id);
  return out.map((s) => ({ ...s, after: needs.get(s.id) }));
}

/** A pipeline as it is on disk: { dir, file, ...description, guide, stepText: { id: text }, problem? }. Throws when it can't be read. */
function read(p) {
  const dir = dirOf(p);
  let raw;
  try {
    raw = JSON.parse(readText(fileOf(dir)) || 'null');
  } catch {
    throw new Error('Kea can’t read this pipeline’s description (pipeline.keapipe isn’t valid).');
  }
  if (!raw) throw new Error('There’s no pipeline in that folder.');
  const d = check({ ...raw, name: raw.name || path.basename(dir) }, { strict: false });
  // (An id the file didn't have yet is kept, so approvals and runs stay with the pipeline.)
  if (d.id !== raw.id) writeText(fileOf(dir), `${JSON.stringify({ ...raw, id: d.id }, null, 2)}\n`);
  const stepText = {};
  for (const s of d.steps) stepText[s.id] = readText(path.join(dir, STEPS, `${s.id}.md`)).trim();
  return { dir, file: fileOf(dir), ...d, guide: readText(path.join(dir, GUIDE)).trim(), stepText };
}

/**
 * Write a pipeline: `d` is the description with `instructions` (PIPELINE.md) and each step's `instructions`. A part
 * left out keeps what is there. → the pipeline as read back.
 */
function write(dir, d, { now = () => new Date() } = {}) {
  let old = null;
  try {
    old = isPipeline(dir) ? read(dir) : null;
  } catch {}
  const steps = (Array.isArray(d.steps) ? d.steps : old ? old.steps : []).map((s) => ({ ...s }));
  const whole = check({ ...(old ? { id: old.id, madeAt: old.madeAt, from: old.from, builder: old.builder, tools: old.tools, triggers: old.triggers, about: old.about, web: old.web } : {}), ...d, name: d.name || (old ? old.name : path.basename(dir)), steps });
  const guide = d.instructions !== undefined ? String(d.instructions).trim() : old ? old.guide : '';
  if (guide.length < 40) throw new Error('A pipeline needs its instructions: what it is for, what good work looks like, what it must never do (instructions).');
  const texts = {};
  whole.steps.forEach((s, i) => {
    const given = steps[i] && steps[i].instructions !== undefined ? String(steps[i].instructions).trim() : old ? old.stepText[s.id] || '' : '';
    if (given.length < 40) throw new Error(`Step “${s.title}” needs its own instructions: exactly what to do, with which sources or files, what to hand on to the next step, and what to do when something fails.`);
    texts[s.id] = given;
  });
  fs.mkdirSync(path.join(dir, STEPS), { recursive: true });
  writeText(path.join(dir, GUIDE), `${guide}\n`);
  for (const [id, t] of Object.entries(texts)) writeText(path.join(dir, STEPS, `${id}.md`), `${t}\n`);
  // (A step that is gone: its instructions go too.)
  for (const f of fs.readdirSync(path.join(dir, STEPS))) if (/\.md$/i.test(f) && !texts[f.slice(0, -3)]) fs.rmSync(path.join(dir, STEPS, f), { force: true });
  writeText(fileOf(dir), `${JSON.stringify({ ...whole, madeAt: whole.madeAt || now().toISOString() }, null, 2)}\n`);
  return read(dir);
}

/**
 * What the person approved: a hash of everything that says what the pipeline does (what starts it, the steps and
 * their AIs, every instruction). Scripts aren't part of it: the AI may repair those between runs.
 */
function hashOf(p) {
  const x = typeof p === 'string' ? read(p) : p;
  const h = crypto.createHash('sha256');
  // (`web` is left out of the text when the pipeline has none, so pipelines approved before it keep their approval.)
  h.update(JSON.stringify({ about: x.about, triggers: x.triggers, steps: x.steps, tools: x.tools, web: x.web }));
  h.update('\n');
  h.update(x.guide);
  for (const s of x.steps) h.update(`\n# ${s.id}\n${x.stepText[s.id] || ''}`);
  return h.digest('hex').slice(0, 32);
}

/** A free folder for a pipeline called `name` in `parent`. */
function freeDir(parent, name) {
  const base = cleanName(name) || 'Pipeline';
  for (let i = 1; ; i++) {
    const dir = path.join(parent, i === 1 ? base : `${base} ${i}`);
    if (!fs.existsSync(dir)) return dir;
  }
}

/** Every pipeline folder under `root` (at most `depth` folders down; a pipeline's own folder isn't looked into). */
function find(root, depth = 4) {
  const out = [];
  const walk = (dir, d) => {
    let list;
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (list.some((e) => e.isFile() && e.name.toLowerCase() === FILE)) return void out.push(dir);
    if (d <= 0) return;
    for (const e of list) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && out.length < 2000) walk(path.join(dir, e.name), d - 1);
  };
  walk(root, depth);
  return out;
}

// ---------- A folder as something to send (Run on another PC) ----------
const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv']);
const TEXT = /\.(md|txt|json|keapipe|js|mjs|cjs|ts|py|ps1|sh|bat|cmd|csv|tsv|ya?ml|toml|ini|html?|css|xml|sql|lua|rb|go|rs|java|kt|cs|php)$/i;
/** Footage, sound and renders: never sent, however small (the other PC reads its own copies and keeps what it makes). */
const MEDIA = /\.(mp4|mov|mkv|avi|webm|m4v|wmv|mp3|wav|m4a|aac|flac|ogg|opus|keavideo|psd|tiff?|raw|dng|heic|zip|7z|rar|iso|exe|dll)$/i;
const MAX_FILE = 512 * 1024;
const MAX_ALL = 6 * 1024 * 1024;
const MAX_FILES = 400;

/**
 * The folder's files as { files: [{ path, text } | { path, b64 }], left: [{ path, why }] }: instructions, scripts and
 * small files; footage, renders and anything big stay where they are (they never travel between PCs).
 */
function pack(dir) {
  const files = [];
  const left = [];
  let total = 0;
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith('.')) walk(full, r);
        continue;
      }
      if (!e.isFile() || /\.tmp$/i.test(e.name)) continue;
      const size = fs.statSync(full).size;
      if (MEDIA.test(e.name)) left.push({ path: r, why: 'footage and renders stay on the PC they are on' });
      else if (size > MAX_FILE) left.push({ path: r, why: 'too big to send' });
      else if (files.length >= MAX_FILES || total + size > MAX_ALL) left.push({ path: r, why: 'the pipeline is too big to send whole' });
      else {
        total += size;
        const buf = fs.readFileSync(full);
        const asText = TEXT.test(e.name) && !buf.includes(0);
        files.push(asText ? { path: r, text: buf.toString('utf8') } : { path: r, b64: buf.toString('base64') });
      }
    }
  };
  walk(dir, '');
  if (!files.some((f) => f.path === FILE)) throw new Error('There’s no pipeline in that folder.');
  return { files, left };
}

/** A sent file's path, safe inside a folder: no way out of it, no names Windows can't write. null when it isn't. */
function safeRel(rel) {
  const parts = String(rel || '').split('/');
  if (!parts.length || parts.length > 12) return null;
  for (const p of parts) if (!p || p === '.' || p === '..' || BAD_CHAR.test(p) || /[. ]$/.test(p) || p.length > 120 || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)) return null;
  return parts;
}

/**
 * Write a sent folder into `dir` (made when missing). Files already there are replaced; nothing outside `dir` is
 * written, whatever the paths say. → how many files were written.
 */
function unpack(dir, files) {
  if (!Array.isArray(files) || !files.some((f) => f && f.path === FILE)) throw new Error('The pipeline didn’t come through whole. Send it again.');
  if (files.length > MAX_FILES) throw new Error('That pipeline has too many files to take.');
  fs.mkdirSync(dir, { recursive: true });
  const root = fs.realpathSync(dir);
  let n = 0;
  let total = 0;
  for (const f of files) {
    const parts = safeRel(f && f.path);
    if (!parts) throw new Error(`A file in the sent pipeline has a name Kea won’t write (“${clip(f && f.path, 80)}”).`);
    const buf = typeof f.text === 'string' ? Buffer.from(f.text, 'utf8') : Buffer.from(String(f.b64 || ''), 'base64');
    total += buf.length;
    if (buf.length > MAX_FILE || total > MAX_ALL) throw new Error('The sent pipeline is too big.');
    const full = path.join(root, ...parts);
    const parent = path.dirname(full);
    fs.mkdirSync(parent, { recursive: true });
    // (A link or junction inside the folder that leads out of it is never written through.)
    if (!(fs.realpathSync(parent) + path.sep).startsWith(root + path.sep) && fs.realpathSync(parent) !== root) throw new Error('A file in the sent pipeline would land outside its folder.');
    fs.writeFileSync(full, buf);
    n++;
  }
  return n;
}

/** What starts a pipeline, in words ("Schedule, New email" or "When you run it"). */
const triggerWords = (p) => (p.triggers.length ? p.triggers.map((t) => t.title || TRIGGERS[t.type]).join(', ') : 'When you run it');

module.exports = { FILE, GUIDE, STEPS, V, ENGINES, ENGINE_WORDS, engineOf, TRIGGERS, SIZES, EFFORTS, check, order, read, write, hashOf, freeDir, find, pack, unpack, safeRel, isPipeline, fileOf, dirOf, cleanName, slug, newId, triggerWords, webOf, webWords, readText, writeText, clip };
