/**
 * "Week 1" happens twice in one calendar year: fiscal 2026's covers Jan 1–3, 2026 and fiscal
 * 2027's starts Dec 27, 2026. On 2026-12-29 the Retail Summary's T13 tab joined the two and showed
 * the whole year as one week, for every store. A week's year is now its Sunday's, on all its days,
 * so everything that reads or writes a `week-summary:` key names the same week.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const Real = Date;
let nowMs = Real.UTC(2026, 11, 29, 17);
globalThis.Date = class extends Real {
  constructor(...a) { if (a.length) super(...a); else super(nowMs); }
  static now() { return nowMs; }
};
const { loadWorker, makeEnv, ctx, req, blockNetwork } = await import('./lib/worker-harness.mjs');

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
console.warn = () => {}; console.error = () => {};

blockNetwork();
const worker = await loadWorker(repo);
const { db, env } = makeEnv(repo);
const KV = env.SALES_SNAPSHOTS;

// Every day from Dec 28, 2025, $100 of sales and $10 of budget per store, labelled 1..52 and then 1
// again from Dec 27, 2026. South Bend's last day is Dec 28, 2026. Dec 30 and 31 are budget only.
const day = (i) => new Real(Real.UTC(2025, 11, 28) + i * 864e5).toISOString().slice(0, 10);
const ins = db.prepare('INSERT INTO daily_sales (store,date,week,total,budget,order_count) VALUES (?,?,?,?,?,?)');
db.prepare('DELETE FROM daily_sales').run();
for (let i = 0; i < 369; i++) {
  const d = day(i), label = String(Math.floor(i / 7) % 52 + 1), sold = d <= '2026-12-29';
  ins.run('BL1', d, label, sold ? 100 : null, 10, sold ? 1 : null);
  if (d <= '2026-12-28') ins.run('BL2', d, label, 80, 10, 1);
}

const json = async (qs, init = {}) => JSON.parse(await (await worker.fetch(req('/?' + qs, { user: 'u-su', ...init }), env, ctx)).text());
const last = (b) => { const i = b.weeks.length - 1; return { week: b.weeks[i], ...b.dates[i], BL1: b.stores.BL1.netSales[i], BL2: b.stores.BL2.netSales[i], all: b.total.netSales[i], budget: b.total.budget[i] }; };
const daysOf = (k) => { const v = KV._map.get(k); return v ? JSON.parse(v).dates.join(',') : null; };
const WEEK1 = ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'];

/* ── T13 ───────────────────────────────────────────────────────────── */
{
  const w = last(await json('action=weekly-t13&end=2026-12-29'));
  ok(w.week === '1' && w.start === '2026-12-27', `the newest row is the new week 1 (${w.week}, ${w.start})`);
  ok(w.BL1 === 300, `Coliseum: three days, not the year (${w.BL1})`);
  ok(w.BL2 === 160, `South Bend's last two days are still in the week (${w.BL2})`);
  ok(w.all === 460 && w.budget === 70, `the total is those days and nothing else (${w.all} / ${w.budget})`);
}
{
  // What the nightly job stored on 2026-12-28, built from both week 1s.
  const bad = { store: 'BL1', week: '1', year: 2026, dates: ['2026-01-01', '2026-01-02', '2026-01-03', ...WEEK1], totals: { netSales: 36500 } };
  await KV.put('week-summary:bl1:1-2026', JSON.stringify(bad));
  ok(last(await json('action=weekly-t13&end=2026-12-29')).BL1 === 300, 'a stored summary that mixes two weeks is not used');
  await KV.put('week-summary:bl1:1-2026', JSON.stringify({ ...bad, dates: WEEK1, totals: { netSales: 777 } }));
  ok(last(await json('action=weekly-t13&end=2026-12-29')).BL1 === 777, 'one built from this week alone still is');
  await KV.delete('week-summary:bl1:1-2026');
}
{
  // The first week 1 began in 2025, and its stored summary stops at Dec 31.
  await KV.put('week-summary:bl1:1-2025', JSON.stringify({ dates: ['2025-12-28', '2025-12-29', '2025-12-30', '2025-12-31'], totals: { netSales: 400 } }));
  const b = await json('action=weekly-t13&end=2026-12-29&weeks=53');
  ok(b.weeks.length === 53 && b.dates[0].start === '2025-12-28', `53 weeks reach back to it (${b.weeks.length}, ${b.dates[0].start})`);
  ok(b.stores.BL1.netSales[0] === 700, `and it has all seven of its days (${b.stores.BL1.netSales[0]})`);
  ok(b.stores.BL1.netSales.slice(0, 52).every(n => n === 700), 'as does every finished week');
  await KV.delete('week-summary:bl1:1-2025');
}
{
  const w = last(await json('action=weekly-t13&endWeek=1&year=2026'));
  ok(w.start === '2026-12-27' && w.BL1 === 300, `endWeek=1&year=2026 is that same week (${w.start}, ${w.BL1})`);
  const s = await json('action=weekly-summary&week=1&year=2026');
  ok(s.dates.join() === WEEK1.join(), `so is weekly-summary's single-week mode (${s.dates})`);
}

/* ── What is stored, over New Year ─────────────────────────────────── */
{
  const r = await json('action=rebuild-week-summaries&year=2026', { method: 'POST' });
  ok(r.weekLabels.at(-1) === '1' && r.weekLabels.length === 13, `the rebuild button reaches the current week (${r.weekLabels})`);
  ok(daysOf('week-summary:bl1:1-2026') === WEEK1.join(), `from its own days (${daysOf('week-summary:bl1:1-2026')})`);
}
{
  nowMs = Real.UTC(2027, 0, 1, 17);
  ins.run('BL1', '2027-01-01', '1', 100, null, 1);
  const r = await json('action=manual-override', { method: 'POST', body: { markOverride: false, entries: [{ store: 'BL1', date: '2027-01-01', labor_hours: 5 }] } });
  ok(r.rebuilt.length === 1 && r.rebuilt[0].year === '2026', `saving Jan 1's hours re-rolls the week that began Dec 27 (${JSON.stringify(r.rebuilt)})`);
  ok(daysOf('week-summary:bl1:1-2026') === [...WEEK1, '2027-01-01'].join(), 'with Jan 1 in it');
  ok(!KV._map.has('week-summary:bl1:1-2027'), 'and no second copy under 2027');
  ok(last(await json('action=weekly-t13&end=2027-01-01')).BL1 === 400, 'T13 reads all of it on Jan 1');
  const b = await json('action=rebuild-week-summaries&year=2027', { method: 'POST' });
  ok(b.weekLabels.length === 13 && b.weekLabels.at(-1) === '1' && b.weekLabels.at(-2) === '52', `the rebuild still covers 13 weeks in January (${b.weekLabels})`);
}
{
  // The nightly job on Jan 1, Eastern.
  for (const k of [...KV._map.keys()]) if (k.startsWith('week-summary:')) KV._map.delete(k);
  nowMs = Real.UTC(2027, 0, 2, 3, 55);
  const say = console.log; console.log = () => {};
  await worker.scheduled({ cron: '55 3 * * *', scheduledTime: nowMs }, env, { waitUntil: (p) => p.catch(() => {}), passThroughOnException() {} });
  console.log = say;
  ok(daysOf('week-summary:bl1:1-2026') === [...WEEK1, '2027-01-01'].join(), `the nightly job stores it under the same name (${[...KV._map.keys()].filter(k => k.startsWith('week-summary:bl1'))})`);
  ok(!KV._map.has('week-summary:bl1:1-2027'), 'and not under 2027');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
