// Kea's tools, as the rest of the main process uses them: the one registry, the one gate, and how a call is run.
// The tool server (server.cjs) lists and calls through here for every engine; so does the window's own loop
// (IPC 'tools:*'). (docs/contracts/stage2.md.)
//
//   list(scope, { mode })              the records a chat is offered ("full" or "lean")
//   call(scope, name, input, { chat }) run one through the gate → { ok, text, image? }
//   find(scope, query)                 search them
'use strict';
const crypto = require('crypto');
const { createRegistry, plain, FIND, USE, tokensOf } = require('./registry.cjs');
const { createGate, classify } = require('./gate.cjs');
const windowHost = require('./windowHost.cjs');
const watchdog = () => require('../engine/watchdog.cjs').main();

let deps = { getWindow: () => null, log: () => {} };
const asks = new Map(); // askId -> { resolve, timer, sender }
// Waits for the person that answered "not yet": chat, tool and input -> { callId, chat, p } (see call()).
const held = new Map();
const STILL_WAITING = 'The person hasn’t answered yet; it is still open in the chat. Nothing is wrong. Meanwhile do what doesn’t depend on it, and get it another way if you can (look it up, search, another tool). To keep waiting, make the same call again, with the same input.';
let personWaitMs = 4 * 60000;
const CONNECT = 'connect_service';
const SETTINGS_WORDS = /Settings → (Connections|Google account)/;
// (A sign-in that ran out, a service's own sign-in, a switch the person set: theirs, in Settings.)
const NOT_THE_AIS = /sign in again|sign-in again|Sign in with a service|switched (it|this connector) off|Press Refresh/i;
const CONNECT_GOOGLE = `You can do this yourself, without sending the person to Settings: ${CONNECT} with service "Google" (and again: true when Google is already connected) asks Google for it; then make this call again.`;
const CONNECT_IT = `You can do this yourself, without sending the person to Settings: ${CONNECT} with the service’s name (and \`name\`, when a particular connection name is looked for) sets it up; then make this call again.`;
const running = new Map(); // callId -> { chat, scope }
const ASK_MS = 25 * 60_000;

