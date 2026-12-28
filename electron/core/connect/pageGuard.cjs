// Pipelines: the web steps never hang on a page (Kea 0.137). Every call into a page has its own time limit; a page that
// stops answering (the call misses its limit, or Electron says the page is unresponsive or its renderer ended) is
// reloaded once in a fresh renderer, and if it freezes again the step is told plainly so it can move on. Loading waits
// for the page's HTML to be ready plus a short settle (its content stops changing), never for every request to finish
// (ads, analytics and long polls may never finish), and the whole page has a hard cap.
//
// What Electron does (checked against the local test site, packs/pipelines/test/fixtures/webElectron.cjs "probe"):
// - webContents.executeJavaScript waits until the page has finished loading, so on a page whose image or request never
//   finishes it never answers; webContents.mainFrame.executeJavaScript runs at once. Kea uses the frame's.
// - reload() alone doesn't bring back a page frozen by a script loop (the frozen renderer never answers the
//   navigation); ending the renderer (forcefullyCrashRenderer) and loading the address again does, in well under 1 s.
'use strict';

const DEFAULTS = { callSeconds: 6, pageSeconds: 45 };
const NAV_MS = 15000; // waiting for the page's HTML to be ready
const SETTLE_MS = 8000; // waiting for its content to stop changing (the old wait for text to stop growing was ~8 s)
const SETTLE_STEP = 500;

class FrozenError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.frozen = true;
    Object.assign(this, extra);
  }
}
class ClosedError extends Error {
  constructor(message = 'The page’s window was closed (the step was stopped).') {
    super(message);
    this.closed = true;
  }
}

/** The time limits for one step, from its settings (seconds; out-of-range values are clamped). */
function limits(o = {}) {
  const sec = (v, d, lo, hi) => {
    const n = Number(v);
    return (Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : d) * 1000;
  };
  const callMs = sec(o.callSeconds, DEFAULTS.callSeconds, 2, 60);
  const pageMs = sec(o.pageSeconds, DEFAULTS.pageSeconds, 10, 300);
  return { callMs, pageMs, navMs: Math.min(NAV_MS, pageMs), settleMs: Math.min(SETTLE_MS, pageMs) };
}

/** Flags a window's page sets when it stops answering or its renderer ends; calls waiting on it are woken at once. */
function watch(w) {
  if (w.__keaGuard) return w.__keaGuard;
  const g = { unresponsive: false, gone: '', destroyed: false, waiters: new Set() };
  const wake = () => {
    for (const f of [...g.waiters]) f();
  };
  const wc = w.webContents;
  wc.on?.('unresponsive', () => ((g.unresponsive = true), wake()));
  wc.on?.('responsive', () => (g.unresponsive = false));
  wc.on?.('render-process-gone', (_e, d) => ((g.gone = (d && d.reason) || 'gone'), wake()));
  wc.once?.('destroyed', () => ((g.destroyed = true), wake()));
  w.__keaGuard = g;
  return g;
}
const isGone = (w) => {
  try {
    return w.isDestroyed();
  } catch {
    return true;
  }
};

/** Run `js` in the page, at most `ms`. A miss (or an unresponsive or ended renderer) is a FrozenError. */
function call(w, js, ms) {
  if (isGone(w)) return Promise.reject(new ClosedError());
  const g = watch(w);
  if (g.gone) return Promise.reject(new FrozenError('The page stopped working (its renderer ended).'));
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      g.waiters.delete(check);
      fn(v);
    };
    const check = () => {
      if (g.destroyed) finish(reject, new ClosedError());
      else if (g.gone) finish(reject, new FrozenError('The page stopped working (its renderer ended).'));
      else if (g.unresponsive) finish(reject, new FrozenError('The page stopped answering (it may be stuck in a script).'));
    };
    const t = setTimeout(() => finish(reject, new FrozenError(`The page didn’t answer within ${Math.round(ms / 1000)} s (it may be stuck in a script).`)), ms);
    g.waiters.add(check);
    let p;
    try {
      const frame = w.webContents.mainFrame;
      p = frame && typeof frame.executeJavaScript === 'function' ? frame.executeJavaScript(js) : w.webContents.executeJavaScript(js);
    } catch (e) {
      return finish(reject, e);
    }
    Promise.resolve(p).then(
      (v) => finish(resolve, v),
      (e) => finish(reject, e)
    );
  });
}

