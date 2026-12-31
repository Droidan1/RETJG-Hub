// Friday bin tickets, slice T3: the door (Website › Bin Tickets › Check in), through the REAL worker.fetch on sqlite
// with the clock pinned to a Friday morning.
//
// What it pins (plan §4.5, §5, §7):
// - who reaches the door: managers of the store and admins by role; staff and associates only with the "bin-checkin"
//   page (view sees, edit admits); releasing and restoring are managers' and admins'; executives change nothing;
//   the public secret reaches none
// - one Friday's list for one store, and nothing private but the name and 4 letters of the email
// - a ticket found by its QR (token) or typed code, for this store only
// - admitting never goes past the ticket's people, a second scan says so (409, the ticket as it is now), only on
//   the Friday, never a cancelled or forfeited ticket
// - releasing only from the line-by time, only what nobody came for, once; the customer's ticket then says so
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, req, blockNetwork } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.log('  FAIL ' + m); } else console.log('  ok   ' + m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
async function section(name, fn) {
  console.log(`\n${name}`);
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
}

blockNetwork();
const worker = await loadWorker(repo);
const ctx = { waitUntil() {}, passThroughOnException() {} };
let NOW = Date.parse('2026-12-04T13:00:00Z');   // Friday 8:00 AM Eastern
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

const { db, env } = makeEnv(repo);
db.exec(fs.readFileSync(path.join(repo, 'migration-093.sql'), 'utf8'));
db.exec(fs.readFileSync(path.join(repo, 'migration-107.sql'), 'utf8'));
db.exec(fs.readFileSync(path.join(repo, 'migration-108.sql'), 'utf8'));
applyMigrationAlters(db, repo);
db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
env.SITE_TICKETS_KEY = 'site-key'; env.TICKETS_SIGNING_KEY = 'signing-key';
const ss = db.prepare("INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at) VALUES (?, 'America/New_York', ?, '{}', '{}', '{}', 1, 1, 'x')");
ss.run('BL1', JSON.stringify({ displayName: 'Coliseum' })); ss.run('BL4', JSON.stringify({ displayName: 'Dupont' }));
db.prepare("INSERT INTO ticket_settings (store, enabled, capacity, max_per_order, opens_days_before, opens_at, closes_at, line_by, revision, updated_at) VALUES ('BL1', 1, 50, 2, 1, '00:00', '08:30', '08:45', 1, 'x'), ('BL4', 1, 50, 2, 1, '00:00', '08:30', '08:45', 1, 'x'), ('BL14', 0, 50, 2, 1, '00:00', '08:30', '08:45', 1, 'x')").run();
const ev = db.prepare("INSERT INTO ticket_events (id, store, event_date, capacity, max_per_order, sales_open_at, sales_close_at, line_by, status, revision, created_at) VALUES (?, ?, ?, 50, 2, ?, ?, '08:45', 'on_sale', 1, 'x')");
ev.run(1, 'BL1', '2026-12-04', '2026-12-03T05:00:00.000Z', '2026-12-04T13:30:00.000Z');
ev.run(2, 'BL4', '2026-12-04', '2026-12-03T05:00:00.000Z', '2026-12-04T13:30:00.000Z');
ev.run(3, 'BL1', '2026-12-11', '2026-12-10T05:00:00.000Z', '2026-12-11T13:30:00.000Z');
const tokens = {};
let n = 0;
function order(eventId, { qty = 2, status = 'confirmed', name = 'Pat Smith', email, nums = [], code } = {}) {
  n++;
  const token = 'T'.repeat(40) + String(n).padStart(3, '0');
  tokens[n] = token;
  db.prepare(`INSERT INTO ticket_orders (id, event_id, qty, name, email, status, form_nonce, hold_until, token_hash, short_code, created_at, confirmed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-12-03T06:00:00.000Z', '2026-12-03T06:05:00.000Z')`)
    .run(n, eventId, qty, name, email || `person${n}@example.com`, status, `nonce${n}`, status === 'held' ? '2026-12-04T14:00:00.000Z' : null, sha(token), code || `AB${String.fromCharCode(64 + n)}-2${n}2`);
  for (const x of nums) db.prepare('INSERT INTO ticket_numbers (event_id, number, order_id) VALUES (?, ?, ?)').run(eventId, x, n);
  return n;
}
const pat = order(1, { qty: 2, nums: [12, 13], name: 'Pat Smith', email: 'patsmith@example.com', code: 'K7Q-4M2' });   // 1
const sam = order(1, { qty: 1, nums: [3], name: 'Sam Lee' });                                                          // 2
const gone = order(1, { qty: 1, nums: [], status: 'cancelled', name: 'Gone Away' });                                   // 3
const dup = order(2, { qty: 1, nums: [5], name: 'Dupont Person' });                                                   // 4 (BL4)
const next = order(3, { qty: 1, nums: [7], name: 'Next Week' });                                                      // 5 (next Friday)
const lone = order(1, { qty: 2, nums: [30, 31], name: 'Lone Ranger' });                                               // 6

async function call(action, { user = 'u-mgr1', body, qs = '', method, secret } = {}) {
  const r = await worker.fetch(req(`/?action=${action}${qs}`, { user: secret ? undefined : user || undefined, method: method || (body ? 'POST' : 'GET'), body, secret }), env, ctx);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text };
}
const grant = (pages) => db.prepare("UPDATE users SET pages = ? WHERE id = 'u-staff'").run(pages ? JSON.stringify(pages) : null);
const audits = (action) => db.prepare('SELECT COUNT(*) n FROM content_audit WHERE action = ?').get(action).n;

