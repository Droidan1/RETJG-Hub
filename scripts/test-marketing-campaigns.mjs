// Klaviyo replacement, Phase 3a (migration-114): deals email campaigns, driven through the REAL worker.fetch and
// worker.scheduled on real sqlite, with the clock pinned and Resend faked at fetch. Plan: docs/plans/klaviyo-phase-3-campaigns.md
// §1 (C1–C11), §3–§8.
//
// The fake Resend takes POST /emails and /emails/batch. It checks the shapes the worker relies on against Resend's
// documented bodies (a batch is a JSON array of up to 100 emails; tags are [{ name, value }] of ASCII letters, digits, _
// and -; headers an object of text), keeps idempotency per team key (the same key and body answers the stored reply and
// sends nothing; the same key with another body is 409 invalid_idempotent_request), and can answer 429 (rate or quota),
// 5xx, 422 for an address it refuses (its message quotes the address, as a real one can), or take a batch and then drop
// the connection. Webhooks are signed the Svix way with a real HMAC.
//
// What it pins: C1 (mailable at send time), C2 (never twice: a dropped reply, a 429, a 5xx, two ticks at once), C3 (each
// email's own List-Unsubscribe + Post, visible link, postal address, reason, text part, under 90 KB), C4 (Send waits for a
// test of the current content, to the sender's own address only, 5 an hour), C5 (signed webhooks, dedupe, the event
// rules), C6 (the warm-up caps by Eastern day, engaged first), C7 (auto-pause, resume), C8 (pacing, rate and quota),
// C9 (superuser, session, Bargain Lane), C10 (staging mails only test inboxes), NOT_MIGRATED before migration-114, the
// keys (§3), images, engagement (§8), the purge, and privacy: no contact address in any answer or log line.
// Synthetic data only: example.com and @resend.dev addresses.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, req, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = (s) => process.stdout.write(s + '\n');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; out('  FAIL ' + m); } else out('  ok   ' + m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
async function section(name, fn) {
  out(`\n${name}`);
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ')}`); }
}
const logs = [];
const realLog = console.log, realErr = console.error, realWarn = console.warn;
console.log = (...a) => { logs.push(a.map(String).join(' ')); };
console.error = (...a) => { logs.push(a.map(String).join(' ')); };
console.warn = (...a) => { logs.push(a.map(String).join(' ')); };

// ── Resend, faked ──────────────────────────────────────────────────────────────────────────────────────────────────
const MKT = 're_marketing_test', MAIN = 're_main_test';
const deliveries = [], calls = [], idem = new Map(), refuse = new Set();
let plan = [], nextId = 0, onCall = null;   // onCall: something a person does while a call is in flight
// force: answers given before the idempotency lookup (a gateway's rate limit, quota or key check, even on a replay).
let force = [];
const TAG_RE = /^[A-Za-z0-9_-]{1,256}$/;
const BATCH_FIELDS = ['from', 'to', 'subject', 'html', 'text', 'reply_to', 'cc', 'bcc', 'headers', 'tags'];
const SINGLE_FIELDS = [...BATCH_FIELDS, 'attachments', 'scheduled_at'];
function emailShape(e, fields) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return 'not an object';
  const extra = Object.keys(e).filter(k => !fields.includes(k));
  if (extra.length) return `unknown field ${extra}`;
  const to = Array.isArray(e.to) ? e.to : [e.to];
  if (typeof e.from !== 'string' || !e.from || !to.length || to.length > 50 || to.some(t => typeof t !== 'string')) return 'from/to';
  if (typeof e.subject !== 'string' || typeof e.html !== 'string' || (e.text !== undefined && typeof e.text !== 'string')) return 'subject/html/text';
  if (e.headers !== undefined && (!e.headers || typeof e.headers !== 'object' || Array.isArray(e.headers) || Object.values(e.headers).some(v => typeof v !== 'string'))) return 'headers';
  if (e.tags !== undefined && (!Array.isArray(e.tags) || e.tags.some(t => !t || typeof t !== 'object' || Object.keys(t).some(k => k !== 'name' && k !== 'value') || !TAG_RE.test(t.name) || !TAG_RE.test(t.value)))) return 'tags';
  return null;
}
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u !== 'https://api.resend.com/emails' && u !== 'https://api.resend.com/emails/batch') throw new Error('outbound fetch blocked: ' + u.slice(0, 60));
  const pathName = u.slice('https://api.resend.com'.length), batch = pathName === '/emails/batch';
  const h = opts.headers || {}, apiKey = String(h.Authorization || '').replace(/^Bearer /, ''), key = h['Idempotency-Key'];
  const rec = { path: pathName, key, apiKey, at: performance.now(), status: 0, n: 0 };
  rec.signal = opts.signal;
  calls.push(rec);
  if (onCall) onCall(rec);
  if (apiKey === MKT && force.length) { const f = force.shift(); return new Response(JSON.stringify(f.body), { status: (rec.status = f.status) }); }
  if (plan[0] === 'hang') {
    // A connection that never answers: only the caller's own timeout ends it (none at all is recorded, never waited on).
    plan.shift();
    if (!(opts.signal instanceof AbortSignal)) { rec.noSignal = true; throw new Error('a hung request with no timeout'); }
    // (Node's AbortSignal.timeout timer doesn't keep the process alive: this one does, until the abort.)
    const keep = setTimeout(() => {}, 60000);
    return new Promise((_, rej) => opts.signal.addEventListener('abort', () => { clearTimeout(keep); rec.status = -3; rej(new Error('aborted')); }));
  }
  const reply = (status, body) => { rec.status = status; return new Response(JSON.stringify(body), { status }); };
  if (opts.method !== 'POST' || !/^re_/.test(apiKey) || h['Content-Type'] !== 'application/json') return reply(401, { name: 'validation_error', message: 'bad request' });
  if (key !== undefined && (typeof key !== 'string' || !key || key.length > 256)) return reply(400, { name: 'invalid_idempotency_key' });
  let body;
  try { body = JSON.parse(opts.body); } catch (_) { return reply(422, { name: 'validation_error' }); }
  if (batch ? (!Array.isArray(body) || !body.length || body.length > 100) : Array.isArray(body)) return reply(422, { name: 'validation_error', message: 'batch shape' });
  const emails = batch ? body : [body];
  rec.n = emails.length;
  for (const e of emails) { const bad = emailShape(e, batch ? BATCH_FIELDS : SINGLE_FIELDS); if (bad) return reply(422, { name: 'validation_error', message: bad }); }
  const slot = `${apiKey}|${key}`;
  if (key && idem.has(slot)) {
    const p = idem.get(slot);
    if (p.body !== opts.body) return reply(409, { name: 'invalid_idempotent_request' });
    rec.replayed = true;
    return reply(200, p.resp);
  }
  const mode = plan.shift() || 'ok';
  if (mode === 'rate429') return reply(429, { statusCode: 429, name: 'rate_limit_exceeded', message: 'Too many requests' });
  if (mode === 'quota429') return reply(429, { statusCode: 429, name: 'daily_quota_exceeded', message: 'You have reached your daily email sending quota' });
  if (mode === '5xx') return reply(500, { name: 'application_error' });
  if (mode === 'concurrent409') return reply(409, { name: 'concurrent_idempotent_requests', message: 'Same idempotency key used while original request is still in progress' });
  if (mode === 'throw-before') { rec.status = -1; throw new Error('connection reset'); }
  const bad = emails.flatMap(e => [].concat(e.to)).find(t => refuse.has(t));
  if (bad) return reply(422, { statusCode: 422, name: 'invalid_parameter', message: `Invalid \`to\` field: ${bad}` });
  const ids = emails.map(e => { deliveries.push({ ...e, key, apiKey, path: pathName }); return { id: `re-${++nextId}` }; });
  const resp = batch ? { data: ids } : ids[0];
  if (key) idem.set(slot, { body: opts.body, resp });
  if (mode === 'throw-after') { rec.status = -2; throw new Error('connection reset after the batch was taken'); }
  rec.status = 200;
  return new Response(JSON.stringify(resp), { status: 200 });
};
const worker = await loadWorker(repo);
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); }, passThroughOnException() {} };

let NOW = Date.parse('2026-12-16T15:00:00Z');   // 10:00 Eastern
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };
const isoNow = () => new Date(NOW).toISOString();

const SIGNING = 'hub-only-signing-key-for-tests';
const FROM = 'The Bargain Lane <deals@news.example.com>';
const WH_BYTES = crypto.randomBytes(24), WH_SECRET = 'whsec_' + WH_BYTES.toString('base64');
const SU_EMAIL = 'bhoward@bargainlane.com';   // the harness's superuser: test sends and alerts go to them
const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');
const M114 = fs.existsSync(path.join(repo, 'migration-114.sql')) ? read('migration-114.sql') : '';
const NOTIFICATION_LOG = `CREATE TABLE IF NOT EXISTS notification_log (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type TEXT NOT NULL,
  event_type TEXT NOT NULL, status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), provider_message_id TEXT);`;

// migration-093 and the ALTER pass first (marketing_contacts doesn't exist yet, so the pass can't add migration-114's
// column to a database meant to be before it), then 107/108/112/113, then 114 unless asked not to.
// warm: a warm-up campaign has already finished, so a campaign to everyone may go without the ramp (WARMUP_FIRST).
function setup({ m114 = true, marketingKey = MKT, staging = false, allowlist = '', warm = true } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(read('migration-093.sql'));
  applyMigrationAlters(db, repo);
  for (const f of ['migration-107.sql', 'migration-108.sql', 'migration-112.sql', 'migration-113.sql']) db.exec(read(f));
  db.exec(NOTIFICATION_LOG);
  if (m114) db.exec(M114);
  if (m114 && warm) {
    db.prepare(`INSERT INTO marketing_campaigns (uid, name, subject, blocks_json, content_hash, audience, ramp, status, started_at, finished_at, created_at, updated_at)
      VALUES ('warm-seed', 'Warm-up (seed)', 's', '[]', 'x', 'all', 1, 'sent', '2026-01-01T00:00:00.000Z', '2026-01-10T00:00:00.000Z', '2026-01-01', '2026-01-01')`).run();
  }
  env.RESEND_API_KEY = MAIN;
  if (marketingKey) env.RESEND_MARKETING_API_KEY = marketingKey;
  env.SIGNUP_FROM = FROM;
  env.TICKETS_SIGNING_KEY = SIGNING;
  env.SITE_TICKETS_KEY = 'site-key-for-tests-0123456789abcdef';
  env.RESEND_WEBHOOK_SECRET = WH_SECRET;
  if (staging) env.APP_ORIGIN = 'https://staging.retjghub.com';
  if (allowlist) env.MARKETING_TEST_ALLOWLIST = allowlist;
  return { db, env, m114 };
}

const responses = [];
async function call(e, action, { user = 'u-su', method, body, query = '', secret, raw, headers } = {}) {
  const m = method || (body !== undefined || raw !== undefined ? 'POST' : 'GET');
  const r0 = req(`/?action=${action}${query}`, { user: secret ? undefined : user || undefined, method: m, body, secret });
  const r = raw === undefined ? r0 : new Request(r0.url, { method: 'POST', headers: headers || { Cookie: `session=sess-${user}` }, body: raw });
  const res = await worker.fetch(r, e, ctx);
  await Promise.all(pending.splice(0));
  const text = await res.text();
  responses.push(text);
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, body: json, text, headers: res.headers };
}
// One run of the real minute cron (every job on it), its waitUntils finished.
async function tick(e, iso, cron = '* * * * *') {
  if (iso) at(iso);
  const waits = [];
  await worker.scheduled({ cron, scheduledTime: NOW }, e, { waitUntil: p => waits.push(Promise.resolve(p).catch(err => logs.push('waituntil threw: ' + err))), passThroughOnException() {} });
  await Promise.all(waits);
}

const used = new Set();   // every contact address, for the privacy check at the end
// The hash every real contact row stores: sha256 of its unsubscribe token (the sender checks it).
const tokenHash = (email) => crypto.createHash('sha256').update(crypto.createHmac('sha256', SIGNING).update(`unsub|${email}`).digest('base64url')).digest('hex');
function addContact(db, email, { engaged = null, consented = '2025-01-01T00:00:00.000Z', unsub = null, sup = null, detail = null, source = 'klaviyo' } = {}) {
  used.add(email);
  const has = db.prepare("SELECT COUNT(*) n FROM pragma_table_info('marketing_contacts') WHERE name = 'last_engaged_at'").get().n > 0;
  const r = db.prepare(`INSERT INTO marketing_contacts (email, source, consent_text, consented_at, unsubscribe_token_hash, unsubscribed_at, suppressed_reason,
      suppressed_at, source_detail, updated_at${has ? ', last_engaged_at' : ''}) VALUES (?, ?, 'test consent', ?, ?, ?, ?, ?, ?, '2025-01-01'${has ? ', ?' : ''})`)
    .run(email, source, consented, tokenHash(email), unsub, sup, sup ? '2025-02-01T00:00:00.000Z' : null, detail, ...(has ? [engaged] : []));
  return Number(r.lastInsertRowid);
}
const contactRow = (db, email) => db.prepare('SELECT * FROM marketing_contacts WHERE email = ?').get(email);
const sendRows = (db, cid) => db.prepare('SELECT * FROM marketing_campaign_sends WHERE campaign_id = ? ORDER BY rank').all(cid);
const campaignRow = (db, id) => db.prepare('SELECT * FROM marketing_campaigns WHERE id = ?').get(id);
const ownCampaigns = (db) => db.prepare("SELECT COUNT(*) n FROM marketing_campaigns WHERE uid <> 'warm-seed'").get().n;
const unsubToken = (email) => crypto.createHmac('sha256', SIGNING).update(`unsub|${email}`).digest('base64url');
const tagOf = (d, name) => (d.tags || []).find(t => t.name === name)?.value;
const campaignMail = (uid) => deliveries.filter(d => tagOf(d, 'campaign') === uid && tagOf(d, 'send') !== 'test');
const countBy = (xs) => Object.fromEntries(Object.entries(xs.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {})).sort(([a], [b]) => (a < b ? -1 : 1)));
// The calls on the marketing key: the campaign's own (the superuser alerts go on the Hub's key).
const mk = () => calls.filter(c => c.apiKey === MKT);

const REASON = "You're getting this because you joined Bargain Lane's deals emails in a store or on our website.";
const BLOCKS = [{ type: 'headline', text: 'Bargain Lane deals are back' }, { type: 'text', text: 'New bins every Friday.\nPrices drop day by day.' },
  { type: 'button', label: 'Find your store', url: 'https://bargainlane.com/stores' }, { type: 'small', text: 'While supplies last.' }];
const DRAFT = (over = {}) => ({ name: 'Deals are back', subject: 'Bargain Lane deals are back', preheader: 'New finds this week', blocks: BLOCKS,
  audience: 'all', ramp: false, ...over });
// A campaign saved, tested and sent (scheduled for now): the cron picks it up on its next tick.
async function ready(e, over = {}, { scheduledFor } = {}) {
  const s = await call(e, 'marketing-campaign-save', { body: DRAFT(over) });
  if (s.status !== 200) throw new Error('save failed: ' + s.text);
  const id = s.body.campaign.id;
  const t = await call(e, 'marketing-campaign-test', { body: { id } });
  if (t.status !== 200) throw new Error('test failed: ' + t.text);
  const g = await call(e, 'marketing-campaign-get', { query: `&id=${id}` });
  const sd = await call(e, 'marketing-campaign-send', { body: { id, contentHash: g.body.campaign.contentHash, ...(scheduledFor ? { scheduledFor } : {}) } });
  if (sd.status !== 200) throw new Error('send failed: ' + sd.text);
  return { id, uid: null, send: sd };
}
const uidOf = (db, id) => campaignRow(db, id).uid;

// Svix-style signature over the raw body.
let hookSeq = 0;
const sign = (id, ts, body, bytes = WH_BYTES) => 'v1,' + crypto.createHmac('sha256', bytes).update(`${id}.${ts}.${body}`).digest('base64');
async function hook(e, ev, { id = `msg_${++hookSeq}`, ts = Math.floor(NOW / 1000), sig, raw, method = 'POST', omit } = {}) {
  const body = raw ?? JSON.stringify(ev);
  const h = { 'Content-Type': 'application/json', 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': sig ?? sign(id, ts, body) };
  if (omit) delete h[omit];
  const res = await worker.fetch(new Request('https://api.retjghub.com/public/v1/resend/webhook', { method, headers: h, body: method === 'POST' ? body : undefined }), e, ctx);
  const text = await res.text();
  responses.push(text);
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, body: json, text, id };
}
const ev = (type, emailId, data = {}) => ({ type, created_at: isoNow(), data: { email_id: emailId, from: FROM, to: ['someone@example.com'], subject: 's', ...data } });
const bounce = (emailId, kind = 'Permanent', data = {}) => ev('email.bounced', emailId, { bounce: { message: 'mailbox unavailable', subType: 'General', type: kind }, ...data });

// ── F: the fake refuses what the real API would (else a wrong payload would pass here and fail in production) ──────
await section('F fake Resend', async () => {
  const post = (p, body, h = {}) => globalThis.fetch('https://api.resend.com' + p, { method: 'POST',
    headers: { Authorization: 'Bearer ' + MKT, 'Content-Type': 'application/json', 'Idempotency-Key': 'f-' + Math.random(), ...h }, body: JSON.stringify(body) });
  const good = { from: FROM, to: ['f@example.com'], subject: 's', html: '<p>h</p>', text: 't', headers: { 'List-Unsubscribe': '<https://x.example/u>' }, tags: [{ name: 'campaign', value: 'abc_-1' }] };
  eq((await post('/emails/batch', [good, good])).status, 200, 'F   a batch of the shape the worker sends: accepted (the control)');
  for (const [b, why] of [[good, 'a batch that is not a list'], [[], 'an empty batch'], [Array(101).fill(good), '101 emails'], [[{ ...good, attachments: [] }], 'attachments in a batch'],
    [[{ ...good, tags: { campaign: 'x' } }], 'tags as an object'], [[{ ...good, tags: [{ name: 'campaign', value: 'a@b' }] }], 'a tag value with @'], [[{ ...good, headers: [['a', 'b']] }], 'headers as a list']]) {
    eq((await post('/emails/batch', b)).status, 422, `F   refused: ${why}`);
  }
  const k = 'f-same-key';
  eq((await post('/emails', good, { 'Idempotency-Key': k })).status, 200, 'F   one key, first use: 200');
  const before = deliveries.length;
  eq((await post('/emails', good, { 'Idempotency-Key': k })).status, 200, 'F   the same key and body: 200…');
  eq(deliveries.length, before, 'F   …and nothing sent again');
  eq((await post('/emails', { ...good, subject: 'other' }, { 'Idempotency-Key': k })).status, 409, 'F   the same key, another body: 409');
  deliveries.length = 0; calls.length = 0;
});

