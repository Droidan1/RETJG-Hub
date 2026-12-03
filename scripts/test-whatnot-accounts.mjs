// A second Whatnot account (2026-12-03): WHATNOT_API_TOKEN_2 alongside WHATNOT_API_TOKEN.
//
// WHAT THIS PROTECTS. Brian (2026-12-03): "We have another Whatnot account ... add it to the current
// Whatnot card and add the amount together, just separate the shows as we do today." Its shows are
// filed by the same start-time rule (before 3:30 PM Eastern = BL1, later = BL14). So:
//   - each account is read only with its own token: Whatnot answers 404 to another seller's show,
//     order or product, so a call with the wrong token loses data (a show kept as `removed`, a product
//     remembered as deleted). The stub counts every such call, and there must be none;
//   - the original account's scheduled shows survive the second account's sweep (the bug the
//     `account` column exists to prevent);
//   - each account has its own order watermark, backfill and financial report;
//   - the store-day totals are both accounts' shows added together, and every show is its own row;
//   - one account's failure never stops the other's sync;
//   - Money back is "covered through" a day only once every account's report covers it;
//   - before migration-099 the second token is not used at all, and the original syncs as before.
// A stubbed Whatnot API stands in for api.whatnot.com. The figures are made up: this repo is public.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, ctx, blockNetwork, applyMigrationAlters, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const worker = await loadWorker(repo);
blockNetwork();
const blocked = globalThis.fetch;
const sql = (m) => fs.readFileSync(path.join(repo, `migration-${m}.sql`), 'utf8');

// ── Two sellers ─────────────────────────────────────────────────────────────
// December is EST (UTC-5): 3:30 PM Eastern = 20:30Z.
const MAIN = 'wn_pat_tk_main', SECOND = 'wn_pat_tk_second';
const money = (a) => ({ amount: String(a), currency: 'USD' });
const order = (id, show, at, amt, status = 'completed') => ({ id, show_id: show, status, transaction_type: show ? 'auction' : 'buy_it_now',
  created_at: at, updated_at: at, buyer: { id: 'b-' + id, username: 'secret_buyer' }, amounts: { subtotal: money(amt), total: money(amt) } });
const SELLERS = {
  [MAIN]: {
    shows: [
      { id: 'm-a', title: 'Main morning', status: 'ended', scheduled_start_at: '2026-12-02T15:00:00Z', updated_at: 'u1' },   // 10 AM → BL1
      { id: 'm-b', title: 'Main night', status: 'ended', scheduled_start_at: '2026-12-02T23:00:00Z', updated_at: 'u1' },     // 6 PM → BL14
      { id: 'm-next', title: 'Main next week', status: 'scheduled', scheduled_start_at: '2026-12-05T15:00:00Z', updated_at: 'u1' },
    ],
    analytics: {
      'm-a': { calculation_status: 'CALCULATED', start_time: '2026-12-02T15:00:00Z', sales: money('100.00'), orders_count: 2, first_time_buyers_count: 1 },
      'm-b': { calculation_status: 'CALCULATED', start_time: '2026-12-02T23:00:00Z', sales: money('50.00'), orders_count: 1, first_time_buyers_count: 0 },
    },
    orders: [order('o-m1', 'm-a', '2026-12-02T15:10:00Z', 60), order('o-m2', 'm-a', '2026-12-02T15:20:00Z', 40), order('o-m3', 'm-b', '2026-12-02T23:10:00Z', 50)],
    product: 'p-m', category: 'Main Tops', tip: ['lt-m-tip', 'm-a', '5.00'],
  },
  [SECOND]: {
    shows: [
      { id: 's-c', title: 'Second Tuesday', status: 'ended', scheduled_start_at: '2026-12-01T17:00:00Z', updated_at: 'u1' },  // noon → BL1, still counting
      { id: 's-a', title: 'Second morning', status: 'ended', scheduled_start_at: '2026-12-02T16:00:00Z', updated_at: 'u1' },  // 11 AM → BL1
      { id: 's-b', title: 'Second evening', status: 'ended', scheduled_start_at: '2026-12-02T22:00:00Z', updated_at: 'u1' },  // 5 PM → BL14
      { id: 's-next', title: 'Second next week', status: 'scheduled', scheduled_start_at: '2026-12-06T23:00:00Z', updated_at: 'u1' },
    ],
    analytics: {
      's-a': { calculation_status: 'CALCULATED', start_time: '2026-12-02T16:00:00Z', sales: money('40.00'), orders_count: 1, first_time_buyers_count: 2 },
      's-b': { calculation_status: 'CALCULATED', start_time: '2026-12-02T22:00:00Z', sales: money('30.00'), orders_count: 1, first_time_buyers_count: 1 },
      's-c': { calculation_status: 'PENDING', start_time: '2026-12-01T17:00:00Z', sales: null },
    },
    // Show orders, then 60 profile-shop orders from mid-November: more than one page, and older than the
    // original account's newest order less 3 days, so a shared watermark would stop after one page.
    orders: [order('o-s1', 's-a', '2026-12-02T16:10:00Z', 40), order('o-s2', 's-b', '2026-12-02T22:10:00Z', 30),
      order('o-s3', 's-c', '2026-12-01T17:10:00Z', 5), order('o-s4', 's-c', '2026-12-01T17:20:00Z', 7.5),
      order('o-s5', 's-c', '2026-12-01T17:30:00Z', 3, 'cancelled'),
      ...Array.from({ length: 60 }, (_, n) => order('o-shop' + n, null, new Date(Date.parse('2026-11-10T15:00:00Z') + n * 3600e3).toISOString(), 1))],
    product: 'p-s', category: 'Second Bags', tip: ['lt-s-tip', 's-a', '2.00'],
  },
};
const owner = (pred) => Object.keys(SELLERS).find(t => pred(SELLERS[t]));
const showOwner = (id) => owner(s => s.shows.some(x => x.id === id));
const orderOwner = (id) => owner(s => s.orders.some(x => x.id === id));
const productOwner = (id) => owner(s => s.product === id);

