// Supply orders: Amazon's emails into the budgets (migration-119), driven through the real worker.
//
// WHAT THIS PROTECTS. Brian (2026-12-23): when something is ordered its cost lands in the right
// budget without typing. So the ways it could be quietly wrong: an order counted twice (two shipments,
// an email read again, a typed order whose email then arrives), a cost in the wrong store or month,
// spending lost when a request is cleared, and anything unclear guessed instead of shown.
//
// Every order below is made up. The layout is Amazon's, from its plain-text emails of December 2026.
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, req, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const say = console.log.bind(console);
const ok = (c, m) => { if (c) pass++; else { fail++; say('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
console.log = () => {};

const worker = await loadWorker(repo);
const { db, env } = makeEnv(repo);
db.exec('DROP TABLE supply_requests');
const mig = (n) => fs.readFileSync(path.join(repo, `migration-${n}.sql`), 'utf8');
db.exec(mig('011'));
// One request that already carried a cost, and one whose cost never counted (not ordered), before the migration.
const addReq = (id, store, status = 'pending', cost = null, items = [['Mop head', 6]], at = '2026-12-01T15:00:00.000Z', who = ['u-mgr1', 'howardbrian260@gmail.com']) => {
  db.prepare(`INSERT INTO supply_requests (id, user_id, user_email, store, status, cost, submitted_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`).run(id, ...who, store, status, cost, at, at);
  items.forEach(([n, q], i) => db.prepare('INSERT INTO supply_request_items (id, request_id, item_name, quantity) VALUES (?,?,?,?)').run(`${id}-${i}`, id, n, q));
};
addReq('old1', 'BL2', 'ordered', 12.5, undefined, '2026-05-10T15:00:00.000Z');
addReq('old2', 'BL2', 'on_hold', 99, undefined, '2026-05-11T15:00:00.000Z');
db.exec(mig('119')); db.exec(mig('119')); db.exec(mig('120')); db.exec(mig('120')); db.exec(mig('121')); db.exec(mig('121'));

// ── A phone for the superuser, so the 80% alert is read as it arrives ─────
const { subtle } = webcrypto;
const b64u = (b) => Buffer.from(b).toString('base64url');
const vapid = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const phone = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const phonePub = Buffer.from(await subtle.exportKey('raw', phone.publicKey)), phoneAuth = Buffer.from(webcrypto.getRandomValues(new Uint8Array(16)));
Object.assign(env, { VAPID_PUBLIC_KEY: b64u(await subtle.exportKey('raw', vapid.publicKey)), VAPID_PRIVATE_KEY: (await subtle.exportKey('jwk', vapid.privateKey)).d,
  VAPID_SUBJECT: 'mailto:test@example.com', RESEND_API_KEY: 're_test', MORNING_BRIEFING_KEY: 'read-key' });
db.prepare('INSERT INTO push_subscriptions (id,user_id,endpoint,p256dh,auth,created_at) VALUES (?,?,?,?,?,?)').run('p', 'u-su', 'https://fcm.googleapis.com/su', b64u(phonePub), b64u(phoneAuth), 'x');
db.prepare('INSERT INTO notification_preferences (user_id, push_enabled) VALUES (?, 1)').run('u-su');
const hkdf = async (key, salt, info, n) => Buffer.from(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await subtle.importKey('raw', key, 'HKDF', false, ['deriveBits']), n * 8));
async function readPush(body) {
  const b = Buffer.from(body), salt = b.subarray(0, 16), len = b[20], as = b.subarray(21, 21 + len), text = b.subarray(21 + len);
  const secret = Buffer.from(await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('raw', as, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, phone.privateKey, 256));
  const ikm = await hkdf(secret, phoneAuth, Buffer.concat([Buffer.from('WebPush: info\0'), phonePub, as]), 32);
  const key = await subtle.importKey('raw', await hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
  const plain = Buffer.from(await subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12) }, key, text));
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}
const pushes = [], mails = [], asked = [];
let claude = () => { throw new Error('nobody asked for Claude'); };
globalThis.fetch = async (u, o = {}) => {
  if (String(u).startsWith('https://fcm.googleapis.com/')) { pushes.push(await readPush(o.body)); return new Response('', { status: 201 }); }
  if (String(u) === 'https://api.resend.com/emails') { mails.push(JSON.parse(o.body)); return new Response('{"id":"e"}', { status: 200 }); }
  if (String(u) === 'https://api.anthropic.com/v1/messages') { asked.push({ ...JSON.parse(o.body), beta: o.headers['anthropic-beta'] }); return claude(asked.at(-1)); }
  throw new Error('outbound fetch blocked: ' + u);
};

// ── The clock: Dec 20 2026, 3 PM Eastern ──────────────────────────────────
const RealDate = Date; let NOW = RealDate.parse('2026-12-20T20:00:00Z');
globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(NOW); } static now() { return NOW; } };

const waits = [];
const ctx = { waitUntil: (p) => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} };
async function call(q, o = {}) {
  const r = await worker.fetch(req('/?action=' + q, o), env, ctx);
  while (waits.length) await waits.shift();
  const b = await r.json().catch(() => null);
  return { status: r.status, ...(b && typeof b === 'object' ? b : {}) };
}
const SU = { user: 'u-su' };
const save = (body) => call('supply-order-save', { ...SU, method: 'POST', body });
const budgets = (ym = '2026-12', o = SU) => call(`supply-budgets&year=${ym.slice(0, 4)}&month=${Number(ym.slice(5))}`, o);
const line = async (store, ym) => (await budgets(ym)).budgets?.find(b => b.store === store);
const orders = (q = '') => call('supply-orders&from=2026-01-01&to=2026-12-31&limit=200' + q, SU);
const byNo = async (n) => (await orders()).orders?.find(o => o.order_number === n);

// ── Amazon's own layout ───────────────────────────────────────────────────
const HEAD = `Your Orders\n\nhttps://www.amazon.com/gp/css/order-history?ref_=fed_yo_default\n\n    Pat, thanks for your order!\nOrdered\n\nShipped\n\nOut for delivery\n\nDelivered\n\n`;
const FOOT = `©2026 Amazon.com, Inc. or its affiliates. If you need more information, please contact (866) 216-1075\n\nAmazon.com`;
const part = ({ no, po, items, total, city = 'FORT WAYNE, IN', cur = 'USD' }) => `Arriving Monday\n\nPat - ${city} - On behalf of example company\n\nOrder #\n${no}\n\n${po == null ? '' : `PO number ${po}\n\n`}View or edit order\nhttps://www.amazon.com/your-orders/order-details?orderID=${no}&ref_=p_btn_fed_veo\n\n`
  + items.map(([n, q, p]) => `* ${n}\n  Quantity: ${q}\n  ${p} USD\n\n`).join('') + (total == null ? '' : `Grand Total:\n${total} ${cur}\n\n`);
let mid = 0;
const mail = (parts, { sent = '2026-12-08T16:00:00Z', id, subject = 'Ordered: "Something..."', from = 'Amazon.com <auto-confirm@amazon.com>', text } = {}) =>
  ({ id: id || `m${++mid}`, from, subject, sent: RealDate.parse(sent), text: text ?? HEAD + parts.map(part).join('') + FOOT });
const refund = (no, amount, o = {}) => mail([], { from: 'Amazon.com <return@amazon.com>', subject: 'Advance refund issued for Shipping Boxes....', sent: '2026-12-15T07:26:00Z',
  text: `Hello Pat, We've issued your refund.\n\nReturn summary\n\nRefund subtotal $${amount}\nTotal refund* $${amount}\n\nItem(s) in your return request\n\nShipping Boxes 14"L x... ( https://www.amazon.com/gp/product/B000000000 )\nQuantity: 1 Order # ${no}\n\nProducts related to your return\n\nLarge Boxes\n $99.95\n`, ...o });
const send = (...emails) => call('supply-email-ingest', { method: 'POST', secret: env.SNAPSHOT_SECRET, body: { emails } });

const N = (n) => `111-0000000-${String(n).padStart(7, '0')}`;

// ── 1. The migration keeps what counted before ────────────────────────────
{
  eq([(await line('BL2', '2026-05')).spent, (await line('BL2', '2026-05')).orders], [12.5, 1], 'a cost already on an ordered request still counts, in the month it was sent in');
  eq((await call('supply-request&id=old1', SU)).request?.cost, 12.5, 'and still shows on the request; running the migration twice adds it once');
  db.exec("DELETE FROM supply_orders; DELETE FROM supply_order_requests;");
}

