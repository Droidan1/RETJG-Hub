// Problem Reports (Brian, 2026-12-07; plan docs/plans/problem-reports.md). The page sends what went wrong
// (a crash, a failed server call, a print failure, or the user's own "Report a problem" note) to
// POST ?action=problem-report; the superuser reads them through GET ?action=problem-reports; a daily cron
// deletes anything over 30 days. Drives the real worker.fetch / worker.scheduled with a pinned clock.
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
const { db, env } = makeEnv(repo);
await section('migration-103 creates the table', () => {
  const sql = fs.readFileSync(path.join(repo, 'migration-103.sql'), 'utf8');
  db.exec(sql);
  db.exec(sql);   // IF NOT EXISTS: running it twice is harmless
  applyMigrationAlters(db, repo);
  ok(!/REFERENCES\s+users/i.test(sql), 'no foreign key to users (a users rebuild would cascade-delete reports)');
});

// An associate is a staff user with a PIN (getAuthUser marks them is_associate). An E-Commerce-only admin proves the
// report action is not behind the Bargain Lane business gate.
db.prepare("UPDATE users SET pin_hash = 'pin', name = 'Lead Associate' WHERE id = 'u-staff'").run();
db.prepare("UPDATE users SET name = 'Store Manager' WHERE id = 'u-mgr1'").run();
{
  const exp = new Date(Date.now() + 864e5 * 400).toISOString();
  db.prepare("INSERT INTO users (id,email,role,stores,status,created_at) VALUES ('u-ecom','ecom@retjg.com','admin',NULL,'active','2026-01-01')").run();
  db.prepare("INSERT INTO user_grants (user_id,business_id,role,units) VALUES ('u-ecom','ecom','admin',NULL)").run();
  db.prepare('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)').run('sess-u-ecom', 'u-ecom', exp, exp);
  for (const u of ['u-su', 'u-admin', 'u-mgr1', 'u-mgr2', 'u-exec', 'u-staff']) db.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = ?').run(exp, u);
}

// ── The clock: Monday 2026-12-07, 2:00 PM Eastern. ──────────────────────────
const RealNow = Date.now;
let NOW = Date.parse('2026-12-07T19:00:00Z');
Date.now = () => NOW;
const iso = ms => new Date(ms).toISOString();
const H = 3600e3, D = 864e5;

const call = async (url, opts) => {
  const r = await worker.fetch(req(url, opts), env, ctx);
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch (e) {}
  return { status: r.status, body, text };
};
const post = (user, body, extra = {}) => call('/?action=problem-report', { user, method: 'POST', body, ...extra });
const list = (user, q = 'range=7d', extra = {}) => call('/?action=problem-reports&' + q, { user, ...extra });
const rows = () => db.prepare('SELECT * FROM problem_reports ORDER BY id').all();
const count = () => db.prepare('SELECT COUNT(*) AS n FROM problem_reports').get().n;
const R = (extra = {}) => ({
  kind: 'error', page: 'sign-studio', message: 'TypeError: model is undefined', appVersion: 'dashboard-cache-v345',
  device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', screen: '390x844', window: '390x664', standalone: true, online: true, theme: 'dark' },
  steps: [{ t: NOW - 5000, m: 'page sign-studio' }, { t: NOW - 1000, m: 'site-analytics → 200, 340 ms' }], count: 1, ...extra,
});

await section('a manager\'s report is stored, with who and when taken from the session and the clock', async () => {
  const r = await post('u-mgr1', R({ user_id: 'u-su', userId: 'u-su', role: 'superuser', at: '2020-01-01T00:00:00Z' }));
  eq([r.status, r.body && r.body.ok], [200, true], 'POST answers ok');
  const x = rows().at(-1);
  eq([x.user_id, x.role, x.at], ['u-mgr1', 'manager', iso(NOW)], 'user, role and time come from the session and the clock, never the body');
  eq([x.kind, x.page, x.message, x.app_version, x.count], ['error', 'sign-studio', 'TypeError: model is undefined', 'dashboard-cache-v345', 1], 'fields stored');
  eq(JSON.parse(x.steps).map(s => s.m), ['page sign-studio', 'site-analytics → 200, 340 ms'], 'steps stored in order');
  eq(JSON.parse(x.device).screen, '390x844', 'device stored');
  eq(x.note, null, 'an automatic report carries no note');
});

await section('an associate and an E-Commerce-only admin can report too', async () => {
  const a = await post('u-staff', R({ kind: 'user', note: 'Print button does nothing' }));
  eq(a.status, 200, 'an associate is not stopped by the financial gate');
  eq([rows().at(-1).role, rows().at(-1).note], ['associate', 'Print button does nothing'], 'stored as an associate, with the note');
  const e = await post('u-ecom', R());
  eq(e.status, 200, 'not behind the Bargain Lane business gate');
});

