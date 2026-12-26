// "Search inside files": looks for words in the text of documents in the user's folders.
// Reads plain-text formats directly and Office/OpenDocument files by unzipping their XML.
// Files that are only stored online (OneDrive placeholders) are skipped so a search never
// downloads anything.
const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { handleApp } = require('../../ipc/ipcGuard.cjs');

// (How a file's words are read: docText.cjs, shared with the chat's link and file cards.)
const { TEXT_EXT, ZIP_EXT, textOf } = require('./docText.cjs');

/** Candidate files under a folder that are actually on this PC (one PowerShell call per folder). */
const listCache = new Map();
function localFiles(root) {
  const hit = listCache.get(root);
  if (hit && Date.now() - hit.at < 120e3) return Promise.resolve(hit.files);
  const exts = [...TEXT_EXT, ...ZIP_EXT].map((e) => `'.${e}'`).join(',');
  // Walk folders ourselves so big tool folders (node_modules, .git…) are skipped, not scanned.
  // 0x441000 = online-only / offline attributes; 0x2 = hidden; 0x400 = reparse point (links).
  const script = [
    `$e = @(${exts}); $skip = @('node_modules','appdata','$recycle.bin','system volume information','dist','release'); $global:n = 0`,
    `function W($d, $depth) {`,
    `  if ($depth -gt 10 -or $global:n -ge 6000) { return }`,
    `  try { foreach ($f in [IO.Directory]::EnumerateFiles($d)) { if ($e -contains [IO.Path]::GetExtension($f).ToLower()) { if ((([int][IO.File]::GetAttributes($f)) -band 0x441000) -eq 0) { $f; $global:n++ } } } } catch {}`,
    `  try { foreach ($s in [IO.Directory]::EnumerateDirectories($d)) { $nm = [IO.Path]::GetFileName($s).ToLower(); $a = [int][IO.File]::GetAttributes($s); if (-not $nm.StartsWith('.') -and $skip -notcontains $nm -and ($a -band 0x402) -eq 0) { W $s ($depth + 1) } } } catch {}`,
    `}`,
    `W $args[0] 0`
  ].join('\n');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `& { ${script} } '${root.replace(/'/g, "''")}'`], { windowsHide: true, timeout: 20000, maxBuffer: 32 << 20 }, (err, out) => {
      const files = String(out || '')
        .split(/\r?\n/)
        .map((l) => l.split('|')[0])
        .filter(Boolean);
      listCache.set(root, { at: Date.now(), files });
      resolve(files);
    });
  });
}

const textCache = new Map(); // path → { mtime, text }

async function search(query, roots) {
  const q = String(query || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const words = q.split(/\s+/).filter(Boolean);
  const deadline = Date.now() + 6000;
  const results = [];
  const seen = new Set();
  for (const root of roots) {
    if (!root || !fs.existsSync(root)) continue;
    const files = process.platform === 'win32' ? await localFiles(root) : [];
    for (const file of files) {
      if (Date.now() > deadline || results.length >= 80) break;
      const key = file.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const ext = path.extname(file).slice(1).toLowerCase();
      let text = '';
      try {
        const mtime = fs.statSync(file).mtimeMs;
        const c = textCache.get(file);
        if (c && c.mtime === mtime) text = c.text;
        else {
          text = textOf(file, ext);
          if (textCache.size > 4000) textCache.clear();
          textCache.set(file, { mtime, text });
        }
      } catch {
        continue;
      }
      const lower = text.toLowerCase();
      const nameHit = words.every((w) => path.basename(file).toLowerCase().includes(w));
      if (!nameHit && !words.every((w) => lower.includes(w))) continue;
      const at = lower.indexOf(words[0]);
      const snippet = at >= 0 ? text.slice(Math.max(0, at - 60), at + 120).replace(/\s+/g, ' ').trim() : '';
      results.push({ path: file, name: path.basename(file), snippet, nameHit });
    }
  }
  return results.sort((a, b) => Number(b.nameHit) - Number(a.nameHit));
}

/**
 * The folders searched when the page names none: the person's Desktop, Documents and Downloads. A development copy
 * can be given its own (KEA_SEARCH_ROOTS, folders separated by ";"), so a harness never reads this PC's files.
 */
function defaultRoots() {
  const own = app.isPackaged ? '' : process.env.KEA_SEARCH_ROOTS || '';
  if (own) return own.split(';').map((s) => s.trim()).filter(Boolean);
  return ['desktop', 'documents', 'downloads'].map((k) => app.getPath(k));
}

function register() {
  handleApp(ipcMain, 'search:content', (_e, query, roots) => search(query, roots && roots.length ? roots : defaultRoots()));
}

module.exports = { register, defaultRoots };
