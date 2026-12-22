// The ATS page's worker half (migration-117): ?action=ats, ats-item-save, ats-refresh and the every-15-minutes sync.
//
// WHAT THIS PROTECTS.
//   - Admins and superusers only, by session: not a manager, an executive, staff, a signed-out caller, or the
//     public X-Snapshot-Secret bypass.
//   - The numbers are the NEWEST finished export's, found by column NAME (the real file puts QtyAvailable before
//     ProductID), per warehouse. A warehouse the file does not cover is null, never 0.
//   - A bad, much smaller or refused fetch never replaces the last good numbers, and says so.
//   - Every Sellercloud call is a GET. Reserved is all pages or nothing.
//   - A saved section survives the next export; an item nobody sorted is Unassigned (section null).
//   - SAP's committed numbers are only replaced by a WHOLE table: not one being refilled, not one that lost rows, not an
//     error. SAP being down never fails a check for a new export, and the export failing never stops SAP's.
// Item names here are made up: this repo is public.
import path from 'node:path';
import zlib from 'node:zlib';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, blockNetwork, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}, expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const worker = await loadWorker(repo);
blockNetwork();
const { db, env } = makeEnv(repo);
env.SELLERCLOUD_USERNAME = 'u'; env.SELLERCLOUD_PASSWORD = 'pw-not-real';

