// Which AI runs Kea, as the window reads it (the one choice in Settings → AI: ai.engine, ai.model, ai.effort;
// electron/core/engine/engineChoice.cjs reads the same settings in the main process). Kept small, with only the
// settings reader: pipelines and their tests import it. The hooks and choosing are in aiChoiceUi.ts.
import { create } from 'zustand';
import { setting } from '../settings';

/**
 * Whether the person's own Claude plan may be used in Kea. The Kea account server can switch it off if Anthropic's
 * policy changes (electron/core/engine/ownAi.cjs claudePlanAllowed); lib/ownAi.ts keeps this current.
 */
export const useClaudePlan = create<{ allowed: boolean }>(() => ({ allowed: true }));
const planOk = () => useClaudePlan.getState().allowed;

// ---------- Which AI runs Kea ----------
export type EngineId = 'kea-account' | 'claude-code' | 'codex' | 'gemini-cli' | 'antigravity' | 'api';
export const ENGINE_IDS: EngineId[] = ['kea-account', 'claude-code', 'codex', 'gemini-cli', 'antigravity', 'api'];
/** The engines that are a program on this PC, signed in to the person's own plan (they bring their own tools and web). */
export const PROGRAMS: EngineId[] = ['claude-code', 'codex', 'gemini-cli', 'antigravity'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export interface EngineChoice {
  engine: EngineId;
  /** '' : the engine's own choice ("Automatic"). On 'api': "own:<connection>:<model>". */
  model: string;
  effort: string;
}
/** The choice in a set of settings values. */
export function choiceOf(v: Record<string, unknown>): EngineChoice {
  const e = String(v['ai.engine'] || 'kea-account') as EngineId;
  const m = String(v['ai.model'] || '');
  const effort = String(v['ai.effort'] || 'medium');
  return { engine: ENGINE_IDS.includes(e) ? e : 'kea-account', model: m === 'auto' ? '' : m, effort: EFFORTS.includes(effort) ? effort : 'medium' };
}
/** The engine, model and effort chosen in Settings → AI (and the chat's picker). */
export const aiEngine = (): EngineChoice => choiceOf({ 'ai.engine': setting('ai.engine'), 'ai.model': setting('ai.model'), 'ai.effort': setting('ai.effort') });

/**
 * The four ways the window's AI features know (a pipeline step's "Which AI", School's panels):
 *   'kea'  no AI of the person's own chosen yet  'plan'  a program on this PC (Claude Code, Codex, Gemini, Antigravity)
 *          (Kea's included AI only sets things up: what is asked on this route gets the offer to set an AI up)
 *   'own'  an API key or a model on this PC      'api'   the person's Claude API key, named by a Claude model
 */
export type AiRoute = 'kea' | 'api' | 'plan' | 'own';
export function routeOf(c: EngineChoice, claudePlan = planOk()): AiRoute {
  if (c.engine === 'claude-code') return claudePlan ? 'plan' : 'kea';
  if (PROGRAMS.includes(c.engine)) return 'plan';
  if (c.engine === 'api') return c.model.startsWith('own:') ? 'own' : 'kea';
  return 'kea';
}
/**
 * The same, for what is about Claude only (School's own AI calls, the Claude plan's usage bars and connectors):
 * 'plan' is the person's Claude plan and nothing else, 'api' a Claude key. As engineChoice.cjs route() in main.
 */
export function claudeRouteOf(c: EngineChoice, claudePlan = planOk()): AiRoute {
  if (c.engine === 'claude-code') return claudePlan ? 'plan' : 'kea';
  if (c.engine === 'api') return /^own:anthropic:/.test(c.model) ? 'api' : c.model.startsWith('own:') ? 'own' : 'kea';
  return 'kea';
}
/** The main AI's name when it is a program on this PC ("Claude", "Codex", "Gemini", "Antigravity"), else ''. */
export const MAIN_NAMES: Partial<Record<EngineId, string>> = { 'claude-code': 'Claude', codex: 'Codex', 'gemini-cli': 'Gemini', antigravity: 'Antigravity' };
export const mainAiName = (c: EngineChoice = aiEngine()): string => MAIN_NAMES[c.engine] || '';
/** The AI chosen to run everything when it is an API key or a model on this PC ("own:<conn>:<model>"), else ''. */
export const ownMain = (): string => {
  const c = aiEngine();
  return c.engine === 'api' && c.model.startsWith('own:') ? c.model : '';
};
export const aiProvider = (): AiRoute => routeOf(aiEngine());
/**
 * The program a 'plan' request runs on, and its model. A request that names a Claude model (a pipeline step that
 * chose one, "plan:…") is the person's Claude plan; anything else is the program chosen in Settings → AI.
 */
export function programFor(model?: string): { engine: EngineId; model: string } {
  const c = aiEngine();
  const named = !!model && model !== 'default' && model !== 'auto';
  if (c.engine !== 'claude-code' && PROGRAMS.includes(c.engine) && !named) return { engine: c.engine, model: c.model };
  return { engine: 'claude-code', model: named ? model! : c.engine === 'claude-code' ? c.model : '' };
}

/** An engine's name in a sentence (as electron/core/engine/install.cjs LABELS and the jobs' own line). */
export const ENGINE_LABELS: Partial<Record<EngineId, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI', antigravity: 'Antigravity', api: 'your own AI', 'kea-account': 'Kea’s AI' };
/**
 * Work set to run on an AI the person no longer has on this PC runs on the one chosen now, and says so in one line
 * (the same line a background job gives: electron/core/jobs/jobs.cjs moveToChoice). → that line, or '' when the work
 * stays where it was set: its AI is installed and signed in, it is the chosen one anyway, nothing of the person's own
 * is chosen (Kea's included AI is never a place to move to), or its state isn't known (it says what is missing when
 * it runs).
 *   named: the engine the work names   chosen: Settings → AI   status: what that engine says of itself
 */
export function movedLine(named: EngineId, chosen: EngineId, status: { installed?: boolean; loggedIn?: boolean } | null | undefined): string {
  if (!status || named === chosen || chosen === 'kea-account') return '';
  if (status.installed !== false && status.loggedIn !== false) return '';
  const name = (id: EngineId) => ENGINE_LABELS[id] || id;
  return `On ${name(chosen)}, because ${name(named)} ${status.installed === false ? 'isn’t set up' : named === 'api' ? 'isn’t connected' : 'isn’t signed in'} on this PC.`;
}
