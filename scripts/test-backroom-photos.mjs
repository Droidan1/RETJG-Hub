// Backroom Inventory, Phase 2 (pallet photos) — driven through the REAL worker.fetch and the REAL nightly
// scheduled() on sqlite + an in-memory R2.
//
// docs/plans/backroom-inventory.md, "Phase 2 — API contract". Pins: who may see, add, re-tag and delete
// a count's photos (the Phase 1 write rule, the store, the page grant, executives never); that bytes
// must be the image they claim; the 30-photo cap held in the INSERT; Setup's "photo required" switch
// enforced at submit; photo counts in the log and all stores; the worker before migration-098; and
// the 8-week cleanup, which deletes ONLY keys from rows, only under backroom/, and keeps 7 weeks 6 days.
process.removeAllListeners('warning');   // node:sqlite is experimental in this Node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

let NOW = '2026-12-07T19:00:00.000Z';   // Monday Dec 7, 2 PM ET: the Dec 7 count is open
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return new RealDate(NOW).getTime(); }
}
globalThis.Date = FixedDate;
blockNetwork();
const worker = await loadWorker(repo);
const SRC = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
const M097 = fs.readFileSync(path.join(repo, 'migration-097.sql'), 'utf8');
const M098 = fs.readFileSync(path.join(repo, 'migration-098.sql'), 'utf8');

