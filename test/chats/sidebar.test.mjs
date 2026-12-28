// A document's chat, through the real chat loop (lib/assistant.ts with core/chat/keep.ts) against a stand-in main
// process over the real store (electron/core/chats/chats.cjs): a conversation comes back after a "restart", goes on
// in its own session, starts from its recap when continuing would cost more, never reaches another document, and a
// Save as copy branches off into a session of its own. And the policy on continuing a session or starting from a
// recap (src/lib/docChatCore.ts). The store itself is tested in chats.test.mjs. No AI, no network.
//   node --test test/chats/sidebar.test.mjs
import { test } from 'node:test';
import { engineStandIn } from '../engineStandIn.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { bundleWith } from '../stubBundle.mjs';

const require = createRequire(import.meta.url);
const { createChats } = require('../../electron/core/chats/chats.cjs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-chats-sidebar-'));
const doc = (name, text = `the text of ${name}`) => {
  const p = path.join(scratch, 'docs', name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
};
const storeIn = (n) => createChats({ dir: () => path.join(scratch, `store-${n}`) });
const sid = () => crypto.randomUUID();

// ---------- The policy ----------
const C = await bundleWith("export * from './docChatCore';");
test('continue while warm and not huge; after the cache expires only a small one; otherwise the recap', () => {
  const now = 10_000_000_000;
  const min = 60000;
  assert.equal(C.decideStart({ turns: 0 }, {}, now).how, 'new');
  assert.equal(C.decideStart({ turns: 3 }, {}, now).how, 'fresh', 'earlier messages but no session: from the recap');
  assert.equal(C.decideStart({ session: 's', lastAt: now - 4 * min, tokens: 30000, turns: 4 }, {}, now).how, 'resume');
  assert.equal(C.decideStart({ session: 's', lastAt: now - 54 * min, tokens: 100000, turns: 4 }, {}, now).how, 'resume');
  assert.equal(C.decideStart({ session: 's', lastAt: now - 10 * min, tokens: 200000, turns: 4 }, {}, now).how, 'fresh', 'too long to keep reading');
  assert.equal(C.decideStart({ session: 's', lastAt: now - 90 * min, tokens: 30000, turns: 4 }, {}, now).how, 'fresh', 'expired and big');
  assert.equal(C.decideStart({ session: 's', lastAt: now - 90 * min, tokens: 8000, turns: 2 }, {}, now).how, 'resume', 'expired but small');
  assert.equal(C.decideStart({ session: 's', lastAt: now - 90 * min, tokens: 30000, turns: 4 }, { mode: 'resume' }, now).how, 'resume');
  assert.equal(C.decideStart({ session: 's', lastAt: now - 1 * min, tokens: 100, turns: 4 }, { mode: 'fresh' }, now).how, 'fresh');
  assert.equal(C.decideStart({ session: 's', lastAt: now - 20 * min, tokens: 30000, turns: 4 }, { warmMinutes: 10 }, now).how, 'fresh');
  // (Nonsense in Advanced can't switch the policy off.)
  assert.deepEqual(C.cleanPolicy({ warmMinutes: 'abc', maxWarmTokens: -5, mode: 'sometimes' }), { maxWarmTokens: 0 });
  assert.equal(C.tokensOf({ input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 30, output_tokens: 8 }), 140);
});

test('the recap: requests, answers and edits, newest in more detail, within its size', () => {
  const items = [];
  for (let i = 1; i <= 12; i++) items.push({ kind: 'user', text: `Request number ${i} ${'words '.repeat(80)}` }, { kind: 'thinking', text: 'secret reasoning' }, { kind: 'tool', name: `Rewriting paragraph ${i}`, ok: true }, { kind: 'assistant', text: `Answer ${i}: ${'detail '.repeat(300)}` });
  items.push({ kind: 'ask', text: 'Which one?', ask: { question: 'Which thesis?', answer: 'The second' } });
  const r = C.recapOf(items, 3000);
  assert.ok(r.length <= 3000, `${r.length}`);
  assert.ok(r.includes('Request number 12'));
  assert.ok(r.includes('The second'));
  assert.ok(r.includes('Rewriting paragraph 12'));
  assert.ok(!r.includes('secret reasoning'));
  assert.ok(/earlier exchanges not shown/.test(r));
  assert.equal(C.recapOf([]), '');
  assert.ok(C.recapBlock('x').startsWith('[Earlier in this conversation'));
  // (Switching AIs, 2026-12-28: the recap is read by whichever AI carries the chat on, so it names none, and it says
  // "about this file" only for a chat that is beside one.)
  const small = C.recapOf([{ kind: 'user', text: 'The code word is HERON-42.' }, { kind: 'tool', name: 'read_project_file', ok: true }, { kind: 'assistant', text: 'Noted.' }, { kind: 'ask', text: '', ask: { question: 'Which month?', answer: 'April' } }]);
  assert.equal(small, 'Person: The code word is HERON-42.\nAssistant: Noted.\nSteps taken: read_project_file\nAssistant asked: Which month? (answer: April)');
  for (const text of [r, small, C.recapBlock(small), C.recapBlock(small, 'document')]) assert.doesNotMatch(text, /Claude|Codex|Gemini/, 'no AI is named');
  assert.doesNotMatch(C.recapBlock(small), /this file|the file\b/, 'a plain chat is about no file');
  assert.match(C.recapBlock(small), /^\[Earlier in this conversation, before it was continued here/);
  assert.match(C.recapBlock(small, 'document'), /^\[Earlier in this conversation about this document, before it was continued here .*Read the document again with your tools/);
  assert.match(C.recapBlock(small, 'pipeline'), /“Person” is the person you are talking with, “Assistant” is the AI that was answering them/);
  assert.equal(C.unseenBlock([]), '');
  assert.match(C.unseenBlock([' Make it bold ', 'and shorter']), /^\[The person's last message before this one was “Make it bold”, then “and shorter” They pressed Stop right after/);
  assert.ok(C.unseenBlock(['x'.repeat(9000)]).length < 2300);
});

// ---------- The real sidebar loop ----------
const stores = { s: storeIn('app') };
const sent = [];
const listeners = new Set();
let holdRun = null; // (a run that works until the test lets it go, and is then stopped)
let usageOf = () => ({ input_tokens: 3, cache_read_input_tokens: 2000, cache_creation_input_tokens: 400, output_tokens: 50 });
globalThis.window ||= globalThis;
globalThis.addEventListener ||= () => {};
globalThis.removeEventListener ||= () => {};
globalThis.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.__dcApi = {
  tools: { said() {} }, // (what the person typed, for the gate: assistant.ts noteTyped)
  aiEngine: engineStandIn(async (id, req, print) => {
    sent.push(req);
    const session = req.resume && !req.fork ? req.resume : sid();
    if (holdRun) return await holdRun(), { session, stopped: true };
    const u = usageOf(req);
    print({ type: 'assistant', session_id: session, message: { id: `m-${id}`, content: [{ type: 'text', text: `answer to ${req.content.at(-1).text.split('\n').at(-1)}` }], usage: u } });
    print({ type: 'result', usage: u, num_turns: 1 });
    return { session };
  }),
  assistant: {
    send: async () => ({ error: 'test: plan only' }),
    stop: async () => true
  },
  usage: { add: async () => {} },
  // (The window's two channels, as electron/core/chats/index.cjs and the vault answer them.)
  chats: async (op, a = {}) => {
    const s = stores.s;
    try {
      const value =
        op === 'list' ? s.list(a) : op === 'get' ? s.get(a.id) : op === 'forFile' ? s.forFile(a.key) : op === 'put' ? s.put(a.id || '', a.rec || {}, { ...(typeof a.project === 'string' ? { project: a.project } : {}), ...(a.title ? { title: a.title, named: !!a.named } : {}), ...(a.about !== undefined ? { about: a.about } : {}) })
        : op === 'rename' ? s.rename(a.id, a.title) : op === 'move' ? s.move(a.id, a.project) : op === 'remove' ? s.remove(a.id) : op === 'fileMoved' ? s.fileMoved(a.from, a.to, { copy: !!a.copy }) : null;
      return { ok: true, value };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  },
  onChats: () => () => {},
  vault: async (op) => ({ ok: true, value: op === 'prompt' ? { text: '' } : null }),
  onVault: () => () => {}
};
globalThis.api = globalThis.__dcApi; // (window.api: the chats and the vault are called on it directly)
const M = await bundleWith(
  ["export { ask, clear, stop } from './assistant';", "export { useTabs, editorRegistry } from '../store';", "export { chatOf, patchChat, useAssistant } from '../core/chat/store';", "export { useSettings } from '../core/settings';", "export { restoreFileChat } from '../core/chat/keep';"].join('\n'),
  {
    'src/lib/api': 'export const api = new Proxy({}, { get: (_t, k) => (k in globalThis.__dcApi ? globalThis.__dcApi[k] : async () => { throw new Error("test: api." + String(k) + " isn’t here"); }) });',
    'src/lib/homeBoard': 'export const postFeed = (f) => f; export const forgetFeed = () => {};'
  }
);
M.useSettings.setState((s) => ({ values: { ...s.values, 'ai.model': 'claude-opus-5-5', 'assistant.autoLook': false } }));
const settle = () => new Promise((r) => setTimeout(r, 400));
const open = (p) => {
  const id = M.useTabs.getState().addTab({ kind: 'document', name: path.basename(p), path: p, data: null });
  M.editorRegistry.set(id, { save: async () => true, ai: { noun: 'document', getDocument: async () => ({ full: fs.readFileSync(p, 'utf8'), sections: [] }), context: () => `[Open document: ${path.basename(p)}]` } });
  return id;
};
const closeAll = () => {
  for (const t of M.useTabs.getState().tabs) if (t.id !== 'home') M.useTabs.getState().closeTab(t.id);
  M.useAssistant.setState({ chats: {} });
};
const lastSent = () => sent.at(-1);
const textOf = (req) => req.content.map((b) => b.text || '').join('\n');

test('a document’s conversation comes back after a restart and goes on in its own session; another document’s never mixes in', async () => {
  const a = doc('History essay.txt');
  const b = doc('Lab report.txt');
  let ta = open(a);
  let tb = open(b);
  await M.ask(ta, 'Thesis about the Roman roads', { via: 'plan' });
  const SA = M.chatOf(ta).planSession;
  assert.equal(lastSent().resume, undefined, 'the first message starts a session');
  await M.ask(tb, 'Lab question about titration', { via: 'plan' });
  const SB = M.chatOf(tb).planSession;
  assert.notEqual(SA, SB);
  await M.ask(ta, 'Second message in history', { via: 'plan' });
  assert.equal(lastSent().resume, SA, 'warm: the same session goes on');
  await settle();
  // Kea restarts: every tab and chat gone, the documents opened again.
  closeAll();
  ta = open(a);
  tb = open(b);
  await settle();
  assert.equal(M.chatOf(ta).planSession, SA);
  assert.ok(M.chatOf(ta).items.some((i) => i.text === 'Second message in history'));
  assert.ok(!M.chatOf(ta).items.some((i) => /titration/.test(i.text || '')));
  assert.ok(!M.chatOf(tb).items.some((i) => /Roman/.test(i.text || '')));
  await M.ask(ta, 'Third message in history', { via: 'plan' });
  assert.equal(lastSent().resume, SA, 'continued after the restart (still warm)');
  assert.ok(!/titration/.test(textOf(lastSent())));
  await M.ask(tb, 'Lab follow-up', { via: 'plan' });
  assert.equal(lastSent().resume, SB);
  assert.ok(!/Roman/.test(textOf(lastSent())));
});

test('a message typed just before Stop is in the chat but not in the session: the next message says what it was, once', async () => {
  const ta = open(doc('Stopped essay.txt'));
  await M.ask(ta, 'First request', { via: 'plan' });
  const S = M.chatOf(ta).planSession;
  let letGo;
  holdRun = () => new Promise((r) => (letGo = r));
  const working = M.ask(ta, 'Add a conclusion', { via: 'plan' });
  for (let i = 0; i < 200 && !(M.chatOf(ta).reqId && letGo); i++) await new Promise((r) => setTimeout(r, 10));
  await M.ask(ta, 'And make the first heading bold.');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(globalThis.__dcApi.aiEngine.sends.at(-1).content[0].text, 'And make the first heading bold.', 'it went into the working run');
  M.stop(ta);
  holdRun = null;
  letGo();
  await working;
  assert.ok(M.chatOf(ta).items.some((i) => i.kind === 'user' && i.text === 'And make the first heading bold.'), 'the person still sees it');
  await M.ask(ta, 'What did I ask for last?', { via: 'plan' });
  assert.equal(lastSent().resume, S, 'the same session goes on');
  assert.match(textOf(lastSent()), /last message before this one was “And make the first heading bold\.” They pressed Stop/);
  assert.equal(lastSent().content.at(-1).text.split('\n').at(-1), 'What did I ask for last?', 'the new message is still last');
  await M.ask(ta, 'And now?', { via: 'plan' });
  assert.doesNotMatch(textOf(lastSent()), /pressed Stop/, 'said once');
  // (A message that went into a run which ended by itself was answered there: nothing to say.)
  let end;
  holdRun = () => new Promise((r) => (end = r));
  const again = M.ask(ta, 'Shorten it', { via: 'plan' });
  for (let i = 0; i < 200 && !(M.chatOf(ta).reqId && end); i++) await new Promise((r) => setTimeout(r, 10));
  await M.ask(ta, 'And fix the spelling.');
  await new Promise((r) => setTimeout(r, 50));
  holdRun = null;
  end();
  await again;
  await M.ask(ta, 'Thanks', { via: 'plan' });
  assert.doesNotMatch(textOf(lastSent()), /pressed Stop/);
});

test('expired and long: a new session from the recap (and the file’s context again); small: continued', async () => {
  const a = doc('Long paper.txt');
  const ta = open(a);
  await M.ask(ta, 'First point about glaciers', { via: 'plan' });
  await M.ask(ta, 'Second point about moraines', { via: 'plan' });
  const S = M.chatOf(ta).planSession;
  // An hour and a half later, the conversation 60k tokens long.
  M.patchChat(ta, { planAt: Date.now() - 90 * 60000, planTokens: 60000 });
  await M.ask(ta, 'Third point about fjords', { via: 'plan' });
  const req = lastSent();
  assert.equal(req.resume, undefined, 'not continued: it would send 60k tokens again');
  assert.match(req.content[0].text, /^\[Earlier in this conversation/);
  assert.match(req.content[0].text, /glaciers/);
  assert.match(req.content[0].text, /moraines/);
  assert.notEqual(M.chatOf(ta).planSession, S, 'the new session is kept from now on');
  const S2 = M.chatOf(ta).planSession;
  await M.ask(ta, 'Fourth point', { via: 'plan' });
  assert.equal(lastSent().resume, S2);
  assert.ok(!/^\[Earlier in this conversation/.test(lastSent().content[0].text || ''), 'the recap is given once');
  // Small and expired: continued.
  M.patchChat(ta, { planAt: Date.now() - 90 * 60000, planTokens: 5000 });
  await M.ask(ta, 'Fifth point', { via: 'plan' });
  assert.equal(lastSent().resume, S2);
  // Turned to "always continue" in Advanced.
  M.useSettings.setState((s) => ({ values: { ...s.values, 'assistant.docChatStart': 'resume' } }));
  M.patchChat(ta, { planAt: Date.now() - 900 * 60000, planTokens: 500000 });
  await M.ask(ta, 'Sixth point', { via: 'plan' });
  assert.equal(lastSent().resume, S2);
  M.useSettings.setState((s) => ({ values: { ...s.values, 'assistant.docChatStart': 'auto' } }));
});

test('Save as: the copy branches off into its own session; the original goes on in its own', async () => {
  const a = doc('Story.txt');
  const ta = open(a);
  await M.ask(ta, 'Make the opening punchier', { via: 'plan' });
  const S = M.chatOf(ta).planSession;
  await settle();
  // Save as: the tab now shows the copy; the original stays where it was.
  const copy = doc('Story v2.txt');
  M.useTabs.getState().updateTab(ta, { path: copy, name: 'Story v2.txt' });
  await settle();
  await M.ask(ta, 'Now the ending', { via: 'plan' });
  assert.equal(lastSent().resume, S);
  assert.equal(lastSent().fork, true, 'branches off');
  const S2 = M.chatOf(ta).planSession;
  assert.notEqual(S2, S);
  await M.ask(ta, 'And the title', { via: 'plan' });
  assert.equal(lastSent().resume, S2);
  assert.equal(lastSent().fork, undefined, 'only once');
  await settle();
  // The original, reopened, goes on in the first session, unbranched.
  const to = open(a);
  await settle();
  assert.equal(M.chatOf(to).planSession, S);
  await M.ask(to, 'Original again', { via: 'plan' });
  assert.equal(lastSent().resume, S);
  assert.equal(lastSent().fork, undefined);
});

test('New conversation forgets the kept one; turned off, nothing is kept or brought back', async () => {
  const a = doc('Notes.txt');
  const ta = open(a);
  await M.ask(ta, 'Something', { via: 'plan' });
  await settle();
  assert.ok(stores.s.forFile(a));
  M.clear(ta);
  await settle();
  assert.equal(stores.s.forFile(a), null);
  M.useSettings.setState((s) => ({ values: { ...s.values, 'assistant.docChats': false } }));
  const b = doc('Private.txt');
  const tb = open(b);
  await M.ask(tb, 'Keep nothing', { via: 'plan' });
  await settle();
  assert.equal(stores.s.forFile(b), null);
  M.useSettings.setState((s) => ({ values: { ...s.values, 'assistant.docChats': true } }));
});

// (Switching AIs, 2026-12-28. Reproduced: with Codex chosen, Claude Code signed out and "Building pipelines" set to
// Claude, a message in a pipeline's chat went to Claude Code and failed with its sign-in message. The fallback for
// background jobs didn't cover it: the builder's chat runs in the window.)
test('the pipeline builder’s AI isn’t signed in any more: the chosen AI builds, and the chat says so once', async () => {
  const before = M.useSettings.getState().values;
  M.useSettings.setState((s) => ({ values: { ...s.values, 'ai.engine': 'codex', 'ai.model': '', 'pipelines.ai.building': 'plan:claude-opus-5-5' } }));
  let status = { installed: true, loggedIn: false };
  globalThis.__dcApi.assistant.planStatus = async () => status;
  const tab = M.useTabs.getState().addTab({ kind: 'flow', name: 'Club digest', path: null, data: null });
  M.editorRegistry.set(tab, { save: async () => true, ai: { noun: 'pipeline', feature: 'pipeline:builder-chat', getDocument: async () => ({ full: '', sections: [] }), context: () => '[Open pipeline: Club digest]' } });
  const notes = () => M.chatOf(tab).items.filter((i) => i.kind === 'note').map((i) => i.text);
  try {
    await M.ask(tab, 'Add a step that counts the books');
    assert.equal(lastSent().engine, 'codex', 'it ran on the AI chosen now');
    assert.deepEqual(notes(), ['On Codex, because Claude Code isn’t signed in on this PC.']);
    assert.ok(!M.chatOf(tab).items.some((i) => i.kind === 'error'), 'and didn’t fail with the other AI’s sign-in message');
    const at = M.chatOf(tab).items.map((i) => i.kind);
    assert.equal(at.indexOf('note'), at.indexOf('user') + 1, 'the line is under the person’s message');
    await M.ask(tab, 'And name it Count');
    assert.equal(lastSent().engine, 'codex');
    assert.equal(notes().length, 1, 'said once, not with every message');
    assert.equal(M.useSettings.getState().values['pipelines.ai.building'], 'plan:claude-opus-5-5', 'the setting is left as it is');
    // Claude Code is signed in again: the builder is Claude again, and nothing more is said.
    status = { installed: true, loggedIn: true };
    await M.ask(tab, 'Now run it weekly');
    assert.equal(lastSent().engine, 'claude-code');
    assert.equal(notes().length, 1);
    // Not set up at all: the line says that.
    status = { installed: false, loggedIn: false };
    await M.ask(tab, 'One more');
    assert.equal(lastSent().engine, 'codex');
    assert.equal(notes().at(-1), 'On Codex, because Claude Code isn’t set up on this PC.');
    // With Claude Code chosen there is nowhere else to go: the request goes to it as before, with no line.
    M.useSettings.setState((s) => ({ values: { ...s.values, 'ai.engine': 'claude-code' } }));
    status = { installed: true, loggedIn: false };
    await M.ask(tab, 'Last one');
    assert.equal(lastSent().engine, 'claude-code');
    assert.equal(notes().length, 2);
  } finally {
    delete globalThis.__dcApi.assistant.planStatus;
    M.useSettings.setState({ values: before });
  }
});

test('the plan command line branches off only when asked', () => {
  const electron = require('../worker/electronStub.cjs');
  electron._paths.userData = scratch;
  const plan = require('../../electron/core/engine/claudeCodeEngine.cjs');
  const S = sid();
  const args = plan.planArgs({ system: 's', resume: S, fork: true }, '{}');
  assert.deepEqual(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 3), ['--resume', S, '--fork-session']);
  assert.ok(!plan.planArgs({ system: 's', resume: S }, '{}').includes('--fork-session'));
  assert.ok(!plan.planArgs({ system: 's', fork: true }, '{}').includes('--fork-session'), 'nothing to branch from');
});
