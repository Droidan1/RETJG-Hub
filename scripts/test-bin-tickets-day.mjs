// Bin tickets: moving one sale to another day (Brian, 2026-12-24: "if we have to change the day from Friday to Saturday"),
// at a store that picks its own sale days (here, Fridays). A store that follows the bin start moves the bins instead:
// test-bin-start-day.mjs, with every other weekday. Driven through the REAL worker.fetch on real sqlite, Resend faked at fetch, the clock pinned.
//
// What it pins (docs/plans/bin-tickets.md, "Moving a sale to another day"):
// - a sale moves up to three days either way of its usual day, and its sales window with it
// - never once anyone holds a spot, never to a day the store is closed, gone by, or on another sale
// - a planned day has ONE sale: moving never leaves its Friday on sale too, for staff or for the website
// - the whole path works on the new day: the public feed, a reservation, both emails' words, the door, the release
// - who: the people who can already change that store's Fridays, and nobody else
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.log('  FAIL ' + m); } else console.log('  ok   ' + m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
async function section(name, fn) {
  console.log(`\n${name}`);
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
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
let db, env;
// Coliseum's real shape: sales open the day before at 4 PM, close 8:30, line by 8:45, check-in closes 9:00.
function fresh() {
  ({ db, env } = makeEnv(repo));
  for (const m of ['093', '107', '108']) db.exec(fs.readFileSync(path.join(repo, `migration-${m}.sql`), 'utf8'));
  applyMigrationAlters(db, repo);
  Object.assign(env, { RESEND_API_KEY: 're_test', SITE_TICKETS_KEY: KEY, TICKETS_SIGNING_KEY: 'hub-only-signing-key' });
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  const ss = db.prepare("INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at) VALUES (?, 'America/New_York', ?, '{}', '{}', '{}', 1, 1, 'x')");
  ss.run('BL1', JSON.stringify({ displayName: 'Coliseum' })); ss.run('BL4', JSON.stringify({ displayName: 'Dupont' }));
  db.prepare("INSERT INTO ticket_settings (store, enabled, capacity, max_per_order, opens_days_before, opens_at, closes_at, line_by, sale_days, revision, updated_at) VALUES ('BL1', 1, 50, 2, 1, '16:00', '08:30', '08:45', '[\"fri\"]', 1, 'x'), ('BL4', 1, 50, 2, 1, '16:00', '08:30', '08:45', '[\"fri\"]', 1, 'x')").run();
  mail.length = 0;
}
async function call(action, { user = 'u-mgr1', body, secret, qs = '' } = {}) {
  const r = await worker.fetch(req(`/?action=${action}${qs}`, { user: secret ? undefined : user, method: body ? 'POST' : 'GET', body, secret }), env, ctx);
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function feed() {
  const r = await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets'), env, ctx);
  return { body: await r.json(), cache: r.headers.get('cache-control') };
}
const feedDay = async (store = 'BL1') => (await feed()).body.stores.find(s => s.store === store)?.friday;
async function site(route, body, ip = '198.51.100.7') {
  const r = await worker.fetch(new Request(`https://api.retjghub.com/public/v1/tickets/${route}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Site-Key': KEY, 'X-Client-IP': ip }, body: JSON.stringify(body) }), env, ctx);
  const out = { status: r.status, body: await r.json().catch(() => null) };
  await Promise.all(pending.splice(0));
  return out;
}
let n = 0;
const reserve = (date, over = {}) => { n++; return site('reserve', { store: 'BL1', date, qty: 1, name: 'Pat Smith', email: `pat${n}@example.com`, deals: false, formNonce: `nonce-0123456789-${n}`, siteOrigin: 'https://bargainlane.com', ...over }); };
const move = (date, newDate, rev = 0, over = {}, user = 'u-mgr1') => call('ticket-event-save', { user, body: { store: 'BL1', date, newDate, expectedRevision: rev, ...over } });
const days = async (store = 'BL1') => (await call('ticket-events', { user: 'u-admin' })).body.stores.find(s => s.store === store).fridays;
const rows = () => db.prepare('SELECT store, event_date, revision FROM ticket_events ORDER BY store, event_date').all().map(r => `${r.store} ${r.event_date} r${r.revision}`);
const closeDay = (d) => db.prepare("INSERT INTO store_day_overrides (store, date, closed, created_by, created_at) VALUES ('BL1', ?, 1, 'x', 'x')").run(d);
const token = (m) => /\/ticket\/([A-Za-z0-9_-]{43})/.exec(m.text)[1];

// ── M: moving a week nobody has touched ──
await section('M. Christmas: Friday Dec 25 moves to Saturday Dec 26', async () => {
  fresh(); at('2026-12-24T15:00:00Z');   // Thursday 10:00 AM Eastern
  closeDay('2026-12-25');
  let [f, next] = await days();
  eq([f.date, f.state], ['2026-12-25', 'closed'], 'the closed Friday reads closed');
  eq(f.moveTo, ['2026-12-24', '2026-12-26', '2026-12-27', '2026-12-28'].slice(1), 'it can go to Saturday, Sunday or Monday (today\'s sales would already be over)');
  eq(next.moveTo, ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-02', '2027-01-03', '2027-01-04'], 'next week: Tuesday to Monday around its Friday, never its own day');
  const r = await move('2026-12-25', '2026-12-26');
  eq([r.status, r.body.friday?.date, r.body.friday?.state, r.body.friday?.revision], [200, '2026-12-26', 'upcoming', 1], 'moved: Saturday, upcoming');
  eq([r.body.friday.salesOpenAt, r.body.friday.salesCloseAt], ['2026-12-25T21:00:00.000Z', '2026-12-26T13:30:00.000Z'], 'sales move with it: open Friday 4 PM, close Saturday 8:30 AM');
  eq(r.body.friday.movedFrom, '2026-12-25', 'and it says which Friday it was');
  const list = await days();
  eq(list.map(x => x.date), ['2026-12-26', '2027-01-01', '2027-01-08', '2027-01-15'], '🛑 one sale that week: the list has Saturday, not Friday too');
  eq(list.map(x => x.movedFrom), ['2026-12-25', null, null, null], 'only the moved one says so');
  eq(rows(), ['BL1 2026-12-26 r1'], 'one row');
  eq((await days('BL4'))[0].date, '2026-12-25', 'the other store keeps its Friday');
  const a = db.prepare("SELECT entity_id, action, detail_json FROM content_audit WHERE entity = 'ticket_event'").all();
  eq(a.map(x => [x.entity_id, x.action, JSON.parse(x.detail_json)]), [['BL1:2026-12-25', 'move', { date: '2026-12-25', newDate: '2026-12-26' }]], 'one audit row says from and to');
  const d = await feedDay();
  eq([d.date, d.state, d.salesOpenAt], ['2026-12-26', 'upcoming', '2026-12-25T21:00:00.000Z'], 'the website shows Saturday');
  eq(Object.keys(d), ['date', 'lineBy', 'salesOpenAt', 'salesCloseAt', 'state', 'left', 'maxPerOrder'], '🛑 and nothing new about staff reaches it');
});

// ── E: the whole path on the new day ──
await section('E. Reserved, emailed and checked in on the Saturday', async () => {
  at('2026-12-25T21:30:00Z');   // Friday 4:30 PM: sales are open
  eq((await feedDay()).state, 'on_sale', 'Friday 4:30 PM: on sale');
  eq((await reserve('2026-12-25')).body?.code, 'NOT_ON_SALE', '🛑 the old Friday takes nobody');
  eq(rows(), ['BL1 2026-12-26 r1'], '🛑 and makes no second sale that week');
  eq((await reserve('2026-12-26')).status, 200, 'Saturday takes a reservation');
  const hold = mail.at(-1);
  eq(hold.subject, 'Confirm your Saturday bin ticket: Coliseum, Saturday, December 26', 'the confirm email says Saturday');
  const o = await site('order', { token: token(hold), siteOrigin: 'https://bargainlane.com' });
  eq([o.status, o.body.ticket?.status, o.body.ticket?.date], [200, 'confirmed', '2026-12-26'], 'its ticket is for Saturday');
  const t = mail.at(-1);
  ok(/^Your Saturday bin ticket: #\d+ at Coliseum, Saturday, December 26$/.test(t.subject), 'the ticket email\'s subject says Saturday');
  ok(/See you Saturday!/.test(t.text) && /See you Saturday!/.test(t.html), 'and so does its goodbye');
  ok(!/friday/i.test(hold.text + hold.html + t.subject + t.text + t.html), '🛑 neither email says Friday anywhere');

  // The door. A phone still asking for the old Friday gets the Saturday.
  let door = await call('ticket-door', { qs: '&store=BL1' });
  eq([door.body.date, door.body.isToday, door.body.orders?.length], ['2026-12-26', false, 1], 'Friday: the door\'s next list is Saturday\'s');
  eq((await call('ticket-door', { qs: '&store=BL1&date=2026-12-25' })).body.date, '2026-12-26', 'a phone left open on the old Friday follows it');
  eq((await call('ticket-door', { qs: '&store=BL1&date=2026-12-27' })).body.date, '2026-12-26', 'any day of that week is that week\'s sale');
  const id = door.body.orders[0].id;
  eq((await call('ticket-admit', { body: { id, count: 1, expectedAdmitted: 0 } })).body?.code, 'NOT_TODAY', 'nobody goes in on the Friday');
  at('2026-12-26T13:40:00Z');   // Saturday 8:40 AM
  door = await call('ticket-door', { qs: '&store=BL1' });
  eq([door.body.date, door.body.isToday], ['2026-12-26', true], '🛑 Saturday morning: the door shows today\'s list');
  eq((await days())[0].date, '2026-12-26', '🛑 and the staff list still has it');
  eq((await call('ticket-admit', { body: { id, count: 1, expectedAdmitted: 0 } })).status, 200, 'and the ticket is checked in');
  eq((await call('ticket-release', { body: { store: 'BL1', date: '2026-12-26' } })).body?.code, 'TOO_EARLY', 'the line-by rule runs on Saturday\'s clock');
  at('2026-12-26T13:50:00Z');
  eq((await call('ticket-release', { body: { store: 'BL1', date: '2026-12-26' } })).status, 200, 'and releases at 8:45 Saturday');
  eq((await feedDay()).date, '2027-01-01', 'the website has moved on to the next Friday');
  at('2026-12-27T15:00:00Z');
  eq((await days()).map(x => x.date), ['2027-01-01', '2027-01-08', '2027-01-15', '2027-01-22'], 'Sunday: the next four, all Fridays');
});

// ── R: once anyone holds a spot the day is fixed ──
await section('R. Never once somebody holds a spot', async () => {
  fresh(); at('2026-12-17T21:30:00Z');   // Thursday 4:30 PM: Friday Dec 18 is on sale
  eq((await reserve('2026-12-18', { qty: 2 })).status, 200, 'someone reserves Friday (unconfirmed)');
  eq((await days())[0].moveTo, [], 'the list offers no other day');
  let r = await move('2026-12-18', '2026-12-19', 1);
  eq([r.status, r.body?.code, r.body?.taken], [409, 'HAS_RESERVATIONS', 2], '🛑 a hold stops the move');
  await site('order', { token: token(mail.at(-1)), siteOrigin: 'https://bargainlane.com' });
  r = await move('2026-12-18', '2026-12-19', 1);
  eq([r.status, r.body?.code, r.body?.taken], [409, 'HAS_RESERVATIONS', 2], '🛑 a confirmed ticket stops the move');
  eq(rows(), ['BL1 2026-12-18 r1'], 'nothing moved');
  eq(db.prepare("SELECT COUNT(*) n FROM content_audit WHERE action = 'move'").get().n, 0, 'and nothing was audited');
  await site('cancel', { token: token(mail.at(-1)), siteOrigin: 'https://bargainlane.com' });
  r = await move('2026-12-18', '2026-12-19', 1);
  eq([r.status, r.body.friday?.date, r.body.friday?.revision], [200, '2026-12-19', 2], 'once it is cancelled, the day can move');

  // 🛑 The statement itself decides: a reservation that lands after the check, before the write.
  fresh(); at('2026-12-17T21:30:00Z');
  await reserve('2026-12-18');
  db.prepare("UPDATE ticket_orders SET status = 'cancelled'").run();
  const prepare = env.DB.prepare.bind(env.DB);
  let raced = 0;
  env.DB.prepare = (sql) => {
    if (/UPDATE ticket_events SET event_date/.test(sql) && !raced++) db.prepare("UPDATE ticket_orders SET status = 'confirmed'").run();
    return prepare(sql);
  };
  r = await move('2026-12-18', '2026-12-19', 1);
  env.DB.prepare = prepare;
  eq([raced, r.status, r.body?.code], [1, 409, 'HAS_RESERVATIONS'], '🛑 a reservation landing mid-move wins');
  eq(rows(), ['BL1 2026-12-18 r1'], 'and the sale stays on the day they reserved');

  // 🛑 The other way round: the sale moves while a reservation for its old day is being written.
  fresh(); at('2026-12-17T21:30:00Z');
  await reserve('2026-12-18'); db.prepare("UPDATE ticket_orders SET status = 'cancelled'").run();
  const prep2 = env.DB.prepare.bind(env.DB);
  raced = 0;
  env.DB.prepare = (sql) => {
    if (/INSERT INTO ticket_orders/.test(sql) && !raced++) db.prepare("UPDATE ticket_events SET event_date = '2026-12-19', revision = 2").run();   // its window still open
    return prep2(sql);
  };
  r = await reserve('2026-12-18');
  env.DB.prepare = prep2;
  eq([raced, r.status, r.body?.code], [1, 409, 'NOT_ON_SALE'], '🛑 a reservation for Friday never becomes one for Saturday');
});

// ── V: what is refused ──
await section('V. Refused', async () => {
  fresh(); at('2026-12-16T15:00:00Z');   // Wednesday 10 AM
  closeDay('2026-12-19');
  const code = async (p) => { const r = await p; return [r.status, r.body?.code ?? null]; };
  eq((await days())[0].moveTo, ['2026-12-17', '2026-12-20', '2026-12-21'], 'days gone by, today after its close, and a closed Saturday are not offered');
  eq(await code(move('2026-12-18', '2026-12-19')), [409, 'DAY_CLOSED'], 'the store is closed that Saturday');
  eq(await code(move('2026-12-18', '2026-12-15')), [400, null], 'a day gone by');
  eq(await code(move('2026-12-18', '2026-12-16')), [400, null], 'today, after its sales would have closed');
  eq(await code(move('2026-12-18', '2026-12-22')), [400, null], '🛑 the Tuesday after belongs to next week\'s sale');
  eq(await code(move('2026-12-18', '2026-12-18')), [400, null], 'the day it is already on');
  eq(await code(move('2026-12-18', '2026-02-31')), [400, null], 'not a date');
  eq(await code(move('2026-12-18', ['2026-12-20'])), [400, null], 'not text');
  eq(await code(move('2026-12-18', '2026-12-20', 0, { capacity: 10 })), [400, null], 'a move together with another change');
  eq(await code(move('2026-12-20', '2026-12-21')), [409, 'STALE'], 'a day that week\'s sale isn\'t on');
  eq(await code(move('2027-01-15', '2027-01-16')), [400, null], 'a week past the four listed');
  eq(await code(move('2026-12-18', '2026-12-20', 3)), [409, 'STALE'], 'a revision that is not the one shown');
  eq(await code(move('2026-12-18', '2026-12-20', 0, {}, 'u-staff')), [403, 'NO_FINANCIAL_ACCESS'], '🛑 staff');
  eq(await code(move('2026-12-18', '2026-12-20', 0, {}, 'u-exec')), [403, 'EDIT'], '🛑 an executive');
  eq(await code(move('2026-12-18', '2026-12-20', 0, { store: 'BL4' })), [403, 'EDIT'], '🛑 another store\'s manager');
  eq(await code(call('ticket-event-save', { secret: env.SNAPSHOT_SECRET, body: { store: 'BL1', date: '2026-12-18', newDate: '2026-12-20', expectedRevision: 0 } })), [403, 'SESSION_ONLY'], '🛑 the public secret');
  db.prepare("UPDATE ticket_settings SET enabled = 0 WHERE store = 'BL1'").run();
  eq((await days())[0].moveTo, [], 'tickets off: no other day is offered');
  eq(await code(move('2026-12-18', '2026-12-20')), [409, 'TICKETS_OFF'], 'and none is taken');
  eq(rows(), [], 'none of those made a row');
});

// ── W: one sale a week ──
await section('W. A moved sale is changed, moved again and moved back', async () => {
  fresh(); at('2026-12-16T15:00:00Z');
  const save = (date, rev, over) => call('ticket-event-save', { user: 'u-mgr1', body: { store: 'BL1', date, expectedRevision: rev, ...over } });
  eq((await save('2026-12-18', 0, { capacity: 30 })).status, 200, 'Friday gets 30 spots');
  eq((await save('2026-12-18', 1, { status: 'paused' })).status, 200, 'and is paused');
  let r = await move('2026-12-18', '2026-12-20', 2);
  eq([r.body.friday?.date, r.body.friday?.capacity, r.body.friday?.state, r.body.friday?.revision], ['2026-12-20', 30, 'paused', 3], 'a move keeps its spots and its pause');
  const second = await move('2026-12-18', '2026-12-19', 2);
  eq([second.status, second.body?.code, second.body?.error], [409, 'STALE', "There's no ticket sale on Friday, December 18 now. The nearest one is Sunday, December 20."], 'a second screen still showing Friday is told where the sale is');
  eq((await save('2026-12-18', 0, { capacity: 10 })).body?.code, 'STALE', '🛑 the old Friday can\'t be started again beside it');
  eq((await save('2026-12-20', 3, { status: 'on_sale', capacity: 40 })).body.friday?.capacity, 40, 'the moved day changes like any other');
  r = await move('2026-12-20', '2026-12-18', 4);
  eq([r.body.friday?.date, r.body.friday?.movedFrom, r.body.friday?.capacity], ['2026-12-18', null, 40], 'and moves back to Friday');
  eq(r.body.friday.salesOpenAt, '2026-12-17T21:00:00.000Z', 'with Friday\'s sales window again');
  // Earlier in the week: Thursday Dec 31 for Friday Jan 1.
  r = await move('2027-01-01', '2026-12-31');
  eq([r.body.friday?.date, r.body.friday?.salesOpenAt], ['2026-12-31', '2026-12-30T21:00:00.000Z'], 'New Year: Friday moves to Thursday');
  eq((await days()).map(x => x.date), ['2026-12-18', '2026-12-25', '2026-12-31', '2027-01-08'], 'the list stays in date order');
  at('2027-01-01T15:00:00Z');   // the Friday itself: its sale was yesterday
  eq((await days()).map(x => x.date), ['2027-01-08', '2027-01-15', '2027-01-22', '2027-01-29'], '🛑 on the Friday the moved sale is over, and Friday has none of its own');
  eq((await feedDay()).date, '2027-01-08', 'nor does the website');
  // 🛑 Two people at once: the website makes Friday's row while a manager's move is on its way.
  fresh(); at('2026-12-17T21:30:00Z');
  const prep = env.DB.prepare.bind(env.DB);
  let raced = 0;
  env.DB.prepare = (sql) => {
    if (/INSERT INTO ticket_events/.test(sql) && !raced++) {
      db.prepare("INSERT INTO ticket_events (store, event_date, capacity, max_per_order, sales_open_at, sales_close_at, line_by, status, revision, created_by, created_at) VALUES ('BL1', '2026-12-18', 50, 2, '2026-12-17T21:00:00.000Z', '2026-12-18T13:30:00.000Z', '08:45', 'on_sale', 1, 'website', 'x')").run();
    }
    return prep(sql);
  };
  r = await move('2026-12-18', '2026-12-19');
  env.DB.prepare = prep;
  eq([raced, r.status, r.body?.code], [1, 409, 'STALE'], '🛑 the move loses, and says so');
  eq(rows(), ['BL1 2026-12-18 r1'], '🛑 the week still has one sale');
  // 🛑 …and the other way: a move lands while the website is making Friday's row.
  fresh(); at('2026-12-17T21:30:00Z');
  const prep3 = env.DB.prepare.bind(env.DB);
  raced = 0;
  env.DB.prepare = (sql) => {
    if (/INSERT INTO ticket_events/.test(sql) && !raced++) {
      db.prepare("INSERT INTO ticket_events (store, event_date, capacity, max_per_order, sales_open_at, sales_close_at, line_by, status, revision, created_by, created_at) VALUES ('BL1', '2026-12-19', 50, 2, '2026-12-18T21:00:00.000Z', '2026-12-19T13:30:00.000Z', '08:45', 'on_sale', 1, 'mgr', 'x')").run();
    }
    return prep3(sql);
  };
  r = await reserve('2026-12-18');
  env.DB.prepare = prep3;
  eq([raced, r.status, r.body?.code], [1, 409, 'NOT_ON_SALE'], '🛑 the reservation is turned away');
  eq(rows(), ['BL1 2026-12-19 r1'], '🛑 and the week still has one sale');
});

// ── N: neighbouring weeks ──
await section('N. The last day of one week and the first of the next', async () => {
  fresh(); at('2026-12-24T15:00:00Z');
  eq((await move('2026-12-25', '2026-12-28')).status, 200, 'this week\'s sale goes to its Monday');
  eq((await move('2027-01-01', '2026-12-29')).status, 200, '🛑 next week\'s still goes to its Tuesday, the day after');
  eq(rows(), ['BL1 2026-12-28 r1', 'BL1 2026-12-29 r1'], 'two weeks, two sales');
  eq((await days()).slice(0, 3).map(x => [x.date, x.movedFrom]), [['2026-12-28', '2026-12-25'], ['2026-12-29', '2027-01-01'], ['2027-01-08', null]], 'each still knows its own Friday');
  for (const d of ['2026-12-28', '2026-12-29']) eq((await call('ticket-door', { qs: `&store=BL1&date=${d}` })).body.date, d, `the door opens ${d} on its own list`);
  // A sale moved earlier is over before its Friday: the door moves on to the next one.
  fresh(); at('2026-12-22T15:00:00Z');
  eq((await move('2026-12-25', '2026-12-23')).status, 200, 'moved earlier, to Wednesday');
  at('2026-12-24T15:00:00Z');
  eq((await call('ticket-door', { qs: '&store=BL1' })).body.date, '2027-01-01', '🛑 Thursday: the door shows the next sale, not Wednesday\'s finished one');
  eq((await feedDay()).date, '2027-01-01', 'and so does the website');
});

Date.now = realNow;
console.log(`\n${assertions - failures}/${assertions} passed`);
if (failures) { console.error(`\n${failures} FAILED`); process.exit(1); }
