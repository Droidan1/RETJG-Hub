// Hub › Website › Analytics (Brian, 2026-12-07), driven in a REAL BROWSER against a stubbed API.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-site-analytics.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// test-site-analytics.mjs proves the worker: who may read it, the weekly split, the numbers. It can't see that the page
// draws them, switches range, says "not set up" / "estimated" / "try again", hides itself from managers, or reads in
// both themes on a phone and a desktop. That is here. Modelled on browser-site-slides.mjs.
//
// 🛑 The numbers below are MADE UP: this repo is public, so no live figures (MEMORY.md, ticket-sizes).
// 🛑 THE APP'S THEME IS A `.dark` CLASS FROM localStorage — set, then ASSERTED before measuring.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n');
  process.exit(2);
}
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('\ndist/ is missing or empty. Run `bash scripts/build.sh < /dev/null` first.\n');
  process.exit(2);
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

let passed = 0, failed = 0;
const check = (c, m) => { if (c) passed++; else { failed++; console.log('  ✗ ' + m); } };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

// The worker's answer, made up, shaped like siteAnalyticsView's.
const dayList = (n, end = '2026-12-07') => Array.from({ length: n }, (_, i) => new Date(Date.parse(end + 'T12:00:00Z') - (n - 1 - i) * 864e5).toISOString().slice(0, 10));
function answer(range, extra = {}) {
  const n = { today: 1, '7d': 7, '30d': 30, '90d': 90 }[range];
  const days = dayList(n).map((day, i) => ({ day, visits: 20 + (i * 7) % 31, views: 40 + (i * 11) % 53 }));
  const visits = days.reduce((s, d) => s + d.visits, 0), views = days.reduce((s, d) => s + d.views, 0);
  const hours = Array.from({ length: 24 }, (_, h) => Math.round(visits * [0, 0, 0, 0, 0, 1, 2, 3, 6, 7, 8, 8, 8, 7, 6, 6, 9, 7, 6, 5, 4, 3, 2, 1][h] / 108));
  hours[16] += visits - hours.reduce((s, x) => s + x, 0);
  return {
    ok: true, range, since: '2026-12-01T05:00:00.000Z', until: '2026-12-07T19:00:00.000Z', generatedAt: '2026-12-07T19:00:00.000Z', cached: false, sampled: false,
    totals: { visits, views }, days, hours,
    stores: [{ slug: 'coliseum', name: 'Coliseum', views: 61, visits: 9, directions: 7 }, { slug: 'dupont', name: 'Dupont', views: 44, visits: 4, directions: 3 },
      { slug: 'battle-creek', name: 'Battle Creek', views: 40, visits: 3, directions: 0 }, { slug: 'indy-east', name: 'Indy East', views: 22, visits: 12, directions: 2 }],
    finder: 97, directions: { total: 12, stores: { coliseum: 7, dupont: 3, 'indy-east': 2 } },
    sources: [{ name: 'Google', visits: Math.round(visits * 0.48) }, { name: 'Typed in, bookmark or app', visits: Math.round(visits * 0.46) },
      { name: 'Facebook', visits: 9 }, { name: 'Bing', visits: 6 }, { name: 'Yahoo', visits: 3 }, { name: 'example-news.com', visits: 2 },
      { name: 'Instagram', visits: 1 }, { name: 'Other', visits: 2, more: ['reddit.com', 'duckduckgo.com'] }],
    pages: [{ path: '/', name: 'Home', views: Math.round(views * 0.47), visits: Math.round(visits * 0.84) }, { path: '/stores', name: 'Find your store', views: 97, visits: 12 },
      { path: '/bargain-bins', name: 'Bargain Bins', views: 70, visits: 10 }, { path: '/stores/coliseum', name: 'Coliseum store page', views: 61, visits: 9 },
      { path: '/deals', name: 'Deals page', views: 1240, visits: 310 }, { path: '/rewards', name: 'Rewards', views: 18, visits: 2 }, { path: '/privacy', name: 'Privacy', views: 1, visits: 1 }],
    otherViews: 6,
    devices: { phone: Math.round(views * 0.8), computer: views - Math.round(views * 0.8) - 2, tablet: 2 },
    os: [{ name: 'iPhone / iPad', views: Math.round(views * 0.54) }, { name: 'Android', views: Math.round(views * 0.26) }, { name: 'Windows', views: Math.round(views * 0.09) },
      { name: 'Mac', views: Math.round(views * 0.07) }, { name: 'Other', views: views - Math.round(views * 0.54) - Math.round(views * 0.26) - Math.round(views * 0.09) - Math.round(views * 0.07) }],
    vitals: { samples: views - 20, lcpMs: 940, inpMs: 64, cls: 0 },
    // Deals email signups (2026-12-15): the first-visit box against the /deals page.
    signups: { box: { asked: 1400, confirmed: 9, welcomed: 7 }, page: { asked: 5, confirmed: 3, welcomed: 2 }, askedPartial: range === '90d' },
    // The Jobs page (2026-12-22): views, and taps by job and button.
    jobs: { views: 64, visits: 21, taps: { total: 30, list: 9, notify: 2, jobs: [{ id: '9001', title: 'Retail Associate, Part Time (Evenings & Weekends)', store: 'Coliseum', taps: 12 },
      { id: '9002', title: 'Retail Lead', store: 'Dupont', taps: 6 }, { id: '9003', title: '<b>Host</b>', store: 'Indy East', taps: 1 }] } },
    ...extra,
  };
}
const ANSWERS = Object.fromEntries(['today', '7d', '30d', '90d'].map(r => [r, answer(r)]));

