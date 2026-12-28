// A Markdown file keeps its lines when Kea opens and saves it (src/editors/doc/markdown.ts).
// Reproduced 2026-12-28 (switching AIs, phase c): a chat was asked to add one line to plan.md. It opened the file in
// the document editor, added the line and saved. The file's four lines ("March: …" to "June: …", one under another)
// came back as ONE line. The cause: a line break inside a paragraph is a "soft break" in Markdown, which the page
// draws as a space, so the editor never held it and the save wrote the lines joined. No words were lost, the lines
// were. The same happened inside list items and quotes, and a file with Windows line ends was saved with Unix ones.
//   node --test test/doc/markdownLines.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { markdownToHtml, jsonToMarkdown, withLineEnds } from '../../src/editors/doc/markdown.ts';

const require = createRequire(import.meta.url);
const xmldom = require('@xmldom/xmldom');

// ---------- The editor's JSON for the page markdownToHtml writes ----------
// As the browser and the editor read it: a line end in the page's text is a space (white space collapses), <br> is a
// line break (one that came from a plain line end keeps `soft`, SoftBreak in extensions.ts), and a block that holds
// text directly (a list item written tight) gets its paragraph.
const kids = (n) => Array.from(n.childNodes || []);
const MARKS = { strong: 'bold', em: 'italic', s: 'strike', code: 'code' };
function inline(el, marks = [], out = []) {
  for (const c of kids(el)) {
    if (c.nodeType === 3) {
      const text = String(c.nodeValue || '').replace(/\s+/g, ' ');
      if (text) out.push({ type: 'text', text, ...(marks.length ? { marks } : {}) });
    } else if (c.nodeType === 1) {
      const tag = c.tagName.toLowerCase();
      if (tag === 'br') out.push({ type: 'hardBreak', ...(c.getAttribute('data-soft') ? { attrs: { soft: true } } : {}) });
      else if (tag === 'a') inline(c, [...marks, { type: 'link', attrs: { href: c.getAttribute('href') } }], out);
      else inline(c, MARKS[tag] ? [...marks, { type: MARKS[tag] }] : marks, out);
    }
  }
  // (Spaces at a line's edges are not kept by the page.)
  return out
    .map((n, i) => (n.type === 'text' ? { ...n, text: n.text.replace(i === 0 || out[i - 1].type === 'hardBreak' ? /^ +/ : /^$/, '').replace(i === out.length - 1 || out[i + 1].type === 'hardBreak' ? / +$/ : /^$/, '') } : n))
    .filter((n) => n.type !== 'text' || n.text);
}
const BLOCK = /^(p|h[1-6]|ul|ol|blockquote|pre|hr|table)$/;
function blocks(el) {
  const out = [];
  const elements = kids(el).filter((c) => c.nodeType === 1);
  if (!elements.some((c) => BLOCK.test(c.tagName.toLowerCase()))) {
    const content = inline(el);
    return content.length ? [{ type: 'paragraph', content }] : [];
  }
  for (const c of elements) {
    const tag = c.tagName.toLowerCase();
    if (tag === 'p') out.push({ type: 'paragraph', content: inline(c) });
    else if (/^h[1-6]$/.test(tag)) out.push({ type: 'heading', attrs: { level: +tag[1] }, content: inline(c) });
    else if (tag === 'blockquote') out.push({ type: 'blockquote', content: blocks(c) });
    else if (tag === 'hr') out.push({ type: 'horizontalRule' });
    else if (tag === 'pre') out.push({ type: 'codeBlock', attrs: { language: '' }, content: [{ type: 'text', text: String(c.textContent || '').replace(/\n$/, '') }] });
    else if (tag === 'ul' || tag === 'ol') out.push({ type: tag === 'ul' ? 'bulletList' : 'orderedList', ...(tag === 'ol' ? { attrs: { start: Number(c.getAttribute('start')) || 1 } } : {}), content: kids(c).filter((li) => li.nodeType === 1).map((li) => ({ type: 'listItem', content: blocks(li) })) });
  }
  return out;
}
const editorJson = (html) => ({ type: 'doc', content: blocks(new xmldom.DOMParser({ onError: () => {} }).parseFromString(`<html><body>${html}</body></html>`, 'text/html').getElementsByTagName('body')[0]) });
/** A Markdown file opened in the editor and saved, nothing changed. */
const openAndSave = (text) => withLineEnds(jsonToMarkdown(editorJson(markdownToHtml(text))), text);

const PLAN = 'March: The Dispossessed\nApril: Piranesi\nMay: Kindred\nJune: Pachinko\n';

test('lines written one under another stay separate lines (the plan.md that became one line)', () => {
  assert.equal(openAndSave(PLAN), PLAN);
});

test('a line added at the end leaves the lines before it as they were', () => {
  const json = editorJson(markdownToHtml(PLAN));
  json.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'July: The Overstory' }] });
  assert.equal(jsonToMarkdown(json), `${PLAN}\nJuly: The Overstory\n`);
});

test('the same inside a list item and a quote, and beside the rest of a file', () => {
  const file = ['# Club notes', '', 'Roses are red', 'Violets are blue', '', '- one', '  still one', '- two', '', '> quoted first', '> quoted second', '', 'Name: Maya', 'Joined: 2026-01-14', ''].join('\n');
  assert.equal(openAndSave(file), file);
});

test('a Markdown line break (two spaces, then the line end) stays one, and a plain line end stays plain', () => {
  const file = 'Hard  \nbreak\nplain\n';
  assert.equal(openAndSave(file), file);
  // (A break typed in the editor has no mark: saved as Markdown's own line break, as before.)
  assert.equal(jsonToMarkdown({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }] }] }), 'a  \nb\n');
});

test('a file with Windows line ends keeps them', () => {
  const file = PLAN.replace(/\n/g, '\r\n');
  assert.equal(openAndSave(file), file);
  assert.equal(withLineEnds('a\nb\n', 'x\ny\n'), 'a\nb\n');
});

test('a heading and a table cell stay one line each when a break is inside them', () => {
  const br = { type: 'hardBreak', attrs: { soft: true } };
  const t = (text) => ({ type: 'text', text });
  assert.equal(jsonToMarkdown({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [t('Two'), br, t('lines')] }] }), '## Two lines\n');
  const cell = (...c) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: c }] });
  const table = { type: 'table', content: [{ type: 'tableRow', content: [cell(t('A')), cell(t('B'))] }, { type: 'tableRow', content: [cell(t('one'), { type: 'hardBreak' }, t('more')), cell(t('two'))] }] };
  assert.equal(jsonToMarkdown({ type: 'doc', content: [table] }), '| A | B |\n| --- | --- |\n| one more | two |\n');
});
