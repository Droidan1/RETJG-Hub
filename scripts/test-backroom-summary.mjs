// Backroom Inventory, Phase 3a PR 2 — the weekly summary email, driven through the REAL worker.fetch and the
// REAL worker.scheduled minute cron on real sqlite, with Resend faked at fetch.
//
// docs/plans/backroom-inventory.md, "PR 2 — API contract". Sends once per count: as soon as every expected
// location is in, or at the fallback time the day after the deadline, naming who is missing; to the people
// a superuser saved; one Resend call each. "No count" is never 0 and never in a total.
process.removeAllListeners('warning');   // node:sqlite is experimental in this Node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
// Resend, faked. FAIL_TO makes one address refused, as a suppressed recipient is.
const mail = [];
let FAIL_TO = null;
globalThis.fetch = async (url, opts = {}) => {
  if (String(url) === 'https://api.resend.com/emails') {
    const body = JSON.parse(opts.body);
    const key = (opts.headers || {})['Idempotency-Key'];
    if (FAIL_TO && body.to.includes(FAIL_TO)) return new Response(JSON.stringify({ message: 'suppressed' }), { status: 422 });
    mail.push({ ...body, key });
    return new Response(JSON.stringify({ id: 'msg-' + mail.length }), { status: 200 });
  }
  return new Response('{}', { status: 500 });
};
const worker = await loadWorker(repo);
const SRC = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
const M097 = fs.readFileSync(path.join(repo, 'migration-097.sql'), 'utf8');
const M098 = fs.readFileSync(path.join(repo, 'migration-098.sql'), 'utf8');
const M100 = fs.readFileSync(path.join(repo, 'migration-100.sql'), 'utf8');
const STORES4 = ['BL1', 'BL4', 'BL14', 'BL16'];

// Three weeks of history for the four stores; South Bend switched off from Nov 30; FW2 starts Dec 7.
function env0({ m100 = true, weeks = true, recipients = ['u-su', 'u-james'] } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(M097); db.exec(M098); if (m100) db.exec(M100); applyMigrationAlters(db, repo);
  env.RESEND_API_KEY = 'test-key';
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  const user = (id, email, role, status = 'active') => {
    db.prepare(`INSERT INTO users (id, email, role, stores, status, created_at, name) VALUES (?,?,?,?,?,?,?)`).run(id, email, role, null, status, '2026-01-01', id.slice(2));
    db.prepare('INSERT INTO user_grants (user_id, business_id, role, units) VALUES (?,?,?,?)').run(id, 'bl', role, null);
    db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,?)').run('sess-' + id, id, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  };
  user('u-james', 'james@example.com', 'executive');
  user('u-gone', 'gone@example.com', 'manager', 'suspended');
  for (const due of ['2026-11-16', '2026-11-23', '2026-11-30']) for (const st of STORES4) sub(db, st, due, { 1: 5, 12: 10 });
  const off = { BL2: [{ from: '2026-11-30', to: null }] };
  db.prepare(`UPDATE page_settings SET json = json_set(json, '$.stores_off', json(?), '$.photo_required', json('false'), '$.summary_recipients', json(?)) WHERE page = 'backroom'`)
    .run(JSON.stringify(off), JSON.stringify(recipients));
  if (weeks) for (const [sat, wk] of [['2026-11-14', 46], ['2026-11-21', 47], ['2026-11-28', 48], ['2026-12-05', 49], ['2027-03-13', 11]]) {
    db.prepare('INSERT INTO daily_sales (store, date, week) VALUES (?,?,?)').run('BL1', sat, wk);
  }
  return { db, env };
}
function sub(db, st, due, counts) {
  db.prepare(`INSERT INTO backroom_submissions (store, due_date, submitted_by, submitted_label, submitted_role, submitted_at, late)
              VALUES (?,?,?,?,?,?,0)`).run(st, due, 'u-x', 'Someone', 'manager', '2026-12-01T00:00:00.000Z');
  for (const [cat, n] of Object.entries(counts)) db.prepare('INSERT INTO backroom_counts (store, due_date, category_id, pallets) VALUES (?,?,?,?)').run(st, due, Number(cat), n);
}
async function call(env, user, action, { method = 'GET', query = '', body } = {}) {
  const res = await worker.fetch(req(`/?action=${action}${query}`, { user, method, body }), env, { waitUntil: () => {}, passThroughOnException: () => {} });
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
}
// One run of the real minute cron at one instant. Returns the mail it sent and what it logged.
async function tick(env, iso) {
  NOW = iso;
  const before = mail.length, waits = [], errs = [];
  const realLog = console.log, realErr = console.error;
  console.log = () => {}; console.error = (...a) => errs.push(a.join(' '));
  try {
    await worker.scheduled({ cron: '* * * * *', scheduledTime: RealDate.parse(iso) }, env,
      { waitUntil: p => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException: () => {} });
    await Promise.all(waits);
  } finally { console.log = realLog; console.error = realErr; }
  return { sent: mail.slice(before), errs };
}
const sends = (db) => db.prepare('SELECT * FROM backroom_summary_sends ORDER BY id').all();
const settings = (db) => JSON.parse(db.prepare("SELECT json FROM page_settings WHERE page = 'backroom'").get().json);

