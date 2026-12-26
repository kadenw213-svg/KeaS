// Draws Kea's app icon from build/logo.svg with Electron: the Wingbeat mark by itself on a clear background.
//   build/icon.png   1024 px: the window's icon, the tray's, the README's, and what the Mac and Linux builds use
//   build/icon.ico   16, 20, 24, 32, 40, 48, 64, 128 and 256 px, each drawn at its own size (never a big picture
//                    shrunk): what Windows shows on the taskbar, the desktop, Start and the installer
// At 32 px and under the feathers are drawn a little taller, so each stays a clear stroke and not a blur.
// Run: npx electron scripts/make-icon.cjs [--preview <file.png>]
//   --preview: also a sheet of the icon at 256, 48, 32, 24 and 16 px on a light and a dark background.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const build = path.join(__dirname, '..', 'build');
const svg = fs.readFileSync(path.join(build, 'logo.svg'), 'utf8');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const at = process.argv.indexOf('--preview');
const preview = at >= 0 ? process.argv[at + 1] : '';

const draw = `(async () => {
  const img = new Image();
  img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
  await img.decode();
  // One size, drawn at that size. Small ones: the mark a little taller (about its middle).
  const one = (n) => {
    const c = document.createElement('canvas'); c.width = c.height = n;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    const tall = n <= 16 ? 1.3 : n <= 24 ? 1.2 : n <= 32 ? 1.08 : 1;
    g.drawImage(img, 0, (n - n * tall) / 2, n, n * tall);
    return c;
  };
  const out = { png: one(1024).toDataURL('image/png'), sizes: {} };
  for (const n of ${JSON.stringify(SIZES)}) out.sizes[n] = { png: one(n).toDataURL('image/png'), rgba: Array.from(one(n).getContext('2d').getImageData(0, 0, n, n).data) };
  // The preview sheet: each size on a light and on a dark taskbar's colour.
  const show = [256, 48, 32, 24, 16];
  const p = document.createElement('canvas'); p.width = 40 + show.reduce((w, n) => w + n + 40, 0); p.height = 2 * (256 + 80);
  const g = p.getContext('2d');
  [['#F3F3F3', '#1B1B1B'], ['#202020', '#F3F3F3']].forEach(([bg, ink], row) => {
    g.fillStyle = bg; g.fillRect(0, row * (256 + 80), p.width, 256 + 80);
    let x = 40;
    for (const n of show) {
      g.drawImage(one(n), x, row * (256 + 80) + 40 + (256 - n));
      g.fillStyle = ink; g.font = '13px Segoe UI, sans-serif'; g.fillText(n + ' px', x, row * (256 + 80) + 40 + 256 + 22);
      x += n + 40;
    }
  });
  out.preview = p.toDataURL('image/png');
  return out;
})()`;

/** An .ico: 256 px as a PNG, the smaller sizes as 32-bit bitmaps (what every Windows tool reads). */
function ico(sizes) {
  const entries = Object.entries(sizes).map(([n, s]) => {
    const size = Number(n);
    if (size >= 256) return { size, data: Buffer.from(s.png.split(',')[1], 'base64') };
    const head = Buffer.alloc(40);
    head.writeUInt32LE(40, 0);
    head.writeInt32LE(size, 4);
    head.writeInt32LE(size * 2, 8); // the picture and its mask
    head.writeUInt16LE(1, 12);
    head.writeUInt16LE(32, 14);
    const px = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const from = ((size - 1 - y) * size + x) * 4; // bottom row first, as blue green red alpha
        const to = (y * size + x) * 4;
        px[to] = s.rgba[from + 2];
        px[to + 1] = s.rgba[from + 1];
        px[to + 2] = s.rgba[from];
        px[to + 3] = s.rgba[from + 3];
      }
    }
    const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size); // all zero: the alpha above decides
    return { size, data: Buffer.concat([head, px, mask]) };
  });
  const dir = Buffer.alloc(6 + 16 * entries.length);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(entries.length, 4);
  let offset = dir.length;
  entries.forEach((e, i) => {
    const o = 6 + 16 * i;
    dir[o] = e.size >= 256 ? 0 : e.size;
    dir[o + 1] = e.size >= 256 ? 0 : e.size;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(e.data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += e.data.length;
  });
  return Buffer.concat([dir, ...entries.map((e) => e.data)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('data:text/html,<html></html>');
  const r = await win.webContents.executeJavaScript(draw);
  const bytes = (url) => Buffer.from(url.split(',')[1], 'base64');
  fs.writeFileSync(path.join(build, 'icon.png'), bytes(r.png));
  fs.writeFileSync(path.join(build, 'icon.ico'), ico(r.sizes));
  if (preview) {
    fs.mkdirSync(path.dirname(path.resolve(preview)), { recursive: true });
    fs.writeFileSync(path.resolve(preview), bytes(r.preview));
  }
  app.quit();
});
