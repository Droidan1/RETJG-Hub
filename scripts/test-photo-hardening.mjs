// Code review batch C (2026-12-03): photo-upload / photo-delete without a sign-in, and the two public,
// approval-checked image routes (Bin Preview's /public/v1/img/<previewId>/… and Home Slides'
// /public/v1/img/slide/<slideId>/…).
//
// 1. 🛑 The X-Snapshot-Secret was public in git history. With it alone, photo-upload filled any store's
//    library (and its weekly auto-draft) and photo-delete deleted any photo. Both now need a session;
//    each keeps its own user check (allowedStores; canAccessInventory).
// 2. The image routes: one D1 query instead of three, an ETag with 304s, and the bytes kept in the
//    Workers Cache API for ≤ 60 s. 🛑 The approval check still runs FIRST on every request, so a
//    pulled, ended or rejected photo is a 404 (never a 304, never a cached 200).
//
// Drives the real worker.fetch over the harness's sqlite D1 and in-memory R2 (never production: CLAUDE.md
// rule 3). caches.default is a strict in-memory stand-in: keyed by URL, GET 200 responses only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, blockNetwork } from './lib/worker-harness.mjs';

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
for (const f of ['migration-020.sql', 'migration-021.sql', 'migration-080.sql', 'migration-093.sql', 'migration-094.sql', 'migration-096.sql']) {
  db.exec(fs.readFileSync(path.join(repo, f), 'utf8'));
}
applyMigrationAlters(db, repo);

// ── The clock ───────────────────────────────────────────────────────────────
let NOW = Date.parse('2026-12-10T15:00:00Z');
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };

// ── A strict stand-in for caches.default ────────────────────────────────────
const CACHE = { map: new Map(), puts: 0, matches: 0 };
const fakeCache = {
  async match(req) {
    CACHE.matches++;
    const e = CACHE.map.get(typeof req === 'string' ? req : req.url);
    return e ? new Response(e.bytes, { status: e.status, headers: e.headers }) : undefined;
  },
  async put(req, res) {
    const r = typeof req === 'string' ? new Request(req) : req;
    if (r.method !== 'GET') throw new TypeError('Cache.put: GET requests only');
    if (res.status !== 200) throw new TypeError('Cache.put: 200 responses only');
    CACHE.puts++;
    CACHE.map.set(r.url, { status: res.status, headers: [...res.headers], bytes: new Uint8Array(await res.arrayBuffer()) });
  },
};
const withCache = () => { globalThis.caches = { default: fakeCache }; };
const noCache = () => { delete globalThis.caches; };
withCache();

// ── Counters: D1 statements and R2 reads ───────────────────────────────────
let prepared = [];
const realPrepare = env.DB.prepare.bind(env.DB);
env.DB.prepare = (sql) => { prepared.push(sql); return realPrepare(sql); };
let r2Reads = 0;
const realGet = env.MEDIA.get, realHead = env.MEDIA.head;
env.MEDIA.get = async (k) => { r2Reads++; return realGet(k); };
env.MEDIA.head = async (k) => { r2Reads++; return realHead(k); };

// ── Requests ────────────────────────────────────────────────────────────────
const API = 'https://api.retjghub.com';
async function pub(p, { method = 'GET', inm } = {}) {
  prepared = [];
  const r = await worker.fetch(new Request(API + p, { method, headers: inm ? { 'If-None-Match': inm } : {} }), env, ctx);
  const bytes = method === 'HEAD' ? new Uint8Array(0) : new Uint8Array(await r.arrayBuffer());
  return { status: r.status, headers: r.headers, bytes, d1: prepared.length };
}
function multipart(fields) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
async function post(action, body, { user, secret } = {}) {
  const headers = {};
  if (user) headers.Cookie = `session=sess-${user}`;
  if (secret) headers['X-Snapshot-Secret'] = env.SNAPSHOT_SECRET;
  const isForm = body instanceof FormData;
  if (!isForm) headers['Content-Type'] = 'application/json';
  const r = await worker.fetch(new Request(`${API}/?action=${action}`, { method: 'POST', headers, body: isForm ? body : JSON.stringify(body) }), env, ctx);
  let json = null; try { json = JSON.parse(await r.text()); } catch (_) {}
  return { status: r.status, body: json };
}
const uploadForm = (store = 'BL4', type = 'bins') => multipart({ store, photo_type: type,
  photo: new File([JPEG], 'p.jpg', { type: 'image/jpeg' }) });
