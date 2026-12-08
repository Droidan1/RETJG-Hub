// Backroom Inventory, Phase 3a PR 1 — FW2 (the warehouse) and the per-location switch, driven through
// the REAL worker.fetch on real sqlite.
//
// docs/plans/backroom-inventory.md, "Phase 3a". FW2 is a Backroom-only location: not in ALL_STORES, seen by
// admins, superusers and executives who hold every store, counted by admins and superusers only, and
// never Missed before its first expected count. The switch keeps periods in page_settings, so turning a
// location off (South Bend is closing) makes its weeks "not expected" and turning it back on rewrites nothing.
process.removeAllListeners('warning');   // node:sqlite is experimental in this Node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

let NOW = '2026-12-03T20:00:00.000Z';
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
const ASSOC = 'u-assoc';
const OPEN = ['BL1', 'BL2', 'BL4', 'BL14', 'BL16'];

// The shape prod has on Thursday Dec 3: the sheet backfill for four stores (Nov 23 and Nov 30 here), none for
// South Bend, nothing for FW2.
function env0() {
  const { db, env } = makeEnv(repo);
  db.exec(M097); db.exec(M098); applyMigrationAlters(db, repo);
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  const user = (id, email, role, units, extra = {}) => {
    db.prepare(`INSERT INTO users (id, email, role, stores, status, created_at, name, pin_hash, pages) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, email, role, units, 'active', '2026-01-01', extra.name || null, extra.pin || null, extra.pages || null);
    db.prepare('INSERT INTO user_grants (user_id, business_id, role, units) VALUES (?,?,?,?)').run(id, 'bl', role, units);
    db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,?)').run('sess-' + id, id, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  };
  user('u-exec2', 'exec2@example.com', 'executive', '["BL1","BL4"]');
  user('u-exec3', 'exec3@example.com', 'executive', JSON.stringify(OPEN));
  user(ASSOC, 'a1@example.com', 'staff', '["BL1"]', { name: 'Dee Associate', pin: 'a'.repeat(64), pages: '{"backroom":"edit"}' });
  for (const st of ['BL1', 'BL4', 'BL14', 'BL16']) {
    for (const due of ['2026-11-23', '2026-11-30']) {
      db.prepare(`INSERT INTO backroom_submissions (store, due_date, submitted_by, submitted_label, submitted_role, submitted_at, late)
                  VALUES (?,?,?,?,?,?,0)`).run(st, due, 'google-sheet-backfill', 'Google Sheet', 'import', '2026-12-03T17:00:00.000Z');
      db.prepare('INSERT INTO backroom_counts (store, due_date, category_id, pallets) VALUES (?,?,1,3)').run(st, due);
    }
  }
  return { db, env };
}
async function call(env, user, action, { method = 'GET', query = '', body } = {}) {
  const res = await worker.fetch(req(`/?action=${action}${query}`, { user, method, body }), env, ctx);
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
}
const at = (iso) => { NOW = iso; };
const THU = '2026-12-03T20:00:00.000Z';    // Thu Dec 3, 3 PM ET: Nov 30 is late, Dec 7 opens Sunday
const MON = '2026-12-07T17:00:00.000Z';    // Mon Dec 7, noon ET: open
const MON2 = '2026-12-14T17:00:00.000Z';   // Mon Dec 14, noon ET: Dec 7 is locked
const settings = (db) => JSON.parse(db.prepare("SELECT json FROM page_settings WHERE page = 'backroom'").get().json);
const sw = (env, user, store, on) => call(env, user, 'backroom-location', { method: 'POST', body: { store, on } });

// ── Wiring ────────────────────────────────────────────────────────────────────
ok(/\["backroom-location", "bl"\]/.test(SRC), 'backroom-location is classified Bargain Lane (the business gate refuses anything unclassified)');
ok(!/\["backroom-location",\s+\["backroom"/.test(SRC), 'backroom-location is NOT a page action: no associate grant reaches it');
ok(!/^const ALL_STORES = \[[^\]]*FW2/m.test(SRC), 'FW2 is not in ALL_STORES, so no sales, labor, bin or marketing page can see it');

// ── FW2: who sees it, who counts it ───────────────────────────────────────────
{
  const { env } = env0();
  at(THU);
  for (const [u, why] of [['u-mgr1', 'a manager'], [ASSOC, 'an associate with the edit grant'], ['u-exec2', 'an executive scoped to some stores']]) {
    const r = await call(env, u, 'backroom-count', { query: '&store=FW2' });
    eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], `${why} cannot see FW2`);
  }
  let r = await call(env, 'u-exec2', 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.json.stores.map(x => x.store), ['BL1', 'BL4'], 'nor does FW2 appear in their All stores');
  r = await call(env, 'u-exec3', 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.json.stores.map(x => x.store), [...OPEN, 'FW2', 'LIVE'], 'an executive holding every open store sees FW2 and Live Sales, after the stores');
  r = await call(env, 'u-exec3', 'backroom-count', { query: '&store=FW2' });
  eq([r.status, r.json.storeLabel, r.json.canEdit, r.json.editReason], [200, 'FW2', false, 'read_only'], 'and reads its count, but cannot change it');
  r = await call(env, 'u-admin', 'backroom-count', { query: '&store=FW2' });
  eq([r.status, r.json.due, r.json.state], [200, '2026-12-07', 'closed'],
    'Thursday: FW2 opens on Dec 7, its first count, not on an "overdue" Nov 30 it was never asked for');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&view=weeks' });
  const fw2 = r.json.stores.find(x => x.store === 'FW2');
  eq(fw2.weeks.filter(w => w.due <= '2026-11-30').map(w => w.status), ['none', 'none'], 'weeks before FW2 started are not started, never Missed');
  eq(r.json.stores.find(x => x.store === 'BL2').weeks.find(w => w.due === '2026-11-23').status, 'missed', 'a store that never counted still reads Missed');

  at(MON);
  for (const [u, code, why] of [['u-mgr1', 'NO_STORE_ACCESS', 'a manager'], [ASSOC, 'NO_STORE_ACCESS', 'an associate'], ['u-exec3', 'READ_ONLY', 'an executive']]) {
    r = await call(env, u, 'backroom-submit', { method: 'POST', body: { store: 'FW2', due: '2026-12-07', counts: { 1: 4 } } });
    eq([r.status, r.json.code], [403, code], `${why} cannot submit FW2`);
    r = await call(env, u, 'backroom-photo-upload', { method: 'POST', body: { store: 'FW2', due: '2026-12-07', categoryId: null } });
    eq(r.status, 403, `${why} cannot add an FW2 photo`);
  }
  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'FW2', due: '2026-12-07', counts: { 1: 4, 12: 30 } } });
  eq(r.status, 200, 'an admin submits FW2 with the same 27 categories');
  r = await call(env, 'u-su', 'backroom-log', { query: '&store=FW2' });
  eq([r.status, r.json.storeLabel, r.json.weeks[0].due, r.json.weeks[0].total], [200, 'FW2', '2026-12-07', 34], 'its log shows it');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.json.stores.find(x => x.store === 'FW2').total, 34, 'and All stores carries its total');
}
{
  const { env } = env0();
  at(MON2);
  const r = await call(env, 'u-admin', 'backroom-all', { query: '&view=weeks' });
  eq(Object.fromEntries(r.json.stores.find(x => x.store === 'FW2').weeks.filter(w => w.due >= '2026-11-30' && w.due <= '2026-12-07').map(w => [w.due, w.status])),
    { '2026-12-07': 'missed', '2026-11-30': 'none' }, 'from its first count on, an FW2 week nobody counted is Missed like any store');
}

// ── The switch ────────────────────────────────────────────────────────────────
{
  const { db, env } = env0();
  at(THU);
  db.prepare(`UPDATE page_settings SET json = json_set(json, '$.photo_required', json('true')) WHERE page = 'backroom'`).run();
  let r = await sw(env, 'u-mgr1', 'BL2', false);
  eq([r.status, r.json.code], [403, 'ADMIN_ONLY'], 'a manager cannot switch a location');
  r = await sw(env, 'u-exec3', 'BL2', false);
  eq(r.status, 403, 'nor can an executive');
  for (const [body, why] of [[{ store: 'BL2', on: 'no' }, 'on must be true or false'], [{ store: 'BL8', on: false }, 'Holland is closed: not a location'], [{ store: 'XX', on: false }, 'an unknown code']]) {
    r = await call(env, 'u-admin', 'backroom-location', { method: 'POST', body });
    eq(r.status, 400, `refused: ${why}`);
  }

  r = await sw(env, 'u-admin', 'BL2', false);
  eq([r.status, r.json.locations.map(l => [l.store, l.on, l.offFrom])],
    [200, [['BL1', true, null], ['BL2', false, '2026-11-30'], ['BL4', true, null], ['BL14', true, null], ['BL16', true, null], ['FW2', true, null], ['LIVE', true, null]]],
    'South Bend off from its overdue Nov 30 count, which it never submitted; the answer lists every location');
  const st = settings(db);
  eq([st.stores_off, st.due_dow, st.due_time, st.photo_required], [{ BL2: [{ from: '2026-11-30', to: null }] }, 1, '23:59', true],
    'stored as a period, and the due day, time and photo switch ride along unchanged');
  r = await sw(env, 'u-admin', 'BL2', false);
  eq(settings(db).stores_off, { BL2: [{ from: '2026-11-30', to: null }] }, 'switching off twice changes nothing');
  r = await sw(env, 'u-su', 'BL1', false);
  eq(settings(db).stores_off, { BL2: [{ from: '2026-11-30', to: null }], BL1: [{ from: '2026-12-07', to: null }] },
    'a second location keeps the first (json_patch), and Coliseum, which counted Nov 30, goes off from the next count');
  r = await sw(env, 'u-su', 'BL1', true);
  eq(settings(db).stores_off, { BL2: [{ from: '2026-11-30', to: null }] }, 'off and back on before its count opened leaves nothing behind');

  r = await call(env, 'u-admin', 'backroom-categories');
  eq(r.json.locations.find(l => l.store === 'BL2'), { store: 'BL2', label: 'South Bend', on: false, offFrom: '2026-11-30',
    changed: { on: false, from: '2026-11-30', undo: false, by: 'bgeorges@retjg.com', role: 'admin', at: '2026-12-03T20:00:00.000Z' } },
    'Setup reads the switch, and who last changed it');
  r = await call(env, 'u-mgr1', 'backroom-categories');
  ok(!('locations' in r.json), 'a manager\'s payload carries no location list');

  r = await call(env, 'u-admin', 'backroom-count', { query: '&store=BL2' });
  eq([r.json.due, r.json.off, r.json.canEdit, r.json.editReason], ['2026-12-07', true, false, 'off'], 'South Bend\'s This week: off, not an overdue Nov 30');
  r = await call(env, 'u-admin', 'backroom-log', { query: '&store=BL2' });
  eq(r.json.weeks.map(w => w.due), ['2026-11-23'], 'its log keeps the weeks before it went off and drops the rest');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-11-30' });
  ok(!r.json.stores.some(x => x.store === 'BL2'), 'All stores no longer lists it for Nov 30');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&view=weeks' });
  eq(Object.fromEntries(r.json.stores.find(x => x.store === 'BL2').weeks.filter(w => w.due >= '2026-11-23' && w.due <= '2026-11-30').map(w => [w.due, w.status])),
    { '2026-11-30': 'off', '2026-11-23': 'missed' }, 'the weeks view: off from Nov 30, the week before still Missed');

  at(MON);
  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL2', due: '2026-12-07', counts: { 1: 1 } } });
  eq([r.status, r.json.code], [409, 'LOCATION_OFF'], 'an off location takes no count, even from an admin');
  r = await call(env, 'u-admin', 'backroom-photo-upload', { method: 'POST', body: { store: 'BL2', due: '2026-12-07', categoryId: null } });
  eq([r.status, r.json.code], [409, 'LOCATION_OFF'], 'nor a photo');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.json.stores.map(x => x.store), ['BL1', 'BL4', 'BL14', 'BL16', 'FW2', 'LIVE'], 'This week\'s All stores: every location expected, South Bend not');

  at(MON2);
  r = await sw(env, 'u-admin', 'BL2', true);
  eq(settings(db).stores_off, { BL2: [{ from: '2026-11-30', to: '2026-12-14' }] }, 'back on from the current count: the period closes, nothing is rewritten');
  r = await call(env, 'u-mgr2', 'backroom-count', { query: '&store=BL4' });
  eq(r.status, 200, 'other stores are untouched');
  r = await call(env, 'u-admin', 'backroom-count', { query: '&store=BL2' });
  eq([r.json.due, r.json.off, r.json.canEdit], ['2026-12-14', false, true], 'South Bend counts again from Dec 14');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&view=weeks' });
  eq(Object.fromEntries(r.json.stores.find(x => x.store === 'BL2').weeks.filter(w => w.due >= '2026-11-30').map(w => [w.due, w.status])),
    { '2026-12-14': 'due', '2026-12-07': 'off', '2026-11-30': 'off' }, 'and the weeks it was off stay off');
}

// ── A broken setting is ignored, not trusted ─────────────────────────────────
{
  const { db, env } = env0();
  at(THU);
  for (const junk of ['"nope"', '[1,2]', '{"BL2":"x"}', '{"BL2":[{"from":"Dec 1"}]}', '{"BL2":[{"from":"2026-12-07","to":"2026-11-30"}]}']) {
    db.prepare(`UPDATE page_settings SET json = json_set(json, '$.stores_off', json(?)) WHERE page = 'backroom'`).run(junk);
    const r = await call(env, 'u-admin', 'backroom-count', { query: '&store=BL2' });
    eq([r.status, r.json.off], [200, false], `stores_off = ${junk} is dropped, not a 500`);
  }
}

// ── Review findings (fresh-eyes review, 2026-12-03) ──────────────────────────
const photoRow = (db, id, store, due) => db.prepare(`INSERT INTO backroom_photos (id, store, due_date, category_id, r2_key, content_type, bytes,
    taken_by, taken_label, taken_role, taken_at) VALUES (?,?,?,NULL,?,?,?,?,?,?,?)`)
  .run(id, store, due, `backroom/${store}/${due}/${id}.jpg`, 'image/jpeg', 10, 'u-admin', 'Admin', 'admin', '2026-12-07T17:00:00.000Z');
{
  // 1. Switching off a location that has already counted this week never hides that count.
  const { db, env } = env0();
  at(MON);
  let r = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 7 } } });
  eq(r.status, 200, 'Coliseum counts Dec 7');
  r = await sw(env, 'u-admin', 'BL1', false);
  eq(settings(db).stores_off, { BL1: [{ from: '2026-12-14', to: null }] }, 'switched off after counting: off from the NEXT count, never the one it made');
  r = await call(env, 'u-admin', 'backroom-count', { query: '&store=BL1&due=2026-12-07' });
  eq([r.json.off, r.json.canEdit], [false, true], 'its Dec 7 count can still be corrected');
  // And should a period ever cover a counted week (an SQL edit), the count still shows everywhere.
  db.prepare(`UPDATE page_settings SET json = json_set(json, '$.stores_off', json('{"BL1":[{"from":"2026-12-07","to":null}]}')) WHERE page = 'backroom'`).run();
  r = await call(env, 'u-admin', 'backroom-log', { query: '&store=BL1' });
  eq(r.json.weeks[0] && [r.json.weeks[0].due, r.json.weeks[0].total], ['2026-12-07', 7], 'the log keeps an off week that has a count');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-12-07' });
  eq((r.json.stores.find(x => x.store === 'BL1') || {}).total, 7, 'so does All stores for that count');
}
{
  // 2. Back on during a late window: the week whose deadline passed while off stays off.
  const { db, env } = env0();
  at(THU);
  await sw(env, 'u-admin', 'BL2', false);
  at('2026-12-15T14:00:00.000Z');   // Tue Dec 15, 9 AM ET: Dec 14 is late
  await sw(env, 'u-admin', 'BL2', true);
  eq(settings(db).stores_off, { BL2: [{ from: '2026-11-30', to: '2026-12-21' }] }, 'on again from the upcoming count, Dec 21');
  let r = await call(env, 'u-admin', 'backroom-count', { query: '&store=BL2' });
  eq([r.json.due, r.json.state], ['2026-12-21', 'closed'], 'South Bend does not open on an "overdue" Dec 14 it was off for');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&view=weeks' });
  eq(r.json.stores.find(x => x.store === 'BL2').weeks.find(w => w.due === '2026-12-14').status, 'off', 'Dec 14 stays off');
}
{
  // ... but an undo inside the same late window puts the owed count back.
  const { db, env } = env0();
  at(THU);
  await sw(env, 'u-admin', 'BL2', false);
  at('2026-12-04T15:00:00.000Z');   // Fri Dec 4: Nov 30 still late
  await sw(env, 'u-admin', 'BL2', true);
  ok(!('BL2' in (settings(db).stores_off || {})), 'off Thursday, on again Friday: the period is gone');
  const r = await call(env, 'u-admin', 'backroom-count', { query: '&store=BL2' });
  eq([r.json.due, r.json.state], ['2026-11-30', 'late'], 'and the overdue Nov 30 is owed as before');
}
{
  // 3. FW2 never moves the start of "Missed".
  const { db, env } = env0();
  at(THU);
  db.prepare(`INSERT INTO backroom_submissions (store, due_date, submitted_by, submitted_label, submitted_role, submitted_at, late)
              VALUES ('FW2','2026-10-05','google-sheet-backfill','Google Sheet','import','2026-12-03T17:00:00.000Z',0)`).run();
  const r = await call(env, 'u-admin', 'backroom-all', { query: '&view=weeks&weeks=13' });
  eq(r.json.dues[r.json.dues.length - 1], '2026-11-23', 'an FW2 week from Oct 5 does not pull the stores\' start back');
  ok(!r.json.stores.some(x => x.weeks.some(w => w.status === 'missed' && w.due < '2026-11-23')), 'so no store reads Missed before it started');
}
{
  // FW2 refusals on every read and write path, and LOCATION_OFF on re-tag and delete.
  const { db, env } = env0();
  at(MON);
  photoRow(db, '11111111-1111-4111-8111-111111111111', 'FW2', '2026-12-07');
  photoRow(db, '22222222-2222-4222-8222-222222222222', 'BL2', '2026-12-07');
  for (const [u, why] of [['u-mgr1', 'a manager'], ['u-exec2', 'a scoped executive']]) {
    for (const [a, q] of [['backroom-log', '&store=FW2'], ['backroom-photos', '&store=FW2&due=2026-12-07'], ['backroom-photo', '&id=11111111-1111-4111-8111-111111111111']]) {
      const r = await call(env, u, a, { query: q });
      eq(r.status, 403, `${why}: ${a} on FW2 is refused`);
    }
  }
  for (const a of ['backroom-photo-update', 'backroom-photo-delete']) {
    const r = await call(env, 'u-mgr1', a, { method: 'POST', body: { id: '11111111-1111-4111-8111-111111111111', categoryId: 1 } });
    eq(r.status, 403, `a manager cannot ${a.slice(15)} an FW2 photo`);
  }
  let r = await call(env, 'u-exec2', 'backroom-all', { query: '&view=weeks' });
  ok(!r.json.stores.some(x => x.store === 'FW2'), 'a scoped executive\'s weeks view has no FW2');
  await sw(env, 'u-admin', 'BL2', false);
  for (const a of ['backroom-photo-update', 'backroom-photo-delete']) {
    r = await call(env, 'u-admin', a, { method: 'POST', body: { id: '22222222-2222-4222-8222-222222222222', categoryId: 1 } });
    eq([r.status, r.json.code], [409, 'LOCATION_OFF'], `${a.slice(15)} on an off week is refused`);
  }
}
{
  // 4 and 5. A broken stored value doesn't block the switch; a repeat writes nothing.
  const { db, env } = env0();
  at(THU);
  db.prepare(`UPDATE page_settings SET json = json_set(json, '$.stores_off', json('"nope"')) WHERE page = 'backroom'`).run();
  let r = await sw(env, 'u-admin', 'BL2', false);
  eq([r.status, settings(db).stores_off], [200, { BL2: [{ from: '2026-11-30', to: null }] }], 'stores_off = "nope" is replaced, not a 500');
  db.prepare("UPDATE page_settings SET updated_by = 'marker' WHERE page = 'backroom'").run();
  r = await sw(env, 'u-su', 'BL2', false);
  eq([r.status, db.prepare("SELECT updated_by FROM page_settings WHERE page = 'backroom'").get().updated_by], [200, 'marker'],
    'switching off what is already off writes nothing');
}

// ── Who flipped a switch (2026-12-08): location_log, written in the same UPDATE as the switch ───────────
{
  const { db, env } = env0();
  const log = () => settings(db).location_log || [];
  at(THU);
  let r = await sw(env, 'u-admin', 'BL2', false);
  eq(r.status, 200, 'an admin switches South Bend off');
  eq(log().map(e => [e.store, e.on, e.from, e.undo, e.byId, e.role, e.at]), [['BL2', false, '2026-11-30', false, 'u-admin', 'admin', THU]],
    'the log says which location, off, from which count, who (id and role) and when');
  ok(typeof log()[0].by === 'string' && log()[0].by.length > 0, `and a name to show (${log()[0].by})`);
  r = await sw(env, 'u-admin', 'BL2', false);
  eq(log().length, 1, 'a repeat that changes nothing is not logged');
  r = await sw(env, 'u-mgr1', 'BL2', true);
  eq([r.status, log().length], [403, 1], 'a refused switch is not logged');
  r = await sw(env, 'u-su', 'BL2', true);
  eq(log().map(e => [e.store, e.on, e.from, e.undo, e.byId]).pop(), ['BL2', true, '2026-11-30', true, 'u-su'],
    'switched back on in the same window: logged as an undo, with the count that is owed again');
  eq(settings(db).stores_off, {}, 'and the switch itself is exactly as before (the period removed)');
  r = await call(env, 'u-admin', 'backroom-categories');
  const c = r.json.locations.find(l => l.store === 'BL2').changed;
  eq([c.on, c.undo, c.role, c.at], [true, true, 'superuser', THU], 'Setup shows the LAST change for each location');
  eq(r.json.locations.find(l => l.store === 'BL1').changed, null, 'and nothing for a location never switched');

  // Off, then on after its count passed: "on" from the upcoming count, not an undo.
  at(THU); await sw(env, 'u-admin', 'BL16', false);
  at(MON2); r = await sw(env, 'u-admin', 'BL16', true);
  eq(log().filter(e => e.store === 'BL16').map(e => [e.on, e.from, e.undo]), [[false, '2026-12-07', false], [true, '2026-12-14', false]],
    'off from Dec 7, then on from the upcoming count (Dec 14, due tonight) once Dec 7 was over');

  // Other saves keep the log; the log never touches the other settings.
  r = await call(env, 'u-admin', 'backroom-settings', { method: 'POST', body: { photoRequired: true } });
  eq([r.status, log().length, settings(db).photo_required], [200, 4, true], 'the photo switch keeps the log, and the log keeps it');

  // Trimmed to the last 100, in the same statement.
  const filler = Array.from({ length: 100 }, (_, i) => ({ store: 'BL4', on: i % 2 === 0, from: '2026-11-30', undo: false, byId: 'old', by: 'Old', role: 'admin', at: '2026-11-01T00:00:00.000Z' }));
  db.prepare("UPDATE page_settings SET json = json_set(json, '$.location_log', json(?)) WHERE page = 'backroom'").run(JSON.stringify(filler));
  at(MON2); r = await sw(env, 'u-admin', 'BL14', false);
  eq([log().length, log()[0].on, log()[99].store, log()[99].byId], [100, false, 'BL14', 'u-admin'], 'past 100 the oldest goes, and the newest is last');

  // A log that is not a list (hand-edited) is started again rather than breaking the switch.
  db.prepare("UPDATE page_settings SET json = json_set(json, '$.location_log', 'oops') WHERE page = 'backroom'").run();
  r = await sw(env, 'u-admin', 'BL14', true);
  eq([r.status, log().length, log()[0].store], [200, 1, 'BL14'], 'a malformed log is replaced by a fresh one');
  ok(Array.isArray(JSON.parse(db.prepare("SELECT json FROM page_settings WHERE page = 'backroom'").get().json).location_log),
    'stored as a JSON array, not a string holding one');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
