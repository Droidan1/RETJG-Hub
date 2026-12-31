// Friday Bargain Bins tickets, slice T1 (migration-107): each store's ticket settings, its Fridays,
// and the list the website reads, GET /public/v1/tickets. Plan: docs/plans/bin-tickets.md §10, T1:
// "sales open Thu 00:00 / close Fri 08:30 store-local, a DST week, a closed Friday gets none,
// wrong-store 403, gate test green".
//
// 🛑 /public/v1/* sits ABOVE every auth gate, so much of this suite asserts what the public side must
// NOT show. Drives the real worker.fetch with a pinned clock; the only fake is the platform (sqlite D1
// loaded from the real migrations). Reservations arrive in T2: here ticket_orders rows are written
// directly, only to prove T1 counts them the way T2's rule will.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
}

blockNetwork();
const worker = await loadWorker(repo);
const M107 = fs.readFileSync(path.join(repo, 'migration-107.sql'), 'utf8');
function setup(withTickets) {
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'migration-093.sql'), 'utf8'));
  if (withTickets) db.exec(M107);
  applyMigrationAlters(db, repo);
  // makeEnv's sessions last an hour from Date.now(), which this suite pins; the auth check reads real time.
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  // Coliseum and Battle Creek are on the website; Dupont is not.
  const ss = db.prepare("INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at) VALUES (?, 'America/New_York', '{}', '{}', '{}', '{}', ?, 1, '2026-11-24')");
  ss.run('BL1', 1); ss.run('BL14', 1); ss.run('BL4', 0);
  return { db, env };
}
const { db, env } = setup(true);

let NOW = Date.parse('2026-12-02T15:00:00Z'); // Wednesday, 10:00 Eastern
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };

async function call(action, { user = 'u-admin', method, body, secret, qs = '', e = env } = {}) {
  const r = await worker.fetch(req(`/?action=${action}${qs}`, { user: secret ? undefined : user || undefined, method: method || (body ? 'POST' : 'GET'), body, secret }), e, ctx);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text };
}
async function pub(p = '/public/v1/tickets', method = 'GET', e = env) {
  const r = await worker.fetch(new Request('https://api.retjghub.com' + p, { method }), e, ctx);
  const text = method === 'HEAD' ? '' : await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text, headers: r.headers };
}
const feedStore = async (store) => ((await pub()).body?.stores || []).find(s => s.store === store)?.friday;
const SETTINGS = { enabled: true, capacity: 40, maxPerOrder: 4, opensDaysBefore: 1, opensAt: '00:00', closesAt: '08:30', lineBy: '08:45', couponText: null, couponCode: null };
const saveSettings = (store, over = {}, rev = 0, user = 'u-admin') =>
  call('ticket-settings-save', { user, body: { store, ...SETTINGS, ...over, expectedRevision: rev } });
const settingsRev = (store) => db.prepare('SELECT revision FROM ticket_settings WHERE store = ?').get(store)?.revision;
const eventRow = (store, date) => db.prepare('SELECT * FROM ticket_events WHERE store = ? AND event_date = ?').get(store, date);
const audits = (entity) => db.prepare('SELECT COUNT(*) n FROM content_audit WHERE entity = ?').get(entity).n;
let nonce = 0;
function order(eventId, qty, status, holdUntil = null) {
  nonce++;
  db.prepare(`INSERT INTO ticket_orders (event_id, qty, name, email, status, form_nonce, hold_until, token_hash, short_code, created_at)
    VALUES (?, ?, 'Pat', ?, ?, ?, ?, ?, ?, '2026-12-03T06:00:00Z')`).run(eventId, qty, `p${nonce}@example.com`, status, `n${nonce}`, holdUntil, `h${nonce}`, `C${nonce}`);
}
const ACTIONS = ['ticket-settings', 'ticket-settings-save', 'ticket-events', 'ticket-event-save'];
const READS = ['ticket-settings', 'ticket-events'];

