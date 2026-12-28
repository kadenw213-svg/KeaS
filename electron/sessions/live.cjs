// Claude Code and Codex sessions: the ones running now. A chat (continue a session, or start one in a folder), a
// background agent (a silent session from the queue) or a pipeline's "Ask Claude Code" step. Each is the person's own
// command-line tool, run as it is with their account and settings:
// - Claude Code in stream-json: messages in on stdin, events out on stdout, and its permission prompts come to Kea on
//   the same pipe (control_request can_use_tool) to be answered by the person: Allow, Allow always (Claude Code's own
//   suggestion, saved in its settings), or Deny. Kea never answers one by itself, except in a project the person
//   approved as "Trusted for normal work" (trust.cjs: the listed kinds only, each written in the log). Its settings' allow and deny rules
//   still decide first, and a permission mode the person picks (Accept edits, Bypass…) works as it does in a terminal.
// - Codex: one `codex exec --json` per message (`… resume <id>` to continue); it can't ask mid-run, so its sandbox
//   decides what it may do.
// Background and pipeline runs wait in one queue, a few at a time (Settings → AI & tools → Advanced). Chats start at once.
// No Electron here: index.cjs connects it to the window; tests drive it with a stand-in program that speaks stream-json.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const cli = require('../core/engine/cli.cjs');
const { toolSummary, EDIT_TOOLS, filesOfCodexItem } = require('./transcripts.cjs');
const trust = require('./trust.cjs');

