// The Bargain Lane Jukebox (migration-124): a reviewer uploads MP3s in Website › Jukebox, switches each on, orders them and
// picks the home page's song; the website reads GET /public/v1/songs and plays /public/v1/song/<id>.mp3.
//
// 🛑 The feed and the audio sit ABOVE every auth gate, so most of what this asserts is what they must NOT give out: a song that
// is off, a deleted one, a file key, who uploaded it, or the tags inside the MP3 (the AI music site writes the account's name
// and the song's private link into them). Drives the real worker.fetch; the fakes are the platform (sqlite D1 from the real
// migrations, in-memory R2) and the MP3s, built here frame by frame.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, `${name}: stopped: ${String((e && e.message) || e).split('\n')[0]}`); }
}

blockNetwork();
const worker = await loadWorker(repo);
const M124 = fs.readFileSync(path.join(repo, 'migration-124.sql'), 'utf8');
const M125 = fs.readFileSync(path.join(repo, 'migration-125.sql'), 'utf8');
function setup(migrated) {
  const { db, env } = makeEnv(repo);
  for (const f of ['migration-020.sql', 'migration-093.sql']) db.exec(fs.readFileSync(path.join(repo, f), 'utf8'));
  if (migrated) db.exec(M124);
  applyMigrationAlters(db, repo);
  return { db, env };
}
const { db, env } = setup(true);
// An admin whose Bargain Lane grant only looks, and an admin of E-Commerce alone.
{
  const exp = new Date(Date.now() + 3600e3).toISOString();
  for (const [id, email, grant] of [['u-adv', 'viewer@retjg.com', ['bl', 'executive', null]], ['u-ecom', 'ecom@retjg.com', ['ecom', 'admin', null]]]) {
    db.prepare("INSERT INTO users (id,email,role,stores,status,created_at) VALUES (?,?,'admin',NULL,'active','2026-01-01')").run(id, email);
    db.prepare('INSERT INTO user_grants (user_id,business_id,role,units) VALUES (?,?,?,?)').run(id, ...grant);
    db.prepare('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)').run('sess-' + id, id, exp, exp);
  }
}

// ── MP3s, built here ────────────────────────────────────────────────────────
const cat = (...parts) => { const p = parts.map(x => (typeof x === 'string' ? new TextEncoder().encode(x) : Uint8Array.from(x))); const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { out.set(x, i); i += x.length; } return out; };
// MPEG-1 Layer III, 128 kbps, 44.1 kHz: 417 bytes and 26.12 ms a frame. `fill` tells songs apart.
const frame = (fill) => { const f = new Uint8Array(417).fill(fill); f.set([0xff, 0xfb, 0x90, 0x00]); return f; };
const audio = (frames, fill = 7) => cat(...Array.from({ length: frames }, () => frame(fill)));
const syncsafe = (n) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
const id3 = (body) => { const b = cat(body); return cat('ID3', [4, 0, 0], syncsafe(b.length), b); };
const PRIVATE = 'made with an account named secretuser; https://example.com/song/private-link';
// A tag with a picture whose bytes hold two things that look like audio headers.
const TAG = id3(cat('TPE1', PRIVATE, [0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 0xff, 0xfb, 0x90, 0x44]));
const V1 = cat('TAG', PRIVATE.padEnd(125, ' ').slice(0, 125));
const mp3 = (frames = 400, fill = 7) => cat(TAG, audio(frames, fill), V1);

// ── Requests ────────────────────────────────────────────────────────────────
const readable = async (r) => { const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (_) {} return { status: r.status, body: json, text, headers: r.headers }; };
const call = async (action, { user = 'u-admin', method, body, secret, qs = '', e = env } = {}) =>
  readable(await worker.fetch(req(`/?action=${action}${qs}`, { user: secret ? undefined : user || undefined, method: method || (body ? 'POST' : 'GET'), body, secret }), e, ctx));
