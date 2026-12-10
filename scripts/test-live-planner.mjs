// Live Sales › Show Planner (migration-110, ?action=live-plans and the six live-plan-* writes).
//
// WHAT THIS PROTECTS. Brian (2026-12-10): admins plan Whatnot shows a week or a month ahead; everyone in Live
// Sales reads the plan. So:
//   - before migration-110 the planner says "not set up" (503) and writes nothing;
//   - reads follow the Live Sales gate and liveScope's stores; writes are admin-only, signed in, inside the
//     caller's stores (a plan's store comes from its start time: before 3:30 PM Eastern = BL1, else BL14);
//   - a plan matches the Whatnot show it became by account, day and start within 30 minutes, closest first and
//     one to one, or by its saved whatnotId; removed and cancelled shows never match;
//   - Copy last week fills only free slots (not past days, not days off, not within an hour of a show on the
//     same account) and copies no prep or Whatnot link;
//   - Check Whatnot now only READS each account's scheduled shows (Whatnot's API cannot create one), at most
//     once per 30 seconds.
// Everything is the real worker over an in-memory D1. The figures are made up: this repo is public.
import fs from 'node:fs';
import path from 'node:path';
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

// "Now" is Thu 2026-12-10, 8:15 AM Eastern (EST, UTC-5).
const RealDate = Date;
let nowMs = RealDate.parse('2026-12-10T13:15:00Z');
globalThis.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [nowMs])); }
  static now() { return nowMs; }
};

const call = async (env, action, { user, method = 'GET', body, qs = '', secret } = {}) => {
  const r = await worker.fetch(req(`/?action=${action}${qs}`, { user, method, body, secret }), env, ctx);
  let b = null; try { b = await r.json(); } catch (_) {}
  return { status: r.status, body: b };
};
const save = (env, user, plan) => call(env, 'live-plan-save', { user, method: 'POST', body: plan });
const read = (env, user, from = '2026-12-06', to = '2026-12-19', extra = '') => call(env, 'live-plans', { user, qs: `&from=${from}&to=${to}${extra}` });
const plan = (o = {}) => ({ date: '2026-12-11', startMin: 840, mins: 120, account: 'main', title: '$1 Starts : Christmas Finds', ...o });