// One page from `cursor` (an offset), Whatnot-style; newest first unless reverse=false.
const page = (list, q) => {
  const limit = Number(q.get('limit') || 10), from = Number(q.get('cursor') || 0);
  return { data: list.slice(from, from + limit), next_cursor: from + limit < list.length ? String(from + limit) : null };
};
const byTime = (l, k) => [...l].sort((a, b) => (a[k] < b[k] ? -1 : 1));
let calls = [], cross = [], reject = null, reportStatus = {}, nextReport = 1;
const reports = {};   // id → token
const res = (status, body, headers = {}) => new Response(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json', ...headers } });
const tipCsv = (t) => {
  const [id, show, amt] = SELLERS[t].tip;
  return 'ledger_transaction_id,transaction_type,transaction_completed_at_utc,transaction_amount,transaction_currency,livestream_id\r\n'
    + `${id},TIP,2026-12-02T20:00:00Z,${amt},USD,${show}\r\n`;
};
globalThis.fetch = async (u, init = {}) => {
  const s = String(u);
  if (!s.startsWith('https://api.whatnot.com/')) return blocked(u, init);
  const url = new URL(s), p = url.pathname.replace('/seller-api/rest/v2', ''), q = url.searchParams;
  const token = String((init.headers && init.headers.Authorization) || '').replace('Bearer ', '');
  calls.push({ token, path: (init.method || 'GET') + ' ' + p + (q.toString() ? '?' + q : '') });
  const me = SELLERS[token];
  if (!me || token === reject) return res(401, { type: 'unauthorized' });
  // A resource of the OTHER seller: Whatnot answers 404. Counted: the sync must never ask.
  const foreign = (ownerToken) => { if (ownerToken && ownerToken !== token) { cross.push(`${token} asked for ${p}`); return true; } return !ownerToken; };
  let m;
  if (p.startsWith('/files/')) {   // a report file on Whatnot's own host: needs the token of the report's account
    const id = p.split('/')[2];
    return reports[id] === token ? res(200, zlib.gzipSync(tipCsv(token)), { 'Content-Type': 'application/gzip' }) : (cross.push(`${token} downloaded ${p}`), res(404, {}));
  }
  if (p === '/shows') {
    const list = me.shows.filter(x => x.status === (q.get('status') || 'scheduled'));
    return res(200, page(q.get('reverse') === 'false' ? byTime(list, 'scheduled_start_at') : byTime(list, 'scheduled_start_at').reverse(), q));
  }
  if ((m = p.match(/^\/shows\/([^/]+)$/))) return foreign(showOwner(m[1])) ? res(404, {}) : res(200, me.shows.find(x => x.id === m[1]));
  if ((m = p.match(/^\/analytics\/shows\/([^/]+)$/))) {
    if (foreign(showOwner(m[1]))) return res(404, {});
    const a = me.analytics[m[1]];
    return a ? res(200, { show_id: m[1], ...a }) : res(404, {});
  }
  if (p === '/orders') return res(200, page(q.get('reverse') === 'false' ? byTime(me.orders, 'created_at') : byTime(me.orders, 'created_at').reverse(), q));
  if ((m = p.match(/^\/orders\/([^/]+)\/items$/))) {
    if (foreign(orderOwner(m[1]))) return res(404, {});
    const o = me.orders.find(x => x.id === m[1]);
    return res(200, { data: [{ id: 'i-' + o.id, order_id: o.id, quantity: 1, product_id: me.product, unit_price: o.amounts.subtotal,
      shipment_id: 'shp-' + o.id, purchased_item: { title: 'Item', sku: 'SKU-' + me.product } }], next_cursor: null });
  }
  if ((m = p.match(/^\/products\/([^/]+)$/))) {
    return foreign(productOwner(m[1])) ? res(404, {}) : res(200, { id: m[1], title: 'Product ' + m[1], category: { id: 'c-' + m[1], name: me.category } });
  }
  if (p === '/reports' && init.method === 'POST') {
    const id = `rep-${nextReport++}`;
    reports[id] = token;
    return res(201, { id, status: 'pending', report_url: null });
  }
  if ((m = p.match(/^\/reports\/([^/]+)$/))) {
    if (foreign(reports[m[1]])) return res(404, {});
    const done = (reportStatus[token] || 'completed') === 'completed';
    return res(200, { id: m[1], status: done ? 'completed' : 'pending', report_url: done ? `https://api.whatnot.com/files/${m[1]}/report.csv.gz` : null });
  }
  return res(404, {});
};

function freshEnv({ m099 = true, second = true } = {}) {
  const { db, env } = makeEnv(repo);
  for (const m of ['015', '031', '033', '084', '085', '086']) db.exec(sql(m));
  if (m099) applyMigrationAlters(db, repo);
  env.WHATNOT_API_TOKEN = MAIN;
  if (second) env.WHATNOT_API_TOKEN_2 = SECOND;
  return { db, env };
}
const RealDate = Date;
const runFor = async (env, iso) => {
  const at = new RealDate(iso);
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [at.getTime()])); } static now() { return at.getTime(); } };
  const waits = [], logs = [], real = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    await worker.scheduled({ cron: '0 * * * *', scheduledTime: at.getTime() }, env, { waitUntil: (p) => waits.push(p), passThroughOnException() {} });
    await Promise.allSettled(waits);
  } finally { console.log = real; globalThis.Date = RealDate; }
  const line = logs.find(l => l.startsWith('whatnot-sync:'));
  return line ? JSON.parse(line.slice('whatnot-sync:'.length)) : null;
};
const NOW = '2026-12-03T17:00:00Z';   // noon Eastern, Thu Dec 3

