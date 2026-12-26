// The person's own Claude connectors in Kea: when Kea's AI runs on their own Claude plan (claudeCodeEngine.cjs), the
// MCP servers and claude.ai connectors they set up for Claude on this PC work in Kea too, beside Kea's own tools.
//
// How it works (pure parts here, tested in test/ownai/connectors.test.mjs):
// - Found: their user-scope servers in ~/.claude.json (mcpServers), and the servers Claude itself reported on its last
//   run here (the stream's system/init mcp_servers: this is how claude.ai connectors such as "claude.ai Gmail" are
//   seen, since they live in their Claude account, not in a file). Folder-scope servers (~/.claude.json projects[dir])
//   belong to that folder and are listed, but not used: Kea doesn't run in their folders.
// - Loaded: the run leaves out --strict-mcp-config, so Claude loads their own servers and connectors itself. Kea's own
//   tools come through Kea's private connection (--mcp-config). Off (Settings → AI → Advanced): only Kea's.
// - Allowed: not decided here. Every connector call is asked of Kea's one gate (core/tools/gate.cjs, through Kea's
//   permission tool): reading and ordinary changes (a draft, a calendar entry) run; sending, posting, deleting and
//   paying ask the person in the chat. Their own allow and deny rules for Claude (userRules) are kept to, and a
//   connector switched off in Kea is refused as a whole.
// - Nothing about connectors leaves this PC: the list of names is kept in userData (claude-connectors.json) for the
//   Settings list. Usage reports carry only tool names, with a person's own server name replaced by "connector"
//   (usageTally.cjs cleanTool).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

/** A server's name as Claude puts it in tool names: anything but letters, digits, _ and - becomes _. */
const idOf = (name) => String(name || '').replace(/[^A-Za-z0-9_-]/g, '_');
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
/** Kea's own control server (Settings → AI → let other apps use Kea), when the person added it to Claude themselves. */
const isKeaOwn = (name, cfg) => name === 'kea' || /(127\.0\.0\.1|localhost):4849\b/.test(String(cfg?.url || '')) || !!cfg?.env?.KEA_MCP_ENDPOINT;
const usableId = (id) => !!id && !id.includes('__') && id !== 'kea' && id !== 'kea_approval';

/**
 * The connectors found on this PC: [{ name, id, scope: 'user' | 'claude.ai' | 'folder', folder?, status?, usable }].
 * `home`: the home folder (tests pass a scratch one). `cache`: what Claude reported on its last run here.
 */
function discover({ home = os.homedir(), cache = null } = {}) {
  const out = [];
  const seen = new Set();
  const status = new Map((cache?.servers || []).map((s) => [String(s.name), String(s.status || '')]));
  const cj = readJson(path.join(home, '.claude.json')) || {};
  for (const [name, cfg] of Object.entries(cj.mcpServers && typeof cj.mcpServers === 'object' ? cj.mcpServers : {})) {
    const id = idOf(name);
    if (isKeaOwn(name, cfg) || !usableId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ name, id, scope: 'user', ...(status.has(name) ? { status: status.get(name) } : {}), usable: true });
  }
  for (const s of cache?.servers || []) {
    const name = String(s?.name || '');
    const id = idOf(name);
    if (!/^claude\.ai /i.test(name) || !usableId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ name: name.replace(/^claude\.ai /i, ''), id, scope: 'claude.ai', status: String(s.status || ''), usable: true });
  }
  let folders = 0;
  for (const [dir, p] of Object.entries(cj.projects && typeof cj.projects === 'object' ? cj.projects : {})) {
    for (const [name, cfg] of Object.entries(p?.mcpServers && typeof p.mcpServers === 'object' ? p.mcpServers : {})) {
      if (isKeaOwn(name, cfg) || folders >= 50) continue;
      folders++;
      out.push({ name, id: idOf(name), scope: 'folder', folder: dir, usable: false });
    }
  }
  return out;
}

