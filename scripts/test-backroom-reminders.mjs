// Backroom Inventory, Phase 3 — count reminders, driven through the REAL worker.fetch and the REAL
// worker.scheduled minute cron on real sqlite, with web push and Resend faked at fetch.
//
// docs/plans/backroom-inventory.md, "Phase 3" (decided 2026-12-04): the managers of a location that has not
// submitted get a reminder at each set time (default: the due day at 10:00 AM and 6:00 PM, then 10:00 AM each
// day while it is overdue), by push, or by email when they have no push device. FW2 goes to people picked in
// Admin › Page reminders. Seeded OFF; a claimed row per (location, count, reminder) so a retried minute never
// sends twice; a skipped week, a location switched off, staging and an opt-out all send nothing.
process.removeAllListeners('warning');   // node:sqlite is experimental in this Node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';
import { loadWorker, makeEnv, applyMigrationAlters, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

let NOW = '2026-12-04T15:00:00.000Z';
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return new RealDate(NOW).getTime(); }
}
globalThis.Date = FixedDate;

// Web push and Resend, faked at fetch. A push endpoint is https://fcm.googleapis.com/<subscription id>;
// EXPIRED endpoints answer 410 (the device is gone), as a real push service does.
const pushes = [], mail = [];
const EXPIRED = new Set(), BROKEN = new Set();
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u === 'https://api.resend.com/emails') {
    const body = JSON.parse(opts.body);
    mail.push({ ...body, key: (opts.headers || {})['Idempotency-Key'] });
    return new Response(JSON.stringify({ id: 'msg-' + mail.length }), { status: 200 });
  }
  if (u.startsWith('https://fcm.googleapis.com/')) {
    const id = u.slice('https://fcm.googleapis.com/'.length);
    if (EXPIRED.has(id)) return new Response('gone', { status: 410 });
    if (BROKEN.has(id)) return new Response('bad key', { status: 403 });   // not "gone": the worker throws
    pushes.push({ sub: id, encrypted: !!opts.body });
    return new Response('', { status: 201 });
  }
  return new Response('{}', { status: 500 });
};

// Real keys, so the worker's own VAPID signing and payload encryption run as in production.
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const vapid = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const VAPID_PUBLIC = b64u(await webcrypto.subtle.exportKey('raw', vapid.publicKey));
const VAPID_PRIVATE = (await webcrypto.subtle.exportKey('jwk', vapid.privateKey)).d;
const device = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const P256DH = b64u(await webcrypto.subtle.exportKey('raw', device.publicKey));
const AUTH = b64u(webcrypto.getRandomValues(new Uint8Array(16)));

const worker = await loadWorker(repo);
const SRC = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
const mig = (n) => fs.readFileSync(path.join(repo, `migration-${n}.sql`), 'utf8');
const M097 = mig('097'), M098 = mig('098'), M100 = mig('100'), M101 = mig('101');
const M101_TABLE = M101.replace(/ALTER TABLE[^;]+;/i, '');

