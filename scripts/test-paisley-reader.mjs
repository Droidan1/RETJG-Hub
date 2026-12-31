// The retjg-paisley worker (paisley/): SAP's committed quantities and the items' WMS types, read out of Paisley's live database.
//
// WHAT THIS PROTECTS.
//   - It can only read: every statement it sends is on a short list, inside a READ ONLY transaction the database has
//     confirmed, always rolled back. If the database does not confirm, nothing is selected.
//   - RM1 only, committed and unit only: no names, no on-hand, no other warehouse.
//   - Types only for the items asked for, which go to the database as a parameter and never as part of the statement.
//   - No public address, and no login in the repo.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCommitted, readTypes, itemList, SQL, TYPES_SQL } from '../paisley/read.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; console.log(`  FAIL: ${m}, expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); } };
const at = (s) => new Date(`2026-12-22T14:${s}Z`);
const row = (item_code, whs_code, commited, uom, when = '46:30') => ({ read_at: at('51:00'), item_code, whs_code, commited, uom, created_at: at(when) });
const db = (rows, { ro = 'on', boom = null } = {}) => ({ sent: [], with: [], async query(q, params) {
  this.sent.push(q); if (params) this.with.push(params);
  if (q === 'SHOW transaction_read_only') return { rows: [{ transaction_read_only: ro }] };
  if (q === SQL || q === TYPES_SQL) { if (boom) throw boom; return { rows }; }
  return { rows: [] };
} });

const d = db([row('9001', 'RM1', 40, 'Each'), row(' 9001 ', 'RM1', 2, 'Each'), row('9001', 'FW2', 500, 'Each'), row('9002', 'RM1', null, null, '46:56'), row('9003', 'AD1', 7, 'Pallet'), row(null, 'RM1', 9, 'Each')]);
eq(await readCommitted(d), { ok: true, readAt: '2026-12-22T14:51:00.000Z', loadedAt: '2026-12-22T14:46:56.000Z', rows: 6, items: { 9001: { committed: 42, uom: 'Each' }, 9002: { committed: 0, uom: '' } } }, 'RM1 only, added up per item, with the newest row\'s time and every row counted');
eq(d.sent, ['BEGIN TRANSACTION READ ONLY', 'SHOW transaction_read_only', "SET LOCAL statement_timeout = '10s'", SQL, 'ROLLBACK'], 'exactly these statements, in a read-only transaction that is rolled back');
eq(/^SELECT /.test(SQL) && !/;|\b(insert|update|delete|truncate|drop|alter|create|grant|copy|into)\b/i.test(SQL), true, 'the one query is a plain SELECT');
eq(await readCommitted(db([])), { ok: true, readAt: null, loadedAt: null, rows: 0, items: {} }, 'an emptied table is reported as 0 rows');
{ const x = db([], { ro: 'off' }); let code = null; try { await readCommitted(x); } catch (e) { code = e.code; } eq([code, x.sent.includes(SQL), x.sent.at(-1)], ['NOT_READ_ONLY', false, 'ROLLBACK'], 'not confirmed read-only: nothing is selected'); }
{ const x = db([], { boom: new Error('gone') }); let m = null; try { await readCommitted(x); } catch (e) { m = e.message; } eq([m, x.sent.at(-1)], ['gone', 'ROLLBACK'], 'a failed read still rolls back, and is reported'); }

