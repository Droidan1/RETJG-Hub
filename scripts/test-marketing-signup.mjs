// Klaviyo replacement, Phase 2 (migration-113): the website signup's two routes, POST /public/v1/signup/request and
// /confirm, driven through the REAL worker.fetch (and worker.scheduled for the purge) on real sqlite, with the clock
// pinned and Resend faked at fetch: the fake captures each payload, its headers and its Idempotency-Key, and checks the
// payload's shape against Resend's documented send-email body (section F).
// Plan: docs/plans/klaviyo-phase-2-signup.md §1 (S1–S4, S6), §3, §3.4 (the contract).
//
// What it pins:
// - S1: a request writes a marketing_signups row and sends a confirm email, never a contact; only confirm: true adds one;
//   an unconfirmed request is purged by the nightly cron after 30 days (a confirmed one is kept)
// - S2: GET confirms nothing (405), and confirm: false (or anything but true) writes nothing
// - S3: 3 confirm emails per inbox per rolling 24 h and none within 10 minutes (Gmail dots / googlemail / +tags folded),
//   silently; 10 signups per connection per UTC day, then 429; the request's answer is the same whatever the list says
// - S4: the welcome email's List-Unsubscribe + List-Unsubscribe-Post headers, visible unsubscribe link, postal address
// - S6: every row of the re-subscribe rule (§3.4), and a confirm replayed (even after an unsubscribe) changes nothing
// - every response code in §3.4, the 48-hour expiry, NOT_MIGRATED / NOT_CONFIGURED, and that no response or log line
//   holds a raw address (only the masked p•••@example.com)
// Synthetic data only: example.com addresses (and gmail.com / googlemail.com shapes for the folding rule, never sent:
// Resend is fake), documentation IP ranges.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The worker's own log lines are collected (to check none holds an address), so this reporter writes to stdout directly.
const out = (s) => process.stdout.write(s + '\n');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; out('  FAIL ' + m); } else out('  ok   ' + m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
async function section(name, fn) {
  out(`\n${name}`);
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
}
const logs = [];
const realLog = console.log, realErr = console.error, realWarn = console.warn;
console.log = (...a) => { logs.push(a.map(String).join(' ')); };
console.error = (...a) => { logs.push(a.map(String).join(' ')); };
console.warn = (...a) => { logs.push(a.map(String).join(' ')); };

// ── Resend, faked. It checks the shapes the worker relies on against Resend's documented send-email body: a POST with a
// Bearer key and JSON, `to` a list, `headers` an object of text values (List-Unsubscribe goes there, not in a field of
// its own). Where unsure it is stricter than the API: a field outside the documented body is refused, so a typo fails
// here rather than being dropped in production. mode: 'ok' | 'refuse' (422, as for a refused address) | 'down' (500,
// which resendSend retries).
const mail = [], attempts = [];
let mode = 'ok';
const RESEND_FIELDS = ['from', 'to', 'subject', 'html', 'text', 'reply_to', 'cc', 'bcc', 'headers', 'tags', 'attachments', 'scheduled_at'];
globalThis.fetch = async (url, opts = {}) => {
  if (String(url) !== 'https://api.resend.com/emails') throw new Error('outbound fetch blocked: ' + String(url).slice(0, 60));
  const h = opts.headers || {};
  const body = JSON.parse(opts.body);
  attempts.push({ key: h['Idempotency-Key'], to: body.to });
  const refuse = (why) => new Response(JSON.stringify({ name: 'validation_error', message: why }), { status: 422 });
  if (opts.method !== 'POST' || !/^Bearer re_/.test(h.Authorization || '') || h['Content-Type'] !== 'application/json') return refuse('bad request');
  if (h['Idempotency-Key'] !== undefined && typeof h['Idempotency-Key'] !== 'string') return refuse('bad idempotency key');
  if (Object.keys(body).some(k => !RESEND_FIELDS.includes(k))) return refuse('unknown field');
  if (typeof body.from !== 'string' || !body.from || !Array.isArray(body.to) || !body.to.length || body.to.some(t => typeof t !== 'string')) return refuse('from/to');
  if (typeof body.subject !== 'string' || typeof body.html !== 'string' || typeof body.text !== 'string') return refuse('subject/html/text');
  if (body.headers !== undefined && (!body.headers || typeof body.headers !== 'object' || Array.isArray(body.headers)
    || Object.values(body.headers).some(v => typeof v !== 'string'))) return refuse('headers must be an object of strings');
  if (mode === 'refuse') return refuse('The address was refused');
  if (mode === 'down') return new Response(JSON.stringify({ message: 'down' }), { status: 500 });
  if (mode === 'concurrent') return new Response(JSON.stringify({ name: 'concurrent_idempotent_requests', message: 'Same idempotency key used while original request is still in progress' }), { status: 409 });
  mail.push({ ...body, key: h['Idempotency-Key'], auth: h.Authorization });
  return new Response(JSON.stringify({ id: 'msg-' + mail.length }), { status: 200 });
};
const worker = await loadWorker(repo);
// waitUntil work (the welcome email goes after the answer) is awaited by post(), as the runtime would finish it.
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); }, passThroughOnException() {} };

// The worker reads Date.now(). 🛑 Every time this suite writes into D1 itself is a literal, never Date.now() ± x
// (lessons.md, 2026-12-10): the worker's own rows are made at this clock and read at it.
let NOW = Date.parse('2026-12-15T17:00:00Z');
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };
const iso = () => new Date(NOW).toISOString();

const KEY = 'site-key-for-tests-0123456789abcdef';
const SIGNING = 'hub-only-signing-key-for-tests';
// Phase 3 decision 7: "The Bargain Lane", the name subscribers saw on Klaviyo's emails (section R pins wrangler.toml's).
const FROM = 'The Bargain Lane <deals@news.example.com>';
const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');
const M107 = read('migration-107.sql'), M108 = read('migration-108.sql'), M112 = read('migration-112.sql');
const M113 = fs.existsSync(path.join(repo, 'migration-113.sql')) ? read('migration-113.sql') : '';
const LADDER = { fri: [{ from: '00:00', price: 10 }, { from: '14:00', price: 8 }], sat: [{ from: '00:00', price: 7.5 }], sun: [{ from: '00:00', price: 6 }],
  mon: [{ from: '00:00', price: 4 }], tue: [{ from: '00:00', price: 2 }], wed: [{ from: '00:00', price: 1 }] };

// migration-093 (store settings) and its later columns first, so the ALTER pass can't add migration-112's columns to a
// database meant to be before it; then the ticket tables, then 112 and 113 unless asked not to.
function setup({ m112 = true, m113 = true, from = FROM, key = KEY, signing = SIGNING } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(read('migration-093.sql'));
  applyMigrationAlters(db, repo);
  db.exec(M107); db.exec(M108);
  if (m112) db.exec(M112);
  if (m113) db.exec(M113);
  env.RESEND_API_KEY = 're_test';
  if (key) env.SITE_TICKETS_KEY = key;
  if (signing) env.TICKETS_SIGNING_KEY = signing;
  if (from) env.SIGNUP_FROM = from;
  const ss = db.prepare("INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at) VALUES (?, 'America/New_York', ?, '{}', ?, '{}', ?, 1, '2026-11-24')");
  ss.run('BL1', JSON.stringify({ displayName: 'Coliseum' }), JSON.stringify(LADDER), 1);           // on the website, with prices
  ss.run('BL4', JSON.stringify({ displayName: 'Dupont' }), '{}', 1);                               // on the website, no prices
  ss.run('BL14', JSON.stringify({ displayName: 'Battle Creek' }), JSON.stringify(LADDER), 0);     // prices, but not on the website
  ss.run('BL16', JSON.stringify({ displayName: 'Indy <East> & Co' }), JSON.stringify({ sat: [{ from: '00:00', price: 3 }] }), 1);
  return { db, env };
}
let { db, env } = setup();

