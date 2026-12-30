// The business gate is FAIL-CLOSED: an action in neither list is refused at
// runtime. That is only safe if the lists demonstrably cover every routed
// action — otherwise a gap is a production 403 instead of a red test. This
// suite is that guarantee, plus the access assertions.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, ctx, req, blockNetwork } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };

const src = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
const listOf = (name) => new Set(
  [...src.slice(src.indexOf(name)).slice(0, 4000).matchAll(/"([a-z0-9-]+)"/g)].map(m => m[1]));

// ── COMPLETENESS: every routed action is classified ────────────────────────
{
  const routed = [...new Set([...src.matchAll(/get\(\s*"action"\s*\)\s*===\s*"([a-z0-9-]+)"/g)]
    .map(m => m[1]))].sort();
  const agnostic = listOf('const BUSINESS_AGNOSTIC_ACTIONS');
  const mapped = new Set([...src.matchAll(/\["([a-z0-9-]+)",\s*"([a-z]+)"\]/g)].map(m => m[1]));
  const missing = routed.filter(a => !agnostic.has(a) && !mapped.has(a));
  ok(routed.length > 100, `found the routed actions (${routed.length})`);
  ok(missing.length === 0,
     `EVERY routed action is classified — unclassified would 403 in prod: [${missing.join(', ')}]`);
}

blockNetwork();
const worker = await loadWorker(repo);
const { db, env } = makeEnv(repo);
db.exec(fs.readFileSync(path.join(repo, 'migration-031.sql'), 'utf8'));
const get = async (a, user) => (await worker.fetch(req(`/?action=${a}`, { user }), env, ctx)).status;

// ── a user WITH the bl grant reaches bl-scoped actions ─────────────────────
{
  ok(await get('weekly-summary', 'u-mgr1') !== 403, 'manager with a bl grant is not business-blocked');
  ok(await get('auth-me', 'u-mgr1') === 200, 'auth-me is never business-gated (it is how you learn your businesses)');
}

// ── a user WITHOUT a bl grant is refused bl-scoped actions ─────────────────
{
  db.prepare("DELETE FROM user_grants WHERE user_id='u-mgr1'").run();
  db.prepare("UPDATE users SET stores=NULL WHERE id='u-mgr1'").run();
  const s = await get('weekly-summary', 'u-mgr1');
  ok(s === 403, `a user holding NO bl grant is refused a bl action, got ${s}`);
  ok(await get('auth-me', 'u-mgr1') === 200, 'but auth-me still works, so they can be told why');
}

// ── Deals email campaigns (Klaviyo Phase 3a, migration-114): every action is Bargain Lane's ──
// Listed by name, so a new campaign action that isn't classified (or is classified as another business) fails here.
// u-mgr1 holds no bl grant from the block above, so the gate refuses each one before its handler runs.
{
  const CAMPAIGN_ACTIONS = ['marketing-campaigns', 'marketing-campaign-get', 'marketing-campaign-stats', 'marketing-campaign-save',
    'marketing-campaign-delete', 'marketing-campaign-image', 'marketing-campaign-test', 'marketing-campaign-send',
    'marketing-campaign-pause', 'marketing-campaign-resume', 'marketing-campaign-cancel', 'marketing-engagement-backfill'];
  const routed = new Set([...src.matchAll(/get\(\s*"action"\s*\)\s*===\s*"([a-z0-9-]+)"/g)].map(m => m[1]));
  for (const a of CAMPAIGN_ACTIONS) {
    ok(routed.has(a), `${a} is routed`);
    ok(new RegExp(`\\["${a}", "bl"\\]`).test(src), `${a} is classified Bargain Lane (ACTION_BUSINESS)`);
    const r = await worker.fetch(req(`/?action=${a}`, { user: 'u-mgr1' }), env, ctx);
    const b = JSON.parse(await r.text());
    ok(r.status === 403 && b.code === 'NO_BUSINESS_ACCESS' && b.business === 'bl', `${a}: a user with no bl grant is refused by the gate, got ${r.status} ${b.code}`);
  }
}

// ── the FAIL-CLOSED backstop actually fires ────────────────────────────────
// An action in neither list is refused. The completeness test above means this
// never happens in practice, so without exercising it directly the branch is
// untestable — and an untested fail-closed branch is just an assumption.
{
  const r = await worker.fetch(req('/?action=some-future-ecom-endpoint', { user: 'u-su' }), env, ctx);
  const b = JSON.parse(await r.text());
  ok(r.status === 403 && b.code === 'UNCLASSIFIED_ACTION',
     `an unclassified action is REFUSED even for a superuser, got ${r.status} ${b.code}`);
}