// ── A (C9): superusers only, session only; the wrong method; NOT_MIGRATED before migration-114 ──────────────────────
const ACTIONS = ['marketing-campaigns', 'marketing-campaign-get', 'marketing-campaign-stats', 'marketing-campaign-save', 'marketing-campaign-delete',
  'marketing-campaign-image', 'marketing-campaign-test', 'marketing-campaign-send', 'marketing-campaign-pause', 'marketing-campaign-resume',
  'marketing-campaign-cancel', 'marketing-engagement-backfill'];
const READS = new Set(['marketing-campaigns', 'marketing-campaign-get', 'marketing-campaign-stats']);
await section('A who', async () => {
  const { db, env } = setup();
  const src = read('worker.js');
  for (const a of ACTIONS) {
    ok(new RegExp(`\\["${a}", "bl"\\]`).test(src), `A   ${a} is classified Bargain Lane (ACTION_BUSINESS)`);
    const opts = READS.has(a) ? { query: '&id=1' } : { body: { id: 1 } };
    const sec = await call(env, a, { ...opts, secret: env.SNAPSHOT_SECRET });
    eq([sec.status, sec.body?.code], [403, 'SESSION_ONLY'], `A 🛑 ${a}: the X-Snapshot-Secret is refused`);
    for (const user of ['u-admin', 'u-mgr1']) {
      const r = await call(env, a, { ...opts, user });
      eq([r.status, r.body?.code], [403, 'SUPERUSER_ONLY'], `A 🛑 ${a}: ${user} is refused`);
    }
    eq((await call(env, a, { ...opts, user: null })).status, 401, `A   ${a}: no session is 401`);
    eq((await call(env, a, READS.has(a) ? { method: 'POST', body: {} } : { method: 'GET' })).status, 405, `A   ${a}: the wrong method is 405`);
  }
  eq(ownCampaigns(db), 0, 'A   none of that wrote a campaign');
  eq((await call(env, 'marketing-campaigns')).status, 200, 'A   the superuser reads the list (the control)');

  // NOT_MIGRATED: the worker ships before migration-114 (rule 6).
  const old = setup({ m114: false });
  for (const a of ACTIONS) {
    const r = await call(old.env, a, READS.has(a) ? { query: '&id=1' } : { body: { id: 1 } });
    eq([r.status, r.body?.code], [503, 'NOT_MIGRATED'], `A   ${a} before migration-114: 503 NOT_MIGRATED`);
  }
  const wh = await hook(old.env, bounce('re-x'));
  eq([wh.status, wh.body?.code], [503, 'NOT_MIGRATED'], 'A   the webhook before migration-114: 503 NOT_MIGRATED (Resend retries)');
  const n0 = logs.length;
  await tick(old.env);
  ok(!logs.slice(n0).some(l => /campaign-sender/.test(l)), 'A   the sender before migration-114: skips quietly (no log, no alert)');
  await tick(old.env, null, '30 10 * * *');
  ok(logs.slice(n0).some(l => l === 'campaign-purge: {"skipped":"not migrated"}'), 'A   the purge before migration-114: skipped');
});

// ── K (§3): the keys. Campaign mail on the marketing key alone; nothing sends without it ─────────────────────────────
await section('K keys', async () => {
  const { db, env } = setup({ marketingKey: '' });
  addContact(db, 'k1@example.com');
  const s = await call(env, 'marketing-campaign-save', { body: DRAFT() });
  eq(s.status, 200, 'K   a draft saves without the marketing key (drafting can start)');
  const id = s.body.campaign.id;
  const t = await call(env, 'marketing-campaign-test', { body: { id } });
  eq([t.status, t.body?.code], [503, 'NOT_CONFIGURED'], 'K 🛑 no RESEND_MARKETING_API_KEY: the test is 503 NOT_CONFIGURED (never the Hub\'s own key)');
  const sd = await call(env, 'marketing-campaign-send', { body: { id, contentHash: s.body.campaign.contentHash } });
  eq([sd.status, sd.body?.code], [503, 'NOT_CONFIGURED'], 'K 🛑 …and Send is too');
  eq(calls.length, 0, 'K   nothing reached Resend');
  // A campaign that is somehow due without the key: the cron sends nothing.
  db.prepare("UPDATE marketing_campaigns SET status = 'scheduled', scheduled_for = ?, test_sent_hash = content_hash WHERE id = ?").run(isoNow(), id);
  await tick(env);
  eq([calls.length, campaignRow(db, id).status], [0, 'scheduled'], 'K 🛑 the cron without the key: nothing sent, the campaign waits');
  env.RESEND_MARKETING_API_KEY = MKT;
  await tick(env);
  eq(campaignRow(db, id).status, 'sent', 'K   with the key set, the next tick sends it');
  eq([...new Set(calls.map(c => c.apiKey + ' ' + c.path))].sort(), [`${MAIN} /emails`, `${MKT} /emails/batch`], 'K 🛑 the batch went on the marketing key; only the superuser alert (finished) on the Hub\'s own');
  const finishMail = deliveries.filter(d => d.apiKey === MAIN);
  eq([finishMail.length, finishMail[0]?.to, /Deals email "Deals are back": sent/.test(finishMail[0]?.subject || '')], [1, [SU_EMAIL], true], 'K   the one-line finish email goes to the superuser');
  deliveries.length = 0; calls.length = 0;
});

// ── S (§6): what a draft may hold ───────────────────────────────────────────────────────────────────────────────
await section('S save', async () => {
  const { db, env } = setup();
  const bad = async (over, why, field = 'blocks') => {
    const r = await call(env, 'marketing-campaign-save', { body: DRAFT(over) });
    eq([r.status, r.body?.field], [400, field], `S   refuses ${why}`);
  };
  await bad({ name: '' }, 'no name', 'name');
  await bad({ subject: 'x'.repeat(151) }, 'a subject over 150', 'subject');
  await bad({ subject: 'Deals‮' }, 'a hidden character in the subject', 'subject');
  await bad({ audience: 'everyone' }, 'an unknown audience', 'audience');
  await bad({ ramp: 1 }, 'ramp that is not true/false', 'ramp');
  await bad({ blocks: [] }, 'no blocks');
  await bad({ blocks: [{ type: 'video', text: 'x' }] }, 'an unknown block');
  await bad({ blocks: [{ type: 'text', text: 'x', color: 'red' }] }, 'an unknown key in a block');
  await bad({ blocks: [{ type: 'button', label: 'Go', url: 'http://bargainlane.com' }] }, 'a button that is not https');
  await bad({ blocks: [{ type: 'button', label: 'Go', url: 'javascript:alert(1)' }] }, 'a javascript: button');
  await bad({ blocks: [{ type: 'image', src: 'https://example.com/flyer.jpg', alt: 'Flyer' }] }, 'an image from somewhere else');
  await bad({ blocks: [{ type: 'image', src: 'https://api.retjghub.com/public/v1/email-img/0b0e7c1c-1111-4222-8333-444455556666.jpg', alt: '' }] }, 'an image with no alt text');
  const missing = await call(env, 'marketing-campaign-save', { body: DRAFT({ blocks: [{ type: 'image', src: 'https://api.retjghub.com/public/v1/email-img/0b0e7c1c-1111-4222-8333-444455556666.jpg', alt: 'Flyer' }] }) });
  eq([missing.status, missing.body?.code], [400, 'IMAGE_MISSING'], 'S   an image path that was never uploaded: IMAGE_MISSING');
  const big = await call(env, 'marketing-campaign-save', { body: DRAFT({ blocks: Array.from({ length: 30 }, () => ({ type: 'text', text: 'Bargain <bins> & more '.repeat(150).slice(0, 4000) })) }) });
  eq([big.status, big.body?.code, big.body?.bytes > 90 * 1024], [400, 'TOO_LARGE', true], 'S 🛑 an email over 90 KB of HTML is refused (C3)');
  eq(ownCampaigns(db), 0, 'S   none of those saved');

  const s = await call(env, 'marketing-campaign-save', { body: DRAFT() });
  eq([s.status, s.body?.campaign?.status, s.body?.campaign?.tested], [200, 'draft', false], 'S   a good draft saves, untested');
  ok(/^[0-9a-f]{64}$/.test(s.body.campaign.contentHash) && s.body.bytes < 90 * 1024, 'S   it answers its content hash and HTML size');
  const id = s.body.campaign.id;
  ok(/^[A-Za-z0-9_-]{16,}$/.test(uidOf(db, id)), 'S   its uid is tag-safe (letters, digits, _ and -)');
  const s2 = await call(env, 'marketing-campaign-save', { body: { id, ...DRAFT({ subject: 'Changed' }) } });
  ok(s2.status === 200 && s2.body.campaign.contentHash !== s.body.campaign.contentHash, 'S   an edit changes the content hash');
  const s3 = await call(env, 'marketing-campaign-save', { body: { id, ...DRAFT({ name: 'Renamed', subject: 'Changed' }) } });
  eq(s3.body.campaign.contentHash, s2.body.campaign.contentHash, 'S   the name is not content: same hash');
  eq((await call(env, 'marketing-campaign-save', { body: { id: 999, ...DRAFT() } })).status, 404, 'S   an unknown id is 404');
  const del = await call(env, 'marketing-campaign-delete', { body: { id } });
  eq([del.status, campaignRow(db, id)], [200, undefined], 'S   a draft deletes');
});

// ── I (§6): images, uploaded here and served from a stable public path ──────────────────────────────────────────
const JPEG = (w, h) => Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xFF, 0xC0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9]);
// A real PNG: chunks with their CRCs, an 8-bit RGB IHDR, one IDAT, IEND. `pixels` (rows of [r,g,b,…]) makes the IDAT a
// true image; without it the IDAT is a token (the size only matters to IHDR here).
const pngChunk = (type, data) => { const t = Buffer.from(type, 'latin1'), n = Buffer.alloc(4), c = Buffer.alloc(4);
  n.writeUInt32BE(data.length); c.writeUInt32BE(zlib.crc32(Buffer.concat([t, data]))); return Buffer.concat([n, t, data, c]); };
