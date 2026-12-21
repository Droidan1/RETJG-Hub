// labor-report.js: Paylocity's Daily Retail Labor .xls → hours per store, PTO to look up, hours to place.
//
// 🛑 Every person here is invented. The real report names employees and the repo is public. To check a
// real one, pass its path; only store totals and counts are printed, and nothing is asserted from it:
//   node scripts/test-labor-report.mjs "/path/to/Daily Retail Labor.xls"
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeLaborReport, makeXls } from './lib/labor-xls.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The page imports it as a module; package.json says commonjs, so Node has to be told.
const { readLaborReport } = await import('data:text/javascript;base64,' + fs.readFileSync(path.join(repo, 'labor-report.js')).toString('base64'));

if (/\.xls$/i.test(process.argv[2] || '')) {
  const r = readLaborReport(new Uint8Array(fs.readFileSync(process.argv[2])));
  console.log({ date: r.date, asOf: r.asOf, paid: r.paid, stores: r.stores, timeOff: r.timeOff.map(t => [t.type, t.store]), loose: r.loose.map(l => [l.center, l.hours, l.store]) });
  process.exit(0);
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
const read = b => readLaborReport(new Uint8Array(b));
const refused = (b, code, m) => {
  let e = null; try { read(b); } catch (x) { e = x; }
  ok(e && e.code === code, `${m} — expected refusal "${code}", got ${e ? `"${e.code}" ${e.message}` : 'an answer'}`);
  return (e && e.message) || '';
};

const UNKNOWN = ['Unknown', 'Unknown', 'BL14BC', 'MI'];
const PEOPLE = [
  { home: 'BL1', name: 'ALPHA, ANN', work: [['BL1', 8.3]], lunch: 0.5 },
  { home: 'BL1', name: 'BRAVO, BEN', work: [], off: 'PTOM' },
  { home: 'BL1', name: 'CHARLIE, CAT', work: [['BL1', 3.1667], ['BL4', 4.25]] },        // lent to Dupont
  { home: 'BL2', name: 'DELTA, DAN', work: [['BL2', 7.25]] },
  { home: 'BL4', name: 'ECHO, EVE', work: [['BL4', 6.1334]] },
  { home: 'BL14', name: 'FOXTROT, FAY', work: [['BL14', 5.7501], [UNKNOWN, 2]], lunch: 0.5333 },
  { home: 'BL16', name: 'GOLF, GUS', work: [['BL16', 100]] },
];

// ══ 1. The report as Paylocity writes it ════════════════════════════════
{
  const r = read(makeLaborReport({ people: PEOPLE }));
  eq(r.date, '2026-12-07', 'the day it covers');
  eq(r.asOf, '2026-12-08', 'the day it was run');
  const r2 = Object.fromEntries(Object.entries(r.stores).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4]));
  eq(r2, { BL1: 11.4667, BL4: 10.3834, BL2: 7.25, BL14: 5.7501, BL16: 100 }, 'hours go to the cost center worked, not the home store');
  eq(r.timeOff, [{ name: 'BRAVO, BEN', type: 'PTOM', store: 'BL1' }], 'PTO at 0 hours is listed with its home store');
  eq(r.loose, [{ name: 'FOXTROT, FAY', center: 'Unknown', hours: 2, store: 'BL14' }], 'Unknown hours are listed, with CC 2 as the hint');
  ok(!('Unknown' in r.stores) && Math.abs(r.paid - 136.8502) < 1e-6, 'Unknown hours are in no store, and are in Paid');
}

// ══ 2. The same report re-saved by Excel ════════════════════════════════
// Text moves to a shared list that spills across records, cut mid-string. Read at many cut sizes, so
// the cut lands on every kind of boundary.
{
  const plain = JSON.stringify(read(makeLaborReport({ people: PEOPLE })));
  for (let n = 60; n < 100; n++) {
    let got = null; try { got = JSON.stringify(read(makeLaborReport({ people: PEOPLE, shared: true, sstLimit: n }))); } catch (e) { got = e.message; }
    ok(got === plain, `re-saved, text cut every ${n} bytes, reads the same`);
  }
}