// ── superuser reaches everything via the flag, holding zero grants ─────────
{
  ok(await get('weekly-summary', 'u-su') !== 403, 'superuser passes the business gate on the flag alone');
}

// ── action-less Bargain Lane sales routes enforce the bl business gate ─────
// ?history_d1=true, ?history=true, and ?store= carry no ?action= parameter.
// An admin granted only 'ecom' or 'live' (no 'bl' grant) must be refused with
// 403 NO_BUSINESS_ACCESS before any handler runs, while a bl admin, superuser,
// and X-Snapshot-Secret machine callers keep working.
{
  db.prepare("INSERT OR IGNORE INTO businesses (id, name, unit_noun, source, active) VALUES ('live', 'Live Sales', 'channel', 'whatnot', 1)").run();
  db.prepare("INSERT INTO users (id, email, role, stores, status, created_at) VALUES ('u-ecom-admin', 'ecom-admin@example.test', 'admin', NULL, 'active', '2026-01-01')").run();
  db.prepare("INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-ecom-admin', 'ecom', 'admin', NULL)").run();
  db.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('sess-u-ecom-admin', 'u-ecom-admin', '2099-01-01T00:00:00.000Z', '2026-01-01')").run();

  db.prepare("INSERT INTO users (id, email, role, stores, status, created_at) VALUES ('u-live-admin', 'live-admin@example.test', 'admin', NULL, 'active', '2026-01-01')").run();
  db.prepare("INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-live-admin', 'live', 'admin', NULL)").run();
  db.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('sess-u-live-admin', 'u-live-admin', '2099-01-01T00:00:00.000Z', '2026-01-01')").run();

  const probes = [
    ['history_d1', '/?history_d1=true&store=BL1&from=2026-01-01&to=2026-01-02'],
    ['history',    '/?history=true&store=BL1&from=2026-01-01&to=2026-01-02'],
    ['store',      '/?store=BL1'],
  ];

  for (const user of ['u-ecom-admin', 'u-live-admin']) {
    for (const [label, urlPath] of probes) {
      const r = await worker.fetch(req(urlPath, { user }), env, ctx);
      const b = JSON.parse(await r.text());
      ok(r.status === 403 && b.code === 'NO_BUSINESS_ACCESS' && b.business === 'bl',
         `${user} refused on action-less ${label} route, got ${r.status} ${b.code} ${b.business}`);
    }
  }

  for (const user of ['u-admin', 'u-su']) {
    const rD1 = await worker.fetch(req('/?history_d1=true&store=BL1&from=2026-01-01&to=2026-01-02', { user }), env, ctx);
    ok(rD1.status === 200, `${user} reaches ?history_d1=true (got ${rD1.status})`);
    const rKv = await worker.fetch(req('/?history=true&store=BL1&from=2026-01-01&to=2026-01-02', { user }), env, ctx);
    ok(rKv.status === 200, `${user} reaches ?history=true (got ${rKv.status})`);
    const rLive = await worker.fetch(req('/?store=BL1', { user }), env, ctx);
    ok(rLive.status !== 403, `${user} passes business gate on ?store=BL1 (got ${rLive.status})`);
  }

  const rSecret = await worker.fetch(req('/?history_d1=true&store=BL1&from=2026-01-01&to=2026-01-02', { secret: env.SNAPSHOT_SECRET }), env, ctx);
  ok(rSecret.status === 200, `X-Snapshot-Secret bypasses business gate on action-less route (got ${rSecret.status})`);
}

