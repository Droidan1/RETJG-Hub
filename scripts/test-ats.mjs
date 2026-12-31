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
//   - An export of EVERY bin gives the same ATS FG as a racks-only one, bin for bin, plus ATS Processing. A racks-only
//     export leaves the last processing numbers standing. A bin in neither list is never counted.
//   - 2B_Shoes and the 2E racks count, and a file that says nothing about one keeps its last count and says when it is from.
//   - SAP's committed numbers are only replaced by a WHOLE table: not one being refilled, not one that lost rows, not an
//     error. SAP being down never fails a check for a new export, and the export failing never stops SAP's.
//   - Only Finished Goods and Store Priced items (the WMS's types) are not `hidden`. An item with no type, one not looked up yet, and
//     every item while the types cannot be read stay visible. A failed read never replaces the last good one.
//   - A cost is only sent where the list has one above 0, with the unit it is for. No list, or one that can't be read: no cost
//     and no claim of one, and the numbers still load.
//   - The missed-export alert goes to superusers only, at 12:35 and 8:35 PM Eastern on weekdays, when no export of every
//     bin finished since 12 or 8. It is silent until the first one arrives on time and after three misses in a row.
// Item names here are made up: this repo is public.
import path from 'node:path';
import zlib from 'node:zlib';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';
import { loadWorker, makeEnv, blockNetwork, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}, expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