function freshEnv({ m110 = true } = {}) {
  const { db, env } = makeEnv(repo);
  for (const m of ['015', '031', '033', '084', '085', '086']) db.exec(sql(m));
  applyMigrationAlters(db, repo);   // migration-087's and -099's columns on whatnot_shows
  if (m110) db.exec(sql('110'));
  env.WHATNOT_API_TOKEN = 'wn_main';
  env.WHATNOT_API_TOKEN_2 = 'wn_second';
  // Live Sales grants beyond 085's admin ones: a staff reader, an executive reader, a BL14-only admin.
  const g = db.prepare('INSERT OR REPLACE INTO user_grants (user_id,business_id,role,units) VALUES (?,?,?,?)');
  g.run('u-staff', 'live', 'staff', null);
  g.run('u-exec', 'live', 'executive', null);
  g.run('u-mgr2', 'live', 'admin', '["BL14"]');
  return { db, env };
}
const show = (db, id, title, iso, { account = null, status = 'scheduled', date, store } = {}) => {
  const et = new RealDate(RealDate.parse(iso) - 5 * 3600e3);   // EST
  const d = date || et.toISOString().slice(0, 10);
  const min = et.getUTCHours() * 60 + et.getUTCMinutes();
  db.prepare('INSERT INTO whatnot_shows (id,title,status,scheduled_start_at,show_date,store,synced_at,account) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, title, status, iso, d, store || (min < 930 ? 'BL1' : 'BL14'), 'x', account);
};
const counts = (db) => ['live_show_plans', 'live_plan_days_off', 'live_plan_settings', 'whatnot_shows']
  .map(t => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);

// ── 1. Before migration-110: "not set up", and nothing is written ──────────────
{
  const { db, env } = freshEnv({ m110: false });
  const r = await read(env, 'u-su');
  eq(r.status, 503, 'read before 110 → 503');
  eq(r.body?.code, 'NOT_MIGRATED', 'the 503 says migration-110');
  const w = await save(env, 'u-su', plan());
  eq(w.status, 503, 'save before 110 → 503');
  ok(!db.prepare("SELECT name FROM sqlite_master WHERE name = 'live_show_plans'").get(), 'no table appears');
}

// ── 2. The migration: three tables, re-runnable ───────────────────────────────
{
  const { db } = freshEnv();
  eq(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'live_%' ORDER BY name").all().map(r => r.name),
    ['live_plan_days_off', 'live_plan_settings', 'live_show_plans'], 'migration-110 makes three tables');
  let again = true; try { db.exec(sql('110')); } catch (_) { again = false; }
  ok(again, 'migration-110 runs a second time without error');
}

// ── 3. Who reads, who writes ─────────────────────────────────────────────────
{
  const { db, env } = freshEnv();
  const su = await read(env, 'u-su');
  eq(su.status, 200, 'superuser reads');
  eq(su.body?.canEdit, true, 'superuser edits');
  eq(su.body?.units.map(u => u.code), ['BL1', 'BL14'], 'only the two Whatnot locations, not the auction stores');
  const ad = await read(env, 'u-admin');
  eq([ad.status, ad.body?.canEdit], [200, true], 'admin (Live Sales grant from 085) reads and edits');
  const st = await read(env, 'u-staff');
  eq([st.status, st.body?.code], [403, 'NO_FINANCIAL_ACCESS'], 'a staff grant is refused, as on every Live Sales page (it shows money)');
  const ex = await read(env, 'u-exec');
  eq([ex.status, ex.body?.canEdit], [200, false], 'executive grant reads, cannot edit');
  const mg = await read(env, 'u-mgr1');
  eq(mg.status, 403, 'a manager with no Live Sales grant is refused');
  eq(mg.body?.code, 'NO_BUSINESS_ACCESS', '... by the business gate');
  const w = await save(env, 'u-exec', plan());
  eq([w.status, w.body?.code], [403, 'NEED_ADMIN'], 'an executive cannot save');
  const before = counts(db);
  for (const a of ['live-plan-save', 'live-plan-delete', 'live-plan-copy-week', 'live-plan-day', 'live-plan-settings', 'live-plan-check-whatnot']) {
    const w = await call(env, a, { method: 'POST', body: {}, secret: env.SNAPSHOT_SECRET });
    eq([w.status, w.body?.code], [403, 'SESSION_ONLY'], `${a} through the snapshot secret (no user) → 403`);
    const s = await call(env, a, { user: 'u-staff', method: 'POST', body: {} });
    eq(s.status, 403, `${a} by staff → 403`);
  }
  eq(counts(db), before, 'the refused writes changed nothing');
  eq((await call(env, 'live-plan-save', { user: 'u-su', method: 'GET' })).status, 405, 'save by GET → 405');
  eq((await call(env, 'live-plans', { user: 'u-su', method: 'POST', body: {}, qs: '&from=2026-12-06&to=2026-12-12' })).status, 405, 'read by POST → 405');
  eq((await read(env, 'u-su', '2026-12-01', '2027-03-31')).status, 400, 'more than 92 days → 400');
}

// ── 4. Saving a plan: store from the start time, clean hosts, goal to the cent, validation ─────
{
  const { db, env } = freshEnv();
  const a = await save(env, 'u-su', plan({ hosts: ['Casey', '  casey ', 'Riley  Ann'], goal: 500.555, price: 1, theme: 'Christmas Finds', notes: '  ' }));
  eq(a.status, 200, 'save a new plan');
  const p = a.body.plan;
  eq([p.store, p.hosts, p.goal, p.goalSource, p.notes, p.pulled], ['BL1', ['Casey', 'Riley Ann'], 500.56, 'manual', null, false],
    '2 PM → BL1; hosts deduped and single-spaced; goal to the cent; blank notes → null');
  eq((await save(env, 'u-su', plan({ startMin: 929 }))).body.plan.store, 'BL1', '3:29 PM → BL1');
  eq((await save(env, 'u-su', plan({ startMin: 930 }))).body.plan.store, 'BL14', '3:30 PM → BL14');
  const bad = [
    [{ date: '2026-02-30' }, 'impossible date'], [{ startMin: 1440 }, 'startMin 1440'], [{ startMin: 8.5 }, 'fractional startMin'],
    [{ mins: 10 }, 'mins 10'], [{ account: 'third' }, 'unknown account'], [{ title: '   ' }, 'blank title'],
    [{ hosts: 'Casey' }, 'hosts not a list'], [{ hosts: Array.from({ length: 9 }, (_, i) => 'H' + i) }, 'nine hosts'],
    [{ goal: -1 }, 'negative goal'], [{ goal: '500' }, 'goal as text'], [{ pulled: 'yes' }, 'pulled as text'],
    [{ store: 'BL1' }, 'a store field (it is derived)'], [{ whatnotId: 'no such show' }, 'malformed whatnotId'],
  ];
  const n = counts(db)[0];
  for (const [o, m] of bad) eq((await save(env, 'u-su', plan(o))).status, 400, `400 on ${m}`);
  eq(counts(db)[0], n, 'no refused save wrote a row');
  // Update: the stale check.
  eq(p.revision, 1, 'a new plan is revision 1');
  const upd = await save(env, 'u-su', { ...plan({ title: 'Changed', pulled: true, itemCount: 40 }), id: p.id, expectedRevision: 1 });
  eq([upd.status, upd.body?.plan.title, upd.body?.plan.pulled, upd.body?.plan.itemCount, upd.body?.plan.revision], [200, 'Changed', true, 40, 2], 'update at the current revision');
  eq((await save(env, 'u-su', { ...plan({ title: 'No revision' }), id: p.id })).status, 400, 'an update without expectedRevision → 400');
  const stale = await save(env, 'u-su', { ...plan({ title: 'Older tab' }), id: p.id, expectedRevision: 1 });
  eq([stale.status, stale.body?.code], [409, 'STALE'], 'update from an older copy → 409 STALE');
  eq(db.prepare('SELECT title FROM live_show_plans WHERE id = ?').get(p.id).title, 'Changed', 'the stale save changed nothing');
  eq((await save(env, 'u-su', { ...plan(), id: 'missing-id', expectedRevision: 1 })).status, 404, 'update of a missing plan → 404');
}

// ── 5. A BL14-only admin: writes and reads Battle Creek only ───────────────────
{
  const { env } = freshEnv();
  const bc = await save(env, 'u-mgr2', plan({ startMin: 1020 }));
  eq([bc.status, bc.body?.plan.store], [200, 'BL14'], 'BL14 admin saves a 5 PM show');
  const fw = await save(env, 'u-mgr2', plan({ startMin: 840 }));
  eq([fw.status, fw.body?.code], [403, 'NO_STORE_ACCESS'], 'BL14 admin cannot save a 2 PM (BL1) show');
  const mine = (await save(env, 'u-su', plan({ startMin: 840, title: 'Coliseum show' }))).body.plan;
  const moved = await save(env, 'u-mgr2', { ...plan({ startMin: 1020 }), id: mine.id, expectedRevision: 1 });
  eq(moved.status, 403, 'BL14 admin cannot move a BL1 plan into BL14');
  eq((await call(env, 'live-plan-delete', { user: 'u-mgr2', method: 'POST', body: { id: mine.id } })).status, 403, '... nor delete it');
  const r = await read(env, 'u-mgr2');
  eq(r.body.plans.map(p => p.store), ['BL14'], 'BL14 admin reads only BL14 plans');
  eq((await read(env, 'u-mgr2', '2026-12-06', '2026-12-19', '&store=BL1')).status, 403, '&store=BL1 is refused for them');
}

// ── 6. Matching plans to Whatnot shows ───────────────────────────────────────
{
  const { db, env } = freshEnv();
  const p2 = (await save(env, 'u-su', plan({ startMin: 840, title: 'Two' }))).body.plan;       // 2:00 PM
  const p230 = (await save(env, 'u-su', plan({ startMin: 870, title: 'Two thirty' }))).body.plan;   // 2:30 PM
  const p10 = (await save(env, 'u-su', plan({ startMin: 600, title: 'Ten main' }))).body.plan;     // 10:00 AM main
  const p10s = (await save(env, 'u-su', plan({ startMin: 600, account: 'second', title: 'Ten second' }))).body.plan;
  const p5 = (await save(env, 'u-su', plan({ startMin: 1020, title: 'Five' }))).body.plan;          // 5:00 PM
  const p830 = (await save(env, 'u-su', plan({ startMin: 510, title: 'Eight thirty' }))).body.plan; // 8:30 AM
  show(db, 'w-220', 'A', '2026-12-11T19:20:00Z');                          // 2:20 PM main
  show(db, 'w-235', 'B', '2026-12-11T19:35:00Z');                          // 2:35 PM main
  show(db, 'w-10s', 'C', '2026-12-11T15:00:00Z', { account: 'second' });   // 10:00 AM second
  show(db, 'w-505', 'D', '2026-12-11T22:05:00Z', { status: 'removed' });   // deleted in Whatnot
  show(db, 'w-500', 'E', '2026-12-11T22:00:00Z', { status: 'cancelled' });
  show(db, 'w-900', 'F', '2026-12-11T14:00:00Z');                          // 9:00 AM main: 30 min from 8:30 → matches
  show(db, 'w-other', 'G', '2026-12-12T19:00:00Z');                        // next day
  const p4 = (await save(env, 'u-su', plan({ startMin: 900, title: 'Three' }))).body.plan;         // 3:00 PM
  show(db, 'w-335', 'H', '2026-12-11T20:35:00Z');                          // 3:35 PM: 35 min away, 85 from 5 PM
  const r = (await read(env, 'u-su')).body;
  eq(r.links[p230.id], 'w-235', 'closest first: 2:30 plan ↔ 2:35 show (5 min)');
  eq(r.links[p2.id], 'w-220', '... then 2:00 plan ↔ 2:20 show');
  eq(r.links[p10s.id], 'w-10s', 'second-account plan ↔ second-account show');
  ok(!r.links[p10.id], 'a main plan never matches a second-account show');
  ok(!r.links[p5.id], 'removed and cancelled shows never match');
  eq(r.links[p830.id], 'w-900', '30 minutes apart still matches');
  ok(!r.links[p4.id], '35 minutes apart does not match');
  ok(!r.body && !r.shows.some(s => ['w-505', 'w-500'].includes(s.showId)), 'removed and cancelled shows are not listed');
  eq(r.shows.find(s => s.showId === 'w-10s').account, 'second', 'a show carries its account');
  eq(r.shows.find(s => s.showId === 'w-220').account, 'main', 'NULL account reads as main');
  ok(r.shows.some(s => s.showId === 'w-other'), 'an unplanned show is listed (From Whatnot)');
  // Pinned: a plan saved with a whatnotId links to that show wherever it starts.
  const pin = await save(env, 'u-su', { ...plan({ startMin: 1020, title: 'Five', whatnotId: 'w-other', date: '2026-12-12' }), id: p5.id, expectedRevision: 1 });
  eq(pin.status, 200, 'pin a plan to a Whatnot show');
  const r2 = (await read(env, 'u-su')).body;
  eq(r2.links[p5.id], 'w-other', 'a pinned plan links to its show though it starts 2 hours apart');
  const dup = await save(env, 'u-su', { ...plan({ whatnotId: 'w-other' }), id: p2.id, expectedRevision: 1 });
  eq([dup.status, dup.body?.code], [409, 'LINKED'], 'a second plan cannot pin the same show');
  eq((await save(env, 'u-su', plan({ whatnotId: 'w-nowhere' }))).status, 400, 'pin to a show the Hub has not seen → 400');
}

// ── 7. "This title lately" ───────────────────────────────────────────────────
{
  const { db, env } = freshEnv();
  const a = db.prepare('INSERT INTO whatnot_show_analytics (show_id,calculation_status,sales,stream_minutes,fetched_at) VALUES (?,?,?,?,?)');
  for (let i = 0; i < 7; i++) {
    const day = String(1 + i).padStart(2, '0');
    show(db, 'bag-' + i, '$1 Starts : Bag Deals', `2026-12-${day}T13:30:00Z`, { status: 'ended' });
    a.run('bag-' + i, 'CALCULATED', 100 * (i + 1), 120 + i, 'x');   // 100..700; the last five are 300..700
  }
  show(db, 'bag-zero', '$1 Starts : Bag Deals', '2026-12-09T13:30:00Z', { status: 'ended' });
  a.run('bag-zero', 'CALCULATED', 0, 30, 'x');                       // sold nothing: left out
  show(db, 'old', '$5 Starts : Old Title', '2026-07-01T13:30:00Z', { status: 'ended' });
  a.run('old', 'CALCULATED', 900, 100, 'x');                         // older than 120 days
  const r = (await read(env, 'u-su')).body;
  eq(r.lately['$1 Starts : Bag Deals'], { n: 5, avg: 500, mins: 124 }, 'last five that sold: average 500, length 124 min');
  ok(!r.lately['$5 Starts : Old Title'], 'a title not run in 120 days is left out');
}

// ── 8. Copy last week ────────────────────────────────────────────────────────
{
  const { db, env } = freshEnv();
  // Week of Sun Dec 6: Mon 8:30 (main), Tue 2 PM (main), Wed 5 PM (second), Thu 11 AM (main).
  const src = [
    plan({ date: '2026-12-07', startMin: 510, title: 'Mon bags', hosts: ['Casey'], goal: 900 }),
    plan({ date: '2026-12-08', startMin: 840, title: 'Tue xmas' }),
    plan({ date: '2026-12-09', startMin: 1020, account: 'second', title: 'Wed coats' }),
    plan({ date: '2026-12-10', startMin: 660, title: 'Thu womens' }),
  ];
  for (const p of src) eq((await save(env, 'u-su', p)).status, 200, 'seed ' + p.title);
  await save(env, 'u-su', { ...plan({ date: '2026-12-07', startMin: 510, title: 'Mon bags', hosts: ['Casey'], goal: 900, pulled: true, itemCount: 80, notes: 'n' }),
    id: db.prepare("SELECT id FROM live_show_plans WHERE title = 'Mon bags'").get().id, expectedRevision: 1 });
  show(db, 'w-mon', 'Mon in Whatnot', '2026-12-14T13:45:00Z');                    // Mon Dec 14 8:45 main: the slot is taken
  eq((await call(env, 'live-plan-day', { user: 'u-su', method: 'POST', body: { date: '2026-12-15', store: 'BL1', off: true } })).status, 200, 'Tue Dec 15 BL1 day off');
  const n0 = counts(db)[0];
  const dry = await call(env, 'live-plan-copy-week', { user: 'u-su', method: 'POST', body: { from: '2026-12-06', to: '2026-12-13', dryRun: true } });
  eq([dry.status, dry.body?.added, dry.body?.skipped], [200, 2, { past: 0, dayOff: 1, taken: 1 }], 'dry run: adds Wed + Thu, skips the day off and the taken slot');
  eq(counts(db)[0], n0, 'the dry run wrote nothing');
  const run = await call(env, 'live-plan-copy-week', { user: 'u-su', method: 'POST', body: { from: '2026-12-06', to: '2026-12-13' } });
  eq(run.body?.added, 2, 'the real run adds the same two');
  eq(run.body.adds.map(a => [a.date, a.title]), [['2026-12-16', 'Wed coats'], ['2026-12-17', 'Thu womens']], '... on the same weekdays');
  const again = await call(env, 'live-plan-copy-week', { user: 'u-su', method: 'POST', body: { from: '2026-12-06', to: '2026-12-13' } });
  eq([again.body?.added, again.body?.skipped.taken], [0, 3], 'running it again adds nothing (its own copies take the slots)');
  // What is and is not copied, on a week with no conflicts.
  const fwd = await call(env, 'live-plan-copy-week', { user: 'u-su', method: 'POST', body: { from: '2026-12-06', to: '2026-12-20' } });
  eq(fwd.body?.added, 4, 'two weeks ahead: all four');
  const c = db.prepare("SELECT * FROM live_show_plans WHERE title = 'Mon bags' AND show_date = '2026-12-21'").get();
  eq([c.hosts, c.goal, c.pulled, c.item_count, c.notes, c.whatnot_id, c.store], ['["Casey"]', 900, 0, null, null, null, 'BL1'],
    'hosts and goal copied; pulled, item count, notes and Whatnot link not');
  // Past days: copying the week of Nov 29 onto Dec 6 skips Sun–Wed (today is Thu Dec 10).
  for (const d of ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']) await save(env, 'u-su', plan({ date: d, startMin: 1200, title: 'Late ' + d }));
  const past = await call(env, 'live-plan-copy-week', { user: 'u-su', method: 'POST', body: { from: '2026-11-29', to: '2026-12-06', dryRun: true } });
  eq([past.body?.added, past.body?.skipped.past], [3, 3], 'Mon–Wed are past; Thu–Sat are added');
  for (const body of [{ from: '2026-12-07', to: '2026-12-13' }, { from: '2026-12-06', to: '2026-12-06' }, { from: '2026-12-06', to: 'next' }]) {
    eq((await call(env, 'live-plan-copy-week', { user: 'u-su', method: 'POST', body })).status, 400, 'copy-week refuses ' + JSON.stringify(body));
  }
}

// ── 9. Days off and settings ─────────────────────────────────────────────────
{
  const { db, env } = freshEnv();
  const def = (await read(env, 'u-su')).body.settings;
  eq(def, { hosts: [], usualDays: { BL1: [1, 2, 3, 4, 5], BL14: [0, 1, 2, 3, 4, 5, 6] } }, 'defaults before anything is saved');
  await call(env, 'live-plan-day', { user: 'u-su', method: 'POST', body: { date: '2026-12-25', store: 'BL14', off: true } });
  await call(env, 'live-plan-day', { user: 'u-su', method: 'POST', body: { date: '2026-12-25', store: 'BL14', off: true } });
  eq((await read(env, 'u-su', '2026-12-20', '2026-12-31')).body.daysOff, [{ date: '2026-12-25', store: 'BL14' }], 'a day off, once');
  await call(env, 'live-plan-day', { user: 'u-su', method: 'POST', body: { date: '2026-12-25', store: 'BL14', off: false } });
  eq((await read(env, 'u-su', '2026-12-20', '2026-12-31')).body.daysOff, [], 'undone');
  eq((await call(env, 'live-plan-day', { user: 'u-su', method: 'POST', body: { date: '2026-12-25', store: 'BL4', off: true } })).status, 400, 'BL4 is not a planner store');
  eq((await call(env, 'live-plan-day', { user: 'u-mgr2', method: 'POST', body: { date: '2026-12-25', store: 'BL1', off: true } })).status, 403, 'BL14 admin cannot set a BL1 day off');
  const s1 = await call(env, 'live-plan-settings', { user: 'u-su', method: 'POST', body: { hosts: ['Jordan', ' jordan', 'Sam'] } });
  eq(s1.body?.settings.hosts, ['Jordan', 'Sam'], 'host list saved, deduped');
  const s2 = await call(env, 'live-plan-settings', { user: 'u-su', method: 'POST', body: { usualDays: { BL1: [5, 1, 1, 3] } } });
  eq(s2.body?.settings.usualDays, { BL1: [1, 3, 5], BL14: [0, 1, 2, 3, 4, 5, 6] }, 'usual days for one location, the other kept');
  eq(s2.body?.settings.hosts, ['Jordan', 'Sam'], '... and the host list kept');
  for (const body of [{ usualDays: { BL1: [7] } }, { usualDays: { BL4: [1] } }, { hosts: 'Sam' }, {}, { other: 1 }]) {
    eq((await call(env, 'live-plan-settings', { user: 'u-su', method: 'POST', body })).status, 400, 'settings refuse ' + JSON.stringify(body));
  }
  eq((await call(env, 'live-plan-settings', { user: 'u-mgr2', method: 'POST', body: { usualDays: { BL1: [1] } } })).status, 403, 'BL14 admin cannot change BL1 usual days');
  const p = (await save(env, 'u-su', plan())).body.plan;
  eq((await call(env, 'live-plan-delete', { user: 'u-su', method: 'POST', body: { id: p.id } })).status, 200, 'delete');
  eq((await call(env, 'live-plan-delete', { user: 'u-su', method: 'POST', body: { id: p.id } })).status, 404, 'delete again → 404');
  eq(counts(db)[0], 0, 'the plan is gone');
}

// ── 10. Check Whatnot now: reads scheduled shows only, both accounts, throttled ───
{
  const { db, env } = freshEnv();
  const calls = [];
  const sched = {
    wn_main: [{ id: 'n-1', title: 'New main', status: 'scheduled', scheduled_start_at: '2026-12-11T19:00:00Z', updated_at: 'u1' }],
    wn_second: [{ id: 'n-2', title: 'New second', status: 'scheduled', scheduled_start_at: '2026-12-11T15:00:00Z', updated_at: 'u1' }],
  };
  globalThis.fetch = async (u, init = {}) => {
    const s = String(u);
    if (!s.startsWith('https://api.whatnot.com/')) return blocked(u, init);
    const url = new URL(s), tok = String(init.headers?.Authorization || '').replace('Bearer ', '');
    calls.push(`${init.method || 'GET'} ${url.pathname.replace('/seller-api/rest/v2', '')}?${url.searchParams.get('status')}`);
    return new Response(JSON.stringify({ data: sched[tok] || [], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const st = await call(env, 'live-plan-check-whatnot', { user: 'u-staff', method: 'POST', body: {} });
  eq([st.status, calls.length], [403, 0], 'staff cannot make the Hub call Whatnot');
  const r = await call(env, 'live-plan-check-whatnot', { user: 'u-su', method: 'POST', body: {} });
  eq([r.status, r.body?.shows, r.body?.ok], [200, 2, true], 'both accounts read');
  eq(calls, ['GET /shows?scheduled', 'GET /shows?scheduled'], 'only GET /shows?status=scheduled, once per account; nothing sent');
  eq(db.prepare("SELECT id, account, store FROM whatnot_shows ORDER BY id").all().map(x => [x.id, x.account, x.store]),
    [['n-1', 'main', 'BL1'], ['n-2', 'second', 'BL1']], 'stored with their account and store');
  const p = (await save(env, 'u-su', plan({ startMin: 840 }))).body.plan;
  eq((await read(env, 'u-su')).body.links[p.id], 'n-1', 'the plan links to the show just read');
  const soon = await call(env, 'live-plan-check-whatnot', { user: 'u-su', method: 'POST', body: {} });
  eq([soon.status, soon.body?.code, calls.length], [429, 'TOO_SOON', 2], 'again within 30 s → 429, no call');
  nowMs += 31e3;
  eq((await call(env, 'live-plan-check-whatnot', { user: 'u-su', method: 'POST', body: {} })).status, 200, 'after 30 s it reads again');
  globalThis.fetch = blocked;
}

// ── 11. Budgets (migration-111): a weekly or monthly total per location ────────────
{
  const { db, env } = freshEnv();
  const bsave = (user, body) => call(env, 'live-plan-budget-save', { user, method: 'POST', body });
  const blist = (user) => call(env, 'live-plan-budgets', { user });
  // Before migration-111: the planner reads on, with budgets null; budget reads and writes say why they can't.
  const r0 = await read(env, 'u-su');
  eq([r0.status, r0.body?.budgets], [200, null], 'before 111 the planner still reads, budgets null');
  eq([(await blist('u-su')).status, (await bsave('u-su', { period: 'week', rows: [{ start: '2026-12-13', store: 'BL1', amount: 1 }] })).body?.code], [503, 'NOT_MIGRATED'], 'budget read and save → 503 before 111');
  db.exec(sql('111'));
  let again = true; try { db.exec(sql('111')); } catch (_) { again = false; }
  ok(again, 'migration-111 runs twice without error');
  eq((await read(env, 'u-su')).body?.budgets, [], 'after 111, no budgets yet');
  const wk = await bsave('u-su', { period: 'week', rows: [{ start: '2026-12-13', store: 'BL1', amount: 12000.555 }, { start: '2026-12-13', store: 'BL14', amount: 8000 }, { start: '2026-12-06', store: 'BL1', amount: 11000 }] });
  eq([wk.status, wk.body?.saved], [200, 3], 'three weekly budgets saved');
  eq((await bsave('u-su', { period: 'month', rows: [{ start: '2026-12-01', store: 'BL1', amount: 50000 }, { start: '2027-01-01', store: 'BL14', amount: 30000 }] })).body?.saved, 2, 'two monthly budgets saved');
  const n = () => db.prepare('SELECT COUNT(*) AS n FROM live_plan_budgets').get().n;
  eq(n(), 5, 'five rows');
  eq(db.prepare("SELECT amount FROM live_plan_budgets WHERE period='week' AND period_start='2026-12-13' AND store='BL1'").get().amount, 12000.56, 'amount to the cent');
  // All or nothing, and validation.
  const bad = [
    [{ period: 'week', rows: [{ start: '2026-12-14', store: 'BL1', amount: 1 }] }, 'a Monday as a week start'],
    [{ period: 'month', rows: [{ start: '2026-12-02', store: 'BL1', amount: 1 }] }, 'a month not starting on the 1st'],
    [{ period: 'day', rows: [{ start: '2026-12-13', store: 'BL1', amount: 1 }] }, 'period day'],
    [{ period: 'week', rows: [{ start: '2026-12-13', store: 'BL4', amount: 1 }] }, 'BL4'],
    [{ period: 'week', rows: [{ start: '2026-12-13', store: 'BL1', amount: -1 }] }, 'a negative amount'],
    [{ period: 'week', rows: [{ start: '2026-12-13', store: 'BL1', amount: '100' }] }, 'an amount as text'],
    [{ period: 'week', rows: [{ start: '2026-12-20', store: 'BL1', amount: 1 }, { start: '2026-12-20', store: 'BL1', amount: 2 }] }, 'the same week and store twice'],
    [{ period: 'week', rows: [] }, 'no rows'],
    [{ period: 'week', rows: Array.from({ length: 201 }, (_, i) => ({ start: '2026-12-13', store: 'BL1', amount: i })) }, '201 rows'],
    [{ period: 'week', rows: [{ start: '2026-12-13', store: 'BL1', amount: 1, note: 'x' }] }, 'an unknown field'],
    [{ period: 'week', rows: [{ start: '2026-12-20', store: 'BL1', amount: 5 }, { start: '2026-12-21', store: 'BL1', amount: 5 }] }, 'one good row then a bad one'],
  ];
  for (const [body, m] of bad) eq((await bsave('u-su', body)).status, 400, `400 on ${m}`);
  eq(n(), 5, 'no refused upload wrote anything (all or nothing)');
  // Upsert: changes what it lists, keeps the rest.
  eq((await bsave('u-su', { period: 'week', rows: [{ start: '2026-12-13', store: 'BL1', amount: 15000 }] })).body?.saved, 1, 're-upload one week');
  eq([n(), db.prepare("SELECT amount FROM live_plan_budgets WHERE period='week' AND period_start='2026-12-13' AND store='BL1'").get().amount], [5, 15000], 'it is updated, nothing added or dropped');
  // Which budgets a range reads.
  const ofRange = async (from, to, extra = '') => ((await read(env, 'u-su', from, to, extra)).body.budgets || []).map(b => `${b.period}:${b.start}:${b.store}`);
  eq(await ofRange('2026-12-13', '2026-12-19'), ['month:2026-12-01:BL1', 'week:2026-12-13:BL1', 'week:2026-12-13:BL14'], 'the week of Dec 13 reads its week and December');
  eq(await ofRange('2026-12-06', '2026-12-12'), ['month:2026-12-01:BL1', 'week:2026-12-06:BL1'], 'the week of Dec 6 reads its own week only');
  eq(await ofRange('2026-12-15', '2026-12-17'), ['month:2026-12-01:BL1', 'week:2026-12-13:BL1', 'week:2026-12-13:BL14'], 'a range starting mid-week (Tue) reads the week it falls in');
  eq(await ofRange('2026-11-29', '2027-01-09'), ['month:2026-12-01:BL1', 'month:2027-01-01:BL14', 'week:2026-12-06:BL1', 'week:2026-12-13:BL1', 'week:2026-12-13:BL14'], 'a month grid reaching into January reads both months');
  eq(await ofRange('2026-12-13', '2026-12-19', '&store=BL14'), ['week:2026-12-13:BL14'], '&store=BL14 reads Battle Creek only');
  // Who.
  eq((await bsave('u-exec', { period: 'week', rows: [{ start: '2026-12-27', store: 'BL1', amount: 1 }] })).body?.code, 'NEED_ADMIN', 'an executive cannot upload');
  eq((await bsave('u-mgr2', { period: 'week', rows: [{ start: '2026-12-27', store: 'BL14', amount: 1 }, { start: '2026-12-27', store: 'BL1', amount: 1 }] })).body?.code, 'NO_STORE_ACCESS', 'the BL14 admin cannot upload a BL1 budget');
  eq(n(), 5, '…and nothing of that upload was written');
  eq((await bsave('u-mgr2', { period: 'week', rows: [{ start: '2026-12-27', store: 'BL14', amount: 7000 }] })).status, 200, 'the BL14 admin uploads a BL14 budget');
  eq((await blist('u-mgr2')).body?.budgets.map(b => b.store).every(x => x === 'BL14'), true, 'the BL14 admin lists BL14 budgets only');
  const all = await blist('u-exec');
  eq([all.status, all.body?.canEdit, all.body?.budgets.length], [200, false, 6], 'an executive lists every budget, read only');
  eq((await call(env, 'live-plan-budget-delete', { user: 'u-su', method: 'POST', body: { period: 'week', start: '2026-12-27', store: 'BL14' } })).status, 200, 'remove a budget');
  eq((await call(env, 'live-plan-budget-delete', { user: 'u-su', method: 'POST', body: { period: 'week', start: '2026-12-27', store: 'BL14' } })).status, 404, 'remove it again → 404');
  eq((await call(env, 'live-plan-budget-delete', { user: 'u-mgr2', method: 'POST', body: { period: 'month', start: '2026-12-01', store: 'BL1' } })).status, 403, 'the BL14 admin cannot remove a BL1 budget');
  eq((await call(env, 'live-plan-budget-save', { user: 'u-su', method: 'GET' })).status, 405, 'save by GET → 405');
  eq(db.prepare('SELECT COUNT(*) AS n FROM live_show_plans').get().n, 0, 'budgets never touch the plans');
}

console.log(`test-live-planner: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
