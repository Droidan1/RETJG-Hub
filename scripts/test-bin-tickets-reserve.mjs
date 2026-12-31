// Friday Bargain Bins tickets, slice T2 (migration-108): the website's reservations, driven through the REAL
// worker.fetch on real sqlite, with Resend faked at fetch and the clock pinned.
//
// What it pins (docs/plans/bin-tickets.md §6.2–6.4, Brian's decisions 2026-12-09):
// - only the site's key reaches these routes; a browser or a script at api.retjghub.com gets nothing
// - a Friday can't be overfilled: the last spot goes to one person; a hold stops counting after 30 minutes
// - the same form sent twice is one reservation and one email; one live reservation per email per Friday
// - confirming draws random numbers that never collide (a party of 2 side by side), and sends the ticket once
// - the deals box adds a contact on CONFIRM only; an unsubscribe sticks; a first consent is never overwritten
// - nothing private leaves in an answer: no email, id or hash
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.log('  FAIL ' + m); } else console.log('  ok   ' + m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
async function section(name, fn) {
  console.log(`\n${name}`);
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
}

// Resend, faked. failNext makes the next send fail as an outage would.
const mail = [];
let failMail = false;
const fakeFetch = async (url, opts = {}) => {
  if (String(url) === 'https://api.resend.com/emails') {
    if (failMail) return new Response(JSON.stringify({ message: 'down' }), { status: 500 });
    const body = JSON.parse(opts.body);
    mail.push({ ...body, key: (opts.headers || {})['Idempotency-Key'] });
    return new Response(JSON.stringify({ id: 'msg-' + mail.length }), { status: 200 });
  }
  throw new Error('outbound fetch blocked: ' + String(url).slice(0, 60));
};
const worker = await loadWorker(repo);
globalThis.fetch = fakeFetch;
// waitUntil work (the ticket email goes after the answer) is awaited by post(), as the runtime would finish it.
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); }, passThroughOnException() {} };

let NOW = Date.parse('2026-12-03T15:00:00Z');   // Thursday 10:00 Eastern: Friday Dec 4 is on sale
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };

const KEY = 'site-key-for-tests-0123456789abcdef';
const SIGNING = 'hub-only-signing-key-for-tests';
const M107 = fs.readFileSync(path.join(repo, 'migration-107.sql'), 'utf8');
const M108 = fs.readFileSync(path.join(repo, 'migration-108.sql'), 'utf8');
function setup({ withNumbers = true, key = KEY, signing = SIGNING } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'migration-093.sql'), 'utf8'));
  db.exec(M107);
  if (withNumbers) db.exec(M108);
  applyMigrationAlters(db, repo);
  env.RESEND_API_KEY = 're_test';
  if (key) env.SITE_TICKETS_KEY = key;
  if (signing) env.TICKETS_SIGNING_KEY = signing;
  const profile = JSON.stringify({ displayName: 'Coliseum', address: { street: '4910 Coliseum Blvd', city: 'Fort Wayne', state: 'IN', zip: '46805' } });
  const ss = db.prepare("INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at) VALUES (?, 'America/New_York', ?, '{}', '{}', '{}', ?, 1, '2026-11-24')");
  ss.run('BL1', profile, 1); ss.run('BL4', '{}', 0); ss.run('BL14', '{}', 1);
  const ts = db.prepare("INSERT INTO ticket_settings (store, enabled, capacity, max_per_order, opens_days_before, opens_at, closes_at, line_by, coupon_text, coupon_code, revision, updated_by, updated_at) VALUES (?, ?, ?, 2, 1, '00:00', '08:30', '08:45', ?, ?, 1, 'x', 'x')");
  ts.run('BL1', 1, 3, '$5 off $25 with your ticket', 'BINS5'); ts.run('BL4', 1, 3, null, null); ts.run('BL14', 0, 3, null, null);
  return { db, env };
}
let { db, env } = setup();

let ipSeq = 0;   // a different address per call unless a test names one (the per-address cap has its own test)
async function post(route, body, { key = KEY, ip = `198.51.100.${(ipSeq++ % 250) + 1}`, method = 'POST', raw, e = env } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (key !== null) h['X-Site-Key'] = key;
  if (ip) h['X-Client-IP'] = ip;
  const r = await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/' + route,
    { method, headers: h, body: method === 'POST' ? (raw ?? JSON.stringify(body)) : undefined }), e, ctx);
  await Promise.all(pending.splice(0));
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text, headers: r.headers };
}
let seq = 0;
const nonce = () => 'n' + crypto.randomBytes(16).toString('hex');
const R = (over = {}) => ({ store: 'BL1', date: '2026-12-04', qty: 1, name: 'Pat Smith', email: `pat${++seq}@example.com`, deals: true,
  formNonce: nonce(), siteOrigin: 'https://bargainlane.com', ...over });
