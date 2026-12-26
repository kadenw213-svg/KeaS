// A document's words without opening it in an editor: plain-text formats as they are, Office and OpenDocument files
// by unzipping their XML. Used by "Search inside files" (search.cjs) and by the chat's link and file cards
// (core/vault/linkCards.cjs). No Electron in here.
'use strict';
const fs = require('fs');
const zlib = require('zlib');

const TEXT_EXT = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'html', 'htm', 'xml', 'log', 'rtf', 'yaml', 'yml', 'ini']);
const ZIP_EXT = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp']);
const MAX_BYTES = 30 * 1024 * 1024;

/** Minimal zip reader: returns the inflated contents of entries whose names match. */
function zipEntries(buf, match) {
  const out = [];
  // End of central directory record.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!match(name)) continue;
    const lnl = buf.readUInt16LE(local + 26);
    const lel = buf.readUInt16LE(local + 28);
    const start = local + 30 + lnl + lel;
    const data = buf.subarray(start, start + csize);
    try {
      out.push(method === 0 ? data.toString('utf8') : zlib.inflateRawSync(data).toString('utf8'));
    } catch {}
  }
  return out;
}

/** Whether Kea can get words out of a file of this type. */
const readable = (ext) => TEXT_EXT.has(ext) || ZIP_EXT.has(ext);

/** The words in a file's bytes, by its extension ('' for a type this can't read). */
function textOfBuffer(buf, ext) {
  if (TEXT_EXT.has(ext)) {
    const s = buf.toString('utf8');
    return ext === 'html' || ext === 'htm' || ext === 'xml' ? s.replace(/<[^>]+>/g, ' ') : ext === 'rtf' ? s.replace(/\\[a-z]+-?\d* ?|[{}]/gi, ' ') : s;
  }
  if (!ZIP_EXT.has(ext)) return '';
  const want =
    ext === 'docx'
      ? (n) => n === 'word/document.xml' || /^word\/(header|footer|footnotes)\d*\.xml$/.test(n)
      : ext === 'xlsx'
        ? (n) => n === 'xl/sharedStrings.xml'
        : ext === 'pptx'
          ? (n) => /^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/.test(n)
          : (n) => n === 'content.xml';
  return zipEntries(buf, want)
    .join(' ')
    .replace(/<\/(w:p|a:p|text:p|si)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** The words in a file on this PC ('' when it is too big or a type this can't read). */
function textOf(file, ext) {
  const st = fs.statSync(file);
  if (st.size > MAX_BYTES) return '';
  return textOfBuffer(fs.readFileSync(file), ext);
}

module.exports = { TEXT_EXT, ZIP_EXT, MAX_BYTES, readable, textOf, textOfBuffer };