// ---------- No call hangs (docs/contracts/stage15.md, section 6) ----------
// Every call has a time limit. A tool that only reads gets a little under five minutes (an engine ends a tool call
// that stays silent for 300 s, and Kea's own words say more than that); one that changes things gets fifteen, since
// cutting a change short is worse than waiting. A record says otherwise with `timeoutMs`. A wait for the person is
// not a call's own time (below). A read that failed in a passing way (nothing came back, a timeout, a 5xx) is tried
// once more; a change is never repeated.
let limits = { readMs: 280_000, changeMs: 15 * 60_000, retryWaitMs: 1500 };
const limitOf = (record) => record.timeoutMs || (record.effect === 'read' ? limits.readMs : limits.changeMs);
const { passing } = require('../logins/ladder.cjs');
const TIMED_OUT = Symbol('timed out');
function within(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((res) => (t = setTimeout(() => res(TIMED_OUT), ms)))]).finally(() => clearTimeout(t));
}
const secondsWords = (ms) => (ms >= 120_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`);
const tookTooLong = (record, ms) => `“${record.title}” didn’t answer in ${secondsWords(ms)}, so Kea stopped waiting for it. ${record.effect === 'read' ? 'Try once more, or get this another way: another tool (find_tools), the service’s own API, the page read as text.' : 'It may still have gone through: check before doing it again.'}`;
/** Run a main-process or sandbox tool inside its time limit, a read once more when it failed in a passing way. */
async function runGuarded(record, run) {
  const ms = limitOf(record);
  const tries = record.effect === 'read' ? 2 : 1;
  for (let attempt = 1; ; attempt++) {
    let out;
    let failed = null;
    try {
      out = await within(Promise.resolve().then(run), ms);
    } catch (e) {
      failed = e;
    }
    if (out === TIMED_OUT) {
      if (attempt < tries) continue;
      return { ok: false, text: tookTooLong(record, ms) };
    }
    if (failed) {
      if (attempt < tries && passing(failed)) {
        await new Promise((r) => setTimeout(r, limits.retryWaitMs));
        continue;
      }
      throw failed;
    }
    return out;
  }
}

/** The gate's question, shown in the chat it is about. null: no one to ask (no window, a hidden chat, no answer). */
function ask({ chat, effect, what, where }) {
  const w = deps.getWindow();
  if (!w || w.isDestroyed() || !windowHost.isReady()) return Promise.resolve(null);
  // (The person's time to answer is not the run's own: the watchdog doesn't count it as a stall.)
  const answered = watchdog().hold(chat);
  return new Promise((resolve) => {
    const askId = crypto.randomUUID();
    const timer = setTimeout(() => {
      asks.delete(askId);
      resolve(null);
    }, ASK_MS);
    asks.set(askId, { resolve, timer, sender: w.webContents });
    w.webContents.send('tools:ask', { askId, chat, effect, what, where });
  }).finally(answered);
}

// What the person typed last in each chat, themselves (the window says so with 'tools:said'; '' for a message Kea
// sent on its own: a button, a pipeline step). A public action that message clearly asked for runs without a question.
// `recent` keeps their last few typed messages: what they asked for two messages ago and are now answering a
// question about ("the short version") is still asked for.
const said = new Map();
const recent = new Map();
const RECENT = 3;
const noteSaid = (chat, text) => {
  const c = String(chat || '');
  if (!c) return;
  if (text) {
    said.set(c, String(text).slice(0, 8000));
    recent.set(c, [...(recent.get(c) || []), String(text).slice(0, 8000)].slice(-RECENT));
  } else said.delete(c);
  if (said.size > 500) said.delete(said.keys().next().value);
  if (recent.size > 500) recent.delete(recent.keys().next().value);
};

// A background job's own chat ("job:<id>", core/jobs): its questions are asked in the chat that started it, and what
// the person said there when they set it going counts as asked for.
let jobChats = { parentOf: () => '', saidFor: () => '', titleOf: () => '', kindOf: () => '' };
const setJobs = (j) => (jobChats = { ...jobChats, ...j });
// Who is told about every call (the run log): { call?({ chat, record, input, out, ms, asked, undo }), foreign?(e), touch?(chat, files) }.
let watcher = {};
const watch = (w) => (watcher = w || {});

/**
 * Whether the person is at a chat: Kea's window is there and the chat is one they talk in (or a job they started
 * from one), not a pipeline's run or a hidden step. Only then may a tool open a window of its own for them (Google's
 * file window, a consent page): an unattended run never opens one.
 */
function personAt(chat) {
  const c = String(chat || '');
  if (!c || /^(pipeline|grade):/.test(c) || jobChats.kindOf(c) === 'pipeline') return false;
  const w = deps.getWindow();
  return !!w && !w.isDestroyed() && windowHost.isReady();
}

let askFn = ask;
// Stage 11 (docs/contracts/stage11.md, section 6): a playbook's reply job has its own rules for what goes out
// (`route`), and a public action nobody is there to approve waits in the outbox (`park`). Both are set by
// core/brain/index.cjs; the outbox runs what the person approved with a pass only it can get (passFor).
let routing = { route: null, park: null };
const setRouting = (r) => (routing = { ...routing, ...r });
const passes = new Set();
const passFor = () => {
  const p = crypto.randomUUID();
  passes.add(p);
  return p;
};
// The connections' limits (connect/caps.cjs main(), set in register(); tests hand one in with _test.setCaps).
let caps = null;
const limitsOf = (need) => (caps ? caps.get(need) : null);
const gate = createGate({
  ask: (q) => {
    const parent = jobChats.parentOf(q.chat);
    return askFn(parent ? { ...q, chat: parent, what: `${q.what} (the background job “${jobChats.titleOf(q.chat)}”)` } : q);
  },
  // (Their last few messages, while the message being answered is one they typed: a turn Kea started on its own
  // (a button, a repair) has nothing they asked for.)
  personSaid: (chat) => (said.has(chat) ? (recent.get(chat) || []).join('\n') : '') || jobChats.saidFor(chat) || '',
  // (A step of a pipeline the person approved: the approval is the permission for what it sends, posts and deletes.)
  standing: (chat) => jobChats.kindOf(chat) === 'pipeline',
  // (What each connection may do and may spend: connect/caps.cjs.)
  limits: (need) => limitsOf(need),
  touch: (chat, files) => watcher.touch?.(chat, files),
  onForeign: (e) => watcher.foreign?.(e),
  route: (a) => (routing.route ? routing.route(a) : null),
  park: (a) => (routing.park ? routing.park(a) : null)
});
const registry = createRegistry({
  // (A run with no Kea tools at all never wakes the window.)
  // (A connection's tool comes from the window with whether it changes anything; how public that change is, by its name.)
  window: async (scope) =>
    (((await windowHost.request('list', { scope })) || {}).tools || []).map((t) => (t && t.effect === 'by-name' ? { ...t, effect: classify(t.id) === 'read' ? 'write-external' : classify(t.id) } : t)),
  onError: (owner, e) => deps.log('tools', `the ${owner} tools couldn’t be listed:`, String(e?.message || e))
});

/** Checks an input against its schema's top level: required fields there, and the right basic types. */
function invalid(record, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'The input wasn’t an object.';
  const schema = record.input_schema || {};
  for (const r of schema.required || []) if (input[r] === undefined) return `Missing “${r}”.`;
  for (const [k, spec] of Object.entries(schema.properties || {})) {
    const v = input[k];
    if (v === undefined || !spec || !spec.type) continue;
    const types = Array.isArray(spec.type) ? spec.type : [spec.type];
    const is = (t) => (t === 'null' ? v === null : t === 'array' ? Array.isArray(v) : t === 'integer' ? Number.isInteger(v) : t === 'number' ? typeof v === 'number' : t === 'object' ? typeof v === 'object' && v !== null && !Array.isArray(v) : typeof v === t);
    if (!types.some(is)) return `“${k}” should be ${types.map((t) => (t === 'integer' ? 'a whole number' : t === 'null' ? 'null' : `a ${t}`)).join(' or ')}.`;
  }
  return null;
}

const list = (scope = {}, opts = {}) => registry.list(scope, opts);
const find = (scope = {}, query = '', opts = {}) => registry.find(scope, query, opts);

/**
 * Run one tool for a scope, through the gate. Never throws: → { ok, text, image? }.
 * `chat`: the chat a question would be asked in (none: an unattended run). `callId`: to stop it with stop().
 */
async function call(scope = {}, name, input, opts = {}) {
  const out = await callOnce(scope, name, input, opts);
  // (A tool's words for a missing connection are written for the person, "… in Settings → Connections". The AI is
  // told it can connect it itself, when the chat has the tool for that: it never sends the person to Settings.)
  if (!out.ok && SETTINGS_WORDS.test(out.text) && !NOT_THE_AIS.test(out.text) && !out.text.includes(CONNECT) && String(name || '') !== CONNECT) {
    const has = await Promise.resolve(registry.get(scope, CONNECT)).catch(() => null);
    if (has) return { ...out, text: `${out.text} ${/Settings → Google account/.test(out.text) ? CONNECT_GOOGLE : CONNECT_IT}` };
  }
  return out;
}
async function callOnce(scope = {}, name, input, { chat = '', callId = crypto.randomUUID(), pass = '' } = {}) {
  // (A pass is used once, and only the outbox has one: never from the window or a tool.)
  const approved = !!pass && passes.delete(pass);
  const started = Date.now();
  const args = input && typeof input === 'object' ? input : {};
  let record = null;
  let asked = false;
  // (A call at work is not a stalled run: the watchdog is told for as long as it runs. Each call has its own limit.)
  const working = watchdog().busy(chat || scope.chat || scope.tab || '');
  const done = (out) => {
    working();
    const o = { ok: !!out.ok, text: String(out.text ?? (out.ok ? 'Done.' : 'Failed.')), ...(out.image ? { image: out.image } : {}) };
    gate.note({ chat, tool: String(name || ''), source: record?.source, host: record?.host, effect: record?.effect, ok: o.ok, ms: Date.now() - started, inBytes: JSON.stringify(args).length, outBytes: o.text.length + (o.image ? String(o.image.dataUrl || '').length : 0), asked });
    // (The run log's step. `undo`: what the tool says its undo tool needs to take this call back; never sent to the AI.)
    if (record) {
      try {
        watcher.call?.({ chat: chat || scope.chat || scope.tab || '', record, input: args, out: o, ms: Date.now() - started, asked, undo: o.ok && record.undo ? { tool: record.undo, input: out.undo && typeof out.undo === 'object' ? out.undo : null } : null });
      } catch {}
    }
    return o;
  };
  try {
    record = await registry.get(scope, String(name || ''));
    if (!record) return done({ ok: false, text: `There’s no tool called ${name} here.${(await registry.get(scope, FIND)) ? ` ${FIND} searches the tools there are.` : ''}` });
    const bad = invalid(record, args);
    if (bad) return done({ ok: false, text: `INVALID_INPUT: ${bad}` });
    const verdict = await gate.check({ record, input: args, chat, scope, approved });
    asked = verdict.asked;
    if (!verdict.allow) return done({ ok: false, text: verdict.text });
    // (What this tool hands back is text from outside: the step has read it from here on. outsideText.cjs.)
    gate.sawOutside(chat, record, scope);
    const approve = async (a) => {
      asked = true;
      return gate.approve({ chat, effect: a?.effect === 'spends-money' ? 'spends-money' : 'public', what: a?.what, where: a?.where, act: a?.act });
    };
    if (record.host === 'main' || record.host === 'sandbox') {
      const out = await runGuarded(record, () => record.run(args, { scope, chat, approve, person: () => personAt(chat), call: (n, i, s) => call(s || scope, n, i, { chat }), find: (q, s, opts) => find(s || scope, q, opts), list: (s, o) => list(s || scope, o) }));
      // (What a call that spends money cost: what the tool said it spent, else the most it says a call costs. Counted
      // against its connection's cap also when the call failed after spending.)
      if (record.effect === 'spends-money' && caps) {
        const said = out && typeof out === 'object' && out.spent != null && Number.isFinite(Number(out.spent)) ? Number(out.spent) : null;
        const usd = said !== null ? said : out && typeof out === 'object' && out.ok === false ? 0 : Number(record.cost) || 0;
        if (usd > 0) for (const n of record.needs) caps.spend(n, usd, record.id);
      }
      return done(out && typeof out === 'object' ? { ok: out.ok !== false, text: out.text, image: out.image, undo: out.undo } : { ok: true, text: String(out ?? 'Done.') });
    }
    if (record.host === 'window') {
      // (ask_person, a sign-in card, a hand-over to the person: the wait is the person's, not a stuck tool. But an
      // engine ends a tool call that stays silent too long (Claude Code: about 300 seconds, whatever its timeout is set
      // to), so the wait answers "not yet" before that and the same call made again goes on waiting for the same card.)
      const person = record.tags.includes('person');
      const key = person ? `${chat}\n${record.id}\n${JSON.stringify(args)}` : '';
      let h = key ? held.get(key) : null;
      if (!h) {
        running.set(callId, { chat, approve });
        h = {
          callId,
          chat,
          p: windowHost
            .request('call', { callId, scope, name: record.id, input: args, chat }, { waitsForPerson: person })
            .then((v) => ({ v }), (e) => ({ e }))
            .finally(() => running.delete(callId))
        };
        if (key) held.set(key, h);
      }
      let timer;
      // (A wait for the person answers "not yet"; anything else in the window has the call's own time limit.)
      const r = await Promise.race([h.p, new Promise((res) => (timer = setTimeout(() => res(null), key ? personWaitMs : limitOf(record))))]);
      clearTimeout(timer);
      if (!r && !key) {
        windowHost.stop(callId);
        return done({ ok: false, text: tookTooLong(record, limitOf(record)) });
      }
      if (!r) return done({ ok: true, text: STILL_WAITING });
      if (key && held.get(key) === h) held.delete(key);
      if (r.e) throw r.e;
      return done(r.v || { ok: false, text: 'The editor gave no answer.' });
    }
    return done({ ok: false, text: `“${record.id}” runs in a ${record.host} host, which this Kea doesn’t have yet.` });
  } catch (e) {
    return done({ ok: false, text: String((e && e.message) || e) });
  }
}

/** Stop a call that is running in the window. */
const stop = (callId) => windowHost.stop(callId);
/** A chat's run ended: a question to the person that nothing waits for any more is closed in the window. */
function release(chat) {
  for (const [key, h] of held) {
    if (h.chat !== chat) continue;
    held.delete(key);
    windowHost.stop(h.callId);
  }
}

/** The families that run in the main process (builtin/families.cjs). */
function addBuiltins() {
  for (const family of require('./builtin/families.cjs')) registry.add(family.owner, family.records, family.defaults);
}

function register(ipcMain, o) {
  deps = { ...deps, ...o };
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  windowHost.register(ipcMain, { getWindow: deps.getWindow, wakeWindow: deps.wakeWindow });
  addBuiltins();
  caps = require('../connect/caps.cjs').main();
  require('../engine/adapter.cjs').hook({
    after: (_id, spec) => {
      const chat = String((spec && spec.chat) || '');
      release(chat);
      // (A run ended: what it read from outside is not the next run's. outsideText.cjs.)
      gate.endStep(chat);
      // (What the run was waiting on the person for in a Kea browser tab stops waiting.)
      require('../logins/browserTools.cjs').release(chat);
      // (And a purchase it was waiting on their approval for is over: nothing is paid for a run that has ended.)
      require('../logins/checkout.cjs').release(chat);
    }
  });

  handleApp(ipcMain, 'tools:list', async (_e, scope, opts) => (await list(scope || {}, opts || {})).map(plain));
  handleApp(ipcMain, 'tools:find', async (_e, scope, query) => (await find(scope || {}, String(query || ''))).map(plain));
  handleApp(ipcMain, 'tools:call', (_e, scope, name, input, opts) => call(scope || {}, name, input, { chat: String(opts?.chat || ''), ...(opts?.call ? { callId: String(opts.call) } : {}) }));
  handleApp(ipcMain, 'tools:stop', (_e, callId) => (stop(String(callId || '')), true));
  handleApp(ipcMain, 'tools:stats', (_e, chat, since) => gate.stats(String(chat || ''), Number(since) || 0));
  // A window tool asking the gate about a stronger effect than its record says, mid-run.
  handleApp(ipcMain, 'tools:approve', async (_e, callId, a) => {
    const r = running.get(String(callId || ''));
    if (!r) return { allow: false };
    return { allow: await r.approve(a || {}) };
  });
  // (What the window's own questions go by: a file or a site the AI opens is only asked about in a run that has read
  // text from outside. src/lib/aiGate.ts.)
  handleApp(ipcMain, 'tools:outside', (_e, chat) => gate.outsideRead(String(chat || '')).length > 0);
  ipcMain.on('tools:said', (e, msg) => {
    const w = deps.getWindow();
    // (Only Kea's own window: a page Kea shows can't say what the person asked for.)
    if (!w || w.isDestroyed() || e.sender !== w.webContents || !msg) return;
    noteSaid(msg.chat, typeof msg.text === 'string' ? msg.text : '');
  });
  ipcMain.on('tools:answer', (e, msg) => {
    const a = asks.get(msg && msg.askId);
    if (!a || e.sender !== a.sender) return;
    asks.delete(msg.askId);
    clearTimeout(a.timer);
    // (allow: true or false; null when the chat has no one in it, a pipeline step's hidden chat.)
    a.resolve(msg.allow === true ? true : msg.allow === false ? false : null);
  });
}

module.exports = { register, registry, gate, list, find, call, STILL_WAITING, stop, release, tokensOf, windowHost, FIND, USE, noteSaid, setJobs, setRouting, passFor, watch, jobOf: (chat) => ({ title: jobChats.titleOf(chat) || '', kind: jobChats.kindOf(chat) || '' }), said: (chat) => said.get(String(chat || '')) || '', saidLately: (chat) => (said.has(String(chat || '')) ? (recent.get(String(chat || '')) || []).join('\n') : ''), personAt, _test: { setPersonWait: (ms) => (personWaitMs = ms), setLimits: (l) => (limits = { ...limits, ...l }), invalid, ask, addBuiltins, setAsk: (fn) => (askFn = fn), setCaps: (c) => (caps = c), approveFor: (callId, a) => running.get(callId).approve(a), setDeps: (o) => (deps = { ...deps, ...o }) } };