const linkToken = (m) => (/\/ticket\/([A-Za-z0-9_-]{43})/.exec(m.text) || [])[1];
const unsubToken = (m) => (/\/unsubscribe\/([A-Za-z0-9_-]{43})/.exec(m.text) || [])[1];
const orderByEmail = (email) => db.prepare('SELECT * FROM ticket_orders WHERE email = ? ORDER BY id DESC').get(email);
const feedLeft = async () => {
  const r = await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets'), env, ctx);
  return ((await r.json()).stores || []).find(s => s.store === 'BL1')?.friday?.left;
};
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

// ── K: only the site's server, keyed ─────────────────────────────────────────
await section('K', async () => {
  eq([(await post('reserve', R(), { key: null })).status, (await post('reserve', R(), { key: null })).body?.code], [401, 'BAD_KEY'], 'K 🛑 no X-Site-Key → 401');
  eq((await post('reserve', R(), { key: KEY.slice(0, -1) + 'x' })).status, 401, 'K 🛑 a wrong key → 401');
  const { env: noKey } = setup({ key: null });
  eq((await post('reserve', R(), { e: noKey })).body?.code, 'NOT_CONFIGURED', 'K   the Hub without SITE_TICKETS_KEY says so (503), never "open to all"');
  const { env: noSigning } = setup({ signing: null });
  eq((await post('reserve', R(), { e: noSigning })).body?.code, 'NOT_CONFIGURED', 'K   …or without its own TICKETS_SIGNING_KEY (unsubscribe links, address hashes)');
  const { env: noNums } = setup({ withNumbers: false });
  eq([(await post('reserve', R(), { e: noNums })).status, (await post('order', { token: 'x'.repeat(43) }, { e: noNums })).body?.code], [503, 'NOT_MIGRATED'],
    'K   before migration-108 every route answers 503 NOT_MIGRATED');
  eq((await post('reserve', null, { method: 'GET' })).status, 405, 'K   GET is refused (405)');
  eq((await post('anything', R())).status, 404, 'K   an unknown route is 404');
  eq((await post('reserve', null, { raw: 'x'.repeat(5000) })).status, 413, 'K   a body over 4 KB is refused');
  eq((await post('reserve', null, { raw: 'not json' })).status, 400, 'K   a body that is not JSON is refused');
  const r = await post('reserve', R({ evil: 1 }));
  eq([r.status, r.headers.get('cache-control'), r.headers.get('access-control-allow-origin')], [400, 'no-store', null], 'K   unknown fields refused; answers are no-store and not for browsers (no CORS)');
  eq(mail.length, 0, 'K   none of that sent an email');
});

// ── V: what a reservation must carry ─────────────────────────────────────────
await section('V', async () => {
  for (const [over, field, why] of [[{ store: 'BL9' }, 'store', 'an unknown store'], [{ date: '2026-02-31' }, 'date', 'a date that is not a real day'],
    [{ formNonce: 'short' }, 'formNonce', 'a missing form nonce'], [{ name: '   ' }, 'name', 'a blank name'],
    [{ name: 'Pat​Smith' }, 'name', 'a name with a hidden character'], [{ name: 'x'.repeat(61) }, 'name', 'a name over 60'],
    [{ name: 'www.evil-prize.example/claim x' }, 'name', 'a name that is a link (it would go into an email)'], [{ name: 'J.Smith' }, 'name', 'a dot before a letter'],
    [{ name: 'Pat2' }, 'name', 'a name with a digit'],
    [{ email: 'pat@' }, 'email', 'an address with no domain'], [{ email: 'pat example.com' }, 'email', 'an address with a space'],
    [{ email: 'a@b.com\nBcc: x@y.z' }, 'email', 'an address with a line break'], [{ deals: 'yes' }, 'deals', 'deals as text'],
    [{ qty: 0 }, 'qty', 'nobody'], [{ qty: 1.5 }, 'qty', 'a fraction of a person'], [{ qty: 3 }, 'qty', 'more than Coliseum\'s 2 per reservation']]) {
    const r = await post('reserve', R(over));
    eq([r.status, r.body?.field], [400, field], `V refuses ${why}`);
  }
  eq(db.prepare('SELECT COUNT(*) n FROM ticket_orders').get().n, 0, 'V   none of them wrote a row');
});

