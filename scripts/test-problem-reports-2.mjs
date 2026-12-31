// Problem Reports, Phase 2 (Brian, 2026-12-08; plan docs/plans/problem-reports-phase-2.md): signed-out reports,
// a push for each new kind of problem and each signed-in Report a problem, 80 steps, the purge of old kinds.
// Drives the real worker.fetch / worker.scheduled with a pinned clock. Pushes use REAL VAPID keys and a fake push
// service (test-backroom-reminders.mjs's recipe), so the worker's own signing and encryption run as in production.
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, USERS } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
}

// ── The push service, faked; and the worker's own log lines, kept. ────────────
const pushes = [], mails = [];
let resendStatus = 200;   // what the fake Resend answers; 422 is a refusal it never retries
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://fcm.googleapis.com/')) { pushes.push({ sub: u.slice('https://fcm.googleapis.com/'.length), encrypted: !!opts.body }); return new Response('', { status: 201 }); }
  if (u === 'https://api.resend.com/emails') {
    mails.push({ ...JSON.parse(opts.body), key: (opts.headers || {})['Idempotency-Key'] });
    return resendStatus === 200 ? new Response(JSON.stringify({ id: 'em_' + mails.length }), { status: 200 }) : new Response('refused', { status: resendStatus });
  }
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
function env0({ push = 'on', keys = true, m104 = true, m105 = true, m106 = true } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'migration-103.sql'), 'utf8'));
  if (m104) {
    // Statement by statement: its ALTER fails harmlessly once the harness has already added the column.
    for (const st of fs.readFileSync(path.join(repo, 'migration-104.sql'), 'utf8').replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean)) {
      try { db.exec(st); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
    }
  }
  for (const [n, on] of [['106', m106 && m104]]) if (on) {
    for (const st of fs.readFileSync(path.join(repo, `migration-${n}.sql`), 'utf8').replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean)) {
      try { db.exec(st); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
    }
  }
  if (m105) {
    for (const st of fs.readFileSync(path.join(repo, 'migration-105.sql'), 'utf8').replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean)) {
      try { db.exec(st); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
    }
  }
  applyMigrationAlters(db, repo);
  if (!m104) { try { db.exec('ALTER TABLE problem_reports DROP COLUMN push'); } catch (_) {} }
  // applyMigrationAlters adds every ALTER in the repo, 105's included: take it back off to be a worker before 105.
  if (!m105) { try { db.exec('DROP INDEX IF EXISTS idx_problem_reports_addr'); db.exec('ALTER TABLE problem_reports DROP COLUMN addr_hash'); } catch (_) {} }
  if (keys) {
    env.VAPID_PUBLIC_KEY = 'set-below'; env.VAPID_PRIVATE_KEY = 'set-below'; env.VAPID_SUBJECT = 'mailto:test@example.com';
  } else { env.VAPID_PUBLIC_KEY = ''; env.VAPID_PRIVATE_KEY = ''; }
  if (push) env.PROBLEM_PUSH = push;
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  db.prepare("UPDATE users SET pin_hash = 'pin' WHERE id = 'u-staff'").run();
  db.prepare("INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES ('sub-su','u-su','https://fcm.googleapis.com/sub-su',?,?,'2026-01-01')").run(P256DH, AUTH);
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

// ══ Per-address daily cap (2026-12-08) ═══════════════════════════════════════
// A keyed hash of the address (HMAC-SHA-256 with PROBLEM_ADDR_KEY over the UTC date and the address), so one address
// can't use up the day's 50 "Trouble signing in?" notes, and no address is ever stored.
const KEY = 'test-addr-key-0123456789abcdef';
await section('one address: 10 notes and 30 automatic reports in 24 hours; other addresses still get in', async () => {
  const e = withKeys(env0()); e.env.PROBLEM_ADDR_KEY = KEY;
  const note = (ip, i) => call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'n' + i }), ip });
  const ten = []; for (let i = 0; i < 10; i++) ten.push((await note('198.51.100.9', i)).status);
  eq(ten, Array(10).fill(200), '10 notes from one address go in');
  const over = await note('198.51.100.9', 10);
  eq([over.status, over.body && over.body.code], [429, 'TOO_MANY'], 'the 11th note from that address in 24 h → 429');
  eq((await note('198.51.100.10', 0)).status, 200, 'a note from another address still goes in');
  const auto = []; for (let i = 0; i < 30; i++) auto.push((await call(e, { body: R({ message: 'Error: a' + i }), ip: '198.51.100.9' })).status);
  eq(auto, Array(30).fill(200), 'automatic reports have their own 30 for that address');
  eq((await call(e, { body: R({ message: 'Error: a30' }), ip: '198.51.100.9' })).status, 429, 'the 31st automatic report from it → 429');
  for (let i = 0; i < 10; i++) await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'v6 ' + i }), ip: '2001:db8:1:2::a' });
  eq((await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'v6 more' }), ip: '2001:db8:1:2:ffff::b' })).status, 429, 'an IPv6 /64 is one address');
  eq(e.db.prepare("SELECT COUNT(*) n FROM problem_reports WHERE note = 'n10'").get().n, 0, 'a refused report is not stored');
});

