// Runs in every page of the Kea browser (keaBrowser.cjs registers it on the browser's own session), in a world of
// its own: the page's scripts can't see it or call it. In every frame it keeps a hidden tab from playing videos and
// sound (section 0 below). Two more jobs, both for the page's top frame only:
//
// 1. Remember a sign-in the person types. When they sign in to a site themselves in a Kea browser window, the user
//    name and password go straight to the main process ('keaBrowser:seen'), which keeps them in the password vault
//    (vault.cjs) once the sign-in has worked. Next time Kea signs in there by itself. Nothing is sent anywhere else,
//    and no AI is given them.
// 2. Kea's line at the bottom of the window ('keaBrowser:strip'): what Kea is doing there ("Connecting ElevenLabs:
//    making the key"), or the one thing it needs the person to do ("Type the code from your email"), with at most one
//    button. Only a real click by the person answers it (event.isTrusted), so a page can't press it.
//
// A sandboxed preload: it can load nothing but 'electron'. Styles are set one property at a time (a page's own
// content rules may refuse style text, never a property set from here).
'use strict';
const { ipcRenderer } = require('electron');

// ---------- 0. A hidden tab plays nothing (every frame) ----------
// A tab the person can't see has no one watching: a video or an advert that starts by itself there is paused as it
// starts. The main process says whether this frame's tab is hidden ('keaBrowser:hidden': asked once, then told when
// the window is shown or hidden). A window that is showing is never touched: the person presses play there.
(() => {
  let hidden = false;
  const playing = (root, out, depth) => {
    for (const m of root.querySelectorAll('video, audio')) if (!m.paused) out.push(m);
    // (Players that keep their video inside an open shadow root.)
    if (depth < 4) for (const e of root.querySelectorAll('*')) if (e.shadowRoot) playing(e.shadowRoot, out, depth + 1);
    return out;
  };
  const stop = () => {
    if (!hidden || !document.documentElement) return;
    try {
      for (const m of playing(document, [], 0)) m.pause();
    } catch {}
  };
  const set = (v) => {
    hidden = v === true;
    stop();
  };
  for (const ev of ['play', 'playing']) {
    document.addEventListener(ev, (e) => {
      try {
        if (hidden && e.target && typeof e.target.pause === 'function') e.target.pause();
      } catch {}
    }, true);
  }
  // (A player inside a shadow root keeps its events to itself: looked for every two seconds while hidden.)
  setInterval(stop, 2000);
  ipcRenderer.on('keaBrowser:hidden', (_e, v) => set(v));
  ipcRenderer.invoke('keaBrowser:hidden').then(set, () => {});
})();

(() => {
  if (!process.isMainFrame) return;

  // ---------- 1. A sign-in the person types ----------
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const userBoxOf = (root) =>
    [...root.querySelectorAll('input')].filter(shown).find((e) => /^(email|text|tel)$/.test(e.type || 'text') && /user|email|login|account|identifier|phone|name/i.test([e.autocomplete, e.name, e.id, e.placeholder, e.getAttribute('aria-label')].join(' ')));
  let last = '';
  function seen(from) {
    try {
      const form = (from && (from.form || (from.closest && from.closest('form')))) || document;
      const pw = [...form.querySelectorAll('input[type=password]')].filter(shown).find((e) => e.value);
      const user = userBoxOf(form) || userBoxOf(document);
      const username = user && user.value ? String(user.value).slice(0, 200) : '';
      const password = pw ? String(pw.value).slice(0, 500) : '';
      if (!username && !password) return;
      const key = `${username}\n${password}`;
      if (key === last) return;
      last = key;
      ipcRenderer.send('keaBrowser:seen', { username, password });
    } catch {}
  }
  document.addEventListener('submit', (e) => seen(e.target), true);
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('button, input[type=submit], [role=button]');
    if (b) seen(b);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') seen(e.target);
  }, true);

  // ---------- 2. Kea's line at the bottom of the window ----------
  let host = null;
  let state = null;
  const style = (el, props) => {
    for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v, 'important');
    return el;
  };
  function draw() {
    if (host) host.remove();
    host = null;
    if (!state || !(state.text || state.need) || !document.documentElement) return;
    const need = !!state.need;
    host = document.createElement('kea-line');
    host.setAttribute('data-kea-line', need ? 'need' : 'working');
    style(host, { all: 'initial', position: 'fixed', left: '0', right: '0', bottom: '0', 'z-index': '2147483647', display: 'flex', 'align-items': 'center', gap: '10px', padding: need ? '10px 16px' : '6px 16px', font: '13px/1.4 "Segoe UI", system-ui, sans-serif', color: need ? '#ffffff' : '#e8eaed', background: need ? '#1f5fd0' : 'rgba(32,33,36,0.92)', 'box-shadow': '0 -1px 6px rgba(0,0,0,0.25)', 'pointer-events': 'auto' });
    const mark = document.createElement('span');
    mark.textContent = 'Kea';
    style(mark, { 'font-weight': '600', 'letter-spacing': '0.02em', opacity: need ? '1' : '0.8' });
    const words = document.createElement('span');
    words.textContent = need ? `Kea needs you: ${state.need}` : state.text;
    style(words, { flex: '1 1 auto', 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'font-weight': need ? '600' : '400' });
    // ("Kea needs you: …" names Kea already.)
    if (need) host.append(words);
    else host.append(mark, words);
    if (state.choice && state.choice.id && state.choice.label) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = String(state.choice.label).slice(0, 60);
      b.setAttribute('data-kea-choice', String(state.choice.id));
      style(b, { all: 'initial', font: '600 13px/1.4 "Segoe UI", system-ui, sans-serif', color: '#1f5fd0', background: '#ffffff', padding: '5px 12px', 'border-radius': '6px', cursor: 'pointer', 'white-space': 'nowrap' });
      const id = String(state.choice.id);
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // (Only the person's own click, or Kea's own checks standing in for the person: never the page's scripts.)
        if (e.isTrusted || state.trust === 'test') ipcRenderer.send('keaBrowser:answer', id);
      }, true);
      host.append(b);
    }
    document.documentElement.append(host);
  }
  ipcRenderer.on('keaBrowser:strip', (_e, s) => {
    state = s && typeof s === 'object' ? s : null;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', draw, { once: true });
    else draw();
  });
})();