// A different connection for every call unless a test names one: each is its own /48, so no cap is shared by accident.
let ipSeq = 0;
const nextIp = () => `2001:db8:${(++ipSeq).toString(16)}::1`;
const responses = [];
async function post(route, body, { key = KEY, ip = nextIp(), method = 'POST', raw, e = env, c = ctx } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (key !== null) h['X-Site-Key'] = key;
  if (ip) h['X-Client-IP'] = ip;
  const r = await worker.fetch(new Request('https://api.retjghub.com/public/v1/signup/' + route,
    { method, headers: h, body: method === 'POST' ? (raw ?? JSON.stringify(body)) : undefined }), e, c);
  await Promise.all(pending.splice(0));
  const text = await r.text();
  responses.push(text);
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text, headers: r.headers };
}
const used = new Set();   // every address the suite sends, for the privacy check at the end
let seq = 0;
const Rq = (over = {}) => { const b = { email: `pat${++seq}@example.com`, store: '', siteOrigin: 'https://bargainlane.com', ...over }; if (typeof b.email === 'string') used.add(b.email.trim().toLowerCase()); return b; };
const C = (token, confirm, over = {}) => ({ token, confirm, siteOrigin: 'https://bargainlane.com', ...over });
const confirmToken = (m) => (/\/confirm\/([A-Za-z0-9_-]{43})/.exec(m.text) || [])[1];
const unsubOf = (m) => (/\/unsubscribe\/([A-Za-z0-9_-]{43})/.exec(m.text) || [])[1];
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const signup = (email, d = db) => d.prepare('SELECT * FROM marketing_signups WHERE email = ? ORDER BY id DESC').get(email);
const contact = (email, d = db) => d.prepare('SELECT * FROM marketing_contacts WHERE email = ?').get(email);
const snap = (d = db) => JSON.stringify([d.prepare('SELECT * FROM marketing_signups ORDER BY id').all(), d.prepare('SELECT * FROM marketing_contacts ORDER BY id').all()]);
const mailTo = (email) => mail.filter(m => m.to[0] === email);
const welcomeTo = (email) => mail.filter(m => m.to[0] === email && /^signup-welcome-/.test(m.key || ''));
// Request, then hand back the confirm token from the email it sent.
async function requestFor(email, over = {}, opts = {}) {
  const before = mail.length;
  const r = await post('request', Rq({ email, ...over }), opts);
  return { r, token: mail.length > before ? confirmToken(mail.at(-1)) : null };
}
const MASK = (email) => `${email[0]}•••@${email.split('@')[1]}`;

// ── F: the fake refuses what the real API would (else a wrong payload shape would pass here and fail in production) ──
await section('F fake Resend', async () => {
  const send = (body, h = {}) => globalThis.fetch('https://api.resend.com/emails', { method: 'POST',
    headers: { Authorization: 'Bearer re_test', 'Content-Type': 'application/json', ...h }, body: JSON.stringify(body) });
  const good = { from: FROM, to: ['f@example.com'], subject: 's', html: '<p>h</p>', text: 't', headers: { 'List-Unsubscribe': '<https://x.example/u>' } };
  eq((await send(good)).status, 200, 'F   a payload of the shape the worker sends: accepted (the control)');
  for (const [bad, why] of [[{ ...good, headers: [['List-Unsubscribe', 'x']] }, 'headers as a list'], [{ ...good, headers: { 'X-N': 1 } }, 'a header that is not text'],
    [{ ...good, to: 'f@example.com', list_unsubscribe: 'x' }, 'a field the API does not take'], [{ ...good, to: [] }, 'no recipient']]) {
    eq((await send(bad)).status, 422, `F   refused: ${why}`);
  }
  mail.length = 0; attempts.length = 0;
});

// ── K: the key, the configuration, the migration, the shape of a request ─────
await section('K', async () => {
  for (const route of ['request', 'confirm']) {
    const body = route === 'request' ? Rq() : C('A'.repeat(43), false);
    const none = await post(route, body, { key: null });
    eq([none.status, none.body], [401, { ok: false, code: 'BAD_KEY' }], `K 🛑 ${route}: no X-Site-Key → 401 BAD_KEY`);
    eq((await post(route, body, { key: KEY.slice(0, -1) + 'x' })).status, 401, `K 🛑 ${route}: a wrong key → 401`);
    for (const [what, opts] of [['SIGNUP_FROM', { from: null }], ['SITE_TICKETS_KEY', { key: null }], ['TICKETS_SIGNING_KEY', { signing: null }]]) {
      const r = await post(route, body, { e: setup(opts).env });
      eq([r.status, r.body], [503, { ok: false, code: 'NOT_CONFIGURED' }], `K 🛑 ${route}: without ${what} → 503 NOT_CONFIGURED (never another sender)`);
    }
    const r113 = await post(route, body, { e: setup({ m113: false }).env });
    eq([r113.status, r113.body], [503, { ok: false, code: 'NOT_MIGRATED' }], `K   ${route}: before migration-113 → 503 NOT_MIGRATED`);
    eq((await post(route, body, { e: setup({ m112: false }).env })).body?.code, 'NOT_MIGRATED', `K   ${route}: …and before migration-112 (its columns are written)`);
    eq((await post(route, null, { method: 'GET' })).status, 405, `K   ${route}: GET → 405`);
    eq((await post(route, null, { raw: JSON.stringify({ x: 'y'.repeat(5000) }) })).status, 413, `K   ${route}: a body over 4 KB → 413`);
    eq((await post(route, null, { raw: 'not json' })).body?.code, 'INVALID', `K   ${route}: not JSON → 400 INVALID`);
    eq((await post(route, null, { raw: '[1]' })).status, 400, `K   ${route}: a JSON list → 400`);
    const extra = await post(route, { ...body, evil: 1 });
    eq([extra.status, extra.body?.ok, extra.body?.code], [400, false, 'INVALID'], `K 🛑 ${route}: an unknown body key → 400 INVALID`);
    eq([extra.headers.get('cache-control'), extra.headers.get('access-control-allow-origin')], ['no-store', null], `K   ${route}: answers are no-store and not for browsers (no CORS)`);
  }
  eq((await post('anything', Rq())).status, 404, 'K   an unknown signup route → 404');
  eq([mail.length, db.prepare('SELECT COUNT(*) n FROM marketing_signups').get().n], [0, 0], 'K   none of that sent an email or wrote a row');
});

// ── V: what a request must carry ─────────────────────────────────────────────
await section('V', async () => {
  for (const [over, why] of [[{ email: 'pat@' }, 'an address with no domain'], [{ email: 'pat example.com' }, 'a space'],
    [{ email: 'a@b.com\nBcc: x@y.z' }, 'a line break'], [{ email: 123 }, 'a number'], [{ email: undefined }, 'no address'],
    [{ email: 'x'.repeat(250) + '@example.com' }, 'an address over 254 characters']]) {
    const r = await post('request', Rq(over));
    eq([r.status, r.body], [400, { ok: false, code: 'INVALID', field: 'email' }], `V refuses ${why}: 400 INVALID field email`);
  }
  for (const [store, why] of [['BL9', 'an unknown store'], ['bl1', 'a code in lower case'], [1, 'a number'], [null, 'null']]) {
    const r = await post('request', Rq({ store }));
    eq([r.status, r.body], [400, { ok: false, code: 'INVALID', field: 'store' }], `V refuses ${why} as the store: 400 INVALID field store`);
  }
  eq([mail.length, db.prepare('SELECT COUNT(*) n FROM marketing_signups').get().n], [0, 0], 'V   none of them wrote a row or sent anything');
});

