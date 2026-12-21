// Writes an .xls shaped like Paylocity's "Daily Retail Labor" report, with INVENTED people.
//
// 🛑 The real report names employees and this repo is public: never commit one, not even trimmed.
// The layout below (header rows, column positions, 0-hour PTOM rows, an "Unknown" cost center) was
// copied from a real one on 2026-12-21; scripts/test-labor-report.mjs says how to check a real file.

const utf16 = t => Buffer.from(t, 'utf16le');
const rec = (id, ...parts) => {
  const d = Buffer.concat(parts), h = Buffer.alloc(4);
  h.writeUInt16LE(id, 0); h.writeUInt16LE(d.length, 2);
  return Buffer.concat([h, d]);
};
const u16 = (...n) => { const b = Buffer.alloc(2 * n.length); n.forEach((v, i) => b.writeUInt16LE(v, 2 * i)); return b; };
const u32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32LE(v >>> 0, 4 * i)); return b; };
const f64 = n => { const b = Buffer.alloc(8); b.writeDoubleLE(n); return b; };
// A short number is hundredths, a whole number, or the top half of a double: 50 and up use the last.
const rkOf = n => (!Number.isInteger(n) ? (Math.round(n * 100) << 2) | 3 : Math.abs(n) < 50 ? (n << 2) | 2 : f64(n).readInt32LE(4) & ~3);

// The shared-string list, cut every `limit` bytes the way Excel cuts it: anywhere between two
// characters, the rest of the string naming its own width, which may differ, in the next record's first byte.
function sst(list, limit) {
  const out = [];
  let id = 0xfc, cur = Buffer.concat([u32(list.length, list.length)]);
  const flush = () => { out.push(rec(id, cur)); id = 0x3c; cur = Buffer.alloc(0); };
  list.forEach((t, i) => {
    let wide = i % 2;                                   // both widths, and rich text on every third
    const runs = i % 3 === 0 ? 2 : 0;
    const head = Buffer.concat([u16(t.length), Buffer.from([wide | (runs ? 8 : 0)]), ...(runs ? [u16(runs)] : [])]);
    if (cur.length + head.length > limit) flush();
    cur = Buffer.concat([cur, head]);
    for (const ch of t) {
      const enc = () => (wide ? utf16(ch) : Buffer.from(ch, 'latin1'));
      if (cur.length + enc().length > limit) { flush(); wide = 1 - wide; cur = Buffer.from([wide]); }
      cur = Buffer.concat([cur, enc()]);
    }
    if (runs) { if (cur.length + 4 * runs > limit) flush(); cur = Buffer.concat([cur, Buffer.alloc(4 * runs)]); }
  });
  flush();
  return Buffer.concat(out);
}