const counts = () => ({
  r2: env.MEDIA._store.size,
  photos: db.prepare('SELECT COUNT(*) n FROM marketing_photos').get().n,
  drafts: db.prepare('SELECT COUNT(*) n FROM marketing_drafts').get().n,
});

// ── Photos and the two things that show them ────────────────────────────────
const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-a${String(n).repeat(3)}-${String(n).repeat(12)}`;
const BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6, 5]);
async function photo(n, store, type) {
  const key = `marketing/${store}/${type}/2026-12/${uuid(n)}.jpeg`;
  const r = db.prepare(`INSERT INTO marketing_photos (store, photo_type, r2_key, content_type, bytes, uploader, status, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(store, type, key, 'image/jpeg', BYTES.length, 'alyson@bargainlane.com', 'new', '2026-12-01T15:00:00.000Z');
  await env.MEDIA.put(key, BYTES, { httpMetadata: { contentType: 'image/jpeg' } });
  return Number(r.lastInsertRowid);
}
db.prepare("INSERT INTO store_settings (store, tz, public, revision, updated_at) VALUES ('BL4','America/Indiana/Indianapolis',1,1,'2026-12-01')").run();
const binsPhoto = await photo(1, 'BL4', 'bins');
const retailPhoto = await photo(2, 'BL4', 'retail');
const chainPhoto = await photo(3, 'BL1', 'event');
const START = '2026-12-10T14:00:00.000Z', END = '2026-12-12T02:00:00.000Z';
const previewId = Number(db.prepare(`INSERT INTO bin_previews (store, kind, sale_date, photo_ids, caption, status, starts_at, ends_at, revision, created_by, created_at, updated_at)
  VALUES ('BL4', 'bins', '2026-12-11', ?, 'x', 'approved', ?, ?, 2, 'a@b', ?, ?)`).run(JSON.stringify([binsPhoto]), START, END, START, START).lastInsertRowid);
const slideId = Number(db.prepare(`INSERT INTO site_slides (headline, store, photo_id, sort, status, starts_at, ends_at, revision, created_by, created_at, updated_at)
  VALUES ('One store', 'BL4', ?, 1, 'approved', ?, ?, 2, 'a@b', ?, ?)`).run(retailPhoto, START, END, START, START).lastInsertRowid);
const chainSlideId = Number(db.prepare(`INSERT INTO site_slides (headline, store, photo_id, sort, status, starts_at, ends_at, revision, created_by, created_at, updated_at)
  VALUES ('Every store', NULL, ?, 2, 'approved', ?, ?, 2, 'a@b', ?, ?)`).run(chainPhoto, START, END, START, START).lastInsertRowid);
const ROUTES = [
  { name: 'preview', path: `/public/v1/img/${previewId}/${binsPhoto}.jpeg`, photo: binsPhoto, table: 'bin_previews', id: previewId,
    other: `/public/v1/img/${previewId}/${retailPhoto}.jpeg` },
  { name: 'slide', path: `/public/v1/img/slide/${slideId}/${retailPhoto}.jpeg`, photo: retailPhoto, table: 'site_slides', id: slideId,
    other: `/public/v1/img/slide/${slideId}/${binsPhoto}.jpeg` },
];
const etagOf = async (pid) => (await realHead(db.prepare('SELECT r2_key FROM marketing_photos WHERE id = ?').get(pid).r2_key)).httpEtag;

console.log('photo hardening (review batch C)');