// ── G: only a Friday that is on sale, at a store with tickets on, on the website ──
await section('G', async () => {
  eq((await post('reserve', R({ store: 'BL4' }))).body?.code, 'NOT_ON_SALE', 'G 🛑 a store whose page is off the website takes none');
  eq((await post('reserve', R({ store: 'BL14' }))).body?.code, 'NOT_ON_SALE', 'G 🛑 a store with tickets off takes none');
  eq((await post('reserve', R({ date: '2026-12-11' }))).body?.code, 'NOT_ON_SALE', 'G   next Friday, before its sales open (Thursday), takes none');
  eq((await post('reserve', R({ date: '2027-01-08' }))).body?.code, 'NOT_ON_SALE', 'G   a Friday past the 4 listed takes none');
  eq((await post('reserve', R({ date: '2026-12-05' }))).body?.code, 'NOT_ON_SALE', 'G   a Saturday no sale was moved to takes none');
  db.prepare("INSERT INTO store_day_overrides (store, date, closed, created_by, created_at) VALUES ('BL1', '2026-12-04', 1, 'x', 'x')").run();
  eq((await post('reserve', R())).body?.code, 'NOT_ON_SALE', 'G   a Friday the store is closed takes none');
  db.prepare("DELETE FROM store_day_overrides").run();
  // 🛑 Turned off after a Friday already has a row: the row stays, the reservations stop.
  db.prepare("INSERT INTO ticket_events (store, event_date, capacity, max_per_order, sales_open_at, sales_close_at, line_by, status, revision, created_at) VALUES ('BL14', '2026-12-04', 3, 2, '2026-12-03T05:00:00.000Z', '2026-12-04T13:30:00.000Z', '08:45', 'on_sale', 1, 'x')").run();
  eq((await post('reserve', R({ store: 'BL14' }))).body?.code, 'NOT_ON_SALE', 'G 🛑 an on-sale row at a store turned off takes none');
  at('2026-12-04T13:30:00Z');
  eq((await post('reserve', R())).body?.code, 'NOT_ON_SALE', 'G   at 8:30 Friday sales are closed');
  at('2026-12-03T15:00:00Z');
  eq([db.prepare('SELECT COUNT(*) n FROM ticket_orders').get().n, mail.length], [0, 0], 'G   nothing written, nothing sent');
});

// ── H: a reservation is a 30-minute hold and one email ───────────────────────
let first;
await section('H', async () => {
  first = R({ email: '  Pat.Smith@Example.COM ', name: '  Pat   Smith ' });
  const r = await post('reserve', first);
  eq([r.status, r.body], [200, { ok: true, sent: true }], 'H a reservation answers only {ok, sent}');
  const ev = db.prepare("SELECT * FROM ticket_events WHERE store = 'BL1' AND event_date = '2026-12-04'").get();
  eq([ev?.capacity, ev?.max_per_order, ev?.created_by, ev?.sales_close_at], [3, 2, 'website', '2026-12-04T13:30:00.000Z'], 'H   the Friday\'s row was made from the settings');
  const o = orderByEmail('pat.smith@example.com');
  eq([o?.status, o?.name, o?.qty, o?.hold_until, o?.marketing_opt_in], ['held', 'Pat Smith', 1, '2026-12-03T15:30:00.000Z', 1], 'H   held 30 minutes, email lower-cased, name tidied');
  ok(/^[0-9a-f]{32}$/.test(o?.ip_hash || '') && !JSON.stringify(o).includes('198.51.100.'), 'H   the address is a keyed hash, not the address');
  eq(mail.length, 1, 'H   one email');
  const m = mail[0], token = linkToken(m);
  eq([m.to, m.from, m.reply_to, m.key], [['pat.smith@example.com'], 'Bargain Lane <noreply@retjghub.com>', 'assistance@bargainlane.com', `ticket-hold-${o.id}`],
    'H   to them, from "Bargain Lane", replies to assistance@, with an idempotency key');
  ok(/Coliseum/.test(m.subject) && /Friday, December 4/.test(m.text) && /by 10:30 AM/.test(m.text), `H   it says where, when and by when to confirm (${m.subject})`);
  ok(m.text.startsWith('Hello,') && !/Pat|Smith/.test(m.text + m.html), 'H 🛑 and no name: it goes to whatever address was typed');
  ok(token && o.token_hash === sha(token) && !JSON.stringify(o).includes(token), 'H 🛑 the link\'s token is stored only as its SHA-256');
  ok(m.text.includes(`https://bargainlane.com/ticket/${token}`) && m.html.includes(`https://bargainlane.com/ticket/${token}`), 'H   the link goes to bargainlane.com/ticket/<token>');
  eq(await feedLeft(), 2, 'H   the website shows 2 left');
  // The same form again: same answer, no second row, no second email.
  eq((await post('reserve', first)).body, { ok: true, sent: true }, 'H 🛑 the same form sent twice answers the same');
  eq([db.prepare('SELECT COUNT(*) n FROM ticket_orders').get().n, mail.length], [1, 1], 'H   …with one reservation and one email');
  eq((await post('reserve', { ...first, email: 'someone@else.com' })).body?.code, 'FORM_USED', 'H   the same form with another address is refused');
  eq((await post('reserve', R({ email: 'PAT.SMITH@example.com' }))).body?.code, 'ALREADY_RESERVED', 'H 🛑 one live reservation per email per Friday');
  const preview = await post('reserve', R({ siteOrigin: 'https://bargainlane-site.example.workers.dev' }));
  ok(preview.status === 200 && mail.at(-1).text.includes('https://bargainlane-site.example.workers.dev/ticket/'), 'H   a reservation from the test address links back to it');
  await post('reserve', R({ siteOrigin: 'https://evil.example.com', email: 'x1@example.com' }));
  ok(mail.at(-1).text.includes('https://bargainlane.com/ticket/'), 'H 🛑 an origin that is not ours falls back to bargainlane.com');
});

