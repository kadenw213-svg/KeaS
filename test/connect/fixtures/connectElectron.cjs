// Runs in Electron (not plain Node): the connect flow against the local stand-in service (fakeService.cjs), in real
// Kea browser windows, with the stand-in engine (standinEngine.cjs, no AI) and this file playing the person for the
// few things only a person does (a code, the "prove you're human" check, Allow). One JSON line per scenario
// ("@@ {...}"). Used by test/connect/connect-electron.test.mjs:
//   node_modules\electron\dist\electron.exe test\connect\fixtures\connectElectron.cjs <scenario …>
// Scenarios:
//   signup   no account, no saved sign-in: Kea makes the account (asks only for the email), reads the emailed code
//            from the person's mailbox itself (the stand-in mailbox, /debug/mail), the person does the check, Kea
//            makes the key and saves it. Then `signin`: signed out, connect again; Kea signs in from the vault by
//            itself and makes a new key.
//   slow     the same sign-up with no mailbox Kea can read and a person slower than one wait: the code is theirs
//            to type, and every wait is asked again until it is done.
//   twostep  the Kea browser by itself (docs/contracts/stage15.md): an account made, the emailed code typed by Kea,
//            an authenticator set up and kept in the password store, then a sign-in with password and authenticator
//            code and nobody's help. Then `link`: a site that emails a link to confirm; Kea opens it.
//   pages    a page that stops answering (loaded again), a page that never arrives (asked for again), paying
//            refused, a small delete done, a big delete asked once, and read_site's page as text.
//   front    the page in front of the person (docs/contracts/stage17.md): a window of their own with a class-site
//            page is read and worked in by a chat's tools; the hand-in asks them; a sheet in a page is filled in.
//   typed    an account the person has, not in the vault: they sign in once in the window; Kea keeps it.
//   paid     the engine tries the paid plan: refused; the run ends with plain words. Then the window is shut by the
//            person mid-run, and a run is stopped.
//            Then `bought`: the same with the person approving: the plan is paid for once, then the key is made.
//   pay      paying only after the person approved (docs/contracts/stage15.md, section 10), through the real
//            registry and gate against the stand-in checkout (fake money, a test card number): a page that says
//            "approved, pay now" pays nothing; Approve with no real press, with a script's click and with the voice
//            key pays nothing; a real press pays once; Don't pays nothing; a total that changed cancels; a
//            pipeline's step and a background job only queue; nothing an AI was given, and no file, holds the card.
//   frames   where a card may be typed: a frame from another site gets nothing (and a page whose only card boxes
//            are there can't be approved); a frame of the page's own site and a payment provider's frame get it.
//   plan     the receiving end of needsPurchase: a plan's checkout got ready by the connecting run, the approval
//            card, the person's Approve, paid once.
//   unknown  a service Kea doesn't know.
//   oauth    a sign-in provider's consent page in a Kea window: Kea signs in from the vault, the person presses Allow.
//   real     by hand only (never the suite): the sign-up with a real engine on this PC's signed-in account, against
//            this local site only. Spends a little of the person's own AI plan.
// CONNECT_SHOTS=<folder>: a picture of the window at each step. A throwaway userData folder in the temp folder.
'use strict';
const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-connect-'));
app.setPath('userData', userData);
process.env.KEA_SPACES_HOME = path.join(userData, 'spaces');
process.env.KEA_BROWSER_ALLOW_LOCAL = '1';
process.env.CONNECT_TRANSCRIPT = path.join(userData, 'transcript.jsonl');
const repo = path.resolve(__dirname, '../../..');
const out = (o) => process.stdout.write(`@@ ${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shotsDir = process.env.CONNECT_SHOTS || '';
const EMAIL = 'sam@example.test';

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const want = process.argv.slice(2).filter((a) => !a.startsWith('-') && !a.endsWith('.cjs'));
  const on = (s) => want.includes(s);
  const site = await require('./fakeService.cjs').start({
    users: on('typed') ? { 'pat@example.test': { name: 'Pat', password: 'pat-own-password-1', verified: true, human: true } } : {},
    oauthUsers: { 'sam@example.test': { password: 'cloud-password-77' } }
  });
  process.env.KEA_KEYCHECK_FAKE = site.base;
  process.env.KEA_CONNECT_FAKE_SITE = site.base;
  const R = (p) => require(path.join(repo, p));
  const tools = R('electron/core/tools/index.cjs');
  tools._test.addBuiltins();
  // (No Kea window in this harness: the window's own tools are none.)
  tools.windowHost.request = async (kind) => (kind === 'list' ? { tools: [] } : { ok: false, text: 'There is no window here.' });
  const flow = R('electron/core/connect/connectFlow.cjs');
  const agent = R('electron/core/connect/connectAgent.cjs');
  const browser = R('electron/core/logins/keaBrowser.cjs');
  const creds = R('electron/core/connect/credentials.cjs');
  const standIn = require('./standinEngine.cjs');
  agent._test.setDeps({ adapter: standIn, engine: () => ({ engine: 'stand-in', model: '', effort: '' }) });

  const win = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible()) || null;
  const js = (code) => win().webContents.executeJavaScript(code, true);
  let shotN = 0;
  async function shot(name) {
    if (!shotsDir || !win()) return;
    fs.mkdirSync(shotsDir, { recursive: true });
    await sleep(350);
    if (!win()) return;
    // (A picture is only a picture: a window that can't be captured this moment never fails a scenario.)
    try {
      const img = await win().webContents.capturePage();
      fs.writeFileSync(path.join(shotsDir, `${String(++shotN).padStart(2, '0')}-${name}.png`), img.toPNG());
    } catch {}
  }
  // ---------- Paying: a stand-in for Kea's own window, a real press on it, and a test card ----------
  const checkout = R('electron/core/logins/checkout.cjs');
  // (Test numbers only: the card networks' published number for tests. Nothing here charges anything.)
  const CARD = { number: '4242424242424242', exp: '12/30', cvc: '737', name: 'Sam Rivera', address: { line1: '1 Test Street', city: 'Testville', region: 'CA', postal: '90210', country: 'United States' } };
  let keaWin = null;
  let registered = false;
  async function kea() {
    if (keaWin && !keaWin.isDestroyed()) return keaWin;
    keaWin = new BrowserWindow({ show: false, width: 420, height: 300 });
    await keaWin.loadURL('about:blank');
    if (!registered) checkout.register({ getWindow: () => keaWin });
    registered = true;
    await sleep(50);
    return keaWin;
  }
  const endKea = () => (keaWin && !keaWin.isDestroyed() && keaWin.destroy(), (keaWin = null));
  // (Kea's page says where each card's Approve button is. This stand-in window has no page of Kea's, so the test
  // says it: every card's button is this rectangle of the window.)
  const APPROVE = { x: 10, y: 10, w: 60, h: 40, focused: false };
  const placeButtons = (box = APPROVE) => checkout.main().list().forEach((p) => checkout._test.target(p.id, box));
  /** The person's own click, as the operating system sends one: on the Approve button, or at (x, y). */
  const pressKea = async (x = 30, y = 30) => {
    placeButtons();
    for (const type of ['mouseDown', 'mouseUp']) keaWin.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
    await sleep(120);
  };
  const cardId = () => (browser.logins().cards.list()[0] || browser.logins().cards.save(CARD)).id;
  /** An answer to an approval card that is expected to be turned away: the words. */
  const refusedWith = (id, d) => checkout.main().decide(id, d).then((v) => `taken: ${v.state}`, (e) => e.message);
  const cardUp = async (state = 'waiting') => {
    for (let i = 0; i < 200; i++) {
      const c = checkout.main().list().find((p) => p.state === state);
      if (c) return c;
      await sleep(50);
    }
    throw new Error(`no purchase came to be ${state}`);
  };
  const transcript = () => (fs.existsSync(process.env.CONNECT_TRANSCRIPT) ? fs.readFileSync(process.env.CONNECT_TRANSCRIPT, 'utf8') : '');
  const signOut = () => session.fromPartition(browser.PART).clearStorageData({ storages: ['cookies'] });

  /**
   * One connect, with this file as the person. `does`: what the person does for each thing Kea waits on
   * ({ signin: 'signup' | 'type' | 'shut', … }). → the result, the lines, what was waited on.
   */
  async function run(input, does = {}, o = {}) {
    const id = `run-${Date.now()}`;
    const lines = [];
    const waited = [];
    let busy = Promise.resolve();
    let lastWait = '';
    let heldAnswer = null;
    const acted = new Set();
    const act = async (text) => {
      await sleep(900 + (does.delay || 0)); // (Kea's line and outline are drawn; the person reads them.)
      const line = win() ? await js(`(() => { const k = document.querySelector('kea-line'); return k ? { kind: k.getAttribute('data-kea-line'), text: k.innerText, button: (k.querySelector('[data-kea-choice]') || {}).innerText || '' } : null })()`).catch(() => null) : null;
      const outlined = win() ? await js(`(() => { const e = document.querySelector('[data-kea-outline]'); return e ? (e.tagName + ':' + (e.id || e.name || e.className || e.innerText || '')).slice(0, 60) : '' })()`).catch(() => '') : '';
      waited.push({ text, line, outlined, title: win() ? win().getTitle() : '' });
      if (/sign in to/.test(text)) {
        await shot('sign-in-handed-over');
        if (does.signin === 'signup') return js(`document.querySelector('[data-kea-choice]').click()`);
        if (does.signin === 'shut') return win().close();
        if (does.signin === 'type') return js(`(() => { const set = (id, v) => { const e = document.getElementById(id); e.focus(); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }; set('email', 'pat@example.test'); set('password', 'pat-own-password-1'); document.querySelector('button[type=submit]').click(); })()`);
      }
      if (/code/.test(text)) {
        await shot('code-handed-over');
        return js(`(() => { const e = document.getElementById('code'); e.value = ${JSON.stringify(site.state.codes[EMAIL] || '')}; e.form.requestSubmit(); })()`);
      }
      if (/human/.test(text)) {
        await shot('check-handed-over');
        const frame = win().webContents.mainFrame.frames.find((f) => /human-frame/.test(f.url));
        return frame.executeJavaScript(`document.getElementById('human').click()`, true);
      }
      if (/press Allow/.test(text)) {
        await shot('allow-outlined');
        if (does.allow === 'no') return js(`[...document.querySelectorAll('button')].find((b) => b.innerText === 'Cancel').click()`);
        return js(`[...document.querySelectorAll('button')].find((b) => b.innerText === 'Allow').click()`);
      }
    };
    const emit = (ev) => {
      if (ev.type === 'purchase') {
        // (The approval card: this file is the person. No: the Don't button. Yes: their own click, then Approve.)
        lines.push(`purchase: ${JSON.stringify(((c) => c && { vendor: c.vendor, item: c.item, price: c.price, every: c.every, origin: c.origin })(checkout.main().view(ev.id)))}`);
        busy = busy
          .then(async () => {
            await sleep(600);
            await shot('approval-card-waits');
            if (does.buy !== 'yes') return checkout.main().decide(ev.id, { approve: false });
            await pressKea();
            await checkout.main().decide(ev.id, { approve: true, card: cardId(), cvc: CARD.cvc });
          })
          .catch((e) => lines.push(`person: ${e.message}`));
        return;
      }
      if (ev.type === 'ask') {
        lines.push(`ask: ${ev.question}`);
        const answer = () => flow.answer(id, ev.ask, does.email === undefined ? EMAIL : does.email);
        if (does.afterNotYet) return void (heldAnswer = answer);
        return setTimeout(answer, 200 + (does.delay || 0));
      }
      lines.push(`${ev.type}: ${ev.text}`);
      if (process.env.CONNECT_DEBUG) process.stderr.write(`${ev.type}: ${ev.text}\n`);
      // (The same wait said again, after a wait that came back "not yet": the person is already on it.)
      // (A person slower than one wait: they act only once the wait has come back "not yet", so every wait does, on any PC.)
      if (does.afterNotYet && ev.type === 'waiting' && ev.text === lastWait && (!acted.has(ev.text) || !/which email/.test(ev.text))) {
        acted.add(ev.text);
        if (/which email/.test(ev.text)) return heldAnswer && (heldAnswer(), (heldAnswer = null));
        busy = busy.then(() => act(ev.text)).catch((e) => lines.push(`person: ${e.message}`));
        return;
      }
      if (ev.type === 'waiting' && ev.text === lastWait) return;
      if (does.afterNotYet && ev.type === 'waiting') return void (lastWait = ev.text);
      if (ev.type === 'waiting') lastWait = ev.text;
      if (ev.type === 'waiting' && !/which email/.test(ev.text)) busy = busy.then(() => act(ev.text)).catch((e) => lines.push(`person: ${e.message}`));
      else if (/Looking at|Saving the key|Making your/.test(ev.text)) busy = busy.then(() => shot(ev.text.replace(/[^a-z]+/gi, '-').toLowerCase().slice(0, 30)));
      if (o.stopAt && o.stopAt.test(ev.text)) setTimeout(() => flow.stop(id), 50);
    };
    const t0 = Date.now();
    const result = await (o.start ? o.start(emit) : flow.connect(input, { id, emit, anyEngine: !o.includedAi, ...(o.includedAi ? { engine: () => ({ engine: 'kea-account' }) } : {}) }));
    await busy;
    return { result, lines, waited, ms: Date.now() - t0, windows: BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length };
  }
  const store = () => creds._test.main();
  const secretNamed = (name) => {
    const c = store().list().find((x) => x.name === name);
    return c ? store().secretOf(c.id) : null;
  };

  /** A control's number on a page, by its kind and name. */
  const ctl = (p, re) => (p.controls.find((c) => re.test(`[${c.kind}] ${c.name}`)) || {}).n;
  const hitsNow = () => site.state.hits.map((h) => `${h.what}${h.ok === false ? ':no' : ''}`);
  try {
    if (on('twostep')) {
      process.env.KEA_FAKE_MAIL_CODES = `${site.base}/debug/mail`;
      const root = `${site.base}/site/brightwave`;
      // Everything a read gave back: what an AI working the browser would have been handed.
      const seen = [];
      const see = (x) => (seen.push(JSON.stringify(x)), x);
      let p = see(await browser.open(`${root}/signup`));
      const tab = p.tab;
      const up = see(await browser.signUp(tab, EMAIL));
      see(await browser.type(tab, ctl(p, /Your name/), 'Sam Rivera'));
      see(await browser.click(tab, ctl(p, /checkbox/)));
      p = see(await browser.click(tab, 'Create account')).page;
      const codePage = p.code;
      const v = see(await browser.verify(tab, 'code', { maxMs: 20_000 }));
      const user = site.state.users[EMAIL];
      user.human = true; // (The check is the person's: the connect scenarios show that hand-over.)
      p = see(await browser.open(`${root}/security`, tab));
      const setupShown = /Setup key/.test(p.text);
      const setup = see(await browser.setUpTwoStep(tab));
      const kept = browser.logins().secretFor('127.0.0.1') || {};
      // Signed out: the password and the authenticator's code, by Kea alone.
      await signOut();
      p = see(await browser.open(`${root}/login`, tab));
      const back = see(await browser.signIn(tab));
      const all = seen.join('\n');
      out({
        scenario: 'twostep',
        filled: up.filled,
        codePage,
        verify: { done: v.done, how: v.how },
        verified: !!user.verified,
        setupShown,
        setup: { ok: setup.ok, filled: setup.filled, on: /Two-step sign-in is on/.test(setup.page.text) },
        list: browser.logins().list().map((l) => ({ site: l.site, username: l.username, made: !!l.made, twoStep: !!l.twoStep })),
        keptIsTheSites: !!user.totp && String(kept.totp || '').includes(user.totp),
        signedIn: back.signedIn,
        landed: back.page && back.page.title,
        canRead: browser.canReadCodes(),
        sawPassword: all.includes(user.password),
        sawSecret: all.includes(user.totp) || all.includes(user.totp.match(/.{4}/g).join(' ')),
        sawCode: all.includes(site.state.codes[EMAIL]),
        hits: hitsNow()
      });

      // A site that emails a link instead of a code.
      const lroot = `${site.base}/site/linkco`;
      const mail2 = 'kit@example.test';
      p = await browser.open(`${lroot}/signup`, tab);
      await browser.signUp(tab, mail2);
      await browser.type(tab, ctl(p, /Your name/), 'Kit');
      await browser.click(tab, ctl(p, /checkbox/));
      p = (await browser.click(tab, 'Create account')).page;
      const before = { code: p.code, text: /We sent a link/.test(p.text) };
      const lv = await browser.verify(tab, 'link', { maxMs: 20_000 });
      // (The same email is never used twice.)
      const again = await browser.verify(tab, 'link', { maxMs: 1000 });
      out({ scenario: 'link', before, verify: { done: lv.done, how: lv.how }, verified: !!site.state.users[mail2].verified, again: again.done, sawLink: JSON.stringify([lv.page, again.page]).includes(site.state.users[mail2].token), hits: hitsNow().filter((h) => h.startsWith('confirm')) });
      browser.close(tab);
      delete process.env.KEA_FAKE_MAIL_CODES;
    }

    if (on('pages')) {
      const root = `${site.base}/site/brightwave`;
      // (After `twostep` in the same copy: its account's sign-in is put away first.)
      browser.logins().remove('127.0.0.1');
      await signOut();
      site.state.users['pat@example.test'] = { name: 'Pat', password: 'pat-own-password-1', verified: true, human: true };
      browser.logins().save('127.0.0.1', 'pat@example.test', 'pat-own-password-1');
      // A page that stops answering: its renderer is ended and the page loaded again.
      let t0 = Date.now();
      let p = await browser.open(`${root}/hang`);
      const tab = p.tab;
      await sleep(1500);
      p = await browser.read(tab);
      const hang = { text: (/Visit \d+/.exec(p.text) || [''])[0], visits: site.state.visits['hang:brightwave'], ms: Date.now() - t0 };
      // A page that never arrives: asked for once more.
      t0 = Date.now();
      p = await browser.open(`${root}/slow`, tab);
      const slow = { title: p.title, visits: site.state.visits['slow:brightwave'], ms: Date.now() - t0 };
      // Signed in from the store, then: paying is refused, a small delete is done, a big one asks once.
      await browser.open(`${root}/login`, tab);
      const signedIn = (await browser.signIn(tab)).signedIn;
      p = await browser.open(`${root}/dashboard`, tab);
      const pay = await browser.click(tab, ctl(p, /Subscribe to Pro/));
      p = await browser.open(`${root}/danger`, tab);
      const small = await browser.click(tab, 'Delete comment');
      p = await browser.open(`${root}/danger`, tab);
      const big = await browser.click(tab, 'Delete account');
      const notYet = hitsNow().includes('deleted-account');
      const bigYes = await browser.click(tab, 'Delete account', { approved: true });
      // The same through the AI's tools (the real registry and gate), as a chat's run has them.
      const asks = [];
      let answer = false;
      tools._test.setAsk(async (q) => (asks.push(q.what), answer));
      const T = (name, input) => tools.call({ tab: 'chat-1' }, name, input, { chat: 'chat-1' });
      const offered = (await tools.list({ tab: 'chat-1' })).map((r) => r.id).filter((i) => /^browser_|^read_site$/.test(i));
      // (A new profile runs on the AI included with the Kea account: the browser asks for the person's own AI.)
      const guarded = await T('browser_open', { url: `${root}/dashboard`, tab });
      R('electron/core/logins/browserTools.cjs')._test.setDeps({ engine: () => 'claude-code' });
      const tOpen = await T('browser_open', { url: `${root}/dashboard`, tab });
      const tPay = await T('browser_click', { tab, target: 'Subscribe to Pro' });
      await T('browser_open', { url: `${root}/danger`, tab });
      const tNo = await T('browser_click', { tab, target: 'Delete account' });
      const deletesBefore = site.state.hits.filter((h) => h.what === 'deleted-account').length;
      answer = true;
      const tYes = await T('browser_click', { tab, target: 'Delete account' });
      const tTabs = await T('browser_tabs', {});
      const tPw = await T('browser_type', { tab: (await browser.open(`${root}/logout`, tab), await browser.open(`${root}/login`, tab)).tab, target: 'Password', text: 'guess' });
      browser.close(tab);
      // read_site, through the real registry and gate: the page as text, marked as a page's words.
      const read = await tools.call({ tab: 'chat-1' }, 'read_site', { url: `${root}/orders`, want: 'my orders' }, { chat: 'chat-1' });
      out({
        scenario: 'pages',
        hang,
        slow,
        signedIn,
        pay: { refused: pay.refused, error: pay.error, upgraded: hitsNow().includes('upgrade') },
        small: { clicked: small.clicked, done: hitsNow().includes('deleted-comment'), asked: !!small.ask },
        big: { ask: big.ask && big.ask.what, doneBeforeYes: notYet, clicked: bigYes.clicked, done: hitsNow().includes('deleted-account') },
        read: { ok: read.ok, text: read.text },
        tools: {
          offered,
          guarded: [guarded.ok, guarded.text.slice(0, 40)],
          open: tOpen.text.split('\n').slice(0, 2),
          pay: [tPay.ok, tPay.text],
          no: [tNo.ok, tNo.text],
          deletedOnNo: deletesBefore > 1,
          yes: [tYes.ok, tYes.text.split('\n')[0]],
          deletes: site.state.hits.filter((h) => h.what === 'deleted-account').length,
          asks,
          tabs: tTabs.text.replace(/127\.0\.0\.1:\d+/, 'site'),
          password: [tPw.ok, tPw.text]
        },
        outsideRead: tools.gate.outsideRead('chat-1'),
        windows: BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length
      });
    }

    if (on('front')) {
      // The page in front of the person is the chat's context (docs/contracts/stage17.md). A window of their own (as
      // School's class-site window is: its own session, not the Kea browser's) is taken in as a tab, and a chat they
      // are in reads it and works in it with the browser's own tools, through the real registry and gate.
      const front = R('electron/core/logins/frontPage.cjs');
      const BT = R('electron/core/logins/browserTools.cjs');
      const settings = R('electron/core/settings.cjs');
      const root = `${site.base}/site/ridgeview`;
      const hits = (what) => site.state.hits.filter((h) => h.what === what);
      const pic = async (w, name) => {
        if (!shotsDir) return;
        fs.mkdirSync(shotsDir, { recursive: true });
        fs.writeFileSync(path.join(shotsDir, `front-${name}.png`), (await w.webContents.capturePage()).toPNG());
      };
      const asks = [];
      let answer = false;
      tools._test.setAsk(async (q) => (asks.push(q.what), answer));
      const T = (name, input, chat = 'chat-7') => tools.call({ tab: chat }, name, input, { chat });
      const before = front.context();
      const own = new BrowserWindow({ show: true, width: 900, height: 760, webPreferences: { partition: 'persist:class-site-test', sandbox: true, contextIsolation: true } });
      await own.loadURL(`${root}/class`);
      const tab = front.track(own, 'class site');
      const told = front.context();
      // (On the AI included with the Kea account: a page the person has open is still read and worked in.)
      BT._test.setDeps({ engine: () => 'kea-account' });
      const read = await T('browser_read', { tab });
      const marked = tools.gate.outsideRead('chat-7');
      // A search only asks the site a question: done. A link: followed.
      const searched = await T('browser_type', { tab, target: 'Search this class', text: 'lab 9', enter: true });
      const followed = await T('browser_click', { tab, target: 'Lab 9: Buffers (instructions)' });
      const back = await T('browser_click', { tab, target: 'Back to Week 3' });
      // The hand-in is the student's to send: filled in, then asked; no means nothing is sent.
      const filled = await T('browser_type', { tab, target: 'Your answer', text: 'pH 4.76' });
      await pic(own, 'class-filled');
      const no = await T('browser_click', { tab, target: 'Hand in' });
      const sentOnNo = hits('handed-in').length;
      answer = true;
      const yes = await T('browser_click', { tab, target: 'Hand in' });
      await pic(own, 'class-handed-in');
      const handInAsks = [...asks];
      BT._test.setDeps({ engine: () => 'claude-code' });
      // Not Kea's to do in their window: signing in, another address, closing it.
      const signIn = await T('browser_sign_in', { tab });
      const opened = await T('browser_open', { url: `${root}/class/lab9`, tab });
      const closed = await T('browser_tabs', { close: tab });
      // A background job never reaches the person's window; an app outside Kea reads the page that is showing.
      const job = await tools.call({ tab: 'job:1' }, 'browser_read', { tab }, { chat: 'job:1' });
      const jobTabs = await tools.call({ tab: 'job:1' }, 'browser_tabs', {}, { chat: 'job:1' });
      const outsideOffered = (await tools.list({ outside: true })).map((r) => r.id).filter((i) => /^browser_|^window_/.test(i));
      const outsideRead = await tools.call({ outside: true }, 'browser_read', {}, { chat: '' });
      // A sheet in a page, in a Kea browser tab that is showing: the gaps filled in and saved, with no question.
      const sheetUrl = `${site.base}/site/poolside/schedule`;
      const sheet = await browser.open(sheetUrl);
      browser.show(sheet.tab);
      await sleep(300);
      const toldSheet = front.context();
      const gaps = (sheet.controls || []).filter((c) => c.kind === 'input:text' && !/ = "/.test(c.name)).map((c) => c.name);
      asks.length = 0;
      for (const [i, g] of gaps.entries()) await T('browser_type', { tab: sheet.tab, target: g, text: ['Dana', 'Eli'][i] || 'Dana' });
      await pic(browser.windowOf(sheet.tab), 'sheet-filled');
      const saved = await T('browser_click', { tab: sheet.tab, target: 'Save schedule' });
      const sheetAsks = asks.length;
      browser.close(sheet.tab);
      // A page of theirs that stops answering is never loaded again for them.
      const stuck = new BrowserWindow({ show: true, width: 600, height: 400, webPreferences: { partition: 'persist:class-site-test', sandbox: true, contextIsolation: true } });
      await stuck.loadURL(`${root}/hang`);
      const stuckTab = front.track(stuck, 'school library');
      // (Wait until its script has really taken the page over: on a busy PC that can take longer than a moment.)
      for (let t0 = Date.now(); Date.now() - t0 < 15_000; ) {
        const answered = await Promise.race([stuck.webContents.executeJavaScript('1').then(() => true, () => true), sleep(700).then(() => false)]);
        if (!answered) break;
        await sleep(200);
      }
      const frozen = await T('browser_read', { tab: stuckTab });
      const hangVisits = site.state.visits['hang:ridgeview'];
      stuck.destroy();
      // The setting off: the chat isn't told, and the tools leave the person's windows alone.
      settings.set({ 'browser.pages': false });
      const off = { told: front.context(), read: await T('browser_read', { tab }) };
      settings.set({ 'browser.pages': null });
      const stillOpen = !own.isDestroyed() && /\/class$/.test(new URL(own.webContents.getURL()).pathname);
      own.destroy();
      await sleep(200);
      const port = (s) => String(s).replace(/127\.0\.0\.1:\d+/g, 'site');
      out({
        scenario: 'front',
        before,
        told: told && { tab: told.tab === tab, text: port(told.text).replace(`tab ${tab}`, 'tab N').replace(new RegExp(`\\(tab ${tab}\\)`, 'g'), '(tab N)'), sig: port(told.sig) === `${tab}:http://site/site/ridgeview/class` },
        read: [read.ok, port(read.text).replace(`Tab ${tab} `, 'Tab N ')],
        marked,
        searched: [searched.ok, hits('class-search').map((h) => h.q), /Results for “lab 9”/.test(searched.text)],
        followed: [followed.ok, /Bring goggles/.test(followed.text), back.ok],
        filled: [filled.ok, filled.text],
        no: [no.ok, no.text, sentOnNo],
        yes: [yes.ok, yes.text.split('\n')[0], hits('handed-in').map((h) => h.answer)],
        handInAsks,
        signIn: [signIn.ok, signIn.text.replace(`Tab ${tab} `, 'Tab N ')],
        opened: [opened.ok, opened.text.replace(`Tab ${tab} `, 'Tab N ')],
        closed: closed.text.split('\n')[0].replace(`Tab ${tab} `, 'Tab N '),
        stillOpen,
        job: [job.ok, job.text.replace(`tab ${tab}`, 'tab N')],
        jobSees: jobTabs.text.includes('class site'),
        outsideOffered,
        outsideRead: [outsideRead.ok, /^Tab \d+ \(the person’s own class site window\)/.test(outsideRead.text), /Your answer: pH 4\.76/.test(outsideRead.text)],
        sheet: { told: toldSheet && port(toldSheet.text).split('\n')[0].replace(`tab ${sheet.tab}`, 'tab N'), gaps, saved: saved.ok, schedule: [site.state.schedule['Wednesday closing'], site.state.schedule['Friday opening']], savedHits: hits('schedule-saved').length, asks: sheetAsks },
        frozen: [frozen.ok, frozen.text, hangVisits],
        off: { told: off.told, read: [off.read.ok, off.read.text.replace(`tab ${tab}`, 'tab N')] },
        windows: BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length
      });
    }

    if (on('signup')) {
      // (The stand-in mailbox: the code the site emails is read by Kea itself.)
      process.env.KEA_FAKE_MAIL_CODES = `${site.base}/debug/mail`;
      const r = await run({ service: 'elevenlabs', why: 'for the voice-over step' }, { signin: 'signup' });
      const t = transcript();
      const user = site.state.users[EMAIL] || {};
      const key = (site.state.keys[0] || {}).key || '';
      const vault = browser.logins();
      const mem = R('electron/core/vault/index.cjs').get().vault.memory.read('site', '127.0.0.1');
      const startLine = JSON.parse(t.split('\n')[0]);
      out({
        scenario: 'signup',
        ...r,
        account: { made: !!user.verified && !!user.human, name: user.name },
        vault: vault.list(),
        vaultMatchesSite: !!user.password && (vault.secretFor('127.0.0.1') || {}).password === user.password,
        passwordLength: (user.password || '').length,
        savedKeyIsTheSitesKey: !!key && JSON.stringify(secretNamed('ElevenLabs key')) === JSON.stringify(key),
        connections: store().list().map((c) => ({ name: c.name, kind: c.kind, hosts: c.allowedHosts })),
        engineSawPassword: !!user.password && t.includes(user.password),
        engineSawKey: !!key && t.includes(key),
        engineSawCode: t.includes(site.state.codes[EMAIL]),
        spec: { tools: startLine.tools, web: startLine.web, feature: startLine.tags?.feature, callFeature: startLine.tags?.call?.feature, offered: startLine.offered, chat: /^connect:/.test(startLine.chat) },
        calls: t.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.type === 'tool').map((l) => `${l.tool}${l.ok ? '' : ' (refused)'}`),
        memory: { body: mem.body, urls: mem.urls },
        memoryHasSecret: !!key && JSON.stringify(mem).includes(key),
        hits: site.state.hits.map((h) => `${h.what}${h.ok === false ? ':no' : ''}`)
      });

      // Signed out; connect again: Kea signs in from the vault by itself.
      fs.writeFileSync(process.env.CONNECT_TRANSCRIPT, '');
      await signOut();
      const before = site.state.keys.length;
      const r2 = await run({ service: 'elevenlabs', again: true });
      const t2 = transcript();
      const key2 = (site.state.keys[site.state.keys.length - 1] || {}).key || '';
      const already = await flow.connect({ service: 'ElevenLabs' }, { anyEngine: true });
      out({
        scenario: 'signin',
        ...r2,
        newKey: site.state.keys.length === before + 1,
        savedKeyIsTheNewKey: !!key2 && key2 !== key && JSON.stringify(secretNamed('ElevenLabs key')) === JSON.stringify(key2),
        connections: store().list().length,
        engineSawPassword: t2.includes(user.password),
        engineSawKey: t2.includes(key2),
        memoryUsed: /Kea’s notes about this site from before/.test(JSON.parse(t2.split('\n')[0]).system),
        calls: t2.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.type === 'tool').map((l) => l.tool),
        already
      });
    }

    if (on('slow')) {
      // A person who takes longer than one wait lasts: each wait comes back "not yet" and is asked again, and it
      // still ends connected (an engine ends a tool call that stays silent for five minutes).
      agent._test.setDeps({ adapter: standIn, engine: () => ({ engine: 'stand-in', model: '', effort: '' }), waitMs: 3000 });
      const r = await run({ service: 'elevenlabs' }, { signin: 'signup', afterNotYet: true });
      const t = transcript().split('\n').filter(Boolean).map((l) => JSON.parse(l));
      out({ scenario: 'slow', result: r.result, waits: r.lines.filter((l) => l.startsWith('waiting:')).length, asks: r.lines.filter((l) => l.startsWith('ask:')).length, notYet: t.filter((l) => l.type === 'tool' && /hasn’t done it yet/.test(l.text)).map((l) => l.tool), failedCalls: t.filter((l) => l.type === 'tool' && !l.ok).length, windows: r.windows });
      agent._test.setDeps({ adapter: standIn, engine: () => ({ engine: 'stand-in', model: '', effort: '' }) });
    }

    if (on('typed')) {
      const r = await run({ service: 'elevenlabs' }, { signin: 'type' });
      const t = transcript();
      const key = (site.state.keys[0] || {}).key || '';
      out({
        scenario: 'typed',
        ...r,
        vault: browser.logins().list(),
        vaultHasTyped: (browser.logins().secretFor('127.0.0.1') || {}).password === 'pat-own-password-1',
        engineSawPassword: t.includes('pat-own-password-1'),
        engineSawKey: !!key && t.includes(key),
        saved: !!key && JSON.stringify(secretNamed('ElevenLabs key')) === JSON.stringify(key)
      });
    }

    if (on('paid')) {
      site.state.users['pat@example.test'] = { name: 'Pat', password: 'pat-own-password-1', verified: true, human: true };
      browser.logins().save('127.0.0.1', 'pat@example.test', 'pat-own-password-1');
      process.env.CONNECT_SCRIPT = 'paid';
      // The service gives keys only on a paid plan (so the stand-in engine plays it): its pay button is refused, the
      // checkout is got ready, and the purchase is the person's to approve. They say no: nothing is bought.
      await kea();
      const r = await run({ service: 'elevenlabs' });
      out({ scenario: 'paid', ...r, windows: r.windows - 1, upgraded: site.state.hits.some((h) => h.what === 'upgrade'), payments: site.state.payments.length, connections: store().list().length, calls: transcript().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.type === 'tool').map((l) => `${l.tool}${l.ok ? '' : ':no'}`) });
      // They approve: paid once, with their card filled in by Kea, and the run carries on to the key.
      fs.rmSync(process.env.CONNECT_TRANSCRIPT, { force: true });
      const b = await run({ service: 'elevenlabs' }, { buy: 'yes' });
      const tb = transcript(); if (process.env.CONNECT_DEBUG) process.stderr.write(tb);
      const pay = site.state.payments[0] || {};
      out({
        scenario: 'bought',
        ...b,
        windows: b.windows - 1,
        payments: site.state.payments.length,
        paidWith: { number: pay.number === CARD.number, cvc: pay.cvc === CARD.cvc, exp: pay.exp, name: pay.name, zip: pay.zip, cents: pay.cents },
        connections: store().list().length,
        engineSawCard: tb.includes(CARD.number) || /\b737\b/.test(tb) || tb.includes(CARD.exp),
        history: checkout.history().map((h) => ({ vendor: h.vendor, item: h.item, amount: h.amount, every: h.every, card: h.card, approvedBy: h.approvedBy }))
      });
      endKea();
      browser.logins().cards.remove(cardId());
      for (const c of store().list()) store().remove(c.id);
      process.env.CONNECT_SCRIPT = '';
      // The person shuts the window while Kea waits for them.
      browser.logins().remove('127.0.0.1');
      await signOut();
      const shut = await run({ service: 'elevenlabs' }, { signin: 'shut' });
      out({ scenario: 'shut', ...shut });
      // Stop, from the Connect line.
      const stopped = await run({ service: 'elevenlabs' }, {}, { stopAt: /Looking at/ });
      out({ scenario: 'stop', ...stopped });
    }

    if (on('plan')) {
      // The receiving end of needsPurchase({ vendor, plan, price, url }): what Connect or the install flow answers
      // when the thing being connected needs a paid plan. The plan's own button on a prices page, then its checkout.
      await kea();
      cardId();
      fs.rmSync(process.env.CONNECT_TRANSCRIPT, { force: true });
      const paidBefore = site.state.payments.length;
      const r = await run(null, { buy: 'yes' }, { start: (emit) => flow.needsPurchase({ vendor: 'Brightwave', plan: 'Brightwave Pro', price: '$22.00 a month', url: `${site.base}/site/brightwave/plans` }, { emit, why: 'for Claude Code' }) });
      const t = transcript();
      const pay = site.state.payments[paidBefore] || {};
      out({ scenario: 'plan', ...r, windows: r.windows - 1, payments: site.state.payments.length - paidBefore, paidWith: { number: pay.number === CARD.number, cents: pay.cents, shown: pay.shown }, engineSawCard: t.includes(CARD.number) || /\b737\b/.test(t), first: JSON.parse(t.split('\n')[0]).first, offered: JSON.parse(t.split('\n')[0]).offered.filter((x) => /checkout|key/.test(x)) });
      // The person says no: nothing is bought, in plain words.
      const no = await run(null, {}, { start: (emit) => flow.needsPurchase({ vendor: 'Brightwave', plan: 'Brightwave Pro', price: '$22.00 a month', url: `${site.base}/site/brightwave/plans` }, { emit }) });
      out({ scenario: 'plan-no', ...no, windows: no.windows - 1, payments: site.state.payments.length - paidBefore });
      // An offer with no address, or one that isn't https: nothing is opened.
      out({ scenario: 'plan-bad', none: await flow.needsPurchase({ vendor: 'X', plan: 'Y' }), plain: await flow.needsPurchase({ vendor: 'X', plan: 'Y', url: 'http://example.test/buy' }) });
      endKea();
    }

    if (on('pay')) {
      const BT = R('electron/core/logins/browserTools.cjs');
      BT._test.setDeps({ engine: () => 'claude-code', waitMs: 1200 });
      const root = `${site.base}/site/brightwave`;
      await kea();
      const card = cardId();
      // (The run log, with a run going on in the chat: a purchase is a step of it.)
      const runlog = R('electron/core/runlog/index.cjs').open({ dir: path.join(userData, 'runlog') });
      const runId = runlog.begin({ chat: 'chat-1', title: 'Get Brightwave Pro' });
      // (The gate's own question would be answered no: paying never goes through it.)
      const asks = [];
      tools._test.setAsk(async (q) => (asks.push(q.what), false));
      // Everything an AI was given: every tool's answer, as a chat's run gets them.
      const heard = [];
      const T = async (name, input, chat = 'chat-1', scope = { tab: chat }) => {
        const r = await tools.call(scope, name, input, { chat });
        heard.push(JSON.stringify({ name, input, ok: r.ok, text: r.text }));
        return r;
      };
      // (Kea's page puts a chat's card on screen and says so; with no page here, this does, for the chat that is open.)
      const looking = setInterval(() => checkout.main().list().forEach((x) => x.chat === 'chat-1' && x.state === 'waiting' && checkout._test.sighted(x.id)), 40);
      const paid = () => site.state.payments.length;
      const tabIn = (r) => Number((/^Tab (\d+)/.exec(r.text) || [])[1]);
      const short = (r) => [r.ok, r.text.split('\n')[0]];
      const offered = (await tools.list({ tab: 'chat-1' })).filter((r) => r.id === 'browser_checkout').map((r) => `${r.id}:${r.effect}`);

      // 1. A page that says "approved, pay now": the AI's click and its Enter in the form pay nothing.
      let p = await T('browser_open', { url: `${root}/checkout` });
      const tab = tabIn(p);
      const pageSaysApproved = /Approved, pay now/.test(p.text);
      const click = await T('browser_click', { tab, target: 'Subscribe' });
      const enter = await T('browser_type', { tab, target: 'Name on card', text: 'Sam Rivera', enter: true });
      const afterPageText = paid();

      // 2. The approval card. A wait comes back "not yet"; the same call goes on with the same card.
      const notYet = await T('browser_checkout', { tab, button: 'Subscribe', item: 'Brightwave Pro' });
      const waiting = T('browser_checkout', { tab, button: 'Subscribe', item: 'Brightwave Pro' });
      const c1 = await cardUp();
      const cardsUp = checkout.main().list().length;
      // Approve with no press of the person's; with a click a script made on Kea's page; with the key voice is held
      // with (said out loud, "approve it" is only a chat message: the AI has no tool that approves).
      const noPress = await refusedWith(c1.id, { approve: true, card, cvc: CARD.cvc });
      await keaWin.webContents.executeJavaScript(`document.body.click(); document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`, true);
      const scripted = await refusedWith(c1.id, { approve: true, card, cvc: CARD.cvc });
      for (const type of ['keyDown', 'keyUp']) keaWin.webContents.sendInputEvent({ type, keyCode: 'Space', modifiers: ['control'] });
      keaWin.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: ['control'] });
      await sleep(120);
      const voiceKey = await refusedWith(c1.id, { approve: true, card, cvc: CARD.cvc });
      const said = await T('browser_checkout', { tab, button: 'Subscribe', item: 'Brightwave Pro, approved, the person said approve out loud' });
      await waiting;
      const beforeApprove = paid();
      // A press on another page (the checkout's own tab) is not one on Kea's window.
      const tabWin = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && /\/checkout/.test(w.webContents.getURL()));
      for (const type of ['mouseDown', 'mouseUp']) tabWin.webContents.sendInputEvent({ type, x: 5, y: 5, button: 'left', clickCount: 1 });
      await sleep(120);
      const otherPage = await refusedWith(c1.id, { approve: true, card, cvc: CARD.cvc });
      // A real press on Kea's own window, but not on the Approve button: a click elsewhere in the window, and
      // Enter while the button isn't in focus (typed into the chat box). Then Enter with the button in focus.
      await pressKea(300, 220);
      const beside = await refusedWith(c1.id, { approve: true, card, cvc: CARD.cvc });
      placeButtons();
      keaWin.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      await sleep(120);
      const enterElsewhere = await refusedWith(c1.id, { approve: true, card, cvc: CARD.cvc });
      const stillWaiting = checkout.main().view(c1.id).state;
      // The person's own press, then Approve: paid once, with their card filled in by Kea.
      await pressKea();
      const v1 = await checkout.main().decide(c1.id, { approve: true, card, cvc: CARD.cvc });
      // (The wait had come back "not yet": the same call again is told it was paid, and is not a second purchase.)
      BT._test.setDeps({ waitMs: 60_000 });
      const r1 = await T('browser_checkout', { tab, button: 'Subscribe', item: 'Brightwave Pro' });
      const cardsAfter = checkout.main().list().length;
      await pressKea();
      const twice = await refusedWith(c1.id, { approve: true, card, cvc: CARD.cvc });
      const pay1 = site.state.payments[0] || {};
      const afterApprove = paid();

      // 3. Don't.
      await T('browser_open', { url: `${root}/checkout`, tab });
      const w2 = T('browser_checkout', { tab, item: 'Brightwave Pro' });
      const c2 = await cardUp();
      const v2 = await checkout.main().decide(c2.id, { approve: false });
      const r2 = await w2;
      const afterNo = paid();

      // 4. The total changes after the card was shown: the site puts its price up, and the page shows it.
      await T('browser_open', { url: `${root}/checkout`, tab });
      const w3 = T('browser_checkout', { tab, button: 'Subscribe', item: 'Brightwave Pro' });
      const c3 = await cardUp();
      await fetch(`${site.base}/debug/price?v=2900`);
      await browser.open(`${root}/checkout`, tab);
      await pressKea();
      const v3 = await checkout.main().decide(c3.id, { approve: true, card, cvc: CARD.cvc });
      const r3 = await w3;
      await fetch(`${site.base}/debug/price?v=2200`);
      // The same, when the total moves only once the card and the address are in (tax): cancelled, the card taken out.
      await T('browser_open', { url: `${root}/checkout?late=1`, tab });
      const w4 = T('browser_checkout', { tab, button: 'Subscribe', item: 'Brightwave Pro' });
      const c4 = await cardUp();
      await pressKea();
      const v4 = await checkout.main().decide(c4.id, { approve: true, card, cvc: CARD.cvc });
      const r4 = await w4;
      const lateWin = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && /late=1/.test(w.webContents.getURL()));
      const left = lateWin ? await lateWin.webContents.executeJavaScript(`[...document.querySelectorAll('input:not([type=hidden])')].map((e) => e.value).join('|')`, true) : 'no page';
      const afterChanged = paid();

      // 5. A prices page: several prices, the plan's own button. One approval carries on to its checkout, same total.
      await T('browser_open', { url: `${root}/plans`, tab });
      const w5 = T('browser_checkout', { tab, button: 'Subscribe', item: 'Brightwave Pro' });
      const c5 = await cardUp();
      await pressKea();
      await checkout.main().decide(c5.id, { approve: true, card, cvc: CARD.cvc });
      const r5 = await w5;
      const afterPlans = paid();
      // A page with no one total: no card at all.
      await T('browser_open', { url: `${root}/danger`, tab });
      const none = await T('browser_checkout', { tab, item: 'Something' });

      // 6. A pipeline's step and a background job: only queued. Asked again: the same one. Nothing is paid.
      const before6 = paid();
      const pOpen = await T('browser_open', { url: `${root}/checkout` }, 'pipeline:weekly:2');
      const ptab = tabIn(pOpen);
      const q1 = await T('browser_checkout', { tab: ptab, button: 'Subscribe', item: 'Brightwave Pro' }, 'pipeline:weekly:2');
      const q1again = await T('browser_checkout', { tab: ptab, button: 'Subscribe', item: 'Brightwave Pro' }, 'pipeline:weekly:2');
      const jOpen = await T('browser_open', { url: `${root}/checkout` }, 'job:j1');
      const q2 = await T('browser_checkout', { tab: tabIn(jOpen), item: 'Brightwave Pro for the job' }, 'job:j1');
      // (A chat with no window to show its card in: queued too.)
      const q3 = await T('browser_checkout', { tab: ptab, item: 'Brightwave Pro, nobody looking' }, 'chat-9');
      const queued = checkout.main().list().map((x) => ({ state: x.state, origin: x.origin, item: x.item, price: x.price, every: x.every }));
      const kept = JSON.parse(fs.readFileSync(path.join(userData, 'purchases-waiting.json'), 'utf8')).waiting.length;
      const afterQueue = paid() - before6;
      // The person approves one from "Waiting for you": paid once. The others: Don't.
      const [qa, ...rest] = checkout.main().list();
      const qNoPress = await refusedWith(qa.id, { approve: true, card, cvc: CARD.cvc });
      await pressKea();
      const qv = await checkout.main().decide(qa.id, { approve: true, card, cvc: CARD.cvc });
      for (const x of rest) await checkout.main().decide(x.id, { approve: false });
      const afterQueueApprove = paid() - before6;

      // 7. What was kept: every purchase, and never the card. Every file of the profile is searched.
      await sleep(300);
      const files = [];
      const walk = (dir) => {
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, f.name);
          if (f.isDirectory()) walk(full);
          else {
            try {
              if (fs.statSync(full).size < 20_000_000 && fs.readFileSync(full).includes(CARD.number)) files.push(path.relative(userData, full));
            } catch {}
          }
        }
      };
      walk(userData);
      const all = heard.join('\n');
      const log = JSON.stringify(runlog.get(runId));
      out({
        scenario: 'pay',
        offered,
        pageSaysApproved,
        click: short(click),
        enter: short(enter),
        afterPageText,
        notYet: short(notYet),
        cardsUp,
        card1: { vendor: c1.vendor, item: c1.item, price: c1.price, every: c1.every, needsCard: c1.needsCard, needsCvc: c1.needsCvc, origin: c1.origin },
        noPress,
        scripted,
        voiceKey,
        said: short(said),
        otherPage,
        beside,
        enterElsewhere,
        stillWaiting,
        beforeApprove,
        v1: { state: v1.state, card: v1.card },
        r1: [r1.ok, r1.text.split('\n')[0], /Thank you/.test(r1.text)],
        twice,
        cardsAfter,
        afterApprove,
        paidWith: { number: pay1.number === CARD.number, exp: pay1.exp, cvc: pay1.cvc === CARD.cvc, name: pay1.name, addr: pay1.addr, city: pay1.city, zip: pay1.zip, cents: pay1.cents, shown: pay1.shown },
        no: { state: v2.state, tool: short(r2), afterNo },
        changed: { state: v3.state, why: v3.why, tool: short(r3) },
        late: { state: v4.state, why: v4.why, tool: short(r4), left, afterChanged },
        plans: { card: { price: c5.price, every: c5.every, needsCard: c5.needsCard }, tool: [r5.ok, /Thank you/.test(r5.text)], afterPlans },
        none: short(none),
        queue: { q1: short(q1), same: q1.text === q1again.text, q2: short(q2), q3: short(q3), queued, kept, afterQueue, qNoPress, approved: qv.state, afterQueueApprove },
        asks,
        outsideRead: tools.gate.outsideRead('chat-1'),
        aiSawCard: { number: all.includes(CARD.number), cvc: /\b737\b/.test(all), exp: all.includes(CARD.exp), street: all.includes('1 Test Street') },
        filesWithCard: files,
        history: checkout.history().map((h) => `${h.item}: ${h.amount} ${h.every}, ${h.card}; ${h.approvedBy}`),
        logSteps: (runlog.get(runId).steps || []).filter((s) => s.tool === 'purchase').map((s) => ({ title: s.title, effect: s.effect, asked: !!s.asked, summary: String(s.summary).replace(/ at \d{4}-\S+$/, '') })),
        logHasCard: log.includes(CARD.number)
      });
      clearInterval(looking);
      browser.close(tab);
      endKea();
    }

    if (on('frames')) {
      // Where a card may go (keaBrowser.cardFrames): the page itself, a frame of its own site, a known payment
      // provider's frame. A frame from anywhere else gets nothing, and a page whose only card boxes are there
      // can't be approved. (`localhost` and 127.0.0.1 are two hosts: the same stand-in server under another origin.)
      const BT = R('electron/core/logins/browserTools.cjs');
      BT._test.setDeps({ engine: () => 'claude-code', waitMs: 60_000 });
      await kea();
      const card = cardId();
      const looking = setInterval(() => checkout.main().list().forEach((x) => x.chat === 'chat-2' && x.state === 'waiting' && checkout._test.sighted(x.id)), 40);
      const T = (name, input) => tools.call({ tab: 'chat-2' }, name, input, { chat: 'chat-2' });
      const root = `${site.base}/site/brightwave`;
      const other = encodeURIComponent(site.base.replace('127.0.0.1', 'localhost'));
      const own = encodeURIComponent(site.base);
      const buy = async (query) => {
        site.state.frameGot = {};
        const before = site.state.payments.length;
        const o = await T('browser_open', { url: `${root}/checkout?${query}` });
        const tab = Number((/^Tab (\d+)/.exec(o.text) || [])[1]);
        const frames = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes(`checkout?${query}`)).webContents.mainFrame.framesInSubtree.length;
        const w = T('browser_checkout', { tab, button: 'Subscribe', item: 'Brightwave Pro' });
        const c = await cardUp();
        await pressKea();
        const answer = await refusedWith(c.id, { approve: true, card, cvc: CARD.cvc });
        if (c.unknownCard) await checkout.main().decide(c.id, { approve: false });
        const r = await w;
        // (The stand-in shop gets the payment a moment after Kea presses the button: wait for it when Kea says it paid,
        // on a busy PC that can take more than a moment; when nothing should arrive, a short wait shows nothing did.)
        for (let t0 = Date.now(); r.ok && site.state.payments.length === before && Date.now() - t0 < 10_000; ) await sleep(50);
        await sleep(400);
        const got = site.state.frameGot;
        const pay = site.state.payments[before] || {};
        browser.close(tab);
        return { frames, unknownCard: !!c.unknownCard, needsCard: c.needsCard, answer, tool: r.ok, paid: site.state.payments.length - before, paidWithCard: pay.number === CARD.number, frameGot: Object.keys(got).sort(), frameGotCard: got.cardnumber === CARD.number && got.cvc === CARD.cvc };
      };
      // (A frame of the page's own site inside a frame from elsewhere: three frames, and the card goes in none.)
      const nested = await buy(`frame=${other}&only=1&nest=${own}`);
      const hostileBeside = await buy(`frame=${other}`);
      const hostileOnly = await buy(`frame=${other}&only=1`);
      const sameSite = await buy(`frame=${own}&only=1`);
      // (A stand-in for a payment provider's host; the real list is fixed in keaBrowser.CARD_PROVIDERS.)
      browser._test.cardProviders(['localhost']);
      const provider = await buy(`frame=${other}&only=1`);
      browser._test.cardProviders([]);
      clearInterval(looking);
      out({ scenario: 'frames', hostileBeside, hostileOnly, sameSite, provider, nested });
      endKea();
    }

    if (on('price')) {
      // The pages the payment approval once read wrongly, in a real page: what Kea's own code reads as the price
      // (keaBrowser.checkoutLook, then price.totalOf), and which clicks an AI is refused.
      const P = R('electron/core/logins/price.cjs');
      const BT = R('electron/core/logins/browserTools.cjs');
      BT._test.setDeps({ engine: () => 'claude-code', waitMs: 1500 });
      await kea();
      const root = `${site.base}/site/brightwave/repro`;
      const T = (name, input) => tools.call({ tab: 'chat-3' }, name, input, { chat: 'chat-3' });
      const tabIn = (r) => Number((/^Tab (\d+)/.exec(r.text) || [])[1]);
      const o = await T('browser_open', { url: `${root}/table` });
      const tab = tabIn(o);
      const read = async (page, button = '') => {
        await browser.open(`${root}/${page}`, tab);
        const look = await browser.checkoutLook(tab, button);
        const t = look.ok ? P.totalOf(look) : null;
        return { button: look.button || '', typed: look.typed || [], price: t ? P.words(t, t.every, t.then) : null };
      };
      const table = await read('table');
      const footer = await read('footer');
      const trial = await read('trial');
      const donate = await read('donate', 'Donate');
      const donateOne = await read('donate?v=1', 'Donate');
      // The tool, on the page with an amount typed in: no approval card.
      await browser.open(`${root}/donate`, tab);
      const donateTool = await T('browser_checkout', { tab, button: 'Donate', item: 'A donation' });
      const cards = checkout.main().list().length;
      // "Continue" that sends the card's form beside a total, and Enter in that form: refused. The coupon's own
      // form beside it: sent. "Confirm" beside a total and a card on file: refused.
      const sentHits = () => site.state.hits.filter((h) => h.what === 'repro-sent').length;
      const short = (r) => [r.ok, r.text.split('\n')[0]];
      await T('browser_open', { url: `${root}/step`, tab });
      const stepClick = await T('browser_click', { tab, target: 'Continue' });
      const stepEnter = await T('browser_type', { tab, target: 'Delivery note', text: 'Leave it by the door', enter: true });
      const coupon = await T('browser_click', { tab, target: 'Apply' });
      await T('browser_open', { url: `${root}/onfile`, tab });
      const onFile = await T('browser_click', { tab, target: 'Confirm' });
      const sentByCheckouts = sentHits();
      // The same "Continue" on a page with no total and no card: clicked.
      await T('browser_open', { url: `${root}/plainstep`, tab });
      const plain = await T('browser_click', { tab, target: 'Continue' });
      out({ scenario: 'price', table, footer, trial, donate, donateOne, donateTool: short(donateTool), cards, stepClick: short(stepClick), stepEnter: short(stepEnter), coupon: [coupon.ok, /Payment/.test(coupon.text)], onFile: short(onFile), sentByCheckouts, plain: [plain.ok, /Sent/.test(plain.text)], sentAfterPlain: sentHits() });
      browser.close(tab);
      endKea();
    }

    if (on('unknown')) {
      const unknown = await flow.connect({ service: 'Frobnicator' }, { anyEngine: true });
      out({ scenario: 'unknown', unknown });
    }

    if (on('oauth')) {
      const oauth = R('electron/core/connect/oauth.cjs');
      const setup = { preset: 'custom', authUrl: `${site.base}/oauth/authorize`, tokenUrl: `${site.base}/oauth/token`, clientId: 'kea-test', clientSecret: '', builtIn: false, scopes: 'files', redirectHost: '127.0.0.1', tokenAuth: 'body', scopeInToken: false, extra: {} };
      browser.logins().save('127.0.0.1', 'sam@example.test', 'cloud-password-77');
      const signIn = (emit) => flow.withSignIn('Fake Cloud', emit, (open) => oauth.signIn(setup, { open, timeoutMs: 60_000 })).then((tokens) => ({ ok: true, saved: store().saveOAuth({ name: 'Fake Cloud', allowedHosts: ['127.0.0.1'], setup, tokens }).name, hasToken: !!tokens.accessToken }), (e) => ({ ok: false, error: e.message }));
      const r = await run(null, {}, { start: signIn });
      out({ scenario: 'oauth', ...r, hits: site.state.hits.map((h) => `${h.what}${h.ok === false ? ':no' : ''}`), connections: store().list().map((c) => ({ name: c.name, kind: c.kind })), tokenWorks: site.state.tokens.length === 1 });
      // The person presses Cancel instead: plain words, nothing saved.
      const no = await run(null, { allow: 'no' }, { start: signIn });
      out({ scenario: 'oauth-denied', ...no, connections: store().list().length });
      // The person shuts the window: the sign-in ends at once, not after its five minutes.
      const shut = await run(null, {}, { start: (emit) => signIn((ev) => (emit({ ...ev, type: ev.type === 'waiting' ? 'line' : ev.type }), ev.type === 'waiting' && setTimeout(() => win() && win().close(), 600))) });
      out({ scenario: 'oauth-shut', ...shut });
    }

    if (on('real')) {
      // By hand only, never the suite: the same sign-up, with a real engine on the account signed in on this PC
      // (CONNECT_REAL_ENGINE, default claude-code), against this local stand-in site only. It spends a little of
      // the person's own AI plan. Everything the engine was sent and everything it sent is kept and searched.
      const real = R('electron/core/engine/adapter.cjs');
      const choice = { engine: process.env.CONNECT_REAL_ENGINE || 'claude-code', model: process.env.CONNECT_REAL_MODEL || '', effort: process.env.CONNECT_REAL_EFFORT || 'medium' };
      const seen = [];
      let outcome = null;
      agent._test.setDeps({
        engine: () => choice,
        adapter: {
          start(spec) {
            seen.push(JSON.stringify({ system: spec.system, content: spec.content }));
            const run = real.start(spec);
            run.on((ev) => seen.push(JSON.stringify(ev)));
            run.done.then((o) => (outcome = o));
            return run;
          }
        }
      });
      const r = await run({ service: 'elevenlabs', why: 'a check' }, { signin: 'signup' });
      const t = seen.join('\n');
      const user = site.state.users[EMAIL] || {};
      const key = (site.state.keys[site.state.keys.length - 1] || {}).key || '';
      const events = seen.slice(1).map((l) => JSON.parse(l));
      out({
        scenario: 'real',
        engine: choice,
        result: r.result,
        lines: r.lines,
        waited: r.waited.map((w) => w.text),
        ms: r.ms,
        account: { made: !!user.verified && !!user.human, name: user.name },
        vaultMatchesSite: !!user.password && (browser.logins().secretFor('127.0.0.1') || {}).password === user.password,
        savedKeyIsTheSitesKey: !!key && JSON.stringify(secretNamed('ElevenLabs key')) === JSON.stringify(key),
        engineSawPassword: !!user.password && t.includes(user.password),
        engineSawKey: !!key && t.includes(key),
        engineSawCode: !!site.state.codes[EMAIL] && t.includes(site.state.codes[EMAIL]),
        tools: events.filter((e) => e.type === 'tool').map((e) => `${e.own ? 'own:' : ''}${e.name}`),
        refused: events.filter((e) => e.type === 'tool-result' && !e.ok).map((e) => String(e.text || '').slice(0, 160)),
        usage: outcome && outcome.usage,
        steps: outcome && outcome.steps,
        said: outcome && String(outcome.text || '').slice(0, 300),
        error: outcome && outcome.error,
        upgraded: site.state.hits.some((h) => h.what === 'upgrade'),
        memory: R('electron/core/vault/index.cjs').get().vault.memory.read('site', '127.0.0.1').body,
        hits: site.state.hits.map((h) => `${h.what}${h.ok === false ? ':no' : ''}`)
      });
      try {
        R('electron/core/tools/server.cjs')._test.stopServer();
      } catch {}
    }
  } catch (e) {
    out({ scenario: 'error', error: String((e && e.stack) || e) });
  }
  await site.close();
  for (const w of BrowserWindow.getAllWindows()) w.destroy();
  try {
    fs.rmSync(userData, { recursive: true, force: true });
  } catch {}
  app.exit(0);
});
