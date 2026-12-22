// Website › Analytics (Brian, 2026-12-07): GET ?action=site-analytics&range=today|7d|30d|90d, bargainlane.com's visitors
// from Cloudflare Web Analytics through the GraphQL Analytics API. Drives the real worker.fetch with a pinned clock; the
// only fake is Cloudflare, which here adds up a fixed list of page loads for whatever window it is asked about (so the
// weekly split, the Eastern days and the sums are checked against the same events the "API" holds).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork, kvNamespace } from './lib/worker-harness.mjs';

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
applyMigrationAlters(db, repo);
// The deals signups (migration-113's table): the page counts them by form beside the visits (2026-12-15).
db.exec(fs.readFileSync(path.join(repo, 'migration-113.sql'), 'utf8'));
const TOKEN = 'cf-analytics-test-token-0123456789', SITE = 'site-tag-abc123';
env.CF_ANALYTICS_TOKEN = TOKEN;
env.SITE_ANALYTICS_SITE_TAG = SITE;
env.SALES_SNAPSHOTS = kvNamespace();   // TTL-aware, refuses TTLs under 60 like real KV

// Reviewers-that-aren't, as in test-site-slides: an admin whose Bargain Lane grant is executive, an E-Commerce-only admin.
{
  const exp = new Date(Date.now() + 864e5 * 400).toISOString();
  for (const [id, email, grants] of [['u-adv', 'viewer@retjg.com', [['bl', 'executive', null]]], ['u-ecom', 'ecom@retjg.com', [['ecom', 'admin', null]]]]) {
    db.prepare("INSERT INTO users (id,email,role,stores,status,created_at) VALUES (?,?,'admin',NULL,'active','2026-01-01')").run(id, email);
    for (const g of grants) db.prepare('INSERT INTO user_grants (user_id,business_id,role,units) VALUES (?,?,?,?)').run(id, ...g);
    db.prepare('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)').run('sess-' + id, id, exp, exp);
  }
}

// ── The clock: Monday 2026-12-07, 2:00 PM Eastern. ──────────────────────────
let NOW = Date.parse('2026-12-07T19:00:00Z');
Date.now = () => NOW;
const ET_MIDNIGHT = { '2026-12-07': '2026-12-07T05:00:00.000Z', '2026-12-01': '2026-12-01T05:00:00.000Z', '2026-11-08': '2026-11-08T05:00:00.000Z',
  '2026-09-09': '2026-09-09T04:00:00.000Z' };   // EDT until Nov 1: Sep 9's midnight is 04:00 UTC

// ── The page loads Cloudflare holds. ────────────────────────────────────────
// [utc, path, referrer host, device, os, a visit?]. A visit is an arrival from outside (Cloudflare counts none for the
// site's own host).
const E = [];
const add = (t, p, ref, dev = 'mobile', os = 'iOS', n = 1) => { for (let i = 0; i < n; i++) E.push({ t: Date.parse(t), p, ref, dev, os, visit: ref !== 'bargainlane.com' }); };
// Today (Dec 7, Eastern).
add('2026-12-07T14:10:00Z', '/', 'www.google.com', 'mobile', 'iOS', 3);
add('2026-12-07T14:20:00Z', '/stores/coliseum', 'bargainlane.com', 'mobile', 'Android', 2);
add('2026-12-07T15:05:00Z', '/stores', 'bargainlane.com', 'desktop', 'Windows');
add('2026-12-07T15:30:00Z', '/bargain-bins', '', 'desktop', 'MacOSX');
// 10:30 PM Eastern on Sunday Dec 6 = 03:30 UTC Monday: an Eastern Sunday, and the 22:00 hour.
add('2026-12-07T03:30:00Z', '/stores/battle-creek', 'com.google.android.googlequicksearchbox', 'mobile', 'Android');
// Earlier this week.
add('2026-12-03T21:00:00Z', '/', '', 'mobile', 'iOS', 4);
add('2026-12-03T21:15:00Z', '/stores/battle-creek', 'm.facebook.com', 'tablet', 'iOS');
add('2026-12-04T13:00:00Z', '/wp-json/oembed/1.0/embed', '', 'desktop', 'Linux');
add('2026-12-04T13:30:00Z', '/products/old-thing', 'l.facebook.com', 'mobile', 'Android');
add('2026-12-05T15:00:00Z', '/jobs', 'www.indeed.com', 'mobile', 'iOS');
add('2026-12-05T15:10:00Z', '/jobs', 'bargainlane.com', 'mobile', 'iOS', 2);
add('2026-12-05T16:00:00Z', '/rewards', 'www.mlive.com', 'mobile', 'iOS');
// A store address the site doesn't have (South Bend is deliberately not on it): the not-found page, never a store row.
add('2026-12-05T17:00:00Z', '/stores/south-bend', '', 'mobile', 'iOS');
add('2026-12-01T05:00:00Z', '/faqs', 'www.bing.com', 'desktop', 'Windows');   // the first moment of the 7-day range
add('2026-12-01T04:59:00Z', '/faqs', 'www.bing.com', 'desktop', 'Windows');   // a minute before it: in 30 days only
// Nine small referrers: with Google, typed and the rest, more than eight sources, so the smallest fold into "Other".
for (const h of ['a.example', 'b.example', 'c.example', 'd.example', 'e.example', 'f.example', 'g.example', 'h.example', 'i.example']) add('2026-12-02T18:00:00Z', '/', h, 'mobile', 'iOS');
// Older: inside 30 days, inside 90 days, and outside 90 days.
add('2026-11-20T17:00:00Z', '/stores/dupont', 'www.google.com', 'mobile', 'iOS', 2);
add('2026-10-01T17:00:00Z', '/stores/dupont', 'www.google.com', 'mobile', 'iOS', 5);
add('2026-09-08T17:00:00Z', '/', 'www.google.com', 'mobile', 'iOS', 7);   // the day before the 90-day range

