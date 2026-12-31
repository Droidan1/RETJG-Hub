// Every page's app bar (DESIGN.md §3.3) STAYS AT THE TOP while the page scrolls, driven in a REAL BROWSER.
//
// 🛑 NOT PART OF `scripts/test.sh`, deliberately — it needs playwright-core and a Chromium,
// like every browser-*.mjs. Run it by hand after touching #main-scroll, #app's layout, a page's
// app bar, or anything `position: sticky` inside a page:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-sticky-app-bar.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// 🔑 WHY IT EXISTS. Every page has had `sticky top-0` on its bar since the V1 redesign, and no bar
// ever stuck. #main-scroll was `overflow-y-auto` (and `overflow-x-hidden` on phones, which forces
// y to auto), so it was every bar's sticky container; but #app is min-h-screen, so #main-scroll
// grows to its content and never scrolls — the DOCUMENT does — and the bars scrolled away with
// the page. Measured 2026-12-09 on all 42 bars: top −600 after a 600px scroll. A class list can
// say `sticky`; only a scroll in a browser shows a bar staying put.
//
// What it proves, for every page with a bar, in all four themes, at a 1568 × 713 laptop window
// and a 390 × 844 phone:
//   1. after a long scroll the document really moved, and the bar's top is still 0;
//   2. the bar is what is painted at its own edges (nothing in the page slides over it), and it
//      is opaque (content passes under it) with a title that reads ≥ 4.5:1 on it;
//   3. no other sticky element in the page is stuck to the viewport under the bar: each one
//      either sticks inside its own scroller or sticks at or below the bar's bottom;
//   4. on a phone the page still cannot scroll sideways (#main-scroll clips, it does not scroll);
//   5. a scroll "to the top" of something (scrollIntoView, block start) stops below the bar,
//      not under it (html's scroll-padding-top follows --app-bar-h).
// Plus the one in-page sticky the fix woke up on purpose: Content's live preview (desktop),
// which sticks 96px down, below the bar.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error(
    '\nThis check needs playwright-core, which is not a dependency of this repo.\n\n' +
    '  npm install --no-save playwright-core\n' +
    '  bash scripts/build.sh < /dev/null\n' +
    '  node scripts/browser-sticky-app-bar.mjs\n\n' +
    'A Chromium is also needed: PLAYWRIGHT_CHROMIUM=<path>, or /opt/pw-browsers/chromium.\n');
  process.exit(2);
}
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('\ndist/ is missing. Run `bash scripts/build.sh < /dev/null` first.\n');
  process.exit(2);
}
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

const results = [];
const check = (c, m) => { results.push([!!c, m]); };

const THEMES = ['light', 'dark', 'oled', 'halloween'];
const DESKTOP = { width: 1568, height: 713 }, PHONE = { width: 390, height: 844 };
const BUSINESSES = [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true },
  { id: 'live', name: 'Live Sales', unitNoun: 'store', unitCount: 4, connected: true },
  { id: 'ecom', name: 'E-Commerce', unitNoun: 'storefront', unitCount: 5, connected: true }];
const SUPER = { authenticated: true, email: 'b@example.com', name: 'Brian', role: 'superuser', associate: false,
  pages: {}, stores: [], businesses: BUSINESSES };
const b = await chromium.launch({ executablePath: CHROME });

