// The tool registry: every tool Kea's AI can use, as one kind of record, whoever provides it and wherever it runs.
// (docs/contracts/stage2.md, sections 2 and 3.)
//
// A family adds its records here (a built-in family in the main process, the window's families and each open editor
// through windowHost.cjs, later packs, connections and tools the AI saved). The tool server and the window's own loop
// both list and run tools through this one place, so every engine gets the same tools behind the same gate.
//
// No Electron in here: what runs a record is handed in, so the tests use it as it is.
'use strict';

const EFFECTS = ['read', 'write-local', 'write-external', 'public', 'spends-money'];
const HOSTS = ['main', 'window', 'sandbox', 'remote'];
const SOURCE = /^(core|saved|(pack|connector|mcp|api):.{1,200})$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The two tools every list has: how a chat reaches a tool that isn't loaded (lean) or isn't its own file's (full). */
const FIND = 'find_tools';
const USE = 'use_tool';

const text = (v, max) => String(v == null ? '' : v).slice(0, max);
const words = (list, max = 12) => [...new Set((Array.isArray(list) ? list : []).map((w) => text(w, 40).trim().toLowerCase()).filter(Boolean))].slice(0, max);

/**
 * A record as the registry keeps it, or an error naming what is wrong with it. `d`: what the family gives every record
 * of its own that doesn't say otherwise ({ host, source, tags }).
 */
function clean(r, d = {}) {
  if (!r || typeof r !== 'object') throw new Error('A tool record is an object.');
  const id = text(r.id || r.name, 80);
  if (!ID.test(id)) throw new Error(`“${id}” isn’t a tool id: letters, digits, _ and -, at most 64.`);
  const effect = r.effect || d.effect || 'write-local';
  if (!EFFECTS.includes(effect)) throw new Error(`${id}: “${effect}” isn’t an effect (${EFFECTS.join(', ')}).`);
  const host = r.host || d.host || 'main';
  if (!HOSTS.includes(host)) throw new Error(`${id}: “${host}” isn’t a host (${HOSTS.join(', ')}).`);
  const source = r.source || d.source || 'core';
  if (!SOURCE.test(source)) throw new Error(`${id}: “${source}” isn’t a source (core, pack:<id>, connector:<id>, mcp:<id>, api:<id>, saved).`);
  const schema = r.input_schema || r.inputSchema;
  const input_schema = schema && typeof schema === 'object' && schema.type === 'object' ? schema : { type: 'object', properties: {} };
  // (A saved tool's run() is given by saved/index.cjs: it starts the sandbox for the call.)
  if ((host === 'main' || host === 'sandbox') && typeof r.run !== 'function') throw new Error(`${id}: a tool that runs in ${host === 'main' ? 'the main process' : 'the sandbox'} needs run().`);
  const out = {
    id,
    title: text(r.title, 80) || id.replace(/[_-]+/g, ' '),
    description: text(r.description, 6000),
    input_schema,
    source,
    host,
    effect,
    tags: words([...(d.tags || []), ...(r.tags || [])]),
    needs: words(r.needs, 8)
  };
  if (r.undo) out.undo = text(r.undo, 80);
  // (The outside-text rule, outsideText.cjs: a tool that hands the AI text from strangers, and one that reaches the
  // password store, sign-in codes or email sending.)
  if (['web', 'mail', 'comments', 'no'].includes(r.outside)) out.outside = r.outside;
  if (['passwords', 'codes', 'mail-send'].includes(r.secret)) out.secret = r.secret;
  // (How long one call may take before Kea ends it, when the default doesn't fit: tools/index.cjs.)
  if (Number(r.timeoutMs) > 0) out.timeoutMs = Math.min(60 * 60_000, Number(r.timeoutMs));
  if (r.pinned === true) out.pinned = true;
  // (Kea's own purchase tools ask with the approval card, not the gate's question: logins/checkout.cjs.)
  if (r.approval === 'purchase' && source === 'core') out.approval = 'purchase';
  // (The most one call can cost, in dollars: the gate checks it against the connection's spending cap.)
  if (Number(r.cost) > 0) out.cost = Number(r.cost);
  if (typeof r.run === 'function') out.run = r.run;
  return out;
}

