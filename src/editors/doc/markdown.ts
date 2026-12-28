// Markdown files in the document editor: read into HTML with markdown-it, written back from the editor's JSON. What
// Markdown can hold (headings, bold, italic, strike, code, links, lists and checklists, quotes, code blocks, rules,
// images, tables) round-trips; what it can't (colors, fonts, alignment) is dropped on save, like any Markdown editor.
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });
// A line break inside a paragraph (the next line written straight under it: "March: one" / "April: two") is kept as
// the person wrote it. Markdown calls it a soft break and a browser draws it as a space, so an editor that reads the
// page forgets it and saves the lines joined into one (reproduced 2026-12-28: a four-line plan.md came back as one
// line after a chat added a fifth). It is read as a line break that remembers it was a plain one (SoftBreak in
// extensions.ts), and written back as a plain line end.
md.renderer.rules.softbreak = () => '<br data-soft="1">';

// Text colour and highlights (Kea 0.127, the notebook and .md files): Markdown has none, so they're saved as two small
// inline tags, <span style="color:#hex"> and <mark data-color="#hex">, with a plain hex colour only. Raw HTML stays off
// for everything else: these two are swapped for private characters before markdown-it reads the text and turned back
// into tags after, so nothing else written as HTML in a file can get through.
const HEX = '#[0-9a-fA-F]{3,8}';
const OPEN_C = '\uE000', OPEN_H = '\uE001', END = '\uE002', CLOSE_C = '\uE003', CLOSE_H = '\uE004';
function hideColours(text: string) {
  return text
    .replace(new RegExp(`<span style="color: ?(${HEX});?">`, 'g'), (_m, c) => `${OPEN_C}${c}${END}`)
    .replace(/<\/span>/g, CLOSE_C)
    .replace(new RegExp(`<mark data-color="(${HEX})">`, 'g'), (_m, c) => `${OPEN_H}${c}${END}`)
    .replace(/<\/mark>/g, CLOSE_H);
}
function showColours(html: string) {
  return html
    .replace(new RegExp(`${OPEN_C}(${HEX})${END}`, 'g'), '<span style="color: $1">')
    .replace(new RegExp(`${OPEN_H}(${HEX})${END}`, 'g'), '<mark data-color="$1">')
    .replace(new RegExp(CLOSE_C, 'g'), '</span>')
    .replace(new RegExp(CLOSE_H, 'g'), '</mark>');
}

export function markdownToHtml(text: string): string {
  // GitHub checklists ("- [ ] task") become the editor's task list.
  return showColours(md.render(hideColours(text)))
    .replace(/<ul>\s*(?=<li>\s*(?:<p>)?\[[ xX]\])/g, '<ul data-type="taskList">')
    .replace(/<li>(\s*(?:<p>)?)\[([ xX])\]\s*/g, (_m, p, x) => `<li data-type="taskItem" data-checked="${x.trim() ? 'true' : 'false'}">${p}`);
}

/** A colour as #hex (the browser hands colours back as rgb(…)), or null for anything else. */
function hexOf(c: unknown): string | null {
  if (typeof c !== 'string') return null;
  if (/^#[0-9a-f]{3,8}$/i.test(c.trim())) return c.trim();
  const m = c.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return null;
  return `#${[m[1], m[2], m[3]].map((v) => Math.min(255, Number(v)).toString(16).padStart(2, '0')).join('')}`;
}

type Node = { type: string; attrs?: Record<string, any>; content?: Node[]; text?: string; marks?: { type: string; attrs?: Record<string, any> }[] };

const escape = (s: string) => s.replace(/([\\`*_[\]#<>]|^[-+]|^\d+\.)/gm, '\\$1');

/** Text for a place Markdown gives one line only (a heading, a table cell): its line breaks become spaces. */
const oneLine = (s: string) => s.replace(/ *\n */g, ' ');

function inline(nodes: Node[] = []): string {
  return nodes
    .map((n) => {
      if (n.type === 'hardBreak') return n.attrs?.soft ? '\n' : '  \n';
      if (n.type === 'image') return `![${n.attrs?.alt || ''}](${n.attrs?.src || ''})`;
      if (n.type !== 'text') return inline(n.content);
      const marks = n.marks || [];
      const has = (t: string) => marks.some((m) => m.type === t);
      if (has('code')) return `\`${n.text}\``;
      let t = escape(n.text || '');
      // Markers hug the words: spaces at the edges go outside them.
      const lead = t.match(/^\s*/)![0];
      const trail = t.match(/\s*$/)![0];
      t = t.trim();
      if (!t) return lead + trail;
      // (Colour and highlight inside the other marks, so **bold** still reads as bold around them.)
      const colour = hexOf(marks.find((m) => m.type === 'textStyle')?.attrs?.color);
      if (colour) t = `<span style="color: ${colour}">${t}</span>`;
      const hl = hexOf(marks.find((m) => m.type === 'highlight')?.attrs?.color);
      if (hl) t = `<mark data-color="${hl}">${t}</mark>`;
      if (has('strike')) t = `~~${t}~~`;
      if (has('italic')) t = `*${t}*`;
      if (has('bold')) t = `**${t}**`;
      const link = marks.find((m) => m.type === 'link');
      if (link) t = `[${t}](${link.attrs?.href || ''})`;
      return lead + t + trail;
    })
    .join('');
}

function block(n: Node, indent = ''): string {
  const kids = n.content || [];
  switch (n.type) {
    case 'heading':
      // (A heading is one line in Markdown: a break inside it is a space.)
      return `${'#'.repeat(Math.min(6, n.attrs?.level || 1))} ${oneLine(inline(kids))}`;
    case 'paragraph':
      return indent + inline(kids);
    case 'blockquote':
      return blocks(kids)
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n');
    case 'codeBlock':
      return `\`\`\`${n.attrs?.language || ''}\n${kids.map((k) => k.text || '').join('')}\n\`\`\``;
    case 'horizontalRule':
      return '---';
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return kids
        .map((li, i) => {
          const mark = n.type === 'orderedList' ? `${(n.attrs?.start || 1) + i}.` : '-';
          const box = n.type === 'taskList' ? (li.attrs?.checked ? '[x] ' : '[ ] ') : '';
          const pad = ' '.repeat(mark.length + 1);
          const inner = (li.content || []).map((c) => block(c)).join('\n');
          return inner
            .split('\n')
            .map((l, k) => (k === 0 ? `${mark} ${box}${l}` : l ? pad + l : l))
            .join('\n');
        })
        .join('\n');
    case 'table': {
      const rows = kids.map((r) => (r.content || []).map((c) => oneLine((c.content || []).map((p) => inline(p.content)).join(' ')).replace(/\|/g, '\\|')));
      if (!rows.length) return '';
      const width = Math.max(...rows.map((r) => r.length));
      const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] || '').join(' | ')} |`;
      return [line(rows[0]), `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
    }
    case 'image':
      return inline([n]);
    default:
      return kids.length ? blocks(kids) : inline([n]);
  }
}

const blocks = (nodes: Node[]) => nodes.map((n) => block(n)).join('\n\n');

export function jsonToMarkdown(doc: Node): string {
  return blocks(doc.content || []).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** Markdown to save, with the line ends of the file as it was opened: one written with Windows line ends keeps them. */
export function withLineEnds(markdown: string, opened: string): string {
  return opened.includes('\r\n') ? markdown.replace(/\r?\n/g, '\r\n') : markdown;
}
