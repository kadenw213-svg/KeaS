// The call button in the windows Kea opens beside its own (Kea's browser, a class site, a Connect or sign-in window,
// the school library, Payroll): one small round button near the bottom-left corner, drawn by Kea over the page and never
// part of it, so a site can't see, move or press it. It starts a call with Claude and hangs it up, and shows what
// the call is doing. docs/contracts/stage19.md.
'use strict';

const SIZE = 48; // the view; the button inside is 34 px, the rest is room for its ring and shadow
const MARGIN = 8;
// Kea's own line runs along the bottom of a browser window (logins/browserPreload.cjs, up to about 40 px): the button
// sits above it, so neither covers the other.
const ABOVE_LINE = 40;

/** What the button says, by what the call is doing (index.cjs: { status, muted, prompt }). */
function titleOf(state) {
  const s = state || {};
  if (s.prompt) return 'Claude is waiting for your answer. Click to open Kea.';
  if (s.status === 'connecting') return 'Calling Claude… Click to hang up.';
  if (s.status === 'listening') return s.muted ? 'On a call with Claude; your microphone is muted. Click to hang up.' : 'On a call with Claude: say what you want done. Click to hang up.';
  if (s.status === 'thinking') return 'On a call with Claude: Claude is working. Click to hang up.';
  if (s.status === 'speaking') return 'On a call with Claude: Claude is talking. Click to hang up.';
  return 'Call Claude: talk, and Claude talks back and works in Kea. Click to call.';
}

/** The button's look: off, loading (connecting), on (listening), working, speaking, muted, ask (Claude waits for an answer). */
function look(state) {
  const s = state || {};
  if (s.prompt) return 'ask';
  if (s.status === 'connecting') return 'loading';
  if (s.status === 'thinking') return 'working';
  if (s.status === 'speaking') return 'speaking';
  if (s.status === 'listening') return s.muted ? 'muted' : 'on';
  return 'off';
}

/** The button's page, in the theme's colours. Nothing in it comes from anywhere but this file. */
function html(c) {
  const css = `
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
body{display:grid;place-items:center;font:12px system-ui}
button{width:34px;height:34px;border-radius:50%;border:1px solid ${c['line-2']};background:${c.surface};color:${c['text-2']};display:grid;place-items:center;cursor:pointer;padding:0;box-shadow:0 1px 3px rgba(0,0,0,.18);transition:background .15s,color .15s,box-shadow .15s;outline:0}
button:hover{color:${c.text};border-color:${c['text-3']}}
button:focus-visible{box-shadow:0 0 0 2px ${c.accent}}
svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
body[data-look=on] button,body[data-look=working] button,body[data-look=speaking] button,body[data-look=loading] button{background:${c.accent};border-color:${c.accent};color:${c['on-accent']}}
body[data-look=speaking] button{animation:say 1.2s ease-in-out infinite}
body[data-look=loading] button,body[data-look=working] button{opacity:.7}
body[data-look=muted] button{border-color:${c.accent};color:${c.accent}}
body[data-look=ask] button{border-color:${c.bad};color:${c.bad}}
@keyframes say{50%{box-shadow:0 0 0 5px ${c['accent-soft']}}}
@media (prefers-reduced-motion:reduce){body[data-look=speaking] button{animation:none}}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Call</title><style>${css}</style></head><body data-look="off"><button id="v" type="button" aria-label="Call Claude" aria-pressed="false"><svg viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/></svg></button></body></html>`;
}

/** Where the button sits in a window whose page area is w × h. */
const boundsIn = (w, h) => ({ x: MARGIN, y: Math.max(0, h - SIZE - ABOVE_LINE), width: SIZE, height: SIZE });

module.exports = { html, titleOf, look, boundsIn, SIZE, MARGIN, ABOVE_LINE };
