// The pieces of a chat (core/chat/Chat.tsx): how each line of the conversation is drawn (what was said, the folded
// line for the work in between, the answer, a question, a draft, what was saved or added, a background job), the
// suggestions an empty chat about a file offers, and the two first-run cards (sign in to a Claude plan, paste a key).
import { useEffect, useMemo, useState } from 'react';
import { Check, AlertCircle, ChevronRight, KeyRound, ExternalLink, Wrench, FileText, RefreshCw, Undo2 } from 'lucide-react';
import MarkdownIt from 'markdown-it';
import { chooseRoute } from '../account/aiChoiceUi';
import { setting } from '../settings';
import { editorRegistry, toast } from '../../store';
import { api, type PlanUsage } from '../../lib/api';
import { vault } from '../../lib/api/vault';
import { TIER_LABEL, modelLabel } from '../../lib/funnel';
import { ownModelLabel } from '../../lib/ownAi';
import { PackSlot } from '../packs/PackSlot';
import { useAssistant, patchChat, INTERNAL_STEPS, type ChatItem } from './store';
import { DraftCard } from './DraftCard';
import { AskCard } from './AskCard';
import { JobLine } from './JobLine';
import { SentLinks } from './LinkCards';

/** An answer as the person reads it: without a block the editor keeps for itself (a pipeline's plan), also while it is still arriving. */
export const visibleText = (t = '') => t.replace(/<kea-(notes|plan)>[\s\S]*?(<\/kea-\1>|$)/g, '').trimEnd();

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
// Links in answers open in the browser, not inside Kea.
md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  tokens[i].attrSet('target', '_blank');
  return self.renderToken(tokens, i, options);
};
// Wording Claude suggests (```suggestion blocks) comes with buttons: the student decides whether and where it goes.
const fence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, i, options, env, self) => {
  const t = tokens[i];
  if (t.info.trim().toLowerCase() !== 'suggestion') return fence(tokens, i, options, env, self);
  const text = md.utils.escapeHtml(t.content.replace(/\n$/, ''));
  return `<div class="as-suggest" data-text="${md.utils.escapeHtml(encodeURIComponent(t.content.replace(/\n$/, '')))}"><div class="as-suggest-text">${text}</div><div class="as-suggest-acts"><button data-act="replace" title="Put this in place of what's highlighted in the file">Replace highlight</button><button data-act="insert" title="Insert this at the cursor">Insert</button><button data-act="copy">Copy</button></div></div>`;
};
/** The buttons on a suggested passage: Replace highlight, Insert at the cursor, Copy. */
function onSuggestClick(tabId: string, e: React.MouseEvent) {
  const b = (e.target as HTMLElement).closest('button[data-act]') as HTMLElement | null;
  const box = b?.closest('.as-suggest') as HTMLElement | null;
  if (!b || !box) return;
  const text = decodeURIComponent(box.dataset.text || '');
  const hooks = editorRegistry.get(tabId)?.ai;
  const act = b.dataset.act;
  if (act === 'copy') return void navigator.clipboard.writeText(text).then(() => toast('Copied'));
  const tracked = <T,>(fn: () => T) => (setting('assistant.track') && hooks?.track ? hooks.track(fn) : fn());
  const ok = act === 'replace' ? tracked(() => hooks?.replaceSelection?.(text)) : tracked(() => hooks?.insertText?.(text));
  if (!ok) toast(act === 'replace' ? 'Highlight the passage to replace in the file first.' : 'Click in the file where it should go first.', 'error');
}
const NAMES: Record<string, string> = {
  read_document: 'Read the file',
  replace_text: 'Replaced text',
  insert_text: 'Inserted text',
  replace_selection: 'Replaced the selection',
  add_comment: 'Commented',
  show_in_document: 'Showed a passage',
  look: 'Looked at it',
  report_problem: 'Sent an anonymous problem report'
};
const stepName = (n = '') => NAMES[n] || n.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** Suggestions that fit this file: the rubric only for a file linked to an assignment, "the introduction" only for a written piece. */
export function starters(noun: string, f: { linked: boolean; paras: number | null }): string[] {
  const empty = f.paras === 0;
  switch (noun) {
    case 'document':
      if (empty) return ['Help me start: ask me what this is for', 'Make an outline I can fill in', ...(f.linked ? ['Make me a plan to finish this on time'] : [])];
      return [
        ...(f.linked ? ['Review this against my assignment’s rubric', 'Make me a plan to finish this on time'] : []),
        'Proofread this and fix mistakes',
        ...((f.paras ?? 0) > 3 ? ['Make the introduction stronger'] : ['Make this clearer and easier to read'])
      ];
    case 'spreadsheet':
      if (empty) return ['Set up a sheet for me: ask what it’s for', 'Make a monthly budget'];
      return ['Finish this sheet and make it look polished', 'Explain what this sheet does', 'Find anything that looks wrong'];
    case 'presentation':
      if (empty) return ['Make a deck for me: ask what it’s about', 'Turn my notes into slides'];
      return ['Turn my notes into a finished, well-designed deck', 'Redesign this slide so it looks professional', 'Add speaker notes'];
    case 'PDF':
      return ['Summarize this PDF', 'Highlight the key terms', 'Comment on anything unclear'];
    case 'image':
      return ['Make it look more vivid', 'Crop it to a square', 'Turn it black and white'];
    case 'video':
      return ['Trim the dead air at the start', 'Add a title at the beginning', 'Describe what’s on the timeline'];
    case 'pipeline':
      return ['Make a pipeline that writes 3 TikTok scripts, waits for me to record them, then edits each into a TikTok', 'Explain what this pipeline does', 'Find what would stop it running'];
    default:
      return ['Explain this file', 'Find bugs or mistakes', 'Clean it up'];
  }
}