// ── C: a Friday can't be overfilled ──────────────────────────────────────────
await section('C', async () => {
  eq(await feedLeft(), 0, 'C (three holds: Coliseum is full)');
  const full = await post('reserve', R());
  eq([full.status, full.body?.code, full.body?.left], [409, 'FULL', 0], 'C 🛑 the next one is FULL');
  // Holds run out after 30 minutes, and their spots come back with no cron.
  at('2026-12-03T15:31:00Z');
  eq(await feedLeft(), 3, 'C   31 minutes later the unconfirmed holds have freed their spots');
  const again = await post('reserve', R({ email: 'pat.smith@example.com', qty: 2 }));
  eq(again.status, 200, 'C   and the same address can reserve again (its old hold expired)');
  eq(db.prepare("SELECT status FROM ticket_orders WHERE id = ?").get(orderByEmail('pat.smith@example.com').id - 0).status, 'held', 'C   (its new hold)');
  eq(db.prepare("SELECT COUNT(*) n FROM ticket_orders WHERE status = 'expired'").get().n, 3, 'C   the old holds read expired');
  const two = await post('reserve', R({ qty: 2 }));
  eq([two.body?.code, two.body?.left], ['FULL', 1], 'C   2 people when 1 spot is left: FULL, with how many are left');
  // The last spot, two people at once: exactly one gets it.
  const [a, b] = await Promise.all([post('reserve', R()), post('reserve', R())]);
  eq([a.status, b.status].sort(), [200, 409], 'C 🛑 two people for the last spot: one wins, one is told FULL');
  eq(db.prepare("SELECT SUM(qty) s FROM ticket_orders WHERE status = 'held' AND hold_until > ?").get(new Date(NOW).toISOString()).s, 3, 'C   never more held than spots');
});

