// Developer aid, only in a development copy (dev.cjs DEV_HOOKS, window.cjs): KEA_WALK=<folder> lets the KEA_EVAL script take
// screenshots while it runs, so one launch can walk the whole app (scripts/walk.cjs).
//
// The page asks with console.debug('[walk:shot] <name>'); this saves <folder>/<name>.png and answers by calling
// window.__walkShot(name). <folder>/walk.json lists every screenshot in order, with the page's warnings and errors
// since the one before, and is rewritten after each, so a walk that stops part way still leaves its record. The script
// ends with console.debug('[walk:done] <json>'), its own summary, kept as `result` (`finished` is true once it has).
//
// A page in front of the person (docs/contracts/stage17.md): console.debug('[walk:page] <json>') with
//   { id, open: <address>, own?: 'class site' }  a web page in a window: the person's own (as School's class-site
//                                                window is) with `own`, else a Kea browser tab brought up
//   { id, shot: <name> }                         <folder>/<name>.png of the page in front, listed like the rest
//   { id, close: true }                          every page the walk opened is closed
//   { id, size: '900x700' }                      Kea's own window at that size (a narrow window's screenshot)
//   { id, press: <selector> }                    a real click on Kea's own window, on that element (the operating
//                                                system's kind, which a purchase's Approve asks for)
// each answered by window.__walkPage(id, { ok, tab?, error? }).
// console.debug('[walk:window] <name>') is a screenshot of a window Kea opens beside its own: a tab of Kea's browser on
// a page served from this PC, shown the way a hand-over shows it, with the voice button Kea draws over it
// (core/voice). The button is a view of its own, so the picture is the page with the button laid over it where it sits.
'use strict';
const fs = require('fs');
const path = require('path');

const ASK = '[walk:shot] ';
const DONE = '[walk:done] ';
const PAGE = '[walk:page] ';
const WINDOW = '[walk:window] ';
const safeName = (s) => String(s).replace(/[^\w.-]+/g, '-').slice(0, 80) || 'shot';

