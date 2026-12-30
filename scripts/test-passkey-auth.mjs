// Regression tests for WebAuthn passkey authentication & registration checks:
//   1. User Verification (UV, 0x04) and User Presence (UP, 0x01) flags enforced
//      on both passkey-auth-finish and passkey-register-finish.
//   2. Monotonic signature counter progression enforced on passkey-auth-finish
//      while preserving 0 -> 0 synced passkeys (iCloud Keychain / Google PM).
//   3. Localhost WebAuthn origins rejected in production (APP_ORIGIN unset) and
//      permitted in staging (APP_ORIGIN set) on both register and auth finish.
//   4. What a device is asked for (2026-12-30): a passkey it can find by itself, in either signature kind (Windows
//      Hello often has only RS256); two tries open at once each finish; a removed passkey is told apart.
//   5. One answer signs in once (2026-12-30), sent twice at the same instant or again before KV has caught up.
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
blockNetwork();

const b64url = (buf) => Buffer.from(buf).toString('base64url');

// Minimal CBOR encoder for WebAuthn attestationObject & COSE keys.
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

// Convert IEEE P1363 (r||s, 64 bytes for P-256) signature from WebCrypto to DER
// so worker.js's derToP1363() decodes it cleanly.
function p1363ToDer(sig) {
  const encodeInt = (raw) => {
    let i = 0;
    while (i < raw.length - 1 && raw[i] === 0) i++;
    let slice = raw.subarray(i);
    if (slice[0] & 0x80) slice = Buffer.concat([Buffer.from([0x00]), slice]);
    return Buffer.concat([Buffer.from([0x02, slice.length]), slice]);
  };
  const r = encodeInt(sig.subarray(0, 32));
  const s = encodeInt(sig.subarray(32, 64));
  return Buffer.concat([Buffer.from([0x30, r.length + s.length]), r, s]);
}

async function generatePasskeyPair() {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const coseKey = cborMap([
    [cborInt(1), cborInt(2)],
    [cborInt(3), cborInt(-7)],
    [cborInt(-1), cborInt(1)],
    [cborInt(-2), cborBytes(x)],
    [cborInt(-3), cborBytes(y)],
  ]);
  return { privateKey: kp.privateKey, coseKey };
}

// The Windows Hello kind: an RSA key, and a signature that is not DER-wrapped.
async function generateRsaPair() {
  const kp = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.from([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const coseKey = cborMap([
    [cborInt(1), cborInt(3)],
    [cborInt(3), cborInt(-257)],
    [cborInt(-1), cborBytes(Buffer.from(jwk.n, 'base64url'))],
    [cborInt(-2), cborBytes(Buffer.from(jwk.e, 'base64url'))],
  ]);
  return { privateKey: kp.privateKey, coseKey };
}

function makeTestEnv({ staging = false } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'schema.sql'), 'utf8'));
  if (staging) {
    env.APP_ORIGIN = 'https://staging.retjghub.com';
    env.API_ORIGIN = 'https://api-staging.retjghub.com';
  }
  return { db, env };
}

function seedCredential(db, { userId = 'u-su', credId, coseKey, signCount = 5 }) {
  db.prepare(
    'INSERT INTO webauthn_credentials (id, user_id, credential_id, public_key_cose, sign_count, created_at, device_name) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('wc-1', userId, credId, b64url(coseKey), signCount, new Date().toISOString(), 'Test Key');
}

// What a device sends back after passkey-auth-begin: a signed answer, ready to post.
async function signAnswer({ env, credId, privateKey, flags = 0x05, signCount = 6, origin = 'https://www.retjghub.com' }) {
  // Two sign-ins in one millisecond look like one answer used twice. A person can't do that; this script can.
  await new Promise(r => setTimeout(r, 3));
  const beginRes = await worker.fetch(req('/?action=passkey-auth-begin', {
    method: 'POST',
    body: {},
  }), env, ctx);
  eq(beginRes.status, 200, 'passkey-auth-begin → 200');
  const { challenge } = await beginRes.json();

  const clientDataJSON = Buffer.from(JSON.stringify({
    type: 'webauthn.get',
    challenge,
    origin,
  }));
  const rpIdHash = crypto.createHash('sha256').update('retjghub.com').digest();
  const scBuf = Buffer.alloc(4);
  scBuf.writeUInt32BE(signCount, 0);
  const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), scBuf]);
  const clientDataHash = crypto.createHash('sha256').update(clientDataJSON).digest();
  const signedData = Buffer.concat([authData, clientDataHash]);
  const rsa = privateKey.algorithm.name !== 'ECDSA';
  const rawSig = Buffer.from(await crypto.subtle.sign(
    rsa ? 'RSASSA-PKCS1-v1_5' : { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    signedData
  ));
  const derSig = rsa ? rawSig : p1363ToDer(rawSig);

  return {
    id: credId,
    response: {
      clientDataJSON: b64url(clientDataJSON),
      authenticatorData: b64url(authData),
      signature: b64url(derSig),
    },
  };
}
const sendAnswer = (env, body) => worker.fetch(req('/?action=passkey-auth-finish', { method: 'POST', body }), env, ctx);