const ASSOC = 'u-assoc', ASSOC_V = 'u-assoc-view';
function env0({ photos = true } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(M097);
  if (photos) db.exec(M098);
  applyMigrationAlters(db, repo);
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  const user = (id, email, role, units, extra = {}) => {
    db.prepare(`INSERT INTO users (id, email, role, stores, status, created_at, name, pin_hash, pages) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, email, role, units, 'active', '2026-01-01', extra.name || null, extra.pin || null, extra.pages || null);
    db.prepare('INSERT INTO user_grants (user_id, business_id, role, units) VALUES (?,?,?,?)').run(id, 'bl', role, units);
    db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,?)').run('sess-' + id, id, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  };
  user('u-exec2', 'exec2@example.com', 'executive', '["BL1","BL4"]');
  user(ASSOC, 'a1@example.com', 'staff', '["BL1"]', { name: 'Dee Associate', pin: 'a'.repeat(64), pages: '{"backroom":"edit"}' });
  user(ASSOC_V, 'a2@example.com', 'staff', '["BL1"]', { name: 'Vi Viewer', pin: 'b'.repeat(64), pages: '{"backroom":"view"}' });
  return { db, env };
}
async function call(env, user, action, { method = 'GET', query = '', body } = {}) {
  const res = await worker.fetch(req(`/?action=${action}${query}`, { user, method, body }), env, ctx);
  const ct = res.headers.get('Content-Type') || '';
  let json = null, bytes = null;
  if (ct.startsWith('application/json')) { try { json = await res.json(); } catch (_) {} }
  else bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, json, bytes, headers: res.headers };
}
const at = (iso) => { NOW = iso; };
const b64 = (arr) => Buffer.from(Uint8Array.from(arr)).toString('base64');
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8];
const THUMB = [0xff, 0xd8, 0xff, 0xdb, 9, 9, 9, 9];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
const photo = (extra = {}) => ({ store: 'BL1', due: '2026-12-07', categoryId: 12, image_b64: b64(JPEG), media_type: 'image/jpeg', thumb_b64: b64(THUMB), ...extra });
const r2Keys = (env) => [...env.MEDIA._store.keys()].sort();

// ── The worker before migration-098 ───────────────────────────────────────────
{
  const { env } = env0({ photos: false });
  let r = await call(env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo() });
  eq([r.status, r.json.code], [503, 'NOT_MIGRATED'], 'without migration-098 a photo upload says photos are not set up');
  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.status, r.json.photos, r.json.photoRequired, r.json.photosReady], [200, [], false, false], '…and the count still works, with no photos, and says photos are not ready');
  r = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 2 } } });
  eq(r.status, 200, '…and can still be submitted');
}

// ── The gates know every action ───────────────────────────────────────────────
for (const a of ['backroom-photos', 'backroom-photo', 'backroom-photo-upload', 'backroom-photo-update', 'backroom-photo-delete', 'backroom-settings']) {
  ok(new RegExp(`\\["${a}", "bl"\\]`).test(SRC), `${a} is classified Bargain Lane in ACTION_BUSINESS`);
}
ok(!/\["backroom-settings",\s+\["backroom"/.test(SRC), 'backroom-settings is not a page action: no associate reaches it');

const { db, env } = env0();

// ── Adding a photo ────────────────────────────────────────────────────────────
let p1;
{
  let r = await call(env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo() });
  eq([r.status, r.json.photo.categoryId, r.json.photo.role, r.json.photo.by], [200, 12, 'manager', 'howardbrian260@gmail.com'], 'a manager adds a photo to their store\'s open count');
  p1 = r.json.photo;
  ok(/^\?action=backroom-photo&id=[0-9a-f-]{36}$/.test(p1.url) && p1.thumbUrl === p1.url + '&thumb=1', 'it comes back with its gated image addresses');
  const keys = r2Keys(env);
  eq(keys, [`backroom/BL1/2026-12-07/${p1.id}.jpg`, `backroom/BL1/2026-12-07/${p1.id}.thumb.jpg`], 'the image and its thumbnail, under backroom/<store>/<due>/');
  const row = db.prepare('SELECT store, due_date, category_id, content_type, bytes, deleted_at FROM backroom_photos WHERE id = ?').get(p1.id);
  eq([row.store, row.due_date, row.category_id, row.content_type, row.bytes, row.deleted_at], ['BL1', '2026-12-07', 12, 'image/jpeg', JPEG.length, null], 'and one row indexing them');

  r = await call(env, 'u-mgr1', 'backroom-photo', { query: `&id=${p1.id}` });
  eq([r.status, [...r.bytes], r.headers.get('Content-Type'), r.headers.get('X-Content-Type-Options')], [200, JPEG, 'image/jpeg', 'nosniff'], 'the image is served to its store\'s manager, as its declared type, nosniff');
  ok(/^private/.test(r.headers.get('Cache-Control') || ''), 'and never cached publicly');
  r = await call(env, 'u-mgr1', 'backroom-photo', { query: `&id=${p1.id}&thumb=1` });
  eq([r.status, [...r.bytes], r.headers.get('Content-Type')], [200, THUMB, 'image/jpeg'], 'the thumbnail too');
  r = await call(env, 'u-exec2', 'backroom-photo', { query: `&id=${p1.id}` });
  eq(r.status, 200, 'an executive holding BL1 sees it');
  r = await call(env, ASSOC_V, 'backroom-photo', { query: `&id=${p1.id}` });
  eq(r.status, 200, 'so does an associate with the page at view');
  r = await call(env, 'u-staff', 'backroom-photo', { query: `&id=${p1.id}` });
  eq(r.status, 403, 'staff without the page do not');

  r = await call(env, 'u-mgr2', 'backroom-photo-upload', { method: 'POST', body: photo({ store: 'BL4', categoryId: null, media_type: 'image/png', image_b64: b64(PNG) }) });
  eq([r.status, r.json.photo.categoryId], [200, null], 'a photo of the whole backroom (no category), as a PNG');
  const p4 = r.json.photo;
  ok(r2Keys(env).includes(`backroom/BL4/2026-12-07/${p4.id}.png`), 'keeps its own extension');
  r = await call(env, 'u-mgr1', 'backroom-photo', { query: `&id=${p4.id}` });
  eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], '🛑 a manager cannot open another store\'s photo by its id');

  r = await call(env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo({ store: 'BL4' }) });
  eq(r.status, 403, 'nor add one to another store');
  r = await call(env, 'u-exec2', 'backroom-photo-upload', { method: 'POST', body: photo() });
  eq([r.status, r.json.code], [403, 'READ_ONLY'], 'an executive cannot add a photo');
  r = await call(env, ASSOC_V, 'backroom-photo-upload', { method: 'POST', body: photo() });
  eq([r.status, r.json.code], [403, 'NEED_PAGE_EDIT'], 'an associate with view cannot add one');
  r = await call(env, ASSOC, 'backroom-photo-upload', { method: 'POST', body: photo({ categoryId: 23 }) });
  eq([r.status, r.json.photo.by, r.json.photo.role], [200, 'Dee Associate', 'associate'], 'an associate with edit can, under their name');

  const bad = async (body, code, m) => { const x = await call(env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo(body) }); eq([x.status, x.json.code], [400, code], m); };
  await bad({ media_type: 'image/gif' }, 'BAD_PHOTO', 'a GIF is refused');
  await bad({ media_type: 'image/png' }, 'BAD_PHOTO', '🔑 JPEG bytes declared as PNG are refused: the bytes must be what they claim');
  await bad({ image_b64: b64([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0, 0]) }, 'BAD_PHOTO', '🛑 HTML is not a photo, whatever it is called');
  await bad({ thumb_b64: b64(PNG) }, 'BAD_PHOTO', 'the thumbnail must be a JPEG');
  await bad({ thumb_b64: b64([0xff, 0xd8, 0xff, ...new Array(600 * 1024).fill(1)]) }, 'BAD_PHOTO', 'a thumbnail over 512 KB is refused');
  await bad({ image_b64: 'x'.repeat(8_000_001) }, 'BAD_PHOTO', 'an image over the size limit is refused');
  await bad({ image_b64: '%%%' }, 'BAD_PHOTO', 'garbage base64 is refused');
  await bad({ categoryId: 9999 }, 'UNKNOWN_CATEGORY', 'a category not on the week\'s list is refused');
  await bad({ due: '2026-12-08' }, 'BAD_DUE', 'a Tuesday is not a due date');
  eq(db.prepare('SELECT COUNT(*) AS n FROM backroom_photos').get().n, 3, 'and none of the refusals left a row');
  eq(r2Keys(env).length, 6, '…or an object in R2');

  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.json.photos.map(p => p.categoryId), r.json.photoRequired, r.json.photoLimit, r.json.photosReady], [[12, 23], false, 30, true], 'the count lists its live photos, oldest first');
}

// ── The 30-photo cap is held in the INSERT ────────────────────────────────────
{
  const ins = db.prepare(`INSERT INTO backroom_photos (id, store, due_date, category_id, r2_key, content_type, bytes, taken_by, taken_label, taken_role, taken_at)
                          VALUES (?, 'BL1', '2026-12-07', NULL, ?, 'image/jpeg', 10, 'u-mgr1', 'x', 'manager', '2026-12-07T18:00:00.000Z')`);
  for (let i = 0; i < 28; i++) ins.run(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, `backroom/BL1/2026-12-07/fill-${i}.jpg`);
  const before = r2Keys(env).length;
  const r = await call(env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo() });
  eq([r.status, r.json.code], [409, 'TOO_MANY_PHOTOS'], 'the 31st photo of one count is refused');
  eq(r2Keys(env).length, before, '…and its objects were removed again, not left orphaned in R2');
  db.prepare("DELETE FROM backroom_photos WHERE id LIKE '00000000-0000-4000-8000-%'").run();
}

// ── Re-tag and delete ─────────────────────────────────────────────────────────
{
  let r = await call(env, 'u-mgr1', 'backroom-photo-update', { method: 'POST', body: { id: p1.id, categoryId: 7 } });
  eq([r.status, r.json.photo.categoryId], [200, 7], 'a photo is re-tagged');
  r = await call(env, 'u-mgr1', 'backroom-photo-update', { method: 'POST', body: { id: p1.id, categoryId: null } });
  eq(r.json.photo.categoryId, null, '…to the whole backroom');
  r = await call(env, 'u-mgr1', 'backroom-photo-update', { method: 'POST', body: { id: p1.id, categoryId: 9999 } });
  eq([r.status, r.json.code], [400, 'UNKNOWN_CATEGORY'], 'not to a category off the list');
  r = await call(env, 'u-exec2', 'backroom-photo-delete', { method: 'POST', body: { id: p1.id } });
  eq([r.status, r.json.code], [403, 'READ_ONLY'], 'an executive cannot delete one');
  r = await call(env, 'u-mgr1', 'backroom-photo-delete', { method: 'POST', body: { id: 'not-a-uuid' } });
  eq([r.status, r.json.code], [400, 'BAD_ID'], 'a malformed id is refused');
  r = await call(env, 'u-mgr1', 'backroom-photo-delete', { method: 'POST', body: { id: p1.id } });
  eq(r.status, 200, 'a manager deletes one');
  ok(!r2Keys(env).some(k => k.includes(p1.id)), 'both of its objects are gone from R2');
  eq(db.prepare('SELECT deleted_by FROM backroom_photos WHERE id = ?').get(p1.id).deleted_by, 'howardbrian260@gmail.com', 'the row is kept, marked deleted, with who');
  r = await call(env, 'u-mgr1', 'backroom-photo', { query: `&id=${p1.id}` });
  eq(r.status, 404, 'and it is no longer served');
  r = await call(env, 'u-mgr1', 'backroom-photo-delete', { method: 'POST', body: { id: p1.id } });
  eq(r.status, 404, 'deleting it twice is a 404, not a second delete');
}

// ── Setup's switch, and what it does at submit ────────────────────────────────
{
  let r = await call(env, 'u-mgr1', 'backroom-settings', { method: 'POST', body: { photoRequired: true } });
  eq([r.status, r.json.code], [403, 'ADMIN_ONLY'], 'a manager cannot require photos');
  r = await call(env, 'u-admin', 'backroom-settings', { method: 'POST', body: { photoRequired: 'yes' } });
  eq([r.status, r.json.code], [400, 'BAD_BODY'], 'the switch is true or false');
  r = await call(env, 'u-admin', 'backroom-settings', { method: 'POST', body: { photoRequired: true } });
  eq([r.status, r.json.photoRequired], [200, true], 'an admin turns it on');
  eq(JSON.parse(db.prepare("SELECT json FROM page_settings WHERE page = 'backroom'").get().json),
    { due_dow: 1, due_time: '23:59', opens_days_before: 1, photo_required: true }, '🔑 merged into the settings: the schedule is untouched');
  r = await call(env, 'u-admin', 'backroom-categories');
  eq(r.json.photoRequired, true, 'Setup reads it back');
  r = await call(env, 'u-mgr2', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 3 } } });
  eq(r.status, 200, 'a count with a photo submits');
  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL14', due: '2026-12-07', counts: { 1: 3 } } });
  eq([r.status, r.json.code], [409, 'PHOTO_REQUIRED'], 'a count with none is refused while photos are required');
  r = await call(env, 'u-admin', 'backroom-settings', { method: 'POST', body: { photoRequired: false } });
  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL14', due: '2026-12-07', counts: { 1: 3 } } });
  eq(r.status, 200, 'and goes through once the switch is off again (optional, Brian 2026-12-03)');
}

// ── After the deadline: the count's write rule governs its photos ─────────────
at('2026-12-08T14:30:00.000Z');   // Tuesday 9:30 AM: Dec 7 is late
{
  let r = await call(env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo() });
  eq([r.status, r.json.code], [409, 'SUBMITTED_LATE_ADMIN_ONLY'], 'a submitted count\'s photos are an admin\'s to change after the deadline');
  r = await call(env, 'u-admin', 'backroom-photo-upload', { method: 'POST', body: photo() });
  eq([r.status, r.json.photo.role], [200, 'admin'], 'an admin can still add one');
  r = await call(env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo({ due: '2026-12-14' }) });
  eq([r.status, r.json.code], [409, 'NOT_OPEN'], 'next week\'s count does not open until Sunday');
  r = await call(env, 'u-admin', 'backroom-photo-upload', { method: 'POST', body: photo({ due: '2026-11-30' }) });
  eq([r.status, r.json.code], [409, 'BEFORE_START'], 'and nobody adds photos to a week before the first count');

  const rec = recordStatements(env);
  r = await call(env, 'u-admin', 'backroom-log', { query: '&store=BL1' });
  eq(r.json.weeks.map(w => [w.due, w.photos, w.photosGone]), [['2026-12-07', 2, false]], 'the log counts a week\'s live photos');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-12-07' });
  eq(Object.fromEntries(r.json.stores.map(x => [x.store, x.photos])), { BL1: 2, BL2: 0, BL4: 1, BL14: 0, BL16: 0, FW2: 0, LIVE: 0 }, 'all stores counts each store\'s photos');
  r = await call(env, 'u-admin', 'backroom-photos', { query: '&store=BL4&due=2026-12-07' });
  eq([r.json.photos.length, r.json.gone], [1, false], 'one count\'s gallery');
  r = await call(env, 'u-mgr1', 'backroom-photos', { query: '&store=BL4&due=2026-12-07' });
  eq(r.status, 403, 'only for a store you hold');
  eq(nestedScans(db, rec), [], 'no nested full scans in the photo queries');
}

// ── The 8-week cleanup, through the real nightly scheduled() ──────────────────
{
  at('2026-12-08T03:55:00.000Z');   // the 03:55 UTC run; Eastern date Mon Dec 7 → photos before Oct 12 go
  const put = (k) => env.MEDIA.put(k, new Uint8Array([1, 2, 3]));
  const old = (id, due, key) => db.prepare(`INSERT INTO backroom_photos (id, store, due_date, category_id, r2_key, content_type, bytes, taken_by, taken_label, taken_role, taken_at)
                                           VALUES (?, 'BL4', ?, NULL, ?, 'image/jpeg', 3, 'u-mgr2', 'x', 'manager', '2026-10-01T00:00:00.000Z')`).run(id, due, key);
  const ids = { gone: '11111111-1111-4111-8111-111111111111', edge: '22222222-2222-4222-8222-222222222222', young: '33333333-3333-4333-8333-333333333333', rogue: '44444444-4444-4444-8444-444444444444' };
  old(ids.gone, '2026-10-11', 'backroom/BL4/2026-10-11/a.jpg'); await put('backroom/BL4/2026-10-11/a.jpg'); await put('backroom/BL4/2026-10-11/a.thumb.jpg');
  old(ids.edge, '2026-10-12', 'backroom/BL4/2026-10-12/b.jpg'); await put('backroom/BL4/2026-10-12/b.jpg'); await put('backroom/BL4/2026-10-12/b.thumb.jpg');
  old(ids.young, '2026-10-13', 'backroom/BL4/2026-10-13/c.jpg'); await put('backroom/BL4/2026-10-13/c.jpg');
  old(ids.rogue, '2026-10-01', 'marketing/BL4/real-post.jpg'); await put('marketing/BL4/real-post.jpg');
  await put('backroom/BL4/2026-09-01/never-indexed.jpg');   // in the prefix, but no row: never touched
  const waits = [];
  const cronCtx = { waitUntil: (p) => { waits.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException: () => {} };
  const realDelete = env.MEDIA.delete;
  let deleteCalls = 0;
  env.MEDIA.delete = async (k) => { deleteCalls++; return realDelete(k); };
  try { await worker.scheduled({ cron: '55 3 * * *', scheduledTime: Date.now() }, env, cronCtx); } catch (_) { /* the snapshot rollup has no Clover here */ }
  await Promise.all(waits);
  env.MEDIA.delete = realDelete;
  eq(deleteCalls, 1, '🔑 one R2 call for the whole night, not two per photo (the 03:55 run is near its subrequest cap)');
  const state = (id) => db.prepare('SELECT deleted_by FROM backroom_photos WHERE id = ?').get(id).deleted_by;
  eq(state(ids.gone), 'retention', 'a photo 57 days old is deleted by the nightly run');
  ok(!r2Keys(env).some(k => k.startsWith('backroom/BL4/2026-10-11/')), '…both of its objects');
  eq([state(ids.edge), state(ids.young)], [null, null], '🔑 one 8 weeks to the day, and one 7 weeks 6 days, are kept');
  ok(r2Keys(env).includes('backroom/BL4/2026-10-12/b.jpg'), '…with their files');
  eq(state(ids.rogue), 'retention-refused', '🛑 a row whose key is outside backroom/ is refused: marked, so it cannot block the queue every night…');
  ok(r2Keys(env).includes('marketing/BL4/real-post.jpg'), '🛑 …and the Marketing file it points at is untouched');
  ok(r2Keys(env).includes('backroom/BL4/2026-09-01/never-indexed.jpg'), '🛑 the job deletes by row, never by listing the prefix');
  ok(r2Keys(env).some(k => k.endsWith('.jpg') && k.startsWith('backroom/BL1/2026-12-07/')), 'this week\'s photos are untouched');
  at('2026-12-08T14:30:00.000Z');
  const r = await call(env, 'u-admin', 'backroom-photos', { query: '&store=BL4&due=2026-10-05' });
  eq(r.json.gone, true, 'a week past the 8-week window says its photos are gone');
}

// ── Failure paths and the review's gaps ───────────────────────────────────────
{
  const t = env0();
  at('2026-12-07T19:00:00.000Z');
  const realPut = t.env.MEDIA.put;
  let puts = 0;
  t.env.MEDIA.put = async (k, b, o) => { if (++puts === 2) throw new Error('R2 down'); return realPut(k, b, o); };
  let r;
  try { r = await call(t.env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo() }); } catch (_) { r = { status: 500 }; }
  t.env.MEDIA.put = realPut;
  ok(r.status >= 500, 'a thumbnail that fails to store fails the upload');
  eq([r2Keys(t.env), t.db.prepare('SELECT COUNT(*) AS n FROM backroom_photos').get().n], [[], 0],
    '🛑 …and the image already stored is removed again: nothing in R2 without a row, which retention could never find');

  r = await call(t.env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo() });
  const id = r.json.photo.id;
  const realDelete = t.env.MEDIA.delete;
  t.env.MEDIA.delete = async () => { throw new Error('R2 down'); };
  try { r = await call(t.env, 'u-mgr1', 'backroom-photo-delete', { method: 'POST', body: { id } }); } catch (_) { r = { status: 500 }; }
  t.env.MEDIA.delete = realDelete;
  ok(r.status >= 500 && t.db.prepare('SELECT deleted_at FROM backroom_photos WHERE id = ?').get(id).deleted_at === null,
    'a delete R2 refuses leaves the photo live and shown, never "deleted" over files still there');
  eq((await call(t.env, 'u-mgr1', 'backroom-photo', { query: `&id=${id}&thumb=1` })).status, 200, '…its thumbnail still served');

  r = await call(t.env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo({ categoryId: true }) });
  eq([r.status, r.json.code], [400, 'UNKNOWN_CATEGORY'], 'a category id must be a whole number (true is not category 1)');
  r = await call(t.env, 'u-mgr1', 'backroom-photo-update', { method: 'POST', body: { id, categoryId: '12' } });
  eq([r.status, r.json.code], [400, 'UNKNOWN_CATEGORY'], '…on a re-tag too');
  r = await call(t.env, 'u-exec2', 'backroom-photo-update', { method: 'POST', body: { id, categoryId: 12 } });
  eq([r.status, r.json.code], [403, 'READ_ONLY'], 'an executive cannot re-tag');
  r = await call(t.env, 'u-admin', 'backroom-photo-upload', { method: 'POST', body: photo({ store: 'BL8' }) });
  eq(r.status, 409, 'a closed store takes no photos');
  // Memory is the point of the caps (an isolate's 128 MB is shared), so watch what reaches the decoder.
  const realAtob = globalThis.atob;
  let longest = 0;
  globalThis.atob = (x) => { longest = Math.max(longest, String(x).length); return realAtob(x); };
  r = await call(t.env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo({ thumb_b64: 'A'.repeat(700_004) }) });
  eq([r.status, r.json.code], [400, 'BAD_PHOTO'], 'a thumbnail over 700,000 base64 characters is refused');
  r = await call(t.env, 'u-mgr1', 'backroom-photo-upload', { method: 'POST', body: photo({ image_b64: 'A'.repeat(8_000_004) }) });
  eq([r.status, r.json.code], [400, 'BAD_PHOTO'], 'so is an image over 8,000,000');
  globalThis.atob = realAtob;
  ok(longest <= 700_000, `🔑 …and neither was ever decoded: the caps come BEFORE atob (longest decoded ${longest})`);
  const sec = await worker.fetch(req(`/?action=backroom-photo&id=${id}`, { secret: 'harness-secret-not-used' }), { ...t.env, SNAPSHOT_SECRET: 'harness-secret-not-used' }, ctx);
  ok(sec.status === 401 || sec.status === 403, '🛑 the shared X-Snapshot-Secret opens no photo');

  // Retention whose R2 call fails: nothing marked, the job reports it (and so alerts), all retried tomorrow.
  at('2026-12-08T03:55:00.000Z');
  t.db.prepare(`INSERT INTO backroom_photos (id, store, due_date, category_id, r2_key, content_type, bytes, taken_by, taken_label, taken_role, taken_at)
                VALUES ('55555555-5555-4555-8555-555555555555', 'BL1', '2026-10-05', NULL, 'backroom/BL1/2026-10-05/z.jpg', 'image/jpeg', 3, 'u', 'x', 'manager', '2026-10-05T00:00:00.000Z')`).run();
  t.env.MEDIA.delete = async () => { throw new Error('R2 down'); };
  const logs = [];
  const realLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };
  const waits = [];
  try { await worker.scheduled({ cron: '55 3 * * *', scheduledTime: Date.now() }, t.env, { waitUntil: (p) => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} }); } catch (_) {}
  await Promise.all(waits);
  console.log = realLog;
  t.env.MEDIA.delete = realDelete;
  eq(t.db.prepare("SELECT deleted_at FROM backroom_photos WHERE id = '55555555-5555-4555-8555-555555555555'").get().deleted_at, null,
    'when R2 refuses the night\'s delete, no row is marked: the batch is retried tomorrow');
  ok(logs.some(l => /backroom-photo-retention:.*"failed":1.*"error"/.test(l)), '…and the job reports an error, which raises the job alert');
}

// The switch before migration-098, and a week past the window.
{
  const t = env0({ photos: false });
  at('2026-12-07T19:00:00.000Z');
  let r = await call(t.env, 'u-admin', 'backroom-settings', { method: 'POST', body: { photoRequired: true } });
  eq([r.status, r.json.code], [503, 'NOT_MIGRATED'], '🔑 photos cannot be required before they can be taken (it would refuse every submit)');
  r = await call(t.env, 'u-admin', 'backroom-settings', { method: 'POST', body: { photoRequired: false } });
  eq(r.status, 200, '…turning it off is always allowed');

  const u = env0();
  u.db.prepare(`INSERT INTO backroom_submissions (store, due_date, submitted_by, submitted_label, submitted_role, submitted_at, late)
                VALUES ('BL4', '2026-09-14', 'u-mgr2', 'x', 'manager', '2026-09-14T15:00:00.000Z', 0)`).run();
  await call(u.env, 'u-admin', 'backroom-settings', { method: 'POST', body: { photoRequired: true } });
  r = await call(u.env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-09-21', counts: { 1: 1 } } });
  eq(r.status, 200, 'an admin correcting a week past the 8-week window is not asked for a photo that would be deleted tonight');
  r = await call(u.env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 1 } } });
  eq([r.status, r.json.code], [409, 'PHOTO_REQUIRED'], '…but this week\'s count still needs one');
}

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