/**
 * What the chat shows of each answer: the student's message, one folded line for all the work in between (steps,
 * reasoning, progress notes), then Claude's final message and any error. The file itself shows the work happening.
 */
export function group(items: ChatItem[], busy: boolean): { key: string; it?: ChatItem; steps?: ChatItem[]; live?: boolean; rate?: ChatItem }[] {
  const out: { key: string; it?: ChatItem; steps?: ChatItem[]; live?: boolean; rate?: ChatItem }[] = [];
  const turns: ChatItem[][] = [];
  for (const it of items) {
    if (it.kind === 'user' || !turns.length) turns.push([]);
    turns[turns.length - 1].push(it);
  }
  turns.forEach((turn, ti) => {
    const last = ti === turns.length - 1;
    const live = last && busy;
    let final = -1;
    if (!live) for (let i = turn.length - 1; i >= 0; i--) if (turn[i].kind === 'assistant') {
      final = i;
      break;
    }
    const work: ChatItem[] = [];
    const after: ChatItem[] = [];
    turn.forEach((it, i) => {
      if (it.kind === 'user') out.push({ key: it.id, it });
      // (Kea's line about the request itself, which AI answers it and why: under the message, above the work.)
      else if (it.kind === 'note') out.push({ key: it.id, it });
      else if (it.kind === 'error' || it.kind === 'draft' || it.kind === 'ask' || it.kind === 'start' || it.kind === 'filed' || it.kind === 'added' || it.kind === 'job') after.push(it);
      else if (i === final) after.unshift(it);
      else work.push(it);
    });
    if (work.length || live) out.push({ key: `steps-${turn[0].id}`, steps: work, live });
    for (const it of after) out.push({ key: it.id, it });
    // (A finished answer on Kea's AI: thumbs up or down, Research.)
    if (!live && final >= 0 && turn[0].kind === 'user' && turn[0].conv) out.push({ key: `rate-${turn[0].id}`, rate: turn[0] });
  });
  return out;
}