/** A record without what can't cross a process or be shown (its run). */
const plain = ({ run, ...r }) => r;

/** A scope that gets the shared families: an ordinary chat. (Not a chat limited to its own tools, an outside app, or a
 * session that was only given connections or a project.) */
const shared = (scope) => !scope?.only && !scope?.outside && !(!scope?.tab && (scope?.refs || scope?.project));

/**
 * How well a record answers a search: its id, title and tags count most, then its description. 0: not at all.
 * Every word of the query that says something has to be somewhere in the record.
 */
function score(r, query) {
  const all = wordsOf(query);
  // (Words that say nothing about a tool, “read the file for me”, aren't asked of it, unless they are all there is.)
  const q = all.some((w) => !SMALL.has(w)) ? all.filter((w) => !SMALL.has(w)) : all;
  if (!q.length) return 1;
  const each = wordScores(r, q);
  return each.every((n) => n > 0) ? each.reduce((a, n) => a + n, 0) : 0;
}
const wordsOf = (query) => String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
/** What each word of a search finds in a record (0: nothing). */
function wordScores(r, q) {
  const id = r.id.toLowerCase().replace(/[_-]+/g, ' ');
  const title = r.title.toLowerCase();
  const tags = r.tags.join(' ');
  const body = r.description.toLowerCase();
  return q.map((w) => {
    const stem = w.length > 4 ? w.replace(/(ing|es|s)$/, '') : w;
    return (id.includes(stem) ? 4 : 0) + (title.includes(stem) ? 3 : 0) + (tags.includes(stem) ? 3 : 0) + (body.includes(stem) ? 1 : 0);
  });
}
// Words that say nothing about what a tool does: they don't count toward a near match.
const SMALL = new Set('an and are at be by can do for from get how in is it its me my of on or that the this to what which with'.split(' '));
/**
 * How near a record is to a search that no record answers whole: the same counting, over the words it does have
 * (a search written as a sentence has words no tool has: “the tide height at Akaroa right now” still finds the tide
 * tool). 0: fewer than two of the words.
 */
function nearScore(r, query) {
  const q = [...new Set(wordsOf(query))].filter((w) => !SMALL.has(w));
  if (!q.length) return 0;
  const each = wordScores(r, q);
  return each.filter((n) => n > 0).length >= Math.min(2, q.length) ? each.reduce((a, n) => a + n, 0) : 0;
}

/**
 * o.window(scope)      → Promise<records the window hosts for this scope> (windowHost.cjs); none without it
 * o.connected(need)    → whether a connection a record needs is there (default: yes)
 */