function attach(win, folder) {
  const wc = win.webContents;
  fs.mkdirSync(folder, { recursive: true });
  const shots = [];
  let problems = [];
  let queue = Promise.resolve();
  let result = null;
  const save = () => fs.writeFileSync(path.join(folder, 'walk.json'), JSON.stringify({ at: new Date().toISOString(), finished: !!result, result, shots }, null, 2));
  const shoot = async (asked, before) => {
    const name = safeName(asked);
    const rec = { name, file: `${name}.png`, problems: before };
    try {
      const img = await wc.capturePage();
      const size = img.getSize();
      fs.writeFileSync(path.join(folder, rec.file), img.toPNG());
      Object.assign(rec, size);
    } catch (err) {
      rec.error = String(err?.message || err);
    }
    shots.push(rec);
    save();
    console.log('[walk]', rec.name, rec.error ? `FAILED ${rec.error}` : `${rec.width}x${rec.height}`, rec.problems.length ? `(${rec.problems.length} page problems)` : '');
    await wc.executeJavaScript(`window.__walkShot && window.__walkShot(${JSON.stringify(asked)})`).catch(() => {});
  };
  // The pages the walk has open: the person's own windows it made, and the Kea browser tabs it brought up.
  const own = [];
  const keaTabs = [];
  const page = async (o, before) => {
    if (o.size) {
      // (Kea's own window at another size, for a screenshot of how a screen fits a narrow window.)
      const m = /^(\d{3,4})x(\d{3,4})$/.exec(String(o.size));
      if (!m) return { ok: false, error: 'a size is like 900x700' };
      win.setSize(Number(m[1]), Number(m[2]));
      await sleep(400);
      // (A window that isn't in front may still hold the frame from before the resize: one picture is taken and
      // thrown away, so the next screenshots are of what is there now.)
      await wc.capturePage().catch(() => {});
      await sleep(200);
      return { ok: true };
    }
    const browser = require('../logins/keaBrowser.cjs');
    if (o.open && o.own) {
      const { BrowserWindow } = require('electron');
      const w = new BrowserWindow({ show: true, width: 980, height: 760, title: 'Kea: class site', autoHideMenuBar: true, webPreferences: { partition: 'persist:walk-page', sandbox: true, contextIsolation: true, nodeIntegration: false } });
      own.push(w);
      await w.loadURL(String(o.open));
      return { ok: true, tab: require('../logins/frontPage.cjs').track(w, String(o.own)) };
    }
    if (o.open) {
      const p = await browser.open(String(o.open));
      keaTabs.push(p.tab);
      browser.show(p.tab);
      return { ok: true, tab: p.tab };
    }
    if (o.shot) {
      const front = browser.front();
      const w = front && browser.windowOf(front.tab);
      const name = safeName(o.shot);
      const rec = { name, file: `${name}.png`, problems: before, page: front ? front.url : '' };
      try {
        if (!w) throw new Error('no page is in front');
        const img = await w.webContents.capturePage();
        fs.writeFileSync(path.join(folder, rec.file), img.toPNG());
        Object.assign(rec, img.getSize());
      } catch (err) {
        rec.error = String(err?.message || err);
      }
      shots.push(rec);
      save();
      console.log('[walk]', rec.name, rec.error ? `FAILED ${rec.error}` : `${rec.width}x${rec.height}`, '(the page in front)');
      return { ok: !rec.error, error: rec.error };
    }
    if (o.press) {
      // (The person's own click on Kea's window, as the operating system sends one: an approval that only takes
      // a real press, a purchase's Approve, can be walked. A script's click in the page is not one.)
      const at = await wc.executeJavaScript(`(() => { const e = document.querySelector(${JSON.stringify(String(o.press))}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`, true);
      if (!at) return { ok: false, error: `nothing matches ${o.press}` };
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
      return { ok: true };
    }
    if (o.close) {
      for (const w of own.splice(0)) if (!w.isDestroyed()) w.destroy();
      for (const t of keaTabs.splice(0)) browser.close(t);
      return { ok: true };
    }
    return { ok: false, error: 'nothing asked for' };
  };
  const shootWindow = async (asked, before) => {
    const name = safeName(asked);
    const rec = { name, file: `${name}.png`, problems: before, window: 'Kea browser' };
    try {
      const img = await agentWindowShot();
      fs.writeFileSync(path.join(folder, rec.file), img.toPNG());
      Object.assign(rec, img.getSize());
    } catch (err) {
      rec.error = String(err?.message || err);
    }
    shots.push(rec);
    save();
    console.log('[walk]', rec.name, rec.error ? `FAILED ${rec.error}` : `${rec.width}x${rec.height}`);
    await wc.executeJavaScript(`window.__walkShot && window.__walkShot(${JSON.stringify(asked)})`).catch(() => {});
  };
  // (Newer Electron passes one details object; older ones passed the parts as arguments.)
  wc.on('console-message', (e, level, message) => {
    const d = e && typeof e.message === 'string' ? { level: { warning: 2, error: 3 }[e.level] ?? 0, message: e.message } : { level, message: String(message) };
    if (d.message.startsWith(ASK)) {
      const asked = d.message.slice(ASK.length).trim();
      // (What the page reported up to the moment it asked belongs to this screenshot.)
      const before = problems;
      problems = [];
      queue = queue.then(() => shoot(asked, before));
    } else if (d.message.startsWith(PAGE)) {
      const before = problems;
      let o = {};
      try {
        o = JSON.parse(d.message.slice(PAGE.length));
      } catch {}
      if (o.shot) problems = [];
      queue = queue.then(async () => {
        let r;
        try {
          r = await page(o, before);
        } catch (err) {
          r = { ok: false, error: String(err?.message || err) };
        }
        await wc.executeJavaScript(`window.__walkPage && window.__walkPage(${JSON.stringify(o.id)}, ${JSON.stringify(r)})`).catch(() => {});
      });
    } else if (d.message.startsWith(WINDOW)) {
      const asked = d.message.slice(WINDOW.length).trim();
      const before = problems;
      problems = [];
      queue = queue.then(() => shootWindow(asked, before));
    } else if (d.message.startsWith(DONE)) {
      // (The script's own summary: what it couldn't open. Saved after the screenshots still in the queue.)
      queue = queue.then(() => {
        try {
          result = JSON.parse(d.message.slice(DONE.length));
        } catch {
          result = { failed: ['the walk script ended with a summary that could not be read'] };
        }
        save();
      });
    } else if (d.level >= 2) problems.push(d.message.slice(0, 400));
  });
  save();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A tab of Kea's browser on a page from this PC, shown, with the voice button over it. → the picture. */
async function agentWindowShot() {
  const { nativeImage } = require('electron');
  const http = require('http');
  const page =
    '<!doctype html><meta charset="utf-8"><title>Example sign-in</title><body style="font:16px system-ui;margin:0;background:#fff;color:#222"><div style="max-width:420px;margin:80px auto;padding:0 24px"><h1 style="font-size:24px">Sign in to Example</h1><p>A page from this PC, standing in for a site Kea has open.</p><p><input placeholder="Email" style="width:100%;padding:10px;margin:6px 0;box-sizing:border-box"><input placeholder="Password" type="password" style="width:100%;padding:10px;margin:6px 0;box-sizing:border-box"></p><button style="padding:10px 18px">Sign in</button></div></body>';
  const server = http.createServer((_q, res) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const was = process.env.KEA_BROWSER_ALLOW_LOCAL;
  process.env.KEA_BROWSER_ALLOW_LOCAL = '1';
  const kb = require('../logins/keaBrowser.cjs');
  const voice = require('../voice/index.cjs')._test;
  let tab = 0;
  try {
    tab = (await kb.open(`http://127.0.0.1:${server.address().port}/`)).tab;
    kb.show(tab);
    // (Kea's own line along the bottom, as while it connects a service: the button sits above it.)
    kb.setStrip(tab, { text: 'Connecting Example: reading the sign-in page' });
    // (The button is added when the window shows; its page then loads.)
    let c = null;
    for (let i = 0; i < 60 && !c; i++) {
      await sleep(100);
      c = [...voice.chips.values()].find((x) => !x.win.isDestroyed() && x.win.isVisible() && x.win.getTitle() !== '' && !x.view.webContents.isLoading());
    }
    if (!c) throw new Error('the window got no voice button');
    const size = /^(\d{3,4})x(\d{3,4})$/.exec(String(process.env.KEA_CAPTURE_SIZE || ''));
    if (size) c.win.setContentSize(Number(size[1]), Number(size[2]));
    await c.view.webContents.insertCSS('*,*::before,*::after{transition:none!important;animation:none!important}');
    await sleep(700);
    const under = await c.win.webContents.capturePage();
    const over = await c.view.webContents.capturePage();
    const b = c.view.getBounds();
    const [cw] = c.win.getContentSize();
    const { width: W, height: H } = under.getSize();
    const scale = W / cw;
    const out = Buffer.from(under.toBitmap());
    const o = over.getSize();
    const ob = over.toBitmap();
    // (Laid over where the view sits: source-over, one pixel at a time. Both pictures are BGRA.)
    for (let y = 0; y < o.height; y++) {
      for (let x = 0; x < o.width; x++) {
        const X = Math.round(b.x * scale) + x;
        const Y = Math.round(b.y * scale) + y;
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const s = (y * o.width + x) * 4;
        const d = (Y * W + X) * 4;
        const a = ob[s + 3] / 255;
        for (let k = 0; k < 3; k++) out[d + k] = Math.round(ob[s + k] + out[d + k] * (1 - a));
        out[d + 3] = 255;
      }
    }
    const picture = nativeImage.createFromBitmap(out, { width: W, height: H });
    // Then the real thing, in that window, with voice on (the walk turned it on with a stand-in microphone): the
    // hold-to-talk key pressed on the site's page reaches voice, and the button there turns voice off and on again.
    const until = async (fn, what) => {
      for (let i = 0; i < 40; i++) {
        if (fn()) return;
        await sleep(100);
      }
      throw new Error(what);
    };
    const page = c.win.webContents;
    if (!voice.state().on) throw new Error('voice was not on when the window opened');
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Space', modifiers: ['control'] });
    await until(() => voice.state().holding, 'holding Ctrl+Space in a window Kea opened did not reach voice');
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Space', modifiers: ['control'] });
    await until(() => !voice.state().holding, 'letting go of Ctrl+Space in a window Kea opened did not reach voice');
    const press = () => {
      for (const type of ['mouseDown', 'mouseUp']) c.view.webContents.sendInputEvent({ type, x: b.width / 2, y: b.height / 2, button: 'left', clickCount: 1 });
    };
    press();
    await until(() => !voice.state().on, 'the voice button in a window Kea opened did not turn voice off');
    press();
    await until(() => voice.state().on, 'the voice button in a window Kea opened did not turn voice back on');
    return picture;
  } finally {
    if (was === undefined) delete process.env.KEA_BROWSER_ALLOW_LOCAL;
    else process.env.KEA_BROWSER_ALLOW_LOCAL = was;
    try {
      if (tab) kb.close(tab);
    } catch {}
    server.close();
  }
}

module.exports = { attach };
