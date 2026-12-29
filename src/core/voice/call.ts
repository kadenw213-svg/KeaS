// A call with Claude, as Kea's window sees it (docs/contracts/stage19.md). The call is Claude Code's own voice call,
// run by the main process (electron/core/voice); this side:
// - starts one with what is in front (the file or chat and its project), built as a chat's message is built;
// - keeps what the call is doing for the header's button;
// - shows the person a question during the call (one Claude Code put on its screen, or the gate's) and passes their
//   answer on;
// - when the call ends: says why if it failed, and gives what was said to the chat of the file it was about.
// A call makes no chat: none opens, none is saved, and nothing that was said is shown anywhere.
import { api } from '../../lib/api';
import type { CallEvent, CallState } from '../../lib/api';
import { callSpec, noteCall } from '../../lib/assistant';
import { activeSpaceName } from '../../lib/spaces';
import { uid } from '../../lib/util';
import { toast, useTabs } from '../../store';
import { aiEngine } from '../account/aiChoice';
import { projectOf } from '../chat/keep';
import { NOT_A_FILE } from '../chat/store';
import { NO_CALL, voice, type CallAsk } from './store';

const NEEDS_CLAUDE = 'A call runs on your own Claude plan. Choose Claude Code in Settings → AI, then call again.';

/** The file or chat in front (the call's editor tools are its tools); '' on a place or a pack's screen. */
export function tabInFront(): string {
  const { tabs, activeId } = useTabs.getState();
  const t = tabs.find((x) => x.id === activeId);
  return t && (t.kind === 'chat' || !NOT_A_FILE.has(t.kind)) ? t.id : '';
}

/** One line saying what a call needs. From another of Kea's windows, Kea's own comes forward so it is seen. */
function refuse(line: string, away?: boolean) {
  toast(line, 'error');
  if (away) void api.voice?.front();
}

let beforeCall: () => void = () => {};
/** What to stop before a call starts (voice typing: it would type what is said to Claude). */
export const onBeforeCall = (fn: () => void) => void (beforeCall = fn);

/** Start a call about what is in front. `away`: asked for in another of Kea's windows. */
export async function startCall(o: { away?: boolean; standIn?: boolean } = {}) {
  const s = voice();
  if (s.calling || s.call.status !== 'off' || !api.voice) return;
  // (`standIn`: the walk's call, on a stand-in for Claude Code that only a development copy of Kea will run.)
  if (aiEngine().engine !== 'claude-code' && !o.standIn) return refuse(NEEDS_CLAUDE, o.away);
  s.set({ calling: true });
  try {
    beforeCall();
    const tab = tabInFront();
    const project = tab ? projectOf(tab) : activeSpaceName();
    const chat = `call:${uid()}`;
    const spec = await callSpec(tab, chat, project);
    const r = await api.voice.callStart({ chat, ...(tab ? { tab } : {}), project, ...spec });
    if (!r.ok) refuse(r.error || 'The call couldn’t start.', o.away);
  } catch (e: any) {
    refuse(`The call couldn’t start: ${String(e?.message || e)}`, o.away);
  } finally {
    voice().set({ calling: false });
  }
}
export const hangUp = () => void api.voice?.callHangUp();
export const muteCall = () => void api.voice?.callMute();
/** The button, and Ctrl+Alt+V: hang up the call that is on, or start one. */
export function toggleCall(o: { away?: boolean; standIn?: boolean } = {}) {
  if (voice().call.status !== 'off') return hangUp();
  void startCall(o);
}

// ---------- A question during a call ----------
let keaAsk: { ask: CallAsk; resolve: (v: boolean | null) => void } | null = null;
const screenAsk = (c: CallState): CallAsk | null => (c.prompt ? { id: c.prompt.id, from: 'screen', text: c.prompt.text, options: c.prompt.kind === 'permission' ? [] : c.prompt.options.slice(0, 4) } : null);
function showAsk() {
  const ask = keaAsk?.ask || screenAsk(voice().call);
  const was = voice().ask;
  voice().set({ ask });
  // (A new question, and the person is in another window: Kea's own comes forward.)
  if (ask && ask.id !== was?.id && !document.hasFocus()) void api.voice?.front();
}

/** Whether a chat is the call that is on (its questions are asked beside the call, not in a chat). */
export const isCall = (chat: string) => /^call:/.test(chat);
/**
 * The gate's question (electron/core/tools/gate.cjs) for a call: Allow / Don't beside the call. null: the call is
 * over, so no one is there to ask.
 */
export function askInCall(text: string): Promise<boolean | null> {
  if (voice().call.status === 'off') return Promise.resolve(null);
  keaAsk?.resolve(null);
  return new Promise((resolve) => {
    keaAsk = { ask: { id: `k${uid()}`, from: 'kea', text, options: [] }, resolve };
    showAsk();
  });
}
/** The person's answer: Allow (true), Don't (false), or one of the question's own answers by place. */
export function answerAsk(how: boolean | number) {
  const ask = voice().ask;
  if (!ask) return;
  if (ask.from === 'kea' && keaAsk?.ask.id === ask.id) {
    const { resolve } = keaAsk;
    keaAsk = null;
    resolve(how === true);
  } else void api.voice?.callAnswer(ask.id, how);
  showAsk();
}

function onCall(ev: CallEvent) {
  if (ev.type === 'state') {
    voice().set({ call: ev.state.status === 'ended' ? NO_CALL : ev.state });
    if (voice().call.status === 'off') keaAsk?.resolve(null), (keaAsk = null);
    return showAsk();
  }
  keaAsk?.resolve(null);
  keaAsk = null;
  voice().set({ call: NO_CALL, ask: null, purchase: '' });
  if (ev.error) toast(ev.error, 'error');
  // (The chat beside the file the call was about is told, with its next message and unseen, what was said: the call
  // may have changed that file, and "do what we talked about" should work there. No chat is made for it.)
  if (ev.tab && ev.said.length) noteCall(ev.tab, ev.said.map((l) => `${l.who === 'user' ? 'The person' : 'Claude'}: ${l.text}`).join('\n'));
}

/** Once, when the window starts: what the call is doing, and the key and buttons in Kea's other windows. */
export function initCall() {
  if (!api.voice) return;
  api.voice.onCall(onCall);
  api.voice.onCmd((cmd) => cmd.type === 'call' && void startCall({ away: cmd.away }));
  void api.voice
    .hello()
    .then((r) => r?.state && onCall({ type: 'state', state: r.state }))
    .catch(() => {});
}