// Monday Dec 7 2026 is due (Eastern = UTC−5): 10:00 AM = 15:00Z, 6:00 PM = 23:00Z, deadline 04:59:59Z Tue.
// People: the harness's u-su, u-admin, u-mgr1 (BL1), u-mgr2 (BL1+BL4), u-exec, u-staff (BL1), plus a BL14
// manager, a BL16 manager with no push device, a BL2 manager (BL2 is switched off), an associate who may
// count BL1, and a suspended BL1 manager.
function env0({ m101 = true, reminders = null, staging = false } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(M097); db.exec(M098); db.exec(M100);
  if (m101) db.exec(M101_TABLE);
  applyMigrationAlters(db, repo);
  if (!m101) { try { db.exec('ALTER TABLE notification_preferences DROP COLUMN backroom_alerts'); } catch (_) {} }
  // The harness's table predates updated_at; production's (migration-008) has it, and update-notif-prefs writes it.
  try { db.exec('ALTER TABLE notification_preferences ADD COLUMN updated_at TEXT'); } catch (_) {}
  Object.assign(env, { RESEND_API_KEY: 'test-key', VAPID_PUBLIC_KEY: VAPID_PUBLIC, VAPID_PRIVATE_KEY: VAPID_PRIVATE, VAPID_SUBJECT: 'mailto:test@example.com' });
  if (staging) env.API_ORIGIN = 'https://clover-sales-api-staging.example.workers.dev';
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  const user = (id, email, role, units, { status = 'active', pin = false } = {}) => {
    db.prepare('INSERT INTO users (id, email, role, stores, status, created_at) VALUES (?,?,?,?,?,?)').run(id, email, role, units, status, '2026-01-01');
    if (pin) db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run('x', id);
    db.prepare('INSERT INTO user_grants (user_id, business_id, role, units) VALUES (?,?,?,?)').run(id, 'bl', role, units);
    db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,?)').run('sess-' + id, id, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  };
  user('u-mgr14', 'mgr14@example.com', 'manager', '["BL14"]');
  user('u-mgr16', 'mgr16@example.com', 'manager', '["BL16"]');
  user('u-mgr2b', 'mgr2b@example.com', 'manager', '["BL2"]');
  user('u-assoc', 'assoc@associate.invalid', 'staff', '["BL1"]', { pin: true });
  user('u-assocm', 'assocm@associate.invalid', 'manager', '["BL1"]', { pin: true });   // an associate with the manager role
  user('u-gone', 'gone@example.com', 'manager', '["BL1"]', { status: 'suspended' });
  // One push device each, except u-mgr16 (email instead) and u-admin.
  for (const id of ['u-su', 'u-mgr1', 'u-mgr2', 'u-mgr14', 'u-mgr2b', 'u-exec', 'u-staff', 'u-assoc', 'u-assocm', 'u-gone']) device_(db, id);
  // History, so Backroom has started: the four stores counted Nov 30. South Bend is off from Nov 30.
  for (const st of ['BL1', 'BL4', 'BL14', 'BL16']) sub(db, st, '2026-11-30');
  let js = `json_set(json, '$.stores_off', json(?))`;
  const args = [JSON.stringify({ BL2: [{ from: '2026-11-30', to: null }] })];
  if (reminders) { js = `json_set(${js}, '$.reminders', json(?))`; args.push(JSON.stringify(reminders)); }
  db.prepare(`UPDATE page_settings SET json = ${js} WHERE page = 'backroom'`).run(...args);
  return { db, env };
}
function device_(db, id) {
  db.prepare(`INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)`)
    .run('sub-' + id, id, 'https://fcm.googleapis.com/sub-' + id, P256DH, AUTH, '2026-01-01');
  db.prepare('INSERT OR IGNORE INTO notification_preferences (user_id, push_enabled) VALUES (?, 1)').run(id);
}
function sub(db, st, due) {
  db.prepare(`INSERT INTO backroom_submissions (store, due_date, submitted_by, submitted_label, submitted_role, submitted_at, late)
              VALUES (?,?,?,?,?,?,0)`).run(st, due, 'u-x', 'Someone', 'manager', '2026-12-01T00:00:00.000Z');
  db.prepare('INSERT INTO backroom_counts (store, due_date, category_id, pallets) VALUES (?,?,?,?)').run(st, due, 1, 3);
}
const ON = { enabled: true, times: [{ day: 0, time: '10:00' }, { day: 0, time: '18:00' }], overdue_time: '10:00', email_mode: 'nopush', skips: [], fw2_recipients: ['u-su'] };
async function call(env, user, action, { method = 'GET', query = '', body } = {}) {
  const res = await worker.fetch(req(`/?action=${action}${query}`, { user, method, body }), env, { waitUntil: () => {}, passThroughOnException: () => {} });
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
}
// One run of the real minute cron at one instant: what it pushed (by subscription) and mailed (by address).
async function tick(env, iso) {
  NOW = iso;
  const p0 = pushes.length, m0 = mail.length, waits = [], errs = [];
  const realLog = console.log, realErr = console.error;
  console.log = () => {}; console.error = (...a) => errs.push(a.join(' '));
  try {
    await worker.scheduled({ cron: '* * * * *', scheduledTime: RealDate.parse(iso) }, env,
      { waitUntil: p => waits.push(Promise.resolve(p).catch(e => errs.push(String(e)))), passThroughOnException: () => {} });
    await Promise.all(waits);
  } finally { console.log = realLog; console.error = realErr; }
  const pushed = pushes.slice(p0).map(p => p.sub.replace(/^sub-/, '')).sort();
  const mailed = mail.slice(m0).filter(m => /Backroom count/.test(m.subject)).map(m => m.to.join(',')).sort();
  return { pushed, mailed, mail: mail.slice(m0).filter(m => /Backroom count/.test(m.subject)), errs };
}
const rows = (db) => db.prepare('SELECT store, due_date, kind, recipients, push_n, email_n FROM reminder_sends ORDER BY id').all();
const settings = (db) => JSON.parse(db.prepare("SELECT json FROM page_settings WHERE page = 'backroom'").get().json);

