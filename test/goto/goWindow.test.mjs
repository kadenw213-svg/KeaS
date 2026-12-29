// "Take me to …" in the window (src/core/goto/go.ts): opening what was found, and a chat message that only asks to go
// somewhere. The main process's list is a stand-in here; test/goto/goto.test.mjs tests it, and tool.test.mjs the
// AI's tool (go_to).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { bundleWith, src } from '../stubBundle.mjs';

const world = { answers: [], asked: [], did: [], chats: {}, settings: {}, allow: true, tabs: [] };
globalThis.__goWorld = world;
const W = 'globalThis.__goWorld';
const M = await bundleWith(
  "export * from './go';",
  {
    'src/lib/api': `export const api = { goto: async (a) => { ${W}.asked.push(a); const v = ${W}.answers.shift(); return v ? { ok: true, value: v } : { ok: false, error: 'no answer' }; } };`,
    'src/store': `export const useTabs = { getState: () => ({ tabs: ${W}.tabs, setActive: (id) => ${W}.did.push(['tab', id]) }) };`,
    'src/lib/open': `export const openPaths = async (p) => void ${W}.did.push(['file', p[0]]);`,
    'src/lib/openLink': `export const openLink = async (u) => void ${W}.did.push(['url', u]);`,
    'src/lib/util': 'let n = 0; export const uid = () => `u${++n}`;',
    'src/core/settings': `export const openSettings = (s) => void ${W}.did.push(['settings', s]); export const SECTIONS = [{ id: 'voice', label: 'Voice' }]; export const setting = (k) => ${W}.settings[k];`,
    'src/core/chat/store': `export const NOT_A_FILE = new Set(['chat', 'files']); export const patchChat = (id, f) => { const c = (${W}.chats[id] ||= { items: [] }); Object.assign(c, typeof f === 'function' ? f(c) : f); };`,
    'src/core/chat/keep': `export const openChat = async (id) => void ${W}.did.push(['chat', id]);`,
    'src/core/shell/nav': `export const goPlace = (p, a) => (${W}.did.push(['place', p, a]), p !== 'off'); export const goPlaceOn = async (p, a) => void ${W}.did.push(['placeOn', p, a]); export const goWorkspace = async (n, p) => void ${W}.did.push(['workspace', n, p]); export const openNotes = (p, n) => void ${W}.did.push(['note', p, n]);`
  },
  src('src/core/goto')
);
beforeEach(() => Object.assign(world, { answers: [], asked: [], did: [], chats: {}, settings: {}, allow: true, tabs: [{ id: 't1', kind: 'doc', name: 'Essay.docx', path: 'C:\\docs\\Essay.docx' }, { id: 'home', kind: 'chat', name: 'New chat', path: null }] }));

const cand = (id, type, title, target, more = {}) => ({ id, type, title, label: type, target, ...more });
const exam = cand('date:school:ex1', 'date', 'Chapter 4 exam', { go: 'date', pack: 'school', item: 'ex1', day: '2027-01-13', open: { place: 'calendar', args: { item: 'ex1', day: '2027-01-13' } } });
const budget = cand('file:a', 'file', 'Budget 2027.xlsx', { go: 'file', path: 'C:\\pool\\Budget 2027.xlsx' });
const notes = cand('file:b', 'file', 'Budget notes.docx', { go: 'file', path: 'C:\\pool\\Budget notes.docx' });
const answer = (o) => ({ how: 'local', sure: true, pick: null, list: [], ms: 1, go: true, work: false, natural: true, ...o });

test('every kind of target opens the exact place', async () => {
  const open = async (t) => ((world.did = []), [await M.openTarget(t), world.did]);
  assert.deepEqual(await open({ go: 'place', place: 'calendar' }), [true, [['place', 'calendar', undefined]]]);
  assert.deepEqual(await open({ go: 'place', place: 'off' }), [true, [['place', 'off', undefined], ['placeOn', 'off', undefined]]], 'a pack that is off is turned on for it');
  assert.deepEqual(await open({ go: 'settings', section: 'voice' }), [true, [['settings', 'voice']]]);
  assert.deepEqual(await open({ go: 'workspace', name: 'School', pack: 'school' }), [true, [['workspace', 'School', 'school']]]);
  assert.deepEqual(await open({ go: 'file', path: 'C:\\pool\\Budget 2027.xlsx' }), [true, [['file', 'C:\\pool\\Budget 2027.xlsx']]]);
  assert.deepEqual(await open({ go: 'file', path: 'c:\\DOCS\\essay.docx' }), [true, [['tab', 't1']]], 'a file already open comes forward');
  assert.deepEqual(await open({ go: 'tab', tab: 'gone' }), [false, []]);
  assert.deepEqual(await open({ go: 'chat', chat: 'c1' }), [true, [['chat', 'c1']]]);
  assert.deepEqual(await open(exam.target), [true, [['place', 'calendar', { item: 'ex1', day: '2027-01-13' }]]], 'a dated item opens the way its pack says');
  assert.deepEqual(await open({ go: 'date', pack: 'x', item: 'i', day: '2027-01-14' }), [true, [['place', 'calendar', { item: 'i', day: '2027-01-14' }]]]);
  assert.deepEqual(await open({ go: 'note', project: 'Pool', note: 'n1' }), [true, [['note', 'Pool', 'n1']]]);
  assert.deepEqual(await open({ go: 'url', url: 'https://x.example/' }), [true, [['url', 'https://x.example/']]]);
});

