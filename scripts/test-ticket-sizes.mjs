// ?action=ticket-sizes and the get_ticket_sizes tool: how many tickets' RETAIL-ONLY total is
// over a dollar threshold, per store and for the chain, from the receipt archive.
//
// WHAT THIS PROTECTS. Brian (2026-11-30): count transactions whose retail total is over $75,
// leaving out bins (the $1/$3/$8 XMAS buttons with them), live sales, gift cards and refunds;
// Seasonal and Custom Sales count; unmapped lines are left out by default and flagged; days the
// archive has not banked yet are named, never counted as 0. Each of those is a way the count can
// be wrong while looking right, so each has a ticket below built to catch it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadWorker, makeEnv, ctx, blockNetwork, stubWorkersRuntime, applyMigrationAlters, req, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const UP = 'test-briefing-key', MCP = 'test-mcp-key';
const main = await loadWorker(repo);
const { db, env: mainEnv } = makeEnv(repo);
mainEnv.MORNING_BRIEFING_KEY = UP;
for (const m of ['063', '064', '078', '089']) db.exec(fs.readFileSync(path.join(repo, `migration-${m}.sql`), 'utf8'));
applyMigrationAlters(db, repo); // payment_archive_items.code (migration-072)
blockNetwork();

// ── Seed ───────────────────────────────────────────────────────────────────
const pay = db.prepare(`INSERT INTO payment_archive (id, store, date, kind, order_id, amount, tax, banked_at) VALUES (?,?,?,?,?,?,?,'2026-10-24T08:00:00Z')`);
const line = db.prepare(`INSERT INTO payment_archive_items (store, date, order_id, seq, name, qty, price, refunded, code, banked_at) VALUES (?,?,?,?,?,?,?,?,?,'2026-10-24T08:00:00Z')`);
const day = db.prepare(`INSERT INTO payment_archive_days (store, date, rows, payments, gross, net, expected_net, complete, note, banked_at) VALUES (?,?,1,?,0,0,0,?,?,'2026-10-24T08:00:00Z')`);
const record = (store, date, items) => db.prepare(`INSERT INTO item_day_lines (store, date, snapshot_time, item_count, net, items_json, other_json) VALUES (?,?,?,?,0,?,'{}')`)
  .run(store, date, date + 'T23:55:00Z', items.length, JSON.stringify(items));
const discDay = db.prepare(`INSERT INTO discount_days (store, date, snapshot_time, apps, rows, total_cents, expected_cents, complete, note, source) VALUES (?,?,'t',1,1,?,NULL,?,NULL,'nightly')`);
const orderDisc = db.prepare(`INSERT INTO discount_lines (store, date, app_id, l2, l3, level, order_id, name, name_key, value_cents, lines, snapshot_time) VALUES (?,?,?,?,?,'order',?,'10% off','10% off',?,1,'t')`);

// How the app filed BL1's items (item_day_lines). "Mystery" was filed two ways: two items share
// its name and code, and the archive keeps no item id to tell them apart.
const HOME = ['FG BL HOME - KITCHEN', 'BL-10390-40'];
record('BL1', '2026-10-20', [
  { name: HOME[0], code: HOME[1], l2: 'Home', gross: 500 },
  { name: '$3 bin product', code: '$3 bin product', l2: 'Bin Products', gross: 300 },
  { name: '$3 XMAS', code: null, l2: 'Seasonal', gross: 90 },
  { name: 'Gift card', code: null, l2: 'Gift Cards', gross: 100 },
  { name: 'Adult Apparel', code: null, l2: 'Softline - Apparel', gross: 35 },
  { name: 'Custom thing', code: null, l2: 'Custom Sales', gross: 200 },
  { name: 'Mystery', code: 'BL-1', l2: 'Home', gross: 10 },
  { name: 'Mystery', code: 'BL-1', l2: 'Hardlines', gross: 30 },
  { name: HOME[0], code: HOME[1], l2: 'Refund', gross: 0 },   // the record of a RETURN of it: says nothing about what it is
]);

