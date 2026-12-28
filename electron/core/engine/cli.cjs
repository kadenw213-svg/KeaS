// Claude Code and Codex sessions: finding the two command-line tools (the copy Kea installed, else the person's own),
// whether they're signed in, and the command lines Kea starts them with. Kea never reads or keeps a key or token: it
// only asks each tool "are you signed in?" (claude auth status, codex login status) and runs it with the person's own
// account and settings. Installing and signing in: install.cjs and setup.cjs. Pure Node apart from the finder, so tests check the command lines.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const exists = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};
const where = (name) => new Promise((resolve) => execFile(process.platform === 'win32' ? 'where.exe' : 'which', [name], { windowsHide: true }, (err, out) => resolve(err ? [] : String(out).split(/\r?\n/).filter(Boolean))));

/**
 * A stand-in for a tool while developing (never in an installed Kea): KEA_SESSIONS_CLAUDE / KEA_SESSIONS_CODEX hold a
 * JSON command, e.g. ["node", "test/sessions/fakeCli.cjs"]. Tests and screenshots use it so no real session starts.
 */
function standIn(name, packaged) {
  if (packaged) return null;
  const v = process.env[name === 'claude' ? 'KEA_SESSIONS_CLAUDE' : 'KEA_SESSIONS_CODEX'];
  if (!v) return null;
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) && a.length ? a.map(String) : null;
  } catch {
    return null;
  }
}

/** Claude Code's program as a command ([file] or a stand-in), or null. */
async function findClaude(packaged = true) {
  const s = standIn('claude', packaged);
  if (s) return s;
  let f = null;
  try {
    f = await require('./claudeCodeEngine.cjs').findClaude();
  } catch {
    // (Outside Electron, in tests: the same places.)
    const home = os.homedir();
    for (const c of [path.join(home, '.local', 'bin', 'claude.exe'), path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'), path.join(home, '.local', 'bin', 'claude')]) if (exists(c)) f = f || c;
  }
  return f ? [f] : null;
}

/**
 * Codex's program, or null. Its real program (codex.exe), not npm's codex.cmd wrapper: a .cmd needs a command shell,
 * and Kea never passes a prompt through one.
 */
async function findCodex(packaged = true) {
  const s = standIn('codex', packaged);
  if (s) return s;
  const own = require('./install.cjs').own('codex');
  if (own) return [own.program];
  const home = os.homedir();
  const npm = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'node_modules', '@openai', 'codex');
  const triples = ['x86_64-pc-windows-msvc', 'aarch64-pc-windows-msvc'];
  // (The program's folder inside the package: `bin` since Codex 0.179, `codex` before.)
  const cands = [
    ...['bin', 'codex'].flatMap((dir) => [
      ...triples.map((t) => path.join(npm, 'node_modules', '@openai', `codex-win32-${t.startsWith('x86') ? 'x64' : 'arm64'}`, 'vendor', t, dir, 'codex.exe')),
      ...triples.map((t) => path.join(npm, 'vendor', t, dir, 'codex.exe'))
    ]),
    path.join(home, '.local', 'bin', 'codex.exe'),
    path.join(home, '.cargo', 'bin', 'codex.exe'),
    path.join(home, '.local', 'bin', 'codex'),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex'
  ];
  for (const c of cands) if (exists(c)) return [c];
  for (const c of await where(process.platform === 'win32' ? 'codex.exe' : 'codex')) if (exists(c)) return [c];
  return null;
}

/** Run a short command (a status check) and collect what it says. */
function runShort(cmd, args, ms = 20000) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(cmd[0], [...cmd.slice(1), ...args], { windowsHide: true, env: process.env });
    } catch (err) {
      return resolve({ code: -1, out: String(err.message) });
    }
    const t = setTimeout(() => child.kill(), ms);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (err) => {
      clearTimeout(t);
      resolve({ code: -1, out: String(err.message) });
    });
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, out });
    });
    child.stdin.end();
  });
}

/** Claude Code's sign-in, from `claude auth status --json` (the account's email and plan; nothing secret). */
function parseClaudeAuth(out) {
  try {
    const j = JSON.parse(String(out).slice(String(out).indexOf('{')));
    return { loggedIn: !!j.loggedIn, account: j.email || '', plan: j.subscriptionType || j.plan || '', method: j.authMethod || '' };
  } catch {
    return { loggedIn: false, account: '', plan: '', method: '' };
  }
}
/** Codex's sign-in, from `codex login status` ("Logged in using ChatGPT" / "Logged in using an API key" / "Not logged in"). */
function parseCodexAuth(code, out) {
  const t = String(out || '');
  if (/not logged in/i.test(t)) return { loggedIn: false, method: '' };
  const m = /logged in using (.+)/i.exec(t);
  return { loggedIn: code === 0 && !!m, method: m ? m[1].trim().replace(/[.\s]+$/, '') : '' };
}

