// The cards in the message box for the links and files going with the next message (links.ts), and the same cards,
// smaller, on a sent message. A card: the site's icon (or the service's mark, or the file type's), its title, what
// it is, and × to take it off. One whose service isn't connected has one line and a Connect button.
import { useEffect } from 'react';
import { Folder, Globe, Loader2, X } from 'lucide-react';
import { FileIcon } from '../../components/FileIcon';
import { DriveLogo } from '../../components/home/DriveLogo';
import { openPaths } from '../../lib/open';
import { connectCard, recheck, removeCard, useLinkCards, type LinkCard, type SentLink } from './links';

const MARK: Record<string, string> = { google: 'gdrive', microsoft: 'onedrive', dropbox: 'dropbox' };

function Mark({ c, size }: { c: { icon?: string; provider?: string; path?: string; type?: string; title: string }; size: number }) {
  if (c.icon) return <img className="lc-icon" src={c.icon} width={size} height={size} alt="" />;
  if (c.provider && MARK[c.provider]) return <DriveLogo id={MARK[c.provider]} size={size} />;
  if (c.path) return c.type === 'Folder' ? <Folder size={size} /> : <FileIcon name={c.title} size={size} />;
  return <Globe size={size} />;
}

/** "Google Doc · Google Drive", "Web page · example.com", "Word document". */
const about = (c: LinkCard) => [c.type, c.kind === 'cloud' ? c.service : c.kind === 'web' ? c.site : ''].filter(Boolean).join(' · ');

export function LinkCards({ tabId }: { tabId: string }) {
  const cards = useLinkCards((s) => s.cards[tabId]);
  const waiting = !!cards?.some((c) => c.state === 'connect');
  // (A service connected elsewhere, in Settings or the browser: the cards waiting on it fill in when Kea is back in front.)
  useEffect(() => {
    if (!waiting) return;
    const on = () => recheck();
    window.addEventListener('focus', on);
    return () => window.removeEventListener('focus', on);
  }, [waiting]);
  if (!cards?.length) return null;
  return (
    <div className="lc-row" data-testid="link-cards">
      {cards.map((c) => (
        <div key={c.id} className={`lc-card is-${c.state}`} title={c.url || c.path} data-testid="link-card" data-state={c.state}>
          <span className="lc-mark">{c.state === 'loading' ? <Loader2 size={16} className="spin" /> : <Mark c={c} size={18} />}</span>
          <span className="lc-text">
            <span className="lc-title">{c.title}</span>
            <span className="lc-sub">{c.state === 'connect' || c.state === 'problem' ? c.note : about(c)}</span>
          </span>
          {c.state === 'connect' && (
            <button className="lc-connect" onClick={() => void connectCard(tabId, c.id)} data-testid="link-connect">
              {c.action === 'pick' ? 'Choose' : 'Connect'}
            </button>
          )}
          <button className="icon-btn sm" title="Remove" aria-label={`Remove ${c.title}`} onClick={() => removeCard(tabId, c.id)}>
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** The cards of a sent message: one small chip each; a click opens the link in the browser, or the file. */
export function SentLinks({ links }: { links: SentLink[] }) {
  return (
    <div className="lc-sent">
      {links.map((l, i) => (
        <button key={i} className="lc-chip" title={l.url || l.path} onClick={() => (l.url ? window.open(l.url, '_blank') : l.path ? void openPaths([l.path]) : undefined)}>
          <Mark c={l} size={14} />
          <span>{l.title}</span>
        </button>
      ))}
    </div>
  );
}