// ── S1: a request is a request, not consent ──────────────────────────────────
let pat;   // { token, id }
await section('S1 request', async () => {
  at('2026-12-15T17:00:00Z');
  const r = await post('request', Rq({ email: '  Pat.Signup@Example.COM ', store: 'BL1' }), { ip: '203.0.113.9' });
  eq([r.status, r.text], [200, '{"ok":true}'], 'S1 a request answers exactly {"ok":true}');
  const s = signup('pat.signup@example.com');
  ok(!!s, 'S1   one marketing_signups row, the address lower-cased and trimmed');
  eq([s?.email_key, s?.store, s?.created_at, s?.expires_at, s?.confirmed_at], ['pat.signup@example.com', 'BL1', '2026-12-15T17:00:00.000Z', '2026-12-17T17:00:00.000Z', null],
    'S1   its inbox key, store, made now, expires 48 hours later, unconfirmed');
  ok(/You're added only after you tap it/.test(s?.consent_text || '') && !!s?.form_version, 'S1   the form\'s words and version are kept with it');
  ok(/^[0-9a-f]{32}$/.test(s?.addr_hash || '') && !JSON.stringify(s).includes('203.0.113'), 'S1 🛑 the connection is a keyed hash, never the address');
  ok(!contact('pat.signup@example.com'), 'S1 🛑 and NO marketing_contacts row: a request is not consent');
  eq(mail.length, 1, 'S1   one email');
  const m = mail[0], token = confirmToken(m);
  eq([m.to, m.from, m.reply_to, m.key], [['pat.signup@example.com'], FROM, 'assistance@bargainlane.com', `signup-confirm-${s.token_hash.slice(0, 16)}`],
    'S1   to them, from SIGNUP_FROM, replies to assistance@, idempotency key signup-confirm-<first 16 hex of the token hash>');
  eq(s.confirm_email_id, 'msg-1', 'S1   Resend\'s id is kept on the row');
  ok(token && s.token_hash === sha(token) && !JSON.stringify(s).includes(token), 'S1 🛑 the confirm token is stored only as its SHA-256');
  ok(m.text.includes(`https://bargainlane.com/confirm/${token}`) && m.html.includes(`https://bargainlane.com/confirm/${token}`), 'S1   the button links to bargainlane.com/confirm/<token>');
  ok(/Tap to confirm you want Bargain Lane deals emails/.test(m.text) && /If you didn't ask, ignore this: nothing happens\./.test(m.text)
    && m.html.includes('If you didn&#39;t ask') === false && m.html.includes("If you didn't ask"), 'S1   the plan\'s words: tap to confirm, and "ignore this: nothing happens"');
  eq(m.headers, undefined, 'S1   transactional: no List-Unsubscribe headers');
  pat = { token, id: s.id };
  // The site's preview links back to itself; an origin that isn't ours falls back to bargainlane.com.
  await post('request', Rq({ siteOrigin: 'https://bargainlane-site.example.workers.dev' }));
  ok(mail.at(-1).text.includes('https://bargainlane-site.example.workers.dev/confirm/'), 'S1   a request from the workers.dev preview links back to it');
  await post('request', Rq({ siteOrigin: 'https://evil.example.com' }));
  ok(mail.at(-1).text.includes('https://bargainlane.com/confirm/') && !mail.at(-1).text.includes('evil'), 'S1 🛑 an origin that is not ours falls back to bargainlane.com');
  await post('request', Rq({ store: undefined }));
  eq(signup(mail.at(-1).to[0])?.store, null, 'S1   no store (left out, or "") is stored as none');
});

// ── S2: looking confirms nothing ─────────────────────────────────────────────
await section('S2 look', async () => {
  const before = snap();
  eq((await post('confirm', null, { method: 'GET' })).status, 405, 'S2 🛑 a GET (what a mail scanner does) → 405');
  const look = await post('confirm', C(pat.token, false));
  eq([look.status, look.body], [200, { ok: true, state: 'pending', email: 'p•••@example.com' }], 'S2 confirm: false → {ok, state: pending, email: masked}');
  for (const [v, why] of [[undefined, 'left out'], ['true', 'the text "true"'], [1, '1']]) {
    const body = C(pat.token, v); if (v === undefined) delete body.confirm;
    eq((await post('confirm', body)).body?.state, 'pending', `S2   confirm ${why}: only a look`);
  }
  eq(snap(), before, 'S2 🛑 none of those wrote anything');
  eq(mail.length, 4, 'S2   or sent anything');
  eq([(await post('confirm', C('B'.repeat(43), false))).status, (await post('confirm', C('B'.repeat(43), true))).body], [404, { ok: false, code: 'NOT_FOUND' }], 'S2   an unknown token → 404 NOT_FOUND');
  eq((await post('confirm', C('short', true))).status, 404, 'S2   a malformed token → 404 (nothing to learn)');
});

// ── S1: confirm: true adds the address; S4: the welcome email ────────────────
let welcome;
await section('S1 confirm + S4 welcome', async () => {
  at('2026-12-15T18:30:00Z');
  const r = await post('confirm', C(pat.token, true));
  eq([r.status, r.body], [200, { ok: true, state: 'confirmed', email: 'p•••@example.com', welcomed: true }], 'S1 confirm: true → {ok, state: confirmed, email: masked, welcomed: true}');
  eq(Object.keys(r.body), ['ok', 'state', 'email', 'welcomed'], 'S1   exactly those fields');
  const c = contact('pat.signup@example.com'), s = signup('pat.signup@example.com');
  eq([c?.source, c?.store, c?.consent_text, c?.consented_at, c?.unsubscribed_at, c?.suppressed_reason, c?.name],
    ['website', 'BL1', s.consent_text, '2026-12-15T18:30:00.000Z', null, null, null], 'S1   the contact: website, the store, the form\'s words, consented at the confirm');
  eq(JSON.parse(c?.source_detail || 'null'), { doubleOptIn: true, requestedAt: '2026-12-15T17:00:00.000Z', form: s.form_version }, 'S1   source_detail {doubleOptIn, requestedAt, form}');
  eq(s.confirmed_at, '2026-12-15T18:30:00.000Z', 'S1   the request is marked confirmed');
  welcome = welcomeTo('pat.signup@example.com');
  eq(welcome.length, 1, 'S4 one welcome email');
  const w = welcome[0], ut = unsubOf(w);
  eq([w.from, w.reply_to, w.key, s.welcome_email_id], [FROM, 'assistance@bargainlane.com', `signup-welcome-${s.token_hash.slice(0, 16)}`, `msg-${mail.indexOf(w) + 1}`],
    'S4   from SIGNUP_FROM, replies to assistance@, key signup-welcome-<first 16 hex of the token hash>, its id kept on the row');
  eq(w.headers, { 'List-Unsubscribe': `<https://bargainlane.com/unsubscribe/${ut}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    'S4 🛑 List-Unsubscribe: <https://bargainlane.com/unsubscribe/<token>> and List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  ok(ut && c.unsubscribe_token_hash === sha(ut), 'S4   the token is the contact\'s own (its stored hash matches)');
  ok(w.text.includes(`Unsubscribe: https://bargainlane.com/unsubscribe/${ut}`) && w.html.includes(`href="https://bargainlane.com/unsubscribe/${ut}"`) && />Unsubscribe<\/a>/.test(w.html),
    'S4 🛑 a visible unsubscribe link, in the text and the HTML');
  ok(w.text.includes('820 North Coliseum Boulevard, Fort Wayne, IN 46815') && w.html.includes('820 North Coliseum Boulevard, Fort Wayne, IN 46815'), 'S4 🛑 the postal address');
  ok(w.text.includes('Bin prices at Coliseum: Friday $10, $8 from 2:00 PM · Saturday $7.50 · Sunday $6 · Monday $4 · Tuesday $2 · Wednesday $1'),
    'S4   the chosen store\'s price ladder, from Friday, a later price with its time, the day with none left out');
  for (const p of ['/stores', '/rewards', '/bargain-bins']) ok(w.text.includes(`https://bargainlane.com${p}`) && w.html.includes(`href="https://bargainlane.com${p}"`), `S4   links to ${p}`);
  // The link works: the site's unsubscribe page calls the ticket route with this token, and it opts the address out.
  const tr = await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/unsubscribe', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Site-Key': KEY }, body: JSON.stringify({ token: ut, confirm: false }) }), env, ctx);
  eq((await tr.json()).email, 'p•••@example.com', 'S4   the unsubscribe page finds the contact by that token');
  eq((await post('confirm', C(pat.token, false))).body, { ok: true, state: 'confirmed', email: 'p•••@example.com' }, 'S1   a look afterwards says confirmed');
});