// sheets: [[ [row, col, value], … ]]. `shared` writes text the way Excel re-saves it, not Paylocity's way.
export function makeXls(sheets, { shared = false, sstLimit = 8224, password = false } = {}) {
  const strings = [], index = new Map();
  const shareOf = t => { if (!index.has(t)) { index.set(t, strings.length); strings.push(t); } return index.get(t); };
  const bodies = sheets.map(cells => {
    const out = [rec(0x809, u16(0x600, 0x10, 0, 0), u32(0, 0))];
    const byRow = new Map();
    for (const [r, c, v] of cells) { if (!byRow.has(r)) byRow.set(r, []); byRow.get(r).push([c, v]); }
    for (const [r, list] of [...byRow].sort((a, b) => a[0] - b[0])) {
      list.sort((a, b) => a[0] - b[0]);
      for (let i = 0; i < list.length; i++) {
        const [c, v] = list[i];
        if (typeof v === 'string') {
          out.push(shared ? rec(0xfd, u16(r, c, 0), u32(shareOf(v))) : rec(0x204, u16(r, c, 0, v.length), Buffer.from([1]), utf16(v)));
          continue;
        }
        const short = n => typeof n === 'number' && Math.abs(n * 100 - Math.round(n * 100)) < 1e-9;
        let j = i;
        while (short(v) && j + 1 < list.length && list[j + 1][0] === list[j][0] + 1 && short(list[j + 1][1])) j++;
        if (j > i) {                                                                    // a run: MULRK
          out.push(rec(0xbd, u16(r, c), ...list.slice(i, j + 1).map(([, n]) => Buffer.concat([u16(0), u32(rkOf(n))])), u16(list[j][0])));
          i = j;
        } else out.push(short(v) ? rec(0x27e, u16(r, c, 0), u32(rkOf(v))) : rec(0x203, u16(r, c, 0), f64(v)));
      }
    }
    out.push(rec(0x0a));
    return Buffer.concat(out);
  });
  const globals = starts => Buffer.concat([
    rec(0x809, u16(0x600, 0x05, 0, 0), u32(0, 0)),
    ...(password ? [rec(0x2f, u16(0, 0, 0))] : []),
    ...bodies.map((_, i) => { const n = `Sheet${i + 1}`; return rec(0x85, u32(starts[i]), u16(0), Buffer.from([n.length, 0]), Buffer.from(n, 'latin1')); }),
    ...(strings.length ? [sst(strings, sstLimit)] : []),
    rec(0x0a),
  ]);
  const base = globals(bodies.map(() => 0)).length;
  let at = base;
  const book = Buffer.concat([globals(bodies.map(b => { const s = at; at += b.length; return s; })), ...bodies]);

  // The container: header, FAT, directory, then the stream, in 512-byte sectors.
  const SEC = 512, pad = b => Buffer.concat([b, Buffer.alloc((SEC - (b.length % SEC)) % SEC)]);
  const stream = pad(book.length < 4096 ? Buffer.concat([book, Buffer.alloc(4096 - book.length)]) : book);
  const nStream = stream.length / SEC;
  let nFat = 1; while (nFat * 128 < nFat + 1 + nStream) nFat++;
  const FREE = 0xffffffff, END = 0xfffffffe;
  const fat = new Array(nFat * 128).fill(FREE);
  for (let i = 0; i < nFat; i++) fat[i] = 0xfffffffd;
  fat[nFat] = END;
  // The stream's sectors are laid out BACKWARDS, so a reader that ignores the chain reads garbage.
  const sector = i => nFat + 1 + (nStream - 1 - i);
  for (let i = 0; i < nStream; i++) fat[sector(i)] = i + 1 < nStream ? sector(i + 1) : END;
  const scattered = Buffer.alloc(stream.length);
  for (let i = 0; i < nStream; i++) stream.copy(scattered, (sector(i) - nFat - 1) * SEC, i * SEC, (i + 1) * SEC);
  const entry = (name, type, start, size, child) => {
    const e = Buffer.alloc(128);
    utf16(name + '\0').copy(e); e.writeUInt16LE(name ? 2 * name.length + 2 : 0, 64); e[66] = type; e[67] = 1;
    e.writeInt32LE(-1, 68); e.writeInt32LE(-1, 72); e.writeInt32LE(child, 76); e.writeUInt32LE(start, 116); e.writeUInt32LE(size, 120);
    return e;
  };
  const dir = Buffer.concat([entry('Root Entry', 5, END, 0, 1), entry('Workbook', 2, sector(0), Math.max(book.length, 4096), -1),
    entry('', 0, 0, 0, -1), entry('', 0, 0, 0, -1)]);
  const head = Buffer.alloc(SEC);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(head);
  u16(0x3e, 3, 0xfffe, 9, 6).copy(head, 24);
  u32(nFat, nFat, 0, 4096, END, 0, END, 0).copy(head, 44);
  u32(...Array.from({ length: 109 }, (_, i) => (i < nFat ? i : FREE))).copy(head, 76);
  return Buffer.concat([head, u32(...fat), dir, scattered]);
}

export const CENTERS = {
  BL1: ['Retail-Coliseum', '60401', 'BL1Col', 'IN'], BL2: ['Retail-Southbend', '60402', 'BL2Sou', 'IN'],
  BL4: ['Retail-Dupont', '60404', 'BL4DUP', 'IN'], BL14: ['Retail- Battle Creek', '60414', 'BL14BC', 'MI'],
  BL16: ['Retail-Indy East', '60416', 'BL16INDY', 'IN'],
};
const slash = d => { const [y, m, n] = d.split('-'); return `${+m}/${+n}/${y}`; };

