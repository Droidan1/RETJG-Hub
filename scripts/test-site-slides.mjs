// Home page hero slides (website pilot, Phase 2 slice 4b): a reviewer saves a slide, approves it into
// its window, pulls it and orders it; the website reads GET /public/v1/slides and its photos through
// /public/v1/img/slide/<slideId>/<photoId>.<ext>. Plan: docs/plans/bargainlane-website.md §7, slice 4b,
// "Contract (fixed 2026-12-01 …)" and its "Measured by" lines. Each block below is one of them.
//
// 🛑 /public/v1/* sits ABOVE every auth gate, so most of what this suite asserts is what the public
// side must NOT show. Drives the real worker.fetch with a pinned clock, as test-bin-preview.mjs does;
// the only fakes are the platform (sqlite D1 loaded from the real migrations, in-memory R2).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
// A block that throws is one failure, and the rest of the suite still runs (so a run against the
// worker without this change reports every check, not the first crash).
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
}

blockNetwork();
const worker = await loadWorker(repo);
const M096 = fs.readFileSync(path.join(repo, 'migration-096.sql'), 'utf8');
function setup(withSlides) {
  const { db, env } = makeEnv(repo);
  for (const f of ['migration-020.sql', 'migration-093.sql']) db.exec(fs.readFileSync(path.join(repo, f), 'utf8'));
  if (withSlides) db.exec(M096);
  applyMigrationAlters(db, repo);
  return { db, env };
}
const { db, env } = setup(true);

// Two more reviewers-that-aren't, beside the harness's manager (u-mgr2): an admin whose Bargain Lane
// grant is only executive (a "BL viewer"), and an admin of E-Commerce alone.
{
  const exp = new Date(Date.now() + 3600e3).toISOString();
  for (const [id, email, grants] of [['u-adv', 'viewer@retjg.com', [['bl', 'executive', null]]], ['u-ecom', 'ecom@retjg.com', [['ecom', 'admin', null]]]]) {
    db.prepare("INSERT INTO users (id,email,role,stores,status,created_at) VALUES (?,?,'admin',NULL,'active','2026-01-01')").run(id, email);
    for (const g of grants) db.prepare('INSERT INTO user_grants (user_id,business_id,role,units) VALUES (?,?,?,?)').run(id, ...g);
    db.prepare('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)').run('sess-' + id, id, exp, exp);
  }
}

// ── The clock. Every time the code reads comes from Date.now(). ─────────────
let NOW = Date.parse('2026-12-02T15:00:00Z'); // Wednesday, 10:00 Eastern
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };

// ── Request helpers ─────────────────────────────────────────────────────────
async function call(action, { user = 'u-admin', method, body, secret, qs = '', e = env } = {}) {
  const r = await worker.fetch(req(`/?action=${action}${qs}`, { user: secret ? undefined : user || undefined, method: method || (body ? 'POST' : 'GET'), body, secret }), e, ctx);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text };
}
async function pub(p, method = 'GET', e = env) {
  const r = await worker.fetch(new Request('https://api.retjghub.com' + p, { method }), e, ctx);
  const text = method === 'HEAD' ? '' : await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text, headers: r.headers };
}
const feed = async () => (await pub('/public/v1/slides')).body;
const feedIds = async () => ((await feed())?.slides || []).map(s => s.id);
const maxAge = async () => Number((/max-age=(\d+)/.exec((await pub('/public/v1/slides')).headers.get('cache-control') || '') || [])[1]);
const rev = (id) => db.prepare('SELECT revision FROM site_slides WHERE id = ?').get(id)?.revision;
const audits = (id) => db.prepare("SELECT COUNT(*) n FROM content_audit WHERE entity = 'site_slide' AND entity_id = ?").get(String(id)).n;
const imgOf = (f, id) => (f?.slides || []).find(s => s.id === id)?.image;
const imgPath = (u) => (u ? new URL(u).pathname : '/public/v1/img/slide/999/999.jpeg');

// ── Photos, inserted the way photo-upload does ──────────────────────────────
const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-a${String(n).repeat(3)}-${String(n).repeat(12)}`;
const BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
async function photo(n, store = 'BL1', type = 'retail', status = 'new') {
  const key = `marketing/${store}/${type}/2026-12/${uuid(n % 10)}${n}.jpeg`;
  const r = db.prepare(`INSERT INTO marketing_photos (store, photo_type, r2_key, content_type, bytes, uploader, status, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(store, type, key, 'image/jpeg', BYTES.length, 'alyson@bargainlane.com', status, '2026-12-01T15:00:00.000Z');
  await env.MEDIA.put(key, BYTES, { httpMetadata: { contentType: 'image/jpeg' } });
  return Number(r.lastInsertRowid);
}
const PH = [];
for (let i = 1; i <= 12; i++) PH.push(await photo(i, i % 2 ? 'BL1' : 'BL4', i % 3 ? 'retail' : 'bins'));
const teamPhoto = await photo(20, 'BL4', 'team');
const otherPhoto = await photo(22, 'BL1', 'other');
const eventPhoto = await photo(23, 'BL4', 'event');
const rejectedPhoto = await photo(21, 'BL1', 'retail', 'rejected');

// Store pages: Coliseum (BL1) and Dupont (BL4) public, South Bend (BL2) off and on Central time.
db.prepare("INSERT INTO store_settings (store, tz, public, revision, updated_at) VALUES ('BL1','America/New_York',1,1,'2026-12-01'), ('BL4','America/Indiana/Indianapolis',1,1,'2026-12-01'), ('BL2','America/Chicago',0,1,'2026-12-01')").run();

// A slide as the page saves one: Eastern wall times unless it names a store.
const BASE = { headline: 'Ready to host', line: 'Tables, chairs and serveware', price: '$5–$40', photoId: PH[0], startsAt: '2026-12-02T09:00', endsAt: '2026-12-30T21:00' };
async function mk(over = {}, user = 'u-admin') {
  const r = await call('site-slide-save', { user, body: { ...BASE, ...over } });
  if (r.status !== 200) throw new Error(`save refused: ${r.status} ${r.text.slice(0, 160)}`);
  return r.body.slide;
}
async function approve(id, user = 'u-admin') {
  const r = await call('site-slide-approve', { user, body: { id, revision: rev(id) } });
  if (r.status !== 200) throw new Error(`approve refused: ${r.status} ${r.text.slice(0, 160)}`);
  return r.body.slide;
}
const pull = (id, reason) => call('site-slide-pull', { body: { id, ...(reason === undefined ? {} : { reason }) } });

console.log('home page hero slides');

const ACTIONS = ['site-slides', 'site-slide-save', 'site-slide-approve', 'site-slide-pull', 'site-slide-order', 'site-slide-photos'];
const READS = ['site-slides', 'site-slide-photos'];

