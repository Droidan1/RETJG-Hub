// Opening Settings does not ask for item costs; opening Admin › Costs does. Driven in a REAL BROWSER, both themes.
//
// 🛑 NOT PART OF `scripts/test.sh` — needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh && node scripts/browser-settings-item-costs.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// Problem Report 290 (2026-12-17): a manager tapped Settings and the page at once sent GET ?action=item-costs,
// which the worker refuses below admin (403 NEED_ADMIN). The call was left in the Settings hook from when the Item
// Master panel lived there; its status line now lives in Admin › Bargain Lane › Costs, which only a superuser opens.
//   1. a manager and an admin open Settings: no item-costs call at all;
//   2. a superuser opens Settings: no item-costs call either (nothing on Settings shows it);
//   3. a superuser opens Admin › Costs from the rail: ONE GET, and the status line shows the count, where it used
//      to sit on "Status: not loaded yet." unless Settings had been visited first.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n');
  process.exit(2);
}
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';

import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('\ndist/ is not built. Run: bash scripts/build.sh\n'); process.exit(2);
}
const types = { '.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(8098, r));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

const b = await chromium.launch({ executablePath: CHROME });

async function open(role, scheme) {
  const ctx = await b.newContext({ timezoneId: 'America/New_York', viewport: { width: 1400, height: 900 }, colorScheme: scheme });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.addInitScript(({ role, dark }) => {
    try { localStorage.setItem('darkMode', dark ? 'true' : 'false'); } catch (e) {}
    try { sessionStorage.setItem('retjg.activeBusiness', 'bl'); } catch (e) {}
    window.__itemCosts = [];
    const real = window.fetch;
    // Every worker call is answered here: nothing reaches api.retjghub.com.
    window.fetch = async (u, o) => {
      const s = String(u);
      if (!s.includes('api.retjghub.com')) return real(u, o);
      const J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'u@b.com', name: 'U', role,
        stores: role === 'manager' ? ['BL1'] : null, pages: {},
        businesses: [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true }] });
      if (s.includes('action=item-costs')) {
        window.__itemCosts.push((o && o.method) || 'GET');
        // What the worker's requireAdminAccess answers a GET.
        if (role !== 'admin' && role !== 'superuser') return J({ error: 'Forbidden', code: 'NEED_ADMIN' }, 403);
        return J({ items: {}, importedAt: '2026-12-01T15:00:00.000Z', count: 4321 });
      }
      return J({});
    };
  }, { role, dark: scheme === 'dark' });
  await page.goto('http://localhost:8098/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const n = document.getElementById('nav-settings');
    return n && !n.classList.contains('hidden') && typeof window.navigateToPage === 'function';
  }, { timeout: 30000 });
  await page.waitForTimeout(800);
  return { ctx, page, errs };
}
const calls = (page) => page.evaluate(() => window.__itemCosts.slice());

for (const scheme of ['light', 'dark']) {
  console.log(`\n── ${scheme} ──`);

  for (const role of ['manager', 'admin', 'superuser']) {
    const { ctx, page, errs } = await open(role, scheme);
    const before = (await calls(page)).length;
    await page.evaluate(() => window.navigateToPage('settings'));
    await page.waitForTimeout(800);
    ok(await page.isVisible('#page-settings'), `${role}: Settings opens`);
    const after = await calls(page);
    ok(before === 0 && after.length === 0, `${role}: opening Settings makes no item-costs call (${after.length})`);
    ok(errs.length === 0, `${role}: no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }

  const { ctx, page, errs } = await open('superuser', scheme);
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await page.waitForSelector('#ad-side [data-ad-group]', { timeout: 10000 });
  ok((await calls(page)).length === 0, 'superuser: Admin opens without asking for item costs');
  // Admin's sidebar, as a desktop superuser clicks it: open Bargain Lane's group if it is shut, then Costs.
  const sel = '#ad-side .nav-item[data-ad-tool="costs"]';
  const sub = await page.$eval(sel, n => (n.closest('[data-ad-sub]') && !n.getClientRects().length) ? n.closest('[data-ad-sub]').dataset.adSub : null);
  if (sub) await page.click(`#ad-side [data-ad-group="${sub}"]`);
  await page.click(sel);
  await page.waitForFunction(() => /4,321 items/.test(document.getElementById('im-summary').textContent), { timeout: 5000 })
    .catch(() => {});
  const got = await calls(page);
  ok(got.length === 1 && got[0] === 'GET', `superuser: opening Costs makes one GET (${JSON.stringify(got)})`);
  const summary = await page.textContent('#im-summary');
  ok(/4,321 items · imported/.test(summary), `superuser: the status line fills ("${summary.trim()}")`);
  ok(await page.isVisible('#im-summary'), 'superuser: the status line is on screen');
  ok(errs.length === 0, `superuser: no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await ctx.close();
}

await b.close();
srv.close();
console.log(fail ? `\n${fail} FAILED` : `\nall ${pass} checks passed`);
process.exit(fail ? 1 : 0);
