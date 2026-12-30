// Passkey registration cannot overwrite an existing credential_id, and
// passkey-auth-begin never leaks credential IDs for an unauthenticated email.
//
// WHAT THIS PROTECTS:
//   1. passkey-register-finish previously ran INSERT OR REPLACE INTO
//      webauthn_credentials against `credential_id TEXT NOT NULL UNIQUE`, so any
//      signed-in non-associate user could delete and overwrite another user's
//      passkey by registering the same credential_id.
//   2. passkey-auth-begin previously accepted an unauthenticated `email` and
//      returned that active user's credential_id values in `allowCredentials`,
//      allowing unauthenticated user/credential enumeration.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, req, ctx, blockNetwork } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const worker = await loadWorker(repo);
const { db, env } = makeEnv(repo);
// Load webauthn_credentials from schema.sql (worker-harness.mjs omits it).
db.exec(fs.readFileSync(path.join(repo, 'schema.sql'), 'utf8'));
blockNetwork();

const b64url = (buf) => Buffer.from(buf).toString('base64url');

// Minimal CBOR encoder for the subset WebAuthn attestationObject & COSE keys need.
function cborUint(major, n) {
  const mt = major << 5;
  if (n < 24) return Uint8Array.from([mt | n]);
  if (n < 256) return Uint8Array.from([mt | 24, n]);
  if (n < 65536) return Uint8Array.from([mt | 25, n >> 8, n & 0xff]);
  throw new Error(`CBOR int too large: ${n}`);
}
function cborInt(n) {
  return n >= 0 ? cborUint(0, n) : cborUint(1, -1 - n);
}
function cborBytes(bytes) {
  return Buffer.concat([cborUint(2, bytes.length), Buffer.from(bytes)]);
}
function cborText(str) {
  const b = Buffer.from(str, 'utf8');
  return Buffer.concat([cborUint(3, b.length), b]);
}
function cborMap(entries) {
  return Buffer.concat([cborUint(5, entries.length), ...entries.flat()]);
}

async function makeCoseP256PublicKey() {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  // COSE_Key map: { 1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y }
  return cborMap([
    [cborInt(1), cborInt(2)],
    [cborInt(3), cborInt(-7)],
    [cborInt(-1), cborInt(1)],
    [cborInt(-2), cborBytes(x)],
    [cborInt(-3), cborBytes(y)],
  ]);
}

async function buildRegistrationPayload(challenge, credIdBytes, coseKeyBytes) {
  const rpIdHash = crypto.createHash('sha256').update('retjghub.com').digest();
  const flags = Buffer.from([0x45]); // UP (0x01) | UV (0x04) | AT (0x40)
  const signCount = Buffer.alloc(4);
  const aaguid = Buffer.alloc(16);
  const credIdLen = Buffer.from([(credIdBytes.length >> 8) & 0xff, credIdBytes.length & 0xff]);
  const authData = Buffer.concat([rpIdHash, flags, signCount, aaguid, credIdLen, credIdBytes, coseKeyBytes]);
  const attestationObject = cborMap([
    [cborText('fmt'), cborText('none')],
    [cborText('attStmt'), cborMap([])],
    [cborText('authData'), cborBytes(authData)],
  ]);
  const clientDataJSON = b64url(JSON.stringify({
    type: 'webauthn.create',
    challenge,
    origin: 'https://www.retjghub.com',
  }));
  return {
    id: b64url(credIdBytes),
    response: {
      clientDataJSON,
      attestationObject: b64url(attestationObject),
    },
  };
}

async function beginRegistration(user) {
  const res = await worker.fetch(req('/?action=passkey-register-begin', {
    method: 'POST',
    user,
    body: { deviceName: `Device for ${user}` },
  }), env, ctx);
  eq(res.status, 200, `passkey-register-begin for ${user} → 200`);
  return res.json();
}

const canaryCredBytes = Buffer.from('canary-credential-id-for-u-su-01');
const canaryCredId = b64url(canaryCredBytes);
const victimCoseKey = await makeCoseP256PublicKey();
const attackerCoseKey = await makeCoseP256PublicKey();

// ── 1. Seed a passkey for u-su via the real registration flow ────────────────
{
  const begin = await beginRegistration('u-su');
  const payload = await buildRegistrationPayload(begin.challenge, canaryCredBytes, victimCoseKey);
  const finishRes = await worker.fetch(req('/?action=passkey-register-finish', {
    method: 'POST',
    user: 'u-su',
    body: payload,
  }), env, ctx);
  eq(finishRes.status, 200, 'u-su initial passkey registration → 200');
  const rows = db.prepare('SELECT id, user_id, credential_id, public_key_cose FROM webauthn_credentials WHERE user_id = ?').all('u-su');
  eq(rows.length, 1, 'u-su has 1 passkey row');
  eq(rows[0]?.credential_id, canaryCredId, 'stored credential_id matches canary');
}

const originalVictimRow = db.prepare('SELECT id, user_id, credential_id, public_key_cose FROM webauthn_credentials WHERE user_id = ?').get('u-su');