// ── M0: the migration ───────────────────────────────────────────────────────
await section('M0', async () => {
  let rerun = null; try { db.exec(M096); } catch (e) { rerun = String(e.message); }
  eq(rerun, null, 'M0 migration-096 runs a second time without error (re-runnable)');
  const cols = db.prepare("SELECT name FROM pragma_table_info('site_slides')").all().map(r => r.name);
  eq(cols, ['id', 'headline', 'line', 'price', 'button_label', 'button_url', 'store', 'photo_id', 'sort', 'status', 'starts_at', 'ends_at',
    'revision', 'created_by', 'created_at', 'updated_at', 'approved_by', 'approved_at', 'pulled_by', 'pulled_at', 'pull_reason'], 'M0 site_slides has the contract\'s columns');
  eq(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='site_slides' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name), ['idx_site_slides_live'], 'M0 one index, for the feed');
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT id FROM site_slides WHERE status = 'approved' AND ends_at > ? ORDER BY sort, starts_at, id").all('x').map(r => r.detail).join(' | ');
  ok(/idx_site_slides_live/.test(plan), `M0 the feed's query uses it (${plan})`);
  let bad = null; try { db.prepare("INSERT INTO site_slides (headline, photo_id, status, starts_at, ends_at, created_by, created_at, updated_at) VALUES ('x',1,'live','a','b','c','d','e')").run(); } catch (e) { bad = e.message; }
  ok(/CHECK/.test(bad || ''), 'M0 status is draft, approved or pulled only');
  ok(!/ALTER|DROP|\bINSERT\b|\bUPDATE\b|\bDELETE\b/i.test(M096.replace(/--[^\n]*/g, '')), 'M0 the migration only creates (no ALTER, DROP or data change)');
});

// ── G: who may call them ────────────────────────────────────────────────────
await section('G', async () => {
  for (const a of ACTIONS) {
    const body = READS.includes(a) ? undefined : { id: 1 };
    const r = await call(a, { user: 'u-su', body });
    ok(r.body?.code !== 'UNCLASSIFIED_ACTION' && r.body?.code !== 'NOT_MIGRATED' && (r.status !== 404 || r.body?.error === 'No such slide'),
      `G ${a} is a classified, routed action (${r.status} ${r.body?.code || r.body?.error || ''})`);
    eq((await call(a, { user: null, body })).status, 401, `G ${a} needs a session`);
    const s = await call(a, { secret: env.SNAPSHOT_SECRET, body });
    eq([s.status, s.body?.code], [403, 'SESSION_ONLY'], `G 🛑 ${a} refuses the leaked X-Snapshot-Secret`);
    const m = await call(a, { user: 'u-mgr2', body });
    eq([m.status, m.body?.code], [403, 'REVIEWER_ONLY'], `G 🛑 ${a}: a store manager is not a reviewer`);
    const v = await call(a, { user: 'u-adv', body });
    eq([v.status, v.body?.code], [403, 'REVIEWER_ONLY'], `G 🛑 ${a}: an admin whose Bargain Lane grant is only executive is not a reviewer`);
    eq((await call(a, { user: 'u-ecom', body })).status, 403, `G ${a}: an admin of E-Commerce alone gets nothing`);
  }
  eq((await call('site-slides', { user: 'u-admin' })).status, 200, 'G an admin whose Bargain Lane grant is admin lists slides');
  eq((await call('site-slides', { user: 'u-su' })).status, 200, 'G so does a superuser');
  eq((await call('site-slide-save', { method: 'GET' })).status, 405, 'G writes are POST only');
  eq((await call('site-slides', { method: 'POST', body: {} })).status, 405, 'G the list is GET only');
  eq((await call('site-slide-photos', { method: 'POST', body: {}, qs: '&store=BL4&type=retail' })).status, 405, 'G the photo list is GET only');
});

// ── P: the picker's photos, and the /p/ rule (retail, bins or event only) ───
await section('P', async () => {
  const r = await call('site-slide-photos', { qs: '&store=BL4&type=retail' });
  eq(r.status, 200, 'P a reviewer lists one store\'s photos of one type');
  const want = db.prepare("SELECT id FROM marketing_photos WHERE store = 'BL4' AND photo_type = 'retail' AND status != 'rejected' ORDER BY created_at DESC, id DESC").all().map(x => x.id);
  eq((r.body?.photos || []).map(x => x.id), want, 'P   newest first, that store and type only');
  eq(Object.keys(r.body?.photos?.[0] || {}).sort(), ['createdAt', 'id'], 'P   only id and time leave the worker (no R2 key, no uploader)');
  ok(!(await call('site-slide-photos', { qs: '&store=BL1&type=retail' })).body?.photos?.some(x => x.id === rejectedPhoto), 'P 🛑 a rejected photo is not offered');
  eq((await call('site-slide-photos', { qs: '&store=BL4&type=event' })).body?.photos?.map(x => x.id), [eventPhoto], 'P event photos are offered');
  for (const t of ['team', 'other', '', 'video']) {
    eq((await call('site-slide-photos', { qs: `&store=BL4&type=${t}` })).status, 400, `P 🛑 the type ${JSON.stringify(t)} is refused`);
  }
  eq((await call('site-slide-photos', { qs: '&store=XX9&type=retail' })).status, 400, 'P an unknown store is refused');
});