const PNG = (w, h, { pixels, before = [], after = [] } = {}) => {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = pixels ? Buffer.concat(pixels.map(row => Buffer.from([0, ...row]))) : Buffer.from([0, 1, 2, 3]);
  return Uint8Array.from(Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), pngChunk('IHDR', ihdr), ...before,
    pngChunk('IDAT', zlib.deflateSync(raw)), ...after, pngChunk('IEND', Buffer.alloc(0))]));
};
// The PNG's chunks, each CRC checked: [type, data] in order, or a string saying what's wrong.
function pngChunks(buf) {
  const b = Buffer.from(buf);
  if (!b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'no signature';
  const out = [];
  for (let i = 8; i < b.length;) {
    const n = b.readUInt32BE(i), type = b.toString('latin1', i + 4, i + 8), data = b.subarray(i + 8, i + 8 + n);
    if (b.readUInt32BE(i + 8 + n) !== zlib.crc32(b.subarray(i + 4, i + 8 + n))) return `bad CRC on ${type}`;
    out.push([type, data]); i += 12 + n;
  }
  return out;
}
async function upload(e, bytes, type, user = 'u-su') {
  const fd = new FormData();
  fd.append('image', new Blob([bytes], { type }), 'flyer');
  const r = await worker.fetch(new Request('https://api.retjghub.com/?action=marketing-campaign-image', { method: 'POST', headers: { Cookie: `session=sess-${user}` }, body: fd }), e, ctx);
  const text = await r.text(); responses.push(text);
  return { status: r.status, body: JSON.parse(text) };
}
const getPublic = async (e, p, method = 'GET') => worker.fetch(new Request('https://api.retjghub.com' + p, { method }), e, ctx);
let IMG = null;
await section('I images', async () => {
  const { db, env } = setup();
  const j = await upload(env, JPEG(1200, 800), 'image/jpeg');
  eq([j.status, j.body?.contentType, j.body?.width, j.body?.height], [200, 'image/jpeg', 1200, 800], 'I   a JPEG: stored, its size read from the file');
  ok(/^https:\/\/api\.retjghub\.com\/public\/v1\/email-img\/[0-9a-f-]{36}\.jpg$/.test(j.body.url), 'I   at the Hub\'s own stable path');
  const p = await upload(env, PNG(600, 300), 'image/png');
  eq([p.status, p.body?.contentType, p.body?.width, p.body?.height], [200, 'image/png', 600, 300], 'I   a PNG too');
  const webp = await upload(env, new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '.padEnd(40, 'x')), 'image/webp');
  eq([webp.status, webp.body?.code], [415, 'UNSUPPORTED_TYPE'], 'I 🛑 WebP is refused (Outlook and older apps)');
  const lie = await upload(env, new TextEncoder().encode('<svg onload=alert(1)>'.padEnd(40, ' ')), 'image/jpeg');
  eq([lie.status, lie.body?.code], [415, 'UNSUPPORTED_TYPE'], 'I 🛑 a file that only SAYS it is a JPEG is refused (the bytes decide)');
  const huge = new Uint8Array(1024 * 1024 + 1); huge.set(JPEG(10, 10));
  eq((await upload(env, huge, 'image/jpeg')).status, 413, 'I   over 1 MB: 413');
  eq((await upload(env, JPEG(5, 5), 'image/jpeg', 'u-admin')).body?.code, 'SUPERUSER_ONLY', 'I 🛑 an admin can\'t upload one');
  const path1 = new URL(j.body.url).pathname;
  const g = await getPublic(env, path1);
  eq([g.status, g.headers.get('content-type'), g.headers.get('cache-control'), g.headers.get('x-content-type-options')],
    [200, 'image/jpeg', 'public, max-age=31536000, immutable', 'nosniff'], 'I   served with no session: its type, cached for a year, nosniff');
  eq(new Uint8Array(await g.arrayBuffer()).length, JPEG(1200, 800).length, 'I   the bytes as uploaded');
  eq((await getPublic(env, new URL(p.body.url).pathname)).headers.get('content-type'), 'image/png', 'I   the PNG as image/png');
  eq((await getPublic(env, path1, 'HEAD')).status, 200, 'I   HEAD works');
  eq((await getPublic(env, '/public/v1/email-img/0b0e7c1c-1111-4222-8333-444455556666.jpg')).status, 404, 'I   an unknown one: 404');
  eq((await getPublic(env, path1.replace('.jpg', '.gif'))).status, 404, 'I   another extension: 404');
  eq((await getPublic(env, path1.replace(/[0-9a-f-]{36}/, '../marketing/x'))).status, 404, 'I   a path trick: 404');
  const s = await call(env, 'marketing-campaign-save', { body: DRAFT({ blocks: [...BLOCKS, { type: 'image', src: j.body.url, alt: 'This week\'s bins', width: 1200, height: 800 }] }) });
  eq(s.status, 200, 'I   a draft with an uploaded image saves');
  const g2 = await call(env, 'marketing-campaign-get', { query: `&id=${s.body.campaign.id}` });
  ok(g2.body.preview.html.includes(`<img src="${j.body.url}" alt="This week's bins" width="560"`), 'I   the email shows it with its alt text, at most 560 wide');
  IMG = j.body.url;
});

// ── T (C4): the test send, and Send waiting for it ─────────────────────────────────────────────────────────────
await section('T test and send', async () => {
  const { db, env } = setup();
  addContact(db, 't1@example.com'); addContact(db, 't2@example.com');
  const s = await call(env, 'marketing-campaign-save', { body: DRAFT() });
  const id = s.body.campaign.id;
  const early = await call(env, 'marketing-campaign-send', { body: { id, contentHash: s.body.campaign.contentHash } });
  eq([early.status, early.body?.code], [409, 'NOT_TESTED'], 'T 🛑 Send before any test: 409 NOT_TESTED');
  const t = await call(env, 'marketing-campaign-test', { body: { id } });
  eq([t.status, t.body?.tested], [200, true], 'T   the test goes');
  const tm = deliveries.at(-1);
  eq([tm.to, tm.subject, tm.apiKey, tm.from, tm.reply_to], [[SU_EMAIL], '[TEST] Bargain Lane deals are back', MKT, FROM, 'assistance@bargainlane.com'],
    'T 🛑 to the signed-in superuser\'s own Hub address only, [TEST] in the subject, on the marketing key, from SIGNUP_FROM');
  ok(!deliveries.some(d => /^t\d@example\.com$/.test(d.to[0])), 'T 🛑 no contact got the test');
  eq(campaignRow(db, id).test_sent_hash, campaignRow(db, id).content_hash, 'T   test_sent_hash is the content hash');
  const g = await call(env, 'marketing-campaign-get', { query: `&id=${id}` });
  eq([g.body.campaign.tested, g.body.audienceNow], [true, { count: 2, firstDay: 2, window: null, firstSendAt: isoNow() }], 'T   get: tested, and the confirm\'s numbers (2 people, 2 on the first day, now)');
  eq(g.body.preview.html, tm.html, 'T   the preview is byte for byte the email the test sent (C12)');
  // Edit after the test: Send waits again.
  const s2 = await call(env, 'marketing-campaign-save', { body: { id, ...DRAFT({ subject: 'Edited' }) } });
  const after = await call(env, 'marketing-campaign-send', { body: { id, contentHash: s2.body.campaign.contentHash } });
  eq([s2.body.campaign.tested, after.status, after.body?.code], [false, 409, 'NOT_TESTED'], 'T 🛑 an edit after the test: untested, Send refused');
  const stale = await call(env, 'marketing-campaign-send', { body: { id, contentHash: s.body.campaign.contentHash } });
  eq([stale.status, stale.body?.code], [409, 'STALE'], 'T 🛑 Send with the hash of older content: 409 STALE');
  for (let i = 0; i < 4; i++) await call(env, 'marketing-campaign-test', { body: { id } });
  const sixth = await call(env, 'marketing-campaign-test', { body: { id } });
  eq([sixth.status, sixth.body?.code], [429, 'TEST_LIMIT'], 'T   the sixth test in an hour: 429 TEST_LIMIT');
  at('2026-12-16T16:00:01Z');
  eq((await call(env, 'marketing-campaign-test', { body: { id } })).status, 200, 'T   an hour later, allowed again');
  const g2 = await call(env, 'marketing-campaign-get', { query: `&id=${id}` });
  const sd = await call(env, 'marketing-campaign-send', { body: { id, contentHash: g2.body.campaign.contentHash, scheduledFor: '2026-12-18T14:00:00Z' } });
  eq([sd.status, sd.body?.status, sd.body?.scheduledFor, sd.body?.audienceNow?.count], [200, 'scheduled', '2026-12-18T14:00:00.000Z', 2], 'T   Send for later: scheduled, with the audience count');
  eq((await call(env, 'marketing-campaign-save', { body: { id, ...DRAFT() } })).body?.code, 'NOT_DRAFT', 'T   a scheduled campaign can\'t be edited');
  await tick(env, '2026-12-17T14:00:00Z');
  eq(campaignRow(db, id).status, 'scheduled', 'T   before its time the cron leaves it');
  const cx = await call(env, 'marketing-campaign-cancel', { body: { id } });
  eq([cx.body?.status, campaignRow(db, id).status, campaignRow(db, id).scheduled_for], ['draft', 'draft', null], 'T   Cancel before it starts: back to a draft');
  for (const [b, why] of [[{ id, contentHash: g2.body.campaign.contentHash, scheduledFor: '2026-12-18 14:00' }, 'a time that is not UTC ISO'],
    [{ id, contentHash: g2.body.campaign.contentHash, scheduledFor: '2027-06-01T00:00:00Z' }, 'more than 60 days ahead'], [{ id, contentHash: 'x', evil: 1 }, 'an unknown key']]) {
    eq((await call(env, 'marketing-campaign-send', { body: b })).status, 400, `T   Send refuses ${why}`);
  }
  eq(deliveries.filter(d => d.to[0] !== SU_EMAIL).length, 0, 'T   still no contact has had anything');
  deliveries.length = 0; calls.length = 0;
});

// ── C3 + C1: each email, and who gets it ──────────────────────────────────────────────────────────────────────
await section('C3 C1 the emails', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  const ids = {};
  for (let i = 1; i <= 120; i++) ids[i] = addContact(db, `c${i}@example.com`, { engaged: `2026-0${1 + (i % 9)}-01T00:00:00.000Z` });
  addContact(db, 'gone@example.com', { unsub: '2025-03-01T00:00:00.000Z' });
  addContact(db, 'bounced@example.com', { sup: 'HARD_BOUNCE' });
  addContact(db, 'spam@example.com', { sup: 'SPAM_COMPLAINT' });
  const late1 = addContact(db, 'late-unsub@example.com', { engaged: '2020-01-01T00:00:00.000Z' });
  const late2 = addContact(db, 'late-bounce@example.com', { engaged: '2020-01-01T00:00:00.000Z' });
  const { id } = await ready(env, { blocks: [...BLOCKS, { type: 'image', src: (await upload(env, JPEG(640, 480), 'image/jpeg')).body.url, alt: 'Bins' }] });
  deliveries.length = 0; calls.length = 0;
  // The snapshot is taken on the tick; the two late ones are in it. Make the claim see them change: snapshot first by
  // ticking with the batch call failing, then opt them out, then tick again.
  plan = ['throw-before'];
  await tick(env);
  const snap = sendRows(db, id);
  eq([snap.length, snap.some(r => [late1, late2].includes(r.contact_id))], [122, true], 'C1  the snapshot: every mailable contact (122), none of the opted out or suppressed');
  db.prepare("UPDATE marketing_contacts SET unsubscribed_at = ? WHERE id = ?").run('2026-12-16T15:00:30.000Z', late1);
  db.prepare("UPDATE marketing_contacts SET suppressed_reason = 'HARD_BOUNCE' WHERE id = ?").run(late2);
  // The first batch (100, claimed and stuck) is retried as it was; the late two are in the second batch, claimed now.
  await tick(env, '2026-12-16T15:01:00Z');
  const rows = sendRows(db, id);
  eq(countBy(rows.map(r => r.status)), { sent: 120, skipped: 2 }, 'C1 🛑 an opt-out or bounce after the snapshot: skipped at the claim, never sent');
  eq(rows.filter(r => r.status === 'skipped').map(r => r.error), ['not mailable', 'not mailable'], 'C1   recorded as not mailable');
  const mails = campaignMail(uidOf(db, id));
  eq(mails.length, 120, 'C1   120 emails, one each');
  ok(!mails.some(m => /gone|bounced|spam|late/.test(m.to[0])), 'C1 🛑 none to an opted-out or suppressed address');
  const uid = uidOf(db, id);
  let good = 0;
  for (const m of mails) {
    const addr = m.to[0], tok = unsubToken(addr), link = `https://bargainlane.com/unsubscribe/${tok}`;
    const cid = db.prepare('SELECT id FROM marketing_contacts WHERE email = ?').get(addr).id;
    const okOne = m.to.length === 1 && m.from === FROM && m.reply_to === 'assistance@bargainlane.com' && m.subject === 'Bargain Lane deals are back'
      && m.headers['List-Unsubscribe'] === `<${link}>` && m.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click'
      && m.html.includes(`href="${link}"`) && m.html.includes('820 North Coliseum Boulevard, Fort Wayne, IN 46815') && m.html.includes(REASON)
      && typeof m.text === 'string' && m.text.includes(`Unsubscribe: ${link}`) && m.text.includes('820 North Coliseum Boulevard')
      && m.text.includes(REASON)
      && new TextEncoder().encode(m.html).length < 90 * 1024
      && JSON.stringify(m.tags) === JSON.stringify([{ name: 'campaign', value: uid }, { name: 'send', value: String(cid) }])
      && m.apiKey === MKT && m.path === '/emails/batch';
    if (okOne) good++;
  }
  eq(good, 120, 'C3 🛑 every email: its own List-Unsubscribe (+ One-Click Post), the visible link, the postal address, the reason line, a text part, under 90 KB, tags campaign/send, from SIGNUP_FROM, the marketing key');
  ok(/>Unsubscribe<\/a>/.test(mails[0].html), 'C3   the visible link says Unsubscribe');
  ok(mails[0].html.includes('New finds this week') && /display:none/.test(mails[0].html), 'C3   the preheader is there, hidden');
  ok(!/<script|onerror|onload/i.test(mails[0].html), 'C3   no script in the email');
  const batchCalls = calls.filter(c => c.path === '/emails/batch');
  eq(batchCalls.map(c => c.key), [`camp-${uid}-1`, `camp-${uid}-1`, `camp-${uid}-101`], 'C2   keys camp-<uid>-<first rank>: batch 1 dropped, then sent again under its key; then batch 101');
  eq(campaignRow(db, id).status, 'sent', 'C3   finished: sent');
  const tj = JSON.parse(campaignRow(db, id).totals_json);
  eq([tj.audience, tj.sent, tj.skipped], [122, 120, 2], 'C3   totals_json written at the finish');
});

// ── C2 + C8: never twice, rate and quota, 422, pacing ──────────────────────────────────────────────────────────
await section('C2 C8 delivery', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 1150; i++) addContact(db, `m${i}@example.com`);
  const { id } = await ready(env);
  const uid = uidOf(db, id);
  deliveries.length = 0; calls.length = 0;
  // A dropped connection AFTER Resend took the batch (the worker died between the claim and the reply).
  plan = ['throw-after'];
  await tick(env);
  eq(calls.length, 1, 'C2   the dropped reply ends the tick (the next minute retries)');
  eq(countBy(sendRows(db, id).map(r => r.status)), { queued: 1050, sending: 100 }, 'C2   the batch stays claimed, nothing more claimed');
  eq(campaignMail(uid).length, 100, '…and Resend has those 100');
  await tick(env, '2026-12-16T15:01:00Z');
  ok(calls[1].key === `camp-${uid}-1` && calls[1].replayed, 'C2 🛑 the next tick sends that batch again under the same key, and Resend collapses it');
  eq(calls.length, 11, 'C8   then a full tick: 10 calls (the retry and 9 more batches)');
  const gaps = calls.slice(1).map((c, i, a) => (i ? c.at - a[i - 1].at : null)).filter(x => x !== null);
  ok(Math.min(...gaps) >= 110, `C8   the calls are at least 110 ms apart (smallest gap ${Math.min(...gaps).toFixed(0)} ms)`);
  const tickCalls = calls.slice(1);
  ok(tickCalls.length < 10 || tickCalls[9].at - tickCalls[0].at > 1000, 'C8   at most 9 calls in any one second');
  // A rate 429 (refused: nothing taken) goes again next minute, re-checked, under a NEW key; a 5xx after it (maybe taken)
  // goes again under that same key.
  plan = ['rate429'];
  await tick(env, '2026-12-16T15:02:00Z');
  const k429 = calls.at(-1).key;
  eq([calls.at(-1).status, campaignRow(db, id).status], [429, 'sending'], 'C8   a rate 429: the tick stops, still sending');
  plan = ['5xx'];
  await tick(env, '2026-12-16T15:03:00Z');
  eq([calls.at(-1).key, calls.at(-1).status], [`${k429}-r1`, 500], 'C8   next minute: re-checked, under a new key -r1 (the 429 took nothing)');
  await tick(env, '2026-12-16T15:04:00Z');
  eq(calls.filter(c => c.key === `${k429}-r1`).map(c => c.status), [500, 200], 'C2   after the 5xx, the same -r1 key (and payload) again');
  eq(campaignRow(db, id).status, 'sent', 'C2   then all sent');
  const all = campaignMail(uid);
  const per = countBy(all.map(m => m.to[0]));
  eq([all.length, Object.keys(per).length, Math.max(...Object.values(per))], [1150, 1150, 1], 'C2 🛑 1,150 contacts, 1,150 emails, nobody twice');
  ok(!calls.some(c => c.status === 409), 'C2   no key was ever reused for another payload');
  eq(sendRows(db, id).filter(r => !/^re-\d+$/.test(r.resend_id || '')).length, 0, 'C2   every row has its Resend id, mapped back in order');
  const sample = sendRows(db, id)[5];
  eq(all.find(m => m.to[0] === db.prepare('SELECT email FROM marketing_contacts WHERE id = ?').get(sample.contact_id).email) ? 1 : 0, 1, 'C2   (spot check: row 6\'s address got mail)');
});

await section('C2 two ticks at once', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 450; i++) addContact(db, `d${i}@example.com`);
  const { id } = await ready(env);
  const uid = uidOf(db, id);
  deliveries.length = 0; calls.length = 0;
  await Promise.all([tick(env), tick(env)]);
  await tick(env, '2026-12-16T15:01:00Z');
  const per = countBy(campaignMail(uid).map(m => m.to[0]));
  eq([Object.keys(per).length, Math.max(...Object.values(per)), campaignRow(db, id).status], [450, 1, 'sent'], 'C2 🛑 the cron firing twice at once: everyone once');
  eq(calls.filter(c => c.status === 409).length, 0, 'C2   no 409 from a key reused with another payload');
});

await section('C8 quota, 422, refused', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 205; i++) addContact(db, `q${i}@example.com`);
  const { id } = await ready(env);
  const uid = uidOf(db, id);
  deliveries.length = 0; calls.length = 0;
  plan = ['ok', 'quota429'];
  await tick(env);
  const c = campaignRow(db, id);
  eq([c.status, c.paused_reason], ['paused', 'QUOTA'], 'C8 🛑 a quota 429: the campaign pauses (QUOTA)');
  const alert = deliveries.filter(d => d.apiKey === MAIN && /paused: Resend quota/.test(d.subject));
  eq(alert.map(a => a.to[0]), [SU_EMAIL], 'C8   and the superusers get an email');
  await tick(env, '2026-12-16T15:01:00Z');
  eq(mk().length, 2, 'C7   paused: the cron sends nothing more');
  eq((await call(env, 'marketing-campaign-resume', { body: { id } })).body?.status, 'sending', 'C7   Resume is a person\'s choice');
  await tick(env, '2026-12-16T15:02:00Z');
  eq(mk()[2].key, `camp-${uid}-101-r1`, 'C8   after Resume the refused batch goes again, re-checked, under a new key');
  eq(campaignMail(uid).length, 205, 'C8   all 205 sent');
  eq(campaignRow(db, id).status, 'sent', 'C8   finished');

  // 422: one bad address. The batch goes one by one; only that one fails.
  const two = setup();
  for (let i = 1; i <= 6; i++) addContact(two.db, `r${i}@example.com`);
  refuse.add('r3@example.com');
  const c2 = await ready(two.env);
  deliveries.length = 0; calls.length = 0;
  await tick(two.env);
  const uid2 = uidOf(two.db, c2.id);
  eq(mk().map(x => `${x.path} ${x.status}`), ['/emails/batch 422', ...Array(6).fill('/emails 200').map((x, i) => (i === 2 ? '/emails 422' : x))], 'C8   a 422 batch: then each email alone');
  eq(mk().slice(1).map(x => x.key), sendRows(two.db, c2.id).map(r => `camp-${uid2}-1-${r.contact_id}`), 'C2   each with its own key camp-<uid>-<batch>-<contact>');
  const rows = sendRows(two.db, c2.id);
  eq([countBy(rows.map(r => r.status)), rows.find(r => r.status === 'failed').error], [{ failed: 1, sent: 5 }, '422 invalid_parameter'], 'C8   one failed (status and error name only: never Resend\'s message, which quotes the address)');
  eq(campaignMail(uid2).length, 5, 'C8   the other five went');
  // Three refused of three: under the 5-row floor, so they fail and the campaign finishes (section SE pauses at 5).
  const three = setup();
  for (let i = 1; i <= 3; i++) { addContact(three.db, `z${i}@example.com`); refuse.add(`z${i}@example.com`); }
  const c3 = await ready(three.env);
  await tick(three.env);
  eq([campaignRow(three.db, c3.id).status, countBy(sendRows(three.db, c3.id).map(r => r.status))], ['sent', { failed: 3 }], 'C8   3 refused alone (under 5): failed, no pause');
  // A refused key (401/403): pause, never burn through the list.
  const four = setup();
  for (let i = 1; i <= 3; i++) addContact(four.db, `y${i}@example.com`);
  const c4 = await ready(four.env);
  four.env.RESEND_MARKETING_API_KEY = 'xx_revoked';
  await tick(four.env);
  eq([campaignRow(four.db, c4.id).paused_reason, countBy(sendRows(four.db, c4.id).map(r => r.status))], ['RESEND_REFUSED', { sending: 3 }], 'C8 🛑 a refused key: paused, the batch kept for after the fix');
  refuse.clear(); deliveries.length = 0; calls.length = 0;
});

// A person presses Pause while a tick is sending: no new batch is claimed after it.
await section('P pause mid-tick', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 0; i < 350; i++) addContact(db, `mid${i}@example.com`);
  const { id } = await ready(env);
  deliveries.length = 0; calls.length = 0;
  onCall = (rec) => { if (rec.apiKey === MKT) { db.prepare("UPDATE marketing_campaigns SET status = 'paused', paused_reason = 'MANUAL' WHERE id = ?").run(id); onCall = null; } };
  await tick(env);
  onCall = null;
  eq([mk().length, countBy(sendRows(db, id).map(r => r.status))], [1, { queued: 250, sent: 100 }], 'P 🛑 paused during the first call: that batch lands, no other is claimed');
  deliveries.length = 0; calls.length = 0;
});

// ── Stuck for 20 hours ─────────────────────────────────────────────────────────────────────────────────────────
await section('C2 stuck 20 hours', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 150; i++) addContact(db, `s${i}@example.com`);
  const { id } = await ready(env, { ramp: true });
  plan = ['5xx'];
  await tick(env);
  eq(countBy(sendRows(db, id).map(r => r.status)), { queued: 50, sending: 100 }, '    a batch Resend never took stays claimed');
  // The pause below keeps it from being retried, as a quota or a person might.
  await call(env, 'marketing-campaign-pause', { body: { id } });
  at('2026-12-17T15:00:01Z');   // 24 hours on, inside the day's window
  await call(env, 'marketing-campaign-resume', { body: { id } });
  deliveries.length = 0; calls.length = 0;
  await tick(env);
  const rows = sendRows(db, id);
  eq(countBy(rows.map(r => r.status)), { failed: 100, queued: 50 }, 'C2 🛑 20 hours on: marked failed, never retried (its key is near Resend\'s 24 h)');
  ok(!calls.some(c => c.key === `camp-${uidOf(db, id)}-1`), 'C2   no call for that batch');
  ok(deliveries.some(d => d.apiKey === MAIN && /emails stuck/.test(d.subject)), '    the superusers are told');
  eq(rows.find(r => r.status === 'failed').error, 'stuck sending 20 hours', '    recorded why');
  eq([campaignRow(db, id).status, campaignRow(db, id).paused_reason], ['paused', 'SEND_ERRORS'], 'SE  and 100 failed of 100 tried (at least 20, over half): paused SEND_ERRORS before anything else goes');
});