// ── O: opening the link confirms, draws numbers, sends the ticket once ───────
await section('O', async () => {
  const o = orderByEmail('pat.smith@example.com');
  const token = linkToken(mail.find(m => m.key === `ticket-hold-${o.id}`));
  const before = mail.length;
  const r = await post('order', { token, siteOrigin: 'https://bargainlane.com' });
  const t = r.body?.ticket;
  eq([r.status, t?.status, t?.qty, t?.numbers?.length, r.body?.confirmedNow], [200, 'confirmed', 2, 2, true], 'O the link confirms: 2 numbers for 2 people');
  ok(t.numbers[1] === t.numbers[0] + 1 && t.numbers[0] >= 1 && t.numbers[1] <= 3, `O   side by side, within 1…3 (${t.numbers})`);
  ok(/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/.test(t.shortCode), `O   a short code with no 0/O/1/I/L (${t.shortCode})`);
  eq(Object.keys(t), ['status', 'store', 'storeName', 'address', 'timezone', 'date', 'lineBy', 'qty', 'firstName', 'numbers', 'shortCode', 'admitted', 'holdUntil', 'salesCloseAt', 'canCancel', 'released', 'coupon', 'deals'],
    'O 🛑 the ticket is exactly these fields');
  ok(!r.text.includes('@') && !r.text.includes(o.token_hash) && !/"id"|ip_hash|email/.test(r.text), 'O 🛑 no email, id or hash in the answer');
  eq([t.storeName, t.firstName, t.lineBy, t.coupon, t.deals, t.canCancel], ['Coliseum', 'Pat', '08:45', { text: '$5 off $25 with your ticket', code: 'BINS5' }, 'subscribed', true],
    'O   store, first name only, line-by, the coupon, deals, can cancel');
  eq(mail.length, before + 1, 'O   one ticket email');
  const m = mail.at(-1);
  eq(m.key, `ticket-ok-${o.id}`, 'O   with its own idempotency key');
  ok(m.text.includes(`#${t.numbers[0]} and #${t.numbers[1]}`) && m.text.includes(t.shortCode) && m.text.includes('before 8:45 AM') && m.text.includes('4910 Coliseum Blvd'),
    'O   the numbers, the code, the 8:45 rule and the address');
  ok(m.text.includes('$5 off $25 with your ticket (code BINS5)') && m.html.includes('BINS5'), 'O   and the coupon');
  ok(unsubToken(m) && m.text.includes('Unsubscribe'), 'O   and, as they ticked the box, a way off the deals list');
  const again = await post('order', { token });
  eq([again.body?.ticket?.numbers, again.body?.confirmedNow, mail.length], [t.numbers, undefined, before + 1], 'O 🛑 opening it again: the same numbers, no second email');
  eq(db.prepare('SELECT COUNT(*) n FROM ticket_numbers WHERE order_id = ?').get(o.id).n, 2, 'O   two rows in ticket_numbers');
  // Deals: a contact written on confirm, with the box's words.
  const c = db.prepare('SELECT * FROM marketing_contacts WHERE email = ?').get('pat.smith@example.com');
  eq([c?.source, c?.store, c?.consent_text, c?.consented_at, c?.unsubscribed_at, c?.ticket_order_id], ['bin_tickets', 'BL1', 'Email me Bargain Lane deals', new Date(NOW).toISOString(), null, o.id],
    'O   the deals contact: source, store, the exact words, when');
  ok(c.unsubscribe_token_hash === sha(unsubToken(m)), 'O   its unsubscribe link matches its stored hash');
  eq((await post('order', { token: 'A'.repeat(43) })).body?.code, 'NOT_FOUND', 'O   an unknown token is NOT_FOUND');
  eq((await post('order', { token: 'short' })).status, 404, 'O   a malformed token is NOT_FOUND too (nothing to learn)');
});

// ── D: numbers never collide, and fill up at random ──────────────────────────
await section('D', async () => {
  // A fresh store-day with 80 spots: 20 reservations of 1 or 2 (30 people), all confirmed. 80 so that a free pair
  // always exists: t numbers taken leave at most t + 1 free runs, and 80 − t free numbers outnumber them while t < 40,
  // so some run holds two. At 40 spots random singles could break up every pair, and a party of 2 then rightly sits
  // apart: the side-by-side check below failed about 1 run in 20 (2026-12-11).
  db.prepare("UPDATE ticket_settings SET capacity = 80 WHERE store = 'BL1'").run();
  db.prepare("UPDATE ticket_events SET capacity = 80 WHERE store = 'BL1'").run();
  const tokens = [];
  for (let i = 0; i < 20; i++) {
    const r = await post('reserve', R({ qty: i % 2 + 1, deals: false }));
    if (r.status === 200) tokens.push(linkToken(mail.at(-1)));
  }
  for (const tk of tokens) await post('order', { token: tk });
  const all = db.prepare("SELECT number FROM ticket_numbers").all().map(r => r.number);
  eq(new Set(all).size, all.length, `D 🛑 ${all.length} numbers, every one different`);
  ok(all.every(n => n >= 1 && n <= 80), 'D   all within 1…80');
  ok(JSON.stringify([...all].sort((a, b) => a - b)) !== JSON.stringify([...all].sort((a, b) => a - b).map((_, i) => i + 1)) || all.length < 5,
    'D   not simply handed out 1, 2, 3… (they are drawn)');
  const pairs = db.prepare("SELECT line_from, line_to FROM ticket_orders WHERE status = 'confirmed' AND qty = 2").all();
  ok(pairs.length > 0 && pairs.every(p => p.line_to === p.line_from + 1), 'D   every party of 2 sits side by side');
  // Numbers already taken (another confirmation got there first) are never drawn.
  db.prepare("UPDATE ticket_settings SET capacity = 3 WHERE store = 'BL1'").run();
  const { db: d2, env: e2 } = setup();
  d2.exec("INSERT INTO ticket_events (id, store, event_date, capacity, max_per_order, sales_open_at, sales_close_at, line_by, status, revision, created_at) VALUES (7, 'BL1', '2026-12-04', 3, 2, '2026-12-03T05:00:00.000Z', '2026-12-04T13:30:00.000Z', '08:45', 'on_sale', 1, 'x')");
  d2.exec("INSERT INTO ticket_numbers (event_id, number, order_id) VALUES (7, 1, 900), (7, 3, 901)");
  const r = await post('reserve', R({ deals: false }), { e: e2 });
  const tk = linkToken(mail.at(-1));
  const t = (await post('order', { token: tk }, { e: e2 })).body?.ticket;
  eq([r.status, t?.numbers], [200, [2]], 'D 🛑 with 1 and 3 taken, the only free number is drawn');
  const r2 = await post('reserve', R({ deals: false }), { e: e2 });
  d2.exec("UPDATE ticket_events SET capacity = 4 WHERE id = 7");
  const t2 = (await post('order', { token: linkToken(mail.at(-1)) }, { e: e2 })).body?.ticket;
  eq([r2.status, t2?.numbers], [200, [4]], 'D   spots added later: the new number comes from above');
});

