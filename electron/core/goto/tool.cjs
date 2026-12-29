// go_to: the AI's tool for "take me to …" (docs/contracts/stage18.md, section 6). The person describes where they
// want to be ("my school site", "my Instagram page", "the budget spreadsheet", "my calendar") and never gives an
// address: the AI passes their words, Kea finds the thing in its own list (index.cjs, resolve.cjs) and opens it in
// front of them.
//   - a place, a file, a chat, a note, a dated item, a Settings page: in Kea's window (src/core/goto/go.ts opens it);
//   - a website: a class site in its own signed-in window (the School pack shows it: `goto.show`), anything else in a
//     tab of Kea's browser brought up for the person, where saved sign-ins work and the AI goes on with browser_*.
// Several things fit: nothing opens, the AI gets the few candidates and calls again with `choose` (the AI is the
// pick, so no second AI is asked). Nothing fits: the AI works the site out itself and calls again with `url`.
// It runs in the main process, so every engine has it in every run with a person in it: a chat, and a voice call,
// which has no chat and may have no file in front (docs/contracts/stage19.md).
'use strict';
const R = require('./resolve.cjs');

/** Runs nobody is watching: there is no one to open anything for. (The same runs as logins/frontPage.cjs.) */
const UNATTENDED = /^(job|pipeline|grade|brain|connect|adapter-repair):/;

