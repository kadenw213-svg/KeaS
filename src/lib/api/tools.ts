// window.api.tools and window.api.aiEngine: Kea's one tool registry and gate, and a conversation turn on an engine
// (electron/core/tools, electron/core/engine; docs/contracts/stage2.md sections 6 and 7).
import type { ToolEffect } from '../../store';
import type { ToolScope, ToolOutcome } from '../../core/tools/host';

/** A tool as the registry lists it (no code). */
export interface ToolRecord {
  id: string;
  title: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  source: string;
  host: 'main' | 'window' | 'sandbox' | 'remote';
  effect: ToolEffect;
  tags: string[];
  needs: string[];
  pinned?: boolean;
  undo?: string;
}
export interface ToolStats {
  calls: number;
  asked: number;
  failed: number;
  ms: number;
  inBytes: number;
  outBytes: number;
  byTool: Record<string, number>;
  log: { at: number; tool: string; effect?: string; ok: boolean; ms: number; asked?: boolean }[];
}
export interface ToolsApi {
  list(scope: ToolScope, opts?: { mode?: 'full' | 'lean' }): Promise<ToolRecord[]>;
  find(scope: ToolScope, query: string): Promise<ToolRecord[]>;
  /** Run one tool through the gate. `chat`: where a question is asked. `call`: an id to stop it with. */
  call(scope: ToolScope, name: string, input: any, opts?: { chat?: string; call?: string }): Promise<ToolOutcome>;
  stop(call: string): Promise<boolean>;
  stats(chat?: string, since?: number): Promise<ToolStats>;
  approve(callId: string, a: { effect?: 'public' | 'spends-money'; what: string; where?: string; act?: string | string[] }): Promise<{ allow: boolean }>;
  onWindowRequest(cb: (req: { callId: string; kind: string; scope?: ToolScope; name?: string; input?: any; uri?: string }) => void): () => void;
  onWindowStop(cb: (m: { callId: string }) => void): () => void;
  windowRespond(callId: string, result: { ok: boolean; result?: any; error?: string }): void;
  windowReady(): void;
  onAsk(cb: (q: { askId: string; chat: string; effect: string; what: string; where?: string }) => void): () => void;
  answer(askId: string, allow: boolean | null): void;
  /** What the person typed in a chat themselves ('' for a message Kea sent on its own: a button, a pipeline step). */
  said(chat: string, text: string): void;
  /** Whether this chat's run has read text from outside so far (a web page, an email, a comment): the gate's record. */
  outside(chat: string): Promise<boolean>;
}

export interface EngineCapabilities {
  /** A working run can take more messages from the person (EngineApi.send). */
  followUps?: boolean;
  toolSearch: boolean;
  streamsText: boolean;
  subAgents: boolean;
  ownFileTools: boolean;
  usageWindows: boolean;
  perRunMcp: boolean;
  asksThroughKea: boolean;
  vision: boolean;
}
export interface EngineSpec {
  /** Which engine runs it (electron/core/engine/adapter.cjs). On 'api' the model is "own:<connection>:<model>". */
  engine: 'claude-code' | 'codex' | 'gemini-cli' | 'antigravity' | 'api' | 'kea-account';
  /** A chat with the person: the run stays open to more messages from them while it works (EngineApi.send). */
  followUps?: boolean;
  /** The chat it belongs to (today the tab id; "pipeline:<run>:<step>", "grade:<tab>"). */
  chat: string;
  content: unknown[];
  system: string;
  model?: string;
  effort?: string;
  resume?: string;
  fork?: boolean;
  /** The chat's folder: the engine's own file tools and commands work there. */
  cwd?: string;
  web?: boolean | 'search';
  /** Kea's tools for the run: all of the chat's (default), only its own, or none. */
  tools?: 'all' | 'own' | 'none';
  /** The person's own connectors in that engine (default: Settings → AI → Advanced, and only with tools "all"). */
  connectors?: boolean;
  warmNext?: boolean;
  /** Usage labels: `feature` for the Usage view, `call` for the per-call record. */
  tags?: { feature?: string; call?: Record<string, unknown> };
}
export interface EngineOutcome {
  session?: string | null;
  /** `input` counts what was written to the cache too (`cacheWrite` of it); `cached` is what was read from it. */
  usage?: { input: number; output: number; cached: number; cacheWrite?: number };
  turns?: number;
  steps?: number;
  /** The last thing the model said. */
  text?: string;
  error?: string;
  errorKind?: 'limit' | 'signed_out' | 'failed';
  stopped?: boolean;
}
export type EngineEvent =
  | { type: 'started'; engine: string; session: string | null }
  | { type: 'text'; id: string; delta: string }
  | { type: 'thinking'; id: string; delta: string }
  | { type: 'message'; id: string; text?: string; thinking?: string }
  /** `sub`: a step of one of the engine's own sub-agents, with the id of the call that started it. */
  | { type: 'tool'; id: string; name: string; title: string; input: any; own: boolean; sub?: string }
  | { type: 'tool-result'; id: string; ok: boolean; text: string; image?: string; sub?: string }
  | { type: 'usage'; id: string; input: number; output: number; cached: number; context: number }
  | { type: 'limits'; fiveHour: unknown; week: unknown }
  /** The engine is waiting out a limit before asking again (a free plan's requests a minute): the words to show. */
  | { type: 'wait'; message: string }
  | { type: 'done'; usage: { input: number; output: number; cached: number }; turns: number; steps: number }
  | { type: 'error'; kind: string; message: string }
  | { type: 'stopped' };
/** An engine as the picker shows it: what it can do, whether it is ready, and its models. */
export interface EngineInfo {
  id: EngineSpec['engine'];
  capabilities: EngineCapabilities;
  status: { installed: boolean; loggedIn: boolean; method?: string; version?: string; help?: string };
  models: { id: string; name: string; efforts?: string[]; effort?: string; isDefault?: boolean }[];
}
export interface EngineApi {
  capabilities(): Promise<Record<string, EngineCapabilities>>;
  /** Every engine (or only one) with its status and models, for the picker. */
  list(only?: string): Promise<EngineInfo[]>;
  /** Run one turn; resolves when it ends. Events arrive through onEvent with the same run id. */
  run(runId: string, spec: EngineSpec): Promise<EngineOutcome>;
  stop(runId: string): Promise<boolean>;
  /** Another message into a run that is still working (spec.followUps). False: it can't take it; start a new run. */
  send(runId: string, content: any[]): Promise<boolean>;
  onEvent(cb: (e: { run: string; ev: EngineEvent }) => void): () => void;
  /** Kea's included AI refused something the person asked for (it only sets things up): offer to set an AI up. */
  onNeedsSetup(cb: (e: { words: string }) => void): () => void;
}
