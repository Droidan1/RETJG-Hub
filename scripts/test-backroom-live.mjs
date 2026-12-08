// Backroom Inventory: the Live Sales location (LIVE) and half pallets (2026-12-08), driven through the REAL
// worker.fetch on real sqlite.
//
// Brian: "add 'Live Sales' channel with the stores and FW2 warehouse. Also add the option for half pallets, as
// Live sales will dip in a pallet and only take half." Asked and answered: the Live Sales team counts it too, and
// halves are allowed at every location. So: anyone holding a Live Sales grant sees LIVE and nothing else here
// (the business gate's ACTION_ALSO_BUSINESS lets them reach the count, log and photo actions; backroomStoreGuard
// keeps every store Bargain Lane's), its managers count it, and a count is a whole or half number of pallets.
process.removeAllListeners('warning');   // node:sqlite is experimental in this Node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const MON = '2026-12-14T17:00:00.000Z';    // Mon Dec 14, noon ET: Live Sales' first count is open
let NOW = MON;
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return new RealDate(NOW).getTime(); }
}
globalThis.Date = FixedDate;
blockNetwork();
const worker = await loadWorker(repo);
const SRC = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
const M097 = fs.readFileSync(path.join(repo, 'migration-097.sql'), 'utf8');
const M098 = fs.readFileSync(path.join(repo, 'migration-098.sql'), 'utf8');
const M100 = fs.readFileSync(path.join(repo, 'migration-100.sql'), 'utf8');   // the weekly email's tables
const OPEN = ['BL1', 'BL2', 'BL4', 'BL14', 'BL16'];

// The harness's people (u-su, u-admin, u-mgr1 at BL1 …), plus: a Live Sales manager with NO Bargain Lane grant
// whose legacy users.stores still says BL1 (the transitional fallback must not hand them BL1 here); a Live Sales
// grant at executive; one person in both businesses; an executive holding every open store; and a manager with
// no grant at all. Backroom has started: the four stores counted Nov 30.
function env0() {
  NOW = MON;
  const { db, env } = makeEnv(repo);
  db.exec(M097); db.exec(M098); db.exec(M100); applyMigrationAlters(db, repo);
  db.prepare("INSERT INTO businesses (id,name,unit_noun,source,active) VALUES ('live','Live Sales','store','whatnot',1)").run();
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  const user = (id, role, stores, grants) => {
    db.prepare('INSERT INTO users (id, email, role, stores, status, created_at, name) VALUES (?,?,?,?,?,?,?)')
      .run(id, id + '@example.com', role, stores, 'active', '2026-01-01', id.replace(/^u-/, '').toUpperCase());
    for (const [biz, grole, units] of grants) {
      db.prepare('INSERT INTO user_grants (user_id, business_id, role, units) VALUES (?,?,?,?)').run(id, biz, grole, units);
    }
    db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,?)').run('sess-' + id, id, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  };
  user('u-live', 'manager', '["BL1"]', [['live', 'manager', null]]);
  // Invite writes the grant's role into users.role: an executive invited into Live Sales is an executive.
  user('u-livex', 'executive', null, [['live', 'executive', null]]);
  // 🛑 An admin invited into Live Sales alone (users.role 'admin', no Bargain Lane), and an executive whose Bargain
  // Lane grant was removed but whose users.stores still lists every store (set-user-grants leaves it).
  user('u-ladmin', 'admin', null, [['live', 'admin', null]]);
  user('u-lexec', 'executive', JSON.stringify(OPEN), [['live', 'executive', null]]);
  user('u-both', 'manager', '["BL4"]', [['bl', 'manager', '["BL4"]'], ['live', 'manager', '["BL14"]']]);
  user('u-exec3', 'executive', JSON.stringify(OPEN), [['bl', 'executive', JSON.stringify(OPEN)]]);
  user('u-none', 'manager', '["BL1"]', []);
  for (const st of ['BL1', 'BL4', 'BL14', 'BL16']) {
    db.prepare(`INSERT INTO backroom_submissions (store, due_date, submitted_by, submitted_label, submitted_role, submitted_at, late)
                VALUES (?,?,?,?,?,?,0)`).run(st, '2026-11-30', 'google-sheet-backfill', 'Google Sheet', 'import', '2026-12-03T17:00:00.000Z');
    db.prepare('INSERT INTO backroom_counts (store, due_date, category_id, pallets) VALUES (?,?,1,3)').run(st, '2026-11-30');
  }
  return { db, env };
}
async function call(env, user, action, { method = 'GET', query = '', body } = {}) {
  const res = await worker.fetch(req(`/?action=${action}${query}`, { user, method, body }), env, ctx);
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
}
const DUE = '2026-12-14';
const submit = (env, user, store, counts, due = DUE) => call(env, user, 'backroom-submit', { method: 'POST', body: { store, due, counts } });