// ── C6: the warm-up ─────────────────────────────────────────────────────────────────────────────────────────────
await section('C6 warm-up', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');   // Wednesday 10:00 Eastern
  const want = [];
  for (let i = 0; i < 420; i++) {
    const engaged = i < 380 ? new Date(Date.UTC(2026, 0, 1) + i * 3600e3).toISOString() : null;
    const consented = new Date(Date.UTC(2024, 0, 1) + i * 864e5).toISOString();
    addContact(db, `w${i}@example.com`, { engaged, consented });
  }
  // Engaged first, latest first; then the never-engaged, latest consent first.
  for (let i = 379; i >= 0; i--) want.push(`w${i}@example.com`);
  for (let i = 419; i >= 380; i--) want.push(`w${i}@example.com`);
  const { id, send } = await ready(env, { ramp: true });
  eq(send.body.audienceNow, { count: 420, firstDay: 150 }, 'C4   the confirm\'s numbers: 420 people, 150 today under the warm-up');
  const uid = uidOf(db, id);
  deliveries.length = 0;
  await tick(env);
  const n0 = logs.length;
  await tick(env, '2026-12-16T15:01:00Z');
  ok(!logs.slice(n0).some(l => /^campaign-sender/.test(l)), 'C6   a tick that only finds the day\'s cap reached logs nothing (most minutes of a warm-up)');
  await tick(env, '2026-12-17T04:59:00Z');   // 23:59 Eastern, still the first day
  let got = campaignMail(uid).map(m => m.to[0]);
  eq(got.length, 150, 'C6 🛑 day 1: 150, however many ticks (one just before midnight Eastern)');
  eq(got, want.slice(0, 150), 'C6   most recently engaged first');
  const st = await call(env, 'marketing-campaign-stats', { query: `&id=${id}` });
  eq(st.body.today, { day: 0, cap: 150, sent: 150, sentAll: 150, window: { from: '10:00', to: '20:00' }, open: false },
    'C6   stats: day 0, cap 150, 150 sent, the window 10:00–20:00 (shut at 23:59)');
  await tick(env, '2026-12-17T05:00:00Z');   // midnight Eastern
  await tick(env, '2026-12-17T14:59:00Z');   // 09:59 Eastern
  eq(campaignMail(uid).length, 150, 'C6 🛑 nothing overnight, nor before the time it started on day 1 (10:00)');
  await tick(env, '2026-12-17T15:00:00Z');   // 10:00 Eastern: day 2 opens at day 1's time of day
  got = campaignMail(uid).map(m => m.to[0]);
  eq(got.length, 420, 'C6   day 2 from 10:00: up to 300 more, so the remaining 270 (all 420)');
  eq(got, want, 'C6   the whole list in engagement order, never-engaged last');
  eq(campaignRow(db, id).status, 'sent', 'C6   finished');
  // The caps by warm-up day, through the ×1.5 tail: the day after one that sent on day k is day k + 1.
  const two = setup();
  for (let i = 0; i < 3; i++) addContact(two.db, `cap${i}@example.com`);
  at('2026-12-16T15:00:00Z');
  const c2 = await ready(two.env, { ramp: true });
  await tick(two.env);
  two.db.prepare("UPDATE marketing_campaigns SET status = 'paused' WHERE id = ?").run(c2.id);
  const caps = [];
  for (let d = 0; d <= 9; d++) {
    two.db.prepare('UPDATE marketing_campaigns SET ramp_day = ?, ramp_date = ? WHERE id = ?').run(Math.max(0, d - 1), d ? '2026-12-15' : null, c2.id);
    caps.push((await call(two.env, 'marketing-campaign-stats', { query: `&id=${c2.id}` })).body.today.cap);
  }
  eq(caps, [150, 300, 500, 800, 1200, 1600, 2000, 3000, 4500, 6750], 'C6   the daily caps: Resend\'s schedule, then ×1.5 a day');
  // Across the spring clock change, a day is an Eastern calendar day.
  at('2027-03-13T15:00:00Z');
  const three = setup();
  for (let i = 0; i < 500; i++) addContact(three.db, `dst${i}@example.com`);
  const c3 = await ready(three.env, { ramp: true });
  await tick(three.env);
  await tick(three.env, '2027-03-14T04:30:00Z');   // 23:30 EST, Saturday
  eq(sendRows(three.db, c3.id).filter(r => r.status === 'sent').length, 150, 'C6   the Saturday before the clocks change: 150');
  await tick(three.env, '2027-03-14T13:59:00Z');   // 09:59 EDT, Sunday (the clocks went forward at 2:00)
  eq(sendRows(three.db, c3.id).filter(r => r.status === 'sent').length, 150, 'C6   the Sunday the clocks change: still shut at 09:59 Eastern');
  await tick(three.env, '2027-03-14T14:00:00Z');   // 10:00 EDT
  eq(sendRows(three.db, c3.id).filter(r => r.status === 'sent').length, 450, 'C6   at 10:00 Eastern (an hour earlier in UTC): the next day\'s 300');
  deliveries.length = 0; calls.length = 0;
});

// ── C5: the webhook ─────────────────────────────────────────────────────────────────────────────────────────────
await section('C5 webhook', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (const e of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) addContact(db, `${e}@example.com`);
  const { id } = await ready(env);
  await tick(env);
  const rid = (email) => { const c = contactRow(db, email); return db.prepare('SELECT resend_id FROM marketing_campaign_sends WHERE campaign_id = ? AND contact_id = ?').get(id, c.id).resend_id; };
  const outcome = (email) => db.prepare('SELECT outcome FROM marketing_campaign_sends WHERE campaign_id = ? AND contact_id = ?').get(id, contactRow(db, email).id).outcome;
  const snap = () => JSON.stringify([db.prepare('SELECT * FROM marketing_contacts ORDER BY id').all(), db.prepare('SELECT * FROM marketing_campaign_sends ORDER BY rank').all()]);

  // The signature.
  const before = snap();
  const b1 = bounce(rid('h1@example.com'));
  eq((await hook(env, b1, { sig: sign('x', Math.floor(NOW / 1000), JSON.stringify(b1), crypto.randomBytes(24)) })).status, 401, 'C5 🛑 signed with another secret: 401');
  eq((await hook(env, b1, { ts: Math.floor(NOW / 1000) - 301 })).status, 401, 'C5 🛑 a timestamp over 5 minutes old: 401');
  eq((await hook(env, b1, { ts: Math.floor(NOW / 1000) + 301 })).status, 401, 'C5 🛑 …or over 5 minutes ahead: 401');
  eq((await hook(env, b1, { omit: 'svix-signature' })).status, 401, 'C5   no signature: 401');
  eq((await hook(env, b1, { omit: 'svix-id' })).status, 401, 'C5   no id: 401');
  const raw = JSON.stringify(b1), ts = Math.floor(NOW / 1000);
  eq((await hook(env, null, { id: 'msg_tamper', raw: raw.replace('Permanent', 'Temporary'), sig: sign('msg_tamper', ts, raw), ts })).status, 401, 'C5 🛑 a body changed after signing: 401');
  eq((await hook(env, null, { id: 'msg_v2', raw, sig: sign('msg_v2', ts, raw).replace('v1,', 'v2,'), ts })).status, 401, 'C5   only v1 signatures count');
  eq(snap(), before, 'C5   none of those changed anything');
  eq(db.prepare('SELECT COUNT(*) n FROM resend_webhook_events').get().n, 0, 'C5   nor recorded an id');
  eq((await hook(env, null, { method: 'GET' })).status, 405, 'C5   GET: 405');
  const noSecret = setup(); delete noSecret.env.RESEND_WEBHOOK_SECRET;
  eq((await hook(noSecret.env, b1)).body?.code, 'NOT_CONFIGURED', 'C5   no RESEND_WEBHOOK_SECRET: 503 NOT_CONFIGURED');

  // A permanent bounce. Two signatures, one stale (Svix sends several while a secret rotates): any v1 match is enough.
  const r1 = await hook(env, b1, { id: 'msg_b1', sig: `v1,${crypto.randomBytes(32).toString('base64')} ${sign('msg_b1', Math.floor(NOW / 1000), JSON.stringify(b1))}` });
  eq([r1.status, contactRow(db, 'h1@example.com').suppressed_reason, outcome('h1@example.com')], [200, 'HARD_BOUNCE', 'bounced'], 'C5 🔑 email.bounced (Permanent): HARD_BOUNCE, the send row bounced');
  ok(contactRow(db, 'h1@example.com').suppressed_at === isoNow(), 'C5   suppressed_at is when');
  const s1 = snap();
  const rep = await hook(env, b1, { id: 'msg_b1' });
  eq([rep.status, rep.body?.duplicate, snap() === s1], [200, true, true], 'C5 🛑 the same svix-id again: 200, nothing changes');
  const tr = await hook(env, bounce(rid('h2@example.com'), 'Temporary'));
  eq([tr.status, contactRow(db, 'h2@example.com').suppressed_reason, outcome('h2@example.com')], [200, null, null], 'C5   a temporary bounce: 200, ignored');
  // A complaint outranks a bounce.
  await hook(env, ev('email.complained', rid('h1@example.com')));
  eq([contactRow(db, 'h1@example.com').suppressed_reason, outcome('h1@example.com')], ['SPAM_COMPLAINT', 'complained'], 'C5 🔑 email.complained: SPAM_COMPLAINT, over the bounce');
  await hook(env, bounce(rid('h1@example.com')));
  eq([contactRow(db, 'h1@example.com').suppressed_reason, outcome('h1@example.com')], ['SPAM_COMPLAINT', 'complained'], 'C5   a bounce after it changes neither');
  await hook(env, ev('email.suppressed', rid('h3@example.com')));
  eq([contactRow(db, 'h3@example.com').suppressed_reason, outcome('h3@example.com')], [null, 'suppressed'], 'C5   email.suppressed: the send row only');
  await hook(env, ev('email.delivered', rid('h4@example.com')));
  eq([contactRow(db, 'h4@example.com').suppressed_reason, outcome('h4@example.com')], [null, 'delivered'], 'C5   email.delivered: the send row only');
  await hook(env, bounce(rid('h4@example.com')));
  await hook(env, ev('email.delivered', rid('h4@example.com')));
  eq(outcome('h4@example.com'), 'bounced', 'C5   a late "delivered" never downgrades a bounce');
  const op = await hook(env, ev('email.opened', rid('h5@example.com')));
  eq([op.status, outcome('h5@example.com')], [200, null], 'C5   an event it doesn\'t need: 200, nothing');
  // Never subscribes: an opted-out contact who complains stays opted out.
  db.prepare("UPDATE marketing_contacts SET unsubscribed_at = '2026-12-16T15:00:00.000Z' WHERE email = 'h5@example.com'").run();
  await hook(env, ev('email.complained', rid('h5@example.com')));
  const h5 = contactRow(db, 'h5@example.com');
  eq([h5.unsubscribed_at, h5.suppressed_reason], ['2026-12-16T15:00:00.000Z', 'SPAM_COMPLAINT'], 'C5 🛑 it only ever suppresses: never clears an opt-out');
  // By tags, when the id isn't recorded (the webhook beat the write).
  db.prepare('UPDATE marketing_campaign_sends SET resend_id = NULL WHERE contact_id = ?').run(contactRow(db, 'h6@example.com').id);
  await hook(env, bounce('re-unknown', 'Permanent', { tags: { campaign: uidOf(db, id), send: String(contactRow(db, 'h6@example.com').id) } }));
  eq([contactRow(db, 'h6@example.com').suppressed_reason, outcome('h6@example.com')], ['HARD_BOUNCE', 'bounced'], 'C5   matched by its tags when the id isn\'t there yet');
  // Not ours (a Hub login email, say): nothing.
  const s2 = snap();
  const other = await hook(env, bounce('re-login-mail', 'Permanent', { to: ['h3@example.com'] }));
  eq([other.status, snap() === s2], [200, true], 'C5 🛑 a bounce of mail that is neither a campaign nor a signup email: 200, nothing suppressed');
  // A signup email (Phase 2), matched by its Resend id, suppressed by its `to`.
  addContact(db, 'welcomed@example.com', { source: 'website' });
  db.prepare(`INSERT INTO marketing_signups (email, email_key, consent_text, form_version, token_hash, created_at, expires_at, confirmed_at, confirm_email_id, welcome_email_id)
    VALUES ('welcomed@example.com', 'welcomed@example.com', 'x', 'deals-2026-12-15', 'th-1', '2026-12-15T00:00:00Z', '2026-12-17T00:00:00Z', '2026-12-15T00:01:00Z', 're-confirm-1', 're-welcome-1')`).run();
  await hook(env, bounce('re-welcome-1', 'Permanent', { to: ['welcomed@example.com'] }));
  eq(contactRow(db, 'welcomed@example.com').suppressed_reason, 'HARD_BOUNCE', 'C5   a welcome email\'s bounce: suppressed by its address');
  eq(db.prepare('SELECT COUNT(*) n FROM resend_webhook_events').get().n > 10, true, 'C5   each handled id is recorded');
  ok(!responses.slice(-30).some(t => /example\.com/.test(t)), 'C5   no answer names an address');
});

// ── C7: auto-pause ──────────────────────────────────────────────────────────────────────────────────────────────
await section('C7 auto-pause', async () => {
  // Day 1 (10:00 Eastern) sends 150 and is capped, so later ticks that day send nothing: the judge is all that acts.
  const run = async (kind, n) => {
    const { db, env } = setup();
    at('2026-12-16T15:00:00Z');
    for (let i = 0; i < 600; i++) addContact(db, `a${kind}${i}@example.com`);
    const { id } = await ready(env, { ramp: true });
    await tick(env);   // day 1: 150 sent
    const sent = db.prepare("SELECT resend_id FROM marketing_campaign_sends WHERE campaign_id = ? AND status = 'sent' ORDER BY rank").all(id);
    at('2026-12-16T15:30:00Z');
    for (let i = 0; i < n; i++) await hook(env, kind === 'b' || kind === 'n' ? bounce(sent[i].resend_id) : ev('email.complained', sent[i].resend_id));
    return { db, env, id };
  };
  {
    const { db, env, id } = await run('b', 10);
    deliveries.length = 0;
    await tick(env, '2026-12-16T16:59:59Z');   // the sends are 1 h 59 m old
    eq(campaignRow(db, id).status, 'sending', 'C7   10 bounces on sends under 2 h old: not yet judged, still sending');
    await tick(env, '2026-12-16T17:00:00Z');   // 2 h old
    eq([campaignRow(db, id).status, campaignRow(db, id).paused_reason], ['paused', 'AUTO_BOUNCES'], 'C7 🛑 10 hard bounces of 150 (6.7%) on sends 2 h old: paused (not a day later)');
    const a = deliveries.filter(d => d.apiKey === MAIN && /paused for bounces/.test(d.subject));
    eq([a.length, a[0]?.to[0], /10 hard bounces/.test(a[0]?.text || '')], [1, SU_EMAIL, true], 'C7   the superusers get an email saying why');
    await tick(env, '2026-12-17T15:00:00Z');
    eq(sendRows(db, id).filter(r => r.status === 'sent').length, 150, 'C7   paused: day 2 sends nothing');
    await call(env, 'marketing-campaign-resume', { body: { id } });
    await tick(env, '2026-12-17T15:01:00Z');
    eq([campaignRow(db, id).status, sendRows(db, id).filter(r => r.status === 'sent').length], ['sending', 450], 'C7   after a person resumes, the same bounces don\'t pause it again (day 2: 300 more)');
  }
  {
    const { db, env, id } = await run('n', 9);
    await tick(env, '2026-12-16T17:00:00Z');
    eq(campaignRow(db, id).status, 'sending', 'C7   9 bounces (under 10): not paused');
  }
  {
    const { db, env, id } = await run('c', 3);
    await tick(env, '2026-12-16T17:00:00Z');
    eq(campaignRow(db, id).paused_reason, 'AUTO_COMPLAINTS', 'C7 🛑 3 complaints (2%): paused AUTO_COMPLAINTS');
  }
  {
    const { db, env, id } = await run('d', 2);
    await tick(env, '2026-12-16T17:00:00Z');
    eq(campaignRow(db, id).status, 'sending', 'C7   2 complaints: not paused');
  }
  // Bounces at 10 but under 2%: not paused (both conditions are needed).
  {
    const { db, env } = setup();
    at('2026-12-16T15:00:00Z');
    for (let i = 0; i < 1100; i++) addContact(db, `big${i}@example.com`);
    const { id } = await ready(env);
    await tick(env);   // 1,000 sent, 100 left
    const sent = db.prepare("SELECT resend_id FROM marketing_campaign_sends WHERE campaign_id = ? AND status = 'sent' ORDER BY rank").all(id);
    for (let i = 0; i < 12; i++) await hook(env, bounce(sent[i].resend_id));
    await tick(env, '2026-12-16T17:00:01Z');
    eq(campaignRow(db, id).status, 'sent', 'C7   12 bounces of 1,000 (1.2%): not paused, it finishes');
  }
  deliveries.length = 0; calls.length = 0;
});

// ── Pause, resume, cancel ─────────────────────────────────────────────────────────────────────────────────────
await section('P pause and cancel', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 0; i < 300; i++) addContact(db, `p${i}@example.com`);
  const { id } = await ready(env, { ramp: true });
  await tick(env);
  eq((await call(env, 'marketing-campaign-pause', { body: { id } })).body?.status, 'paused', 'P   Pause');
  eq((await call(env, 'marketing-campaign-pause', { body: { id } })).status, 409, 'P   Pause twice: 409');
  await tick(env, '2026-12-17T15:00:00Z');
  eq(sendRows(db, id).filter(r => r.status === 'sent').length, 150, 'P   paused: nothing sent the next day');
  eq((await call(env, 'marketing-campaign-delete', { body: { id } })).status, 409, 'P   a started campaign can\'t be deleted');
  const cx = await call(env, 'marketing-campaign-cancel', { body: { id } });
  eq([cx.status, cx.body?.status, cx.body?.stats?.cancelled, cx.body?.stats?.sent], [200, 'cancelled', 150, 150], 'P   Cancel: the 150 not sent are cancelled');
  await tick(env, '2026-12-17T15:01:00Z');
  eq(sendRows(db, id).filter(r => r.status === 'sent').length, 150, 'P 🛑 cancelled: nothing more, ever');
  ok(campaignRow(db, id).finished_at && JSON.parse(campaignRow(db, id).totals_json).cancelled === 150, 'P   finished_at and totals_json kept');
  const list = await call(env, 'marketing-campaigns');
  const row = list.body.campaigns.find(c => c.id === id);
  eq([row.status, row.stats.sent, row.stats.cancelled, 'blocks' in row], ['cancelled', 150, 150, false], 'P   the list: status and counts, no content');
});

// ── §5.1: audience "reached", only contacts an earlier campaign was sent to ──────────────────────────────────────
await section('R reached', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (const e of ['ra@example.com', 'rb@example.com']) addContact(db, e);
  await ready(env, { name: 'First' });
  await tick(env);
  addContact(db, 'rc-new@example.com');
  db.prepare("UPDATE marketing_contacts SET unsubscribed_at = ? WHERE email = 'rb@example.com'").run('2026-12-16T16:00:00.000Z');
  const { id, send } = await ready(env, { name: 'Weekly', audience: 'reached' });
  eq(send.body.audienceNow.count, 1, 'R   the confirm counts only the reached and still mailable (1)');
  deliveries.length = 0;
  await tick(env, '2026-12-16T15:05:00Z');
  eq(campaignMail(uidOf(db, id)).map(m => m.to[0]), ['ra@example.com'], 'R 🔑 "reached": only a contact an earlier campaign went to (not the new one, not the opted-out one)');
  deliveries.length = 0; calls.length = 0;
});

// ── C10: staging mails only test inboxes ─────────────────────────────────────────────────────────────────────────
await section('C10 staging', async () => {
  const contacts = ['delivered+1@resend.dev', 'bounced@resend.dev', 'ours@example.com', 'stranger@example.com', 'someone@resend.dev.example.com'];
  const both = {};
  for (const shape of ['staging', 'production']) {
    const { db, env } = setup(shape === 'staging' ? { staging: true, allowlist: 'Ours@Example.com, nobody@example.com' } : {});
    at('2026-12-16T15:00:00Z');
    for (const c of contacts) addContact(db, c);
    const { id, send } = await ready(env);
    deliveries.length = 0;
    await tick(env);
    both[shape] = { got: campaignMail(uidOf(db, id)).map(m => m.to[0]).sort(), audience: send.body.audienceNow.count,
      skipped: sendRows(db, id).filter(r => r.status === 'skipped').map(r => r.error) };
  }
  eq(both.staging.got, ['bounced@resend.dev', 'delivered+1@resend.dev', 'ours@example.com'], 'C10 🛑 staging (APP_ORIGIN set): only @resend.dev and the allowlist');
  eq(both.staging.skipped, ['staging guard', 'staging guard'], 'C10   the rest skipped, and why');
  eq(both.staging.audience, 3, 'C10   the confirm\'s count on staging is what staging would send');
  eq(both.production.got.length, 5, 'C10   production (no APP_ORIGIN): all five');
  deliveries.length = 0; calls.length = 0;
});

