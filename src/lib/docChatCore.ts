// Each document's sidebar conversation, kept on this PC (electron/core/chat/docChats.cjs) so it's there again when the document
// is reopened, even after Kea restarts. On the person's own Claude plan, the conversation runs as one session that the
// next message continues; continuing costs little while the plan's prompt cache is warm (it keeps a conversation for
// an hour), but a long conversation continued after that sends its whole history again. So each message decides:
//   - continue the session (recent enough, or small enough that sending it again is cheap), or
//   - start a new one from a short recap of the conversation, kept per document and rebuilt here from the chat itself
//     (no AI call), plus the document as it is now (Claude reads it with its tools, as in any new conversation).
// Measured 2026-12-10 (research/doc-context-2026-12-10.md). Thresholds: Settings → AI → Advanced.
// Pure: no app imports, so the tests bundle it directly.

/** The parts of a sidebar item the recap and the saved copy use (assistantStore.ts ChatItem). */
export interface RecapItem {
  kind: string;
  text?: string;
  hidden?: boolean;
  name?: string;
  ok?: boolean;
  ask?: { question?: string; answer?: string } | any;
  job?: { id?: string; state?: string } | any;
}

export interface StartPolicy {
  /** 'auto' (the default), or always 'resume' / always 'fresh' (Advanced). */
  mode: 'auto' | 'resume' | 'fresh';
  /** Continue while the last message is at most this many minutes old (the cache is warm). */
  warmMinutes: number;
  /** ...and the conversation is at most this many tokens (reading a very long one every message adds up). */
  maxWarmTokens: number;
  /** After that, continue only a conversation this small (sending it again costs less than a recap would save). */
  maxColdTokens: number;
}
export const START_DEFAULTS: StartPolicy = { mode: 'auto', warmMinutes: 55, maxWarmTokens: 120000, maxColdTokens: 15000 };

export interface StartState {
  /** The plan session this document's conversation continues ('' or missing: none yet). */
  session?: string;
  /** When its last message finished (ms). */
  lastAt?: number;
  /** How big the conversation was at its last message: everything the model read, in tokens. */
  tokens?: number;
  /** Earlier messages in this conversation (shown in the sidebar). */
  turns?: number;
}

export type StartHow = 'resume' | 'fresh' | 'new';
/**
 * How the next message on the plan starts: 'resume' (continue the session), 'fresh' (a new session given the recap),
 * or 'new' (nothing earlier to carry). `why` is for the usage log.
 */
export function decideStart(s: StartState, p: Partial<StartPolicy> = {}, now = Date.now()): { how: StartHow; why: string } {
  const pol = { ...START_DEFAULTS, ...cleanPolicy(p) };
  const earlier = (s.turns || 0) > 0;
  if (!s.session) return earlier ? { how: 'fresh', why: 'no session to continue' } : { how: 'new', why: 'first message' };
  if (pol.mode === 'resume') return { how: 'resume', why: 'always continue (Advanced)' };
  if (pol.mode === 'fresh') return { how: 'fresh', why: 'always start from the recap (Advanced)' };
  const age = Math.max(0, now - (Number(s.lastAt) || 0));
  const tokens = Math.max(0, Number(s.tokens) || 0);
  const warm = age <= pol.warmMinutes * 60000;
  if (warm && tokens <= pol.maxWarmTokens) return { how: 'resume', why: `warm (${Math.round(age / 60000)} min, ${tokens} tokens)` };
  if (!warm && tokens <= pol.maxColdTokens) return { how: 'resume', why: `small enough to send again (${tokens} tokens)` };
  return { how: 'fresh', why: warm ? `too long to keep reading (${tokens} tokens)` : `cache expired (${Math.round(age / 60000)} min) and ${tokens} tokens to send again` };
}

/** Advanced settings as numbers in range (a typo can't turn the policy off or make it absurd). */
export function cleanPolicy(p: Partial<StartPolicy> = {}): Partial<StartPolicy> {
  const out: Partial<StartPolicy> = {};
  if (p.mode === 'auto' || p.mode === 'resume' || p.mode === 'fresh') out.mode = p.mode;
  const num = (v: any, lo: number, hi: number) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? undefined : Math.min(hi, Math.max(lo, Number(v))));
  const w = num(p.warmMinutes, 0, 24 * 60);
  if (w !== undefined) out.warmMinutes = w;
  const mw = num(p.maxWarmTokens, 0, 2000000);
  if (mw !== undefined) out.maxWarmTokens = mw;
  const mc = num(p.maxColdTokens, 0, 2000000);
  if (mc !== undefined) out.maxColdTokens = mc;
  return out;
}

/** Tokens a message's conversation held: what the model read (new, cached, written to the cache) plus what it wrote. */
export function tokensOf(u: any): number {
  if (!u) return 0;
  return (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) + (Number(u.output_tokens) || 0);
}

const squash = (t: string) => String(t || '').replace(/\s+/g, ' ').trim();
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

