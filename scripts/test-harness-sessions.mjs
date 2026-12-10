// The harness's sign-ins must not depend on any test's fake clock (2026-12-10).
//
// makeEnv gave every user a session expiring at Date.now() + 1 hour. A test that fakes Date.now
// and then builds an env got sessions expiring an hour after its FAKE time, while getAuthUser
// compares with `new Date()`, which reads the REAL clock. test-site-slides built one at a fake
// Dec 10 15:00Z and failed with NO_SESSION on every run from 16:00Z real time, main included.
// Other tests replace the whole Date class instead, so the worker reads their fake clock.
// Both kinds are driven here through the real worker.fetch.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, ctx, req, blockNetwork, SESSION_EXPIRES } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

blockNetwork();
const worker = await loadWorker(repo);
const realNow = Date.now, RealDate = Date;
// auth-me answers 200 signed in or out, so the probe is its `authenticated` flag.
const me = async (env) => (await (await worker.fetch(req('/?action=auth-me', { user: 'u-admin' }), env, ctx)).json()).authenticated;
const expiry = (db) => db.prepare("SELECT expires_at e FROM sessions WHERE id = 'sess-u-admin'").get().e;

// 1. Built under a fake Date.now in the past; the worker then reads the real clock.
Date.now = () => RealDate.parse('2001-01-01T00:00:00Z');
const a = makeEnv(repo);
Date.now = realNow;
eq(await me(a.env), true, '🛑 an env built under a fake past Date.now still signs in on the real clock');

// 2. Built on the real clock; the request runs under a whole fake Date class far ahead.
const b = makeEnv(repo);
const AHEAD = RealDate.parse('2098-06-01T00:00:00Z');
class FakeDate extends RealDate { constructor(...x) { super(...(x.length ? x : [AHEAD])); } static now() { return AHEAD; } }
globalThis.Date = FakeDate;
let status;
try { status = await me(b.env); } finally { globalThis.Date = RealDate; }
eq(status, true, '🛑 an env built on the real clock still signs in under a fake Date class years ahead');

// 3. The seeded expiry is one fixed value, and using it does not roll it (no D1 write per request).
eq([expiry(a.db), expiry(b.db)], [SESSION_EXPIRES, SESSION_EXPIRES], 'every env seeds the same fixed expiry, whatever the clock said');
await me(b.env);
eq(expiry(b.db), SESSION_EXPIRES, 'a signed-in request leaves the seeded expiry alone');

console.log(`${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