// The worker spaces out its Sellercloud calls; nothing here is about that spacing, so its waits are skipped.
const realTimeout = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, 0, ...a);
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
// Phones: the worker encrypts each push for one device, and this one reads it back (RFC 8291).
const pushes = [], b64u = (b) => Buffer.from(b).toString('base64url'), EC = { name: 'ECDH', namedCurve: 'P-256' }, subtle = webcrypto.subtle;
const phone = await subtle.generateKey(EC, true, ['deriveBits']), phonePub = Buffer.from(await subtle.exportKey('raw', phone.publicKey)), phoneAuth = Buffer.alloc(16, 7);
const hkdf = async (key, salt, info, n) => Buffer.from(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await subtle.importKey('raw', key, 'HKDF', false, ['deriveBits']), n * 8));
async function openPush(body) {
  const b = Buffer.from(body), salt = b.subarray(0, 16), from = b.subarray(21, 21 + b[20]), text = b.subarray(21 + b[20]);
  const shared = Buffer.from(await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('raw', from, EC, false, []) }, phone.privateKey, 256));
  const ikm = await hkdf(shared, phoneAuth, Buffer.concat([Buffer.from('WebPush: info\0'), phonePub, from]), 32);
  const key = await subtle.importKey('raw', await hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
  const plain = Buffer.from(await subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12) }, key, text));
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
globalThis.fetch = async (u, init = {}) => {
  const url = new URL(String(u)), p = url.pathname.replace('/rest/api', '');
  if (url.host === 'fcm.googleapis.com') { pushes.push({ to: url.pathname.slice(1), ...await openPush(init.body) }); return new Response('', { status: 201 }); }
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
{ const { b } = await call('ats'); ok(b.types === null && b.items.every(i => !('hidden' in i)), 'and no types, so nothing is hidden'); }
await quiet(() => cron('2026-12-22T13:05:00Z')); eq(await env.SALES_SNAPSHOTS.get('ats:committed'), null, 'and nothing is stored for it');
let sap, asked = [];
const load = (hhmm, rows, committed, o = {}) => ({ ok: true, loadedAt: `2026-12-22T${hhmm}:00.000Z`, readAt: `2026-12-22T${hhmm}:00.000Z`.replace(/T(\d+):(\d+)/, (_, h, m) => `T${h}:${String(Number(m) + 3).padStart(2, '0')}`), rows, items: { 9001: { committed, uom: 'Each' }, 9002: { committed: 0, uom: 'Pallet' } }, ...o });
let typ = () => ({}), typAsked = [];
env.PAISLEY = { fetch: async (u, i = {}) => { if (String(u).includes('/types')) { typAsked.push([i.method || 'GET', new URL(u).searchParams.get('items').split(',')]); const r = typ(typAsked.at(-1)[1]); if (r instanceof Error) throw r; return r instanceof Response ? r : json({ ok: true, types: r }); }
  asked.push([i.method || 'GET', String(u)]); if (sap instanceof Error) throw sap; return sap instanceof Response ? sap : json(sap); } };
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

// ── 8. an export of every bin: sorted into racks and processing ──────────────
await env.SALES_SNAPSHOTS.put('ecom:sync', JSON.stringify({}));
const RM = (bin, qty, id, name) => row('RM1-Wholesale', bin, qty, id, name), AD = (bin, qty, id, name) => row('AD1', bin, qty, id, name);
const RACKS = [RM('1A1', 100, '9001', 'BLUE WIDGETS'), RM('1C43', 25, '9001', 'BLUE WIDGETS'), RM('2B34', 7, '9002', 'RED WIDGETS'), RM('9D5', 40, '9003', 'NEW GADGETS'), AD('AD_2', 9, '9002', 'RED WIDGETS'), AD('AD1-ABC_Processing', 4, '9001', 'BLUE WIDGETS')];
const PROC = [RM('RM1-ABC_Processing', 50, '9001', 'BLUE WIDGETS'), RM('RM1-XYZ_Processing', 3, '9001', 'BLUE WIDGETS'), RM('RM1-XYZ_ABC_Processing', 2, '9002', 'RED WIDGETS'), RM('RM1-Packing', 6, '9002', 'RED WIDGETS'), RM('RM1-Induction', 11, '9020', 'PROC ONLY WIDGETS')];
// The bins the person who runs the export says they leave out (two of the eight are ATS Processing's), then bins only their files leave out.
const EIGHT = ['RM1-XYZ_Processing', 'RM1-ABC_Processing', 'RM1-Residual_Processing', 'RM1-Widgetco_Processing', 'RM1-XYZ_Staging', 'RM1-ABC_Staging', 'RM1-Res_Staging', 'RM1-Packing_Staging'];
const UNSAID = ['FG_Staging', 'R3_Staging', 'PickingBin-Warehouse-114', 'RM1-Storage_14', 'RM1-Storage_9', 'RM1-WIP_ABC_Processing', 'RM1-WIP_Induction', 'RM1-Processing', 'IN-6', 'OUT-19', 'RM1_Door3', '1E07', '3E01', '4F1', '2B_Shoe', '2B_Shoes2'];
const LEFT = [...EIGHT.slice(2), ...UNSAID].map(b => RM(b, b === 'R3_Staging' ? 90000 : 1000, '9001', 'BLUE WIDGETS'))
  .concat([AD('AD1-ABC_WIP', 1000, '9001', 'BLUE WIDGETS'), AD('AD1-Receiving', 1000, '9001', 'BLUE WIDGETS'), row('FW2-Wholesale', '1A1', 1000, '9001', 'BLUE WIDGETS'), RM('RM1-Receiving', 1000, '9030', 'STAGED ONLY WIDGETS')]);
const EMPTY = Array.from({ length: 60 }, (_, i) => RM('1A' + (i + 1), 0, '90' + (40 + i), 'OLD WIDGETS')).concat([RM('RM1-Packing', 0, '9098', 'OLD WIDGETS')]);
const shape = (b) => b.items.map(i => [i.id, i.name, i.rm1, i.ad1, i.bins]);
files[701] = xlsx([HEAD, ...RACKS]); jobs = [job(701)];
const racksOnly = (await post('ats-refresh', { useJob: 701 })).b;
eq([racksOnly.export.rows, racksOnly.export.left, racksOnly.processing, item(racksOnly, '9001').proc], [6, { rows: 0, other: [] }, null, null], 'a racks-only export counts every row, and processing is unknown, not 0');
files[702] = xlsx([HEAD, ...EMPTY, ...PROC, ...LEFT, ...RACKS]); jobs = [job(702, { CompletedOn: '2026-12-22T12:02:00' }), job(701)];
{
  const { b } = await post('ats-refresh', {}), only = item(b, '9020');
  eq(shape({ items: b.items.filter(i => i.id !== '9020') }), shape(racksOnly), 'every bin: ATS FG is the racks-only answer, item for item and bin for bin');
  ok(b.items.every(i => i.bins.every(x => !EIGHT.includes(x[1]))), 'none of the eight bins on the list is in ATS FG');
  eq([b.export.job, b.export.rows, b.export.left.rows, b.export.left.other[0]], [702, 6, 26, 'R3_Staging'], 'only counted rows are counted, and the largest bin nobody mentioned is named first');
  eq([...b.export.left.other].sort(), ['1E racks', '2B_Shoe', '2B_Shoes', '3E racks', '4F racks', 'FG_Staging', 'IN', 'OUT', 'PickingBin-Warehouse', 'R3_Staging', 'RM1-Processing', 'RM1-Receiving', 'RM1-Storage', 'RM1-WIP_Induction', 'RM1_Door'], 'every other RM1 bin with stock is named, numbered runs once, the eight never');
  eq(b.processing, { job: 702, completedAt: '2026-12-22T12:02', rows: 5, bins: ['RM1-ABC_Processing', 'RM1-Induction', 'RM1-Packing', 'RM1-XYZ_ABC_Processing', 'RM1-XYZ_Processing'] }, 'processing: its own job and time, and the bins it counts');
  eq(['9001', '9002', '9003', '9020'].map(id => item(b, id).proc), [53, 8, 0, 11], 'each item adds up the five processing bins');
  eq(item(b, '9001').procBins.map(x => [x[1], x[3]]), [['RM1-ABC_Processing', 50], ['RM1-XYZ_Processing', 3]], 'and lists them');
  eq([only.name, only.section, only.rm1, only.bins], ['PROC ONLY WIDGETS', null, 0, []], 'an item only in processing is there, with nothing in the racks');
  ok(!b.items.some(i => ['9030', '9040', '9098'].includes(i.id)), 'an item only in bins that do not count, or only in empty ones, is not');
}
files[703] = xlsx([HEAD, ...RACKS.slice(0, 5), RM('1A1', 1, '9003', 'NEW GADGETS')]); jobs = [job(703, { CompletedOn: '2026-12-23T07:04:00' }), job(702)];
{
  const { b } = await post('ats-refresh', {});
  eq([b.export.job, b.status.skipped, item(b, '9003').rm1], [703, null, 41], 'the next racks-only export is used: 5,000 empty rows before it do not make it small');
  eq([b.processing.job, b.processing.completedAt, item(b, '9001').proc, item(b, '9020').name], [702, '2026-12-22T12:02', 53, 'PROC ONLY WIDGETS'], 'and leaves the processing numbers, with the time they are from');
}
files[704] = xlsx([HEAD, ...PROC]); jobs = [job(704), job(703)];
{ const { b } = await post('ats-refresh', {}); eq([b.export.job, b.status.skipped.detail, item(b, '9001').proc], [703, 'no RM1-Wholesale rack bins', 53], 'an export with no racks in it is kept out'); }
{ const r = await post('ats-item-save', { id: '9020', section: 'Home', uom: 'Each' }); eq([r.s, r.b.item.section, r.b.item.proc], [200, 'Home', 11], 'an item only in processing can be sorted'); }

// ── 8b. 2B_Shoes and the 2E racks: counted, though the morning export leaves them out ──
{
  const SHOES = [RM('2B_Shoes', 300, '9001', 'BLUE WIDGETS'), RM('2B_Shoes', 8, '9050', 'SHOE BIN ONLY WIDGETS')], TWO_E = [RM('2E05', 20, '9002', 'RED WIDGETS'), RM('2E29', 2, '9002', 'RED WIDGETS')];
  const load = async (n, when, rows) => { files[n] = xlsx([HEAD, ...rows]); jobs = [job(n, { CompletedOn: when }), ...jobs]; const { b } = await post('ats-refresh', {}); eq(b.export.job, n, `export ${n} is used`); return b; };
  const at = (b, ...ids) => ids.map(id => (item(b, id) || {}).rm1), S = (n, t) => ({ name: '2B_Shoes', job: n, completedAt: t }), E = (n, t) => ({ name: '2E racks', job: n, completedAt: t });
  let b = await load(710, '2026-12-22T12:01:00', [...RACKS, ...PROC, ...SHOES, ...TWO_E]);
  eq([at(b, '9001', '9002', '9050'), b.export.rows, b.export.left.rows, b.export.kept], [[425, 29, 8], 10, 0, []], 'both are added to RM1, as counted rows');
  b = await load(711, '2026-12-23T07:04:00', [...RACKS.slice(1), RM('1A1', 90, '9001', 'BLUE WIDGETS')]);
  eq([at(b, '9001', '9002', '9050'), item(b, '9050').name, b.export.rows], [[415, 29, 8], 'SHOE BIN ONLY WIDGETS', 6], 'the morning export updates the racks and keeps both: 90 + 25 + the 300 in 2B_Shoes');
  eq(b.export.kept, [S(710, '2026-12-22T12:01'), E(710, '2026-12-22T12:01')], 'and says which export those are from');
  eq(item(b, '9001').bins.map(x => [x[1], x[3]]), [['1C43', 25], ['AD1-ABC_Processing', 4], ['1A1', 90], ['2B_Shoes', 300]], 'each kept bin once');
  b = await load(712, '2026-12-24T07:04:00', RACKS);
  eq([at(b, '9001', '9002', '9050'), b.export.kept.map(k => k.job)], [[425, 29, 8], [710, 710]], 'a second morning keeps them again, still dated by the export that counted them');
  b = await load(713, '2026-12-25T07:04:00', [...RACKS, RM('2B_Shoes', 250, '9001', 'BLUE WIDGETS')]);
  eq([at(b, '9001', '9002', '9050'), b.export.kept], [[375, 29, undefined], [E(710, '2026-12-22T12:01')]], 'a morning export that does cover 2B_Shoes is believed, item by item, and only the 2E racks are kept');
  b = await load(714, '2026-12-26T07:04:00', [...RACKS, RM('2B_Shoes', 0, '9001', 'BLUE WIDGETS')]);
  eq([at(b, '9001', '9002'), b.export.kept.map(k => k.name)], [[125, 29], ['2E racks']], 'a bin listed as empty is empty, not missing');
  await load(715, '2026-12-27T12:01:00', [...RACKS, ...PROC, ...SHOES, ...TWO_E]);
  b = await load(716, '2026-12-28T12:01:00', [...RACKS, ...PROC]);
  eq([at(b, '9001', '9002', '9050'), b.export.kept], [[125, 7, undefined], []], 'an export of every bin without them means they are gone');
  b = await load(717, '2026-12-29T07:04:00', RACKS); eq([at(b, '9001', '9002'), b.export.kept], [[125, 7], []], 'and they stay gone');
  ok(!('absent' in JSON.parse(await env.SALES_SNAPSHOTS.get('ats:export'))), 'the stored record has only what the page needs');
}

// ── 8c. only Finished Goods and Store Priced are ATS ─────────────────────────
{
  const seen = (b) => Object.fromEntries(b.items.map(i => [i.id, [i.type, i.hidden]])), fill = (o, rest = ['Finished Goods']) => (ids) => Object.fromEntries(ids.map(id => [id, o[id] || rest]));
  const check = async () => (await post('ats-refresh', {})).b;
  await env.SALES_SNAPSHOTS.delete('ats:types');
  typ = () => json({ ok: false, error: 'Not found' }, 404);
  let b = await check();
  eq([b.types, b.items.some(i => i.hidden)], [{ shown: ['Finished Goods', 'Store Priced'], readAt: null, error: 'Not found' }, false], 'types never read (a reader without them): said so, and nothing is hidden');
  typ = fill({ 9001: ['Store Priced'], 9002: ['Raw Materials'], 9003: [], 9009: ['Batch', 'Finished Goods'] }); typAsked = [];
  b = await check();
  eq([typAsked.length, typAsked[0][0], [...typAsked[0][1]].sort()], [1, 'GET', b.items.map(i => i.id).sort()], 'one GET, naming every item on the page once: listed, on the racks and in processing');
  eq([seen(b)['9001'], seen(b)['9002'], seen(b)['9003'], seen(b)['9009'], seen(b)['9020']], [['Store Priced', false], ['Raw Materials', true], [null, false], ['Batch / Finished Goods', false], ['Finished Goods', false]], 'other types are hidden; no type is not, nor is an item with any wanted type');
  ok(item(b, '9002').rm1 > 0 && item(b, '9002').section === 'Shoes' && b.types.error === null && !!b.types.readAt, 'a hidden item keeps its numbers and section in the answer');
  const good = b.types.readAt;
  for (const [bad, want] of [[() => new Error('no route'), 'no route'], [() => json({ ok: false, error: "Paisley's database didn't answer (57014)" }, 502), "Paisley's database didn't answer (57014)"], [fill({}, []), 'the WMS had no type for any item']]) {
    typ = bad; const r = await post('ats-refresh', {});
    eq([r.s, r.b.types.readAt, r.b.types.error, seen(r.b)['9002']], [200, good, want, ['Raw Materials', true]], 'a failed read keeps the last types and is recorded, and the export check still works: ' + want);
  }
  // KV failing to hand over a record is not an empty record: nothing is written over the last good reading.
  const kv = env.SALES_SNAPSHOTS, get = kv.get;
  for (const [key, t] of [['ats:export', fill({})], ['ats:types', () => new Error('no route')]]) {
    const was = await get.call(kv, 'ats:types'); typ = t; let on = false;
    typAsked = []; kv.get = function (k, ...a) { return on && k === key ? Promise.reject(new Error('KV down')) : get.call(this, k, ...a); };
    // Only the types read fails: the export check reads both records first, so the fault starts once it has written its status.
    const put = kv.put; kv.put = function (k, ...a) { if (k === 'ats:status') on = true; return put.call(this, k, ...a); };
    await quiet(() => cron('2026-12-29T12:20:00Z')); kv.get = get; kv.put = put;
    eq([await get.call(kv, 'ats:types') === was, typAsked.length], [true, 0], key + ' unreadable: the stored types are left alone');
  }
  // A new file brings a new item, and KV still hands back the old file for a moment: the item is typed in the same run.
  // It holds for an item only in processing too. One number the reader would refuse must not cost the others their types.
  typ = fill({ 9002: ['Raw Materials'], 9060: ['Wholesale'], 9061: ['WIP'] }); typAsked = [];
  files[720] = xlsx([HEAD, ...RACKS, ...PROC, RM('1B1', 5, '9060', 'NEW RAW WIDGETS'), RM('RM1-Packing', 4, '9061', 'NEW PACKING WIDGETS'), RM('1B2', 3, 'ODD 1/2', 'ODD WIDGETS')]); jobs = [job(720, { CompletedOn: '2026-12-30T07:04:00' }), ...jobs];
  let old = await get.call(kv, 'ats:export');
  kv.get = function (k, ...a) { return k === 'ats:export' ? Promise.resolve(old) : get.call(this, k, ...a); };
  await quiet(() => cron('2026-12-30T12:20:00Z')); kv.get = get;
  b = (await call('ats')).b; eq([b.export.job, seen(b)['9060']], [720, ['Wholesale', true]], 'a new item is typed by the check that loads it, on the 15-minute clock');
  eq([seen(b)['9061'], seen(b)['ODD 1/2'], typAsked[0][1].includes('ODD 1/2')], [['WIP', true], [undefined, undefined], false], 'so is one only in processing; an odd item number is not asked about, and stays visible');
  typ = fill({ 9062: ['Batch'], 9063: ['WIP'] }); old = await get.call(kv, 'ats:export');
  files[721] = xlsx([HEAD, ...RACKS, ...PROC, RM('1B1', 5, '9062', 'NEWER WIDGETS'), RM('RM1-Packing', 4, '9063', 'NEWER PACKING WIDGETS')]); jobs = [job(721, { CompletedOn: '2026-12-30T12:04:00' }), ...jobs];
  kv.get = function (k, ...a) { return k === 'ats:export' ? Promise.resolve(old) : get.call(this, k, ...a); };
  await post('ats-refresh', {}); kv.get = get;
  b = (await call('ats')).b; eq([seen(b)['9062'], seen(b)['9063']], [['Batch', true], ['WIP', true]], 'and by the Check for a new export button');
  await check(); eq([...typAsked.at(-1)[1]].sort(), b.items.map(i => i.id).sort(), 'the next check, with no new file, asks about the same items, processing included');
  await env.SALES_SNAPSHOTS.put('ats:types', JSON.stringify({ readAt: good, items: { 9001: ['WIP'] }, error: null }));
  b = (await call('ats')).b; eq([seen(b)['9001'], seen(b)['9002']], [['WIP', true], [undefined, undefined]], 'an item not looked up yet is shown, and not called untyped');
  eq((await post('ats-item-save', { id: '9001', section: 'Home', uom: 'Each' })).b.item.hidden, true, 'saving an item does not change what it is');
  typ = fill({});
}

// ── 8b. costs, from the list loaded by hand ──────────────────────────────────
{
  const kv = env.SALES_SNAPSHOTS, seen = async () => { const { s, b } = await call('ats'), i = item(b, '9001'), z = item(b, '9002'); return [s, b.costs, i.cost, i.costUom, z.cost, z.costUom, 'cost' in item(b, '9003')]; };
  eq(await seen(), [200, null, undefined, undefined, undefined, undefined, false], 'no list yet: no cost, and it says there is none');
  await kv.put('ats:costs', JSON.stringify({ asOf: '2026-12-29', items: { 9001: { cost: 1.35, uom: 'Each' }, 9002: { cost: 200, uom: 'Pallet' }, 9003: { cost: 0, uom: 'Truck' }, 7777: { cost: 5, uom: 'Each' } } }));
  eq(await seen(), [200, { asOf: '2026-12-29' }, 1.35, 'Each', 200, 'Pallet', false], 'each cost with its unit; a cost of 0 is not one');
  ok(!(await call('ats')).b.items.some(i => i.id === '7777'), 'the list adds no items to the page');
  eq((await post('ats-item-save', { id: '9001', section: 'Home', uom: 'Each' })).b.item.cost, 1.35, 'saving an item keeps its cost on the page');
  for (const asOf of ['12/29/2026', 'Dec 29, 2026', 20261229, '2026-13-45', null]) { await kv.put('ats:costs', JSON.stringify({ asOf, items: { 9001: { cost: 1.35, uom: 'Each' } } })); eq((await seen()).slice(0, 3), [200, { asOf: null }, 1.35], `a date typed as ${asOf} is left out, and the costs stay`); }
  await kv.put('ats:costs', '{"asOf": "2026-12'); eq((await seen()).slice(0, 3), [200, null, undefined], 'a list that cannot be read never stops the page');
  await kv.delete('ats:costs');
}

// ── 9. the missed-export alert ───────────────────────────────────────────────
{
  const vapid = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  Object.assign(env, { VAPID_PUBLIC_KEY: b64u(await subtle.exportKey('raw', vapid.publicKey)), VAPID_PRIVATE_KEY: (await subtle.exportKey('jwk', vapid.privateKey)).d, VAPID_SUBJECT: 'mailto:test@example.com' });
  for (const id of ['u-su', 'u-admin', 'u-exec', 'u-mgr1']) db.prepare('INSERT INTO push_subscriptions (id,user_id,endpoint,p256dh,auth,created_at) VALUES (?,?,?,?,?,?)').run('p-' + id, id, 'https://fcm.googleapis.com/' + id, b64u(phonePub), b64u(phoneAuth), 'x');
  const KV = env.SALES_SNAPSHOTS, state = async () => JSON.parse(await KV.get('ats:alert')), ALL = [HEAD, ...PROC, ...RACKS];
  let id = 800;
  const arrives = (when, rows = ALL) => { files[++id] = xlsx(rows); jobs = [job(id, { CompletedOn: when }), ...jobs]; return id; };
  const at = async (iso) => { const n = pushes.length; await quiet(() => cron(iso)); return pushes.slice(n); };
  const reset = async (s) => { jobs = []; await KV.delete('ats:export'); await KV.delete('ats:status'); if (s) await KV.put('ats:alert', JSON.stringify(s)); else await KV.delete('ats:alert'); };
  // Tue Dec 22 2026, Eastern = UTC-5: 12:35 PM = 17:35Z, 8:35 PM = 01:35Z the next day.
  await reset();
  eq([await at('2026-12-22T17:35:00Z'), await at('2026-12-23T01:35:00Z'), await state()], [[], [], null], 'before the bot is set up: no export, no alert');
  arrives('2026-12-23T07:04:00', [HEAD, ...RACKS]); eq([await at('2026-12-23T17:35:00Z'), await state()], [[], null], 'the morning racks-only export does not start the watch');
  arrives('2026-12-24T12:00:40'); eq([await at('2026-12-24T17:20:00Z'), await state()], [[], null], 'the ordinary checks watch nothing');
  eq([await at('2026-12-24T17:35:00Z'), await state()], [[], { slot: '2026-12-24T12:00', misses: 0 }], 'an export of every bin at 12 PM: no alert, and the watch starts');
  { const got = await at('2026-12-25T01:35:00Z');
    eq(got, [{ to: 'u-su', title: "⚠️ The 8 PM ATS export didn't arrive", body: 'Check the Mac that runs it, or run the export in SkuStack.', tag: 'ats-export', url: '/index.html#ats' }], 'none at 8 PM: one push, to the superuser only, opening the ATS page');
    eq([await at('2026-12-25T01:35:00Z'), (await state()).misses], [[], 1], 'the same check run twice says it once'); }
  { arrives('2026-12-25T07:05:00', [HEAD, ...RACKS]); arrives('2026-12-25T12:20:00', [HEAD, ...RACKS]);
    eq([(await at('2026-12-25T17:35:00Z')).map(p => p.title), (await state()).misses], [["⚠️ The 12 PM ATS export didn't arrive"], 2], 'a racks-only export after 12 is not the bot\'s'); }
  { const got = await at('2026-12-26T01:35:00Z'); eq([got.length, /three in a row, so these alerts stop/.test(got[0].body)], [1, true], 'the third miss in a row says it is the last'); }
  eq([await at('2026-12-28T17:35:00Z'), await at('2026-12-29T01:35:00Z')], [[], []], 'and then it is quiet');
  arrives('2026-12-29T15:00:00'); eq(await at('2026-12-30T01:35:00Z'), [], 'an export somebody ran at another hour does not start it again');
  arrives('2026-12-30T12:21:00'); eq([await at('2026-12-30T17:35:00Z'), (await state()).misses], [[], 0], 'one that arrives on time does');
  // Weekends and other minutes, with the watch on: Sat Dec 26, Sun Dec 27 (8:35 PM Sunday is Monday in UTC), and Monday.
  await reset({ slot: '2026-12-25T20:00', misses: 0 });
  for (const t of ['2026-12-26T17:35:00Z', '2026-12-27T01:35:00Z', '2026-12-27T17:35:00Z', '2026-12-28T01:35:00Z']) eq(await at(t), [], `never on a weekend (${t})`);
  for (const t of ['2026-12-28T16:35:00Z', '2026-12-28T17:05:00Z', '2026-12-28T17:20:00Z', '2026-12-28T17:50:00Z', '2026-12-28T18:35:00Z']) eq(await at(t), [], `not at ${t}`);
  eq((await at('2026-12-28T17:35:00Z')).length, 1, 'Monday 12:35 PM is watched again');
  // Summer: Eastern = UTC-4.
  await reset({ slot: '2026-07-13T20:00', misses: 0 });
  eq([(await at('2026-07-14T17:35:00Z')).length, (await at('2026-07-14T16:35:00Z')).length, (await at('2026-07-15T00:35:00Z')).length], [0, 1, 1], 'in summer it is still 12:35 and 8:35 by the Eastern clock');
  // Late is not missed: the count starts over.
  await reset({ slot: '2026-12-22T20:00', misses: 2 }); arrives('2026-12-22T21:10:00');
  { const got = await at('2026-12-23T17:35:00Z'); eq([got.length, /three in a row/.test(got[0].body), (await state()).misses], [1, false, 1], 'an export that came late breaks the run of misses'); }
  // Nothing arrived, but for a reason the Hub knows.
  await reset({ slot: '2026-12-22T12:00', misses: 0 }); arrives('2026-12-22T12:01:00'); await at('2026-12-22T17:05:00Z'); arrives('2026-12-22T20:01:00', [HEAD, RM('1A1', 1, '9001', 'BLUE WIDGETS')]);
  eq((await at('2026-12-23T01:35:00Z')).map(p => [p.title, p.body]), [["⚠️ The 8 PM ATS export wasn't used", `Export ${id} has far fewer rows than the last one.`]], 'an export that was held back is not called missing');
  await KV.put('ecom:sync', JSON.stringify({ loginRefused: true }));
  eq((await at('2026-12-23T17:35:00Z')).map(p => [p.title, p.body]), [["⚠️ Can't tell if the 12 PM ATS export ran", "The Hub couldn't check Sellercloud: Sellercloud is refusing the Hub's login."]], 'when Sellercloud cannot be read, it says that instead');
  await reset({ slot: '2026-12-22T12:00', misses: 0 }); await KV.put('ecom:sync', '{}'); arrives('2026-12-22T20:01:00'); await at('2026-12-23T01:05:00Z'); await KV.put('ecom:sync', JSON.stringify({ loginRefused: true }));
  eq([await at('2026-12-23T01:35:00Z'), (await state()).misses], [[], 0], 'an export already in the Hub counts even if this check fails');
  await KV.put('ecom:sync', '{}');
  { const get = KV.get; KV.get = async (k, ...a) => { if (k === 'ats:alert') throw new Error('KV is down'); return get.call(KV, k, ...a); };
    const got = await at('2026-12-24T01:35:00Z'); KV.get = get; eq(got.map(p => [p.to, p.title, p.body]), [['u-su', '⚠️ Notification job failed', 'ats-export-alert: KV is down']], 'if the alert itself breaks, that is reported too'); }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
