// The microphone button in the header, on every screen (docs/contracts/stage19.md): it calls Claude. While a call is
// on it becomes a small line of its own: what the call is doing, mute, hang up. Nothing else shows: no chat opens and
// what is said is not written out. The one card (VoiceNotice): during a call, a purchase to approve or a question for
// the person; else voice typing's one-time download.
import { useEffect } from 'react';
import { Download, Loader2, Mic, MicOff, Pause, PhoneOff, Settings2, X } from 'lucide-react';
import { api } from '../../lib/api';
import { formatBytes } from '../../lib/util';
import { PurchaseCard } from '../pay/PurchaseCard';
import { openSettings, useSettings } from '../settings';
import { answerAsk, hangUp, muteCall, refreshVoiceModels, startCall, startTyping, stopTyping, useVoice } from './index';
import type { CallAsk as Ask } from './store';

/** What the call is doing, in a word. */
const WORDS: Record<string, string> = { connecting: 'Calling…', listening: 'Listening', thinking: 'Working…', speaking: 'Talking' };

export function VoiceButton() {
  const call = useVoice((s) => s.call);
  const calling = useVoice((s) => s.calling);
  const typing = useVoice((s) => s.on);
  const status = useVoice((s) => s.status);
  // (How loud, in a few steps: the ring breathes with the voice without redrawing at every sample.)
  const level = useVoice((s) => (s.status === 'hearing' ? Math.round(s.level * 4) / 4 : 0));
  if (call.status !== 'off' || calling) {
    const look = calling ? 'connecting' : call.muted && call.status === 'listening' ? 'muted' : call.status;
    return (
      <div className={`call-pill is-${look}`} role="status" data-testid="call-pill" data-call={look}>
        <span className="call-dot" />
        <span className="call-word">{look === 'muted' ? 'Muted' : WORDS[look] || 'On a call'}</span>
        <button className="head-btn" title={call.muted ? 'Unmute your microphone' : 'Mute your microphone'} aria-label={call.muted ? 'Unmute' : 'Mute'} aria-pressed={call.muted} disabled={calling || call.status === 'connecting'} onClick={muteCall} data-testid="call-mute">
          {call.muted ? <MicOff size={15} /> : <Mic size={15} />}
        </button>
        <button className="head-btn call-end" title="Hang up (Ctrl+Alt+V)" aria-label="Hang up" onClick={hangUp} data-testid="call-hangup">
          <PhoneOff size={15} />
        </button>
      </div>
    );
  }
  // (Voice typing, turned on from a document's menu: the button shows it and turns it off.)
  if (typing || status === 'loading') {
    return (
      <button className={`head-btn voice-btn ${status === 'hearing' ? 'is-hearing' : 'is-on'}`} style={{ ['--lvl' as any]: level }} title="Kea is typing what you say. Click to stop." aria-label="Voice typing" aria-pressed onClick={stopTyping} data-testid="voice-button" data-voice={status === 'loading' ? 'loading' : 'typing'}>
        {status === 'loading' ? <Loader2 size={16} className="spin" /> : <Mic size={16} />}
      </button>
    );
  }
  return (
    <button className="head-btn voice-btn" title="Call Claude: talk, and Claude talks back and works in Kea. (Ctrl+Alt+V)" aria-label="Call Claude" onClick={() => void startCall()} data-testid="voice-button" data-voice="off">
      <Mic size={16} />
    </button>
  );
}

/** A question during a call: Allow / Don’t, or the question's own answers. */
function CallAsk({ ask }: { ask: Ask }) {
  return (
    <div className="voice-panel" role="alertdialog" aria-label="Claude is asking" data-testid="call-ask">
      <div className="voice-setup">
        <div className="voice-title">{ask.from === 'kea' ? 'Allow this?' : 'Claude is asking'}</div>
        <div className="muted call-ask-text">{ask.text}</div>
        <div className="voice-row">
          {ask.options.length ? (
            ask.options.map((o, i) => (
              <button key={i} className="btn sm" onClick={() => answerAsk(i)}>
                {o}
              </button>
            ))
          ) : (
            <>
              <button className="btn sm primary" onClick={() => answerAsk(true)} data-testid="call-allow">
                Allow
              </button>
              <button className="btn sm" onClick={() => answerAsk(false)} data-testid="call-deny">
                Don’t
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The one card voice ever shows: a question for the person during a call; else voice typing's one-time download of
 * the speech model, or why its microphone couldn't start. Nothing otherwise.
 */
export function VoiceNotice() {
  const ask = useVoice((s) => s.ask);
  const purchase = useVoice((s) => s.purchase);
  const status = useVoice((s) => s.status);
  const error = useVoice((s) => s.error);
  const models = useVoice((s) => s.models);
  const modelKey = useSettings((s) => (s.values['voice.model'] as string) || 'base');
  const show = status === 'setup' || status === 'error';
  useEffect(() => {
    if (show) void refreshVoiceModels();
  }, [show]);
  // (A purchase is approved only on its own card, with the person's own press. core/pay/PurchaseCard.tsx.)
  if (purchase)
    return (
      <div className="voice-panel" role="alertdialog" aria-label="A purchase to approve" data-testid="call-purchase">
        <PurchaseCard id={purchase} />
      </div>
    );
  if (ask) return <CallAsk ask={ask} />;
  if (!show) return null;
  const m = models.find((x) => x.id === modelKey);
  const dl = m?.download;
  return (
    <div className="voice-panel" role="status" data-testid="voice-notice">
      {status === 'error' ? (
        <div className="voice-setup">
          <div className="voice-title">Voice typing couldn’t start</div>
          <div className="muted">{error}</div>
          <div className="voice-row">
            <button className="btn sm primary" onClick={() => void startTyping()}>
              Try again
            </button>
          </div>
        </div>
      ) : (
        <div className="voice-setup">
          <div className="voice-title">Voice typing runs on this PC</div>
          <div className="muted">
            {m ? (
              <>
                It needs a one-time download of the speech model: <b>{m.label}</b> ({formatBytes(m.size)}). {m.blurb} What you say is turned into text here and never uploaded.
              </>
            ) : (
              'Choose a speech model in Settings → Voice.'
            )}
          </div>
          {m && dl && dl.status !== 'error' ? (
            <div className="voice-dl">
              <div className="voice-bar">
                <span style={{ width: `${Math.round((dl.received / dl.total) * 100)}%` }} />
              </div>
              <span className="muted">
                {formatBytes(dl.received)} of {formatBytes(dl.total)}
              </span>
              {dl.status === 'downloading' ? (
                <button className="icon-btn sm" title="Pause" onClick={() => api.speech.pause(m.id)}>
                  <Pause size={14} />
                </button>
              ) : (
                <button className="btn sm" onClick={() => api.speech.download(m.id)}>
                  Resume
                </button>
              )}
            </div>
          ) : (
            m && (
              <div className="voice-row">
                <button className="btn sm primary" onClick={() => api.speech.download(m.id)}>
                  <Download size={14} /> Download ({formatBytes(m.size)})
                </button>
                {dl?.error && <span className="drive-err">{dl.error}</span>}
              </div>
            )
          )}
        </div>
      )}
      <div className="voice-actions">
        <button className="icon-btn sm" title="Voice settings" onClick={() => openSettings('voice')}>
          <Settings2 size={15} />
        </button>
        <button className="icon-btn sm" title="Close" onClick={stopTyping}>
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
