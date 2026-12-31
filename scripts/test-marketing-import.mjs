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

// ═════ Loyalzoo (docs/plans/loyalzoo-import.md §2 L1–L8, §3, §6): one store's loyalty export through the same actions ═════
// Every check below fails on the worker before Loyalzoo (it answered every source but "klaviyo" with a bare 400): each
// refusal is asserted with its code or reason, beside its control.
let lzid = 0;
// One Loyalzoo customer as the page sends it: the ten fields, as text. Synthetic: example.com, 555 numbers.
const LZ = (over = {}) => ({ id: `C${String(++lzid).padStart(5, '0')}`, firstName: 'Pat', lastName: 'Example', email: '', phone: '',
  consent: 'true', memberSince: '2025-06-01 10:00:00', lastPurchase: '2025-07-01 12:00:00', visits: '3', status: 'active', dup: '', ...over });
// The file's asOf, as the page sends it: its latest Last purchase (one chunk's rows, unless a test gives the whole file's).
const lzReal = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(v); if (!m) return false;
  const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3])); return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3] && +m[4] < 24 && +m[5] < 60 && +m[6] < 60; };
const lzAsOf = (rows) => rows.map(r => r.lastPurchase).filter(lzReal).sort().pop() || '2025-01-01 00:00:00';
const LZ_FILE = sha('synthetic-loyalzoo-export-1');
const LZ_TOTALS = { email: { newSubscribed: 1 }, sms: { newSubscribed: 1 }, rows: { skippedNoContact: 0 } };
const lzBody = (rows, over = {}) => ({ source: 'loyalzoo', store: 'BL1', asOf: lzAsOf(rows), fileSha256: LZ_FILE, chunkIndex: 0, chunkCount: 1, rows, ...over });
const lzPreview = (e, rows, over = {}) => call('marketing-import-preview', { e, body: lzBody(rows, over) });
const lzImport = (e, rows, over = {}) => call('marketing-import', { e, body: lzBody(rows, { totals: (over.chunkIndex || 0) === 0 ? LZ_TOTALS : undefined, ...over }) });
const LZE0 = { newSubscribed: 0, withdrawn: 0, updated: 0, unchanged: 0, kept: 0, olderExport: 0, skippedNoConsent: 0, skippedNoEmail: 0, skippedBadEmail: 0 };
const LZS0 = { newSubscribed: 0, withdrawn: 0, updated: 0, unchanged: 0, kept: 0, olderExport: 0, skippedNoConsent: 0, skippedNoPhone: 0, skippedBadPhone: 0 };
const LZR0 = { skippedNoContact: 0, skippedNoConsentDate: 0, mergedDuplicates: 0 };
const LZ_WORDS = 'I agree to receive promotional sms/email communication';
const detailOf = (row, col) => JSON.parse(row[col]);
const snapshot = (db) => JSON.stringify(['marketing_contacts', 'sms_contacts', 'marketing_imports'].map(t => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()));
const lzChanges = (side) => side.newSubscribed + side.withdrawn + side.updated;
// A store entry as stored: the row's facts as UTC, and the file's asOf.
const ENTRY = (o) => ({ id: null, consent: true, memberSince: '2025-06-01T14:00:00.000Z', lastPurchase: '2025-07-01T16:00:00.000Z', visits: 3, status: 'active',
  asOf: '2025-07-01T16:00:00.000Z', ...o });

