// South Bend (BL2) closed for good after Mon 2026-12-28. Its sales stay in every figure that covers
// a day it was open; from Dec 29 it is not reported, not warned about and not projected.
// Driven through the real worker.fetch. Every figure below was worked out by hand:
//   the four open stores sell 100 a day; South Bend sold 50 a day through Dec 28.
//   Plan 100 a day per store, South Bend's ending Dec 26 like the real Sheet's.
process.env.TZ = 'UTC';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, ctx, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const sends = [];
globalThis.fetch = async (url, opts = {}) => {
  if (String(url) === 'https://api.resend.com/emails') { sends.push(JSON.parse(opts.body)); return new Response('{"id":"m"}', { status: 200 }); }
  throw new Error(`unexpected network call: ${url}`);
};
const worker = await loadWorker(repo);
const OPEN = ['BL1', 'BL4', 'BL14', 'BL16'];

const h = makeEnv(repo);
h.env.RESEND_API_KEY = 'test-key'; h.env.MORNING_BRIEFING_KEY = 'k-test';
h.db.exec('CREATE TABLE IF NOT EXISTS notification_log (id TEXT PRIMARY KEY, user_id TEXT, type TEXT, event_type TEXT, status TEXT, error TEXT, provider_message_id TEXT, created_at TEXT)');
h.db.exec('DELETE FROM daily_sales');
const ins = h.db.prepare('INSERT INTO daily_sales (store, date, total, retail, bin, budget, order_count, snapshot_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
for (let t = Date.UTC(2026, 10, 29); t <= Date.UTC(2027, 0, 9); t += 86400000) {
  const d = new Date(t).toISOString().slice(0, 10);
  for (const s of OPEN) ins.run(s, d, 100, 60, 40, 100, 5, d + 'T23:55:00Z');
  if (d <= '2026-12-28') ins.run('BL2', d, 50, 30, 20, d <= '2026-12-26' ? 100 : null, 2, d + 'T23:55:00Z');
}
const email = async (qs) => {
  const r = await worker.fetch(req('/?action=preview-daily-summary&' + qs, { user: 'u-su' }), h.env, ctx);
  const html = await r.text();
  // Each table by its heading: the store names in it and the All Stores sales under them.
  const at = ['Week to date', 'Yesterday', 'Month to date'].map(t => html.indexOf('>' + t + '<'));
  const part = (i) => html.slice(at[i], at[i + 1] > 0 ? at[i + 1] : undefined);
  const total = (p) => (p.match(/(?:All Stores|My Stores|Total)<\/td>\s*<td[^>]*>([^<]*)</) || [])[1] || null;
  return { status: r.status, html, found: at.every(i => i > 0), tables: [0, 1, 2].map(i => ({ sb: part(i).includes('South Bend</td>') || /South Bend<sup/.test(part(i)), total: total(part(i)) })),
    projected: (html.match(/Projected <strong>([^<]*)</) || [])[1] || null };
};

console.log('\nExecutive Summary');
{
  const e = await email('date=2026-12-28');                      // its last day: reported as ever
  ok(e.found, 'the three tables were found');
  eq(e.tables, [{ sb: true, total: '$900' }, { sb: true, total: '$450' }, { sb: true, total: '$12,600' }], 'Dec 28: South Bend is in all three tables');
}
{
  const e = await email('date=2026-12-30');
  // WTD Dec 27-30: 4 x 4 x 100 + 2 x 50. MTD: 4 x 30 x 100 + 28 x 50.
  eq(e.tables, [{ sb: true, total: '$1,700' }, { sb: false, total: '$400' }, { sb: true, total: '$13,400' }],
    'Dec 30: its sales stay in the week and the month; no $0 row for yesterday');
  // 1,700 + last week's Thu-Sat at the four open stores (1,200). With South Bend's 150 it would read 2,850 + 200.
  eq(e.projected, '$2,900', 'Dec 30: the full-week pace expects nothing more from it');
  ok(!e.html.includes('No sales data yet'), 'Dec 30: not warned about as a store with no data');
}
{
  h.db.prepare("UPDATE daily_sales SET total = 0, snapshot_time = NULL WHERE store = 'BL4' AND date = '2026-12-30'").run();
  const e = await email('date=2026-12-30');
  ok(e.html.includes('No sales data yet for Dupont on Wed, Dec 30'), 'control: an open store with no figure is still named, and only it');
  h.db.prepare("UPDATE daily_sales SET total = 100, snapshot_time = 'x' WHERE store = 'BL4' AND date = '2026-12-30'").run();
}
{
  const e = await email('date=2027-01-01');
  eq(e.tables, [{ sb: true, total: '$2,500' }, { sb: false, total: '$400' }, { sb: false, total: '$400' }],
    'Jan 1: in the week that holds Dec 27-28, out of January');
}
{
  const e = await email('date=2027-01-03');
  ok(e.status === 200 && !e.html.includes('South Bend'), 'Jan 3: not named anywhere');
  const pair = await email('date=2027-01-03&stores=BL1,BL2');
  ok(pair.html.includes('>Total</td>') && !pair.html.includes('My Stores'), 'Jan 3: a Coliseum + South Bend scope reads as one store');
  eq((await email('date=2026-12-28&stores=BL2')).status, 200, 'a South Bend-only scope still gets Dec 28');
  eq((await email('date=2026-12-29&stores=BL2')).status, 400, '...and has nothing to report from Dec 29');
}

console.log('\nRetail & Bins PDF');
{
  const pdf = async (d) => {
    const r = await worker.fetch(req(`/?action=retail-bins-pdf&date=${d}`, { user: 'u-su' }), h.env, ctx);
    return { status: r.status, text: Buffer.from(await r.arrayBuffer()).toString('latin1') };
  };
  const a = await pdf('2026-12-30'), b = await pdf('2027-01-03');
  ok(a.status === 200 && /South Bend \\\(closed\\\)/.test(a.text) && a.text.includes('4 stores'), `Dec 30: its row says closed and the page counts 4 stores (${a.status})`);
  ok(a.text.includes('$13,400'), 'Dec 30: month to date keeps its December');
  ok(b.status === 200 && !b.text.includes('South Bend') && b.text.includes('Coliseum'), `Jan 3: it is gone (${b.status})`);
}

console.log('\nWeekly digest');
{
  const digest = async (start, end) => {
    sends.length = 0;
    await worker.fetch(req(`/?action=send-weekly-digest&start=${start}&end=${end}`, { user: 'u-su', method: 'POST' }), h.env, ctx);
    return sends[0]?.html || '';
  };
  const a = await digest('2026-12-27', '2027-01-02'), b = await digest('2027-01-03', '2027-01-09');
  ok(/South Bend<\/td>\s*<td[^>]*>\$100\.00</.test(a), 'week of Dec 27: its two days are there');
  ok(b.includes('Coliseum') && !b.includes('South Bend'), 'week of Jan 3: it is gone');
}

console.log('\nToday\'s status');
{
  const RealDate = Date;
  const at = async (iso) => {
    globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(iso); } static now() { return new RealDate(iso).getTime(); } };
    try {
      const r = await worker.fetch(new Request('https://api.retjghub.com/?action=morning-briefing', { headers: { 'X-API-Key': 'k-test' } }), h.env, ctx);
      const s = ((await r.json()).stores || []).find(x => x.storeId === 'BL2') || {};
      return [s.reportingStatus, s.netSales];
    } finally { globalThis.Date = RealDate; }
  };
  eq(await at('2026-12-29T15:00:00Z'), ['reported', 50], 'the Dec 29 briefing reports Dec 28 as it sold');
  eq(await at('2026-12-30T15:00:00Z'), ['closed', 0], 'the Dec 30 briefing says closed, a real 0');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