const PROBE = '(() => { const b = document.body; return [b ? b.textContent.length : 0, document.getElementsByTagName("*").length, document.readyState]; })()';
// (For `quiet`: the text a person would see, and how many requests have finished, so a page still fetching what it
// shows counts as changing.)
const PROBE_QUIET = '(() => { const b = document.body; let n = 0; try { n = performance.getEntriesByType("resource").length; } catch {} return [b ? (b.innerText || "").length : 0, document.getElementsByTagName("*").length, document.readyState, n]; })()';
const QUIET_THIN = 400; // a page that shows less text than this while it has a lot of elements is still drawing

/**
 * Load `url` in the window: wait for its HTML to be ready (or the navigation cap), then until its content stops
 * changing for about 0.5 s (capped). Returns { status, url, ms, settled }. Throws FrozenError when the page stops
 * answering, ClosedError when the window is closed. `onReady(w)` runs once the HTML is ready (e.g. hiding banners).
 */
async function load(w, url, lim, { onReady, quiet = false, capMs } = {}) {
  if (isGone(w)) throw new ClosedError();
  const g = watch(w);
  const wc = w.webContents;
  const t0 = Date.now();
  // (A fresh navigation after the renderer ended starts a new renderer.)
  g.gone = '';
  g.unresponsive = false;
  let status = 0;
  const outcome = await new Promise((resolve) => {
    const off = () => {
      clearTimeout(t);
      wc.removeListener('dom-ready', ready);
      wc.removeListener('did-fail-load', failed);
      wc.removeListener('did-navigate', nav);
      g.waiters.delete(check);
    };
    const ready = () => (off(), resolve('ready'));
    const failed = (_e, code, _desc, _u, isMain) => {
      if (isMain === false || code === -3) return; // (-3: replaced by another navigation)
      off();
      resolve('failed');
    };
    const nav = (_e, _u, code) => (status = code || status);
    const check = () => {
      if (g.destroyed || g.gone) (off(), resolve(g.destroyed ? 'closed' : 'gone'));
    };
    const t = setTimeout(() => (off(), resolve('timeout')), lim.navMs);
    wc.on('dom-ready', ready);
    wc.on('did-fail-load', failed);
    wc.on('did-navigate', nav);
    g.waiters.add(check);
    Promise.resolve(w.loadURL(url)).catch(() => {});
  });
  if (outcome === 'closed') throw new ClosedError();
  if (outcome === 'gone') throw new FrozenError('The page stopped working while loading.');
  if (onReady) await onReady(w).catch((e) => {
    if (e?.frozen || e?.closed) throw e;
  });
  const settled = await settle(w, lim, t0, capMs ?? lim.settleMs, { quiet });
  return { status, url: safeUrl(w) || url, ms: Date.now() - t0, settled, outcome };
}

/**
 * Wait until the page's content stops changing: the text length and element count are the same on two checks 0.5 s
 * apart (a short page gets a couple more checks, as before, for pages that draw after loading). While the page is still
 * loading, keep checking for up to 3 s, then stop waiting for it. Capped at `capMs` (default: the step's settle cap).
 * Returns whether it settled.
 * `quiet` (the Kea browser, which reads what a page shows): the page counts as changing while requests are still
 * finishing, it has to hold still for two checks in a row (about 1 s; four when requests never stop), and a page that
 * shows almost no text while it has a lot of elements (an app that is still fetching what it shows: a video page, a feed) is waited on up to the cap.
 */