// ── V: save validation ──────────────────────────────────────────────────────
let first;
await section('V', async () => {
  const before = db.prepare("SELECT COUNT(*) n FROM content_audit WHERE entity = 'site_slide'").get().n;
  const s = await call('site-slide-save', { body: { ...BASE, buttonLabel: 'See the stores', buttonUrl: '/stores' } });
  eq(s.status, 200, 'V an admin saves a slide');
  first = s.body?.slide;
  eq([first?.status, first?.phase, first?.revision], ['draft', 'draft', 1], 'V   as a draft at revision 1');
  eq([first?.startsAt, first?.endsAt], ['2026-12-02T14:00:00.000Z', '2026-12-31T02:00:00.000Z'], 'V   its times read as Eastern (9 AM EST = 14:00Z)');
  eq([first?.store, first?.timezone, first?.buttonUrl], [null, 'America/New_York', '/stores'], 'V   chain-wide, in Eastern time');
  eq(db.prepare("SELECT COUNT(*) n FROM content_audit WHERE entity = 'site_slide'").get().n, before + 1, 'V   and audited in the same batch');
  eq(db.prepare("SELECT entity_id, action, actor_email FROM content_audit WHERE entity = 'site_slide' ORDER BY id DESC LIMIT 1").get(),
    { entity_id: String(first?.id), action: 'save', actor_email: 'bgeorges@retjg.com' }, '   with the new id, the action and who');
  // 🛑 Same batch, not just a row each: when the audit write fails, the slide is not written either.
  {
    const realPrep = env.DB.prepare;
    const boom = () => { throw new Error('audit write failed'); };
    const failing = (st) => ({ ...st, bind: (...a) => failing(st.bind(...a)), run: async () => boom(), all: async () => boom(),
      first: async () => boom(), inBatch: async () => boom(), inBatchSync: boom });
    env.DB.prepare = (sql) => /^\s*INSERT INTO content_audit/.test(sql) ? failing(realPrep.call(env.DB, sql)) : realPrep.call(env.DB, sql);
    const n0 = db.prepare('SELECT COUNT(*) n FROM site_slides').get().n;
    // The batch rejects, and like Bin Preview's the handler lets it throw (a 500 from the runtime).
    let r;
    try { r = await call('site-slide-save', { body: { ...BASE, headline: 'No audit, no slide' } }); }
    catch (e) { r = { status: `threw: ${e.message}` }; }
    finally { env.DB.prepare = realPrep; }
    ok(r.status !== 200, `V 🛑 a save whose audit row fails is not reported saved (${r.status})`);
    eq([db.prepare('SELECT COUNT(*) n FROM site_slides').get().n, db.prepare("SELECT COUNT(*) n FROM site_slides WHERE headline = 'No audit, no slide'").get().n],
      [n0, 0], 'V 🛑 and the slide is not written either: the audit is in the same batch');
  }

  const refused = async (over, m, code) => {
    const r = await call('site-slide-save', { body: { ...BASE, ...over } });
    eq([r.status, ...(code ? [r.body?.code] : [])], [400, ...(code ? [code] : [])], `V 🛑 ${m}`);
  };
  await refused({ headline: 'x'.repeat(41) }, 'a headline over 40 characters is refused');
  await refused({ headline: '   ' }, 'a blank headline is refused');
  await refused({ headline: undefined }, 'a slide needs a headline');
  await refused({ line: 'x'.repeat(91) }, 'a line over 90 characters is refused');
  await refused({ price: 'x'.repeat(21) }, 'a price over 20 characters is refused');
  await refused({ buttonLabel: 'x'.repeat(25), buttonUrl: '/stores' }, 'a button label over 24 characters is refused');
  await refused({ buttonLabel: 'Go', buttonUrl: '/' + 'a'.repeat(500) }, 'a link over 500 characters is refused', 'BAD_BUTTON_URL');
  await refused({ subtitle: 'x' }, 'an unknown key is refused, not ignored');
  await refused({ status: 'approved' }, 'a status in the body is refused (approval is its own action)');
  await refused({ buttonLabel: 'Shop now' }, 'a label with no link is refused', 'BUTTON_PAIR');
  await refused({ buttonUrl: '/stores' }, 'a link with no label is refused', 'BUTTON_PAIR');
  await refused({ buttonLabel: '', buttonUrl: '/stores' }, 'an empty label with a link is refused', 'BUTTON_PAIR');
  for (const u of ['http://bargainlane.com/', 'https://evil.example/', 'javascript:alert(1)', '//evil.example', '/\\evil.example',
    'https://bargainlane.com.evil.example/', 'https://bidfta.com@evil.example/', 'https://evil.example/#.bidfta.com', 'https://xbidfta.com/',
    'https://bargainlane.com:8443/', 'https://user:pw@www.bargainlane.com/', '/Stores', '/stores?x=1', '/stores/../admin',
    'data:text/html,<b>x</b>', 'stores', 'https://www.bargainlane.com/"onmouseover="x', 'https://mylty.co/', ' /stores', 'https://bidfta.com./',
    // The site side's five (coordinator, 2026-12-01), and the two the URL parser would otherwise hide.
    '//evilhost', 'https://user@bidfta.com', 'https://bidfta.com:8443', 'https://evilbidfta.com', 'https://bidfta.com.evil.com',
    'https://@bidfta.com/', 'https://bidfta.com:443/', '///evilhost', '//']) {
    await refused({ buttonLabel: 'Go', buttonUrl: u }, `the link ${JSON.stringify(u)} is refused`, 'BAD_BUTTON_URL');
  }
  for (const u of ['/', '/stores', '/stores/coliseum', '/stores/indy-east/', 'https://www.bargainlane.com/bargain-bins/', 'https://bargainlane.com/',
    'https://start.mylty.co/join', 'https://bidfta.com/', 'https://www.bidfta.com/search?q=fort+wayne', 'https://auctions.bidfta.com/x']) {
    const r = await call('site-slide-save', { body: { ...BASE, buttonLabel: 'Go', buttonUrl: u } });
    eq(r.status, 200, `V the link ${u} is allowed`);
  }
  // 🔑 A path is saved exactly when the site's own rule accepts it, so no saved button is dropped there.
  const SITE_PATH = /^\/(?!\/)[a-z0-9\/-]*$/;
  for (const u of ['/', '/stores', '/stores/', '/stores//x', '/a-b/c-9', '//evilhost', '//', '/Stores', '/stores?x', '/stores#x', '/st ores', '/stores.',
    '/\\evil', '/é', 'stores', '']) {
    const r = await call('site-slide-save', { body: { ...BASE, buttonLabel: 'Go', buttonUrl: u } });
    const saved = r.status === 200;
    // An empty link with a label is a lone label, refused before the path rule.
    eq(saved, SITE_PATH.test(u), `V the path ${JSON.stringify(u)} is ${SITE_PATH.test(u) ? 'saved' : 'refused'}, as the site's rule says`);
  }
  await refused({ store: 'XX9' }, 'an unknown store is refused');
  await refused({ store: '' }, 'an empty store is refused (null means every store)');
  await refused({ photoId: rejectedPhoto }, 'a rejected photo is refused', 'BAD_PHOTO');
  await refused({ photoId: 99999 }, 'a photo that does not exist is refused', 'BAD_PHOTO');
  await refused({ photoId: '7' }, 'a photo id must be a number');
  await refused({ startsAt: '2026-12-09T21:00', endsAt: '2026-12-02T09:00' }, 'a slide must end after it starts');
  await refused({ endsAt: '2026-12-02T09:00' }, 'an empty window is refused');
  await refused({ startsAt: '2026-12-01T09:00', endsAt: '2027-02-01T09:01' }, 'a window over 62 days is refused');
  await refused({ startsAt: '2026-12-02 09:00' }, 'times are YYYY-MM-DDTHH:MM');
  await refused({ startsAt: '2026-12-02T09:00:00Z' }, 'never a UTC instant');
  await refused({ startsAt: '2026-02-30T09:00' }, 'an impossible date is refused');
  await refused({ startsAt: '2027-03-14T02:30', endsAt: '2027-03-20T09:00' }, 'a time the clocks skip is refused', 'NONEXISTENT_LOCAL_TIME');
  eq((await call('site-slide-save', { body: { ...BASE, startsAt: '2026-12-01T09:00', endsAt: '2027-02-01T09:00' } })).status, 200, 'V a 62-day window is allowed');
  // The /p/ rule (PUBLIC_PHOTO_TYPES): retail, bins or event, from any store; never team or "other".
  eq((await call('site-slide-save', { body: { ...BASE, photoId: eventPhoto, store: 'BL1' } })).status, 200, 'V an event photo, from any store, is allowed');
  await refused({ photoId: teamPhoto }, 'a team photo is refused', 'BAD_PHOTO');
  await refused({ photoId: otherPhoto }, 'an "other" photo is refused', 'BAD_PHOTO');
  // One store: its own time zone. South Bend is on Central here: 9 AM CST = 15:00Z.
  const sb = await call('site-slide-save', { body: { ...BASE, store: 'BL2' } });
  eq([sb.status, sb.body?.slide?.startsAt, sb.body?.slide?.timezone], [200, '2026-12-02T15:00:00.000Z', 'America/Chicago'], 'V a one-store slide takes the store\'s time zone');
  eq(sb.body?.stores?.BL2, { timezone: 'America/Chicago', public: false }, 'V   and the list says which zone and whether its page is public');
});