// ── E (§8): engagement ──────────────────────────────────────────────────────────────────────────────────────────
const LZD = (stores) => JSON.stringify({ loyalzoo: Object.fromEntries(Object.entries(stores).map(([k, lp]) => [k, { id: 'C1', consent: true, memberSince: '2025-01-01T00:00:00.000Z', lastPurchase: lp, visits: 1, status: 'active', asOf: '2026-12-01T00:00:00.000Z' }])) });
await section('E engagement', async () => {
  const { db, env } = setup();
  addContact(db, 'lz-two@example.com', { source: 'loyalzoo', detail: LZD({ BL1: '2026-03-01T15:00:00.000Z', BL4: '2026-06-01T15:00:00.000Z' }) });
  addContact(db, 'lz-later@example.com', { source: 'loyalzoo', detail: LZD({ BL1: '2026-03-01T15:00:00.000Z' }), engaged: '2026-09-01T00:00:00.000Z' });
  addContact(db, 'lz-none@example.com', { source: 'loyalzoo', detail: LZD({ BL1: null }) });
  addContact(db, 'klaviyo-json@example.com', { detail: JSON.stringify({ method: 'KLAVIYO_FORM' }) });
  addContact(db, 'plain-text@example.com', { detail: 'not json at all' });
  addContact(db, 'ticket@example.com', { source: 'bin_tickets' });
  const before = JSON.stringify(db.prepare('SELECT * FROM marketing_contacts ORDER BY id').all());
  const dry = await call(env, 'marketing-engagement-backfill', { body: { apply: false } });
  eq([dry.status, dry.body?.counts], [200, { withLoyalzoo: 3, wouldMove: 1, alreadyLater: 1, noPurchase: 1 }], 'E   the backfill\'s dry run: counts only');
  eq([dry.body?.dryRun, JSON.stringify(db.prepare('SELECT * FROM marketing_contacts ORDER BY id').all()) === before], [true, true], 'E   …and writes nothing');
  eq((await call(env, 'marketing-engagement-backfill', { body: {} })).status, 400, 'E   apply must be said');
  const ap = await call(env, 'marketing-engagement-backfill', { body: { apply: true } });
  eq([ap.body?.updated, contactRow(db, 'lz-two@example.com').last_engaged_at, contactRow(db, 'lz-later@example.com').last_engaged_at],
    [1, '2026-06-01T15:00:00.000Z', '2026-09-01T00:00:00.000Z'], 'E 🔑 apply: the latest Last purchase across stores; a later date already there stays');
  eq((await call(env, 'marketing-engagement-backfill', { body: { apply: true } })).body?.updated, 0, 'E   again: 0');
  ok(logs.some(l => /^\{"engagement_backfill":\{"updated":1,/.test(l)) && !logs.some(l => /engagement_backfill/.test(l) && /@/.test(l)), 'E   its log line holds counts only');

  // The Loyalzoo import keeps it up to date once the column exists.
  const LZROW = (over) => ({ id: 'C9', firstName: 'Pat', lastName: 'Example', email: 'lz-new@example.com', phone: '', consent: 'true',
    memberSince: '2025-06-01 10:00:00', lastPurchase: '2026-11-01 12:00:00', visits: '3', status: 'active', dup: '', ...over });
  used.add('lz-new@example.com');
  const lzBody = (rows, sha, over = {}) => ({ source: 'loyalzoo', store: 'BL1', asOf: rows.map(r => r.lastPurchase).sort().pop(), fileSha256: sha, chunkIndex: 0, chunkCount: 1, rows, totals: { x: 1 }, ...over });
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
  eq((await call(env, 'marketing-import', { body: lzBody([LZROW()], sha('lz-1')) })).status, 200, 'E   a Loyalzoo import');
  eq(contactRow(db, 'lz-new@example.com').last_engaged_at, '2026-11-01T17:00:00.000Z', 'E 🔑 a new Loyalzoo contact: last_engaged_at = its Last purchase (Eastern → UTC)');
  await call(env, 'marketing-import', { body: lzBody([LZROW({ lastPurchase: '2026-12-01 09:00:00' })], sha('lz-2')) });
  eq(contactRow(db, 'lz-new@example.com').last_engaged_at, '2026-12-01T14:00:00.000Z', 'E   a later file\'s later purchase moves it later');
  await call(env, 'marketing-import', { body: lzBody([LZROW({ lastPurchase: '2026-02-01 09:00:00' })], sha('lz-3'), { store: 'BL4' }) });
  eq(contactRow(db, 'lz-new@example.com').last_engaged_at, '2026-12-01T14:00:00.000Z', 'E   another store\'s older purchase never moves it back');
  // …and before migration-114, the Loyalzoo import is exactly as it was.
  const old = setup({ m114: false });
  eq((await call(old.env, 'marketing-import', { body: lzBody([LZROW({ email: 'lz-old@example.com' })], sha('lz-old')) })).status, 200, 'E   before migration-114 the Loyalzoo import still works');
  used.add('lz-old@example.com');
  eq(Object.keys(old.db.prepare('SELECT * FROM marketing_contacts WHERE email = ?').get('lz-old@example.com')).includes('last_engaged_at'), false, 'E   (and there is no column to write)');

  // The engagement file.
  const FILE = sha('synthetic-engagement-file');
  const eb = (rows, over = {}) => ({ source: 'engagement', fileSha256: FILE, chunkIndex: 0, chunkCount: 1, rows, ...over });
  addContact(db, 'eng-a@example.com'); addContact(db, 'eng-b@example.com', { engaged: '2026-10-01T00:00:00.000Z' });
  const rows = [{ email: 'eng-a@example.com', lastEngaged: '2026-05-01T10:00:00Z' }, { email: 'ENG-B@example.com ', lastEngaged: '2026-04-01T10:00:00.000Z' },
    { email: 'eng-a@example.com', lastEngaged: '2026-07-01T10:00:00Z' }, { email: 'stranger@example.com', lastEngaged: '2026-05-01T10:00:00Z' },
    { email: 'eng-b@example.com', lastEngaged: '' }, { email: '', lastEngaged: '2026-05-01T10:00:00Z' }, { email: 'not-an-address', lastEngaged: '2026-05-01T10:00:00Z' }];
  for (const r of rows) if (/@/.test(r.email)) used.add(r.email.trim().toLowerCase());
  const pv = await call(env, 'marketing-import-preview', { body: eb(rows) });
  eq([pv.status, pv.body?.counts], [200, { updated: 1, unchanged: 1, notFound: 1, skippedNoDate: 1, skippedNoEmail: 1, skippedBadEmail: 1, mergedDuplicates: 1 }],
    'E   the engagement file\'s dry run: counts (a duplicate keeps its latest date)');
  eq(contactRow(db, 'eng-a@example.com').last_engaged_at, null, 'E   the dry run writes nothing');
  const im = await call(env, 'marketing-import', { body: eb(rows, { totals: pv.body.counts }) });
  eq([im.status, im.body?.counts?.updated, im.body?.counts?.unchanged, im.body?.counts?.notFound], [200, 1, 1, 1], 'E   the import: the same counts');
  eq([contactRow(db, 'eng-a@example.com').last_engaged_at, contactRow(db, 'eng-b@example.com').last_engaged_at], ['2026-07-01T10:00:00.000Z', '2026-10-01T00:00:00.000Z'],
    'E 🔑 only ever later: eng-a moved to its latest, eng-b\'s later date kept');
  ok(im.status === 200 && !contactRow(db, 'stranger@example.com'), 'E 🛑 an address the Hub doesn\'t have is never added (it touches no consent)');
  const audit = db.prepare("SELECT source, finished_at IS NOT NULL AS done FROM marketing_imports WHERE file_sha256 = ?").get(FILE);
  eq([audit?.source, audit?.done], ['engagement', 1], 'E   one audit row, source engagement, finished');
  const again = await call(env, 'marketing-import', { body: eb(rows, { totals: pv.body.counts }) });
  eq(again.body?.counts?.updated, 0, 'E   replayed: 0 updated');
  const badRows = [{ email: 'eng-a@example.com', lastEngaged: '2026-05-01 10:00:00' }, { email: 'eng-a@example.com', lastEngaged: 'eng-a@example.com' },
    { email: 'eng-b@example.com', lastEngaged: '2099-01-01T00:00:00Z' }];
  const pu = await call(env, 'marketing-import-preview', { body: eb(badRows) });
  eq(pu.body?.unknown?.map(u => u.value).sort(), ['(not shown: in the future)', '(not shown: not a date)', '2026-05-01 10:00:00'], 'E 🛑 unknown values are listed, never an address');
  eq((await call(env, 'marketing-import', { body: eb(badRows, { totals: {} }) })).body?.code, 'UNKNOWN_VALUES', 'E   and the import refuses that chunk whole');
  const xf = await call(env, 'marketing-import-preview', { body: eb([{ email: 'x@example.com', lastEngaged: '', extra: 1 }]) });
  eq([xf.status, /rows\[0\]: Unsupported field: extra/.test(xf.body?.error || '')], [400, true], 'E   a row with another field: 400');
  const xs = await call(env, 'marketing-import-preview', { body: eb([], { store: 'BL1' }) });
  eq([xs.status, xs.body?.error], [400, 'store and asOf go only with a Loyalzoo file'], 'E   store goes only with Loyalzoo');
  const e114 = await call(old.env, 'marketing-import-preview', { body: eb(rows) });
  eq([e114.status, e114.body?.code], [503, 'NOT_MIGRATED'], 'E   the engagement file before migration-114: 503 NOT_MIGRATED');
  const ka = await call(env, 'marketing-import-preview', { body: { source: 'klaviyo', fileSha256: sha('k'), chunkIndex: 0, chunkCount: 1, rows: [] } });
  eq(ka.status, 200, 'E   a Klaviyo body is unchanged');
});

// ── Q: the purge, and the queries' plans ───────────────────────────────────────────────────────────────────────
await section('Q purge and plans', async () => {
  const { db, env } = setup();
  at('2026-06-01T15:00:00Z');
  for (let i = 0; i < 30; i++) addContact(db, `old${i}@example.com`);
  const { id: oldId } = await ready(env);
  await tick(env);
  const { id: newId } = await ready(env, { name: 'Newer' });
  at('2026-06-03T15:00:00Z');
  await tick(env);
  db.prepare('INSERT INTO resend_webhook_events (svix_id, type, received_at) VALUES (?, ?, ?), (?, ?, ?)')
    .run('msg_old', 'email.delivered', '2026-10-01T00:00:00.000Z', 'msg_new', 'email.delivered', '2026-11-20T00:00:00.000Z');
  const statsBefore = (await call(env, 'marketing-campaign-stats', { query: `&id=${oldId}` })).body.stats;
  at('2026-11-29T15:00:00Z');   // 181 days after the first finished, 179 after the second
  await tick(env, null, '30 10 * * *');
  eq([sendRows(db, oldId).length, sendRows(db, newId).length], [0, 30], 'Q   send rows purged 180 days after the end, not before');
  eq((await call(env, 'marketing-campaign-stats', { query: `&id=${oldId}` })).body.stats, statsBefore, 'Q   the counts outlive them (totals_json)');
  eq(db.prepare('SELECT svix_id FROM resend_webhook_events WHERE svix_id LIKE ? ORDER BY svix_id').all('msg_%').map(r => r.svix_id), ['msg_new'], 'Q   webhook ids after 30 days');
  await tick(env, null, '55 3 * * *');
  ok(logs.some(l => /^campaign-purge: \{"campaignsPurged":0/.test(l)), 'Q   the nightly 55 3 run purges too (repeat-safe)');

  // No nested full scan in the sender's and the webhook's reads.
  const { db: pdb, env: penv } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 0; i < 20; i++) addContact(pdb, `plan${i}@example.com`);
  const seen = recordStatements(penv);
  const { id } = await ready(penv);
  await tick(penv);
  const rid = pdb.prepare('SELECT resend_id FROM marketing_campaign_sends WHERE campaign_id = ? LIMIT 1').get(id).resend_id;
  await hook(penv, bounce(rid));
  await call(penv, 'marketing-campaigns');
  eq(nestedScans(pdb, seen.filter(s => /marketing_campaign|resend_webhook|last_engaged/.test(s))), [], 'Q   no nested full scan in the campaign reads');
  const qp = pdb.prepare("EXPLAIN QUERY PLAN SELECT MIN(rank) AS r FROM marketing_campaign_sends WHERE campaign_id = 1 AND status = 'queued'").all().map(r => r.detail).join(' | ');
  ok(/idx_mcs_queue/.test(qp), `Q   the queue's head is read from idx_mcs_queue (${qp})`);
  const rp = pdb.prepare('EXPLAIN QUERY PLAN SELECT campaign_id, contact_id FROM marketing_campaign_sends WHERE resend_id = ? LIMIT 1').all('x').map(r => r.detail).join(' | ');
  ok(/idx_mcs_resend/.test(rp), `Q   the webhook finds its row by idx_mcs_resend (${rp})`);
});

// ── M: migration-114 ──────────────────────────────────────────────────────────────────────────────────────────────
await section('M migration-114', async () => {
  const body = M114.replace(/--[^\n]*/g, '');
  ok(M114.length > 0 && !/\bDROP\b|\bUPDATE\b|\bDELETE\b|REFERENCES/i.test(body), 'M   additive only: no DROP, UPDATE, DELETE or foreign key');
  const stmts = body.split(';').map(x => x.trim()).filter(Boolean);
  eq([(body.match(/ALTER TABLE/gi) || []).length, /^ALTER TABLE marketing_contacts ADD COLUMN last_engaged_at/i.test(stmts.at(-1))], [1, true], 'M   one ALTER, the last statement');
  const { db } = setup({ m114: false });
  db.exec(M114);
  let again = null; try { db.exec(M114); } catch (e) { again = e.message; }
  ok(/duplicate column name: last_engaged_at/.test(again || ''), 'M   a second run stops only at the ALTER');
  ok(/expects campaigns = 23, sends = 15, events = 3, lease = 3, engaged = 1, idx = 3/.test(M114), 'M   the header\'s confirm query matches the tables');
  eq([db.prepare("SELECT COUNT(*) n FROM pragma_table_info('marketing_campaigns')").get().n, db.prepare("SELECT COUNT(*) n FROM pragma_table_info('marketing_campaign_sends')").get().n,
    db.prepare("SELECT COUNT(*) n FROM pragma_table_info('marketing_sender_lease')").get().n], [23, 15, 3], 'M   (23, 15 and 3 columns)');
  ok(/created_by\s+TEXT/.test(M114), 'M   created_by is TEXT, as users.id is');
});

// ═════ Review fixes (2026-12-16): each section below failed on the first build ═════
const sentTo = (uid) => campaignMail(uid).map(m => m.to[0]);

// ── SE (decision 1): SEND_ERRORS, counted in D1 per batch and per campaign ──────────────────────────────────────────
await section('SE send errors', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 250; i++) { addContact(db, `se${i}@example.com`); refuse.add(`se${i}@example.com`); }
  const { id } = await ready(env);
  deliveries.length = 0; calls.length = 0;
  await tick(env);
  eq([campaignRow(db, id).status, campaignRow(db, id).paused_reason], ['paused', 'SEND_ERRORS'], 'SE 🛑 250 contacts, every address refused: paused SEND_ERRORS within the first batch');
  eq(mk().map(c => `${c.path} ${c.status}`), ['/emails/batch 422', ...Array(5).fill('/emails 422')], 'SE   one batch call, then the 5th single refusal (5 of 5) pauses it');
  eq(countBy(sendRows(db, id).map(r => r.status)), { failed: 5, queued: 150, sending: 95 }, 'SE   5 failed; the rest of the batch waits, not burned; the queue untouched');
  ok(deliveries.some(d => d.apiKey === MAIN && /paused: send errors/.test(d.subject)), 'SE   the superusers are told');
  await tick(env, '2026-12-16T15:01:00Z');
  eq(mk().length, 6, 'SE   paused: nothing more');
  refuse.clear();
  // Five refused among twenty, spread out: never 80% of a batch's single sends, so it finishes.
  const two = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 20; i++) { addContact(two.db, `sp${i}@example.com`); if (i % 4 === 2) refuse.add(`sp${i}@example.com`); }
  const c2 = await ready(two.env);
  for (const t of ['15:00', '15:01', '15:02']) await tick(two.env, `2026-12-16T${t}:00Z`);
  eq([campaignRow(two.db, c2.id).status, countBy(sendRows(two.db, c2.id).map(r => r.status))], ['sent', { failed: 5, sent: 15 }], 'SE   5 bad addresses spread among 20 (28%): they fail, the rest go, no pause');
  refuse.clear();
  // The campaign rule: at least 20 failed and over half of everything tried. A key Resend already holds for another
  // payload (409 invalid_idempotent_request) fails its whole batch, never re-keyed.
  const three = setup();
  for (let i = 1; i <= 120; i++) addContact(three.db, `cf${i}@example.com`);
  const c3 = await ready(three.env);
  idem.set(`${MKT}|camp-${uidOf(three.db, c3.id)}-1`, { body: 'another payload', resp: {} });
  deliveries.length = 0; calls.length = 0;
  await tick(three.env);
  const r3 = sendRows(three.db, c3.id);
  eq([countBy(r3.map(r => r.status)), r3[0].error], [{ failed: 100, queued: 20 }, '409 invalid_idempotent_request'], 'SE   409 invalid_idempotent_request: that batch fails, never sent under another key');
  eq([campaignRow(three.db, c3.id).status, campaignRow(three.db, c3.id).paused_reason], ['paused', 'SEND_ERRORS'], 'SE 🛑 100 failed of 100 tried: the campaign rule pauses it');
  ok(deliveries.some(d => /a batch was refused/.test(d.subject)) && deliveries.some(d => /paused: send errors/.test(d.subject)), 'SE   both alerts go');
  // 409 concurrent_idempotent_requests: another request with the key is still running, so maybe taken: same key, same payload.
  const four = setup();
  for (let i = 1; i <= 30; i++) addContact(four.db, `cc${i}@example.com`);
  const c4 = await ready(four.env);
  calls.length = 0;
  plan = ['concurrent409'];
  await tick(four.env);
  eq([campaignRow(four.db, c4.id).status, countBy(sendRows(four.db, c4.id).map(r => r.status))], ['sending', { sending: 30 }], 'SE   409 concurrent_idempotent_requests: nothing failed, the batch waits');
  await tick(four.env, '2026-12-16T15:01:00Z');
  const k4 = `camp-${uidOf(four.db, c4.id)}-1`;
  eq([calls.filter(c => c.key === k4).map(c => c.status), campaignRow(four.db, c4.id).status], [[409, 200], 'sent'], 'SE   next minute the same key (unclear: Resend may have it), then sent');
  deliveries.length = 0; calls.length = 0;
});

