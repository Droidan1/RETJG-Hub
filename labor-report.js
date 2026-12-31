// Paylocity's "Daily Retail Labor" report (.xls) → one day's hours per store, for Labor › Hours.
//
// Loaded on demand by the page (`import('./labor-report.js')`), and imported by
// scripts/test-labor-report.mjs. A stop-gap until hours arrive from Paylocity on their own.
//
// 🛑 RUNS IN THE BROWSER, AND THE FILE STAYS THERE. The report names every employee and their
// punches. The page posts store, date and hours; nothing else in here may be sent anywhere, and
// no error message may carry a name (the page's error log is sent to the Hub).
//
// 🔑 FAIL CLOSED. Anything this does not recognise throws, in words HR can act on. Hours that
// are quietly short look like a great labor % and nobody goes looking.

export const LABOR_REPORT_MAX_BYTES = 5 * 1024 * 1024;   // a day is ~150 KB

const bad = (code, message) => Object.assign(new Error(message), { code });
const NOT_REPORT = "This isn't Paylocity's Daily Retail Labor report. Upload the .xls file the way Paylocity downloads it.";

// ── .xls → sheets of cells ──────────────────────────────────────────────────
// The file is an OLE container (512-byte sectors chained through a table, the FAT) holding one
// "Workbook" stream of [id, length, data] records. Only what these files use is read. The FAT
// index in the header covers ~6.8 MB, more than LABOR_REPORT_MAX_BYTES, so its overflow is not.
function workbookStream(u8) {
  if (u8[0] === 0x50 && u8[1] === 0x4b) {
    throw bad('xlsx', 'This is an .xlsx file. Upload the .xls file the way Paylocity downloads it, without re-saving it in Excel.');
  }
  const SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  if (SIG.some((b, i) => u8[i] !== b)) throw bad('not-report', NOT_REPORT);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const u16 = p => dv.getUint16(p, true), u32 = p => dv.getUint32(p, true);
  const size = 1 << u16(30);
  const at = s => (s + 1) * size;
  const next = s => u32(at(u32(76 + 4 * Math.floor(s / (size / 4)))) + 4 * (s % (size / 4)));
  const read = (s, len) => {
    if (len > u8.length) throw bad('unreadable', NOT_REPORT);
    const out = new Uint8Array(len);
    for (let p = 0; p < len; p += size, s = next(s)) out.set(u8.subarray(at(s), at(s) + Math.min(size, len - p)), p);
    return out;
  };
  const END = 0xfffffffe;
  for (let s = u32(48), hops = 0; s < END && hops * size < u8.length; s = next(s), hops++) {
    for (let p = at(s); p < at(s) + size; p += 128) {
      let name = '';
      for (let i = 0; i < u16(p + 64) - 2; i += 2) name += String.fromCharCode(u16(p + i));
      // Under 4096 bytes a stream lives in the "mini" area. A report never is.
      if (name === 'Workbook' && u32(p + 120) >= 4096) return read(u32(p + 116), u32(p + 120));
    }
  }
  throw bad('not-report', NOT_REPORT);
}

