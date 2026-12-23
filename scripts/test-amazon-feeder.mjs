// The Amazon order-email feeder (scripts/amazon-order-ingest.gs), loaded unmodified in a VM with fake
// Apps Script services, and sending to the REAL worker: what it finds, what it leaves, and that a run
// which fails is tried again and says so.
//
// Every email and order below is made up.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, req, ctx } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(repo, 'scripts/amazon-order-ingest.gs'), 'utf8');
let pass = 0, fail = 0;
const say = console.log.bind(console); console.log = () => {};
const ok = (c, m) => { if (c) pass++; else { fail++; say('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const worker = await loadWorker(repo);
globalThis.fetch = async (u) => { throw new Error('outbound fetch blocked: ' + u); };
const RealDate = Date; let NOW = RealDate.parse('2026-12-20T20:00:00Z');
globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(NOW); } static now() { return NOW; } };

const N = (n) => `111-0000000-${String(n).padStart(7, '0')}`;
const orderText = (n, po, total) => `Order #\n${N(n)}\n\nPO number ${po}\n\n* Thing\n  Quantity: 1\n  ${total} USD\n\nGrand Total:\n${total} USD\n\n`;
const msg = (id, sentIso, { from = 'Amazon.com <auto-confirm@amazon.com>', subject = 'Ordered: "Thing"', text = '', html = '' } = {}) =>
  ({ getId: () => id, getFrom: () => from, getSubject: () => subject, getDate: () => new RealDate(sentIso), getPlainBody: () => text, getBody: () => html });
const order = (id, sentIso, n, po, total, o) => msg(id, sentIso, { text: orderText(n, po, total), ...o });

// `inbox` is an array of threads and stays live, so mail can arrive between runs.
async function rig(inbox, { down = () => false, props = {} } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec('DROP TABLE IF EXISTS supply_requests');
  for (const n of ['011', '119', '120']) db.exec(fs.readFileSync(path.join(repo, `migration-${n}.sql`), 'utf8'));
  const store = { SNAPSHOT_SECRET: env.SNAPSHOT_SECRET, ...props }, logs = [], posts = [], queries = [], triggers = [];
  // UrlFetchApp is synchronous and the worker is not: a run is replayed with the answers so far until
  // every call it makes has one.
  const run = async (fn) => {
    const answers = [], before = { ...store }; queries.length = 0;
    for (;;) {
      let asked = null, n = 0; logs.length = 0;
      for (const k of Object.keys(store)) delete store[k]; Object.assign(store, before);
      const sb = {
        JSON, Date: globalThis.Date, Math,
        GmailApp: { search: (q, start, max) => { queries.push(q); return inbox.slice(start, start + max).map(t => ({ getMessages: () => t })); } },
        PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => store[k] ?? null, setProperty: (k, v) => { store[k] = String(v); } }) },
        Logger: { log: (f, ...a) => { let i = 0; logs.push(String(f).replace(/%s/g, () => String(a[i++]))); } },
        UrlFetchApp: { fetch: (u, o) => { const a = answers[n++]; if (a) return a; asked ||= { u, o }; throw new Error('__ask'); } },
        ScriptApp: { getProjectTriggers: () => triggers, deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
          newTrigger: (f) => ({ timeBased: () => ({ everyMinutes: (m) => ({ create: () => triggers.push({ getHandlerFunction: () => f, m }) }) }) }) },
      };
      vm.createContext(sb); vm.runInContext(src, sb);
      let err = null;
      try { vm.runInContext(fn + '()', sb); } catch (e) { err = e.message; }
      if (!asked) return err;
      const body = JSON.parse(asked.o.payload);
      posts.push({ url: asked.u, ids: body.emails.map(e => e.id), preview: body.preview });
      if (down(posts.length)) { answers.push({ getResponseCode: () => 503, getContentText: () => 'down' }); continue; }
      const r = await worker.fetch(req('/' + new URL(asked.u).search, { method: 'POST', secret: asked.o.headers['X-Snapshot-Secret'], body }), env, ctx), text = await r.text();
      answers.push({ getResponseCode: () => r.status, getContentText: () => text });
    }
  };
  const orders = () => db.prepare('SELECT order_number n, line, total, refunded FROM supply_orders ORDER BY order_number').all().map(o => [Number(o.n?.slice(-7)), o.line, o.total, o.refunded]);
  return { run, orders, store, logs, posts, queries, triggers, db };
}

