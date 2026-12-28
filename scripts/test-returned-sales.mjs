// A sale that is later returned in full still counts on the day it was sold, and its refund
// counts once, on the day it was given.
//
// WHAT HAPPENED. When every item on an order is refunded, Clover sets that order's `total` to 0
// and leaves its payment alone. The app skipped every order totalling 0, so once a day was saved
// again after the return, the sale vanished from the day it was rung, while the refund was still
// subtracted on the day it was given: one return, taken off twice. Found 2026-12-28 checking the
// Hub against Clover's own reports. The nightly sweep saves each day again on the next two nights,
// so any full return inside that window did it.
//
// This drives the real worker with a Clover that returns orders in the shapes above: the stored
// day (`?action=snapshot`: daily_sales and the items: snapshot), the same day saved again by the
// register's clock (`?action=resnapshot-clienttime`, what the sweep runs), the live figure
// (`?store=`) and the hourly chart (`?action=hourly`).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
const r2 = (n) => Math.round(n * 100) / 100;

const worker = await loadWorker(process.argv[2] || repo);

const D1 = '2026-11-03', D2 = '2026-11-04';      // Tuesday, Wednesday; Eastern standard time
const at = (day, hhmm) => Date.parse(`${day}T${hhmm}:00-05:00`);

// `total` is what Clover reports NOW, after any refund; the payment keeps what was paid.
const sale = (id, day, hhmm, lines, tax, total, pay = {}) => {
  const net = lines.reduce((s, l) => s + l[1], 0);
  return {
    id, state: 'locked', paymentState: 'PAID', total: total ?? net + tax,
    createdTime: at(day, hhmm), clientCreatedTime: at(day, hhmm),
    payments: { elements: [{ id: 'p-' + id, amount: net + tax, taxAmount: tax, result: 'SUCCESS', createdTime: at(day, hhmm) + 1000, ...pay }] },
    lineItems: { elements: lines.map(([name, price], i) => ({ id: `${id}-${i}`, name, price, unitQty: 1000 })) },
  };
};
const refund = (order, day, hhmm, amount, taxAmount) => ({
  id: 'r-' + order, amount, taxAmount, createdTime: at(day, hhmm), orderRef: { id: order }, payment: { id: 'p-' + order, order: { id: order } },
});

const KEPT     = sale('O-KEPT', D1, '10:05', [['Sweater', 600], ['$4 Bin', 400]], 70);
const NEXTDAY  = sale('O-NEXTDAY', D1, '11:10', [['Sofa', 50000]], 3500, 0);          // returned in full on D2
const SAMEDAY  = sale('O-SAMEDAY', D1, '13:15', [['Boots', 2000]], 140, 0);           // returned in full at 4 PM
const PARTIAL  = sale('O-PARTIAL', D1, '14:20', [['Lamp', 2000], ['Rug', 1000]], 210, 2140);  // the $10 rug came back
// A card attempt that failed and one that was voided sit beside the payment that stood.
const RETRY    = sale('O-RETRY', D1, '14:40', [['Toy', 4000]], 280, 0);               // returned in full on D2
RETRY.payments.elements.unshift(
  { id: 'p-fail', amount: 4280, taxAmount: 280, result: 'FAIL', createdTime: at(D1, '14:40') },
  { id: 'p-void', amount: 4280, taxAmount: 280, result: 'SUCCESS', voided: true, createdTime: at(D1, '14:40') });
const VOIDED   = sale('O-VOIDED', D1, '15:00', [['Desk', 5000]], 350, 0, { voided: true });
const DECLINED = sale('O-DECLINED', D1, '15:05', [['Desk', 5000]], 350, 0, { result: 'FAIL' });
const FREE     = { id: 'O-FREE', state: 'locked', total: 0, createdTime: at(D1, '15:10'), lineItems: { elements: [{ id: 'f1', name: 'Sweater', price: 0, unitQty: 1000 }] } };
const DAY2     = sale('O-DAY2', D2, '12:00', [['Dresser', 100000]], 7000);

const ORDERS = [KEPT, NEXTDAY, SAMEDAY, PARTIAL, RETRY, VOIDED, DECLINED, FREE, DAY2];
const REFUNDS = [
  refund('O-SAMEDAY', D1, '16:00', 2140, 140),
  refund('O-PARTIAL', D1, '16:30', 1070, 70),
  refund('O-NEXTDAY', D2, '12:30', 53500, 3500),
  refund('O-RETRY', D2, '12:45', 4280, 280),
];
let orders = ORDERS, refunds = REFUNDS;

globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  const J = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (!url.hostname.endsWith('clover.com')) throw new Error('unexpected outbound fetch: ' + url.href.slice(0, 120));
  const one = url.pathname.match(/\/orders\/([^/]+)$/);
  if (one) return J(orders.find(o => o.id === one[1]) || {});
  const first = (url.searchParams.get('offset') || '0') === '0';
  const filters = url.searchParams.getAll('filter');
  const lo = Number((filters.find(f => f.startsWith('createdTime>=')) || '>=0').split('>=')[1]);
  const hi = Number((filters.find(f => f.startsWith('createdTime<')) || '<Infinity').split('<')[1]);
  // Nothing after "now": the live route asks for everything since midnight, with no end.
  const page = (list) => J({ elements: first ? list.filter(o => o.createdTime >= lo && o.createdTime < hi && o.createdTime <= Date.now()) : [] });
  if (url.pathname.endsWith('/orders')) return page(orders);
  if (url.pathname.endsWith('/refunds')) return page(refunds);
  return J({ elements: [] });   // credits (manual refunds), the category map
};