function mocks({ who, dark, ANSWERS }) {
  try {
    localStorage.setItem('darkMode', String(dark));
    localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1');
  } catch (e) {}
  window.__calls = []; window.__fail = {}; window.__answers = ANSWERS; window.__hold = null;
  const J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  window.fetch = async (u) => {
    const url = new URL(String(u), location.href), action = url.searchParams.get('action');
    window.__calls.push(action + (action === 'site-analytics' ? ':' + url.searchParams.get('range') : ''));
    if (window.__fail[action]) { const f = window.__fail[action]; delete window.__fail[action]; return J(f.body, f.status); }
    if (action === 'auth-me') return J(who);
    if (action === 'site-analytics') { if (window.__hold) await window.__hold; return J(window.__answers[url.searchParams.get('range')]); }
    return J({ error: 'Forbidden' }, 403);
  };
}

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
async function open(who, { dark, width = 1440, height = 900, mobile = false, hash = '' }) {
  const ctx = await b.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(mocks, { who, dark, ANSWERS });
  await page.goto(ORIGIN + '/index.html' + hash, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__calls?.includes('auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(900);
  return { page, errs };
}
async function section(name, fn) {
  try { await fn(); } catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const settle = page => page.waitForTimeout(350);
const openWA = async page => { await page.evaluate(() => window.navigateToPage('site-analytics')); await page.waitForTimeout(600); };
const text = (page, sel) => page.evaluate(s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() || '', sel);
const calls = page => page.evaluate(() => window.__calls.filter(c => c.startsWith('site-analytics')));
const shownPages = page => page.evaluate(() => [...document.querySelectorAll('[id^="page-"]')].filter(e => !e.classList.contains('hidden')).map(e => e.id));

// Contrast against the real composited ground (browser-site-slides.mjs's measure).
const CONTRAST = (sel) => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const parse = s => { const m = String(s).match(/[\d.]+/g); return m ? m.map(Number) : null; };
  const over = (f, b) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + b[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255], st = [];
    for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (!c) continue;
      const a = c.length > 3 ? c[3] : 1; if (a === 0) continue; st.push(c); if (a === 1) { g = c.slice(0, 3); break; } }
    for (let i = st.length - 1; i >= 0; i--) g = over(st[i], g); return g; };
  const out = [];
  for (const el of document.querySelectorAll(sel + ' *')) {
    if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || !el.getClientRects().length) continue;
    if (el.closest('details:not([open])') && el.tagName !== 'SUMMARY') continue;
    const fg = parse(cs.color); if (!fg) continue;
    const g = ground(el); const [l1, l2] = [lum(over(fg, g)), lum(g)].sort((a, b) => b - a);
    const px = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight, 10) >= 700;
    out.push({ text: el.textContent.trim().slice(0, 30), need: (px >= 24 || (bold && px >= 18.66)) ? 3 : 4.5, ratio: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100 });
  }
  const fill = document.querySelector(sel + ' .wa-fill'), col = document.querySelector(sel + ' .wa-col i');
  const r2 = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return Math.round((x + 0.05) / (y + 0.05) * 100) / 100; };
  const bars = fill && col ? [r2(parse(getComputedStyle(fill).backgroundColor).slice(0, 3), ground(fill.closest('.wa-panel'))),
    r2(parse(getComputedStyle(col).backgroundColor).slice(0, 3), ground(col.closest('.wa-panel')))] : null;
  return { rows: out, bars };
};
async function readable(page, t, { min = 40, bars: wantBars = true } = {}) {
  const { rows, bars } = await page.evaluate(CONTRAST, '#page-site-analytics');
  const bad = rows.filter(r => r.ratio < r.need);
  check(rows.length > min && !bad.length, `[${t}] every text clears AA (${rows.length} nodes, worst ${rows.length ? Math.min(...rows.map(r => r.ratio)) : '—'}:1)` + bad.slice(0, 5).map(x => `\n      ✗ ${x.ratio}:1 need ${x.need} "${x.text}"`).join(''));
  if (wantBars) check(bars && bars.every(x => x >= 3), `[${t}] the bars stand out from their panel (${bars && bars.join(', ')}:1, need 3)`);
}

