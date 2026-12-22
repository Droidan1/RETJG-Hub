// Bin Dump — a quantity in the PO column, or a PO in the quantity (2026-12-22, found by the BOL 7930 audit)
//
// 🔑 WHAT HAPPENED. On a tag with nothing hidden, the reader moved every value up one label: the WO text went into
// the pallet name or Sup. Ref, the quantity into PO / WO, and units came back blank. The form said NOT FOUND, the
// pallet was logged anyway, and the bins count it as no units.
//
// THE RULES THIS PINS:
//   1. The scan carries truckQtyCheck's answer, the receiver's rule and not a copy of it. `in_po` is the number in
//      PO / WO that may be the quantity.
//   2. The page asks only while the form still holds what the worker doubted (bdQtyOpen). A correct tag, a large
//      quantity beside its own PO, and a blank with no clue in the PO ask nothing.
//   3. NEVER A REFUSAL, and nothing is rewritten: the worker saves what the form sends. An installed app that is one
//      release behind sends no answer, and must still be able to log a pallet.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req } from './lib/worker-harness.mjs';
import { QUERIES } from '../cli/reporting.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const worker = await loadWorker(repo);
const { db, env } = makeEnv(repo);
db.exec(fs.readFileSync(path.join(repo, 'migration-058.sql'), 'utf8'));
db.exec(`CREATE TABLE IF NOT EXISTS lookup_log (id INTEGER PRIMARY KEY AUTOINCREMENT, manifest_id INTEGER, line_id INTEGER,
  provider TEXT, detail TEXT, credits INTEGER, ok INTEGER, status INTEGER, ms INTEGER, at TEXT)`);
applyMigrationAlters(db, repo);
env.ANTHROPIC_API_KEY = 'test-key';

let reader = {};
globalThis.fetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(reader) }] }), { status: 200 });
const api = async (action, body, query = '') => {
  const r = await worker.fetch(req(`/?action=${action}${query}`, { user: 'u-mgr1', env, ...(body ? { method: 'POST', body } : {}) }), env, ctx);
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const scan = async (tag) => { reader = tag; return api('bin-dump-scan', { image_b64: 'aGVsbG8=', media_type: 'image/jpeg' }); };

// The page's own test of whether its question still stands, run on the worker's real answers.
const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
const src = /\n  function bdQtyOpen\(q, v\) \{[\s\S]*?\n  \}\n/.exec(html);
ok(!!src, 'index.html has bdQtyOpen(q, v)');
const bdQtyOpen = src ? new Function(`${src[0]} return bdQtyOpen;`)() : () => null;
// The form holds strings; a field with no value is ''.
const form = (fields, typed = {}) => ({ ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v == null ? '' : String(v)])), ...typed });

// The tag as printed, and as the reader returned it one line up.
const TAG = { barcode: 'P-090126-700001', item_no: '50081', pallet_name: 'FG TEST GOODS', sup_ref: null, po: 'RM1 - TJX',
  units: 140, created_by_tag: 'Sam Builder', truck_no: null };
const SLIPPED = { ...TAG, sup_ref: 'RM1 - TJX', po: '140', units: null };
const SLIPPED_NAME = { ...TAG, pallet_name: 'FG TEST GOODS RM1 - TJX', po: '1', units: null };

