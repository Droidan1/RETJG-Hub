// Klaviyo contacts into the Hub, Phase 1 (migration-112): the dry run, the import and the counts, driven through the
// REAL worker.fetch on real sqlite. Plan: docs/plans/klaviyo-replacement.md §1 (evals), §3, §4a, §5.
//
// What it pins:
// - E6: only a signed-in superuser reaches it; the public X-Snapshot-Secret reaches none of it
// - §3.1 / §3.3 / §3.2: every row of the tables, the SMS rules, E.164, EST/EDT → UTC
// - E2: nothing opted out or suppressed on either side comes out mailable; E3: a ticket's consent words and time stay
// - E7: a value we don't know is listed by the dry run and refused whole by the import, and never shows an
//   address, phone or name
// - E4: replaying every chunk of an import changes 0 rows; E1: the dry run's counts are what D1 ends up holding
// - the ticket pages: a suppressed address is not "on our deals emails" and gets no unsubscribe link
// Synthetic data only: example.com addresses, 555 numbers.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, req, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.log('  FAIL ' + m); } else console.log('  ok   ' + m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
async function section(name, fn) {
  console.log(`\n${name}`);
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
}

// Resend, faked (the ticket section sends ticket emails); anything else is blocked.
const mail = [];
globalThis.fetch = async (url, opts = {}) => {
  if (String(url) === 'https://api.resend.com/emails') {
    mail.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ id: 'msg-' + mail.length }), { status: 200 });
  }
  throw new Error('outbound fetch blocked: ' + String(url).slice(0, 60));
};
const worker = await loadWorker(repo);
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); }, passThroughOnException() {} };

// The worker reads Date.now(); sessions expire in 2099 (harness), past every clock here.
let NOW = Date.parse('2026-12-15T17:00:00Z');
const realNow = Date.now;
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };
const nowIso = () => new Date(NOW).toISOString();

const SITE_KEY = 'site-key-for-tests-0123456789abcdef';
const SIGNING = 'hub-only-signing-key-for-tests';
const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');
const M107 = read('migration-107.sql'), M108 = read('migration-108.sql'), M112 = read('migration-112.sql');

// migration-093 (store settings) and its later columns first, so the ALTER pass can't add migration-112's columns
// to a database that is meant to be before it; then the ticket tables; then, unless asked not to, migration-112.
function setup({ m107 = true, m112 = true, signing = SIGNING, partial = null } = {}) {
  const { db, env } = makeEnv(repo);
  db.exec(read('migration-093.sql'));
  applyMigrationAlters(db, repo);
  if (m107) { db.exec(M107); db.exec(M108); }
  if (m112) db.exec(M112);
  if (partial) db.exec(partial);
  if (signing) env.TICKETS_SIGNING_KEY = signing;
  env.SITE_TICKETS_KEY = SITE_KEY;
  env.RESEND_API_KEY = 're_test';
  const profile = JSON.stringify({ displayName: 'Coliseum', address: { street: '1 Example Way', city: 'Fort Wayne', state: 'IN', zip: '46805' } });
  db.prepare("INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at) VALUES ('BL1', 'America/New_York', ?, '{}', '{}', '{}', 1, 1, '2026-11-24')").run(profile);
  if (m107) {
    db.prepare("INSERT INTO ticket_settings (store, enabled, capacity, max_per_order, opens_days_before, opens_at, closes_at, line_by, revision, updated_by, updated_at) VALUES ('BL1', 1, 40, 2, 1, '00:00', '08:30', '08:45', 1, 'x', 'x')").run();
  }
  return { db, env };
}

async function call(action, { user = 'u-su', method, body, raw, secret, e } = {}) {
  const r0 = req(`/?action=${action}`, { user: secret ? undefined : user || undefined, method: method || (body !== undefined || raw !== undefined ? 'POST' : 'GET'), body, secret });
  const r = raw === undefined ? r0 : new Request(r0.url, { method: 'POST', headers: r0.headers, body: raw });
  const res = await worker.fetch(r, e, ctx);
  await Promise.all(pending.splice(0));
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, body: json, text };
}

let kid = 0;
// One Klaviyo profile, as the page sends it: every field, trimmed, as text; blank = "".
const K = (over = {}) => ({ id: `01KTEST${String(++kid).padStart(4, '0')}`, email: '', firstName: 'Pat', lastName: 'Example', phone: '',
  emailConsent: 'NEVER_SUBSCRIBED', emailConsentAt: '', emailMethod: '', emailMethodDetail: '', doubleOptIn: '',
  suppressions: '[]', suppressionsAt: '[]', smsConsent: '', smsConsentAt: '', smsMethod: '', smsMethodDetail: '', ...over });
const SUB = (email, over = {}) => K({ email, emailConsent: 'SUBSCRIBED', emailConsentAt: '2025-06-01 10:00:00 EDT', emailMethod: 'KLAVIYO_FORM', ...over });
const NB = (email) => K({ email, suppressions: '["HARD_BOUNCE"]', suppressionsAt: '["2025-07-01 10:00:00 EDT"]' });   // never subscribed, bounced
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const FILE = sha('synthetic-klaviyo-export-1');
const body = (rows, over = {}) => ({ source: 'klaviyo', fileSha256: FILE, chunkIndex: 0, chunkCount: 1, rows, ...over });
const TOTALS = { emailNewSubscribed: 3 };
const preview = (e, rows, over = {}) => call('marketing-import-preview', { e, body: body(rows, over) });
const importChunk = (e, rows, over = {}) => call('marketing-import', { e, body: body(rows, { totals: (over.chunkIndex || 0) === 0 ? TOTALS : undefined, ...over }) });
const contact = (db, email) => db.prepare('SELECT * FROM marketing_contacts WHERE email = ?').get(email);
const smsRow = (db, phone) => db.prepare('SELECT * FROM sms_contacts WHERE phone = ?').get(phone);
const changes = (db) => db.prepare('SELECT total_changes() AS n').get().n;
const tableCounts = (db) => ['marketing_contacts', 'sms_contacts', 'marketing_imports'].map(t => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n);
// The unsubscribe link ticketUnsubToken signs, and the hash a row stores of it.
const unsubToken = (email) => crypto.createHmac('sha256', SIGNING).update(`unsub|${email}`).digest('base64url');
const EMAIL0 = { newSubscribed: 0, newUnsubscribed: 0, newSuppressed: 0, nowUnsubscribed: 0, nowSuppressed: 0, unchanged: 0,
  skippedNeverSubscribed: 0, skippedNoEmail: 0, skippedBadEmail: 0 };
const SMS0 = { newSubscribed: 0, newUnsubscribed: 0, nowUnsubscribed: 0, unchanged: 0, skippedNoConsent: 0, skippedBadPhone: 0 };
const ACTIONS = ['marketing-import-preview', 'marketing-import', 'marketing-contacts-summary'];
const isPost = (a) => a !== 'marketing-contacts-summary';
const validBody = (a) => (a === 'marketing-import' ? body([SUB('valid@example.com')], { totals: TOTALS }) : body([SUB('valid@example.com')]));

