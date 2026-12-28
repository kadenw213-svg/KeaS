// Runs in Electron (not plain Node): the Kea browser (electron/core/logins/keaBrowser.cjs) in real hidden windows
// against a small site on this PC, and prints one JSON line per scenario ("@@ {...}"). Used by
// test/browser/browser-electron.test.mjs.
//   node_modules\electron\dist\electron.exe test\browser\fixtures\browserElectron.cjs [scenario …]
// Scenarios: slow, refused, checks, media, scroll, feed.
// KEA_BROWSER_TEST_ROOT: another checkout's root, to run the same pages against its browser (before and after).
// A throwaway userData folder; ad blocking is stood in for (its lists come from the internet).
'use strict';
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-browser-'));
app.setPath('userData', userData);
app.commandLine.appendSwitch('disable-gpu');
process.env.KEA_BROWSER_ALLOW_LOCAL = '1';
const repo = process.env.KEA_BROWSER_TEST_ROOT || path.resolve(__dirname, '../../..');
const load = Module._load;
Module._load = function (req, parent, ...rest) {
  // (Only the session's one request filter, without the lists: what Kea's own check lets through is let through.)
  if (/adblock\.cjs$/.test(req))
    return {
      filter(ses, check) {
        ses.webRequest.onBeforeRequest((d, cb) => {
          try {
            cb({ cancel: check(d) === false });
          } catch {
            cb({ cancel: true });
          }
        });
      }
    };
  return load.call(this, req, parent, ...rest);
};
const out = (o) => process.stdout.write(`@@ ${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- The site ----------
const WORDS = 'The quick brown fox jumps over the lazy dog near the quiet river bank. ';
const article = (n) => Array.from({ length: n }, (_, i) => `<p>Paragraph ${i + 1}. ${WORDS.repeat(3)}</p>`).join('');
/** Thirty seconds of silence as a WAV file: something a page can play. */
function wav() {
  const rate = 8000;
  const data = Buffer.alloc(rate * 30);
  data.fill(128);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate, 28);
  h.writeUInt16LE(1, 32);
  h.writeUInt16LE(8, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const html = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
const PAGES = {
  // An app that draws its shell at once (a lot of elements, almost no text) and what it is for four seconds later,
  // while requests keep finishing: a video page behind its advert.
  '/slow': () =>
    html(
      'Slow app',
      `<div id="shell">${'<div class="cell"><span></span><i></i></div>'.repeat(120)}</div><p>0:01 / 0:06</p><div id="main"></div>
<script>
  let n = 0;
  const tick = setInterval(() => { fetch('/ping?' + n++).catch(() => {}); if (n > 12) clearInterval(tick); }, 300);
  setTimeout(() => { document.getElementById('main').innerHTML = '<h1>The real page</h1>' + ${JSON.stringify(article(12))}; }, 4000);
</script>`
    ),
  '/small': () => html('Small', '<h1>Small page</h1><p>Only this line.</p>'),
  // A normal page that carries a check nobody sees: a hidden frame, the badge in the corner, a button that runs one when pressed.
  '/badge': () =>
    html(
      'Forum',
      `<h1>Forum</h1>${article(8)}
<div style="visibility:hidden"><iframe src="/recaptcha/enterprise/anchor?k=1" width="256" height="60"></iframe></div>
<div class="grecaptcha-badge" style="position:fixed;right:0;bottom:0"><iframe src="/recaptcha/api2/anchor?k=2&size=invisible" width="256" height="60"></iframe></div>
<button class="g-recaptcha" data-size="invisible" style="width:200px;height:48px">Send</button>`
    ),
  // The check is the page.
  '/wall': () => html('One more step', '<h1>One more step</h1><p>Show us you are a person.</p><div class="h-captcha"><iframe src="/hcaptcha/frame" width="300" height="78"></iframe></div>'),
  // A page that reads normally, with a check box in its form.
  '/form': () => html('Sign up', `<h1>Sign up</h1>${article(8)}<form><input name="email"><div class="g-recaptcha" style="width:304px;height:78px"><iframe src="/recaptcha/api2/anchor?k=3" width="304" height="78"></iframe></div><button>Create</button></form>`),
  '/recaptcha/enterprise/anchor': () => html('check', 'check'),
  '/recaptcha/api2/anchor': () => html('check', 'check'),
  '/hcaptcha/frame': () => html('check', '<input type="checkbox"> I am human'),
  // Sound that starts by itself: on the page, in a frame of another site, and inside a shadow root.
  '/media': (base) =>
    html(
      'Media',
      `<h1>Media</h1>${article(6)}<audio id="a" src="/tone.wav" autoplay loop></audio><div id="host"></div>
<iframe id="f" src="${base.replace('127.0.0.1', 'localhost')}/mediaframe" width="300" height="80"></iframe>
<script>
  const root = document.getElementById('host').attachShadow({ mode: 'open' });
  const b = document.createElement('audio'); b.id = 'b'; b.src = '/tone.wav'; b.loop = true; root.append(b);
  b.play().catch(() => {});
  window.states = () => ({ a: !document.getElementById('a').paused, b: !b.paused });
  window.playAll = () => { document.getElementById('a').play().catch(() => {}); b.play().catch(() => {}); };
</script>`
    ),
  '/mediaframe': () => html('Frame', '<audio id="c" src="/tone.wav" autoplay loop></audio><script>window.states = () => ({ c: !document.getElementById("c").paused }); window.playAll = () => document.getElementById("c").play().catch(() => {});</script>'),
  // A feed that loads twenty more items each time its end is reached, sixty in all.
  '/scroll': () =>
    html(
      'Feed',
      `<h1>Feed</h1><div id="list"></div><p id="end">End of what is loaded</p>
<script>
  let n = 0;
  const more = () => { if (n >= 60) return; const l = document.getElementById('list'); for (let i = 0; i < 20; i++) { n++; const d = document.createElement('div'); d.style.height = '120px'; d.innerHTML = '<a href="/item/' + n + '">Item ' + n + ' of the feed</a> <a href="/user/' + n + '">by user ' + n + '</a>'; l.append(d); } };
  more();
  let busy = false;
  addEventListener('scroll', () => { if (busy || innerHeight + scrollY < document.body.scrollHeight - 200) return; busy = true; setTimeout(() => { more(); busy = false; }, 400); });
</script>`
    )
};
const RSS = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Site news</title><link>https://news.example/</link>
<item><title>First story</title><link>https://news.example/first</link><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;What happened first.&lt;/p&gt;</description></item>
<item><title>Second story</title><link>https://news.example/second</link><pubDate>Tue, 22 Dec 2026 10:00:00 GMT</pubDate><description>What happened next.</description></item>
</channel></rss>`;
function startSite() {
  const tone = wav();
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      const base = `http://${req.headers.host}`;
      const send = (code, type, body) => {
        res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
        res.end(body);
      };
      if (u.pathname === '/tone.wav') return send(200, 'audio/wav', tone);
      if (u.pathname === '/ping') return send(200, 'text/plain', 'ok');
      if (u.pathname === '/refused') return send(403, 'text/html', '<html><head><title>shop.example</title></head><body></body></html>');
      if (u.pathname === '/busy') return send(429, 'text/html', html('Slow down', '<p>Too many requests.</p>'));
      if (u.pathname === '/gone') return send(404, 'text/html', html('Not found', '<h1>Not found</h1>'));
      if (u.pathname === '/rss') return send(200, 'application/rss+xml; charset=utf-8', RSS);
      if (u.pathname.startsWith('/item/')) return send(200, 'text/html', html('Item', `<h1>Item ${u.pathname.slice(6)}</h1>`));
      const page = PAGES[u.pathname];
      return page ? send(200, 'text/html; charset=utf-8', page(base)) : send(404, 'text/html', html('Not found', 'Not found'));
    });
    // (Closing doesn't wait for the pages' open connections.)
    srv.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${srv.address().port}`, close: () => (srv.closeAllConnections?.(), srv.close()) }));
  });
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const site = await startSite();
  const base = site.base;
  const B = require(path.join(repo, 'electron/core/logins/keaBrowser.cjs'));
  const T = require(path.join(repo, 'electron/core/logins/browserTools.cjs'));
  const want = process.argv.slice(2).filter((a) => !a.startsWith('-') && !a.endsWith('.cjs'));
  const on = (s) => !want.length || want.includes(s);
  const frames = (tab) => B.windowOf(tab).webContents.mainFrame.framesInSubtree;
  const states = async (tab) => {
    const all = {};
    for (const f of frames(tab)) Object.assign(all, await f.executeJavaScript('window.states ? window.states() : {}').catch(() => ({})));
    return all;
  };
  const run = async (name, fn) => {
    const t0 = Date.now();
    try {
      const r = await fn();
      out({ scenario: name, ms: Date.now() - t0, ...r });
    } catch (e) {
      out({ scenario: name, ms: Date.now() - t0, error: String((e && e.stack) || e).slice(0, 1500) });
    }
  };
  try {
    if (on('slow'))
      await run('slow', async () => {
        const t0 = Date.now();
        const p = await B.open(`${base}/slow`);
        const slowMs = Date.now() - t0;
        const t1 = Date.now();
        const s = await B.open(`${base}/small`);
        return { text: p.text.slice(0, 200), length: p.text.length, slowMs, small: s.text, smallMs: Date.now() - t1 };
      });
    if (on('refused'))
      await run('refused', async () => {
        const refused = await B.open(`${base}/refused`);
        const busy = await B.open(`${base}/busy`);
        const gone = await B.open(`${base}/gone`);
        const fine = await B.open(`${base}/small`, gone.tab);
        return { refused: { status: refused.status, said: T.pageText(refused) }, busy: { status: busy.status, said: T.pageText(busy) }, gone: { status: gone.status, said: T.pageText(gone) }, fine: { status: fine.status, said: T.pageText(fine) } };
      });
    if (on('checks'))
      await run('checks', async () => {
        const pick = (p) => ({ captcha: !!p.captcha, wall: !!p.wall, length: p.text.length, said: T.pageText(p).split('\n').slice(0, 2).join('\n') });
        return { badge: pick(await B.open(`${base}/badge`)), wall: pick(await B.open(`${base}/wall`)), form: pick(await B.open(`${base}/form`)) };
      });
    if (on('media'))
      await run('media', async () => {
        const p = await B.open(`${base}/media`);
        await sleep(2600);
        const hidden = await states(p.tab);
        // (Shown to the person: what they start plays.)
        B.show(p.tab);
        await sleep(300);
        for (const f of frames(p.tab)) await f.executeJavaScript('window.playAll && window.playAll(); 1', true).catch(() => {});
        await sleep(2600);
        const shown = await states(p.tab);
        B.windowOf(p.tab).hide();
        await sleep(600);
        const hiddenAgain = await states(p.tab);
        return { hidden, shown, hiddenAgain, text: p.text.slice(0, 40) };
      });
    if (on('scroll'))
      await run('scroll', async () => {
        const p = await B.open(`${base}/scroll`);
        const first = { has20: /Item 20 of the feed/.test(p.text), has21: /Item 21 of the feed/.test(p.text) };
        const s = B.scroll ? await B.scroll(p.tab, 2) : null;
        const links = B.scroll ? await B.read(p.tab, 0, { links: true, match: '/item/' }) : null;
        const after = B.scroll ? await B.scroll(p.tab, 5) : null;
        return {
          first,
          scrolled: s && { scrolled: s.scrolled, grew: s.grew, starts: s.page.text.slice(0, 40), has60: /Item 60 of the feed/.test(s.page.text), has41: /Item 41 of the feed/.test(s.page.text) },
          links: links && { n: links.links.length, total: links.linksTotal, first: links.links[0], last: links.links[links.links.length - 1], said: T.pageText(links).split('\n').slice(0, 8).join('\n') },
          after: after && { scrolled: after.scrolled, grew: after.grew, text: after.page.text }
        };
      });
    if (on('feed'))
      await run('feed', async () => {
        const p = await B.open(`${base}/rss`);
        return { feed: !!p.feed, text: p.text, said: T.pageText(p) };
      });
  } finally {
    global.keaQuitting = true;
    for (const t of B.list()) B.close(t.tab);
    site.close();
    try {
      fs.rmSync(userData, { recursive: true, force: true });
    } catch {}
    app.exit(0);
  }
});