// ── a small xlsx ─────────────────────────────────────────────────────────────
function xlsx(rows) {
  const cell = (r, c, v) => `<c r="${String.fromCharCode(65 + c)}${r}"${typeof v === 'number' ? '' : ' t="inlineStr"'}>${typeof v === 'number' ? `<v>${v}</v>` : `<is><t>${v}</t></is>`}</c>`;
  const xml = `<worksheet><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, c) => v === null ? `<c r="${String.fromCharCode(65 + c)}${i + 1}"/>` : cell(i + 1, c, v)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const name = Buffer.from('xl/worksheets/sheet1.xml'), raw = Buffer.from(xml), comp = zlib.deflateRawSync(raw);
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26);
  const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(name.length, 28);
  const eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(1, 8); eo.writeUInt16LE(1, 10); eo.writeUInt32LE(46 + name.length, 12); eo.writeUInt32LE(30 + name.length + comp.length, 16);
  return Buffer.concat([lh, name, comp, ch, name, eo]).toString('base64');
}
// The real file's column order: quantity BEFORE product id.
const HEAD = ['WarehouseName', 'RegionName', 'BinName', 'LastUpdatedOn', 'QtyAvailable', 'ProductID', 'ProductName', 'IsPrimary', 'UnitCapacity', 'LastUpdatedBy', 'LocationType'];
const row = (wh, bin, qty, id, name, when = '12/18/2026 1:05 PM') => [wh, 'Room 2', bin, when, qty, id, name, 1, 50, null, 'Known'];
const FULL = [HEAD, row('RM1-Wholesale', '1A1', 100, '9001', 'BLUE WIDGETS'), row('RM1-Wholesale', '1A2', 25, '9001', 'BLUE WIDGETS', 46372.5), row('RM1-Wholesale', '1A3', 7, '9002', 'RED WIDGETS'),
  row('RM1-Wholesale', '1A4', 40, '9003', 'NEW GADGETS'), row('AD1', 'AD_2', 9, '9002', 'RED WIDGETS'), row('RM1-Wholesale', '1A5', 1, '9004', 'GREEN WIDGETS')];
const files = { 501: xlsx(FULL) };
const job = (ID, o = {}) => ({ ID, QueuedJobType: 616, QueuedJobStatus: 3, CompanyID: '168', OutputFile: ID + '.xlsx', CompletedOn: '2026-12-21T07:15:00.4', SubmittedBy: 'secret-person@example.com', ...o });
let jobs = [job(501)], calls = [], refuse = false, inventoryShort = false;
const INV = { 114: [{ ID: '9001', ProductName: 'BLUE WIDGETS', PhysicalQty: 300, ReservedQty: 30 }, { ID: '9002', ProductName: 'RED WIDGETS', PhysicalQty: 7, ReservedQty: 0 }], 145: [{ ID: '9001', ProductName: 'BLUE WIDGETS', PhysicalQty: 5, ReservedQty: 2 }] };
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
globalThis.fetch = async (u, init = {}) => {
  const url = new URL(String(u)), p = url.pathname.replace('/rest/api', '');
  if (url.host !== 'jay.api.sellercloud.us') throw new Error('blocked ' + url.host);
  if (p === '/token') return refuse ? json({ Message: 'no' }, 401) : json({ access_token: 't', expires_in: 1800 });
  calls.push([init.method || 'GET', p, url.searchParams]);
  if (p === '/QueuedJobs') return json({ Items: jobs, TotalResults: jobs.length });
  if (p === '/QueuedJobs/OutputFile') { const f = files[url.searchParams.get('id')]; return f ? new Response(f) : json({ Message: 'gone' }, 404); }
  if (p === '/Warehouses') return json({ Items: [{ ID: 109, Name: 'RM1-eCommerce' }, { ID: 114, Name: 'RM1-Wholesale' }, { ID: 145, Name: 'AD1' }] });
  if (p === '/Inventory') { const it = INV[url.searchParams.get('warehouse')] || []; return json({ Items: it, TotalResults: inventoryShort ? 999 : it.length }); }
  return json({ Message: 'unexpected ' + p }, 404);
};
const ctx = { waitUntil() {}, passThroughOnException() {} };
const call = async (qs, o = { user: 'u-su' }) => { const r = await worker.fetch(req('/?action=' + qs, o), env, ctx); const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch {} return { s: r.status, b, t }; };
const post = (a, body, user = 'u-admin') => call(a, { user, method: 'POST', body });
const cron = async (iso) => { const w = []; await worker.scheduled({ cron: '* * * * *', scheduledTime: Date.parse(iso) }, env, { waitUntil: p => w.push(Promise.resolve(p).catch(() => {})) }); await Promise.all(w); };
const quiet = async (fn) => { const k = ['log', 'error', 'warn'], was = k.map(x => console[x]); k.forEach(x => { console[x] = () => {}; }); try { return await fn(); } finally { k.forEach((x, i) => { console[x] = was[i]; }); } };
const item = (b, id) => b.items.find(i => i.id === id);

// ── 1. before the migration ──────────────────────────────────────────────────
{ const r = await call('ats'); eq([r.s, r.b.code], [503, 'MIGRATION_PENDING'], 'without the table it says what is missing'); }
db.exec(fs.readFileSync(path.join(repo, 'migration-117.sql'), 'utf8'));
db.prepare("INSERT INTO ats_items (item_id,name,section,uom,notes,sort,updated_at) VALUES ('9002','RED WIDGETS','Shoes','Pallet','Singles',1,'x'),('9001','BLUE WIDGETS','Home','Each','',2,'x'),('9009','GONE WIDGETS','Shoes','Each','',3,'x')").run();

// ── 2. who may ───────────────────────────────────────────────────────────────
for (const user of ['u-mgr1', 'u-exec', 'u-staff']) for (const [a, m] of [['ats', 'GET'], ['ats-item-save', 'POST'], ['ats-refresh', 'POST']])
  eq((await call(a, { user, method: m, body: m === 'POST' ? { id: '9001' } : undefined })).s, 403, `${user} is refused ${a}`);
ok((await call('ats', {})).s === 401, 'signed out → 401');
eq((await call('ats', { secret: env.SNAPSHOT_SECRET })).s, 403, 'the X-Snapshot-Secret bypass is refused');
eq((await call('ats', { user: 'u-admin' })).s, 200, 'an admin may');
eq((await call('ats-item-save')).s, 405, 'a save must be a POST');
eq(calls.length, 0, 'and none of that reached Sellercloud');

// ── 3. empty, then the cron finds the export ─────────────────────────────────
{ const { b } = await call('ats'); eq([b.export, b.reserved, item(b, '9001').rm1], [null, null, null], 'before any export: no numbers, not zeros'); }
await quiet(() => cron('2026-12-21T12:15:00Z')); eq(calls.filter(c => c[1] === '/QueuedJobs').length, 0, 'no ATS check on the orders sync\'s minute');
calls = [];
await quiet(() => cron('2026-12-21T12:20:00Z'));
ok(calls.filter(c => c[1].startsWith('/QueuedJobs') || c[1] === '/Warehouses' || c[1] === '/Inventory').every(c => c[0] === 'GET'), 'every ATS call is a GET');
{
  const { b, t } = await call('ats');
  eq([b.export.job, b.export.completedAt, b.export.rows, b.export.warehouses], [501, '2026-12-21T07:15', 6, ['RM1-Wholesale', 'AD1']], 'the export: job, finish time, rows, warehouses');
  eq([item(b, '9001').rm1, item(b, '9001').ad1], [125, 0], 'an item adds up its bins, with columns found by name');
  eq([item(b, '9002').rm1, item(b, '9002').ad1], [7, 9], 'and splits by warehouse');
  eq(item(b, '9001').bins, [['RM1-Wholesale', '1A1', 'Room 2', 100, '2026-12-18T13:05'], ['RM1-Wholesale', '1A2', 'Room 2', 25, '2026-12-16T12:00']], 'with each bin, and both date spellings read');
  eq([item(b, '9009').rm1, item(b, '9009').section], [0, 'Shoes'], 'a listed item with no stock is a real 0');
  eq(b.items.filter(i => !i.section).map(i => i.id), ['9003', '9004'], 'items nobody sorted are Unassigned');
  eq(b.sections, ['Shoes', 'Home'], 'sections come from the list, in its order');
  eq(b.reserved.items, { 9001: { name: 'BLUE WIDGETS', reserved: 32, physical: 305 } }, 'reserved: both warehouses, only items with some');
  ok(b.status.ok && !b.status.skipped, 'the check is recorded as clean');
  ok(!t.includes('secret-person') && !t.includes('pw-not-real'), 'nothing about who ran it, or the login');
}

// ── 4. saving ────────────────────────────────────────────────────────────────
{
  const r = await post('ats-item-save', { id: '9003', section: 'Home', uom: 'Case', notes: ' ask first ' });
  eq([r.s, r.b.item.section, r.b.item.uom, r.b.item.notes, r.b.item.rm1], [200, 'Home', 'Case', 'ask first', 40], 'an admin sorts a new item');
  eq({ ...db.prepare("SELECT name, updated_by, sort FROM ats_items WHERE item_id='9003'").get() }, { name: 'NEW GADGETS', updated_by: 'u-admin', sort: 4 }, 'stored with who and at the end of the list');
  await post('ats-item-save', { id: '9002', section: 'Shoes', uom: 'Pallet', notes: 'x' });
  eq(db.prepare("SELECT sort FROM ats_items WHERE item_id='9002'").get().sort, 1, 'an edit keeps the item\'s place');
  eq((await post('ats-item-save', { id: '9003', section: '', uom: '' })).b.item.section, null, 'and can be put back to Unassigned');
  eq((await post('ats-item-save', { id: '9003', section: 'Nope' })).b.code, 'BAD_SECTION', 'an unknown section is refused');
  eq((await post('ats-item-save', { id: '9003', uom: 'Box' })).b.code, 'BAD_UNIT', 'an unknown unit is refused');
  eq((await post('ats-item-save', { id: '7777', section: 'Home' })).b.code, 'NOT_FOUND', 'an item on neither list is refused');
  eq((await post('ats-item-save', { id: "x' OR 1", section: 'Home' })).b.code, 'BAD_ID', 'a bad id is refused');
  await post('ats-item-save', { id: '9003', section: 'Home', uom: 'Case' });
}

// ── 5. what must NOT replace good numbers ────────────────────────────────────
files[502] = xlsx(FULL.slice(0, 3)); jobs = [job(502, { CompletedOn: '2026-12-22T07:00:00' }), job(501)]; calls = [];
await quiet(() => cron('2026-12-22T12:20:00Z'));
{ const { b } = await call('ats'); eq([b.export.job, b.status.skipped && [b.status.skipped.job, b.status.skipped.rows, b.status.skipped.reason]], [501, [502, 2, 'small']], 'a much smaller export is kept out, and named'); }
calls = []; await quiet(() => cron('2026-12-22T12:35:00Z'));
eq(calls.filter(c => c[1].endsWith('OutputFile')).length, 0, 'and is not downloaded again every 15 minutes');
{ const r = await post('ats-refresh', { useJob: 502 }); eq([r.s, r.b.export.job, r.b.status.skipped], [200, 502, null], 'an admin can use it anyway'); eq([item(r.b, '9002').rm1, item(r.b, '9002').ad1], [0, null], 'AD1 is not in that file: unknown, not 0'); }
files[503] = xlsx([HEAD.filter(h => h !== 'BinName'), ...FULL.slice(1)]); jobs = [job(503), ...jobs];
{ const r = await post('ats-refresh', {}); eq([r.b.export.job, r.b.status.skipped.reason, r.b.status.skipped.detail], [502, 'columns', 'missing columns: BinName'], 'a file with other columns is kept out'); }
files[504] = xlsx(FULL); files[505] = xlsx(FULL); files[506] = xlsx(FULL);
jobs = [job(506, { QueuedJobStatus: 1, CompletedOn: null }), job(505, { QueuedJobType: 176 }), job(504), job(499, { CompanyID: '163' }), job(501)];
{ const r = await post('ats-refresh', {}); eq([r.b.export.job, r.b.status.skipped], [504, null], 'only a finished job of this type and company counts, and a good one clears the notice'); eq(item(r.b, '9003').section, 'Home', 'a saved section survives a new export'); }

// Two exports in one morning, listed oldest first: the LATER one is the one shown.
files[509] = xlsx(FULL); files[510] = xlsx([...FULL, row('RM1-Wholesale', '1A9', 500, '9001', 'BLUE WIDGETS')]); jobs = [job(509), job(510)];
{ const r = await post('ats-refresh', {}); eq([r.b.export.job, item(r.b, '9001').rm1], [510, 625], 'with two new exports, the newest is used'); }

// ── 6. trouble at Sellercloud ────────────────────────────────────────────────
inventoryShort = true; files[607] = xlsx(FULL); jobs = [job(607)];
{ const r = await post('ats-refresh', {}); eq([r.b.export.job, r.b.reserved.items['9001'].reserved, /read 2 of 999/.test(r.b.status.reservedError)], [607, 32, true], 'half a reserved list is not stored: the last whole one stays'); }
inventoryShort = false; jobs = [job(608)];
{ const r = await post('ats-refresh', {}); eq([r.s, r.b.code], [502, 'SYNC_FAILED'], 'a file that cannot be fetched is reported'); const { b } = await call('ats'); eq([b.export.job, b.status.ok, !!b.status.lastOkAt], [607, false, true], 'and the last good numbers stay, with the failure recorded'); }
await env.SALES_SNAPSHOTS.put('ecom:sync', JSON.stringify({ loginRefused: true })); calls = [];
{ const r = await post('ats-refresh', {}); ok(r.s === 502 && /refusing/.test(r.b.error) && calls.length === 0, 'while Sellercloud is refusing the login, ATS adds no tries'); }
eq((await post('ats-refresh', { useJob: '502' })).b.code, 'BAD_JOB', 'useJob must be a number');

// ── 7. what SAP has committed, through the retjg-paisley worker ──────────────
await env.SALES_SNAPSHOTS.put('ecom:sync', JSON.stringify({})); jobs = [job(607)];
eq((await call('ats')).b.committed, null, 'with no reader connected there is no committed column');
await quiet(() => cron('2026-12-22T13:05:00Z')); eq(await env.SALES_SNAPSHOTS.get('ats:committed'), null, 'and nothing is stored for it');
let sap, asked = [];
const load = (hhmm, rows, committed, o = {}) => ({ ok: true, loadedAt: `2026-12-22T${hhmm}:00.000Z`, readAt: `2026-12-22T${hhmm}:00.000Z`.replace(/T(\d+):(\d+)/, (_, h, m) => `T${h}:${String(Number(m) + 3).padStart(2, '0')}`), rows, items: { 9001: { committed, uom: 'Each' }, 9002: { committed: 0, uom: 'Pallet' } }, ...o });
env.PAISLEY = { fetch: async (u, i = {}) => { asked.push([i.method || 'GET', String(u)]); if (sap instanceof Error) throw sap; return sap instanceof Response ? sap : json(sap); } };
const tick = async () => { await quiet(() => cron('2026-12-22T13:20:00Z')); return (await call('ats')).b.committed; };
sap = load('13:02', 1000, 70);
await quiet(() => cron('2026-12-22T13:15:00Z')); eq(asked.length, 0, 'not on the minute Paisley starts refilling the table');
{ const c = await tick(); eq([c.items['9001'], c.items['9002'], c.loadedAt, c.status.ok], [{ committed: 70, uom: 'Each' }, { committed: 0, uom: 'Pallet' }, '2026-12-22T13:02:00.000Z', true], 'committed per item, with SAP\'s unit and when SAP loaded'); eq(asked, [['GET', 'https://paisley/committed']], 'one GET to the reader'); }
sap = { ...load('13:17', 1000, 1), readAt: '2026-12-22T13:17:40.000Z' };
{ const c = await tick(); eq([c.items['9001'].committed, c.status.ok, c.status.error], [70, false, "SAP's table was being refilled"], 'rows still arriving: the last whole reading stays'); }
sap = { ok: true, loadedAt: null, readAt: null, rows: 0, items: {} };
{ const c = await tick(); eq([c.items['9001'].committed, c.status.error], [70, "SAP's table was being refilled"], 'an emptied table is not "nothing committed"'); }
sap = load('13:32', 899, 5);
{ const c = await tick(); eq([c.items['9001'].committed, c.status.held.rows], [70, 899], 'a load that lost over a tenth of its rows is held back'); eq((await tick()).items['9001'].committed, 70, 'and seeing the SAME load again does not confirm it'); }
sap = load('13:47', 1000, 71); eq((await tick()).items['9001'].committed, 71, 'the next whole load is used');
sap = load('14:02', 600, 6); await tick(); sap = load('14:17', 605, 7);
{ const c = await tick(); eq([c.items['9001'].committed, c.status.ok, c.status.held], [7, true, null], 'a table that really shrank is used once a second load agrees'); }
sap = load('14:32', 600, 8, { items: {} }); eq([(await tick()).items['9001'].committed, (await tick()).status.error], [7, "SAP's table has no RM1 rows"], 'no RM1 rows is a fault, not zeros');
for (const [bad, want] of [[new Error('no route'), 'no route'], [json({ ok: false, error: "Paisley's database didn't answer (28P01)" }, 502), "Paisley's database didn't answer (28P01)"]]) { sap = bad; const c = await tick(); eq([c.items['9001'].committed, c.status.error], [7, want], 'an error keeps the last reading and is recorded: ' + want); }
sap = new Error('down'); { const r = await post('ats-refresh', {}); eq([r.s, r.b.committed.items['9001'].committed], [200, 7], 'SAP down does not fail a check for a new export'); }
await env.SALES_SNAPSHOTS.put('ecom:sync', JSON.stringify({ loginRefused: true })); sap = load('14:47', 604, 9);
eq((await tick()).items['9001'].committed, 9, 'and Sellercloud refusing the login does not stop SAP\'s');
for (const user of ['u-mgr1', 'u-exec', 'u-staff']) ok(!(await call('ats', { user })).t.includes('committed'), `${user} is not shown it`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