// ── A: who may run it (E6), and the refusals ─────────────────────────────────
await section('A', async () => {
  const { db, env } = setup();
  for (const a of ACTIONS) {
    const sec = await call(a, { e: env, secret: env.SNAPSHOT_SECRET, ...(isPost(a) ? { body: validBody(a) } : {}) });
    eq([sec.status, sec.body?.code], [403, 'SESSION_ONLY'], `A 🛑 ${a}: the X-Snapshot-Secret (public) is refused`);
    for (const user of ['u-admin', 'u-mgr1']) {
      const r = await call(a, { e: env, user, ...(isPost(a) ? { body: validBody(a) } : {}) });
      eq([r.status, r.body?.code], [403, 'SUPERUSER_ONLY'], `A 🛑 ${a}: ${user} is refused`);
    }
    eq((await call(a, { e: env, user: null, ...(isPost(a) ? { body: validBody(a) } : {}) })).status, 401, `A   ${a}: no session at all is 401`);
  }
  eq(tableCounts(db), [0, 0, 0], 'A 🛑 …and none of that wrote anything');
  // The control: the same requests from the superuser go through.
  eq((await call('marketing-import-preview', { e: env, body: validBody('marketing-import-preview') })).status, 200, 'A   the superuser runs the dry run');
  eq(tableCounts(db), [0, 0, 0], 'A   which writes nothing');
  eq((await call('marketing-import', { e: env, body: validBody('marketing-import') })).status, 200, 'A   and the import');
  eq(tableCounts(db), [1, 0, 1], 'A   which writes');
  eq((await call('marketing-contacts-summary', { e: env })).status, 200, 'A   and reads the summary');

  for (const a of ACTIONS) {
    eq((await call(a, { e: env, method: isPost(a) ? 'GET' : 'POST', ...(isPost(a) ? {} : { body: {} }) })).status, 405, `A   ${a}: the wrong method is 405`);
  }
  const rows501 = Array.from({ length: 501 }, (_, i) => SUB(`many${i}@example.com`));
  for (const a of ['marketing-import-preview', 'marketing-import']) {
    const r = await call(a, { e: env, body: body(rows501, a === 'marketing-import' ? { totals: TOTALS } : {}) });
    eq([r.status, r.body?.code], [400, 'TOO_MANY_ROWS'], `A   ${a}: 501 rows is 400 TOO_MANY_ROWS`);
  }
  eq((await preview(env, rows501.slice(0, 500))).status, 200, 'A   500 rows is fine');
  const base = validBody('marketing-import');
  for (const [b, why] of [[[1], 'a list'], [{ ...base, extra: 1 }, 'an unknown field'], [{ ...base, source: 'mailchimp' }, 'another source'],
    [{ ...base, fileSha256: 'abc' }, 'a short file hash'], [{ ...base, chunkIndex: 1, chunkCount: 1 }, 'chunkIndex past chunkCount'],
    [{ ...base, chunkIndex: -1 }, 'a negative chunkIndex'], [{ ...base, chunkCount: 1.5 }, 'a fractional chunkCount'], [{ ...base, rows: 'x' }, 'rows not a list'],
    [{ ...base, rows: [Object.fromEntries(Object.entries(K()).filter(([k]) => k !== 'phone'))] }, 'a row without a field'],
    [{ ...base, rows: [{ ...K(), extra: 'x' }] }, 'a row with an extra field'], [{ ...base, rows: [{ ...K(), doubleOptIn: true }] }, 'a value that is not text'],
    [{ ...base, rows: [null] }, 'a row that is not an object'], [{ ...base, totals: undefined }, 'the import\'s first chunk without totals'],
    [{ ...base, chunkIndex: 1, chunkCount: 2 }, 'totals on a later chunk']]) {
    eq((await call('marketing-import', { e: env, body: b })).status, 400, `A   the import refuses ${why} (400)`);
  }
  eq((await call('marketing-import', { e: env, raw: 'not json' })).status, 400, 'A   a body that is not JSON is 400');
  eq((await preview(env, [SUB('x@example.com')], { totals: TOTALS })).status, 400, 'A   the dry run refuses totals (they come from it)');
  eq(tableCounts(db), [1, 0, 1], 'A   no refused request wrote anything');
});

// ── N: before migration-112, and without the signing key ─────────────────────
await section('N', async () => {
  const states = {
    'no migration-107 or -112': setup({ m107: false, m112: false }),
    'migration-107 only': setup({ m112: false }),
    'migration-112\'s columns but not its tables': setup({ m112: false, partial: M112.split('CREATE TABLE IF NOT EXISTS sms_contacts')[0] }),
    'everything but marketing_imports': setup({ m112: false, partial: M112.split('CREATE TABLE IF NOT EXISTS marketing_imports')[0] }),
    'the tables but not every column': setup({ m112: false, partial: M112.replace(/ALTER TABLE marketing_contacts ADD COLUMN external_id TEXT;/, '') }),
  };
  for (const [label, { env }] of Object.entries(states)) {
    for (const a of ACTIONS) {
      const r = await call(a, { e: env, ...(isPost(a) ? { body: validBody(a) } : {}) });
      eq([r.status, r.body?.code], [503, 'NOT_MIGRATED'], `N 🛑 ${label}: ${a} is 503 NOT_MIGRATED`);
    }
  }
  const { db, env } = setup({ signing: null });
  for (const a of ['marketing-import-preview', 'marketing-import']) {
    const r = await call(a, { e: env, body: validBody(a) });
    eq([r.status, r.body?.code], [503, 'NOT_CONFIGURED'], `N 🛑 no TICKETS_SIGNING_KEY: ${a} is 503 NOT_CONFIGURED (it signs each new row's unsubscribe link)`);
  }
  eq((await call('marketing-contacts-summary', { e: env })).status, 200, 'N   the summary needs no key');
  eq(tableCounts(db), [0, 0, 0], 'N   nothing written');
});