async function runAssertion({ db, env, credId, ...how }) {
  const res = await sendAnswer(env, await signAnswer({ env, credId, ...how }));
  const row = db.prepare('SELECT sign_count FROM webauthn_credentials WHERE credential_id = ?').get(credId);
  return {
    status: res.status,
    setCookie: res.headers.get('Set-Cookie'),
    body: await res.json(),
    storedSignCount: row ? Number(row.sign_count) : null,
  };
}

async function runRegistration({ env, user = 'u-su', credIdBytes, coseKey, flags = 0x45, origin = 'https://www.retjghub.com', challenge: given }) {
  const cookieName = (env.API_ORIGIN && env.API_ORIGIN.includes('staging')) ? 'session_staging' : 'session';
  const authedReq = (pathUrl, body) => new Request('https://api.retjghub.com' + pathUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `${cookieName}=sess-${user}` },
    body: JSON.stringify(body),
  });
  let challenge = given;
  if (!challenge) {
    const beginRes = await worker.fetch(authedReq('/?action=passkey-register-begin', { deviceName: 'Test Device' }), env, ctx);
    eq(beginRes.status, 200, 'passkey-register-begin → 200');
    ({ challenge } = await beginRes.json());
  }

  const rpIdHash = crypto.createHash('sha256').update('retjghub.com').digest();
  const signCount = Buffer.alloc(4);
  const aaguid = Buffer.alloc(16);
  const credIdLen = Buffer.from([(credIdBytes.length >> 8) & 0xff, credIdBytes.length & 0xff]);
  const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), signCount, aaguid, credIdLen, credIdBytes, coseKey]);
  const attestationObject = cborMap([
    [cborText('fmt'), cborText('none')],
    [cborText('attStmt'), cborMap([])],
    [cborText('authData'), cborBytes(authData)],
  ]);
  const clientDataJSON = b64url(JSON.stringify({
    type: 'webauthn.create',
    challenge,
    origin,
  }));
  const res = await worker.fetch(authedReq('/?action=passkey-register-finish', {
    id: b64url(credIdBytes),
    response: {
      clientDataJSON,
      attestationObject: b64url(attestationObject),
    },
  }), env, ctx);
  return { status: res.status, body: await res.json() };
}

const keyPair = await generatePasskeyPair();
const credId = b64url(Buffer.from('test-passkey-auth-cred-01'));

// ── 1. Control: valid UP+UV login with strictly increasing signCount ─────────
{
  const { db, env } = makeTestEnv({ staging: false });
  seedCredential(db, { credId, coseKey: keyPair.coseKey, signCount: 5 });
  const r = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey, flags: 0x05, signCount: 6, origin: 'https://www.retjghub.com' });
  eq(r.status, 200, 'valid UP+UV assertion with signCount 5 -> 6 returns 200');
  ok(r.setCookie && r.setCookie.includes('session='), 'valid assertion mints session cookie');
  eq(r.storedSignCount, 6, 'stored sign_count updated to 6');
}

// ── 2. UV flag unset (flags = 0x01, UP only) is rejected with 400 ────────────
{
  const { db, env } = makeTestEnv({ staging: false });
  seedCredential(db, { credId, coseKey: keyPair.coseKey, signCount: 5 });
  const r = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey, flags: 0x01, signCount: 6, origin: 'https://www.retjghub.com' });
  eq(r.status, 400, 'assertion missing UV flag (0x01) returns 400');
  ok(!r.setCookie || !r.setCookie.includes('session='), 'UV-unset assertion does not mint session cookie');
  eq(r.storedSignCount, 5, 'UV-unset assertion leaves stored sign_count unchanged (5)');
}