// ── Wiring ────────────────────────────────────────────────────────────────────
{
  const block = SRC.slice(SRC.indexOf('const ACTION_ALSO_BUSINESS'), SRC.indexOf(']);', SRC.indexOf('const ACTION_ALSO_BUSINESS')));
  const also = [...block.matchAll(/\["([a-z0-9-]+)", "([a-z]+)"\]/g)].map(m => [m[1], m[2]]);
  eq(also.map(a => a[0]).sort(), ['backroom-count', 'backroom-log', 'backroom-photo', 'backroom-photo-delete', 'backroom-photo-update',
    'backroom-photo-upload', 'backroom-photos', 'backroom-submit'], 'the Live Sales team reaches the count, log and photo actions, and no others');
  ok(also.every(([a, b]) => b === 'live' && new RegExp(`\\["${a}", "bl"\\]`).test(SRC)), 'each is still Bargain Lane\'s own action, with Live Sales as the second business');
  ok(!/^const ALL_STORES = \[[^\]]*LIVE/m.test(SRC), 'LIVE is not in ALL_STORES, so no sales, labor, bin or marketing page can see it');
}

// ── Half pallets, at a store ──────────────────────────────────────────────────
{
  const { db, env } = env0();
  let r = await submit(env, 'u-mgr1', 'BL1', { 1: 2.5, 12: '1.5', 5: 0.5, 6: 3, 7: '4.0' });
  eq([r.status, r.json.total], [200, 11.5], 'a manager counts halves: 2½ + 1½ + ½ + 3 + 4 = 11½');
  eq(db.prepare("SELECT category_id, pallets, typeof(pallets) AS t FROM backroom_counts WHERE store = 'BL1' AND due_date = ? AND category_id IN (1, 6, 12) ORDER BY category_id").all(DUE)
    .map(x => [x.category_id, x.pallets, x.t]), [[1, 2.5, 'real'], [6, 3, 'integer'], [12, 1.5, 'real']],
    'stored as they are: INTEGER affinity keeps a half as a REAL and a whole number as an integer, no migration');
  eq(JSON.parse(db.prepare("SELECT snapshot_json FROM backroom_submission_log WHERE store = 'BL1'").get().snapshot_json).total, 11.5, 'the undo log has the half too');
  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.json.counts['1'], r.json.counts['5'], r.json.counts['2']], [2.5, 0.5, 0], 'read back as halves, a blank as 0');
  r = await call(env, 'u-mgr1', 'backroom-log', { query: '&store=BL1' });
  eq(r.json.weeks.find(w => w.due === DUE).total, 11.5, 'the log totals the halves');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=' + DUE });
  eq(r.json.stores.find(s => s.store === 'BL1').total, 11.5, 'and so does All stores');
  for (const [v, why] of [[2.25, 'a quarter'], [0.1, 'a tenth'], ['1½', 'the ½ sign (the page sends numbers)'], [999.5, 'over 999']]) {
    r = await submit(env, 'u-mgr1', 'BL1', { 1: v });
    eq([r.status, r.json.code], [400, 'BAD_COUNT'], `refused: ${why}`);
  }
  NOW = '2026-12-21T17:00:00.000Z';
  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.json.due, r.json.last.total, r.json.last.counts['12']], ['2026-12-21', 11.5, 1.5], 'next week, the last count beside each row is the halves');
}