// ── E: §3.1, an address the Hub doesn't have yet ─────────────────────────────
await section('E', async () => {
  at('2026-12-15T17:00:00Z');
  const { db, env } = setup();
  const rows = [
    K({ email: 'opt.out@example.com', emailConsent: 'UNSUBSCRIBED', emailConsentAt: '2025-03-10 09:15:00 EDT', emailMethod: 'UNSUBSCRIBE_LINK',
      suppressions: '["UNSUBSCRIBE"]', suppressionsAt: '["2025-03-11 08:00:00 EDT"]' }),
    K({ email: 'never.then.out@example.com', suppressions: '["UNSUBSCRIBE"]', suppressionsAt: '["2025-11-02 01:30:00 EST"]' }),
    K({ email: 'spam@example.com', emailConsent: 'UNSUBSCRIBED', emailConsentAt: '', suppressions: '["HARD_BOUNCE","SPAM_COMPLAINT"]',
      suppressionsAt: '["2024-06-01 10:00:00 EDT","2024-07-01 10:00:00 EDT"]' }),
    SUB('sub.with.unsub@example.com', { emailConsentAt: '2024-04-01 10:00:00 EDT', suppressions: '["UNSUBSCRIBE"]', suppressionsAt: '["2024-09-01 10:00:00 EDT"]' }),
    K({ email: 'no.time.out@example.com', emailConsent: 'UNSUBSCRIBED' }),
    SUB('bounce@example.com', { emailConsentAt: '2024-01-15 23:30:00 EST', emailMethodDetail: 'Footer form', suppressions: '["HARD_BOUNCE"]',
      suppressionsAt: '["2024-02-01 12:00:00 UTC"]' }),
    SUB('invalid@example.com', { suppressions: '["INVALID_EMAIL"]', suppressionsAt: '[]' }),
    SUB('held@example.com', { suppressions: '["USER_SUPPRESSED"]', suppressionsAt: '["2025-08-01 08:00:00 EDT"]' }),
    SUB('Sub.Scriber@Example.COM', { id: '01KSUBSCRIBER', emailConsentAt: '2026-07-04 09:30:00 EDT', emailMethodDetail: 'Popup', doubleOptIn: 'True' }),
    SUB('list@example.com', { emailConsentAt: '2025-12-31 22:00:00 EST', emailMethod: 'LIST_IMPORT', doubleOptIn: 'False', firstName: 'Lee', lastName: '' }),
    SUB('  utc@example.com ', { emailConsentAt: '2026-03-01 12:00:00 UTC' }),
    SUB('no.method@example.com', { emailMethod: '' }),
    K({ email: 'never@example.com' }),
    K({ email: 'never.bounced@example.com', suppressions: '["HARD_BOUNCE"]', suppressionsAt: '["2024-02-01 12:00:00 UTC"]' }),
    K({ email: '', emailConsent: '' }),
    K({ email: '', emailConsent: 'NEVER_SUBSCRIBED' }),
    SUB('not-an-email'),
  ];
  const want = { ...EMAIL0, newSubscribed: 4, newUnsubscribed: 5, newSuppressed: 3, skippedNeverSubscribed: 2, skippedNoEmail: 2, skippedBadEmail: 1 };
  const p = await preview(env, rows);
  eq([p.status, p.body?.chunkIndex, p.body?.email, p.body?.unknown], [200, 0, want, []], 'E the dry run sorts every row of §3.1');
  eq(p.body?.sms, { ...SMS0, skippedNoConsent: rows.length }, 'E   (no text-message consent in these rows)');
  eq(Object.keys(p.body || {}), ['ok', 'chunkIndex', 'email', 'sms', 'unknown'], 'E   in the contract\'s shape');
  eq(tableCounts(db), [0, 0, 0], 'E 🛑 the dry run writes nothing');
  const r = await importChunk(env, rows);
  eq([r.status, r.body?.email, r.body?.unknown], [200, want, []], 'E   the import changes exactly what the dry run said');
  eq(db.prepare('SELECT COUNT(*) n FROM marketing_contacts').get().n, 12, 'E   12 rows: 5 opted out, 3 suppressed, 4 subscribed');

  const out = contact(db, 'opt.out@example.com');
  eq([out.source, out.unsubscribed_at, out.consented_at, out.consent_text, out.suppressed_reason],
    ['klaviyo', '2025-03-10T13:15:00.000Z', '2025-03-10T13:15:00.000Z', 'Imported from Klaviyo already opted out; original consent not recorded', null],
    'E UNSUBSCRIBED: opted out at the consent time (EDT is UTC-4), not its suppression\'s; consented_at = unsubscribed_at, and the words say so');
  eq(contact(db, 'never.then.out@example.com').unsubscribed_at, '2025-11-02T06:30:00.000Z', 'E UNSUBSCRIBE suppression, no consent time: opted out at the suppression\'s time (EST is UTC-5)');
  const spam = contact(db, 'spam@example.com');
  eq([spam.unsubscribed_at, spam.suppressed_reason, spam.suppressed_at], ['2024-07-01T14:00:00.000Z', 'SPAM_COMPLAINT', '2024-07-01T14:00:00.000Z'],
    'E SPAM_COMPLAINT: opted out AND suppressed, at the complaint\'s time (the opt-out\'s, not the bounce before it)');
  // Plan §4a: for a SUBSCRIBED profile emailConsentAt is when they joined, so the opt-out is dated by its suppression.
  eq(contact(db, 'sub.with.unsub@example.com').unsubscribed_at, '2024-09-01T14:00:00.000Z', 'E 🛑 SUBSCRIBED with an UNSUBSCRIBE suppression: opted out at the suppression\'s time, not when they joined');
  eq(contact(db, 'no.time.out@example.com').unsubscribed_at, nowIso(), 'E UNSUBSCRIBED with no time anywhere: opted out now');
  const bounce = contact(db, 'bounce@example.com');
  eq([bounce.unsubscribed_at, bounce.suppressed_reason, bounce.suppressed_at, bounce.consented_at, bounce.consent_text],
    [null, 'HARD_BOUNCE', '2024-02-01T12:00:00.000Z', '2024-01-16T04:30:00.000Z', 'Klaviyo: KLAVIYO_FORM — Footer form'],
    'E SUBSCRIBED + HARD_BOUNCE: kept, never mailed; its consent kept (11:30 PM EST is the next day in UTC)');
  eq([contact(db, 'invalid@example.com').suppressed_reason, contact(db, 'invalid@example.com').suppressed_at], ['INVALID_EMAIL', nowIso()],
    'E SUBSCRIBED + INVALID_EMAIL with no time: suppressed now');
  eq([contact(db, 'held@example.com').suppressed_reason, contact(db, 'held@example.com').suppressed_at], ['USER_SUPPRESSED', '2025-08-01T12:00:00.000Z'],
    'E SUBSCRIBED + USER_SUPPRESSED: suppressed');
  const sub = contact(db, 'sub.scriber@example.com');
  eq([sub.unsubscribed_at, sub.suppressed_reason, sub.consented_at, sub.consent_text, sub.name, sub.external_id, sub.store, sub.ticket_order_id],
    [null, null, '2026-07-04T13:30:00.000Z', 'Klaviyo: KLAVIYO_FORM — Popup', 'Pat Example', '01KSUBSCRIBER', null, null],
    'E SUBSCRIBED: subscribed, lower-cased, with its consent words, time, name and Klaviyo id');
  eq(JSON.parse(sub.source_detail), { method: 'KLAVIYO_FORM', methodDetail: 'Popup', doubleOptIn: true }, 'E   source_detail: method, detail, double opt-in');
  const list = contact(db, 'list@example.com');
  eq([list.consent_text, list.consented_at, list.name, JSON.parse(list.source_detail).doubleOptIn], ['Klaviyo: LIST_IMPORT', '2026-01-01T03:00:00.000Z', 'Lee', false],
    'E   no detail: "Klaviyo: <method>"; 10 PM EST on Dec 31 is the new year in UTC');
  eq([contact(db, 'utc@example.com')?.consented_at, JSON.parse(contact(db, 'utc@example.com')?.source_detail || '{}').doubleOptIn], ['2026-03-01T12:00:00.000Z', null],
    'E   UTC stays as it is; a blank double opt-in is null; the address is trimmed');
  eq(contact(db, 'no.method@example.com')?.consent_text, 'Klaviyo', 'E   no method: "Klaviyo", nothing trailing');
  ok(!contact(db, 'never@example.com') && !contact(db, 'never.bounced@example.com'), 'E NEVER_SUBSCRIBED (even bounced) is not imported');
  ok(!contact(db, 'not-an-email'), 'E   nor is an address that isn\'t one');
  // Every new row's unsubscribe link is the ticket emails' own, and the site's unsubscribe page takes it.
  const all = db.prepare('SELECT email, unsubscribe_token_hash FROM marketing_contacts').all();
  ok(all.every(x => x.unsubscribe_token_hash === sha(unsubToken(x.email))), 'E 🔑 every new row stores the hash of ticketUnsubToken(email)');
  const u = await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/unsubscribe', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Site-Key': SITE_KEY }, body: JSON.stringify({ token: unsubToken('sub.scriber@example.com'), confirm: false }) }), env, ctx);
  eq(await u.json(), { ok: true, unsubscribed: false, email: 's•••@example.com' }, 'E   and that link works on the site\'s unsubscribe page');
});

