// What Kea's AI may reach without asking (Kea 0.116.3, from the security audit), and files it reads or changes
// opening quietly instead of splitting the screen.
// Run: node --test test/security/aiGate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// insideAllowed, as written in src/lib/aiGate.ts (kept in step by the source check below).
const norm = (p) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
function insideAllowed(p0, roots, files = [], open = []) {
  const p = norm(p0);
  if (!p || p.split('\\').includes('..')) return false;
  if (open.some((o) => norm(o) === p) || files.some((f) => norm(f) === p)) return true;
  return roots.filter(Boolean).some((r) => p.startsWith(`${norm(r)}\\`));
}

test('after reading text from outside, the AI opens only its folder, its linked files or open files without asking', () => {
  const folder = 'C:\\Users\\me\\Kea\\Context folders\\YMCA';
  assert.equal(insideAllowed(`${folder}\\Availability.xlsx`, [folder]), true);
  assert.equal(insideAllowed(`${folder}\\Week 3\\notes.md`, [folder]), true);
  assert.equal(insideAllowed('C:\\Users\\me\\.ssh\\id_ed25519', [folder]), false, 'anything else is asked about');
  assert.equal(insideAllowed(`${folder}\\..\\..\\secret.txt`, [folder]), false, 'no climbing out');
  assert.equal(insideAllowed(`${folder}-evil\\x.txt`, [folder]), false, 'a sibling folder with the same start is not inside');
  assert.equal(insideAllowed('D:\\Linked\\roster.xlsx', [folder], ['D:\\Linked\\roster.xlsx']), true, 'a linked file');
  assert.equal(insideAllowed('C:\\x\\open.docx', [], [], ['C:/x/open.docx']), true, 'already open');
  assert.equal(insideAllowed('C:\\x\\a.docx', ['']), false, 'no folder: nothing by default');
  const src = read('src/lib/aiGate.ts');
  assert.ok(src.includes("p.split('\\\\').includes('..')") && src.includes('startsWith(`${norm(r)}\\\\`)'), 'the test mirrors aiGate.ts');
});

test('every AI path to a file or a website goes through the gate', () => {
  // (open_file and read_file: the chat's folder and the places a bare name is looked for, with the chat, so the gate
  // can tell a run that has read outside text.)
  assert.equal(read('src/lib/fileTools.ts').match(/await allowOpen\(path, \[p\?\.dir \|\| '', \.\.\.\(await placesOf\(\)\)\], \(p\?\.refs \|\| \[\]\)\.map\(\(r\) => r\.path\), chatId\)/g)?.length, 2);
  assert.match(read('src/core/tools/families.ts'), /await allowOpen\(String\(path\), \[\]\)/);
  const tools = read('src/lib/editorTools.ts');
  assert.match(tools, /allowSite\(src, 'check', ctx\?\.chat\)/, 'verify_source goes through the gate before contacting a site');
  assert.match(tools, /allowSite\(String\(url\), 'open', ctx\?\.chat\)/, 'class_open goes through the gate before opening a site');
});

test('a question only in a run that has read text from outside; a run Kea can’t tell about is asked as before', () => {
  // (Owner, 2026-12-26: Kea just works. Nothing but the person's own request can have asked for a file or a site in
  // a run that read no web page, email or comment. The record of what a run read is the main process's.)
  const src = read('src/lib/aiGate.ts');
  assert.match(src, /async function readOutside\(chat\?: string\): Promise<boolean> \{\s*if \(!chat\) return true;\s*try \{\s*return \(await api\.tools\.outside\(chat\)\) !== false;\s*\} catch \{\s*return true;/);
  assert.match(src, /if \(insideAllowed\(path, roots, files, open\) \|\| allowedPaths\.has\(norm\(path\)\)\) return true;\s*if \(!\(await readOutside\(chat\)\)\) return true;\s*const name/);
  assert.match(src, /if \(allowedHosts\.has\(host\)\) return true;\s*if \(!\(await readOutside\(chat\)\)\) return true;\s*const choice/);
  assert.match(read('electron/core/tools/index.cjs'), /handleApp\(ipcMain, 'tools:outside', \(_e, chat\) => gate\.outsideRead\(String\(chat \|\| ''\)\)\.length > 0\)/);
});

test('reading or changing a file never rearranges the screen unless the person asked to see it', () => {
  const ws = read('src/lib/fileTools.ts');
  assert.match(ws, /if \(show === true\) \{\s*if \(tab\.background\) useTabs\.getState\(\)\.reveal\(tab\.id, false\);\s*showBeside\(chatId, tab\.id, was\);\s*lastFile\.set\(chatId, tab\.id\);\s*\} else stayPut\(was\);/);
  // (Kea 0.137: and it loads in the background, no tab in the bar, unless the person asked to see it.)
  assert.match(ws, /openPaths\(\[path\], \{ background: show !== true \}\)/);
  assert.match(ws, /To only read a file, use read_file instead \(it opens nothing\)/);
});

test('the Drive picker answers only its own page, and redirects are checked too', () => {
  const p = read('electron/core/connect/drivePicker.cjs');
  assert.match(p, /u\.pathname\.startsWith\(new URL\(PAGE\)\.pathname\)/);
  assert.match(p, /'will-redirect'/);
});