// ── S4 brand (2026-12-16): the welcome email in the branded template (worker.js brandMail); the confirm stays plain ──
await section('S4 brand', async () => {
  const w = welcome && welcome[0], h = (w && w.html) || '';
  const conf = mail.find(m => m.to[0] === 'pat.signup@example.com' && /^signup-confirm-/.test(m.key || ''));
  const LOGO = 'https://bargainlane.com/brand/email-logo-v1.png';
  ok(h.includes(`<a href="https://bargainlane.com" style="color:#13304f;text-decoration:none"><img src="${LOGO}" width="200" height="80" alt="Bargain Lane" `)
    && /<td align="center" bgcolor="#3bb54a" style="background:#3bb54a;/.test(h), 'S4 🛑 the welcome\'s header: the logo PNG, alt "Bargain Lane", linking to https://bargainlane.com, on the green band');
  ok(h.includes('<meta name="color-scheme" content="light only">') && h.includes('<meta name="supported-color-schemes" content="light only">'), 'S4   color-scheme: light only');
  ok(/<body bgcolor="#fffbef" style="margin:0;padding:0;background:#fffbef;color:#13304f;/.test(h) && /max-width:600px;background:#ffffff;border:2px solid #13304f;/.test(h),
    'S4   a cream page and a white card with a 2 px navy edge');
  ok(/<p style="margin:0 0 16px;font-size:16px;line-height:1\.5;color:#13304f">Thanks for signing up/.test(h) && /background:#13304f;color:#ffffff;[^"]*">Find your store<\/a>/.test(h)
    && /color:#3d5875">More about the bins: <a href="https:\/\/bargainlane\.com\/bargain-bins" style="color:#3d5875;text-decoration:underline">How the bins work<\/a>/.test(h)
    && !/#166534|#14110a|#4b4536/.test(h), 'S4   navy text, the navy "Find your store" button, small print and its links in the dim colour, none of the old colours');
  const foot = h.slice(Math.max(0, h.lastIndexOf('</table><table role="presentation" width="600"'))), ut = w ? unsubOf(w) : '';
  ok(foot.includes('href="https://www.facebook.com/TheBargainLane"') && foot.includes('>Facebook</a>') && foot.includes('href="https://www.instagram.com/shop_bargainlane"') && foot.includes('>Instagram</a>'),
    'S4 🛑 the footer links Facebook and Instagram');
  ok(/^<\/table><table/.test(foot) && foot.includes("You're getting this because you signed up for Bargain Lane deals emails.") && foot.includes(`href="https://bargainlane.com/unsubscribe/${ut}"`)
    && />Unsubscribe<\/a>/.test(foot) && foot.includes('Bargain Lane, 820 North Coliseum Boulevard, Fort Wayne, IN 46815'), 'S4 🛑 …with the reason, the unsubscribe link and the postal address, below the card');
  ok(!!w && w.text.startsWith('The Bargain Lane\n\nThanks for signing up'), 'S4 🛑 its plain-text part starts "The Bargain Lane"');
  ok(h.includes(LOGO) && !/<style|<script|data:|\.svg|class="/i.test(h) && new TextEncoder().encode(h).length < 90 * 1024, 'S4   inline styles only, nothing embedded, under 90 KB');
  // 🛑 The confirm email is transactional: it stays plain (no logo, no brand), beside a branded welcome.
  ok(h.includes(LOGO) && !!conf && !conf.html.includes('bargainlane.com/brand/') && !conf.html.includes('color-scheme') && /background:#ffffff/.test(conf.html)
    && !conf.text.startsWith('The Bargain Lane'), 'S4 🛑 the welcome is branded while the confirm email stays plain');
});

await section('S4 without a ladder', async () => {
  const cases = [['none@example.com', '', 'no store picked'], ['dupont@example.com', 'BL4', 'a store with no prices set'],
    ['creek@example.com', 'BL14', 'a store not on the website (its prices are not shown)']];
  for (const [email, store, why] of cases) {
    const { token } = await requestFor(email, { store });
    eq((await post('confirm', C(token, true))).body?.welcomed, true, `S4 (${why}: confirmed)`);
    const w = welcomeTo(email)[0];
    ok(w && !/Bin prices at/.test(w.text) && /price goes down day by day/.test(w.text) && w.text.includes('https://bargainlane.com/bargain-bins'),
      `S4   ${why}: no ladder, a short explanation and the link to /bargain-bins`);
  }
  const { token } = await requestFor('indy@example.com', { store: 'BL16' });
  await post('confirm', C(token, true));
  const w = welcomeTo('indy@example.com')[0];
  ok(w.html.includes('Bin prices at Indy &lt;East&gt; &amp; Co: Saturday $3') && !w.html.includes('<East>'), 'S4 🛑 a store\'s name is escaped in the HTML');
  // The preview's own unsubscribe link, as §3.4 says (the canonical origin in production).
  const p = await requestFor('preview@example.com', {}, {});
  const pr = await post('confirm', C(p.token, true, { siteOrigin: 'https://bargainlane-site.example.workers.dev' }));
  const pw = welcomeTo('preview@example.com')[0];
  ok(pr.body?.welcomed && /^<https:\/\/bargainlane-site\.example\.workers\.dev\/unsubscribe\/[A-Za-z0-9_-]{43}>$/.test(pw?.headers?.['List-Unsubscribe'] || ''),
    'S4   confirmed on the workers.dev preview: its unsubscribe links use the preview\'s origin');
});

// ── Repeat-safety ────────────────────────────────────────────────────────────
await section('R replay', async () => {
  const before = snap(), sent = mail.length;
  const again = await post('confirm', C(pat.token, true));
  eq([again.status, again.body], [200, { ok: true, state: 'confirmed', email: 'p•••@example.com', welcomed: false }], 'R confirm: true again → confirmed, welcomed: false');
  eq([snap(), mail.length], [before, sent], 'R 🛑 the replay changed 0 rows and sent no second welcome');
  // A double tap: two confirms at once, one welcome.
  const { token } = await requestFor('double@example.com');
  const [a, b] = await Promise.all([post('confirm', C(token, true)), post('confirm', C(token, true))]);
  eq([a.body?.welcomed, b.body?.welcomed].sort(), [false, true], 'R 🛑 two confirms at once: one welcomed, the other not');
  eq([a.body?.state, b.body?.state], ['confirmed', 'confirmed'], 'R   both say confirmed (the page says "You\'re in" either way)');
  eq(welcomeTo('double@example.com').length, 1, 'R   one welcome email');
  // 🛑 After an unsubscribe, the old confirm link replayed must not put them back.
  const ut = unsubOf(welcomeTo('double@example.com')[0]);
  await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/unsubscribe', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Site-Key': KEY }, body: JSON.stringify({ token: ut, confirm: true }) }), env, ctx);
  const gone = contact('double@example.com');
  ok(!!gone.unsubscribed_at, 'R (they unsubscribed through the welcome\'s link)');
  const replay = await post('confirm', C(token, true));
  eq([replay.body?.welcomed, contact('double@example.com').unsubscribed_at, welcomeTo('double@example.com').length], [false, gone.unsubscribed_at, 1],
    'R 🛑 replaying the old confirm after an unsubscribe: still unsubscribed, no email');
  // The double tap's race, made certain: a confirm that READ the request before the other one confirmed it reaches its
  // batch anyway (here the read is served stale). Only the batch's own gate (the contact write runs only if this call
  // confirmed) can stop it re-subscribing someone who unsubscribed in between.
  const realPrepare = env.DB.prepare;
  env.DB.prepare = (sql) => {
    const st = realPrepare(sql);
    if (!/^SELECT \* FROM marketing_signups WHERE token_hash = \?/.test(sql)) return st;
    return { ...st, bind: (...p) => { const b = st.bind(...p); return { ...b, first: async () => { const r = await b.first(); return r && { ...r, confirmed_at: null }; } }; } };
  };
  let stale;
  try { stale = await post('confirm', C(token, true)); } finally { env.DB.prepare = realPrepare; }
  eq([stale.body, contact('double@example.com').unsubscribed_at, welcomeTo('double@example.com').length],
    [{ ok: true, state: 'confirmed', email: 'd•••@example.com', welcomed: false }, gone.unsubscribed_at, 1],
    'R 🛑 a confirm that lost the race to another, landing after an unsubscribe: still unsubscribed, welcomed: false, no email');
});