// ── X: an expired hold, a customer's cancel ──────────────────────────────────
await section('X', async () => {
  // A hold opened after its 30 minutes: expired, no numbers, no email.
  db.prepare("UPDATE ticket_settings SET capacity = 60 WHERE store = 'BL1'").run();
  db.prepare("UPDATE ticket_events SET capacity = 60 WHERE store = 'BL1'").run();
  await post('reserve', R({ email: 'late@example.com' }));
  const lateTok = linkToken(mail.at(-1));
  const sent = mail.length;
  at(new Date(NOW + 31 * 60000).toISOString());
  const late = await post('order', { token: lateTok });
  eq([late.body?.ticket?.status, late.body?.ticket?.numbers, mail.length], ['expired', [], sent], 'X   a link opened after 30 minutes: expired, no numbers, no email');
  ok(!db.prepare("SELECT 1 FROM marketing_contacts WHERE email = 'late@example.com'").get(), 'X 🛑 and no deals contact: only a confirmation adds one');
  // Cancel a confirmed ticket: its numbers come back.
  await post('reserve', R({ email: 'cancel@example.com', qty: 2 }));
  const tok = linkToken(mail.at(-1));
  const conf = (await post('order', { token: tok })).body?.ticket;
  const leftBefore = await feedLeft();
  const c = await post('cancel', { token: tok });
  eq([c.status, c.body?.ticket?.status, c.body?.ticket?.canCancel], [200, 'cancelled', false], 'X the customer cancels');
  eq(db.prepare('SELECT COUNT(*) n FROM ticket_numbers WHERE number IN (?, ?) AND event_id = (SELECT id FROM ticket_events WHERE store = \'BL1\')').get(conf.numbers[0], conf.numbers[1]).n, 0, 'X   its numbers are free again');
  eq(await feedLeft(), leftBefore + 2, 'X   and its spots');
  eq((await post('cancel', { token: tok })).body?.code, 'NOT_ACTIVE', 'X   cancelling twice is refused');
  // Admitted at the door (T3 sets this): no cancelling.
  await post('reserve', R({ email: 'door@example.com' }));
  const doorTok = linkToken(mail.at(-1));
  await post('order', { token: doorTok });
  db.prepare("UPDATE ticket_orders SET admitted_qty = 1 WHERE email = 'door@example.com'").run();
  eq((await post('cancel', { token: doorTok })).body?.code, 'ADMITTED', 'X   a ticket already admitted can\'t be cancelled');
  // After sales close: the 8:45 rule decides, not a cancel.
  await post('reserve', R({ email: 'friday@example.com' }));
  const friTok = linkToken(mail.at(-1));
  await post('order', { token: friTok });
  at('2026-12-04T13:31:00Z');
  const closed = await post('cancel', { token: friTok });
  eq([closed.body?.code, closed.body?.ticket?.status], ['CLOSED', 'confirmed'], 'X   after sales close a cancel is refused, the ticket stands');
  at('2026-12-03T17:00:00Z');
});