await section('the stored hash is keyed, changes each UTC day, and never leaves the worker', async () => {
  const e = withKeys(env0()); e.env.PROBLEM_ADDR_KEY = KEY;
  await call(e, { body: R({ message: 'Error: h1' }), ip: '198.51.100.20' });
  const h1 = rows(e.db).at(-1).addr_hash;
  const plain = createHash('sha256').update('198.51.100.20').digest('hex');
  ok(/^[0-9a-f]{32}$/.test(h1 || '') && !plain.includes(h1), `stored: a keyed hash (hex), not the address or its plain hash (${h1})`);
  await call(e, { body: R({ message: 'Error: h2' }), ip: '198.51.100.20' });
  eq(rows(e.db).at(-1).addr_hash, h1, 'the same address the same day → the same hash');
  NOW += D;
  await call(e, { body: R({ message: 'Error: h3' }), ip: '198.51.100.20' });
  ok(rows(e.db).at(-1).addr_hash !== h1, "the next UTC day → another hash, so days can't be linked");
  NOW -= D;
  e.env.PROBLEM_ADDR_KEY = KEY + '-other';
  await call(e, { body: R({ message: 'Error: h4' }), ip: '198.51.100.20' });
  ok(rows(e.db).at(-1).addr_hash !== h1, 'another key → another hash');
  const l = await call(e, { method: 'GET', q: 'problem-reports&range=7d&user=signed-out', session: 'sess-u-su' });
  ok(l.body.reports.length === 4 && !JSON.stringify(l.body).includes(h1) && l.body.reports.every(r => !('addr_hash' in r) && !('addrHash' in r)), 'the list never returns it');
  eq(e.db.prepare("SELECT COUNT(*) n FROM problem_reports WHERE user_id != 'signed-out' AND addr_hash IS NOT NULL").get().n, 0, 'a signed-in report never gets one');
});

await section('without PROBLEM_ADDR_KEY: no per-address cap (as before Phase 2½), and a log line says so', async () => {
  const e = withKeys(env0()); logs.length = 0;
  const st = []; for (let i = 0; i < 12; i++) st.push((await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'k' + i }), ip: '198.51.100.30' })).status);
  eq(st, Array(12).fill(200), '12 notes from one address go in');
  eq(e.db.prepare('SELECT COUNT(*) n FROM problem_reports WHERE addr_hash IS NOT NULL').get().n, 0, 'no hash stored');
  ok(logs.some(l => l.includes('"problem_addr_key_missing"')), 'the worker logs that the key is missing');
});

await section('before migration-105, a signed-out report is still stored', async () => {
  const e = withKeys(env0({ m105: false })); e.env.PROBLEM_ADDR_KEY = KEY;
  const r = await call(e, { body: R({ message: 'Error: before 105' }), ip: '198.51.100.40' });
  eq([r.status, rows(e.db).length], [200, 1], 'stored, without the cap');
});

await section('the purge clears address hashes over 2 days old', async () => {
  const e = withKeys(env0());
  const ins = e.db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count,addr_hash) VALUES (?,?,'signed-out',NULL,'sign-in',?,1,?)");
  ins.run(iso(NOW - 3 * D), 'error', 'old', 'aaaa'); ins.run(iso(NOW - 1 * D), 'error', 'recent', 'bbbb');
  const c = ctx0();
  await worker.scheduled({ cron: '30 10 * * *', scheduledTime: NOW }, e.env, c);
  await Promise.all(c.waits);
  eq(e.db.prepare('SELECT message, addr_hash FROM problem_reports ORDER BY id').all().map(r => [r.message, r.addr_hash]), [['old', null], ['recent', 'bbbb']], 'the 3-day-old hash is cleared, the report kept');
});