// ── S6: the re-subscribe rule, every row (§3.4, §6 decision 3) ────────────────
await section('S6 re-subscribe', async () => {
  at('2026-12-15T20:00:00Z');
  const ins = db.prepare(`INSERT INTO marketing_contacts (email, name, source, store, consent_text, consented_at, unsubscribe_token_hash,
    unsubscribed_at, suppressed_reason, suppressed_at, source_detail, external_id, updated_at) VALUES (?, ?, ?, ?, 'Older words', '2025-06-01T14:00:00.000Z', ?, ?, ?, ?, ?, ?, '2025-06-02T00:00:00.000Z')`);
  const seed = (email, { source = 'klaviyo', store = null, unsub = null, reason = null, detail = null } = {}) =>
    ins.run(email, 'Pat Example', source, store, 'stale-' + email, unsub, reason, reason ? '2025-07-01T14:00:00.000Z' : null, detail, source === 'klaviyo' ? '01KSYNTH' : null);
  const KLAVIYO_DETAIL = JSON.stringify({ method: 'KLAVIYO_FORM', methodDetail: null, doubleOptIn: false });
  const cases = [
    // [address, seeded row, newly mailable?, what]
    ['optout@example.com', { source: 'bin_tickets', store: 'BL4', unsub: '2025-08-01T14:00:00.000Z' }, true, 'opted out'],
    ['bounce@example.com', { reason: 'HARD_BOUNCE', detail: KLAVIYO_DETAIL }, true, 'suppressed for HARD_BOUNCE'],
    ['invalid@example.com', { reason: 'INVALID_EMAIL' }, true, 'suppressed for INVALID_EMAIL'],
    ['usersup@example.com', { reason: 'USER_SUPPRESSED' }, true, 'suppressed for USER_SUPPRESSED'],
    ['both@example.com', { unsub: '2025-08-01T14:00:00.000Z', reason: 'HARD_BOUNCE' }, true, 'opted out and bounced'],
    ['spam@example.com', { unsub: '2025-08-01T14:00:00.000Z', reason: 'SPAM_COMPLAINT', detail: KLAVIYO_DETAIL }, false, 'opted out with a SPAM_COMPLAINT (as the import writes it)'],
    ['spamonly@example.com', { reason: 'SPAM_COMPLAINT' }, false, 'suppressed for SPAM_COMPLAINT alone'],
    ['mailable@example.com', { source: 'bin_tickets', store: 'BL1' }, false, 'already mailable'],
    ['oddreason@example.com', { reason: 'SOMETHING_NEW' }, false, 'suppressed for a reason the rule does not name (left alone)'],
  ];
  for (const [email, row, mailable, what] of cases) {
    seed(email, row);
    used.add(email);
    const before = contact(email);
    const { r, token } = await requestFor(email, { store: email === 'bounce@example.com' ? 'BL4' : '' });
    eq([r.status, r.text], [200, '{"ok":true}'], `S6 ${what}: the request answers exactly as for anyone (no list state)`);
    ok(!!token, `S6   ${what}: and a confirm email goes, as for anyone`);
    const res = await post('confirm', C(token, true));
    eq([res.status, res.body], [200, { ok: true, state: 'confirmed', email: MASK(email), welcomed: mailable }], `S6   ${what}: confirmed, welcomed: ${mailable}`);
    const after = contact(email);
    if (!mailable) {
      eq(after, before, `S6 🛑 ${what}: the row is unchanged, every column`);
      eq(welcomeTo(email).length, 0, `S6   ${what}: no welcome email`);
      continue;
    }
    eq([after.unsubscribed_at, after.suppressed_reason, after.suppressed_at], [null, null, null], `S6 ${what}: mailable again`);
    eq([after.source, after.consent_text, after.consented_at, after.name, after.external_id], ['website', signup(email).consent_text, '2026-12-15T20:00:00.000Z', before.name, before.external_id],
      `S6   ${what}: the new consent (website, the form\'s words, now); name and Klaviyo id kept`);
    const d = JSON.parse(after.source_detail || '{}');
    eq(d.resubscribedFrom, {
      state: before.unsubscribed_at ? 'unsubscribed' : before.suppressed_reason, source: before.source, store: before.store,
      consentText: 'Older words', consentedAt: '2025-06-01T14:00:00.000Z', unsubscribedAt: before.unsubscribed_at,
      suppressedReason: before.suppressed_reason, suppressedAt: before.suppressed_at, sourceDetail: before.source_detail ? JSON.parse(before.source_detail) : null,
    }, `S6   ${what}: source_detail.resubscribedFrom keeps the state it replaced, read before the update`);
    eq([d.doubleOptIn, d.form], [true, signup(email).form_version], `S6   ${what}: and records the double opt-in`);
    const w = welcomeTo(email);
    ok(w.length === 1 && after.unsubscribe_token_hash === sha(unsubOf(w[0])), `S6   ${what}: one welcome, and its unsubscribe link works (the stale hash brought up to date)`);
  }
  eq([contact('optout@example.com').store, contact('bounce@example.com').store], ['BL4', 'BL4'], 'S6   no store picked keeps the row\'s store; a store picked replaces it');
});

