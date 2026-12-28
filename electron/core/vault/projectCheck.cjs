// A project's check: how its work is checked before it is called done. Kept beside the brief (check.md), a few lines,
// each one check:
//   npm test                       a test or build command, run in the project's folder
//   file: report/Budget.xlsx       the file is there, isn't empty and opens (the right kind of file for its name)
// The AI sets it when it learns how the project is checked (vault_write, note "check"); Kea runs it when a session
// says it is finished (engine/sessionRules.cjs) and sends the session back with what failed.
//
// A check runs without anyone approving it, so a command is one program from a list of test and build tools, with
// plain arguments: nothing that chains, redirects or expands (no & | ; < > ^ % ` $ ( ) and no line breaks), and no
// code on the command line (node -e, python -c). The project's own scripts are run by its sessions anyway.
// No Electron in here.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const CHECK_MAX = 600;
const LINES_MAX = 5;
const RUNNERS = new Set(
  'npm pnpm yarn bun npx node deno tsc eslint vitest jest python python3 py pytest uv poetry pipenv tox ruff mypy cargo go dotnet msbuild make cmake ctest gradle gradlew mvn mvnw ant php composer phpunit ruby bundle rake rspec swift flutter dart mix just task git'.split(' ')
);
const INTERPRETERS = new Set('node deno bun python python3 py ruby php'.split(' '));
const INLINE_CODE = /^(-e|-c|-p|-r|--eval|--print|--require|-)$/;
const UNSAFE = /[&|;<>^%`$(){}!\r\n]/;
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

/** A line's words, with "quoted parts" kept whole. */
function words(line) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}
/** A path inside the project, as written in a check ('' when it leaves the folder or isn't one). */
function inside(rel) {
  const r = String(rel || '').trim().replace(/^"(.*)"$/, '$1');
  if (!r || path.isAbsolute(r) || /^[\\/]|^[a-z]:/i.test(r) || r.split(/[\\/]/).includes('..')) return '';
  return r;
}

/**
 * The check's text as its lines. → { lines: [{ kind: 'command', text } | { kind: 'file', path }], errors: [plain words] }
 */
function parse(text) {
  const lines = [];
  const errors = [];
  const raw = String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s+/, '').trim())
    .filter((l) => l && !l.startsWith('#'));
  for (const l of raw.slice(0, LINES_MAX)) {
    const file = /^file\s*:\s*(.+)$/i.exec(l);
    if (file) {
      const p = inside(file[1]);
      if (p) lines.push({ kind: 'file', path: p });
      else errors.push(`“${clip(l, 80)}”: the file has to be inside the project, written from its folder (for example file: report/Budget.xlsx).`);
      continue;
    }
    if (UNSAFE.test(l)) {
      errors.push(`“${clip(l, 80)}”: a check is one command with plain arguments (no &, |, ;, <, >, %, $ or brackets). Put anything longer in a script of the project and name that.`);
      continue;
    }
    const w = words(l);
    const tool = path
      .basename(String(w[0] || ''))
      .toLowerCase()
      .replace(/\.(exe|cmd|bat|ps1|sh)$/, '');
    if (!RUNNERS.has(tool) || (/[\\/]/.test(w[0]) && !/^\.[\\/]/.test(w[0]))) {
      errors.push(`“${clip(l, 80)}”: a check starts with a test or build tool (npm, node, pytest, cargo, dotnet, make, git…), or is “file: <path>”.`);
      continue;
    }
    if (INTERPRETERS.has(tool) && w.slice(1).some((a) => INLINE_CODE.test(a))) {
      errors.push(`“${clip(l, 80)}”: a check runs a file of the project, not code written on the command line.`);
      continue;
    }
    lines.push({ kind: 'command', text: l });
  }
  if (raw.length > LINES_MAX) errors.push(`A check has at most ${LINES_MAX} lines.`);
  return { lines, errors };
}

/** The check's text, cleaned for keeping. Throws, in plain words, on one that can't be run. '' clears it. */
function clean(text) {
  const t = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!t) return '';
  if (t.length > CHECK_MAX) throw new Error(`The check stays short (at most ${CHECK_MAX} characters): one line a check.`);
  const { lines, errors } = parse(t);
  if (errors.length) throw new Error(errors[0]);
  if (!lines.length) throw new Error('That has no check in it: a test or build command, or “file: <path>”.');
  return lines.map((l) => (l.kind === 'file' ? `file: ${l.path}` : l.text)).join('\n');
}

// ---------- "The file exists and opens" ----------
const ZIP = new Set(['.docx', '.xlsx', '.pptx', '.zip', '.odt', '.ods', '.odp', '.epub']);
const starts = (buf, ...bytes) => bytes.every((b, i) => buf[i] === b);
/** '' when the file is there and opens; else what is wrong, in plain words. */
function fileProblem(folder, rel) {
  const f = path.join(folder, rel);
  let s;
  try {
    s = fs.statSync(f);
  } catch {
    return `${rel} isn’t there.`;
  }
  if (!s.isFile()) return `${rel} isn’t a file.`;
  if (!s.size) return `${rel} is empty.`;
  const ext = path.extname(rel).toLowerCase();
  let head = Buffer.alloc(0);
  try {
    const fd = fs.openSync(f, 'r');
    head = Buffer.alloc(Math.min(8, s.size));
    fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
  } catch (err) {
    return `${rel} can’t be opened: ${String(err.message || err)}`;
  }
  const bad = `${rel} doesn’t open: it isn’t a real ${ext.slice(1)} file.`;
  if (ZIP.has(ext) && !starts(head, 0x50, 0x4b)) return bad;
  if (ext === '.pdf' && !starts(head, 0x25, 0x50, 0x44, 0x46)) return bad;
  if (ext === '.png' && !starts(head, 0x89, 0x50, 0x4e, 0x47)) return bad;
  if ((ext === '.jpg' || ext === '.jpeg') && !starts(head, 0xff, 0xd8)) return bad;
  if (ext === '.json' && s.size <= 20_000_000) {
    try {
      JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      return `${rel} isn’t valid JSON: ${clip(String(err.message || err), 160)}`;
    }
  }
  return '';
}

// ---------- Running ----------
const TAIL = 1500;
/** One command in the folder. → { code (null: didn't finish), out: its last lines, ms } */
function runCommand(folder, text, ms, deps = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let out = '';
    let child;
    const done = (code) => resolve({ code, out: out.slice(-TAIL).trim(), ms: Date.now() - started });
    try {
      // (Through the command shell, as a person would type it: npm and the like are .cmd files on Windows. The text
      // has nothing in it the shell would chain, redirect or expand: parse() refused those.)
      child = (deps.spawn || spawn)(text, { cwd: folder, shell: true, windowsHide: true, env: { ...process.env, CI: process.env.CI || '1' } });
    } catch (err) {
      out = String(err.message || err);
      return done(-1);
    }
    const keep = (d) => {
      out = (out + d).slice(-TAIL * 4);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const t = setTimeout(() => {
      try {
        if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
        else child.kill();
      } catch {}
      done(null);
    }, ms);
    child.on('error', (err) => {
      clearTimeout(t);
      out += String(err.message || err);
      done(-1);
    });
    child.on('close', (code) => {
      clearTimeout(t);
      done(code);
    });
  });
}

/**
 * Run a project's check in its folder, a line at a time, stopping at the first that fails.
 * → { ok, ran: [what ran], failed: the line that failed ('' when none), detail: its last lines or what is wrong,
 *     timedOut: a command didn't finish in time (not a failure: nobody knows), ms }
 */
async function run(folder, text, o = {}) {
  const started = Date.now();
  const limit = Math.max(1000, Number(o.timeoutMs) || 300000);
  const { lines } = parse(text);
  const ran = [];
  for (const l of lines) {
    const left = limit - (Date.now() - started);
    if (left <= 0) return { ok: true, ran, failed: '', detail: '', timedOut: true, ms: Date.now() - started };
    if (l.kind === 'file') {
      ran.push(`file: ${l.path}`);
      const why = fileProblem(folder, l.path);
      if (why) return { ok: false, ran, failed: `file: ${l.path}`, detail: why, timedOut: false, ms: Date.now() - started };
      continue;
    }
    ran.push(l.text);
    const r = await runCommand(folder, l.text, left, o);
    if (r.code === null) return { ok: true, ran, failed: '', detail: '', timedOut: true, ms: Date.now() - started };
    if (r.code !== 0) return { ok: false, ran, failed: l.text, detail: `${l.text} ended with exit code ${r.code}.${r.out ? `\n${r.out}` : ''}`, timedOut: false, ms: Date.now() - started };
  }
  return { ok: true, ran, failed: '', detail: '', timedOut: false, ms: Date.now() - started };
}

module.exports = { parse, clean, run, fileProblem, CHECK_MAX, LINES_MAX, RUNNERS };