// ── 2. Unauthenticated passkey-auth-begin never returns allowCredentials ─────
{
  const authBeginRes = await worker.fetch(req('/?action=passkey-auth-begin', {
    method: 'POST',
    body: { email: 'bhoward@bargainlane.com' },
  }), env, ctx);
  eq(authBeginRes.status, 200, 'passkey-auth-begin with email → 200');
  const authBegin = await authBeginRes.json();
  ok(Array.isArray(authBegin.allowCredentials), 'allowCredentials is an array');
  eq(authBegin.allowCredentials.length, 0, 'passkey-auth-begin with victim email returns empty allowCredentials');
  const returnedIds = authBegin.allowCredentials.map(c => c.id);
  ok(!returnedIds.includes(canaryCredId), 'victim credential_id is not leaked');
  ok(typeof authBegin.challenge === 'string' && authBegin.challenge.length > 0, 'still returns a challenge');
  eq(authBegin.rpId, 'retjghub.com', 'still returns rpId');

  // Calling with {} (discoverable credentials, as index.html does) works identically.
  const emptyRes = await worker.fetch(req('/?action=passkey-auth-begin', {
    method: 'POST',
    body: {},
  }), env, ctx);
  eq(emptyRes.status, 200, 'passkey-auth-begin with {} → 200');
  const emptyBody = await emptyRes.json();
  eq(emptyBody.allowCredentials?.length, 0, 'passkey-auth-begin with {} returns empty allowCredentials');
}

// ── 3. Cross-user duplicate credential_id registration is rejected with 409 ──
{
  const begin = await beginRegistration('u-staff');
  const payload = await buildRegistrationPayload(begin.challenge, canaryCredBytes, attackerCoseKey);
  const regFinishRes = await worker.fetch(req('/?action=passkey-register-finish', {
    method: 'POST',
    user: 'u-staff',
    body: payload,
  }), env, ctx);
  eq(regFinishRes.status, 409, 'u-staff registering u-su credential_id → 409');
  const body = await regFinishRes.json();
  ok(typeof body.error === 'string' && body.error.length > 0, '409 response includes error message');
  ok(!/u-su|bhoward/i.test(body.error), '409 error message is generic and does not leak victim identity');

  const victimRows = db.prepare('SELECT id, user_id, credential_id, public_key_cose FROM webauthn_credentials WHERE user_id = ?').all('u-su');
  eq(victimRows.length, 1, 'u-su still has 1 passkey row after overwrite attempt');
  eq(victimRows[0]?.id, originalVictimRow.id, 'u-su row id is unchanged');
  eq(victimRows[0]?.public_key_cose, originalVictimRow.public_key_cose, 'u-su public key is unchanged');

  const staffRows = db.prepare('SELECT id FROM webauthn_credentials WHERE user_id = ?').all('u-staff');
  eq(staffRows.length, 0, 'u-staff has 0 passkey rows after rejected overwrite');
}

// ── 4. Same-user duplicate credential_id registration is also rejected (409) ─
{
  const begin = await beginRegistration('u-su');
  const payload = await buildRegistrationPayload(begin.challenge, canaryCredBytes, attackerCoseKey);
  const dupRes = await worker.fetch(req('/?action=passkey-register-finish', {
    method: 'POST',
    user: 'u-su',
    body: payload,
  }), env, ctx);
  eq(dupRes.status, 409, 'u-su re-registering same credential_id → 409');
  const victimRows = db.prepare('SELECT id, public_key_cose FROM webauthn_credentials WHERE user_id = ?').all('u-su');
  eq(victimRows.length, 1, 'u-su still has exactly 1 row');
  eq(victimRows[0]?.id, originalVictimRow.id, 'u-su row was not replaced');
  eq(victimRows[0]?.public_key_cose, originalVictimRow.public_key_cose, 'u-su public key was not replaced');
}

// ── 5. Registering a distinct credential_id as u-staff still succeeds ────────
{
  const staffCredBytes = Buffer.from('distinct-credential-id-for-u-staff-01');
  const begin = await beginRegistration('u-staff');
  const payload = await buildRegistrationPayload(begin.challenge, staffCredBytes, attackerCoseKey);
  const okRes = await worker.fetch(req('/?action=passkey-register-finish', {
    method: 'POST',
    user: 'u-staff',
    body: payload,
  }), env, ctx);
  eq(okRes.status, 200, 'u-staff registering a distinct credential_id → 200');
  const staffRows = db.prepare('SELECT credential_id FROM webauthn_credentials WHERE user_id = ?').all('u-staff');
  eq(staffRows.length, 1, 'u-staff now has 1 passkey row');
  eq(staffRows[0]?.credential_id, b64url(staffCredBytes), 'u-staff stored credential_id matches');
}

// ── 6. Non-unique DB errors are NOT masked as HTTP 409 ──────────────────────
{
  const { db: db2, env: env2 } = makeEnv(repo);
  // Deliberately omit webauthn_credentials table so INSERT fails with a non-UNIQUE error.
  await env2.SALES_SNAPSHOTS.put('webauthn:reg:test-challenge-non-unique', JSON.stringify({ userId: 'u-staff', deviceName: 'Test' }));
  const payload = await buildRegistrationPayload('test-challenge-non-unique', Buffer.from('fresh-cred-id-999'), attackerCoseKey);
  const errRes = await worker.fetch(req('/?action=passkey-register-finish', {
    method: 'POST',
    user: 'u-staff',
    body: payload,
  }), env2, ctx);
  ok(errRes.status !== 409, `non-unique DB error does not return 409 (got ${errRes.status})`);
  eq(errRes.status, 400, 'non-unique DB error falls through to existing 400 handler');
  ok(/webauthn_credentials/.test((await errRes.json()).error), 'and it is the database error, not an earlier refusal');
  void db2;
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