// ── F1: the feed shows only approved slides inside their window ─────────────
let live1;
await section('F1', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-02T15:00:00Z');
  const d = await mk({ startsAt: '2026-12-03T09:00', endsAt: '2026-12-04T21:00' });  // 14:00Z on the 3rd → 02:00Z on the 5th
  eq(await feedIds(), [], 'F1 🛑 a draft is not in the feed');
  // A draft whose window covers now: status alone keeps it off.
  const dNow = await mk({ headline: 'SECRET draft', startsAt: '2026-12-01T09:00', endsAt: '2026-12-20T09:00' });
  const f0 = await pub('/public/v1/slides');
  eq((f0.body?.slides || []).length, 0, 'F1 🛑 an unapproved slide inside its window is not in the feed');
  ok(!/SECRET/.test(f0.text), 'F1   nor is any of its text');
  eq((await pub(`/public/v1/img/slide/${dNow.id}/${dNow.photoId}.jpeg`)).status, 404, 'F1 🛑 and its photo 404s');
  eq((await pub(`/public/v1/img/slide/${dNow.id}/${dNow.photoId}.jpeg`, 'HEAD')).status, 404, 'F1 🛑   HEAD too');
  live1 = await approve(d.id);
  eq(live1?.phase, 'scheduled', 'F1 approved before its start reads "scheduled"');
  eq(await feedIds(), [], 'F1 🛑 a slide before its start is not in the feed');
  eq((await pub(`/public/v1/img/slide/${d.id}/${d.photoId}.jpeg`)).status, 404, 'F1 🛑 and its photo 404s');
  eq((await pub(`/public/v1/img/slide/${d.id}/${d.photoId}.jpeg`, 'HEAD')).status, 404, 'F1 🛑   HEAD too');
  at('2026-12-03T13:59:59Z');
  eq(await feedIds(), [], 'F1 absent 1 s before it starts');
  at('2026-12-03T14:00:00Z');
  const f = await feed();
  eq((f?.slides || []).map(s => s.id), [d.id], 'F1 present at its start');
  const u = imgOf(f, d.id);
  eq(u, `https://api.retjghub.com/public/v1/img/slide/${d.id}/${d.photoId}.jpeg`, 'F1   with its image through the slide image route');
  const im = await pub(imgPath(u));
  eq(im.status, 200, 'F1   which serves the photo');
  eq([im.headers.get('content-type'), im.headers.get('x-content-type-options'), im.headers.get('content-security-policy'), im.headers.get('access-control-allow-origin')],
    ['image/jpeg', 'nosniff', "default-src 'none'; sandbox", '*'], 'F1   with the preview image route\'s headers');
  eq((await pub(imgPath(u), 'HEAD')).status, 200, 'F1   HEAD answers too');
  eq((await pub(`/public/v1/img/slide/${d.id}/${PH[1]}.jpeg`)).status, 404, 'F1 🛑 a live slide cannot be used to reach another photo');
  eq((await pub(`/public/v1/img/slide/${d.id}/${d.photoId}.png`)).status, 404, 'F1 🛑 nor the wrong extension');
  eq((await pub(`/public/v1/img/slide/${d.id}/0${d.photoId}.jpeg`)).status, 404, 'F1 🛑 nor a zero-padded id');
  eq((await pub(`/public/v1/img/${d.id}/${d.photoId}.jpeg`)).status, 404, 'F1 🛑 nor the bin-preview route with a slide id');
  eq((await pub('/public/v1/slides/')).status, 404, 'F1 only the exact feed path answers');
  eq((await pub('/public/v1/slides', 'POST')).status, 405, 'F1 the feed is read-only');
  at('2026-12-05T01:59:59Z');
  eq(await feedIds(), [d.id], 'F1 still present 1 s before its end');
  at('2026-12-05T02:00:00Z');
  eq(await feedIds(), [], 'F1 🛑 absent at its end');
  eq((await pub(imgPath(u))).status, 404, 'F1 🛑 and its photo stops too');
  eq((await pub(imgPath(u), 'HEAD')).status, 404, 'F1 🛑   HEAD too');
  const l = await call('site-slides');
  eq(l.body?.slides?.find(s => s.id === d.id)?.phase, 'expired', 'F1 the Hub lists it as expired');
});