// ── U: photo-upload and photo-delete need a session ─────────────────────────
await section('U', async () => {
  const before = counts();
  const s1 = await post('photo-upload', uploadForm(), { secret: true });
  ok(s1.status === 401 || s1.status === 403, `U 🛑 a photo-upload with only the X-Snapshot-Secret is refused (${s1.status} ${s1.body?.code || ''})`);
  eq(counts(), before, 'U 🛑   nothing reaches R2 or D1, and no auto-draft is made');
  eq((await post('photo-upload', uploadForm())).status, 401, 'U no session and no secret: 401, as before');
  // The same body with a session goes through, so the refusal above is the guard, not the input.
  const ok1 = await post('photo-upload', uploadForm(), { user: 'u-admin' });
  eq([ok1.status, ok1.body?.ok, ok1.body?.photo_type], [200, true, 'bins'], 'U an admin, signed in, uploads with the same body');
  eq(counts().r2 - before.r2, 1, 'U   into R2');
  const pid = ok1.body?.id;
  eq((await post('photo-upload', uploadForm('BL2'), { user: 'u-mgr2' })).status, 403, "U a manager still can't upload for another store (allowedStores, unchanged)");
  eq((await post('photo-upload', uploadForm('BL4'), { user: 'u-mgr2' })).status, 200, 'U and still can for their own');

  const key = db.prepare('SELECT r2_key FROM marketing_photos WHERE id = ?').get(pid)?.r2_key;
  const d1 = await post('photo-delete', { ids: [pid] }, { secret: true });
  ok(d1.status === 401 || d1.status === 403, `U 🛑 a photo-delete with only the X-Snapshot-Secret is refused (${d1.status} ${d1.body?.code || ''})`);
  ok(!!db.prepare('SELECT 1 FROM marketing_photos WHERE id = ?').get(pid) && env.MEDIA._store.has(key), 'U 🛑   and the photo is still there, row and bytes');
  eq((await post('photo-delete', { ids: [pid] })).status, 401, 'U no session and no secret: 401, as before');
  eq((await post('photo-delete', { ids: [pid] }, { user: 'u-mgr2' })).status, 403, "U a manager still can't delete (canAccessInventory, unchanged)");
  const d2 = await post('photo-delete', { ids: [pid] }, { user: 'u-admin' });
  eq([d2.status, d2.body?.deleted], [200, 1], 'U an admin, signed in, deletes it');
  ok(!db.prepare('SELECT 1 FROM marketing_photos WHERE id = ?').get(pid) && !env.MEDIA._store.has(key), 'U   row and bytes gone');
});