// ── What it finds ─────────────────────────────────────────────────────────
{
  const inbox = [
    [order('a1', '2026-12-10T15:00:00Z', 1, '99999-100-01', '20'),
      // The same thread holds a reply, a shipping notice, and an older month's order.
      order('x1', '2026-12-10T16:00:00Z', 90, '99999-100-01', '1', { from: 'Someone <someone@example.com>' }),
      order('x2', '2026-12-10T16:00:00Z', 91, '99999-100-01', '1', { from: 'Amazon <order-update@amazon.com>', subject: 'Shipped: "Thing"' }),
      order('x3', '2026-11-30T16:00:00Z', 92, '99999-100-01', '1')],
    [order('x4', '2026-12-11T16:00:00Z', 93, '99999-100-01', '1', { from: '"auto-confirm@amazon.com" <evil@example.com>' })],
    [order('x5', '2026-12-11T16:00:00Z', 94, '99999-100-01', '1', { from: 'Amazon <auto-confirm@amazon.com.example.com>' })],
    [order('a2', '2026-12-12T15:00:00Z', 2, '99999-100-01 (Whatnot)', '30.5')],
    [order('a3', '2026-12-13T15:00:00Z', 3, '99999-100-12', '5')],
    [msg('r1', '2026-12-14T15:00:00Z', { from: 'return@amazon.com', subject: 'Refund issued for Thing', text: `Total refund* $4.00\nQuantity: 1 Order # ${N(1)}` })],
    [msg('c1', '2026-12-15T15:00:00Z', { from: 'Amazon <order-update@amazon.com>', subject: 'Item canceled successfully', text: `Order #${N(2)}` })],
  ];
  const r = await rig(inbox);
  eq(await r.run('preview'), null, 'preview runs');
  eq([r.orders(), r.db.prepare('SELECT COUNT(*) n FROM supply_order_emails').get().n, r.store.sentIds], [[], 0, undefined], 'and writes nothing, here or in the Hub');
  const log = r.logs.join('\n');
  ok(/111-0000000-0000001 {2}\$20\.00 {2}Coliseum\n/.test(log) && /0000002 {2}\$30\.50 {2}Whatnot/.test(log) && /0000003 {2}\$5\.00 {2}no budget {2}NEEDS A LOOK: PO/.test(log), 'its log says each order, its total, its budget, and what needs a look');
  ok(/refund/.test(log) && /cancel/.test(log), 'and the refund and the cancellation');

  eq(await r.run('backfill'), null, 'backfill runs');
  eq(r.orders(), [[1, 'BL1', 20, 4], [2, 'WHATNOT', 30.5, 0], [3, null, 5, 0]], "only Amazon's own emails since December 1 become orders; the refund comes off its order");
  const q = r.queries[0];
  ok(/^in:anywhere -in:spam after:1796101200 /.test(q), `it searches the Trash too, never spam, from December 1 Eastern (${q.slice(0, 50)})`);
  ok(/from:order-update@amazon\.com subject:\(canceled OR cancelled OR cancellation\)/.test(q), 'and of the shipping sender, only cancellations');
  const sent = r.posts.at(-1).ids;
  eq(sent, ['a1', 'a2', 'a3', 'r1', 'c1'], 'oldest first, each once');
}