// ── F2: a pull empties the feed at once ─────────────────────────────────────
await section('F2', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-03T15:00:00Z');
  const s = await approve((await mk({ headline: 'Pull me' })).id);
  const u = imgOf(await feed(), s.id);
  eq((await pub(imgPath(u))).status, 200, 'F2 a live slide\'s photo is served');
  const before = audits(s.id);
  const p = await pull(s.id, 'Wrong price');
  eq([p.status, p.body?.slide?.phase, p.body?.slide?.pullReason], [200, 'pulled', 'Wrong price'], 'F2 a reviewer pulls it');
  eq(await feedIds(), [], 'F2 🛑 the feed is empty at once (same clock, no wait)');
  eq((await pub(imgPath(u))).status, 404, 'F2 🛑 and its photo 404s at once');
  eq((await pub(imgPath(u), 'HEAD')).status, 404, 'F2 🛑   HEAD too');
  eq(audits(s.id), before + 1, 'F2   audited');
  const again = await pull(s.id);
  eq([again.status, again.body?.alreadyPulled], [200, true], 'F2 a second pull changes nothing');
  eq(audits(s.id), before + 1, 'F2   and records nothing');
  const d = await mk({ headline: 'Not approved' });
  eq([(await pull(d.id)).status, (await pull(d.id)).body?.code], [409, 'NOT_APPROVED'], 'F2 a draft is not on the site, so it cannot be pulled');
  eq((await call('site-slide-pull', { body: { id: d.id, reason: 'x'.repeat(501) } })).status, 400, 'F2 a reason over 500 characters is refused');
  eq((await call('site-slide-pull', { body: { id: d.id, why: 'x' } })).status, 400, 'F2 an unknown key is refused');
  eq((await call('site-slide-pull', { body: { id: 424242 } })).status, 404, 'F2 an unknown slide is a 404');
  eq((await call('site-slide-save', { body: { ...BASE, id: s.id, revision: rev(s.id) } })).body?.code, 'NOT_EDITABLE', 'F2 a pulled slide cannot be edited back onto the site');
  eq((await call('site-slide-approve', { body: { id: s.id, revision: rev(s.id) } })).body?.code, 'NOT_DRAFT', 'F2 nor approved again');
  // In the list for 30 days, then gone from it.
  ok((await call('site-slides')).body?.slides?.some(x => x.id === s.id && x.phase === 'pulled'), 'F2 the list shows it as pulled');
  at('2027-01-02T16:00:00Z');
  ok(!(await call('site-slides')).body?.slides?.some(x => x.id === s.id), 'F2 and drops it after 30 days');
  ok((await call('site-slides')).body?.slides?.some(x => x.id === d.id), 'F2   while a draft stays, however old');
});

// ── F3: at most 5, in sort → startsAt → id order ────────────────────────────
await section('F3', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-10T15:00:00Z');
  // Seven live slides. Their starts differ so the tie-breaks can be seen.
  const starts = ['2026-12-10T06:00', '2026-12-10T05:00', '2026-12-10T04:00', '2026-12-10T03:00', '2026-12-10T02:00', '2026-12-10T01:00', '2026-12-10T00:00'];
  const ids = [];
  for (let i = 0; i < 7; i++) ids.push((await approve((await mk({ headline: `Slide ${i}`, photoId: PH[i], startsAt: starts[i], endsAt: '2026-12-20T21:00' })).id)).id);
  eq(db.prepare('SELECT sort FROM site_slides ORDER BY id').all().map(r => r.sort), [1, 2, 3, 4, 5, 6, 7], 'F3 a new slide goes last in the order');
  eq(await feedIds(), ids.slice(0, 5), 'F3 🛑 at most 5 slides, in the order they were made');
  const r = await call('site-slide-order', { body: { ids: [ids[6], ids[5], ids[0]] } });
  eq(r.status, 200, 'F3 a reviewer sets the order');
  eq(db.prepare('SELECT sort FROM site_slides WHERE id IN (?,?,?) ORDER BY sort').all(ids[6], ids[5], ids[0]).map(x => x.sort), [1, 2, 3], 'F3   sort is first to last');
  // ids[1] keeps sort 2 and ids[2] sort 3: ties with ids[5] and ids[0], broken by start (earlier first), then id.
  eq(await feedIds(), [ids[6], ids[5], ids[1], ids[2], ids[0]], 'F3 the feed follows sort, then the earlier start');
  db.prepare('UPDATE site_slides SET sort = 0, starts_at = ? WHERE id IN (?,?,?,?,?,?,?)').run('2026-12-10T05:00:00.000Z', ...ids);
  eq(await feedIds(), ids.slice(0, 5), 'F3 and, with sort and start equal, the lower id');
  eq(audits(ids[6]), 3, 'F3 each slide\'s place is audited (save, approve, order)');
  eq((await call('site-slide-order', { body: { ids: [ids[0], ids[0]] } })).status, 400, 'F3 an id twice is refused');
  eq((await call('site-slide-order', { body: { ids: [ids[0], 424242] } })).body?.code, 'UNKNOWN_SLIDE', 'F3 an unknown id is refused');
  eq((await call('site-slide-order', { body: { ids: [] } })).status, 400, 'F3 an empty order is refused');
  eq((await call('site-slide-order', { body: { ids: Array.from({ length: 51 }, (_, i) => i + 1) } })).status, 400, 'F3 more than 50 ids is refused');
  eq((await call('site-slide-order', { body: { ids: [ids[0]], sort: 1 } })).status, 400, 'F3 an unknown key is refused');
  eq((await call('site-slide-order', { body: { ids: ['1'] } })).status, 400, 'F3 ids are numbers');
  const list = await call('site-slides');
  const off = Object.fromEntries((list.body?.slides || []).map(s => [s.id, [s.onSite, s.offSite]]));
  eq([off[ids[0]], off[ids[5]]], [[true, null], [false, 'over_limit']], 'F3 the list says which live slides the site gets, and why not');
});

// ── F4: a one-store slide is hidden while that store's page is not public ───
await section('F4', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-10T15:00:00Z');
  const sb = await approve((await mk({ headline: 'At South Bend', store: 'BL2', photoId: PH[1] })).id);
  const all = await approve((await mk({ headline: 'Every store', photoId: PH[2] })).id);
  const col = await approve((await mk({ headline: 'At Coliseum', store: 'BL1', photoId: PH[3] })).id);
  eq(await feedIds(), [all.id, col.id], 'F4 🛑 a slide for a store whose page is off is left out');
  eq((await pub(`/public/v1/img/slide/${sb.id}/${sb.photoId}.jpeg`)).status, 404, 'F4 🛑 and its photo 404s');
  eq((await pub(`/public/v1/img/slide/${sb.id}/${sb.photoId}.jpeg`, 'HEAD')).status, 404, 'F4 🛑   HEAD too');
  eq((await call('site-slides')).body?.slides?.find(s => s.id === sb.id)?.offSite, 'store_not_public', 'F4 the list says why');
  db.prepare("UPDATE store_settings SET public = 1 WHERE store = 'BL2'").run();
  eq(await feedIds(), [sb.id, all.id, col.id], 'F4 it shows once the store\'s page is switched on');
  eq((await feed())?.slides?.[0]?.store, 'BL2', 'F4   naming its store');
  eq((await pub(`/public/v1/img/slide/${sb.id}/${sb.photoId}.jpeg`)).status, 200, 'F4   and its photo is served');
  db.prepare("UPDATE store_settings SET public = 0 WHERE store = 'BL2'").run();
  eq(await feedIds(), [all.id, col.id], 'F4 🛑 and goes again when it is switched off');
  eq((await pub(`/public/v1/img/slide/${sb.id}/${sb.photoId}.jpeg`)).status, 404, 'F4 🛑 photo included');
  eq((await pub(`/public/v1/img/slide/${sb.id}/${sb.photoId}.jpeg`, 'HEAD')).status, 404, 'F4 🛑   HEAD too');
  db.prepare("DELETE FROM store_settings WHERE store = 'BL2'").run();
  eq(await feedIds(), [all.id, col.id], 'F4 🛑 a store with no settings at all has no page');
  db.prepare("INSERT INTO store_settings (store, tz, public, revision, updated_at) VALUES ('BL2','America/Chicago',0,1,'2026-12-01')").run();
});