// Every worker call is answered here with { ok: true } (auth-me with the user); the page's own
// files come from this server. Nothing reaches the network.
function pageMocks({ theme, user, biz }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    if (theme !== 'light') localStorage.setItem('darkFlavor', theme);
    localStorage.setItem('bioPromptDismissed', '1');
    localStorage.setItem('coachTipsDisabled', '1');
    sessionStorage.setItem('retjg.activeBusiness', biz);
  } catch (e) {}
  const calls = window.__calls = [];
  const real = window.fetch.bind(window);
  window.fetch = async (u, opt) => {
    const url = String(u && u.url || u);
    const action = (url.match(/[?&]action=([^&]+)/) || [])[1] || '';
    if (!action && new URL(url, location.href).origin === location.origin) return real(u, opt);
    calls.push(action);
    return new Response(JSON.stringify(action === 'auth-me' ? user : { ok: true }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

async function open(size, theme, biz) {
  const phone = size.width < 1024;
  const ctx = await b.newContext({ viewport: size, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1,
    timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(pageMocks, { theme, user: SUPER, biz });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__calls.includes('auth-me'),
    null, { timeout: 10000 });
  await page.waitForTimeout(500);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  return { ctx, page, errs };
}

// Measured in the page: the shown bar, a long scroll, what is painted where, every other sticky.
async function measure(page, name) {
  return page.evaluate(async n => {
    const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const pg = document.getElementById('page-' + n);
    if (!pg || pg.classList.contains('hidden')) return null;
    const bar = [...pg.querySelectorAll('.sticky.top-0.z-10')].find(e => e.getClientRects().length);
    if (!bar) return { nobar: true };
    const ms = document.getElementById('main-scroll'), mcs = getComputedStyle(ms);
    const label = e => e.id ? '#' + e.id : e.tagName.toLowerCase() + '.' + [...e.classList].slice(0, 3).join('.');
    // The nearest scroll container: any overflow other than visible/clip makes one.
    const scroller = e => { for (let a = e.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a); if (/(auto|scroll|hidden)/.test(cs.overflowX + ' ' + cs.overflowY)) return a; } return null; };
    const bcs = getComputedStyle(bar), h1 = bar.querySelector('h1');
    const out = { pos: bcs.position, top: bcs.top, bg: bcs.backgroundColor, ink: h1 && getComputedStyle(h1).color,
      barScroller: scroller(bar) ? label(scroller(bar)) : 'viewport', msOverflow: `${mcs.overflowX}/${mcs.overflowY}` };
    // A long page, then a long scroll of the document.
    const pad = document.createElement('div');
    pad.style.height = '3000px';
    pg.appendChild(pad);
    const target = document.createElement('div');
    target.style.height = '40px';
    pad.appendChild(target);
    target.style.marginTop = '1500px';
    window.scrollTo(0, 0); await frame();
    // The first box after the bar that is drawn: a page may keep a hidden one there (Jukebox's error line).
    let next = bar.nextElementSibling;
    while (next && !next.getClientRects().length) next = next.nextElementSibling;
    const t0 = next ? next.getBoundingClientRect().top : 0;
    window.scrollTo(0, 600); await frame();
    const rb = bar.getBoundingClientRect();
    out.scrollY = Math.round(window.scrollY);
    out.moved = next ? Math.round(t0 - next.getBoundingClientRect().top) : null;
    out.barTop = Math.round(rb.top);
    out.barH = Math.round(rb.height);
    out.hits = [[rb.left + 6, rb.top + 6], [rb.right - 6, rb.top + rb.height / 2], [rb.left + rb.width / 2, rb.bottom - 2]]
      .map(([x, y]) => { const h = document.elementFromPoint(x, y); return h && bar.contains(h) ? 'bar' : h ? label(h) : 'nothing'; });
    // Every other sticky with a top inset, stuck to the VIEWPORT (no scroller of its own), must
    // stick at or below the bar's bottom.
    out.under = [...pg.querySelectorAll('*')].filter(e => e !== bar && !bar.contains(e) && e.getClientRects().length)
      .map(e => [e, getComputedStyle(e)]).filter(([e, cs]) => cs.position === 'sticky' && cs.top !== 'auto' && !scroller(e))
      .filter(([e, cs]) => parseFloat(cs.top) < rb.height - 1).map(([e, cs]) => `${label(e)} top:${cs.top}`);
    // Sideways: the document must not scroll sideways.
    out.docWide = document.documentElement.scrollWidth - innerWidth;
    // A scroll to the start of something lands below the bar.
    target.scrollIntoView({ block: 'start' }); await frame();
    out.intoView = Math.round(target.getBoundingClientRect().top);
    out.padVar = getComputedStyle(document.documentElement).getPropertyValue('--app-bar-h').trim();
    out.barNow = Math.round(bar.getBoundingClientRect().height);
    window.scrollTo(0, 0); pad.remove(); await frame();
    return out;
  }, name);
}

// WCAG contrast of the title on the bar.
const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const ALL = new Set();   // every page with a bar, as the markup has them
for (const theme of THEMES) for (const size of [DESKTOP, PHONE]) {
  const T = `[${theme} ${size.width}]`;
  const done = new Set();
  for (const biz of ['bl', 'live', 'ecom']) {
    const { ctx, page, errs } = await open(size, theme, biz);
    const names = await page.evaluate(() => [...new Set([...document.querySelectorAll('#main-scroll .sticky.top-0.z-10')]
      .map(b => b.closest('[id^="page-"]')).filter(Boolean).map(p => p.id.slice(5)))]);
    names.forEach(n => ALL.add(n));
    for (const n of names) {
      if (done.has(n)) continue;
      // E-Commerce's company page opens from a company, not by name.
      await page.evaluate(n => n === 'ecom-company' ? window.ecomOpenCompany && window.ecomOpenCompany(1) : window.navigateToPage(n), n);
      await page.waitForTimeout(250);
      const m = await measure(page, n);
      if (!m) continue;   // not this business's page
      done.add(n);
      const t = `${T} ${n}:`;
      if (m.nobar) { check(false, `${t} the page is shown but no app bar is visible`); continue; }
      check(m.pos === 'sticky' && m.top === '0px', `${t} the bar is sticky top 0 (${m.pos} ${m.top})`);
      check(m.barScroller === 'viewport', `${t} the bar has no scroll container between it and the viewport (${m.barScroller}; #main-scroll ${m.msOverflow})`);
      check(m.scrollY >= 590 && m.moved >= 590, `${t} precondition: the document really scrolled (scrollY ${m.scrollY}, content moved ${m.moved}px)`);
      check(m.barTop === 0, `${t} after a 600px scroll the bar is still at the top (top ${m.barTop})`);
      check(m.hits.every(h => h === 'bar'), `${t} the bar is what is painted at its own edges (${m.hits.join(', ')})`);
      check(rgba(m.bg)[3] === 1, `${t} the bar is opaque, so content passes under it unseen (${m.bg})`);
      const r = m.ink ? ratio(rgba(m.ink), rgba(m.bg)) : 0;
      check(r >= 4.5, `${t} the title reads ${r.toFixed(2)}:1 on the bar`);
      check(!m.under.length, `${t} no other sticky is stuck to the viewport under the bar (${m.under.join(', ')})`);
      if (size === PHONE) check(m.docWide <= 0, `${t} the page does not scroll sideways (${m.docWide}px)`);
      check(m.padVar === m.barNow + 'px' && Math.abs(m.intoView - m.barNow) <= 1,
        `${t} scrollIntoView(start) lands below the bar, not under it (at ${m.intoView}, bar ${m.barNow}, --app-bar-h ${m.padVar})`);
    }
    check(!errs.length, `${T} [${biz}] no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
  const missed = [...ALL].filter(n => !done.has(n));
  check(!missed.length && done.size >= 42, `${T} every page with an app bar was scrolled (${done.size}; missed: ${missed.join(', ') || 'none'})`);
}

// Content's live preview: `lg:sticky lg:top-24`, inert until the bars stuck; now it sticks 96px
// down. It must sit below the bar, at a narrow desktop too (the bar is taller where it wraps).
for (const width of [1024, 1568]) for (const theme of ['light', 'dark']) {
  const { ctx, page, errs } = await open({ width, height: 713 }, theme, 'bl');
  await page.evaluate(() => window.navigateToPage('content'));
  await page.waitForTimeout(300);
  const c = await page.evaluate(async () => {
    const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const pg = document.getElementById('page-content'), bar = pg.querySelector('.sticky.top-0.z-10');
    const pv = pg.querySelector('.lg\\:sticky'), col = pv.previousElementSibling;
    col.style.minHeight = '3000px';   // a long composer column, so the preview has room to stick
    window.scrollTo(0, 500); await frame();
    const r = { scrollY: Math.round(scrollY), pvTop: Math.round(pv.getBoundingClientRect().top),
      barBottom: Math.round(bar.getBoundingClientRect().bottom), barTop: Math.round(bar.getBoundingClientRect().top) };
    col.style.minHeight = ''; window.scrollTo(0, 0);
    return r;
  });
  const t = `[${theme} ${width}] Content's live preview:`;
  check(c.scrollY >= 490 && c.barTop === 0, `${t} precondition: scrolled, bar at the top (${JSON.stringify(c)})`);
  check(c.pvTop === 96 && c.pvTop >= c.barBottom, `${t} sticks at 96px, below the bar's bottom (${c.pvTop} vs ${c.barBottom})`);
  check(!errs.length, `${t} no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
}

await b.close();
srv.close();
const bad = results.filter(([ok]) => !ok);
for (const [ok, m] of results) if (!ok || process.env.VERBOSE) console.log(`${ok ? '✓' : '✗'} ${m}`);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
process.exit(bad.length ? 1 : 0);
