// What voice is doing now (docs/contracts/stage19.md): the call with Claude, and voice typing. The button in the
// header and the one card draw from this.
import { create } from 'zustand';
import type { CallState, SpeechModel } from '../../lib/api';

/** Voice typing: 'off'; 'setup' (the speech model isn't downloaded yet); 'loading'; 'listening'; 'hearing' (the person is talking); 'error'. */
export type VoiceStatus = 'off' | 'setup' | 'loading' | 'listening' | 'hearing' | 'error';

/**
 * A question for the person during a call. `from`: 'screen', one Claude Code put on its own screen (a permission
 * prompt: Allow / Don't; anything else: its own answers); 'kea', the gate's (a send they didn't ask for).
 */
export interface CallAsk {
  id: string;
  from: 'screen' | 'kea';
  text: string;
  /** The answers to show; none: Allow and Don't. */
  options: string[];
}

export interface VoiceState {
  /** The call with Claude (electron/core/voice/call.cjs). 'off': there is none. */
  call: CallState;
  /** Starting a call: Kea is putting together what it is about. */
  calling: boolean;
  /** A question for the person during the call: one Claude Code put on its screen, or the gate's. */
  ask: CallAsk | null;
  /** A purchase asked for in the call, waiting for the person's own press on Approve (core/pay). '' when none. */
  purchase: string;
  /** Voice typing is on: Kea types what is said where the cursor is. */
  on: boolean;
  status: VoiceStatus;
  /** How loud the microphone is, 0 to 1. */
  level: number;
  /** Phrases still being turned into text. */
  busy: number;
  loadProgress: number;
  error: string;
  models: SpeechModel[];
  set(p: Partial<VoiceState>): void;
}

export const NO_CALL: CallState = { status: 'off', muted: false, prompt: null };

export const useVoice = create<VoiceState>((set) => ({
  call: NO_CALL,
  calling: false,
  ask: null,
  purchase: '',
  on: false,
  status: 'off',
  level: 0,
  busy: 0,
  loadProgress: 0,
  error: '',
  models: [],
  set: (p) => set(p)
}));

export const voice = () => useVoice.getState();