// ── Wiring and the migration ──────────────────────────────────────────────────
for (const a of ['backroom-summary', 'backroom-summary-settings', 'backroom-summary-preview', 'backroom-summary-send']) {
  ok(new RegExp(`\\["${a}", "bl"\\]`).test(SRC), `${a} is classified Bargain Lane`);
  ok(!new RegExp(`\\["${a}",\\s+\\["backroom"`).test(SRC), `${a} is not a page action (no associate grant reaches it)`);
}
ok(/event\.cron === "\* \* \* \* \*"[\s\S]{0,1500}processBackroomSummary\(env/.test(SRC), 'the minute cron runs the summary check');
ok(!/\bALTER\s+TABLE\b|\bDROP\s+TABLE\b/i.test(M100.replace(/--[^\n]*/g, '')), 'migration-100 only adds');
{
  const { db } = env0();
  db.exec(M100);
  db.prepare("INSERT INTO backroom_summary_sends (due_date, kind, reason, claimed_at) VALUES ('2026-12-07','auto','all_in','x')").run();
  let dup = false;
  try { db.prepare("INSERT INTO backroom_summary_sends (due_date, kind, reason, claimed_at) VALUES ('2026-12-07','auto','fallback','y')").run(); } catch (_) { dup = true; }
  ok(dup, 'migration-100 runs twice, and its index allows ONE automatic send per count');
  db.prepare("INSERT INTO backroom_summary_sends (due_date, kind, reason, claimed_at) VALUES ('2026-12-07','manual','manual','z')").run();
  eq(sends(db).length, 2, 'manual sends are not limited');
}

// ── Before migration-100 ──────────────────────────────────────────────────────
{
  const { db, env } = env0({ m100: false });
  const r = await call(env, 'u-su', 'backroom-summary');
  eq([r.status, r.json.code], [503, 'NOT_MIGRATED'], 'the summary actions say it is not set up');
  for (const st of STORES4) sub(db, st, '2026-12-07', { 1: 1 });
  sub(db, 'FW2', '2026-12-07', { 1: 1 });
  const t = await tick(env, '2026-12-07T20:00:00.000Z');
  eq(t.sent.length, 0, 'and the cron sends nothing, quietly');
  eq((await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' })).status, 200, 'the count page is untouched');
}

// ── Who may manage it ─────────────────────────────────────────────────────────
{
  const { env } = env0();
  NOW = '2026-12-04T15:00:00.000Z';
  for (const u of ['u-admin', 'u-mgr1', 'u-james']) {
    for (const [a, m] of [['backroom-summary', 'GET'], ['backroom-summary-settings', 'POST'], ['backroom-summary-preview', 'GET'], ['backroom-summary-send', 'POST']]) {
      const r = await call(env, u, a, { method: m, body: m === 'POST' ? { recipients: ['u-su'], fallbackTime: '08:00' } : undefined });
      eq([r.status, r.json.code], [403, 'SUPERUSER_ONLY'], `${u}: ${a} is superuser only`);
    }
  }
}

// ── Settings ──────────────────────────────────────────────────────────────────
{
  const { db, env } = env0({ recipients: [] });
  NOW = '2026-12-04T15:00:00.000Z';
  for (const [body, why] of [
    [{ recipients: 'u-su', fallbackTime: '08:00' }, 'recipients not a list'],
    [{ recipients: ['u-nobody'], fallbackTime: '08:00' }, 'an unknown id'],
    [{ recipients: ['u-gone'], fallbackTime: '08:00' }, 'a suspended person'],
    [{ recipients: ['u-su'], fallbackTime: '8am' }, 'a time that is not HH:MM'],
    [{ recipients: ['u-su'], fallbackTime: '24:00' }, 'a time past midnight'],
  ]) {
    const r = await call(env, 'u-su', 'backroom-summary-settings', { method: 'POST', body });
    eq(r.status, 400, `refused: ${why}`);
  }
  const r = await call(env, 'u-su', 'backroom-summary-settings', { method: 'POST', body: { recipients: ['u-su', 'u-james', 'u-su'], fallbackTime: '09:15' } });
  eq([r.status, r.json.recipients], [200, ['u-su', 'u-james']], 'saved, once each');
  const st = settings(db);
  eq([st.summary_recipients, st.summary_fallback_time, st.stores_off, st.due_dow], [['u-su', 'u-james'], '09:15', { BL2: [{ from: '2026-11-30', to: null }] }, 1],
    'stored in one json_set; the location switches and due day ride along');
  const g = await call(env, 'u-su', 'backroom-summary');
  ok(g.json.people.some(p => p.id === 'u-james') && !g.json.people.some(p => p.id === 'u-gone'), 'the picker lists active people with an email, not a suspended one');
  eq([g.json.recipients, g.json.fallbackTime, g.json.due], [['u-su', 'u-james'], '09:15', '2026-11-30'], 'and reads back the settings and the count in play');
}

// ── All in: sends once, as soon as the last location counts ───────────────────
{
  const { db, env } = env0();
  db.prepare("UPDATE backroom_categories SET name = '<b>Food</b> & Bev' WHERE id = 1").run();
  let t = await tick(env, '2026-12-05T15:00:00.000Z');
  eq([t.sent.length, sends(db).length], [0, 0], 'Saturday: Nov 30 is past its fallback window, so saving recipients late fires nothing stale');
  for (const st of ['BL1', 'BL4', 'BL14']) sub(db, st, '2026-12-07', { 1: 6, 12: 11 });
  sub(db, 'FW2', '2026-12-07', { 1: 40, 12: 3 });
  t = await tick(env, '2026-12-07T17:00:00.000Z');
  eq(t.sent.length, 0, 'Monday noon, Indy East not in yet: nothing');
  sub(db, 'BL16', '2026-12-07', { 1: 2 });
  t = await tick(env, '2026-12-07T17:01:00.000Z');
  eq(t.sent.map(m => m.to[0]).sort(), ['bhoward@bargainlane.com', 'james@example.com'], 'the last count in: one email to each saved person');
  eq(t.sent[0].subject, 'Weekly Backroom Inventory Summary — Wk49', 'subject: the fiscal week that ended Saturday Dec 5');
  eq(new Set(t.sent.map(m => m.key)).size, 2, 'each recipient has its own idempotency key');
  ok(t.sent.every(m => /^backroom-summary:2026-12-07:\d+:u-/.test(m.key)), 'keyed by count, send and person');
  const row = sends(db)[0];
  eq([row.kind, row.reason, row.recipients, row.sent, row.failed, row.missing], ['auto', 'all_in', 2, 2, 0, '[]'], 'logged as the automatic all-in send');
  const html = t.sent[0].html;
  ok(/&lt;b&gt;Food&lt;\/b&gt; &amp; Bev/.test(html) && !/<b>Food<\/b>/.test(html), 'an admin-edited category name is escaped');
  for (const h of ['Wk46', 'Wk47', 'Wk48', 'Wk49', '>FW2<', '>Coliseum<', '>Indy East<']) ok(html.includes(h), `the email shows ${h}`);
  ok(!html.includes('South Bend'), 'South Bend, switched off with no counts in these weeks, is not in it');
  ok(!html.includes('Not counted'), 'everyone counted: no missing note');
  ok(/Total pallets last week<\/td>(<td[^>]*>15<\/td>){3}<td[^>]*>15<\/td><td[^>]*><span[^>]*>no count<\/span><\/td><td[^>]*>60<\/td>/.test(html),
    'last week: each store\'s 15, FW2 "no count", and the like-for-like 60');
  ok(/Change in pallets<\/td>(<td[^>]*>\+2<\/td>){3}<td[^>]*>−13<\/td><td[^>]*>—<\/td><td[^>]*>−7<\/td>/.test(html),
    'change: +2 ×3, Indy East −13, FW2 "—", total −7');
  ok(html.includes('* The total') , 'the trend\'s total change is marked like-for-like');
  ok(/All locations: <b>96 pallets<\/b> \(−11\.7% from prior week, comparing only the locations that counted both weeks\)/.test(html),
    'headline: every location counted (96), the change like-for-like on the four stores that counted both weeks (53 vs 60)');
  t = await tick(env, '2026-12-07T17:02:00.000Z');
  eq([t.sent.length, sends(db).length], [0, 1], 'the next minute sends nothing more');
  t = await tick(env, '2026-12-08T13:00:00.000Z');
  eq(t.sent.length, 0, 'nor does the fallback time');
}

// ── The fallback: Tuesday 8:00 AM ET, naming who is missing ───────────────────
{
  const { db, env } = env0();
  sub(db, 'BL1', '2026-12-07', { 1: 6, 12: 11 });
  let t = await tick(env, '2026-12-08T12:59:00.000Z');
  eq(t.sent.length, 0, 'Tuesday 7:59 AM ET: still waiting');
  t = await tick(env, '2026-12-08T13:00:00.000Z');
  eq(t.sent.length, 2, 'Tuesday 8:00 AM ET: sent anyway');
  const html = t.sent[0].html;
  ok(/Not counted:<\/strong> Dupont, Battle Creek, Indy East, FW2 had not submitted/.test(html), 'naming every location that had not counted');
  ok(/All locations: <b>17 pallets<\/b> \(\+13\.3% from prior week\)/.test(html), 'no count is left out of the total, never counted as 0');
  ok((html.match(/no count/g) || []).length >= 3, 'and shows as "no count"');
  eq([sends(db)[0].reason, JSON.parse(sends(db)[0].missing)], ['fallback', ['BL4', 'BL14', 'BL16', 'FW2']], 'logged as the fallback send, with who was missing');
}
{
  const { db, env } = env0();
  db.prepare(`UPDATE page_settings SET json = json_set(json, '$.summary_fallback_time', '10:30') WHERE page = 'backroom'`).run();
  sub(db, 'BL1', '2026-12-07', { 1: 1 });
  eq((await tick(env, '2026-12-08T15:29:00.000Z')).sent.length, 0, 'a fallback of 10:30: not at 10:29 ET');
  eq((await tick(env, '2026-12-08T15:30:00.000Z')).sent.length, 2, 'at 10:30 ET');
}
{
  const { db, env } = env0();
  sub(db, 'BL1', '2026-12-07', { 1: 1 });
  eq((await tick(env, '2026-12-09T01:01:00.000Z')).sent.length, 0, 'more than 12 hours past the fallback with nothing sent: too late for the automatic send');
  eq(sends(db).length, 0, 'and nothing is claimed');
}

// ── Recipients ────────────────────────────────────────────────────────────────
{
  const { db, env } = env0({ recipients: [] });
  for (const st of [...STORES4, 'FW2']) sub(db, st, '2026-12-07', { 1: 1 });
  let t = await tick(env, '2026-12-07T18:00:00.000Z');
  eq([t.sent.length, sends(db).length], [0, 0], 'nobody saved: nothing sent, nothing claimed');
  db.prepare(`UPDATE page_settings SET json = json_set(json, '$.summary_recipients', json('["u-su","u-gone"]')) WHERE page = 'backroom'`).run();
  t = await tick(env, '2026-12-07T18:01:00.000Z');
  eq(t.sent.map(m => m.to[0]), ['bhoward@bargainlane.com'], 'once someone is saved, the next minute sends — and a suspended person on the list gets nothing');
}
{
  const { db, env } = env0();
  FAIL_TO = 'james@example.com';
  for (const st of [...STORES4, 'FW2']) sub(db, st, '2026-12-07', { 1: 1 });
  const t = await tick(env, '2026-12-07T18:00:00.000Z');
  FAIL_TO = null;
  eq(t.sent.map(m => m.to[0]), ['bhoward@bargainlane.com'], 'one refused address does not stop the others');
  const row = sends(db)[0];
  eq([row.sent, row.failed, JSON.parse(row.detail)['u-su']], [1, 1, 'ok'], 'logged: one sent, one failed');
  ok(t.errs.some(e => /cron_job_failed.*backroom-summary/.test(e)), 'and the failure raises the superusers\' job alert');
}

// ── Preview and Send now ──────────────────────────────────────────────────────
{
  const { db, env } = env0();
  NOW = '2026-12-07T17:00:00.000Z';
  sub(db, 'BL1', '2026-12-07', { 1: 1 });
  const mail0 = mail.length;
  let r = await call(env, 'u-su', 'backroom-summary-preview');
  eq([r.status, r.json.due, r.json.subject], [200, '2026-12-07', 'Weekly Backroom Inventory Summary — Wk49'], 'preview: the count in play');
  ok(/<html>/.test(r.json.html) && r.json.html.includes('Four-Week Pallet Trend'), 'with the email itself');
  eq([mail.length - mail0, sends(db).length], [0, 0], 'and nothing sent or logged');
  r = await call(env, 'u-su', 'backroom-summary-preview', { query: '&due=2026-11-30' });
  eq([r.json.due, r.json.subject], ['2026-11-30', 'Weekly Backroom Inventory Summary — Wk48'], 'any count can be previewed: Nov 30 is Wk48');
  r = await call(env, 'u-su', 'backroom-summary-preview', { query: '&due=2026-12-08' });
  eq(r.status, 400, 'not a due date: refused');
  const before = mail.length;
  r = await call(env, 'u-su', 'backroom-summary-send', { method: 'POST', body: {} });
  eq([r.status, r.json.sent, r.json.subject], [200, 2, 'Weekly Backroom Inventory Summary — Wk49'], 'Send now: to the saved list, no "(Updated)" the first time');
  eq(mail.length - before, 2, 'two emails');
  r = await call(env, 'u-su', 'backroom-summary-send', { method: 'POST', body: {} });
  eq([r.status, r.json.code], [409, 'TOO_SOON'], 'a double tap within the minute sends nothing');
  r = await call(env, 'u-su', 'backroom-summary-send', { method: 'POST', body: { due: '2026-12-08' } });
  eq(r.status, 400, 'Send now for a date that is not a due date: refused');
  NOW = '2026-12-07T17:01:30.000Z';
  r = await call(env, 'u-su', 'backroom-summary-send', { method: 'POST', body: {} });
  eq(r.json.subject, 'Weekly Backroom Inventory Summary — Wk49 (Updated)', 'a minute later, a second send says "(Updated)"');
  for (const st of ['BL4', 'BL14', 'BL16', 'FW2']) sub(db, st, '2026-12-07', { 1: 1 });
  const t = await tick(env, '2026-12-07T19:00:00.000Z');
  eq(t.sent[0] && t.sent[0].subject, 'Weekly Backroom Inventory Summary — Wk49 (Updated)', 'the automatic all-in send after a manual one also says "(Updated)"');
  eq(sends(db).map(x => x.kind), ['manual', 'manual', 'auto'], 'every send is logged');
  const g = await call(env, 'u-su', 'backroom-summary');
  eq([g.json.sent && g.json.sent.reason, g.json.sends.length, g.json.expected.every(x => x.counted)], ['all_in', 3, true], 'Setup reads the status');
}
{
  const { env } = env0({ recipients: [] });
  NOW = '2026-12-07T17:00:00.000Z';
  const r = await call(env, 'u-su', 'backroom-summary-send', { method: 'POST', body: {} });
  eq([r.status, r.json.code], [409, 'NO_RECIPIENTS'], 'Send now with nobody saved: refused');
}

// ── The week label without a budget calendar, and the spring clock change ─────
{
  const { db, env } = env0({ weeks: false });
  NOW = '2026-12-07T17:00:00.000Z';
  const r = await call(env, 'u-su', 'backroom-summary-preview');
  eq(r.json.subject, 'Weekly Backroom Inventory Summary — Week ending Sat, Dec 5', 'no stored fiscal week: a dated title, never a guessed number');
}
{
  const { db, env } = env0();
  for (const due of ['2027-03-08']) for (const st of STORES4) sub(db, st, due, { 1: 2 });
  sub(db, 'BL1', '2027-03-15', { 1: 3 });
  eq((await tick(env, '2027-03-16T11:59:00.000Z')).sent.length, 0, 'clocks went forward Mar 14: 7:59 AM EDT is 11:59 UTC — not yet');
  const t = await tick(env, '2027-03-16T12:00:00.000Z');
  eq([t.sent.length, t.sent[0] && t.sent[0].subject], [2, 'Weekly Backroom Inventory Summary — Wk11'], '8:00 AM EDT');
}

// ── Review findings (fresh-eyes review, 2026-12-04) ──────────────────────────
{
  // Two cron ticks at the same instant: one claim, one email per person.
  const { db, env } = env0();
  for (const st of [...STORES4, 'FW2']) sub(db, st, '2026-12-07', { 1: 1 });
  NOW = '2026-12-07T18:00:00.000Z';
  const before = mail.length, waits = [];
  const realLog = console.log, realErr = console.error; console.log = () => {}; console.error = () => {};
  const c = { waitUntil: p => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException: () => {} };
  await Promise.all([1, 2, 3].map(() => worker.scheduled({ cron: '* * * * *', scheduledTime: RealDate.parse(NOW) }, env, c)));
  await Promise.all(waits);
  console.log = realLog; console.error = realErr;
  eq([mail.length - before, sends(db).length], [2, 1], 'three overlapping minutes: one claim, two emails');
}
{
  // Staging never sends on its own, and says so when a superuser sends by hand.
  const { db, env } = env0();
  env.API_ORIGIN = 'https://api-staging.retjghub.com';
  for (const st of [...STORES4, 'FW2']) sub(db, st, '2026-12-07', { 1: 1 });
  eq((await tick(env, '2026-12-08T13:00:00.000Z')).sent.length, 0, 'staging: the cron sends nothing (it has live Resend credentials)');
  // A staging request comes in on the staging host (the session check reads it).
  const res = await worker.fetch(new Request('https://api-staging.retjghub.com/?action=backroom-summary-send', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'session_staging=sess-u-su' }, body: '{}' }), env, { waitUntil() {}, passThroughOnException() {} });
  const j = await res.json();
  if (j.subject === undefined) console.log('    debug staging:', res.status, JSON.stringify(j));
  eq(j.subject, '[STAGING] Weekly Backroom Inventory Summary — Wk49', 'a staging Send now is marked [STAGING]');
}
{
  // South Bend still switched on: the count is never all in, and the fallback names it.
  const { db, env } = env0();
  db.prepare(`UPDATE page_settings SET json = json_remove(json, '$.stores_off') WHERE page = 'backroom'`).run();
  for (const st of [...STORES4, 'FW2']) sub(db, st, '2026-12-07', { 1: 1 });
  eq((await tick(env, '2026-12-07T23:00:00.000Z')).sent.length, 0, 'South Bend on and not counted: no all-in send');
  // ... until an admin switches it off, which makes the count all in.
  NOW = '2026-12-07T23:30:00.000Z';
  const r = await call(env, 'u-admin', 'backroom-location', { method: 'POST', body: { store: 'BL2', on: false } });
  eq(r.status, 200, 'an admin switches South Bend off on Monday');
  const t = await tick(env, '2026-12-07T23:31:00.000Z');
  eq([t.sent.length, sends(db)[0] && sends(db)[0].reason], [2, 'all_in'], 'the next minute it goes as all in');
}
{
  const { db, env } = env0();
  db.prepare(`UPDATE page_settings SET json = json_remove(json, '$.stores_off') WHERE page = 'backroom'`).run();
  for (const st of [...STORES4, 'FW2']) sub(db, st, '2026-12-07', { 1: 1 });
  const t = await tick(env, '2026-12-08T13:00:00.000Z');
  ok(t.sent[0] && /Not counted:<\/strong> South Bend had not submitted/.test(t.sent[0].html), 'left on, it is named at the fallback');
}
{
  // Nobody counted at all: never "0 pallets".
  const { db, env } = env0();
  const t = await tick(env, '2026-12-08T13:00:00.000Z');
  const html = t.sent[0] ? t.sent[0].html : '';
  ok(html.includes('No location had counted.') && !/All locations: <b>0 pallets/.test(html), 'a fallback with no counts says so, not "0 pallets"');
  ok(/Total pallets<\/td><td[^>]*>60<\/td><td[^>]*>60<\/td><td[^>]*>60<\/td><td[^>]*>—<\/td>/.test(html), 'and its week totals "—", never 0');
}
{
  // Weeks before the stores' first count are "—", not "no count".
  const { db, env } = env0();
  NOW = '2026-12-07T17:00:00.000Z';
  const r = await call(env, 'u-su', 'backroom-summary-preview', { query: '&due=2026-11-16' });
  const trendPart = r.json.html.split('Current Category Detail')[0];
  eq((trendPart.match(/<span[^>]*>no count<\/span>/g) || []).length, 1, 'previewing the first week: only South Bend\'s Nov 16 (expected, not counted) is "no count"; the weeks before the start read "—"');
}
{
  // The week label: per-store rows, REAL or text, and one stray override.
  const { db, env } = env0({ weeks: false });
  NOW = '2026-12-07T17:00:00.000Z';
  for (const [st, wk] of [['BL1', '49.0'], ['BL4', 49], ['BL14', 'Wk 49 (override)'], ['BL16', 49]]) db.prepare('INSERT INTO daily_sales (store, date, week) VALUES (?,?,?)').run(st, '2026-12-05', wk);
  const r = await call(env, 'u-su', 'backroom-summary-preview');
  eq(r.json.subject, 'Weekly Backroom Inventory Summary — Wk49', 'the label most stores carry wins; "49.0" and 49 are both Wk49');
}
{
  // Someone moved out of Bargain Lane stops getting it, even if nobody unticked them.
  const { db, env } = env0();
  db.prepare(`INSERT INTO users (id, email, role, stores, status, created_at, name) VALUES ('u-left','left@example.com','manager',NULL,'active','2026-01-01','left')`).run();
  db.prepare("INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-left','ecom','manager',NULL)").run();
  NOW = '2026-12-07T17:00:00.000Z';
  let r = await call(env, 'u-su', 'backroom-summary-settings', { method: 'POST', body: { recipients: ['u-su', 'u-left'], fallbackTime: '08:00' } });
  eq([r.status, r.json.code], [400, 'BAD_RECIPIENT'], 'someone without Bargain Lane cannot be picked');
  r = await call(env, 'u-su', 'backroom-summary');
  ok(!r.json.people.some(p => p.id === 'u-left'), 'nor are they offered');
  db.prepare(`UPDATE page_settings SET json = json_set(json, '$.summary_recipients', json('["u-su","u-left"]')) WHERE page = 'backroom'`).run();
  for (const st of [...STORES4, 'FW2']) sub(db, st, '2026-12-07', { 1: 1 });
  const t = await tick(env, '2026-12-07T18:00:00.000Z');
  eq(t.sent.map(m => m.to[0]), ['bhoward@bargainlane.com'], 'and if they are still on the list, the send skips them');
}
{
  // Send now that reaches nobody is not a success.
  const { db, env } = env0({ recipients: ['u-james'] });
  FAIL_TO = 'james@example.com';
  NOW = '2026-12-07T17:00:00.000Z';
  const r = await call(env, 'u-su', 'backroom-summary-send', { method: 'POST', body: {} });
  FAIL_TO = null;
  eq([r.status, r.json.ok, r.json.code, r.json.sent, r.json.failed], [502, false, 'NOT_SENT', 0, 1], 'every recipient refused: 502, not "ok"');
}
{
  // A job that keeps throwing alerts the superusers once an hour, not every minute.
  const { db, env } = env0();
  db.exec('DROP TABLE backroom_submissions');
  const a = await tick(env, '2026-12-07T18:00:00.000Z');
  const b = await tick(env, '2026-12-07T18:01:00.000Z');
  eq([a.errs.filter(e => /cron_job_failed.*backroom-summary/.test(e)).length, b.errs.filter(e => /cron_job_failed.*backroom-summary/.test(e)).length], [1, 0],
    'the first throw alerts; the next minute only logs');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
