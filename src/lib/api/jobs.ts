// window.api.jobs, window.api.governor and window.api.runs: background jobs, the governor and the run log
// (electron/core/jobs, governor, runlog; docs/contracts/stage10.md). `jobs.<op>()`, `governor.<op>()` and
// `runs.<op>()` below are the typed calls.
import type { UsageSummary } from './ai';

export type JobState = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'stopped';
/** A background job as the window sees it. */
export interface Job {
  /** "j" and five characters: what the AI and the person name it by. */
  id: string;
  /** The chat that started it ('' for a pack's own job). */
  chat: string;
  /** The project it works on (ProjectId: '' is Home). */
  project: string;
  title: string;
  goal: string;
  state: JobState;
  /** It asked the person something and is waiting for the answer (`question`). */
  waiting: boolean;
  question?: { id: string; text: string; options: string[] };
  /** What it last reported: one short line. */
  line: string;
  /** What it is doing right now (a tool's title), while it runs. */
  activity: string;
  result?: string;
  /** The files it saved, as full paths, newest first. */
  files?: string[];
  error?: string;
  engine: string;
  model: string;
  priority: 'high' | 'normal' | 'low';
  pack?: string;
  /** research: a research run (api/brain.ts); reply: a playbook's reply. */
  role?: 'research' | 'reply';
  /** What it belongs to: "research:<run id>", "playbook:<project>|<id>". */
  ref?: string;
  /** What its usage is recorded as: job, research, playbook, or a pack's own. */
  feature: string;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  /** Tokens used so far (input and output, not what was re-read from the cache), and its budget. */
  used: number;
  budget: number;
  steps: number;
  /** Why it is paused, and when it carries on by itself (null: when the person says so). */
  pause?: { reason: 'limit' | 'budget'; why: string; resumeAt: number | null };
  /** Why it hasn't started yet. */
  wait?: { why: string; until: number | null };
  /** Its runs in the run log, oldest first. */
  runs: string[];
}
export interface JobStatus extends Job {
  /** Its last reports, oldest first. */
  lines: string[];
  checkpoint: { at: number; session: string | null; steps: number; line: string } | null;
  /** The job's own note of where it is (job_handoff), given back to it when it carries on after a pause or a limit. */
  handoff: { at: number; note: string } | null;
}
export type JobEventType = 'queued' | 'started' | 'resumed' | 'activity' | 'progress' | 'question' | 'answered' | 'paused' | 'done' | 'failed' | 'stopped';
/** `text`: the line to show for it (a report, the question, the result, why it failed or paused). */
export interface JobEvent {
  type: JobEventType;
  job: Job;
  text?: string;
}
export interface JobInput {
  goal: string;
  title?: string;
  project?: string;
  plan?: string;
  size?: 'small' | 'medium' | 'large';
  priority?: 'high' | 'normal' | 'low';
  easy?: boolean;
  engine?: string;
  model?: string;
  effort?: string;
  /** Tokens, instead of `size`. */
  budget?: number;
}