// ── N: the worker deployed before migration-107 ─────────────────────────────
await section('N', async () => {
  const { env: env0 } = setup(false);
  const f = await pub('/public/v1/tickets', 'GET', env0);
  eq([f.status, f.body?.stores], [200, []], 'N 🛑 with no ticket tables the feed is a 200 with no stores');
  eq(Object.keys(f.body || {}), ['version', 'generatedAt', 'dealsLabel', 'stores'], 'N   in the feed\'s shape');
  for (const a of ACTIONS) {
    const r = await call(a, { e: env0, qs: READS.includes(a) ? '&store=BL1' : '', body: READS.includes(a) ? undefined : { store: 'BL1' } });
    eq([r.status, r.body?.code], [503, 'NOT_MIGRATED'], `N 🛑 ${a} answers a clear 503, not a crash`);
  }
  eq((await pub('/public/v1/stores/BL9', 'GET', env0)).status, 404, 'N the store feed still answers as before');
  // A migration stopped part-way counts as not run.
  const { db: db2, env: env2 } = setup(false);
  db2.exec(M107.split('CREATE TABLE IF NOT EXISTS ticket_orders')[0]);
  eq((await call('ticket-events', { e: env2 })).body?.code, 'NOT_MIGRATED', 'N   two of four tables is still NOT_MIGRATED');
  const { db: db3, env: env3 } = setup(false);
  db3.exec(M107.split('CREATE TABLE IF NOT EXISTS marketing_contacts')[0]);
  eq((await call('ticket-events', { e: env3 })).body?.code, 'NOT_MIGRATED', 'N   three of four (no marketing_contacts) is still NOT_MIGRATED');
  // Re-runnable.
  db.exec(M107);
  ok(true, 'N   migration-107 runs twice without an error');
});