const ENDED = new Set(['done', 'failed', 'stopped']);
/** Claude Code permission modes a pipeline's session may use (ask the person, plan only, or refuse). */
const PIPELINE_MODES = ['', 'plan', 'dontAsk'];
// (With outside text in a pipeline's prompt, only narrow "Allowed without asking" rules: Read, Grep, Glob, one specific
// Bash command, Edit or Write scoped to a path.)
const RUNS_ANYTHING = /^(sh|bash|zsh|fish|dash|ksh|cmd|cmd\.exe|command|powershell|powershell\.exe|pwsh|node|nodejs|python|python3|py|perl|ruby|php|deno|bun|bunx|npx|pnpx|env|xargs|eval|exec|source|sudo|runas|start|iex|invoke-expression|curl|wget|ssh|scp|nc|ncat|wsl)$/i;
function narrowRule(rule) {
  const r = String(rule || '').trim();
  if (/^(Read|Grep|Glob)(\([^()]*\))?$/.test(r)) return true;
  const bash = /^Bash\(([^()]*)\)$/.exec(r);
  if (bash) {
    const cmd = bash[1].trim().replace(/:\*$/, '').trim();
    if (!cmd || /[*?;|&`$<>\n]/.test(cmd)) return false;
    return !RUNS_ANYTHING.test(cmd.split(/\s+/)[0]);
  }
  const edit = /^(Edit|Write|MultiEdit|NotebookEdit)\(([^()]*)\)$/.exec(r);
  if (edit) {
    const scope = edit[2].trim();
    if (/^[\s/\\*.~]*$/.test(scope)) return false;
    return !/(^|[\\/])\.\.([\\/]|$)/.test(scope);
  }
  return false;
}
const MAX_ITEMS = 400;
const clip = (s, n) => {
  const t = String(s == null ? '' : s);
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
let seq = 0;
const sameDir = (a, b) => !!a && !!b && path.resolve(String(a)).replace(/[\\/]+$/, '').toLowerCase() === path.resolve(String(b)).replace(/[\\/]+$/, '').toLowerCase();
const newId = () => `r${Date.now().toString(36)}${(++seq).toString(36)}`;

/** In plain words, what went wrong (from the tool's own error text). */
function explain(text, cliName) {
  const t = String(text || '');
  const name = cliName === 'codex' ? 'Codex' : 'Claude Code';
  if (/not logged in|please run .*login|invalid api key|authentication|oauth token|401/i.test(t)) return `${name} isn’t signed in. Choose it in Settings → AI and Kea signs it in for you.`;
  if (/usage limit|rate limit|limit reached/i.test(t)) return `${name} reached its usage limit. ${(t.match(/resets?[^.\n]*/i) || [''])[0]}`.trim();
  if (/No conversation found|session .* not found/i.test(t)) return `${name} couldn’t find that session to continue. It may have been made in another folder, or deleted.`;
  if (/ENOENT/.test(t)) return `${name} couldn’t be started. Is it still installed?`;
  return clip(t.trim(), 500) || `${name} stopped without saying why.`;
}

class Sessions extends EventEmitter {
  /**
   * `findCli(cli)`: the program as a command array, or null. `dir`: where background runs are remembered.
   * `concurrency()`: how many background and pipeline runs at once. `killTree(pid)`: end a program and what it started.
   */
  constructor({ findCli, dir = '', concurrency = () => 2, killTree = null, openConnectors = null, openProject = null, onUsage = null } = {}) {
    super();
    // (Every Claude Code `result` of a session, for the usage record: (run, event). sessions/index.cjs gives it.)
    this.onUsage = onUsage;
    this.findCli = findCli;
    // (A project's own tools for its sessions: { folder, label, info } → { url, token, close } (core/tools/server.cjs openProject).)
    this.openProject = openProject;
    // (What each project folder's sessions spent today, for its daily limit: { folder (lower case): { day, dollars } }.)
    this.spend = {};
    // (Kea's connections for a session: { refs, label } → { url, token, close } (core/tools/server.cjs openConnectors).)
    this.openConnectors = openConnectors;
    this.dir = dir;
    this.concurrency = concurrency;
    this.killTree = killTree;
    this.runs = new Map();
    this.procs = new Map(); // run id -> child
    this.waiters = new Map(); // run id -> [resolve]
    this._saveTimer = null;
    this._emitTimers = new Map();
    this.load();
  }

  // ---------- Remembering background runs ----------
  load() {
    if (!this.dir) return;
    try {
      this.spend = JSON.parse(fs.readFileSync(path.join(this.dir, 'spend.json'), 'utf8')) || {};
    } catch {}
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir, 'runs.json'), 'utf8'));
      for (const r of Array.isArray(j.runs) ? j.runs : []) {
        if (!r || !r.id) continue;
        // (A run Kea closed during can't carry on by itself: it says so, and Run again starts it over.)
        if (!ENDED.has(r.status) && r.status !== 'queued') Object.assign(r, { status: 'stopped', error: 'Kea closed during this run. What it changed is kept; Continue picks it up in the same session.', prompts: [], currentTool: '' });
        r.prompts = r.prompts || [];
        this.runs.set(r.id, r);
      }
    } catch {}
  }
  save() {
    if (!this.dir) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 300);
  }
  saveNow() {
    if (!this.dir) return;
    clearTimeout(this._saveTimer);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const keep = [...this.runs.values()]
        .filter((r) => r.kind !== 'chat')
        .slice(-100)
        .map((r) => ({ ...r, items: r.items.slice(-60) }));
      const f = path.join(this.dir, 'runs.json');
      fs.writeFileSync(`${f}.tmp`, JSON.stringify({ v: 1, runs: keep }));
      fs.renameSync(`${f}.tmp`, f);
      const today = new Date().toISOString().slice(0, 10);
      const spend = Object.fromEntries(Object.entries(this.spend).filter(([, v]) => v && v.day === today));
      fs.writeFileSync(path.join(this.dir, 'spend.json'), JSON.stringify(spend));
    } catch {}
  }

  // ---------- A project folder's daily spending (2026-12-11) ----------
  spentToday(folder) {
    const v = this.spend[String(folder || '').toLowerCase()];
    return v && v.day === new Date().toISOString().slice(0, 10) ? v.dollars : 0;
  }
  addSpend(folder, dollars) {
    if (!folder || !(dollars > 0)) return;
    const k = String(folder).toLowerCase();
    this.spend[k] = { day: new Date().toISOString().slice(0, 10), dollars: this.spentToday(folder) + dollars };
    this.save();
  }
  overLimit(r) {
    const lim = r.project ? Number(r.project.dailyLimit) || 0 : 0;
    return lim > 0 && this.spentToday(r.project.folder) >= lim;
  }

  // ---------- What the window sees ----------
  snapshot(r) {
    return { ...r, items: r.items.slice(-MAX_ITEMS), files: [...r.files] };
  }
  list() {
    return [...this.runs.values()].map((r) => this.snapshot(r));
  }
  get(id) {
    const r = this.runs.get(id);
    return r ? this.snapshot(r) : null;
  }
  changed(r, now = false) {
    if (r.kind !== 'chat') this.save();
    const fire = () => {
      this._emitTimers.delete(r.id);
      this.emit('run', this.snapshot(r));
    };
    if (now) {
      clearTimeout(this._emitTimers.get(r.id));
      return fire();
    }
    if (!this._emitTimers.has(r.id)) this._emitTimers.set(r.id, setTimeout(fire, 80));
  }
  push(r, item) {
    r.items.push({ time: Date.now(), ...item });
    if (r.items.length > MAX_ITEMS * 2) r.items.splice(0, r.items.length - MAX_ITEMS);
  }

  // ---------- Starting ----------
  /**
   * A new run. kind: 'chat' | 'background' | 'pipeline'. cli: 'claude' | 'codex'. folder: where it works. prompt: the
   * first message (a chat may start without one). resume: a session id to continue. model, mode (Claude Code's
   * permission mode), sandbox (Codex), allowedTools, maxTurns, budget, name.
   */
  start(o = {}) {
    const c = o.cli === 'codex' ? 'codex' : 'claude';
    const kind = ['chat', 'background', 'pipeline'].includes(o.kind) ? o.kind : 'chat';
    const folder = String(o.folder || '').trim();
    if (!folder || !path.isAbsolute(folder)) throw new Error('Choose the folder the session works in.');
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error(`The folder ${folder} isn’t there.`);
    if (kind !== 'chat' && !String(o.prompt || '').trim()) throw new Error('Say what the session should do.');
    // (Audit 2026-12-11 H4: a pipeline's prompt can carry text from an email or a web page, so its sessions never skip
    // or auto-approve permission checks.)
    if (kind === 'pipeline' && c === 'claude' && !PIPELINE_MODES.includes(String(o.mode || ''))) throw new Error('A pipeline can’t start Claude Code with permission checks skipped or approved by themselves. Use “Ask me”, “Plan only” or “Don’t ask”.');
    if (kind === 'pipeline' && c === 'codex' && o.sandbox === 'danger-full-access') throw new Error('A pipeline can’t start Codex with full access.');
    if (kind === 'pipeline' && c === 'claude' && (o.outside === true || /<untrusted\b/i.test(String(o.prompt || '')))) {
      const broad = cli.toolList(o.allowedTools).filter((x) => !narrowRule(x));
      if (broad.length) throw new Error(`A pipeline whose prompt carries outside text can’t pre-approve ${broad.join(', ')}. Keep “Allowed without asking” to Read, Grep, Glob, one command such as Bash(npm test:*), or a path such as Edit(src/**).`);
    }
    // (Check the options now, so a mistake shows before anything starts.)
    if (c === 'claude') cli.claudeArgs({ model: o.model, mode: o.mode, allowedTools: o.allowedTools, disallowedTools: o.disallowedTools, resume: o.resume });
    else cli.codexArgs({ model: o.model, sandbox: o.sandbox, resume: o.resume });
    const r = {
      id: newId(),
      kind,
      cli: c,
      name: clip(String(o.name || '').trim() || String(o.prompt || '').replace(/\s+/g, ' ').trim(), 120),
      folder,
      task: String(o.prompt || ''),
      sessionId: o.resume || '',
      model: String(o.model || ''),
      mode: String(o.mode || ''),
      sandbox: String(o.sandbox || ''),
      allowedTools: o.allowedTools || '',
      disallowedTools: o.disallowedTools || '',
      // (Kea 0.152: the person's connections in Kea this session may use; Claude Code only.)
      connectors: c === 'claude' ? cli.connectorRefs(o.connectors) : [],
      onlyKea: c === 'claude' && o.onlyKea === true,
      // (2026-12-11: a project's own tools and brief, and "Trusted for normal work". Never for a pipeline's session:
      // its prompt can carry outside text (audit H4). Trust is only for the project's own folder.)
      project: c === 'claude' && kind !== 'pipeline' && o.project && o.project.folder ? { folder: String(o.project.folder), name: String(o.project.name || '').slice(0, 120), dailyLimit: Math.max(0, Number(o.project.dailyLimit) || 0) } : null,
      brief: c === 'claude' && kind !== 'pipeline' ? String(o.brief || '').slice(0, 12000) : '',
      trust: null,
      autoAllowed: 0,
      maxTurns: Number(o.maxTurns) || 0,
      budget: Number(o.budget) || 0,
      status: kind === 'chat' ? 'idle' : 'queued',
      busy: false,
      created: Date.now(),
      started: 0,
      ended: 0,
      items: [],
      prompts: [],
      currentTool: '',
      files: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
      text: '',
      error: '',
      source: String(o.source || '')
    };
    if (r.project && trust.cleanTrust(o.trust) && trust.inside(r.project.folder, folder)) r.trust = { folder: r.project.folder, at: trust.cleanTrust(o.trust).at };
    if (r.brief) this.push(r, { t: 'brief', text: r.brief });
    if (r.trust) this.push(r, { t: 'note', text: 'Trusted for normal work: edits inside the folder, Kea’s project tools, web search and running its pipelines are allowed without asking; anything else asks.' });
    this.runs.set(r.id, r);
    if (kind === 'chat' && r.task.trim()) this.send(r.id, r.task);
    else this.changed(r, true);
    if (kind !== 'chat') this.pump();
    return this.snapshot(r);
  }

  /** Start queued runs while there's room. */
  pump() {
    const busy = [...this.runs.values()].filter((r) => r.kind !== 'chat' && !ENDED.has(r.status) && r.status !== 'queued').length;
    let room = Math.max(1, Number(this.concurrency()) || 1) - busy;
    for (const r of [...this.runs.values()].sort((a, b) => a.created - b.created)) {
      if (room <= 0) break;
      if (r.kind === 'chat' || r.status !== 'queued') continue;
      room--;
      this.turn(r, r.task).catch((err) => this.finish(r, 'failed', String(err.message || err)));
    }
  }

  /** A chat's next message (it starts the program when it isn't running). */
  send(id, text) {
    const r = this.runs.get(id);
    if (!r) throw new Error('That session isn’t running in Kea any more.');
    const t = String(text || '').trim();
    if (!t) throw new Error('Type a message first.');
    if (r.kind !== 'chat') throw new Error('A background run takes no more messages. Continue it as a chat instead.');
    if (r.busy) {
      // (Claude Code reads the next message when it's ready; Codex runs one message at a time.)
      if (r.cli === 'codex') throw new Error('Codex is still working on the last message. Wait for it, or stop it.');
      const child = this.procs.get(id);
      if (child) {
        this.push(r, { t: 'user', text: t });
        this.write(child, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: t }] } });
        this.changed(r);
        return this.snapshot(r);
      }
    }
    this.turn(r, t).catch((err) => this.finish(r, 'failed', String(err.message || err)));
    return this.snapshot(r);
  }

  write(child, obj) {
    try {
      if (child.stdin.writable) child.stdin.write(`${JSON.stringify(obj)}\n`);
    } catch {}
  }

  /** Run one message: start the program (or reuse a chat's running Claude Code) and hand it the text. */
  async turn(r, text) {
    r.busy = true;
    r.error = '';
    r.turnError = '';
    r.status = 'starting';
    if (!r.started) r.started = Date.now();
    this.push(r, { t: 'user', text: String(text) });
    this.changed(r, true);
    const live = this.procs.get(r.id);
    if (live && r.cli === 'claude') {
      r.status = 'working';
      this.write(live, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: String(text) }] } });
      return this.changed(r);
    }
    const cmd = await this.findCli(r.cli);
    // (The listener a session's hooks post to: engine/sessionRules.cjs.)
    await require('../core/engine/sessionRules.cjs').ready();
    if (!cmd) throw new Error(r.cli === 'codex' ? 'Codex isn’t installed on this PC (see Sessions → Setup).' : 'Claude Code isn’t installed on this PC (see Sessions → Setup).');
    if (r.status === 'stopped') return;
    // Kea's connections (if the session has any): a private address on Kea's MCP server for as long as it runs.
    let conn = null;
    if (r.cli === 'claude' && (r.connectors || []).length && this.openConnectors) {
      try {
        conn = await this.openConnectors({ refs: r.connectors, label: r.name ? `“${clip(r.name, 60)}”` : 'A Claude Code session' });
      } catch (err) {
        this.push(r, { t: 'note', text: `Kea’s connections aren’t available to this session: ${String(err.message || err)}` });
      }
    }
    // A project's own tools (scoped to its folder) for as long as it runs.
    let proj = null;
    if (r.cli === 'claude' && r.project && this.openProject) {
      try {
        proj = await this.openProject({ folder: r.project.folder, label: r.name ? `“${clip(r.name, 60)}”` : 'A project session', info: { name: r.project.name, dailyLimit: r.project.dailyLimit } });
      } catch (err) {
        this.push(r, { t: 'note', text: `Kea’s project tools aren’t available to this session: ${String(err.message || err)}` });
      }
    }
    const args =
      r.cli === 'claude'
        ? cli.claudeArgs({ resume: r.sessionId, model: r.model, mode: r.mode, maxTurns: r.maxTurns, budget: r.budget, allowedTools: r.allowedTools, disallowedTools: r.disallowedTools, mcp: conn ? cli.connectorsConfig(conn) : '', onlyKea: r.onlyKea, project: proj ? cli.projectConfig(proj) : '', appendSystem: r.brief, folder: r.folder, kind: r.kind })
        : cli.codexArgs({ resume: r.sessionId, model: r.model, sandbox: r.sandbox, folder: r.folder, kind: r.kind });
    let child;
    try {
      // (The person's own environment: their sign-in, settings and keys stay theirs; Kea doesn't read or change them.
      // A connection that asks the person first may wait a while for them: the tool time limit allows for it.)
      child = spawn(cmd[0], [...cmd.slice(1), ...args], { cwd: r.folder, windowsHide: true, env: conn || proj ? { ...process.env, MCP_TOOL_TIMEOUT: '1560000' } : process.env });
    } catch (err) {
      if (conn) conn.close();
      if (proj) proj.close();
      throw new Error(explain(err.message, r.cli));
    }
    if (conn) child.on('close', () => conn.close());
    if (proj) child.on('close', () => proj.close());
    this.procs.set(r.id, child);
    r.pid = child.pid || 0;
    r.status = 'working';
    this.changed(r, true);
    child.stdin.on('error', () => {});
    let buf = '';
    let errText = '';
    const onLine = (l) => {
      if (!l.trim()) return;
      let ev;
      try {
        ev = JSON.parse(l);
      } catch {
        return;
      }
      try {
        if (r.cli === 'claude') this.claudeEvent(r, child, ev);
        else this.codexEvent(r, ev);
      } catch {}
    };
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    child.stderr.on('data', (d) => (errText = clip(errText + d, 8000)));
    child.on('error', (err) => (errText += String(err.message)));
    child.on('close', (code) => {
      onLine(buf);
      this.procs.delete(r.id);
      r.pid = 0;
      r.busy = false;
      r.currentTool = '';
      if (r.prompts.length) r.prompts = [];
      if (r.killed) {
        r.killed = false;
        if (r.kind === 'chat') {
          r.status = 'idle';
          this.push(r, { t: 'note', text: 'Stopped.' });
          return this.changed(r, true);
        }
        return this.finish(r, 'stopped', 'Stopped.');
      }
      if (r.turnError) return this.finish(r, r.kind === 'chat' ? 'idle' : 'failed', r.turnError);
      if (code !== 0 && !r.gotResult) return this.finish(r, r.kind === 'chat' ? 'idle' : 'failed', explain(errText || `It exited (${code}).`, r.cli));
      if (r.kind === 'chat') {
        r.status = 'idle';
        return this.changed(r, true);
      }
      this.finish(r, 'done');
    });
    // The first message; for Claude Code, the start of its control exchange first (as the Agent SDK does).
    if (r.cli === 'claude') {
      r.gotResult = false;
      this.write(child, { type: 'control_request', request_id: `kea-init-${r.id}`, request: { subtype: 'initialize' } });
      this.write(child, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: String(text) }] } });
    } else {
      r.gotResult = false;
      r.turnError = '';
      child.stdin.end(String(text));
    }
  }

  /** One event from Claude Code. */
  claudeEvent(r, child, ev) {
    if (ev.session_id && !r.sessionId) r.sessionId = String(ev.session_id);
    if (ev.session_id) r.sessionId = String(ev.session_id);
    if (ev.type === 'system' && ev.subtype === 'init') {
      if (ev.model) r.model = r.model || String(ev.model);
      r.liveModel = String(ev.model || '');
      if (ev.permissionMode) r.liveMode = String(ev.permissionMode);
      return this.changed(r);
    }
    if (ev.type === 'control_request') return this.controlRequest(r, child, ev);
    if (ev.type === 'control_cancel_request') {
      r.prompts = r.prompts.filter((p) => p.requestId !== ev.request_id);
      if (!r.prompts.length && r.status === 'asking') r.status = 'working';
      return this.changed(r, true);
    }
    if (ev.type === 'control_response') return;
    if (ev.type === 'assistant' && ev.message && !ev.parent_tool_use_id) {
      r.turnError = '';
      for (const b of Array.isArray(ev.message.content) ? ev.message.content : []) {
        if (b.type === 'text' && b.text) {
          this.push(r, { t: 'text', text: clip(b.text, 20000) });
          r.text = String(b.text);
        } else if (b.type === 'tool_use') {
          const summary = toolSummary(b.name, b.input);
          this.push(r, { t: 'tool', id: b.id, name: String(b.name || 'tool'), summary, result: '' });
          r.currentTool = `${b.name}${summary ? `: ${clip(summary, 120)}` : ''}`;
          if (EDIT_TOOLS.has(b.name)) {
            const f = b.input && (b.input.file_path || b.input.notebook_path);
            if (f && !r.files.includes(String(f))) r.files.push(String(f));
          }
        }
      }
      return this.changed(r);
    }
    if (ev.type === 'user' && ev.message && Array.isArray(ev.message.content) && !ev.parent_tool_use_id) {
      for (const b of ev.message.content)
        if (b && b.type === 'tool_result') {
          const it = [...r.items].reverse().find((x) => x.t === 'tool' && x.id === b.tool_use_id);
          if (it) {
            const c = b.content;
            it.result = clip(typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text || '').join('\n') : '', 1500);
            if (b.is_error) it.error = true;
          }
        }
      r.currentTool = '';
      return this.changed(r);
    }
    if (ev.type === 'result') {
      r.gotResult = true;
      try {
        this.onUsage?.(r, ev);
      } catch {}
      const u = ev.usage || {};
      r.usage.input += u.input_tokens || 0;
      r.usage.output += u.output_tokens || 0;
      r.usage.cacheRead += u.cache_read_input_tokens || 0;
      r.usage.cacheWrite += u.cache_creation_input_tokens || 0;
      r.usage.turns += ev.num_turns || 0;
      // (total_cost_usd is what this program has spent so far: count what this result added.)
      const total = Number(ev.total_cost_usd) || 0;
      const added = total >= (r._costSeen || 0) ? total - (r._costSeen || 0) : total;
      r.usage.cost += added;
      r._costSeen = total;
      if (r.project) this.addSpend(r.project.folder, added);
      r.currentTool = '';
      if (typeof ev.result === 'string' && ev.result.trim()) r.text = ev.result;
      if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) {
        const why = ev.subtype === 'error_max_turns' ? `It reached its turn limit (${r.maxTurns || ev.num_turns} turns) before finishing.` : ev.subtype === 'error_max_budget_usd' ? 'It reached its spending limit before finishing.' : explain(ev.result || (ev.errors || []).join('\n'), 'claude');
        r.turnError = why;
        this.push(r, { t: 'error', text: why });
      }
      if (r.kind === 'chat') {
        r.busy = false;
        r.status = 'idle';
        if (r.turnError) r.error = r.turnError;
        r.turnError = '';
        return this.changed(r, true);
      }
      // (A background or pipeline run is one task: once Claude Code answers it, it's done.)
      try {
        child.stdin.end();
      } catch {}
      return this.changed(r, true);
    }
  }

  /** Claude Code asks: a permission prompt (shown to the person), or something Kea doesn't do (refused). */
  controlRequest(r, child, ev) {
    const req = ev.request || {};
    if (req.subtype === 'can_use_tool') {
      // A trusted project (2026-12-11): what falls in the classes the person approved is answered here, and written in
      // the log; everything else goes to the person as before (trust.cjs).
      if (r.trust && r.kind !== 'pipeline') {
        const d = trust.decide(req, { folder: r.trust.folder, overLimit: this.overLimit(r) });
        if (d.allow) {
          this.write(child, { type: 'control_response', response: { subtype: 'success', request_id: String(ev.request_id), response: { behavior: 'allow', updatedInput: req.input || {} } } });
          r.autoAllowed = (r.autoAllowed || 0) + 1;
          const summary = toolSummary(req.tool_name, req.input);
          this.push(r, { t: 'auto', name: String(req.tool_name || 'a tool'), summary: clip(summary, 200), text: d.label, cls: d.cls });
          this.emit('auto', { run: r.id, tool: String(req.tool_name || ''), cls: d.cls });
          return this.changed(r);
        }
        if (d.why === 'the folder’s daily spending limit is reached' && !r._limitSaid) {
          r._limitSaid = true;
          this.push(r, { t: 'note', text: 'This project reached its daily spending limit: everything asks you again until tomorrow (or raise the limit in the project).' });
        }
      }
      const p = { requestId: String(ev.request_id), tool: String(req.tool_name || 'a tool'), summary: toolSummary(req.tool_name, req.input), input: req.input || {}, detail: clip(JSON.stringify(req.input || {}, null, 1), 3000), suggestions: Array.isArray(req.permission_suggestions) ? req.permission_suggestions : [], reason: String(req.decision_reason || req.blocked_path || ''), time: Date.now() };
      r.prompts.push(p);
      r.status = 'asking';
      this.push(r, { t: 'note', text: `Asks to use ${p.tool}${p.summary ? `: ${clip(p.summary, 160)}` : ''}` });
      this.changed(r, true);
      this.emit('prompt', { run: this.snapshot(r), prompt: { ...p, input: undefined } });
      return;
    }
    this.write(child, { type: 'control_response', response: { subtype: 'error', request_id: ev.request_id, error: 'Kea doesn’t handle this request.' } });
  }

  /** The person's answer to a permission prompt: 'allow', 'always' (with Claude Code's suggested rule) or 'deny'. */
  answer(id, requestId, decision, message = '') {
    const r = this.runs.get(id);
    if (!r) throw new Error('That session isn’t running any more.');
    const p = r.prompts.find((x) => x.requestId === String(requestId));
    if (!p) throw new Error('That request was already answered.');
    const child = this.procs.get(id);
    if (!child) throw new Error('That session isn’t running any more.');
    let response;
    if (decision === 'allow' || decision === 'always') {
      response = { behavior: 'allow', updatedInput: p.input };
      if (decision === 'always' && p.suggestions.length) response.updatedPermissions = p.suggestions;
    } else response = { behavior: 'deny', message: String(message || 'The person said no in Kea.').slice(0, 500) };
    this.write(child, { type: 'control_response', response: { subtype: 'success', request_id: p.requestId, response } });
    r.prompts = r.prompts.filter((x) => x !== p);
    if (!r.prompts.length && r.status === 'asking') r.status = 'working';
    this.push(r, { t: 'note', text: decision === 'deny' ? `Denied ${p.tool}.` : decision === 'always' ? `Allowed ${p.tool} (always).` : `Allowed ${p.tool}.` });
    this.changed(r, true);
    return this.snapshot(r);
  }

  /** One event from `codex exec --json`. */
  codexEvent(r, ev) {
    if (ev.type === 'thread.started' && ev.thread_id) {
      r.sessionId = String(ev.thread_id);
      return this.changed(r);
    }
    const it = ev.item || {};
    if (ev.type === 'item.started') {
      if (it.type === 'command_execution') r.currentTool = `Command: ${clip(it.command, 120)}`;
      else if (it.type === 'mcp_tool_call') r.currentTool = `${it.server || 'tool'}: ${it.tool || ''}`;
      else if (it.type === 'web_search') r.currentTool = `Web search: ${clip(it.query, 100)}`;
      else if (it.type === 'file_change') r.currentTool = 'Changing files';
      return this.changed(r);
    }
    if (ev.type === 'item.completed') {
      if (it.type === 'agent_message' && it.text) {
        this.push(r, { t: 'text', text: clip(it.text, 20000) });
        r.text = String(it.text);
      } else if (it.type === 'command_execution') this.push(r, { t: 'tool', id: it.id, name: 'command', summary: clip(it.command, 300), result: clip(it.aggregated_output, 1500), error: it.exit_code != null && it.exit_code !== 0 });
      else if (it.type === 'file_change') {
        const fl = filesOfCodexItem(it);
        for (const f of fl) if (!r.files.includes(f)) r.files.push(f);
        this.push(r, { t: 'tool', id: it.id, name: 'file change', summary: fl.join(', '), result: '' });
      } else if (it.type === 'mcp_tool_call') this.push(r, { t: 'tool', id: it.id, name: `${it.server || ''} ${it.tool || ''}`.trim(), summary: '', result: '' });
      else if (it.type === 'web_search') this.push(r, { t: 'tool', id: it.id, name: 'web search', summary: clip(it.query, 200), result: '' });
      r.currentTool = '';
      return this.changed(r);
    }
    if (ev.type === 'turn.completed') {
      r.gotResult = true;
      const u = ev.usage || {};
      r.usage.input += Math.max(0, (u.input_tokens || 0) - (u.cached_input_tokens || 0));
      r.usage.cacheRead += u.cached_input_tokens || 0;
      r.usage.output += (u.output_tokens || 0) + (u.reasoning_output_tokens || 0);
      r.usage.turns += 1;
      return this.changed(r);
    }
    if (ev.type === 'turn.failed' || ev.type === 'error') {
      const why = explain((ev.error && ev.error.message) || ev.message || 'Codex stopped.', 'codex');
      r.turnError = why;
      this.push(r, { t: 'error', text: why });
      return this.changed(r);
    }
  }

  finish(r, status, error = '') {
    if (status === 'idle') {
      r.status = 'idle';
      r.busy = false;
      if (error) {
        r.error = error;
        if (!r.items.some((x) => x.t === 'error' && x.text === error)) this.push(r, { t: 'error', text: error });
      }
      r.turnError = '';
      return this.changed(r, true);
    }
    if (ENDED.has(r.status)) return;
    r.status = status;
    r.busy = false;
    r.ended = Date.now();
    r.currentTool = '';
    r.prompts = [];
    if (error) {
      r.error = error;
      if (status !== 'stopped' && !r.items.some((x) => x.t === 'error' && x.text === error)) this.push(r, { t: 'error', text: error });
    }
    this.changed(r, true);
    this.emit('ended', this.snapshot(r));
    for (const fn of this.waiters.get(r.id) || []) fn(this.report(r));
    this.waiters.delete(r.id);
    this.pump();
  }

  /** What a finished run gives back (the pipeline step, the background report). */
  report(r) {
    return { id: r.id, status: r.status, ok: r.status === 'done', text: r.text, files: [...r.files], usage: { ...r.usage }, sessionId: r.sessionId, error: r.error, folder: r.folder, cli: r.cli, autoAllowed: r.autoAllowed || 0 };
  }
  /** Resolves when a background or pipeline run ends. */
  wait(id) {
    const r = this.runs.get(id);
    if (!r) return Promise.reject(new Error('That run isn’t in Kea any more.'));
    if (ENDED.has(r.status)) return Promise.resolve(this.report(r));
    return new Promise((resolve) => this.waiters.set(id, [...(this.waiters.get(id) || []), resolve]));
  }

  /** Stop: a queued run leaves the queue; a running one is ended with everything it started. */
  async stop(id) {
    const r = this.runs.get(id);
    if (!r) return false;
    if (r.status === 'queued') {
      this.finish(r, 'stopped', 'Taken out of the queue.');
      return true;
    }
    const child = this.procs.get(id);
    if (!child) {
      if (r.kind !== 'chat' && !ENDED.has(r.status)) this.finish(r, 'stopped', 'Stopped.');
      return true;
    }
    r.killed = true;
    if (this.killTree && child.pid) await this.killTree(child.pid);
    else child.kill();
    return true;
  }
  /** Close a chat: its program ends (the session stays in the tool's own history). */
  async close(id) {
    const r = this.runs.get(id);
    if (!r) return false;
    if (this.procs.get(id)) await this.stop(id);
    this.runs.delete(id);
    this.emit('removed', id);
    return true;
  }
  /** Forget a finished background run. */
  remove(id) {
    const r = this.runs.get(id);
    if (!r || (!ENDED.has(r.status) && r.kind !== 'chat')) return false;
    this.runs.delete(id);
    this.save();
    this.emit('removed', id);
    return true;
  }
  /** Run a finished background task again (a new run with the same settings). */
  again(id) {
    const r = this.runs.get(id);
    if (!r) throw new Error('That run isn’t in Kea any more.');
    return this.start({ kind: r.kind === 'pipeline' ? 'background' : r.kind, cli: r.cli, folder: r.folder, prompt: r.task, model: r.model, mode: r.mode, sandbox: r.sandbox, allowedTools: r.allowedTools, disallowedTools: r.disallowedTools, maxTurns: r.maxTurns, budget: r.budget, name: r.name, connectors: r.connectors, onlyKea: r.onlyKea, project: r.project, brief: r.brief, trust: r.trust ? { on: true, at: r.trust.at } : null });
  }

  async shutdown() {
    for (const [id, child] of this.procs) {
      const r = this.runs.get(id);
      if (r) r.killed = true;
      if (this.killTree && child.pid) await this.killTree(child.pid);
      else child.kill();
    }
    this.saveNow();
  }
}

module.exports = { Sessions, explain, ENDED, narrowRule, PIPELINE_MODES };