async function upload(bytes, title, { user = 'u-admin', name = 'song.mp3', e = env } = {}) {
  const form = new FormData();
  if (bytes) form.append('file', new File([bytes], name, { type: 'audio/mpeg' }));
  if (title !== undefined) form.append('title', title);
  return readable(await worker.fetch(new Request('https://api.retjghub.com/?action=site-song-upload', { method: 'POST', headers: user ? { Cookie: `session=sess-${user}` } : {}, body: form }), e, ctx));
}
const pub = async (p, headers = {}, method = 'GET', e = env) => worker.fetch(new Request('https://api.retjghub.com' + p, { method, headers }), e, ctx);
const feed = async (e = env) => readable(await pub('/public/v1/songs', {}, 'GET', e));
const bytesOf = async (r) => new Uint8Array(await r.arrayBuffer());
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const audits = () => db.prepare("SELECT entity, action FROM content_audit WHERE entity IN ('site_song','site_player') ORDER BY id").all().map(r => `${r.entity}:${r.action}`);
const files = () => db.prepare('SELECT r2_key FROM site_songs ORDER BY id').all().map(r => r.r2_key);
const stored = async (key) => { const o = await env.MEDIA.get(key); return o ? new Uint8Array(await new Response(o.body).arrayBuffer()) : null; };

console.log('the Jukebox');
const POSTS = { 'site-song-save': { id: 1, onSite: true }, 'site-song-order': { ids: [1] }, 'site-song-player': { show: false }, 'site-song-delete': { id: 1 } };
let A, B, C;

await section('upload', async () => {
  const r = await upload(mp3(400, 7), '  Bargain Queen ');
  eq([r.status, r.body?.ok, r.body?.songs?.length], [200, true, 1], 'an admin uploads an MP3');
  A = r.body.songId;
  const s = r.body.songs[0];
  eq([s.title, s.onSite, s.seconds, s.bytes], ['Bargain Queen', false, 10, 400 * 417], '🔑 it starts OFF the site, with its length read from the audio');
  const kept = await stored(files()[0]);
  ok(kept && same(kept, audio(400, 7)), '🛑 what is stored is the audio and nothing else');
  ok(!new TextDecoder('latin1').decode(kept).includes('secretuser'), '🛑 so the account name and private link in the tags are gone');
  ok(/^jukebox\/[0-9a-f-]{36}\.mp3$/.test(files()[0]), 'under a name nobody can guess');
  B = (await upload(cat(audio(100, 9), 'APETAGEX' + PRIVATE, audio(100, 9)), 'Got Stealz')).body.songId;
  const b = await stored(files()[1]);
  ok(same(b, audio(200, 9)), 'a tag in the middle goes too, and the song after it is kept');
  C = (await upload(cat(audio(300, 3), frame(3).subarray(0, 200)), 'Two-Step (Remix)')).body.songId;
  ok(same(await stored(files()[2]), audio(300, 3)), 'a cut-off last frame is dropped');
  eq((await call('site-songs')).body.songs.map(x => x.id), [A, B, C], 'new songs go last');
  ok(!/r2|jukebox\/|@/.test((await call('site-songs')).text), 'the list has no file key and no email');
});

await section('refused uploads', async () => {
  const before = files().length, objects = [...(env.MEDIA._store?.keys?.() || [])].length;
  for (const [bytes, title, status, what] of [
    [cat('<!doctype html><p>not a song'), 'Page', 400, 'a web page named .mp3'],
    [id3('only a tag'), 'Tag', 400, 'a file with a tag and no audio'],
    [cat([0xff, 0xd8, 0xff, 0xe0], new Uint8Array(5000).fill(0xff)), 'Picture', 400, 'a picture'],
    [audio(10), 'Blip', 400, 'under a second of audio'],
    [null, 'Nothing', 400, 'no file'],
    [mp3(), '', 400, 'no title'],
    [mp3(), 'x'.repeat(81), 400, 'a title over 80 characters'],
    [cat(audio(400), new Uint8Array(20 * 1024 * 1024)), 'Big', 413, 'a file over 20 MB'],
  ]) eq((await upload(bytes, title)).status, status, `${what} is refused`);
  eq([files().length, [...(env.MEDIA._store?.keys?.() || [])].length], [before, objects], 'and none of them left a row or a file');
});