// ── 1. Both accounts, migration-099 applied ─────────────────────────────────
console.log('two accounts');
const { db, env } = freshEnv();
// A main show stored before the second account existed (account NULL = main): still main's.
db.prepare("INSERT INTO whatnot_shows (id,title,status,scheduled_start_at,show_date,store,updated_at,synced_at) VALUES ('m-next','Main next week','scheduled','2026-12-05T15:00:00Z','2026-12-05','BL1','u1','t')").run();
{
  calls = []; cross = [];
  const r = await runFor(env, NOW);
  ok(r && !r.error, 'run 1 has no error: ' + JSON.stringify(r && (r.error || r.skipped)));
  eq(cross, [], 'no call ever asks one account\'s token for the other account\'s show, order, product or report');
  eq(Object.keys(r.accounts || {}), ['main', 'second'], 'last_run has each account\'s own result');
  eq([r.accounts.main.orders, r.accounts.second.orders, r.orders], [3, 65, 68], 'every order of each account (the second\'s 65 = one page + its own backfill); the counts add up');
  eq([r.accounts.main.backfill, r.accounts.second.backfill, r.backfill], ['done', 'done', 'done'], 'each account backfilled on its own; the top-level backfill is main\'s');
  ok(calls.filter(c => c.token === SECOND).every(c => !c.path.includes('/shows/m-')) && calls.filter(c => c.token === MAIN).every(c => !c.path.includes('/shows/s-')),
    'each account\'s show sweep asks only about its own shows');
  eq(db.prepare("SELECT id, status, account FROM whatnot_shows WHERE id IN ('m-next', 's-next') ORDER BY id").all(),
    [{ id: 'm-next', status: 'scheduled', account: null }, { id: 's-next', status: 'scheduled', account: 'second' }],
    'the original account\'s scheduled show (stored before: account NULL = main) survives the second account\'s sweep, not kept as removed');
  eq(db.prepare("SELECT COALESCE(account, 'main') a, COUNT(*) n FROM whatnot_shows GROUP BY a ORDER BY a").all(),
    [{ a: 'main', n: 3 }, { a: 'second', n: 4 }], 'every show is tagged with its account');
  eq(db.prepare("SELECT account, COUNT(*) n FROM whatnot_orders GROUP BY account ORDER BY account").all(),
    [{ account: 'main', n: 3 }, { account: 'second', n: 65 }], 'every order is tagged with its account');
  eq(db.prepare("SELECT key FROM whatnot_sync WHERE key LIKE 'orders_backfill%' OR key LIKE 'ledger%' ORDER BY key").all().map(x => x.key),
    ['ledger', 'ledger:second', 'orders_backfill', 'orders_backfill:second'], 'the original keeps its state keys; the second has its own');
  eq(db.prepare("SELECT id, store, show_date FROM whatnot_shows WHERE status = 'ended' ORDER BY id").all().map(x => [x.id, x.store, x.show_date]),
    [['m-a', 'BL1', '2026-12-02'], ['m-b', 'BL14', '2026-12-02'], ['s-a', 'BL1', '2026-12-02'], ['s-b', 'BL14', '2026-12-02'], ['s-c', 'BL1', '2026-12-01']],
    'the second account\'s shows are filed by the same start-time rule: before 3:30 PM Eastern BL1, later BL14');
  const dump = JSON.stringify(['whatnot_shows', 'whatnot_orders', 'whatnot_order_items', 'whatnot_sync'].map(t => db.prepare(`SELECT * FROM ${t}`).all()));
  ok(!/secret_buyer/.test(dump), 'still no buyer stored from either account');
}
{
  // Run 2: items and products of the 10 backfilled orders, and the reports both accounts asked for.
  calls = []; cross = [];
  const r = await runFor(env, '2026-12-03T18:00:00Z');
  ok(r && !r.error, 'run 2 has no error: ' + JSON.stringify(r && r.error));
  eq(cross, [], 'run 2: still no call with the wrong token');
  eq(db.prepare("SELECT id, category_name, found FROM whatnot_products ORDER BY id").all(),
    [{ id: 'p-m', category_name: 'Main Tops', found: 1 }, { id: 'p-s', category_name: 'Second Bags', found: 1 }],
    'each product is read with its own account\'s token: found, with its category (never remembered as deleted)');
  eq(db.prepare('SELECT COUNT(*) n FROM whatnot_orders WHERE items_synced = 0').get().n, 0, 'every order of both accounts itemised');
  eq(db.prepare('SELECT id, amount FROM whatnot_ledger ORDER BY id').all(), [{ id: 'lt-m-tip', amount: 5 }, { id: 'lt-s-tip', amount: 2 }],
    'each account\'s financial report is downloaded with its own token and ingested');
  // Run 1's report windows ended at midnight UTC (the first window is day-aligned), so run 2 asked each
  // account for the next one; run 3 ingests it, and the reports then cover Dec 2 Eastern.
  const r3 = await runFor(env, '2026-12-03T18:30:00Z');
  eq([r3.accounts.main.ledger.status, r3.accounts.second.ledger.status, cross], ['ingested', 'ingested', []], 'run 3: both accounts\' next reports ingested');
}