export function Steps({ items, live, tabId }: { items: ChatItem[]; live?: boolean; tabId: string }) {
  const [open, setOpen] = useState(false);
  const activity = useAssistant((s) => s.activity[tabId]);
  const tools = items.filter((i) => i.kind === 'tool');
  const edits = tools.filter((i) => !INTERNAL_STEPS.has(i.name || ''));
  // A batch (apply_edits) counts as the edits inside it.
  const inBatch = (i: ChatItem, what: 'done' | 'failed') => {
    const r = i.result || '';
    const all = /^(?:All )?(\d+) (?:done|edits? made)/.exec(r);
    const part = /(\d+) of (\d+) (?:done|edits made), (\d+) failed/.exec(r);
    if (what === 'done') return all ? +all[1] : part ? +part[1] : i.ok === false ? 0 : 1;
    return part ? +part[3] : i.ok === false ? 1 : 0;
  };
  const changes = edits.reduce((n, i) => n + (i.name === 'apply_edits' ? inBatch(i, 'done') : i.ok === false ? 0 : 1), 0);
  const failed = edits.reduce((n, i) => n + (i.name === 'apply_edits' ? inBatch(i, 'failed') : i.ok === false ? 1 : 0), 0);
  const shown = items.filter((i) => (i.kind === 'tool' ? !INTERNAL_STEPS.has(i.name || '') : i.kind === 'assistant' || (i.kind === 'thinking' && setting('assistant.showThinking'))));
  // Files from the project Claude read for this answer (shown even when the steps are folded).
  const read = tools.filter((i) => i.name === 'read_project_file' && i.ok !== false).map((i) => (/file: “([^”]+)/.exec(i.text || '')?.[1] || '').trim()).filter(Boolean);
  const label = live ? `${activity || 'Thinking…'}${tools.length ? ` · ${tools.length} step${tools.length === 1 ? '' : 's'}` : ''}` : changes ? `Made ${changes} change${changes === 1 ? '' : 's'}` : edits.length ? 'Tried to make changes' : tools.length ? 'Looked over the file' : 'Thought it through';
  return (
    <div className={`as-steps ${open ? 'open' : ''}`}>
      <button className="as-steps-head" onClick={() => setOpen(!open)} disabled={!shown.length}>
        {live ? <span className="dot-pulse" /> : <Check size={13} />}
        <span>{label}</span>
        {failed > 0 && !live && <span className="bad">{failed} didn’t work</span>}
        {read.length > 0 && <span className="as-read" title={`Read: ${read.join(', ')}`}>Read {read.length > 3 ? `${read.slice(0, 3).join(', ')} +${read.length - 3}` : read.join(', ')}</span>}
        {shown.length > 0 && <ChevronRight size={13} className="chev" />}
      </button>
      {open && (
        <div className="as-steps-body">
          {shown.map((it) => (it.kind === 'assistant' ? <div key={it.id} className="as-note">{visibleText(it.text)}</div> : <Item key={it.id} it={it} tabId={tabId} />))}
        </div>
      )}
    </div>
  );
}