// ── C: §3.3, an address the Hub already has (bin tickets) ────────────────────
await section('C', async () => {
  at('2026-12-15T18:00:00Z');
  const { db, env } = setup();
  const seed = db.prepare(`INSERT INTO marketing_contacts (email, name, source, store, ticket_order_id, consent_text, consented_at, unsubscribe_token_hash,
    unsubscribed_at, suppressed_reason, suppressed_at, updated_at) VALUES (?, 'Pat Example', 'bin_tickets', 'BL1', 7, 'Email me Bargain Lane deals', '2026-12-04T14:00:00.000Z', ?, ?, ?, ?, '2026-12-04T14:00:00.000Z')`);
  const HUB = { sub: [null, null, null], out: ['2026-12-05T00:00:00.000Z', null, null], sup: [null, 'HARD_BOUNCE', '2026-12-06T00:00:00.000Z'] };
  const KL = {
    sub: (e) => SUB(e, { emailConsentAt: '2023-01-01 09:00:00 EST' }),
    out: (e) => K({ email: e, emailConsent: 'UNSUBSCRIBED', emailConsentAt: '2026-11-01 09:00:00 EDT' }),
    spam: (e) => SUB(e, { suppressions: '["SPAM_COMPLAINT"]', suppressionsAt: '["2026-11-02 09:00:00 EST"]' }),
    bounce: (e) => SUB(e, { suppressions: '["USER_SUPPRESSED"]', suppressionsAt: '["2026-11-03 09:00:00 EST"]' }),
    never: (e) => K({ email: e }),
    neverbounce: (e) => K({ email: e, suppressions: '["HARD_BOUNCE"]', suppressionsAt: '["2026-11-04 09:00:00 EST"]' }),
  };
  const cases = [['sub', 'sub'], ['sub', 'out'], ['sub', 'spam'], ['sub', 'bounce'], ['sub', 'never'], ['out', 'sub'], ['out', 'out'], ['out', 'spam'],
    ['out', 'bounce'], ['sup', 'sub'], ['sup', 'out'], ['sup', 'spam'], ['sup', 'bounce'], ['sub', 'neverbounce'], ['out', 'neverbounce'], ['sup', 'neverbounce']];
  const em = ([h, k]) => `hub.${h}.klaviyo.${k}@example.com`;
  for (const c of cases) seed.run(em(c), `h-${em(c)}`, ...HUB[c[0]]);
  const before = Object.fromEntries(cases.map(c => [em(c), contact(db, em(c))]));
  const rows = cases.map(c => KL[c[1]](em(c)));
  const want = { ...EMAIL0, nowUnsubscribed: 4, nowSuppressed: 2, unchanged: 9, skippedNeverSubscribed: 1 };
  eq((await preview(env, rows)).body?.email, want, 'C the dry run: 4 now opted out, 2 now suppressed, 9 unchanged, 1 never-subscribed skipped');
  eq((await importChunk(env, rows)).body?.email, want, 'C   the import changes exactly that');
  const after = (h, k) => contact(db, em([h, k]));
  const same = (h, k, cols) => cols.every(col => after(h, k)[col] === before[em([h, k])][col]);
  const ALL = ['unsubscribed_at', 'suppressed_reason', 'suppressed_at', 'updated_at'];
  ok(same('sub', 'sub', ALL), 'C subscribed + subscribed: unchanged');
  eq([after('sub', 'out').unsubscribed_at, after('sub', 'out').suppressed_reason], ['2026-11-01T13:00:00.000Z', null], 'C subscribed + opted out: opted out, at Klaviyo\'s time');
  eq([after('sub', 'spam').unsubscribed_at, after('sub', 'spam').suppressed_reason, after('sub', 'spam').suppressed_at],
    ['2026-11-02T14:00:00.000Z', 'SPAM_COMPLAINT', '2026-11-02T14:00:00.000Z'], 'C subscribed + spam complaint: opted out and suppressed, at the complaint\'s time');
  eq([after('sub', 'bounce').unsubscribed_at, after('sub', 'bounce').suppressed_reason, after('sub', 'bounce').suppressed_at],
    [null, 'USER_SUPPRESSED', '2026-11-03T14:00:00.000Z'], 'C subscribed + suppressed: suppressed');
  ok(same('sub', 'never', ALL), 'C subscribed + never subscribed: untouched');
  ok(same('out', 'sub', ALL), 'C 🛑 opted out + subscribed: unchanged, the unsubscribe sticks');
  ok(same('out', 'out', ALL) && same('out', 'spam', ALL) && same('out', 'bounce', ALL), 'C opted out + opted out / complaint / suppressed: unchanged (the Hub\'s time kept)');
  ok(same('sup', 'sub', ALL), 'C 🛑 suppressed + subscribed: the suppression is not cleared');
  ok(same('sup', 'bounce', ALL), 'C suppressed + suppressed: the first reason and time kept');
  eq([after('sub', 'neverbounce').unsubscribed_at, after('sub', 'neverbounce').suppressed_reason, after('sub', 'neverbounce').suppressed_at],
    [null, 'HARD_BOUNCE', '2026-11-04T14:00:00.000Z'], 'C 🛑 subscribed + never subscribed with a hard bounce: suppressed (a suppression on either side wins)');
  ok(same('out', 'neverbounce', ALL) && same('sup', 'neverbounce', ALL), 'C opted out / suppressed + never subscribed with a bounce: unchanged');
  eq([after('sup', 'out').unsubscribed_at, after('sup', 'out').suppressed_reason, after('sup', 'out').suppressed_at],
    ['2026-11-01T13:00:00.000Z', 'HARD_BOUNCE', '2026-12-06T00:00:00.000Z'], 'C suppressed + opted out: opted out too, the suppression kept');
  eq([after('sup', 'spam').suppressed_reason, after('sup', 'spam').suppressed_at], ['HARD_BOUNCE', '2026-12-06T00:00:00.000Z'], 'C suppressed + complaint: opted out, the first suppression kept');
  // E3: what the ticket recorded is never changed.
  const KEEP = ['email', 'name', 'source', 'store', 'ticket_order_id', 'consent_text', 'consented_at', 'unsubscribe_token_hash', 'source_detail', 'external_id'];
  ok(cases.every(([h, k]) => same(h, k, KEEP)), 'C 🛑 E3: every existing row keeps its source, store, ticket, consent words and time, link and (empty) Klaviyo fields');
  // E2: opted out or suppressed on either side → not mailable.
  const strict = new Set(['out', 'spam', 'bounce', 'neverbounce']);
  const leaks = cases.filter(([h, k]) => (h !== 'sub' || strict.has(k)) && !after(h, k).unsubscribed_at && !after(h, k).suppressed_reason);
  eq(leaks.map(em), [], 'C 🛑 E2: nothing opted out or suppressed on either side comes out mailable');
  // The control for E2: what both sides call subscribed stays mailable.
  ok(!after('sub', 'sub').unsubscribed_at && !after('sub', 'sub').suppressed_reason, 'C   (and a subscribed address both sides agree on stays mailable)');
  eq((await preview(env, rows)).body?.email, { ...EMAIL0, unchanged: 15, skippedNeverSubscribed: 1 }, 'C a second dry run: nothing left to change');
});