// ── E: one query, an ETag, 304s, and the cache ─────────────────────────────
for (const R of ROUTES) {
  await section(`E ${R.name}`, async () => {
    at('2026-12-10T15:00:00Z');
    CACHE.map.clear();
    const etag = await etagOf(R.photo);
    let r0 = r2Reads;
    const a = await pub(R.path);
    eq(a.status, 200, `E ${R.name}: a live photo is served`);
    eq(a.headers.get('etag'), etag, `E ${R.name}:   with R2's ETag`);
    eq([...a.bytes], [...BYTES], `E ${R.name}:   and its bytes`);
    eq([a.headers.get('content-type'), a.headers.get('content-security-policy'), a.headers.get('access-control-allow-origin'), a.headers.get('cache-control')],
      ['image/jpeg', "default-src 'none'; sandbox", '*', 'public, max-age=60'], `E ${R.name}:   with the same headers as before`);
    eq(a.d1, 1, `E ${R.name}: 🔑 one D1 query per image request (was 3)`);
    eq(r2Reads - r0, 1, `E ${R.name}:   one R2 read on a cache miss`);
    eq(CACHE.map.has(API + R.path), true, `E ${R.name}:   kept in caches.default under its exact path`);
    r0 = r2Reads;
    const b = await pub(R.path + '?bust=1');
    eq([b.status, [...b.bytes].length, r2Reads - r0, b.d1], [200, BYTES.length, 0, 1], `E ${R.name}: a second request is a cache hit: no R2 read, still one D1 query (the check)`);
    eq(b.headers.get('etag'), etag, `E ${R.name}:   with the same ETag`);
    // 304s.
    for (const inm of [etag, `W/${etag}`, `"nope", ${etag}`, '*']) {
      const c = await pub(R.path, { inm });
      eq([c.status, c.bytes.length, c.headers.get('etag'), c.headers.get('cache-control')], [304, 0, etag, 'public, max-age=60'],
        `E ${R.name}: If-None-Match ${inm} → 304 with no body`);
    }
    eq((await pub(R.path, { inm: '"nope"' })).status, 200, `E ${R.name}: a different ETag → 200`);
    const h = await pub(R.path, { method: 'HEAD' });
    eq([h.status, h.headers.get('etag'), h.headers.get('content-length')], [200, etag, String(BYTES.length)], `E ${R.name}: HEAD → 200 with the ETag`);
    eq((await pub(R.path, { method: 'HEAD', inm: etag })).status, 304, `E ${R.name}: HEAD with a matching ETag → 304`);
    // A hit says the CURRENT time to the end, not the age it was stored with.
    at('2026-12-12T01:59:30Z');
    eq((await pub(R.path)).headers.get('cache-control'), 'public, max-age=30', `E ${R.name}: 30 s before the end a cached copy says max-age=30`);
    // Without a Cache API at all, it still works (the R2 path).
    noCache();
    at('2026-12-10T15:00:00Z');
    const n = await pub(R.path);
    eq([n.status, n.headers.get('etag')], [200, etag], `E ${R.name}: with no Cache API it is served from R2`);
    eq((await pub(R.path, { inm: etag })).status, 304, `E ${R.name}:   and still answers 304`);
    withCache();
  });
}
await section('E chain', async () => {
  at('2026-12-10T15:00:00Z');
  const p = `/public/v1/img/slide/${chainSlideId}/${chainPhoto}.jpeg`;
  const a = await pub(p);
  eq([a.status, a.d1], [200, 1], 'E a chain-wide slide (no store page to check) is served with one D1 query (was 2)');
});

