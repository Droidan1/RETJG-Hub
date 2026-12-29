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
// `sampling(f, part, nth)`: how coarsely it samples that part of that question (1 = every visit, 10 = 1 in 10, 0 = no rows at
// all), as measured 2026-12-22. nth: how many differently worded questions it had been asked before about the same times;
// the SAME question always gets the same answer.
let calls = [], sampling = null, asked = new Map(), failNext = null, failFrom = 0, inpNull = false;
// slow(f, nth): how many ms an answer takes (Infinity: it never comes). The clock runs 100 times faster while it is set.
let slow = null, dropped = 0;
const realTimeout = globalThis.setTimeout;
const quick = async fn => { globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, ms / 100, ...a); const t = performance.now();
  try { const out = await fn(); return { out, ms: (performance.now() - t) * 100 }; } finally { globalThis.setTimeout = realTimeout; } };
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
  if (failFrom && calls.length >= failFrom) return new Response('oops', { status: 500 });
  if (failNext === 'throw') { failNext = null; throw new TypeError('network down'); }
  if (failNext === 'errors') { failNext = null; return new Response(JSON.stringify({ data: null, errors: [{ message: 'rate limited' }] }), { status: 200 }); }
  if (failNext === '500') { failNext = null; return new Response('oops', { status: 500 }); }
  const lo = Date.parse(f.datetime_geq), hi = Date.parse(f.datetime_leq);
  const rows = E.filter(e => e.t >= lo && e.t <= hi);
  const times = f.datetime_geq + f.datetime_leq, words = JSON.stringify(f), before = asked.get(times) || [];
  if (!before.includes(words)) asked.set(times, [...before, words]);
  const nth = asked.get(times).indexOf(words), rate = part => (sampling ? sampling(f, part, nth) : 1);
  // 1 in 10: counts come in tens, and a group of under 5 isn't there at all.
  const thin = (part, list) => { const si = rate(part); return !si ? [] : list.map(g => { const c = si < 2 ? g.count : Math.round(g.count / si) * si, x = { ...g, count: c, avg: { sampleInterval: si } };
    if (g.sum) x.sum = { visits: si < 2 ? g.sum.visits : Math.round(g.sum.visits / si) * si }; return x; }).filter(g => g.count > 0); };
  const grp = (part, key, dim) => thin(part, [...groupBy(rows, key)].map(([k, o]) => ({ count: o.count, sum: { visits: o.visits }, dimensions: { [dim]: k } })));
  const hourOf = e => new Date(Math.floor(e.t / 3600e3) * 3600e3).toISOString().replace('.000Z', 'Z');
  const acc = {
    hours: grp('hours', hourOf, 'datetimeHour'), paths: grp('paths', e => e.p, 'requestPath'), refs: grp('refs', e => e.ref, 'refererHost'),
    devices: grp('devices', e => e.dev, 'deviceType'), os: grp('os', e => e.os, 'userAgentOS'),
  };
  if (v) { const vr = E.filter(e => e.t >= Date.parse(v.datetime_geq) && e.t <= Date.parse(v.datetime_leq));
    const vi = sampling ? sampling(f, 'vitals', nth) : 1;   // a coarse sample's speed is off: 5 s for 0.9
    acc.vitals = vr.length && vi ? [{ count: vr.length, avg: { sampleInterval: vi }, quantiles: { largestContentfulPaintP75: vi > 10 ? 5008000 : 932000, interactionToNextPaintP75: inpNull ? null : 64000, cumulativeLayoutShiftP75: 0.02 } }] : []; }
  const ms = slow ? slow(f, nth) : 0;
  if (ms) await new Promise((done, fail) => { const t = ms < Infinity ? realTimeout(done, ms / 100) : null;
    init.signal.addEventListener('abort', () => { clearTimeout(t); dropped++; fail(init.signal.reason); }); });
  return new Response(JSON.stringify({ data: { viewer: { accounts: [acc] } }, errors: null }), { status: 200, headers: { 'content-type': 'application/json' } });
};