// people: [{ home:'BL1', name, work:[[store | [name, cc1, cc2, cc3], hours], …], lunch?, off?: 'PTOM', offPaid? }]
// `tweak(sheets)` edits the cells before they are written, for the reports that must be refused.
export function makeLaborReport({ date = '2026-12-07', to = date, asOf = '2026-12-08', people, tweak, ...opts }) {
  const top = (title, col) => [[0, 0, 'JAY GROUP LTD'], [1, 0, `${slash(date)} - ${slash(to)}`], [2, col, 'Employee Time Cards by Cost Center'],
    [3, 0, `As of: ${slash(asOf)} 1:06:07 PM`], [7, 0, title]];
  const center = c => (Array.isArray(c) ? c : CENTERS[c]);
  const totals = list => {
    const hours = new Map(), pays = new Map();
    for (const p of list) {
      for (const [c, h] of p.work || []) { const k = center(c).join('|'); hours.set(k, (hours.get(k) || 0) + h); }
      const add = (t, paid, unpaid) => { const x = pays.get(t) || [0, 0]; pays.set(t, [x[0] + paid, x[1] + unpaid]); };
      if ((p.work || []).length) add('Work', p.work.reduce((n, w) => n + w[1], 0), 0);
      if (p.lunch) add('Lunch', 0, p.lunch);
      if (p.off) add(p.off, p.offPaid || 0, 0);
    }
    return { hours: [...hours].map(([k, h]) => [k.split('|'), h]), pays: [...pays].sort((a, b) => (a[0] < b[0] ? -1 : 1)) };
  };
  const summary = (title, list) => {
    const cells = [...top(title, 4), [7, 8, 'Pay Type Summary']];
    [[0, 'Cost Center Name'], [1, 'CC 1'], [2, 'CC 2'], [5, 'CC 3'], [6, 'Hours'], [8, 'Pay Type'], [9, 'Reg'], [10, 'OT1'], [12, 'OT2'], [13, 'Paid'], [14, 'Unpaid']]
      .forEach(([c, v]) => cells.push([8, c, v]));
    const t = totals(list);
    t.hours.forEach(([[n, a, b, c], h], i) => cells.push([9 + i, 0, n], [9 + i, 1, a], [9 + i, 2, b], [9 + i, 5, c], [9 + i, 6, h]));
    t.pays.forEach(([n, [paid, unpaid]], i) => cells.push([9 + i, 8, n], [9 + i, 9, paid], [9 + i, 10, 0], [9 + i, 12, 0], [9 + i, 13, paid], [9 + i, 14, unpaid]));
    return cells;
  };
  const sheets = [];
  for (const home of Object.keys(CENTERS)) {
    const list = people.filter(p => p.home === home);
    if (!list.length) continue;
    const [name, cc1] = CENTERS[home];
    const cells = top(`Employee Timecards For Home Cost Center ${cc1} - ${name}`, 10);
    let r = 9;
    list.forEach((p, n) => {
      cells.push([r, 0, 'Employee Number'], [r, 3, 'Name'], [r + 1, 0, String(9000 + n)], [r + 1, 3, p.name], [r + 2, 24, 'Total']);
      [[0, 'Code'], [1, 'Date'], [17, 'Hours'], [18, 'Reg'], [24, 'Paid'], [26, 'Unpaid']].forEach(([c, v]) => cells.push([r + 3, c, v]));
      const t = totals([p]);
      cells.push([r + 4, 17, 'Totals'], [r + 4, 18, t.pays.reduce((x, y) => x + y[1][0], 0)]);
      cells.push([r + 7, 0, 'Cost Center Summary'], [r + 7, 16, 'Pay Type Summary'], [r + 7, 23, 'Paid'], [r + 7, 25, 'Unpaid']);
      const centers = t.hours.length ? t.hours : [[CENTERS[home], 0]];     // time off still prints the home store, at 0
      centers.forEach(([[n1, a, b, c], h], i) => cells.push([r + 8 + i, 0, n1], [r + 8 + i, 4, a], [r + 8 + i, 6, b], [r + 8 + i, 11, c], [r + 8 + i, 13, h]));
      t.pays.forEach(([n1, [paid, unpaid]], i) => cells.push([r + 8 + i, 16, n1], [r + 8 + i, 18, paid], [r + 8 + i, 19, 0], [r + 8 + i, 22, 0], [r + 8 + i, 23, paid], [r + 8 + i, 25, unpaid]));
      r += 9 + Math.max(centers.length, t.pays.length);
    });
    sheets.push(cells, summary(`Summary for Home Cost Center ${cc1} - ${name}`, list));
  }
  sheets.push(summary('Report Summary', people));
  if (tweak) tweak(sheets);
  return makeXls(sheets, opts);
}