// ── X: every exposure rule, for 200, 304 and HEAD, with a copy in the cache ─
const MUTATIONS = (R) => [
  ['pulled', `UPDATE ${R.table} SET status = 'pulled' WHERE id = ${R.id}`, `UPDATE ${R.table} SET status = 'approved' WHERE id = ${R.id}`],
  ['a draft', `UPDATE ${R.table} SET status = 'draft' WHERE id = ${R.id}`, `UPDATE ${R.table} SET status = 'approved' WHERE id = ${R.id}`],
  ["the store's page switched off", "UPDATE store_settings SET public = 0 WHERE store = 'BL4'", "UPDATE store_settings SET public = 1 WHERE store = 'BL4'"],
  ['the store with no settings row', "DELETE FROM store_settings WHERE store = 'BL4'",
    "INSERT INTO store_settings (store, tz, public, revision, updated_at) VALUES ('BL4','America/Indiana/Indianapolis',1,1,'2026-12-01')"],
  ['the photo rejected', `UPDATE marketing_photos SET status = 'rejected' WHERE id = ${R.photo}`, `UPDATE marketing_photos SET status = 'new' WHERE id = ${R.photo}`],
  ['the photo now a team photo', `UPDATE marketing_photos SET photo_type = 'team' WHERE id = ${R.photo}`,
    `UPDATE marketing_photos SET photo_type = '${R.name === 'preview' ? 'bins' : 'retail'}' WHERE id = ${R.photo}`],
  ['the photo of another store', `UPDATE marketing_photos SET store = 'BL1' WHERE id = ${R.photo}`, `UPDATE marketing_photos SET store = 'BL4' WHERE id = ${R.photo}`],
  ['the photo an SVG', `UPDATE marketing_photos SET content_type = 'image/svg+xml' WHERE id = ${R.photo}`, `UPDATE marketing_photos SET content_type = 'image/jpeg' WHERE id = ${R.photo}`],
  ['the photo row deleted', null, null],
];
for (const R of ROUTES) {
  await section(`X ${R.name}`, async () => {
    at('2026-12-10T15:00:00Z');
    const etag = await etagOf(R.photo);
    const rowBackup = db.prepare('SELECT * FROM marketing_photos WHERE id = ?').get(R.photo);
    const all = async (what) => {
      eq((await pub(R.path)).status, 200, `X ${R.name}: (warm: served and cached before "${what}")`);
      ok(CACHE.map.has(API + R.path), `X ${R.name}:   (a copy is in the cache)`);
    };
    const refused = async (what) => {
      const g = await pub(R.path), c = await pub(R.path, { inm: etag }), h = await pub(R.path, { method: 'HEAD' }), hc = await pub(R.path, { method: 'HEAD', inm: etag });
      eq([g.status, c.status, h.status, hc.status], [404, 404, 404, 404], `X ${R.name}: 🛑 ${what}: GET, GET with its ETag, HEAD and HEAD with its ETag are all 404`);
      eq([g.bytes.length > 0 && [...g.bytes].join() === [...BYTES].join()], [false], `X ${R.name}:   and no photo bytes go out`);
    };
    for (const [what, doSql, undoSql] of MUTATIONS(R)) {
      await all(what);
      if (doSql) db.exec(doSql); else db.prepare('DELETE FROM marketing_photos WHERE id = ?').run(R.photo);
      await refused(what);
      if (undoSql) db.exec(undoSql);
      else db.prepare(`INSERT INTO marketing_photos (${Object.keys(rowBackup).join(',')}) VALUES (${Object.keys(rowBackup).map(() => '?').join(',')})`).run(...Object.values(rowBackup));
    }
    // Before its start and at its end.
    await all('the window');
    at('2026-12-10T13:59:59Z'); await refused('before its start');
    at(END); await refused('at its end');
    at('2026-12-10T15:00:00Z');
    // The wrong photo, the wrong extension.
    for (const [p, what] of [[R.other, 'a photo that is not its own'], [R.path.replace('.jpeg', '.png'), 'the wrong extension']]) {
      const g = await pub(p), c = await pub(p, { inm: etag }), h = await pub(p, { method: 'HEAD' });
      eq([g.status, c.status, h.status], [404, 404, 404], `X ${R.name}: 🛑 ${what}: 404 for GET, a conditional GET and HEAD`);
    }
    eq((await pub(R.path)).status, 200, `X ${R.name}: and with everything put back it is served again`);
  });
}