await section('the address cap is a rolling 24 hours, not a fresh 10 at UTC midnight', async () => {
  const e = withKeys(env0()); e.env.PROBLEM_ADDR_KEY = KEY;
  const saved = NOW;
  NOW = Date.parse('2026-12-08T23:58:00Z');
  for (let i = 0; i < 10; i++) await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'late ' + i }), ip: '198.51.100.60' });
  NOW = Date.parse('2026-12-09T00:01:00Z');
  eq((await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'after midnight' }), ip: '198.51.100.60' })).status, 429, '10 notes at 23:58 UTC, an 11th at 00:01 → still 429');
  NOW = Date.parse('2026-12-09T23:59:00Z');
  eq((await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'a day on' }), ip: '198.51.100.60' })).status, 200, 'over 24 hours after them → allowed again');
  NOW = saved;
});

await section('the daily cap counts IPv6 by /48, and an IPv4 address written as IPv6 is the same address', async () => {
  const e = withKeys(env0()); e.env.PROBLEM_ADDR_KEY = KEY;
  for (let i = 0; i < 10; i++) await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'v6 ' + i }), ip: `2001:db8:5:${i + 1}::1` });
  eq((await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'v6 11' }), ip: '2001:db8:5:ff::1' })).status, 429, '10 notes from ten /64s of one /48 → the 11th is 429');
  eq((await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'other /48' }), ip: '2001:db8:6::1' })).status, 200, 'another /48 still gets in');
  for (let i = 0; i < 10; i++) await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'm' + i }), ip: '::ffff:198.51.100.70' });
  eq((await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'plain' }), ip: '198.51.100.70' })).status, 429, '::ffff:198.51.100.70 and 198.51.100.70 share a cap');
});

await section('with the key, the day-wide 50 still holds across addresses; nothing about an address is logged', async () => {
  const e = withKeys(env0()); e.env.PROBLEM_ADDR_KEY = KEY; logs.length = 0;
  for (let a = 1; a <= 5; a++) for (let i = 0; i < 10; i++) await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: `a${a} ${i}` }), ip: `203.0.113.${a}` });
  eq(e.db.prepare("SELECT COUNT(*) n FROM problem_reports WHERE kind = 'user'").get().n, 50, '5 addresses × 10 notes = the day\'s 50');
  eq((await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'sixth address' }), ip: '203.0.113.6' })).status, 429, 'a 6th address → 429 (the day is full)');
  const hashes = e.db.prepare('SELECT DISTINCT addr_hash FROM problem_reports WHERE addr_hash IS NOT NULL').all().map(r => r.addr_hash);
  const blob = logs.join('\n');
  ok(hashes.length === 5 && !/203\.0\.113/.test(blob) && hashes.every(h => !blob.includes(h)), 'no log line holds an address or a hash');
});

await section('a database error that is not about addr_hash is never retried without the cap', async () => {
  const e = withKeys(env0()); e.env.PROBLEM_ADDR_KEY = KEY;
  e.db.exec('ALTER TABLE problem_reports RENAME TO problem_reports_gone');
  const r = await call(e, { body: R({ message: 'Error: no table' }) }).catch(() => ({ status: 'threw' }));
  ok(r.status !== 200, `the error surfaces (got ${r.status}), not a silent second insert`);
});

// ══ Phase 3 (2026-12-08): mute a kind; stuck screens ══════════════════════════
const mute = (e, body, session = 'sess-u-su', extra = {}) => call(e, { q: 'problem-kind-mute', body, session, ...extra });
const insReport = (e, at, kind, user, role, message, extra = {}) => e.db.prepare(
  'INSERT INTO problem_reports (at,kind,user_id,role,page,message,count) VALUES (?,?,?,?,?,?,1) RETURNING id').get(iso(at), kind, user, role, extra.page || 'x', message).id;