// ── L: the list ──────────────────────────────────────────────────────────────
await section('L', async () => {
  const r = await call('ticket-door');
  eq([r.status, r.body?.stores, r.body?.store, r.body?.date, r.body?.isToday], [200, ['BL1'], 'BL1', '2026-12-04', true], 'L a BL1 manager: their store with tickets on, today\'s Friday');
  eq(r.body?.orders?.map(o => o.numbers), [[3], [12, 13], [30, 31]], 'L   confirmed tickets only, by first number (the cancelled one isn\'t there)');
  eq(Object.keys(r.body?.orders?.[0] || {}), ['id', 'status', 'name', 'qty', 'numbers', 'shortCode', 'admitted', 'admittedAt', 'admittedBy', 'releasedAt', 'emailEnd'], 'L 🛑 an item is exactly these fields');
  eq(r.body?.orders?.[1]?.emailEnd, 'mith', 'L   of the email, only the last 4 letters before the @');
  ok(!r.text.includes('@') && !r.text.includes('token') && !r.text.includes(sha(tokens[pat])), 'L 🛑 no email, token or hash anywhere');
  eq(r.body?.counts, { reservations: 3, people: 5, admitted: 0, notIn: 5, released: 0 }, 'L   the counts');
  eq([r.body?.lineBy, r.body?.lineByAt, r.body?.canRelease, r.body?.canEdit], ['08:45', '2026-12-04T13:45:00.000Z', false, true], 'L   line by 8:45 (13:45Z); nothing to release yet');
  eq((await call('ticket-door', { qs: '&store=BL4' })).body?.code, 'STORE', 'L 🛑 a BL1 manager asking for BL4 is refused');
  eq((await call('ticket-door', { user: 'u-mgr2' })).body?.stores, ['BL1', 'BL4'], 'L   a manager of two stores gets both (tickets on)');
  eq((await call('ticket-door', { user: 'u-admin', qs: '&store=BL4' })).body?.orders?.map(o => o.name), ['Dupont Person'], 'L   an admin reaches any store');
  eq((await call('ticket-door', { qs: '&date=2026-12-11' })).body?.orders?.map(o => o.name), ['Next Week'], 'L   another Friday by date');
  eq((await call('ticket-door', { qs: '&date=2026-12-19' })).body?.date, '2026-12-18', 'L   a date with no sale opens the nearest one within three days');
  eq((await call('ticket-door', { qs: '&date=2027-06-04' })).status, 400, 'L   and one with none near it is refused');
});

// ── P: who reaches the door ──────────────────────────────────────────────────
await section('P', async () => {
  grant(null);
  eq([(await call('ticket-door', { user: 'u-staff' })).status, (await call('ticket-door', { user: 'u-staff' })).body?.code], [403, 'NEED_PAGE_VIEW'], 'P 🛑 staff without the Check in page get nothing');
  grant({ 'bin-checkin': 'view' });
  eq((await call('ticket-door', { user: 'u-staff' })).body?.orders?.length, 3, 'P   with it to view: the list');
  eq((await call('ticket-lookup', { user: 'u-staff', body: { store: 'BL1', token: tokens[pat] } })).body?.item?.name, 'Pat Smith', 'P   …and finding a ticket');
  eq((await call('ticket-admit', { user: 'u-staff', body: { id: pat, count: 1, expectedAdmitted: 0 } })).body?.code, 'NEED_PAGE_EDIT', 'P 🛑 but not admitting');
  eq((await call('ticket-release', { user: 'u-staff', body: { store: 'BL1', date: '2026-12-04' } })).body?.code, 'NEED_PAGE_EDIT', 'P 🛑 nor releasing');
  eq((await call('ticket-door', { user: 'u-staff', qs: '&store=BL4' })).body?.code, 'STORE', 'P 🛑 and only at their own store');
  // An executive's Bargain Lane access carries no store list (the real shape), so no door to work: said, not hidden.
  const ex = await call('ticket-door', { user: 'u-exec' });
  eq([ex.status, ex.body?.stores, ex.body?.canEdit], [200, [], false], 'P   an executive has no store to work the door for');
  eq((await call('ticket-admit', { user: 'u-exec', body: { id: pat, count: 1, expectedAdmitted: 0 } })).body?.code, 'EDIT', 'P 🛑 and admits no one');
  eq((await call('ticket-door', { secret: env.SNAPSHOT_SECRET })).body?.code, 'SESSION_ONLY', 'P 🛑 the public secret reaches none of it');
  eq((await call('ticket-door', { user: null })).status, 401, 'P   signed out: 401');
  eq((await call('ticket-admit', { method: 'GET' })).status, 405, 'P   a GET admit is refused');
});