// ── S3: throttles, and nothing about the list in any answer ──────────────────
await section('S3 inbox', async () => {
  at('2026-12-16T12:00:00Z');
  const sends = () => mail.filter(m => /^signup-confirm-/.test(m.key) && /^(fold\.?tester|f\.o\.l\.d\.tester)/i.test(m.to[0])).length;
  const req = async (email) => { used.add(email.toLowerCase()); const r = await post('request', Rq({ email })); return [r.status, r.text]; };
  eq(await req('fold.tester@gmail.com'), [200, '{"ok":true}'], 'S3 (first confirm email to the inbox)');
  at('2026-12-16T12:05:00Z');
  eq(await req('Fold.Tester+deals@googlemail.com'), [200, '{"ok":true}'], 'S3 🛑 5 minutes later, the same Gmail inbox (dots, +tag, googlemail): the same answer…');
  eq(sends(), 1, 'S3   …and nothing sent');
  at('2026-12-16T12:09:59Z');
  await req('foldtester@gmail.com');
  eq(sends(), 1, 'S3   9:59 after the last: still nothing');
  at('2026-12-16T12:10:00Z');
  await req('foldtester@gmail.com');
  eq(sends(), 2, 'S3   10 minutes after the last: the second');
  at('2026-12-16T12:30:00Z');
  await req('f.o.l.d.tester@gmail.com');
  eq(sends(), 3, 'S3   the third');
  at('2026-12-16T15:00:00Z');
  eq(await req('foldtester+x@gmail.com'), [200, '{"ok":true}'], 'S3 🛑 a fourth in 24 hours: the same answer…');
  eq(sends(), 3, 'S3   …and nothing sent');
  at('2026-12-17T12:00:00Z');
  await req('fold.tester@gmail.com');
  eq(sends(), 4, 'S3   24 hours after the first, it has left the window: one more goes');
  eq(db.prepare("SELECT COUNT(*) n FROM marketing_signups WHERE email_key = 'foldtester@gmail.com'").get().n, 4, 'S3   one row per email sent, none for the silent ones');
  // Folding is Gmail's alone for dots; +tags fold everywhere.
  await req('fold.tester@example.com'); await req('foldtester@example.com');
  eq(mail.filter(m => /^fold\.?tester@example\.com$/.test(m.to[0])).length, 2, 'S3   dots elsewhere are different inboxes');
  await req('tagged+a@example.com'); await req('tagged+b@example.com');
  eq(mail.filter(m => /^tagged\+/.test(m.to[0])).length, 1, 'S3   a +tag on any domain is the same inbox');
  // Two requests for one inbox at once: one email.
  const both = await Promise.all([post('request', Rq({ email: 'race@example.com' })), post('request', Rq({ email: 'race@example.com' }))]);
  eq([both.map(r => r.text), mailTo('race@example.com').length], [['{"ok":true}', '{"ok":true}'], 1], 'S3 🛑 two requests for one inbox at once: both {"ok":true}, one email');
});

await section('S3 connection', async () => {
  at('2026-12-18T23:00:00Z');
  const ip = '198.51.100.77';
  for (let i = 0; i < 10; i++) eq((await post('request', Rq({ email: `conn${i}@example.com` }), { ip })).status, 200, `S3 (signup ${i + 1} from one connection)`);
  const sent = mail.length;
  const over = await post('request', Rq({ email: 'conn10@example.com' }), { ip });
  eq([over.status, over.body], [429, { ok: false, code: 'ADDRESS_LIMIT' }], 'S3 🛑 the 11th from one connection in a UTC day → 429 ADDRESS_LIMIT');
  eq([mail.length, signup('conn10@example.com')], [sent, undefined], 'S3   nothing sent, nothing written');
  eq((await post('request', Rq({ email: 'conn0@example.com' }), { ip })).status, 429, 'S3   at the cap, an inbox already throttled reads 429 too (the connection decides first)');
  eq((await post('request', Rq({ email: 'conn11@example.com' }), { ip: '198.51.100.78' })).status, 200, 'S3   another connection is not affected');
  const hashes = db.prepare("SELECT DISTINCT addr_hash FROM marketing_signups WHERE email LIKE 'conn%'").all();
  ok(hashes.length === 2 && hashes.every(h => /^[0-9a-f]{32}$/.test(h.addr_hash)), 'S3   one keyed hash per connection');
  ok(!db.prepare('SELECT * FROM marketing_signups').all().some(r => JSON.stringify(r).includes('198.51.100')), 'S3 🛑 no row holds an address');
  at('2026-12-19T00:00:01Z');
  eq((await post('request', Rq({ email: 'conn12@example.com' }), { ip })).status, 200, 'S3   a new UTC day: the connection may start again');
  ok(signup('conn12@example.com').addr_hash !== signup('conn9@example.com').addr_hash, 'S3   with a new day\'s hash (days don\'t link up)');
  // Inbox-throttled requests send nothing, so they don't use up a connection's 10.
  const ip2 = '198.51.100.79';
  await post('request', Rq({ email: 'repeat@example.com' }), { ip: ip2 });
  for (let i = 0; i < 12; i++) eq((await post('request', Rq({ email: 'repeat@example.com' }), { ip: ip2 })).status, 200, `S3 (the same inbox again, ${i + 1}: silent)`);
  eq((await post('request', Rq({ email: 'fresh@example.com' }), { ip: ip2 })).status, 200, 'S3   silent requests (nothing sent) don\'t count toward the 10');
  // IPv6: one connection is its /48.
  for (let i = 0; i < 10; i++) await post('request', Rq({ email: `six${i}@example.com` }), { ip: `2001:db8:aaaa:${i}::1` });
  eq((await post('request', Rq({ email: 'six10@example.com' }), { ip: '2001:db8:aaaa:ffff::9' })).status, 429, 'S3   IPv6: another /64 in the same /48 is the same connection');
  eq((await post('request', Rq({ email: 'six11@example.com' }), { ip: '2001:db8:aaab::1' })).status, 200, 'S3   …and another /48 is not');
  // No X-Client-IP: one shared bucket, capped (a site that stopped sending it can't send without limit).
  for (let i = 0; i < 10; i++) await post('request', Rq({ email: `noip${i}@example.com` }), { ip: null });
  eq((await post('request', Rq({ email: 'noip10@example.com' }), { ip: null })).status, 429, 'S3 🛑 requests with no X-Client-IP share one capped bucket');
});

// ── Expiry: 48 hours ─────────────────────────────────────────────────────────
await section('X expiry', async () => {
  at('2026-12-20T09:00:00Z');
  const { token } = await requestFor('late@example.com');
  at('2026-12-22T08:59:59Z');
  eq((await post('confirm', C(token, false))).body?.state, 'pending', 'X 47:59:59 later: still pending');
  at('2026-12-22T09:00:00Z');
  const before = snap();
  const look = await post('confirm', C(token, false)), go = await post('confirm', C(token, true));
  eq([look.status, look.body, go.status, go.body], [410, { ok: false, code: 'EXPIRED' }, 410, { ok: false, code: 'EXPIRED' }], 'X 🛑 48 hours later: 410 EXPIRED, to a look and to a confirm');
  eq([snap(), contact('late@example.com'), welcomeTo('late@example.com').length], [before, undefined, 0], 'X 🛑 nothing written, no contact, no email');
  // Confirmed in time, looked at after: still confirmed.
  at('2026-12-20T10:00:00Z');
  const t2 = (await requestFor('ontime@example.com')).token;
  await post('confirm', C(t2, true));
  at('2026-12-25T10:00:00Z');
  eq((await post('confirm', C(t2, false))).body?.state, 'confirmed', 'X   confirmed in time, opened days later: confirmed, not expired');
  // A fresh request for the expired address works (its old row no longer blocks the inbox).
  eq((await requestFor('late@example.com')).token?.length, 43, 'X   the address can ask again');
});