// ── U: unsubscribe, and it sticks ────────────────────────────────────────────
await section('U', async () => {
  const m = [...mail].reverse().find(x => x.to[0] === 'pat.smith@example.com' && unsubToken(x));
  const ut = unsubToken(m);
  const look = await post('unsubscribe', { token: ut, confirm: false });
  eq(look.body, { ok: true, unsubscribed: false, email: 'p•••@example.com' }, 'U the link first shows which address, partly hidden');
  eq((await post('unsubscribe', { token: ut, confirm: true })).body?.unsubscribed, true, 'U   confirming unsubscribes');
  const when = db.prepare("SELECT unsubscribed_at FROM marketing_contacts WHERE email = 'pat.smith@example.com'").get().unsubscribed_at;
  ok(!!when, 'U   unsubscribed_at is set');
  eq((await post('unsubscribe', { token: ut, confirm: true })).body?.unsubscribed, true, 'U   doing it again changes nothing');
  eq((await post('unsubscribe', { token: 'B'.repeat(43), confirm: true })).status, 404, 'U   an unknown token is 404');
  // 🛑 Brian, 2026-12-09: the ticked box never re-adds someone who left. (Their key is cleared here as if this were
  // another Friday: once per Friday per address has its own section, R.)
  db.prepare("UPDATE ticket_orders SET status = 'cancelled' WHERE email = 'pat.smith@example.com'").run();
  db.prepare("DELETE FROM ticket_email_keys WHERE email_key = 'pat.smith@example.com'").run();
  const r = await post('reserve', R({ email: 'pat.smith@example.com', deals: true }));
  const t = (await post('order', { token: linkToken(mail.at(-1)) })).body?.ticket;
  eq([r.status, t?.deals], [200, 'unsubscribed'], 'U 🛑 a new ticket with the box ticked: still unsubscribed, and the page can say so');
  eq(db.prepare("SELECT unsubscribed_at FROM marketing_contacts WHERE email = 'pat.smith@example.com'").get().unsubscribed_at, when, 'U   unsubscribed_at untouched');
  ok(!unsubToken(mail.at(-1)), 'U   and their ticket email has no deals line');
  // A contact already on the list keeps their FIRST consent.
  db.prepare("INSERT INTO marketing_contacts (email, source, consent_text, consented_at, unsubscribe_token_hash) VALUES ('early@example.com', 'bin_tickets', 'Older words', '2026-11-01T00:00:00.000Z', 'h-early')").run();
  await post('reserve', R({ email: 'early@example.com', deals: true }));
  await post('order', { token: linkToken(mail.at(-1)) });
  const e = db.prepare("SELECT consent_text, consented_at, unsubscribe_token_hash FROM marketing_contacts WHERE email = 'early@example.com'").get();
  eq([e.consent_text, e.consented_at], ['Older words', '2026-11-01T00:00:00.000Z'], 'U 🛑 an existing contact\'s first consent is kept');
  ok(e.unsubscribe_token_hash === sha(unsubToken(mail.at(-1))), 'U   and their link is brought up to date, so it works');
  // Box unticked: no contact.
  await post('reserve', R({ email: 'nodeals@example.com', deals: false }));
  const nd = (await post('order', { token: linkToken(mail.at(-1)) })).body?.ticket;
  ok(!db.prepare("SELECT 1 FROM marketing_contacts WHERE email = 'nodeals@example.com'").get() && nd?.deals === null && !unsubToken(mail.at(-1)), 'U   box unticked: no contact, no deals line');
});