// ── Cloudflare's GraphQL API, faked over E. ─────────────────────────────────
let calls = [], sampleNext = 0, failNext = null, inpNull = false;
// Directions taps (2026-12-07): the site's Analytics Engine points, [utc, store slug], read through its SQL API.
const TAPS = [['2026-12-07T15:00:00Z', 'dupont'], ['2026-12-07T15:05:00Z', 'dupont'], ['2026-12-05T18:00:00Z', 'coliseum'],
  ['2026-12-05T18:30:00Z', 'south-bend'], ['2026-11-20T18:00:00Z', 'dupont']];
const SQL_URL = 'https://api.cloudflare.com/client/v4/accounts/9a0cbd2e181e46f35f173cfd2ea2037b/analytics_engine/sql';
// Jobs page taps (2026-12-22): [utc, job number | list | notify, store, title]. 9001 was renamed; 9002 is another store's.
const JOB_TAPS = [['2026-12-05T18:00:00Z', '9001', 'Dupont', 'Retail Lead (old name)'], ['2026-12-07T15:00:00Z', '9001', 'Dupont', 'Retail Lead'],
  ['2026-12-06T18:00:00Z', '9002', 'Coliseum', 'Retail Lead'], ['2026-12-07T16:00:00Z', '9002', 'Coliseum', 'Retail Lead'], ['2026-12-07T16:01:00Z', '9002', 'Coliseum', 'Retail Lead'],
  ['2026-12-07T16:05:00Z', 'list', '', ''], ['2026-12-05T18:10:00Z', 'notify', '', ''], ['2026-12-05T18:11:00Z', 'nonsense', '', ''],
  ['2026-11-20T18:00:00Z', '9001', 'Dupont', 'Retail Lead (old name)']];
