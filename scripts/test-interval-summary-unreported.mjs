// The hourly "Sales Update" push must not report a store nobody has opened today as −100%.
//
// 🔑 WHY. Today's figure only reaches daily_sales when someone opens that store's dashboard
// (snapshot-on-fetch), but the nightly Sheet import has already written today's row with its
// BUDGET. So a store nobody opened read "$0.00 / $6,000.00 -100%", and its budget dragged the
// All Stores headline down with it (report item #2, 2026-11-19). Brian's call 2026-11-20: show
// "—" for those, and an "as of" time for figures older than the last push.
//
// Holland (BL8) is CLOSED and keeps reading −100% against its budget ON PURPOSE (Brian
// 2026-08-11, STORE_CLOSED_FROM), so that is asserted too.
//
// Drives the REAL entry point, worker.scheduled({cron:'0 * * * *'}), with real VAPID and
// subscription keys, and DECRYPTS what was actually pushed (RFC 8291 aes128gcm).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const REPO = process.argv[2] || '.';
const src = fs.readFileSync(path.join(REPO, 'worker.js'), 'utf8');

// 14:00 EDT on a Tuesday, inside the 10:00–20:00 window; BL8 is closed from 2026-07-25.
const PINNED = '2026-08-04T18:00:00Z';
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a) { if (a.length === 0) super(PINNED); else super(...a); }
  static now() { return new RealDate(PINNED).getTime(); }
};

const subtle = globalThis.crypto.subtle;
const enc = s => new TextEncoder().encode(s);
const b64u = b => Buffer.from(b).toString('base64url');
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
async function hkdf(salt, ikm, info, len) {
  const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
async function decrypt(body, sub) {
  const b = new Uint8Array(body);
  const salt = b.slice(0, 16), idlen = b[20], senderPub = b.slice(21, 21 + idlen), ct = b.slice(21 + idlen);
  const sk = await subtle.importKey('raw', senderPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: sk }, sub.priv, 256));
  const ikm = await hkdf(sub.auth, ecdh, cat(enc('WebPush: info\0'), sub.pub, senderPub), 32);
  const cek = await hkdf(salt, ikm, enc('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ct));
  let end = pt.length - 1; while (end >= 0 && pt[end] === 0) end--;   // padding, then the 0x02 delimiter
  return JSON.parse(new TextDecoder().decode(pt.slice(0, end)));
}

const vapid = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const VAPID_PUBLIC_KEY = b64u(new Uint8Array(await subtle.exportKey('raw', vapid.publicKey)));
const VAPID_PRIVATE_KEY = (await subtle.exportKey('jwk', vapid.privateKey)).d;
async function newSub() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  return { priv: kp.privateKey, pub, auth: globalThis.crypto.getRandomValues(new Uint8Array(16)) };
}

const pushed = new Map();   // endpoint -> body
globalThis.fetch = async (u, o = {}) => {
  if (String(u).startsWith('https://fcm.googleapis.com/fcm/send/')) pushed.set(String(u), o.body);
  return new Response('', { status: 201 });
};

const tmp = path.join(os.tmpdir(), `worker-cron-unreported-${src.length}.mjs`);
fs.writeFileSync(tmp, src);
const worker = (await import(pathToFileURL(tmp).href + `?v=${src.length}`)).default;
const today = '2026-08-04';

//  id       role         grant units
const USERS = [['u-su', 'superuser', null], ['u-mgr', 'manager', '["BL2"]']];

async function run(rows) {
  pushed.clear();
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, role TEXT, stores TEXT, status TEXT);
    CREATE TABLE notification_preferences (user_id TEXT PRIMARY KEY, push_enabled INTEGER, interval_summary TEXT);
    CREATE TABLE user_grants (user_id TEXT, business_id TEXT, role TEXT, units TEXT, PRIMARY KEY(user_id,business_id));
    CREATE TABLE daily_sales (id INTEGER PRIMARY KEY AUTOINCREMENT, store TEXT, date TEXT, total REAL, order_count INTEGER,
      budget REAL, auction REAL, snapshot_time TEXT, is_manual_override INTEGER DEFAULT 0, UNIQUE(store, date));
    CREATE TABLE push_subscriptions (id TEXT PRIMARY KEY, user_id TEXT, endpoint TEXT, p256dh TEXT, auth TEXT);
  `);
  for (const r of rows) db.prepare('INSERT INTO daily_sales (store,date,total,budget,auction,snapshot_time) VALUES (?,?,?,?,?,?)')
    .run(r.store, today, r.total ?? null, r.budget ?? null, r.auction ?? null, r.snap ?? null);
  const subs = {};
  for (const [id, role, units] of USERS) {
    db.prepare('INSERT INTO users VALUES (?,?,?,?,?)').run(id, id + '@x.com', role, units, 'active');
    db.prepare('INSERT INTO notification_preferences VALUES (?,?,?)').run(id, 1, '1h');
    if (role !== 'superuser') db.prepare('INSERT INTO user_grants VALUES (?,?,?,?)').run(id, 'bl', role, units);
    subs[id] = await newSub();
    db.prepare('INSERT INTO push_subscriptions VALUES (?,?,?,?,?)').run('s-' + id, id, 'https://fcm.googleapis.com/fcm/send/' + id, b64u(subs[id].pub), b64u(subs[id].auth));
  }
  const env = {
    DB: { prepare(sql) { const mk = p => ({ bind: (...a) => mk(a), all: async () => ({ results: db.prepare(sql).all(...p) }), run: async () => db.prepare(sql).run(...p), first: async () => db.prepare(sql).all(...p)[0] || null }); return mk([]); } },
    VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT: 'mailto:t@e.st',
  };
  const waits = [];
  const ctx = { waitUntil: p => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException: () => {} };
  const realLog = console.log, realErr = console.error, errs = [];
  console.log = () => {};
  console.error = (...a) => errs.push(a.join(' '));
  await worker.scheduled({ cron: '0 * * * *', scheduledTime: Date.now() }, env, ctx);
  await Promise.all(waits);
  console.log = realLog; console.error = realErr;
  const out = { errs };
  for (const [id] of USERS) {
    const body = pushed.get('https://fcm.googleapis.com/fcm/send/' + id);
    out[id] = body ? (await decrypt(body, subs[id])).body.split('\n') : null;
  }
  return out;
}

let fail = 0;
const ok = (n, c, d = '') => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${n}${d ? ' — ' + d : ''}`); if (!c) fail++; };
const line = (lines, label) => (lines || []).find(l => l.startsWith(label + ' ')) || '(no line)';