// One ticket: its payment(s), then its lines as [name, code, price, refunded].
let seq = 0;
function ticket(store, date, id, lines, { kind = 'payment', payments = 1, tax = 0 } = {}) {
  const total = lines.reduce((s, l) => s + l[2], 0);
  if (kind) for (let n = 0; n < payments; n++) pay.run(`${id}-p${n}`, store, date, kind, id, total / payments, tax);
  lines.forEach(([name, code, price, refunded = 0], i) => line.run(store, date, id, i, name, 1, price, refunded, code));
  seq++;
}
const D = '2026-10-20', D2 = '2026-10-21';
ticket('BL1', D, 'T1', [[...HOME, 80], ['$3 bin product', '$3 bin product', 3]]);           // retail 80 → over
ticket('BL1', D, 'T2', [[...HOME, 75]]);                                                     // exactly 75 → NOT over
ticket('BL1', D, 'T3', [['$3 bin product', '$3 bin product', 90]]);                          // bins only → not a retail ticket
ticket('BL1', D, 'T4', [['Gift card', null, 100], ['Adult Apparel', null, 10]]);             // a gift card is not retail → 10
ticket('BL1', D, 'T5', [['$3 XMAS', null, 90], ['Adult Apparel', null, 5]]);                 // XMAS buttons leave with the bins → 5
ticket('BL1', D, 'T6', [[...HOME, 100, 1], ['Adult Apparel', null, 20]]);                    // the refunded line is taken off → 20
ticket('BL1', D, 'T7', [[...HOME, 500]], { kind: 'void' });                                  // voided → never a ticket
ticket('BL1', D, 'T8', [[...HOME, 300]], { kind: null });                                    // never paid → never a ticket
ticket('BL1', D, 'T9', [['Custom thing', null, 200]]);                                       // Custom Sales count → over, 150+
ticket('BL1', D, 'T10', [['Zzz weird', null, 120]]);                                         // unmapped → left out unless included
ticket('BL1', D, 'T11', [['Refund', null, -50], [...HOME, 60]]);                             // a return rung on the ticket is not retail → 60
ticket('BL1', D, 'T13', [[...HOME, 40], ['FG BL HOME - KITCHEN', 'BL-10390-50', 50]], { payments: 2 }); // split tender, counted once → 90
ticket('BL1', D, 'T15', [['Mystery', 'BL-1', 76]]);                                          // filed two ways: most gross wins (Hardlines) → over
pay.run('T14-p0', 'BL1', D, 'payment', 'T14', 55, 3);                                        // a keyed amount: paid, no lines at all
ticket('BL1', D, 'T17', [[...HOME, 100, 1], ['$3 bin product', '$3 bin product', 3]]);     // its only retail line came back → not a retail ticket
ticket('BL1', D, 'T18', [[...HOME, -50], [...HOME, 90]]);                                    // an exchange: the return is taken off → 40
ticket('BL1', D2, 'T19', [['$8 XMAS', null, 80]]);                                           // an XMAS button the record never saw: still a bin
ticket('BL1', D2, 'T12', [['FG BL SEASONAL - CHRISTMAS - GM', 'BL-10377-30', 30]]);         // not in the record: its name is an L3 → Seasonal
ticket('BL1', '2026-10-25', 'T16', [[...HOME, 100]]);                                        // the next week (Sunday)
day.run('BL1', D, 16, 1, null);
day.run('BL1', D2, 2, 1, null);
day.run('BL1', '2026-10-22', 0, 0, 'net off by 6%');
day.run('BL1', '2026-10-25', 1, 1, null);
// BL2: a day banked with its payments but no lines (the item write failed), and a normal one.
pay.run('B1-p0', 'BL2', D, 'payment', 'B1', 99, 0);
day.run('BL2', D, 1, 1, null);
ticket('BL2', D2, 'B2', [[...HOME, 150]]);
day.run('BL2', D2, 1, 1, null);
// The discount record: BL1's 10-20 complete with a $8.30 order discount on T1 (whose lines come to
// $83, so its $80 of retail carries $8.00 of it); 10-21 has none, so net leaves that day out.
discDay.run('BL1', D, 830, 1);
orderDisc.run('BL1', D, 'A1', 'Home', 'FG BL HOME - KITCHEN', 'T1', 830);
discDay.run('BL2', D2, 0, 1);
// BL8 closed 2026-07-25, yet the nightly still banks its empty days: they are not days covered.
day.run('BL8', D, 0, 1, null);