const SUPER = { authenticated: true, email: 'brian@bargainlane.com', name: 'Brian', role: 'superuser', stores: null, pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] };
const ADMIN = { authenticated: true, email: 'a@bargainlane.com', name: 'Admin', role: 'admin', stores: null, pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] };
const MANAGER = { authenticated: true, email: 'dupont@bargainlane.com', name: 'Dee', role: 'manager', stores: ['BL4'], pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] };
const A7 = ANSWERS['7d'];

// ── 1. The page, phone and desktop, both themes ─────────────────────────────
for (const dark of [true, false]) {
  for (const [w, h, mobile, label] of [[1440, 900, false, 'desktop'], [390, 844, true, 'phone']]) {
    const t = `${label} ${dark ? 'dark' : 'light'}`;
    await section(`1 ${t}`, async () => {
      const { page, errs } = await open(ADMIN, { dark, width: w, height: h, mobile });
      check(await page.evaluate(() => document.documentElement.classList.contains('dark')) === dark, `[${t}] the .dark class matches the theme under test`);
      if (!mobile) check(await page.evaluate(() => { const n = document.getElementById('nav-site-analytics');
        return !!n && !n.classList.contains('hidden') && n.previousElementSibling.id === 'nav-site-jukebox' && n.closest('#nav-website-sub') && n.textContent.trim() === 'Analytics'; }),
        `[${t}] Website › Analytics, after Home Slides`);
      await openWA(page);
      eq(await shownPages(page), ['page-site-analytics'], `[${t}] the page opens`);
      eq(await calls(page), ['site-analytics:7d'], `[${t}] one call, 7 days`);
      eq(await text(page, '#page-site-analytics h1'), 'Website Analytics', `[${t}] its heading`);
      const k = await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-kpi')].map(x => [x.querySelector('.wa-kpi-l').textContent, x.querySelector('.wa-kpi-v').textContent]));
      eq(k.map(x => x[0]), ['Visits', 'Page views', 'Store page views', 'Found us on Google', 'On a phone'], `[${t}] the five numbers`);
      eq(k[0][1], A7.totals.visits.toLocaleString('en-US'), `[${t}] visits`);
      eq(k[2][1], '167', `[${t}] store page views (the stores added up)`);
      eq(await page.evaluate(() => document.querySelectorAll('#wa-root .wa-cols:not(.wa-hours) .wa-col').length), 7, `[${t}] seven days`);
      eq(await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-cols:not(.wa-hours) .wa-col')].map(c => c.classList.contains('part'))), [false, false, false, false, false, false, true], `[${t}] today striped`);
      eq(await page.evaluate(() => document.querySelectorAll('#wa-root .wa-hours .wa-col').length), 24, `[${t}] 24 hours`);
      const tables = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#wa-root .wa-panel')].map(p => [p.querySelector('h2').textContent,
        [...p.querySelectorAll('tbody tr')].map(r => r.querySelector('td').textContent.trim())])));
      eq(tables['Store pages'], ['Coliseum', 'Dupont', 'Battle Creek', 'Indy East'], `[${t}] store pages`);
      // Directions taps (2026-12-07): a column of their own, and the total in the panel's note.
      const sp = await page.evaluate(() => { const p = [...document.querySelectorAll('#wa-root .wa-panel')].find(x => x.querySelector('h2').textContent === 'Store pages');
        return { head: [...p.querySelectorAll('th')].map(x => x.textContent), taps: [...p.querySelectorAll('tbody tr')].map(r => r.lastElementChild.textContent), note: p.querySelector('.wa-bar .wa-dim').textContent }; });
      eq([sp.head.slice(-1)[0], sp.taps, sp.note], ['Directions', ['7', '3', '0', '2'], '12 Directions taps · 97 views of Find your store'], `[${t}] Directions taps per store, and their total`);
      // Deals email signups (2026-12-15): right under the visits, the box first, its three numbers each.
      const su = await page.evaluate(() => { const ps = [...document.querySelectorAll('#wa-root .wa-panel')], p = ps.find(x => x.querySelector('h2').textContent === 'Deals email signups');
        return p && { at: ps.indexOf(p), head: [...p.querySelectorAll('th')].map(x => x.textContent), rows: [...p.querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.textContent)), note: p.querySelector('.wa-bar .wa-dim').textContent }; });
      eq(su, { at: 1, head: ['Where', 'Asked', 'Confirmed', 'New on the list'], rows: [['Pop-up box', '1,400', '9', '7'], ['Deals page1,240 page views · 310 landed here', '5', '3', '2']], note: 'Where people signed up' },
        `[${t}] deals email signups: under Visits by day, the pop-up box against the Deals page and its views`);
      // The Jobs page (2026-12-22): under the signups; three numbers, then each job and button by name.
      const jp = await page.evaluate(() => { const ps = [...document.querySelectorAll('#wa-root .wa-panel')], p = ps.find(x => x.querySelector('h2').textContent === 'Jobs page');
        return p && { at: ps.indexOf(p), nums: [...p.querySelectorAll('.wa-trio > div')].map(d => [d.querySelector('.wa-kpi-l').textContent, d.querySelector('.wa-vital-v').textContent]),
          rows: [...p.querySelectorAll('tbody tr')].map(r => [r.cells[0].firstChild.textContent, r.cells[0].querySelector('small')?.textContent, r.cells[2].textContent]),
          oneRow: new Set([...p.querySelectorAll('.wa-trio > div')].map(d => Math.round(d.getBoundingClientRect().top))).size === 1 }; });
      eq(jp, { at: 2, nums: [['Page views', '64'], ['Landed here', '21'], ['Taps', '30']], rows: [['Retail Associate, Part Time (Evenings & Weekends)', 'Coliseum', '12'],
        ['Retail Lead', 'Dupont', '6'], ['<b>Host</b>', 'Indy East', '1'], ['See open jobs button', 'The full list on Paylocity', '9'], ['Hear about new jobs button', "Paylocity's sign-up form", '2']], oneRow: true },
        `[${t}] the Jobs page: views, arrivals and taps side by side, then every job and button (a title is text, never HTML)`);
      eq(tables['How people found the site'].slice(-1), ['Other (2 sites)'], `[${t}] sources, the small ones as Other`);
      eq(tables['Top pages'].slice(-1), ['Other addresses and bots'], `[${t}] top pages, then other addresses`);
      eq(await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-chip')].map(c => c.textContent.trim())), ['Good', 'Good', 'Good'], `[${t}] site speed: three Good chips, each with a word`);
      const srcPct = await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-panel')].find(p => p.querySelector('h2').textContent === 'How people found the site').querySelector('tbody tr:nth-last-child(2) td:last-child').textContent);
      eq(srcPct, '<1%', `[${t}] a source under 1% reads <1%, never 0%`);
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `[${t}] no sideways scroll`);
      // The axis labels never run into each other (they did on a phone, 2026-12-07: "Tue, DecWed, Dec…"): measured by
      // their text, which may spill out of its column.
      const clash = await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-axis')].map(ax => {
        const r = [...ax.children].filter(s => s.textContent.trim() && getComputedStyle(s).visibility !== 'hidden').map(s => { const g = document.createRange(); g.selectNodeContents(s); return g.getBoundingClientRect(); });
        return r.some((b, i) => i && b.left < r[i - 1].right - 0.5); }));
      eq(clash, [false, false], `[${t}] the day and hour labels never overlap`);
      await readable(page, t);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `site-analytics-${label}-${dark ? 'dark' : 'light'}.png`), fullPage: true });
      check(errs.length === 0, `[${t}] no page errors ${JSON.stringify(errs.slice(0, 2))}`);
    });
  }
}