async function call({ user = 'u-admin', range, method = 'GET', e = env, secret } = {}) {
  const r = await worker.fetch(req(`/?action=site-analytics${range ? '&range=' + range : ''}`, { user: secret ? undefined : user, method, body: method === 'POST' ? {} : undefined, secret }), e, ctx);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, body: json, text };
}
const fresh = () => { env.SALES_SNAPSHOTS = kvNamespace(); calls = []; sqlCalls = []; jobCalls = []; sampling = null; asked = new Map(); failFrom = 0; slow = null; dropped = 0; };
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
    // A week with no visits at all is asked once more: "no rows" can also be Cloudflare's sampling.
    const empty = calls.filter(c => !inRange(c.f.datetime_geq, Date.parse(c.f.datetime_leq)).length).length / 2;
    calls = calls.filter((c, i) => calls.findIndex(x => x.f.datetime_geq === c.f.datetime_geq) === i).sort((x, y) => (x.f.datetime_geq < y.f.datetime_geq ? -1 : 1));
    eq([r.status, calls.length, Number.isInteger(empty)], [200, n, true], `${range}: ${n} week(s) asked for`);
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
  const n = calls.length;
  ok(n > 5, 'another range is its own entry');
  NOW += 601e3;
  await call({ range: '7d' });
  eq(calls.length, n + 1, 'after 10 minutes: asked again');
  NOW -= 601e3;
});

await section('sampled answers: asked again in other words, the best of each part kept', async () => {
  const JOBS = { views: 3, visits: 1 }, jobsOf = b => ({ views: b.jobs.views, visits: b.jobs.visits }), exactTotals = async () => { fresh(); return (await call({ range: '7d' })).body.totals; };
  const T = await exactTotals();
  // The pages 1 in 10: a page with 3 views isn't in the answer at all, and read 0.
  fresh(); sampling = (f, part, nth) => (part === 'paths' && nth === 0 ? 10 : 1);
  let b = (await call({ range: '7d' })).body;
  eq([jobsOf(b), b.sampled, calls.length], [JOBS, false, 2], "the pages sampled: asked again, and the Jobs page's views are right");
  const [q1, q2] = calls.map(c => c.f);
  eq([q2.datetime_geq, q2.datetime_leq, q2.siteTag], [q1.datetime_geq, q1.datetime_leq, q1.siteTag], 'the second question is about the same visits');
  ok(q2.userAgentBrowser_notin.length === 4 && q1.userAgentBrowser_notin.every(x => q2.userAgentBrowser_notin.includes(x)), `in other words: one more name left out that no browser has (${q2.userAgentBrowser_notin})`);
  eq([!!calls[0].v, !!calls[1].v, b.vitals.lcpMs], [true, false, 932], 'site speed is asked once and kept');
  // No rows for one part (seen 2026-12-22: no pages, its hours full).
  for (const part of ['hours', 'paths', 'refs', 'devices', 'os']) {
    fresh(); sampling = (f, p, nth) => (p === part && nth === 0 ? 0 : 1);
    b = (await call({ range: '7d' })).body;
    eq([b.totals, jobsOf(b), b.sampled, calls.length], [T, JOBS, false, 2], `no rows for ${part} is not 0: asked again`);
    fresh(); sampling = (f, p) => (p === part ? 0 : 1);
    let r = await call({ range: '7d' });
    eq([r.status, r.body.error, calls.length], [502, 'UPSTREAM', 4], `no rows for ${part} after four asks: an error, never a page that says 0`);
    sampling = null; r = await call({ range: '7d' });
    eq([r.status, r.body.totals], [200, T], `${part}: and not kept, the next load is right`);
  }
  fresh(); sampling = (f, p) => (p === 'paths' && Date.parse(f.datetime_leq) < NOW - 10 * 864e5 ? 0 : 1);
  b = await call({ range: '30d' });
  eq([b.status, b.body.sampled, b.body.jobs.views >= 3], [200, true, true], 'an old week with a part missing (1 visit in 10 is all there is): estimated, not an error');
  fresh(); sampling = (f, part, nth) => (nth === 0 ? 0 : 1);
  b = (await call({ range: '7d' })).body;
  eq([b.totals, calls.length], [T, 2], 'every part empty: asked again too');
  // Each answer has another part sampled: the good parts of both.
  fresh(); sampling = (f, part, nth) => (part === ['paths', 'hours'][nth] ? 100 : 1);
  b = (await call({ range: '7d' })).body;
  eq([jobsOf(b), b.totals, b.sampled, calls.length], [JOBS, T, false, 2], 'the best of each part, from two answers');
  // Some days read 1.02 however often they are asked.
  fresh(); sampling = () => 1.02;
  b = (await call({ range: '7d' })).body;
  eq([b.sampled, b.totals, calls.length], [false, T, 1], 'a handful of visits estimated: near enough exact, not asked again');
  // Site speed is sampled too: none at all, or a figure from a handful of loads.
  for (const [what, si] of [['no speed at all', 0], ['speed from 1 load in 1,000', 1000]]) {
    fresh(); sampling = (f, part, nth) => (part === 'vitals' && nth < 2 ? si : 1);
    b = (await call({ range: '7d' })).body;
    eq([b.vitals.lcpMs, b.totals, b.sampled, calls.length, calls.filter(c => c.v).length], [932, T, false, 3, 3], `${what}: asked again until it is right`);
    ok(new Set(calls.map(c => JSON.stringify(c.v))).size === 3 && new Set(calls.map(c => c.v.datetime_geq + c.v.datetime_leq)).size === 1, `${what}: each time in other words, about the same loads`);
  }
  fresh(); sampling = (f, part, nth) => (part === 'paths' && nth === 0 ? 10 : 1);
  await call({ range: '7d' });
  eq(calls.filter(c => c.v).length, 1, 'speed that is right already is not asked for again');
  fresh(); sampling = (f, part) => (part === 'vitals' ? 10 : 1);
  b = (await call({ range: '30d' })).body;
  eq([b.vitals.lcpMs, calls.filter(c => c.v).length], [932, 1], '30 days: 1 load in 10 is the best there is, asked once');
  fresh(); sampling = (f, part) => (part === 'vitals' ? 0 : 1);
  b = (await call({ range: '7d' })).body;
  eq([b.vitals.lcpMs, b.totals, b.sampled, calls.length], [null, T, false, 4], 'never any speed: no figure, the counts stand');
  NOW += 61e3; sampling = null;
  eq((await call({ range: '7d' })).body.vitals.lcpMs, 932, 'and kept a minute only, not ten');
  NOW -= 61e3;
  // Asking again fails: what we have stands.
  fresh(); sampling = (f, part) => (part === 'os' ? 10 : 1); failFrom = 2;
  let r = await call({ range: '7d' });
  eq([r.status, r.body.sampled, r.body.totals, calls.length], [200, true, T, 2], 'the second ask failing: the first answer, marked estimated');
  // Never better: marked, kept a minute.
  fresh(); sampling = () => 10;
  b = (await call({ range: '7d' })).body;
  eq([calls.length, b.sampled], [4, true], 'still sampled after four asks: marked sampled (the page says "estimated")');
  await call({ range: '7d' });
  eq(calls.length, 4, 'kept a minute');
  NOW += 61e3; sampling = null;
  b = (await call({ range: '7d' })).body;
  eq([calls.length, b.sampled], [5, false], 'after a minute: asked again, exact now');
  NOW -= 61e3;
});