// ── 2. Three orders in one email, each to its own budget ──────────────────
{
  const e = mail([
    { no: N(1), po: '99999-100-01', items: [['Bubble Wrap 12" x 72 ft (2 Rolls)', 1, '31.5']], total: '31.5' },
    { no: N(2), po: '99999-100-14', items: [['Gloves, Black - 6 Mil', 2, '11.49'], ['Mop Heads – 6 Pack | Looped', 1, '21.19']], total: '1,062.57', city: 'BATTLE CREEK, MI' },
    { no: N(3), po: '99999-100-01 (Whatnot)', items: [['Poly Mailers', 2, '20.5']], total: '44.1' },
  ]);
  const r = await send(e);
  eq([r.status, r.results?.map(x => [x.result, x.orders, x.needs_a_look])], [200, [['order', 3, undefined]]], 'one email, three orders read, nothing to look at');
  eq([(await line('BL1')).spent, (await line('BL14')).spent, (await line('WHATNOT')).spent], [31.5, 1062.57, 44.1], "PO …01 → Coliseum, …14 → Battle Creek, (Whatnot) → Whatnot and not Coliseum; each at Amazon's Grand Total, not its items added up");
  const o = await byNo(N(2));
  eq([o.items, o.ship_to, o.ordered_on, o.line, o.label], [[{ name: 'Gloves, Black - 6 Mil', qty: 2, price: 11.49 }, { name: 'Mop Heads – 6 Pack | Looped', qty: 1, price: 21.19 }], 'BATTLE CREEK, MI', '2026-12-08', 'BL14', 'Battle Creek'], 'items, city, day and budget are kept');
  const again = await send(e, { ...e, id: 'copy' });
  eq([again.results?.map(x => x.result), (await line('BL14')).spent, (await orders()).total], [['already_read', 'order'], 1062.57, 3], 'the same email twice, and the same orders under another email id, add nothing');
}

// ── 3. One order in two shipments: one Grand Total, under its last part ───
{
  await send(mail([
    { no: N(4), po: '99999-100-02', items: [['Dot stickers', 1, '14.9'], ['Bubble roll', 1, '9.85']] },
    { no: N(4), po: '99999-100-02', items: [['Square labels', 1, '7.35']], total: '32.1' },
  ]));
  const o = await byNo(N(4));
  eq([(await line('BL2')).spent, (await line('BL2')).orders, o.items.length, o.review], [32.1, 1, 3, null], 'counted once, with all three items');
}

// ── 4. The day it was ordered is the Eastern day ──────────────────────────
{
  await send(mail([{ no: N(5), po: '99999-100-04', items: [['Tape', 1, '10']], total: '10' }], { sent: '2026-12-01T04:59:00Z' }));
  eq([(await line('BL4', '2026-11')).spent, (await line('BL4', '2026-12')).spent], [10, 0], '11:59 PM Eastern on Nov 30 is November, not December');
}

// ── 5. Anything unclear is shown, never guessed ───────────────────────────
{
  const cases = [['12', 6, '99999-100-12'], ['Holland, closed', 7, '99999-100-08'], ['no PO', 8, null], ['no store number', 9, 'office'], ['an unknown note', 10, '99999-100-01 (Whatnt)'], ['three digits', 11, '99999-100-014']];
  const before = (await budgets()).budgets.map(b => b.spent);
  const r = await send(...cases.map(([, n, po]) => mail([{ no: N(n), po, items: [['Thing', 1, '5']], total: '5' }])));
  for (const [i, [what]] of cases.entries()) ok(r.results?.[i]?.needs_a_look?.length === 1, `PO: ${what} → needs a look`);
  const b = await budgets();
  eq([b.budgets.map(x => x.spent), b.needs_look, b.unassigned], [before, 6, { spent: 30, orders: 6 }], 'no budget moved; the page is told six need a look and what they add up to');
  const q = await call('supply-orders&status=review', SU);
  eq([q.total, q.orders?.every(o => o.review && !o.line)], [6, true], 'and can list them');
  ok(q.orders.find(o => o.order_number === N(6)).review.includes('ends in 12'), 'saying why');

  const bad = await send(
    mail([], { text: 'Thanks for your order! We changed this email.' }),
    mail([{ no: N(12), po: '99999-100-01', items: [['Thing', 1, '5']] }]),
    mail([{ no: N(13), po: '99999-100-01', items: [['Thing', 1, '5']], total: '5', cur: 'CAD' }]),
    mail([], { subject: 'Your password was changed', text: 'hello' }));
  eq(bad.results?.map(x => x.result), ['unreadable', 'order', 'order', 'other'], 'an order email with no order is kept as unreadable; other mail is ignored');
  eq([(await byNo(N(12))).total, (await byNo(N(13))).total, !!(await byNo(N(13))).review], [null, null, true], 'no total, or a total not in dollars, stays unknown and asks');
  eq((await call('supply-orders&status=review', SU)).needs_look, 9, 'nine to look at');

  const fix = await save({ id: q.orders.find(o => o.order_number === N(6)).id, store: 'BL14' });
  eq([fix.ok, fix.order?.review, fix.order?.line, fix.order?.total], [true, null, 'BL14', 5], 'picking the store settles it');
  await send(mail([{ no: N(6), po: '99999-100-12', items: [['Thing', 1, '5']], total: '5' }]));
  eq((await byNo(N(6))).line, 'BL14', 'and another email about it does not undo that');
  const no = await save({ id: (await byNo(N(12))).id, store: 'BL1' });
  eq([no.status, /total/.test(no.error)], [400, true], 'an order with no total cannot be settled without one');
  db.exec("DELETE FROM supply_orders WHERE review IS NOT NULL");
}

// ── 6. Refunds and cancellations ──────────────────────────────────────────
{
  const was = (await line('BL2')).spent;
  const e = refund(N(4), '7.35');
  await send(e); await send(e);
  eq([(await line('BL2')).spent, (await byNo(N(4))).refunded], [+(was - 7.35).toFixed(2), 7.35], 'a refund comes off the order it names, once, however often the email is read');
  const twice = await send(refund(N(4), '7.35'));
  eq([twice.results?.[0]?.result, twice.results?.[0]?.needs_a_look?.length, (await byNo(N(4))).refunded], ['refund', 1, 7.35], 'the same amount announced again is counted once, and asks');
  await save({ id: (await byNo(N(4))).id, refunded: 7.35 });
  // A refund read before its order (an older order, or a backfill in pieces).
  await send(refund(N(20), '3.00'));
  await send(mail([{ no: N(20), po: '99999-100-16', items: [['Pens', 1, '9']], total: '9' }]));
  eq((await line('BL16')).spent, 6, 'a refund read first is waiting for its order');
  const started = await send(mail([], { from: 'return@amazon.com', subject: 'Your return of Pens', text: `Your return is on its way. Order # ${N(20)}` }));
  eq([started.results?.[0]?.result, (await line('BL16')).spent], ['other', 6], 'a return that has not paid back yet changes nothing');
  const odd = await send(mail([], { from: 'return@amazon.com', subject: 'Refund issued', text: 'We changed this email.' }));
  eq(odd.results?.[0]?.result, 'unreadable', 'a refund email it cannot read is shown, not dropped');
  const c = await send(mail([], { from: 'order-update@amazon.com', subject: 'Item canceled successfully', text: `Order #${N(20)}` }));
  eq([c.results?.[0]?.result, (await line('BL16')).spent, !!(await byNo(N(20))).review], ['cancel', 6, true], 'a cancellation asks a person; it does not guess the amount');
  const quiet = await send(mail([{ no: N(21), po: '99999-100-16', items: [['Noise Cancelling Headphones', 1, '30']], total: '30' }], { subject: 'Ordered: "Noise Cancelling Headphones"' }),
    refund(N(21), '30', { subject: 'Advance refund issued for Noise Cancelling Headphones' }));
  eq([quiet.results?.map(x => x.result), (await byNo(N(21))).refunded], [['order', 'refund'], 30], 'an item NAMED "cancelling" is an order and a refund, not a cancellation');
  const later = await send(mail([{ no: N(20), po: '99999-100-16', items: [['Pens', 1, '4']], total: '4' }]));
  ok(/4\.00/.test(later.results?.[0]?.needs_a_look?.[0] || '') && (await byNo(N(20))).total === 9, 'a second email with another total asks too');
  db.exec("DELETE FROM supply_orders WHERE order_number IS NULL"); await save({ id: (await byNo(N(20))).id, total: 9 });
}

