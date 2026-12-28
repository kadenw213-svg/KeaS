// The window's side of the Pipelines pack (packs/pipelines/main/index.cjs): the pipelines there are, one whole for
// its map, its runs, and the person's own buttons (approve, run, stop, the switch). Everything is kept and done in
// main; this file only asks and listens.
import { useEffect, useState } from 'react';
import { api } from '../../../src/core/packs/api/api';

export interface StepRow {
  id: string;
  title: string;
  about: string;
  engine: string;
  model: string;
  after?: string[];
  effort?: string;
}
export interface TriggerRow {
  id: string;
  type: string;
  title: string;
  note?: string;
  nextRun?: string | null;
  lastError?: string | null;
}
export type RunState = 'running' | 'paused' | 'done' | 'failed' | 'stopped';
export interface RunStep {
  id: string;
  title: string;
  engine: string;
  model: string;
  state: 'waiting' | 'running' | 'paused' | 'done' | 'failed' | 'stopped' | 'skipped';
  job?: string;
  cost?: number | null;
  result?: string;
  error?: string;
  line?: string;
  /** Said when the step ran on another AI than the one it names (that one wasn't installed or signed in). */
  note?: string;
  files?: string[];
  startedAt?: number;
  endedAt?: number;
}
export interface Run {
  id: string;
  pipeline: string;
  dir: string;
  name: string;
  trigger: string;
  triggerTitle: string;
  from?: string;
  state: RunState;
  steps: RunStep[];
  cost: number | null;
  error?: string;
  result?: string;
  startedAt: number;
  endedAt?: number;
}
export interface Row {
  dir: string;
  file: string;
  id: string;
  name: string;
  about: string;
  project: string;
  problem?: string;
  triggers: TriggerRow[];
  starts: string;
  /** How it reads websites, when its description says (its robots.txt choice and its pace), in a line. */
  web?: string;
  steps: StepRow[];
  tools: string[];
  builder?: { engine: string; model: string };
  from?: { file: string; at: string };
  approved: boolean;
  everApproved: boolean;
  on: boolean;
  nextRun: string | null;
  triggerProblem?: string;
  last: Run | null;
  running: number;
  runs: number;
  cost: { all: number; month: number; last: number | null };
}
export interface Detail extends Row {
  guide: string;
  stepText: Record<string, string>;
  files: string[];
  runList: Run[];
  notes: string[];
}
export type PipeEvent = { type: 'changed'; dir?: string; from?: string } | { type: 'run'; run: Run } | { type: 'saved'; chat: string; row: Row; changed: boolean };

async function call<T>(op: string, args?: Record<string, any>): Promise<T> {
  const part = api.pipelinesPack;
  if (!part) throw new Error('Pipelines is switched off (Settings → Packs).');
  const r = await part.op(op, args);
  if (!r.ok) throw new Error(r.error);
  return r.value as T;
}

export const pipes = {
  list: () => call<Row[]>('list'),
  get: (dir: string) => call<Detail>('get', { dir }),
  runs: (limit = 30) => call<Run[]>('runs', { limit }),
  run: (dir: string, chat = '') => call<Run>('run', { dir, chat }),
  stop: (run: string) => call<boolean>('stop', { run }),
  carryOn: (run: string) => call<boolean>('carryOn', { run }),
  setOn: (dir: string, on: boolean) => call<Row>('setOn', { dir, on }),
  /** The person's yes: from a real click only (main checks it too). */
  approve: (dir: string, more: { on?: boolean; run?: boolean; chat?: string } = {}) => call<{ approved: boolean; on: boolean; problem?: string }>('approve', { dir, ...more }),
  rename: (dir: string, name: string) => call<Row>('rename', { dir, name }),
  remove: (dir: string) => call<boolean>('remove', { dir }),
  /** An older pipeline file (.keaflow) becomes a folder; the older file goes to the backups. */
  convert: (file: string) => call<Row>('convert', { file }),
  on: (cb: (ev: PipeEvent) => void): (() => void) => api.pipelinesPack?.onEvent(cb) || (() => {})
};

/** A pipeline's description file, from its folder. */
export const fileOf = (dir: string) => `${dir}${dir.includes('\\') || !dir.includes('/') ? '\\' : '/'}pipeline.keapipe`;

/** The AIs a step can name, in the person's words. */
export const ENGINE_WORDS: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini', antigravity: 'Antigravity', api: 'Your API key' };
/** (A step with no AI named, or an older one naming Kea's included AI, runs on the AI chosen in Kea.) */
export const engineWords = (engine: string) => (!engine || engine === 'kea-account' ? 'The AI chosen in Kea' : ENGINE_WORDS[engine] || engine);
export const aiWords = (s: { engine: string; model: string }) => `${engineWords(s.engine)}${s.model ? ` · ${s.model}` : ''}`;

/** What a run or a pipeline cost. Under a cent still shows as a cost; nothing known shows as a dash. */
export const money = (n: number | null | undefined) => (n === null || n === undefined ? '–' : n <= 0 ? '$0' : n < 0.01 ? '<1¢' : n < 1 ? `${Math.round(n * 100)}¢` : `$${n.toFixed(2)}`);
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export const whenNext = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
export const took = (r: { startedAt?: number; endedAt?: number }) => {
  if (!r.startedAt || !r.endedAt) return '';
  const s = Math.max(1, Math.round((r.endedAt - r.startedAt) / 1000));
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
};
export const STATE_WORDS: Record<string, string> = { running: 'Running', paused: 'Waiting', done: 'Done', failed: 'Failed', stopped: 'Stopped', waiting: 'Not started', skipped: 'Not run' };

/** Every pipeline on this PC, kept current. null while the first answer is on its way. */
export function usePipelines(): { rows: Row[] | null; error: string } {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () =>
      pipes
        .list()
        .then((l) => live && (setRows(l), setError('')))
        .catch((e) => live && (setRows([]), setError(String(e?.message || e))));
    load();
    // (A run's steps change often: the list is read again once they settle.)
    const off = pipes.on(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, 250);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      off();
    };
  }, []);
  return { rows, error };
}

/** One pipeline whole, kept current. */
export function usePipeline(dir: string): { p: Detail | null; error: string; reload: () => void } {
  const [p, setP] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!dir) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () =>
      pipes
        .get(dir)
        .then((d) => live && (setP(d), setError(d.problem || '')))
        .catch((e) => live && setError(String(e?.message || e)));
    load();
    const off = pipes.on((ev) => {
      if (ev.type === 'run' && ev.run.dir !== dir) return;
      if (ev.type === 'changed' && ev.dir && ev.dir !== dir) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, ev.type === 'run' ? 200 : 60);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      off();
    };
  }, [dir, n]);
  return { p, error, reload: () => setN((x) => x + 1) };
}