let sqlCalls = [], jobCalls = [], sqlFail = null, jobFail = null;
const groupBy = (rows, key) => { const m = new Map(); for (const e of rows) { const k = key(e); const o = m.get(k) || { count: 0, visits: 0 }; o.count++; o.visits += e.visit ? 1 : 0; m.set(k, o); } return m; };
globalThis.fetch = async (url, init = {}) => {
  if (String(url) === SQL_URL) {
    const sql = String(init.body);
    if (/blob1 = 'job'/.test(sql)) {
      jobCalls.push({ auth: (init.headers || {}).authorization, sql, method: init.method });
      if (jobFail) { jobFail = null; return new Response('Unknown function', { status: 400 }); }
      const [lo, hi] = [...sql.matchAll(/toDateTime\((\d+)\)/g)].map(m => Number(m[1]) * 1000), by = new Map();
      for (const [t, job, store, title] of JOB_TAPS) { const ms = Date.parse(t); if (ms < lo || ms > hi) continue;
        const k = [job, store, title].join('|'), o = by.get(k) || { job, store, title, last: '', taps: 0 };
        o.taps++; const at = t.replace('T', ' ').replace('Z', ''); if (at > o.last) o.last = at; by.set(k, o); }
      return new Response(JSON.stringify({ meta: [], data: [...by.values()].map(o => ({ ...o, taps: String(o.taps) })), rows: by.size }), { status: 200 });
    }
    sqlCalls.push({ auth: (init.headers || {}).authorization, sql, method: init.method });
    if (sqlFail) { const f = sqlFail; sqlFail = null; if (f === 'throw') throw new TypeError('network down');
      if (f === 'text') return new Response('Unknown function toDateTimeX', { status: 400 });   // a rejection in plain text
      return new Response('{"errors":[{"message":"bad"}]}', { status: 500 }); }
    const [lo, hi] = [...sql.matchAll(/toDateTime\((\d+)\)/g)].map(m => Number(m[1]) * 1000);
    const by = {};
    for (const [t, slug] of TAPS) { const ms = Date.parse(t); if (ms >= lo && ms <= hi) by[slug] = (by[slug] || 0) + 1; }
    // UInt64 comes back quoted in Analytics Engine's JSON.
    return new Response(JSON.stringify({ meta: [{ name: 'store', type: 'String' }, { name: 'taps', type: 'UInt64' }],
      data: Object.entries(by).map(([store, taps]) => ({ store, taps: String(taps) })), rows: Object.keys(by).length }), { status: 200 });
  }
  if (String(url) !== 'https://api.cloudflare.com/client/v4/graphql') throw new Error('unexpected fetch ' + url);
  const body = JSON.parse(init.body), f = body.variables.f, v = body.variables.v;
  calls.push({ auth: (init.headers || {}).authorization, f, v: v || null, query: body.query, account: body.variables.a });
  if (failNext === 'throw') { failNext = null; throw new TypeError('network down'); }
  if (failNext === 'errors') { failNext = null; return new Response(JSON.stringify({ data: null, errors: [{ message: 'rate limited' }] }), { status: 200 }); }
  if (failNext === '500') { failNext = null; return new Response('oops', { status: 500 }); }
  const lo = Date.parse(f.datetime_geq), hi = Date.parse(f.datetime_leq);
  const rows = E.filter(e => e.t >= lo && e.t <= hi);
  const si = sampleNext > 0 ? (sampleNext--, 10) : 1;
  const grp = (key, dim) => [...groupBy(rows, key)].map(([k, o]) => ({ count: o.count, sum: { visits: o.visits }, avg: { sampleInterval: si }, dimensions: { [dim]: k } }));
  const hourOf = e => new Date(Math.floor(e.t / 3600e3) * 3600e3).toISOString().replace('.000Z', 'Z');
  const acc = {
    total: rows.length ? [{ count: rows.length, sum: { visits: rows.filter(e => e.visit).length }, avg: { sampleInterval: 1 } }] : [],
    hours: grp(hourOf, 'datetimeHour'), paths: grp(e => e.p, 'requestPath'), refs: grp(e => e.ref, 'refererHost'),
    devices: grp(e => e.dev, 'deviceType'), os: grp(e => e.os, 'userAgentOS'),
  };
  if (v) { const vr = E.filter(e => e.t >= Date.parse(v.datetime_geq) && e.t <= Date.parse(v.datetime_leq));
    acc.vitals = vr.length ? [{ count: vr.length, quantiles: { largestContentfulPaintP75: 932000, interactionToNextPaintP75: inpNull ? null : 64000, cumulativeLayoutShiftP75: 0.02 } }] : []; }
  return new Response(JSON.stringify({ data: { viewer: { accounts: [acc] } }, errors: null }), { status: 200, headers: { 'content-type': 'application/json' } });
};

async function call({ user = 'u-admin', range, method = 'GET', e = env, secret } = {}) {
  const r = await worker.fetch(req(`/?action=site-analytics${range ? '&range=' + range : ''}`, { user: secret ? undefined : user, method, body: method === 'POST' ? {} : undefined, secret }), e, ctx);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text };
}
const fresh = () => { env.SALES_SNAPSHOTS = kvNamespace(); calls = []; sqlCalls = []; jobCalls = []; };
const inRange = (lo, hi = NOW) => E.filter(e => e.t >= Date.parse(lo) && e.t <= hi);