await section('the feed, and switching songs on', async () => {
  let f = await feed();
  eq([f.status, f.body.songs, f.body.home], [200, [], null], '🛑 nothing is public until it is switched on');
  eq((await pub(`/public/v1/song/${A}.mp3`)).status, 404, '🛑 and its audio is a 404');
  eq((await call('site-song-player', { body: { songId: A } })).body.code, 'SONG_OFF', 'a song that is off can\'t be the home page\'s');
  await call('site-song-save', { body: { id: A, onSite: true } });
  await call('site-song-save', { body: { id: C, onSite: true, title: 'Two-Step' } });
  f = await feed();
  eq(f.body.songs, [
    { id: A, title: 'Bargain Queen', seconds: 10, audio: `https://api.retjghub.com/public/v1/song/${A}.mp3`, beat: null },
    { id: C, title: 'Two-Step', seconds: 8, audio: `https://api.retjghub.com/public/v1/song/${C}.mp3`, beat: null },
  ], 'the feed lists exactly the songs that are on, and only these fields');
  eq([f.headers.get('cache-control'), f.headers.get('access-control-allow-origin')], ['public, max-age=60', '*'], 'kept a minute at most');
  eq(f.body.home, null, 'no home song is picked yet');
  await call('site-song-player', { body: { songId: C } });
  eq((await feed()).body.home, f.body.songs[1], 'the picked song is the home page\'s');
  await call('site-song-player', { body: { show: false } });
  eq((await feed()).body.home, null, 'the player switched off: no home song in the feed');
  eq((await call('site-songs')).body.player, { show: false, songId: C }, 'but the pick is remembered');
  await call('site-song-player', { body: { show: true } });
  eq((await feed()).body.home?.id, C, 'and comes back with it');
  eq((await pub('/public/v1/songs', {}, 'POST')).status, 405, 'the feed only reads');
});

await section('a song\'s beat', async () => {
  // C is 8 seconds long.
  const beat = [90, 4152, 8209], save = (b, x = {}) => call('site-song-save', { body: { id: C, beat: b, ...x } }), of = async () => (await feed()).body.songs.map(s => s.beat);
  const r = await save(beat);
  eq([r.status, r.body.songs.find(s => s.id === C).beat, r.body.songs.find(s => s.id === A).beat], [200, beat, null], 'a beat is saved, for that song only');
  eq([await of(), (await feed()).body.home?.beat], [[null, beat], beat], 'and the website gets it, on the list and on the home page\'s song');
  eq((await call('site-songs')).body.songs.find(s => s.id === C).title, 'Two-Step', 'its title is left alone');
  await call('site-song-save', { body: { id: C, title: 'Two-Step' } });
  eq(await of(), [null, beat], 'and a title saved later leaves the beat alone');
  for (const [bad, why] of [[[90], 'one point'], [[4152, 90], 'backwards'], [[90, 90.5], 'not whole'], [['90', '4152'], 'text'], [[-1, 4000], 'before the start'], [[0, 1000], 'too fast'], [[0, 17000], 'too slow'],
    [[24100, 28200], 'after the song'], [{}, 'not a list'], ['x', 'a word'], [true, 'true'], [Array.from({ length: 1001 }, (_, i) => i * 2000), 'over 1000 points']]) eq((await save(bad)).status, 400, `refused: ${why}`);
  eq(await of(), [null, beat], 'a refused beat changes nothing');
  eq((await call('site-song-save', { body: { id: 999, beat } })).body.code, 'NO_SONG', 'a song that is gone');
  eq((await save(null)).body.songs.find(s => s.id === C).beat, null, 'null takes it off');
  await save(beat);
  db.prepare("UPDATE site_songs SET beat = '[5,' WHERE id = ?").run(A);
  eq(await of(), [null, beat], '🛑 a broken beat in the table reads as none, and the feed still answers');
  // The page reads the file from another address, to find the beat.
  const f = await worker.fetch(new Request(`https://api.retjghub.com/?action=site-song-file&id=${B}`, { headers: { Cookie: 'session=sess-u-admin', Origin: 'https://www.retjghub.com' } }), env, ctx);
  eq([f.status, f.headers.get('content-type'), f.headers.get('access-control-allow-origin'), f.headers.get('access-control-allow-credentials')], [200, 'audio/mpeg', 'https://www.retjghub.com', 'true'], 'the Hub page may read the song file it plays');
});