/** What's installed and signed in, with plain words on what's missing. */
async function status(packaged = true) {
  const [claude, codex] = await Promise.all([findClaude(packaged), findCodex(packaged)]);
  const out = { claude: { installed: !!claude, loggedIn: false, version: '', account: '', plan: '', method: '', help: '' }, codex: { installed: !!codex, loggedIn: false, version: '', method: '', help: '' } };
  if (claude) {
    const [v, a] = await Promise.all([runShort(claude, ['--version']), runShort(claude, ['auth', 'status', '--json'])]);
    out.claude.version = (/(\d+\.\d+\.\d+)/.exec(v.out) || [])[1] || '';
    Object.assign(out.claude, parseClaudeAuth(a.out));
  }
  if (codex) {
    const [v, a] = await Promise.all([runShort(codex, ['--version']), runShort(codex, ['login', 'status'])]);
    out.codex.version = (/(\d+\.\d+\.\d+)/.exec(v.out) || [])[1] || '';
    Object.assign(out.codex, parseCodexAuth(a.code, a.out));
  }
  const I = require('./install.cjs');
  out.claude.help = !claude ? I.notSetUp('claude-code') : !out.claude.loggedIn ? I.notSignedIn('claude-code') : '';
  out.codex.help = !codex ? I.notSetUp('codex') : !out.codex.loggedIn ? I.notSignedIn('codex') : '';
  return out;
}

// ---------- Command lines ----------

/** Permission modes a person can pick (Claude Code's own). '' = Claude Code's own settings decide (the default). */
// (Claude Code 2.1 lists acceptEdits, auto, bypassPermissions, manual, dontAsk and plan; leaving the flag out keeps
// whatever the person set as their default.)
const CLAUDE_MODES = ['', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];
const TOOL_RULE = /^[\w.*:-]+(\([^()\n]{0,300}\))?$/;

/**
 * Claude Code in stream-json both ways: messages go in on stdin, events come out on stdout, and permission prompts come
 * to Kea over the same pipe (--permission-prompt-tool stdio) to be answered by the person. The person's own settings,
 * hooks and MCP servers load as usual; Kea adds nothing to them.
 */
