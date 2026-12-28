// The Claude Code engine: a conversation turn on the person's own Claude plan (Pro / Max) runs Claude Code (the
// official app, signed in with their Claude account) in the background, from the main process. Claude Code runs the
// loop; Kea's tools reach it over a private connection to the one tool server (core/tools/server.cjs openRun), with
// the scope of its chat. Its tool search is on, so it loads a tool's definition only when it needs it. Its own file
// tools and shell work only in the chat's folder; what they and the person's connectors may do is the gate's to say
// (core/tools/gate.cjs, through Kea's permission tool). The window is sent normalised events, the same for every
// engine (adapter.cjs; docs/contracts/stage2.md section 6); what a run used is recorded here.
// Claude Code reports the plan's 5-hour and weekly usage with every reply; the latest is kept for the usage bars.
const { app, ipcMain } = require('electron');
// Developer aid (development copies only): KEA_PLAN_LOG=file keeps the raw Claude events of each run.
const PLAN_LOG = app.isPackaged ? '' : process.env.KEA_PLAN_LOG || '';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const claudeCode = require('./claudeCode.cjs');
const control = require('../tools/server.cjs');
const { handleApp } = require('../ipc/ipcGuard.cjs');
const { createPool } = require('./planWarm.cjs');
const claudeChrome = require('../connect/claudeChrome.cjs');
const sessionRules = require('./sessionRules.cjs');

const running = new Map(); // run id -> child process
const cancelled = new Set(); // Stop pressed before Claude Code had started
const sends = new Map(); // run id -> give a working run another message (a chat's run: followUps)
// How long Claude Code has, after an answer, to start on a message it hasn't answered yet.
const FOLLOW_GRACE_MS = Number(process.env.KEA_FOLLOW_GRACE_MS) || 3000;
// The person's own connectors join Claude Code a moment after it starts (about a second for claude.ai's). A message
// that reached it before then was answered without them: in a chat carried on, Claude was told they had
// disconnected and said so. So a run that expects connectors holds its first message until they are in, this long
// at most (from the start of the program), and for less when Claude Code doesn't answer the question at all.
const CONNECTOR_WAIT_MS = Number(process.env.KEA_CONNECTOR_WAIT_MS) || 2500;
const CONNECTOR_POLL_MS = 150;
const CONNECTOR_SILENT_MS = 1500;
// (The first run on this PC: nobody knows yet whether there are connectors. Claude Code lists them, still joining,
// about 0.7 s after it starts; with none listed by now, there are none.)
const CONNECTOR_FIRST_MS = Number(process.env.KEA_CONNECTOR_FIRST_MS) || 1000;
// The plan, never an API key: if the student has one in their environment, Claude Code would bill it instead.
const planEnv = () => {
  // (A class lookup waits a few minutes for Kea to read the class site; a question in the chat, ask_person, waits up
  // to 25 minutes for the person's answer.)
  // (Tool search on: Claude Code keeps Kea's tool definitions out of the prompt until it looks one up.)
  const env = { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'kea', ENABLE_TOOL_SEARCH: 'true', MCP_TOOL_TIMEOUT: '1560000' };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  // (A copy of Claude Code that Kea installed: Kea updates it, and its usage reporting is off.)
  return { ...env, ...require('./install.cjs').ownEnv('claude-code') };
};

/**
 * The system prompt's flags. A long one (the pipeline builder's guide: about 40,000 characters) goes in a file: Windows
 * refuses a command line over 32,767 characters (audit 2026-12-13: the builder couldn't start on the plan). The file is
 * named by its content, so a warm session and the next message share it.
 */
function systemArgs(system, flag = '--system-prompt') {
  const text = String(system || '');
  if (text.length < 8000) return [flag, text];
  const dir = path.join(os.tmpdir(), 'kea-plan-system');
  const file = path.join(dir, `${crypto.createHash('sha256').update(text).digest('hex').slice(0, 24)}.md`);
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, text);
    }
    return [`${flag}-file`, file];
  } catch {
    return [flag, text.slice(0, 24000)];
  }
}

/**
 * The folder a chat works in (`spec.cwd`), or '' when it has none: a whole path to a folder that exists and isn't a
 * drive's top or Windows' own folder.
 */
function workspaceOf(req) {
  const d = String((req && req.cwd) || '');
  if (!d || !path.isAbsolute(d)) return '';
  const full = path.resolve(d);
  if (path.parse(full).root.toLowerCase() === `${full.toLowerCase()}${path.sep}` || path.parse(full).root.toLowerCase() === full.toLowerCase()) return '';
  if (process.env.SystemRoot && full.toLowerCase().startsWith(path.resolve(process.env.SystemRoot).toLowerCase())) return '';
  try {
    return fs.statSync(full).isDirectory() ? full : '';
  } catch {
    return '';
  }
}