export function Item({ it, tabId }: { it: ChatItem; tabId: string }) {
  if (it.hidden) return null;
  if (it.kind === 'draft') return <DraftCard it={it} tabId={tabId} />;
  if (it.kind === 'ask') return <AskCard it={it} tabId={tabId} />;
  if (it.kind === 'start') return <PackSlot name="chat.start" it={it} tabId={tabId} />;
  if (it.kind === 'filed') return <FiledLine it={it} tabId={tabId} />;
  if (it.kind === 'added') return <AddedLine it={it} />;
  if (it.kind === 'note')
    return (
      <div className="chat-line chat-note" data-testid="chat-note">
        <span>{it.text}</span>
      </div>
    );
  if (it.kind === 'job') return <JobLine it={it} />;
  return <ItemBody it={it} tabId={tabId} />;
}
function ItemBody({ it, tabId }: { it: ChatItem; tabId: string }) {
  const [open, setOpen] = useState(false);
  const html = useMemo(() => (it.kind === 'assistant' ? md.render(visibleText(it.text)) : it.kind === 'thinking' ? md.render(it.text) : ''), [it.kind, it.text]);
  if (it.kind === 'user')
    return (
      <div className="ai-msg user">
        {it.image && <img className="as-shot" src={it.image} alt="What the AI was shown" />}
        {it.files?.map((f, i) =>
          f.thumb ? (
            <img key={i} className="as-shot" src={f.thumb} alt={f.name} title={f.name} />
          ) : (
            <div key={i} className="as-file sent" title={f.name}>
              <FileText size={16} />
              <span>{f.name}</span>
            </div>
          )
        )}
        {!!it.links?.length && <SentLinks links={it.links} />}
        {it.text && <div className="ai-bubble">{it.text}</div>}
        {it.focus && (
          <div className="ai-msg-focus" title={it.focus}>
            About: “{it.focus.slice(0, 120)}”
          </div>
        )}
        {it.route && (
          <div className="ai-msg-route" title={`${it.route.why}. Settings → AI → “Pick the right model for each message”`}>
            {TIER_LABEL[it.route.tier]} · {/^(own|local):/.test(it.route.model) ? ownModelLabel(it.route.model) : modelLabel(it.route.model)}
          </div>
        )}
      </div>
    );
  if (it.kind === 'assistant')
    return (
      <div className="ai-msg assistant">
        <div className="ai-md" onClick={(e) => onSuggestClick(tabId, e)} dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    );
  if (it.kind === 'thinking')
    return (
      <div className={`as-think ${open ? 'open' : ''}`}>
        <button className="as-think-head" onClick={() => setOpen(!open)}>
          <ChevronRight size={13} /> Reasoning
        </button>
        {open && <div className="ai-md" dangerouslySetInnerHTML={{ __html: html }} />}
      </div>
    );
  if (it.kind === 'tool')
    return (
      <div className={`as-step ${it.ok === false ? 'bad' : it.ok ? 'ok' : ''}`} title={it.text}>
        <button className="as-step-head" onClick={() => setOpen(!open)}>
          {it.ok === undefined ? <span className="dot-pulse" /> : it.ok ? <Check size={13} /> : <AlertCircle size={13} />}
          <Wrench size={12} className="as-step-icon" />
          <span className="as-step-name">{stepName(it.name)}</span>
          {it.ok === false && <span className="as-step-err">{it.result}</span>}
        </button>
        {open && (
          <div className="as-step-body">
            {it.text && <div className="as-step-in">{it.text}</div>}
            {it.result && it.ok && <div className="as-step-out">{it.result}</div>}
          </div>
        )}
        {it.image && <img className="as-shot" src={it.image} alt="What the AI saw" />}
      </div>
    );
  return (
    <div className="ai-msg error">
      <div className="ai-md">{it.text}</div>
    </div>
  );
}

