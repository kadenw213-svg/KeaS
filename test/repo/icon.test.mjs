// Kea's icon is the Wingbeat mark everywhere Windows draws it, also on a PC that had Kea before the icon changed:
// the three feathers by themselves on a clear background, nearly edge to edge (no tile), drawn at every size from
// 16 to 256 px (build/icon.ico, made from build/logo.svg by scripts/make-icon.cjs).
//
// What went wrong (found on the owner's PC, 2026-12-26): the installed Kea.exe, the window's icon and every shortcut
// file already held Wingbeat, yet the taskbar still drew the old line-drawn kea. Explorer keeps the icon it cached
// for a pinned shortcut, an update replaces Kea.exe without touching the shortcuts, and the installer's
// "associations changed" notice (SHCNE_ASSOCCHANGED) doesn't refresh a pinned shortcut: sending it by hand left the
// old icon up. SHCNE_UPDATEITEM for the pinned shortcut itself switched it to Wingbeat at once. So the installer
// sends that for Kea.exe and every Kea shortcut, on every install and update (build/installer.nsh).
//   node --test test/repo/icon.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const SKIP = new Set(['node_modules', 'dist', 'release', '.git', 'vendor']);
function* files(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else yield p;
  }
}

/** An .ico's pictures: [{ size, alpha(x, y) }] (32-bit bitmaps; the 256 px one is a PNG and is only counted). */
function icoOf(buf) {
  const out = [];
  for (let i = 0; i < buf.readUInt16LE(4); i++) {
    const o = 6 + 16 * i;
    const size = buf[o] || 256;
    const at = buf.readUInt32LE(o + 12);
    const png = buf.readUInt32BE(at) === 0x89504e47;
    out.push({ size, bits: buf.readUInt16LE(o + 6), png, alpha: png ? null : (x, y) => buf[at + 40 + ((size - 1 - y) * size + x) * 4 + 3] });
  }
  return out;
}

test('the Windows icon is the mark by itself: every size from 16 to 256, a clear background, nearly edge to edge', () => {
  const pics = icoOf(fs.readFileSync(path.join(root, 'build/icon.ico')));
  assert.deepEqual(pics.map((p) => p.size), [16, 20, 24, 32, 40, 48, 64, 128, 256]);
  assert.ok(pics.every((p) => p.bits === 32));
  for (const p of pics.filter((x) => !x.png)) {
    const n = p.size;
    // No tile: the corners and the whole outer edge on the left are clear.
    for (const [x, y] of [[0, 0], [n - 1, 0], [0, n - 1], [n - 1, n - 1], [0, n >> 1]]) assert.equal(p.alpha(x, y), 0, `${n} px: something is drawn at ${x},${y}`);
    // Nearly edge to edge: the mark spans at least 85% of the width, and is solid enough to read (not a faint blur).
    let left = n;
    let right = -1;
    let solid = 0;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const a = p.alpha(x, y);
        if (a > 40) {
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
        if (a > 200) solid++;
      }
    }
    assert.ok((right - left + 1) / n >= 0.85, `${n} px: the mark is only ${right - left + 1} px wide`);
    assert.ok(solid / (n * n) >= 0.14, `${n} px: only ${solid} solid pixels`);
  }
  // The same drawing is the source of both files, and it has no tile behind the feathers.
  const svg = read('build/logo.svg');
  assert.doesNotMatch(svg, /<rect/);
  assert.equal((svg.match(/<path /g) || []).length, 3);
});

test('one icon, the Wingbeat one, is what the app, its window, its tray and its installer use', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.build.win.icon, 'build/icon.ico');
  assert.equal(pkg.build.icon, 'build/icon.png');
  for (const f of ['build/icon.png', 'build/icon.ico']) assert.ok(pkg.build.files.includes(f), `${f} ships inside the app (the window's and the tray's icon)`);
  assert.match(read('electron/core/app/window.cjs'), /icon: path\.join\(__dirname, '\.\.', '\.\.', '\.\.', 'build', process\.platform === 'win32' \? 'icon\.ico' : 'icon\.png'\)/);
  assert.match(read('electron/core/app/background.cjs'), /'build', 'icon\.ico'/);
  // (The old line-drawn kea, as it was before the Wingbeat commit: never again under this name.)
  const sha = crypto.createHash('sha1').update(fs.readFileSync(path.join(root, 'build/icon.png'))).digest('hex');
  assert.notEqual(sha.slice(0, 12), '08dbbef1c9ab', 'build/icon.png is the old icon');
  // No second icon file that Windows could pick up instead.
  const stray = [...files(root)].filter((p) => /\.(ico|icns)$/i.test(p)).map((p) => path.relative(root, p).replace(/\\/g, '/'));
  assert.deepEqual(stray, ['build/icon.ico']);
  assert.match(read('electron/main.cjs'), /setAppUserModelId\(app\.isPackaged \? 'com\.kea\.app'/, 'the taskbar button belongs to the same app id as the shortcuts');
  assert.equal(pkg.build.appId, 'com.kea.app');
});

test('every install and update asks Explorer to draw Kea’s shortcuts again, the pinned taskbar one included', () => {
  const nsh = read('build/installer.nsh').replace(/\r\n/g, '\n');
  const install = nsh.slice(nsh.indexOf('!macro customInstall'), nsh.indexOf('!macroend', nsh.indexOf('!macro customInstall')));
  const UPDATE = "System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x1005, w ";
  for (const what of ['"$INSTDIR\\Kea.exe"', '"$newStartMenuLink"', '"$newDesktopLink"']) assert.ok(install.includes(`${UPDATE}${what}, p 0)'`), `no refresh for ${what}`);
  for (const dir of ['User Pinned\\TaskBar"', 'User Pinned\\StartMenu"']) assert.ok(new RegExp(`!insertmacro keaRefreshPinned \\w+ "\\$APPDATA\\\\Microsoft\\\\Internet Explorer\\\\Quick Launch\\\\${dir.replace(/\\/g, '\\\\')}`).test(install), `pinned shortcuts in ${dir} aren’t refreshed`);
  // The macro goes through every Kea shortcut in the folder and sends the same notice for each.
  const macro = nsh.slice(nsh.indexOf('!macro keaRefreshPinned'), nsh.indexOf('!macroend'));
  assert.match(macro, /FindFirst \$0 \$1 "\$\{DIR\}\\Kea\*\.lnk"/);
  assert.ok(macro.includes(`${UPDATE}"\${DIR}\\$1", p 0)'`));
  assert.match(macro, /FindNext \$0 \$1/);
  // (The associations notice alone, which is all there was, didn't refresh the pin: it stays, after the shortcuts.)
  assert.ok(install.indexOf('0x08000000') > install.lastIndexOf('0x2000'));
});