// ── S: §3.2 text messages, E.164 (E5) ───────────────────────────────────────
await section('S', async () => {
  at('2026-12-15T19:00:00Z');
  const { db, env } = setup();
  const T = (phone, smsConsent, over = {}) => K({ phone, smsConsent, smsConsentAt: '2025-05-05 12:00:00 EDT', smsMethod: 'KLAVIYO_FORM', smsMethodDetail: 'Checkout', ...over });
  const good = [['+12605550101', '+12605550101'], ['2605550102', '+12605550102'], ['12605550103', '+12605550103'], ['(260)555-0104', '+12605550104'],
    ['+447700900105', '+447700900105'], ['+4915112345678', '+4915112345678']];
  const badPhones = ['555-0106', '+0260555010', '(260) 555-0107', '+1234567', '260555010', '22605550108', '+1260555010900000', '',
    // +1 must be valid NANP: [2-9]XX[2-9]XXXXXX, exactly 10 digits after it.
    '+12345678', '+1260555010', '+11605550101', '+12601550101', '1605550101', '2601550101', '10605550101', '(160)555-0101', '(260)155-0101'];
  const rows = [
    ...good.map(([p]) => T(p, 'SUBSCRIBED')),
    ...badPhones.map(p => T(p, 'SUBSCRIBED')),
    T('2605550110', 'UNSUBSCRIBED', { smsConsentAt: '2025-12-01 08:00:00 EST', smsMethod: 'TEXT', smsMethodDetail: 'STOP' }),
    T('2605550111', 'UNSUBSCRIBED', { smsConsentAt: '', smsMethod: 'CARRIER_DEACTIVATION', smsMethodDetail: '' }),
    T('2605550112', 'NEVER_SUBSCRIBED'), T('2605550113', ''),
    // The same phone twice, in two spellings: the opt-out wins, whichever comes first.
    T('(260)555-0114', 'SUBSCRIBED'), T('2605550114', 'UNSUBSCRIBED'),
    T('2605550115', 'UNSUBSCRIBED'), T('+12605550115', 'SUBSCRIBED'),
    T('2605550116', 'SUBSCRIBED', { email: 'texter@example.com', emailConsent: 'SUBSCRIBED', emailConsentAt: '2025-05-05 12:00:00 EDT', emailMethod: 'KLAVIYO_FORM', firstName: 'Sam', lastName: 'Sample' }),
  ];
  const want = { ...SMS0, newSubscribed: good.length + 1, newUnsubscribed: 4, skippedNoConsent: 2, skippedBadPhone: badPhones.length };
  eq((await preview(env, rows)).body?.sms, want, 'S the dry run sorts every text-message row');
  eq((await importChunk(env, rows)).body?.sms, want, 'S   and the import writes exactly that');
  eq(good.map(([, e]) => smsRow(db, e)?.status), good.map(() => 'subscribed'), `S E.164: ${good.map(([p, e]) => `${p || '""'} → ${e}`).join(', ')}`);
  eq(db.prepare('SELECT COUNT(*) n FROM sms_contacts').get().n, good.length + 5, `S   bad phones skipped: ${badPhones.map(p => p || '""').join(', ')}`);
  const s1 = smsRow(db, '+12605550101');
  eq([s1.status_at, s1.method, s1.method_detail, s1.source, s1.email, s1.name, s1.external_id?.startsWith('01KTEST')],
    ['2025-05-05T16:00:00.000Z', 'KLAVIYO_FORM', 'Checkout', 'klaviyo', null, 'Pat Example', true], 'S   a subscribed row: its time (UTC), method, detail, source, name and Klaviyo id');
  const s10 = smsRow(db, '+12605550110');
  eq([s10.status, s10.status_at, s10.method, s10.method_detail], ['unsubscribed', '2025-12-01T13:00:00.000Z', 'TEXT', 'STOP'], 'S 🛑 an opt-out is kept, with how and when (E5)');
  eq([smsRow(db, '+12605550111').status, smsRow(db, '+12605550111').status_at], ['unsubscribed', nowIso()], 'S   an opt-out with no time: now');
  eq([smsRow(db, '+12605550114')?.status, smsRow(db, '+12605550115')?.status], ['unsubscribed', 'unsubscribed'], 'S 🛑 one phone twice in a chunk: the opt-out wins either way round');
  eq([smsRow(db, '+12605550116')?.email, smsRow(db, '+12605550116')?.name, contact(db, 'texter@example.com')?.consent_text],
    ['texter@example.com', 'Sam Sample', 'Klaviyo: KLAVIYO_FORM'], 'S   a profile with both: its email row and its text row');
  ok(db.prepare('SELECT * FROM sms_contacts').all().every(x => /^\+[1-9]\d{7,14}$/.test(x.phone) && x.status && x.status_at && x.updated_at),
    'S E5: every text row has an E.164 phone, a status and a time');
  ok(!smsRow(db, '+12605550112') && !smsRow(db, '+12605550113'), 'S   no consent (NEVER_SUBSCRIBED or blank): not imported');
  // Already in the Hub: an opt-out wins, an opt-out sticks.
  const rows2 = [T('2605550101', 'UNSUBSCRIBED', { smsConsentAt: '2026-01-02 10:00:00 EST', smsMethod: 'TEXT', smsMethodDetail: 'STOP' }),
    T('2605550110', 'SUBSCRIBED'), T('2605550111', 'UNSUBSCRIBED'), T('2605550102', 'SUBSCRIBED')];
  const want2 = { ...SMS0, nowUnsubscribed: 1, unchanged: 3 };
  eq((await preview(env, rows2, { fileSha256: sha('file-2') })).body?.sms, want2, 'S a second file: 1 now opted out, 3 unchanged');
  eq((await importChunk(env, rows2, { fileSha256: sha('file-2') })).body?.sms, want2, 'S   and the import agrees');
  eq([smsRow(db, '+12605550101').status, smsRow(db, '+12605550101').status_at, smsRow(db, '+12605550101').method], ['unsubscribed', '2026-01-02T15:00:00.000Z', 'TEXT'],
    'S   subscribed + opted out: opted out, with when and how');
  eq([smsRow(db, '+12605550110').status, smsRow(db, '+12605550110').status_at], ['unsubscribed', '2025-12-01T13:00:00.000Z'], 'S 🛑 opted out + subscribed: unchanged, the opt-out sticks');
});

