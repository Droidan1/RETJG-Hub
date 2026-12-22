// The retjg-paisley worker (paisley/): SAP's committed quantities, read out of Paisley's live database.
//
// WHAT THIS PROTECTS.
//   - It can only read: every statement it sends is on a short list, inside a READ ONLY transaction the database has
//     confirmed, always rolled back. If the database does not confirm, nothing is selected.
//   - RM1 only, committed and unit only: no names, no on-hand, no other warehouse.
//   - No public address, and no login in the repo.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCommitted, SQL } from '../paisley/read.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; console.log(`  FAIL: ${m}, expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); } };
const at = (s) => new Date(`2026-12-22T14:${s}Z`);
const row = (item_code, whs_code, commited, uom, when = '46:30') => ({ read_at: at('51:00'), item_code, whs_code, commited, uom, created_at: at(when) });
const db = (rows, { ro = 'on', boom = null } = {}) => ({ sent: [], async query(q) {
  this.sent.push(q);
  if (q === 'SHOW transaction_read_only') return { rows: [{ transaction_read_only: ro }] };
  if (q === SQL) { if (boom) throw boom; return { rows }; }
  return { rows: [] };
} });

const d = db([row('9001', 'RM1', 40, 'Each'), row(' 9001 ', 'RM1', 2, 'Each'), row('9001', 'FW2', 500, 'Each'), row('9002', 'RM1', null, null, '46:56'), row('9003', 'AD1', 7, 'Pallet'), row(null, 'RM1', 9, 'Each')]);
eq(await readCommitted(d), { ok: true, readAt: '2026-12-22T14:51:00.000Z', loadedAt: '2026-12-22T14:46:56.000Z', rows: 6, items: { 9001: { committed: 42, uom: 'Each' }, 9002: { committed: 0, uom: '' } } }, 'RM1 only, added up per item, with the newest row\'s time and every row counted');
eq(d.sent, ['BEGIN TRANSACTION READ ONLY', 'SHOW transaction_read_only', "SET LOCAL statement_timeout = '10s'", SQL, 'ROLLBACK'], 'exactly these statements, in a read-only transaction that is rolled back');
eq(/^SELECT /.test(SQL) && !/;|\b(insert|update|delete|truncate|drop|alter|create|grant|copy|into)\b/i.test(SQL), true, 'the one query is a plain SELECT');
eq(await readCommitted(db([])), { ok: true, readAt: null, loadedAt: null, rows: 0, items: {} }, 'an emptied table is reported as 0 rows');
{ const x = db([], { ro: 'off' }); let code = null; try { await readCommitted(x); } catch (e) { code = e.code; } eq([code, x.sent.includes(SQL), x.sent.at(-1)], ['NOT_READ_ONLY', false, 'ROLLBACK'], 'not confirmed read-only: nothing is selected'); }
{ const x = db([], { boom: new Error('gone') }); let m = null; try { await readCommitted(x); } catch (e) { m = e.message; } eq([m, x.sent.at(-1)], ['gone', 'ROLLBACK'], 'a failed read still rolls back, and is reported'); }

const toml = fs.readFileSync(path.join(repo, 'paisley/wrangler.toml'), 'utf8').replace(/^\s*#.*$/gm, ''), src = fs.readFileSync(path.join(repo, 'paisley/worker.mjs'), 'utf8');
eq([/^workers_dev = false$/m.test(toml), /^preview_urls = false$/m.test(toml), /route/.test(toml)], [true, true, false], 'no public address');
eq(/predeploy-check\.sh/.test(toml), true, 'the deploy guard is on');
eq(/postgres(ql)?:\/\/|password\s*[:=]|rds\.amazonaws/i.test(toml + src + SQL), false, 'no login or database address in the repo');
const main = fs.readFileSync(path.join(repo, 'wrangler.toml'), 'utf8');
eq(/\[\[services\]\]\nbinding = "PAISLEY"\nservice = "retjg-paisley"/.test(main) && /^name = "retjg-paisley"$/m.test(toml), true, 'the Hub\'s binding names this worker');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