// ── RC (decision 2): after a clear refusal, a retry is re-checked and goes under a new key ─────────────────────────
await section('RC retry re-check', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 50; i++) addContact(db, `rc${i}@example.com`);
  const { id } = await ready(env);
  const uid = uidOf(db, id);
  deliveries.length = 0; calls.length = 0;
  plan = ['quota429'];
  await tick(env);
  eq([campaignRow(db, id).paused_reason, countBy(sendRows(db, id).map(r => r.status))], ['QUOTA', { sending: 50 }], 'RC   a quota 429: paused, the batch still claimed');
  db.prepare("UPDATE marketing_contacts SET unsubscribed_at = '2026-12-16T16:00:00.000Z' WHERE email = 'rc1@example.com'").run();
  db.prepare("UPDATE marketing_contacts SET suppressed_reason = 'SPAM_COMPLAINT', suppressed_at = '2026-12-16T16:05:00.000Z' WHERE email = 'rc2@example.com'").run();
  at('2026-12-16T20:00:00Z');
  await call(env, 'marketing-campaign-resume', { body: { id } });
  await tick(env, '2026-12-16T20:01:00Z');
  const got = sentTo(uid);
  eq([got.includes('rc1@example.com'), got.includes('rc2@example.com'), got.length], [false, false, 48], 'RC 🛑 one unsubscribed and one complained while it was paused: neither is mailed on Resume');
  eq(sendRows(db, id).filter(r => r.status === 'skipped').map(r => r.error), ['not mailable', 'not mailable'], 'RC   both skipped at the re-check');
  eq(mk().map(c => c.key), [`camp-${uid}-1`, `camp-${uid}-1-r1`], 'RC   the new payload under a new key, camp-<uid>-<batch>-r1');
  // After an UNCLEAR answer (a 5xx): Resend may already have it, so the same payload goes under the same key.
  const two = setup();
  for (let i = 1; i <= 10; i++) addContact(two.db, `ru${i}@example.com`);
  const c2 = await ready(two.env);
  calls.length = 0;
  plan = ['5xx'];
  await tick(two.env);
  two.db.prepare("UPDATE marketing_contacts SET unsubscribed_at = '2026-12-16T15:00:30.000Z' WHERE email = 'ru1@example.com'").run();
  await tick(two.env, '2026-12-16T15:01:00Z');
  const k2 = `camp-${uidOf(two.db, c2.id)}-1`;
  eq([calls.filter(c => c.apiKey === MKT).map(c => `${c.key === k2} ${c.status} ${c.n}`)], [['true 500 10', 'true 200 10']], 'RC   after a 5xx: the same key and the same 10 emails (no re-check: it may already have gone)');
  deliveries.length = 0; calls.length = 0;
});

// ── WT (decision 3): the warm-up's daily window and its days ──────────────────────────────────────────────────────
await section('WT warm-up timing', async () => {
  const { db, env } = setup();
  for (let i = 1; i <= 300; i++) addContact(db, `wt${i}@example.com`);
  at('2026-12-16T11:00:00Z');   // 06:00 Eastern
  const { id } = await ready(env, { ramp: true });
  const uid = uidOf(db, id);
  await tick(env);
  await tick(env, '2026-12-16T13:59:00Z');   // 08:59
  eq([campaignRow(db, id).status, sentTo(uid).length], ['sending', 0], 'WT 🛑 started at 06:00 Eastern: snapshotted, but nothing before 09:00');
  await tick(env, '2026-12-16T14:00:00Z');   // 09:00
  eq(sentTo(uid).length, 150, 'WT   from 09:00, the earliest the window opens: day 1\'s 150');
  const st = (await call(env, 'marketing-campaign-stats', { query: `&id=${id}` })).body.today;
  eq([st.window, st.open], [{ from: '09:00', to: '20:00' }, true], 'WT   its window: 09:00 to 20:00, open now');
  at('2026-12-17T00:59:00Z');   // 19:59
  eq((await call(env, 'marketing-campaign-stats', { query: `&id=${id}` })).body.today.open, true, 'WT   open at 19:59');
  at('2026-12-17T01:00:00Z');   // 20:00
  eq((await call(env, 'marketing-campaign-stats', { query: `&id=${id}` })).body.today.open, false, 'WT 🛑 shut at 20:00');
  // Started in the evening: the time of day is kept to 17:00 at the latest, so the next day's sending starts at 17:00.
  const two = setup();
  for (let i = 1; i <= 200; i++) addContact(two.db, `we${i}@example.com`);
  at('2026-12-17T03:00:00Z');   // 22:00 Eastern, Dec 16
  const c2 = await ready(two.env, { ramp: true });
  await tick(two.env);
  await tick(two.env, '2026-12-17T21:59:00Z');   // 16:59 Eastern, Dec 17
  eq(sentTo(uidOf(two.db, c2.id)).length, 0, 'WT   started at 22:00: nothing that night, nor the next day before 17:00');
  await tick(two.env, '2026-12-17T22:00:00Z');
  eq(sentTo(uidOf(two.db, c2.id)).length, 150, 'WT   at 17:00: day 1\'s 150');
  // A five-day pause: the warm-up resumes at its next step, not five steps on.
  const three = setup();
  for (let i = 1; i <= 3000; i++) addContact(three.db, `wp${i}@example.com`);
  at('2026-12-16T15:00:00Z');
  const c3 = await ready(three.env, { ramp: true });
  await tick(three.env);
  await tick(three.env, '2026-12-17T15:00:00Z');
  const u3 = uidOf(three.db, c3.id);
  eq(sentTo(u3).length, 450, 'WT   days 1 and 2: 150 + 300');
  await call(three.env, 'marketing-campaign-pause', { body: { id: c3.id } });
  at('2026-12-22T15:00:00Z');
  await call(three.env, 'marketing-campaign-resume', { body: { id: c3.id } });
  await tick(three.env, '2026-12-22T15:00:30Z');
  await tick(three.env, '2026-12-22T15:01:30Z');
  eq(sentTo(u3).length, 950, 'WT 🛑 after 5 days paused: the next step (500), not the 1,600+ the calendar would give');
  eq((await call(three.env, 'marketing-campaign-stats', { query: `&id=${c3.id}` })).body.today.day, 2, 'WT   it is warm-up day 3 (index 2)');
  deliveries.length = 0; calls.length = 0;
});

// ── WF (decision 4): no full-list send without the warm-up until one has finished ─────────────────────────────────
const WARMUP_MSG = 'news.bargainlane.com is still new to inboxes: an email to everyone has to use the warm-up (daily caps) until a warm-up email has finished. Turn on the warm-up, or send only to people already reached.';
await section('WF warm-up first', async () => {
  const { db, env } = setup({ warm: false });
  addContact(db, 'wf1@example.com');
  const s1 = await call(env, 'marketing-campaign-save', { body: DRAFT() });
  eq([s1.status, s1.body?.code, s1.body?.error, s1.body?.field], [409, 'WARMUP_FIRST', WARMUP_MSG, 'ramp'], 'WF 🛑 a cold domain: everyone without the ramp is refused at save, 409 WARMUP_FIRST');
  eq(ownCampaigns(db), 0, 'WF   nothing saved');
  const rampy = await call(env, 'marketing-campaign-save', { body: DRAFT({ ramp: true }) });
  eq(rampy.status, 200, 'WF   with the ramp: saves');
  eq((await call(env, 'marketing-campaign-save', { body: DRAFT({ audience: 'reached' }) })).status, 200, 'WF   "reached" without the ramp: saves');
  const edit = await call(env, 'marketing-campaign-save', { body: { id: rampy.body.campaign.id, ...DRAFT() } });
  eq([edit.status, edit.body?.code], [409, 'WARMUP_FIRST'], 'WF   editing the ramp off: refused');
  // A draft from before (saved while the rule didn't hold), tested: Send refuses it too.
  db.prepare(`INSERT INTO marketing_campaigns (uid, name, subject, blocks_json, content_hash, test_sent_hash, audience, ramp, status, created_at, updated_at)
    VALUES ('old-draft', 'Old', 's', ?, 'h1', 'h1', 'all', 0, 'draft', '2026-12-01', '2026-12-01')`).run(JSON.stringify(BLOCKS));
  const oid = db.prepare("SELECT id FROM marketing_campaigns WHERE uid = 'old-draft'").get().id;
  const sd = await call(env, 'marketing-campaign-send', { body: { id: oid, contentHash: 'h1' } });
  eq([sd.status, sd.body?.code, sd.body?.error], [409, 'WARMUP_FIRST', WARMUP_MSG], 'WF 🛑 …and at Send');
  db.prepare("UPDATE marketing_campaigns SET status = 'sent', finished_at = '2026-12-10T00:00:00Z' WHERE id = ?").run(rampy.body.campaign.id);
  eq((await call(env, 'marketing-campaign-send', { body: { id: oid, contentHash: 'h1' } })).status, 200, 'WF   once a warm-up campaign has finished: allowed');
  eq((await call(env, 'marketing-campaign-save', { body: DRAFT() })).status, 200, 'WF   (and at save)');
});

// ── DC (nit): one daily cap for everything, while a warm-up sends ───────────────────────────────────────────────────
await section('DC one daily cap', async () => {
  const { db, env } = setup({ warm: false });
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 400; i++) addContact(db, `dc${i}@example.com`);
  const A = await ready(env, { ramp: true });
  await tick(env);
  const B = await ready(env, { name: 'Weekly', audience: 'reached' });
  await tick(env, '2026-12-16T15:05:00Z');
  const [ua, ub] = [uidOf(db, A.id), uidOf(db, B.id)];
  eq([sentTo(ua).length, sentTo(ub).length], [150, 0], 'DC 🛑 the day\'s 150 is shared: the weekly email to the reached waits');
  eq((await call(env, 'marketing-campaign-stats', { query: `&id=${A.id}` })).body.today.sentAll, 150, 'DC   stats: sentAll counts every campaign\'s sends today');
  await tick(env, '2026-12-17T05:00:00Z');
  eq(sentTo(ub).length, 0, 'DC   and it keeps to the warm-up\'s window: nothing at midnight');
  await tick(env, '2026-12-17T15:00:00Z');
  eq([sentTo(ua).length, sentTo(ub).length], [400, 50], 'DC   day 2\'s 300 between them: the warm-up\'s last 250, then 50 of the weekly');
  deliveries.length = 0; calls.length = 0;
});

// ── LS (nit): one sender at a time ──────────────────────────────────────────────────────────────────────────────
await section('LS lease', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 20; i++) addContact(db, `ls${i}@example.com`);
  const { id } = await ready(env);
  db.prepare("INSERT INTO marketing_sender_lease (id, holder, expires_at) VALUES (1, 'a-tick-that-died', '2026-12-16T15:01:30.000Z')").run();
  calls.length = 0;
  const n0 = logs.length;
  await tick(env);
  await tick(env, '2026-12-16T15:01:00Z');
  eq([mk().length, campaignRow(db, id).status], [0, 'scheduled'], 'LS 🛑 another tick holds the lease: nothing starts or sends');
  ok(!logs.slice(n0).some(l => /^campaign-sender/.test(l)), 'LS   quietly');
  await tick(env, '2026-12-16T15:02:00Z');
  eq([campaignRow(db, id).status, db.prepare('SELECT COUNT(*) n FROM marketing_sender_lease').get().n], ['sent', 0], 'LS   once it expires (2 minutes), the next tick sends, and lets go after');
  deliveries.length = 0; calls.length = 0;
});

// ── EX (nit): no EXIF or XMP in a stored email image ──────────────────────────────────────────────────────────
await section('EX image metadata', async () => {
  const { env } = setup();
  const seg = (marker, text) => { const b = Buffer.from(text, 'latin1'); return [0xFF, marker, (b.length + 2) >> 8, (b.length + 2) & 255, ...b]; };
  const sof = [...JPEG(640, 480)].slice(20, -2);   // the SOF segment of the helper's JPEG
  const scan = [0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00, 0x12, 0x34, 0x56, 0xFF, 0xD9];
  const jpeg = Uint8Array.from([0xFF, 0xD8, ...seg(0xE0, 'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00'),
    ...seg(0xE1, 'Exif\x00\x00MM\x00*GPSLatitude 41.0793N GPSLongitude 85.1394W'),
    ...seg(0xE1, 'http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta>GPS 41.07</x:xmpmeta>'),
    ...seg(0xED, 'Photoshop 3.0\x008BIM IPTC by-line'), ...sof, ...scan]);
  const up = await upload(env, jpeg, 'image/jpeg');
  eq([up.status, up.body?.width, up.body?.height], [200, 640, 480], 'EX   a JPEG with EXIF, XMP and IPTC: stored, its size still read');
  const key = `email-img/${up.body.url.split('/').pop()}`;
  const stored = Buffer.from(env.MEDIA._store.get(key).bytes);
  ok(!/Exif|GPS|xmpmeta|Photoshop|8BIM/.test(stored.toString('latin1')), 'EX 🛑 the stored file has no EXIF, GPS, XMP or IPTC bytes');
  ok(stored.includes(Buffer.from('JFIF')) && stored.subarray(-15).equals(Buffer.from(scan)) && stored[0] === 0xFF && stored[1] === 0xD8, 'EX   everything else is kept byte for byte (JFIF, the frame, the scan)');
  eq(Buffer.from(await (await getPublic(env, new URL(up.body.url).pathname)).arrayBuffer()).equals(stored), true, 'EX   and that is what is served');
  const broken = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE1, 0x40, 0x00, 0x45, 0x78, 0x69, 0x66]);
  eq((await upload(env, broken, 'image/jpeg')).body?.code, 'UNSUPPORTED_TYPE', 'EX   a JPEG whose segments don\'t add up: refused, never stored with its metadata');
});

// ── TK (nit): the unsubscribe token must match the contact's stored hash ───────────────────────────────────────────
await section('TK token check', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 150; i++) addContact(db, `tk${i}@example.com`);
  db.prepare("UPDATE marketing_contacts SET unsubscribe_token_hash = 'stored-under-another-key-' || id WHERE email IN ('tk3@example.com', 'tk120@example.com')").run();
  const { id } = await ready(env);
  deliveries.length = 0;
  await tick(env);
  const got = sentTo(uidOf(db, id));
  eq([got.length, got.includes('tk3@example.com'), got.includes('tk120@example.com')], [148, false, false], 'TK 🛑 a contact whose unsubscribe link wouldn\'t work is not mailed (two, in two batches)');
  eq(sendRows(db, id).filter(r => r.status === 'skipped').map(r => r.error), ['token', 'token'], 'TK   skipped, reason token');
  eq(deliveries.filter(d => d.apiKey === MAIN && /unsubscribe links don't match/.test(d.subject)).length, 1, 'TK   the superusers are told once per campaign');
  deliveries.length = 0; calls.length = 0;
});

// ═════ Second review (2026-12-16): each section below failed on the build before it ═════

// ── UN (A): once a batch is unclear, only a 2xx or a 409 invalid_idempotent_request ends it ─────────────────────────
await section('UN unclear stays unclear', async () => {
  const cases = [['a rate 429', { status: 429, body: { name: 'rate_limit_exceeded' } }, 'sending'],
    ['a quota 429', { status: 429, body: { name: 'daily_quota_exceeded' } }, 'QUOTA'],
    ['a 401', { status: 401, body: { name: 'restricted_api_key' } }, 'RESEND_REFUSED'],
    ['a 422', { status: 422, body: { name: 'invalid_parameter' } }, 'sending']];
  for (const [label, f, after] of cases) {
    const { db, env } = setup();
    at('2026-12-16T15:00:00Z');
    for (let i = 1; i <= 30; i++) addContact(db, `un${cases.findIndex(c => c[0] === label)}-${i}@example.com`);
    const { id } = await ready(env);
    const uid = uidOf(db, id), K = `camp-${uid}-1`;
    calls.length = 0;
    plan = ['throw-after'];
    await tick(env);   // Resend took it, then the connection dropped
    eq([...new Set(db.prepare('SELECT * FROM marketing_campaign_sends WHERE campaign_id = ?').all(id).map(r => `${r.attempt} ${r.send_key}`))], [`unclear ${K}`],
      `UN   ${label}: the batch is unclear, its key stored on the rows`);
    force = [f];
    await tick(env, '2026-12-16T15:01:00Z');   // the replay is answered ${label}
    const c1 = campaignRow(db, id);
    eq([c1.status === 'paused' ? c1.paused_reason : c1.status, db.prepare("SELECT DISTINCT attempt FROM marketing_campaign_sends WHERE campaign_id = ?").all(id).map(r => r.attempt)],
      [after, ['unclear']], `UN   …the replay answered ${label}: ${after === 'sending' ? 'still sending' : `paused ${after}`}, and still unclear`);
    if (c1.status === 'paused') await call(env, 'marketing-campaign-resume', { body: { id } });
    await tick(env, '2026-12-16T15:02:00Z');
    await tick(env, '2026-12-16T15:03:00Z');
    const per = countBy(sentTo(uid));
    eq([Object.keys(per).length, Math.max(...Object.values(per)), [...new Set(mk().map(c => c.key))], campaignRow(db, id).status], [30, 1, [K], 'sent'],
      `UN 🛑 …then ${c1.status === 'paused' ? 'Resume and ' : ''}a replay: everyone mailed exactly once, only ever under the first key`);
    force = []; deliveries.length = 0; calls.length = 0;
  }
});