async function settle(w, lim, t0 = Date.now(), capMs = lim.settleMs, { quiet = false } = {}) {
  const wc = w.webContents;
  const until = Math.min(Date.now() + capMs, t0 + lim.pageMs);
  let last = '';
  let same = 0;
  let calm = 0;
  let lastRequests = -1;
  for (let i = 0; Date.now() < until; i++) {
    let probe;
    try {
      probe = await call(w, quiet ? PROBE_QUIET : PROBE, lim.callMs);
    } catch (e) {
      // (A frame replaced by a navigation can't answer: not frozen, just not settled yet.)
      if (e?.frozen || e?.closed) throw e;
      probe = null;
    }
    const [len, count, state, requests = 0] = probe || [0, 0, 'loading'];
    const dom = probe ? `${len}:${count}` : `x${i}`;
    const loading = state === 'loading' || (typeof wc.isLoadingMainFrame === 'function' && wc.isLoadingMainFrame());
    same = dom === last ? same + 1 : 0;
    // (`calm`: no request finished since the last check either. A page that keeps sending requests for good, a
    // counter or a poll, is settled once what it shows has held still for four checks.)
    calm = same > 0 && requests === lastRequests ? calm + 1 : 0;
    if (quiet) {
      if ((calm >= 2 || same >= 4) && !(len < QUIET_THIN && count > 150) && (!loading || Date.now() - t0 > 3000)) return true;
    } else if (same >= 1 && (len > 200 || i >= 2) && (!loading || Date.now() - t0 > 3000)) return true;
    last = dom;
    lastRequests = requests;
    await new Promise((r) => setTimeout(r, SETTLE_STEP));
  }
  return false;
}
const safeUrl = (w) => {
  try {
    return w.webContents.getURL();
  } catch {
    return '';
  }
};

/** End a frozen page's renderer (so the next load gets a fresh one), waiting briefly for it to go. */
async function endRenderer(w) {
  if (isGone(w)) return;
  const g = watch(w);
  if (g.gone) return;
  const gone = new Promise((r) => {
    const t = setTimeout(r, 3000);
    w.webContents.once('render-process-gone', () => (clearTimeout(t), r()));
  });
  try {
    w.webContents.forcefullyCrashRenderer();
  } catch {
    return;
  }
  await gone;
}

/** A promise with a hard cap: after `ms` it rejects with `make()` (the work itself is left to be cleaned up). */
function capped(p, ms, make) {
  let t;
  return Promise.race([p, new Promise((_, j) => (t = setTimeout(() => j(make()), ms)))]).finally(() => clearTimeout(t));
}

/**
 * Load `url` and run `read(w)` on it, never hanging: if the page freezes (or its renderer ends), it's reloaded once in a
 * fresh renderer and read again; if it freezes again, a FrozenError "The page froze, even after reloading." The whole
 * thing, the reload included, is capped at the page time limit. `log(note)` hears about a reload.
 */
async function openAndRead(w, url, lim, read, { onReady, log } = {}) {
  const once = async () => {
    const r = await load(w, url, lim, { onReady });
    return { load: r, page: await read(w, r) };
  };
  const work = (async () => {
    try {
      return await once();
    } catch (e) {
      if (!e?.frozen) throw e;
      log?.(`The page froze (${e.message.replace(/\.$/, '')}); reloading it once.`);
      await endRenderer(w);
      try {
        const r = await once();
        r.reloaded = true;
        return r;
      } catch (e2) {
        if (e2?.frozen) throw new FrozenError('The page froze, even after reloading.', { twice: true });
        throw e2;
      }
    }
  })();
  return capped(work, lim.pageMs, () => new FrozenError(`The page took longer than ${Math.round(lim.pageMs / 1000)} s to load and read, so Kea stopped waiting.`, { slow: true }));
}

module.exports = { DEFAULTS, limits, watch, call, load, settle, endRenderer, openAndRead, capped, FrozenError, ClosedError };