await section('who may read it', async () => {
  fresh();
  eq((await call({ user: null })).status, 401, 'no session: 401');
  for (const [u, why] of [['u-mgr1', 'a manager'], ['u-exec', 'an executive'], ['u-adv', 'an admin whose Bargain Lane grant is executive'], ['u-ecom', 'an E-Commerce-only admin']]) {
    const r = await call({ user: u, range: '7d' });
    ok(r.status === 403, `${why}: 403 (got ${r.status} ${r.text.slice(0, 80)})`);
  }
  for (const method of ['GET', 'POST']) {
    const r = await call({ secret: env.SNAPSHOT_SECRET, range: '7d', method });
    eq([r.status, r.body && r.body.code], [403, 'SESSION_ONLY'], `🛑 the X-Snapshot-Secret bypass (${method}): 403 SESSION_ONLY`);
  }
  eq(calls.length, 0, 'nobody refused reached Cloudflare');
  eq((await call({ user: 'u-admin', range: '7d' })).status, 200, 'a Bargain Lane admin: 200');
  eq((await call({ user: 'u-su', range: '7d' })).status, 200, 'a superuser: 200');
  eq((await call({ user: 'u-admin', range: '7d', method: 'POST' })).status, 405, 'POST: 405');
});

// The reporting key (2026-12-07, Brian: "Yes, add it"): the retjg CLI and retjg-mcp's get_website_analytics read it
// through REPORTING_READ_THROUGH, with no user, as a reviewer sees it.
await section('the reporting key', async () => {
  const KEY = 'test-briefing-key';
  env.MORNING_BRIEFING_KEY = KEY;
  const keyed = async (q, { method = 'GET', key = KEY } = {}) => {
    const r = await worker.fetch(new Request('https://api.retjghub.com/?action=site-analytics' + q, { method, headers: { 'X-API-Key': key } }), env, ctx);
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, body: json };
  };
  const strip = (b) => JSON.stringify(b, (k, v) => (k === 'cached' ? undefined : v));
  fresh();
  const k = await keyed('&range=7d');
  fresh();
  const su = await call({ user: 'u-su', range: '7d' });
  eq(k.status, 200, 'the key: 200');
  ok(k.body && k.body.totals && k.body.totals.views > 0, 'with the real numbers');
  ok(strip(k.body) === strip(su.body), "the key's answer equals a superuser's, field for field");
  fresh();
  eq((await keyed('&range=7d', { method: 'POST' })).status, 405, 'the key, POST: 405 (the gate), never the handler');
  eq((await keyed('&range=7d', { key: 'wrong' })).status, 401, 'a wrong key: 401');
  eq((await keyed('&range=7d&history_d1=true')).status, 400, 'a parameter no read-through takes (history_d1): 400');
  eq((await keyed('&range=1y')).body?.error, 'BAD_RANGE', 'an unknown range through the key: BAD_RANGE');
  eq(calls.length, 0, 'none of those reached Cloudflare');
  delete env.MORNING_BRIEFING_KEY;
});

await section('ranges', async () => {
  fresh();
  const bad = await call({ range: '1y' });
  eq([bad.status, bad.body && bad.body.error], [400, 'BAD_RANGE'], 'an unknown range: 400 BAD_RANGE');
  eq(calls.length, 0, 'an unknown range never reaches Cloudflare');
  eq((await call({})).body.range, '7d', 'no range: 7 days');
});

await section('not set up', async () => {
  for (const [k, why] of [['CF_ANALYTICS_TOKEN', 'no token'], ['SITE_ANALYTICS_SITE_TAG', 'no site tag']]) {
    fresh();
    const e = { ...env, [k]: '' }, r = await call({ range: '7d', e });
    eq([r.status, r.body && r.body.error], [503, 'NOT_CONFIGURED'], `${why}: 503 NOT_CONFIGURED`);
    eq(calls.length, 0, `${why}: no call to Cloudflare`);
  }
});