await section('muting is by report id, superuser only; notes and missing ids are refused', async () => {
  const e = withKeys(env0());
  const id = insReport(e, NOW - H, 'server', 'u-mgr1', 'manager', 'live-sales → no response');
  const note = insReport(e, NOW - H, 'user', 'u-mgr1', 'manager', 'Report a problem');
  eq(await Promise.all(['sess-u-admin', 'sess-u-mgr1', 'sess-u-staff'].map(s => mute(e, { id, mute: true }, s).then(r => r.status))), [403, 403, 403], 'admin, manager, associate → 403');
  eq((await mute(e, { id, mute: true }, null, { secret: e.env.SNAPSHOT_SECRET })).status, 403, 'the snapshot secret → 403');
  eq((await mute(e, { id, mute: true }, null)).status, 401, 'signed out → 401');
  eq((await mute(e, { id: note, mute: true })).status, 400, 'a Report a problem note is not a kind → 400');
  eq((await mute(e, { id: 99999, mute: true })).status, 404, 'a missing report → 404');
  eq((await mute(e, { fingerprint: 'server|anything', mute: true })).status, 400, 'muting needs a report id, never a fingerprint from the request');
  const r = await mute(e, { id, mute: true });
  eq([r.status, r.body && r.body.ok], [200, true], 'the superuser mutes');
  eq(e.db.prepare('SELECT fingerprint, kind, sample, muted_by FROM problem_kinds WHERE muted_at IS NOT NULL').all().map(x => [x.fingerprint, x.kind, x.sample, x.muted_by]),
    [['server|live-sales → no response', 'server', 'live-sales → no response', 'u-su']], 'the worker works out the kind from the report');
  eq((await mute(e, { fingerprint: 'server|live-sales → no response', mute: false })).status, 200, 'unmute by fingerprint (from the Muted kinds panel)');
  eq(e.db.prepare('SELECT COUNT(*) n FROM problem_kinds WHERE muted_at IS NOT NULL').get().n, 0, 'unmuted');
});

await section('a mute covers both message forms; the list hides muted reports before its limit', async () => {
  const e = withKeys(env0());
  const p1 = insReport(e, NOW - 3 * H, 'error', 'u-mgr1', 'manager', 'TypeError: x is null @ index.html:10');
  const p2 = insReport(e, NOW - 2 * H, 'error', 'u-mgr2', 'manager', 'TypeError: x is null @ index.html:12 in fnA');
  for (let i = 0; i < 600; i++) insReport(e, NOW - 4 * H, 'server', 'u-mgr1', 'manager', 'hourly → no response');
  for (let i = 0; i < 3; i++) insReport(e, NOW - H, 'print', 'u-mgr1', 'manager', 'Stickers: no printer attached');
  await mute(e, { id: p2, mute: true });
  const noisy = e.db.prepare("SELECT id FROM problem_reports WHERE message = 'hourly → no response' LIMIT 1").get().id;
  await mute(e, { id: noisy, mute: true });
  const l = await call(e, { method: 'GET', q: 'problem-reports&range=7d', session: 'sess-u-su' });
  eq(l.body.reports.map(r => r.message), ['Stickers: no printer attached', 'Stickers: no printer attached', 'Stickers: no printer attached'],
    'both forms of the muted crash and 600 muted rows are hidden, and they do not push the 3 real ones out of the 500');
  eq(l.body.mutedHidden, 602, 'mutedHidden counts them');
  ok((l.body.mutedKinds || []).length >= 2 && l.body.mutedKinds.every(k => k.fingerprint && k.mutedAt), 'mutedKinds lists them');
  const s = await call(e, { method: 'GET', q: 'problem-reports&range=7d&muted=show', session: 'sess-u-su' });
  ok(s.body.reports.some(r => r.muted === true) && !s.body.mutedHidden, 'muted=show returns them, marked muted, and hides none');
  const show2 = await call(e, { method: 'GET', q: 'problem-reports&range=7d&muted=show&kind=error', session: 'sess-u-su' });
  eq(show2.body.reports.map(r => [r.id, r.muted]), [[p2, true], [p1, true]], 'the Phase 1 and Phase 2 rows both read muted');
});