// ── 7. Budgets: Whatnot, Holland, and the last amount carrying on ─────────
{
  const set = (store, ym, budget) => call('supply-budget-set', { ...SU, method: 'POST', body: { store, year: +ym.slice(0, 4), month: +ym.slice(5), budget } });
  for (const [s, b] of [['BL1', 300], ['BL2', 100], ['BL14', 100]]) eq((await set(s, '2026-08', b)).ok, true, `${s}: August set`);
  db.prepare("INSERT INTO supply_budgets VALUES ('BL8', 2026, 8, 100), ('BL2', 2026, 9, 0), ('BL2', 2026, 12, 0), ('BL2', 2026, 6, 77)").run();
  eq([(await line('BL1')).budget, (await line('BL1')).budget_from, (await line('BL2')).budget, (await line('BL2')).budget_from], [300, '2026-08', 100, '2026-08'], "December uses August's amount, also where an untouched month was saved as 0, and says so");
  eq([(await line('BL1', '2026-08')).budget_from, (await line('BL2', '2026-07')).budget, (await line('BL2', '2026-05')).budget], [null, 77, 0], 'August is its own; July uses June; before the first amount there is none');
  await set('BL1', '2026-11', 250);
  eq([(await line('BL1', '2026-12')).budget, (await line('BL1', '2027-01')).budget_from, (await line('BL1', '2026-10')).budget], [250, '2026-11', 300], 'a newer amount carries on from its own month, across the new year, and changes no month before it');
  const w = await set('WHATNOT', '2026-12', 60);
  eq([w.ok, (await line('WHATNOT')).budget, (await line('WHATNOT')).label, (await line('WHATNOT')).remaining], [true, 60, 'Whatnot', 15.9], 'Whatnot has its own budget');
  eq((await budgets()).budgets.map(b => b.store), ['BL1', 'BL2', 'BL4', 'BL14', 'BL16', 'WHATNOT'], 'Holland (closed) is not listed now');
  eq((await budgets('2026-08')).budgets.map(b => b.store).includes('BL8'), true, 'but August, when it had one, still shows it');
  for (const bad of [['BL8', '2026-12', 5], ['BL99', '2026-12', 5], ['BL1', '2026-13', 5], ['BL1', '2026-12', -1], ['BL1', '2026-12', '50']]) eq((await set(...bad)).status, 400, `refused: ${bad}`);
  const m = await budgets('2026-12', { user: 'u-mgr2' });
  eq([m.budgets?.map(b => b.store), 'needs_look' in m, 'unassigned' in m], [['BL1', 'BL4'], false, false], 'a manager sees their own stores only: no Whatnot, no loose orders');
}

// ── 8. Orders from anywhere else, and marking requests ordered ────────────
{
  addReq('r1', 'BL1'); addReq('r2', 'BL1', 'under_review', null, [['Trash bags', 2], ['Tape', 1]]); addReq('r3', 'BL4', 'pending', null, [['Pens', 1]]);
  const was = (await line('BL1')).spent;
  const s = await save({ vendor: 'sams club', store: 'BL1', total: 40.25, request_ids: ['r1', 'r2'], message: 'Arrives Friday' });
  eq([s.ok, s.order?.vendor, s.order?.ordered_on, s.order?.items?.map(i => i.name), s.marked_ordered], [true, "Sam's Club", '2026-12-20', ['Mop head', 'Trash bags', 'Tape'], ['r1', 'r2']], "one step: Sam's Club, today, named after what was asked for, both requests ordered");
  eq((await line('BL1')).spent, +(was + 40.25).toFixed(2), 'and counted once, though it fills two requests');
  const d = (await call('supply-request&id=r1', SU)).request;
  eq([d.status, d.cost, d.orders?.[0]?.requests?.map(r => r.id).sort(), d.history?.at(-1)?.note], ['ordered', 40.25, ['r1', 'r2'], 'Arrives Friday'], 'the request shows the order, what else it fills, and the note to the store');
  eq(mails.filter(m => /Supply Request Update/.test(m.subject)).length, 2, 'each request told its store once');
  await save({ id: s.order.id, note: 'pickup' }); await save({ id: s.order.id, request_ids: ['r1'] });
  eq([mails.length, (await call('supply-request&id=r2', SU)).request.orders.length, (await call('supply-request&id=r2', SU)).request.status], [2, 0, 'ordered'], 'later edits tell nobody again; unlinking leaves the request ordered');

  // Amazon: typed first, its email after. One order, Amazon's figure, the budget the person chose.
  eq([(await save({ vendor: 'Amazon', store: 'BL4', total: 20 })).code, (await save({ vendor: 'amazon.com', store: 'BL4', total: 20, order_number: '12' })).code], ['AMAZON_NUMBER', 'AMAZON_NUMBER'], 'an Amazon order typed with no order number is refused: its email would count it again');
  const t = await save({ vendor: 'Amazon', store: 'WHATNOT', total: 20, order_number: N(30), request_ids: ['r3'] });
  await send(mail([{ no: N(30), po: '99999-100-04', items: [['Pens 12 ct', 1, '18']], total: '21.40' }], { sent: '2026-12-19T15:00:00Z' }));
  const o = await byNo(N(30));
  eq([o.id === t.order.id, o.total, o.line, o.ordered_on, o.items[0].name, o.requests.map(r => r.id)], [true, 21.4, 'WHATNOT', '2026-12-19', 'Pens 12 ct', ['r3']], 'the email fills in the typed order');
  const twin = await save({ vendor: 'Amazon', store: 'BL4', total: 5, order_number: N(30) });
  eq([twin.status, twin.code, twin.id], [409, 'ORDER_EXISTS', o.id], 'and typing it again is refused, naming the one on file');
  eq((await save({ id: o.id, order_number: N(31) })).status, 400, "an emailed order keeps Amazon's number");

  for (const [bad, why] of [[{ store: 'BL1', total: 5 }, 'no vendor'], [{ vendor: 'X', total: 5 }, 'no budget'], [{ vendor: 'X', store: 'BL8', total: 5 }, 'closed store'], [{ vendor: 'X', store: 'BL1' }, 'no total'],
    [{ vendor: 'X', store: 'BL1', total: '5' }, 'total as text'], [{ vendor: 'X', store: 'BL1', total: -5 }, 'negative'], [{ vendor: 'X', store: 'BL1', total: 5, ordered_on: '2026-12-21' }, 'tomorrow'], [{ vendor: 'X', store: 'BL1', total: 5, ordered_on: '2026-02-30' }, 'no such day'],
    [{ vendor: 'X', store: 'BL1', total: 5, refunded: 6 }, 'refund over the total']]) eq((await save(bad)).status, 400, `refused: ${why}`);
  eq((await save({ vendor: 'X', store: 'BL1', total: 5, request_ids: ['nope'] })).status, 404, 'refused: a request that is gone');
}

// ── 9. A cost typed against a request (the page before this, and agents) ──
{
  addReq('r4', 'BL16');
  const was = (await line('BL16')).spent, cost = (c, id = 'r4') => call('supply-request-fulfillment', { ...SU, method: 'PATCH', body: { id, cost: c, invoice_number: 'INV-9' } });
  await cost(30); await cost(35);
  eq([(await line('BL16')).spent, (await call('supply-request&id=r4', SU)).request.cost, (await call('supply-request&id=r4', SU)).request.invoice_number], [was + 35, 35, 'INV-9'], 'counts once, at the last cost typed');
  await cost(null);
  eq((await line('BL16')).spent, was, 'and clearing it takes it off');
  const r = await cost(9, 'r3');
  eq([r.status, r.code], [409, 'HAS_ORDER'], 'a request already linked to an order refuses a second cost for the same purchase');
  eq((await cost('9')).status, 400, 'a cost that is not a number is refused');
  // With an Amazon order number, whichever comes first, the agent's cost or Amazon's email, it is one order.
  addReq('r5', 'BL16'); addReq('r6', 'BL16'); const base = (await line('BL16')).spent;
  const typed = (id, c, no) => call('supply-request-fulfillment', { ...SU, method: 'PATCH', body: { id, cost: c, invoice_number: no } });
  await typed('r5', 12, N(60));
  await send(mail([{ no: N(60), po: '99999-100-16', items: [['Mop', 1, '12']], total: '12.84' }]));
  await send(mail([{ no: N(61), po: '99999-100-16', items: [['Bags', 1, '8']], total: '8' }]));
  await typed('r6', 7, N(61));
  eq([(await line('BL16')).spent, (await call('supply-request&id=r5', SU)).request.cost, (await call('supply-request&id=r6', SU)).request.cost], [+(base + 20.84).toFixed(2), 12.84, 8], "a cost with an Amazon order number is that order, at Amazon's figure");
  addReq('r7', 'BL16'); await send(mail([{ no: N(64), po: 'no idea', items: [['Tape', 1, '9']], total: '9' }]));
  await typed('r7', 9, N(64));
  eq([(await byNo(N(64))).line, (await byNo(N(64))).review, (await byNo(N(64))).requests.length], ['BL16', null, 1], 'an order with no store read takes the store of the request it is typed on');
  eq((await typed('r4', 5, `${N(62)}, ${N(63)}`)).status, 400, 'two order numbers on one cost are refused');
}