// ── R: once per Friday per address; holds end at the close; a cap per address ──
await section('R', async () => {
  // A cancel is final for that Friday, and pat+tag@ is pat@ (Brian, 2026-12-09).
  await post('reserve', R({ email: 'reroll@example.com' }));
  const tok = linkToken(mail.at(-1));
  const first = (await post('order', { token: tok })).body?.ticket?.numbers;
  eq((await post('cancel', { token: tok })).body?.ticket?.status, 'cancelled', 'R (reroll@ confirms, then cancels)');
  eq((await post('reserve', R({ email: 'reroll@example.com' }))).body?.code, 'ALREADY_RESERVED', 'R 🛑 cancel and reserve again: refused, so no re-roll');
  eq((await post('reserve', R({ email: 'Reroll+2@Example.com' }))).body?.code, 'ALREADY_RESERVED', 'R 🛑 a +tag of the same address: refused');
  eq((await post('reserve', R({ email: 'other+1@example.com' }))).status, 200, 'R   a +tag on its own is fine');
  eq((await post('reserve', R({ email: 'other@example.com' }))).body?.code, 'ALREADY_RESERVED', 'R   and then the plain address is the same person');
  ok(Array.isArray(first) && first.length === 1, 'R   (the first number was drawn)');
  // Gmail ignores dots and answers googlemail.com too: one inbox, one reservation (Brian, 2026-12-11).
  eq((await post('reserve', R({ email: 'dot.ted.name@gmail.com' }))).status, 200, 'R (dot.ted.name@gmail.com reserves)');
  eq(orderByEmail('dot.ted.name@gmail.com')?.email, 'dot.ted.name@gmail.com', 'R   the ticket keeps the address as typed (the email goes there)');
  for (const twin of ['dottedname@gmail.com', 'd.o.t.t.e.d.n.a.m.e@gmail.com', 'Dot.Ted.Name+fri@GoogleMail.com', 'dottedname@googlemail.com']) {
    eq((await post('reserve', R({ email: twin }))).body?.code, 'ALREADY_RESERVED', `R 🛑 ${twin} is the same Gmail inbox: refused`);
  }
  eq((await post('reserve', R({ email: 'dot.ted.name@yahoo.com' }))).status, 200, 'R   dots elsewhere are different people…');
  eq((await post('reserve', R({ email: 'dottedname@yahoo.com' }))).status, 200, 'R   …so dottedname@yahoo.com may reserve too');
  // A hold ends at the close of sales, so nothing confirms after the line has formed.
  at('2026-12-04T13:20:00Z');   // Friday 8:20 AM
  await post('reserve', R({ email: 'lastminute@example.com' }));
  eq(orderByEmail('lastminute@example.com')?.hold_until, '2026-12-04T13:30:00.000Z', 'R 🛑 a hold made at 8:20 ends at 8:30, the close, not at 8:50');
  const lateTok = linkToken(mail.at(-1));
  at('2026-12-04T13:35:00Z');
  const late = (await post('order', { token: lateTok })).body?.ticket;
  eq([late?.status, late?.numbers], ['expired', []], 'R 🛑 opened at 8:35: expired, no number after the line formed');
  at('2026-12-03T18:00:00Z');
  // Reservations per address per Friday: 4, confirmed or held, then refused (Brian, 2026-12-11). Before, only unconfirmed
  // holds counted, so confirming each one let a connection keep reserving.
  const ip = '203.0.113.77', toks = [];
  for (let i = 0; i < 4; i++) { eq((await post('reserve', R(), { ip })).status, 200, `R (reservation ${i + 1} from one address)`); toks.push(linkToken(mail.at(-1))); }
  eq((await post('reserve', R(), { ip })).body?.code, 'ADDRESS_LIMIT', 'R 🛑 a fifth reservation from one address is refused');
  eq((await post('reserve', R(), { ip: '203.0.113.78' })).status, 200, 'R   another address is not affected');
  await post('order', { token: toks[0] });
  await post('order', { token: toks[2] });
  eq((await post('reserve', R(), { ip })).body?.code, 'ADDRESS_LIMIT', 'R 🛑 confirming doesn\'t free a slot: confirmed tickets count');
  eq((await post('cancel', { token: toks[2] })).body?.ticket?.status, 'cancelled', 'R (one of them cancels)');
  eq((await post('reserve', R(), { ip })).status, 200, 'R   a cancelled one frees its slot');
  eq((await post('reserve', R(), { ip })).body?.code, 'ADDRESS_LIMIT', 'R   …and only that one');
  // An expired hold gives its address back.
  const expiredEmail = db.prepare("SELECT email FROM ticket_orders WHERE token_hash = ?").get(sha(toks[1])).email;
  at('2026-12-03T18:31:00Z');
  eq((await post('reserve', R({ email: expiredEmail }))).status, 200, 'R   an address whose hold expired unconfirmed may reserve again');
  eq((await post('reserve', R(), { ip })).status, 200, 'R   holds that expired unconfirmed free their connection\'s slots too');
});

// ── E: the email doesn't go ──────────────────────────────────────────────────
await section('E', async () => {
  const leftBefore = await feedLeft();
  failMail = true;
  const body = R({ email: 'outage@example.com' });
  const r = await post('reserve', body);
  failMail = false;
  eq([r.status, r.body?.code], [502, 'EMAIL_FAILED'], 'E a hold whose email fails says EMAIL_FAILED');
  ok(!orderByEmail('outage@example.com') && (await feedLeft()) === leftBefore, 'E 🛑 and gives its spots straight back (nobody could confirm it)');
  eq((await post('reserve', body)).status, 200, 'E   the same form, sent again, now works');
});

Date.now = realNow;
console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