// ── LA: who may run it, and what the request must be ─────────────────────────
await section('LA', async () => {
  const { db, env } = setup();
  const rows = [LZ({ phone: '2605550301', email: 'la@example.com' })];
  const su = await lzPreview(env, rows);
  eq([su.status, su.body?.email?.newSubscribed, su.body?.sms?.newSubscribed], [200, 1, 1], 'LA the superuser\'s Loyalzoo dry run is answered (the control for every refusal below)');
  const sec = await call('marketing-import-preview', { e: env, secret: env.SNAPSHOT_SECRET, body: lzBody(rows) });
  eq([sec.status, sec.body?.code, su.status], [403, 'SESSION_ONLY', 200], 'LA 🛑 the X-Snapshot-Secret is refused for a Loyalzoo file the superuser can run');
  for (const user of ['u-admin', 'u-mgr1', 'u-mgr2', 'u-exec']) {
    const r = await call('marketing-import', { e: env, user, body: lzBody(rows, { totals: LZ_TOTALS }) });
    eq([r.status, r.body?.code, su.status], [403, 'SUPERUSER_ONLY', 200], `LA 🛑 ${user} (not a superuser) is 403 where the superuser is 200`);
  }
  const ref = async (b, why, want) => {
    const r = await call('marketing-import', { e: env, body: b });
    ok(r.status === 400 && want.test(String(r.body?.code || '') + ' ' + String(r.body?.error || '')), `LA the import refuses ${why} (400: ${r.body?.code || r.body?.error})`);
  };
  const base = lzBody(rows, { totals: LZ_TOTALS });
  const { store, ...noStore } = base;
  await ref(noStore, 'a Loyalzoo file with no store', /^STORE_REQUIRED /);
  await ref({ ...base, store: 'BL99' }, 'a store the Hub doesn\'t have', /^STORE_REQUIRED /);
  await ref({ ...base, store: 'bl1' }, 'a store in the wrong case', /^STORE_REQUIRED /);
  await ref({ ...body([SUB('k@example.com')], { totals: TOTALS }), store: 'BL1' }, 'a store on a Klaviyo file', /store and asOf go only with a Loyalzoo file/);
  await ref({ ...body([SUB('k@example.com')], { totals: TOTALS }), asOf: '2025-07-01 12:00:00' }, 'an asOf on a Klaviyo file', /store and asOf go only with a Loyalzoo file/);
  const { asOf, ...noAsOf } = base;
  await ref(noAsOf, 'a Loyalzoo file with no asOf', /asOf must be the file's latest Last purchase/);
  await ref({ ...base, asOf: '2025-07-01T12:00:00Z' }, 'an asOf that isn\'t the export\'s time format', /asOf must be the file's latest Last purchase/);
  await ref({ ...base, asOf: '2025-06-30 12:00:00' }, 'a row bought after asOf (asOf must be the whole file\'s latest)', /later than asOf/);
  await ref({ ...base, rows: [{ ...rows[0], dup: 'yes' }] }, 'a dup that is not "", email, phone or both', /dup must be/);
  // Data minimisation: the export's other twelve columns never reach the worker, and it refuses any that do.
  for (const k of ['address', 'birthday', 'comment', 'points', 'creditBalance', 'barcode', 'lifetimePoints', 'totalAmountSpent', 'channel', 'lastCheckIn']) {
    await ref({ ...base, rows: [{ ...rows[0], [k]: 'x' }] }, `a row carrying ${k}`, new RegExp(`Unsupported field: ${k}$`));
  }
  await ref({ ...base, rows: [Object.fromEntries(Object.entries(LZ()).filter(([k]) => k !== 'visits'))] }, 'a row missing a field', /missing or not text: visits/);
  await ref({ ...base, rows: [{ ...LZ(), visits: 3 }] }, 'a value that is not text', /missing or not text: visits/);
  // The source is in the body and the row shape must match it: a Klaviyo row can't go in as Loyalzoo, nor the reverse.
  await ref({ ...base, rows: [SUB('k2@example.com')] }, 'a Klaviyo row sent as Loyalzoo', /Unsupported field: emailConsent/);
  const asK = await call('marketing-import', { e: env, body: body([LZ({ email: 'r@example.com' })], { totals: TOTALS }) });
  const asL = await call('marketing-import-preview', { e: env, body: lzBody([LZ({ email: 'r@example.com' })]) });
  eq([asK.status, /Unsupported field: consent/.test(asK.body?.error), asL.status], [400, true, 200], 'LA the import refuses a Loyalzoo row sent as Klaviyo (the same row as Loyalzoo is accepted)');
  await ref({ ...base, totals: undefined }, 'the import\'s first chunk without totals', /totals \(the dry run's totals\) is required/);
  const dryTotals = await call('marketing-import-preview', { e: env, body: lzBody(rows, { totals: LZ_TOTALS }) });
  ok(dryTotals.status === 400 && /totals goes only/.test(dryTotals.body?.error), 'LA   the dry run refuses totals');
  const refusedLeft = tableCounts(db);
  const okImport = await lzImport(env, rows);
  eq([refusedLeft, okImport.status, tableCounts(db)], [[0, 0, 0], 200, [1, 1, 1]], 'LA 🛑 none of that wrote anything; the superuser\'s import then writes');
});

// ── LI: a customer the Hub doesn't have (§3) ─────────────────────────────────
await section('LI', async () => {
  at('2026-12-16T15:00:00Z');
  const { db, env } = setup();
  const rows = [
    LZ({ id: 'C10001', email: 'Both.Kinds@Example.com', phone: '2605550311', firstName: 'Lee', lastName: 'Sample', memberSince: '2025-06-01 10:00:00',
      lastPurchase: '2025-07-01 12:00:00', visits: '12', status: 'vip' }),
    LZ({ phone: '2605550312', email: '' }),                                  // texts only
    LZ({ phone: '', email: 'email.only@example.com', status: '', visits: '', lastPurchase: '' }),
    LZ({ phone: '2605550313', email: 'said.no@example.com', consent: 'false', memberSince: '' }),   // consent false: nothing
    LZ({ phone: '', email: '' }),                                            // neither
    LZ({ phone: '260555031', email: 'not-an-email' }),                       // neither usable
    LZ({ phone: '12605550314', email: 'eleven@example.com' }),               // 11 digits starting with 1
  ];
  const wantE = { ...LZE0, newSubscribed: 3, skippedNoConsent: 1, skippedNoEmail: 2, skippedBadEmail: 1 };
  const wantS = { ...LZS0, newSubscribed: 3, skippedNoConsent: 1, skippedNoPhone: 2, skippedBadPhone: 1 };
  const p = await lzPreview(env, rows);
  eq([p.status, p.body?.email, p.body?.sms, p.body?.rows, p.body?.unknown], [200, wantE, wantS, { ...LZR0, skippedNoContact: 2 }, []],
    'LI the dry run: new subscribed, no consent, no / bad email and phone, and 2 rows with neither a usable phone nor email');
  eq(Object.keys(p.body || {}), ['ok', 'chunkIndex', 'email', 'sms', 'rows', 'unknown'], 'LI   counts only, in one shape');
  eq([p.status, tableCounts(db)], [200, [0, 0, 0]], 'LI 🛑 the dry run answers and writes nothing');
  const r = await lzImport(env, rows);
  eq([r.status, r.body?.email, r.body?.sms, r.body?.rows], [200, wantE, wantS, { ...LZR0, skippedNoContact: 2 }], 'LI   the import changes exactly what the dry run said');
  const s = smsRow(db, '+12605550311');
  eq([s.status, s.status_at, s.method, s.source, s.name, s.email, s.external_id], ['subscribed', '2025-06-01T14:00:00.000Z', 'LOYALZOO_SIGNUP', 'loyalzoo', 'Lee Sample', 'both.kinds@example.com', null],
    'LI 🔑 a phone: subscribed at Member since (10 AM Eastern in June is 14:00 UTC), LOYALZOO_SIGNUP, source loyalzoo, name and email');
  eq(detailOf(s, 'method_detail'), { consentText: LZ_WORDS, loyalzoo: { BL1: ENTRY({ id: 'C10001', visits: 12, status: 'vip' }) } },
    'LI 🔑   method_detail: the consent wording and this store\'s facts, with the file\'s asOf, nothing else');
  const e = contact(db, 'both.kinds@example.com');
  eq([e.source, e.consent_text, e.consented_at, e.store, e.unsubscribed_at, e.suppressed_reason, e.name, e.external_id],
    ['loyalzoo', LZ_WORDS, '2025-06-01T14:00:00.000Z', 'BL1', null, null, 'Lee Sample', null], 'LI 🔑 an email: source loyalzoo, the exact consent wording, consented at Member since, store BL1');
  eq(detailOf(e, 'source_detail'), { loyalzoo: detailOf(s, 'method_detail').loyalzoo }, 'LI   source_detail: { loyalzoo: { BL1: … } }');
  ok(db.prepare('SELECT email, unsubscribe_token_hash FROM marketing_contacts').all().every(x => x.unsubscribe_token_hash === sha(unsubToken(x.email))),
    'LI 🔑 every new email row stores the hash of ticketUnsubToken(email), as Phase 1 and 2 do');
  eq(detailOf(contact(db, 'email.only@example.com'), 'source_detail').loyalzoo.BL1, { id: contact(db, 'email.only@example.com') && JSON.parse(contact(db, 'email.only@example.com').source_detail).loyalzoo.BL1.id,
    consent: true, memberSince: '2025-06-01T14:00:00.000Z', lastPurchase: null, visits: null, status: null, asOf: '2025-07-01T16:00:00.000Z' }, 'LI   blank Last purchase, Visits and Status are kept as null');
  eq([smsRow(db, '+12605550314')?.status, contact(db, 'eleven@example.com')?.store], ['subscribed', 'BL1'], 'LI   11 digits starting with 1 is a US number');
  ok(!smsRow(db, '+12605550313') && !contact(db, 'said.no@example.com'), 'LI 🛑 L1: consent false adds no one');
  eq(tableCounts(db), [3, 3, 1], 'LI   3 emails, 3 phones, one audit row');
});

// ── LE: phones are E.164 with the NANP check; anything else is skipped and counted (L4) ──
await section('LE', async () => {
  const { db, env } = setup();
  const good = [['2605550321', '+12605550321'], ['12605550322', '+12605550322'], ['(260)555-0323', '+12605550323'], ['+12605550324', '+12605550324']];
  const bad = ['260555032', '22605550325', '1605550326', '2601550327', '10605550328', '02605550329', '1260555032', '260-555-0330', '555-0331', '+1260555033'];
  const rows = [...good.map(([p]) => LZ({ phone: p })), ...bad.map(p => LZ({ phone: p }))];
  eq((await lzImport(env, rows)).body?.sms, { ...LZS0, newSubscribed: good.length, skippedBadPhone: bad.length }, `LE ${good.length} good, ${bad.length} bad`);
  eq(good.map(([, e]) => smsRow(db, e)?.status), good.map(() => 'subscribed'), `LE good: ${good.map(([p, e]) => `${p} → ${e}`).join(', ')}`);
  eq(db.prepare('SELECT COUNT(*) n FROM sms_contacts').get().n, good.length, `LE 🛑 skipped: ${bad.join(', ')} (9 digits, 11 not starting with 1, area or exchange starting 0/1, dashes)`);
});

// ── LT: Eastern wall time → UTC, across both clock changes ────────────────────
await section('LT', async () => {
  const { db, env } = setup();
  const cases = [
    ['2026-03-08 01:30:00', '2026-03-08T06:30:00.000Z', 'spring forward: 1:30 AM is still EST (UTC-5)'],
    ['2026-03-08 03:30:00', '2026-03-08T07:30:00.000Z', '…3:30 AM the same morning is EDT (UTC-4): one real hour later'],
    ['2026-03-08 02:30:00', '2026-03-08T07:30:00.000Z', '…2:30 AM never happened: read as 3:30 EDT'],
    ['2026-11-01 00:30:00', '2026-11-01T04:30:00.000Z', 'fall back: 12:30 AM is EDT'],
    ['2026-11-01 01:30:00', '2026-11-01T05:30:00.000Z', '…1:30 AM happens twice: the first, EDT'],
    ['2026-11-01 03:00:00', '2026-11-01T08:00:00.000Z', '…3:00 AM is EST'],
    ['2025-12-31 22:00:00', '2026-01-01T03:00:00.000Z', '10 PM on New Year\'s Eve is the new year in UTC'],
    ['2025-07-04 23:59:59', '2025-07-05T03:59:59.000Z', 'seconds are kept'],
  ];
  const rows = cases.map(([t], i) => LZ({ phone: `26055503${40 + i}`, memberSince: t, lastPurchase: t }));
  eq((await lzImport(env, rows)).body?.sms?.newSubscribed, cases.length, 'LT (all imported)');
  cases.forEach(([t, want, why], i) => {
    const s = smsRow(db, `+126055503${40 + i}`);
    eq([s?.status_at, s && detailOf(s, 'method_detail').loyalzoo.BL1.lastPurchase], [want, want], `LT ${t} → ${want}: ${why}`);
  });
});

// ── LW: withdraw only Loyalzoo's own; several stores; the latest-purchase store (L2, L5) ──
await section('LW', async () => {
  at('2026-12-16T15:00:00Z');
  const { db, env } = setup();
  const P = '+12605550351', E = 'two.stores@example.com';
  const person = (over) => LZ({ phone: '2605550351', email: E, ...over });
  // BL1: consented, last bought in August.
  await lzImport(env, [person({ id: 'BL1-77', lastPurchase: '2025-08-01 12:00:00' })], { fileSha256: sha('bl1-a') });
  eq([smsRow(db, P).status, contact(db, E).store], ['subscribed', 'BL1'], 'LW BL1 says yes: subscribed, home store BL1');
  // BL4: the same person never ticked the box there, and bought later.
  at('2026-12-16T15:10:00Z');
  const bl4 = [person({ id: 'BL4-9', consent: 'false', lastPurchase: '2025-09-15 18:30:00', visits: '1', status: 'new' })];
  const p4 = await lzPreview(env, bl4, { store: 'BL4', fileSha256: sha('bl4-a') });
  eq([p4.body?.email, p4.body?.sms], [{ ...LZE0, updated: 1 }, { ...LZS0, updated: 1 }], 'LW BL4 says no, BL1 still yes: the dry run says "updated", not withdrawn');
  await lzImport(env, bl4, { store: 'BL4', fileSha256: sha('bl4-a') });
  const s1 = smsRow(db, P), e1 = contact(db, E);
  eq([s1.status, s1.status_at, s1.method, e1.unsubscribed_at, e1.consented_at], ['subscribed', '2025-06-01T14:00:00.000Z', 'LOYALZOO_SIGNUP', null, '2025-06-01T14:00:00.000Z'],
    'LW 🔑 multi-store: true at one store and false at another stays subscribed, its consent time untouched');
  eq(Object.entries(detailOf(s1, 'method_detail').loyalzoo).map(([k, v]) => [k, v.id, v.consent]), [['BL1', 'BL1-77', true], ['BL4', 'BL4-9', false]],
    'LW 🔑 L5: one row, every store\'s Customer ID and consent kept');
  eq(e1.store, 'BL4', 'LW 🔑 decision 4: the home store is the one with the latest purchase (BL4, September)');
  eq(detailOf(e1, 'source_detail').loyalzoo, detailOf(s1, 'method_detail').loyalzoo, 'LW   the email holds the same stores');
  // An older purchase at a third store doesn't move it.
  await lzImport(env, [person({ id: 'BL16-3', lastPurchase: '2025-01-02 09:00:00' })], { store: 'BL16', fileSha256: sha('bl16-a') });
  eq([contact(db, E).store, Object.keys(detailOf(smsRow(db, P), 'method_detail').loyalzoo)], ['BL4', ['BL1', 'BL4', 'BL16']], 'LW   an older purchase at BL16 leaves BL4 home; three stores kept, in store order');
  // BL1's next export: they unticked. BL16 still says yes: subscribed.
  await lzImport(env, [person({ id: 'BL1-77', consent: 'false', lastPurchase: '2025-08-01 12:00:00' })], { fileSha256: sha('bl1-b') });
  eq(smsRow(db, P).status, 'subscribed', 'LW   BL1 now no, BL16 yes: still subscribed');
  // BL16's next export: no. No store says yes any more: Loyalzoo withdraws its own subscription (decision 2).
  at('2026-12-16T16:00:00Z');
  const last = [person({ id: 'BL16-3', consent: 'false', lastPurchase: '2025-01-02 09:00:00' })];
  const pw = await lzPreview(env, last, { store: 'BL16', fileSha256: sha('bl16-b') });
  eq([pw.body?.email, pw.body?.sms], [{ ...LZE0, withdrawn: 1 }, { ...LZS0, withdrawn: 1 }], 'LW the last consenting store goes false: the dry run says withdrawn');
  const iw = await lzImport(env, last, { store: 'BL16', fileSha256: sha('bl16-b') });
  eq([iw.body?.email, iw.body?.sms], [pw.body?.email, pw.body?.sms], 'LW   the import agrees');
  const s2 = smsRow(db, P), e2 = contact(db, E);
  eq([s2.status, s2.status_at, s2.method], ['unsubscribed', '2026-12-16T16:00:00.000Z', 'LOYALZOO_CONSENT_WITHDRAWN'], 'LW 🔑 L2 phone: unsubscribed now, LOYALZOO_CONSENT_WITHDRAWN');
  eq([e2.unsubscribed_at, detailOf(e2, 'source_detail').loyalzooWithdrawnAt, e2.consent_text, e2.consented_at],
    ['2026-12-16T16:00:00.000Z', '2026-12-16T16:00:00.000Z', LZ_WORDS, '2025-06-01T14:00:00.000Z'], 'LW 🔑 L2 email: unsubscribed now, marked as Loyalzoo\'s withdrawal, consent words and time kept');
  // 🛑 Decision A (2026-12-16): Loyalzoo never subscribes anyone again. A store saying yes after a withdrawal is recorded only.
  at('2026-12-16T17:00:00Z');
  const again = [person({ id: 'BL4-9', consent: 'true', lastPurchase: '2025-09-15 18:30:00', visits: '2', status: 'active' })];
  const pr = await lzPreview(env, again, { store: 'BL4', fileSha256: sha('bl4-b') });
  eq([pr.status, pr.body?.email, pr.body?.sms], [200, { ...LZE0, kept: 1 }, { ...LZS0, kept: 1 }], 'LW 🛑 a store says yes again after the withdrawal: the dry run says kept, not subscribed');
  await lzImport(env, again, { store: 'BL4', fileSha256: sha('bl4-b') });
  const s3 = smsRow(db, P), e3 = contact(db, E);
  eq([s3.status, s3.status_at, s3.method, detailOf(s3, 'method_detail').loyalzoo.BL4.consent], ['unsubscribed', '2026-12-16T16:00:00.000Z', 'LOYALZOO_CONSENT_WITHDRAWN', true],
    'LW 🛑   phone: still withdrawn, its withdrawal kept; the store\'s "yes" recorded only');
  eq([e3.unsubscribed_at, e3.consented_at, detailOf(e3, 'source_detail').loyalzooWithdrawnAt], ['2026-12-16T16:00:00.000Z', '2025-06-01T14:00:00.000Z', '2026-12-16T16:00:00.000Z'],
    'LW 🛑   email: still unsubscribed; it comes back only through the website\'s double opt-in');
  // The other order: a "no" before any "yes" adds nothing, so the next "yes" starts the row (only then are stores kept).
  await lzImport(env, [LZ({ phone: '2605550352', consent: 'false', memberSince: '' })], { store: 'BL4', fileSha256: sha('bl4-c') });
  ok(!smsRow(db, '+12605550352'), 'LW   no first, at BL4: no row');
  await lzImport(env, [LZ({ phone: '2605550352' })], { fileSha256: sha('bl1-c'), asOf: '2025-12-01 00:00:00' });
  eq([smsRow(db, '+12605550352')?.status, Object.keys(detailOf(smsRow(db, '+12605550352'), 'method_detail').loyalzoo)], ['subscribed', ['BL1']], 'LW   then yes at BL1: subscribed');
});

// ── LO: the opt-out wins; other sources keep their status (L1, L3) ────────────
await section('LO', async () => {
  at('2026-12-16T18:00:00Z');
  const { db, env } = setup();
  // Klaviyo first, through its own import: a subscribed phone and email, an opted-out phone, a spam complaint.
  await importChunk(env, [
    SUB('klaviyo.fan@example.com', { phone: '2605550361', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-01-01 10:00:00 EST', smsMethod: 'KLAVIYO_FORM', smsMethodDetail: 'Checkout' }),
    K({ email: 'klaviyo.out@example.com', emailConsent: 'UNSUBSCRIBED', emailConsentAt: '2025-02-02 10:00:00 EST', phone: '2605550362', smsConsent: 'UNSUBSCRIBED',
      smsConsentAt: '2025-02-02 10:00:00 EST', smsMethod: 'TEXT', smsMethodDetail: 'STOP' }),
    SUB('spam@example.com', { suppressions: '["SPAM_COMPLAINT"]', suppressionsAt: '["2025-03-03 10:00:00 EST"]' }),
  ], { fileSha256: sha('klaviyo-first') });
  // A bin ticket's contact (no source_detail), one opted out, and a Klaviyo row whose source_detail isn't JSON.
  const seed = db.prepare(`INSERT INTO marketing_contacts (email, source, store, ticket_order_id, consent_text, consented_at, unsubscribe_token_hash, unsubscribed_at, source_detail, updated_at)
    VALUES (?, ?, 'BL1', 7, 'Email me Bargain Lane deals', '2026-12-04T14:00:00.000Z', ?, ?, ?, '2026-12-04T14:00:00.000Z')`);
  seed.run('ticket.fan@example.com', 'bin_tickets', 'h1', null, null);
  seed.run('ticket.out@example.com', 'bin_tickets', 'h2', '2026-12-05T00:00:00.000Z', null);
  seed.run('odd.detail@example.com', 'klaviyo', 'h3', null, 'not json');
  // Loyalzoo's own rows, opted out some other way: a phone that texted STOP, an email unsubscribed by its link, a bounce.
  await lzImport(env, [LZ({ phone: '2605550363', email: 'lz.link@example.com' }), LZ({ email: 'lz.bounce@example.com' })], { fileSha256: sha('lz-first') });
  db.prepare("UPDATE sms_contacts SET status = 'unsubscribed', status_at = '2026-12-10T00:00:00.000Z', method = 'TEXT', updated_at = 'x' WHERE phone = '+12605550363'").run();
  const unsub = await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/unsubscribe', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Site-Key': SITE_KEY }, body: JSON.stringify({ token: unsubToken('lz.link@example.com'), confirm: true }) }), env, ctx);
  eq((await unsub.json())?.unsubscribed, true, 'LO (lz.link@example.com unsubscribed through its email link, the real route)');
  db.prepare("UPDATE marketing_contacts SET suppressed_reason = 'HARD_BOUNCE', suppressed_at = '2026-12-11T00:00:00.000Z' WHERE email = 'lz.bounce@example.com'").run();
  const before = Object.fromEntries(db.prepare('SELECT * FROM marketing_contacts').all().map(x => [x.email, x]));
  const beforeP = Object.fromEntries(db.prepare('SELECT * FROM sms_contacts').all().map(x => [x.phone, x]));

  at('2026-12-16T19:00:00Z');
  const rows = [
    LZ({ phone: '2605550361', email: 'klaviyo.fan@example.com', consent: 'false', memberSince: '' }),    // Klaviyo subscribed, Loyalzoo no
    LZ({ phone: '2605550362', email: 'klaviyo.out@example.com' }),                                       // Klaviyo opted out, Loyalzoo yes
    LZ({ email: 'spam@example.com' }),
    LZ({ email: 'ticket.fan@example.com', consent: 'false', memberSince: '' }),
    LZ({ email: 'ticket.out@example.com' }),
    LZ({ email: 'odd.detail@example.com', consent: 'false', memberSince: '' }),
    LZ({ phone: '2605550363', email: 'lz.link@example.com', lastPurchase: '2025-11-11 11:00:00' }),     // STOPped / unsubscribed, Loyalzoo yes
    LZ({ email: 'lz.bounce@example.com', consent: 'false', memberSince: '' }),                         // bounced, Loyalzoo no
  ];
  const wantE = { ...LZE0, kept: 8 }, wantS = { ...LZS0, kept: 3, skippedNoPhone: 5 };
  eq([(await lzPreview(env, rows, { fileSha256: sha('lz-second') })).body?.email, (await lzPreview(env, rows, { fileSha256: sha('lz-second') })).body?.sms], [wantE, wantS],
    'LO the dry run: every one kept as it is');
  const r = await lzImport(env, rows, { fileSha256: sha('lz-second') });
  eq([r.body?.email, r.body?.sms], [wantE, wantS], 'LO   the import agrees');
  const ran = r.status === 200 && r.body?.email?.kept === 8;   // every "untouched" below is by an import that ran
  const after = (e) => contact(db, e), STATUS = ['source', 'consent_text', 'consented_at', 'unsubscribed_at', 'suppressed_reason', 'suppressed_at', 'store', 'name', 'unsubscribe_token_hash'];
  const sameCols = (e, cols) => ran && cols.every(c => after(e)[c] === before[e][c]);
  ok(ran && JSON.stringify(smsRow(db, '+12605550361')) === JSON.stringify(beforeP['+12605550361']), 'LO 🛑 decision 2: a Klaviyo-subscribed phone, Loyalzoo says no: the row is untouched, byte for byte');
  ok(ran && JSON.stringify(smsRow(db, '+12605550362')) === JSON.stringify(beforeP['+12605550362']), 'LO 🛑 L3: a Klaviyo opt-out, Loyalzoo says yes: untouched, still opted out (its method_detail stays Klaviyo\'s text)');
  ok(sameCols('klaviyo.fan@example.com', STATUS), 'LO 🛑 a Klaviyo-subscribed email, Loyalzoo says no: still subscribed, its consent and source kept');
  eq(detailOf(after('klaviyo.fan@example.com'), 'source_detail'), { ...JSON.parse(before['klaviyo.fan@example.com'].source_detail),
    loyalzoo: { BL1: ENTRY({ id: rows[0].id, consent: false, memberSince: null, asOf: '2025-11-11T16:00:00.000Z' }) } },
  'LO   …and Loyalzoo\'s store details are merged into its source_detail, Klaviyo\'s keys kept');
  ok(sameCols('klaviyo.out@example.com', STATUS) && after('klaviyo.out@example.com').unsubscribed_at, 'LO 🛑 L3: a Klaviyo opt-out, Loyalzoo says yes: still opted out');
  ok(ran && JSON.stringify(after('spam@example.com')) === JSON.stringify(before['spam@example.com']), 'LO 🛑 a SPAM_COMPLAINT row is never touched, not even its source_detail');
  ok(sameCols('ticket.fan@example.com', STATUS) && !after('ticket.fan@example.com').unsubscribed_at, 'LO 🛑 L1: a bin ticket\'s subscriber, Loyalzoo says no: still subscribed, the ticket\'s words and store kept');
  eq(Object.keys(detailOf(after('ticket.fan@example.com'), 'source_detail')), ['loyalzoo'], 'LO   (its empty source_detail now holds the store details)');
  ok(sameCols('ticket.out@example.com', STATUS) && after('ticket.out@example.com').unsubscribed_at === '2026-12-05T00:00:00.000Z', 'LO 🛑 a bin ticket\'s opt-out, Loyalzoo says yes: still opted out');
  ok(ran && JSON.stringify(after('odd.detail@example.com')) === JSON.stringify(before['odd.detail@example.com']), 'LO   a source_detail that isn\'t JSON is left as it is');
  const stopped = smsRow(db, '+12605550363');
  eq([stopped.status, stopped.status_at, stopped.method], ['unsubscribed', '2026-12-10T00:00:00.000Z', 'TEXT'],
    'LO 🛑 L3: Loyalzoo\'s own phone that texted STOP, Loyalzoo says yes: still unsubscribed, the STOP\'s time and method kept');
  eq(detailOf(stopped, 'method_detail').loyalzoo.BL1.lastPurchase, '2025-11-11T16:00:00.000Z', 'LO   …its store details recorded');
  ok(sameCols('lz.link@example.com', ['source', 'consent_text', 'consented_at', 'unsubscribed_at']) && after('lz.link@example.com').unsubscribed_at,
    'LO 🛑 L3: Loyalzoo\'s own email unsubscribed by its link, Loyalzoo says yes: still unsubscribed');
  ok(!('loyalzooWithdrawnAt' in detailOf(after('lz.link@example.com'), 'source_detail')), 'LO   (it never carried Loyalzoo\'s withdrawal mark)');
  const b2 = after('lz.bounce@example.com');
  eq([b2.unsubscribed_at, b2.suppressed_reason], [null, 'HARD_BOUNCE'], 'LO 🛑 a suppressed Loyalzoo email, Loyalzoo says no: not withdrawn over its suppression, still suppressed');
  // Withdrawal leaves another writer's opt-out alone too: Loyalzoo says no to the STOPped phone.
  await lzImport(env, [LZ({ phone: '2605550363', consent: 'false', memberSince: '' })], { fileSha256: sha('lz-third'), asOf: '2025-12-01 00:00:00' });
  eq([smsRow(db, '+12605550363').status_at, smsRow(db, '+12605550363').method], ['2026-12-10T00:00:00.000Z', 'TEXT'], 'LO 🛑   a later "no" does not overwrite the STOP with a withdrawal');
});

// ── LD: one phone or email twice in a file merges (L5) ────────────────────────
await section('LD', async () => {
  const { db, env } = setup();
  const rows = [
    LZ({ id: 'A1', phone: '2605550371', email: 'share@example.com' }), LZ({ id: 'A2', phone: '(260)555-0371', email: 'SHARE@example.com', consent: 'false', memberSince: '' }),
    LZ({ id: 'B1', phone: '2605550372', consent: 'false', memberSince: '' }), LZ({ id: 'B2', phone: '+12605550372' }),
    LZ({ id: 'C1', email: 'same@example.com', visits: '1' }), LZ({ id: 'C2', email: 'Same@Example.com', visits: '9' }),
  ];
  const p = await lzPreview(env, rows);
  eq([p.body?.email, p.body?.sms, p.body?.rows], [{ ...LZE0, newSubscribed: 1, skippedNoConsent: 1, skippedNoEmail: 2 }, { ...LZS0, skippedNoConsent: 2, skippedNoPhone: 2 },
    { ...LZR0, mergedDuplicates: 3 }], 'LD two rows of one phone or email count once, consent false outranks true either way round, and the 3 merged away are counted');
  const ld = await lzImport(env, rows);
  ok(ld.status === 200 && !!contact(db, 'same@example.com') && !smsRow(db, '+12605550371') && !smsRow(db, '+12605550372') && !contact(db, 'share@example.com'), 'LD 🛑 a "no" for the same phone or email is never outvoted by a "yes"');
  eq(JSON.parse(contact(db, 'same@example.com').source_detail).loyalzoo.BL1.id, 'C1', 'LD   two "yes" rows: the first is kept');
});

// ── LU: a value the import doesn't know (refused whole) ───────────────────────
await section('LU', async () => {
  const { db, env } = setup();
  const okRows = [LZ({ phone: '2605550381', email: 'fine@example.com' })];
  const cases = [
    [LZ({ phone: '2605550382', consent: 'yes' }), 'consent', 'yes'],
    [LZ({ phone: '2605550383', consent: 'TRUE' }), 'consent', 'TRUE'],
    [LZ({ phone: '2605550384', consent: '' }), 'consent', ''],
    [LZ({ phone: '2605550389', lastPurchase: '2025-13-01 10:00:00' }), 'lastPurchase', '2025-13-01 10:00:00'],
    [LZ({ phone: '2605550386', lastPurchase: '2025-06-01T10:00:00Z' }), 'lastPurchase', '(not shown: not a date)'],
    [LZ({ phone: '2605550390', visits: '3.5' }), 'visits', '(not shown: not a whole number)'],
    [LZ({ phone: '2605550391', visits: '2605550391' }), 'visits', '(not shown: not a whole number)'],
    [LZ({ phone: '2605550392', status: 'gold' }), 'status', 'gold'],
    [LZ({ phone: '2605550393', status: 'Quinn', firstName: 'Quinn' }), 'status', '(not shown: not a status word)'],
    [LZ({ phone: '2605550394', status: 'leak@example.com' }), 'status', '(not shown: not a status word)'],
  ];
  for (const [row, field, value] of cases) {
    const p = await lzPreview(env, [...okRows, row]);
    eq([p.status, p.body?.unknown], [200, [{ field, value, count: 1 }]], `LU the dry run lists ${field} = ${JSON.stringify(value)}`);
    const n0 = changes(db);
    const r = await lzImport(env, [...okRows, row]);
    eq([r.status, r.body?.code, r.body?.unknown, changes(db) - n0, tableCounts(db)], [422, 'UNKNOWN_VALUES', [{ field, value, count: 1 }], 0, [0, 0, 0]],
      'LU 🛑   the import refuses the chunk whole: not even the good row or the file\'s row is written');
  }
  // Control: consent false with no Member since is fine (no consent to date).
  eq((await lzPreview(env, [LZ({ phone: '2605550395', consent: 'false', memberSince: '' })])).body?.unknown, [], 'LU   (control: a "no" needs no Member since)');
});

// ── LR: replay, the same file for another store, the audit row, the summary, the parameter limit (L6) ──
await section('LR', async () => {
  at('2026-12-16T20:00:00Z');
  const { db, env } = setup();
  const FILE = sha('synthetic-loyalzoo-export-r');
  const chunks = [
    [LZ({ phone: '2605550401', email: 'r1@example.com' }), LZ({ phone: '2605550402', consent: 'false', memberSince: '' }), LZ({ email: 'r3@example.com' })],
    [LZ({ phone: '2605550404', email: 'r4@example.com', status: 'slipping_away' }), LZ({ phone: '', email: '' }), LZ({ phone: '2605550406' })],
  ];
  const sum = (list, side) => list.reduce((a, r) => { for (const [k, v] of Object.entries(r.body[side])) a[k] = (a[k] || 0) + v; return a; }, {});
  const asOf = lzAsOf(chunks.flat());   // one asOf for the whole file, on every chunk
  const dry = [];
  for (let i = 0; i < 2; i++) dry.push(await lzPreview(env, chunks[i], { fileSha256: FILE, chunkIndex: i, chunkCount: 2, asOf }));
  const totals = { email: sum(dry, 'email'), sms: sum(dry, 'sms'), rows: sum(dry, 'rows') };
  const imp = [await lzImport(env, chunks[0], { fileSha256: FILE, chunkIndex: 0, chunkCount: 2, totals, asOf })];
  const auditRow = (store) => db.prepare('SELECT * FROM marketing_imports WHERE file_sha256 = ?').get(`${FILE}:${store}`);
  eq([auditRow('BL1')?.source, JSON.parse(auditRow('BL1')?.counts_json || 'null'), auditRow('BL1')?.started_by, auditRow('BL1')?.finished_at],
    ['loyalzoo', { asOf: '2025-07-01T16:00:00.000Z', totals }, 'bhoward@bargainlane.com', null],
    'LR 🔑 chunk 0 writes the audit row, keyed "<file sha256>:BL1": the file\'s asOf (UTC) and the dry run\'s totals, who; not finished');
  at('2026-12-16T20:01:00Z');
  imp.push(await lzImport(env, chunks[1], { fileSha256: FILE, chunkIndex: 1, chunkCount: 2, asOf }));
  eq(auditRow('BL1')?.finished_at, '2026-12-16T20:01:00.000Z', 'LR   the last chunk finishes it');
  eq([sum(imp, 'email'), sum(imp, 'sms'), sum(imp, 'rows')], [totals.email, totals.sms, totals.rows], 'LR   the import\'s counts equal the dry run\'s');
  // E1: the summary.
  const s = (await call('marketing-contacts-summary', { e: env })).body;
  eq([s?.email?.subscribed, s?.email?.bySource, s?.sms?.subscribed], [totals.email.newSubscribed, { loyalzoo: totals.email.newSubscribed }, totals.sms.newSubscribed],
    'LR   the summary counts what the dry run said');
  eq(s?.imports, [{ file: FILE.slice(0, 12), source: 'loyalzoo', store: 'BL1', startedBy: 'bhoward@bargainlane.com', startedAt: '2026-12-16T20:00:00.000Z', finishedAt: '2026-12-16T20:01:00.000Z' }],
    'LR   and lists the file by its own first 12 hex, with its store');
  // L6: every chunk again, later, with other totals: nothing changes.
  at('2026-12-16T20:30:00Z');
  const n0 = changes(db), snap = snapshot(db);
  const again = [];
  for (let i = 0; i < 2; i++) again.push(await lzImport(env, chunks[i], { fileSha256: FILE, chunkIndex: i, chunkCount: 2, asOf, ...(i === 0 ? { totals: { other: 1 } } : {}) }));
  eq(changes(db) - n0, 0, 'LR 🛑 L6: replaying every chunk changes 0 rows');
  ok(snapshot(db) === snap, 'LR   (the tables are byte-identical, the audit row included)');
  ok(again.every(r => r.status === 200 && lzChanges(r.body.email) === 0 && lzChanges(r.body.sms) === 0), 'LR   each replay reports nothing new, withdrawn or updated');
  const dry2 = [];
  for (let i = 0; i < 2; i++) dry2.push(await lzPreview(env, chunks[i], { fileSha256: FILE, chunkIndex: i, chunkCount: 2, asOf }));
  eq([lzChanges(sum(dry2, 'email')), lzChanges(sum(dry2, 'sms'))], [0, 0], 'LR 🔑 a second dry run shows 0 changes');
  // 🛑 Decision C (2026-12-16): one file, one store. The same bytes picked for another store are refused, dry run and import.
  at('2026-12-16T21:00:00Z');
  const n1 = changes(db);
  const wrongDry = await lzPreview(env, chunks[0], { store: 'BL4', fileSha256: FILE, chunkIndex: 0, chunkCount: 2, asOf });
  const wrongImp = await lzImport(env, chunks[0], { store: 'BL4', fileSha256: FILE, chunkIndex: 0, chunkCount: 2, totals, asOf });
  eq([wrongDry.status, wrongDry.body?.code, wrongDry.body?.store, wrongImp.status, wrongImp.body?.code, changes(db) - n1, !!auditRow('BL4')],
    [409, 'FILE_FOR_ANOTHER_STORE', 'BL1', 409, 'FILE_FOR_ANOTHER_STORE', 0, false], 'LR 🛑 the same file for BL4: 409 FILE_FOR_ANOTHER_STORE (naming BL1) in the dry run and the import; nothing written');
  eq(Object.keys(JSON.parse(smsRow(db, '+12605550401').method_detail).loyalzoo), ['BL1'], 'LR   (the phone holds BL1 only)');
  eq((await call('marketing-contacts-summary', { e: env })).body?.imports?.map(x => [x.file, x.store]), [[FILE.slice(0, 12), 'BL1']], 'LR   the summary lists the one import');
  // 500 rows, each with a phone and an email, on rows already in the Hub (the update path binds the most): under D1's 100.
  const big = Array.from({ length: 500 }, (_, i) => LZ({ phone: `317555${String(i).padStart(4, '0')}`, email: `big${i}@example.com`, consent: i % 3 ? 'true' : 'false', memberSince: i % 3 ? '2025-06-01 10:00:00' : '' }));
  await lzImport(env, big, { fileSha256: sha('lz-big') });
  const big2 = big.map((r, i) => ({ ...r, consent: i % 3 ? 'false' : 'true', memberSince: '2025-06-01 10:00:00', visits: '4' }));
  const rec = recordStatements(env);
  eq((await lzPreview(env, big2, { fileSha256: sha('lz-big-2') })).status, 200, 'LR (500 rows: the dry run)');
  const bi = await lzImport(env, big2, { fileSha256: sha('lz-big-2') });
  eq([bi.status, bi.body?.sms?.withdrawn, bi.body?.sms?.newSubscribed], [200, 333, 167], 'LR (500 rows: the import withdraws and inserts)');
  const most = Math.max(...rec.map(q => (q.match(/\?/g) || []).length));
  ok(most > 0 && most < 100, `LR 🛑 the most parameters one statement binds: ${most} (D1 allows 100)`);
  ok(!rec.some(q => /IN\s*\(\s*\?\s*,/.test(q)), 'LR   no IN (?, ?, …) list');
  eq(nestedScans(db, rec), [], 'LR   no nested full scans');
});

// ═════ The review of 2026-12-16 (each case reproduced against the first build; decisions A–E in plan §7) ═════
const unsubscribeLink = async (e, email) => (await (await worker.fetch(new Request('https://api.retjghub.com/public/v1/tickets/unsubscribe', { method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Site-Key': SITE_KEY }, body: JSON.stringify({ token: unsubToken(email), confirm: true }) }), e, ctx)).json());

// ── LXA: findings 1 and 3, decision A: Loyalzoo never subscribes anyone again ──
await section('LXA', async () => {
  at('2026-12-16T15:00:00Z');
  const { db, env } = setup();
  const E = 'came.back@example.com', P = '+12605550501';
  const who = (over) => LZ({ email: E, phone: '2605550501', ...over });
  await lzImport(env, [who()], { fileSha256: sha('xa-bl1-1') });
  at('2026-12-17T15:00:00Z');
  await lzImport(env, [who({ consent: 'false', memberSince: '' })], { fileSha256: sha('xa-bl1-2') });
  eq([contact(db, E).unsubscribed_at, smsRow(db, P).method], ['2026-12-17T15:00:00.000Z', 'LOYALZOO_CONSENT_WITHDRAWN'], 'LXA (Loyalzoo withdrew both)');
  // Then they press Unsubscribe in an old email (the real route): already unsubscribed, so it records nothing new.
  at('2026-12-18T15:00:00Z');
  eq((await unsubscribeLink(env, E))?.unsubscribed, true, 'LXA (the email link answers unsubscribed)');
  // Then another store's file says yes.
  at('2026-12-19T15:00:00Z');
  const yes = [who({ id: 'D9' })];
  const p = await lzPreview(env, yes, { store: 'BL4', fileSha256: sha('xa-bl4') });
  eq([p.status, p.body?.email, p.body?.sms], [200, { ...LZE0, kept: 1 }, { ...LZS0, kept: 1 }], 'LXA 🛑 finding 1: another store\'s yes after a withdrawal: the dry run says kept');
  const r = await lzImport(env, yes, { store: 'BL4', fileSha256: sha('xa-bl4') });
  eq([r.status, contact(db, E).unsubscribed_at, contact(db, E).consented_at, smsRow(db, P).status, smsRow(db, P).method],
    [200, '2026-12-17T15:00:00.000Z', '2025-06-01T14:00:00.000Z', 'unsubscribed', 'LOYALZOO_CONSENT_WITHDRAWN'],
    'LXA 🛑 findings 1 and 3: still unsubscribed, the email\'s opt-out not lost to a re-subscribe; BL4\'s yes recorded only');
  eq(Object.keys(detailOf(contact(db, E), 'source_detail').loyalzoo), ['BL1', 'BL4'], 'LXA   (both stores\' details kept)');
  // The way back is the website's double opt-in: its confirm makes the row "website", out of Loyalzoo's hands.
  db.prepare("UPDATE marketing_contacts SET source = 'website', unsubscribed_at = NULL WHERE email = ?").run(E);
  at('2026-12-20T15:00:00Z');
  const no = await lzImport(env, [who({ consent: 'false', memberSince: '', id: 'D9' })], { store: 'BL4', fileSha256: sha('xa-bl4-2') });
  eq([no.body?.email?.kept, contact(db, E).unsubscribed_at, contact(db, E).source], [1, null, 'website'], 'LXA   a website re-subscription is the website\'s: a later Loyalzoo no keeps it');
});

// ── LXB: finding 2, decision B: never back in time ───────────────────────────
await section('LXB', async () => {
  at('2026-12-16T15:00:00Z');
  const { db, env } = setup();
  const E = 'stale@example.com', P = '+12605550502';
  const dec = [LZ({ email: E, phone: '2605550502' })];                                         // asOf Jul 1 2025
  await lzImport(env, dec, { fileSha256: sha('xb-dec') });
  at('2027-01-16T15:00:00Z');
  await lzImport(env, [LZ({ email: E, phone: '2605550502', consent: 'false', memberSince: '', lastPurchase: '2027-01-10 12:00:00', visits: '5' })], { fileSha256: sha('xb-jan') });
  const snap = snapshot(db), n0 = changes(db);
  at('2027-01-17T15:00:00Z');
  const d = await lzPreview(env, dec, { fileSha256: sha('xb-dec') });
  eq([d.status, d.body?.code, d.body?.store, d.body?.asOf, d.body?.latest], [409, 'OLDER_EXPORT', 'BL1', '2025-07-01T16:00:00.000Z', '2027-01-10T17:00:00.000Z'],
    'LXB 🛑 finding 2: the older December file again: the dry run answers 409 OLDER_EXPORT, with both dates');
  const i = await lzImport(env, dec, { fileSha256: sha('xb-dec') });
  eq([i.status, i.body?.code, changes(db) - n0, snapshot(db) === snap], [409, 'OLDER_EXPORT', 0, true], 'LXB 🛑   and so does the import: nothing written, still withdrawn');
  ok(d.status === 409 && i.status === 409 && !/stale@|2605550502|555/.test(d.text + i.text), 'LXB   (the refusal names no address or number)');
  eq((await lzPreview(env, dec, { store: 'BL4', fileSha256: sha('xb-dec-bl4') })).status, 200, 'LXB   (control: another store\'s first file is not held to BL1\'s date)');
  // Row by row too: a newer file only part imported (chunk 0 of 2, not finished) still protects the rows it wrote.
  const E2 = 'newer.row@example.com';
  await lzImport(env, [LZ({ email: E2, lastPurchase: '2027-01-12 12:00:00' })], { fileSha256: sha('xb-e2') });
  at('2027-02-02T15:00:00Z');
  const half = await lzImport(env, [LZ({ email: E2, consent: 'false', memberSince: '', lastPurchase: '2027-02-01 12:00:00' })],
    { fileSha256: sha('xb-feb'), chunkCount: 2, asOf: '2027-02-01 12:00:00' });
  eq([half.body?.email?.withdrawn, contact(db, E2).unsubscribed_at], [1, '2027-02-02T15:00:00.000Z'], 'LXB (February\'s chunk 1 of 2 withdrew it; that import is not finished)');
  const mid = [LZ({ email: E2, lastPurchase: '2027-01-20 12:00:00' })];
  const pm = await lzPreview(env, mid, { fileSha256: sha('xb-mid') });
  eq([pm.status, pm.body?.email], [200, { ...LZE0, olderExport: 1 }], 'LXB 🛑 a mid-January file passes the file check (no finished import is newer) but its row is counted olderExport');
  const n1 = changes(db);
  const im = await lzImport(env, mid, { fileSha256: sha('xb-mid') });
  eq([im.body?.email?.olderExport, detailOf(contact(db, E2), 'source_detail').loyalzoo.BL1.asOf], [1, '2027-02-01T17:00:00.000Z'],
    'LXB 🛑   and the import leaves February\'s facts as they are');
  eq(changes(db) - n1, 2, 'LXB   (only its audit row was written: started and finished)');
});

// ── LXC: one file, one store (decision C) ────────────────────────────────────
await section('LXC', async () => {
  at('2026-12-16T15:00:00Z');
  const { db, env } = setup();
  const P = '+12605550503';
  await lzImport(env, [LZ({ phone: '2605550503' })], { fileSha256: sha('xc-bl1-dec') });
  const wrong = await lzImport(env, [LZ({ phone: '2605550503' })], { store: 'BL4', fileSha256: sha('xc-bl1-dec') });
  eq([wrong.status, wrong.body?.code, wrong.body?.store, Object.keys(detailOf(smsRow(db, P), 'method_detail').loyalzoo)], [409, 'FILE_FOR_ANOTHER_STORE', 'BL1', ['BL1']],
    'LXC 🛑 BL1\'s file picked as BL4: refused (409 FILE_FOR_ANOTHER_STORE), no BL4 entry made');
  at('2027-01-16T15:00:00Z');
  await lzImport(env, [LZ({ phone: '2605550503', consent: 'false', memberSince: '', lastPurchase: '2025-08-01 12:00:00' })], { fileSha256: sha('xc-bl1-jan') });
  eq([smsRow(db, P).status, smsRow(db, P).method], ['unsubscribed', 'LOYALZOO_CONSENT_WITHDRAWN'], 'LXC 🛑 so BL1\'s own no next month withdraws it (no stray BL4 yes holding it)');
  eq((await lzPreview(env, [LZ({ phone: '2605550504' })], { store: 'BL4', fileSha256: sha('xc-bl4-own') })).status, 200, 'LXC   (control: BL4\'s own file is fine)');
});

// ── LXD: finding 4, decision D: consent given elsewhere outlives a Loyalzoo no ──
await section('LXD', async () => {
  at('2026-12-16T15:00:00Z');
  const { db, env } = setup();
  db.exec(read('migration-113.sql'));
  const list = ['web.fan', 'web.pending', 'box.fan', 'box.off', 'plain'].map(n => `${n}@example.com`);
  await lzImport(env, list.map(e => LZ({ email: e })), { fileSha256: sha('xd-yes') });
  // A confirmed website signup, under another spelling of the same inbox (+tag), and one never confirmed.
  const sig = db.prepare(`INSERT INTO marketing_signups (email, email_key, store, consent_text, form_version, token_hash, created_at, expires_at, confirmed_at)
    VALUES (?, ?, 'BL1', 'Get Bargain Lane deals.', 'deals-2026-12-15', ?, '2026-12-01T00:00:00.000Z', '2026-12-03T00:00:00.000Z', ?)`);
  sig.run('web.fan+deals@example.com', 'web.fan@example.com', 'tok-1', '2026-12-01T01:00:00.000Z');
  sig.run('web.pending@example.com', 'web.pending@example.com', 'tok-2', null);
  // Bin-ticket orders: one ticked the deals box, one didn't (both confirmed).
  const ord = db.prepare(`INSERT INTO ticket_orders (event_id, qty, name, email, status, form_nonce, token_hash, short_code, marketing_opt_in, created_at, confirmed_at)
    VALUES (1, 1, 'Pat Example', ?, 'confirmed', ?, ?, ?, ?, '2026-12-04T13:00:00.000Z', '2026-12-04T13:01:00.000Z')`);
  ord.run('box.fan@example.com', 'nonce-xd-000001', 'tok-xd-1', 'AB12', 1);
  ord.run('box.off@example.com', 'nonce-xd-000002', 'tok-xd-2', 'AB13', 0);
  at('2027-01-16T15:00:00Z');
  const no = list.map(e => LZ({ email: e, consent: 'false', memberSince: '' }));
  const p = await lzPreview(env, no, { fileSha256: sha('xd-no') });
  eq([p.status, p.body?.email], [200, { ...LZE0, withdrawn: 3, kept: 2 }], 'LXD the dry run: 2 kept (opted in elsewhere), 3 withdrawn');
  await lzImport(env, no, { fileSha256: sha('xd-no') });
  eq(list.map(e => !!contact(db, e).unsubscribed_at), [false, true, false, true, true],
    'LXD 🛑 finding 4: a confirmed website signup (its +tag folded) and a ticked deals box keep the address subscribed; an unconfirmed signup, an unticked box and nothing at all don\'t');
  eq(detailOf(contact(db, 'web.fan@example.com'), 'source_detail').loyalzoo.BL1.consent, false, 'LXD   (the store\'s no is still recorded)');
});

// ── LXE: nit 1, a duplicate the page merged is counted as merged, never as "no phone" / "no email" ──
await section('LXE', async () => {
  const { db, env } = setup();
  const rows = [
    LZ({ id: 'M1', phone: '2605550511', email: 'merge@example.com' }),
    LZ({ id: 'M2', phone: '', email: '', consent: 'false', memberSince: '', dup: 'both' }),
    LZ({ id: 'M3', phone: '', email: 'merge3@example.com', dup: 'phone' }),
    LZ({ id: 'M4', phone: '2605550514', email: '', dup: 'email' }),
    LZ({ id: 'M5', phone: '', email: 'merge5@example.com', dup: 'phone' }),   // as the page sends it: the merged side blank
  ];
  const p = await lzPreview(env, rows);
  eq([p.status, p.body?.email, p.body?.sms, p.body?.rows], [200, { ...LZE0, newSubscribed: 3 }, { ...LZS0, newSubscribed: 2 }, { ...LZR0, mergedDuplicates: 4 }],
    'LXE 🛑 4 merged duplicates, and not one counted as no phone, no email or no contact');
  await lzImport(env, rows);
  ok(!!contact(db, 'merge5@example.com'), 'LXE   the side that wasn\'t merged is used');
  // 🛑 A "dup" naming a side that still has a value is refused whole (review, 2026-12-16): a crafted or broken request
  // can't make a real phone or email be ignored.
  const before = snapshot(db);
  for (const [dup, over] of [['phone', { phone: '2605550516' }], ['email', { email: 'merge6@example.com' }], ['both', { phone: '2605550517' }]]) {
    const r = await lzPreview(env, [LZ({ id: 'M6', consent: 'false', ...over, dup })]);
    eq([r.status, /dup names a side that isn't blank/.test(r.body?.error || '')], [400, true], `LXE 🛑 dup "${dup}" with that side filled in: 400, said why`);
  }
  eq(snapshot(db), before, 'LXE   and nothing was written');
});

// ── LXG: a file dated in the future is refused (review, 2026-12-16) ──
// One mistyped Last purchase would otherwise become the store's asOf and refuse every real export after it.
await section('LXG', async () => {
  const { db, env } = setup();
  const before = snapshot(db);
  for (const asOf of ['2062-01-01 10:00:00', new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 19).replace('T', ' ')]) {
    for (const [what, call] of [['dry run', lzPreview], ['import', lzImport]]) {
      const r = await call(env, [LZ({ phone: '2605550531', lastPurchase: '2025-07-01 12:00:00' })], { asOf });
      eq([r.status, r.body?.code], [400, 'FUTURE_AS_OF'], `LXG 🛑 ${what} with asOf ${asOf.slice(0, 10)}: 400 FUTURE_AS_OF`);
    }
  }
  eq(snapshot(db), before, 'LXG   nothing written');
  const today = await lzPreview(env, [LZ({ phone: '2605550532', lastPurchase: '2025-07-01 12:00:00' })]);
  eq(today.status, 200, 'LXG   the control: the usual asOf is answered');
});

// ── LXF: nit 2, a "yes" without a usable Member since is skipped and counted, never blocking ──
await section('LXF', async () => {
  const { db, env } = setup();
  const rows = [LZ({ phone: '2605550521' }), LZ({ phone: '2605550522', memberSince: '' }), LZ({ phone: '2605550523', memberSince: '2025-02-30 10:00:00' }),
    LZ({ phone: '2605550524', memberSince: '06/01/2025 10:00' }), LZ({ phone: '2605550525', consent: 'false', memberSince: 'garbage' })];
  const p = await lzPreview(env, rows);
  eq([p.status, p.body?.unknown, p.body?.sms, p.body?.rows], [200, [], { ...LZS0, newSubscribed: 1, skippedNoConsent: 1 }, { ...LZR0, skippedNoConsentDate: 3 }],
    'LXF 🛑 3 "yes" rows with a blank, impossible or unreadable Member since: skipped and counted, the chunk not refused');
  const r = await lzImport(env, rows);
  eq([r.status, db.prepare('SELECT COUNT(*) n FROM sms_contacts').get().n], [200, 1], 'LXF   the import writes the good row (no consent time is invented)');
  await lzImport(env, [LZ({ phone: '2605550521', consent: 'false', memberSince: 'garbage' })], { store: 'BL4', fileSha256: sha('xf-bl4') });
  eq([smsRow(db, '+12605550521').status, detailOf(smsRow(db, '+12605550521'), 'method_detail').loyalzoo.BL4.memberSince], ['subscribed', null],
    'LXF   a "no" with an unreadable Member since is recorded with none');
});

// ── LP: counts only: no address, phone, name or Customer ID in an answer or a log (L8) ──
await section('LP', async () => {
  const { env } = setup();
  const said = [];
  const keep = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const quiet = async (fn) => {
    for (const k of Object.keys(keep)) console[k] = (...a) => said.push(a.map(String).join(' '));
    try { return await fn(); } finally { Object.assign(console, keep); }
  };
  const rows = [LZ({ id: 'CUST-ZEB-77', firstName: 'Zebulon', lastName: 'Quartz', phone: '2605550411', email: 'zebulon.quartz@example.com' }),
    LZ({ id: 'CUST-ZEB-78', firstName: 'Ola', lastName: 'Quartz', phone: '2605550412', email: 'ola.q@example.com', consent: 'false', memberSince: '' })];
  const bad = [...rows, LZ({ id: 'CUST-ZEB-79', firstName: 'Zebulon', phone: '2605550413', status: 'Zebulon', consent: 'zebulon.quartz@example.com', visits: '2605550413' })];
  const answers = await quiet(async () => [
    await lzPreview(env, rows), await lzImport(env, rows), await lzImport(env, rows), await lzPreview(env, bad), await lzImport(env, bad),
    await call('marketing-contacts-summary', { e: env }),
  ]);
  const leak = /zebulon|quartz|\bola\b|ola\.q|CUST-ZEB|555041|260-?555|example\.com/i;
  const statuses = answers.map(a => a.status);
  eq([statuses, answers.filter(a => leak.test(a.text)).map(a => a.text.slice(0, 80))], [[200, 200, 200, 200, 422, 200], []],
    'LP 🛑 no answer holds an address, phone, name or Customer ID (dry run, import, replay, refusal, summary)');
  ok(answers[4].status === 422 && answers[4].body?.unknown?.length >= 3, `LP   (the refusal did list ${answers[4].body?.unknown?.length} unknown values, none of them shown)`);
  eq([statuses[1], said.filter(s => leak.test(s))], [200, []], `LP 🛑 nor does anything the worker logs (${said.length} lines)`);
});

Date.now = realNow;
console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
