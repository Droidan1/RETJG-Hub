// Problem Reports, Phase 2 (Brian, 2026-12-08; plan docs/plans/problem-reports-phase-2.md): signed-out reports,
// a push for each new kind of problem and each signed-in Report a problem, 80 steps, the purge of old kinds.
// Drives the real worker.fetch / worker.scheduled with a pinned clock. Pushes use REAL VAPID keys and a fake push
// service (test-backroom-reminders.mjs's recipe), so the worker's own signing and encryption run as in production.
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
}

// ── The push service, faked; and the worker's own log lines, kept. ────────────
const pushes = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://push.example/')) { pushes.push({ sub: u.slice(21), encrypted: !!opts.body }); return new Response('', { status: 201 }); }
  throw new Error('outbound fetch blocked in harness: ' + u.slice(0, 80));
};
const logs = [];
const realLog = console.log;
console.log = (...a) => { logs.push(a.map(String).join(' ')); };
const pushLogs = () => logs.filter(l => l.includes('"problem_push"')).map(l => JSON.parse(l).problem_push);

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const vapid = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const device = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const P256DH = b64u(await webcrypto.subtle.exportKey('raw', device.publicKey));
const AUTH = b64u(webcrypto.getRandomValues(new Uint8Array(16)));

const worker = await loadWorker(repo);
function env0({ push = 'on', keys = true, m104 = true } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'migration-103.sql'), 'utf8'));
  if (m104) {
    // Statement by statement: its ALTER fails harmlessly once the harness has already added the column.
    for (const st of fs.readFileSync(path.join(repo, 'migration-104.sql'), 'utf8').replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean)) {
      try { db.exec(st); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
    }
  }
  applyMigrationAlters(db, repo);
  if (!m104) { try { db.exec('ALTER TABLE problem_reports DROP COLUMN push'); } catch (_) {} }
  if (keys) {
    env.VAPID_PUBLIC_KEY = 'set-below'; env.VAPID_PRIVATE_KEY = 'set-below'; env.VAPID_SUBJECT = 'mailto:test@example.com';
  } else { env.VAPID_PUBLIC_KEY = ''; env.VAPID_PRIVATE_KEY = ''; }
  if (push) env.PROBLEM_PUSH = push;
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  db.prepare("UPDATE users SET pin_hash = 'pin' WHERE id = 'u-staff'").run();
  db.prepare("INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES ('sub-su','u-su','https://push.example/sub-su',?,?,'2026-01-01')").run(P256DH, AUTH);
  // An expired session: a person whose sign-in ran out counts as signed out.
  db.prepare("INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES ('sess-old','u-mgr1','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z')").run();
  return { db, env };
}
const VAPID_PUBLIC = b64u(await webcrypto.subtle.exportKey('raw', vapid.publicKey));
const VAPID_PRIVATE = (await webcrypto.subtle.exportKey('jwk', vapid.privateKey)).d;
const withKeys = (e) => { if (e.env.VAPID_PUBLIC_KEY) { e.env.VAPID_PUBLIC_KEY = VAPID_PUBLIC; e.env.VAPID_PRIVATE_KEY = VAPID_PRIVATE; } return e; };

// ── The clock: Tuesday 2026-12-08, 2:00 PM Eastern. ─────────────────────────
const RealNow = Date.now;
let NOW = Date.parse('2026-12-08T19:00:00Z');
Date.now = () => NOW;
const iso = ms => new Date(ms).toISOString();
const H = 3600e3, D = 864e5;