/** The plan's usage windows as bars: the rolling 5-hour window and the week, with when each resets. */
export function UsageBars({ usage, onRefresh }: { usage: PlanUsage | null; onRefresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60000);
    return () => clearInterval(t);
  }, []);
  const when = (ms: number | null) => {
    if (!ms) return '';
    const left = ms - Date.now();
    if (left <= 0) return 'reset';
    if (left < 36e5) return `resets in ${Math.max(1, Math.round(left / 6e4))} min`;
    if (left < 864e5) return `resets in ${Math.floor(left / 36e5)} h ${Math.round((left % 36e5) / 6e4)} min`;
    return `resets ${new Date(ms).toLocaleDateString(undefined, { weekday: 'short' })} ${new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  };
  const row = (label: string, w: PlanUsage['fiveHour']) => {
    // A window that has reset since the last reading starts again from zero.
    const past = !!w?.resetsAt && w.resetsAt < Date.now();
    const pct = w && !past ? Math.round(w.used * 100) : 0;
    return (
      <div className="as-bar" title={w ? `${pct}% of your plan’s ${label.toLowerCase()} limit used` : 'Not known yet: send a message or refresh'}>
        <div className="as-bar-top">
          <span>{label}</span>
          <span>{w ? `${pct}%${past ? '' : ` · ${when(w.resetsAt)}`}` : '—'}</span>
        </div>
        <div className="as-bar-track">
          <div className={`as-bar-fill ${pct >= 90 ? 'hot' : pct >= 70 ? 'warm' : ''}`} style={{ width: `${Math.min(100, pct)}%` }} />
        </div>
      </div>
    );
  };
  return (
    <div className="as-usage-bars">
      <div className="as-bars">
        {row('5-hour window', usage?.fiveHour || null)}
        {row('Weekly', usage?.week || null)}
      </div>
      <button
        className="icon-btn sm"
        title={`Refresh (sends a tiny message to check)${usage ? `. Last checked ${new Date(usage.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : ''}`}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await onRefresh().finally(() => setBusy(false));
        }}
      >
        <RefreshCw size={13} className={busy ? 'spin' : ''} />
      </button>
    </div>
  );
}

/** First run: the student pastes their Claude API key; Kea checks it before keeping it. */
export function KeySetup() {
  const [k, setK] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true);
    setErr('');
    const r = await api.assistant.setKey(k.trim());
    setBusy(false);
    if (!r.ok) return setErr(r.error || 'That key didn’t work.');
    setK('');
    useAssistant.getState().set({ key: await api.assistant.status() });
    toast('Claude is connected', 'success');
  };
  return (
    <div className="as-setup">
      <KeyRound size={28} />
      <div className="as-setup-title">Connect Claude</div>
      <div className="muted">
        Paste an API key from your Anthropic account. Kea keeps it encrypted on this computer and sends it only to Claude. You pay Anthropic for what you use; the panel shows how much each conversation took.
      </div>
      <input className="input" type="password" placeholder="sk-ant-…" value={k} onChange={(e) => setK(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && k.trim() && save()} autoFocus />
      {err && <div className="as-err">{err}</div>}
      <div className="as-setup-actions">
        <button className="btn primary sm" disabled={!k.trim() || busy} onClick={save}>
          {busy ? 'Checking…' : 'Connect'}
        </button>
        <a className="btn sm text" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">
          Get a key <ExternalLink size={13} />
        </a>
        <button className="btn sm text" onClick={() => chooseRoute('plan')}>
          Use my Claude plan
        </button>
      </div>
    </div>
  );
}


/** "Saved to notes/january-plan.md · Undo": something Kea kept in the project's notes while answering. */
function FiledLine({ it, tabId }: { it: ChatItem; tabId: string }) {
  const f = it.filing;
  if (!f) return null;
  const undo = async () => {
    try {
      await vault.undo(f.id);
      patchChat(tabId, (c) => ({ items: c.items.map((x) => (x.id === it.id ? { ...x, filing: { ...f, undone: true } } : x)) }));
    } catch (e: any) {
      toast(String(e?.message || e).replace(/^Error: /, ''), 'error');
    }
  };
  return (
    <div className={`chat-line ${f.undone ? 'undone' : ''}`} data-testid="filed-line" title={it.text}>
      <Check size={13} />
      <span className="chat-line-text">{f.undone ? `Not kept: ${it.text || 'what was saved'}` : f.line}</span>
      {!f.undone && (
        <button className="chat-line-act" onClick={undo}>
          <Undo2 size={12} /> Undo
        </button>
      )}
    </div>
  );
}
/** "Added January price sheet.xlsx to this project": what the person attached with the bar. */
function AddedLine({ it }: { it: ChatItem }) {
  return (
    <div className="chat-line" data-testid="added-line">
      <Check size={13} />
      <span className="chat-line-text">{it.text}</span>
    </div>
  );
}