const keyed = async (q) => { const r = await main.fetch(new Request('https://api.retjghub.com/' + q, { headers: { 'X-API-Key': UP } }), mainEnv, ctx); return { status: r.status, body: await r.json().catch(() => null) }; };
const asUser = async (q, user) => { const r = await main.fetch(req('/' + q, { user }), mainEnv, ctx); return { status: r.status, body: await r.json().catch(() => null) }; };
const store = (b, s) => b?.byStore?.find(x => x.store === s);
const core = (x) => x && [x.retailTickets, x.ticketsOverThreshold, x.pctOverThreshold, x.avgRetailTicket, x.retailSales];
const q = (extra = '') => `?action=ticket-sizes&store=BL1&from=${D}&to=${D2}${extra}`;

// ── Gross, the default ─────────────────────────────────────────────────────
{
  const { status, body: b } = await keyed(q());
  eq(status, 200, 'the key reads ticket-sizes');
  eq([b?.basis, b?.threshold, b?.grain, b?.unmapped], ['gross', 75, null, 'exclude'], 'basis, threshold and the rest are echoed back');
  eq(core(store(b, 'BL1')), [11, 4, 36.4, 62.36, 686],
    'BL1: 11 retail tickets, 4 over $75 (T1 80, T9 200, T13 90, T15 76) — not T2 at exactly 75, not the bins-only, voided, never-paid, unmapped or fully refunded ones');
  eq(store(b, 'BL1')?.histogram, { '0-25': 3, '25-50': 2, '50-75': 2, '75-100': 3, '100-150': 0, '150+': 1 },
    'histogram: T4 10, T5 5, T6 20 | T12 30, T18 40 | T2 75, T11 60 | T1, T13, T15 | — | T9');
  eq(store(b, 'BL1')?.refundedRetail, { tickets: 1, sales: 100 }, 'the refunded retail line is counted apart, not in the total (T6; T17 is no retail ticket)');
  eq(store(b, 'BL1')?.returnedRetail, { tickets: 1, sales: 50 }, 'and the item returned in an exchange (T18: 90 - 50 = 40)');
  eq(core(b?.chain), core(store(b, 'BL1')), 'one store: the chain is that store');
  eq(b?.mapping?.ambiguousItems, 1, 'Mystery was filed two ways and says so; a Refund filing (a return) does not count as a second way');
  eq(b?.lines?.retail?.Hardlines, { lines: 1, sales: 76 }, 'and took the L2 with the most gross (Hardlines)');
  eq(b?.lines?.retail?.Seasonal, { lines: 1, sales: 30 }, 'a key the record never saw is filed by its name (an L3) — Seasonal counts');
  eq(b?.lines?.notRetail?.['Bin Products ($N XMAS buttons)'], { lines: 2, sales: 170 }, 'the XMAS buttons (filed under Seasonal, or never filed) are shown with the bins');
  eq([b?.lines?.notRetail?.['Bin Products']?.sales, b?.lines?.notRetail?.['Gift Cards']?.sales], [96, 100], 'bins and gift cards, not retail');
  eq([b?.lines?.unmapped?.lines, b?.lines?.unmapped?.sales, b?.lines?.unmapped?.items?.[0]?.name], [1, 120, 'Zzz weird'], 'the unmapped line is named');
  eq([b?.mapping?.fromRecord, b?.mapping?.fromNameRules, b?.mapping?.unmapped], [18, 2, 1], 'mapping: lines from the record, from name rules, unmapped');
  eq(b?.nonItemTickets, { tickets: 1, amount: 52, byStore: { BL1: 1 } }, 'the keyed amount (paid, no lines) is flagged, before tax, and not a retail ticket');
  ok(!JSON.stringify(b?.lines).includes('Refund'), 'a negative line is not listed as a line sold');
  // Two cross-checks that do not re-derive the rules. Every line sold on a paid ticket lands in exactly
  // one of retail, not retail or unmapped, so together they are item-sales' sales for the same range;
  // and every retail line is on a retail ticket, so the tickets' gross adds up to the retail lines.
  const add = (side) => Object.values(side || {}).reduce((s, m) => s + m.sales, 0);
  const is = (await keyed(`?action=item-sales&store=BL1&from=${D}&to=${D2}`)).body;
  eq(Math.round((add(b?.lines?.retail) + add(b?.lines?.notRetail) + b?.lines?.unmapped?.sales) * 100),
    Math.round(is.items.reduce((s, i) => s + i.sales, 0) * 100), 'retail + not retail + unmapped = item-sales\' sales, to the cent');
  eq(Math.round(add(b?.lines?.retail) * 100), Math.round((b?.chain?.retailSales + b?.chain?.returnedRetail?.sales) * 100),
    'and the tickets\' retail totals plus the returns taken off them add up to the retail lines sold (gross)');
}
// ── Options ────────────────────────────────────────────────────────────────
{
  eq(core(store((await keyed(q('&unmapped=include'))).body, 'BL1')), [12, 5, 41.7, 67.17, 806], 'unmapped=include: T10 becomes a retail ticket, over; the $8 XMAS button (T19) does not');
  eq(store((await keyed(q('&threshold=74.99'))).body, 'BL1')?.ticketsOverThreshold, 5, 'threshold 74.99: T2 at 75 is over it');
  eq(store((await keyed(q('&threshold=200'))).body, 'BL1')?.ticketsOverThreshold, 0, 'threshold 200: T9 at exactly 200 is not');
  const n = (await keyed(q('&basis=net'))).body;
  eq(core(store(n, 'BL1')), [10, 3, 30, 64.8, 648],
    'net: T1 loses its $8 share of the order discount (80 → 72, no longer over); 10-21 has no discount record and is left out');
  eq([n?.coverage?.BL1?.withoutDiscountRecord, n?.coverage?.BL1?.daysCovered], [[D2], 1], 'and that day is named, and not counted as covered');
  const n3 = (await keyed(`?action=ticket-sizes&store=BL1&from=${D}&to=2026-10-22&basis=net`)).body?.coverage?.BL1;
  eq([n3?.withoutDiscountRecord, n3?.daysCovered], [[D2], 2], 'a banked day with no payments (10-22) needs no discount record, and is covered');
  eq((await keyed(q('&basis=gross'))).body?.coverage?.BL1?.withoutDiscountRecord, undefined, 'gross does not need the discount record');
  for (const bad of ['&threshold=-1', '&threshold=abc', '&threshold=100001', '&basis=after', '&grain=x', '&unmapped=maybe'])
    eq((await keyed(q(bad))).status, 400, `${bad} → 400`);
  eq((await keyed(q('&basis=NET'))).body?.basis, 'net', 'case does not matter');
}
// ── Periods and the chain ──────────────────────────────────────────────────
{
  const w = (await keyed(`?action=ticket-sizes&store=BL1&from=${D}&to=2026-10-25&grain=w`)).body;
  eq(w?.byStore?.map(x => [x.period, x.retailTickets, x.ticketsOverThreshold]), [['2026-10-24', 11, 4], ['2026-10-31', 1, 1]],
    'by week ending Saturday: Tue–Wed in one, Sunday 10-25 starts the next');
  const d = (await keyed(`?action=ticket-sizes&store=BL1&from=${D}&to=${D2}&grain=d`)).body;
  eq(d?.chain?.map(x => [x.period, x.retailTickets]), [[D, 10], [D2, 1]], 'by day, the chain per day');
  const m = (await keyed(`?action=ticket-sizes&store=BL1&from=${D}&to=2026-10-25&grain=m`)).body;
  eq(m?.byStore?.map(x => [x.period, x.retailTickets]), [['2026-10', 12]], 'by month');
  const all = (await keyed(`?action=ticket-sizes&from=${D}&to=${D2}`)).body;
  eq(all?.byStore?.map(x => x.store), ['BL1', 'BL2', 'BL4', 'BL8', 'BL14', 'BL16'], 'every store gets a row, in store order');
  eq(core(store(all, 'BL2')), [1, 1, 100, 150, 150], 'BL2: its one ticket');
  eq(core(store(all, 'BL4')), [0, 0, null, null, 0], 'a store with nothing reads 0 tickets, and no average or percent (unknown, not 0)');
  eq(core(all?.chain), [12, 5, 41.7, 69.67, 836], 'the chain adds the stores and recomputes the average and percent from the sums');
  const sum = (k) => all.byStore.reduce((s, x) => s + x.histogram[k], 0);
  eq(Object.keys(all.chain.histogram).map(sum), Object.values(all.chain.histogram), 'the chain histogram is the stores added');
  eq(all?.coverage?.BL2?.withoutLines, [D], 'BL2 10-20 was banked without its lines: named, not covered');
  eq([all?.coverage?.BL2?.daysCovered, all?.nonItemTickets?.byStore?.BL2], [1, undefined], 'and its tickets are not flagged as keyed amounts');
  eq([all?.coverage?.BL8?.closedFrom, all?.coverage?.BL8?.daysInRange, all?.coverage?.BL8?.daysCovered], ['2026-07-25', 0, 0], 'BL8 is closed: no days owed, and its banked empty day is not a day covered');
  eq((await keyed(`?action=ticket-sizes&from=${D}&to=${D2}&basis=net`)).body?.coverage?.BL8?.withoutDiscountRecord, [], 'nor a day missing its discount record');
}
// ── Coverage: banked, incomplete, missing, not banked yet ──────────────────
{
  const c = (await keyed(`?action=ticket-sizes&store=BL1&from=${D}&to=2026-10-23`)).body?.coverage?.BL1;
  eq([c?.daysInRange, c?.daysCovered, c?.incomplete, c?.missing, c?.notYetBanked], [4, 3, ['2026-10-22'], ['2026-10-23'], []],
    'four days: three banked (one incomplete), one owed and missing');
  const etToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const back = (n) => { const x = new Date(etToday + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() - n); return x.toISOString().slice(0, 10); };
  const r = (await keyed(`?action=ticket-sizes&store=BL1&from=${back(6)}&to=${etToday}`)).body?.coverage?.BL1;
  eq([r?.missing?.length, r?.notYetBanked], [3, [back(3), back(2), back(1), etToday]],
    'the last days are named as not banked YET (the nightly runs 3 days behind), apart from the missing ones');
}
// ── Who may read it ────────────────────────────────────────────────────────
{
  const mine = (await asUser(`?action=ticket-sizes&from=${D}&to=${D2}`, 'u-mgr1')).body;
  eq(mine?.byStore?.map(x => x.store), ['BL1'], 'a BL1 manager with no store gets BL1 only');
  eq((await asUser(`?action=ticket-sizes&store=BL2&from=${D}&to=${D2}`, 'u-mgr1')).status, 403, 'and cannot ask for BL2');
  eq((await asUser(q(), 'u-staff')).status, 403, 'staff are refused');
  eq((await keyed(q('&grain=w&basis=net'))).body, (await asUser(q('&grain=w&basis=net'), 'u-su')).body, 'the key answers exactly as a superuser does');
  eq((await keyed(`?action=ticket-sizes&store=BL1&from=2026-07-01&to=2026-10-01`)).status, 400, 'one store, 93 days → 400');
  eq((await keyed(`?action=ticket-sizes&from=2026-09-20&to=2026-10-21`)).status, 400, 'every store, 32 days → 400');
}
// ── The plan: no whole-table scan inside a loop; two round trips ───────────
{
  const seen = recordStatements(mainEnv);
  for (const g of ['', '&grain=d', '&basis=net&grain=w']) await keyed(`?action=ticket-sizes&from=${D}&to=${D2}` + g);
  ok(seen.length >= 8, 'statements were recorded');
  eq(nestedScans(db, seen), [], 'no ticket-sizes statement scans a whole table or CTE inside a loop');
  // 🛑 Fast locally is not fast on D1 if it rests on an index SQLite builds on the fly: D1 may not.
  const autos = [...new Set(seen)].filter(sql => /^\s*(WITH|SELECT)\b/i.test(sql))
    .flatMap(sql => db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(r => r.detail)).filter(d => /AUTOMATIC/.test(d));
  eq(autos, [], 'and none leans on an AUTOMATIC index');
  const batches = [], realBatch = mainEnv.DB.batch;
  mainEnv.DB.batch = async (st) => { batches.push(st.length); return realBatch(st); };
  try { await keyed(q()); } finally { mainEnv.DB.batch = realBatch; }
  eq(batches, [8], 'the first read is ONE batch of eight, so its counts agree with each other');
}