// ── S: settings ─────────────────────────────────────────────────────────────
await section('S', async () => {
  const empty = await call('ticket-settings', { qs: '&store=BL1' });
  eq([empty.status, empty.body?.settings?.enabled, empty.body?.settings?.revision], [200, false, 0], 'S a store with no settings reads as off, revision 0');
  eq([empty.body?.settings?.maxPerOrder, empty.body?.settings?.couponText, empty.body?.settings?.couponCode], [2, null, null], 'S   at most 2 per reservation by default (Brian 2026-12-09), no coupon');
  eq((await call('ticket-settings', { user: 'u-mgr1', qs: '&store=BL4' })).status, 403, 'S 🛑 a BL1 manager cannot read BL4\'s settings');
  eq((await call('ticket-settings', { user: 'u-mgr1', qs: '&store=BL1' })).body?.canEditSettings, false, 'S   a manager reads their own store, and can\'t edit settings');

  const mgr = await saveSettings('BL1', {}, 0, 'u-mgr1');
  eq([mgr.status, mgr.body?.code], [403, 'REVIEWER_ONLY'], 'S 🛑 a manager cannot save ticket settings');
  const sec = await call('ticket-settings-save', { secret: env.SNAPSHOT_SECRET, body: { store: 'BL1', ...SETTINGS, expectedRevision: 0 } });
  eq([sec.status, sec.body?.code], [403, 'SESSION_ONLY'], 'S 🛑 the X-Snapshot-Secret bypass is refused');
  eq(settingsRev('BL1'), undefined, 'S   …and neither wrote anything');

  for (const [over, why] of [[{ capacity: 0 }, 'on with no spots'], [{ closesAt: '09:00' }, 'sales closing after the line forms'],
    [{ opensDaysBefore: 0, opensAt: '08:30' }, 'opening when sales close'], [{ maxPerOrder: 0 }, 'max per order 0'],
    [{ opensAt: '24:00' }, 'a time that is not HH:MM'], [{ capacity: 1.5 }, 'a fractional capacity'], [{ enabled: 'yes' }, 'enabled as text'],
    [{ opensAt: ['08:30'] }, 'a time sent as a list'], [{ extra: 1 }, 'an unknown field'],
    [{ couponCode: 'BINS5' }, 'a coupon code with no offer'], [{ couponText: '$5 off\nBcc: x@y.z' }, 'an offer on two lines (it goes into emails)'],
    [{ couponText: 'x'.repeat(141) }, 'an offer over 140 characters'], [{ couponText: '$5 off', couponCode: 'BIN S5' }, 'a code with a space'],
    [{ couponText: 5 }, 'an offer that is not text'], [{ couponCode: undefined }, 'a body without couponCode'],
    [{ couponText: '$5 off\u2028Bcc: x@y.z' }, 'an offer with a Unicode line break'], [{ couponText: '\u200b' }, 'an offer of one invisible character'],
    [{ couponText: '$5 off \u202eSB' }, 'an offer with a right-to-left override'], [{ couponText: '$5\toff' }, 'an offer with a tab']]) {
    eq((await saveSettings('BL1', over)).status, 400, `S refuses ${why}`);
  }
  eq((await call('ticket-settings-save', { body: { store: 'BL1', enabled: true, expectedRevision: 0 } })).status, 400, 'S refuses a partial body (every field is required)');
  eq((await saveSettings('BL9')).status, 400, 'S refuses an unknown store');

  const a = await saveSettings('BL1');
  eq([a.status, a.body?.settings?.enabled, a.body?.settings?.capacity, a.body?.settings?.revision], [200, true, 40, 1], 'S an admin turns BL1 on: 40 spots, revision 1');
  eq(audits('ticket_settings'), 1, 'S   with one audit row');
  const again = await saveSettings('BL1');
  eq([again.status, again.body?.code], [409, 'STALE'], 'S 🛑 a second "new" save of the same store is STALE, not a silent overwrite');
  eq((await saveSettings('BL1', { capacity: 50 }, 7)).body?.code, 'STALE', 'S 🛑 a wrong revision is STALE');
  eq(audits('ticket_settings'), 1, 'S   and neither refused save left an audit row');
  eq((await saveSettings('BL1', { capacity: 50 }, 1)).body?.settings?.capacity, 50, 'S   the right revision saves');
  eq((await saveSettings('BL1', {}, 2)).body?.settings?.revision, 3, 'S   back to 40 (revision 3)');
  const cp = (await saveSettings('BL1', { couponText: '  $5 off $25 with your ticket  ', couponCode: 'BINS5' }, 3)).body?.settings;
  eq([cp?.couponText, cp?.couponCode, cp?.revision], ['$5 off $25 with your ticket', 'BINS5', 4], 'S an admin sets this week\'s coupon (trimmed)');
  const nc = (await saveSettings('BL1', { couponText: '', couponCode: '' }, 4)).body?.settings;
  eq([nc?.couponText, nc?.couponCode, nc?.revision], [null, null, 5], 'S   and blanks clear it');
  eq((await call('ticket-settings-save', { user: 'u-su', body: { store: 'BL14', ...SETTINGS, enabled: false, expectedRevision: 0 } })).status, 200, 'S a superuser saves BL14, tickets off');
  eq((await saveSettings('BL4')).status, 200, 'S BL4 (not on the website) has tickets on');
});