await section('refused, and nothing stored', async () => {
  const before = count();
  // Phase 2 takes signed-out reports (test-problem-reports-2.mjs); with no Hub Origin, as here, it refuses them.
  eq((await post(null, R())).status, 403, 'signed out, from no Hub page (no Origin) → 403');
  eq((await post(null, R(), { secret: env.SNAPSHOT_SECRET })).status, 403, 'the snapshot secret alone is not a person → 403');
  eq((await post('u-mgr1', R({ kind: 'sabotage' }))).status, 400, 'an unknown kind → 400');
  eq((await post('u-mgr1', R({ note: 'x'.repeat(40000) }))).status, 413, 'a body over 32 KB → 413');
  eq((await post('u-mgr1', 'not an object')).status, 400, 'not an object → 400');
  eq((await call('/?action=problem-report', { user: 'u-mgr1' })).status, 405, 'GET on the write action → 405');
  eq(count(), before, 'none of those stored anything');
});

await section('every field is cut to its limit', async () => {
  // Under the 32 KB body limit (that refusal has its own check above), over every field's own limit.
  const steps = Array.from({ length: 80 }, (_, i) => ({ t: NOW - (80 - i) * 1000, m: `step ${i} ` + 'y'.repeat(150) }));
  const r = await post('u-mgr2', R({ kind: 'user', page: 'p'.repeat(200), message: 'm'.repeat(500), note: 'n'.repeat(3000),
    appVersion: 'v'.repeat(100), steps, count: 99999, device: { ua: 'u'.repeat(900), extra: 'z'.repeat(2000) } }));
  eq(r.status, 200, 'stored');
  const x = rows().at(-1);
  eq([x.page.length, x.message.length, x.note.length, x.app_version.length, x.count], [60, 200, 1000, 40, 1000], 'page 60, message 200, note 1,000, version 40, count ≤ 1,000');
  const s = JSON.parse(x.steps);
  eq([s.length, s[0].m.startsWith('step 0 '), s.every(z => z.m.length <= 120)], [80, true, true], 'the last 80 steps (Phase 2; 50 before), each ≤ 120 characters');
  const d = JSON.parse(x.device);
  ok(!('extra' in d) && d.ua.length <= 300, 'device keeps only known keys, user agent ≤ 300');
  const n = await post('u-mgr2', R({ kind: 'error', note: 'sneaked in' }));
  eq([n.status, rows().at(-1).note], [200, null], 'a note is kept only on a user report');
});

await section('a step time that could not be real is dropped (it would break the Admin list)', async () => {
  const r = await post('u-mgr2', R({ steps: [{ t: 9e15, m: 'far future' }, { t: -5, m: 'negative' }, { t: 'soon', m: 'text' }, { t: NOW - 1000, m: 'real' }] }));
  eq(r.status, 200, 'stored');
  eq(JSON.parse(rows().at(-1).steps).map(x => x.t), [null, null, null, NOW - 1000], 'only the real time is kept');
});

await section('both actions are named in the gate lists', () => {
  const src = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
  const block = name => { const i = src.indexOf(`const ${name} = new Set([`); return i < 0 ? '' : src.slice(i, src.indexOf(']);', i)); };
  ok(/'problem-report'/.test(block('NON_FINANCIAL_ACTIONS')), 'problem-report is in NON_FINANCIAL_ACTIONS (associates can report)');
  ok(!/'problem-reports'/.test(block('NON_FINANCIAL_ACTIONS')), 'problem-reports (the list) is not');
  const agn = block('BUSINESS_AGNOSTIC_ACTIONS');
  ok(/"problem-report"/.test(agn) && /"problem-reports"/.test(agn), 'both are in BUSINESS_AGNOSTIC_ACTIONS');
});

await section('at most 30 reports per person per hour', async () => {
  db.prepare("DELETE FROM problem_reports WHERE user_id = 'u-exec'").run();
  // One from 61 minutes ago does not count against the hour.
  db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count) VALUES (?,?,?,?,?,?,1)").run(iso(NOW - 61 * 60e3), 'error', 'u-exec', 'executive', 'x', 'old');
  let last;
  for (let i = 0; i < 30; i++) last = await post('u-exec', R({ message: 'boom ' + i }));
  eq(last.status, 200, 'the 30th in an hour is stored');
  const over = await post('u-exec', R({ message: 'boom 31' }));
  eq([over.status, over.body && over.body.code], [429, 'TOO_MANY'], 'the 31st → 429 TOO_MANY');
  eq(db.prepare("SELECT COUNT(*) AS n FROM problem_reports WHERE user_id = 'u-exec' AND at > ?").get(iso(NOW - H)).n, 30, 'and is not stored');
});

await section('only a signed-in superuser can read them', async () => {
  for (const u of ['u-admin', 'u-mgr1', 'u-exec', 'u-staff', 'u-ecom']) eq((await list(u)).status, 403, `${u} → 403`);
  eq((await list(null, 'range=7d', { secret: env.SNAPSHOT_SECRET })).status, 403, 'the snapshot secret → 403');
  eq((await list(null)).status, 401, 'signed out → 401');
  const r = await list('u-su');
  eq(r.status, 200, 'the superuser → 200');
});