// ── 2. Ranges ──────────────────────────────────────────────────────────────
await section('2 ranges', async () => {
  const { page, errs } = await open(SUPER, { dark: true });
  await openWA(page);
  await page.click('#wa-root button[data-wa-range="30d"]'); await settle(page);
  eq(await calls(page), ['site-analytics:7d', 'site-analytics:30d'], '30 days: asked for');
  eq(await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-seg button')].map(x => x.getAttribute('aria-pressed'))), ['false', 'false', 'true', 'false'], 'and pressed');
  eq(await page.evaluate(() => document.querySelectorAll('#wa-root .wa-cols:not(.wa-hours) .wa-col').length), 30, '30 columns');
  eq(await page.evaluate(() => document.querySelectorAll('#wa-root .wa-cols:not(.wa-hours) .wa-col b').length), 0, 'too many for a number on each: the tooltip has it');
  check(await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-cols:not(.wa-hours) .wa-col')].every(c => /visits/.test(c.title))), 'every column has its tooltip');
  check(await page.evaluate(() => { const s = [...document.querySelectorAll('#wa-root .wa-axis:not(.wa-hours-axis) span')].filter(x => x.textContent); return s.length >= 4 && s.length <= 6; }), 'a date label every week');
  eq(await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-axis:not(.wa-hours-axis) span')].filter(x => x.textContent).every(x => /^[A-Z][a-z]{2} \d{1,2}$/.test(x.textContent))), true, 'sparse labels: "Dec 1" alone');
  await page.evaluate(() => { window.__hold = new Promise(() => {}); });   // the refresh never answers
  await page.click('#wa-root button[data-wa-range="7d"]'); await page.waitForTimeout(200);
  eq(await page.evaluate(() => document.querySelectorAll('#wa-root .wa-cols:not(.wa-hours) .wa-col').length), 7, 'back to 7 days: shown at once from what the page has, while it refreshes');
  await page.evaluate(() => { window.__hold = null; });
  await page.click('#wa-root button[data-wa-range="today"]'); await settle(page);
  eq(await text(page, '#wa-root .wa-kpi:first-child .wa-kpi-s'), 'so far today', 'today: "so far today"');
  check(errs.length === 0, `ranges: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 3. Not set up, Cloudflare failing, not a reviewer, nothing yet, estimated ──
await section('3 states', async () => {
  const { page, errs } = await open(ADMIN, { dark: false });
  await page.evaluate(() => { window.__fail['site-analytics'] = { status: 503, body: { ok: false, error: 'NOT_CONFIGURED', message: 'Website analytics is not set up yet.' } }; });
  await openWA(page);
  check(/isn't set up yet.*CF_ANALYTICS_TOKEN/.test(await text(page, '#wa-root .wa-msg')), 'not set up: says so, and what it needs');
  eq(await page.evaluate(() => !!document.querySelector('#wa-root [data-wa-retry]')), false, 'with no Try again (it would fail the same way)');
  await readable(page, 'light not set up', { min: 3, bars: false });
  await page.evaluate(() => { window.__fail['site-analytics'] = { status: 502, body: { ok: false, error: 'UPSTREAM', message: "Cloudflare didn't answer." } }; });
  await page.click('#wa-root button[data-wa-range="30d"]'); await settle(page);
  check(/Cloudflare didn't answer/.test(await text(page, '#wa-root .wa-msg')), "Cloudflare failing: says so");
  await page.click('#wa-root [data-wa-retry]'); await settle(page);
  eq(await page.evaluate(() => document.querySelectorAll('#wa-root .wa-kpi').length), 5, 'Try again: the numbers');
  await page.evaluate(() => { window.__fail['site-analytics'] = { status: 403, body: { error: 'Forbidden', code: 'REVIEWER_ONLY' } }; });
  await page.click('#wa-root button[data-wa-range="90d"]'); await settle(page);
  check(/Only a Bargain Lane admin/.test(await text(page, '#wa-root .wa-msg')), 'not a reviewer: says who can see it');
  await page.evaluate(() => { window.__answers.today = { ...window.__answers.today, totals: { visits: 0, views: 0 } }; });
  await page.click('#wa-root button[data-wa-range="today"]'); await settle(page);
  eq(await text(page, '#wa-root .wa-msg'), 'No visits in this range yet.', 'nothing yet: says so');
  await page.evaluate(() => { window.__answers['7d'] = { ...window.__answers['7d'], sampled: true }; });
  await page.click('#wa-root button[data-wa-range="7d"]'); await settle(page);
  check(/Estimated/.test(await text(page, '#wa-root .wa-tools')), 'a sampled answer: "Estimated", with an icon');
  await page.evaluate(() => { window.__answers['90d'] = { ...window.__answers['90d'], vitals: { samples: 12, lcpMs: 900, inpMs: null, cls: 0 } }; });
  await page.click('#wa-root button[data-wa-range="90d"]'); await settle(page);
  const speed = await page.evaluate(() => [...document.querySelectorAll('#wa-root .wa-vitals > div')].map(x => [x.querySelector('.wa-vital-v').textContent, x.querySelectorAll('.wa-chip').length]));
  eq(speed, [['0.9 s', 1], ['—', 0], ['0.00', 1]], 'a speed figure Cloudflare has no value for: a dash and no chip, never "0 ms · Good"');
  await page.evaluate(() => { const a = window.__answers['30d']; window.__answers['30d'] = { ...a, directions: null, stores: a.stores.map(x => ({ ...x, directions: null })) }; });
  await page.click('#wa-root button[data-wa-range="30d"]'); await settle(page);
  const sp = await page.evaluate(() => { const p = [...document.querySelectorAll('#wa-root .wa-panel')].find(x => x.querySelector('h2').textContent === 'Store pages');
    return { taps: [...p.querySelectorAll('tbody tr')].map(r => r.lastElementChild.textContent), note: p.querySelector('.wa-bar .wa-dim').textContent }; });
  eq([sp.taps, sp.note], [['—', '—', '—', '—'], '97 views of Find your store'], 'taps that could not be read: a dash, never 0, and no total');
  // The deals page's views (2026-12-22): from when they are counted, said only while the range starts before that; none
  // without the page in the answer (an older worker, or nobody opened it).
  const dealsText = async (r, change) => { await page.evaluate(([r, c]) => { const a = window.__answers[r]; window.__answers[r] = { ...a, ...(c.pages ? { pages: a.pages.filter(p => p.path !== '/deals').concat(c.pages) } : {}), ...(c.days ? { days: c.days } : {}) }; }, [r, change]);
    // Away and back: a range seen before shows its old answer at once, then the new one.
    for (const k of ['today', r]) { await page.click(`#wa-root button[data-wa-range="${k}"]`); await settle(page); await page.waitForTimeout(200); }
    return page.evaluate(() => { const p = [...document.querySelectorAll('#wa-root .wa-panel')].find(x => x.querySelector('h2').textContent === 'Deals email signups');
      return [p.querySelectorAll('tbody tr')[1].firstElementChild.innerText.replace(/\s+/g, ' '), /views are counted from Dec 22\./.test(p.querySelector('.wa-note').textContent)]; }); };
  eq(await dealsText('30d', {}), ['Deals page 1,240 page views · 310 landed here', true], 'the deals page: its views, and since when, in a range that starts before');
  eq(await dealsText('30d', { days: dayList(30, '2027-01-20').map(day => ({ day, visits: 1, views: 1 })), pages: [{ path: '/deals', name: 'Deals page', views: 1, visits: 0 }] }), ['Deals page 1 page view · 0 landed here', false], 'a range that starts on the first counted day: no "counted from"');
  eq(await dealsText('30d', { pages: [] }), ['Deals page', false], 'no deals page in the answer: its signups only');
  // Signups past 30 days: the note says "Asked" is partial. Signups that could not be read: no panel, never zeros.
  await page.click('#wa-root button[data-wa-range="90d"]'); await settle(page);
  check(/deleted after 30 days/.test(await page.evaluate(() => { const p = [...document.querySelectorAll('#wa-root .wa-panel')].find(x => x.querySelector('h2').textContent === 'Deals email signups'); return p ? p.querySelector('.wa-bar .wa-dim').textContent : ''; })),
    '90 days: the signups note says never-confirmed requests are deleted after 30 days');
  await page.evaluate(() => { window.__answers['today'] = { ...window.__answers['today'], signups: null }; });
  await page.click('#wa-root button[data-wa-range="today"]'); await settle(page);
  check(await page.evaluate(() => ![...document.querySelectorAll('#wa-root .wa-panel h2')].some(h => h.textContent === 'Deals email signups')), 'signups that could not be read: no panel, never zeros');
  // The Jobs page: taps that couldn't be read are a dash, none is said in words, and an older worker has no panel.
  const jobsText = async (r, jobs) => { await page.evaluate(([r, jobs]) => { window.__answers[r] = { ...window.__answers[r], jobs }; }, [r, jobs]);
    await page.click(`#wa-root button[data-wa-range="${r}"]`); await settle(page);
    return page.evaluate(() => { const p = [...document.querySelectorAll('#wa-root .wa-panel')].find(x => x.querySelector('h2').textContent === 'Jobs page');
      return p ? [p.querySelector('.wa-trio > div:last-child .wa-vital-v').textContent, p.querySelector('.wa-body > .wa-dim')?.textContent, p.querySelectorAll('table').length] : null; }); };
  eq(await jobsText('7d', undefined), null, 'a worker without them yet: no Jobs page panel');
  eq(await jobsText('30d', { views: 5, visits: 1, taps: null }), ['—', "The taps couldn't be read just now. Try again in a minute.", 0], 'job taps that could not be read: a dash and why, never 0');
  eq(await jobsText('90d', { views: 5, visits: 1, taps: { total: 0, list: 0, notify: 0, jobs: [] } }), ['0', 'No taps in this range.', 0], 'no job taps: says so');
  // A store with taps but no views yet (just after midnight, its page opened before): the card never names it (review).
  await page.evaluate(() => { window.__answers['7d'] = { ...window.__answers['7d'], stores: [{ slug: 'dupont', name: 'Dupont', views: 0, visits: 0, directions: 2 }],
    directions: { total: 2, stores: { dupont: 2 } } }; });
  await page.click('#wa-root button[data-wa-range="7d"]'); await settle(page);
  eq(await page.evaluate(() => { const k = [...document.querySelectorAll('#wa-root .wa-kpi')][2]; return [k.querySelector('.wa-kpi-v').textContent, k.querySelector('.wa-kpi-s').textContent]; }),
    ['0', 'none yet'], 'no store page views: "none yet", never "Dupont the most"');
  check(errs.length === 0, `states: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 4. Who sees it: Home Slides' people only ──────────────────────────────────
await section('4 manager', async () => {
  const { page } = await open(MANAGER, { dark: false });
  check(await page.evaluate(() => document.getElementById('nav-site-analytics').classList.contains('hidden')), '🛑 a manager has no Analytics item');
  await openWA(page);
  check(!(await shownPages(page)).includes('page-site-analytics'), '🛑 and the router refuses them the page');
  eq(await calls(page), [], '🛑 and nothing is asked of the worker');
});
await section('4 deep link', async () => {
  const { page } = await open(ADMIN, { dark: true, hash: '#site-analytics' });
  await page.waitForTimeout(800);
  eq(await shownPages(page), ['page-site-analytics'], '#site-analytics opens it');
});

// ── 5. The hours as a table ────────────────────────────────────────────────
await section('5 hours table', async () => {
  const { page } = await open(ADMIN, { dark: true });
  await openWA(page);
  await page.click('#wa-root details summary');
  eq(await page.evaluate(() => document.querySelectorAll('#wa-root details tbody tr').length), 24, 'Show as a table: 24 rows');
  await readable(page, 'dark hours table');
});

await b.close(); srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