// ── 2. The totals: both accounts added together, every show its own row ─────
{
  const cs = db.prepare("SELECT store, date, total, count FROM channel_sales WHERE channel = 'whatnot' AND date BETWEEN '2026-12-01' AND '2026-12-02' ORDER BY date, store").all();
  eq(cs.map(x => [x.store, x.date, x.total, x.count]), [
    ['BL1', '2026-12-01', 12.5, 1], ['BL14', '2026-12-01', 0, 0],
    ['BL1', '2026-12-02', 140, 2], ['BL14', '2026-12-02', 80, 2],
  ], 'store-day Whatnot sales = both accounts\' shows added (BL1 Dec 2: 100 + 40; BL14: 50 + 30); a show still counting uses its orders so far, the cancelled one left out');
  eq(db.prepare("SELECT store, date, auction FROM daily_sales WHERE date = '2026-12-02' AND store IN ('BL1', 'BL14') ORDER BY store").all().map(x => [x.store, x.auction]),
    [['BL1', 140], ['BL14', 80]], 'and into Bargain Lane\'s live sales (daily_sales.auction)');
  const sh = await (await worker.fetch(req('/?action=whatnot-shows&from=2026-12-01&to=2026-12-02', { user: 'u-su' }), env, ctx)).json();
  eq(sh.shows.map(x => x.showId).sort(), ['m-a', 'm-b', 's-a', 's-b', 's-c'], 'Whatnot Shows lists every show of both accounts, each its own row');
  eq(sh.days.map(d => [d.store, d.date, d.shows, d.sales]), [['BL1', '2026-12-01', 1, 12.5], ['BL1', '2026-12-02', 2, 140], ['BL14', '2026-12-02', 2, 80]],
    'and its days add both accounts');
}

