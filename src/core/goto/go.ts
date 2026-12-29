// "Take me to …" in the window (docs/contracts/stage18.md): what the person said → the exact place, opened.
//   findPlace(text)      asks the main process's list (electron/core/goto), adding what only the window knows: its
//                        open tabs and the Settings pages. No AI unless `ai` is set, and then one small call at most.
//   openTarget(target)   opens what was found: a place, a file, a chat, a dated item on its day, a note, a saved site…
//   takeMeTo(text)       both, for the bar's Enter.
//   goFromChat(chat, text)  a chat message that only asks to go somewhere goes there at once, with no engine run.
// The AI's own tool, go_to, runs in the main process (electron/core/goto/tool.cjs), so a voice call has it too: it
// asks this window for `windowCandidates()` and opens what it found with `openTarget`.
import { api } from '../../lib/api';
import type { GoAnswer, GoCandidate, GoTarget } from '../../lib/api/goto';
import { useTabs } from '../../store';
import { openPaths } from '../../lib/open';
import { openLink } from '../../lib/openLink';
import { uid } from '../../lib/util';
import { openSettings, SECTIONS, setting } from '../settings';
import { NOT_A_FILE, patchChat } from '../chat/store';
import { openChat } from '../chat/keep';
import { goPlace, goPlaceOn, goWorkspace, openNotes } from '../shell/nav';

const NONE: GoAnswer = { how: 'none', sure: false, pick: null, list: [], ms: 0, go: false, work: false, natural: false };

/** The way people ask to be taken somewhere. (The main process decides for real: resolve.cjs GO. This only saves a call.) */
const GO = /^(?:(?:hey |ok |okay )?kea[, ]+)?(?:please |can you |could you |let'?s )?(?:take me (?:back )?to|bring (?:me )?(?:up|to|back to)|bring up|go (?:back )?to|open up|open|show me|show|pull up|jump to|navigate to|get me to|launch|where is|where'?s|where are|find)\b/i;
export const looksLikeGo = (text: string) => GO.test(String(text || '').trim());

/** What only the window knows: the files open in tabs, and each Settings page. */
export function windowCandidates(): GoCandidate[] {
  const tabs = useTabs
    .getState()
    .tabs.filter((t) => !NOT_A_FILE.has(t.kind))
    .map((t): GoCandidate => ({ id: `tab:${t.id}`, type: 'tab', title: t.name, hint: 'Open now', target: t.path ? { go: 'file', path: t.path } : { go: 'tab', tab: t.id } }));
  const pages = SECTIONS.map((s): GoCandidate => ({ id: `setting:${s.id}`, type: 'setting', title: `Settings: ${s.label}`, also: 'settings', hint: 'Settings', target: { go: 'settings', section: s.id } }));
  return [...tabs, ...pages];
}

/** Where what was said leads. Never throws: no answer is "nothing fits". */
export async function findPlace(text: string, o: { ai?: boolean; choose?: string } = {}): Promise<GoAnswer> {
  const t = String(text || '').trim();
  if (!t || !api.goto) return NONE;
  try {
    const r = await api.goto({ text: t, extra: windowCandidates(), ai: o.ai === true && setting('goto.ai') !== false, ...(o.choose ? { choose: o.choose } : {}) });
    return r.ok ? r.value : NONE;
  } catch {
    return NONE;
  }
}

/** Open what was found. False: it isn't there any more (a pack switched off, a tab closed). */
export async function openTarget(t: GoTarget): Promise<boolean> {
  switch (t.go) {
    case 'place':
      if (goPlace(t.place, t.args)) return true;
      await goPlaceOn(t.place, t.args);
      return true;
    case 'settings':
      return openSettings(t.section), true;
    case 'workspace':
      return await goWorkspace(t.name, t.pack), true;
    case 'file': {
      const have = useTabs.getState().tabs.find((x) => !!x.path && x.path.toLowerCase() === t.path.toLowerCase());
      if (have) useTabs.getState().setActive(have.id);
      else await openPaths([t.path]);
      return true;
    }
    case 'tab': {
      const have = useTabs.getState().tabs.find((x) => x.id === t.tab);
      if (!have) return false;
      return useTabs.getState().setActive(have.id), true;
    }
    case 'chat':
      return await openChat(t.chat), true;
    case 'date':
      // (What the item's own pack says opens it; otherwise the Calendar on its day, with the item showing.)
      if (t.open?.place && goPlace(t.open.place, t.open.args)) return true;
      return goPlace('calendar', { item: t.item, day: t.day });
    case 'note':
      return openNotes(t.project, t.note), true;
    case 'url':
      return await openLink(t.url), true;
    default:
      return false;
  }
}

/**
 * The bar's Enter on what was typed: go to the one thing that fits; when more than one does, the AI's one small pick.
 * → the answer, with `went` when something was opened.
 */
export async function takeMeTo(text: string, o: { ai?: boolean } = {}): Promise<GoAnswer & { went?: GoCandidate }> {
  const r = await findPlace(text, { ai: o.ai !== false });
  if (r.sure && r.pick && (await openTarget(r.pick.target))) return { ...r, went: r.pick };
  return r;
}

// ---------- In a chat ----------
/** The one place a message asks for, when going there is all it asks (by itself, or by the AI's one small pick). */
async function onlyAPlace(text: string): Promise<GoCandidate | null> {
  if (setting('goto.chat') === false || !looksLikeGo(text) || text.length > 160) return null;
  const first = await findPlace(text);
  if (first.how === 'none' || first.work || !first.go) return null;
  const r = first.sure ? first : await findPlace(text, { ai: true });
  return r.sure && r.pick ? r.pick : null;
}

/**
 * A typed message that only asks to go somewhere ("take me to my exam due tonight"): Kea goes there at once and
 * says so in one line, and no engine runs. True: done. False: it is the chat AI's (it asks for more than a place,
 * nothing fits, or more than one thing fits and the small pick didn't settle it; the AI has `go_to`).
 */
export async function goFromChat(chat: string, text: string): Promise<boolean> {
  const pick = await onlyAPlace(text);
  if (!pick) return false;
  // (Shown before it opens: opening may bring another tab forward.)
  patchChat(chat, (c) => ({ items: [...c.items, { id: uid(), kind: 'user', text }, { id: uid(), kind: 'added', text: `Opened ${pick.title}` }] }));
  if (await openTarget(pick.target)) return true;
  patchChat(chat, (c) => ({ items: c.items.slice(0, -2) }));
  return false;
}