// A ctx that keeps what the worker hands to waitUntil, so a test can wait for the push.
function ctx0() { const waits = []; return { waits, waitUntil: p => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException: () => {} }; }
async function call({ env }, { method = 'POST', body, session, origin = 'https://www.retjghub.com', type = 'application/json', ip = '203.0.113.7', secret, q = 'problem-report', length }) {
  const h = {};
  if (length) h['Content-Length'] = String(length);
  if (type) h['Content-Type'] = type;
  if (origin) h.Origin = origin;
  if (ip) h['CF-Connecting-IP'] = ip;
  if (session) h.Cookie = `session=${session}`;
  if (secret) h['X-Snapshot-Secret'] = secret;
  const c = ctx0();
  const r = await worker.fetch(new Request(`https://api.retjghub.com/?action=${q}`, {
    method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }), env, c);
  await Promise.all(c.waits);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: r.status, body: json };
}
const R = (extra = {}) => ({
  kind: 'error', page: 'sign-in', message: 'TypeError: model is undefined @ index.html:4512 in ssPrint', appVersion: 'dashboard-cache-v348',
  device: { ua: 'Mozilla/5.0 (iPhone)', screen: '390x844', window: '390x664', standalone: true, online: true, theme: 'dark' },
  steps: [{ t: NOW - 5000, m: 'page sign-in' }, { t: NOW - 1000, m: 'auth-login → 500, 340 ms' }], count: 1, ...extra,
});
const rows = (db) => db.prepare('SELECT * FROM problem_reports ORDER BY id').all();

// A rate limiter like Cloudflare's binding: says no once a key has had `limit` calls.
function limiter(limit) {
  const seen = new Map(), keys = [];
  return { keys, async limit({ key }) { keys.push(key); const n = (seen.get(key) || 0) + 1; seen.set(key, n); return { success: n <= limit }; } };
}

// ══ Signed out ═══════════════════════════════════════════════════════════════
await section('a signed-out report is stored, with no person', async () => {
  const e = withKeys(env0()); e.env.PROBLEM_SIGNED_OUT_LIMIT = limiter(5); pushes.length = 0;
  const r = await call(e, { body: R() });
  eq([r.status, r.body && r.body.ok], [200, true], 'POST with no session answers ok');
  const x = rows(e.db).at(-1);
  eq([x.user_id, x.role, x.kind, x.page], ['signed-out', null, 'error', 'sign-in'], 'stored as signed-out, no role');
  eq(e.env.PROBLEM_SIGNED_OUT_LIMIT.keys, ['203.0.113.7'], 'the rate limiter is asked with the address as its key');
  const old = await call(e, { body: R({ message: 'Error: after an expired session' }), session: 'sess-old' });
  eq([old.status, rows(e.db).at(-1).user_id], [200, 'signed-out'], 'an expired session counts as signed out');
  eq([pushes.length, rows(e.db).map(x => x.push)], [0, [null, null]], 'signed-out reports never push, and are never push candidates');
  const live = await call(e, { body: R({ message: 'Error: signed in' }), session: 'sess-u-mgr1' });
  eq([live.status, rows(e.db).at(-1).user_id, rows(e.db).at(-1).role], [200, 'u-mgr1', 'manager'], 'a live session still takes the signed-in path');
});

await section('signed out: only the Hub can send, and only these kinds and sizes', async () => {
  const e = withKeys(env0());
  const n0 = rows(e.db).length;
  eq((await call(e, { body: R(), origin: 'https://evil.example' })).status, 403, 'a foreign Origin → 403');
  eq((await call(e, { body: R(), origin: null })).status, 403, 'no Origin → 403');
  eq((await call(e, { body: JSON.stringify(R()), type: 'text/plain' })).status, 403, 'text/plain (no preflight) → 403');
  eq((await call(e, { body: R({ kind: 'print' }) })).status, 400, 'a print report signed out → 400');
  eq((await call(e, { body: R({ note: 'x'.repeat(26000), kind: 'user' }) })).status, 413, 'a body over 24 KB → 413');
  eq((await call(e, { body: R(), length: 999999 })).status, 413, 'a Content-Length over 24 KB → 413, before the body is read');
  eq((await call(e, { body: R(), secret: e.env.SNAPSHOT_SECRET })).status, 403, 'the snapshot secret is not a person → 403');
  eq(rows(e.db).length, n0, 'none of those stored anything');
});