// ── 3. Money back is covered only as far as every account's report ─────────
{
  const ledgerSync = async () => (await (await worker.fetch(req('/?action=live-sales&from=2026-12-01&to=2026-12-02', { user: 'u-su' }), env, ctx)).json()).ledgerSync;
  const through = (await ledgerSync()).through;
  ok(through && through >= '2026-12-03T05:00:00', 'both reports ingested: Money back is covered through ' + through);
  const pdf = async () => {
    const r = await worker.fetch(req('/?action=live-daily-pdf&date=2026-12-02', { user: 'u-su' }), env, ctx);
    return [...Buffer.from(await r.arrayBuffer()).toString('latin1').matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1]);
  };
  ok((await pdf()).includes('$7.00'), 'the daily PDF\'s tips are both accounts\' (5 + 2)');
  // The second account's cursor goes missing (a report it has not ingested yet): nothing reads as covered.
  const key = db.prepare("SELECT value FROM whatnot_sync WHERE key = 'ledger:second'").get().value;
  db.prepare("UPDATE whatnot_sync SET value = ? WHERE key = 'ledger:second'").run(JSON.stringify({ ...JSON.parse(key), cursor: null }));
  eq((await ledgerSync()).through, null, 'with one account\'s report not in yet, Money back is not "covered through" any day');
  ok((await pdf()).some(x => x.includes("not in Whatnot's report yet")), 'and the PDF\'s tips say not in the report yet, rather than show one account\'s');
  db.prepare("UPDATE whatnot_sync SET value = ? WHERE key = 'ledger:second'").run(key);
}

// ── 4. One account failing never stops the other ───────────────────────────
{
  SELLERS[MAIN].orders.push(order('o-m4', 'm-b', '2026-12-03T17:30:00Z', 9));
  reject = SECOND;
  const r = await runFor(env, '2026-12-03T19:00:00Z');
  reject = null;
  ok(/^second account: .*→ 401/.test(r.error || ''), 'the second token rejected: reported as the second account\'s error — ' + r.error);
  eq([r.complete, r.accounts.main.complete, r.accounts.second.complete], [false, true, false], 'the run is incomplete, the original account\'s part complete');
  eq(db.prepare("SELECT account FROM whatnot_orders WHERE id = 'o-m4'").get(), { account: 'main' }, 'and the original account still synced its new order');
}