await section('the audio, in parts', async () => {
  const whole = audio(300, 3), at = `/public/v1/song/${C}.mp3`;
  let r = await pub(at);
  eq([r.status, r.headers.get('content-type'), r.headers.get('accept-ranges'), r.headers.get('content-length')], [200, 'audio/mpeg', 'bytes', String(whole.length)], 'the whole song');
  eq(r.headers.get('x-content-type-options'), 'nosniff', 'never read as anything but audio');
  ok(same(await bytesOf(r), whole), 'byte for byte');
  r = await pub(at, { Range: 'bytes=0-1' });
  eq([r.status, r.headers.get('content-range'), r.headers.get('content-length')], [206, `bytes 0-1/${whole.length}`, '2'], '🔑 Safari\'s first question gets a 206');
  r = await pub(at, { Range: 'bytes=1000-' });
  ok(r.status === 206 && same(await bytesOf(r), whole.subarray(1000)), 'seeking gets the rest');
  r = await pub(at, { Range: `bytes=${whole.length}-` });
  eq(r.status, 416, 'past the end is a 416');
  eq((await pub(at, { 'If-None-Match': `"song-${C}"` })).status, 304, 'a browser that has it isn\'t sent it again');
  for (const p of ['/public/v1/song/0.mp3', '/public/v1/song/999.mp3', `/public/v1/song/${C}`, `/public/v1/song/${C}.wav`, `/public/v1/song/${C}.mp3/x`, `/public/v1/song/${B}.mp3`]) eq((await pub(p)).status, 404, `${p} is a 404`);
  // Listen, on the Hub's page: any song, but only for a reviewer.
  const listen = (user) => worker.fetch(req(`/?action=site-song-file&id=${B}`, { user }), env, ctx);
  r = await listen('u-admin');
  ok(r.status === 200 && same(await bytesOf(r), audio(200, 9)) && /private/.test(r.headers.get('cache-control')), 'an admin hears a song that is off');
  ok([401, 403].includes((await listen(undefined)).status) && (await listen('u-mgr1')).status === 403, '🛑 nobody else does');
});

await section('order, titles, taking off', async () => {
  eq((await call('site-song-order', { body: { ids: [C, A, B] } })).body.songs.map(s => s.id), [C, A, B], 'the order is saved');
  eq((await feed()).body.songs.map(s => s.id), [C, A], 'and is the site\'s');
  eq((await call('site-song-order', { body: { ids: [C, A] } })).body.code, 'STALE', 'a list missing a song is refused, not half applied');
  for (const ids of [[], [C, C, A], ['1', A, B], 'x']) eq((await call('site-song-order', { body: { ids } })).status, 400, `ids ${JSON.stringify(ids)} is a 400`);
  for (const body of [{ id: A }, { id: A, title: '' }, { id: A, title: 'x'.repeat(81) }, { id: A, onSite: 1 }, { id: '1', onSite: true }, { id: A, onSite: true, price: 1 }]) eq((await call('site-song-save', { body })).status, 400, `save ${JSON.stringify(body).slice(0, 40)} is a 400`);
  for (const body of [{}, { show: 1 }, { songId: 'x' }]) eq((await call('site-song-player', { body })).status, 400, `player ${JSON.stringify(body)} is a 400`);
  eq((await call('site-song-save', { body: { id: 999, onSite: true } })).status, 404, 'a song that is gone is a 404');
  eq((await call('site-song-player', { body: { songId: 999 } })).status, 404, 'and can\'t be picked');
  const r = await call('site-song-save', { body: { id: C, onSite: false } });
  eq(r.body.player, { show: true, songId: null }, '🔑 taking the home page\'s song off clears the pick');
  eq([(await feed()).body.home, (await feed()).body.songs.map(s => s.id)], [null, [A]], 'so it is nowhere on the site');
  await call('site-song-save', { body: { id: C, onSite: true } });
  eq((await feed()).body.home, null, 'and switching it back on doesn\'t make it the home song again');
});