// ── LK (B): the key lives on the rows, every in-flight mark checks the lease, alerts wait for the lease to go ─────────
await section('LK lease and keys', async () => {
  // Tick A stalls inside its re-check, past its lease; tick B takes over and sends; A wakes.
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 20; i++) addContact(db, `lk${i}@example.com`);
  const { id } = await ready(env);
  const uid = uidOf(db, id);
  const prep = env.DB.prepare.bind(env.DB);
  const tag = (st, sql) => { const b = st.bind; st.bind = (...p) => tag(b(...p), sql); st._sql = sql; return st; };
  env.DB.prepare = (sql) => tag(prep(sql), sql);
  const realBatch = env.DB.batch.bind(env.DB);
  let armed = true, open;
  const gate = new Promise(r => { open = r; });
  env.DB.batch = async (stmts) => { if (armed && stmts.some(x => /error = 'not mailable'/.test(x._sql || ''))) { armed = false; await gate; } return realBatch(stmts); };
  deliveries.length = 0; calls.length = 0;
  const tA = tick(env);   // A claims batch 1 and stalls in its re-check
  await new Promise(r => setTimeout(r, 50));
  plan = ['throw-after'];
  await tick(env, '2026-12-16T15:03:00Z');   // B: A's lease expired at 15:02; B re-checks, sends, Resend takes it, the connection drops
  open(); await tA;                           // A wakes: its in-flight mark needs the lease, which it no longer holds
  await tick(env, '2026-12-16T15:04:00Z');   // C: replays B's batch
  const per = countBy(sentTo(uid));
  eq([Object.keys(per).length, Math.max(...Object.values(per)), mk().map(c => c.key)], [20, 1, [`camp-${uid}-1`, `camp-${uid}-1`]],
    'LK 🛑 a tick that lost its lease mid-prepare sends nothing and changes no key: everyone once (B\'s send, C\'s replay)');
  // An alert that hangs (a slow Hub email) never holds the lease: the next tick sends meanwhile.
  const two = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 1150; i++) addContact(two.db, `lh${i}@example.com`);
  two.db.prepare("UPDATE marketing_contacts SET unsubscribe_token_hash = 'stale' WHERE email = 'lh5@example.com'").run();
  const c2 = await ready(two.env);
  let hold = true, letGo;
  const held = new Promise(r => { letGo = r; });
  const fake = globalThis.fetch;
  // Only A's first alert hangs; B's own alerts go through.
  globalThis.fetch = async (u, o) => { if (hold && String(o.headers.Authorization) === `Bearer ${MAIN}`) { hold = false; await held; } return fake(u, o); };
  try {
    deliveries.length = 0; calls.length = 0;
    const tA2 = tick(two.env);   // A: 10 batches (999 sent, one token skip), then its alert hangs
    await new Promise(r => setTimeout(r, 2500));
    eq(two.db.prepare('SELECT COUNT(*) n FROM marketing_sender_lease').get().n, 0, 'LK   A\'s alert hangs, and A has already let go of the lease');
    await tick(two.env, '2026-12-16T15:01:00Z');   // B sends the rest while A's alert still hangs
    eq(sentTo(uidOf(two.db, c2.id)).length, 1149, 'LK 🛑 …so the next tick sends the rest meanwhile');
    letGo(); await tA2;
    const per2 = countBy(sentTo(uidOf(two.db, c2.id)));
    eq([Object.keys(per2).length, Math.max(...Object.values(per2))], [1149, 1], 'LK   everyone once');
  } finally { globalThis.fetch = fake; hold = false; letGo(); }
  deliveries.length = 0; calls.length = 0;
});

// ── TO (B3): every Resend call has a timeout (resendSend: 15 s, for every caller) ─────────────────────────────────
await section('TO timeouts', async () => {
  const realTimeout = AbortSignal.timeout, asked = [];
  AbortSignal.timeout = (ms) => { asked.push(ms); return realTimeout.call(AbortSignal, 30); };   // 30 ms, to run fast
  try {
    const { db, env } = setup();
    at('2026-12-16T15:00:00Z');
    for (let i = 1; i <= 5; i++) addContact(db, `to${i}@example.com`);
    const s = await call(env, 'marketing-campaign-save', { body: DRAFT() });
    calls.length = 0; asked.length = 0;
    plan = ['hang', 'hang', 'hang'];
    const t = await call(env, 'marketing-campaign-test', { body: { id: s.body.campaign.id } });
    eq([t.status, calls.filter(c => c.noSignal).length, calls.map(c => c.status)], [502, 0, [-3, -3, -3]], 'TO 🛑 resendSend: a hung connection is cut off by its timeout (three tries), never waited on forever');
    ok(asked.length === 3 && asked.every(ms => ms === 15000), `TO   resendSend's timeout is 15 s (${asked.join(', ')})`);
    plan = [];
    await call(env, 'marketing-campaign-test', { body: { id: s.body.campaign.id } });
    const g = await call(env, 'marketing-campaign-get', { query: `&id=${s.body.campaign.id}` });
    await call(env, 'marketing-campaign-send', { body: { id: s.body.campaign.id, contentHash: g.body.campaign.contentHash } });
    calls.length = 0; asked.length = 0;
    plan = ['hang'];
    await tick(env);
    eq([mk().map(c => c.status), mk().filter(c => c.noSignal).length, db.prepare("SELECT DISTINCT attempt FROM marketing_campaign_sends WHERE campaign_id = ?").all(s.body.campaign.id).map(r => r.attempt)],
      [[-3], 0, ['unclear']], 'TO   a campaign batch that hangs: cut off, and counted unclear (same key next time)');
    ok(asked.includes(15000), 'TO   the sender\'s timeout is 15 s too');
  } finally { AbortSignal.timeout = realTimeout; plan = []; }
  deliveries.length = 0; calls.length = 0;
});

// ── WC (C): only a finished warm-up to everyone lifts WARMUP_FIRST ───────────────────────────────────────────────
await section('WC warm-up lock', async () => {
  const { db, env } = setup({ warm: false });
  at('2026-12-16T15:00:00Z');
  addContact(db, 'wc1@example.com');
  const r = await ready(env, { ramp: true, audience: 'reached' });   // nobody reached yet: it finishes having sent nothing
  await tick(env, '2026-12-16T15:00:30Z');
  eq(campaignRow(db, r.id).status, 'sent', 'WC   a ramp campaign to "reached", with nobody in it, finishes');
  const s = await call(env, 'marketing-campaign-save', { body: DRAFT() });
  eq([s.status, s.body?.code], [409, 'WARMUP_FIRST'], 'WC 🛑 …and does not lift the lock: everyone without the ramp is still refused');
  const ok2 = await ready(env, { ramp: true });
  await tick(env, '2026-12-16T15:01:00Z');
  eq([campaignRow(db, ok2.id).status, (await call(env, 'marketing-campaign-save', { body: DRAFT() })).status], ['sent', 200], 'WC   a finished warm-up to everyone does');
  deliveries.length = 0; calls.length = 0;
});

// ── OR (D): upright images. Through the Images binding when bound; without it, a photo turned by EXIF is refused ─────
const exifOrientation = (n, le = false) => {
  const tiff = le ? [0x49, 0x49, 0x2A, 0x00, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, n, 0, 0, 0, 0, 0, 0, 0]
    : [0x4D, 0x4D, 0x00, 0x2A, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, n, 0, 0, 0, 0, 0, 0];
  const payload = [...Buffer.from('Exif\x00\x00', 'latin1'), ...tiff, ...Buffer.from(' GPSLatitude 41.0793N', 'latin1')];
  return [0xFF, 0xE1, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload];
};
const photo = (n, w = 4000, h = 3000, le = false) => Uint8Array.from([0xFF, 0xD8, ...exifOrientation(n, le), ...[...JPEG(w, h)].slice(2)]);
await section('OR orientation', async () => {
  // No binding (the tests' default, and staging without one): the strip, and a photo that relies on its rotation refused.
  const { env } = setup();
  for (const [n, le] of [[6, false], [8, true], [3, false]]) {
    const r = await upload(env, photo(n, 4000, 3000, le), 'image/jpeg');
    eq([r.status, r.body?.code], [415, 'ROTATED'], `OR 🛑 no Images binding: a photo turned by its EXIF (orientation ${n}${le ? ', little-endian' : ''}) is refused, not stored sideways`);
  }
  ok(/Rotate it in a photo app/.test((await upload(env, photo(6), 'image/jpeg')).body?.error || ''), 'OR   with a plain message');
  const up = await upload(env, photo(1), 'image/jpeg');
  eq([up.status, up.body?.width, up.body?.height], [200, 4000, 3000], 'OR   orientation 1 (upright): stored, as before');
  ok(!Buffer.from(env.MEDIA._store.get(`email-img/${up.body.url.split('/').pop()}`).bytes).includes(Buffer.from('GPS')), 'OR   …without its EXIF');
  // With the binding: re-encoded upright, at most 1200 px wide, metadata gone, the real size recorded.
  const seen = [];
  const portrait = Uint8Array.from([0xFF, 0xD8, ...exifOrientation(1), ...[...JPEG(900, 1200)].slice(2)]);   // what Images answers (copyright EXIF only)
  const fakePng = PNG(1200, 600);
  env.IMAGES = { input(stream) {
    ok(stream && typeof stream.getReader === 'function', 'OR   (Images is handed a stream)');
    const h = { transform(t) { seen.push(['transform', t]); return h; },
      async output(o) { seen.push(['output', o]); return { response: () => new Response(o.format === 'image/png' ? fakePng : portrait) }; } };
    return h;
  } };
  const r6 = await upload(env, photo(6), 'image/jpeg');
  eq([r6.status, r6.body?.contentType, r6.body?.width, r6.body?.height], [200, 'image/jpeg', 900, 1200], 'OR 🔑 with Images: the sideways photo is stored upright, its real size recorded');
  eq(seen.slice(0, 2), [['transform', { width: 1200, fit: 'scale-down' }], ['output', { format: 'image/jpeg', quality: 85 }]], 'OR   at most 1200 px wide, as a JPEG');
  const stored = Buffer.from(env.MEDIA._store.get(`email-img/${r6.body.url.split('/').pop()}`).bytes);
  ok(!/Exif|GPS/.test(stored.toString('latin1')) && stored.equals(Buffer.from([0xFF, 0xD8, ...[...JPEG(900, 1200)].slice(2)])), 'OR 🛑 exactly what Images answered, with its last EXIF (the copyright tag) dropped too');
  seen.length = 0;
  const rp = await upload(env, PNG(3000, 1500), 'image/png');
  eq([rp.body?.contentType, rp.body?.width, seen[1]?.[1]?.format], ['image/png', 1200, 'image/png'], 'OR   a PNG stays a PNG, at most 1200 px wide');
  // Images failing (its free transformations used up, say): back to the strip, and the same refusal.
  env.IMAGES = { input() { return { transform() { return this; }, async output() { throw new Error('IMAGES_TRANSFORM_ERROR 9422: usage limit reached'); } }; } };
  eq((await upload(env, photo(6), 'image/jpeg')).body?.code, 'ROTATED', 'OR   Images failing: the fallback, and its refusal');
  eq((await upload(env, photo(1), 'image/jpeg')).status, 200, 'OR   …and an upright photo still goes');
});

// ── PG: what the page reads to explain itself (configured.missing, warmedUp, the first send's time) ─────────────────
await section('PG page fields', async () => {
  const { db, env } = setup({ warm: false });
  const list = async () => (await call(env, 'marketing-campaigns')).body;
  eq([(await list()).configured.missing, (await list()).warmedUp], [[], false], 'PG   all set: missing []; no warm-up finished: warmedUp false');
  delete env.RESEND_WEBHOOK_SECRET; delete env.MEDIA; env.RESEND_MARKETING_API_KEY = '';
  eq((await list()).configured.missing, ['RESEND_MARKETING_API_KEY', 'RESEND_WEBHOOK_SECRET', 'MEDIA'], 'PG   configured.missing names each one not set');
  delete env.SIGNUP_FROM; delete env.TICKETS_SIGNING_KEY;
  eq((await list()).configured.missing, ['RESEND_MARKETING_API_KEY', 'SIGNUP_FROM', 'TICKETS_SIGNING_KEY', 'RESEND_WEBHOOK_SECRET', 'MEDIA'], 'PG   …all five, in that order');
  const e2 = setup({ warm: false });
  at('2026-12-16T15:00:00Z');
  addContact(e2.db, 'pg1@example.com');
  const wl = async () => (await call(e2.env, 'marketing-campaigns')).body.warmedUp;
  const r1 = await ready(e2.env, { ramp: true, audience: 'reached' });
  await tick(e2.env);
  eq([campaignRow(e2.db, r1.id).status, await wl()], ['sent', false], 'PG   warmedUp: a finished ramp to "reached" doesn\'t count (WARMUP_FIRST\'s own test)');
  const r2 = await ready(e2.env, { ramp: true });
  await tick(e2.env, '2026-12-16T15:01:00Z');
  eq([campaignRow(e2.db, r2.id).status, await wl()], ['sent', true], 'PG   …a finished ramp to everyone does');
  // audienceNow.window and .firstSendAt, for the Send confirm.
  const e3 = setup();
  addContact(e3.db, 'pg2@example.com');
  const draft = async (over) => (await call(e3.env, 'marketing-campaign-save', { body: DRAFT(over) })).body.campaign.id;
  const an = async (id) => (await call(e3.env, 'marketing-campaign-get', { query: `&id=${id}` })).body.audienceNow;
  const rampId = await draft({ ramp: true });
  at('2026-12-16T11:00:00Z');   // 06:00 Eastern
  eq([(await an(rampId)).window, (await an(rampId)).firstSendAt], [{ from: '09:00', to: '20:00' }, '2026-12-16T14:00:00.000Z'], 'PG 🔑 a ramp draft at 06:00 Eastern: window 09:00–20:00, first sends at 09:00');
  at('2026-12-16T15:30:00Z');   // 10:30
  eq([(await an(rampId)).window, (await an(rampId)).firstSendAt], [{ from: '10:30', to: '20:00' }, '2026-12-16T15:30:00.000Z'], 'PG   at 10:30: from 10:30, first sends now');
  at('2026-12-17T03:00:00Z');   // 22:00 Eastern
  eq([(await an(rampId)).window, (await an(rampId)).firstSendAt], [{ from: '17:00', to: '20:00' }, '2026-12-17T22:00:00.000Z'], 'PG   at 22:00: from 17:00, first sends the next day at 17:00');
  const plain = await draft();
  eq([(await an(plain)).window, (await an(plain)).firstSendAt], [null, '2026-12-17T03:00:00.000Z'], 'PG   no ramp and no warm-up sending: no window, first sends now');
  // Scheduled: from its time.
  await call(e3.env, 'marketing-campaign-test', { body: { id: rampId } });
  const g = await call(e3.env, 'marketing-campaign-get', { query: `&id=${rampId}` });
  await call(e3.env, 'marketing-campaign-send', { body: { id: rampId, contentHash: g.body.campaign.contentHash, scheduledFor: '2026-12-18T12:00:00Z' } });
  eq([(await an(rampId)).window, (await an(rampId)).firstSendAt], [{ from: '09:00', to: '20:00' }, '2026-12-18T14:00:00.000Z'], 'PG   scheduled for 07:00 Eastern: first sends at 09:00 that day');
  // While a warm-up sends, a campaign without the ramp keeps to its window.
  at('2026-12-18T12:00:00Z');
  await tick(e3.env);
  eq(campaignRow(e3.db, rampId).status, 'sending', 'PG   (the warm-up has started)');
  const ga = await an(rampId);
  eq([ga.window, ga.firstSendAt], [{ from: '09:00', to: '20:00' }, null], 'PG   once started: its window, and no firstSendAt');
  at('2026-12-19T02:00:00Z');   // 21:00 Eastern
  eq([(await an(plain)).window, (await an(plain)).firstSendAt], [{ from: '09:00', to: '20:00' }, '2026-12-19T14:00:00.000Z'], 'PG 🔑 no ramp, but a warm-up is sending: its window, so the next morning at 09:00');
  deliveries.length = 0; calls.length = 0;
});

// ═════ Final review follow-ups (2026-12-16) ═════

// ── ST: an unclear batch still unresolved after an hour: the superusers are told, once per batch ──────────────────
await section('ST stalled batch', async () => {
  const { db, env } = setup();
  at('2026-12-16T15:00:00Z');
  for (let i = 1; i <= 30; i++) addContact(db, `st${i}@example.com`);
  const { id } = await ready(env);
  const uid = uidOf(db, id);
  plan = ['throw-after'];
  await tick(env);   // taken, connection dropped: unclear
  const stalled = () => deliveries.filter(d => d.apiKey === MAIN && /waiting on Resend/.test(d.subject));
  for (const t of ['15:30', '16:00']) { force = [{ status: 500, body: { name: 'application_error' } }]; await tick(env, `2026-12-16T${t}:00Z`); }
  eq(stalled().length, 0, 'ST   replays answered 5xx for up to an hour: no alert yet');
  force = [{ status: 409, body: { name: 'concurrent_idempotent_requests' } }];
  await tick(env, '2026-12-16T16:00:01Z');
  const a = stalled();
  eq([a.length, a[0]?.to, a[0]?.text], [1, [SU_EMAIL], `Campaign ${id}, batch 1: a batch has been waiting on Resend for over an hour; sending is held.`],
    'ST 🔑 over an hour unresolved: one alert, the campaign and batch ids only');
  for (const t of ['16:30', '17:00']) { force = [{ status: 500, body: { name: 'application_error' } }]; await tick(env, `2026-12-16T${t}:00Z`); }
  eq(stalled().length, 1, 'ST   once per batch: later replays don\'t repeat it');
  eq([campaignRow(db, id).status, db.prepare("SELECT DISTINCT status, attempt FROM marketing_campaign_sends WHERE campaign_id = ?").all(id).map(r => `${r.status} ${r.attempt}`)],
    ['sending', ['sending unclear']], 'ST   sending stays held behind it, still unclear');
  force = [];
  await tick(env, '2026-12-16T17:01:00Z');
  const per = countBy(sentTo(uid));
  eq([campaignRow(db, id).status, Object.keys(per).length, Math.max(...Object.values(per))], ['sent', 30, 1], 'ST   when Resend answers, the replay lands: everyone once');
  force = []; deliveries.length = 0; calls.length = 0;
});

// ── RS: resendSend and 409 concurrent_idempotent_requests; "unclear" results; the signup keeps its row ────────────────
await section('RS resendSend unclear', async () => {
  // The test send goes through resendSend: a 409 concurrent is waited out (1–2 s) and asked again under the same key.
  const { db, env } = setup();
  addContact(db, 'rs1@example.com');
  const s = await call(env, 'marketing-campaign-save', { body: DRAFT() });
  calls.length = 0;
  force = [{ status: 409, body: { name: 'concurrent_idempotent_requests' } }];
  const t0 = performance.now();
  const t = await call(env, 'marketing-campaign-test', { body: { id: s.body.campaign.id } });
  const waited = performance.now() - t0;
  eq([t.status, mk().map(c => c.status), new Set(mk().map(c => c.key)).size], [200, [409, 200], 1], 'RS 🔑 a 409 concurrent is retried under the same key, and the test goes');
  ok(waited >= 1000 && waited < 4000, `RS   after a wait of about 1.5 s (${Math.round(waited)} ms)`);
  // Never resolving: unclear, recorded as such, never as a plain failure.
  calls.length = 0;
  force = [409, 409, 409].map(() => ({ status: 409, body: { name: 'concurrent_idempotent_requests' } }));
  const t2 = await call(env, 'marketing-campaign-test', { body: { id: s.body.campaign.id } });
  const log = db.prepare("SELECT status FROM notification_log WHERE event_type = 'campaign-test' ORDER BY created_at DESC, rowid DESC LIMIT 1").get();
  eq([t2.status, mk().length, log?.status], [502, 3, 'unclear'], 'RS   three 409s (the attempt budget): 502 to the page, "unclear" in notification_log, not "failed"');
  force = [];
});