// ── F: finding a ticket ──────────────────────────────────────────────────────
await section('F', async () => {
  const qr = await call('ticket-lookup', { body: { store: 'BL1', token: tokens[pat] } });
  eq([qr.status, qr.body?.item?.numbers, qr.body?.isToday, qr.body?.date], [200, [12, 13], true, '2026-12-04'], 'F the QR (its token) finds the ticket');
  eq((await call('ticket-lookup', { body: { store: 'BL1', date: '2026-12-04', code: 'k7q 4m2' } })).body?.item?.id, pat, 'F   so does the code typed any way (k7q 4m2)');
  const other = await call('ticket-lookup', { body: { store: 'BL1', token: tokens[dup] } });
  eq([other.status, other.body?.code, other.body?.store, other.body?.item], [409, 'WRONG_STORE', 'BL4', undefined], 'F 🛑 a Dupont ticket at Coliseum: says which store, nothing more');
  eq((await call('ticket-lookup', { body: { store: 'BL1', token: tokens[next] } })).body?.isToday, false, 'F   next Friday\'s ticket says it isn\'t today');
  eq((await call('ticket-lookup', { body: { store: 'BL1', token: 'X'.repeat(43) } })).body?.code, 'NOT_FOUND', 'F   an unknown token: not found');
  eq((await call('ticket-lookup', { body: { store: 'BL1', token: 'https://evil.example/x' } })).body?.code, 'NOT_FOUND', 'F   a foreign QR\'s text: not found');
  eq((await call('ticket-lookup', { body: { store: 'BL1', date: '2026-12-04', code: 'K7Q' } })).body?.code, 'BAD_CODE', 'F   half a code is refused');
  const cancelled = (await call('ticket-lookup', { body: { store: 'BL1', token: tokens[gone] } })).body?.item;
  eq([cancelled?.status, cancelled?.name, cancelled?.emailEnd], ['cancelled', 'Gone', null], 'F   a ticket that isn\'t confirmed: its status and first name only');
  eq((await call('ticket-lookup', { body: { store: 'BL4', token: tokens[pat] } })).body?.code, 'STORE', 'F 🛑 a BL1 manager can\'t look at BL4\'s door');
});