// Cloudflare keeps every visit about 8 days, then 1 in 10 for good. So each finished day is saved in time.
await section('slow answers: asked again alongside, never a false 0', async () => {
  fresh(); const good = (await call({ range: '7d' })).body, T = good.totals, J = good.jobs.views;
  const run = range => quick(() => call({ range }));
  // As seen live 2026-12-22, 16:01Z: after some idle minutes the first answer took 10 s and had no pages: 0 views.
  fresh(); slow = (f, nth) => (nth === 0 ? 10000 : 0); sampling = (f, part, nth) => (nth === 0 && part === 'paths' ? 0 : 1);
  let { out: r, ms } = await run('7d');
  eq([r.status, r.body.totals, r.body.jobs.views, r.body.sampled, calls.length], [200, T, J, false, 2], 'a slow, incomplete first answer: a second question alongside is right');
  ok(ms > 2400 && ms < 9000, `without waiting for the slow one (${Math.round(ms)} ms)`);
  eq(dropped, 1, 'which is dropped');
  eq([!!calls[0].v, !!calls[1].v, r.body.vitals.lcpMs], [true, true, 932], 'site speed comes from the second one too');
  // Every first answer slow and each with another part sampled: the good parts of all.
  fresh(); slow = () => 9000; sampling = (f, part, nth) => (part === ['paths', 'hours', 'os', 'vitals'][nth] ? 10 : 1);
  ({ out: r, ms } = await run('7d'));
  eq([r.status, r.body.totals, r.body.jobs.views, r.body.sampled, r.body.vitals.lcpMs], [200, T, J, false, 932], 'all slow, all partly sampled: the best of each part');
  ok(calls.length === 4 && ms < 15000, `side by side, not one after another (${calls.length} asks, ${Math.round(ms)} ms)`);
  // One that never comes.
  fresh(); slow = (f, nth) => (nth === 0 ? Infinity : 0);
  ({ out: r, ms } = await run('today'));
  eq([r.status, r.body.sampled, calls.length], [200, false, 2], 'a first answer that never comes: the second one does');
  // None ever comes: an error after 25 s, and not kept.
  fresh(); slow = () => Infinity;
  ({ out: r, ms } = await run('7d'));
  eq([r.status, r.body.error, calls.length, dropped], [502, 'UPSTREAM', 4, 4], 'no answer at all: 502 after four asks');
  ok(ms > 24000 && ms < 35000, `after 25 s (${Math.round(ms)} ms)`);
  slow = null;
  eq((await call({ range: '7d' })).body.totals, T, 'the next load is right');
  // Only a sampled answer came in time: what we have, marked.
  fresh(); slow = (f, nth) => (nth === 0 ? 0 : Infinity); sampling = (f, part) => (part === 'os' ? 10 : 1);
  ({ out: r } = await run('7d'));
  eq([r.status, r.body.sampled, r.body.totals], [200, true, T], 'the better answers never come: the first one, marked estimated');
  // Older weeks are 1 in 10 at best: being slow is no reason to ask them again.
  const old = () => calls.filter(c => Date.parse(c.f.datetime_leq) < NOW - 7 * 864e5).length;
  fresh(); await call({ range: '30d' }); const usual = old();
  fresh(); slow = () => 9000;
  ({ out: r } = await run('30d'));
  eq([r.status, old() > 0, old()], [200, true, usual], 'older weeks are asked no more often for being slow');
  slow = null;
});

