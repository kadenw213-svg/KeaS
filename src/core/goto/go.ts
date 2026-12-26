// "Take me to …" in the window (docs/contracts/stage18.md): what the person said → the exact place, opened.
//   findPlace(text)      asks the main process's list (electron/core/goto), adding what only the window knows: its
//                        open tabs and the Settings pages. No AI unless `ai` is set, and then one small call at most.
//   openTarget(target)   opens what was found: a place, a file, a chat, a dated item on its day, a note, a saved site…
//   takeMeTo(text)       both, for the bar's Enter.
//   goFromChat(chat, text)  a chat message that only asks to go somewhere goes there at once, with no engine run.
//   goTool(chat)         `take_me_to`, the chat AI's tool for everything the two above didn't settle.
import { api } from '../../lib/api';
import type { GoAnswer, GoCandidate, GoTarget } from '../../lib/api/goto';
import { useTabs, type AssistantTool } from '../../store';
import { openPaths } from '../../lib/open';
import { openLink } from '../../lib/openLink';
import { allowOpen, allowSite } from '../../lib/aiGate';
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
function windowCandidates(): GoCandidate[] {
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
/** What the person typed in each chat this turn (assistant.ts tells us): their own words are their own request. */
const said = new Map<string, string>();
export const noteSaid = (chat: string, text: string) => void said.set(chat, text);

/** The one place a message asks for, when going there is all it asks (by itself, or by the AI's one small pick). */
async function onlyAPlace(text: string): Promise<GoCandidate | null> {
  if (setting('goto.chat') === false || !looksLikeGo(text) || text.length > 160) return null;
  const first = await findPlace(text);
  if (first.how === 'none' || first.work || !first.go) return null;
  const r = first.sure ? first : await findPlace(text, { ai: true });
  return r.sure && r.pick ? r.pick : null;
}

/**
 * Said by voice with no chat in front (a place, a pack's screen; docs/contracts/stage19.md): the same rule as a chat
 * message, without a chat. → what was opened, or null: it is the chat AI's.
 */
export async function goBySaying(text: string): Promise<GoCandidate | null> {
  const pick = await onlyAPlace(text);
  return pick && (await openTarget(pick.target)) ? pick : null;
}

/**
 * A typed message that only asks to go somewhere ("take me to my exam due tonight"): Kea goes there at once and
 * says so in one line, and no engine runs. True: done. False: it is the chat AI's (it asks for more than a place,
 * nothing fits, or more than one thing fits and the small pick didn't settle it; the AI has `take_me_to`).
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

const line = (c: GoCandidate) => `- ${c.id}: ${c.title} (${c.label || c.type}${c.hint ? `, ${c.hint}` : ''})`;

/** The chat AI's tool. It goes through the same list; the AI itself is the pick when more than one thing fits. */
export function goTool(chat: string): AssistantTool {
  return {
    name: 'take_me_to',
    title: 'Go to a place',
    effect: 'read',
    description:
      'Take the person straight to something in Kea by what they call it: a file or document, a chat, a note, a class item or exam ("my exam due tonight"), a shift or event, a saved website ("where I enroll in classes"), a workspace, a Settings page or any place in Kea. Use it whenever they ask to be taken to, shown, or to open or bring up something that already exists. Pass their own words in `to`. When more than one thing fits it answers with a short list and opens nothing: call it again with `choose` set to the id of the one they mean, or ask them which.',
    input_schema: { type: 'object', properties: { to: { type: 'string', description: 'What they asked for, in their words: "my exam due tonight", "the budget spreadsheet"' }, choose: { type: 'string', description: 'An id from the list this tool gave back' } }, required: ['to'] },
    async run({ to, choose }: { to?: string; choose?: string }) {
      const r = await findPlace(String(to || ''), { choose: choose ? String(choose) : undefined });
      if (r.how === 'none' || !r.pick) return 'Nothing Kea can open matches that. Say so, or ask what they call it.';
      if (!r.sure) return `More than one thing fits, so nothing was opened:\n${r.list.map(line).join('\n')}\nCall take_me_to again with the same \`to\` and \`choose\` set to the id of the one they mean. If you can’t tell, ask them.`;
      // (Their own words asked to go somewhere: nothing to confirm. Asked for by anything else, a file outside the
      // chat's folder or a website is confirmed first, as with every file or site the AI opens: aiGate.ts.)
      const t = r.pick.target;
      if (!looksLikeGo(said.get(chat) || '')) {
        if (t.go === 'file' && !(await allowOpen(t.path, [], [], chat))) return 'The person didn’t allow opening that file.';
        if (t.go === 'url' && !(await allowSite(t.url, 'open', chat))) return 'The person didn’t allow opening that site.';
      }
      if (!(await openTarget(t))) return `“${r.pick.title}” isn’t there any more.`;
      return `Opened ${r.pick.title} (${r.pick.label || r.pick.type}). It is in front of the person now.`;
    }
  };
}