// ── 10. Removing an order, and clearing requests ──────────────────────────
{
  const was = (await line('WHATNOT')).spent, o = await byNo(N(3)), act = (body) => call('supply-order-remove', { ...SU, method: 'POST', body });
  await act({ id: o.id });
  eq((await line('WHATNOT')).spent, +(was - 44.1).toFixed(2), 'a removed order leaves the budget');
  await send(mail([{ no: N(3), po: '99999-100-01 (Whatnot)', items: [['Poly Mailers', 2, '20.5']], total: '44.1' }]));
  eq([(await line('WHATNOT')).spent, (await save({ id: o.id, total: 1 })).status], [+(was - 44.1).toFixed(2), 409], 'its email cannot bring it back, and it cannot be edited while removed');
  await act({ id: o.id, restore: true });
  eq((await line('WHATNOT')).spent, was, 'and it can be put back');

  const all = async () => (await budgets()).budgets.map(b => b.spent), kept = await all();
  const del = await call('supply-request-delete', { ...SU, method: 'DELETE', body: { id: 'r1' } });
  NOW = RealDate.parse('2027-02-20T20:00:00Z');
  const pv = await call('supply-requests-purge-preview&days=30', SU);
  const n = pv.byStatus.ordered.count;
  const pg = await call('supply-requests-purge', { ...SU, method: 'DELETE', body: { days: 30, statuses: ['ordered'], expectCount: n } });
  NOW = RealDate.parse('2026-12-20T20:00:00Z');
  eq([del.ok, pg.deleted, await all(), db.prepare('SELECT COUNT(*) AS n FROM supply_order_requests l LEFT JOIN supply_requests r ON r.id = l.request_id WHERE r.id IS NULL').get().n], [true, n, kept, 0], 'deleting and clearing requests removes no spending and leaves no loose links');
}

// ── 11. The 80% alert ─────────────────────────────────────────────────────
{
  await call('supply-budget-set', { ...SU, method: 'POST', body: { store: 'BL4', year: 2026, month: 12, budget: 100 } });
  pushes.length = 0;
  await send(mail([{ no: N(40), po: '99999-100-04', items: [['A', 1, '70']], total: '79.99' }]));
  eq(pushes.length, 0, 'under 80%: nothing');
  await send(mail([{ no: N(41), po: '99999-100-04', items: [['B', 1, '1']], total: '1.01' }]));
  eq([pushes.length, /Dupont/.test(pushes[0]?.title), /81%/.test(pushes[0]?.body)], [1, true, true], 'an emailed order that crosses 80% tells the superuser');
  await save({ vendor: 'Uline', store: 'BL4', total: 10 });
  eq(pushes.length, 1, 'once, not on every order after');
  await call('supply-budget-set', { ...SU, method: 'POST', body: { store: 'WHATNOT', year: 2026, month: 12, budget: 1000 } });
  await save({ vendor: 'Uline', store: 'WHATNOT', total: 900 });
  ok(/Whatnot/.test(pushes[1]?.title || ''), 'Whatnot by name');
  await send(mail([{ no: N(42), po: '99999-100-04', items: [['C', 1, '900']], total: '900' }], { sent: '2026-11-08T16:00:00Z' }));
  eq(pushes.length, 2, "an old month's order sends nothing");
}

// ── 12. Doors ─────────────────────────────────────────────────────────────
{
  const e = mail([{ no: N(50), po: '99999-100-01', items: [['A', 1, '1']], total: '1' }]);
  const post = (o) => call('supply-email-ingest', { method: 'POST', body: { emails: [e] }, ...o });
  // preview says what it would read, and writes nothing.
  const count = () => ['supply_orders', 'supply_order_emails'].map(t => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n), before = count();
  const seen = await post({ secret: env.SNAPSHOT_SECRET, body: { preview: true, emails: [e, mail([{ no: N(51), po: '99999-100-12', items: [['A', 1, '2']], total: '2' }]), refund(N(50), '1')] } });
  eq([seen.results?.map(x => x.orders?.[0] ? [x.orders[0].total, x.orders[0].budget, !!x.orders[0].needs_a_look] : [x.result, x.amount]), count()],
    [[[1, 'Coliseum', false], [2, null, true], ['refund', 1]], before], 'preview reads the emails and writes nothing');
  eq((await post({ body: { preview: true, emails: [e] } })).status, 401, 'and needs the secret all the same');
  ok((await post({})).status === 401 && (await post({ user: 'u-su' })).status === 401 && (await post({ secret: 'wrong' })).status === 401, 'emails come in only with the secret, not a session');
  for (const body of [{}, { emails: [] }, { emails: [{ ...e, sent: 'x' }] }, { emails: [{ ...e, id: '' }] }, { emails: Array(26).fill(e) }]) eq((await post({ secret: env.SNAPSHOT_SECRET, body })).status, 400, `a malformed batch is refused: ${JSON.stringify(body).slice(0, 40)}`);
  for (const u of ['u-admin', 'u-exec', 'u-mgr1', 'u-staff']) {
    const got = [(await call('supply-orders', { user: u })).status, (await call('supply-order-save', { user: u, method: 'POST', body: { vendor: 'X', store: 'BL1', total: 1 } })).status, (await call('supply-order-remove', { user: u, method: 'POST', body: { id: 'x' } })).status];
    eq(got, [403, 403, 403], `${u}: may not read, add or remove orders`);
  }
  // An associate with Supply Request sees requests and never money.
  db.prepare(`INSERT INTO users (id,email,role,stores,status,created_at,name,pin_hash,pages) VALUES ('u-as','a@associate.invalid','staff','["BL4"]','active','2026-01-01','Ed','x','{"supply-request":"edit"}')`).run();
  db.prepare("INSERT INTO user_grants (user_id,business_id,role,units) VALUES ('u-as','bl','staff','[\"BL4\"]')").run();
  db.prepare("INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES ('sess-u-as','u-as','2099-01-01T00:00:00.000Z','x')").run();
  addReq('r9', 'BL4'); await save({ vendor: 'Uline', store: 'BL4', total: 77.77, order_number: 'U-77', request_ids: ['r9'] });
  const li = await call('supply-requests', { user: 'u-as' }), de = await call('supply-request&id=r9', { user: 'u-as' });
  ok(li.requests?.length > 0 && de.request?.status === 'ordered' && !/77\.77|U-77|"orders"|"cost"|invoice/.test(JSON.stringify([li, de])), 'an associate sees the request and its status, and no cost, order number or order');
  eq(li.requests?.find(r => r.id === 'r9')?.item_names, 'Mop head ×6', 'with what was asked for, by name');
}