// ══ 3. Days with nothing to decide, and odd ones ════════════════════════
{
  const clean = read(makeLaborReport({ people: PEOPLE.filter(p => !/BRAVO|FOXTROT/.test(p.name)) }));
  eq([clean.timeOff, clean.loose], [[], []], 'a plain day asks for nothing');
  ok(!('BL14' in clean.stores), 'a store nobody worked at is absent, not 0');

  const paidOff = read(makeLaborReport({ people: [{ home: 'BL2', name: 'HOTEL, HAL', work: [['BL2', 4]], off: 'HOL', offPaid: 8 }],
    tweak: s => { for (const sh of s) for (const c of sh) if (c[2] === 4 && (c[1] === 6 || c[1] === 13) && sh.some(x => x[0] === c[0] && x[2] === '60402')) c[2] = 12; } }));
  eq([paidOff.timeOff, paidOff.stores], [[], { BL2: 12 }], 'time off the report already pays is in the total, and not asked for');

  // Unpaid time off prints at 0 hours too, exactly like PTO. It is counted, never asked for (Brian, 2026-12-21).
  const unpaid = read(makeLaborReport({ people: [...PEOPLE, { home: 'BL2', name: 'JULIET, JO', work: [], off: 'UTO' },
    { home: 'BL4', name: 'KILO, KIM', work: [], off: 'UTO' }, { home: 'BL4', name: 'LIMA, LEE', work: [], off: 'LOA' }] }));
  eq(unpaid.timeOff.map(t => [t.name, t.type]), [['BRAVO, BEN', 'PTOM']], 'only paid time off is asked for');
  eq(unpaid.notAdded, [{ type: 'UTO', people: 2 }, { type: 'LOA', people: 1 }], 'unpaid time off is a count per code, with no names');
  eq([clean.notAdded, paidOff.notAdded], [[], []], 'and is empty when there is none');

  const closed = read(makeLaborReport({ people: [{ home: 'BL1', name: 'INDIA, IVY', work: [['BL1', 5], [['Retail-Holland', '60408', 'BL8Hol', 'MI'], 3]] }] }));
  eq(closed.loose, [{ name: 'INDIA, IVY', center: 'Retail-Holland', hours: 3, store: null }], 'a closed store is not offered as the answer');
}

// ══ 4. Refusals ═════════════════════════════════════════════════════════
{
  const edit = f => makeLaborReport({ people: PEOPLE, tweak: f });
  const last = s => s[s.length - 1];
  const cell = (sh, r, c) => sh.find(x => x[0] === r && x[1] === c);

  ok(/12\/7\/2026 - 12\/8\/2026/.test(refused(makeLaborReport({ people: PEOPLE, to: '2026-12-08', asOf: '2026-12-09' }), 'multi-day', 'two days in one report')), 'and it names the days');
  refused(makeLaborReport({ people: PEOPLE, asOf: '2026-12-07' }), 'early', 'run on the day itself');
  refused(edit(s => { cell(last(s), 9, 6)[2] += 1; }), 'unbalanced', 'stores that do not add up to Paid');
  refused(edit(s => { const r = last(s).find(c => c[2] === 'Unknown')[0]; const paid = last(s).find(c => c[1] === 8 && c[2] === 'Work')[0]; cell(last(s), r, 6)[2] += 1; cell(last(s), paid, 13)[2] += 1; }),
    'unmatched', 'more Unknown hours than the people sheets show');
  refused(edit(s => { s[0].find(c => c[2] === 'PTOM')[2] = 'Work'; }), 'unmatched', 'PTO in the summary that belongs to nobody');
  refused(edit(s => { last(s).find(c => c[2] === 'Hours')[2] = 'Hrs'; }), 'layout', 'a renamed column');
  refused(edit(s => { cell(last(s), 10, 6)[2] = '7.00'; }), 'layout', 'hours that arrive as text');
  refused(edit(s => { s.pop(); }), 'not-report', 'no Report Summary');
  refused(makeXls([[[0, 0, 'Name'], [0, 1, 'Hours']]]), 'not-report', 'some other spreadsheet');
  refused(makeLaborReport({ people: PEOPLE, password: true }), 'password', 'a password-protected file');
  refused(Buffer.from('PK\x03\x04 an xlsx'), 'xlsx', 'an .xlsx');
  refused(Buffer.from('<html><table></table></html>'), 'not-report', 'a web page');
  refused(Buffer.alloc(0), 'not-report', 'an empty file');

  // Cut short anywhere: an answer that is quietly missing people is the one outcome not allowed.
  const whole = makeLaborReport({ people: PEOPLE });
  const right = JSON.stringify(read(whole));
  let wrong = 0, loops = 0;
  for (let n = 0; n < whole.length; n += 97) {
    const t = Date.now();
    try { if (JSON.stringify(read(whole.subarray(0, n))) !== right) wrong++; } catch (e) { if (!e.code) wrong++; }
    if (Date.now() - t > 1000) loops++;
  }
  eq([wrong, loops], [0, 0], 'a file cut short is refused in words, never half read, never hangs');
}

// ══ 5. No name in any refusal: the page's error log leaves the browser ══
{
  const src = fs.readFileSync(path.join(repo, 'labor-report.js'), 'utf8');
  const messages = src.split('\n').filter(l => /\bbad\(/.test(l) && !/const bad/.test(l));
  ok(messages.length >= 8, `the refusals were found (${messages.length})`);
  ok(!messages.some(l => /\$\{[^}]*(name|who|people)/i.test(l)), 'none is built from a name');
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