/** The person's own Claude permission rules for MCP tools (~/.claude/settings.json): { allow, deny }. */
function userRules({ home = os.homedir() } = {}) {
  const s = readJson(path.join(home, '.claude', 'settings.json')) || {};
  const pick = (list) =>
    (Array.isArray(list) ? list : [])
      .map(String)
      .filter((r) => /^mcp__[A-Za-z0-9_-]+(__[A-Za-z0-9_*-]+)?$/.test(r) && !/^mcp__kea(_approval)?(__|$)/.test(r))
      .slice(0, 200);
  return { allow: pick(s.permissions?.allow), deny: pick(s.permissions?.deny) };
}

/** What Claude reported about MCP servers at the start of a run (system/init), names and status only. */
// (Not Claude Code's own Chrome server: it is there only in a run the person let use their Chrome, claudeChrome.cjs,
// so no later run waits for it to join.)
const CHROME = require('./claudeChrome.cjs').SERVER;
function fromInit(ev) {
  if (ev?.type !== 'system' || ev.subtype !== 'init' || !Array.isArray(ev.mcp_servers)) return null;
  return { servers: ev.mcp_servers.filter((s) => s && typeof s.name === 'string' && s.name !== 'kea' && s.name !== CHROME).slice(0, 100).map((s) => ({ name: s.name.slice(0, 100), status: String(s.status || '').slice(0, 40) })), at: Date.now() };
}

/** A connector tool's name as a person reads it: "mcp__claude_ai_Gmail__search_threads" → "Gmail: search threads". */
function label(name) {
  const m = /^mcp__(.+?)__(.+)$/.exec(String(name || ''));
  if (!m || m[1] === 'kea') return String(name || '').replace(/^mcp__kea__/, '');
  return `${m[1] === CHROME ? 'Your Chrome' : m[1].replace(/^claude_ai_/, '').replace(/_/g, ' ')}: ${m[2].replace(/_mcp$/, '').replace(/[_-]+/g, ' ')}`;
}

// ---------- In Kea (the main process) ----------
const cacheFile = () => path.join(require('electron').app.getPath('userData'), 'claude-connectors.json');
const settings = () => require('../settings.cjs');
/** Whether runs on the person's own plan use their connectors (Settings → AI → Advanced, on by default). */
const enabled = () => settings().get('assistant.connectors', true) !== false;
const offList = () => {
  const v = settings().get('assistant.connectorsOff', []);
  return Array.isArray(v) ? v.map(String) : [];
};
function readCache() {
  return readJson(cacheFile());
}
/** Keep what Claude reported at the start of a run (only when it changed). */
function noteInit(ev) {
  const c = fromInit(ev);
  if (!c) return;
  try {
    const old = readCache();
    if (JSON.stringify(old?.servers) === JSON.stringify(c.servers)) return;
    fs.writeFileSync(cacheFile(), JSON.stringify(c));
  } catch {}
}
/** Keep what Claude Code answered about its MCP servers during a run (the same list as at its start, once they are in). */
const noteServers = (list) => noteInit({ type: 'system', subtype: 'init', mcp_servers: list });
/**
 * The names of the connectors Claude Code had on its last run here ([] when it had none, or hasn't run): a run that
 * uses them holds its first message until they have joined again (claudeCodeEngine.cjs). null: Claude Code hasn't
 * run here yet, so nobody knows (the first message on this PC waits a moment to see whether any show up).
 */
const expected = () => (readCache() ? (readCache().servers || []).map((x) => String(x.name)) : null);
/** The connectors for Settings, with whether each is switched off. */
function list() {
  const off = new Set(offList());
  const cache = readCache();
  return { on: enabled(), checkedAt: cache?.at || null, connectors: discover({ cache }).map((s) => ({ ...s, off: off.has(s.id) })) };
}
module.exports = { idOf, discover, userRules, fromInit, label, enabled, off: offList, list, noteInit, noteServers, expected };