await section('muting one function\'s crash leaves the same message in another function alone', async () => {
  const e = withKeys(env0()); pushes.length = 0;
  const p1 = insReport(e, NOW - 3 * H, 'error', 'u-mgr1', 'manager', 'TypeError: y is null @ index.html:10');
  const a = insReport(e, NOW - 2 * H, 'error', 'u-mgr1', 'manager', 'TypeError: y is null @ index.html:12 in renderA');
  const b = insReport(e, NOW - H, 'error', 'u-mgr2', 'manager', 'TypeError: y is null @ index.html:14 in renderB');
  await mute(e, { id: a, mute: true });
  const s = await call(e, { method: 'GET', q: 'problem-reports&range=7d&muted=show&kind=error', session: 'sess-u-su' });
  eq(s.body.reports.map(r => [r.id, r.muted]), [[b, false], [a, true], [p1, true]], 'renderB is not muted; renderA and the Phase 1 row are');
  eq((s.body.mutedKinds || []).map(k => k.fingerprint), ['error|TypeError: y is null @ index.html in renderA'], 'one mute is one entry in Muted kinds');
  const l = await call(e, { method: 'GET', q: 'problem-reports&range=7d', session: 'sess-u-su' });
  eq(l.body.reports.map(r => r.id), [b], 'the default list still shows renderB');
  eq((await mute(e, { id: p1, mute: false })).status, 200, 'Unmute on the Phase 1 row');
  eq(e.db.prepare('SELECT COUNT(*) n FROM problem_kinds WHERE muted_at IS NOT NULL').get().n, 0, '…clears the mute that hid it');
  // Pushes: a kind seen only in renderA, muted; the same message in a new function is new and pushes.
  const e2 = withKeys(env0()); pushes.length = 0;
  const a2 = insReport(e2, NOW - 2 * D, 'error', 'u-mgr1', 'manager', 'TypeError: z is null @ index.html:12 in renderA');
  await mute(e2, { id: a2, mute: true });
  await call(e2, { body: R({ message: 'TypeError: z is null @ index.html:30 in renderB' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 1, 'a crash with the same message in another function still pushes as new');
});

await section('a muted kind never pushes, and the purge never forgets it', async () => {
  const e = withKeys(env0()); pushes.length = 0;
  const so = insReport(e, NOW - D, 'error', 'signed-out', null, 'Error: only ever signed out');
  eq((await mute(e, { id: so, mute: true })).status, 200, 'a kind seen only signed out can be muted');
  await call(e, { body: R({ message: 'Error: only ever signed out' }), session: 'sess-u-mgr1' });
  eq([pushes.length, rows(e.db).at(-1).push], [0, null], 'a report of the muted kind (new to the pushes) does not push or take a slot');
  e.db.prepare("UPDATE problem_kinds SET last_seen = ? WHERE muted_at IS NOT NULL").run(iso(NOW - 31 * D));
  e.db.prepare("INSERT INTO problem_kinds (fingerprint,kind,sample,first_seen,last_seen,seen) VALUES ('error|idle','error','idle',?,?,1)").run(iso(NOW - 40 * D), iso(NOW - 31 * D));
  const c = ctx0();
  await worker.scheduled({ cron: '30 10 * * *', scheduledTime: NOW }, e.env, c);
  await Promise.all(c.waits);
  eq(e.db.prepare('SELECT fingerprint FROM problem_kinds ORDER BY fingerprint').all().map(r => r.fingerprint), ['error|Error: only ever signed out'], 'the idle muted kind stays; the idle unmuted one goes');
});

await section('muting into an empty problem_kinds seeds it first', async () => {
  const e = withKeys(env0()); pushes.length = 0;
  const a = insReport(e, NOW - 2 * D, 'print', 'u-mgr1', 'manager', 'Stickers: no printer attached');
  insReport(e, NOW - 2 * D, 'print', 'u-mgr1', 'manager', 'Sign Studio: PDF failed (Error)');
  await mute(e, { id: a, mute: true });
  await call(e, { body: R({ kind: 'print', message: 'Sign Studio: PDF failed (Error)' }), session: 'sess-u-mgr1' });
  eq(pushes.length, 0, 'an old kind is still known after a mute was the first write, so it is not pushed as new');
});

await section('stuck screens: never pushed, and their own kind filter', async () => {
  const e = withKeys(env0()); pushes.length = 0;
  await call(e, { body: R({ message: "Stuck: swipe didn't scroll page (page scroll locked)" }), session: 'sess-u-mgr1' });
  eq([pushes.length, rows(e.db).at(-1).push], [0, null], 'a new Stuck: kind never pushes');
  insReport(e, NOW - H, 'error', 'u-mgr1', 'manager', 'TypeError: real crash @ index.html:5 in f');
  const st = await call(e, { method: 'GET', q: 'problem-reports&range=7d&kind=stuck', session: 'sess-u-su' });
  eq(st.body.reports.map(r => r.message), ["Stuck: swipe didn't scroll page (page scroll locked)"], 'kind=stuck: only stuck screens');
  const cr = await call(e, { method: 'GET', q: 'problem-reports&range=7d&kind=error', session: 'sess-u-su' });
  eq(cr.body.reports.map(r => r.message), ['TypeError: real crash @ index.html:5 in f'], 'kind=error (Crashes) leaves them out');
  insReport(e, NOW - H / 2, 'error', 'u-mgr1', 'manager', 'stuck: not a stuck screen (lower case)');
  const st2 = await call(e, { method: 'GET', q: 'problem-reports&range=7d&kind=stuck', session: 'sess-u-su' });
  eq(st2.body.reports.length, 1, 'kind=stuck matches the capital S only, as the page and the push do');
});

await section('before migration-106 the list and the purge still work', async () => {
  const e = withKeys(env0({ m106: false }));
  try { e.db.exec('ALTER TABLE problem_kinds DROP COLUMN muted_by'); e.db.exec('ALTER TABLE problem_kinds DROP COLUMN muted_at'); } catch (_) {}
  insReport(e, NOW - H, 'error', 'u-mgr1', 'manager', 'Error: pre-106');
  const l = await call(e, { method: 'GET', q: 'problem-reports&range=7d', session: 'sess-u-su' });
  eq([l.status, l.body.reports.length], [200, 1], 'the list answers');
  const id = e.db.prepare('SELECT id FROM problem_reports LIMIT 1').get().id;
  const m = await mute(e, { id, mute: true });
  eq([m.status, m.body && m.body.code], [503, 'MIGRATION_PENDING'], 'muting answers 503 MIGRATION_PENDING, not a crash');
  const u = await mute(e, { fingerprint: 'error|Error: pre-106', mute: false });
  eq([u.status, u.body && u.body.code], [503, 'MIGRATION_PENDING'], '…and so does unmuting');
});

await section('problem-kind-mute is classified', () => {
  const src = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
  const block = name => { const i = src.indexOf(`const ${name} = new Set([`); return i < 0 ? '' : src.slice(i, src.indexOf(']);', i)); };
  ok(/"problem-kind-mute"/.test(block('BUSINESS_AGNOSTIC_ACTIONS')) && !/problem-kind-mute/.test(block('NON_FINANCIAL_ACTIONS')), 'in BUSINESS_AGNOSTIC_ACTIONS, not NON_FINANCIAL_ACTIONS');
});

// ══ Email (Brian, 2026-12-15) ═══════════════════════════════════════════════
// The same reports as the push, inside its hourly slot; a note's words and who wrote it are in the email, escaped,
// under a neutral subject. RESEND_API_KEY is set only in these sections: everywhere else resendSend skips.
const mailEnv = (opts) => {
  const e = withKeys(env0(opts));
  e.env.RESEND_API_KEY = 're_test';
  // notification_log (migration-008, CREATE IF NOT EXISTS; applyMigrationAlters already added 038's column to nothing).
  e.db.exec(fs.readFileSync(path.join(repo, 'migration-008.sql'), 'utf8'));
  try { e.db.exec('ALTER TABLE notification_log ADD COLUMN provider_message_id TEXT'); } catch (err) { if (!/duplicate column/i.test(err.message)) throw err; }
  e.db.prepare("INSERT INTO users (id,email,role,stores,status,created_at) VALUES ('u-su2','second.su@example.com','superuser',NULL,'active','2026-01-01')").run();
  e.db.prepare("INSERT INTO users (id,email,role,stores,status,created_at) VALUES ('u-su3','gone.su@example.com','superuser',NULL,'suspended','2026-01-01')").run();
  return e;
};
const emailOf = (id) => USERS.find(u => u[0] === id)[1];
const mailLog = (db) => db.prepare("SELECT user_id, event_type, status, provider_message_id FROM notification_log WHERE event_type = 'problem_report' ORDER BY user_id").all();

await section('a new kind emails each active superuser once: who, role, page, what, and a link', async () => {
  const e = mailEnv(); mails.length = 0; pushes.length = 0; resendStatus = 200;
  const a = await call(e, { body: R({ page: 'merch-signs', message: 'TypeError: a < b @ index.html:1 in ssPrint' }), session: 'sess-u-mgr1' });
  eq(a.status, 200, 'stored');
  const id = rows(e.db).at(-1).id;
  eq(mails.map(m => m.to).sort(), [[emailOf('u-su')], ['second.su@example.com']].sort(), 'both active superusers, not the suspended one');
  eq(mails.map(m => m.subject), ['New problem in the Hub', 'New problem in the Hub'], 'subject');
  eq(mails.map(m => m.key).sort(), [`problem-report:${id}:u-su`, `problem-report:${id}:u-su2`], 'one idempotency key per report and person');
  const h = mails[0].html || '';
  ok(h.includes(emailOf('u-mgr1')) && h.includes('manager') && h.includes('merch-signs'), 'the email says who, their role and the page');
  ok(h.includes('Crash: TypeError: a &lt; b @ index.html:1 in ssPrint') && !h.includes('a < b'), 'what happened, escaped');
  ok(h.includes('href="https://www.retjghub.com/#problem-reports"'), 'a link to Problem reports');
  eq(mailLog(e.db).map(r => [r.user_id, r.status, !!r.provider_message_id]), [['u-su', 'sent', true], ['u-su2', 'sent', true]], 'each send is in notification_log with Resend\'s id');
  eq(pushes.length, 1, 'and the push still goes');
  await call(e, { body: R({ page: 'merch-signs', message: 'TypeError: a < b @ index.html:2 in ssPrint' }), session: 'sess-u-mgr2' });
  eq(mails.length, 2, 'the same kind again → no email');
});

await section('a note emails the words and who wrote them, escaped, under a neutral subject', async () => {
  const e = mailEnv(); mails.length = 0; resendStatus = 200;
  await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'Print <b>does</b> nothing\nSecond line' }), session: 'sess-u-staff' });
  eq(mails.map(m => m.subject), ['Problem reported in the Hub', 'Problem reported in the Hub'], 'neutral subject, no words from the note');
  const h = mails[0].html || '';
  ok(h.includes('Print &lt;b&gt;does&lt;/b&gt; nothing<br>Second line') && !h.includes('<b>does</b>'), 'the note, escaped, line breaks kept');
  ok(h.includes(`${emailOf('u-staff')} reported a problem in the Hub.`), 'who wrote it opens the email');
  await call(e, { body: R({ kind: 'user', message: 'Report a problem', note: 'again' }), session: 'sess-u-staff' });
  eq(mails.length, 4, 'every note emails, like every note pushes');
});