// ── W: the sales window, in the store's own time ────────────────────────────
await section('W', async () => {
  at('2026-12-02T15:00:00Z'); // Wed 10:00 EST
  const f = await feedStore('BL1');
  eq([f?.date, f?.state, f?.left], ['2026-12-04', 'upcoming', null], 'W Wednesday: this Friday is upcoming, with no count shown');
  eq([f?.salesOpenAt, f?.salesCloseAt], ['2026-12-03T05:00:00.000Z', '2026-12-04T13:30:00.000Z'], 'W   opens Thu 00:00 EST, closes Fri 08:30 EST');
  eq([f?.lineBy, f?.maxPerOrder], ['08:45', 4], 'W   line by 08:45, at most 4 per reservation');
  at('2026-12-03T04:59:59Z');
  eq((await feedStore('BL1'))?.state, 'upcoming', 'W one second before Thursday midnight: upcoming');
  at('2026-12-03T05:00:00Z');
  const open = await feedStore('BL1');
  eq([open?.state, open?.left], ['on_sale', 40], 'W at Thursday midnight: on sale, 40 left');
  at('2026-12-04T13:29:59Z');
  eq((await feedStore('BL1'))?.state, 'on_sale', 'W Friday 08:29:59: still on sale');
  at('2026-12-04T13:30:00Z');
  const next = await feedStore('BL1');
  eq([next?.date, next?.state], ['2026-12-11', 'upcoming'], 'W at 08:30 the site moves on to next Friday');

  // The feed's cache ends at the next boundary, so "upcoming" can't outlive the opening.
  at('2026-12-03T04:59:30Z');
  const cc = (await pub()).headers.get('cache-control');
  eq(cc, 'public, max-age=30', 'W 🛑 the cache ends at the opening, not 60 s later');

  // DST: US clocks spring forward Sunday 2027-03-14. A Friday whose window starts in EST and ends in EDT.
  at('2027-03-13T06:00:00Z'); // Sat 01:00 EST
  eq((await saveSettings('BL1', { opensDaysBefore: 6 }, settingsRev('BL1'))).status, 200, 'W (BL1 opens 6 days before, for the DST check)');
  const d = await feedStore('BL1');
  eq([d?.date, d?.salesOpenAt, d?.salesCloseAt, d?.state], ['2027-03-19', '2027-03-13T05:00:00.000Z', '2027-03-19T12:30:00.000Z', 'on_sale'],
    'W 🛑 DST week: opens Sat 00:00 EST (05:00Z), closes Fri 08:30 EDT (12:30Z)');
  eq((await saveSettings('BL1', {}, settingsRev('BL1'))).status, 200, 'W (back to 1 day before)');
  const d2 = await feedStore('BL1');
  eq([d2?.salesOpenAt, d2?.state], ['2027-03-18T04:00:00.000Z', 'upcoming'], 'W   the default window that week opens Thu 00:00 EDT (04:00Z)');
});