// ── 3. UP flag unset (flags = 0x04, UV only) is rejected with 400 ────────────
{
  const { db, env } = makeTestEnv({ staging: false });
  seedCredential(db, { credId, coseKey: keyPair.coseKey, signCount: 5 });
  const r = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey, flags: 0x04, signCount: 6, origin: 'https://www.retjghub.com' });
  eq(r.status, 400, 'assertion missing UP flag (0x04) returns 400');
  ok(!r.setCookie || !r.setCookie.includes('session='), 'UP-unset assertion does not mint session cookie');
  eq(r.storedSignCount, 5, 'UP-unset assertion leaves stored sign_count unchanged (5)');
}

// ── 4. signCount regression (1 <= 5), equal (5 <= 5), and drop to 0 (0 <= 5) ─
{
  for (const badCount of [1, 5, 0]) {
    const { db, env } = makeTestEnv({ staging: false });
    seedCredential(db, { credId, coseKey: keyPair.coseKey, signCount: 5 });
    const r = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey, flags: 0x05, signCount: badCount, origin: 'https://www.retjghub.com' });
    eq(r.status, 400, `signCount ${badCount} <= stored 5 returns 400`);
    ok(!r.setCookie || !r.setCookie.includes('session='), `signCount ${badCount} <= 5 does not mint session cookie`);
    eq(r.storedSignCount, 5, `signCount ${badCount} <= 5 leaves stored sign_count at 5`);
  }
}

// ── 5. Synced passkeys: 0 -> 0 remains allowed, and 0 -> 1 advances counter ──
{
  const { db, env } = makeTestEnv({ staging: false });
  seedCredential(db, { credId, coseKey: keyPair.coseKey, signCount: 0 });
  const r0 = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey, flags: 0x05, signCount: 0, origin: 'https://www.retjghub.com' });
  eq(r0.status, 200, 'synced passkey signCount 0 -> 0 returns 200');
  ok(r0.setCookie && r0.setCookie.includes('session='), 'synced passkey 0 -> 0 mints session cookie');
  eq(r0.storedSignCount, 0, 'synced passkey 0 -> 0 keeps sign_count at 0');

  const r1 = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey, flags: 0x05, signCount: 1, origin: 'https://www.retjghub.com' });
  eq(r1.status, 200, 'signCount 0 -> 1 returns 200');
  eq(r1.storedSignCount, 1, 'signCount 0 -> 1 updates stored sign_count to 1');
}

// ── 6. localhost origin rejected in production, accepted in staging ──────────
{
  for (const localOrigin of ['http://localhost:8080', 'http://127.0.0.1:8788']) {
    const prod = makeTestEnv({ staging: false });
    seedCredential(prod.db, { credId, coseKey: keyPair.coseKey, signCount: 5 });
    const rProd = await runAssertion({ ...prod, credId, privateKey: keyPair.privateKey, flags: 0x05, signCount: 6, origin: localOrigin });
    eq(rProd.status, 400, `auth-finish rejects ${localOrigin} in production`);
    ok(!rProd.setCookie || !rProd.setCookie.includes('session='), `auth-finish with ${localOrigin} in prod does not mint session`);
    eq(rProd.storedSignCount, 5, `auth-finish with ${localOrigin} in prod leaves sign_count unchanged`);

    const stg = makeTestEnv({ staging: true });
    seedCredential(stg.db, { credId, coseKey: keyPair.coseKey, signCount: 5 });
    const rStg = await runAssertion({ ...stg, credId, privateKey: keyPair.privateKey, flags: 0x05, signCount: 6, origin: localOrigin });
    eq(rStg.status, 200, `auth-finish accepts ${localOrigin} in staging`);
    ok(rStg.setCookie && rStg.setCookie.includes('session_staging='), `auth-finish with ${localOrigin} in staging mints session`);
    eq(rStg.storedSignCount, 6, `auth-finish with ${localOrigin} in staging updates sign_count`);
  }
}