// ── 4a. A second token Whatnot rejects from the start ──────────────────────
// Its sync stops at the first call, before its report step, so it has no report state at all. Money back
// must say the report did not come through (not "waiting" for good), and the original account's sales,
// orders and report go on.
{
  const { db: d, env: e } = freshEnv();
  reject = SECOND;
  try {
    await runFor(e, NOW);
    await runFor(e, '2026-12-03T18:00:00Z');
  } finally { reject = null; }
  const ls = (await (await worker.fetch(req('/?action=live-sales&from=2026-12-01&to=2026-12-02', { user: 'u-su' }), e, ctx)).json()).ledgerSync;
  eq([ls.through, /^Whatnot GET \/shows → 401/.test(ls.error || '')], [null, true], 'Money back: not covered, and it says the second account\'s calls failed — ' + JSON.stringify(ls));
  eq(d.prepare("SELECT total FROM channel_sales WHERE channel = 'whatnot' AND store = 'BL1' AND date = '2026-12-02'").get(), { total: 100 },
    'the original account\'s sales still land (BL1 Dec 2: its own 100)');
  ok(d.prepare("SELECT value FROM whatnot_sync WHERE key = 'ledger'").get(), 'and its report still runs');
}

// ── 4b. The two accounts share one call budget ─────────────────────────────
// The hourly cron's other jobs share the Worker's subrequest cap, so a second account must not double
// Whatnot's 400 calls an hour. The original account goes first; the second gets what it leaves.
{
  const { db: d, env: e } = freshEnv();
  // The original account is far behind: 300 orders waiting for their items, 100 waiting for shipments.
  const o = d.prepare("INSERT INTO whatnot_orders (id,show_id,status,created_at,order_date,subtotal,items_synced,synced_at,account) VALUES (?,NULL,'completed',?,'2026-11-20',1,?,'t','main')");
  const i = d.prepare("INSERT INTO whatnot_order_items (id,order_id,quantity,unit_price,synced_at,shipment_id) VALUES (?,?,1,1,'t',NULL)");
  for (let n = 0; n < 300; n++) o.run('bk-' + n, '2026-11-20T12:00:00Z', 0);
  for (let n = 0; n < 100; n++) { o.run('sh-' + n, '2026-11-20T11:00:00Z', 1); i.run('ish-' + n, 'sh-' + n); }
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => realTimeout(fn, 0, ...a);   // no pacing waits: 400 calls
  try {
    calls = []; cross = [];
    const r = await runFor(e, NOW);
    eq([r.calls, r.accounts.main.calls, r.accounts.main.complete], [400, 400, false], 'the original account behind: it spends the whole 400, and no more');
    eq([r.accounts.second.calls, r.accounts.second.complete, calls.filter(c => c.token === SECOND).length], [0, false, 0], 'so the second account waits an hour, making no call');
    calls = [];
    const r2 = await runFor(e, '2026-12-03T18:00:00Z');
    ok(r2.calls <= 400 && r2.accounts.second.calls > 0 && r2.accounts.second.complete, `once the original has caught up, the second account runs on what is left (${r2.accounts.main.calls} + ${r2.accounts.second.calls})`);
    eq(cross, [], 'and still no call with the wrong token');
  } finally { globalThis.setTimeout = realTimeout; }
}

// ── 5. Before migration-099: the second token is not used ──────────────────
console.log('before migration-099');
{
  const { db: d, env: e } = freshEnv({ m099: false });
  ok(!d.prepare('PRAGMA table_info(whatnot_shows)').all().some(c => c.name === 'account'), 'this database has no account column');
  calls = []; cross = [];
  const r = await runFor(e, NOW);
  ok(r && !r.error, 'no error: ' + JSON.stringify(r && r.error));
  eq(r.accounts?.second, { skipped: 'migration-099 not applied' }, 'the second account is skipped, and says why');
  eq(calls.filter(c => c.token === SECOND).length, 0, 'its token is never sent');
  eq([d.prepare('SELECT COUNT(*) n FROM whatnot_shows').get().n, d.prepare('SELECT COUNT(*) n FROM whatnot_orders').get().n], [3, 4],
    'the original account syncs as before (its 3 shows and 4 orders)');
}
{
  // Only the original token set: last_run has no per-account block, exactly as before.
  const { env: e } = freshEnv({ second: false });
  const r = await runFor(e, NOW);
  eq([r && r.error, r && 'accounts' in r, r && r.shows], [undefined, false, 3], 'one account: no `accounts` block, the original\'s figures');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