await section('7 days: one call, the right filter, the page\'s numbers', async () => {
  fresh();
  const r = await call({ range: '7d' }), b = r.body;
  eq(r.status, 200, '200');
  eq(calls.length, 1, 'one GraphQL call');
  const c = calls[0];
  eq(c.auth, `Bearer ${TOKEN}`, 'the token, as a Bearer');
  eq(c.f.siteTag, SITE, 'filtered to the site tag');
  ok(Array.isArray(c.f.userAgentBrowser_notin) && c.f.userAgentBrowser_notin.includes('ChromeHeadless'), 'our own headless browser checks left out');
  eq([c.f.datetime_geq, c.f.datetime_leq], [ET_MIDNIGHT['2026-12-01'], new Date(NOW).toISOString()], 'from midnight Eastern six days ago to now');
  eq([c.v && c.v.datetime_geq, c.v && c.v.datetime_leq], [ET_MIDNIGHT['2026-12-01'], new Date(NOW).toISOString()], 'site speed over the same range');
  ok(/avg\{sampleInterval\}/.test(c.query), 'every answer says whether it was sampled');
  ok(!r.text.includes(TOKEN), 'the token never reaches the page');
  const rows = inRange(ET_MIDNIGHT['2026-12-01']);
  eq(b.totals, { visits: rows.filter(e => e.visit).length, views: rows.length }, 'totals');
  eq(b.days.map(d => d.day), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'], 'seven Eastern days, today last');
  eq(b.days.find(d => d.day === '2026-12-06'), { day: '2026-12-06', visits: 1, views: 1 }, '10:30 PM Eastern Sunday (03:30 UTC Monday) counts on Sunday');
  eq(b.days.reduce((s, d) => s + d.visits, 0), b.totals.visits, 'the days add up to the visits');
  eq(b.hours.length, 24, '24 hours');
  eq(b.hours[22], 1, 'that visit is in the 10 PM hour');
  eq(b.hours.reduce((s, x) => s + x, 0), b.totals.visits, 'the hours add up to the visits');
  // + Directions taps (2026-12-07): each store row carries its taps; a store with taps but no views in the range still has
  // a row (Dupont here); South Bend's taps (not on the site) are no row at all.
  eq(b.stores, [{ slug: 'battle-creek', name: 'Battle Creek', views: 2, visits: 2, directions: 0 }, { slug: 'coliseum', name: 'Coliseum', views: 2, visits: 0, directions: 1 },
    { slug: 'dupont', name: 'Dupont', views: 0, visits: 0, directions: 2 }], 'store pages, named from their address, most viewed first');
  eq(b.finder, 1, 'Find your store');
  eq(b.otherViews, 3, 'old addresses, bots and a store address the site has no page for: one line');
  ok(!b.pages.some(p => /south-bend/i.test(p.path)), 'an unknown store address is not a page of its own');
  ok(b.pages.some(p => p.path === '/stores/battle-creek' && p.name === 'Battle Creek store page'), 'a store page in Top pages, by name');
  ok(b.pages.some(p => p.path === '/faqs' && p.name === 'FAQs' && p.views === 1), 'the first moment of the range is in it, the minute before is not');
  eq(b.sources.length, 8, 'eight lines at most');
  eq(b.sources[0], { name: 'Typed in, bookmark or app', visits: 7 }, 'typed in, bookmark or app: no referrer');
  eq(b.sources.find(s => s.name === 'Google'), { name: 'Google', visits: 4 }, 'Google, the Android Google app included');
  eq(b.sources.find(s => s.name === 'Facebook'), { name: 'Facebook', visits: 2 }, 'Facebook: m. and l. together');
  ok(!b.sources.some(s => /bargainlane/.test(s.name)), "moving between the site's own pages is not a source");
  const other = b.sources[7];
  ok(other.name === 'Other' && Array.isArray(other.more) && other.more.length >= 2 && other.visits === other.more.length, `the smallest fold into Other (${JSON.stringify(other)})`);
  eq(b.devices, { phone: rows.filter(e => e.dev === 'mobile').length, computer: rows.filter(e => e.dev === 'desktop').length, tablet: 1 }, 'devices');
  eq(b.os.map(o => o.name), ['iPhone / iPad', 'Android', 'Windows', 'Mac', 'Other'], 'systems, then Other');
  eq(b.os.find(o => o.name === 'Other').views, 1, 'Linux is Other');
  eq(b.vitals, { samples: rows.length, lcpMs: 932, inpMs: 64, cls: 0.02 }, 'site speed: 75th percentiles, in ms');
  eq(b.sampled, false, 'not sampled');
  eq(b.cached, false, 'fresh');
});

await section('today, 30 and 90 days: Eastern weeks of at most 7 days, added up', async () => {
  for (const [range, n, from, days] of [['today', 1, ET_MIDNIGHT['2026-12-07'], 1], ['30d', 5, ET_MIDNIGHT['2026-11-08'], 30], ['90d', 13, ET_MIDNIGHT['2026-09-09'], 90]]) {
    fresh();
    const r = await call({ range }), b = r.body;
    eq([r.status, calls.length], [200, n], `${range}: ${n} call(s)`);
    eq(calls[0].f.datetime_geq, from, `${range}: from midnight Eastern, ${days - 1} days ago`);
    eq(calls[calls.length - 1].f.datetime_leq, new Date(NOW).toISOString(), `${range}: to now`);
    ok(calls.every((c, i) => !i || Date.parse(c.f.datetime_geq) === Date.parse(calls[i - 1].f.datetime_leq) + 1), `${range}: the weeks meet, with no gap and no overlap`);
    // 🛑 7 days exactly, never an hour more: the week holding November's clock change is 169 hours from midnight to
    // midnight, and Cloudflare samples anything over 7 days (fresh-eyes review, 2026-12-07). This range crosses Nov 1.
    ok(calls.every(c => Date.parse(c.f.datetime_leq) - Date.parse(c.f.datetime_geq) <= 7 * 864e5 - 1), `${range}: no week longer than 7 days (Cloudflare samples longer ones), ${JSON.stringify(calls.map(c => (Date.parse(c.f.datetime_leq) - Date.parse(c.f.datetime_geq) + 1) / 3600e3))} h`);
    eq(calls.filter(c => c.v).length, 1, `${range}: site speed asked once`);
    eq([calls.find(c => c.v).v.datetime_geq, calls.find(c => c.v).v.datetime_leq], [from, new Date(NOW).toISOString()], `${range}: over the whole range`);
    const rows = inRange(from);
    eq(b.totals, { visits: rows.filter(e => e.visit).length, views: rows.length }, `${range}: totals add up over the weeks`);
    eq(b.days.length, days, `${range}: ${days} days`);
    eq(b.days.reduce((s, d) => s + d.views, 0), rows.length, `${range}: the days hold every page load`);
    eq(b.stores.reduce((s, x) => s + x.views, 0), rows.filter(e => /^\/stores\/(coliseum|dupont|battle-creek|indy-east)$/.test(e.p)).length, `${range}: store pages add up over the weeks`);
  }
});

await section('cached 10 minutes a range', async () => {
  fresh();
  await call({ range: '7d' });
  const again = await call({ range: '7d' });
  eq([calls.length, again.body.cached], [1, true], 'asked again at once: from the cache, marked cached');
  eq(again.body.totals, (await call({ range: '7d' })).body.totals, 'the same numbers');
  NOW += 300e3;
  eq([(await call({ range: '7d' })).body.cached, calls.length], [true, 1], 'five minutes later: still the cache (10 minutes, not one)');
  NOW -= 300e3;
  await call({ range: '30d' });
  eq(calls.length, 6, 'another range is its own entry');
  NOW += 601e3;
  await call({ range: '7d' });
  eq(calls.length, 7, 'after 10 minutes: asked again');
  NOW -= 601e3;
});

await section('sampled answers', async () => {
  fresh(); sampleNext = 1;
  let b = (await call({ range: '7d' })).body;
  eq([calls.length, b.sampled], [2, false], 'a sampled week is asked once more; the exact answer is used');
  fresh(); sampleNext = 2;
  b = (await call({ range: '7d' })).body;
  eq([calls.length, b.sampled], [2, true], 'still sampled: marked sampled (the page says "estimated")');
  await call({ range: '7d' });
  eq(calls.length, 2, 'kept a minute');
  NOW += 61e3;
  b = (await call({ range: '7d' })).body;
  eq([calls.length, b.sampled], [3, false], 'after a minute: asked again, exact now');
  NOW -= 61e3;
});

await section('a speed figure Cloudflare has no value for', async () => {
  fresh(); inpNull = true;
  const v = (await call({ range: '7d' })).body.vitals;
  inpNull = false;
  eq([v.inpMs, v.lcpMs], [null, 932], 'no tap figure: null (the page shows a dash, never "0 ms · Good")');
});

await section('Directions taps, from the site\'s Analytics Engine points', async () => {
  fresh();
  const b = (await call({ range: '7d' })).body;
  eq(sqlCalls.length, 1, 'one SQL call');
  const q = sqlCalls[0];
  eq([q.method, q.auth], ['POST', `Bearer ${TOKEN}`], 'POSTed with the same read-only token');
  // blob1 is the event ("directions"), blob2 the store slug (bargainlane-site writes blobs ["directions", slug]).
  ok(/^SELECT blob2 AS store, SUM\(_sample_interval\) AS taps FROM bargainlane_site_events WHERE blob1 = 'directions' AND /.test(q.sql),
    `the site's dataset, Directions only, by store (blob2), counted with the sample interval (${q.sql})`);
  eq([...q.sql.matchAll(/toDateTime\((\d+)\)/g)].map(m => new Date(Number(m[1]) * 1000).toISOString()),
    [ET_MIDNIGHT['2026-12-01'], new Date(Math.floor(NOW / 1000) * 1000).toISOString()], 'over the same range');
  eq(b.directions, { total: 3, stores: { dupont: 2, coliseum: 1 } }, 'the taps by store: South Bend (not on the site) and older taps left out');
  for (const [range, want] of [['today', { total: 2, stores: { dupont: 2 } }], ['30d', { total: 4, stores: { dupont: 3, coliseum: 1 } }]]) {
    eq((await call({ range })).body.directions, want, `${range}: its own range`);
  }
  fresh(); sqlFail = 'throw';
  let r = await call({ range: '7d' });
  eq([r.status, r.body.directions, r.body.stores.every(s => s.directions === null)], [200, null, true], 'the taps failing: the page still answers, the taps unknown (null, never 0)');
  eq(calls.length, 1, 'and the visit numbers came as usual');
  await call({ range: '7d' });
  eq(sqlCalls.length, 1, 'kept a minute, like a sampled answer');
  NOW += 61e3;
  r = await call({ range: '7d' });
  eq([sqlCalls.length, r.body.directions && r.body.directions.total], [2, 3], 'after a minute: asked again');
  NOW -= 61e3;
  fresh(); sqlFail = '500';
  eq((await call({ range: '7d' })).body.directions, null, 'an error answer: the same');
  const logged = [], realError = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  try { fresh(); sqlFail = 'text'; eq((await call({ range: '7d' })).body.directions, null, 'a rejection in plain text: the same'); }
  finally { console.error = realError; }
  ok(logged.some(l => /site_analytics_directions_error/.test(l) && /Unknown function toDateTimeX/.test(l)), `and the log says why, from the answer's text (${JSON.stringify(logged)})`);
  ok(!(await call({ range: 'today' })).text.includes(TOKEN), 'the token never reaches the page');
});

// The Jobs page (Brian, 2026-12-22): its views, and the taps on its links to Paylocity.
await section('the Jobs page: views, and taps by job', async () => {
  fresh();
  const b = (await call({ range: '7d' })).body, J = (id, title, store, taps) => ({ id, title, store, taps });
  eq(jobCalls.length, 1, 'one SQL call');
  const q = jobCalls[0];
  eq([q.method, q.auth], ['POST', `Bearer ${TOKEN}`], 'POSTed with the same read-only token');
  ok(/^SELECT blob2 AS job, blob3 AS store, blob4 AS title, MAX\(timestamp\) AS last, SUM\(_sample_interval\) AS taps FROM bargainlane_site_events WHERE blob1 = 'job' AND .* GROUP BY job, store, title FORMAT JSON$/.test(q.sql), `job taps only, by job (${q.sql})`);
  eq([...q.sql.matchAll(/toDateTime\((\d+)\)/g)].map(m => new Date(Number(m[1]) * 1000).toISOString()),
    [ET_MIDNIGHT['2026-12-01'], new Date(Math.floor(NOW / 1000) * 1000).toISOString()], 'over the same range');
  eq(b.jobs, { views: 3, visits: 1, taps: { total: 7, list: 1, notify: 1, jobs: [J('9002', 'Retail Lead', 'Coliseum', 3), J('9001', 'Retail Lead', 'Dupont', 2)] } },
    "views, arrivals, and taps: a renamed job is one row under its latest name, two stores' same title stay apart, an unknown word is left out");
  ok(b.pages.some(p => p.path === '/jobs' && p.name === 'Jobs' && p.views === 3), 'and Top pages names it');
  eq(b.directions.total, 3, 'the Directions taps are as they were');
  eq((await call({ range: 'today' })).body.jobs, { views: 0, visits: 0, taps: { total: 4, list: 1, notify: 0, jobs: [J('9002', 'Retail Lead', 'Coliseum', 2), J('9001', 'Retail Lead', 'Dupont', 1)] } }, 'today: its own range');
  fresh(); jobFail = true;
  const logged = [], realError = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  let r;
  try { r = await call({ range: '7d' }); } finally { console.error = realError; }
  eq([r.status, r.body.jobs, r.body.directions && r.body.directions.total], [200, { views: 3, visits: 1, taps: null }, 3], 'the job taps failing: unknown (null, never 0), the views and Directions as usual');
  ok(logged.some(l => /site_analytics_jobs_error/.test(l) && /Unknown function/.test(l)), 'and the log says why');
  NOW += 61e3;
  eq((await call({ range: '7d' })).body.jobs.taps.total, 7, 'kept a minute, then asked again');
  NOW -= 61e3;
});

// Deals email signups (Brian, 2026-12-15: "so I can see if the popup is working"): from the Hub's own marketing_signups,
// split by form_version (the site's first-visit box is "deals-box-…"), beside the visits. Counts only.
await section('deals email signups, by form', async () => {
  const ins = db.prepare(`INSERT INTO marketing_signups (email, email_key, store, consent_text, form_version, token_hash, created_at, expires_at, confirmed_at, welcome_email_id)
    VALUES (?, ?, NULL, 'words', ?, ?, ?, ?, ?, ?)`);
  let n = 0;
  const add = (form, created, confirmed, welcomed, inbox) => { n++; const e = inbox || `s${n}@example.com`; ins.run(e, e, form, `h${n}`, created, created, confirmed, welcomed); };
  add('deals-box-2026-12-15', '2026-12-07T15:00:00.000Z', '2026-12-07T15:02:00.000Z', 'msg-a', 'twice@example.com');   // today: a box signup, new on the list
  add('deals-box-2026-12-15', '2026-12-07T06:00:00.000Z', null, null, 'twice@example.com');       // the same inbox asked earlier today: one person
  add('deals-2026-12-15', '2026-12-07T04:30:00.000Z', '2026-12-07T04:40:00.000Z', 'msg-e');       // 11:30 PM Eastern on the 6th: yesterday, not today
  add('deals-box-2026-12-15', '2026-12-06T15:00:00.000Z', null, null);                            // asked, never confirmed
  add('deals-box-2027-02-01', '2026-12-05T15:00:00.000Z', null, null);                            // a later box version: still the box
  add('deals-2026-12-15', '2026-12-05T16:00:00.000Z', '2026-12-05T16:10:00.000Z', null);          // /deals, already on the list
  add('deals-2026-12-15', '2026-11-20T16:00:00.000Z', '2026-11-20T16:10:00.000Z', 'msg-b');       // in 30 days, not 7
  add('deals-2026-12-15', '2026-10-01T16:00:00.000Z', '2026-10-01T16:10:00.000Z', 'msg-c');       // in 90 days only
  add('deals-2026-12-15', '2026-09-01T16:00:00.000Z', '2026-09-01T16:10:00.000Z', 'msg-d');       // before the 90 days
  const S = (box, page, askedPartial = false) => ({ box: { asked: box[0], confirmed: box[1], welcomed: box[2] }, page: { asked: page[0], confirmed: page[1], welcomed: page[2] }, askedPartial });
  for (const [range, want] of [['today', S([1, 1, 1], [0, 0, 0])], ['7d', S([3, 1, 1], [2, 2, 1])], ['30d', S([3, 1, 1], [3, 3, 2])], ['90d', S([3, 1, 1], [4, 4, 3], true)]]) {
    fresh();
    const r = await call({ range });
    eq([r.status, r.body.signups], [200, want], `${range}: asked, confirmed and new on the list, as people (one inbox asking twice is one), Eastern days, box against page${range === '90d' ? '; past 30 days "asked" is partial' : ''}`);
  }
  ok(!/s\d+@example\.com|h\d/.test((await call({ range: '90d' })).text), 'counts only: no address or token hash reaches the page');
  // The signups failing: the page still answers, signups unknown (null, never zeros), and kept a minute.
  fresh();   // before the copy below: it shares this cache
  const realDb = env.DB, logged = [], realError = console.error;
  const broken = { ...env, DB: new Proxy(realDb, { get: (t, k) => k === 'prepare' ? (sql => /FROM marketing_signups/.test(sql) ? { bind: () => ({ all: async () => { throw new Error('D1 down'); } }) } : t.prepare(sql)) : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }) };
  console.error = (...a) => logged.push(a.join(' '));
  let r;
  try { r = await call({ range: '7d', e: broken }); } finally { console.error = realError; }
  eq([r.status, r.body.signups, r.body.totals.views > 0], [200, null, true], 'the signups failing: 200, signups null, the visits as usual');
  ok(logged.some(l => /site_analytics_signups_error/.test(l) && /D1 down/.test(l)), 'and the log says why');
  r = await call({ range: '7d' });
  eq([r.body.cached, r.body.signups], [true, null], 'kept only as long as a sampled answer');
  NOW += 61e3;
  r = await call({ range: '7d' });
  eq([r.body.cached, r.body.signups && r.body.signups.box.asked], [false, 3], 'after a minute: read again');
  NOW -= 61e3;
  db.prepare("DELETE FROM marketing_signups").run();
});

await section('Cloudflare failing', async () => {
  for (const kind of ['errors', '500', 'throw']) {
    fresh(); failNext = kind;
    const r = await call({ range: 'today' });
    eq([r.status, r.body && r.body.error], [502, 'UPSTREAM'], `${kind}: 502 UPSTREAM`);
    ok(!r.text.includes(TOKEN), `${kind}: the token never reaches the page`);
    const next = await call({ range: 'today' });
    eq([next.status, calls.length], [200, 2], `${kind}: never cached; the next ask goes to Cloudflare`);
  }
});

console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