// ── the types ──
eq(/^SELECT /.test(TYPES_SQL) && !/;|\b(insert|update|delete|truncate|drop|alter|create|grant|copy|into)\b/i.test(TYPES_SQL.replaceAll('deleted_at', '')), true, 'the types query is a plain SELECT too');
for (const part of ['JOIN item_type t ON t.id = i.type_id', 'i.deleted_at IS NULL', 't.deleted_at IS NULL', 'i.accounting_item_code = ANY($1::text[])', 'i.accounting_item_code AS code']) eq(TYPES_SQL.includes(part), true, 'the types query has: ' + part);
{
  const x = db([{ code: '9001', type: 'Finished Goods' }, { code: '9002', type: 'Raw Materials' }, { code: '9002', type: 'Store Priced ' }, { code: '9003', type: null }]);
  eq(await readTypes(x, ['9001', '9002', '9003', '9004']), { ok: true, types: { 9001: ['Finished Goods'], 9002: ['Raw Materials', 'Store Priced'], 9003: [], 9004: [] } }, 'every item asked for, with each of its types, and [] when it has none');
  eq([x.sent, x.with], [['BEGIN TRANSACTION READ ONLY', 'SHOW transaction_read_only', "SET LOCAL statement_timeout = '10s'", TYPES_SQL, 'ROLLBACK'], [[['9001', '9002', '9003', '9004']]]], 'read-only and rolled back, with the items as a parameter');
}
{ const x = db([], { ro: 'off' }); let code = null; try { await readTypes(x, ['9001']); } catch (e) { code = e.code; } eq([code, x.sent.includes(TYPES_SQL)], ['NOT_READ_ONLY', false], 'not confirmed read-only: no types are selected'); }
eq([itemList('9001,9002,9001'), itemList(''), itemList(null), itemList('9001,'), itemList("9001,x' OR 1"), itemList(Array.from({ length: 2001 }, (_, i) => i).join(','))], [['9001', '9002'], null, null, null, null, null], 'only a plain list of item numbers is accepted');

// ── the worker itself, with a stand-in for the Postgres driver ──
{
  const entry = fs.readFileSync(path.join(repo, 'paisley/worker.mjs'), 'utf8').replace("import { Client } from 'pg';", 'const Client = globalThis.__Client;').replace("'./read.mjs'", JSON.stringify(new URL('../paisley/read.mjs', import.meta.url).href));
  let conns = 0;
  globalThis.__Client = class { constructor() { conns++; Object.assign(this, db([row('9001', 'RM1', 4, 'Each')])); const q = this.query; this.query = (s, p) => s === TYPES_SQL ? { rows: [{ code: '9001', type: 'WIP' }] } : q.call(this, s, p); } on() {} async connect() {} async end() {} };
  const w = (await import('data:text/javascript,' + encodeURIComponent(entry))).default;
  const get = async (p, method = 'GET') => { const r = await w.fetch(new Request('https://paisley' + p, { method }), { PAISLEY_DB: {} }); return [r.status, await r.json()]; };
  eq((await get('/committed'))[1].items, { 9001: { committed: 4, uom: 'Each' } }, 'GET /committed answers as before');
  eq(await get('/types?items=9001,9002'), [200, { ok: true, types: { 9001: ['WIP'], 9002: [] } }], 'GET /types answers for the items named');
  conns = 0;
  eq([(await get('/types'))[0], (await get("/types?items=1'"))[0], (await get('/types?items=9001', 'POST'))[0], (await get('/item'))[0], conns], [400, 400, 404, 404, 0], 'anything else is refused before the database is opened');
}

const toml = fs.readFileSync(path.join(repo, 'paisley/wrangler.toml'), 'utf8').replace(/^\s*#.*$/gm, ''), src = fs.readFileSync(path.join(repo, 'paisley/worker.mjs'), 'utf8');
eq([/^workers_dev = false$/m.test(toml), /^preview_urls = false$/m.test(toml), /route/.test(toml)], [true, true, false], 'no public address');
eq(/predeploy-check\.sh/.test(toml), true, 'the deploy guard is on');
eq(/postgres(ql)?:\/\/|password\s*[:=]|rds\.amazonaws/i.test(toml + src + SQL + TYPES_SQL), false, 'no login or database address in the repo');
const main = fs.readFileSync(path.join(repo, 'wrangler.toml'), 'utf8');
eq(/\[\[services\]\]\nbinding = "PAISLEY"\nservice = "retjg-paisley"/.test(main) && /^name = "retjg-paisley"$/m.test(toml), true, 'the Hub\'s binding names this worker');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