// ── Who sees and counts Live Sales ────────────────────────────────────────────
{
  const { db, env } = env0();
  // The Live Sales team: a Live grant, no Bargain Lane.
  let r = await call(env, 'u-live', 'backroom-count', { query: '&store=LIVE' });
  eq([r.status, r.json.storeLabel, r.json.due, r.json.state, r.json.canEdit], [200, 'Live Sales', DUE, 'open', true],
    'a Live Sales manager opens the Live Sales count, and may count it');
  r = await submit(env, 'u-live', 'LIVE', { 1: 0.5, 22: 6, 24: 1.5 });
  eq([r.status, r.json.total, r.json.submission.by], [200, 8, 'LIVE'], 'and submits it, half pallets and all');
  r = await call(env, 'u-live', 'backroom-log', { query: '&store=LIVE' });
  eq([r.status, r.json.weeks[0].due, r.json.weeks[0].total], [200, DUE, 8], 'and reads its log');
  r = await call(env, 'u-live', 'backroom-photos', { query: '&store=LIVE&due=' + DUE });
  eq(r.status, 200, 'and its photos');
  for (const st of ['BL1', 'BL4', 'FW2']) {
    r = await call(env, 'u-live', 'backroom-count', { query: '&store=' + st });
    eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], `but never ${st}${st === 'BL1' ? ', though their legacy users.stores says BL1' : ''}`);
  }
  r = await submit(env, 'u-live', 'BL1', { 1: 1 });
  eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], 'nor writes a store');
  r = await call(env, 'u-live', 'backroom-log', { query: '&store=BL1' });
  eq(r.status, 403, 'nor reads a store\'s log');
  r = await call(env, 'u-live', 'backroom-photos', { query: '&store=BL1&due=' + DUE });
  eq(r.status, 403, 'nor a store\'s photos');
  for (const a of ['backroom-all', 'backroom-categories', 'backroom-summary', 'backroom-reminders']) {
    r = await call(env, 'u-live', a);
    eq([r.status, r.json && r.json.code], [403, 'NO_BUSINESS_ACCESS'], `${a} stays Bargain Lane's: the business gate refuses it`);
  }

  // A Live grant at executive reads it, read-only.
  r = await call(env, 'u-livex', 'backroom-count', { query: '&store=LIVE' });
  eq([r.status, r.json.canEdit, r.json.editReason], [200, false, 'read_only'], 'a Live Sales grant at executive reads it, read-only');
  r = await submit(env, 'u-livex', 'LIVE', { 1: 1 });
  ok(r.status === 403 && ['ADMIN_ONLY', 'READ_ONLY'].includes(r.json.code), `and cannot submit it (${r.status} ${r.json.code})`);

  // A Live-only admin counts Live Sales, and nothing of Bargain Lane's: FW2 included (review, 2026-12-08).
  r = await call(env, 'u-ladmin', 'backroom-count', { query: '&store=LIVE' });
  eq([r.status, r.json.canEdit], [200, true], 'an admin invited into Live Sales alone counts Live Sales');
  for (const st of ['FW2', 'BL1']) {
    r = await call(env, 'u-ladmin', 'backroom-count', { query: '&store=' + st });
    eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], `🛑 but never ${st}, though users.role says admin`);
  }
  r = await submit(env, 'u-ladmin', 'FW2', { 1: 1 });
  eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], '…nor writes FW2');
  r = await call(env, 'u-ladmin', 'backroom-all');
  eq([r.status, r.json.code], [403, 'NO_BUSINESS_ACCESS'], '…nor reads All stores');
  // An executive left with Live Sales alone and a stale users.stores of every store.
  r = await call(env, 'u-lexec', 'backroom-count', { query: '&store=LIVE' });
  eq([r.status, r.json.canEdit], [200, false], 'a Live-only executive reads Live Sales, read-only');
  for (const st of ['FW2', 'BL1']) {
    r = await call(env, 'u-lexec', 'backroom-log', { query: '&store=' + st });
    eq(r.status, 403, `🛑 and never ${st}'s log, whatever their leftover store list says`);
  }

  // Bargain Lane's people.
  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=LIVE' });
  eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], 'a Bargain Lane manager without Live Sales does not see it');
  r = await call(env, 'u-none', 'backroom-count', { query: '&store=LIVE' });
  eq([r.status, r.json.code], [403, 'NO_BUSINESS_ACCESS'], 'someone in neither business is refused at the gate');
  r = await call(env, 'u-both', 'backroom-count', { query: '&store=BL4' });
  eq([r.status, r.json.canEdit], [200, true], 'someone in both counts their store…');
  r = await call(env, 'u-both', 'backroom-count', { query: '&store=LIVE' });
  eq([r.status, r.json.canEdit], [200, true], '…and Live Sales (a Live grant for some Live stores is still the team)');
  r = await call(env, 'u-both', 'backroom-count', { query: '&store=BL1' });
  eq(r.status, 403, '…and not another store');
  r = await call(env, 'u-exec3', 'backroom-count', { query: '&store=LIVE' });
  eq([r.status, r.json.canEdit], [200, false], 'an executive holding every store sees it, read-only, as FW2');
  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'LIVE', due: DUE, counts: { 1: 1.5 } } });
  eq([r.status, r.json.total], [200, 1.5], 'an admin can count it (and edit the team\'s count while it is open)');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=' + DUE });
  const live = r.json.stores.find(s => s.store === 'LIVE');
  eq([r.json.stores.map(s => s.store), live.label, live.total], [[...OPEN, 'FW2', 'LIVE'], 'Live Sales', 1.5], 'All stores lists Live Sales last, with its total');

  // Before its first count: Dec 7 is "not started", never Missed, though Dec 7 is locked by Dec 14.
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.json.stores.find(s => s.store === 'LIVE').status, 'none', 'Dec 7, before Live Sales started, is not started, never Missed');
  r = await call(env, 'u-admin', 'backroom-categories');
  eq(r.json.locations.map(l => [l.store, l.label, l.on]).slice(-2), [['FW2', 'FW2', true], ['LIVE', 'Live Sales', true]], 'Setup › Locations has its switch');
  ok(db.prepare("SELECT COUNT(*) AS n FROM backroom_submissions WHERE store = 'LIVE'").get().n === 1, 'one Live Sales submission, edited once');
}

// ── The weekly email: Live Sales' column, and halves ─────────────────────────
{
  const { env } = env0();
  await submit(env, 'u-mgr1', 'BL1', { 1: 2.5, 6: 1 });
  await submit(env, 'u-live', 'LIVE', { 1: 0.5, 22: 3 });
  const r = await call(env, 'u-su', 'backroom-summary-preview', { query: '&due=' + DUE });
  const h = r.json.html;
  eq(r.status, 200, 'the preview builds');
  ok(/<th[^>]*>Live Sales<\/th>/.test(h), 'Live Sales has its own column in the category detail');
  ok(/All locations: <b>7 pallets<\/b>/.test(h), 'the headline adds the halves up: 3½ + 3½ = 7');
  ok(h.includes('>3½<'), 'a location\'s total prints as 3½, not 3.5');
  ok(/Food &amp; Beverage<\/td><td[^>]*>2½<\/td><td[^>]*>½<\/td><td[^>]*>3<\/td>/.test(h), 'a category row: BL1 2½, Live Sales ½, total 3');
  ok(!/\d\.5/.test(h.replace(/style="[^"]*"/g, '')), 'no decimal half anywhere in the email');
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