// → [rows], one per sheet; a row is a sparse array of string | number.
function readSheets(u8) {
  const s = workbookStream(u8);
  const dv = new DataView(s.buffer);
  const u16 = p => dv.getUint16(p, true), u32 = p => dv.getUint32(p, true);
  const chars = (p, n, wide) => {
    let t = '';
    for (let i = 0; i < n; i++) t += String.fromCharCode(wide ? u16(p + 2 * i) : dv.getUint8(p + i));
    return t;
  };
  const rk = p => {
    const v = dv.getInt32(p, true);
    let n = v >> 2;
    if (!(v & 2)) { const f = new DataView(new ArrayBuffer(8)); f.setInt32(0, v & ~3); n = f.getFloat64(0); }
    return v & 1 ? n / 100 : n;
  };
  // Strings Excel shares between cells. The list spills into CONTINUE records, and a string cut
  // in half restates its width in the first byte of the next one.
  const sharedStrings = segs => {
    const out = [];
    let k = 0, p = segs[0][0] + 8;
    const spill = () => { if (p < segs[k][1]) return false; p = segs[++k][0]; return true; };
    for (let left = u32(segs[0][0] + 4); left > 0; left--) {
      spill();
      let n = u16(p), wide = dv.getUint8(p + 2) & 1, t = '';
      const flags = dv.getUint8(p + 2); p += 3;
      let extra = 0;
      if (flags & 8) { extra += 4 * u16(p); p += 2; }
      if (flags & 4) { extra += u32(p); p += 4; }
      while (n > 0) {
        if (spill()) wide = dv.getUint8(p++) & 1;
        const fit = Math.min(n, Math.floor((segs[k][1] - p) / (wide ? 2 : 1)));
        if (fit < 1) throw bad('unreadable', NOT_REPORT);
        t += chars(p, fit, wide); p += fit * (wide ? 2 : 1); n -= fit;
      }
      while (extra > 0) { spill(); const n2 = Math.min(extra, segs[k][1] - p); p += n2; extra -= n2; }
      out.push(t);
    }
    return out;
  };

  if (u16(0) !== 0x809 || u16(4) !== 0x600) throw bad('not-report', NOT_REPORT);
  const starts = [];
  let shared = [];
  for (let p = 0, id; (id = u16(p)) !== 0x0a; p += 4 + u16(p + 2)) {
    if (id === 0x2f) throw bad('password', 'This file is password-protected. Upload the report without a password.');
    if (id === 0x85) starts.push(u32(p + 4));
    if (id === 0xfc) {
      const segs = [];
      for (let q = p; q === p || u16(q) === 0x3c; q += 4 + u16(q + 2)) segs.push([q + 4, q + 4 + u16(q + 2)]);
      shared = sharedStrings(segs);
    }
  }
  return starts.map(start => {
    const rows = [];
    const put = (r, c, v) => { (rows[r] = rows[r] || [])[c] = v; };
    for (let p = start, id; (id = u16(p)) !== 0x0a; p += 4 + u16(p + 2)) {
      const d = p + 4;
      if (id === 0x204) put(u16(d), u16(d + 2), chars(d + 9, u16(d + 6), dv.getUint8(d + 8) & 1));   // text
      else if (id === 0xfd) put(u16(d), u16(d + 2), shared[u32(d + 6)]);                              // shared text
      else if (id === 0x203) put(u16(d), u16(d + 2), dv.getFloat64(d + 6, true));                     // number
      else if (id === 0x27e) put(u16(d), u16(d + 2), rk(d + 6));                                      // short number
      else if (id === 0xbd) {                                                                         // a run of them
        for (let c = u16(d + 2), q = d + 4; q + 6 <= d + u16(p + 2); c++, q += 6) put(u16(d), c, rk(q + 2));
      }
    }
    return Array.from(rows, r => r || []);
  });
}

// ── cells → the report ──────────────────────────────────────────────────────
// Cost Center 1 names the store. Anything else ("Unknown", a warehouse, a closed store) is
// hours HR has to place.
const STORE_BY_CC = { 60401: 'BL1', 60402: 'BL2', 60404: 'BL4', 60414: 'BL14', 60416: 'BL16' };
const OPEN = new Set(Object.values(STORE_BY_CC));
const suggested = codes => codes.map(c => (/^BL\d+/.exec(c) || [])[0]).find(s => OPEN.has(s)) || null;   // BL14BC → BL14
// Already inside a store's hours, or never counted. Any other pay type is time off.
const WORKED = new Set(['Work', 'Lunch']);
// 🔑 Only PAID time off is added to a store (Brian, 2026-12-21). By name, so a code nobody has seen
// is left out and reported in `notAdded`, never quietly counted.
const PAID_OFF = new Set(['PTOM']);

const str = v => (typeof v === 'string' ? v.trim() : '');
const blank = row => !row || !row.some(v => v !== undefined && v !== '');
const near = (a, b) => Math.abs(a - b) < 0.02;
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const ymd = (m, d, y) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
const LAYOUT = () => bad('layout', "The report's layout isn't the one the Hub knows, so nothing was read. Send the file to your Hub admin.");
const num = v => { if (typeof v !== 'number' || !Number.isFinite(v)) throw LAYOUT(); return v; };

function summaryOf(rows) {
  const h = rows.findIndex(r => str(r[0]) === 'Cost Center Name');
  if (h < 0) throw LAYOUT();
  // By header name, never by position.
  const col = name => { const i = rows[h].findIndex(v => str(v) === name); if (i < 0) throw LAYOUT(); return i; };
  const cc1 = col('CC 1'), cc2 = col('CC 2'), hours = col('Hours'), type = col('Pay Type'), paid = col('Paid');
  const centers = [], pays = [];
  for (let i = h + 1; !blank(rows[i]); i++) {
    const r = rows[i];
    if (str(r[0])) centers.push({ store: STORE_BY_CC[str(r[cc1])] || null, hours: num(r[hours]), code: str(r[cc2]) });
    if (str(r[type])) pays.push({ type: str(r[type]), paid: num(r[paid]) });
  }
  if (!centers.length || !pays.length) throw LAYOUT();
  return { centers, pays };
}