// ── 1. The quantity is in the PO column ────────────────────────────────────
{
  const s = await scan(SLIPPED);
  eq([s.status, s.qty_check?.level, s.qty_check?.in_po], [200, 'blank', 140], '🔑 the scan says the PO may be the quantity, and which number');
  ok(/PO \/ WO reads 140, which may be the quantity/.test(s.qty_check?.why), `...in words (${s.qty_check?.why})`);
  eq([s.fields.po, s.fields.units], ['140', null], '...and nothing is moved for the person: the fields are what was read');
  ok(bdQtyOpen(s.qty_check, form(s.fields)), '🛑 the page asks');
  ok(!bdQtyOpen(s.qty_check, form(s.fields, { units: '140', po: '' })), '...until the number is moved');
  ok(!bdQtyOpen(s.qty_check, form(s.fields, { units: '140' })), '...or a quantity is typed');
  ok(!bdQtyOpen(s.qty_check, form(s.fields, { po: 'RM1 - TJX' })), '...or the PO is no longer that number');

  const one = await scan(SLIPPED_NAME);
  eq(one.qty_check?.in_po, 1, 'a quantity of 1 is the usual case');
  ok(bdQtyOpen(one.qty_check, form(one.fields)), '...and the page asks');
  const none = await scan({ ...SLIPPED, po: '0' });
  ok(bdQtyOpen(none.qty_check, form(none.fields)) && !bdQtyOpen(none.qty_check, form(none.fields, { po: '' })), 'an emptied PO is not a PO of 0');
}

// ── 2. The PO is in the quantity ───────────────────────────────────────────
{
  const s = await scan({ ...TAG, po: null, units: 14321 });
  eq([s.qty_check?.level, s.qty_check?.units], ['hold', 14321], '🔑 a large quantity with no PO is doubted');
  ok(/may be the PO \/ WO/.test(s.qty_check?.why), `...and says why (${s.qty_check?.why})`);
  ok(bdQtyOpen(s.qty_check, form(s.fields)), '🛑 the page asks');
  ok(bdQtyOpen(s.qty_check, form(s.fields, { units: '14,321' })), '...comma or not');
  ok(bdQtyOpen(s.qty_check, form(s.fields, { po: '14321' })), '🛑 filling in the PO alone does not answer it: the PO is still the quantity');
  ok(!bdQtyOpen(s.qty_check, form(s.fields, { po: '14321', units: '1' })), '...a new quantity does');
  const swapped = await scan({ ...TAG, po: '1', units: 14321 });
  ok(bdQtyOpen(swapped.qty_check, form(swapped.fields)), 'the two the wrong way round are asked about too');
}

// ── 3. Tags with nothing wrong ask nothing ─────────────────────────────────
for (const [tag, what] of [
  [TAG, 'a WO that is text'],
  [{ ...TAG, units: 1 }, 'one unit'],
  [{ ...TAG, po: '14321', units: 1100 }, '🔑 a large quantity beside its own PO'],
  [{ ...TAG, units: 1100 }, 'a large quantity beside a WO that is text'],
  [{ ...TAG, po: null }, 'a small quantity with no PO'],
  [{ ...TAG, po: null, units: null }, 'neither read: the fields already say NOT FOUND'],
  [{ ...TAG, po: '14321', units: null }, 'no quantity beside a real PO'],
]) {
  const s = await scan(tag);
  ok(s.status === 200 && 'qty_check' in s && !bdQtyOpen(s.qty_check, form(s.fields)), `${what}: no question (${JSON.stringify(s.qty_check)})`);
}
ok(!bdQtyOpen(null, form(TAG)) && !bdQtyOpen(undefined, form(TAG)), 'no answer from the worker (typed by hand, or a worker one deploy behind): no question');

// ── 4. The save: what the form holds, whatever it holds ────────────────────
{
  const asIs = await api('bin-dump-log', { store: 'BL1', ...SLIPPED });
  eq(asIs.status, 200, '🛑 a pallet logged as it is goes in: an app one release behind sends no answer');
  const fixed = await api('bin-dump-log', { store: 'BL1', ...SLIPPED_NAME, barcode: 'P-090126-700002', po: '', units: '1' });
  eq(fixed.status, 200, 'the corrected pallet goes in');
  eq(db.prepare('SELECT po, units FROM bin_dumps ORDER BY id').all(), [{ po: '140', units: null }, { po: null, units: 1 }], '...and each row is what was sent');
  const report = QUERIES.find(q => q.name === 'get_bin_dumps').shape(await api('bin-dump-list', null, '&store=BL1'), {});
  eq(report.totals.byStore.BL1, { entries: 2, units: 1 }, 'get_bin_dumps counts the quantity once it is in its own column');
}

console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
