#!/usr/bin/env node
// Regression tests for Web Push endpoint validation, ownership scoping, and
// Cloudflare Workers runtime SSRF hardening (global_fetch_strictly_public).
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { loadWorker, makeEnv, req, ctx, recordStatements } from './lib/worker-harness.mjs';

const repo = process.argv[2] || '.';
const worker = await loadWorker(repo);

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.error(`  FAIL  ${name}`); }
}
function eq(got, want, name) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.error(`  FAIL  ${name} (got ${g}, want ${w})`); }
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const vapid = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const VAPID_PUBLIC_KEY = b64u(await webcrypto.subtle.exportKey('raw', vapid.publicKey));
const VAPID_PRIVATE_KEY = (await webcrypto.subtle.exportKey('jwk', vapid.privateKey)).d;

const device1 = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const p256dh = b64u(await webcrypto.subtle.exportKey('raw', device1.publicKey));
const auth = b64u(webcrypto.getRandomValues(new Uint8Array(16)));

const device2 = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const p256dh2 = b64u(await webcrypto.subtle.exportKey('raw', device2.publicKey));
const auth2 = b64u(webcrypto.getRandomValues(new Uint8Array(16)));

const fetchCalls = [];
let mockPushStatus = 201;
globalThis.fetch = async (url, init = {}) => {
  fetchCalls.push({ url: String(url), method: init.method || 'GET' });
  return new Response('', { status: mockPushStatus });
};

// ── 1. push-subscribe rejects invalid / SSRF endpoints ──────────────────────
console.log('push-subscribe endpoint validation (reject invalid / SSRF URLs)');
{
  const { db, env } = makeEnv(repo);
  const badEndpoints = [
    ['http loopback with port', 'http://127.0.0.1:9/push-ssrf-canary'],
    ['http on allowlisted host', 'http://fcm.googleapis.com/fcm/send/abc'],
    ['https loopback IPv4', 'https://127.0.0.1/push'],
    ['https localhost', 'https://localhost/push'],
    ['https IPv6 loopback', 'https://[::1]/push'],
    ['https cloud metadata IP', 'https://169.254.169.254/latest/meta-data/'],
    ['https non-allowlisted host', 'https://evil.example.com/push'],
    ['https suffix-spoofed host', 'https://fcm.googleapis.com.evil.com/fcm/send/abc'],
    ['https prefix-spoofed host', 'https://notfcm.googleapis.com/fcm/send/abc'],
    ['https bare suffix host (no subdomain)', 'https://push.apple.com/token'],
    ['https embedded credentials', 'https://user:pass@fcm.googleapis.com/fcm/send/abc'],
    ['https non-default port', 'https://fcm.googleapis.com:8443/fcm/send/abc'],
    ['malformed URL', 'not-a-valid-url'],
    ['leading/trailing whitespace', ' https://fcm.googleapis.com/fcm/send/abc '],
  ];

  fetchCalls.length = 0;
  for (const [label, endpoint] of badEndpoints) {
    const resp = await worker.fetch(
      req('/?action=push-subscribe', {
        user: 'u-staff',
        method: 'POST',
        body: { endpoint, p256dh, auth },
      }),
      env,
      ctx
    );
    eq(resp.status, 400, `rejects ${label} with HTTP 400`);
  }
  const stored = db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n;
  eq(stored, 0, 'no rejected endpoints were stored in push_subscriptions');
  eq(fetchCalls.length, 0, 'no outbound fetch was triggered during rejected subscriptions');
}