test('the window adds its open files and the Settings pages to what can be found, and asks for no AI unless told to', async () => {
  world.answers.push(answer({ how: 'none', sure: false }));
  await M.findPlace('open the essay');
  const [a] = world.asked;
  assert.deepEqual([a.text, a.ai], ['open the essay', false]);
  assert.deepEqual(a.extra.map((c) => [c.id, c.target]), [['tab:t1', { go: 'file', path: 'C:\\docs\\Essay.docx' }], ['setting:voice', { go: 'settings', section: 'voice' }]]);
  // The person switched the AI pick off: never asked for, whoever calls.
  world.settings['goto.ai'] = false;
  world.answers.push(answer({ how: 'none', sure: false }));
  await M.findPlace('open the essay', { ai: true });
  assert.equal(world.asked[1].ai, false);
  // Nothing typed, or no answer: "nothing fits", never an error.
  assert.equal((await M.findPlace('  ')).how, 'none');
  assert.equal((await M.findPlace('x')).how, 'none');
});

test('a chat message that only asks to go somewhere goes there at once and says so in one line', async () => {
  world.answers.push(answer({ pick: exam, list: [exam] }));
  assert.equal(await M.goFromChat('home', 'Take me to my exam due tonight'), true);
  assert.deepEqual(world.did, [['place', 'calendar', { item: 'ex1', day: '2027-01-13' }]]);
  assert.deepEqual(world.chats.home.items.map((i) => [i.kind, i.text]), [['user', 'Take me to my exam due tonight'], ['added', 'Opened Chapter 4 exam']]);
  assert.equal(world.asked.length, 1, 'one question to the list, no AI');
});

test('what is the chat AI’s stays the chat AI’s: other messages, work, nothing found, the switch off', async () => {
  // Not said the way people ask to go somewhere: the list isn't even asked.
  assert.equal(await M.goFromChat('home', 'What should I study first for the exam?'), false);
  assert.equal(world.asked.length, 0);
  // It asks for work too.
  world.answers.push(answer({ pick: budget, list: [budget], work: true }));
  assert.equal(await M.goFromChat('home', 'open the budget and fix the totals'), false);
  // Nothing fits.
  world.answers.push(answer({ how: 'none', sure: false }));
  assert.equal(await M.goFromChat('home', 'open the moon landing footage'), false);
  // Switched off in Settings → AI → Advanced.
  world.settings['goto.chat'] = false;
  assert.equal(await M.goFromChat('home', 'Take me to my exam due tonight'), false);
  assert.deepEqual([world.did, world.chats.home], [[], undefined], 'nothing opened, nothing written in the chat');
});

test('more than one thing fits in a chat: the one small pick, and when that doesn’t settle it the chat AI gets it', async () => {
  world.answers.push(answer({ sure: false, pick: budget, list: [budget, notes] }), answer({ how: 'ai', sure: true, pick: notes, list: [budget, notes], aiMs: 400 }));
  assert.equal(await M.goFromChat('home', 'bring up the budget'), true);
  assert.deepEqual(world.asked.map((a) => a.ai), [false, true]);
  assert.deepEqual(world.did, [['file', 'C:\\pool\\Budget notes.docx']]);
  world.did = [];
  world.chats = {};
  world.answers.push(answer({ sure: false, pick: budget, list: [budget, notes] }), answer({ sure: false, pick: budget, list: [budget, notes], aiTimedOut: true }));
  assert.equal(await M.goFromChat('home', 'bring up the budget'), false);
  assert.deepEqual([world.did, world.chats.home], [[], undefined]);
});

test('what the main process’s go_to asks of the window: its own candidates', () => {
  assert.deepEqual(M.windowCandidates().map((c) => c.id), ['tab:t1', 'setting:voice']);
});