await section('signed out: the rate limiter and the daily caps', async () => {
  const e = withKeys(env0()); e.env.PROBLEM_SIGNED_OUT_LIMIT = limiter(2);
  for (let i = 0; i < 2; i++) eq((await call(e, { body: R({ message: 'Error: a' + i }) })).status, 200, `${i + 1} of 2 from one address`);
  const third = await call(e, { body: R({ message: 'Error: c' }) });
  eq([third.status, third.body && third.body.code], [429, 'TOO_MANY'], 'the limiter saying no → 429');
  eq((await call(e, { body: R({ message: 'Error: d' }), ip: '2001:db8:aa:bb:1:2:3:4' })).status, 200, 'another address goes through');
  await call(e, { body: R({ message: 'Error: e' }), ip: '2001:db8:aa:bb::9' });
  eq(e.env.PROBLEM_SIGNED_OUT_LIMIT.keys.slice(-2), ['2001:db8:aa:bb::/64', '2001:db8:aa:bb::/64'], 'an IPv6 address counts by its /64');

  const f = withKeys(env0());   // no binding: the daily caps still hold
  const ins = f.db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count) VALUES (?,?,'signed-out',NULL,'sign-in',?,1)");
  for (let i = 0; i < 150; i++) ins.run(iso(NOW - 2 * H), 'error', 'Error: n' + i);
  ins.run(iso(NOW - 25 * H), 'error', 'Error: yesterday');   // outside the 24 hours
  const over = await call(f, { body: R({ message: 'Error: one more' }) });
  eq([over.status, over.body && over.body.code], [429, 'TOO_MANY'], 'the 151st automatic report in 24 h → 429');
  eq((await call(f, { body: R({ kind: 'user', message: 'Report a problem', note: 'Code never came' }) })).status, 200, 'a note still goes in when automatic reports are full');
  for (let i = 0; i < 49; i++) ins.run(iso(NOW - H), 'user', 'Report a problem');
  eq((await call(f, { body: R({ kind: 'user', message: 'Report a problem', note: '51st' }) })).status, 429, 'the 51st note in 24 h → 429');
  eq(f.db.prepare("SELECT COUNT(*) n FROM problem_reports WHERE user_id='signed-out' AND kind='user'").get().n, 50, 'exactly 50 notes stored');
});

// ══ The list ═════════════════════════════════════════════════════════════════
await section('the list leaves signed-out reports out unless asked, and carries push', async () => {
  const e = withKeys(env0());
  const ins = e.db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count,push) VALUES (?,?,?,?,?,?,1,?)");
  ins.run(iso(NOW - H), 'error', 'signed-out', null, 'sign-in', 'Error: junk', null);
  ins.run(iso(NOW - H), 'error', 'signed-out', null, 'sign-in', 'Error: junk 2', null);
  ins.run(iso(NOW - 2 * H), 'print', 'u-mgr1', 'manager', 'merch-signs', 'Sign Studio: PDF failed (Error)', 'not pushed');
  const l = await call(e, { method: 'GET', q: 'problem-reports&range=7d', session: 'sess-u-su' });
  eq([l.status, l.body.reports.map(r => r.message), l.body.signedOutHidden], [200, ['Sign Studio: PDF failed (Error)'], 2], 'signed-out rows hidden and counted');
  eq(l.body.reports[0].push, 'not pushed', 'each report carries its push state');
  const s = await call(e, { method: 'GET', q: 'problem-reports&range=7d&user=signed-out', session: 'sess-u-su' });
  eq(s.body.reports.map(r => r.userId), ['signed-out', 'signed-out'], 'user=signed-out returns them');
});