const fresh = () => {
  const { db, env } = makeEnv(process.argv[2] || repo);
  env.BL1_MERCHANT_ID = 'M1';
  env.BL1_API_TOKEN = 'clover-token-bl1';
  db.exec('DELETE FROM daily_sales');
  return { db, env };
};
const run = async (env, r) => {
  const pending = [];
  const res = await worker.fetch(r, env, { waitUntil: (p) => pending.push(Promise.resolve(p)), passThroughOnException() {} });
  const body = await res.json();
  await Promise.allSettled(pending);
  return { status: res.status, body };
};
const liveAt = async (env, day, hhmm) => {
  const RealDate = Date, NOW = at(day, hhmm);
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
  try { return await run(env, req(`/?store=BL1&since=${at(day, '00:00')}`, { user: 'u-su' })); }
  finally { globalThis.Date = RealDate; }
};
const row = (db, day) => db.prepare('SELECT total, retail, bin, order_count FROM daily_sales WHERE store = ? AND date = ?').get('BL1', day);

// ── 1. The stored days ───────────────────────────────────────────────────────
// D1 rang 10 + 500 + 20 + 30 + 40 = $600 over five paid orders, and gave back 20 + 10 that day = $570.
// D2 rang $1,000 and gave back D1's $500 and $40 = $460.
{
  const { db, env } = fresh();
  const snap = async (day) => {
    const { status } = await run(env, req(`/?action=snapshot&store=BL1&date=${day}`, { method: 'POST', secret: env.SNAPSHOT_SECRET }));
    eq(status, 200, `snapshot ${day}: runs`);
    return JSON.parse(await env.SALES_SNAPSHOTS.get(`items:bl1:${day}`) || 'null');
  };
  const s1 = await snap(D1), s2 = await snap(D2);
  const a = row(db, D1), b = row(db, D2);
  eq([a?.total, a?.order_count], [570, 5], 'sale day: $600 sold less the $30 given back that day, over five paid orders');
  eq([a?.retail, a?.bin], [566, 4], 'sale day: retail and bin sum to it');
  eq(b?.total, 460, 'return day: $1,000 sold less the $540 given back');
  eq(r2((a?.total || 0) + (b?.total || 0)), 1030, 'both days: each return comes off once, not twice');

  const cat = (s, name) => s?.categories?.find(c => c.category === name);
  eq([s1?.totals?.netSales, s2?.totals?.netSales], [570, 460], 'items: snapshots net the same two days');
  eq([cat(s1, 'Furniture')?.gross, cat(s1, 'Furniture')?.netSales], [500, 500], 'items: the returned sofa is still $500 of Furniture on the day it sold');
  const shoes = cat(s1, 'Softline - Shoes');
  eq([shoes?.gross, shoes?.refunds, shoes?.netSales], [20, -20, 0], 'items: the same-day return nets to zero inside its own category');
  ok(!cat(s1, 'Refund'), 'items: and is not filed under an unnamed "Refund"');
  eq([cat(s2, 'Furniture')?.gross, cat(s2, 'Furniture')?.refunds], [1000, -500], 'items: the return day takes the $500 off Furniture');
  eq(cat(s1, 'Hardlines')?.netSales, 40, 'items: a failed and a voided card attempt add nothing to the toy that was paid for once');
}

// ── 2. The same days, saved again after the returns ──────────────────────────
{
  const { db, env } = fresh();
  const { status } = await run(env, req(`/?action=resnapshot-clienttime&store=BL1&start=${D1}&end=${D2}&look=2`, { method: 'POST', secret: env.SNAPSHOT_SECRET }));
  eq(status, 200, 'saved again: runs');
  eq([row(db, D1)?.total, row(db, D1)?.order_count, row(db, D2)?.total], [570, 5, 460], 'saved again: the sweep\'s own path gives the same two days');
}

// ── 3. The live figure ───────────────────────────────────────────────────────
{
  const { db, env } = fresh();
  const { status, body } = await liveAt(env, D1, '17:00');
  eq(status, 200, 'live: the route answers');
  eq([body.aggregate?.total, body.aggregate?.orderCount], [570, 5], 'live: the same $570 over five orders as the stored day');
  eq(r2(body.binNet + body.retailNet), 570, 'live: the item split sums to it');
  eq(row(db, D1)?.total, 570, 'live: and it is what gets saved');
}
// The only sale so far today came straight back. The item split is $0, so the total falls back
// to the order-level sum, which must take the refund off too.
{
  orders = [SAMEDAY]; refunds = [REFUNDS[0]];
  const { env } = fresh();
  const { body } = await liveAt(env, D1, '17:00');
  eq(body.aggregate?.total, 0, 'live: a day whose only sale was returned is $0, not the sale and not minus it');
  orders = ORDERS; refunds = REFUNDS;
}

// ── 4. The hourly chart keeps its own rule ──────────────────────────────────
// It shows each hour's sales less what has come back from them, and subtracts no refunds
// separately, so a fully returned sale is $0 there: never doubled, and never counted in full.
{
  const { env } = fresh();
  const { body } = await run(env, req(`/?action=hourly&store=BL1&date=${D1}`, { user: 'u-su' }));
  const h = body.hours || [];
  eq([r2(h[10]), r2(h[11]), r2(h[13])], [10, 0, 0], 'hourly: the fully returned sales add nothing to their hours');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