await section('no email where no push goes', async () => {
  const off = mailEnv({ push: null }); mails.length = 0;
  await call(off, { body: R(), session: 'sess-u-mgr1' });
  eq(mails.length, 0, 'PROBLEM_PUSH off (staging) → no email');
  const e = mailEnv(); mails.length = 0;
  await call(e, { body: R({ kind: 'server', message: 'live-sales → no response' }), session: 'sess-u-mgr1' });
  eq(mails.length, 0, 'no response → no email');
  await call(e, { body: R({ message: 'Error: anon' }) });
  eq(mails.length, 0, 'a signed-out report → no email');
  const ins = e.db.prepare("INSERT INTO problem_reports (at,kind,user_id,role,page,message,count,push) VALUES (?,?,?,?,?,?,1,?)");
  for (let i = 0; i < 6; i++) ins.run(iso(NOW - 10 * 60e3), 'error', 'u-mgr1', 'manager', 'x', 'Error: earlier ' + i, 'pushed');
  await call(e, { body: R({ message: 'Error: seventh' }), session: 'sess-u-mgr1' });
  eq([mails.length, rows(e.db).at(-1).push], [0, 'not pushed'], 'over the hourly cap → no email either');
});

await section('the email goes even when no phone takes the push', async () => {
  const e = mailEnv({ keys: false }); mails.length = 0; resendStatus = 200;
  await call(e, { body: R({ message: 'Error: no phones' }), session: 'sess-u-mgr1' });
  eq([rows(e.db).at(-1).push, mails.length], ['not sent', 2], 'push not sent, both emails sent');
});

await section('a refused email is logged as failed and never fails the report', async () => {
  const e = mailEnv(); mails.length = 0; resendStatus = 422;
  const a = await call(e, { body: R({ message: 'Error: refused mail' }), session: 'sess-u-mgr1' });
  resendStatus = 200;
  eq([a.status, rows(e.db).at(-1).push], [200, 'pushed'], 'the report is stored and still pushed');
  eq(mailLog(e.db).map(r => [r.user_id, r.status]), [['u-su', 'failed'], ['u-su2', 'failed']], 'each refusal is logged as failed');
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
