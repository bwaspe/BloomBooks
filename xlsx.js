// ===========================================================================
// XLSX — read a spreadsheet, without a library.
//
// OneStem exports its three reports as .xlsx and offers no CSV, so the day
// book has to open one. An .xlsx is a ZIP of XML, and every current browser
// can already inflate a raw deflate stream natively, so this needs no
// dependency at all: ~150 lines against a third-party parser running over a
// file the shop just uploaded.
//
// That is the same judgement epx.js makes the other way round for PDFs, and
// deliberately so. A PDF needs a real typesetting engine to get text out of;
// reading four XML shapes out of a ZIP does not. Where epx.js has to load
// pdf.js it pins the hash and turns off its generated-code path, because the
// page it runs in holds the Google sign-in. Nothing here can run anything.
//
// WHAT IT DOES NOT DO, on purpose: formulas (the cached value is read, which
// is what every export carries anyway), formatting, merged cells, and ZIP64.
// A spreadsheet needing ZIP64 is over 4GB and is not a sales report, so it is
// refused by name rather than read wrongly.
//
// Cells come back as their natural value -- a number stays a number, text
// stays text -- so a caller never has to guess whether "0" meant zero or the
// string. Dates are Excel SERIALS and stay that way: xlsxSerialDate turns one
// into an ISO date, but only the caller knows which columns are dates.
// ===========================================================================

// Entities, including the numeric forms Excel writes for odd characters.
function xlsxUnescape(s) {
  return String(s).replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) ? String.fromCodePoint(n) : m;
  });
}