// ── P: what the public list shows, and what it never shows ──────────────────
await section('P', async () => {
  at('2026-12-03T15:00:00Z'); // Thu 10:00 EST, BL1 on sale
  const r = await pub();
  eq(r.status, 200, 'P the feed answers 200');
  eq((r.body?.stores || []).map(s => s.store), ['BL1'], 'P 🛑 only BL1: BL14 has tickets off, BL4 is not on the website');
  eq(Object.keys(r.body || {}), ['version', 'generatedAt', 'dealsLabel', 'stores'], 'P   top level is exactly version, generatedAt, dealsLabel, stores');
  eq(r.body?.dealsLabel, 'Email me Bargain Lane deals', 'P   dealsLabel: the deals box\'s words, so the site shows what the Hub stores as consent');
  eq(Object.keys(r.body?.stores?.[0] || {}), ['store', 'timezone', 'friday', 'sales', 'saleDays'], 'P   a store is exactly store, timezone, friday, sales, saleDays');
  eq([r.body?.stores?.[0]?.sales, r.body?.stores?.[0]?.saleDays], [[r.body?.stores?.[0]?.friday], ['fri']], 'P 🛑 one sale open: `sales` is that one, field for field, and the bins start on Fridays');
  eq(r.body?.stores?.[0]?.timezone, 'America/New_York', 'P   timezone: the store\'s own, for the site to say "Thursday 12:00 AM"');
  eq(Object.keys(r.body?.stores?.[0]?.friday || {}), ['date', 'lineBy', 'salesOpenAt', 'salesCloseAt', 'state', 'left', 'maxPerOrder'], 'P 🛑 a Friday carries only the allowlisted fields');
  ok(!/@|"id"|revision|created_by|updated_by|email|name/i.test(JSON.stringify(r.body?.stores)), 'P 🛑 no email, name, id or audit field anywhere in the stores');
  db.prepare("UPDATE ticket_settings SET coupon_text = '$5 off $25', coupon_code = 'BINS5' WHERE store = 'BL1'").run();
  const withCoupon = await pub();
  ok(withCoupon.body?.stores?.length === 1 && !/BINS5|\$5 off|coupon/i.test(withCoupon.text), 'P 🛑 the coupon is for ticket holders: never in the public feed');
  db.prepare("UPDATE ticket_settings SET coupon_text = NULL, coupon_code = NULL WHERE store = 'BL1'").run();
  eq(r.headers.get('access-control-allow-origin'), '*', 'P   readable cross-origin, no credentials');
  const head = await pub('/public/v1/tickets', 'HEAD');
  eq([head.status, head.text], [200, ''], 'P   HEAD answers with no body');
  eq((await pub('/public/v1/tickets', 'POST')).status, 405, 'P 🛑 POST is refused (reservations come in T2, on their own route)');
  eq((await pub('/public/v1/tickets/x')).status, 404, 'P   anything under it is 404');

  // A Friday the store is closed (holiday override) has no tickets, and says so.
  db.prepare("INSERT INTO store_day_overrides (store, date, closed, created_by, created_at) VALUES ('BL1', '2026-12-04', 1, 'x', 'x')").run();
  const c = await feedStore('BL1');
  eq([c?.date, c?.state, c?.left], ['2026-12-04', 'closed', null], 'P 🛑 a closed Friday reads "closed", with no count');
  db.prepare("DELETE FROM store_day_overrides WHERE store = 'BL1'").run();
});