// ── 7. Production allowlisted origins continue to work ───────────────────────
{
  for (const origin of ['https://www.retjghub.com', 'https://retjghub.com', 'https://staging.retjghub.com']) {
    const { db, env } = makeTestEnv({ staging: false });
    seedCredential(db, { credId, coseKey: keyPair.coseKey, signCount: 5 });
    const r = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey, flags: 0x05, signCount: 6, origin });
    eq(r.status, 200, `auth-finish accepts allowlisted origin ${origin} in production`);
  }
}

// ── 8. passkey-register-finish enforces UP, UV, and non-prod localhost gate ──
{
  const prod = makeTestEnv({ staging: false });
  const rNoUv = await runRegistration({ env: prod.env, credIdBytes: Buffer.from('reg-no-uv'), coseKey: keyPair.coseKey, flags: 0x41 });
  eq(rNoUv.status, 400, 'register-finish rejects missing UV flag (0x41)');

  const rNoUp = await runRegistration({ env: prod.env, credIdBytes: Buffer.from('reg-no-up'), coseKey: keyPair.coseKey, flags: 0x44 });
  eq(rNoUp.status, 400, 'register-finish rejects missing UP flag (0x44)');

  const rProdLocal = await runRegistration({ env: prod.env, credIdBytes: Buffer.from('reg-prod-local'), coseKey: keyPair.coseKey, flags: 0x45, origin: 'http://localhost:8080' });
  eq(rProdLocal.status, 400, 'register-finish rejects localhost origin in production');

  const rProdOk = await runRegistration({ env: prod.env, credIdBytes: Buffer.from('reg-prod-ok'), coseKey: keyPair.coseKey, flags: 0x45, origin: 'https://www.retjghub.com' });
  eq(rProdOk.status, 200, 'register-finish accepts UP+UV+AT from production origin');

  const stg = makeTestEnv({ staging: true });
  const rStgLocal = await runRegistration({ env: stg.env, credIdBytes: Buffer.from('reg-stg-local'), coseKey: keyPair.coseKey, flags: 0x45, origin: 'http://localhost:8080' });
  eq(rStgLocal.status, 200, 'register-finish accepts localhost origin in staging');
}

// ── 9. What a device is asked to make ────────────────────────────────────────
const begin = async (env, user = 'u-su', deviceName = 'Test Device') => (await worker.fetch(
  req('/?action=passkey-register-begin', { method: 'POST', user, body: { deviceName } }), env, ctx)).json();
{
  const { env } = makeTestEnv();
  const opts = await begin(env);
  eq(JSON.stringify(opts.pubKeyCredParams.map(p => p.alg)), '[-7,-257]', 'ES256 first, then RS256 for Windows Hello');
  // passkey-auth-begin names no credentials, so one the device cannot find by itself could never sign anyone in.
  eq(opts.authenticatorSelection.residentKey, 'required', 'the passkey must be one the device can find by itself');
  eq(opts.authenticatorSelection.requireResidentKey, true, 'the same, for a browser that only reads the older name');
}

// ── 10. A Windows Hello (RS256) passkey registers and signs in ───────────────
{
  const { db, env } = makeTestEnv();
  const rsa = await generateRsaPair(), credIdBytes = Buffer.from('windows-hello-cred');
  eq((await runRegistration({ env, credIdBytes, coseKey: rsa.coseKey })).status, 200, 'an RS256 passkey registers');
  const good = await runAssertion({ db, env, credId: b64url(credIdBytes), privateKey: rsa.privateKey, signCount: 1 });
  eq(good.status, 200, 'and signs in');
  ok(good.setCookie && good.setCookie.includes('session='), 'with a session');
  const other = await generateRsaPair();
  const bad = await runAssertion({ db, env, credId: b64url(credIdBytes), privateKey: other.privateKey, signCount: 2 });
  eq(bad.status, 400, "another RSA key's signature is refused");
  ok(!bad.setCookie, 'and gets no session');
}