/** Whether a run uses the person's own connectors in Claude Code: never a run without Kea's tools or with only its own. */
const connectorsFor = (spec, on = true) => (spec && typeof spec.connectors === 'boolean' ? spec.connectors : on && (spec?.tools || 'all') === 'all');

/**
 * The claude command line for one turn (pure, for tests). `mcp`: Kea's private MCP config (JSON text).
 * `connectors`: whether the person's own MCP servers and claude.ai connectors load beside Kea's.
 * `chrome`: whether the run may use the person's own Chrome through the Claude in Chrome extension
 * (connect/claudeChrome.cjs): its tools load, and every one of them is asked of Kea's permission tool.
 * `call`: a voice call (core/voice/call.cjs) instead of a turn: Claude Code's own screen in a terminal nobody sees,
 * opened with `/voice call`, with the same tools, folder and instructions. What differs: no stream-json; Kea's
 * instructions are added to Claude Code's own (its call needs those); and what isn't allowed is asked on that screen,
 * which the call hands to the person (Claude Code takes a permission tool only with -p).
 */
function planArgs(spec, mcp, connectors = false, chrome = false, call = false) {
  const ws = workspaceOf(spec);
  const web = spec.web === 'search' ? 'WebSearch' : spec.web ? 'WebSearch,WebFetch' : '';
  // In a folder, Claude Code's own file tools and shell, like a coding session: --restricted keeps the file tools
  // inside the folder and lets nothing but Kea's permission tool approve the rest. (ToolSearch: its tool search,
  // which finds Kea's tools and the connectors'. A run with neither, a pipeline step's one question, has no use for it.)
  const search = spec.tools !== 'none' || connectors;
  const tools = [...(search ? ['ToolSearch'] : []), ...(ws ? ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'] : []), ...(web ? [web] : [])].join(',');
  const allowed = ['mcp__kea', ...(web ? [web] : []), ...(ws ? ['Read', 'Glob', 'Grep'] : [])].join(',');
  // With a folder or the person's connectors, whatever isn't allowed above is asked through Kea's permission tool:
  // the gate answers (files in the folder and commands there: yes; a connector that only reads or makes a draft: yes;
  // one that sends, posts, deletes or pays: the person is asked in the chat). Otherwise nothing else may run at all.
  const asks = !!ws || connectors || chrome;
  // (In a project's folder, the project's lines come after Kea's own: sessionRules.cjs. A chat's turn has them from
  // the adapter already; a call starts here, so they are added here too, once.)
  const own = sessionRules.folderOf(spec) && !sessionRules.off() ? sessionRules.engineSystem(spec.system, ws) : spec.system;
  const system = chrome ? `${String(own || '')}\n\n${claudeChrome.SYSTEM}` : own;
  const args = [
    // (The command that opens the call comes before every option: after one it would be read as that option's value.)
    ...(call ? ['/voice call'] : ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']),
    '--mcp-config', mcp,
    // (Connectors off: only Kea's server; none of the person's own.)
    ...(connectors ? [] : ['--strict-mcp-config']),
    '--tools', tools,
    '--allowedTools', allowed,
    ...(ws ? ['--restricted'] : []),
    ...(call ? ['--permission-mode', ws ? 'acceptEdits' : 'default'] : asks ? ['--permission-mode', ws ? 'acceptEdits' : 'default', '--permission-prompt-tool', `mcp__kea__${control.PERMISSION_TOOL}`] : ['--permission-mode', 'dontAsk']),
    // (None of the person's own Claude Code settings or hooks: the run's folder has none of its own either.)
    '--setting-sources', 'project',
    // (The gate rule goes on every run, so Chrome's tools are asked of Kea even if the person's Claude Code turns them on by itself.)
    ...(chrome ? claudeChrome.ARGS : claudeChrome.GATE),
    ...systemArgs(system, call ? '--append-system-prompt' : '--system-prompt')
  ];
  if (spec.model) args.push('--model', String(spec.model));
  if (spec.effort) args.push('--effort', String(spec.effort));
  // (In a folder: the hard rules and the project's check, in the one --settings Claude Code reads. sessionRules.cjs.)
  if (ws) sessionRules.mergeSettings(args, sessionRules.engineSettings(spec, ws));
  if (spec.resume) args.push('--resume', String(spec.resume));
  // (A document copied with Save as carries on its original's conversation in a session of its own: docChats.cjs.)
  if (spec.resume && spec.fork) args.push('--fork-session');
  // (A call's session has an id Kea chose, so what was said can be read from Claude Code's record of it afterwards.)
  if (call && spec.session) args.push('--session-id', String(spec.session));
  return args;
}
/** The scope of Kea's tools a run gets (docs/contracts/stage2.md): all of its chat's, only its chat's own, or none. */
const scopeOf = (spec) => ((spec.tools || 'all') === 'none' ? { none: true } : { tab: String(spec.chat || ''), ...(spec.tools === 'own' ? { only: true } : {}) });
const usageFile = () => path.join(app.getPath('userData'), 'plan-usage.json');
// An empty folder to run in, so no project's CLAUDE.md or settings are picked up.
const workDir = () => {
  const d = path.join(app.getPath('userData'), 'claude-tab');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

// ---------- Ready in the background (planWarm.cjs; Settings → AI → Advanced, "Keep your Claude plan ready") ----------
const settings = () => require('../settings.cjs');
/** On unless the person turned it off; never in a worker copy (someone else's job, not the person's own requests). */
const warmOn = () => !process.env.KEA_WORKER_JOB && settings().get('assistant.planWarm', true) !== false;
let pool = null;
const warmPool = () =>
  pool ||
  (pool = createPool({
    launch: launchSpare,
    idleMs: () => Math.min(60, Math.max(1, Number(settings().get('assistant.planWarmMinutes', 5)) || 5)) * 60000,
    max: () => Math.min(4, Math.max(1, Number(settings().get('assistant.planWarmCount', 2)) || 2)),
    maxAgeMs: 20 * 60000,
  }));
/**
 * Which kind of ready spare can answer this run, or null (it runs the usual way): a one-off of Kea's own with no
 * conversation to continue, none of Kea's tools, none of the person's connectors and no folder (a pipeline step's
 * question). The kind is everything its command line holds, so a spare only ever gets a run it was started for.
 */
function warmKind(spec, claude) {
  if (!warmOn() || !spec || spec.tools !== 'none' || spec.connectors === true || spec.resume || spec.cwd || !claude) return null;
  return crypto.createHash('sha256').update(JSON.stringify([claude, planArgs(spareReq(spec), '')])).digest('hex').slice(0, 16);
}
/** The parts of a request a spare is started with (planArgs reads nothing else of it). */
const spareReq = (spec) => ({ system: spec.system, model: spec.model, effort: spec.effort, web: spec.web, tools: 'none' });
/** Start a spare: Claude Code with the request's settings and its own (toolless) Kea connection, waiting for a message. */
async function launchSpare(key, spec) {
  const conn = await control.openRun({ scope: { none: true } });
  const mcp = JSON.stringify({ mcpServers: { kea: { type: 'http', url: conn.url, headers: { Authorization: `Bearer ${conn.token}` } } } });
  const [cmd, ...pre] = Array.isArray(spec.claude) ? spec.claude : [spec.claude];
  let child;
  try {
    child = spawn(cmd, [...pre, ...planArgs(spec.req, mcp, false)], { cwd: workDir(), windowsHide: true, env: { ...planEnv(), ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } });
  } catch {
    conn.close();
    return null;
  }
  child.stdin.on('error', () => {});
  child.on('error', () => {});
  let exited = false;
  const exits = [];
  child.on('close', () => {
    exited = true;
    conn.close();
    for (const f of exits) f();
  });
  return { child, alive: () => !exited && child.exitCode === null && !child.killed, kill: () => child.kill(), onExit: (f) => exits.push(f) };
}

async function findClaude() {
  if (process.platform === 'win32') return claudeCode.findClaude();
  const home = os.homedir();
  for (const f of [path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']) if (fs.existsSync(f)) return f;
  return null;
}

let lastUsage = null;
function readUsage() {
  if (lastUsage) return lastUsage;
  try {
    lastUsage = JSON.parse(fs.readFileSync(usageFile(), 'utf8'));
  } catch {}
  return lastUsage;
}
/** Keep the plan's latest usage (from Claude Code's rate_limit_event) and tell the window. */
function noteUsage(info, send) {
  const w = info && info.unifiedWindows;
  if (!w) return;
  const pick = (x) => (x ? { used: Number(x.utilization) || 0, resetsAt: x.resetsAt ? x.resetsAt * 1000 : null, status: x.status || '' } : null);
  lastUsage = { fiveHour: pick(w.five_hour), week: pick(w.seven_day), status: info.status || '', at: Date.now() };
  try {
    fs.writeFileSync(usageFile(), JSON.stringify(lastUsage));
  } catch {}
  send('assistant:plan-usage', lastUsage);
}

/** What went wrong, from Claude Code's output, in words the student can act on. */
function explain(text) {
  const t = String(text || '');
  if (/not logged in|please run .*login|invalid api key|authentication|oauth token/i.test(t)) return require('./install.cjs').notSignedIn('claude-code');
  if (/usage limit|rate limit|limit reached|hit your [a-z0-9 -]*limit|resets/i.test(t)) return `You’ve reached your Claude plan’s usage limit. ${limitReset(t)}`;
  return t.trim().slice(0, 400) || 'Claude Code stopped without answering.';
}
/**
 * When the plan's limit resets, in words: the time Claude Code named ("resets 3:20pm"), else the reset of the window
 * its last reading shows as full, else what it said (or "soon").
 */
function limitReset(t) {
  const { NAMES_RESET, resetTime } = require('./runStops.cjs');
  const time = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  // (resetTime adds a few minutes' grace for carrying on; the person is told the time itself.)
  if (NAMES_RESET.test(t)) return `It resets about ${time(resetTime(t).getTime() - 3 * 60000)}.`;
  const full = [lastUsage && lastUsage.fiveHour, lastUsage && lastUsage.week].filter((w) => w && w.resetsAt > Date.now() && (w.used >= 0.99 || /reject|exceed/i.test(w.status || ''))).sort((a, b) => b.resetsAt - a.resetsAt)[0];
  if (full) return `It resets about ${full.resetsAt - Date.now() > 20 * 3600000 ? `${new Date(full.resetsAt).toLocaleDateString('en-US', { weekday: 'long' })} at ` : ''}${time(full.resetsAt)}.`;
  const said = t.match(/resets?[^.\n]*/i)?.[0];
  return said ? `It ${said.replace(/^resets?/i, 'resets')}.` : 'It resets soon.';
}

/** What kind of failure a run's error text is (never the text itself): limit, signed_out or failed. */
function errorKind(text) {
  const { LIMIT, SIGNED_OUT } = require('./claudeRoute.cjs');
  const t = String(text || '');
  return LIMIT.test(t) ? 'limit' : SIGNED_OUT.test(t) ? 'signed_out' : 'failed';
}
/** The labels a run's usage is recorded under: spec.tags = { feature, call: { feature, reason, conv, start, kind, shape } }. */
const tagsOf = (spec) => {
  const t = spec && spec.tags && typeof spec.tags === 'object' ? spec.tags : {};
  const chat = String(spec?.chat || '');
  const call = t.call && typeof t.call === 'object' ? t.call : {};
  const label = typeof call.feature === 'string' ? call.feature.replace(/[^\w .:/+#-]/g, '').slice(0, 60) : '';
  return { feature: typeof t.feature === 'string' && t.feature ? t.feature.slice(0, 80) : chat.startsWith('grade:') ? 'grade' : 'assistant', call: { ...call, feature: label || (chat.startsWith('grade:') ? 'grade:estimate' : chat.startsWith('pipeline:') ? 'pipeline' : 'sidebar:chat'), kind: call.kind || (chat.startsWith('grade:') ? 'other' : 'panel') } };
};
/** A run with no result (stopped, crashed, not signed in): one per-call row with its kind, no words from it. */
function failedCall(spec, { stopped, text, ms }) {
  try {
    const { call } = tagsOf(spec);
    require('../governor/usageTally.cjs').addCall({ route: 'plan', engine: 'claude-code', kind: call.kind, feature: call.feature, model: spec?.model, ms, stop: stopped ? 'stopped' : `error:${errorKind(text)}`, effort: spec?.effort });
  } catch {}
}

// ---------- Claude Code's stream, as the events every engine sends (pure, for tests) ----------
const used = (u) => ({ input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0, cached: u.cache_read_input_tokens || 0 });
const resultOf = (c) => {
  if (typeof c === 'string') return { text: c };
  const parts = Array.isArray(c) ? c : [];
  const img = parts.find((p) => p && p.type === 'image' && p.source && p.source.data);
  return { text: parts.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n'), ...(img ? { image: `data:${img.source.media_type || 'image/png'};base64,${img.source.data}` } : {}) };
};
/** A new run's state for eventsOf. */
const newState = () => ({ msg: '', block: 0, streamed: new Set(), counted: new Set(), tools: new Map(), names: [], soFar: { input: 0, output: 0, cached: 0 } });
/**
 * One line of Claude Code's stream-json → the events the window is sent (docs/contracts/stage2.md section 6).
 * `label(name)`: a connector tool's name as the person knows it.
 */
function eventsOf(st, ev, label = (n) => n) {
  const out = [];
  if (!ev || typeof ev !== 'object') return out;
  if (ev.type === 'system' && ev.subtype === 'init') out.push({ type: 'started', engine: 'claude-code', session: ev.session_id || null });
  else if (ev.type === 'stream_event') {
    const e = ev.event || {};
    if (e.type === 'message_start') {
      st.msg = (e.message && e.message.id) || '';
      st.block = 0;
    } else if (e.type === 'content_block_start') st.block = Number.isFinite(Number(e.index)) ? Number(e.index) : st.block + 1;
    else if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta') {
      st.streamed.add(st.msg);
      out.push({ type: 'text', id: `${st.msg}:${st.block}`, delta: e.delta.text });
    } else if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'thinking_delta') {
      st.streamed.add(st.msg);
      out.push({ type: 'thinking', id: `${st.msg}:${st.block}`, delta: e.delta.thinking });
    }
  } else if (ev.type === 'assistant') {
    const m = ev.message || {};
    // (One event per content block, each with the same id and usage.)
    if (m.id && m.usage && !ev.parent_tool_use_id && !st.counted.has(m.id)) {
      st.counted.add(m.id);
      const n = used(m.usage);
      st.soFar.input += n.input;
      st.soFar.output += n.output;
      st.soFar.cached += n.cached;
      out.push({ type: 'usage', id: m.id, ...n, context: n.input + n.cached + n.output });
    }
    for (const b of m.content || []) {
      if (b.type === 'tool_use') {
        if (st.tools.has(b.id)) continue;
        const own = !String(b.name).startsWith('mcp__kea__');
        const name = String(b.name).replace(/^mcp__kea__/, '');
        st.tools.set(b.id, name);
        st.names.push(name);
        // (`sub`: a step of one of Claude Code's own sub-agents, with the call that started it. The job's own
        // conversation is still waiting for that call: it is no place to pause.)
        out.push({ type: 'tool', id: b.id, name, title: label(name), input: b.input || {}, own, ...(ev.parent_tool_use_id ? { sub: String(ev.parent_tool_use_id) } : {}) });
      } else if (!st.streamed.has(m.id)) {
        // Not streamed (an older Claude Code): the finished blocks.
        if (b.type === 'text' && b.text) out.push({ type: 'message', id: m.id, text: b.text });
        else if (b.type === 'thinking' && b.thinking) out.push({ type: 'message', id: m.id, thinking: b.thinking });
      }
    }
  } else if (ev.type === 'user') {
    for (const b of (ev.message && ev.message.content) || []) {
      if (!b || b.type !== 'tool_result' || !st.tools.has(b.tool_use_id)) continue;
      const r = resultOf(b.content);
      out.push({ type: 'tool-result', id: b.tool_use_id, ok: !b.is_error, text: r.text.length > 2000 ? `${r.text.slice(0, 2000)}…` : r.text, ...(r.image ? { image: r.image } : {}), ...(ev.parent_tool_use_id ? { sub: String(ev.parent_tool_use_id) } : {}) });
    }
  } else if (ev.type === 'result' && ev.usage) {
    out.push({ type: 'done', usage: used(ev.usage), turns: ev.num_turns || 1, steps: st.names.length });
  }
  return out;
}

const capabilities = { followUps: true, toolSearch: true, streamsText: true, subAgents: true, ownFileTools: true, usageWindows: true, perRunMcp: true, asksThroughKea: true, vision: true };

let getWindow = () => null;
const send = (channel, payload) => {
  const w = getWindow();
  if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
};

/**
 * Read the plan's usage windows now, without a conversation: the smallest possible message (a few tokens on Haiku,
 * counted under "plan:usage-check"). For the usage bars, and for the governor while background work depends on the
 * reading (governor.cjs keepFresh). One at a time. → the reading, or the last one.
 */
let refreshing = null;
function refreshUsage() {
  return (refreshing ||= askUsage().finally(() => (refreshing = null)));
}
async function askUsage() {
  const claude = await findClaude();
  if (!claude) return readUsage();
  await new Promise((resolve) => {
    const child = spawn(claude, ['-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--tools', '', '--model', 'haiku', '--no-session-persistence', '--setting-sources', 'project', '--system-prompt', 'Reply with one character.'], { cwd: workDir(), windowsHide: true, env: planEnv() });
    const timer = setTimeout(() => child.kill(), 60000);
    child.on('close', () => clearTimeout(timer));
    child.stdin.on('error', () => {});
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        try {
          const ev = JSON.parse(buf.slice(0, i));
          if (ev.type === 'rate_limit_event') noteUsage(ev.rate_limit_info, send);
          // (Kea 0.126: this small check is counted too.)
          if (ev.type === 'result') require('../governor/usageTally.cjs').recordResult('assistant.planUsageCheck', ev, [], 'claude-haiku-5-5', { kind: 'other', feature: 'plan:usage-check' });
        } catch {}
        buf = buf.slice(i + 1);
      }
    });
    child.on('close', resolve);
    child.on('error', resolve);
    child.stdin.end('.');
  });
  return readUsage();
}

function register(o) {
  getWindow = (o && o.getWindow) || getWindow;

  handleApp(ipcMain, 'assistant:plan-status', async () => {
    const claude = await findClaude();
    const account = claude ? await claudeCode.claudeAccount(claude) : { loggedIn: false };
    return { installed: !!claude, loggedIn: !!account.loggedIn, email: account.email || '', plan: account.plan || '', method: account.method || '' };
  });
  handleApp(ipcMain, 'assistant:plan-usage-get', () => readUsage());
  // The person's own connectors, for Settings → AI (names, where they're from, on or off; nothing else).
  handleApp(ipcMain, 'assistant:connectors', () => require('../connect/claudeConnectors.cjs').list());

  handleApp(ipcMain, 'assistant:plan-usage-refresh', () => refreshUsage());

  app.on('before-quit', () => {
    for (const c of running.values()) c.kill();
    if (pool) pool.stop();
  });
  // Turned off in Settings: the ready ones close at once; back on: they start again with the next request.
  try {
    settings().onChange((v) => {
      if (!pool) return;
      if (v['assistant.planWarm'] === false) pool.stop();
      else pool.start();
    });
  } catch {}
}

/**
 * One turn: run `spec` (docs/contracts/stage2.md section 6) and resolve with its Outcome when Claude is done.
 * `emit(ev)`: each normalised event. `id`: the run's id (stop(id) stops it).
 */
async function start(id, spec, emit = () => {}) {
  cancelled.delete(id);
  // (Your own Claude plan can be switched off from the Kea account server if Anthropic's policy changes: ownAi.cjs
  // claudePlanAllowed. Open for now.)
  const gate = require('./ownAi.cjs').planOffWords();
  if (gate) return { error: gate, errorKind: 'failed' };
  const claude = await findClaude();
  if (!claude) return { error: require('./install.cjs').notSetUp('claude-code'), errorKind: 'signed_out' };
  const connectors = require('../connect/claudeConnectors.cjs');
  // A one-off question of Kea's own may start on a ready spare (planWarm.cjs): about a second sooner, the same
  // tokens. It's done when the answer is in, not when Claude Code has exited (half a second more). Afterwards the next
  // spare of its kind is started only when the run says another of its kind is likely soon (`warmNext`: more
  // calls of that kind are ahead in work the person started; never on a schedule or other trigger). Anything wrong with the spare: the usual way below.
  const warmKey = warmKind(spec, claude);
  const primeNext = () => {
    if (warmKey && spec.warmNext === true) void warmPool().prime(warmKey, { claude, req: spareReq(spec) }).catch(() => {});
  };
  if (warmKey) {
    const spare = warmPool().take(warmKey);
    if (spare) {
      if (cancelled.delete(id)) {
        spare.kill();
        return { session: null, stopped: true };
      }
      const r = await runChild(id, spec, spare.child, emit, { started: Date.now(), atResult: true, spare: true, connectors, args: ['(a ready spare)'], cleanup: () => {} });
      if (!r.retry) {
        primeNext();
        return r;
      }
    }
  }
  // (The person's own connectors, Settings → AI → Advanced: claudeConnectors.cjs.)
  const withConnectors = connectorsFor(spec, connectors.enabled());
  // (Their own Chrome, through the Claude in Chrome extension: off unless they turned it on. claudeChrome.cjs.)
  const withChrome = claudeChrome.usesChrome(spec, claudeChrome.enabled());
  const cwd = workspaceOf(spec);
  let conn;
  try {
    conn = await control.openRun({ scope: scopeOf(spec), chat: String(spec.chat || ''), mode: 'full', permission: cwd || withConnectors || withChrome ? { cwd, off: withConnectors ? connectors.off() : [], rules: withConnectors ? connectors.userRules() : { allow: [], deny: [] } } : null });
  } catch (err) {
    return { error: String(err.message || err), errorKind: 'failed' };
  }
  const mcp = JSON.stringify({ mcpServers: { kea: { type: 'http', url: conn.url, headers: { Authorization: `Bearer ${conn.token}` } } } });
  const args = planArgs(spec, mcp, withConnectors, withChrome);
  if (cancelled.delete(id)) {
    conn.close();
    return { session: spec.resume || null, stopped: true };
  }
  const started = Date.now();
  let child;
  try {
    const [cmd, ...pre] = Array.isArray(claude) ? claude : [claude]; // (a stand-in under test)
    // (Connectors off: claude.ai connectors stay out too.)
    child = spawn(cmd, [...pre, ...args], { cwd: cwd || workDir(), windowsHide: true, env: withConnectors ? planEnv() : { ...planEnv(), ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } });
  } catch (err) {
    conn.close();
    return { error: `Claude Code couldn’t start: ${err.message}`, errorKind: 'failed' };
  }
  const r = await runChild(id, spec, child, emit, { started, atResult: !!warmKey, connectors, withConnectors, waitConnectors: withConnectors ? connectors.expected() || 'unknown' : null, args, cleanup: () => conn.close() });
  primeNext();
  return r;
}

/**
 * Run one message on a started Claude Code (a new one, or a ready spare) and resolve with the Outcome. `atResult`:
 * done as soon as the answer is in (its exit only cleans up). `spare`: a spare that exits without having started on
 * the message resolves { retry: true }, for the usual way.
 */
function runChild(id, spec, child, emit, o) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (v.stopped) emit({ type: 'stopped' });
      else if (v.error) emit({ type: 'error', kind: v.errorKind || 'failed', message: v.error });
      resolve(v);
    };
    running.set(id, child);
    child.stdin.on('error', () => {}); // it may exit before reading a big message (not signed in, bad flag)
    const st = newState();
    let session = spec.resume || null;
    let buf = '';
    let errText = '';
    let result = null;
    const total = { input: 0, output: 0, cached: 0, cacheWrite: 0, turns: 0 }; // (a run that took more messages has a result for each)
    // A chat's run can take more messages while it works (`followUps`): its input stays open until every message
    // has its answer. Claude Code may answer two messages in one turn (the second read between steps), so after an
    // answer with a message still unanswered it gets a moment to start on it, and is closed if it doesn't.
    const follow = spec.followUps === true && !o.atResult;
    let unanswered = 1;
    let grace = null;
    const closeInput = () => {
      clearTimeout(grace);
      sends.delete(id);
      try {
        child.stdin.end();
      } catch {}
    };
    // (While the first message is held for the connectors, a message sent meanwhile waits behind it.)
    let held = null;
    if (follow)
      sends.set(id, (content) => {
        if (done || child.killedByUser || child.stdin.destroyed || child.stdin.writableEnded) return false;
        clearTimeout(grace);
        grace = null;
        unanswered++;
        const more = `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
        if (held) return held.push(more), true;
        try {
          child.stdin.write(more);
        } catch {
          return false;
        }
        return true;
      });
    // Claude Code's answer to "which MCP servers do you have" (a control request: no model call, nothing used).
    let onServers = null;
    let asked = 0;
    const askServers = () => {
      try {
        child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: `kea-mcp-${++asked}`, request: { subtype: 'mcp_status' } })}\n`);
        return true;
      } catch {
        return false;
      }
    };
    let began = false; // (anything past its start-up: the message reached it)
    let said = ''; // the last thing Claude itself said (not a helper agent of its own)
    const line = (l) => {
      if (!l.trim()) return;
      let ev;
      try {
        ev = JSON.parse(l);
      } catch {
        return;
      }
      if (ev.type === 'control_response') {
        const list = ev.response && ev.response.response && ev.response.response.mcpServers;
        if (onServers) onServers(Array.isArray(list) ? list : null);
        return;
      }
      if (PLAN_LOG) fs.appendFileSync(PLAN_LOG, `${l}\n`); // developer aid
      if (ev.session_id) session = ev.session_id;
      if (ev.type !== 'system') began = true;
      if (ev.type === 'assistant' && !ev.parent_tool_use_id) for (const b of (ev.message && ev.message.content) || []) if (b.type === 'text' && b.text) said = b.text;
      if (ev.type === 'system' && ev.subtype === 'init') o.connectors.noteInit(ev);
      if (ev.type === 'rate_limit_event') {
        noteUsage(ev.rate_limit_info, send);
        if (lastUsage) emit({ type: 'limits', fiveHour: lastUsage.fiveHour, week: lastUsage.week });
        return;
      }
      if (grace && ev.type !== 'result' && ev.type !== 'system') {
        clearTimeout(grace); // it started on the next message
        grace = null;
      }
      if (ev.type === 'result') {
        result = ev;
        const u = ev.usage ? used(ev.usage) : { input: 0, output: 0, cached: 0 };
        total.input += u.input;
        total.output += u.output;
        total.cached += u.cached;
        total.cacheWrite += (ev.usage && ev.usage.cache_creation_input_tokens) || 0;
        total.turns += ev.num_turns || 1;
        // (A run that didn't wait for connectors asks once which there are, so the next run knows to wait: by now
        // they are in. Only while its input is open.)
        if (follow && o.withConnectors && !asked && !child.stdin.writableEnded) {
          onServers = (list) => {
            onServers = null;
            if (list) o.connectors.noteServers(list);
          };
          askServers();
        }
        if (follow) {
          unanswered = Math.max(0, unanswered - 1);
          // (Claude Code says with each answer how many of the person's messages still wait for a turn of their own
          // (queued_turn_count). None: a message sent meanwhile was read into this answer, so nothing more is
          // coming and the run ends now, not after the wait. An older Claude Code doesn't say: the wait decides.)
          const queued = Number.isInteger(ev.queued_turn_count) ? ev.queued_turn_count : null;
          if (!unanswered || queued === 0) closeInput();
          else grace = setTimeout(closeInput, FOLLOW_GRACE_MS);
        }
        // (What the run used, with its labels, for the usage menu and the per-call report: recorded here, not by the window.)
        try {
          const t = tagsOf(spec);
          require('../governor/usageTally.cjs').recordResult(t.feature, ev, st.names.slice(0, 200), spec.model, t.call);
        } catch {}
      }
      for (const e of eventsOf(st, ev, o.connectors.label)) emit(e);
      if (ev.type === 'result' && o.atResult) finish(outcome(false, 0, null));
    };
    const outcome = (stopped, code, signal) => {
      if (stopped) return { session, stopped: true };
      const failed = (text) => ({ session, error: explain(text), errorKind: errorKind(text) });
      if (result && result.is_error) return failed(result.result || (result.errors || []).join('\n') || errText);
      if (!result && code !== 0) return failed(errText || `Claude Code exited (${signal || code}).`);
      return { session, usage: result && result.usage ? { input: total.input, output: total.output, cached: total.cached, cacheWrite: total.cacheWrite } : undefined, turns: result ? total.turns : undefined, steps: st.names.length, text: said || (result && typeof result.result === 'string' ? result.result : '') };
    };
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        line(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    child.stderr.on('data', (d) => (errText += d));
    child.on('error', (err) => (errText += err.message));
    child.on('close', (code, signal) => {
      if (PLAN_LOG) fs.appendFileSync(PLAN_LOG, `STDERR ${errText}\nARGS ${JSON.stringify(o.args)}\n`);
      line(buf);
      buf = '';
      if (running.get(id) === child) running.delete(id);
      clearTimeout(grace);
      sends.delete(id);
      o.cleanup();
      const stopped = !!child.killedByUser;
      // A spare that died before it took the message on: the run goes the usual way (counted there).
      if (o.spare && !result && !stopped && !began && !done) return resolve({ retry: true });
      // (A run that ended without Claude's result is counted here, metadata only.)
      if (!result && !done) failedCall(spec, { stopped, text: errText, ms: Date.now() - o.started });
      finish(outcome(stopped, code, signal));
    });
    // The message goes in as one stream-json line; closing stdin tells Claude Code there's nothing more to say.
    const first = `${JSON.stringify({ type: 'user', message: { role: 'user', content: spec.content } })}\n`;
    const sendFirst = () => {
      const behind = held || [];
      held = null;
      if (PLAN_LOG) fs.appendFileSync(PLAN_LOG, `SENT ${first}`); // developer aid
      try {
        if (follow) child.stdin.write(first + behind.join(''));
        else child.stdin.end(first);
      } catch {}
    };
    if (!o.waitConnectors || !o.waitConnectors.length || o.spare) return sendFirst();
    // Hold it until every connector is in or has failed (not "pending"), or the wait is over.
    const unknown = o.waitConnectors === 'unknown';
    held = [];
    let answered = false;
    let listed = false; // (the first run here: some connector has shown up)
    const go = () => {
      if (!held) return;
      clearInterval(poll);
      clearTimeout(cap);
      clearTimeout(silent);
      clearTimeout(none);
      onServers = null;
      if (!done) sendFirst();
    };
    onServers = (list) => {
      answered = true;
      // (No list: this Claude Code doesn't answer the question. The run goes on as before.)
      if (!list) return go();
      // (Every connector the last run had is listed again, and none is still joining.)
      const own = list.filter((x) => x && x.name !== 'kea');
      if (own.length) listed = true;
      if (own.some((x) => x.status === 'pending') || (unknown ? !own.length : !o.waitConnectors.every((name) => own.some((x) => x.name === name)))) return;
      o.connectors.noteServers(list);
      go();
    };
    const poll = setInterval(() => askServers() || go(), CONNECTOR_POLL_MS);
    const wait = Math.max(0, CONNECTOR_WAIT_MS - (Date.now() - o.started));
    const cap = setTimeout(go, wait);
    const silent = setTimeout(() => answered || go(), Math.min(wait, CONNECTOR_SILENT_MS));
    const none = unknown ? setTimeout(() => listed || go(), Math.max(0, CONNECTOR_FIRST_MS - (Date.now() - o.started))) : null;
    child.on('close', () => (clearInterval(poll), clearTimeout(cap), clearTimeout(silent), clearTimeout(none)));
    if (!askServers()) go();
  });
}

