// New bins, and ticket sales, on any day of the week (Brian, 2026-12-24: "universal and setup for any day of the week";
// "Do the samething for the bin start day … if we are closed on friday or just want to change the start of the bin on a
// Sunday"). Driven through the REAL worker.fetch on real sqlite, Resend faked at fetch, the clock pinned.
//
// What it pins (docs/plans/bin-tickets.md, "Any day of the week"):
// - 🛑 a store nobody changed reads exactly as before: every Friday, each weekday's own price
// - prices count from the start: one week moved, or a new start day, slides them; one-off days still win
// - one week moves up to three days, never onto a closed day, a day gone by, or past the week beside it
// - tickets follow the bin start, or are on picked weekdays; 🛑 a day somebody reserved never changes
// - before migration-122 the worker still sells tickets, and refuses only the new settings
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, failed = 0;
const ok = (c, m) => { if (c) { passed++; console.log('  ok   ' + m); } else { failed++; console.log('  FAIL ' + m); } };
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); ok(x === y, `${m}${x === y ? '' : ` (got ${x}, want ${y})`}`); };
async function section(name, fn) {
  console.log(`\n${name}`);
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.stack) || e).split('\n').slice(0, 2).join(' ')}`); }
}

const mail = [];
const worker = await loadWorker(repo);
globalThis.fetch = async (url, opts = {}) => {
  if (String(url) === 'https://api.resend.com/emails') { mail.push(JSON.parse(opts.body)); return new Response(JSON.stringify({ id: 'm' + mail.length }), { status: 200 }); }
  throw new Error('outbound fetch blocked: ' + String(url).slice(0, 60));
};
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); }, passThroughOnException() {} };
let NOW = 0;
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };

const KEY = 'site-key-for-tests-0123456789abcdef';
const all = (price) => [{ from: '00:00', price }];
const PRICES = { fri: [{ from: '00:00', price: 12 }, { from: '14:00', price: 9 }], sat: all(6), sun: all(4), mon: all(2), tue: all(1), wed: all(0.5) };
const HOURS = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map(d => [d, { open: '09:00', close: '20:00' }]));
const MANY = ['BL1', 'BL4', 'BL14', 'BL16'];
let db, env;
function fresh({ prices = PRICES, hours = HOURS, days = null } = {}) {
  ({ db, env } = makeEnv(repo));
  for (const m of ['093', '107', '108']) db.exec(fs.readFileSync(path.join(repo, `migration-${m}.sql`), 'utf8'));
  applyMigrationAlters(db, repo);
  Object.assign(env, { RESEND_API_KEY: 're_test', SITE_TICKETS_KEY: KEY, TICKETS_SIGNING_KEY: 'hub-only-signing-key' });
  const ss = db.prepare("INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at) VALUES (?, 'America/New_York', '{}', ?, ?, '{}', 1, 1, 'x')");
  for (const s of MANY) ss.run(s, JSON.stringify(hours), JSON.stringify(prices));
  db.prepare("INSERT INTO ticket_settings (store, enabled, capacity, max_per_order, opens_days_before, opens_at, closes_at, line_by, sale_days, revision, updated_at) VALUES ('BL1', 1, 50, 2, 1, '16:00', '08:30', '08:45', ?, 1, 'x')").run(days && JSON.stringify(days));
  mail.length = 0;
}
async function call(action, { user = 'u-admin', body, secret, qs = '' } = {}) {
  const r = await worker.fetch(req(`/?action=${action}${qs}`, { user: secret ? undefined : user, method: body ? 'POST' : 'GET', body, secret }), env, ctx);
  return { status: r.status, body: await r.json().catch(() => null) };
}
const get = async (p) => (await worker.fetch(new Request(`https://api.retjghub.com/public/v1/${p}`), env, ctx)).json();
const feed = (store = 'BL1') => get(`stores/${store}`);
async function site(route, body, ip = '198.51.100.7') {
  const r = await worker.fetch(new Request(`https://api.retjghub.com/public/v1/tickets/${route}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Site-Key': KEY, 'X-Client-IP': ip }, body: JSON.stringify(body) }), env, ctx);
  const out = { status: r.status, body: await r.json().catch(() => null) };
  await Promise.all(pending.splice(0));
  return out;
}
let n = 0;
const reserve = (date, over = {}) => { n++; return site('reserve', { store: 'BL1', date, qty: 1, name: 'Pat Smith', email: `pat${n}@example.com`, deals: false, formNonce: `nonce-0123456789-${n}`, siteOrigin: 'https://bargainlane.com', ...over }); };
const confirm = () => site('order', { token: /\/ticket\/([A-Za-z0-9_-]{43})/.exec(mail.at(-1).text)[1], siteOrigin: 'https://bargainlane.com' });
const bins = async (store = 'BL1') => (await call('store-settings', { qs: `&store=${store}` })).body;
const rev = (store = 'BL1') => db.prepare('SELECT revision AS r FROM store_settings WHERE store = ?').get(store).r;
const save = (body, user, store = 'BL1') => call('store-settings-save', { user, body: { store, expectedRevision: rev(store), ...body } });
const moveBins = (usual, to, store) => save({ binMove: { usual, to } }, undefined, store);
const startOn = (day, first, more = {}) => save({ binStart: { day, first }, ...more });
const sales = async (qs = '') => (await call('ticket-events', { qs: `&store=BL1${qs}` })).body.stores[0].fridays;
const list = async (qs) => (await sales(qs)).map(f => f.date);
const ticketSave = (over = {}) => call('ticket-settings-save', { body: { store: 'BL1', enabled: true, capacity: 50, maxPerOrder: 2, opensDaysBefore: 1, opensAt: '16:00', closesAt: '08:30', lineBy: '08:45',
  couponText: null, couponCode: null, expectedRevision: db.prepare("SELECT revision AS r FROM ticket_settings WHERE store = 'BL1'").get().r, ...over } });
const dayOff = (d, store = 'BL1') => db.prepare("INSERT INTO store_day_overrides (store, date, closed, created_by, created_at) VALUES (?, ?, 1, 'x', 'x')").run(store, d);
const priceOn = (d, p) => db.prepare("INSERT INTO store_day_overrides (store, date, closed, bin_prices_json, created_by, created_at) VALUES ('BL1', ?, 0, ?, 'x', 'x')").run(d, JSON.stringify(all(p)));
const tag = (d) => `${d.date.slice(5)}:${d.closed ? 'closed' : d.binPrices.map(t => t.price).join('/') || '-'}`;
const code = async (p) => { const r = await p; return [r.status, r.body?.code ?? null]; };

// ── D: nobody has changed anything ──
await section('D. 🛑 A store nobody changed reads as it always has', async () => {
  fresh();
  const wd = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  let same = 0, days = 0;
  for (let i = 0; i < 28; i++) {   // four weeks of todays, each with its 13 dates
    at(`2026-12-01T17:00:00Z`); NOW += i * 864e5;
    const f = await feed();
    for (const d of [...f.earlier, ...f.week]) { days++; if (JSON.stringify(d.binPrices) === JSON.stringify(PRICES[wd[new Date(d.date + 'T12:00:00Z').getUTCDay()]] || [])) same++; }
  }
  eq([same, days], [364, 364], 'every date of four weeks has its weekday\'s own prices');
  at('2026-12-29T17:00:00Z');   // Tuesday
  const f = await feed();
  eq([f.bins.startDay, f.bins.weeks.map(w => [w.start, w.usual, w.days.length])], ['fri', [['2026-12-25', '2026-12-25', 7], ['2027-01-01', '2027-01-01', 7]]], 'the feed gives this bin week and the next, every Friday');
  eq(f.bins.weeks[0].days.map(tag), ['12-25:12/9', '12-26:6', '12-27:4', '12-28:2', '12-29:1', '12-30:0.5', '12-31:-'], 'with each day\'s prices');
  eq(await list(), ['2027-01-01', '2027-01-08', '2027-01-15', '2027-01-22'], 'and its tickets are on Fridays');
  eq((await call('ticket-settings', { qs: '&store=BL1' })).body.settings.saleDays, null, 'following the bin start');
});

// ── W: one week moves ──
await section('W. Christmas: this week\'s bins start on Saturday', async () => {
  fresh(); at('2026-12-23T15:00:00Z'); dayOff('2026-12-25');   // Wednesday
  let b = (await bins()).bins;
  eq(b.weeks.map(w => [w.date, w.state]), [['2026-12-18', 'on'], ['2026-12-25', 'closed'], ['2027-01-01', 'upcoming'], ['2027-01-08', 'upcoming']], 'the page lists this week and three more');
  eq(b.weeks[1].moveTo, ['2026-12-24', '2026-12-26', '2026-12-27', '2026-12-28'], 'the closed Friday can move to Thursday, or Saturday to Monday: after today, up to three days');
  eq(b.weeks[0].moveTo, [], 'a week already out can\'t');
  const r = await moveBins('2026-12-25', '2026-12-26');
  eq([r.status, r.body.bins.weeks[1].date, r.body.bins.weeks[1].usual, r.body.bins.weeks[1].state], [200, '2026-12-26', '2026-12-25', 'upcoming'], 'moved');
  eq(r.body.bins.weeks[1].days.map(tag), ['12-26:12/9', '12-27:6', '12-28:4', '12-29:2', '12-30:1', '12-31:0.5'], '🛑 the prices slid with it: $12 on Saturday, $0.50 on Thursday');
  eq(r.body.bins.weeks[1].unused, [], 'and none of them is cut off');
  eq(r.body.bins.weeks[0].days.map(tag), ['12-18:12/9', '12-19:6', '12-20:4', '12-21:2', '12-22:1', '12-23:0.5', '12-24:-', '12-25:closed'], 'the week before runs on to Friday, with no eighth price');
  at('2026-12-28T17:00:00Z');   // Monday
  const f = await feed();
  eq([...f.earlier.slice(-4), ...f.week].map(tag), ['12-24:-', '12-25:closed', '12-26:12/9', '12-27:6', '12-28:4', '12-29:2', '12-30:1', '12-31:0.5', '01-01:12/9', '01-02:6', '01-03:4'], 'the website reads the same, and Jan 1 starts as usual');
  eq([f.binPrice.price, f.bins.weeks.map(w => [w.start, w.usual])], [4, [['2026-12-26', '2026-12-25'], ['2027-01-01', '2027-01-01']]], 'today\'s price too, and the week says which Friday it was');
  eq(db.prepare("SELECT action, detail_json FROM content_audit WHERE entity = 'store_settings'").all().map(x => [x.action, JSON.parse(x.detail_json).binMove]), [['save', { usual: '2026-12-25', to: '2026-12-26' }]], 'one audit row says from and to');
  eq((await bins('BL4')).bins.weeks[0].date, '2026-12-25', 'the other stores keep their Friday');
  // One-off prices typed for a day still win.
  priceOn('2026-12-29', 3);
  eq((await feed()).week.slice(0, 3).map(tag), ['12-28:4', '12-29:3', '12-30:1'], '🛑 a price typed for one day beats the week\'s');
  // Moved again, and back.
  fresh(); at('2026-12-23T15:00:00Z');
  await moveBins('2026-12-25', '2026-12-28');
  eq((await bins()).bins.weeks[1].days.length, 4, 'moved to Monday, the week has four days');
  eq((await bins()).bins.weeks[1].unused, [1, 0.5], 'so two prices aren\'t used');
  eq((await moveBins('2026-12-25', '2026-12-25')).body.bins.weeks[1].days.length, 7, 'moved back, it has seven');
  eq(JSON.parse(db.prepare("SELECT bin_schedule_json AS j FROM store_settings WHERE store = 'BL1'").get().j).moves, {}, 'and nothing is left of the move');
});

// ── R: what one week's move refuses ──
await section('R. Refused', async () => {
  fresh(); at('2026-12-23T15:00:00Z'); dayOff('2026-12-26');
  eq(await code(moveBins('2026-12-25', '2026-12-26')), [409, 'DAY_CLOSED'], 'a day the store is closed');
  eq(await code(moveBins('2026-12-25', '2026-12-23')), [400, null], 'today');
  eq(await code(moveBins('2026-12-25', '2026-12-29')), [400, null], 'four days away');
  eq(await code(moveBins('2026-12-25', '2026-12-25')), [409, 'SAME_DAY'], 'the day it is on');
  eq(await code(moveBins('2026-12-24', '2026-12-26')), [409, 'STALE'], 'a week that isn\'t one');
  eq(await code(moveBins('2026-12-18', '2026-12-24')), [400, null], 'the week already out');
  eq(await code(save({ binMove: { usual: '2026-12-25', to: '2026-02-31' } })), [400, null], 'not a date');
  eq(await code(save({ binMove: { usual: '2026-12-25', to: ['2026-12-24'] } })), [400, null], 'not text');
  eq(await code(save({ binMove: { usual: '2026-12-25', to: '2026-12-24' }, public: false })), [400, null], 'a move together with another change');
  eq(await code(call('store-settings-save', { body: { store: 'BL1', expectedRevision: 7, binMove: { usual: '2026-12-25', to: '2026-12-24' } } })), [409, 'STALE'], 'a revision that isn\'t the one shown');
  eq(await code(save({ binMove: { usual: '2026-12-25', to: '2026-12-24' } }, 'u-mgr1')), [403, 'REVIEWER_ONLY'], '🛑 a store manager: the bins are an admin\'s setting');
  eq(await code(save({ binStart: { day: 'sun', first: '2026-12-27' } }, 'u-exec')), [403, 'REVIEWER_ONLY'], '🛑 an executive');
  eq(rev(), 1, 'none of those wrote anything');
  // Never past the week beside it.
  await moveBins('2026-12-25', '2026-12-28');
  eq((await bins()).bins.weeks[2].moveTo, ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-02', '2027-01-03', '2027-01-04'], 'the next week can start the day after it, not on it');
  await moveBins('2027-01-01', '2026-12-29');
  eq((await bins()).bins.weeks[1].moveTo, ['2026-12-24', '2026-12-25', '2026-12-27'], '🛑 and never onto or past the next one');
});

// ── S: a new start day ──
await section('S. New bins every Sunday', async () => {
  fresh(); at('2026-12-28T15:00:00Z'); dayOff('2027-01-01');   // Monday
  let b = (await bins()).bins;
  eq([b.day, Object.keys(b.startDays)], ['fri', ['sun', 'mon', 'tue', 'wed', 'thu', 'sat']], 'every other weekday is offered');
  eq(b.startDays.sun.options.map(o => [o.first, o.inPlaceOf]), [['2027-01-03', '2027-01-01'], ['2027-01-10', '2027-01-08'], ['2027-01-17', '2027-01-15'], ['2027-01-24', '2027-01-22']], 'with the weeks it can begin on, each the nearest Sunday');
  eq(b.startDays.sun.first, '2027-01-03', 'the first one is picked');
  eq(b.startDays.tue.first, '2026-12-29', 'Tuesday would begin on Dec 29: this week still gets four days');
  eq(b.startDays.sun.options[0].starts.slice(0, 4).map(s => [s.date, s.days]), [['2026-12-25', 9], ['2027-01-03', 7], ['2027-01-10', 7], ['2027-01-17', 7]], 'and what the starts would be');
  eq(b.startDays.sat.options[0].starts[1], { date: '2027-01-02', closed: false, days: 7 }, 'Saturday would begin on Jan 2');
  fresh(); at('2026-12-23T15:00:00Z'); await moveBins('2026-12-25', '2026-12-28');
  eq((await bins()).bins.startDays.tue.first, '2027-01-05', '🛑 but after a week moved to Monday Dec 28 it begins on Jan 5, not the day after');
  fresh(); at('2026-12-28T15:00:00Z'); dayOff('2027-01-01');
  const r = await startOn('sun', '2027-01-03');
  eq([r.status, r.body.settings.binStart.day, r.body.bins.day], [200, 'sun', 'sun'], 'saved');
  eq(r.body.bins.weeks.map(w => w.date), ['2026-12-25', '2027-01-03', '2027-01-10', '2027-01-17'], 'this week stays; Sundays from Jan 3');
  eq(r.body.settings.binPrices, { sun: PRICES.fri, mon: PRICES.sat, tue: PRICES.sun, wed: PRICES.mon, thu: PRICES.tue, fri: PRICES.wed }, '🛑 the prices went with it: day 1 is still $12, now on Sunday');
  const f = await feed();
  eq([...f.earlier.slice(-3), ...f.week].map(tag), ['12-25:12/9', '12-26:6', '12-27:4', '12-28:2', '12-29:1', '12-30:0.5', '12-31:-', '01-01:closed', '01-02:-', '01-03:12/9'], '🛑 this week\'s prices haven\'t changed, and Sunday opens at $12');
  at('2027-01-08T15:00:00Z');
  const g = await feed();
  eq([...g.earlier, ...g.week].map(tag), ['01-02:-', '01-03:12/9', '01-04:6', '01-05:4', '01-06:2', '01-07:1', '01-08:0.5', '01-09:-', '01-10:12/9', '01-11:6', '01-12:4', '01-13:2', '01-14:1'], 'the week after runs Sunday to Friday');
  eq((await moveBins('2027-01-10', '2027-01-11')).status, 200, 'a Sunday week can be moved too');
  eq((await bins()).bins.weeks.map(w => w.date), ['2027-01-03', '2027-01-11', '2027-01-17', '2027-01-24'], 'to Monday, that week only');
  // And on to another day, keeping what is already set.
  const t = await startOn('wed', (await bins()).bins.startDays.wed.first);
  eq([t.status, t.body.bins.weeks.map(w => w.date)], [200, ['2027-01-03', '2027-01-11', '2027-01-20', '2027-01-27']], '🛑 changed again: the moved week is kept, Wednesdays after it');
  eq(await code(startOn('wed', '2027-01-27')), [409, 'SAME_DAY'], 'the day it already is');
  eq(await code(startOn('fri', '2027-01-21')), [400, null], 'a first start that isn\'t a Friday');
  eq(await code(startOn('fri', '2027-06-04')), [400, null], 'or too far ahead');
  eq(await code(startOn('someday', '2027-01-22')), [400, null], 'or not a day');
  eq((await startOn('fri', (await bins()).bins.startDays.fri.first)).body.settings.binPrices.fri, PRICES.fri, 'and back to Fridays, at Friday\'s prices');
});

// ── P: prices sent with it ──
await section('P. New prices and a new day in one save', async () => {
  fresh(); at('2026-12-28T15:00:00Z');
  const p = { sat: all(10), sun: all(5), mon: all(1) };
  const r = await startOn('sat', '2027-01-02', { binPrices: p });
  eq([r.status, ...['sat', 'sun', 'mon', 'tue', 'fri'].map(d => r.body.settings.binPrices[d])], [200, p.sat, p.sun, p.mon, undefined, undefined], 'the prices are read on the new day\'s weekdays');
  at('2027-01-02T15:00:00Z');
  eq((await feed()).week.map(tag), ['01-02:10', '01-03:5', '01-04:1', '01-05:-', '01-06:-', '01-07:-', '01-08:-'], 'and count from Saturday');
  eq((await save({ binPrices: { sat: all(11) } })).body.settings.binStart.day, 'sat', 'a price change alone keeps the start day');
  // A store closed one weekday.
  fresh({ hours: { ...HOURS, sun: undefined } }); at('2026-12-28T15:00:00Z');
  const b = (await bins()).bins;
  eq([b.startDays.sun.options[0].starts[1].closed, b.startDays.mon.options[0].starts[1].closed], [true, false], 'a day the store is never open on says so');
  eq(b.weeks[1].moveTo.includes('2027-01-03'), false, 'and no week can move to it');
  // A store with no hours or prices typed yet.
  fresh({ hours: {}, prices: {} }); at('2026-12-28T15:00:00Z');
  eq((await bins()).bins.weeks.map(w => [w.date, w.state]), [['2026-12-25', 'on'], ['2027-01-01', 'upcoming'], ['2027-01-08', 'upcoming'], ['2027-01-15', 'upcoming']], 'an empty store still lists its weeks');
  eq((await call('store-settings', { qs: '&store=BL2' })).body.bins.day, 'fri', 'and one with no settings at all answers');
});

// ── F: tickets follow the bins ──
await section('F. The ticket sale goes with the bins', async () => {
  fresh(); at('2026-12-23T15:00:00Z'); dayOff('2026-12-25');
  eq((await sales())[0].moveTo, [], 'a sale that follows the bins has no day of its own to change');
  eq(await code(call('ticket-event-save', { body: { store: 'BL1', date: '2026-12-25', newDate: '2026-12-26', expectedRevision: 0 } })), [409, 'FOLLOWS_BINS'], 'and says where to move it');
  // Staff gave that week 30 spots and paused it.
  const set = (date, r, over) => call('ticket-event-save', { user: 'u-mgr1', body: { store: 'BL1', date, expectedRevision: r, ...over } });
  eq((await set('2027-01-01', 0, { capacity: 30 })).status, 200, 'a store manager still sets a day\'s spots');
  eq((await set('2027-01-01', 1, { status: 'paused' })).status, 200, 'and pauses it');
  const r = await moveBins('2027-01-01', '2027-01-02');
  eq([r.status, r.body.bins.weeks[2].date, r.body.bins.weeks[2].sale], [200, '2027-01-02', true], 'the bins move to Saturday Jan 2, with its ticket sale');
  const s = (await sales())[1];
  eq([s.date, s.movedFrom, s.capacity, s.state, s.revision], ['2027-01-02', '2027-01-01', 30, 'paused', 3], '🛑 its spots and its pause went with it');
  eq([s.salesOpenAt, s.salesCloseAt], ['2027-01-01T21:00:00.000Z', '2027-01-02T13:30:00.000Z'], '🛑 and its sales window is Saturday\'s: Friday 4 PM to Saturday 8:30 AM');
  eq(db.prepare('SELECT COUNT(*) n FROM ticket_events').get().n, 1, 'one row');
  eq(db.prepare("SELECT entity_id, detail_json FROM content_audit WHERE action = 'move'").all().map(x => [x.entity_id, JSON.parse(x.detail_json).newDate]), [['BL1:2027-01-01', '2027-01-02']], 'the move of the sale is audited');
  await moveBins('2026-12-25', '2026-12-26');
  eq((await sales()).map(f => [f.date, f.movedFrom, f.state]), [['2026-12-26', '2026-12-25', 'upcoming'], ['2027-01-02', '2027-01-01', 'paused'], ['2027-01-08', null, 'upcoming'], ['2027-01-15', null, 'upcoming']], 'a week with no row moves too');
  // The whole path on the new day.
  at('2026-12-25T21:30:00Z');
  const t = await get('tickets');
  eq([t.stores[0].friday.date, t.stores[0].friday.state, t.stores[0].sales.map(x => x.date), t.stores[0].saleDays], ['2026-12-26', 'on_sale', ['2026-12-26'], ['fri']], 'Friday 4:30 PM: the website sells Saturday');
  eq((await reserve('2026-12-25')).body?.code, 'NOT_ON_SALE', '🛑 and nobody can reserve the closed Friday');
  eq((await reserve('2026-12-26', { qty: 2 })).status, 200, 'Saturday takes a reservation');
  eq(mail.at(-1).subject.includes('Saturday bin ticket'), true, 'its email says Saturday');
  eq((await call('ticket-door', { qs: '&store=BL1&date=2026-12-25' })).body.date, '2026-12-26', 'a door phone left on Friday follows it');
  // 🛑 Once anyone holds a spot the bins stay.
  let b = (await bins()).bins;
  eq([b.weeks[0].date, b.weeks[0].reserved, b.weeks[0].moveTo], ['2026-12-26', 2, []], '🛑 two spots are held: that week can\'t move');
  const held = await moveBins('2026-12-25', '2026-12-27');
  eq([held.status, held.body.code, held.body.taken], [409, 'HAS_RESERVATIONS', 2], 'and says why');
  eq(b.startDays.sun.options[0].inPlaceOf, '2027-01-02', 'a new start day begins after it');
  eq(await code(startOn('sun', '2026-12-27')), [409, 'HAS_RESERVATIONS'], 'never on it');
  await confirm();
  eq(await code(moveBins('2026-12-25', '2026-12-27')), [409, 'HAS_RESERVATIONS'], 'a confirmed ticket holds it too');
});

// ── C: at the same moment ──
await section('C. A reservation and a move at the same moment', async () => {
  const race = (re, act) => {
    const prepare = env.DB.prepare.bind(env.DB); let done = 0;
    env.DB.prepare = (sql) => { if (re.test(sql) && !done++) act(); return prepare(sql); };
    return () => { env.DB.prepare = prepare; return done; };
  };
  fresh(); at('2026-12-24T21:30:00Z');   // Thursday 4:30 PM: Friday is on sale
  await reserve('2026-12-25'); db.prepare("UPDATE ticket_orders SET status = 'cancelled'").run();
  let end = race(/UPDATE store_settings SET/, () => db.prepare("UPDATE ticket_orders SET status = 'confirmed'").run());
  let r = await moveBins('2026-12-25', '2026-12-26');
  eq([end() > 0, r.status, r.body.code], [true, 409, 'HAS_RESERVATIONS'], '🛑 a reservation landing mid-move wins');
  eq([rev(), (await bins()).bins.weeks[1]?.date ?? null, db.prepare('SELECT event_date AS d FROM ticket_events').get().d], [1, '2027-01-01', '2026-12-25'], 'bins and sale stay on Friday');
  end = race(/UPDATE store_settings SET/, () => {});
  r = await startOn('sat', '2027-01-02'); end();
  eq(r.status, 200, 'a start day from the week after it still saves');
  // The bins move while the website is making Friday's row.
  fresh(); at('2026-12-24T21:30:00Z');
  end = race(/INSERT INTO ticket_events/, () => db.prepare("UPDATE store_settings SET revision = 2, bin_schedule_json = ? WHERE store = 'BL1'").run(JSON.stringify({ day: 'fri', from: null, before: [], moves: { '2026-12-25': '2026-12-26' } })));
  r = await reserve('2026-12-25');
  eq([end() > 0, r.status, r.body.code, db.prepare('SELECT COUNT(*) n FROM ticket_events').get().n], [true, 409, 'NOT_ON_SALE', 0], '🛑 no sale is made for a day the bins just left');
  // …and while a reservation for it is being written.
  fresh(); at('2026-12-24T21:30:00Z');
  await reserve('2026-12-25'); db.prepare("UPDATE ticket_orders SET status = 'cancelled'").run();
  end = race(/INSERT INTO ticket_orders/, () => db.prepare("UPDATE ticket_events SET event_date = '2026-12-26', usual_date = '2026-12-25', revision = 2").run());
  r = await reserve('2026-12-25');
  eq([end() > 0, r.status, r.body.code], [true, 409, 'NOT_ON_SALE'], '🛑 a reservation for Friday never becomes one for Saturday');
  // Two admins: the second save is told.
  fresh(); at('2026-12-23T15:00:00Z');
  eq((await call('ticket-event-save', { body: { store: 'BL1', date: '2026-12-25', capacity: 40, expectedRevision: 0 } })).status, 200, 'Friday\'s sale has a row of its own');
  end = race(/UPDATE store_settings SET/, () => db.prepare("UPDATE store_settings SET revision = 5 WHERE store = 'BL1'").run());
  r = await moveBins('2026-12-25', '2026-12-26'); end();
  eq([r.status, r.body.code], [409, 'STALE'], 'two admins at once: the second reloads');
  eq((await sales())[0].date, '2026-12-25', 'and the sale didn\'t move without the bins');
});

// ── L: a sale moved before this existed ──
await section('L. A sale already moved by hand (the old Change day)', async () => {
  fresh(); at('2026-12-24T15:00:00Z'); dayOff('2026-12-25');
  // Exactly what the worker before this writes: no usual_date.
  db.prepare("INSERT INTO ticket_events (store, event_date, capacity, max_per_order, sales_open_at, sales_close_at, line_by, status, revision, created_by, created_at) VALUES ('BL1', '2026-12-26', 50, 2, '2026-12-25T21:00:00.000Z', '2026-12-26T13:30:00.000Z', '08:45', 'on_sale', 1, 'x', 'x')").run();
  eq((await sales()).slice(0, 2).map(f => [f.date, f.movedFrom]), [['2026-12-26', '2026-12-25'], ['2027-01-01', null]], '🛑 it stays on Saturday, and Friday isn\'t on sale beside it');
  at('2026-12-25T21:30:00Z');
  eq((await reserve('2026-12-26')).status, 200, '🛑 and people can reserve it');
  at('2026-12-25T21:40:00Z');
  eq((await sales())[0].taken, 1, 'one spot is held');
  at('2026-12-24T15:00:00Z');
  db.prepare("UPDATE ticket_orders SET hold_until = '2027-01-01T00:00:00.000Z'").run();
  const w = (await bins()).bins.weeks.find(x => x.usual === '2026-12-25');
  eq([w.reserved, w.moveTo], [1, ['2026-12-26']], '🛑 the bins can follow it to the day people reserved, and nowhere else');
  eq((await moveBins('2026-12-25', '2026-12-26')).status, 200, 'and do');
  eq(db.prepare('SELECT event_date AS d, revision AS r FROM ticket_events').all().map(x => [x.d, x.r]), [['2026-12-26', 1]], 'the sale itself is untouched');
  // The bins move the other way while tickets are off, then tickets go back on.
  fresh(); at('2026-12-22T15:00:00Z');
  eq((await moveBins('2026-12-25', '2026-12-26')).status, 200, 'the week starts on Saturday');
  at('2026-12-25T21:30:00Z'); await reserve('2026-12-26'); await confirm(); at('2026-12-22T15:00:00Z');
  await ticketSave({ enabled: false });
  eq((await moveBins('2026-12-25', '2026-12-24')).status, 200, 'with tickets off its bins can move to Thursday');
  await ticketSave({ enabled: true });
  eq((await sales()).slice(0, 2).map(f => [f.date, f.taken]), [['2026-12-26', 1], ['2027-01-01', 0]], '🛑 one sale that week, on the day people reserved: never a second on Thursday');
});

// ── K: picked weekdays ──
await section('K. Tickets on Tuesdays and Saturdays', async () => {
  fresh(); at('2026-12-28T15:00:00Z');   // Monday
  eq(await list('&saleDays=tue,sat'), ['2026-12-29', '2027-01-02', '2027-01-05', '2027-01-09'], 'before saving, the page can ask what the sales would be');
  eq(await list(), ['2027-01-01', '2027-01-08', '2027-01-15', '2027-01-22'], 'which changes nothing');
  eq(await code(call('ticket-events', { qs: '&store=BL1&saleDays=tue,never' })), [400, null], 'and takes only weekdays');
  eq((await call('ticket-events', { qs: '&store=BL1&saleDays=bins' })).body.stores[0].fridays[0].date, '2027-01-01', 'or the bin start');
  let r = await ticketSave({ saleDays: ['sat', 'tue'] });
  eq([r.status, r.body.settings.saleDays], [200, ['tue', 'sat']], 'saved, in week order');
  eq(await list(), ['2026-12-29', '2027-01-02', '2027-01-05', '2027-01-09'], 'four sales, two a week');
  eq((await ticketSave()).body.settings.saleDays, ['tue', 'sat'], '🛑 a page from before this saves without them, and they stay');
  for (const [bad, why] of [[[], 'none'], [['someday'], 'not a day'], ['tue', 'not a list'], [[2], 'a number']]) eq((await ticketSave({ saleDays: bad })).status, 400, `refused: ${why}`);
  eq((await call('ticket-settings-save', { user: 'u-mgr1', body: { store: 'BL1', saleDays: ['tue'] } })).status, 403, '🛑 a store manager can\'t change them');
  await ticketSave({ saleDays: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] });
  eq([(await sales()).length, (await list())[13]], [14, '2027-01-10'], 'every day: two weeks of them');
  // Two sales open at once: each its own spots, and one person can have one of each.
  await ticketSave({ saleDays: ['tue', 'wed'], opensDaysBefore: 3 });
  at('2026-12-27T21:30:00Z');   // Sunday 4:30 PM
  const f = (await get('tickets')).stores[0];
  eq([f.sales.map(x => [x.date, x.state, x.left]), f.friday.date, f.saleDays], [[['2026-12-29', 'on_sale', 50], ['2026-12-30', 'on_sale', 50]], '2026-12-29', ['tue', 'wed']], '🛑 the website gets both open sales; an older site gets the first');
  eq((await reserve('2026-12-29', { email: 'one@example.com' })).status, 200, 'Tuesday');
  await confirm();
  eq((await reserve('2026-12-29', { email: 'one@example.com' })).body.code, 'ALREADY_RESERVED', 'not twice for the same day');
  eq((await reserve('2026-12-30', { email: 'one@example.com' })).status, 200, '🛑 Wednesday too: once per sale day');
  eq((await sales()).slice(0, 2).map(x => [x.date, x.left]), [['2026-12-29', 49], ['2026-12-30', 49]], 'each has its own spots');
  for (const d of ['2026-12-29', '2026-12-30']) eq((await call('ticket-door', { qs: `&store=BL1&date=${d}` })).body.date, d, `the door opens ${d} on its own list`);
  // Its day is dropped while people hold spots: it stays.
  await ticketSave({ saleDays: ['fri'], opensDaysBefore: 3 });
  eq((await sales()).slice(0, 3).map(x => [x.date, x.kept, x.taken]), [['2026-12-29', true, 1], ['2026-12-30', true, 1], ['2027-01-01', false, 0]], '🛑 both reserved days stay, beside the new Fridays');
  eq((await reserve('2026-12-30')).status, 200, 'and still take people');
  // A day staff changed, with nobody on it, goes with its weekday.
  await call('ticket-event-save', { body: { store: 'BL1', date: '2027-01-08', capacity: 5, expectedRevision: 0 } });
  await ticketSave({ saleDays: ['mon'], opensDaysBefore: 3 });
  eq((await list()).includes('2027-01-08'), false, 'a changed Friday with nobody on it is gone');
  eq((await list('&saleDays=fri')).includes('2027-01-08'), true, 'and is a normal sale again if Fridays come back');
});

// ── M: moving a picked day ──
await section('M. One picked day moves', async () => {
  fresh({ days: ['tue', 'sat'] }); at('2026-12-28T15:00:00Z');
  const move = (date, newDate, r = 0) => call('ticket-event-save', { user: 'u-mgr1', body: { store: 'BL1', date, newDate, expectedRevision: r } });
  eq((await sales())[1].moveTo, ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-03', '2027-01-04'], 'Saturday can move up to three days, 🛑 never onto Tuesday\'s sale');
  eq((await move('2027-01-02', '2027-01-05')).status, 400, 'nor is it taken');
  let r = await move('2027-01-02', '2027-01-03');
  eq([r.status, r.body.friday.date, r.body.friday.movedFrom], [200, '2027-01-03', '2027-01-02'], 'moved to Sunday');
  eq(await list(), ['2026-12-29', '2027-01-03', '2027-01-05', '2027-01-09'], 'and Saturday isn\'t on sale beside it');
  // Tuesdays dropped, Sundays added: the moved one stands for its own Sunday.
  await ticketSave({ saleDays: ['sun'] });
  eq((await sales()).slice(0, 2).map(x => [x.date, x.movedFrom]), [['2027-01-03', null], ['2027-01-10', null]], 'when Sundays become the sale day it is just that Sunday\'s sale');
  // Back to the bin start: a moved sale nobody reserved returns to it.
  await ticketSave({ saleDays: ['fri'] });
  r = await call('ticket-event-save', { body: { store: 'BL1', date: '2027-01-08', newDate: '2027-01-10', expectedRevision: 0 } });
  eq(r.status, 200, 'Friday Jan 8 is moved to Sunday Jan 10');
  await moveBins('2027-01-08', '2027-01-09');
  eq((await sales())[1].date, '2027-01-10', 'the bins move; a picked sale doesn\'t');
  await ticketSave({ saleDays: null });
  eq((await sales()).slice(0, 3).map(x => [x.date, x.movedFrom]), [['2027-01-01', null], ['2027-01-09', '2027-01-08'], ['2027-01-15', null]], '🛑 following the bins again, it is on the day they start');
  // A leftover row nobody ever reserved never blocks a move.
  fresh({ days: ['tue', 'sat'] }); at('2026-12-28T15:00:00Z');
  await call('ticket-event-save', { body: { store: 'BL1', date: '2027-01-05', capacity: 5, expectedRevision: 0 } });
  await ticketSave({ saleDays: ['sat'] });
  r = await call('ticket-event-save', { body: { store: 'BL1', date: '2027-01-02', newDate: '2027-01-05', expectedRevision: 0 } });
  eq([r.status, r.body.friday?.capacity], [200, 50], 'Saturday moves onto the old Tuesday, with its own spots');
  eq(db.prepare('SELECT COUNT(*) n FROM ticket_events').get().n, 1, 'and one row is left');
  // One somebody reserved, even cancelled since, is never deleted.
  fresh({ days: ['tue', 'sat'] }); at('2027-01-04T21:30:00Z');
  await reserve('2027-01-05'); db.prepare("UPDATE ticket_orders SET status = 'cancelled'").run();
  await ticketSave({ saleDays: ['sat'] });
  eq((await sales())[0].moveTo.includes('2027-01-06'), true, 'the Saturday can move to Wednesday');
  eq((await sales('&saleDays=wed'))[0].moveTo.includes('2027-01-05'), false, '🛑 never onto a day whose cancelled tickets still open its row');
});

// ── N: a new start day, and the ticket sales already there (independent review, 2026-12-24) ──
await section('N. Each week\'s sale goes to the week that takes its place', async () => {
  const spots = (date, over) => call('ticket-event-save', { body: { store: 'BL1', date, expectedRevision: 0, ...over } });
  fresh(); at('2026-12-28T15:00:00Z');
  await spots('2027-01-01', { status: 'paused', capacity: 20 });
  await startOn('sat', '2027-01-02');
  eq((await sales()).slice(0, 2).map(f => [f.date, f.state, f.capacity]), [['2027-01-02', 'paused', 20], ['2027-01-09', 'upcoming', 50]], '🛑 a paused sale is still paused on the new day, with its own spots');
  // There and back again, through a moved week.
  fresh(); at('2026-12-28T15:00:00Z');
  await spots('2027-01-08', { capacity: 60 });
  await moveBins('2027-01-08', '2027-01-09'); await startOn('sun', '2027-01-10');
  eq((await sales()).slice(0, 2).map(f => [f.date, f.capacity]), [['2027-01-01', 50], ['2027-01-10', 60]], 'a moved week\'s sale goes to the new start');
  await startOn('fri', '2027-01-08');
  eq((await sales()).slice(0, 3).map(f => [f.date, f.capacity]), [['2027-01-01', 50], ['2027-01-08', 60], ['2027-01-15', 50]], '🛑 and back: never left on a day no bins start');
  // Picked days, then back to following bins that moved.
  fresh({ days: ['fri'] }); at('2026-12-28T15:00:00Z');
  await spots('2027-01-01', { capacity: 60 }); await moveBins('2027-01-01', '2027-01-02');
  const as = (await sales('&saleDays=bins')).map(f => [f.date, f.capacity]);
  await ticketSave({ saleDays: null });
  eq((await sales()).map(f => [f.date, f.capacity]).slice(0, 2), [['2027-01-02', 60], ['2027-01-08', 50]], '🛑 following the bins again, Friday\'s own row goes to the Saturday they start');
  eq(as, (await sales()).map(f => [f.date, f.capacity]), 'just as the page said before the save');
  fresh({ days: ['fri'] }); at('2026-12-28T15:00:00Z');
  await call('ticket-event-save', { body: { store: 'BL1', date: '2027-01-01', newDate: '2027-01-02', expectedRevision: 0 } });
  const said = await list('&saleDays=bins'); await ticketSave({ saleDays: null });
  eq([said, (await list())[0]], [await list(), '2027-01-01'], 'and for a sale moved by hand');
  // A sale moved by hand onto a weekday picked later: the day it left stays without one.
  fresh({ days: ['fri'] }); at('2026-12-28T15:00:00Z');
  await call('ticket-event-save', { body: { store: 'BL1', date: '2027-01-08', newDate: '2027-01-09', expectedRevision: 0 } });
  await ticketSave({ saleDays: ['fri', 'sat'] });
  eq((await list()).slice(0, 4), ['2027-01-01', '2027-01-02', '2027-01-09', '2027-01-15'], '🛑 no second sale on the Friday a sale was moved off');
  // A store saved for the first time.
  fresh(); at('2026-12-28T15:00:00Z'); db.exec("DELETE FROM store_settings WHERE store = 'BL1'");
  await spots('2027-01-01', { capacity: 60 });
  eq((await call('store-settings-save', { body: { store: 'BL1', expectedRevision: 0, binMove: { usual: '2027-01-01', to: '2027-01-02' } } })).status, 200, 'a store with no settings yet can move a week');
  eq((await sales())[0].date, '2027-01-02', 'and its sale goes along');
});

// ── T: at the moment someone reserves ──
await section('T. A reservation being written while the days change', async () => {
  const during = async (act) => {
    const batch = env.DB.batch; let done = null;
    env.DB.batch = async (st) => { env.DB.batch = batch; done = await act(); return batch.call(env.DB, st); };
    const r = await reserve('2027-01-01'); env.DB.batch = batch;
    return [done?.status, r.status, r.body.code ?? null, mail.length];
  };
  const friday = async (o) => { fresh(o); at('2026-12-31T21:30:00Z'); await call('ticket-event-save', { body: { store: 'BL1', date: '2027-01-01', capacity: 60, expectedRevision: 0 } }); };
  await friday();
  eq(await during(() => startOn('sat', '2027-01-02')), [200, 409, 'NOT_ON_SALE', 0], '🛑 the start day changes: no ticket for the Friday just left, and no email');
  eq((await list()).slice(0, 2), ['2027-01-02', '2027-01-09'], 'one sale that week');
  fresh(); at('2026-12-31T21:30:00Z');
  eq(await during(() => startOn('sat', '2027-01-02')), [200, 409, 'NOT_ON_SALE', 0], '🛑 nor for a sale nobody had reserved or changed yet (no row to move)');
  eq((await sales()).slice(0, 2).map(f => [f.date, f.taken]), [['2027-01-02', 0], ['2027-01-09', 0]], 'and nothing is left on the Friday');
  await friday({ days: ['fri'] });
  eq(await during(() => ticketSave({ saleDays: ['sat'] })), [200, 409, 'NOT_ON_SALE', 0], '🛑 nor when the sale days change');
  await friday();
  eq(await during(() => ticketSave({ enabled: false })), [200, 409, 'NOT_ON_SALE', 0], 'nor when tickets are turned off');
  await friday();
  eq(await during(() => save({ public: false })), [200, 409, 'NOT_ON_SALE', 0], '🛑 nor when the store\'s page is taken off the website');
  await friday();
  eq(await during(() => save({ hours: HOURS })), [200, 200, null, 1], '🛑 a change that leaves the day on sale doesn\'t turn anyone away');
});

// ── U: a new start day still to come ──
await section('U. A new start day some weeks off', async () => {
  fresh(); at('2026-12-28T15:00:00Z');
  await startOn('sun', '2027-01-24');
  let f = await feed();
  eq([f.bins.startDay, (await get('tickets')).stores[0].saleDays], ['fri', ['fri']], '🛑 customers are still told Friday');
  eq([(await bins()).bins.day, (await bins()).bins.from], ['sun', '2027-01-24'], 'the Hub knows both');
  const both = b => [b.binDay, b.binNext], soon = ['fri', { day: 'sun', from: '2027-01-24' }];
  eq([both((await call('ticket-settings', { qs: '&store=BL1' })).body), both((await call('ticket-events', { qs: '&store=BL1' })).body.stores[0])], [soon, soon], 'and says when tickets follow Fridays, and from when Sundays');
  eq(f.week.slice(3).map(tag), ['12-31:-', '01-01:12/9', '01-02:6', '01-03:4'], 'this week\'s prices are as they were');
  at('2027-01-24T15:00:00Z'); f = await feed();
  eq([f.bins.startDay, (await bins()).bins.from, tag(f.week[0])], ['sun', null, '01-24:12/9'], 'from its first day it is Sunday');
  eq(both((await call('ticket-settings', { qs: '&store=BL1' })).body), ['sun', null], 'with nothing more to come');
  // Two weeks offering one date.
  fresh(); at('2027-01-04T15:00:00Z'); await startOn('tue', '2027-01-19');
  const o = (await bins()).bins.startDays;
  eq(Object.entries(o).filter(([, d]) => new Set(d.options.map(x => x.first)).size !== d.options.length).map(([d]) => d), [], '🛑 a date is offered once');
  eq(o.mon.options.find(x => x.first === '2027-01-18').inPlaceOf, '2027-01-19', 'in place of the Tuesday beside it');
  await startOn('mon', '2027-01-18');
  eq((await bins()).bins.weeks.map(w => w.date).slice(0, 4), ['2027-01-01', '2027-01-08', '2027-01-15', '2027-01-18'], 'so the Friday before stays');
  // Changes that bring starts close together: every week keeps a name of its own, in order (a save finds its week by it).
  fresh(); at('2026-12-28T15:00:00Z');
  for (const [d, first] of [['mon', '2027-01-11'], ['fri', '2027-01-15'], ['tue', '2027-01-12']]) eq((await startOn(d, first)).status, 200, `${d} from ${first}`);
  eq([(await moveBins('2027-01-11', '2027-01-08')).status, (await startOn('sat', '2027-01-09')).status], [200, 200], 'a week moved earlier, then a start that comes before its usual day');
  const names = (await bins()).bins.weeks.map(w => [w.usual, w.date]);
  eq(names, [['2026-12-25', '2026-12-25'], ['2027-01-01', '2027-01-01'], ['2027-01-08', '2027-01-08'], ['2027-01-09', '2027-01-09']], '🛑 no two weeks share a name, or have them out of order');
  // A week that changes stretched past two.
  fresh(); at('2026-12-28T15:00:00Z');
  await moveBins('2027-01-01', '2026-12-29'); await startOn('mon', '2027-01-11'); await moveBins('2027-01-11', '2027-01-14');
  at('2027-01-13T15:00:00Z');
  eq((await feed()).bins.weeks.map(w => w.start), ['2026-12-29', '2027-01-14'], 'the week under way is the one that has started, however long ago');
});

// ── Z: any order of changes ──
await section('Z. 🛑 Moves, new start days, reservations and edits in any order', async () => {
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, pick = (a) => a[Math.floor(rnd() * a.length)];
  const wrong = new Map(), no = (what, ...d) => { if (!wrong.has(what)) wrong.set(what, JSON.stringify(d)); };
  let changed = 0;
  for (const from of ['2026-10-20', '2026-12-20', '2027-03-01', '2026-12-20', '2027-02-22', '2026-10-20']) {
    fresh(); let day = from;
    for (let step = 0; step < 24; step++) {
      if (rnd() < 0.5) day = new Date(Date.parse(day) + (1 + Math.floor(rnd() * 5)) * 864e5).toISOString().slice(0, 10);
      at(`${day}T${pick(['05:30', '13:00', '17:00', '23:30'])}:00Z`);
      const v = (await bins()).bins, was = await feed(), known = new Map([...was.earlier, ...was.week].map(d => [d.date, tag(d)])), op = rnd();
      let r = null, first = null, what = null;
      if (op < 0.4) { const w = pick(v.weeks.filter(x => x.moveTo.length)), to = w && pick(w.moveTo); if (w) { what = ['move', w.date, to]; first = w.date < to ? w.date : to; r = await moveBins(w.usual, to); } }
      else if (op < 0.65) { const d = pick(Object.keys(v.startDays)), o = pick(v.startDays[d].options); if (o) { what = ['start', d, o.first]; first = o.first < o.inPlaceOf ? o.first : o.inPlaceOf; r = await startOn(d, o.first); } }
      else { const f = pick(await sales());
        if (op < 0.85 && f?.state === 'on_sale') { if ((await reserve(f.date)).status !== 200) no('a sale on sale can\'t be reserved', day, f.date); else if (rnd() < 0.7) await confirm(); }
        else if (f && f.state !== 'ended') await call('ticket-event-save', { body: { store: 'BL1', date: f.date, capacity: 40 + step, expectedRevision: f.revision } }); }
      if (r) { changed++; if (r.status !== 200) no('a change that was offered is refused', day, what, r.body); }
      const now = await feed(), ss = await sales(), days = ss.map(f => f.date), on = (await bins()).bins.weeks.map(w => w.date).filter(d => d >= v.today);
      if (now.bins?.weeks.length !== 2 || now.bins.weeks[0].start > v.today) no('the feed\'s week under way hasn\'t started', day, what, now.bins?.weeks.map(w => w.start));
      if (first) for (const d of [...now.earlier, ...now.week]) if (d.date < first && known.has(d.date) && known.get(d.date) !== tag(d)) no('a price before the change changed', day, what, d.date);
      if (new Set(days).size !== days.length) no('two sales on one day', day, what, days);
      for (const f of ss) if (!f.taken && f.date <= on.at(-1) && !on.includes(f.date)) no('a sale on a day no bins start', day, what, f.date, on);
      for (const d of on) if (d > v.today && d < days.at(-1) && !days.includes(d)) no('bins start with no sale', day, what, d, days);
      for (const { d } of db.prepare("SELECT DISTINCT e.event_date AS d FROM ticket_events e JOIN ticket_orders o ON o.event_id = e.id WHERE o.status = 'confirmed' AND e.event_date >= ?").all(v.today)) if (!days.includes(d)) no('a reserved day is gone', day, what, d);
    }
  }
  eq([[...wrong], changed > 60], [[], true], `${changed} changes over 144 steps, nothing out of place`);
});

// ── O: before the migration ──
await section('O. 🛑 The worker before migration-122', async () => {
  fresh(); at('2026-12-24T21:30:00Z');
  db.exec('ALTER TABLE store_settings DROP COLUMN bin_schedule_json; ALTER TABLE ticket_settings DROP COLUMN sale_days; ALTER TABLE ticket_events DROP COLUMN usual_date;');
  eq((await feed()).week.slice(0, 3).map(tag), ['12-24:-', '12-25:12/9', '12-26:6'], 'the store feed answers as before');
  eq((await get('tickets')).stores[0].friday.state, 'on_sale', 'tickets are on sale');
  eq((await reserve('2026-12-25')).status, 200, '🛑 and can be reserved');
  eq((await confirm()).body.ticket.status, 'confirmed', 'and confirmed');
  eq((await ticketSave()).status, 200, 'the old settings still save');
  eq((await ticketSave({ saleDays: null })).status, 200, 'and the new page\'s, when it changes no sale days');
  eq(await code(ticketSave({ saleDays: ['tue'] })), [503, 'NOT_MIGRATED'], 'sale days say what is missing');
  eq((await save({ hours: HOURS })).status, 200, 'the store page\'s settings still save');
  eq(await code(moveBins('2027-01-01', '2027-01-02')), [503, 'NOT_MIGRATED'], 'a bin move says what is missing');
  eq((await bins()).bins.weeks[0].date, '2026-12-25', 'and the page still lists the weeks');
  // The migration itself, on a database with live rows.
  const m = makeEnv(repo).db;
  for (const k of ['093', '107', '108']) m.exec(fs.readFileSync(path.join(repo, `migration-${k}.sql`), 'utf8'));
  for (const [t, c] of [['store_settings', 'bin_schedule_json'], ['ticket_settings', 'sale_days'], ['ticket_events', 'usual_date']]) if (m.prepare(`SELECT COUNT(*) n FROM pragma_table_info('${t}') WHERE name = '${c}'`).get().n) m.exec(`ALTER TABLE ${t} DROP COLUMN ${c}`);
  m.prepare("INSERT INTO ticket_events (store, event_date, capacity, max_per_order, sales_open_at, sales_close_at, line_by, status, revision, created_by, created_at) VALUES ('BL1', '2026-12-26', 50, 2, 'a', 'b', '08:45', 'on_sale', 1, 'x', 'x')").run();
  m.exec(fs.readFileSync(path.join(repo, 'migration-122.sql'), 'utf8'));
  eq({ ...m.prepare('SELECT event_date, usual_date, revision FROM ticket_events').get() }, { event_date: '2026-12-26', usual_date: null, revision: 1 }, 'migration-122 runs as written and touches no row');
});

Date.now = realNow;
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