// ── 12b. Deleting requests: admins and superusers, one or many (Brian, 2026-12-23) ──
{
  const del = (user, body) => call('supply-request-delete', { user, method: 'DELETE', body });
  const left = () => db.prepare("SELECT id FROM supply_requests WHERE id LIKE 'd%' ORDER BY id").all().map(r => r.id).join();
  for (const n of [1, 2, 3, 4, 5]) addReq(`d${n}`, n % 2 ? 'BL2' : 'BL4');
  db.prepare("INSERT INTO supply_request_history (id, request_id, type, changed_by_id, changed_by_email, note) VALUES ('dh', 'd2', 'comment', 'u', 'e', 'x')").run();
  await save({ vendor: 'Uline', store: 'BL4', total: 5, request_ids: ['d2', 'd4'] });
  const kept = (await budgets()).budgets.map(b => b.spent);
  for (const u of ['u-exec', 'u-mgr1', 'u-staff', 'u-as']) eq([(await del(u, { ids: ['d1', 'd2'] })).status, (await del(u, { id: 'd1' })).status], [403, 403], `🛑 ${u}: may not delete a request`);
  eq((await call('supply-request-delete', { method: 'DELETE', body: { ids: ['d1'] } })).status, 401, '🛑 nor may anyone signed out');
  for (const body of [{}, { ids: [] }, { ids: 'd1' }, { ids: null }, { ids: [1] }, { ids: ['d1', ''] }, { ids: Array(201).fill('d1') }]) eq((await del('u-admin', body)).status, 400, `refused, not guessed: ${JSON.stringify(body).slice(0, 40)}`);
  eq(left(), 'd1,d2,d3,d4,d5', 'and none of those deleted anything');
  // Without cascades, so this proves the handler's own deletes.
  db.exec('PRAGMA foreign_keys = OFF');
  const many = await del('u-admin', { ids: ['d1', 'd2', 'd2', 'gone'] });
  eq([many.ok, many.deleted, left()], [true, 2, 'd3,d4,d5'], 'an admin deletes exactly the ones named; one already gone is no error');
  eq([(await del('u-admin', { id: 'd3' })).deleted, (await del('u-su', { ids: ['d5'] })).deleted, left()], [1, 1, 'd4'], 'one at a time too, and a superuser the same');
  eq((await del('u-su', { id: 'd3' })).status, 404, 'a single one that is gone says so');
  db.exec('PRAGMA foreign_keys = ON');
  eq(['supply_request_items', 'supply_request_history', 'supply_order_requests'].map(t => db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE request_id IN ('d1','d2','d3','d5')`).get().n), [0, 0, 0], 'their items, comments and links go with them');
  eq([(await budgets()).budgets.map(b => b.spent), db.prepare("SELECT COUNT(*) n FROM supply_order_requests WHERE request_id = 'd4'").get().n], [kept, 1], "no spending moves, and the order keeps its other request");
  const bound = Array.from({ length: 200 }, (_, i) => `d-many-${i}`); bound.forEach(id => addReq(id, 'BL1'));
  eq((await del('u-admin', { ids: bound })).deleted, 200, 'a full page of 200 goes in one call');
}

// ── 13. No query here compares whole tables with each other ───────────────
{
  const seen = recordStatements(env);
  await call('supply-requests', SU); await call('supply-request&id=r9', SU); await orders(); await budgets();
  eq(nestedScans(db, seen.filter(s => /supply_/.test(s))), [], 'no nested full scan');
}

// ── 13. One purchase, told to the Hub twice (review, 2026-12-23) ───────────
{
  const wipe = () => { for (const t of ['supply_orders', 'supply_order_requests', 'supply_order_emails', 'supply_requests', 'supply_request_items', 'supply_request_history']) db.exec(`DELETE FROM ${t}`); };
  const fulfil = (body) => call('supply-request-fulfillment', { ...SU, method: 'PATCH', body });
  const orderMail = (n, total = '50', po = '99999-100-01', o) => mail([{ no: N(n), po, items: [['Labels', 1, total]], total }], o);
  const cancel = (n, text) => mail([], { from: 'order-update@amazon.com', subject: 'Item canceled successfully', text: text ?? `Order #${N(n)}` });
  const bl1 = async () => (await line('BL1')).spent, tick = () => { NOW += 60000; };
  const look = async () => (await call('supply-orders&status=review', SU)).orders?.map(o => o.review) ?? [];
  let r;

  wipe(); addReq('c1', 'BL1');
  await fulfil({ id: 'c1', cost: 50 }); await fulfil({ id: 'c1', invoice_number: N(60) }); await send(orderMail(60));
  eq([await bl1(), (await line('BL1')).orders, await look()], [50, 1, []], 'a cost typed first and its Amazon number later is one order');

  wipe(); addReq('c2', 'BL1'); await fulfil({ id: 'c2', cost: 50 }); await send(orderMail(61));
  await save({ id: (await byNo(N(61))).id, request_ids: ['c2'] });
  eq([await bl1(), (await call('supply-request&id=c2', SU)).request.cost], [50, 50], 'linking the order retires the same cost typed on the request');

  wipe(); addReq('c3', 'BL1'); await fulfil({ id: 'c3', cost: 48 }); await send(orderMail(62)); const o62 = (await byNo(N(62))).id;
  await save({ id: o62, request_ids: ['c3'] });
  r = await look(); ok(r.length === 1 && /\$50\.00\) fills the same request/.test(r[0]), 'another amount is a person\'s call: the typed cost is flagged, not dropped');
  await save({ id: 'req_c3', total: 48 }); await save({ id: o62, request_ids: ['c3'], note: 'x' });
  eq(await look(), [], 'and once they said it is a second purchase, it does not ask again');

  // What the migration copies, then the backfill: an ordered request with a cost and the number as its invoice.
  wipe(); addReq('c4', 'BL1', 'ordered', 50); db.exec(`UPDATE supply_requests SET invoice_number = '${N(63)}' WHERE id = 'c4'`);
  addReq('c5', 'BL1', 'ordered', 80); db.exec(`UPDATE supply_requests SET invoice_number = '${N(64)}, ${N(65)}' WHERE id = 'c5'`);
  db.exec(mig('119')); eq(await bl1(), 130, 'the migration copies both costs');
  await send(orderMail(63));
  eq([await bl1(), (await byNo(N(63))).requests.map(x => x.id)], [130, ['c4']], 'its email takes the copied cost\'s place and fills the request');
  await send(orderMail(64, '30')); eq([(await look()).length, await bl1()], [1, 160], 'a cost that covered two orders is flagged when one arrives');

  // ── A person and an email about the same order ──
  wipe(); await send(orderMail(66)); const o66 = (await byNo(N(66))); tick();
  await send(refund(N(66), '10'));
  r = await save({ id: o66.id, seen: o66.updated_at, store: 'BL1', total: 50, refunded: 0, note: 'kitchen' });
  eq([r.status, r.code, await bl1()], [409, 'CHANGED', 40], 'a page opened before the refund cannot save over it');
  await save({ id: o66.id, note: 'kitchen' }); eq([(await byNo(N(66))).refunded, (await byNo(N(66))).note], [10, 'kitchen'], 'a note alone leaves the refund');

  wipe(); await send(orderMail(67)); await save({ id: (await byNo(N(67))).id, refunded: 10 }); await send(refund(N(67), '10'));
  eq([(await byNo(N(67))).refunded, (await look()).length], [10, 1], 'a refund typed by hand is not added again by its email; it asks');
  await save({ id: (await byNo(N(67))).id, refunded: 10 }); await send(refund(N(67), '5'));
  eq([(await byNo(N(67))).refunded, await look()], [15, []], 'and the next one adds up as usual');

  // ── Emails read out of order ──
  wipe(); await send(cancel(68)); await send(orderMail(68)); ok(/cancelled/.test((await look())[0] || ''), 'a cancellation read before its order still asks');
  wipe(); await save({ vendor: 'Amazon', order_number: N(69), store: 'BL1', total: 50 }); await send(cancel(69)); await send(orderMail(69));
  ok(/cancelled/.test((await look())[0] || ''), 'the order email does not wipe a cancellation flag');
  wipe(); await send(refund(N(70), '10')); await send(refund(N(70), '10')); await send(orderMail(70));
  eq([(await byNo(N(70))).refunded, /twice/.test((await look())[0] || '')], [10, true], 'a refund announced twice before its order counts once and asks');
  wipe(); r = await send(cancel(0, 'Something was cancelled.')); eq([r.results[0].result, (await look()).length], ['unreadable', 1], 'a cancellation with no number is shown, not dropped');
  const lost = (await call('supply-orders&status=review', SU)).orders[0].id;
  eq([(await save({ id: lost, store: 'BL1', total: 5, order_number: 'abc' })).status, (await save({ id: lost, store: 'BL1', total: 5, order_number: N(75) })).status], [400, 200], 'and can be given its number');

  // ── The rest ──
  wipe(); await save({ vendor: 'Amazon', order_number: N(71), store: 'BL1', total: 50 }); const typed = (await byNo(N(71))).id;
  await call('supply-order-remove', { ...SU, method: 'POST', body: { id: typed } }); await send(orderMail(71));
  ok(/You removed this order/.test((await look())[0] || ''), 'an order removed before its email came back asks instead of counting quietly');
  wipe(); await save({ vendor: 'Amzn', order_number: N(72), store: 'BL1', total: 50 }); await send(orderMail(72)); eq([await bl1(), (await line('BL1')).orders], [50, 1], 'an Amazon number is Amazon, however the vendor was spelt');
  wipe(); db.exec("INSERT INTO supply_orders (id,vendor,line,ordered_on,total,created_by,created_at,updated_by,updated_at) VALUES ('old8','Other','BL8','2026-06-01',30,'x','x','x','x')");
  eq([(await save({ id: 'old8', store: 'BL8', total: 30, refunded: 5 })).status, (await save({ vendor: 'Uline', store: 'BL8', total: 5 })).status], [200, 400], 'an old Holland order can take a refund; a new one cannot go there');

  // A note given with a cost, on a request already ordered, is kept.
  wipe(); addReq('c6', 'BL1', 'ordered'); await fulfil({ id: 'c6', cost: 50, invoice_number: N(73), note: 'Two boxes short' });
  eq(db.prepare("SELECT type, note FROM supply_request_history WHERE request_id = 'c6'").all(), [{ type: 'comment', note: 'Two boxes short' }], 'a note with an Amazon cost is saved');

  // Orders are for the superuser: a manager sees the cost on their request, and nothing else of the order.
  await save({ id: (await byNo(N(73))).id, note: 'PRIVATE' }); r = await call('supply-request&id=c6', { user: 'u-mgr1' });
  eq([r.status, r.request?.cost, 'orders' in (r.request || {}), JSON.stringify(r).includes('PRIVATE')], [200, 50, false, false], 'a manager gets the cost of their request, not the order behind it');
  r = await call('supply-request&id=c6', { user: 'u-admin' }); ok(!('orders' in (r.request || {})), 'nor does an admin');

  // What a store sends in is a number and a known unit, never markup.
  r = await call('supply-request-create', { user: 'u-mgr1', method: 'POST', body: { store: 'BL1', items: [{ item_name: 'Tape', quantity: '4', unit: '<img src=x onerror=alert(1)>' }] } });
  eq(db.prepare('SELECT quantity, unit FROM supply_request_items WHERE request_id = ?').get(r.id), { quantity: 4, unit: 'units' }, 'an unknown unit is stored as units');
  eq((await call('supply-request-create', { user: 'u-mgr1', method: 'POST', body: { store: 'BL1', items: [{ item_name: 'Tape', quantity: '<b>4</b>', unit: 'boxes' }] } })).status, 400, 'and a quantity must be a number');
}

// ── 14. Bought before: each item's product link, and like items for a request (migration-120) ──
{
  // Amazon's HTML: the picture links to the product with no words, the title links to it cut short, and every link is wrapped.
  const wrap = (to) => `https://www.amazon.com/gp/f.html?C=1&amp;M=urn:rtn:msg:2026&amp;U=${encodeURIComponent(to)}&amp;H=X`;
  const row = (asin, title) => `<td><a href="${wrap(`https://business.amazon.com/abredir/dp/${asin}?ref_=i`)}"><img alt="x"></a></td><td><a class="t" href="${wrap(`https://business.amazon.com/abredir/dp/${asin}?ref_=t`)}"><span>${title}</span></a></td>`;
  const page = (...rows) => `<a href="${wrap('https://www.amazon.com/gp/css/order-history?x=1')}">Your Orders</a>${rows.join('')}<a href='https://www.amazon.com/dp/B0SPONSOR1'>Something else you may like</a>`;
  const bought = () => db.prepare('SELECT order_number n, name, asin, price, ordered_on d FROM supply_purchases ORDER BY n, name').all().map(p => [Number(p.n.slice(-7)), p.name, p.asin, p.price, p.d]);
  const links = (...emails) => call('supply-email-ingest', { method: 'POST', secret: env.SNAPSHOT_SECRET, body: { links_only: true, emails } });
  ok(bought().some(p => p[0] === 1 && p[2] === null && p[3] === 31.5), 'an email with no HTML still says what was bought, with no link');
  db.exec('DELETE FROM supply_purchases');

  const A = 'Blue Nitrile Gloves for Cleaning &amp; Kitchens, Size'.replace('&amp;', '&');
  const e = { ...mail([
    { no: N(80), po: '99999-100-01', items: [[`${A} Medium, 100 Pack`, 1, '9'], [`${A} Large, 100 Pack`, 1, '10']], total: '19' },
    { no: N(81), po: '99999-100-02', items: [['Slatwall Hooks 1" x 4" – 60 Pack', 2, '21.5'], ['Trash Bags', 1, '5'], ['No link for this one', 1, '1']], total: '49' }]),
  html: page(row('B0MEDIUM01', 'Blue Nitrile Gloves for Cleaning &amp; Ki...'), row('B0LARGE001', 'Blue Nitrile Gloves for Cleaning &amp; Ki...'), row('B0HOOKS001', 'Slatwall Hooks 1&quot; x 4&quot; – 60...'), row('B0TRASH001', 'Trash Bags')) };
  await send(e);
  eq(bought(), [[80, `${A} Large, 100 Pack`, 'B0LARGE001', 10, '2026-12-08'], [80, `${A} Medium, 100 Pack`, 'B0MEDIUM01', 9, '2026-12-08'],
    [81, 'No link for this one', null, 1, '2026-12-08'], [81, 'Slatwall Hooks 1" x 4" – 60 Pack', 'B0HOOKS001', 21.5, '2026-12-08'], [81, 'Trash Bags', 'B0TRASH001', 5, '2026-12-08']],
    'each item keeps its own product, two sizes with the same first words included; one with no link has none, and an advert is nobody\'s');

  // links_only: the emails from before the budgets, and those already read.
  const state = () => JSON.stringify([db.prepare('SELECT * FROM supply_orders ORDER BY id').all(), db.prepare('SELECT * FROM supply_order_emails ORDER BY message_id').all()]), was = state(), sent = [pushes.length, mails.length];
  db.exec("UPDATE supply_purchases SET asin = NULL WHERE name = 'Trash Bags'");
  const old = { ...mail([{ no: N(82), po: '99999-100-01', items: [['Zip Ties 12 Inch Black', 1, '8']], total: '8' }], { sent: '2026-06-02T16:00:00Z' }), html: page(row('B0ZIPTIES1', 'Zip Ties 12 Inch...')) };
  const l = await links(old, { ...e, html: e.html }, refund(N(80), '1'));
  eq([l.status, l.results?.map(r => [r.result, r.items, r.links])], [200, [['order', 1, 1], ['order', 5, 4], ['refund', undefined, undefined]]], 'links_only says how many items have a link');
  eq([state(), pushes.length, mails.length], [was, ...sent], '🛑 and adds no order, moves no budget, marks no email read and alerts nobody');
  eq([bought().find(p => p[1] === 'Trash Bags')[2], bought().find(p => p[0] === 82)], ['B0TRASH001', [82, 'Zip Ties 12 Inch Black', 'B0ZIPTIES1', 8, '2026-06-02']], 'a link missing before is filled in, and an old order\'s item is kept on its own day');
  await links({ ...e, html: undefined }); eq(bought().find(p => p[1] === 'Trash Bags')[2], 'B0TRASH001', 'reading it again without the HTML loses no link');
  eq((await links({ ...e, html: 5 })).status, 400, 'html that is not text is refused');
  eq((await call('supply-email-ingest', { method: 'POST', body: { links_only: true, emails: [old] } })).status, 401, 'and links_only needs the secret too');

  // Until May 2026: the order number twice, "2 x Name", the price of one, who sold it, and "Order Total".
  const was2 = state(), older = { from: 'Amazon.com <auto-confirm@amazon.com>', id: 'older1', subject: 'Your Amazon.com order of "2" x Cut Gloves for Kitchens... and 2 more items.', sent: Date.parse('2026-03-30T14:00:00Z'),
    text: `Amazon.com Order Confirmation\nOrder #${N(90)}\nPO# 99999-100-01\n\nHello,\n\n=====\n\nOrder Details\nOrder #${N(90)}\nPlaced on today, March 30\n\n 2 x Cut Gloves for Kitchens, Level 5 (L)\n $1,012.50\n Sold by: Somebody\n Condition: New\n\n 2 x Cut Gloves for Kitchens, Level 5 (M)\n $12.50\n Sold by: Somebody\n\n Index Cards, Ruled\n $4.00\n Sold by: Amazon.com Services, Inc\n\n_____\n\n Order Total: $2,054.00\n`.replace(/\n/g, '\r\n'),
    html: page(row('B0GLOVESL1', 'Cut Gloves for Kitchens, Level...'), row('B0GLOVESM1', 'Cut Gloves for Kitchens, Level...')) };
  eq((await links(older)).results?.map(r => [r.items, r.links]), [[3, 2]], 'the older layout is read too, with its links');
  eq(bought().filter(p => p[0] === 90).map(p => p.slice(1)), [['Cut Gloves for Kitchens, Level 5 (L)', 'B0GLOVESL1', 1012.5, '2026-03-30'], ['Cut Gloves for Kitchens, Level 5 (M)', 'B0GLOVESM1', 12.5, '2026-03-30'], ['Index Cards, Ruled', null, 4, '2026-03-30']], 'without the "2 x", at the price of one, each size with its own link');
  eq(state(), was2, 'and still in no budget'); db.exec(`DELETE FROM supply_purchases WHERE order_number = '${N(90)}'`);
  // Some emails say only "3 Office items", and write "PO#": nothing to buy again, but the budget must still be found.
  await send({ from: 'Amazon.com <auto-confirm@amazon.com>', id: 'kind1', subject: 'Ordered: 3 Office items', sent: Date.parse('2026-12-09T15:00:00Z'), text: `Your Office items are confirmed!\n\nOrder #\n${N(91)}\n\nPO# 99999-100-02\n\nGrand Total:\n38.50 USD\n` });
  eq(db.prepare('SELECT line, total, review FROM supply_orders WHERE order_number = ?').get(N(91)), { line: 'BL2', total: 38.5, review: null }, 'an email that names no item, with "PO#", still counts in its budget');

  // A request: like items, best first.
  env.ANTHROPIC_API_KEY = 'k';
  const answer = (matches, stop_reason = 'end_turn') => () => new Response(JSON.stringify({ stop_reason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({ matches }) }] }));
  const buy = (id, o = SU) => call('supply-buy-links&id=' + id, o);
  addReq('b1', 'BL1', 'pending', null, [['Pegs for the walls', 2], ['T-shirt bags', 1], ['Gloves', 3]]);
  db.exec("UPDATE supply_requests SET notes = 'Size\nlarge please' WHERE id = 'b1'");
  // A newer purchase of the same product, at another price; and an order that was sent back in full.
  await links({ ...mail([{ no: N(83), po: '99999-100-01', items: [['Slatwall Hooks 60 Pack, new title', 1, '19']], total: '19' }], { sent: '2026-12-18T16:00:00Z' }), html: page(row('B0HOOKS001', 'Slatwall Hooks 60 Pa...')) });
  await send({ ...mail([{ no: N(84), po: '99999-100-01', items: [['Returned Gloves', 1, '6']], total: '6' }], { sent: '2026-12-19T16:00:00Z' }), html: page(row('B0RETURN01', 'Returned Gloves')) }, refund(N(84), '6', { sent: '2026-12-19T20:00:00Z' }));
  let n = null;
  claude = (b) => { const list = b.messages[0].content.split('newest first\n')[1].split('\n'); n = (w) => list.findIndex(x => x.includes(w)) + 1; return answer([{ item: 3, products: [n('Large'), n('Medium'), 99, 0, n('Large')] }, { item: 1, products: [n('Slatwall')] }, { item: 2, products: [] }, { item: 9, products: [1] }])(); };
  const r = await buy('b1');
  eq([r.status, r.checked, r.items?.map(i => i.past.map(p => [p.name.slice(0, 32), p.price, p.ordered_on, p.url]))], [200, true, [
    [['Slatwall Hooks 60 Pack, new titl', 19, '2026-12-18', 'https://www.amazon.com/dp/B0HOOKS001']], [],
    [[`${A} Large, 100 Pack`.slice(0, 32), 10, '2026-12-08', 'https://www.amazon.com/dp/B0LARGE001'], [`${A} Medium, 100 Pack`.slice(0, 32), 9, '2026-12-08', 'https://www.amazon.com/dp/B0MEDIUM01']]]],
    'each item gets its like products, best first, at the latest price; a number off the list is dropped');
  const q = asked.at(-1), said = q.messages[0].content;
  ok(/^1\. Pegs for the walls \(2 units, Other\)$/m.test(said) && /NOTE ON THE WHOLE REQUEST: Size large please\n/.test(said), 'Claude reads the items and the note, each on one line');
  ok(!/Returned Gloves|No link for this one|B0HOOKS001/.test(said) && said.match(/Slatwall/g).length === 1, 'and each product once: not one refunded in full, nor one with no link');
  eq([q.model, q.beta, q.fallbacks, q.output_config.format.type], ['claude-opus-5-6', 'server-side-fallback-2026-07-01', 'default', 'json_schema'], 'asked for an answer in a fixed shape, with a fallback model');
  const calls = asked.length; eq([(await buy('b1')).items, asked.length], [r.items, calls], 'opening it again asks nothing');
  await links({ ...mail([{ no: N(85), po: '99999-100-01', items: [['Produce Bags', 1, '3']], total: '3' }]), html: page(row('B0PRODUCE1', 'Produce Bags')) });
  await buy('b1'); eq(asked.length, calls + 1, 'a new purchase does');

  // When Claude cannot be asked, that is said, is not remembered, and breaks nothing.
  addReq('b2', 'BL2', 'pending', null, [['Mop', 1]]);
  for (const [what, f] of [['no credit', () => new Response('{"error":{}}', { status: 400 })], ['declined', answer([], 'refusal')], ['the wrong shape', answer([], 'schema_enforcement_failed')], ['cut short', () => new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"mat' }] }))],
    ['nothing said', () => new Response(JSON.stringify({ stop_reason: 'end_turn', content: [] }))], ['no list', () => new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] }))], ['no network', () => { throw new Error('down'); }]]) {
    claude = f; const x = await buy('b2'); eq([x.status, x.checked, x.items?.map(i => i.past)], [200, false, [[]]], `${what}: not checked, rather than "nothing found"`);
  }
  claude = answer([{ item: 1, products: [1] }]); eq((await buy('b2')).checked, true, 'and the next time it is asked again');

  for (const u of ['u-admin', 'u-exec', 'u-mgr1', 'u-staff', 'u-as']) eq((await buy('b1', { user: u })).status, 403, `🛑 ${u}: may not see what was paid`);
  eq((await buy('b1', {})).status, 401, 'nor anyone signed out'); eq((await buy('nope')).status, 404, 'a request that is gone says so');
  const seen = recordStatements(env); await buy('b1'); eq(nestedScans(db, seen.filter(s => /supply_/.test(s))), [], 'no nested full scan');
  db.exec('DELETE FROM supply_purchases'); const none = asked.length; eq([(await buy('b1')).items?.map(i => i.past.length), asked.length], [[0, 0, 0], none], 'with nothing bought yet, Claude is not asked');
}