// ══ Push ═════════════════════════════════════════════════════════════════════
await section('a new kind pushes once; the same kind again does not', async () => {
  const e = withKeys(env0()); pushes.length = 0; logs.length = 0;
  const a = await call(e, { body: R({ page: 'merch-signs' }), session: 'sess-u-mgr1' });
  eq(a.status, 200, 'stored');
  eq([pushes.length, rows(e.db).at(-1).push], [1, 'pushed'], 'a new kind → one push, marked pushed');
  const p = pushLogs().at(-1) || {};
  eq([p.url, /^problem-kind-/.test(p.tag || '')], ['/#problem-reports', true], 'the push opens #problem-reports, tagged by kind');
  await call(e, { body: R({ page: 'merch-signs', message: 'TypeError: model is undefined @ index.html:4519 in ssPrint' }), session: 'sess-u-mgr2' });
  eq([pushes.length, rows(e.db).at(-1).push], [1, null], 'the same kind on another line (a new release) → no push');
  await call(e, { body: R({ page: 'merch-signs', message: 'TypeError: model is undefined @ index.html:4512 in ssPdf' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 2, 'the same message in a different function is a new kind → a push');
  eq(e.db.prepare('SELECT seen FROM problem_kinds ORDER BY first_seen, fingerprint').all().map(r => r.seen).sort(), [1, 2], 'kinds counted');
});

await section('two of a new kind sent together push once', async () => {
  const e = withKeys(env0()); pushes.length = 0;
  await Promise.all([call(e, { body: R({ message: 'RangeError: twin' }), session: 'sess-u-mgr1' }), call(e, { body: R({ message: 'RangeError: twin' }), session: 'sess-u-mgr2' })]);
  eq(pushes.length, 1, 'one push for two simultaneous reports of a new kind');
});

await section('what never pushes', async () => {
  const e = withKeys(env0()); pushes.length = 0;
  await call(e, { body: R({ kind: 'server', message: 'live-sales → no response' }), session: 'sess-u-mgr1' });
  await call(e, { body: R({ kind: 'server', message: 'bin-dump-scan → timed out' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 0, 'no response / timed out are recorded but never push');
  eq(rows(e.db).map(r => r.push), [null, null], '…and are not push candidates');
  const off = withKeys(env0({ push: null })); pushes.length = 0;
  await call(off, { body: R(), session: 'sess-u-mgr1' });
  eq([pushes.length, rows(off.db).at(-1).push], [0, null], 'PROBLEM_PUSH off (staging) → nothing');
  const nokeys = env0({ keys: false }); pushes.length = 0;
  await call(nokeys, { body: R(), session: 'sess-u-mgr1' });
  eq([pushes.length, rows(nokeys.db).at(-1).push], [0, 'not sent'], 'no push keys → not sent, never "pushed"');
});

await section('Report a problem pushes every time, each with its own tag', async () => {
  const e = withKeys(env0()); pushes.length = 0; logs.length = 0;
  for (const note of ['Print does nothing', 'Still nothing']) await call(e, { body: R({ kind: 'user', message: 'Report a problem', note }), session: 'sess-u-staff' });
  eq(pushes.length, 2, 'two notes → two pushes');
  const tags = pushLogs().map(p => p.tag);
  ok(tags.length === 2 && tags[0] !== tags[1] && tags.every(t => /^problem-user-\d+$/.test(t)), `each note has its own tag (${tags})`);
  eq(pushLogs().map(p => p.body), ['associate on sign-in. Tap to read it.', 'associate on sign-in. Tap to read it.'], "a note's push says who and where, never the note (lock screens)");
});

await section('at most 6 pushes an hour, signed-out reports never counted', async () => {
  const e = withKeys(env0()); pushes.length = 0;
  const ins = e.db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count,push) VALUES (?,?,?,?,?,?,1,?)");
  for (let i = 0; i < 5; i++) ins.run(iso(NOW - 10 * 60e3), 'error', 'u-mgr1', 'manager', 'x', 'Error: earlier ' + i, 'pushed');
  ins.run(iso(NOW - 61 * 60e3), 'error', 'u-mgr1', 'manager', 'x', 'Error: over an hour ago', 'pushed');
  for (let i = 0; i < 4; i++) await call(e, { body: R({ message: 'Error: anon ' + i }) });   // signed out
  await call(e, { body: R({ message: 'Error: sixth' }), session: 'sess-u-mgr1' });
  eq([pushes.length, rows(e.db).at(-1).push], [1, 'pushed'], 'the 6th push in the hour goes (signed-out reports did not count)');
  await call(e, { body: R({ message: 'Error: seventh' }), session: 'sess-u-mgr1' });
  eq([pushes.length, rows(e.db).at(-1).push], [1, 'not pushed'], 'the 7th is marked not pushed');
  await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'over budget' }), session: 'sess-u-mgr1' });
  eq([pushes.length, rows(e.db).at(-1).push], [1, 'not pushed'], 'a note over the budget is not pushed either');
});

await section('the first report after the deploy seeds the kinds already seen, without pushing them', async () => {
  const e = withKeys(env0()); pushes.length = 0;
  const ins = e.db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count) VALUES (?,?,?,?,?,?,1)");
  ins.run(iso(NOW - 2 * D), 'error', 'u-mgr1', 'manager', 'x', 'TypeError: old one @ index.html:100 in oldFn');
  ins.run(iso(NOW - 2 * D), 'print', 'u-mgr2', 'manager', 'x', 'Stickers: no printer attached');
  ins.run(iso(NOW - 2 * D), 'error', 'signed-out', null, 'sign-in', 'Error: from sign-in');
  await call(e, { body: R({ message: 'TypeError: old one @ index.html:777 in oldFn' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 0, 'an old kind (on a new line) is not pushed as new');
  await call(e, { body: R({ kind: 'print', message: 'Stickers: no printer attached' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 0, 'nor is an old print failure');
  await call(e, { body: R({ message: 'Error: from sign-in' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 1, 'a kind only ever seen signed out is new to the pushes');
  // Phase 1's page sent no " in <function>". The same crash from the Phase 2 page is not a new kind.
  const f = withKeys(env0()); pushes.length = 0;
  f.db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count) VALUES (?,?,?,?,?,?,1)")
    .run(iso(NOW - D), 'error', 'u-mgr1', 'manager', 'x', 'TypeError: Cannot read properties of null (reading "…") @ index.html:3301');
  await call(f, { body: R({ message: 'TypeError: Cannot read properties of null (reading "…") @ index.html:3307 in ssRender' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 0, 'a Phase 1 kind arriving with "in <function>" is not pushed as new');
  await call(f, { body: R({ message: 'TypeError: something else @ index.html:9 in ssRender' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 1, '…while a truly new one still is');
});

await section('a missing problem_kinds table (worker before migration-104) still stores the report', async () => {
  const e = withKeys(env0({ m104: false })); pushes.length = 0;
  const r = await call(e, { body: R(), session: 'sess-u-mgr1' });
  eq([r.status, rows(e.db).length], [200, 1], 'stored, answered 200');
});

await section('80 steps are kept, not 50', async () => {
  const e = withKeys(env0());
  const steps = Array.from({ length: 100 }, (_, i) => ({ t: NOW - (100 - i) * 1000, m: 'tap #s' + i }));
  await call(e, { body: R({ steps }), session: 'sess-u-mgr1' });
  const s = JSON.parse(rows(e.db).at(-1).steps);
  eq([s.length, s[0].m], [80, 'tap #s20'], 'the last 80');
});

await section('the purge forgets kinds idle 30 days', async () => {
  const e = withKeys(env0());
  const ins = e.db.prepare("INSERT INTO problem_kinds (fingerprint,kind,sample,first_seen,last_seen,seen) VALUES (?,?,?,?,?,1)");
  ins.run('error|old', 'error', 'old', iso(NOW - 40 * D), iso(NOW - 31 * D));
  ins.run('error|recent', 'error', 'recent', iso(NOW - 40 * D), iso(NOW - 29 * D));
  const c = ctx0();
  await worker.scheduled({ cron: '30 10 * * *', scheduledTime: NOW }, e.env, c);
  await Promise.all(c.waits);
  eq(e.db.prepare('SELECT fingerprint FROM problem_kinds ORDER BY fingerprint').all().map(r => r.fingerprint), ['error|recent'], 'the 31-day-idle kind is gone');
});

// ══ Config ═══════════════════════════════════════════════════════════════════
await section('wrangler.toml: a rate limiter for prod and staging, push on in prod only', () => {
  const toml = fs.readFileSync(path.join(repo, 'wrangler.toml'), 'utf8');
  const prod = toml.slice(0, toml.indexOf('[env.staging]')), staging = toml.slice(toml.indexOf('[env.staging]'));
  const id = (s, head) => { const i = s.indexOf(head); if (i < 0) return null; const m = s.slice(i).match(/namespace_id\s*=\s*"(\d+)"/); return m && m[1]; };
  const p = id(prod, '[[ratelimits]]'), st = id(staging, '[[env.staging.ratelimits]]');
  ok(p && st && p !== st, `prod (${p}) and staging (${st}) each have a PROBLEM_SIGNED_OUT_LIMIT with its own namespace_id`);
  ok(/name\s*=\s*"PROBLEM_SIGNED_OUT_LIMIT"[\s\S]{0,200}limit\s*=\s*5,\s*period\s*=\s*60/.test(prod), 'prod: 5 a minute');
  ok(/PROBLEM_PUSH\s*=\s*"on"/.test(prod) && !/PROBLEM_PUSH/.test(staging), 'PROBLEM_PUSH = "on" in prod [vars] only');
});

console.log = realLog;
Date.now = RealNow;
console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