// ── PN: PNG metadata in the fallback ───────────────────────────────────────────────────────────────────────────
await section('PN PNG metadata', async () => {
  const { env } = setup();
  const exif = Buffer.concat([Buffer.from('MM\x00*\x00\x00\x00\x08', 'latin1'), Buffer.from('GPSLatitude 41.0793N GPSLongitude 85.1394W', 'latin1')]);
  const png = PNG(2, 1, { pixels: [[255, 0, 0, 0, 0, 255]],
    before: [pngChunk('gAMA', Buffer.from([0, 0, 0xB1, 0x8F])), pngChunk('tEXt', Buffer.from('Author\x00Pat Example', 'latin1')),
      pngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\x00\x00\x00\x00\x00<x:xmpmeta>GPS 41.07</x:xmpmeta>', 'latin1')), pngChunk('eXIf', exif),
      pngChunk('zTXt', Buffer.concat([Buffer.from('Comment\x00\x00', 'latin1'), zlib.deflateSync(Buffer.from('taken at the store'))])),
      pngChunk('tIME', Buffer.from([0x07, 0xEA, 12, 16, 15, 0, 0])), pngChunk('pHYs', Buffer.from([0, 0, 0x0B, 0x13, 0, 0, 0x0B, 0x13, 1]))],
    after: [pngChunk('prVt', Buffer.from('a private chunk', 'latin1'))] });
  const up = await upload(env, Uint8Array.from([...png, ...Buffer.from('trailing bytes after IEND', 'latin1')]), 'image/png');
  eq([up.status, up.body?.width, up.body?.height], [200, 2, 1], 'PN   a PNG with text, XMP, EXIF and a timestamp: stored');
  const stored = Buffer.from(env.MEDIA._store.get(`email-img/${up.body.url.split('/').pop()}`).bytes);
  ok(!/Author|Pat Example|xmpmeta|GPS|eXIf|tEXt|iTXt|zTXt|tIME|prVt|trailing/.test(stored.toString('latin1')), 'PN 🛑 no text, XMP, EXIF, timestamp, unknown chunk or trailing bytes left');
  const ch = pngChunks(stored);
  eq(Array.isArray(ch) ? ch.map(([t]) => t) : ch, ['IHDR', 'gAMA', 'pHYs', 'IDAT', 'IEND'], 'PN   every CRC checks out; IHDR, gAMA, pHYs, IDAT, IEND kept in order');
  const idat = Buffer.concat(ch.filter(([t]) => t === 'IDAT').map(([, d]) => d));
  eq([...zlib.inflateSync(idat)], [0, 255, 0, 0, 0, 0, 255], 'PN   and it still decodes: the same two pixels');
  const broken = Uint8Array.from([...png].slice(0, 40));
  eq((await upload(env, broken, 'image/png')).body?.code, 'UNSUPPORTED_TYPE', 'PN   a PNG whose chunks don\'t add up: refused');
});

// ── L: privacy ─────────────────────────────────────────────────────────────────────────────────────────────────
// ── BR (2026-12-16): the brand. Logo, Buddy and the brand colours, in a template Gmail and Outlook keep; the website's
// own email PNGs allowed as image blocks, nothing else from outside ──────────────────────────────────────────────────
const LOGO = 'https://bargainlane.com/brand/email-logo-v1.png';
const BUDDY_WAVING = 'https://bargainlane.com/brand/email-buddy-waving-v1.png', BUDDY_THUMBS = 'https://bargainlane.com/brand/email-buddy-thumbs-up-v1.png';
// WCAG contrast of two #rrggbb colours.
const lumOf = (hex) => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const contrastOf = (a, b) => { const [x, y] = [lumOf(a), lumOf(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
await section('BR brand', async () => {
  const { db, env } = setup();
  addContact(db, 'br1@example.com');
  deliveries.length = 0;
  // The template, on a draft with no picture blocks (so this half needs nothing from the allowlist).
  const s = await call(env, 'marketing-campaign-save', { body: DRAFT() });
  const id = s.body.campaign.id;
  await call(env, 'marketing-campaign-test', { body: { id } });
  const m = deliveries.at(-1) || { html: '', text: '', headers: {} }, h = m.html;
  const g = await call(env, 'marketing-campaign-get', { query: `&id=${id}` });
  const branded = h.includes(`<img src="${LOGO}"`);
  ok(branded && g.body.preview.html === h && g.body.preview.bytes === new TextEncoder().encode(h).length,
    'BR   the test email is the branded one, and the page\'s preview and size are that same HTML, byte for byte');
  // Head: light only, a phone's width.
  ok(h.includes('<meta name="color-scheme" content="light only">') && h.includes('<meta name="supported-color-schemes" content="light only">'), 'BR 🛑 color-scheme and supported-color-schemes: light only');
  ok(h.includes('<meta name="viewport" content="width=device-width,initial-scale=1">'), 'BR   a viewport, so a phone shows it at its own width');
  // Header: the logo, linked home.
  ok(h.includes(`<a href="https://bargainlane.com" style="color:#13304f;text-decoration:none"><img src="${LOGO}" width="200" height="80" alt="Bargain Lane" `),
    'BR 🛑 the header: the logo PNG (email-logo-v1), 200 wide, alt "Bargain Lane", linking to https://bargainlane.com');
  ok(/<td align="center" bgcolor="#3bb54a" style="background:#3bb54a;[^"]*"><a href="https:\/\/bargainlane\.com"/.test(h), 'BR   …centred in the brand-green (#3bb54a) band');
  ok(branded && h.indexOf(LOGO) < h.indexOf('Bargain Lane deals are back'), 'BR   …above the content');
  // Colours: cream page, white card with a 2 px navy edge, navy text, navy buttons with white text, dim small print.
  ok(/<body bgcolor="#fffbef" style="margin:0;padding:0;background:#fffbef;color:#13304f;font-family:Arial,Helvetica,sans-serif/.test(h), 'BR 🛑 a cream (#fffbef) page, navy text, Arial/Helvetica');
  ok(/<table role="presentation" width="600" [^>]*style="width:100%;max-width:600px;background:#ffffff;border:2px solid #13304f;/.test(h), 'BR   a white card, at most 600 px, with a 2 px navy (#13304f) edge');
  ok(/<h1 style="margin:0 0 16px;font-family:Arial,Helvetica,sans-serif;font-size:28px;line-height:1\.2;font-weight:bold;color:#13304f">Bargain Lane deals are back<\/h1>/.test(h), 'BR   the headline: bold Arial, navy');
  ok(/<p style="margin:0 0 16px;font-size:16px;line-height:1\.5;color:#13304f">New bins every Friday\.<\/p>/.test(h), 'BR   text in navy');
  const btn = /<td bgcolor="(#[0-9a-f]{6})" style="background:\1;border-radius:14px"><a href="https:\/\/bargainlane\.com\/stores" style="display:inline-block;[^"]*background:(#[0-9a-f]{6});color:(#[0-9a-f]{6});[^"]*font-weight:bold;[^"]*">Find your store<\/a>/.exec(h);
  eq(btn && [btn[1], btn[2], btn[3]], ['#13304f', '#13304f', '#ffffff'], 'BR 🛑 the button: navy, white bold text, in a table cell Outlook paints too');
  ok(/<p style="margin:0 0 16px;font-size:13px;line-height:1\.5;color:#3d5875">While supplies last\.<\/p>/.test(h), 'BR   small print in the site\'s dim colour (#3d5875)');
  ok(!/#166534|#14110a|#4b4536/.test(h), 'BR   none of the old plain colours left');
  // Every text/background pair at least 4.5:1, read from the email itself (all its text is 13–28 px).
  const pick = (re) => (re.exec(h) || [])[1];
  const page = pick(/<body bgcolor="(#[0-9a-f]{6})"/), card = pick(/max-width:600px;background:(#[0-9a-f]{6});border/), band = pick(/<td align="center" bgcolor="(#[0-9a-f]{6})"/);
  const pairs = { 'text on the card': [pick(/<p style="margin:0 0 16px;font-size:16px;line-height:1\.5;color:(#[0-9a-f]{6})">/), card],
    'small print on the card': [pick(/font-size:13px;line-height:1\.5;color:(#[0-9a-f]{6})">While supplies/), card],
    'button text on the button': btn ? [btn[3], btn[2]] : [],
    'footer text on the page': [pick(/<td align="center" style="padding:20px 18px 8px;color:(#[0-9a-f]{6});/), page],
    'footer links on the page': [pick(/style="color:(#[0-9a-f]{6});font-weight:bold;text-decoration:underline">Facebook/), page],
    'the logo\'s alt text (images off) on the band': [pick(/alt="Bargain Lane" style="[^"]*color:(#[0-9a-f]{6});/), band] };
  const ratios = Object.entries(pairs).map(([k, [f, b]]) => [k, f && b ? Math.round(contrastOf(f, b) * 100) / 100 : 0]);
  ok(ratios.every(([, r]) => r >= 4.5), `BR 🛑 every text/background pair in the email ≥ 4.5:1 (${ratios.map(([k, r]) => `${k} ${r}`).join(', ')})`);
  // Footer, after the card: Facebook, Instagram, the reason, the unsubscribe link, the address.
  const foot = h.slice(Math.max(0, h.lastIndexOf('</table><table role="presentation" width="600"')));
  const link = `https://bargainlane.com/unsubscribe/${unsubToken(SU_EMAIL)}`;
  ok(foot.includes('<a href="https://www.facebook.com/TheBargainLane" style="color:#13304f;font-weight:bold;text-decoration:underline">Facebook</a>')
    && foot.includes('<a href="https://www.instagram.com/shop_bargainlane" style="color:#13304f;font-weight:bold;text-decoration:underline">Instagram</a>'), 'BR 🛑 the footer links Facebook and Instagram');
  ok(branded && foot.includes(REASON) && foot.includes(`href="${link}"`) && />Unsubscribe<\/a>/.test(foot) && foot.includes('Bargain Lane, 820 North Coliseum Boulevard, Fort Wayne, IN 46815')
    && !foot.includes('New bins every Friday'), 'BR 🛑 …and carries the reason line, the unsubscribe link and the postal address, below the card');
  ok(/<td align="center" style="padding:20px 18px 8px;color:#3d5875;/.test(foot) && !/bgcolor="#ffffff"/.test(foot), 'BR   …on the cream page, in the dim colour');
  // Nothing a mail app drops or refuses.
  ok(branded && !/<style|<script|<link |@import|url\(|data:|\.svg|<svg|font-face|class="/i.test(h), 'BR 🛑 no <style>, script, web font, SVG, embedded picture or class: inline styles and tables only');
  // The plain-text part, and the headers as before.
  ok(m.text.startsWith('The Bargain Lane\n\nBargain Lane deals are back\n\n') && m.text.includes(`Unsubscribe: ${link}`)
    && m.headers['List-Unsubscribe'] === `<${link}>` && m.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click',
    'BR 🛑 the plain-text part starts "The Bargain Lane" (and still unsubscribes; the List-Unsubscribe headers as before)');
  // 🛑 The 90 KB cap is measured on the branded email: content whose branded email is exactly 90 KB saves, one byte more
  // is refused. (Probed: the last text block is sized from a first save's answer.)
  const CAP = 90 * 1024, x = (n) => ({ type: 'text', text: 'x'.repeat(n) });
  const base = Array.from({ length: 21 }, () => x(4000));
  const probe = await call(env, 'marketing-campaign-save', { body: DRAFT({ blocks: [...base, x(1000)] }) });
  const fit = 1000 + CAP - (probe.body?.bytes || 0);
  const at90 = await call(env, 'marketing-campaign-save', { body: DRAFT({ blocks: [...base, x(fit)] }) });
  const over = await call(env, 'marketing-campaign-save', { body: DRAFT({ blocks: [...base, x(fit + 1)] }) });
  const probeHtml = at90.status === 200 ? (await call(env, 'marketing-campaign-get', { query: `&id=${at90.body.campaign.id}` })).body.preview.html : '';
  eq([probeHtml.includes(LOGO), at90.status, at90.body?.bytes, over.status, over.body?.code, over.body?.bytes], [true, 200, CAP, 400, 'TOO_LARGE', CAP + 1],
    `BR 🛑 the 90 KB cap counts the brand: a branded email of exactly 90 KB saves, 90 KB + 1 byte is TOO_LARGE (the four-block draft: ${s.body.bytes} bytes)`);

  // Picture blocks: the Hub's own uploads, or EXACTLY https://bargainlane.com/brand/email-<name>-v<n>.png.
  const BUDDY = { type: 'image', src: BUDDY_WAVING, alt: 'Buddy, the Bargain Lane mascot, waving', width: 160, height: 235 };
  const sb = await call(env, 'marketing-campaign-save', { body: DRAFT({ blocks: [...BLOCKS, BUDDY] }) });
  const bh = sb.status === 200 ? (await call(env, 'marketing-campaign-get', { query: `&id=${sb.body.campaign.id}` })).body.preview.html : '';
  ok(bh.includes(`<p style="margin:0 0 16px;text-align:center"><img src="${BUDDY_WAVING}" alt="Buddy, the Bargain Lane mascot, waving" width="160" `),
    'BR   Buddy (the website\'s email PNG) saves, and shows 160 wide, centred, with its alt text');
  eq([...bh.matchAll(/<img src="([^"]+)"/g)].map(x => x[1]), [LOGO, BUDDY_WAVING], 'BR   pictures only by https URL: the logo and Buddy, nothing embedded');
  const saveImg = async (src) => (await call(env, 'marketing-campaign-save', { body: DRAFT({ blocks: [...BLOCKS, { type: 'image', src, alt: 'Buddy' }] }) }));
  for (const src of [LOGO, BUDDY_THUMBS, 'https://bargainlane.com/brand/email-buddy-cheering-v12.png']) eq((await saveImg(src)).status, 200, `BR   allowed: ${src}`);
  // Each refusal beside the one it differs from (the logo's own URL, allowed): the line sits exactly there.
  const yes = (await saveImg(LOGO)).status;
  for (const [src, why] of [['http://bargainlane.com/brand/email-logo-v1.png', 'http'], ['https://www.bargainlane.com/brand/email-logo-v1.png', 'another host (www)'],
    ['https://bargainlane.com.evil.example/brand/email-logo-v1.png', 'a host that only starts with it'], ['https://evil.example/https://bargainlane.com/brand/email-logo-v1.png', 'its URL inside another'],
    ['https://bargainlane.com:8443/brand/email-logo-v1.png', 'a port'], ['https://user@bargainlane.com/brand/email-logo-v1.png', 'a user'],
    ['https://BARGAINLANE.COM/brand/email-logo-v1.png', 'capitals'], ['https://bargainlane.com/brand/email-logo-v1.png?x=1', 'a query'],
    ['https://bargainlane.com/brand/email-logo-v1.png#x', 'a fragment'], ['https://bargainlane.com/brand/email-logo-v1.png\n', 'a newline after'],
    ['https://bargainlane.com/brand/email-logo.png', 'no version'], ['https://bargainlane.com/brand/email-logo-v1.jpg', 'not a PNG'],
    ['https://bargainlane.com/brand/email-logo-v1.svg', 'an SVG'], ['https://bargainlane.com/brand/logo.svg', 'the site\'s other brand art'],
    ['https://bargainlane.com/brand/share.png', 'a PNG not made for email'], ['https://bargainlane.com/brand/../brand/email-logo-v1.png', 'a dot-dot path'],
    ['https://bargainlane.com/brand/email-Logo-v1.png', 'a capital in the name'], ['https://bargainlane.com/brand/email--v1.png', 'no name'],
    ['https://bargainlane.com/public/v1/email-img/0b0e7c1c-1111-4222-8333-444455556666.jpg', 'the Hub\'s path on the website\'s host'],
    [`https://bargainlane.com/brand/email-${'x'.repeat(200)}-v1.png`, 'over 200 characters']]) {
    const r = await saveImg(src);
    eq([yes, r.status, r.body?.field], [200, 400, 'blocks'], `BR 🛑 refused: ${why} (the logo's own URL allowed)`);
  }
  ok(/or the website's email art \(https:\/\/bargainlane\.com\/brand\/email-…-v<n>\.png\)/.test((await saveImg('https://example.com/x.png')).body?.error || ''), 'BR   the refusal names both places a picture may come from');
  // The website's art isn't in R2: no IMAGE_MISSING, even with no image storage at all (an upload still needs it).
  const e2 = setup(); delete e2.env.MEDIA;
  const nb = await call(e2.env, 'marketing-campaign-save', { body: DRAFT({ blocks: [...BLOCKS, BUDDY] }) });
  const nu = await call(e2.env, 'marketing-campaign-save', { body: DRAFT({ blocks: [...BLOCKS, { type: 'image', src: 'https://api.retjghub.com/public/v1/email-img/0b0e7c1c-1111-4222-8333-444455556666.jpg', alt: 'Flyer' }] }) });
  eq([nb.status, nu.body?.code], [200, 'IMAGE_MISSING'], 'BR   Buddy saves without MEDIA (it is the website\'s, not an upload); an upload still has to be in R2');
  deliveries.length = 0; calls.length = 0;
});

await section('L privacy', async () => {
  const leaks = [];
  for (const e of used) {
    if (responses.some(t => t.toLowerCase().includes(e))) leaks.push(`response: ${e}`);
    if (logs.some(l => l.toLowerCase().includes(e))) leaks.push(`log: ${e}`);
  }
  ok(used.size > 1000, `L (${used.size} contact addresses checked, ${responses.length} answers, ${logs.length} log lines)`);
  eq(leaks.slice(0, 5), [], 'L 🛑 no answer and no log line holds a contact\'s address');
});

Date.now = realNow;
console.log = realLog; console.error = realErr; console.warn = realWarn;
if (failures) { out('\nworker log lines:'); for (const l of logs.filter(l => /campaign|resend|webhook|threw/i.test(l)).slice(-40)) out('  | ' + l.slice(0, 300)); }
out(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