await section('who may', async () => {
  const n = audits().length;
  // A real account is a 403, exactly: a 401 would mean the account doesn't exist here and nothing was asked.
  for (const [who, opts, want] of [['nobody', { user: null }, 401], ['the shared secret', { secret: env.SNAPSHOT_SECRET }, 403], ['a manager', { user: 'u-mgr1' }, 403],
    ['staff', { user: 'u-staff' }, 403], ['an executive', { user: 'u-exec' }, 403], ['an admin who only views Bargain Lane', { user: 'u-adv' }, 403], ['an E-Commerce admin', { user: 'u-ecom' }, 403]]) {
    eq((await call('site-songs', opts)).status, want, `🛑 ${who} can't read the list`);
    for (const [a, body] of Object.entries(POSTS)) eq((await call(a, { ...opts, body })).status, want, `🛑 ${who} can't ${a}`);
    if (!opts.secret) eq((await upload(mp3(), 'No', opts)).status, want, `🛑 ${who} can't upload`);
  }
  for (const a of [...Object.keys(POSTS), 'site-song-upload']) eq((await call(a, { method: 'GET' })).status, 405, `${a} is POST only`);
  eq((await call('site-songs', { method: 'POST', body: {} })).status, 405, 'and the list is GET only');
  eq([audits().length, files().length], [n, 3], 'and nothing changed');
});

await section('delete', async () => {
  await call('site-song-player', { body: { songId: A } });
  const key = db.prepare('SELECT r2_key FROM site_songs WHERE id = ?').get(A).r2_key;
  const r = await call('site-song-delete', { body: { id: A } });
  eq([r.status, r.body.songs.map(s => s.id), r.body.player.songId], [200, [C, B], null], 'the song goes, and the home page\'s pick with it');
  eq([await stored(key), (await pub(`/public/v1/song/${A}.mp3`)).status], [null, 404], 'its file too');
  eq((await call('site-song-delete', { body: { id: A } })).status, 404, 'a second delete says it is gone');
  const next = (await upload(mp3(400, 1), 'Another')).body.songId;
  ok(next > C, '🛑 its number is never used again, so an old link can\'t play a different song');
  eq(new Set(audits()), new Set(['site_song:upload', 'site_song:save', 'site_song:order', 'site_song:delete', 'site_player:song', 'site_player:show']), 'every change is on record');
});

await section('60 songs at most', async () => {
  const ins = db.prepare("INSERT INTO site_songs (title, r2_key, bytes, seconds, sort, created_by, created_at, updated_at) VALUES ('x', 'jukebox/x.mp3', 1, 1, 99, 'a', 'b', 'c')");
  while (files().length < 60) ins.run();
  eq((await upload(mp3(), 'One more')).body.code, 'FULL', 'the 61st is refused');
  const ids = (await call('site-songs')).body.songs.map(s => s.id).reverse();
  eq((await call('site-song-order', { body: { ids } })).body.songs.map(s => s.id), ids, 'all 60 can be put in order at once');
});

await section('before migration-124', async () => {
  const old = setup(false), f = await feed(old.env);
  eq([f.status, f.body.songs, f.body.home], [200, [], null], 'the feed has no songs, and no error');
  eq((await pub('/public/v1/song/1.mp3', {}, 'GET', old.env)).status, 404, 'a song is a 404');
  const r = await call('site-songs', { e: old.env });
  eq([r.status, r.body.code], [503, 'NOT_MIGRATED'], 'the Hub says why');
  old.db.exec(M124); old.db.exec(M124);
  eq((await call('site-songs', { e: old.env })).status, 200, 'the migration can run twice');
});

await section('before migration-125', async () => {
  const { db: d, env: e } = makeEnv(repo);
  for (const f of ['migration-020.sql', 'migration-093.sql']) d.exec(fs.readFileSync(path.join(repo, f), 'utf8'));
  d.exec(M124);
  ok(!d.prepare("SELECT 1 FROM pragma_table_info('site_songs') WHERE name = 'beat'").get(), 'no beat column yet');
  const id = (await upload(mp3(), 'Old song', { e })).body.songId;
  await call('site-song-save', { body: { id, onSite: true }, e });
  eq((await feed(e)).body.songs.map(s => [s.title, s.beat]), [['Old song', null]], '🛑 the worker can go out first: songs still upload and play, with no beat');
  const r = await call('site-song-save', { body: { id, title: 'New name', beat: [0, 4000] }, e });
  eq([r.status, r.body.code, (await feed(e)).body.songs[0].title], [503, 'NO_BEAT_COLUMN', 'Old song'], 'saving a beat says why it can\'t, and changes nothing');
  d.exec(M125);
  eq((await call('site-song-save', { body: { id, beat: [0, 4000] }, e })).body.songs[0].beat, [0, 4000], 'and works once it has run');
});

console.log(`${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