// ── F5: a slide whose photo is rejected or unsafe is left out whole ─────────
await section('F5', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-10T15:00:00Z');
  const fresh = [];
  for (let i = 0; i < 6; i++) fresh.push(await photo(40 + i, 'BL4', 'retail'));
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push((await approve((await mk({ headline: `P${i}`, photoId: fresh[i] })).id)).id);
  eq(await feedIds(), ids.slice(0, 5), 'F5 five of six show');
  const keep = db.prepare('SELECT * FROM marketing_photos WHERE id = ?').get(fresh[0]);
  const check = async (what, sql, ...args) => {
    db.prepare(sql).run(...args, fresh[0]);
    const f = await pub('/public/v1/slides');
    eq((f.body?.slides || []).map(s => s.id), ids.slice(1, 6), `F5 🛑 ${what}: the slide is left out whole, and the sixth takes its place`);
    ok(!f.text.includes('P0'), `F5   ${what}: none of its text is in the feed`);
    eq((await pub(`/public/v1/img/slide/${ids[0]}/${fresh[0]}.jpeg`)).status, 404, `F5 🛑 ${what}: its photo 404s`);
    eq((await call('site-slides')).body?.slides?.find(s => s.id === ids[0])?.offSite, 'photo_unavailable', `F5   ${what}: the list says why`);
    db.prepare('UPDATE marketing_photos SET status = ?, content_type = ?, r2_key = ?, store = ?, photo_type = ? WHERE id = ?').run(keep.status, keep.content_type, keep.r2_key, keep.store, keep.photo_type, fresh[0]);
    eq(await feedIds(), ids.slice(0, 5), `F5   ${what}: and it is back once the photo is`);
  };
  await check('a rejected photo', "UPDATE marketing_photos SET status = 'rejected' WHERE id = ?");
  // The /p/ rule, re-checked on every read: a photo that became team (or "other") after approval.
  await check('a photo that became team after approval', "UPDATE marketing_photos SET photo_type = 'team' WHERE id = ?");
  await check('a photo that became "other" after approval', "UPDATE marketing_photos SET photo_type = 'other' WHERE id = ?");
  await check('an SVG (unsafe type)', "UPDATE marketing_photos SET content_type = 'image/svg+xml' WHERE id = ?");
  await check('a non-image type', "UPDATE marketing_photos SET content_type = 'text/html' WHERE id = ?");
  await check('a key outside the marketing folder', "UPDATE marketing_photos SET r2_key = 'bin-dumps/BL4/x.jpeg' WHERE id = ?");
  await check('a key under another store', "UPDATE marketing_photos SET store = 'BL1' WHERE id = ?");
  await check('a key with no extension', "UPDATE marketing_photos SET r2_key = 'marketing/BL4/retail/2026-12/abc' WHERE id = ?");
  db.prepare('DELETE FROM marketing_photos WHERE id = ?').run(fresh[0]);
  eq(await feedIds(), ids.slice(1, 6), 'F5 🛑 a deleted photo: the slide is left out whole');
});