// ── allowedUnits is business-parameterised and fails CLOSED ────────────────
// The point of splitting allowedStores: a non-bl business must NOT inherit
// Bargain Lane's store list through the legacy users.stores fallback.
{
  const src2 = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
  const grab = (re) => src2.match(re)[0];
  const m = new Function(
    grab(/function grantFor\(user, businessId\) \{[\s\S]*?\n\}/) + '\n' +
    grab(/function allowedUnits\(user, businessId\) \{[\s\S]*?\n\}/) + '\n' +
    grab(/function allowedStores\(user\) \{[\s\S]*?\n\}/) +
    '; return { allowedUnits, allowedStores };')();

  // A manager with a bl grant and a legacy stores column.
  const mgr = { id: 'm', role: 'manager', stores: ['BL1', 'BL4'],
                grants: [{ business_id: 'bl', role: 'manager', units: ['BL1'] }] };
  ok(JSON.stringify(m.allowedStores(mgr)) === '["BL1"]', 'bl reads the grant');
  ok(JSON.stringify(m.allowedUnits(mgr, 'ecom')) === '[]',
     `ecom fails CLOSED for a bl-only manager, got ${JSON.stringify(m.allowedUnits(mgr, 'ecom'))}`);

  // No grants at all: bl still falls back to the legacy column (transitional),
  // but no other business may.
  const legacy = { id: 'l', role: 'manager', stores: ['BL2'], grants: [] };
  ok(JSON.stringify(m.allowedStores(legacy)) === '["BL2"]', 'bl keeps the transitional fallback');
  ok(JSON.stringify(m.allowedUnits(legacy, 'ecom')) === '[]',
     'a non-bl business NEVER inherits users.stores');

  // An ecom grant resolves on its own terms.
  const ec = { id: 'e', role: 'manager', stores: ['BL1'],
               grants: [{ business_id: 'ecom', role: 'manager', units: ['SHOP1'] }] };
  ok(JSON.stringify(m.allowedUnits(ec, 'ecom')) === '["SHOP1"]', 'ecom units resolve from the ecom grant');
  ok(JSON.stringify(m.allowedUnits(ec, 'bl')) === '["BL1"]',
     'and bl still falls back for that same user (transitional, bl-only)');

  // Live Sales (migration-085): no grant fails CLOSED even for a manager with Bargain Lane
  // stores — the users.stores fallback never leaks into another business — and a live grant
  // with NULL units is every live store.
  ok(JSON.stringify(m.allowedUnits(mgr, 'live')) === '[]', 'live fails CLOSED for a bl-only manager');
  const lv = { id: 'l', role: 'manager', stores: ['BL1'], grants: [{ business_id: 'live', role: 'manager', units: null }] };
  ok(m.allowedUnits(lv, 'live') === null, 'a live grant with NULL units is every live store');
  const lv1 = { id: 'l1', role: 'manager', stores: ['BL1'], grants: [{ business_id: 'live', role: 'manager', units: '["BL14"]' }] };
  ok(JSON.stringify(m.allowedUnits(lv1, 'live')) === '["BL14"]', 'live units resolve from the live grant (JSON text)');
}

// ── ...and the app does not ask for what it would be refused ───────────────
// loadAll() runs at every sign-in and refresh, and ends by painting "Failed to load: Coliseum, … Data may be
// incomplete." over whichever page is open. Once the gate above refuses an account without Bargain Lane, asking
// anyway shows that error to someone with nothing wrong. The real loadAll from index.html is run here:
// renderSkeletonCards is the first thing it does once it has decided to load, so reaching it means "it loads".
{
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  const fn = (head) => {
    const at = html.indexOf(head), end = html.indexOf('\n  }\n', at);
    if (at < 0 || end < 0) throw new Error(`index.html: ${head} not found`);
    return html.slice(at, end + 4);
  };
  const roles = (html.match(/const FINANCIAL_ROLES = \[[^\]]*\];/) || [])[0];
  const src = [roles, fn('function canSeeFinancials(user) {'), fn('function userBusinesses(user) {'), fn('async function loadAll(force = false) {')].join('\n');
  const run = async (currentUser) => {
    const hidden = { splash: false, app: true, 'error-banner': true };
    const el = (id) => ({ classList: { add: () => { hidden[id] = true; }, remove: () => { hidden[id] = false; } } });
    const LOADS = new Error('loads');
    const loadAll = new Function('currentUser', 'el', 'renderSkeletonCards', `${src}\nreturn loadAll;`)(currentUser, el, () => { throw LOADS; });
    const loads = await loadAll().then(() => false, (e) => { if (e !== LOADS) throw e; return true; });
    return { loads, shell: hidden.splash && !hidden.app };
  };
  const who = (role, ...ids) => ({ role, businesses: ids.map(id => ({ id })) });
  for (const [label, user, want] of [
    ['a Live Sales admin',                  who('admin', 'live'),                       false],
    ['an E-Commerce manager',               who('manager', 'ecom'),                     false],
    ['an E-Commerce and Live Sales admin',  who('admin', 'ecom', 'live'),               false],
    ['a Bargain Lane manager',              who('manager', 'bl'),                       true],
    ['a Bargain Lane and Live Sales admin', who('admin', 'bl', 'live'),                 true],
    ['a superuser',                         who('superuser', 'bl', 'ecom', 'live'),     true],
    // Empty means the list could not be worked out, not "none": landingPageFor sends them to the dashboard.
    ['an account whose businesses did not resolve', who('admin'),                       true],
  ]) {
    const r = await run(user);
    ok(r.loads === want, `${label} ${want ? 'loads' : 'does not ask for'} the stores' sales`);
    ok(r.shell, `${label} still gets past the splash screen`);
  }
}

console.log(`\n  ${pass} passed, ${fail} failed`);
if (fail || pass === 0) process.exit(1);
