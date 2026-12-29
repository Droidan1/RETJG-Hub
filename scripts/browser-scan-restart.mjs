// A phone that closes the Hub behind its camera app (Brian, 2026-12-29): on an older Android, "Scan pallet tag" on
// Mark Out of Stock came back to the Dashboard, the photo gone and nothing in Problem reports. In a REAL BROWSER.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-scan-restart.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// The kill is a real one: CDP Page.crash ends the page's process, so no pagehide and no timer runs, and a new page in
// the same browser has its localStorage but not its sessionStorage, as a relaunched app may.
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch (e) { console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n'); process.exit(2); }
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('No dist/ — run bash scripts/build.sh first.'); process.exit(2); }
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' };
const srv = http.createServer((q, s) => {
  const p = q.url.split('?')[0], f = path.join(root, p === '/' ? 'index.html' : p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
const PHOTO = path.join(repo, 'icon-192.png');

let passed = 0, failed = 0;
const check = (c, m) => { if (c) passed++; else { failed++; console.log('  ✗ ' + m); } };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

function mocks({ who }) {
  try { localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1'); } catch (e) {}
  window.__calls = []; window.__reports = [];
  const J = (x, st = 200) => new Response(JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json' } });
  const real = window.fetch;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith('https://')) return real(u, o);
    const url = new URL(s), action = url.searchParams.get('action') || '';
    window.__calls.push({ action, q: url.search });
    if (action === 'auth-me') return J(who);
    if (action === 'problem-report') { window.__reports.push(JSON.parse(o.body)); return J({ ok: true }); }
    if (action === 'mos-list') return J({ ok: true, rows: [], months: [], truncated: false });
    if (action === 'mos-pallets') return J({ ok: true, pallets: [{ id: 1, name: 'PALLET ONE', item_no: '50201', cost_cents: 12550 }] });
    if (action === 'mos-pallet-scan') return window.__hang ? new Promise(() => {}) : J({ ok: true, fields: { barcode: 'PRM-1-2', item_no: '50201', pallet_name: 'PALLET ONE' },
      match: { id: 1, name: 'PALLET ONE', item_no: '50201', cost_cents: 12550 }, match_by: 'item' });
    if (action === 'auth-logout') return J({ ok: true });
    return J({ ok: false, error: 'not in this harness' }, 404);
  };
}
const BL = { id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true };
const LIVE = { id: 'live', name: 'Live Sales', unitNoun: 'channel', unitCount: 2, connected: true };
const MANAGER = { authenticated: true, email: 'alex@example.com', name: 'Alex M', role: 'manager', stores: ['BL1', 'BL4'], pages: {}, businesses: [BL] };
const SUPER = { authenticated: true, email: 'sam@example.com', name: 'Sam S', role: 'superuser', stores: [], pages: {}, businesses: [BL, LIVE] };
const FLOOR = { authenticated: true, email: '', name: 'Kim F', role: 'staff', associate: true, stores: ['BL4'], pages: { 'bin-dump': 'edit', mos: 'edit' }, businesses: [BL] };
const NO_MOS = { ...FLOOR, name: 'Lee G', pages: { 'bin-dump': 'edit' } };

const b = await chromium.launch({ executablePath: CHROME });
const mine = new AsyncLocalStorage();   // each section's own contexts: the sections run at the same time
async function ctxFor(o = {}) {
  const c = await b.newContext({ viewport: o.desktop ? { width: 1280, height: 900 } : { width: 390, height: 844 }, isMobile: !o.desktop, hasTouch: !o.desktop,
    timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: o.sw ? 'allow' : 'block' });
  mine.getStore().push(c);
  return c;
}
async function boot(ctx, who) {
  const page = await ctx.newPage();
  page.errs = []; page.on('pageerror', e => page.errs.push(String(e)));
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(mocks, { who });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await ready(page);
  return page;
}
async function ready(page) {
  await page.waitForFunction(() => window.__calls && window.__calls.some(c => c.action === 'auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(700);
}
const shown = page => page.evaluate(() => [...document.querySelectorAll('[id^="page-"]')].filter(n => n.offsetParent && !n.classList.contains('hidden')).map(n => n.id.slice(5))[0]);
const dialog = page => page.evaluate(() => { const d = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],#ui-dialog')].find(n => n.offsetParent || getComputedStyle(n).position === 'fixed' && n.offsetHeight); return d ? d.innerText : ''; });
const restarts = page => page.evaluate(() => window.__reports.filter(r => /camera/i.test(r.message)));
async function toPallet(page, store) {
  await page.evaluate(() => window.navigateToPage('mos'));
  await page.waitForTimeout(300);
  if (store) await page.selectOption('#mos-store', store);
  await page.click('#mos-mode-pallet');
  await page.waitForFunction(() => document.querySelectorAll('#mos-pallet option').length > 1, null, { timeout: 4000 });
}
async function openCamera(page) {
  // On a phone the Hub's own camera comes first (browser-hub-camera.mjs); this check is about the phone's.
  await page.click('#mos-ptag-btn'); await page.waitForTimeout(150);
  if (!(await page.evaluate(() => document.getElementById('hub-cam').open))) return;
  const fc = page.waitForEvent('filechooser', { timeout: 4000 });
  await page.click('#hc-phone');
  return fc;
}
async function kill(page) {
  const cdp = await page.context().newCDPSession(page);
  const gone = page.waitForEvent('crash', { timeout: 8000 });
  cdp.send('Page.crash').catch(() => {});
  await gone;
}
const running = [];
function section(name, fn) {
  const own = [];
  running.push(mine.run(own, async () => {
    try { await fn(); } catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
    for (const c of own) await c.close().catch(() => {});
  }));
}

section('1. killed behind the camera', async () => {
  const ctx = await ctxFor();
  let page = await boot(ctx, MANAGER);
  eq(await shown(page), 'dashboard', 'a normal start opens the Dashboard');
  await toPallet(page, 'BL4');
  await openCamera(page);
  await kill(page);
  page = await boot(ctx, MANAGER);
  eq(await shown(page), 'mos', '🔑 the Hub comes back to Mark Out of Stock');
  eq(await page.evaluate(() => [document.getElementById('mos-store').value, document.getElementById('mos-mode-pallet').getAttribute('aria-pressed')]),
    ['BL4', 'true'], 'on the same store, with Pallet chosen');
  const says = await dialog(page);
  check(/camera/i.test(says) && /photo/i.test(says), `it says the photo was lost (${JSON.stringify(says)})`);
  const r = await restarts(page);
  eq(r.map(x => [x.kind, x.page, x.message]), [['error', 'mos', 'Page closed while the camera was open: #mos-ptag']], '🔑 and it is reported once, under the page it happened on');
  eq(page.errs, [], 'no page errors');
  // The next start is an ordinary one.
  await page.close();
  page = await boot(ctx, MANAGER);
  eq([await shown(page), (await restarts(page)).length], ['dashboard', 0], 'the start after that is ordinary');
});

section('2. killed while the photo is being read', async () => {
  const ctx = await ctxFor();
  let page = await boot(ctx, MANAGER);
  await toPallet(page);
  await page.evaluate(() => { window.__hang = true; });
  const fc = await openCamera(page);
  await fc.setFiles(PHOTO);
  await page.waitForTimeout(500);
  await kill(page);
  page = await boot(ctx, MANAGER);
  eq([await shown(page), (await restarts(page)).length], ['mos', 1], 'comes back to the page, and reports it');

  const c2 = await ctxFor(); page = await boot(c2, MANAGER);
  await page.evaluate(() => window.navigateToPage('mos')); await page.waitForTimeout(300);
  await page.selectOption('#mos-store', 'BL4');
  await page.click('[onclick="mosPhotoPick()"]');
  await Promise.all([page.waitForEvent('filechooser', { timeout: 4000 }), page.click('#hc-phone')]);
  await kill(page); page = await boot(c2, MANAGER);
  eq([await shown(page), await page.evaluate(() => [document.getElementById('mos-store').value, document.getElementById('mos-mode-sticker').getAttribute('aria-pressed')])],
    ['mos', ['BL4', 'true']], "a sticker's Photo button: the same page and store, on Sticker");
});

section('3. no false alarm', async () => {
  let ctx = await ctxFor();
  let page = await boot(ctx, MANAGER);
  await toPallet(page);
  const fc = await openCamera(page);
  await fc.setFiles(PHOTO);
  await page.waitForFunction(() => !document.getElementById('mos-ptag-read').hidden, null, { timeout: 5000 });
  await page.waitForTimeout(15500);
  await kill(page);
  page = await boot(ctx, MANAGER);
  eq([await shown(page), (await restarts(page)).length], ['dashboard', 0], 'a photo read well before: an ordinary start');

  ctx = await ctxFor(); page = await boot(ctx, MANAGER);
  await toPallet(page); await openCamera(page);
  await page.evaluate(() => document.getElementById('mos-ptag').dispatchEvent(new Event('cancel', { bubbles: true })));
  await kill(page); page = await boot(ctx, MANAGER);
  eq([await shown(page), (await restarts(page)).length], ['dashboard', 0], 'the camera closed without a photo');

  ctx = await ctxFor(); page = await boot(ctx, MANAGER);
  await toPallet(page); await openCamera(page);
  await page.reload(); await ready(page);
  eq([await shown(page), (await restarts(page)).length], ['dashboard', 0], 'a reload the person asked for');

  ctx = await ctxFor(); page = await boot(ctx, MANAGER);
  await toPallet(page); await openCamera(page);
  await page.evaluate(() => { const k = 'hubBack', m = JSON.parse(localStorage.getItem(k) || '{}'); m.t = Date.now() - 11 * 60e3; localStorage.setItem(k, JSON.stringify(m)); });
  await kill(page); page = await boot(ctx, MANAGER);
  eq([await shown(page), (await restarts(page)).length], ['dashboard', 0], 'reopened more than 10 minutes later');

  ctx = await ctxFor({ desktop: true }); page = await boot(ctx, MANAGER);
  await toPallet(page); await openCamera(page);
  const second = await boot(ctx, MANAGER);
  eq([await shown(second), (await restarts(second)).length], ['dashboard', 0], 'a computer: a file window open in one tab is nothing to a second');

  ctx = await ctxFor(); page = await boot(ctx, MANAGER);
  await page.evaluate(() => localStorage.setItem('hubBack', '{"t":'));
  await page.close(); page = await boot(ctx, MANAGER);
  eq([await shown(page), page.errs], ['dashboard', []], 'an unreadable note is ignored');
});

section('4. who comes back where', async () => {
  let ctx = await ctxFor(), page = await boot(ctx, SUPER);
  await page.evaluate(() => window.enterBusiness('bl'));
  await toPallet(page, 'BL16'); await openCamera(page); await kill(page);
  page = await boot(ctx, SUPER);
  eq([await shown(page), await page.evaluate(() => document.getElementById('mos-store').value)], ['mos', 'BL16'], 'several businesses: back in Bargain Lane, not at the business picker');

  ctx = await ctxFor(); page = await boot(ctx, FLOOR);
  eq(await shown(page), 'bin-dump', 'an associate starts on their first page');
  await toPallet(page); await openCamera(page); await kill(page);
  page = await boot(ctx, FLOOR);
  eq([await shown(page), (await restarts(page)).length], ['mos', 1], '...and comes back to Mark Out of Stock');

  ctx = await ctxFor(); page = await boot(ctx, FLOOR);
  await toPallet(page); await openCamera(page); await kill(page);
  page = await boot(ctx, NO_MOS);
  eq([await shown(page), await dialog(page)], ['bin-dump', ''], '🛑 someone without that page is not sent to it');
});

section('5. a new version arriving', async () => {
  const ctx = await ctxFor({ sw: true });
  let page = await boot(ctx, MANAGER);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.waitForTimeout(800);
  await page.reload(); await ready(page);
  check(await page.evaluate(() => !!navigator.serviceWorker.controller), 'the service worker controls the page (or this section proves nothing)');
  await toPallet(page); await openCamera(page);
  await page.evaluate(() => { window.__same = true; navigator.serviceWorker.dispatchEvent(new Event('controllerchange')); });
  await page.waitForTimeout(1200);
  eq([await page.evaluate(() => !!window.__same), await shown(page)], [true, 'mos'], '🔑 it does not reload the page behind an open camera');
  await page.evaluate(() => document.getElementById('mos-ptag').dispatchEvent(new Event('cancel', { bubbles: true })));
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => { navigator.serviceWorker.dispatchEvent(new Event('controllerchange')); })]);
  await ready(page);
  eq([await page.evaluate(() => !!window.__same), await shown(page)], [false, 'mos'], '🔑 with no camera open it reloads, and comes back to the same page');
  eq([(await restarts(page)).length, await dialog(page)], [0, ''], '...with no report and no message');
  // Signing out leaves nothing behind.
  await toPallet(page); await openCamera(page);
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => { window.logout(); })]);
  eq(await page.evaluate(() => localStorage.getItem('hubBack')), null, 'signing out leaves no note for the next person');
});

await Promise.all(running);
await b.close(); srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