await section('the list: newest first, names joined, filters, ranges', async () => {
  db.prepare('DELETE FROM problem_reports').run();
  const ins = db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,note,app_version,device,steps,count) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  ins.run(iso(NOW - 2 * H), 'error', 'u-mgr1', 'manager', 'sign-studio', 'TypeError', null, 'dashboard-cache-v345', '{"screen":"390x844"}', '[{"t":1,"m":"page sign-studio"}]', 2);
  ins.run(iso(NOW - 1 * H), 'user', 'u-staff', 'associate', 'bin-dump', 'Report a problem', "can't scroll", 'dashboard-cache-v340', '{}', '[]', 1);
  ins.run(iso(NOW - 2 * D), 'server', 'u-mgr2', 'manager', 'dashboard', 'site-analytics → 500', null, 'dashboard-cache-v345', '{}', '[]', 1);
  ins.run(iso(NOW - 3 * D), 'print', 'u-gone', 'manager', 'price-scan', 'No printer found', null, 'dashboard-cache-v345', '{}', '[]', 1);
  ins.run(iso(NOW - 10 * D), 'error', 'u-mgr1', 'manager', 'dashboard', 'old one', null, 'dashboard-cache-v330', '{}', '[]', 1);

  const r = await list('u-su', 'range=7d');
  eq(r.body.reports.map(x => x.message), ['Report a problem', 'TypeError', 'site-analytics → 500', 'No printer found'], '7 days, newest first');
  const t = r.body.reports[1];
  eq([t.email, t.name, t.role, t.count, t.appVersion, t.device.screen, t.steps[0].m], ['howardbrian260@gmail.com', 'Store Manager', 'manager', 2, 'dashboard-cache-v345', '390x844', 'page sign-studio'], 'a report carries the person, device and steps');
  eq([r.body.reports[0].note, r.body.reports[0].role], ["can't scroll", 'associate'], 'the note and role');
  const gone = r.body.reports[3];
  eq([gone.userId, gone.email], ['u-gone', null], "a deleted person's report is still listed");
  eq((await list('u-su', 'range=24h')).body.reports.length, 2, '24 hours');
  eq((await list('u-su', 'range=30d')).body.reports.length, 5, '30 days');
  eq((await list('u-su', 'range=7d&kind=user')).body.reports.map(x => x.kind), ['user'], 'kind filter');
  eq((await list('u-su', 'range=30d&user=u-mgr1')).body.reports.map(x => x.message), ['TypeError', 'old one'], 'person filter');
  eq((await list('u-su', 'range=forever')).status, 400, 'an unknown range → 400');
  ok(Array.isArray(r.body.people) && r.body.people.some(p => p.userId === 'u-staff' && p.email === 'lead@bargainlane.com'), 'people for the filter');
});

await section('the daily cron deletes reports older than 30 days, and keeps the rest', async () => {
  db.prepare('DELETE FROM problem_reports').run();
  const ins = db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count) VALUES (?,?,?,?,?,?,1)");
  ins.run(iso(NOW - 31 * D), 'error', 'u-mgr1', 'manager', 'x', '31 days old');
  ins.run(iso(NOW - 29 * D), 'error', 'u-mgr1', 'manager', 'x', '29 days old');
  ins.run(iso(NOW - 1 * H), 'error', 'u-mgr1', 'manager', 'x', 'an hour old');
  const waits = [];
  const c2 = { waitUntil: p => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException: () => {} };
  await worker.scheduled({ cron: '30 10 * * *', scheduledTime: NOW }, env, c2);
  await Promise.all(waits);
  eq(rows().map(x => x.message), ['29 days old', 'an hour old'], 'the 31-day-old report is gone; the others stay');
});

await section('wrangler.toml keeps Workers Logs on, and the 10:30 cron, for prod and staging', () => {
  const toml = fs.readFileSync(path.join(repo, 'wrangler.toml'), 'utf8');
  ok(/^\[observability\]\s*\nenabled\s*=\s*true/m.test(toml), 'prod: [observability] enabled = true');
  ok(/^\[env\.staging\.observability\]\s*\nenabled\s*=\s*true/m.test(toml), 'staging: [env.staging.observability] enabled = true');
  ok(!/head_sampling_rate\s*=\s*0\./.test(toml), 'no head sampling below 1 (it would drop errors too)');
  const crons = [...toml.matchAll(/^crons\s*=\s*\[([^\]]*)\]/gm)].map(m => m[1]);
  ok(crons.length >= 2 && crons.every(c => c.includes('"30 10 * * *"')), 'both prod and staging run the 30 10 cron the purge rides');
});

await section('the page reports the version the service worker installs', () => {
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8'), sw = fs.readFileSync(path.join(repo, 'sw.js'), 'utf8');
  const hub = (html.match(/HUB_VERSION = '([^']+)'/) || [])[1], cache = (sw.match(/const CACHE_NAME = '([^']+)'/) || [])[1];
  ok(hub && hub === cache, `index.html HUB_VERSION (${hub}) == sw.js CACHE_NAME (${cache}): bump both together`);
});

Date.now = RealNow;
console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
