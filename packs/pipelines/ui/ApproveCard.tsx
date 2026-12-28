// The approve card in the chat (slot "chat.start"): the pipeline the AI just saved, in a few lines, and the one
// button that lets it run. A pipeline is approved once, by a real click here or on its map; the AI has no tool that
// approves. The card reads the pipeline as it is now, so a card from an earlier day still tells the truth.
import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import type { ChatItem } from '../../../src/core/packs/api/assistantStore';
import { patchChat } from '../../../src/core/packs/api/assistantStore';
import { openPaths } from '../../../src/core/packs/api/open';
import { toast } from '../../../src/core/packs/api/store';
import { uid } from '../../../src/core/packs/api/util';
import { engineWords, pipes, type Row } from './api';
import './approveCard.css';

/** Put the card for a saved pipeline into its chat (once: a pipeline changed again keeps its card). */
export function showApproveCard(chat: string, row: Row) {
  if (!chat) return;
  patchChat(chat, (c) => (c.items.some((i) => i.kind === 'start' && i.start?.pipeline === row.dir && !i.start?.done) ? {} : { items: [...c.items, { id: uid(), kind: 'start', text: row.name, start: { pipeline: row.dir, name: row.name } }] }));
}

export function ApproveCard({ it, tabId }: { it: ChatItem; tabId: string }) {
  const dir = String(it.start?.pipeline || '');
  const [row, setRow] = useState<Row | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!dir) return;
    let live = true;
    const load = () =>
      pipes
        .get(dir)
        .then((r) => live && (r.problem ? setGone(true) : setRow(r)))
        .catch(() => live && setGone(true));
    load();
    const off = pipes.on((ev) => ev.type === 'changed' && (!ev.dir || ev.dir === dir) && load());
    return () => {
      live = false;
      off();
    };
  }, [dir]);
  if (!dir) return null;
  if (gone) return <p className="as-ask-a">“{it.start?.name || it.text}” isn’t there any more.</p>;
  if (!row) return null;
  const approve = async (trusted: boolean, on: boolean) => {
    if (!trusted || busy) return;
    setBusy(true);
    try {
      const r = await pipes.approve(dir, { on, chat: tabId });
      if (r.problem) toast(r.problem, 'error');
      patchChat(tabId, (c) => ({ items: c.items.map((i) => (i.id === it.id ? { ...i, start: { ...i.start, done: true } } : i)) }));
    } catch (e: any) {
      toast(String(e?.message || e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const ais = [...new Set(row.steps.map((s) => engineWords(s.engine)))];
  return (
    <div className={`as-ask pl-approve ${row.approved ? 'done' : ''}`} role="group" aria-label={`The pipeline ${row.name}`} data-testid="pipeline-approve-card">
      <p className="as-ask-q">
        <button className="link-btn" onClick={() => void openPaths([row.file])}>
          {row.name}
        </button>
      </p>
      <p className="pl-approve-about">{row.about}</p>
      <ul className="pl-approve-lines">
        <li>Starts: {row.starts}</li>
        <li>
          {row.steps.length} {row.steps.length === 1 ? 'step' : 'steps'}: {row.steps.map((s) => s.title).join(' → ')}
        </li>
        <li>Runs on {ais.join(', ')}</li>
        {row.web && <li>Websites: {row.web}</li>}
      </ul>
      {row.approved ? (
        <p className="as-ask-a">
          <Check size={13} /> Approved{row.on ? ' and on' : ''}
        </p>
      ) : (
        <div className="pl-approve-actions">
          <button className="btn primary sm" disabled={busy} data-testid="pipeline-approve" onClick={(e) => void approve(e.nativeEvent.isTrusted, row.triggers.length > 0)}>
            {row.triggers.length ? 'Approve and turn on' : 'Approve'}
          </button>
          {row.triggers.length > 0 && (
            <button className="as-ask-skip" disabled={busy} onClick={(e) => void approve(e.nativeEvent.isTrusted, false)}>
              Approve, leave off
            </button>
          )}
        </div>
      )}
    </div>
  );
}
