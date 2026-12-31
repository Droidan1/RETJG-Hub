// South Bend (BL2) closed after Mon 2026-12-28, driven in a REAL BROWSER: which stores the
// dashboard, the landing page and All Stores draw and count, and that its December sales stay
// in every total that covers them.
//
// 🛑 NOT PART OF `scripts/test.sh` (needs playwright-core and a Chromium). Run by hand:
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-south-bend-closed.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//   DIST_DIR=<another build> runs it against that one, e.g. main's, to watch it fail there.
//
// By hand: the four open stores sell 100 a day and 7 so far today; South Bend sold 50 a day
// through Dec 28. No budgets from Dec 27, as in the real Sheet.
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
const URL0 = `http://localhost:${srv.address().port}/`;

const OPEN = ['BL1', 'BL4', 'BL14', 'BL16'];
const shift = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
function buildData(today) {
  const DATA = {};
  for (const st of [...OPEN, 'BL2', 'BL8']) {
    DATA[st] = {};
    for (let d = '2026-11-01'; d <= today; d = shift(d, 1)) {
      const sold = st === 'BL8' ? 0 : st === 'BL2' ? (d <= '2026-12-28' ? 50 : null) : 100;
      if (sold == null) continue;                                  // closed: no row, as in prod
      const wk = d < '2026-12-27' ? Math.floor((Date.parse(d) - Date.parse('2025-12-28')) / 604800000) + 1
                                  : Math.floor((Date.parse(d) - Date.parse('2026-12-27')) / 604800000) + 1;
      const past = d < today;
      DATA[st][d] = { week: wk, budget: d <= '2026-12-26' ? 100 : null, total: past ? sold : null, retail: past ? sold : null,
                      bin: past ? 0 : null, auction: null, laborPct: null, orderCount: past && sold ? 5 : null, snapshotTime: past ? 'x' : null };
    }
  }
  return DATA;
}
let pass = 0, fail = 0;
const eq = (a, b, m) => { const c = JSON.stringify(a) === JSON.stringify(b); c ? pass++ : fail++; console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}${c ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`); };

const b = await chromium.launch({ executablePath: CHROME });
// `cards`, `count` and `total` are the dashboard for each range; `polled` is who gets a live fetch.
const FOUR = ['Coliseum', 'Dupont', 'Battle Creek', 'Indy East'], FIVE = ['Coliseum', 'South Bend', ...FOUR.slice(1)];
const CASES = [
  { today: '2026-12-28', polled: 5, today_: { cards: FIVE, count: '5 of 5 reporting', total: '$35.00' }, landing: 5,
    month: { cards: FIVE, count: '5 of 5 reporting', total: '$12,185.00' }, week: '5 / 5' },          // 27 x 450 + 35
  { today: '2026-12-29', polled: 4, today_: { cards: FOUR, count: '4 of 4 reporting', total: '$28.00' }, landing: 4,
    month: { cards: FIVE, count: '5 of 5 reporting', total: '$12,628.00' }, week: '5 / 5' },          // 28 x 450 + 28
  { today: '2027-01-05', polled: 4, today_: { cards: FOUR, count: '4 of 4 reporting', total: '$28.00' }, landing: 4,
    month: { cards: FOUR, count: '4 of 4 reporting', total: '$1,628.00' }, week: '4 / 4',             // 4 x 400 + 28
    december: { cards: FIVE, total: '$13,800.00' } },                                                 // 31 x 400 + 28 x 50
];
await Promise.all(CASES.map(async (cs) => {
  const ctx = await b.newContext({ timezoneId: 'America/New_York', viewport: { width: 1400, height: 1200 } });
  const liveHits = await blockLiveApi(ctx);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(cs.today + 'T17:00:00Z'));
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.addInitScript(({ DATA }) => {
    try { localStorage.setItem('darkMode', 'false'); localStorage.setItem('bioPromptDismissed', '1'); } catch (e) {}
    window.__polled = [];
    const real = window.fetch;
    window.fetch = async (u, o) => {
      const s = String(u), J = (x) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'a@b.com', name: 'Admin', role: 'admin', stores: null, pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true },
        { id: 'live', name: 'Live Sales', unitNoun: 'store', unitCount: 4, connected: true }] });
      // Live Sales as the worker sends it: South Bend is still one of its four stores. Two stores sold.
      if (s.includes('action=live-sales')) { const to = new URL(s, location.href).searchParams.get('to');
        return J({ ok: true, units: ['BL1', 'BL14', 'BL16', 'BL2'].map(code => ({ code, name: code })), shows: [],
          channels: ['BL1', 'BL14'].map(store => ({ channel: 'whatnot', store, date: to, total: 50, count: 1, meta: {} })) }); }
      const q = s.includes('?') ? new URL(s, location.href).searchParams : null;
      if (s.includes('history_d1=true')) {
        const out = {};
        for (const [d, r] of Object.entries(DATA[q.get('store')] || {})) if (d >= q.get('from') && d <= q.get('to')) out[d] = r;
        return J(out);
      }
      if (q && q.get('since') && q.get('store')) {
        window.__polled.push(q.get('store').toUpperCase());
        return J({ aggregate: { total: 7, retail: 7, bin: 0, avgCart: 7, avgItems: 1, orderCount: 1, avgTxnSec: null, avgASP: 7 } });
      }
      if (s.startsWith('https://api.retjghub.com/')) return window.__apiRest(s);
      return real(u, o);
    };
  }, { DATA: buildData(cs.today) });
  await page.goto(URL0, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof allStoreData === 'object' && Object.keys(allStoreData).length === 6 && !liveDataLoading, { timeout: 30000 });
  const view = (preset, from, to) => page.evaluate(([preset, from, to]) => {
    setDateRange(preset, from, to);
    const txt = (id) => (document.getElementById(id)?.textContent || '').trim();
    const names = STORES.map(shortName);
    const cards = [...document.querySelectorAll('#store-cards > *')].map(c => names.find(n => c.textContent.includes(n)) || '?');
    return { cards, count: txt('h-reporting'), total: txt('c-today-total') };
  }, [preset, from, to]);
  const pick = (v, want) => Object.fromEntries(Object.keys(want).map(k => [k, v[k]]));
  const L = cs.today;
  eq((await page.evaluate(() => new Set(window.__polled).size)), cs.polled, `${L}: stores asked for live sales`);
  eq(pick(await view('today'), cs.today_), cs.today_, `${L}: Today`);
  const month = cs.today.slice(0, 8) + '01';
  eq(pick(await view('custom', month, cs.today), cs.month), cs.month, `${L}: month to date`);
  // After a month that drew South Bend, printing Today must not carry its card along.
  const printed = await page.evaluate(() => { setDateRange('today'); return Object.keys(dashCardPrint).length; });
  eq(printed, cs.today_.cards.length, `${L}: the print holds only the stores drawn`);
  eq(await page.evaluate(() => { const f = bargainLaneFigures(); return [f.reporting, f.storeCount]; }), [cs.landing, cs.landing], `${L}: landing counts`);
  // The card's own line. auth-me counts six store units, the two closed ones included (as in prod), so
  // the line must come from the open stores, like the Stores tile and "N of N reporting" under it.
  const card = (range) => page.evaluate((range) => {
    lpRange = range && resolvePreset('custom', ...range); renderLanding();
    const c = document.querySelector('#landing-cards > div'), t = c.innerText.replace(/\s+/g, ' ');
    return [c.querySelector('.text-xs').textContent.trim(), (/(\d+) of (\d+) reporting/.exec(t) || []).slice(1).join('/')];
  }, range);
  eq(await card(null), [`Clover POS · ${cs.landing} stores`, `${cs.landing}/${cs.landing}`], `${L}: landing card's line counts the open stores`);
  eq((await card(['2026-12-01', '2026-12-28']))[0], 'Clover POS · 5 stores', `${L}: landing card over December counts South Bend`);
  // The Live Sales card, from its own list of stores: three once South Bend has closed. Its line says
  // no number until that list is in, rather than the closed store's.
  const liveCard = (range) => page.evaluate(async (range) => {
    const c = () => [...document.querySelectorAll('#landing-cards > div')].find(d => d.innerText.startsWith('Live Sales'));
    lpRange = range && resolvePreset('custom', ...range); liveLanding = null; renderLanding();
    const line = () => c().querySelector('.text-xs').textContent.trim(), before = line();
    for (let i = 0; i < 100 && !/ selling/.test(c().innerText); i++) await new Promise(r => setTimeout(r, 20));
    const t = c().innerText.replace(/\s+/g, ' ');
    return [before, line(), (/\d+ of \d+ selling/.exec(t) || [])[0], (/stores (\d+)/i.exec(t.split('Lots')[1] || '') || [])[1]];
  }, range);
  const src = 'Whatnot + online auction', live = (n) => [src, `${src} · ${n} stores`, `2 of ${n} selling`, String(n)];
  eq(await liveCard(null), live(cs.landing - 1), `${L}: Live Sales card counts the open stores`);
  eq(await liveCard(['2026-12-01', '2026-12-28']), live(4), `${L}: Live Sales card over December counts South Bend`);
  await page.evaluate(() => { lpRange = null; });
  eq(await page.evaluate(() => { const t = _asWeekTotals(); return `${t.storesReporting} / ${t.storeCount}`; }), cs.week, `${L}: All Stores, this week`);
  if (cs.december) eq(pick(await view('custom', '2026-12-01', '2026-12-31'), cs.december), cs.december, `${L}: looking back at December`);
  eq(await page.evaluate(() => { const d = document.createElement('select'); d.innerHTML = adStoreOptions(false, { openOnly: true });
    return [storeClosedNow('BL2'), [...d.options].some(o => o.value === 'BL2')]; }), L >= '2026-12-29' ? [true, false] : [false, true], `${L}: marked closed only once it is`);
  eq(errs, [], `${L}: no page errors`);
  eq(liveHits.length, 0, `${L}: nothing reached the live API`);
  if (process.env.SHOT) { await page.evaluate(() => { navigateToPage('dashboard'); }); await view('today'); await page.waitForTimeout(800); await page.screenshot({ path: `${process.env.SHOT}-${L}.png` }); }
  await ctx.close();
}));
await b.close(); srv.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