export interface LimitWindow {
  id: string;
  label: string;
  /** 0 to 1. */
  used: number;
  resetsAt: number | null;
}
/** How things stand for one engine: ok, soft (no new background work starts) or hard (running background work pauses). */
export interface EngineLevel {
  level: 'ok' | 'soft' | 'hard';
  why: string;
  resetsAt: number | null;
  windows: LimitWindow[];
}
/** The budget, for the chat: the chosen engine's level is `engines[engine]`. */
export interface GovernorState {
  engines: Record<string, EngineLevel>;
  /** The engine chosen in Settings → AI. */
  engine: string;
  today: { day: string; byEngine: Record<string, number> };
  softAt: number;
  hardAt: number;
  maxJobs: number;
  dailyTokens: number;
  jobTokens: number;
  jobs: { running: number; queued: number; paused: number };
}
export interface RunHeader {
  id: string;
  chat: string;
  /** brain: a pass of the project brain over a project's notes (chat "brain:<project>"). */
  kind: 'chat' | 'job' | 'pipeline' | 'brain';
  job?: string;
  title: string;
  engine: string;
  model?: string;
  feature?: string;
  folder?: string;
  startedAt: number;
  endedAt?: number;
  state: 'running' | 'done' | 'failed' | 'stopped' | 'interrupted';
  steps: number;
  /** How many files it changed. */
  changed: number;
  usage?: { input: number; output: number; cached: number; cacheWrite: number };
  /** Dollars at list prices (an estimate, as in the Usage menu). */
  cost?: number;
  error?: string;
  /** When it was undone. */
  undone?: number;
}
export interface RunStep {
  id: string;
  at: number;
  tool: string;
  title: string;
  source: string;
  host: string;
  effect: 'read' | 'write-local' | 'write-external' | 'public' | 'spends-money';
  ok: boolean;
  ms: number;
  summary?: string;
  result?: string;
  asked?: boolean;
  files?: { path: string; before: string | null; kept: boolean }[];
  /** Whether "Undo this step" does something, how ('tool', 'files', 'editor', 'run', 'none', 'nothing', 'undone'), and the words to show when it can't. */
  undoable: boolean;
  how: string;
  why?: string;
}
export interface RunChange {
  path: string;
  change: 'created' | 'changed' | 'deleted';
  undoable: boolean;
  why?: string;
}
export interface Run extends Omit<RunHeader, 'steps' | 'changed' | 'undone'> {
  steps: RunStep[];
  changes: RunChange[];
  /** The folder had more files than the log lists: a change outside the listed part isn't in `changes`. */
  partial?: boolean;
  undone?: { at: number; restored: number; skipped: number };
}
export interface UndoResult {
  ok: boolean;
  restored: string[];
  removed: string[];
  same: string[];
  skipped: { path: string; why: string }[];
  tools: { step: string; tool: string; ok: boolean; text: string }[];
  notUndone: { step: string; title: string; why: string }[];
  /** One line for the chat: "3 files put back, 1 can’t be undone." */
  text: string;
}
/** The Usage page's data. */
export interface UsageData {
  summary: UsageSummary;
  governor: GovernorState;
  runs: RunHeader[];
  jobs: Job[];
}

type Answer<T> = Promise<{ ok: true; value: T } | { ok: false; error: string }>;
/** This module’s part of window.api. */
export interface JobsPart {
  jobs?: {
    list(a?: { chat?: string; all?: boolean }): Answer<Job[]>;
    status(id: string): Answer<JobStatus>;
    start(input: JobInput, chat?: string): Answer<Job>;
    send(id: string, message: string, a?: { restart?: boolean }): Answer<string>;
    stop(id: string): Answer<string>;
    answer(id: string, text: string): Answer<boolean>;
    /** The chat a job reports and asks in from now on (a chat that opened again under a new id). */
    adopt(id: string, chat: string): Answer<boolean>;
    onEvent(cb: (ev: JobEvent) => void): () => void;
  };
  governor?: {
    state(): Promise<GovernorState>;
    usage(days?: number): Promise<UsageData>;
    onEvent(cb: (state: GovernorState) => void): () => void;
  };
  runs?: {
    list(a?: { chat?: string; job?: string; since?: number; limit?: number }): Answer<RunHeader[]>;
    get(id: string): Answer<Run | null>;
    undo(id: string, a?: { step?: string; force?: boolean }): Answer<UndoResult>;
    onEvent(cb: (ev: { type: 'run'; run: RunHeader }) => void): () => void;
  };
}

async function take<T>(p: Answer<T>): Promise<T> {
  const r = await p;
  if (!r.ok) throw new Error(r.error);
  return r.value;
}
/** Background jobs, typed. Every call throws the main process's words when it fails. */
export const jobs = {
  list: (a?: { chat?: string; all?: boolean }) => take(window.api.jobs!.list(a)),
  status: (id: string) => take(window.api.jobs!.status(id)),
  start: (input: JobInput, chat?: string) => take(window.api.jobs!.start(input, chat)),
  send: (id: string, message: string, a?: { restart?: boolean }) => take(window.api.jobs!.send(id, message, a)),
  stop: (id: string) => take(window.api.jobs!.stop(id)),
  answer: (id: string, text: string) => take(window.api.jobs!.answer(id, text)),
  onEvent: (cb: (ev: JobEvent) => void) => window.api.jobs?.onEvent(cb) || (() => {})
};
export const governor = {
  state: () => window.api.governor!.state(),
  usage: (days?: number) => window.api.governor!.usage(days),
  onEvent: (cb: (state: GovernorState) => void) => window.api.governor?.onEvent(cb) || (() => {})
};
/** The run log, typed. */
export const runs = {
  list: (a?: { chat?: string; job?: string; since?: number; limit?: number }) => take(window.api.runs!.list(a)),
  get: (id: string) => take(window.api.runs!.get(id)),
  undo: (id: string, a?: { step?: string; force?: boolean }) => take(window.api.runs!.undo(id, a)),
  onEvent: (cb: (ev: { type: 'run'; run: RunHeader }) => void) => window.api.runs?.onEvent(cb) || (() => {})
};