function claudeArgs(o = {}) {
  const a = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio'];
  if (o.resume) {
    if (!UUID.test(String(o.resume))) throw new Error('That session id doesn’t look like Claude Code’s.');
    a.push('--resume', String(o.resume));
    if (o.fork) a.push('--fork-session');
  }
  if (o.model) {
    if (!/^[\w.[\]-]{1,80}$/.test(String(o.model))) throw new Error('That model name has characters Claude Code doesn’t use.');
    a.push('--model', String(o.model));
  }
  if (o.mode) {
    if (!CLAUDE_MODES.includes(o.mode)) throw new Error(`Unknown permission mode: ${o.mode}`);
    a.push('--permission-mode', o.mode);
  }
  if (o.maxTurns) a.push('--max-turns', String(Math.max(1, Math.min(1000, Math.round(Number(o.maxTurns)) || 1))));
  if (o.budget) a.push('--max-budget-usd', String(Math.max(0.01, Math.min(1000, Number(o.budget) || 0.01))));
  // (Kea's connections, when the session has any: their server's tools are allowed here because Kea itself asks the
  // person before any that changes or sends: no second prompt from Claude Code.)
  const tools = [...toolList(o.allowedTools), ...(o.mcp ? [`mcp__${KEA_SERVER}`] : [])];
  // (What every session Kea starts is given, sessionRules.cjs: with `folder`, the session's preamble goes before the
  // brief, and the hard rules, the project's check and its progress note go in as settings for this run only.)
  const rules = o.folder ? require('./sessionRules.cjs').forClaude({ folder: o.folder, brief: o.appendSystem, kind: o.kind }) : null;
  // (A project's brief, 2026-12-11: added to Claude Code's own system prompt, never in place of it.)
  if (rules ? rules.appendSystem : o.appendSystem) {
    const b = String(rules ? rules.appendSystem : o.appendSystem);
    if (b.length > 20000) throw new Error('The project brief is too long.');
    a.push('--append-system-prompt', b);
  }
  if (tools.length) a.push('--allowedTools', ...tools);
  const deny = toolList(o.disallowedTools);
  if (deny.length) a.push('--disallowedTools', ...deny);
  // Kea's connections (sessions/live.cjs): one more MCP server beside the person's own, last on the line.
  // ("Only Kea's connections": the person's own and their plugins' MCP servers stay off for this session, so a plugin
  // that brings its own copy of a service uses Kea's instead. Claude Code's --strict-mcp-config.)
  if (o.mcp && o.onlyKea) a.push('--strict-mcp-config');
  // (A project's own tools, Kea's "kea_project" server, 2026-12-11: beside the connections in the same config. Its
  // tools aren't pre-allowed: Claude Code asks, unless the project is trusted for normal work (trust.cjs).)
  if (o.mcp || o.project) a.push('--mcp-config', mergeConfig(o.mcp, o.project));
  if (rules && rules.settings) a.push('--settings', JSON.stringify(rules.settings));
  return a;
}
/** The name Kea's connections have in a session (its tools are mcp__kea_connections__…). */
const KEA_SERVER = 'kea_connections';
/** The --mcp-config for a session's connections: Kea's local address and the session's one-time token, nothing else. */
function connectorsConfig(conn) {
  return JSON.stringify({ mcpServers: { [KEA_SERVER]: { type: 'http', url: conn.url, headers: { Authorization: `Bearer ${conn.token}` } } } });
}
/** Kea's project server's name in a session (its tools are mcp__kea_project__…). */
const PROJECT_SERVER = 'kea_project';
/** The --mcp-config for a project's tools: Kea's local address and the session's one-time token. */
function projectConfig(conn) {
  return JSON.stringify({ mcpServers: { [PROJECT_SERVER]: { type: 'http', url: conn.url, headers: { Authorization: `Bearer ${conn.token}` } } } });
}
/** The connections' config and the project's, as one --mcp-config. */
function mergeConfig(a, b) {
  if (!b) return String(a);
  if (!a) return String(b);
  const x = JSON.parse(String(a));
  const y = JSON.parse(String(b));
  return JSON.stringify({ mcpServers: { ...(x.mcpServers || {}), ...(y.mcpServers || {}) } });
}
/** An allow-list of Kea connections (as an AI step's "Outside tools it may use"), cleaned. */
function connectorRefs(v) {
  return [...new Set((Array.isArray(v) ? v : []).map(String).filter((r) => /^(mcp|api):.{1,1000}#[^#]{1,200}$/.test(r)))].slice(0, 200);
}
/** A tools list ("Read, Edit, Bash(npm test:*)") as Claude Code's rules; anything that isn't one is refused. */
function toolList(v) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/,(?![^()]*\))/))
    .map((x) => String(x).trim())
    .filter(Boolean);
  for (const t of list) if (!TOOL_RULE.test(t)) throw new Error(`“${t}” isn’t a tool name Claude Code knows (for example Read, Edit, Bash(npm test:*)).`);
  return list;
}

const CODEX_SANDBOX = ['read-only', 'workspace-write', 'danger-full-access'];
/**
 * Codex runs headless with `codex exec --json` (it has no way to ask the person mid-run from Kea: its sandbox decides
 * what it may do). The prompt goes on stdin ("-"), never on a command line. Continuing: `codex exec … resume <id> -`.
 */
function codexArgs(o = {}) {
  const a = ['exec', '--json', '--skip-git-repo-check'];
  if (o.model) {
    if (!/^[\w.:-]{1,80}$/.test(String(o.model))) throw new Error('That model name has characters Codex doesn’t use.');
    a.push('--model', String(o.model));
  }
  if (o.sandbox) {
    if (!CODEX_SANDBOX.includes(o.sandbox)) throw new Error(`Unknown Codex sandbox: ${o.sandbox}`);
    a.push('--sandbox', o.sandbox);
  }
  // (The same words a Claude Code session gets, sessionRules.cjs, as developer instructions for this run only: Codex
  // has no flag for them, and nothing is written to the person's folder or their Codex settings.)
  const told = o.folder ? require('./sessionRules.cjs').forCodex({ folder: o.folder, brief: o.brief, kind: o.kind }).instructions : '';
  if (told) a.push('-c', `developer_instructions=${JSON.stringify(told)}`);
  if (o.resume) {
    if (!UUID.test(String(o.resume))) throw new Error('That session id doesn’t look like Codex’s.');
    a.push('resume', String(o.resume));
  }
  a.push('-');
  return a;
}

/** The command that opens a terminal in a folder with the session continuing (Windows Terminal, else a console). */
function terminalCommand(cli, id, folder) {
  if (!UUID.test(String(id || ''))) throw new Error('That session id doesn’t look right.');
  const run = cli === 'codex' ? `codex resume ${id}` : `claude --resume ${id}`;
  return { run, folder };
}

module.exports = { connectorsConfig, projectConfig, mergeConfig, PROJECT_SERVER, connectorRefs, KEA_SERVER, findClaude, findCodex, status, parseClaudeAuth, parseCodexAuth, claudeArgs, codexArgs, toolList, terminalCommand, CLAUDE_MODES, CODEX_SANDBOX, UUID, runShort };