// ── E: the email doesn't go ──────────────────────────────────────────────────
await section('E email', async () => {
  at('2026-12-21T12:00:00Z');
  mode = 'refuse';
  const r = await post('request', Rq({ email: 'refused@example.com' }));
  mode = 'ok';
  eq([r.status, r.body], [502, { ok: false, code: 'EMAIL_FAILED' }], 'E Resend refuses the confirm email → 502 EMAIL_FAILED');
  eq(signup('refused@example.com'), undefined, 'E 🛑 the pending row is removed');
  eq((await post('request', Rq({ email: 'refused@example.com' }))).status, 200, 'E   so the same inbox can try again at once (no 10-minute wait)');
  eq(mailTo('refused@example.com').length, 1, 'E   and that one goes');
  // An outage is retried with the same key, then refused the same way.
  const tries = attempts.length;
  mode = 'down';
  const down = await post('request', Rq({ email: 'outage@example.com' }));
  mode = 'ok';
  const keys = attempts.slice(tries).map(a => a.key);
  eq([down.body?.code, keys.length, new Set(keys).size, !!signup('outage@example.com')], ['EMAIL_FAILED', 3, 1, true],
    'E 🛑 an outage (5xx: it may have gone): three tries with ONE Idempotency-Key, then 502, and the row KEPT so its link works if it did');
  ok(logs.some(l => l.includes(`"signup_confirm_email_unclear":${signup('outage@example.com').id}`)), 'E   logged as unclear, by row id');
  // 409 concurrent_idempotent_requests (our own earlier try still running): waited out under the same key; never resolved,
  // it is unclear too, never a plain failure.
  const t2 = attempts.length;
  mode = 'concurrent';
  const cc = await post('request', Rq({ email: 'inflight@example.com' }));
  mode = 'ok';
  const k2 = attempts.slice(t2).map(a => a.key);
  eq([cc.status, cc.body?.code, k2.length, new Set(k2).size, !!signup('inflight@example.com')], [502, 'EMAIL_FAILED', 3, 1, true],
    'E 🛑 409 concurrent three times: one key, 502 to the site, the row kept');
  // The welcome fails: they are on the list anyway; the failure is logged by id.
  const { token } = await requestFor('nowelcome@example.com');
  mode = 'refuse';
  const c = await post('confirm', C(token, true));
  mode = 'ok';
  eq([c.status, c.body?.welcomed, !!contact('nowelcome@example.com'), signup('nowelcome@example.com').welcome_email_id], [200, true, true, null],
    'E   the welcome refused: still confirmed and on the list, no welcome id stored');
  ok(logs.some(l => l.includes(`"signup_welcome_failed":${signup('nowelcome@example.com').id}`)), 'E   and the failure is logged, by row id');
});

// ── I: idempotency keys can't collide between staging and production ─────────
// Both databases number their rows from 1 and share one Resend account, so a key made from the row id would be the same
// key in both. Two fresh databases stand in for the two.
await section('I keys', async () => {
  const a = setup(), b = setup();
  const sent = mail.length;
  await post('request', Rq({ email: 'staging-side@example.com' }), { e: a.env });
  await post('request', Rq({ email: 'prod-side@example.com' }), { e: b.env });
  const ra = a.db.prepare('SELECT id, token_hash FROM marketing_signups').get(), rb = b.db.prepare('SELECT id, token_hash FROM marketing_signups').get();
  const [ma, mb] = mail.slice(sent);
  eq([ra.id, rb.id], [1, 1], 'I (each database\'s first signup is row 1)');
  ok(ma.key !== mb.key && ma.key === `signup-confirm-${ra.token_hash.slice(0, 16)}` && mb.key === `signup-confirm-${rb.token_hash.slice(0, 16)}`,
    `I 🛑 two signups that are both row 1: different confirm keys (${ma.key}, ${mb.key})`);
  await post('confirm', C(confirmToken(ma), true), { e: a.env });
  await post('confirm', C(confirmToken(mb), true), { e: b.env });
  const [wa, wb] = [welcomeTo('staging-side@example.com')[0], welcomeTo('prod-side@example.com')[0]];
  ok(wa && wb && wa.key !== wb.key && wa.key === `signup-welcome-${ra.token_hash.slice(0, 16)}` && wb.key === `signup-welcome-${rb.token_hash.slice(0, 16)}`,
    `I 🛑 …and different welcome keys (${wa?.key}, ${wb?.key})`);
  ok(![ma.key, mb.key, wa?.key, wb?.key].some(k => /-1$/.test(k)), 'I   no key ends in the row id');
});

// ── P: the nightly purge ─────────────────────────────────────────────────────
await section('P purge', async () => {
  const { db: pdb, env: penv } = setup();
  const ins = pdb.prepare(`INSERT INTO marketing_signups (email, email_key, consent_text, form_version, token_hash, addr_hash, created_at, expires_at, confirmed_at)
    VALUES (?, ?, 'words', 'v', ?, ?, ?, ?, ?)`);
  const rows = [['old@example.com', '2026-11-16T03:54:59.000Z', null], ['edge@example.com', '2026-11-16T03:55:00.000Z', null],
    ['young@example.com', '2026-12-01T00:00:00.000Z', null], ['kept@example.com', '2026-10-01T00:00:00.000Z', '2026-10-01T01:00:00.000Z'],
    ['twodaysplus@example.com', '2026-12-14T03:54:59.000Z', '2026-12-14T04:00:00.000Z'], ['twodays@example.com', '2026-12-14T03:55:00.000Z', null],
    ['yesterday@example.com', '2026-12-15T12:00:00.000Z', null]];
  for (const [e, created, confirmed] of rows) ins.run(e, e, sha(e), 'h'.repeat(32), created, '2026-12-31T00:00:00.000Z', confirmed);
  // Today, before the run: five signups from one connection.
  at('2026-12-16T03:00:00Z');
  const ip = '198.51.100.200';
  for (let i = 0; i < 5; i++) await post('request', Rq({ email: `today${i}@example.com` }), { ip, e: penv });
  at('2026-12-16T03:55:00Z');
  const waits = [];
  const cronCtx = { waitUntil: (p) => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} };
  try { await worker.scheduled({ cron: '55 3 * * *', scheduledTime: NOW }, penv, cronCtx); } catch (_) { /* the snapshot rollup has no Clover here */ }
  await Promise.all(waits);
  const left = pdb.prepare("SELECT email FROM marketing_signups WHERE email NOT LIKE 'today%' ORDER BY id").all().map(r => r.email);
  eq(left, ['edge@example.com', 'young@example.com', 'kept@example.com', 'twodaysplus@example.com', 'twodays@example.com', 'yesterday@example.com'],
    'P 🛑 the nightly run deletes a request unconfirmed for over 30 days, keeps one at exactly 30, a young one and every confirmed one');
  const hashed = (e) => pdb.prepare('SELECT addr_hash FROM marketing_signups WHERE email = ?').get(e).addr_hash !== null;
  eq(['edge', 'young', 'kept', 'twodaysplus'].map(e => hashed(`${e}@example.com`)), [false, false, false, false],
    'P 🛑 every row over 2 days old loses its connection hash, confirmed or not');
  eq(['twodays', 'yesterday', 'today0', 'today4'].map(e => hashed(`${e}@example.com`)), [true, true, true, true],
    'P   rows 2 days old or younger keep it (today\'s are the ones the cap reads)');
  ok(logs.some(l => /^signup-purge: \{"purged":1,"addrHashesCleared":4,"before":"2026-11-16T03:55:00.000Z","addrBefore":"2026-12-14T03:55:00.000Z"\}/.test(l)), 'P   and logs how many of each');
  // The cap still counts the day's signups after the run: five before it, five after, then 429.
  for (let i = 5; i < 10; i++) eq((await post('request', Rq({ email: `today${i}@example.com` }), { ip, e: penv })).status, 200, `P (signup ${i + 1} today from one connection, after the run)`);
  eq((await post('request', Rq({ email: 'today10@example.com' }), { ip, e: penv })).body?.code, 'ADDRESS_LIMIT', 'P 🛑 the 11th that day is still 429: the run left today\'s hashes alone');
  // Staging runs only "30 10" and "* * * * *": the purge rides 30 10 too (as the problem-report purge does).
  const { db: sdb, env: senv } = setup();
  const sins = sdb.prepare(`INSERT INTO marketing_signups (email, email_key, consent_text, form_version, token_hash, addr_hash, created_at, expires_at, confirmed_at)
    VALUES (?, ?, 'words', 'v', ?, ?, ?, '2026-12-31T00:00:00.000Z', ?)`);
  for (const [e, created, confirmed] of [['s-old@example.com', '2026-11-16T03:54:59.000Z', null], ['s-kept@example.com', '2026-10-01T00:00:00.000Z', '2026-10-01T01:00:00.000Z'],
    ['s-young@example.com', '2026-12-15T12:00:00.000Z', null]]) sins.run(e, e, sha(e), 'h'.repeat(32), created, confirmed);
  const w3 = [];
  try { await worker.scheduled({ cron: '30 10 * * *', scheduledTime: NOW }, senv, { waitUntil: (p) => w3.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} }); } catch (_) {}
  await Promise.all(w3);
  eq(sdb.prepare('SELECT email, addr_hash IS NOT NULL AS hashed FROM marketing_signups ORDER BY id').all().map(r => [r.email, r.hashed]),
    [['s-kept@example.com', 0], ['s-young@example.com', 1]], 'P 🛑 the "30 10" cron (the one staging runs) purges too: the old request gone, old hashes cleared, a young one kept');
  const { env: oldEnv } = setup({ m113: false });
  const w2 = [];
  try { await worker.scheduled({ cron: '55 3 * * *', scheduledTime: NOW }, oldEnv, { waitUntil: (p) => w2.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} }); } catch (_) {}
  await Promise.all(w2);
  ok(logs.some(l => l === 'signup-purge: {"skipped":"not migrated"}'), 'P   before migration-113 it skips, quietly (no throw, no alert)');
});