// ── W: web sizes (accessibility and mobile audit, 2026-12-03) ───────────────
// `?w=480|960` on either route: a WebP made ONCE with the Images binding, kept in R2 next to the original, then served
// like the original. 🛑 The approval check still runs first; a bad `w` is a 404; a failed or missing binding serves the
// original. The stand-in below is the binding's shape: input(stream).transform(o)….output(o) → { response() }.
const IMG = { calls: 0, fail: null, failInput: null, last: null };
const fakeImages = {
  input(stream) {
    if (IMG.failInput) throw new Error(IMG.failInput);   // the real binding refuses some account errors here
    const ops = [];
    const h = {
      transform(o) { ops.push(o); return h; },
      async output(o) {
        IMG.calls++; IMG.last = { ops, out: o };
        if (IMG.fail) throw new Error(IMG.fail);
        const src = new Uint8Array(await new Response(stream).arrayBuffer());
        const bytes = new TextEncoder().encode(`webp ${ops.map(x => x.width).join()} of ${src.length}`);
        return { contentType: () => o.format, image: () => new Blob([bytes]).stream(), response: () => new Response(bytes, { headers: { 'Content-Type': o.format } }) };
      },
    };
    return h;
  },
};
const keyOf = (pid) => db.prepare('SELECT r2_key FROM marketing_photos WHERE id = ?').get(pid).r2_key;
const webKey = (pid, w) => keyOf(pid).replace(/\.[a-z0-9]+$/i, '') + `.w${w}.webp`;
const text = (b) => new TextDecoder().decode(b);
for (const R of ROUTES) {
  await section(`W ${R.name}`, async () => {
    at('2026-12-10T15:00:00Z');
    env.IMAGES = fakeImages; IMG.calls = 0; IMG.fail = null;
    CACHE.map.clear();
    for (const w of [480, 960]) env.MEDIA._store.delete(webKey(R.photo, w));
    const W960 = R.path + '?w=960';
    // The original first, so a copy of it sits in the cache under the bare path.
    eq((await pub(R.path)).headers.get('content-type'), 'image/jpeg', `W ${R.name}: (the original, served and cached first)`);
    const a = await pub(W960);
    eq([a.status, a.headers.get('content-type'), text(a.bytes)], [200, 'image/webp', `webp 960 of ${BYTES.length}`],
      `W ${R.name}: ?w=960 is a WebP made from the original, not the original's cached copy`);
    eq([IMG.calls, IMG.last?.ops, IMG.last?.out], [1, [{ width: 960, fit: 'scale-down' }], { format: 'image/webp', quality: 80 }],
      `W ${R.name}:   made once: width 960, never larger than the original, WebP quality 80`);
    ok(env.MEDIA._store.has(webKey(R.photo, 960)), `W ${R.name}:   and kept in R2 at <original>.w960.webp`);
    const etag = (await realHead(webKey(R.photo, 960))).httpEtag;
    eq([a.headers.get('etag'), a.headers.get('content-security-policy'), a.headers.get('access-control-allow-origin'), a.headers.get('cache-control')],
      [etag, "default-src 'none'; sandbox", '*', 'public, max-age=60'], `W ${R.name}:   with its own ETag and the original's headers`);
    ok(CACHE.map.has(API + W960) && CACHE.map.has(API + R.path), `W ${R.name}: 🔑 the cache keeps the two apart (path + width)`);
    CACHE.map.clear();
    const b = await pub(W960);
    eq([b.status, text(b.bytes), IMG.calls], [200, `webp 960 of ${BYTES.length}`, 1], `W ${R.name}: the next request reads the stored copy: no second transformation`);
    eq((await pub(W960, { inm: etag })).status, 304, `W ${R.name}: If-None-Match with its ETag → 304`);
    const h = await pub(W960, { method: 'HEAD' });
    eq([h.status, h.headers.get('content-type'), h.headers.get('etag')], [200, 'image/webp', etag], `W ${R.name}: HEAD → 200 with the WebP's ETag`);
    const c = await pub(R.path + '?w=480');
    eq([c.status, text(c.bytes), IMG.calls], [200, `webp 480 of ${BYTES.length}`, 2], `W ${R.name}: ?w=480 is its own copy`);
    eq((await pub(R.path + '?t=5')).headers.get('content-type'), 'image/jpeg', `W ${R.name}: any other query is the original, as before`);
    // A bad width: 404, nothing made, nothing stored.
    const r2Before = env.MEDIA._store.size;
    for (const q of ['?w=100', '?w=abc', '?w=', '?w=9600', '?w=960.0', '?w=0960', '?w=960&w=480']) {
      eq((await pub(R.path + q)).status, 404, `W ${R.name}: 🛑 ${q} → 404`);
    }
    eq([IMG.calls, env.MEDIA._store.size], [2, r2Before], `W ${R.name}:   no transformation, nothing stored`);
    // 🛑 Every exposure rule still wins over a stored and cached web copy.
    for (const [what, doSql, undoSql] of MUTATIONS(R)) {
      eq((await pub(W960)).status, 200, `W ${R.name}: (warm before "${what}")`);
      const rowBackup = db.prepare('SELECT * FROM marketing_photos WHERE id = ?').get(R.photo);
      if (doSql) db.exec(doSql); else db.prepare('DELETE FROM marketing_photos WHERE id = ?').run(R.photo);
      const g = await pub(W960), cg = await pub(W960, { inm: etag }), hh = await pub(W960, { method: 'HEAD' }), w4 = await pub(R.path + '?w=480');
      eq([g.status, cg.status, hh.status, w4.status], [404, 404, 404, 404], `W ${R.name}: 🛑 ${what}: the web copies are 404 too (GET, conditional, HEAD)`);
      if (undoSql) db.exec(undoSql);
      else db.prepare(`INSERT INTO marketing_photos (${Object.keys(rowBackup).join(',')}) VALUES (${Object.keys(rowBackup).map(() => '?').join(',')})`).run(...Object.values(rowBackup));
    }
    eq(IMG.calls, 2, `W ${R.name}:   and none of those made a transformation`);
    at(END); eq((await pub(W960)).status, 404, `W ${R.name}: 🛑 at its end, 404`); at('2026-12-10T15:00:00Z');
    // The binding fails (over the free 5,000 a month, a legacy subscription, a format it can't read): the original.
    for (const w of [480, 960]) env.MEDIA._store.delete(webKey(R.photo, w));
    CACHE.map.clear();
    IMG.fail = 'IMAGES_TRANSFORM_ERROR 9422: usage limit reached';
    const f = await pub(W960);
    eq([f.status, f.headers.get('content-type'), [...f.bytes].join()], [200, 'image/jpeg', [...BYTES].join()], `W ${R.name}: the binding fails → the original, still a 200`);
    ok(!env.MEDIA._store.has(webKey(R.photo, 960)), `W ${R.name}:   and nothing is stored`);
    IMG.fail = null; CACHE.map.clear();
    IMG.failInput = 'IMAGES 9432: legacy subscription';
    const fi = await pub(W960);
    eq([fi.status, fi.headers.get('content-type'), env.MEDIA._store.has(webKey(R.photo, 960))], [200, 'image/jpeg', false],
      `W ${R.name}: the binding refuses at input() → the original, nothing stored`);
    IMG.failInput = null; CACHE.map.clear();
    // Review nit: with no w, the type always comes from the photo row, never from a cached entry.
    CACHE.map.set(API + R.path, { status: 200, headers: [['Content-Type', 'text/html'], ['ETag', '"x"']], bytes: new Uint8Array([1]) });
    eq((await pub(R.path)).headers.get('content-type'), 'image/jpeg', `W ${R.name}: no w: the cached entry's type is never used`);
    CACHE.map.clear();
    delete env.IMAGES;
    const n = await pub(W960);
    eq([n.status, n.headers.get('content-type')], [200, 'image/jpeg'], `W ${R.name}: no binding at all → the original`);
    env.IMAGES = fakeImages; CACHE.map.clear();
    const calls = IMG.calls;
    const hd = await pub(W960, { method: 'HEAD' });
    eq([hd.status, IMG.calls, env.MEDIA._store.has(webKey(R.photo, 960))], [200, calls, false], `W ${R.name}: a HEAD never makes a copy`);
  });
}
await section('W delete', async () => {
  // photo-delete takes the web copies and the 320 px thumbnail with the original.
  const pid = await photo(7, 'BL4', 'retail');
  const k = keyOf(pid), base = k.replace(/\.[a-z0-9]+$/i, '');
  for (const x of [`${base}.thumb.jpg`, `${base}.w480.webp`, `${base}.w960.webp`]) await env.MEDIA.put(x, BYTES);
  const d = await post('photo-delete', { ids: [pid] }, { user: 'u-admin' });
  eq([d.status, d.body?.deleted], [200, 1], 'W photo-delete deletes the photo');
  eq([k, `${base}.thumb.jpg`, `${base}.w480.webp`, `${base}.w960.webp`].filter(x => env.MEDIA._store.has(x)), [],
    'W 🛑   the original, its thumbnail and both web copies are all gone from R2');
});
delete env.IMAGES;

Date.now = realNow;
noCache();
console.log(`${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
