// The dashboard's Weekly card counts today's live sales (online auction + Whatnot), as the Monthly
// card does, driven in a REAL BROWSER. Until 2026-12-29 it left them out until the nightly save.
//
// 🛑 NOT PART OF `scripts/test.sh` (needs playwright-core and a Chromium). Run by hand:
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-weekly-card-today.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//   DIST_DIR=<another build> runs it against that one, e.g. main's, to watch it fail there.
//
// By hand: today is Wed Dec 16, 2026. Each of the five stores sold 100 a day at the till from Sun
// Dec 13, and 7 so far today. Coliseum also has live sales: 20 on Monday and 30 today. Nothing sold
// Dec 1-12, so the week and the month are the same days: 3 x 5 x 100 + 20 = 1,520 before today.
// The week's budget is 4,200: 100 a day for those five and for Holland, closed but still budgeted.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { chromium } from 'playwright-core';
import { blockLiveApi } from './lib/no-live-api.mjs';
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const root = process.env.DIST_DIR || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
const types = { '.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, r));

const TODAY = '2026-12-16', MON = '2026-12-14';
// `todayRow`: what is saved for today before the nightly job: live sales, and sometimes a till total.
function buildData(todayRow) {
  const DATA = {};
  for (const st of ['BL1', 'BL2', 'BL4', 'BL14', 'BL16', 'BL8']) {
    DATA[st] = {};
    for (let i = 1; i <= 19; i++) {
      const d = `2026-12-${String(i).padStart(2, '0')}`, sold = st !== 'BL8' && d >= '2026-12-13' && d < TODAY;
      DATA[st][d] = { week: i < 6 ? 49 : i < 13 ? 50 : 51, budget: d >= '2026-12-13' ? 100 : null, total: sold ? 100 : null,
                      retail: sold ? 100 : null, bin: sold ? 0 : null, auction: st === 'BL1' && d === MON ? 20 : null,
                      laborPct: null, orderCount: sold ? 5 : null, snapshotTime: sold ? 'x' : null };
    }
  }
  Object.assign(DATA.BL1[TODAY], todayRow);
  return DATA;
}
let pass = 0, fail = 0;
const eq = (a, b, m) => { const c = JSON.stringify(a) === JSON.stringify(b); c ? pass++ : fail++; console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}${c ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`); };

const b = await chromium.launch({ executablePath: CHROME });
const CASES = [
  { name: 'live sales in today', row: { auction: 30 }, live: 7, total: '$1,585.00' },                       // 1,520 + 5 x 7 + 30
  { name: 'a till total saved for today too', row: { auction: 30, total: 6 }, live: 7, total: '$1,585.00' }, // live replaces the 6
  { name: 'none yet today', row: {}, live: 7, total: '$1,555.00' },
  { name: 'the tills have not answered', row: { auction: 30 }, live: null, total: '$1,550.00' },
];
await Promise.all(CASES.map(async (cs) => {
  const ctx = await b.newContext({ timezoneId: 'America/New_York', viewport: { width: 1400, height: 1200 } });
  const liveHits = await blockLiveApi(ctx);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(TODAY + 'T17:00:00Z'));
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.addInitScript(({ DATA, live }) => {
    try { localStorage.setItem('darkMode', 'false'); localStorage.setItem('bioPromptDismissed', '1'); } catch (e) {}
    const real = window.fetch;
    window.fetch = async (u, o) => {
      const s = String(u), J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'a@b.com', name: 'Admin', role: 'admin', stores: null, pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] });
      const q = s.includes('?') ? new URL(s, location.href).searchParams : null;
      if (s.includes('history_d1=true')) {
        const out = {};
        for (const [d, r] of Object.entries(DATA[q.get('store')] || {})) if (d >= q.get('from') && d <= q.get('to')) out[d] = r;
        return J(out);
      }
      if (q && q.get('since') && q.get('store')) {
        if (live == null) return J({ error: 'down' }, 500);
        return J({ aggregate: { total: live, retail: live, bin: 0, avgCart: live, avgItems: 1, orderCount: 1, avgTxnSec: null, avgASP: live } });
      }
      if (s.startsWith('https://api.retjghub.com/')) return window.__apiRest(s);
      return real(u, o);
    };
  }, { DATA: buildData(cs.row), live: cs.live });
  await page.goto(`http://localhost:${srv.address().port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof allStoreData === 'object' && Object.keys(allStoreData).length === 6 && !liveDataLoading, { timeout: 30000 });
  const cards = (preset, from, to) => page.evaluate(([preset, from, to]) => {
    setDateRange(preset, from, to);
    const t = (id) => (document.getElementById(id)?.textContent || '').trim();
    return { week: t('c-total'), month: t('c-month-total'), pct: t('bgt-w-pct') };
  }, [preset, from, to]);
  const want = Number(cs.total.replace(/[$,]/g, ''));
  eq(await cards('today'), { week: cs.total, month: cs.total, pct: `${Math.round(want / 4200 * 100)}% of target` }, `${cs.name}: Weekly = Monthly = ${cs.total}`);
  eq((await cards('custom', '2026-12-07', '2026-12-08')).week, '$0.00', `${cs.name}: another week gets none of today's`);
  eq(errs, [], `${cs.name}: no page errors`);
  eq(liveHits.length, 0, `${cs.name}: nothing reached the live API`);
  if (process.env.SHOT && cs === CASES[0]) { await page.evaluate(() => navigateToPage('dashboard')); await cards('today'); await page.waitForTimeout(800); await page.screenshot({ path: process.env.SHOT }); }
  await ctx.close();
}));
await b.close(); srv.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