// ── 15. Which request an arriving order fills (migration-121) ────────────────
{
  db.exec('DELETE FROM supply_requests; DELETE FROM supply_request_items; DELETE FROM supply_order_requests; DELETE FROM supply_orders; DELETE FROM supply_order_emails;');
  const matches = (o = SU) => call('supply-matches', o), tell = (body, o = SU) => call('supply-match', { ...o, method: 'POST', body });
  // Claude's part, by first word: "Gloves" was bought to fill "Gloves". It is given the two numbered lists.
  const lists = (b) => b.messages[0].content.split('\n\nWHAT WAS BOUGHT').map(t => [...t.matchAll(/^(\d+)\. (\w+)/gm)].map(m => [Number(m[1]), m[2]]));
  const byWord = (b) => { const [want, got] = lists(b); return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ matches: want.map(([n, w]) => ({ item: n, products: [99, ...got.filter(g => g[1] === w).map(g => g[0])] })) }) }] })); };
  claude = byWord;
  const at = (d) => ({ sent: `2026-12-${d}:00Z` }), one = (n, po, name, total, d) => mail([{ no: N(n), po: `99999-100-${po}`, items: [].concat(name).map(x => [x, 1, '5']), total }], at(d));
  const brief = (r) => [r.status, r.checked, r.matches?.map(m => [m.request.id, m.items.map(i => i.got.map(g => g.name)), m.orders.map(o => Number(o.order_number.slice(-7)))])];
  const linked = () => db.prepare('SELECT o.order_number n, l.request_id r FROM supply_order_requests l JOIN supply_orders o ON o.id = l.order_id ORDER BY 1, 2').all().map(x => [Number(x.n.slice(-7)), x.r]);
  const status = (id) => db.prepare('SELECT status s FROM supply_requests WHERE id = ?').get(id).s, ids = (r, k = 0) => r.matches[k].orders.map(o => o.id);

  let was = asked.length; eq([brief(await matches()), asked.length], [[200, true, []], was], 'nothing open, nothing bought: nothing to suggest, and Claude is not asked');
  addReq('q1', 'BL1', 'pending', null, [['Gloves', 3], ['Labels', 2]], '2026-12-10T15:00:00.000Z'); db.exec("UPDATE supply_requests SET notes = 'By\nFriday' WHERE id = 'q1'");
  addReq('q2', 'BL2', 'on_hold', null, [['Gloves', 1]], '2026-12-10T15:00:00.000Z');
  addReq('q3', 'BL1', 'ordered', null, [['Gloves', 1]], '2026-12-10T15:00:00.000Z');
  await send(one(101, '01', 'Gloves an hour too early', '5', '10T14:00'), one(102, '02 (Whatnot)', 'Gloves for Whatnot', '5', '11T14:00'), one(103, '12', 'Gloves with an unclear PO', '5', '11T14:00'));
  was = asked.length; eq([brief(await matches()), asked.length], [[200, true, []], was], '🛑 an order placed before the request, one in another budget and one that needs a look fill nothing');

  // One checkout, two Amazon orders, one of them with something nobody asked for. The answer is ready before anyone looks.
  await send(mail([{ no: N(104), po: '99999-100-01', items: [['Gloves Blue 100 Pack', 1, '9'], ['Tape', 1, '3']], total: '12.72' }, { no: N(105), po: '99999-100-01', items: [['Labels 1x1', 4, '6']], total: '25.44' }], at('12T14:00')));
  was = asked.length; let r = await matches();
  eq([brief(r), asked.length], [[200, true, [['q1', [['Gloves Blue 100 Pack'], ['Labels 1x1']], [104, 105]]]], was], 'a request filled by two orders of one checkout is one suggestion, worked out when the email came in');
  eq([r.matches[0].request, r.matches[0].items[1], r.matches[0].orders[1]], [
    { id: 'q1', store: 'BL1', label: 'Coliseum', priority: 'normal', user_email: 'howardbrian260@gmail.com', submitted_at: '2026-12-10T15:00:00.000Z' },
    { name: 'Labels', quantity: 2, unit: 'units', got: [{ name: 'Labels 1x1', qty: 4 }] },
    { id: ids(r)[1], order_number: N(105), ordered_on: '2026-12-12', counted: 25.44, fills: 0 }], 'with what the person needs to judge it');
  const q = asked.at(-1), said = q.messages[0].content;
  ok(/^1\. Gloves \(3 units, Other\) \(on the request: By Friday\)$/m.test(said) && /^3\. Labels 1x1$/m.test(said) && !/too early|Whatnot|unclear/.test(said), `Claude reads each thing on one line, and only what could fill it (${said})`);
  eq([q.model, q.beta, q.fallbacks, q.output_config.format.type], ['claude-opus-5-6', 'server-side-fallback-2026-07-01', 'default', 'json_schema'], 'asked in the same way as the buy links');

  // Each to its own store. A later purchase of the same thing does not take the place of the first.
  await send(one(106, '02', 'Gloves for South Bend', '7', '13T14:00'), one(107, '01', 'Gloves bought again', '9', '14T14:00'));
  eq(brief(await matches()), [200, true, [['q1', [['Gloves Blue 100 Pack'], ['Labels 1x1']], [104, 105]], ['q2', [['Gloves for South Bend']], [106]]]], "each store's orders fill its own requests, the first one after it was asked for");

  // Not this order: that pair is not suggested again, and the next purchase is.
  const no = await tell({ request_id: 'q1', order_ids: [ids(await matches())[0]], skip: true });
  eq([no.status, status('q1'), linked()], [200, 'pending', []], '"Not this order" links nothing and leaves the request open');
  r = await matches(); eq(brief(r)[2][0], ['q1', [['Gloves bought again'], ['Labels 1x1']], [105, 107]], 'and the next like order is suggested instead');
  eq((await tell({ request_id: 'q1', order_ids: [ids(r)[0]], skip: true })).status, 200, 'a no can be given for each order');
  r = await matches(); eq(brief(r)[2].map(m => m.slice(0, 3)), [['q2', [['Gloves for South Bend']], [106]], ['q1', [['Gloves bought again'], []], [107]]], 'a request only partly filled comes after the complete ones, and says what is missing');

  // Confirm: one tap, once, with the store told once.
  const spent = JSON.stringify(await budgets()), stamp = db.prepare('SELECT updated_at u FROM supply_orders WHERE order_number = ?').get(N(106)).u, m0 = mails.length; NOW += 60000;
  const [yes, twice] = await Promise.all([tell({ request_id: 'q2', order_ids: ids(r) }), tell({ request_id: 'q2', order_ids: ids(r) })]);
  eq([[yes.status, twice.status].sort(), status('q2'), linked()], [[200, 409], 'ordered', [[106, 'q2']]], 'Confirm links the order and marks the request ordered; a second tap at the same moment changes nothing');
  const hist = db.prepare("SELECT type, old_status o, new_status n, note, changed_by_id b FROM supply_request_history WHERE request_id = 'q2'").all();
  eq([hist, mails.length - m0], [[{ type: 'status_change', o: 'on_hold', n: 'ordered', note: 'Ordered from Amazon', b: 'u-su' }], 1], 'one line in its history, and the store is told once');
  eq([JSON.stringify(await budgets()), (await call('supply-request&id=q2', SU)).request?.cost], [spent, 7], 'no budget moves, and the request shows what it cost');
  ok(db.prepare('SELECT updated_at u FROM supply_orders WHERE order_number = ?').get(N(106)).u !== stamp, "🛑 the order is marked changed, so an older copy open on the Orders tab cannot save the link away");
  eq(brief(await matches())[2].map(m => m[0]), ['q1'], 'and it is not suggested any more');

  // The order fills two requests: confirming one keeps it suggested for the other, and says so. A typed message goes to the store.
  addReq('q4', 'BL1', 'under_review', null, [['Tape', 1]], '2026-12-11T15:00:00.000Z');
  db.prepare("INSERT INTO supply_orders (id, vendor, line, ordered_on, total, created_by, created_at, updated_by, updated_at) VALUES ('req_q4','Other','BL1','2026-12-11',12.72,'x','x','x','x')").run();
  db.exec("DELETE FROM supply_match_skips; UPDATE supply_requests SET priority = 'urgent' WHERE id = 'q4'");
  r = await matches(); eq(brief(r)[2].map(m => [m[0], m[2]]), [['q4', [104]], ['q1', [104, 105]]], 'one order can fill two requests, the urgent one first');
  eq((await tell({ request_id: 'q4', order_ids: ids(r), message: 'Tape\nis coming' })).status, 200, 'the first is confirmed');
  eq([db.prepare("SELECT note FROM supply_request_history WHERE request_id = 'q4'").get().note, db.prepare("SELECT removed_at IS NOT NULL x FROM supply_orders WHERE id = 'req_q4'").get().x], ['Tape is coming', 1], '🛑 with the message given; a cost typed for the same purchase gives way, so it counts once');
  r = await matches(); eq([brief(r)[2], r.matches[0].orders.map(o => o.fills)], [[['q1', [['Gloves Blue 100 Pack'], ['Labels 1x1']], [104, 105]]], [1, 0]], 'the order is still suggested for the other, and says it fills one already');
  eq([(await tell({ request_id: 'q1', order_ids: ids(r) })).status, linked()], [200, [[104, 'q1'], [104, 'q4'], [105, 'q1'], [106, 'q2']]], 'both orders of a checkout are linked by one tap');

  // Refused, with nothing changed.
  addReq('q5', 'BL4', 'pending', null, [['Mops', 1]], '2026-12-11T15:00:00.000Z'); await send(one(108, '04', 'Mops', '8', '15T14:00'), one(109, '04', 'Mops sent back', '8', '15T13:00'), refund(N(109), '8', at('16T14:00')));
  r = await matches(); eq(brief(r)[2], [['q5', [['Mops']], [108]]], 'an order refunded in full is not suggested');
  const mops = `supply_orders SET review = %s WHERE order_number = '${N(108)}'`; db.exec('UPDATE ' + mops.replace('%s', "'A second refund'")); eq(brief(await matches())[2], [], 'nor one that needs a look, until it has had one'); db.exec('UPDATE ' + mops.replace('%s', 'NULL'));
  addReq('q8', 'BL4', 'ordered', null, [['Mops', 1]], '2026-12-11T15:00:00.000Z');
  db.prepare("INSERT INTO supply_orders (id, vendor, line, ordered_on, total, created_by, created_at, updated_by, updated_at) VALUES ('req_q8','Other','BL4','2026-12-11',8,'x','x','x','x')").run();
  const good = ids(r), all = () => JSON.stringify([db.prepare('SELECT * FROM supply_requests').all(), db.prepare('SELECT * FROM supply_order_requests').all(), db.prepare('SELECT * FROM supply_orders').all(), db.prepare('SELECT * FROM supply_match_skips').all()]), before = all();
  for (const [body, code, what] of [[{ order_ids: good }, 400, 'no request'], [{ request_id: 'q5' }, 400, 'no order'], [{ request_id: 'q5', order_ids: [] }, 400, 'an empty list'], [{ request_id: 'q5', order_ids: 'x' }, 400, 'not a list'], [{ request_id: 'q5', order_ids: [{}] }, 400, 'not an id'],
    [{ request_id: 'gone', order_ids: good }, 404, 'a request that is gone'], [{ request_id: 'q5', order_ids: [...good, 'gone'] }, 409, 'an order that is gone'], [{ request_id: 'q8', order_ids: good }, 409, 'a request already ordered, with its cost typed,'],
    [{ request_id: 'q5', order_ids: [db.prepare('SELECT id FROM supply_orders WHERE order_number = ?').get(N(106)).id] }, 409, "another store's order"]]) eq([(await tell(body)).status, all() === before], [code, true], `${what} is refused and changes nothing`);
  for (const u of ['u-admin', 'u-exec', 'u-mgr1', 'u-staff', 'u-as']) eq([(await matches({ user: u })).status, (await tell({ request_id: 'q5', order_ids: good }, { user: u })).status, all() === before], [403, 403, true], `🛑 ${u}: neither sees nor confirms`);
  eq([(await matches({})).status, (await tell({ request_id: 'q5', order_ids: good }, {})).status], [401, 401], 'nor anyone signed out');
  await save({ id: good[0], note: 'x' }); db.exec(`UPDATE supply_orders SET removed_at = 'x' WHERE id = '${good[0]}'`); eq([(await tell({ request_id: 'q5', order_ids: good })).status, brief(await matches())[2]], [409, []], 'a removed order is neither suggested nor linked');
  db.exec(`UPDATE supply_orders SET removed_at = NULL WHERE id = '${good[0]}'`);

  // Claude can't be asked for one store: that is said, the other store's suggestions still come, and it is asked again.
  addReq('q6', 'BL2', 'pending', null, [['Brooms', 1]], '2026-12-14T15:00:00.000Z'); claude = () => new Response('{}', { status: 529 });
  eq((await send(one(110, '02', 'Brooms', '8', '16T14:00'))).results?.[0].result, 'order', 'the email is read all the same');
  r = await matches(); eq(brief(r), [200, false, [['q5', [['Mops']], [108]]]], 'one store not checked is said, and is not "nothing found"');
  claude = byWord; eq(brief(await matches())[2].map(m => m[0]), ['q5', 'q6'], 'and the next look finds it');
  // A long list is asked in parts, and every item keeps its own answer.
  addReq('q7', 'BL14', 'pending', null, Array.from({ length: 120 }, (_, i) => [i === 117 ? 'Buckets' : `Thing${i}`, 1]), '2026-12-14T15:00:00.000Z'); was = asked.length;
  await send(one(111, '14', 'Buckets', '8', '16T14:00')); r = await matches();
  eq([asked.length - was, r.matches.find(m => m.request.id === 'q7')?.items.flatMap((i, k) => i.got.length ? [k] : [])], [2, [117]], '120 items are asked in two parts, and the 118th gets its own order');
  eq(r.matches.find(m => m.request.id === 'q7').items.length, 120, 'with every item listed, found or not');
  const seen = recordStatements(env); await matches(); eq(nestedScans(db, seen.filter(s => /supply_/.test(s))), [], 'no nested full scan');
  db.exec('DROP TABLE supply_match_skips'); eq([(await matches()).status, (await send(one(112, '01', 'Rope', '8', '17T14:00'))).results?.[0].result, (await call('supply-requests', SU)).status], [500, 'order', 200], 'without migration-121 only the suggestions fail: orders and requests go on');
}

say(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