// ── E: one Friday, changed by its store ─────────────────────────────────────
await section('E', async () => {
  at('2026-12-03T15:00:00Z'); // Thu 10:00 EST
  const ev = await call('ticket-events', { user: 'u-mgr1' });
  eq(ev.body?.stores?.map(s => s.store), ['BL1'], 'E 🛑 a BL1 manager\'s list has BL1 only');
  eq(ev.body?.stores?.[0]?.fridays?.map(f => f.date), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25'], 'E   four Fridays, this one first');
  eq([ev.body?.stores?.[0]?.canEdit, ev.body?.canEditSettings], [true, false], 'E   a manager can change their Fridays, not the settings');
  ok(!JSON.stringify(ev.body).includes('BL4'), 'E 🛑 no BL4 anywhere in a BL1 manager\'s list');
  const two = await call('ticket-events', { user: 'u-mgr2' });
  eq(two.body?.stores?.map(s => s.store), ['BL1', 'BL4'], 'E   a BL1+BL4 manager sees both');
  // Staff (associates) pass the financial gate only through a page grant; the door page that gives
  // them one is slice T3. Until then they reach none of this.
  const staff = await call('ticket-events', { user: 'u-staff' });
  eq([staff.status, staff.body?.code], [403, 'NO_FINANCIAL_ACCESS'], 'E   staff don\'t reach the Fridays list yet (T3 gives the door page)');
  eq((await call('ticket-events', { user: 'u-mgr1', qs: '&store=BL4' })).status, 403, 'E 🛑 a BL1 manager asking for BL4 is refused');
  const all = await call('ticket-events');
  eq(all.body?.stores?.map(s => s.store), ['BL1', 'BL4', 'BL14'], 'E   an admin sees every store with settings, on or off');
  eq(all.body?.stores?.find(s => s.store === 'BL14')?.fridays?.[0]?.state, 'off', 'E   a store with tickets off shows its Fridays as off');

  const save = (body, user = 'u-mgr1') => call('ticket-event-save', { user, body: { store: 'BL1', date: '2026-12-04', ...body } });
  eq((await save({ status: 'paused', expectedRevision: 0 }, 'u-staff')).status, 403, 'E 🛑 staff cannot pause a Friday');
  eq((await save({ status: 'paused', expectedRevision: 0 }, 'u-exec')).body?.code, 'EDIT', 'E 🛑 nor can an executive (sees every store, manages none)');
  eq((await call('ticket-event-save', { user: 'u-mgr1', body: { store: 'BL4', date: '2026-12-04', status: 'paused', expectedRevision: 0 } })).body?.code, 'EDIT', 'E 🛑 a BL1 manager cannot change a BL4 Friday');
  eq((await call('ticket-event-save', { secret: env.SNAPSHOT_SECRET, body: { store: 'BL1', date: '2026-12-04', status: 'paused', expectedRevision: 0 } })).body?.code, 'SESSION_ONLY', 'E 🛑 the secret bypass is refused');
  eq((await save({ date: '2026-12-05', status: 'paused', expectedRevision: 0 })).status, 409, 'E refuses a day that week\'s sale isn\'t on');
  eq((await save({ date: '2027-01-01', status: 'paused', expectedRevision: 0 })).status, 400, 'E 🛑 refuses the 5th Friday out: only the 4 listed can change');
  eq((await save({ status: 'cancelled', expectedRevision: 0 })).status, 400, 'E refuses "cancelled" (it comes with T2, which emails people)');
  eq((await save({ expectedRevision: 0 })).status, 400, 'E refuses a change of nothing');
  eq(eventRow('BL1', '2026-12-04'), undefined, 'E   none of those made a row');

  const p = await save({ status: 'paused', expectedRevision: 0 });
  eq([p.status, p.body?.friday?.state, p.body?.friday?.revision], [200, 'paused', 1], 'E the manager pauses this Friday: a row at revision 1');
  const row = eventRow('BL1', '2026-12-04');
  eq([row?.capacity, row?.max_per_order, row?.sales_open_at, row?.sales_close_at, row?.line_by, row?.created_by],
    [40, 4, '2026-12-03T05:00:00.000Z', '2026-12-04T13:30:00.000Z', '08:45', 'howardbrian260@gmail.com'], 'E   made from the settings of that moment');
  eq(audits('ticket_event'), 1, 'E   with one audit row');
  eq((await feedStore('BL1'))?.state, 'paused', 'E   and the website shows it paused');
  eq((await save({ status: 'on_sale', expectedRevision: 0 })).body?.code, 'STALE', 'E 🛑 a second "new" change of the same Friday is STALE');
  eq((await save({ status: 'on_sale', expectedRevision: 9 })).body?.code, 'STALE', 'E 🛑 a wrong revision is STALE');
  eq(audits('ticket_event'), 1, 'E   no audit row for either');
  eq((await save({ status: 'on_sale', capacity: 30, expectedRevision: 1 })).body?.friday?.state, 'on_sale', 'E reopened, with 30 spots');

  // 🔑 The row keeps its spots: changing the store's settings later doesn't move this Friday.
  eq((await saveSettings('BL1', { capacity: 100 }, settingsRev('BL1'))).status, 200, 'E (BL1 settings → 100 spots)');
  const fr = (await call('ticket-events', { user: 'u-mgr1' })).body?.stores?.[0]?.fridays;
  eq([fr?.[0]?.capacity, fr?.[1]?.capacity], [30, 100], 'E 🛑 this Friday keeps its 30; next Friday (no row) follows the settings');

  // Counting, the way T2's reservations will be counted: confirmed + holds not yet past.
  const id = eventRow('BL1', '2026-12-04').id;
  // 🔑 Times as toISOString() writes them: ISO strings compare as text, so '…00Z' > '…00.000Z'.
  order(id, 3, 'confirmed'); order(id, 2, 'held', '2026-12-03T15:20:00.000Z'); order(id, 5, 'held', '2026-12-03T14:00:00.000Z');
  order(id, 4, 'expired'); order(id, 6, 'cancelled');
  db.prepare('UPDATE ticket_orders SET admitted_qty = 2 WHERE event_id = ? AND status = \'confirmed\'').run(id);
  const f0 = (await call('ticket-events', { user: 'u-mgr1' })).body?.stores?.[0]?.fridays?.[0];
  eq([f0?.confirmed, f0?.held, f0?.taken, f0?.left, f0?.admitted], [3, 2, 5, 25, 2], 'E 🛑 a hold past its time, expired and cancelled rows don\'t count');
  eq((await feedStore('BL1'))?.left, 25, 'E   the website shows 25 left');
  const below = await save({ capacity: 4, expectedRevision: 2 });
  eq([below.status, below.body?.code, below.body?.taken], [409, 'BELOW_TAKEN', 5], 'E 🛑 a Friday can\'t drop below the spots already held');
  eq(eventRow('BL1', '2026-12-04').capacity, 30, 'E   and it didn\'t');
  const exact = await save({ capacity: 5, expectedRevision: 2 });
  eq([exact.status, exact.body?.friday?.state, exact.body?.friday?.left], [200, 'full', 0], 'E   down to exactly the 5 held: full');
  at('2026-12-03T15:20:00Z'); // the 2-spot hold runs out
  eq((await feedStore('BL1'))?.left, 2, 'E   when a hold runs out its spots come back, with no cron');
  // The table itself refuses what would break counting or the door (migration-107's CHECKs).
  let threw = false; try { order(id, 1, 'held'); } catch (_) { threw = true; }
  eq(threw, true, 'E 🛑 the table refuses a hold with no end time (it would never count)');
  threw = false; try { db.prepare('UPDATE ticket_orders SET admitted_qty = qty + 1 WHERE event_id = ?').run(id); } catch (_) { threw = true; }
  eq(threw, true, 'E 🛑 and admitting more people than were reserved');
  // SQLite compares text case-sensitively, so the table insists on lower case: A@x.com can't be a second a@x.com.
  threw = false;
  try { db.prepare(`INSERT INTO ticket_orders (event_id, qty, email, status, form_nonce, hold_until, token_hash, short_code, created_at)
    VALUES (?, 1, 'Pat@Example.com', 'held', 'nU', '2026-12-03T16:00:00.000Z', 'hU', 'CU', '2026-12-03T06:00:00.000Z')`).run(id); } catch (_) { threw = true; }
  eq(threw, true, 'E 🛑 a reservation email that is not lower-cased is refused');
  const mc = (email, hash) => { try { db.prepare(`INSERT INTO marketing_contacts (email, source, consent_text, consented_at, unsubscribe_token_hash)
    VALUES (?, 'bin_tickets', 'Email me Bargain Lane deals', '2026-12-03T06:00:00.000Z', ?)`).run(email, hash); return true; } catch (_) { return false; } };
  eq([mc('A@x.com', 'u1'), mc('a@x.com', null), mc('a@x.com', 'u2'), mc('a@x.com', 'u3')], [false, false, true, false],
    'E 🛑 marketing contacts: lower case only, always an unsubscribe link, one row per email');
  order(id, 3, 'confirmed'); // 6 taken on a Friday of 5
  const over = await save({ status: 'paused', expectedRevision: 3 });
  eq([over.status, over.body?.code, over.body?.taken], [409, 'BELOW_TAKEN', 6], 'E   a Friday already over its spots says so, not "reload"');

  at('2026-12-04T13:30:00Z'); // sales closed
  eq((await save({ status: 'paused', expectedRevision: 3 })).body?.code, 'ENDED', 'E 🛑 a Friday whose sales have closed can\'t be changed');
  at('2026-12-03T15:00:00Z');
  eq((await call('ticket-event-save', { user: 'u-mgr1', body: { store: 'BL1', date: '2026-12-11', status: 'paused', expectedRevision: 0 } })).status, 200, 'E next Friday can be paused ahead of time');
  db.prepare("UPDATE ticket_settings SET enabled = 0 WHERE store = 'BL1'").run();
  eq((await call('ticket-event-save', { user: 'u-mgr1', body: { store: 'BL1', date: '2026-12-18', status: 'paused', expectedRevision: 0 } })).body?.code, 'TICKETS_OFF', 'E a store with tickets off can\'t start a Friday');
  eq((await pub()).body?.stores, [], 'E   and drops off the website');
  const off = (await call('ticket-events', { user: 'u-mgr1' })).body?.stores?.[0]?.fridays?.[1];
  eq([off?.date, off?.revision, off?.state], ['2026-12-11', 1, 'off'], 'E 🛑 a Friday that already has a row reads off too, not on sale');
});

// ── F: a D1 error is an error, not "not migrated" ───────────────────────────
await section('F', async () => {
  const real = env.DB;
  const bad = { ...env, DB: { prepare: (sql) => {
    const st = real.prepare(sql);
    return /pragma_table_info\('ticket_/.test(sql) ? { ...st, first: async () => { throw new Error('D1_ERROR: network blip'); } } : st;
  }, batch: (s) => real.batch(s) } };
  const r = await pub('/public/v1/tickets', 'GET', bad);
  eq([r.status, r.headers.get('cache-control')], [503, 'no-store'], 'F 🛑 the feed answers 503 no-store, never a cached "no stores"');
  let code; try { code = (await call('ticket-events', { e: bad })).body?.code; } catch (_) { code = 'threw'; }
  eq(code !== 'NOT_MIGRATED', true, 'F 🛑 the Hub doesn\'t blame migration-107 for a D1 error');
});

// ── G: wiring ───────────────────────────────────────────────────────────────
await section('G', async () => {
  for (const a of ACTIONS) {
    const wrong = await call(a, { method: READS.includes(a) ? 'POST' : 'GET', qs: '&store=BL1', body: READS.includes(a) ? {} : undefined });
    eq(wrong.status, 405, `G ${a} refuses the wrong method`);
    eq((await call(a, { user: null, qs: '&store=BL1', body: READS.includes(a) ? undefined : {} })).status, 401, `G 🛑 ${a} signed out is 401`);
  }
});

// ── K: check-in closes at a set time (migration-115; Brian, 2026-12-17: 9 AM by default, set per store) ──
await section('K', async () => {
  const col = (store) => db.prepare('SELECT checkin_closes c FROM ticket_settings WHERE store = ?').get(store)?.c;
  const first = await saveSettings('BL16');
  eq([first.status, first.body?.settings?.checkInCloses, col('BL16')], [200, '09:00', '09:00'], 'K a store saved without the field gets 9:00 AM');
  const moved = await saveSettings('BL16', { checkInCloses: '09:30' }, settingsRev('BL16'));
  eq([moved.status, moved.body?.settings?.checkInCloses, col('BL16')], [200, '09:30', '09:30'], 'K   set to 9:30');
  eq((await saveSettings('BL16', { capacity: 41 }, settingsRev('BL16'))).body?.settings?.checkInCloses, '09:30', 'K   a save from a page without the field keeps 9:30');
  eq((await call('ticket-settings', { qs: '&store=BL16' })).body?.settings?.checkInCloses, '09:30', 'K   and it reads back');
  const same = await saveSettings('BL16', { checkInCloses: '08:45' }, settingsRev('BL16'));
  eq([same.status, same.body?.error], [400, 'Check-in must close after the line forms (lineBy)'], 'K 🛑 not at or before the line-by time');
  for (const bad of ['9am', '9:00', '24:00', ['09:00'], 900]) {
    eq((await saveSettings('BL16', { checkInCloses: bad }, settingsRev('BL16'))).body?.error, 'checkInCloses is HH:MM', `K 🛑 ${JSON.stringify(bad)} is refused`);
  }
  eq(col('BL16'), '09:30', 'K   nothing refused was written');
});

Date.now = realNow;
console.log(`${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
