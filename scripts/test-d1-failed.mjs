// d1Failed(): a D1 call that throws says which kind of failure it was (Brian, 2026-12-14).
//
// WHAT THIS PROTECTS. The Discounts page read "The discount record is not available (migration-089)"
// with migration-089 in place: the catch around the read gave every D1 error that label, and what the
// database said reached no log. The same catch-all stood in front of item-lines, bin-split,
// ticket-sizes (two reads) and the discount-names save. Every one of them, driven through worker.fetch:
//   1. a D1 error that is not a missing table → 503 DB_ERROR, blames no migration, keeps `detail`,
//      and is console.error'd under the endpoint's tag (Workers Logs);
//   2. "no such table" → 503 NOT_MIGRATED naming the migration, also logged.
// The discounts, discount-classes and returns reads are covered the same way in test-discount-record §11.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, ctx, req, applyMigrationAlters } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const worker = await loadWorker(repo);
const { db, env } = makeEnv(repo);
for (const m of ['063', '064', '078', '089']) db.exec(fs.readFileSync(path.join(repo, `migration-${m}.sql`), 'utf8'));
applyMigrationAlters(db, repo);
const D = '2026-10-14';

const prepare = env.DB.prepare, batch = env.DB.batch, consoleError = console.error, logged = [];
const failing = (msg) => {
  const boom = async () => { throw new Error(msg); };
  const stmt = { all: boom, first: boom, run: boom, raw: boom };
  return { ...stmt, bind: () => stmt };
};
// [tag, request, which statement fails (by its SQL), the migration a missing table names, a write?]
const CASES = [
  ['item-lines', () => req(`/?action=item-lines&store=BL1&from=${D}&to=${D}`, { user: 'u-su' }), /\bFROM item_day_lines\b/, 'migration-078'],
  ['bin-split', () => req(`/?action=bin-split&store=BL1&from=${D}&to=${D}`, { user: 'u-su' }), /\bFROM item_day_lines\b/, 'migration-078'],
  ['ticket-sizes', () => req(`/?action=ticket-sizes&store=BL1&from=${D}&to=${D}`, { user: 'u-su' }), /\bFROM discount_lines\b/, 'migration-063, 064, 078 or 089'],
  // The second read, reached only when the first succeeds.
  ['ticket-sizes', () => req(`/?action=ticket-sizes&store=BL1&from=${D}&to=${D}`, { user: 'u-su' }), /HAVING sold_lines > 0/, 'migration-063 or 064'],
  ['discount-classes', () => req('/?action=discount-classes', { user: 'u-su', method: 'POST', body: { name: '$5 off', class: 'manual' } }), null, 'migration-089', true],
];

console.error = (...a) => logged.push(a.join(' '));
try {
  for (const [tag, mk, hits, migration, write] of CASES) {
    const label = `${tag}${hits ? ` (${String(hits).slice(1, 30)})` : ' save'}`;
    const call = async (msg) => {
      if (write) env.DB.batch = async () => { throw new Error(msg); };
      else env.DB.prepare = (sql) => hits.test(sql) ? failing(msg) : prepare.call(env.DB, sql);
      logged.length = 0;
      const r = await worker.fetch(mk(), env, ctx);
      env.DB.prepare = prepare; env.DB.batch = batch;
      return { status: r.status, b: await r.json().catch(() => ({})) };
    };
    const lost = await call('D1_ERROR: Network connection lost.');
    eq([lost.status, lost.b.code], [503, 'DB_ERROR'], `${label}: a database error is a 503 DB_ERROR`);
    ok(lost.b.error && !/migration|not available|applied/i.test(lost.b.error), `${label}: and does not blame a migration — "${lost.b.error}"`);
    ok(new RegExp(`could not be ${write ? 'saved' : 'read'} just now`).test(lost.b.error || ''), `${label}: it says the ${write ? 'save' : 'read'} failed this time`);
    eq(lost.b.detail, 'D1_ERROR: Network connection lost.', `${label}: the response keeps what the database said`);
    ok(logged.some(l => l.includes(`[${tag}]`) && l.includes('Network connection lost')), `${label}: and the worker logs it`);

    const gone = await call('D1_ERROR: no such table: some_table: SQLITE_ERROR');
    eq([gone.status, gone.b.code], [503, 'NOT_MIGRATED'], `${label}: a missing table is NOT_MIGRATED`);
    ok((gone.b.error || '').includes(`(${migration} not applied)`), `${label}: and names ${migration} — "${gone.b.error}"`);
    ok(logged.some(l => l.includes(`[${tag}]`) && l.includes('no such table')), `${label}: also logged`);
  }
} finally {
  env.DB.prepare = prepare; env.DB.batch = batch;
  console.error = consoleError;
}
for (const [tag, mk] of CASES) eq((await worker.fetch(mk(), env, ctx)).status, 200, `${tag}: works again once D1 does`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