// ── 2. push-subscribe accepts all allowlisted Web Push service hosts ────────
console.log('push-subscribe endpoint validation (accept allowlisted hosts)');
{
  const { db, env } = makeEnv(repo);
  const validForStaff = [
    ['FCM', 'https://fcm.googleapis.com/fcm/send/tok-1'],
    ['Mozilla updates', 'https://updates.push.services.mozilla.com/wpush/v2/tok-2'],
    ['Mozilla subdomain', 'https://alt.push.services.mozilla.com/wpush/v2/tok-3'],
    ['Apple Safari', 'https://web.push.apple.com/tok-4'],
    ['Windows WNS', 'https://wns2-bl2p.notify.windows.com/w/?token=tok-5'],
  ];
  for (const [label, endpoint] of validForStaff) {
    const resp = await worker.fetch(
      req('/?action=push-subscribe', {
        user: 'u-staff',
        method: 'POST',
        body: { endpoint, p256dh, auth },
      }),
      env,
      ctx
    );
    eq(resp.status, 200, `accepts ${label} endpoint`);
  }
  // Additional allowlisted hosts on a second user (u-staff is now at 5-device cap)
  const validForMgr = [
    ['Samsung push', 'https://us-east.push.samsungosp.com/tok-6'],
    ['FCM explicit default port 443', 'https://fcm.googleapis.com:443/fcm/send/tok-7'],
  ];
  for (const [label, endpoint] of validForMgr) {
    const resp = await worker.fetch(
      req('/?action=push-subscribe', {
        user: 'u-mgr1',
        method: 'POST',
        body: { endpoint, p256dh, auth },
      }),
      env,
      ctx
    );
    eq(resp.status, 200, `accepts ${label} endpoint`);
  }
  eq(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 7, 'all 7 allowlisted endpoints stored');
}

// ── 3. Cross-user ownership protection in push-subscribe ────────────────────
console.log('push-subscribe ownership scoping');
{
  const { db, env } = makeEnv(repo);
  const sharedEndpoint = 'https://fcm.googleapis.com/fcm/send/mgr1-device';

  const r1 = await worker.fetch(
    req('/?action=push-subscribe', {
      user: 'u-mgr1',
      method: 'POST',
      body: { endpoint: sharedEndpoint, p256dh, auth, userAgent: 'MgrBrowser/1.0' },
    }),
    env,
    ctx
  );
  eq(r1.status, 200, 'u-mgr1 subscribes endpoint');

  // Another user tries to claim the same endpoint
  const r2 = await worker.fetch(
    req('/?action=push-subscribe', {
      user: 'u-staff',
      method: 'POST',
      body: { endpoint: sharedEndpoint, p256dh: p256dh2, auth: auth2, userAgent: 'StaffBrowser/1.0' },
    }),
    env,
    ctx
  );
  eq(r2.status, 409, 'u-staff cannot reassign u-mgr1 subscription row (HTTP 409)');

  const rowAfterAttack = db.prepare('SELECT user_id, p256dh, auth, user_agent FROM push_subscriptions WHERE endpoint = ?').get(sharedEndpoint);
  eq(rowAfterAttack.user_id, 'u-mgr1', 'row owner remains u-mgr1');
  eq(rowAfterAttack.p256dh, p256dh, 'row p256dh unchanged after cross-user attempt');
  eq(rowAfterAttack.auth, auth, 'row auth unchanged after cross-user attempt');

  // Same user re-subscribes with rotated keys -> allowed
  const r3 = await worker.fetch(
    req('/?action=push-subscribe', {
      user: 'u-mgr1',
      method: 'POST',
      body: { endpoint: sharedEndpoint, p256dh: p256dh2, auth: auth2, userAgent: 'MgrBrowser/2.0' },
    }),
    env,
    ctx
  );
  eq(r3.status, 200, 'u-mgr1 can re-subscribe and update their own endpoint');
  const rowAfterSelfUpdate = db.prepare('SELECT user_id, p256dh, auth, user_agent FROM push_subscriptions WHERE endpoint = ?').get(sharedEndpoint);
  eq(rowAfterSelfUpdate.user_id, 'u-mgr1', 'row owner stays u-mgr1 after self update');
  eq(rowAfterSelfUpdate.p256dh, p256dh2, 'row p256dh updated on self re-subscribe');
  eq(rowAfterSelfUpdate.auth, auth2, 'row auth updated on self re-subscribe');
}

