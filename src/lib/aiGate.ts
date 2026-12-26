// What Kea's AI may reach without asking (Kea 0.116.3, after the security audit; narrowed 2026-12-26, when the owner
// asked for Kea to "just work, and only stop if it doesn't know what the user wants"). Text the AI reads from outside
// (a web page, an email, a comment) can carry instructions written by someone else. So:
// - in a run that has read nothing from outside, the AI opens the files and sites the work needs without a question:
//   nothing but the person's own request can have asked for them;
// - in a run that has read text from outside (the gate keeps that record: electron/core/tools/outsideText.cjs), a
//   file outside the chat's folder, its linked files and the open files is asked about first, naming the file, and a
//   website is asked about once per site per session.
// The person's own clicks are never gated: only what the AI asks for.
import { ask, useTabs } from '../store';
import { api } from './api';

/** Whether this chat's run has read text from outside. Not known (no chat, an older main process): treated as yes. */
async function readOutside(chat?: string): Promise<boolean> {
  if (!chat) return true;
  try {
    return (await api.tools.outside(chat)) !== false;
  } catch {
    return true;
  }
}

const norm = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** Whether `path` is inside one of `roots`, exactly one of `files`, or a file already open (pure; tested). */
export function insideAllowed(path: string, roots: string[], files: string[] = [], open: string[] = []): boolean {
  const p = norm(path);
  if (!p || p.split('\\').includes('..')) return false;
  if (open.some((o) => norm(o) === p) || files.some((f) => norm(f) === p)) return true;
  return roots.filter(Boolean).some((r) => p.startsWith(`${norm(r)}\\`));
}

const allowedPaths = new Set<string>();
/**
 * May the AI open this file? Asks the person only when it's outside what this chat works on and the chat's run
 * (`chat`) has read text from outside.
 */
export async function allowOpen(path: string, roots: string[], files: string[] = [], chat?: string): Promise<boolean> {
  const open = useTabs.getState().tabs.map((t) => t.path || '').filter(Boolean);
  if (insideAllowed(path, roots, files, open) || allowedPaths.has(norm(path))) return true;
  if (!(await readOutside(chat))) return true;
  const name = path.split(/[\\/]/).pop() || path;
  const choice = await ask('Let Kea’s AI open this file?', `Kea’s AI wants to open “${name}”, which isn’t in this chat’s folder:\n${path}\n\nOnly allow it if you asked for this file.`, [
    { id: 'no', label: 'Don’t allow' },
    { id: 'yes', label: 'Allow', primary: true }
  ]);
  if (choice !== 'yes') return false;
  allowedPaths.add(norm(path));
  return true;
}

const allowedHosts = new Set<string>();
/** May the AI contact (or open) this web address? Asked once per site per session, in a run that has read text from outside. */
export async function allowSite(url: string, what: 'check' | 'open', chat?: string): Promise<boolean> {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (allowedHosts.has(host)) return true;
  if (!(await readOutside(chat))) return true;
  const choice = await ask(
    what === 'open' ? 'Open this website?' : 'Let Kea’s AI check this website?',
    `${what === 'open' ? 'Kea’s AI wants to open' : 'Kea’s AI wants to check a link at'} ${host}:\n${url.slice(0, 300)}\n\nOnly allow it if this is a site you expect.`,
    [
      { id: 'no', label: 'Don’t allow' },
      { id: 'yes', label: 'Allow', primary: true }
    ]
  );
  if (choice !== 'yes') return false;
  allowedHosts.add(host);
  return true;
}
