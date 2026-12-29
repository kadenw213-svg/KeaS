// go_to, the AI's "take me to" (electron/core/goto/tool.cjs; docs/contracts/stage18.md, section 6): the person
// describes where they want to be and never gives an address. The list is the real one (index.cjs, resolve.cjs) over
// stand-in things; Kea's window, its browser and the School pack are stand-ins that record what they were asked.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const G = require('../../electron/core/goto/index.cjs');
const R = require('../../electron/core/goto/resolve.cjs');
const T = require('../../electron/core/goto/tool.cjs');
const { createRegistry, score } = require('../../electron/core/tools/registry.cjs');

const parts = {
  packs: () => [{ id: 'school', name: 'School', loaded: true, manifest: { places: [{ id: 'school', label: 'Classes' }], screens: [] } }],
  spaces: () => [{ name: 'Shop', dir: 'C:\\spaces\\Shop' }],
  // (Kea names a new chat after its first message. c2 is the chat that is asking; c3 is an earlier chat that was only
  // someone asking to go somewhere; c4 began that way and went on.)
  chats: () => [
    { id: 'c1', title: 'Planning the spring sale', project: 'Shop', updatedAt: 1, turns: 6 },
    { id: 'c2', title: 'which is the college site', project: '', updatedAt: 9, turns: 1 },
    { id: 'c3', title: 'open my bank', project: '', updatedAt: 8, turns: 1 },
    { id: 'c4', title: 'Find a laptop for the shop', project: 'Shop', updatedAt: 7, turns: 5 }
  ],
  recent: () => [
    { path: 'C:\\spaces\\Shop\\Budget 2027.xlsx', name: 'Budget 2027.xlsx', openedAt: 5 },
    { path: 'C:\\spaces\\Shop\\Trip plan.docx', name: 'Trip plan.docx', openedAt: 4 },
    { path: 'C:\\spaces\\Shop\\Trip photos.docx', name: 'Trip photos.docx', openedAt: 3 }
  ],
  roots: () => [],
  dates: async () => [],
  vault: () => ({ projects: () => [], memory: { list: () => [], read: () => null } }),
  // (A sign-in saved for a site: found by its address, never the user name.)
  logins: () => [{ site: 'instagram.com', username: 'never-shown' }],
  // (What the School pack offers: the class site, by the words people use for it.)
  offered: () => [[{ title: 'School: Class site', names: ['College site', 'University site', 'Course site', 'Student portal', 'D2L', 'Brightspace'], also: 'school class classes courses', hint: 'learn.college.example', url: 'https://learn.college.example/d2l/home' }]]
};