// ── R: revisions ────────────────────────────────────────────────────────────
await section('R', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-10T15:00:00Z');
  const s = await mk({ headline: 'Rev one' });
  const e1 = await call('site-slide-save', { body: { ...BASE, id: s.id, revision: s.revision, headline: 'Rev two' } });
  eq([e1.status, e1.body?.slide?.revision, e1.body?.slide?.headline], [200, 2, 'Rev two'], 'R an edit with the current revision saves');
  const before = audits(s.id);
  const e2 = await call('site-slide-save', { body: { ...BASE, id: s.id, revision: s.revision, headline: 'Rev stale' } });
  eq([e2.status, e2.body?.code], [409, 'STALE'], 'R 🛑 an edit with a stale revision is a 409, not an overwrite');
  eq(db.prepare('SELECT headline FROM site_slides WHERE id = ?').get(s.id).headline, 'Rev two', 'R   the row keeps the first edit');
  eq(audits(s.id), before, 'R   and the audit records nothing');
  eq((await call('site-slide-save', { body: { ...BASE, id: s.id } })).status, 400, 'R an edit must name its revision');
  eq((await call('site-slide-save', { body: { ...BASE, id: 424242, revision: 1 } })).status, 404, 'R an unknown slide is a 404');
  const a1 = await call('site-slide-approve', { body: { id: s.id, revision: s.revision } });
  eq([a1.status, a1.body?.code], [409, 'STALE'], 'R 🛑 approving a revision other than the one reviewed is a 409');
  eq(db.prepare('SELECT status FROM site_slides WHERE id = ?').get(s.id).status, 'draft', 'R   and leaves it a draft');
  eq((await call('site-slide-approve', { body: { id: s.id } })).status, 400, 'R approval must name the revision reviewed');
  eq((await call('site-slide-approve', { body: { id: s.id, revision: rev(s.id), startsAt: '2026-12-10T09:00' } })).status, 400, 'R approval takes no other fields');
  const a2 = await call('site-slide-approve', { body: { id: s.id, revision: rev(s.id) } });
  eq([a2.status, a2.body?.slide?.status, a2.body?.slide?.phase, a2.body?.slide?.approvedBy], [200, 'approved', 'live', 'bgeorges@retjg.com'], 'R the current revision approves');
  eq(audits(s.id), before + 1, 'R   audited');
  eq((await call('site-slide-approve', { body: { id: s.id, revision: rev(s.id) } })).body?.code, 'NOT_DRAFT', 'R a draft only: approving again is refused');
  // 🛑 Two at once, at the same revision: the revision is checked IN the UPDATE, so exactly one wins.
  // (Checked in JavaScript first, both would pass the check before either wrote.)
  {
    const c = await mk({ headline: 'Race' });
    const a0 = audits(c.id);
    const both = await Promise.all(['Race A', 'Race B'].map(h => call('site-slide-save', { body: { ...BASE, id: c.id, revision: c.revision, headline: h } })));
    eq(both.map(r => r.status).sort(), [200, 409], 'R 🛑 two saves at the same revision: one 200, one 409');
    eq(both.find(r => r.status === 409)?.body?.code, 'STALE', 'R   the loser is told STALE');
    eq([rev(c.id), audits(c.id)], [c.revision + 1, a0 + 1], 'R   one new revision, one new audit row');
    eq(db.prepare('SELECT headline FROM site_slides WHERE id = ?').get(c.id).headline, both.find(r => r.status === 200)?.body?.slide?.headline, 'R   holding the winner\'s edit');
    const a1 = audits(c.id), r1 = rev(c.id);
    const two = await Promise.all([0, 1].map(() => call('site-slide-approve', { body: { id: c.id, revision: r1 } })));
    eq(two.map(r => r.status).sort(), [200, 409], 'R 🛑 two approvals at the same revision: one 200, one 409');
    eq(two.find(r => r.status === 409)?.body?.code, 'STALE', 'R   the loser is told STALE');
    eq([rev(c.id), audits(c.id)], [r1 + 1, a1 + 1], 'R   one approval, one audit row');
    // 🛑 An edit that lands between an approval's read and its write: the approval must not take the
    // edit nobody reviewed. (The status guard alone lets it through: the edited slide is still a draft.)
    const e = await mk({ headline: 'Reviewed text' });
    const realPrep = env.DB.prepare;
    env.DB.prepare = (sql) => {
      if (/^\s*UPDATE site_slides SET status = 'approved'/.test(sql)) {
        env.DB.prepare = realPrep;
        db.prepare("UPDATE site_slides SET headline = 'Unreviewed text', revision = revision + 1 WHERE id = ?").run(e.id);
      }
      return realPrep.call(env.DB, sql);
    };
    let mid;
    try { mid = await call('site-slide-approve', { body: { id: e.id, revision: e.revision } }); } finally { env.DB.prepare = realPrep; }
    eq([mid.status, mid.body?.code], [409, 'STALE'], 'R 🛑 an approval that lost a race to an edit is a 409 STALE');
    eq(db.prepare('SELECT status, headline FROM site_slides WHERE id = ?').get(e.id), { status: 'draft', headline: 'Unreviewed text' }, 'R   and the unreviewed edit stays a draft');
  }
  // A draft whose window is over is not approved: it would be "approved" and never shown.
  const old = await mk({ headline: 'Too late', startsAt: '2026-12-01T09:00', endsAt: '2026-12-02T09:00' });   // ended 14:00Z on the 2nd
  const beforeOld = audits(old.id);
  const late = await call('site-slide-approve', { body: { id: old.id, revision: rev(old.id) } });
  eq([late.status, late.body?.code], [409, 'WINDOW_ENDED'], 'R 🛑 approving a draft whose window has ended is refused');
  eq([db.prepare('SELECT status FROM site_slides WHERE id = ?').get(old.id).status, audits(old.id)], ['draft', beforeOld], 'R   it stays a draft and nothing is audited');
  at('2026-12-02T14:00:00Z');
  eq((await call('site-slide-approve', { body: { id: old.id, revision: rev(old.id) } })).body?.code, 'WINDOW_ENDED', 'R 🛑 refused at the very instant it ends');
  at('2026-12-02T13:59:59Z');
  eq((await call('site-slide-approve', { body: { id: old.id, revision: rev(old.id) } })).status, 200, 'R and allowed a second before');
  at('2026-12-10T15:00:00Z');
});

// ── E: editing an approved slide returns it to draft and off the feed ───────
await section('E', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-10T15:00:00Z');
  const s = await approve((await mk({ headline: 'Before' })).id);
  const u = imgOf(await feed(), s.id);
  eq(await feedIds(), [s.id], 'E an approved slide is live');
  const e = await call('site-slide-save', { body: { ...BASE, id: s.id, revision: rev(s.id), headline: 'After' } });
  eq([e.status, e.body?.slide?.status, e.body?.slide?.approvedBy, e.body?.backToDraft], [200, 'draft', null, true], 'E 🛑 editing it puts it back to draft');
  eq(await feedIds(), [], 'E 🛑 and off the feed at once');
  eq((await pub(imgPath(u))).status, 404, 'E 🛑 photo included');
  const a = await approve(s.id);
  eq([a?.headline, await feedIds()], ['After', [s.id]], 'E approved again, it is back with the edit');
  eq((await feed())?.slides?.[0]?.headline, 'After', 'E   showing the new headline');
});

// ── C: the cache never outlives a start or an end ───────────────────────────
await section('C', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-10T15:00:00Z');
  eq(await maxAge(), 60, 'C no slides: the usual 60 s');
  const s = await approve((await mk({ startsAt: '2026-12-10T09:00', endsAt: '2026-12-10T21:00' })).id);  // ends 02:00Z on the 11th
  const later = await approve((await mk({ headline: 'Later', startsAt: '2026-12-10T20:00', endsAt: '2026-12-11T21:00' })).id); // starts 01:00Z
  at('2026-12-11T00:59:40Z');
  eq(await maxAge(), 20, 'C 🛑 20 s before another slide starts: max-age=20');
  at('2026-12-11T01:59:30Z');
  eq(await maxAge(), 30, 'C 🛑 30 s before a slide ends: max-age=30');
  // A draft or a pulled slide is not a boundary: nothing changes when it would start. Each starts at
  // an instant no approved slide shares (set to the second, which the minutes-only form can't type),
  // so counting it would show as a shorter max-age.
  const dr = await mk({ headline: 'Draft soon', startsAt: '2026-12-10T21:00', endsAt: '2026-12-11T21:00' });
  db.prepare("UPDATE site_slides SET starts_at = '2026-12-11T01:59:45.000Z' WHERE id = ?").run(dr.id);
  eq(await maxAge(), 30, 'C 🛑 a draft starting in 15 s is not a boundary (max-age stays 30)');
  const pu = await approve((await mk({ headline: 'Pulled soon', startsAt: '2026-12-10T21:00', endsAt: '2026-12-11T21:00' })).id);
  await pull(pu.id);
  db.prepare("UPDATE site_slides SET starts_at = '2026-12-11T01:59:50.000Z' WHERE id = ?").run(pu.id);
  eq(await maxAge(), 30, 'C 🛑 nor is a pulled slide starting in 20 s');
  at('2026-12-11T02:00:00Z');
  ok(!(await feedIds()).includes(s.id) && (await feedIds()).includes(later.id), 'C at the end the first one is gone');
  const sm = await pub(`/public/v1/img/slide/${later.id}/${later.photoId}.jpeg`);
  eq(sm.headers.get('cache-control'), 'public, max-age=60', 'C the image\'s cache is capped at 60 s too');
  at('2026-12-12T01:59:45Z');
  eq((await pub(`/public/v1/img/slide/${later.id}/${later.photoId}.jpeg`)).headers.get('cache-control'), 'public, max-age=15', 'C 🛑 and never outlives the slide');
  // A failure is a 503 with no-store, never a cached error.
  const realPrep = env.DB.prepare;
  env.DB.prepare = (sql) => { if (/FROM site_slides/.test(sql)) throw new Error('D1 is down'); return realPrep.call(env.DB, sql); };
  const down = await pub('/public/v1/slides');
  env.DB.prepare = realPrep;
  eq([down.status, down.body, down.headers.get('cache-control')], [503, { error: 'unavailable' }, 'no-store'], 'C 🛑 a database error is a 503 {"error":"unavailable"}, no-store');
});