// ── A: admitting ─────────────────────────────────────────────────────────────
await section('A', async () => {
  const one = await call('ticket-admit', { body: { id: pat, count: 1, expectedAdmitted: 0 } });
  eq([one.status, one.body?.item?.admitted, one.body?.item?.admittedBy, one.body?.item?.admittedAt], [200, 1, 'staff', '2026-12-04T13:00:00.000Z'], 'A one of Pat\'s two is in: when, and by whom as a first name (this manager has none on file, so "staff": never the email)');
  const again = await call('ticket-admit', { body: { id: pat, count: 1, expectedAdmitted: 0 } });
  eq([again.status, again.body?.code, again.body?.item?.admitted], [409, 'STALE', 1], 'A 🛑 the same scan again (screen showed 0): 409 with the ticket as it is, no second admit');
  eq((await call('ticket-admit', { body: { id: pat, count: 2, expectedAdmitted: 1 } })).body?.code, 'TOO_MANY', 'A 🛑 never past the ticket\'s people');
  eq((await call('ticket-admit', { body: { id: pat, count: 1, expectedAdmitted: 1 } })).body?.item?.admitted, 2, 'A   the second person');
  const done = await call('ticket-admit', { body: { id: pat, count: 1, expectedAdmitted: 1 } });
  eq([done.status, done.body?.code, done.body?.error], [409, 'ALREADY', 'Already checked in: 2 of 2.'], 'A 🛑 a scan of a ticket already all in says so');
  eq((await call('ticket-admit', { body: { id: next, count: 1, expectedAdmitted: 0 } })).body?.code, 'NOT_TODAY', 'A   next Friday\'s ticket can\'t be admitted today');
  eq((await call('ticket-admit', { body: { id: gone, count: 1, expectedAdmitted: 0 } })).body?.code, 'NOT_ACTIVE', 'A   a cancelled ticket can\'t');
  eq((await call('ticket-admit', { body: { id: dup, count: 1, expectedAdmitted: 0 } })).body?.code, 'STORE', 'A 🛑 nor another store\'s');
  eq((await call('ticket-admit', { body: { id: pat, count: 0, expectedAdmitted: 2 } })).status, 400, 'A   admitting 0 is refused');
  grant({ 'bin-checkin': 'edit' });
  eq((await call('ticket-admit', { user: 'u-staff', body: { id: sam, count: 1, expectedAdmitted: 0 } })).body?.item?.admitted, 1, 'A   staff with the page to edit admit (Sam is in)');
  eq(audits('admit'), 3, 'A   every admit is audited, refusals are not');
  const list = await call('ticket-door');
  eq(list.body?.counts, { reservations: 3, people: 5, admitted: 3, notIn: 2, released: 0 }, 'A   the counts follow');
  ok(!list.text.includes('@'), 'A 🛑 after admits, still no email anywhere in the list (who admitted is a first name)');
});

// ── R: the 8:45 rule ─────────────────────────────────────────────────────────
await section('R', async () => {
  at('2026-12-04T13:44:00Z');
  const early = await call('ticket-release', { body: { store: 'BL1', date: '2026-12-04' } });
  eq([early.status, early.body?.code], [409, 'TOO_EARLY'], 'R 🛑 8:44: not yet');
  eq((await call('ticket-release', { body: { store: 'BL1', date: '2026-12-11' } })).body?.code, 'NOT_TODAY', 'R   only today\'s Friday');
  at('2026-12-04T13:46:00Z');
  eq((await call('ticket-door')).body?.canRelease, true, 'R   8:46: the list offers Release (to a manager)');
  const staffList = (await call('ticket-door', { user: 'u-staff' })).body;
  eq([staffList?.canRelease, staffList?.canRestore], [false, false], 'R   not to staff, even with the page to edit');
  eq((await call('ticket-release', { user: 'u-staff', body: { store: 'BL1', date: '2026-12-04' } })).body?.code, 'MANAGER_ONLY', 'R 🛑 staff can\'t release');
  const r = await call('ticket-release', { body: { store: 'BL1', date: '2026-12-04' } });
  eq([r.status, r.body?.released], [200, 1], 'R 8:46: the one ticket nobody came for (Lone Ranger, 2 people) is released');
  eq(db.prepare('SELECT released_at FROM ticket_orders WHERE id = ?').get(pat).released_at, null, 'R   a ticket all in is untouched');
  eq((await call('ticket-release', { body: { store: 'BL1', date: '2026-12-04' } })).body?.released, 0, 'R   releasing again changes nothing');
  eq([audits('release'), db.prepare("SELECT detail_json d FROM content_audit WHERE action = 'release'").get().d], [1, '{"released":1}'], 'R   audited once, in the same batch, with how many');
  eq((await call('ticket-admit', { body: { id: lone, count: 1, expectedAdmitted: 0 } })).body?.code, 'RELEASED', 'R 🛑 a late arrival with a released ticket isn\'t admitted');
  const after = (await call('ticket-door')).body;
  eq([after.canRelease, after.counts.notIn, after.counts.released], [false, 0, 1], 'R   nothing left to release');
  // Released by mistake (they were on the paper list): a manager restores it, then admits them.
  eq((await call('ticket-unrelease', { user: 'u-staff', body: { id: lone } })).body?.code, 'MANAGER_ONLY', 'R 🛑 staff can\'t restore');
  const back = await call('ticket-unrelease', { body: { id: lone } });
  eq([back.status, back.body?.item?.releasedAt], [200, null], 'R   a manager restores the ticket');
  eq((await call('ticket-admit', { body: { id: lone, count: 2, expectedAdmitted: 0 } })).body?.item?.admitted, 2, 'R   and its people can be admitted');
  eq((await call('ticket-unrelease', { body: { id: lone } })).body?.code, 'NOT_RELEASED', 'R   restoring one that isn\'t released is refused');
  eq((await call('ticket-unrelease', { body: { id: dup } })).body?.code, 'STORE', 'R 🛑 not another store\'s');
  eq(audits('unrelease'), 1, 'R   the restore is audited');
  // Put it back for the customer-view check below.
  db.prepare("UPDATE ticket_orders SET released_at = '2026-12-04T13:46:00.000Z', admitted_qty = 0 WHERE id = ?").run(lone);
  // The customer's ticket says so (the site shows "Forfeited").
  const t = await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/order', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Site-Key': 'site-key' }, body: JSON.stringify({ token: tokens[lone] }) }), env, ctx);
  eq((await t.json()).ticket?.released, true, 'R   the customer\'s ticket reads released');
});