// ── 4. Defense-in-depth in sendWebPush & scoped deletion in push-test ───────
console.log('sendWebPush defense-in-depth and push-test scoped deletion');
{
  const { db, env } = makeEnv(repo);
  env.VAPID_PUBLIC_KEY = VAPID_PUBLIC_KEY;
  env.VAPID_PRIVATE_KEY = VAPID_PRIVATE_KEY;
  env.VAPID_SUBJECT = 'mailto:test@example.com';

  // Seed legacy/poisoned rows directly into DB for u-staff
  db.prepare('INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)')
    .run('bad-1', 'u-staff', 'http://127.0.0.1:9/push-ssrf-canary', p256dh, auth, '2026-01-01');
  db.prepare('INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)')
    .run('bad-2', 'u-staff', 'https://evil.example.com/hook', p256dh, auth, '2026-01-01');

  fetchCalls.length = 0;
  const respBad = await worker.fetch(
    req('/?action=push-test', { user: 'u-staff', method: 'POST' }),
    env,
    ctx
  );
  const bodyBad = await respBad.json();
  eq(respBad.status, 200, 'push-test completes even when stored endpoints fail validation');
  eq([bodyBad.sent, bodyBad.failed], [0, 2], 'sendWebPush rejects both non-allowlisted endpoints');
  eq(fetchCalls.length, 0, 'sendWebPush makes zero outbound fetch calls for non-allowlisted endpoints');

  // Now verify scoped deletion on 410 Gone in push-test
  const validEndpoint = 'https://fcm.googleapis.com/fcm/send/expired-mgr1';
  const otherEndpoint = 'https://fcm.googleapis.com/fcm/send/active-admin';
  db.prepare('INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)')
    .run('exp-1', 'u-mgr1', validEndpoint, p256dh, auth, '2026-01-01');
  db.prepare('INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)')
    .run('ok-1', 'u-admin', otherEndpoint, p256dh, auth, '2026-01-01');

  const sqls = recordStatements(env);
  fetchCalls.length = 0;
  mockPushStatus = 410;
  const respExp = await worker.fetch(
    req('/?action=push-test', { user: 'u-mgr1', method: 'POST' }),
    env,
    ctx
  );
  const bodyExp = await respExp.json();
  eq(respExp.status, 200, 'push-test handles 410 Gone');
  eq([bodyExp.sent, bodyExp.expired, bodyExp.failed], [0, 1, 0], 'push-test reports 1 expired subscription');
  eq(fetchCalls.length, 1, 'sendWebPush sends to allowlisted endpoint');
  eq(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint = ?').get(validEndpoint).n, 0, 'expired subscription removed');
  eq(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint = ?').get(otherEndpoint).n, 1, 'other user subscription untouched');
  const deleteSqls = sqls.filter(s => /DELETE\s+FROM\s+push_subscriptions/i.test(s));
  ok(deleteSqls.length === 1 && /AND\s+user_id\s*=\s*\?/i.test(deleteSqls[0]), 'push-test DELETE query is scoped by user_id = ?');
}

// ── 5. wrangler.toml runtime SSRF flag check ────────────────────────────────
console.log('wrangler.toml global_fetch_strictly_public');
{
  const toml = fs.readFileSync(path.join(repo, 'wrangler.toml'), 'utf8');
  const stagingIdx = toml.indexOf('[env.staging]');
  ok(stagingIdx > 0, 'wrangler.toml has [env.staging] section');
  const topSection = toml.slice(0, stagingIdx);
  const stagingSection = toml.slice(stagingIdx);
  ok(/compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"[^\]]*\]/.test(topSection),
    'top-level wrangler.toml sets global_fetch_strictly_public');
  ok(/compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"[^\]]*\]/.test(stagingSection),
    '[env.staging] in wrangler.toml sets global_fetch_strictly_public');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