let deps = {
  goto: () => require('./index.cjs').get(),
  /** What the person themselves said lately in this chat or call, and whether the run has read text from outside. */
  said: (chat) => require('../tools/index.cjs').saidLately(chat),
  readOutside: (chat) => require('../tools/index.cjs').gate.outsideRead(chat).length > 0,
  /** Kea's window: what only it knows (open tabs, Settings pages), and opening a target there. */
  windowReady: () => require('../tools/windowHost.cjs').isReady(),
  window: (payload) => require('../tools/windowHost.cjs').request('go', payload),
  front() {
    const { BrowserWindow } = require('electron');
    const W = require('../app/window.cjs');
    const w = W.get();
    if (w && !w.isDestroyed() && BrowserWindow.getFocusedWindow() !== w) W.bringToFront(w);
  },
  browser: () => require('../logins/keaBrowser.cjs'),
  stops: (page) => require('../logins/browserTools.cjs').stops(page),
  /** A pack that shows this address its own way (School: the class site, signed in). → whether one did. */
  packShow: async (url) => (await Promise.all(require('../packs/loader.cjs').askAll('goto.show', url))).some(Boolean),
  ownBrowser: () => require('../settings.cjs').get('browser.outside', false) === true,
  openOutside: (url) => require('electron').shell.openExternal(url),
  addressOf: (url) => require('../logins/frontPage.cjs').addressOf(url)
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
const line = (c) => `- ${c.id}: ${c.title} (${c.label || c.type}${c.hint ? `, ${c.hint}` : ''})`;

/** An address the AI worked out, as Kea opens it: https, a real host. '' when it isn't one. */
function addressFrom(raw) {
  let u = String(raw || '').trim();
  if (!u || /\s/.test(u)) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `https://${u}`;
  try {
    const p = new URL(u);
    return /^https?:$/.test(p.protocol) && p.hostname.includes('.') ? p.href : '';
  } catch {
    return '';
  }
}

const NOTHING = (what) =>
  `Nothing Kea keeps is called “${String(what).slice(0, 80)}”, so nothing was opened yet. Don’t ask the person for an address and don’t stop here. Work out what they mean: a website or service goes by its own address (“my Instagram” is instagram.com, “my email” is their mail provider’s site), and what you know about them (about me, the project’s notes, their connections) says which account, school or shop is theirs. Then call go_to again with \`url\` set to that address; Kea opens it in its browser, signed in where it has their sign-in. For something inside Kea, try the words it would be saved under (a file’s name, a class, a chat’s title). Ask them only when you can’t tell which thing they mean, and ask what they call it, never for a link.`;

/**
 * Open a website for the person. `mine`: the address is from Kea's own list (not one the AI wrote), or the person
 * themselves asked to go somewhere: only then may it load in a window that is signed in as them outside Kea's browser.
 */
async function openSite(url, title, { mine }) {
  const b = deps.browser();
  const name = title || hostOf(url);
  if (mine && (await deps.packShow(url).catch(() => false))) return `Opened ${name} for the person in its own window in front of them, where Kea signs them in. It is a tab of Kea’s browser too: browser_tabs gives its number, browser_read reads it, browser_click and browser_type work in it.`;
  // (Settings → AI → Advanced, "Open pages in my own browser, not Kea's": a page Kea shows them opens there.)
  if (deps.ownBrowser()) {
    await deps.openOutside(url);
    return `Opened ${name} in the person’s own browser, as they chose in Settings. That window is theirs: to read or work on the site yourself, open it with browser_open.`;
  }
  // (A tab that is already on this address comes forward as it is: nothing is loaded again.)
  const have = b.list().find((t) => !t.own && t.url && deps.addressOf(t.url) === deps.addressOf(url));
  const page = have ? await b.read(have.tab) : await b.open(url);
  b.show(page.tab);
  const blocked = deps.stops(page);
  const signIn = page.signIn ? (page.saved ? ' It shows a sign-in page and Kea has their sign-in for this site saved: call browser_sign_in now to sign them in.' : ' It shows a sign-in page and Kea has no sign-in saved for this site yet: browser_sign_in lets them sign in once there, and Kea keeps it.') : '';
  return `Opened ${name} in Kea’s browser, tab ${page.tab} (${deps.addressOf(page.url || url) || hostOf(url)}), in front of the person.${blocked ? ` ${blocked}` : ''}${signIn} To see what is on it or do something there, use browser_read, browser_click and browser_type with this tab.`;
}

async function run(input, ctx = {}) {
  const chat = String(ctx.chat || (ctx.scope && (ctx.scope.chat || ctx.scope.tab)) || '');
  if (!chat || UNATTENDED.test(chat)) return { ok: false, text: 'This run works out of sight, with nobody in front of Kea to open anything for. Do the work itself with the file and browser tools.' };
  const what = String(input.what || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  // (What a page or an email says is not the person asking. In a run that has read text from outside, only their
  // own words, typed or said out loud, open a file or a signed-in window without a question.)
  const free = !deps.readOutside(chat) || R.asksToGo(deps.said(chat));
  const ask = (name, where) => (ctx.approve ? ctx.approve({ effect: 'public', what: `Open “${String(name).slice(0, 80)}” for you`, where }) : Promise.resolve(false));

  // The AI worked the address out (nothing in Kea's list fits): it opens in Kea's browser.
  if (input.url) {
    const url = addressFrom(input.url);
    if (!url) return { ok: false, text: '`url` is a web address, like https://example.com. To go by what the person said, leave it out and give their words in `what`.' };
    try {
      return await openSite(url, '', { mine: R.asksToGo(deps.said(chat)) });
    } catch (e) {
      return { ok: false, text: `${hostOf(url)} didn’t open: ${String((e && e.message) || e).slice(0, 300)}` };
    }
  }
  if (!what) return { ok: false, text: 'Say in `what` where the person wants to go, in their words.' };

  const goto = deps.goto();
  if (!goto) return { ok: false, text: 'Kea is still starting. Try again in a moment.' };
  // (The window's own candidates, when it is there: an answer never waits on opening one.)
  // (And which saved chat is the one asking: a new chat is named after its first message, "take me to my school
  // site", so it would be the best match for exactly that.)
  const own = deps.windowReady() ? await deps.window({ op: 'extras', chat }).catch(() => null) : null;
  const r = await goto.resolve({ text: what, extra: (own && own.extra) || [], skip: (own && own.skip) || [], ai: false, ...(input.choose ? { choose: String(input.choose) } : {}) });
  if (r.how === 'none' || !r.pick) return NOTHING(what);
  if (!r.sure && r.list.length < 2) return `Only one thing comes close, and it may not be what they mean, so nothing was opened:\n${line(r.pick)}\nIf it is, call go_to again with the same \`what\` and \`choose\` set to its id. If it isn’t: ${NOTHING(what).replace(/^[^.]*\. /, '')}`;
  if (!r.sure) return `More than one thing fits, so nothing was opened:\n${r.list.map(line).join('\n')}\nCall go_to again with the same \`what\` and \`choose\` set to the id of the one they mean. Pick it yourself when what they said makes it clear; otherwise ask them which, by name.`;

  const t = r.pick.target;
  const title = r.pick.title;
  if (t.go === 'url') {
    try {
      return await openSite(t.url, title, { mine: true });
    } catch (e) {
      return { ok: false, text: `${title} didn’t open: ${String((e && e.message) || e).slice(0, 300)}` };
    }
  }
  if (t.go === 'file' && !free && !(await ask(title, t.path))) return 'The person didn’t allow opening that file.';
  const opened = await deps.window({ op: 'open', target: t });
  if (!opened || !opened.ok) return `“${title}” isn’t there any more.`;
  deps.front();
  return `Opened ${title} (${r.pick.label || r.pick.type}). It is in front of the person now.${t.go === 'file' ? ' To read or change it, use find_tools and use_tool with `file` set to its name.' : ''}`;
}

const record = {
  id: 'go_to',
  title: 'Go to a place, file or website',
  effect: 'read',
  pinned: true,
  description:
    'Open something for the person, or take them to it, from the way they describe it: “open my school site”, “go to my Instagram page”, “show me my calendar”, “take me to the budget spreadsheet”, “bring up the exam due tonight”, “pull up the notes from Monday”. Use it whenever they ask to open, show, see, go to, be taken to, bring up, pull up or find something that already exists. They never give an address or a path and you never ask for one: pass their own words in `what`. Kea looks through everything it can open (its own screens such as the calendar, files, alerts and settings pages; workspaces; files by name; chats; notes; dated items like assignments, exams, shifts and events; saved links; the websites it has a sign-in or notes for) and puts the right one in front of them. A place, file or chat opens in Kea’s window. A website opens in a tab of Kea’s browser that they can see, with their saved sign-in, and you can go on in that tab with browser_read, browser_click, browser_type and browser_sign_in. When several things fit, nothing opens and you get a short list: call again with `choose` set to the id they mean. When nothing fits, work out the website yourself (a service’s own address, or what you know about the person) and call again with `url`.',
  input_schema: {
    type: 'object',
    properties: {
      what: { type: 'string', description: 'Where they want to go, in their words: “my school site”, “the budget spreadsheet”, “my calendar”' },
      choose: { type: 'string', description: 'An id from the list this tool gave back, when several things fit' },
      url: { type: 'string', description: 'Only after Kea found nothing: the website’s address as you worked it out, like instagram.com. Never ask the person for it.' }
    },
    required: ['what']
  },
  run
};

/** For a chat's run and a call's: one with a person in it. Not an outside app, a project session or a file's own tools. */
const family = {
  owner: 'go',
  defaults: { tags: ['go', 'open', 'show', 'navigate', 'take', 'place', 'website'], source: 'core', when: (scope) => !!scope.tab && !scope.only && !scope.outside && !scope.refs && !scope.project && !scope.file && !UNATTENDED.test(String(scope.chat || scope.tab || '')) },
  records: [record]
};

module.exports = { family, run, addressFrom, _test: { setDeps: (o) => (deps = { ...deps, ...o }) } };