// ── C: check-in closes at the store's time, 9:00 AM by default (migration-115; Brian, 2026-12-17: a hard stop) ──
await section('C', async () => {
  const late = order(1, { qty: 2, nums: [40, 41], name: 'Late Comer' });
  const rel = order(1, { qty: 1, nums: [42], name: 'Re Leased' });
  const cv = order(1, { qty: 1, nums: [43], name: 'Never Came' });
  const view = async (id) => (await (await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/order', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Site-Key': 'site-key' }, body: JSON.stringify({ token: tokens[id] }) }), env, ctx)).json()).ticket;
  at('2026-12-04T13:59:59Z');   // 8:59:59 AM
  const d = (await call('ticket-door')).body;
  eq([d?.checkInCloses, d?.checkInClosesAt, d?.checkInClosed, d?.canRestore], ['09:00', '2026-12-04T14:00:00.000Z', false, true], 'C at 8:59: check-in closes 9:00 (14:00Z), still open');
  eq(d?.now, '2026-12-04T13:59:59.000Z', 'C   with the server\'s time, so the page goes by its clock and not the phone\'s');
  eq((await call('ticket-admit', { body: { id: late, count: 1, expectedAdmitted: 0 } })).body?.item?.admitted, 1, 'C   8:59:59: one of a party of 2 is admitted');
  eq((await view(cv)).released, false, 'C   the customer\'s ticket still says "show this at the door"');
  at('2026-12-04T14:00:00Z');   // 9:00 AM
  const closed = await call('ticket-admit', { body: { id: late, count: 1, expectedAdmitted: 1 } });
  eq([closed.status, closed.body?.code, closed.body?.error, closed.body?.item?.admitted], [409, 'CHECKIN_CLOSED', 'Check-in closed at 9:00 AM.', 1],
    'C 🛑 9:00: the second person is refused, with the time, and the ticket as it is');
  eq((await call('ticket-admit', { user: 'u-admin', body: { id: late, count: 1, expectedAdmitted: 1 } })).body?.code, 'CHECKIN_CLOSED', 'C 🛑 an admin too: no override');
  const d2 = (await call('ticket-door')).body;
  eq([d2?.checkInClosed, d2?.canRestore], [true, false], 'C   the list says closed, and offers no restore');
  db.prepare("UPDATE ticket_orders SET released_at = '2026-12-04T13:50:00.000Z' WHERE id = ?").run(rel);
  eq((await call('ticket-unrelease', { body: { id: rel } })).body?.code, 'CHECKIN_CLOSED', 'C 🛑 a manager can\'t restore a ticket after the close');
  eq(db.prepare('SELECT released_at FROM ticket_orders WHERE id = ?').get(rel).released_at, '2026-12-04T13:50:00.000Z', 'C   …and it stays released');
  eq((await view(cv)).released, true, 'C   the customer\'s ticket that never came in now reads forfeited');
  eq((await view(late)).released, true, 'C   so does the rest of a party half in');
  // The time is read live from the store's settings: changed on the morning, it applies at once.
  db.prepare("UPDATE ticket_settings SET checkin_closes = '09:30' WHERE store = 'BL1'").run();
  at('2026-12-04T14:10:00Z');   // 9:10 AM
  eq((await call('ticket-door')).body?.checkInClosed, false, 'C   moved to 9:30: open again at 9:10');
  eq((await call('ticket-admit', { body: { id: late, count: 1, expectedAdmitted: 1 } })).body?.item?.admitted, 2, 'C   and the second person is admitted');
  db.prepare("UPDATE ticket_settings SET checkin_closes = '09:00' WHERE store = 'BL1'").run();
  eq((await call('ticket-door', { qs: '&date=2026-12-11' })).body?.checkInClosed, false, 'C   next Friday isn\'t closed today');
  at('2026-12-05T15:00:00Z');   // Saturday
  eq((await call('ticket-door', { qs: '&date=2026-12-04' })).body?.checkInClosed, true, 'C   a Friday that has passed reads closed');
});

Date.now = realNow;
console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