// ── M: one address twice in a chunk ──────────────────────────────────────────
await section('M', async () => {
  const { db, env } = setup();
  const rows = [
    SUB('Dup.One@example.com'), K({ email: 'dup.one@example.com', emailConsent: 'UNSUBSCRIBED', emailConsentAt: '2025-02-02 10:00:00 EST' }),
    K({ email: 'dup.two@example.com', emailConsent: 'UNSUBSCRIBED', emailConsentAt: '2025-02-02 10:00:00 EST' }), SUB('DUP.TWO@example.com'),
    SUB('dup.three@example.com'), SUB('dup.three@example.com', { suppressions: '["HARD_BOUNCE"]', suppressionsAt: '[]' }),
    K({ email: 'dup.four@example.com' }), SUB('dup.four@example.com'),
    // Subscribed and never-subscribed-but-bounced: the bounce ranks as suppressed, so the subscribed row can't win.
    SUB('dup.five@example.com'), NB('dup.five@example.com'), NB('dup.six@example.com'), SUB('dup.six@example.com'),
    SUB('dup.seven@example.com'), NB('dup.seven@example.com'), NB('dup.eight@example.com'), SUB('dup.eight@example.com'),
  ];
  for (const n of ['dup.seven', 'dup.eight']) {
    db.prepare(`INSERT INTO marketing_contacts (email, source, store, consent_text, consented_at, unsubscribe_token_hash)
      VALUES (?, 'bin_tickets', 'BL1', 'Email me Bargain Lane deals', '2026-12-04T14:00:00.000Z', ?)`).run(`${n}@example.com`, `h-${n}`);
  }
  const want = { ...EMAIL0, newSubscribed: 1, newUnsubscribed: 2, newSuppressed: 1, nowSuppressed: 2, skippedNeverSubscribed: 2 };
  eq((await preview(env, rows)).body?.email, want, 'M two rows of one address count once');
  eq((await importChunk(env, rows)).body?.email, want, 'M   in the import too');
  eq(['dup.one', 'dup.two', 'dup.three', 'dup.four'].map(n => { const c = contact(db, `${n}@example.com`); return c.unsubscribed_at ? 'out' : c.suppressed_reason ? 'sup' : 'sub'; }),
    ['out', 'out', 'sup', 'sub'], 'M 🛑 the most restrictive wins (opted out > suppressed > subscribed), whichever comes first');
  ok(!contact(db, 'dup.five@example.com') && !contact(db, 'dup.six@example.com'), 'M 🛑 subscribed + never-subscribed-bounced, not in the Hub: no row (nothing mailable), either order');
  eq(['dup.seven', 'dup.eight'].map(n => { const c = contact(db, `${n}@example.com`); return [c.unsubscribed_at, c.suppressed_reason, c.consent_text]; }),
    [[null, 'HARD_BOUNCE', 'Email me Bargain Lane deals'], [null, 'HARD_BOUNCE', 'Email me Bargain Lane deals']],
    'M 🛑   …already in the Hub (a bin ticket): suppressed, not left mailable, its consent kept, either order');
});