/**
 * Another message from the person for a run that is still working (one started with `followUps`). False when the
 * run can't take it any more (it has answered everything, or ended): the caller starts a new run with it.
 */
function sendMore(id, content) {
  const f = sends.get(id);
  return f ? f(content) : false;
}

/** Stop a run (or one that hasn't started yet). */
function stop(id) {
  const c = running.get(id);
  if (!c) {
    cancelled.add(id);
    return true;
  }
  c.killedByUser = true;
  c.kill();
  return true;
}

/** Whether Claude Code is installed and signed in (`claude auth status`: Kea never reads the sign-in itself). */
async function status() {
  const I = require('./install.cjs');
  const claude = await findClaude();
  if (!claude) return { installed: false, loggedIn: false, method: '', version: '', account: '', plan: '', help: I.notSetUp('claude-code') };
  const [a, v] = await Promise.all([claudeCode.claudeAccount(claude), require('./cli.cjs').runShort([claude], ['--version'])]);
  return { installed: true, loggedIn: !!a.loggedIn, method: a.method || '', version: (/(\d+\.\d+\.\d+)/.exec(v.out) || [])[1] || '', account: a.email || '', plan: a.plan || '', help: a.loggedIn ? '' : I.notSignedIn('claude-code') };
}

module.exports = { id: 'claude-code', capabilities, start, stop, send: sendMore, usage: () => readUsage(), refreshUsage, status, register, workspaceOf, systemArgs, findClaude, planEnv, workDir, explain, planArgs, scopeOf, connectorsFor, errorKind, failedCall, tagsOf, eventsOf, newState, warmKind, warmPool: () => warmPool(), _resetWarm: () => (pool && pool.stop(), (pool = null)) };