// ── Every 10 minutes ──────────────────────────────────────────────────────
{
  const inbox = [[order('a1', '2026-12-19T15:00:00Z', 1, '99999-100-01', '20')], [order('old', '2026-12-10T15:00:00Z', 9, '99999-100-01', '9')]];
  const r = await rig(inbox);
  await r.run('runDaily'); eq([r.posts.length, r.orders().length], [1, 1], 'a run sends the last week');
  await r.run('runDaily'); eq(r.posts.length, 1, 'the next one, with nothing new, sends nothing');
  // One arrives late, with an earlier sent time than what was read.
  inbox.push([order('late', '2026-12-18T15:00:00Z', 2, '99999-100-02', '7')]);
  await r.run('runDaily'); eq([r.posts.at(-1).ids, r.orders().length], [['late'], 2], 'an email that arrives late, out of order, is still sent');
  NOW += 8 * 864e5; await r.run('runDaily'); NOW -= 8 * 864e5;
  eq(r.store.sentIds, '[]', 'the list of sent emails never outgrows the week');
  await r.run('installTrigger'); await r.run('installTrigger');
  eq(r.triggers.map(t => [t.getHandlerFunction(), t.m]), [['runDaily', 10]], 'one trigger, every 10 minutes, however often it is installed');
}

// ── When it fails ─────────────────────────────────────────────────────────
{
  const inbox = Array.from({ length: 30 }, (_, i) => [order('b' + i, new RealDate(Date.UTC(2026, 11, 15, i)).toISOString(), i + 1, '99999-100-01', '2')]);
  let broken = true;
  const r = await rig(inbox, { down: (n) => broken && n === 1 });
  const err = await r.run('runDaily');
  ok(/^Amazon orders not loaded: Ingest HTTP 503/.test(err || ''), 'a refused batch fails the run, so Apps Script emails');
  eq([r.posts.map(p => p.ids.length), r.orders().length], [[25, 5], 5], 'the other batch still goes, 25 at most in each');
  broken = false; eq([await r.run('runDaily'), r.posts.at(-1).ids.length, r.orders().length], [null, 25, 30], 'and the next run sends only what was refused');
  NOW += 25 * 864e5; const quiet = await r.run('runDaily'); NOW -= 25 * 864e5;
  ok(/no order email from auto-confirm@amazon\.com since 2026-12-16/.test(quiet || ''), 'three weeks with no order email fails the run too');
  const none = await rig(inbox, { props: { SNAPSHOT_SECRET: '' } });
  ok(/SNAPSHOT_SECRET/.test(await none.run('runDaily') || ''), 'without the secret it says so and sends nothing'); eq(none.posts.length, 0, 'nothing');
}

// ── What was bought, and where to buy it again ─────────────────────────────
{
  const html = (asin) => `<a href="https://www.amazon.com/gp/f.html?U=https%3A%2F%2Fbusiness.amazon.com%2Fabredir%2Fdp%2F${asin}%3Fref_%3Dx">Thing</a>`;
  const inbox = [[order('p1', '2026-06-02T15:00:00Z', 1, '99999-100-01', '20', { html: html('B000000001') })], [order('p0', '2025-12-30T15:00:00Z', 2, '99999-100-01', '9', { html: html('B000000002') })], [order('p3', '2026-12-19T15:00:00Z', 3, '99999-100-01', '7', { html: html('B000000003') })]];
  const r = await rig(inbox), had = () => r.db.prepare('SELECT asin FROM supply_purchases ORDER BY asin').all().map(p => p.asin);
  eq([await r.run('backfillLinks'), had()], [null, ['B000000001', 'B000000003']], 'backfillLinks keeps the product of every order since January 1');
  eq([r.orders(), r.store.sentIds, r.store.newestOrder], [[], undefined, undefined], '🛑 adds no order, and marks no email as sent');
  ok(/Thing.*1 of 1 items have a product link/.test(r.logs.join('\n')), 'and its log says how many links it found');
  await r.run('runDaily'); eq([r.orders(), had().length], [[[3, 'BL1', 7, 0]], 2], 'so the 10-minute run still loads the new order, with its link');
  const late = await rig(inbox); await late.run('runDaily'); eq(late.db.prepare('SELECT asin FROM supply_purchases').all().map(p => p.asin), ['B000000003'], 'a new order brings its own link');
  const off = await rig(inbox, { down: () => true }); ok(/^links failed: Ingest HTTP 503/.test(await off.run('backfillLinks') || ''), 'a refused run fails and says so');
}

ok(!/[0-9a-f]{24,}/i.test(src), 'no secret is written in the file');
say(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