await section('finished days, saved while they are exact', async () => {
  const now0 = NOW, quiet = [console.log, console.error];
  const thinned = f => (NOW - Date.parse(f.datetime_leq) > 8.4 * 864e5 ? 10 : 1);
  const morning = async (e = env) => { const waits = [], said = []; console.log = console.error = (...a) => said.push(a.join(' '));
    try { await worker.scheduled({ cron: '30 10 * * *', scheduledTime: NOW }, e, { waitUntil: p => waits.push(Promise.resolve(p).catch(() => {})) }); await Promise.all(waits); }
    finally { [console.log, console.error] = quiet; }
    const l = said.find(x => /^site-analytics-days:/.test(x)); return l ? JSON.parse(l.slice(l.indexOf('{'))) : said.filter(x => /site-analytics-days/.test(x)); };
  const saved = async () => (await env.SALES_SNAPSHOTS.list({ prefix: 'site-analytics:day:' })).keys.map(k => k.name.slice(-10)).sort();
  const jobs30 = async () => { const b = (await call({ range: '30d' })).body; return { views: b.jobs.views, visits: b.jobs.visits }; };
  try {
    fresh(); sampling = thinned; NOW = Date.parse('2026-12-20T17:00:00Z');
    eq(await jobs30(), { views: 0, visits: 0 }, 'two weeks on, nothing saved: Cloudflare has thinned the Jobs page to nothing (the bug)');

    fresh(); sampling = thinned; NOW = Date.parse('2026-12-08T10:30:00Z');
    const first = await morning(), had = [...new Set(E.filter(e => e.t >= Date.parse('2026-11-30T05:00:00Z') && e.t < Date.parse('2026-12-08T05:00:00Z')).map(e => new Date(e.t - 5 * 3600e3).toISOString().slice(0, 10)))].sort();
    eq([await saved(), first.ok, first.errors], [had, true, []], `the morning after: every finished day with visits, up to 8 back (${had.length})`);
    const d5 = JSON.parse(await env.SALES_SNAPSHOTS.get('site-analytics:day:v1:2026-12-05'));
    eq([Object.keys(d5), d5.paths.find(p => p.dimensions.requestPath === '/jobs').count], [['hours', 'paths', 'refs', 'devices', 'os'], 3], 'a day holds the five counts, nothing else');

    calls = []; NOW = Date.parse('2026-12-20T17:00:00Z');
    eq(await jobs30(), { views: 3, visits: 1 }, 'two weeks on: 30 days still has every view of the Jobs page');
    const inSaved = c => had.some(d => Date.parse(c.f.datetime_geq) <= Date.parse(d + 'T12:00:00-05:00') && Date.parse(c.f.datetime_leq) >= Date.parse(d + 'T12:00:00-05:00'));
    ok(calls.length && !calls.some(inSaved), 'a saved day is not asked for again');
    ok(calls.every(c => Date.parse(c.f.datetime_leq) - Date.parse(c.f.datetime_geq) <= 7 * 864e5 - 1), 'and no question is longer than 7 days');
    eq(calls.filter(c => c.v).length, 1, 'site speed still asked once, over the whole range');

    NOW = Date.parse('2026-12-08T17:00:00Z'); calls = []; asked = new Map();
    const b = (await call({ range: '7d' })).body, rows = E.filter(e => e.t >= Date.parse('2026-12-02T05:00:00Z') && e.t <= NOW);
    eq([b.totals, b.days.reduce((s, d) => s + d.views, 0), b.sampled], [{ visits: rows.filter(e => e.visit).length, views: rows.length }, rows.length, false], 'saved days and today add up, no visit twice');

    // Written once: never changed, whatever Cloudflare says later.
    NOW = Date.parse('2026-12-09T10:30:00Z');
    const before = await env.SALES_SNAPSHOTS.get('site-analytics:day:v1:2026-12-05'); calls = [];
    E.push({ ...E[0], t: Date.parse('2026-12-05T20:00:00Z') });
    try { await morning(); } finally { E.pop(); }
    eq(await env.SALES_SNAPSHOTS.get('site-analytics:day:v1:2026-12-05'), before, 'a saved day is never written again');

    // Only an exact day is saved; the next morning tries again.
    fresh(); NOW = Date.parse('2026-12-08T10:30:00Z'); sampling = f => (f.datetime_geq === '2026-12-05T05:00:00.000Z' ? 10 : 1);
    const part = await morning();
    ok(!(await saved()).includes('2026-12-05') && part.notExact.includes('2026-12-05') && (await saved()).includes('2026-12-04'), 'a day Cloudflare only estimates is not saved, the others are');
    NOW += 864e5; sampling = null; await morning();
    ok((await saved()).includes('2026-12-05'), 'and is picked up the next morning');

    fresh(); NOW = Date.parse('2026-12-07T19:00:00Z'); await morning();
    ok(!(await saved()).includes('2026-12-07') && (await saved()).includes('2026-12-05'), 'never the day still going, though it has visits');

    // Failing: said, nothing half written, and it doesn't stop the job.
    fresh(); NOW = Date.parse('2026-12-08T10:30:00Z'); failNext = '500';
    const f = await morning();
    ok(!f.error, 'one bad morning is no alert: six more follow');
    ok(f.ok === false && f.errors.length === 1 && !(await saved()).includes('2026-12-07') && (await saved()).includes('2026-12-05'), 'one day failing: reported, the other days saved');
    fresh(); failFrom = 1;
    const down = await morning();
    ok(/^2026-\d\d-\d\d: HTTP 500/.test(down.error || '') && !(await saved()).length, `a day still unsaved on its third morning: superviseCronJob is given an error to alert on (${down.error})`);
    fresh(); eq([(await morning({ ...env, CF_ANALYTICS_TOKEN: '' })).skipped, calls.length], ['not configured', 0], 'no Cloudflare token (staging): nothing asked');

    // November's clock change: that Eastern day is 25 hours.
    fresh(); NOW = Date.parse('2026-11-03T10:30:00Z'); await morning();
    ok(calls.some(c => c.f.datetime_geq === '2026-11-01T04:00:00.000Z' && c.f.datetime_leq === '2026-11-02T04:59:59.999Z'), 'Nov 1 is asked for whole, 25 hours');
  } finally { NOW = now0; sampling = null; }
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
  // The deals sign-up page (Brian, 2026-12-22): a page of the site by name, not one of the "other addresses".
  const was = E.length, other = b.otherViews;
  add('2026-12-05T19:00:00Z', '/deals', 'www.google.com', 'mobile', 'iOS', 2); add('2026-12-05T19:05:00Z', '/deals', 'bargainlane.com');
  add('2026-12-05T19:06:00Z', '/jukebox', 'bargainlane.com');   // and the Jukebox (2026-12-29)
  fresh(); const dealsView = (await call({ range: '7d' })).body;
  E.length = was;
  eq([dealsView.pages.find(p => p.path === '/deals'), dealsView.otherViews], [{ path: '/deals', name: 'Deals page', views: 3, visits: 2 }, other], 'the deals page: its views and arrivals, by name');
  eq(dealsView.pages.find(p => p.path === '/jukebox'), { path: '/jukebox', name: 'Jukebox', views: 1, visits: 0 }, 'the Jukebox too');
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
