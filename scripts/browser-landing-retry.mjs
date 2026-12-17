// Landing does not re-ask a failed E-Commerce or Live Sales read in a loop. A REAL BROWSER, both themes.
//
// 🛑 NOT PART OF `scripts/test.sh` — needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh && node scripts/browser-landing-retry.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// Problem Reports 62, 79 and 262 (2026-12): 134–159 failed ecom-overview / live-sales calls in ONE minute from one
// Landing. A failed read's finally() re-rendered Landing to show the error, the re-render called ecomLandingEnsure /
// liveLandingEnsure again, and nothing stopped it asking at once: a fetch-and-repaint loop for as long as the call
// kept failing. Now a failed range waits LANDING_RETRY_MS (30 s) before a repaint asks again. For each way a call
// fails (no answer at all, an HTTP 500), in light and dark:
//   1. a failed read is asked ONCE, not in a loop, and both cards say they couldn't load;
//   2. a repaint 10 s later (opening Landing again) does not ask again;
//   3. a repaint 31 s later asks again, once;
//   4. the Refresh button asks again at once, inside the wait, and a good answer replaces the error with figures.
// The clock is moved by shifting Date.now in the page, which is what the wait reads.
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

async function open(theme, mode) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.addInitScript(({ theme, mode }) => {
    try {
      localStorage.setItem('darkMode', String(theme !== 'light')); localStorage.setItem('darkFlavor', 'dark');
      sessionStorage.removeItem('retjg.activeBusiness'); localStorage.setItem('bioPromptDismissed', '1');
    } catch (e) {}
    // The clock the wait reads, movable from the test.
    const realNow = Date.now.bind(Date);
    window.__shift = 0;
    Date.now = () => realNow() + window.__shift;
    window.__mode = mode;                       // 'down' | '500' | 'ok', for both reads
    window.__calls = { ecom: 0, live: 0 };
    const J = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
    // A failure takes a moment, as a real one does: an instant one would starve the page of tasks.
    const failing = () => new Promise((res, rej) => setTimeout(() => window.__mode === 'down'
      ? rej(new TypeError('Load failed'))
      : res(J({ ok: false, error: 'Internal error' }, 500)), 25));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    window.fetch = async (u) => {
      const s = String(u);
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'x@example.com', name: 'X', role: 'superuser', pages: {},
        businesses: [{ id: 'bl', name: 'Bargain Lane', connected: true, unitCount: 5, unitNoun: 'store' },
                     { id: 'ecom', name: 'E-Commerce', connected: false, unitCount: 0, unitNoun: 'storefront' },
                     { id: 'live', name: 'Live Sales', connected: true, unitCount: 4, unitNoun: 'store' }] });
      if (s.includes('action=ecom-overview')) {
        window.__calls.ecom++;
        if (window.__mode !== 'ok') return failing();
        const agg = { sales: 500.25, shipping: 50, refunded: 0, orders: 5, units: 6, returns: 0, ebay: 500.25, poshmark: 0, other: 0 };
        return J({ ok: true, date: today, weekStart: today, monthStart: today.slice(0, 8) + '01', range: { from: today, to: today, days: 1 },
          budget: { monthly: 57000, today: 1900, week: 13300, month: 57000, period: 1900 },
          today: agg, week: agg, month: agg, period: agg, reporting: 3, reportingPeriod: 4,
          companies: [163, 164, 165, 166, 167].map(id => ({ id, name: 'Co ' + id, companyIds: [id], today: agg, week: agg, month: agg, period: agg, hours: new Array(24).fill(0) })),
          sync: { at: new Date().toISOString(), ok: true } });
      }
      if (s.includes('action=live-sales')) {
        window.__calls.live++;
        if (window.__mode !== 'ok') return failing();
        return J({ ok: true, units: [], channels: [], coverage: [], bl: [], shows: [], sync: {} });
      }
      if (/history_d1=true&store=/.test(s)) return J({ [today]: { week: 100, budget: 4200, retail: 2000, bin: 500, total: 2500, auction: 0, laborPct: 12 } });
      if (/[?&]store=[a-z0-9]+&since=/.test(s)) return J({ aggregate: { total: 900, retail: 700, bin: 200, avgCart: 21, avgItems: 4, orderCount: 40, avgTxnSec: 55, avgASP: 5 }, channels: null });
      return J({ ok: true });
    };
  }, { theme, mode });
  await page.goto('http://127.0.0.1:8098/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.setDateRange === 'function' && !document.getElementById('app')?.classList.contains('hidden'), { timeout: 15000 });
  return { ctx, page, errs };
}
const calls = (page) => page.evaluate(() => ({ ...window.__calls }));
const cards = (page) => page.evaluate(() => {
  const card = (name) => { const c = [...document.querySelectorAll('#landing-cards > div')].find(d => d.innerText.startsWith(name)); return c ? c.innerText : ''; };
  return { ecom: card('E-Commerce'), live: card('Live Sales') };
});
const reopen = async (page, shiftMs) => {
  await page.evaluate((ms) => { window.__shift = ms; window.navigateToPage('landing'); }, shiftMs);
  await page.waitForTimeout(800);
};

for (const theme of ['light', 'dark']) {
  for (const mode of ['down', '500']) {
    const tag = `${theme}, ${mode === 'down' ? 'no answer' : 'HTTP 500'}`;
    console.log(`\n── ${tag} ──`);
    const { ctx, page, errs } = await open(theme, mode);
    await page.waitForTimeout(3000);

    const c1 = await calls(page);
    ok(c1.ecom === 1, `E-Commerce is asked once, not in a loop (${c1.ecom} calls in 3 s)`);
    ok(c1.live === 1, `Live Sales is asked once, not in a loop (${c1.live} calls in 3 s)`);
    const k1 = await cards(page);
    ok(/Couldn’t load E-Commerce sales/.test(k1.ecom), 'the E-Commerce card says it couldn’t load');
    ok(/Couldn’t load live sales/.test(k1.live), 'the Live Sales card says it couldn’t load');

    await reopen(page, 10e3);
    const c2 = await calls(page);
    ok(c2.ecom === 1 && c2.live === 1, `opening Landing again 10 s later does not ask again (${c2.ecom}, ${c2.live})`);

    await reopen(page, 31e3);
    const c3 = await calls(page);
    ok(c3.ecom === 2 && c3.live === 2, `31 s later a repaint asks again, once each (${c3.ecom}, ${c3.live})`);

    await page.evaluate(() => { window.__mode = 'ok'; });
    await page.click('#lp-refresh');
    await page.waitForTimeout(1500);
    const c4 = await calls(page), k4 = await cards(page);
    ok(c4.ecom === 3 && c4.live === 3, `Refresh asks again at once, inside the wait (${c4.ecom}, ${c4.live})`);
    ok(!/Couldn’t load/.test(k4.ecom) && /\$500/.test(k4.ecom), 'a good E-Commerce answer replaces the error with its figures');
    ok(!/Couldn’t load/.test(k4.live) && k4.live.length > 0, 'a good Live Sales answer replaces the error');
    ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }
}

await b.close();
srv.close();
console.log(fail ? `\n${fail} FAILED` : `\nall ${pass} checks passed`);
process.exit(fail ? 1 : 0);