function createRegistry(o = {}) {
  const families = new Map(); // owner -> { defaults, records: [] | (scope) => [] | Promise<[]> , when }

  /** Add (or replace) a family's records. `records`: a list, or (scope) => list for ones that depend on who asks. */
  function add(owner, records, defaults = {}) {
    if (!owner) throw new Error('A family needs a name.');
    const d = { host: 'main', source: 'core', ...defaults };
    if (typeof records !== 'function') records = records.map((r) => clean(r, d));
    families.set(String(owner), { defaults: d, records });
    return () => remove(owner);
  }
  const remove = (owner) => families.delete(String(owner));

  /** A list made at listing time, checked record by record: one bad record is left out and said, the rest stay. */
  function checked(owner, list, d) {
    const out = [];
    for (const r of Array.isArray(list) ? list : []) {
      try {
        out.push(clean(r, d));
      } catch (e) {
        o.onError?.(owner, e);
      }
    }
    return out;
  }

  /** The main process's records for a scope. `late`: the families that are built from the others (find_tools), given `soFar`. */
  async function mainRecords(scope, late = false, soFar = []) {
    const out = [];
    for (const [owner, f] of families) {
      if (!!f.defaults.late !== late) continue;
      // (A family may say which scopes it is for; by default the shared ones.)
      const wanted = typeof f.defaults.when === 'function' ? f.defaults.when(scope) : shared(scope);
      if (!wanted) continue;
      let list = f.records;
      if (typeof list === 'function') {
        try {
          list = checked(owner, await list(scope, soFar), f.defaults);
        } catch (e) {
          // (One family failing to list must not take every tool away.)
          o.onError?.(owner, e);
          list = [];
        }
      }
      out.push(...list);
    }
    return out;
  }

  /** Every record for a scope: the main process's, then the window's. The first of a name wins. */
  async function all(scope = {}) {
    // (A run with no Kea tools at all: a one-off question.)
    if (scope.none) return [];
    const main = await mainRecords(scope);
    // (A family that has a scope to itself, `alone` (a connecting run's own chat): the scope is offered that family
    // and nothing else, and the window isn't asked.)
    if ([...families.values()].some((f) => f.defaults.alone && typeof f.defaults.when === 'function' && f.defaults.when(scope))) return main.filter((r) => r.needs.every((n) => (o.connected || (() => true))(n)));
    let win = [];
    if (o.window) {
      try {
        win = checked('window', ((await o.window(scope)) || []).map((r) => ({ ...r, host: 'window' })), { host: 'window', source: 'core' });
      } catch (e) {
        o.onError?.('window', e);
      }
    }
    const seen = new Set();
    const connected = o.connected || (() => true);
    // (A tool the AI saved never takes the place of one of Kea's own with the same name, in any chat.)
    const first = [...main.filter((r) => r.source !== 'saved'), ...win, ...main.filter((r) => r.source === 'saved')].filter((r) => !seen.has(r.id) && seen.add(r.id) && r.needs.every((n) => connected(n)));
    const after = (await mainRecords(scope, true, first)).filter((r) => !seen.has(r.id) && seen.add(r.id));
    return [...after, ...first];
  }

  /** What a scope is offered. mode "full": everything. "lean": the pinned ones (find_tools and use_tool are pinned). */
  async function list(scope = {}, { mode = 'full' } = {}) {
    const records = await all(scope);
    return mode === 'lean' ? records.filter((r) => r.pinned) : records;
  }

  const get = async (scope, id) => (await all(scope)).find((r) => r.id === id) || null;

  /** The best matches for a search, best first. `near`: the closest ones, for a search nothing matches whole. */
  async function find(scope, query, { limit = 12, near = false } = {}) {
    return (await all(scope))
      .filter((r) => r.id !== FIND && r.id !== USE)
      .map((r) => ({ r, s: near ? nearScore(r, query) : score(r, query) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.r.id.localeCompare(b.r.id))
      .slice(0, Math.max(1, Math.min(50, limit)))
      .map((x) => x.r);
  }

  /** The families a scope has, by each record's first tag, with how many tools: "browser (7), sheet (31)". */
  async function familiesOf(scope) {
    const n = new Map();
    for (const r of await all(scope)) {
      if (r.id === FIND || r.id === USE) continue;
      const f = r.tags[0] || r.source;
      n.set(f, (n.get(f) || 0) + 1);
    }
    return [...n].sort((a, b) => a[0].localeCompare(b[0])).map(([family, count]) => ({ family, count }));
  }

  return { add, remove, all, list, get, find, familiesOf, owners: () => [...families.keys()] };
}

/** A record as MCP's tools/list gives it. */
function mcpTool(r) {
  const read = r.effect === 'read';
  return {
    name: r.id,
    title: r.title,
    description: r.description,
    inputSchema: r.input_schema,
    annotations: { title: r.title, readOnlyHint: read, destructiveHint: !read, openWorldHint: r.effect === 'write-external' || r.effect === 'public' || r.effect === 'spends-money' },
    // (A pinned tool stays loaded in an engine that defers the rest behind its own tool search. Claude Code reads
    // this mark; checked with Claude Code 2.1.356 against a stand-in API: five pinned tools loaded, the rest by name.)
    ...(r.pinned ? { _meta: { 'anthropic/alwaysLoad': true } } : {})
  };
}

/** About how many tokens a list of tool definitions costs an engine that sends them all (4 characters a token). */
const tokensOf = (records) => Math.round(JSON.stringify(records.map(mcpTool)).length / 4);

module.exports = { createRegistry, clean, plain, shared, score, mcpTool, tokensOf, EFFECTS, HOSTS, FIND, USE };