const mixed = await run([
  { store: 'BL1',  total: 5000, budget: 8000, snap: '2026-08-04T17:55:00.000Z' },   // opened 5 min ago
  { store: 'BL2',  budget: 6000 },                                                   // Sheet plan row only
  { store: 'BL4',  total: 2000, budget: 7000, snap: '2026-08-04T14:10:00.000Z' },   // last opened 10:10 AM
  { store: 'BL8',  budget: 4000 },                                                   // Holland, closed
  // BL14: no row at all
  { store: 'BL16', budget: 5000, auction: 900 },                                     // live sales synced, till never opened
]);
const su = mixed['u-su'], mgr = mixed['u-mgr'];
console.log('superuser push:\n    ' + (su || ['(none)']).join('\n    '));
console.log('manager (BL2 only) push:\n    ' + (mgr || ['(none)']).join('\n    '));
if (!su || !mgr) { console.error('\nFATAL: a push could not be captured — the run was vacuous', mixed.errs.join(' | ')); process.exit(1); }

console.log('\na store nobody opened today reads "—", not -100%:');
ok('South Bend (budget row only) -> "South Bend —"', line(su, 'South Bend') === 'South Bend —', line(su, 'South Bend'));
ok('Battle Creek (no row) -> "Battle Creek —"', line(su, 'Battle Creek') === 'Battle Creek —', line(su, 'Battle Creek'));
ok('🔑 Indy East (live sales synced, till never opened) -> "—": the push shows the TILL total',
   line(su, 'Indy East') === 'Indy East —', line(su, 'Indy East'));
ok('no store line says -100% except Holland', su.filter(l => / -100%/.test(l) && !l.startsWith('Holland')).length === 0,
   su.filter(l => / -100%/.test(l)).join(' | '));

console.log('\nreported stores keep their figures; old ones say when they are from:');
// -37.5 rounds to -37: Math.round, as the push has always rounded.
ok('Coliseum (5 min old) shows its figures with no "as of"', line(su, 'Coliseum') === 'Coliseum $5,000.00 / $8,000.00 -37%', line(su, 'Coliseum'));
ok('🔑 Dupont (last opened 10:10 AM) -> "· as of 10:10 AM"',
   line(su, 'Dupont') === 'Dupont $2,000.00 / $7,000.00 -71% · as of 10:10 AM', line(su, 'Dupont'));

console.log('\nHolland is closed and keeps its −100% (Brian 2026-08-11):');
ok('Holland $0.00 / $4,000.00 -100%', line(su, 'Holland') === 'Holland $0.00 / $4,000.00 -100%', line(su, 'Holland'));

console.log('\nthe All Stores headline only counts stores with figures, and says so:');
ok('🔑 headline = Coliseum + Dupont + Holland, "3 of 6 stores"',
   su[0] === 'All Stores $7,000.00 / $19,000.00 -63% · 3 of 6 stores', su[0]);
ok('a manager whose only store is unopened gets "All Stores —", not -100%',
   mgr[0] === 'All Stores —' && mgr[1] === 'South Bend —', mgr.join(' | '));

const fresh = await run(['BL1', 'BL2', 'BL4', 'BL8', 'BL14', 'BL16'].map((store, i) =>
  store === 'BL8' ? { store, budget: 4000 } : { store, total: 1000 + i, budget: 1500, snap: '2026-08-04T17:58:00.000Z' }));
console.log('\nwhen every store has fresh figures nothing changes:');
ok('no "—", no "as of", no "of 6 stores"', !!fresh['u-su'] && fresh['u-su'].every(l => !/ —$| as of | of 6 stores/.test(l)),
   (fresh['u-su'] || []).join(' | '));

console.log(fail ? `\n${fail} FAILED` : '\nall assertions passed');
process.exit(fail ? 1 : 0);
