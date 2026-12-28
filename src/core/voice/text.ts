// Voice typing's rules about words (docs/contracts/stage19.md), with nothing of the app in them: cleaning what the
// speech model heard, and the spoken commands ("new line", "stop listening").

const FILLERS = /\b(um+|uh+|erm+|hmm+|mm+)\b[,.]?\s*/gi;
// What Whisper writes for silence, a cough or a keyboard: never something the person said.
const NOT_SPEECH = /^(thank you( very much)?( for watching)?[.!]?|thanks for watching[.!]?|you[.!]?|bye[.!]?|\.+|\W*)$/i;

/** What was heard, tidied: no "[music]" or "(coughs)", no "um", and nothing at all for a short noise. */
export function clean(text: string, seconds: number, fillers = true): string {
  let t = String(text || '')
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (fillers) t = t.replace(FILLERS, '').trim();
  if (seconds < 2.5 && NOT_SPEECH.test(t)) return '';
  return /[a-z0-9\u00C0-\uFFFF]/i.test(t) ? t : '';
}

export type TypeCmd = { cmd: 'line' | 'para' | 'stop' };
/** While Kea types what is said: the text split around "new line", "new paragraph" and "stop listening". */
export function typingParts(text: string, commands = true): (string | TypeCmd)[] {
  if (!commands) return [text];
  const out: (string | TypeCmd)[] = [];
  const re = /\b(new paragraph|next paragraph|new line|next line|stop listening|stop voice typing)\b[.,!]?/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index).trim());
    const w = m[1].toLowerCase();
    out.push({ cmd: w.includes('paragraph') ? 'para' : w.includes('line') ? 'line' : 'stop' });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last).trim());
  return out.filter((p) => p !== '');
}
