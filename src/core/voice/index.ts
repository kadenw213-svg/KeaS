// Voice (docs/contracts/stage19.md): two separate things on one microphone button.
// - A call with Claude (call.ts): the button in the header and in every window Kea opens, or Ctrl+Alt+V. The person
//   talks, Claude talks back and works with Kea's tools. It is Claude Code's own voice call; no chat opens.
// - Voice typing (a document's menu): Kea types what is said where the cursor is, with a speech model on this PC
//   (engine.ts, typing.ts). It works on any AI and needs no call.
import { api } from '../../lib/api';
import { toast } from '../../store';
import { setting } from '../settings';
import { closeMic, hearAudio, hearText, isStandIn, onHeard, onIdle, openMic, setStandIn } from './engine';
import { initCall, onBeforeCall, toggleCall } from './call';
import { useVoice, voice } from './store';
import { typeHeard, watchCursor } from './typing';

export { useVoice } from './store';
export { refreshVoiceModels } from './engine';
export { answerAsk, hangUp, muteCall, startCall, toggleCall } from './call';

/** Start voice typing: Kea types what is said where the cursor is, until it is turned off. */
export async function startTyping() {
  if (voice().call.status !== 'off' || voice().calling) return void toast('Hang up the call first: voice typing would type what you say to Claude.');
  if ((await openMic()) !== 'ok') return;
  watchCursor(true);
  voice().set({ on: true });
}
export function stopTyping() {
  watchCursor(false);
  closeMic();
  const s = voice();
  s.set({ on: false, ...(s.status === 'setup' || s.status === 'error' ? { status: 'off', error: '' } : {}) });
}
/** Voice typing on or off (a document's menu; the header's button turns it off). */
export function toggleTyping() {
  const s = voice();
  if (s.status === 'loading') return;
  // (The download card is showing: asking again puts it away.)
  if (s.on || s.status === 'setup' || s.status === 'error') return stopTyping();
  void startTyping();
}

let started = false;
/** Once, when the window starts: the call's key and buttons, and what voice typing hears. */
export function initVoice() {
  if (started) return;
  started = true;
  onHeard((h) => {
    if (typeHeard(h.text, h.seconds) === 'stop') stopTyping();
  });
  onIdle(() => {
    stopTyping();
    toast('Voice typing turned itself off after a long silence.');
  });
  // (A call uses the microphone itself: voice typing would type what is said to Claude.)
  onBeforeCall(() => {
    if (voice().on || voice().status === 'setup' || voice().status === 'error') stopTyping();
  });
  initCall();
  // The one-time download of the speech model: voice typing starts as soon as it is there.
  api.speech?.onDownload?.((m) => {
    const s = voice();
    s.set({ models: s.models.map((y) => (y.id === m.id ? m : y)) });
    if (m.installed && !m.download && m.id === String(setting('voice.model') || 'base') && s.status === 'setup') {
      s.set({ status: 'off' });
      void startTyping();
    }
  });
}

/**
 * For tests and the walk. Voice typing: `standIn(true)` makes turning it on open no microphone and load no model;
 * `say(text)`: this was said; `hear(audio)`: real audio through the real speech model. `call()`: the header's button
 * (the call itself has its own stand-in: KEA_CALL_CLAUDE, electron/core/voice/index.cjs).
 */
(window as any).__keaVoice = {
  standIn: (on = true) => setStandIn(on),
  isStandIn,
  say: (text: string, o: { seconds?: number } = {}) => hearText(text, o.seconds ?? 4),
  hear: (audio: Float32Array) => hearAudio(audio),
  typing: toggleTyping,
  call: (o: { standIn?: boolean } = {}) => toggleCall(o),
  state: () => {
    const { set: _set, models: _models, ...s } = voice();
    return s;
  }
};