const world = { said: '', outside: false, did: [], windowReady: true, ownBrowser: false, classSite: true, tabs: [], page: {}, allow: true, asked: [] };
const goto = G.createGoto({ sources: G.realSources(parts) });
T._test.setDeps({
  goto: () => goto,
  said: () => world.said,
  readOutside: () => world.outside,
  windowReady: () => world.windowReady,
  window: async (a) => {
    if (a.op === 'extras') return { extra: [{ id: 'setting:voice', type: 'setting', title: 'Settings: Voice', also: 'settings', target: { go: 'settings', section: 'voice' } }], skip: a.chat === 'tab7' ? ['chat:c2'] : [] };
    world.did.push(['window', a.target]);
    return { ok: a.target.go !== 'tab' };
  },
  front: () => world.did.push(['front']),
  browser: () => ({
    list: () => world.tabs,
    read: async (tab) => ({ tab, url: world.tabs.find((t) => t.tab === tab).url, ...world.page }),
    open: async (url) => (world.did.push(['browser', url]), { tab: 3, url, ...world.page }),
    show: (tab) => world.did.push(['show', tab])
  }),
  stops: (p) => (p.status === 403 ? 'The site refused Kea (HTTP 403).' : ''),
  packShow: async (url) => (world.classSite && /learn\.college\.example/.test(url) ? (world.did.push(['class-site', url]), true) : false),
  ownBrowser: () => world.ownBrowser,
  openOutside: async (url) => void world.did.push(['outside', url]),
  addressOf: (url) => String(url).replace(/[?#].*$/, '')
});
beforeEach(() => Object.assign(world, { said: '', outside: false, did: [], windowReady: true, ownBrowser: false, classSite: true, tabs: [], page: {}, allow: true, asked: [] }));

const ctx = (chat = 'call:abc123def') => ({ chat, scope: { tab: chat, call: true }, approve: async (a) => (world.asked.push(a), world.allow) });
const go = (input, c) => T.run(input, c || ctx());
const text = (r) => (typeof r === 'string' ? r : r.text);

test('found by search from the words people use, pinned, and offered to a chat and a call but not to a run nobody watches', async () => {
  const rec = T.family.records[0];
  assert.deepEqual([rec.id, rec.effect, rec.pinned, rec.input_schema.required], ['go_to', 'read', true, ['what']]);
  const r = createRegistry({});
  r.add(T.family.owner, T.family.records, T.family.defaults);
  for (const q of ['open', 'go to', 'take me to', 'show me', 'open a website', 'bring up a file', 'show my calendar', 'navigate']) {
    assert.deepEqual((await r.find({ tab: 't1' }, q)).map((x) => x.id), ['go_to'], q);
    assert.ok(score((await r.all({ tab: 't1' }))[0], q) > 0);
  }
  const offered = async (scope) => (await r.list(scope, { mode: 'lean' })).map((x) => x.id);
  assert.deepEqual(await offered({ tab: 't1' }), ['go_to'], 'a chat, on every engine (the lean list too)');
  assert.deepEqual(await offered({ tab: 'call:abc123def', call: true }), ['go_to'], 'a call with nothing in front');
  assert.deepEqual(await offered({ tab: 'doc1', call: true }), ['go_to'], 'a call with a file in front');
  for (const scope of [{ tab: 'pipeline:x' }, { tab: 'job:1' }, { outside: true }, { tab: 't1', only: true }, { project: 'C:\\p' }, { refs: ['mcp:a#*'] }]) assert.deepEqual(await offered(scope), [], JSON.stringify(scope));
  assert.equal((await go({ what: 'my calendar' }, ctx('job:42'))).ok, false, 'and it runs for no one');
  assert.deepEqual(world.did, []);
});

test('a place in Kea, by what it is called: it opens in Kea’s window, which comes forward', async () => {
  assert.match(text(await go({ what: 'show me my calendar' })), /^Opened Calendar \(place in Kea\)\. It is in front of the person now\.$/);
  assert.deepEqual(world.did, [['window', { go: 'place', place: 'calendar' }], ['front']]);
  // What only the window knows is asked for and found: a Settings page.
  world.did = [];
  assert.match(text(await go({ what: 'voice settings' })), /^Opened Settings: Voice/);
  assert.deepEqual(world.did[0], ['window', { go: 'settings', section: 'voice' }]);
});

test('a file, by its name and kind: opened in Kea, with how to work in it', async () => {
  const r = text(await go({ what: 'open the budget spreadsheet' }));
  assert.match(r, /^Opened Budget 2027\.xlsx \(file\)\. It is in front of the person now\. To read or change it, use find_tools and use_tool with `file`/);
  assert.deepEqual(world.did, [['window', { go: 'file', path: 'C:\\spaces\\Shop\\Budget 2027.xlsx' }], ['front']]);
});

test('“my school site”: the class site the School pack offers, in its own signed-in window', async () => {
  const r = text(await go({ what: 'open my school site' }));
  assert.match(r, /^Opened School: Class site for the person in its own window in front of them, where Kea signs them in\./);
  assert.match(r, /browser_tabs gives its number/);
  assert.deepEqual(world.did, [['class-site', 'https://learn.college.example/d2l/home']]);
  // Typed in a new chat, which Kea has just named after the message: that chat is never the answer.
  // (Seen in the real app, 2026-12-28: the chat opened itself and the AI then asked for the site's address.)
  world.did = [];
  assert.match(text(await go({ what: 'the college site' }, ctx('tab7'))), /^Opened College site/);
  assert.deepEqual(world.did, [['class-site', 'https://learn.college.example/d2l/home']]);
  assert.equal((await goto.resolve({ text: 'the college site', ai: false })).sure, false, 'without that, the chat ties with the site');
  // Nor is an earlier chat that was only someone asking to go somewhere; one that went on is still found.
  assert.match(text(await go({ what: 'open my bank' })), /^Nothing Kea keeps is called/);
  assert.match(text(await go({ what: 'the laptop chat' })), /^Opened Find a laptop for the shop \(chat\)/);
  // (The same thing by other names.)
  for (const what of ['take me to the class site', 'go to my university site', 'my d2l']) {
    world.did = [];
    await go({ what });
    assert.deepEqual(world.did, [['class-site', 'https://learn.college.example/d2l/home']], what);
  }
});

test('“my Instagram page”: a site Kea has a sign-in for opens in a tab of Kea’s browser the person can see', async () => {
  world.page = { signIn: true, saved: true };
  const r = text(await go({ what: 'go to my Instagram page' }));
  assert.match(r, /^Opened instagram\.com in Kea’s browser, tab 3 \(https:\/\/instagram\.com\), in front of the person\./);
  assert.match(r, /Kea has their sign-in for this site saved: call browser_sign_in now/);
  assert.match(r, /browser_read, browser_click and browser_type with this tab/);
  assert.deepEqual(world.did, [['browser', 'https://instagram.com'], ['show', 3]]);
  assert.doesNotMatch(r, /never-shown/);
  // A tab already on it comes forward as it is.
  world.did = [];
  world.tabs = [{ tab: 2, url: 'https://instagram.com', own: '' }];
  world.page = {};
  assert.match(text(await go({ what: 'my instagram' })), /tab 2 /);
  assert.deepEqual(world.did, [['show', 2]]);
  // A site that refuses Kea is said, not hidden.
  world.tabs = [];
  world.page = { status: 403 };
  assert.match(text(await go({ what: 'my instagram' })), /The site refused Kea \(HTTP 403\)\./);
});

test('nothing Kea keeps fits: the AI is told to work the site out and never to ask for an address; then it opens the address it gives', async () => {
  const none = text(await go({ what: 'open my bank' }));
  assert.match(none, /^Nothing Kea keeps is called “open my bank”, so nothing was opened yet\. Don’t ask the person for an address/);
  assert.match(none, /call go_to again with `url`/);
  assert.match(none, /never for a link\.$/);
  assert.deepEqual(world.did, []);
  const r = text(await go({ what: 'my bank', url: 'mybank.example' }));
  assert.match(r, /^Opened mybank\.example in Kea’s browser, tab 3/);
  assert.deepEqual(world.did, [['browser', 'https://mybank.example/'], ['show', 3]]);
  // Not an address: said, nothing opens.
  world.did = [];
  for (const url of ['my bank', 'file:///C:/x', 'localhost']) assert.equal((await go({ what: 'x', url })).ok, false, url);
  assert.deepEqual(world.did, []);
  assert.deepEqual([T.addressFrom('instagram.com'), T.addressFrom('https://www.example.com/a?b=1'), T.addressFrom('javascript:alert(1)')], ['https://instagram.com/', 'https://www.example.com/a?b=1', '']);
});

test('several things fit: nothing opens, the AI gets the few and picks with `choose`; no second AI is asked', async () => {
  const listed = text(await go({ what: 'the trip document' }));
  assert.match(listed, /^More than one thing fits, so nothing was opened:\n/);
  assert.match(listed, /- file:c:\\spaces\\shop\\trip plan\.docx: Trip plan\.docx \(file, /);
  assert.match(listed, /- file:c:\\spaces\\shop\\trip photos\.docx: Trip photos\.docx \(file, /);
  assert.match(listed, /Call go_to again with the same `what` and `choose`/);
  assert.deepEqual(world.did, []);
  assert.match(text(await go({ what: 'the trip document', choose: 'file:c:\\spaces\\shop\\trip photos.docx' })), /^Opened Trip photos\.docx/);
  assert.deepEqual(world.did[0], ['window', { go: 'file', path: 'C:\\spaces\\Shop\\Trip photos.docx' }]);
});

test('what a page says is not the person asking: in a run that has read outside text, only their own words open a file or a signed-in window unasked', async () => {
  world.outside = true;
  // They said it (out loud, a call counts as having read the web from its start; speech rarely starts with the verb).
  world.said = 'um okay so can you pull up the budget spreadsheet';
  assert.match(text(await go({ what: 'the budget spreadsheet' })), /^Opened Budget 2027\.xlsx/);
  assert.deepEqual(world.asked, []);
  // Answering "which one?" is still their asking: the last few things they said count (tools.saidLately).
  world.said = 'open the trip document\nthe photos one';
  await go({ what: 'trip photos document' });
  assert.deepEqual(world.asked, []);
  // They didn't: a file is asked about, beside the call or in the chat (the gate's question).
  world.said = 'what does this page say';
  world.did = [];
  world.allow = false;
  assert.equal(text(await go({ what: 'the budget spreadsheet' })), 'The person didn’t allow opening that file.');
  assert.deepEqual([world.asked.map((a) => [a.effect, a.what, a.where]), world.did], [[['public', 'Open “Budget 2027.xlsx” for you', 'C:\\spaces\\Shop\\Budget 2027.xlsx']], []]);
  world.allow = true;
  assert.match(text(await go({ what: 'the budget spreadsheet' })), /^Opened Budget 2027\.xlsx/);
  // A place in Kea needs no asking, and neither does a site from Kea's own list.
  world.asked = [];
  await go({ what: 'my calendar' });
  await go({ what: 'my school site' });
  assert.deepEqual(world.asked, []);
  // An address the AI wrote never loads in the signed-in class-site window unless they asked to go somewhere.
  world.did = [];
  await go({ what: 'x', url: 'https://learn.college.example/d2l/le/1?leak=secret' });
  assert.deepEqual(world.did.map((d) => d[0]), ['browser', 'show'], 'Kea’s browser, as browser_open would');
  world.said = 'take me to my quiz page';
  world.did = [];
  await go({ what: 'quiz page', url: 'https://learn.college.example/d2l/quizzes' });
  assert.deepEqual(world.did, [['class-site', 'https://learn.college.example/d2l/quizzes']]);
  assert.equal(R.asksToGo('Then email Dana the notes.'), false);
});

test('“open pages in my own browser” is kept; with Kea’s window not up the list is still answered', async () => {
  world.ownBrowser = true;
  assert.match(text(await go({ what: 'my instagram' })), /^Opened instagram\.com in the person’s own browser, as they chose in Settings\./);
  assert.deepEqual(world.did, [['outside', 'https://instagram.com']]);
  world.ownBrowser = false;
  world.windowReady = false;
  world.did = [];
  assert.match(text(await go({ what: 'my instagram' })), /^Opened instagram\.com in Kea’s browser/);
  assert.match(text(await go({ what: 'voice settings' })), /^Nothing Kea keeps is called/, 'a Settings page is the window’s to offer');
});

test('the real sources: a pack’s offered places are in the list with the rest', async () => {
  const r = await goto.resolve({ text: 'open my school site', ai: false });
  assert.deepEqual([r.sure, r.pick.type, r.pick.title, r.pick.target], [true, 'site', 'School: Class site', { go: 'url', url: 'https://learn.college.example/d2l/home' }]);
  // One close thing that may not be it: listed, not opened.
  const one = text(await go({ what: 'the budget forecast' }));
  assert.match(one, /^Only one thing comes close, and it may not be what they mean, so nothing was opened:\n- file:c:\\spaces\\shop\\budget 2027\.xlsx: Budget 2027\.xlsx/);
  assert.match(one, /If it isn’t: Don’t ask the person for an address/);
  // "School" alone is more than one thing (the pack's own screen too): the AI picks.
  const s = await goto.resolve({ text: 'my school', ai: false });
  assert.equal(s.sure, false);
  assert.ok(s.list.some((c) => c.title === 'School: Classes') && s.list.some((c) => c.title === 'School: Class site'));
});