// Every person's cost centers and pay types, from the store sheets.
function peopleOf(sheets) {
  const people = [];
  for (const rows of sheets) {
    const title = rows.map(r => /^Employee Timecards For Home Cost Center (\S+)/.exec(str(r[0]))).find(Boolean);
    if (!title) continue;
    let who = null;
    for (let i = 0; i < rows.length; i++) {
      const head = str(rows[i][0]);
      if (head === 'Employee Number') {
        const nameCol = rows[i].findIndex(v => str(v) === 'Name');
        who = { name: str((rows[i + 1] || [])[nameCol]), home: STORE_BY_CC[title[1]] || null, centers: [], pays: [] };
        people.push(who);
      } else if (head === 'Cost Center Summary') {
        const type = rows[i].findIndex(v => str(v) === 'Pay Type Summary'), paid = rows[i].findIndex(v => str(v) === 'Paid');
        if (!who || type < 0 || paid < 0) throw LAYOUT();
        for (i++; !blank(rows[i]) && str(rows[i][0]) !== 'Employee Number'; i++) {
          const left = rows[i].slice(0, type).filter(v => v !== undefined && v !== '');   // name, CC 1, CC 2, CC 3, hours
          if (left.length) {
            who.centers.push({ store: STORE_BY_CC[str(left[1])] || null, codes: left.map(str), hours: num(left[left.length - 1]) });
          }
          if (str(rows[i][type])) who.pays.push({ type: str(rows[i][type]), paid: num(rows[i][paid]) });
        }
        i--;
      }
    }
  }
  return people;
}

// → { date, asOf, paid, stores: {BL1: hours}, timeOff: [{name, type, store}], notAdded: [{type, people}],
//     loose: [{name, center, hours, store}] }
//   timeOff  paid time off, which the report prints at 0 hours (PTOM). HR looks the hours up in Paylocity.
//   notAdded any other time off at 0 hours (unpaid), as a count per code.
//   loose    hours outside a store. `store` is only the report's hint, and may be null.
export function readLaborReport(bytes) {
  let sheets;
  try { sheets = readSheets(bytes); }
  catch (e) { throw e && e.code ? e : bad('unreadable', NOT_REPORT); }   // ran off the end: cut short or damaged

  const last = sheets.filter(rows => rows.some(r => str(r[0]) === 'Report Summary'));
  if (last.length !== 1) throw bad('not-report', NOT_REPORT);
  const heads = last[0].map(r => str(r[0]));
  const range = heads.map(t => /^(\d{1,2})\/(\d{1,2})\/(\d{4}) - (\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t)).find(Boolean);
  const ran = heads.map(t => /^As of: (\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t)).find(Boolean);
  if (!range || !ran) throw LAYOUT();
  const date = ymd(range[1], range[2], range[3]), to = ymd(range[4], range[5], range[6]), asOf = ymd(ran[1], ran[2], ran[3]);
  if (date !== to) {
    throw bad('multi-day', `This report covers ${range[0]}. It only gives one total for all those days, so run it again for a single day.`);
  }
  if (asOf <= date) {
    throw bad('early', `This report was run on ${ran[0].slice(7)}, before that day was over, so hours are missing. Run it again the next day.`);
  }

  const { centers, pays } = summaryOf(last[0]);
  const people = peopleOf(sheets);
  const paid = sum(pays, p => p.paid);
  if (!near(sum(centers, c => c.hours), paid)) {
    throw bad('unbalanced', `The report doesn't add up: its cost centers total ${sum(centers, c => c.hours).toFixed(2)} hours and its paid hours ${paid.toFixed(2)}. Nothing was read.`);
  }

  const stores = {};
  for (const c of centers) if (c.store) stores[c.store] = (stores[c.store] || 0) + c.hours;
  const timeOff = [], notAdded = [], loose = [];
  for (const p of people) {
    for (const y of p.pays) {
      if (WORKED.has(y.type) || y.paid !== 0) continue;
      const seen = notAdded.find(n => n.type === y.type);
      if (PAID_OFF.has(y.type)) timeOff.push({ name: p.name, type: y.type, store: p.home });
      else if (seen) seen.people++;
      else notAdded.push({ type: y.type, people: 1 });
    }
    for (const c of p.centers) {
      if (!c.store && c.hours > 0) loose.push({ name: p.name, center: c.codes[0], hours: c.hours, store: suggested(c.codes) });
    }
  }
  // The summary says how much there is to place; the people have to account for all of it.
  if (!near(sum(centers.filter(c => !c.store), c => c.hours), sum(loose, l => l.hours))
      || pays.some(y => !WORKED.has(y.type) && !people.some(p => p.pays.some(q => q.type === y.type)))) {
    throw bad('unmatched', "The summary lists PTO or unassigned hours that the store sheets don't show, so nothing was read. Send the file to your Hub admin.");
  }
  return { date, asOf, paid, stores, timeOff, notAdded, loose };
}