// ── 11. Two tries at once each finish; a challenge is one person's and works once ──
{
  const { db, env } = makeTestEnv();
  const first = await begin(env, 'u-su', 'x'.repeat(200)), second = await begin(env, 'u-su', { not: 'text' });
  const reg = (name, challenge, user) => runRegistration({ env, user, credIdBytes: Buffer.from(name), coseKey: keyPair.coseKey, challenge });
  eq((await reg('someone-else', first.challenge, 'u-staff')).status, 400, "another person's challenge is refused");
  eq((await reg('try-one', first.challenge)).status, 200, 'the first try still finishes after a second one started');
  eq((await reg('try-two', second.challenge)).status, 200, 'and so does the second');
  eq((await reg('try-three', first.challenge)).status, 400, 'a challenge works once');
  const names = db.prepare('SELECT device_name n FROM webauthn_credentials ORDER BY rowid').all().map(r => r.n);
  eq(names[0].length, 60, 'a very long device name is cut');
  eq(typeof names[1], 'string', 'a device name that is not text is still saved as text');
}

// ── 12. A removed passkey is told apart from a suspended account ─────────────
{
  const { db, env } = makeTestEnv();
  const gone = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey });
  eq(`${gone.status} ${gone.body.code}`, '401 UNKNOWN_PASSKEY', 'a passkey the Hub does not know gets the code that makes the phone forget it');
  seedCredential(db, { credId, coseKey: keyPair.coseKey });
  db.prepare("UPDATE users SET status = 'suspended' WHERE id = 'u-su'").run();
  const off = await runAssertion({ db, env, credId, privateKey: keyPair.privateKey });
  eq(`${off.status} ${off.body.code}`, '401 undefined', "a suspended account is refused, and its passkey is kept");
  ok(!off.setCookie, 'a suspended account gets no session');
}

// ── 13. One answer signs in once ─────────────────────────────────────────────
// Counter 0 throughout: a synced passkey (iCloud, Google) never counts up, so the counter check can't catch a repeat.
{
  const fresh = () => {
    const t = makeTestEnv();
    seedCredential(t.db, { credId, coseKey: keyPair.coseKey, signCount: 0 });
    t.sign = () => signAnswer({ env: t.env, credId, privateKey: keyPair.privateKey, signCount: 0 });
    t.sessions = () => Number(t.db.prepare("SELECT COUNT(*) n FROM sessions WHERE id NOT LIKE 'sess-%'").get().n);
    return t;
  };
  const statuses = async (sent) => (await Promise.all(sent)).map(r => r.status).sort().join();

  const together = fresh(), twice = await together.sign();
  eq(await statuses([sendAnswer(together.env, twice), sendAnswer(together.env, twice)]), '200,400', 'the same answer twice at once is accepted once');
  eq(together.sessions(), 1, 'and makes one session');

  // KV can go on returning a deleted key for about a minute, so a later copy may still find the challenge there.
  const late = fresh(), again = await late.sign();
  late.env.SALES_SNAPSHOTS.delete = async () => {};
  eq((await sendAnswer(late.env, again)).status, 200, 'an answer is accepted');
  const copy = await sendAnswer(late.env, again);
  eq(copy.status, 400, 'a later copy is refused even while KV still has the challenge');
  ok(!copy.headers.get('Set-Cookie'), 'and gets no session');
  eq((await sendAnswer(late.env, await late.sign())).status, 200, 'the next real sign-in works');

  // If the write that spends the answer fails, nobody can say it was not used before.
  const broken = fresh(), unspent = await broken.sign();
  broken.db.exec("CREATE TRIGGER no_spend BEFORE UPDATE ON webauthn_credentials BEGIN SELECT RAISE(FAIL, 'database down'); END");
  eq((await sendAnswer(broken.env, unspent)).status, 400, 'an answer that cannot be marked used is refused');
  eq(broken.sessions(), 0, 'and makes no session');

  // During a deploy the old worker may start a sign-in that the new one finishes. Its challenge says only '1'.
  const deploy = fresh(), started = await deploy.sign();
  const { challenge } = JSON.parse(Buffer.from(started.response.clientDataJSON, 'base64url'));
  await deploy.env.SALES_SNAPSHOTS.put(`webauthn:auth:${challenge}`, '1');
  deploy.db.prepare('UPDATE webauthn_credentials SET last_used = ?').run(new Date(Date.now() - 3600000).toISOString());
  eq(await statuses([sendAnswer(deploy.env, started), sendAnswer(deploy.env, started)]), '200,400', "a sign-in the old worker started finishes, once");
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