/**
 * A short recap of a conversation, from what the sidebar shows (no AI): each request and answer, the newest in full
 * (up to a point) and older ones shortened, the edits made, and questions asked and answered. At most `max`
 * characters. '' when there's nothing to recap.
 */
export function recapOf(items: RecapItem[], max = 6000): string {
  type Turn = { you: string; me: string[]; did: string[]; asked: string[] };
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  for (const it of items || []) {
    if (!it) continue;
    if (it.kind === 'user') {
      cur = { you: it.hidden ? `(a button) ${squash(it.text || '')}` : squash(it.text || ''), me: [], did: [], asked: [] };
      turns.push(cur);
      continue;
    }
    if (!cur) {
      cur = { you: '', me: [], did: [], asked: [] };
      turns.push(cur);
    }
    if (it.kind === 'assistant' && it.text) cur.me.push(squash(it.text));
    else if (it.kind === 'tool' && it.name && it.ok !== false) cur.did.push(squash(it.name));
    else if (it.kind === 'ask' && it.ask) cur.asked.push(`${squash(it.ask.question || it.text || '')}${it.ask.answer ? ` (answer: ${squash(String(it.ask.answer))})` : ''}`);
    else if (it.kind === 'draft' && it.text) cur.me.push(`Drafted a message: ${squash(it.text)}`);
    // (A background job this chat started: its id is how the chat names it to job_send and job_status.)
    else if (it.kind === 'job' && it.job?.id) cur.did.push(`started the background job ${it.job.id} “${squash(it.text || '')}” (${it.job.state || 'running'})`);
  }
  const real = turns.filter((t) => t.you || t.me.length || t.did.length || t.asked.length);
  if (!real.length) return '';
  // Newest first get the room: the last three in more detail; older ones share what's left (at least a few lines each,
  // so a decision made early, like the thesis picked, isn't cut to its first words when there's room for it).
  // (Measured 2026-12-10: with every older answer cut to 320 characters, a fresh session couldn't quote the thesis.)
  const lines: string[] = [];
  let room = max;
  const older = Math.max(0, real.length - 3);
  const recentLen = real.slice(-3).reduce((n, t) => n + Math.min(600, t.you.length) + Math.min(1400, t.me.join(' ').length) + 40, 0);
  const share = older ? Math.max(320, Math.min(1400, Math.floor((max - recentLen) / older) - 240)) : 320;
  for (let i = real.length - 1; i >= 0; i--) {
    const t = real[i];
    const recent = real.length - i <= 3;
    const youN = recent ? 600 : 220;
    const meN = recent ? 1400 : share;
    const did = [...new Set(t.did)];
    // (No AI is named: the conversation may be carried on by another one than answered here. `recapBlock` says who
    // "Person" and "Assistant" are. The steps are every tool that ran, reading included, so they aren't called edits.)
    const block = [t.you ? `Person: ${clip(t.you, youN)}` : '', t.me.length ? `Assistant: ${clip(t.me.join(' '), meN)}` : '', did.length ? `Steps taken: ${clip(did.join('; '), 240)}` : '', t.asked.length ? `Assistant asked: ${clip(t.asked.join('; '), 300)}` : ''].filter(Boolean).join('\n');
    if (block.length + 2 > room) {
      if (lines.length) {
        lines.unshift(`(${i + 1} earlier ${i ? 'exchanges' : 'exchange'} not shown)`);
        break;
      }
    }
    lines.unshift(clip(block, room));
    room -= block.length + 2;
    if (room <= 0) break;
  }
  return lines.join('\n\n');
}

/**
 * Messages typed into a working run just before Stop was pressed: Claude Code was stopped before it read them, so
 * they are in the chat the person sees but not in the session that is carried on. The next message says so.
 */
export function unseenBlock(texts: string[], max = 2000): string {
  const said = texts.map((t) => t.trim()).filter(Boolean).map((t) => `“${t}”`).join(', then ');
  if (!said) return '';
  return `[The person's last message before this one was ${said.length > max ? `${said.slice(0, max)}…` : said} They pressed Stop right after sending it, so you may not have read it, and nothing was done about it. It is part of this conversation; don't carry it out now unless the message below asks for it.]`;
}

/**
 * The recap as the new session's first context block (it goes before the request, like the file's notes).
 * `noun`: what the chat is about when it is beside something open ("document", "spreadsheet", "pipeline"); none for
 * a plain chat, which is about no file. It names no AI: the one reading it may be another than the one that answered.
 */
export function recapBlock(recap: string, noun = ''): string {
  const who = '“Person” is the person you are talking with, “Assistant” is the AI that was answering them; you carry on as that assistant';
  const head = noun
    ? `[Earlier in this conversation about this ${noun}, before it was continued here (a recap; the earlier messages themselves aren't loaded). ${who}. Read the ${noun} again with your tools before relying on what it said earlier.]`
    : `[Earlier in this conversation, before it was continued here (a recap; the earlier messages themselves aren't loaded). ${who}. Read a file again with your tools before relying on what was said about it earlier.]`;
  return `${head}\n${recap}`;
}