// ── K: the feed body has exactly the contract's keys ────────────────────────
await section('K', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-10T15:00:00Z');
  const full = await approve((await mk({ headline: 'Full', buttonLabel: 'Find a store', buttonUrl: '/stores', store: 'BL1' })).id);
  const bare = await approve((await mk({ headline: 'Bare', line: null, price: undefined })).id);
  const f = await pub('/public/v1/slides');
  eq(f.status, 200, 'K the feed answers 200');
  eq(f.headers.get('content-type'), 'application/json', 'K   as JSON');
  eq(f.headers.get('access-control-allow-origin'), '*', 'K   readable by the website');
  eq(Object.keys(f.body || {}), ['version', 'generatedAt', 'slides'], 'K 🛑 the body is exactly version, generatedAt, slides');
  eq(f.body?.version, 1, 'K   version 1');
  eq(f.body?.generatedAt, '2026-12-10T15:00:00.000Z', 'K   generatedAt is now');
  const KEYS = ['id', 'headline', 'line', 'price', 'button', 'store', 'image', 'startsAt', 'endsAt'];
  for (const s of f.body?.slides || []) eq(Object.keys(s), KEYS, `K 🛑 slide ${s.id} has exactly the contract's keys`);
  eq(f.body?.slides?.[0], { id: full.id, headline: 'Full', line: BASE.line, price: BASE.price, button: { label: 'Find a store', url: '/stores' }, store: 'BL1',
    image: `https://api.retjghub.com/public/v1/img/slide/${full.id}/${full.photoId}.jpeg`, startsAt: '2026-12-02T14:00:00.000Z', endsAt: '2026-12-31T02:00:00.000Z' },
    'K a full slide, field by field');
  const b = f.body?.slides?.find(s => s.id === bare.id);
  eq([b?.line, b?.price, b?.button, b?.store], [null, null, null, null], 'K an empty line, price, button and store are null');
  ok(!/@/.test(f.text), 'K 🛑 no email address anywhere');
  ok(!/marketing\//.test(f.text), 'K 🛑 no R2 key path anywhere');
  ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(f.text), 'K 🛑 no photo UUID anywhere (it is the permanent /p/ link)');
  ok(!/revision|approved|sort|created/.test(f.text), 'K 🛑 nothing of the row beyond the contract (no revision, approver, sort or dates)');
  const h = await pub('/public/v1/slides', 'HEAD');
  eq([h.status, h.text, /max-age=\d+/.test(h.headers.get('cache-control') || '')], [200, '', true], 'K HEAD answers with headers and no body');
  // The plan of every statement behind the feed and the list: no nested full scans.
  const seen = recordStatements(env);
  await pub('/public/v1/slides'); await call('site-slides');
  eq(nestedScans(db, seen), [], 'K the feed\'s and the list\'s queries have no nested full scans');
});

// ── L: the Hub's list ───────────────────────────────────────────────────────
await section('L', async () => {
  db.prepare('DELETE FROM site_slides').run();
  at('2026-12-10T15:00:00Z');
  const d = await mk({ headline: 'A draft' });
  const sc = await approve((await mk({ headline: 'Scheduled', startsAt: '2026-12-12T09:00', endsAt: '2026-12-13T09:00' })).id);
  const lv = await approve((await mk({ headline: 'Live' })).id);
  at('2026-12-01T15:00:00Z');   // approved while it was still running; it has ended by the 10th
  const ex = await approve((await mk({ headline: 'Expired', startsAt: '2026-12-01T09:00', endsAt: '2026-12-02T09:00' })).id);
  at('2026-12-10T15:00:00Z');
  const pl = await approve((await mk({ headline: 'Pulled' })).id); await pull(pl.id);
  const l = await call('site-slides');
  const phase = Object.fromEntries((l.body?.slides || []).map(s => [s.id, s.phase]));
  eq([phase[d.id], phase[sc.id], phase[lv.id], phase[ex.id], phase[pl.id]], ['draft', 'scheduled', 'live', 'expired', 'pulled'], 'L each slide carries its phase');
  eq([l.body?.chainTimezone, l.body?.maxOnSite, Object.keys(l.body?.stores || {}).length], ['America/New_York', 5, 6], 'L with the chain\'s zone, the limit and every store');
  eq((l.body?.slides || []).map(s => s.id), [d.id, sc.id, lv.id, ex.id, pl.id], 'L in the site\'s order');
  const ph = db.prepare('SELECT store, photo_type FROM marketing_photos WHERE id = ?').get(BASE.photoId);
  eq([l.body?.slides?.[0]?.photoStore, l.body?.slides?.[0]?.photoType], [ph.store, ph.photo_type], 'L each slide names its photo\'s store and type (for the picker)');
});

// ── N: deployed before the migration ────────────────────────────────────────
await section('N', async () => {
  const { env: env0 } = setup(false);
  const f = await pub('/public/v1/slides', 'GET', env0);
  eq([f.status, f.body?.slides], [200, []], 'N 🛑 with no site_slides table the feed is a 200 with no slides');
  eq(Object.keys(f.body || {}), ['version', 'generatedAt', 'slides'], 'N   in the contract\'s shape');
  ok(/^public, max-age=([1-9]|[1-5]\d|60)$/.test(f.headers.get('cache-control') || ''), `N   with a short max-age (${f.headers.get('cache-control')})`);
  for (const a of ACTIONS) {
    const r = await call(a, { e: env0, body: READS.includes(a) ? undefined : { id: 1 } });
    eq([r.status, r.body?.code], [503, 'NOT_MIGRATED'], `N 🛑 ${a} answers a clear 503, not a crash`);
  }
  const im = await pub('/public/v1/img/slide/1/1.jpeg', 'GET', env0);
  ok(im.status === 404 || im.status === 503, `N the image route answers without crashing (${im.status})`);
  // The store feed is untouched by it.
  eq((await pub('/public/v1/stores/BL9', 'GET', env0)).status, 404, 'N the store feed still answers as before');
});

Date.now = realNow;
console.log(`${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