// ── Q: the queries use their indexes ─────────────────────────────────────────
await section('Q plans', async () => {
  at('2026-12-23T12:00:00Z');
  const seen = recordStatements(env);
  const { token } = await requestFor('plan@example.com');
  await post('confirm', C(token, true));
  eq(nestedScans(db, seen), [], 'Q   no nested full scan in the request or confirm reads');
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM marketing_signups WHERE email_key = ? AND created_at > ?").all().map(r => r.detail).join(' | ');
  ok(/idx_marketing_signups_key/.test(plan), `Q   the inbox count uses idx_marketing_signups_key (${plan})`);
});

// ── W: which form a signup came from (Brian, 2026-12-15: "so I can see if the popup is working") ─────────────
// The site's first-visit box sends form: "box"; the /deals page sends nothing (or "page"). The version names the form,
// is kept on the request and copied to the contact on confirm; anything else is refused before a row or an email.
await section('W which form', async () => {
  at('2026-12-24T12:00:00Z');
  for (const [over, want, why] of [[{}, 'deals-2026-12-15', 'no form (the /deals page as it was)'], [{ form: 'page' }, 'deals-2026-12-15', 'form "page"'],
    [{ form: 'box' }, 'deals-box-2026-12-15', 'form "box" (the first-visit box)']]) {
    const r = await post('request', Rq(over));
    eq([r.status, r.text, signup(mail.at(-1).to[0])?.form_version], [200, '{"ok":true}', want], `W   ${why}: 200, form_version ${want}`);
  }
  const { token } = await requestFor('boxer@example.com', { form: 'box' });
  await post('confirm', C(token, true));
  eq(JSON.parse(contact('boxer@example.com')?.source_detail || 'null')?.form, 'deals-box-2026-12-15', 'W   a box signup\'s contact keeps form deals-box-… in source_detail');
  const before = [mail.length, db.prepare('SELECT COUNT(*) n FROM marketing_signups').get().n];
  for (const [form, why] of [['popup', 'an unknown form'], ['BOX', 'the right name in capitals'], ['', 'an empty string'], [1, 'a number'], [null, 'null'], [{}, 'an object']]) {
    const r = await post('request', Rq({ form }));
    eq([r.status, r.body], [400, { ok: false, code: 'INVALID', field: 'form' }], `W 🛑 refuses ${why} as the form: 400 INVALID field form`);
  }
  eq([mail.length, db.prepare('SELECT COUNT(*) n FROM marketing_signups').get().n], before, 'W   none of them wrote a row or sent anything');
});

// ── RT: which Resend team sends them (Klaviyo Phase 3 §3), and the sender's name (decision 7) ─────────────────
// The signup emails move to the marketing team with news.bargainlane.com: they prefer RESEND_MARKETING_API_KEY and fall
// back to RESEND_API_KEY, so they keep working before the move and switch the moment the key is set.
await section('RT Resend team', async () => {
  at('2026-12-25T12:00:00Z');
  const { db: rdb, env: renv } = setup();
  const n0 = mail.length;
  const { token } = await requestFor('team.before@example.com', {}, { e: renv });
  eq(mail.slice(n0).map(m => m.auth), ['Bearer re_test'], 'RT  no marketing key yet: the confirm email goes on RESEND_API_KEY, as before');
  renv.RESEND_MARKETING_API_KEY = 're_marketing_team';
  await post('confirm', C(token, true), { e: renv });
  const w = welcomeTo('team.before@example.com');
  eq(w.map(m => m.auth), ['Bearer re_marketing_team'], 'RT 🔑 with RESEND_MARKETING_API_KEY set: the welcome email goes on the marketing team\'s key');
  const n1 = mail.length;
  await requestFor('team.after@example.com', {}, { e: renv });
  eq(mail.slice(n1).map(m => m.auth), ['Bearer re_marketing_team'], 'RT 🔑 …and so does the confirm email');
  eq(rdb.prepare("SELECT COUNT(*) n FROM marketing_contacts WHERE email = 'team.before@example.com'").get().n, 1, 'RT  (the confirm still adds the contact)');
  // wrangler.toml: the sender, in production and on staging.
  const toml = read('wrangler.toml');
  const staging = toml.search(/^\[env\.staging\.vars\]/m);
  const prodFrom = (/^SIGNUP_FROM = "(.*)"$/m.exec(toml.slice(0, staging)) || [])[1];
  const stagingFrom = (/^SIGNUP_FROM = "(.*)"$/m.exec(toml.slice(staging).split(/\n\[(?!env\.staging\.vars)/)[0]) || [])[1];
  eq([prodFrom, stagingFrom], ['The Bargain Lane <deals@news.bargainlane.com>', 'The Bargain Lane <deals@news.bargainlane.com>'],
    'RT 🔑 SIGNUP_FROM is "The Bargain Lane <deals@news.bargainlane.com>" in [vars] and [env.staging.vars] (decision 7)');
});

// ── L: no raw address in any answer or log line ──────────────────────────────
await section('L privacy', async () => {
  const leaks = [];
  for (const e of used) {
    if (!/^[^@\s]+@[a-z0-9.-]+\.[a-z]+$/.test(e)) continue;   // the addresses that were accepted (and so could be stored)
    if (responses.some(t => t.toLowerCase().includes(e))) leaks.push(`response: ${e}`);
    if (logs.some(l => l.toLowerCase().includes(e))) leaks.push(`log: ${e}`);
  }
  ok(used.size > 50, `L (${used.size} addresses checked, ${responses.length} answers, ${logs.length} log lines)`);
  eq(leaks, [], 'L 🛑 no answer and no log line holds a raw address');
  ok(responses.some(t => t.includes('p•••@example.com')), 'L   (the masked form is what the confirm answers carry)');
});

Date.now = realNow;
console.log = realLog; console.error = realErr; console.warn = realWarn;
if (failures) { out('\nworker log lines:'); for (const l of logs.slice(-40)) out('  | ' + l.slice(0, 300)); }
out(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
