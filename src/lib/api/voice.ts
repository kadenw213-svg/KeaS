// window.api.voice: a call with Claude (electron/core/voice, docs/contracts/stage19.md). The call is Claude Code's own
// voice call, run by the main process in a terminal nobody sees; this window says what it is about (what is in
// front), shows what it is doing, and passes the person's answers on. The main process reads the call's key in every
// window Kea has open and draws the call button in the windows beside this one.

/** A question Claude Code put on its screen during a call: a permission prompt (Allow / Don't), or its own answers. */
export interface CallPrompt {
  id: string;
  kind: 'permission' | 'trust' | 'other';
  text: string;
  options: string[];
}
/** What the call is doing. 'off': there is none. */
export interface CallState {
  status: 'off' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'ended';
  muted: boolean;
  prompt: CallPrompt | null;
}
export interface CallLine {
  who: 'user' | 'claude';
  text: string;
}
/**
 * What a call starts with, built as a chat's message is (src/core/voice/call.ts): `chat` is the call's own id
 * ("call:<id>"), `tab` the file or chat in front (its editor's tools are the call's), `project` the project
 * it is in (its memory is the call's), `cwd` the folder it works in, `system` Kea's instructions and what is in front.
 */
export interface CallSpec {
  chat: string;
  tab?: string;
  project: string;
  cwd?: string;
  system: string;
  model?: string;
  effort?: string;
  web?: boolean | 'search';
}
export type CallEvent = { type: 'state'; state: CallState } | { type: 'ended'; chat: string; tab: string; error: string; said: CallLine[] };
/** `call`: start a call (Ctrl+Alt+V, or the button in another of Kea's windows: `away`). */
export type VoiceCmd = { type: 'call'; away?: boolean };

/** This module’s part of window.api. */
export interface VoicePart {
  voice?: {
    /** This window's voice code is listening. → what the call is doing now. */
    hello(): Promise<{ state: CallState }>;
    /** Bring this window to the front (something needs the person here). */
    front(): Promise<boolean>;
    /** → `ok`, or one line saying what a call needs. */
    callStart(spec: CallSpec): Promise<{ ok: boolean; error?: string }>;
    callHangUp(): Promise<boolean>;
    callMute(): Promise<boolean>;
    /** Answer a question on Claude Code's screen: yes (true), no (false), or one of its answers by place. */
    callAnswer(id: string, how: boolean | number): Promise<boolean>;
    onCall(cb: (ev: CallEvent) => void): () => void;
    onCmd(cb: (cmd: VoiceCmd) => void): () => void;
  };
}