// ── Wiring and the migration ──────────────────────────────────────────────────
for (const a of ['backroom-reminders', 'backroom-reminders-save', 'backroom-reminders-test']) {
  ok(new RegExp(`\\["${a}", "bl"\\]`).test(SRC), `${a} is classified Bargain Lane`);
  ok(!new RegExp(`\\["${a}",\\s+\\["backroom"`).test(SRC), `${a} is not a page action (no associate grant reaches it)`);
}
ok(/event\.cron === "\* \* \* \* \*"[\s\S]{0,2500}processBackroomReminders\(env/.test(SRC), 'the minute cron runs the reminders');
{
  const body = M101.replace(/--[^\n]*/g, '');
  ok(!/\bDROP\b|\bUPDATE\b|\bDELETE\b/i.test(body), 'migration-101 only adds');
  eq((body.match(/ALTER TABLE/gi) || []).length, 1, 'migration-101 has exactly one ALTER, its last statement');
  const stmts = body.split(';').map(x => x.trim()).filter(Boolean);
  ok(/^ALTER TABLE/i.test(stmts[stmts.length - 1]), 'the ALTER comes last, so a re-run fails only on it');
  const { db } = env0();
  db.exec(M101_TABLE);   // the table half runs twice
  const ins = db.prepare("INSERT INTO reminder_sends (page, store, due_date, kind, claimed_at) VALUES ('backroom', ?, '2026-12-07', 'd0@10:00', 'x') ON CONFLICT (page, store, due_date, kind) DO NOTHING RETURNING id");
  ok(ins.all('BL1').length === 1 && ins.all('BL1').length === 0, 'the unique index lets a slot be claimed ONCE');
  db.prepare("INSERT INTO reminder_sends (page, due_date, kind, claimed_at) VALUES ('backroom', '2026-12-07', 'test', 'x')").run();
  eq(db.prepare("SELECT store FROM reminder_sends WHERE kind = 'test'").get().store, '', "store defaults to '' (never NULL, which would never conflict)");
}

// ── Seeded off ────────────────────────────────────────────────────────────────
{
  const { db, env } = env0();
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  eq([t.pushed, t.mailed, rows(db).length], [[], [], 0], 'nothing is saved yet: nothing sends at Monday 10:00 AM');
  const { db: db2, env: env2 } = env0({ reminders: { ...ON, enabled: false } });
  const t2 = await tick(env2, '2026-12-07T15:00:00.000Z');
  eq([t2.pushed, t2.mailed, rows(db2).length], [[], [], 0], 'saved but switched off: nothing sends');
}

// ── Monday 10:00 AM: who gets one ─────────────────────────────────────────────
{
  const { db, env } = env0({ reminders: ON });
  sub(db, 'BL4', '2026-12-07');   // Dupont is in; Coliseum, Battle Creek, Indy East and FW2 are not
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  eq(t.errs.filter(x => /backroom/i.test(x)), [], 'no reminder errors');
  // BL1: u-mgr1, u-mgr2 (BL4 is in, so nothing for it). BL14: u-mgr14. BL16: u-mgr16 by email. FW2: u-su.
  eq(t.pushed, ['u-mgr1', 'u-mgr14', 'u-mgr2', 'u-su'], 'pushed to the managers of missing stores and the FW2 pick');
  eq(t.mailed, ['mgr16@example.com'], 'a manager with no push device is emailed instead');
  ok(!t.pushed.some(x => ['u-admin', 'u-exec', 'u-staff', 'u-assoc', 'u-assocm', 'u-gone', 'u-mgr2b'].includes(x)),
    'never an admin (unpicked), executive, staff lead, associate, suspended manager, or a switched-off store');
  eq(rows(db).map(r => [r.store, r.kind, r.recipients, r.push_n, r.email_n]),
    [['BL1', 'd0@10:00', 2, 2, 0], ['BL14', 'd0@10:00', 1, 1, 0], ['BL16', 'd0@10:00', 1, 0, 1], ['FW2', 'd0@10:00', 1, 1, 0]],
    'one claimed row per missing location, with what went out');
  const m = t.mail[0] || { subject: '', html: '', key: null };
  ok(/Backroom count due tonight — Indy East/.test(m.subject), `the email names the store (${m.subject})`);
  ok(/11:59 PM/.test(m.html) && /Open Backroom Inventory/.test(m.html), 'it says the deadline and links to the page');
  eq(m.key, 'backroom-reminder:2026-12-07:BL16:d0@10:00:u-mgr16', 'its idempotency key is the claim plus the person');
  // The same minute again, and a later minute inside the look-back: nothing more.
  eq((await tick(env, '2026-12-07T15:00:00.000Z')).pushed, [], 'a retried minute sends nothing');
  eq((await tick(env, '2026-12-07T15:06:00.000Z')).pushed, [], 'nor does the next tick inside the look-back');
  // Coliseum submits in the afternoon: 6:00 PM goes to the others only.
  sub(db, 'BL1', '2026-12-07');
  const t6 = await tick(env, '2026-12-07T23:00:00.000Z');
  eq([t6.pushed, t6.mailed], [['u-mgr14', 'u-su'], ['mgr16@example.com']], '6:00 PM: a store that submitted gets nothing');
  // Tuesday 10:00 AM: overdue, daily.
  const tue = await tick(env, '2026-12-08T15:00:00.000Z');
  eq([tue.pushed, tue.mailed], [['u-mgr14', 'u-su'], ['mgr16@example.com']], 'Tuesday 10:00 AM: still missing, an overdue reminder');
  const tm = tue.mail[0] || { subject: '' };
  ok(/overdue/i.test(tm.subject), `its subject says overdue (${tm.subject})`);
  eq(rows(db).filter(r => r.kind === 'late1@10:00').map(r => r.store), ['BL14', 'BL16', 'FW2'], 'the overdue slot is its own claim');
  sub(db, 'BL14', '2026-12-07'); sub(db, 'BL16', '2026-12-07'); sub(db, 'FW2', '2026-12-07');
  eq((await tick(env, '2026-12-09T15:00:00.000Z')).pushed, [], 'Wednesday: everyone is in, nothing');
}

// ── Overdue runs Tuesday to Saturday, then the next count takes over ──────────
{
  const { db, env } = env0({ reminders: { ...ON, fw2_recipients: [] } });
  for (const st of ['BL1', 'BL4', 'BL16']) sub(db, st, '2026-12-07');   // only Battle Creek is missing
  for (const [iso, want, why] of [
    ['2026-12-12T15:00:00.000Z', ['u-mgr14'], 'Saturday 10:00 AM: the last overdue reminder'],
    ['2026-12-13T15:00:00.000Z', [], 'Sunday: the Dec 14 count is open, Dec 7 is no longer reminded'],
    ['2026-12-14T15:00:00.000Z', ['u-mgr1', 'u-mgr14', 'u-mgr2', 'u-mgr2'], 'Monday Dec 14 10:00 AM: the new count, every store (u-mgr2 has two)'],
  ]) eq((await tick(env, iso)).pushed, want, why);
  // FW2 with nobody picked: no row, nothing sent.
  ok(!rows(db).some(r => r.store === 'FW2'), 'FW2 with nobody picked: nothing claimed');
}

// ── A tick that runs late still sends, within the look-back ───────────────────
{
  const { env } = env0({ reminders: { ...ON, fw2_recipients: [] } });
  eq((await tick(env, '2026-12-07T15:08:00.000Z')).pushed.length, 4, 'eight minutes late: still sent (look-back 10 minutes)');
  const { env: env2 } = env0({ reminders: { ...ON, fw2_recipients: [] } });
  eq((await tick(env2, '2026-12-07T15:11:00.000Z')).pushed, [], 'eleven minutes late: that reminder is skipped, not sent at a surprising time');
}

// ── Skips, email modes, the opt-out, an expired device, staging ───────────────
{
  const { env } = env0({ reminders: { ...ON, skips: ['2026-12-07'] } });
  eq((await tick(env, '2026-12-07T15:00:00.000Z')).pushed, [], 'a skipped week sends nothing');
  eq((await tick(env, '2026-12-08T15:00:00.000Z')).pushed, [], 'not even overdue');
}
{
  const { env } = env0({ reminders: { ...ON, email_mode: 'all', fw2_recipients: [] } });
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  eq([t.pushed.length, t.mailed], [4, ['alyson@bargainlane.com', 'alyson@bargainlane.com', 'howardbrian260@gmail.com', 'mgr14@example.com', 'mgr16@example.com']],
    'email_mode all: push AND email for everyone (one per store they manage)');
}
{
  const { env } = env0({ reminders: { ...ON, email_mode: 'off', fw2_recipients: [] } });
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  eq([t.pushed.length, t.mailed], [4, []], 'email_mode off: no email, even for a manager with no device');
}
{
  const { db, env } = env0({ reminders: { ...ON, fw2_recipients: [] } });
  db.prepare("UPDATE notification_preferences SET backroom_alerts = 0 WHERE user_id = 'u-mgr14'").run();
  EXPIRED.add('sub-u-mgr1');
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  EXPIRED.clear();
  ok(!t.pushed.includes('u-mgr14') && !t.mailed.includes('mgr14@example.com'), 'a manager who switched Backroom count off gets nothing');
  ok(t.mailed.includes('howardbrian260@gmail.com'), 'a manager whose only device has gone is emailed instead');
  eq(db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = 'u-mgr1'").get().n, 0, 'and the gone device is removed');
}
{
  const { db, env } = env0({ reminders: ON, staging: true });
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  eq([t.pushed, t.mailed, rows(db).length], [[], [], 0], 'staging never sends');
}

// ── Before migration-101 ──────────────────────────────────────────────────────
{
  const { db, env } = env0({ m101: false, reminders: ON });
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  eq([t.pushed, t.mailed], [[], []], 'before migration-101 the cron sends nothing');
  const g = await call(env, 'u-admin', 'backroom-reminders');
  eq([g.status, g.json.migrated], [200, false], 'the tool still opens, and says it is not set up');
  const body = { enabled: true, times: ON.times, overdueTime: '10:00', emailMode: 'nopush', skips: [], fw2Recipients: [] };
  const s = await call(env, 'u-admin', 'backroom-reminders-save', { method: 'POST', body });
  eq([s.status, s.json.code], [503, 'NOT_MIGRATED'], 'switching it on is refused until the migration runs');
  const st = await call(env, 'u-mgr1', 'push-subscription-status');
  eq([st.status, st.json.backroomAlerts], [200, null], 'Settings › Notifications still loads, and says the switch is not there yet (the page hides it)');
  void db;
}

// ── Who may manage it ─────────────────────────────────────────────────────────
{
  const { env } = env0();
  NOW = '2026-12-04T15:00:00.000Z';
  for (const u of ['u-mgr1', 'u-exec', 'u-staff', 'u-assoc']) {
    for (const [a, m] of [['backroom-reminders', 'GET'], ['backroom-reminders-save', 'POST'], ['backroom-reminders-test', 'POST']]) {
      const r = await call(env, u, a, { method: m, body: m === 'POST' ? { enabled: false } : undefined });
      ok(r.status === 403, `${u}: ${a} is refused (${r.status} ${r.json && r.json.code})`);
    }
  }
  for (const u of ['u-admin', 'u-su']) eq((await call(env, u, 'backroom-reminders')).status, 200, `${u} opens the tool`);
}

// ── The tool: read, save, validate ────────────────────────────────────────────
{
  const { db, env } = env0();
  NOW = '2026-12-04T15:00:00.000Z';   // Friday: Dec 7 is the upcoming count
  const g = await call(env, 'u-admin', 'backroom-reminders');
  eq([g.json.enabled, g.json.times, g.json.overdueTime, g.json.emailMode, g.json.skips, g.json.fw2Recipients],
    [false, [{ day: 0, time: '10:00' }, { day: 0, time: '18:00' }], '10:00', 'nopush', [], []], 'defaults: off, Mon 10 AM + 6 PM, daily 10 AM overdue, email without push');
  eq([g.json.deadline, g.json.opensDaysBefore, g.json.due], [{ dow: 1, time: '23:59' }, 1, '2026-12-07'], 'it says the deadline and the count in play');
  eq((g.json.dues || []).slice(0, 3), ['2026-11-30', '2026-12-07', '2026-12-14'], 'the weeks that can be skipped start at the count in play (Nov 30, still overdue on Friday)');
  eq((g.json.people || []).map(p => p.id).sort(), ['u-admin', 'u-su'], 'FW2 can go to active admins and superusers only');
  ok(g.json.migrated === true && Array.isArray(g.json.sends), 'migrated, with the recent sends');
  const good = { enabled: true, times: [{ day: -1, time: '09:00' }, { day: 0, time: '17:30' }], overdueTime: null, emailMode: 'all', skips: ['2026-12-21'], fw2Recipients: ['u-admin'] };
  const s = await call(env, 'u-admin', 'backroom-reminders-save', { method: 'POST', body: good });
  eq(s.status, 200, 'an admin saves');
  const r = settings(db).reminders || {};
  eq([r.enabled, r.times, r.overdue_time, r.email_mode, r.skips, r.fw2_recipients],
    [true, [{ day: -1, time: '09:00' }, { day: 0, time: '17:30' }], null, 'all', ['2026-12-21'], ['u-admin']], 'stored as sent');
  ok(settings(db).stores_off && settings(db).stores_off.BL2, 'the location switches ride along unchanged');
  for (const [patch, why] of [
    [{ times: [{ day: 1, time: '10:00' }] }, 'a time after the due day'],
    [{ times: [{ day: -2, time: '10:00' }] }, 'a time before the count opens'],
    [{ times: [{ day: 0, time: '25:00' }] }, 'a time that is not HH:MM'],
    [{ times: [1, 2, 3, 4, 5].map(h => ({ day: 0, time: `0${h}:00` })) }, 'more than four times'],
    [{ overdueTime: '7pm' }, 'an overdue time that is not HH:MM'],
    [{ emailMode: 'sometimes' }, 'an unknown email mode'],
    [{ skips: ['2026-12-08'] }, 'a skip that is not a due date'],
    [{ fw2Recipients: ['u-mgr1'] }, 'a manager as an FW2 recipient'],
    [{ fw2Recipients: ['u-exec'] }, 'an executive as an FW2 recipient'],
    [{ enabled: 'yes' }, 'enabled that is not true or false'],
  ]) {
    const b = await call(env, 'u-admin', 'backroom-reminders-save', { method: 'POST', body: { ...good, ...patch } });
    eq([b.status, b.json.code], [400, 'BAD_BODY'], `refused: ${why}`);
  }
  eq((settings(db).reminders || {}).email_mode, 'all', 'a refused save changes nothing');
}

// ── The test push goes to the caller only ─────────────────────────────────────
{
  const { env } = env0();
  NOW = '2026-12-04T15:00:00.000Z';
  const p0 = pushes.length;
  const r = await call(env, 'u-su', 'backroom-reminders-test', { method: 'POST' });
  eq([r.status, r.json.pushed, pushes.slice(p0).map(p => p.sub)], [200, 1, ['sub-u-su']], 'a test push reaches the caller, and only the caller');
  const n = await call(env, 'u-admin', 'backroom-reminders-test', { method: 'POST' });
  eq([n.status, n.json.code], [409, 'NO_DEVICE'], 'no device: it says so');
}

// ── Settings › Notifications: the Backroom count switch ───────────────────────
{
  const { db, env } = env0();
  eq((await call(env, 'u-mgr1', 'push-subscription-status')).json.backroomAlerts, true, 'on by default');
  eq((await call(env, 'u-mgr1', 'update-notif-prefs', { method: 'POST', body: { backroom_alerts: false } })).status, 200, 'a manager switches it off');
  eq(db.prepare("SELECT backroom_alerts FROM notification_preferences WHERE user_id = 'u-mgr1'").get().backroom_alerts, 0, 'stored');
  eq((await call(env, 'u-mgr1', 'push-subscription-status')).json.backroomAlerts, false, 'and read back');
}

// ── Both clock changes ────────────────────────────────────────────────────────
{
  // Spring forward Sunday Mar 14 2027: a day −1 reminder at 10:00 AM EDT is 14:00Z; Monday's 10:00 AM is 14:00Z.
  const { env } = env0({ reminders: { ...ON, times: [{ day: -1, time: '10:00' }, { day: 0, time: '10:00' }], fw2_recipients: [] } });
  eq((await tick(env, '2027-03-14T15:00:00.000Z')).pushed, [], 'Sunday Mar 14 15:00Z is 11:00 AM EDT: an hour past the reminder, outside the look-back');
  const { env: e2 } = env0({ reminders: { ...ON, times: [{ day: -1, time: '10:00' }, { day: 0, time: '10:00' }], fw2_recipients: [] } });
  eq((await tick(e2, '2027-03-14T14:00:00.000Z')).pushed.length, 4, 'Sunday Mar 14 10:00 AM EDT (14:00Z): the opening-day reminder');
  eq((await tick(e2, '2027-03-15T14:00:00.000Z')).pushed.length, 4, 'Monday Mar 15 10:00 AM EDT (14:00Z): the due-day reminder');
  // Fall back Sunday Nov 7 2027: Monday Nov 8 10:00 AM EST is 15:00Z, not 14:00Z.
  const { env: e3 } = env0({ reminders: { ...ON, fw2_recipients: [] } });
  eq((await tick(e3, '2027-11-08T14:00:00.000Z')).pushed, [], 'Monday Nov 8 2027 9:00 AM EST: not yet');
  eq((await tick(e3, '2027-11-08T15:00:00.000Z')).pushed.length, 4, 'Monday Nov 8 2027 10:00 AM EST (15:00Z): sent');
}

// ── From the review (2026-12-04) ──────────────────────────────────────────────
// 1. A week skipped while it is overdue stays on screen, and the next save keeps it.
{
  const { db, env } = env0({ reminders: ON });
  const body = (g, patch) => ({ enabled: g.json.enabled, times: g.json.times, overdueTime: g.json.overdueTime, emailMode: g.json.emailMode,
    skips: g.json.skips, fw2Recipients: g.json.fw2Recipients, ...patch });
  NOW = '2026-12-04T15:00:00.000Z';
  const g0 = await call(env, 'u-admin', 'backroom-reminders');
  eq((await call(env, 'u-admin', 'backroom-reminders-save', { method: 'POST', body: body(g0, { skips: ['2026-12-07'] }) })).status, 200, 'Friday: skip Dec 7');
  NOW = '2026-12-08T14:00:00.000Z';   // Tuesday 9:00 AM: Dec 7 is overdue
  const g1 = await call(env, 'u-admin', 'backroom-reminders');
  eq([g1.json.dues && g1.json.dues[0], g1.json.skips], ['2026-12-07', ['2026-12-07']], 'Tuesday: the overdue week is still offered, and still skipped');
  eq((await call(env, 'u-admin', 'backroom-reminders-save', { method: 'POST', body: body(g1, { emailMode: 'all' }) })).status, 200, 'another change saved on Tuesday');
  eq((settings(db).reminders || {}).skips, ['2026-12-07'], '…keeps the skip');
  eq((await tick(env, '2026-12-09T15:00:00.000Z')).pushed, [], 'Wednesday: the skipped week gets no overdue reminder');
}
// 2. Moving a time, or switching on, inside the look-back does not fire a reminder whose time was before the save.
{
  const { env } = env0({ reminders: { ...ON, fw2_recipients: [] } });
  eq((await tick(env, '2026-12-07T15:00:00.000Z')).pushed.length, 4, '10:00 AM goes');
  NOW = '2026-12-07T15:04:00.000Z';
  const moved = { enabled: true, times: [{ day: 0, time: '10:03' }, { day: 0, time: '18:00' }], overdueTime: '10:00', emailMode: 'nopush', skips: [], fw2Recipients: [] };
  eq((await call(env, 'u-admin', 'backroom-reminders-save', { method: 'POST', body: moved })).status, 200, 'at 10:04 it is moved to 10:03');
  eq((await tick(env, '2026-12-07T15:05:00.000Z')).pushed, [], '…and 10:03 does not fire: its time was before the save');
  eq((await tick(env, '2026-12-07T23:00:00.000Z')).pushed.length, 4, '6:00 PM still goes');
}
{
  const { env } = env0({ reminders: { ...ON, enabled: false, fw2_recipients: [] } });
  NOW = '2026-12-07T15:08:00.000Z';
  const on = { enabled: true, times: ON.times, overdueTime: '10:00', emailMode: 'nopush', skips: [], fw2Recipients: [] };
  eq((await call(env, 'u-admin', 'backroom-reminders-save', { method: 'POST', body: on })).status, 200, 'switched on at 10:08');
  eq((await tick(env, '2026-12-07T15:08:00.000Z')).pushed, [], '…the 10:00 reminder does not go out eight minutes late');
}
// 3. A broken device (403, not "gone") whose owner got the email is not a failure; one that reached nobody is.
{
  const { db, env } = env0({ reminders: { ...ON, fw2_recipients: [] } });
  BROKEN.add('sub-u-mgr14');
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  BROKEN.clear();
  ok(t.mailed.includes('mgr14@example.com'), 'a manager whose device is broken is emailed instead');
  eq(db.prepare("SELECT failed FROM reminder_sends WHERE store = 'BL14'").get().failed, 0, '…and that is not counted as a failure');
  ok(!t.errs.some(e => /backroom-reminders/.test(e)) && !t.pushed.includes('u-su'), '…so nothing alerts the superusers');
  const { db: db2, env: env2 } = env0({ reminders: { ...ON, email_mode: 'off', fw2_recipients: [] } });
  BROKEN.add('sub-u-mgr14');
  const t2 = await tick(env2, '2026-12-07T15:00:00.000Z');
  BROKEN.clear();
  eq(db2.prepare("SELECT failed FROM reminder_sends WHERE store = 'BL14'").get().failed, 1, 'with email off and the device broken, nothing reached them: a failure');
  ok(t2.pushed.includes('u-su'), `…and the superusers get the job-failure alert (${t2.pushed})`);
}
// 4. Near midnight, a late tick says only what is still true.
{
  const { env } = env0({ reminders: { ...ON, times: [{ day: 0, time: '23:55' }], overdue_time: '23:55', fw2_recipients: [] } });
  eq((await tick(env, '2026-12-08T05:02:00.000Z')).pushed, [], 'due-day 11:55 PM, ticked at 12:02 AM Tuesday: past the deadline, not "due tonight"');
  eq((await tick(env, '2026-12-12T04:55:00.000Z')).pushed.length, 4, 'overdue 11:55 PM Friday, on time: sent');
  eq((await tick(env, '2026-12-13T05:03:00.000Z')).pushed, [], 'overdue 11:55 PM Saturday, ticked at 12:03 AM Sunday: the next count is open, not sent');
}
// 5. More people who are never reached, re-checked at every run.
{
  const { db, env } = env0({ reminders: { ...ON, fw2_recipients: ['u-su', 'u-admin'] } });
  device_(db, 'u-admin');
  const t = await tick(env, '2026-12-07T15:00:00.000Z');
  ok(!t.pushed.includes('u-assocm'), 'an associate is never reached, even holding the manager role (pin_hash decides)');
  ok(t.pushed.includes('u-admin') && t.pushed.includes('u-su'), 'both FW2 picks are reached');
  db.prepare("UPDATE users SET role = 'manager' WHERE id = 'u-admin'").run();
  db.prepare("UPDATE notification_preferences SET backroom_alerts = 0 WHERE user_id = 'u-su'").run();
  const t6 = await tick(env, '2026-12-07T23:00:00.000Z');
  ok(!t6.pushed.includes('u-admin'), 'an FW2 pick who is no longer an admin is not reached');
  ok(!t6.pushed.includes('u-su'), 'an FW2 pick who switched Backroom count off is not reached');
}

// 6. Live Sales (2026-12-08): its reminder goes to the Live Sales team's managers, from its first count (Dec 14).
{
  const { db, env } = env0({ reminders: ON });
  db.prepare("INSERT INTO businesses (id,name,unit_noun,source,active) VALUES ('live','Live Sales','store','whatnot',1)").run();
  const liveUser = (id, grantRole) => {
    // A Live grant and no Bargain Lane one; the legacy users.stores still says BL1.
    db.prepare('INSERT INTO users (id, email, role, stores, status, created_at) VALUES (?,?,?,?,?,?)').run(id, id + '@example.com', 'manager', '["BL1"]', 'active', '2026-01-01');
    db.prepare('INSERT INTO user_grants (user_id, business_id, role, units) VALUES (?,?,?,?)').run(id, 'live', grantRole, null);
    device_(db, id);
  };
  liveUser('u-live', 'manager');
  liveUser('u-livex', 'executive');
  for (const st of ['BL4', 'BL14', 'BL16', 'FW2']) sub(db, st, '2026-12-14');   // Coliseum and Live Sales are not in
  const t = await tick(env, '2026-12-14T15:00:00.000Z');
  eq(t.errs.filter(x => /backroom/i.test(x)), [], 'no reminder errors');
  eq(t.pushed, ['u-live', 'u-mgr1', 'u-mgr2'], 'Live Sales\' manager is reminded, beside Coliseum\'s');
  eq(rows(db).map(r => [r.store, r.recipients]), [['BL1', 2], ['LIVE', 1]],
    'Live Sales goes to its team, once; Coliseum\'s goes to its own managers, never to a Live-only account with BL1 in its legacy column');
  ok(!t.pushed.includes('u-livex'), 'a Live grant at executive is never reminded');
  ok(!t.pushed.includes('u-su'), 'the FW2 pick is not reminded about Live Sales');
  const { db: db7, env: env7 } = env0({ reminders: ON });
  db7.prepare("INSERT INTO businesses (id,name,unit_noun,source,active) VALUES ('live','Live Sales','store','whatnot',1)").run();
  for (const st of ['BL1', 'BL4', 'BL14', 'BL16', 'FW2']) sub(db7, st, '2026-12-07');
  eq((await tick(env7, '2026-12-07T15:00:00.000Z')).pushed, [], 'Dec 7, before Live Sales\' first count: nothing is owed by it');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