// ---------------------------------------------------------------------------
// The ZIP container
// ---------------------------------------------------------------------------
// Read through the central directory rather than scanning for local headers:
// a local header may declare sizes of zero and defer them to a trailing data
// descriptor, in which case there is nothing there to tell us how long the
// entry is. The central directory always carries the real figures.
function xlsxEntries(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  const u16 = o => dv.getUint16(o, true);
  const u32 = o => dv.getUint32(o, true);

  // End of central directory, searched from the back: a ZIP may carry a
  // trailing comment, so it is not simply the last 22 bytes.
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0 && i >= u8.length - 65557 - 22; i--) {
    if (u32(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('That file is not a spreadsheet (no ZIP directory found)');
  const count = u16(eocd + 10);
  let p = u32(eocd + 16);
  if (p === 0xffffffff || count === 0xffff) throw new Error('That spreadsheet uses ZIP64, which this reader does not open');

  const out = {};
  for (let i = 0; i < count; i++) {
    if (u32(p) !== 0x02014b50) throw new Error('That spreadsheet\'s directory is damaged');
    const method = u16(p + 10);
    const cSize = u32(p + 20), uSize = u32(p + 24);
    const nLen = u16(p + 28), eLen = u16(p + 30), kLen = u16(p + 32);
    const local = u32(p + 42);
    const name = new TextDecoder('utf-8').decode(u8.subarray(p + 46, p + 46 + nLen));
    // The local header's own name/extra lengths are what locate the bytes --
    // the central copy of "extra" is frequently a different length.
    if (u32(local) !== 0x04034b50) throw new Error('That spreadsheet\'s directory is damaged');
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    out[name] = { method, start, cSize, uSize, bytes: u8.subarray(start, start + cSize) };
    p += 46 + nLen + eLen + kLen;
  }
  return out;
}

async function xlsxInflate(entry) {
  if (entry.method === 0) return entry.bytes;                   // stored
  if (entry.method !== 8) throw new Error('That spreadsheet uses a compression this reader does not open');
  const ds = new DecompressionStream('deflate-raw');
  const w = ds.writable.getWriter();
  w.write(entry.bytes); w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

// ---------------------------------------------------------------------------
// The XML
// ---------------------------------------------------------------------------
// Scanned rather than parsed into a DOM. DOMParser is not in Node, and these
// suites run there; a scanner behaves identically in both, which is the whole
// point of being able to test it.

// <si> may be one <t>, or several <r> runs that must be joined -- a shared
// string split by formatting is still one string, and taking only the first
// run silently truncates a heading.
function xlsxSharedStrings(xml) {
  const out = [];
  const si = /<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g;
  let m;
  while ((m = si.exec(xml))) {
    const body = m[1] || '';
    let s = '';
    const t = /<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g;
    let n;
    while ((n = t.exec(body))) s += xlsxUnescape(n[1] || '');
    out.push(s);
  }
  return out;
}

// "BC12" -> 54. Needed because a row omits empty cells entirely, so position
// in the row says nothing about which column a value is in.
function xlsxColIndex(ref) {
  const m = /^([A-Z]+)/.exec(String(ref || '').toUpperCase());
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function xlsxSheetRows(xml, shared) {
  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g;
  let r;
  while ((r = rowRe.exec(xml))) {
    const attrs = r[1] != null ? r[1] : r[3];
    const body = r[2] || '';
    const rn = /\br="(\d+)"/.exec(attrs);
    const cells = [];
    const cRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    let c;
    while ((c = cRe.exec(body))) {
      const ca = c[1] != null ? c[1] : c[3];
      const cb = c[2] || '';
      const ref = (/\br="([A-Z]+\d+)"/.exec(ca) || [])[1];
      const type = (/\bt="([^"]+)"/.exec(ca) || [])[1] || 'n';
      let val = '';
      if (type === 'inlineStr') {
        const t = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let n;
        while ((n = t.exec(cb))) val += xlsxUnescape(n[1] || '');
      } else {
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cb);
        const raw = v ? xlsxUnescape(v[1]) : '';
        if (type === 's') val = shared[Number(raw)] != null ? shared[Number(raw)] : '';
        else if (type === 'b') val = raw === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'e' || type === 'str') val = raw;
        else if (raw === '') val = '';
        else { const n = Number(raw); val = Number.isFinite(n) ? n : raw; }
      }
      const at = ref ? xlsxColIndex(ref) : cells.length;
      if (at >= 0) { while (cells.length < at) cells.push(''); cells[at] = val; }
      else cells.push(val);
    }
    // Place the row by its own r= too: a wholly empty row is omitted from the
    // file, and without this every row after it shifts up by one.
    const at = rn ? Number(rn[1]) - 1 : rows.length;
    while (rows.length < at) rows.push([]);
    rows[at] = cells;
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Put together
// ---------------------------------------------------------------------------
async function xlsxRead(buf) {
  if (buf && buf.buffer && !(buf instanceof ArrayBuffer)) buf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const zip = xlsxEntries(buf);
  const text = async name => {
    const e = zip[name];
    if (!e) return null;
    return new TextDecoder('utf-8').decode(await xlsxInflate(e));
  };

  const wb = await text('xl/workbook.xml');
  if (!wb) throw new Error('That file is not a spreadsheet (no workbook inside)');
  const relsXml = (await text('xl/_rels/workbook.xml.rels')) || '';
  const rels = {};
  const relRe = /<Relationship\b[^>]*\/>/g;
  let m;
  while ((m = relRe.exec(relsXml))) {
    const id = (/\bId="([^"]+)"/.exec(m[0]) || [])[1];
    let target = (/\bTarget="([^"]+)"/.exec(m[0]) || [])[1];
    if (!id || !target) continue;
    target = xlsxUnescape(target);
    rels[id] = target[0] === '/' ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
  }

  const shared = xlsxSharedStrings((await text('xl/sharedStrings.xml')) || '');

  const names = [], sheets = {};
  const shRe = /<sheet\b[^>]*\/>/g;
  let s, n = 0;
  while ((s = shRe.exec(wb))) {
    n++;
    const name = xlsxUnescape((/\bname="([^"]*)"/.exec(s[0]) || [])[1] || ('Sheet' + n));
    const rid = (/\br:id="([^"]+)"/.exec(s[0]) || /\bid="([^"]+)"/.exec(s[0]) || [])[1];
    // Fall back on position only when the relationship is missing: sheetN.xml
    // is a convention, not a guarantee, and the order in workbook.xml is the
    // order the tabs appear in.
    const path = (rid && rels[rid]) || ('xl/worksheets/sheet' + n + '.xml');
    const xml = await text(path);
    names.push(name);
    sheets[name] = xml ? xlsxSheetRows(xml, shared) : [];
  }
  if (!names.length) throw new Error('That spreadsheet has no sheets');
  return { names, sheets };
}

// Excel keeps a date as days since 1899-12-30. Returned as an ISO date in no
// timezone at all: these are wall-clock dates on a sales report, and putting
// one through a Date in the browser's zone is how a sale moves to the day
// before. The fractional part is the time of day, kept apart for the same
// reason.
function xlsxSerialDate(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n)) return null;
  const days = Math.floor(n);
  const d = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
  const mins = Math.round((n - days) * 1440);
  return {
    iso: d.toISOString().slice(0, 10),
    y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(),
    hh: Math.floor(mins / 60) % 24, mm: mins % 60,
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { xlsxRead, xlsxEntries, xlsxInflate, xlsxSheetRows,
                     xlsxSharedStrings, xlsxColIndex, xlsxUnescape, xlsxSerialDate };
}