// ── U: a value we don't know (E7), and what `unknown` may show ───────────────
await section('U', async () => {
  const { db, env } = setup();
  const okRows = [SUB('fine@example.com'), K({ email: 'fine2@example.com', phone: '2605550150', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-01-01 10:00:00 EST' })];
  const cases = [
    [K({ email: 'u1@example.com', emailConsent: 'PENDING' }), 'emailConsent', 'PENDING'],
    [SUB('u2@example.com', { suppressions: '["SOFT_BOUNCE"]', suppressionsAt: '["2025-01-01 10:00:00 EST"]' }), 'suppressions', 'SOFT_BOUNCE'],
    [SUB('u3@example.com', { emailConsentAt: '2025-01-01 10:00:00 PST' }), 'emailConsentAt', '2025-01-01 10:00:00 PST'],
    [SUB('u4@example.com', { emailConsentAt: '2025-02-30 10:00:00 EST' }), 'emailConsentAt', '2025-02-30 10:00:00 EST'],
    [SUB('u5@example.com', { emailConsentAt: '01/02/2025 10:00' }), 'emailConsentAt', '(not shown: not a date)'],
    [SUB('u6@example.com', { doubleOptIn: 'yes' }), 'doubleOptIn', '(not shown: not a status word)'],
    [SUB('u6b@example.com', { doubleOptIn: 'MAYBE' }), 'doubleOptIn', 'MAYBE'],
    // Free text in a status column, though it is nobody's name, address or phone in the chunk: never shown.
    [K({ email: 'u12@example.com', emailConsent: 'Boston' }), 'emailConsent', '(not shown: not a status word)'],
    // A name in capitals has the shape of a status word: still not shown, because it is a name in the chunk.
    [K({ email: 'u13@example.com', firstName: 'QUINCY', emailConsent: 'QUINCY' }), 'emailConsent', '(not shown: not a status word)'],
    [K({ phone: '2605550151', smsConsent: 'PENDING' }), 'smsConsent', 'PENDING'],
    [K({ phone: '2605550152', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-13-01 10:00:00 EST' }), 'smsConsentAt', '2025-13-01 10:00:00 EST'],
    // A word after a date is shown only as an upper-case zone label: a name typed there is not.
    [K({ phone: '2605550154', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-01-01 10:00:00 Quinn' }), 'smsConsentAt', '(not shown: not a date)'],
    [SUB('u7@example.com', { suppressions: 'HARD_BOUNCE' }), 'suppressions', '(not a JSON list)'],
    [SUB('u8@example.com', { suppressions: '["HARD_BOUNCE","INVALID_EMAIL"]', suppressionsAt: '["2025-01-01 10:00:00 EST"]' }), 'suppressionsAt', '(not one time per suppression)'],
    [SUB('u9@example.com', { suppressions: '["HARD_BOUNCE"]', suppressionsAt: '["yesterday"]' }), 'suppressionsAt', '(not shown: not a date)'],
    [K({ email: 'u10@example.com', emailConsent: '' }), 'emailConsent', ''],
    [SUB('u11@example.com', { emailConsentAt: '' }), 'emailConsentAt', ''],
    [K({ phone: '2605550153', smsConsent: 'SUBSCRIBED', smsConsentAt: '' }), 'smsConsentAt', ''],
  ];
  for (const [row, field, value] of cases) {
    const p = await preview(env, [...okRows, row]);
    eq([p.status, p.body?.unknown], [200, [{ field, value, count: 1 }]], `U the dry run lists ${field} = ${JSON.stringify(value)}`);
    const n0 = changes(db);
    const r = await importChunk(env, [...okRows, row]);
    eq([r.status, r.body?.code, r.body?.unknown], [422, 'UNKNOWN_VALUES', [{ field, value, count: 1 }]], `U 🛑   the import refuses it whole (422)`);
    eq([changes(db), tableCounts(db)], [n0, [0, 0, 0]], 'U   and wrote nothing, not even the good rows or the file\'s row');
  }
  const two = await preview(env, [K({ email: 'p1@example.com', emailConsent: 'PENDING' }), K({ email: 'p2@example.com', emailConsent: 'PENDING' })]);
  eq(two.body?.unknown, [{ field: 'emailConsent', value: 'PENDING', count: 2 }], 'U   the same value twice is one line, counted');
  // A shifted column: names, addresses and phones in a status field are never shown.
  const leaky = [
    K({ email: 'quinn.leak@example.com', firstName: 'Quinn', lastName: 'Zebulon', emailConsent: 'Quinn' }),
    K({ email: 'quinn2.leak@example.com', firstName: 'Ola', lastName: 'Zebulon', emailConsent: 'quinn.leak@example.com' }),
    K({ email: 'quinn3.leak@example.com', phone: '2605550199', smsConsent: '2605550199' }),
    K({ email: 'quinn4.leak@example.com', suppressions: '["Zebulon"]' }),
    K({ email: 'quinn5.leak@example.com', emailConsentAt: '2605550199' }),
    K({ email: 'quinn6.leak@example.com', doubleOptIn: 'Ola' }),
  ];
  const lp = await preview(env, leaky);
  ok(lp.status === 200 && lp.body?.unknown?.length >= 4, `U (a chunk of shifted columns: ${lp.body?.unknown?.length} unknown lines)`);
  ok(!/quinn|zebulon|ola|@|555/i.test(JSON.stringify(lp.body?.unknown)), `U 🛑 unknown shows no name, address or phone (${JSON.stringify(lp.body?.unknown)})`);
  ok(!/quinn|zebulon|@|555/i.test((await importChunk(env, leaky)).text), 'U 🛑   nor does the import\'s refusal');
});

// ── R: replay (E4), the file's row, the summary (E1), the parameter limit ─────
await section('R', async () => {
  at('2026-12-15T20:00:00Z');
  const { db, env } = setup();
  const FILE3 = sha('synthetic-klaviyo-export-3');
  const chunks = [
    [SUB('r1@example.com'), SUB('r2@example.com', { suppressions: '["HARD_BOUNCE"]', suppressionsAt: '[]' }), K({ email: 'r3@example.com', emailConsent: 'UNSUBSCRIBED' })],
    [SUB('r4@example.com', { phone: '2605550160', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-01-01 10:00:00 EST' }), K({ phone: '2605550161', smsConsent: 'UNSUBSCRIBED' }),
      SUB('r5@example.com', { suppressions: '["SPAM_COMPLAINT"]', suppressionsAt: '[]' })],
    [K({ email: 'r6@example.com' }), SUB('r7@example.com'), K({ email: '' })],
  ];
  const sum = (list, side) => list.reduce((a, r) => { for (const [k, v] of Object.entries(r.body[side])) a[k] = (a[k] || 0) + v; return a; }, {});
  const dry = [];
  for (let i = 0; i < 3; i++) dry.push(await preview(env, chunks[i], { fileSha256: FILE3, chunkIndex: i, chunkCount: 3 }));
  const dryEmail = sum(dry, 'email'), drySms = sum(dry, 'sms');
  const imp = [];
  imp.push(await importChunk(env, chunks[0], { fileSha256: FILE3, chunkIndex: 0, chunkCount: 3, totals: { email: dryEmail, sms: drySms } }));
  const fileRow = () => db.prepare('SELECT * FROM marketing_imports WHERE file_sha256 = ?').get(FILE3);
  const f0 = fileRow();
  eq([f0?.source, JSON.parse(f0?.counts_json || 'null'), f0?.started_by, f0?.started_at, f0?.finished_at],
    ['klaviyo', { email: dryEmail, sms: drySms }, 'bhoward@bargainlane.com', nowIso(), null], 'R chunk 0 writes the file\'s row: the dry run\'s totals, who, when; not finished');
  imp.push(await importChunk(env, chunks[1], { fileSha256: FILE3, chunkIndex: 1, chunkCount: 3 }));
  eq(fileRow().finished_at, null, 'R   still not finished after chunk 1 of 3');
  at('2026-12-15T20:05:00Z');
  imp.push(await importChunk(env, chunks[2], { fileSha256: FILE3, chunkIndex: 2, chunkCount: 3 }));
  eq(fileRow().finished_at, '2026-12-15T20:05:00.000Z', 'R   the last chunk sets finished_at');
  eq([sum(imp, 'email'), sum(imp, 'sms')], [dryEmail, drySms], 'R the import\'s counts equal the dry run\'s');
  // E1: D1 holds what the dry run said.
  const s = (await call('marketing-contacts-summary', { e: env })).body;
  eq([s?.email?.subscribed, s?.email?.unsubscribed, s?.email?.suppressed, s?.email?.bySource],
    [dryEmail.newSubscribed, dryEmail.newUnsubscribed, dryEmail.newSuppressed, { klaviyo: dryEmail.newSubscribed + dryEmail.newUnsubscribed + dryEmail.newSuppressed }],
    'R 🔑 E1: the summary\'s email counts equal the dry run\'s new rows (a complaint counts as opted out)');
  eq(s?.sms, { subscribed: drySms.newSubscribed, unsubscribed: drySms.newUnsubscribed }, 'R   and its text-message counts');
  eq(s?.imports, [{ file: FILE3.slice(0, 12), source: 'klaviyo', startedBy: 'bhoward@bargainlane.com', startedAt: '2026-12-15T20:00:00.000Z', finishedAt: '2026-12-15T20:05:00.000Z' }],
    'R   and lists the file: the first 12 hex of its hash, who, started, finished');
  ok(!s || !JSON.stringify(s).includes(FILE3), 'R   (never the whole hash)');
  // E4: every chunk again, a minute later, with other totals: nothing changes.
  at('2026-12-15T20:06:00Z');
  const n0 = changes(db), snap = JSON.stringify(['marketing_contacts', 'sms_contacts', 'marketing_imports'].map(t => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()));
  const again = [];
  for (let i = 0; i < 3; i++) again.push(await importChunk(env, chunks[i], { fileSha256: FILE3, chunkIndex: i, chunkCount: 3, ...(i === 0 ? { totals: { other: 1 } } : {}) }));
  eq(changes(db) - n0, 0, 'R 🛑 E4: replaying every chunk changes 0 rows');
  ok(JSON.stringify(['marketing_contacts', 'sms_contacts', 'marketing_imports'].map(t => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all())) === snap,
    'R   (the tables are byte-identical, counts_json and finished_at included)');
  const zero = (o) => Object.entries(o).filter(([k]) => /^(new|now)/.test(k)).every(([, v]) => v === 0);
  ok(again.every(r => r.status === 200 && zero(r.body.email) && zero(r.body.sms)), 'R   and each replay reports nothing new and nothing now');
  const dry2 = [];
  for (let i = 0; i < 3; i++) dry2.push(await preview(env, chunks[i], { fileSha256: FILE3, chunkIndex: i, chunkCount: 3 }));
  ok(zero(sum(dry2, 'email')) && zero(sum(dry2, 'sms')), 'R   a second dry run shows 0 changes too');
  // A file in one chunk: started and finished by the same call.
  const one = sha('one-chunk-file');
  await importChunk(env, [SUB('solo@example.com')], { fileSha256: one.toUpperCase() });
  const f1 = db.prepare('SELECT * FROM marketing_imports WHERE file_sha256 = ?').get(one);
  ok(f1 && f1.started_at && f1.finished_at === f1.started_at, 'R a one-chunk file is started and finished in one call (its hash stored lower-case)');
  eq((await call('marketing-contacts-summary', { e: env })).body?.imports?.map(x => x.file), [one.slice(0, 12), FILE3.slice(0, 12)], 'R   newest file first');
  // 500 rows, every one with an email and a phone: each statement binds well under D1's 100 parameters, and the
  // dry run's reads find rows by their keys (no IN (?, ?, …) list, no nested scan).
  const big = Array.from({ length: 500 }, (_, i) => SUB(`big${i}@example.com`, { phone: `260555${String(i).padStart(4, '0')}`, smsConsent: 'UNSUBSCRIBED',
    suppressions: i % 2 ? '["SPAM_COMPLAINT"]' : '[]', suppressionsAt: '[]' }));
  const rec = recordStatements(env);
  eq((await preview(env, big, { fileSha256: sha('big') })).status, 200, 'R (500 rows: the dry run)');
  eq((await importChunk(env, big, { fileSha256: sha('big') })).body?.email?.newUnsubscribed, 250, 'R (500 rows: the import)');
  const most = Math.max(...rec.map(q => (q.match(/\?/g) || []).length));
  ok(most > 0 && most < 100, `R 🛑 the most parameters one statement binds: ${most} (D1 allows 100)`);
  ok(!rec.some(q => /IN\s*\(\s*\?\s*,/.test(q)), 'R   no IN (?, ?, …) list');
  eq(nestedScans(db, rec), [], 'R   no nested full scans');
});

// ── T: the ticket pages and a suppressed address ─────────────────────────────
await section('T', async () => {
  at('2026-12-03T15:00:00Z');   // Thursday 10:00 Eastern: Friday Dec 4 is on sale
  let ip = 0, nonce = 0;
  const site = async (e, route, b) => {
    const r = await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/' + route, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Site-Key': SITE_KEY, 'X-Client-IP': `198.51.100.${++ip}` }, body: JSON.stringify(b) }), e, ctx);
    await Promise.all(pending.splice(0));
    return { status: r.status, body: await r.json() };
  };
  const ticket = async (e, email) => {
    const r = await site(e, 'reserve', { store: 'BL1', date: '2026-12-04', qty: 1, name: 'Pat Example', email, deals: true,
      formNonce: 'nonce-for-tests-' + String(++nonce).padStart(6, '0'), siteOrigin: 'https://bargainlane.com' });
    if (r.status !== 200) throw new Error(`reserve ${r.status} ${JSON.stringify(r.body)}`);
    const token = (/\/ticket\/([A-Za-z0-9_-]{43})/.exec(mail.at(-1).text) || [])[1];
    const o = await site(e, 'order', { token, siteOrigin: 'https://bargainlane.com' });
    return { deals: o.body?.ticket?.deals, email: mail.at(-1), again: (await site(e, 'order', { token })).body?.ticket?.deals };
  };
  const hasDealsLine = (m) => /\/unsubscribe\/[A-Za-z0-9_-]{43}/.test(m.text) || /on our deals emails/.test(m.text);
  const { db, env } = setup();
  db.prepare(`INSERT INTO marketing_contacts (email, source, consent_text, consented_at, unsubscribe_token_hash, suppressed_reason, suppressed_at)
    VALUES ('bounced.fan@example.com', 'klaviyo', 'Klaviyo: KLAVIYO_FORM', '2025-01-01T00:00:00.000Z', ?, 'HARD_BOUNCE', '2025-02-01T00:00:00.000Z')`).run(sha(unsubToken('bounced.fan@example.com')));
  const sup = await ticket(env, 'bounced.fan@example.com');
  eq([sup.deals, sup.again], [null, null], 'T 🛑 a suppressed address with the box ticked: deals null (no line at all; "unsubscribed" would say they unsubscribed), on the confirm and on every later view');
  ok(!hasDealsLine(sup.email), 'T 🛑   and its ticket email has no "on our deals emails" line and no unsubscribe link');
  // Opted out AND suppressed (a spam complaint): they did opt out, so "unsubscribed".
  db.prepare(`INSERT INTO marketing_contacts (email, source, consent_text, consented_at, unsubscribe_token_hash, unsubscribed_at, suppressed_reason, suppressed_at)
    VALUES ('complained.fan@example.com', 'klaviyo', 'Imported', '2025-01-01T00:00:00.000Z', 'h-complained', '2025-01-01T00:00:00.000Z', 'SPAM_COMPLAINT', '2025-01-01T00:00:00.000Z')`).run();
  const spam = await ticket(env, 'complained.fan@example.com');
  ok(spam.deals === 'unsubscribed' && spam.again === 'unsubscribed' && !hasDealsLine(spam.email), 'T   opted out and suppressed (a complaint): "unsubscribed", no deals line');
  eq([contact(db, 'bounced.fan@example.com').suppressed_reason, contact(db, 'bounced.fan@example.com').consent_text], ['HARD_BOUNCE', 'Klaviyo: KLAVIYO_FORM'],
    'T   the suppression and the first consent stay');
  // The control: a subscribed address still gets both.
  const fan = await ticket(env, 'ticket.fan@example.com');
  ok(fan.deals === 'subscribed' && hasDealsLine(fan.email), 'T   a subscribed address: "subscribed" and the deals line, as before');
  // E3 through the real ticket flow: Klaviyo says subscribed earlier, then opted out.
  const tf = contact(db, 'ticket.fan@example.com');
  at('2026-12-15T21:00:00Z');
  await importChunk(env, [SUB('ticket.fan@example.com', { emailConsentAt: '2020-01-01 10:00:00 EST' })], { fileSha256: sha('t1') });
  eq(contact(db, 'ticket.fan@example.com'), tf, 'T 🛑 E3: a ticket\'s contact, Klaviyo subscribed: the row is untouched (its words, time, store, ticket)');
  await importChunk(env, [K({ email: 'ticket.fan@example.com', emailConsent: 'UNSUBSCRIBED', emailConsentAt: '2026-12-10 10:00:00 EST' })], { fileSha256: sha('t2') });
  const tf2 = contact(db, 'ticket.fan@example.com');
  eq([tf2.unsubscribed_at, tf2.consent_text, tf2.consented_at, tf2.ticket_order_id], ['2026-12-10T15:00:00.000Z', tf.consent_text, tf.consented_at, tf.ticket_order_id],
    'T   Klaviyo opted out: opted out, the ticket\'s consent words and time kept');
  // Before migration-112 the ticket pages must still work: the worker may be deployed first.
  at('2026-12-03T15:30:00Z');
  const { env: env0 } = setup({ m112: false });
  const old = await ticket(env0, 'early.fan@example.com');
  ok(old.deals === 'subscribed' && hasDealsLine(old.email), 'T 🛑 before migration-112 (no suppressed_reason column) a ticket still confirms, subscribed, with its deals line');
});

Date.now = realNow;
console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
