// Which study notebook opens for a class (Notebook.tsx), kept apart from the editor so it can be tested on its own.
/** A notebook name from a class code ("CHEM 101" stays; characters a notebook name can't hold dropped). */
export const notebookNameFor = (code: string) => code.replace(/[^A-Za-z0-9 _.()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
/** A name like a class code: "BIO101", "CHEM 101", "HIST 201". */
const looksLikeCode = (n: string) => /^[A-Za-z]{2,5}\s?\d{3,4}[A-Za-z]?$/.test(n.trim());
/**
 * Which notebook opens for a class: the one last used with it, else the one named after its code. With no class
 * (`courseId` empty), the last used for all classes, else the newest. Otherwise none (the pane offers to start one).
 */
export function pickNotebook(list: { name: string }[], courseId: string, code: string, last: string) {
  const has = (n: string) => !!n && list.some((x) => x.name === n);
  const own = notebookNameFor(code).toLowerCase();
  // (Before 0.168 a class with no notebook of its own opened the newest one and remembered it as its own, so CHE1011
  // could remember "BIO1112". A remembered notebook named like another class's code is passed over.)
  const otherClass = !!courseId && !!own && looksLikeCode(last) && last.toLowerCase() !== own;
  if (has(last) && !otherClass) return last;
  const named = own ? list.find((x) => x.name.toLowerCase() === own) : undefined;
  if (named) return named.name;
  return courseId ? '' : list[0]?.name || '';
}