// ── The tool, through the MCP worker ───────────────────────────────────────
await stubWorkersRuntime();
const { default: mcp } = await import(pathToFileURL(path.join(repo, 'mcp', 'worker.mjs')).href);
const upstream = [];
const env = { MCP_KEY: MCP, REPORTING_API_KEY: UP,
  API: { fetch: async (r) => { upstream.push(new URL(r.url).searchParams); return main.fetch(r, mainEnv, ctx); } } };
let id = 1;
async function tool(name, args = {}) {
  const r = await mcp.fetch(new Request('https://mcp.retjghub.com/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + MCP },
    body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
  }), env, ctx);
  const res = (await r.json()).result;
  return res.isError ? { isError: true, text: res.content[0].text } : JSON.parse(res.content[0].text);
}
{
  const n = upstream.length;
  const t = await tool('get_ticket_sizes', { storeId: 'bl1', from: D, to: D2, threshold: 74.99, basis: 'net', bucket: 'week', unmapped: 'include' });
  eq([...upstream[n].entries()].sort(), [['action', 'ticket-sizes'], ['basis', 'net'], ['from', D], ['grain', 'w'], ['store', 'BL1'], ['threshold', '74.99'], ['to', D2], ['unmapped', 'include']],
    'calls ticket-sizes with every argument, the store upper-cased and the bucket as a grain');
  eq([t.bucket, t.basis, t.threshold, t.grain, t.ok], ['week', 'net', 74.99, undefined, undefined], 'the bucket named as given; no grain or ok');
  eq(t.byStore?.map(x => [x.period, x.retailTickets, x.ticketsOverThreshold]), [['2026-10-24', 11, 5]], 'net, $74.99, unmapped included: T1 72 out, T2 and T10 in');
  eq(Object.keys(t.coverage?.BL1 || {}), ['daysInRange', 'daysCovered', 'withoutDiscountRecord'], 'coverage keeps only what a store has');
  const plain = await tool('get_ticket_sizes', { storeId: 'BL1', from: D, to: D2 });
  eq([plain.bucket, core(plain.chain)], ['total', [11, 4, 36.4, 62.36, 686]], 'no bucket: total, $75, gross');
  const before = upstream.length;
  ok((await tool('get_ticket_sizes', { storeId: 'BL1', from: D, to: D2, threshold: '75' })).isError && upstream.length === before, 'a threshold given as text is refused before any call');
  ok((await tool('get_ticket_sizes', { from: '2026-09-20', to: '2026-10-21' })).isError && upstream.length === before, 'a chain range over 31 days is refused before any call');
  ok((await tool('get_ticket_sizes', { storeId: 'BL1', from: D })).isError, 'from and to are required');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
